"""拓展 Agent 的测试。大模型、搜索、下载图片都换成假的，不联网。"""

import json

import pytest

import db
import embedding
import llm
from agent import cover, expand, profile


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


# ---------- 小工具 ----------

def test_clean_url_drops_anchor_and_tracking():
    url = "https://example.com/a?id=3&utm_source=x&source=post_page#1#1"
    assert expand.clean_url(url) == "https://example.com/a?id=3"


def test_pick_sources_keeps_valid_indexes_in_order():
    results = [{"url": f"https://e.com/{i}"} for i in range(3)]
    assert expand.pick_sources({"sources": [2, 9, 0, 2]}, results) == ["https://e.com/2", "https://e.com/0"]
    assert expand.pick_sources({"source": 1}, results) == ["https://e.com/1"]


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

def test_run_expand_searches_again_when_results_are_not_enough(temp_db, monkeypatch):
    replies = iter([
        {"summary": "Drawn to space.", "keywords": [], "threads": []},          # 画像
        {"intent": "i", "direction": "d", "queries": ["first query"]},          # 意图推理
        {"enough": False, "query": "second query"},                             # 第 1 轮：不够
        {"enough": True, "subject": "Pioneer plaque", "title": "Pioneer Plaque",  # 第 2 轮：写节点
         "body": "A plaque.", "sources": [1, 0], "reason": "r"},
    ])
    searched = []
    monkeypatch.setattr(llm, "chat", lambda body, timeout=60: fake_reply(next(replies)))
    monkeypatch.setattr(llm, "search", lambda q, count=8: searched.append(q) or [
        {"url": f"https://e.com/{q.replace(' ', '_')}", "title": q, "summary": "s"}])
    asked = []
    monkeypatch.setattr(cover, "download_cover",
                        lambda url, subject, body, log: asked.append(subject) or (True, "agent_1.jpg"))
    monkeypatch.setattr(embedding, "embed_image", lambda path: [0.0, 1.0])
    monkeypatch.setattr(embedding, "embed_title", lambda text: [1.0, 0.0])

    result = expand.run_expand(temp_db)

    assert searched == ["first query", "second query"]
    assert result["title"] == "Pioneer Plaque"
    assert result["source_url"] == "https://e.com/second_query"
    assert result["image_file"] == "agent_1.jpg"
    assert asked == ["Pioneer plaque"]          # 找图用的是标准名，不是标题
    assert result["image_vector"] == [0.0, 1.0]  # 有图就用图片向量，图谱才能连线
    tools = [step["tool"] for step in result["trace"]]
    assert tools == ["ReadMindspace", "InferIntent", "WebSearch", "Judge", "WebSearch", "Judge",
                     "Write", "FindImage", "Embed", "Complete"]
    assert all(step["status"] == "done" for step in result["trace"][:-1])
    assert result["trace"][-1]["status"] == "complete"
    assert "Pioneer Plaque" in result["trace"][-1]["result"][0]


def test_run_fails_when_no_image_found_anywhere(temp_db, monkeypatch):
    replies = iter([
        {"summary": "s"},
        {"intent": "i", "direction": "d", "queries": ["q"]},
        {"enough": True, "subject": "X", "title": "T", "body": "B", "sources": [0]},
    ])
    monkeypatch.setattr(llm, "chat", lambda body, timeout=60: fake_reply(next(replies)))
    monkeypatch.setattr(llm, "search", lambda q, count=8: [{"url": f"https://e.com/{q}", "title": "t"}])
    tried = []
    monkeypatch.setattr(cover, "download_cover", lambda url, subject, body, log: tried.append(url) or (True, None))
    monkeypatch.setattr(cover, "download_wikipedia_image",
                        lambda subject, body, log, trusted=True: tried.append("wiki"))
    monkeypatch.setattr(cover, "download_commons_image", lambda subject, body, log: tried.append("commons"))

    events = []
    with pytest.raises(expand.ExpandError):
        expand.run_expand(temp_db, emit=events.append)
    # 四道都试过：来源网页、维基百科、按标准名再搜、维基共享资源
    assert tried == ["https://e.com/q", "wiki", "https://e.com/X", "commons"]
    assert events[-1]["tool"] == "FindImage" and events[-1]["status"] == "error"


def test_same_name_ignores_case_and_punctuation():
    assert cover.same_name("Pioneer plaque", "pioneer Plaque")
    assert cover.same_name("Itō Jakuchū", "Itō Jakuchū")
    assert not cover.same_name("Claude Shannon", "John Tukey")


def test_duplicate_image_is_detected(temp_db):
    db.insert_material(url="local://s.png", material_type="image", theme_id=str(temp_db),
                       title="Claude Shannon", body="", image_vector=[1.0, 0.0], title_vector=[1.0, 0.0])
    assert cover.duplicates_collection([0.95, 0.1]) == "Claude Shannon"
    assert cover.duplicates_collection([0.1, 1.0]) is None


def test_run_expand_rejects_made_up_source(temp_db, monkeypatch):
    replies = iter([
        {"summary": "s"},
        {"intent": "i", "direction": "d", "queries": ["q"]},
        {"enough": True, "title": "T", "body": "B", "sources": [7]},  # 编号超出搜索结果
    ])
    monkeypatch.setattr(llm, "chat", lambda body, timeout=60: fake_reply(next(replies)))
    monkeypatch.setattr(llm, "search", lambda q, count=8: [{"url": "https://e.com", "title": "t"}])

    events = []
    with pytest.raises(expand.ExpandError):
        expand.run_expand(temp_db, emit=events.append)
    assert events[-1]["status"] == "error"  # 出错时轨迹上最后一步标红


def test_source_column_is_saved(temp_db):
    material_id = db.insert_material(url="", material_type="agent_expansion", theme_id=str(temp_db),
                                      title="T", body="B", source="https://e.com")
    saved = next(m for m in db.list_all_materials() if m["id"] == material_id)
    assert saved["source"] == "https://e.com"
