import crypto from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(crypto.scrypt);

export type TopicStatus = "not_started" | "in_progress" | "completed" | "on_hold";
export type TopicPriority = "low" | "medium" | "high";

export const VALID_STATUSES: ReadonlySet<TopicStatus> = new Set([
  "not_started",
  "in_progress",
  "completed",
  "on_hold",
]);

export const VALID_PRIORITIES: ReadonlySet<TopicPriority> = new Set([
  "low",
  "medium",
  "high",
]);

export interface PublicUser {
  id: number;
  name: string;
  email: string;
  created_at: string;
}

interface UserRecord extends PublicUser {
  password_hash: string;
}

export interface TaskRecord {
  id: number;
  topic_id: number;
  title: string;
  description: string;
  is_done: boolean;
  blocker: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface TopicRecord {
  id: number;
  user_id: number;
  title: string;
  description: string;
  status: TopicStatus;
  priority: TopicPriority;
  due_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface TopicPayload extends TopicRecord {
  tasks: TaskRecord[];
  task_count: number;
  completed_tasks: number;
  progress: number;
  blocker_count: number;
}

export interface OverviewSummary {
  total_topics: number;
  active_topics: number;
  completed_topics: number;
  total_tasks: number;
  completed_tasks: number;
  blockers: number;
  overdue_topics: number;
}

export interface AnalyticsSummary {
  status_counts: Record<TopicStatus, number>;
  topics: Array<{
    id: number;
    title: string;
    progress: number;
    priority: TopicPriority;
    status: TopicStatus;
  }>;
  total_tasks: number;
  completed_tasks: number;
  blockers: number;
}

export class DuplicateEmailError extends Error {
  constructor() {
    super("An account with that email already exists.");
    this.name = "DuplicateEmailError";
  }
}

const STATUS_SORT_ORDER: Record<TopicStatus, number> = {
  in_progress: 0,
  not_started: 1,
  on_hold: 2,
  completed: 3,
};

function nowIsoTimestamp(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  const expected = Buffer.from(expectedHex, "hex");
  const actual = (await scryptAsync(password, salt, expected.length)) as Buffer;
  if (actual.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

class InMemoryTrackerStore {
  private nextUserId = 1;
  private nextTopicId = 1;
  private nextTaskId = 1;

  private readonly users = new Map<number, UserRecord>();
  private readonly emailIndex = new Map<string, number>();
  private readonly topics = new Map<number, TopicRecord>();
  private readonly tasks = new Map<number, TaskRecord>();

  private toPublicUser(user: UserRecord): PublicUser {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      created_at: user.created_at,
    };
  }

  async createUser(name: string, email: string, password: string): Promise<PublicUser> {
    const normalizedEmail = email.trim().toLowerCase();
    if (this.emailIndex.has(normalizedEmail)) {
      throw new DuplicateEmailError();
    }
    const passwordHash = await hashPassword(password);
    // Re-check after async hash in case of concurrent registration with same email
    if (this.emailIndex.has(normalizedEmail)) {
      throw new DuplicateEmailError();
    }
    const id = this.nextUserId++;
    const user: UserRecord = {
      id,
      name: name.trim(),
      email: normalizedEmail,
      password_hash: passwordHash,
      created_at: nowIsoTimestamp(),
    };
    this.users.set(id, user);
    this.emailIndex.set(normalizedEmail, id);
    return this.toPublicUser(user);
  }

  getUserById(userId: number): PublicUser | null {
    const user = this.users.get(userId);
    return user ? this.toPublicUser(user) : null;
  }

  async authenticateUser(email: string, password: string): Promise<PublicUser | null> {
    const normalizedEmail = email.trim().toLowerCase();
    const userId = this.emailIndex.get(normalizedEmail);
    if (userId === undefined) {
      return null;
    }
    const user = this.users.get(userId);
    if (!user) {
      return null;
    }
    const valid = await verifyPassword(password, user.password_hash);
    return valid ? this.toPublicUser(user) : null;
  }

  updateUserProfile(userId: number, name: string, email: string): PublicUser | null {
    const user = this.users.get(userId);
    if (!user) {
      return null;
    }
    const normalizedEmail = email.trim().toLowerCase();
    const existingOwner = this.emailIndex.get(normalizedEmail);
    if (existingOwner !== undefined && existingOwner !== userId) {
      throw new DuplicateEmailError();
    }
    this.emailIndex.delete(user.email);
    user.name = name.trim();
    user.email = normalizedEmail;
    this.emailIndex.set(normalizedEmail, userId);
    return this.toPublicUser(user);
  }

  async updateUserPassword(
    userId: number,
    currentPassword: string,
    newPassword: string,
  ): Promise<boolean> {
    const user = this.users.get(userId);
    if (!user) {
      return false;
    }
    const valid = await verifyPassword(currentPassword, user.password_hash);
    if (!valid) {
      return false;
    }
    user.password_hash = await hashPassword(newPassword);
    return true;
  }

  getTopicForUser(topicId: number, userId: number): TopicRecord | null {
    const topic = this.topics.get(topicId);
    if (!topic || topic.user_id !== userId) {
      return null;
    }
    return { ...topic };
  }

  buildTopicPayload(topic: TopicRecord): TopicPayload {
    const topicTasks = Array.from(this.tasks.values())
      .filter((task) => task.topic_id === topic.id)
      .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
      .map((task) => ({ ...task }));

    const total = topicTasks.length;
    const completed = topicTasks.filter((task) => task.is_done).length;
    const blockers = topicTasks.filter((task) => task.blocker.trim().length > 0).length;

    return {
      ...topic,
      tasks: topicTasks,
      task_count: total,
      completed_tasks: completed,
      progress: total > 0 ? Math.round((completed * 100) / total) : 0,
      blocker_count: blockers,
    };
  }

  listTopicsForUser(userId: number): TopicPayload[] {
    const userTopics = Array.from(this.topics.values())
      .filter((topic) => topic.user_id === userId)
      .sort((a, b) => {
        const statusDiff = STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status];
        if (statusDiff !== 0) return statusDiff;
        const dueA = a.due_date ?? "9999-12-31";
        const dueB = b.due_date ?? "9999-12-31";
        if (dueA !== dueB) return dueA.localeCompare(dueB);
        return b.created_at.localeCompare(a.created_at) || b.id - a.id;
      });

    return userTopics.map((topic) => this.buildTopicPayload(topic));
  }

  createTopic(
    userId: number,
    input: {
      title: string;
      description: string;
      status: TopicStatus;
      priority: TopicPriority;
      due_date: string | null;
    },
  ): TopicPayload {
    const timestamp = nowIsoTimestamp();
    const id = this.nextTopicId++;
    const topic: TopicRecord = {
      id,
      user_id: userId,
      title: input.title,
      description: input.description,
      status: input.status,
      priority: input.priority,
      due_date: input.due_date,
      created_at: timestamp,
      updated_at: timestamp,
    };
    this.topics.set(id, topic);
    return this.buildTopicPayload(topic);
  }

  updateTopic(
    topicId: number,
    userId: number,
    input: {
      title: string;
      description: string;
      status: TopicStatus;
      priority: TopicPriority;
      due_date: string | null;
    },
  ): TopicPayload | null {
    const topic = this.topics.get(topicId);
    if (!topic || topic.user_id !== userId) {
      return null;
    }
    topic.title = input.title;
    topic.description = input.description;
    topic.status = input.status;
    topic.priority = input.priority;
    topic.due_date = input.due_date;
    topic.updated_at = nowIsoTimestamp();
    return this.buildTopicPayload(topic);
  }

  deleteTopic(topicId: number, userId: number): boolean {
    const topic = this.topics.get(topicId);
    if (!topic || topic.user_id !== userId) {
      return false;
    }
    this.topics.delete(topicId);
    for (const [taskId, task] of this.tasks.entries()) {
      if (task.topic_id === topicId) {
        this.tasks.delete(taskId);
      }
    }
    return true;
  }

  getTaskTitlesForTopic(topicId: number, userId: number): string[] {
    const topic = this.topics.get(topicId);
    if (!topic || topic.user_id !== userId) {
      return [];
    }
    return Array.from(this.tasks.values())
      .filter((task) => task.topic_id === topicId)
      .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
      .map((task) => task.title);
  }

  createTask(
    topicId: number,
    userId: number,
    input: { title: string; description: string; blocker: string },
  ): TaskRecord | null {
    const topic = this.topics.get(topicId);
    if (!topic || topic.user_id !== userId) {
      return null;
    }
    const existingCount = Array.from(this.tasks.values()).filter(
      (task) => task.topic_id === topicId,
    ).length;
    const timestamp = nowIsoTimestamp();
    const id = this.nextTaskId++;
    const task: TaskRecord = {
      id,
      topic_id: topicId,
      title: input.title,
      description: input.description,
      is_done: false,
      blocker: input.blocker,
      sort_order: existingCount,
      created_at: timestamp,
      updated_at: timestamp,
    };
    this.tasks.set(id, task);
    topic.updated_at = timestamp;
    return { ...task };
  }

  getTaskForUser(taskId: number, userId: number): TaskRecord | null {
    const task = this.tasks.get(taskId);
    if (!task) {
      return null;
    }
    const topic = this.topics.get(task.topic_id);
    if (!topic || topic.user_id !== userId) {
      return null;
    }
    return { ...task };
  }

  updateTask(
    taskId: number,
    userId: number,
    input: {
      title: string;
      description: string;
      is_done: boolean;
      blocker: string;
    },
  ): TaskRecord | null {
    const task = this.tasks.get(taskId);
    if (!task) {
      return null;
    }
    const topic = this.topics.get(task.topic_id);
    if (!topic || topic.user_id !== userId) {
      return null;
    }
    const timestamp = nowIsoTimestamp();
    task.title = input.title;
    task.description = input.description;
    task.is_done = input.is_done;
    task.blocker = input.blocker;
    task.updated_at = timestamp;
    topic.updated_at = timestamp;
    return { ...task };
  }

  deleteTask(taskId: number, userId: number): boolean {
    const task = this.tasks.get(taskId);
    if (!task) {
      return false;
    }
    const topic = this.topics.get(task.topic_id);
    if (!topic || topic.user_id !== userId) {
      return false;
    }
    this.tasks.delete(taskId);
    topic.updated_at = nowIsoTimestamp();
    return true;
  }

  getOverview(userId: number): OverviewSummary {
    const userTopics = Array.from(this.topics.values()).filter(
      (topic) => topic.user_id === userId,
    );
    const topicIds = new Set(userTopics.map((topic) => topic.id));
    const userTasks = Array.from(this.tasks.values()).filter((task) =>
      topicIds.has(task.topic_id),
    );
    const today = todayIsoDate();

    return {
      total_topics: userTopics.length,
      active_topics: userTopics.filter((topic) => topic.status === "in_progress").length,
      completed_topics: userTopics.filter((topic) => topic.status === "completed").length,
      total_tasks: userTasks.length,
      completed_tasks: userTasks.filter((task) => task.is_done).length,
      blockers: userTasks.filter((task) => task.blocker.trim().length > 0).length,
      overdue_topics: userTopics.filter(
        (topic) =>
          topic.due_date !== null &&
          topic.due_date < today &&
          topic.status !== "completed",
      ).length,
    };
  }

  getAnalytics(userId: number): AnalyticsSummary {
    const userTopics = Array.from(this.topics.values())
      .filter((topic) => topic.user_id === userId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);

    const records = userTopics.map((topic) => this.buildTopicPayload(topic));
    const statusCounts: Record<TopicStatus, number> = {
      not_started: 0,
      in_progress: 0,
      completed: 0,
      on_hold: 0,
    };
    for (const record of records) {
      statusCounts[record.status] += 1;
    }

    return {
      status_counts: statusCounts,
      topics: records.map((topic) => ({
        id: topic.id,
        title: topic.title,
        progress: topic.progress,
        priority: topic.priority,
        status: topic.status,
      })),
      total_tasks: records.reduce((sum, topic) => sum + topic.task_count, 0),
      completed_tasks: records.reduce((sum, topic) => sum + topic.completed_tasks, 0),
      blockers: records.reduce((sum, topic) => sum + topic.blocker_count, 0),
    };
  }
}

export const store = new InMemoryTrackerStore();
