import csv
import json
import sqlite3
import time
from pathlib import Path

DB_PATH = Path(__file__).parent / "kando.db"
MATERIALS_DIR = Path(__file__).resolve().parent.parent / "materials"
IMAGES_DIR = MATERIALS_DIR / "images"
MATERIALS_CSV = MATERIALS_DIR / "materials.csv"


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
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS materials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                url TEXT NOT NULL DEFAULT '',
                type TEXT NOT NULL,
                theme_id TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL DEFAULT '',
                body TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            )
            """
        )


def seed_materials_from_csv(csv_path: Path = MATERIALS_CSV) -> None:
    """素材表为空时，从 materials.csv 导入示例素材。"""
    with get_connection() as conn:
        if conn.execute("SELECT COUNT(*) FROM materials").fetchone()[0] > 0:
            return
        with open(csv_path, encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        now = int(time.time())
        conn.executemany(
            "INSERT INTO materials (url, type, theme_id, title, body, created_at) "
            "VALUES (?, 'image', '', ?, ?, ?)",
            [(f"local://{r['image']}", r["title"], r["body"], now) for r in rows],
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
