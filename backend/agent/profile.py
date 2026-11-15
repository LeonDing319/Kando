"""第 1 步：用户画像，也就是 Agent 的长期记忆。

读整个 Mindspace（用户自己收藏的全部素材），让模型归纳出这个人被什么打动，存进一个记忆文件。
下次拓展直接读这份画像，不用每次把所有主题从头再读一遍；只有用户的素材变了，才重新生成。
"""

import hashlib
import json
import time
from pathlib import Path

import db
import llm

MEMORY_PATH = Path(__file__).resolve().parent.parent / "data" / "agent_memory.json"
PROMPT_PATH = Path(__file__).resolve().parent / "profile_prompt.md"


class ProfileError(Exception):
    """画像生成失败时抛出。"""


def user_materials() -> list[dict]:
    """用户自己收藏、已经分好主题的图片素材。Agent 带回的节点不算，免得画像被自己的输出带偏。"""
    return [m for m in db.list_all_materials() if m["type"] == "image" and m["theme_id"]]


def fingerprint(materials: list[dict]) -> str:
    """素材的指纹：素材增删、换主题、改文字，指纹都会变，说明画像该重写了。"""
    raw = json.dumps([[m["id"], m["theme_id"], m["title"], m["body"]] for m in materials],
                     ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def mindspace_text(materials: list[dict], theme_names: dict[str, str]) -> str:
    """把素材按主题排成文字：每个主题一段，每行「标题: 正文」。"""
    groups: dict[str, list[dict]] = {}
    for m in materials:
        groups.setdefault(m["theme_id"], []).append(m)
    parts = []
    for theme_id, items in groups.items():
        lines = "\n".join(f"- {m['title']}: {m['body']}" for m in items)
        parts.append(f"## {theme_names.get(theme_id, 'Untitled')}\n{lines}")
    return "\n\n".join(parts)


def load_memory() -> dict:
    if not MEMORY_PATH.exists():
        return {}
    return json.loads(MEMORY_PATH.read_text(encoding="utf-8"))


def profile_is_current() -> bool:
    """记忆里的画像还对得上当前素材吗？对得上，这次就直接复用。"""
    return load_memory().get("fingerprint") == fingerprint(user_materials())


def get_profile() -> dict:
    """返回用户画像 {summary, keywords, threads}。记忆里的画像还对得上当前素材就直接用。"""
    materials = user_materials()
    current = fingerprint(materials)
    memory = load_memory()
    if memory.get("fingerprint") == current:
        return memory["profile"]

    theme_names = {str(t["id"]): t["name"] for t in db.list_themes()}
    body = {
        "model": llm.DEEPSEEK_MODEL,
        "thinking": {"type": "enabled"},  # 画像很少重写，值得让模型先想清楚
        "messages": [
            {"role": "system", "content": PROMPT_PATH.read_text(encoding="utf-8")},
            {"role": "user", "content": mindspace_text(materials, theme_names)},
        ],
    }
    content = llm.chat(body, timeout=120)["choices"][0]["message"]["content"] or ""
    profile = llm.parse_json_text(content)
    if profile is None or not profile.get("summary"):
        raise ProfileError(f"画像格式不对：{content[:200]}")

    MEMORY_PATH.parent.mkdir(parents=True, exist_ok=True)
    MEMORY_PATH.write_text(
        json.dumps({"fingerprint": current, "updated_at": int(time.time()), "profile": profile},
                   ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return profile
