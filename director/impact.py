"""Read-only impact preview. No result authorizes deleting a file."""
import json
import hashlib
import os
from pathlib import Path
import re
import stat

from .runner import PENDING


def checked(path):
    # Check each component before traversing it, including Windows junctions.
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 1024:
            raise ValueError("链接路径")
    return info


def documents(path):
    if not stat.S_ISDIR(checked(path).st_mode):
        raise ValueError("目录不可用")
    return path.iterdir()


def load(path):
    info = checked(path)
    if not stat.S_ISREG(info.st_mode) or info.st_size > 32 * 1024 * 1024:
        raise ValueError("不能核验存档")
    return json.loads(path.read_bytes())


def key(row):
    card = row.get("card_id") or row.get("id")
    if isinstance(card, str) and re.fullmatch("dt43-[0-9a-f]{56}", card):
        return card
    return f"{row.get('type') or 'input'}/{row.get('subfolder') or ''}/{row.get('filename')}"


def preview(data, root, lib, *, clip_roots=(), queue=None):
    kind, name, ids = data["kind"], data["project"], data["ids"]
    if kind not in ("image", "audio") or not isinstance(name, str) or not name or not isinstance(ids, list) or not 1 <= len(ids) <= 512:
        raise ValueError("请重新选择图片或音频")
    if not all(isinstance(i, str) and i for i in ids) or len(set(ids)) != len(ids):
        raise ValueError("素材标识重复或无效")
    selected_path = Path(lib.preset_path(kind, name))
    checked(selected_path)
    snapshot = lib.read_reference_project(kind, name)
    wanted = set(ids)
    selected = [r for r in snapshot["references"] if key(r) in wanted]
    if snapshot["project_name"] != name or not snapshot["revision"] or len(selected) != len(ids) or {key(r) for r in selected} != wanted:
        raise ValueError("素材已变化或标识重复，请刷新")
    files, paths, links = set(), set(), set()
    counts = dict(catalogs=0, boards=0, history=0, jobs=0, pending=0, templates=0, unknown=0)
    base = Path(lib._input_dir()).absolute()
    if clip_roots or queue is not None:
        counts.update(clips=0, running=0, waiting=0)
    queue_ids, stamps = [], set()
    queue_ok = False

    def identity(row, target=False):
        try:
            if row.get("type", "input") != "input":
                raise ValueError()
            values = (row.get("subfolder") or "", row["filename"])
            if any(not isinstance(v, str) or ":" in v or v.startswith(("/", "\\")) or ".." in Path(v).parts for v in values):
                raise ValueError()
            path = base.joinpath(*values)
            if not path.is_relative_to(base):
                raise ValueError()
            info = checked(path)
            if not stat.S_ISREG(info.st_mode) or not info.st_ino:
                raise ValueError()
            file_id = (info.st_dev, info.st_ino)
            if target:
                stamps.add((file_id, info.st_size, info.st_mtime_ns))
            if target and info.st_nlink > 1:
                links.add(file_id)
            return file_id
        except (OSError, ValueError, TypeError, KeyError):
            counts["unknown"] += 1
            return None

    for row in selected:
        paths.add((row.get("subfolder") or "", row["filename"]))
        fid = identity(row, True)
        if fid:
            files.add(fid)

    def scan(obj, group):
        if isinstance(obj, list):
            for item in obj:
                scan(item, group)
        elif isinstance(obj, dict):
            if group == "jobs" and obj.get("state") in PENDING:
                group = "pending"
            if "filename" in obj:
                if (key(obj) in wanted or (obj.get("subfolder") or "", obj["filename"]) in paths
                        or identity(obj) in files):
                    counts[group] += 1
            for field, child in obj.items():
                scope = group
                if group == "boards" and field in ("cards", "takes", "versions", "history"):
                    scope = "history"
                if group == "boards" and field in ("jobs", "branch_jobs"):
                    scope = "jobs"
                if field == "media_files" and child:
                    if isinstance(child, str):
                        child = json.loads(child)
                    if not isinstance(child, list):
                        raise ValueError()
                    child = [{"image_path": v} if isinstance(v, str) else v for v in child]
                if field in ("image", "audio", "image_path", "audio_path") and isinstance(child, str):
                    rel = child.replace(chr(92), "/").removesuffix(" [input]")
                    parent, _, filename = rel.rpartition("/")
                    if filename:
                        scan({"filename": filename, "subfolder": parent}, group)
                if field in ("references", "cast_bench", "images", "audios") and isinstance(child, str) and child.lstrip().startswith(("{", "[")):
                    child = json.loads(child)
                scan(child, scope)

    errors = (OSError, ValueError, KeyError, TypeError, RecursionError, AttributeError)

    def inspect(path, group):
        try:
            doc = load(path)
            if group == "catalogs":
                rows = doc["references"]
                if not isinstance(rows, list) or not all(isinstance(r, dict) and r.get("filename") for r in rows):
                    raise ValueError()
                if path == selected_path:
                    rows = [r for r in rows if key(r) not in wanted]
                doc = rows
            elif group == "jobs" and not isinstance(doc, list):
                raise ValueError()
            elif group in ("boards", "templates") and not isinstance(doc, dict):
                raise ValueError()
            scan(doc, group)
            return True
        except errors:
            counts["unknown"] += 1

    root = Path(root).absolute()
    for folder, group in [(Path(lib.library_dir(k)), "catalogs") for k in ("image", "audio")] + [
            (root / "boards", "boards"), (root / "templates", "templates"), (root, "jobs")]:
        try:
            for child in documents(folder):
                if group == "catalogs":
                    inspect(child / lib.PRESET_NAME, group)
                elif group == "boards":
                    inspect(child / "board.json", group)
                    for part in documents(child):
                        if part.name in ("takes.json", "card_settings.json"):
                            inspect(part, "history")
                elif group == "templates" and child.suffix == ".json":
                    inspect(child, group)
                elif group == "jobs" and child.name == "jobs.json":
                    inspect(child, group)
        except errors:
            counts["unknown"] += 1
    # Avoid get_base_bin_dir(): that helper can migrate a legacy folder.
    for folder in clip_roots:
        try:
            projects = list(documents(Path(folder)))
        except FileNotFoundError:
            continue
        except errors:
            counts["unknown"] += 1
            continue
        for project in projects:
            try:
                if not stat.S_ISDIR(checked(project).st_mode):
                    continue
                index = None
                indexed = set()
                for card in documents(project):
                    try:
                        if card.name == ".bin_index.json":
                            index = card
                        elif stat.S_ISDIR(checked(card).st_mode):
                            if inspect(card / "meta.json", "clips"):
                                indexed.add(card.name)
                    except errors:
                        counts["unknown"] += 1
                if index:
                    records = load(index)
                    if isinstance(records, dict):
                        records = records.get("clips", [])
                    if not isinstance(records, list):
                        raise ValueError()
                    for record in records:
                        if record.get("clip_id") not in indexed:
                            scan(record, "clips")
            except errors:
                counts["unknown"] += 1

    if queue is not None:
        try:
            running, waiting = queue()
            for group, tasks in (("running", running), ("waiting", waiting)):
                if not isinstance(tasks, (tuple, list)):
                    raise ValueError()
                for task in tasks:
                    if not isinstance(task, (tuple, list)) or len(task) < 3 or not isinstance(task[2], dict):
                        raise ValueError()
                    before = counts[group]
                    scan(task[2], group)  # Only the graph, never extra_data or credentials.
                    if counts[group] != before:
                        queue_ids.append((group, str(task[1])))
            queue_ok = True
        except Exception:
            counts["unknown"] += 1
    if lib.read_reference_project(kind, name)["revision"] != snapshot["revision"]:
        raise ValueError("检查期间素材库已变化，请重试")
    summary = dict(revision=snapshot["revision"], counts=counts, files=len(files), linked=len(links),
                   queue_ok=queue_ok)
    payload = [kind, name, sorted(ids), summary, sorted(queue_ids), sorted(stamps)]
    summary["review"] = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    return summary
