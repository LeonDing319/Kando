"""
一次性重跑脚本：清空 SQLite themes + VikingDB collection，
然后遍历 Image/ 把所有图重新跑 embed + 自动分类。

用法：
    cd Backend && source venv/bin/activate && python3 reseed.py
"""

import shutil
import time
from pathlib import Path

from db import DB_PATH, init_db, list_themes, get_connection
from vector_store import (
    _collection_client,
    embed_image,
    upsert_material,
    invalidate_materials_cache,
)
from classify import classify_material
from llm import name_theme
from vikingdb.vector import DeleteDataRequest


IMAGES_DIR = Path("/Users/admin/Leon/AI/AI实践/VibeCoding/Kando/Image")
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}


def backup_db() -> None:
    if not DB_PATH.exists():
        print("[backup] no db to backup, skip")
        return
    ts = int(time.time())
    bak = DB_PATH.with_name(f"kando.db.bak.{ts}")
    shutil.copy(DB_PATH, bak)
    print(f"[backup] {DB_PATH.name} -> {bak.name}")


def clear_sqlite_themes() -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM themes")
        conn.execute("DELETE FROM sqlite_sequence WHERE name='themes'")
    print("[sqlite] themes table cleared")


def clear_vikingdb() -> None:
    resp = _collection_client.delete(DeleteDataRequest(delete_all=True))
    print(f"[vikingdb] delete_all sent, request_id={resp.request_id}")
    print("[vikingdb] waiting 3s for eventual consistency...")
    time.sleep(3)


def reseed() -> None:
    init_db()
    files = sorted(
        f for f in IMAGES_DIR.iterdir()
        if f.is_file() and f.suffix.lower() in IMAGE_EXTS
    )
    print(f"[reseed] found {len(files)} images")

    success, failed = 0, 0
    for i, f in enumerate(files, 1):
        try:
            vector = embed_image(str(f))
            result = classify_material(
                material_vector=vector,
                image_path=str(f),
                name_generator=name_theme,
            )
            upsert_material(
                url=f"local://{f.name}",
                material_type="image",
                theme_id=str(result["theme_id"]),
                title=f.stem,
                body="",
            )
            invalidate_materials_cache()
            sim = result.get("similarity")
            sim_str = f"{sim:.3f}" if isinstance(sim, float) else "new"
            print(
                f"  [{i:2d}/{len(files)}] {f.name:50s} "
                f"-> {result['action']:6s} '{result['theme_name']}' sim={sim_str}"
            )
            success += 1
        except Exception as e:
            print(f"  [{i:2d}/{len(files)}] {f.name} FAILED: {e}")
            failed += 1

    invalidate_materials_cache()
    print(f"\n[reseed] done. success={success}, failed={failed}")
    print("\n=== final themes ===")
    for t in list_themes():
        print(f"  [{t['id']:2d}] {t['name']:30s} count={t['member_count']}")


if __name__ == "__main__":
    backup_db()
    clear_sqlite_themes()
    clear_vikingdb()
    reseed()
