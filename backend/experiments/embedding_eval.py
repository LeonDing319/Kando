"""Local embedding experiment with SigLIP 2.

It does two things:
1. For every material in materials.csv, compute three vectors (image, title plus body, title only)
   and save them to a cache file.
2. Simulate real ingestion: materials arrive one at a time in upload order, each is compared with
   the existing themes, joins the closest one if it is close enough and otherwise starts a new theme.
   The category column of the materials table is then used as ground truth to score the grouping.

Usage:
    ./venv/bin/python experiments/embedding_eval.py google/siglip2-base-patch16-256
"""

import csv
import random
import sys
from collections import Counter
from math import comb
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from transformers import AutoModel, AutoProcessor

ROOT = Path(__file__).resolve().parents[2]
CSV_PATH = ROOT / "materials" / "materials.csv"
IMAGES_DIR = ROOT / "materials" / "images"
CACHE_DIR = Path(__file__).resolve().parent / "cache"

# The configurations to compare: display name, image weight, which text vector to use
CONFIGS = [
    ("Image only", 1.0, "full"),
    ("Image 0.7, text 0.3", 0.7, "full"),
    ("Image 0.5, text 0.5", 0.5, "full"),
    ("Image 0.7, title 0.3", 0.7, "title"),
    ("Image 0.5, title 0.5", 0.5, "title"),
    ("Text only (reference)", 0.0, "full"),
]
THRESHOLDS = np.round(np.arange(0.10, 0.96, 0.01), 2)
SHUFFLES = 30  # Upload order affects the result, so average over 30 shuffled orders


def load_rows() -> list[dict]:
    with open(CSV_PATH, newline="") as f:
        return list(csv.DictReader(f))


# ---------- Step 1: compute the vectors ----------

def embed_all(model_name: str, rows: list[dict]) -> dict[str, np.ndarray]:
    cache = CACHE_DIR / (model_name.replace("/", "__") + ".npz")
    if cache.exists():
        return dict(np.load(cache))

    if "siglip" in model_name.lower():
        vectors = embed_siglip(model_name, rows)
    else:
        vectors = embed_sentence_transformers(model_name, rows)

    CACHE_DIR.mkdir(exist_ok=True)
    np.savez(cache, **vectors)
    return vectors


def embed_sentence_transformers(model_name: str, rows: list[dict]) -> dict[str, np.ndarray]:
    """EmbeddingGemma 2 and Qwen3 VL Embedding can both read images and text directly through
    sentence transformers. Default settings are used throughout, with no task instruction, so the
    comparison with SigLIP 2 measures the models themselves."""
    from sentence_transformers import SentenceTransformer

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    # Gemma produces NaN values in half precision float16, so bfloat16 is used for all models
    model = SentenceTransformer(
        model_name, device=device, trust_remote_code=True,
        model_kwargs={"dtype": torch.bfloat16},
    )

    def load(r: dict) -> Image.Image:
        # Large models split the image into patches at its native resolution, and an oversized
        # image can exhaust memory, so every image is scaled down to a long side of 1024
        img = Image.open(IMAGES_DIR / r["image"]).convert("RGB")
        img.thumbnail((1024, 1024))
        return img

    def encode(items: list) -> np.ndarray:
        return np.asarray(model.encode(items, batch_size=4, normalize_embeddings=True), dtype=np.float32)

    return {
        "image": encode([load(r) for r in rows]),
        "full": encode([f"{r['title']}. {r['body']}" for r in rows]),
        "title": encode([r["title"] for r in rows]),
    }


def embed_siglip(model_name: str, rows: list[dict]) -> dict[str, np.ndarray]:
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    model = AutoModel.from_pretrained(model_name).to(device).eval()
    processor = AutoProcessor.from_pretrained(model_name)

    def normalize(out) -> np.ndarray:
        # Recent transformers versions return an output object; the actual vector is in pooler_output
        t = out.pooler_output
        t = t / t.norm(dim=-1, keepdim=True)
        return t.float().cpu().numpy()

    with torch.no_grad():
        images = [Image.open(IMAGES_DIR / r["image"]).convert("RGB") for r in rows]
        img_inputs = processor(images=images, return_tensors="pt").to(device)
        img_vec = normalize(model.get_image_features(**img_inputs))

        def embed_texts(texts: list[str]) -> np.ndarray:
            # SigLIP 2 was trained with text padded to a fixed 64 tokens; anything longer is truncated
            inputs = processor(
                text=texts, padding="max_length", max_length=64,
                truncation=True, return_tensors="pt",
            ).to(device)
            return normalize(model.get_text_features(**inputs))

        full_vec = embed_texts([f"{r['title']}. {r['body']}" for r in rows])
        title_vec = embed_texts([r["title"] for r in rows])

    return {"image": img_vec, "full": full_vec, "title": title_vec}


# ---------- Step 2: simulate ingestion and grouping ----------

def online_cluster(img: np.ndarray, txt: np.ndarray, w: float, threshold: float, order) -> list[int]:
    """Same as in the project: each theme keeps a centre, a new material is compared with every
    theme centre, and it joins the most similar theme if that is close enough, otherwise it starts
    a new theme. Image and text each have their own centre, and the two similarities are combined
    as a weighted sum."""
    img_centers, txt_centers, counts = [], [], []
    labels = [0] * len(order)
    for i in order:
        best, best_sim = -1, -1.0
        for k in range(len(counts)):
            ci = img_centers[k] / np.linalg.norm(img_centers[k])
            ct = txt_centers[k] / np.linalg.norm(txt_centers[k])
            sim = w * float(img[i] @ ci) + (1 - w) * float(txt[i] @ ct)
            if sim > best_sim:
                best, best_sim = k, sim
        if best >= 0 and best_sim >= threshold:
            n = counts[best]
            img_centers[best] = (img_centers[best] * n + img[i]) / (n + 1)
            txt_centers[best] = (txt_centers[best] * n + txt[i]) / (n + 1)
            counts[best] = n + 1
            labels[i] = best
        else:
            img_centers.append(img[i].copy())
            txt_centers.append(txt[i].copy())
            counts.append(1)
            labels[i] = len(counts) - 1
    return labels


def adjusted_rand_index(truth: list[str], pred: list[int]) -> float:
    """Agreement between the grouping and the ground truth: 1 is a perfect match, 0 is what
    random grouping would give."""
    pairs = Counter(zip(truth, pred))
    a = Counter(truth)
    b = Counter(pred)
    n = len(truth)
    index = sum(comb(v, 2) for v in pairs.values())
    sum_a = sum(comb(v, 2) for v in a.values())
    sum_b = sum(comb(v, 2) for v in b.values())
    expected = sum_a * sum_b / comb(n, 2)
    max_index = (sum_a + sum_b) / 2
    return 0.0 if max_index == expected else (index - expected) / (max_index - expected)


def purity(truth: list[str], pred: list[int]) -> float:
    """In each group the majority category counts as correct and the rest as wrongly merged.
    Returns the share of all materials that are correct."""
    groups: dict[int, Counter] = {}
    for t, p in zip(truth, pred):
        groups.setdefault(p, Counter())[t] += 1
    return sum(c.most_common(1)[0][1] for c in groups.values()) / len(truth)


def pair_precision_recall(truth: list[str], pred: list[int]) -> tuple[float, float]:
    """Pairwise metrics, matching the PRD:
    precision: of the pairs of images placed in the same group, the share that truly share a category
    recall: of the pairs of images that truly share a category, the share placed in the same group"""
    together = same = hit = 0
    n = len(truth)
    for i in range(n):
        for j in range(i + 1, n):
            t = truth[i] == truth[j]
            p = pred[i] == pred[j]
            together += p
            same += t
            hit += p and t
    precision = hit / together if together else 1.0
    return precision, hit / same


def nearest_neighbor_accuracy(img, txt, w, truth) -> float:
    """No grouping: only checks whether each material's most similar other material is in the same
    category. Independent of the threshold, so it reflects the quality of the vectors themselves."""
    sim = w * (img @ img.T) + (1 - w) * (txt @ txt.T)
    np.fill_diagonal(sim, -9)
    nn = sim.argmax(axis=1)
    return float(np.mean([truth[i] == truth[j] for i, j in enumerate(nn)]))


def evaluate(vectors: dict[str, np.ndarray], truth: list[str]) -> None:
    n = len(truth)
    rng = random.Random(0)
    orders = [list(range(n))] + [rng.sample(range(n), n) for _ in range(SHUFFLES - 1)]

    print(f"\n{n} materials, {len(set(truth))} ground truth categories: {dict(Counter(truth))}")
    print(f"Each configuration sweeps the threshold from {THRESHOLDS[0]} to {THRESHOLDS[-1]}, averaging over {SHUFFLES} shuffled orders per threshold\n")
    print(f"{'Config':<14}{'NN same':>8}{'Thresh':>6}{'Prec':>8}{'Recall':>8}{'Groups':>8}   Note")

    for name, w, text_mode in CONFIGS:
        img, txt = vectors["image"], vectors[text_mode]
        nn_acc = nearest_neighbor_accuracy(img, txt, w, truth)
        results = []
        for t in THRESHOLDS:
            ps, rs, ks = [], [], []
            for order in orders:
                pred = online_cluster(img, txt, w, t, order)
                p, r = pair_precision_recall(truth, pred)
                ps.append(p); rs.append(r); ks.append(len(set(pred)))
            results.append((float(t), float(np.mean(ps)), float(np.mean(rs)), float(np.mean(ks))))
        # Two points of interest: the highest recall reachable once precision meets the PRD target
        # of 90%, and the point that balances the two best (highest F1)
        ok = [x for x in results if x[1] >= 0.9]
        meet = max(ok, key=lambda x: x[2]) if ok else None
        f1 = max(results, key=lambda x: 2 * x[1] * x[2] / (x[1] + x[2] + 1e-9))
        for label, row in (("precision target met", meet), ("best F1", f1)):
            if row is None:
                print(f"{name:<14}{nn_acc:>10.0%}{'':>8}{'':>9}{'':>9}{'':>9}   {label}: not achievable")
                continue
            t, p, r, k = row
            print(f"{name:<14}{nn_acc:>10.0%}{t:>9.2f}{p:>9.0%}{r:>9.0%}{k:>9.1f}   {label}")


def main() -> None:
    model_name = sys.argv[1] if len(sys.argv) > 1 else "google/siglip2-base-patch16-256"
    rows = load_rows()
    vectors = embed_all(model_name, rows)
    print(f"Model: {model_name}")
    evaluate(vectors, [r["category"] for r in rows])


if __name__ == "__main__":
    main()
