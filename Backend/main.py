from contextlib import asynccontextmanager
from fastapi import FastAPI
from pydantic import BaseModel

from db import init_db, list_themes
from vector_store import embed_text, upsert_material
from classify import classify_material
from llm import name_theme


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(title="Kando Backend", lifespan=lifespan)


class UploadRequest(BaseModel):
    text: str
    url: str = ""
    type: str = "text"


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/upload")
def upload(req: UploadRequest):
    vector = embed_text(req.text)
    result = classify_material(
        material_vector=vector,
        material_text=req.text,
        name_generator=name_theme,
    )
    upsert_material(
        url=req.url,
        material_type=req.type,
        theme_id=str(result["theme_id"]),
        text_content=req.text,
    )
    return result


@app.get("/themes")
def themes():
    rows = list_themes()
    return [
        {
            "id": r["id"],
            "name": r["name"],
            "member_count": r["member_count"],
            "created_at": r["created_at"],
        }
        for r in rows
    ]
