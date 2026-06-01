import base64
import json
import os
import time
import threading
from dotenv import load_dotenv
from vikingdb import IAM
from vikingdb.vector import (
    VikingDB,
    EmbeddingRequest,
    EmbeddingModelOpt,
    EmbeddingData,
    FullModalData,
    UpsertDataRequest,
    UpdateDataRequest,
    DeleteDataRequest,
    SearchByRandomRequest,
)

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
_collection_client = _client.collection(
    collection_name=os.environ["VIKINGDB_COLLECTION"]
)
_index_client = _client.index(
    collection_name=os.environ["VIKINGDB_COLLECTION"],
    index_name=os.environ["VIKINGDB_INDEX"],
)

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


_materials_cache: tuple[float, list[dict]] | None = None
_materials_cache_lock = threading.Lock()
MATERIALS_CACHE_TTL = 60.0


def _parse_text_field(raw: str | None) -> tuple[str, str]:
    if not raw:
        return "", ""
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            return data.get("title", "") or "", data.get("body", "") or ""
    except (json.JSONDecodeError, TypeError):
        pass
    return raw, ""


def _fetch_all_materials(limit: int) -> list[dict]:
    response = _index_client.search_by_random(SearchByRandomRequest(limit=limit))
    if not response.result or not response.result.data:
        return []
    out: list[dict] = []
    for item in response.result.data:
        fields = item.fields or {}
        title, body = _parse_text_field(fields.get("text"))
        out.append(
            {
                "id": item.id,
                "url": fields.get("url"),
                "type": fields.get("type"),
                "theme_id": str(fields.get("theme_id", "")),
                "title": title,
                "body": body,
                "image": fields.get("image"),
            }
        )
    return out


def list_all_materials(limit: int = 500) -> list[dict]:
    global _materials_cache
    now = time.time()
    cached = _materials_cache
    if cached and now - cached[0] < MATERIALS_CACHE_TTL:
        return cached[1]
    with _materials_cache_lock:
        cached = _materials_cache
        if cached and now - cached[0] < MATERIALS_CACHE_TTL:
            return cached[1]
        data = _fetch_all_materials(limit)
        _materials_cache = (time.time(), data)
        return data


def invalidate_materials_cache() -> None:
    global _materials_cache
    _materials_cache = None


def update_material_text(material_id: int, title: str, body: str) -> str:
    text_value = json.dumps({"title": title, "body": body}, ensure_ascii=False)
    response = _collection_client.update(
        UpdateDataRequest(data=[{"__AUTO_ID__": material_id, "text": text_value}])
    )
    invalidate_materials_cache()
    return response.request_id


def delete_material(material_id: int) -> str:
    response = _collection_client.delete(DeleteDataRequest(ids=[material_id]))
    invalidate_materials_cache()
    return response.request_id


def upsert_material(
    *,
    url: str,
    material_type: str,
    theme_id: str,
    image_url: str | None = None,
    title: str = "",
    body: str = "",
) -> str:
    record: dict = {
        "url": url,
        "type": material_type,
        "theme_id": theme_id,
    }
    if image_url:
        record["image"] = image_url
    if title or body:
        record["text"] = json.dumps({"title": title, "body": body}, ensure_ascii=False)
    response = _collection_client.upsert(UpsertDataRequest(data=[record]))
    return response.request_id
