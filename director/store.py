"""Disk storage for the director board: boards, the takes each shot produced, templates.

Layout under <root> (ComfyUI output/amiaomiao-h3-director by default):
  boards/<board_id>/board.json   script, hierarchy, card lineage and durable branch jobs
  boards/<board_id>/summary.json rebuildable shelf summary
  templates/<id>.json            workflow API graph and its display name
  jobs.json                      runner queue and history
Clip Bin projects are never touched here, so deleting a project keeps the script.
"""
from __future__ import annotations

import copy
import json
import logging
import os
import re
import tempfile
import threading
import time
import uuid
from typing import Any, Dict, List, Optional

from .compose import model_slot, valid_model_name, ComposeError, find_slots, template_refs, template_turbo, turbo_settings

DIR_NAME = "amiaomiao-h3-director"
BOARD_VERSION = 2
MAX_SHOTS = 500
MAX_TEXT = 20000
SHOT_ID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
BOARD_ID = re.compile(r"^[a-f0-9]{12}$")
_lock = threading.RLock()


class StoreError(ValueError):
    pass


class Conflict(StoreError):
    """The board changed on disk since the caller loaded it."""


def default_root() -> str:
    try:
        import folder_paths
        base = folder_paths.get_output_directory()
    except ImportError:
        base = "output"
    return os.path.join(base, DIR_NAME)


def write_json(path: str, data: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".json_", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(data, stream, indent=2, ensure_ascii=False)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def read_json(path: str, fallback: Any) -> Any:
    try:
        with open(path, "r", encoding="utf-8") as stream:
            return json.load(stream)
    except FileNotFoundError:
        return fallback
    except (OSError, ValueError) as exc:
        raise StoreError(f"读取 {os.path.basename(path)} 失败：{exc}")


def _text(value: Any, limit: int = 200) -> str:
    value = "" if value is None else str(value)
    if len(value) > limit:
        raise StoreError(f"文字太长（上限 {limit} 字）。")
    return value


def _number(value: Any, name: str, low: float, high: float) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise StoreError(f"{name} 必须是数字。")
    if not low <= number <= high:
        raise StoreError(f"{name} 超出范围 {low}-{high}。")
    return number


def _settings(raw: Any, where: str, *, performance=(), allow_cleanup=False) -> Dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    out: Dict[str, Any] = {}
    if allow_cleanup and "cleanup" in raw:
        if raw["cleanup"] not in ("each", "idle", "keep"):
            raise StoreError("无效的生成后显存清理策略")
        if raw["cleanup"] != "each":
            out["cleanup"] = raw["cleanup"]
    for key in performance:
        if key in raw:
            if type(raw[key]) is not bool:
                raise StoreError("二采性能设置必须是开关值")
            out[key] = raw[key]
    if raw.get("base_model") is not None:
        if not valid_model_name(raw["base_model"]):
            raise StoreError("基础模型必须是模型列表中的相对名称。")
        out["base_model"] = raw["base_model"]
    for key, low, high in (("seconds", 0.2, 150), ("megapixels", 0.1, 8), ("upscale", 1, 4)):
        value = _number(raw.get(key), f"{where}{key}", low, high)
        if value is not None:
            out[key] = value
    for key in ("ratio", "orientation"):
        if raw.get(key):
            out[key] = _text(raw[key], 20)
    for key in ("custom_width", "custom_height"):
        if key in raw:
            out[key] = _integer(raw[key], key, 64, 8192)
    if "context_length" in raw:
        length = str(raw["context_length"])
        if length not in ("5", "22", "39", "56"):
            raise StoreError("重叠帧数应为 5、22、39 或 56。")
        out["context_length"] = length
    if "audio_context_length" in raw:
        out["audio_context_length"] = _integer(raw["audio_context_length"], "声音参考帧数", 0, 240)
    if "enable_audio_context" in raw:
        if type(raw["enable_audio_context"]) is not bool:
            raise StoreError("声音接续开关需要布尔值。")
        out["enable_audio_context"] = raw["enable_audio_context"]
    if raw.get("passes"):
        if raw["passes"] not in ("单采", "双采"):
            raise StoreError(f"{where}采样方式只能是 单采 或 双采。")
        out["passes"] = raw["passes"]
    if "follow_reference" in raw:
        out["follow_reference"] = bool(raw["follow_reference"])
    if type(raw.get("skip_draft_decode")) is bool:
        out["skip_draft_decode"] = raw["skip_draft_decode"]
    return out


def _integer(value, name, low, high):
    if type(value) is not int or not low <= value <= high:
        raise StoreError(f"{name} 需要 {low} 到 {high} 的整数。")
    return value


def _loras(value):
    value = {} if value is None else value
    if not isinstance(value, dict):
        raise StoreError("LoRA 设置格式错误。")
    out = {}
    for phase in ("first", "second"):
        rows = value.get(phase, [])
        if not isinstance(rows, list):
            raise StoreError("LoRA 列表格式错误。")
        clean = []
        for row in rows:
            item = turbo_settings(row)
            # A switched-off row stays in the list so the user can turn it back on.
            if isinstance(row, dict) and row.get("on") is False:
                item["on"] = False
            clean.append(item)
        out[phase] = clean
    return out


def _groups(rows, parent_ids=None):
    if not isinstance(rows, list):
        raise StoreError("幕或场列表格式错误。")
    groups = {}
    for row in rows:
        gid = row.get("id") if isinstance(row, dict) else None
        if not isinstance(gid, str) or not SHOT_ID.fullmatch(gid) or gid in groups:
            raise StoreError("幕或场的 id 无效或重复。")
        group = {"id": gid, "title": _text(row.get("title"), 80)}
        if parent_ids is not None:
            if row.get("act") not in parent_ids:
                raise StoreError("场所属的幕不存在。")
            group["act"] = row["act"]
        groups[gid] = group
    return groups


def _global_rules(raw):
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise StoreError("剧集覆盖设置格式错误")
    rules = {}
    if "steps" in raw:
        steps = raw["steps"]
        if not isinstance(steps, dict) or set(steps) != {"first", "second"}:
            raise StoreError("请同时设置草稿和精修步数")
        rules["steps"] = {"first": _integer(steps["first"], "草稿步数", 1, 200),
                          "second": _integer(steps["second"], "精修步数", 1, 200)}
    if "ref_size" in raw:
        ref = raw["ref_size"]
        if not isinstance(ref, dict) or not ref or set(ref) - {"megapixels", "upscale", "resampling"}:
            raise StoreError("全剧参考图设置格式错误")
        out = {}
        if "megapixels" in ref:
            if isinstance(ref["megapixels"], bool):
                raise StoreError("全剧参考图像素量无效")
            out["megapixels"] = round(_number(ref["megapixels"], "全剧参考图像素量", 0.02, 8), 4)
        if "upscale" in ref:
            if not isinstance(ref["upscale"], bool):
                raise StoreError("全剧参考图放大设置无效")
            out["upscale"] = ref["upscale"]
        if "resampling" in ref:
            if ref["resampling"] not in ("Lanczos", "Bicubic", "Bilinear", "Nearest"):
                raise StoreError("全剧参考图重采样方式无效")
            out["resampling"] = ref["resampling"]
        rules["ref_size"] = out
    if "picture" in raw:
        p = _settings(raw["picture"], "全剧画面")
        if (p.get("orientation") not in ("横","竖") or p.get("ratio") not in
                ("1:1","5:4","4:3","3:2","16:9","1.85:1","2:1","21:9","2.39:1","自定义")):
            raise StoreError("请检查全剧画幅和方向")
        keys = ["ratio", "orientation", "megapixels", "upscale"]
        if p["ratio"] == "自定义":
            keys.extend(["custom_width", "custom_height"])
        if not all(k in p for k in keys):
            raise StoreError("全剧画面设置不完整")
        rules["picture"] = {k:p[k] for k in keys}
    if "duration" in raw:
        d = raw["duration"]
        if not isinstance(d, dict) or d.get("kind") not in ("fixed","video","audio"):
            raise StoreError("全剧时长来源无效")
        seconds = _number(d.get("seconds"), "全剧时长", 0.2, 150)
        slot = d.get("slot", 1)
        if seconds is None or type(slot) is not int or not 1 <= slot <= 3:
            raise StoreError("请检查跟随位置和备用秒数")
        rules["duration"] = dict(kind=d["kind"], seconds=seconds, slot=slot)
    return {"global_rules":rules} if rules else {}


def normalize_board(raw: Any) -> Dict[str, Any]:
    """Validate a board coming from the browser; returns a clean copy."""
    if not isinstance(raw, dict):
        raise StoreError("剧集格式错误。")
    shots_in = raw.get("shots") or []
    if not isinstance(shots_in, list) or len(shots_in) > MAX_SHOTS:
        raise StoreError(f"段落列表格式错误或超过 {MAX_SHOTS} 段。")
    acts = _groups(raw.get("acts", [{"id": "act1", "title": "第一幕"}]))
    scenes = _groups(raw.get("scenes", []), acts)
    legacy_scenes = {}
    shots, ids = [], set()
    for index, row in enumerate(shots_in):
        if not isinstance(row, dict):
            raise StoreError(f"第 {index + 1} 段格式错误。")
        sid = str(row.get("id") or "")
        if not SHOT_ID.match(sid) or sid in ids:
            raise StoreError(f"第 {index + 1} 段的 id 无效或重复。")
        ids.add(sid)
        shot = {"id": sid, "title": _text(row.get("title"), 80), "scene": _text(row.get("scene"), 80),
                "prompt": _text(row.get("prompt"), MAX_TEXT), "note": _text(row.get("note"), 2000),
                "after": str(row.get("after") or "") or None, "take": str(row.get("take") or "") or None,
                **_settings(row, f"第 {index + 1} 段的", performance=("keep_video_refs",))}
        if "duration_override" in row:
            value = row["duration_override"]
            if type(value) not in (int, float) or not 0.2 <= value <= 150:
                raise StoreError(f"第 {index + 1} 段的单独时长无效。")
            shot["duration_override"] = value
        if row.get("lang"):
            shot["lang"] = _text(row["lang"], 20)
        if "scenes" not in raw or shot["scene"] not in scenes:
            if "scenes" in raw or not acts:
                raise StoreError("段所属的场不存在。")
            title = shot["scene"] or "第一场"
            gid = legacy_scenes.setdefault(title, f"scene{len(legacy_scenes) + 1}")
            scenes[gid] = {"id": gid, "act": next(iter(acts)), "title": title}
            shot["scene"] = gid
        shot["loras"] = _loras(row.get("loras"))
        steps = row.get("steps") or {}
        if not isinstance(steps, dict):
            raise StoreError("步数格式错误。")
        shot["steps"] = {k: _integer(v, k, 1, 200) for k, v in steps.items() if k in ("first", "second")}
        if row.get("references") is not None:
            from ..refs.core import parse_document
            shot["references"] = parse_document(row["references"])
            shot["references"].pop("ui", None)
        refs = row.get("refs")
        if refs is not None:
            if not isinstance(refs, list) or len(refs) > 64:
                raise StoreError(f"第 {index + 1} 段的参考素材列表格式错误。")
            shot["refs"] = [_text(r, 64) for r in refs]
        seed = row.get("seed")
        if seed not in (None, ""):
            shot["seed"] = int(_number(seed, f"第 {index + 1} 段的种子", -1, 2 ** 53))
        # Reference image group size (director-cast-workspace.md): absent = inherit the workflow's ReferenceHub.
        if row.get("ref_megapixels") not in (None, ""):
            shot["ref_megapixels"] = round(_number(row["ref_megapixels"], f"第 {index + 1} 段的参考图像素量", 0.02, 8), 4)
        if isinstance(row.get("ref_upscale"), bool):
            shot["ref_upscale"] = row["ref_upscale"]
        if row.get("ref_resampling") is not None:
            if row["ref_resampling"] not in ("Lanczos", "Bicubic", "Bilinear", "Nearest"):
                raise StoreError("参考图重采样方式无效。")
            shot["ref_resampling"] = row["ref_resampling"]
        # 候场画布 card positions (director-cast-stage.md §5): display-only, never affects generation.
        layout = row.get("cast_layout")
        if isinstance(layout, dict) and layout:
            clean = {}
            for key, xy in list(layout.items())[:64]:
                if isinstance(key, str) and len(key) <= 400 and isinstance(xy, list) and len(xy) == 2 \
                        and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in xy):
                    clean[key] = [round(max(0, min(4000, float(xy[0])))), round(max(0, min(4000, float(xy[1]))))]
            if clean:
                shot["cast_layout"] = clean
        if row.get("tag"):
            shot["tag"] = _text(row["tag"], 40)
        shots.append(shot)
    for shot in shots:
        if shot["after"] and shot["after"] not in ids:
            raise StoreError("有一段接在已经不存在的段落后面。")
    parents = {shot["id"]: shot["after"] for shot in shots}
    checked = set()
    for sid in parents:
        path = set()
        while sid and sid not in checked:
            if sid in path:
                raise StoreError("段落之间的接续关系绕成了圈。")
            path.add(sid)
            sid = parents[sid]
        checked.update(path)
    turbo = raw.get("turbo")
    bench = {}
    if "cast_bench" in raw:
        from ..refs.core import parse_document
        data = raw["cast_bench"]
        if not isinstance(data, dict):
            raise StoreError("剧集候场格式错误。")
        parked = {}
        for key in ("images", "audios", "videos"):
            rows = data.get(key, [])
            if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
                raise StoreError("剧集候场列表格式错误。")
            parked[key] = [dict(row, skip=True) for row in rows]
        clean = parse_document(parked, row_limit=MAX_SHOTS * 64)
        for key, rows in parked.items():
            for row, source in zip(clean[key], rows):
                row["pinned"] = source.get("pinned") is True
        clean.pop("ui", None)
        bench["cast_bench"] = clean
    return {"version": BOARD_VERSION, "title": _text(raw.get("title"), 80) or "未命名剧集",
            **bench, **_global_rules(raw.get("global_rules")),
            **({"creation_mode":"motion"} if raw.get("creation_mode")=="motion" else {}),
            "turbo": turbo_settings(turbo) if turbo is not None else None,
            "project": _text(raw.get("project"), 80).strip(), "template": _text(raw.get("template"), 80),
            "ref_project": _text(raw.get("ref_project"), 80).strip(),
            "script": _text(raw.get("script"), MAX_TEXT * 5), "defaults": _settings(raw.get("defaults"), "默认 ", performance=("keep_video_refs","release_text_encoder"), allow_cleanup=True),
            "loras": _loras(raw.get("loras")), "cover": _text(raw.get("cover"), 2000),
            "last_shot": raw.get("last_shot") if raw.get("last_shot") in ids else None,
            "acts": list(acts.values()), "scenes": list(scenes.values()), "shots": shots}


def template_name(name: Any) -> str:
    safe = str(name or "").strip()
    if not safe or len(safe) > 60 or not all(c.isalnum() or c in "_- .·" for c in safe) or safe.endswith("."):
        raise StoreError("工作流 API 名称最长 60 字，可使用文字、数字、空格、点号、- 和 _。")
    return safe


def _number_takes(board):
    # Server-owned high water marks survive even the deletion of a shot's last card.
    raw = board.get("take_counters")
    counters = (
        {sid: n for sid, n in raw.items() if isinstance(sid, str) and type(n) is int and n > 0}
        if isinstance(raw, dict) else {}
    )
    board["take_counters"] = counters
    pending = []
    seen = set()
    for card in board["cards"].values():
        sid, number = card.get("shot"), card.get("take_no")
        if not isinstance(sid, str) or not sid:
            continue
        if type(number) is int and number > 0 and (sid, number) not in seen:
            seen.add((sid, number))
            counters[sid] = max(counters.get(sid, 0), number)
        else:
            pending.append(card)
    # Stable ties preserve legacy takes.json and clip import order.
    def _created_at(card):
        ts = card.get("created_at")
        return float(ts) if isinstance(ts, (int, float)) and not isinstance(ts, bool) else 0.0
    for card in sorted(pending, key=_created_at):
        sid = card["shot"]
        counters[sid] = card["take_no"] = counters.get(sid, 0) + 1


def board_takes(board):
    takes = {}
    for cid, card in board["cards"].items():
        takes.setdefault(card["shot"], []).append(cid)
    return takes


def invalidate_covers(board):
    shots = {s["id"]: s for s in board["shots"]}
    checked = set()
    def check(s):
        if s["id"] in checked:
            return
        parent = shots.get(s["after"])
        if parent:
            check(parent)
        card = board["cards"].get(s["take"])
        if card and ((parent and not parent["take"]) or card["parent"] != (parent["take"] if parent else None)):
            s["take"] = None
        checked.add(s["id"])
    for shot in shots.values():
        check(shot)


def _line_state(board):
    return {s["id"]: (s["after"], s["take"], s.get("line_revision", 0)) for s in board["shots"]}


def _mark_line_edits(board, before):
    """Track manual choices through linked descendants, including currently empty shots."""
    children, changed = {}, []
    for shot in board["shots"]:
        sid = shot["id"]
        children.setdefault(shot["after"], []).append(shot)
        previous = before.get(sid)
        if not previous or previous[:2] != (shot["after"], shot["take"]):
            changed.append(shot)
        elif previous[2]:
            shot["line_revision"] = previous[2]
        else:
            shot.pop("line_revision", None)
    stamp = board["revision"] + 1
    seen = set()
    while changed:
        shot = changed.pop()
        if shot["id"] in seen:
            continue
        seen.add(shot["id"])
        shot["line_revision"] = stamp
        changed.extend(children.get(shot["id"], ()))


def change_line(board, cid, mode):
    cards = board["cards"]
    shots = {s["id"]: s for s in board["shots"]}
    before = {sid: s["take"] for sid, s in shots.items()}
    path = set()
    restore = mode in ("restore", "overview")
    while cid:
        card = cards.get(cid)
        if not card or card["shot"] not in shots or card["shot"] in path:
            raise StoreError("卡片来源不完整，无法切换。")
        shot = shots[card["shot"]]
        path.add(card["shot"])
        parent = cards.get(card["parent"])
        if card["parent"] and not parent:
            raise StoreError("来源卡已不存在。")
        if restore:
            shot["after"] = parent["shot"] if parent else None
        elif (parent and (shot["after"] != parent["shot"] or shots[parent["shot"]]["take"] != card["parent"])) or (
                not parent and shot["after"]):
            raise StoreError("这张卡属于旧分支，请使用「切回这条线」。")
        shot["take"] = cid
        cid = card["parent"] if restore else None
    invalidate_covers(board)
    # Both entry points restore ancestors only. A unique descendant is still history.
    return [(s, before[s["id"]]) for s in board["shots"] if before[s["id"]] and not s["take"]]


class Store:
    def __init__(self, root: Optional[str] = None, legacy_clips=None, cover_url=None):
        self.root = root or default_root()
        self.legacy_clips = legacy_clips
        # cover_url(project, clip_id) -> /view URL of that card's first frame, or "".
        self.cover_url = cover_url
        self._shelf = {}

    # ---- boards -------------------------------------------------------
    def _board_dir(self, board_id: str) -> str:
        if not isinstance(board_id, str) or not BOARD_ID.fullmatch(board_id):
            raise StoreError("剧集 id 无效。")
        return os.path.join(self.root, "boards", board_id)

    def list_boards(self) -> List[Dict[str, Any]]:
        base = os.path.join(self.root, "boards")
        out = []
        if os.path.isdir(base):
            for name in os.listdir(base):
                path = os.path.join(base, name, "board.json")
                if BOARD_ID.match(name) and os.path.isfile(path):
                    with _lock:
                        stamp = os.stat(path).st_mtime_ns
                        cached = self._shelf.get(name)
                        if not cached or cached[0] != stamp:
                            try:
                                index = read_json(os.path.join(base, name, "summary.json"), {})
                            except StoreError:
                                index = {}
                            if index.get("stamp") == stamp and isinstance(index.get("summary"), dict):
                                self._shelf[name] = (stamp, index["summary"])
                            else:
                                try:
                                    self._cache_summary(self.load_board(name), path)
                                except (ValueError, OSError) as exc:
                                    out.append({"id": name, "title": name, "updated_at": 0,
                                                "template": None, "error": str(exc)})
                                    continue
                        out.append(dict(self._shelf[name][1]))
        return sorted(out, key=lambda b: -b["updated_at"])

    def load_board(self, board_id: str) -> Dict[str, Any]:
        path = os.path.join(self._board_dir(board_id), "board.json")
        with _lock:
            board = read_json(path, None)
            if board is None:
                raise StoreError("剧集不存在，可能已被删除。")
            if board.get("version", 1) == 1:
                upgraded = dict(board, **normalize_board(board), cards={})
                self._migrate_workflow_settings(upgraded)
                folder = os.path.dirname(path)
                takes = read_json(os.path.join(folder, "takes.json"), {})
                settings = read_json(os.path.join(folder, "card_settings.json"), {})
                clips = self.legacy_clips(board["project"]) if takes and self.legacy_clips else {}
                for shot in upgraded["shots"]:
                    if shot["take"] and shot["take"] not in takes.get(shot["id"], []):
                        takes.setdefault(shot["id"], []).append(shot["take"])
                for sid, ids in takes.items():
                    for cid in ids:
                        meta = clips.get(cid, {})
                        record = settings.get(cid, {})
                        stage = meta.get("clip_stage")
                        upgraded["cards"][cid] = {"shot": sid, "parent": meta.get("parent_clip_id"),
                            "seed": meta.get("seed"), "stage": ("final" if stage in ("dual", "single") or
                            "second" in record else "draft" if stage == "draft" or "first" in record else None),
                            "settings": record}
                for shot in upgraded["shots"]:
                    ids = takes.get(shot["id"], [])
                    alive = [cid for cid in ids if cid in clips] if self.legacy_clips else ids
                    shot["take"] = shot["take"] if shot["take"] in alive else next(reversed(alive), None)
                    shot["explicit_cover"] = True
                board = self._write(upgraded)
            elif board.get("version") != BOARD_VERSION:
                raise StoreError("不支持这个剧集的数据版本。")
            _number_takes(board)  # Read-only migration until the next normal write.
            return board

    def _migrate_workflow_settings(self, board):
        if not board["template"]:
            return
        try:
            path = self._template_path(board["template"])
        except StoreError:
            return
        saved = read_json(path, None)
        if not saved:
            return
        graph = saved["prompt"]
        try:
            slots = find_slots(graph)
            doc = template_refs(graph)
        except ComposeError:
            # Keep legacy shot settings accessible even if the preset needs replacing.
            return
        for phase in ("first", "second"):
            loader = slots[phase + "_loras"]
            if loader:
                inputs = graph[loader]["inputs"]
                board["loras"][phase] = [turbo_settings(v) for k, v in inputs.items()
                    if k.startswith("lora_") and k[5:].isdigit() and isinstance(v, dict) and v.get("on") and v.get("lora")]
        for shot in board["shots"]:
            rows = {k: [r for r in doc[k] if not r.get("skip")] for k in ("images", "audios", "videos")}
            if shot.get("refs") is not None:
                order = {rid: i for i, rid in enumerate(shot["refs"])}
                rows = {k: sorted((dict(r, skip=False) for r in doc[k] if r.get("id") in order),
                                  key=lambda r: order[r["id"]]) for k in rows}
                if set(order) != {r["id"] for group in rows.values() for r in group}:
                    continue
            shot["references"] = rows

    def _cache_summary(self, board, path):
        cards = board.get("cards", {})
        stages = [cards.get(s["take"], {}).get("stage") for s in board["shots"]]
        summary = {k: board[k] for k in ("id", "title", "project", "updated_at", "cover", "template")}
        summary.update(shots=len(stages), drafts=stages.count("draft"), finals=stages.count("final"),
                       pending_jobs=bool(board.get("pending_jobs")))
        first = next((s["take"] for s in board["shots"] if s["take"]), None)
        summary["cover_auto"] = self.cover_url(board["project"], first) if first and self.cover_url else ""
        summary["created_at"] = board.get("created_at") or board["updated_at"]
        summary["shot_titles"] = [s["title"] for s in board["shots"] if s["title"]][:200]
        stamp = os.stat(path).st_mtime_ns
        self._shelf[board["id"]] = (stamp, summary)
        try:
            write_json(os.path.join(os.path.dirname(path), "summary.json"), {"stamp": stamp, "summary": summary})
        except OSError:
            logging.getLogger(__name__).warning("Could not cache shelf summary for %s", board["id"])

    def _write(self, board, bump=False):
        _number_takes(board)
        if bump:
            board.update(revision=board["revision"] + 1, updated_at=time.time())
        path = os.path.join(self._board_dir(board["id"]), "board.json")
        write_json(path, board)
        self._cache_summary(board, path)
        return board

    def _edited(self, board):
        # edit_revision only moves for changes a person makes (saves, line changes,
        # card deletion). The runner adding a card moves revision but not this, so an
        # open page can keep autosaving while generations finish in the background.
        board["edit_revision"] = int(board.get("edit_revision") or board["revision"]) + 1

    def create_board(self, raw: Dict[str, Any]) -> Dict[str, Any]:
        selection = raw.get("clip_import")
        imported = {}
        if selection is not None:
            from .transfer import prepare
            from ..clipstream.clipbin.clip_bin_manager import _project_lock
            if not isinstance(selection, dict) or not isinstance(raw.get("project"), str) or not raw.get("scenes"):
                raise StoreError("导入参数无效。")
            with _project_lock(raw["project"]):
                raw, imported = prepare(self.root, raw, selection)
        board = normalize_board(raw)
        with _lock:
            now = time.time()
            board.update(id=uuid.uuid4().hex[:12], revision=1, edit_revision=1, updated_at=now, created_at=now)
            board["cards"] = imported
            for shot in board["shots"]:
                shot.update(take=shot["take"] if imported else None, explicit_cover=True)
            self._write(board)
        return board

    def save_board(self, board_id: str, raw: Dict[str, Any], revision: Any) -> Dict[str, Any]:
        """revision is the edit_revision the page last saw; generations finishing in between do not conflict."""
        board = normalize_board(raw)
        base_takes = raw.get("base_takes")
        base_takes = base_takes if isinstance(base_takes, dict) else {}
        with _lock:
            current = self.load_board(board_id)
            if revision != current.get("edit_revision", current["revision"]):
                raise Conflict("剧集已在别的窗口里修改过，请刷新后再改。")
            if "cast_bench" not in board and "cast_bench" in current:
                board["cast_bench"] = current["cast_bench"]
            previous = {s["id"]: s for s in current["shots"]}
            cards = current["cards"]
            for shot in board["shots"]:
                old = previous.get(shot["id"], {})
                want = shot["take"]
                # A text edit must not save over a cover that changed while rendering.
                if shot["id"] in base_takes and want == base_takes[shot["id"]]:
                    want = old.get("take")
                # The page may restore an earlier cover (undo); it must be a card of this segment.
                # Lineage is re-checked below, so a cover that no longer fits its line is cleared.
                if want != old.get("take") and want and cards.get(want, {}).get("shot") != shot["id"]:
                    want = old.get("take")
                shot.update(take=want, explicit_cover=True)
            board.update(cards=cards, take_counters=dict(current["take_counters"]), id=board_id, revision=current["revision"],
                         edit_revision=current.get("edit_revision", current["revision"]),
                         created_at=current.get("created_at") or current["updated_at"])
            if current.get("pending_jobs"):
                board["pending_jobs"] = current["pending_jobs"]
            invalidate_covers(board)
            _mark_line_edits(board, _line_state(current))
            self._edited(board)
            self._write(board, bump=True)
        return board

    def delete_board(self, board_id: str, confirm: Any) -> None:
        import shutil
        with _lock:
            board = self.load_board(board_id)
            if str(confirm or "") != board.get("title"):
                raise StoreError("请输入剧集名确认删除。")
            shutil.rmtree(self._board_dir(board_id))
            self._shelf.pop(board_id, None)

    def remove_card(self, board_id, clip_id, revision):
        """Forget one card; the caller deletes its Clip Bin files first."""
        with _lock:
            board = self.load_board(board_id)
            if revision != board.get("edit_revision", board["revision"]):
                raise Conflict("剧集已在别的窗口里修改过，请刷新后再改。")
            before = _line_state(board)
            card = board["cards"].pop(clip_id, None)
            if card is None:
                raise StoreError("这张卡已经不在剧集里了。")
            # Children keep their own record; they become roots on the board.
            for other in board["cards"].values():
                if other.get("parent") == clip_id:
                    other["parent"] = None
            for shot in board["shots"]:
                if shot["take"] == clip_id:
                    shot["take"] = None
            invalidate_covers(board)
            _mark_line_edits(board, before)
            self._edited(board)
            return self._write(board, bump=True)

    # ---- takes ----------------------------------------------------------
    def takes(self, board_id: str) -> Dict[str, List[str]]:
        return board_takes(self.load_board(board_id))

    def card_settings(self, board_id: str):
        return {cid: c["settings"] for cid, c in self.load_board(board_id)["cards"].items()}

    def add_take(self, board_id: str, shot_id: str, clip_id: str, summary=None, *, replace_take=None,
                 job_id=None, line_revision=None) -> None:
        with _lock:
            board = self.load_board(board_id)
            cards = board["cards"]
            shot = next((s for s in board["shots"] if s["id"] == shot_id), None)
            if job_id:
                if not shot or (summary and board["project"] != summary.get("project", board["project"])):
                    raise StoreError("原段落或片段项目已改变，无法登记。")
                existing = cards.get(clip_id)
                if existing and existing["shot"] != shot_id:
                    raise StoreError("该版本已属于另一段，请核对。")
                if existing and job_id in existing.get("registered_jobs", []):
                    return
            card = cards.setdefault(clip_id, {"shot": shot_id, "parent": (summary or {}).get("after"),
                "seed": (summary or {}).get("seed"), "stage": None, "settings": {}, "created_at": time.time()})
            if summary and summary.get("refined_from"):
                source = cards.get(summary["refined_from"])
                if not source or source["shot"] != shot_id or source is card:
                    raise StoreError("来源草稿已变化，无法登记。")
                card.update(parent=source.get("parent"), seed=source.get("seed"),
                            draft_origin=source.get("draft_origin") or summary["refined_from"],
                            refined_from=summary["refined_from"])
                if "first" in source.get("settings", {}):
                    card["settings"]["first"] = copy.deepcopy(source["settings"]["first"])
                if source.get("draft_video_skipped"):
                    card["draft_video_skipped"] = True
            if summary:
                action = summary["action"]
                if action == "refine" and card.get("took"):
                    card["took"].pop("refine", None)
                if summary.get("seed") is not None:
                    card.setdefault("submitted_seeds", {})[action] = str(summary["seed"])
                if summary.get("submitted_settings"):
                    card.setdefault("submitted_settings", {})[action] = summary["submitted_settings"]
                if summary.get("took"):
                    card.setdefault("took", {})[summary["action"]] = summary["took"]
                if summary["action"] != "refine":
                    card["planned_second"] = {"loras": summary.get("loras", {}).get("second"),
                                              "steps": summary.get("steps", {}).get("second")}
                for phase in ("first", "second"):
                    if phase == "first" and summary["action"] == "refine" or phase == "second" and (
                            summary["action"] == "draft" or summary["passes"] != "双采"):
                        continue
                    card["settings"][phase] = {"base_model": summary.get("base_model"), "turbo": summary.get("turbo"), "template": summary.get("template"),
                        "template_id": summary.get("template_id"), "upscale": summary.get("upscale"),
                        "loras": summary.get("loras", {}).get(phase), "steps": summary.get("steps", {}).get(phase),
                        "recipe_nodes": summary.get("recipe_nodes"), "continuation": summary.get("continuation", {}),
                        "ref_size": summary.get("ref_size")}
                    if phase == "second" and summary.get("performance"):
                        card["settings"][phase]["performance"] = summary["performance"]
                card["stage"] = "draft" if summary["action"] == "draft" and summary["passes"] == "双采" else "final"
                if summary.get("skip_draft_decode"):
                    card["draft_video_skipped"] = True
            if job_id:
                card.setdefault("registered_jobs", []).append(job_id)
            # Neither promoting a draft nor forking a completed version changes the selection.
            can_select = (summary or {}).get("action") != "refine"
            if shot and line_revision is not None and shot.get("line_revision", 0) != line_revision:
                can_select = False
            if can_select and shot and shot["take"] == replace_take:
                parent = next((s for s in board["shots"] if s["id"] == shot["after"]), None)
                if (not parent and not card["parent"]) or (parent and parent["take"] and parent["take"] == card["parent"]):
                    shot["take"] = clip_id
                    if replace_take and clip_id != replace_take:
                        invalidate_covers(board)
            self._write(board, bump=True)

    # ---- templates ------------------------------------------------------
    def select_line(self, board_id, cid, mode, revision, make_jobs):
        if mode not in ("select", "regenerate", "restore", "overview"):
            raise StoreError("未知正片操作。")
        with _lock:
            board = self.load_board(board_id)
            if board.get("edit_revision", board["revision"]) != revision:
                raise Conflict("剧集已在别的窗口里修改过，请刷新后重试。")
            if not cid or cid not in board["cards"]:
                raise StoreError("卡片不存在。")
            before = _line_state(board)
            affected = change_line(board, cid, mode)
            _mark_line_edits(board, before)
            if mode == "regenerate" and affected:
                board["pending_jobs"] = make_jobs(board, affected)
            self._edited(board)
            return self._write(board, bump=True)

    def acknowledge_jobs(self, board_id):
        with _lock:
            b = self.load_board(board_id)
            if b.pop("pending_jobs", None):
                self._write(b)

    def _template_path(self, name: str) -> str:
        return os.path.join(self.root, "templates", template_name(name) + ".json")

    def list_templates(self) -> List[Dict[str, Any]]:
        base = os.path.join(self.root, "templates")
        out = []
        if os.path.isdir(base):
            for name in sorted(os.listdir(base)):
                if name.endswith(".json"):
                    data = read_json(os.path.join(base, name), {})
                    row = {"id": name[:-5], "name": data["name"], "saved_at": data.get("saved_at", 0),
                           "nodes": len(data.get("prompt") or {})}
                    try:
                        info = template_info(name[:-5], data)
                        row.update({k: info[k] for k in ("required", "optional", "turbo", "steps", "settings", "ref_size", "base_model")})
                    except ComposeError as exc:
                        row["error"] = str(exc)
                    out.append(row)
        return out

    def load_template(self, name: str) -> Dict[str, Any]:
        data = read_json(self._template_path(name), None)
        if data is None:
            raise StoreError(f"工作流 API「{name}」不存在。")
        return data

    def save_template(self, name: str, prompt: Any, workflow: Any = None) -> Dict[str, Any]:
        try:
            slots = find_slots(prompt)
            turbo = template_turbo(prompt, slots)
        except ComposeError as exc:
            raise StoreError(f"这个工作流 API 不能用于导演台：{exc}")
        prompt = copy.deepcopy(prompt)
        prompt[slots["prompt"]]["inputs"]["text"] = ""
        if slots["refs"]:
            prompt[slots["refs"]]["inputs"]["references"] = "{}"
        for phase in ("first_loras", "second_loras"):
            if slots[phase]:
                inputs = prompt[slots[phase]]["inputs"]
                for key in list(inputs):
                    if key.startswith("lora_") and key[5:].isdigit():
                        del inputs[key]
        prompt[slots["picker"]]["inputs"].update(project_name="", refine_clip="", refine_revision="",
                                                 stage_plan="", clip_selection="latest", mode="全新段落", draft_only=False)
        data = {"name": template_name(name), "saved_at": time.time(), "prompt": prompt, "workflow": None}
        with _lock:
            path = self._template_path(name)
            previous = read_json(path, {})
            if previous:
                data["name"] = previous["name"]
            elif any(t["name"].casefold() == data["name"].casefold() for t in self.list_templates()):
                raise Conflict("工作流 API 名称已被使用。")
            write_json(path, data)
        return template_info(name, data, slots)

    def rename_template(self, key, name):
        with _lock:
            name = template_name(name)
            data = self.load_template(key)
            if any(row["id"] != key and row["name"].casefold() == name.casefold() for row in self.list_templates()):
                raise Conflict("工作流 API 名称已被使用。")
            data["name"] = name
            write_json(self._template_path(key), data)
            return {"id": key, "name": name}

    def delete_template(self, name: str, confirm=False) -> None:
        path = self._template_path(name)
        if not os.path.isfile(path):
            raise StoreError(f"工作流 API「{name}」不存在。")
        with _lock:
            using = [b["id"] for b in self.list_boards() if b["template"] == name]
            if using and not confirm:
                raise Conflict("有剧集正在使用这个工作流 API，请确认删除。")
            for bid in using:
                board = self.load_board(bid)
                board["template"] = ""
                self._write(board, bump=True)
            os.remove(path)

    # ---- jobs -----------------------------------------------------------
    def load_paused(self) -> bool:
        return read_json(os.path.join(self.root, "runner.json"), {}).get("paused") is True

    def save_paused(self, paused: bool) -> None:
        with _lock:
            write_json(os.path.join(self.root, "runner.json"), {"paused": paused})

    def load_jobs(self) -> List[Dict[str, Any]]:
        data = read_json(os.path.join(self.root, "jobs.json"), [])
        return data if isinstance(data, list) else []

    def save_jobs(self, jobs: List[Dict[str, Any]]) -> None:
        with _lock:
            write_json(os.path.join(self.root, "jobs.json"), jobs)


def template_info(key, data, slots=None):
    graph = data["prompt"]
    slots = slots or find_slots(graph)
    required = ("prompt", "settings", "picker", "saver")
    # Literal generation settings of the exported workflow: a new series starts from these.
    node = graph[slots["settings"]]["inputs"]
    settings = {k: node[k] for k in ("seconds", "ratio", "orientation", "megapixels", "upscale",
                                     "custom_width", "custom_height", "follow_reference")
                if k in node and not isinstance(node[k], list)}
    from .compose import CONTEXT_KEYS
    picker = graph[slots["picker"]]["inputs"]
    settings.update({k: picker[k] for k in CONTEXT_KEYS if k in picker and not isinstance(picker[k], list)})
    loader = model_slot(graph, slots["saver"])
    model = ({"supported": True, "default": graph[loader]["inputs"]["unet_name"]} if loader else
             {"supported": False, "reason": "无法确认唯一共享的 UNet 加载器"})
    return {"base_model": model, "id": key, "name": data["name"], "saved_at": data["saved_at"], "slots": slots,
            "required": {k: slots[k] for k in required}, "optional": {k: v for k, v in slots.items() if k not in required},
            "turbo": template_turbo(graph, slots), "refs": template_refs(graph), "workflow": data.get("workflow"), "settings": settings,
            "ref_size": template_ref_size(graph, slots),
            "steps": {p: graph[slots["steps"]]["inputs"].get(p + "_steps") for p in ("first", "second")} if slots["steps"] else None}


def template_ref_size(graph, slots):
    """The reference hub's literal size settings, or None when there is no hub / they are wired."""
    if not slots.get("refs"):
        return None
    node = graph[slots["refs"]]["inputs"]
    mp, up = node.get("target_megapixels", 0.25), node.get("upscale_small_images", False)
    method = node.get("resampling_method", "Lanczos")
    return {"megapixels": None if isinstance(mp, list) else mp, "upscale": None if isinstance(up, list) else bool(up),
            "resampling": None if isinstance(method, list) else method}
