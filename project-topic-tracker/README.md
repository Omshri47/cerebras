# Project Topic Progress Tracker

Flask, SQLite, Jinja, and vanilla JavaScript application for tracking topics, tasks, blockers, and progress.

## Local run

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
flask --app app run --debug
```

Set a private `SECRET_KEY` in `.env` before using the app beyond local development. `CEREBRAS_API_KEY` enables AI task suggestions; the rest of the tracker works without it.

## Production deployment

1. Use Python 3.10 or newer and install `requirements.txt` on a Linux host.
2. Set `APP_ENV=production` and a unique, high-entropy `SECRET_KEY` through the host's secret manager. Do not deploy `.env` or commit secrets.
3. Set `DATABASE` to an absolute path on a persistent, writable volume. Back up this SQLite file regularly. SQLite is intended for a single app instance with local persistent storage; use PostgreSQL before scaling to multiple hosts.
4. Configure the host or reverse proxy to terminate HTTPS. Production mode enables secure session cookies.
5. Start the WSGI app with `gunicorn --workers 1 --bind 0.0.0.0:$PORT app:app` (set `PORT` in the hosting platform). The `/health` endpoint checks application and database availability.
6. Configure `CEREBRAS_API_KEY` only if AI suggestions are required. Never expose the key in browser code.

The app creates/upgrades its tables when imported. Startup errors are logged to stderr; unhandled request errors are logged server-side and shown to users as a generic error page.
