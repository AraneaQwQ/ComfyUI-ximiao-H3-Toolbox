"""Serial job runner for the director board.

Freeze the selected inputs at enqueue time. Compose at submit time so a continuation
can consume the exact clip produced by its prerequisite.

A job whose prerequisite failed or was cancelled is marked blocked instead of being
submitted against a stale take.
"""
from __future__ import annotations

import copy
import logging
import threading
import time
import uuid
from typing import Any, Callable, Dict, List, Optional

from .compose import ACTIONS, ComposeError, chosen_take, compose, find_shot, shot_label, skips_draft_decode
from .compose import resolve_seed, resolve_model, find_slots
from .store import Conflict, Store, StoreError, board_takes

LOGGER = logging.getLogger("amiaomiao_h3.director")
PENDING = ("waiting", "submitting", "queued", "running", "unconfirmed")
FINISHED = ("done", "failed", "cancelled", "blocked")
KEEP_FINISHED = 300


def _batch_conflicts(board, planned, covers, clips, wanted):
    """Compare only known sizes. A planned parent supplies its new output."""
    from ..refs.core import plan_size, scaled_size
    from .compose import shot_passes, FLOW_DUAL

    def size(shot, second):
        p = {**board.get("defaults", {}), **shot, **board.get("global_rules", {}).get("picture", {})}
        try:
            first = plan_size(p["ratio"], p["orientation"], p["megapixels"],
                              p.get("custom_width", 1344), p.get("custom_height", 768))
            return tuple(scaled_size(*first, p["upscale"])) if second else tuple(first)
        except (KeyError, TypeError, ValueError, OverflowError):
            return None

    fresh = {s["id"]:s for s,a in planned if a != "refine"}
    conflicts = []
    for shot, action in planned:
        parent = shot.get("after")
        if not parent or action == "refine":
            continue
        for second in ([False, True] if action == "full" and shot_passes(board, shot) == FLOW_DUAL else [False]):
            if parent in fresh:
                before = size(fresh[parent], second)
            else:
                shape = clips.get(covers.get(parent), {}).get("second_shape" if second else "first_shape")
                if not isinstance(shape, list) or len(shape)!=5 or not all(type(v) is int and v>0 for v in shape):
                    continue
                before = (shape[4]*16, shape[3]*16)
            after = size(shot, second)
            if before and after and before != after:
                conflicts.append(dict(parent=parent, shot=shot["id"], before=before, after=after,
                                      stage="精修" if second else "草稿", external=wanted is not None and parent not in wanted,
                                      existing=parent not in fresh))
                break
    return conflicts


class Runner:
    """client: submit(graph)->(prompt_id|None, error|None), status(prompt_id)->dict, cancel(prompt_id)."""

    def __init__(self, store: Store, client, load_clips: Callable[[str], Dict[str, Dict[str, Any]]],
                 notify: Callable[[Dict[str, Any]], None] = lambda event: None, interval: float = 1.5,
                 load_selected=None, media_versions=None, model_available=None):
        self.store, self.client, self.load_clips, self.notify = store, client, load_clips, notify
        self.interval = interval
        self.load_selected = load_selected
        self.model_available = model_available
        self.media_versions = media_versions
        self.paused = store.load_paused()
        self._lock = threading.RLock()
        self._wake = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self.jobs: List[Dict[str, Any]] = store.load_jobs()
        self._undelivered = set()
        # One delayed, read-only recovery attempt per prompt when the queue is idle.
        self._recovery_due = {j["id"]: time.monotonic()+15 for j in self.jobs
                              if j["state"] == "unconfirmed" and j.get("prompt_id")}
        self._checked_once = set(self._recovery_due)
        interrupted = []
        for job in self.jobs:
            if job["state"] in ("submitting", "queued", "running"):
                if job.get("prompt_id"):
                    job.update(state="queued", checking=True)
                else:
                    job.update(state="unconfirmed", error="旧任务缺少提交编号，请核对片段库。")
                interrupted.append(job)
        if interrupted:
            self._save()
        for row in store.list_boards():
            if row.get("pending_jobs"):
                self._deliver(self.store.load_board(row["id"]))

    # ---- public API -------------------------------------------------------
    def _clips(self, board, ids):
        if self.load_selected is None:
            return self.load_clips(board["project"])
        wanted = set(ids) - {None}
        return self.load_selected(board["project"], wanted) if wanted else {}

    def start(self) -> None:
        if self._thread is None:
            self._thread = threading.Thread(target=self._loop, name="h3-director-runner", daemon=True)
            self._thread.start()

    def enqueue(self, board_id: str, shot_ids: List[str], action: str, seed: Optional[int] = None,
                clip_id: Optional[str] = None, revision=None) -> List[Dict[str, Any]]:
        if action not in ACTIONS:
            raise StoreError(f"未知动作 {action}。")
        with self._lock:
            board = self.store.load_board(board_id)
            self._check_revision(board, revision)
            try:
                entries = [(find_shot(board, sid), action) for sid in shot_ids]
            except ComposeError as exc:
                raise StoreError(str(exc)) from exc
            if clip_id is not None and (action != "refine" or len(entries) != 1 or
                    board["cards"].get(clip_id, {}).get("shot") != entries[0][0]["id"]):
                raise StoreError("请选择当前段落中的一张卡精修。")
            targets = {s["id"]: clip_id or s["take"] for s, _ in entries}
            added = self._make_jobs(board, entries, seed, targets)
            if len(added) == 1 and action != "refine" and entries[0][0]["take"]:
                added[0]["replace_take"] = entries[0][0]["take"]
            return self._persist_jobs(added)

    @staticmethod
    def _check_revision(board, revision):
        if revision is not None and revision != board.get("edit_revision", board["revision"]):
            raise Conflict("剧集已在另一个窗口修改，请刷新核对后再提交。")

    def _freeze(self, board, shot, job, templates, replay=None, draft_meta=None):
        # Store only this shot and the parent identity. Never nest the board's job outbox.
        frozen = copy.deepcopy({k: board[k] for k in ("id", "project", "template", "defaults", "loras", "turbo")
                                if k in board})
        shot = copy.deepcopy(shot)
        if board.get("global_rules") and not replay:
            rules = board["global_rules"]
            if job["action"] == "refine":
                # Only the scale survives the node's first-pass recipe restore.
                if "picture" in rules:
                    shot["upscale"] = rules["picture"]["upscale"]
            else:
                from .records import apply_global_rules
                apply_global_rules(shot, rules)
        # Both counts define the same sigma schedule, also for a new second pass.
        steps = board.get("global_rules", {}).get("steps")
        if steps and not replay:
            shot["steps"] = dict(steps)
        shot["_ordinal"] = next(i for i,s in enumerate(board["shots"],1) if s["id"]==shot["id"])
        frozen.update(shots=[shot], cards={})
        if replay:
            from .records import replay_settings
            replay_settings(frozen, shot, *replay)
        if shot.get("after"):
            parent = find_shot(board, shot["after"])
            frozen["shots"].append({"id": parent["id"], "take": parent["take"], "explicit_cover": True})
        key = frozen["template"]
        if key not in templates:
            data = self.store.load_template(key)
            templates[key] = {"name": data["name"], "prompt": data["prompt"]}
        graph = templates[key]["prompt"]
        try:
            slots = find_slots(graph)
            if steps and not replay and not slots.get("steps"):
                raise StoreError("当前工作流无法覆盖采样步数，请先在生成设置中关闭步数覆盖。")
            saver = slots["saver"]
            recorded = None
            if job["action"] == "refine" or replay:
                card = replay[1] if replay else board["cards"].get(job.get("refine_take") or shot.get("take"), {})
                from .records import recorded_model
                recorded = recorded_model(replay[0] if replay else draft_meta or {}, card)
                if recorded:
                    shot["base_model"] = recorded
            loader, name = resolve_model(graph, frozen, shot, saver)
            if (job["action"] == "refine" or replay) and loader and not recorded:
                raise StoreError("旧版本未记录基础模型，请先核对模型并重新出草稿。")
            if name:
                self._check_model(name)
                job["model_binding"] = {"name": name, "template": key, "source":
                    "record" if recorded else "shot" if shot.get("base_model") else
                    "series" if frozen.get("defaults", {}).get("base_model") else "workflow"}
        except ComposeError as exc:
            raise StoreError(str(exc)) from exc
        job["seed"] = resolve_seed(shot, job["seed"])
        job["edit_revision"] = board.get("edit_revision", board["revision"])
        job["_inputs"] = {"board": frozen, "template": templates[key]}
        if self.media_versions and job["action"] != "refine" and shot.get("references"):
            job["_inputs"]["files"] = self.media_versions(shot["references"])

    def _check_model(self, name):
        if self.model_available is not None and not self.model_available(name):
            raise StoreError("找不到基础模型，请重新选择或恢复原文件：" + name)

    def _make_jobs(self, board, entries, seed, refine_targets=None, replays=None):
        if not board.get("template"):
            raise StoreError("剧集还没有选择工作流 API。")
        board_id = board["id"]
        added = []
        batch_sources = set()
        targets = {refine_targets[s["id"]] for s, action in entries
                   if action == "refine" and refine_targets and refine_targets.get(s["id"])}
        draft_clips = self._clips(board, targets) if targets else {}
        templates = {}
        waiting = {}
        for job in self.jobs:
            if job["board"] == board_id and job["state"] in PENDING:
                waiting.setdefault(job["shot"], []).append(job["id"])
        for shot, action in entries:
            sid = shot["id"]
            deps = waiting.get(sid, []) + waiting.get(shot.get("after"), [])
            added.append({"id": uuid.uuid4().hex[:12], "board": board_id, "shot": sid, "label": shot_label(shot),
                          "action": action, "seed": seed, "state": "waiting", "depends_on": deps,
                          "prompt_id": None, "clip_id": None, "error": None, "summary": None,
                          "created_at": time.time(), "started_at": None, "finished_at": None})
            if action == "refine" and refine_targets and refine_targets.get(sid):
                added[-1]["refine_take"] = refine_targets[sid]
                draft = draft_clips.get(refine_targets[sid], {})
                added[-1]["refine_revision"] = draft.get("stage_revision")
                if draft.get("clip_stage") == "dual":
                    if not draft.get("can_refine_again"):
                        raise StoreError("来源草稿已锁定或一采数据不完整，无法再次精修。")
                    added[-1]["refine_again"] = True
            if not replays and action != "refine" and shot.get("after"):
                parent = find_shot(board, shot["after"])
                prior = waiting.get(parent["id"])
                if prior and (not parent["take"] or parent["id"] in batch_sources):
                    added[-1]["source_job"] = prior[-1]
                elif parent["take"]:
                    added[-1]["source_clip"] = parent["take"]
            added[-1]["line_revision"] = shot.get("line_revision", 0)
            self._freeze(board, shot, added[-1], templates, (replays or {}).get(sid), draft_clips.get(added[-1].get("refine_take")))
            batch_sources.add(sid)
            waiting.setdefault(sid, []).append(added[-1]["id"])
        return added

    def _persist_jobs(self, added):
        if not added:
            return []
        previous = self.jobs
        self.jobs = previous + added
        try:
            self._save()
        except Exception:
            self.jobs = previous
            raise
        self._changed()
        self._wake.set()
        return added

    def _deliver(self, board):
        jobs = board.get("pending_jobs", [])
        known = {j["id"] for j in self.jobs}
        if jobs:
            self._undelivered.add(board["id"])
            self._wake.set()
            self._persist_jobs([j for j in jobs if j["id"] not in known])
            self.store.acknowledge_jobs(board["id"])
            board.pop("pending_jobs")
        self._undelivered.discard(board["id"])
        return jobs

    def select_line(self, board_id, cid, mode, revision):
        from .records import recipe_prompt
        with self._lock:
            self._deliver(self.store.load_board(board_id))
            def make_jobs(board, affected):
                clips = self._clips(board, (old for _, old in affected))
                # A parent must finish before its newly selected child can be composed.
                remaining = {s["id"]: (s, old) for s, old in affected}
                ordered = []
                while remaining:
                    ready = [key for key, (s, _) in remaining.items() if s["after"] not in remaining]
                    if not ready:
                        raise StoreError("接续关系绕成了圈。")
                    ordered.extend(remaining.pop(key) for key in ready)
                jobs = self._make_jobs(board, [(s, "full" if board["cards"][old]["stage"] == "final" else "draft")
                                              for s, old in ordered], None,
                                       replays={s["id"]: (clips.get(old, {}), board["cards"][old]) for s, old in ordered})
                prior_jobs = {}
                shots = {s["id"]: s for s in board["shots"]}
                for job, (shot, old) in zip(jobs, ordered):
                    recipe_prompt(clips.get(old, {}), board["cards"][old])
                    job["replay_card"] = old
                    if shot["after"] in prior_jobs:
                        job["source_job"] = prior_jobs[shot["after"]]
                    else:
                        job["source_clip"] = shots[shot["after"]]["take"]
                    prior_jobs[shot["id"]] = job["id"]
                return jobs
            board = self.store.select_line(board_id, cid, mode, revision, make_jobs)
            jobs = self._deliver(board)
            return {"board": board, "jobs": jobs}

    def refine_chain(self, board_id, shot_ids, clip_id=None, preview=False, revision=None,
                     expected=None, seed=None):
        """Batch only drafts. An explicit completed take may fork from its first pass."""
        if isinstance(seed, str) and seed.isascii() and seed.isdigit() and len(seed) <= 20:
            seed = int(seed)
        if seed is not None and type(seed) is not int:
            raise StoreError("精修种子必须是整数。")
        if not shot_ids or (clip_id is not None and (len(shot_ids) != 1 or not isinstance(clip_id, str))):
            raise StoreError("请选择需要精修的段落或草稿。")
        with self._lock:
            board = self.store.load_board(board_id)
            self._check_revision(board, revision)
            shots = {s["id"]: s for s in board["shots"]}
            wanted = set(shot_ids)
            if not wanted <= shots.keys():
                raise StoreError("段落已变化，请重新选择。")
            targets = {sid: s.get("take") for sid, s in shots.items()}
            if clip_id is not None:
                targets[shot_ids[0]] = clip_id
            if clip_id is not None and board["cards"].get(clip_id, {}).get("shot") != shot_ids[0]:
                raise StoreError("请选择当前段落中的一张卡精修。")
            clips = self._clips(board, targets.values())
            active = {}
            for job in self.jobs:
                if job["board"] == board_id and job["state"] in PENDING:
                    active.setdefault(job["shot"], []).append(job)
            plan, skipped, selected = [], [], set()

            def trace(sid):
                path, seen = [], set()
                while sid and sid not in selected:
                    if sid in seen or sid not in shots:
                        return [], "接续关系异常"
                    seen.add(sid)
                    cid = targets[sid]
                    card = board["cards"].get(cid, {})
                    meta = clips.get(cid)
                    if not cid or not meta or card.get("shot") != sid:
                        return [], "没有可用草稿" if not path else "上游没有可用正片"
                    if sid in active:
                        jobs = active[sid]
                        j = jobs[0]
                        if (path and len(jobs) == 1 and j["state"] != "unconfirmed"
                                and j["action"] == "refine" and j.get("refine_take") == cid
                                and j.get("refine_revision") == meta.get("stage_revision")):
                            break
                        return [], "已在队列" if not path else "上游任务与所需精修版本不匹配"
                    reuse = bool(clip_id == cid and not path and meta.get("clip_stage") == "dual")
                    if reuse and (not meta.get("can_refine_again") or card.get("imported")):
                        return [], "来源草稿已锁定或一采数据不完整"
                    if not reuse and meta.get("clip_stage") != "draft":
                        if path and meta.get("clip_stage") == "dual":
                            break
                        return [], "已有精修或单采" if not path else "上游缺少可用精修"
                    if card.get("imported") or not meta.get("stage_revision"):
                        return [], "上游草稿不可精修" if path else "导入或失效草稿"
                    parent = shots[sid].get("after")
                    source = targets.get(parent)
                    if (parent and not source) or card.get("parent") != source or meta.get("parent_clip_id") != source:
                        return [], "草稿与当前接续路线不一致"
                    path.append(dict(shot=sid, action="refine", clip=cid, source=source,
                                     revision=meta["stage_revision"], parent=parent))
                    if reuse:
                        path[-1]["refine_again"] = True
                    sid = parent
                return path, None

            for sid in shots:
                if sid not in wanted or sid in selected:
                    continue
                path, reason = trace(sid)
                if reason:
                    skipped.append(dict(shot=sid, reason=reason))
                else:
                    plan.extend(reversed(path))
                    selected.update(x["shot"] for x in path)
            jobs = []
            if not preview:
                if not plan or plan != expected:
                    raise StoreError("草稿或排队范围已变化，请重新确认精修。")
                entries = [(shots[x["shot"]], "refine") for x in plan]
                jobs = self._make_jobs(board, entries, None, targets)
                for job, item in zip(jobs, plan):
                    if job.get("refine_revision") != item["revision"]:
                        raise StoreError("草稿已变化，请重新确认。")
                    if bool(job.get("refine_again")) != bool(item.get("refine_again")):
                        raise StoreError("来源版本已变化，请重新选择。")
                    job["refine_parent"] = item["source"]
                    job["refine_cover"] = shots[job["shot"]].get("take")
                    if seed is not None and job["shot"] == shot_ids[0]:
                        job["seed"] = resolve_seed(shots[job["shot"]], seed)
                self._persist_jobs(jobs)
            return dict(plan=plan, skipped=skipped, jobs=jobs)

    def batch(self, board_id, shot_ids, action, redo=False, preview=False, revision=None):
        if action not in ("draft", "full"):
            raise StoreError("全部生成请选择草稿或直接出精修。")
        with self._lock:
            board = self.store.load_board(board_id)
            self._check_revision(board, revision)
            clips = self._clips(board, (s["take"] for s in board["shots"]))
            wanted = None if shot_ids is None else set(shot_ids)
            if wanted is not None and wanted.difference(s["id"] for s in board["shots"]):
                raise StoreError("批量任务包含不存在的段落。")
            takes = board_takes(board)
            pending = {j["shot"] for j in self.jobs if j["board"] == board_id and j["state"] in PENDING}
            covers = {s["id"]: chosen_take(s, takes.get(s["id"], []), clips) for s in board["shots"]}
            available = {sid for sid, cid in covers.items() if cid} | pending
            planned, skipped = [], []
            for shot in board["shots"]:
                sid = shot["id"]
                if wanted is not None and sid not in wanted:
                    continue
                cid = covers[sid]
                card = clips.get(cid, {})
                reason = None
                kind = action
                if sid in pending:
                    reason = "已在队列"
                elif cid and not redo:
                    if action == "full" and card.get("clip_stage") == "draft":
                        kind = "refine"
                    else:
                        reason = "已有正片"
                elif not shot["prompt"].strip():
                    reason = "没写提示词"
                if not reason and kind != "refine" and shot.get("after") and shot["after"] not in available:
                    reason = "接续来源尚无正片或前置任务"
                if reason:
                    skipped.append({"shot": sid, "reason": reason})
                else:
                    planned.append((shot, kind))
                    available.add(sid)
            selected = {shot["id"] for shot, _ in planned}
            seen = set()
            for shot, kind in planned:
                parent = shot.get("after")
                if kind != "refine" and parent in selected and parent not in seen:
                    raise StoreError("批量接续的来源段必须排在后续段之前。")
                seen.add(shot["id"])
            conflicts = _batch_conflicts(board, planned, covers, clips, wanted)
            if conflicts and not preview:
                raise StoreError("接续分辨率不一致，请核对画面设置后重新确认排队。")
            jobs = [] if preview else self._make_jobs(board, planned, None, covers)
            if redo:
                # Replacing a chain head invalidates its old descendants. Those
                # jobs must expect empty slots, not their former selections.
                for job, (shot, _) in zip(jobs, planned):
                    if shot["take"] and shot.get("after") not in selected:
                        job["replace_take"] = shot["take"]
            self._persist_jobs(jobs)
            return {"jobs": jobs, "skipped": skipped, "conflicts": conflicts,
                    "plan": [{"shot": s["id"], "action": a,
                              **({"skip_draft_decode": True} if skips_draft_decode(board, s, a) else {})} for s, a in planned]}

    def cancel_batch(self, board, ids, include_active):
        # Only touch the confirmed snapshot. Recheck waiting status under the
        # scheduler lock: a job may have started while the dialog was open.
        if (not isinstance(board, str) or not board.strip() or type(include_active) is not bool
                or not isinstance(ids, list) or not ids or not all(isinstance(i, str) and i for i in ids)):
            raise StoreError("取消范围无效，请刷新队列。")
        wanted = set(ids)
        states = ("waiting", "submitting", "queued", "running") if include_active else ("waiting",)
        with self._lock:
            selected = [j for j in self.jobs if j["id"] in wanted and j["state"] in states
                        and (board == "*" or j["board"] == board)]
            prompts = {j["prompt_id"] for j in selected if j["state"] in ("queued", "running") and j.get("prompt_id")}
            if selected:
                previous = self.jobs
                originals = [(j, dict(j)) for j in selected]
                try:
                    for job in selected:
                        self._finish(job, "cancelled", "已取消。", save=False)
                    self._save()
                except Exception:
                    self.jobs = previous
                    for job, old in originals:
                        job.clear()
                        job.update(old)
                    raise
        # In-flight submissions are handled by step() when their receipt arrives.
        for prompt in prompts:
            self.client.cancel(prompt)
        if selected:
            self._changed()
            self._wake.set()
        return {"cancelled": len(selected), "skipped": len(wanted) - len(selected)}

    def cancel(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            job = self._job(job_id)
            if job["state"] == "unconfirmed":
                raise StoreError("任务待核对，请从队列选择重新核对或停止核对。")
            if job["state"] not in PENDING:
                raise StoreError("这个任务已经结束了。")
            in_comfy = job.get("prompt_id") if job["state"] in ("queued", "running") else None
            self._finish(job, "cancelled", "已取消。")
        if in_comfy:
            self.client.cancel(in_comfy)
        self._changed()
        return job

    def release(self, job_id: str) -> None:
        """Only stop local tracking. A stale dialog must never interrupt a live prompt."""
        with self._lock:
            job = self._job(job_id)
            if job["state"] != "unconfirmed":
                raise StoreError("任务状态已改变，请刷新队列。")
            self._finish(job, "cancelled", "已停止核对，未中断 ComfyUI。")
        self._changed()
        self._wake.set()

    def recheck(self, job_id: str) -> None:
        with self._lock:
            job = self._job(job_id)
            if job["state"] != "unconfirmed" or not job.get("prompt_id"):
                raise StoreError("该任务没有可重新核对的提交编号。")
            job.update(state="queued", checking=True, error=None)
            self._save()
        self._changed()
        self._wake.set()

    def retry(self, job_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            job = self._job(job_id)
            if job["state"] in PENDING:
                raise StoreError("任务还没结束，不需要重试。")
            board = self.store.load_board(job["board"])
            find_shot(board, job["shot"])
            if not job.get("_inputs"):
                raise StoreError("旧任务没有提交快照，请回到段落用当前设置生成。")
            deps = [j["id"] for j in self.jobs if j["board"] == job["board"] and
                    j["shot"] == job["shot"] and j["state"] in PENDING]
            added = [dict(job, id=uuid.uuid4().hex[:12], state="waiting", depends_on=deps,
                          created_at=time.time(), started_at=None, finished_at=None,
                          prompt_id=None, clip_id=None, error=None, summary=None)]
            parent_job = self.jobs_by_id().get(job.get("source_job"))
            if job.get("source_job") and not parent_job:
                raise StoreError("前置任务记录已清除，请核对来源后用当前设置生成。")
            if parent_job and parent_job["state"] == "done":
                added[0]["source_clip"] = parent_job["clip_id"]
                added[0].pop("source_job")
            elif parent_job and parent_job["state"] in PENDING:
                deps.append(parent_job["id"])
            elif parent_job:
                retry = next((j for j in reversed(self.jobs) if j.get("retry_of") == parent_job["id"]
                              and j["state"] in (*PENDING, "done")), None)
                if retry:
                    added[0]["source_job"] = retry["id"]
                    deps.append(retry["id"])
                else:
                    raise StoreError("请先重试失败的前置任务。")
            added[0]["retry_of"] = job["id"]
            added[0].pop("checking", None)
            added[0].pop("_receipt", None)
            self._persist_jobs(added)
            return added

    def jobs_by_id(self):
        return {j["id"]: j for j in self.jobs}

    def clear_finished(self, board_id: Optional[str] = None) -> int:
        with self._lock:
            needed = self._required_jobs()
            keep = [j for j in self.jobs if j["state"] in PENDING or j["id"] in needed or (board_id and j["board"] != board_id)]
            removed = len(self.jobs) - len(keep)
            self.jobs = keep
            self._save()
        self._changed()
        return removed

    def set_paused(self, paused: bool) -> None:
        with self._lock:
            self.store.save_paused(bool(paused))
            self.paused = bool(paused)
        self._changed()
        self._wake.set()

    def snapshot(self, board_id: Optional[str] = None) -> Dict[str, Any]:
        with self._lock:
            jobs = [dict(j) for j in self.jobs if not board_id or j["board"] == board_id]
            for job in jobs:
                job["has_snapshot"] = "_inputs" in job
                job.pop("_inputs", None)
                job.pop("_receipt", None)
                if job["state"] == "submitting":
                    job.update(state="queued", phase="submitting")
        return {"paused": self.paused, "jobs": jobs}

    def connection(self):
        with self._lock:
            active = next((j for j in self.jobs if j["state"] in ("submitting", "queued", "running")), None)
            return {"client_id": self.client.client_id, "paused": self.paused,
                    "active": {k: active[k] for k in ("id", "board", "shot", "prompt_id")} if active else None}

    def delete_board(self, board_id, confirm):
        with self._lock:
            if any(j["board"] == board_id and j["state"] in PENDING for j in self.jobs):
                raise StoreError("剧集还有未结束的任务，请先取消或等它们结束。")
            self.store.delete_board(board_id, confirm)

    # ---- loop -------------------------------------------------------------
    def _loop(self) -> None:
        while True:
            self._wake.clear()
            try:
                self.step()
            except Exception:
                LOGGER.exception("[Director] runner step crashed")
            with self._lock:
                busy = self._undelivered or self._recovery_due or any(j["state"] in ("queued", "running", "submitting") or (not self.paused and j["state"] == "waiting")
                           for j in self.jobs)
            self._wake.wait(self.interval if busy else None)

    def step(self) -> None:
        """One scheduling pass; public so tests can drive the runner without a thread.

        The lock is never held across an HTTP call to ComfyUI: the route handlers take
        the same lock, and ComfyUI cannot answer /prompt while one of them waits.
        """
        with self._lock:
            for bid in tuple(self._undelivered):
                self._deliver(self.store.load_board(bid))
            active = next((j for j in self.jobs if j["state"] in ("queued", "running")), None)
            if any(j["state"] == "submitting" for j in self.jobs):
                return
            if active:
                job, prompt_id = active, active["prompt_id"]
            else:
                job = self._next_ready()
                if not job:
                    for jid, due in list(self._recovery_due.items()):
                        if due > time.monotonic():
                            continue
                        del self._recovery_due[jid]
                        old = next((j for j in self.jobs if j["id"] == jid), None)
                        if old and old["state"] == "unconfirmed" and old.get("prompt_id"):
                            self.recheck(jid)
                            break
                    return
                job.update(state="submitting", started_at=time.time(), prompt_id=str(uuid.uuid4()))
                try:
                    self._save()
                except OSError:
                    job.update(state="waiting", started_at=None, prompt_id=None)
                    raise
        if active:
            status = self.client.status(prompt_id)
            if status["state"] in ("missing", "unknown", "error", "done"):
                status = self._resolve(job, status)
            with self._lock:
                if job["state"] in ("queued", "running") and job["prompt_id"] == prompt_id:
                    self._poll(job, status)
            return
        plan = self._prepare(job)
        with self._lock:
            if job["state"] != "submitting" or not plan:
                return
            job.update(summary=plan["summary"], saver=plan["saver"], _receipt=uuid.uuid4().hex)
            # A crash after POST must leave enough evidence to recognize the saver.
            try:
                self._save()
            except OSError:
                job.update(state="waiting", started_at=None, prompt_id=None)
                raise
        self._changed()
        try:
            prompt_id, error = self.client.submit(plan["graph"], job["prompt_id"], job["_receipt"])
        except Exception:
            # A broken response can arrive after acceptance. Poll the reserved id.
            LOGGER.exception("[Director] submission response unavailable")
            prompt_id, error = job["prompt_id"], None
        orphan = None
        with self._lock:
            if job["state"] == "cancelled":
                # Cancelled while the request was in flight.
                orphan = prompt_id
            elif error:
                self._finish(job, "failed", error)
            else:
                job.update(state="queued", prompt_id=prompt_id)
                self._save()
        if orphan:
            self.client.cancel(orphan)
        self._changed()

    def _next_ready(self) -> Optional[Dict[str, Any]]:
        if self.paused:
            return None
        for job in self.jobs:
            if job["state"] != "waiting":
                continue
            verdict = self._deps(job)
            if verdict == "wait":
                continue
            if verdict:
                self._finish(job, "blocked", verdict)
                self._changed()
                continue
            return job
        return None

    def _deps(self, job: Dict[str, Any]):
        for dep_id in job.get("depends_on") or []:
            dep = next((j for j in self.jobs if j["id"] == dep_id), None)
            if dep is None or dep["state"] == "done":
                continue
            if dep["state"] in PENDING:
                return "wait"
            return f"前置任务「{dep['label']}」{ {'failed': '失败', 'cancelled': '被取消', 'blocked': '被阻塞'}[dep['state']] }了，这一段没有提交。"
        return None

    def _prepare(self, job: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        try:
            current = self.store.load_board(job["board"])
            find_shot(current, job["shot"])
            inputs = job.get("_inputs")
            board = copy.deepcopy(inputs["board"]) if inputs else current
            if current["project"] != board["project"]:
                raise StoreError("剧集的片段项目已改变，请核对后用当前设置重新生成。")
            shot = find_shot(board, job["shot"])
            if inputs and "files" in inputs and self.media_versions:
                actual = self.media_versions(shot["references"])
                for key, version in inputs["files"].items():
                    if actual.get(key) != version:
                        raise StoreError(f"参考素材在排队后发生变化：{key}，请核对后用当前设置生成。")
            if job.get("refine_take"):
                shot["refine_take"] = job["refine_take"]
            source = job.get("source_clip")
            if job.get("source_job"):
                with self._lock:
                    source = self._job(job["source_job"])["clip_id"]
                    if not source:
                        raise StoreError("前置任务没有返回可用片段。")
                    job["source_clip"] = source
                    job.pop("source_job")
            parent = find_shot(board, shot["after"]) if shot["after"] else {}
            clips = self._clips(board, [shot["take"], parent.get("take"), job.get("refine_take"), job.get("replay_card"), source])
            if job["action"] == "refine":
                draft = clips.get(job.get("refine_take") or shot.get("take"), {})
                upstream = draft.get("parent_clip_id")
                if "refine_parent" in job:
                    actual = find_shot(current, job["shot"])
                    if (draft.get("clip_stage") != ("dual" if job.get("refine_again") else "draft")
                            or (job.get("refine_again") and not draft.get("can_refine_again"))
                            or upstream != job["refine_parent"]
                            or actual.get("after") != shot.get("after")
                            or actual.get("take") != job["refine_cover"]
                            or (upstream and (find_shot(current, shot["after"]).get("take") != upstream
                                or clips.get(upstream, {}).get("clip_stage") != "dual"))):
                        raise StoreError("精修草稿或上游正片已变化，请重新核对接续路线。")
                if upstream and upstream not in clips:
                    clips = {**clips, **self._clips(board, [upstream])}
            if job.get("refine_revision") and clips.get(job["refine_take"], {}).get("stage_revision") != job["refine_revision"]:
                raise StoreError("排队时选中的草稿已变化或不可用，请重新选择草稿精修。")
            if job.get("replay_card") and not inputs:
                from .records import replay_settings
                old = job["replay_card"]
                replay_settings(board, shot, clips.get(old, {}), board["cards"][old])
                if source not in clips or source not in board["cards"]:
                    raise StoreError("重新衍生所需的来源卡已不可用。")
                shot.update(source_clip=source, after=board["cards"][source]["shot"])
            elif source:
                if source not in clips:
                    raise StoreError("接续来源的新卡已不可用。")
                shot["source_clip"] = source
            template = inputs["template"] if inputs else self.store.load_template(board["template"])
            if job["action"] != "refine":
                existing = [c for c in current["cards"].values() if c["shot"]==shot["id"]]
                shot["_version"] = len(existing)+1
            plan = compose(template["prompt"], board, job["shot"], job["action"], clips,
                           board_takes(board), job.get("seed"))
            if job["action"]=="refine" and current["cards"].get(plan["summary"].get("clip"),{}).get("imported"):
                raise StoreError("导入草稿仅供引用，请另出新版本以保护原项目。")
            binding = job.get("model_binding")
            if binding:
                if plan["summary"].get("base_model") != binding["name"]:
                    raise StoreError("基础模型与排队快照不一致，已停止提交。")
                self._check_model(binding["name"])
            from .records import capture_video_paths
            capture_video_paths(plan)
            plan["summary"]["template"] = template["name"]
        except (ComposeError, StoreError) as exc:
            error = str(exc)
        except Exception as exc:
            # Fail this one job instead of retrying it forever on every tick.
            LOGGER.exception("[Director] preparing %s failed", job["label"])
            error = f"导演台内部错误：{type(exc).__name__}: {exc}"
        else:
            return plan
        with self._lock:
            if job["state"] == "submitting":
                self._finish(job, "failed", error)
                self._changed()
        return None

    def _resolve(self, job, status):
        """Read-only recovery outside the runner lock. Never infer ownership from seed or time."""
        state = status["state"]
        output = (status.get("outputs") or {}).get(job.get("saver") or "") or {}
        result = output.get("h3_clip_v2") or []
        cid = result[0].get("clip_id") if isinstance(result, list) and result and isinstance(result[0], dict) else None
        if not isinstance(cid, str):
            cid = None
        if state == "done" and cid and not job.get("checking"):
            return {"state": "saved", "clip_id": cid}
        if state in ("unknown", "missing") and not job.get("checking") and time.time() - (job.get("started_at") or 0) < 120:
            return status
        summary = job.get("summary") or {}
        project = summary.get("project")
        try:
            board = self.store.load_board(job["board"])
            if project and board["project"] == project:
                for key, card in board["cards"].items():
                    if job["id"] in card.get("registered_jobs", []) and card["shot"] == job["shot"]:
                        return {"state": "saved", "clip_id": key}
                stage = ("second" if job["action"] == "refine" else "single" if summary.get("passes") == "单采"
                         else "first" if job["action"] == "draft" else "full")
                clips = self.load_clips(project)
                owner = {"prompt_id": job["prompt_id"], "receipt": job.get("_receipt")}
                matches = [key for key, item in clips.items() if job.get("_receipt")
                           and (item.get("director_prompts") or {}).get(stage) == owner]
                if len(matches) == 1 and (not cid or cid == matches[0]):
                    return {"state": "saved", "clip_id": matches[0]}
                if not matches and cid and cid in clips and not clips[cid].get("director_prompts"):
                    return {"state": "saved", "clip_id": cid}
        except (OSError, StoreError):
            return {"state": "unconfirmed"}
        return status if state == "error" else {"state": "unconfirmed"}

    def _poll(self, job: Dict[str, Any], status: Dict[str, Any]) -> None:
        state = status.get("state")
        if state == "running" and job["state"] != "running":
            job["state"] = "running"
            self._save()
            self._changed()
        elif state == "error":
            self._finish(job, "failed", status.get("error") or "ComfyUI 执行失败。")
            self._changed()
        elif state == "unconfirmed":
            if job.get("prompt_id") and job["id"] not in self._checked_once:
                self._checked_once.add(job["id"])
                self._recovery_due[job["id"]] = time.monotonic()+15
            job.update(state="unconfirmed", error="暂未找到可确认的结果，请重新核对。不会自动重跑。")
            self._save()
            self._changed()
        elif state == "saved":
            clip_id = status["clip_id"]
            summary = dict(job.get("summary") or {})
            if summary and job.get("started_at") and not job.get("checking"):
                summary["took"] = round(time.time() - job["started_at"], 1)
            try:
                if job.get("refine_again"):
                    result = self._clips(self.store.load_board(job["board"]), [clip_id]).get(clip_id, {})
                    if (not summary or clip_id == job["refine_take"] or result.get("refined_from") != job["refine_take"]
                            or result.get("clip_stage") != "dual" or not job.get("_receipt")
                            or (result.get("director_prompts") or {}).get("second") !=
                            {"prompt_id": job["prompt_id"], "receipt": job["_receipt"]}):
                        raise StoreError("新精修与来源草稿或提交记录不一致，请核对。")
                    summary["refined_from"] = job["refine_take"]
                elif job.get("refine_take") and job["refine_take"] != clip_id:
                    raise StoreError("二采结果与原草稿不一致，请核对。")
                self.store.add_take(job["board"], job["shot"], clip_id, summary or None,
                                    replace_take=job.get("replace_take"), job_id=job["id"],
                                    line_revision=job.get("line_revision", 0))
            except StoreError as exc:
                job.update(state="unconfirmed", error=str(exc))
                self._save()
            else:
                job["clip_id"] = clip_id
                self._finish(job, "done", None)
                # Under runner lock, only the final fresh success can request unloading.
                if (summary.get("cleanup") == "idle" and not self.paused and not job.get("checking")
                        and not any(j["state"] in PENDING for j in self.jobs)):
                    try:
                        if not self.client.unload_if_idle():
                            LOGGER.info("Skipped unload: ComfyUI busy or queue unavailable")
                    except Exception:
                        LOGGER.warning("Model unload request skipped", exc_info=True)
            self._changed()

    # ---- helpers ----------------------------------------------------------
    def _job(self, job_id: str) -> Dict[str, Any]:
        job = next((j for j in self.jobs if j["id"] == job_id), None)
        if job is None:
            raise StoreError("任务不存在。")
        return job

    def _finish(self, job: Dict[str, Any], state: str, error: Optional[str], save: bool = True) -> None:
        job.update(state=state, error=error, finished_at=time.time())
        if save:
            self._save()

    def _save(self) -> None:
        needed = self._required_jobs()
        finished = [j for j in self.jobs if j["state"] in FINISHED and j["id"] not in needed]
        if len(finished) > KEEP_FINISHED:
            drop = {j["id"] for j in finished[:len(finished) - KEEP_FINISHED]}
            self.jobs = [j for j in self.jobs if j["id"] not in drop]
        self.store.save_jobs(self.jobs)

    def _required_jobs(self):
        return {dep for job in self.jobs if job["state"] in PENDING for dep in job.get("depends_on", [])}

    def _changed(self) -> None:
        try:
            self.notify({"paused": self.paused})
        except Exception:
            LOGGER.debug("[Director] notify failed", exc_info=True)
