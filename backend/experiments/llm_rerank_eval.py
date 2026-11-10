"""两段式分组实验：第一段 Qwen embedding 粗筛候选主题，第二段多模态大模型拍板。

流程跟真实入库一样，素材一张张进来：
1. 第一段：新素材跟每个已有主题算相似度（图片 50%，标题 50%），取最像的 K 个主题当候选，不设门槛
2. 第二段：把新图片、它的标题、候选主题交给大模型，由它决定归入哪个，或者新建
最后拿素材表里的 category 当标准答案，算精确率和召回率，跟只用 embedding 的结果比。

用法：
    ./venv/bin/python experiments/llm_rerank_eval.py
"""

import json
import random
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import embedding_eval as base  # 复用读素材、读向量缓存、算精确率召回率

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import llm  # 二阶段直接用项目里的 Prompt 和调用方式，测的就是线上那一版

EMBED_MODEL = "Qwen/Qwen3-VL-Embedding-2B"
IMAGE_WEIGHT = 0.5      # 第一段图文五五开
TOP_K = 5               # 第一段交给大模型的候选主题数
ORDERS = 5              # 入库顺序打乱几次取平均（每次要调 51 次大模型，所以比纯 embedding 少）
# 加上 --no-embed：不用第一阶段，每张图直接把全部主题按创建顺序交给大模型
NO_EMBED = "--no-embed" in sys.argv


def run_one_order(order, rows, img, txt, images_b64) -> tuple[list[int], list[dict]]:
    """按一种入库顺序跑完 51 张，返回每张归到的主题编号，和每一步的判断记录。"""
    themes = []   # 每个主题：编号、名字、图片中心、文字中心、成员数、成员标题
    labels = [0] * len(rows)
    log = []
    for i in order:
        # 第一段：跟每个主题算相似度，取前 K 个，不设门槛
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

        # 第二段：大模型拍板
        decision = llm.decide_theme(images_b64[i], rows[i]["title"], candidates)
        chosen = next((t for t in candidates if decision.get("action") == "join"
                       and t["id"] == decision.get("theme_id")), None)
        if chosen:
            n = chosen["count"]
            chosen["img"] = (chosen["img"] * n + img[i]) / (n + 1)
            chosen["txt"] = (chosen["txt"] * n + txt[i]) / (n + 1)
            chosen["count"] = n + 1
            chosen["titles"].append(rows[i]["title"])
        else:  # 新建，或者大模型给了不在候选里的编号，都当新建处理
            chosen = {"id": len(themes) + 1, "name": decision.get("name", f"主题{len(themes) + 1}"),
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

    # 每种顺序之间互不影响，并行跑；同一顺序内部必须一张张按顺序来
    with ThreadPoolExecutor(max_workers=ORDERS) as pool:
        results = list(pool.map(lambda o: run_one_order(o, rows, img, txt, images_b64), orders))

    ps, rs, ks = [], [], []
    for labels, _ in results:
        p, r = base.pair_precision_recall(truth, labels)
        ps.append(p); rs.append(r); ks.append(len(set(labels)))
    setup = f"只用 {llm.DEEPSEEK_MODEL}，每次看全部主题" if NO_EMBED else f"两段式（{EMBED_MODEL} 粗筛前 {TOP_K} 个，{llm.DEEPSEEK_MODEL} 拍板）"
    print(f"{setup}，打乱顺序 {ORDERS} 次取平均")
    print(f"精确率 {np.mean(ps):.0%}，召回率 {np.mean(rs):.0%}，平均分出 {np.mean(ks):.1f} 组")
    for k, (p, r, g) in enumerate(zip(ps, rs, ks)):
        print(f"  顺序 {k + 1}：精确率 {p:.0%}，召回率 {r:.0%}，{g} 组")

    # 每种顺序的分组明细都存下来，方便看错在哪
    out = Path(__file__).resolve().parent / "cache" / "llm_rerank_log.json"
    out.write_text(json.dumps([log for _, log in results], ensure_ascii=False, indent=1))
    for k, (_, log) in enumerate(results):
        groups: dict[str, list[str]] = {}
        for item in log:
            groups.setdefault(item["theme"], []).append(item["truth"])
        print(f"\n顺序 {k + 1} 的分组（主题名：组里每张图的标准答案）")
        for name, members in groups.items():
            counts = {t: members.count(t) for t in dict.fromkeys(members)}
            print(f"  {name}：" + "，".join(f"{t} {c}" for t, c in counts.items()))

if __name__ == "__main__":
    main()
