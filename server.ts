import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import dotenv from "dotenv";
import express from "express";
import type { NextFunction, Request, Response } from "express";

import { AIServiceError, suggestTasks } from "./src/aiService.ts";
import {
  DuplicateEmailError,
  VALID_PRIORITIES,
  VALID_STATUSES,
  store,
} from "./src/store.ts";
import type { PublicUser, TopicPriority, TopicStatus } from "./src/store.ts";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = "0.0.0.0";
const SESSION_COOKIE_NAME = "trackwell_sid";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface FlashMessage {
  category: "error" | "success";
  message: string;
}

interface SessionData {
  id: string;
  userId: number | null;
  csrfToken: string;
  flashes: FlashMessage[];
  expiresAt: number;
}

interface AppRequest extends Request {
  sessionData: SessionData;
  currentUser: PublicUser | null;
}

const sessions = new Map<string, SessionData>();

function createSession(): SessionData {
  const session: SessionData = {
    id: crypto.randomBytes(32).toString("hex"),
    userId: null,
    csrfToken: crypto.randomBytes(32).toString("base64url"),
    flashes: [],
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  sessions.set(session.id, session);
  return session;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) {
    return result;
  }
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

function setSessionCookie(res: Response, sessionId: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function rotateSession(req: AppRequest, res: Response, userId: number | null): SessionData {
  sessions.delete(req.sessionData.id);
  const nextSession = createSession();
  nextSession.userId = userId;
  req.sessionData = nextSession;
  res.locals.csrfToken = nextSession.csrfToken;
  setSessionCookie(res, nextSession.id);
  return nextSession;
}

function addFlash(req: AppRequest, message: string, category: "error" | "success" = "error"): void {
  req.sessionData.flashes.push({ category, message });
}

function consumeFlashes(req: AppRequest): FlashMessage[] {
  const items = req.sessionData.flashes.splice(0, req.sessionData.flashes.length);
  return items;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function isOriginAllowed(req: Request): boolean {
  const origin = req.get("origin");
  if (!origin) {
    return true;
  }
  const forwardedHost = req.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || req.get("host");
  if (!host) {
    return false;
  }
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

function parsePositiveInt(raw: string | string[] | undefined): number | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    return null;
  }
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function parseDueDate(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error("Enter a valid due date.");
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    throw new Error("Enter a valid due date.");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    throw new Error("Enter a valid due date.");
  }
  return trimmed;
}

function safeRedirectPath(value: unknown): string {
  if (typeof value !== "string") {
    return "/dashboard";
  }
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\r\n]/.test(value)) {
    return "/dashboard";
  }
  return value;
}

function parseStringField(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === undefined || value === null) {
    return fallback;
  }
  return String(value);
}

function parseBooleanDone(value: unknown, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value === 1;
  }
  if (typeof value === "string") {
    return value === "1" || value === "true" || value === "on";
  }
  return false;
}

const app = express();
app.set("trust proxy", true);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

app.use(express.static(path.join(__dirname, "public")));
app.use(express.urlencoded({ extended: false }));
app.use(express.json({ limit: "100kb" }));

// Session & template locals middleware
app.use((req: Request, res: Response, next: NextFunction) => {
  const appReq = req as AppRequest;
  const cookies = parseCookies(req.headers.cookie);
  const existingSid = cookies[SESSION_COOKIE_NAME];
  let session = existingSid ? sessions.get(existingSid) : undefined;

  if (session && session.expiresAt < Date.now()) {
    sessions.delete(session.id);
    session = undefined;
  }

  if (!session) {
    session = createSession();
    setSessionCookie(res, session.id);
  } else {
    session.expiresAt = Date.now() + SESSION_TTL_MS;
  }

  appReq.sessionData = session;
  appReq.currentUser = session.userId !== null ? store.getUserById(session.userId) : null;
  if (session.userId !== null && appReq.currentUser === null) {
    session.userId = null;
  }

  res.locals.csrfToken = session.csrfToken;
  res.locals.currentUser = appReq.currentUser;
  res.locals.activeRoute = "";
  res.locals.flashes = [];
  next();
});

// CSRF & Origin protection on state-changing requests
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase())) {
    next();
    return;
  }

  const appReq = req as AppRequest;
  const expected = appReq.sessionData.csrfToken;
  const bodyToken =
    req.body && typeof req.body === "object" && typeof (req.body as Record<string, unknown>).csrf_token === "string"
      ? ((req.body as Record<string, unknown>).csrf_token as string)
      : "";
  const supplied = req.get("x-csrf-token") || bodyToken;

  if (!isOriginAllowed(req) || !expected || !supplied || !timingSafeStringEqual(expected, supplied)) {
    if (req.path.startsWith("/api/")) {
      res.status(400).json({
        error: "Your session token expired. Refresh the page and try again.",
      });
      return;
    }
    addFlash(appReq, "Your session expired. Please try again.", "error");
    res.redirect(req.path === "/login" || req.path === "/register" ? req.path : "/");
    return;
  }

  next();
});

function requireLogin(req: Request, res: Response, next: NextFunction): void {
  const appReq = req as AppRequest;
  if (!appReq.currentUser) {
    if (req.path.startsWith("/api/")) {
      res.status(401).json({ error: "Please sign in to continue." });
      return;
    }
    const nextUrl = encodeURIComponent(req.originalUrl || "/dashboard");
    res.redirect(`/login?next=${nextUrl}`);
    return;
  }
  next();
}

// Page routes
app.get("/", (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  if (appReq.currentUser) {
    res.redirect("/dashboard");
    return;
  }
  res.render("landing", {
    title: "Plan with clarity · Trackwell",
    pageId: "landing",
    shellClass: "landing-shell",
    activeRoute: "landing",
    flashes: consumeFlashes(appReq),
  });
});

app.get("/register", (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  if (appReq.currentUser) {
    res.redirect("/dashboard");
    return;
  }
  res.render("register", {
    title: "Create account · Trackwell",
    pageId: "auth",
    shellClass: "",
    activeRoute: "register",
    flashes: consumeFlashes(appReq),
  });
});

app.post("/register", async (req: Request, res: Response, next: NextFunction) => {
  const appReq = req as AppRequest;
  if (appReq.currentUser) {
    res.redirect("/dashboard");
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const name = parseStringField(body.name).trim();
  const email = parseStringField(body.email).trim().toLowerCase();
  const password = parseStringField(body.password);

  if (!name || name.length > 80) {
    addFlash(appReq, "Enter your name (up to 80 characters).", "error");
  } else if (!email.includes("@") || email.length > 254) {
    addFlash(appReq, "Enter a valid email address.", "error");
  } else if (password.length < 8 || password.length > 256) {
    addFlash(appReq, "Use a password with at least 8 characters.", "error");
  } else {
    try {
      const user = await store.createUser(name, email, password);
      rotateSession(appReq, res, user.id);
      res.redirect("/dashboard");
      return;
    } catch (error) {
      if (error instanceof DuplicateEmailError) {
        addFlash(appReq, "An account with that email already exists.", "error");
      } else {
        next(error);
        return;
      }
    }
  }

  res.render("register", {
    title: "Create account · Trackwell",
    pageId: "auth",
    shellClass: "",
    activeRoute: "register",
    flashes: consumeFlashes(appReq),
  });
});

app.get("/login", (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  if (appReq.currentUser) {
    res.redirect("/dashboard");
    return;
  }
  res.render("login", {
    title: "Log in · Trackwell",
    pageId: "auth",
    shellClass: "",
    activeRoute: "login",
    flashes: consumeFlashes(appReq),
  });
});

app.post("/login", async (req: Request, res: Response, next: NextFunction) => {
  const appReq = req as AppRequest;
  if (appReq.currentUser) {
    res.redirect("/dashboard");
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const email = parseStringField(body.email).trim().toLowerCase();
  const password = parseStringField(body.password);

  try {
    const user = await store.authenticateUser(email, password);
    if (!user) {
      addFlash(appReq, "Email or password is incorrect.", "error");
      res.render("login", {
        title: "Log in · Trackwell",
        pageId: "auth",
        shellClass: "",
        activeRoute: "login",
        flashes: consumeFlashes(appReq),
      });
      return;
    }
    const destination = safeRedirectPath(req.query.next);
    rotateSession(appReq, res, user.id);
    res.redirect(destination);
  } catch (error) {
    next(error);
  }
});

app.post("/logout", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  rotateSession(appReq, res, null);
  res.redirect("/");
});

app.get("/dashboard", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  res.render("dashboard", {
    title: "Workspace · Trackwell",
    pageId: "dashboard",
    shellClass: "",
    activeRoute: "dashboard",
    flashes: consumeFlashes(appReq),
  });
});

app.get("/analytics", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  res.render("analytics", {
    title: "Insights · Trackwell",
    pageId: "analytics",
    shellClass: "",
    activeRoute: "analytics",
    flashes: consumeFlashes(appReq),
  });
});

app.get("/profile", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  res.render("profile", {
    title: "Profile · Trackwell",
    pageId: "profile",
    shellClass: "",
    activeRoute: "profile",
    flashes: consumeFlashes(appReq),
  });
});

// API routes
app.get("/api/topics", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const topics = store.listTopicsForUser(appReq.currentUser!.id);
  res.json({ topics });
});

app.post("/api/topics", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const body = (req.body || {}) as Record<string, unknown>;
  const title = parseStringField(body.title).trim();
  const description = parseStringField(body.description).trim().slice(0, 2000);
  const status = parseStringField(body.status, "not_started") as TopicStatus;
  const priority = parseStringField(body.priority, "medium") as TopicPriority;

  if (!title || title.length > 120) {
    res.status(400).json({ error: "Topic title is required and must be 120 characters or fewer." });
    return;
  }
  if (!VALID_STATUSES.has(status)) {
    res.status(400).json({ error: "Choose a valid topic status." });
    return;
  }
  if (!VALID_PRIORITIES.has(priority)) {
    res.status(400).json({ error: "Choose a valid priority." });
    return;
  }

  let dueDate: string | null;
  try {
    dueDate = parseDueDate(body.due_date);
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
    return;
  }

  const topic = store.createTopic(appReq.currentUser!.id, {
    title,
    description,
    status,
    priority,
    due_date: dueDate,
  });
  res.status(201).json({ topic });
});

app.put("/api/topics/:topicId", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const topicId = parsePositiveInt(req.params.topicId);
  if (topicId === null) {
    res.status(404).json({ error: "Topic not found." });
    return;
  }
  const existing = store.getTopicForUser(topicId, appReq.currentUser!.id);
  if (!existing) {
    res.status(404).json({ error: "Topic not found." });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const title = parseStringField(body.title, existing.title).trim();
  const description = parseStringField(body.description, existing.description)
    .trim()
    .slice(0, 2000);
  const status = parseStringField(body.status, existing.status) as TopicStatus;
  const priority = parseStringField(body.priority, existing.priority) as TopicPriority;

  let dueDate: string | null;
  try {
    dueDate = parseDueDate(body.due_date !== undefined ? body.due_date : existing.due_date);
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
    return;
  }

  if (!title || title.length > 120) {
    res.status(400).json({ error: "Topic title is required and must be 120 characters or fewer." });
    return;
  }
  if (!VALID_STATUSES.has(status)) {
    res.status(400).json({ error: "Choose a valid topic status." });
    return;
  }
  if (!VALID_PRIORITIES.has(priority)) {
    res.status(400).json({ error: "Choose a valid priority." });
    return;
  }

  const updated = store.updateTopic(topicId, appReq.currentUser!.id, {
    title,
    description,
    status,
    priority,
    due_date: dueDate,
  });
  res.json({ topic: updated });
});

app.delete("/api/topics/:topicId", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const topicId = parsePositiveInt(req.params.topicId);
  if (topicId === null || !store.deleteTopic(topicId, appReq.currentUser!.id)) {
    res.status(404).json({ error: "Topic not found." });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/topics/:topicId/tasks", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const topicId = parsePositiveInt(req.params.topicId);
  if (topicId === null || !store.getTopicForUser(topicId, appReq.currentUser!.id)) {
    res.status(404).json({ error: "Topic not found." });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const title = parseStringField(body.title).trim();
  if (!title || title.length > 160) {
    res.status(400).json({ error: "Task title is required and must be 160 characters or fewer." });
    return;
  }

  const task = store.createTask(topicId, appReq.currentUser!.id, {
    title,
    description: parseStringField(body.description).trim().slice(0, 1000),
    blocker: parseStringField(body.blocker).trim().slice(0, 500),
  });
  res.status(201).json({ task });
});

app.put("/api/tasks/:taskId", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const taskId = parsePositiveInt(req.params.taskId);
  if (taskId === null) {
    res.status(404).json({ error: "Task not found." });
    return;
  }
  const existing = store.getTaskForUser(taskId, appReq.currentUser!.id);
  if (!existing) {
    res.status(404).json({ error: "Task not found." });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const title = parseStringField(body.title, existing.title).trim();
  if (!title || title.length > 160) {
    res.status(400).json({ error: "Task title is required and must be 160 characters or fewer." });
    return;
  }

  const task = store.updateTask(taskId, appReq.currentUser!.id, {
    title,
    description: parseStringField(body.description, existing.description).trim().slice(0, 1000),
    is_done: parseBooleanDone(body.is_done, existing.is_done),
    blocker: parseStringField(body.blocker, existing.blocker).trim().slice(0, 500),
  });
  res.json({ task });
});

app.delete("/api/tasks/:taskId", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const taskId = parsePositiveInt(req.params.taskId);
  if (taskId === null || !store.deleteTask(taskId, appReq.currentUser!.id)) {
    res.status(404).json({ error: "Task not found." });
    return;
  }
  res.json({ ok: true });
});

app.get("/api/overview", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  res.json(store.getOverview(appReq.currentUser!.id));
});

app.get("/api/analytics", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  res.json(store.getAnalytics(appReq.currentUser!.id));
});

app.post("/api/topics/:topicId/suggest-tasks", requireLogin, async (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const topicId = parsePositiveInt(req.params.topicId);
  if (topicId === null) {
    res.status(404).json({ error: "Topic not found." });
    return;
  }
  const topic = store.getTopicForUser(topicId, appReq.currentUser!.id);
  if (!topic) {
    res.status(404).json({ error: "Topic not found." });
    return;
  }

  const existingTitles = store.getTaskTitlesForTopic(topicId, appReq.currentUser!.id);
  try {
    const suggestions = await suggestTasks(topic.title, topic.description, existingTitles);
    res.json({ suggestions });
  } catch (error) {
    if (error instanceof AIServiceError) {
      res.status(503).json({ error: error.message });
      return;
    }
    res.status(503).json({ error: "Could not generate suggestions right now. Please try again." });
  }
});

app.put("/api/profile", requireLogin, (req: Request, res: Response) => {
  const appReq = req as AppRequest;
  const body = (req.body || {}) as Record<string, unknown>;
  const name = parseStringField(body.name).trim();
  const email = parseStringField(body.email).trim().toLowerCase();

  if (!name || name.length > 80) {
    res.status(400).json({ error: "Enter your name (up to 80 characters)." });
    return;
  }
  if (!email.includes("@") || email.length > 254) {
    res.status(400).json({ error: "Enter a valid email address." });
    return;
  }

  try {
    const updated = store.updateUserProfile(appReq.currentUser!.id, name, email);
    if (!updated) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    res.json({ user: { id: updated.id, name: updated.name, email: updated.email } });
  } catch (error) {
    if (error instanceof DuplicateEmailError) {
      res.status(400).json({ error: "That email is already in use." });
      return;
    }
    res.status(500).json({ error: "Could not update profile." });
  }
});

app.put("/api/profile/password", requireLogin, async (req: Request, res: Response, next: NextFunction) => {
  const appReq = req as AppRequest;
  const body = (req.body || {}) as Record<string, unknown>;
  const currentPassword = parseStringField(body.current_password);
  const newPassword = parseStringField(body.new_password);

  if (newPassword.length < 8 || newPassword.length > 256) {
    res.status(400).json({ error: "Use a new password with at least 8 characters." });
    return;
  }

  try {
    const updated = await store.updateUserPassword(
      appReq.currentUser!.id,
      currentPassword,
      newPassword,
    );
    if (!updated) {
      res.status(400).json({ error: "Current password is incorrect." });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Centralized error handler
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  console.error("[Trackwell server error]", err);
  if (req.path.startsWith("/api/")) {
    res.status(500).json({ error: "Something went wrong. Please try again." });
    return;
  }
  res.status(500).send("Something went wrong. Please refresh the page.");
});

app.listen(PORT, HOST, () => {
  console.log(`Trackwell listening on http://${HOST}:${PORT}`);
});
