"""Persist the shared workbench settings in the existing SQLite database."""
from sqlalchemy import text

from src.storage import get_db

_CREATE_SETTINGS = text("""
    CREATE TABLE IF NOT EXISTS intraday_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL,
        payload TEXT NOT NULL
    )
""")


def read_intraday_settings() -> str | None:
    with get_db().session_scope() as session:
        session.execute(_CREATE_SETTINGS)
        return session.execute(text("SELECT payload FROM intraday_settings WHERE id = 1")).scalar_one_or_none()


def write_intraday_settings(revision: int, payload: str) -> bool:
    with get_db().session_scope() as session:
        session.execute(_CREATE_SETTINGS)
        if revision == 0:
            result = session.execute(text("""
                INSERT INTO intraday_settings (id, revision, payload) VALUES (1, 1, :payload)
                ON CONFLICT(id) DO NOTHING
            """), {"payload": payload})
        else:
            result = session.execute(text("""
                UPDATE intraday_settings
                SET revision = revision + 1, payload = :payload
                WHERE id = 1 AND revision = :revision
            """), {"revision": revision, "payload": payload})
        return result.rowcount == 1
