"""第 3 到 5 步：执行 Agent。

前两步（画像、意图推理）由代码按顺序跑完，交过来一份任务单。从这里开始交给模型自己转圈：
每一圈它看看手上有什么，决定调哪个工具（搜索、打开网页、找图、提交节点），看到结果再决定下一步，
直到提交成功。路怎么走它说了算，但规矩锁在工具里：图要过看图核对，来源只能填搜到的编号，
提交时类型不对、缺东西、重复都会被打回。

熔断：一轮最多调 MAX_TOOL_CALLS 次工具、最多 MAX_SECONDS 秒，超了强制停，这一轮作废。
"""

import html
import json
import re
import time
from typing import Callable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

import db
import llm
from agent import cover

MAX_TOOL_CALLS = 15
MAX_SECONDS = 120
RESULTS_PER_QUERY = 6
PAGE_CHARS = 3000          # 打开网页时最多给模型看多少字
TRACKING_PARAMS = {"source", "ref", "print", "fbclid", "gclid"}

TOOLS = [
    {"type": "function", "function": {
        "name": "web_search",
        "description": "Search the web. Results are numbered; use the numbers for read_page, find_image and sources.",
        "parameters": {"type": "object", "properties": {
            "query": {"type": "string", "description": "English search query"},
        }, "required": ["query"]},
    }},
    {"type": "function", "function": {
        "name": "read_page",
        "description": "Open one search result and read the main text of the page.",
        "parameters": {"type": "object", "properties": {
            "source": {"type": "integer", "description": "Search result number"},
        }, "required": ["source"]},
    }},
    {"type": "function", "function": {
        "name": "find_image",
        "description": ("Find a representative image. The image is checked automatically "
                        "(does it show the thing, is it a duplicate of the user's collection)."),
        "parameters": {"type": "object", "properties": {
            "where": {"type": "string", "enum": ["source_page", "wikipedia", "commons"],
                      "description": "source_page: cover image of a search result page; "
                                     "wikipedia: main image of the Wikipedia article; "
                                     "commons: Wikimedia Commons image search"},
            "subject": {"type": "string", "description": "Standard English name of the thing"},
            "name": {"type": "string", "description": "Name to look up, if different from subject"},
            "source": {"type": "integer", "description": "Search result number, for source_page"},
            "description": {"type": "string", "description": "One or two sentences about the thing"},
        }, "required": ["where", "subject", "description"]},
    }},
    {"type": "function", "function": {
        "name": "submit_node",
        "description": "Submit the finished node. It is checked; if rejected, fix the reason and submit again.",
        "parameters": {"type": "object", "properties": {
            "subject": {"type": "string"},
            "title": {"type": "string"},
            "body": {"type": "string",
                     "description": "English, 3 to 5 sentences. More than 5 sentences is rejected."},
            "sources": {"type": "array", "items": {"type": "integer"}},
            "image": {"type": "string", "description": "Image id returned by find_image"},
            "reason": {"type": "string"},
        }, "required": ["subject", "title", "body", "sources", "image", "reason"]},
    }},
]

# 交节点时判断类型对不对：带回的东西和主题里的素材是不是同一类
TYPE_CHECK_PROMPT = """主题是按「东西的类型」分的，比如 People 里都是人，Films 里都是电影，Papers 里都是论文。
给你一个主题的名字和几条已有素材，再给一个新东西，判断新东西和已有素材是不是同一类。
只输出 JSON：{"match": true 或 false, "why": "一句英文"}"""


class ExecuteError(Exception):
    """执行 Agent 没交出合格节点时抛出。"""


def clean_url(url: str) -> str:
    """去掉链接末尾的 #1、#comments 这类锚点，以及 utm 之类的跟踪参数。"""
    parts = urlsplit(url.strip())
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
             if k.lower() not in TRACKING_PARAMS and not k.lower().startswith("utm_")]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))


def page_text(page_html: str) -> str:
    """网页源码去掉脚本、样式和标签，只留正文文字。"""
    text = re.sub(r"(?is)<(script|style|noscript|svg|header|footer|nav)\b.*?</\1>", " ", page_html)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


class Executor:
    """一轮执行：保存搜索结果、找到的图，处理模型的每一次工具调用。"""

    def __init__(self, theme: dict, theme_items: list[dict], past_titles: list[str],
                 trace, deadline: float):
        self.theme = theme
        self.theme_items = theme_items
        self.past_titles = past_titles
        self.trace = trace
        self.deadline = deadline
        self.results: list[dict] = []    # 所有搜到的结果，编号就是下标
        self.images: set[str] = set()    # 这一轮找到并通过核对的图
        self.node: dict | None = None    # 提交成功的节点

    # ---------- 工具 ----------

    def web_search(self, query: str) -> str:
        step = self.trace.start("WebSearch", f'"{query}"')
        seen = {r["url"] for r in self.results}
        new = []
        for r in llm.search(query, count=RESULTS_PER_QUERY):
            if r["url"] not in seen:
                seen.add(r["url"])
                item = {"url": r["url"], "title": r["title"], "summary": r.get("summary", "")}
                self.results.append(item)
                new.append((len(self.results) - 1, item))
        self.trace.done(step, f"{len(new)} new results", *[item["title"] for _, item in new[:2]])
        if not new:
            return "No new results. Try a different query."
        return "\n\n".join(f"[{i}] {r['title']}\n{r['url']}\n{r['summary']}" for i, r in new)

    def read_page(self, source: int) -> str:
        if not self.valid_source(source):
            return f"No search result numbered {source}."
        url = self.results[source]["url"]
        step = self.trace.start("ReadPage", cover.site(url))
        try:
            resp = httpx.get(url, headers=cover.HEADERS, timeout=15, follow_redirects=True)
            resp.raise_for_status()
        except httpx.HTTPError:
            self.trace.done(step, "Page blocked")
            return "The page could not be opened. Try another result."
        text = page_text(resp.text)[:PAGE_CHARS]
        self.trace.done(step, f"Read {len(text)} characters")
        return text or "The page has no readable text."

    def find_image(self, where: str, subject: str, description: str,
                   name: str | None = None, source: int | None = None) -> str:
        name = (name or subject).strip()
        step = self.trace.start("FindImage", f"{where} · {name}")
        log = lambda text: self.trace.line(step, text)  # noqa: E731
        found = None
        if where == "source_page":
            if source is None or not self.valid_source(source):
                self.trace.done(step, "No such search result")
                return "source_page needs a valid search result number."
            found = cover.download_cover(clean_url(self.results[source]["url"]),
                                         subject, description, log)[1]
        elif where == "wikipedia":
            # 用标准名查到的同名词条直接信任：模型常认不出不太有名的人的脸
            found = cover.download_wikipedia_image(name, description, log,
                                                   trusted=cover.same_name(name, subject))
        elif where == "commons":
            found = cover.download_commons_image(name, description, log)
        else:
            self.trace.done(step, "Unknown place")
            return "where must be source_page, wikipedia or commons."
        self.trace.done(step)
        if found is None:
            lines = step["result"][-2:]
            return "No usable image. " + " ".join(lines) + " Try another place or another name."
        self.images.add(found)
        return f"Image found and checked. Image id: {found}"

    def submit_node(self, subject: str, title: str, body: str, sources: list[int],
                    image: str, reason: str) -> str:
        step = self.trace.start("Write", title.strip())
        problem = self.check_node(subject, title, body, sources, image)
        if problem:
            self.trace.done(step, f"Rejected: {problem}")
            return f"Rejected: {problem}"
        picked = []
        for i in sources:
            url = clean_url(self.results[i]["url"])
            if url not in picked:
                picked.append(url)
        self.node = {"subject": subject.strip(), "title": title.strip(), "body": body.strip(),
                     "sources": picked, "image_file": image, "reason": reason.strip()}
        self.trace.done(step, reason.strip(), f"{len(picked)} sources")
        return "Accepted."

    # ---------- 提交时的检查 ----------

    def valid_source(self, i) -> bool:
        return isinstance(i, int) and 0 <= i < len(self.results)

    def check_node(self, subject, title, body, sources, image) -> str | None:
        if not (subject.strip() and title.strip() and body.strip()):
            return "subject, title and body are all required."
        sentences = len(re.findall(r"[.!?](?:\s|$)", body.strip()))
        if not 3 <= sentences <= 5:
            return f"body has {sentences} sentences; write 3 to 5."
        if not sources or not all(self.valid_source(i) for i in sources):
            return "sources must be numbers of search results you actually got."
        if image not in self.images:
            return "image must be an id returned by find_image in this run."
        taken = self.past_titles + [m["title"] for m in self.theme_items]
        twin = next((t for t in taken if cover.same_name(t, title) or cover.same_name(t, subject)), None)
        if twin:
            return f'"{twin}" is already in the collection. Bring back something else.'
        verdict = self.type_check(subject, title, body)
        if not verdict.get("match"):
            return f"Wrong kind for the theme {self.theme['name']}: {verdict.get('why', '')}"
        return None

    def type_check(self, subject: str, title: str, body: str) -> dict:
        examples = "\n".join(f"- {m['title']}" for m in self.theme_items[:6])
        reply = llm.chat({
            "model": llm.DEEPSEEK_MODEL,
            "thinking": {"type": "disabled"},
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": TYPE_CHECK_PROMPT},
                {"role": "user", "content": (f"主题：{self.theme['name']}\n已有素材：\n{examples}\n\n"
                                             f"新东西：{subject}（{title}）\n{body[:300]}")},
            ],
        }, timeout=60)
        return llm.parse_json_text(reply["choices"][0]["message"]["content"] or "") or {}

    # ---------- 转圈 ----------

    def call(self, name: str, args: dict) -> str:
        handlers: dict[str, Callable[..., str]] = {
            "web_search": self.web_search, "read_page": self.read_page,
            "find_image": self.find_image, "submit_node": self.submit_node,
        }
        if name not in handlers:
            return f"Unknown tool {name}."
        try:
            return handlers[name](**args)
        except TypeError as err:  # 模型参数填错
            return f"Bad arguments: {err}"
        except (llm.LLMError, httpx.HTTPError) as err:  # 工具自己出错，告诉模型换条路，不让整轮崩掉
            step = self.trace.current
            if step and step["status"] == "running":
                self.trace.done(step, "Tool failed")
            return f"The tool failed ({err}). Try again or take another route."

    def run(self, system_prompt: str, task: str) -> dict:
        messages = [{"role": "system", "content": system_prompt},
                    {"role": "user", "content": task}]
        calls = 0
        while self.node is None:
            if time.monotonic() > self.deadline:
                self.trace.start("Stop")
                raise ExecuteError(f"Stopped after {MAX_SECONDS} seconds without a finished node.")
            reply = llm.chat({"model": llm.DEEPSEEK_MODEL, "thinking": {"type": "disabled"},
                              "messages": messages, "tools": TOOLS}, timeout=90)
            message = reply["choices"][0]["message"]
            tool_calls = message.get("tool_calls") or []
            thought = (message.get("content") or "").strip()
            messages.append({"role": "assistant", "content": message.get("content") or "",
                             **({"tool_calls": tool_calls} if tool_calls else {})})
            if thought:
                step = self.trace.start("Think")
                self.trace.done(step, thought)
            if not tool_calls:
                messages.append({"role": "user", "content":
                                 "Keep going with the tools. The run ends only when submit_node is accepted."})
                continue
            for tc in tool_calls:
                if time.monotonic() > self.deadline:  # 一次回复里可能连调好几个工具，每个之前都看一下时间
                    self.trace.start("Stop")
                    raise ExecuteError(f"Stopped after {MAX_SECONDS} seconds without a finished node.")
                calls += 1
                if calls > MAX_TOOL_CALLS:
                    self.trace.start("Stop")
                    raise ExecuteError(f"Stopped after {MAX_TOOL_CALLS} tool calls without a finished node.")
                try:
                    args = json.loads(tc["function"].get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = None
                output = (self.call(tc["function"]["name"], args) if isinstance(args, dict)
                          else "Arguments were not valid JSON.")
                messages.append({"role": "tool", "tool_call_id": tc["id"], "content": output})
                if self.node is not None:
                    break
        return self.node

    def discard_unused_images(self) -> None:
        """这一轮找到但没用上的图删掉，不在 uploads 里留垃圾。"""
        used = self.node["image_file"] if self.node else None
        for name in self.images - {used}:
            (db.UPLOADS_DIR / name).unlink(missing_ok=True)
