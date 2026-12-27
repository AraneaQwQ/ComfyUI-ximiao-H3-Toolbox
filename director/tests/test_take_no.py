"""Independent tests for persistent per-shot take_no numbering and sync.js mapping."""
import importlib
import json
import os
import shutil
import subprocess
import sys
import types
import unittest
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if "h3tb" not in sys.modules:
    pkg = types.ModuleType("h3tb")
    pkg.__path__ = [ROOT]
    sys.modules["h3tb"] = pkg
store_mod = importlib.import_module("h3tb.director.store")


class TempDir:
    def __init__(self):
        base = os.environ.get("H3_DIRECTOR_TEST_TMP") or os.path.join(ROOT, ".tmp_tests")
        self.name = os.path.join(base, uuid.uuid4().hex[:10])
        os.makedirs(self.name)

    def __enter__(self):
        return self.name

    def __exit__(self, *exc):
        shutil.rmtree(self.name, ignore_errors=True)


def make_board(**extra):
    data = {
        "title": "编号测试", "project": "P", "template": "t",
        "defaults": {"seconds": 1, "megapixels": 0.1},
        "shots": [
            {"id": "s1", "title": "第一段", "prompt": "p1"},
            {"id": "s2", "title": "第二段", "prompt": "p2", "after": "s1"},
        ],
    }
    data.update(extra)
    return store_mod.normalize_board(data)


class TakeNumberTests(unittest.TestCase):
    def test_monotonic_per_shot_and_refine_keeps_number(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            bid = st.create_board(make_board())["id"]
            st.add_take(bid, "s1", "c1")
            st.add_take(bid, "s2", "d1")
            st.add_take(bid, "s1", "c2")
            # Refine existing card in place keeps its take_no.
            st.add_take(bid, "s1", "c1", {"action": "refine", "passes": "双采", "seed": 42})
            b = st.load_board(bid)
            self.assertEqual(b["cards"]["c1"]["take_no"], 1)
            self.assertEqual(b["cards"]["c2"]["take_no"], 2)
            self.assertEqual(b["cards"]["d1"]["take_no"], 1)
            self.assertEqual(b["take_counters"], {"s1": 2, "s2": 1})

    def test_delete_never_renumbers_or_reuses_even_after_clearing_shot(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            bid = st.create_board(make_board())["id"]
            for cid in ("c1", "c2", "c3"):
                st.add_take(bid, "s1", cid)
            rev = st.load_board(bid)["edit_revision"]
            # Delete middle card: c3 stays 3.
            b = st.remove_card(bid, "c2", rev)
            self.assertEqual({k: v["take_no"] for k, v in b["cards"].items()}, {"c1": 1, "c3": 3})
            # Delete remaining cards in s1: counter remains 3.
            b = st.remove_card(bid, "c3", b["edit_revision"])
            b = st.remove_card(bid, "c1", b["edit_revision"])
            self.assertEqual(b["cards"], {})
            self.assertEqual(b["take_counters"]["s1"], 3)
            # Next card in s1 starts at 4.
            st.add_take(bid, "s1", "c4")
            b = st.load_board(bid)
            self.assertEqual(b["cards"]["c4"]["take_no"], 4)
            self.assertEqual(b["take_counters"]["s1"], 4)

    def test_legacy_board_sorted_by_created_at_without_touching_disk(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            b = st.create_board(make_board())
            bid = b["id"]
            path = os.path.join(st._board_dir(bid), "board.json")
            b.pop("take_counters", None)
            b["cards"] = {
                "late": {"shot": "s1", "parent": None, "created_at": 300.0},
                "early": {"shot": "s1", "parent": None, "created_at": 100.0},
                "mid": {"shot": "s1", "parent": None, "created_at": 200.0},
                "imp1": {"shot": "s2", "parent": None, "imported": True},
                "imp2": {"shot": "s2", "parent": None, "imported": True},
                "gen3": {"shot": "s2", "parent": None, "created_at": 50.0},
            }
            store_mod.write_json(path, b)
            with open(path, "rb") as fh:
                raw_before = fh.read()

            loaded = st.load_board(bid)
            self.assertEqual(loaded["cards"]["early"]["take_no"], 1)
            self.assertEqual(loaded["cards"]["mid"]["take_no"], 2)
            self.assertEqual(loaded["cards"]["late"]["take_no"], 3)
            self.assertEqual(loaded["cards"]["imp1"]["take_no"], 1)
            self.assertEqual(loaded["cards"]["imp2"]["take_no"], 2)
            self.assertEqual(loaded["cards"]["gen3"]["take_no"], 3)
            # Disk file is untouched by load_board.
            with open(path, "rb") as fh:
                self.assertEqual(fh.read(), raw_before)

            # Deleting early card keeps mid=2, late=3, next=4.
            after_del = st.remove_card(bid, "early", loaded["edit_revision"])
            self.assertEqual(after_del["cards"]["mid"]["take_no"], 2)
            self.assertEqual(after_del["cards"]["late"]["take_no"], 3)
            st.add_take(bid, "s1", "newest")
            self.assertEqual(st.load_board(bid)["cards"]["newest"]["take_no"], 4)

    def test_save_board_preserves_server_counters_against_client_overwrite(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            bid = st.create_board(make_board())["id"]
            st.add_take(bid, "s1", "c1")
            st.add_take(bid, "s1", "c2")
            b = st.remove_card(bid, "c2", st.load_board(bid)["edit_revision"])
            # Client omits or tries to reset take_counters on save_board.
            payload = make_board(title="改名后", take_counters={"s1": 0, "s2": 999})
            saved = st.save_board(bid, payload, b["edit_revision"])
            self.assertEqual(saved["take_counters"], {"s1": 2})
            self.assertEqual(saved["cards"]["c1"]["take_no"], 1)
            st.add_take(bid, "s1", "c3")
            self.assertEqual(st.load_board(bid)["cards"]["c3"]["take_no"], 3)

    def test_corrupt_counters_and_duplicate_take_no_sanitized(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            b = st.create_board(make_board())
            bid = b["id"]
            path = os.path.join(st._board_dir(bid), "board.json")
            b["take_counters"] = {"s1": True, "s2": -5, "bad": "x"}
            b["cards"] = {
                "a": {"shot": "s1", "parent": None, "take_no": 2, "created_at": 10},
                "b": {"shot": "s1", "parent": None, "take_no": 2, "created_at": 20},
                "c": {"shot": "s1", "parent": None, "take_no": True, "created_at": "bad"},
            }
            store_mod.write_json(path, b)
            loaded = st.load_board(bid)
            nos = {k: v["take_no"] for k, v in loaded["cards"].items()}
            self.assertEqual(nos["a"], 2)
            self.assertEqual(sorted(nos.values()), [2, 3, 4])
            self.assertEqual(loaded["take_counters"]["s1"], 4)
            self.assertNotIn("s2", loaded["take_counters"])

    def test_v1_migration_assigns_take_no_in_order(self):
        with TempDir() as root:
            st = store_mod.Store(root)
            bid = "abcdef123456"
            folder = st._board_dir(bid)
            os.makedirs(folder)
            store_mod.write_json(os.path.join(folder, "board.json"), {
                "id": bid, "version": 1, "title": "旧版", "project": "P", "template": "",
                "revision": 1, "updated_at": 1.0,
                "shots": [{"id": "s1", "title": "段1", "prompt": "p", "take": "c2"}],
            })
            store_mod.write_json(os.path.join(folder, "takes.json"), {"s1": ["c1", "c2"]})
            loaded = st.load_board(bid)
            self.assertEqual(loaded["cards"]["c1"]["take_no"], 1)
            self.assertEqual(loaded["cards"]["c2"]["take_no"], 2)
            self.assertEqual(loaded["take_counters"]["s1"], 2)

    def test_sync_js_maps_take_no_to_takeNo(self):
        sync_path = os.path.join(ROOT, "director", "app", "js", "sync.js")
        model_path = os.path.join(ROOT, "director", "app", "js", "model.js")
        script = r"""
const fs = require("fs"), vm = require("vm");
const ctx = {
  window: { DT: {
    api: { route: path => path, view: () => "", thumb: () => "" },
    editor: { PURPOSES: { image: [""], audio: [""], video: [""] } },
    data: { workflows: [], series: [] },
    history: {},
  } },
  location: { pathname: "/", search: "" },
  document: { addEventListener() {} },
  addEventListener() {},
  console,
};
ctx.DT = ctx.window.DT;
vm.runInNewContext(fs.readFileSync(process.argv[1], "utf8"), ctx);
vm.runInNewContext(fs.readFileSync(process.argv[2], "utf8"), ctx);
const board = {
  id: "b1", title: "T", project: "P", template: "", revision: 1, edit_revision: 1, updated_at: 1,
  acts: [{ id: "a1", title: "A" }], scenes: [{ id: "sc1", act: "a1", title: "S" }],
  shots: [{ id: "s1", scene: "sc1", title: "1", prompt: "" }],
  cards: {
    c1: { shot: "s1", take_no: 3, created_at: 10, settings: {} },
    c2: { shot: "s1", created_at: 20, settings: {} },
    c3: { shot: "s1", take_no: 0, created_at: 30, settings: {} },
  },
};
const series = ctx.window.DT.sync.seriesFrom(board, {});
const byId = Object.fromEntries(series.cards.map(c => [c.id, c.takeNo]));
if (byId.c1 !== 3 || byId.c2 !== null || byId.c3 !== null) {
  throw new Error("Unexpected takeNo mapping: " + JSON.stringify(byId));
}
if (ctx.window.DT.model.takeNo(series, series.cards.find(c => c.id === "c1")) !== 3) {
  throw new Error("model.takeNo did not preserve server takeNo=3");
}
"""
        proc = subprocess.run(["node", "-e", script, model_path, sync_path], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)


if __name__ == "__main__":
    unittest.main()
