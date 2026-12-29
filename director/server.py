"""HTTP routes for the director board under /amiaomiao_h3/director/."""
from __future__ import annotations

import asyncio
import logging
import os
import threading
import uuid
from typing import Any, Dict
from urllib.parse import urlsplit

from . import posters
from .client import ComfyClient
from .runner import Runner
from .store import Conflict, Store, StoreError, board_takes, template_info

LOGGER = logging.getLogger("amiaomiao_h3.director")
EVENT = "amiaomiao_h3/director/jobs"
MAX_BODY = 8_000_000
# The page lives beside the package, outside the Toolbox web/ folder: ComfyUI loads every
# .js under web/ into the canvas, and the director is a separate page.
APP_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app")


def cover_url(project, clip_id):
    """Automatic shelf poster. Explicit board covers take precedence."""
    from urllib.parse import urlencode
    from ..clipstream.clipbin.clip_bin_manager import _project_dir_for, sanitize_project_name
    folder = os.path.join(_project_dir_for(project), clip_id)
    for name in ("first_frame_二采.png", "first_frame_一采.png", "first_frame.png", "preview.png"):
        path = os.path.join(folder, name)
        if os.path.isfile(path):
            auto = posters.poster(project, _project_dir_for(project), clip_id, name)
            if auto:
                return auto
            stat = os.stat(path)
            sub = "/".join(("amiaomiao-h3-clips", sanitize_project_name(project), clip_id))
            return "/view?" + urlencode({"filename": name, "subfolder": sub, "type": "output",
                                          "v": f"{stat.st_mtime_ns}-{stat.st_size}"})
    return posters.poster(project, _project_dir_for(project), clip_id, "")


def load_clips(project: str, clip_ids=None) -> Dict[str, Dict[str, Any]]:
    from ..clipstream.clipbin.clip_bin_api import get_project_clips_api
    from ..clipstream.clipbin.clip_bin_manager import existing_project_dir
    if not project or clip_ids == set():
        return {}
    try:
        root = existing_project_dir(project)
    except FileNotFoundError:
        # A new project has no folder until its first card is saved.
        return {}
    data = get_project_clips_api(project, asset_kind="stage_all", clip_ids=clip_ids)
    for clip in data.get("clips") or []:
        if clip.get("video_file") and not (clip.get("thumbnail_url") or "").startswith("/amiaomiao_h3/director/poster?"):
            auto = posters.poster(project, root, clip["clip_id"], clip.get("thumbnail_file", ""), clip["video_file"])
            if auto:
                clip["thumbnail_url"] = auto
    return {c["clip_id"]: c for c in data.get("clips") or []}


def load_job_clips(project: str, clip_ids=None, *, video_stats=False) -> Dict[str, Dict[str, Any]]:
    """Queue planning needs the latent stage and revision, not video previews or duration probes."""
    from ..clipstream.clipbin.clip_bin_manager import existing_project_dir, load_project_index, stage_card_category
    if not project:
        return {}
    try:
        directory = existing_project_dir(project)
    except FileNotFoundError:
        return {}
    result = {}
    for card in load_project_index(project).get("clips", []):
        cid = card.get("clip_id") if isinstance(card, dict) else None
        if cid and (clip_ids is None or cid in clip_ids):
            stage = stage_card_category(os.path.join(directory, cid), card)
            if stage:
                parent = card.get("parent_clip_id")
                result[cid] = {"clip_stage": stage, "stage_revision": card.get("stage_revision"),
                               "director_prompts": card.get("director_prompts") or {},
                               "stage_recipe": card.get("stage_recipe"), "seed": card.get("seed"),
                               "seeds": card.get("seeds"), "parent_clip_id": parent if parent and parent.startswith("clip_") else None}
                result[cid]["refined_from"] = card.get("refined_from")
                result[cid]["can_refine_again"] = bool(stage == "dual" and not card.get("locked")
                    and card.get("stage_recipe") and card.get("stage_revision")
                    and os.path.isfile(os.path.join(directory, cid, "latent_一采.safetensors")))
                result[cid]["first_shape"] = ((card.get("variants") or {}).get("一采") or {}).get("video_shape")
                result[cid]["second_shape"] = ((card.get("variants") or {}).get("二采") or {}).get("video_shape")
                result[cid]["gen_meta"] = card.get("gen_meta")
                if video_stats:
                    result[cid]["stage_comparison"] = card.get("stage_comparison")
                    from ..clipstream.clipbin.long_builder import probe_video_streams
                    from .records import recorded_video_stats
                    result[cid]["video_stats"] = recorded_video_stats(os.path.join(directory, cid), card, stage, probe_video_streams)
    return result


def _local_url(server) -> str:
    from comfy.cli_args import args
    host = str(getattr(server, "address", None) or args.listen or "127.0.0.1").split(",")[0].strip()
    if host in ("0.0.0.0", "::", ""):
        host = "127.0.0.1"
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    scheme = "https" if args.tls_keyfile and args.tls_certfile else "http"
    return f"{scheme}://{host}:{getattr(server, 'port', None) or args.port}"


def _export_clips(project, finals, *, draft=False):
    from ..clipstream.clipbin.long_builder import JOIN_COPY, VARIANT_ONLY_UP, VARIANT_ONLY_FIRST, build_long_video
    return build_long_video(project, selected_clip_ids=finals, variant_policy=VARIANT_ONLY_FIRST if draft else VARIANT_ONLY_UP, join_mode=JOIN_COPY,
                            output_name=("director_draft_" if draft else "director_") + uuid.uuid4().hex[:12] + ".mp4")


def export_selection(board, options):
    """Resolve this screening's choices on a copy, never change generation lineage."""
    if "selection" not in options:
        return board
    items = options["selection"]
    if not isinstance(items, list) or len(items) != len(board["shots"]):
        raise Conflict("段落已变化，请重新打开成片预览。")
    shots = []
    for shot, item in zip(board["shots"], items):
        if (not isinstance(item, dict) or item.get("shot") != shot["id"]
                or item.get("original", False) != shot["take"] or "clip" not in item):
            raise Conflict("正片或顺序已变化，请重新打开成片预览。")
        cid = item["clip"]
        if cid is not None:
            card = board["cards"].get(cid) if isinstance(cid, str) and cid else None
            if not card or card.get("shot") != shot["id"]:
                raise Conflict("所选版本已不存在或不属于这一段，请重新选版。")
        elif shot["take"]:
            raise Conflict("不能遗漏已有正片的段落。")
        shots.append(dict(shot, take=cid))
    return dict(board, shots=shots)


def export_board(board, clips, options, builder=_export_clips):
    finals, drafts = [], []
    for shot in board["shots"]:
        cid = shot["take"]
        if not cid:
            continue
        stage = clips.get(cid, {}).get("clip_stage")
        if stage == "draft":
            drafts.append({"shot": shot["id"], "clip_id": cid, "title": shot["title"]})
        elif stage == "dual":
            finals.append(cid)
        else:
            raise StoreError(f"「{shot['title'] or shot['id']}」缺少可导出的正片。")
    result = {"drafts": drafts, "clips": finals, "file": None}
    if options.get("variant") == "draft":
        if finals or not drafts:
            raise Conflict("当前路线已变化，请重新打开成片预览")
        result["clips"] = [item["clip_id"] for item in drafts]
        if options.get("preview") is not True:
            result["file"] = builder(board["project"], result["clips"], draft=True)
        return result
    if options.get("preview") is True or (drafts and options.get("skip_drafts") is not True):
        return result
    if not finals:
        raise StoreError("没有可导出的精修正片。")
    result["file"] = builder(board["project"], finals)
    return result


def register_director_routes():
    from aiohttp import web
    from server import PromptServer
    server = PromptServer.instance
    if getattr(server, "_amiaomiao_h3_director_routes", False):
        return
    server._amiaomiao_h3_director_routes = True

    store = Store(legacy_clips=load_job_clips, cover_url=cover_url)
    state: Dict[str, Runner] = {}
    init_lock = threading.Lock()

    def api_prefix():
        # Check after ComfyUI has mounted its routes, including on older hosts.
        return "/api" if any(getattr(r, "canonical", None) == "/api/amiaomiao_h3/director/boards"
                             for r in server.app.router.resources()) else ""

    def runner() -> Runner:
        # Created lazily: the server's address and port are only known after startup.
        with init_lock:
            if "runner" not in state:
                def notify(payload):
                    server.send_sync(EVENT, payload)
                queue = getattr(server, "prompt_queue", None)
                client = ComfyClient(_local_url(server) + api_prefix(), queue_snapshot=getattr(queue, "get_current_queue_volatile", None), prompt_queue=queue)
                from .records import media_versions
                state["runner"] = Runner(store, client, load_job_clips, notify, load_selected=load_job_clips,
                                         media_versions=media_versions, model_available=model_available)
                state["runner"].start()
            return state["runner"]

    def ok(data, status=200):
        # Snapshots are local queue data, including the complete template and prompt.
        if isinstance(data, dict):
            data = dict(data)
            if "jobs" in data:
                data["jobs"] = [{k: v for k, v in j.items() if k not in ("_inputs", "_receipt")} for j in data["jobs"]]
            if "job" in data:
                data["job"] = {k: v for k, v in data["job"].items() if k not in ("_inputs", "_receipt")}
            if isinstance(data.get("board"), dict) and "pending_jobs" in data["board"]:
                data["board"] = {k: v for k, v in data["board"].items() if k != "pending_jobs"}
        return web.json_response(data, status=status, headers={"Cache-Control": "no-store"})

    def fail(message, status=400):
        return web.json_response({"error": message}, status=status, headers={"Cache-Control": "no-store"})

    async def body(request) -> Dict[str, Any]:
        origin = request.headers.get("Origin") or request.headers.get("Referer") or ""
        if request.headers.get("Sec-Fetch-Site") == "cross-site" or not origin or \
                urlsplit(origin).netloc.lower() != request.host.lower():
            raise web.HTTPForbidden(text="不接受跨站请求。")
        if request.content_type != "application/json":
            raise web.HTTPUnsupportedMediaType(text="需要 JSON。")
        if request.content_length and request.content_length > MAX_BODY:
            raise web.HTTPRequestEntityTooLarge(max_size=MAX_BODY, actual_size=request.content_length)
        data = await request.json()
        if not isinstance(data, dict):
            raise StoreError("请求必须是对象。")
        return data

    def guarded(handler):
        async def wrapper(request):
            try:
                return await handler(request)
            except Conflict as exc:
                return fail(str(exc), 409)
            except StoreError as exc:
                return fail(str(exc))
            except (ValueError, TypeError, KeyError) as exc:
                return fail(f"请求格式错误：{exc}")
            except OSError:
                LOGGER.exception("[Director] disk error")
                return fail("读写导演台文件失败：没有权限或文件被占用。", 409)
        return wrapper

    routes = server.routes
    base = "/amiaomiao_h3/director"

    def reference_sources():
        import folder_paths
        output = folder_paths.get_output_directory()
        def snapshot():
            return server.prompt_queue.get_current_queue_volatile()
        return dict(clip_roots=[os.path.join(output, folder) for folder in
                                ("amiaomiao-h3-clips", "amiaomiao-h3-legacy-disabled")], queue=snapshot)

    @routes.post(base + "/reference-change")
    @guarded
    async def reference_change(request):
        from .recovery import change
        from ..long_video.comfyui import ref_presets
        data = await body(request)
        return ok(await asyncio.to_thread(change, data, store.root, ref_presets, **reference_sources()))

    @routes.post(base + "/reference-duplicates")
    @guarded
    async def reference_duplicates(request):
        from .recovery import duplicates
        from ..long_video.comfyui import ref_presets
        return ok(await asyncio.to_thread(duplicates, await body(request), store.root, ref_presets))

    @routes.post(base + "/reference-impact")
    @guarded
    async def reference_impact(request):
        from .impact import preview
        from ..long_video.comfyui import ref_presets
        data = await body(request)
        return ok(await asyncio.to_thread(preview, data, store.root, ref_presets, **reference_sources()))

    poster_slots = asyncio.Semaphore(2)

    @routes.get(base + "/poster")
    async def video_poster(request):
        from ..clipstream.clipbin.clip_bin_manager import existing_project_dir
        q = request.query

        def fetch():
            root = existing_project_dir(q["project"])
            return posters.read(root, q["cid"], q["name"], q["v"])

        try:
            async with poster_slots:
                image = await asyncio.to_thread(fetch)
        except Exception:
            LOGGER.debug("Director poster unavailable", exc_info=True)
            image = None
        if not image:
            raise web.HTTPNotFound(headers={"Cache-Control": "no-store"})
        if isinstance(image, str):
            return web.FileResponse(image, headers={"Cache-Control": "no-store"})
        return web.Response(body=image, content_type="image/jpeg",
                            headers={"Cache-Control": "private, max-age=86400"})

    @routes.get(base + "/boards")
    @guarded
    async def list_boards(request):
        return ok({"boards": await asyncio.to_thread(store.list_boards)})

    @routes.post(base + "/clip-import")
    @guarded
    async def import_preview(request):
        from .transfer import preview
        project = (await body(request)).get("project")
        return ok(await asyncio.to_thread(preview, store.root, project))

    @routes.post(base + "/boards")
    @guarded
    async def create_board(request):
        data = await body(request)
        return ok({"board": await asyncio.to_thread(store.create_board, data.get("board") or {})})

    @routes.get(base + "/boards/{board_id}")
    @guarded
    async def get_board(request):
        board_id = request.match_info["board_id"]
        board = await asyncio.to_thread(store.load_board, board_id)
        takes = board_takes(board)
        media = request.rel_url.query.get("media", "all")
        if media not in ("all", "board", "none"):
            raise StoreError("未知的素材范围。")
        clips = {} if media == "none" else await asyncio.to_thread(load_clips, board.get("project", ""),
                                                            set(board["cards"]) if media == "board" else None)
        settings = {cid: c["settings"] for cid, c in board["cards"].items()}
        return ok({"board": board, "takes": takes, "clips": clips, "card_settings": settings,
                   "media_checked": media != "none"})

    @routes.put(base + "/boards/{board_id}")
    @guarded
    async def save_board(request):
        data = await body(request)
        board = await asyncio.to_thread(store.save_board, request.match_info["board_id"],
                                        data.get("board") or {}, data.get("revision"))
        return ok({"board": board})

    @routes.post(base + "/boards/{board_id}/delete")
    @guarded
    async def delete_board(request):
        data = await body(request)
        await asyncio.to_thread(lambda: runner().delete_board(request.match_info["board_id"], data.get("confirm")))
        return ok({"deleted": True})

    @routes.post(base + "/boards/{board_id}/line")
    @guarded
    async def select_line(request):
        data = await body(request)
        return ok(await asyncio.to_thread(lambda: runner().select_line(request.match_info["board_id"],
                           data["clip_id"], data["mode"], data.get("revision"))))

    @routes.post(base + "/boards/{board_id}/cards/{clip_id}/delete")
    @guarded
    async def delete_card(request):
        data = await body(request)
        from ..clipstream.clipbin.clip_bin_manager import ClipLockedError, delete_clip_asset
        board_id, cid = request.match_info["board_id"], request.match_info["clip_id"]
        def run():
            b = store.load_board(board_id)
            if cid not in b["cards"]:
                raise StoreError("这张卡已经不在剧集里了。")
            if any(j["board"] == board_id and cid in (j.get("refine_take"), j.get("source_clip"))
                   and j["state"] in ("waiting", "submitting", "queued", "running", "unconfirmed") for j in runner().jobs):
                raise StoreError("队列里还有任务要用这张卡，请先取消或等它们结束。")
            if data.get("revision") != b.get("edit_revision", b["revision"]):
                raise Conflict("剧集已在别的窗口里修改过，请刷新后再删。")
            try:
                if b["cards"][cid].get("imported"):
                    raise StoreError("导入版本引用原项目，不能删除源文件。")
                delete_clip_asset(b["project"], cid)
            except ClipLockedError as exc:
                raise StoreError(str(exc))
            return store.remove_card(board_id, cid, data.get("revision"))
        board = await asyncio.to_thread(run)
        server.send_sync("amiaomiao_h3/clip_bin/changed", {"project": board["project"], "deleted_id": cid})
        return ok({"board": board})

    @routes.post(base + "/boards/{board_id}/cards/{clip_id}/tiny-preview")
    @guarded
    async def tiny_preview(request):
        await body(request)
        from . import tiny_preview as tiny
        def run():
            board = store.load_board(request.match_info["board_id"])
            return tiny.render(tiny.source(board, request.match_info["clip_id"]), server.prompt_queue)
        try:
            video = await asyncio.to_thread(run)
        except (StoreError, ValueError, OSError):
            raise
        except Exception:
            LOGGER.exception("[Director] tiny preview failed")
            return fail("轻量解码失败，请检查模型、显存和 FFmpeg。", 500)
        return web.Response(body=video, content_type="video/mp4", headers={"Cache-Control": "no-store"})

    @routes.get(base + "/boards/{board_id}/cards/{clip_id}")
    @guarded
    async def record(request):
        from .records import card_record
        def read():
            b = store.load_board(request.match_info["board_id"])
            cid = request.match_info["clip_id"]
            card = b["cards"].get(cid)
            if card is None:
                raise StoreError("剧集中没有这张卡。")
            meta = load_job_clips(b["project"], {cid}, video_stats=True).get(cid)
            if meta is None:
                return None
            from ..long_video.comfyui.ref_nodes import _media_roots
            return card_record(meta, card, roots=_media_roots())
        result = await asyncio.to_thread(read)
        if result is None:
            return web.json_response({"error": "Clip Bin 中的原始片段已不可用。", "code": "clip_missing"},
                                     status=404, headers={"Cache-Control": "no-store"})
        return ok(result)

    @routes.post(base + "/boards/{board_id}/export/open-folder")
    @guarded
    async def open_export_folder(request):
        from ..clipstream.clipbin.local_folder import open_local_folder
        from ..clipstream.clipbin.long_builder import get_long_dir

        await body(request)
        board = await asyncio.to_thread(store.load_board, request.match_info["board_id"])
        try:
            folder = await asyncio.to_thread(get_long_dir, board["project"])
            await asyncio.to_thread(open_local_folder, folder)
        except RuntimeError as exc:
            return fail(str(exc), 501)
        return ok({"opened": True})

    @routes.post(base + "/boards/{board_id}/export")
    @guarded
    async def export(request):
        data = await body(request)
        def build():
            b = store.load_board(request.match_info["board_id"])
            # Same revision the page edits against: a generation finishing in between does
            # not move the covers, so it is not a reason to refuse the export.
            if b.get("edit_revision", b["revision"]) != data.get("revision"):
                raise Conflict("正片线已改变，请刷新导出清单。")
            selected = export_selection(b, data)
            ids = {s["take"] for s in selected["shots"] if s["take"]}
            clips = load_job_clips(b["project"], ids)
            if "selection" in data:
                for shot, item in zip(selected["shots"], data["selection"]):
                    cid = shot["take"]
                    if cid and clips.get(cid, {}).get("clip_stage") != item.get("stage"):
                        raise Conflict("所选版本已变化或不可用，请重新打开成片预览。")
            return export_board(selected, clips, data)
        return ok(await asyncio.to_thread(build))

    def model_available(name):
        import folder_paths
        from .compose import valid_model_name
        return (valid_model_name(name) and name in folder_paths.get_filename_list("diffusion_models")
                and bool(folder_paths.get_full_path("diffusion_models",name)))

    def model_names():
        import folder_paths
        from .compose import valid_model_name
        return [n for n in folder_paths.get_filename_list("diffusion_models")
                if valid_model_name(n) and folder_paths.get_full_path("diffusion_models", n)]

    @routes.get(base + "/base-models")
    @guarded
    async def list_base_models(request):
        return ok({"models": await asyncio.to_thread(model_names)})

    @routes.get(base + "/templates")
    @guarded
    async def list_templates(request):
        return ok({"templates": await asyncio.to_thread(store.list_templates)})

    @routes.post(base + "/templates")
    @guarded
    async def save_template(request):
        data = await body(request)
        result = await asyncio.to_thread(store.save_template, data.get("name"), data.get("prompt"), data.get("workflow"))
        return ok(result)

    @routes.get(base + "/templates/{name}")
    @guarded
    async def get_template(request):
        data = await asyncio.to_thread(store.load_template, request.match_info["name"])
        return ok(template_info(request.match_info["name"], data))

    @routes.post(base + "/templates/{name}/rename")
    @guarded
    async def rename_template(request):
        data = await body(request)
        return ok(await asyncio.to_thread(store.rename_template, request.match_info["name"], data["name"]))

    @routes.post(base + "/templates/{name}/delete")
    @guarded
    async def delete_template(request):
        data = await body(request)
        await asyncio.to_thread(store.delete_template, request.match_info["name"], data.get("confirm") is True)
        return ok({"deleted": True})

    @routes.get(base + "/jobs")
    @guarded
    async def list_jobs(request):
        board_id = request.rel_url.query.get("board") or None
        return ok(await asyncio.to_thread(lambda: runner().snapshot(board_id)))

    @routes.post(base + "/jobs")
    @guarded
    async def enqueue(request):
        data = await body(request)
        shots = data.get("shots")
        if data.get("batch") is True:
            if shots is not None and (not isinstance(shots, list) or not all(isinstance(s, str) for s in shots)):
                raise StoreError("批量任务的 shots 必须是段落 id 列表。")
            for flag in ("preview", "redo"):
                if flag in data and not isinstance(data[flag], bool):
                    raise StoreError(f"{flag} 必须是布尔值。")
            if data.get("action") == "refine":
                if data.get("redo"):
                    raise StoreError("补精修不能重新生成草稿。")
                return ok(await asyncio.to_thread(
                    runner().refine_chain, data.get("board"), shots, data.get("clip_id"),
                    data.get("preview", False), data.get("revision"), data.get("expected"), data.get("seed")))
            return ok(await asyncio.to_thread(lambda: runner().batch(data.get("board"), shots, data.get("action"),
                                                                     data.get("redo", False), data.get("preview", False),
                                                                     data.get("revision"))))
        if not isinstance(shots, list) or not shots:
            raise StoreError("请选择至少一段。")
        seed = data.get("seed")
        jobs = await asyncio.to_thread(lambda: runner().enqueue(data.get("board"), [str(s) for s in shots],
                                       data.get("action"), None if seed in (None, "") else int(seed), data.get("clip_id"),
                                       data.get("revision")))
        return ok({"jobs": jobs})

    @routes.post(base + "/jobs/cancel-batch")
    @guarded
    async def cancel_batch(request):
        data = await body(request)
        return ok(await asyncio.to_thread(runner().cancel_batch, data.get("board"),
                                          data.get("ids"), data.get("include_active")))

    @routes.post(base + "/jobs/{job_id}/cancel")
    @guarded
    async def cancel(request):
        await body(request)
        return ok({"job": await asyncio.to_thread(runner().cancel, request.match_info["job_id"])})

    @routes.post(base + "/jobs/{job_id}/release")
    @guarded
    async def release(request):
        await body(request)
        await asyncio.to_thread(runner().release, request.match_info["job_id"])
        return ok({"released": True})

    @routes.post(base + "/jobs/{job_id}/recheck")
    @guarded
    async def recheck(request):
        await body(request)
        await asyncio.to_thread(runner().recheck, request.match_info["job_id"])
        return ok({"checking": True})

    @routes.post(base + "/jobs/{job_id}/retry")
    @guarded
    async def retry(request):
        await body(request)
        return ok({"jobs": await asyncio.to_thread(runner().retry, request.match_info["job_id"])})

    @routes.post(base + "/jobs/clear")
    @guarded
    async def clear(request):
        data = await body(request)
        return ok({"removed": await asyncio.to_thread(runner().clear_finished, data.get("board") or None)})

    @routes.get(base + "/runner")
    @guarded
    async def runner_state(request):
        return ok(await asyncio.to_thread(lambda: runner().connection()))

    @routes.post(base + "/runner")
    @guarded
    async def pause(request):
        data = await body(request)
        await asyncio.to_thread(lambda: runner().set_paused(bool(data.get("paused"))))
        return ok({"paused": bool(data.get("paused"))})

    @routes.get(base + "/app")
    async def app_root(request):
        raise web.HTTPFound(str(request.rel_url.with_path(api_prefix() + base + "/app/").with_query(request.query)))

    @routes.get(base + "/app/{path:.*}")
    async def app_file(request):
        rel = request.match_info["path"] or "index.html"
        if rel == "index.html" and request.path.startswith(base + "/") and api_prefix():
            raise web.HTTPFound("/api" + str(request.rel_url))
        path = os.path.normpath(os.path.join(APP_DIR, rel))
        if not path.startswith(APP_DIR + os.sep) or not os.path.isfile(path):
            raise web.HTTPNotFound()
        return web.FileResponse(path, headers={"Cache-Control": "no-cache"})

    from .remote import install as install_remote
    install_remote(routes, server.app, lambda: _local_url(server) + api_prefix())

    # Start the runner once the event loop is serving, so a restart marks stale jobs promptly.
    async def on_startup(app):
        asyncio.get_running_loop().call_later(2, lambda: asyncio.ensure_future(asyncio.to_thread(runner)))
    server.app.on_startup.append(on_startup)
