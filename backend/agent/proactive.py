"""Proactive：不用用户点按钮，Agent 自己决定什么时候跑、跑哪个主题。

做法是加权打分。用户的每个动作给对应主题加分，分数随时间衰减（每 3 天减半）。
哪个主题的分数过了线，就在后台对它跑一轮 Agent Loop，结果放在 Agent 页等用户来看。
过线了也不一定跑，还要过四道闸（见 blocked）。这里全是规则和算术，不调大模型。
"""

import threading
import time
from typing import Callable

import db
from agent.execute import ExecuteError
from agent.expand import ExpandError, run_expand
from agent.profile import ProfileError
from llm import LLMError

# 每种动作给主题加多少分
WEIGHTS = {
    "upload": 3,        # 往这个主题上传一张图：最强信号
    "open_node": 2,     # 点开 Agent 带回的节点细看：上次带回的对路
    "enter": 1,         # 进入这个主题
    "dwell": 1,         # 看某张图超过 5 秒
    "delete_node": -4,  # 删掉 Agent 带回的节点：明确的拒绝
}
THRESHOLD = 5                 # 过线值
DAY = 24 * 3600
HALF_LIFE = 3 * DAY           # 热度每 3 天衰减一半
COOLDOWN = 3 * DAY            # 删掉带回的节点后，这个主题冷却 3 天
MIN_ITEMS = 3                 # 主题里用户自己的素材少于 3 张不跑
DAILY_RUNS = 3                # 一天最多跑 3 轮

# 跑出节点后怎么存，由 main.py 填进来（存素材的函数在那边）
save_node: Callable[[int, dict], dict] = lambda theme_id, result: {}

_lock = threading.Lock()
_running: int | None = None   # 正在跑的主题
_waiting: list[int] = []      # 排队等着跑的主题


def heat(theme_id: int, events: list[dict], now: float) -> float:
    """这个主题现在的热度。只算上一次主动运行之后的动作，越早的动作算得越少。"""
    mine = [e for e in events if e["theme_id"] == str(theme_id)]
    # 用记录的先后顺序（编号）来分前后，不用时间：时间只精确到秒，同一秒内的会分不清
    last_run = max((e["id"] for e in mine if e["kind"] == "run"), default=0)
    score = 0.0
    for e in mine:
        if e["kind"] in WEIGHTS and e["id"] > last_run:
            score += WEIGHTS[e["kind"]] * 0.5 ** ((now - e["created_at"]) / HALF_LIFE)
    return score


def unseen_nodes(theme_id: int, events: list[dict], materials: list[dict]) -> list[int]:
    """这个主题里 Agent 主动带回、用户还没点开看过的节点。"""
    alive = {m["id"] for m in materials}
    opened = {e["material_id"] for e in events if e["kind"] == "open_node"}
    return [e["material_id"] for e in events
            if e["kind"] == "proactive_node" and e["theme_id"] == str(theme_id)
            and e["material_id"] in alive and e["material_id"] not in opened]


def blocked(theme_id: int, events: list[dict], materials: list[dict], now: float) -> str | None:
    """四道闸里前三道（第四道是排队，在 enqueue 里）外加删除后的冷却。能跑返回 None，不能跑返回原因。"""
    if unseen_nodes(theme_id, events, materials):
        return "上次带回的节点还没看"
    own = [m for m in materials if m["type"] == "image" and m["theme_id"] == str(theme_id)]
    if len(own) < MIN_ITEMS:
        return "素材太少"
    if sum(1 for e in events if e["kind"] == "run" and now - e["created_at"] < DAY) >= DAILY_RUNS:
        return "今天已经跑满"
    if any(e["kind"] == "delete_node" and e["theme_id"] == str(theme_id)
           and now - e["created_at"] < COOLDOWN for e in events):
        return "刚删过带回的节点，冷却中"
    return None


def decide(theme_id: int, now: float | None = None) -> str:
    """这个主题现在该不该跑。返回 "run"，或者不跑的原因。"""
    now = now or time.time()
    events = db.list_events()
    if heat(theme_id, events, now) < THRESHOLD:
        return "热度没过线"
    return blocked(theme_id, events, db.list_all_materials(), now) or "run"


def record(theme_id: int, kind: str, material_id: int | None = None) -> None:
    """记一个用户动作，然后看这个主题是不是该跑了。"""
    db.add_event(theme_id, kind, material_id)
    if decide(theme_id) == "run":
        enqueue(theme_id)


def enqueue(theme_id: int) -> None:
    """第四道闸：一次只跑一轮，其他的排队。"""
    global _running
    with _lock:
        if theme_id == _running or theme_id in _waiting:
            return
        _waiting.append(theme_id)
        if _running is not None:
            return
        _running = -1  # 先占住位置，后台线程马上会换成真正的主题
    threading.Thread(target=_work, daemon=True).start()


def _work() -> None:
    """后台线程：把排队的主题一个个跑完。"""
    global _running
    while True:
        with _lock:
            if not _waiting:
                _running = None
                return
            theme_id = _waiting.pop(0)
            _running = theme_id
        if decide(theme_id) != "run":  # 排队期间情况可能变了（比如今天已经跑满），再看一次
            continue
        db.add_event(theme_id, "run")  # 记一次运行：热度从这里重新算，也计入每天上限
        try:
            node = save_node(theme_id, run_expand(theme_id))
            db.add_event(theme_id, "proactive_node", int(node["id"]))
            print(f"[Proactive] 主题 {theme_id} 带回：{node['title']}")
        except (ExpandError, ExecuteError, ProfileError, LLMError) as err:
            print(f"[Proactive] 主题 {theme_id} 这一轮没成：{err}")


def status() -> dict:
    """给前端看的状态：哪个主题正在跑，每个主题有哪些没看过的新节点，每个主题现在多少分。"""
    events, materials, now = db.list_events(), db.list_all_materials(), time.time()
    themes = [t["id"] for t in db.list_themes()]
    with _lock:
        running = _running if _running and _running > 0 else None
    return {
        "running": running,
        "unseen": {str(t): ids for t in themes if (ids := unseen_nodes(t, events, materials))},
        "heat": {str(t): round(heat(t, events, now), 2) for t in themes},
    }
