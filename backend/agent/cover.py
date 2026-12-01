"""给新节点找图。

DeepSeek 自带的图片搜索只能以图搜图，不能用文字搜图片，所以换个办法：
打开 Agent 选中的来源网页，取它的封面图（网页里 og:image 这类标记指向的那张预览图）。
很多网站的封面图是和正文无关的通用配图，所以下载后再让 DeepSeek 看一眼，确认画的就是这个东西；
再用向量和用户已有的图比一比，太像说明是重复的，也不要。都通过了才存进 uploads。
"""

import base64
import html
import json
import re
import time
from io import BytesIO
from typing import Callable
from urllib.parse import quote, urljoin

import httpx
from PIL import Image, UnidentifiedImageError

import numpy as np

import db
import embedding
import llm
from db import UPLOADS_DIR

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
}
# 维基百科和维基共享资源不接受伪装成浏览器的请求（会回 429），要求脚本如实说明自己是脚本
WIKI_HEADERS = {"User-Agent": "image-lookup-script/1.0 (personal prototype; httpx)"}
# 网页声明封面图的几种写法，越靠前越优先
COVER_KEYS = ["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"]
MIN_SIDE = 200    # 太小的图多半是网站图标，不要
MAX_SIDE = 2048   # 和示例素材一样，长边超过 2048 才缩小
# 和用户已有的图相似度到这个数才算重复，只拦几乎同一张图。
# 同一个人的不同照片允许（实测香农两张不同照片 0.76），因为同一个人可以带回不同事件
DUPLICATE_SIM = 0.9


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
    "判断这张图和下面这个东西是否直接相关。它本身、它的某个版本或型号、作品图、书封或海报、"
    "相关实物和现场都算相关。如果它是一个人，图里必须是这个人本人；认出是另一个人，或者无法确定是本人，都算不相关。"
    "网站标志、和这个东西无关的通用配图也算不相关。"
    '只输出 JSON：{"match": true} 或 {"match": false}'
)
# 每一步发生了什么，写成一行英文交给轨迹显示
Log = Callable[[str], None]

WIKI_SEARCH = "https://en.wikipedia.org/w/rest.php/v1/search/page"
COMMONS_API = "https://commons.wikimedia.org/w/api.php"
WIKI_SUMMARY = "https://en.wikipedia.org/api/rest_v1/page/summary/"


def shows_subject(img: Image.Image, subject: str, body: str) -> bool:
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
                {"type": "text", "text": f"这个东西：{subject}\n介绍：{body[:400]}"},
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


def same_name(a: str, b: str) -> bool:
    """词条名和标准名是不是同一个，忽略大小写和标点。"""
    norm = lambda x: re.sub(r"[^a-z0-9]", "", x.lower())  # noqa: E731
    return norm(a) == norm(b)


def wikipedia_image_url(subject: str) -> str | None:
    """用维基百科站内搜索找词条，词条名必须就是这个东西的标准名，再取词条主图。"""
    found = httpx.get(WIKI_SEARCH, params={"q": subject, "limit": 1}, headers=WIKI_HEADERS,
                      timeout=15, follow_redirects=True)
    found.raise_for_status()
    pages = found.json().get("pages") or []
    if not pages or not same_name(pages[0]["title"], subject):
        return None
    resp = httpx.get(WIKI_SUMMARY + quote(pages[0]["key"]), headers=WIKI_HEADERS,
                     timeout=15, follow_redirects=True)
    resp.raise_for_status()
    image = resp.json().get("originalimage") or resp.json().get("thumbnail")
    return image["source"] if image else None


def site(url: str) -> str:
    return re.sub(r"^www\.", "", httpx.URL(url).host)


def download_cover(page_url: str, subject: str, body: str, log: Log) -> tuple[bool, str | None]:
    """取来源网页的封面图，确认和内容相关后存进 uploads。
    返回（网页能不能打开，图片文件名）。图片没有就是 None，交给下一个来源去试。"""
    where = site(page_url)
    try:
        cover_url = page_cover_url(page_url)
    except httpx.HTTPError:
        log(f"{where}: page blocked, skipped")
        return False, None
    if cover_url is None:
        log(f"{where}: no cover image")
        return True, None
    return True, save_if_relevant(cover_url, subject, body, where, log)


def download_wikipedia_image(subject: str, body: str, log: Log, trusted: bool = True) -> str | None:
    """维基百科同名词条的主图，词条名必须和要找的名字完全对上。
    用标准名查到的直接信任，不再让模型认图：模型常认不出不太有名的人的脸，会把本人照片误判成不相关。
    用找图关键词查到的（比如论文的模型名）还要看图核对。"""
    try:
        image_url = wikipedia_image_url(subject)
    except (httpx.HTTPError, ValueError):
        log(f"Wikipedia: lookup failed for {subject}")
        return None
    if image_url is None:
        log(f"Wikipedia: no article image for {subject}")
        return None
    return save_if_relevant(image_url, subject, body, "Wikipedia", log, check=not trusted)


def commons_image_urls(subject: str) -> list[str]:
    """在维基共享资源（Wikimedia Commons）的图片库里按名字搜，取前几张图的地址。"""
    resp = httpx.get(COMMONS_API, params={
        "action": "query", "format": "json", "generator": "search", "gsrnamespace": 6,
        "gsrsearch": f"filetype:bitmap {subject}", "gsrlimit": 4,
        "prop": "imageinfo", "iiprop": "url", "iiurlwidth": 1600,
    }, headers=WIKI_HEADERS, timeout=15, follow_redirects=True)
    resp.raise_for_status()
    pages = sorted((resp.json().get("query") or {}).get("pages", {}).values(),
                   key=lambda p: p.get("index", 0))
    return [p["imageinfo"][0].get("thumburl") or p["imageinfo"][0]["url"]
            for p in pages if p.get("imageinfo")]


def download_commons_image(subject: str, body: str, log: Log) -> str | None:
    """最后一道：维基共享资源里按名字搜到的图，逐张看图核对。"""
    try:
        urls = commons_image_urls(subject)
    except (httpx.HTTPError, ValueError):
        log(f"Wikimedia Commons: lookup failed for {subject}")
        return None
    if not urls:
        log(f"Wikimedia Commons: nothing found for {subject}")
    for url in urls:
        found = save_if_relevant(url, subject, body, "Wikimedia Commons", log)
        if found:
            return found
    return None


def duplicates_collection(vec: list[float]) -> str | None:
    """和用户收藏里的图比相似度，太像就返回那张图的标题，否则返回 None。"""
    items = [m for m in db.list_all_materials() if m["type"] == "image" and m["image_vector"]]
    if not items:
        return None
    existing = np.asarray([m["image_vector"] for m in items], dtype=np.float32)
    existing /= np.linalg.norm(existing, axis=1, keepdims=True)
    sims = existing @ (np.asarray(vec, dtype=np.float32) / np.linalg.norm(vec))
    best = int(sims.argmax())
    return items[best]["title"] if sims[best] >= DUPLICATE_SIM else None


def save_if_relevant(image_url: str, subject: str, body: str, where: str, log: Log,
                     check: bool = True) -> str | None:
    """下载图片，太小、和内容无关、和已有收藏重复都不要，合格的存进 uploads。
    check=False 表示来源已经足够可靠，跳过看图核对。"""
    try:
        headers = WIKI_HEADERS if site(image_url).endswith(("wikimedia.org", "wikipedia.org")) else HEADERS
        resp = httpx.get(image_url, headers=headers, timeout=20, follow_redirects=True)
        resp.raise_for_status()
        img = Image.open(BytesIO(resp.content)).convert("RGB")
    except (httpx.HTTPError, UnidentifiedImageError, OSError):
        log(f"{where}: image download failed")
        return None

    if min(img.size) < MIN_SIDE:
        log(f"{where}: image too small, skipped")
        return None
    try:
        relevant = shows_subject(img, subject, body) if check else True
    except llm.LLMError:
        log(f"{where}: image check failed")
        return None
    if not relevant:
        log(f"{where}: image unrelated to {subject}, skipped")
        return None
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    name = f"agent_{int(time.time() * 1000)}.jpg"
    path = UPLOADS_DIR / name
    img.save(path, format="JPEG", quality=90)
    twin = duplicates_collection(embedding.embed_image(str(path)))
    if twin:
        path.unlink()
        log(f"{where}: same image as \"{twin}\" in your collection, skipped")
        return None
    log(f"{where}: image saved")
    return name
