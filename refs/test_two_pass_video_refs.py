"""Run with ComfyUI's Python: python refs/test_two_pass_video_refs.py <ComfyUI root>."""

import importlib
import sys
import types
import unittest
from pathlib import Path

sys.path.insert(0, sys.argv.pop(1))

import torch
import comfy.nested_tensor

package = types.ModuleType("h3tb")
package.__path__ = [str(Path(__file__).resolve().parents[1])]
sys.modules[package.__name__] = package
two_pass = importlib.import_module("h3tb.refs.two_pass")
nodes = importlib.import_module("h3tb.refs.nodes")


def _make_latent(h=4, w=4, t=2, audio_t=8):
    video = torch.zeros(1, 24, t, h, w)
    audio = torch.zeros(1, 32, 2, audio_t)
    return {"samples": comfy.nested_tensor.NestedTensor((video, audio))}


def _make_ref(kind, h=4, w=4):
    if kind == "audio":
        return {"kind": "audio", "audio_latent": torch.zeros(1, 32, 2, 4)}
    block = {"kind": kind, "latent": torch.zeros(1, 24, 1, h, w), "latent_h": h, "latent_w": w}
    if kind == "video_audio":
        block["audio_latent"] = torch.zeros(1, 32, 2, 4)
    return block


class SecondPassVideoRefFilterTests(unittest.TestCase):
    def setUp(self):
        self.learned = _make_latent()
        self.template = _make_latent()
        self.refs = [
            _make_ref("image"),
            _make_ref("video"),
            _make_ref("video_audio"),
            _make_ref("audio"),
        ]
        self.positive = [[torch.zeros(1, 4, 8), {"minimax_refs": list(self.refs), "tag": "keep"}]]

    def test_keep_video_refs_true_preserves_all_refs(self):
        _latent, out, report = two_pass.reconcile_two_pass(
            self.learned, self.template, self.positive, keep_video_refs=True)
        kinds = [r["kind"] for r in out[0][1]["minimax_refs"]]
        self.assertEqual(kinds, ["image", "video", "video_audio", "audio"])
        self.assertTrue(report["keep_video_refs"])
        self.assertEqual(report["dropped_video_refs"], 0)
        self.assertEqual(report["conditioning"]["refs"], 4)

    def test_keep_video_refs_false_strips_video_and_preserves_input(self):
        _latent, out, report = two_pass.reconcile_two_pass(
            self.learned, self.template, self.positive, keep_video_refs=False)
        kinds = [r["kind"] for r in out[0][1]["minimax_refs"]]
        self.assertEqual(kinds, ["image", "audio"])
        self.assertEqual(out[0][1]["tag"], "keep")
        self.assertFalse(report["keep_video_refs"])
        self.assertEqual(report["dropped_video_refs"], 2)
        self.assertEqual(report["conditioning"]["refs"], 2)
        # Original shared pass-1 conditioning must remain untouched.
        orig_kinds = [r["kind"] for r in self.positive[0][1]["minimax_refs"]]
        self.assertEqual(orig_kinds, ["image", "video", "video_audio", "audio"])

    def test_all_video_refs_removes_minimax_refs_key(self):
        cond = [[torch.zeros(1, 4, 8), {"minimax_refs": [_make_ref("video"), _make_ref("video_audio")]}]]
        _latent, out, report = two_pass.reconcile_two_pass(
            self.learned, self.template, cond, keep_video_refs=False)
        self.assertNotIn("minimax_refs", out[0][1])
        self.assertEqual(report["dropped_video_refs"], 2)
        self.assertEqual(report["conditioning"]["refs"], 0)
        self.assertEqual(len(cond[0][1]["minimax_refs"]), 2)

    def test_conditioning_without_refs_is_noop(self):
        cond = [[torch.zeros(1, 4, 8), {"other": 1}]]
        _latent, out, report = two_pass.reconcile_two_pass(
            self.learned, self.template, cond, keep_video_refs=False)
        self.assertEqual(out[0][1], {"other": 1})
        self.assertEqual(report["dropped_video_refs"], 0)

    def test_schema_appends_keep_video_refs_with_backward_compatible_default(self):
        schema = nodes.H3SecondPassPrepare.define_schema()
        last_input = schema.inputs[-1]
        self.assertEqual(last_input.id, "keep_video_refs")
        self.assertIs(last_input.default, True)


if __name__ == "__main__":
    unittest.main()
