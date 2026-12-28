// Rules of the director board, kept free of DOM so they can be tested in Node.
(function (root) {
  const DT = root.DT = root.DT || {};
  const RATIO = { "1:1": [1, 1], "5:4": [5, 4], "4:3": [4, 3], "3:2": [3, 2], "16:9": [16, 9], "1.85:1": [1.85, 1], "2:1": [2, 1], "21:9": [21, 9], "2.39:1": [2.39, 1] };
  // Match Python round in refs/core.py: exact ties go to the even grid index.
  const snap = (v) => {
    const units = v / 32, low = Math.floor(units);
    return Math.max(32, (units - low === 0.5 ? low + low % 2 : Math.round(units)) * 32);
  };
  // Match refs/core.py: round ties to even, then round up on the 17n+5 grid.
  const align17 = (f) => {
    const low = Math.floor(f);
    const frames = f - low === 0.5 ? low + low % 2 : Math.round(f);
    return 5 + 17 * Math.ceil((Math.max(5, frames) - 5) / 17);
  };
  const CONTEXT = { context_length: "22", enable_audio_context: false, audio_context_length: 24 };

  const M = {
    RATIO, align17, snap,
    current: null,
    performance(s,w,key){
      const fallback=key==="skipDraftDecode"?(w?.canSkipDraftDecode?false:null):w?.performance?.[key]?.default;
      return typeof fallback==="boolean"?{value:s.defaults[key]??fallback,custom:s.defaults[key]!=null,fallback}:null;
    },
    series() { return DT.data?.series.find((s) => s.id === M.current) || null; },

    segments(s) { const out = []; for (const a of s.acts) for (const sc of a.scenes) for (const g of sc.segments) out.push(g); return out; },
    seg(s, id) { return M.segments(s).find((g) => g.id === id) || null; },
    segmentTitle(g, fallback = "未命名段落") {
      if (g.title?.trim()) return g.title.trim();
      const summary = g.prompt?.match(/^\s*summary[ \t]*:[ \t]*(?:\r?\n[ \t]*)?([^\r\n]+)/im)?.[1]?.trim();
      if (!summary || /^[a-z_]+\s*:/i.test(summary)) return fallback;
      const line = summary.match(/^.+?(?:[。！？]|[.!?](?=\s|$))/u)?.[0] || summary;
      const letters = Array.from(line);
      return letters.length > 72 ? letters.slice(0, 71).join("") + "…" : line;
    },
    where(s, id) { for (const a of s.acts) for (const sc of a.scenes) { const i = sc.segments.findIndex((g) => g.id === id); if (i >= 0) return { act: a, scene: sc, index: i }; } return {}; },
    no(s, g) { return M.segments(s).indexOf(g) + 1; },
    // The segment just above in reading order (across scenes and acts); the continuation switch links to it.
    prevSeg(s, g) { const all = M.segments(s), i = all.indexOf(g); return i > 0 ? all[i - 1] : null; },
    card(s, id) { return s.cards.find((c) => c.id === id) || null; },
    cover(s, g) { return g && g.cover ? M.card(s, g.cover) : null; },
    parentSeg(s, g) { return g && g.after ? M.seg(s, g.after) : null; },
    // The card a new generation of this segment would continue from.
    parentCard(s, g) { const p = M.parentSeg(s, g); return p ? M.cover(s, p) : null; },
    // Display membership is independent of continuation eligibility.
    allTakes(s, g) {
      return s.cards.filter(c => c.seg === g.id).sort((a,b) => a.at-b.at);
    },
    takeNo(s, c) {
      if (!c || c.virtual) return '—';
      if (Number.isSafeInteger(c.takeNo) && c.takeNo > 0) return c.takeNo;
      const list = M.allTakes(s,{id:c.seg}).filter(v=>!v.virtual);
      let n = list.reduce((max,v)=>Math.max(max,Number(v.takeNo)||0),0);
      for (const v of list) if (!v.takeNo) v.takeNo=++n;
      return c.takeNo || '—';
    },
    // Cards on the current line: same segment, same parent as a new generation would use.
    stack(s, g) {
      const p = M.parentSeg(s, g), pc = p ? M.cover(s, p) : null;
      return s.cards.filter((c) => c.seg === g.id && (p ? c.parent === (pc && pc.id) : !c.parent)).sort((a, b) => a.at - b.at);
    },
    offLine(s, g) { const on = new Set(M.stack(s, g).map((c) => c.id)); return s.cards.filter((c) => c.seg === g.id && !on.has(c.id)); },
    children(s, cardId) { return s.cards.filter((c) => c.parent === cardId); },
    // Segments whose cover hangs (directly or not) off this card: what re-picking would detach.
    downstream(s, g) {
      const out = [];
      let cur = g;
      for (;;) {
        const next = M.segments(s).find((x) => x.after === cur.id);
        if (!next) break;
        const c = M.cover(s, next), pc = M.cover(s, cur);
        if (!c || !pc || c.parent !== pc.id) { if (c || next.job) out.push(next); break; }
        out.push(next);
        cur = next;
      }
      return out;
    },
    status(s, g) {
      if (g.job === "running") return "running";
      if (g.job === "queued") return "queued";
      const failed = s.cards.find((c) => c.seg === g.id && c.stage === "failed" && !g.cover);
      if (failed) return "failed";
      const c = M.cover(s, g);
      if (c) return c.stage === "final" ? "final" : "draft";
      const p = M.parentSeg(s, g);
      if (p && M.status(s, p) === "failed") return "blocked";
      if (M.offLine(s, g).length && g.after) return "rederive";
      return g.prompt ? "ready" : "empty";
    },

    // Scope follows shot links, including unrendered branches, independent of covers.
    picturePlan(s,g,scope,values=M.settings(s,g)) {
      const all=M.segments(s), source=M.pictureSnapshot(values);
      let rows=[g];
      if(scope==="series") rows=all;
      if(scope==="scene") rows=M.where(s,g.id).scene?.segments || [];
      if(scope==="chain"){
        const children=new Map(),seen=new Set([g.id]);
        for(const x of all){
          if(!children.has(x.after)) children.set(x.after,[]);
          children.get(x.after).push(x);
        }
        for(const x of rows) for(const child of children.get(x.id)||[]){
          if(!seen.has(child.id)){seen.add(child.id);rows.push(child);}
        }
      }
      const key=JSON.stringify(source);
      const changes=rows.filter(x=>x!==g && JSON.stringify(M.pictureSnapshot(M.settings(s,x)))!==key);
      return {source,rows,changes};
    },
    pictureKeys: ["ratio","orientation","megapixels","upscale","custom"],
    pictureSnapshot(set) {
      const out = {};
      for (const key of M.pictureKeys) {
        if (key === "custom") {
          if (set.ratio === "自定义") out.custom = [...(set.custom || [768,1344])];
        } else if (set[key] != null) out[key] = set[key];
      }
      return out;
    },
    replacePicture(target, source) {
      const snapshot = source ? M.pictureSnapshot(source) : {};
      for (const k of M.pictureKeys) delete target[k];
      Object.assign(target, snapshot);
    },
    ratioLabel(r, orientation) {
      if (!r || r === "自定义" || r === "1:1") return r;
      return orientation === "竖" ? r.split(":").reverse().join(":") : r;
    },
    duration(s,g) {
      const rule=s.rules?.duration;
      if(!rule)return {seconds:g.seconds,label:""};
      if(g.localSeconds!=null)return {seconds:g.localSeconds,label:"本段"};
      const {kind,slot,seconds}=rule;
      if(kind==="fixed")return {seconds,label:"全剧固定"};
      const ref=g.refs?.[kind]?.[slot-1];
      const label=(kind==="video"?"Video ":"Audio ")+slot;
      if(!ref)return {seconds,label:label+" 缺失 · 备用"};
      const it=DT.data.library[kind].find(x=>x.id===ref.id);
      const start=+ref.start||0;
      const length=kind==="audio"?Math.min(ref.end??Infinity,it?.dur||Infinity)-start:it?.dur;
      if(!Number.isFinite(length)||length<=0)return {seconds,label:label+" 待核实",pending:true};
      return {seconds:+length.toFixed(4),label};
    },
    settings(s, g) {
      const v={...s.defaults,...g.settings,seconds:M.duration(s,g).seconds};
      if(s.rules?.picture)M.replacePicture(v,s.rules.picture);
      return v;
    },
    contextKeys: Object.keys(CONTEXT),
    continuation(s, g, inherit = false) {
      const workflow = DT.data?.workflows?.find((w) => w.id === s.workflow)?.settings;
      const series = g || !inherit ? s.defaults : null, segment = inherit ? null : g?.settings;
      const values = Object.fromEntries(M.contextKeys.map((key) => [key,
        segment?.[key] ?? series?.[key] ?? workflow?.[key] ?? CONTEXT[key]]));
      const video = Number(values.context_length), audio = Number(values.audio_context_length);
      return { ...values, effectiveAudio: values.enable_audio_context ? Math.min(video, audio || video) : 0 };
    },
    size(set) {
      let w, h;
      if (set.ratio === "自定义") [w, h] = (set.custom || [768, 1344]).map(snap);
      else {
        const [l, sh] = RATIO[set.ratio] || [16, 9], area = set.megapixels * 1024 * 1024, k = Math.sqrt(area / (l * sh));
        w = snap(l * k); h = snap(sh * k);
        if (set.orientation === "竖" && w !== h) [w, h] = [h, w];
      }
      return { w, h, w2: snap(w * set.upscale), h2: snap(h * set.upscale), frames: align17(set.seconds * 24) };
    },

    // Director numbers only independent reference cards. Video sound stays on its video.
    labels(refs) {
      const out = { image: [], audio: [], video: [] };
      refs.image.forEach((r, i) => out.image.push(`<Picture ${i + 1}>`));
      refs.video.forEach((r,i)=>out.video.push(`<Video ${i+1}>`));
      refs.audio.forEach((r,i)=>out.audio.push(`A${i+1}`));
      return out;
    },
    // Short stable key for a benched asset inside a prompt marker (ids are long file paths).
    benchKey(id) { let h = 0; for (const c of String(id)) h = (h * 31 + c.codePointAt(0)) >>> 0; return h.toString(36); },
    // Put back benched markers for assets that are on stage again: <已下场 Picture 2 #k> → current label.
    // Returns { text, restored: [[marker, label]], stale: [markers whose asset is not on stage] }.
    restoreBenched(prompt, refs) {
      const lab = M.labels(refs), byKey = new Map();
      const put = (kind, labs) => refs[kind].forEach((r, i) => { if (labs[i]) byKey.set(`${kind}:${M.benchKey(r.id)}`, labs[i]); });
      put("image", lab.image); put("video", lab.video);
      const restored = [], stale = [];
      const text = prompt.replace(/<已下场 (Picture|Video) \d+ #([0-9a-z]+)>/g, (m, t, k) => {
        const kind = t === "Picture" ? "image" : "video", to = byKey.get(`${kind}:${k}`);
        if (to) { restored.push([m, to]); return to; }
        stale.push(m); return m;
      });
      return { text, restored, stale };
    },    // 候场 of a segment (director-cast-stage.md); always present so callers need no guards.
    bench(s = M.series()) { return (s.castBench ||= { image: [], audio: [], video: [] }); },
    availableRef(kind, it) { return !!it?.src && (kind !== "video" || !it.missingPool); },
    stageRef(g, kind, it) {
      const local = g.bench?.[kind]?.find((r) => r.id === it.id);
      if (local) return { ...local };
      const r = { id: it.id, purpose: it.purpose };
      if (kind === "audio") {
        // A null end tracks the source, even before its duration is known.
        Object.assign(r, {start:0, end:null});
      }
      if (kind === "video") r.audio = false;
      return r;
    },
    refCheck(prompt, refs) {
      const lab = M.labels(refs);
      const valid = new Set([...lab.image, ...lab.video]);
      const used = new Set((prompt.match(/<(Picture|Video) \d+>/g) || []));
      return { valid, used, missing: [...used].filter((x) => !valid.has(x)), unused: [...valid].filter((x) => !used.has(x)) };
    },
    // Safe renumbering: map every label in `before` to the label the same asset has in `after`
    // (identity = kind + list position object, not the number).
    // Returns { text, moves: [[old, new]], dropped: [[old, marker]] }. A dropped reference becomes an inert
    // marker so it cannot silently start pointing at whichever asset now holds its old number.
    // Rewrites in one pass so swaps (P1<->P2) cannot chain.
    // `opts.benched`: ids moved to 候场 rather than removed — their references become <已下场 … #id> so they can be
    // restored exactly when the asset comes back on stage (director-cast-stage.md §3.2). The id suffix makes the
    // marker unambiguous even if two benched assets once shared a number.
    relabel(prompt, before, after, opts = {}) {
      const A = M.labels(before), B = M.labels(after), map = new Map();
      const link = (kind, labA, labB) => before[kind].forEach((r, i) => {
        const j = after[kind].indexOf(r);
        if (labA[i]) map.set(labA[i], j >= 0 ? labB[j] : null);
      });
      link("image", A.image, B.image); link("video", A.video, B.video);
      const benched = new Set(opts.benched || []);
      const owner = new Map();
      const own = (kind, labs) => before[kind].forEach((r, i) => { if (labs[i]) owner.set(labs[i], r.id); });
      own("image", A.image); own("video", A.video);
      const marker = (lab) => {
        const id = owner.get(lab) || "";
        return benched.has(id) ? lab.replace("<", "<已下场 ").replace(">", ` #${M.benchKey(id)}>`) : lab.replace("<", "<已移除 ");
      };
      const used = new Set(prompt.match(/<(?:Picture|Video) \d+>/g) || []);
      const moves = [], dropped = [];
      for (const [a, b] of map) {
        if (!used.has(a)) continue;
        if (b === null) dropped.push([a, marker(a)]); else if (a !== b) moves.push([a, b]);
      }
      const text = prompt.replace(/<(?:Picture|Video) \d+>/g, (m) => (!map.has(m) ? m : map.get(m) === null ? marker(m) : map.get(m)));
      return { text, moves, dropped };
    },
    // Reference image input size: a port of long_video/core/ref_size.py plan_reference (32 grid,
    // proportional, never cropped). Tested against the Python cases in tests/model.test.mjs.
    refPlan(srcW, srcH, megapixels, upscale) {
      const GRID = 32, W = Math.trunc(srcW), H = Math.trunc(srcH);
      if (!(W > 0 && H > 0)) return null;
      // Python round(): ties go to even (2000/32 = 62.5 → 62). Math.round would pick a different grid size.
      const pyRound = (v) => { const f = Math.floor(v), d = v - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1; };
      const r12 = (v) => Math.round(v * 1e12) / 1e12;
      const less = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
      const pick = (cands, key) => { let best = null, bk = null; for (const c of cands) { const k = key(c); if (!bk || less(k, bk)) { bk = k; best = c; } } return best; };
      if (upscale || W * H > megapixels * 1e6) {
        const area = megapixels * 1e6, ratio = W / H;
        const biw = Math.max(1, pyRound(Math.sqrt(area * ratio) / GRID)), bih = Math.max(1, pyRound(Math.sqrt(area / ratio) / GRID));
        const cands = new Map();
        for (let ih = Math.max(1, bih - 2); ih <= bih + 2; ih++) {
          const h = ih * GRID;
          for (const iw of [biw, Math.max(1, pyRound(area / h / GRID)), Math.max(1, pyRound((h * ratio) / GRID))])
            for (const st of [-1, 0, 1]) if (iw + st >= 1) cands.set(`${iw + st}x${ih}`, [iw + st, ih]);
        }
        const [iw, ih] = pick(cands.values(), ([iw, ih]) => {
          const w = iw * GRID, h = ih * GRID, ae = Math.abs(w * h - area) / area, re = Math.abs(w / h / ratio - 1);
          return [r12(ae + 3 * re), r12(re), r12(ae), w * h, w, h];
        });
        return { width: iw * GRID, height: ih * GRID, mode: "target_mp" };
      }
      if (W % GRID === 0 && H % GRID === 0) return { width: W, height: H, mode: "grid_align" };
      const biw = Math.max(1, pyRound(W / GRID)), bih = Math.max(1, pyRound(H / GRID)), cands = [];
      for (let iw = Math.max(1, biw - 1); iw <= biw + 1; iw++) for (let ih = Math.max(1, bih - 1); ih <= bih + 1; ih++) cands.push([iw * GRID, ih * GRID]);
      const [w, h] = pick(cands, ([w, h]) => [r12(Math.abs(w * h - W * H) / (W * H)), r12(Math.abs(w / h / (W / H) - 1)), r12(Math.max(Math.abs(w - W) / W, Math.abs(h - H) / H)), w * h, w, h]);
      return { width: w, height: h, mode: "grid_align" };
    },

    loraName(path) { return String(path).split(/[\\/]/).pop().replace(/\.safetensors$/i, ""); },
    loraClash(s, g) {
      const out = { first: new Set(), second: new Set() };
      for (const pass of ["first", "second"]) {
        const glob = new Set(s.globalLoras[pass].map((l) => l.lora));
        g.loras[pass].forEach((l) => glob.has(l.lora) && out[pass].add(l.lora));
      }
      return out;
    },

    // ----- mutations (callers push history first) -----
    stepDefaults(wf) {
      const a=wf?.steps;
      if(!wf||wf.noSteps||!Array.isArray(a)||a.length!==2||!a.every(x=>Number.isInteger(x)&&x>=1&&x<=200))return null;
      return {first:a[0],second:a[1]};
    },
    effectiveSteps(s,g,wf){
      const rule=s.rules?.steps;
      return rule?[rule.first,rule.second]:[...(g.steps||wf?.steps||[6,4])];
    },
    addCard(s, g, stage, extra = {}) {
      const pc = M.parentCard(s, g);
      const id = "c" + Math.random().toString(36).slice(2, 8);
      const c = { id, seg: g.id, parent: pc ? pc.id : null, stage, img: null, video: null, at: Date.now(), took: 0,
        seed: Math.floor(Math.random() * 99999), steps: M.effectiveSteps(s,g,DT.data.workflows.find(w=>w.id===s.workflow)), loras: JSON.parse(JSON.stringify(g.loras)),
        baseModel:g.baseModel||s.defaults.baseModel||DT.data.workflows.find(w=>w.id===s.workflow)?.baseModel?.default, prompt: g.prompt, refs: JSON.parse(JSON.stringify(g.refs)), workflow: s.workflow, pending: true, ...extra };
      s.cards.push(c);
      return c;
    },
    finishCard(s, c, patch, replaceTake = null) {
      Object.assign(c, patch, { pending: false });
      const g = M.seg(s, c.seg);
      if (g && (g.cover || null) === replaceTake && c.stage !== "failed") {
        const parent = M.parentCard(s, g);
        if (g.after ? parent && c.parent === parent.id : !c.parent) {
          if (replaceTake) M.setCover(s, g, c.id);
          else g.cover = c.id;
        }
      }
      return c;
    },
    setCover(s, g, cardId) {
      const affected = M.downstream(s, g);
      g.cover = cardId;
      // Later segments lose their cover; their old cards stay on the old branch.
      affected.forEach((x) => { x.cover = null; delete x.job; });
      return affected;
    },
    // Continuation switch (§2.1): link g to the segment above, or make it a fresh start.
    // Existing cards stay where they are (on the old branch); the cover clears only if it no longer
    // belongs to the new line. Later segments keep pointing at g.
    linkCards(s, g) { return s.cards.filter((c) => c.seg === g.id).length; },
    setLink(s, g, on) {
      const prev = M.prevSeg(s, g);
      if (on && !prev) return false;
      g.after = on ? prev.id : null;
      if (g.cover && !M.stack(s, g).some((c) => c.id === g.cover)) g.cover = null;
      delete g.job;
      return true;
    },
    // Make the chain from `cardId` up to the current line the covers again.
    switchLine(s, cardId) {
      const chain = [], seen = new Set();
      for (let id = cardId; id; ) {
        const card = M.card(s, id);
        if (!card || !M.seg(s, card.seg) || seen.has(card.seg)) return [];
        seen.add(card.seg);
        chain.unshift(card);
        id = card.parent;
      }
      chain.forEach((card, i) => {
        const g = M.seg(s, card.seg);
        g.after = chain[i - 1]?.seg || null;
        g.cover = card.id;
      });
      // Check every linked branch, including siblings. Never promote an unselected child.
      const checked = new Set();
      function check(g) {
        if (checked.has(g.id)) return;
        checked.add(g.id);
        const parent = g.after && M.seg(s, g.after);
        if (parent) check(parent);
        const card = M.cover(s, g);
        if ((g.after && !parent?.cover) || (card && (card.parent || null) !== (parent?.cover || null))) {
          g.cover = null;
          delete g.job;
        }
      }
      M.segments(s).forEach(check);
      return chain;
    },
    // Prepare a single, reversible cast edit without touching the prompt or the library.
    castPlan(s,g,source,mode) {
      const replace=mode==="replace", pinned=mode==="pinned";
      const blocked=!!DT.data.workflows?.find(w=>w.id===s.workflow)?.noRefs;
      const refs={}, removed=[], added=[], changes=[];
      const counts={duplicate:0,missing:0,full:0,unsupported:0};
      let total=0;
      for(const [kind,max,tag] of [["image",9,"Picture"],["audio",3,"Audio"],["video",3,"Video"]]){
        const before=g.refs[kind], next=refs[kind]=replace?[]:before.slice();
        const seen=new Set(next.map(r=>r.id));
        for(const r of source[kind]){
          if(pinned&&!r.pinned)continue;
          total++;
          if(blocked){counts.unsupported++;continue;}
          if(!replace&&seen.has(r.id)){counts.duplicate++;continue;}
          const it=DT.data.library[kind].find(item=>item.id===r.id);
          const invalidCut=!pinned&&kind==="audio"&&(
            !Number.isFinite(r.start??0)||(r.start??0)<0||
            (r.end!=null&&(!Number.isFinite(r.end)||r.end<=(r.start??0)))||
            (it?.dur>0&&((r.start??0)>=it.dur||(r.end??0)>it.dur+0.02)));
          if(!M.availableRef(kind,it)||invalidCut){counts.missing++;continue;}
          if(next.length>=max){counts.full++;continue;}
          const row=pinned?M.stageRef(g,kind,it):JSON.parse(JSON.stringify(r));
          next.push(row);seen.add(r.id);
          if(!before.some(x=>x.id===r.id))added.push([kind,row]);
        }
        if(replace)for(const row of before)if(!seen.has(row.id))removed.push([kind,row]);
        const used=new Set();
        for(const match of (g.prompt||"").matchAll(/<(Picture|Audio|Video)\s+(\d+)>/gi)){
          if(match[1].toLowerCase()!==tag.toLowerCase())continue;
          const n=Number(match[2]), old=before[n-1], now=next[n-1];
          if(used.has(n)||old?.id===now?.id)continue;
          used.add(n);
          changes.push({kind,tag:tag+" "+n,old,now});
        }
      }
      const invalid=counts.missing+counts.full+counts.unsupported;
      const same=Object.keys(refs).every(k=>JSON.stringify(refs[k])===JSON.stringify(g.refs[k]));
      return {refs,removed,added,changes,counts,total,same,allowed:!!total&&!blocked&&(!replace||!invalid)&&!same};
    },

    validateMotion(s, videos, roles) {
      const d=s.rules?.duration;
      if(d && (d.kind!=="video" || d.slot!==1))throw Error("全剧时长已覆盖，请先在生成设置中改为跟随 Video 1 或关闭时长覆盖。");
      if(!videos.length)throw Error("请选择动作视频");
      if(M.segments(s).length+videos.length>500)throw Error("创建后超过 500 段，请减少视频数量");
      if(roles.length>9)throw Error("最多选择 9 张主体角色图");
      if(roles.some(it=>!M.availableRef("image",it)))throw Error("角色参考图不可用");
      if(new Set(videos.map(it=>it.id)).size!==videos.length)throw Error("视频重复，请重新选择");
      for(const it of videos){
        if(!it.id || !M.availableRef("video",it) || !(it.dur>=0.2 && it.dur<=150))
          throw Error((it.name||"视频")+" 无法读取或时长超限，请在明细中取消选择");
      }
    },
    relationPlan(s,chain,scope=null){
      const all=M.segments(s),changes=[],clear=[],affected=new Set();
      const parents=new Map(),children=new Map();
      for(const [i,g] of all.entries()){
        const prev=all[i-1]?.id,old=g.after||null;
        const keep=scope&&(!scope.has(g.id)||(chain&&!scope.has(prev)));
        const after=keep?old:chain&&i?prev:null;
        if(old!==after){changes.push({id:g.id,after});affected.add(g.id)}
        parents.set(g.id,after);
        if(after){
          if(!children.has(after))children.set(after,[]);
          children.get(after).push(g.id);
        }
      }
      // Custom links can run against display order. Only new edges can create a cycle.
      const checked=new Set();
      let cycle=false,blocked=false;
      for(const change of changes){
        const path=new Set();
        let id=change.id;
        while(id&&!checked.has(id)){
          if(path.has(id)){cycle=true;break}
          path.add(id);id=parents.get(id);
        }
        for(const seen of path)checked.add(seen);
      }
      // Set iteration visits newly discovered descendants too, including empty shots.
      for(const id of affected)for(const child of children.get(id)||[])affected.add(child);
      for(const g of all)if(affected.has(g.id)){
        if(g.cover)clear.push(g.id);
        if(["queued","running"].includes(g.job))blocked=true;
      }
      return {changes,clear,blocked,cycle,signature:JSON.stringify([s.workflow,all.map(g=>[g.id,g.after,g.cover,g.job])])};
    },

    motionScene(s, videos, roles, prompt,chain=false) {
      M.validateMotion(s,videos,roles);
      const segments=videos.map(it=>{
        return {id:DT.u.uid("s"),title:Array.from(it.name||"").slice(0,80).join(""),after:null,cover:null,
          seconds:it.dur,follow:true,settings:{},steps:null,notes:"",prompt,
          refs:{image:roles.map(x=>({id:x.id,purpose:"角色"})),audio:[],
            video:[{id:it.id,purpose:"动作 / 运镜参考",audio:false}]},loras:{first:[],second:[]}};
      });
      if(chain)segments.forEach((g,i)=>{if(i)g.after=segments[i-1].id});
      return {id:DT.u.uid("sc"),title:"动作迁移",segments};
    },

    newSegment(s, sceneId, afterId, { copy = false, blank = false, report = null } = {}) {
      const sc = s.acts.flatMap((a) => a.scenes).find((x) => x.id === sceneId);
      const prev = blank ? null : afterId ? M.seg(s, afterId) : sc.segments[sc.segments.length - 1];
      const g = { id: "s" + Math.random().toString(36).slice(2, 8), title: "", after: prev ? prev.id : null, cover: null,
        seconds: prev ? prev.seconds : s.defaults.seconds, settings: {}, steps: null, notes: "", prompt: "",
        refs: { image: [], audio: [], video: [] },
        loras: prev ? JSON.parse(JSON.stringify(prev.loras)) : { first: [], second: [] } };
      if(g.after && prev?.baseModel) g.baseModel=prev.baseModel;
      if (!copy && g.after) {
        M.replacePicture(g.settings, {...s.defaults,...prev.settings});
        const ref = {};
        for (const key of ["megapixels", "resampling", "upscale"])
          if (prev.refSize?.[key] != null) ref[key] = prev.refSize[key];
        if (Object.keys(ref).length) g.refSize = ref;
      }
      const at = prev && sc.segments.includes(prev) ? sc.segments.indexOf(prev) + 1 : sc.segments.length;
      sc.segments.splice(at, 0, g);
      if (!copy && !blank) {
        const plan=M.castPlan(s,g,M.bench(s),"pinned");
        Object.assign(g.refs,plan.refs);
        if(report)Object.assign(report,plan.counts,{added:plan.added.length});
      }
      // Re-thread a segment that used to follow prev, but only while it has no cards: a follower with
      // cards keeps its source, so inserting never detaches work that already exists (§2.1).
      const follower = M.segments(s).find((x) => x !== g && x.after === g.after && prev && x.after === prev.id);
      if (follower && !s.cards.some((c) => c.seg === follower.id)) follower.after = g.id;
      return g;
    },
    progress(s) {
      const segs = M.segments(s);
      return { total: segs.length, final: segs.filter((g) => M.status(s, g) === "final").length, draft: segs.filter((g) => M.status(s, g) === "draft").length };
    },
  };
  DT.model = M;
  if (typeof module !== "undefined") module.exports = M;
})(typeof window !== "undefined" ? window : globalThis);
