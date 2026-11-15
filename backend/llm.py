"""二阶段：把新图片、标题和候选主题交给 DeepSeek V4.1 Flash，由它决定归入哪个主题或新建。"""

import base64
import io
import json
import os
import time

import httpx
from dotenv import load_dotenv
from PIL import Image

load_dotenv()

DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions"
DEEPSEEK_SEARCH_ENDPOINT = "https://api.deepseek.com/v1/tools/search"
DEEPSEEK_MODEL = "deepseek-flash"  # 即 DeepSeek V4.1 Flash，能看图
TITLES_PER_THEME = 4               # 每个候选主题给模型看几条已有素材的标题

SYSTEM_PROMPT = """你是一个素材整理助手。用户在收集让自己心动的图片，你要把每张新图片归进合适的主题。

判断标准：
1. 先看这张图呈现的是哪种对象，再去对主题。对象类型比如：某个人物、某种作品（绘画、电影、摄影、音乐专辑等，不同媒介分开）、某个事件或产品（比赛、发布、发明、突破）、某种生物、某种食物、某个地方。看图片内容，也看标题，标题里的作品名、人名、产品名是最直接的线索。不要按颜色、构图、光线、氛围这些画面风格分。
2. 同一种对象类型归进同一个主题，不管它属于哪个领域。比如厨师、歌手、科学家的肖像都归 People；登月、奥运夺冠、新药上市都归 Events。
3. 尽量归入已有主题。只有当新图片和所有候选主题都不是同一种对象类型时，才新建主题。
4. 新主题的名字写对象类型，用一到两个英文单词，首字母大写，不写具体领域：写 People 不写 Scientists。

只输出 JSON，二选一：
归入已有主题：{"action": "join", "theme_id": 主题编号}
新建主题：{"action": "new", "name": "主题名"}"""


class LLMError(Exception):
    pass


def image_to_base64(path: str) -> str:
    """图片缩到长边 768 再转成 base64，省流量也省钱。"""
    img = Image.open(path).convert("RGB")
    img.thumbnail((768, 768))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode()


def build_user_message(title: str, image_b64: str, candidates: list[dict]) -> list[dict]:
    """candidates 里每个主题：id、name、titles（已有素材的标题），已按一阶段相似度从高到低排好。"""
    if candidates:
        lines = []
        for c in candidates:
            titles = "；".join(c["titles"][:TITLES_PER_THEME])
            lines.append(f"主题 {c['id']}「{c['name']}」，已有素材：{titles}")
        theme_text = "候选主题：\n" + "\n".join(lines)
    else:
        theme_text = "目前还没有任何主题。"
    text = f"{theme_text}\n\n新图片的标题：{title}\n\n这张新图片该归进哪个主题？"
    return [
        {"type": "text", "text": text},
        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image_b64}"}},
    ]


def decide_theme(image_b64: str, title: str, candidates: list[dict]) -> dict:
    """返回 {"action": "join", "theme_id": 3} 或 {"action": "new", "name": "People"}。"""
    body = {
        "model": DEEPSEEK_MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_user_message(title, image_b64, candidates)},
        ],
        "thinking": {"type": "disabled"},  # 简单判断不需要先想，快一倍多
        "response_format": {"type": "json_object"},
    }
    return json.loads(chat(body)["choices"][0]["message"]["content"])


def chat(body: dict, timeout: float = 60) -> dict:
    """发一次 DeepSeek 对话请求，返回完整响应。分类和 Agent 共用。"""
    return _post(DEEPSEEK_ENDPOINT, body, timeout)


def search(query: str, count: int = 8) -> list[dict]:
    """DeepSeek 搜索接口：搜一个词，返回结果列表，每条有标题、链接、长摘要。"""
    return _post(DEEPSEEK_SEARCH_ENDPOINT, {"query": query[:128], "count": count}, 30)["results"]


def _post(url: str, body: dict, timeout: float) -> dict:
    """网络偶尔抖动或临时跳转，最多试三次，每次多等一会儿。"""
    headers = {"Authorization": f"Bearer {os.environ['DEEPSEEK_API_KEY']}"}
    last = None
    for attempt in range(3):
        try:
            resp = httpx.post(url, json=body, headers=headers,
                              timeout=timeout, follow_redirects=True)
            resp.raise_for_status()
            return resp.json()
        except Exception as err:
            last = err
            time.sleep(2 * (attempt + 1))
    raise LLMError(f"DeepSeek 调用失败：{last}")


def parse_json_text(text: str) -> dict | None:
    """从模型的文字回复里取出 JSON 对象。模型偶尔会包一层代码块或多说一句。"""
    text = text.strip()
    if text.startswith("```"):
        text = text.strip("`")
        text = text[text.find("{"):] if "{" in text else text
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        return json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        return None
