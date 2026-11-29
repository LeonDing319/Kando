"""Two stage grouping experiment: stage 1 uses Qwen embeddings to shortlist candidate themes,
stage 2 lets a multimodal LLM decide.

The flow matches real ingestion, with materials arriving one at a time:
1. Stage 1: compute the similarity between the new material and every existing theme (image 50%,
   title 50%) and take the K most similar themes as candidates, with no threshold.
2. Stage 2: give the new image, its title and the candidate themes to the LLM, which decides
   which theme to join or whether to create a new one.
Finally the category column of the materials table is used as ground truth to compute precision
and recall, for comparison with the embedding only results.

Usage:
    ./venv/bin/python experiments/llm_rerank_eval.py
"""

import json
import random
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import embedding_eval as base  # Reuse material loading, the vector cache, and precision and recall

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import llm  # Stage 2 uses the project's own prompt and call path, so this tests the production version

EMBED_MODEL = "Qwen/Qwen3-VL-Embedding-2B"
IMAGE_WEIGHT = 0.5      # Stage 1 weights image and title equally
TOP_K = 5               # Number of candidate themes stage 1 passes to the LLM
ORDERS = 5              # Number of shuffled orders to average over (each needs 51 LLM calls, so fewer than for embedding only)
# With --no-embed: skip stage 1 and give the LLM every theme, in creation order, for each image
NO_EMBED = "--no-embed" in sys.argv


def run_one_order(order, rows, img, txt, images_b64) -> tuple[list[int], list[dict]]:
    """Run all 51 images in one upload order. Returns the theme id assigned to each image and a
    record of the decision made at each step."""
    themes = []   # Each theme: id, name, image centre, text centre, member count, member titles
    labels = [0] * len(rows)
    log = []
    for i in order:
        # Stage 1: compute the similarity with every theme and take the top K, with no threshold
        scored = []
        for t in themes:
            ci = t["img"] / np.linalg.norm(t["img"])
            ct = t["txt"] / np.linalg.norm(t["txt"])
            sim = IMAGE_WEIGHT * float(img[i] @ ci) + (1 - IMAGE_WEIGHT) * float(txt[i] @ ct)
            scored.append((sim, t))
        if NO_EMBED:
            candidates = themes
        else:
            scored.sort(key=lambda x: -x[0])
            candidates = [t for _, t in scored[:TOP_K]]

        # Stage 2: the LLM decides
        decision = llm.decide_theme(images_b64[i], rows[i]["title"], candidates)
        chosen = next((t for t in candidates if decision.get("action") == "join"
                       and t["id"] == decision.get("theme_id")), None)
        if chosen:
            n = chosen["count"]
            chosen["img"] = (chosen["img"] * n + img[i]) / (n + 1)
            chosen["txt"] = (chosen["txt"] * n + txt[i]) / (n + 1)
            chosen["count"] = n + 1
            chosen["titles"].append(rows[i]["title"])
        else:  # A new theme, or the LLM returned an id that is not among the candidates; both create a new theme
            chosen = {"id": len(themes) + 1, "name": decision.get("name", f"Theme {len(themes) + 1}"),
                      "img": img[i].copy(), "txt": txt[i].copy(), "count": 1,
                      "titles": [rows[i]["title"]]}
            themes.append(chosen)
        labels[i] = chosen["id"]
        log.append({"title": rows[i]["title"], "truth": rows[i]["category"],
                    "decision": decision, "theme": chosen["name"]})
    return labels, log


def main() -> None:
    rows = base.load_rows()
    truth = [r["category"] for r in rows]
    vectors = base.embed_all(EMBED_MODEL, rows)
    img, txt = vectors["image"], vectors["title"]
    images_b64 = [llm.image_to_base64(str(base.IMAGES_DIR / r["image"])) for r in rows]

    rng = random.Random(0)
    n = len(rows)
    orders = [list(range(n))] + [rng.sample(range(n), n) for _ in range(ORDERS - 1)]

    # The orders are independent of each other and run in parallel; within one order the images
    # must be processed strictly one after another
    with ThreadPoolExecutor(max_workers=ORDERS) as pool:
        results = list(pool.map(lambda o: run_one_order(o, rows, img, txt, images_b64), orders))

    ps, rs, ks = [], [], []
    for labels, _ in results:
        p, r = base.pair_precision_recall(truth, labels)
        ps.append(p); rs.append(r); ks.append(len(set(labels)))
    setup = f"{llm.DEEPSEEK_MODEL} only, seeing every theme each time" if NO_EMBED else f"Two stage ({EMBED_MODEL} shortlists the top {TOP_K}, {llm.DEEPSEEK_MODEL} decides)"
    print(f"{setup}, averaged over {ORDERS} shuffled orders")
    print(f"Precision {np.mean(ps):.0%}, recall {np.mean(rs):.0%}, {np.mean(ks):.1f} groups on average")
    for k, (p, r, g) in enumerate(zip(ps, rs, ks)):
        print(f"  Order {k + 1}: precision {p:.0%}, recall {r:.0%}, {g} groups")

    # Save the grouping details of every order, to make it easy to see where the errors are
    out = Path(__file__).resolve().parent / "cache" / "llm_rerank_log.json"
    out.write_text(json.dumps([log for _, log in results], ensure_ascii=False, indent=1))
    for k, (_, log) in enumerate(results):
        groups: dict[str, list[str]] = {}
        for item in log:
            groups.setdefault(item["theme"], []).append(item["truth"])
        print(f"\nGroups for order {k + 1} (theme name: ground truth of each image in the group)")
        for name, members in groups.items():
            counts = {t: members.count(t) for t in dict.fromkeys(members)}
            print(f"  {name}: " + ", ".join(f"{t} {c}" for t, c in counts.items()))

if __name__ == "__main__":
    main()
