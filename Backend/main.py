import os
import time
from contextlib import asynccontextmanager
from urllib.parse import quote
from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from db import init_db, list_themes, update_theme_center
from vector_store import (
    embed_text,
    embed_image,
    upsert_material,
    list_all_materials,
    invalidate_materials_cache,
)
from classify import classify_material, incremental_center
from llm import name_theme


IMAGES_DIR = "/Users/admin/Leon/AI/AI实践/VibeCoding/Kando/Image"
BACKEND_ORIGIN = "http://127.0.0.1:8000"


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    try:
        list_all_materials()
    except Exception:
        pass
    yield


app = FastAPI(title="Kando Backend", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3001", "http://localhost:3000"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static/images", StaticFiles(directory=IMAGES_DIR), name="images")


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
    invalidate_materials_cache()
    return result


def _to_preview(material: dict) -> dict:
    url = material.get("url") or ""
    preview_url = None
    if material.get("type") == "image" and url.startswith("local://"):
        filename = url[len("local://"):]
        preview_url = f"{BACKEND_ORIGIN}/static/images/{quote(filename)}"
    return {
        "id": material.get("id"),
        "url": url,
        "type": material.get("type"),
        "preview_url": preview_url,
    }


@app.post("/upload-image")
async def upload_image(
    file: UploadFile = File(...),
    title: str = Form(""),
    body: str = Form(""),
    theme_choice: str = Form("auto"),
):
    timestamp = int(time.time())
    original = file.filename or "upload.jpg"
    safe_name = f"{timestamp}_{original}"
    target_path = os.path.join(IMAGES_DIR, safe_name)
    contents = await file.read()
    with open(target_path, "wb") as f:
        f.write(contents)

    vector = embed_image(target_path)
    name_hint = (title or body or original).strip()

    if theme_choice == "auto":
        result = classify_material(
            material_vector=vector,
            material_text=name_hint,
            name_generator=name_theme,
        )
    else:
        try:
            theme_id = int(theme_choice)
        except ValueError:
            raise HTTPException(status_code=400, detail="invalid theme_choice")
        target_theme = next((t for t in list_themes() if t["id"] == theme_id), None)
        if target_theme is None:
            raise HTTPException(status_code=404, detail="theme not found")
        new_center = incremental_center(
            target_theme["center_vector"],
            target_theme["member_count"],
            vector,
        )
        new_count = target_theme["member_count"] + 1
        update_theme_center(theme_id, new_center, new_count)
        result = {
            "action": "attach",
            "theme_id": theme_id,
            "theme_name": target_theme["name"],
            "similarity": None,
        }

    upsert_material(
        url=f"local://{safe_name}",
        material_type="image",
        theme_id=str(result["theme_id"]),
        text_content=name_hint,
    )
    invalidate_materials_cache()
    return result


@app.get("/themes")
def themes():
    rows = list_themes()
    materials = list_all_materials()
    grouped: dict[str, list[dict]] = {}
    for m in materials:
        grouped.setdefault(m["theme_id"], []).append(_to_preview(m))
    return [
        {
            "id": r["id"],
            "name": r["name"],
            "member_count": r["member_count"],
            "created_at": r["created_at"],
            "materials": grouped.get(str(r["id"]), []),
        }
        for r in rows
    ]
