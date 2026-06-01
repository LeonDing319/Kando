import asyncio
import os
import time
from contextlib import asynccontextmanager
from urllib.parse import quote
from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from db import init_db, list_themes, update_theme_center, update_theme_name
from vector_store import (
    embed_image,
    upsert_material,
    update_material_text,
    delete_material,
    list_all_materials,
    invalidate_materials_cache,
)
from classify import classify_material, incremental_center, _local_paths_for_theme
from graph import get_vectors, compute_links
from llm import name_theme
from agent.expand import run_expand, ExpandError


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


@app.get("/health")
def health():
    return {"status": "ok"}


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
        "title": material.get("title", ""),
        "body": material.get("body", ""),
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

    if theme_choice == "auto":
        result = classify_material(
            material_vector=vector,
            image_path=target_path,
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
        all_paths = _local_paths_for_theme(theme_id) + [target_path]
        new_name = name_theme(all_paths)
        update_theme_name(theme_id, new_name)
        result = {
            "action": "attach",
            "theme_id": theme_id,
            "theme_name": new_name,
            "similarity": None,
        }

    upsert_material(
        url=f"local://{safe_name}",
        material_type="image",
        theme_id=str(result["theme_id"]),
        title=title or original,
        body=body,
    )
    invalidate_materials_cache()
    return result


@app.get("/materials")
def materials():
    rows = list_all_materials()
    return [_to_preview(m) for m in rows]


class MaterialTextUpdate(BaseModel):
    title: str = ""
    body: str = ""


@app.patch("/materials/{material_id}")
def patch_material(material_id: int, payload: MaterialTextUpdate):
    update_material_text(material_id, payload.title, payload.body)
    return {"ok": True, "id": material_id}


@app.delete("/materials/{material_id}")
def del_material(material_id: int):
    delete_material(material_id)
    return {"ok": True, "id": material_id}


@app.get("/themes/{theme_id}/graph")
def theme_graph(theme_id: int):
    materials = [
        m for m in list_all_materials()
        if str(m.get("theme_id")) == str(theme_id)
    ]
    vectors = get_vectors(materials)
    links = compute_links(vectors)
    nodes = []
    for m in materials:
        n = _to_preview(m)
        n["id"] = str(n["id"])
        nodes.append(n)
    return {"nodes": nodes, "links": links}


@app.post("/themes/{theme_id}/expand")
async def expand_theme(theme_id: int):
    target_theme = next((t for t in list_themes() if t["id"] == theme_id), None)
    if target_theme is None:
        raise HTTPException(status_code=404, detail="theme not found")

    try:
        result = await run_expand(theme_id)
    except ExpandError as e:
        raise HTTPException(status_code=500, detail=f"Agent failed: {e}")

    title = result.get("title", "")
    body = result.get("body", "")
    sources = result.get("sources", []) or []

    if sources:
        sources_block = "\n\nSources:\n" + "\n".join(f"• {url}" for url in sources)
        body = body + sources_block

    upsert_material(
        url="",
        material_type="agent_expansion",
        theme_id=str(theme_id),
        title=title,
        body=body,
    )
    invalidate_materials_cache()

    for _ in range(15):
        materials = await asyncio.to_thread(list_all_materials)
        if any(
            m.get("title") == title
            and str(m.get("theme_id")) == str(theme_id)
            and m.get("type") == "agent_expansion"
            for m in materials
        ):
            break
        await asyncio.sleep(2)
        invalidate_materials_cache()

    return {
        "ok": True,
        "theme_id": theme_id,
        "title": title,
        "body": body,
        "sources": sources,
    }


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
