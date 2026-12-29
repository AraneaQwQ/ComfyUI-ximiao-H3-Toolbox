from pathlib import Path
from tempfile import TemporaryDirectory
import sys
import types
import unittest
from unittest.mock import patch
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer
from director import server, tiny_preview


class TinyPreview(unittest.IsolatedAsyncioTestCase):
    def test_source_scope(self):
        for cards in ({}, {"c1": {"imported": True}}):
            with self.assertRaises(ValueError):
                tiny_preview.source({"cards": cards}, "c1")

    def test_only_first_pass(self):
        with TemporaryDirectory() as root:
            folder = Path(root)
            (folder / "latent_二采.safetensors").touch()
            with self.assertRaisesRegex(ValueError, "已清理"):
                tiny_preview.latent_path(folder)
            expected = folder / "latent_一采.safetensors"
            expected.touch()
            self.assertEqual(tiny_preview.latent_path(folder), expected)

    def test_busy(self):
        for queue in (([1], []), ([], [1])):
            q = types.SimpleNamespace(get_current_queue_volatile=lambda: queue)
            with self.assertRaisesRegex(ValueError, "渲染队列忙"):
                tiny_preview.render(None, q)
        with tiny_preview._lock, self.assertRaisesRegex(ValueError, "正在解码"):
            tiny_preview.render(None, None)
        self.assertFalse(tiny_preview._lock.locked())

    async def test_proxy(self):
        app = web.Application()
        host = types.SimpleNamespace(app=app, routes=web.RouteTableDef(), prompt_queue=object())
        module = types.SimpleNamespace(PromptServer=types.SimpleNamespace(instance=host))
        with patch.dict(sys.modules, server=module), patch.object(server, "Store") as store:
            server.register_director_routes()
        app.on_startup.clear()
        app.add_routes(host.routes)
        async with TestServer(app) as srv, ClientSession() as client:
            local = str(srv.make_url("/")).rstrip("/")
            url = local + "/amiaomiao_h3/director/boards/b1/cards/c1/tiny-preview"
            with patch.object(tiny_preview, "source", return_value="local") as source, patch.object(tiny_preview, "render", return_value=b"mp4") as render:
                async with client.post(url, json={}) as r:
                    self.assertEqual(r.status, 403)
                source.assert_not_called()
                async with client.post(url, json={}, headers={"Origin":local}) as r:
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.content_type, "video/mp4")
                    self.assertEqual(await r.read(), b"mp4")
                source.assert_called_once_with(store.return_value.load_board.return_value, "c1")
                render.assert_called_once_with("local", host.prompt_queue)
                render.side_effect = ValueError("不可用")
                async with client.post(url, json={}, headers={"Origin":local}) as r:
                    self.assertEqual(r.status, 400)
