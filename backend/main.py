import json
import os
import queue
import threading
import time
from contextlib import asynccontextmanager
from urllib.parse import quote
from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import db
import embedding
from agent import proactive
from db import IMAGES_DIR, UPLOADS_DIR
from classify import classify, attach, classify_lock
from graph import compute_links
from llm import LLMError
from agent.execute import ExecuteError
from agent.expand import run_expand, ExpandError
from agent.profile import ProfileError


BACKEND_ORIGIN = "http://127.0.0.1:8000"


def classify_pending_materials() -> None:
    """后台任务：把还没分组的图片素材（比如刚导入的示例素材）按顺序逐张分组。
    某张失败就跳过，留到下次启动再分。"""
    embedding.warm_up()
    for m in db.list_unassigned_images():
        path = db.image_file(m["url"])
        if path is None or not path.exists():
            print(f"[分组] 找不到图片，跳过：{m['url']}")
            continue
        try:
            result = classify(
                str(path), m["title"],
                lambda tid, iv, tv, mid=m["id"]: db.assign_material(mid, tid, iv, tv),
            )
            print(f"[分组] {m['title']} → {result['theme_name']}")
        except LLMError as e:
            print(f"[分组] {m['title']} 失败，下次启动再分：{e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    db.seed_materials_from_csv()
    threading.Thread(target=classify_pending_materials, daemon=True).start()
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
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static/uploads", StaticFiles(directory=UPLOADS_DIR), name="uploads")

# 素材地址前缀 → 后端静态图片路径
STATIC_ROUTES = {"local://": "/static/images/", "upload://": "/static/uploads/"}


@app.get("/health")
def health():
    return {"status": "ok"}


def _to_preview(material: dict) -> dict:
    url = material.get("url") or ""
    preview_url = None
    # 用户的图和 Agent 带回节点的图都按地址前缀换成后端图片路径；没有图的节点地址是空的
    for prefix, route in STATIC_ROUTES.items():
        if url.startswith(prefix):
            preview_url = f"{BACKEND_ORIGIN}{route}{quote(url[len(prefix):])}"
    return {
        "id": material.get("id"),
        "url": url,
        "type": material.get("type"),
        "theme_id": material.get("theme_id", ""),
        "preview_url": preview_url,
        "title": material.get("title", ""),
        "body": material.get("body", ""),
        "source": material.get("source", ""),
        "trace": material.get("trace"),
        "created_at": material.get("created_at"),
    }


@app.post("/upload-image")
async def upload_image(
    file: UploadFile = File(...),
    title: str = Form(...),
    body: str = Form(""),
    theme_choice: str = Form("auto"),
):
    title = title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="title is required")

    safe_name = f"{int(time.time())}_{file.filename or 'upload.jpg'}"
    target_path = UPLOADS_DIR / safe_name
    target_path.write_bytes(await file.read())

    def save(theme_id: int, image_vec: list[float], title_vec: list[float]) -> None:
        db.insert_material(
            url=f"upload://{safe_name}", material_type="image", theme_id=str(theme_id),
            title=title, body=body, image_vector=image_vec, title_vector=title_vec,
        )

    if theme_choice == "auto":
        try:
            result = await run_in_threadpool(classify, str(target_path), title, save)
            await run_in_threadpool(proactive.record, result["theme_id"], "upload")
            return result
        except LLMError as e:
            target_path.unlink(missing_ok=True)  # 分类失败就不留这张图，免得出现没有主题的素材
            raise HTTPException(status_code=502, detail=str(e))

    # 用户手动选了主题：直接归入，不走大模型
    try:
        theme_id = int(theme_choice)
    except ValueError:
        target_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="invalid theme_choice")

    def attach_manually() -> dict:
        image_vec = embedding.embed_image(str(target_path))
        title_vec = embedding.embed_title(title)
        with classify_lock:
            theme = db.get_theme(theme_id)
            if theme is None:
                return {}
            attach(theme, image_vec, title_vec)
            save(theme_id, image_vec, title_vec)
        return {"action": "attach", "theme_id": theme_id, "theme_name": theme["name"]}

    result = await run_in_threadpool(attach_manually)
    if not result:
        target_path.unlink(missing_ok=True)
        raise HTTPException(status_code=404, detail="theme not found")
    await run_in_threadpool(proactive.record, theme_id, "upload")
    return result


@app.get("/materials")
def materials():
    rows = db.list_all_materials()
    return [_to_preview(m) for m in rows]


class MaterialTextUpdate(BaseModel):
    title: str = ""
    body: str = ""


@app.patch("/materials/{material_id}")
def patch_material(material_id: int, payload: MaterialTextUpdate):
    db.update_material_text(material_id, payload.title, payload.body)
    return {"ok": True, "id": material_id}


@app.delete("/materials/{material_id}")
def del_material(material_id: int):
    material = db.get_material(material_id)
    db.delete_material(material_id)
    # 删掉的是 Agent 带回的节点：算一次明确的拒绝，给这个主题降温
    if material and material["type"] == "agent_expansion" and material["theme_id"]:
        proactive.record(int(material["theme_id"]), "delete_node", material_id)
    return {"ok": True, "id": material_id}


@app.get("/themes/{theme_id}/graph")
def theme_graph(theme_id: int):
    materials = [m for m in db.list_all_materials() if m["theme_id"] == str(theme_id)]
    nodes = []
    for m in materials:
        n = _to_preview(m)
        n["id"] = str(n["id"])
        nodes.append(n)
    return {"nodes": nodes, "links": compute_links(materials)}


def save_agent_node(theme_id: int, result: dict) -> dict:
    """把 Agent 带回的节点存进素材表，返回和图谱节点一样格式的数据。"""
    image_file = result.get("image_file")
    material_id = db.insert_material(
        url=f"upload://{image_file}" if image_file else "",
        material_type="agent_expansion",
        theme_id=str(theme_id),
        title=result["title"],
        body=result["body"],
        source=result["source_url"],
        image_vector=result["image_vector"],
        title_vector=result["title_vector"],
        trace=result["trace"],
    )
    saved = next(m for m in db.list_all_materials() if m["id"] == material_id)
    return _to_preview(saved)


proactive.save_node = save_agent_node


class UserEvent(BaseModel):
    theme_id: int
    kind: str
    material_id: int | None = None


@app.post("/events")
def add_event(event: UserEvent):
    """前端上报用户动作：进入主题、看图超过 5 秒、点开 Agent 带回的节点。"""
    if event.kind not in ("enter", "dwell", "open_node"):
        raise HTTPException(status_code=400, detail="unknown event kind")
    if db.get_theme(event.theme_id) is None:
        raise HTTPException(status_code=404, detail="theme not found")
    proactive.record(event.theme_id, event.kind, event.material_id)
    return {"ok": True}


@app.get("/proactive/status")
def proactive_status():
    return proactive.status()


@app.post("/themes/{theme_id}/agent/run")
def run_agent(theme_id: int):
    """跑一轮 Agent，边跑边把每一步推给前端：每行一个 JSON。
    中间是 {"type": "step", ...}，最后是 {"type": "node", "node": ...} 或 {"type": "error", "message": ...}。"""
    if db.get_theme(theme_id) is None:
        raise HTTPException(status_code=404, detail="theme not found")

    events: queue.Queue = queue.Queue()
    finished = object()

    def work() -> None:
        try:
            result = run_expand(theme_id, emit=events.put)
            events.put({"type": "node", "node": save_agent_node(theme_id, result)})
        except (ExpandError, ExecuteError, ProfileError, LLMError) as e:
            events.put({"type": "error", "message": str(e)})
        finally:
            events.put(finished)

    threading.Thread(target=work, daemon=True).start()

    def stream():
        while (event := events.get()) is not finished:
            yield json.dumps(event, ensure_ascii=False) + "\n"

    return StreamingResponse(stream(), media_type="application/x-ndjson")


@app.get("/themes")
def themes():
    rows = db.list_themes()
    materials = db.list_all_materials()
    grouped: dict[str, list[dict]] = {}
    for m in materials:
        grouped.setdefault(m["theme_id"], []).append(_to_preview(m))
    return [
        {
            "id": r["id"],
            "name": r["name"],
            "member_count": r["member_count"],
            "created_at": r["created_at"],
            "cover_id": r["cover_id"],
            "materials": grouped.get(str(r["id"]), []),
        }
        for r in rows
    ]
