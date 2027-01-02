"""「H3 参考素材」and「H3 参考生成视频（素材包）」.

The hub decodes every card once and emits a single H3_REFS bundle. The Ref2V node
unpacks that bundle into the native MiniMaxH3ReferenceToVideo, so the H3 order and
the <Picture i> / <Video k> / <Audio j> numbering stay exactly the native ones.

Decoding reuses the Long Video Manager helpers. Imports are lazy so a missing helper
or a ComfyUI without MiniMax H3 only fails these nodes, never the whole extension.
"""
from __future__ import annotations

import gc
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import sys

from comfy_api.latest import io

from .core import (MAX_AUDIOS, MAX_IMAGES, MAX_VIDEOS, ORIENTATIONS, RATIO_NAMES, assign_labels,
                   build_settings, check_settings, h3_canvas_long_side, library_key, library_keys,
                   manifest_text, pad_to_17n5, parse_document, plan_length, refs_payload)

NODE_ID = "AmiaomiaoH3_ReferenceHub"
REF2V_NODE_ID = "AmiaomiaoH3_ReferenceToVideo"
SETTINGS_NODE_ID = "AmiaomiaoH3_GenerationSettings"
SINGLE_SETTINGS_NODE_ID = "AmiaomiaoH3_GenerationSettingsSingle"
PROMPT_NODE_ID = "AmiaomiaoH3_Prompt"
H3Refs = io.Custom("H3_REFS")
H3Settings = io.Custom("H3_GENERATION_SETTINGS")
logger = logging.getLogger(__name__)

RESAMPLE_OPTIONS = ["Lanczos", "Bicubic", "Bilinear", "Nearest"]
EMPTY_DOC = json.dumps({"version": 1, "images": [], "audios": [], "videos": []})


def _helpers():
    from ..long_video.comfyui import ref_nodes, segment_store, uploaded_video_store, video_decode
    from ..long_video.core import ref_media
    return ref_nodes, segment_store, uploaded_video_store, video_decode, ref_media


def _check_key(card, record, label):
    if card["key"] and card["key"] not in library_keys(card["source"], record):
        raise ValueError(
            f"{label}：素材库「{card['project']}」里的编号 {card['segment_id']} 已经换成了别的视频"
            "（删除或排序后编号会顺延），请在视频页重新选择。")


def _decode_side(card, record):
    """0 = auto: decode an upload straight to the size H3 will resize it to anyway."""
    if card["max_side"]:
        return card["max_side"]
    return h3_canvas_long_side(record.get("width"), record.get("height"))


def _segment_record(segment_store, card):
    index = segment_store.load_project_index(card["project"])
    return next((row for row in index.get("segments", [])
                 if row.get("segment_id") == card["segment_id"]), None)


def _load_video(card, label="视频"):
    _, segment_store, uploads, video_decode, _ = _helpers()
    if card["source"] == "uploads":
        path, record = uploads.resolve_upload(card["project"], card["segment_id"])
        _check_key(card, record, label)
        video, audio, _info = video_decode.decode_video(path, max_side=_decode_side(card, record))
    else:
        # Never substitute another cut just because it now occupies the same slot.
        with segment_store._project_lock(card["project"]):
            record = _segment_record(segment_store, card)
            if record is None:
                raise ValueError(f"{label}：裁切片段库「{card['project']}」里没有编号 {card['segment_id']} 的片段，请重新选择。")
            _check_key(card, record, label)
            expected = library_key("segments", record)
            video, audio, loaded = segment_store.load_segment(card["project"], card["segment_id"])
            if not loaded or library_key("segments", loaded) != expected:
                raise ValueError(f"{label}：读取期间片段已变化，请重新选择。")
    return video, audio


def _video_stamp(card):
    """What the cache key needs from one library video: the record and its file on disk.

    A segment re-cut into the same slot, a renumbered library or a replaced file all change
    this, so a cached bundle is reused only while the exact same bytes would be decoded.
    """
    _, segment_store, uploads, _decode, _ = _helpers()
    if card["source"] == "uploads":
        path, record = uploads.resolve_upload(card["project"], card["segment_id"])
        fields = (record.get("storage_name"), _decode_side(card, record))
    else:
        record = _segment_record(segment_store, card)
        if record is None:
            raise LookupError("segment is gone")
        folder = os.path.join(segment_store.get_project_dir(card["project"], create=False),
                              str(record.get("dir") or record.get("tag") or ""))
        path = os.path.join(folder, str(record.get("tensors_file") or ""))
        fields = (record.get("uid"), record.get("dir"), record.get("saved_at"), record.get("frames"))
    stat = os.stat(path)
    return repr((fields, stat.st_size, stat.st_mtime_ns))


def build_bundle(doc, target_megapixels=0.25, resampling_method="Lanczos", upscale_small_images=False):
    """Decode the active cards into one H3_REFS bundle (tensors + description)."""
    rows = assign_labels(doc)
    ref_nodes, _store, _uploads, _decode, ref_media = _helpers()
    roots = ref_nodes._media_roots()
    images, videos, audios = [], [], []
    summary = []
    for row in rows:
        card = row["card"]
        if row["kind"] == "image":
            path = ref_media.resolve_media_path(roots, card)
            tensor, plan, _source = ref_nodes.build_image_slot(
                path, target_megapixels, resampling_method, upscale_small_images, crop=card.get("crop"))
            images.append(tensor)
            summary.append({"id": card["id"], "label": row["label"], "size": [plan["width"], plan["height"]]})
        elif row["kind"] == "audio":
            path = ref_media.resolve_media_path(roots, card)
            audio = ref_nodes.build_audio_slot(path, card["start"], card["duration"])
            audios.append(audio)
            summary.append({"id": card["id"], "label": row["label"],
                            "seconds": round(audio["waveform"].shape[-1] / audio["sample_rate"], 3)})
        else:
            video, audio = _load_video(card, row["label"][1:-1])
            if card["use_audio"] and (audio is None or audio["waveform"].shape[-1] == 0):
                raise ValueError(
                    f"{row['label']}「{card['name'] or '视频参考'}」已开启「携带原声」，但没有读到可用音轨。"
                    "请重新选择有声视频，或关闭「携带原声」。")
            videos.append({"frames": video, "audio": audio if card["use_audio"] else None})
            summary.append({"id": card["id"], "label": row["label"], "audio_label": row["audio_label"],
                            "frames": int(video.shape[0]), "size": [int(video.shape[2]), int(video.shape[1])]})
    bundle = refs_payload(doc, rows)
    bundle.update(images=images, videos=videos, audios=audios)
    return bundle, summary


def _pad_video(frames):
    """Repeat the last frame so the native node's 17n+5 cut removes no real frame."""
    extra = pad_to_17n5(int(frames.shape[0]))
    if not extra:
        return frames
    import torch
    return torch.cat([frames, frames[-1:].expand(extra, *frames.shape[1:])], dim=0)


def bundle_inputs(bundle, pad_videos=False):
    """Native Autogrow dictionaries in H3 order (images, videos + soundtracks, audios)."""
    if not isinstance(bundle, dict) or bundle.get("version") != 1:
        raise ValueError("素材包格式不对：请连接「H3 参考素材」节点的素材包输出。")
    images = list(bundle.get("images") or [])
    videos = list(bundle.get("videos") or [])
    audios = list(bundle.get("audios") or [])
    if len(images) > MAX_IMAGES or len(videos) > MAX_VIDEOS or len(audios) > MAX_AUDIOS:
        raise ValueError("素材包超出 H3 上限：图片 9、视频 3、音频 3。")
    if sum(1 for video in videos if video.get("audio") is not None) + len(audios) > MAX_AUDIOS + MAX_VIDEOS:
        raise ValueError("素材包里的音频数量超出上限。")
    return {
        "ref_images": {f"ref_image_{i}": value for i, value in enumerate(images)},
        "ref_videos": {f"ref_video_{i}": _pad_video(video["frames"]) if pad_videos else video["frames"]
                       for i, video in enumerate(videos)},
        "ref_video_audios": {f"ref_video_audio_{i}": video["audio"] for i, video in enumerate(videos)
                             if video.get("audio") is not None},
        "ref_audios": {f"ref_audio_{i}": value for i, value in enumerate(audios)},
    }


class H3ReferenceHub(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id=NODE_ID, display_name="H3 参考素材",
            category="Amiaomiao H3/参考素材",
            description="在一个节点里管理参考图片、音频和视频，打包成一个素材包，连到「H3 参考生成视频（素材包）」。",
            inputs=[
                io.String.Input("references", default=EMPTY_DOC, multiline=True,
                                tooltip="面板写入的素材记录（JSON），随工作流保存。"),
                io.Float.Input("target_megapixels", default=0.25, min=0.02, max=8.0, step=0.01,
                               round=0.01, display_name="图片目标像素量（MP）"),
                io.Combo.Input("resampling_method", options=RESAMPLE_OPTIONS, default="Lanczos",
                               display_name="图片重采样"),
                io.Boolean.Input("upscale_small_images", default=False, display_name="小于目标时放大",
                                 tooltip="开启：比目标像素小的图片放大到目标像素；关闭：小图保持原尺寸，只微调到 32 的倍数。"),
            ],
            outputs=[
                H3Refs.Output(display_name="素材包"),
                io.String.Output(display_name="素材清单"),
            ],
        )

    @classmethod
    def validate_inputs(cls, references, **_kwargs):
        try:
            parse_document(references)
        except ValueError as exc:
            return str(exc)
        return True

    @classmethod
    def fingerprint_inputs(cls, references, target_megapixels=0.25, resampling_method="Lanczos",
                           upscale_small_images=False):
        try:
            doc = parse_document(references)
            ref_nodes, *_rest, ref_media = _helpers()
            roots = ref_nodes._media_roots()
        except Exception:
            return float("nan")
        digest = hashlib.sha256(repr((target_megapixels, resampling_method,
                                      bool(upscale_small_images))).encode())
        for card in doc["videos"]:
            digest.update(json.dumps([card["skip"], card["name"], card["purpose"], card["note"],
                                      card["source"], card["project"], card["segment_id"],
                                      card["use_audio"], card["max_side"], card["key"]],
                                     ensure_ascii=False).encode())
            if card["skip"]:
                continue
            try:
                digest.update(_video_stamp(card).encode())
            except Exception:
                return float("nan")  # let execute report the problem
        for card in doc["images"] + doc["audios"]:
            digest.update(json.dumps([card["skip"], card["name"], card["purpose"], card["note"]],
                                     ensure_ascii=False).encode())
            if card["skip"]:
                continue
            digest.update(repr((card["filename"], card["subfolder"], card["type"],
                                card.get("start"), card.get("duration"), card.get("crop"))).encode())
            try:
                stat = os.stat(ref_media.resolve_media_path(roots, card))
                digest.update(f"{stat.st_size}:{stat.st_mtime_ns}".encode())
            except (OSError, ValueError):
                digest.update(b"missing")
        return digest.hexdigest()

    @classmethod
    def execute(cls, references, target_megapixels=0.25, resampling_method="Lanczos",
                upscale_small_images=False):
        doc = parse_document(references)
        bundle, summary = build_bundle(doc, target_megapixels, resampling_method, upscale_small_images)
        logger.info("[H3 Reference Hub] %d images, %d videos, %d audios",
                    len(bundle["images"]), len(bundle["videos"]), len(bundle["audios"]))
        return io.NodeOutput(bundle, bundle["manifest"],
                             ui={"h3_refs": [{"items": summary, "manifest": bundle["manifest"]}]})


class H3ReferenceHubV2(H3ReferenceHub):
    @classmethod
    def define_schema(cls):
        schema = super().define_schema()
        schema.node_id = "AmiaomiaoH3_ReferenceHubV2"
        schema.display_name = "H3 参考素材 V2"
        schema.description = "在同一面板编排图片、视频和音频，使用素材库与原位编辑。"
        return schema


class H3ReferenceToVideo(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id=REF2V_NODE_ID, display_name="H3 参考生成视频（素材包）",
            category="Amiaomiao H3/参考素材",
            description="接收「H3 参考素材」的素材包，按原生 MiniMax H3 Reference to Video 的顺序与编号生成条件。",
            inputs=[
                io.Clip.Input("clip"),
                H3Refs.Input("refs", display_name="素材包"),
                io.Vae.Input("vae", optional=True, tooltip="视频 VAE。不接时参考图片和视频只作用于文本编码。"),
                io.Vae.Input("audio_vae", optional=True, tooltip="音频 VAE。不接时参考音频只作用于文本编码。"),
                io.String.Input("prompt", multiline=True, dynamic_prompts=True),
                io.Int.Input("width", default=1344, min=32, max=16384, step=32),
                io.Int.Input("height", default=768, min=32, max=16384, step=32),
                io.Int.Input("length", default=124, min=5, max=3600, step=17,
                             tooltip="24fps 帧数（124 约 5 秒，训练范围约 124-362）。"),
                io.Combo.Input("ref_image_size", options=["match", "max"], default="match",
                               tooltip="match：参考图按生成画面面积缩小；max：按参考管线 2048 短边，身份更准但更慢。"),
                # Appended last: saved workflows restore widget values by position.
                io.Boolean.Input("follow_reference", default=False, display_name="跟随参考视频长度",
                                 label_on="是", label_off="否",
                                 tooltip="是：生成长度 = Video 1 的长度（对齐到 17n+5），上面的 length 不再生效；"
                                         "把「参考帧数」输出接到 Motion Context Trim 的 frames_cap，成片与参考视频一样长。\n"
                                         "否：按上面的 length 生成。"),
                io.Boolean.Input("pad_reference", default=True, display_name="保留参考视频结尾",
                                 tooltip="H3 只能按固定帧数读取参考视频。长度不合适时，原生节点会裁掉一点结尾。"
                                         "开启后会重复最后一帧补足长度，原来的动作都会保留。"),
                H3Settings.Input("settings", optional=True, display_name="生成设置",
                                 tooltip="接「H3 生成设置」后，宽高、length、跟随参考视频长度、保留参考视频结尾都以它为准，"
                                         "本节点上的这几项会隐藏。"),
                io.Combo.Input("sampling_pass", options=["一采", "二采"], default="一采", display_name="用于",
                               tooltip="接了生成设置时决定用哪组宽高：一采用基础尺寸，二采用放大后的尺寸。"),
            ],
            outputs=[
                io.Conditioning.Output(display_name="positive"),
                io.Latent.Output(),
                io.Int.Output(display_name="length",
                              tooltip="这次实际使用的生成长度，可接给其他需要同一长度的节点。"),
                io.Int.Output(display_name="参考帧数",
                              tooltip="跟随参考视频时为 Video 1 的真实帧数，接 Motion Context Trim 的 frames_cap，"
                                      "解码后切掉补帧带来的尾巴；自定义时为 0（不裁尾）。"),
            ],
        )

    @classmethod
    def execute(cls, clip, refs, prompt, width, height, length, ref_image_size="match",
                vae=None, audio_vae=None, follow_reference=False, pad_reference=True,
                settings=None, sampling_pass="一采"):
        try:
            from comfy_extras.nodes_minimax_h3 import MiniMaxH3ReferenceToVideo
        except ImportError as exc:
            raise RuntimeError("当前 ComfyUI 没有 MiniMax H3 原生节点，请先更新 ComfyUI。") from exc
        if settings is not None:
            check_settings(settings)
            second = sampling_pass == "二采"
            if second and settings.get("single_pass"):
                raise ValueError("「H3 生成设置（单采）」只支持一采。请把参考生成视频切到「一采」，或换用「H3 生成设置」。")
            width = settings["width_2"] if second else settings["width"]
            height = settings["height_2"] if second else settings["height"]
            length = settings["length"]
            follow_reference, pad_reference = settings["follow_reference"], settings["pad_reference"]
        inputs = bundle_inputs(refs, pad_videos=bool(pad_reference))
        if inputs["ref_video_audios"] and (vae is None or audio_vae is None):
            missing = "、".join(name for name, value in (("vae（视频 VAE）", vae),
                                                         ("audio_vae（音频 VAE）", audio_vae))
                               if value is None)
            raise ValueError(f"要编码参考视频原声，请在「H3 参考生成视频（素材包）」接入 {missing}。")
        videos = (refs or {}).get("videos") or []
        first = int(videos[0]["frames"].shape[0]) if videos else 0
        length, frames_cap = plan_length(bool(follow_reference), length, first)
        result = MiniMaxH3ReferenceToVideo.execute(
            clip, prompt, width, height, length, ref_image_size=ref_image_size,
            vae=vae, audio_vae=audio_vae, **inputs)
        return io.NodeOutput(*result.result, length, frames_cap)


class H3GenerationSettings(io.ComfyNode):
    """Duration, picture size for both passes and the reference options, in one place."""

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id=SETTINGS_NODE_ID, display_name="H3 生成设置",
            category="Amiaomiao H3/参考素材",
            description="设定视频时长、画幅（比例 + 横竖 + 像素量）和二采放大倍率，一根线同时送给一采和二采。",
            inputs=[
                io.Float.Input("seconds", default=5.0, min=0.2, max=150.0, step=0.1, round=0.01,
                               display_name="视频时长（秒）"),
                io.Boolean.Input("follow_reference", default=False, display_name="跟随 Video 1",
                                 label_on="是", label_off="否"),
                io.Combo.Input("ratio", options=RATIO_NAMES, default="16:9", display_name="比例"),
                io.Combo.Input("orientation", options=ORIENTATIONS, default="横", display_name="方向"),
                io.Float.Input("megapixels", default=0.98, min=0.1, max=8.0, step=0.01, round=0.01,
                               display_name="像素量（MP）"),
                io.Float.Input("upscale", default=2.0, min=1.0, max=4.0, step=0.05, round=0.01,
                               display_name="二采放大倍率"),
                io.Boolean.Input("pad_reference", default=True, display_name="保留参考视频结尾",
                                 tooltip="H3 只能按固定帧数读取参考视频。长度不合适时，原生节点会裁掉一点结尾。"
                                         "开启后会重复最后一帧补足长度，原来的动作都会保留。"),
                io.Int.Input("custom_width", default=1344, min=64, max=8192, step=32, display_name="自定义宽"),
                io.Int.Input("custom_height", default=768, min=64, max=8192, step=32, display_name="自定义高"),
                H3Refs.Input("refs", optional=True, display_name="素材包",
                             tooltip="跟随 Video 1 时用来读取参考视频长度（可选）。"),
            ],
            outputs=[
                H3Settings.Output(display_name="生成设置"),
                io.Int.Output(display_name="一采宽", tooltip="一采画面宽度（已对齐 32）。接了「生成设置」的 Ref2V 不需要再接这个。"),
                io.Int.Output(display_name="一采高", tooltip="一采画面高度（已对齐 32）。接了「生成设置」的 Ref2V 不需要再接这个。"),
                io.Int.Output(display_name="二采宽",
                              tooltip="接原生「MiniMax H3 Latent Upscale With Model」的 width。"
                                      "二采 Ref2V 接「生成设置」并选“二采”时会用同一个值，放大后的 latent 与二采尺寸一致。"),
                io.Int.Output(display_name="二采高",
                              tooltip="接原生「MiniMax H3 Latent Upscale With Model」的 height。"
                                      "二采 Ref2V 接「生成设置」并选“二采”时会用同一个值，放大后的 latent 与二采尺寸一致。"),
                io.Int.Output(display_name="length", tooltip="生成帧数（24fps，对齐到 17n+5）。"),
                io.Float.Output(display_name="视频时长（秒）", tooltip="length ÷ 24。可接提示词编排器的时长。"),
            ],
        )

    @classmethod
    def execute(cls, seconds, follow_reference, ratio, orientation, megapixels, upscale,
                pad_reference=True, custom_width=1344, custom_height=768, refs=None):
        settings = build_settings(seconds, follow_reference, ratio, orientation, megapixels, upscale,
                                  pad_reference, custom_width, custom_height)
        videos = (refs or {}).get("videos") or [] if isinstance(refs, dict) else []
        ui = {k: settings[k] for k in ("width", "height", "width_2", "height_2", "length", "seconds")}
        if settings["follow_reference"]:
            if not videos:
                raise ValueError("「H3 生成设置」开启了成片长度跟随 Video 1，但素材包里没有启用的视频。请启用一个视频，或关闭这个开关。")
            frames = int(videos[0]["frames"].shape[0])
            settings["length"], settings["seconds"] = plan_length(True, 0, frames)[0], frames / 24.0
            item = next((row for row in (refs.get("items") or []) if row.get("kind") == "video"), {})
            ui.update(length=settings["length"], seconds=settings["seconds"], reference_frames=frames,
                      reference_name=item.get("name") or "Video 1")
        return io.NodeOutput(settings, settings["width"], settings["height"], settings["width_2"],
                             settings["height_2"], settings["length"], settings["length"] / 24.0,
                             ui={"h3_settings": [ui]})


# Register as a peer: ComfyUI caches output metadata on the node class, and a
# subclass would inherit the dual node's cached RETURN_TYPES once it is loaded.
class H3GenerationSettingsSingle(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        schema = H3GenerationSettings.define_schema()
        schema.node_id = SINGLE_SETTINGS_NODE_ID
        schema.display_name = "H3 生成设置（单采）"
        schema.description = "为单采设定视频时长、参考视频与成片画幅。接入「H3 参考生成视频」的一采。"
        schema.inputs = [item for item in schema.inputs if item.id != "upscale"]
        schema.outputs = [
            schema.outputs[0],
            io.Int.Output(display_name="成片宽", tooltip="对齐到 32 的成片宽度。"),
            io.Int.Output(display_name="成片高", tooltip="对齐到 32 的成片高度。"),
            *schema.outputs[5:],
        ]
        return schema

    @classmethod
    def execute(cls, seconds, follow_reference, ratio, orientation, megapixels,
                pad_reference=True, custom_width=1344, custom_height=768, refs=None):
        result = H3GenerationSettings.execute(seconds, follow_reference, ratio, orientation, megapixels,
                                              1.0, pad_reference, custom_width, custom_height, refs)
        settings, width, height, _, _, length, duration = result.result
        ui = result.ui["h3_settings"][0]
        return io.NodeOutput({**settings, "single_pass": True}, width, height, length, duration,
                             ui={"h3_settings": [{k: v for k, v in ui.items() if k not in ("width_2", "height_2")}]})


class H3TwoPassSigmas(io.ComfyNode):
    """v3.2's sigma subgraph in one node: one schedule for both passes, low-noise extra steps, split."""

    @classmethod
    def define_schema(cls):
        import comfy.samplers
        from .two_pass import SPACINGS
        return io.Schema(
            node_id="AmiaomiaoH3_TwoPassSigmas", display_name="H3 两采 Sigma",
            category="Amiaomiao H3/参考素材",
            description="一采、二采共用一条噪声序列：按总步数生成，在低噪阶段加步细化，再在一采步数处切开。",
            inputs=[
                io.Model.Input("model"),
                io.Combo.Input("scheduler", options=comfy.samplers.SCHEDULER_NAMES, default="simple"),
                io.Int.Input("first_steps", default=6, min=1, max=200, display_name="一采步数",
                             tooltip="建议 4–8。"),
                io.Int.Input("second_steps", default=4, min=1, max=200, display_name="二采步数",
                             tooltip="建议 3–5。"),
                io.Int.Input("extra_steps", default=1, min=0, max=15, display_name="低噪加步",
                             tooltip="在低噪阶段额外加的步数，让细节成形的阶段走得更细，减轻快速运动边缘的颗粒和闪烁。0 = 不加。"),
                io.Float.Input("start_at_sigma", default=0.7, min=0.0, max=20.0, step=0.01,
                               display_name="加步起点 sigma", advanced=True),
                io.Float.Input("end_at_sigma", default=0.0, min=0.0, max=5.0, step=0.01,
                               display_name="加步终点 sigma", advanced=True),
                io.Combo.Input("spacing", options=list(SPACINGS), default="cosine", display_name="加步分布",
                               advanced=True, tooltip="cosine 越接近 0 越密。"),
                io.Combo.Input("curve_mode", options=["共用切分", "独立完整曲线"], default="共用切分",
                               optional=True, display_name="曲线模式", advanced=True,
                               tooltip="共用切分：按总步数生成一条曲线再切开（原版）；独立完整曲线：一采完整 1.0→0.0，二采按 denoise 独立收敛到 0.0。"),
                io.Float.Input("second_denoise", default=0.55, min=0.05, max=1.0, step=0.05,
                               optional=True, display_name="二采 denoise", advanced=True,
                               tooltip="仅在「独立完整曲线」模式下生效。1.0 = 全噪声重绘；0.45–0.65 = 保留一采构图精修细节。"),
                io.Combo.Input("second_scheduler", options=["跟随一采"] + list(comfy.samplers.SCHEDULER_NAMES),
                               default="跟随一采", optional=True, display_name="二采 Scheduler", advanced=True,
                               tooltip="仅在「独立完整曲线」模式下生效，默认跟随一采。"),
                io.Int.Input("first_extra_steps", default=0, min=0, max=15,
                             optional=True, display_name="一采低噪加步", advanced=True,
                             tooltip="仅在「独立完整曲线」模式下生效，给一采单独加低噪细化步数。"),
            ],
            outputs=[
                io.Sigmas.Output(display_name="一采 sigmas"),
                io.Sigmas.Output(display_name="二采 sigmas"),
            ],
        )

    @classmethod
    def execute(cls, model, scheduler, first_steps, second_steps, extra_steps=1, start_at_sigma=0.7,
                end_at_sigma=0.0, spacing="cosine", curve_mode="共用切分", second_denoise=0.55,
                second_scheduler="跟随一采", first_extra_steps=0):
        import comfy.samplers
        from .two_pass import refine_sigmas, split_two_pass
        ms = model.get_model_object("model_sampling")
        p1 = int(first_steps)
        p2 = int(second_steps)
        if curve_mode == "独立完整曲线":
            sigmas_1 = comfy.samplers.calculate_sigmas(ms, scheduler, p1).cpu()
            if int(first_extra_steps) > 0:
                sigmas_1 = refine_sigmas(sigmas_1, int(first_extra_steps), float(start_at_sigma), float(end_at_sigma), spacing)
            s2_name = scheduler if (not second_scheduler or second_scheduler == "跟随一采") else second_scheduler
            d2 = float(second_denoise)
            if d2 >= 0.999:
                sigmas_2 = comfy.samplers.calculate_sigmas(ms, s2_name, p2).cpu()
            else:
                new_steps = max(p2, int(p2 / max(0.05, d2)))
                sigmas_2 = comfy.samplers.calculate_sigmas(ms, s2_name, new_steps).cpu()[-(p2 + 1):]
            if int(extra_steps) > 0:
                sigmas_2 = refine_sigmas(sigmas_2, int(extra_steps), float(start_at_sigma), float(end_at_sigma), spacing)
            return io.NodeOutput(sigmas_1, sigmas_2)
        sigmas = comfy.samplers.calculate_sigmas(ms, scheduler, p1 + p2).cpu()
        sigmas = refine_sigmas(sigmas, int(extra_steps), float(start_at_sigma), float(end_at_sigma), spacing)
        return io.NodeOutput(*split_two_pass(sigmas, p1))


class H3SecondPassPrepare(io.ComfyNode):
    """Upscale the pass-1 latent to the pass-2 template size and reconcile it with the template."""

    @classmethod
    def define_schema(cls):
        from .two_pass import AUDIO_POLICIES, SECOND_PASS_AUDIO_SOURCES
        return io.Schema(
            node_id="AmiaomiaoH3_SecondPassPrepare", display_name="H3 二采准备",
            category="Amiaomiao H3/参考素材",
            description="把一采结果放大到二采尺寸（原生 MiniMax H3 latent 放大），再与二采模板、二采条件对齐并检查，"
                        "输出可以直接二采的 latent 和 positive。",
            inputs=[
                io.LatentUpscaleModel.Input("upscale_model", display_name="放大模型",
                                            tooltip="接原生「Load Latent Upscale Model」。"),
                io.Latent.Input("first_pass", display_name="一采 latent", tooltip="一采采样器的输出。"),
                io.Latent.Input("template", display_name="二采模板",
                                tooltip="二采「H3 参考生成视频（素材包）」的 LATENT。放大尺寸直接取它的大小，不需要另接宽高。"),
                io.Conditioning.Input("positive", display_name="二采 positive",
                                      tooltip="二采这一路的条件（二采 Motion Context / 时间轴之后）。接错成一采的条件会报错。"),
                io.Combo.Input("audio_policy", options=list(AUDIO_POLICIES), default="auto", advanced=True,
                               tooltip="auto：模板音频被锁定或局部重混时用模板音频，否则沿用一采音频。"),
                io.Combo.Input("second_pass_audio_source", options=list(SECOND_PASS_AUDIO_SOURCES),
                               default="legacy_policy", advanced=True,
                               tooltip="legacy_policy：按 audio_policy 决定，二采继续完善音频（默认）。"
                                       "first_pass：锁定一采音频，二采只细化画面。"),
                io.Float.Input("second_pass_audio_strength", default=0.0, min=0.0, max=1.0, step=0.01, advanced=True,
                               tooltip="只在 second_pass_audio_source 不是 legacy_policy 时生效。0 = 完全锁定所选音频。"),
                # Appended last: saved workflows restore widget values by position.
                io.Boolean.Input("keep_video_refs", default=True, display_name="保留参考视频",
                                 label_on="保留", label_off="过滤",
                                 tooltip="保留（默认）：二采沿用全部参考素材。\n"
                                         "过滤：仅从二采条件中移除参考视频（含其原声），保留参考图、独立参考音频和已编码提示词，"
                                         "不重新编码文本，可明显降低二采 token 数与显存占用（适合一采已定好动作、二采只做高清细化的场景）。"),
            ],
            outputs=[
                io.Latent.Output(display_name="二采 latent"),
                io.Conditioning.Output(display_name="positive"),
                io.String.Output(display_name="报告"),
            ],
        )

    @classmethod
    def execute(cls, upscale_model, first_pass, template, positive, audio_policy="auto",
                second_pass_audio_source="legacy_policy", second_pass_audio_strength=0.0,
                keep_video_refs=True):
        from comfy_extras.nodes_minimax_h3 import MiniMaxH3LatentUpscaleWithModel
        from .two_pass import nested_parts, reconcile_two_pass
        first_video, _audio = nested_parts(first_pass["samples"], "一采 latent")
        template_video, _audio = nested_parts(template["samples"], "二采模板")
        if first_video.shape[2] != template_video.shape[2]:
            raise ValueError(f"一采有 {first_video.shape[2]} 个 latent 帧，二采模板有 {template_video.shape[2]} 个。"
                             "两采的 length 必须相同（都接「H3 生成设置」即可）。")
        height, width = int(template_video.shape[3]) * 16, int(template_video.shape[4]) * 16
        src_h, src_w = int(first_video.shape[3]) * 16, int(first_video.shape[4]) * 16
        if width < src_w or height < src_h:
            raise ValueError(f"二采模板 {width}x{height} 比一采 {src_w}x{src_h} 小。latent 放大模型只能放大，"
                             "请检查二采 Ref2V 是否选了“二采”。")
        upscaled = MiniMaxH3LatentUpscaleWithModel.execute(upscale_model, first_pass, width, height).result[0]
        latent, positive_out, report = reconcile_two_pass(
            upscaled, template, positive, audio_policy, second_pass_audio_source, second_pass_audio_strength,
            keep_video_refs=bool(keep_video_refs))
        if report["dropped_video_refs"]:
            logger.info("[H3 二采准备] 已过滤 %d 条参考视频（剩余参考素材 %d 条）。",
                        report["dropped_video_refs"], report["conditioning"]["refs"])
        report.update(first_pass_size=[src_w, src_h], second_pass_size=[width, height])
        return io.NodeOutput(latent, positive_out, json.dumps(report, ensure_ascii=False))


def _llm_module():
    """Lazy-load ComfyUI-LLM-text-processor helpers if installed."""
    import sys
    for key, mod in list(sys.modules.items()):
        if key.endswith("ComfyUI-LLM-text-processor.nodes") or key == "ComfyUI-LLM-text-processor.nodes":
            folder_key = key.rsplit(".", 1)[0] + ".folder_registry"
            return mod, sys.modules.get(folder_key)
    import importlib
    base = Path(__file__).resolve().parents[2] / "ComfyUI-LLM-text-processor"
    if base.is_dir():
        parent = str(base.parent)
        if parent not in sys.path:
            sys.path.insert(0, parent)
        pkg_name = "h3_llm_text_processor_bridge"
        if pkg_name not in sys.modules:
            import importlib.util
            init_spec = importlib.util.spec_from_file_location(
                pkg_name, base / "__init__.py", submodule_search_locations=[str(base)]
            )
            pkg = importlib.util.module_from_spec(init_spec)
            sys.modules[pkg_name] = pkg
            init_spec.loader.exec_module(pkg)
        return (
            importlib.import_module(f"{pkg_name}.nodes"),
            importlib.import_module(f"{pkg_name}.folder_registry"),
        )
    return None, None


def _llm_options():
    try:
        _nodes_mod, reg = _llm_module()
        if reg is not None:
            return list(reg.model_options()), list(reg.mmproj_options()), list(reg.system_prompt_options())
    except Exception as exc:
        logger.warning("[H3 Prompt] 读取本地 LLM 模型列表失败: %s", exc)
    return ["No GGUF models found"], ["none"], ["none"]


def _pick_default(options, keyword):
    for item in options:
        if keyword.lower() in str(item).lower():
            return item
    return options[0] if options else ""


def _pack_refs_to_image(refs, max_height=768, draw_labels=True, gap=16):
    """Unpack H3_REFS images into one labeled side-by-side IMAGE tensor for VLM inference."""
    if not isinstance(refs, dict):
        return None
    images = list(refs.get("images") or [])
    if not images:
        return None
    import numpy as np
    import torch
    from PIL import Image, ImageDraw, ImageFont

    items = list(refs.get("items") or [])
    labels = [
        str(it.get("label") or f"<Picture {i + 1}>")
        for i, it in enumerate(it for it in items if it.get("kind") == "image")
    ]
    font = ImageFont.load_default()
    tiles = []
    for idx, tensor in enumerate(images):
        t = tensor[0] if getattr(tensor, "ndim", 0) == 4 else tensor
        arr = (t.detach().cpu().clamp(0.0, 1.0).numpy() * 255.0).round().astype(np.uint8)
        im = Image.fromarray(arr, mode="RGBA").convert("RGB") if arr.shape[-1] == 4 else Image.fromarray(arr, mode="RGB")
        if max_height > 0 and im.height > 0 and im.height != max_height:
            new_w = max(1, round(im.width * (max_height / im.height)))
            im = im.resize((new_w, max_height), Image.Resampling.LANCZOS)
        if draw_labels:
            lbl = labels[idx] if idx < len(labels) else f"<Picture {idx + 1}>"
            draw = ImageDraw.Draw(im)
            try:
                bx = draw.textbbox((0, 0), lbl, font=font)
                tw, th = bx[2] - bx[0], bx[3] - bx[1]
            except Exception:
                tw, th = len(lbl) * 7, 12
            draw.rectangle([10, 10, 10 + tw + 16, 10 + th + 10], fill=(0, 0, 0))
            draw.text((18, 15), lbl, fill=(255, 255, 255), font=font)
        tiles.append(im)

    canvas_h = max(im.height for im in tiles)
    total_w = sum(im.width for im in tiles) + gap * (len(tiles) - 1)
    canvas = Image.new("RGB", (total_w, canvas_h), (20, 20, 20))
    x = 0
    for im in tiles:
        canvas.paste(im, (x, 0))
        x += im.width + gap
    arr = np.asarray(canvas, dtype=np.float32) / 255.0
    return torch.from_numpy(arr).unsqueeze(0)


_SHOT_TYPES = [
    "none",
    "Extreme Close-up (ECU) [超特写镜头]",
    "Close-up (CU) [特写镜头]",
    "Medium Close-up (MCU) [近景镜头]",
    "Medium Shot (MS) [中景镜头]",
    "Knee Shot / Cowboy Shot [七分景镜头]",
    "Full Shot / Wide Shot (WS) [全景/远景镜头]",
    "Extreme Wide Shot (EWS) [大远景/环境建立镜头]",
]
_PERSPECTIVES = [
    "none",
    "Eye-level shot [平视视角]",
    "Low angle shot [仰视视角]",
    "High angle shot [俯视视角]",
    "Over-the-shoulder shot (OTS) [过肩视角]",
    "POV shot (First-person point of view) [第一人称视角]",
    "Bird's-eye view / Top-down shot [鸟瞰/正上方俯视]",
    "Frog's-eye view [贴地极低视角]",
    "Dutch angle / Tilted shot [倾斜视角]",
]
_LENS_OPTICS = [
    "none",
    "Standard 35mm lens [35mm标准电影镜头]",
    "50mm portrait lens [50mm人像焦段]",
    "85mm telephoto lens, strong bokeh [85mm长焦背景虚化]",
    "24mm wide-angle lens [24mm广角镜头]",
    "Fisheye lens, extreme distortion [鱼眼镜头极限畸变]",
    "Shallow depth of field, rack focus [浅景深与焦点转移]",
    "Macro lens [微距镜头]",
    "35mm cinematic film grain [35mm胶片颗粒质感]",
    "Anamorphic lens flare [变形宽银幕横向炫光]",
]
_CAMERA_MOVEMENTS = [
    "none",
    "Static shot [固定镜头]",
    "Dolly push in [推镜头]",
    "Dolly pull back [拉镜头]",
    "Tracking shot / Following shot [移动跟随镜头]",
    "Pan left / Pan right [水平摇镜]",
    "Tilt up / Tilt down [垂直仰俯摇镜]",
    "Orbiting shot / 360-degree arc shot [360度环绕镜头]",
    "Handheld camera, subtle natural shake [手持摄影自然微抖]",
    "Documentary style, raw handheld with quick zoom [纪录片抓拍缩放]",
    "Dolly zoom / Vertigo effect [希区柯克变焦]",
]


def _parse_cam_option(option_str, language):
    if not option_str or option_str == "none":
        return ""
    m = re.search(r"^(.*?)\s*\[(.*?)\]$", str(option_str))
    if m:
        en_part, cn_part = m.group(1).strip(), m.group(2).strip()
        return cn_part if language == "CN" else en_part
    return str(option_str).strip()


def _write_temp_system_prompt(reg, text):
    """Write user's custom system prompt to models/LLM/prompts/_h3_custom_tmp.txt and return its name."""
    target_dir = Path(reg.prompt_root())
    target_dir.mkdir(parents=True, exist_ok=True)
    tmp_name = "_h3_custom_tmp.txt"
    tmp_path = target_dir / tmp_name
    tmp_path.write_text(text, encoding="utf-8")
    return tmp_name, tmp_path


_LLM_CACHE: dict[str, str] = {}
_LLM_LAST: dict[str, str] = {"text": ""}


def _register_llm_options_route():
    try:
        from aiohttp import web
        from server import PromptServer
        inst = getattr(PromptServer, "instance", None)
        if inst is None or getattr(inst, "_h3_llm_options_registered", False):
            return
        inst._h3_llm_options_registered = True

        @inst.routes.get("/amiaomiao_h3/llm_options")
        async def _get_llm_options(_request):
            models, mmprojs, prompts = _llm_options()
            prompts = [p for p in prompts if p != "_h3_custom_tmp.txt"]
            return web.json_response({
                "models": models,
                "mmprojs": mmprojs,
                "system_prompts": prompts,
            })
    except Exception as exc:
        logger.debug("[H3 Prompt] 注册 llm_options 路由跳过: %s", exc)


_register_llm_options_route()


def _refs_digest(refs):
    if not isinstance(refs, dict):
        return "none"
    h = hashlib.sha256()
    h.update(str(refs.get("manifest") or "").encode("utf-8", errors="ignore"))
    for img in (refs.get("images") or []):
        try:
            t = img.detach()
            h.update(str(tuple(t.shape)).encode())
            h.update(str(float(t.float().mean().item())).encode())
        except Exception:
            pass
    return h.hexdigest()[:16]


class H3Prompt(io.ComfyNode):
    """Plain H3 prompt text with optional built-in local LLM/VLM prompt inference."""

    @classmethod
    def define_schema(cls):
        models, mmprojs, sys_prompts = _llm_options()
        sys_prompts = [p for p in sys_prompts if p != "_h3_custom_tmp.txt"]
        return io.Schema(
            node_id=PROMPT_NODE_ID, display_name="H3 提示词",
            category="Amiaomiao H3/参考素材",
            description="直接输入或粘贴 H3 提示词；连接「H3 参考素材」后可用 @ 插入素材编号。也可开启「启用本地推理」，直接读取参考素材并调用本地 GGUF 模型生成提示词。",
            inputs=[
                io.String.Input("text", multiline=True, dynamic_prompts=True, default="",
                                display_name="提示词"),
                H3Refs.Input("refs", optional=True, display_name="素材包",
                             tooltip="连接「H3 参考素材」，面板里才能 @ 引用素材；启用本地推理时也会自动读取其中的参考图。"),
                io.Boolean.Input("use_local_llm", optional=True, default=False,
                                 display_name="启用本地推理",
                                 label_on="开启", label_off="关闭",
                                 tooltip="开启后使用下方本地 GGUF 模型对「提示词」和素材包参考图进行推理，输出最终提示词。"),
                io.Combo.Input("llm_model", optional=True, options=models,
                               default=_pick_default(models, "gemma-4-12B"),
                               display_name="LLM 模型", advanced=True),
                io.Combo.Input("llm_mmproj", optional=True, options=mmprojs,
                               default=_pick_default(mmprojs, "gemma-4-12B") if len(mmprojs) > 1 else "none",
                               display_name="视觉投影 (mmproj)", advanced=True),
                io.Combo.Input("llm_system_prompt", optional=True, options=sys_prompts,
                               default=_pick_default(sys_prompts, "H3_NSFW_Physics_Engine"),
                               display_name="系统提示词预设", advanced=True),
                io.Combo.Input("llm_custom_sys_mode", optional=True, options=["追加", "覆盖"],
                               default="追加", display_name="自定义预设模式", advanced=True,
                               tooltip="追加：保留上方预设文件并在末尾追加自定义内容；覆盖：完全用自定义内容替代预设文件。"),
                io.String.Input("llm_custom_system_prompt", optional=True, multiline=True, default="",
                                display_name="自定义 AI 预设提示词", advanced=True,
                                tooltip="非空时按「自定义预设模式」追加或覆盖上方系统提示词预设。"),
                io.Boolean.Input("llm_cache_enabled", optional=True, default=True,
                                 display_name="缓存相同输入结果", advanced=True,
                                 tooltip="开启时，输入文字、参考图和推理参数完全相同的情况下直接复用缓存，不重复调用 LLM。"),
                io.Boolean.Input("llm_lock_last", optional=True, default=False,
                                 display_name="锁定上次推理结果", advanced=True,
                                 tooltip="开启时跳过本地推理，直接输出上一次推理生成的提示词（抽卡调种子时非常省时间）。"),
                io.Combo.Input("llm_language", optional=True, options=["EN", "CN"], default="EN",
                               display_name="镜头语言 (language)", advanced=True),
                io.Combo.Input("llm_shot_type", optional=True, options=_SHOT_TYPES, default="none",
                               display_name="景别 (shot_type)", advanced=True),
                io.Combo.Input("llm_perspective", optional=True, options=_PERSPECTIVES, default="none",
                               display_name="视角 (perspective)", advanced=True),
                io.Combo.Input("llm_lens_optics", optional=True, options=_LENS_OPTICS,
                               default="Standard 35mm lens [35mm标准电影镜头]",
                               display_name="镜头光学 (lens_optics)", advanced=True),
                io.Combo.Input("llm_camera_movement", optional=True, options=_CAMERA_MOVEMENTS,
                               default="Static shot [固定镜头]",
                               display_name="运镜 (camera_movement)", advanced=True),
                io.Int.Input("llm_max_tokens", optional=True, default=4096, min=1, max=32768,
                             display_name="最大生成 Tokens", advanced=True),
                io.Float.Input("llm_temperature", optional=True, default=0.6, min=0.0, max=2.0, step=0.05,
                               display_name="温度 (temperature)", advanced=True),
                io.Float.Input("llm_top_p", optional=True, default=0.95, min=0.0, max=1.0, step=0.01,
                               display_name="Top-P", advanced=True),
                io.Int.Input("llm_top_k", optional=True, default=64, min=1, max=1000,
                             display_name="Top-K", advanced=True),
                io.Float.Input("llm_repeat_penalty", optional=True, default=1.05, min=0.0, max=3.0, step=0.01,
                               display_name="重复惩罚", advanced=True),
                io.Int.Input("llm_ctx_size", optional=True, default=8192, min=512, max=1048576, step=512,
                             display_name="上下文窗口 (ctx_size)", advanced=True),
                io.Combo.Input("llm_memory_mode", optional=True,
                               options=["auto", "gpu_layers", "cpu_moe_layers", "gpu_and_cpu_moe_layers"],
                               default="auto", display_name="显存分配模式", advanced=True),
                io.Int.Input("llm_n_gpu_layers", optional=True, default=99, min=-1, max=999,
                             display_name="GPU 层数", advanced=True),
                io.Int.Input("llm_n_cpu_moe_layers", optional=True, default=1, min=1, max=999,
                             display_name="CPU MoE 层数", advanced=True),
                io.Int.Input("llm_seed", optional=True, default=-1, min=-1, max=2147483647,
                             display_name="推理种子 (-1 随机)", advanced=True),
                io.Int.Input("llm_timeout_seconds", optional=True, default=300, min=10, max=3600,
                             display_name="超时时间（秒）", advanced=True),
                io.Combo.Input("llm_reasoning", optional=True, options=["auto", "on", "off"],
                               default="off", display_name="思考模式", advanced=True),
                io.Int.Input("llm_ref_max_height", optional=True, default=0, min=0, max=4096, step=32,
                             display_name="拼图高度 (0=原图)", advanced=True),
                io.Boolean.Input("llm_draw_ref_labels", optional=True, default=True,
                                 display_name="拼图标注编号", advanced=True),
                io.Boolean.Input("llm_clean_gpu_after", optional=True, default=True,
                                 display_name="推理后清理显存", advanced=True),
                io.String.Input("llm_extra_args", optional=True, default="",
                                display_name="额外 llama.cpp 参数", advanced=True),
            ],
            outputs=[io.String.Output(display_name="提示词")],
        )

    @classmethod
    def execute(
        cls,
        text,
        refs=None,
        use_local_llm=False,
        llm_model="No GGUF models found",
        llm_mmproj="none",
        llm_system_prompt="none",
        llm_custom_sys_mode="追加",
        llm_custom_system_prompt="",
        llm_cache_enabled=True,
        llm_lock_last=False,
        llm_language="EN",
        llm_shot_type="none",
        llm_perspective="none",
        llm_lens_optics="Standard 35mm lens [35mm标准电影镜头]",
        llm_camera_movement="Static shot [固定镜头]",
        llm_max_tokens=4096,
        llm_temperature=0.6,
        llm_top_p=0.95,
        llm_top_k=64,
        llm_repeat_penalty=1.05,
        llm_ctx_size=8192,
        llm_memory_mode="auto",
        llm_n_gpu_layers=99,
        llm_n_cpu_moe_layers=1,
        llm_seed=-1,
        llm_timeout_seconds=300,
        llm_reasoning="off",
        llm_ref_max_height=0,
        llm_draw_ref_labels=True,
        llm_clean_gpu_after=True,
        llm_extra_args="",
    ):
        final_text = text or ""
        if use_local_llm:
            if llm_lock_last and _LLM_LAST.get("text"):
                final_text = _LLM_LAST["text"]
                logger.info("[H3 Prompt] 已锁定并复用上次 LLM 推理结果。")
            else:
                nodes_mod, reg = _llm_module()
                if nodes_mod is None or reg is None:
                    raise RuntimeError("未找到 ComfyUI-LLM-text-processor 插件，无法执行本地 LLM 推理。")
                user_prompt = final_text.strip() or "Describe this image in detail."
                cam_parts = [
                    _parse_cam_option(opt, llm_language)
                    for opt in (llm_shot_type, llm_perspective, llm_lens_optics, llm_camera_movement)
                ]
                cam_parts = [p for p in cam_parts if p]
                if cam_parts:
                    user_prompt = f"{user_prompt}\n\n{', '.join(cam_parts)}."

                custom_sys = str(llm_custom_system_prompt or "").strip()
                cache_key = hashlib.sha256(json.dumps([
                    user_prompt, _refs_digest(refs), llm_model, llm_mmproj, llm_system_prompt,
                    llm_custom_sys_mode, custom_sys, int(llm_max_tokens), float(llm_temperature),
                    float(llm_top_p), int(llm_top_k), float(llm_repeat_penalty), int(llm_ctx_size),
                    llm_memory_mode, int(llm_n_gpu_layers), int(llm_n_cpu_moe_layers),
                    int(llm_seed), llm_reasoning, int(llm_ref_max_height), bool(llm_draw_ref_labels),
                    str(llm_extra_args or ""),
                ], ensure_ascii=False).encode("utf-8")).hexdigest()

                if llm_cache_enabled and int(llm_seed) != -1 and cache_key in _LLM_CACHE:
                    final_text = _LLM_CACHE[cache_key]
                    _LLM_LAST["text"] = final_text
                    logger.info("[H3 Prompt] 命中 LLM 缓存，跳过重复推理。")
                else:
                    image = _pack_refs_to_image(
                        refs, max_height=int(llm_ref_max_height), draw_labels=bool(llm_draw_ref_labels)
                    )
                    mmproj = llm_mmproj if image is not None else "none"
                    active_sys_prompt = llm_system_prompt
                    tmp_sys_path = None
                    if custom_sys:
                        merged = custom_sys
                        if llm_custom_sys_mode == "追加" and llm_system_prompt and llm_system_prompt != "none":
                            try:
                                base_path = reg.full_system_prompt_path(llm_system_prompt)
                                if base_path and Path(base_path).is_file():
                                    base_txt = Path(base_path).read_text(encoding="utf-8").strip()
                                    if base_txt:
                                        merged = f"{base_txt}\n\n{custom_sys}"
                            except Exception as exc:
                                logger.warning("[H3 Prompt] 读取基础预设失败，仅使用自定义内容: %s", exc)
                        active_sys_prompt, tmp_sys_path = _write_temp_system_prompt(reg, merged)

                    try:
                        processor = nodes_mod.LLMTextProcessor()
                        response, _reasoning, _perf = processor.generate(
                            model=llm_model,
                            mmproj=mmproj,
                            system_prompt=active_sys_prompt,
                            prompt=user_prompt,
                            max_tokens=int(llm_max_tokens),
                            temperature=float(llm_temperature),
                            top_p=float(llm_top_p),
                            top_k=int(llm_top_k),
                            repeat_penalty=float(llm_repeat_penalty),
                            ctx_size=int(llm_ctx_size),
                            memory_mode=llm_memory_mode,
                            n_gpu_layers=int(llm_n_gpu_layers),
                            n_cpu_moe_layers=int(llm_n_cpu_moe_layers),
                            seed=int(llm_seed),
                            timeout_seconds=int(llm_timeout_seconds),
                            reasoning=llm_reasoning,
                            image=image,
                            enable_processing=True,
                            extra_args=str(llm_extra_args or ""),
                        )
                    finally:
                        if tmp_sys_path is not None:
                            try:
                                tmp_sys_path.unlink(missing_ok=True)
                            except Exception:
                                pass
                    final_text = response or final_text
                    _LLM_LAST["text"] = final_text
                    if llm_cache_enabled:
                        if len(_LLM_CACHE) > 64:
                            _LLM_CACHE.clear()
                        _LLM_CACHE[cache_key] = final_text
                    if llm_clean_gpu_after:
                        import gc
                        import comfy.model_management as mm
                        gc.collect()
                        mm.soft_empty_cache()
                        try:
                            import torch
                            if torch.cuda.is_available():
                                torch.cuda.empty_cache()
                        except Exception:
                            pass

        if isinstance(refs, dict):
            known = {item.get("label") for item in refs.get("items") or []}
            known |= {item.get("audio_label") for item in refs.get("items") or [] if item.get("audio_label")}
            missing = sorted(set(re.findall(r"<(?:Picture|Video|Audio) \d+>", final_text)) - known)
            if missing:
                logger.warning("[H3 Prompt] 提示词里的 %s 没有对应的启用素材", "、".join(missing))
        return io.NodeOutput(final_text, ui={"h3_llm_result": [final_text]})


def _can_detach(patcher):
    """Return True when detaching does not trip ModelPatcherDynamic's non-CPU assert."""
    load_device = getattr(patcher, "load_device", None)
    return not getattr(patcher, "is_dynamic", lambda: False)() or getattr(load_device, "type", None) != "cpu"


def _unload_loaded_entries(model_management, patcher):
    """Unload and remove loaded-model entries matching the base patcher."""
    for index in range(len(model_management.current_loaded_models) - 1, -1, -1):
        entry = model_management.current_loaded_models[index]
        loaded = entry.model
        if loaded is None or loaded.clone_base_uuid != patcher.clone_base_uuid:
            continue
        # model_unload() releases Dynamic VRAM vbars and aimdo HostBuffers before popping.
        if _can_detach(loaded):
            if getattr(entry, "model_finalizer", None) is not None:
                entry.model_unload(unpatch_weights=True)
            else:
                loaded.detach(unpatch_all=True)
        model_management.current_loaded_models.pop(index)


def _release_dynamic_ram(patcher):
    """Release Dynamic VRAM vbars and HostBuffers while keeping dynamic_pins for prompt end."""
    if _can_detach(patcher):
        patcher.detach(unpatch_all=True)
    if hasattr(patcher, "partially_unload_ram"):
        # Keep model.dynamic_pins intact so PromptModelTracker.end() can call
        # release_prompt_ref() without hitting KeyError after execution finishes.
        load_device = getattr(patcher, "load_device", None)
        dynamic_pins = getattr(getattr(patcher, "model", None), "dynamic_pins", None)
        if not isinstance(dynamic_pins, dict) or load_device in dynamic_pins:
            patcher.partially_unload_ram(1e32)


class H3ReleaseTextEncoder(io.ComfyNode):
    """Free one CLIP after its prompts are encoded, and make the next run load it again."""

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="AmiaomiaoH3_ReleaseTextEncoder", display_name="H3 释放文本编码器",
            category="Amiaomiao H3/显存",
            description="一采和二采提示词都编码完成后，释放 CLIP 的显存和内存；下一次运行会重新加载。",
            inputs=[
                io.AnyType.Input("pass_through", display_name="继续",
                                 tooltip="接二采准备前的一根线，例如二采 Ref2V 的 LATENT；本节点会原样输出。"),
                io.Clip.Input("clip", display_name="CLIP",
                              tooltip="接同一个 CLIP 加载器的输出。"),
                io.Boolean.Input("enabled", default=False, display_name="释放文本编码器",
                                 label_on="开启", label_off="关闭",
                                 tooltip="关闭时原样透传。开启后，下一次运行要重新加载文本编码器，会多几秒。"),
            ],
            outputs=[io.AnyType.Output(display_name="继续")],
        )

    @classmethod
    def execute(cls, pass_through, clip, enabled=False):
        if not enabled:
            return io.NodeOutput(pass_through)
        import comfy.model_management as model_management
        from server import PromptServer

        patcher = getattr(clip, "patcher", None)
        model = getattr(patcher, "model", None)
        if model is None:
            raise ValueError("H3 释放文本编码器：没有找到可释放的 CLIP。请接 CLIP 加载器的输出。")
        _unload_loaded_entries(model_management, patcher)
        _release_dynamic_ram(patcher)
        model.to("meta")
        PromptServer.instance.prompt_queue.set_flag("free_memory", True)
        model_management.cleanup_models_gc()
        gc.collect()
        model_management.soft_empty_cache()
        if sys.platform.startswith("linux"):
            try:
                import ctypes
                ctypes.CDLL("libc.so.6").malloc_trim(0)
            except OSError:
                pass
        logger.info("[H3 释放文本编码器] 已释放 CLIP；本次运行结束后会清空节点缓存，下一次运行重新加载。")
        return io.NodeOutput(pass_through)


NODE_LIST = [H3ReferenceHub, H3ReferenceHubV2, H3ReferenceToVideo, H3GenerationSettings, H3GenerationSettingsSingle, H3TwoPassSigmas, H3SecondPassPrepare,
             H3Prompt, H3ReleaseTextEncoder]
