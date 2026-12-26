"""Read the immutable generation recipe kept by Clip Bin for a director card."""
import json
import os

from ..refs.core import parse_document
from .store import StoreError


def recorded_model(meta, card):
    from .compose import valid_model_name
    saved = (card.get("settings", {}).get("first") or {}).get("base_model")
    if saved:
        return saved
    # Older clips: require a saved topology with one UNet and a first-pass record.
    structure = ((meta.get("stage_recipe") or {}).get("structure") or {}).get("nodes") or {}
    if not isinstance(structure, dict):
        return None
    loaders = [v[0] for v in structure.values() if isinstance(v,list) and v and v[0] in
               ("UNETLoader","CheckpointLoaderSimple","CheckpointLoader")]
    execution = meta.get("gen_meta") or {}
    first = execution.get("一采") if isinstance(execution,dict) else None
    value = first.get("model") if isinstance(first,dict) else None
    return value if loaders == ["UNETLoader"] and valid_model_name(value) else None


def recipe_fields(meta, card, kind, field):
    inputs = (meta.get("stage_recipe") or {}).get("inputs") or {}
    nodes = ((card.get("settings", {}).get("first") or {}).get("recipe_nodes") or {})
    if nodes.get(kind) in inputs:
        return inputs[nodes[kind]]
    # Old director cards predate recorded slot ids.
    matches = [values for values in inputs.values() if field in values]
    return matches[0] if len(matches) == 1 else {}


def recipe_prompt(meta, card):
    text = recipe_fields(meta, card, "prompt", "text").get("text")
    if not isinstance(text, str) or not text.strip():
        raise StoreError("来源卡缺少原提示词，无法按原提示词重新生成。")
    return text


def card_record(meta, card, roots=None):
    raw = recipe_fields(meta, card, "refs", "references").get("references") or {}
    raw = json.loads(raw) if isinstance(raw, str) else raw
    refs = parse_document(raw)
    for parsed, saved in zip(refs["videos"], raw.get("videos", [])):
        if saved.get("director_file"):
            parsed["file"] = saved["director_file"]
    numbered = {kind: [dict(row, number=i) for i, row in enumerate(
        (r for r in refs[kind] if not r["skip"]), 1)] for kind in ("images", "audios", "videos")}
    if roots is not None:
        from ..long_video.core.ref_media import resolve_media_path
        for kind, rows in numbered.items():
            for row in rows:
                entry = row.get("file") if kind == "videos" else row
                if not entry:
                    continue
                try:
                    resolve_media_path(roots, entry)
                    row["available"] = True
                except (OSError, ValueError, KeyError, TypeError) as exc:
                    row["available"] = False
                    if isinstance(exc, PermissionError):
                        row["unavailable_reason"] = "没有读取权限"
                    elif isinstance(exc, (KeyError, TypeError, UnicodeError)):
                        row["unavailable_reason"] = "路径记录无效"
                    else:
                        row["unavailable_reason"] = "文件或目录不可用"
    structure = (meta.get("stage_recipe") or {}).get("structure") or {}
    seeds = meta.get("seeds") or {}
    return {**card, "seed": meta["seed"] if meta.get("seed") is not None else card["seed"], "seeds": seeds,
            "stage_seeds": {k: str(v) for k, v in seeds.items() if v is not None},
            "actual_seed": str(meta["seed"]) if meta.get("seed") is not None else None,
            "base_model": recorded_model(meta,card), "execution": meta.get("gen_meta") or {},
            "workflow_digest": structure.get("digest"), "comparison": meta.get("stage_comparison"),
            "source_clip": meta.get("parent_clip_id") or card.get("parent"),
            "skipped": {k: [row for row in refs[k] if row["skip"]] for k in numbered},
            "prompt": recipe_fields(meta, card, "prompt", "text").get("text"), "references": numbered,
            "generation": recipe_fields(meta, card, "settings", "seconds"),
            "video_stats": meta.get("video_stats", {})}


def recorded_video_stats(directory, entry, stage, probe):
    """Read each actual archived file. Latent metadata is not video metadata."""
    variants = entry.get("variants") or {}
    files = {name: (variants.get(name) or {}).get("video_file") for name in ("一采", "二采")}
    if not variants:
        files["二采" if stage == "dual" else "一采"] = entry.get("video_file")
    result = {}
    for name, filename in files.items():
        if not filename or os.path.basename(filename) != filename:
            continue
        data = probe(os.path.join(directory, filename))
        if data and data.get("width") and data.get("height"):
            result[name] = {key: data.get(key) for key in ("width", "height", "frames", "frames_estimated")}
            result[name]["fps"] = data.get("fps") or None
            result[name]["duration"] = data.get("video_duration") or None
    return result


def media_versions(references, roots=None):
    """Detect replaced files without reading image/audio data into the queue."""
    if roots is None:
        from ..long_video.comfyui.ref_nodes import _media_roots
        roots = _media_roots()
    from ..long_video.core.ref_media import resolve_media_path
    versions = {}
    for kind in ("images", "audios"):
        for row in references.get(kind, []):
            if row.get("skip"):
                continue
            try:
                path = resolve_media_path(roots, row)
                stat = os.stat(path)
            except (OSError, ValueError) as exc:
                raise StoreError(f"参考素材无法读取：{row['filename']}，请检查素材库。") from exc
            key = "/".join((row["type"], row.get("subfolder", ""), row["filename"]))
            versions[key] = [stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns]
    return versions


def capture_video_paths(plan):
    """Store relative library paths in the Clip Bin recipe without opening the video."""
    node = plan["summary"]["recipe_nodes"]["refs"]
    if not node or plan["summary"]["action"] == "refine":
        return
    inputs = plan["graph"][node]["inputs"]
    raw = inputs.get("references") or "{}"
    doc = json.loads(raw) if isinstance(raw, str) else raw
    videos = [v for v in doc.get("videos", []) if not v.get("skip")]
    if not videos:
        return
    import folder_paths
    from ..refs.nodes import _check_key, _segment_record
    from ..long_video.comfyui import segment_store, uploaded_video_store
    for video in videos:
        project, index = video["project"], video["segment_id"]
        if video.get("source", "segments") == "uploads":
            path, info = uploaded_video_store.resolve_upload(project, index)
        else:
            info = _segment_record(segment_store, video)
            if not info:
                raise StoreError("裁切池中的参考视频已删除。")
            path = os.path.join(segment_store.get_project_dir(project, create=False), info["dir"],
                                info.get("mp4") or info["tensors_file"])
        _check_key(dict(video, key=video.get("key", "")), info, "视频")
        video["director_file"] = {"filename": os.path.basename(path), "type": "output",
            "subfolder": os.path.relpath(os.path.dirname(path), folder_paths.get_output_directory()).replace(os.sep, "/")}
    inputs["references"] = json.dumps(doc, ensure_ascii=False)


def replay_settings(board, shot, meta, card):
    """Restore this submitted card's literals on a private copy of the board."""
    shot["prompt"] = recipe_prompt(meta, card)
    shot.update(recipe_fields(meta, card, "settings", "seconds"))
    refs = recipe_fields(meta, card, "refs", "references")
    if "references" in refs:
        shot["references"] = parse_document(refs["references"])
    if meta.get("seed") is not None:
        shot["seed"] = meta["seed"]
    first = card["settings"].get("first", {})
    shot.update(first.get("continuation", {}))
    second = card["settings"].get("second") or card.get("planned_second", {})
    if "performance" in second:
        shot.pop("keep_video_refs", None)
        for key in ("keep_video_refs", "release_text_encoder"):
            board["defaults"].pop(key, None)
            value = second["performance"].get(key)
            if type(value) is bool:
                board["defaults"][key] = value
    model = recorded_model(meta,card)
    if model:
        shot["base_model"] = model
    if first.get("template_id"):
        board["template"] = first["template_id"]
    if "turbo" in first:
        board["turbo"] = first["turbo"]
    if (second.get("upscale") or first.get("upscale")) is not None:
        shot["upscale"] = second.get("upscale") or first["upscale"]
    for phase, values in (("first", first), ("second", second)):
        layers = values.get("loras")
        if layers is not None:
            board["loras"][phase] = layers["global"]
            shot["loras"][phase] = layers["segment"]
        if values.get("steps") is not None:
            shot["steps"][phase] = values["steps"]


def _audio_seconds(path):
    import wave
    try:
        with wave.open(os.fspath(path), "rb") as wav:
            return wav.getnframes() / wav.getframerate()
    except (wave.Error, EOFError):
        import av
        with av.open(path) as media:
            stream = media.streams.audio[0]
            if stream.duration is not None:
                return float(stream.duration * stream.time_base)
            return float(media.duration or 0) / av.time_base


def _reference_seconds(kind, row):
    if kind == "audio":
        from ..long_video.comfyui.ref_nodes import _media_roots
        from ..long_video.core.ref_media import resolve_media_path
        path = resolve_media_path(_media_roots(), row)
        total = _audio_seconds(path)
        remaining = total - float(row.get("start", 0))
        return min(remaining, float(row.get("duration") or remaining))
    from ..refs.nodes import _check_key, _segment_record
    from ..long_video.comfyui import segment_store, uploaded_video_store
    card = dict(row, source=row.get("source", "segments"), key=row.get("key", ""))
    if card["source"] == "uploads":
        _, info = uploaded_video_store.resolve_upload(card["project"], card["segment_id"])
    else:
        info = _segment_record(segment_store, card)
    if not info:
        raise StoreError("跟随的视频已移除，请重新选择")
    _check_key(card, info, "跟随视频")
    return float(info.get("duration_sec") or info["frames"] / info["fps"])


def apply_global_rules(shot, rules):
    """Only mutate the detached enqueue snapshot, never the editable shot."""
    shot.update(rules.get("picture", {}))
    ref = rules.get("ref_size", {})
    for key in ("megapixels", "upscale", "resampling"):
        if key in ref:
            shot["ref_" + key] = ref[key]
    rule = rules.get("duration")
    if not rule:
        return
    if "duration_override" in shot:
        shot.update(seconds=shot["duration_override"], follow_reference=False)
        return
    kind, index = rule["kind"], rule["slot"] - 1
    shot.update(seconds=rule["seconds"], follow_reference=False)
    if kind == "fixed":
        return
    rows = [r for r in (shot.get("references") or {}).get(kind + "s", []) if not r.get("skip")]
    if index >= len(rows):
        return
    try:
        seconds = _reference_seconds(kind, rows[index])
    except Exception as exc:
        raise StoreError("无法核实跟随素材的时长，请检查素材或切换为固定时长") from exc
    if not 0.2 <= seconds <= 150:
        raise StoreError("跟随时长超出 0.2 至 150 秒范围，请调整素材")
    # Only Video 1 supports the native decoded-tail cap.
    shot.update(seconds=seconds, follow_reference=kind == "video" and index == 0)
