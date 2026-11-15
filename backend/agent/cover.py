"""给新节点找图。

DeepSeek 自带的图片搜索只能以图搜图，不能用文字搜图片，所以换个办法：
打开 Agent 选中的来源网页，取它的封面图（网页里 og:image 这类标记指向的那张预览图）。
很多网站的封面图是和正文无关的通用配图，所以下载后再让 DeepSeek 看一眼，确认画的就是这个东西，才存进 uploads。
"""

import base64
import html
import json
import re
import time
from io import BytesIO
from urllib.parse import quote, urljoin

import httpx
from PIL import Image, UnidentifiedImageError

import llm
from db import UPLOADS_DIR

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
}
# 网页声明封面图的几种写法，越靠前越优先
COVER_KEYS = ["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"]
MIN_SIDE = 200    # 太小的图多半是网站图标，不要
MAX_SIDE = 2048   # 和示例素材一样，长边超过 2048 才缩小


def find_cover_url(page_html: str, page_url: str) -> str | None:
    """从网页源码里找封面图地址，相对地址补成完整地址。找不到返回 None。"""
    found: dict[str, str] = {}
    for tag in re.findall(r"<meta\b[^>]*>", page_html, re.IGNORECASE):
        key = re.search(r"""(?:property|name)\s*=\s*["']([^"']+)["']""", tag, re.IGNORECASE)
        content = re.search(r"""content\s*=\s*["']([^"']+)["']""", tag, re.IGNORECASE)
        if key and content:
            found.setdefault(key.group(1).strip().lower(), html.unescape(content.group(1).strip()))
    for k in COVER_KEYS:
        if k in found:
            return urljoin(page_url, found[k])
    return None


CHECK_PROMPT = (
    "判断这张图和下面这个东西是否直接相关。它本身、它的某个版本或型号、作品图、人物肖像、"
    "书封或海报、相关实物和现场都算相关；只有网站标志、和这个东西无关的通用配图才算不相关。"
    '只输出 JSON：{"match": true} 或 {"match": false}'
)
WIKI_SEARCH = "https://en.wikipedia.org/w/rest.php/v1/search/page"
WIKI_SUMMARY = "https://en.wikipedia.org/api/rest_v1/page/summary/"


def shows_subject(img: Image.Image, title: str, body: str) -> bool:
    """让 DeepSeek 看图，判断这张封面图画的是不是节点讲的那个东西。"""
    small = img.copy()
    small.thumbnail((768, 768))
    buf = BytesIO()
    small.save(buf, format="JPEG", quality=85)
    image_b64 = base64.b64encode(buf.getvalue()).decode()
    body_json = {
        "model": llm.DEEPSEEK_MODEL,
        "thinking": {"type": "disabled"},
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": CHECK_PROMPT},
            {"role": "user", "content": [
                {"type": "text", "text": f"标题：{title}\n介绍：{body[:400]}"},
                {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image_b64}"}},
            ]},
        ],
    }
    content = llm.chat(body_json)["choices"][0]["message"]["content"] or "{}"
    return bool(json.loads(content).get("match"))


def page_cover_url(page_url: str) -> str | None:
    """打开来源网页，找它的封面图地址。"""
    page = httpx.get(page_url, headers=HEADERS, timeout=15, follow_redirects=True)
    page.raise_for_status()
    return find_cover_url(page.text, str(page.url))


def wikipedia_image_url(title: str) -> str | None:
    """用维基百科站内搜索找到最贴近标题的词条，再取词条主图。"""
    found = httpx.get(WIKI_SEARCH, params={"q": title, "limit": 1}, headers=HEADERS,
                      timeout=15, follow_redirects=True)
    found.raise_for_status()
    pages = found.json().get("pages") or []
    if not pages:
        return None
    resp = httpx.get(WIKI_SUMMARY + quote(pages[0]["key"]), headers=HEADERS,
                     timeout=15, follow_redirects=True)
    resp.raise_for_status()
    image = resp.json().get("originalimage") or resp.json().get("thumbnail")
    return image["source"] if image else None


def download_cover(page_url: str, title: str, body: str) -> tuple[bool, str | None]:
    """取来源网页的封面图，确认和内容相关后存进 uploads。
    返回（网页能不能打开，图片文件名）。图片没有就是 None，交给下一个来源去试。"""
    try:
        cover_url = page_cover_url(page_url)
    except httpx.HTTPError as err:
        print(f"[Agent] 网页打不开：{page_url}（{err}）")
        return False, None
    return True, save_if_relevant(cover_url, title, body, page_url)


def download_wikipedia_image(title: str, body: str) -> str | None:
    """来源网页都没有合格的图时，再试维基百科同名词条的主图。"""
    try:
        return save_if_relevant(wikipedia_image_url(title), title, body, f"维基百科：{title}")
    except (httpx.HTTPError, ValueError) as err:
        print(f"[Agent] 维基百科没取到图：{title}（{err}）")
        return None


def save_if_relevant(image_url: str | None, title: str, body: str, where: str) -> str | None:
    """下载图片，太小或和内容无关就不要，合格的存进 uploads。"""
    if image_url is None:
        return None
    try:
        resp = httpx.get(image_url, headers=HEADERS, timeout=20, follow_redirects=True)
        resp.raise_for_status()
        img = Image.open(BytesIO(resp.content)).convert("RGB")
    except (httpx.HTTPError, UnidentifiedImageError, OSError) as err:
        print(f"[Agent] 图片下载失败：{where}（{err}）")
        return None

    if min(img.size) < MIN_SIDE:
        return None
    try:
        relevant = shows_subject(img, title, body)
    except llm.LLMError as err:
        print(f"[Agent] 看图核对失败：{where}（{err}）")
        return None
    if not relevant:
        print(f"[Agent] 图片和内容对不上，跳过：{where}")
        return None
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    name = f"agent_{int(time.time() * 1000)}.jpg"
    img.save(UPLOADS_DIR / name, format="JPEG", quality=90)
    return name
