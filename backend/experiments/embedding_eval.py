"""SigLIP 2 本地 embedding 实验。

做两件事：
1. 给 materials.csv 里每条素材算三个向量：图片、标题加正文、只有标题，存成缓存文件
2. 模拟真实入库：按顺序一条条进来，跟已有主题比相似度，够近就归入，不够近就新建，
   再拿素材表里的 category 当标准答案，算分得准不准

用法：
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

# 要比较的几种算法：名字，图片权重，文字用哪种
CONFIGS = [
    ("纯图片", 1.0, "full"),
    ("图七文三", 0.7, "full"),
    ("图文各半", 0.5, "full"),
    ("图七文三，只用标题", 0.7, "title"),
    ("图文各半，只用标题", 0.5, "title"),
    ("纯文字（参考）", 0.0, "full"),
]
THRESHOLDS = np.round(np.arange(0.10, 0.96, 0.01), 2)
SHUFFLES = 30  # 入库顺序会影响结果，随机打乱 30 次取平均


def load_rows() -> list[dict]:
    with open(CSV_PATH, newline="") as f:
        return list(csv.DictReader(f))


# ---------- 第一步：算向量 ----------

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
    """EmbeddingGemma 2 和 Qwen3 VL Embedding 都能用 sentence transformers 直接读图片和文字。
    统一用默认设置，不加任务指令，保证跟 SigLIP 2 比的是模型本身。"""
    from sentence_transformers import SentenceTransformer

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    # Gemma 用半精度 float16 会算出空值，统一用 bfloat16
    model = SentenceTransformer(
        model_name, device=device, trust_remote_code=True,
        model_kwargs={"dtype": torch.bfloat16},
    )

    def load(r: dict) -> Image.Image:
        # 大模型按原图分辨率切块，原图太大会占满内存，统一缩到长边 1024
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
        # 新版 transformers 返回一个结果包，真正的向量在 pooler_output 里
        t = out.pooler_output
        t = t / t.norm(dim=-1, keepdim=True)
        return t.float().cpu().numpy()

    with torch.no_grad():
        images = [Image.open(IMAGES_DIR / r["image"]).convert("RGB") for r in rows]
        img_inputs = processor(images=images, return_tensors="pt").to(device)
        img_vec = normalize(model.get_image_features(**img_inputs))

        def embed_texts(texts: list[str]) -> np.ndarray:
            # SigLIP 2 训练时文字固定补齐到 64 个词元，超出部分截掉
            inputs = processor(
                text=texts, padding="max_length", max_length=64,
                truncation=True, return_tensors="pt",
            ).to(device)
            return normalize(model.get_text_features(**inputs))

        full_vec = embed_texts([f"{r['title']}. {r['body']}" for r in rows])
        title_vec = embed_texts([r["title"] for r in rows])

    return {"image": img_vec, "full": full_vec, "title": title_vec}


# ---------- 第二步：模拟入库分组 ----------

def online_cluster(img: np.ndarray, txt: np.ndarray, w: float, threshold: float, order) -> list[int]:
    """跟项目里一样：每个主题记一个中心，新素材跟所有中心比，最像的够近就归入，否则新建。
    图片和文字各有自己的中心，相似度按权重加起来。"""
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
    """分组和标准答案的吻合度：1 是完全一致，0 相当于瞎分。"""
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
    """每组里占多数的那一类算对，其余算误并，看整体有多少比例分对。"""
    groups: dict[int, Counter] = {}
    for t, p in zip(truth, pred):
        groups.setdefault(p, Counter())[t] += 1
    return sum(c.most_common(1)[0][1] for c in groups.values()) / len(truth)


def pair_precision_recall(truth: list[str], pred: list[int]) -> tuple[float, float]:
    """跟 PRD 指标对齐，按「两两配对」算：
    精确率：被分进同一组的两张图里，真的同类的比例
    召回率：真的同类的两张图里，被分进同一组的比例"""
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
    """不分组，只看每张素材最像的另一张是不是同类。跟阈值无关，反映向量本身好不好。"""
    sim = w * (img @ img.T) + (1 - w) * (txt @ txt.T)
    np.fill_diagonal(sim, -9)
    nn = sim.argmax(axis=1)
    return float(np.mean([truth[i] == truth[j] for i, j in enumerate(nn)]))


def evaluate(vectors: dict[str, np.ndarray], truth: list[str]) -> None:
    n = len(truth)
    rng = random.Random(0)
    orders = [list(range(n))] + [rng.sample(range(n), n) for _ in range(SHUFFLES - 1)]

    print(f"\n素材 {n} 条，标准答案 {len(set(truth))} 类：{dict(Counter(truth))}")
    print(f"每种算法扫阈值 {THRESHOLDS[0]} 到 {THRESHOLDS[-1]}，每个阈值打乱入库顺序 {SHUFFLES} 次取平均\n")
    print(f"{'算法':<14}{'最近邻同类率':>8}{'阈值':>6}{'精确率':>8}{'召回率':>8}{'分组数':>8}   说明")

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
        # 两个看点：精确率达到 PRD 的 90% 时召回率最高能到多少；以及两者兼顾（F1 最高）的点
        ok = [x for x in results if x[1] >= 0.9]
        meet = max(ok, key=lambda x: x[2]) if ok else None
        f1 = max(results, key=lambda x: 2 * x[1] * x[2] / (x[1] + x[2] + 1e-9))
        for label, row in (("精确率达标", meet), ("兼顾最佳", f1)):
            if row is None:
                print(f"{name:<14}{nn_acc:>10.0%}{'':>8}{'':>9}{'':>9}{'':>9}   {label}：做不到")
                continue
            t, p, r, k = row
            print(f"{name:<14}{nn_acc:>10.0%}{t:>9.2f}{p:>9.0%}{r:>9.0%}{k:>9.1f}   {label}")


def main() -> None:
    model_name = sys.argv[1] if len(sys.argv) > 1 else "google/siglip2-base-patch16-256"
    rows = load_rows()
    vectors = embed_all(model_name, rows)
    print(f"模型：{model_name}")
    evaluate(vectors, [r["category"] for r in rows])


if __name__ == "__main__":
    main()
