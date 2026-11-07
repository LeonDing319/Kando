"""Kando 视角拓展 Agent. 跑：python -m agent.expand <theme_id>"""

import sys
from pathlib import Path
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND_DIR / ".env")
sys.path.insert(0, str(BACKEND_DIR))

import asyncio
import json
from typing import Any

from claude_agent_sdk import (
    query,
    tool,
    create_sdk_mcp_server,
    ClaudeAgentOptions,
    AssistantMessage,
    ResultMessage,
    TextBlock,
    ToolUseBlock,
)

from vector_store import list_all_materials


PROMPT_PATH = Path(__file__).resolve().parent / "prompt.md"


class ExpandError(Exception):
    """Agent 跑失败或输出格式不对时抛出."""


@tool(
    "get_theme_materials",
    "Fetch all materials (title and body) for a given theme by theme id. Returns the list of nodes in that theme.",
    {"theme_id": int},
)
async def get_theme_materials(args: dict[str, Any]) -> dict[str, Any]:
    theme_id = args["theme_id"]
    materials = list_all_materials()
    filtered = [
        {"title": m.get("title", ""), "body": m.get("body", "")}
        for m in materials
        if str(m.get("theme_id", "")) == str(theme_id)
    ]
    return {
        "content": [
            {
                "type": "text",
                "text": json.dumps(
                    {"theme_id": theme_id, "materials": filtered},
                    ensure_ascii=False,
                    indent=2,
                ),
            }
        ]
    }


def load_system_prompt() -> str:
    return PROMPT_PATH.read_text(encoding="utf-8")


def extract_json(text: str) -> dict | None:
    text = text.strip()
    if text.startswith("```"):
        lines = text.split("\n")
        text = "\n".join(lines[1:-1] if lines[-1].startswith("```") else lines[1:])
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start >= 0 and end > start:
            try:
                return json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                return None
    return None


async def run_expand(theme_id: int, verbose: bool = False) -> dict[str, Any]:
    """跑视角拓展 Agent，返回解析后的 {title, body, sources}。

    verbose=True 时打印 Agent 中间消息（CLI 调试用）。
    Agent 跑失败或输出不合法时抛 ExpandError。
    """
    system_prompt = load_system_prompt()

    kando_server = create_sdk_mcp_server(
        name="kando",
        version="1.0.0",
        tools=[get_theme_materials],
    )

    options = ClaudeAgentOptions(
        system_prompt=system_prompt,
        mcp_servers={"kando": kando_server},
        allowed_tools=[
            "mcp__kando__get_theme_materials",
            "WebSearch",
        ],
        setting_sources=[],
    )

    user_prompt = f"Please expand theme id={theme_id} with a new perspective node."

    final_text: str | None = None
    async for message in query(prompt=user_prompt, options=options):
        if verbose and isinstance(message, AssistantMessage):
            for block in message.content:
                if isinstance(block, TextBlock):
                    print(f"[Agent]\n{block.text}\n")
                elif isinstance(block, ToolUseBlock):
                    print(f"[Tool call] {block.name}")
                    print(f"  input: {json.dumps(block.input, ensure_ascii=False)}\n")
        if isinstance(message, ResultMessage):
            if verbose:
                print(f"[Done] status={message.subtype}")
            if message.subtype == "success":
                final_text = message.result

    if not final_text:
        raise ExpandError("Agent did not return a final result")

    parsed = extract_json(final_text)
    if parsed is None:
        raise ExpandError(f"Failed to parse JSON from Agent output: {final_text!r}")

    for field in ("title", "body", "sources"):
        if field not in parsed:
            raise ExpandError(f"Missing required field: {field}")

    return parsed


def _print_cli_summary(result: dict[str, Any]) -> None:
    sep = "·" * 60
    print(f"\n{sep}")
    print("Parsed JSON:")
    print(sep)
    print(json.dumps(result, ensure_ascii=False, indent=2))

    print(f"\n{sep}")
    print("Schema check:")
    print(sep)
    if isinstance(result.get("title"), str):
        wc = len(result["title"].split())
        print(f"  title word count: {wc} (limit: 5)")
    if isinstance(result.get("body"), str):
        wc = len(result["body"].split())
        print(f"  body word count: {wc} (target: 150 to 250)")
    if isinstance(result.get("sources"), list):
        print(f"  sources count: {len(result['sources'])}")
    print()


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: python -m agent.expand <theme_id>")
        sys.exit(1)
    try:
        theme_id = int(sys.argv[1])
    except ValueError:
        print(f"Invalid theme_id: {sys.argv[1]}")
        sys.exit(1)

    banner = "=" * 60
    print(f"\n{banner}")
    print(f"  Kando Agent: expanding theme id={theme_id}")
    print(f"{banner}\n")

    try:
        result = asyncio.run(run_expand(theme_id, verbose=True))
    except ExpandError as e:
        print(f"\n[Error] {e}")
        sys.exit(1)

    _print_cli_summary(result)


if __name__ == "__main__":
    main()
