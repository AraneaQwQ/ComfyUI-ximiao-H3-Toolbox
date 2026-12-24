// node director/app/tests/model.test.mjs
import strict from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// Values built inside the vm context have foreign prototypes; compare plain copies.
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const assert = { equal: (a, b) => strict.equal(a, b), deepEqual: (a, b) => strict.deepEqual(plain(a), plain(b)) };
const ctx = { window: {}, globalThis: {} };
ctx.globalThis = ctx.window;
vm.createContext(ctx);
for (const f of ["./demo.fixture.js", "../js/model.js"]) vm.runInContext(fs.readFileSync(new URL(f, import.meta.url), "utf8"), ctx);
const DT = ctx.window.DT, M = DT.model;
const fresh = () => JSON.parse(JSON.stringify(DT.data.series[0]));
let pass = 0;
const test = (name, fn) => { fn(); pass++; console.log("ok", name); };

test("an unnamed segment borrows the first summary sentence without changing its title", () => {
  const g = { title: "", prompt: "subject_definitions:\nA\nsummary:\n她推开门。然后停在原地。" };
  assert.equal(M.segmentTitle(g), "她推开门。");
  assert.equal(g.title, "");
  assert.equal(M.segmentTitle({ title: "  出门  ", prompt: "summary: She leaves." }), "出门");
  assert.equal(M.segmentTitle({ prompt: "summary:\ndetailed_description: other" }), "未命名段落");
  assert.equal(M.segmentTitle({ prompt: "summary: The door opens. She steps through." }), "The door opens.");
});

test("stack holds only siblings under the previous cover", () => {
  const s = fresh(), s3 = M.seg(s, "s3");
  assert.deepEqual(M.stack(s, s3).map((c) => c.id).sort(), ["c6", "c7", "c8"]);
  assert.deepEqual(M.offLine(s, s3).map((c) => c.id), ["c9"]);
});

test("downstream lists segments built on this cover", () => {
  const s = fresh();
  assert.deepEqual(M.downstream(s, M.seg(s, "s2")).map((g) => g.id), ["s3", "s4"]);
  assert.deepEqual(M.downstream(s, M.seg(s, "s5")).map((g) => g.id), []);
});

test("re-picking a cover detaches later segments, keeps their cards", () => {
  const s = fresh(), s2 = M.seg(s, "s2");
  const before = s.cards.length;
  const hit = M.setCover(s, s2, "c4");
  assert.deepEqual(hit.map((g) => g.id), ["s3", "s4"]);
  assert.equal(M.seg(s, "s3").cover, null);
  assert.equal(s.cards.length, before);
  // The old-branch card generated from c4 is now on the line again.
  assert.deepEqual(M.stack(s, M.seg(s, "s3")).map((c) => c.id), ["c9"]);
  assert.equal(M.status(s, M.seg(s, "s3")), "rederive");
});

test("switch line restores covers along an old branch", () => {
  const s = fresh();
  M.switchLine(s, "c10"); // c10 (s4) <- c9 (s3) <- c4 (s2) <- c1 (s1)
  assert.equal(M.seg(s, "s2").cover, "c4");
  assert.equal(M.seg(s, "s3").cover, "c9");
  assert.equal(M.seg(s, "s4").cover, "c10");
  assert.equal(M.seg(s, "s1").cover, "c1");
});

test("switching to an ancestor leaves even a unique historical child unselected", () => {
  const s = fresh();
  M.switchLine(s, "c4");
  assert.equal(M.seg(s, "s2").cover, "c4");
  assert.equal(M.cover(s, M.seg(s, "s3")), null);
  assert.equal(M.cover(s, M.seg(s, "s4")), null);
  strict.ok(M.card(s, "c9"));
});

test("switching to a sibling with no children detaches everything after it", () => {
  const s = fresh();
  M.switchLine(s, "c2"); // s1 alternate; nothing was generated from it yet
  assert.equal(M.seg(s, "s1").cover, "c2");
  for (const id of ["s2", "s3", "s4", "s5"]) assert.equal(M.seg(s, id).cover, null);
  assert.equal(M.seg(s, "s4").job, undefined);
});

test("new card continues from the previous cover and does not change the cover", () => {
  const s = fresh(), s3 = M.seg(s, "s3");
  const c = M.addCard(s, s3, "draft");
  assert.equal(c.parent, "c3");
  assert.equal(s3.cover, "c8");
});

test("first finished card of an empty stack becomes the cover", () => {
  const s = fresh(), s3 = M.seg(s, "s3");
  M.setCover(s, M.seg(s, "s2"), "c4");
  const s3b = M.seg(s, "s3");
  assert.equal(s3b.cover, null);
  const c = M.addCard(s, s3b, "draft");
  M.finishCard(s, c, { stage: "draft" });
  assert.equal(s3b.cover, c.id);
  void s3;
});

test("labels count independent reference cards only", () => {
  const lab = M.labels({ image: [{}, {}], audio: [{}], video: [{ audio: true }, { audio: false }] });
  assert.deepEqual(lab.image, ["<Picture 1>", "<Picture 2>"]);
  assert.deepEqual(lab.video, ["<Video 1>", "<Video 2>"]);
  assert.deepEqual(M.labels({image:[],video:[{audio:true}],audio:[]}).audio, []);
  assert.deepEqual(lab.audio, ["A1"]);
  const refs={image:[],audio:[{id:"a"}],video:[{id:"v",audio:true}]};
  assert.deepEqual(M.refCheck("<Audio 8>",refs).missing,[]);
  assert.equal(M.relabel("<Audio 1>",refs,{...refs,audio:[]}).text,"<Audio 1>");
});

test("reference check finds missing and unused labels", () => {
  const r = M.refCheck("<Picture 1> and <Video 2>", { image: [{}, {}], audio: [], video: [{ audio: false }] });
  assert.deepEqual(r.missing, ["<Video 2>"]);
  assert.deepEqual(r.unused.sort(), ["<Picture 2>", "<Video 1>"]);
});

test("size matches the backend plan_size rule", () => {
  // Backend gave 256x416 for 16:9 竖 0.1 MP and 384x640 at 1.5x in the earlier smoke test.
  const z = M.size({ ratio: "16:9", orientation: "竖", megapixels: 0.1, upscale: 1.5, seconds: 0.9 });
  assert.deepEqual([z.w, z.h, z.w2, z.h2, z.frames], [256, 416, 384, 640, 22]);
  const tie = M.size({ ratio: "16:9", orientation: "竖", megapixels: 0.9, upscale: 1.5, seconds: 8 });
  assert.deepEqual([tie.w, tie.h, tie.w2, tie.h2], [736, 1280, 1088, 1920]);
  assert.equal(M.snap(624), 640);
});

test("lora clash flags the same file in global and segment for the same pass", () => {
  const s = fresh(), g = M.seg(s, "s2");
  g.loras.first.push({ lora: s.globalLoras.first[0].lora, strength: 1 });
  const k = M.loraClash(s, g);
  assert.equal(k.first.size, 1);
  assert.equal(k.second.size, 0);
});

test("new segment does not inherit previous refs, keeps loras, and only rethreads a follower without cards", () => {
  const s = fresh();
  const g = M.newSegment(s, "sc1", "s2");
  assert.equal(g.after, "s2");
  assert.equal(M.seg(s, "s3").after, "s2"); // s3 has cards: it keeps its source and its cover
  assert.equal(M.seg(s, "s3").cover, "c8");
  assert.deepEqual(g.refs, { image: [], audio: [], video: [] });
  assert.deepEqual(g.loras, M.seg(s, "s2").loras);
  const h = M.newSegment(s, "sc2", "s7"); // s8 has no cards yet
  assert.equal(M.seg(s, "s8").after, h.id);
});

test("continuation switch: unlinking makes a fresh start and drops a cover that left the line", () => {
  const s = fresh(), s3 = M.seg(s, "s3");
  assert.equal(M.setLink(s, s3, false), true);
  assert.equal(s3.after, null);
  assert.equal(s3.cover, null); // c8 hangs off s2's cover, so it is no longer on this line
  assert.equal(M.linkCards(s, s3), 4); // cards are kept
  assert.equal(M.status(s, s3), "ready");
  assert.equal(M.seg(s, "s4").after, "s3"); // later segments still follow s3
});

test("continuation switch: relinking restores the line; the first segment cannot link", () => {
  const s = fresh(), s3 = M.seg(s, "s3"), first = M.segments(s)[0];
  M.setLink(s, s3, false);
  M.setLink(s, s3, true);
  assert.equal(s3.after, "s2");
  assert.equal(M.stack(s, s3).length, 3);
  assert.equal(M.setLink(s, first, true), false);
  assert.equal(M.prevSeg(s, M.seg(s, "s6")).id, "s5"); // across acts
});

test("relabel swaps references by asset identity in one pass", () => {
  const a = { id: "a" }, b = { id: "b" }, c = { id: "c" };
  const before = { image: [a, b, c], audio: [], video: [] }, after = { image: [b, a, c], audio: [], video: [] };
  const r = M.relabel("<Picture 1> holds <Picture 2>; <Picture 3> stays.", before, after);
  assert.equal(r.text, "<Picture 2> holds <Picture 1>; <Picture 3> stays.");
  assert.deepEqual(r.moves, [["<Picture 1>", "<Picture 2>"], ["<Picture 2>", "<Picture 1>"]]);
  assert.deepEqual(r.dropped, []);
});

test("relabel reports removed references and shifts later ones", () => {
  const a = { id: "a" }, b = { id: "b" }, c = { id: "c" };
  const r = M.relabel("<Picture 1> then <Picture 3>", { image: [a, b, c], audio: [], video: [] }, { image: [b, c], audio: [], video: [] });
  assert.equal(r.text, "<已移除 Picture 1> then <Picture 2>");
  assert.deepEqual(r.dropped, [["<Picture 1>", "<已移除 Picture 1>"]]);
  assert.deepEqual(r.moves, [["<Picture 3>", "<Picture 2>"]]);
});

test("video reordering never renumbers audio references", () => {
  const v1 = { id: "v1", audio: true }, v2 = { id: "v2", audio: false }, s1 = { id: "s1" };
  const before = { image: [], video: [v1, v2], audio: [s1] };
  const after = { image: [], video: [v2, v1], audio: [s1] };
  const r = M.relabel("<Video 1> <Audio 1> <Audio 2> <Video 2>", before, after);
  assert.equal(r.text, "<Video 2> <Audio 1> <Audio 2> <Video 1>");
  const w1 = { id: "w1", audio: true }, w2 = { id: "w2", audio: true };
  const r2 = M.relabel("<Audio 1>|<Audio 2>|<Audio 3>", { image: [], video: [w1, w2], audio: [s1] }, { image: [], video: [w2, w1], audio: [s1] });
  assert.equal(r2.text, "<Audio 1>|<Audio 2>|<Audio 3>");
});

// Parity with long_video/core/ref_size.py plan_reference; regenerate with work/refplan_parity.py.
test("benching marks references with the asset key and restores them on stage", () => {
  const a = { id: "img/a.png" }, b = { id: "img/b.png" }, c = { id: "img/c.png" };
  const before = { image: [a, b, c], audio: [], video: [] };
  // b goes to the bench: its <Picture 2> becomes an inert marker, c shifts from 3 to 2.
  const r = M.relabel("<Picture 1> with <Picture 2>, then <Picture 3>.", before, { image: [a, c], audio: [], video: [] }, { benched: [b.id] });
  const mark = `<已下场 Picture 2 #${M.benchKey(b.id)}>`;
  assert.equal(r.text, `<Picture 1> with ${mark}, then <Picture 2>.`);
  assert.deepEqual(r.dropped, [["<Picture 2>", mark]]);
  // A real removal still uses the plain marker.
  assert.equal(M.relabel("<Picture 2>", before, { image: [a, c], audio: [], video: [] }).text, "<已移除 Picture 2>");
  // b back on stage at the end → marker restored to its new number.
  const back = M.restoreBenched(r.text, { image: [a, c, b], audio: [], video: [] });
  assert.equal(back.text, "<Picture 1> with <Picture 3>, then <Picture 2>.");
  assert.deepEqual(back.stale, []);
  // Still on the bench → stays a marker and is reported.
  assert.deepEqual(M.restoreBenched(r.text, { image: [a, c], audio: [], video: [] }).stale, [mark]);
});

test("benching and restoring a video leaves audio references alone", () => {
  const v = { id: "vid/1", audio: true }, w = { id: "vid/2", audio: true };
  const refsAudio=[{id:"a"},{id:"b"}];
  const r = M.relabel("<Video 1> <Audio 1> <Audio 2>", { image: [], video: [v, w], audio: refsAudio }, { image: [], video: [w], audio: refsAudio }, { benched: [v.id] });
  assert.equal(r.text.includes("<已下场 Video 1 #"), true);
  assert.equal(r.text.endsWith("<Audio 1> <Audio 2>"),true);
  const back = M.restoreBenched(r.text, { image: [], video: [w, v], audio: refsAudio });
  assert.equal(back.text, "<Video 2> <Audio 1> <Audio 2>");
});

test("refPlan matches the Python reference planner", () => {
  const cases = JSON.parse(fs.readFileSync(new URL("./refplan_cases.json", import.meta.url), "utf8"));
  const bad = cases.filter(([w, h, mp, up, ew, eh, mode]) => {
    const p = M.refPlan(w, h, mp, up);
    return !p || p.width !== ew || p.height !== eh || p.mode !== mode;
  });
  assert.deepEqual(bad.slice(0, 3), []);
  assert.equal(cases.length > 100, true);
});
console.log(`\n${pass} passed`);
