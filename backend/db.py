"""本地数据库：主题表和素材表。

向量按 JSON 文本存。每个主题存两个中心（图片中心、标题中心），
每张图片素材存两个向量（图片向量、标题向量），Agent 生成的文字素材没有向量，存空字符串。
"""

import csv
import json
import sqlite3
import time
from pathlib import Path

DB_PATH = Path(__file__).parent / "data" / "kando.db"
MATERIALS_DIR = Path(__file__).resolve().parent.parent / "materials"
IMAGES_DIR = MATERIALS_DIR / "images"
MATERIALS_CSV = MATERIALS_DIR / "materials.csv"
# 用户从网页上传的图片，和示例素材分开存，不进版本管理
UPLOADS_DIR = Path(__file__).parent / "data" / "uploads"

# 素材地址的两种前缀：示例素材用 local://，用户上传用 upload://
IMAGE_SOURCES = {"local://": IMAGES_DIR, "upload://": UPLOADS_DIR}


def image_file(url: str) -> Path | None:
    """把素材地址换成图片在磁盘上的位置；不是图片地址就返回 None。"""
    for prefix, folder in IMAGE_SOURCES.items():
        if url.startswith(prefix):
            return folder / url[len(prefix):]
    return None


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    with get_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS themes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                image_center TEXT NOT NULL,
                title_center TEXT NOT NULL,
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
                image_vector TEXT NOT NULL DEFAULT '',
                title_vector TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT '',
                trace TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            )
            """
        )
        # 用户行为记录：Proactive 用它给每个主题算热度。kind 是动作类型，material_id 只有和某个节点有关时才填
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                theme_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                material_id INTEGER,
                created_at INTEGER NOT NULL
            )
            """
        )
        # 主题封面大图是后加的字段，记的是素材编号，已有的库补上这一列
        theme_columns = [r[1] for r in conn.execute("PRAGMA table_info(themes)")]
        if "cover_id" not in theme_columns:
            conn.execute("ALTER TABLE themes ADD COLUMN cover_id INTEGER")
        # 来源链接和 Agent 推理轨迹是后加的字段，已有的库补上这两列
        columns = [r[1] for r in conn.execute("PRAGMA table_info(materials)")]
        for column in ("source", "trace"):
            if column not in columns:
                conn.execute(f"ALTER TABLE materials ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")


def seed_materials_from_csv(csv_path: Path = MATERIALS_CSV) -> None:
    """素材表为空时，从 materials.csv 导入示例素材。这时还没有分组，分组由后台任务来做。"""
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


# ---------- 主题 ----------

def _row_to_theme(row) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "image_center": json.loads(row["image_center"]),
        "title_center": json.loads(row["title_center"]),
        "member_count": row["member_count"],
        "created_at": row["created_at"],
        "cover_id": row["cover_id"],
    }


def list_themes() -> list[dict]:
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM themes ORDER BY id").fetchall()
    return [_row_to_theme(r) for r in rows]


def get_theme(theme_id: int) -> dict | None:
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM themes WHERE id = ?", (theme_id,)).fetchone()
    return _row_to_theme(row) if row else None


def create_theme(name: str, image_center: list[float], title_center: list[float]) -> int:
    with get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO themes (name, image_center, title_center, member_count, created_at) "
            "VALUES (?, ?, ?, 1, ?)",
            (name, json.dumps(image_center), json.dumps(title_center), int(time.time())),
        )
        return cur.lastrowid


def update_theme_centers(theme_id: int, image_center: list[float],
                         title_center: list[float], member_count: int) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE themes SET image_center = ?, title_center = ?, member_count = ? WHERE id = ?",
            (json.dumps(image_center), json.dumps(title_center), member_count, theme_id),
        )


# ---------- 素材 ----------

def _row_to_material(row) -> dict:
    return {
        "id": row["id"],
        "url": row["url"],
        "type": row["type"],
        "theme_id": row["theme_id"],
        "title": row["title"],
        "body": row["body"],
        "source": row["source"],
        "trace": json.loads(row["trace"]) if row["trace"] else None,
        "created_at": row["created_at"],
        "image_vector": json.loads(row["image_vector"]) if row["image_vector"] else None,
        "title_vector": json.loads(row["title_vector"]) if row["title_vector"] else None,
    }


def list_all_materials() -> list[dict]:
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM materials ORDER BY id").fetchall()
    return [_row_to_material(r) for r in rows]


def list_unassigned_images() -> list[dict]:
    """还没分组的图片素材，按入库顺序排。"""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM materials WHERE type = 'image' AND theme_id = '' ORDER BY id"
        ).fetchall()
    return [_row_to_material(r) for r in rows]


def insert_material(*, url: str, material_type: str, theme_id: str, title: str = "",
                    body: str = "", image_vector: list[float] | None = None,
                    title_vector: list[float] | None = None, source: str = "",
                    trace: list[dict] | None = None) -> int:
    with get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO materials (url, type, theme_id, title, body, image_vector, title_vector, "
            "source, trace, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (url, material_type, theme_id, title, body,
             json.dumps(image_vector) if image_vector else "",
             json.dumps(title_vector) if title_vector else "",
             source, json.dumps(trace, ensure_ascii=False) if trace else "", int(time.time())),
        )
        return cur.lastrowid


def assign_material(material_id: int, theme_id: int,
                    image_vector: list[float], title_vector: list[float]) -> None:
    """给已有素材（比如示例素材）记上分到的主题和算好的向量。"""
    with get_connection() as conn:
        conn.execute(
            "UPDATE materials SET theme_id = ?, image_vector = ?, title_vector = ? WHERE id = ?",
            (str(theme_id), json.dumps(image_vector), json.dumps(title_vector), material_id),
        )


def update_material_text(material_id: int, title: str, body: str) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE materials SET title = ?, body = ? WHERE id = ?",
            (title, body, material_id),
        )


def delete_material(material_id: int) -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM materials WHERE id = ?", (material_id,))


# ---------- 用户行为记录 ----------

def add_event(theme_id: int | str, kind: str, material_id: int | None = None,
              created_at: int | None = None) -> None:
    with get_connection() as conn:
        conn.execute(
            "INSERT INTO events (theme_id, kind, material_id, created_at) VALUES (?, ?, ?, ?)",
            (str(theme_id), kind, material_id, created_at or int(time.time())),
        )


def list_events() -> list[dict]:
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM events ORDER BY id").fetchall()
    return [dict(r) for r in rows]


def get_material(material_id: int) -> dict | None:
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
    return _row_to_material(row) if row else None
