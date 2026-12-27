import sys,types,unittest
from unittest.mock import patch
from aiohttp import web,ClientSession
from aiohttp.test_utils import TestServer
from director import server,remote

class RouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_mount(self):
        for prefix in ("","/api"):
            app=web.Application()
            host=types.SimpleNamespace(app=app,routes=web.RouteTableDef())
            module=types.SimpleNamespace(PromptServer=types.SimpleNamespace(instance=host))
            with patch.dict(sys.modules,server=module),patch.object(server,"Store"):
                server.register_director_routes()
            app.on_startup.clear()
            if prefix:
                for route in host.routes:
                    app.router.add_route(route.method,prefix+route.path,route.handler,**route.kwargs)
            app.add_routes(host.routes)
            root=remote.BASE+"/app"
            async with TestServer(app) as srv,ClientSession() as client:
                local=str(srv.make_url("/")).rstrip("/")
                for path in [root,root+"/",prefix+root+"/"]:
                    async with client.get(local+path+"?open=test") as response:
                        self.assertEqual(response.status,200)
                        self.assertEqual(response.url.path,prefix+root+"/")
                        self.assertEqual(response.url.query["open"],"test")
                status,_,body=await remote.forward(client,local+prefix,dict(path=root+"/js/api.js"))
                self.assertEqual(status,200)
                self.assertIn(b"DT.api",body)
                self.assertFalse(remote.allowed("GET","/api"+remote.BASE+"/remote/status"))
