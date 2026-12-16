"""Unit tests for H3ReleaseTextEncoder Dynamic VRAM / HostBuffer cleanup."""

import importlib
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import MagicMock


def _load_refs_nodes():
    root = Path(__file__).resolve().parents[1]
    pkg_name = "h3tb_release_test"

    class _Schema:
        def __init__(self, **kwargs):
            self.__dict__.update(kwargs)

    class _InputOutput:
        @classmethod
        def Input(cls, *args, **kwargs):
            return (args, kwargs)

        @classmethod
        def Output(cls, *args, **kwargs):
            return (args, kwargs)

    io_mod = types.SimpleNamespace(
        ComfyNode=object,
        Schema=_Schema,
        NodeOutput=lambda *args, **kwargs: (args, kwargs),
        Custom=lambda _name: _InputOutput,
        AnyType=_InputOutput,
        Clip=_InputOutput,
        Boolean=_InputOutput,
        String=_InputOutput,
        Int=_InputOutput,
        Float=_InputOutput,
        Combo=_InputOutput,
        Latent=_InputOutput,
        Vae=_InputOutput,
    )
    comfy_api = types.ModuleType("comfy_api")
    comfy_api_latest = types.ModuleType("comfy_api.latest")
    comfy_api_latest.io = io_mod
    comfy_api.latest = comfy_api_latest

    pkg = types.ModuleType(pkg_name)
    pkg.__path__ = [str(root)]
    saved = {k: sys.modules.get(k) for k in ("comfy_api", "comfy_api.latest", pkg_name)}
    sys.modules["comfy_api"] = comfy_api
    sys.modules["comfy_api.latest"] = comfy_api_latest
    sys.modules[pkg_name] = pkg
    try:
        return importlib.import_module(f"{pkg_name}.refs.nodes")
    finally:
        for key, prev in saved.items():
            if prev is None:
                sys.modules.pop(key, None)
            else:
                sys.modules[key] = prev


class ReleaseTextEncoderTests(unittest.TestCase):
    def setUp(self):
        self.nodes = _load_refs_nodes()

    def test_disabled_passes_through_without_touching_models(self):
        sentinel = object()
        out = self.nodes.H3ReleaseTextEncoder.execute(sentinel, clip=None, enabled=False)
        self.assertIs(out[0][0], sentinel)

    def test_releases_loaded_entries_and_dynamic_ram_while_preserving_pins(self):
        class _Device:
            def __init__(self, dev_type, index=None):
                self.type = dev_type
                self.index = index

        cuda0 = _Device("cuda", 0)
        events = []

        class FakeModel:
            def __init__(self):
                self.dynamic_pins = {cuda0: {"prompt_refs": 1}}
                self.devices = []

            def to(self, device):
                self.devices.append(device)
                events.append(("to", device))

        class FakePatcher:
            def __init__(self, model, uuid="u1"):
                self.model = model
                self.clone_base_uuid = uuid
                self.load_device = cuda0

            def is_dynamic(self):
                return True

            def detach(self, unpatch_all=True):
                events.append(("patcher_detach", unpatch_all))

            def partially_unload_ram(self, amount):
                events.append(("partially_unload_ram", amount))
                return amount

        model = FakeModel()
        patcher = FakePatcher(model)
        loaded_clone = FakePatcher(model)
        other_patcher = FakePatcher(FakeModel(), uuid="u2")

        class FakeEntry:
            def __init__(self, m, finalizer=True):
                self.model = m
                self.model_finalizer = object() if finalizer else None

            def model_unload(self, unpatch_weights=True):
                events.append(("entry_unload", self.model.clone_base_uuid, unpatch_weights))

        other_entry = FakeEntry(other_patcher)
        mm_mod = types.ModuleType("comfy.model_management")
        mm_mod.current_loaded_models = [FakeEntry(loaded_clone), other_entry]
        mm_mod.cleanup_models_gc = lambda: events.append(("cleanup_models_gc",))
        mm_mod.soft_empty_cache = lambda: events.append(("soft_empty_cache",))

        comfy_mod = types.ModuleType("comfy")
        comfy_mod.model_management = mm_mod

        queue_mock = MagicMock()
        server_mod = types.ModuleType("server")
        server_mod.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(prompt_queue=queue_mock))

        saved = {k: sys.modules.get(k) for k in ("comfy", "comfy.model_management", "server")}
        sys.modules["comfy"] = comfy_mod
        sys.modules["comfy.model_management"] = mm_mod
        sys.modules["server"] = server_mod
        try:
            clip = types.SimpleNamespace(patcher=patcher)
            out = self.nodes.H3ReleaseTextEncoder.execute("latent", clip, enabled=True)
        finally:
            for key, prev in saved.items():
                if prev is None:
                    sys.modules.pop(key, None)
                else:
                    sys.modules[key] = prev

        self.assertEqual(out[0][0], "latent")
        self.assertEqual(mm_mod.current_loaded_models, [other_entry])
        self.assertIn(("entry_unload", "u1", True), events)
        self.assertIn(("patcher_detach", True), events)
        self.assertIn(("partially_unload_ram", 1e32), events)
        self.assertIn(("to", "meta"), events)
        queue_mock.set_flag.assert_called_once_with("free_memory", True)
        # dynamic_pins must remain intact for PromptModelTracker.end() -> release_prompt_ref().
        self.assertEqual(model.dynamic_pins[cuda0]["prompt_refs"], 1)

    def test_cpu_dynamic_patcher_skips_cuda_only_detach_and_missing_pins(self):
        class _Device:
            def __init__(self, dev_type):
                self.type = dev_type

        cpu = _Device("cpu")
        events = []

        class FakeModel:
            dynamic_pins = {}

            def to(self, device):
                events.append(("to", device))

        class FakePatcher:
            model = FakeModel()
            clone_base_uuid = "u-cpu"
            load_device = cpu

            def is_dynamic(self):
                return True

            def detach(self, unpatch_all=True):
                events.append(("detach",))

            def partially_unload_ram(self, amount):
                events.append(("partially_unload_ram",))

        mm_mod = types.ModuleType("comfy.model_management")
        mm_mod.current_loaded_models = []
        mm_mod.cleanup_models_gc = lambda: None
        mm_mod.soft_empty_cache = lambda: None
        comfy_mod = types.ModuleType("comfy")
        comfy_mod.model_management = mm_mod
        server_mod = types.ModuleType("server")
        server_mod.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(prompt_queue=MagicMock()))

        saved = {k: sys.modules.get(k) for k in ("comfy", "comfy.model_management", "server")}
        sys.modules["comfy"] = comfy_mod
        sys.modules["comfy.model_management"] = mm_mod
        sys.modules["server"] = server_mod
        try:
            clip = types.SimpleNamespace(patcher=FakePatcher())
            self.nodes.H3ReleaseTextEncoder.execute("ok", clip, enabled=True)
        finally:
            for key, prev in saved.items():
                if prev is None:
                    sys.modules.pop(key, None)
                else:
                    sys.modules[key] = prev

        self.assertEqual(events, [("to", "meta")])


if __name__ == "__main__":
    unittest.main()
