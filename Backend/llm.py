import base64
import os
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv()

GEMINI_API_KEY = os.environ["GEMINI_API_KEY"]
GEMINI_MODEL = "gemini-3.5-flash"
GEMINI_ENDPOINT = (
    f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
)

MIME_BY_EXT = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
}


def _inline_data(image_path: str) -> dict:
    ext = Path(image_path).suffix.lower()
    mime = MIME_BY_EXT.get(ext, "image/jpeg")
    with open(image_path, "rb") as f:
        b64 = base64.standard_b64encode(f.read()).decode()
    return {"inline_data": {"mime_type": mime, "data": b64}}


def name_theme(image_paths: list[str]) -> str:
    prompt = (
        "Look at the following image(s). They belong to the same group. "
        "Give a single category title for this group, 1 or 2 English words only. "
        "Examples: car, animal, screenshot, architecture, food, people, nature, art. "
        "Reply with the title only, no punctuation, no quotes, no explanation."
    )
    parts = [{"text": prompt}] + [_inline_data(p) for p in image_paths]
    body = {"contents": [{"parts": parts}]}
    response = httpx.post(
        GEMINI_ENDPOINT,
        params={"key": GEMINI_API_KEY},
        json=body,
        timeout=60,
    )
    response.raise_for_status()
    text = response.json()["candidates"][0]["content"]["parts"][0]["text"]
    return text.strip().strip('"').strip("'")[:50]
