import os
import httpx
from dotenv import load_dotenv

load_dotenv()

DEEPSEEK_API_KEY = os.environ["DEEPSEEK_API_KEY"]
DEEPSEEK_ENDPOINT = "https://api.deepseek.com/v1/chat/completions"
DEEPSEEK_MODEL = "deepseek-chat"


def name_theme(material_text: str) -> str:
    prompt = (
        "You are a content tagger for Kando. "
        "Given a piece of user material, output a concise theme name "
        "of 2 to 4 English words that captures its core topic. "
        "Reply with the theme name only, no punctuation, no quotes, no explanation.\n"
        f"Material: {material_text}"
    )
    payload = {
        "model": DEEPSEEK_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 40,
        "temperature": 0.3,
    }
    headers = {
        "Authorization": f"Bearer {DEEPSEEK_API_KEY}",
        "Content-Type": "application/json",
    }
    response = httpx.post(
        DEEPSEEK_ENDPOINT, headers=headers, json=payload, timeout=30
    )
    response.raise_for_status()
    name = response.json()["choices"][0]["message"]["content"].strip()
    return name[:50]
