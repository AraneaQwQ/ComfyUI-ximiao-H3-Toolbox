"""Run with ComfyUI's Python: python refs/test_video_soundtrack.py <ComfyUI root>."""

import importlib
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, sys.argv.pop(1))

import torch

package = types.ModuleType("h3tb")
package.__path__ = [str(Path(__file__).resolve().parents[1])]
sys.modules[package.__name__] = package
nodes = importlib.import_module("h3tb.refs.nodes")
from comfy_extras.nodes_minimax_h3 import MiniMaxH3ReferenceToVideo


class RecordingClip:
    def tokenize(self, prompt, minimax_ref_items):
        self.types = [item["type"] for item in minimax_ref_items]
        return prompt

    def encode_from_tokens_scheduled(self, tokens):
        return [[None, {}]]


class VideoSoundtrackTests(unittest.TestCase):
    def setUp(self):
        self.frames = torch.rand(5, 32, 32, 3)
        self.voice = {"waveform": torch.full((1, 1, 800), 0.25), "sample_rate": 32000}
        self.track = {"waveform": torch.full((1, 1, 800), -0.5), "sample_rate": 32000}
        self.doc = nodes.parse_document({
            "videos": [
                {"id": "v1", "project": "test", "segment_id": 1, "name": "无声"},
                {"id": "v2", "project": "test", "segment_id": 2, "name": "有声", "use_audio": True},
            ],
            "audios": [{"id": "a1", "filename": "voice.wav", "name": "旁白"}],
        })

    def bundle(self, soundtrack):
        media = types.SimpleNamespace(resolve_media_path=lambda *_: "voice.wav")
        ref = types.SimpleNamespace(_media_roots=lambda: {}, build_audio_slot=lambda *_: self.voice)
        with patch.object(nodes, "_helpers", return_value=(ref, None, None, None, media)), \
                patch.object(nodes, "_load_video", side_effect=[(self.frames, None), (self.frames, soundtrack)]):
            return nodes.build_bundle(self.doc)[0]

    def test_native_encoding_uses_video_slot_without_an_audio_tag_in_prompt(self):
        bundle = self.bundle(self.track)
        inputs = nodes.bundle_inputs(bundle)
        self.assertEqual(list(inputs["ref_video_audios"]), ["ref_video_audio_1"])
        self.assertIs(inputs["ref_video_audios"]["ref_video_audio_1"], self.track)
        self.assertIn("<Video 2> 有声：携带原声", bundle["manifest"])
        self.assertNotIn("<Audio 1>", bundle["manifest"])
        self.assertIn("<Audio 2> 旁白", bundle["manifest"])

        clip = RecordingClip()
        waveforms = []

        def encode_audio(waveform):
            waveforms.append(waveform)
            return torch.zeros(1, 32, 2, 1)

        vae = types.SimpleNamespace(encode=lambda _: torch.zeros(1, 24, 1, 2, 2))
        audio_vae = types.SimpleNamespace(encode=encode_audio, audio_sample_rate=32000)
        prompt = "沿用 <Video 2> 的声音"
        result = nodes.H3ReferenceToVideo.execute(
            clip, bundle, prompt, 32, 32, 5, vae=vae, audio_vae=audio_vae)
        self.assertEqual(clip.types, ["video", "audio", "video", "audio"])
        blocks = result.result[0][0][1]["minimax_refs"]
        self.assertEqual([b["kind"] for b in blocks], ["video", "video_audio", "audio"])
        torch.testing.assert_close(waveforms[0].movedim(-1, 1), self.track["waveform"])
        torch.testing.assert_close(waveforms[1].movedim(-1, 1), self.voice["waveform"])
        direct = MiniMaxH3ReferenceToVideo.execute(
            RecordingClip(), prompt, 32, 32, 5, vae=vae, audio_vae=audio_vae, **inputs)
        self.assertEqual([b["kind"] for b in direct.result[0][0][1]["minimax_refs"]],
                         [b["kind"] for b in blocks])

    def test_missing_track_does_not_create_a_silent_reference(self):
        with self.assertRaisesRegex(ValueError, "没有读到可用音轨"):
            self.bundle(None)
        self.doc["videos"][1]["use_audio"] = False
        bundle = self.bundle(None)
        self.assertFalse(nodes.bundle_inputs(bundle)["ref_video_audios"])
        self.assertIn("<Audio 1> 旁白", bundle["manifest"])

    def test_missing_encoder_is_reported(self):
        bundle = self.bundle(self.track)
        for key in ("vae", "audio_vae"):
            kwargs = {"vae": object(), "audio_vae": object(), key: None}
            with self.assertRaisesRegex(ValueError, f"接入 {key}（"):
                nodes.H3ReferenceToVideo.execute(RecordingClip(), bundle, "", 32, 32, 5, **kwargs)


if __name__ == "__main__":
    unittest.main()
