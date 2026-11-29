"""Flow tests for the two stage classification. The embedding model and the LLM are both replaced
with fakes, so only our own logic is tested: how candidate themes are picked, how the theme centre
is updated on a join, how a new theme is created, and how an invalid model answer is handled."""

import pytest

import classify
import db


@pytest.fixture
def temp_db(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "test.db")
    db.init_db()


@pytest.fixture
def fake_models(monkeypatch):
    """Fake vectors: point along x if the title contains cat, otherwise along y. Fake LLM: returns
    the answer set by the test and records the candidate themes it was shown."""
    seen = {}

    def vec(text):
        return [1.0, 0.0] if "cat" in text else [0.0, 1.0]

    monkeypatch.setattr(classify.embedding, "embed_image", lambda path: vec(path))
    monkeypatch.setattr(classify.embedding, "embed_title", vec)
    monkeypatch.setattr(classify.llm, "image_to_base64", lambda path: "img")

    def decide(image_b64, title, candidates):
        seen["candidates"] = candidates
        return seen["answer"]

    monkeypatch.setattr(classify.llm, "decide_theme", decide)
    return seen


def _save(store):
    return lambda tid, iv, tv: store.append(tid)


def test_new_theme_when_model_says_new(temp_db, fake_models):
    fake_models["answer"] = {"action": "new", "name": "Animals"}
    saved = []
    result = classify.classify("cat.jpg", "a cat", _save(saved))

    assert result["action"] == "create"
    theme = db.get_theme(result["theme_id"])
    assert theme["name"] == "Animals"
    assert theme["member_count"] == 1
    assert saved == [result["theme_id"]]


def test_join_updates_centers_and_count(temp_db, fake_models):
    tid = db.create_theme("Animals", [1.0, 0.0], [1.0, 0.0])
    fake_models["answer"] = {"action": "join", "theme_id": tid}

    result = classify.classify("dog.jpg", "a dog", _save([]))

    assert result == {"action": "attach", "theme_id": tid, "theme_name": "Animals"}
    theme = db.get_theme(tid)
    assert theme["member_count"] == 2
    assert theme["image_center"] == pytest.approx([0.5, 0.5])


def test_candidates_sorted_by_similarity_and_capped(temp_db, fake_models, monkeypatch):
    monkeypatch.setattr(classify, "TOP_K", 2)
    far = db.create_theme("Far", [0.0, 1.0], [0.0, 1.0])
    near = db.create_theme("Near", [1.0, 0.0], [1.0, 0.0])
    mid = db.create_theme("Mid", [0.7, 0.7], [0.7, 0.7])
    fake_models["answer"] = {"action": "join", "theme_id": near}

    classify.classify("cat.jpg", "cat", _save([]))

    assert [c["id"] for c in fake_models["candidates"]] == [near, mid]
    assert far not in [c["id"] for c in fake_models["candidates"]]


def test_unknown_theme_id_falls_back_to_new_theme(temp_db, fake_models):
    db.create_theme("Animals", [1.0, 0.0], [1.0, 0.0])
    fake_models["answer"] = {"action": "join", "theme_id": 999}

    result = classify.classify("cat.jpg", "cat", _save([]))

    assert result["action"] == "create"
    assert len(db.list_themes()) == 2


def test_new_theme_with_existing_name_joins_that_theme(temp_db, fake_models):
    tid = db.create_theme("Products", [0.0, 1.0], [0.0, 1.0])
    fake_models["answer"] = {"action": "new", "name": "products"}

    result = classify.classify("phone.jpg", "phone", _save([]))

    assert result["theme_id"] == tid
    assert len(db.list_themes()) == 1
    assert db.get_theme(tid)["member_count"] == 2
