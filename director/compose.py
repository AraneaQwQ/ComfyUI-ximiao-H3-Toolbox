"""Turn one director-board shot into a ComfyUI API graph.

Pure functions only: no ComfyUI import, no disk, no network. The caller passes the
template graph, the board, the shot and the project's Clip Bin cards. All generation
rules (draft / second pass / continuation checks) stay in clip_stage.route_submission;
this module only fills the inputs the user would otherwise set on the canvas.
"""
from __future__ import annotations

import copy
import json
import math
import random
import re
from typing import Any, Dict, List, Optional

PROMPT = "AmiaomiaoH3_Prompt"
SETTINGS = "AmiaomiaoH3_GenerationSettings"
PICKERS = ("AmiaomiaoH3_MiniMaxClipStagePicker", "AmiaomiaoH3_MiniMaxClipStagePickerMotionV2")
SAVER = "AmiaomiaoH3_MiniMaxClipStageSaver"
REFS = "AmiaomiaoH3_ReferenceHub"
NOISE = "RandomNoise"
PREVIEW = "ModelPreviewOverrideKJ"
SAMPLERS = {"SamplerCustomAdvanced", "SamplerCustom", "KSampler", "KSamplerAdvanced"}
CONTEXT_KEYS = ("context_length", "enable_audio_context", "audio_context_length")

MODE_NEW = "全新段落"
MODE_CONTINUE = "接续前段"
FLOW_DUAL = "双采"
FLOW_SINGLE = "单采"
ACTIONS = ("draft", "full", "refine")
SETTING_KEYS = ("seconds", "ratio", "orientation", "megapixels", "upscale", "custom_width", "custom_height")
SEED_MAX = 2 ** 50


class ComposeError(ValueError):
    """A readable reason the shot cannot be submitted yet."""


def _is_link(value: Any) -> bool:
    return isinstance(value, list) and len(value) == 2 and isinstance(value[0], str)


def _one(graph: Dict[str, Any], types, label: str, required: bool = True) -> Optional[str]:
    types = (types,) if isinstance(types, str) else tuple(types)
    ids = [nid for nid, node in graph.items() if isinstance(node, dict) and node.get("class_type") in types]
    if len(ids) > 1:
        raise ComposeError(f"工作流里有 {len(ids)} 个「{label}」，导演台只能控制一个。请删掉多余的再导出 API。")
    if not ids:
        if required:
            raise ComposeError(f"工作流里没有「{label}」节点。")
        return None
    return ids[0]


def _sampling_graph(graph, saver):
    """Ignore unrelated output branches when determining sampler phases."""
    active, stack = {}, [saver]
    while stack:
        nid = stack.pop()
        if nid in active or nid not in graph:
            continue
        active[nid] = graph[nid]
        stack.extend(v[0] for v in graph[nid]["inputs"].values() if _is_link(v))
    return active


def valid_model_name(name):
    return (isinstance(name, str) and 0 < len(name) <= 1024 and name == name.strip()
            and not any(ord(ch)<32 or ch==":" for ch in name)
            and all(x not in ("", ".", "..") for x in name.replace("\\","/").split("/")))


def model_slot(graph, saver):
    """Resolve only proven model paths. Never search arbitrary upstream inputs."""
    active = _sampling_graph(graph, saver)
    ports = {k: "model" for k in ("BasicGuider", "ModelPreviewOverrideKJ",
             "BlockSparseAttention", "MiniMaxH3HeadGroupQKV", "ModelAttentionBackend",
             "MiniMaxH3SigmaShift", "LoraLoaderModelOnly", "Power Lora Loader (rgthree)")}
    ports["ReservedVRAMSetter"] = "anything"
    roots = set()
    for node in active.values():
        kind = node["class_type"]
        if kind not in SAMPLERS:
            continue
        guider = kind == "SamplerCustomAdvanced"
        edge = node["inputs"].get("guider" if guider else "model")
        seen = set()
        while True:
            if not _is_link(edge) or type(edge[1]) is not int or edge[1] != 0:
                return None
            key = edge[0]
            if key not in active or key in seen:
                return None
            seen.add(key)
            src = active[key]
            kind = src["class_type"]
            if guider != (kind == "BasicGuider"):
                return None
            guider = False
            if kind == "UNETLoader":
                if not valid_model_name(src["inputs"].get("unet_name")):
                    return None
                roots.add(key)
                break
            if kind not in ports:
                return None
            edge = src["inputs"].get(ports[kind])
    return next(iter(roots)) if len(roots)==1 else None


def resolve_model(graph, board, shot, saver):
    key = model_slot(graph, saver)
    value = shot.get("base_model") or board.get("defaults", {}).get("base_model")
    if value and (not key or not valid_model_name(value)):
        raise ComposeError("当前工作流无法安全切换基础模型，请恢复跟随工作流。")
    return key, value or (graph[key]["inputs"]["unet_name"] if key else None)


def _seed_targets(graph, samplers, warnings):
    """A single seed control must cover all samplers without changing other consumers."""
    consumers = {}
    for nid, node in graph.items():
        for key, link in node["inputs"].items():
            if _is_link(link):
                consumers.setdefault(link[0], set()).add((nid, key))
    targets, noises = {}, set()
    for nid in samplers:
        link = graph[nid]["inputs"].get("noise")
        if not _is_link(link) or link[1] != 0 or graph.get(link[0], {}).get("class_type") != NOISE:
            warnings.append(f"采样器 #{nid} 的噪声源无法识别，种子沿用工作流。")
            return {}
        noises.add(link[0])
    allowed = {(nid, "noise") for nid in samplers}
    allowed.update((nid, "noise_seed") for nid in noises)
    for nid in sorted(noises):
        value = graph[nid]["inputs"].get("noise_seed")
        source, key = nid, "noise_seed"
        if _is_link(value):
            source = value[0]
            node = graph.get(source, {})
            key = {"Seed (rgthree)": "seed", "PrimitiveInt": "value"}.get(node.get("class_type"))
            value = node.get("inputs", {}).get(key) if value[1] == 0 else None
        if type(value) is not int:
            warnings.append(f"噪声 #{nid} 的种子源 #{source} 无法直接设置，沿用工作流。")
            return {}
        for origin in (nid, source):
            extra = consumers.get(origin, set()) - allowed
            if extra:
                dest, field = sorted(extra)[0]
                warnings.append(f"#{origin} 同时连接 #{dest}.{field}，种子沿用工作流。")
                return {}
        targets[source] = key
    return targets


def _preview_slots(graph, sigmas):
    previews = [nid for nid, node in graph.items() if node["class_type"] == PREVIEW]
    samplers = {nid: node["inputs"] for nid, node in graph.items() if node["class_type"] in SAMPLERS}

    def model_preview(inputs):
        link = inputs.get("model") or inputs.get("guider")
        seen = set()
        while _is_link(link) and link[0] in graph and link[0] not in seen:
            nid = link[0]
            if nid in previews:
                return nid
            seen.add(nid)
            link = graph[nid]["inputs"].get("model")
        return None

    def upstream_sampler(inputs):
        link = inputs.get("latent_image")
        stack, seen = [link[0]] if _is_link(link) else [], set()
        while stack:
            nid = stack.pop()
            if nid in samplers:
                return True
            if nid in seen or nid not in graph:
                continue
            seen.add(nid)
            stack.extend(v[0] for v in graph[nid]["inputs"].values() if _is_link(v))
        return False

    chained = {nid: upstream_sampler(inputs) for nid, inputs in samplers.items()} if len(samplers) == 2 else {}
    by_sampler, by_preview = {}, {}
    for nid, inputs in samplers.items():
        link = inputs.get("sigmas")
        if sigmas and _is_link(link) and link[0] == sigmas and link[1] in (0, 1):
            phase = link[1] + 1
        elif len(samplers) == 1:
            phase = 1
        elif len(set(chained.values())) == 2:
            phase = 2 if chained[nid] else 1
        else:
            continue
        by_sampler[nid] = phase
        if preview := model_preview(inputs):
            phases = by_preview.setdefault(preview, [])
            if phase not in phases:
                phases.append(phase)
    return previews, by_sampler, by_preview


def performance_slots(graph, phases):
    """Limit edits to the second sampler's conditioning path."""
    second = [key for key, phase in phases.items() if phase == 2]
    if len(second) != 1 or 1 not in phases.values():
        return {}
    def upstream(node, field, kind, output=0):
        link = graph.get(node, {}).get("inputs", {}).get(field)
        if _is_link(link) and link[1] == output and graph.get(link[0], {}).get("class_type") == kind:
            return link[0]
    guide = upstream(second[0], "guider", "BasicGuider")
    release = upstream(guide, "conditioning", "AmiaomiaoH3_ReleaseTextEncoder")
    prep = upstream(release or guide, "pass_through" if release else "conditioning",
                    "AmiaomiaoH3_SecondPassPrepare", 1)
    if not prep:
        return {}
    result = {}
    for key, node, field in (("keep_video_refs", prep, "keep_video_refs"),
                              ("release_text_encoder", release, "enabled")):
        if not node:
            continue
        # Older API exports may omit the widget. Match SecondPassPrepare's default.
        value = graph[node]["inputs"].get(field, True if key == "keep_video_refs" else None)
        source = upstream(node, field, "easy boolean")
        if source:
            value = graph[source]["inputs"].get("value")
        if type(value) is bool:
            result[key] = {"node": node, "field": field, "default": value}
            if source and sum(_is_link(v) and v[0] == source for n in graph.values()
                              for v in n["inputs"].values()) == 1:
                result[key]["source"] = source
    return result


def apply_performance(graph, slots, defaults, shot):
    values = {}
    for key, target in slots.get("performance", {}).items():
        value = defaults.get(key, target["default"])
        if key == "keep_video_refs":
            value = shot.get(key, value)
        if type(value) is not bool:
            raise ComposeError("二采性能设置必须是开关值")
        values[key] = value
        if value != target["default"]:
            if "source" in target:
                graph[target["source"]]["inputs"]["value"] = value
            else:
                graph[target["node"]]["inputs"][target["field"]] = value
    return values


def cleanup_tail(graph, saver):
    """Only bypass a unique EasyUse pair attached to the saved final video."""
    video = graph[saver]['inputs'].get('video')
    if not _is_link(video) or video[1] != 0 or graph.get(video[0], {}).get('class_type') != 'VideoCombineV2':
        return None
    def unique(kind):
        ids = [k for k, n in graph.items() if n.get('class_type') == kind]
        return ids[0] if len(ids) == 1 else None

    clean, clear = unique('easy cleanGpuUsed'), unique('easy clearCacheAll')
    if not clean or not clear or graph[clean]['inputs'] != {'anything': video} or graph[clear]['inputs'] != {'anything': [clean, 0]}:
        return None
    for key, node in graph.items():
        for field, link in node['inputs'].items():
            if not _is_link(link) or link[0] not in (clean, clear):
                continue
            if key == clear or (node['class_type'] == 'easy showAnything' and field == 'anything' and link == [clear, 0]):
                continue
            return None
    return clean, clear


def find_slots(graph: Dict[str, Any]) -> Dict[str, Any]:
    """Locate every input the board controls; raises ComposeError when the template does not fit."""
    if not isinstance(graph, dict) or not graph:
        raise ComposeError("这不是 API 格式的工作流。")
    if isinstance(graph.get("nodes"), list):
        raise ComposeError("这是画布格式的工作流，请在 ComfyUI 菜单里用「导出 (API)」重新导出。")
    for nid, node in graph.items():
        if not isinstance(node, dict) or "class_type" not in node or not isinstance(node.get("inputs"), dict):
            raise ComposeError(f"节点 {nid} 不是 API 格式（缺 class_type 或 inputs）。")
    slots = {
        "prompt": _one(graph, PROMPT, "H3 提示词"),
        "settings": _one(graph, SETTINGS, "H3 生成设置"),
        "picker": _one(graph, PICKERS, "H3 片段选择 v2"),
        "saver": _one(graph, SAVER, "H3 片段保存 v2"),
        "refs": _one(graph, REFS, "H3 参考素材", required=False),
    }
    candidates = [nid for nid, node in graph.items() if node["class_type"] == "LoraLoaderModelOnly"
                  and ("加速" in str((node.get("_meta") or {}).get("title", ""))
                       or "turbo" in str(node["inputs"].get("lora_name", "")).casefold())]
    if len(candidates) > 1:
        raise ComposeError("工作流里有多个加速 LoRA，无法确定要控制哪一个。")
    slots["turbo"] = candidates[0] if candidates else None
    slots["steps"] = _one(graph, "AmiaomiaoH3_TwoPassSigmas", "H3 两采 Sigma", False)
    active = _sampling_graph(graph, slots["saver"])
    samplers = [nid for nid, node in active.items() if node["class_type"] in SAMPLERS]
    previews, sampler_phases, preview_phases = _preview_slots(active, slots["steps"])
    previews.extend(k for k, v in graph.items() if k not in active and v["class_type"] == PREVIEW)
    slots.update(preview=next(iter(preview_phases), None),
                 preview_phases=preview_phases, sampler_phases=sampler_phases)
    for phase, title in (("first", "一采lora"), ("second", "二采lora")):
        loaders = {nid: node for nid, node in graph.items()
                   if str((node.get("_meta") or {}).get("title", "")).strip().casefold() == title}
        slots[phase + "_loras"] = _one(loaders, "Power Lora Loader (rgthree)", title, False)
    if _is_link(graph[slots["prompt"]]["inputs"].get("text")):
        raise ComposeError("「H3 提示词」的文本连着别的节点，导演台无法填写。请改成直接输入。")
    warnings = []
    for nid, node in active.items():
        if node["class_type"] != "AmiaomiaoH3_SecondPassPrepare":
            continue
        fields = node["inputs"]
        if "keep_video_refs" not in fields:
            warnings.append(f"二采准备 #{nid} 缺少 keep_video_refs，默认保留参考视频，已有二采设置优先。")
        else:
            value = fields["keep_video_refs"]
            if not isinstance(value, bool) and not (_is_link(value) and value[0] in graph
                                                    and type(value[1]) is int and value[1] >= 0):
                raise ComposeError(f"二采准备 #{nid} 的 keep_video_refs（保留参考视频）值或连线无效，请检查开关并重新导出 API 工作流。")
    targets = _seed_targets(graph, samplers, warnings)
    slots["seeds"] = len(targets)
    slots["seed_targets"] = targets
    phases = set(sampler_phases.values())
    mode = {1: "single", 2: "dual"}.get(len(samplers)) if len(phases) == len(samplers) else None
    if not mode:
        warnings.append("无法确认采样阶段，请检查保存节点 #" + slots["saver"] + " 的上游连线。")
    mapped = {p for values in preview_phases.values() for p in values}
    unknown = set(previews) - preview_phases.keys()
    if unknown or (previews and (not mode or mapped != phases)):
        ids = "、".join("#" + k for k in sorted(unknown or previews))
        warnings.append(f"KJ 预览 {ids} 未能完整对应采样阶段，请检查 model / guider 连线。")
        preview_mode = "partial"
    elif not previews:
        preview_mode = "none"
    else:
        preview_mode = "separate" if len(previews) > 1 else "shared" if len(mapped) > 1 else "single"
    if slots["picker"] not in active:
        warnings.append(f"片段选择 #{slots['picker']} 未连接保存节点，无法接续。")
    slots["steps_wired"] = False
    if slots["steps"]:
        fields = graph[slots["steps"]]["inputs"]
        if any(_is_link(fields.get(k)) for k in ("first_steps", "second_steps")):
            warnings.append(f"步数节点 #{slots['steps']} 由外部连线控制，沿用工作流。")
            slots["steps_wired"] = True
            slots["steps"] = None
    slots["capabilities"] = {"sampling": mode, "preview": preview_mode, "warnings": warnings,
                             "continuation": slots["picker"] in active}
    if mode == "dual":
        slots["performance"] = performance_slots(graph, sampler_phases)
    slots["cleanup"] = bool(cleanup_tail(graph, slots["saver"]))
    slots["skip_draft_decode"] = bool(_draft_output_nodes(graph, slots["saver"]))
    return slots


def _draft_output_nodes(graph, saver):
    """Only detach a recognized draft encoder and its optional comparison viewers."""
    draft = graph[saver]["inputs"].get("draft_video")
    if not _is_link(draft) or graph.get(draft[0], {}).get("class_type") not in ("VideoCombineV2", "VHS_VideoCombine"):
        return None
    encoder = graph[draft[0]]["inputs"]
    media_sources = {value[0] for key, value in encoder.items()
                     if key in ("images", "audio") and _is_link(value)}
    if not _is_link(encoder.get("images")):
        return None
    removed = {draft[0]}
    for nid, node in graph.items():
        if node["class_type"] == "AmiaomiaoH3_H3 Video Compare Slider" and any(
            _is_link(value) and value[0] == draft[0] for value in node["inputs"].values()
        ):
            removed.add(nid)
    for nid, node in graph.items():
        if nid in removed:
            continue
        for key, value in node["inputs"].items():
            if nid == saver and key == "draft_video":
                continue
            if _is_link(value) and (value[0] in removed or value[0] in media_sources):
                return None
    return removed


def turbo_settings(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("lora"), str) or not raw["lora"].strip():
        raise ComposeError("Turbo LoRA 需要指定文件。")
    strength = raw.get("strength", 1)
    if isinstance(strength, bool) or not isinstance(strength, (int, float)) or not math.isfinite(strength):
        raise ComposeError("Turbo LoRA 强度必须是有限数字。")
    return {"lora": raw["lora"], "strength": strength}


def template_turbo(graph, slots):
    if not slots["turbo"]:
        return None
    inputs = graph[slots["turbo"]]["inputs"]
    return turbo_settings({"lora": inputs.get("lora_name"), "strength": inputs.get("strength_model", 1)})


def template_refs(graph: Dict[str, Any]) -> Dict[str, Any]:
    """The reference document stored on the template's ReferenceHub (empty when absent)."""
    import json
    nid = _one(graph, REFS, "H3 参考素材", required=False)
    if not nid:
        return {"images": [], "audios": [], "videos": []}
    raw = graph[nid]["inputs"].get("references") or "{}"
    try:
        doc = json.loads(raw) if isinstance(raw, str) else raw
    except (ValueError, TypeError):
        raise ComposeError("工作流里的参考素材记录读不出来。")
    if not isinstance(doc, dict):
        raise ComposeError("工作流里的参考素材记录必须是对象。")
    for key in ("images", "audios", "videos"):
        rows = doc.get(key, [])
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise ComposeError(f"工作流里的 {key} 素材列表格式错误。")
    return {k: list(doc.get(k) or []) for k in ("images", "audios", "videos")} | {
        k: v for k, v in doc.items() if k not in ("images", "audios", "videos")}


def shot_passes(board: Dict[str, Any], shot: Dict[str, Any]) -> str:
    value = shot.get("passes") or (board.get("defaults") or {}).get("passes") or FLOW_DUAL
    return FLOW_SINGLE if value == FLOW_SINGLE else FLOW_DUAL


def skips_draft_decode(board, shot, action):
    return (action == "full" and shot_passes(board, shot) == FLOW_DUAL
            and shot.get("skip_draft_decode", (board.get("defaults") or {}).get("skip_draft_decode")) is True)


def find_shot(board: Dict[str, Any], shot_id: str) -> Dict[str, Any]:
    for shot in board.get("shots") or []:
        if shot.get("id") == shot_id:
            return shot
    raise ComposeError("剧集里找不到这一段，可能已被删除。")


def chosen_take(shot: Dict[str, Any], takes: List[str], clips: Dict[str, Dict[str, Any]]) -> Optional[str]:
    """The take the user picked; else the newest one still in the bin."""
    picked = shot.get("take")
    if picked and picked in clips:
        return picked
    if shot.get("explicit_cover"):
        return None
    return next((cid for cid in reversed(takes) if cid in clips), None)


def shot_label(shot: Dict[str, Any]) -> str:
    return str(shot.get("title") or "未命名段落")


def resolve_seed(shot, seed):
    value = shot.get("seed") if seed is None else seed
    return random.randint(0, SEED_MAX) if value is None or int(value) < 0 else int(value)


def _check_continuation_size(parent, settings, draft=None):
    # Mirror clip_stage._restore. Unknown legacy dimensions stay with native validation.
    shape = (parent or {}).get("second_shape")
    if not isinstance(shape, list) or len(shape) != 5 or not all(type(n) is int and n > 0 for n in shape):
        return
    from ..refs.core import plan_size, scaled_size
    if draft is not None and not all(k in draft for k in ("ratio", "orientation", "megapixels")):
        return
    p = draft if draft is not None else settings
    try:
        w, h = plan_size(p["ratio"], p["orientation"], p["megapixels"],
                         p.get("custom_width", 1344), p.get("custom_height", 768))
        actual = scaled_size(w, h, settings["upscale"])
    except (KeyError, TypeError, ValueError, OverflowError):
        return
    expected = shape[4]*16, shape[3]*16
    if tuple(actual) != expected:
        hint = "请核对全剧或本段的精修倍率。更改一采尺寸需要重新出草稿。" if draft is not None else "请核对画幅、像素量和精修倍率。"
        raise ComposeError(f"接续尺寸不一致，上一段精修为 {expected[0]}×{expected[1]}，"
                           f"本次一采 {w}×{h} 按 {settings['upscale']} 倍精修后为 {actual[0]}×{actual[1]}。{hint}")


def compose(template: Dict[str, Any], board: Dict[str, Any], shot_id: str, action: str,
            clips: Dict[str, Dict[str, Any]], takes: Dict[str, List[str]],
            seed: Optional[int] = None) -> Dict[str, Any]:
    """Return {"graph", "saver", "seed", "summary"} for one submission.

    clips: clip_id -> card from /clip_bin/list. takes: shot_id -> clip_ids made for it.
    """
    if action not in ACTIONS:
        raise ComposeError(f"未知动作 {action}。")
    graph = copy.deepcopy(template)
    slots = find_slots(graph)
    for node in _sampling_graph(graph, slots["saver"]).values():
        if node["class_type"] == "AmiaomiaoH3_SecondPassPrepare":
            node["inputs"].setdefault("keep_video_refs", True)
    shot = find_shot(board, shot_id)
    model_key, model_name = resolve_model(graph, board, shot, slots["saver"])
    if model_key and model_name != graph[model_key]["inputs"]["unet_name"]:
        graph[model_key]["inputs"]["unet_name"] = model_name
    label = shot_label(shot)
    project = str(board.get("project") or "").strip()
    if not project:
        raise ComposeError("剧集还没有指定 Clip Bin 项目。")
    passes = shot_passes(board, shot)
    defaults = board.get("defaults") or {}

    text = str(shot.get("prompt") or "")
    if not text.strip() and action != "refine":
        raise ComposeError(f"「{label}」还没有写提示词。")
    # <已下场 Picture N #key> marks a reference to an asset parked in 候场: it is not an input, never send it.
    if action != "refine" and re.search(r"<已下场 (?:Picture|Audio|Video) \d+ #", text):
        raise ComposeError(f"「{label}」的正文引用了已下场的素材，请让它重新上场或改写这处。")
    if text:
        graph[slots["prompt"]]["inputs"]["text"] = text

    settings = graph[slots["settings"]]["inputs"]
    for key in SETTING_KEYS:
        value = shot.get(key, defaults.get(key))
        if value is not None:
            settings[key] = value
    settings["follow_reference"] = bool(shot.get("follow_reference", defaults.get("follow_reference", False)))

    if shot.get("references") is not None:
        if not slots["refs"]:
            raise ComposeError("工作流缺少参考素材插槽。")
        graph[slots["refs"]]["inputs"]["references"] = json.dumps(shot["references"], ensure_ascii=False)
    elif slots["refs"] and shot.get("refs") is not None:
        from ..refs.core import parse_document
        doc = template_refs(graph)
        order = {rid: i for i, rid in enumerate(shot["refs"])}
        available = {row.get("id") for kind in ("images", "audios", "videos") for row in doc[kind]}
        if set(order) - available:
            raise ComposeError("所选参考素材已不在工作流中，请从素材库重新选择。")
        for kind in ("images", "audios", "videos"):
            for row in doc[kind]:
                row["skip"] = row.get("id") not in order
            active = iter(sorted((r for r in doc[kind] if not r["skip"]), key=lambda r: order[r["id"]]))
            doc[kind] = [r if r["skip"] else next(active) for r in doc[kind]]
        try:
            parse_document(doc)
        except ValueError as exc:
            raise ComposeError(f"「{label}」的参考素材：{exc}")
        graph[slots["refs"]]["inputs"]["references"] = json.dumps(doc, ensure_ascii=False)

    # Per-segment reference image size overrides the hub's own widgets; untouched otherwise.
    if slots["refs"] and any(shot.get(key) is not None for key in ("ref_megapixels", "ref_upscale", "ref_resampling")):
        hub = graph[slots["refs"]]["inputs"]
        if shot.get("ref_megapixels") is not None:
            if isinstance(hub.get("target_megapixels"), list):
                raise ComposeError("工作流里参考素材的像素量连着别的节点，导演台无法覆盖。")
            hub["target_megapixels"] = float(shot["ref_megapixels"])
        if isinstance(shot.get("ref_upscale"), bool):
            if isinstance(hub.get("upscale_small_images"), list):
                raise ComposeError("工作流里参考素材的「小于目标时放大」连着别的节点，导演台无法覆盖。")
            hub["upscale_small_images"] = shot["ref_upscale"]
        summary_ref = {"megapixels": hub.get("target_megapixels"), "upscale": hub.get("upscale_small_images")}
        if shot.get("ref_resampling") is not None:
            if _is_link(hub.get("resampling_method")):
                raise ComposeError("工作流里参考图重采样方式连着别的节点，导演台无法覆盖。")
            hub["resampling_method"] = summary_ref["resampling"] = shot["ref_resampling"]
    else:
        summary_ref = None

    picker = graph[slots["picker"]]["inputs"]
    overrides = {key: shot.get(key, defaults.get(key)) for key in CONTEXT_KEYS
                 if key in shot or key in defaults}
    for node in graph.values():
        if node["class_type"] == "AmiaomiaoH3_MiniMaxH3MotionContextClipStreamV2":
            node["inputs"].update(overrides)
    picker.update(overrides)
    picker.update(project_name=project, passes=passes, draft_only=False, refine_clip="",
                  refine_revision="", stage_plan="", mode=MODE_NEW, clip_selection="latest")
    summary = {"shot": shot_id, "action": action, "passes": passes, "project": project}
    if model_name:
        summary["base_model"] = model_name
    summary["continuation"] = {k: picker[k] for k in CONTEXT_KEYS if k in picker and not _is_link(picker[k])}
    turbo = template_turbo(graph, slots)
    if board.get("turbo") is not None:
        if turbo is None:
            raise ComposeError("剧集指定了 Turbo LoRA，但当前工作流没有加速 LoRA 插槽。")
        turbo = turbo_settings(board["turbo"])
        graph[slots["turbo"]]["inputs"].update(lora_name=turbo["lora"], strength_model=turbo["strength"])
    summary.update(turbo=turbo, template=board.get("template"), preview_node=slots["preview"],
                   preview_phases=slots["preview_phases"], sampler_phases=slots["sampler_phases"])
    if summary_ref:
        summary["ref_size"] = summary_ref
    summary.update(template_id=board.get("template"), upscale=settings.get("upscale"))
    summary["loras"] = {}
    summary["steps"] = {}
    for phase in ("first", "second"):
        loader = slots[phase + "_loras"]
        layers = {scope: (obj.get("loras") or {}).get(phase, [])
                  for scope, obj in (("global", board), ("segment", shot))}
        rows = layers["global"] + layers["segment"]
        if rows and not loader:
            raise ComposeError(f"工作流缺少 {phase} LoRA 插槽。")
        if loader:
            inputs = graph[loader]["inputs"]
            for key in list(inputs):
                if key.startswith("lora_") and key[5:].isdigit():
                    del inputs[key]
            for i, row in enumerate(rows, 1):
                # Power Lora Loader skips rows with on: false; keep the row so the record stays honest.
                inputs[f"lora_{i}"] = dict(row, on=row.get("on", True))
        summary["loras"][phase] = layers
        steps = (shot.get("steps") or {}).get(phase)
        if steps is not None and not slots["steps"] and not slots["steps_wired"]:
            raise ComposeError("工作流缺少步数插槽。")
        if slots["steps"]:
            inputs = graph[slots["steps"]]["inputs"]
            if steps is not None:
                inputs[phase + "_steps"] = steps
            summary["steps"][phase] = inputs.get(phase + "_steps")
    summary["recipe_nodes"] = {key: slots[key] for key in ("prompt", "settings", "refs")}

    if action == "refine":
        if passes != FLOW_DUAL:
            raise ComposeError(f"「{label}」是单采段落，没有精修阶段。")
        target = shot.get("refine_take") or chosen_take(shot, takes.get(shot_id, []), clips)
        card = clips.get(target or "")
        if not card:
            raise ComposeError(f"「{label}」还没有草稿，先出草稿再精修。")
        revision = card.get("stage_revision")
        if not revision:
            raise ComposeError(f"「{label}」选中的版本不是草稿卡，无法单独补二采。")
        recipe = ((card.get("stage_recipe") or {}).get("inputs") or {}).get(slots["settings"])
        if isinstance(recipe, dict):
            _check_continuation_size(clips.get(card.get("parent_clip_id")), settings, recipe)
        picker.update(refine_clip=target, refine_revision=revision)
        summary["clip"] = target
    else:
        picker["draft_only"] = action == "draft" and passes == FLOW_DUAL
        parent_id = shot.get("after")
        if parent_id:
            if not slots["capabilities"]["continuation"]:
                raise ComposeError("片段选择未连接保存节点，无法接续。")
            parent = find_shot(board, parent_id)
            source = chosen_take(parent, takes.get(parent_id, []), clips)
            if "source_clip" in shot:
                source = shot["source_clip"] if shot["source_clip"] in clips else None
            if not source:
                raise ComposeError(f"「{label}」要接在「{shot_label(parent)}」后面，但那一镜还没有可用版本。")
            picker.update(mode=MODE_CONTINUE, clip_selection=source)
            if action == "full" and passes == FLOW_DUAL:
                _check_continuation_size(clips[source], settings)
            summary["after"] = source

    tag = str(shot.get("tag") or "").strip()[:40]
    if not tag:
        title = str(shot.get("title") or "").strip()
        number = shot.get("_ordinal") or next(i for i,s in enumerate(board["shots"],1) if s["id"]==shot_id)
        version = shot.get("_version",1)
        suffix = f" · V{version}" if version>1 else ""
        if shot.get("_ordinal") or not title:
            title = re.sub(r"^Shot\s+\d+(?:\s*·\s*|$)", "", title, flags=re.I)
            title = f"Shot {number}" + (" · "+title if title else "")
        tag = title[:40-len(suffix)] + suffix
    graph[slots["saver"]]["inputs"]["shot_tag"] = tag or "Auto"
    if passes == FLOW_DUAL and action in ("full", "refine"):
        summary["performance"] = apply_performance(graph, slots, defaults, shot)
    summary["skip_draft_decode"] = False
    if skips_draft_decode(board, shot, action):
        if slots["skip_draft_decode"]:
            removed = _draft_output_nodes(graph, slots["saver"])
            if removed:
                graph[slots["saver"]]["inputs"].pop("draft_video")
                for nid in removed:
                    del graph[nid]
                summary["skip_draft_decode"] = True

    seed = resolve_seed(shot, seed)
    for nid, name in slots["seed_targets"].items():
        graph[nid]["inputs"][name] = seed
    summary["seed_controlled"] = bool(slots["seed_targets"])
    summary["seed"] = seed
    summary["submitted_settings"] = {key: settings[key] for key in (*SETTING_KEYS, "follow_reference")
                                     if key in settings and not _is_link(settings[key])}
    policy = defaults.get("cleanup", "each")
    if policy in ("idle", "keep"):
        tail = cleanup_tail(graph, slots["saver"])
        if not tail:
            raise ComposeError("工作流清理节点已变化，请在剧集设置中恢复默认。")
        clean, clear = tail
        video = graph[clean]["inputs"]["anything"]
        for node in graph.values():
            if node["inputs"].get("anything") == [clear, 0]:
                node["inputs"]["anything"] = list(video)
        del graph[clean], graph[clear]
        summary["cleanup"] = policy
    return {"graph": graph, "saver": slots["saver"], "seed": seed, "summary": summary}
