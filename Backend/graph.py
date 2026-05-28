import threading
from typing import Optional

from classify import cosine_similarity, IMAGES_DIR
from vector_store import embed_image


TOP_K = 3
_vector_cache: dict[str, list[float]] = {}
_cache_lock = threading.Lock()


def _image_path(url: Optional[str]) -> Optional[str]:
    if not url or not url.startswith("local://"):
        return None
    filename = url[len("local://"):]
    p = IMAGES_DIR / filename
    return str(p) if p.exists() else None


def get_vectors(materials: list[dict]) -> dict[str, list[float]]:
    out: dict[str, list[float]] = {}
    for m in materials:
        mid = str(m["id"])
        with _cache_lock:
            cached = _vector_cache.get(mid)
        if cached is not None:
            out[mid] = cached
            continue
        path = _image_path(m.get("url"))
        if path is None:
            continue
        try:
            vec = embed_image(path)
        except Exception:
            continue
        with _cache_lock:
            _vector_cache[mid] = vec
        out[mid] = vec
    return out


def compute_links(vectors: dict[str, list[float]]) -> list[dict]:
    ids = list(vectors.keys())
    edge_set: dict[tuple[str, str], float] = {}
    for i in ids:
        sims = []
        for j in ids:
            if j == i:
                continue
            sims.append((j, cosine_similarity(vectors[i], vectors[j])))
        sims.sort(key=lambda x: -x[1])
        for j, s in sims[:TOP_K]:
            a, b = (i, j) if i < j else (j, i)
            key = (a, b)
            if key not in edge_set or s > edge_set[key]:
                edge_set[key] = s
    return [
        {"source": a, "target": b, "similarity": round(s, 4)}
        for (a, b), s in edge_set.items()
    ]
