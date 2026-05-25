import json
import sqlite3
import time
from pathlib import Path

DB_PATH = Path(__file__).parent / "kando.db"


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with get_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS themes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                center_vector TEXT NOT NULL,
                member_count INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            )
            """
        )


def list_themes() -> list[dict]:
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT id, name, center_vector, member_count, created_at FROM themes"
        ).fetchall()
    return [
        {
            "id": row["id"],
            "name": row["name"],
            "center_vector": json.loads(row["center_vector"]),
            "member_count": row["member_count"],
            "created_at": row["created_at"],
        }
        for row in rows
    ]


def create_theme(name: str, center_vector: list[float]) -> int:
    now = int(time.time())
    with get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO themes (name, center_vector, member_count, created_at) VALUES (?, ?, 1, ?)",
            (name, json.dumps(center_vector), now),
        )
        return cur.lastrowid


def update_theme_center(theme_id: int, new_center: list[float], new_count: int) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE themes SET center_vector = ?, member_count = ? WHERE id = ?",
            (json.dumps(new_center), new_count, theme_id),
        )


def update_theme_name(theme_id: int, name: str) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE themes SET name = ? WHERE id = ?",
            (name, theme_id),
        )
