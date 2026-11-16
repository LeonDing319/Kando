"""拓展 Agent 的测试。大模型、搜索、下载图片都换成假的，不联网。"""

import json

import pytest

import db
import embedding
import llm
from agent import cover, execute, expand, profile


@pytest.fixture
def temp_db(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(profile, "MEMORY_PATH", tmp_path / "agent_memory.json")
    db.init_db()
    theme_id = db.create_theme("Space", [1.0, 0.0], [1.0, 0.0])
    db.insert_material(url="local://a.png", material_type="image", theme_id=str(theme_id),
                       title="Sputnik 1", body="A beeping metal ball.")
    return theme_id


def fake_reply(payload: dict) -> dict:
    return {"choices": [{"message": {"content": json.dumps(payload)}}]}


def tool_reply(name: str, args: dict, thought: str = "") -> dict:
    """假的模型回复：调用一个工具。"""
    return {"choices": [{"message": {"content": thought, "tool_calls": [
        {"id": f"call_{name}", "type": "function",
         "function": {"name": name, "arguments": json.dumps(args)}}]}}]}


BODY = "A plaque on Pioneer 10. It shows a man and a woman. It maps the Sun against pulsars."


def fake_llm(monkeypatch, replies, type_ok=True):
    """按顺序回放模型回复；提交时的类型检查单独回答。"""
    replies = iter(replies)

    def chat(body, timeout=60):
        system = body["messages"][0]["content"]
        if system == execute.TYPE_CHECK_PROMPT:
            return fake_reply({"match": type_ok, "why": "w"})
        return next(replies)
    monkeypatch.setattr(llm, "chat", chat)


# ---------- 小工具 ----------

def test_clean_url_drops_anchor_and_tracking():
    url = "https://example.com/a?id=3&utm_source=x&source=post_page#1#1"
    assert execute.clean_url(url) == "https://example.com/a?id=3"


def test_find_cover_url_prefers_og_image_and_resolves_relative():
    page = ('<meta name="twitter:image" content="/t.jpg">'
            '<meta content="/og.jpg" property="og:image">')
    assert cover.find_cover_url(page, "https://site.org/page") == "https://site.org/og.jpg"
    assert cover.find_cover_url("<html></html>", "https://site.org") is None


def test_parse_json_text_handles_code_fence():
    assert llm.parse_json_text('```json\n{"a": 1}\n```') == {"a": 1}
    assert llm.parse_json_text("no json here") is None


# ---------- 长期记忆 ----------

def test_profile_is_reused_until_materials_change(temp_db, monkeypatch):
    calls = []

    def fake_chat(body, timeout=60):
        calls.append(body)
        return fake_reply({"summary": "Drawn to space.", "keywords": ["space"], "threads": []})

    monkeypatch.setattr(llm, "chat", fake_chat)
    assert profile.get_profile()["summary"] == "Drawn to space."
    profile.get_profile()
    assert len(calls) == 1  # 素材没变，直接读记忆

    db.insert_material(url="local://b.png", material_type="image", theme_id=str(temp_db),
                       title="Earthrise", body="Earth over the Moon.")
    profile.get_profile()
    assert len(calls) == 2  # 新增素材后重写画像


def test_agent_nodes_do_not_change_the_profile(temp_db, monkeypatch):
    monkeypatch.setattr(llm, "chat", lambda body, timeout=60: fake_reply({"summary": "s"}))
    profile.get_profile()
    before = profile.load_memory()["fingerprint"]
    db.insert_material(url="", material_type="agent_expansion", theme_id=str(temp_db),
                       title="Pioneer Plaque", body="...")
    assert profile.fingerprint(profile.user_materials()) == before


# ---------- 整个循环 ----------

def test_same_name_ignores_case_and_punctuation():
    assert cover.same_name("Pioneer plaque", "pioneer Plaque")
    assert cover.same_name("Itō Jakuchū", "Itō Jakuchū")
    assert not cover.same_name("Claude Shannon", "John Tukey")


def test_duplicate_image_is_detected(temp_db):
    db.insert_material(url="local://s.png", material_type="image", theme_id=str(temp_db),
                       title="Claude Shannon", body="", image_vector=[1.0, 0.0], title_vector=[1.0, 0.0])
    assert cover.duplicates_collection([0.95, 0.1]) == "Claude Shannon"
    assert cover.duplicates_collection([0.1, 1.0]) is None


def test_source_column_is_saved(temp_db):
    material_id = db.insert_material(url="", material_type="agent_expansion", theme_id=str(temp_db),
                                      title="T", body="B", source="https://e.com")
    saved = next(m for m in db.list_all_materials() if m["id"] == material_id)
    assert saved["source"] == "https://e.com"


# ---------- 执行 Agent ----------

PLAN = [fake_reply({"summary": "Drawn to space.", "keywords": [], "threads": []}),   # 画像
        fake_reply({"intent": "i", "direction": "d", "queries": ["pioneer plaque"]})]  # 意图推理


def fake_tools(monkeypatch, images=("agent_1.jpg",)):
    monkeypatch.setattr(llm, "search", lambda q, count=6: [
        {"url": f"https://e.com/{q.replace(' ', '_')}#top", "title": q, "summary": "s"}])
    found = iter(images)
    monkeypatch.setattr(cover, "download_wikipedia_image",
                        lambda name, body, log, trusted=True: next(found, None))
    monkeypatch.setattr(cover, "download_commons_image", lambda name, body, log: None)
    monkeypatch.setattr(embedding, "embed_image", lambda path: [0.0, 1.0])
    monkeypatch.setattr(embedding, "embed_title", lambda text: [1.0, 0.0])


SUBMIT = {"subject": "Pioneer plaque", "title": "Pioneer Plaque", "body": BODY,
          "sources": [0], "image": "agent_1.jpg", "reason": "r"}


def test_agent_chooses_its_own_tools_until_submit_is_accepted(temp_db, monkeypatch):
    fake_llm(monkeypatch, PLAN + [
        tool_reply("web_search", {"query": "pioneer plaque"}, "Search first."),
        tool_reply("find_image", {"where": "wikipedia", "subject": "Pioneer plaque", "description": "d"}),
        tool_reply("submit_node", SUBMIT),
    ])
    fake_tools(monkeypatch)

    result = expand.run_expand(temp_db)

    assert result["title"] == "Pioneer Plaque"
    assert result["source_url"] == "https://e.com/pioneer_plaque"  # 锚点去掉了
    assert result["image_file"] == "agent_1.jpg"
    tools = [step["tool"] for step in result["trace"]]
    assert tools == ["ReadMindspace", "InferIntent", "Think", "WebSearch", "FindImage",
                     "Write", "Embed", "Complete"]
    assert result["trace"][-1]["status"] == "complete"


def test_submit_is_rejected_until_the_node_is_complete(temp_db, monkeypatch):
    fake_llm(monkeypatch, PLAN + [
        tool_reply("web_search", {"query": "pioneer plaque"}),
        tool_reply("submit_node", {**SUBMIT, "sources": [7]}),          # 编号是编的
        tool_reply("submit_node", SUBMIT),                               # 还没找图
        tool_reply("find_image", {"where": "wikipedia", "subject": "Pioneer plaque", "description": "d"}),
        tool_reply("submit_node", {**SUBMIT, "body": "Too short."}),     # 正文不够 3 句
        tool_reply("submit_node", SUBMIT),
    ])
    fake_tools(monkeypatch)

    result = expand.run_expand(temp_db)

    writes = [s["result"][0] for s in result["trace"] if s["tool"] == "Write"]
    assert writes[0].startswith("Rejected: sources")
    assert writes[1].startswith("Rejected: image")
    assert writes[2].startswith("Rejected: body")
    assert writes[3] == "r"


def test_wrong_kind_or_duplicate_is_rejected(temp_db, monkeypatch):
    fake_llm(monkeypatch, PLAN + [
        tool_reply("web_search", {"query": "pioneer plaque"}),
        tool_reply("find_image", {"where": "wikipedia", "subject": "Pioneer plaque", "description": "d"}),
        tool_reply("submit_node", {**SUBMIT, "subject": "Sputnik 1", "title": "Sputnik 1"}),  # 收藏里已有
        tool_reply("submit_node", SUBMIT),                                                    # 类型不对
    ] + [tool_reply("web_search", {"query": f"q{i}"}) for i in range(20)], type_ok=False)
    fake_tools(monkeypatch)

    events = []
    with pytest.raises(execute.ExecuteError):
        expand.run_expand(temp_db, emit=events.append)
    writes = [e["result"][0] for e in events if e["tool"] == "Write" and e["status"] == "done"]
    assert "already in the collection" in writes[0]
    assert writes[1].startswith("Rejected: Wrong kind")


def test_run_stops_after_too_many_tool_calls(temp_db, monkeypatch):
    fake_llm(monkeypatch, PLAN + [tool_reply("web_search", {"query": f"q{i}"}) for i in range(30)])
    fake_tools(monkeypatch)

    events = []
    with pytest.raises(execute.ExecuteError, match="tool calls"):
        expand.run_expand(temp_db, emit=events.append)
    searches = {e["id"] for e in events if e["tool"] == "WebSearch"}
    assert len(searches) == execute.MAX_TOOL_CALLS
    assert events[-1]["tool"] == "Stop" and events[-1]["status"] == "error"  # 轨迹最后一步标红


def test_unused_images_are_deleted(temp_db, monkeypatch, tmp_path):
    monkeypatch.setattr(db, "UPLOADS_DIR", tmp_path)
    for name in ("agent_1.jpg", "agent_2.jpg"):
        (tmp_path / name).write_bytes(b"x")
    fake_llm(monkeypatch, PLAN + [
        tool_reply("web_search", {"query": "pioneer plaque"}),
        tool_reply("find_image", {"where": "wikipedia", "subject": "Pioneer plaque", "description": "d"}),
        tool_reply("find_image", {"where": "wikipedia", "subject": "Pioneer plaque", "description": "d"}),
        tool_reply("submit_node", {**SUBMIT, "image": "agent_2.jpg"}),
    ])
    fake_tools(monkeypatch, images=("agent_1.jpg", "agent_2.jpg"))

    expand.run_expand(temp_db)

    assert not (tmp_path / "agent_1.jpg").exists()
    assert (tmp_path / "agent_2.jpg").exists()


def test_bad_json_and_failing_tools_go_back_to_the_model(temp_db, monkeypatch):
    broken = tool_reply("web_search", {"query": "x"})
    broken["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"] = '{"query": '
    fake_llm(monkeypatch, PLAN + [
        broken,                                                   # 参数不是合法 JSON
        tool_reply("web_search", {"query": "pioneer plaque"}),    # 搜索接口报错
        tool_reply("web_search", {"query": "pioneer plaque"}),
        tool_reply("find_image", {"where": "wikipedia", "subject": "Pioneer plaque", "description": "d"}),
        tool_reply("submit_node", SUBMIT),
    ])
    fake_tools(monkeypatch)
    good_search = llm.search
    failures = iter([True])

    def flaky_search(q, count=6):
        if next(failures, False):
            raise llm.LLMError("timeout")
        return good_search(q, count)
    monkeypatch.setattr(llm, "search", flaky_search)

    result = expand.run_expand(temp_db)

    assert result["title"] == "Pioneer Plaque"  # 两次出错都没让整轮崩掉
    assert any("Tool failed" in step["result"] for step in result["trace"])
