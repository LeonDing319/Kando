"""两段式分类。

一阶段：新素材跟每个主题算相似度（图片 50%、标题 50%），取最像的 5 个主题当候选，不设门槛。
二阶段：把新图片、标题和候选主题交给 DeepSeek，由它决定归入哪个，或者新建。
参数来自 backend/experiments 里的实验，结果记在 PRD 的双阶段多模态分类一节。
"""

import threading
from typing import Callable

import numpy as np

import db
import embedding
import llm

IMAGE_WEIGHT = 0.5  # 一阶段图片权重，标题占剩下的一半
TOP_K = 5           # 一阶段交给大模型的候选主题数

# 分类会改主题中心，同一时间只让一张图在分，避免后台分组和用户上传互相覆盖
classify_lock = threading.Lock()


def _unit(v: list[float]) -> np.ndarray:
    a = np.asarray(v, dtype=np.float32)
    return a / np.linalg.norm(a)


def similarity(theme: dict, image_vec: list[float], title_vec: list[float]) -> float:
    """图片对图片中心、标题对标题中心各算余弦相似度，按权重加起来。"""
    img_sim = float(_unit(image_vec) @ _unit(theme["image_center"]))
    title_sim = float(_unit(title_vec) @ _unit(theme["title_center"]))
    return IMAGE_WEIGHT * img_sim + (1 - IMAGE_WEIGHT) * title_sim


def pick_candidates(themes: list[dict], image_vec: list[float], title_vec: list[float]) -> list[dict]:
    """一阶段：按相似度从高到低排，取前 TOP_K 个。"""
    ranked = sorted(themes, key=lambda t: similarity(t, image_vec, title_vec), reverse=True)
    return ranked[:TOP_K]


def _running_mean(center: list[float], count: int, new: list[float]) -> list[float]:
    """主题中心是组里所有向量的平均，新成员进来时增量更新。"""
    return ((np.asarray(center) * count + np.asarray(new)) / (count + 1)).tolist()


def attach(theme: dict, image_vec: list[float], title_vec: list[float]) -> None:
    db.update_theme_centers(
        theme["id"],
        _running_mean(theme["image_center"], theme["member_count"], image_vec),
        _running_mean(theme["title_center"], theme["member_count"], title_vec),
        theme["member_count"] + 1,
    )


def _titles_by_theme() -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for m in db.list_all_materials():
        if m["type"] == "image" and m["theme_id"]:
            out.setdefault(m["theme_id"], []).append(m["title"])
    return out


def classify(image_path: str, title: str,
             save_material: Callable[[int, list[float], list[float]], None]) -> dict:
    """给一张新图分主题，更新主题表，再调用 save_material(主题编号, 图片向量, 标题向量) 写入素材。
    写素材也放在锁里，保证下一张图看到的主题和组内标题是完整的。"""
    image_vec = embedding.embed_image(image_path)
    title_vec = embedding.embed_title(title)

    with classify_lock:
        themes = db.list_themes()
        candidates = pick_candidates(themes, image_vec, title_vec)
        titles = _titles_by_theme()
        decision = llm.decide_theme(
            llm.image_to_base64(image_path),
            title,
            [{"id": t["id"], "name": t["name"], "titles": titles.get(str(t["id"]), [])}
             for t in candidates],
        )

        name = (decision.get("name") or "Untitled").strip()[:50]
        chosen = None
        if decision.get("action") == "join":
            chosen = next((t for t in candidates if t["id"] == decision.get("theme_id")), None)
        else:
            # 模型要新建，但起的名字跟已有主题重名，说明其实是同一类，直接归进去
            chosen = next((t for t in themes if t["name"].lower() == name.lower()), None)

        if chosen is not None:
            attach(chosen, image_vec, title_vec)
            result = {"action": "attach", "theme_id": chosen["id"], "theme_name": chosen["name"]}
        else:
            # 新建，或者模型给了不在候选里的编号，都按新建处理
            theme_id = db.create_theme(name, image_vec, title_vec)
            result = {"action": "create", "theme_id": theme_id, "theme_name": name}

        save_material(result["theme_id"], image_vec, title_vec)
    return result
