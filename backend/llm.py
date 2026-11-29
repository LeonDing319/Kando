"""Stage 2: hand the new image, its title and the candidate themes to DeepSeek V4.1 Flash,
which decides which theme to join, or to create a new one."""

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
DEEPSEEK_MODEL = "deepseek-flash"  # DeepSeek V4.1 Flash, multimodal
TITLES_PER_THEME = 4               # how many existing titles the model sees per candidate theme

SYSTEM_PROMPT = """You are an assistant that organises saved material. The user collects images that move them, and you sort each new image into the right theme.

Rules:
1. First decide what kind of object the image shows, then match it to a theme. Object types include: a person, a kind of work (painting, film, photograph, music album and so on, with each medium kept separate), an event or product (a competition, a launch, an invention, a breakthrough), a living creature, a food, a place. Look at the image and at the title. A work title, a person's name or a product name in the title is the most direct clue. Do not sort by colour, composition, lighting, mood or any other visual style.
2. Objects of the same type go into the same theme, whatever field they belong to. For example, portraits of a chef, a singer and a scientist all go into People; a moon landing, an Olympic win and a new drug launch all go into Events.
3. Prefer an existing theme. Create a new theme only when the new image is not the same object type as any candidate theme.
4. Name a new theme after the object type, in one or two English words with the first letter capitalised, and never after a specific field: write People, not Scientists.

Output JSON only, one of the two:
Join an existing theme: {"action": "join", "theme_id": theme id}
Create a new theme: {"action": "new", "name": "theme name"}"""


class LLMError(Exception):
    pass


def image_to_base64(path: str) -> str:
    """Resize the image to a long edge of 768, then encode as base64. Saves bandwidth and cost."""
    img = Image.open(path).convert("RGB")
    img.thumbnail((768, 768))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode()


def build_user_message(title: str, image_b64: str, candidates: list[dict]) -> list[dict]:
    """Each theme in candidates has id, name and titles (titles of its existing saves),
    already ranked by stage 1 similarity, highest first."""
    if candidates:
        lines = []
        for c in candidates:
            titles = "; ".join(c["titles"][:TITLES_PER_THEME])
            lines.append(f"Theme {c['id']} \"{c['name']}\", existing saves: {titles}")
        theme_text = "Candidate themes:\n" + "\n".join(lines)
    else:
        theme_text = "There are no themes yet."
    text = f"{theme_text}\n\nTitle of the new image: {title}\n\nWhich theme should this new image go into?"
    return [
        {"type": "text", "text": text},
        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image_b64}"}},
    ]


def decide_theme(image_b64: str, title: str, candidates: list[dict]) -> dict:
    """Returns {"action": "join", "theme_id": 3} or {"action": "new", "name": "People"}."""
    body = {
        "model": DEEPSEEK_MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_user_message(title, image_b64, candidates)},
        ],
        "thinking": {"type": "disabled"},  # a simple decision needs no reasoning step; over twice as fast
        "response_format": {"type": "json_object"},
    }
    return json.loads(chat(body)["choices"][0]["message"]["content"])


def chat(body: dict, timeout: float = 60) -> dict:
    """Send one DeepSeek chat request and return the full response. Shared by classification and the agent."""
    return _post(DEEPSEEK_ENDPOINT, body, timeout)


def search(query: str, count: int = 8) -> list[dict]:
    """DeepSeek search endpoint: search one query and return results, each with a title, a link and a long summary."""
    return _post(DEEPSEEK_SEARCH_ENDPOINT, {"query": query[:128], "count": count}, 30)["results"]


def _post(url: str, body: dict, timeout: float) -> dict:
    """The network can hiccup or redirect, so try up to three times, waiting longer each time."""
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
    raise LLMError(f"DeepSeek request failed: {last}")


def parse_json_text(text: str) -> dict | None:
    """Extract the JSON object from the model's text reply. The model sometimes wraps it in a code block or adds a sentence."""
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
