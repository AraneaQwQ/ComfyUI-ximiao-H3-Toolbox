"""Optional relay client. Session credentials never leave process memory for disk."""
import asyncio
import base64
import json
import re
from urllib.parse import quote, urlsplit, unquote

import aiohttp
from aiohttp import web

SERVER = "https://h3direct.huibaolinks.com"
BASE = "/amiaomiao_h3/director"
LIMIT = 64 * 1024 * 1024
LOCAL = {"127.0.0.1", "localhost", "::1"}
# Match only the APIs used by director/app/js/api.js, never remote management.
RULES = {
    "GET": (r"/(?:models/loras|view|amiaomiao_h3/(?:clip_bin/projects|lvm/(?:projects|ref_presets|segments|uploads|image_thumbnail)))",
            BASE + r"/(?:app(?:/[\w./-]*)?|poster|boards(?:/[\w-]+(?:/cards/[\w.-]+)?)?|templates(?:/[^/]+)?|base-models|jobs|runner)"),
    "PUT": (BASE + r"/boards/[\w-]+",),
    "POST": (BASE + r"/(?:reference-change|reference-impact|reference-duplicates|clip-import|boards(?:/[\w-]+/(?:line|delete|export|cards/[\w.-]+/delete))?|jobs(?:/clear|/cancel-batch|/[\w-]+/(?:cancel|retry|release|recheck))?|runner)",
             r"/(?:upload/image|amiaomiao_h3/lvm/(?:ref_presets(?:/match)?|uploads/import|(?:segments|uploads)/rename))"),
}


def allowed(method, path):
    raw = path.partition("?")[0]
    route = unquote(raw)
    if not raw.startswith("/") or any(c in route for c in "\\%?#\0") or "//" in route:
        return False
    if any(p in (".", "..") for p in route.split("/")) or any(ord(c) < 32 for c in path):
        return False
    return any(re.fullmatch(pattern, route) for pattern in RULES.get(method, ()))


async def forward(session, local, req):
    method, path = req.get("method", "GET").upper(), req["path"]
    if not allowed(method, path):
        return 403, {}, b"Desktop only"
    headers = {k:v for k,v in (req.get("headers") or {}).items()
               if k.lower() in {"range","content-type","accept","if-range","if-none-match"}}
    origin = local.removesuffix("/api")
    headers.update(Origin=origin, Referer=origin + "/")
    payload = base64.b64decode(req.get("body") or "", validate=True)
    async with session.request(method, local + path, data=payload or None, headers=headers,
                               allow_redirects=False) as r:
        result = bytearray()
        async for chunk in r.content.iter_chunked(65536):
            if len(result) + len(chunk) > LIMIT:
                return 413, {}, b"Media too large"
            result.extend(chunk)
        safe = {k:v for k,v in r.headers.items() if k.lower() in {
            "content-type","content-range","accept-ranges","cache-control","etag",
            "last-modified","content-disposition","service-worker-allowed"}}
        return r.status, safe, result


class Relay:
    def __init__(self, local_url):
        self.local_url = local_url
        self.task = None
        self.username = self.token = self.error = ""
        self.connected = False
        self.lock = asyncio.Lock()

    def status(self):
        return dict(server=SERVER, username=self.username, logged_in=bool(self.token),
                    enabled=self.task is not None, connected=self.connected, last_error=self.error)

    async def toggle(self, enabled):
        if enabled:
            if not self.token:
                raise web.HTTPUnauthorized()
            if not self.task:
                self.task = asyncio.create_task(self.run())
        elif self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
            self.task = None
            self.connected = False
            self.error = ""

    async def logout(self, app=None):
        await self.toggle(False)
        self.username = self.token = ""

    async def respond(self, session, ws, req):
        try:
            status, headers, body = await forward(session, self.local_url(), req)
        except Exception:
            status, headers, body = 502, {}, b"Local request failed"
        try:
            await ws.send_json(dict(type="http_resp", id=req.get("id"), status=status,
                                    headers=headers, body=base64.b64encode(body).decode("ascii")))
        except (RuntimeError, aiohttp.ClientError, OSError):
            pass

    async def run(self):
        while True:
            pending = set()
            try:
                url = SERVER.replace("https://", "wss://") + "/relay/ws/agent?token=" + quote(self.token, safe="")
                async with aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar(),
                        timeout=aiohttp.ClientTimeout(total=120, connect=15)) as session:
                    async with session.ws_connect(url, heartbeat=25, max_msg_size=LIMIT) as ws:
                        self.connected, self.error = True, ""
                        async for msg in ws:
                            if msg.type != aiohttp.WSMsgType.TEXT:
                                continue
                            req = json.loads(msg.data)
                            if not isinstance(req, dict) or req.get("type") != "http_req":
                                continue
                            if len(pending) >= 6:
                                await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
                            task = asyncio.create_task(self.respond(session, ws, req))
                            pending.add(task)
                            task.add_done_callback(pending.discard)
            except Exception:
                self.error = "连接中断，正在重试"
            finally:
                self.connected = False
                for task in pending:
                    task.cancel()
                await asyncio.gather(*pending, return_exceptions=True)
            await asyncio.sleep(5)

    async def handle(self, request):
        op = request.match_info.get("op", "status")
        if request.remote not in LOCAL or urlsplit("//"+request.host).hostname not in LOCAL:
            raise web.HTTPForbidden()
        if request.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "none"):
            raise web.HTTPForbidden()
        if op == "status":
            return web.json_response(self.status(), headers={"Cache-Control":"no-store"})
        if request.headers.get("Origin") != request.scheme + "://" + request.host:
            raise web.HTTPForbidden()
        async with self.lock:
            if op == "logout":
                await self.logout()
            else:
                if request.content_type != "application/json" or not 0 < (request.content_length or 0) <= 8192:
                    raise web.HTTPBadRequest()
                try:
                    data = await request.json()
                except ValueError:
                    raise web.HTTPBadRequest()
                if not isinstance(data, dict):
                    raise web.HTTPBadRequest()
                if op == "toggle":
                    if type(data.get("enabled")) is not bool:
                        raise web.HTTPBadRequest()
                    await self.toggle(data["enabled"])
                else:
                    keys = ["username", "password"] + (["invite_code"] if op == "register" else [])
                    if self.token or data.get("server", SERVER) != SERVER or not all(
                            isinstance(data.get(k), str) and data[k].strip() for k in keys):
                        return web.json_response({"error":"请核对登录信息或先退出已有账号"}, status=400)
                    try:
                        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as session:
                            async with session.post(SERVER + "/relay/api/" + op,
                                    json={k:data[k] for k in keys}, allow_redirects=False) as r:
                                reply = await r.json(content_type=None)
                                token = reply.get("node_token")
                                if r.status != 200 or not isinstance(token, str) or not token:
                                    return web.json_response({"error":"请检查账号、密码或注册码"}, status=400)
                    except Exception:
                        return web.json_response({"error":"无法连接中继服务器，请稍后重试"}, status=502)
                    self.username, self.token = str(reply.get("username") or data["username"]), token
                    await self.toggle(True)
            return web.json_response(self.status())


def install(routes, app, local_url):
    relay = Relay(local_url)
    routes.get(BASE + "/remote/status")(relay.handle)
    routes.post(BASE + "/remote/{op:login|register|toggle|logout}")(relay.handle)
    app.on_cleanup.append(relay.logout)

