"""Talk to the local ComfyUI over its own HTTP API.

Going through POST /prompt (instead of putting items on the queue directly) keeps
every on_prompt handler in the path, including clip_stage.route_submission, so a
director submission is planned exactly like a canvas run.
"""
from __future__ import annotations

import json
import re
import socket
import urllib.error
import urllib.request
import uuid
from typing import Any, Dict, Optional, Tuple


def _error_text(body: Dict[str, Any]) -> str:
    """The readable reason, without ComfyUI's English wrapper around custom validation."""
    error = body.get("error")
    parts = []
    if isinstance(error, dict):
        parts.append(str(error.get("details") or error.get("message") or ""))
    elif error:
        parts.append(str(error))
    locations = {}
    for nid, node in (body.get("node_errors") or {}).items():
        for item in node.get("errors") or []:
            reason = str(item.get("details") or item.get("message") or "")
            if item.get("type") == "required_input_missing":
                name = (item.get("extra_info") or {}).get("input_name") or item.get("details")
                reason = "缺少必填参数" + (f" {name}" if name else "")
                if name == "keep_video_refs":
                    reason += "（保留参考视频）"
                reason += "。请检查节点输入并重新导出或更换 API 工作流。"
            parts.append(reason)
            locations.setdefault(reason, []).append(f"#{nid} {node.get('class_type') or ''}".strip())
    out = []
    for part in parts:
        where = locations.get(part)
        part = re.sub(r"^(Custom validation failed for node:\s*)?(\w+\s+-\s+)?", "", part.strip())
        if part and where:
            if part in out:
                out.remove(part)
            part = f"{'、'.join(dict.fromkeys(where))}：{part}"
        if part and part not in out:
            out.append(part)
    return "\n".join(out) or "ComfyUI 拒绝了这个任务。"


class ComfyClient:
    def __init__(self, base_url: str, timeout: float = 60.0, queue_snapshot=None, prompt_queue=None):
        self.base = base_url.rstrip("/")
        self.timeout = timeout
        self.client_id = "h3-director-" + uuid.uuid4().hex
        self.queue_snapshot = queue_snapshot
        self.prompt_queue = prompt_queue

    def unload_if_idle(self):
        # Worker handles unloading. Never call CUDA or reset the execution cache here.
        q = self.prompt_queue
        if q is None or not self.queue_snapshot or not q.mutex.acquire(blocking=False):
            return False
        try:
            if any(self.queue_snapshot()):
                return False
            q.set_flag("unload_models", True)
            return True
        finally:
            q.mutex.release()

    def _request(self, method: str, path: str, payload: Optional[Dict[str, Any]] = None):
        data = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(self.base + path, data=data, method=method,
                                         headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
                return response.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            try:
                return exc.code, json.loads(raw) if raw else {}
            except ValueError:
                return exc.code, {"error": raw.decode("utf-8", "replace")[:500]}

    def submit(self, graph: Dict[str, Any], prompt_id: Optional[str] = None, receipt=None) -> Tuple[Optional[str], Optional[str]]:
        # Our own id: when the reply is late (another extension can block the event
        # loop for a while) the job keeps tracking this id, and the runner decides
        # from queue/history whether it was accepted. Never resubmit: that doubles a shot.
        prompt_id = prompt_id or str(uuid.uuid4())
        payload = {"prompt": graph, "client_id": self.client_id, "prompt_id": prompt_id}
        if receipt:
            payload["director_receipt"] = receipt
        try:
            code, body = self._request("POST", "/prompt", payload)
        except (socket.timeout, TimeoutError):
            return prompt_id, None
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, ConnectionRefusedError):
                return None, f"连不上 ComfyUI：{exc.reason}"
            return prompt_id, None
        except (OSError, ValueError):
            # A lost response is not proof that the request was rejected.
            return prompt_id, None
        if code >= 500 or (code == 200 and not body.get("prompt_id")):
            return prompt_id, None
        if code == 200 and body.get("prompt_id"):
            return body["prompt_id"], None
        return None, _error_text(body)

    def status(self, prompt_id: str) -> Dict[str, Any]:
        try:
            if self.queue_snapshot is not None:
                running, waiting = self.queue_snapshot()
                if any(item[1] == prompt_id for item in running):
                    return {"state": "running"}
                if any(item[1] == prompt_id for item in waiting):
                    return {"state": "queued"}
            code, history = self._request("GET", f"/history/{prompt_id}")
            if code != 200:
                return {"state": "unknown"}
            entry = history.get(prompt_id)
            if entry:
                status = entry.get("status") or {}
                if status.get("status_str") == "error":
                    message = next((m[1] for m in status.get("messages") or [] if m[0] == "execution_error"), {})
                    text = message.get("exception_message") or "执行出错。"
                    node = message.get("node_type")
                    if message.get("node_id") is not None:
                        node = f"#{message['node_id']} {node or ''}".strip()
                    return {"state": "error", "error": f"{node}：{text}".strip() if node else text}
                if status.get("completed"):
                    return {"state": "done", "outputs": entry.get("outputs") or {}}
                return {"state": "running"}
            if self.queue_snapshot is not None:
                return {"state": "missing"}
            code, queue = self._request("GET", "/queue")
            if code != 200:
                return {"state": "unknown"}
        except (OSError, ValueError):
            return {"state": "unknown"}
        if any(item[1] == prompt_id for item in queue.get("queue_running") or []):
            return {"state": "running"}
        if any(item[1] == prompt_id for item in queue.get("queue_pending") or []):
            return {"state": "queued"}
        return {"state": "missing"}

    def cancel(self, prompt_id: str) -> None:
        try:
            self._request("POST", "/queue", {"delete": [prompt_id]})
            self._request("POST", "/interrupt", {"prompt_id": prompt_id})
        except (OSError, ValueError):
            pass
