"""Regression tests for H3 clip dimensions without loading ComfyUI."""
import copy
import runpy
import unittest
from pathlib import Path

mod = runpy.run_path(str(Path(__file__).resolve().parents[2] / "clipstream/clipbin/dimensions.py"))
dimensions = mod["latent_resolution"]
display = mod["display_dimensions"]


class Dimensions(unittest.TestCase):
    def setUp(self):
        self.row = dict(has_latent=True, video_shape=[1, 24, 47, 38, 66], resolution=[528, 304])

    def test_archive(self):
        self.assertEqual(dimensions((1, 24, 47, 38, 66)), [1056, 608])
        self.assertEqual(dimensions((1, 24, 47, 82, 48)), [768, 1312])
        self.assertEqual(dimensions((1, 16, 47, 38, 66)), [528, 304])

    def test_variants_without_video(self):
        second = dict(self.row, video_shape=[1, 24, 47, 48, 82], resolution=[656, 384])
        card = dict(variants={"一采":self.row, "二采":second})
        original = copy.deepcopy(card)
        result = display(card)
        self.assertEqual(result["variants"]["一采"]["resolution"], [1056, 608])
        self.assertEqual(result["variants"]["二采"]["resolution"], [1312, 768])
        self.assertEqual(card, original)
        self.assertEqual(display(result), result)

    def test_single_and_exceptions(self):
        self.assertEqual(display(self.row)["resolution"], [1056, 608])
        for patch in (dict(has_latent=False), dict(imported=True), dict(resolution=[1056,608]),
                      dict(resolution=[800,600]),dict(video_shape=[1,16,47,38,66]),
                      dict(video_shape=[1,24,0,38,66]),dict(video_shape=None),dict(video_shape=[24])):
            row = dict(self.row, **patch)
            self.assertEqual(display(row), row)
            card = dict(variants={"一采":row})
            self.assertEqual(display(card), card)
