"""Select and verify the output graph of the opt-in H3 draft workflow."""
from __future__ import annotations

import copy
import hashlib
import json
import logging
import os

from comfy_api.latest import io

from .clip_bin_manager import filter_clips_by_kind, get_project_dir, load_project_index, stage_card_category
from .v2_core import (FLOW_SINGLE, LATEST, MODE_CONTINUE, is_latest, normalize_mode,
                      normalize_passes, resolve_target, shot_label)

LOGGER = logging.getLogger(__name__)
PICKER = "AmiaomiaoH3_MiniMaxClipStagePicker"
PICKERS = (PICKER, "AmiaomiaoH3_MiniMaxClipStagePickerMotionV2")
SAVER = "AmiaomiaoH3_MiniMaxClipStageSaver"
ERROR = "AmiaomiaoH3_MiniMaxClipStageError"
PREPARE = "AmiaomiaoH3_SecondPassPrepare"
SAMPLER = "SamplerCustomAdvanced"
RELEASE_TEXT_ENCODER = "AmiaomiaoH3_ReleaseTextEncoder"
MOTION = "AmiaomiaoH3_MiniMaxH3MotionContextClipStreamV2"
MOTION_HELPERS = ("AmiaomiaoH3_MiniMaxH3MotionContextPreparedHoldV2",
                  "AmiaomiaoH3_MiniMaxH3OverlapRestoreClipStreamV2")
WIRE_LABELS = {"latent_1": "一采 latent", "draft_video": "草稿视频", "latent_2": "二采 latent", "video": "成片视频"}


def _fail(title, why, fix):
    """First line is the short title shown in the error list; the rest goes to the details tooltip."""
    return ValueError(f"{title}\n原因：{why}\n解决：{fix}")

# Restore literal settings, never a graph or a connection from disk. The current
# graph (and any non-restored inputs) must still match before we accept a replay.
SNAPSHOT = {
    "AmiaomiaoH3_GenerationSettings": {"seconds", "follow_reference", "ratio", "orientation",
                                      "megapixels", "pad_reference", "custom_width", "custom_height"},
    "AmiaomiaoH3_ReferenceHub": {"references", "target_megapixels", "resampling_method", "upscale_small_images"},
    "AmiaomiaoH3_Prompt": {"text"},
    "PrimitiveStringMultiline": {"value"},
    "AmiaomiaoH3_H3 Guide Timeline v2": {"guides", "enable_guide"},
    "AmiaomiaoH3_H3 Guide Timeline v2 B": {"enable_guide"},
    "Seed (rgthree)": {"seed"},
    "RandomNoise": {"noise_seed"},
}


def _is_link(value):
    return isinstance(value, list) and len(value) == 2 and isinstance(value[0], str) and type(value[1]) is int


def _literal(value):
    return value is None or type(value) in (str, bool, int, float)


def _closure(graph, roots):
    seen, active = set(), set()

    def visit(node_id):
        if node_id in active:
            raise _fail(f"接线成环（节点 #{node_id}）", "这个节点的输出经过连线又绕回了它自己的输入，无法确定计算顺序。",
                        f"在画布上找到节点 #{node_id}，断开让它绕回自身的那根线。")
        if node_id in seen:
            return
        if node_id not in graph:
            raise _fail(f"找不到相连的节点 #{node_id}", "有连线指向这个节点，但它不在本次提交里（可能已删除或被静音）。",
                        f"恢复节点 #{node_id}，或删掉连到它的线。")
        active.add(node_id)
        for value in graph[node_id]["inputs"].values():
            if _is_link(value):
                visit(value[0])
        active.remove(node_id)
        seen.add(node_id)

    for root in roots:
        visit(root)
    return seen


def _wired(inputs, name):
    value = inputs.get(name)
    if not _is_link(value):
        label = WIRE_LABELS.get(name, name)
        raise _fail(f"片段保存缺少「{label}」输入（{name}）", f"抽卡要从 {name} 往上追溯，找出对应的采样分支。",
                    f"把{label}连到「H3 片段保存 v2」的 {name} 接口。")
    return value


def _samplers(graph, nodes):
    return {nid for nid in nodes if graph[nid]["class_type"] == SAMPLER}


def _draft_media(graph, inputs, first_samplers, stage):
    def from_first(value):
        if not _is_link(value):
            return False
        upstream = _closure(graph, [value[0]])
        return (_samplers(graph, upstream) == first_samplers
                and not any(graph[nid]["class_type"] == PREPARE for nid in upstream))

    preview = inputs.get("draft_video")
    if _is_link(preview):
        if not from_first(preview):
            raise _fail("草稿视频不是一采的结果", "「一采预览视频」必须只来自一采采样分支。",
                        "把一采解码后合成的视频接到「一采预览视频」（draft_video）。")
        return {"video": preview}

    video = inputs.get("video")
    if stage == "single" and from_first(video):
        return {"video": video}

    images, audio = inputs.get("images"), inputs.get("audio")
    if from_first(images):
        media = {"images": images}
        if _is_link(audio):
            upstream = _closure(graph, [audio[0]])
            if (_samplers(graph, upstream) - first_samplers
                    or any(graph[nid]["class_type"] == PREPARE for nid in upstream)):
                raise _fail("草稿音频接到了二采", "一采草稿不能依赖二采分支。",
                            "把「音频」改接一采音频，或断开这根线。")
            media["audio"] = audio
        return media

    raise _fail("片段保存缺少「草稿视频」输入（draft_video）",
                "这次只跑一采，但提交里没有一采预览视频，也没有来自一采的「画面」。已连的节点被旁路、停用或缺失时，也会出现这个情况。",
                "示例工作流请打开「一采解码输出开关」里的「一采输出」，确认「一采视频」节点可用。"
                "自定义工作流可把一采视频接到「一采预览视频」，或把一采解码结果接到「画面／音频」。")


def _motion_pass(graph, path, stage, config):
    nodes = [nid for nid in path if graph[nid]["class_type"] == MOTION]
    if not nodes:
        return None
    if len(nodes) != 1:
        raise _fail("当前采样分支有多个 Motion Context V2", "无法确定要保存哪一个裁尾状态。",
                    "每路采样只保留一个 Motion Context V2。")
    inputs = graph[nodes[0]]["inputs"]
    defaults = config.get("motion_passes", {}).get(stage, config)
    mode = inputs.get("hold_mode", "inherit")
    drop = inputs.get("geiru_drop", "inherit")
    if mode not in ("inherit", "pinned", "masked") or drop not in ("inherit", "off", "on"):
        raise _fail("Motion Context V2 的接续设置无法读取", "保存片段需要在提交时确定这一路的接续模式和裁尾状态。",
                    "在 Motion Context V2 上直接选择接续模式和 Geiru Drop。")
    return nodes[0], {"hold_mode": defaults.get("hold_mode", "pinned") if mode == "inherit" else mode,
                      "geiru_drop": bool(defaults.get("geiru_drop")) if drop == "inherit" else drop == "on"}


def _resolve_int_input(graph, value, depth=0):
    """Resolve an integer seed literal directly or by following upstream seed/primitive links."""
    if type(value) is int:
        return value
    if not _is_link(value) or depth >= 8:
        return None
    node = graph.get(value[0])
    if not isinstance(node, dict):
        return None
    inputs = node.get("inputs") or {}
    for key in ("seed", "noise_seed", "value", "int", "number", "a"):
        if key in inputs:
            found = _resolve_int_input(graph, inputs[key], depth + 1)
            if found is not None:
                return found
    return None


def _extract_branch_seed(graph, nodes, sampler_ids=None):
    """Extract the effective integer seed feeding a sampling branch."""
    for sid in sorted(sampler_ids or ()):
        node = graph.get(sid)
        if not isinstance(node, dict):
            continue
        inputs = node.get("inputs") or {}
        for key in ("noise", "noise_seed", "seed"):
            if key in inputs:
                found = _resolve_int_input(graph, inputs[key])
                if found is not None:
                    return found
    ordered = sorted(nodes)
    for target_type, key in (("Seed (rgthree)", "seed"), ("RandomNoise", "noise_seed")):
        for nid in ordered:
            node = graph.get(nid)
            if isinstance(node, dict) and node.get("class_type") == target_type:
                found = _resolve_int_input(graph, (node.get("inputs") or {}).get(key))
                if found is not None:
                    return found
    for nid in ordered:
        node = graph.get(nid)
        if not isinstance(node, dict):
            continue
        inputs = node.get("inputs") or {}
        for key in ("seed", "noise_seed"):
            if key in inputs and type(inputs[key]) is int:
                return inputs[key]
    return None


def _resolve_scalar_input(graph, value, kind, depth=0):
    """Resolve a literal scalar (int/float/str) directly or through upstream primitive links."""
    if kind == "int" and type(value) is int:
        return value
    if kind == "float" and isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    if kind == "str" and isinstance(value, str) and value.strip():
        return value.strip()
    if not _is_link(value) or depth >= 8:
        return None
    node = graph.get(value[0])
    if not isinstance(node, dict):
        return None
    inputs = node.get("inputs") or {}
    for key in ("value", "seed", "noise_seed", "int", "float", "number", "string", "text", "a"):
        if key in inputs:
            found = _resolve_scalar_input(graph, inputs[key], kind, depth + 1)
            if found is not None:
                return found
    return None


def _extract_branch_meta(graph, nodes, sampler_ids=None):
    """Extract model, active LoRAs, and sampler parameters feeding a sampling branch."""
    if not isinstance(graph, dict):
        return {}
    allowed = set(nodes or ())
    meta = {}
    loras = []
    model_name = None

    def _clean_strength(raw, default=1.0):
        val = _resolve_scalar_input(graph, raw, "float")
        return round(val, 3) if val is not None else default

    def _slot_sort_key(key):
        parts = []
        buf = ""
        is_num = False
        for ch in str(key):
            if ch.isdigit() == is_num:
                buf += ch
            else:
                if buf:
                    parts.append((0, int(buf)) if is_num else (1, buf))
                buf = ch
                is_num = ch.isdigit()
        if buf:
            parts.append((0, int(buf)) if is_num else (1, buf))
        return parts

    def _collect_loras_from_node(node):
        ctype = str(node.get("class_type") or "")
        cl = ctype.lower()
        inputs = node.get("inputs") or {}
        if "lora" not in cl:
            return
        node_loras = []
        # Power Lora Loader (rgthree) stores dict slots: lora_1: {on, lora, strength}
        found_slot = False
        for k in sorted(inputs.keys(), key=_slot_sort_key):
            v = inputs[k]
            if isinstance(v, dict) and ("lora" in v or "lora_name" in v):
                found_slot = True
                if v.get("on") is False:
                    continue
                lname = str(v.get("lora") or v.get("lora_name") or "").strip()
                if not lname or lname.lower() == "none":
                    continue
                st = _clean_strength(v.get("strength", v.get("strength_model", 1.0)), 1.0)
                if st == 0:
                    continue
                node_loras.append({"name": lname, "strength": st})
        if found_slot:
            loras.extend(reversed(node_loras))
            return
        # Standard LoraLoader / LoraLoaderModelOnly / WanVideoLoraSelect
        lname = _resolve_scalar_input(graph, inputs.get("lora_name", inputs.get("lora")), "str")
        if lname and lname.lower() != "none":
            raw_st = inputs.get("strength_model", inputs.get("strength", 1.0))
            st = _clean_strength(raw_st, 1.0)
            if st != 0:
                loras.append({"name": lname, "strength": st})

    def _walk_model_chain(start_link):
        nonlocal model_name
        visited = set()
        stack = [start_link]
        while stack:
            link = stack.pop()
            if not _is_link(link):
                continue
            nid = link[0]
            if nid in visited or (allowed and nid not in allowed):
                continue
            visited.add(nid)
            node = graph.get(nid)
            if not isinstance(node, dict):
                continue
            ctype = str(node.get("class_type") or "")
            cl = ctype.lower()
            inputs = node.get("inputs") or {}

            _collect_loras_from_node(node)

            # Check if this node is a diffusion/checkpoint model loader
            if model_name is None and "lora" not in cl and "upscale" not in cl and "vae" not in cl and "clip" not in cl:
                for mkey in ("unet_name", "ckpt_name", "model_name", "diffusion_model"):
                    if mkey in inputs:
                        cand = _resolve_scalar_input(graph, inputs[mkey], "str")
                        if cand and cand.lower() != "none":
                            model_name = cand
                            break

            # Continue walking upstream along model-carrying inputs (fallback to generic passthroughs like ReservedVRAMSetter.anything)
            pushed = False
            for inp_key in ("model", "MODEL", "unet", "diffusion_model", "model_patcher", "pass_through", "pipe", "base_model"):
                if inp_key in inputs and _is_link(inputs[inp_key]):
                    stack.append(inputs[inp_key])
                    pushed = True
            if not pushed:
                for inp_key in ("anything", "any", "input", "input_1", "signal", "value", "obj", "a"):
                    if inp_key in inputs and _is_link(inputs[inp_key]):
                        stack.append(inputs[inp_key])
                        pushed = True

    for sid in sorted(sampler_ids or ()):
        snode = graph.get(sid)
        if not isinstance(snode, dict):
            continue
        sin = snode.get("inputs") or {}

        # 1. Model & LoRA chain via guider -> model (SamplerCustomAdvanced) or direct model (KSampler)
        if _is_link(sin.get("guider")):
            gnode = graph.get(sin["guider"][0])
            if isinstance(gnode, dict):
                gin = gnode.get("inputs") or {}
                if _is_link(gin.get("model")):
                    _walk_model_chain(gin["model"])
                if "cfg" not in meta:
                    for ckey in ("cfg", "cfg_conds"):
                        if ckey in gin:
                            cval = _resolve_scalar_input(graph, gin[ckey], "float")
                            if cval is not None:
                                meta["cfg"] = round(cval, 2)
                                break
        elif _is_link(sin.get("model")):
            _walk_model_chain(sin["model"])

        # 2. Sampler name
        if "sampler" not in meta:
            if _is_link(sin.get("sampler")):
                sp = graph.get(sin["sampler"][0])
                if isinstance(sp, dict):
                    sname = _resolve_scalar_input(graph, (sp.get("inputs") or {}).get("sampler_name"), "str")
                    if sname:
                        meta["sampler"] = sname
            else:
                sname = _resolve_scalar_input(graph, sin.get("sampler_name"), "str")
                if sname:
                    meta["sampler"] = sname

        # 3. Steps & scheduler (via sigmas node, incl. AmiaomiaoH3_TwoPassSigmas, or direct inputs)
        if _is_link(sin.get("sigmas")):
            sg_id, sg_slot = sin["sigmas"][0], sin["sigmas"][1]
            sg = graph.get(sg_id)
            if isinstance(sg, dict):
                sgin = sg.get("inputs") or {}
                if "steps" not in meta:
                    step_key = "steps" if "steps" in sgin else ("first_steps" if sg_slot == 0 and "first_steps" in sgin else ("second_steps" if sg_slot == 1 and "second_steps" in sgin else None))
                    if step_key:
                        st = _resolve_scalar_input(graph, sgin[step_key], "int")
                        if st is not None and st > 0:
                            meta["steps"] = st
                if "scheduler" not in meta and "scheduler" in sgin:
                    sch = _resolve_scalar_input(graph, sgin["scheduler"], "str")
                    if sch:
                        meta["scheduler"] = sch
        if "steps" not in meta and "steps" in sin:
            st = _resolve_scalar_input(graph, sin["steps"], "int")
            if st is not None and st > 0:
                meta["steps"] = st
        if "scheduler" not in meta and "scheduler" in sin:
            sch = _resolve_scalar_input(graph, sin["scheduler"], "str")
            if sch:
                meta["scheduler"] = sch
        if "cfg" not in meta and "cfg" in sin:
            cval = _resolve_scalar_input(graph, sin["cfg"], "float")
            if cval is not None:
                meta["cfg"] = round(cval, 2)

    # Fallback: if a custom passthrough node hid the base loader from _walk_model_chain, scan allowed branch nodes
    if model_name is None:
        for nid in sorted(allowed):
            node = graph.get(nid)
            if not isinstance(node, dict):
                continue
            cl = str(node.get("class_type") or "").lower()
            if any(bad in cl for bad in ("lora", "upscale", "vae", "clip", "depth", "controlnet")):
                continue
            inputs = node.get("inputs") or {}
            for mkey in ("unet_name", "ckpt_name"):
                if mkey in inputs:
                    cand = _resolve_scalar_input(graph, inputs[mkey], "str")
                    if cand and cand.lower() != "none":
                        model_name = cand
                        break
            if model_name:
                break

    if model_name:
        meta["model"] = model_name
    if loras:
        # Reverse so application order runs from base model -> final LoRA
        loras.reverse()
        meta["loras"] = loras
    return meta


def _slice(graph, reached):
    return {nid: node for nid, node in graph.items() if nid in reached}


def _recipe(graph):
    snapshots = {}
    canonical = {}

    def through_release(value):
        seen = set()
        while _is_link(value) and graph.get(value[0], {}).get("class_type") == RELEASE_TEXT_ENCODER:
            if value[0] in seen:
                raise _fail(f"接线成环（节点 #{value[0]}）", "释放文本编码器节点的 pass_through 又绕回了自己。",
                            f"断开节点 #{value[0]} 上绕回自身的那根线。")
            seen.add(value[0])
            value = graph[value[0]]["inputs"].get("pass_through")
        return value

    for nid, node in graph.items():
        kind = node["class_type"]
        if kind == RELEASE_TEXT_ENCODER:
            continue
        inputs = {name: through_release(value) for name, value in node["inputs"].items()}
        restorable = {k: v for k, v in inputs.items() if k in SNAPSHOT.get(kind, ()) and _literal(v)}
        if restorable:
            snapshots[nid] = restorable
        if kind in PICKERS:
            inputs = {}
        elif kind == SAVER:
            inputs = {k: v for k, v in inputs.items() if k != "shot_tag"}
        elif kind == "AmiaomiaoH3_GenerationSettings" and _literal(inputs.get("upscale")):
            inputs = {k: v for k, v in inputs.items() if k != "upscale"}
        elif kind == "AmiaomiaoH3_MiniMaxH3OverlapRestoreClipStream" and inputs.get("color_follow_overlap") is False:
            inputs = {k: v for k, v in inputs.items() if k != "color_follow_overlap"}
        canonical[nid] = [kind, inputs]
    digest = hashlib.sha256(json.dumps(canonical, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    return {"version": 1, "digest": digest, "inputs": snapshots}


def _restore(graph, recipe):
    """Put the draft's recorded literals (prompt, seed, references, generation settings) back.

    Everything else comes from the current workflow, so adding a LoRA, changing chunk or
    sampler settings, or editing other nodes does not block a second pass. Real
    incompatibilities are still caught: the graph shape checks in plan_submission, the
    continuation size check, and the frame/size checks inside "H3 二采准备".
    """
    if not isinstance(recipe, dict) or recipe.get("version") != 1 or not isinstance(recipe.get("inputs"), dict):
        raise _fail("这张卡没有可用的二采设置", "卡片里没有记录一采时的设置（可能是旧版本生成的，或记录已损坏）。",
                    "换一张卡做二采，或用当前工作流重新抽这一段的一采。")
    skipped = []
    for nid, fields in recipe["inputs"].items():
        node = graph.get(nid)
        if not node or not isinstance(fields, dict) or not SNAPSHOT.get(node["class_type"]):
            skipped.append(nid)
            continue
        for name, value in fields.items():
            if name not in SNAPSHOT.get(node["class_type"], ()) or name not in node["inputs"] \
                    or not _literal(value) or not _literal(node["inputs"][name]):
                skipped.append(f"{nid}.{name}")
                continue
            node["inputs"][name] = value
    if skipped:
        LOGGER.info("H3 draft second pass: recorded settings not restored for %s (node removed or rewired)",
                    ", ".join(skipped))


def get_stage_card(project, clip_id, revision):
    if not clip_id.startswith("clip_") or any(c in clip_id for c in "\\/:") or not revision:
        raise _fail("还没选要二采的卡", "二采模式需要指定一张已完成一采的草稿卡。",
                    "在「H3 片段选择」里点选一张草稿卡，再运行。")
    cards = load_project_index(project).get("clips", [])
    match = next((c for c in cards if isinstance(c, dict) and c.get("clip_id") == clip_id), None)
    if match and filter_clips_by_kind(project, [match], "stage_dual"):
        if match.get("stage_revision") != revision or not match.get("stage_recipe"):
            raise _fail("这张卡已更新，选择已过期", "选中之后，这张卡又被重新生成或修改过。",
                        "在「H3 片段选择」里重新点选这张卡。")
        if match.get("locked") and match.get("variants", {}).get("二采", {}).get("has_latent"):
            raise _fail("这张成片已锁定", "它已有二采结果，锁定状态下不允许覆盖。",
                        "先在卡片上解锁，再运行二采。")
        return match
    raise _fail("这张卡不在当前项目里", f"项目「{project}」的双采片段库里找不到它（可能已删除，或项目名改过）。",
                "确认「H3 片段选择」的项目名，或重新选卡。")


def stage_parent(project, card):
    parent_id = card.get("parent_clip_id")
    if not parent_id or parent_id == "[INITIAL]":
        return None
    cards = load_project_index(project).get("clips", [])
    parent = next((c for c in filter_clips_by_kind(project, cards, "stage_dual") if c["clip_id"] == parent_id), None)
    if not parent:
        raise _fail("找不到草稿接续的上一段", "原接续卡已被移除，或其 latent 文件不可用。",
                    "恢复原卡片；也可以重新选择接续源后抽一采。")
    if not parent.get("variants", {}).get("二采", {}).get("has_latent"):
        raise _fail(f"请先完成「{shot_label(parent)}」的二采",
                    "这张草稿的二采需要读取原接续片段的二采 latent。",
                    f"先选「{shot_label(parent)}」补二采，保存后再补当前这张。")
    return parent


def _second_size(graph, prep):
    from ...refs.core import build_settings

    template = graph[prep]["inputs"].get("template")
    ref = graph.get(template[0], {}) if _is_link(template) else {}
    inputs = ref.get("inputs", {})
    kind = ref.get("class_type")
    settings_id = None
    if kind == "AmiaomiaoH3_ReferenceToVideo" and inputs.get("sampling_pass") == "二采":
        link = inputs.get("settings")
        if _is_link(link) and link[1] == 0:
            settings_id = link[0]
    elif kind == "EmptyMiniMaxH3LatentAV":
        width, height = inputs.get("width"), inputs.get("height")
        if (_is_link(width) and _is_link(height) and width[0] == height[0]
                and (width[1], height[1]) == (3, 4)):
            settings_id = width[0]
    settings = graph.get(settings_id, {})
    if settings.get("class_type") != "AmiaomiaoH3_GenerationSettings":
        raise _fail("找不到二采的生成设置",
                    "接续前要从「二采准备」的 template 追溯到「H3 生成设置」的二采宽高。",
                    "将 template 接到二采 Ref2V，或接到由「二采宽」「二采高」驱动的原生 H3 空 AV Latent。")
    params = {k: v for k, v in settings["inputs"].items() if k != "refs"}
    if not all(_literal(v) for v in params.values()):
        raise _fail("无法预检二采分辨率", "「H3 生成设置」里有参数由其他节点连线传入，提交前算不出最终尺寸。",
                    "把这些参数改回直接填写的数值。")
    size = build_settings(**params)
    return [size["width_2"], size["height_2"]]


def check_second_size(parent, requested):
    if parent:
        shape = parent["variants"]["二采"].get("video_shape")
        if not isinstance(shape, list) or len(shape) != 5 or not all(type(n) is int and n > 0 for n in shape):
            raise _fail(f"上一段「{shot_label(parent)}」缺少分辨率记录",
                        "它的二采没有保存画面尺寸，无法确认能否接上。",
                        "重新生成上一段的二采，或改选别的片段接续。")
        before, after = [shape[4] * 16, shape[3] * 16], requested
        if list(after) != before:
            old, new = f"{before[0]}×{before[1]}", f"{after[0]}×{after[1]}"
            raise _fail(f"接续分辨率不一致（上一段 {old}，本次 {new}）",
                        f"接续会把上一段「{shot_label(parent)}」结尾的画面交给这一段继续生成，两段二采尺寸必须相同。",
                        f"任选其一：① 在「H3 生成设置」把比例、方向、像素量、二采放大倍率改回上一段的值，使二采为 {old}；"
                        "② 在「H3 片段选择」改选尺寸相同的片段接续；③ 不需要接续时改为「全新段落」。")


def continued_card(project, selection):
    clips = load_project_index(project).get("clips", [])
    folder = get_project_dir(project)
    completed = [c for c in filter_clips_by_kind(project, clips, "stage_dual")
                 if stage_card_category(os.path.join(folder, c["clip_id"]), c) == "dual"]
    if not completed and not is_latest(selection):
        raise _fail("固定的接续片段已不可用", "片段选择固定接在某一段之后，但它已被删除，或还没完成二采。",
                    "在「H3 片段选择」重新选接续片段，或打开「跟随最新」。")
    return resolve_target(completed, selection)


def plan_submission(graph, director_prompt=None):
    """Return (prepared API graph, output allowlist). None means unrelated workflow."""
    pickers = [nid for nid, node in graph.items() if node.get("class_type") in PICKERS]
    if not pickers and not any(node.get("class_type") == SAVER for node in graph.values()):
        return None
    if len(pickers) != 1:
        if not pickers:
            raise _fail("缺少「H3 片段选择」", "工作流里有片段保存，但没有片段选择，无法决定这次跑哪一步。",
                        "添加「H3 片段选择」，把它的「接续信息」连到片段保存的 link。")
        raise _fail(f"「H3 片段选择」有 {len(pickers)} 个", "抽卡只能由一个片段选择决定跑哪一步。",
                    "只保留一个，其余删除或静音。")
    graph = copy.deepcopy(graph)
    # Older workflow files wired these helpers directly to the picker.
    for node in graph.values():
        if node["class_type"] in MOTION_HELPERS:
            inputs = node["inputs"]
            trim = inputs.get("trim_frames")
            if _is_link(trim) and trim[1] == 1 and graph.get(trim[0], {}).get("class_type") == MOTION:
                inputs["link"] = [trim[0], 5]
    picker = pickers[0]
    savers = [nid for nid, node in graph.items() if node["class_type"] == SAVER]
    if len(savers) != 1:
        raise _fail(f"「H3 片段保存 v2」有 {len(savers)} 个", "抽卡需要且只能有一个片段保存来接收结果。",
                    "保留一个片段保存，其余删除或静音。" if savers else "添加「H3 片段保存 v2」，并把片段选择的「接续信息」连到它的 link。")
    if graph[savers[0]]["inputs"].get("link") != [picker, 2]:
        raise _fail("片段选择与片段保存没连上", "片段保存要从片段选择拿到这次的接续信息。",
                    "把「H3 片段选择」的「接续信息」输出连到「H3 片段保存 v2」的 link 输入。")
    saver = savers[0]
    from .workflow_identity import topology, compare_topology
    structure = topology(graph, saver)
    pin, sin = graph[picker]["inputs"], graph[saver]["inputs"]
    first = _wired(sin, "latent_1")
    first_path = _closure(graph, [first[0]])
    first_samplers = _samplers(graph, first_path)
    if len(first_samplers) != 1:
        raise _fail(f"一采分支的采样器数量不对（找到 {len(first_samplers)} 个）",
                    f"从片段保存的 latent_1 往上追，应恰好经过一个 {SAMPLER}（目前只识别这种采样器）。",
                    f"把 latent_1 接到一采 {SAMPLER} 的输出；分支里有多个采样器时去掉多余的。")

    flow = normalize_passes(pin.get("passes"))
    refine_id = str(pin.get("refine_clip") or "")
    revision = str(pin.get("refine_revision") or "")
    project = str(pin.get("project_name") or "Default_Project").strip()
    stage = "single" if flow == FLOW_SINGLE else "second" if refine_id else "first" if pin.get("draft_only") else "full"
    plan = {"stage": stage}
    if director_prompt:
        plan["director_prompt"] = director_prompt
    motion_passes = {}
    defaults = {"hold_mode": pin.get("hold_mode", "pinned"), "geiru_drop": pin.get("geiru_drop", False)}
    if stage != "second":
        motion = _motion_pass(graph, first_path, "first", defaults)
        if motion is not None:
            motion_id, motion_passes["first"] = motion
            graph[motion_id]["inputs"]["defer_hold"] = False
    seed_1 = _extract_branch_seed(graph, first_path, first_samplers) if stage in ("first", "full", "single") else None
    seed_2 = None
    meta_1 = _extract_branch_meta(graph, first_path, first_samplers) if stage in ("first", "full", "single") else None
    meta_2 = None

    if stage in ("full", "second"):
        second = _wired(sin, "latent_2")
        second_video = _wired(sin, "video")
        second_path = _closure(graph, [second[0]])
        second_samplers = _samplers(graph, second_path) - first_samplers
        prep = [nid for nid in second_path if graph[nid]["class_type"] == PREPARE]
        if len(prep) != 1:
            raise _fail(f"二采分支的「二采准备」数量不对（找到 {len(prep)} 个）",
                        "从片段保存的 latent_2 往上追，应恰好经过一个「二采准备」。",
                        "把 latent_2 接到经过「二采准备」的二采采样器输出；多余的「二采准备」去掉。")
        if graph[prep[0]]["inputs"].get("first_pass") != first:
            raise _fail("「二采准备」的 first_pass 没接一采 latent",
                        "二采必须从片段保存 latent_1 用的那份一采 latent 开始。",
                        "把连到 latent_1 的那个输出，同时连到「二采准备」的 first_pass。")
        if len(second_samplers) != 1:
            raise _fail(f"二采分支的采样器数量不对（找到 {len(second_samplers)} 个）",
                        f"除一采外，latent_2 的上游应恰好有一个 {SAMPLER}。",
                        f"把 latent_2 接到二采 {SAMPLER} 的输出；去掉多余的采样器。")
        if not second_samplers <= _closure(graph, [second_video[0]]):
            raise _fail("成片视频不是二采的结果", "片段保存的 video 往上追，没有经过二采采样器。",
                        "把二采解码出的视频接到片段保存的 video。")
        replay = copy.deepcopy(graph)
        replay[prep[0]]["inputs"]["first_pass"] = [picker, 4]
        replay_saver = replay[saver]["inputs"]
        replay_saver["latent_1"] = [picker, 4]
        replay_saver.pop("draft_video", None)
        reach = _closure(replay, [saver])
        if _samplers(replay, reach) != second_samplers or first[0] in reach:
            raise _fail("二采分支还依赖一采",
                        "单独跑二采时一采会被跳过，但二采分支里还有 first_pass 以外的线取自一采。",
                        "检查二采分支，去掉直接来自一采采样器或其下游的连线。")
        replay = _slice(replay, reach)
        card = get_stage_card(project, refine_id, revision) if stage == "second" else None
        motion = _motion_pass(replay, reach, "second", (card.get("stage_context") or {}) if card else defaults)
        if motion is not None:
            motion_id, motion_passes["second"] = motion
            if motion_id in first_path:
                raise _fail("一采和二采共用了同一个 Motion Context V2",
                            "两路采样的锁帧位置不同，各自需要一个接续节点。",
                            "一采和二采分别连接自己的 Motion Context V2。")
            # Full runs execute the original branch; replay uses its own copy.
            for branch in (graph, replay):
                branch[motion_id]["inputs"]["defer_hold"] = True
        if stage == "second":
            _restore(replay, card["stage_recipe"])
            changes = compare_topology(card["stage_recipe"].get("structure"), structure)
            plan["comparison"] = {"digest": structure["digest"], "changes": changes}
            if changes:
                LOGGER.info("H3 draft second pass: workflow connections changed: %s", ", ".join(changes[:10]))
            seed_2 = _extract_branch_seed(replay, set(replay.keys()), second_samplers)
            meta_2 = _extract_branch_meta(replay, set(replay.keys()), second_samplers)
            parent = stage_parent(project, card)
            if parent:
                requested = _second_size(replay, prep[0])
                check_second_size(parent, requested)
                plan["second_size"] = requested
            plan.update(clip_id=refine_id, revision=revision)
            graph = replay
        else:
            plan["recipe"] = _recipe(replay)
            seed_2 = _extract_branch_seed(replay, set(replay.keys()), second_samplers)
            meta_2 = _extract_branch_meta(replay, set(replay.keys()), second_samplers)
            if normalize_mode(pin.get("mode")) == MODE_CONTINUE:
                requested = _second_size(graph, prep[0])
                check_second_size(continued_card(project, pin.get("clip_selection", LATEST)), requested)
                plan["second_size"] = requested

    seeds = {}
    if seed_1 is not None:
        seeds["一采"] = seed_1
    if seed_2 is not None:
        seeds["二采"] = seed_2
    primary_seed = seed_1 if seed_1 is not None else seed_2
    if primary_seed is not None:
        plan["seed"] = primary_seed
    if seeds:
        plan["seeds"] = seeds
    gen_meta = {}
    if meta_1:
        gen_meta["一采"] = meta_1
    if meta_2:
        gen_meta["二采"] = meta_2
    if gen_meta:
        plan["gen_meta"] = gen_meta

    if stage in ("first", "single"):
        media = _draft_media(graph, sin, first_samplers, stage)
        for key in ("latent_2", "draft_video", "video", "images", "audio"):
            sin.pop(key, None)
        sin.update(media)
        reach = _closure(graph, [saver])
        if _samplers(graph, reach) != first_samplers or any(graph[nid]["class_type"] == PREPARE for nid in reach):
            raise _fail("草稿保存还依赖二采", "只跑一采时，片段保存的所有输入都必须能独立于二采运行。",
                        "检查片段保存的连线，移除来自二采分支的依赖。")
        graph = _slice(graph, reach)
        if stage == "first":
            plan["recipe"] = _recipe(graph)
    if stage == "full":
        if _is_link(sin.get("draft_video")):
            _draft_media(graph, sin, first_samplers, stage)
        _closure(graph, graph)
    if "recipe" in plan:
        plan["recipe"]["structure"] = structure
    if motion_passes:
        plan["motion_passes"] = motion_passes
    graph[picker]["inputs"]["stage_plan"] = json.dumps(plan, ensure_ascii=False)
    # Removing all unneeded nodes also protects hosts that do not support partial targets.
    # Keep every original output for normal dual mode (compare, cache cleanup, etc.).
    return graph, (None if stage == "full" else [saver])


class ClipStageError(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id="MiniMaxClipStageError", display_name="H3 抽卡检查", category="MiniMaxH3/ClipStream",
                         inputs=[io.String.Input("message")], is_output_node=True)

    @classmethod
    def validate_inputs(cls, message):
        return message or "抽卡工作流未通过检查。"

    @classmethod
    def execute(cls, message):
        raise ValueError(message)


def _targets_touch_stage(prompt, targets):
    """True when partial_execution_targets is absent or actually reaches PICKER / SAVER."""
    if not isinstance(targets, (list, tuple)) or not targets:
        return True
    valid = [str(tid) for tid in targets if str(tid) in prompt]
    if not valid:
        return True
    try:
        reached = _closure(prompt, valid)
    except ValueError:
        return True
    return any(
        isinstance(prompt.get(nid), dict) and prompt[nid].get("class_type") in (*PICKERS, SAVER)
        for nid in reached
    )


def route_submission(data):
    prompt = data.get("prompt")
    if not isinstance(prompt, dict) or not any(isinstance(node, dict) and node.get("class_type") in (*PICKERS, SAVER)
                                              for node in prompt.values()):
        return data
    if not _targets_touch_stage(prompt, data.get("partial_execution_targets")):
        return data
    try:
        from .receipts import submission_owner
        outcome = plan_submission(prompt, submission_owner(data))
        if outcome is None:
            return data
        graph, targets = outcome
        if targets is None:
            return {**data, "prompt": graph}
        return {**data, "prompt": graph, "partial_execution_targets": targets}
    except Exception as exc:
        if isinstance(exc, ValueError):
            LOGGER.warning("H3 draft workflow rejected: %s", str(exc).split("\n", 1)[0])
            message = f"H3 抽卡：{exc}"
        else:
            LOGGER.exception("H3 draft workflow check crashed")
            message = (f"H3 抽卡：提交前检查出错\n原因：{type(exc).__name__}: {exc}\n"
                       "解决：这是插件问题，不是你的设置问题。请把控制台里的报错和工作流发给作者。")
        error_id = next((nid for nid, node in prompt.items()
                         if isinstance(node, dict) and node.get("class_type") in PICKERS), "1")
        error = {"class_type": ERROR, "inputs": {"message": message}}
        return {**data, "prompt": {error_id: error}, "partial_execution_targets": [error_id]}


def register_clip_stage_router():
    from server import PromptServer
    server = PromptServer.instance
    if route_submission not in server.on_prompt_handlers:
        server.add_on_prompt_handler(route_submission)
