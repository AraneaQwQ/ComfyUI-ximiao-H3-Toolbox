"""Read-only on-demand Director posters. Never replace Clip Bin keyframes."""
import io
import os
from functools import lru_cache
from urllib.parse import urlencode

EXTS = (".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi")
STEMS = ("video_一采", "video_二采", "video")


def stamp(path):
    s = os.stat(path)
    return f"{s.st_mtime_ns}-{s.st_size}"


@lru_cache(maxsize=512)
def placeholder(path, revision):
    from PIL import Image
    try:
        with Image.open(path) as im:
            if im.size != (640, 360) or im.mode != "RGB":
                return False
            # Signature of create_placeholder_card: border, background and title ink.
            return (all(im.getpixel(p) == (55, 65, 81) for p in ((4, 5), (635, 350)))
                    and im.getpixel((600, 100)) == (26, 28, 35)
                    and any(b > 160 and b > r + 40 for r, g, b in
                            im.crop((30, 40, 160, 60)).getdata()))
    except OSError:
        return True


def local_file(root, cid, name):
    if not cid or cid in (".", "..") or any(x in cid for x in "/\\:") or cid.rstrip(". ") != cid:
        return None
    folder = os.path.join(root, cid)
    path = os.path.join(folder, name)
    if (os.path.isfile(path) and os.path.dirname(os.path.realpath(folder)) == os.path.realpath(root)
            and os.path.dirname(os.path.realpath(path)) == os.path.realpath(folder)):
        return path


def poster(project, root, cid, still, video=""):
    if still not in ("first_frame_二采.png", "first_frame_一采.png", "first_frame.png", "preview.png", "tail_frame.png", ""):
        return ""
    try:
        image = local_file(root, cid, still) if still else None
        if image and not placeholder(image, stamp(image)):
            return ""
        stems = (still[:-4].replace("first_frame", "video"),) if still.startswith("first_frame_") else ("video_二采", "video_一采", "video")
        for stem in stems:
            for ext in EXTS:
                name = stem + ext
                if video and video != name:
                    continue
                path = local_file(root, cid, name)
                if path:
                    return "/amiaomiao_h3/director/poster?" + urlencode(dict(
                        project=project, cid=cid, name=name, v=stamp(path)))
    except (OSError, ValueError):
        pass
    return ""


@lru_cache(maxsize=48)
def decode(path, revision):
    import av
    with av.open(path, options={"protocol_whitelist": "file", "format_whitelist": "mov,matroska,avi"}) as src:
        stream = src.streams.video[0]
        stream.thread_count = 1
        frame = next(src.decode(stream))
        im = frame.to_image()
        im.thumbnail((640, 640))
        out = io.BytesIO()
        im.save(out, format="JPEG", quality=86)
        return out.getvalue()


def read(root, cid, name, v):
    if os.path.splitext(name)[0] not in STEMS or os.path.splitext(name)[1] not in EXTS:
        return None
    path = local_file(root, cid, name)
    if path and stamp(path) == v:
        try:
            return decode(path, v)
        except Exception:
            # An unreadable archive must not turn an existing poster into a broken image.
            still = name.split(".")[0].replace("video", "first_frame") + ".png"
            return local_file(root, cid, still) or local_file(root, cid, "preview.png")
