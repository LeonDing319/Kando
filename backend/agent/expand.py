"""Kando 拓展 Agent，对应 PRD 5.2 Agent Loop。调试运行：python -m agent.expand <theme_id>

记忆和规划由代码按顺序跑，执行交给模型自己转圈：
1. 用户画像（记忆）：读整个 Mindspace，存进长期记忆（见 profile.py）
2. 意图推理（规划）：读画像、当前主题和已带回过的节点，定拓展方向和第一批搜索词
3 到 5. 执行 Agent：模型自己决定什么时候搜索、打开网页、找图、提交节点，提交成功才结束（见 execute.py）
最后算向量，让新节点在空间里有位置。
"""

import json
import random
import re
import sys
import time
from typing import Callable
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND_DIR / ".env")
sys.path.insert(0, str(BACKEND_DIR))

import db  # noqa: E402
import embedding  # noqa: E402
import llm  # noqa: E402
from agent.execute import MAX_SECONDS, ExecuteError, Executor  # noqa: E402
from agent.profile import ProfileError, get_profile, profile_is_current  # noqa: E402

AGENT_DIR = Path(__file__).resolve().parent
INTENT_PROMPT = AGENT_DIR / "intent_prompt.md"
EXECUTE_PROMPT = AGENT_DIR / "execute_prompt.md"
# 跑完时随机配一句名言。用核实过出处的真实原话，不让模型现编，免得张冠李戴
QUOTES = [
    ("We shall not cease from exploration, and the end of all our exploring will be "
     "to arrive where we started and know the place for the first time.", "T. S. Eliot"),
    ("I have no special talents. I am only passionately curious.", "Albert Einstein"),
    ("Imagination is more important than knowledge.", "Albert Einstein"),
    ("Equipped with his five senses, man explores the universe around him "
     "and calls the adventure Science.", "Edwin Hubble"),
    ("Look up at the stars and not down at your feet.", "Stephen Hawking"),
    ("The universe is under no obligation to make sense to you.", "Neil deGrasse Tyson"),
    ("Not all those who wander are lost.", "J. R. R. Tolkien"),
    ("Stay hungry. Stay foolish.", "Stewart Brand, quoted by Steve Jobs"),
    ("Every portrait that is painted with feeling is a portrait of the artist, not of the sitter.",
     "Oscar Wilde"),
    ("Philosophy begins in wonder.", "Plato"),
]


class ExpandError(Exception):
    """Agent 跑失败或输出不合格时抛出。"""


def context_text(profile: dict, theme_name: str, theme_items: list[dict],
                 past_titles: list[str]) -> str:
    """把三份输入排成一段文字：用户画像、当前主题的素材、已经带回过的节点。"""
    threads = "\n".join(f"- {t}" for t in profile.get("threads", []))
    items = "\n".join(f"- {m['title']}: {m['body']}" for m in theme_items)
    past = "\n".join(f"- {t}" for t in past_titles) or "（还没有）"
    return (
        f"# 用户画像\n{profile.get('summary', '')}\n"
        f"关键词：{', '.join(profile.get('keywords', []))}\n跨主题兴趣线：\n{threads}\n\n"
        f"# 当前主题：{theme_name}\n{items}\n\n"
        f"# 已经带回过的节点\n{past}"
    )


def ask_json(system_prompt: Path, user_text: str) -> dict:
    """问模型一次，要求它只回 JSON。"""
    body = {
        "model": llm.DEEPSEEK_MODEL,
        "thinking": {"type": "disabled"},
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt.read_text(encoding="utf-8")},
            {"role": "user", "content": user_text},
        ],
    }
    content = llm.chat(body, timeout=90)["choices"][0]["message"]["content"] or ""
    parsed = llm.parse_json_text(content)
    if parsed is None:
        raise ExpandError(f"输出不是 JSON：{content[:200]}")
    return parsed


class Trace:
    """推理轨迹：Agent 每做一步就记一条，同时通过 emit 推给前端实时显示，跑完和节点一起存下来。
    每条的样子：{id, tool, args, status: running / done / error / complete, result: [几行结果]}"""

    def __init__(self, emit: Callable[[dict], None]):
        self.emit = emit
        self.steps: list[dict] = []
        self.current: dict | None = None

    def start(self, tool: str, args: str = "") -> dict:
        step = {"id": len(self.steps), "tool": tool, "args": args, "status": "running", "result": []}
        self.steps.append(step)
        self.current = step
        self._push(step)
        return step

    def line(self, step: dict, text: str) -> None:
        step["result"].append(text)
        self._push(step)

    def done(self, step: dict, *lines: str) -> None:
        step["result"].extend(t for t in lines if t)
        step["status"] = "done"
        self._push(step)

    def complete(self, *lines: str) -> None:
        """最后一步：整轮完成。状态单独记成 complete，前端用金色星星而不是绿点。"""
        step = {"id": len(self.steps), "tool": "Complete", "args": "", "status": "complete",
                "result": [t for t in lines if t]}
        self.steps.append(step)
        self.current = step
        self._push(step)

    def fail(self, message: str) -> None:
        if self.current and self.current["status"] == "running":
            self.current["status"] = "error"
            self.current["result"].append(message)
            self._push(self.current)

    def _push(self, step: dict) -> None:
        self.emit({"type": "step", **step, "result": list(step["result"])})


def first_sentence(text: str) -> str:
    return re.split(r"(?<=[.!?])\s", text.strip(), maxsplit=1)[0]


def run_expand(theme_id: int, emit: Callable[[dict], None] = lambda event: None) -> dict:
    """跑一轮拓展，返回 {title, body, source_url, image_file, image_vector, title_vector, trace,
    intent, direction, queries, reason}。每一步都会通过 emit 推一条轨迹。"""
    trace = Trace(emit)
    try:
        result = _run(theme_id, trace)
    except (ExpandError, ExecuteError, ProfileError, llm.LLMError) as err:
        trace.fail(str(err))
        raise
    result["trace"] = trace.steps
    return result


def _run(theme_id: int, trace: Trace) -> dict:
    theme = db.get_theme(theme_id)
    if theme is None:
        raise ExpandError(f"没有这个主题：{theme_id}")

    # 第 1 步：用户画像（长期记忆）
    materials = db.list_all_materials()
    own = [m for m in materials if m["type"] == "image" and m["theme_id"]]
    step = trace.start("ReadMindspace", f"{len(db.list_themes())} themes · {len(own)} items")
    reused = profile_is_current()
    profile = get_profile()
    trace.done(step, "Profile reused from long-term memory" if reused else "Profile rebuilt and saved to memory",
               first_sentence(profile.get("summary", "")))

    theme_items = [m for m in own if m["theme_id"] == str(theme_id)]
    past_titles = [m["title"] for m in materials if m["type"] == "agent_expansion"]
    context = context_text(profile, theme["name"], theme_items, past_titles)

    # 第 2 步：意图推理
    step = trace.start("InferIntent", theme["name"])
    plan = ask_json(INTENT_PROMPT, context)
    queries = list(plan.get("queries") or [])[:2]
    if not queries:
        raise ExpandError("意图推理没给出搜索词")
    trace.done(step, plan.get("intent", ""), f"Direction: {plan.get('direction', '')}")

    # 第 3 到 5 步：交给执行 Agent。任务单就是前两步的结果
    task = (f"{context}\n\n# 意图\n{plan.get('intent')}\n# 拓展方向\n{plan.get('direction')}\n"
            f"# 可以先试的搜索词\n" + "\n".join(f"- {q}" for q in queries))
    executor = Executor(theme, theme_items, past_titles, trace, deadline=time.monotonic() + MAX_SECONDS)
    try:
        node = executor.run(EXECUTE_PROMPT.read_text(encoding="utf-8"), task)
    finally:
        executor.discard_unused_images()
    image_file = node["image_file"]

    # 算向量，让新节点在空间里有位置，图谱才能按距离给它连线
    step = trace.start("Embed", "Qwen3 VL")
    image_vector = embedding.embed_image(str(db.UPLOADS_DIR / image_file))
    title_vector = embedding.embed_title(node["title"])
    trace.done(step, "Placed in space, linked to the nearest nodes")

    quote, author = random.choice(QUOTES)
    trace.complete(f'Brought "{node["title"]}" back to your Mindspace.',
                   f"\u201c{quote}\u201d  {author}")

    return {
        "title": node["title"],
        "body": node["body"],
        "source_url": node["sources"][0],
        "image_file": image_file,
        "image_vector": image_vector,
        "title_vector": title_vector,
        "intent": plan.get("intent"),
        "direction": plan.get("direction"),
        "queries": queries,
        "reason": node["reason"],
    }


def main() -> None:
    if len(sys.argv) < 2:
        print("用法：python -m agent.expand <theme_id>")
        sys.exit(1)
    try:
        result = run_expand(int(sys.argv[1]), emit=lambda e: e["status"] != "running" and print(
            f"● {e['tool']}({e['args']})\n" + "\n".join(f"  └ {line}" for line in e["result"])))
    except (ExpandError, ExecuteError) as err:
        print(f"[失败] {err}")
        sys.exit(1)
    shown = {k: v for k, v in result.items() if not k.endswith("_vector") and k != "trace"}
    print(json.dumps(shown, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
