// Live data (plan §10.3 F1–F6). The views keep working on the in-memory series shape;
// this file converts it to and from the director board, autosaves by diffing what would
// be sent, follows the runner over ComfyUI's WebSocket and loads the shared libraries.
window.DT = window.DT || {};
(() => {
  const DT = window.DT, api = DT.api;
  const live = /^\/(?:api\/)?amiaomiao_h3\/director\/app(?:\/|$)/.test(location.pathname) && !/[?&]demo=1\b/.test(location.search);
  DT.live = live;

  // Toolbox purpose codes, same order as DT.editor.PURPOSES (refs/core.py PURPOSES).
  const CODES = {
    image: ["", "subject.character", "subject.object", "subject.scene", "subject.costume", "frame.first", "frame.key", "frame.last", "layout", "style"],
    audio: ["", "voice", "speech_reuse", "reuse", "ambience", "music"],
    video: ["", "edit_source", "continuation", "motion", "subject.character", "style"],
  };
  const purposeLabel = (kind, code) => DT.editor.PURPOSES[kind][Math.max(0, CODES[kind].indexOf(code || ""))];
  const purposeCode = (kind, label) => CODES[kind][Math.max(0, DT.editor.PURPOSES[kind].indexOf(label))];
  const KINDS = [["image", "images"], ["audio", "audios"], ["video", "videos"]];
  const DEF = { seconds: 6, ratio: "16:9", orientation: "竖", megapixels: 0.9, upscale: 1.5 };
  const ACTION = { draft: "出草稿", full: "直接出精修", refine: "精修" };
  const PENDING = ["waiting", "submitting", "queued", "running", "unconfirmed"];
  const emptyRefs = () => ({ image: [], audio: [], video: [] });
  const stem = (f) => String(f || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
  const cur = () => DT.model.series();

  // ---------- shared reference library (images / audio presets, video pools) ----------
  // Rows saved before M4.3 retain their path key. A versioned card may share its file.
  const assetId = e => /^dt43-[a-f0-9]{56}$/.test(e.card_id || e.id) ? (e.card_id || e.id) : "";
  const fileKey = (e) => assetId(e) || `${e.type || "input"}/${e.subfolder || ""}/${e.filename}`;
  const videoKey = (e) => `v:${e.source || "segments"}:${e.project}:${e.key || "#" + e.segment_id}`;
  const presets = { image: null, audio: null }; // { revision, entries } of the open series' project

  function itemFromEntry(kind, e) {
    const it = { id: fileKey(e), name: e.label || stem(e.filename), purpose: purposeLabel(kind, e.purpose), note: e.note || "", source: e.source || "", entry: e };
    return kind === "image" ? { ...it, src: api.thumb(e), full: api.view(e) } : { ...it, src: api.view(e), dur: null };
  }
  function itemFromVideo(project, v, source) {
    const up = source === "uploads";
    const key = up ? v.storage_name || "" : v.uid ? `uid:${v.uid}` : `${v.dir || ""}|${v.saved_at || ""}`;
    const entry = { source, project, segment_id: v.segment_id, key, max_side: 0 };
    return { id: videoKey(entry), renamed: !!v.display_name, name: v.display_name || (up ? stem(v.original_name) : v.tag) || `#${v.segment_id}`,
      src: api.route(up ? v.video_url : v.mp4_url) || "", poster: api.route(up ? v.cover_url : v.thumbnail_url) || "",
      dur: +v.duration_sec || (v.frames ? v.frames / (v.fps || 24) : 0), pool: up ? "投放池" : "裁切池",
      spec: [v.width && v.height ? v.width+"×"+v.height : "", v.fps ? v.fps+" fps" : ""].filter(Boolean).join(" · "),
      hasAudio: v.has_audio == null ? null : !!v.has_audio, purpose: "未设置", note: "", entry };
  }
  // A reference saved on a card or segment whose file is no longer in the library.
  function itemFromRow(kind, row) {
    if (kind !== "video") return { ...itemFromEntry(kind, { card_id:assetId(row), filename: row.filename, subfolder: row.subfolder || "", type: row.type || "input", label: row.name, purpose: row.purpose, note: row.note }), orphan: true };
    const entry = { source: row.source || "segments", project: row.project, segment_id: row.segment_id, key: row.key || "", max_side: row.max_side || 0 };
    const f = row.file || row.director_file;
    return { id: videoKey(entry), name: row.name || `视频 #${row.segment_id}`, src: f ? api.view(f) : "", poster: "", dur: 0,
      pool: entry.source === "uploads" ? "投放池" : "裁切池", hasAudio: !!row.use_audio, purpose: purposeLabel(kind, row.purpose), note: row.note || "", entry, orphan: true, missingPool: true };
  }
  function ensureItem(kind, row, historical = false) {
    const list = DT.data.library[kind], id = kind === "video" ? videoKey(row) : fileKey(row);
    let it = list.find((x) => x.id === id);
    // Older video references carry no key; the pool number is the best match.
    if (!it && kind === "video" && !row.key) it = list.find((x) => x.entry.source === (row.source || "segments") && x.entry.project === row.project && x.entry.segment_id === row.segment_id);
    if (!it) { it = itemFromRow(kind, row); list.push(it); }
    else if (!historical && kind === "video" && row.name && !it.renamed) it.name = row.name;
    return it;
  }

  // `keep` is the open series when its reference project changes: what its segments and cards
  // already use stays resolvable, otherwise the next save would drop those references.
  async function readKind(project,kind) {
    if(kind!=="video"){
      const r=await api.refs(kind,project);
      return (r.references||[]).map(e=>itemFromEntry(kind,e));
    }
    const [up,seg]=await Promise.all([api.uploads(project),api.segments(project)]);
    return [...(up?.videos||[]).filter(v=>!v.missing_file).map(v=>itemFromVideo(project,v,"uploads")),
      ...(seg?.segments||[]).map(v=>itemFromVideo(project,v,"segments"))];
  }
  async function readLibrary(project) {
    const safe = (p) => p.catch(() => null);
    const [img, aud, up, seg] = await Promise.all([safe(api.refs("image", project)), safe(api.refs("audio", project)), safe(api.uploads(project)), safe(api.segments(project))]);
    const preset = (r) => ({ revision: r?.revision ?? null, entries: r?.references || [] });
    const image = preset(img), audio = preset(aud);
    return { image, audio, failed: !img && !aud && !up && !seg, items: {
      image: image.entries.map((e) => itemFromEntry("image", e)),
      audio: audio.entries.map((e) => itemFromEntry("audio", e)),
      video: [...(up?.videos || []).filter((v) => !v.missing_file).map((v) => itemFromVideo(project, v, "uploads")),
        ...(seg?.segments || []).map((v) => itemFromVideo(project, v, "segments"))],
    } };
  }
  async function loadLibrary(project, keep, loaded) {
    const owner = cur();
    const { image, audio, failed, items } = loaded || await readLibrary(project);
    if (cur() !== owner) return;
    if (failed && keep) throw new Error("参考素材项目暂时无法读取");

    const old = DT.data.library, next = Object.fromEntries(KINDS.map(([kind]) => [kind, items[kind].slice()]));
    if (keep && old) {
      const lists = [keep.castBench, ...DT.model.segments(keep).flatMap((g) => [g.refs, g.bench]), ...keep.cards.map((c) => c.refs)];
      for (const [kind] of KINDS) {
        const used = new Set(lists.flatMap((refs) => (refs?.[kind] || []).map((r) => r.id)));
        const retained = (old[kind] || []).filter(it => used.has(it.id) && !next[kind].some(x => x.id === it.id));
        if (kind !== "video") {
          next[kind].push(...retained.map(it => ({ ...it, orphan: true })));
          continue;
        }
        // Keep references but revalidate playback URLs against their source pools.
        const foreign = new Set(retained.map(it => it.entry?.project).filter(name => name && name !== project));
        const pools = await Promise.all([...foreign].map(name => readKind(name, "video").catch(() => [])));
        if (cur() !== owner || DT.data.library !== old) return;
        const current = new Map(pools.flat().map(it => [it.id, it]));
        for (const it of retained) {
          const fresh = current.get(it.id);
          next.video.push(fresh ? { ...fresh, orphan: true }
            : { ...it, orphan: true, missingPool: true, src: "", poster: "" });
        }
      }
    }
    presets.image = image; presets.audio = audio;
    DT.data.library = next;
    DT.data.libraryProject = project;
  }
  async function refreshReferenceProject(project,owner) {
    const valid=()=>cur()===owner && DT.data.libraryProject===project;
    if(!valid())throw Error("素材项目已切换");
    for(const k of ["image","audio"]){
      if(libTimers.has(JSON.stringify([project,k]))&&!await saveLibrary(k,true))
        throw Error("素材信息尚未保存，请重试");
      if(!valid())throw Error("素材项目已切换");
    }
    await loadLibrary(project,owner);
  }
  async function reloadLibrary() {
    if (!DT.data.libraryProject) return;
    try { await loadLibrary(DT.data.libraryProject, cur()); DT.desk?.render?.(); }
    catch (e) { DT.toast(e.message); }
  }

  const libTimers = new Map();
  // Names, notes and new files of images and audio belong to the shared library (plan §5.7).
  function saveLibrary(kind, now = false, p = presets[kind], project = DT.data.libraryProject, receipt = null) {
    const key = JSON.stringify([project, kind]);
    clearTimeout(libTimers.get(key));
    const run = async () => {
      libTimers.delete(key);
      try {
        const r = await api.saveRefs(kind, project, p.entries, p.revision, p.verification);
        p.revision = r.revision;
        if (receipt) Object.assign(receipt, r);
        return true;
      } catch (e) {
        DT.toast(e.status === 409 ? "素材库在别处更新过，已重新读取，请再改一次" : e.message);
        if (e.status === 409 && DT.data.libraryProject === project) await reloadLibrary();
        return false;
      }
    };
    if (now) return run();
    libTimers.set(key, setTimeout(run, 600));
  }
  // Picking an image/audio from another project collects it into this series' library (director-cast-workspace.md
  // 「素材从哪来」). The save copies the file into this project's folder (ref_presets._adopt_input_entries), so it
  // stays at hand after the dialog closes. Returns the item in this library; an already-collected one is reused.
  // Never infer equality from a basename or an old browser receipt.
  function collectedItem(kind, found, fromProject) {
    return DT.data.library[kind].find(it => !it.orphan && it.id === found.id &&
      (!live || kind === "video" || fromProject === DT.data.libraryProject));
  }
  const imports = new Set();
  async function importCard(kind, project, source, file, extra={}) {
    const owner=cur(), preset=presets[kind], library=DT.data.library;
    const current=()=>cur()===owner && project===DT.data.libraryProject &&
      preset===presets[kind] && library===DT.data.library;
    if(!current() || !preset) throw Error("请重新打开素材库");
    if(imports.has(preset)) throw Error("同类素材正在保存，请稍后重试");
    imports.add(preset);
    try {
      const req={kind,project,revision:preset.revision,independent:extra.independent===true};
      if(source){
        const r=await api.refs(kind,source.project);
        const index=r.references.findIndex(x=>fileKey(x)===source.item.id);
        if(index<0)throw Error("来源已变化，请刷新素材库");
        Object.assign(req,{from_project:source.project,index,source_revision:r.revision});
        source.item=itemFromEntry(kind,r.references[index]);
      }else if(!globalThis.crypto?.subtle || file.size > 16*1024*1024){
        // Send a bounded-memory preflight to the same ComfyUI host.
        Object.assign(req,{size:file.size,filename:file.name});
      }else{
        const digest=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
        Object.assign(req,{size:file.size,filename:file.name,sha256:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,"0")).join("")});
      }
      if(!current())return null;
      const match=await api.matchAsset(req, !source && !req.sha256 ? file : null);
      if(!current())return null;
      if(match.revision!==preset.revision || !assetId(match))throw Error("素材库已变化，请刷新");
      const known=library[kind].find(it=>it.id===match.card_id&&!it.orphan);
      if(known)return known;
      const reuse=match.reuse==null?null:preset.entries[match.reuse];
      if(match.reuse!=null&&!reuse)throw Error("复用目标已变化，请刷新");
      if(reuse&&!extra.independent){
        const original=library[kind].find(it=>!it.orphan&&it.id===fileKey(reuse));
        if(!original)throw Error("复用目标已变化，请刷新");
        return original;
      }
      const location=reuse||source?.item.entry||await api.uploadMedia(kind,project,file);
      if(!current())return null;
      const e={filename:location.filename,subfolder:location.subfolder||"",type:location.type||"input",
        card_id:match.card_id,label:(extra.name||source?.item.name||stem(file.name)).slice(0,60)};
      if(source){
        e.source=source.project;
        for(const k of ["note","purpose","start","duration"])if(source.item.entry[k]!=null)e[k]=source.item.entry[k];
      }
      if(extra.purpose)e.purpose=purposeCode(kind,extra.purpose);
      if(req.revision!==preset.revision)throw Error("素材库已变化，请重试");
      const receipt={};
      const pending={revision:req.revision,entries:[...preset.entries,e],verification:match.verification};
      if(!await saveLibrary(kind,true,pending,project,receipt))throw Error("素材未能保存，请重试");
      if(!current())return null;
      const stored=receipt.entries?.find(row=>row.card_id===match.card_id);
      if(!stored)throw Error("素材未写入，请核对素材库");
      preset.revision=receipt.revision;
      preset.entries.push(stored);
      const it=itemFromEntry(kind,stored);
      library[kind].push(it);
      return it;
    }finally{imports.delete(preset)}
  }
  async function collectItem(kind, found, fromProject) {
    if(kind==="video"||!found?.entry)return null;
    if(!live)return collectedItem(kind,found,fromProject)||found;
    return importCard(kind,DT.data.libraryProject,{project:fromProject,item:found},null);
  }
  async function renameItem(kind, it, name) {
    if (kind === "video") await api.renameVideo(it.entry, name);
    it.name = name; it.renamed = true;
    if (kind !== "video" && it.entry && !it.orphan) { it.entry.label = name; saveLibrary(kind); }
    touch();
  }
  function noteItem(kind, it, note) {
    it.note = note;
    if (kind !== "video" && it.entry && !it.orphan) { it.entry.note = note; saveLibrary(kind); }
    touch();
  }
  async function editLibrary(project, kind, ids, patch, remove = false, impact) {
    const local = project === DT.data.libraryProject, owner = cur();
    if (kind === "video") {
      if (remove || !patch.name || ids.length !== 1) throw new Error("视频素材在投放池或裁切池管理");
      const lookup = local ? DT.data.library : (await readLibrary(project)).items;
      const it = lookup.video.find((x) => x.id === ids[0]);
      if (!it) throw new Error("视频已不在这个项目");
      await api.renameVideo(it.entry, patch.name);
      const active = local && cur() === owner && DT.data.libraryProject === project && DT.data.library.video.find((x) => x.id === it.id);
      if (active) { active.name = patch.name; active.renamed = true; }
    } else {
      if (local && libTimers.has(JSON.stringify([project, kind]))) await saveLibrary(kind, true);
      const r = await api.refs(kind, project);
      if (remove && (!impact?.review || impact.revision !== r.revision))
        throw new Error("素材库已变化，请刷新后重新核对引用");
      const entries = r.references || [], selected = new Set(ids);
      if (!ids.every((id) => entries.some((e) => fileKey(e) === id))) throw new Error("有素材已不在项目，请重新打开项目");
      const next = remove ? entries.filter((e) => !selected.has(fileKey(e))) : entries.map((e) => {
        if (!selected.has(fileKey(e))) return e;
        return { ...e, ...(patch.name === undefined ? {} : { label: patch.name }),
          ...(patch.purpose === undefined ? {} : { purpose: purposeCode(kind, patch.purpose) }),
          ...(patch.note === undefined ? {} : { note: patch.note }) };
      });
      if (remove) await api.referenceChange({ action: "detach", project, kind, ids, keepers:impact.keepers, review: impact.review });
      else await api.saveRefs(kind, project, next, r.revision);
      if (local && cur() === owner && DT.data.libraryProject === project) for (const it of DT.data.library[kind].filter((x) => selected.has(x.id))) {
        if (remove) it.orphan = true; else Object.assign(it, patch);
      }
    }
    const after = await readLibrary(project);
    if (local && cur() === owner && DT.data.libraryProject === project) await loadLibrary(project, owner, after);
    touch();
    return after.items;
  }
  // Upload files into the series' library; returns the new items in order.
  async function addFiles(kind, files, extra = {}) {
    const project = DT.data.libraryProject, out = [];
    const library = DT.data.library, preset = presets[kind], owner = cur();
    for (const f of files) {
      try {
        if (kind === "video") {
          const active = () => cur() === owner && DT.data.library === library && DT.data.libraryProject === project;
          if (!active()) return [];
          const rec = await api.uploadVideo(project, f);
          if (!active()) return [];
          // Import returns storage metadata. The pool list supplies the playable URLs.
          let video = rec;
          if (!rec.video_url || !rec.cover_url) {
            const pool = await api.uploads(project).catch(() => null);
            if (!active()) return [];
            const match = pool?.videos?.find(v => rec.storage_name
              ? v.storage_name === rec.storage_name
              : rec.segment_id != null && v.segment_id === rec.segment_id);
            if (match) video = { ...rec, ...match };
          }
          if (!video.video_url || video.missing_file) {
            DT.toast("视频已上传，暂未取得播放地址，请重新打开投放池核对");
            continue;
          }
          const it = itemFromVideo(project, video, "uploads");
          const existing = library.video.find(x => x.id === it.id);
          if (existing) {
            Object.assign(existing, it, { missingPool: false, orphan: false });
          } else library.video.push(it);
          out.push(existing || it);
        } else {
          if(cur()!==owner||DT.data.library!==library)break;
          const it=await importCard(kind,project,null,f,extra);
          if(it&&!out.includes(it))out.push(it);
        }
      } catch (e) { DT.toast(e.message); }
    }
    return cur() === owner && DT.data.library === library ? out : [];
  }
  const durations = new Map();
  function audioDuration(it) {
    if (it.dur || !it.src) return Promise.resolve(it.dur || 0);
    if (!durations.has(it.id)) durations.set(it.id, new Promise((res) => {
      const a = new Audio(); a.preload = "metadata";
      a.onloadedmetadata = () => { it.dur = Math.round(a.duration * 100) / 100 || 0; res(it.dur); };
      a.onerror = () => res(0); a.src = it.src;
    }));
    return durations.get(it.id);
  }

  // ---------- reference document <-> segment refs ----------
  // 候场 (director-cast-stage.md) lives in the same references document as parked rows (`skip: true`):
  // the ReferenceHub already ignores them for slots, labels and limits, so generation stays byte-identical.
  // refsFromDoc(doc) → on-stage refs; benchFromDoc(doc) → the parked ones.
  function benchFromDoc(doc) {
    const out = emptyRefs();
    if (!doc) return out;
    for (const [kind, key] of KINDS) for (const row of doc[key] || []) {
      if (!row.skip) continue;
      const it = ensureItem(kind, row), purpose = purposeLabel(kind, row.purpose);
      if (out[kind].some((r) => r.id === it.id)) continue;
      if (kind === "image") out.image.push({ id: it.id, purpose, ...(row.crop ? {crop:{...row.crop}} : {}) });
      else if (kind === "video") out.video.push({ id: it.id, purpose, audio: !!row.use_audio });
      else { const start = +row.start || 0, d = +row.duration || 0; out.audio.push({ id: it.id, purpose, start, end: d > 0 ? Math.round((start + d) * 100) / 100 : null }); }
    }
    return out;
  }
  function refsFromDoc(doc, historical = false) {
    const out = emptyRefs();
    if (!doc) return out;
    for (const [kind, key] of KINDS) for (const row of doc[key] || []) {
      if (row.skip) continue;
      const it = ensureItem(kind, row, historical), purpose = purposeLabel(kind, row.purpose);
      if (kind === "image") out.image.push({ id: it.id, purpose, ...(row.crop ? {crop:{...row.crop}} : {}) });
      else if (kind === "video") out.video.push({ id: it.id, purpose, audio: !!row.use_audio });
      else { const start = +row.start || 0, d = +row.duration || 0; out.audio.push({ id: it.id, purpose, start, end: d > 0 ? Math.round((start + d) * 100) / 100 : null }); }
    }
    return out;
  }
  function docFromRefs(refs, bench, shared = false, library=DT.data.library) {
    const doc = { version: 1, images: [], audios: [], videos: [] };
    let n = 0;
    const rows = (kind) => {
      const active = refs[kind], parked = (bench?.[kind] || []).filter((r) => !active.some((x) => x.id === r.id));
      return [...active.map((r) => [r, false]), ...(shared ? parked : parked.slice(active.length - 64)).map((r) => [r, true])];
    };
    for (const [kind, key] of KINDS) for (const [r, parked] of rows(kind)) {
      const it = library[kind].find((x) => x.id === r.id);
      if (!it) continue;
      const row = { id: `${kind}-${++n}`, name: String(it.name || "").slice(0, 60), purpose: purposeCode(kind, r.purpose), note: String(it.note || "").slice(0, 400), skip: parked };
      if (kind !== "video" && assetId(it.entry)) row.id = it.entry.card_id;
      if (parked && r.pinned) row.pinned = true;
      if (kind === "video") Object.assign(row, { source: it.entry.source, project: it.entry.project, segment_id: it.entry.segment_id, key: it.entry.key || "", max_side: it.entry.max_side || 0, use_audio: !!r.audio });
      else Object.assign(row, { filename: it.entry.filename, subfolder: it.entry.subfolder || "", type: it.entry.type || "input" });
      if (kind === "image" && r.crop) row.crop = {...r.crop};
      if (kind === "audio") { const st = +r.start || 0; Object.assign(row, { start: st, duration: r.end == null ? 0 : Math.max(0, Math.round((r.end - st) * 100) / 100) }); }
      doc[key].push(row);
    }
    return n ? doc : null;
  }

  // ---------- board <-> series ----------
  const lorasFrom = (l) => ({ first: (l?.first || []).map((x) => ({ lora: x.lora, strength: x.strength, ...(x.on === false ? { off: true } : {}) })),
    second: (l?.second || []).map((x) => ({ lora: x.lora, strength: x.strength, ...(x.on === false ? { off: true } : {}) })) });
  const lorasTo = (l) => ({ first: l.first.map((x) => ({ lora: x.lora, strength: x.strength, ...(x.off ? { on: false } : {}) })),
    second: l.second.map((x) => ({ lora: x.lora, strength: x.strength, ...(x.off ? { on: false } : {}) })) });
  function settingsFrom(o) {
    const out = {};
    for (const k of ["seconds", "ratio", "orientation", "megapixels", "upscale", "context_length", "audio_context_length", "enable_audio_context"]) if (o[k] !== undefined && o[k] !== null) out[k] = o[k];
    if (o.custom_width && o.custom_height) out.custom = [o.custom_width, o.custom_height];
    return out;
  }
  function settingsTo(set, all) {
    const out = {};
    for (const k of ["ratio", "orientation", "megapixels", "upscale", "context_length", "audio_context_length", "enable_audio_context"]) if (set[k] !== undefined) out[k] = set[k];
    if (all.ratio === "自定义" && (set.ratio === "自定义" || set.custom)) { const c = set.custom || all.custom || [768, 1344]; out.custom_width = c[0]; out.custom_height = c[1]; }
    return out;
  }
  const workflow = (id) => DT.data.workflows.find((w) => w.id === id) || null;

  function cardFrom(cid, card, clip, prev) {
    const stage = clip ? (clip.clip_stage === "draft" ? "draft" : "final") : card.stage === "final" ? "final" : "draft";
    const f = card.settings?.first || {}, sec = card.settings?.second || {}, plan2 = card.planned_second || {};
    const v = clip?.variants || {};
    const variantUrl = (name) => (v[name]?.has_video && v[name].video_file && clip.subfolder ? api.view({ filename: v[name].video_file, subfolder: clip.subfolder, type: "output" }) : null);
    const res = (name) => v[name]?.resolution || null;
    const created = card.created_at || (clip?.created_at ? Date.parse(clip.created_at.replace(" ", "T")) / 1000 : 0);
    const layers = (x) => x || { global: [], segment: [] };
    const c = {
      id: cid, takeNo: Number.isSafeInteger(card.take_no) && card.take_no > 0 ? card.take_no : null, imported: !!card.imported, seg: card.shot, parent: card.parent || null, stage, single: clip?.clip_stage === "single", at: created * 1000,
      img: api.route(clip?.thumbnail_url) || null, video: api.route(clip?.video_url) || null, draftVideo: stage === "final" ? variantUrl("一采") : null,
      filmSeconds: Number(v[stage==="final" && clip?.clip_stage!=="single" ? "二采" : "一采"]?.duration_seconds) || null,
      draftSkipped: card.draft_video_skipped === true,
      draftOrigin: card.draft_origin || clip?.draft_origin || cid,
      canRefineAgain: !!clip?.can_refine_again && !card.imported,
      times: card.took || {}, submitted: card.submitted_seeds || {},
      requested: card.submitted_settings || {},
      revision: JSON.stringify([clip?.stage_revision, card.registered_jobs, card.took]),
      took: Math.round(Object.values(card.took || {}).reduce((a, b) => a + b, 0)), seed: card.seed ?? clip?.seed ?? "–",
      baseModel:f.base_model||sec.base_model, steps: [f.steps ?? "–", sec.steps ?? plan2.steps ?? "–"], workflow: f.template_id || sec.template_id || null, workflowName: f.template || sec.template || "",
      turbo: f.turbo || sec.turbo || null, refSize: f.ref_size || sec.ref_size || null, size1: res("一采"), size2: stage === "final" ? res("二采") : null, frames: v["一采"]?.frames || v["二采"]?.frames || null,
      loras: lorasFrom({ first: layers(f.loras).segment, second: layers(sec.loras || plan2.loras).segment }),
      gloras: lorasFrom({ first: layers(f.loras).global, second: layers(sec.loras || plan2.loras).global }),
      // Not in this board response is not proof of deletion; ensureRecord() asks again (R2.1).
      missing: false, unseen: !clip, prompt: "", refs: emptyRefs(), _rec: false,
    };
    // A finished record does not change unless the card was refined in between.
    if (prev && prev._rec && prev.stage === stage && prev.revision === c.revision) Object.assign(c, {
      baseModel:c.baseModel||prev.baseModel, prompt: prev.prompt, refs: prev.refs, gen: prev.gen, videoStats: prev.videoStats, history: prev.history,
      seed: prev.seed, _rec: true });
    if (prev && prev.missing && !clip) c.missing = true;
    return c;
  }
  function cardsFrom(board, clips, prevCards = []) {
    const ids = new Set(board.shots.map((s) => s.id)), prev = new Map(prevCards.map((c) => [c.id, c]));
    return Object.entries(board.cards || {}).filter(([, c]) => ids.has(c.shot)).map(([cid, c]) => cardFrom(cid, c, clips[cid], prev.get(cid)));
  }

  function seriesFrom(board, clips, prev) {
    const wf = workflow(board.template), wfSteps = wf?.steps || [6, 4];
    const workflowDefaults = settingsFrom(wf?.settings || {});
    for (const k of DT.model.contextKeys) delete workflowDefaults[k];
    const defaults = { ...DEF, ...workflowDefaults, ...settingsFrom(board.defaults || {}) };
    if (board.defaults?.base_model) defaults.baseModel=board.defaults.base_model;
    for(const key of ["keep_video_refs","release_text_encoder"])
      if(typeof board.defaults?.[key]==="boolean")defaults[key]=board.defaults[key];
    if (["idle","keep"].includes(board.defaults?.cleanup)) defaults.cleanup=board.defaults.cleanup;
    if (board.defaults?.skip_draft_decode === true) defaults.skipDraftDecode = true;
    const fold = new Map(prev ? prev.acts.flatMap((a) => [[a.id, a.folded], ...a.scenes.map((sc) => [sc.id, sc.folded])]) : []);
    const s = {
      id: board.id, title: board.title, project: board.project, workflow: board.template || null, refProject: board.ref_project || board.project,
      cover: board.cover || null, created: (board.created_at || board.updated_at) * 1000, edited: board.updated_at * 1000,
      creationMode:board.creation_mode||"normal", rules: { ...board.global_rules, ...(board.global_rules?.picture ? {picture:settingsFrom(board.global_rules.picture)} : {}) },
      defaults, globalLoras: lorasFrom(board.loras), ...(board.turbo ? { turbo: board.turbo } : {}),
      acts: [], cards: [], ui: { seg: prev?.ui.seg || board.last_shot || board.shots[0]?.id || null }, _rev: board.edit_revision ?? board.revision,
    };
    const scenes = new Map(board.scenes.map((sc) => [sc.id, { id: sc.id, title: sc.title, folded: !!fold.get(sc.id), segments: [] }]));
    for (const shot of board.shots) {
      const g = { id: shot.id, title: shot.title, after: shot.after, cover: shot.take, prompt: shot.prompt, notes: shot.note || "",
        seconds: shot.seconds ?? defaults.seconds, localSeconds: shot.duration_override, settings: {}, follow: !!shot.follow_reference, lang: shot.lang || "auto",
        steps: shot.steps && (shot.steps.first || shot.steps.second) ? [shot.steps.first ?? wfSteps[0], shot.steps.second ?? wfSteps[1]] : null,
        refs: refsFromDoc(shot.references), bench: benchFromDoc(shot.references), loras: lorasFrom(shot.loras) };
      Object.assign(g.settings, settingsFrom({ ratio: shot.ratio, orientation: shot.orientation, megapixels: shot.megapixels, upscale: shot.upscale, custom_width: shot.custom_width, custom_height: shot.custom_height }));
      // Explicit picture overrides must survive a round trip even when equal to defaults.
      for (const k of DT.model.contextKeys) if (shot[k] != null) g.settings[k] = shot[k];
      if (Number.isSafeInteger(shot.seed) && shot.seed >= 0) g.seed = shot.seed;
      if (shot.base_model) g.baseModel=shot.base_model;
      if(typeof shot.keep_video_refs==="boolean")g.keep_video_refs=shot.keep_video_refs;
      if (typeof shot.skip_draft_decode === "boolean") g.skipDraftDecode = shot.skip_draft_decode;
      if (shot.cast_layout && typeof shot.cast_layout === "object") g.castLayout = { ...shot.cast_layout };
      if (shot.ref_megapixels != null || typeof shot.ref_upscale === "boolean" || shot.ref_resampling) g.refSize = { megapixels: shot.ref_megapixels ?? null, upscale: typeof shot.ref_upscale === "boolean" ? shot.ref_upscale : null, resampling: shot.ref_resampling ?? null };
      scenes.get(shot.scene)?.segments.push(g);
    }
    s.acts = board.acts.map((a) => ({ id: a.id, title: a.title, folded: !!fold.get(a.id), scenes: board.scenes.filter((sc) => sc.act === a.id).map((sc) => scenes.get(sc.id)) }));
    s.castBench = emptyRefs();
    for (const doc of board.cast_bench ? [board.cast_bench] : board.shots.map((shot) => shot.references)) {
      for (const [kind, key] of KINDS) {
        const seen = new Set(s.castBench[kind].map((row) => row.id));
        for (const row of doc?.[key] || []) {
          if (!row.skip) continue;
          const id = ensureItem(kind, row).id;
          if (seen.has(id)) continue;
          seen.add(id);
          s.castBench[kind].push({ id, pinned: !!board.cast_bench && row.pinned === true });
        }
      }
    }
    if (!DT.model.seg(s, s.ui.seg)) s.ui.seg = DT.model.segments(s)[0]?.id || null;
    s.cards = cardsFrom(board, clips, prev?.cards);
    return s;
  }

  function boardFrom(s,library=DT.data.library) {
    const turbo = DT.views.turboChanged(s) ? DT.views.turboOf(s) : null;
    return {
      title: s.title, project: s.project, template: s.workflow || "", ref_project: s.refProject || "", cover: s.cover || "",
      ...(s.creationMode==="motion"?{creation_mode:"motion"}:{}), global_rules: { ...s.rules, ...(s.rules?.picture ? {picture:settingsTo(s.rules.picture,s.rules.picture)} : {}) },
      cast_bench: docFromRefs(emptyRefs(), DT.model.bench(s), true) || {},
      turbo: turbo ? { lora: turbo.lora, strength: turbo.strength } : null,
      defaults: { seconds: s.defaults.seconds, ...settingsTo(s.defaults, s.defaults),
        ...(s.defaults.baseModel?{base_model:s.defaults.baseModel}:{}),
        ...Object.fromEntries(["keep_video_refs","release_text_encoder"].filter(k=>typeof s.defaults[k]==="boolean").map(k=>[k,s.defaults[k]])),
        ...(s.defaults.cleanup ? {cleanup:s.defaults.cleanup} : {}),
        ...(s.defaults.skipDraftDecode ? { skip_draft_decode: true } : {}) }, loras: lorasTo(s.globalLoras), last_shot: s.ui.seg,
      acts: s.acts.map((a) => ({ id: a.id, title: a.title })),
      scenes: s.acts.flatMap((a) => a.scenes.map((sc) => ({ id: sc.id, act: a.id, title: sc.title }))),
      shots: s.acts.flatMap((a) => a.scenes.flatMap((sc) => sc.segments.map((g) => {
        const all = { ...s.defaults, ...g.settings };
        const out = { id: g.id, title: g.title || "", scene: sc.id, prompt: g.prompt || "", note: g.notes || "", after: g.after || null, take: g.cover || null,
          seconds: g.seconds, ...(g.localSeconds!=null?{duration_override:g.localSeconds}:{}), follow_reference: !!g.follow, loras: lorasTo(g.loras), references: docFromRefs(g.refs, g.bench,false,library), ...settingsTo(g.settings, all) };
        if (g.steps) out.steps = { first: g.steps[0], second: g.steps[1] };
        if (g.lang && g.lang !== "auto") out.lang = g.lang;
        if (Number.isSafeInteger(g.seed) && g.seed >= 0) out.seed = g.seed;
        if (g.baseModel) out.base_model=g.baseModel;
        if(typeof g.keep_video_refs==="boolean")out.keep_video_refs=g.keep_video_refs;
        if (typeof g.skipDraftDecode === "boolean") out.skip_draft_decode = g.skipDraftDecode;
        if (g.refSize?.megapixels != null) out.ref_megapixels = g.refSize.megapixels;
        if (typeof g.refSize?.upscale === "boolean") out.ref_upscale = g.refSize.upscale;
        if (g.refSize?.resampling) out.ref_resampling = g.refSize.resampling;
        if (g.castLayout && Object.keys(g.castLayout).length) out.cast_layout = g.castLayout;
        return out;
      }))),
    };
  }

  // ---------- autosave (plan §7.7): diff what would be sent against what was last saved ----------
  let lastJSON = null, saving = null, timer = 0, clips = {};
  const snapshot = (s) => JSON.stringify(boardFrom(s));
  function indicator(state, msg) {
    const el = document.querySelector("#saved"); if (!el) return;
    el.classList.toggle("is-dirty", state === "dirty");
    el.classList.toggle("is-error", state === "error");
    el.dataset.tip = state === "error" ? `保存失败：${msg} · 点击重试` : "已保存";
    el.querySelector(".tb-label").textContent = state === "error" ? "保存失败" : "已保存";
    el.querySelector(".pi").className = `pi ${state === "error" ? "pi-exclamation-circle" : "pi-check"}`;
  }
  function touch() {
    if (!live || !cur()) return;
    clearTimeout(timer);
    timer = setTimeout(() => { const s = cur(); if (s && lastJSON !== null && snapshot(s) !== lastJSON) save().catch(() => {}); }, 700);
  }
  function save() {
    if (saving) return saving.then(() => save());
    const s = cur(); if (!s || lastJSON === null) return Promise.resolve();
    const body = boardFrom(s), json = JSON.stringify(body);
    if (json === lastJSON) return Promise.resolve();
    indicator("dirty");
    saving = (async () => {
      try {
        const base_takes = Object.fromEntries(JSON.parse(lastJSON).shots.map((g) => [g.id, g.take]));
        const { board } = await api.saveBoard(s.id, { ...body, base_takes }, s._rev);
        if (cur() !== s) return;
        s._rev = board.edit_revision; lastJSON = json;
        if (cur() === s && snapshot(s) === json) adopt(s, board);
        indicator("saved");
      } catch (e) {
        if (e.status === 409) conflict(s); else indicator("error", e.message);
        throw e;
      } finally { saving = null; }
    })();
    return saving;
  }
  async function flush() {
    clearTimeout(timer);
    if (saving) await saving.catch(() => {});
    const s = cur();
    if (s && lastJSON !== null && snapshot(s) !== lastJSON) await save();
  }
  let conflictOpen = false;
  async function conflict(s) {
    indicator("error", "剧集在别的窗口里改过");
    if (conflictOpen) return;
    conflictOpen = true;
    const ok = await DT.confirm({ title: "剧集已在别的窗口里修改过", body: "这里还没保存的修改无法合并。刷新后会读取最新的剧集，这里未保存的修改会丢失。", ok: "刷新", icon: "pi-exclamation-triangle", tone: "warn" });
    conflictOpen = false;
    if (ok && cur() === s) await reload();
  }

  // Take covers, links and cards from the server without touching what the user is editing.
  function adopt(s, board) {
    const shots = new Map(board.shots.map((x) => [x.id, x]));
    let changed = false;
    for (const g of DT.model.segments(s)) {
      const x = shots.get(g.id); if (!x) continue;
      if (g.cover !== x.take || g.after !== x.after) { g.cover = x.take; g.after = x.after; changed = true; }
    }
    const known = new Set(s.cards.filter((c) => !c.virtual).map((c) => c.id));
    const fresh = Object.keys(board.cards || {}).filter((cid) => shots.has(board.cards[cid].shot));
    if (fresh.some((cid) => !clips[cid]) || fresh.length !== known.size || fresh.some((cid) => !known.has(cid))) { refreshBoard(); }
    else {
      s.cards = [...cardsFrom(board, clips, s.cards), ...s.cards.filter((c) => c.virtual)];
    }
    s.edited = board.updated_at * 1000;
    lastJSON = snapshot(s);
    applyJobs(s);
    if (changed) DT.desk.redraw();
  }

  let boardBusy = null;
  function refreshBoard() {
    if (boardBusy) { boardBusy.again = true; return boardBusy.p; }
    const s = cur(); if (!s || !live) return Promise.resolve();
    const state = { again: false };
    state.p = (async () => {
      try {
        await flush().catch(() => {});
        const r = await api.board(s.id, "board");
        if (cur() !== s) return;
        if (snapshot(s) !== lastJSON) { touch(); return; }
        if ((r.board.edit_revision ?? r.board.revision) !== s._rev) { await reload(r); DT.toast("已读取别的窗口里的修改"); return; }
        Object.assign(clips, r.clips);
        const keepUi = s.ui;
        Object.assign(s, { cards: [...cardsFrom(r.board, clips, s.cards)], edited: r.board.updated_at * 1000 });
        s.ui = keepUi;
        for (const g of DT.model.segments(s)) { const x = r.board.shots.find((y) => y.id === g.id); if (x) { g.cover = x.take; g.after = x.after; } }
        lastJSON = snapshot(s);
        applyJobs(s);
        DT.desk.redraw();
      } catch (e) { DT.toast(e.message); }
      finally { boardBusy = null; if (state.again) refreshBoard(); }
    })();
    boardBusy = state;
    return state.p;
  }

  // Replace the open series with the server copy (after a conflict, or on first open).
  async function reload(pre) {
    const s = cur(); if (!s) return;
    const r = pre || await api.board(s.id, "board");
    if (cur() !== s) return;
    clips = { ...r.clips };
    const next = seriesFrom(r.board, clips, s);
    DT.data.series = [next];
    lastJSON = snapshot(next);
    DT.history.back = []; DT.history.fwd = [];
    applyJobs(next);
    DT.desk.render();
    indicator("saved");
  }

  let openSequence = 0;
  async function open(id) {
    const sequence = ++openSequence;
    await flush().catch(() => {});
    const r = await api.board(id, "board");
    if (sequence !== openSequence) return null;
    const project = r.board.ref_project || r.board.project;
    const loaded = await readLibrary(project);
    const refs = [...(r.board.cast_bench?.videos || []), ...r.board.shots.flatMap((shot) => shot.references?.videos || [])].filter((row) => row.project && row.project !== project);
    const projects = [...new Set(refs.map((row) => row.project))];
    const external = await Promise.all(projects.map(async (name) => {
      const rows = refs.filter((row) => row.project === name);
      const [uploads, segments] = await Promise.all([
        rows.some((row) => row.source === "uploads") ? api.uploads(name).catch(() => null) : null,
        rows.some((row) => row.source !== "uploads") ? api.segments(name).catch(() => null) : null,
      ]);
      const items = [...(uploads?.videos || []).filter((v) => !v.missing_file).map((v) => itemFromVideo(name, v, "uploads")),
        ...(segments?.segments || []).map((v) => itemFromVideo(name, v, "segments"))];
      return rows.map((row) => items.find((it) => row.key ? it.id === videoKey(row)
        : it.entry.source === (row.source || "segments") && it.entry.segment_id === row.segment_id)).filter(Boolean);
    }));
    if (sequence !== openSequence) return null;
    await loadLibrary(project, null, loaded);
    if (sequence !== openSequence) return null;
    const library = DT.data.library.video;
    for (const it of external.flat()) if (!library.some((x) => x.id === it.id)) library.push({ ...it, orphan: true });
    clips = { ...r.clips };
    const s = seriesFrom(r.board, clips, null);
    DT.data.series = [s];
    // Current before the job fetch, so the jobs are applied to this series.
    ws.executing = null;
    resetPv(null);
    DT.model.current = s.id;
    lastJSON = snapshot(s);
    await refreshJobs(true);
    return sequence === openSequence ? s : null;
  }
  function close() {
    resetPv(null);
    const s = cur();
    const p = flush().catch(() => {});
    if (s) updateShelfRow(s);
    lastJSON = null; clips = {};
    return p;
  }
  function updateShelfRow(s) {
    const row = DT.data.shelf.find((b) => b.id === s.id); if (!row) return;
    const p = DT.model.progress(s), first = DT.model.segments(s).map((g) => DT.model.cover(s, g)).find(Boolean);
    Object.assign(row, { title: s.title, workflow: s.workflow, shots: p.total, finals: p.final, drafts: p.draft, edited: s.edited,
      cover: s.cover || first?.img || row.cover, titles: DT.model.segments(s).map((g) => g.title).filter(Boolean) });
  }

  // ---------- jobs ----------
  function mapJob(j) {
    const state = j.state === "running" ? "running" : PENDING.includes(j.state) ? "waiting" : j.state;
    const note = j.state === "unconfirmed" ? "待核对 · " + (j.error || "未确认结果")
      : j.checking && j.state === "queued" ? "正在核对原任务"
      : j.state === "failed" ? String(j.error || "").split("\n")[0]
      : j.state === "blocked" ? "前一段没有成功" : j.state === "cancelled" ? j.error || "已取消"
      : j.state === "done" && j.checking ? "已核对结果"
      : j.state === "done" && j.finished_at && j.started_at ? `用时 ${DT.u.mmss(j.finished_at - j.started_at)}`
      : state === "waiting" ? (j.depends_on?.length ? "等前一段完成" : j.phase === "submitting" || j.state === "queued" ? "即将开始" : "排队中") : "";
    return { id: j.id, series: j.board, seg: j.shot, label: j.label, action: ACTION[j.action] || j.action, state, note, raw: j };
  }
  // Running / queued segments, pending cards and the latest failure become UI state.
  // Projection only. Keep pending locks until the server confirms a terminal state.
  const recoveryByCard = new WeakMap();
  const recoveryCard = c => c?.pending ? recoveryByCard.get(c) : null;
  const recovery = (s,g) => g?.job !== "queued" ? null : DT.data.jobs.find(j =>
    j.series === s.id && j.seg === g.id && (j.raw?.state === "unconfirmed" ||
      (j.raw?.state === "queued" && j.raw.checking)));
  const recoveryLabel = j => j?.raw?.state === "unconfirmed" ? "待核对" : "核对中";
  function applyJobs(s) {
    if (!s) return;
    s.cards = s.cards.filter((c) => !c.virtual);
    s.cards.forEach(c => { c.pending = false; recoveryByCard.delete(c); });
    const segs = DT.model.segments(s);
    segs.forEach((g) => delete g.job);
    const mine = DT.data.jobs.filter((j) => j.series === s.id);
    for (const j of mine) {
      const g = DT.model.seg(s, j.seg), raw = j.raw;
      if (!g || !PENDING.includes(raw.state)) continue;
      g.job = raw.state === "running" || g.job === "running" ? "running" : "queued";
      const needsReview = raw.state === "unconfirmed" || (raw.state === "queued" && raw.checking);
      if (raw.action === "refine" && !raw.refine_again) {
        const c = DT.model.card(s, raw.refine_take || g.cover);
        if (c) {
          c.pending = true;
          if (needsReview) recoveryByCard.set(c,j);
        }
        continue;
      }
      s.cards.push({ id: `job:${j.id}`, jobId: j.id, seg: g.id, parent: DT.model.parentCard(s, g)?.id || null, stage: raw.action === "draft" ? "draft" : "final",
        pending: true, virtual: true, at: raw.created_at * 1000, seed: raw.seed ?? "–", img: null, video: null, prompt: "", refs: emptyRefs(), loras: { first: [], second: [] }, steps: ["–", "–"] });
      if (needsReview) recoveryByCard.set(s.cards.at(-1),j);
    }
    for (const g of segs) {
      const last = mine.filter((j) => j.seg === g.id && !PENDING.includes(j.raw.state) && j.raw.action !== "refine").sort((a, b) => (b.raw.finished_at || 0) - (a.raw.finished_at || 0))[0];
      const newest = Math.max(0, ...s.cards.filter((c) => c.seg === g.id && !c.virtual).map((c) => c.at));
      if (last && last.raw.state === "failed" && last.raw.finished_at * 1000 > newest && !g.job) {
        s.cards.push({ id: `job:${last.id}`, jobId: last.id, seg: g.id, parent: DT.model.parentCard(s, g)?.id || null, stage: "failed", virtual: true,
          error: last.raw.error || "生成失败。", at: last.raw.finished_at * 1000, seed: "–", img: null, video: null, prompt: "", refs: emptyRefs(), loras: { first: [], second: [] }, steps: ["–", "–"] });
      }
    }
  }
  let jobsBusy = null, pollT = 0;
  async function refreshJobs(quiet = false) {
    if (!live) return;
    if (jobsBusy) { jobsBusy.again = true; return jobsBusy.p; }
    const state = { again: false };
    state.p = (async () => {
      const s = cur();
      try {
        const r = await api.jobs(s?.id);
        if (cur() !== s) { state.again = true; return; }
        const before = new Map(DT.data.jobs.map((j) => [j.id, j.raw.state]));
        DT.data.paused = r.paused;
        DT.data.jobs = r.jobs.map(mapJob).reverse();
        const running = s && DT.data.jobs.find((j) => j.series === s.id && j.raw.state === "running");
        const active = running?.raw.prompt_id || null;
        if (active !== pv.promptId) resetPv(active);
        let finished = false;
        for (const j of DT.data.jobs) {
          const was = before.get(j.id);
          if (!was || was === j.raw.state || !PENDING.includes(was)) continue;
          if (j.raw.state === "done") finished = true;
          if (!quiet && s && j.series === s.id) announce(s, j);
        }
        if (s) { applyJobs(s); DT.desk.redrawStatus(); }
        if (finished) refreshBoard();
      } catch (e) { if (!quiet) DT.toast(e.message); }
      finally {
        jobsBusy = null;
        clearTimeout(pollT);
        // A connected socket does not guarantee delivery of the terminal event.
        if (DT.data.jobs.some((j) => PENDING.includes(j.raw.state))) {
          const active = DT.data.jobs.some((j) => PENDING.includes(j.raw.state) && j.raw.state !== "unconfirmed");
          pollT = setTimeout(() => refreshJobs(true), active ? (ws.open ? 5000 : 3000) : 30000);
        }
        if (state.again) refreshJobs(true);
      }
    })();
    jobsBusy = state;
    return state.p;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelFrame();
    else if (live && cur()) refreshJobs(true);
  });
  function announce(s, j) {
    const g = DT.model.seg(s, j.seg); if (!g) return;
    const no = DT.model.no(s, g), go = { label: "查看", run: () => DT.desk.selectSeg(g.id) };
    if (j.raw.state === "done") DT.toast(`第 ${no} 段 · ${j.raw.action === "draft" ? "草稿" : "精修"}完成`, { action: go });
    else if (j.raw.state === "failed") DT.toast(`第 ${no} 段生成失败：${j.note}`, { action: go, ms: 6000 });
  }

  // ---------- generation and line operations ----------
  async function run(fn) {
    try { await flush(); return await fn(); }
    catch (e) { if (e.status !== 409) DT.toast(e.message); return null; }
  }
  function enqueue(body) {
    const s = cur();
    return run(async () => {
      if (!s || cur() !== s) return null;
      let r;
      try { r = await api.enqueue({ ...body, board: s.id, revision: s._rev }); }
      catch (e) {
        if (e.status === 409 && cur() === s) conflict(s);
        throw e;
      }
      if (cur() !== s) return null;
      await refreshJobs(true);
      return cur() === s ? r : null;
    });
  }
  const jobOf = (s, segId, states) => DT.data.jobs.find((j) => j.series === s.id && j.seg === segId && states.includes(j.raw.state));
  async function cancelSeg(segId) {
    const s = cur(), j = jobOf(s, segId, ["running", "submitting", "queued", "waiting"]);
    if (!j) return;
    try { await api.cancel(j.id); DT.toast("已取消"); } catch (e) { DT.toast(e.message); }
    refreshJobs(true);
  }
  async function retryJob(jid) {
    try { await api.retry(jid); DT.toast("已按原提交配置重新排队"); } catch (e) { DT.toast(e.message); }
    refreshJobs(true);
  }
  const retrySeg = (segId) => { const j = DT.data.jobs.find((x) => x.series === cur().id && x.seg === segId && ["failed", "blocked", "cancelled"].includes(x.raw.state)); return j ? retryJob(j.id) : null; };
  async function line(cid, mode) {
    return run(async () => {
      const s = cur(), r = await api.line(s.id, cid, mode, s._rev);
      s._rev = r.board.edit_revision;
      for (const g of DT.model.segments(s)) { const x = r.board.shots.find((y) => y.id === g.id); if (x) { g.cover = x.take; g.after = x.after; } }
      s.cards = [...cardsFrom(r.board, clips, s.cards)];
      lastJSON = snapshot(s);
      await refreshJobs(true);
      return r;
    });
  }
  async function deleteCard(cid) {
    return run(async () => {
      const s = cur(), r = await api.deleteCard(s.id, cid, s._rev);
      s._rev = r.board.edit_revision; delete clips[cid];
      for (const g of DT.model.segments(s)) { const x = r.board.shots.find((y) => y.id === g.id); if (x) g.cover = x.take; }
      s.cards = [...cardsFrom(r.board, clips, s.cards)];
      lastJSON = snapshot(s);
      applyJobs(s);
      return r;
    });
  }
  async function ensureRecord(c) {
    const s = cur();
    if (!live || !s || c._rec || c.virtual || c.missing) return c;
    const current = () => cur() === s && DT.model.card(s, c.id) === c;
    if (!c._loading) c._loading = api.card(s.id, c.id).then((r) => {
      if (!current()) return;
      if(r.base_model)c.baseModel=r.base_model;
      c.prompt = r.prompt || "";
      c.refs = refsFromDoc(r.references, true);
      c.history = { inputs: r.references, skipped: r.skipped, seeds: r.stage_seeds || {},
        source: r.source_clip, digest: r.workflow_digest, comparison: r.comparison, execution: r.execution };
      const seed = r.stage_seeds?.["一采"] ?? r.actual_seed ?? c.seed;
      c.seed = Number.isSafeInteger(Number(seed)) ? Number(seed) : seed;
      c.times = r.took || c.times;
      c.submitted = r.submitted_seeds || c.submitted;
      c.requested = r.submitted_settings || c.requested;
      c.gen = r.generation || null;
      c.videoStats = r.video_stats || {};
      c._rec = true;
    }).catch((e) => {
      // Gone from the board listing and unreadable on its own: now it is really missing.
      if (!current()) return;
      if (e.code === "clip_missing") c.missing = true;
      else c._recError = e.message;
    }).finally(() => { c._loading = null; });
    await c._loading;
    return c;
  }

  // ---------- live progress (plan §5.16) over the runner's WebSocket ----------
  const ws = { executing: null, ended: null, sock: null, id: null, open: false, wait: 1000 };
  const pv = { promptId: null, pass: 0, mappedPass: 0, step: 0, total: 0, sigmas: [], deltas: [], avg: 0, url: null, mime: "", w: 0, h: 0, kj: false, kjFrame: false, still: null, stageAt: 0, node: null };
  // Only retain the newest encoded image. Step/ETA updates do not wait for the image budget.
  let queuedFrame = null, frameTimer = null, lastFrame = -Infinity;
  function cancelFrame() {
    if (frameTimer !== null) clearTimeout(frameTimer);
    queuedFrame = frameTimer = null;
    lastFrame = -Infinity;
  }
  function deliverFrame() {
    const frame = queuedFrame;
    frameTimer = queuedFrame = null;
    if (!frame || document.hidden || !liveJob()) return;
    lastFrame = performance.now();
    try { frame(); } catch (e) {
      if (e.name !== "InvalidCharacterError") throw e;
      return;
    }
    paint();
  }
  function scheduleFrame(frame) {
    if (document.hidden) return trace("后台跳过画面");
    queuedFrame = frame;
    if (frameTimer !== null) return;
    const fps = document.querySelector(".live-large") ? 12 : 8;
    const wait = lastFrame + 1000 / fps - performance.now();
    if (wait <= 0) deliverFrame();
    else frameTimer = setTimeout(deliverFrame, Math.ceil(wait));
  }
  addEventListener("pagehide", () => resetPv(null));
  function resetPv(promptId) {
    trace(promptId ? "绑定任务" : "清除预览");
    cancelFrame();
    if (pv.url) URL.revokeObjectURL(pv.url);
    if (pv.still && pv.still !== pv.url) URL.revokeObjectURL(pv.still);
    Object.assign(pv, { awaitingUpdate: false, staleFrame: false, promptId, pass: 0, mappedPass: 0, step: 0, total: 0, sigmas: [], deltas: [], avg: 0, url: null, mime: "", w: 0, h: 0, kj: false, kjFrame: false, still: null, stageAt: 0, node: null });
  }
  // Page-local metadata only. Never retain payloads, prompts, IDs or media.
  const trail = [];
  let generation = 0, retryTimer = null, deadline = null, connecting = false;
  function trace(event, node) {
    const key = typeof node === "string" && /^[0-9:]{1,32}$/.test(node) ? node : "";
    trail.push({ at: Date.now(), generation, event, node: key, step: pv.step, total: pv.total });
    if (trail.length > 80) trail.shift();
    if (document.querySelector("[data-live-debug][open]")) paint();
  }
  function diagnostics() {
    return { connected: ws.open, connecting, generation, events: trail.map(row => ({ ...row })) };
  }
  function retry(reason) {
    clearTimeout(deadline);
    connecting = false;
    ws.open = false;
    ws.sock = null;
    ws.executing = null;
    pv.awaitingUpdate = !!pv.promptId;
    pv.staleFrame = !!pv.url;
    pv.kjFrame = false;
    cancelFrame();
    trace(reason);
    paint();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, ws.wait);
    ws.wait = Math.min(5000, ws.wait * 2);
  }
  function reconnect() {
    if (!live || connecting) return;
    trace("手动重连");
    if (ws.sock) {
      // Wait for close before reusing the runner's client ID.
      connecting = true;
      const old = ws.sock;
      ws.open = false;
      paint();
      deadline = setTimeout(() => { if (ws.sock === old) retry("关闭超时"); }, 5000);
      old.close();
    } else connect();
  }
  async function connect() {
    if (!live || connecting || ws.sock) return;
    clearTimeout(retryTimer);
    connecting = true;
    const attempt = ++generation;
    trace("连接中");
    paint();
    deadline = setTimeout(() => {
      if (attempt !== generation || ws.open) return;
      const old = ws.sock;
      retry("连接超时");
      old?.close();
    }, 12000);
    let sock;
    try {
      const r = await api.runner();
      if (attempt !== generation || !connecting) return;
      if (!r.client_id) return retry("缺少连接标识");
      ws.id = r.client_id;
      DT.data.paused = r.paused;
      sock = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?clientId=${encodeURIComponent(ws.id)}`);
    } catch {
      if (attempt === generation && connecting) retry("连接失败");
      return;
    }
    ws.sock = sock;
    sock.binaryType = "arraybuffer";
    sock.onopen = () => {
      if (ws.sock !== sock) return;
      clearTimeout(deadline);
      connecting = false;
      ws.open = true;
      ws.wait = 1000;
      trace("已连接");
      paint();
      if (cur()) refreshJobs(true);
    };
    sock.onmessage = (e) => {
      if (ws.sock !== sock || !ws.open) return;
      if (e.data instanceof ArrayBuffer) return nativePreview(e.data);
      if (typeof e.data !== "string") return;
      let m; try { m = JSON.parse(e.data); } catch { return; } onEvent(m.type, m.data || {});
    };
    sock.onclose = () => {
      if (ws.sock !== sock) return;
      retry("连接断开");
      if (cur()) refreshJobs(true);
    };
  }
  addEventListener("online", () => { if (!ws.open) connect(); });
  addEventListener("pageshow", e => {
    if (!live || !e.persisted) return;
    if (!ws.open) connect();
    if (cur()) refreshJobs(true);
  });
  let jobsT = 0, boardT = 0;
  function onEvent(type, d) {
    if (type === "amiaomiao_h3/director/jobs") { clearTimeout(jobsT); jobsT = setTimeout(() => cur() && refreshJobs(), 250); return; }
    if (type === "amiaomiao_h3/clip_bin/changed") { if (cur() && d.project === cur().project) { clearTimeout(boardT); boardT = setTimeout(refreshBoard, 400); } return; }
    if (type === "execution_start" || type === "executing") {
      if (!d.prompt_id || !cur()) return;
      ws.executing = d.prompt_id;
      trace("执行节点", d.node);
      if (ws.ended === d.prompt_id) return;
      if (d.prompt_id !== pv.promptId) {
        if (!liveJob(d.prompt_id)) { cancelFrame(); return; }
        resetPv(d.prompt_id);
      }
      const phase = liveJob()?.raw.summary?.sampler_phases?.[d.node];
      if (phase && phase > pv.mappedPass) {
        pv.mappedPass = phase;
        if (phase !== pv.pass) { resetPass(phase); pv.kj = false; }
      }
      return;
    }
    if (["execution_success", "execution_interrupted", "execution_error"].includes(type) &&
        d.prompt_id && d.prompt_id === pv.promptId) {
      ws.ended = d.prompt_id;
      cancelFrame();
      if (cur()) refreshJobs();
      return;
    }
    if (type === "kj_preview_override") {
      trace("收到 KJ", d.node_id);
      return onPreview(d);
    }
    if (type === "progress" || type === "progress_state") {
      if (!pv.promptId || d.prompt_id !== pv.promptId || ws.ended === pv.promptId || !liveJob())
        return trace("忽略非本次进度");
      trace(type === "progress" ? "收到步数" : "收到节点状态", d.node);
    }
    if (type === "progress_state" && d.prompt_id && d.prompt_id === pv.promptId) {
      const phases = liveJob()?.raw.summary?.sampler_phases;
      for (const [node, state] of Object.entries(d.nodes || {})) {
        if (phases?.[node] && state?.value > 0 && state?.state === "running" && (!state.prompt_id || state.prompt_id === d.prompt_id))
          onEvent("progress", { prompt_id: d.prompt_id, node, value: state.value, max: state.max });
      }
      return;
    }
    if (type === "progress" && pv.promptId && d.prompt_id === pv.promptId && ws.ended !== pv.promptId && liveJob()) {
      if (!Number.isFinite(d.value) || !Number.isFinite(d.max) || d.value < 0 || d.max <= 0 || d.value > d.max) return;
      const samplers = liveJob()?.raw.summary?.sampler_phases;
      const phase = samplers?.[d.node];
      if (phase && phase < pv.mappedPass) return;
      if (phase) pv.mappedPass = phase;
      if (phase && phase !== pv.pass) {
        resetPass(phase);
        pv.kj = false;
      }
      if (!phase && Object.keys(samplers || {}).length) return trace("忽略非采样节点", d.node);
      if (phase && d.prompt_id === pv.promptId) ws.executing = d.prompt_id;
      if (pv.kj && (!phase || (pv.total && pv.total !== d.max))) return;
      if (!phase && (!pv.pass || (d.node && d.node !== pv.node) || d.value < pv.step)) resetPass(pv.pass + 1);
      if (phase && d.value < pv.step) return trace("忽略过期步数", d.node);
      pv.node = d.node;
      pv.awaitingUpdate = false;
      pv.step = d.value; pv.total = d.max; trace("更新步数", d.node); paint();
    }
  }
  function setPreview(blob, w = 0, h = 0) {
    pv.staleFrame = false;
    trace("预览帧就绪");
    const mime = blob.type, url = URL.createObjectURL(blob);
    if (pv.url && pv.url !== pv.still) URL.revokeObjectURL(pv.url);
    Object.assign(pv, { url, mime, w, h });
    if (mime.startsWith("image/")) {
      if (pv.still) URL.revokeObjectURL(pv.still);
      pv.still = url;
    }
  }
  function nativePreview(data) {
    if (document.hidden || pv.kjFrame || !pv.promptId || !liveJob() || data.byteLength <= 8 || ws.ended === pv.promptId) return;
    const header = new DataView(data), event = header.getUint32(0), arg = header.getUint32(4);
    let offset = 8, mime = "image/jpeg";
    if (event === 1) {
      if (ws.executing !== pv.promptId || (arg !== 1 && arg !== 2)) return;
      if (arg === 2) mime = "image/png";
    } else if (event === 4 && arg < data.byteLength - offset) {
      try {
        const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(data, offset, arg)));
        if ((meta.prompt_id || ws.executing) !== pv.promptId) return;
        if (meta.image_type === "image/png") mime = meta.image_type;
      } catch { return; }
      offset += arg;
    } else return;
    scheduleFrame(() => setPreview(new Blob([new Uint8Array(data, offset)], { type: mime })));
  }
  function resetPass(pass, sigmas = []) {
    cancelFrame();
    Object.assign(pv, { pass, kjFrame: false, sigmas, deltas: [], step: 0, total: 0, avg: 0, stageAt: Date.now() });
  }
  function onPreview(d) {
    if (!pv.promptId || ws.ended === pv.promptId) return trace("无活动预览任务");
    const source = d.prompt_id || ws.executing;
    if (!source && generation > 1) return trace("重连后等待任务确认");
    if (source && source !== pv.promptId) return trace("忽略其他任务预览");
    const job = liveJob();
    if (!job) return;
    const summary = job.raw.summary || {};
    const phases = summary.preview_phases?.[d.node_id];
    // KJ sends node_id without prompt_id. Only accept a known node on the active run.
    if (!phases?.length && (summary.preview_phases || !d.node_id || d.node_id !== summary.preview_node)) return trace("预览节点不匹配", d.node_id);
    const init = Array.isArray(d.sigmas);
    let phase = phases?.length === 1 ? phases[0] : pv.mappedPass || pv.pass || 1;
    if (phases?.length > 1 && job.raw.action === "refine") phase = 2;
    if (init && pv.kj && phases?.length > 1 && pv.step >= pv.total && pv.total > 0 && phase === 1) phase = 2;
    if (phase < pv.mappedPass) return trace("忽略过期阶段", d.node_id);
    if (phase === pv.pass && d.step < pv.step) {
      // Native progress can arrive before the KJ schedule. Keep the newer step and frame.
      const total = pv.total || d.total;
      if (init && d.step === 0 && !pv.sigmas.length && Number.isInteger(total) &&
          total >= pv.step && d.sigmas.length === total + 1 && (d.total == null || d.total === total) &&
          (phase === 1 || phases?.length === 1)) {
        pv.total = total;
        pv.sigmas = d.sigmas;
        paint();
      }
      return;
    }
    pv.mappedPass = phase;
    if (phase !== pv.pass) resetPass(phase, d.sigmas || []);
    else if (init) pv.sigmas = d.sigmas;
    if (!pv.kj) cancelFrame();
    pv.kj = true;
    if (d.total) pv.total = d.total;
    if (typeof d.step === "number") pv.step = d.step;
    if (typeof d.delta === "number") pv.deltas[pv.step] = d.delta;
    if (d.avg_step_ms) pv.avg = d.avg_step_ms;
    pv.awaitingUpdate = false;
    trace("更新 KJ", d.node_id);
    if (d.image) scheduleFrame(() => {
      const bin = atob(d.image), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      setPreview(new Blob([bytes], { type: d.mime || "image/jpeg" }), d.w, d.h);
      pv.kjFrame = true;
    });
    paint();
  }
  // Which segment the live preview belongs to: the running job of the open series.
  function liveJob(promptId = pv.promptId) {
    const s = cur(); if (!s) return null;
    const j = DT.data.jobs.find((x) => x.series === s.id && x.raw.state === "running" && (!promptId || x.raw.prompt_id === promptId));
    return j || null;
  }
  function liveInfo(segId) {
    const j = liveJob();
    if (!j || j.seg !== segId) return null;
    const action = j.raw.action;
    const phase = action === "refine" ? "精修" : action === "draft" ? "草稿" : pv.pass > 1 ? "精修" : "草稿";
    const left = ws.open && !pv.awaitingUpdate && pv.total && pv.avg && pv.step < pv.total ? Math.ceil(((pv.total - pv.step) * pv.avg) / 1000) : null;
    const ratio = pv.total ? Math.min(1, pv.step / pv.total) : 0;
    const waiting = !ws.open ? "实时连接中断，正在重连" : pv.url ? "已收到预览，等待采样进度" : "任务运行中，等待采样进度";
    const text = !ws.open ? waiting : pv.awaitingUpdate ? "已重连，等待新的采样进度" : pv.total ? `${phase}阶段 ${pv.step}/${pv.total} 步${left !== null ? ` · 剩余约 ${left} 秒` : ""}` : waiting;
    return { job: j, phase, text, ratio, left, pv, connected: ws.open };
  }
  let painting = 0;
  function paint() {
    if (painting) return;
    painting = requestAnimationFrame(() => { painting = 0; DT.desk.paintLive?.(); });
  }

  // ---------- shelf / workflows / boot ----------
  function shelfRow(b) {
    return { id: b.id, title: b.title, project: b.project, workflow: b.template, cover: b.cover || b.cover_auto || null,
      edited: (b.updated_at || 0) * 1000, created: (b.created_at || b.updated_at || 0) * 1000, shots: b.shots || 0, finals: b.finals || 0,
      drafts: b.drafts || 0, titles: b.shot_titles || [], error: b.error || null };
  }
  const summaryOf = (s) => {
    const p = DT.model.progress(s), first = DT.model.segments(s).map((g) => DT.model.cover(s, g)).find(Boolean);
    return { id: s.id, title: s.title, project: s.project, workflow: s.workflow, cover: s.cover || first?.img || null, edited: s.edited, created: s.created,
      shots: p.total, finals: p.final, drafts: p.draft, titles: DT.model.segments(s).map((g) => g.title).filter(Boolean) };
  };
  const books = () => (live ? DT.data.shelf : DT.data.series.map(summaryOf));
  function wfFrom(t) {
    const opt = t.optional || {}, caps = opt.capabilities || {};
    return { baseModel:t.base_model, id: t.id, name: t.name, imported: (t.saved_at || 0) * 1000, error: t.error || null,
      slots: { required: Object.values(t.required || {}).filter(Boolean).length, optional: ["refs", "turbo", "first_loras", "second_loras", "steps", "preview"].filter((k) => opt[k]).length + (opt.seeds ? 1 : 0) },
      steps: t.steps ? [t.steps.first, t.steps.second] : null, noLora: !opt.first_loras && !opt.second_loras, noRefs: !opt.refs, noSteps: !opt.steps, noSeeds: !opt.seeds,
      sampling: caps.sampling, previewMode: caps.preview, canContinue: caps.continuation,
      cleanup: opt.cleanup === true, performance: opt.performance || {}, warnings: caps.warnings || [], canSkipDraftDecode: opt.skip_draft_decode === true,
      turbo: t.turbo || null, settings: t.settings || {}, hasPreview: !!opt.preview, refSize: t.ref_size || null };
  }
  async function loadShelf() {
    try { DT.data.shelf = (await api.boards()).boards.map(shelfRow); DT.data.shelfError = null; }
    catch (e) { DT.data.shelf = []; DT.data.shelfError = e.message; }
  }
  async function loadWorkflows() {
    try { DT.data.workflows = (await api.templates()).templates.map(wfFrom); } catch (e) { DT.data.workflows = []; DT.toast(e.message); }
  }
  async function loadReferenceProjects() {
    const scopes = [["image", "image", "references"], ["audio", "audio", "references"], ["uploads", "video", "videos"], ["segments", "video", "segments"]];
    const lists = await Promise.all(scopes.map(([scope]) => api.refProjects(scope).catch(() => null)));
    if (!lists.some(Boolean)) throw new Error("暂时无法读取参考素材项目");
    const rows = new Map();
    lists.forEach((list, i) => {
      const [, kind, count] = scopes[i];
      for (const p of list?.projects || []) {
        const name = typeof p === "string" ? p : p.name;
        if (!name) continue;
        const row = rows.get(name) || { name, image: 0, audio: 0, video: 0, cover: "", updated: "" };
        row[kind] += Number(p[count]) || 0;
        row.cover ||= api.route(p.cover_url) || "";
        if ((p.updated_at || "") > row.updated) row.updated = p.updated_at;
        rows.set(name, row);
      }
    });
    return DT.data.refProjectIndex = [...rows.values()];
  }
  async function loadProjects() {
    await Promise.all([
      api.clipProjects().then((r) => { DT.data.projects = r.projects.map((p) => p.name); }).catch(() => { DT.data.projects = []; }),
      loadReferenceProjects().catch(() => { DT.data.refProjectIndex = []; }),
    ]);
  }
  async function loadLoras() {
    try {
      const all = (await api.loras()) || [];
      DT.data.loras = all.slice().sort((a, b) => a.localeCompare(b, "zh"));
      const turbo = DT.data.loras.filter((x) => /turbo|lightning|加速|distill|lcm/i.test(x));
      DT.data.turbos = turbo.length ? turbo : DT.data.loras;
    } catch { DT.data.loras = []; DT.data.turbos = []; }
  }
  const PREF_KEY = "dt.prefs";
  function loadPrefs(defaults) {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(PREF_KEY) || "{}") }; } catch { return defaults; }
  }
  const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(DT.data.prefs)); } catch { /* optional */ } };

  async function boot() {
    const prefs = loadPrefs(DT.data.prefs);
    DT.data = { library: emptyRefs(), loras: [], turbos: [], workflows: [], projects: [], series: [], shelf: [], jobs: [], paused: false, prefs };
    await Promise.all([loadWorkflows(), loadShelf(), loadProjects(), loadLoras()]);
    connect();
    // Any change the user makes in the open series is picked up by the autosave diff.
    for (const ev of ["input", "change", "click", "drop", "pointerup", "keyup"]) document.addEventListener(ev, (e) => {
      if (e.target.closest?.("[data-cast-zoom]")) return;
      touch(); savePrefs();
    }, true);
    addEventListener("beforeunload", (e) => { savePrefs(); const s = cur(); if (saving || (s && lastJSON !== null && snapshot(s) !== lastJSON)) { flush(); e.preventDefault(); e.returnValue = ""; } });
  }

  // Undo restores what the user edited; cards and job state stay as the server has them.
  if (live) DT.history.keep = (next, now) => { next.cards = now.cards; next._rev = now._rev; next.refProject = now.refProject; };

  // Publish only after the existing revision-checked board save succeeds.
  async function commitImport(s,draft) {
    if(cur()!==s)throw Error("剧集已切换");
    let board=null;
    if(live){
      if(!lastJSON || snapshot(s)!==lastJSON)throw Error("请等待剧集保存后重试");
      const body=boardFrom(draft);
      const base_takes=Object.fromEntries(JSON.parse(lastJSON).shots.map(g=>[g.id,g.take]));
      ({board}=await api.saveBoard(s.id,{...body,base_takes},s._rev));
      if(cur()!==s)throw Error("已保存，请重新打开原剧集");
    }
    DT.history.push("导入段落");
    s.acts=draft.acts;s.castBench=draft.castBench;s.ui.seg=draft.ui.seg;
    if(board){s._rev=board.edit_revision;adopt(s,board);indicator("saved")}
  }
  DT.sync = {
    recovery, recoveryCard, recoveryLabel, commitImport,
    live, boot, open, close, flush, touch, save, refreshBoard, refreshJobs, reload, books, summaryOf, loadShelf, loadWorkflows, loadProjects,
    seriesFrom, boardFrom, docFromRefs, refsFromDoc, benchFromDoc, refreshReferenceProject, loadLibrary, readLibrary, readKind, loadReferenceProjects, collectedItem, collectItem, copyCard:(kind,item)=>importCard(kind,DT.data.libraryProject,{project:DT.data.libraryProject,item},null,{independent:true,name:item.name.slice(0,54)+" 副本"}), renameItem, noteItem, editLibrary, addFiles, audioDuration, saveLibrary,
    enqueue, cancelSeg, retryJob, retrySeg, line, deleteCard, ensureRecord, liveInfo, diagnostics, reconnect, pv, jobOf, indicator, wfFrom, PENDING, CODES,
  };
})();
