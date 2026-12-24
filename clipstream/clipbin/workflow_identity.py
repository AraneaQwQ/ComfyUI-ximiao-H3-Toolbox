"""Compare the original saver topology, before either stage rewires its inputs."""
import hashlib
import json


def topology(graph, saver):
    result = {}
    pending = [saver]
    while pending:
        key = pending.pop()
        if key in result:
            continue
        node = graph[key]
        links = {k: list(v) for k, v in node.get("inputs", {}).items()
                 if isinstance(v, list) and len(v) == 2 and isinstance(v[0], str)
                 and v[0] in graph and type(v[1]) is int}
        result[key] = [node["class_type"], links]
        pending.extend(link[0] for link in links.values())
    raw = json.dumps(result, sort_keys=True, separators=(",", ":")).encode()
    return {"version": 1, "digest": hashlib.sha256(raw).hexdigest(), "nodes": result}


def compare_topology(saved, current):
    if not isinstance(saved, dict) or saved.get("version") != 1 or not isinstance(saved.get("nodes"), dict):
        return None
    before, after = saved["nodes"], current["nodes"]
    changes = []
    for key in sorted(before.keys() | after.keys()):
        if key not in before:
            changes.append(f"新增 #{key} {after[key][0]}")
        elif key not in after:
            changes.append(f"移除 #{key} {before[key][0]}")
        elif before[key][0] != after[key][0]:
            changes.append(f"#{key} {before[key][0]} → {after[key][0]}")
        else:
            a, b = before[key][1], after[key][1]
            for field in sorted(a.keys() | b.keys()):
                if a.get(field) != b.get(field):
                    changes.append(f"#{key} {field} 连线变化")
    return changes
