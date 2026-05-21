import base64
import os
from dotenv import load_dotenv
from vikingdb import IAM
from vikingdb.vector import (
    VikingDB,
    EmbeddingRequest,
    EmbeddingModelOpt,
    EmbeddingData,
    FullModalData,
    UpsertDataRequest,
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


def upsert_material(
    *,
    url: str,
    material_type: str,
    theme_id: str,
    image_url: str | None = None,
    text_content: str | None = None,
) -> str:
    record: dict = {
        "url": url,
        "type": material_type,
        "theme_id": theme_id,
    }
    if image_url:
        record["image"] = image_url
    if text_content:
        record["text"] = text_content
    response = _collection_client.upsert(UpsertDataRequest(data=[record]))
    return response.request_id
