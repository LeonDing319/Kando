import csv

import pytest

import db


@pytest.fixture
def temp_db(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "test.db")
    db.init_db()
    return tmp_path

def _write_csv(path, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["image", "title", "body"])
        w.writeheader()
        w.writerows(rows)

def test_seed_imports_every_row_as_image_material(temp_db):
    csv_path = temp_db / "materials.csv"
    _write_csv(csv_path, [
        {"image": "car_1.jpg", "title": "Silver Arrow", "body": "black room"},
        {"image": "animal_1.jpg", "title": "Duck Hour", "body": "three ducks"},
    ])

    db.seed_materials_from_csv(csv_path)
    rows = db.list_all_materials()

    assert len(rows) == 2
    car = next(r for r in rows if r["url"] == "local://car_1.jpg")
    assert car["type"] == "image"
    assert car["title"] == "Silver Arrow"
    assert car["body"] == "black room"
    assert car["theme_id"] == ""

def test_seed_does_nothing_when_materials_already_exist(temp_db):
    csv_path = temp_db / "materials.csv"
    _write_csv(csv_path, [{"image": "car_1.jpg", "title": "a", "body": "b"}])

    db.seed_materials_from_csv(csv_path)
    db.seed_materials_from_csv(csv_path)

    assert len(db.list_all_materials()) == 1

def test_update_and_delete_material(temp_db):
    db.insert_material(
        url="local://x.jpg", material_type="image", theme_id="", title="old", body=""
    )
    mid = db.list_all_materials()[0]["id"]

    db.update_material_text(mid, "new title", "new body")
    row = db.list_all_materials()[0]
    assert (row["title"], row["body"]) == ("new title", "new body")

    db.delete_material(mid)
    assert db.list_all_materials() == []

def test_real_materials_csv_matches_image_folder():
    rows = list(csv.DictReader(open(db.MATERIALS_CSV, encoding="utf-8")))
    images_on_disk = {p.name for p in db.IMAGES_DIR.iterdir() if not p.name.startswith(".")}
    assert {r["image"] for r in rows} == images_on_disk
    for r in rows:
        assert r["title"] and r["body"] and r["category"]


def test_image_file_maps_sample_and_upload_addresses():
    assert db.image_file("local://a.png") == db.IMAGES_DIR / "a.png"
    assert db.image_file("upload://b.jpg") == db.UPLOADS_DIR / "b.jpg"
    assert db.image_file("https://example.com/c.png") is None
