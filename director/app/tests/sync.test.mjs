// node director/app/tests/sync.test.mjs
// Round-trips the director board through the page's series shape: nothing the user edits may be
// dropped or changed on the way back, otherwise autosave would quietly rewrite the board.
import strict from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const assert = { equal: (a, b) => strict.equal(a, b), deepEqual: (a, b) => strict.deepEqual(plain(a), plain(b)) };
const stub = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => "" : stub()), apply: () => stub() });
const ctx = { location: { pathname: "/amiaomiao_h3/director/app/", search: "", protocol: "http:", host: "x" }, localStorage: { getItem: () => null, setItem() {} },
  document: { addEventListener() {}, querySelector: () => null }, addEventListener() {}, setTimeout, clearTimeout, URLSearchParams, console };
ctx.window = ctx; ctx.globalThis = ctx; ctx.DT = { history: { back: [], fwd: [] } };
vm.createContext(ctx);
for (const f of ["api.js", "data.js", "model.js", "sync.js"]) vm.runInContext(fs.readFileSync(new URL(`../js/${f}`, import.meta.url), "utf8"), ctx);
const DT = ctx.DT, S = DT.sync;
DT.editor = { PURPOSES: { image: ["未设置", "角色", "物体", "场景", "服装", "首帧", "关键帧", "尾帧", "构图 / 分镜", "画风参考"],
  audio: ["未设置", "角色音色", "角色原声", "直接复用", "环境声参考", "配乐参考"], video: ["未设置", "剪辑源", "续写源", "动作 / 运镜参考", "角色", "画风参考"] } };
DT.views = { turboChanged: (s) => !!s.turbo, turboOf: (s) => s.turbo };
DT.toast = () => {}; DT.desk = stub();

const img = { filename: "a.png", subfolder: "amiaomiao-h3-refs/image/P", type: "input", label: "A", purpose: "subject.character" };
const aud = { filename: "v.wav", subfolder: "amiaomiao-h3-refs/audio/P", type: "input", label: "V", start: 1.5, duration: 2 };
DT.data = { library: { image: [], audio: [], video: [] }, workflows: [{ id: "t", name: "T", steps: [6, 4], settings: { seconds: 5, ratio: "16:9", orientation: "竖", megapixels: 0.9, upscale: 1.5 } }],
  prefs: {}, series: [], jobs: [] };
DT.data.library.image.push({ id: "input/amiaomiao-h3-refs/image/P/a.png", name: "A", purpose: "角色", note: "", entry: img });
DT.data.library.audio.push({ id: "input/amiaomiao-h3-refs/audio/P/v.wav", name: "V", purpose: "未设置", note: "", entry: aud });

const board = {
  id: "b0000000000a", title: "T", project: "P", template: "t", ref_project: "P", cover: "", turbo: null, revision: 7, edit_revision: 4, updated_at: 1, created_at: 1,
  defaults: { seconds: 5, ratio: "16:9", orientation: "竖", megapixels: 0.9, upscale: 1.5 }, loras: { first: [{ lora: "g.safetensors", strength: 0.5 }], second: [] }, last_shot: "s2",
  acts: [{ id: "a1", title: "第一幕" }], scenes: [{ id: "c1", act: "a1", title: "客厅" }, { id: "c2", act: "a1", title: "走廊" }],
  shots: [
    { id: "s1", title: "推门", scene: "c1", prompt: "p1 <Picture 1>", note: "", after: null, take: "clip_a", seconds: 5, follow_reference: false,
      loras: { first: [{ lora: "x.safetensors", strength: 0.8, on: false }], second: [] }, steps: {},
      references: { version: 1, images: [{ id: "image-1", name: "A", purpose: "subject.character", note: "", skip: false, ...img }], audios: [{ id: "audio-2", name: "V", purpose: "", note: "", skip: false, ...aud }], videos: [] } },
    { id: "s2", title: "", scene: "c2", prompt: "", note: "", after: "s1", take: null, seconds: 4, follow_reference: false, ratio: "21:9", megapixels: 1.2,
      loras: { first: [], second: [] }, steps: { first: 8, second: 3 }, lang: "English", references: null },
  ],
  cards: { clip_a: { shot: "s1", parent: null, seed: 5, stage: "draft", settings: { first: { steps: 6, template: "T", template_id: "t", loras: { global: [], segment: [] } } }, created_at: 2 } },
};
const clips = { clip_a: { clip_stage: "draft", thumbnail_url: "/view?a", video_url: "/view?v", variants: { "一采": { resolution: [640, 368], frames: 125 } } } };

let pass = 0;
const test = (name, fn) => { fn(); pass++; console.log("ok", name); };

test("B3.16 全剧步数关闭后保留段落值",()=>{
 const input=plain(board),rule={first:80,second:12},local={first:7,second:4};
 input.global_rules={steps:rule};input.shots[0].steps=local;
 const s=S.seriesFrom(input,clips,null),saved=plain(S.boardFrom(s));
 strict.deepEqual(saved.global_rules.steps,rule);
 strict.deepEqual(saved.shots[0].steps,local);
 const reopened=S.seriesFrom(saved,clips,null);
 delete reopened.rules.steps;
 strict.deepEqual(plain(S.boardFrom(reopened)).shots[0].steps,local);
});
test("B3.15 全剧参考图与单段原值独立往返",()=>{
 const input=plain(board),rule={megapixels:3,upscale:false,resampling:"Bicubic"};
 input.global_rules={ref_size:rule};
 Object.assign(input.shots[0],{ref_megapixels:1.5,ref_upscale:true,ref_resampling:"Nearest"});
 const s=S.seriesFrom(input,clips,null), saved=plain(S.boardFrom(s));
 strict.deepEqual(saved.global_rules.ref_size,rule);
 delete s.rules.ref_size;
 const restored=plain(S.boardFrom(s));
 strict.equal(restored.global_rules.ref_size,undefined);
 strict.equal(restored.shots[0].ref_megapixels,1.5);
 strict.equal(restored.shots[0].ref_upscale,true);
 strict.equal(restored.shots[0].ref_resampling,"Nearest");
});

test("B3.12 新音频整段上场，旧区间重开保持不变",()=>{
 const M=DT.model, it=DT.data.library.audio[0], prior=it.dur;
 try {
  const series=S.seriesFrom(plain(board),clips,null),g=M.seg(series,"s1");
  const old=g.refs.audio[0];
  strict.equal(old.start,1.5);strict.equal(old.end,3.5);
  strict.equal(S.boardFrom(series).shots[0].references.audios[0].duration,2);
  g.seconds=6;
  for(const dur of [3,6,12,30,undefined]){
   it.dur=dur;
   const ref=M.stageRef(g,"audio",it);
   strict.equal(ref.start,0); strict.equal(ref.end,null);
   g.refs.audio=[ref];
   const doc=S.boardFrom(series);
   strict.equal(doc.shots[0].references.audios[0].duration,0);
   strict.equal(M.seg(S.seriesFrom(doc,clips,null),"s1").refs.audio[0].end,null);
   strict.equal(M.duration({...series,rules:{}},g).seconds,6);
   const follow=M.duration({...series,rules:{duration:{kind:"audio",slot:1,seconds:6}}},g);
   if(dur)strict.equal(follow.seconds,dur);else strict.equal(follow.pending,true);
  }
  g.bench={audio:[old]};
  strict.equal(M.stageRef(g,"audio",it).end,3.5);
 } finally {it.dur=prior}
});

test("旧段落重复候场合并到剧集，置顶状态和原文重开后不变", () => {
  const b = plain(board);
  for (const shot of b.shots) shot.references = { images: [{ ...img, skip:true }], audios:[], videos:[] };
  const s = S.seriesFrom(b, clips, null);
  assert.equal(s.castBench.image.length, 1);
  s.castBench.image[0].pinned = true;
  const saved = S.boardFrom(s);
  assert.equal(saved.shots[0].prompt, b.shots[0].prompt);
  assert.deepEqual(S.seriesFrom(saved, clips, null).castBench.image, s.castBench.image);
  assert.equal(S.seriesFrom({...saved, cast_bench:{}}, clips, null).castBench.image.length, 0);
});

test("段落固定种子 0 和大整数能保存、重开并恢复随机", () => {
  const b = { ...board, shots: board.shots.map((shot, i) => ({ ...shot, seed: i ? Number.MAX_SAFE_INTEGER : 0 })) };
  const s = S.seriesFrom(b, clips, null);
  const [first, second] = DT.model.segments(s);
  assert.equal(first.seed, 0);
  assert.equal(second.seed, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(S.boardFrom(s).shots.map((shot) => shot.seed), [0, Number.MAX_SAFE_INTEGER]);
  delete first.seed;
  assert.equal(Object.hasOwn(S.boardFrom(s).shots[0], "seed"), false);
});

test("草稿解码开关随段保存，关闭后恢复默认", () => {
  const b = { ...board, shots: board.shots.map((shot, i) => i ? shot : { ...shot, skip_draft_decode: true }) };
  const s = S.seriesFrom(b, clips, null);
  assert.deepEqual(S.boardFrom(s).shots.map((shot) => shot.skip_draft_decode), [true, undefined]);
  delete DT.model.segments(s)[0].skipDraftDecode;
  assert.equal(S.boardFrom(s).shots[0].skip_draft_decode, undefined);
});

test("剧集草稿解码默认值和段落的保留覆盖可同时保存", () => {
  const b = { ...board, defaults: { ...board.defaults, skip_draft_decode: true },
    shots: board.shots.map((shot, i) => i ? shot : { ...shot, skip_draft_decode: false }) };
  const saved = S.boardFrom(S.seriesFrom(b, {}));
  assert.equal(saved.defaults.skip_draft_decode, true);
  assert.deepEqual(saved.shots.map((shot) => shot.skip_draft_decode), [false, undefined]);
});

test("跳过草稿解码的精修卡保留无草稿视频标记", () => {
  const b = { ...board, cards: { clip_a: { ...board.cards.clip_a, stage: "final", draft_video_skipped: true } } };
  const c = S.seriesFrom(b, { clip_a: { ...clips.clip_a, clip_stage: "dual" } }, null).cards[0];
  assert.equal(c.draftSkipped, true);
  assert.equal(c.draftVideo, null);
});

test("board -> series keeps hierarchy, covers, refs, LoRA switches, steps, language", () => {
  const s = S.seriesFrom(board, clips, null);
  assert.deepEqual(s.acts[0].scenes.map((x) => x.segments.map((g) => g.id)), [["s1"], ["s2"]]);
  const [g1, g2] = DT.model.segments(s);
  assert.equal(g1.cover, "clip_a");
  assert.deepEqual(g1.refs.image, [{ id: "input/amiaomiao-h3-refs/image/P/a.png", purpose: "角色" }]);
  assert.deepEqual(g1.refs.audio, [{ id: "input/amiaomiao-h3-refs/audio/P/v.wav", purpose: "未设置", start: 1.5, end: 3.5 }]);
  assert.equal(g1.loras.first[0].off, true);
  assert.deepEqual(g2.steps, [8, 3]);
  assert.equal(g2.lang, "English");
  assert.deepEqual(g2.settings, { ratio: "21:9", megapixels: 1.2 });
  assert.equal(s._rev, 4);
  assert.equal(s.cards[0].size1.join("x"), "640x368");
  assert.equal(s.ui.seg, "s2");
});

test("series -> board round-trip is stable (no autosave on open)", () => {
  const s = S.seriesFrom(board, clips, null);
  const once = S.boardFrom(s), twice = S.boardFrom(S.seriesFrom({ ...board, ...once, shots: once.shots.map((x, i) => ({ ...board.shots[i], ...x })) }, clips, s));
  assert.deepEqual(twice, once);
  const sh = once.shots;
  assert.deepEqual(sh[0].loras.first, [{ lora: "x.safetensors", strength: 0.8, on: false }]);
  assert.equal(sh[0].references.images[0].filename, "a.png");
  assert.equal(sh[0].references.audios[0].duration, 2);
  assert.equal(sh[1].references, null);
  assert.deepEqual(sh[1].steps, { first: 8, second: 3 });
  assert.equal(sh[1].lang, "English");
  assert.equal(sh[1].ratio, "21:9");
  assert.equal(sh[0].ratio, undefined);
  assert.deepEqual(once.scenes, board.scenes);
});

test("continuation preserves overrides equal to defaults, false, and the follow-picture sentinel", () => {
  const wf = DT.data.workflows[0].settings;
  Object.assign(wf, { context_length: "39", enable_audio_context: false, audio_context_length: 18 });
  try {
    const source = { ...board, defaults: { ...board.defaults, context_length: "22", enable_audio_context: true, audio_context_length: 24 },
      shots: [board.shots[0], { ...board.shots[1], context_length: "22", enable_audio_context: false, audio_context_length: 0 }] };
    const s = S.seriesFrom(source, clips, null), [g1, g2] = DT.model.segments(s);
    assert.equal(DT.model.continuation(s, g2, true).effectiveAudio, 22);
    assert.equal(DT.model.continuation(s, g2).effectiveAudio, 0);
    const saved = S.boardFrom(s);
    assert.equal(saved.shots[1].context_length, "22");
    assert.equal(saved.shots[1].enable_audio_context, false);
    assert.equal(saved.shots[1].audio_context_length, 0);
    assert.equal(saved.shots[0].context_length, undefined);
    delete s.defaults.context_length;
    assert.equal(DT.model.continuation(s, g1).context_length, "39");
    assert.equal(DT.model.continuation(s, g2).context_length, "22");
    assert.equal(S.boardFrom(s).defaults.context_length, undefined);
    g2.settings.enable_audio_context = true;
    assert.equal(DT.model.continuation(s, g2).effectiveAudio, 22);
  } finally { for (const key of DT.model.contextKeys) delete wf[key]; }
});

test("batch estimates use action-specific medians and count historical samples once", () => {
  const plan = ["draft", "draft", "refine", "full"].map((action) => ({ action }));
  assert.deepEqual(DT.model.batchEstimate(plan, { draft: { count: 3, seconds: 12.4 }, refine: { count: 0, seconds: null }, full: { count: 2, seconds: 100 } }),
    { seconds: 175, samples: 5, rough: 1 });
});

test("whole-file audio stays whole-file", () => {
  const doc = S.docFromRefs({ image: [], video: [], audio: [{ id: "input/amiaomiao-h3-refs/audio/P/v.wav", purpose: "未设置", start: 0, end: null }] });
  assert.equal(doc.audios[0].duration, 0);
  assert.deepEqual(S.refsFromDoc(doc).audio[0].end, null);
});

test("a reference missing from the library is kept instead of dropped", () => {
  const doc = { images: [{ filename: "gone.png", subfolder: "x", type: "input", name: "Gone", skip: false }], audios: [], videos: [{ source: "uploads", project: "P", segment_id: 3, key: "vid003.mp4", use_audio: true, name: "Clip" }] };
  const refs = S.refsFromDoc(doc), back = S.docFromRefs(refs);
  assert.equal(back.images[0].filename, "gone.png");
  assert.deepEqual([back.videos[0].segment_id, back.videos[0].key, back.videos[0].use_audio], [3, "vid003.mp4", true]);
});

// Switching the reference project must not drop what the open series already uses.
{
  const other = { filename: "q.png", subfolder: "amiaomiao-h3-refs/image/Q", type: "input", label: "Q", purpose: "" };
  DT.api.refs = async (kind, project) => ({ revision: 1, references: kind === "image" ? (project === "Q" ? [other] : [img]) : kind === "audio" && project !== "Q" ? [aud] : [] });
  DT.api.uploads = async () => ({ videos: [] });
  DT.api.segments = async () => ({ segments: [] });
  await S.loadLibrary("P");
  const s = S.seriesFrom(board, clips, null), before = S.boardFrom(s).shots[0].references;
  await S.loadLibrary("Q", s);
  const after = S.boardFrom(s).shots[0].references;
  assert.deepEqual(after, before);
  assert.deepEqual(DT.data.library.image.map((x) => x.name), ["Q", "A"]);
  pass++; console.log("ok switching the reference project keeps the references in use");
}

// A card absent from one board listing is "unseen", not deleted; only a failed record read confirms it (R2.1).
{
  const s = S.seriesFrom(board, {}, null);
  DT.data.series = [s]; DT.model.current = s.id;
  const c = s.cards[0];
  assert.equal(c.missing, false);
  assert.equal(c.unseen, true);
  DT.api.card = async () => ({ prompt: "p1 <Picture 1>", references: { images: [], audios: [], videos: [] },
    stage_seeds: { 一采: "0", 二采: "9223372036854775809" }, video_stats: { 一采: { fps: 24, duration: 1.625 } } });
  await S.ensureRecord(c);
  assert.equal(c.seed, 0);
  assert.equal(c.history.seeds.二采, "9223372036854775809");
  assert.equal(c.videoStats.一采.duration, 1.625);
  assert.equal(c._rec, true);
  assert.equal(c.missing, false);
  const s2 = S.seriesFrom(board, {}, null), c2 = s2.cards[0];
  DT.data.series = [s2]; DT.model.current = s2.id;
  DT.api.card = async () => { const e = new Error("Clip Bin 中的原始片段已不可用。"); e.status = 404; e.code = "clip_missing"; throw e; };
  await S.ensureRecord(c2);
  assert.equal(c2.missing, true);
  assert.equal(c2._recError, undefined);
  // Confirmed missing stays missing across refreshes, until the clip shows up again.
  assert.equal(S.seriesFrom(board, {}, s2).cards[0].missing, true);
  assert.equal(S.seriesFrom(board, clips, s2).cards[0].missing, false);
  pass++; console.log("ok an unlisted card is checked before it is reported missing");
}

{
  const s = S.seriesFrom(board, {}, null), old = s.cards[0];
  DT.data.series = [s]; DT.model.current = s.id;
  let send;
  DT.api.card = () => new Promise(resolve => { send = resolve; });
  const loading = S.ensureRecord(old);
  const count = DT.data.library.image.length;
  s.cards[0] = { ...old, _loading: null, prompt: "new" };
  send({ prompt: "old", references: { images: [{ filename: "stale-file.png", type: "input" }] } });
  await loading;
  assert.equal(old._rec, false);
  assert.equal(s.cards[0].prompt, "new");
  assert.equal(DT.data.library.image.length, count);
  pass++; console.log("ok detached record response cannot populate the new library");
}

{
  let resolveOld;
  const slow = new Promise((resolve) => { resolveOld = resolve; });
  DT.api.board = async (id) => {
    if (id === "slow") await slow;
    return { board: { ...board, id, ref_project: id }, clips };
  };
  DT.api.jobs = async () => ({ jobs: [], paused: false });
  const first = S.open("slow");
  await S.open("Q");
  resolveOld();
  assert.equal(await first, null);
  assert.equal(DT.model.series().id, "Q");
  assert.equal(DT.data.libraryProject, "Q");
  pass++; console.log("ok late board response cannot replace the last opened series");
}

{
  const pending = { id: "check", board: "Q", shot: board.shots[0].id, action: "draft", state: "unconfirmed", error: "未确认结果" };
  DT.api.jobs = async () => ({ paused: false, jobs: [pending] });
  await S.refreshJobs(true);
  const job = DT.data.jobs.find(j => j.id === "check");
  assert.equal(job.raw.state, "unconfirmed");
  assert.equal(job.note.includes("待核对"), true);
  assert.equal(job.state, "waiting");
  DT.api.jobs = async () => ({ paused: false, jobs: [] });
  await S.refreshJobs(true);
  pass++; console.log("ok unresolved jobs remain pending without a retry action");
}


{
  const wf = S.wfFrom({ optional: { seeds: 0, skip_draft_decode: true,
    capabilities: { sampling: "dual", preview: "partial", continuation: true, warnings: ["#kj"] } } });
  strict.equal(wf.noSeeds, true);
  strict.equal(wf.canSkipDraftDecode, true);
  strict.equal(wf.canContinue, true);
  strict.equal(wf.previewMode, "partial");
  strict.deepEqual(plain(wf.warnings), ["#kj"]);
}

// Isolate the WebSocket handler from the network, with deterministic frame timing.
{
  let decoded = 0, revoked = 0, now = 10, pending;
  const raw = { state: "running", prompt_id: "p", summary: { preview_phases: { a: [1], b: [2] } } };
  const jobs = [], series = { id: "s" };
  const env = { location: ctx.location, document: { hidden: false, querySelector: () => null, addEventListener() {} },
    addEventListener() {}, requestAnimationFrame: () => 1, performance: { now: () => now },
    setTimeout: (fn) => { pending = fn; return 1; }, clearTimeout: () => { pending = null; },
    Blob, atob: () => { decoded++; return "x"; },
    URL: { createObjectURL: () => "blob:" + decoded, revokeObjectURL: () => revoked++ },
    DT: { history: {}, model: { series: () => series }, data: { jobs } } };
  env.window = env;
  vm.runInNewContext(fs.readFileSync(new URL("../js/sync.js", import.meta.url), "utf8")
    .replace("  DT.sync = {", "  window.probe = { onEvent, resetPv }; DT.sync = {"), env);
  const send = (node_id, step, more = {}) => env.probe.onEvent("kj_preview_override", { node_id, step, image: "x", ...more });
  env.probe.resetPv("p");
  send("a", 1);
  strict.equal(decoded, 0);
  jobs.push({ series: "s", raw });
  send("bad", 1); send("a", 1, { prompt_id: "other" });
  strict.equal(decoded, 0);
  send("b", 5); send("a", 7); send("b", 2);
  strict.equal(env.DT.sync.pv.step, 5);
  strict.equal(decoded, 1);
  for (let i = 6; i <= 60; i++) send("b", i);
  strict.equal(decoded, 1);
  now += 126; pending();
  strict.equal(decoded, 2);
  strict.equal(env.DT.sync.pv.step, 60);
  env.document.hidden = true;
  send("b", 61);
  strict.equal(decoded, 2);
  strict.equal(env.DT.sync.pv.step, 61);
  env.document.hidden = false;
  send("b", 62);
  env.probe.resetPv(null);
  strict.equal(revoked, decoded);
  strict.equal(pending, null);
  raw.summary = { preview_phases: { shared: [1, 2] }, sampler_phases: { first: 1, second: 2 } };
  const event = env.probe.onEvent;
  event("executing", { prompt_id:"p", node:"first" });
  event("progress", { prompt_id:"p", node:"first", value:1, max:2 });
  send("shared", 0, { sigmas:[1,.5,0], total:2 });
  strict.deepEqual(plain(env.DT.sync.pv.sigmas), [1,.5,0]);
  strict.equal(env.DT.sync.pv.step, 1);
  strict.equal(env.DT.sync.pv.kj, false);
  env.DT.sync.pv.total = 0;
  env.DT.sync.pv.sigmas = [];
  send("shared", 0, { sigmas:[1,.5,0], total:2 });
  strict.equal(env.DT.sync.pv.total, 2);
  send("shared", 0, { sigmas:[4,3,0], total:2 });
  strict.deepEqual(plain(env.DT.sync.pv.sigmas), [1,.5,0]);
  env.probe.resetPv(null);
  pass++;
  event("executing", { prompt_id: "p", node: "first" });
  send("shared", 1);
  event("executing", { prompt_id: "foreign" });
  send("shared", 3);
  strict.equal(env.DT.sync.pv.step, 1);
  event("executing", { prompt_id: "p", node: "second" });
  send("shared", 0, { sigmas: [1, 0] });
  strict.equal(env.DT.sync.pv.pass, 2);
  strict.equal(env.DT.sync.pv.step, 0);
  env.probe.resetPv(null);
  strict.equal(revoked, decoded);
  pass++;
}
{
  const record={storage_name:"new.mp4",original_name:"same.mp4",segment_id:11,duration_sec:3};
  DT.api.uploadVideo=async()=>record;
  DT.api.uploads=async()=>({videos:[
    {...record,storage_name:"other.mp4",video_url:"/other"},
    {...record,video_url:"/new",cover_url:"/cover",has_audio:true}
  ]});
  DT.data.library.video=[];
  const [item]=await DT.sync.addFiles("video",[{}]);
  strict.equal(item.src,"/new");
  strict.equal(item.poster,"/cover");
  strict.equal(item.hasAudio,true);
  strict.equal(DT.model.availableRef("video",item),true);
  await DT.sync.addFiles("video",[{}]);
  strict.equal(DT.data.library.video.length,1);
  const project=DT.data.libraryProject;
  DT.api.uploads=async()=>{DT.data.libraryProject="changed";return {videos:[{...record,video_url:"/wrong"}]}};
  strict.equal((await DT.sync.addFiles("video",[{}])).length,0);
  strict.equal(item.src,"/new");
  DT.data.libraryProject=project;
  pass++;
}
console.log(`\n${pass} passed`);
