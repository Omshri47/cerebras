"""Project Topic Progress Tracker Flask application."""

import os
import secrets
import logging
import sqlite3
from datetime import date
from functools import wraps
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, flash, jsonify, redirect, render_template, request, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

from database import close_db, get_db, init_db
from services.cerebras_service import CerebrasServiceError, suggest_tasks


BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

APP_ENV = os.getenv("APP_ENV", "development").strip().lower()
SECRET_KEY = os.getenv("SECRET_KEY")
if APP_ENV == "production" and (not SECRET_KEY or SECRET_KEY == "replace-with-a-long-random-secret"):
    raise RuntimeError("Set a unique SECRET_KEY before starting in production.")

database_setting = Path(os.getenv("DATABASE", str(BASE_DIR / "tracker.db")))
if not database_setting.is_absolute():
    database_setting = BASE_DIR / database_setting

app = Flask(__name__)
app.config.update(
    SECRET_KEY=SECRET_KEY or "development-only-change-me",
    DATABASE=str(database_setting),
    MAX_CONTENT_LENGTH=2 * 1024 * 1024,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=APP_ENV == "production",
    PREFERRED_URL_SCHEME="https" if APP_ENV == "production" else "http",
)
logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO").upper())
app.teardown_appcontext(close_db)


def csrf_token():
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
    return token


@app.context_processor
def inject_template_helpers():
    return {"csrf_token": csrf_token, "current_user": get_current_user()}


@app.before_request
def protect_state_changes():
    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        expected = session.get("csrf_token")
        supplied = request.headers.get("X-CSRF-Token") or request.form.get("csrf_token")
        if not expected or not supplied or not secrets.compare_digest(expected, supplied):
            if request.path.startswith("/api/"):
                return jsonify(error="Your session token expired. Refresh the page and try again."), 400
            flash("Your session expired. Please try again.", "error")
            return redirect(request.referrer or url_for("landing"))


def get_current_user():
    user_id = session.get("user_id")
    if not user_id:
        return None
    try:
        row = get_db().execute("SELECT id, name, email, created_at FROM users WHERE id = ?", (user_id,)).fetchone()
    except sqlite3.DatabaseError:
        app.logger.exception("Could not load the signed-in user from SQLite")
        session.clear()
        return None
    return dict(row) if row else None


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not get_current_user():
            if request.path.startswith("/api/"):
                return jsonify(error="Please sign in to continue."), 401
            return redirect(url_for("login", next=request.path))
        return view(*args, **kwargs)

    return wrapped


def api_error(message, status=400):
    return jsonify(error=message), status


def json_body():
    return request.get_json(silent=True) or {}


def parse_due_date(value):
    value = (value or "").strip()
    if not value:
        return None
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise ValueError("Enter a valid due date.")


def get_topic_for_user(topic_id, user_id):
    return get_db().execute(
        "SELECT * FROM topics WHERE id = ? AND user_id = ?", (topic_id, user_id)
    ).fetchone()


def topic_payload(topic_row):
    topic = dict(topic_row)
    tasks = get_db().execute(
        "SELECT id, topic_id, title, description, is_done, blocker, sort_order, created_at, updated_at "
        "FROM tasks WHERE topic_id = ? ORDER BY sort_order, id",
        (topic["id"],),
    ).fetchall()
    topic["tasks"] = [dict(task) for task in tasks]
    for task in topic["tasks"]:
        task["is_done"] = bool(task["is_done"])
    total = len(topic["tasks"])
    done = sum(task["is_done"] for task in topic["tasks"])
    topic["task_count"] = total
    topic["completed_tasks"] = done
    topic["progress"] = round(done * 100 / total) if total else 0
    topic["blocker_count"] = sum(bool(task["blocker"].strip()) for task in topic["tasks"])
    return topic


@app.get("/")
def landing():
    if get_current_user():
        return redirect(url_for("dashboard"))
    return render_template("landing.html")


@app.get("/health")
def health():
    try:
        get_db().execute("SELECT 1").fetchone()
    except sqlite3.DatabaseError:
        app.logger.exception("Health check failed: database unavailable")
        return jsonify(status="unavailable"), 503
    return jsonify(status="ok"), 200


@app.errorhandler(500)
def internal_server_error(error):
    app.logger.error("Unhandled application error", exc_info=(type(error), error, error.__traceback__))
    return render_template("error.html", error_code=500), 500


@app.errorhandler(413)
def request_too_large(_error):
    if request.path.startswith("/api/"):
        return jsonify(error="Request is too large."), 413
    flash("That submission is too large. Please shorten it and try again.", "error")
    return redirect(request.referrer or url_for("landing")), 303


@app.route("/register", methods=["GET", "POST"])
def register():
    if get_current_user():
        return redirect(url_for("dashboard"))
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        if not name or len(name) > 80:
            flash("Enter your name (up to 80 characters).", "error")
        elif "@" not in email or len(email) > 254:
            flash("Enter a valid email address.", "error")
        elif len(password) < 8:
            flash("Use a password with at least 8 characters.", "error")
        else:
            db = get_db()
            try:
                cursor = db.execute(
                    "INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)",
                    (name, email, generate_password_hash(password)),
                )
                db.commit()
            except sqlite3.IntegrityError as exc:
                db.rollback()
                if "UNIQUE" in str(exc).upper():
                    flash("An account with that email already exists.", "error")
                else:
                    app.logger.exception("Account registration failed")
                    flash("We could not create your account. Please try again.", "error")
            except sqlite3.DatabaseError:
                db.rollback()
                app.logger.exception("Database error during registration")
                flash("The account database is temporarily unavailable. Please try again shortly.", "error")
            else:
                session.clear()
                session["user_id"] = cursor.lastrowid
                csrf_token()
                return redirect(url_for("dashboard"))
    return render_template("register.html")


@app.route("/login", methods=["GET", "POST"])
def login():
    if get_current_user():
        return redirect(url_for("dashboard"))
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        try:
            user = get_db().execute("SELECT id, password_hash FROM users WHERE email = ?", (email,)).fetchone()
        except sqlite3.DatabaseError:
            app.logger.exception("Database error during login")
            flash("The account database is temporarily unavailable. Please try again shortly.", "error")
            return render_template("login.html"), 503
        if not user or not check_password_hash(user["password_hash"], password):
            flash("Email or password is incorrect.", "error")
        else:
            destination = request.args.get("next", "")
            session.clear()
            session["user_id"] = user["id"]
            csrf_token()
            if not destination.startswith("/") or destination.startswith("//"):
                destination = url_for("dashboard")
            return redirect(destination)
    return render_template("login.html")


@app.post("/logout")
@login_required
def logout():
    session.clear()
    return redirect(url_for("landing"))


@app.get("/dashboard")
@login_required
def dashboard():
    return render_template("dashboard.html")


@app.get("/analytics")
@login_required
def analytics():
    return render_template("analytics.html")


@app.get("/profile")
@login_required
def profile():
    return render_template("profile.html")


@app.get("/api/topics")
@login_required
def api_topics_list():
    user = get_current_user()
    rows = get_db().execute(
        "SELECT * FROM topics WHERE user_id = ? ORDER BY "
        "CASE status WHEN 'in_progress' THEN 0 WHEN 'not_started' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END, "
        "COALESCE(due_date, '9999-12-31'), created_at DESC",
        (user["id"],),
    ).fetchall()
    return jsonify(topics=[topic_payload(row) for row in rows])


@app.post("/api/topics")
@login_required
def api_topics_create():
    data = json_body()
    title = str(data.get("title", "")).strip()
    description = str(data.get("description", "")).strip()
    status = data.get("status", "not_started")
    priority = data.get("priority", "medium")
    if not title or len(title) > 120:
        return api_error("Topic title is required and must be 120 characters or fewer.")
    if status not in {"not_started", "in_progress", "completed", "on_hold"}:
        return api_error("Choose a valid topic status.")
    if priority not in {"low", "medium", "high"}:
        return api_error("Choose a valid priority.")
    try:
        due_date = parse_due_date(data.get("due_date"))
    except ValueError as exc:
        return api_error(str(exc))
    db = get_db()
    cursor = db.execute(
        "INSERT INTO topics (user_id, title, description, status, priority, due_date) VALUES (?, ?, ?, ?, ?, ?)",
        (get_current_user()["id"], title, description[:2000], status, priority, due_date),
    )
    db.commit()
    row = db.execute("SELECT * FROM topics WHERE id = ?", (cursor.lastrowid,)).fetchone()
    return jsonify(topic=topic_payload(row)), 201


@app.route("/api/topics/<int:topic_id>", methods=["PUT", "DELETE"])
@login_required
def api_topic_detail(topic_id):
    user = get_current_user()
    topic = get_topic_for_user(topic_id, user["id"])
    if not topic:
        return api_error("Topic not found.", 404)
    db = get_db()
    if request.method == "DELETE":
        db.execute("DELETE FROM topics WHERE id = ?", (topic_id,))
        db.commit()
        return jsonify(ok=True)
    data = json_body()
    title = str(data.get("title", topic["title"])).strip()
    description = str(data.get("description", topic["description"])).strip()
    status = data.get("status", topic["status"])
    priority = data.get("priority", topic["priority"])
    try:
        due_date = parse_due_date(data.get("due_date", topic["due_date"]))
    except ValueError as exc:
        return api_error(str(exc))
    if not title or len(title) > 120:
        return api_error("Topic title is required and must be 120 characters or fewer.")
    if status not in {"not_started", "in_progress", "completed", "on_hold"}:
        return api_error("Choose a valid topic status.")
    if priority not in {"low", "medium", "high"}:
        return api_error("Choose a valid priority.")
    db.execute(
        "UPDATE topics SET title = ?, description = ?, status = ?, priority = ?, due_date = ?, "
        "updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        (title, description[:2000], status, priority, due_date, topic_id),
    )
    db.commit()
    updated = db.execute("SELECT * FROM topics WHERE id = ?", (topic_id,)).fetchone()
    return jsonify(topic=topic_payload(updated))


@app.post("/api/topics/<int:topic_id>/tasks")
@login_required
def api_task_create(topic_id):
    topic = get_topic_for_user(topic_id, get_current_user()["id"])
    if not topic:
        return api_error("Topic not found.", 404)
    data = json_body()
    title = str(data.get("title", "")).strip()
    if not title or len(title) > 160:
        return api_error("Task title is required and must be 160 characters or fewer.")
    db = get_db()
    count = db.execute("SELECT COUNT(*) AS total FROM tasks WHERE topic_id = ?", (topic_id,)).fetchone()["total"]
    cursor = db.execute(
        "INSERT INTO tasks (topic_id, title, description, blocker, sort_order) VALUES (?, ?, ?, ?, ?)",
        (topic_id, title, str(data.get("description", "")).strip()[:1000], str(data.get("blocker", "")).strip()[:500], count),
    )
    db.execute("UPDATE topics SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (topic_id,))
    db.commit()
    row = db.execute("SELECT * FROM tasks WHERE id = ?", (cursor.lastrowid,)).fetchone()
    task = dict(row)
    task["is_done"] = bool(task["is_done"])
    return jsonify(task=task), 201


@app.route("/api/tasks/<int:task_id>", methods=["PUT", "DELETE"])
@login_required
def api_task_detail(task_id):
    user_id = get_current_user()["id"]
    task = get_db().execute(
        "SELECT tasks.* FROM tasks JOIN topics ON topics.id = tasks.topic_id "
        "WHERE tasks.id = ? AND topics.user_id = ?",
        (task_id, user_id),
    ).fetchone()
    if not task:
        return api_error("Task not found.", 404)
    db = get_db()
    if request.method == "DELETE":
        db.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        db.commit()
        return jsonify(ok=True)
    data = json_body()
    title = str(data.get("title", task["title"])).strip()
    if not title or len(title) > 160:
        return api_error("Task title is required and must be 160 characters or fewer.")
    is_done = data.get("is_done", bool(task["is_done"]))
    is_done = 1 if is_done in (True, 1, "1", "true", "on") else 0
    db.execute(
        "UPDATE tasks SET title = ?, description = ?, is_done = ?, blocker = ?, updated_at = CURRENT_TIMESTAMP "
        "WHERE id = ?",
        (title, str(data.get("description", task["description"])).strip()[:1000], is_done,
         str(data.get("blocker", task["blocker"])).strip()[:500], task_id),
    )
    db.execute("UPDATE topics SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (task["topic_id"],))
    db.commit()
    updated = db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    result = dict(updated)
    result["is_done"] = bool(result["is_done"])
    return jsonify(task=result)


@app.get("/api/overview")
@login_required
def api_overview():
    user_id = get_current_user()["id"]
    db = get_db()
    topics = db.execute("SELECT id, status, due_date FROM topics WHERE user_id = ?", (user_id,)).fetchall()
    topic_ids = [row["id"] for row in topics]
    if topic_ids:
        placeholders = ",".join("?" for _ in topic_ids)
        summary = db.execute(
            f"SELECT COUNT(*) AS total, SUM(is_done) AS done, "
            f"SUM(CASE WHEN TRIM(blocker) <> '' THEN 1 ELSE 0 END) AS blocked FROM tasks WHERE topic_id IN ({placeholders})",
            topic_ids,
        ).fetchone()
    else:
        summary = {"total": 0, "done": 0, "blocked": 0}
    overdue = sum(bool(row["due_date"] and row["due_date"] < date.today().isoformat() and row["status"] != "completed") for row in topics)
    return jsonify(
        total_topics=len(topics),
        active_topics=sum(row["status"] == "in_progress" for row in topics),
        completed_topics=sum(row["status"] == "completed" for row in topics),
        total_tasks=summary["total"] or 0,
        completed_tasks=summary["done"] or 0,
        blockers=summary["blocked"] or 0,
        overdue_topics=overdue,
    )


@app.get("/api/analytics")
@login_required
def api_analytics():
    topics = get_db().execute("SELECT * FROM topics WHERE user_id = ? ORDER BY created_at", (get_current_user()["id"],)).fetchall()
    records = [topic_payload(topic) for topic in topics]
    status_counts = {key: sum(topic["status"] == key for topic in records) for key in ("not_started", "in_progress", "completed", "on_hold")}
    return jsonify(
        status_counts=status_counts,
        topics=[{"id": t["id"], "title": t["title"], "progress": t["progress"], "priority": t["priority"], "status": t["status"]} for t in records],
        total_tasks=sum(t["task_count"] for t in records),
        completed_tasks=sum(t["completed_tasks"] for t in records),
        blockers=sum(t["blocker_count"] for t in records),
    )


@app.post("/api/topics/<int:topic_id>/suggest-tasks")
@login_required
def api_suggest_tasks(topic_id):
    topic = get_topic_for_user(topic_id, get_current_user()["id"])
    if not topic:
        return api_error("Topic not found.", 404)
    tasks = get_db().execute("SELECT title FROM tasks WHERE topic_id = ?", (topic_id,)).fetchall()
    try:
        suggestions = suggest_tasks(topic["title"], topic["description"], [row["title"] for row in tasks])
    except CerebrasServiceError as exc:
        return api_error(str(exc), 503)
    return jsonify(suggestions=suggestions)


@app.put("/api/profile")
@login_required
def api_profile_update():
    user = get_current_user()
    data = json_body()
    name = str(data.get("name", "")).strip()
    email = str(data.get("email", "")).strip().lower()
    if not name or len(name) > 80:
        return api_error("Enter your name (up to 80 characters).")
    if "@" not in email or len(email) > 254:
        return api_error("Enter a valid email address.")
    db = get_db()
    try:
        db.execute("UPDATE users SET name = ?, email = ? WHERE id = ?", (name, email, user["id"]))
        db.commit()
    except Exception as exc:
        db.rollback()
        if "UNIQUE" in str(exc).upper():
            return api_error("That email is already in use.")
        raise
    return jsonify(user={"id": user["id"], "name": name, "email": email})


@app.put("/api/profile/password")
@login_required
def api_password_update():
    data = json_body()
    current_password = str(data.get("current_password", ""))
    new_password = str(data.get("new_password", ""))
    row = get_db().execute("SELECT password_hash FROM users WHERE id = ?", (get_current_user()["id"],)).fetchone()
    if not check_password_hash(row["password_hash"], current_password):
        return api_error("Current password is incorrect.")
    if len(new_password) < 8:
        return api_error("Use a new password with at least 8 characters.")
    db = get_db()
    db.execute("UPDATE users SET password_hash = ? WHERE id = ?", (generate_password_hash(new_password), get_current_user()["id"]))
    db.commit()
    return jsonify(ok=True)


@app.cli.command("init-db")
def init_db_command():
    init_db()
    print("Initialized the tracker database.")


with app.app_context():
    init_db()


if __name__ == "__main__":
    app.run(debug=os.getenv("FLASK_DEBUG", "0") == "1")
