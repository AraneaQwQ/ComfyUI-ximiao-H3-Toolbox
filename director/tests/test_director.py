"""Unit tests for the director board backend. Run from the Toolbox folder's parent:
    python -m unittest ComfyUI-ximiao-H3-Toolbox.director.tests.test_director
or directly: python director/tests/test_director.py
"""
import copy
import importlib
import json
import os
import shutil
import sys
import types
import unittest
import uuid
from unittest.mock import patch

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if "h3tb" not in sys.modules:
    pkg = types.ModuleType("h3tb")
    pkg.__path__ = [ROOT]
    sys.modules["h3tb"] = pkg
compose_mod = importlib.import_module("h3tb.director.compose")
store_mod = importlib.import_module("h3tb.director.store")
runner_mod = importlib.import_module("h3tb.director.runner")
client_mod = importlib.import_module("h3tb.director.client")


class TempDir:
    """Plain folder: tempfile.mkdtemp applies a restrictive ACL on Windows (Python 3.13+)."""

    def __init__(self):
        base = os.environ.get("H3_DIRECTOR_TEST_TMP") or os.path.join(ROOT, ".tmp_tests")
        self.name = os.path.join(base, uuid.uuid4().hex[:10])
        os.makedirs(self.name)

    def __enter__(self):
        return self.name

    def __exit__(self, *exc):
        self.cleanup()

    def cleanup(self):
        shutil.rmtree(self.name, ignore_errors=True)

REFS = {"version": 1, "images": [
    {"id": "img-a", "name": "A", "skip": False, "filename": "a.png", "subfolder": "s", "type": "input"},
    {"id": "img-b", "name": "B", "skip": True, "filename": "b.png", "subfolder": "s", "type": "input"}],
    "audios": [], "videos": []}

TEMPLATE = {
    "21": {"class_type": "AmiaomiaoH3_GenerationSettings", "inputs": {"seconds": 14, "megapixels": 0.9, "upscale": 1.5,
                                                                       "ratio": "16:9", "orientation": "竖", "follow_reference": False}},
    "27": {"class_type": "AmiaomiaoH3_Prompt", "inputs": {"text": "old", "refs": ["5994", 0]}},
    "38": {"class_type": "Seed (rgthree)", "inputs": {"seed": -1}},
    "50": {"class_type": "AmiaomiaoH3_MiniMaxClipStageSaver", "inputs": {"shot_tag": "Auto", "link": ["6108", 2], "latent_2": ["sample", 0]}},
    "5994": {"class_type": "AmiaomiaoH3_ReferenceHub", "inputs": {"references": json.dumps(REFS)}},
    "6108": {"class_type": "AmiaomiaoH3_MiniMaxClipStagePickerMotionV2",
             "inputs": {"project_name": "x", "mode": "接续前段", "clip_selection": "latest", "passes": "双采",
                        "draft_only": False, "refine_clip": "", "refine_revision": "", "stage_plan": ""}},
    "sample": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["a:1", 0]}},
    "a:1": {"class_type": "RandomNoise", "inputs": {"noise_seed": ["38", 0]}},
}


def board(**extra):
    data = {"title": "测试剧本", "project": "P", "template": "t", "defaults": {"seconds": 1, "megapixels": 0.1},
            "shots": [{"id": "s1", "title": "开场", "prompt": "p1"},
                      {"id": "s2", "title": "第二镜", "prompt": "p2", "after": "s1", "refs": ["img-b"]}]}
    data.update(extra)
    return store_mod.normalize_board(data)


class ComposeTests(unittest.TestCase):
    def test_video_refs_compatibility(self):
        template = copy.deepcopy(TEMPLATE)
        template["41"] = {"class_type": "AmiaomiaoH3_SecondPassPrepare", "inputs": {}}
        template["sample"]["inputs"]["latent_image"] = ["41", 0]
        template["unused"] = copy.deepcopy(template["41"])
        before = copy.deepcopy(template)
        with TempDir() as root:
            st = store_mod.Store(root)
            st.save_template("缺少开关", template)
            warnings = st.list_templates()[0]["optional"]["capabilities"]["warnings"]
            self.assertTrue(any("keep_video_refs" in msg for msg in warnings))
            self.assertNotIn("keep_video_refs", st.load_template("缺少开关")["prompt"]["41"]["inputs"])
        slots = compose_mod.find_slots(template)
        self.assertTrue(any("#41" in w and "keep_video_refs" in w for w in slots["capabilities"]["warnings"]))
        for action in ("draft", "full", "refine"):
            result = compose_mod.compose(template, board(), "s1", action,
                {"t": {"stage_revision": "r"}}, {"s1": ["t"]})
            self.assertIs(result["graph"]["41"]["inputs"]["keep_video_refs"], True)
            self.assertEqual(result["graph"]["unused"]["inputs"], {})
        self.assertEqual(template, before)
        template["toggle"] = {"class_type": "easy boolean", "inputs": {"value": False}}
        for value in (False, True, ["toggle", 0]):
            template["41"]["inputs"]["keep_video_refs"] = value
            result = compose_mod.compose(template, board(), "s1", "full", {}, {})
            self.assertEqual(result["graph"]["41"]["inputs"]["keep_video_refs"], value)
        for value in (None, "false", ["absent", 0]):
            template["41"]["inputs"]["keep_video_refs"] = value
            with self.assertRaisesRegex(compose_mod.ComposeError, "keep_video_refs"):
                compose_mod.find_slots(template)

    def test_missing_input_error(self):
        item = {"type": "required_input_missing", "details": "keep_video_refs"}
        msg = client_mod._error_text({"node_errors": {"41": {"errors": [item]}}})
        self.assertIn("#41：缺少必填参数 keep_video_refs（保留参考视频）", msg)
        self.assertIn("重新导出", msg)

    def test_global_steps_snapshot(self):
        template = copy.deepcopy(TEMPLATE)
        template["sigma"] = {"class_type":"AmiaomiaoH3_TwoPassSigmas","inputs":{"first_steps":7,"second_steps":4}}
        with TempDir() as root:
            st = store_mod.Store(root)
            local = {"first":5,"second":2}
            rules = {"steps":{"first":15,"second":8},"ref_size":{"megapixels":2}}
            b = st.create_board(dict(project="P",template="t",shots=[dict(id="s1",prompt="p",steps=local),dict(id="s2",prompt="p")],global_rules=rules))
            b = st.load_board(b["id"])
            runner = runner_mod.Runner(st,None,lambda _: {})
            def freeze(action,index):
                job = dict(action=action,seed=1)
                runner._freeze(b,b["shots"][index],job,{"t":{"prompt":template}})
                return job["_inputs"]["board"]
            sigma = template.pop("sigma")
            with self.assertRaises(store_mod.StoreError):
                freeze("draft",0)
            template["sigma"] = sigma
            draft=freeze("draft",0)
            self.assertEqual(freeze("refine",0)["shots"][0]["steps"],rules["steps"])
            self.assertEqual(freeze("full",1)["shots"][0]["steps"],rules["steps"])
            self.assertEqual(b["shots"][0]["steps"],local)
            b = st.save_board(b["id"],dict(b,global_rules={"ref_size":{"megapixels":2}}),b["edit_revision"])
            self.assertEqual(freeze("draft",0)["shots"][0]["steps"],local)
            self.assertEqual(freeze("draft",1)["shots"][0]["steps"],{})
            out = compose_mod.compose(template,draft,"s1","draft",{}, {})
            self.assertEqual(out["graph"]["sigma"]["inputs"],dict(first_steps=15,second_steps=8))
            self.assertEqual(out["summary"]["steps"],rules["steps"])
            self.assertEqual(template["sigma"]["inputs"]["first_steps"],7)

    def test_global_steps_validation(self):
        for x in (None,{},{"first":4},{"first":1,"second":2,"extra":1},*[dict(first=v,second=2) for v in (0,201,1.5,False,"7")]):
            with self.assertRaises(store_mod.StoreError):
                board(global_rules={"steps":x})
        self.assertEqual(board(global_rules={"steps":dict(first=1,second=200)})["global_rules"]["steps"]["second"],200)



    def test_global_reference_snapshot(self):
        rule = dict(megapixels=3, upscale=False, resampling="Bicubic")
        local = dict(id="s1", prompt="p", ref_megapixels=1.5, ref_upscale=True, ref_resampling="Nearest")
        with TempDir() as root:
            st = store_mod.Store(root)
            b = st.create_board(dict(project="P",template="t", shots=[local], global_rules={"ref_size":rule}))
            self.assertEqual(b["global_rules"]["ref_size"], rule)
            runner = runner_mod.Runner(st, None, lambda _: {})
            job = dict(action="draft", seed=10)
            runner._freeze(b, b["shots"][0], job, {"t":{"prompt":copy.deepcopy(TEMPLATE)}})
            frozen = job["_inputs"]["board"]
            self.assertEqual(b["shots"][0]["ref_megapixels"],1.5)
            saved = st.save_board(b["id"],dict(b, global_rules={}, shots=[b["shots"][0],dict(id="s2",prompt="new",scene=b["shots"][0]["scene"])]),b["edit_revision"])
            self.assertNotIn("global_rules",saved)
            self.assertEqual(saved["shots"][0]["ref_resampling"],"Nearest")
            self.assertTrue(saved["shots"][0]["ref_upscale"])
            out = compose_mod.compose(copy.deepcopy(TEMPLATE), frozen, "s1", "draft", {}, {})
            self.assertEqual(out["summary"]["ref_size"], rule)
            hub = out["graph"]["5994"]["inputs"]
            self.assertEqual((hub["target_megapixels"],hub["upscale_small_images"],hub["resampling_method"]),(3,False,"Bicubic"))
            saved = st.save_board(b["id"],dict(saved,global_rules={"ref_size":rule}),saved["edit_revision"])
            saved = st.load_board(b["id"])
            runner._freeze(saved,saved["shots"][1],job,{"t":{"prompt":copy.deepcopy(TEMPLATE)}})
            self.assertEqual(job["_inputs"]["board"]["shots"][0]["ref_megapixels"],3)

    def test_global_reference_invalid(self):
        for ref in [None,{},{"megapixels":0},{"megapixels":True},{"megapixels":9},{"upscale":"false"},{"resampling":"bad"},{"other":1}]:
            with self.assertRaises(store_mod.StoreError):
                board(global_rules={"ref_size":ref})



    def test_control_only_saved_sampling_noise(self):
        graph = copy.deepcopy(TEMPLATE)
        graph["extra"] = {"class_type": "RandomNoise", "inputs": {"noise_seed": 123}}
        def submit():
            return compose_mod.compose(graph, board(), "s1", "full", {}, {}, 7)["graph"]
        result = submit()
        self.assertEqual(result["extra"], graph["extra"])
        self.assertEqual(result["38"]["inputs"]["seed"], 7)
        self.assertEqual(graph["38"]["inputs"]["seed"], -1)
        graph["extra"]["inputs"]["noise_seed"] = ["38", 0]
        slots = compose_mod.find_slots(graph)
        self.assertEqual(slots["seeds"], 0)
        self.assertIn("#extra", slots["capabilities"]["warnings"][0])
        self.assertEqual(submit()["38"], graph["38"])
        graph["a:1"]["inputs"]["noise_seed"] = 0
        self.assertEqual(submit()["a:1"]["inputs"]["noise_seed"], 7)

    def test_reinspect_changed_connections_and_ids(self):
        graph = copy.deepcopy(TEMPLATE)
        graph["new"] = graph.pop("sample")
        graph["50"]["inputs"]["latent_2"] = ["new", 0]
        graph["kj"] = {"class_type": "ModelPreviewOverrideKJ", "inputs": {}}
        graph["new"]["inputs"]["model"] = ["kj", 0]
        slots = compose_mod.find_slots(graph)
        self.assertEqual(slots["capabilities"]["sampling"], "single")
        self.assertEqual(slots["preview_phases"], {"kj": [1]})
        graph["new"]["inputs"]["model"] = ["wrapper", 0]
        graph["wrapper"] = {"class_type": "Other", "inputs": {"source": ["kj", 0]}}
        graph["sigma"] = {"class_type": "AmiaomiaoH3_TwoPassSigmas", "inputs": {"first_steps": ["38", 0]}}
        slots = compose_mod.find_slots(graph)
        self.assertIsNone(slots["preview"])
        self.assertIsNone(slots["steps"])
        self.assertEqual(slots["capabilities"]["preview"], "partial")
        self.assertIn("#kj", str(slots["capabilities"]["warnings"]))

    def test_workflow_topology_only_compares_connected_types_and_links(self):
        import runpy
        helpers = runpy.run_path(os.path.join(ROOT, "clipstream", "clipbin", "workflow_identity.py"))
        topology, compare = helpers["topology"], helpers["compare_topology"]
        graph = {"save": {"class_type": "Saver", "inputs": {"video": ["a", 0]}},
                 "a": {"class_type": "Sampler", "inputs": {"seed": 1, "strength": 0.7}}}
        before = topology(graph, "save")
        graph["a"]["inputs"].update(seed=42, strength=1.2)
        graph["unused"] = {"class_type": "Preview", "inputs": {}}
        self.assertEqual(before, topology(graph, "save"))
        self.assertIsNone(compare(None, before))
        self.assertEqual(compare(before, before), [])
        graph["save"]["inputs"]["video"][1] = 1
        self.assertEqual(compare(before, topology(graph, "save")), ["#save video 连线变化"])
        graph["a"]["class_type"] = "NewSampler"
        self.assertIn("#a Sampler → NewSampler", compare(before, topology(graph, "save")))

    def test_inspector_records_each_file_without_using_latent_dimensions(self):
        from h3tb.director.records import recorded_video_stats
        results = {"draft.mp4": {"width": 384, "height": 704, "frames": 216},
                   "final.mp4": {"width": 768, "height": 1408, "frames": 210}}
        results["draft.mp4"].update(fps=24, video_duration=9, duration=12)
        probe = lambda path: results.get(os.path.basename(path))
        card = {"variants": {"一采": {"resolution": [688, 384], "frames": 243, "video_file": "draft.mp4"},
                             "二采": {"resolution": [1376, 768], "video_file": "final.mp4"}}}
        record = recorded_video_stats("clip", card, "dual", probe)
        self.assertEqual((record["一采"]["fps"], record["一采"]["duration"]), (24, 9))
        self.assertIsNone(record["二采"]["duration"])
        self.assertEqual([record[k]["frames"] for k in ("一采", "二采")], [216, 210])
        self.assertEqual([record[k]["width"] for k in ("一采", "二采")], [384, 768])
        del card["variants"]["一采"]["video_file"]
        self.assertNotIn("一采", recorded_video_stats("clip", card, "dual", probe))

    def test_kj_previews_follow_the_sampler_model_not_the_title_or_latent(self):
        graph = copy.deepcopy(TEMPLATE)
        graph.update({
            "sigmas": {"class_type": "AmiaomiaoH3_TwoPassSigmas", "inputs": {"model": ["kj1", 0]}},
            "kj2": {"class_type": "ModelPreviewOverrideKJ", "inputs": {"preview_frames": 24}},
            "kj1": {"class_type": "ModelPreviewOverrideKJ", "inputs": {"preview_frames": 999}},
            "patch": {"class_type": "ModelPatch", "inputs": {"model": ["kj1", 0]}},
            "guider1": {"class_type": "BasicGuider", "inputs": {"model": ["patch", 0]}},
            "guider2": {"class_type": "BasicGuider", "inputs": {"model": ["kj2", 0]}},
            "group:s2": {"class_type": "SamplerCustomAdvanced", "inputs": {
                "guider": ["guider2", 0], "sigmas": ["sigmas", 1], "latent_image": ["group:s1", 0]}},
            "group:s1": {"class_type": "SamplerCustomAdvanced", "inputs": {
                "guider": ["guider1", 0], "sigmas": ["sigmas", 0]}},
        })
        graph["50"]["inputs"]["latent_2"] = ["group:s2", 0]
        with TempDir() as root:
            st = store_mod.Store(root)
            info = st.save_template("dual preview", graph)
            self.assertEqual(info["optional"]["preview_phases"], {"kj1": [1], "kj2": [2]})
            saved = st.load_template("dual preview")["prompt"]
            self.assertEqual(saved["kj1"], graph["kj1"])
            self.assertEqual(saved["kj2"], graph["kj2"])
        graph["guider2"]["inputs"]["model"] = ["patch", 0]
        self.assertEqual(set(compose_mod.find_slots(graph)["preview_phases"]["kj1"]), {1, 2})

    def test_bench_rows_are_kept_but_never_become_inputs(self):
        # 候场 is stored as parked rows (skip: true) in the same references document.
        doc = {"version": 1, "images": [
            {"id": "image-1", "name": "A", "filename": "a.png", "subfolder": "s", "type": "input", "skip": False},
            {"id": "image-2", "name": "B", "filename": "b.png", "subfolder": "s", "type": "input", "skip": True}],
            "audios": [], "videos": []}
        b = board(shots=[{"id": "s1", "prompt": "<Picture 1>", "references": doc}])
        kept = b["shots"][0]["references"]["images"]
        self.assertEqual([r["skip"] for r in kept], [False, True])
        out = compose_mod.compose(copy.deepcopy(TEMPLATE), b, "s1", "draft", {}, {})
        refs = json.loads(out["graph"]["5994"]["inputs"]["references"])
        from h3tb.refs.core import assign_labels, parse_document
        rows = assign_labels(parse_document(refs))
        self.assertEqual([(r["label"], r["card"]["name"]) for r in rows], [("<Picture 1>", "A")])

    def test_prompt_referencing_a_benched_asset_is_refused(self):
        b = board(shots=[{"id": "s1", "prompt": "<已下场 Picture 2 #abc> walks"}])
        with self.assertRaises(compose_mod.ComposeError):
            compose_mod.compose(copy.deepcopy(TEMPLATE), b, "s1", "draft", {}, {})
        # Refine reuses the stored prompt and is not blocked here.

    def test_reference_size_override_is_written_to_the_hub_and_inherits_otherwise(self):
        template = copy.deepcopy(TEMPLATE)
        template["5994"]["inputs"].update(target_megapixels=0.25, upscale_small_images=False)
        b = board(shots=[{"id": "s1", "prompt": "x", "ref_megapixels": 0.5, "ref_upscale": True}, {"id": "s2", "prompt": "y"}])
        self.assertEqual((b["shots"][0]["ref_megapixels"], b["shots"][0]["ref_upscale"]), (0.5, True))
        self.assertNotIn("ref_megapixels", b["shots"][1])
        out = compose_mod.compose(template, b, "s1", "draft", {}, {})
        hub = out["graph"]["5994"]["inputs"]
        self.assertEqual((hub["target_megapixels"], hub["upscale_small_images"]), (0.5, True))
        self.assertEqual(out["summary"]["ref_size"], {"megapixels": 0.5, "upscale": True})
        inherit = compose_mod.compose(template, b, "s2", "draft", {}, {})
        self.assertEqual(inherit["graph"]["5994"]["inputs"]["target_megapixels"], 0.25)
        self.assertNotIn("ref_size", inherit["summary"])
        info = store_mod.template_info("t", {"name": "t", "saved_at": 0, "prompt": template})
        self.assertEqual(info["ref_size"], {"megapixels": 0.25, "upscale": False, "resampling": "Lanczos"})
        with TempDir() as root:
            st = store_mod.Store(root)
            st.save_template("resize", template)
            self.assertEqual(st.list_templates()[0]["ref_size"], info["ref_size"])
        resampled = board(shots=[{"id": "s1", "prompt": "x", "ref_resampling": "Bicubic"}])
        out = compose_mod.compose(template, resampled, "s1", "draft", {}, {})
        self.assertEqual(out["graph"]["5994"]["inputs"]["resampling_method"], "Bicubic")
        with self.assertRaises(store_mod.StoreError):
            board(shots=[{"id": "s1", "prompt": "x", "ref_megapixels": 99}])
        template["5994"]["inputs"]["target_megapixels"] = ["9", 0]
        with self.assertRaises(compose_mod.ComposeError):
            compose_mod.compose(template, b, "s1", "draft", {}, {})

    def test_skip_draft_decode_only_removes_optional_outputs_from_full_dual(self):
        template = copy.deepcopy(TEMPLATE)
        template.update({
            "decode": {"class_type": "Decode", "inputs": {"latent": ["first", 0]}},
            "first": {"class_type": "Sampler", "inputs": {}},
            "45": {"class_type": "VideoCombineV2", "inputs": {"images": ["decode", 0], "audio": ["decode", 1]}},
            "46": {"class_type": "VideoCombineV2", "inputs": {"latent": ["first", 0]}},
            "47": {"class_type": "AmiaomiaoH3_H3 Video Compare Slider",
                   "inputs": {"before_video": ["45", 0], "after_video": ["46", 0]}},
        })
        template["50"]["inputs"].update(draft_video=["45", 0], video=["46", 0], latent_1=["first", 0])
        self.assertTrue(compose_mod.find_slots(template)["skip_draft_decode"])
        b = board(shots=[{"id": "s1", "prompt": "test", "skip_draft_decode": True}])
        self.assertIs(b["shots"][0]["skip_draft_decode"], True)
        full = compose_mod.compose(template, b, "s1", "full", {}, {})
        self.assertTrue(full["summary"]["skip_draft_decode"])
        self.assertEqual(set(template) - set(full["graph"]), {"45", "47"})
        inputs = full["graph"]["50"]["inputs"]
        self.assertNotIn("draft_video", inputs)
        self.assertEqual((inputs["latent_1"], inputs["video"]), (["first", 0], ["46", 0]))
        for action in ("draft", "refine", "full"):
            with self.subTest(action=action):
                b["defaults"]["passes"] = "单采" if action == "full" else "双采"
                result = compose_mod.compose(template, b, "s1", action,
                                             {"c1": {"stage_revision": "r1"}}, {"s1": ["c1"]})
                self.assertFalse(result["summary"]["skip_draft_decode"])
                self.assertEqual(result["graph"]["50"]["inputs"]["draft_video"], ["45", 0])
                self.assertIn("47", result["graph"])
        b["defaults"]["passes"] = "双采"
        for source in ("45", "decode"):
            with self.subTest(other_output_source=source):
                template["extra"] = {"class_type": "OtherOutput", "inputs": {"media": [source, 0]}}
                self.assertFalse(compose_mod.find_slots(template)["skip_draft_decode"])
                result = compose_mod.compose(template, b, "s1", "full", {}, {})
                self.assertFalse(result["summary"]["skip_draft_decode"])
                self.assertIn("45", result["graph"])
        del template["extra"]
        del b["shots"][0]["skip_draft_decode"]
        self.assertIn("45", compose_mod.compose(template, b, "s1", "full", {}, {})["graph"])
        b["defaults"]["skip_draft_decode"] = True
        self.assertNotIn("45", compose_mod.compose(template, b, "s1", "full", {}, {})["graph"])
        b["shots"][0]["skip_draft_decode"] = False
        self.assertIn("45", compose_mod.compose(template, b, "s1", "full", {}, {})["graph"])

    def test_continuation_overrides_reach_both_passes(self):
        graph = copy.deepcopy(TEMPLATE)
        for nid in ("first_motion", "second_motion"):
            graph[nid] = {"class_type": "AmiaomiaoH3_MiniMaxH3MotionContextClipStreamV2", "inputs": {}}
        series = board(defaults={"context_length": "22", "enable_audio_context": True, "audio_context_length": 24})
        series["shots"][0].update(audio_context_length=0, enable_audio_context=False)
        out = compose_mod.compose(graph, series, "s1", "full", {}, {})
        for nid in ("6108", "first_motion", "second_motion"):
            inputs = out["graph"][nid]["inputs"]
            self.assertEqual((inputs["context_length"], inputs["enable_audio_context"], inputs["audio_context_length"]),
                             ("22", False, 0))

    def test_new_shot_fills_slots_and_resets_picker(self):
        out = compose_mod.compose(TEMPLATE, board(), "s1", "draft", {}, {}, seed=7)
        g = out["graph"]
        self.assertEqual(g["27"]["inputs"]["text"], "p1")
        self.assertEqual(g["21"]["inputs"]["seconds"], 1)
        self.assertEqual(g["21"]["inputs"]["megapixels"], 0.1)
        p = g["6108"]["inputs"]
        self.assertEqual((p["project_name"], p["mode"], p["passes"], p["draft_only"]), ("P", "全新段落", "双采", True))
        self.assertEqual(g["50"]["inputs"]["shot_tag"], "开场")
        self.assertEqual(g["38"]["inputs"]["seed"], 7)
        self.assertEqual(TEMPLATE["27"]["inputs"]["text"], "old", "template must not be mutated")

    def test_continuation_uses_parent_take_and_refs(self):
        clips = {"c1": {"clip_id": "c1"}, "c0": {"clip_id": "c0"}}
        out = compose_mod.compose(TEMPLATE, board(), "s2", "full", clips, {"s1": ["c0", "c1"]})
        p = out["graph"]["6108"]["inputs"]
        self.assertEqual((p["mode"], p["clip_selection"], p["draft_only"]), ("接续前段", "c1", False))
        refs = json.loads(out["graph"]["5994"]["inputs"]["references"])
        self.assertEqual([r["skip"] for r in refs["images"]], [True, False])

    def test_explicit_take_wins_and_deleted_take_is_ignored(self):
        b = board()
        b["shots"][0]["take"] = "c0"
        out = compose_mod.compose(TEMPLATE, b, "s2", "full", {"c0": {}, "c1": {}}, {"s1": ["c0", "c1"]})
        self.assertEqual(out["graph"]["6108"]["inputs"]["clip_selection"], "c0")
        out = compose_mod.compose(TEMPLATE, b, "s2", "full", {"c1": {}}, {"s1": ["c0", "c1"]})
        self.assertEqual(out["graph"]["6108"]["inputs"]["clip_selection"], "c1")

    def test_shot_reference_order_controls_picture_numbers(self):
        b = board()
        b["shots"][0]["refs"] = ["img-b", "img-a"]
        graph = compose_mod.compose(TEMPLATE, b, "s1", "draft", {}, {})["graph"]
        images = json.loads(graph["5994"]["inputs"]["references"])["images"]
        self.assertEqual([r["id"] for r in images if not r["skip"]], ["img-b", "img-a"])

    def test_continuation_without_parent_take_fails(self):
        with self.assertRaisesRegex(compose_mod.ComposeError, "还没有可用版本"):
            compose_mod.compose(TEMPLATE, board(), "s2", "draft", {}, {})

    def test_refine_needs_draft_revision(self):
        clips = {"c1": {"clip_id": "c1", "stage_revision": "rev"}}
        out = compose_mod.compose(TEMPLATE, board(), "s1", "refine", clips, {"s1": ["c1"]})
        p = out["graph"]["6108"]["inputs"]
        self.assertEqual((p["refine_clip"], p["refine_revision"]), ("c1", "rev"))
        with self.assertRaisesRegex(compose_mod.ComposeError, "还没有草稿"):
            compose_mod.compose(TEMPLATE, board(), "s1", "refine", {}, {})

    def test_single_pass_never_sets_draft_only(self):
        b = board(defaults={"passes": "单采"})
        out = compose_mod.compose(TEMPLATE, b, "s1", "draft", {}, {})
        self.assertFalse(out["graph"]["6108"]["inputs"]["draft_only"])
        with self.assertRaisesRegex(compose_mod.ComposeError, "单采"):
            compose_mod.compose(TEMPLATE, b, "s1", "refine", {}, {})

    def test_random_seed_when_unset(self):
        out = compose_mod.compose(TEMPLATE, board(), "s1", "draft", {}, {})
        self.assertGreaterEqual(out["seed"], 0)
        self.assertEqual(out["graph"]["38"]["inputs"]["seed"], out["seed"])

    def test_template_rejections(self):
        bad = copy.deepcopy(TEMPLATE)
        bad["99"] = copy.deepcopy(bad["50"])
        with self.assertRaisesRegex(compose_mod.ComposeError, "2 个"):
            compose_mod.find_slots(bad)
        bad = copy.deepcopy(TEMPLATE)
        bad["27"]["inputs"]["text"] = ["1", 0]
        with self.assertRaisesRegex(compose_mod.ComposeError, "连着"):
            compose_mod.find_slots(bad)
        with self.assertRaises(compose_mod.ComposeError):
            compose_mod.find_slots({"nodes": [], "links": []})

    def test_empty_prompt_rejected(self):
        b = board()
        b["shots"][0]["prompt"] = ""
        with self.assertRaisesRegex(compose_mod.ComposeError, "提示词"):
            compose_mod.compose(TEMPLATE, b, "s1", "draft", {}, {})


class BoardTests(unittest.TestCase):
    def test_shared_bench_roundtrip_and_revision(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            shot = {"id": "s1", "prompt": "<Picture 1>", "references": {"images": [{"filename": "on.png"}]}}
            b = st.create_board({"shots": [shot]})
            self.assertNotIn("cast_bench", b)
            rows = [{"filename": f"{i}.png", "pinned": i == 0} for i in range(65)]
            saved = st.save_board(b["id"], {**b, "cast_bench": {"images": rows}}, b["edit_revision"])
            self.assertEqual(saved["shots"][0]["references"], b["shots"][0]["references"])
            self.assertEqual(saved["shots"][0]["prompt"], "<Picture 1>")
            self.assertEqual(len(saved["cast_bench"]["images"]), 65)
            self.assertTrue(all(row["skip"] for row in saved["cast_bench"]["images"]))
            self.assertTrue(saved["cast_bench"]["images"][0]["pinned"])
            with self.assertRaises(store_mod.Conflict):
                st.save_board(b["id"], {**b, "cast_bench": {}}, b["edit_revision"])
            compat = {key: value for key, value in saved.items() if key != "cast_bench"}
            kept = st.save_board(b["id"], compat, saved["edit_revision"])
            self.assertEqual(kept["cast_bench"], saved["cast_bench"])
            st.save_board(b["id"], {**kept, "cast_bench": {}}, kept["edit_revision"])
            self.assertEqual(st.load_board(b["id"])["cast_bench"]["images"], [])

    def test_validation(self):
        with self.assertRaisesRegex(store_mod.StoreError, "重复"):
            store_mod.normalize_board({"shots": [{"id": "a"}, {"id": "a"}]})
        with self.assertRaisesRegex(store_mod.StoreError, "不存在"):
            store_mod.normalize_board({"shots": [{"id": "a", "after": "zz"}]})
        with self.assertRaisesRegex(store_mod.StoreError, "圈"):
            store_mod.normalize_board({"shots": [{"id": "a", "after": "b"}, {"id": "b", "after": "a"}]})
        with self.assertRaisesRegex(store_mod.StoreError, "范围"):
            store_mod.normalize_board({"shots": [{"id": "a", "seconds": 999}]})
        with self.assertRaisesRegex(store_mod.StoreError, "id"):
            store_mod.normalize_board({"shots": [{"id": "../x"}]})

    def test_store_roundtrip_and_conflict(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            b = st.create_board({"title": "T", "shots": [{"id": "s1"}]})
            self.assertEqual(st.list_boards()[0]["id"], b["id"])
            saved = st.save_board(b["id"], {**b, "title": "T2"}, b["edit_revision"])
            self.assertEqual((saved["revision"], saved["edit_revision"]), (2, 2))
            with self.assertRaises(store_mod.Conflict):
                st.save_board(b["id"], b, 1)
            st.add_take(b["id"], "s1", "c1")
            st.add_take(b["id"], "s1", "c1")
            self.assertEqual(st.takes(b["id"]), {"s1": ["c1"]})
            with self.assertRaises(store_mod.StoreError):
                st.load_board("../../etc")
            with self.assertRaisesRegex(store_mod.StoreError, "确认"):
                st.delete_board(b["id"], "wrong")
            st.delete_board(b["id"], "T2")
            self.assertEqual(st.list_boards(), [])

    def test_templates(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            info = st.save_template("双采 v1", TEMPLATE)
            self.assertEqual(info["slots"]["picker"], "6108")
            self.assertEqual(st.list_templates()[0]["name"], "双采 v1")
            with self.assertRaisesRegex(store_mod.StoreError, "不能用于"):
                st.save_template("bad", {"1": {"class_type": "X", "inputs": {}}})
            with self.assertRaises(store_mod.StoreError):
                st.save_template("../evil", TEMPLATE)
            st.delete_template("双采 v1")
            self.assertEqual(st.list_templates(), [])


class FakeClient:
    client_id = "director-test"
    def __init__(self):
        self.submitted, self.cancelled, self.states, self.reject = [], [], {}, None

    def submit(self, graph, prompt_id=None, receipt=None):
        if self.reject:
            return None, self.reject
        pid = f"p{len(self.submitted)}"
        self.submitted.append(graph)
        self.states[pid] = {"state": "queued"}
        return pid, None

    def status(self, pid):
        return self.states.get(pid, {"state": "missing"})

    def cancel(self, pid):
        self.cancelled.append(pid)

    def finish(self, pid, clip_id):
        self.states[pid] = {"state": "done", "outputs": {"50": {"h3_clip_v2": [{"clip_id": clip_id}]}}}


class RunnerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TempDir()
        self.store = store_mod.Store(self.tmp.name)
        self.store.save_template("t", TEMPLATE)
        b = board()
        b["shots"][1]["references"] = {"images": [dict(REFS["images"][1], skip=False)]}
        self.board = self.store.create_board(b)
        self.client = FakeClient()
        self.clips = {}
        self.runner = runner_mod.Runner(self.store, self.client, lambda project: self.clips)

    def tearDown(self):
        self.tmp.cleanup()

    def test_frozen_input_survives_edit_template_replacement_restart_and_retry(self):
        bid = self.board["id"]
        b = self.store.load_board(bid)
        shot = b["shots"][0]
        original = "  first\n<Picture 1>  \n"
        shot.update(prompt=original, references=copy.deepcopy(REFS))
        b = self.store.save_board(bid, b, b["edit_revision"])
        job, = self.runner.enqueue(bid, ["s1"], "full", revision=b["edit_revision"])
        self.assertNotIn("_inputs", self.runner.snapshot()["jobs"][0])
        self.assertIsInstance(job["seed"], int)
        b["shots"][0].update(prompt="changed", references={"images": []})
        b["defaults"]["seconds"] = 4
        self.store.save_board(bid, b, b["edit_revision"])
        replacement = copy.deepcopy(TEMPLATE)
        replacement["custom"] = {"class_type": "Other", "inputs": {}}
        self.store.save_template("t", replacement)
        restarted = runner_mod.Runner(self.store, self.client, lambda _: {})
        restarted.step()
        graph = self.client.submitted[0]
        self.assertEqual(graph["27"]["inputs"]["text"], original)
        self.assertEqual(graph["21"]["inputs"]["seconds"], 1)
        self.assertEqual(graph["38"]["inputs"]["seed"], job["seed"])
        self.assertTrue(json.loads(graph["5994"]["inputs"]["references"])["images"])
        self.assertNotIn("custom", graph)
        restarted.cancel(job["id"])
        restarted.retry(job["id"])
        restarted.step()
        self.assertEqual(self.client.submitted[1], graph)
        self.assertEqual(self.store.load_board(bid)["shots"][0]["prompt"], "changed")
        self.assertIn("custom", self.store.load_template("t")["prompt"])

    def test_replaced_input_stops_before_submission(self):
        from h3tb.director.records import media_versions
        # Load the pure resolver without registering the ComfyUI extension.
        package = types.ModuleType("h3tb.long_video.core")
        package.__path__ = [os.path.join(ROOT, "long_video", "core")]
        modules = patch.dict(sys.modules, {package.__name__: package})
        modules.start()
        self.addCleanup(modules.stop)
        bid = self.board["id"]
        b = self.store.load_board(bid)
        b["shots"][0]["references"] = {"images": [{"filename": "asset.png"}]}
        self.store.save_board(bid, b, b["edit_revision"])
        path = os.path.join(self.tmp.name, "asset.png")
        with open(path, "wb") as f:
            f.write(b"original")
        self.runner.media_versions = lambda refs: media_versions(refs, {"input": self.tmp.name})
        job, = self.runner.enqueue(bid, ["s1"], "draft")
        with open(path, "wb") as f:
            f.write(b"changed file")
        self.runner.step()
        self.assertIn("asset.png", job["error"])
        self.assertFalse(self.client.submitted)

    def test_stale_editor_does_not_queue(self):
        with self.assertRaises(store_mod.Conflict):
            self.runner.enqueue(self.board["id"], ["s1"], "draft", revision=-1)
        with self.assertRaises(store_mod.Conflict):
            self.runner.batch(self.board["id"], None, "full", revision=-1)
        self.assertFalse(self.runner.jobs)

    def test_legacy_jobs_remain_readable_without_claiming_original_settings(self):
        job, = self.runner.enqueue(self.board["id"], ["s1"], "full")
        job.pop("_inputs")
        self.runner.cancel(job["id"])
        restarted = runner_mod.Runner(self.store, self.client, lambda _: {})
        self.assertFalse(restarted.snapshot()["jobs"][0]["has_snapshot"])
        with self.assertRaisesRegex(store_mod.StoreError, "旧任务"):
            restarted.retry(job["id"])

    def test_second_pass_fork(self):
        bid = self.board["id"]
        self.store.add_take(bid, "s1", "clip_old", {"action":"full","passes":"双采","seed":7,
                                                  "skip_draft_decode":True})
        self.clips["clip_old"] = dict(clip_stage="dual",stage_revision="a",can_refine_again=True)
        before = self.store.load_board(bid)
        self.assertFalse(self.runner.refine_chain(bid, ["s1"], preview=True)["plan"])
        args = (bid, ["s1"], "clip_old")
        plan = self.runner.refine_chain(*args, preview=True)["plan"]
        self.assertTrue(plan[0]["refine_again"])
        job, = self.runner.refine_chain(*args, expected=plan)["jobs"]
        self.runner.step()
        self.assertTrue(self.client.submitted, job.get("error"))
        self.assertEqual(self.client.submitted[0]["6108"]["inputs"]["refine_clip"], "clip_old")
        self.clips["clip_new"] = dict(clip_stage="dual", refined_from="clip_old", director_prompts={
            "second":{"prompt_id":job["prompt_id"],"receipt":job["_receipt"]}})
        self.client.finish(job["prompt_id"], "clip_new")
        self.runner.step()
        self.assertEqual(job["state"],"done",job.get("error"))
        after = self.store.load_board(bid)
        self.assertEqual(after["shots"][0]["take"], "clip_old")
        self.assertEqual(after["cards"]["clip_old"],before["cards"]["clip_old"])
        self.assertEqual(after["cards"]["clip_new"]["draft_origin"],"clip_old")
        self.assertEqual(after["cards"]["clip_new"]["settings"]["first"],before["cards"]["clip_old"]["settings"]["first"])

    def test_refine_global_scale_and_original_parent(self):
        bid = self.board["id"]
        self.store.add_take(bid, "s1", "draft1")
        recipe = dict(ratio="16:9", orientation="横", megapixels=1.0)
        self.clips.update(draft1=dict(stage_revision="one", clip_stage="draft", parent_clip_id="clip_old",
            stage_recipe={"inputs":{"21":recipe}}), clip_old=dict(second_shape=[1,16,10,96,172]))
        self.runner.load_selected = lambda project, ids: {k:self.clips[k] for k in ids if k in self.clips}
        b = self.store.load_board(bid)
        b["shots"][0].update(upscale=1.5, orientation="竖", megapixels=0.9)
        b["global_rules"] = {"picture":dict(recipe, upscale=2)}
        b = self.store.save_board(bid,b,b["edit_revision"])
        job, = self.runner.enqueue(bid, ["s1"], "refine", clip_id="draft1")
        self.assertEqual(self.store.load_board(bid)["shots"][0]["upscale"],1.5)
        self.runner.step()
        self.assertTrue(self.client.submitted, job.get("error"))
        self.assertEqual(self.client.submitted[0]["21"]["inputs"]["upscale"],2)

    def test_refine_local_conflict_never_submits(self):
        bid = self.board["id"]
        self.store.add_take(bid, "s1", "draft1")
        recipe = dict(ratio="16:9", orientation="横", megapixels=1.0)
        self.clips.update(draft1=dict(stage_revision="one",clip_stage="draft",parent_clip_id="clip_old",
            stage_recipe={"inputs":{"21":recipe}}), clip_old=dict(second_shape=[1,16,10,96,172]))
        self.runner.load_selected = lambda project, ids: {k:self.clips[k] for k in ids if k in self.clips}
        b = self.store.load_board(bid)
        b["shots"][0]["upscale"] = 1.5
        self.store.save_board(bid,b,b["edit_revision"])
        job, = self.runner.enqueue(bid, ["s1"], "refine", clip_id="draft1")
        self.runner.step()
        self.assertFalse(self.client.submitted)
        self.assertRegex(job["error"], "2752×1536.*2048×1152")

    def test_batch_redo_13(self):
        shots = [dict(id=f"s{i}", prompt="p", after=f"s{i-1}" if i>1 else None) for i in range(1,14)]
        pic = dict(ratio="16:9",orientation="横",megapixels=1,upscale=2)
        bid = self.store.create_board(board(shots=shots,global_rules={"picture":pic}))["id"]
        self.store.add_take(bid,"s1","original")
        self.clips["original"] = dict(clip_stage="dual",first_shape=[1,16,8,48,64])
        def plan(redo, scope=None):
            return self.runner.batch(bid,scope,"draft",redo,preview=True)
        self.assertEqual(len(plan(False)["plan"]),12)
        self.assertEqual(plan(False)["conflicts"][0]["before"],(1024,768))
        self.assertTrue(plan(True,["s2"])["conflicts"][0]["external"])
        with self.assertRaisesRegex(store_mod.StoreError,"分辨率"):
            self.runner.batch(bid,None,"draft")
        self.assertEqual(len(plan(True)["plan"]),13)
        self.assertFalse(plan(True)["conflicts"])
        self.assertFalse(self.runner.jobs)
        jobs=self.runner.batch(bid,None,"draft",True)["jobs"]
        self.assertEqual(len(jobs),13)
        for parent,child in zip(jobs,jobs[1:]):
            self.assertEqual(child["source_job"],parent["id"])
        self.runner.step()
        self.client.finish("p0","new1")
        self.runner.step()
        self.clips["new1"]={"clip_stage":"draft"}
        self.runner.step()
        self.runner.step()
        self.assertEqual(self.client.submitted[-1]["6108"]["inputs"]["clip_selection"],"new1")
        self.assertEqual(self.store.load_board(bid)["shots"][0]["take"], "new1")
        self._finish_batch(jobs)
        saved = self.store.load_board(bid)
        ids = [f"new{i}" for i in range(1, 14)]
        self.assertEqual([s["take"] for s in saved["shots"]], ids)
        self.assertEqual([saved["cards"][c]["parent"] for c in ids], [None] + ids[:-1])
        self.assertIn("original", saved["cards"])

    def _finish_batch(self, jobs):
        for _ in range(100):
            self.runner.step()
            for pid, state in list(self.client.states.items()):
                if state["state"] == "queued":
                    cid = f"new{int(pid[1:]) + 1}"
                    self.client.finish(pid, cid)
                    self.clips[cid] = dict(clip_stage="dual")
            if all(j["state"] == "done" for j in jobs):
                return
        self.fail([(j["state"], j.get("error")) for j in jobs])

    def test_batch_dimensions_and_scope(self):
        pic=dict(ratio="16:9",orientation="横",megapixels=1,upscale=2)
        b=board(global_rules={"picture":pic})
        parent,child=b["shots"]
        covers={"s1":"old"}
        clips={"old":dict(first_shape=[1,16,8,48,86],second_shape=[1,16,8,72,128])}
        def check(plan):
            return runner_mod._batch_conflicts(b,plan,covers,clips,None)
        self.assertFalse(check([(child,"draft")]))
        self.assertEqual(check([(child,"full")])[0]["stage"],"精修")
        self.assertFalse(check([(child,"refine")]))
        self.assertFalse(check([(parent,"full"),(child,"full")]))
        clips["old"]={}
        self.assertFalse(check([(child,"full")]))
        b.pop("global_rules")
        parent.update(pic)
        child.update(dict(pic,orientation="竖"))
        self.assertFalse(check([(parent,"draft"),(child,"draft")])[0]["existing"])

    def test_refine_dimensions(self):
        parent = dict(second_shape=[1,16,10,96,172])
        recipe = dict(ratio="16:9", orientation="横", megapixels=1.0)
        with self.assertRaisesRegex(compose_mod.ComposeError, "2752×1536.*2048×1152"):
            compose_mod._check_continuation_size(parent, dict(upscale=1.5), recipe)
        compose_mod._check_continuation_size(parent, dict(upscale=2),recipe)
        compose_mod._check_continuation_size({},dict(upscale=2),recipe)

    def test_refine_rejects_changed_draft_revision(self):
        bid = self.board["id"]
        self.store.add_take(bid, "s1", "draft1")
        self.clips["draft1"] = {"stage_revision": "one", "clip_stage": "draft"}
        job, = self.runner.enqueue(bid, ["s1"], "refine", clip_id="draft1")
        self.clips["draft1"]["stage_revision"] = "two"
        self.runner.step()
        self.assertIn("草稿已变化", job["error"])
        self.assertFalse(self.client.submitted)

    def test_serial_continuation(self):
        bid = self.board["id"]
        j1, j2 = self.runner.enqueue(bid, ["s1", "s2"], "full")
        self.assertEqual(j2["depends_on"], [j1["id"]])
        self.runner.step()
        self.runner.step()
        self.assertEqual(len(self.client.submitted), 1, "second shot must wait for the first")
        self.client.finish("p0", "c1")
        self.clips["c1"] = {"clip_id": "c1"}
        self.runner.step()
        self.assertEqual(self.store.takes(bid), {"s1": ["c1"]})
        self.runner.step()
        self.assertEqual(len(self.client.submitted), 2)
        self.assertEqual(self.client.submitted[1]["6108"]["inputs"]["clip_selection"], "c1")

    def test_failure_blocks_dependents(self):
        bid = self.board["id"]
        j1, j2 = self.runner.enqueue(bid, ["s1", "s2"], "full")
        self.runner.step()
        self.client.states["p0"] = {"state": "error", "error": "OOM"}
        self.runner.step()
        self.runner.step()
        jobs = {j["id"]: j for j in self.runner.snapshot()["jobs"]}
        self.assertEqual(jobs[j1["id"]]["state"], "failed")
        self.assertEqual(jobs[j1["id"]]["error"], "OOM")
        self.assertEqual(jobs[j2["id"]]["state"], "blocked")
        self.assertEqual(len(self.client.submitted), 1)

    def test_rejected_submission_records_reason(self):
        self.client.reject = "接续分辨率不一致"
        (job,) = self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.step()
        self.assertEqual(self.runner.snapshot()["jobs"][0]["error"], "接续分辨率不一致")

    def test_retry_cancelled_child_while_parent_waits(self):
        parent, child = self.runner.enqueue(self.board["id"], ["s1", "s2"], "draft")
        self.runner.cancel(child["id"])
        again, = self.runner.retry(child["id"])
        self.assertEqual(again["source_job"], parent["id"])
        self.assertEqual(again["depends_on"], [parent["id"]])

    def test_cancel_and_retry(self):
        (job,) = self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.step()
        self.runner.cancel(job["id"])
        self.assertEqual(self.client.cancelled, ["p0"])
        (again,) = self.runner.retry(job["id"])
        self.assertEqual(again["state"], "waiting")

    def test_pause_holds_queue(self):
        self.runner.set_paused(True)
        self.runner.enqueue(self.board["id"], ["s1"], "draft")
        restarted = runner_mod.Runner(self.store, FakeClient(), lambda p: {})
        restarted.step()
        self.assertTrue(restarted.paused)
        self.assertEqual(restarted.client.submitted, [])
        self.runner.step()
        self.assertEqual(self.client.submitted, [])
        self.runner.set_paused(False)
        self.assertFalse(self.store.load_paused())
        self.runner.step()
        self.assertEqual(len(self.client.submitted), 1)

    def test_restart_polls_original_id_and_restores_only_matching_result(self):
        self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.step()
        restarted = runner_mod.Runner(self.store, self.client, lambda p: self.clips)
        restarted.step()
        self.assertEqual(restarted.jobs[0]["state"], "queued")
        owner = {"prompt_id": "p0", "receipt": restarted.jobs[0]["_receipt"]}
        self.clips["saved"] = {"director_prompts": {"first": owner}}
        self.client.states.clear()
        restarted.step()
        self.assertEqual(restarted.jobs[0]["state"], "done")
        self.assertEqual(self.store.takes(self.board["id"]), {"s1": ["saved"]})
        self.assertEqual(len(self.client.submitted), 1)

    def test_recheck_keeps_children_waiting_and_rejects_ambiguous_results(self):
        a, b = self.runner.enqueue(self.board["id"], ["s1", "s2"], "draft")
        self.runner.step()
        self.client.states.clear()
        owner = {"prompt_id": "p0", "receipt": a["_receipt"]}
        self.clips.update({cid: {"director_prompts": {"first": owner}} for cid in ("one", "two")})
        r = runner_mod.Runner(self.store, self.client, lambda p: self.clips)
        r.step()
        r.step()
        self.assertEqual([j["state"] for j in r.jobs], ["unconfirmed", "waiting"])
        with self.assertRaises(store_mod.StoreError):
            r.retry(a["id"])
        self.clips["two"]["director_prompts"] = {"second": owner}
        r.recheck(a["id"])
        with self.assertRaises(store_mod.StoreError):
            r.release(a["id"])
        self.assertFalse(self.client.cancelled)
        r.step()
        self.assertEqual(r.jobs[0]["clip_id"], "one")
        self.assertEqual(len(self.client.submitted), 1)

    def test_recovery_after_card_write_does_not_reselect_or_write_twice(self):
        bid = self.board["id"]
        job, = self.runner.enqueue(bid, ["s1"], "draft")
        self.runner.step()
        self.store.add_take(bid, "s1", "old", job["summary"], job_id=job["id"])
        self.store.add_take(bid, "s1", "new", replace_take="old")
        before = self.store.load_board(bid)
        r = runner_mod.Runner(self.store, FakeClient(), lambda p: {})
        r.step()
        self.assertEqual(r.jobs[0]["state"], "done")
        self.assertEqual(self.store.load_board(bid), before)
        self.assertEqual(before["shots"][0]["take"], "new")

    def test_release_never_interrupts_comfy_and_blocks_children(self):
        self.runner.enqueue(self.board["id"], ["s1", "s2"], "draft")
        self.runner.step()
        client = FakeClient()
        r = runner_mod.Runner(self.store, client, lambda p: {})
        r.step()
        jid = r.jobs[0]["id"]
        with self.assertRaises(store_mod.StoreError):
            r.cancel(jid)
        r.release(jid)
        r.step()
        self.assertFalse(client.cancelled or client.submitted)
        self.assertEqual([j["state"] for j in r.jobs], ["cancelled", "blocked"])

    def test_late_recovery_does_not_replace_a_new_selection(self):
        bid = self.board["id"]
        self.runner.enqueue(bid, ["s1"], "draft")
        self.runner.step()
        self.store.add_take(bid, "s1", "chosen")
        self.client.finish("p0", "late")
        r = runner_mod.Runner(self.store, self.client, lambda p: {"late": {}})
        r.step()
        current = self.store.load_board(bid)
        self.assertEqual(current["shots"][0]["take"], "chosen")
        self.assertEqual(set(current["cards"]), {"chosen", "late"})

    def test_idle_check_once_without_resubmission(self):
        job, = self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.step()
        r = runner_mod.Runner(self.store, FakeClient(), lambda p: self.clips)
        r.step()
        self.assertEqual(r.jobs[0]["state"], "unconfirmed")
        self.assertIn(job["id"], r._recovery_due)
        r._recovery_due[job["id"]] = 0
        r.step()
        self.assertEqual(r.jobs[0]["state"], "queued")
        r.step()
        self.assertEqual(r.jobs[0]["state"], "unconfirmed")
        self.assertFalse(r._recovery_due)
        self.assertFalse(r.client.submitted)

    def test_refine_recovery_requires_original_clip_and_private_receipt(self):
        bid = self.board["id"]
        self.store.add_take(bid, "s1", "draft1")
        self.clips["draft1"] = {"stage_revision": "old", "clip_stage": "draft"}
        job, = self.runner.enqueue(bid, ["s1"], "refine", clip_id="draft1")
        self.runner.step()
        self.assertNotIn("_receipt", self.runner.snapshot()["jobs"][0])
        r = runner_mod.Runner(self.store, FakeClient(), lambda p: self.clips)
        owner = {"prompt_id": "p0", "receipt": job["_receipt"]}
        self.clips["other"] = {"director_prompts": {"second": owner}}
        r.step()
        self.assertEqual(r.jobs[0]["state"], "unconfirmed")
        self.clips.pop("other")
        self.clips["draft1"]["director_prompts"] = {"second": dict(owner, receipt="wrong")}
        r.recheck(job["id"])
        r.step()
        self.assertEqual(r.jobs[0]["state"], "unconfirmed")
        self.clips["draft1"]["director_prompts"] = {"second": owner}
        r.recheck(job["id"])
        r.step()
        self.assertEqual(r.jobs[0]["state"], "done")
        self.assertEqual(self.store.load_board(bid)["cards"]["draft1"]["stage"], "final")
        self.assertFalse(r.client.submitted)

    def test_submission_evidence_is_durable_before_post(self):
        job, = self.runner.enqueue(self.board["id"], ["s1"], "draft")
        with patch.object(self.client, "submit", side_effect=SystemExit), self.assertRaises(SystemExit):
            self.runner.step()
        persisted = self.store.load_jobs()[0]
        self.assertEqual(persisted["saver"], "50")
        self.assertEqual(persisted["summary"]["project"], "P")
        self.client.finish(persisted["prompt_id"], "exact")
        r = runner_mod.Runner(self.store, self.client, lambda p: {"exact": {}})
        r.step()
        self.assertEqual(r.jobs[0]["clip_id"], "exact")
        self.assertFalse(self.client.submitted)

    def test_compose_error_fails_job(self):
        (job,) = self.runner.enqueue(self.board["id"], ["s2"], "draft")
        self.runner.step()
        self.assertIn("还没有可用版本", self.runner.snapshot()["jobs"][0]["error"])

    def test_unexpected_error_fails_once_and_queue_moves_on(self):
        def broken(project):
            raise FileNotFoundError("boom")
        self.runner.load_clips = broken
        self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.load_clips = broken
        self.runner.step()
        job = self.runner.snapshot()["jobs"][0]
        self.assertEqual(job["state"], "failed")
        self.assertIn("内部错误", job["error"])
        self.runner.load_clips = lambda project: {}
        self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.step()
        self.assertEqual(len(self.client.submitted), 1)


class ClientTests(unittest.TestCase):
    def test_stage_ownership_roundtrip_and_replacement(self):
        import runpy
        helpers = runpy.run_path(os.path.join(ROOT, "clipstream", "clipbin", "receipts.py"))
        client = client_mod.ComfyClient("http://localhost")
        pid, receipt = str(uuid.uuid4()), uuid.uuid4().hex
        with patch.object(client, "_request", return_value=(200, {"prompt_id": pid})) as post:
            client.submit({}, pid, receipt)
        payload = post.call_args.args[2]
        self.assertEqual(payload["prompt"], {})
        owner = helpers["submission_owner"](payload)
        self.assertEqual(owner, {"prompt_id": pid, "receipt": receipt})
        self.assertIsNone(helpers["submission_owner"]({"client_id": client.client_id, "prompt_id": pid}))
        card = {}
        write = helpers["record_stage_owner"]
        write(card, {"stage": "first", "director_prompt": owner})
        write(card, {"stage": "second", "director_prompt": dict(owner, receipt="new")})
        self.assertEqual(set(card["director_prompts"]), {"first", "second"})
        write(card, {"stage": "second"})
        self.assertEqual(card["director_prompts"], {"first": owner})
        write(card, {"stage": "full", "director_prompt": owner})
        write(card, {"stage": "second"})
        self.assertNotIn("director_prompts", card)

    def test_history_http_error_does_not_look_like_a_missing_job(self):
        client = client_mod.ComfyClient("http://localhost")
        client._request = lambda *args: (503, {})
        self.assertEqual(client.status("p")["state"], "unknown")

    def test_error_text(self):
        body = {"error": {"details": "Custom validation failed for node: message - H3 抽卡：x"},
                "node_errors": {"1": {"errors": [{"details": "message - H3 抽卡：x"}]}}}
        self.assertEqual(client_mod._error_text(body), "#1：H3 抽卡：x")

    def test_history_error_identifies_the_exact_node(self):
        client = client_mod.ComfyClient("http://localhost")
        failure = {"node_id": "17:23", "node_type": "Sampler", "exception_message": "OOM"}
        client._request = lambda *args: (200, {"p": {"status": {
            "status_str": "error", "messages": [["execution_error", failure]]}}})
        self.assertEqual(client.status("p")["error"], "#17:23 Sampler：OOM")

    def test_slow_reply_keeps_tracking_own_id(self):
        import socket
        client = client_mod.ComfyClient("http://127.0.0.1:1")
        sent = {}

        def slow(method, path, payload=None):
            sent.update(payload or {})
            raise socket.timeout("timed out")
        client._request = slow
        pid, error = client.submit({"1": {}})
        self.assertIsNone(error)
        self.assertEqual(pid, sent["prompt_id"])

    def test_connection_reset_keeps_reserved_id(self):
        client = client_mod.ComfyClient("http://127.0.0.1:1")
        with patch.object(client, "_request", side_effect=ConnectionResetError()):
            self.assertEqual(client.submit({}, "reserved"), ("reserved", None))

    def test_refused_is_an_error(self):
        import urllib.error
        client = client_mod.ComfyClient("http://127.0.0.1:1")

        def refused(method, path, payload=None):
            raise urllib.error.URLError(ConnectionRefusedError("refused"))
        client._request = refused
        pid, error = client.submit({"1": {}})
        self.assertIsNone(pid)
        self.assertIn("连不上", error)


class MissingGraceTests(RunnerTests):
    def test_lock_is_free_while_submitting(self):
        import threading
        seen = {}
        runner = self.runner
        original = self.client.submit

        def submit(graph, prompt_id, receipt):
            # Same thread would re-enter an RLock, so probe from another thread.
            def probe_lock():
                got = runner._lock.acquire(timeout=1)
                seen["free"] = got
                if got:
                    runner._lock.release()
            probe = threading.Thread(target=probe_lock)
            probe.start()
            probe.join()
            return original(graph, prompt_id)
        self.client.submit = submit
        self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.step()
        self.assertTrue(seen.get("free"), "runner lock must not be held during HTTP")

    def test_cancel_during_submit_cancels_in_comfy(self):
        original = self.client.submit

        def submit(graph, prompt_id, receipt):
            self.runner.cancel(self.runner.jobs[0]["id"])
            return original(graph, prompt_id)
        self.client.submit = submit
        self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.step()
        self.assertEqual(self.runner.snapshot()["jobs"][0]["state"], "cancelled")
        self.assertEqual(self.client.cancelled, ["p0"])

    def test_missing_right_after_submit_is_waited_out(self):
        self.runner.enqueue(self.board["id"], ["s1"], "draft")
        self.runner.step()
        self.client.states["p0"] = {"state": "missing"}
        self.runner.step()
        self.assertEqual(self.runner.snapshot()["jobs"][0]["state"], "queued")
        self.runner.jobs[0]["started_at"] -= 600
        self.runner.step()
        self.assertEqual(self.runner.snapshot()["jobs"][0]["state"], "unconfirmed")


class BackendIntegrationTests(unittest.TestCase):
    def setUp(self):
        tmp = TempDir()
        self.addCleanup(tmp.cleanup)
        self.store = store_mod.Store(tmp.name)
        self.graph = copy.deepcopy(TEMPLATE)
        self.graph.update({
            "8": {"class_type": "LoraLoaderModelOnly", "_meta": {"title": "加速"},
                  "inputs": {"lora_name": "fast.safetensors", "strength_model": 0.8}},
            "19": {"class_type": "ModelPreviewOverrideKJ", "inputs": {"preview_frames": 999}},
            "20": {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": "style", "strength_model": 1}}})
        self.graph["sample"]["inputs"]["model"] = ["19", 0]
        self.info = self.store.save_template("t", self.graph)
        self.board = self.store.create_board(board())
        self.bid = self.board["id"]
        self.clips = {}
        self.client = FakeClient()
        self.runner = runner_mod.Runner(self.store, self.client, lambda project: self.clips)

    def test_optional_slots_defaults_overrides_and_snapshot(self):
        self.assertEqual((self.info["slots"]["turbo"], self.info["slots"]["preview"]), ("8", "19"))
        self.assertEqual(self.info["turbo"]["strength"], 0.8)
        self.runner.enqueue(self.bid, ["s1"], "draft")
        self.runner.step()
        self.client.finish("p0", "clip1")
        self.runner.step()
        self.clips["clip1"] = {"stage_revision": "r", "clip_stage": "draft"}
        override = {"lora": "other.safetensors", "strength": 0}
        current = self.store.load_board(self.bid)
        self.store.save_board(self.bid, dict(current, turbo=override), current["edit_revision"])
        self.runner.batch(self.bid, ["s1"], "full")
        self.runner.step()
        graph = self.client.submitted[-1]
        self.assertEqual(graph["8"]["inputs"], {"lora_name": "other.safetensors", "strength_model": 0})
        self.assertEqual(graph["19"], self.graph["19"])
        self.assertEqual(graph["20"], self.graph["20"])
        self.client.finish("p1", "clip1")
        self.runner.step()
        self.runner.clear_finished()
        card = self.store.card_settings(self.bid)["clip1"]
        self.assertEqual(card["first"]["turbo"], self.info["turbo"])
        self.assertEqual(card["second"]["turbo"], override)

    def test_ambiguous_missing_and_invalid_turbo(self):
        self.graph["20"]["inputs"]["lora_name"] = "TURBO-v2"
        with self.assertRaisesRegex(compose_mod.ComposeError, "多个"):
            compose_mod.find_slots(self.graph)
        with self.assertRaisesRegex(compose_mod.ComposeError, "有限"):
            store_mod.normalize_board({"turbo": {"lora": "x", "strength": float("nan")}})
        with self.assertRaisesRegex(compose_mod.ComposeError, "没有加速"):
            compose_mod.compose(TEMPLATE, dict(self.board, turbo=self.info["turbo"]), "s1", "draft", {}, {})

    def test_order_preview_retry_and_failed_dependency_survives_clear(self):
        preview = self.runner.batch(self.bid, ["s2", "s1"], "draft", preview=True)
        self.assertFalse(self.runner.jobs)
        self.assertEqual([s["shot"] for s in preview["plan"]], ["s1", "s2"])
        jobs = self.runner.batch(self.bid, None, "draft")["jobs"]
        self.assertEqual(self.runner.batch(self.bid, None, "draft")["jobs"], [])
        self.runner.cancel(jobs[0]["id"])
        self.assertEqual(self.runner.clear_finished(), 0)
        self.runner.step()
        self.assertEqual(jobs[1]["state"], "blocked")
        self.assertEqual(self.client.submitted, [])
        self.assertEqual(self.runner.clear_finished(), 2)
        self.assertEqual(len(self.runner.batch(self.bid, None, "draft")["jobs"]), 2)

    def test_invalid_request_is_atomic_and_active_board_cannot_disappear(self):
        with self.assertRaises(store_mod.StoreError):
            self.runner.enqueue(self.bid, ["s1", "missing"], "draft")
        self.assertFalse(self.runner.jobs)
        self.runner.enqueue(self.bid, ["s1"], "full")
        with self.assertRaisesRegex(store_mod.StoreError, "未结束"):
            self.runner.delete_board(self.bid, self.board["title"])
        self.runner.step()
        info = self.runner.connection()
        self.assertEqual(info["active"]["shot"], "s1")
        self.assertEqual(info["client_id"], self.client.client_id)

    def test_late_refine_updates_history_without_reselecting_cleared_card(self):
        self.store.add_take(self.bid, "s1", "draft")
        self.clips["draft"] = {"clip_stage": "draft", "stage_revision": "r"}
        self.runner.enqueue(self.bid, ["s1"], "refine", clip_id="draft")
        self.runner.step()
        b = self.store.load_board(self.bid)
        b["shots"][0]["take"] = None
        self.store.save_board(self.bid, b, b["edit_revision"])
        self.client.finish("p0", "draft")
        self.runner.step()
        b = self.store.load_board(self.bid)
        self.assertEqual(b["cards"]["draft"]["stage"], "final")
        self.assertIsNone(b["shots"][0]["take"])

    def test_returning_to_original_selection_does_not_authorize_pending_rerun(self):
        for cid in ("a", "b"):
            self.store.add_take(self.bid, "s1", cid)
        self.runner.enqueue(self.bid, ["s1"], "full")
        self.runner.step()
        for cid in ("b", "a"):
            rev = self.store.load_board(self.bid)["edit_revision"]
            self.runner.select_line(self.bid, cid, "select", rev)
        self.client.finish("p0", "late")
        self.runner.step()
        b = self.store.load_board(self.bid)
        self.assertIn("late", b["cards"])
        self.assertEqual(b["shots"][0]["take"], "a")

    def test_empty_shot_ignores_late_job_after_select_then_clear(self):
        self.runner.enqueue(self.bid, ["s1"], "full")
        self.runner.step()
        self.store.add_take(self.bid, "s1", "other")
        b = self.store.load_board(self.bid)
        b["shots"][0]["take"] = None
        self.store.save_board(self.bid, b, b["edit_revision"])
        self.client.finish("p0", "late")
        self.runner.step()
        b = self.store.load_board(self.bid)
        self.assertIn("late", b["cards"])
        self.assertIsNone(b["shots"][0]["take"])

    def test_text_autosave_preserves_pending_line_stamp(self):
        for cid in ("a", "b"):
            self.store.add_take(self.bid, "s1", cid)
        self.runner.select_line(self.bid, "b", "select", self.store.load_board(self.bid)["edit_revision"])
        self.runner.enqueue(self.bid, ["s1"], "full")
        self.runner.step()
        b = self.store.load_board(self.bid)
        b["shots"][0].pop("line_revision")
        b["shots"][0]["prompt"] = "updated"
        self.store.save_board(self.bid, b, b["edit_revision"])
        self.client.finish("p0", "new")
        self.runner.step()
        self.assertEqual(self.store.load_board(self.bid)["shots"][0]["take"], "new")

    def test_batch_skips_missing_parent_and_pins_selected_draft(self):
        plan = self.runner.batch(self.bid, ["s2"], "full")
        self.assertFalse(plan["jobs"])
        self.assertEqual(plan["skipped"][0]["shot"], "s2")
        for cid in ("c1", "c2"):
            self.store.add_take(self.bid, "s1", cid)
            self.clips[cid] = {"clip_stage": "draft", "stage_revision": "r"}
        job = self.runner.batch(self.bid, ["s1"], "full")["jobs"][0]
        self.assertEqual(job["refine_take"], "c1")
        self.runner.select_line(self.bid, "c2", "select", self.store.load_board(self.bid)["edit_revision"])
        self.runner.step()
        self.assertEqual(self.client.submitted[0]["6108"]["inputs"]["refine_clip"], "c1")

    def test_batch_preview_and_card_record_mark_skipped_draft_video(self):
        board = self.store.load_board(self.bid)
        board["defaults"]["skip_draft_decode"] = True
        board["shots"][1]["skip_draft_decode"] = False
        self.store.save_board(self.bid, board, board["edit_revision"])
        plan = self.runner.batch(self.bid, ["s1", "s2"], "full", preview=True)["plan"]
        self.assertEqual(plan, [{"shot": "s1", "action": "full", "skip_draft_decode": True},
                                {"shot": "s2", "action": "full"}])
        self.store.add_take(self.bid, "s1", "skip", {"action": "full", "passes": "双采", "skip_draft_decode": True})
        self.assertIs(self.store.load_board(self.bid)["cards"]["skip"]["draft_video_skipped"], True)

    def test_batch_chain_uses_the_parent_job_result_after_cover_changes(self):
        current = self.store.load_board(self.bid)
        current["shots"][1].pop("refs")
        self.store.save_board(self.bid, current, current["edit_revision"])
        jobs = self.runner.batch(self.bid, None, "full")["jobs"]
        self.assertEqual(jobs[1]["source_job"], jobs[0]["id"])
        self.runner.step()
        self.client.finish("p0", "new1")
        self.runner.step()
        self.clips["new1"] = {"clip_stage": "dual"}
        self.store.add_take(self.bid, "s1", "other")
        self.runner.select_line(self.bid, "other", "select", self.store.load_board(self.bid)["edit_revision"])
        self.clips["other"] = {"clip_stage": "dual"}
        self.runner.step()
        self.runner.step()
        self.assertEqual(self.client.submitted[-1]["6108"]["inputs"]["clip_selection"], "new1")

    def test_retrying_a_blocked_child_follows_the_successful_parent_retry(self):
        current = self.store.load_board(self.bid)
        current["shots"][1].pop("refs")
        self.store.save_board(self.bid, current, current["edit_revision"])
        parent, child = self.runner.batch(self.bid, None, "full")["jobs"]
        self.runner._finish(parent, "failed", "x")
        self.runner._finish(child, "blocked", "x")
        retry_parent = self.runner.retry(parent["id"])[0]
        retry_child = self.runner.retry(child["id"])[0]
        self.assertEqual((retry_child["source_job"], retry_child["depends_on"]),
                         (retry_parent["id"], [retry_parent["id"]]))


class DirectorV2Tests(unittest.TestCase):
    def setUp(self):
        temp = TempDir()
        self.addCleanup(temp.cleanup)
        self.store = store_mod.Store(temp.name)
        self.store.save_template("t", TEMPLATE)
        self.bid = self.store.create_board(board())["id"]
        self.client = FakeClient()
        self.clips = {}
        self.runner = runner_mod.Runner(self.store, self.client, lambda _: self.clips)

    def card(self, sid, cid, parent=None):
        self.store.add_take(self.bid, sid, cid, {"action": "draft", "passes": "双采", "after": parent})
        self.clips[cid] = {"clip_stage": "draft", "stage_recipe": {"inputs": {"27": {"text": "original"},
                               "21": {"seconds": 2}, "5994": {"references": json.dumps(REFS)}}}}

    def _old_chains(self):
        shots = [dict(id=f"s{i}", prompt="p", after=f"s{i-1}" if i in (2, 3, 5) else None)
                 for i in range(1, 6)]
        self.bid = self.store.create_board(board(shots=shots))["id"]
        for i, shot in enumerate(shots, 1):
            self.card(shot["id"], f"c{i}", f"c{i-1}" if shot["after"] else None)

    def _takes(self):
        return [s["take"] for s in self.store.load_board(self.bid)["shots"]]

    def test_redo_full_chains_and_restore(self):
        self._old_chains()
        self.assertFalse(self.runner.batch(self.bid, None, "draft")["jobs"])
        jobs = self.runner.batch(self.bid, None, "full", True)["jobs"]
        self.assertEqual([j.get("replace_take") for j in jobs], ["c1", None, None, "c4", None])
        RunnerTests._finish_batch(self, jobs)
        self.assertEqual(self._takes(), [f"new{i}" for i in range(1, 6)])
        saved = self.store.load_board(self.bid)
        self.assertTrue(set(f"c{i}" for i in range(1, 6)) <= saved["cards"].keys())
        self.runner.select_line(self.bid, "c3", "restore", saved["edit_revision"])
        self.assertEqual(self._takes(), ["c1", "c2", "c3", "new4", "new5"])
        self.assertEqual(len(self.client.submitted), 5)

    def test_redo_local_restart(self):
        self._old_chains()
        self.runner.batch(self.bid, ["s2"], "draft", True)
        self.runner = runner_mod.Runner(self.store, self.client, lambda _: self.clips)
        self.assertEqual(self.runner.jobs[0]["replace_take"], "c2")
        RunnerTests._finish_batch(self, self.runner.jobs)
        self.assertEqual(self._takes(), ["c1", "new1", None, "c4", "c5"])
        self.assertIn("c3", self.store.load_board(self.bid)["cards"])

    def test_redo_failed_retry(self):
        self._old_chains()
        a, b = self.runner.batch(self.bid, ["s1", "s2"], "draft", True)["jobs"]
        self.runner.step()
        self.client.states["p0"] = {"state": "error", "error": "OOM"}
        self.runner.step()
        self.runner.step()
        self.assertEqual([a["state"], b["state"]], ["failed", "blocked"])
        self.assertEqual(self._takes()[:3], ["c1", "c2", "c3"])
        jobs = self.runner.retry(a["id"]) + self.runner.retry(b["id"])
        RunnerTests._finish_batch(self, jobs)
        self.assertEqual(self._takes()[:3], ["new2", "new3", None])

    def test_batch_cancel_scope_and_race(self):
        self._old_chains()
        a, b, c = self.runner.batch(self.bid, ["s1", "s2", "s3"], "draft", True)["jobs"]
        other = self.store.create_board(board())["id"]
        d, = self.runner.enqueue(other, ["s1"], "draft")
        ids = [j["id"] for j in (a, b, d)]
        self.runner.step()
        self.assertEqual(self.runner.cancel_batch(self.bid, ids, False), {"cancelled": 1, "skipped": 2})
        self.assertEqual([j["state"] for j in (a,b,c,d)], ["queued", "cancelled", "waiting", "waiting"])
        self.assertFalse(self.client.cancelled)
        self.assertEqual(self.runner.cancel_batch("*", ids, True)["cancelled"], 2)
        self.assertEqual(self.client.cancelled, ["p0"])
        self.assertEqual(self.runner.cancel_batch("*", ids, True)["cancelled"], 0)
        self.assertEqual(c["state"], "waiting")
        self.assertEqual(self._takes(), [f"c{i}" for i in range(1, 6)])
        self.assertEqual(self.runner.retry(a["id"])[0]["state"], "waiting")

    def test_batch_cancel_protected(self):
        self._old_chains()
        jobs = self.runner.batch(self.bid, None, "draft", True)["jobs"]
        ids = [j["id"] for j in jobs]
        for j, state in zip(jobs, ("unconfirmed", "done", "failed", "running", "submitting")):
            j.update(state=state, prompt_id=j["id"])
        for scope, active in [(None, True), ("", True), ("*", "false")]:
            with self.assertRaises(store_mod.StoreError):
                self.runner.cancel_batch(scope, ids, active)
        self.assertEqual(self.runner.cancel_batch("*", ids, True)["cancelled"], 2)
        self.assertEqual(self.client.cancelled, [ids[3]])
        self.assertEqual([j["state"] for j in jobs[:3]], ["unconfirmed", "done", "failed"])
        self.assertEqual([j["state"] for j in self.store.load_jobs()][-2:], ["cancelled"] * 2)

    def test_redo_cancel_pending(self):
        self._old_chains()
        jobs = self.runner.batch(self.bid, ["s1", "s2"], "draft", True)["jobs"]
        self.assertFalse(self.runner.batch(self.bid, ["s1", "s2"], "draft", True)["jobs"])
        self.runner.cancel(jobs[0]["id"])
        self.runner.step()
        self.assertEqual(self._takes(), [f"c{i}" for i in range(1, 6)])
        self.assertFalse(self.client.submitted)

    def test_redo_manual_wins(self):
        self._old_chains()
        self.card("s1", "other")
        jobs = self.runner.batch(self.bid, ["s1"], "draft", True)["jobs"]
        self.runner.step()
        rev = self.store.load_board(self.bid)["edit_revision"]
        self.runner.select_line(self.bid, "other", "select", rev)
        RunnerTests._finish_batch(self, jobs)
        self.assertEqual(self._takes()[0], "other")
        self.assertIn("new1", self.store.load_board(self.bid)["cards"])

    def test_single_rerun_replaces_current_and_clears_only_dependent_shots(self):
        shots = [{"id": f"s{i}", "prompt": "test", "after": f"s{i-1}" if 1 < i < 7 else None}
                 for i in range(1, 8)]
        self.bid = self.store.create_board(board(shots=shots))["id"]
        for i in range(1, 8):
            self.card(f"s{i}", f"c{i}", f"c{i-1}" if 1 < i < 7 else None)
        stale = self.store.load_board(self.bid)
        stale["base_takes"] = {s["id"]: s["take"] for s in stale["shots"]}
        job, = self.runner.enqueue(self.bid, ["s2"], "full")
        self.assertEqual(job["replace_take"], "c2")
        self.runner.step()
        self.assertEqual(self.store.load_board(self.bid)["shots"][2]["take"], "c3")
        self.client.finish("p0", "new2")
        self.runner.step()
        self.assertEqual(self.runner.jobs[0]["state"], "done")
        self.assertEqual(len(self.runner.jobs), 1)
        expected = ["c1", "new2", None, None, None, None, "c7"]
        current = self.store.load_board(self.bid)
        self.assertEqual([s["take"] for s in current["shots"]], expected)
        self.assertIn("c6", current["cards"])
        stale["shots"][0]["note"] = "editing during generation"
        saved = self.store.save_board(self.bid, stale, stale["edit_revision"])
        self.assertEqual([s["take"] for s in saved["shots"]], expected)
        self.assertEqual(saved["shots"][0]["note"], "editing during generation")

    def test_branch_replay_restore_and_atomic_recovery(self):
        self.card("s1", "a")
        self.card("s1", "b")
        self.card("s2", "original", "a")
        rev = self.store.load_board(self.bid)["edit_revision"]
        with patch.object(self.store, "save_jobs", side_effect=OSError("busy")), self.assertRaises(OSError):
            self.runner.select_line(self.bid, "b", "regenerate", rev)
        committed = self.store.load_board(self.bid)
        self.assertEqual(committed["edit_revision"], rev + 1)
        self.assertEqual([s["take"] for s in committed["shots"]], ["b", None])
        runner = runner_mod.Runner(self.store, self.client, lambda _: self.clips)
        self.assertEqual(len(runner.jobs), 1)
        self.assertNotIn("pending_jobs", self.store.load_board(self.bid))
        with self.assertRaises(store_mod.Conflict):
            runner.select_line(self.bid, "original", "restore", rev)
        restored = runner.select_line(self.bid, "original", "restore", rev + 1)["board"]
        self.assertEqual([s["take"] for s in restored["shots"]], ["a", "original"])
        runner.step()
        graph = self.client.submitted[0]
        self.assertEqual(graph["27"]["inputs"]["text"], "original")
        self.assertEqual(graph["21"]["inputs"]["seconds"], 2)
        self.assertEqual(graph["6108"]["inputs"]["clip_selection"], "b")
        self.assertEqual(json.loads(graph["5994"]["inputs"]["references"])["images"][0]["filename"], "a.png")
        self.client.finish("p0", "alternate")
        runner.step()
        self.assertEqual(self.store.load_board(self.bid)["shots"][1]["take"], "original")

    def test_migration_cold_shelf_and_refresh(self):
        folder = self.store._board_dir(self.bid)
        legacy = self.store.load_board(self.bid)
        for key in ("cards", "acts", "scenes"):
            legacy.pop(key)
        legacy.update(version=1)
        legacy["shots"][0].update(scene="客厅", take=None)
        store_mod.write_json(os.path.join(folder, "board.json"), legacy)
        store_mod.write_json(os.path.join(folder, "takes.json"), {"s1": ["a", "b"]})
        store_mod.write_json(os.path.join(folder, "card_settings.json"), {"b": {"second": {"template": "t"}}})
        self.store.legacy_clips = lambda _: {"b": {"clip_stage": "dual", "seed": 11}}
        b = self.store.load_board(self.bid)
        self.assertEqual((b["version"], b["revision"], b["scenes"][0]["title"]), (2, 1, "客厅"))
        self.assertEqual((b["shots"][0]["take"], b["cards"]["b"]["seed"]), ("b", 11))
        self.assertEqual(store_mod.board_takes(b), {"s1": ["a", "b"]})
        cold = store_mod.Store(self.store.root)
        with patch.object(cold, "load_board", side_effect=AssertionError("full board read")):
            self.assertEqual(cold.list_boards()[0]["finals"], 1)
            self.assertEqual(cold.list_boards()[0]["shots"], 2)

    def test_preset_sanitizing_rename_and_composition(self):
        graph = copy.deepcopy(TEMPLATE)
        for phase, title in (("first", "一采lora"), ("second", "二采lora")):
            graph[phase] = {"class_type": "Power Lora Loader (rgthree)", "_meta": {"title": title},
                            "inputs": {"model": ["10", 0], "lora_1": {"on": True, "lora": "old"}}}
        graph["sigma"] = {"class_type": "AmiaomiaoH3_TwoPassSigmas",
                          "inputs": {"first_steps": 7, "second_steps": 4, "scheduler": "simple"}}
        result = self.store.save_template("v1.2", graph)
        self.assertEqual(result["steps"], {"first": 7, "second": 4})
        self.assertEqual(len(result["required"]), 4)
        self.store.rename_template("v1.2", "v1.2 · Sage")
        template = self.store.load_template("v1.2")
        clean = template["prompt"]
        self.assertEqual(template["name"], "v1.2 · Sage")
        self.assertFalse(clean["27"]["inputs"]["text"])
        self.assertFalse(result["refs"]["images"])
        self.assertFalse(clean["6108"]["inputs"]["project_name"])
        self.assertNotIn("lora_1", clean["first"]["inputs"])
        with self.assertRaisesRegex(store_mod.StoreError, "画布"):
            self.store.save_template("canvas", {"nodes": []})
        with self.assertRaises(store_mod.Conflict):
            self.store.delete_template("t")
        row = {"lora": "effect", "strength": 0.7}
        b = board(loras={"first": [row]})
        b["shots"][0].update(references=REFS, loras={"first": [row]}, steps={"second": 2})
        plan = compose_mod.compose(clean, b, "s1", "draft", {}, {})
        loader = plan["graph"]["first"]["inputs"]
        self.assertEqual(loader["lora_1"], loader["lora_2"])
        self.assertEqual(plan["graph"]["sigma"]["inputs"], {"first_steps": 7, "second_steps": 2, "scheduler": "simple"})
        self.assertEqual(plan["summary"]["loras"]["first"], {"global": [row], "segment": [row]})

    def test_queue_poll_does_not_transfer_graph(self):
        c = client_mod.ComfyClient("", queue_snapshot=lambda: ([(1, "p", {})], []))
        with patch.object(c, "_request", side_effect=AssertionError("HTTP while sampling")):
            self.assertEqual(c.status("p"), {"state": "running"})

    def test_autosave_survives_finished_generations_and_restores_undo_covers(self):
        self.card("s1", "a")
        self.card("s1", "b")
        page = self.store.load_board(self.bid)
        seen = page["edit_revision"]
        # A generation finishing in the background moves revision but not edit_revision.
        self.card("s1", "c")
        page["shots"][1]["prompt"] = "edited"
        saved = self.store.save_board(self.bid, page, seen)
        self.assertEqual(saved["shots"][1]["prompt"], "edited")
        self.assertEqual(len(saved["cards"]), 3)
        with self.assertRaises(store_mod.Conflict):
            self.store.save_board(self.bid, page, seen)
        # Undo after a line change: an earlier cover of the same segment comes back.
        moved = self.runner.select_line(self.bid, "b", "select", saved["edit_revision"])["board"]
        self.assertEqual(moved["shots"][0]["take"], "b")
        moved["shots"][0]["take"] = "a"
        undone = self.store.save_board(self.bid, moved, moved["edit_revision"])
        self.assertEqual(undone["shots"][0]["take"], "a")
        # A cover that belongs to another segment is ignored.
        undone["shots"][1]["take"] = "a"
        kept = self.store.save_board(self.bid, undone, undone["edit_revision"])
        self.assertIsNone(kept["shots"][1]["take"])

    def test_switched_off_lora_is_kept_and_skipped(self):
        off = {"lora": "effect", "strength": 0.5, "on": False}
        b = store_mod.normalize_board({"shots": [{"id": "s1", "loras": {"first": [off]}}]})
        self.assertEqual(b["shots"][0]["loras"]["first"], [off])
        graph = copy.deepcopy(TEMPLATE)
        graph["first"] = {"class_type": "Power Lora Loader (rgthree)", "_meta": {"title": "一采lora"}, "inputs": {}}
        b = board()
        b["shots"][0]["loras"] = {"first": [off], "second": []}
        inputs = compose_mod.compose(graph, b, "s1", "draft", {}, {})["graph"]["first"]["inputs"]
        self.assertIs(inputs["lora_1"]["on"], False)

    def test_overview_and_restore_stop_at_selected_card_and_preserve_independent_shot(self):
        shots = [{"id": sid, "take": take, "after": after} for sid, take, after in (
            ("s1", "open", None), ("s2", "a", "s1"), ("s3", "third", "s2"),
            ("s4", "fourth", "s3"), ("s5", "solo", None),
        )]
        cards = {cid: {"shot": sid, "parent": parent} for cid, sid, parent in (
            ("open", "s1", None), ("a", "s2", "open"), ("b", "s2", "open"),
            ("third", "s3", "a"), ("fourth", "s4", "third"), ("solo", "s5", None),
        )}
        board = {"shots": shots, "cards": cards}
        store_mod.change_line(board, "b", "overview")
        self.assertEqual([s["take"] for s in shots], ["open", "b", None, None, "solo"])
        self.assertIn("fourth", cards)
        store_mod.change_line(board, "a", "overview")
        self.assertEqual([s["take"] for s in shots], ["open", "a", None, None, "solo"])
        from h3tb.director.server import export_board
        clips = {key: {"clip_stage": "dual"} for key in cards}
        self.assertEqual(export_board(board, clips, {"preview": True}, None)["clips"], ["open", "a", "solo"])
        store_mod.change_line(board, "fourth", "restore")
        self.assertEqual([s["take"] for s in shots], ["open", "a", "third", "fourth", "solo"])
        store_mod.change_line(board, "b", "overview")
        cards["other"] = {"shot": "s3", "parent": "a"}
        store_mod.change_line(board, "a", "overview")
        self.assertEqual([s["take"] for s in shots], ["open", "a", None, None, "solo"])

    def test_cast_layout_is_clamped_and_display_only(self):
        b = store_mod.normalize_board({"shots": [{"id": "s1", "cast_layout": {
            "a.png": [12.4, -5], "b.png": [9999, 30], "bad": [1, True], "c": "x"}}]})
        self.assertEqual(b["shots"][0]["cast_layout"], {"a.png": [12, 0], "b.png": [4000, 30]})
        b = store_mod.normalize_board({"shots": [{"id": "s1", "cast_layout": {"bad": [1]}}]})
        self.assertNotIn("cast_layout", b["shots"][0])

    def test_remove_card_detaches_children_and_cover(self):
        self.card("s1", "a")
        self.card("s2", "child", "a")
        b = self.store.load_board(self.bid)
        self.assertEqual(b["shots"][1]["take"], "child")
        b = self.store.remove_card(self.bid, "a", b["edit_revision"])
        self.assertNotIn("a", b["cards"])
        self.assertIsNone(b["cards"]["child"]["parent"])
        self.assertEqual([s["take"] for s in b["shots"]], [None, None])
        with self.assertRaises(store_mod.StoreError):
            self.store.remove_card(self.bid, "a", b["edit_revision"])

    def test_screening_versions_do_not_change_line(self):
        from h3tb.director.server import export_board, export_selection
        b = {"project":"P", "shots":[], "cards":{}}
        for i in range(1,6):
            sid = str(i)
            b["shots"].append(dict(id=sid, title=sid, take=sid+"a" if i<4 else None))
            for suffix in "ab":
                b["cards"][sid+suffix] = dict(shot=sid, parent=str(i-1)+suffix if i>1 else None)
        original = copy.deepcopy(b)
        ids = ["1a","2b","3b","4a","5a"]
        items = [dict(shot=g["id"], original=g["take"], clip=c) for g,c in zip(b["shots"],ids)]
        selected = export_selection(b, {"selection":items})
        clips = {cid:dict(clip_stage="dual") for cid in ids}
        out = export_board(selected, clips, {}, lambda project, picked: list(picked))
        self.assertEqual(out["file"], ids)
        self.assertEqual(b, original)
        self.assertIs(export_selection(b, {}), b)
        for bad in (items[:-1], items[::-1], None, [None]+items[1:]):
            with self.assertRaises(store_mod.Conflict):
                export_selection(b, {"selection":bad})
        for patch in (dict(clip="2a"),dict(clip=None),dict(clip="gone"),dict(original="1b"),dict(clip=[])):
            with self.assertRaises(store_mod.Conflict):
                export_selection(b, {"selection":[dict(items[0],**patch)]+items[1:]})

    def test_export_only_selected_finals_in_board_order(self):
        from h3tb.director.server import export_board
        b = self.store.load_board(self.bid)
        for s, cid in zip(b["shots"], ("accepted", "draft")):
            s["take"] = cid
        clips = {"alternate": {"clip_stage": "dual"}, "draft": {"clip_stage": "draft"},
                 "accepted": {"clip_stage": "dual"}}
        def build(project, selected):
            self.assertEqual((project, selected), ("P", ["accepted"]))
            return "finished"
        with patch("h3tb.director.server._export_clips", side_effect=AssertionError):
            self.assertEqual(export_board(b, clips, {}, build)["drafts"][0]["clip_id"], "draft")
            self.assertIsNone(export_board(b, clips, {"preview": True}, build)["file"])
        self.assertEqual(export_board(b, clips, {"skip_drafts": True}, build)["file"], "finished")
        del clips["accepted"]
        with self.assertRaisesRegex(store_mod.StoreError, "缺少"):
            export_board(b, clips, {}, build)

    def test_record_reads_historical_names_ranges_and_independent_numbers(self):
        from h3tb.director.records import card_record
        doc = dict(REFS, audios=[{"filename": "voice.wav", "id": "a", "name": "旧名", "purpose": "voice",
                                   "start": 2.5, "duration": 3}],
                   videos=[{"project": "P", "source": "uploads", "segment_id": 1, "use_audio": True,
                            "director_file": {"filename": "vid001.mp4", "subfolder": "pool", "type": "output"}}])
        meta = {"stage_recipe": {"inputs": {"27": {"text": "old"}, "5994": {"references": json.dumps(doc)}}}}
        meta.update(seeds={"一采": 0, "二采": 2**63 + 1}, parent_clip_id="clip_old")
        package = types.ModuleType("h3tb.long_video.core")
        package.__path__ = [os.path.join(ROOT, "long_video", "core")]
        with patch.dict(sys.modules, {package.__name__: package}):
            record = card_record(meta, {"seed": 1, "settings": {"first": {"recipe_nodes": {"prompt": "27", "refs": "5994"}}}}, roots={})
        self.assertEqual(record["source_clip"], "clip_old")
        self.assertEqual(record["stage_seeds"], {"一采": "0", "二采": "9223372036854775809"})
        self.assertEqual([i["name"] for i in record["skipped"]["images"]], ["B"])
        self.assertFalse(record["references"]["images"][0]["available"])
        self.assertEqual(record["references"]["images"][0]["unavailable_reason"], "文件或目录不可用")
        self.assertEqual(len(record["references"]["images"]), 1)
        self.assertEqual(record["prompt"], "old")
        audio = record["references"]["audios"][0]
        self.assertEqual((audio["number"], audio["start"], audio["duration"], audio["name"]), (1, 2.5, 3, "旧名"))
        video = record["references"]["videos"][0]
        self.assertEqual((video["number"], video["file"]["filename"], video["use_audio"]), (1, "vid001.mp4", True))


if __name__ == "__main__":
    unittest.main()
