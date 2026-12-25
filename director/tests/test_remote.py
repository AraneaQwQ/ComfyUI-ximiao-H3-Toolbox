"""Standalone loopback-only acceptance tests, no ComfyUI or relay account."""
import asyncio, base64, sys, unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import remote
from aiohttp import web, ClientSession
from aiohttp.test_utils import TestServer


class RemoteTests(unittest.IsolatedAsyncioTestCase):
    def test_routes(self):
        for p in ["/prompt","/queue","/system_stats",remote.BASE+"/remote/logout",
                  remote.BASE+"/templates",remote.BASE+"/boards/a/export/open-folder"]:
            self.assertFalse(remote.allowed("POST",p))
        for p in ["/","//host",remote.BASE+"/app/../remote/status",remote.BASE+"/app/%2e%2e/runner",
                  remote.BASE+"/remote/status","/history"]:
            self.assertFalse(remote.allowed("GET",p))
        for m,p in [("GET","/view?filename=a.mp4"),("GET",remote.BASE+"/app/"),
                    ("POST",remote.BASE+"/jobs/cancel-batch"), ("POST",remote.BASE+"/jobs"),("PUT",remote.BASE+"/boards/b-1"),
                    ("GET","/amiaomiao_h3/lvm/projects?scope=image")]:
            self.assertTrue(remote.allowed(m,p),p)

    async def test_session(self):
        local, relay = web.Application(), web.Application()
        replies, auth, calls = asyncio.Queue(), [], []
        async def login(r):
            auth.append((r.path,await r.json()))
            return web.json_response(dict(username="demo",node_token="qa+1"))
        async def jobs(r):
            calls.append((r.headers.get("Cookie"),r.headers.get("Authorization"),r.query.get("board")))
            return web.Response(body=b"demo",headers={"Set-Cookie":"ignored"})
        async def agent(r):
            ws = web.WebSocketResponse()
            await ws.prepare(r)
            await replies.put(r.query["token"])
            async for msg in ws:
                await replies.put(msg.json())
            return ws
        local.router.add_get(remote.BASE+"/jobs",jobs)
        relay.router.add_post("/relay/api/{op}",login)
        relay.router.add_get("/relay/ws/agent",agent)
        async with TestServer(relay) as hub:
            # Capture the socket only inside the test server.
            sockets=[]
            original = web.WebSocketResponse.prepare
            async def prepare(ws,req):
                ret=await original(ws,req)
                if ws not in sockets:sockets.append(ws)
                return ret
            routes=web.RouteTableDef()
            remote.install(routes,local,lambda:origin)
            local.add_routes(routes)
            async with TestServer(local) as server, ClientSession() as client:
                origin=str(server.make_url("/")).rstrip("/")
                endpoint=origin+remote.BASE+"/remote/"
                async def post(op,**data):
                    async with client.post(endpoint+op,json=data,headers={"Origin":origin}) as r:
                        self.assertEqual(r.status,200)
                        return await r.json()
                async def receive():
                    return await asyncio.wait_for(replies.get(),9)
                with patch.object(remote,"SERVER",str(hub.make_url("/")).rstrip("/")),patch.object(web.WebSocketResponse,"prepare",prepare):
                    self.assertFalse((await (await client.get(endpoint+"status")).json())["enabled"])
                    self.assertEqual((await client.post(endpoint+"login",json={})).status,403)
                    self.assertFalse(auth)
                    for op in ("login","register"):
                        state=await post(op,username="demo",password="test",invite_code="code")
                        self.assertNotIn("qa+1",str(state))
                        self.assertEqual(await receive(),"qa+1")
                        self.assertEqual("invite_code" in auth[-1][1],op=="register")
                        await post("toggle",enabled=True)
                        ws=sockets[-1]
                        await ws.send_json(dict(type="http_req",id=1,path=remote.BASE+"/jobs?board=b",headers={"Cookie":"x","Authorization":"x"}))
                        response=await receive()
                        self.assertEqual((response["type"],response["id"],response["status"]),("http_resp",1,200))
                        self.assertEqual(base64.b64decode(response["body"]),b"demo")
                        self.assertNotIn("Set-Cookie",response["headers"])
                        self.assertEqual(calls[-1],(None,None,"b"))
                        await ws.send_json(dict(type="http_req",id=2,path="/prompt",method="POST"))
                        self.assertEqual((await receive())["status"],403)
                        if op=="login":
                            await ws.close()
                            self.assertEqual(await receive(),"qa+1")
                        self.assertFalse((await post("toggle",enabled=False))["enabled"])
                        await post("toggle",enabled=True)
                        self.assertEqual(await receive(),"qa+1")
                        self.assertFalse((await post("logout"))["logged_in"])
                    self.assertEqual(len(sockets),5)


if __name__ == "__main__":
    unittest.main()

