"""Read-only Clip Bin inventory. Only a new board is written by Store."""
import hashlib
import json
import re
from pathlib import Path
from .store import StoreError, MAX_TEXT, _settings
from .posters import poster, local_file
from urllib.parse import urlencode


def owners(root, project):
    found = {}
    for file in sorted((Path(root) / "boards").glob("*/board.json")):
        try:
            b = json.loads(file.read_text("utf8"))
            if b.get("project") != project:
                continue
            for n, shot in enumerate(b["shots"], 1):
                for cid, card in b["cards"].items():
                    if card.get("shot") == shot["id"] and not card.get("imported"):
                        key = (file.parent.name, shot["id"], n, shot.get("title"), shot.get("take"))
                        if cid in found and found[cid] != key:
                            found[cid] = None
                        else:
                            found[cid] = key
        except (ValueError, OSError, KeyError, TypeError, AttributeError):
            continue
    return found


def fields(c):
    inputs = (c.get("stage_recipe") or {}).get("inputs") or {}
    def unique(k):
        matches = [x for x in inputs.values() if isinstance(x, dict) and k in x]
        return matches[0] if len(matches) == 1 else {}
    text = unique("text").get("text") or c.get("prompt") or ""
    source = unique("seconds")
    settings = {}
    for k in ("seconds", "ratio", "orientation", "megapixels", "custom_width", "custom_height"):
        if k in source:
            try:
                settings.update(_settings({k: source[k]}, "导入"))
            except (ValueError, TypeError, StoreError):
                pass
    refs = unique("references").get("references")
    if refs:
        from ..refs.core import parse_document
        try:
            settings["references"] = parse_document(json.loads(refs) if isinstance(refs, str) else refs)
        except (ValueError, TypeError, KeyError, AttributeError, OverflowError):
            pass
    return dict(settings, prompt=text if isinstance(text, str) and len(text)<=MAX_TEXT else "")


def inventory(root, project):
    from ..clipstream.clipbin.clip_bin_manager import existing_project_dir, sanitize_project_name, stage_card_category
    if not isinstance(project, str) or project != sanitize_project_name(project) or len(project)>80:
        raise StoreError("请选择有效的片段项目。")
    try:
        folder = Path(existing_project_dir(project))
        index = folder / ".bin_index.json"
        if folder.resolve().parent != folder.parent.resolve() or index.resolve().parent != folder.resolve():
            raise StoreError("项目路径无效。")
        source = json.loads(index.read_text("utf-8-sig"))["clips"]
    except (OSError, ValueError, TypeError, KeyError) as exc:
        raise StoreError("无法读取项目索引，请在 Toolbox 中核对项目。") from exc
    if not isinstance(source, list):
        raise StoreError("项目索引格式错误。")
    known = owners(root, project)
    rows, seen = [], set()
    for c in source:
        cid = c.get("clip_id") if isinstance(c, dict) else None
        if not isinstance(cid,str) or not re.fullmatch(r"clip_[\w-]+",cid) or cid in seen:
            continue
        path = folder / cid
        if path.resolve().parent != folder.resolve():
            continue
        stage = stage_card_category(str(path),c)
        if stage not in ("dual","draft"):
            continue
        phase = "二采" if stage=="dual" else "一采"
        variants = c.get("variants")
        if not isinstance(variants,dict) or not isinstance(variants.get(phase),dict):
            continue
        v = variants[phase]
        name = v.get("video_file")
        if not isinstance(name,str) or not re.fullmatch("video_"+phase+r"\.(mp4|mov|webm|mkv|m4v|avi)",name):
            continue
        file = path / name
        if not file.is_file() or file.resolve().parent != path.resolve() or not file.stat().st_size:
            continue
        seen.add(cid)
        owner = known.get(cid)
        label = str(c.get("shot_tag") or "").strip()
        match = re.match(r"^Shot\s+(\d{1,6})\b",label,re.I)
        number = owner[2] if owner else int(match[1]) if match else None
        if owner and (label == owner[1] or match):
            label = f"Shot {number}" + (" · "+owner[3] if owner[3] else "")
        if label == cid or re.fullmatch("s[a-z0-9]{6,7}",label) and cid.endswith("_"+label):
            label = ""
        try:
            data = fields(c)
        except (ValueError, TypeError, AttributeError, KeyError):
            data = {"prompt":""}
        still = "first_frame_"+phase+".png"
        thumb = poster(project,str(folder),cid,still,name)
        if not thumb and local_file(str(folder),cid,still):
            thumb = "/view?" + urlencode(dict(filename=still,type="output",subfolder="/".join((folder.parent.name,project,cid))))

        stamp = file.stat()
        rows.append(dict(id=cid, thumb=thumb, label=label, number=number, owner=owner, final=stage=="dual",
                         parent=c.get("parent_clip_id") if isinstance(c.get("parent_clip_id"),str) else None, seed=c.get("seed"), data=data,
                         date=str(c.get("created_at") or ""), revision=c.get("stage_revision"),
                         media=[stamp.st_size,stamp.st_mtime_ns]))
    rows.sort(key=lambda x:(x["date"],x["id"]))
    groups = {}
    for row in rows:
        owner = row["owner"]
        key = owner[:2] if owner else row["id"]
        groups.setdefault(key,[]).append(row)
    ordered = sorted(groups.values(), key=lambda items:items[0]["number"] or 10**9)
    for i,items in enumerate(ordered,1):
        for j,row in enumerate(items,1):
            row["group"] = i
            row["title"] = row["label"] or f"Shot {row['number'] or i}"
            row["version"] = j if len(items)>1 else 0
    token = hashlib.sha256(json.dumps([project,rows],sort_keys=True).encode()).hexdigest()
    return [x for group in ordered for x in group], token, len(source)-len(rows)


def preview(root, project):
    rows,token,skipped = inventory(root,project)
    return dict(token=token, skipped=skipped, items=[
        dict(id=r["id"],thumb=r["thumb"],parent=r["parent"] if str(r["parent"]).startswith("clip_") else None,title=r["title"],group=r["group"],version=r["version"],final=r["final"],
             date=r["date"],prompt=bool(r["data"]["prompt"]),refs="references" in r["data"],
             seconds=r["data"].get("seconds")) for r in rows])


def prepare(root, raw, selection):
    rows,token,_ = inventory(root,raw.get("project"))
    ids = selection.get("ids")
    if token != selection.get("token"):
        raise StoreError("片段项目已变化，请重新选择项目后再导入。")
    lookup = {r["id"]:r for r in rows}
    if not isinstance(ids,list) or not ids or any(not isinstance(i,str) or i not in lookup for i in ids) or len(set(ids))!=len(ids):
        raise StoreError("请选择有效且不重复的片段。")
    groups = {}
    selected=set(ids)
    for r in rows:
        if r["id"] not in selected:
            continue
        groups.setdefault(r["group"],[]).append(r)
    shots,cards,chosen = [],{},{}
    scenes = raw.get("scenes")
    if not isinstance(scenes,list) or not scenes or not isinstance(scenes[0],dict) or not scenes[0].get("id"):
        raise StoreError("缺少导入目标场。")
    scene = scenes[0]["id"]
    for n,items in enumerate(groups.values(),1):
        items.sort(key=lambda r:r["version"])
        main = max(items,key=lambda r:(bool(r["owner"] and r["owner"][4]==r["id"]),r["final"],r["date"],r["id"]))
        sid = f"import{n}"
        parent = main["parent"] if main["parent"] in chosen else None
        shots.append(dict(main["data"],id=sid,title=main["title"][:80],scene=scene,after=chosen.get(parent),take=main["id"]))
        for r in items:
            # Preserve off-route parents without changing the current approved line.
            source = r["parent"]
            earlier = source in cards and cards[source]["shot"] != sid
            lineage = parent if r is main else source if earlier else None
            cards[r["id"]] = dict(shot=sid, stage="final" if r["final"] else "draft",
                                  seed=r["seed"], settings={}, imported=True,
                                  parent=lineage, source_parent=source)
        chosen[main["id"]]=sid
    return dict(raw,shots=shots,last_shot=shots[0]["id"]),cards
