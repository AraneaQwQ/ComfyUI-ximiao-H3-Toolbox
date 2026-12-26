"""Reversible catalog changes. Media bytes are never moved or deleted."""
import hashlib
import json
from pathlib import Path
import time
import uuid

from .impact import checked, key, load, preview
from .store import Conflict, StoreError, write_json


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True).encode()).hexdigest()


def journal(root, kind, name, lib):
    if kind not in ("image", "audio") or not isinstance(name, str) or not name or lib.sanitize_project_name(name) != name:
        raise StoreError("请选择有效项目和素材类型")
    folder = Path(root).absolute() / "reference-undo"
    path = folder / (digest([kind, name]) + ".json")
    for part in (folder, path):
        try:
            checked(part)
        except FileNotFoundError:
            break
    return path


def fingerprint(lib, kind, name, row):
    file = Path(lib._input_dir()).absolute() / (row.get("subfolder") or "") / row["filename"]
    if row.get("subfolder") != lib.INPUT_ROOTS[kind] + "/" + name or file.name != row["filename"]:
        raise Conflict("原文件不在本项目托管目录，无法保证恢复，未修改素材库")
    try:
        checked(file)
    except (OSError, ValueError):
        raise Conflict("原文件缺失或路径不可核验，未修改素材库") from None
    result = lib._project_fingerprint(kind, name, row)
    if not result:
        raise Conflict("无法核验原文件，未修改素材库")
    return list(result)


def duplicates(data, root, lib):
    from collections import Counter, defaultdict
    kind, name = data["kind"], data["project"]
    journal(root, kind, name, lib)
    checked(Path(lib.preset_path(kind, name)))
    catalog = lib.read_reference_project(kind, name)
    rows = catalog["references"]
    counts = Counter(map(key, rows))
    groups = defaultdict(list)
    skipped = 0
    for row in rows:
        try:
            if counts[key(row)] != 1:
                skipped += 1
                continue
            groups[tuple(fingerprint(lib, kind, name, row))].append(key(row))
        except (Conflict, OSError, ValueError, KeyError):
            skipped += 1
    return dict(groups=[ids for ids in groups.values() if len(ids) > 1],
                skipped=skipped, revision=catalog["revision"])


def read_stack(path):
    try:
        items = load(path)
    except FileNotFoundError:
        return []
    if not isinstance(items, list):
        raise StoreError("无法读取恢复记录")
    return items


def change(data, root, lib, **sources):
    action, kind, name = data["action"], data["kind"], data["project"]
    path = journal(root, kind, name, lib)
    if action == "detach":
        # Hash distinct files before the last queue snapshot. Never acquire other
        # project locks while holding the write lock.
        checked(Path(lib.preset_path(kind, name)))
        initial = lib.read_reference_project(kind, name)
        selected = set(data["ids"])
        stamps = {}
        for row in initial["references"]:
            if key(row) in selected and key(row) not in stamps:
                stamps[key(row)] = fingerprint(lib, kind, name, row)
        review = preview(data, root, lib, **sources)
        if (not review["queue_ok"] or review["review"] != data.get("review")
                or review["revision"] != initial["revision"]):
            raise Conflict("队列或引用状态已变化或无法核验，请重新检查")
    with lib._library_lock(kind, name):
        stack = read_stack(path)
        if action == "list" and not stack:
            return {}
        preset = Path(lib.preset_path(kind, name))
        checked(preset)
        folder = checked(preset.parent)
        scope = [folder.st_dev, folder.st_ino]
        catalog = lib.read_reference_project(kind, name)
        rows = catalog["references"]
        state = digest(rows)
        # A crash between the two atomic replaces leaves the catalog authoritative.
        if stack and stack[-1]["scope"] == scope and stack[-1]["before"] == state:
            stack = stack[:-1]
        if action == "detach":
            if catalog["revision"] != review["revision"]:
                raise Conflict("素材库已变化，请重新核对")
            ids = set(data["ids"])
            if "keepers" in data:
                keepers = data["keepers"]
                by_id = {key(row): row for row in rows}
                if (not isinstance(keepers, dict) or set(keepers) != ids
                        or not ids <= by_id.keys()
                        or any(not isinstance(v, str) or v in ids or v not in by_id for v in keepers.values())):
                    raise Conflict("保留项已变化，请重新查重")
                involved = ids.union(keepers.values())
                if sum(key(row) in involved for row in rows) != len(involved):
                    raise Conflict("素材标识重复，请刷新")
                verified = {i: fingerprint(lib, kind, name, by_id[i])
                            for i in ids.union(keepers.values())}
                if any(stamps[i] != verified[i] or verified[i] != verified[v] for i, v in keepers.items()):
                    raise Conflict("文件内容已变化，请重新查重")
            removed, remaining = [], []
            for i, row in enumerate(rows):
                if key(row) in ids:
                    removed.append([i, row, stamps[key(row)]])
                else:
                    remaining.append(row)
            if len(removed) != len(ids):
                raise Conflict("所选卡片不再匹配")
            record = dict(token=uuid.uuid4().hex, at=int(time.time()), kind=kind, name=name,
                          removed=removed, before=state, after=digest(remaining), scope=scope)
            # Journal first. An interrupted write cannot be replayed against a different catalog.
            updated = (stack + [record])[-50:]
            if len(json.dumps(updated, ensure_ascii=False, indent=2).encode()) > 24 * 1024 * 1024:
                raise StoreError("恢复记录过大，未进行解除操作")
            write_json(str(path), updated)
            try:
                lib._write_preset(kind, name, remaining)
            except Exception:
                write_json(str(path), stack)
                raise
            return {"count": len(removed)}
        if not stack:
            if action == "list":
                return {}
            raise Conflict("没有恢复记录")
        item = stack[-1]
        if item["kind"] != kind or item["name"] != name or item["scope"] != scope:
            raise Conflict("恢复记录不属于当前项目")
        if action == "list":
            return dict(token=item["token"], at=item["at"], count=len(item["removed"]),
                        available=state == item["after"],
                        labels=[r.get("label") or r["filename"] for _, r, _ in item["removed"][:4]])
        if action != "restore" or item["token"] != data.get("token") or state != item["after"]:
            raise Conflict("目录已变化，未覆盖后续编辑")
        restored = list(rows)
        for i, row, stamp in item["removed"]:
            if fingerprint(lib, kind, name, row) != stamp:
                raise Conflict("原文件内容已变化，未恢复")
            restored.insert(i, row)
        if digest(restored) != item["before"]:
            raise Conflict("恢复记录校验失败")
        lib._write_preset(kind, name, restored)
        try:
            write_json(str(path), stack[:-1])
        except OSError:
            # A retry must not insert these rows twice. read_stack is reconciled above.
            return {"count": len(item["removed"]), "journal_pending": True}
        return {"count": len(item["removed"])}
