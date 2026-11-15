"""Kando 拓展 Agent，对应 PRD 5.2 Agent Loop。调试运行：python -m agent.expand <theme_id>

1. 用户画像：读整个 Mindspace，存进长期记忆（见 profile.py）
2. 意图推理：读画像、当前主题和已带回过的节点，想清楚往哪个方向拓展，给出搜索词
3. 搜索：后端调用 DeepSeek 搜索接口，保证每次都真的去搜
4. 判断并生成：模型读搜索结果，不够就换词再搜（最多 3 轮），够了就写新节点

第 3、4 步是一个循环，这就是 Agent 的 loop：模型自己决定要不要继续搜。
最后从选中的来源网页取一张封面图（见 cover.py）。
"""

import json
import random
import re
import sys
from typing import Callable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND_DIR / ".env")
sys.path.insert(0, str(BACKEND_DIR))

import db  # noqa: E402
import embedding  # noqa: E402
import llm  # noqa: E402
from agent import cover  # noqa: E402
from agent.profile import ProfileError, get_profile, profile_is_current  # noqa: E402

AGENT_DIR = Path(__file__).resolve().parent
INTENT_PROMPT = AGENT_DIR / "intent_prompt.md"
WRITE_PROMPT = AGENT_DIR / "write_prompt.md"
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
MAX_SEARCH_ROUNDS = 3   # 最多搜三轮
RESULTS_PER_QUERY = 6   # 每个搜索词取前几条结果
# 链接里这些参数只是来源统计，去掉不影响打开
TRACKING_PARAMS = {"source", "ref", "print", "fbclid", "gclid"}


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


def add_results(results: list[dict], query: str) -> None:
    """搜一个词，把新结果追加进列表。同一个链接只留一次。"""
    seen = {r["url"] for r in results}
    for r in llm.search(query, count=RESULTS_PER_QUERY):
        if r["url"] not in seen:
            seen.add(r["url"])
            results.append({"url": r["url"], "title": r["title"], "summary": r.get("summary", "")})


def clean_url(url: str) -> str:
    """去掉链接末尾的 #1、#comments 这类锚点，以及 utm 之类的跟踪参数。"""
    parts = urlsplit(url.strip())
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
             if k.lower() not in TRACKING_PARAMS and not k.lower().startswith("utm_")]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))


def pick_sources(answer: dict, results: list[dict]) -> list[str]:
    """把模型挑的结果编号换成链接，去掉不合法的编号。第一个就是来源链接。"""
    picked = []
    indexes = answer.get("sources")
    if indexes is None and isinstance(answer.get("source"), int):  # 模型偶尔只给一个编号
        indexes = [answer["source"]]
    for i in indexes or []:
        if isinstance(i, int) and 0 <= i < len(results):
            url = clean_url(results[i]["url"])
            if url not in picked:
                picked.append(url)
    return picked


def results_text(results: list[dict]) -> str:
    """搜索结果编上号给模型看，模型选来源时只填编号，链接就不可能是编的。"""
    return "\n\n".join(f"[{i}] {r['title']}\n{r['url']}\n{r['summary']}"
                       for i, r in enumerate(results))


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
    except (ExpandError, ProfileError, llm.LLMError) as err:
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

    # 第 3、4 步：搜索，判断够不够，不够换词再搜
    results: list[dict] = []
    for round_no in range(1, MAX_SEARCH_ROUNDS + 1):
        for q in queries:
            step = trace.start("WebSearch", f'"{q}"')
            before = len(results)
            add_results(results, q)
            new = results[before:]
            trace.done(step, f"{len(new)} new results", *[r["title"] for r in new[:2]])
        if not results:
            raise ExpandError(f"搜索没有结果：{queries}")

        last_round = round_no == MAX_SEARCH_ROUNDS
        note = "\n\n这是最后一轮，必须写出节点。" if last_round else ""
        step = trace.start("Judge", f"round {round_no} · {len(results)} results")
        answer = ask_json(WRITE_PROMPT, (
            f"{context}\n\n# 意图\n{plan.get('intent')}\n# 拓展方向\n{plan.get('direction')}\n\n"
            f"# 搜索结果\n{results_text(results)}{note}"
        ))
        if answer.get("enough") is False and not last_round and answer.get("query"):
            queries = [answer["query"]]
            trace.done(step, f"Not enough yet, searching again: {answer['query']}")
            continue
        trace.done(step, "Enough to write")
        break

    step = trace.start("Write", (answer.get("title") or "").strip())
    if not (answer.get("title") and answer.get("body")):
        raise ExpandError(f"没有写出节点：{json.dumps(answer, ensure_ascii=False)[:200]}")
    sources = pick_sources(answer, results)
    if not sources:
        raise ExpandError(f"没有挑出合法的来源：{json.dumps(answer, ensure_ascii=False)[:300]}")
    subject = (answer.get("subject") or answer["title"]).strip()
    trace.done(step, answer.get("reason", ""), f"{len(sources)} sources picked")

    # 找图，一道不行换下一道：来源网页封面图 → 维基百科词条主图 → 再搜一轮的网页封面图 → 维基共享资源。
    # 第一个能打开的来源网页当来源链接
    step = trace.start("FindImage", subject)
    log = lambda text: trace.line(step, text)  # noqa: E731
    source_url, image_file = None, None
    for url in sources:
        reachable, found = cover.download_cover(url, subject, answer["body"], log)
        if reachable and source_url is None:
            source_url = url
        if found:
            image_file = found
            if source_url:
                break
    # 后面三道依次用标准名和找图关键词各试一遍，比如论文全名找不到，就用它最有名的模型名
    names = list(dict.fromkeys(n for n in (subject, (answer.get("image_query") or "").strip()) if n))
    for name in names:
        if image_file is None:
            image_file = cover.download_wikipedia_image(name, answer["body"], log, trusted=name == subject)
    tried = set(sources)
    for name in names:
        if image_file is not None:
            break
        extra = [clean_url(r["url"]) for r in llm.search(name, count=RESULTS_PER_QUERY)]
        for url in [u for u in extra if u not in tried][:4]:
            tried.add(url)
            image_file = cover.download_cover(url, subject, answer["body"], log)[1]
            if image_file:
                break
    for name in names:
        if image_file is None:
            image_file = cover.download_commons_image(name, answer["body"], log)
    if image_file is None:
        raise ExpandError(f"No image found for {subject}. Run the Agent again.")
    trace.done(step)

    # 算向量，让新节点在空间里有位置，图谱才能按距离给它连线
    step = trace.start("Embed", "Qwen3 VL")
    image_vector = embedding.embed_image(str(db.UPLOADS_DIR / image_file))
    title_vector = embedding.embed_title(answer["title"])
    trace.done(step, "Placed in space, linked to the nearest nodes")

    quote, author = random.choice(QUOTES)
    trace.complete(f'Brought "{answer["title"].strip()}" back to your Mindspace.',
                   f"\u201c{quote}\u201d  {author}")

    return {
        "title": answer["title"].strip(),
        "body": answer["body"].strip(),
        "source_url": source_url or sources[0],  # 都打不开时仍给模型选的第一个
        "image_file": image_file,
        "image_vector": image_vector,
        "title_vector": title_vector,
        "intent": plan.get("intent"),
        "direction": plan.get("direction"),
        "queries": queries,
        "reason": answer.get("reason"),
    }


def main() -> None:
    if len(sys.argv) < 2:
        print("用法：python -m agent.expand <theme_id>")
        sys.exit(1)
    try:
        result = run_expand(int(sys.argv[1]), emit=lambda e: e["status"] != "running" and print(
            f"● {e['tool']}({e['args']})\n" + "\n".join(f"  └ {line}" for line in e["result"])))
    except ExpandError as err:
        print(f"[失败] {err}")
        sys.exit(1)
    shown = {k: v for k, v in result.items() if not k.endswith("_vector") and k != "trace"}
    print(json.dumps(shown, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
