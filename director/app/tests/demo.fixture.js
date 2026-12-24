// Mock data shaped like the director backend: series > acts > scenes > segments > cards.
// A card continues from one specific parent card (parent). A segment's stack is the cards
// whose parent is the previous segment's cover; other cards are kept on old branches.
window.DT = window.DT || {};
(() => {
  const DT = window.DT;
  const now = Date.now(), min = 6e4, hour = 36e5, day = 864e5;
  const A = "assets/";
  const lib = {
    image: [
      { id: "i1", name: "太阳使者 四视图", src: A + "ref-step1.jpg", purpose: "角色", note: "主角定妆" },
      { id: "i2", name: "太阳使者 侧身", src: A + "ref-step2.jpg", purpose: "角色", note: "" },
      { id: "i3", name: "太阳使者 特写", src: A + "ref-step4.jpg", purpose: "服装", note: "胸针与肩甲细节" },
      { id: "i4", name: "太阳使者 背面", src: A + "ref-act5-back.jpg", purpose: "角色", note: "" },
      { id: "i5", name: "客厅午后光", src: A + "shot1.jpg", purpose: "场景", note: "" },
    ],
    audio: [
      { id: "a1", name: "千夏 哭腔", dur: 6.2, purpose: "角色音色", note: "" },
      { id: "a2", name: "午后客厅环境声", dur: 12, purpose: "环境声参考", note: "" },
      { id: "a3", name: "大肥鱼 台词", dur: 4.8, purpose: "角色原声", note: "" },
    ],
    video: [
      { id: "v1", name: "转身动作", src: A + "clip3.mp4", poster: A + "shot3.jpg", dur: 4, pool: "裁切池", hasAudio: true, purpose: "动作 / 运镜参考", note: "" },
      { id: "v2", name: "走廊步态", src: A + "clip5.mp4", poster: A + "shot5.jpg", dur: 4, pool: "投放池", hasAudio: false, purpose: "动作 / 运镜参考", note: "" },
    ],
  };
  const loras = [
    "MiniMax h3 normal\\Motion_Repair_V2.safetensors", "MiniMax h3 normal\\Restore_Enhance_Improve_rank16_v1_H3-lora.safetensors",
    "MiniMax h3 normal\\MMH3-RealismSlider-V1.safetensors", "MiniMax h3 normal\\H3_R16_2.5d_style_v2_000003500.safetensors",
    "MiniMax h3 normal\\SuperHunman.safetensors", "MiniMax h3 normal\\anirl_mmh3_t2va.safetensors", "MiniMax h3 normal\\asmr.safetensors",
    "MiniMax h3 normal\\botwZeldaStyleMinimax_v1.safetensors", "MiniMax h3 normal\\H3_Combat_V2.safetensors",
  ];
  const workflows = [
    { id: "w1", name: "v1.2 · Sage 开 · chunk 2", imported: now - 2 * day, slots: { required: 4, optional: 7 }, steps: [6, 4],
      turbo: { lora: "MiniMax h3\\minimax_h3_turbo_v4_step600_ema_pruned_comfyui.safetensors", strength: 1 } },
    { id: "w2", name: "v1.2 · 低显存", imported: now - 9 * day, slots: { required: 4, optional: 3 }, steps: [6, 4], noLora: true, turbo: null },
  ];

  const refs = (img = [], aud = [], vid = []) => ({
    image: img.map(([id, purpose]) => ({ id, purpose })),
    audio: aud.map(([id, purpose, a, b]) => ({ id, purpose, start: a, end: b })),
    video: vid.map(([id, purpose, audio]) => ({ id, purpose, audio })),
  });
  const P = {
    door: "summary:\n[reference generation] <Subject 1> pushes the door open and steps into a bright sunlit living room, glancing around with curiosity.\n\nshot 1: medium shot, eye level, slow push-in. <Subject 1> enters from the left edge of the frame, hair caught in the light from <Picture 1>.",
    look: "summary:\nContinuing, <Subject 1> turns slowly, her eyes following the light across the shelves.\n\nshot 1: medium close-up, gentle pan right. Ambient room tone from <Audio 1>.",
    bottle: "summary:\nContinuing, <Subject 1> picks up a chilled water bottle from the table and presses it against her cheek, wincing at the cold. Her turn follows the motion of <Video 1>.\n\nshot 1: close-up on her hand closing around the bottle.\nshot 2: medium close-up, she lifts it to her cheek.",
    flinch: "summary:\nContinuing, <Subject 1> flinches from the cold and laughs softly.\n\n<d>[English] So cold</d> spoken in the voice of <Audio 1>.",
    camera: "summary:\nContinuing, <Subject 1> notices the camera and smiles shyly, holding the bottle against her chest.",
    leave: "summary:\n<Subject 1> walks away down a dim corridor, her long silver hair swaying, matching the gait of <Video 1>.",
  };
  let n = 0;
  const card = (o) => ({ id: `c${++n}`, seed: 1000 + n * 773, steps: [6, 4], loras: { first: [], second: [] }, workflow: "w1", ...o });
  const t = (h) => now - h * hour;

  // Series 1: a full example with a re-picked cover (old branch kept) and a running segment.
  const c1a = card({ seg: "s1", parent: null, stage: "final", img: "shot1", video: A + "clip1.mp4", draftVideo: A + "clip2.mp4", at: t(30), took: 74, prompt: P.door, refs: refs([["i1", "角色"]], [["a2", "环境声参考", 0, 6]]) });
  const c1b = card({ seg: "s1", parent: null, stage: "draft", img: "shot2", video: A + "clip2.mp4", at: t(29.6), took: 21, prompt: P.door, refs: refs([["i1", "角色"]]) });
  const c2a = card({ seg: "s2", parent: c1a.id, stage: "final", img: "shot3", video: A + "clip3.mp4", draftVideo: A + "clip4.mp4", at: t(27), took: 70, prompt: P.look, refs: refs([["i1", "角色"], ["i3", "服装"]], [["a2", "环境声参考", 2, 7]]) });
  const c2b = card({ seg: "s2", parent: c1a.id, stage: "draft", img: "shot4", video: A + "clip4.mp4", at: t(27.5), took: 19, prompt: P.look, refs: refs([["i1", "角色"]]) });
  const c2c = card({ seg: "s2", parent: c1a.id, stage: "draft", img: "shot12", video: A + "clip6.mp4", at: t(26.8), took: 20, prompt: P.look, refs: refs([["i1", "角色"], ["i3", "服装"]]) });
  const c3a = card({ seg: "s3", parent: c2a.id, stage: "draft", img: "shot4", video: A + "clip4.mp4", at: t(5), took: 22, prompt: P.bottle, refs: refs([["i1", "角色"]], [], [["v1", "动作 / 运镜参考", false]]) });
  const c3b = card({ seg: "s3", parent: c2a.id, stage: "draft", img: "shot5", video: A + "clip5.mp4", at: t(4.6), took: 21, prompt: P.bottle, refs: refs([["i1", "角色"]], [], [["v1", "动作 / 运镜参考", true]]), loras: { first: [{ lora: loras[0], strength: 0.8 }], second: [] } });
  const c3c = card({ seg: "s3", parent: c2a.id, stage: "draft", img: "shot6", video: A + "clip6.mp4", at: t(4.1), took: 23, prompt: P.bottle, refs: refs([["i1", "角色"], ["i3", "服装"]], [], [["v1", "动作 / 运镜参考", true]]), loras: { first: [{ lora: loras[0], strength: 0.8 }], second: [{ lora: loras[1], strength: 0.4 }] } });
  // Old branch: generated from c2b when it was the cover.
  const c3old = card({ seg: "s3", parent: c2b.id, stage: "draft", img: "shot7", video: A + "clip2.mp4", at: t(26), took: 20, prompt: P.bottle, refs: refs([["i1", "角色"]]) });
  const c4old = card({ seg: "s4", parent: c3old.id, stage: "draft", img: "shot8", video: A + "clip1.mp4", at: t(25.7), took: 22, prompt: P.flinch, refs: refs([["i1", "角色"]], [["a1", "角色音色", 0.8, 3.5]]) });
  const c6a = card({ seg: "s6", parent: null, stage: "final", img: "shot9", video: A + "clip5.mp4", draftVideo: A + "clip6.mp4", at: t(50), took: 81, prompt: P.leave, refs: refs([["i4", "角色"]], [], [["v2", "动作 / 运镜参考", false]]) });
  const c7a = card({ seg: "s7", parent: c6a.id, stage: "failed", img: null, at: t(1.2), took: 0, prompt: "summary:\nContinuing, <Subject 1> glances back over her shoulder.", refs: refs([["i3", "角色"]]),
    error: "显存不足（CUDA out of memory），精修阶段 1536 × 2688 太大。\n调低像素量或精修放大倍率，或关掉其他占显存的程序后重试。" });

  const seg = (o) => ({ seconds: 6, settings: {}, loras: { first: [], second: [] }, steps: null, notes: "", ...o });
  const s1 = {
    id: "ser1", title: "妄想天使 第一集", project: "大晚粥测试", workflow: "w1", cover: A + "shot1.jpg", created: now - 6 * day, edited: now - 20 * min,
    defaults: { seconds: 6, ratio: "16:9", orientation: "竖", megapixels: 0.9, upscale: 1.5 },
    globalLoras: { first: [{ lora: loras[2], strength: 0.5 }], second: [{ lora: loras[2], strength: 0.5 }] },
    acts: [
      { id: "a1", title: "第一幕 · 相遇", scenes: [
        { id: "sc1", title: "午后客厅", segments: [
          seg({ id: "s1", title: "推门进来", after: null, cover: c1a.id, seconds: 6, prompt: P.door, refs: refs([["i1", "角色"]], [["a2", "环境声参考", 0, 6]]) }),
          seg({ id: "s2", title: "环顾房间", after: "s1", cover: c2a.id, seconds: 5, prompt: P.look, refs: refs([["i1", "角色"], ["i3", "服装"]], [["a2", "环境声参考", 2, 7]]) }),
          seg({ id: "s3", title: "拿起水瓶", after: "s2", cover: c3c.id, seconds: 6, prompt: P.bottle, refs: refs([["i1", "角色"], ["i3", "服装"]], [], [["v1", "动作 / 运镜参考", true]]),
            loras: { first: [{ lora: loras[0], strength: 0.8 }, { lora: loras[3], strength: 0.6 }, { lora: loras[4], strength: 0.45 }, { lora: loras[2], strength: 0.3, off: true }],
              second: [{ lora: loras[1], strength: 0.4 }, { lora: loras[2], strength: 0.5 }] } }),
          seg({ id: "s4", title: "冰到一缩", after: "s3", cover: null, seconds: 4, prompt: P.flinch, refs: refs([["i1", "角色"]], [["a1", "角色音色", 0.8, 3.5]]), job: "running" }),
          seg({ id: "s5", title: "看向镜头", after: "s4", cover: null, seconds: 5, prompt: P.camera, refs: refs([["i1", "角色"]]), job: "queued" }),
        ] },
      ] },
      { id: "a2", title: "第二幕 · 离开", scenes: [
        { id: "sc2", title: "走廊", segments: [
          seg({ id: "s6", title: "转身离开", after: null, cover: c6a.id, seconds: 6, prompt: P.leave, refs: refs([["i4", "角色"]], [], [["v2", "动作 / 运镜参考", false]]) }),
          seg({ id: "s7", title: "回头一瞥", after: "s6", cover: null, seconds: 4, prompt: "summary:\nContinuing, <Subject 1> glances back over her shoulder.", refs: refs([["i3", "角色"]]), settings: { megapixels: 1.2, upscale: 2 } }),
          seg({ id: "s8", title: "", after: "s7", cover: null, seconds: 6, prompt: "", refs: refs() }),
        ] },
      ] },
    ],
    cards: [c1a, c1b, c2a, c2b, c2c, c3a, c3b, c3c, c3old, c4old, c6a, c7a],
    ui: { seg: "s3" },
  };
  const small = (id, title, cover, edited, nseg, nfinal, project) => {
    const segs = Array.from({ length: nseg }, (_, i) => seg({ id: `${id}s${i}`, title: `第 ${i + 1} 段`, after: i ? `${id}s${i - 1}` : null, cover: null, prompt: "", refs: refs() }));
    const cards = segs.slice(0, nfinal).map((s) => card({ seg: s.id, parent: null, stage: "final", img: cover, video: A + "clip1.mp4", at: edited, took: 70, prompt: "", refs: refs() }));
    segs.slice(0, nfinal).forEach((s, i) => (s.cover = cards[i].id));
    return { id, title, project, workflow: "w1", cover: cover ? `${A}${cover}.jpg` : null, created: edited - 3 * day, edited,
      defaults: { seconds: 6, ratio: "16:9", orientation: "竖", megapixels: 0.9, upscale: 1.5 }, globalLoras: { first: [], second: [] },
      acts: [{ id: `${id}a`, title: "第一幕", scenes: [{ id: `${id}c`, title: "场景一", segments: segs }] }], cards, ui: { seg: segs[0]?.id } };
  };
  DT.data = {
    // Turbo (acceleration) LoRAs live in the same LoRA folder; listed apart only for the demo picker.
    library: lib, loras, workflows,
    turbos: ["MiniMax h3\\minimax_h3_turbo_v4_step600_ema_pruned_comfyui.safetensors", "MiniMax h3\\minimax_h3_turbo_v3_step400_comfyui.safetensors", "MiniMax h3\\h3_lightning_8step.safetensors"],
    projects: ["大晚粥测试", "克小姐", "千夏 ASMR", "画风zzz测试", "林德薇恩asmr"],
    series: [
      s1,
      small("ser2", "克小姐 · 雨夜", "shot10", now - 1 * day - 3 * hour, 5, 2, "克小姐"),
      small("ser3", "千夏 ASMR 第三期", "shot11", now - 3 * day, 3, 3, "千夏 ASMR"),
      small("ser4", "画风测试 ZZZ", null, now - 12 * day, 2, 0, "画风zzz测试"),
    ],
    jobs: [
      { id: "j1", series: "ser1", seg: "s4", label: "冰到一缩", action: "直接出精修", state: "running", progress: 0.42 },
      { id: "j2", series: "ser1", seg: "s5", label: "看向镜头", action: "直接出精修", state: "waiting", note: "等「冰到一缩」完成" },
      { id: "j3", series: "ser1", seg: "s7", label: "回头一瞥", action: "直接出精修", state: "failed", note: "显存不足" },
      { id: "j4", series: "ser1", seg: "s2", label: "环顾房间 · 版本 1", action: "精修", state: "done", note: "1 分 10 秒" },
    ],
    paused: false,
    // castSplit: user-dragged column ratio of the cast groups; loraOpen: LoRA block expanded (personal prefs).
    prefs: { left: 280, right: 340, leftClosed: false, rightClosed: false, autoRegen: false, castSplit: null, loraOpen: false, noLinkAsk: false },
  };
})();
