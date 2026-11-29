"""Two stage classification: retrieve, then classify.

Stage 1 (retrieve): score the new save against every theme (image 50%, title 50%)
and keep the 5 closest themes as candidates. No threshold.
Stage 2 (classify): hand the new image, its title and the candidate themes to
DeepSeek, which decides which theme to join, or to create a new one.
Parameters come from the experiments in backend/experiments.
"""

import threading
from typing import Callable

import numpy as np

import db
import embedding
import llm

IMAGE_WEIGHT = 0.5  # stage 1 image weight; the title takes the other half
TOP_K = 5           # number of candidate themes stage 1 passes to the LLM

# Classifying updates theme centres, so only one image is classified at a time.
# This keeps background grouping and user uploads from overwriting each other.
classify_lock = threading.Lock()


def _unit(v: list[float]) -> np.ndarray:
    a = np.asarray(v, dtype=np.float32)
    return a / np.linalg.norm(a)


def similarity(theme: dict, image_vec: list[float], title_vec: list[float]) -> float:
    """Cosine similarity of image to image centre and title to title centre, weighted and summed."""
    img_sim = float(_unit(image_vec) @ _unit(theme["image_center"]))
    title_sim = float(_unit(title_vec) @ _unit(theme["title_center"]))
    return IMAGE_WEIGHT * img_sim + (1 - IMAGE_WEIGHT) * title_sim


def pick_candidates(themes: list[dict], image_vec: list[float], title_vec: list[float]) -> list[dict]:
    """Stage 1: rank themes by similarity, highest first, and keep the top TOP_K."""
    ranked = sorted(themes, key=lambda t: similarity(t, image_vec, title_vec), reverse=True)
    return ranked[:TOP_K]


def _running_mean(center: list[float], count: int, new: list[float]) -> list[float]:
    """A theme centre is the mean of all member vectors; update it incrementally for a new member."""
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
    """Assign a new image to a theme, update the theme table, then call
    save_material(theme id, image vector, title vector) to store the save.
    The save is written inside the lock so the next image sees complete themes and titles."""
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
            # The model asked for a new theme, but its name matches an existing one,
            # so it is the same kind of thing: join that theme instead.
            chosen = next((t for t in themes if t["name"].lower() == name.lower()), None)

        if chosen is not None:
            attach(chosen, image_vec, title_vec)
            result = {"action": "attach", "theme_id": chosen["id"], "theme_name": chosen["name"]}
        else:
            # A new theme, or the model returned an id outside the candidates: create one either way.
            theme_id = db.create_theme(name, image_vec, title_vec)
            result = {"action": "create", "theme_id": theme_id, "theme_name": name}

        save_material(result["theme_id"], image_vec, title_vec)
    return result
