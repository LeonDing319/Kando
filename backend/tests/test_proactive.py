"""Proactive 的测试：热度怎么算、什么时候触发、四道闸。不真的跑 Agent。"""

import time

import pytest

import db
from agent import proactive

DAY = proactive.DAY


@pytest.fixture
def theme(tmp_path, monkeypatch):
    """一个有 3 张素材的主题。触发后不真的开后台线程，只记下要跑谁。"""
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "test.db")
    db.init_db()
    theme_id = db.create_theme("Films", [1.0, 0.0], [1.0, 0.0])
    for title in ("Arrival", "Moon", "Her"):
        db.insert_material(url="local://a.png", material_type="image", theme_id=str(theme_id), title=title)
    queued = []
    monkeypatch.setattr(proactive, "enqueue", queued.append)
    return theme_id, queued


def test_two_uploads_cross_the_line(theme):
    theme_id, queued = theme
    proactive.record(theme_id, "upload")
    assert queued == []            # 3 分，没过线
    proactive.record(theme_id, "upload")
    assert queued == [theme_id]    # 6 分，触发


def test_heat_fades_with_time(theme):
    theme_id, _ = theme
    now = time.time()
    db.add_event(theme_id, "upload", created_at=int(now - 3 * DAY))  # 3 天前的 3 分，现在只剩一半
    assert proactive.heat(theme_id, db.list_events(), now) == pytest.approx(1.5, abs=0.01)
    db.add_event(theme_id, "upload", created_at=int(now - 3 * DAY))
    assert proactive.decide(theme_id, now) == "热度没过线"  # 一共 3 分


def test_heat_starts_over_after_a_run(theme):
    theme_id, _ = theme
    now = time.time()
    db.add_event(theme_id, "upload", created_at=int(now - 100))
    db.add_event(theme_id, "upload", created_at=int(now - 90))
    db.add_event(theme_id, "run", created_at=int(now - 50))
    assert proactive.heat(theme_id, db.list_events(), now) == 0


def test_unseen_node_blocks_until_opened(theme):
    theme_id, queued = theme
    node = db.insert_material(url="", material_type="agent_expansion", theme_id=str(theme_id), title="Solaris")
    db.add_event(theme_id, "proactive_node", node)
    proactive.record(theme_id, "upload")
    proactive.record(theme_id, "upload")
    assert queued == [] and proactive.decide(theme_id) == "上次带回的节点还没看"
    proactive.record(theme_id, "open_node", node)  # 点开看了：闸打开，还多加 2 分
    assert queued == [theme_id]


def test_small_theme_is_blocked(theme):
    _, queued = theme
    small = db.create_theme("Tiny", [0.0, 1.0], [0.0, 1.0])
    proactive.record(small, "upload")
    proactive.record(small, "upload")
    assert queued == [] and proactive.decide(small) == "素材太少"


def test_daily_limit(theme):
    theme_id, queued = theme
    now = int(time.time())
    for i in range(proactive.DAILY_RUNS):
        db.add_event(theme_id, "run", created_at=now - 3600 - i)
    proactive.record(theme_id, "upload")
    proactive.record(theme_id, "upload")
    assert queued == [] and proactive.decide(theme_id) == "今天已经跑满"


def test_deleting_a_node_cools_the_theme_down(theme):
    theme_id, queued = theme
    proactive.record(theme_id, "upload")
    proactive.record(theme_id, "delete_node", 99)
    proactive.record(theme_id, "upload")
    proactive.record(theme_id, "upload")
    proactive.record(theme_id, "upload")  # 分数够了（3 - 4 + 9 = 8），但还在冷却
    assert queued == [] and proactive.decide(theme_id) == "刚删过带回的节点，冷却中"


def test_background_run_saves_the_node_and_resets_heat(theme, monkeypatch):
    theme_id, _ = theme
    db.add_event(theme_id, "upload")
    db.add_event(theme_id, "upload")
    monkeypatch.setattr(proactive, "run_expand", lambda tid: {"title": "Solaris"})

    def save(tid, result):
        new_id = db.insert_material(url="", material_type="agent_expansion", theme_id=str(tid),
                                    title=result["title"])
        return {"id": new_id, "title": result["title"]}
    monkeypatch.setattr(proactive, "save_node", save)

    proactive._waiting.append(theme_id)
    proactive._work()  # 直接在这里跑完，不开线程

    state = proactive.status()
    assert state["running"] is None
    assert len(state["unseen"][str(theme_id)]) == 1   # Agent 页会给这个主题亮标记
    assert state["heat"][str(theme_id)] == 0          # 热度清零
