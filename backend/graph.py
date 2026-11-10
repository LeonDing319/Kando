"""主题图谱的连线：组内每张图跟最像的 3 张连线，相似度用入库时存好的 Qwen 图片向量算。"""

import numpy as np

TOP_K = 3


def compute_links(materials: list[dict]) -> list[dict]:
    items = [m for m in materials if m.get("image_vector")]
    if len(items) < 2:
        return []
    ids = [str(m["id"]) for m in items]
    vecs = np.asarray([m["image_vector"] for m in items], dtype=np.float32)
    vecs = vecs / np.linalg.norm(vecs, axis=1, keepdims=True)
    sims = vecs @ vecs.T

    edges: dict[tuple[str, str], float] = {}
    for i in range(len(ids)):
        order = [j for j in np.argsort(-sims[i]) if j != i][:TOP_K]
        for j in order:
            a, b = sorted((ids[i], ids[j]))
            edges[(a, b)] = max(edges.get((a, b), -1.0), float(sims[i, j]))
    return [{"source": a, "target": b, "similarity": round(s, 4)} for (a, b), s in edges.items()]
