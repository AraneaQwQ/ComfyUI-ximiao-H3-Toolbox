"""On-demand silent H3 proxies. Never register a video in the clip bin."""
import shutil
import subprocess
import threading
from pathlib import Path

_lock = threading.Lock()


def source(board, cid):
    card = board["cards"].get(cid)
    if not card or card.get("imported"):
        raise ValueError("这张卡没有可用的一采数据。")
    from ..clipstream.clipbin.clip_bin_manager import existing_project_dir, get_base_bin_dir
    from ..clipstream.clipbin.asset_paths import checked_asset_dir
    project = existing_project_dir(board["project"])
    folder = checked_asset_dir(get_base_bin_dir(), project, cid)
    return latent_path(folder)


def latent_path(folder):
    path = Path(folder) / "latent_一采.safetensors"
    if not path.is_file() or path.is_symlink() or path.resolve().parent != Path(folder).resolve():
        raise ValueError("一采数据已清理或不可用。")
    return path


def render(path, queue):
    if not _lock.acquire(False):
        raise ValueError("已有轻量预览正在解码，请稍后重试。")
    try:
        if any(queue.get_current_queue_volatile()):
            raise ValueError("渲染队列忙，请在空闲时快速预览。")
        import folder_paths
        model = folder_paths.get_full_path("vae_approx", "taeh3.safetensors")
        if not model:
            raise ValueError("未找到 vae_approx/taeh3.safetensors。")
        return decode(path, model)
    finally:
        _lock.release()


def decode(path, model):
    import torch
    from safetensors import safe_open
    from safetensors.torch import load_file
    from comfy.taesd.taehv import TAEHV
    from comfy.model_management import get_torch_device

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise ValueError("找不到 FFmpeg，无法生成轻量预览。")
    device = get_torch_device()
    if device.type != "cuda" or torch.cuda.mem_get_info(device)[0] < 2 * 1024**3:
        raise ValueError("快速预览需要可用的 CUDA 设备和至少 2 GB 空闲显存。")
    with torch.inference_mode(), safe_open(str(path), framework="pt", device="cpu") as data:
        if "video" not in data.keys():
            raise ValueError("缺少一采视频数据。")
        dims = data.get_slice("video").get_shape()
        if len(dims) != 5 or dims[:2] != [1, 24]:
            raise ValueError("仅支持 H3 单条视频的一采数据。")
        t, h, w = dims[2:]
        if not (2 <= t <= 152 and t % 5 == 2 and 1 <= min(h,w) <= max(h,w) <= 160
                and t*h*w <= 420000):
            raise ValueError("该片段尺寸或帧数超出轻量预览范围。")
        net = TAEHV(latent_channels=24, latent_format=None)
        net.load_state_dict(load_file(str(model)))
        net.eval().half().to(device)
        net.show_progress_bar = False
        frames = net.decode(data.get_tensor("video").to(device, torch.float16))
        scale = 480 / max(h, w)
        size = tuple(max(2, round(d*scale/2)*2) for d in (h,w))
        rgb = torch.nn.functional.interpolate(frames[0].transpose(0,1), size=size, mode="bilinear")
        raw = rgb.mul(255).byte().permute(0,2,3,1).contiguous().cpu().numpy().tobytes()
        del frames, rgb, net
    cmd = [ffmpeg, "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", f"{size[1]}x{size[0]}", "-r", "24", "-i", "pipe:0",
           "-c:v", "libx264", "-preset", "veryfast", "-threads", "3", "-pix_fmt", "yuv420p",
           "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"]
    return subprocess.check_output(cmd, input=raw, timeout=60)
