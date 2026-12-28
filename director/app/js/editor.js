// Editor (visual centre): what the next generation of this segment will use.
(() => {
  const DT = window.DT, { $, $$, esc, h, clamp } = DT.u, M = DT.model;
  const S = () => M.series();
  const G = () => M.seg(S(), S().ui.seg);
  const KIND = { image: { name: "图片", icon: "pi-image", max: 9, short: "P" }, audio: { name: "音频", icon: "pi-volume-up", max: 3, short: "A" }, video: { name: "视频", icon: "pi-video", max: 3, short: "V" } };
  const PURPOSES = {
    image: ["未设置", "角色", "物体", "场景", "服装", "首帧", "关键帧", "尾帧", "构图 / 分镜", "画风参考"],
    audio: ["未设置", "角色音色", "角色原声", "直接复用", "环境声参考", "配乐参考"],
    video: ["未设置", "剪辑源", "续写源", "动作 / 运镜参考", "角色", "画风参考"],
  };
  let fontSize = 13;

  // Audio trims: end null means "to the end of the file"; dur may still be unknown (0).
  const aEnd = (r, it) => (r.end != null ? r.end : it?.dur || 0);
  const trimText = (r, it) => (r.end == null && !r.start ? "整段" : `${r.start}–${r.end != null ? r.end : it?.dur ? it.dur : "结尾"}s`);
  const durText = (sec) => (sec ? `${(+sec).toFixed(1)}s` : "");
  const audioPeaks = new Map();
  let waveContext;
  function readAudioPeaks(src) {
    if (audioPeaks.has(src)) return audioPeaks.get(src);
    if (audioPeaks.size >= 24) audioPeaks.delete(audioPeaks.keys().next().value);
    const task = (async () => {
      const response = await fetch(src);
      if (!response.ok) throw new Error("Audio unavailable");
      if (+response.headers.get("content-length") > 32 * 1024 * 1024) {
        await response.body?.cancel();
        throw new Error("音频较大，使用进度条");
      }
      waveContext ||= new OfflineAudioContext(1, 1, 12000);
      const audio = await waveContext.decodeAudioData(await response.arrayBuffer());
      const peaks = new Float32Array(192);
      for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        const samples = audio.getChannelData(channel);
        for (let b = 0; b < peaks.length; b++) {
          const end = Math.floor((b + 1) * samples.length / peaks.length);
          for (let j = Math.floor(b * samples.length / peaks.length); j < end; j++) {
            peaks[b] = Math.max(peaks[b], Math.abs(samples[j]));
          }
        }
      }
      peaks.duration = audio.duration;
      return peaks;
    })();
    audioPeaks.set(src, task);
    task.catch(() => { if (audioPeaks.get(src) === task) audioPeaks.delete(src); });
    return task;
  }
  const touch = (label) => { DT.history.push(label); };
  const changed = () => { DT.desk.markSaved(); DT.desk.renderSide(); };

  // Presentation only. Keep the visible category and offset per series in this tab.
  const views = new Map();
  const viewKey = side => "dt.cast.view.1." + side.dataset.viewSeries;
  function readView(side) {
    const key=viewKey(side);
    if(views.has(key))return views.get(key);
    try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
  }
  function viewAt(side) {
    if(!side?.matches(".ed-cols.is-wide .ed-side") || !side.clientHeight || !side.querySelector("#cast"))return;
    if(side._castTarget?.top===side.scrollTop)return side._castTarget.view;
    side._castTarget=null;
    const top=side.getBoundingClientRect().top+side.querySelector(".cast-toolbar").offsetHeight+12;
    const group=[...side.querySelectorAll("#cast .cg")].filter(el=>el.getBoundingClientRect().top<=top+2).pop();
    return group && side.scrollTop>0
      ? {kind:group.dataset.kind,offset:Math.max(0,top-group.getBoundingClientRect().top)}
      : {offset:side.scrollTop};
  }
  function markShortcut(side,kind) {
    for(const btn of side.querySelectorAll("[data-jump-kind]")){
      if(btn.dataset.jumpKind===kind)btn.setAttribute("aria-current","location");
      else btn.removeAttribute("aria-current");
    }
  }
  function rememberView(side) {
    const v=viewAt(side);
    if(!v || !side.dataset.viewSeries)return;
    const key=viewKey(side);
    markShortcut(side,v.kind||"image");
    views.set(key,v);
    clearTimeout(side._saveView);
    side._saveView=setTimeout(()=>{
      try {sessionStorage.setItem(key,JSON.stringify(views.get(key)))} catch {}
    },160);
    return v;
  }
  function restoreView(side,v) {
    if(!side?.matches(".ed-cols.is-wide .ed-side") || !side.querySelector("#cast") || !Number.isFinite(v?.offset))return;
    const group=[...side.querySelectorAll("#cast .cg")].find(el=>el.dataset.kind===v.kind);
    if(!group) {
      side.scrollTop=v.offset;
      side._castTarget={view:v,top:side.scrollTop};
      return;
    }
    const top=side.getBoundingClientRect().top+side.querySelector(".cast-toolbar").offsetHeight+12;
    side.scrollTop+=group.getBoundingClientRect().top-top+Math.min(v.offset,Math.max(0,group.offsetHeight-36));
    side._castTarget={view:v,top:side.scrollTop};
  }
  // Page-local navigation state only. Never serialize it into a project.
  const readingPlaces=new Map();
  let readingMode=false;
  function lineProbe(ta){
    const back=ta.parentElement.querySelector(".pt-back");
    if(!back?.clientHeight||!ta.value.length)return null;
    const nodes=[],walk=document.createTreeWalker(back,NodeFilter.SHOW_TEXT);
    let size=0,node;
    while((node=walk.nextNode())){
      if(node.length)nodes.push({node,start:size});
      size+=node.length;
    }
    if(!nodes.length)return null;
    const range=document.createRange(),top=ta.getBoundingClientRect().top;
    return offset=>{
      let lo=0,hi=nodes.length-1;
      while(lo<hi){
        const mid=Math.ceil((lo+hi)/2);
        if(nodes[mid].start>offset)hi=mid-1;else lo=mid;
      }
      const {node,start}=nodes[lo];
      const i=Math.min(node.length-1,offset-start);
      range.setStart(node,i);range.setEnd(node,i+1);
      return range.getBoundingClientRect().top-top;
    };
  }
  function capturePlace(ta){
    const top=ta.scrollTop, width=ta.clientWidth, length=ta.value.length;
    const place={top,width,length,font:fontSize,start:ta.selectionStart,end:ta.selectionEnd,dir:ta.selectionDirection};
    const probe=top>0&&lineProbe(ta);
    if(probe){
      let lo=0,hi=length-1;
      while(lo<hi){
        const mid=(lo+hi)>>1;
        if(probe(mid)<0)lo=mid+1;else hi=mid;
      }
      place.offset=lo;place.y=probe(lo);
    }
    return place;
  }
  function restorePlace(ta,place){
    if(!place||place.length!==ta.value.length)return;
    ta.setSelectionRange(place.start,place.end,place.dir);
    ta.scrollTop=place.top;
    syncBack();
    if(place.offset!=null&&(place.width!==ta.clientWidth||place.font!==fontSize)){
      const probe=lineProbe(ta);
      if(probe)ta.scrollTop+=probe(place.offset)-place.y;
      syncBack();
    }
  }
  function paintReading(el){
    const button=el.querySelector("[data-ed=reading]");
    if(!button)return;
    el.querySelector(".ed").classList.toggle("reading-wide",readingMode);
    button.setAttribute("aria-pressed",String(readingMode));
    button.dataset.tip=readingMode?"恢复编辑布局 · Esc":"放大提示词编辑区";
    button.setAttribute("aria-label",button.dataset.tip);
    button.firstElementChild.className=readingMode?"pi pi-window-minimize":"pi pi-expand";
  }
  function toggleReading(){
    const el=$("#editor"),ta=el.querySelector(".pt-box textarea");
    if(!ta)return;
    hideReader();closeMenu();DT.pop.close("replace");
    const place=capturePlace(ta), side=el.querySelector(".ed-side");
    if(!readingMode){
      ta._sideTop=side.scrollTop;
      ta._normalPlace=place;
    }
    readingMode=!readingMode;
    paintReading(el);
    if(!readingMode){
      layoutCast();side.scrollTop=ta._sideTop||0;
      if(!el.querySelector(".ed-cols.is-wide"))el.querySelector(".ed-prompt").scrollIntoView({block:"start"});
    }else el.querySelector(".ed-scroll").scrollTop=0;
    ta.focus({preventScroll:true});
    const original=ta._normalPlace;
    if(!readingMode&&original&&ta._wideTop===place.top&&original.length===place.length&&
       original.width===ta.clientWidth&&original.font===fontSize){
      ta.scrollTop=original.top;
      syncBack();
    }else restorePlace(ta,place);
    if(readingMode)ta._wideTop=ta.scrollTop;
  }
  function durationChip(s,g) {
    const d=M.duration(s,g), rule=s.rules?.duration;
    const icon=rule && g.localSeconds==null ? "link" : "clock";
    const title=rule && g.localSeconds==null ? "跟随全剧 · 点击单独调整" : "修改本段时长";
    const value=d.pending ? "" : `${+d.seconds.toFixed(2)} 秒 · ${M.align17(d.seconds*24)} 帧`;
    return `<button class="chip${(rule?g.localSeconds!=null:g.seconds!==s.defaults.seconds)?" is-over":""}" data-chip="dur" data-tip="${title}"><i class="pi pi-${icon}"></i>${d.label?d.label+" · ":""}${value||"检查素材"}</button>`;
  }
  function updateDuration() {
    const s=S(),g=G();
    if(!s?.rules?.duration||!g)return;
    const repaint=()=>$("#editor [data-chip=dur]")?.replaceWith(h(durationChip(s,g)));
    repaint();
    const rule=s.rules.duration;
    if(g.localSeconds!=null||rule.kind!=="audio"||!DT.live)return;
    const id=g.refs.audio[rule.slot-1]?.id;
    const it=DT.data.library.audio.find(x=>x.id===id);
    if(it&&!it.dur)DT.sync.audioDuration(it).then(seconds=>{
      if(seconds&&S()===s&&G()===g&&s.rules?.duration===rule){
        it.dur=seconds;repaint();DT.desk.renderSide(true);
      }
    });
  }
  function render() {
    const s = S(), g = G(), el = $("#editor");
    if (!el || !g) return;
    silence();
    const st = M.status(s, g), set = M.settings(s, g), z = M.size(set), no = M.no(s, g), w = M.where(s, g.id);
    const p = M.parentSeg(s, g), pc = p && M.cover(s, p);
    const wf = DT.data.workflows.find((x) => x.id === s.workflow);
    const over = (k) => g.settings[k] !== undefined && g.settings[k] !== s.defaults[k];
    const sizeOver = !!s.rules?.picture || M.pictureKeys.some(k => g.settings[k] != null);
    const pz = p ? M.size(M.settings(s, p)) : null, mismatch = pz && (pz.w2 !== z.w2 || pz.h2 !== z.h2);
    rememberView(el.querySelector(".ed-side"));
    const keep = el.querySelector(".ed-scroll")?.scrollTop || 0;
    const previous = el.querySelector(".pt-box textarea");
    const placeKey=JSON.stringify([s.id,g.id]);
    const same=previous?.dataset.placeKey===placeKey;
    const focused=same&&previous===document.activeElement;
    if(previous?.dataset.placeKey){
      const oldKey=previous.dataset.placeKey;
      readingPlaces.delete(oldKey);
      readingPlaces.set(oldKey,capturePlace(previous));
      if(readingPlaces.size>80)readingPlaces.delete(readingPlaces.keys().next().value);
    }
    el.innerHTML = `<div class="ed-scroll"><div class="ed">
      <div class="ed-notice">${noticeHtml(s, g, st)}</div>
      <div class="ed-head">
        <span class="ed-no">${no}</span>
        <div class="ed-title"><input value="${esc(g.title)}" placeholder="${esc(M.segmentTitle({ prompt: g.prompt }))}" aria-label="段落名" spellcheck="false">
          <div class="ed-where">${linkHtml(s, g, p, pc)}<span class="t3">${esc(w.act.title)} · ${esc(w.scene.title)}</span></div></div>
        <button class="icon-btn" data-ed="more" data-tip="更多"><i class="pi pi-ellipsis-h"></i></button>
      </div>
      <div class="ed-cols" id="edCols"><div class="ed-side">
      <section class="gen-section" aria-label="生成参数">
        <div class="gen-head"><h3>生成参数</h3>${advancedHtml(s,g,wf)}</div>
      <div class="chips">
        ${durationChip(s,g)}
        <button class="chip${sizeOver ? " is-over" : ""}${mismatch ? " is-warn" : ""}" data-chip="size" ${s.rules?.picture?'data-tip="全剧画面覆盖 · 点击修改剧集设置"':""} ${mismatch ? `data-tip="与接续段当前精修尺寸 ${pz.w2}×${pz.h2} 不同，请核对接续尺寸"` : ""}>
          <i class="pi pi-${s.rules?.picture?"lock":"window-maximize"}"></i>${M.ratioLabel(set.ratio,set.orientation)} · ${z.w}×${z.h} → ${z.w2}×${z.h2}</button>
      </div>
      ${modelField(s,g)}
      ${wf && wf.noLora ? "" : loraHtml(s, g)}
      </section>
      ${wf?.noRefs ? "" : castToolbar() + castHtml(s, g)}
      </div><div class="ed-colsplit" data-colsplit data-tip="拖动调整宽度，双击恢复"></div><div class="ed-main">${promptHtml(s, g)}</div></div>
      </div></div>
      <div class="ed-foot"><div class="ed-foot-in">${footHtml(s, g, st)}</div></div>`;
    updateDuration();
    const side=el.querySelector(".ed-side");
    side.dataset.viewSeries=s.id;
    side.addEventListener("scroll",()=>rememberView(side),{passive:true});
    checkPrompt();
    layoutCast();
    restoreView(side,readView(side));
    markShortcut(side,viewAt(side)?.kind||"image");
    observePromptSize(el.querySelector(".ed-prompt textarea"));
    const next=el.querySelector(".pt-box textarea");
    if(next){
      next.dataset.placeKey=placeKey;
      next.addEventListener("input",()=>{next._normalPlace=null});
      next._sideTop=same&&readingMode?previous._sideTop:side.scrollTop;
      paintReading(el);
      if(focused)next.focus({preventScroll:true});
      if(!same||next.value===previous.value)restorePlace(next,readingPlaces.get(placeKey));
      promptCaret=readingPlaces.has(placeKey)?{series:s.id,seg:g.id,a:next.selectionStart,b:next.selectionEnd}:null;
      if(same)el.querySelector(".ed-scroll").scrollTop=keep;
      dialogueState();
    }
    // An open popover may be anchored to a chip that was just replaced.
    DT.pop.reflow();
  }

  function footHtml(s, g, st) {
    const review = DT.sync.recovery(s,g);
    const active = DT.data.jobs.some(j => j.series === s.id && DT.views.canStop(j));
    const stop = `<button class="btn lg is-danger" data-ed="stop-all" ${active ? "" : "disabled"}><i class="pi pi-stop"></i>全部中止运行</button>`;
    if (review) return stop + DT.views.recoveryActions(review);
    if (st === "running" || st === "queued") {
      const live = st === "running" && DT.live ? DT.sync.liveInfo(g.id) : null;
      const text = st === "queued" ? "排队中" : DT.live ? `生成中 · ${live ? live.text : "正在准备…"}` : "生成中 · 草稿 4/6 步 · 剩余约 3 秒";
      return `${stop}<span class="ed-foot-note"><span class="dot is-${st}">${esc(text)}</span></span><button class="btn lg" data-ed="cancel"><i class="pi pi-stop"></i>中止本段</button>`;
    }
    const ok = !!g.prompt.trim();
    return `${stop}<span class="t3 ed-foot-note">${footNote(s, g)}${DT.desk.ui.fresh === g.id ? ` · <b class="t2">将生成新版本</b>` : ""}</span>
      <button class="btn lg" data-ed="draft" ${ok ? "" : 'disabled data-tip="先写提示词"'} data-kbd="Ctrl+Enter"${ok ? ' data-tip="只跑一采，快速看效果"' : ""}><i class="pi pi-image"></i>出草稿</button>
      <button class="btn lg is-primary" data-ed="full" ${ok ? "" : 'disabled data-tip="先写提示词"'} data-kbd="Ctrl+Shift+Enter"${ok ? ' data-tip="一采和二采一次跑完"' : ""}><i class="pi pi-bolt"></i>直接出精修</button>`;
  }
  // Status moved while the user is typing: repaint the notice and the generate bar, keep the text boxes.
  function refreshState() {
    const s = S(), g = G(), el = $("#editor"); if (!el || !g) return;
    const st = M.status(s, g);
    const n = el.querySelector(".ed-notice"); if (n) n.innerHTML = noticeHtml(s, g, st);
    const f = el.querySelector(".ed-foot-in"); if (f) f.innerHTML = footHtml(s, g, st);
  }

  // Source line doubles as the continuation switch (§5.3): “接续第 2 段正片 ▾”.
  function linkHtml(s, g, p, pc) {
    const prev = M.prevSeg(s, g);
    if (!prev) return `<span class="link-src is-fixed" data-tip="全剧第一段总是从头生成"><i class="pi pi-circle"></i>全新段落</span>`;
    if (!g.after && DT.data.workflows.find((w) => w.id === s.workflow)?.canContinue === false)
      return `<span class="link-src is-fixed" data-tip="当前工作流的片段选择未连接保存节点">全新段落 · 无法接续</span>`;
    const label = p ? `接续第 ${M.no(s, p)} 段${pc ? "正片" : "（还没有正片）"}${p !== prev ? " · 不在正上方" : ""}` : "全新段落";
    return `<button class="link-src${p ? " is-on" : ""}" data-ed="link" data-tip="是否接在上一段的结尾继续生成" data-kbd="Alt+L"><i class="pi ${p ? "pi-link" : "pi-circle"}"></i>${label}<i class="pi pi-angle-down"></i></button>${p ? `<button class="btn sm is-ghost" data-ed="context" data-tip="接续设置">${contextText(M.continuation(s, g))}</button>` : ""}`;
  }

  function noticeHtml(s, g, st) {
    const review = DT.sync.recovery(s,g);
    if (review) return `<div class="notice"><i class="pi pi-question-circle"></i><div><b>${DT.sync.recoveryLabel(review)}</b>
      <p>${review.raw.state === "queued" ? "正在查找原任务的结果，不会重新生成。" :
        review.raw.prompt_id ? "上次生成的结果尚未确认。可重新核对，确认任务已中断后可停止核对。" :
        "缺少提交编号，请先查看片段库。确认任务已中断后可停止核对。"}</p></div></div>`;
    if (st === "failed") {
      const c = s.cards.filter((x) => x.seg === g.id && x.stage === "failed").pop();
      return `<div class="notice is-bad"><i class="pi pi-exclamation-triangle"></i><div><b>上次生成没有成功</b><p class="pre">${esc(c?.error || "")}</p></div>
        <button class="btn sm" data-ed="retry">按原配置重试</button><button class="icon-btn sm" data-ed="dismiss" data-tip="关闭"><i class="pi pi-times"></i></button></div>`;
    }
    if (st === "blocked") return `<div class="notice"><i class="pi pi-ban"></i><div><b>前一段生成失败</b><p>第 ${M.no(s, M.parentSeg(s, g))} 段成功之后，这一段才能接着生成。</p></div></div>`;
    if (st === "running") {
      if (!DT.live) return `<div class="notice is-run"><i class="pi pi-spinner pi-spin"></i><div><b>正在直接出精修</b><p>精修阶段 42% · 约 1 分钟</p><div class="bar"><i style="width:42%"></i></div></div></div>`;
      const info = DT.sync.liveInfo(g.id), j = DT.sync.jobOf(s, g.id, ["running"]);
      return `<div class="notice is-run"><i class="pi pi-spinner pi-spin"></i><div><b>正在${esc(j?.action || "生成")}</b><p>${esc(info ? info.text : "正在准备…")}</p><div class="bar"><i style="width:${Math.round((info?.ratio || 0) * 100)}%"></i></div></div></div>`;
    }
    if (st === "queued") {
      const p = M.parentSeg(s, g), j = DT.live ? DT.sync.jobOf(s, g.id, DT.sync.PENDING) : null;
      const why = j?.raw.depends_on?.length && p ? `等第 ${M.no(s, p)} 段完成后自动开始。` : DT.data.paused ? "队列已暂停，继续后开始。" : "等前面的任务完成后自动开始。";
      return `<div class="notice"><i class="pi pi-clock"></i><div><b>排队中</b><p>${why}</p></div></div>`;
    }
    return "";
  }

  function footNote(s, g) {
    const p = M.parentSeg(s, g);
    if (!p) return "从头生成";
    if (M.status(s, g) === "blocked") return `第 ${M.no(s, p)} 段失败了，重试成功后才能接着生成`;
    const pc = M.cover(s, p);
    return pc ? `接在第 ${M.no(s, p)} 段正片（${pc.stage === "final" ? "精修" : "草稿"}）结尾` : `第 ${M.no(s, p)} 段还没有正片，会排在它后面`;
  }

  // ---------- cast: one personal zoom preference; position and reference IDs stay untouched ----------
  const CAST_ZOOM_KEY = "dt.castZoom";
  const CAST_ZOOM = { min: 50, max: 200, step: 5, def: 100 };
  const castZoomValid = (value) => Number.isInteger(value) && value >= CAST_ZOOM.min &&
    value <= CAST_ZOOM.max && (value - CAST_ZOOM.min) % CAST_ZOOM.step === 0;
  let castZoom = (() => {
    try { const value = Number(localStorage.getItem(CAST_ZOOM_KEY)); if (castZoomValid(value)) return value; } catch { /* optional */ }
    return CAST_ZOOM.def;
  })();
  let castLayoutFrame, castZoomSaveTimer;
  const saveCastZoom = () => {
    clearTimeout(castZoomSaveTimer);
    castZoomSaveTimer = undefined;
    try { localStorage.setItem(CAST_ZOOM_KEY, String(castZoom)); } catch { /* optional */ }
  };

  function castCardLayout(kind, width, gap, zoom) {
    const target = { image: 136, audio: 208, video: 196 }[kind] * zoom / 100;
    const coarse = matchMedia("(pointer: coarse)").matches;
    const min = { image: coarse ? 152 : 116, audio: 146, video: coarse ? 152 : 132 }[kind];
    const fit = Math.floor((width + gap) / (min + gap));
    const ideal = Math.round((width + gap) / (target + gap));
    const columns = Math.max(1, Math.min(fit, ideal, kind === "image" ? 9 : 3));
    return { columns, card: (width - gap * (columns - 1)) / columns };
  }

  function layoutCastCards(box) {
    if (!box || box.closest(".work:is(.left-folding, .right-folding)")) return;
    const root=document.documentElement.style;
    const titleSize=castZoom<=150 ? 13+castZoom/50 : 16+(castZoom-150)/25;
    root.setProperty("--cast-title-size", titleSize+"px");
    root.setProperty("--cast-label-size", (13+Math.max(0,castZoom-100)/50)+"px");
    const groups = $$(":scope .cg-items", box).map((group) => {
      const { paddingLeft, paddingRight, columnGap } = getComputedStyle(group);
      const width = group.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      return { group, width, gap: parseFloat(columnGap) };
    });
    let updated = false;
    for (const { group, width, gap } of groups) {
      if (width < 1 || !Number.isFinite(gap)) continue;
      const kind = group.closest(".cg").dataset.kind;
      let { columns, card } = castCardLayout(kind, width, gap, castZoom);
      if (kind !== "image" && group.childElementCount === 2 && columns === 3) {
        columns = 2;
        card = (width - gap) / 2;
      }
      if (group._castCols === columns && group._castWidth === card) continue;
      group._castCols = columns; group._castWidth = card;
      group.style.setProperty("--cast-columns", columns);
      group.style.setProperty("--cast-card-width", `${card}px`);
      updated = true;
    }
    const focused = document.activeElement;
    if (updated && focused?.matches(".cg-items .tile") && box.contains(focused)) focused.scrollIntoView({ block: "nearest", inline: "nearest" });
    fitBench(box);
    initCards();
  }

  function setCastZoom(control, value) {
    castZoom = castZoomValid(value) ? value : CAST_ZOOM.def;
    const slider = $("[data-cast-zoom-slider]", control);
    if (slider.valueAsNumber !== castZoom) { slider.value = castZoom; DT.paintRange(slider); }
    slider.setAttribute("aria-valuetext", `${castZoom}%`);
    $("[data-cast-zoom-reset]", control).textContent = `${castZoom}%`;
    if (castLayoutFrame === undefined) castLayoutFrame = requestAnimationFrame(() => {
      castLayoutFrame = undefined;
      const side=$("#editor .ed-side"), view=viewAt(side);
      layoutCastCards($("#cast"));
      restoreView(side,view);
    });
    clearTimeout(castZoomSaveTimer);
    castZoomSaveTimer = setTimeout(saveCastZoom, 240);
  }

  // One 候场 tile for both the editor strip and the workbench shelf: square thumbnail first, name below (one line,
  // full name on hover), actions only on hover / focus. `attrs` carries the caller's data hooks.
  function benchTileHtml(kind, r, j, { up, drag, full, used }) {
    const it = DT.data.library[kind].find((x) => x.id === r.id), name = it?.name || "已删除";
    const active = used?.has(r.id), missing = !M.availableRef(kind, it);
    const img = (src) => (src ? `<img src="${esc(src)}" alt="" draggable="false">` : "");
    const media = kind === "image" ? img(it?.src) || '<i class="pi pi-image" aria-hidden="true"></i>'
      : kind === "video" ? img(it?.poster) || '<i class="pi pi-video" aria-hidden="true"></i>' : '<i class="pi pi-volume-up" aria-hidden="true"></i>';
    return `<div class="bench-tile is-${kind}" data-bid="${esc(r.id)}" ${drag}="${j}" tabindex="0" title="${esc(name)}" aria-label="候场：${esc(name)}">
      <span class="bench-media" ${drag==="data-cd-bench"&&!active&&!missing?'draggable="true"':""}
        ${kind!=="audio"&&!missing?`role="button" tabindex="0" data-bench-preview aria-label="${kind==="image"?"放大原图":"播放视频"} · ${esc(name)}"`:""}>${kind==="audio"?"":media}</span>
      ${cardInfo(kind,name,localRole(kind,r.id,it),!missing,true,!missing&&!it?.orphan)}
      ${kind==="audio"&&!missing?audioStrip(r,it):""}
      ${kind==="video"&&!missing?`<span class="bench-meta"><time>${durText(it.dur)||"—"}</time><span>${soundState(it)}</span></span>`:""}
      <div class="bench-buttons">
        ${missing?'<span class="t3">已失效</span>':active?`<button type="button" data-locate-slot title="定位到本段出场素材"><i class="pi pi-arrow-up-right" aria-hidden="true"></i>已出场 · ${esc(M.labels(G().refs)[kind][G().refs[kind].findIndex(x=>x.id===r.id)].replace(/^<Picture (\d+)>$/,"P$1").replace(/^<Video (\d+)>$/,"V$1"))}</button>`:""}
        ${kind==="audio"&&drag==="data-cd-bench"&&!active&&!missing?'<i class="pi pi-bars grip" draggable="true" title="拖动上场"></i>':""}
        ${active||missing?"":`<button type="button" ${up}="${j}" aria-label="让 ${esc(name)} 上场" ${full?"disabled":""}><i class="pi pi-plus" aria-hidden="true"></i>上场</button>`}
        <button type="button" data-bench-menu aria-label="更多操作 · ${esc(name)}" aria-haspopup="menu"><i class="pi pi-ellipsis-h"></i></button>
      </div>${pinButton(kind,r)}</div>`;
  }
  const benchFilters = new WeakMap();
  function benchFilter(kind) {
    const series=S();
    if(!benchFilters.has(series)) benchFilters.set(series,{});
    return benchFilters.get(series)[kind] ??= {mode:"unused", pinned:false};
  }
  function pinButton(kind,r) {
    const pinned=!!M.bench()[kind].find(x=>x.id===r.id)?.pinned;
    const it=DT.data.library[kind].find(x=>x.id===r.id);
    const tip=pinned?"取消常驻 · 保留已出场素材":"设为常驻 · 新建段自动加入";
    return `<button type="button" class="icon-btn m45-pin" data-media-action="pin" data-perm="${esc(r.id)}" data-kind="${kind}" aria-label="${tip}" data-tip="${tip}" aria-pressed="${pinned}" ${!pinned&&!M.availableRef(kind,it)?"disabled":""}><i class="pi pi-${pinned?"star-fill":"star"}"></i></button>`;
  }
  function refreshShelf(source,kind,selector) {
    const root=source.closest(".castdlg")||document;
    const scroll=[];
    for(let n=source.parentElement;n;n=n.parentElement) {
      if(n.scrollTop && !n.matches(".bench-grid"))scroll.push([n,n.scrollTop]);
    }
    const y=source.closest(".bench-grid")?.scrollTop;
    refreshCast();castWorkbench?.redraw();
    const shelf=root.querySelector(`[data-shelf="${kind}"]`);
    const grid=shelf?.parentElement.querySelector(".bench-grid");
    if(grid&&y) grid.scrollTop=y;
    for(const [el,top] of scroll)el.scrollTop=top;
    const target=root.querySelector(selector);
    (target?.getClientRects().length?target:shelf?.querySelector("select,button"))?.focus({preventScroll:true});
  }
  function benchShelfHtml(kind, bench, hooks, opts = {}) {
    const p = DT.data.prefs, shut = (p.benchShut || []).includes(kind), all = benchFilter(kind).expanded ?? benchFilter(kind).mode==="all";
    // Display order only (stored order is untouched; `j` stays the stored index so actions and drag still match).
    // "recent": last put on the bench first — new bench entries are always appended.
    const recent = p.benchOrder === "recent";
    const f=benchFilter(kind), used=bench.filter(r=>hooks.used.has(r.id)).length;
    const unused=bench.length-used;
    const order=bench.map((r,j)=>[r,j]).filter(([r])=>
      (f.mode==="all"||hooks.used.has(r.id)===(f.mode==="used")) &&
      (!f.pinned||r.pinned) && (!opts.filter||opts.filter(r)));
    if(recent)order.reverse();
    const items=order.map(([r,j])=>benchTileHtml(kind,r,j,hooks)).join("");
    const modes=[["unused","未用",unused],["used","已用",used],["all","全部",bench.length]];
    const controls=`<div class="bench-filters">
      <div class="bench-modes" role="group" aria-label="本段使用状态">
        ${modes.map(([v,label,n])=>`<button type="button" data-bench-mode="${v}" aria-pressed="${v===f.mode}" aria-label="${label} ${n}">${label}<span>${n}</span></button>`).join("")}
      </div>
      <button type="button" data-stars aria-pressed="${f.pinned}" aria-label="仅常驻" data-tip="仅常驻"><i class="pi ${f.pinned?"pi-star-fill":"pi-star"}"></i></button>
    </div>`;
    return `<div class="bench-shell" data-shelf="${kind}"><div class="bench-head" data-shelf-head>
      <button type="button" class="bench-fold" data-bench-fold="${kind}" aria-expanded="${!shut}" aria-label="${shut?"展开":"收起"}剧集候场，未用 ${unused}，共 ${bench.length}">
        <i class="pi pi-angle-right" aria-hidden="true"></i><b>剧集候场</b><span class="t3">共 ${bench.length} 项</span>
      </button>
      ${bench.length>1?`<button type="button" class="bench-order" ${shut?"hidden":""} data-bench-order aria-pressed="${recent}" data-tip="${recent?"最近在前 · 切换为放入顺序":"放入顺序 · 切换为最近在前"}" aria-label="最近放入的在前"><i class="pi ${recent?"pi-sort-amount-down":"pi-sort-amount-up-alt"}"></i></button>`:""}
      </div>
    <div class="bench-body fold-body" ${shut?"hidden inert":""}>
      <div class="bench-head" data-shelf-head>${controls}
      ${!unused&&f.mode==="unused"?'<button type="button" data-used>候场素材已全部出场 · 查看已用</button>':""}
    </div>
      ${(!unused && f.mode==="unused") ? "" : `<div class="bench-grid${all ? " is-all" : ""}" data-bench-grid="${kind}">${items || '<span class="t3" style="grid-column:1/-1">没有匹配的候场素材</span>'}<button type="button" class="bench-more" data-bench-more="${kind}" hidden></button></div>`}</div></div>`;
  }
  // Expansion occupies a separate row, never a media cell.
  function fitBench(root) {
    if (!root) return;
    root.querySelectorAll(".bench-grid").forEach((grid) => {
      const group = grid.closest(".cg");
      const card = group?.querySelector(".cg-items")?._castWidth;
      const audioGrid = grid.querySelector(".bench-tile.is-audio");
    const minCard=matchMedia("(pointer: coarse)").matches?144:110;
      const center=grid.closest(".castwb");
      const goal = center ? Math.round((audioGrid?158:120)*Number(center.style.getPropertyValue("--center-stage")||1)) : audioGrid ? Math.max(140,Math.round((card||210)*.75)) : card ? Math.max(minCard, Math.round(card * .7)) : Math.max(minCard, Math.round(95 * castZoom / 100));
      const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
      const fit = Math.max(1, Math.floor((grid.clientWidth + gap) / ((audioGrid?132:minCard) + gap)));
      const columns = Math.min(fit, Math.max(1, Math.round((grid.clientWidth + gap) / (goal + gap))));
      grid.style.setProperty("--bench-columns", columns);
      grid.style.setProperty("--bench-card", goal + "px");
      // Keep the first row and the disclosure button mounted during playback.
      if(!grid.clientWidth)return;
      const tiles=[...grid.querySelectorAll(".bench-tile")],more=grid.querySelector(".bench-more");
      let extra=grid.querySelector(".bench-extra");
      if(extra && extra.dataset.columns!==String(columns)){
        extra.replaceWith(...extra.children);
        tiles.forEach(t=>t.hidden=false);
        extra=null;
      }
      more.hidden=tiles.length<=columns;
      if(more.hidden || extra)return;
      extra=document.createElement("div");
      extra.className="bench-extra fold-body";
      extra.dataset.columns=columns;
      more.before(extra);
      extra.append(...tiles.slice(columns));
      setBenchRows(grid,grid.classList.contains("is-all"),false);
    });
  }
  function setBenchRows(grid,open,motion){
    const extra=grid.querySelector(".bench-extra"),more=grid.querySelector(".bench-more");
    grid.classList.toggle("is-all",open);
    if(!extra)return;
    more.setAttribute("aria-expanded",String(open));
    more.textContent=open?"收起至一行":`展开其余 ${extra.childElementCount} 项`;
    const prep=()=>{for(const tile of extra.children)tile.hidden=false};
    const done=()=>{if(!open)for(const tile of extra.children)tile.hidden=true};
    if(motion)DT.fold.run(extra,open,{trigger:more,prep,done});
    else {prep();extra.hidden=extra.inert=!open;done()}
  }
  // M4.5.2 — controls share the existing reference rows. No new numbering scheme.
  const imageRatios = new Map();
  let crop = false;
  try { crop = localStorage.getItem("dt.castFill") === "1"; } catch {}
  function applyCrop() {
    document.documentElement.classList.toggle("cast-fill", crop);
    document.querySelectorAll("[data-m45-fit]").forEach(el => {
      el.textContent = crop ? "填充" : "完整";
      el.setAttribute("aria-pressed", String(crop));
      el.title = crop ? "当前预览会裁边，点击显示完整图片" : "完整构图，点击填充画框";
    });
  }
  const mediaAction = (action, title, icon, extra="") =>
    `<button type="button" class="icon-btn m45-${action}" data-media-action="${action}" aria-label="${esc(title)}" data-tip="${esc(title)}" ${extra}><i class="pi pi-${icon}" aria-hidden="true"></i></button>`;
  function nameEntry(name,cls,editable) {
    const text=`<span class="${cls}">${esc(name)}</span>`;
    return `<button type="button" class="asset-edit name-entry" ${editable?'aria-keyshortcuts="F2"':'disabled'}
      title="${esc(name)}${editable?" · 全剧重命名（F2）":""}" aria-label="${editable?"重命名素材 · ":""}${esc(name)}">
      ${text}${editable?'<i class="pi pi-pencil" aria-hidden="true"></i>':""}</button>`;
  }
  function cardInfo(kind,name,value,enabled,bench=false,editable=enabled) {
    return `<div class="cast-caption asset-info">
      ${nameEntry(name,bench?"bench-name":"tile-name",editable)}
      ${enabled?purposeChip(kind,value):""}
    </div>`;
  }
  function localRole(kind,id,it) {
    const g=G();
    return (g.refs[kind].find(x=>x.id===id)||g.bench?.[kind]?.find(x=>x.id===id)||it)?.purpose;
  }
  function purposeChip(kind, value) {
    const palette = {
      image:["neutral","purple","blue","green","pink","teal","orange","red","gold","violet"],
      video:["neutral","blue","teal","orange","purple","green"],
      audio:["neutral","purple","blue","teal","green","orange"]
    };
    const tone = palette[kind][PURPOSES[kind].indexOf(value)] || "neutral";
    return `<button type="button" class="m45-purpose" aria-haspopup="menu" title="选择本段职责 · ${esc(value||'未设置')}" aria-label="选择本段职责 · ${esc(value||"未设置")}" data-tone="${tone}"><span>${esc(value||"未设置")}</span><i class="pi pi-chevron-down" aria-hidden="true"></i></button>`;
  }
  function soundState(it) {
    return it?.hasAudio == null ? "音轨待核验" : it.hasAudio ? "有音轨" : "无音轨";
  }
  function audioStrip(r, it) {
    const start = +r.start || 0, end = aEnd(r,it);
    return `<div class="m45-strip">${mediaAction("listen","试听选段","play")}
      <div class="m45-wave" role="slider" tabindex="0" data-media-action="seek" aria-label="选段试听进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <span class="m45-bars"></span><span class="m45-cursor"></span>
      </div><time>${end>start ? durText(end-start) : "—"}</time></div>`;
  }
  function mediaCard(kind,r,it,label,i) {
    const k = kind, name = it?.name || "已失效";
    const available = M.availableRef(k,it);
    const star = pinButton(k,r);

    const title = cardInfo(kind,name,r.purpose,available,false,available&&!it?.orphan);
    const code = `<code>${esc(label)}</code>`;
    const missing = '<span class="m4-missing">已失效</span>';
    if (kind==="audio") {
      const controls = !available ? missing : audioStrip(r,it);
      return `<div class="m45-heading">${code}${title}${star}</div>
        ${controls}
        ${available ? `<button data-media-action="trim" class="m45-trim" data-cut="${!!r.start||(r.end!=null&&(!it.dur||r.end<it.dur-.005))}" aria-label="调整截取区间"><i class="pi pi-clock" aria-hidden="true"></i><span>${r.end==null&&!r.start?"整段使用":esc(trimText(r,it))}</span><b><svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="5" cy="5" r="3"/><circle cx="5" cy="15" r="3"/><path d="M7 7l10 10M7 13l10-10"/></svg>截取<i class="pi pi-chevron-right"></i></b></button>` : ""}`;
    }
    const video = kind==="video", url=video?it?.poster:it?.src;
    const cover = !available ? missing : url ? `<img loading="lazy" src="${esc(url)}" alt="" draggable="false">` : '<span class="cast-no-thumb">无封面</span>';
    const preview = available ? mediaAction("view",video?"播放视频":"放大原图",video?"play":"search-plus") : "";
    const audio = video && available ? `<button type="button" class="m45-source" data-media-action="sound" aria-pressed="${!!r.audio}" ${!it.hasAudio&&!r.audio?"disabled":""}>
      <i class="pi pi-${r.audio?"volume-up":"volume-off"}"></i> <span>${it.hasAudio||r.audio?"使用视频原声":soundState(it)}</span>${it.hasAudio||r.audio?'<span class="source-switch" aria-hidden="true"></span>':""}</button>` : "";
    return `<span class="tile-media">${cover}${code}${star}${preview}${video&&it?.dur?`<span class="tile-dur">${durText(it.dur)}</span>`:""}</span>
      ${title}${audio}`;
  }
  function locateMedia(el) {
    const preview=el.closest(".m45-strip")?.readerData;if(preview)return preview;
    const card=el.closest(".tile,.bench-tile");
    if (!card) return {};
    const kind=card.closest(".cg,.castdlg")?.dataset.kind;
    const bench=card.matches(".bench-tile");
    const i=+(bench?card.dataset.bench??card.dataset.cdBench:card.dataset.ref?.split(":")[1]);
    const r=(bench?M.bench():G()?.refs)?.[kind]?.[i];
    return {card,kind,i,r,bench,it:DT.data.library[kind]?.find(x=>x.id===r?.id)};
  }
  let playing, swallowCastClick=false;
  function silence() {
    if (!playing) return;
    const {audio,button,strip}=playing;
    playing=null;audio.pause();audio.removeAttribute("src");audio.load();
    button.firstElementChild.className="pi pi-play";button.setAttribute("aria-label","试听选段");
    button.dataset.tip="试听选段";strip.classList.remove("is-playing");
    strip.style.setProperty("--pos",strip.style.getPropertyValue("--start")||"0%");
    strip.querySelector(".m45-wave").setAttribute("aria-valuenow","0");
  }
  function paintWave(strip,r,total,current) {
    strip.dataset.total=String(total||0);
    const start=+r.start||0,end=Math.min(r.end??total,total);
    if (!(total>0 && end>start)) return;
    const t=Math.min(end,Math.max(start,current??start));
    strip.style.setProperty("--start",100*start/total+"%");
    strip.style.setProperty("--end",100*end/total+"%");
    strip.style.setProperty("--pos",100*t/total+"%");
    strip.querySelector('[role="slider"]').setAttribute("aria-valuenow",Math.round((t-start)*100/(end-start)));
    strip.querySelector("time").textContent=durText(end-start);
  }
  function listen(strip, r, it, fraction) {
    const button=strip.querySelector('[data-media-action="listen"]');
    if(playing?.strip===strip && fraction==null){
      const {audio}=playing;
      if (!audio.paused) {
        audio.pause();
        button.firstElementChild.className="pi pi-play";
        button.setAttribute("aria-label","继续试听");button.dataset.tip="继续试听";
        strip.classList.remove("is-playing");
      } else if (playing.resume) {
        button.firstElementChild.className="pi pi-pause";
        button.setAttribute("aria-label","暂停试听");button.dataset.tip="暂停试听";
        strip.classList.add("is-playing");playing.resume();
      } else silence();
      return;
    }
    silence();DT.player.pauseAll();
    const audio=new Audio();
    playing={audio,button,strip};
    strip.classList.add("is-playing");button.firstElementChild.className="pi pi-pause";
    button.setAttribute("aria-label","暂停试听");button.dataset.tip="暂停试听";
    const fail=()=>{if(playing?.audio===audio){silence();DT.toast("音频无法试听，请核对文件和截取区间");}};
    audio.onerror=fail;
    audio.onended=()=>{if(playing?.audio===audio)silence()};
    audio.onloadedmetadata=()=>{
      if(playing?.audio!==audio)return;
      const total=audio.duration,start=+r.start||0,end=Math.min(total,r.end??total);
      if(!(end>start))return fail();
      it.dur=total;
      if(!strip.isConnected)return silence();
      audio.currentTime=Math.max(start,Math.min(end-.001,fraction==null?start:fraction*total));
      const tick=()=>{
        if(playing?.audio!==audio)return;
        if(!strip.isConnected || audio.currentTime>=end)return silence();
        if(audio.paused)return;
        paintWave(strip,r,total,audio.currentTime);requestAnimationFrame(tick);
      };
      playing.resume=()=>audio.play().then(tick,fail);
      playing.resume();
    };
    audio.src=it.src;
  }
  const waveObserver=new IntersectionObserver(entries=>{
    for(const entry of entries){
      if(!entry.isIntersecting)continue;
      const strip=entry.target;waveObserver.unobserve(strip);
      const {r,it}=locateMedia(strip);
      if(!it?.src)continue;
      readAudioPeaks(it.src).then(peaks=>{
        if(!strip.isConnected)return;
        const max=Math.max(.001,...peaks);
        const path=Array.from(peaks,(v,x)=>{const a=Math.max(.45,13*v/max);return `M${x+.5} ${15-a}v${a*2}`}).join("");
        strip.querySelector(".m45-bars").innerHTML=`<svg viewBox="0 0 192 30" preserveAspectRatio="none" aria-hidden="true"><path d="${path}"/></svg>`;
        if(playing?.strip!==strip)paintWave(strip,r,peaks.duration);
      }).catch(()=>{
        strip.classList.add("no-wave");
        if(strip.isConnected)DT.sync.audioDuration(it).then(total=>{
          if(strip.isConnected && playing?.strip!==strip)paintWave(strip,r,total);
        }).catch(()=>{});
      });
    }
  });
  function initCards() {
    waveObserver.disconnect();
    if(playing&&!playing.strip.isConnected)silence();
    applyCrop();
    document.querySelectorAll(".m45-wave").forEach(el=>{
      const strip=el.closest(".m45-strip"),{r,it}=locateMedia(strip);
      if(r&&it&&strip!==playing?.strip)paintWave(strip,r,it.dur||+strip.dataset.total);
      if(!el.querySelector("svg")&&!strip.classList.contains("no-wave"))waveObserver.observe(strip);
    });
  }
  function imageViewer(items, selected, anchor, refs=null, at=-1) {
    const segment=G();
    const targets=refs && items.map((it,i)=>({it,r:refs[i],i})).filter(x=>M.availableRef("image",x.it));
    const cut=targets && h('<button type="button" class="btn sm" data-preview-crop data-tip="仅裁切本段参考图，保留原图">裁切</button>');
    const list=items.filter(x=>M.availableRef("image",x));
    let index=targets ? targets.findIndex(x=>x.i===at) : list.indexOf(selected);
    if(index<0)return;
    const body=h(`<div class="m45-view">
      <div class="m45-viewport"><img draggable="false" alt=""><span role="status"></span></div>
      <footer><button class="btn sm" data-img="prev" aria-label="上一张">‹</button>
      <span class="m45-caption"></span>
      <button class="btn sm" data-img="next" aria-label="下一张">›</button>
      <button class="btn sm" data-img="fit">适应窗口</button><button class="btn sm" data-img="actual">100%</button>
      <button class="btn sm" data-img="out" aria-label="缩小">−</button><output></output>
      <button class="btn sm" data-img="in" aria-label="放大">＋</button></footer></div>`);
    const port=body.firstElementChild,img=port.firstElementChild,status=port.lastElementChild;
    let scale=1,x=0,y=0,drag,fitting=true;
    function paint(){
      if(!img.naturalWidth)return;
      const w=img.naturalWidth*scale,h=img.naturalHeight*scale;
      const dx=Math.max(0,(w-port.clientWidth)/2),dy=Math.max(0,(h-port.clientHeight)/2);
      x=clamp(x,-dx,dx);y=clamp(y,-dy,dy);
      Object.assign(img.style,{width:w+"px",height:h+"px",transform:`translate(-50%,-50%) translate(${x}px,${y}px)`});
      body.querySelector("output").textContent=Math.round(scale*100)+"%";
    }
    function fit(){
      fitting=true;
      if(!img.naturalWidth)return;
      scale=Math.min(port.clientWidth/img.naturalWidth,port.clientHeight/img.naturalHeight,1);x=y=0;paint();
    }
    function show(n){
      index=(n+list.length)%list.length;
      if(cut)cut.textContent=targets[index].r.crop?"已裁切":"裁切";
      const it=list[index];img.hidden=true;status.textContent="读取原图…";
      body.querySelector(".m45-caption").textContent=`${index+1} / ${list.length}　${it.name}`;
      img.onload=()=>{img.hidden=false;status.textContent="";fit()};
      img.onerror=()=>{status.textContent="原图读取失败，请检查来源或点击重试"};
      img.src=it.full||it.src;
    }
    function zoom(ratio,a=0,b=0){
      fitting=false;
      const next=clamp(scale*ratio,.01,12);
      x=a+(x-a)*next/scale;y=b+(y-b)*next/scale;scale=next;paint();
    }
    body.onclick=e=>{
      const op=e.target.closest("[data-img]")?.dataset.img;
      if(e.target===status)return show(index);
      if(op==="prev"||op==="next")show(index+(op==="next"?1:-1));
      if(op==="fit")fit();
      if(op==="actual"){fitting=false;scale=1;x=y=0;paint();}
      if(op==="in"||op==="out")zoom(op==="in"?1.25:.8);
    };
    port.onwheel=e=>{e.preventDefault();const b=port.getBoundingClientRect();zoom(e.deltaY<0?1.16:1/1.16,e.clientX-b.left-b.width/2,e.clientY-b.top-b.height/2)};
    port.onpointerdown=e=>{if(e.target===status)return;drag=[e.clientX-x,e.clientY-y];port.setPointerCapture(e.pointerId)};
    port.onpointermove=e=>{if(drag){x=e.clientX-drag[0];y=e.clientY-drag[1];paint()}};
    port.onlostpointercapture=()=>{drag=null};
    const ro=new ResizeObserver(()=>fitting?fit():paint());
    const d=DT.dialog.open({resize:"original",title:"原图预览",width:1120,body,onClose:()=>{
      ro.disconnect();img.onload=img.onerror=null;img.removeAttribute("src");
      requestAnimationFrame(()=>anchor?.isConnected&&anchor.focus({preventScroll:true}));
    }});
    d.el.addEventListener("keydown",e=>{
      if(["ArrowLeft","ArrowRight"].includes(e.key)){e.preventDefault();e.stopPropagation();show(index+(e.key==="ArrowLeft"?-1:1));}
    });
    if(cut){
      d.el.querySelector(".dlg-x").before(cut);
      cut.onclick=()=>{
        const {it,r,i}=targets[index];
        const dialog=DT.openCrop({
          src:it.full||it.src,title:it.name,crop:r.crop,
          onSave(crop){
            if(G()!==segment || segment.refs.image[i]!==r){
              dialog.close();
              return DT.toast("参考图已变化，请重新打开裁切");
            }
            if(JSON.stringify(crop||null)!==JSON.stringify(r.crop||null)){
              touch("裁切参考图");
              if(crop) r.crop={...crop}; else delete r.crop;
              cut.textContent=crop?"已裁切":"裁切";refreshCast();refreshFootButtons();changed();
            }
            dialog.close();
          },
          onClose(){d.el.inert=false;cut.focus({preventScroll:true})}
        });
        dialog.overlay.querySelector(".ahr-preview-edit").click();
        dialog.overlay.querySelector(".ahr-preview-btn.is-primary").focus();
        d.el.inert=true;
      };
    }
    ro.observe(port);show(index);
  }
  function bindMediaCards(d){
    addEventListener("pagehide",silence);
    new MutationObserver(()=>{
      if(playing && (!playing.strip.isConnected || playing.strip.closest("[hidden],[inert]"))) silence();
    }).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["hidden","inert"]});
    d.addEventListener("visibilitychange",()=>{if(d.hidden)silence()});
    d.addEventListener("play",e=>{if(e.target!==playing?.audio)silence()},true);
    d.addEventListener("click",e=>{
      const fit=e.target.closest("[data-m45-fit]");
      if(fit){crop=!crop;applyCrop();try{localStorage.setItem("dt.castFill",crop?"1":"0")}catch{}return}
      if(held?.contains(e.target)&&e.detail){e.preventDefault();e.stopImmediatePropagation();held=null;return}
      if(swallowCastClick && e.target.closest("#cast"))return;
      const btn=e.target.closest("[data-media-action]:not([data-perm]),[data-bench-preview]");
      if(!btn)return;
      e.preventDefault();e.stopPropagation();
      const {card,kind,i,r,it,bench}=locateMedia(btn),op=btn.dataset.mediaAction||"view";
      if(!r)return;
      if(op==="retry"){
        const image=btn.parentElement.querySelector("img");
        btn.remove();image.classList.remove("m4-unavailable");image.src=image.src;return;
      }

      if(!M.availableRef(kind,it))return DT.toast("素材已失效，请检查来源");
      if(op==="listen"||op==="seek"){
        const box=btn.getBoundingClientRect();
        return listen(btn.closest(".m45-strip"),r,it,op==="seek"&&e.detail?(e.clientX-box.left)/box.width:null);
      }
      silence();
      if(op==="trim"){
        castDialog("audio");
        requestAnimationFrame(()=>{const input=d.querySelector(`.castdlg .cd-row[data-i="${i}"] .t-in`);input?.scrollIntoView({block:"nearest"});input?.focus()});
      }
      if(op==="view"){
        if(kind==="image"){
          const parent=card.closest(".bench-grid,.cg-items");
          const items=[...parent.querySelectorAll(bench?".bench-tile":".tile")].map(el=>locateMedia(el).it);
          imageViewer(items,it,btn,bench?null:G().refs.image,i);
        }else DT.reference.preview("video",it);
      }
      if(op==="sound"){
        touch("开关原音轨");r.audio=!r.audio;refreshCast();refreshFootButtons();changed();
        d.querySelector(`#cast [data-ref="video:${i}"] .m45-source`)?.focus({preventScroll:true});
        DT.toast("已更新视频原声设置");
      }
    },true);
    d.addEventListener("keydown",e=>{
      if(e.target.matches("[data-bench-preview]")&&["Enter"," "].includes(e.key)){
        e.preventDefault();e.stopPropagation();if(!e.repeat)e.target.click();return;
      }
      const wave=e.target.closest(".m45-wave");
      if(wave&&["ArrowLeft","ArrowRight","Home","End","Enter"," "].includes(e.key)){
        e.stopPropagation();e.preventDefault();
        const {r,it}=locateMedia(wave),strip=wave.closest(".m45-strip");
        if(e.key==="Enter"||e.key===" ")return listen(strip,r,it);
        const total=it.dur||+strip.dataset.total;
        if(!total)return;
        const start=+r.start||0,end=Math.min(total,r.end??total);
        const t=e.key==="Home"?0:e.key==="End"?100:+wave.getAttribute("aria-valuenow")+(e.key==="ArrowRight"?5:-5);
        listen(strip,r,it,(start+(end-start)*clamp(t,0,100)/100)/total);return;
      }
      if(e.target.matches("#cast .tile")&&e.key==="Enter"){e.preventDefault();e.target.click()}
    },true);
    d.addEventListener("dragstart",e=>{if(e.target.closest("[data-media-action]"))e.preventDefault()},true);
  }

  const castCount = refs => Object.keys(KIND).reduce((n,k)=>n+refs[k].length,0);
  const castStats = refs => Object.keys(KIND).map(k=>KIND[k].name+" "+refs[k].length).join(" · ");
  const skippedText = c => [c.duplicate&&"已有 "+c.duplicate,c.missing&&"失效 "+c.missing,c.full&&"超额 "+c.full,c.unsupported&&"不支持 "+c.unsupported].filter(Boolean).join(" · ");
  function inheritPreviousCast(anchor){
    const s=S(),g=G(),prev=M.prevSeg(s,g);
    if(!prev||!castCount(prev.refs)||anchor.disabled)return;
    const source="第 "+M.no(s,prev)+" 段";
    const occupied=castCount(g.refs)>0;
    const plan=mode=>M.castPlan(s,g,prev.refs,mode);
    const full=plan("replace"), merge=plan("append");
    const name=(k,row)=>row?(DT.data.library[k].find(x=>x.id===row.id)?.name||"失效素材"):"无素材";
    const find=()=>$("#editor [data-inherit-cast]");
    const state=()=>JSON.stringify([prev.refs,g.refs,g.prompt,s.workflow]);
    const initial=state();
    const valid=()=>M.current===s.id&&G()===g&&M.prevSeg(s,g)===prev&&state()===initial;
    function apply(mode,review){
      if(!valid()||JSON.stringify(plan(mode))!==JSON.stringify(review)){
        DT.toast("素材或段落已变化，请重新选择沿用方式");return;
      }
      if(!review.allowed)return;
      const replacing=mode==="replace";
      touch(replacing?"完整沿用上段素材":"补充上段素材");
      silence();
      for(const [k,row] of review.removed){
        addToBench(k,row.id);
        const local=(g.bench||={image:[],audio:[],video:[]});
        local[k]=[...(local[k]||[]).filter(x=>x.id!==row.id),row];
      }
      Object.assign(g.refs,review.refs);
      for(const [k,row] of review.added){
        addToBench(k,row.id);
        DT.assetFind?.record(s,k,row.id);
      }
      refreshCast();changed();refreshFootButtons();
      find()?.focus({preventScroll:true});
      DT.toast([replacing?"已完整沿用 "+source+" · "+review.total+" 项":"已补充 "+review.added.length+" 项",skippedText(review.counts),review.changes.length&&"请核对提示词编号"].filter(Boolean).join(" · "),{undo:true,ms:6000});
    }
    function choose(mode){
      const replacing=mode==="replace", q=replacing?full:merge;
      if(!q.allowed)return;
      if(!valid()){DT.pop.close();DT.toast("请重新选择沿用方式");return;}
      if(!(replacing&&occupied)&&!q.changes.length){DT.pop.close();apply(mode,q);return;}
      const lines=q.changes.map(x=>`<li><b>&lt;${esc(x.tag)}&gt;</b> ${esc(name(x.kind,x.old))} → ${esc(name(x.kind,x.now))}</li>`).join("");
      const list=Object.keys(KIND).map(k=>{
        const names=q.removed.filter(([kind])=>kind===k).map(([,row])=>esc(name(k,row)));
        return names.length?`<div class="cast-away"><span>${KIND[k].name}</span><span>${names.join("、")}</span></div>`:"";
      }).join("");
      const body=h(`<div class="cast-review">
        <div>${esc(castStats(g.refs))} <i class="pi pi-arrow-right"></i> <b>${esc(castStats(q.refs))}</b></div>
        ${list?`<div class="cast-removals"><b>移至候场 · ${q.removed.length} 项</b>${list}</div>`:""}
        <p>${replacing?"沿用上段的顺序、用途和截取设置，保留常驻标星。":"本段已有素材和顺序保留。"}${esc(skippedText(q.counts))}</p>
        ${lines?`<section><b>请核对提示词引用</b><ul>${lines}</ul>提示词原文不会改动。</section>`:""}
      </div>`);
      DT.dialog.open({title:replacing?"完整沿用"+source+"的素材？":"补充素材并更新编号对应关系？",
        sub:"仅影响当前第 "+M.no(s,g)+" 段，可一步撤销",body,width:540,returnFocus:find,
        buttons:[{label:"取消",default:true},{label:replacing?"确认沿用":"确认补充",kind:"primary",risky:true,value:true}],
        onClose:ok=>{if(ok===true)apply(mode,q);}});
    }
    if(!occupied&&full.allowed)return choose("replace");
    const reason=skippedText(full.counts);
    const body=h(`<div class="pop-body cast-options">
      <div class="pop-title">来自编排中的${source}</div><div class="t3">${castStats(prev.refs)}</div>
      <button data-inherit-mode="replace" ${full.allowed?"":"disabled"}><i class="pi pi-copy"></i><span><b>完整沿用</b><small>${reason?reason+"，不能完整沿用":full.same?"出场内容已一致":"替换全部出场，沿用上段顺序与用途"}</small></span></button>
      <button data-inherit-mode="append" ${merge.allowed?"":"disabled"}><i class="pi pi-plus"></i><span><b>补充缺少的素材 · ${merge.added.length}</b><small>${merge.allowed?"保留本段编号，追加到末尾":"没有可追加的素材"}${skippedText(merge.counts)?" · "+skippedText(merge.counts):""}</small></span></button>
      <button class="btn is-ghost sm" data-cancel>取消</button></div>`);
    body.addEventListener("click",e=>{
      const b=e.target.closest("button");if(!b||b.disabled)return;
      if(b.hasAttribute("data-cancel"))DT.pop.close("esc");else choose(b.dataset.inheritMode);
    });
    DT.pop.open(anchor,body,{side:"bottom",align:"start",label:"沿用上段素材"});
  }


  function castToolbar() {
    const prev=M.prevSeg(S(),G());
    const enabled=prev&&castCount(prev.refs)>0;
    const choose=enabled&&castCount(G().refs)>0;
    const hint=!prev?"第一段没有上一段":!enabled?"编排上一段没有出场素材":"从第 "+M.no(S(),prev)+" 段"+(choose?"完整沿用或仅补缺少的素材":"按原顺序沿用所有出场素材");
    const controls = `<h3>出场素材</h3>
      <div class="cast-shortcuts" role="group" aria-label="快速定位素材">
        ${["image","audio","video"].map(k=>`<button type="button" data-jump-kind="${k}" aria-controls="cg-${k}-items">${KIND[k].name}</button>`).join("")}
      </div>
      <select class="field cast-jump" aria-label="快速定位素材" data-cast-jump>
        <option value="">定位</option><option value="image">图片</option>
        <option value="audio">音频</option><option value="video">视频</option>
      </select>
      <button type="button" class="btn sm" data-inherit-cast data-tip="${hint}" aria-label="沿用上段素材" ${enabled?"":"disabled"}><i class="pi pi-copy" aria-hidden="true"></i>沿用上段素材${choose?'<i class="pi pi-angle-down" aria-hidden="true"></i>':""}</button>
      <div class="cast-zoom" data-cast-zoom role="group" aria-label="出场缩放">
        <span class="cast-scale"><input type="range" data-cast-zoom-slider min="${CAST_ZOOM.min}" max="${CAST_ZOOM.max}" step="${CAST_ZOOM.step}" value="${castZoom}"
          aria-label="出场卡片大小" aria-valuetext="${castZoom}%" data-tip="调整出场卡片大小，实际宽度随可用空间调整">
          <span class="cast-ticks" aria-hidden="true">${[50,75,100,125,150,175,200].map(n => `<i class="${n === CAST_ZOOM.def ? "is-default" : ""}"></i>`).join("")}</span></span>
        <button type="button" class="icon-btn sm cast-zoom-value" data-cast-zoom-reset aria-label="恢复出场缩放 100%" data-tip="恢复出场缩放 100%">${castZoom}%</button>
      </div>`;
    return `<div class="sec-h cast-toolbar">${controls}</div>`;
  }
  function castHtml(s, g) {
    const lab = M.labels(g.refs), chk = M.refCheck(g.prompt, g.refs), lib = DT.data.library;
    const short = (label) => label.replace(/^<Picture (\d+)>$/, "P$1").replace(/^<Video (\d+)>$/, "V$1");
    function tile(kind,r,i) {
      const it=lib[kind].find(x=>x.id===r.id);
      const label=lab[kind][i];
      const tip=[short(label),it?.name||"已失效",r.purpose,kind==="audio"||chk.used.has(label)?"":"提示词里还没有引用"].filter(Boolean).join(" · ");
      return `<div tabindex="0" role="group" aria-haspopup="menu" class="tile is-${kind}${chk.used.has(label)?" is-used":""}"
        data-insert="${esc(label)}" data-ref="${kind}:${i}"
        aria-label="${esc(tip)}" data-tip="${esc(tip)}">${mediaCard(kind,r,it,short(label),i)}</div>`;
    }
    const group = (kind) => {
      const K = KIND[kind], rows = g.refs[kind];
      const wideImages=kind==="image" && rows.length && rows.every(r=>{
        const it=lib.image.find(x=>x.id===r.id);
        return (imageRatios.get(it?.src)||0)>=1.45;
      });
      const items = [
        ...rows.map((r,i)=>tile(kind,r,i)),
      ].join("");
      const shut = (DT.data.prefs.castShut || []).includes(kind);
      // 候场 (director-cast-stage.md): at hand for this segment, no number, not sent to the model.
      const bench = M.bench(s)[kind];
      const benchHtml = bench.length ? `<div class="cg-bench" data-bench-kind="${kind}">${benchShelfHtml(kind, bench, { up: "data-bench-up", drag: "data-bench", full: rows.length >= K.max, used: new Set(rows.map((r) => r.id)) })}</div>` : rows.length ? `<div class="cg-bench t3" data-bench-kind="${kind}">暂无候场素材</div>` : "";
      return `<div class="cg${shut ? " is-shut" : ""}" data-kind="${kind}">
        <div class="cg-h"><button class="cg-fold" data-cfold="${kind}" aria-expanded="${!shut}" aria-controls="cg-${kind}-items" aria-label="${shut ? "展开" : "收起"}${K.name}" data-tip="${shut ? "展开" : "收起"}"><i class="pi pi-angle-right" aria-hidden="true"></i></button><i class="pi ${K.icon}"></i><b>${K.name}</b><span class="t3" data-full="${rows.length >= K.max}">${rows.length >= K.max ? "已满 " : ""}${rows.length}/${K.max}</span>${kind === "image" && !(DT.data.workflows.find((x) => x.id === s.workflow)?.noRefs) ? `<button type="button" class="btn is-ghost sm cg-refsize${refSizeOf(g).overridden ? " is-over" : ""}" data-ref-size data-tip="${s.rules?.ref_size?"全剧覆盖 · 点击修改剧集设置":"参考图输入尺寸（不影响卡片显示大小）"}">${s.rules?.ref_size?'<i class="pi pi-lock"></i>':""}<span>${esc(refSizeLabel(g))}</span></button>` : ""}
          ${kind==="image"?'<button type="button" class="btn sm m45-fit" data-m45-fit aria-label="切换完整显示或填充预览">完整</button>':""}
          <button class="icon-btn sm" data-cast="${kind}" data-tip="选择、排序和编辑这一段的${K.name}"><i class="pi pi-pencil"></i></button></div>
        <div class="cg-fold-area" id="cg-${kind}-items"${shut ? " inert" : ""}><div class="cg-fold-clip"><div class="cg-items${wideImages?" m45-landscape":""}">${items || `<button class="cg-empty" data-cast="${kind}"><i class="pi pi-plus"></i>添加${K.name}</button>`}</div>${benchHtml}</div></div></div>`;
    };
    return `<section class="sec sec-cast">
      <div class="cast" id="cast">${group("image")}${group("audio")}${group("video")}</div></section>`;
  }

  // Two columns from 1100 px (§4.1): settings on the left (min 380, default 440), prompt fills the rest.
  // The upper bound follows the real .ed-cols width so the prompt always keeps 420 px (plan §11).
  const COLS = { min: 292, def: 440, wide: 760, cap: 960, share: 0.56, prompt: 420, chrome: 12 + 2 * 12 };
  const sideMax = (w) => Math.min(COLS.cap, Math.floor(w * COLS.share), w - COLS.chrome - COLS.prompt);
  // Displayed width: the saved preference clamped to what fits now; the preference itself is never rewritten here.
  const sideWidth = (w, pref) => clamp(pref || Math.round(w * (w > 1400 ? .44 : .37)), COLS.min, Math.max(COLS.min, sideMax(w)));
  let castResizeObserver, castObservedBox;
  const castMeasuredWidths = new WeakMap();
  function layoutCast() {
    const box = $("#edCols"); if (!box) return;
    const area = $("#editor .ed-scroll"), cast = $("#cast");
    if (castObservedBox !== box) {
      castResizeObserver?.disconnect();
      castResizeObserver = new ResizeObserver((entries) => {
        let changed = false;
        for (const { target, contentRect } of entries) {
          if (castMeasuredWidths.get(target) === contentRect.width) continue;
          castMeasuredWidths.set(target, contentRect.width); changed = true;
        }
        if (changed && box.isConnected) layoutCast();
      });
      castResizeObserver.observe(area || box);
      if (cast) castResizeObserver.observe(cast);
      castObservedBox = box;
    }
    if (box.closest(".work:is(.left-folding, .right-folding)")) return;
    const side=box.querySelector(".ed-side");
    const prior=box.classList.contains("is-wide") ? viewAt(side) : readView(side);
    const inner = (area?.clientWidth || 0) - 32;
    const wide = inner >= COLS.wide && sideMax(inner) >= COLS.min;
    box.closest(".ed")?.classList.toggle("is-wide", wide);
    box.classList.toggle("is-wide", wide);
    box.style.setProperty("--ed-side", `${sideWidth(box.clientWidth || inner, DT.data.prefs.edSide)}px`);
    layoutCastCards(cast);
    if(wide)restoreView(side,prior);
  }
  // ---------- LoRA (§5.11): collapsible block ----------
  function loraHtml(s, g) {
    const reason = loraReason(s, g);
    const clash = M.loraClash(s, g), open = DT.data.prefs.loraOpen;
    const all = [...g.loras.first, ...g.loras.second];
    const names = [...new Set(all.filter((l) => !l.off).map((l) => M.loraName(l.lora)))];
    const warn = clash.first.size + clash.second.size;
    const gF = s.globalLoras.first.length, gS = s.globalLoras.second.length;
    const summary = `<span class="lo-count">一采 ${g.loras.first.length} · 二采 ${g.loras.second.length}${gF + gS ? ` · 全局 ${new Set([...s.globalLoras.first, ...s.globalLoras.second].map((l) => l.lora)).size}` : ""}</span>
      <span class="lo-names t3">${names.length ? esc(names.slice(0, 3).join("、")) + (names.length > 3 ? ` +${names.length - 3}` : "") : "没有段落 LoRA"}</span>
      ${warn ? `<span class="lo-warn" data-tip="${esc([...clash.first, ...clash.second].map((x) => `${M.loraName(x)}：全局已经挂了，会叠加`).join("\n"))}"><i class="pi pi-exclamation-triangle"></i>${warn}</span>` : ""}`;
    const col = (pass, name) => {
      const glob = s.globalLoras[pass].map((l) => `<div class="lr is-global" data-tip="全局 LoRA · 在剧集设置里修改" data-ed="global-lora">
          <i class="pi pi-lock lr-lock"></i><span class="lr-name"><span>${esc(M.loraName(l.lora))}</span></span><b class="lr-val">${l.strength.toFixed(2)}</b><span class="t3">全局</span></div>`).join("");
      const own = g.loras[pass].map((l, i) => `<div class="lr${l.off ? " is-off" : ""}${clash[pass].has(l.lora) ? " is-warn" : ""}" data-lr="${pass}:${i}">
          <label class="switch sm" data-tip="${l.off ? "启用" : "停用"}"><input type="checkbox" data-lr-on="${pass}:${i}" ${l.off ? "" : "checked"}><i></i></label>
          <button class="lr-name" data-lr-swap="${pass}:${i}" data-tip="${esc(l.lora)}${clash[pass].has(l.lora) ? " · 全局已经挂了这个 LoRA，会叠加" : ""}">${clash[pass].has(l.lora) ? `<i class="pi pi-exclamation-triangle"></i>` : ""}<span>${esc(M.loraName(l.lora))}</span></button>
          ${weightFields(l,pass,i)}
          <button class="icon-btn sm" data-lr-rm="${pass}:${i}" data-tip="移除"><i class="pi pi-times"></i></button></div>`).join("");
      return `<div class="lo-col" data-pass="${pass}"><div class="lo-col-h">${name}</div>${glob}${own}
        <button class="lr-add" data-lora-add="${pass}"><i class="pi pi-plus"></i>添加</button></div>`;
    };
    return `<section class="sec sec-lora"><details class="lo surface" data-fold data-open="${open}"${open ? " open" : ""}>
      <summary class="lo-sum"><i class="pi pi-angle-right lo-arrow"></i><b>LoRA</b><span class="lo-shut">${summary}</span><span class="lo-sep lo-opened t3 lr-hint" data-tip="拖动滑块可在 -2～2 之间调节，每次变化 0.05。点击右侧数值框可输入 -10～10，用方向键可微调 0.01。">滑块 -2～2 · 输入 -10～10</span>
        <button class="btn is-ghost sm lo-opened" data-ed="inherit-lora" ${reason ? "disabled" : ""} data-tip="${reason || "按编排顺序沿用上一段的一采和二采 LoRA"}">沿用上段 LoRA</button></summary>
      <div class="fold-body"${open ? "" : " hidden inert"}><div class="lo-body">${col("first", "一采")}${col("second", "二采")}</div></div></details></section>`;
  }

  // ---------- prompt (§5.6): same toolset as ximiao “H3 提示词” ----------
  const PR = DT.promptRules;
  const FONT_KEY = "dt.prompt.font";
  fontSize = (() => { const v = +localStorage.getItem(FONT_KEY); return v >= 11 && v <= 28 ? v : 13; })();
  let pmenu = null; // @ / # menu state

  function promptHtml(s, g) {
    const lang = g.lang || "auto";
    return `<section class="sec ed-prompt"><div class="sec-h"><h3 id="promptLabel">提示词</h3>
      <div class="pt-tools">
        <div class="pt-dlg"><button class="btn sm pt-dbtn" data-ed="dialog" data-kbd="Ctrl+D" data-tip="选中台词后点击套上 <d>[语言] …</d>，再点一次取消"><i class="pi pi-comment"></i><span class="pt-dtext">添加对白结构</span><code>&lt;d&gt;</code></button>
          <select class="field sm pt-lang" data-ed="lang" aria-label="对白语言" data-tip="对白语言 · 自动 = 按台词文字判断">${PR.LANGS.map(([v, n]) => `<option value="${v}"${lang === v ? " selected" : ""}>${n}</option>`).join("")}</select></div>
        <button class="btn sm is-ghost" data-ed="tpl" data-tip="插入首尾帧或多参考的字段结构"><i class="pi pi-list"></i>结构<i class="pi pi-angle-down"></i></button>
        <button class="btn sm is-ghost" data-ed="outline" aria-haspopup="dialog" aria-label="分段定位" data-tip="定位原文段落与切镜"><i class="pi pi-compass"></i>定位<i class="pi pi-angle-down"></i></button>
        <span class="pt-gap"></span>
        <button class="btn sm" data-ed="llm" data-tip="复制这一段的素材、时长、画面、接续信息和上一段提示词，交给提示词技能"><i class="pi pi-clipboard"></i>复制信息汇总</button>
        <button class="icon-btn sm" data-ed="copy" data-tip="复制提示词"><i class="pi pi-copy"></i></button>
        <span class="sep"></span>
        <div class="pt-font" role="group" aria-label="正文字号"><button class="icon-btn sm" data-ed="font-" data-tip="缩小字号"${fontSize <= 11 ? " disabled" : ""}><i class="pi pi-minus"></i></button>
          <button class="icon-btn sm font-val" data-ed="font0" data-tip="恢复默认字号 13" aria-label="恢复默认字号 13">${fontSize}</button>
          <button class="icon-btn sm" data-ed="font+" data-tip="放大字号"${fontSize >= 28 ? " disabled" : ""}><i class="pi pi-plus"></i></button>
          <button type="button" class="icon-btn sm" data-ed="reading"><i class="pi pi-expand"></i></button></div></div></div>
      <div class="pt-box" style="--pt-font:${fontSize}px"><div class="pt-back" aria-hidden="true"></div>
        <textarea spellcheck="false" aria-labelledby="promptLabel" aria-describedby="promptFoot" placeholder="把提示词技能的输出粘贴到这里，按 @ 引用素材，按 # 插入对白">${esc(g.prompt)}</textarea></div>
      <div class="pt-foot" id="promptFoot"></div></section>`;
  }

  // Known independent reference labels for this segment.
  function knownLabels(g,text) {
    const lab = M.labels(g.refs), kinds = new Map();
    lab.image.forEach((l) => kinds.set(l, "image")); lab.video.forEach((l) => kinds.set(l, "video"));
    // Existing audio tags are opaque to the director. Never derive them from card positions.
    for(const tag of text.match(/<Audio \d+>/g)||[]) kinds.set(tag,"audio");
    return { kinds, known: new Set(kinds.keys()) };
  }
  function refItems(g) {
    const lab = M.labels(g.refs), lib = DT.data.library, out = [];
    const short = (l) => l.slice(1, -1).replace("Picture ", "P").replace("Audio ", "A").replace("Video ", "V");
    g.refs.image.forEach((r, i) => { const it = lib.image.find((x) => x.id === r.id); out.push({ kind: "image", kindName: "图片", label: lab.image[i], short: short(lab.image[i]), name: it?.name || "已删除", purpose: r.purpose, thumb: it?.src }); });
    g.refs.video.forEach((r, i) => { const it = lib.video.find((x) => x.id === r.id); out.push({ kind: "video", kindName: "视频", label: lab.video[i], short: short(lab.video[i]), name: it?.name || "已删除", purpose: r.purpose, thumb: it?.poster }); });
    return out;
  }

  // In-box highlighting, the status line, the dialogue button state and the cast “used” marks.
  // M7.1: read only the current textarea, never persist inferred associations.
  function readerToken(x) {
    const body=PR.syntaxHTML(x.t,esc,true);
    return x.c ? '<mark class="is-'+x.c+'">'+body+'</mark>' : body;
  }
  function definitions(text) {
    let inside=false, row;
    const rows=[];
    for(const m of text.matchAll(/^.*$/gm)){
      const head=m[0].match(/^\s*(subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)\s*[:：]\s*/i);
      if(head){inside=head[1].toLowerCase()==="subject_definitions";row=null}
      if(!inside)continue;
      const line=m[0].slice(head?.[0].length||0);
      const key=line.match(/^\s*(?:[-*]\s*)?(<(?:Subject|Audio) \d+>)/)?.[1];
      if(key){
        row={key,offset:m.index+m[0].indexOf(key),body:line.slice(line.indexOf(key)+key.length).trim()};
        rows.push(row);
      }else if(row&&line.trim())row.body+=" "+line.trim();
    }
    return rows;
  }
  function readerContent(box,ta,key) {
    const rows=definitions(ta.value), g=G(), items=refItems(g);
    const subject=key.startsWith("<Subject"), audio=key.startsWith("<Audio");
    const matches=rows.filter(d=>d.key===key);
    const add=(tag,txt,cls="")=>{
      const el=document.createElement(tag);el.textContent=txt;el.className=cls;target.append(el);return el;
    };
    let target=box;
    const head=add("div","","rr-head"), body=add("div","","rr-body"), foot=add("div","","rr-foot");
    target=head;
    add("strong",key.slice(1,-1));
    const count=add("small","");

    const pin=add("button","","rr-pin");
    pin.innerHTML='<i class="pi pi-thumbtack" aria-hidden="true"></i>';
    function showPin(){
      pin.setAttribute("aria-pressed",String(pinReader));
      pin.title=pinReader?"取消固定":"固定查看 · Ctrl + 单击标签";
      pin.setAttribute("aria-label",pin.title);
    }
    pin.onclick=()=>{pinReader=!pinReader;showPin()};
    showPin();
    const close=add("button","×","reader-close");
    close.setAttribute("aria-label","关闭预览");close.onclick=hideReader;
    target=body;
    const destinations=new Set();
    function jump(d,label){
      if(destinations.has(d.offset))return;
      destinations.add(d.offset);
      const previous=target;target=foot;

      add("button",label,"reader-jump").onclick=()=>{
        locateText(ta,d);
      };
      target=previous;
    }
    function description(text,label){
      const panel=add("div","","rr-note");
      target=panel;add("small",label);
      const para=add("p",text);
      if(text.length>40){
        para.className="rr-short";
        const toggle=add("button","展开全文","rr-toggle");
        toggle.setAttribute("aria-expanded","false");requestAnimationFrame(()=>{if(para.isConnected&&para.classList.contains("rr-short")&&para.scrollHeight<=para.clientHeight){para.classList.remove("rr-short");toggle.remove()}});
        toggle.onclick=()=>{
          const short=para.classList.toggle("rr-short");
          toggle.textContent=short?"展开全文":"收起";
          toggle.setAttribute("aria-expanded",String(!short));
        };
      }
      target=body;
    }
    function card(code,name,purpose,kind){
      target=body;
      const row=add("div","","rr-card rr-"+kind);
      target=row;
      const info=add("div","","rr-info");
      target=info;
      add("small",code);add("b",name);add("span",purpose||"未设置","rr-tag");
      target=row;
      return row;
    }
    if(subject&&!matches.length)add("p","未在 subject_definitions 中找到定义");
    if(matches.length>1)add("p","存在重复定义，请核对");
    for(const d of matches){
      const num=matches.length>1?" "+(matches.indexOf(d)+1):"";
      description(d.body||"定义为空",(subject?"主体定义":"声音描述")+num);jump(d,"定位定义"+num);
      for(const k of new Set(d.body.match(/<Subject \d+>/g))){
        for(const other of rows.filter(x=>x.key===k&&x!==d))jump(other,"关联 "+k.slice(1,-1));
      }
    }
    if(subject){
      for(const d of rows.filter(x=>x.key.startsWith("<Audio")&&x.body.includes(key))){
        description(d.body,"声音关联 · "+d.key.slice(1,-1));jump(d,"定位声音描述");
      }
    }else{
      for(const d of rows.filter(x=>x.key.startsWith("<Subject")&&x.body.includes(key)))jump(d,"定位 "+d.key.slice(1,-1));
    }
    const keys=subject?[...new Set(matches.flatMap(d=>d.body.match(/<(?:Picture|Video) \d+>/g)||[]))]:audio?[]:[key];
    if(subject&&matches.length&&!keys.length)add("p","未直接引用图片或视频");
    count.textContent=subject?keys.length+" 项素材":audio?g.refs.audio.length+" 项独立音频":destinations.size+" 处定义";
    for(const k of keys){
      target=body;
      const item=items.find(i=>i.label===k);
      if(!item){add("p",k+" · 本段未出场");continue}
      const {kind,name,purpose,short,thumb}=item;
      const r=g.refs[kind][M.labels(g.refs)[kind].indexOf(k)];
      const it=DT.data.library[kind].find(x=>x.id===r.id);
      const compact=kind==="image"&&keys.length>1;
      const row=card(short,name,purpose,compact?"thumb":kind);
      if(kind==="video"&&it?.dur)add("small",durText(it.dur));
      if(!it?.src){add("p","素材不可用");continue}
      const media=add(kind==="image"?"img":"video","");
      if(kind==="video"){
        media.controls=true;media.preload="none";if(thumb)media.poster=thumb;
        media.onplay=()=>box.querySelectorAll("video").forEach(v=>{if(v!==media)v.pause()});
      }else media.alt=name;
      media.onerror=()=>{media.replaceWith(document.createTextNode("预览不可用"))};
      const code=row.querySelector(".rr-info small");
      const slot=document.createElement("button");
      slot.className="rr-slot";slot.textContent=short;
      slot.insertAdjacentHTML("beforeend",'<i class="pi pi-arrow-up-right" aria-hidden="true"></i>');
      slot.title="定位出场卡 "+short;slot.setAttribute("aria-label",slot.title);
      slot.onclick=()=>{
        const tile=links.get(k)?.tile;
        hideReader();
        if(!tile?.isConnected)return;
        if(readingMode)toggleReading();
        const fold=tile.closest(".cg")?.querySelector("[data-cfold]");
        if(fold?.getAttribute("aria-expanded")==="false")fold.click();
        requestAnimationFrame(()=>{
          tile.scrollIntoView({block:"center",inline:"nearest"});
          tile.focus({preventScroll:true});
          if(!matchMedia("(prefers-reduced-motion: reduce)").matches)
            tile.animate([{outline:"2px solid var(--accent)"},{outline:"2px solid transparent"}],900);
        });
      };
      code.replaceWith(slot);
      if(compact)row.prepend(media);
      media.src=it.src;
    }
    if(audio){
      add("p","本段独立音频 · 请按内容核对，编号不代表绑定");
      if(!g.refs.audio.length)add("p","暂无独立音频");
      g.refs.audio.forEach((r,i)=>{
        const it=DT.data.library.audio.find(x=>x.id===r.id);
        card("A"+(i+1),it?.name||"不可用",r.purpose,"audio");
        if(!it?.src)return;
        add("small",(+r.start||0)+"s – "+(aEnd(r,it)||"结束")+"s");
        const el=add("div","");el.innerHTML=audioStrip(r,it);
        const strip=el.firstElementChild;
        strip.readerData={kind:"audio",r,it:{...it}};waveObserver.observe(strip);
      });
    }
  }
  let reader,anchor,opening,leaving,watch;
  let pinReader=false;
  function hideReader(){
    pinReader=false;
    if(anchor&&linkedTile===anchor.dataset.reader)clearLinks();
    clearTimeout(opening);clearTimeout(leaving);cancelAnimationFrame(watch);
    if(reader){
      if(playing&&reader.contains(playing.strip))silence();
      reader.querySelectorAll(".m45-strip").forEach(s=>waveObserver.unobserve(s));
      reader.querySelectorAll("video").forEach(v=>v.pause());
      reader.remove();
    }
    reader=anchor=null;
  }
  // Direct reference positions are rebuilt from the editor's own highlight layer.
  let links=new Map(), linkedTile, lastJump;
  function clearLinks(){
    if(!linkedTile)return;
    document.querySelectorAll(".pt-linked").forEach(el=>el.classList.remove("pt-linked"));
    linkedTile=null;
  }
  function indexLinks(text){
    clearLinks();lastJump=null;links=new Map();
    for(const tile of document.querySelectorAll("#cast .tile[data-insert]:not(.is-audio)")){
      const key=tile.dataset.insert;
      if(!/^<(Picture|Video) \d+>$/.test(key))continue;
      const marks=Array.from(document.querySelectorAll('#editor .pt-back [data-reader="'+key+'"]'));
      const code=tile.querySelector(".tile-media code,.pt-ref-btn");
      if(!code)continue;
      const short=key.replace(/<(P|V)\w+ (\d+)>/,"$1$2");
      const offsets=[];
      for(let i=text.indexOf(key);i>=0;i=text.indexOf(key,i+key.length))offsets.push(i);
      links.set(key,{tile,marks,offsets});
      if(!offsets.length){
        if(code.matches("button")){
          const plain=document.createElement("code");plain.textContent=short;code.replaceWith(plain);
        }
        continue;
      }
      const badge=code.matches("button")?code:document.createElement("button");
      badge.className="pt-ref-btn";badge.type="button";
      badge.textContent=short;
      const total=document.createElement("span");total.textContent=offsets.length;
      badge.append(total);
      badge.dataset.tip=short+" · "+offsets.length+" 处直接引用，点击依次定位";
      badge.setAttribute("aria-label",badge.dataset.tip);
      if(badge!==code)code.replaceWith(badge);
    }
  }
  function markLinks(key,ta){
    if(linkedTile===key)return;
    clearLinks();
    const keys=new Set([key]);
    if(key.startsWith("<Subject")){
      for(const row of definitions(ta.value)){
        if(row.key===key)for(const ref of row.body.match(/<(Picture|Video) \d+>/g)||[])keys.add(ref);
      }
    }
    for(const label of keys){
      const link=links.get(label);
      if(!link?.marks.length)continue;
      linkedTile=key;
      link.tile.classList.add("pt-linked");
      link.marks.forEach(mark=>mark.classList.add("pt-linked"));
    }
  }
  function nextReference(key){
    const ta=$("#editor .ed-prompt textarea"), entry=links.get(key);
    if(!entry?.offsets.length||!ta||!entry.tile.isConnected)return;
    const {offsets}=entry;
    const again=lastJump?.key===key&&ta.selectionStart===offsets[lastJump.index]&&ta.selectionEnd===ta.selectionStart+key.length;
    const index=again?(lastJump.index+1)%offsets.length:0;
    const offset=offsets[index];
    if(ta.value.slice(offset,offset+key.length)!==key)return;
    locateText(ta,{key,offset});
    lastJump={key,index};
    if(offsets.length>1)DT.toast(key.slice(1,-1)+" · 第 "+(index+1)+" / "+offsets.length+" 处");
  }
  function bindLinks(){
    document.addEventListener("pointerover",e=>{
      if(e.pointerType==="touch"||e.buttons)return;
      const tile=e.target.closest("#cast .tile[data-insert]:not(.is-audio)");
      if(tile)markLinks(tile.dataset.insert);
    });
    document.addEventListener("pointerout",e=>{
      const tile=e.target.closest("#cast .tile[data-insert]");
      if(tile&&!tile.contains(e.relatedTarget))clearLinks();
    });
    document.addEventListener("click",e=>{
      const badge=e.target.closest(".pt-ref-btn");
      if(!badge)return;
      e.preventDefault();e.stopPropagation();
      nextReference(badge.closest(".tile").dataset.insert);
    },true);
    window.addEventListener("blur",clearLinks);
    document.addEventListener("dragstart",clearLinks,true);
  }

  function bindReader(){
    bindLinks();
    function inspect(e,fix=false){
      if(e.pointerType==="touch"||(!fix&&e.buttons))return;
      if(reader?.contains(e.target)){clearTimeout(leaving);leaving=null;return}
      if(pinReader&&!fix)return;
      const ta=e.target.closest("#editor .pt-box textarea");
      let hit,idx;
      if(ta)for(const el of ta.parentElement.querySelectorAll("[data-reader]")){
        idx=Array.from(el.getClientRects()).findIndex(r=>e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom);
        if(idx>=0){hit=el;break}
      }
      if(!hit){
        if(fix)return;
        if(!e.target.closest("#cast .tile")&&!reader)clearLinks();
        if(!reader)hideReader();
        else if(!leaving)leaving=setTimeout(hideReader,300);
        return;
      }
      clearTimeout(leaving);leaving=null;
      if(fix){e.preventDefault();e.stopPropagation()}
      if(!fix&&hit===anchor){markLinks(hit.dataset.reader,ta);return}
      hideReader();pinReader=fix;anchor=hit;markLinks(hit.dataset.reader,ta);
      opening=setTimeout(()=>{
        if(!hit.isConnected||!G())return hideReader();
        reader=document.createElement("aside");reader.className="prompt-reader glass";
        reader.setAttribute("role","dialog");reader.setAttribute("aria-label","提示词反查");
        document.body.append(reader);readerContent(reader,ta,hit.dataset.reader);
        function position(){
          const r=hit.getClientRects()[idx],a=ta.getBoundingClientRect();
          if(!r||r.bottom<a.top||r.top>a.bottom||r.bottom<0||r.top>innerHeight)return hideReader();
          const below=innerHeight-r.bottom>Math.min(548,r.top);
          reader.style.maxHeight=Math.min(530,(below?innerHeight-r.bottom:r.top)-18)+"px";
          reader.style.left=Math.max(8,Math.min(innerWidth-reader.offsetWidth-8,r.left-12))+"px";
          reader.style.top=(below?r.bottom+6:r.top-reader.offsetHeight-6)+"px";
          watch=requestAnimationFrame(position);
        }
        position();
      },fix?0:280);
    }
    document.addEventListener("pointermove",e=>inspect(e));
    document.addEventListener("pointerdown",e=>{
      if(reader?.contains(e.target))return;
      hideReader();
      if(e.ctrlKey&&e.button===0&&e.target.closest("#editor .pt-box textarea"))inspect(e,true);
    },true);
    document.addEventListener("keydown",e=>{
      if(DT.u.composing(e))return;
      if(reader&&e.key==="Escape"){e.stopPropagation();e.preventDefault();hideReader()}
      else if(!reader?.contains(e.target))hideReader();
    },true);
    window.addEventListener("blur",hideReader);
    document.documentElement.addEventListener("pointerleave",()=>{if(!pinReader)hideReader()});
  }




  // A baseline exists only after explicit review, for this page lifetime.
  const reviewedSlots=new Map();
  function slotReview(g,text,details=false){
    const id=JSON.stringify([S().id,g.id]), base=reviewedSlots.get(id);
    const labels=M.labels(g.refs), current=new Map(), rows=[];
    for(const kind of ["image","video"]){
      const lib=details&&new Map(DT.data.library[kind].map(it=>[it.id,it]));
      for(const [i,r] of g.refs[kind].entries()){
        const it=details?lib.get(r.id):null;
        current.set(labels[kind][i],{kind,id:r.id,name:it?.name||"素材不可用",thumb:kind==="image"?it?.src:it?.poster});
      }
    }
    for(const key of new Set(text.match(/<(?:Picture|Video) \d+>/g)||[])){
      const now=current.get(key), old=base?.get(key);
      const kind=key.startsWith("<Video")?"video":"image";
      const code=(kind==="image"?"P":"V")+key.match(/\d+/)[0];
      rows.push({key,kind,code,now,old,changed:!!(old&&now&&old.id!==now.id),offset:text.indexOf(key)});
    }
    const missing=rows.filter(x=>!x.now).length, changed=rows.filter(x=>x.changed).length;
    return {id,base,current,rows,missing,changed};
  }
  function reviewButton(g,text){
    const {rows,missing,changed}=slotReview(g,text);
    if(!rows.length)return;
    for(const row of rows)if(row.changed){
      for(const mark of links.get(row.key)?.marks||[])mark.classList.add("slot-shift");
    }
    const foot=$("#promptFoot"), btn=document.createElement("button");
    btn.type="button";btn.className="slot-check";
    btn.dataset.ed="review";btn.setAttribute("aria-haspopup","dialog");
    const status=[missing&&("缺槽 "+missing),changed&&("变化 "+changed)].filter(Boolean).join(" · ");
    btn.textContent=status?"核对 · "+status:"引用核对";
    btn.dataset.tip="核对图片和视频的实际出场对应";
    btn.classList.toggle("missing",!!missing);btn.classList.toggle("changed",!!changed&&!missing);
    foot.insertBefore(btn,foot.querySelector(".pt-stat"));
  }
  function openReview(anchor){
    hideReader();
    const g=G(), ta=$("#editor .ed-prompt textarea"), text=ta.value;
    const {id,base,current,rows,missing,changed}=slotReview(g,text,true);
    const body=h('<div class="pop-body slot-review"><div class="pop-title">引用核对</div><div class="slot-list"></div><div class="slot-actions"></div></div>');
    const list=body.children[1], actions=body.lastElementChild;
    const add=(parent,tag,value,cls="")=>{
      const el=document.createElement(tag);el.className=cls;el.textContent=value;parent.append(el);return el;
    };
    add(body.firstElementChild,"small",rows.length+" 个引用槽位");
    const desc=add(body,"div",!base?"请核对实际出场素材。确认后仅在本页记住本段对应。":
      changed?"已确认 → 当前 · "+changed+" 处变化":"对照本页已确认的出场顺序","slot-desc");
    body.insertBefore(desc,list);
    function action(parent,label,fn,cls=""){
      const btn=add(parent,"button",label,"btn sm "+cls);
      btn.type="button";
      btn.onclick=()=>{
        DT.pop.close("replace");
        if(G()===g&&ta.isConnected&&ta.value===text&&anchor.isConnected&&reviewedSlots.get(id)===base)fn();
      };
      return btn;
    }
    function item(parent,s){
      const cell=add(parent,"div","","slot-item");
      if(s.thumb){
        const img=add(cell,"img","");img.alt="";img.onerror=()=>img.remove();img.src=s.thumb;
      }
      add(cell,"span",s.name);
    }
    const rank=r=>!r.now?0:r.changed?1:2;
    rows.sort((a,b)=>rank(a)-rank(b));
    for(const row of rows){
      const line=add(list,"div","","slot-line"+(row.changed?" swapped":""));
      const jump=action(line,row.code,()=>locateText(ta,row),"slot-code");
      jump.dataset.tip="定位到 "+row.code+" 首次引用";
      jump.setAttribute("aria-label",jump.dataset.tip);
      if(!row.now){
        add(line,"span","未出场","slot-bad");
        action(line,row.kind==="image"?"补充图片":"补充视频",()=>{if(readingMode)toggleReading();castDialog(row.kind)});
      }else{
        if(row.changed){item(line,row.old);add(line,"span","→")}
        item(line,row.now);
      }
    }
    for(const kind of ["image","video"]){
      if(!rows.some(r=>r.kind===kind&&r.changed))continue;
      const ids=[...base.values()].filter(x=>x.kind===kind).map(x=>x.id);
      const refs=g.refs[kind], byId=new Map(refs.map(r=>[r.id,r]));
      if(ids.length===refs.length&&byId.size===ids.length&&new Set(ids).size===ids.length&&ids.every(x=>byId.has(x))){
        action(actions,kind==="image"?"还原图片顺序":"还原视频顺序",()=>commitRefs(g,kind,ids.map(x=>byId.get(x)),"还原已确认顺序"),"is-ghost");
      }
    }
    if(missing)add(actions,"small","补齐缺失槽位后可确认");
    else action(actions,"确认当前对应",()=>{
      reviewedSlots.set(id,current);checkPrompt();DT.toast("已确认本段对应 · 刷新页面后重置");
    },"slot-confirm");
    DT.pop.open(anchor,body,{side:"top",align:"end",label:"引用核对"});
  }

  function checkPrompt() {
    hideReader();
    const g = G(), ta = $("#editor .ed-prompt textarea"); if (!ta) return;
    const { kinds, known } = knownLabels(g,ta.value), text = ta.value;
    $("#editor .pt-back").innerHTML = PR.tokens(text, kinds, known).map(readerToken).join("") + "\n";
    syncBack();
    const issues = PR.problems(text, known), used = new Set(text.match(/<(?:Picture|Video|Audio) \d+>/g) || []);
    const n = [...used].filter((x) => known.has(x)).length;
    $("#editor .pt-box").classList.toggle("has-error", issues.length > 0);
    ta.setAttribute("aria-invalid", String(issues.length > 0));
    const otherIssues=PR.missingLabels(text,known).length?issues.slice(1):issues;
    $("#promptFoot").innerHTML = (otherIssues.length
      ? `<button class="pt-warn" data-ed="jump" data-at="${otherIssues[0].at}" data-tip="定位到第一个问题"><i class="pi pi-exclamation-triangle"></i>${esc(otherIssues.map((x) => x.msg).join("；"))}</button>`
      : `<span class="pt-hints"><kbd>@</kbd>引用素材<kbd>#</kbd>插对白<kbd>Ctrl+D</kbd>开关对白</span>`)
      + `<span class="pt-stat">${n ? `已引用 ${n} · ` : ""}${text.length} 字</span>`;
    $$("#editor .tile[data-insert]").forEach((t) => t.classList.toggle("is-used", used.has(t.dataset.insert)));
    indexLinks(text);
    reviewButton(g,text);
    dialogueState();
  }
  let promptSizeObserver;
  function observePromptSize(ta) {
    promptSizeObserver ??= new ResizeObserver(() => syncBack());
    promptSizeObserver.disconnect();
    if (ta) {
      promptSizeObserver.observe(ta);
      syncBack();
    }
  }
  function syncBack() {
    const ta = $("#editor .ed-prompt textarea"), bk = $("#editor .pt-back"); if (!ta || !bk) return;
    bk.style.right = `${ta.offsetWidth - ta.clientWidth}px`;
    bk.scrollTop = ta.scrollTop;
  }
  function dialogueState() {
    const ta = $("#editor .ed-prompt textarea"), btn = $("#editor .pt-dbtn"); if (!ta || !btn) return;
    const inside = PR.insideDialogue(ta.value, ta.selectionStart, ta.selectionEnd);
    btn.classList.toggle("is-on", inside); btn.setAttribute("aria-pressed", inside);
    btn.querySelector(".pt-dtext").textContent = inside ? "取消对白结构" : "添加对白结构";
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd).trim(), auto = $("#editor .pt-lang option[value=auto]");
    if (auto) auto.textContent = sel && !inside ? `自动 · ${PR.LANGS.find(([v]) => v === PR.detectLanguage(sel))[1]}` : "自动";
  }

  // Replace the textarea content as one undoable edit and keep the caret.
  function setPrompt(text, start, end, label) {
    const ta = $("#editor .ed-prompt textarea"), g = G(), scroll = ta.scrollTop;
    touch(label);
    ta.focus(); ta.value = text; ta.setSelectionRange(start, end); ta.scrollTop = scroll;
    g.prompt = text; checkPrompt(); changed(); refreshFootButtons();
  }
  function refreshFootButtons() { const g = G(); $$("#editor [data-ed=draft], #editor [data-ed=full]").forEach((b) => (b.disabled = !g.prompt.trim())); }
  function insertAtCursor(text) {
    const ta = $("#editor .ed-prompt textarea"), a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a;
    const after = ta.value.slice(b, b + 1), add = /<(Picture|Video|Audio) \d+>/.test(text) && after !== " " ? " " : "";
    const next = ta.value.slice(0, a) + text + add + ta.value.slice(b), caret = a + text.length + add.length + (add ? 0 : after === " " && /<(Picture|Video|Audio)/.test(text) ? 1 : 0);
    setPrompt(next, caret, caret, "插入素材编号");
  }
  function toggleDialogue() {
    const ta = $("#editor .ed-prompt textarea"), g = G();
    const r = PR.toggleDialogue(ta.value, ta.selectionStart, ta.selectionEnd, g.lang || "auto");
    setPrompt(r.text, r.start, r.end, r.removed ? "取消对白结构" : "添加对白结构");
  }
  function locateText(ta,d){
    const back=ta.parentElement.querySelector(".pt-back");
    const walk=document.createTreeWalker(back,NodeFilter.SHOW_TEXT);
    let n,pos=d.offset;
    while((n=walk.nextNode())&&pos>=n.length)pos-=n.length;
    if(!n)return;
    const range=document.createRange();range.setStart(n,pos);range.setEnd(n,pos+1);
    const top=range.getBoundingClientRect().top-ta.getBoundingClientRect().top;
    hideReader();ta.focus({preventScroll:true});ta.setSelectionRange(d.offset,d.offset+d.key.length);
    ta.scrollTop+=top-32;syncBack();
  }
  // Ephemeral offsets into the unmodified textarea value.
  function promptOutline(text) {
    const labels={
      subject_definitions:"主体定义", summary:"摘要", retention_analysis:"保留分析",
      detailed_description:"详细描述", overall_soundscape:"整体声音", non_diegetic_music:"背景音乐",
      integrated_multimodal_description:"综合描述"
    };
    const rows=[], notes=[], counts=new Map();
    let field, dialogue=false;
    for(const m of text.matchAll(/^.*$/gm)){
      const line=m[0], inside=dialogue;
      for(const tag of line.matchAll(/<\/?d>/gi))dialogue=tag[0][1]!=="/";
      if(inside)continue;
      const head=/^\s*([a-z_]+)\s*[:：]/i.exec(line);
      let start=0;
      if(head){
        if(!Object.hasOwn(labels,head[1].toLowerCase()))continue;field=head[1].toLowerCase();

        const count=(counts.get(field)||0)+1;
        counts.set(field,count);
        rows.push({field,key:head[1],offset:m.index+line.indexOf(head[1]),name:labels[field],count});
        start=head[0].length;
      }
      if(field!=="detailed_description")continue;
      const shot=/^\s*(\[Shot\s+(\d+)\])(?:\s*(?:at\s+)?(\d{1,2}:\d{2}(?:\.\d+)?))?/i.exec(line.slice(start));
      if(shot)rows.push({key:shot[1],name:"Shot "+shot[2],offset:m.index+line.indexOf(shot[1],start),time:shot[3]||""});
    }
    const {reference,keyframes}=PR.TEMPLATES;
    const full=reference.slice(0,4).some(k=>counts.has(k));
    const schema=full?reference:counts.has(keyframes[0])?keyframes:[];
    const missing=schema.filter(k=>!counts.has(k));
    if(missing.length)notes.push("缺少 "+missing.map(k=>labels[k]).join("、"));
    const repeated=[...counts.keys()].filter(k=>counts.get(k)>1);
    if(repeated.length)notes.push("重复 "+repeated.map(k=>labels[k]).join("、"));
    let last=-1;
    for(const k of counts.keys()){
      const index=schema.indexOf(k);
      if(index<0)continue;
      if(index<last){notes.push("段落顺序请核对 · "+labels[k]);break}
      last=index;
    }
    return {rows,notes};
  }
  function navigationMenu(anchor){
    hideReader();
    const ta=$("#editor .ed-prompt textarea"), text=ta.value;
    const {rows,notes}=promptOutline(text);
    const shots=rows.filter(row=>!row.field).length;
    const content=h('<div class="pop-body pt-nav"><div class="pop-title">分段定位</div><div class="pt-index"></div></div>');
    const list=content.lastElementChild;
    const total=document.createElement("small");
    total.textContent=(rows.length-shots)+" 段 · "+shots+" 镜";
    content.firstElementChild.append(total);
    const active=rows.findLast(row=>row.offset<=ta.selectionStart);
    for(const row of rows){
      const btn=document.createElement("button");
      btn.type="button";btn.className=row.field?"nav-field":"nav-shot";
      if(active===row)btn.setAttribute("aria-current","location");
      const icon=document.createElement("i");
      icon.className=row.field?"pi pi-bookmark":"pi pi-video";
      btn.append(icon,row.name);
      const hint=document.createElement("small");
      hint.textContent=row.field?(row.count>1?"第 "+row.count+" 处":""):row.time;
      btn.append(hint);
      btn.onclick=()=>{
        DT.pop.close("replace");
        if(ta.isConnected&&ta.value===text)locateText(ta,row);
      };
      list.append(btn);
    }
    if(!rows.length)list.textContent="未识别到标准段头，可继续自由编辑。";
    if(notes.length){
      const note=document.createElement("div");
      note.className="nav-note";
      note.textContent=notes.join("\n")+"\n仅供核对，不影响生成";
      content.append(note);
    }
    const pop=DT.pop.open(anchor,content,{side:"bottom",align:"start",label:"分段定位"});
    if(pop&&list.scrollHeight>list.clientHeight){
      const current=list.querySelector("[aria-current]");
      if(current){
        list.scrollTop=current.getBoundingClientRect().top-list.getBoundingClientRect().top-40;
        current.focus({preventScroll:true});
      }
    }
  }


  function templateMenu(anchor) {
    DT.menu.atElement([
      { label: "添加首尾帧结构（三段）", icon: "pi-images", run: () => applyTemplate("keyframes") },
      { label: "添加多参考结构（六段）", icon: "pi-clone", run: () => applyTemplate("reference") },
    ], anchor);
  }
  function applyTemplate(kind) {
    const ta = $("#editor .ed-prompt textarea"), r = PR.insertTemplate(ta.value, ta.selectionStart, ta.selectionEnd, kind);
    setPrompt(r.text, r.start, r.end, kind === "keyframes" ? "添加首尾帧结构" : "添加多参考结构");
  }

  // ---------- @ / # menu at the caret ----------
  function suggest() {
    const ta = $("#editor .ed-prompt textarea"); if (!ta) return;
    const c = ta.selectionStart === ta.selectionEnd ? ta.selectionStart : -1;
    const m = c < 0 ? null : PR.triggerAt(ta.value, c, "@") || PR.triggerAt(ta.value, c, "#");
    if (!m) return closeMenu();
    const g = G();
    const items = m.char === "#" ? PR.filterLanguages(m.query).map((l) => ({ dialogue: l.value, name: l.name }))
      : PR.filterItems(refItems(g), m.query);
    const keep = pmenu && pmenu.char === m.char && pmenu.query === m.query ? pmenu.active : null;
    let active = keep ?? 0;
    if (keep == null && m.char === "#") { const want = (g.lang || "auto") === "auto" ? "Chinese" : g.lang; active = Math.max(0, items.findIndex((x) => x.dialogue === want)); }
    pmenu = { ...m, items, active: Math.min(active, Math.max(0, items.length - 1)) };
    drawMenu();
  }
  function drawMenu() {
    let el = $(".pt-menu");
    if (!el) {
      el = h(`<div class="pt-menu" role="listbox"></div>`);
      document.body.append(el);
      el.addEventListener("pointerdown", (e) => e.preventDefault());
      el.addEventListener("pointermove", (e) => {
        if (e.pointerType === "touch") return;
        const row = e.target.closest(".pt-opt");
        if (!row || !pmenu || pmenu.active === +row.dataset.pi) return;
        pmenu.active = +row.dataset.pi;
        el.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
        row.setAttribute("aria-selected", "true");
      });
      el.addEventListener("click", (e) => { const r = e.target.closest("[data-pi]"); if (r) pickMenu(+r.dataset.pi); });
    }
    const { items, char, active } = pmenu;
    el.innerHTML = `<div class="pt-mh"><i class="pi ${char === "#" ? "pi-comment" : "pi-at"}"></i>${char === "#" ? "插入对白结构" : "引用出场素材"}<code>${char === "#" ? "&lt;d&gt;[…] &lt;/d&gt;" : "@"}</code></div>`
      + (items.length ? items.map((it, i) => it.dialogue
        ? `<div class="pt-opt" role="option" data-pi="${i}" aria-selected="${i === active}"><span class="pt-ot is-dlg"><i class="pi pi-comment"></i></span><span class="pt-otx"><b>${it.name}</b><code>&lt;d&gt;[${it.dialogue}] &lt;/d&gt;</code></span></div>`
        : `<div class="pt-opt" role="option" data-pi="${i}" aria-selected="${i === active}"><span class="pt-ot is-${it.kind}">${it.thumb ? `<img src="${it.thumb}" alt="">` : `<i class="pi ${KIND[it.kind].icon}"></i>`}</span>
          <span class="pt-otx"><b>${esc(it.short)} · ${esc(it.name)}</b><span><code>${esc(it.label)}</code>${esc(it.purpose || "")}</span></span></div>`).join("")
        : `<div class="pt-empty">${char === "#" ? "没有这种语言" : G().refs.image.length + G().refs.audio.length + G().refs.video.length ? "没有匹配的素材" : "这一段还没有出场素材"}</div>`);
    const p = caretPoint(), w = 300;
    el.style.width = `${w}px`; el.style.left = `${Math.max(8, Math.min(p.left, innerWidth - w - 8))}px`;
    const hh = Math.min(el.scrollHeight, 320);
    el.style.top = `${p.bottom + 6 + hh > innerHeight - 8 ? Math.max(8, p.top - hh - 6) : p.bottom + 6}px`;
    el.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }
  function closeMenu() { pmenu = null; $(".pt-menu")?.remove(); }
  function pickMenu(i) {
    const it = pmenu?.items[i]; if (!it) return;
    const ta = $("#editor .ed-prompt textarea"), { start, end } = pmenu;
    closeMenu();
    if (it.dialogue) { const open = `<d>[${it.dialogue}] `, next = ta.value.slice(0, start) + open + "</d>" + ta.value.slice(end); setPrompt(next, start + open.length, start + open.length, "插入对白结构"); }
    else { ta.setSelectionRange(start, end); insertAtCursor(it.label); }
  }
  // Caret position on screen: mirror the textarea text up to the caret (as the original node does).
  function caretPoint() {
    const ta = $("#editor .ed-prompt textarea"), st = getComputedStyle(ta), mirror = document.createElement("div");
    for (const k of ["boxSizing", "fontFamily", "fontSize", "fontWeight", "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderLeftWidth", "tabSize"]) mirror.style[k] = st[k];
    Object.assign(mirror.style, { position: "fixed", left: "-10000px", top: "0", width: `${ta.clientWidth}px`, whiteSpace: "pre-wrap", overflowWrap: "break-word", visibility: "hidden" });
    mirror.textContent = ta.value.slice(0, ta.selectionStart);
    const mk = document.createElement("span"); mk.textContent = "\u200b"; mirror.append(mk); document.body.append(mirror);
    const r = ta.getBoundingClientRect(), b = mirror.getBoundingClientRect(), q = mk.getBoundingClientRect();
    mirror.remove();
    const top = r.top + (q.top - b.top) - ta.scrollTop;
    return { left: r.left + (q.left - b.left), top, bottom: top + parseFloat(st.lineHeight || 20) };
  }
  function promptKey(e) {
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "d") { e.preventDefault(); if (!e.repeat) return toggleDialogue(); return; }
    if(!pmenu&&readingMode&&!document.querySelector(".pop.on,.menu.on")&&e.key==="Escape"&&!e.isComposing&&!e.defaultPrevented){
      e.preventDefault();e.stopPropagation();return toggleReading();
    }
    if (!pmenu) return;
    // Do not let a menu confirmation turn into a generation shortcut.
    if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); return; }
    if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
    const n = pmenu.items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (n) { pmenu.active = (pmenu.active + (e.key === "ArrowDown" ? 1 : n - 1)) % n; drawMenu(); } }
    else if ((e.key === "Enter" || e.key === "Tab") && n) { e.preventDefault(); pickMenu(pmenu.active); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); }
  }

  function contextText(c) {
    const audio = !c.enable_audio_context ? "关闭" : c.audio_context_length === 0 ? `${c.effectiveAudio} 帧（随画面）` :
      `${c.effectiveAudio} 帧${c.effectiveAudio < c.audio_context_length ? `（设 ${c.audio_context_length} 帧）` : ""}`;
    return `画面 ${c.context_length} 帧 · 音频 ${audio}`;
  }
  function contextHtml(s, g = null) {
    const set = g ? g.settings : s.defaults, inherited = M.continuation(s, g, true);
    const source = g ? "剧集默认" : "工作流默认";
    const options = (key, opts, base) => `<option value="">${source} · ${base}</option>${opts.map(([v, label]) => `<option value="${v}"${String(set[key]) === String(v) ? " selected" : ""}>${label}</option>`).join("")}`;
    const audio = inherited.audio_context_length;
    return `<div class="context-form">
      <label><span>画面重叠帧</span><select class="field" data-context="context_length">${options("context_length", [5, 22, 39, 56].map((n) => [n, `${n} 帧`]), `${inherited.context_length} 帧`)}</select></label>
      <label><span>音频接续</span><select class="field" data-context="enable_audio_context">${options("enable_audio_context", [[true, "开启"], [false, "关闭"]], inherited.enable_audio_context ? "开启" : "关闭")}</select></label>
      <label><span>音频参考帧</span><input class="field" type="number" min="0" max="240" step="1" data-context="audio_context_length" value="${set.audio_context_length ?? ""}" placeholder="${source} · ${audio}" aria-describedby="${g ? "seg" : "series"}-context-hint"></label>
      <small class="t3" id="${g ? "seg" : "series"}-context-hint">留空继承，0 跟随画面；音频接续最多使用画面重叠帧数。</small>
      <div class="context-current">${contextText(M.continuation(s, g))}</div>
    </div>`;
  }
  function setContext(set, input) {
    const k = input.dataset.context, v = input.value;
    if (input.validity.badInput) { input.value = set[k] ?? ""; return; }
    if (v === "") delete set[k];
    else set[k] = k === "audio_context_length" ? clamp(Math.round(+v), 0, 240) : k === "enable_audio_context" ? v === "true" : v;
    input.value = set[k] ?? "";
  }
  function refreshContext(root, s, g) {
    const value = contextText(M.continuation(s, g));
    root.querySelector(".context-current").textContent = value;
    const trigger = root.querySelector('[data-ed="context"]');
    if (trigger) trigger.textContent = value;
  }
  function advancedHtml(s, g, wf) {
    const perf=M.performance(s,wf,"keep_video_refs");
    const hasVideo=g.refs.video.length>0;
    const def = (wf && wf.steps) || [6, 4], cur = M.effectiveSteps(s,g,wf), over = !s.rules?.steps && !!g.steps && (g.steps[0] !== def[0] || g.steps[1] !== def[1]);
    return `<details class="adv" data-fold data-open="${!!g._advOpen}"${g._advOpen ? " open" : ""}><summary><i class="pi pi-angle-right"></i>高级<span class="over-dot" data-adv-over="${over}" data-tip="有段落自定义设置"${over || g.keep_video_refs!=null || g.seed != null || g.skipDraftDecode != null ? "" : " hidden"}></span></summary>
      <div class="fold-body"${g._advOpen ? "" : " hidden inert"}><div class="adv-pad">
      ${(wf?.warnings || []).map((msg) => `<div class="t3 is-warn">${esc(msg)}</div>`).join("")}
      <div class="adv-body">
        <label class="num"><span>草稿步数</span><input class="field" type="number" min="1" max="200" value="${cur[0]}" data-steps="0"${wf?.noSteps||s.rules?.steps ? " disabled" : ""}></label>
        <label class="num"><span>精修步数</span><input class="field" type="number" min="1" max="200" value="${cur[1]}" data-steps="1"${wf?.noSteps||s.rules?.steps ? " disabled" : ""}></label>
        ${s.rules?.steps ? `<button class="btn is-ghost sm" data-ed="global-steps"><i class="pi pi-lock"></i>全剧覆盖</button>` : wf?.noSteps ? `<span class="t3">当前工作流没有可用的步数设置</span>` : over ? `<button class="btn is-ghost sm" data-ed="steps-reset">恢复默认（${def[0]} · ${def[1]}）</button>` : `<span class="t3">默认取自工作流 API</span>`}
      </div>
      <div class="adv-context">
        <label>种子 <input class="field" type="text" inputmode="numeric" maxlength="16" pattern="[0-9]+" data-seed value="${esc(g.seed ?? "")}" placeholder="随机" aria-label="固定种子，留空为随机"${wf?.noSeeds ? " disabled" : ""}></label>
        <span class="t3" data-seed-mode>${wf?.noSeeds ? "当前工作流没有可用的种子设置" : g.seed == null ? "每次随机" : "本段固定"}</span>
        <button type="button" class="btn is-ghost sm" data-ed="seed-reset"${g.seed == null || wf?.noSeeds ? " hidden" : ""}>恢复随机</button>
      </div>
      ${perf?`<div class="adv-context adv-draft-decode">
        <label>二采保留参考视频 <select class="field" data-keep-video ${hasVideo?"":"disabled"}>
        <option value="">跟随剧集（${perf.value?"开启":"关闭"}）</option>
        <option value="on" ${g.keep_video_refs===true?"selected":""}>开启</option>
        <option value="off" ${g.keep_video_refs===false?"selected":""}>关闭</option></select></label>
        <span class="t3">${hasVideo?"仅影响二采，独立音频不变。":"本段没有出场视频，添加后可设置。"}</span></div>`:""}
      ${wf ? `<div class="adv-context adv-draft-decode">
        <label>一采草稿解码 <select class="field" data-skip-draft-decode aria-describedby="draft-decode-help"${wf.canSkipDraftDecode ? "" : " disabled"}>
          <option value="">跟随剧集（${s.defaults.skipDraftDecode ? "跳过" : "保留"}）</option>
          <option value="skip"${g.skipDraftDecode === true ? " selected" : ""}>跳过解码</option>
          <option value="keep"${g.skipDraftDecode === false ? " selected" : ""}>保留解码</option>
        </select></label>
        <span class="t3" id="draft-decode-help">${wf.canSkipDraftDecode ? "仅直接出双采精修时生效。仍跑一采，省去草稿视频和一二采对比输出。" : "当前工作流没有可独立关闭的一采草稿输出。"}</span>
      </div>` : ""}
      ${g.after ? `<div class="adv-context"><b>接续设置</b>${contextHtml(s, g)}</div>` : ""}
      </div></div></details>`;
  }
  function refreshAdvancedIndicator(g) {
    const dot = $("#editor [data-adv-over]");
    if (dot) dot.hidden = dot.dataset.advOver !== "true" && g.keep_video_refs==null && g.seed == null && g.skipDraftDecode == null;
  }

  // ---------- popovers ----------
  // Only the range thumb uses track coordinates. All saved values remain seconds or MP.
  function numericRail(host, input, { mp=false, max, value, base, preview, commit, reset }) {
    const points = mp ? [[0,.02],[12,.25],[72,3],[100,8]] : [[0,1],[100,max]];
    const map = (v,i) => {
      const b = Math.max(1, points.findIndex(p=>p[i]>=v));
      const a = points[b-1], z = points[b];
      return a[1-i]+clamp((v-a[i])/(z[i]-a[i]),0,1)*(z[1-i]-a[1-i]);
    };
    const min=points[0][1], unit=mp?" MP":" 秒";
    const ticks=mp?[.02,.25,1,2,3,8]:max===15?[1,5,10,15]:[1,5,10,15,20,25,30];
    host.innerHTML=`<input type="range" min="${min}" max="${max}" step="${mp?"any":.5}" aria-label="${mp?"参考图像素量":"段落时长"}">
      <div class="nr-marks">${ticks.map(n=>`<span style="left:${map(n,1)}%">${n}</span>`).join("")}
      ${base>=min&&base<=max?`<i style="left:${map(base,1)}%" title="默认 ${base}${unit}"></i>`:""}</div>`;
    const bar=host.querySelector("input");
    if(mp){bar.min=0;bar.max=100;}
    bar.disabled=input.disabled;
    bar.title="方向键调节 · "+(mp?"Shift + 方向键微调 0.01 MP · ":"")+"双击恢复默认";
    input.onkeydown=ev=>{
      if(ev.key==="Enter"){ev.preventDefault();ev.stopPropagation();input.blur();}
    };
    let draft=value;
    function show(v) {
      draft=v;
      const pos=map(clamp(v,min,max),1);
      bar.value=mp?pos:v;
      bar.style.setProperty("--p",pos+"%");
      bar.setAttribute("aria-valuetext",v+unit);
      input.value=mp?v.toFixed(2):v;
      preview(v);
    }
    show(value);
    if(mp && !input.dataset.known) {
      input.value="";
      bar.setAttribute("aria-valuetext","工作流未提供数值");
    }
    bar.oninput=ev=>{
      ev.stopPropagation();
      let v=+bar.value;
      if(mp){
        const snap=[base,.25,.5,.75,1,1.25,1.5,2,2.5,3,4,6].find(n=>n>=min&&n<=max&&Math.abs(map(n,1)-v)<.65);
        v=snap??Number(map(v,0).toFixed(2));
      }
      show(v);
    };
    bar.onchange=ev=>{ev.stopPropagation();commit(draft);};
    bar.onkeydown=ev=>{
      const dir={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[ev.key];
      if(!dir)return;
      ev.preventDefault();ev.stopPropagation();
      show(clamp(Number((draft+dir*(mp?(ev.shiftKey ? .01 : .05):.5)).toFixed(2)),min,max));
      commit(draft);
    };
    bar.ondblclick=()=>{if(!bar.disabled)reset();};
    return bar;
  }
  function durPop(anchor) {
    const s = S(), g = G(), v = g.refs.video[0], it = v && DT.data.library.video.find((x) => x.id === v.id);
    const rule=s.rules?.duration;
    const value=()=>M.duration(s,g).seconds;
    const follows=()=>!rule && g.follow;
    const source=rule && (rule.kind==="fixed"?rule.seconds+" 秒":(rule.kind==="video"?"Video ":"Audio ")+rule.slot);
    function reset(){
      if(!rule)return setSec(s.defaults.seconds);
      if(g.localSeconds==null)return;
      touch("恢复跟随全剧时长");
      delete g.localSeconds;
      DT.pop.close();render();changed();
    }
    const body = h(`<div class="pop-body form-pop nr-pop"><div class="pop-title">时长</div>
      <div class="seg"><button data-limit="15">标准 · 15 秒</button><button data-limit="30">扩展 · 30 秒</button></div>
      <div class="stepper"><button class="icon-btn sm" data-d="-0.5" data-tip="减少 0.5 秒"><i class="pi pi-minus"></i></button>
        <input class="field" type="number" min="1" max="30" step="0.5" value="${value()}" aria-label="秒"><span class="t3">秒</span>
        <button class="icon-btn sm" data-d="0.5" data-tip="增加 0.5 秒"><i class="pi pi-plus"></i></button></div>
      <div class="nr"></div><p class="t3 frames"></p><p class="nr-note t3" hidden></p>
      ${rule?`<div class="t3" data-duration-info></div>
      <button class="btn is-ghost sm" data-d="reset">恢复跟随全剧（${source}）</button>`:`
      <label class="switch${it ? "" : " is-disabled"}" ${it ? "" : 'data-tip="这一段还没有参考视频"'}><input type="checkbox" ${follows() ? "checked" : ""} ${it ? "" : "disabled"}><i></i>跟随 Video 1${it && it.dur ? `（${durText(it.dur)}）` : ""}</label>
      <button class="btn is-ghost sm" data-d="reset">恢复默认（${s.defaults.seconds} 秒）</button>`}</div>`);
    const inp = body.querySelector("input[type=number]"), sw = body.querySelector("input[type=checkbox]");
    const rail=body.querySelector(".nr"), warning=body.querySelector(".nr-note");
    const key="dt.duration.limit";
    let limit=15;
    try { if(localStorage.getItem(key)==="30") limit=30; } catch {}
    if(value()>15) limit=30;
    const preview=v=>{
      body.querySelector(".frames").textContent=`${M.align17(v*24)} 帧 · 按 17n+5 对齐`;
      warning.hidden=v<=15;
      warning.textContent="超过 15 秒，生成耗时和显存需求可能增加。";
    };
    function update(){
      if(rule){
        const local=g.localSeconds!=null;
        body.querySelector("[data-duration-info]").textContent=local?"本段单独设置":"跟随全剧 · "+source+"，调整后仅本段生效";
        body.querySelector("[data-d=reset]").hidden=!local;
      }
      inp.disabled=!!follows();
      inp.max=limit;
      body.querySelectorAll("[data-limit]").forEach(b=>b.setAttribute("aria-pressed",+b.dataset.limit===limit));
      body.querySelectorAll("[data-d]").forEach(b=>b.disabled=!!follows());
      numericRail(rail,inp,{max:limit,value:value(),base:s.defaults.seconds,preview,commit:setSec,reset});
    }
    function setSec(v){
      if(follows())return;
      if(!Number.isFinite(v)||v<1||v>limit){
        if(v>15&&v<=30&&limit===15&&window.confirm("该时长超过 15 秒，切换到扩展范围？")) limit=30;
        else {DT.toast(`请输入 1～${limit} 秒`);update();return;}
      }
      const focus=rail.contains(document.activeElement);
      const next=Math.round(v*2)/2;
      if(next!==value() || (rule && g.localSeconds==null)){
        touch("修改时长");
        if(rule)g.localSeconds=next;
        else g.seconds=next;
        render();changed();
      }
      update();
      if(focus)rail.querySelector("input").focus({preventScroll:true});
    }
    body.addEventListener("click",ev=>{
      const b=ev.target.closest("[data-limit],[data-d]");
      if(!b)return;
      if(b.dataset.limit){
        const next=+b.dataset.limit;
        if(next===15&&value()>15){
          if(follows()){DT.toast("请先关闭跟随视频时长");return;}
          if(!window.confirm("切回标准范围会将本段缩短到 15 秒，确认继续？"))return;
        }
        limit=next;
        try {localStorage.setItem(key,String(limit));} catch {}
        if(value()>limit)setSec(limit);else update();
      }else if(b.dataset.d==="reset")reset();
      else setSec(clamp(value()+Number(b.dataset.d),1,limit));
    });
    inp.onchange=()=>setSec(inp.valueAsNumber);
    if(sw)sw.onchange=()=>{
      if(sw.checked&&it?.dur>30){sw.checked=false;DT.toast("参考视频超过 30 秒，无法直接跟随");return;}
      if(sw.checked&&it?.dur>limit){
        if(!window.confirm("参考视频超过 15 秒，切换到扩展范围并跟随？")){sw.checked=false;return;}
        limit=30;
      }
      touch("跟随视频时长");g.follow=sw.checked;
      if(follows()&&it?.dur)g.seconds=clamp(Math.round(it.dur*2)/2,1,30);
      update();render();changed();
    };
    update();
    DT.pop.open(anchor, body, { side: "bottom", align: "start", find: () => $("#editor [data-chip=dur]") });
  }

  function refDefaults(s){
    const wf=DT.data.workflows.find(x=>x.id===s.workflow);
    if(wf?.noRefs)return {};
    const ref=wf?.refSize||{megapixels:0.25,upscale:false,resampling:"Lanczos"};
    return Object.fromEntries(["megapixels","upscale","resampling"].filter(k=>ref[k]!=null).map(k=>[k,ref[k]]));
  }
  function workflowSteps(s){
    return M.stepDefaults(DT.data.workflows.find(w=>w.id===s.workflow));
  }
  function globalStepsHtml(s,toggle){
    const rule=s.rules?.steps,def=workflowSteps(s);
    return `<div class="b3-top steps-global"><b>采样步数</b>${toggle("steps","采样步数",!def&&!rule)}</div>
      ${rule&&def?`<div class="form-grid">${[["first","草稿步数（一采）"],["second","精修步数（二采）"]].map(([key,label])=>
        `<span>${label}</span><input class="field" type="number" min="1" max="200" step="1" value="${Number(rule[key])}" aria-label="${label}" data-global-steps="${key}">`).join("")}</div>`:""}
      <div class="t3">${!def?"当前工作流缺少可编辑的步数节点，或步数由外部接线控制。":rule?"适用于新提交的生成任务。关闭后恢复各段原设置，已入队任务和历史版本不变。":"工作流默认 · 草稿 "+def.first+" 步，精修 "+def.second+" 步。各段可单独调整。"}</div>`;
  }
  function globalRefHtml(s,toggle){
    const available=refDefaults(s),rule=s.rules?.ref_size;
    const enabled=Object.keys(available).length>0;
    const lock=k=>available[k]==null?"disabled":"";
    const v={...available,...rule};
    return `<div class="b3-top ref-global"><b>参考图输入</b>${enabled||rule?toggle("ref_size","参考图"):""}</div>
      ${rule&&enabled?`<div class="form-grid">
        <span>目标像素量（MP）</span><input class="field" type="number" min="0.02" max="8" step="0.01" value="${Number(v.megapixels)||""}" aria-label="全剧参考图像素量" data-global-ref="megapixels" ${lock("megapixels")}>
        <span>小于目标时放大</span><label class="switch"><input type="checkbox" data-global-ref="upscale" aria-label="全剧放大小图" ${v.upscale?"checked":""} ${lock("upscale")}><i></i></label>
        <span>重采样方式</span><select class="field" data-global-ref="resampling" aria-label="全剧重采样方式" ${lock("resampling")}>${available.resampling==null?"<option>工作流控制</option>":["Lanczos","Bicubic","Bilinear","Nearest"].map(k=>"<option "+(v.resampling===k?"selected":"")+">"+k+"</option>").join("")}</select>
      </div>`:""}
      <div class="t3">${!enabled?"当前工作流没有可调整的参考图参数。":rule?"适用于已有和新增段落。关闭后恢复各段原设置，不影响成片尺寸。":"沿用各段设置或工作流默认值。开启后统一参考图输入尺寸。"}${enabled&&Object.keys(available).length<3?" 灰色项由工作流控制。":""}</div>`;
  }
  function picturePanel(s, g) {
    const root = h('<div class="b3-picture"></div>');
    let scope="one";
    function scopeInfo(values){
      const plan=M.picturePlan(s,g,scope,values);
      const apply=$p("[data-apply-picture]"), n=plan.changes.length;
      apply.hidden=scope==="one";
      apply.disabled=!n;
      apply.textContent=n?"应用到 "+n+" 段":"无需修改";
      const busy=plan.changes.filter(x=>x.job).length;
      $p(".picture-summary").textContent=scope==="one"?"本段即时生效，其他段落保持不变。":
        "范围内共 "+plan.rows.length+" 段，另有 "+n+" 段将修改。"+
        (busy?busy+" 段已有任务，仅影响下次生成。":"保留时长和素材，不重新生成视频。");
      return plan;
    }
    const picture = () => s.rules?.picture || s.defaults;
    const duration = () => s.rules?.duration || s.defaults;
    let target = g ? g.settings : picture();
    const current = () => g ? M.settings(s,g) : {...target,seconds:duration().seconds};
    const hasLocal = () => M.pictureKeys.some(k => target[k] != null);
    const parent = () => g && M.parentSeg(s,g);
    const hints = ["方形","经典","传统","相机","常用","电影","宽幅","超宽","宽银幕","宽 × 高"];
    const spec = {
      seconds:["时长",1,30,0.5,"秒"], megapixels:["像素量",0.1,8,0.01,"MP"],
      upscale:["精修放大",1,4,0.01,"×"]
    };
    const dims = z => z.w+"×"+z.h+" → "+z.w2+"×"+z.h2;
    const $p = q => root.querySelector(q);
    function row(key,v) {
      const [name,min,max,step,unit] = spec[key];
      const label=!g&&key==="seconds"&&(!s.rules?.duration||duration().kind!=="fixed")?(s.rules?.duration?"备用时长":"默认时长"):name;
      const limit = key==="seconds" ? (+v>15 ? 30 : 15) : Math.min(max,Math.max(key==="megapixels"?2:3,Math.ceil(v)));
      return `<div class="b3-num"><span>${label}</span>
        <input type="range" aria-label="${label}滑杆" data-range="${key}" min="${min}" max="${limit}" step="${step}" value="${v}">
        <label><input aria-label="${label}" type="number" data-val="${key}" min="${min}" max="${max}" step="${step}" value="${v}"><span>${unit}</span></label></div>`;
    }
    function draw(){
      const v=current(), custom=v.ratio==="自定义", locked=custom||v.ratio==="1:1";
      const rule=s.rules?.duration;
      const toggle=(key,label,disabled=false)=>`<label class="switch"><input type="checkbox" ${disabled?"disabled":""} data-rule="${key}" aria-label="${label}全局覆盖" ${s.rules?.[key]?"checked":""}><i></i>全局覆盖</label>`;
      const kind=rule?.kind||"fixed";
      const segments=!g&&rule?M.segments(s):[];
      const count=segments.filter(x=>x.localSeconds!=null).length;
      const timing=`<div class="b3-top"><b>时长</b>${toggle("duration","时长")}</div>
        ${rule?`<div class="duration-mode"><div class="seg" role="group" aria-label="时长来源">
          <button type="button" data-duration-mode="fixed" aria-pressed="${kind==="fixed"}">手动时长</button>
          <button type="button" data-duration-mode="video" aria-pressed="${kind==="video"}">跟随视频</button>
        </div>${kind==="video"?`<select class="field" aria-label="跟随对象" data-slot-rule>${[1,2,3].map(i=>`<option value="${i}" ${rule.slot===i?"selected":""}>视频 ${i}</option>`).join("")}</select>`:""}</div>`:""}
        ${row("seconds",v.seconds)}
        <div class="t3">${!rule?"仅用于新建独立段，已有段落不变。":kind==="fixed"?"可在段落中单独调整时长。":kind==="video"?`跟随每段的第 ${rule.slot} 个出场视频，缺少时使用备用时长。`:`旧项目正跟随音频 ${rule.slot}。切换后无法在此重新选择音频。`}</div>
        ${count?`<div class="b3-top"><span class="t3">${segments.length-count} 段跟随全剧 · ${count} 段单独设置</span><button type="button" class="btn is-ghost sm" data-reset-duration>全部恢复跟随</button></div>`:""}
        <div class="b3-top"><b>画面参数</b>${toggle("picture","画面")}</div>`;
      root.innerHTML=`${g?"":timing}<div class="b3-top"><b>画幅</b><div class="seg" aria-label="方向">${["横","竖"].map(o=>`<button type="button" data-o="${o}" aria-pressed="${!locked&&v.orientation===o}" ${locked?'disabled':''}>${o}屏</button>`).join("")}</div></div>
        <div class="b3-tiles">${[...Object.keys(M.RATIO),"自定义"].map((r,i)=>`<button type="button" data-r="${r}"><span><i></i></span><strong></strong><small>${hints[i]}</small></button>`).join("")}</div>
        <div class="b3-fields">
        ${custom?`<div class="b3-wh"><b>宽 × 高</b>${(v.custom||[768,1344]).map((n,i)=>`<input class="field" aria-label="${i?"高度":"宽度"}" type="number" min="64" max="8192" step="32" data-wh="${i}" value="${n}">`).join('<span>×</span>')}<button class="icon-btn" data-swap aria-label="交换宽高"><i class="pi pi-arrows-h"></i></button></div>`:row("megapixels",v.megapixels)}
        ${row("upscale",v.upscale)}</div>
        <div class="b3-result" aria-live="polite"></div>
        ${g?`<div class="picture-scope">
          <label>应用范围<select class="field" data-picture-scope>
            <option value="one">仅当前段</option><option value="chain">当前段及后续接续段</option>
            <option value="scene">当前场</option><option value="series">整个剧集</option>
          </select></label>
          <button type="button" class="btn is-primary" data-apply-picture hidden></button>
          <div class="picture-summary" aria-live="polite"></div>
        </div><div class="b3-note"></div><div class="b3-actions"><button class="btn sm" data-copy-size>复制接续段画面</button><button class="btn sm is-ghost" data-reset>恢复剧集默认</button></div>`:`<div class="t3">${s.rules?.picture?"全剧统一画幅、分辨率和精修倍率。":"未覆盖时使用剧集默认或段落设置。"}关闭覆盖恢复原设置。已入队任务和历史版本不变。</div>${globalRefHtml(s,toggle)}${globalStepsHtml(s,toggle)}`}`;
      paint();
    }
    function paint(v=current()){
      const z=M.size(v), vert=v.orientation==="竖";
      for(const b of root.querySelectorAll("[data-r]")){
        const r=b.dataset.r, [a,c]=M.RATIO[r]||[1,1], short=Math.round(25*c/a);
        b.setAttribute("aria-pressed",String(r===v.ratio));
        b.querySelector("strong").textContent=M.ratioLabel(r,v.orientation);
        Object.assign(b.querySelector("i").style,{width:(vert?short:25)+"px",height:(vert?25:short)+"px"});
      }
      for(const b of root.querySelectorAll("[data-o]")){
        b.disabled=v.ratio==="1:1"||v.ratio==="自定义";
        b.setAttribute("aria-pressed",String(!b.disabled&&b.dataset.o===v.orientation));
      }
      $p(".b3-result").innerHTML=`<span>草稿 <b>${z.w}×${z.h}</b></span><i class="pi pi-arrow-right"></i><span>精修 <b>${z.w2}×${z.h2}</b></span>`;
      if(!g)return;
      $p("[data-picture-scope]").value=scope;
      scopeInfo(v);
      const p=parent(), from=p&&M.size(M.settings(s,p)), take=p&&M.cover(s,p);
      const warning=from&&(from.w2!==z.w2||from.h2!==z.h2);
      const different=take?.size2 && (take.size2[0]!==from.w2||take.size2[1]!==from.h2);
      $p(".b3-note").innerHTML=`<b>${hasLocal()?"本段设置":"跟随剧集默认"}</b>${p?` · 第 ${M.no(s,p)} 段当前设置 ${dims(from)}`:" · 未接续其他段落"}
        ${different?`<div class="warn">来源正片为 ${take.size2[0]}×${take.size2[1]}，与编辑值不同。</div>`:""}
        ${warning?'<div class="warn">精修尺寸与接续段当前设置不同，请核对接续尺寸。</div>':""}`;
      $p("[data-copy-size]").disabled=!p;
      $p("[data-reset]").disabled=!hasLocal();
    }
    function update(rebuild=false){
      if(rebuild)draw();else paint();
      if(g){render();changed();}else DT.desk.refresh();
    }
    root.addEventListener("click",async e=>{
      const b=e.target.closest("button");
      if(!b||b.disabled)return;
      if(!g&&b.hasAttribute("data-duration-mode")){
        const rule=s.rules?.duration, mode=b.dataset.durationMode;
        if(!rule||mode===rule.kind)return;
        touch("修改全剧时长来源");
        rule.kind=mode;rule.slot=1;
        update(true);
        $p(`[data-duration-mode="${mode}"]`)?.focus({preventScroll:true});
        return;
      }
      if(!g&&b.hasAttribute("data-reset-duration")){
        const local=M.segments(s).filter(x=>x.localSeconds!=null);
        if(!local.length||!await DT.confirm({title:`让 ${local.length} 段重新跟随全剧时长？`,body:"将清除这些段落单独设置的时长。已生成的视频不受影响。",ok:"恢复跟随"}))return;
        if(S()!==s||!s.rules?.duration)return;
        touch("全部恢复跟随全剧时长");
        local.forEach(x=>delete x.localSeconds);
        update(true);return;
      }
      if(g&&b.hasAttribute("data-apply-picture")){
        if(S()!==s||G()!==g||M.seg(s,g.id)!==g){DT.pop.close();return DT.toast("段落已变化，请重新打开画幅设置");}
        const {changes,source}=scopeInfo(current());
        if(!changes.length)return;
        touch("批量应用画面设置");
        for(const x of changes)M.replacePicture(x.settings,source);
        DT.pop.close();
        render();changed();
        DT.toast("已同步 "+changes.length+" 段画面设置",{undo:true});
        return;
      }
      const {r,o}=b.dataset, v=current();
      if(r||o){
        if((r&&r===v.ratio)||(o&&o===v.orientation))return;
        touch(r?"修改画幅":"修改方向");
        if(o)target.orientation=o;
        if(r){
          const before=M.size(v);
          target.ratio=r;
          if(r==="自定义"){target.custom=[Math.max(64,before.w),Math.max(64,before.h)];}
          else delete target.custom;
        }
        const rebuild=!!r&&(r==="自定义"||!!$p("[data-wh]"));
        update(rebuild);
        if(rebuild)$p('.b3-tiles [aria-pressed=true]').focus({preventScroll:true});
      }else if(b.hasAttribute("data-swap")){
        touch("交换宽高");target.custom=[...(v.custom||[768,1344])].reverse();update(true);$p("[data-swap]").focus();
      }else if(g&&(b.hasAttribute("data-copy-size")||b.hasAttribute("data-reset"))){
        const reset=b.hasAttribute("data-reset"), p=parent();
        if(!reset&&!p)return;
        const source=reset?s.defaults:M.settings(s,p);
        const title=reset?"恢复剧集默认":"复制第 "+M.no(s,p)+" 段画面设置";
        if(hasLocal()&&!await DT.confirm({title,body:"本段 "+dims(M.size(v))+" 将改为 "+dims(M.size(source))+"。仅修改画面，保留时长、接续和素材。",ok:reset?"恢复":"复制"}))return;
        if(S()!==s||G()!==g||(!reset&&parent()!==p))return;
        touch(title);M.replacePicture(target,reset?null:source);update(true);
        DT.toast(reset?"画面已跟随剧集默认":"已复制第 "+M.no(s,p)+" 段画面，后续独立调整",{undo:true});
      }
    });
    root.addEventListener("input",e=>{
      const b=e.target,k=b.dataset.range;
      if(k){$p('[data-val="'+k+'"]').value=b.value;paint({...current(),[k]:+b.value});}
    });
    root.addEventListener("change",e=>{
      const input=e.target;
      if(!g && input.dataset.globalSteps){
        const rule=s.rules?.steps,k=input.dataset.globalSteps;
        if(!rule)return;
        if(!input.value||!input.validity.valid){
          input.value=rule[k];DT.toast("步数请输入 1 到 200 的整数");return;
        }
        if(rule[k]!==input.valueAsNumber){
          touch("修改全剧采样步数");
          s.rules.steps={...rule,[k]:input.valueAsNumber};update();
        }
        return;
      }
      if(!g && input.dataset.globalRef){
        const key=input.dataset.globalRef,rule=s.rules?.ref_size;
        if(!rule||input.disabled)return;
        if(key==="megapixels"&&(!input.value||!input.validity.valid)){
          input.value=rule.megapixels;DT.toast("请输入 0.02 至 8 MP");return;
        }
        const value=key==="megapixels"?input.valueAsNumber:key==="upscale"?input.checked:input.value;
        if(rule[key]!==value){
          touch("修改全剧参考图设置");
          s.rules.ref_size={...rule,[key]:value};update();
        }
        return;
      }
      if(!g && input.matches("[data-rule],[data-slot-rule]")){
        touch("修改剧集全局覆盖");
        const rules=s.rules ||= {}, key=input.dataset.rule;
        if(key){
          if(!input.checked)delete rules[key];
          else rules[key]=key==="steps"?workflowSteps(s):key==="ref_size"?refDefaults(s):key==="picture"?M.pictureSnapshot(s.defaults):{kind:"fixed",slot:1,seconds:s.defaults.seconds};
        }else rules.duration.slot=+input.value;
        target=picture();
        update(true);
        if(key==="steps"&&rules.steps)$p(".steps-global").scrollIntoView({block:"start"});
        if(key==="ref_size"&&rules.ref_size)$p(".ref-global").scrollIntoView({block:"start"});
        $p(key?'[data-rule="'+key+'"]':"[data-slot-rule]")?.focus({preventScroll:true});
        return;
      }
      if(g&&e.target.hasAttribute("data-picture-scope")){
        scope=e.target.value;scopeInfo(current());DT.pop.reflow();return;
      }
      const b=e.target,k=b.dataset.range||b.dataset.val,idx=b.dataset.wh;
      if(!k&&idx==null)return;
      let value=b.valueAsNumber;
      const v=current();
      if(!Number.isFinite(value)||value<+b.min||value>+b.max){
        b.value=k?v[k]:(v.custom||[768,1344])[+idx];DT.toast("请输入 "+b.min+" 至 "+b.max+" 之间的数值");return;
      }
      if(k){
        if(k==="seconds"&&value>15&&v.seconds<=15&&!window.confirm("将默认时长扩展到 30 秒范围？")){b.value=v.seconds;return;}
        if(v[k]!==value){touch("修改"+spec[k][0]);(!g&&k==="seconds"?duration():target)[k]=value;}
        const slider=$p('[data-range="'+k+'"]');
        if(value>+slider.max)slider.max=k==="seconds"?30:Math.ceil(value);
        slider.value=value;
      }else{
        const c=[...(v.custom||[768,1344])];c[+idx]=M.snap(value);
        touch("修改宽高");target.custom=c;b.value=c[+idx];
      }
      update();
    });
    draw();return root;
  }

  function sizePop(anchor) {
    const body=h('<div class="pop-body form-pop size-pop"></div>');
    body.append(picturePanel(S(),G()));
    DT.pop.open(anchor,body,{side:"bottom",align:"start",cls:"is-wide",find:()=>$("#editor [data-chip=size]")});
  }


  // Reference image group size (director-cast-workspace.md): target megapixels + "upscale smaller", per segment,
  // inheriting the workflow's ReferenceHub. Changing it never changes card display size.
  function refSizePop(anchor) {
    const g = G(), body = h(`<div class="pop-body form-pop nr-pop ref-size-pop"></div>`);
    const draw = () => {
      const e = refSizeOf(g), wf = e.wf;
      const mp = e.megapixels, known = mp != null;
      body.innerHTML = `<div class="pop-title">参考图输入尺寸</div>
        <div class="form-grid">
          <span>目标像素量（MP）</span><input class="field" type="number" min="0.02" max="8" step="0.01" value="${known ? mp : ""}" data-rs="megapixels" aria-label="目标像素量"${wf.megapixels === null ? " disabled" : ""}>
          <div class="nr"></div><span>重采样方式</span><select class="field" data-rs="resampling" aria-label="重采样方式"${wf.resampling === null ? " disabled" : ""}>${["Lanczos", "Bicubic", "Bilinear", "Nearest"].map((name) => `<option${name === (e.resampling || "Lanczos") ? " selected" : ""}>${name}</option>`).join("")}</select>
          <span>小于目标时放大</span><label class="switch"><input type="checkbox" data-rs="upscale"${e.upscale ? " checked" : ""}${wf.upscale === null ? " disabled" : ""}><i></i></label>
        </div>
        <p class="t3">${e.overridden ? "本段覆盖" : "沿用工作流"}${wf.megapixels != null ? ` · 工作流 ${(+wf.megapixels).toFixed(2)} MP${wf.upscale ? "，放大" : ""}` : " · 工作流未提供"}</p>
        ${e.overridden ? `<button class="btn is-ghost sm" data-rs-reset="1">恢复沿用工作流</button>` : ""}`;
      const input=body.querySelector('[data-rs="megapixels"]');
      if(known)input.dataset.known="1";
      numericRail(body.querySelector(".nr"),input,{
        mp:true,max:8,value:known?+mp:1,base:wf.megapixels,preview:()=>{},
        commit:v=>{
          if(g.refSize?.megapixels===v)return;
          const focus=body.querySelector(".nr").contains(document.activeElement);
          input.value=v;
          input.dispatchEvent(new Event("change",{bubbles:true}));
          if(focus)body.querySelector(".nr input").focus({preventScroll:true});
        },
        reset:()=>{
          if(g.refSize?.megapixels==null)return;
          touch("恢复参考图像素量");delete g.refSize.megapixels;
          if(!Object.keys(g.refSize).length)delete g.refSize;
          save();draw();
        }
      });
    };
    const save = () => { refreshRefSizeChip(); changed(); };
    body.addEventListener("change", (e) => {
      const k = e.target.dataset.rs; if (!k) return;
      if (k === "megapixels" && (!e.target.value || !e.target.validity.valid)) {
        DT.toast("参考图目标像素量请输入 0.02 到 8 MP");
        draw(); return;
      }
      touch("修改参考图缩放");
      const value = k === "upscale" ? e.target.checked : k === "megapixels" ? e.target.valueAsNumber : e.target.value;
      g.refSize = { ...(g.refSize || {}), [k]: value };
      save(); draw();
    });
    body.addEventListener("click", (e) => { if (e.target.closest("[data-rs-reset]")) { touch("恢复参考图尺寸"); delete g.refSize; save(); draw(); } });
    draw();
    DT.pop.open(anchor, body, { side: "bottom", align: "start", find: () => $("#editor [data-ref-size]") });
  }
  const refSizeLabel = (g) => { const e = refSizeOf(g); return e.megapixels != null ? `${S().rules?.ref_size?"全剧":"参考图"} · ${(+e.megapixels).toFixed(2)} MP` : S().rules?.ref_size?"全剧 · 工作流尺寸":"参考图 · 沿用工作流"; };
  function refreshRefSizeChip() {
    const b = $("#editor [data-ref-size]"); if (!b) return;
    const g = G(), e = refSizeOf(g);
    b.querySelector("span").textContent = refSizeLabel(g);
    b.classList.toggle("is-over", e.overridden);
  }

  function modelLabel(name){
    return name.split(/[\\/]/).pop().replace(/\.safetensors$/i,"");
  }
  function modelField(s,g){
    const cap=DT.data.workflows.find(w=>w.id===s.workflow)?.baseModel;
    const item=g||s.defaults, name=item.baseModel||(g&&s.defaults.baseModel)||cap?.default;
    const source=item.baseModel?(g?"本段":"本剧"):g&&s.defaults.baseModel?"剧集":"工作流";
    const disabled=!cap?.supported&&!item.baseModel;
    const tip=cap?.supported?name:cap?.reason||"当前后端未提供模型切换能力";
    return `<div class="bm-row"><span>基础模型</span><button type="button" class="btn bm-trigger" data-model-pick aria-haspopup="dialog" data-tip="${esc(tip)}" ${disabled?"disabled":""}>
      <span class="bm-name">${esc(name?modelLabel(name):"由工作流指定")}</span><small>${!cap?.supported&&name?"需恢复":source}</small><i class="pi pi-angle-down"></i></button></div>`;
  }
  async function pickModel(anchor,s,g,done){
    const owner=g||s.defaults,wid=s.workflow,cap=DT.data.workflows.find(w=>w.id===wid)?.baseModel;
    const inherited=(g&&s.defaults.baseModel)||cap?.default;
    const body=h(`<div class="pop-body picker-pop bm-picker"><label class="search"><i class="pi pi-search"></i><input class="field" aria-label="搜索基础模型" placeholder="搜索模型名称或目录" autofocus></label>
      <button class="pick-item" data-inherit><i class="pi pi-refresh"></i>跟随${g?"剧集":"工作流"}<span class="bm-name">${esc(inherited?modelLabel(inherited):"默认")}</span></button>
      <div class="pick-list" aria-live="polite">正在读取模型…</div><div class="bm-note">${DT.live?"两采共用，请确认模型与工作流兼容":"演示列表 · 不加载实际模型"}</div></div>`);
    if(!DT.pop.open(anchor,body,{side:"bottom",align:"start",label:"选择基础模型",cls:"bm-pop"}))return;
    const list=body.querySelector(".pick-list"),q=body.querySelector("input");
    let names=[],error="",ready=false;
    const valid=()=>DT.pop.el()?.contains(body)&&body.isConnected&&anchor.isConnected&&S()===s&&s.workflow===wid&&(!g||M.seg(s,g.id)===g&&s.ui.seg===g.id);
    function draw(){
      if(!ready)return;
      const term=q.value.trim().toLowerCase();
      const rows=names.map((n,i)=>n.toLowerCase().includes(term)?`<button class="pick-item" data-mi="${i}" data-tip="${esc(n)}" aria-pressed="${owner.baseModel===n}">
        <span class="bm-name">${esc(modelLabel(n))}<small>${esc(n.split(/[\\/]/).slice(0,-1).join("/")||"根目录")}</small></span>${owner.baseModel===n?'<i class="pi pi-check"></i>':""}</button>`:"").join("");
      const missing=!error&&(owner.baseModel||inherited)&&!names.includes(owner.baseModel||inherited);
      list.innerHTML=(missing?'<p>当前模型不在列表中，请重新选择</p>':"")+(rows||`<p>${esc(error||(names.length?"没有匹配的模型":"没有可用模型"))}</p>`);
      DT.pop.reflow();
    }
    body.onclick=e=>{
      const btn=e.target.closest("[data-inherit],[data-mi]");if(!btn||!valid())return;
      const value=names[btn.dataset.mi];
      DT.pop.close();
      if(value===owner.baseModel)return;
      touch(g?"切换本段基础模型":"切换剧集基础模型");
      if(value)owner.baseModel=value;else delete owner.baseModel;
      done();DT.desk.markSaved();
      DT.toast(value?"已切换基础模型":"已恢复跟随"+(g?"剧集":"工作流"),{undo:!!g});
    };
    q.oninput=draw;
    body.onkeydown=e=>{
      if(DT.u.composing(e))return;
      const opts=[...list.querySelectorAll("button")],i=opts.indexOf(e.target);
      if(e.key==="Enter"&&e.target===q){e.preventDefault();opts[0]?.click()}
      if(e.key==="ArrowDown"||e.key==="ArrowUp"){
        e.preventDefault();(opts[Math.min(opts.length-1,i+(e.key==="ArrowDown"?1:-1))]||q).focus();
      }
    };
    try{
      if(cap?.supported)names=DT.live?(await DT.api.baseModels()).models:DT.data.baseModels;
      else error=cap?.reason||"当前工作流不支持直接切换";
      names=[...names].sort((a,b)=>a.localeCompare(b,"zh"));
    }catch{error="模型列表读取失败，请重新打开重试"}
    if(valid()){ready=true;draw()}
  }

  function loraPicker(anchor, pass, replaceIndex = null) {
    const g = G(), s = S();
    const sel = replaceIndex === null ? `#editor [data-lora-add="${pass}"]` : `#editor [data-lr-swap="${pass}:${replaceIndex}"]`;
    pickLora(anchor, DT.data.loras, g.loras[pass], (file) => {
      touch(replaceIndex === null ? "添加 LoRA" : "替换 LoRA");
      if (replaceIndex === null) g.loras[pass].push({ lora: file, strength: 1 }); else g.loras[pass][replaceIndex].lora = file;
      render(); changed();
      if (s.globalLoras[pass].some((l) => l.lora === file)) DT.toast("全局已经挂了这个 LoRA，会叠加");
    }, () => $(sel), s.globalLoras[pass]);
  }

  function pickLora(anchor, files, rows, choose, find, globals = []) {
    const body = h(`<div class="pop-body picker-pop"><label class="search"><i class="pi pi-search"></i><input class="field" aria-label="搜索 LoRA" placeholder="搜索 LoRA 名称或路径" autofocus></label><div class="pick-list"></div></div>`);
    const list = body.querySelector(".pick-list"), q = body.querySelector("input");
    const draw = () => {
      const term = q.value.trim().toLowerCase();
      const groups = Object.create(null);
      files.filter((x) => !term || x.toLowerCase().replaceAll("\\", "/").includes(term.replaceAll("\\", "/"))).forEach((x) => { const dir = x.split(/[\\/]/).slice(0, -1).join("/") || "根目录"; (groups[dir] ||= []).push(x); });
      const used = new Set(rows.map((l) => l.lora)), glob = new Set(globals.map((l) => l.lora));
      list.scrollTop = 0;
      list.innerHTML = Object.entries(groups).map(([dir, xs]) => `<div class="pick-dir">${esc(dir)}</div>${xs.map((x) => `<button class="pick-item" title="${esc(x)}" data-pick="${esc(x)}" ${used.has(x) ? "disabled" : ""}>
        <span>${esc(M.loraName(x))}</span>${used.has(x) ? `<span class="t3">已添加</span>` : glob.has(x) ? `<span class="t3 is-warn" data-tip="全局已经挂了这个 LoRA，会叠加">全局已有</span>` : ""}</button>`).join("")}`).join("") || `<p class="t3">没有匹配的 LoRA</p>`;
    };
    q.addEventListener("input", draw);
    q.addEventListener("keydown", (e) => { if(e.key==="Enter") e.stopPropagation(); if (!DT.u.composing(e) && e.key === "Enter") list.querySelector(".pick-item:not(:disabled)")?.click(); });
    list.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pick]"); if (!b || b.disabled) return;
      DT.pop.close();
      choose(b.dataset.pick);
    });
    draw();
    DT.pop.open(anchor, body, { side: "bottom", align: "start", replace: true, find });
    setTimeout(() => q.focus(), 20);
  }

  // ---------- cast editor dialog (§5.7) ----------
  // Cast operations leave the authored prompt untouched; its references use the current slot numbers.
  async function commitRefs(g, kind, nextList, label, opts = {}) {
    touch(label);
    for (const row of nextList) if (!g.refs[kind].some(x=>x.id===row.id)) DT.assetFind?.record(S(),kind,row.id);
    g.refs[kind] = nextList;
    if (opts.addToBench) addToBench(kind, opts.addToBench);
    for (const id of opts.benchIds || []) addToBench(kind,id);
    if (opts.parked) {
      const local = (g.bench ||= { image: [], audio: [], video: [] });
      local[kind] = [...local[kind].filter((r) => r.id !== opts.parked.id), opts.parked];
    }
    refreshCast(); changed(); refreshFootButtons();
    return true;
  }
  function addToBench(kind, id) {
    const list = M.bench()[kind];
    if (!list.some((r) => r.id === id)) list.push({ id, pinned: false });
  }
  const benchRef = (g, kind, i) => {
    const list = [...g.refs[kind]], [x] = list.splice(i, 1);
    if (!x) return Promise.resolve(false);
    return commitRefs(g, kind, list, "下场", { addToBench: x.id, parked: x });
  };
  const unbenchRef = (g, kind, j, at = null) => {
    const x = M.bench()[kind][j], it = DT.data.library[kind].find((r) => r.id === x?.id);
    if (!M.availableRef(kind, it) || g.refs[kind].some((r) => r.id === it.id)) return Promise.resolve(false);
    if (g.refs[kind].length >= KIND[kind].max) { DT.toast(`上场的${KIND[kind].name}已满 ${KIND[kind].max} 个，先让一个下场`); return Promise.resolve(false); }
    const list = [...g.refs[kind]]; list.splice(at == null ? list.length : at, 0, M.stageRef(g, kind, it));
    return commitRefs(g, kind, list, "上场");
  };
  // Swap one input without relabelling other slots or touching the prompt.
  function replaceFromBench(g, kind, id, index, expected) {
    if (!S() || G() !== g || g.refs[kind][index]?.id !== expected ||
        !M.bench()[kind].some(r => r.id === id)) return;
    const it = DT.data.library[kind].find(r => r.id === id);
    if (!M.availableRef(kind, it)) return DT.toast("素材不可用，请重新选择");
    const refs = [...g.refs[kind]];
    if (refs.some(r => r.id === id)) return DT.toast("本段已用这份素材，可直接拖动出场卡排序");
    const parked = refs[index];
    const label = M.labels(g.refs)[kind][index];
    refs[index] = M.stageRef(g, kind, it);
    if (kind === "video" && !it.hasAudio) refs[index].audio = false;
    commitRefs(g, kind, refs, "同槽替换", {addToBench: parked.id, parked}).then(()=>castWorkbench?.redraw());
    DT.toast(label + " 已替换，原素材已留在候场", {undo:true});
  }
  const dropBench = (g, kind, j) => {
    const x = M.bench()[kind][j]; if (!x) return;
    const used = M.segments(S()).filter((seg) => seg.refs[kind].some((r) => r.id === x.id)).length;
    touch(`移除候场${KIND[kind].name}`);
    M.bench()[kind].splice(j, 1); refreshCast(); changed();
    DT.toast(used ? `已移出候场，仍被 ${used} 段使用` : "已移出剧集候场", { undo: true });
  };
  const moveRef = (g, kind, from, to) => {
    const list = [...g.refs[kind]], [x] = list.splice(from, 1); list.splice(to, 0, x);
    return commitRefs(g, kind, list, "调整素材顺序");
  };
  const removeRef = (g, kind, i) => {
    const list = [...g.refs[kind]]; list.splice(i, 1);
    return commitRefs(g, kind, list, `移除${KIND[kind].name}`);
  };
  // Prompt caret remembered while the user looks at a cast card, so "insert" writes where they were.
  let promptCaret = null;
  document.addEventListener("selectionchange", () => {
    const ta = document.activeElement;
    if (ta?.matches?.("#editor .ed-prompt textarea")) promptCaret = { series: S()?.id, seg: G()?.id, a: ta.selectionStart, b: ta.selectionEnd };
  });
  // Card details (director-cast-workspace.md): click opens, only the explicit button inserts.
  function castDetail(tile) {
    const g = G(), lib = DT.data.library;

    const [kind, iStr] = (tile.dataset.ref || "").split(":"), i = +iStr;

    const ref = g.refs[kind][i];
    const it = ref && lib[kind].find((x) => x.id === ref.id);
    const label = tile.dataset.insert, short = label.replace(/^<Picture (\d+)>$/, "P$1").replace(/^<Video (\d+)>$/, "V$1");
    const k = kind, K = KIND[k];
    const used = M.refCheck(g.prompt || "", g.refs).used.has(label);
    const caret = promptCaret && promptCaret.seg === g.id ? promptCaret : null;
    const media = !it?.src ? `<i class="pi pi-exclamation-triangle"></i>`
      : k === "image" ? `<img src="${esc(it.src)}" alt="">`
      : k === "audio" ? `<i class="pi pi-volume-up"></i>`
      : it.poster ? `<img src="${esc(it.poster)}" alt="">` : `<i class="pi pi-video"></i>`;
    const look = k === "image" ? "查看大图" : k === "audio" ? "试听截取区间" : "预览视频";
    const facts = [

      k === "audio" ? `截取：${esc(trimText(ref, it))}` : "",
      (kind === "video") && it?.dur ? `时长：${durText(it.dur)}` : "",
      (kind==="video") && it ? [it.pool,it.entry?.project,it.spec].filter(Boolean).map(esc).join(" · ") : "",
      kind==="image" && it?.entry?.subfolder ? esc(it.entry.subfolder) : "",
      used ? "提示词已引用" : "提示词里还没有引用",
    ].filter(Boolean);
    const canMove = g.refs[kind].length > 1;
    const sizeRow = k === "image" && it?.src ? `<li class="t2" data-cdt-size>原图 读取中… </li>` : "";
    const body = h(`<div class="pop-body cast-detail" data-kind="${k}">
      <div class="pop-title"><code>${short}</code><span class="cast-detail-name" title="${esc(it?.name || "已删除")}">${esc(it?.name || "已删除")}</span></div>
      <button class="cast-detail-media" data-cdt="look"${it?.src ? "" : " disabled"} aria-label="${look}" data-tip="${look}">${media}${it?.src ? `<span class="cast-detail-play"><i class="pi ${k === "image" ? "pi-search-plus" : "pi-play"}"></i></span>` : ""}</button>
      ${it ? "" : `<p class="cast-detail-warn"><i class="pi pi-exclamation-triangle"></i>素材已从项目中删除</p>`}
      <div class="cast-detail-edit">
        <label><span>用途</span><select class="field sm" data-cdt-purpose aria-label="用途">${PURPOSES[kind].map((p) => `<option${p === ref.purpose ? " selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
        ${it ? `<label><span>备注</span><textarea class="field sm" rows="2" maxlength="400" data-cdt-note aria-label="备注" placeholder="素材库共用">${esc(it.note || "")}</textarea></label>` : ""}</div>
      <ul class="cast-detail-facts">${facts.map((f) => `<li class="t2">${f}</li>`).join("")}${sizeRow}</ul>
      <div class="cast-detail-acts">
        <button ${kind==="audio"?"hidden disabled":""} class="btn is-primary sm" data-cdt="insert"${caret ? "" : ' disabled data-tip="先在提示词里点一下要插入的位置"'}><i class="pi pi-plus"></i>插入 ${short}</button>
        ${canMove ? `<button class="icon-btn sm" data-cdt="prev" data-tip="前移" aria-label="前移"${i === 0 ? " disabled" : ""}><i class="pi pi-arrow-left"></i></button><button class="icon-btn sm" data-cdt="next" data-tip="后移" aria-label="后移"${i === g.refs[kind].length - 1 ? " disabled" : ""}><i class="pi pi-arrow-right"></i></button>` : ""}
        ${used ? `<button class="icon-btn sm" data-cdt="find" ${kind==="audio"?"hidden disabled":""} data-tip="定位正文引用" aria-label="定位正文引用"><i class="pi pi-search"></i></button>` : ""}
        <span class="sep"></span>
        <button class="icon-btn sm" data-cdt="manage" data-tip="编辑用途、截取和备注" aria-label="编辑${K.name}"><i class="pi pi-pencil"></i></button>
        <button class="icon-btn sm" data-cdt="bench" data-tip="下场（留在候场，不进模型）" aria-label="下场"><i class="pi pi-arrow-down"></i></button><button class="icon-btn sm" data-cdt="remove" data-tip="从本段移除" aria-label="从本段移除"><i class="pi pi-trash"></i></button>
      </div></div>`);
    // Identity, not the number: actions re-find this asset in the current list.
    const at = () => (g.refs[kind].indexOf(ref));
    const nowLabel = () => kind==="audio" ? null : M.labels(g.refs)[kind][at()];
    // Purpose is per segment (same as the cast dialog); the note lives on the shared library item.
    body.addEventListener("change", (e) => {
      if (G() !== g) return;
      if (e.target.matches("[data-cdt-purpose]")) { const r = g.refs[kind][at()]; if (!r) return; touch("修改用途"); r.purpose = e.target.value; refreshCast(); changed(); }
      if (e.target.matches("[data-cdt-note]") && it) { const v = e.target.value.slice(0, 400); if (DT.live) DT.sync.noteItem(kind, it, v); else it.note = v; }
    });
    body.addEventListener("click", async (e) => {
      const act = e.target.closest("[data-cdt]")?.dataset.cdt; if (!act || G() !== g) return;
      if (act === "look") { DT.pop.close("replace"); silence(); if(kind==="image")return imageViewer(g.refs.image.map(r=>lib.image.find(x=>x.id===r.id)),it,tile,g.refs.image,g.refs.image.indexOf(ref)); return k === "audio" ? auditionTrim(ref, it) : DT.reference.preview(k, it); }
      const ta = $("#editor .ed-prompt textarea");
      if (act === "insert") {
        const lab = nowLabel(); if (!ta || !caret) return;
        if (!lab) return DT.toast("这个素材已不在本段");
        DT.pop.close("replace");
        ta.focus(); ta.setSelectionRange(Math.min(caret.a, ta.value.length), Math.min(caret.b, ta.value.length));
        return insertAtCursor(lab);
      }
      if (act === "find") { const lab = nowLabel(), n = lab && ta ? ta.value.indexOf(lab) : -1; if (n < 0) return; DT.pop.close("replace"); nextReference(lab); return; }
      if (act === "manage") { DT.pop.close("replace"); return castDialog(kind); }
      if (act === "remove") { DT.pop.close("replace"); return removeRef(g, kind, at()); }
      if (act === "bench") { DT.pop.close("replace"); return benchRef(g, kind, at()); }
      if (act === "prev" || act === "next") {
        const from = at(), to = from + (act === "prev" ? -1 : 1);
        if (from < 0 || to < 0 || to >= g.refs[kind].length) return;
        DT.pop.close("replace");
        // Keep the hand on the moved card so repeated moves work.
        if (await moveRef(g, kind, from, to)) { const nt = $(`#editor .tile[data-ref="${kind}:${to}"]`); if (nt) { nt.focus({ preventScroll: true }); castDetail(nt); } }
      }
    });
    DT.pop.open(tile, body, { side: "bottom", cls: "is-cast-detail", find: () => $(`#editor .tile[data-insert="${CSS.escape(label)}"]`) });
    // Original pixel size → expected input size with the group setting (never guessed when unresolved).
    if (sizeRow) imageSize(it).then((sz) => {
      const li = body.querySelector("[data-cdt-size]"); if (!li?.isConnected) return;
      if (!sz) { li.textContent = "原图尺寸读取失败"; return; }
      const eff = refSizeOf(g), plan = eff.megapixels != null ? M.refPlan(sz.w, sz.h, eff.megapixels, !!eff.upscale) : null;
      li.textContent = `原图 ${sz.w}×${sz.h}` + (plan ? ` · 预计输入 ${plan.width}×${plan.height}${plan.mode === "grid_align" ? "（未放大，只对齐）" : ""}` : " · 预计输入未知（工作流未提供）");
    });
  }
  // Natural size of a library image, cached per item; uses the full-size view when available.
  const sizeCache = new Map();
  function imageSize(it) {
    const url = it.full || it.src;
    if (!sizeCache.has(url)) sizeCache.set(url, new Promise((res) => {
      const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => { sizeCache.delete(url); res(null); }; im.src = url;
    }));
    return sizeCache.get(url);
  }
  // Effective reference size for a segment: its override, else the workflow's ReferenceHub widgets.
  function refSizeOf(g) {
    const rule=S().rules?.ref_size;
    if(rule)g={refSize:{...g.refSize,...rule}};
    const wf = DT.data.workflows.find((x) => x.id === S().workflow)?.refSize || {};
    return { megapixels: g.refSize?.megapixels ?? wf.megapixels ?? null, upscale: g.refSize?.upscale ?? wf.upscale ?? null,
      resampling: g.refSize?.resampling ?? wf.resampling ?? null,
      overridden: g.refSize?.megapixels != null || typeof g.refSize?.upscale === "boolean" || !!g.refSize?.resampling, wf };
  }
  // Audition only the part of the audio this segment actually uses.
  function auditionTrim(r, it) {
    if (!it?.src) return;
    DT.player.pauseAll();
    const start = +r.start || 0, end = r.end != null ? +r.end : null;
    const audio = h(`<audio class="ref-audio" controls preload="metadata" src="${esc(it.src)}"></audio>`);
    audio.addEventListener("loadedmetadata", () => { audio.currentTime = start; audio.play().catch(() => {}); }, { once: true });
    audio.addEventListener("timeupdate", () => { if (end != null && audio.currentTime >= end) { audio.pause(); audio.currentTime = start; } });
    DT.dialog.open({ title: `${it.name} · ${trimText(r, it)}`, body: audio, onClose: () => audio.pause() });
  }
  function refreshCast() {
    updateDuration();
    const keep=$("#editor [data-keep-video]");
    if(keep){
      keep.disabled=!G().refs.video.length;
      keep.closest(".adv-context").querySelector(".t3").textContent=keep.disabled?
        "本段没有出场视频，添加后可设置。":"仅影响二采，独立音频不变。";
    }
    const old = $("#editor .sec-cast");
    if (!old) return;
    const side=old.closest(".ed-side"), prior=viewAt(side);
    const next = h(castHtml(S(), G()));
    old.replaceWith(next);
    layoutCastCards($("#cast"));
    restoreView(side,prior);
    checkPrompt();
    DT.pop.reflow();
  }

  function includeRefs(g, entries) {
    if (!g) return 0;
    const added = [];
    for (const [kind, found] of entries) {
      if (g.refs[kind].length >= KIND[kind].max || g.refs[kind].some((r) => r.id === found.id)) continue;
      if (!added.length) touch("加入出场素材");
      const list = DT.data.library[kind];
      let it = list.find((x) => x.id === found.id);
      if (!it) { it = { ...found, orphan: true }; list.push(it); }
      addToBench(kind, it.id);
      const r = M.stageRef(g, kind, it);
      g.refs[kind].push(r); added.push([kind, it]); DT.assetFind?.record(S(),kind,it.id);
    }
    if (added.length) {
      refreshCast(); changed();
    }
    return added.length;
  }
  // One workbench for all three kinds (director-cast-workspace.md「素材使用思路」): a kind switch on top swaps
  // per-kind panels in place. Panels are built once and kept, so search, filter and scroll survive switching.
  let castWorkbench = null;
  function castDialog(kind) {
    silence();
    if (castWorkbench?.wrap.isConnected) return castWorkbench.show(kind);
    const s = S(), g = G();
    const shell = h(`<div class="castwb"><div class="castwb-kinds seg" role="tablist" aria-label="素材类型">${Object.entries(KIND).map(([k, K]) => `<button role="tab" data-cwk="${k}"><i class="pi ${K.icon}"></i>${K.name}<span class="castwb-n"></span></button>`).join("")}</div><div class="castwb-panes"></div></div>`);
    const tabs=shell.querySelector(".castwb-kinds");
    const bar=h('<div class="center-bar"></div>');
    tabs.before(bar);
    bar.append(tabs);
    const controls=h('<div class="center-scales"></div>');
    bar.append(controls);
    for(const [key,label] of [["library","素材库"],["stage","本段"]]){
      const storage="dt.centerZoom."+key;
      const {min,max,step,def}=CAST_ZOOM;
      const zoom=h(`<div class="cast-zoom" data-center-zoom="${key}">
        <span>${label}</span><span class="cast-scale">
        <input type="range" min="${min}" max="${max}" step="${step}" aria-label="${label}卡片缩放" data-tip="双击恢复 100%">
        <span class="cast-ticks" aria-hidden="true">${[50,75,100,125,150,175,200].map(n=>`<i class="${n===def?"is-default":""}"></i>`).join("")}</span></span>
        <button type="button" class="icon-btn sm cast-zoom-value" aria-label="恢复${label}卡片缩放 100%" data-tip="恢复 100%"></button></div>`);
      controls.append(zoom);
      const slider=zoom.querySelector("input"),reset=zoom.querySelector("button");
      const apply=(value,save)=>{
        const n=castZoomValid(value)?value:def;
        slider.value=n;
        reset.textContent=n+"%";
        slider.setAttribute("aria-valuetext",reset.textContent);
        DT.paintRange(slider);
        shell.style.setProperty("--center-"+key,n/100);
        if(save&&key==="stage")fitBench(shell);
        if(save)try{localStorage.setItem(storage,String(n))}catch{}
      };
      let saved;
      try{saved=Number(localStorage.getItem(storage))}catch{}
      apply(saved,false);
      slider.oninput=()=>apply(slider.valueAsNumber,true);
      slider.ondblclick=reset.onclick=()=>apply(def,true);
    }
    const panes = {}, panesEl = shell.querySelector(".castwb-panes");
    const toggle=h('<button type="button" class="icon-btn mc-toggle"><i class="pi"></i></button>');
    bar.prepend(toggle);
    const shade=h('<div class="mc-shade" hidden></div>');
    panesEl.append(shade);
    let folded=false, drawer=false, compact=false;
    try{folded=localStorage.getItem("dt.centerFolded")==="1"}catch{}
    function updateNav(){
      const visible=compact?drawer:!folded;
      shell.classList.toggle("mc-compact",compact);
      shell.classList.toggle("mc-folded",!visible);
      shade.hidden=!drawer;
      toggle.setAttribute("aria-expanded",String(visible));
      toggle.dataset.tip=(visible?"收起":"展开")+"项目导航";
      toggle.setAttribute("aria-label",toggle.dataset.tip);
      toggle.firstChild.className="pi pi-"+(visible?"angle-double-left":"angle-double-right");
      panesEl.querySelectorAll(".cd-left,.cd-right").forEach(el=>el.inert=drawer);
    }
    function closeDrawer(){
      if(!drawer)return;
      drawer=false;updateNav();toggle.focus({preventScroll:true});
    }
    toggle.onclick=()=>{
      if(compact)drawer=!drawer;
      else{
        folded=!folded;
        try{localStorage.setItem("dt.centerFolded",folded?"1":"0")}catch{}
      }
      updateNav();
      if(drawer)panesEl.querySelector(".castdlg:not([hidden]) [aria-pressed=true][data-scope]")?.focus();
    };
    shade.onclick=closeDrawer;
    panesEl.addEventListener("click",e=>{if(e.target.closest("[data-scope]"))closeDrawer()});
    const escape=e=>{
      if(drawer&&e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();closeDrawer()}
    };
    window.addEventListener("keydown",escape,true);
    const observer=new ResizeObserver(()=>{
      const narrow=panesEl.clientWidth<=760;
      if(narrow!==compact){drawer=false;compact=narrow;updateNav()}
      fitBench(shell);
    });
    updateNav();
    // A kind with nothing in this segment, its bench or this series' library reads as empty (faded, still clickable).
    const count = () => shell.querySelectorAll("[data-cwk]").forEach((b) => {
      const k = b.dataset.cwk, used = g.refs[k].length;
      b.querySelector(".castwb-n").textContent = `${used}/${KIND[k].max}`;
      b.classList.toggle("is-empty", !used && !M.bench()[k].length && !DT.data.library[k].some((x) => !x.orphan));
    });
    let currentKind = null;
    const show = (k) => {
      if (!panes[k]) { panes[k] = castPane(k, s, g, count); panesEl.append(panes[k].el); }
      for (const [kk, p] of Object.entries(panes)) p.el.hidden = kk !== k;
      shell.querySelectorAll("[data-cwk]").forEach((b) => { const on = b.dataset.cwk === k; b.setAttribute("aria-pressed", on); b.setAttribute("aria-selected", on); });
      if (currentKind !== k) { currentKind = k; panes[k].refresh(); }
      count();
      panes[k].el.querySelector(".cd-right:not([hidden]) .cd-tools input")?.focus({ preventScroll: true });
    };
    shell.addEventListener("click", (e) => { const b = e.target.closest("[data-cwk]"); if (b) show(b.dataset.cwk); });
    shell.addEventListener("keydown", (e) => {
      const b = e.target.closest?.("[data-cwk]"); if (!b || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      const ks = Object.keys(KIND), n = ks[(ks.indexOf(b.dataset.cwk) + (e.key === "ArrowRight" ? 1 : ks.length - 1)) % ks.length];
      e.preventDefault(); show(n); shell.querySelector(`[data-cwk="${n}"]`).focus();
    });
    show(kind);
    const dialog = DT.dialog.open({ resize:"cast",title: "素材中心", sub: `第 ${M.no(s, g)} 段 · ${g.title || "未命名段落"}`, body: shell, width: 1280, cls: "is-cast", buttons: [{ label: "完成", kind: "primary", default: true }],
      onClose: () => { observer.disconnect();window.removeEventListener("keydown",escape,true);castWorkbench = null; Object.values(panes).forEach((p) => p.dispose?.()); } });

    // The 候场 first-row cut depends on the shelf width; re-measure when the workbench is resized.
    observer.observe(panesEl);
    castWorkbench = { wrap: dialog.el || shell, show, redraw: () => Object.values(panes).forEach((p) => p.refresh()) };
    return castWorkbench;
  }
  function castPane(kind, s, g, onCount) {
    // Read the library live: collecting from another project reloads DT.data.library with new arrays, and a list
    // captured when the dialog opened would miss the collected asset (it showed as 已删除).
    const K = KIND[kind], libNow = () => DT.data.library[kind];
    const current = s.refProject || s.project;
    let project = current, other = [], scope="local", loading=false, epoch=0;
    const allProjects = Symbol("all");
    const raw = it => it.original || it;
    const source = it => it.originProject ?? project;
    const originId = it => raw(it).id;
    const pool = () => {
      if (scope==="recent") {
        const byId=new Map(libNow().filter(it=>!it.orphan).map(it=>[it.id,it]));
        return DT.assetFind.recent(s,kind).map(id=>byId.get(id)).filter(Boolean);
      }
      return project === current ? libNow().filter(it=>!it.orphan) : other;
    };
    const body = h(`<div class="castdlg" data-kind="${kind}"><nav class="mc-nav" aria-label="素材来源"></nav><div class="cd-left"><div class="cd-h"><b>这一段使用</b><span class="t3 cd-count"></span><button type="button" class="btn is-ghost sm" data-jump-bench><i class="pi pi-arrow-down"></i>跳至候场</button></div><div class="cd-rows"></div>
      <div class="cd-bench-tools cd-tools" hidden>
        <input class="field" type="search" placeholder="搜索剧集候场" aria-label="搜索剧集候场">
        <select class="field" aria-label="候场用途"><option value="">全部用途</option>${PURPOSES[kind].map((p) => `<option>${p}</option>`).join("")}</select>

      </div><div class="cd-bench"></div></div>
      <div class="cd-right"><div class="cd-h cd-project">
        <b class="cd-lib-title"></b><span class="t3 cd-lib-from"></span>
        <button class="btn sm is-ghost" data-mc="duplicates">查重</button><button class="btn sm is-ghost" data-mc="restore">恢复关联</button>
        <button class="icon-btn sm" data-mc="folder" data-tip="打开项目素材目录" aria-label="打开项目素材目录"><i class="pi pi-folder-open"></i></button>
        <button class="icon-btn sm" data-mc="reload" data-tip="刷新素材" aria-label="刷新素材"><i class="pi pi-refresh"></i></button></div>
        <div class="cd-browse-note" hidden><i class="pi pi-info-circle"></i><span></span></div>
        <div class="cd-h cd-tools">
        <label class="search"><i class="pi pi-search"></i><input class="field" type="search" placeholder="搜索名称、用途、备注或项目" aria-label="搜索${K.name}" autofocus></label>
        ${kind === "video" ? "" : `<select class="field cd-source" aria-label="按来源筛选"><option value="">全部来源</option></select>`}
        <button class="btn sm" data-cd="upload"><i class="pi pi-upload"></i>上传</button></div>
        <div class="mc-tags" role="group" aria-label="按用途筛选，可多选"></div><div class="cd-batch"></div><div class="cd-lib" data-drop-files="${kind}"></div></div></div>`);
    // Bench changes do not modify cast slots. Staging is an explicit separate action.
    const leftPane=body.querySelector(".cd-left");
    const jump=leftPane.querySelector("[data-jump-bench]");
    leftPane.addEventListener("scroll",()=>{
      const shelf=leftPane.querySelector(".cd-bench-tools:not([hidden]),.cd-bench");
      const back=leftPane.scrollTop>8 && (shelf.getBoundingClientRect().top<=jump.getBoundingClientRect().bottom+32 ||
        leftPane.scrollHeight-leftPane.clientHeight-leftPane.scrollTop<2);
      if(back===jump.classList.contains("at-bench"))return;
      jump.classList.toggle("at-bench",back);
      jump.innerHTML=back?'<i class="pi pi-arrow-up"></i>返回出场':'<i class="pi pi-arrow-down"></i>跳至候场';
    },{passive:true});
    jump.onclick=()=>{
      const shelf=leftPane.querySelector(".cd-bench-tools:not([hidden]),.cd-bench");
      leftPane.scrollTo({top:jump.classList.contains("at-bench")?0:leftPane.scrollTop+shelf.getBoundingClientRect().top-leftPane.querySelector(".cd-h").getBoundingClientRect().bottom-8,
        behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
    };
    const toolbar=body.querySelector(".cd-batch");
    let mode="", visible=[], lastPick=null, shelfIndex=new Map();
    const picks=new Set();
    const local=k=>DT.data.library[k].filter(x=>!x.orphan);
    let batchProgress = "", batchNote = "";
    const resolved = new Map();
    const targetId = it => resolved.get(it.id) || originId(it);
    function eligible(k,items) {
      const skip=new Set([...M.bench(s)[k],...g.refs[k]].map(r=>r.id));
      return items.filter(it=>{
        const id = targetId(it);
        if(!id || skip.has(id) || it.orphan || !M.availableRef(k,it))return false;
        skip.add(id);
        return true;
      });
    }
    const selectedItems=()=>visible.filter(x=>picks.has(x.id));
    function tools(){
      toolbar.hidden = false;
      if (batchProgress) {
        (toolbar.querySelector("[role=status]") || toolbar).textContent = batchProgress;
        return;
      }
      const total=visible.length, chosen=selectedItems(), add=mode==="pick"?chosen:visible;
      const count=eligible(kind,add).length;
      const btn=(key,label,disabled=false)=>`<button type="button" class="btn sm is-ghost" data-batch="${key}" ${disabled?"disabled":""}>${label}</button>`;
      const button=(label)=>`<button type="button" class="btn sm batch-main" data-batch="add" ${count?"":"disabled"}>${count?'<i class="pi pi-arrow-down"></i> '+label+'（'+count+'）':!total?"暂无匹配":mode?"无可加入项":visible.every(it=>parkedOrUsed(targetId(it)))?"已全部加入":"无可加入项"}</button>`;
      const parkedOrUsed=id=>shelfIndex.has(id)||g.refs[kind].some(r=>r.id===id);
      const prior=toolbar.contains(document.activeElement)?document.activeElement.dataset.batch:null;
      toolbar.innerHTML=mode?
        `<span class="batch-summary">${mode==="manage"?"管理候场":"批量选择"} · 已选 ${chosen.length}/${total}</span>`+
        btn("all","全选",!total)+btn("invert","反选",!total)+
        (mode==="manage"?btn("pin","标星",!chosen.length)+btn("unpin","取消标星",!chosen.length)+btn("remove","移出候场",!chosen.length):button("加入候场"))+
        btn("stage","加入本段",!chosen.length)+
        (scope==="local"&&kind!=="video"?btn("detach","从库移除",!chosen.length):"")+
        (mode==="manage"?"":btn("exit","退出")):
        `<span class="batch-split">${button(purposes.size||query.value||origin?.value?"筛选结果加入候场":"一键加入候场")}<button type="button" class="btn sm" data-batch="more" aria-label="更多批量操作" aria-haspopup="menu"><i class="pi pi-angle-down"></i></button></span>
        <span class="t3">${total} 项</span>`+btn("pick","多选");
      if (batchNote) {
        const note = document.createElement("span");
        note.className = "t3";
        note.setAttribute("role","status");
        note.textContent = batchNote;
        toolbar.append(note);
      }
      if(prior) (toolbar.querySelector('[data-batch="'+prior+'"]:enabled')||toolbar.querySelector("button:enabled"))?.focus({preventScroll:true});

    }
    function switchMode(next){
      batchNote="";mode=next;picks.clear();lastPick=null;draw();
      if(next)body.querySelector(".cd-lib").scrollTop=0;
    }
    // Resolve foreign cards serially. Each image/audio import advances the library revision.
    async function collectBatch(items) {
      const from = project, library = DT.data.library;
      const valid = () => body.isConnected && !body.hidden && S() === s && G() === g &&
        project === from && (s.refProject || s.project) === current && DT.data.library === library &&
        (!DT.live || DT.data.libraryProject === current);
      if (collecting) return;
      if (!valid()) return DT.toast("素材库已变化，请重新打开");
      const pending = eligible(kind, items), ready = new Map(), failed = [];
      if (!pending.length) return DT.toast("没有可加入的素材");
      collecting = true;
      batchNote = "";
      const controls = body.querySelectorAll(".cd-left, .cd-lib, .cd-right > .cd-h");
      const locked = [...controls].filter(el => !el.inert);
      locked.forEach(el => el.inert = true);
      toolbar.innerHTML = '<span role="status"></span>';
      try {
        for (const [i, item] of pending.entries()) {
          if (!valid()) return;
          batchProgress = `正在加入候场 ${i+1}/${pending.length}`;
          const status = toolbar.querySelector("[role=status]") || toolbar;
          status.textContent = batchProgress;
          if ((kind === "video" || !DT.live) && i % 10 === 0) await new Promise(resolve => setTimeout(resolve, 16));
          if (!valid()) return;
          try {
            const it = await acquire(item);
            if (!valid()) return;
            if (!it?.id || !M.availableRef(kind, it)) throw Error("素材不可用");
            resolved.set(item.id, it.id);
            ready.set(it.id, it);
          } catch {
            failed.push(item);
          }
        }
        if (!valid()) return;
        const skip = new Set([...M.bench(s)[kind], ...g.refs[kind]].map(r => r.id));
        const fresh = [...ready.values()].filter(it => !skip.has(it.id));
        for (const it of fresh) {
          const old = libNow().find(x => x.id === it.id);
          if (!old) libNow().push({ ...it, orphan: kind === "video" });
          else if (kind === "video" && old.missingPool) Object.assign(old, it, {orphan:true, missingPool:false});
        }
        if (fresh.length) {
          commitBatch("add", [[kind, fresh]], items.length - failed.length, true);
          for (const it of fresh) DT.assetFind?.record(s, kind, it.id);
        } else if (!failed.length) DT.toast("已在候场或本段使用，无需重复加入");
        if (failed.length) {
          mode = "pick";
          lastPick = null;
          picks.clear();
          for (const it of failed) picks.add(it.id);
          batchNote = `${failed.length} 项失败，已选中，可重试`;
        }
      } finally {
        collecting = false;
        batchProgress = "";
        locked.forEach(el => el.inert = false);
        if (body.isConnected && S() === s && G() === g) {
          if (!valid()) batchNote = "已停止，请重新打开素材库";
          draw();
        }
      }
    }
    function runBatch(op,groups){
      if(loading||working||collecting||S()!==s||G()!==g||!body.isConnected)return;
      if(project!==current) {
        if(op==="add" && groups.length===1 && groups[0][0]===kind) return collectBatch(groups[0][1]);
        return;
      }
      commitBatch(op,groups);
    }
    function commitBatch(op,groups,requested,external=false){
      const shelf=M.bench(s), before=JSON.stringify(shelf);
      let changedCount=0, total=0;
      const next={...shelf};
      if(op==="add"){
        for(const [k,items] of groups){
          const fresh=external ? items : eligible(k,items);
          total+=requested ?? items.length;changedCount+=fresh.length;
          next[k]=shelf[k].concat(fresh.map(it=>({id:it.id,pinned:false})));
        }
      }else{
        const ids=new Set(selectedItems().map(x=>x.id));
        total=ids.size;
        next[kind]=shelf[kind].flatMap(r=>{
          if(!ids.has(r.id))return [r];
          if(op==="remove"){changedCount++;return [];}
          if(!!r.pinned===(op==="pin"))return [r];
          changedCount++;return [{...r,pinned:op==="pin"}];
        });
      }
      if(!changedCount)return DT.toast("没有需要更改的素材");
      const label={add:"加入候场",remove:"移出候场",pin:"标星",unpin:"取消标星"}[op];
      touch("批量"+label);
      const entry=DT.history.back.at(-1);
      s.castBench=next;
      const after=JSON.stringify(next);
      const refresh=()=>{refreshCast();changed();if(body.isConnected)switchMode(scope==="bench"?"manage":"");};
      refresh();
      DT.toast(`已${label} ${changedCount} 项，跳过 ${total-changedCount} 项${external && kind !== "video" ? "。撤销仅移出候场" : ""}`,{ms:6500,action:{label:"撤销",run:()=>{
        if(S()!==s||JSON.stringify(s.castBench)!==after||DT.history.back.at(-1)!==entry)
          return DT.toast("内容已变化，请按编辑顺序撤销");
        // Keep the dialog's segment references live while reverting just this batch.
        touch("撤销批量"+label);
        s.castBench=JSON.parse(before);
        refresh();DT.toast("已撤销批量"+label);
      }}});
    }
    function selection(){
      body.querySelectorAll("[data-batch-id]").forEach(el=>el.setAttribute("aria-pressed",picks.has(el.dataset.batchId)));
      lastPoolHtml=null;
      tools();
    }
    body.addEventListener("click",ev=>{
      const key=ev.target.closest("[data-batch-id]"), b=ev.target.closest("[data-batch]");
      if(!key&&!b)return;
      ev.stopImmediatePropagation();
      if(loading||working||collecting)return;
      if(key){
        const id=key.dataset.batchId, i=visible.findIndex(x=>x.id===id), j=visible.findIndex(x=>x.id===lastPick);
        if(ev.shiftKey&&j>=0){
          for(const x of visible.slice(Math.min(i,j),Math.max(i,j)+1))picks.add(x.id);
        }else if(picks.has(id))picks.delete(id);else picks.add(id);
        lastPick=id;selection();return;
      }
      const cmd=b.dataset.batch;
      if(cmd==="stage")return stageMany(selectedItems());
      if(cmd==="detach")return detach(selectedItems());
      if(cmd==="more")return DT.menu.atElement([
        {label:"当前筛选结果加入候场",disabled:!eligible(kind,visible).length,run:()=>runBatch("add",[[kind,visible]])},
        {label:"全部"+K.name+"加入候场",disabled:!eligible(kind,pool()).length,run:()=>runBatch("add",[[kind,pool()]])},
        ...(project===current?[{label:"三类素材全部加入候场",run:()=>runBatch("add",Object.keys(KIND).map(k=>[k,local(k)]))}]:[]),
        {label:"批量选择",run:()=>switchMode("pick")}
      ],b);
      if(cmd==="pick"||cmd==="manage"||cmd==="exit")return switchMode(cmd==="exit"?"":cmd);
      if(cmd==="all"||cmd==="invert"){
        for(const x of visible)if(cmd==="invert"&&picks.has(x.id))picks.delete(x.id);else picks.add(x.id);
        lastPick=null;selection();return;
      }
      runBatch(cmd,[[kind,mode?selectedItems():visible]]);
    });
    function pickCard(it){
      const art=kind==="image"?it.src:kind==="video"?it.poster:null;
      const parked=shelfIndex.get(targetId(it));
      const state=mode==="manage"?(parked?.pinned?"★ 常驻":"候场"):g.refs[kind].some(r=>r.id===targetId(it))?"本段已用":parked?"已在候场":M.availableRef(kind,it)?"可加入":"不可用";
      return `<button type="button" class="batch-card" data-batch-id="${esc(it.id)}" aria-pressed="${picks.has(it.id)}">
        <span class="cd-thumb is-${kind}">${art?`<img src="${esc(art)}" alt="" draggable="false">`:`<i class="pi ${K.icon}"></i>`}<i class="pi pi-check batch-check"></i></span>
        <b>${esc(it.name)}</b><span class="t3">${state}${it.originProject?" · "+esc(it.originProject):""}</span></button>`;
    }
    const grid=body.querySelector(".cd-lib"), nav=body.querySelector(".mc-nav");
    const query=body.querySelector(".cd-right input");
    const tags=body.querySelector(".mc-tags"), purposes=new Set(), origin=body.querySelector(".cd-source");
    const snapshots=new Map();
    let disposed=false, refreshing=false, loadNote="", projectList=[], indexVersion=0, working=false;
    const fixed=[["local","本剧素材","images"],["bench","剧集候场","bookmark"],
      ["recent","最近使用","clock"],["all","全部项目","folder-open"]];
    const scopeLabel=()=>fixed.find(([key])=>key===scope)?.[1]||project;
    const active=()=>!disposed&&body.isConnected&&S()===s&&G()===g&&(s.refProject||s.project)===current;
    function paintNav(){
      const entries=[...fixed,...projectList.map(p=>["project:"+p.name,p.name,"folder"])];
      nav.innerHTML=entries.map(([key,label,icon],i)=>`<button type="button" class="btn is-ghost sm"
        data-scope="${esc(key)}" aria-pressed="${scope===key}" title="${esc(label)}">
        <i class="pi pi-${icon}" aria-hidden="true"></i><span>${esc(label)}</span>${i>=4?`<small>${projectList[i-4][kind]??""}</small>`:""}</button>`).join("");
    }
    async function indexProjects(){
      const version=++indexVersion;
      paintNav();
      try{
        const rows=DT.live?await DT.sync.loadReferenceProjects():Object.entries(DT.demoProjects||{}).map(([name,x])=>({name,[kind]:x[kind]?.length}));
        if(disposed||version!==indexVersion)return;
        projectList=rows.filter(x=>x.name!==current&&x[kind]>0);
        paintNav();
      }catch(err){if(!disposed)DT.toast("项目列表读取失败，请刷新重试")}
    }
    async function navigate(next,force=false){
      if(!active()||working||collecting||refreshing)return;
      if(!loading)snapshots.set(scope,{term:query.value,purpose:[...purposes],origin:origin?.value,
        mode,ids:[...picks],scroll:grid.scrollTop,lastPick});
      const ticket=++epoch;
      const valid=()=>active()&&ticket===epoch;
      const previous=snapshots.get(next);
      const name=next==="all"?allProjects:next.startsWith("project:")?next.slice(8):current;
      const results=[], failed=[];
      loading=true;
      grid.inert=toolbar.inert=true;
      grid.setAttribute("aria-busy","true");
      loadNote="正在读取素材…";
      draw();
      try{
        if(force){
          refreshing=true;
          if(DT.live){
            await DT.sync.refreshReferenceProject(current,s);
            if(valid())refreshCast();
          }
          if(!valid())return;
          await indexProjects();
        }else if(next==="all"&&!projectList.length)await indexProjects();
        if(!valid())return;
        const projects=name===allProjects?projectList.map(x=>x.name):name===current?[]:[name];
        let cursor=0;
        async function worker(){
          while(valid()&&cursor<projects.length){
            const i=cursor++, p=projects[i];
            try{
              const list=DT.live?await DT.sync.readKind(p,kind):DT.demoProjects[p][kind];
              results[i]=list;
            }catch(err){failed.push(p);results[i]=[]}
          }
        }
        await Promise.all(Array.from({length:Math.min(3,projects.length)},worker));
        if(!valid())return;
        if(name===allProjects){
          const wrap=(p,items)=>items.map(it=>({...it,originProject:p,original:it,id:JSON.stringify([p,it.id])}));
          other=[...wrap(current,local(kind)),...projects.flatMap((p,i)=>wrap(p,results[i]))];
        }else other=results[0]||[];
        project=name;scope=next;
        loadNote=failed.length?`${failed.length} 个项目未能读取，请刷新重试`:"";
        mode=next==="bench"?"manage":previous?.mode||"";
        picks.clear();resolved.clear();batchNote="";
        previous?.ids.forEach(id=>picks.add(id));lastPick=previous?.lastPick??null;
        query.value=previous?.term||"";purposes.clear();previous?.purpose.forEach(p=>purposes.add(p));
        if(origin)origin.value=previous?.origin||"";
      }catch(err){loadNote=err.message||"素材读取失败，请重试"}
      finally{
        refreshing=false;
        if(valid()){
          loading=false;
          grid.inert=toolbar.inert=false;
          grid.removeAttribute("aria-busy");
          paintNav();draw();grid.scrollTop=previous?.scroll||0;
        }
      }
    }
    nav.onclick=e=>{const b=e.target.closest("[data-scope]");if(b)navigate(b.dataset.scope)};
    let expanded=false, lastTags="";
    function paintTags(counts,total){
      const options=[...new Set([...PURPOSES[kind].slice(1),...counts.keys(),"未设置",...purposes])]
        .filter(p=>p&&(counts.has(p)||purposes.has(p)));
      const chip=(p,n,on)=>`<button type="button" data-tag="${esc(p)}" aria-pressed="${on}">${on&&p?"✓ ":""}${esc(p||"全部")} <small>${n}</small></button>`;
      const html=chip("",total,!purposes.size)+options.map((p,i)=>expanded||i<4||purposes.has(p)?chip(p,counts.get(p)||0,purposes.has(p)):"").join("")+
        (options.length>4?`<button type="button" data-expand aria-expanded="${expanded}">${expanded?"收起":"更多"}</button>`:"");
      if(html!==lastTags){tags.innerHTML=lastTags=html}
    }
    tags.onclick=e=>{
      const b=e.target.closest("button");if(!b||working||collecting||loading)return;
      const p=b.dataset.tag;
      if(p===undefined)expanded=!expanded;
      else if(!p)purposes.clear();
      else if(!purposes.delete(p))purposes.add(p);
      draw();grid.scrollTop=0;
      [...tags.children].find(x=>x.dataset.tag===p)?.focus({preventScroll:true});
    };
    async function uploadHere(files,use=false){
      if(!active()||body.hidden||working||collecting||loading||!files.length)return;
      const bench=scope==="bench"&&!use;
      working=true;
      body.querySelector("[data-cd=upload]").disabled=true;
      let items;
      try{items=await uploadInto(kind,files,use)}
      catch(err){DT.toast(err.message)}
      finally{working=false;body.querySelector("[data-cd=upload]").disabled=false}
      if(!items?.length||!active())return;
      if(bench){
        const fresh=eligible(kind,items);
        if(fresh.length)commitBatch("add",[[kind,fresh]]);
      }
      if(body.hidden||use){draw();return}
      if(!bench&&scope!=="local")await navigate("local");
      if(!active())return;
      query.value="";
      if(origin)origin.value="";
      purposes.clear();picks.clear();lastPick=null;mode=bench?"manage":"";
      draw();
      const id=items[0].id;
      const tile=[...grid.children].find(el=>(el.dataset.centerId||el.dataset.batchId)===id);
      if(tile){tile.scrollIntoView({block:"nearest"});tile.focus({preventScroll:true})}
    }

    const asRows=items=>items.map(it=>({it,k:kind,key:it.id}));
    let actionRows=[];
    const actions=DT.reference.libraryActions({
      root:body,current,series:s,demoKind:kind,valid:()=>active()&&!body.hidden&&project===current,
      choices:()=>actionRows,usage:r=>M.segments(s).filter(seg=>seg.refs[kind].some(ref=>ref.id===r.it.id)),
      getBusy:()=>working||collecting||loading,setBusy:v=>{working=v},paintInfo:()=>{},
      draw:()=>{refreshCast();if(active())draw()}
    });
    async function duplicates(){
      const ready=()=>active()&&!body.hidden&&scope==="local"&&project===current&&kind!=="video";
      if(!ready()||working||loading||collecting)return;
      const cards=local(kind), byId=new Map(cards.map(it=>[it.id,it]));
      let result;
      working=true;
      try{
        if(DT.live)result=await DT.api.duplicates(current,kind);
        else{
          const sets=new Map();
          for(const it of cards){
            const key=it.demoDigest;
            if(!key)continue;
            if(!sets.has(key))sets.set(key,[]);
            sets.get(key).push(it.id);
          }
          result={groups:[...sets.values()].filter(ids=>ids.length>1),skipped:0};
        }
      }catch(err){DT.toast(err.message);return}finally{working=false}
      if(!ready())return;
      const {groups,skipped,revision}=result;
      const suffix=skipped?" · "+skipped+" 项无法核验":"";
      if(!groups.length)return DT.toast("未发现完全相同的素材"+suffix);
      if(groups.flat().some(id=>!byId.has(id)))return DT.toast("素材库已变化，请刷新");
      const panel=h('<div class="dlg-text"><p>每组选择一张保留在库中。名称或用途需要分别保留时，请取消勾选该组。已有引用不变，可通过「恢复关联」撤销。</p></div>');
      const uses=new Map();
      for(const seg of M.segments(s))for(const ref of seg.refs[kind])uses.set(ref.id,(uses.get(ref.id)||0)+1);
      const plans=groups.map((ids,i)=>{
        const box=h('<section style="padding:12px 0;border-top:1px solid currentColor"><label><input type="checkbox"> 整理第 '+(i+1)+' 组</label></section>');
        const enabled=box.querySelector("input");
        const rows=ids.map(id=>byId.get(id)).sort((a,b)=>(uses.get(b.id)||0)-(uses.get(a.id)||0));
        enabled.checked=rows.every(it=>it.purpose===rows[0].purpose&&it.note===rows[0].note);
        for(const it of rows){
          const line=h('<label style="display:flex;align-items:center;gap:10px;padding:6px;cursor:pointer"><input type="radio"><span style="overflow-wrap:anywhere"></span></label>');
          const radio=line.firstChild;
          radio.name="keep37_"+i;radio.value=it.id;radio.checked=it===rows[0];
          radio.onchange=()=>enabled.checked=true;
          if(kind==="image"&&it.src){
            const img=new Image(48,48);img.style.objectFit="contain";img.src=it.src;radio.after(img);
          }
          line.lastChild.textContent=it.name+" · "+(it.purpose||"未设置")+" · 本剧引用 "+(uses.get(it.id)||0)+" 次"+(it.note?" · "+it.note:"");
          box.append(line);
        }
        panel.append(box);
        return {box,enabled,rows};
      });
      DT.dialog.open({title:"素材查重",resize:"library",sub:groups.length+" 组相同素材"+suffix,body:panel,buttons:[
        {label:"检查引用",kind:"primary",run:()=>{
          if(!ready())return;
          const pairs=[];
          for(const {box,enabled,rows} of plans)if(enabled.checked){
            const keeper=box.querySelector("input[type=radio]:checked").value;
            for(const it of rows)if(it.id!==keeper)pairs.push([it.id,keeper]);
          }
          if(!pairs.length){DT.toast("请勾选要整理的组");return false}
          actionRows=asRows(pairs.map(([id])=>byId.get(id)));
          actions.remove(actionRows,Object.fromEntries(pairs),revision);
        }},{label:"取消"}]});
    }
    function detach(items){
      if(project!==current||kind==="video"||!items.length||working||collecting||loading)return;
      actionRows=asRows(items);
      return actions.remove(actionRows);
    }
    async function acquire(item){
      const original=raw(item),from=source(item);
      if(from===current||kind==="video")return original;
      const it=DT.live?await DT.sync.collectItem(kind,original,from):{...original,source:from};
      if(!it)throw Error("素材未能收进本剧素材库，请重试");
      resolved.set(item.id,it.id);
      if(!DT.live&&!libNow().some(x=>x.id===it.id))libNow().push(it);
      return it;
    }
    async function stageMany(items){
      if(!active()||loading||working||collecting||!items.length)return;
      const available=K.max-g.refs[kind].length;
      const needed=new Set(items.filter(it=>M.availableRef(kind,it)&&!g.refs[kind].some(r=>r.id===targetId(it))).map(targetId));
      if(needed.size>available)return DT.toast(`本段还能加入 ${available} 项，请减少选择或先加入候场`);
      const before=JSON.stringify(g.refs[kind]), seen=new Set(g.refs[kind].map(r=>r.id)), fresh=[];
      const owner=DT.data.library;
      const valid=()=>active()&&!body.hidden&&owner===DT.data.library&&JSON.stringify(g.refs[kind])===before;
      collecting=true;
      try{
        for(const item of items){
          if(!valid())return;
          if(seen.size>=K.max)break;
          if(seen.has(targetId(item))||!M.availableRef(kind,item))continue;
          const it=await acquire(item);
          if(!valid())return;
          if(!seen.has(it.id)){seen.add(it.id);fresh.push(it)}
        }
        if(!fresh.length)return DT.toast("没有可加入的素材，请检查剩余位置和已用素材");
        for(const it of fresh)if(!libNow().some(x=>x.id===it.id))libNow().push({...it,orphan:true});
        const next=g.refs[kind].concat(fresh.map(it=>M.stageRef(g,kind,it)));
        await commitRefs(g,kind,next,"批量加入本段",{benchIds:fresh.map(it=>it.id)});
        if(active()){
          picks.clear();lastPick=null;
          if(scope!=="bench")mode="";
          draw();
          DT.toast(`已加入本段 ${fresh.length} 项，跳过 ${items.length-fresh.length} 项`);
        }
      }catch(err){DT.toast(err.message)}
      finally{collecting=false}
    }
    function folder(name,area){
      if(!DT.live)return DT.toast("演示模式不会打开本地文件夹");
      if(!["localhost","127.0.0.1","[::1]"].includes(location.hostname))return DT.toast("请在运行 ComfyUI 的电脑上打开目录");
      DT.api.openAssetFolder(area,name).catch(err=>DT.toast(err.message));
    }
    const tileOf=node=>node.closest("[data-center-id],[data-batch-id]");
    const itemOf=tile=>tile&&visible.find(x=>x.id===(tile?.dataset.centerId??tile?.dataset.batchId));
    function menu(tile,point){
      const it=itemOf(tile);
      if(!it||working||loading||collecting||!active())return;
      const own=project===current&&!it.orphan, localEdit=own&&kind!=="video"&&scope!=="bench";
      const items=picks.has(it.id)?selectedItems():[it], ids=items.map(x=>x.id);
      const safe=fn=>()=>active()&&!body.hidden&&tile.isConnected&&itemOf(tile)===it&&!working&&!loading&&!collecting?fn():DT.toast("素材已变化，请重新选择");
      const entries=[
        {label:"预览",icon:"pi-eye",disabled:!it.src,reason:"预览不可用",run:safe(()=>DT.reference.preview(kind,raw(it)))},
        {label:"加入本段",icon:"pi-plus",disabled:g.refs[kind].length>=K.max,reason:"本段已满",run:safe(()=>stageMany(items))},
        ...(mode==="manage"?[]:[{label:"加入候场",icon:"pi-bookmark",disabled:!eligible(kind,items).length,reason:"已加入或不可用",run:safe(()=>runBatch("add",[[kind,items]]))}]),"-"];
      if(own&&tile.dataset.own){
        entries.push({label:kind==="video"?"素材信息":"素材信息与备注",icon:"pi-info-circle",run:safe(()=>assetInfo(tile,it.id))});
        tile.dispatchEvent(new CustomEvent("center-options",{bubbles:true,detail:{entries,safe}}));
      }
      if(own&&tile.dataset.own)entries.push({label:"重命名素材",kbd:"F2",icon:"pi-pencil",run:safe(()=>tile.querySelector(".name-entry")?.click())});
      if(localEdit&&items.length===1)entries.push({label:"创建独立副本",run:safe(async()=>{
        if(working||loading||collecting)return;
        working=true;
        try{
          if(DT.live)await DT.sync.copyCard(kind,raw(it));
          else{
            const original=raw(it);
            original.demoDigest??=original.id;
            DT.data.library[kind].push({...original,id:DT.u.uid(kind[0]),name:it.name+" 副本"});
          }
          if(active()){draw();DT.toast("已创建副本，可单独设置用途")}
        }catch(err){DT.toast(err.message)}finally{working=false}
      })});
      if(localEdit)entries.push({label:"设置素材用途",sub:PURPOSES[kind].map(p=>({label:p,checked:items.length===1&&p===it.purpose,run:safe(()=>actions.edit(asRows(items),{purpose:p}))}))});
      if(!own&&!it.orphan&&scope!=="bench")entries.push({label:"查看所在项目",run:safe(()=>navigate(source(it)===current?"local":"project:"+source(it)))});
      const area=kind==="video"?it.entry?.source||"uploads":kind;
      entries.push({label:"打开项目素材目录",icon:"pi-folder-open",run:safe(()=>folder(it.entry?.project||source(it),area))});
      if(localEdit)entries.push("-",{label:"从本剧素材库移除"+(ids.length>1?`（${ids.length}）`:""),danger:true,kbd:"Delete",run:safe(()=>detach(items))});
      else if(kind==="video")entries.push("-",{label:"从素材库移除",disabled:true,reason:"请在 Toolbox 的"+(it.pool||"投放池或裁切池")+"管理原视频"});
      if(point)DT.menu.show(entries,point.x,point.y);else DT.menu.atElement(entries,tile);
    }
    grid.addEventListener("center-menu",e=>menu(e.target,e.detail));
    grid.addEventListener("contextmenu",e=>{
      const tile=tileOf(e.target);
      if(!tile||DT.u.isText(e.target))return;
      e.preventDefault();menu(tile,{x:e.clientX,y:e.clientY});
    });
    body.addEventListener("click",e=>{
      const op=e.target.closest("[data-mc]")?.dataset.mc;
      if(op){
        e.stopImmediatePropagation();
        if(op==="reload")return navigate(scope,true);
        if(op==="duplicates")return duplicates();
        if(op==="restore")return actions.historyDialog();
        if(op==="more")return menu(tileOf(e.target));
        if(op==="folder"){
          if(kind!=="video")return folder(project,kind);
          return DT.menu.atElement([["投放池","uploads"],["裁切池","segments"]].map(([label,key])=>({label,run:()=>folder(project,key)})),e.target.closest("button"));
        }
      }
      const tile=e.target.closest("[data-center-id]");
      if(!tile||loading||working||collecting||!(e.ctrlKey||e.metaKey||e.shiftKey))return;
      e.preventDefault();e.stopImmediatePropagation();
      mode="pick";lastPick=tile.dataset.centerId;picks.add(lastPick);draw();grid.querySelector(`[data-batch-id="${CSS.escape(lastPick)}"]`)?.focus({preventScroll:true});
    },true);
    body.addEventListener("keydown",e=>{
      if(DT.u.isText(e.target)||e.isComposing||!active()||loading||working||collecting)return;
      const tile=tileOf(e.target), item=itemOf(tile);
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="a"&&!e.target.closest(".cd-left")){
        e.preventDefault();e.stopPropagation();mode||="pick";visible.forEach(it=>picks.add(it.id));draw();
        grid.querySelector("[data-batch-id]")?.focus({preventScroll:true});
      }else if(e.key==="Delete"&&!e.repeat&&(item||picks.size)&&kind!=="video"&&project===current&&scope!=="bench"&&!e.target.closest(".cd-left")){
        e.preventDefault();e.stopPropagation();detach(item&&!picks.has(item.id)?[item]:selectedItems());
      }else if(item&&(e.key==="ContextMenu"||e.shiftKey&&e.key==="F10")){
        e.preventDefault();menu(tile);
      }
    });


    const lab = () => M.labels(g.refs);
    if (kind !== "audio") body.classList.add("castdlg-grid");
    // Empty right side never just says "nothing": point to where it might be (plan: 有/无筛选与空状态).
    const emptyPool = () => {
      const term = body.querySelector(".cd-right .cd-tools input").value.trim() || purposes.size || body.querySelector(".cd-source")?.value;
      if (term) return `<div class="empty sm"><p>没有匹配的${K.name}</p></div>`;
      if(scope==="bench"||scope==="recent"||scope==="all")return `<div class="empty sm"><p>${scope==="bench"?"候场暂无":scope==="recent"?"最近没有使用":"没有找到"}${K.name}</p><button class="btn sm" data-cd="back">回到本剧</button></div>`;
      if (project === current) return `<div class="empty sm"><p>本剧素材库还没有${K.name}</p><span class="t3">上传，或从其他项目找</span><button class="btn sm" data-cd="project"><i class="pi pi-images"></i>去有${K.name}的项目找</button></div>`;
      return `<div class="empty sm"><p>这个项目没有${K.name}</p><button class="btn sm" data-cd="project"><i class="pi pi-images"></i>换一个有${K.name}的项目</button><button class="btn sm is-ghost" data-cd="back">回到本剧</button></div>`;
    };
    const videoPreview = (it) => kind === "video" && it?.src
      ? `<button class="icon-btn sm cd-preview" type="button" data-video-preview="${esc(it.id)}" data-tip="预览视频" aria-label="预览 ${esc(it.name)}"><i class="pi pi-play"></i></button>` : "";
    let lastPoolHtml;
    const draw = () => {
      const L = lab(), rows = g.refs[kind];
      body.querySelector(".cd-count").textContent = `${rows.length}/${K.max}`;
      // Header says where you are: this series' library, or browsing another project (picks get collected here).
      const away = project !== current;
      const label=scopeLabel();
      body.querySelector(".cd-lib-title").textContent=label;
      body.querySelector(".cd-lib-from").textContent=scope==="local"?current:"";
      body.querySelector("[data-mc=duplicates]").hidden=body.querySelector("[data-mc=restore]").hidden=scope!=="local"||kind==="video";
      body.querySelector("[data-mc=folder]").hidden=project===allProjects||scope==="bench"||scope==="recent";
      const note = body.querySelector(".cd-browse-note");
      note.hidden = !away && !loadNote;
      note.querySelector("span").textContent = loadNote || (kind==="video"?"视频按来源引用，原项目保持不变":"选用其他项目的素材会自动收进本剧素材库");
      const srcSel = body.querySelector(".cd-source");
      if (srcSel) {
        srcSel.hidden = scope!=="local";
        const was = srcSel.value, froms = [...new Set(libNow().filter((it) => !it.orphan && it.source).map((it) => it.source))];
        srcSel.innerHTML = `<option value="">全部来源</option><option value="@own">本剧上传</option>${froms.map((p) => `<option value="${esc(p)}">来自 ${esc(p)}</option>`).join("")}`;
        srcSel.value = [...srcSel.options].some((o) => o.value === was) ? was : "";
      }
      const upload = body.querySelector('[data-cd="upload"]');
      upload.disabled = collecting||loading;
      upload.lastChild.textContent=scope==="bench"?"上传并入候场":scope==="local"?"上传":"上传至本剧";
      upload.dataset.tip = "上传到本剧素材库 · "+current;
      const selected = body.querySelector(".cd-rows");
      const selectedImages = new Map([...selected.querySelectorAll(".cd-media img")].map(img => [img.closest(".cd-row").dataset.asset, img]));
      selected.innerHTML = rows.length ? rows.map((r, i) => {
        const it = libNow().find((x) => x.id === r.id);
        const label = kind === "image" ? L.image[i] : kind === "audio" ? L.audio[i] : L.video[i];
        const media = kind === "image" ? `<img src="${esc(it?.src||"")}" alt="" draggable="false">` : kind === "video" ? it?.poster ? `<img src="${esc(it.poster)}" alt="" draggable="false">` : "无封面" : `<i class="pi pi-volume-up" aria-hidden="true"></i>`;
        return `<div class="cd-row" tabindex="0" role="group" aria-haspopup="menu" data-i="${i}" data-asset="${esc(r.id)}">
          ${kind === "audio" ? '<i class="pi pi-bars grip" draggable="true" data-tip="拖动排序"></i>' : ""}
          ${kind==="audio"?`<button class="icon-btn sm mc-listen" data-listen="${esc(r.id)}" aria-label="试听原音频" data-tip="试听原音频" ${it?.src?"":"disabled"}><i class="pi pi-play"></i></button>`:`<div class="cd-media is-${kind}" draggable="true" data-tip="拖动封面排序">${media}${videoPreview(it)}</div>`}
          <div class="cd-main"><div class="cd-line1"><code data-tip="${esc(label)}">${esc(label.replace(/^<Picture (\d+)>$/, "P$1").replace(/^<Video (\d+)>$/, "V$1"))}</code>${nameEntry(it?.name||"已删除","cd-name",!it?.orphan&&M.availableRef(kind,it))}<button class="icon-btn sm cd-info" data-cd-info="${esc(r.id)}" data-tip="名称和备注（全剧共用）" aria-label="编辑素材信息"><i class="pi pi-info-circle"></i></button>${pinButton(kind,r)}</div>
            <div class="cd-line2"><select class="field" data-purpose="${i}" aria-label="用途">${PURPOSES[kind].map((p) => `<option${p === r.purpose ? " selected" : ""}>${p}</option>`).join("")}</select>
              ${kind === "audio" ? `<button type="button" class="icon-btn sm" data-whole="${i}" aria-label="恢复整段" data-tip="恢复整段" ${!r.start&&r.end==null?"disabled":""}><i class="pi pi-replay"></i></button><input aria-label="截取开始秒数" class="field t-in" type="number" step="0.1" min="0" value="${r.start}" data-ab="start:${i}"><span class="t3">–</span><input class="field t-in" type="number" step="0.1" aria-label="截取结束秒数" value="${r.end ?? ""}" placeholder="${it?.dur || "结尾"}" data-ab="end:${i}"><span class="t3">${it?.dur ? `/ ${durText(it.dur)}` : ""}</span>` : ""}
              ${kind === "video" ? `<span class="t3">${esc(it?.pool || "")}</span><label class="switch sm${it?.hasAudio ? "" : " is-disabled"}" ${it?.hasAudio ? "" : `data-tip="${soundState(it)}"`}><input type="checkbox" data-track="${i}" ${r.audio ? "checked" : ""} ${it?.hasAudio || r.audio ? "" : "disabled"}><i></i>${it?.hasAudio||r.audio?"原音轨":soundState(it)}</label>` : ""}
            </div>${kind === "audio" && it?.dur ? `<div class="cd-trim" data-trim="${i}"><span class="cd-wave">读取波形…</span><span class="trim-sel" style="left:${(r.start / it.dur) * 100}%;width:${((aEnd(r, it) - r.start) / it.dur) * 100}%"><i class="h l"></i><i class="h r"></i></span></div>` : ""}
            </div>
          <button class="icon-btn sm cd-down" data-bench-down="${i}" data-tip="下场（留在候场）" aria-label="下场"><i class="pi pi-arrow-down"></i></button><button class="icon-btn sm" data-rm="${i}" aria-label="从这一段移除" data-tip="从这一段移除"><i class="pi pi-times"></i></button></div>`;
      }).join("") : `<div class="empty sm"><p>这一段还没有${K.name}</p><span class="t3">从素材库点击加入，或直接拖入文件</span></div>`;
      // 候场 in the workbench: same items as the editor's bench strip, with 上场 / remove.
      const bench = M.bench()[kind], usedHere = new Set(rows.map((r) => r.id));
      const filters = body.querySelector(".cd-bench-tools");
      filters.hidden = !bench.length || (DT.data.prefs.benchShut || []).includes(kind);
      const [search, purpose] = filters.querySelectorAll("input, select");
      const query = search.value.trim().toLowerCase();
      const filter = (r) => {
        const it = DT.data.library[kind].find((x) => x.id === r.id);
        return (!query || (it?.name || "").toLowerCase().includes(query)) &&
          (!purpose.value || it?.purpose === purpose.value);

      };
      // Same shelf as the editor strip (grid, hover actions, fold, first row until +n); empty state says what it is for.
      body.querySelector(".cd-bench").innerHTML = bench.length
        ? benchShelfHtml(kind, bench, { up: "data-cd-bench-up", drag: "data-cd-bench", full: rows.length >= K.max, used: usedHere }, { filter })
        : `<div class="bench-head"><b>剧集候场</b></div><span class="t3 cd-bench-empty">暂无候场素材</span>`;
      fitBench(body);
      initCards();
      selected.querySelectorAll(".cd-media img").forEach(img => {
        const old = selectedImages.get(img.closest(".cd-row").dataset.asset);
        if (old && old.getAttribute("src") === img.getAttribute("src")) img.replaceWith(old);
      });
      if (kind === "audio") body.querySelectorAll(".cd-wave").forEach((el) => {
        const it = libNow().find((x) => x.id === rows[+el.parentElement.dataset.trim]?.id);
        if (!it?.src) { el.textContent = "波形不可用"; return; }
        readAudioPeaks(it.src).then((peaks) => {
          if (!el.isConnected) return;
          const max = Math.max(.001, ...peaks);
          const path = Array.from(peaks, (peak, x) => {
            const a = Math.max(.25, 14 * peak / max);
            return `M${x + .5} ${16 - a}v${2 * a}`;
          }).join("");
          el.innerHTML = `<svg viewBox="0 0 192 32" preserveAspectRatio="none" role="img" aria-label="音频波形"><path d="${path}"/></svg>`;
        }, () => { el.textContent = "波形不可用"; });
      });
      const term = body.querySelector(".cd-right .cd-tools input").value.trim().toLowerCase();
      const sf = scope==="local" ? body.querySelector(".cd-source")?.value || "" : "";
      const srcOk = (it) => !sf || (sf === "@own" ? !it.source : it.source === sf);
      // Match an external card to its collected copy before testing the current segment's status.
      const inSeg = usedHere, parked = new Set(bench.map((r) => r.id));
      const full=g.refs[kind].length>=K.max;
      const libraryById=new Map(libNow().map(it=>[it.id,it]));
      shelfIndex=new Map(bench.map(r=>[r.id,r]));
      const candidates=mode==="manage"?bench.map(r=>libraryById.get(r.id)||{id:r.id,name:"已失效"}):pool();
      const words=term.split(/\s+/);
      const matched=candidates.filter(it=>{
        if(!srcOk(it))return false;
        if(!term)return true;
        const text=[it.name,it.purpose,it.note,it.source,source(it)].join(" ").toLowerCase();
        return words.every(w=>text.includes(w));
      });
      const counts=new Map();
      const role=it=>it.purpose||"未设置";
      for(const it of matched)counts.set(role(it),(counts.get(role(it))||0)+1);
      paintTags(counts,matched.length);
      visible=purposes.size?matched.filter(it=>purposes.has(role(it))):matched;
      const shown=new Set(visible.map(it=>it.id));
      for(const id of picks)if(!shown.has(id))picks.delete(id);
      tools();
      const poolHtml = mode ? visible.map(pickCard).join("")||emptyPool() : visible.map((it) => {
        const media = kind === "image" ? `<img loading="lazy" src="${esc(it.src)}" alt="" draggable="false">` : kind === "video" ? `<img loading="lazy" src="${esc(it.poster)}" alt="" draggable="false"><span class="tile-dur">${durText(it.dur)}</span>` : `<i class="pi pi-volume-up" aria-hidden="true"></i>`;
        const used=inSeg.has(targetId(it));
        const canUse = !used && !full && M.availableRef(kind,it);
        const canPark = !parked.has(targetId(it)) && M.availableRef(kind,it);
        return `<div class="cd-lib-item" tabindex="0" aria-haspopup="menu" data-center-id="${esc(it.id)}"${project===current ? ` data-own="${esc(it.id)}"` : ""}${canUse || canPark ? ` draggable="true" data-lib-drag="${esc(it.id)}"` : ""}><button class="cd-item${used ? " is-used" : ""}" data-add="${esc(it.id)}" aria-label="${esc(it.name)}" ${canUse ? "" : "disabled"} ${full && !used ? `data-tip="已满 ${K.max} 个"` : ""}>
          <span class="cd-thumb is-${kind}">${media}${used ? `<span class="pc-cover"><i class="pi pi-check"></i></span>` : ""}</span>${project===current?"</button>":""}${project===current?nameEntry(it.name,"cd-iname",!it.orphan&&M.availableRef(kind,it)):`<span class="cd-iname" title="${esc(it.name)}">${esc(it.name)}</span>`}<span class="t3"><span class="lib-purpose">${esc(it.purpose||"未设置")}</span>${it.fromGrab ? " · 截帧" : ""}${project === current && it.source ? `<span class="cd-src" title="来自 ${esc(it.source)}"> · ${esc(it.source)}</span>` : ""}</span>${project!==current?"</button>":""}${it.originProject?`<small class="mc-source" title="${esc(it.originProject)}">${esc(it.originProject)}</small>`:""}<button class="icon-btn sm mc-more" data-mc="more" aria-label="更多操作 · ${esc(it.name)}"><i class="pi pi-ellipsis-h"></i></button>${videoPreview(it)}${canPark ? `<button type="button" class="icon-btn sm cd-park" data-cd-park="${esc(it.id)}" data-tip="加入剧集候场" aria-label="将 ${esc(it.name)} 加入剧集候场"><i class="pi pi-bookmark"></i></button>` : ""}</div>`;
      }).join("") || emptyPool();
      if (poolHtml !== lastPoolHtml) {
        const poolEl = body.querySelector(".cd-lib");
        const thumbs = new Map([...poolEl.querySelectorAll("[data-add] img")].map(img => [img.closest("[data-add]").dataset.add, img]));
        poolEl.innerHTML = lastPoolHtml = poolHtml;
        poolEl.querySelectorAll("[data-add] img").forEach(img => {
          const old = thumbs.get(img.closest("[data-add]").dataset.add);
          if (old && old.getAttribute("src") === img.getAttribute("src")) img.replaceWith(old);
        });
      }
      onCount();
    };
    body.querySelector(".cd-bench-tools").addEventListener("input", draw);
    body.addEventListener("click", (e) => {
      const listen=e.target.closest("[data-listen]");
      if(listen)return DT.reference.preview("audio",libNow().find(it=>it.id===listen.dataset.listen));
      const whole=e.target.closest("[data-whole]");
      if(whole && kind==="audio"){
        const i=+whole.dataset.whole, ref=g.refs.audio[i];
        if(!ref || (!ref.start && ref.end==null))return;
        touch("恢复整段音频");
        Object.assign(ref,{start:0,end:null});
        draw();render();changed();
        body.querySelector(`[data-ab="start:${i}"]`)?.focus({preventScroll:true});
        return;
      }
      const park = e.target.closest("[data-cd-park]"); if (park) return useFromLibrary(park.dataset.cdPark, null, true);
      const add = e.target.closest("[data-add]"), rm = e.target.closest("[data-rm]");
      if(e.target.closest('[data-cd="back"]'))return navigate("local");
      if(e.target.closest('[data-cd="project"]'))return navigate("all");
      const image = e.target.closest(".cd-row .cd-media.is-image");
      if(image) {
        const rows=g.refs.image.map(r=>DT.data.library.image.find(x=>x.id===r.id));
        return imageViewer(rows,rows[+image.closest(".cd-row").dataset.i],image,g.refs.image,+image.closest(".cd-row").dataset.i);
      }
      const preview = e.target.closest("[data-video-preview]");
      if (preview) {
        const it = (preview.closest(".cd-lib") ? pool() : libNow()).find((x) => x.id === preview.dataset.videoPreview);
        DT.reference.preview(kind, it);
        return;
      }
      const info = e.target.closest("[data-cd-info]");
      if (info) { assetInfo(info, info.dataset.cdInfo); return; }
      if (add && !add.disabled) useFromLibrary(add.dataset.add, null);
      if (rm) removeRef(g, kind, +rm.dataset.rm).then(() => body.isConnected && draw());
      const bdown = e.target.closest("[data-bench-down]"); if (bdown) { benchRef(g, kind, +bdown.dataset.benchDown).then(() => body.isConnected && draw()); return; }
      const bup = e.target.closest("[data-cd-bench-up]"); if (bup && !bup.disabled) { unbenchRef(g, kind, +bup.dataset.cdBenchUp).then(() => body.isConnected && draw()); return; }

      if (e.target.closest("[data-cd=upload]")) {
        const pick = document.createElement("input"); pick.type = "file"; pick.multiple = true; pick.accept = `${kind}/*`;
        pick.onchange = () => uploadHere([...pick.files]);
        pick.click();
      }
    });
    body.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset.purpose) { touch("修改用途"); g.refs[kind][+t.dataset.purpose].purpose = t.value; refreshCast(); changed(); }
      if (t.dataset.track) { touch("开关原音轨"); g.refs[kind][+t.dataset.track].audio = t.checked; draw(); render(); changed(); DT.toast("已更新视频原声设置"); }
      if (t.dataset.ab) { touch("修改截取区间"); const [k, i] = t.dataset.ab.split(":"); g.refs.audio[+i][k] = k === "end" && t.value === "" ? null : Math.max(0, +t.value); draw(); render(); changed(); }
      if (t.matches(".cd-source")) draw();
    });
    body.querySelector(".cd-right .cd-tools input").addEventListener("input", draw);
    body.addEventListener("dragover", (e) => {
      if (!DT.u.externalFiles(e)) return;
      const left = e.target.closest(".cd-left");
      if(!left&&scope==="bench")return DT.u.fileHint(e,body.querySelector(".cd-right"),"松开上传至本剧并加入候场",kind,"");
      hintCastFiles(e,left||body.querySelector(".cd-right"),kind,!!left);
    });
    body.addEventListener("drop", (e) => {
      if (!DT.u.externalFiles(e) || !e.dataTransfer.files.length) return;
      e.preventDefault(); e.stopPropagation();
      const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith(`${kind}/`));
      if (files.length) uploadHere(files,!!e.target.closest(".cd-left"));
      else DT.toast("请拖入" + KIND[kind].name + "文件");
    });
    // Reorder rows by dragging.
    let from = null;
    body.addEventListener("dragstart", (e) => { const r = e.target.closest(".cd-row"); if (!r) return; if (!e.target.closest(".grip, .cd-media[draggable=true]") || e.target.closest("button")) { e.preventDefault(); return; } from = +r.dataset.i; r.classList.add("is-dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(from)); });
    body.addEventListener("dragover", (e) => { const r = e.target.closest(".cd-row"); if (from === null || !r) return; e.preventDefault(); body.querySelectorAll(".drop-before,.drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after")); const b = r.getBoundingClientRect(); const before = kind === "audio" ? e.clientY < b.top + b.height / 2 : e.clientX < b.left + b.width / 2; r.classList.add(before ? "drop-before" : "drop-after"); });
    body.addEventListener("drop", (e) => {
      const r = e.target.closest(".cd-row"); if (from === null || !r) return; e.preventDefault();
      let to = +r.dataset.i + (r.classList.contains("drop-after") ? 1 : 0);
      const at = from; if (to > from) to--; from = null;
      if (to !== at) moveRef(g, kind, at, to).then(() => body.isConnected && draw());
    });
    body.addEventListener("dragend", () => { from = null; body.querySelectorAll(".is-dragging,.drop-before,.drop-after").forEach((x) => x.classList.remove("is-dragging", "drop-before", "drop-after")); });
    // Drag a 这一段使用 card onto 候场 → 下场; drag a 候场 card onto 这一段使用 → 上场 (at the drop position).
    let benchFrom = null;
    body.addEventListener("dragstart", (e) => {
      if (e.target.closest("[data-media-action]")) return e.preventDefault();
      const bt = e.target.closest?.("[data-cd-bench]"); if (!bt) return;
      benchFrom = +bt.dataset.cdBench; bt.classList.add("is-dragging");
      e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/x-dt-bench", String(benchFrom));
    });
    body.addEventListener("dragover", (e) => {
      const zone = e.target.closest(".cd-bench");
      if (from !== null && zone) { e.preventDefault(); zone.classList.add("is-lib-over"); return; }
      if (benchFrom !== null && e.target.closest(".cd-left") && !zone) {
        e.preventDefault(); body.querySelectorAll(".drop-before,.drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
        const r = e.target.closest(".cd-row");
        if (r) { const b = r.getBoundingClientRect(), before = kind === "audio" ? e.clientY < b.top + b.height / 2 : e.clientX < b.left + b.width / 2; r.classList.add(before ? "drop-before" : "drop-after"); }
      }
    });
    body.addEventListener("dragleave", (e) => { const z = e.target.closest?.(".cd-bench"); if (z && !z.contains(e.relatedTarget)) z.classList.remove("is-lib-over"); });
    body.addEventListener("drop", (e) => {
      const zone = e.target.closest(".cd-bench");
      if (from !== null && zone) {
        e.preventDefault(); e.stopPropagation(); zone.classList.remove("is-lib-over");
        const i = from; from = null; benchRef(g, kind, i).then(() => body.isConnected && draw()); return;
      }
      if (benchFrom !== null && e.target.closest(".cd-left") && !zone) {
        e.preventDefault(); e.stopPropagation();
        const r = e.target.closest(".cd-row"), at = r ? +r.dataset.i + (r.classList.contains("drop-after") ? 1 : 0) : null, j = benchFrom; benchFrom = null;
        body.querySelectorAll(".drop-before,.drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
        unbenchRef(g, kind, j, at).then(() => body.isConnected && draw());
      }
    }, true);
    body.addEventListener("dragend", () => { benchFrom = null; body.querySelectorAll(".bench-tile.is-dragging, .cd-bench.is-lib-over").forEach((x) => x.classList.remove("is-dragging", "is-lib-over")); });
    // Library → this segment by dragging, at the drop position (empty area = append).
    let libFrom = null;
    const clearMarks = () => body.querySelectorAll(".drop-before,.drop-after,.is-lib-over").forEach((x) => x.classList.remove("drop-before", "drop-after", "is-lib-over"));
    body.addEventListener("dragstart", (e) => {
      const it = e.target.closest?.("[data-lib-drag]"); if (!it) return;
      libFrom = it.dataset.libDrag; it.classList.add("is-dragging");
      e.dataTransfer.effectAllowed = "copy"; e.dataTransfer.setData("text/x-dt-lib", libFrom);
    });
    body.addEventListener("dragover", (e) => {
      if (libFrom === null) return;
      const left = e.target.closest(".cd-left"); if (!left) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "copy"; clearMarks();
      if (e.target.closest(".cd-bench")) { body.querySelector(".cd-bench").classList.add("is-lib-over"); return; }
      const r = e.target.closest(".cd-row");
      if (r) { const b = r.getBoundingClientRect(), before = kind === "audio" ? e.clientY < b.top + b.height / 2 : e.clientX < b.left + b.width / 2; r.classList.add(before ? "drop-before" : "drop-after"); }
      else left.classList.add("is-lib-over");
    });
    body.addEventListener("drop", (e) => {
      if (libFrom === null || !e.target.closest(".cd-left")) return;
      e.preventDefault(); e.stopPropagation();
      const r = e.target.closest(".cd-row"), id = libFrom;
      const at = r ? +r.dataset.i + (r.classList.contains("drop-after") ? 1 : 0) : null;
      const toBench = !!e.target.closest(".cd-bench");
      clearMarks();
      useFromLibrary(id, at, toBench);
    });
    body.addEventListener("dragend", () => { if (libFrom === null) return; libFrom = null; clearMarks(); body.querySelectorAll("[data-lib-drag].is-dragging").forEach((x) => x.classList.remove("is-dragging")); });
    // Click or drag a library card into this segment. From another project the asset is first collected into this
    // series' library, so it is still on the right next time (director-cast-workspace.md「素材从哪来」).
    let collecting = false;
    // `toBench`: park it in 候场 instead of putting it on stage (no number, no slot, nothing to confirm).
    const useFromLibrary = async (id, at, toBench = false) => {
      let found = pool().find((x) => x.id === id);
      if (!found || collecting || working || loading || !active()) return;
      if (project !== current) {
        const ticket=epoch;
        collecting=true;
        try { found=await acquire(found); }
        catch(err){DT.toast(err.message);return}
        finally { collecting=false; }
        if(!active()||body.hidden||ticket!==epoch)return;
      }
      if (toBench) {
        if (M.bench()[kind].some((x) => x.id === found.id)) { draw(); return; }
        const it = DT.data.library[kind].find((x) => x.id === found.id) || (DT.data.library[kind].push({ ...found, orphan: true }), found);
        touch(`放进候场`);
        addToBench(kind, it.id); DT.assetFind?.record(s,kind,it.id); refreshCast(); changed();
        if (body.isConnected) draw();
        return;
      }
      if (g.refs[kind].length >= K.max || g.refs[kind].some((x) => x.id === found.id)) { draw(); return; }
      const library = DT.data.library[kind];
      const it = library.find((x) => x.id === found.id) || (library.push({ ...found, orphan: true }), found);
      const list = [...g.refs[kind]];
      list.splice(at ?? list.length, 0, M.stageRef(g, kind, it));
      if (!await commitRefs(g, kind, list, "加入出场素材", { addToBench: it.id })) return;
      if (body.isConnected) draw();
      if (kind === "audio" && !found.dur && DT.live) DT.sync.audioDuration(DT.data.library.audio.find((x) => x.id === found.id)).then(() => { if (body.isConnected) { draw(); render(); } });
    };
    // Library-level info is shared by all segments.
    const assetInfo = (anchor, id) => {
      const it = libNow().find((x) => x.id === id); if (!it) return;
      const users = M.segments(s).filter((sg) => sg.refs[kind].some((r) => r.id === id));
      const canName = kind !== "video" || DT.live;
      const pop = h(`<div class="pop-body form-pop asset-info">
        <div class="pop-title">素材信息<span class="asset-scope"><i class="pi pi-globe"></i>全剧共用</span></div>
        <label class="asset-f"><span>名称</span><input class="field sm" maxlength="60" value="${esc(it.name)}" data-ai="name"${canName ? "" : " disabled"}></label>
        ${kind === "video" ? "" : `<label class="asset-f"><span>备注</span><textarea class="field sm" rows="3" maxlength="400" data-ai="note" placeholder="会写进素材清单">${esc(it.note || "")}</textarea></label>`}
        <p class="t3">${users.length ? `${users.length} 个段落在用，改动会同步到这些段落` : "还没有段落使用"}</p></div>`);
      pop.addEventListener("change", (e) => {
        const k = e.target.dataset.ai;
        if (k === "name") {
          const v = e.target.value.trim().slice(0, 60);
          if (!v || v === it.name) { e.target.value = it.name; return; }
          (DT.live ? DT.sync.renameItem(kind, it, v) : Promise.resolve(it.name = v))
            .then(() => { if (body.isConnected) draw(); render(); DT.toast("已重命名"); })
            .catch((err) => { e.target.value = it.name; DT.toast(err.message); });
        }
        if (k === "note") { const v = e.target.value.slice(0, 400); if (DT.live) DT.sync.noteItem(kind, it, v); else it.note = v; }
      });
      DT.pop.open(anchor, pop, { side: "bottom", find: () => anchor.isConnected?anchor:body.querySelector(`[data-cd-info="${CSS.escape(id)}"]`) });
      pop.querySelector("input")?.focus();
    };
    // Drag the audio trim range.
    body.addEventListener("pointerdown", (e) => {
      const tr = e.target.closest("[data-trim]"); if (!tr || e.button !== 0) return;
      e.preventDefault();
      const i = +tr.dataset.trim, r = g.refs.audio[i], it = libNow().find((x) => x.id === r.id), box = tr.getBoundingClientRect();
      const at = (x) => clamp(((x - box.left) / box.width) * it.dur, 0, it.dur);
      const mode = e.target.closest(".h.l") ? "l" : e.target.closest(".h.r") ? "r" : e.target.closest(".trim-sel") ? "move" : "new";
      const t0 = at(e.clientX), s0 = r.start, e0 = aEnd(r,it);
      let moved = false;
      tr.setPointerCapture(e.pointerId);
      const mv = (ev) => {
        if (!moved) {
          if (Math.abs(ev.clientX-e.clientX)<2 || (mode==="move" && !s0 && e0===it.dur)) return;
          touch("修改截取区间"); moved = true;
        }
        const t = at(ev.clientX), d = t - t0;
        const min = Math.min(.2, it.dur);
        if (mode === "l") r.start = Math.max(0, Math.min(e0 - min, t));
        else if (mode === "r") r.end = Math.min(it.dur, Math.max(r.start + min, t));
        else if (mode === "move") { const len = e0 - s0; r.start = clamp(s0 + d, 0, it.dur - len); r.end = r.start + len; }
        else { r.start = Math.min(t0, t, it.dur - min); r.end = Math.min(it.dur, Math.max(t0, t, r.start + min)); }
        r.start = clamp(Math.round(r.start * 100) / 100, 0, it.dur); r.end = clamp(Math.round(aEnd(r,it) * 100) / 100, r.start, it.dur);
        const sel = tr.querySelector(".trim-sel"); sel.style.left = `${(r.start / it.dur) * 100}%`; sel.style.width = `${((r.end - r.start) / it.dur) * 100}%`;
        const row = tr.closest(".cd-row"); row.querySelector('[data-ab^="start"]').value = r.start; row.querySelector('[data-ab^="end"]').value = r.end;
      };
      const events = new AbortController();
      const up = () => {
        events.abort();
        if (!moved) return;
        if(!r.start && r.end!=null && Math.abs(r.end-it.dur)<.005)r.end=null;
        draw(); render(); changed();
      };
      for (const name of ["pointermove", "pointerup", "pointercancel", "lostpointercapture"])
        tr.addEventListener(name, name === "pointermove" ? mv : up, { signal: events.signal });
    });
    draw();
    // Audio lengths are read from the files on demand, so the trim bar can appear.
    if (kind === "audio" && DT.live) Promise.all(g.refs.audio.map((r) => { const it = libNow().find((x) => x.id === r.id); return it ? DT.sync.audioDuration(it) : 0; })).then(() => body.isConnected && draw());
    indexProjects();
    return {el:body,refresh(){draw();onCount()},dispose(){epoch++;disposed=true}};
  }

  // ---------- actions ----------
  function generate(kind, segId, cardId = null, opt = {}) {
    const s = S(), g = M.seg(s, segId);
    if (!g) return;
    if (kind !== "refine" && !g.prompt.trim()) { DT.toast(`第 ${M.no(s, g)} 段还没有提示词`); return; }
    // A <已下场 …> marker means the prompt refers to an asset that is on the bench, i.e. not sent to the model.
    if (kind !== "refine" && /<已下场 (?:Picture|Audio|Video) \d+ #/.test(g.prompt)) {
      DT.toast(`第 ${M.no(s, g)} 段的正文有旧的下场标记，请手动更新这处引用`); return;
    }
    if (kind==="refine" && (DT.live || DT.demoRefine) && !opt.silent) {
      const target=cardId||g.cover;
      if(!target)return DT.toast("请先选择草稿");
      return DT.desk.refineChain(g,target,opt.seed??g.seed);
    }
    if (DT.live) {
      if (!s.workflow || !DT.data.workflows.some((w) => w.id === s.workflow)) { DT.toast("先在剧集设置里选择工作流 API", { action: { label: "剧集设置", run: () => DT.views.seriesSettings() } }); return; }
      const seed = opt.seed ?? g.seed;
      if (DT.desk.ui.fresh === g.id) DT.desk.ui.fresh = null;
      const body = { shots: [g.id], action: kind, ...(seed != null ? { seed } : {}), ...(kind === "refine" ? { clip_id: cardId || g.cover } : {}) };
      return DT.sync.enqueue(body).then((r) => {
        if (!r) return;
        DT.desk.refresh();
        if (!opt.silent) DT.toast(kind === "draft" ? "已加入队列：出草稿" : kind === "full" ? "已加入队列：直接出精修" : "已加入队列：精修");
      });
    }
    if (kind === "refine") {
      const c = M.card(s, cardId || g.cover);
      DT.history.push("精修");
      c.pending = true; c.stage = "draft";
      setTimeout(() => { c.pending = false; c.stage = "final"; DT.desk.refresh(); if (!opt.silent) DT.toast(`第 ${M.no(s, g)} 段 · 精修完成`); }, 2400);
      DT.data.jobs.unshift({ id: DT.u.uid("j"), series: s.id, seg: g.id, label: `${g.title || "未命名"} · 精修`, action: "精修", state: "running" });
      DT.desk.refresh();
      if (!opt.silent) DT.toast("已加入队列：精修");
      return;
    }
    DT.history.push(kind === "draft" ? "出草稿" : "直接出精修");
    const seed = opt.seed ?? g.seed;
    if (DT.desk.ui.fresh === g.id) DT.desk.ui.fresh = null;
    const turbo = DT.views.turboOf(s);
    const replaceTake = g.cover || null;
    const c = M.addCard(s, g, kind === "draft" ? "draft" : "final", { ...(seed != null ? { seed } : {}), ...(turbo ? { turbo } : {}) });
    const imgs = ["shot4", "shot5", "shot6", "shot7", "shot8", "shot9", "shot10", "shot11", "shot12"];
    const n = Math.floor(Math.random() * imgs.length);
    DT.data.jobs.unshift({ id: DT.u.uid("j"), series: s.id, seg: g.id, label: g.title || "未命名段落", action: kind === "draft" ? "出草稿" : "直接出精修", state: "running" });
    setTimeout(() => {
      M.finishCard(s, c, { img: imgs[n], video: `assets/clip${(n % 6) + 1}.mp4`, took: kind === "draft" ? 21 : 72, at: Date.now() }, replaceTake);
      const j = DT.data.jobs.find((x) => x.seg === g.id && x.state === "running"); if (j) j.state = "done";
      DT.desk.refresh();
      DT.views.refreshBoard();
      if (!opt.silent) DT.toast(`第 ${M.no(s, g)} 段 · ${kind === "draft" ? "草稿" : "精修"}完成`, { action: { label: "查看", run: () => { DT.desk.selectSeg(g.id); DT.desk.openStack(g.id, $(`#side [data-stack="${g.id}"]`)); } } });
    }, kind === "draft" ? 1600 : 2600);
    DT.desk.refresh();
    if (!opt.silent) DT.toast(kind === "draft" ? "已加入队列：出草稿" : "已加入队列：直接出精修");
  }
  function copyForLlm() {
    const s = S(), g = G(), lab = M.labels(g.refs), lib = DT.data.library, set = M.settings(s, g), z = M.size(set), p = M.parentSeg(s, g), pc = p && M.cover(s, p);
    const lines = ["# 段落信息", `第 ${M.no(s, g)} 段「${g.title || "未命名"}」，时长 ${set.seconds} 秒（${z.frames} 帧），画幅 ${M.ratioLabel(set.ratio,set.orientation)}，草稿 ${z.w}×${z.h}，精修 ${z.w2}×${z.h2}。`];
    lines.push(p ? `接续：接在第 ${M.no(s, p)} 段「${p.title}」的结尾继续生成。` : "接续：全新段落，从头生成。");
    lines.push("", "# 参考素材（编号以此为准）");
    g.refs.image.forEach((r, i) => { const it = lib.image.find((x) => x.id === r.id); lines.push(`${lab.image[i]} ${it?.name}：${r.purpose}${it?.note ? `。${it.note}` : ""}。`); });
    g.refs.video.forEach((r, i) => { const it = lib.video.find((x) => x.id === r.id); lines.push(`${lab.video[i]} ${it?.name}：${r.purpose}。`); });
    g.refs.audio.forEach((r, i) => { const it = lib.audio.find((x) => x.id === r.id); lines.push(`${lab.audio[i]} ${it?.name}：${r.purpose}，${r.end == null && !r.start ? "使用整段" : `截取 ${trimText(r, it).replace(/s$/, "")} 秒`}。`); });
    if (!g.refs.image.length && !g.refs.video.length && !g.refs.audio.length) lines.push("无。");
    if (pc) lines.push("", "# 上一段正片的提示词（保持连续）", pc.prompt);
    if (g.prompt.trim()) lines.push("", "# 这一段现有的提示词", g.prompt);
    navigator.clipboard?.writeText(lines.join("\n"));
    DT.toast("已复制信息汇总，交给提示词技能后把结果粘贴回来");
  }

  function loraReason(s, g) {
    const prev = M.prevSeg(s, g);
    if (!prev) return "没有上一段";
    if (!prev.loras.first.length && !prev.loras.second.length) return "上段没有段落 LoRA";
    return JSON.stringify(prev.loras) === JSON.stringify(g.loras) ? "与上段相同" : "";
  }
  async function inheritLoras(id) {
    const s = S(), g = M.seg(s, id);
    if (!g || loraReason(s, g)) return;
    const prev = M.prevSeg(s, g), from = M.no(s, prev), to = M.no(s, g);
    const source = DT.u.deep(prev.loras), before = JSON.stringify(g.loras);
    if (g.loras.first.length || g.loras.second.length) {
      const ok = await DT.confirm({ title: `覆盖第 ${to} 段的 LoRA？`,
        body: `用第 ${from} 段的一采和二采配置替换本段两采，包括强度和启用状态。剧集 LoRA 保持不变。`,
        ok: "确认覆盖", risky: true, icon: "pi-sliders-v", tone: "warn" });
      if (!ok) return;
      if (S() !== s || M.seg(s, id) !== g || M.prevSeg(s, g) !== prev || M.no(s, g) !== to ||
          JSON.stringify(prev.loras) !== JSON.stringify(source) || JSON.stringify(g.loras) !== before)
        return DT.toast("段落或 LoRA 已变化，请重新沿用");
    }
    DT.history.push("沿用上段 LoRA");
    g.loras = source;
    DT.desk.refresh();
    DT.toast(`第 ${to} 段已沿用第 ${from} 段的 LoRA`, { undo: true });
  }

  let held;
  function bindCardNames() {
    const selector = "#cast .tile[data-ref], #cast [data-bench], .castdlg .cd-row[data-asset], .castdlg [data-cd-bench], .castdlg .cd-lib-item[data-own]";
    const cardOf = node => node.closest?.(selector);
    const names = ".tile-name, .bench-media + .bench-name, .cd-name, .cd-iname";
    let pending, session;
    function resolve(card) {
      if (!card?.isConnected || !S()) return;
      const kind = card.closest(".cg,.castdlg").dataset.kind, g = G();
      const a = card.dataset;
      const id = a.asset ?? a.own ?? (a.ref ? g.refs[kind][+a.ref.split(":")[1]]?.id :
        M.bench()[kind][+(a.bench ?? a.cdBench)]?.id);
      const it = DT.data.library[kind].find(x => x.id === id);
      if (it && !it.orphan && M.availableRef(kind,it)) return {kind,id,it,g};
    }
    function edit(card) {
      clearTimeout(pending);
      if (session?.busy) return;
      session?.close(false);
      const info = resolve(card);
      if (!info) return DT.toast("素材不可用，无法改名");
      const {kind,id,it,g} = info, project = DT.data.libraryProject;
      const box = h(`<form class="card-rename" aria-label="重命名素材">
        <b>重命名素材</b><input class="field" maxlength="60" autocomplete="off" aria-label="素材名称">
        <div class="rn-info" role="status">所有引用这份素材的位置同步更新，原文件名不变。</div>
        <div class="rn-buttons"><button type="button" class="btn sm" data-cancel>取消</button><button class="btn sm is-primary" type="submit">保存</button></div>
      </form>`);
      const input = box.querySelector("input"), msg = box.querySelector(".rn-info");
      input.value = it.name;
      document.body.append(box);
      let anchor = card.querySelector(".name-entry") || card;
      const host=card.closest(".castdlg")||document;
      const cardType=card.matches(".bench-tile")?".bench-tile":card.matches(".cd-row")?".cd-row":card.matches(".cd-lib-item")?".cd-lib-item":".tile";
      function position() {
        if(!anchor.isConnected){
          const match=[...host.querySelectorAll(selector)].find(el=>{
            if(!el.matches(cardType))return false;
            const next=resolve(el);
            return next?.id===id&&next.kind===kind&&next.g===g&&next.it===it;
          });
          if(!match)return current.close(false);
          card=match;
          anchor=card.querySelector(".name-entry")||card;
          anchor.classList.add("is-editing");
        }
        const off=!DT.anchorUI.anchorVisible(anchor);
        if(off&&!current.busy&&input.value===it.name)return current.close(false);
        box.classList.toggle("anchor-away",off);
        DT.anchorUI.attachBox(box,anchor);
        if(off)box.style.top=(anchor.getBoundingClientRect().top<innerHeight/2?8:Math.max(8,innerHeight-box.offsetHeight-8))+"px";
      }
      const ctl = new AbortController(), opt={capture:true,signal:ctl.signal};
      card.querySelector(".name-entry")?.classList.add("is-editing");
      const current = session = {busy:false,close(restore=true){
        card.querySelector(".name-entry")?.classList.remove("is-editing");
        ctl.abort(); box.remove(); if(session===current)session=null;
        if(restore && card.isConnected)(card.querySelector(".name-entry")||card).focus({preventScroll:true});
      }};
      document.addEventListener("pointerdown",e=>{
        if(!box.contains(e.target) && !current.busy)current.close(false);
      },opt);
      ctl.signal.addEventListener("abort",DT.anchorUI.trackLayer(box,()=>anchor,position),{once:true});
      position();
      box.addEventListener("keydown",e=>{
        e.stopPropagation();
        if(e.isComposing)return;
        if(e.key==="Escape" && !current.busy){e.preventDefault();current.close()}
        if(e.key==="Enter" && e.target===input){e.preventDefault();box.requestSubmit()}
        if(e.key==="Tab"){
          const fields=[...box.elements];
          e.preventDefault();fields[(fields.indexOf(e.target)+(e.shiftKey?-1:1)+fields.length)%fields.length].focus();
        }
      });
      box.querySelector("[data-cancel]").onclick=()=>current.close();
      box.onsubmit=async e=>{
        e.preventDefault();
        if(current.busy)return;
        const name=input.value.trim();
        if(!name){msg.textContent="名称不能为空";input.focus();return}
        if(name===it.name)return current.close();
        const now=resolve(card);
        if(now?.g!==g || now.it!==it || project!==DT.data.libraryProject){
          current.close(false);return DT.toast("素材或段落已变化，请重新选择");
        }
        current.busy=true;msg.textContent="正在保存…";
        for(const el of box.elements)el.disabled=true;
        try {
          if(DT.live) await DT.sync.editLibrary(project,kind,[id],{name});
          else it.name=name;
        } catch(err) {
          current.busy=false;
          for(const el of box.elements)el.disabled=false;
          msg.textContent=err.message||"保存失败，请重试";input.focus();return;
        }
        current.close(false);
        if(!S() || G()!==g || project!==DT.data.libraryProject)return;
        const inDialog=card.closest(".castdlg"), pane=inDialog||$("#cast").parentElement;
        const match=card.matches(".cd-row")?".cd-row":card.matches(".cd-lib-item")?".cd-lib-item":card.matches(".bench-tile")?".bench-tile":".tile";
        refreshCast(); castWorkbench?.redraw(); changed();
        const next=[...pane.querySelectorAll(selector)].find(x=>x.matches(match)&&resolve(x)?.id===id);
        (next?.querySelector(".name-entry")||next)?.focus({preventScroll:true});
        DT.toast("素材名称已更新");
      };
      input.focus({preventScroll:true});input.select();
    }
    // Resolve against the current segment, never against the filtered display order.
    function menuState(card) {
      if(!card?.isConnected||!S()||!G())return;
      const kind=card.closest(".cg,.castdlg").dataset.kind,g=G(),a=card.dataset;
      const stage=card.matches(".tile,.cd-row"),bench=card.matches(".bench-tile");
      const id=a.asset??a.own??a.bid??g.refs[kind][+a.ref?.split(":")[1]]?.id;
      if(!id)return;
      const index=g.refs[kind].findIndex(r=>r.id===id);
      const j=M.bench()[kind].findIndex(r=>r.id===id);
      if((stage&&index<0)||(bench&&j<0))return;
      const it=DT.data.library[kind].find(x=>x.id===id);
      return {kind,g,id,it,stage,bench,index,j,ref:stage?g.refs[kind][index]:M.bench()[kind][j]};
    }
    function detail(info,usage=false){
      const {it,kind,id,ref,stage}=info, s=S();
      const positions=M.segments(s).filter(seg=>seg.refs[kind].some(r=>r.id===id));
      const rows=usage?positions.map(seg=>["第 "+M.no(s,seg)+" 段",seg.title||"未命名"]):[
        ["类型",KIND[kind].name],["用途",stage?ref?.purpose:it?.purpose],
        ["来源",[it?.pool,it?.entry?.project||it?.source||(!it?.orphan&&DT.data.libraryProject),it?.entry?.filename].filter(Boolean).join(" · ")],
        ["规格",it?.spec],["时长",it?.dur&&durText(it.dur)],
        ["截取",kind==="audio"&&stage&&it&&trimText(ref,it)],
        ["音轨",kind==="video"&&it&&soundState(it)],["备注",it?.note]
      ].filter(([,v])=>v);
      const body=h(`<dl class="cast-facts">${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(String(v))}</dd>`).join("")||"<dd>当前剧集暂无段落使用</dd>"}</dl>`);
      if(!usage&&kind==="image"&&it?.src){
        const img=new Image(),value=h("<dd>读取中…</dd>");
        body.append(h("<dt>原图尺寸</dt>"),value);
        img.onload=()=>value.textContent=img.naturalWidth+" × "+img.naturalHeight;
        img.onerror=()=>value.textContent="无法读取";
        img.src=it.full||it.src;
      }
      DT.dialog.open({resize:usage?"usage":"facts",title:usage?"使用位置 · "+positions.length+" 段":"素材详情",sub:it?.name||"已失效",body,buttons:[{label:"完成",default:true}]});
    }
    async function copyAsset(it,image){
      try{
        if(!image)await navigator.clipboard.writeText(it.name);
        else{
          const png=(async()=>{
            const img=new Image();img.src=it.full||it.src;await img.decode();
            const bitmap=document.createElement("canvas");
            bitmap.width=img.naturalWidth;bitmap.height=img.naturalHeight;
            bitmap.getContext("2d").drawImage(img,0,0);
            return new Promise((ok,fail)=>bitmap.toBlob(blob=>blob?ok(blob):fail(),"image/png"));
          })();
          await navigator.clipboard.write([new ClipboardItem({"image/png":png})]);
        }
        DT.toast(image?"图片已复制":"素材名称已复制");
      }catch{DT.toast("复制失败，请检查浏览器剪贴板权限或素材来源")}
    }
    function previewCard(card,info){
      const {kind,it,ref}=info;
      if(!M.availableRef(kind,it))return;
      const control=card.querySelector('[data-bench-preview],[data-media-action="view"],[data-media-action="listen"]');
      if(control){control.click();return}
      silence();
      if(kind==="audio"&&ref)return auditionTrim(ref,it);
      if(kind==="image")return imageViewer([it],it,card);
      DT.reference.preview(kind,it);
    }
    function showCardMenu(card,point,anchor=card,rolesOnly=false){
      if(card.matches("[data-center-id]"))return card.dispatchEvent(new CustomEvent("center-menu",{bubbles:true,detail:point}));
      const info=menuState(card);if(!info)return;
      clearTimeout(pending);
      const {kind,g,id,it,stage,bench,index,j,ref}=info, refs=g.refs[kind];
      const available=M.availableRef(kind,it),list=[],labels=M.labels(g.refs)[kind];
      const safe=fn=>()=>{
        const now=menuState(card);
        if(now?.id!==id||now.g!==g||now.ref!==ref||now.index!==index||now.j!==j)return DT.toast("素材状态已变化，请重新打开菜单");
        return fn();
      };
      const cmd=(label,icon,fn,extra={})=>({label,icon:"pi-"+icon,run:safe(fn),...extra});
      const redraw=()=>{refreshCast();castWorkbench?.redraw();changed()};
      const finish=async job=>{await job;castWorkbench?.redraw()};
      if(available){
        const active=playing?.strip&&card.contains(playing.strip)&&!playing.audio.paused;
        list.push(cmd(kind==="image"?"查看原图":kind==="video"?"播放视频":active?"暂停试听":"试听音频",
          kind==="image"?"search-plus":active?"pause":"play",()=>previewCard(card,info),{kbd:"Space"}));
        if(stage&&kind==="audio")list.push(cmd("调整截取区间","sliders-h",()=>{
          castDialog(kind);
          requestAnimationFrame(()=>{
            const el=document.querySelector(`.castdlg[data-kind="audio"] .cd-row[data-i="${index}"] .t-in`);
            el?.scrollIntoView({block:"nearest"});el?.focus();
          });
        }));
        if(stage&&kind==="video"&&(it.hasAudio||ref.audio))list.push(cmd(ref.audio?"关闭视频原声":"开启视频原声","volume-up",()=>{
          touch("开关原音轨");ref.audio=!ref.audio;redraw();refreshFootButtons();
        }));
      }
      list.push(cmd("查看素材详情","info-circle",()=>detail(info)));
      if(bench&&index<0&&available){
        list.push("-",cmd("上场","plus",()=>finish(unbenchRef(g,kind,j)),{disabled:refs.length>=KIND[kind].max,reason:"本段已满，可选择替换"}));
        if(refs.length)list.push({label:"替换出场素材",icon:"pi-arrow-right-arrow-left",sub:refs.map((r,i)=>({
          label:labels[i]+" · "+(DT.data.library[kind].find(x=>x.id===r.id)?.name||"已失效"),
          run:safe(()=>replaceFromBench(g,kind,id,i,r.id))
        }))});
      }
      list.push("-");
      if(resolve(card))list.push(cmd("重命名素材","pencil",()=>edit(card),{kbd:"F2"}));
      if((stage||bench)&&available){
        const roles=PURPOSES[kind].map(label=>({
          label,checked:(localRole(kind,id,it)||"未设置")===label,run:safe(()=>{
            if((localRole(kind,id,it)||"未设置")===label)return;
            touch("修改用途");
            let target=g.refs[kind][index];
            if(!target){
              const parked=(g.bench||={image:[],audio:[],video:[]})[kind];
              target=parked.find(x=>x.id===id);
              if(!target){target=M.stageRef(g,kind,it);parked.push(target)}
            }
            target.purpose=label;redraw();
          })
        }));
        if(rolesOnly)return DT.menu.atElement(roles,anchor);
        list.push({label:"修改用途",icon:"pi-tag",sub:roles});
      }else if(rolesOnly)return;
      const pin=card.querySelector("[data-perm]");
      if(pin&&!pin.disabled)list.push(cmd(pin.getAttribute("aria-pressed")==="true"?"取消常驻":"设为常驻","star",()=>pin.click()));
      if(stage){
        const options=M.bench()[kind].flatMap(row=>{
          const other=DT.data.library[kind].find(x=>x.id===row.id);
          return !refs.some(r=>r.id===row.id)&&M.availableRef(kind,other)
            ? [{label:other.name,run:safe(()=>replaceFromBench(g,kind,row.id,index,id))}]:[];
        });
        list.push("-");
        if(options.length)list.push({label:"替换素材",icon:"pi-arrow-right-arrow-left",sub:options});
        if(refs.length>1)list.push({label:"调整出场顺序",icon:"pi-sort-amount-up-alt",sub:labels.map((label,i)=>({
          label:"第 "+(i+1)+" 位",checked:index===i,run:safe(()=>{if(i!==index)return finish(moveRef(g,kind,index,i))})
        }))});
        if(kind!=="audio"&&available&&!card.closest(".castdlg")){
          const caret=promptCaret?.seg===g.id&&promptCaret.series===S()?.id?promptCaret:null;
          list.push(cmd("插入素材引用","plus",()=>{
            const ta=$("#editor .ed-prompt textarea");
            if(!ta||!caret)return;
            ta.focus({preventScroll:true});ta.setSelectionRange(caret.a,caret.b);insertAtCursor(labels[index]);
          },{disabled:!caret,reason:"先在提示词中选择插入位置"}));
        }
      }
      list.push("-");
      if(it&&!it.orphan)list.push(cmd("在素材库中定位","folder-open",()=>DT.reference.manage(S(),kind,()=>castWorkbench?.redraw(),id)));
      list.push(cmd("查看使用位置","list",()=>detail(info,true)));
      if(it?.name)list.push(cmd("复制素材名称","copy",()=>copyAsset(it,false)));
      if(kind==="image"&&available&&navigator.clipboard?.write&&window.ClipboardItem)
        list.push(cmd("复制图片","image",()=>copyAsset(it,true)));
      if(stage)list.push("-",cmd("下场至候场","arrow-down",()=>finish(benchRef(g,kind,index))),
        cmd("从本段移除","times",()=>finish(removeRef(g,kind,index)),{danger:true}));
      if(bench)list.push("-",cmd("从剧集候场移除","times",async()=>{
        if(ref.pinned&&!await DT.confirm({title:"移除常驻素材？",body:"以后新建的普通段落将不再自动加入此素材。已有出场和项目关联保持不变。",ok:"移出候场",danger:true}))return;
        safe(()=>{dropBench(g,kind,j);castWorkbench?.redraw()})();
      },{danger:true}));
      if(point)DT.menu.show(list,point.x,point.y,anchor);
      else DT.menu.atElement(list,anchor);
    }
    document.addEventListener("keydown",e=>{
      const card=cardOf(e.target);
      if(!card||e.isComposing||DT.u.isText(e.target))return;
      if(e.key===" "&&e.target===card){
        e.preventDefault();e.stopImmediatePropagation();
        const info=menuState(card);
        if(info&&!e.repeat)previewCard(card,info);
        return;
      }
      if(e.key==="F2"){e.preventDefault();e.stopImmediatePropagation();edit(card);return}
      if(e.key==="ContextMenu"||(e.shiftKey&&e.key==="F10")){
        e.preventDefault();e.stopImmediatePropagation();showCardMenu(card,null,e.target);
      }
    },true);
    document.addEventListener("center-options",e=>{
      const card=e.target,info=menuState(card);
      if(!info)return;
      const {entries,safe}=e.detail;
      entries.push({label:"查看使用位置",icon:"pi-list",run:safe(()=>detail(info,true))},
        {label:"复制素材名称",icon:"pi-copy",run:safe(()=>copyAsset(info.it,false))});
      if(info.kind==="image"&&navigator.clipboard?.write&&window.ClipboardItem)
        entries.push({label:"复制图片",icon:"pi-image",run:safe(()=>copyAsset(info.it,true))});
    });
    document.addEventListener("contextmenu",e=>{
      const card=cardOf(e.target);
      if(!card||DT.u.isText(e.target))return;
      e.preventDefault();e.stopImmediatePropagation();
      if(hold)held=card;
      cancelHold();
      showCardMenu(card,e.clientX||e.clientY?{x:e.clientX,y:e.clientY}:null);
    },true);
    let hold;
    function cancelHold(){clearTimeout(hold?.timer);hold=null}
    window.addEventListener("blur",()=>{cancelHold();held=null});
    document.addEventListener("pointerdown",e=>{
      cancelHold();held=null;
      const card=cardOf(e.target);
      if(!card||!e.isPrimary||e.pointerType!=="touch"||e.target.closest("button,input,select,textarea,[role=slider]"))return;
      const x=e.clientX,y=e.clientY;
      hold={x,y,timer:setTimeout(()=>{
        cancelHold();if(!card.isConnected)return;
        held=card;showCardMenu(card,{x,y});
      },550)};
    },true);
    document.addEventListener("pointermove",e=>{
      if(hold&&Math.hypot(e.clientX-hold.x,e.clientY-hold.y)>4)cancelHold();
      if(held&&e.pointerType==="touch")e.stopImmediatePropagation();
    },true);
    for(const type of ["pointerup","pointercancel","dragstart","scroll"])document.addEventListener(type,cancelHold,true);
    document.addEventListener("click",e=>{
      const card=cardOf(e.target);
      if(!card)return;
      const menu=e.target.closest("[data-bench-menu]");
      if(menu){e.stopImmediatePropagation();showCardMenu(card,null,menu);return}

      const role=e.target.closest(".asset-info .m45-purpose");
      if(role){e.preventDefault();e.stopImmediatePropagation();showCardMenu(card,null,role,true);return}
      if(e.target.closest(".name-entry:enabled")){e.preventDefault();e.stopImmediatePropagation();edit(card);return}
      if(!e.target.closest(names)||!e.detail)return;
      e.stopImmediatePropagation();clearTimeout(pending);
      if(e.detail===1 && card.dataset.ref)pending=setTimeout(()=>{if(card.isConnected&&!session)castDetail(card)},330);
    },true);
    document.addEventListener("dblclick",e=>{
      const card=cardOf(e.target);
      if(!card||!e.target.closest(names))return;
      e.preventDefault();e.stopPropagation();edit(card);
    },true);
  }


  function bind() {
    bindReader();
    function jumpToCast(kind) {
      const trigger = document.querySelector(`#cast [data-cfold="${kind}"]`);
      if (!trigger) return;
      if (trigger.getAttribute("aria-expanded") === "false") trigger.click();
      trigger.focus({preventScroll:true});
      const panel = trigger.closest(".ed-cols.is-wide .ed-side") || trigger.closest(".ed-scroll");
      markShortcut(panel,kind);
      const offset = panel.querySelector(".cast-toolbar").offsetHeight + 12;
      const align=()=>{
        if(!trigger.isConnected)return;
        panel.scrollTop+=trigger.closest(".cg").getBoundingClientRect().top-panel.getBoundingClientRect().top-offset;
        if(panel.matches(".ed-side")){
          panel._castTarget={top:panel.scrollTop,view:{kind,offset:0}};
          rememberView(panel);
        }
      };
      const group=trigger.closest(".cg");
      panel.querySelectorAll(".is-located").forEach(el=>el.classList.remove("is-located"));
      group.classList.add("is-located");
      clearTimeout(group._locateTimer);
      group._locateTimer=setTimeout(()=>group.classList.remove("is-located"),1400);
      align();
      const area=trigger.closest(".cg").querySelector(".cg-fold-area");
      const transitions=area.getAnimations();
      if(transitions.length) {
        const before=panel.scrollTop;
        Promise.allSettled(transitions.map(a=>a.finished)).then(()=>{
          if(group.classList.contains("is-located")&&panel.scrollTop===before)align();
        });
      }
    }
    document.addEventListener("click",e=>{
      if(e.target.closest("#editor [data-inherit-cast]"))return inheritPreviousCast(e.target.closest("[data-inherit-cast]"));
      const btn=e.target.closest("#editor [data-jump-kind]");
      if(btn)jumpToCast(btn.dataset.jumpKind);
    });
    document.addEventListener("change",e=>{
      if(!e.target.matches?.("#editor [data-cast-jump]")||!e.target.value)return;
      jumpToCast(e.target.value);
      e.target.value="";
    });
    document.addEventListener("wheel",e=>{
      if(e.ctrlKey||e.defaultPrevented||!e.deltaY||
         !e.target.closest("#editor .ed-side :is(input[type=number],input[type=range],select)"))return;
      const pad=e.target.closest(".adv-pad");
      const panel=pad||e.target.closest(".ed-cols.is-wide .ed-side,.ed-scroll");
      if(!panel)return;
      e.preventDefault();
      panel.scrollTop+=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?panel.clientHeight:1);
    },{passive:false});
    const openAdvanced = () => document.querySelector('#editor .gen-head details.adv[data-open="true"]');
    document.addEventListener("keydown", e => {
      const panel = openAdvanced();
      if (!panel || e.key !== "Escape" || !panel.contains(e.target) || e.defaultPrevented) return;
      e.preventDefault(); e.stopPropagation();
      DT.fold.details(panel, false);
      panel.querySelector("summary").focus({preventScroll:true});
    }, true);
    document.addEventListener("pointerdown", e => {
      const panel = openAdvanced();
      if (panel && !panel.contains(e.target) && e.target.closest("#editor .ed-side"))
        DT.fold.details(panel, false);
    }, true);
    const d = $("#desk");
    bindMediaCards(document);
    bindCardNames();
    bindCastSplit(d);
    addEventListener("pagehide", () => {
      try {for(const [key,v] of views)sessionStorage.setItem(key,JSON.stringify(v))}catch{}
      if (castZoomSaveTimer !== undefined) saveCastZoom(); });
    d.addEventListener("click", (e) => {
      if (!e.target.closest("#editor")) return;
      const t = e.target, ed = t.closest("[data-ed]")?.dataset.ed, g = G(), s = S();
      const reset = t.closest("[data-cast-zoom-reset]"); if (reset) return setCastZoom(reset.closest("[data-cast-zoom]"), CAST_ZOOM.def);
      if (
          (t.closest("[data-chip=size]") && s.rules?.picture)) return DT.views.seriesSettings("defaults");
      if (t.closest("[data-chip=dur]")) return durPop(t.closest("[data-chip]"));
      if (t.closest("[data-chip=size]")) return sizePop(t.closest("[data-chip]"));
      if (t.closest("[data-ref-size]")) {
        if(s.rules?.ref_size){
          DT.views.seriesSettings("defaults");
          requestAnimationFrame(()=>document.querySelector(".ref-global")?.scrollIntoView({block:"start"}));
          return;
        }
        return refSizePop(t.closest("[data-ref-size]"));
      }
      const ins = t.closest("#cast [data-insert]"); if (ins) return castDetail(ins);
      const bk = () => t.closest(".cg")?.dataset.kind;
      const bu = t.closest("#cast [data-bench-up]"); if (bu && !bu.disabled) return unbenchRef(G(), bk(), +bu.dataset.benchUp);

      const insOther = t.closest("[data-insert]"); if (insOther) return insertAtCursor(insOther.dataset.insert);
      const ce = t.closest("[data-cast]"); if (ce) return castDialog(ce.dataset.cast);
      const mb=t.closest("[data-model-pick]");
      if(mb)return pickModel(mb,S(),g,()=>{render();$("#editor [data-model-pick]")?.focus({preventScroll:true})});
      const la = t.closest("[data-lora-add]"); if (la) return loraPicker(la, la.dataset.loraAdd);
      const sw = t.closest("[data-lr-swap]"); if (sw) { const [p, i] = sw.dataset.lrSwap.split(":"); return loraPicker(sw, p, +i); }
      const rm = t.closest("[data-lr-rm]"); if (rm) { const [p, i] = rm.dataset.lrRm.split(":"); touch("移除 LoRA"); g.loras[p].splice(+i, 1); render(); changed(); return DT.toast("已移除 LoRA", { undo: true }); }
      if (ed === "link") return linkMenu(t.closest("[data-ed]"));
      if (ed === "context") {
        const a = $("#editor details.adv");
        if (a.dataset.open !== "true") DT.fold.details(a, true);
        a.querySelector("[data-context]")?.focus({ preventScroll: true }); return;
      }
      const review = t.closest("[data-check],[data-release]");
      if (review) return DT.views.handleRecovery(review);
      if (ed === "draft") return generate("draft", g.id);
      if (ed === "full") return generate("full", g.id);
      if (ed === "retry") return DT.live ? DT.sync.retrySeg(g.id) : generate("full", g.id);
      if (ed === "stop-all") return DT.views.cancelBatch(S().id);
      if (ed === "cancel") { if (DT.live) return DT.sync.cancelSeg(g.id); delete g.job; DT.desk.refresh(); return DT.toast("已取消"); }
      if (ed === "board") return DT.desk.setView("board");
      if (ed === "dismiss") return t.closest(".notice").remove();
      if (ed === "llm") return copyForLlm();
      if (ed === "copy") {
        navigator.clipboard?.writeText(g.prompt);
        const b = t.closest("[data-ed]"); b.classList.add("is-done"); b.querySelector(".pi").className = "pi pi-check";
        clearTimeout(b._t); b._t = setTimeout(() => { b.classList.remove("is-done"); b.querySelector(".pi").className = "pi pi-copy"; }, 1400);
        return;
      }
      if (ed === "dialog") return toggleDialogue();
      if (ed === "review") return openReview(t.closest("[data-ed]"));
      if (ed === "reading") return toggleReading();
      if (ed === "outline") return navigationMenu(t.closest("[data-ed]"));
      if (ed === "tpl") return templateMenu(t.closest("[data-ed]"));
      if (ed === "jump") { const ta = $("#editor .ed-prompt textarea"), at = +t.closest("[data-at]").dataset.at; ta.focus(); ta.setSelectionRange(at, at); return; }
      if (ed === "font-" || ed === "font+" || ed === "font0") {
        const editorText=$("#editor .pt-box textarea"),place=capturePlace(editorText);
        fontSize = ed === "font0" ? 13 : clamp(fontSize + (ed === "font+" ? 1 : -1), 11, 28);
        try { localStorage.setItem(FONT_KEY, String(fontSize)); } catch { /* optional */ }
        $("#editor .pt-box").style.setProperty("--pt-font", `${fontSize}px`); $("#editor .font-val").textContent = fontSize;
        $("#editor [data-ed=font-]").disabled = fontSize <= 11; $('#editor [data-ed="font+"]').disabled = fontSize >= 28;
        return restorePlace(editorText,place);
      }
      if (ed === "global-lora") return DT.views.seriesSettings("lora");
      if (ed === "inherit-lora") return inheritLoras(g.id);
      if(ed==="global-steps"){
        DT.views.seriesSettings("defaults");
        requestAnimationFrame(()=>document.querySelector(".steps-global")?.scrollIntoView({block:"start"}));
        return;
      }
      if (ed === "steps-reset") { touch("恢复默认步数"); g.steps = null; render(); return changed(); }
      if (ed === "seed-reset") { touch("恢复随机种子"); delete g.seed; render(); return changed(); }
      if (ed === "more") { DT.desk.ui.sel.clear(); return DT.menu.atElement(DT.desk.segMenu(g.id), t.closest("[data-ed]")); }
    });
    d.addEventListener("input", (e) => {
      if (e.target.matches("[data-cast-zoom-slider]")) return setCastZoom(e.target.closest("[data-cast-zoom]"), e.target.valueAsNumber);
      const g = G();
      if (e.target.matches("#editor .ed-prompt textarea")) {
        if (!e.target._typing) { DT.history.push("编辑提示词"); e.target._typing = true; }
        clearTimeout(e.target._typingT); e.target._typingT = setTimeout(() => (e.target._typing = false), 1200);
        g.prompt = e.target.value; checkPrompt(); DT.desk.markSaved(); refreshFootButtons();
        $("#editor .ed-title input").placeholder = M.segmentTitle({ prompt: g.prompt });
        const rowTitle = $(`#side [data-seg="${g.id}"] .row-title`);
        if (rowTitle && !g.title.trim()) rowTitle.textContent = M.segmentTitle(g);
        if (!DT.u.composing(e)) suggest();
      }
      if (e.target.matches("#editor .ed-title input")) { g.title = e.target.value; DT.desk.renderSide(); DT.desk.markSaved(); }
    });
    d.addEventListener("focusin", (e) => { if (e.target.matches("#editor .ed-title input")) DT.history.push("重命名段落"); if (e.target.matches("#editor textarea")) e.target._focused = true; });
    d.addEventListener("change", (e) => {
      const g = G();
      if(e.target.matches("#editor [data-keep-video]")){
        touch("修改二采参考视频");
        if(e.target.value)g.keep_video_refs=e.target.value==="on";else delete g.keep_video_refs;
        refreshAdvancedIndicator(g);return changed();
      }
      if (e.target.matches("#editor [data-skip-draft-decode]")) {
        touch("修改一采草稿解码");
        if (e.target.value) g.skipDraftDecode = e.target.value === "skip"; else delete g.skipDraftDecode;
        refreshAdvancedIndicator(g);
        return changed();
      }
      if (e.target.matches("#editor [data-seed]")) {
        const input = e.target, text = input.value.trim(), value = text === "" ? undefined : Number(text);
        if (text && (!/^\d+$/.test(text) || !Number.isSafeInteger(value))) {
          input.value = g.seed ?? ""; DT.toast("请输入 0 到 9007199254740991 之间的整数"); return;
        }
        if (value !== g.seed) {
          touch("修改段落种子");
          if (value === undefined) delete g.seed; else g.seed = value;
          input.value = g.seed ?? "";
          const row = input.closest(".adv-context");
          row.querySelector("[data-seed-mode]").textContent = g.seed == null ? "每次随机" : "本段固定";
          row.querySelector('[data-ed="seed-reset"]').hidden = g.seed == null;
          refreshAdvancedIndicator(g);
          changed();
        }
        return;
      }
      if (e.target.matches("#editor [data-context]")) { touch("修改段落接续"); setContext(g.settings, e.target); refreshContext($("#editor"), S(), g); changed(); return; }
      const lo = e.target.dataset.lrOn;
      if (lo) { const [p, i] = lo.split(":"); touch("开关 LoRA"); g.loras[p][+i].off = !e.target.checked; render(); changed(); return; }
      if (e.target.matches("#editor [data-steps]")) { if(S().rules?.steps)return;
        if(!e.target.value||!e.target.validity.valid){DT.toast("步数请输入 1 到 200 的整数");render();return}
        touch("修改步数"); const wf = DT.data.workflows.find((x) => x.id === S().workflow); g.steps = g.steps || [...((wf && wf.steps) || [6, 4])]; g.steps[+e.target.dataset.steps] = e.target.valueAsNumber; g._advOpen = true; render(); changed(); }
      if (e.target.matches("#editor [data-ed=lang]")) { g.lang = e.target.value; DT.desk.markSaved(); dialogueState(); }
    });
    d.addEventListener("dt-fold", (e) => {
      if (e.target.matches?.("#editor details.adv")) G()._advOpen = e.detail.open;
      else if (e.target.matches?.("#editor details.lo")) DT.data.prefs.loraOpen = e.detail.open;
    });
    d.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || DT.u.composing(e)) return;
      if (e.target.matches("#editor .ed-title input") && e.key === "Enter") { e.preventDefault(); $("#editor .ed-prompt textarea").focus(); }
      if (e.target.matches("#editor .ed-prompt textarea")) promptKey(e);
    });
    const promptField = "#editor .ed-prompt textarea";
    d.addEventListener("compositionstart", e => {
      if (e.target.matches(promptField)) closeMenu();
    });
    d.addEventListener("compositionend", e => {
      if (e.target.matches(promptField) && document.activeElement === e.target) suggest();
    });
    // Selection changes drive the dialogue button label and the @ / # menu.
    for (const ev of ["keyup", "mouseup", "select"]) d.addEventListener(ev, (e) => { if (e.target.matches?.(promptField) && !DT.u.composing(e)) { dialogueState(); if (ev !== "keyup" || !["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(e.key)) suggest(); } });
    d.addEventListener("scroll", (e) => { if (e.target.matches?.("#editor .ed-prompt textarea")) { syncBack(); if (pmenu) drawMenu(); } }, true);
    d.addEventListener("focusout", (e) => { if (e.target.matches?.("#editor .ed-prompt textarea")) setTimeout(closeMenu, 120); });
    bindCastDrag(d);
    // Alt+↓ benches a numbered tile, Alt+↑ puts a bench tile back on stage (keyboard twin of drag / arrow buttons).
    d.addEventListener("keydown", (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || e.defaultPrevented) return;
      const kind = e.target.closest?.("#cast .cg")?.dataset.kind; if (!kind) return;
      const g = G(); if (!g) return;
      if(e.target.closest("button,select,input,[data-media-action]"))return;
      const tile = e.target.closest(".tile[data-ref]"), bt = e.target.closest(".bench-tile[data-bench]");
      if (e.key === "ArrowDown" && tile?.dataset.ref.startsWith(`${kind}:`)) {
        e.preventDefault(); e.stopPropagation();
        const i = +tile.dataset.ref.split(":")[1];
        const assetId = g.refs[kind][i]?.id;
        benchRef(g, kind, i).then((ok) => {
          if (!ok || !S() || G() !== g) return;
          const row = $(`#cast .cg[data-kind="${kind}"]`);
          (row?.querySelector(`.bench-tile[data-bench="${M.bench()[kind].findIndex((r) => r.id === assetId)}"]:not([hidden])`)
            || row?.querySelector("[data-bench-more]:not([hidden])")
            || row?.querySelector("[data-bench-fold]"))?.focus();
        });
      } else if (e.key === "ArrowUp" && bt) {
        e.preventDefault(); e.stopPropagation();
        unbenchRef(g, kind, +bt.dataset.bench).then((ok) => { if (ok && S() && G() === g) $(`#cast .tile[data-ref="${kind}:${g.refs[kind].length - 1}"]`)?.focus(); });
      }
    }, true);
    // Drop files from Explorer, or a captured frame, onto the cast rows.
    d.addEventListener("dragover", (e) => {
      const row = e.target.closest?.("#editor .cg"); if (!row) return;
      const types = [...e.dataTransfer.types];
      if (DT.u.externalFiles(e)) return hintCastFiles(e, row, row.dataset.kind, true);
      if (!types.includes("text/x-dt-grab")) return;
      e.preventDefault(); $$("#editor .cg.is-drop").forEach((x) => x !== row && x.classList.remove("is-drop")); row.classList.add("is-drop");
    });
    d.addEventListener("dragleave", (e) => { const row = e.target.closest?.("#editor .cg"); if (row && !row.contains(e.relatedTarget)) row.classList.remove("is-drop"); });
    d.addEventListener("drop", (e) => {
      const row = e.target.closest?.("#editor .cg"); if (!row) return;
      e.preventDefault(); row.classList.remove("is-drop");
      const kind = row.dataset.kind, grab = e.dataTransfer.getData("text/x-dt-grab");
      if (grab) {
        if (kind !== "image") { DT.toast("截帧只能加入图片"); return; }
        const gr = DT.player.grabById(grab);
        if (gr) void DT.player.saveGrab(gr, true);
        return;
      }
      if (!DT.u.externalFiles(e)) return;
      const files = [...e.dataTransfer.files], ok = files.filter((f) => f.type.startsWith(kind === "image" ? "image/" : kind === "audio" ? "audio/" : "video/"));
      if (!ok.length) { DT.toast(`请拖入${KIND[kind].name}文件`); return; }
      uploadInto(kind, ok, true);
    });
  }

  // Upload files into the series' library; with `use`, also add them to this segment (in order, up to the limit).
  // Drag cast cards to reorder within their group (director-cast-workspace.md): pointer-based so the
  // grid never reflows mid-drag; only an insertion line moves. Past the threshold the release click is
  // swallowed so no details pop up. Commits through moveRef as one undo step.
  function bindCastDrag(d) {
    // A failed thumbnail is distinct from a deleted asset. Do not discard its reference.
    for (const type of ["error", "load"]) d.addEventListener(type, e => {
      const img = e.target;
      if(img.matches?.("#cast .is-image .tile-media img")){
        const src = img.getAttribute("src");
        if (type === "load" && img.naturalHeight) {
          if (!imageRatios.has(src) && imageRatios.size >= 256) imageRatios.delete(imageRatios.keys().next().value);
          imageRatios.set(src, img.naturalWidth / img.naturalHeight);
        } else imageRatios.delete(src);
        // Resolve the initial layout as soon as dimensions arrive, without rebuilding the editor.
        const group = img.closest(".cg-items");
        if (group) {
          const tiles = Array.from(group.querySelectorAll(".tile.is-image"));
          const wide = tiles.length > 0 && tiles.every(tile => {
            const image = tile.querySelector(".tile-media img");
            return image && (image.complete
              ? image.naturalHeight > 0 && image.naturalWidth / image.naturalHeight >= 1.45
              : imageRatios.get(image.getAttribute("src")) >= 1.45);
          });
          group.classList.toggle("m45-landscape", wide);
        }
      }
      if (!img.matches?.("#cast .tile-media img, #cast .bench-media img")) return;
      img.classList.toggle("m4-unavailable", type === "error");
      const frame=img.parentElement;
      frame.querySelector(".m45-retry")?.remove();
      if(type==="error")frame.insertAdjacentHTML("beforeend",mediaAction("retry","重新加载缩略图","refresh"));
    }, true);
    // 候场 fold and "+n / 收起" work in both the editor strip and the workbench shelf; state is per kind, local prefs.
    document.addEventListener("click", (e) => {
      if (!e.target.closest("#cast,.castdlg")) return;
      const pin=e.target.closest("[data-perm]");
      if(pin){
        e.preventDefault(); e.stopPropagation();
        const {kind,perm:id}=pin.dataset;
        const row=M.bench()[kind].find(x=>x.id===id);
        const r=row||G().refs[kind].find(x=>x.id===id);
        if(!r||pin.disabled)return;
        const scope=pin.closest(".bench-tile")?".bench-tile":pin.closest(".cd-row")?".cd-row":".tile";
        touch(row?.pinned?"取消常驻素材":"设为常驻素材");
        if(row)row.pinned=!row.pinned;
        else M.bench()[kind].push({...r,pinned:true});
        DT.toast(row&&!row.pinned?"已取消常驻，保留现有出场":"已设为常驻，新建段自动加入",{undo:true});
        refreshShelf(pin,kind,`${scope} [data-kind="${kind}"][data-perm="${CSS.escape(id)}"]`);
        changed();return;
      }
      const jump=e.target.closest("[data-locate-slot]");
      if(jump){
        e.stopPropagation();
        const tile=jump.closest("[data-bid]"),kind=tile.closest("[data-bench-grid]").dataset.benchGrid;
        const i=G().refs[kind].findIndex(r=>r.id===tile.dataset.bid);
        const dialog=jump.closest(".castdlg");
        const target=dialog?dialog.querySelector(`.cd-row[data-i="${i}"]`):document.querySelector(`#cast .tile[data-ref="${kind}:${i}"]`);
        if(!target)return DT.toast("本段出场已变化");
        target.scrollIntoView({block:"center",inline:"nearest"});
        target.focus({preventScroll:true});
        target.animate([{outline:"3px solid var(--accent)"},{outline:"3px solid transparent"}],900);
        return;
      }
      const ctl=e.target.closest("[data-stars],[data-used],[data-bench-mode]");
      if(ctl){
        e.stopPropagation();
        const kind=ctl.closest("[data-shelf]").dataset.shelf,f=benchFilter(kind);
        if(ctl.hasAttribute("data-stars"))f.pinned=!f.pinned;
        else {f.mode=ctl.dataset.benchMode||"used";delete f.expanded;}
        refreshShelf(ctl,kind,`[data-shelf="${kind}"] ${ctl.hasAttribute("data-stars")?"[data-stars]":"[data-bench-mode][aria-pressed=true]"}`);
        return;
      }

      const ord = e.target.closest?.("[data-bench-order]");
      if (ord) {
        e.stopPropagation();
        DT.data.prefs.benchOrder = DT.data.prefs.benchOrder === "recent" ? "added" : "recent";
        const k=ord.closest("[data-shelf]").dataset.shelf;
        refreshShelf(ord,k,`[data-shelf="${k}"] [data-bench-order]`);
        return;
      }
      const fold = e.target.closest?.("[data-bench-fold]"), more = e.target.closest?.("[data-bench-more]");
      if (!fold && !more) return;
      e.stopPropagation();
      const k=(fold||more).dataset[fold?"benchFold":"benchMore"];
      if(more){
        benchFilter(k).expanded=more.getAttribute("aria-expanded")!=="true";
        for(const grid of document.querySelectorAll(`[data-bench-grid="${k}"]`)){
          setBenchRows(grid,benchFilter(k).expanded,grid===more.closest(".bench-grid"));
        }
        return;
      }
      const p=DT.data.prefs,set=new Set(p.benchShut||[]);
      set.has(k)?set.delete(k):set.add(k);p.benchShut=[...set];
      const open=!set.has(k);
      for(const shelf of document.querySelectorAll(`[data-shelf="${k}"]`)){
        const button=shelf.querySelector("[data-bench-fold]"),body=shelf.querySelector(".bench-body");
        button.setAttribute("aria-expanded",String(open));
        button.setAttribute("aria-label",button.getAttribute("aria-label").replace(/^(展开|收起)/,open?"收起":"展开"));
        const order=shelf.querySelector("[data-bench-order]");
        if(order)order.hidden=!open;
        DT.fold.run(body,open,{trigger:button,prep:()=>{
          if(open){body.hidden=false;fitBench(body)}
        }});
      }
    }, true);
    const THRESHOLD = 5;
    let drag = null;
    const slot = (items, x, y) => {
      // Nearest card by row first, then left/right half → insertion index in [0, n].
      let best = null;
      items.forEach((el, i) => {
        const r = el.getBoundingClientRect();
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const score = dy * 4 + dx;
        if (!best || score < best.score) best = { i, r, score, after: x > r.left + r.width / 2 };
      });
      return best && { index: best.i + (best.after ? 1 : 0), r: best.r, after: best.after };
    };
    d.addEventListener("pointerdown", (e) => {
      if (drag?.on || e.button !== 0 || e.target.closest?.("button, input, select, .bench-name, .tile-name, [data-media-action]")) return;
      // Stage card (reorder, or drop on 候场 to bench) or bench card (drop on the stage to bring it on).
      const tile = e.target.closest?.("#cast .tile[data-ref]"), bt = e.target.closest?.("#cast .bench-tile");
      if (tile) {
        const [kind, i] = tile.dataset.ref.split(":");
        drag = { tile, kind, from: +i, x: e.clientX, y: e.clientY, id: e.pointerId, on: false, to: +i, src: "stage" };
      } else if (bt) {
        const kind = bt.closest(".cg").dataset.kind, j = bt.dataset.bench;
        drag = { tile: bt, kind, from: +j, x: e.clientX, y: e.clientY, id: e.pointerId, on: false, to: null, src: "bench" };
      }
    });
    const scrollCast = () => {
      if (!drag?.on || !drag.tile.isConnected) return;
      const {x,y} = drag.pointer;
      const panel = drag.cg.closest(".ed-cols.is-wide .ed-side") || drag.cg.closest(".ed-scroll");
      if (!panel) return;
      const r = panel.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) return;
      const top = panel.querySelector(".cast-toolbar")?.getBoundingClientRect().bottom || r.top;
      const dy = y < Math.max(r.top, top) + 32 ? -8 : y > r.bottom - 32 ? 8 : 0;
      if (!dy) return;
      const prior = panel.scrollTop;
      panel.scrollTop += dy;
      if (prior !== panel.scrollTop) moveCast({pointerId:drag.id, clientX:x, clientY:y, preventDefault(){}});
    };
    const moveCast = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.tile.isConnected) return end();
      if (!drag.on) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < THRESHOLD) return;
        drag.on = true;
        drag.owner = G();
        drag.source = (drag.src === "stage" ? drag.owner.refs : M.bench())[drag.kind][drag.from]?.id;
        drag.hint = document.createElement("div");
        drag.hint.className = "m4-hint";
        document.body.append(drag.hint);
        drag.tile.setPointerCapture?.(e.pointerId);
        drag.cg = drag.tile.closest(".cg");
        drag.group = drag.cg.querySelector(".cg-items");
        drag.items = [...drag.group.querySelectorAll(".tile[data-ref]")];
        drag.line = document.createElement("i"); drag.line.className = "cast-drop-line"; drag.line.setAttribute("aria-hidden", "true");
        drag.group.append(drag.line);
        // A drop zone for 候场 appears under the group while a stage card is dragged, even if the bench is empty.
        if (drag.src === "stage") {
          drag.zone = drag.cg.querySelector(".cg-bench") || drag.cg.querySelector(".cg-fold-clip").appendChild(Object.assign(document.createElement("div"), { className: "cg-bench is-temp", innerHTML: '<span class="cg-bench-h t3">拖到这里下场</span>' }));
          drag.zone.classList.add("is-target");
        }
        drag.tile.classList.add("is-dragging"); document.body.classList.add("is-cast-dragging");
        DT.pop.close("replace");
      }
      e.preventDefault();
      drag.pointer = {x:e.clientX, y:e.clientY};
      cancelAnimationFrame(drag.frame);
      drag.frame = requestAnimationFrame(scrollCast);
      drag.replace?.classList.remove("m4-target");
      drag.replace = null;
      drag.hint.style.left = Math.max(4, Math.min(innerWidth - 220, e.clientX + 14)) + "px";
      drag.hint.style.top = Math.max(4, Math.min(innerHeight - 45, e.clientY + 15)) + "px";
      const zr = drag.zone?.getBoundingClientRect();
      drag.overBench = !!zr && e.clientY >= zr.top - 4 && e.clientY <= zr.bottom + 4 && e.clientX >= zr.left && e.clientX <= zr.right;
      drag.zone?.classList.toggle("is-over", drag.overBench);
      const gr = drag.group.getBoundingClientRect();
      const hit = document.elementFromPoint(e.clientX,e.clientY);
      const inside = hit?.closest(".cg") === drag.cg;
      drag.overBench = inside && drag.overBench;
      const overStage = inside && e.clientX >= gr.left && e.clientX <= gr.right &&
        e.clientY >= gr.top - 4 && e.clientY <= gr.bottom + 4 && !hit.closest("[data-track]");
      drag.hint.textContent = drag.overBench ? "下场 · 保留在候场" : "松开取消";
      if (drag.overBench || !overStage) { drag.line.style.display = "none"; drag.to = null; return; }
      drag.line.style.display = "";
      const s = slot(drag.items, e.clientX, e.clientY);
      const refs = drag.owner.refs[drag.kind];
      if (drag.src === "bench") {
        const target = hit.closest(".tile[data-ref]");
        const r = target?.getBoundingClientRect();
        const error = !M.availableRef(drag.kind, DT.data.library[drag.kind].find(x => x.id === drag.source))
          ? "素材不可用" : refs.some(x => x.id === drag.source) ? "本段已用" : "";
        drag.line.style.display = "none";
        drag.to = null;
        if (error) { drag.hint.textContent = error; return; }
        if (r && Math.abs(e.clientX - r.left - r.width/2) < r.width * .30) {
          drag.replace = target;
          drag.index = drag.items.indexOf(target);
          drag.expected = refs[drag.index]?.id;
          if (!drag.expected) { drag.replace = null; return; }
          target.classList.add("m4-target");
          drag.hint.textContent = "替换 " + M.labels(drag.owner.refs)[drag.kind][drag.index];
          return;
        }
        if (refs.length >= KIND[drag.kind].max) { drag.hint.textContent = "已满 · 拖到卡片中央替换"; return; }
        drag.line.style.display = "";
      }
      drag.hint.textContent = drag.src === "bench" ? "插入出场" : "调整顺序";
      if (!s) { drag.to = 0; drag.line.style.display = "none"; return; }
      drag.to = s.index;
      const g = drag.group.getBoundingClientRect(), x = (s.after ? s.r.right + 4 : s.r.left - 4) - g.left;
      drag.line.style.cssText = `left:${Math.round(x - 1)}px;top:${Math.round(s.r.top - g.top)}px;height:${Math.round(s.r.height)}px`;
    };
    d.addEventListener("pointermove", moveCast);
    const end = (e) => {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      if (drag.on && e?.type === "pointerup" && drag.tile.isConnected) moveCast(e);
      const dd = drag; drag = null;
      if (!dd.on) return;
      swallowCastClick = true; setTimeout(() => { swallowCastClick = false; }, 0);
      cancelAnimationFrame(dd.frame); dd.hint.remove();
      dd.replace?.classList.remove("m4-target");
      dd.line.remove(); dd.tile.classList.remove("is-dragging"); document.body.classList.remove("is-cast-dragging");
      if (dd.zone) { dd.zone.classList.remove("is-target", "is-over"); if (dd.zone.classList.contains("is-temp")) dd.zone.remove(); }
      if (e?.type !== "pointerup" || !dd.tile.isConnected || !S() || G() !== dd.owner ||
          (dd.src === "stage" ? G().refs : M.bench())[dd.kind][dd.from]?.id !== dd.source) return;
      if (dd.replace) return replaceFromBench(dd.owner, dd.kind, dd.source, dd.index, dd.expected);
      if (dd.src === "stage" && dd.overBench) return benchRef(G(), dd.kind, dd.from);
      if (dd.src === "bench") { if (dd.to != null) unbenchRef(G(), dd.kind, dd.from, dd.to); return; }
      if (dd.to == null) return;
      // Insertion index → final position after removing the dragged card.
      const to = dd.to > dd.from ? dd.to - 1 : dd.to;
      if (to === dd.from) return;
      moveRef(G(), dd.kind, dd.from, to).then((ok) => { if (ok) $(`#cast .tile[data-ref="${dd.kind}:${to}"]`)?.focus({ preventScroll: true }); });
    };
    window.addEventListener("blur", () => end());
    d.addEventListener("lostpointercapture", e => { if (drag?.on && drag.tile === e.target) end(e); });
    d.addEventListener("pointerup", end); d.addEventListener("pointercancel", end);
    d.addEventListener("keydown", (e) => { if (drag?.on && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end({ type: "cancel", pointerId: drag.id }); } }, true);
    d.addEventListener("click", (e) => { if (swallowCastClick && e.target.closest?.("#cast")) { e.stopPropagation(); e.preventDefault(); } }, true);
  }
  function hintCastFiles(e, zone, kind, use, reason = "") {
    const {name, max} = KIND[kind];
    const room = max - G().refs[kind].length;
    if (!reason && use && room <= 0) reason = "本段" + name + "已满（" + max + "）";
    const text = use ? "松开添加" + name + "到本段 · 还可用 " + room + " 项" : "松开上传" + name + "到本剧素材库";
    DT.u.fileHint(e, zone, text, kind, reason);
  }

  async function uploadInto(kind, files, use) {
    const g = G(), room = KIND[kind].max - g.refs[kind].length;
    if (use && room <= 0) { DT.toast(`这一段的${KIND[kind].name}已满 ${KIND[kind].max} 个`); return; }
    let items;
    const before=new Set(DT.data.library[kind]);
    if (DT.live) {
      DT.toast(`正在上传 ${files.length} 个${KIND[kind].name}…`, { ms: 30000 });
      items = await DT.sync.addFiles(kind, files);
      if (kind === "audio") await Promise.all(items.map((it) => DT.sync.audioDuration(it)));
    } else {
      items=[];
      for(const f of files){
        const demoDigest=kind!=="video"&&crypto.subtle&&f.size<=16777216?
          Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await f.arrayBuffer()))).join("."):null;
        const found=demoDigest&&DT.data.library[kind].find(x=>!x.orphan&&x.demoDigest===demoDigest);
        if(found){if(!items.includes(found))items.push(found);continue}
        const id = DT.u.uid(kind[0]), url = URL.createObjectURL(f), name = f.name.replace(/\.\w+$/, "");
        const it = kind === "image" ? { id, name, src: url, purpose: "未设置", note: "" }
          : kind === "video" ? { id, name, src: url, poster: "", dur: 4, pool: "投放池", hasAudio: true, purpose: "未设置", note: "" }
          : { id, name, src: url, dur: 6, purpose: "未设置", note: "" };
        it.demoDigest=demoDigest;
        DT.data.library[kind].push(it);
        items.push(it);
      }
    }
    if (!items.length) return;
    const added = use && G() === g ? includeRefs(g, items.map((it) => [kind, it])) : 0;
    if (!added) render();
    const reused=kind==="video"?0:items.filter(it=>before.has(it)).length;
    DT.toast(reused>0?`新增 ${items.length-reused} 项 · 复用 ${reused} 项${added?" · 加入本段 "+added+" 项":""}`:added ? `已上传并加入 ${added} 个${KIND[kind].name}` : `已上传 ${items.length} 个${KIND[kind].name}到素材库`);
    return items;
  }

  function linkMenu(anchor) {
    const s = S(), g = G(), prev = M.prevSeg(s, g);
    DT.menu.atElement([
      ...(g.after && g.after !== prev.id ? [{ label: `接续第 ${M.no(s, M.seg(s, g.after))} 段（当前）`, icon: "pi-link", checked: true, run: () => {} }] : []),
      { label: `接续第 ${M.no(s, prev)} 段`, icon: "pi-link", checked: g.after === prev.id, kbd: "Alt+L", run: () => DT.desk.setLink(g.id, true) },
      { label: "全新段落（从头生成）", icon: "pi-circle", checked: !g.after, run: () => DT.desk.setLink(g.id, false) },
    ], anchor);
  }

  // The column handle follows the pointer continuously; double-click restores the default.
  function bindCastSplit(d) {
    d.addEventListener("pointerdown", (e) => {
      const sp = e.target.closest?.("#edCols [data-colsplit]"); if (!sp) return;
      e.preventDefault();
      // Read layout once; during the drag only write the track size and refit the cast grid.
      const box = $("#edCols"), x0 = e.clientX, w0 = box.querySelector(".ed-side").getBoundingClientRect().width;
      const max = Math.max(COLS.min, sideMax(box.clientWidth));
      let next = w0, frame = 0;
      sp.setPointerCapture(e.pointerId); document.body.classList.add("is-resizing"); sp.classList.add("is-drag");
      const side=box.querySelector(".ed-side"), prior=viewAt(side);
      const paint = () => {
        frame=0;
        box.style.setProperty("--ed-side",`${next}px`);
        layoutCastCards($("#cast"));
        restoreView(side,prior);
      };
      // In-memory only; sync.js writes prefs to localStorage on the document-level pointerup.
      const mv = (ev) => { next = DT.data.prefs.edSide = Math.round(clamp(w0 + ev.clientX - x0, COLS.min, max)); if (!frame) frame = requestAnimationFrame(paint); };
      const up = () => {
        sp.removeEventListener("pointermove", mv); sp.removeEventListener("pointerup", up); sp.removeEventListener("pointercancel", up);
        if (frame) { cancelAnimationFrame(frame); paint(); }
        document.body.classList.remove("is-resizing"); sp.classList.remove("is-drag");
      };
      sp.addEventListener("pointermove", mv); sp.addEventListener("pointerup", up); sp.addEventListener("pointercancel", up);
    });
    d.addEventListener("dblclick", (e) => { if (e.target.closest?.("#edCols [data-colsplit]")) { DT.data.prefs.edSide = null; layoutCast(); } });
    d.addEventListener("click", (e) => {
      const f = e.target.closest?.("#editor [data-cfold]"); if (!f) return;
      const k = f.dataset.cfold, p = DT.data.prefs, list = new Set(p.castShut || []);
      list.has(k) ? list.delete(k) : list.add(k); p.castShut = [...list];
      const cg = f.closest(".cg"), shut = list.has(k);
      const area = cg.querySelector(".cg-fold-area");
      if (shut && area.contains(document.activeElement)) f.focus({ preventScroll: true });
      area.inert = shut;
      cg.classList.toggle("is-shut", shut); f.setAttribute("aria-expanded", String(!shut)); f.dataset.tip = shut ? "展开" : "收起";
      f.setAttribute("aria-label", f.dataset.tip + KIND[k].name);
    });
  }
  function addImage(id, purpose) {
    const g = G();
    if (g.refs.image.some((r) => r.id === id)) return;
    if (g.refs.image.length >= 9) { DT.toast("图片已满 9 个"); return; }
    touch("加入截帧");
    addToBench("image", id);
    g.refs.image.push({ id, purpose: purpose || "首帧" });
    render(); changed();
  }
  const canAddImage = () => DT.desk.ui.view === "edit" && !!G() && G().refs.image.length < 9;
  const addImageReason = () => (!G() ? "先打开一个剧集" : G().refs.image.length >= 9 ? "这一段的图片已满 9 个" : "回到编排后可以加入出场");

  // A shorter window folds advanced settings once. Manual expansion stays available.
  matchMedia("(max-height: 820px)").addEventListener("change", ({matches}) => {
    const panel = document.querySelector("#editor details.adv[data-open='true']");
    if (matches && panel && !panel.closest("[hidden]") && !panel.contains(document.activeElement)) {
      panel.querySelector("summary").click();
    }
  });

  function weightFields(l,pass,i,global=false) {
    const value=Number(l.strength), key=pass+":"+i;
    const tip="拖动调节 -2～2，点击数值可输入 -10～10";
    return `<input type="range" min="-2" max="2" step="0.05" value="${value}" ${global?"data-gl":"data-lr-s"}="${key}" aria-label="LoRA 强度滑块" data-tip="${tip}">
      <input class="field lr-num" type="text" inputmode="decimal" autocomplete="off" data-weight="${key}" ${global?"data-global-weight":"data-lr-n"}="${key}" value="${value.toFixed(2)}" ${Math.abs(value)>2?"data-extended":""} aria-label="LoRA 强度，-10 至 10" data-tip="${tip}">`;
  }
  const isWeight = t => t.matches?.("input[data-weight]");
  function paintWeight(field) {
    const text=field.value.trim(), value=Number(text);
    if(!text || !Number.isFinite(value) || Math.abs(value)>10) return;
    const slider=field.previousElementSibling;
    slider.value=value;
    DT.paintRange(slider);
    field.toggleAttribute("data-extended",Math.abs(value)>2);
  }
  function showWeight(field,value) {
    field.value=value.toFixed(2);
    paintWeight(field);
  }
  document.addEventListener("click",e=>{
    if(isWeight(e.target) && e.target.selectionStart===e.target.selectionEnd) e.target.select();
  });
  document.addEventListener("focusin",e=>{
    if(isWeight(e.target)) { e.target.dataset.original=e.target.value; e.target.select(); }
  });
  document.addEventListener("keydown",e=>{
    const t=e.target;
    if(!isWeight(t)||e.isComposing||e.ctrlKey||e.altKey||e.metaKey)return;
    if(e.key==="Escape"||e.key==="Enter"){
      e.preventDefault(); e.stopPropagation();
      if(e.key==="Escape") t.value=t.dataset.original;
      t.blur();
    } else if(["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.key)){
      e.preventDefault(); e.stopPropagation();
      const n=Number(t.value);
      if(Number.isFinite(n)) t.value=(Math.max(-1000,Math.min(1000,Math.round(n*100)+(["ArrowUp","ArrowRight"].includes(e.key)?1:-1)))/100).toFixed(2);
      paintWeight(t);
    }
  },true);
  const isSlider=t=>t.matches?.("input[data-lr-s],input[data-gl]");
  document.addEventListener("input",e=>{
    const t=e.target;
    if(isWeight(t)) paintWeight(t);
    if(isSlider(t)) showWeight(t.nextElementSibling,Number(t.value));
  });
  function commitWeight(e) {
    const t=e.target;
    if(isWeight(t)&&t.value===t.dataset.original)return paintWeight(t);
    const field=isWeight(t)?t:t.nextElementSibling;
    const global=field.hasAttribute("data-global-weight");
    const [pass,index]=field.dataset.weight.split(":");
    const row=(global?S().globalLoras:G().loras)[pass][index];
    if(!row)return;
    const text=field.value.trim(), n=Number(text);
    if(!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)||Math.abs(n)>10){
      showWeight(field,Number(row.strength));
      DT.toast("请输入 -10 到 10 之间的 LoRA 强度，已恢复原值");
      return;
    }
    const value=Number(n.toFixed(2));
    showWeight(field,value);
    if(value===row.strength)return;
    touch(global?"修改全局 LoRA 强度":"修改 LoRA 强度");
    row.strength=value;
    if(global) DT.desk.refresh(); else changed();
  }
  document.addEventListener("focusout",e=>{if(isWeight(e.target))commitWeight(e)},true);
  document.addEventListener("change",e=>{if(isSlider(e.target))commitWeight(e)},true);

  DT.editor = { weightFields, pickLora, modelField,modelLabel,pickModel,picturePanel, render, refreshState, layoutCast, bind, generate, inheritLoras, loraReason, addImage, canAddImage, addImageReason, castDialog, includeRefs, contextHtml, setContext, refreshContext, KIND, PURPOSES };
})();
