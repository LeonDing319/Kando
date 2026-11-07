import base64
import os
import time
from dotenv import load_dotenv
from vikingdb import IAM
from vikingdb.vector import (
    VikingDB,
    EmbeddingRequest,
    EmbeddingModelOpt,
    EmbeddingData,
    FullModalData,
)

from db import get_connection

load_dotenv()


def _make_client() -> VikingDB:
    auth = IAM(
        ak=os.environ["VIKINGDB_AK"],
        sk=os.environ["VIKINGDB_SK"],
    )
    return VikingDB(
        host=os.environ["VIKINGDB_HOST"],
        region=os.environ["VIKINGDB_REGION"],
        auth=auth,
        scheme="https",
        timeout=30,
    )


_client = _make_client()
_embedding_client = _client.embedding()

DOUBAO_MODEL_NAME = "doubao-embedding-vision"
DOUBAO_MODEL_VERSION = "251215"


def embed_text(text: str) -> list[float]:
    request = EmbeddingRequest(
        dense_model=EmbeddingModelOpt(
            name=DOUBAO_MODEL_NAME, version=DOUBAO_MODEL_VERSION
        ),
        data=[EmbeddingData(full_modal_seq=[FullModalData(text=text)])],
    )
    response = _embedding_client.embedding(request)
    return list(response.result.data[0].dense)


def image_to_base64_uri(image_path: str) -> str:
    with open(image_path, "rb") as f:
        img_b64 = base64.b64encode(f.read()).decode()
    return f"base64://{img_b64}"


def embed_image(image_path: str) -> list[float]:
    image_value = image_to_base64_uri(image_path)
    request = EmbeddingRequest(
        dense_model=EmbeddingModelOpt(
            name=DOUBAO_MODEL_NAME, version=DOUBAO_MODEL_VERSION
        ),
        data=[EmbeddingData(full_modal_seq=[FullModalData(image=image_value)])],
    )
    response = _embedding_client.embedding(request)
    return list(response.result.data[0].dense)


def _row_to_material(row) -> dict:
    return {
        "id": row["id"],
        "url": row["url"],
        "type": row["type"],
        "theme_id": row["theme_id"],
        "title": row["title"],
        "body": row["body"],
    }


def list_all_materials() -> list[dict]:
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT id, url, type, theme_id, title, body FROM materials ORDER BY id"
        ).fetchall()
    return [_row_to_material(r) for r in rows]


def update_material_text(material_id: int, title: str, body: str) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE materials SET title = ?, body = ? WHERE id = ?",
            (title, body, material_id),
        )


def delete_material(material_id: int) -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM materials WHERE id = ?", (material_id,))


def upsert_material(
    *,
    url: str,
    material_type: str,
    theme_id: str,
    title: str = "",
    body: str = "",
) -> int:
    with get_connection() as conn:
        cur = conn.execute(
            "INSERT INTO materials (url, type, theme_id, title, body, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (url, material_type, theme_id, title, body, int(time.time())),
        )
        return cur.lastrowid
