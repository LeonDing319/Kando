import os
import sqlite3
from pathlib import Path

from db import init_db, list_themes, DB_PATH
from vector_store import embed_image, upsert_material, image_to_base64_uri
from classify import classify_material
from llm import name_theme


IMAGES_DIR = "/Users/admin/Leon/AI/AI实践/VibeCoding/Kando/测试图片"
ORDER = ["车1.jpg", "车2.jpg", "车3.jpg", "车4.jpg", "鸭子.jpg", "CSM建筑.jpg"]


def reset_themes() -> None:
    init_db()
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("DELETE FROM themes")


def main() -> None:
    reset_themes()
    print(f"Cleared themes. Running {len(ORDER)} images...\n")

    for filename in ORDER:
        img_path = os.path.join(IMAGES_DIR, filename)
        name_hint = Path(filename).stem
        vec = embed_image(img_path)
        result = classify_material(
            material_vector=vec,
            material_text=name_hint,
            name_generator=name_theme,
        )
        upsert_material(
            url=f"local://{filename}",
            material_type="image",
            theme_id=str(result["theme_id"]),
            text_content=name_hint,
        )
        sim_str = f"{result['similarity']:.3f}"
        print(
            f"{filename:14s}  action={result['action']:6s}  "
            f"theme_id={result['theme_id']}  name={result['theme_name']!r:30s}  "
            f"sim={sim_str}"
        )

    print()
    print("=== Final themes ===")
    for t in list_themes():
        print(f"  id={t['id']:2d}  name={t['name']!r:30s}  members={t['member_count']}")


if __name__ == "__main__":
    main()
