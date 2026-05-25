import math
from pathlib import Path
from typing import Callable, Optional

import db
from vector_store import list_all_materials


THRESHOLD_ATTACH = 0.3
IMAGES_DIR = Path("/Users/admin/Leon/AI/AI实践/VibeCoding/Kando/Image")


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(x * x for x in b))
    if norm_a == 0 or norm_b == 0:
        return 0.0
    return dot / (norm_a * norm_b)


def find_best_theme(
    material_vector: list[float],
    themes: list[dict],
) -> tuple[Optional[dict], float]:
    if not themes:
        return None, 0.0
    best_theme = None
    best_sim = 0.0
    for theme in themes:
        sim = cosine_similarity(material_vector, theme["center_vector"])
        if sim > best_sim:
            best_sim = sim
            best_theme = theme
    return best_theme, best_sim


def incremental_center(
    old_center: list[float],
    old_count: int,
    new_vector: list[float],
) -> list[float]:
    new_count = old_count + 1
    return [
        (old_center[i] * old_count + new_vector[i]) / new_count
        for i in range(len(old_center))
    ]


def _local_paths_for_theme(theme_id: int) -> list[str]:
    paths = []
    for m in list_all_materials():
        if str(m.get("theme_id")) != str(theme_id):
            continue
        url = m.get("url") or ""
        if not url.startswith("local://"):
            continue
        filename = url[len("local://"):]
        p = IMAGES_DIR / filename
        if p.exists():
            paths.append(str(p))
    return paths


def classify_material(
    material_vector: list[float],
    image_path: str,
    name_generator: Callable[[list[str]], str],
) -> dict:
    themes = db.list_themes()
    best, sim = find_best_theme(material_vector, themes)

    if best is not None and sim >= THRESHOLD_ATTACH:
        new_center = incremental_center(
            best["center_vector"], best["member_count"], material_vector
        )
        new_count = best["member_count"] + 1
        db.update_theme_center(best["id"], new_center, new_count)
        all_paths = _local_paths_for_theme(best["id"]) + [image_path]
        new_name = name_generator(all_paths)
        db.update_theme_name(best["id"], new_name)
        return {
            "action": "attach",
            "theme_id": best["id"],
            "theme_name": new_name,
            "similarity": sim,
        }

    new_name = name_generator([image_path])
    theme_id = db.create_theme(name=new_name, center_vector=material_vector)
    return {
        "action": "create",
        "theme_id": theme_id,
        "theme_name": new_name,
        "similarity": sim,
    }
