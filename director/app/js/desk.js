// Main workspace: toolbar, segment sidebar, inspector. The editor lives in editor.js.
(() => {
  const DT = window.DT, { $, $$, esc, h, ago, mmss } = DT.u, M = DT.model;
  const STATUS = { empty: "未写", ready: "待生成", queued: "排队中", running: "生成中", draft: "草稿", final: "精修", failed: "失败", blocked: "被阻塞", rederive: "待重新衍生" };
  const ui = { view: "edit", sel: new Set(), anchor: null, filter: "", inspect: null };
  const S = () => M.series();
  const cur = () => M.seg(S(), S().ui.seg);
  const thumbOf = (c) => DT.u.img(c);

  // ---------- layout ----------
  function render() {
    const s = S(), d = $("#desk"), p = DT.data.prefs;
    d.innerHTML = `
      <header class="tb">
        <div class="tb-l">
          <button class="btn is-ghost tb-back" data-act="shelf" data-tip="返回书架 · 阿喵喵导演台"><i class="pi pi-angle-left"></i><span class="tb-brand">阿喵喵导演台 · </span>书架</button>
          <button class="tb-title" data-act="settings" data-tip="剧集设置" data-kbd="Alt+,">${s.creationMode==="motion"?"动作迁移 · ":""}${esc(s.title)}</button>
          <span class="tb-saved" id="saved" data-tip="已保存"><i class="pi pi-check"></i><span class="tb-label">已保存</span></span>
        </div>
        <div class="tb-c"><div class="seg" role="group" aria-label="视图">
          <button aria-pressed="${ui.view === "edit"}" data-v="edit" data-tip="编排" data-kbd="Alt+1"><i class="pi pi-sliders-h"></i>编排</button>
          <button aria-pressed="${ui.view !== "edit"}" data-v="board" data-tip="总览" data-kbd="Alt+2"><i class="pi pi-sitemap"></i>总览</button></div></div>
        <div class="tb-r">
          ${settingsButton(s)}
          <span class="tb-sep"></span>
          <button class="queue" data-act="queue" data-tip="任务队列"></button>
          <button class="icon-btn" data-act="pause" data-tip="${DT.data.paused ? "继续队列" : "暂停队列"}"><i class="pi ${DT.data.paused ? "pi-play" : "pi-pause"}"></i></button>
          <span class="tb-sep"></span>
          <div class="split-btn"><button class="btn" data-act="batch" data-tip="${p.batchKind === "full" ? "按顺序把段落全部直接出精修" : "按顺序把段落全部出草稿"}" data-kbd="Ctrl+Alt+Enter"><i class="pi ${p.batchKind === "full" ? "pi-bolt" : "pi-image"}"></i>${p.batchKind === "full" ? "全部出精修" : "全部出草稿"}</button><button class="btn split-arrow" data-act="batch-menu" data-tip="全部生成的方式和范围" aria-label="全部生成选项"><i class="pi pi-angle-down"></i></button></div>
          <button class="btn film-entry" data-act="preview" data-tip="预览成片 · 按正片顺序播放并拼接导出" aria-label="预览成片"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 10h18v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10 2 6l18-4 1 4zM7 5l3 3m4-5 3 3"/><path d="M10 13v5l5-2.5z" fill="currentColor"/></svg><span>预览成片</span></button>
          <button type="button" class="icon-btn" data-act="shortcuts" data-tip="快捷键一览" data-kbd="Ctrl+/" aria-label="快捷键一览" aria-haspopup="dialog"><i class="pi pi-question-circle" aria-hidden="true"></i></button>
        </div>
      </header>
      <div class="work${p.leftClosed ? " left-closed" : ""}${p.rightClosed ? " right-closed" : ""}" style="--left:${p.left}px;--right:${p.right}px">
        <aside class="side" id="side" aria-label="段落"></aside>
        <div class="split" data-split="left" data-tip="拖动调整宽度，双击恢复"></div>
        <main class="editor" id="editor" tabindex="-1"></main>
        <div class="split" data-split="right" data-tip="拖动调整宽度，双击恢复"></div>
        <aside class="insp" id="insp" aria-label="检查器"></aside>
      </div>
      <div class="fullview" id="fullview" hidden></div>`;
    DT.mountRemote?.(d);
    renderQueue();
    renderSide();
    DT.editor.render();
    renderInspector();
    if (ui.view !== "edit") DT.views.open(ui.view);
    document.title = `${s.title} — 阿喵喵导演台`;
    bind.fit?.();
    moveViewThumb(false);
  }

  // Series settings (§5.10): one gear; a dot when the series overrides Turbo LoRA or has global LoRAs.
  function settingsButton(s) {
    const g = new Set([...s.globalLoras.first, ...s.globalLoras.second].map((l) => l.lora)).size;
    const turbo = s.turbo && DT.views.turboChanged(s);
    const tip = ["剧集设置", turbo ? "Turbo LoRA 已改" : "", g ? `全局 LoRA ${g}` : ""].filter(Boolean).join(" · ");
    return `<button class="icon-btn tb-gear${g || turbo ? " has-dot" : ""}" data-act="settings" data-tip="${tip}" data-kbd="Alt+," aria-label="剧集设置"><i class="pi pi-cog"></i></button>`;
  }

  function renderQueue() {
    const j = DT.data.jobs.filter((x) => x.series === S().id);
    const run = j.filter((x) => x.state === "running").length, wait = j.filter(x => x.state === "waiting" && x.raw?.state !== "unconfirmed").length;
    const stop = document.querySelector('#editor [data-ed="stop-all"]');
    if (stop) stop.disabled = !j.some(DT.views.canStop);
    const unresolved = j.filter(x => x.raw?.state === "unconfirmed").length;
    const fail = j.filter((x) => x.state === "failed").length;
    const q = $("#desk .queue");
    if (!q) return;
    q.className = `queue${DT.data.paused ? " is-paused" : run ? " is-run" : ""}`;
    q.innerHTML = DT.data.paused ? `<i></i>已暂停 · 等待 ${wait}` : run || wait ? `<i></i>运行中 ${run} · 等待 ${wait}${fail ? ` · <b>失败 ${fail}</b>` : ""}` : fail ? `<i></i><b>失败 ${fail}</b>` : `<i></i>空闲`;
    if (unresolved) {
      if (!run && !wait && !fail && !DT.data.paused) q.innerHTML = "<i></i>";
      else q.append(" · ");
      q.append("待核对 "+unresolved);
    }
    q.dataset.tip="任务队列 · "+q.textContent;
    q.setAttribute("aria-label",q.dataset.tip);
    q.dataset.compact=unresolved?"待核对 "+unresolved:fail?"失败 "+fail:DT.data.paused?"已暂停":run?"运行 "+run:wait?"等待 "+wait:"空闲";
    const pb = $("#desk [data-act=pause]");
    if (pb) { pb.dataset.tip = DT.data.paused ? "继续队列" : "暂停队列"; pb.querySelector(".pi").className = `pi ${DT.data.paused ? "pi-play" : "pi-pause"}`; }
  }

  // ---------- live progress (§5.16) ----------
  // Paints into what is already on screen; called on every preview message, so it never re-renders panels.
  let liveDialog = null, liveClock = 0;
  function clearLive(panel) {
    if (!panel?.firstChild) return;
    const v = panel.querySelector("video");
    if (v) { v.pause(); v.removeAttribute("src"); v.load(); }
    panel.replaceChildren();
  }
  function paintLive() {
    if (!DT.live) return;
    const s = S(); if (!s) return;
    if (liveDialog && (liveDialog.series !== s.id || !DT.sync.liveInfo(liveDialog.seg))) liveDialog.close();
    for (const g of M.segments(s)) {
      if (g.job !== "running") continue;
      const info = DT.sync.liveInfo(g.id);
      if (liveDialog?.seg === g.id) drawLive(liveDialog.panel, info, s, g);
      const row = $(`#side [data-seg="${g.id}"]`);
      if (row) {
        const bar = row.querySelector(".row-prog i"); if (bar) bar.style.width = `${Math.round((info?.ratio || 0) * 100)}%`;
        const th = row.querySelector(".thumb");
        if (th && info?.pv.still) { let im = th.querySelector("img.is-live"); if (!im) { th.innerHTML = `<img class="is-live is-loaded" alt="" draggable="false">`; im = th.querySelector("img"); } if (im.src !== info.pv.still) im.src = info.pv.still; }
      }
      if (g.id !== S().ui.seg) continue;
      const note = $("#editor .ed-foot-note .dot"); if (note) note.textContent = info ? `生成中 · ${info.text}` : "生成中";
      const nb = $("#editor .notice.is-run"); if (nb && info) { nb.querySelector("p").textContent = info.text; nb.querySelector(".bar i").style.width = `${Math.round(info.ratio * 100)}%`; }
      const thumb=$("#insp [data-render-job]");
      if(thumb && info && thumb.dataset.renderJob===String(info.job.id)){
        const frame=thumb.querySelector("[data-render-frame]");
        if(info.pv.still && frame.getAttribute("src")!==info.pv.still){
          frame.src=info.pv.still;
          frame.hidden=false;
          frame.previousElementSibling.hidden=true;
        }
        thumb.querySelector(".render-progress").style.width=Math.round(info.ratio*100)+"%";
      }
      const panel = $("#livePanel");
      if (panel && panel.getClientRects().length && !liveDialog) drawLive(panel, info, s, g);
      else clearLive(panel);
    }
    const qp = DT.pop.el(); if (qp?._redraw) qp._redraw();
  }
  function expandLive(s, g, panel) {
    if (liveDialog || !DT.sync.liveInfo(g.id)) return;
    const large = DT.u.h('<div class="live live-large"></div>');
    clearLive(panel);
    const dlg = DT.dialog.open({ resize:"live",title: "实时渲染", sub: `第 ${M.no(s, g)} 段 · ${g.title || "未命名段落"}`,
      width: 920, body: large, returnFocus: () => $("#livePanel [data-live-expand]"),
      onClose: () => { clearLive(large); liveDialog = null; paintLive(); } });
    liveDialog = { panel: large, series: s.id, seg: g.id, close: dlg.close };
    dlg.el.querySelector(".dlg-x")?.focus();
    paintLive();
  }
  function paintLiveClocks() {
    const el = document.querySelector(".live-large [data-live-start], #livePanel [data-live-start]");
    if (!el || !el.getClientRects().length || !DT.sync.liveInfo(el.dataset.liveSeg)) {
      clearInterval(liveClock); liveClock = 0; return;
    }
    const time = (v) => DT.u.mmss(Math.max(0, (Date.now() - Number(v)) / 1000));
    el.textContent = el.dataset.liveStart > 0 ? `总用时 ${time(el.dataset.liveStart)}${el.dataset.liveStage > 0 ? ` · 本阶段 ${time(el.dataset.liveStage)}` : ""}` : "";
  }
  function showDiagnostics(debug) {
    if (!debug?.open) return;
    const { connected, connecting, generation, events } = DT.sync.diagnostics();
    debug.querySelector("[data-link-state]").textContent =
      (connecting ? "连接中" : connected ? "已连接" : "等待重连") + " · 第 " + generation + " 次连接";
    debug.querySelector("[data-reconnect]").disabled = connecting;
    const log = debug.querySelector("pre");
    const last = events.at(-1);
    const key = last && [last.at, last.event, events.length].join("/");
    if (!last || log.dataset.key === key) return;
    log.dataset.key = key;
    const follow = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
    log.textContent = events.map(r => new Date(r.at).toTimeString().slice(0,8) +
      "  #" + r.generation + "  " + r.event + (r.node ? " · " + r.node : "") +
      (r.total ? "  " + r.step + "/" + r.total : "")).join("\n");
    if (follow) log.scrollTop = log.scrollHeight;
  }
  function drawLive(panel, info, s, g) {
    const pv = info?.pv, z = M.size(M.settings(s, g));
    if (!panel.firstChild) {
      panel.innerHTML = `<div class="live-h"><b></b><span class="t2"></span>${panel.classList.contains("live-large") ? "" : '<button class="icon-btn sm" data-live-expand aria-label="放大渲染预览" data-tip="放大渲染预览"><i class="pi pi-window-maximize"></i></button>'}</div>
        <progress class="live-progress" max="1" aria-label="当前采样阶段进度"></progress>
        <div class="live-view"><span class="live-wait"><i class="pi pi-spinner pi-spin" aria-hidden="true"></i></span></div>
        <div class="live-f t2"><span data-live-rate></span><span data-live-eta></span><span data-live-start></span></div>
        <details class="t2" data-live-debug>
          <summary style="cursor:pointer">实时诊断</summary>
          <div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px">
            <span data-link-state></span><button type="button" class="btn sm" data-reconnect>重新连接预览</button>
          </div>
          <div>仅重连实时通道，不会重新生成。仅本页保留最近 80 条事件。</div>
          <pre tabindex="0" aria-label="最近实时事件" style="max-height:10em;overflow:auto;white-space:pre-wrap;font:inherit;font-variant-numeric:tabular-nums"></pre>
        </details>
        <div class="live-curve"><div class="live-key"><span class="live-sigma"></span><span class="live-delta"></span></div>
          <svg class="live-chart" viewBox="0 0 200 100" preserveAspectRatio="none" role="img" aria-label="采样降噪曲线，横轴为步数">
            <path class="gridline" d="M0 6H200 M0 50H200 M0 94H200 M0 6V94"/>
            <path class="sg"/><path class="dl"/><line class="now" y1="6" y2="94"/><line class="hover-step" y1="6" y2="94" visibility="hidden"/>
          </svg><div class="live-axis t3"><span>第 0 步</span><span></span></div><output class="live-sample t2"></output>
        </div>`;
      panel.querySelector("[data-live-expand]")?.addEventListener("click", () => expandLive(s, g, panel));
      const debug = panel.querySelector("[data-live-debug]");
      debug.addEventListener("toggle", () => showDiagnostics(debug));
      debug.querySelector("[data-reconnect]").addEventListener("click", () => {
        DT.sync.reconnect();
        showDiagnostics(debug);
      });
      const chart = panel.querySelector(".live-chart");
      chart.addEventListener("pointermove", (e) => {
        const rect = chart.getBoundingClientRect();
        chart.hoverRatio = (e.clientX - rect.left) / rect.width; chart.paintSample?.();
      });
      chart.addEventListener("pointerleave", () => { chart.hoverRatio = null; chart.paintSample?.(); });
    }
    showDiagnostics(panel.querySelector("[data-live-debug]"));
    panel.querySelector(".live-h b").textContent = info ? `生成中 · ${info.phase}阶段` : "生成中";
    panel.querySelector(".live-h .t2").textContent = pv?.total ? `${pv.step}/${pv.total} 步 · ${Math.round(info.ratio * 100)}%` : "";
    const progress = panel.querySelector("progress");
    if (pv?.total) progress.value = info.ratio; else progress.removeAttribute("value");
    const view = panel.querySelector(".live-view");
    const fit = (w, hh) => {
      if (!w || !hh) return;
      view.style.setProperty("--live-ratio", w / hh);
    };
    const isRefine = info?.phase === "精修";
    fit(pv?.w || (isRefine ? z.w2 : z.w), pv?.h || (isRefine ? z.h2 : z.h));
    if (pv?.url) {
      const isVid = pv.mime.startsWith("video/");
      let m = view.querySelector(isVid ? "video" : "img");
      if (!m) {
        view.innerHTML = isVid ? '<video muted autoplay loop playsinline></video>' : '<img alt="" class="is-loaded">';
        m = view.firstChild;
        m.addEventListener(isVid ? "loadedmetadata" : "load", () => fit(m.videoWidth || m.naturalWidth, m.videoHeight || m.naturalHeight));
      }
      if (m.src !== pv.url) m.src = pv.url;
      if (!pv.w) fit(m.videoWidth || m.naturalWidth, m.videoHeight || m.naturalHeight);
    } else if (!view.querySelector(".live-wait")) {
      clearLive(view); view.innerHTML = '<span class="live-wait"><i class="pi pi-spinner pi-spin" aria-hidden="true"></i></span>';
    }
    const sig = pv?.sigmas || [], dl = pv?.deltas || [], n = Math.max(sig.length - 1, pv?.total || 1, dl.length - 1, 1);
    panel.querySelector(".live-curve").hidden = !sig.length && !dl.length;
    const line = (vals) => {
      const pts = Object.entries(vals).filter(([, v]) => Number.isFinite(v));
      const max = Math.max(0, ...pts.map(([, v]) => v));
      return { max, path: pts.map(([i, v], k) => `${k ? "L" : "M"}${(i / n) * 200} ${94 - (max ? (v / max) * 88 : 0)}`).join("") };
    };
    const a = line(sig), b = line(dl), fmt = (v) => Number.isFinite(v) ? Number(v.toPrecision(4)) : "—";
    panel.querySelector(".sg").setAttribute("d", a.path);
    panel.querySelector(".dl").setAttribute("d", b.path);
    panel.querySelector(".live-sigma").textContent = a.path ? `σ 噪声（0–${fmt(a.max)}）` : "σ 噪声 —";
    panel.querySelector(".live-delta").textContent = b.path ? `Δ 变化（0–${fmt(b.max)}）` : "Δ 变化 —";
    panel.querySelector(".live-axis span:last-child").textContent = `第 ${n} 步`;
    const now = panel.querySelector(".now"), x = pv ? (pv.step / n) * 200 : 0; now.setAttribute("x1", x); now.setAttribute("x2", x);
    const chart = panel.querySelector(".live-chart");
    chart.paintSample = () => {
      const hover = chart.hoverRatio != null, i = hover ? Math.max(0, Math.min(n, Math.round(chart.hoverRatio * n))) : pv?.step || 0;
      const marker = chart.querySelector(".hover-step");
      marker.setAttribute("visibility", hover ? "visible" : "hidden");
      marker.setAttribute("x1", (i / n) * 200); marker.setAttribute("x2", (i / n) * 200);
      panel.querySelector(".live-sample").textContent = `第 ${i} 步 · σ ${fmt(sig[i])} · Δ ${fmt(dl[i])}`;
    };
    chart.paintSample();
    panel.querySelector("[data-live-rate]").textContent = pv?.staleFrame ? "上次预览" : pv?.awaitingUpdate || info?.connected === false ? "" : pv?.avg ? `${(pv.avg / 1000).toFixed(2)} 秒/步` : !pv?.url && info?.connected ? "尚未收到预览帧" : pv?.url && !pv.kjFrame ? "ComfyUI 原生预览" : "";
    panel.querySelector("[data-live-eta]").textContent = !pv?.total || pv.awaitingUpdate || info?.connected === false ? (info?.text || "等待实时进度") : pv.step >= pv.total ? "本阶段采样结束" :
      info.left != null ? `本阶段剩余约 ${DT.u.mmss(info.left)} · 预计 ${DT.u.clock(Date.now() + info.left * 1000)} 完成采样` : "等待采样耗时";
    const clock = panel.querySelector("[data-live-start]");
    Object.assign(clock.dataset, { liveStart: (info?.job.raw.started_at || 0) * 1000, liveStage: pv?.stageAt || 0, liveSeg: g.id });
    paintLiveClocks();
    if (!liveClock) liveClock = setInterval(paintLiveClocks, 1000);
  }
  // Covers, stacks and status from the server changed: redraw everything but the text the user is typing.
  function redraw() {
    const s = S(); if (!s) return;
    if (!M.seg(s, s.ui.seg)) s.ui.seg = M.segments(s)[0]?.id;
    const ta = document.activeElement?.matches?.("#editor textarea, #editor .ed-title input");
    renderSide(true); renderInspector(true); renderQueue();
    if (!ta) DT.editor.render(); else DT.editor.refreshState?.();
    DT.views.refreshBoard();
    DT.pop.reflow();
  }
  // Only job state moved: keep the inspector (and its video) unless the current segment changed state.
  let lastSt = "";
  function redrawStatus() {
    const s = S(); if (!s) return;
    const g = cur(), st = g ? `${g.id}:${M.status(s, g)}:${g.cover}:${DT.sync.recovery(s,g)?.raw.state || ""}` : "";
    renderSide(true); renderQueue();
    if (st !== lastSt) { lastSt = st; renderInspector(true); if (!document.activeElement?.matches?.("#editor textarea, #editor .ed-title input")) DT.editor.render(); else DT.editor.refreshState?.(); }
    DT.views.refreshBoard();
    const qp = DT.pop.el(); if (qp?._redraw) qp._redraw();
    paintLive();
  }

  // ---------- sidebar (§5.1) ----------
  // Act/scene fold in place; while filtering, folds are ignored so just re-render.
  function foldHead(x, id) {
    if (!x) return;
    x.folded = !x.folded;
    const body = document.getElementById(`fb-${id}`), head = $(`#side [aria-controls="fb-${id}"]`);
    if (!body || !head || ui.filter.trim()) return renderSide();
    head.setAttribute("aria-expanded", String(!x.folded));
    head.querySelector(".fold")?.classList.toggle("is-folded", x.folded);
    DT.fold.run(body, !x.folded, { trigger: head });
  }
  // 段落栏密度 (plan §11): 100–175 %, step 5, local preference. Only row height and cover scale.
  const ROW_DENSITY = { min: 100, max: 175, step: 5, def: 100 };
  const densityValid = (v) => Number.isInteger(v) && v >= ROW_DENSITY.min && v <= ROW_DENSITY.max && (v - ROW_DENSITY.min) % ROW_DENSITY.step === 0;
  // Prefs are restored after this script loads, so read them each time the bar renders.
  let rowDensity = ROW_DENSITY.def;
  const readDensity = () => { const v = DT.data?.prefs?.rowDensity; rowDensity = densityValid(v) ? v : ROW_DENSITY.def; };
  const densityHtml = () => `<div class="row-density" data-row-density role="group" aria-label="段落卡片大小">
      <input type="range" data-row-density-slider min="${ROW_DENSITY.min}" max="${ROW_DENSITY.max}" step="${ROW_DENSITY.step}" value="${rowDensity}" aria-label="段落卡片大小" aria-valuetext="${rowDensity}%" data-tip="调整段落卡片和封面大小">
      <button type="button" class="icon-btn sm row-density-value" data-row-density-reset aria-label="恢复段落卡片大小 100%" data-tip="恢复 100%">${rowDensity}%</button></div>`;
  // Change the size and keep the current segment (or, if it is off screen, the first visible one) where it was.
  function setRowDensity(v) {
    v = densityValid(v) ? v : ROW_DENSITY.def;
    if (v === rowDensity) return;
    const side = $("#side"), body = side?.querySelector(".side-body"); if (!body) { rowDensity = v; return; }
    const box = body.getBoundingClientRect(), rows = [...body.querySelectorAll(".row")];
    const cur = body.querySelector(".row.is-cur"), visible = (r) => { const b = r.getBoundingClientRect(); return b.bottom > box.top && b.top < box.bottom; };
    const anchor = cur && visible(cur) ? cur : rows.find(visible);
    const before = anchor ? anchor.getBoundingClientRect().top - box.top : 0;
    rowDensity = v;
    side.style.setProperty("--rowk", String(v / 100));
    const slider = side.querySelector("[data-row-density-slider]");
    if (slider) { if (slider.valueAsNumber !== v) slider.value = v; slider.setAttribute("aria-valuetext", `${v}%`); DT.paintRange?.(slider); }
    const val = side.querySelector("[data-row-density-reset]"); if (val) val.textContent = `${v}%`;
    if (anchor) body.scrollTop += anchor.getBoundingClientRect().top - box.top - before;
    DT.data.prefs.rowDensity = v;
  }
  function renderSide(passive = false) {
    readDensity();
    const s = S(), el = $("#side"), g0 = cur();
    const sameBook = el._bookId === s.id, same = sameBook && el._segId === g0?.id;
    if (passive && same && el.querySelector(".inline-rn")) return;
    const panes = [".side-body", ".rail"];
    const offsets = panes.map(sel => sameBook ? el.querySelector(sel)?.scrollTop || 0 : 0);
    const q = ui.filter.trim().toLowerCase();
    const match = (g) => !q || (g.title || "").toLowerCase().includes(q) || (g.prompt || "").toLowerCase().includes(q);
    let body = "";
    for (const a of s.acts) {
      const segs = a.scenes.flatMap((sc) => sc.segments), fin = segs.filter((g) => M.status(s, g) === "final").length;
      const dur = segs.reduce((x, g) => x + M.duration(s,g).seconds, 0);
      const hit = segs.some(match);
      if (q && !hit) continue;
      const folded = a.folded && !q;
      body += `<section class="act" data-act-id="${a.id}">
        <div class="act-h" data-fold="${a.id}" role="button" tabindex="-1" aria-expanded="${!folded}" aria-controls="fb-${a.id}"><i class="pi pi-angle-down fold${folded ? " is-folded" : ""}"></i>
          <h3 data-rn-act="${a.id}" data-tip="双击重命名" data-kbd="F2">${esc(a.title)}</h3><span class="t3">${mmss(dur)} · ${fin}/${segs.length} 精修</span>
          <button class="icon-btn sm hd-more" data-hmenu="act:${a.id}" data-tip="重命名、新建、删除"><i class="pi pi-ellipsis-h"></i></button></div>
        <div class="fold-body" id="fb-${a.id}"${folded ? " hidden inert" : ""}>`;
      a.scenes.forEach((sc, si) => {
        const shown = sc.segments.filter(match);
        if (q && !shown.length) return;
        const sfold = sc.folded && !q;
        body += `<div class="scene" data-scene="${sc.id}"><div class="scene-h" data-fold-scene="${sc.id}" role="button" tabindex="-1" aria-expanded="${!sfold}" aria-controls="fb-${sc.id}"><i class="pi pi-angle-down fold${sfold ? " is-folded" : ""}"></i>
          <h4 data-rn-scene="${sc.id}" data-tip="双击重命名" data-kbd="F2">${esc(sc.title)}</h4><span class="t3">${mmss(sc.segments.reduce((x, g) => x + M.duration(s,g).seconds, 0))}</span>
          <button class="icon-btn sm hd-more" data-hmenu="scene:${sc.id}" data-tip="重命名、新建、删除"><i class="pi pi-ellipsis-h"></i></button></div>`;
        // Add rows are always visible and sit where the user is looking (§5.1).
        body += `<div class="fold-body" id="fb-${sc.id}"${sfold ? " hidden inert" : ""}>` + groupsHtml(s, shown, g0) + (q ? "" : `<button class="add-row" data-add-seg="${sc.id}" data-kbd="Alt+N" data-tip="在这一场末尾新建段"><i class="pi pi-plus"></i>新建段</button>`) + `</div>`;
        body += `</div>`;
        if (!q && si === a.scenes.length - 1) body += `<button class="add-row is-scene" data-add-scene="${a.id}"><i class="pi pi-plus"></i>新建场</button>`;
      });
      body += `</div></section>`;
    }
    const markup = `
      <div class="side-h"><button class="icon-btn" data-collapse="left" data-tip="收起段落栏" aria-label="收起段落栏" data-kbd="Alt+[" aria-expanded="true" aria-controls="sideBody"><i class="pi pi-angle-double-left" aria-hidden="true"></i></button>
        <label class="search"><i class="pi pi-search"></i><input class="field" placeholder="搜索段落或提示词" value="${esc(ui.filter)}" aria-label="搜索段落"></label>
        ${densityHtml()}${chainControls(s)}</div>
      <div class="side-body" id="sideBody" role="region" aria-label="段落">${body || `<div class="empty sm"><p>没有匹配的段落</p></div>`}
        ${q ? "" : `<button class="add-row is-act" data-act="add-act"><i class="pi pi-plus"></i>新建幕</button>`}</div>
      <div class="side-rail-head"><button class="icon-btn" data-collapse="left" data-tip="展开段落栏" aria-label="展开段落栏" data-kbd="Alt+[" aria-expanded="false" aria-controls="sideBody"><i class="pi pi-angle-double-right" aria-hidden="true"></i></button></div>
      <div class="rail" aria-hidden="true">${railHtml(s, g0)}</div>`;
    // paintLive updates the running bar without replacing the scroll container.
    const layout = markup.replace(/(<div class="row-prog"><i style="width:)\d+%/g, "$1%");
    if (passive && same && el._sideMarkup === layout) return;
    el._sideMarkup = layout;
    el._bookId = s.id;
    el._segId = g0?.id;
    if (passive && same && panes.every(sel => el.querySelector(sel))) {
      const template = document.createElement("template");
      template.innerHTML = markup;
      for (const sel of panes) {
        const pane = el.querySelector(sel), next = template.content.querySelector(sel);
        if (!pane.isEqualNode(next)) pane.replaceChildren(...next.childNodes);
      }
    } else {
      resetSideFoldBeforeRender("left", el);
      el.innerHTML = markup;
    }
    if(passive&&same){
      const control=el.querySelector(".link-scope");
      const nextControl=h(chainControls(s));
      if(control&&!control.isEqualNode(nextControl))control.replaceWith(nextControl);
    }
    paintBatch();
    el.style.setProperty("--rowk", String(rowDensity / 100));
    DT.paintRange?.(el.querySelector("[data-row-density-slider]"));
    panes.forEach((sel, i) => { el.querySelector(sel).scrollTop = offsets[i]; });
    if (!same) el.querySelector(".row.is-cur, .rail-dot.is-cur")?.scrollIntoView({ block: "nearest" });
  }

  // Consecutive continuing segments form one rounded group; a new segment starts a new group.
  // Between every two segments sits a joint (§5.1): solid inside a group (linked), hollow between groups.
  function groupsHtml(s, segs, g0) {
    const all = M.segments(s);
    let out = "", open = false;
    segs.forEach((g, i) => {
      const prev = segs[i - 1], above = M.prevSeg(s, g);
      const linked = !!above && g.after === above.id;
      // Continuing from a segment that is not directly above (after a reorder or an insert).
      const far = !!g.after && !linked;
      if (!prev) {
        // First row of a scene: a joint to the segment above (in the previous scene) when there is one.
        if (above && !q()) out += jointHtml(g, linked, true, false, far && M.seg(s, g.after));
      } else if (!linked || prev !== above) {
        if (open) { out += `</div>`; open = false; }
        if (prev === above && !q()) out += jointHtml(g, false, false, false, far && M.seg(s, g.after));
      } else out += jointHtml(g, true, false, M.status(s, g) === "rederive");
      if (!open) { out += `<div class="group${linked && !prev ? " is-cont" : ""}">`; open = true; }
      const nxt = all[all.indexOf(g) + 1];
      out += rowHtml(s, g, g0, linked && !!prev && prev === above, !!nxt && nxt.after === g.id && segs[i + 1] === nxt);
    });
    if (open) out += `</div>`;
    return out;
  }
  const q = () => !!ui.filter.trim();
  // A joint that needs attention (the segment above changed its cover) shows a warning in place of the dot.
  function jointHtml(g, linked, cross, warn, farSeg) {
    const s = S();
    const tip = farSeg ? `改为接续上一段（当前接续第 ${M.no(s, farSeg)} 段）` : linked ? "取消接续" : "接续上一段";
    return `<div class="jn${linked ? " is-on" : ""}${farSeg ? " is-far" : ""}${cross ? " is-cross" : ""}${warn ? " is-warn" : ""}${s.ui.seg === g.id ? " is-cur" : ""}">
      <button type="button" data-join="${g.id}" role="switch" aria-checked="${linked}" aria-label="第 ${M.no(s, g)} 段接续上一段"
      data-tip="${warn ? "上一段换了正片，这一段要重新衍生 · " : ""}${tip}"><span class="jn-dot" aria-hidden="true"><i></i></span></button></div>`;
  }

  function rowHtml(s, g, g0, linkUp, linkDown) {
    const st = M.status(s, g), c = M.cover(s, g), stack = M.allTakes(s, g), n = stack.length;
    const sel = ui.sel.has(g.id), here = g0 && g.id === g0.id;
    const p = M.parentSeg(s, g), pc = p && M.cover(s, p);
    const seam = "";
    const prog = g.job === "running" ? `<div class="row-prog"><i style="width:${DT.live ? Math.round((DT.sync.liveInfo(g.id)?.ratio || 0) * 100) : 42}%"></i></div>` : "";
    return `<div class="row${here ? " is-cur" : ""}${sel ? " is-sel" : ""}${linkUp ? " up" : ""}${linkDown ? " down" : ""}" role="button" tabindex="${here ? 0 : -1}"
        data-seg="${g.id}" aria-current="${here ? "true" : "false"}" aria-pressed="${sel || here}" draggable="true">
      ${seam}${linkUp ? `<span class="rl rl-up"></span>` : ""}${linkDown ? `<span class="rl rl-dn"></span>` : ""}<span class="node is-${st}${g.after ? "" : " is-root"}"></span>
      <span class="row-no">${M.no(s, g)}</span>
      <span class="stack${n > 1 ? " is-multi" : ""}" tabindex="-1" data-stack="${g.id}" data-tip="${n ? `${n} 张卡${n > 1 ? "，点开挑选" : ""}` : "还没有卡"}">
        ${n > 2 ? `<i class="ed2"></i>` : ""}${n > 1 ? `<i class="ed1"></i>` : ""}
        <span class="thumb">${thumbOf(c) ? `<img src="${thumbOf(c)}" alt="" draggable="false">` : `<i class="pi ${st === "running" ? "pi-spinner pi-spin" : st === "failed" ? "pi-exclamation-triangle" : "pi-image"}"></i>`}</span>
        ${n > 1 ? `<b class="count">${n}</b>` : ""}</span>
      <span class="row-main"><span class="row-title${g.title?.trim() ? "" : " is-empty"}">${esc(M.segmentTitle(g))}</span>
        <span class="row-sub"><span class="dot is-${st}">${DT.sync.recovery(s,g) ? DT.sync.recoveryLabel(DT.sync.recovery(s,g)) : STATUS[st]}</span><span class="t3">${M.duration(s,g).seconds}s</span></span></span>
      ${prog}</div>`;
  }

  function railHtml(s, g0) {
    return M.segments(s).map((g, i, all) => {
      const st = M.status(s, g), link = i && g.after === all[i - 1].id;
      return `<span class="rail-dot is-${st}${g0 && g.id === g0.id ? " is-cur" : ""}${link ? " link" : ""}" data-seg="${g.id}" data-tip="${esc(`${M.no(s, g)} ${g.title || "未命名"} · ${DT.sync.recovery(s,g) ? DT.sync.recoveryLabel(DT.sync.recovery(s,g)) : STATUS[st]}`)}"></span>`;
    }).join("");
  }

  // ---------- card stack popover (§5.2) ----------
  function openStack(gid, anchor) {
    const s = S(), g = M.seg(s, gid), stack = M.allTakes(s, g), off = M.offLine(s, g).length;
    const body = h(`<div class="pop-body stack-pop">
      <div class="pop-title">${M.no(s, g)} ${esc(g.title || "未命名段落")}<span class="t3">${stack.length} 张${off ? ` · ${off} 张历史版本` : ""}</span></div>
      <div class="cards" role="listbox" aria-label="卡片"></div>
      </div>`);
    const box = body.querySelector(".cards");
    stack.forEach((c, i) => box.append(cardEl(s, g, c, M.takeNo(s,c)-1)));
    box.append(h(`<button class="card-add" data-draw="1" data-tip="回到编辑区，确认或修改后再生成" data-kbd="Alt+D"><i class="pi pi-plus"></i><span>新版本</span></button>`));
    body.addEventListener("click", (e) => {
      const t = e.target;
      const review = t.closest("[data-check],[data-release]");
      if (review) return DT.views.handleRecovery(review);
      if (t.closest("[data-draw]")) { DT.pop.close(); newVersion(g.id); return; }
      const a = t.closest("[data-ca]"), el = t.closest("[data-card]");
      if (a) { e.stopPropagation(); cardAction(a.dataset.ca, g, a.closest("[data-card]").dataset.card); return; }
      if (el) {
        const picked = M.card(s, el.dataset.card);
        if (picked?.virtual || picked?.pending) return;
        if (g.job==="running" && g.id===cur()?.id) ui.previewDuringRun = g.id;
        ui.inspect = el.dataset.card; renderInspector(); box.querySelectorAll(".pcard").forEach((x) => x.classList.toggle("is-focus", x === el)); }
    });
    body.addEventListener("dblclick", (e) => { const el = e.target.closest("[data-card]"); if (el) cardAction("cover", g, el.dataset.card); });
    body.addEventListener("contextmenu", (e) => { const el = e.target.closest("[data-card]"); if (!el) return; e.preventDefault(); DT.menu.show(cardMenu(g, el.dataset.card), e.clientX, e.clientY,el); });
    body.addEventListener("keydown", (e) => {
      if(e.key==="Escape"||e.key==="Tab"||e.target.closest(".recover-actions"))return;
      const items = [...box.querySelectorAll(".pcard")], i = items.indexOf(document.activeElement);
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { items[Math.max(0, Math.min(items.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)))]?.focus(); e.preventDefault(); }
      else if (!e.ctrlKey && e.key === "Enter" && i >= 0) { cardAction("cover", g, items[i].dataset.card); e.preventDefault(); }
      else if (e.key === " " && i >= 0) { cardAction("look", g, items[i].dataset.card); e.preventDefault(); }
      else if (e.ctrlKey && e.key === "Enter" && i >= 0) { cardAction("refine", g, items[i].dataset.card); e.preventDefault(); }
      e.stopPropagation();
    });
    const pop = DT.pop.open(anchor, body, { side: "right", cls: "is-stack", find: () => $(`#side [data-stack="${gid}"]`),
      onClose: () => {
        // A click on the inspector closes this popover before playback starts.
        if (pinnedVersion(s,g)) return;
        ui.inspect = null; renderInspector();
      } });
    const stamp = () => { const j = DT.sync.recovery(s,M.seg(s,gid)); return j && j.id + j.raw.state; };
    const initial = stamp();
    if (pop) pop._redraw = () => {
      if (initial !== stamp()) DT.pop.close();
    };
    pop && setTimeout(() => (box.querySelector(".pcard.is-cover") || box.querySelector(".pcard"))?.focus(), 30);
  }

  function cardEl(s, g, c, i) {
    const review = DT.sync.recoveryCard(c);
    if (review) return h(`<div class="pcard recovery-card${c.id === g.cover ? " is-cover" : ""}">
      <div class="pc-media"><i class="pi pi-question-circle"></i>
        <b>${DT.sync.recoveryLabel(review)}</b>${DT.views.recoveryActions(review)}</div>
      <div class="pc-meta">${c.virtual ? "新版本" : "版本 "+(i+1)+" · 精修"}<span class="t3">${DT.u.clock(review.raw.created_at*1000)}</span></div></div>`);
    const cover = c.id === g.cover, st = c.pending ? "running" : c.stage;
    return h(`<div class="pcard${cover ? " is-cover" : ""}" tabindex="0" role="option" data-card="${c.id}" aria-selected="${cover}">
      <div class="pc-media">${c.img ? `<img src="${DT.u.img(c)}" alt="" draggable="false">` : `<i class="pi ${st === "running" ? "pi-spinner pi-spin" : "pi-exclamation-triangle"}"></i>`}
        ${cover ? `<span class="pc-cover" data-tip="正片"><i class="pi pi-check"></i></span>` : ""}
        <span class="pc-stage dot is-${st}">${st === "final" ? "精修" : st === "draft" ? "草稿" : st === "failed" ? "失败" : "生成中"}</span>
        <div class="pc-hover">
          <button class="icon-btn sm" data-ca="look" data-tip="预览" data-kbd="Space"><i class="pi pi-eye"></i></button>
          ${cover || c.stage === "failed" || c.pending || c.virtual || g.job ? "" : `<button class="icon-btn sm" data-ca="cover" data-tip="${M.stack(s,g).includes(c)?"设为正片":"采纳历史版本…"}" data-kbd="Enter"><i class="pi pi-check"></i></button>`}
          ${c.stage === "draft" && !c.pending && !c.imported && M.stack(s,g).includes(c) ? `<button class="icon-btn sm" data-ca="refine" data-tip="精修这一张" data-kbd="Ctrl+Enter"><i class="pi pi-sparkles"></i></button>` : ""}
          ${c.pending || c.virtual ? "" : `<button class="icon-btn sm" data-ca="load" data-tip="用这张的参数（载入编辑区）"><i class="pi pi-file-import"></i></button>`}
        </div></div>
      <div class="pc-meta"><b>${c.virtual ? (c.pending ? "生成中" : "失败") : `版本 ${i + 1}${!M.stack(s,g).includes(c) ? " · 历史" : ""}`}</b><span class="t3">${DT.u.clock(c.at)}${c.virtual ? "" : ` · 种子 ${c.seed}`}</span></div></div>`);
  }

  function deleteReason(s,g,c) {
    if(c?.imported)return '导入版本引用原项目，不能删除源文件';
    if (!c || c.virtual || c.pending || g.job) return "请先处理队列任务";
    if (g.cover===c.id) return "请先采纳其他版本为正片";
    const kids = M.children(s,c.id);
    if (kids.length) {
      const refs = kids.slice(0,3).map(k => {
        const ks = M.seg(s,k.seg);
        return ks ? `第 ${M.no(s,ks)} 段 V${M.takeNo(s,k)}` : k.id;
      }).join("、");
      return `被 ${refs}${kids.length>3?` 等 ${kids.length} 个版本`:""} 使用`;
    }
    return "";
  }
  function editSegment(g) {
    DT.pop.close();
    if(ui.view!=="edit") setView("edit");
    selectSeg(g.id);
  }
  function routeMenu(g,close=()=>{}) {
    const s=S(),c=M.cover(s,g),file=clipFile(s,g,c);
    const valid=()=>S()===s && M.seg(s,g.id)===g && M.cover(s,g)===c;
    const enter=fn=>()=>{
      if(!valid()) return DT.toast("段落已变化，请重新选择");
      close(); editSegment(g); fn?.();
    };
    return [
      {label:"在编排中打开",icon:"pi-sliders-h",run:enter()},
      {label:"从文件夹导入…",icon:"pi-folder-open",run:()=>{if(valid()){close();DT.ingest.pick(g.id)}}},
      {label:"预览当前正片",icon:"pi-play",disabled:!c?.video||c.missing,reason:"暂无可播放正片",run:()=>{if(!valid())return;close();cardAction("look",g,c.id)}},
      {label:"查看全部版本",icon:"pi-clone",run:enter(()=>{
        const anchor=$("#side [data-stack="+CSS.escape(g.id)+"]");
        if(anchor){anchor.scrollIntoView({block:"nearest"});openStack(g.id,anchor)}
        else DT.toast("请展开左侧段落后查看版本");
      })},
      {label:"下载当前正片",icon:"pi-download",disabled:!file.url,reason:file.reason,run:()=>valid()&&downloadLink(file.url,file.name)},
      "-",{label:"重命名段落",icon:"pi-pencil",run:enter(()=>{const t=$("#editor .ed-title input");t?.focus();t?.select()})}
    ];
  }
  function cardMenu(g, cid) {
    const s = S(), c = M.card(s, cid), cover = g.cover === cid;
    if (!c || c.seg!==g.id) return [];
    if(c.stage==="failed" && c.jobId) return [{label:"查看错误详情",icon:"pi-exclamation-triangle",run:()=>DT.views.jobError(c.jobId)}];
    if (c.virtual) return [
      { label: c.pending ? "在队列中取消" : "在队列中查看", icon: c.pending ? "pi-times" : "pi-list", run: () => (c.pending ? DT.sync.cancelSeg(g.id) : DT.views.queue($("#desk .queue"))) },
      ...(c.pending ? [] : [{ label: "按原配置重试", icon: "pi-refresh", run: () => DT.sync.retryJob(c.jobId) }]),
    ];
    const idx = M.takeNo(s,c)-1;
    const info = () => `第 ${M.no(s, g)} 段 ${g.title || "未命名段落"} · ${idx >= 0 ? `版本 ${idx + 1}` : "旧分支"} · ${c.stage === "final" ? "精修" : "草稿"} · 种子 ${c.seed}`
      + `${c.id.startsWith("clip_") ? `\n${c.id}` : ""}${c.prompt ? `\n\n${c.prompt}` : ""}`;
    const file=clipFile(s,g,c),ok=canAdopt(c),fav=isFavorite(s,g,cid),blocked=deleteReason(s,g,c);
    const action=a=>()=>{editSegment(g);return cardAction(a,g,cid)};
    const guard=item=>{
      if(item==="-")return item;
      if(item.sub)return {...item,sub:item.sub.map(guard)};
      return {...item,run:()=>{
        if((item.danger&&deleteReason(s,g,c))||S()!==s||M.seg(s,g.id)!==g||M.card(s,cid)!==c||M.takeNo(s,c)-1!==idx||cover!==(g.cover===cid))
          return DT.toast("版本已变化，请重新打开菜单");
        return item.run();
      }};
    };
    return [
      {label:"预览视频",icon:"pi-play",disabled:!ok||!c.video,reason:"暂无可播放视频",run:()=>cardAction("look",g,cid)},
      {label:fav?"取消收藏":"收藏版本",icon:fav?"pi-star-fill":"pi-star",disabled:!ok||idx<0,reason:"仅支持可用版本",run:()=>{
        const btn=Array.from(document.querySelectorAll("#insp [data-favorite-id]")).find(b=>b.dataset.favoriteId===cid);
        markVersion(btn,s,g,cid);
      }},
      {label:cover?"已采纳为正片":M.stack(s,g).includes(c)?"采纳为正片":"采纳历史版本…",icon:"pi-check",disabled:cover||!ok||idx<0||!!g.job,reason:cover?"当前正片":"请检查路线或任务状态",run:action("cover")},
      {label:"快捷 A/B",icon:"pi-arrows-h",disabled:!ok||!c.video||idx<0||abSources(s,g).length<2,reason:"本段需要两个可播放版本",run:()=>{
        editSegment(g);ui.inspect=cid;ui.ab=null;ui.pmode="ab";renderInspector();
      }},
      {label:"下载此版本",icon:"pi-download",disabled:!file.url,reason:file.reason,run:()=>downloadLink(file.url,file.name)},
      "-",
      {label:"用这张的参数",icon:"pi-file-import",disabled:!!g.job,reason:"正在生成",run:action("load")},
      {label:"更多操作",icon:"pi-ellipsis-h",sub:[
      {label:"精修",icon:"pi-sparkles",disabled:!M.stack(s,g).includes(c)||!!c.imported||!ok||c.stage!=="draft"||!!g.job,reason:!M.stack(s,g).includes(c)?"请先采纳历史版本再精修":c.imported?"导入草稿受保护，请另出新版本":"仅限可用草稿",run:action("refine")},
      {label:"用同一种子再生成",icon:"pi-refresh",disabled:!!g.job,reason:"正在生成",run:action("reseed")},
      { label: "打开 Clip Bin 文件夹", icon: "pi-folder-open", disabled: !DT.live, run: () => DT.api.openClipProject(s.project).catch((e) => DT.toast(e.message)) },
      { label: "复制卡片信息", icon: "pi-copy", run: async () => {
        await DT.sync.ensureRecord(c);
        if (DT.live && !c._rec) return DT.toast("生成记录不可用或已刷新，请重新选择版本");
        navigator.clipboard?.writeText(info()); DT.toast("已复制卡片信息");
      } },
      ]},
      "-",
      {label:"删除版本",icon:"pi-trash",danger:true,disabled:!!blocked,reason:blocked,run:()=>deleteCard(g,cid)}
    ].map(guard);
  }

  async function cardAction(a, g, cid) {
    const s = S(), c = M.card(s, cid);
    if (!c) return;
    if (a === "look") return lookCard(g, c);
    if (a === "draft-tiny") return DT.clues.quick(s,c);
    if (a === "draft-play" && c.stage === "draft") return lookCard(g,c);
    if (a === "draft-play" && c.draftVideo) {
      return DT.player.quickLook({title:"来源草稿",sub:g.title,src:c.draftVideo,poster:DT.u.img(c),
        context:{segTitle:g.title,stage:"draft"}});
    }
    if (a === "draft-refine" && c.canRefineAgain && !g.job) {
      const ok=await DT.confirm({title:"用这张草稿再精修？",
        body:"沿用来源草稿的一采数据，按当前二采设置生成新版本。原精修和正片选择都会保留。",ok:"精修为新版"});
      if(!ok)return;
      const current=M.card(s,cid);
      if(S()!==s || g.job || !current?.canRefineAgain || current.revision!==c.revision)
        return DT.toast("来源草稿已变化，请重新选择");
      return DT.editor.generate("refine",g.id,cid);
    }
    if (a === "refine" && !M.stack(s,g).includes(c)) return DT.toast("请先采纳历史版本再精修");
    if (a === "refine" && c.imported) return DT.toast("导入草稿受保护，请另出新版本");
    if (a === "refine") { DT.pop.close(); return DT.editor.generate("refine", g.id, cid); }
    if (a === "delete") return deleteCard(g, cid);
    if (a === "load" || a === "reseed") {
      await DT.sync.ensureRecord(c);
      if(S()!==s||cur()!==g||M.card(s,cid)!==c)return DT.toast("段落已切换，未载入参数");
      if (DT.live && !c._rec) { DT.toast(c._recError || "读不到这张卡的生成记录"); return; }
      if (a === "reseed" && (!Number.isSafeInteger(c.seed) || c.seed < 0)) { DT.toast("这张卡没有可复用的种子"); return; }
      DT.history.push("载入卡片参数");
      if(c.baseModel)g.baseModel=c.baseModel;
      Object.assign(g, { prompt: c.prompt, refs: DT.u.deep(c.refs), loras: DT.u.deep(c.loras) });
      if (c.gen) {
        if (c.gen.seconds) g.seconds = c.gen.seconds;
        for (const k of ["ratio", "orientation", "megapixels"]) if (c.gen[k] !== undefined && c.gen[k] !== s.defaults[k]) g.settings[k] = c.gen[k]; else if (c.gen[k] !== undefined) delete g.settings[k];
      }
      if (typeof c.steps[0] === "number") g.steps = [c.steps[0], typeof c.steps[1] === "number" ? c.steps[1] : (g.steps || [6, 4])[1]];
      if (a === "reseed") {
        g.seed = c.seed; g._advOpen = true;
        markSaved();
        return newVersion(g.id, `已载入参数并固定种子 ${c.seed}，可在高级里恢复随机`);
      }
      DT.pop.close(); DT.editor.render(); renderInspector(); renderSide();
      DT.toast("已载入这张卡的参数", { undo: true });
      return;
    }
    if (a === "cover") return pickCover(g, cid);
  }

  // “新版本” (§5.2): never runs from the stack; it brings the user to the prompt to confirm or edit first.
  function newVersion(id, msg) {
    const s = S();
    DT.pop.close();
    if (s.ui.seg !== id) selectSeg(id);
    ui.fresh = id;
    DT.editor.render();
    const ta = $("#editor .ed-prompt textarea");
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.scrollIntoView({ block: "center" }); }
    if (msg) DT.toast(msg);
  }

  function lookCard(g, c) {
    if (!c.video) { DT.toast(c.stage === "failed" ? "这张卡生成失败，没有画面" : "还在生成中"); return; }
    const n = M.takeNo(S(),c)-1;
    DT.player.quickLook({ title: `第 ${M.no(S(), g)} 段 · ${g.title || "未命名段落"}`, sub: `${n >= 0 ? `版本 ${n + 1}` : "旧分支"} · ${c.stage === "final" ? "精修" : "草稿"} · 种子 ${c.seed}`, src: c.video, poster: DT.u.img(c),
      context: { segTitle: g.title, stage: c.stage } });
  }

  // Re-pick dialog (§5.4): only when later segments hang off the current cover.
  async function pickCover(g, cid) {
    const s = S();
    if (g.cover === cid) return;
    const candidate=M.allTakes(s,g).find(v=>v.id===cid);
    if (M.seg(s,g.id)!==g || !canAdopt(candidate) || g.job) return DT.toast("版本不可用或段落正在生成");
    if (!M.stack(s,g).includes(candidate)) { DT.pop.close(); return Promise.resolve(DT.views.adoptHistory(candidate)); }
    const after = M.downstream(s, g);
    const apply = (regen) => {
      if(S()!==s || M.seg(s,g.id)!==g || g.job || !canAdopt(candidate) || !M.stack(s,g).includes(candidate)) return DT.toast("版本状态已变化，请重新选择");
      if (DT.live) {
        DT.pop.close();
        return DT.sync.line(cid, regen && after.length ? "regenerate" : "select").then((r) => {
          if (!r) return;
          refresh();
          const n = r.jobs?.length || 0;
          DT.toast(n ? `已改选，后续 ${n} 段按原提示词排进了队列` : after.length ? `已改选，后续 ${after.length} 段需要重新衍生` : "已设为正片");
        });
      }
      DT.history.push(`改选第 ${M.no(s, g)} 段的正片`);
      const hit = M.setCover(s, g, cid);
      DT.pop.close();
      refresh();
      if (regen && hit.length) { hit.forEach((x) => DT.editor.generate("draft", x.id, null, { silent: true })); DT.toast(`已改选，后续 ${hit.length} 段已排进队列`, { undo: true }); }
      else DT.toast(hit.length ? `已改选，后续 ${hit.length} 段需要重新衍生` : "已设为正片", { undo: true });
    };
    if (!after.length) return apply(false);
    if (DT.data.prefs.autoRegen) return apply(true);
    const a = M.no(s, after[0]), b = M.no(s, after[after.length - 1]);
    const range = a === b ? `第 ${a} 段` : `第 ${a}–${b} 段`;
    const body = h(`<div><p class="dlg-text">${range}接在当前正片后面。改选后它们会保留在旧分支上，这条线需要从第 ${a} 段重新衍生。</p>
      <label class="check"><input type="checkbox" name="always"><span>不再询问，总是重新生成后续</span></label></div>`);
    DT.dialog.open({ title: `改选第 ${M.no(s, g)} 段的正片？`, icon: "pi-exclamation-triangle", tone: "warn", body, width: 460, buttons: [
      { label: `改选并重新生成后续 ${after.length} 段`, kind: "primary", risky: true, run: () => { if (body.querySelector("[name=always]").checked) DT.data.prefs.autoRegen = true; apply(true); } },
      { label: "只改选", default: true, run: () => apply(false) },
      { label: "取消" },
    ] });
  }

  async function deleteCard(g, cid) {
    const s = S(), c = M.card(s, cid);
    if(!c||c.seg!==g.id)return;
    if (c.virtual) { DT.toast(c.pending ? "这张卡还在生成，先在队列里取消" : "这是一次失败的生成记录，在队列里清除"); return; }
    const reason=deleteReason(s,g,c);
    if(reason)return DT.toast(reason);
    const i=M.takeNo(s,c)-1;
    const label=i<0?"历史版本 "+c.id:"V"+(i+1);
    const ok=await DT.confirm({title:"删除第 "+M.no(s,g)+" 段 · "+label+"？",body:"将同时删除此版本的视频和 latent，不能撤销。",ok:"删除版本",danger:true});
    if(!ok)return;
    if(S()!==s||M.seg(s,g.id)!==g||M.card(s,cid)!==c||deleteReason(s,g,c))return DT.toast("版本状态已变化，未删除");
    const repaint=()=>{
      if(S()!==s)return;
      DT.pop.close();if(ui.inspect===cid)ui.inspect=null;refresh();
      if(ui.view!=="edit")DT.views.open(ui.view);
    };
    if (DT.live) {
      const r = await DT.sync.deleteCard(cid);
      if (!r) return;
      repaint();
      DT.toast("已删除卡片");
      return;
    }
    DT.history.push("删除卡片");
    s.cards = s.cards.filter((x) => x.id !== cid);

    repaint();
    DT.toast("已删除卡片");
  }

  // ---------- inspector (§5.8) ----------
  // Browser-only store mode ZIP. Video streams are already compressed.
  const crcTable=Uint32Array.from({length:256},(_,n)=>{
    for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
    return n>>>0;
  });
  const le=(...fields)=>{
    const buf=new Uint8Array(fields.reduce((n,[size])=>n+size,0)), view=new DataView(buf.buffer);
    let p=0;
    for(const [size,v] of fields){
      if(size===8)view.setBigUint64(p,BigInt(v),true);
      else if(size===4)view.setUint32(p,v,true);
      else view.setUint16(p,v,true);
      p+=size;
    }
    return buf;
  };
  const word=v=>[2,v], long=v=>[4,v], wide=v=>[8,v];
  const limit32=0xffffffff;
  async function storeZip(files,write,signal,notify){
    let pos=0;
    const emit=async data=>{signal.throwIfAborted();await write(data);pos+=data.byteLength;};
    const entries=[], now=new Date();
    const date=((now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
    const time=(now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1);
    const nameBytes=new TextEncoder();
    for(const [i,file] of files.entries()){
      signal.throwIfAborted();
      notify(i,pos);
      const res=await fetch(file.url,{signal,cache:"no-store"});
      const range=/^bytes 0-(\d+)\/(\d+)$/.exec(res.headers.get("content-range")||"");
      if(!res.ok||(res.status===206&&(!range||Number(range[1])+1!==Number(range[2])))||!res.body||/^(text\/|application\/json)/i.test(res.headers.get("content-type")||""))
        throw Error("无法读取视频（HTTP "+res.status+"）");
      const size=res.headers.has("content-encoding")?null:res.headers.get("content-length");
      const large=size===null||Number(size)>=limit32, start=pos;
      const name=nameBytes.encode(file.name);
      const common=[word(large||start>=limit32?45:20),word(0x808),word(0),word(time),word(date)];
      const extra=large?le(word(1),word(16),wide(0),wide(0)):new Uint8Array();
      const z=long(large?limit32:0);
      await emit(le(long(0x04034b50),...common,long(0),z,z,word(name.length),word(extra.length)));
      await emit(name);if(extra.length)await emit(extra);
      let crc=-1, bytes=0;
      const reader=res.body.getReader();
      try{
        while(true){
          const {value,done}=await reader.read();if(done)break;
          for(let k=0;k<value.length;k++)crc=(crc>>>8)^crcTable[(crc^value[k])&255];
          bytes+=value.length;
          await emit(value);notify(i,pos);
        }
      }finally{reader.releaseLock();}
      if(!bytes||(size!==null&&Number(size)!==bytes)||(res.status===206&&Number(range[2])!==bytes))throw Error("视频为空或长度不符");
      crc=(crc^-1)>>>0;
      const len=large?wide(bytes):long(bytes);
      await emit(le(long(0x08074b50),long(crc),len,len));
      entries.push({name,common,crc,bytes,large,start});
    }
    const offset=pos;
    for(const {name,common,crc,bytes,large,start} of entries){
      const fields=large?[wide(bytes),wide(bytes)]:[];
      if(start>=limit32)fields.push(wide(start));
      const extra=fields.length?le(word(1),word(fields.length*8),...fields):new Uint8Array();
      const len=long(large?limit32:bytes);
      await emit(le(long(0x02014b50),word(45),...common,long(crc),len,len,word(name.length),word(extra.length),
        word(0),word(0),word(0),long(0),long(Math.min(start,limit32))));
      await emit(name);if(extra.length)await emit(extra);
    }
    const length=pos-offset,n=entries.length;
    if(offset>=limit32||length>=limit32||n>=65535||entries.some(x=>x.large)){
      const end=pos;
      await emit(le(long(0x06064b50),wide(44),word(45),word(45),long(0),long(0),wide(n),wide(n),wide(length),wide(offset)));
      await emit(le(long(0x07064b50),long(0),wide(end),long(1)));
    }
    const count=word(Math.min(n,65535));
    await emit(le(long(0x06054b50),word(0),word(0),count,count,long(Math.min(length,limit32)),long(Math.min(offset,limit32)),word(0)));
  }
  const cleanPart=v=>Array.from(String(v||"未命名").replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").trim()).slice(0,42).join("")||"未命名";
  function clipFile(s,g,c){
    const no=String(M.no(s,g)).padStart(3,"0"), title=no+"_"+cleanPart(M.segmentTitle(g));
    if(!c||c.virtual)return {name:title,reason:DT.sync.recoveryCard(c)?DT.sync.recoveryLabel(DT.sync.recoveryCard(c)):c?.pending?"生成中":"未选正片"};
    const index=M.takeNo(s,c)-1;
    const version=index<0?"旧分支"+(M.offLine(s,g).indexOf(c)+1):"v"+(index+1);
    const stage=c.single?"单采":c.stage==="draft"?"草稿":"精修";
    const name=title+"_"+version+"_"+stage;
    if(!c.video||c.missing)return {name,reason:c.missing?"文件缺失":"无视频地址"};
    try{
      const u=new URL(c.video,location.href);
      if(DT.live ? u.origin!==location.origin||!/^https?:$/.test(u.protocol) : !/^(blob|data|https?):$/.test(u.protocol))throw Error();
      const ext=(u.searchParams.get("filename")||u.pathname).match(/\.(webm|mkv|mov|mp4|m4v)$/i)?.[0]||".mp4";
      return {name:name+ext,url:u.href};
    }catch{return {name,reason:"视频地址不可用"};}
  }
  function downloadLink(url,name){
    const a=document.createElement("a");a.href=url;a.download=name;
    document.body.append(a);a.click();a.remove();
  }
  const sizeLabel=n=>n<1048576?Math.ceil(n/1024)+" KB":(n/1048576).toFixed(1)+" MB";
  function packClips(s,routes=null){
    const native=typeof window.showSaveFilePicker==="function"&&DT.live;
    const cap=256*1024*1024;
    const body=h(`<div class="clip-pack">
      <div class="seg"><button data-scope="final">精修正片</button><button data-scope="line">正片含草稿</button><button data-scope="all">全部版本</button></div>
      <p class="t3 pack-help"></p>
      <div class="pack-top"><label><input type="checkbox" data-all> 全选</label><span data-count></span></div>
      <div class="pack-list"></div>
      <div class="t3" role="status"></div><progress hidden></progress>
      <div class="pack-foot"><button class="btn" data-stop>关闭</button>
      <button class="btn is-primary" data-go><i class="pi pi-download"></i> 下载 ZIP</button></div>
    </div>`);
    if(routes){
      body.classList.add("route-pack");
      body.querySelector(".seg").replaceWith(h('<div class="branch-switches" role="group" aria-label="选择导出路线"></div>'));
    }
    const groups=[];
    const find=sel=>body.querySelector(sel),list=find(".pack-list"),go=find("[data-go]"),stop=find("[data-stop]");
    const status=find("[role=status]"),meter=find("progress"),all=find("[data-all]");
    let files=[], task=null, probe=null;
    const dialog=DT.dialog.open({resize:"pack",title:routes?"导出分支 ZIP":"剧集片段打包",sub:s.title,width:660,body,onClose:()=>{probe?.abort();task?.abort();}});
    const note=(DT.live?"":"演示样片 · ")+(native?"原视频直接写入 ZIP，不拼接。":"内存打包上限 256 MB，可分批下载。");
    function update(){
      const picked=files.filter(f=>f.checked),available=files.filter(f=>f.url).length;
      const known=picked.every(f=>f.size!=null),sum=picked.reduce((v,f)=>v+(f.size||0),0);
      all.checked=!!available&&picked.length===available;all.indeterminate=!!picked.length&&!all.checked;
      all.disabled=!available||!!task;
      for(const {box,rows,count} of groups){
        const available=rows.filter(f=>f.url).length,checked=rows.filter(f=>f.checked).length;
        box.disabled=!available||!!task;
        box.checked=!!available&&checked===available;
        box.indeterminate=!!checked&&checked<available;
        count.textContent=checked+" / "+available+" 项";
      }
      find("[data-count]").textContent="已选 "+picked.length+" / "+available+" · 跳过 "+(files.length-available)+" 项"+(known?" · "+sizeLabel(sum):" · 大小待确认");
      go.disabled=!!task||!picked.length||(!native&&sum>cap);
      if(!task)status.textContent=!native&&sum>cap?"超过内存上限，请减少勾选项。":note;
    }
    function show(scope){
      probe?.abort();probe=new AbortController();
      const {signal}=probe;
      body.querySelectorAll("[data-scope]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.scope===scope));
      find(".pack-help").textContent=scope==="all"?"包括备选和旧分支，每个版本取当前视频。":scope==="line"?"按剧集顺序，每段取选定版本，含草稿。":"每段只取选定的精修或单采正片，跳过草稿。";
      files=M.segments(s).flatMap(g=>{
        const c=M.cover(s,g);
        if(scope==="all"){
          const versions=M.allTakes(s,g).filter(v=>!v.virtual);
          if(versions.length)return versions.map(v=>clipFile(s,g,v));
        }
        const f=clipFile(s,g,c);
        if(scope==="final"&&c?.stage==="draft"&&!c.single&&f.url){delete f.url;f.reason="选定为草稿";}
        return [f];
      });
      if(routes){
        find(".pack-help").textContent="每条路线单独建目录，共用片段分别保留。包含草稿，缺片跳过，不改变正片。";
        files=routes.groups.flatMap(({title,rows},j)=>rows.map(({g,c})=>{
          const f=clipFile(s,g,c);
          if(c?.pending||c?.stage==="failed"){delete f.url;f.reason="暂不可用";}
          return {...f,group:j,folder:String(j+1).padStart(2,"0")+"_"+title};
        }));
      }
      list.replaceChildren();
      groups.length=0;
      let target=list;
      for(const f of files){
        if(routes&&!groups[f.group]){
          const section=h(`<section><label class="branch-head"><input type="checkbox" data-branch="${f.group}"><strong>${esc(routes.groups[f.group].title)}</strong><small></small></label><div></div></section>`);
          const head=section.querySelector("label");
          find(".branch-switches").append(head);
          section.prepend(h(`<strong class="folder-name"><i class="pi pi-folder"></i> ${esc(f.folder)}</strong>`));
          list.append(section);target=section.querySelector("div");
          const box=head.querySelector("input"),rows=[];
          groups[f.group]={box,rows,count:head.querySelector("small")};
          box.onchange=()=>{if(box.checked)list.scrollTop=section.offsetTop;for(const v of rows)if(v.url)v.checked=v.box.checked=box.checked;update();};
        }
        if(routes)groups[f.group].rows.push(f);
        f.checked=!!f.url&&(!routes||routes.selected===f.group);
        const row=h(`<label><input type="checkbox" ${f.checked?"checked":f.url?"":"disabled"}><span>${esc(f.name)}</span><small></small></label>`);
        f.box=row.querySelector("input");f.box.onchange=()=>{f.checked=f.box.checked;update();};
        f.info=row.querySelector("small");f.info.textContent=f.reason||"—";target.append(row);
      }
      list.scrollTop=routes?(list.children[routes.selected]?.offsetTop||0):0;update();
      const pending=files.filter(f=>f.url);
      async function inspect(){
        while(pending.length&&!signal.aborted){
          const f=pending.shift();
          try{
            const local=f.url.startsWith("blob:");
            const res=await fetch(f.url,{method:local?"GET":"HEAD",signal});
            if(local)await res.body?.cancel();
            if(signal.aborted)return;
            const n=Number(res.headers.get("content-length"));
            if(res.ok&&n>0){f.size=n;f.info.textContent=sizeLabel(n);}
            else if([404,410].includes(res.status)){f.checked=false;f.box.checked=false;f.box.disabled=true;f.url=null;f.info.textContent="文件缺失";}
            update();
          }catch{/* HEAD may be unsupported. Check again during the actual read. */}
        }
      }
      inspect();inspect();
    }
    all.onchange=()=>{for(const f of files)if(f.url)f.checked=f.box.checked=all.checked;update();};
    body.querySelectorAll("[data-scope]").forEach(b=>b.onclick=()=>show(b.dataset.scope));
    stop.onclick=()=>task?task.abort():dialog.close();
    go.onclick=async()=>{
      if(task)return;
      const order=new Map();
      const chosen=files.filter(f=>f.checked).map(f=>{
        if(!routes)return f;
        const n=(order.get(f.group)||0)+1;order.set(f.group,n);
        return {...f,name:f.folder+"/"+String(n).padStart(3,"0")+"_段"+f.name};
      });if(!chosen.length)return;
      const filename=cleanPart(s.title)+(routes?"_分支.zip":"_片段.zip");
      task=new AbortController();probe.abort();
      const {signal}=task;
      let stream=null,total=0,current="",msg="",last=0;
      const chunks=[];
      body.querySelectorAll("input,button:not([data-stop])").forEach(x=>x.disabled=true);
      stop.textContent="取消打包";meter.hidden=false;meter.max=chosen.length;meter.value=0;
      try{
        if(native){
          const file=await window.showSaveFilePicker({suggestedName:filename,types:[{description:"ZIP 压缩包",accept:{"application/zip":[".zip"]}}]});
          signal.throwIfAborted();stream=await file.createWritable();
        }
        await storeZip(chosen,async bytes=>{
          if(stream)return stream.write(bytes);
          total+=bytes.length;if(total>cap)throw Error("超过 256 MB，请分批下载");
          chunks.push(bytes.slice());
        },signal,(i,bytes)=>{
          if(current===chosen[i].name&&performance.now()-last<100)return;
          last=performance.now();current=chosen[i].name;meter.value=i;
          status.textContent=(i+1)+"/"+chosen.length+" · "+sizeLabel(bytes)+" · "+current;
        });
        signal.throwIfAborted();stop.disabled=true;
        if(stream){await stream.close();stream=null;msg="已保存 "+chosen.length+" 个原片";}
        else{
          const url=URL.createObjectURL(new Blob(chunks,{type:"application/zip"}));
          downloadLink(url,filename);setTimeout(()=>URL.revokeObjectURL(url),60000);
          msg="已发起下载，共 "+chosen.length+" 个原片"+(routes?" · 从浏览器下载记录打开所在目录":"");
        }
      }catch(e){
        const cancelled=signal.aborted||e.name==="AbortError";
        task.abort();if(stream)await stream.abort().catch(()=>{});
        msg=cancelled?"已取消打包":"打包失败 · "+current+" "+e.message+"。可取消勾选后重试。";
      }finally{
        chunks.length=0;task=null;meter.hidden=true;
        body.querySelectorAll("button").forEach(x=>x.disabled=false);
        for(const f of files)f.box.disabled=!f.url;
        stop.textContent="关闭";update();status.textContent=msg;
      }
    };
    show(routes?"line":"final");
  }




  function versionKey(s,g,id) {
    return "dt.version.favorite."+JSON.stringify([s.id,g.id,id]);
  }
  function isFavorite(s,g,id) {
    try { return localStorage.getItem(versionKey(s,g,id))==="1"; }
    catch { return false; }
  }
  function canAdopt(v) {
    return v && !v.virtual && !v.pending && !v.missing && v.stage!=="failed";
  }
  function favoriteLabel(i,on) {
    return (on?"取消收藏":"收藏")+" V"+(i+1)+"（本浏览器）";
  }
  function markVersion(btn,s=S(),g=cur(),id=btn.dataset.favoriteId) {
    const list=M.allTakes(s,g),i=list.findIndex(v=>v.id===id);
    if(i<0 || !canAdopt(list[i])) return;
    const on=!isFavorite(s,g,id);
    try {
      if(on) localStorage.setItem(versionKey(s,g,id),"1");
      else localStorage.removeItem(versionKey(s,g,id));
    } catch { DT.toast("浏览器无法保存收藏"); return; }
    if(!btn) return DT.toast(on?"已收藏版本":"已取消收藏");
    btn.setAttribute("aria-pressed",String(on));
    btn.title=favoriteLabel(M.takeNo(s,list[i])-1,on);
    btn.setAttribute("aria-label",btn.title);
    btn.firstElementChild.className=on?"pi pi-star-fill":"pi pi-star";
    btn.closest(".quick-versions").querySelector("[data-fav-total]").textContent=list.filter(v=>isFavorite(s,g,v.id)).length;
  }

  function abSources(s,g) {
    return M.allTakes(s,g).flatMap((v,i)=>{
      if(!canAdopt(v)||!v.video) return [];
      const short="V"+M.takeNo(s,v);
      return [{id:v.id,label:short+" · "+(v.stage==="final"?"精修":"草稿")+(v.id===g.cover?" · 正片":""),short,src:v.video,poster:DT.u.img(v)}];
    });
  }
  function abPair(s,g,c,sources) {
    const ids=sources.map(x=>x.id);
    const old=ui.ab;
    if(old && old.series===s.id && old.seg===g.id && old.left!==old.right && ids.includes(old.left)&&ids.includes(old.right))return old;
    const left=ids.includes(g.cover)?g.cover:ids.includes(c.id)?c.id:ids[0];
    const right=ids.includes(c.id)&&c.id!==left?c.id:ids.find(id=>id!==left&&isFavorite(s,g,id))||ids.find(id=>id!==left);
    return {series:s.id,seg:g.id,left,right};
  }
  function showAB(pair) {
    document.querySelectorAll("#insp [data-version-id]").forEach(btn=>{
      const id=btn.dataset.versionId;
      const side=id===pair.left?"A":id===pair.right?"B":"";
      btn.dataset.ab=side;
      btn.querySelector(".ab-mark").textContent=side;
      btn.setAttribute("aria-label",btn.dataset.baseLabel+(side?" · "+side:""));
    });
  }
  function refineSizeHint(s, g, c, parent) {
    if (c.stage !== "draft" || c.pending || c.imported) return "";
    const valid = a => Array.isArray(a) && a.length === 2 && a.every(n => Number.isInteger(n) && n > 0);
    const scale = Number(M.settings(s,g).upscale);
    if (!valid(c.size1) || !Number.isFinite(scale) || scale <= 0) return "";
    const target = c.size1.map(n => M.snap(n * scale)).join("×");
    const previous = valid(parent?.size2) && parent.size2.join("×");
    const label = s.rules?.picture ? "全剧倍率" : "倍率";
    const hint = `<div class="ir-kv" data-refine-size><span>预计精修</span><span>${c.size1.join("×")} · ${label} ${scale}× → ${target}</span></div>`;
    return previous && previous !== target ? hint + `<div class="notice" data-size-conflict><i class="pi pi-exclamation-triangle"></i><div>上游精修为 ${previous}，与预计尺寸不一致。请核对${s.rules?.picture ? "全剧生成设置中的" : ""}精修倍率。</div></div>` : hint;
  }

  function renderingJob(s,g,v) {
    if(!v?.pending || g.job!=="running" || DT.sync.recoveryCard(v))return null;
    return DT.data.jobs.find(j=>j.series===s.id && j.seg===g.id && (j.raw?.state??j.state)==="running" &&
      (v.virtual ? j.id===v.jobId : j.raw?.action==="refine" && (j.raw.refine_take||g.cover)===v.id));
  }
  function returnLive(){
    ui.inspect=ui.previewDuringRun=null;
    ui.pmode="play";ui.ab=null;
    renderInspector();
  }
  function draftControls(s,g,c) {
    if (!c) {
      const job=DT.data.jobs.find(j=>j.series===s.id && j.seg===g.id && j.raw?.action==="refine" &&
        ["waiting","queued","submitting","running"].includes(j.raw.state));
      c=job ? M.card(s,job.raw.refine_take||g.cover) : M.allTakes(s,g).find(v=>v.pending && !v.virtual && v.stage==="draft");
    }
    if (!c) return "";
    const firstDraft = c.stage === "draft";
    const draftOwner = firstDraft ? c : M.card(s,c.draftOrigin);
    const draftPlayable = firstDraft ? c.video : c.draftVideo;
    const refining = c.pending || (g.job && DT.data.jobs.some(j => j.series===s.id && j.seg===g.id &&
      j.raw?.refine_again && j.raw.refine_take===c.id && ["waiting","queued","running","submitting"].includes(j.raw.state)));
    const draftAction = DT.sync.recoveryCard(c) ? "待核对" : refining ? (g.job==="queued"?"已排队":"精修中…") : firstDraft?"精修":"精修为新版";
    return (firstDraft || (c.canRefineAgain && c.stage==="final")) && !c.missing ? `<div class="source-draft" data-source-id="${esc(c.id)}">
        <strong>${firstDraft?"当前草稿":"来源草稿"}${draftOwner?" · V"+M.takeNo(s,draftOwner):""}</strong>
        <div class="draft-preview-group">
          ${!draftPlayable && c.draftSkipped && c.canRefineAgain ? '<button class="btn sm" data-cact="draft-tiny">快速预览</button>' : `<button class="btn sm" data-cact="draft-play" ${draftPlayable?"":`disabled title="${c.draftSkipped?"草稿未解码，仍可精修为新版":"暂无草稿视频"}" aria-label="预览草稿，${c.draftSkipped?"未解码":"暂无视频"}"`}><i class="pi pi-play"></i>预览草稿</button>`}
          <span class="t3">${draftPlayable?"可播放":c.draftSkipped?"未解码":"无视频"}</span>
        </div>
        <button class="btn sm draft-submit ${firstDraft?"is-primary":""}" data-cact="${firstDraft?"refine":"draft-refine"}" ${g.job||c.pending||c.imported||!M.stack(s,g).includes(c)?"disabled":""} data-tip="${firstDraft?"精修当前草稿":"复用一采，另存精修版本"}"><i class="pi pi-sparkles"></i>${draftAction}</button>
      </div>`:"";
  }

  function versionStrip(s,g,c) {
    const list = M.allTakes(s,g);
    if (!list.length && !c) return "";
    const main = list.findIndex(v=>v.id===g.cover);
    const current = list.findIndex(v=>v.id===c?.id);
    const available=current>=0 && !g.job && canAdopt(c) && main!==current;
    const historic=available && !M.stack(s,g).includes(c);
    const affected=available?M.downstream(s,g).length:0;
    const auto=affected && DT.data.prefs.autoRegen;
    const viewing = !c && g.job==="running" ? "实时预览" : current>=0 ? "查看 V"+M.takeNo(s,c) : c ? "查看旧分支" : "待选择";
    return `<section class="quick-versions" data-segment="${esc(g.id)}">
      <header><strong>本段全部 · ${list.length} 版</strong>
      ${g.job==="running" && c ? '<button class="btn sm" data-act="return-live"><i class="pi pi-video"></i> 返回实时预览</button>' :
      `<button class="btn sm" data-act="back-cover" ${main<0||main===current?"disabled":""}>${main<0?"暂无正片":(main===current?"✓ 正片":"回到正片")+" V"+M.takeNo(s,list[main])}</button>`}</header>
      <div class="version-track" role="group" aria-label="切换查看版本">${list.map((v,i)=>{
        const running=renderingJob(s,g,v);
        const waiting=v.pending&&!running&&!DT.sync.recoveryCard(v);
        const failed=v.stage==="failed" && v.jobId;
        const stage=DT.sync.recoveryCard(v)?DT.sync.recoveryLabel(DT.sync.recoveryCard(v)):failed?"查看错误":waiting?"排队中":v.pending?"生成中":v.virtual||v.missing||v.stage==="failed"?"不可用":v.stage==="final"?"精修":"草稿";
        const label=running?"查看实时预览":waiting?"查看排队状态":"V"+M.takeNo(s,v)+" "+stage+(i===main?" 正片":"");
        const on=isFavorite(s,g,v.id);
        return `<div class="version-cell"><button data-base-label="${label}" data-version-index="${i}" data-version-id="${esc(v.id)}" aria-label="${label}" aria-pressed="${running?!c:i===current}" ${running?`data-render-job="${esc(running.id)}"`:waiting?"data-waiting":failed?`data-job-error="${esc(v.jobId)}"`:v.virtual||v.pending?"disabled":""}>
          <span class="version-thumb"><em class="ab-mark"></em>${running?`<i class="pi pi-video"></i><img hidden alt="" data-render-frame><i class="render-progress"></i>`:v.img?`<img src="${esc(DT.u.img(v))}" alt="">`:'<i class="pi pi-video"></i>'}
          ${i===main?'<b>正片</b>':""}</span><span>${v.virtual&&v.pending?"":"V"+M.takeNo(s,v)+" · "}${stage}${!v.virtual && !M.stack(s,g).includes(v) ? " · 旧" : ""}</span></button>
          <button class="version-star" data-favorite-id="${esc(v.id)}" aria-pressed="${on}" title="${favoriteLabel(M.takeNo(s,v)-1,on)}" aria-label="${favoriteLabel(M.takeNo(s,v)-1,on)}" ${canAdopt(v)?"":"disabled"}><i class="pi ${on?"pi-star-fill":"pi-star"}"></i></button></div>`;
      }).join("")}</div>
      <footer><strong aria-live="polite">${viewing}</strong><span title="仅保存在本浏览器">收藏 <b data-fav-total>${list.filter(v=>isFavorite(s,g,v.id)).length}</b></span>
        <button class="btn sm ${available?"is-primary":""}" data-adopt-id="${esc(c?.id||"")}" ${available?"":"disabled"}>
          ${historic?"采纳历史版本…":available?(auto?"采纳 V"+M.takeNo(s,c)+" 并重生成 "+affected+" 段":affected?"采纳 V"+M.takeNo(s,c)+"…":"采纳 V"+M.takeNo(s,c)):current>=0&&main===current?"✓ 已采纳":current<0?"请选择版本":"暂不可采纳"}</button></footer>
    </section>`;
  }

  function inspectVersion(id) {
    const g=cur(), list=M.allTakes(S(),g);
    const v=list.find(item=>item.id===id);
    if(renderingJob(S(),g,v))return returnLive();
    if(v?.pending&&!DT.sync.recoveryCard(v))return DT.toast("排队中，开始生成后可查看实时预览");
    if (!v || v.virtual || v.pending) return;
    const active=$('#insp [data-version-id][aria-pressed="true"]');
    const start=active?.getBoundingClientRect().left;
    if(ui.pmode==="ab" && ui.ab && canAdopt(v) && v.video) {
      if(v.id===ui.ab.left) ui.ab.left=ui.ab.right;
      ui.ab.right=v.id;
    }
    ui.inspect=v.id===g.cover && g.job!=="running" ? null : v.id;
    if (g.job==="running") ui.previewDuringRun = g.id;
    renderInspector();
    const next=$('#insp [data-version-id][aria-pressed="true"]');
    if (next && start!=null && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const dx=start-next.getBoundingClientRect().left;
      if (dx) next.animate([{transform:"translateX("+dx+"px)"},{transform:"translateX(0)"}],
        {duration:200,easing:"ease-out",pseudoElement:"::after"});
    }
  }

  document.addEventListener("keydown", e => {
    const b = e.target.closest?.("#insp [data-version-index]");
    if (!b || b.hasAttribute("data-job-error") || !["ArrowLeft","ArrowRight"].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault(); e.stopPropagation();
    const items = [...b.closest(".version-track").querySelectorAll("[data-version-id]:enabled:not([data-job-error])")];
    items[items.indexOf(b)+(e.key==="ArrowRight"?1:-1)]?.click();
  },true);

  function pinnedVersion(s,g) {
    if (!g || s !== S() || cur()?.id !== g.id || ui.previewDuringRun !== g.id) return null;
    const card = M.card(s,ui.inspect);
    return card?.seg === g.id && card.video && !card.virtual && !card.missing ? card : null;
  }

  function renderInspector(passive = false) {
    const previous=document.activeElement?.closest?.("#insp .quick-versions");
    drawInspector(passive === true);
    const next=$('#insp [data-version-id][aria-pressed="true"]');
    if (!next) return;
    const row=next.closest(".version-track");
    row.scrollLeft=next.getBoundingClientRect().left-row.getBoundingClientRect().left-(row.clientWidth-next.offsetWidth)/2;
    if (previous?.dataset.segment===cur()?.id) next.focus({preventScroll:true});
  }

  function drawInspector(passive) {
    const s = S(), g = cur(), el = $("#insp");
    if (!el || !g) return;
    resetSideFoldBeforeRender("right", el);
    const player = el.querySelector("#inspPlayer");
    const video = player?.querySelector(".player video");
    const sameSegment = video && player.dataset.series === s.id && player.dataset.segment === g.id;
    // A background job can change the cover while the viewer is playing or parked on a frame.
    if (passive && sameSegment && (!video.paused || video.currentTime > 0 || video.seeking)) {
      const viewed = M.card(s,el.dataset.card);
      if (viewed?.seg === g.id && viewed.video === player.dataset.source && !viewed.virtual && !viewed.missing &&
          (g.job === "running" || g.cover !== viewed.id)) {
        ui.inspect = viewed.id;
        ui.previewDuringRun = g.id;
      }
    }
    const pinned = pinnedVersion(s,g);
    if (ui.previewDuringRun && !pinned) ui.inspect = ui.previewDuringRun = null;
    const st0 = M.status(s, g);
    const showLive = st0 === "running" && !ui.inspect;
    const inspected=(curS=s,curG=g)=>{ const curC=M.card(curS,ui.inspect); return (curC && curC.seg===curG.id ? curC : null) || M.cover(curS,curG) || M.allTakes(curS,curG).filter(canAdopt).at(-1) || M.allTakes(curS,curG).find(v=>!v.virtual) || null; };
    const c = showLive ? null : inspected();
    const keep = sameSegment && ui.pmode !== "compare" && ui.pmode !== "ab" &&
      c?.video && !c.virtual && !c.missing && el.dataset.card === c.id &&
      player.dataset.source === c.video && !video.error;
    if (!keep) el.querySelectorAll(".player").forEach(p => p._player?.destroy());
    el.querySelectorAll(".vc").forEach(v => v._compare?.destroy());
    clearLive(el.querySelector("#livePanel"));
    const options=c?.video?abSources(s,g):[];
    const readyAB=options.length>=2 && options.some(x=>x.id===c?.id);
    if(ui.pmode==="ab" && (!readyAB || (ui.ab && (ui.ab.seg!==g.id||ui.ab.series!==s.id)))) {
      ui.pmode="play";ui.ab=null;
    }
    const ab=ui.pmode==="ab";
    const head = `<div class="insp-h"><span class="t2">检查器</span><button class="btn sm is-ghost" data-act="clip-pack"><i class="pi pi-folder"></i> 片段 ZIP</button>
      <button class="icon-btn" data-collapse="right" data-tip="收起检查器" aria-label="收起检查器" data-kbd="Alt+]" aria-expanded="true" aria-controls="inspBody"><i class="pi pi-angle-double-right" aria-hidden="true"></i></button></div>`;
    const rail = `<div class="insp-rail"><button class="icon-btn" data-collapse="right" data-tip="展开检查器" aria-label="展开检查器" data-kbd="Alt+]" aria-expanded="false" aria-controls="inspBody"><i class="pi pi-angle-double-left" aria-hidden="true"></i></button>
      ${c && c.img ? `<img class="rail-thumb" src="${DT.u.img(c)}" alt="" data-tip="正片">` : ""}</div>`;
    if (!c) {
      const st = st0;
      // Empty states always offer the next step (§4.9).
      el.innerHTML = `${head}<div class="insp-body" id="inspBody">${versionStrip(s,g,c)}${draftControls(s,g,null)}<div class="insp-empty">
        ${st === "running" ? (DT.live ? `<div class="live" id="livePanel"></div>` : `<i class="pi pi-spinner pi-spin"></i><p>正在生成 · 精修阶段 42%</p><div class="bar"><i style="width:42%"></i></div>`)
          : DT.sync.recovery(s,g) ? `<i class="pi pi-question-circle"></i><p>${DT.sync.recoveryLabel(DT.sync.recovery(s,g))}</p>`
          : st === "queued" ? `<i class="pi pi-clock"></i><p>排队中，等上一段完成后开始</p>`
          : st === "failed" ? failHtml(s, g)
          : st === "rederive" ? `<i class="pi pi-sitemap"></i><p>上一段换了正片，这一段的旧卡留在旧分支上</p><div class="row-btns"><button class="btn is-primary" data-act="draft-here">重新出草稿</button><button class="btn" data-act="board">在总览查看</button></div>`
          : st === "blocked" ? `<i class="pi pi-ban"></i><p>前一段成功之后，这一段才能接着生成</p>`
          : `<i class="pi pi-image"></i><p>还没有版本</p>${g.prompt.trim() ? `<button class="btn is-primary" data-act="draft-here"><i class="pi pi-image"></i>出草稿</button>` : `<p class="t3">先在编辑区写好提示词</p>`}`}</div></div>${rail}`;
      if (st === "running") paintLive();
      return;
    }
    if (c.virtual) { el.innerHTML = `${head}<div class="insp-body" id="inspBody">${versionStrip(s,g,c)}${draftControls(s,g,null)}<div class="insp-empty">${c.pending ? `<i class="pi pi-clock"></i><p>这张卡还在生成</p>` : failHtml(s, g)}</div></div>${rail}`; el.dataset.card = ""; return; }
    if (DT.live && !c._rec && !c.missing) {
      if (!c._recError) {
        if (!keep) el.innerHTML = `${head}<div class="insp-body" id="inspBody">${versionStrip(s,g,c)}<div class="insp-player"><div class="skel" style="aspect-ratio:${c.size1 ? `${c.size1[1]}/${c.size1[0]}` : "9/16"}"></div></div><div class="skel skel-line"></div><div class="skel skel-block"></div></div>${rail}`;
        if (!keep) el.dataset.card = "";
        const want = c.id;
        DT.sync.ensureRecord(c).then(() => { if ($("#insp") && cur()?.id===g.id && inspected(S(), cur())?.id === want) renderInspector(); });
        return;
      }
    }
    const idx = M.takeNo(s,c)-1, cover = c.id === g.cover;
    const history = c.history || {}, source = history.source || c.parent;
    const pc = source && M.card(s, source), ps = pc && M.seg(s, pc.seg);
    const parentIndex = ps ? M.takeNo(s,pc)-1 : -1;
    const upstream=M.parentSeg(s,g), upstreamCover=upstream && M.cover(s,upstream);
    // Followers, de-duplicated per segment: “第 3 段（4 张卡）”.
    const kidMap = new Map();
    M.children(s, c.id).forEach((k) => { const ks = M.seg(s, k.seg); if (ks) kidMap.set(ks, (kidMap.get(ks) || 0) + 1); });
    const lib = DT.data.library, z = M.size(M.settings(s, g));
    // Only a record that was actually read can differ from the editor (R2.1).
    const known = !DT.live || c._rec;
    const diffP = known && c.prompt !== g.prompt;
    const diffR = known && JSON.stringify(c.refs) !== JSON.stringify(g.refs);
    const wf = DT.data.workflows.find((w) => w.id === c.workflow);
    const refRow = (kind, ic, name) => {
      const rows = c.refs[kind];
      if (!rows.length) return "";
      return `<div class="ir-row"><span class="ir-k"><i class="pi ${ic}"></i>${name}</span><div class="ir-items">${rows.map((r, i) => {
        const it = lib[kind].find((x) => x.id === r.id);
        const row = history.inputs?.[kind + "s"]?.[i];
        const label = (kind === "image" ? "P" : kind === "video" ? "V" : "音频 ") + (row?.number ?? i + 1);
        const missing = row?.available === false || !it;
        const title = row?.name || row?.filename || row?.file?.filename || it?.name || "未知素材";
        const media = kind === "image" ? `<img src="${it ? it.src : ""}" alt="">` : kind === "video" ? `<img src="${it ? it.poster : ""}" alt="">` : `<i class="pi pi-volume-up"></i>`;
        const extra = kind === "audio" ? (r.end == null && !r.start ? "整段" : `${r.start}–${r.end ?? "结尾"} 秒`)
          : kind === "video" ? (r.audio ? "原声开启" : "原声关闭") : "";
        const info = [title, r.purpose, extra, row?.filename || row?.file?.filename, row?.note,
          missing && (row?.unavailable_reason || "文件失联")].filter(Boolean).join(" · ");
        return `<button class="ir-item" data-look-ref="${kind}:${esc(r.id)}" data-record-name="${esc(title)}" data-tip="${esc(info)}" ${missing ? "disabled" : ""}><span class="ir-media">${missing ? '<i class="pi pi-exclamation-triangle"></i>' : media}</span>
          <span class="ir-text"><code>${esc(label)}</code>${esc(title)}${missing ? " · 失联" : ""}</span></button>`;
      }).join("")}</div></div>`;
    };
    const turbo = c.turbo || (DT.live ? null : DT.views.turboOf(s));
    const glob = c.gloras || { first: [], second: [] };
    const loraRows = (turbo ? `<div class="ir-kv"><span>Turbo</span><span>${esc(M.loraName(turbo.lora))} ${turbo.strength}</span></div>` : "")
      + ["first", "second"].map((pass) => {
        const rows = [...glob[pass].map((l) => ({ ...l, g: true })), ...c.loras[pass]].filter((l) => !l.off);
        return rows.length ? `<div class="ir-kv"><span>${pass === "first" ? "一采" : "二采"} LoRA</span><span>${rows.map((l) => `${esc(M.loraName(l.lora))} ${l.strength}${l.g ? "（全局）" : ""}`).join("、")}</span></div>` : "";
      }).join("");
    const elapsed = (n) => {
      const sec = Math.round(n);
      return sec >= 60 ? `${Math.floor(sec / 60)} 分 ${sec % 60} 秒` : `${sec} 秒`;
    };
    const videoText = (phase, w, h) => {
      const v = DT.live ? c.videoStats?.[phase] : { width: w, height: h, frames: z.frames };
      if (!v) return "未读取到视频参数";
      const time = c.times?.[phase === "一采" ? "draft" : "refine"];
      return esc([`${v.width} × ${v.height}`, v.frames && `${v.frames_estimated ? "约 " : ""}${v.frames} 帧`,
        v.fps && `${+Number(v.fps).toFixed(3)} fps`, v.duration && `${+Number(v.duration).toFixed(3)} 秒`,
        time && `用时 ${elapsed(time)}`].filter(Boolean).join(" · "));
    };
    const single = c.single;
    const took = c.took ? elapsed(c.took) : "未记录";
    const seeds = history.seeds || {};
    const seedRow = (name, value) => `<div class="ir-kv"><span>${name}</span><span class="ir-seed"><span title="${esc(value)}">${shortSeed(value)}</span><button class="icon-btn sm" data-act="copy-seed" data-value="${esc(value)}" data-tip="复制完整种子"><i class="pi pi-copy"></i></button></span></div>`;
    const seedRows = seeds["二采"] != null && seeds["二采"] !== seeds["一采"]
      ? (seeds["一采"] != null ? seedRow("一采种子", seeds["一采"]) : "") + seedRow("二采种子", seeds["二采"])
      : seedRow("种子", c.seed);
    const kv = (key, value) => `<div class="ir-kv"><span>${key}</span><span>${esc(value)}</span></div>`;
    const execution = history.execution || {};
    const actual = ["一采", "二采"].map(phase => {
      const m = execution[phase];
      if (!m) return "";
      const params = [m.sampler, m.scheduler, m.steps != null && `${m.steps} 步`, m.model].filter(Boolean);
      const layers = Array.isArray(m.loras) ? m.loras.map(l => `${l.name} × ${l.strength}`) : [];
      return params.length || layers.length ? kv(phase, params.concat(layers).join(" · ")) : "";
    }).join("");
    const settingsText = setup => [setup.seconds && `${setup.seconds} 秒`, M.ratioLabel(setup.ratio, setup.orientation),
      setup.megapixels && `${setup.megapixels} MP`, setup.follow_reference && "跟随参考",
      setup.upscale && `放大 ${setup.upscale}×`].filter(Boolean).join(" · ");
    const requested = settingsText(c.gen || {});
    const submitted = Object.entries(c.submitted || {}).map(([k, v]) =>
      kv(({ draft: "一采提交", refine: "二采提交", full: "整次提交" })[k] || "提交",
        [`种子 ${v}`, settingsText(c.requested?.[k] || {})].filter(Boolean).join(" · "))).join("");
    const inputs = Object.entries(history.inputs || {}).flatMap(([kind, rows]) => rows.map(row => {
      const file = row.file || row;
      const loc = [file.subfolder, file.filename].filter(Boolean).join("/") || [row.project, row.segment_id].filter(Boolean).join("/");
      const mode = kind === "videos" ? (row.use_audio ? "原声开启" : "原声关闭") : kind === "audios"
        ? (row.duration ? `从 ${row.start || 0} 秒起，取 ${row.duration} 秒` : row.start ? `从 ${row.start} 秒到结尾` : "整段") : "";
      return kv(({ images: "P", videos: "V", audios: "音频 " })[kind] + row.number,
        [row.name, loc, mode, row.available === false && (row.unavailable_reason || "文件失联")].filter(Boolean).join(" · "));
    })).join("");
    const skipped = Object.values(history.skipped || {}).flat();
    const changes = history.comparison?.changes;
    const structure = history.digest ? kv("结构标识", history.digest.slice(0, 12)) : "";
    const compare = history.comparison ? kv("补二采", changes == null ? "旧草稿无结构记录，无法比较" : changes.join("；") || "结构一致") : "";
    const wfName = c.workflowName ? c.workflowName + (wf ? "" : "（模板不可用）") : wf?.name || "–";
    const lines = c.prompt.split("\n"), promptOpen = ui.openPrompt === c.id;
    const gLines = new Set(g.prompt.split("\n"));
    const promptHtml = lines.map((ln) => `<span class="pl${diffP && !gLines.has(ln) ? " is-diff" : ""}">${hlPrompt(ln) || " "}</span>`).join("\n");
    const recOpen = !!ui.recOpen;
    const markup = `${head}<div class="insp-body" id="inspBody">
      ${versionStrip(s,g,c)}
      ${draftControls(s,g,c)}
      <div class="clip-actions">${c.video ? `<div class="seg insp-mode" role="group" aria-label="预览方式"><button data-pmode="play" aria-pressed="${ui.pmode !== "compare" && !ab}"><i class="pi pi-play"></i>播放</button><button data-pmode="ab" aria-pressed="${ab}" ${readyAB?"":'disabled title="本段需要两个可播放版本"'}>快捷 A/B</button><button data-pmode="compare" aria-pressed="${ui.pmode === "compare"}"><i class="pi pi-arrows-h"></i>多来源</button></div>` : ""}
      <button class="btn sm" data-act="clip-download" ${clipFile(s,g,c).url?"":'disabled title="当前版本没有可下载视频"'}><i class="pi pi-download"></i> 下载${ab?" V"+(idx+1):"当前版本"}</button></div>
      <div class="insp-player" id="inspPlayer"></div>
      ${c.draftSkipped && !c.canRefineAgain ? `<div class="notice"><i class="pi pi-info-circle"></i><div><b>本次跳过了草稿解码</b><p>这张精修卡没有一采草稿视频；对比时只能选择其他版本或参考视频。</p></div></div>` : ""}
      ${c.missing ? `<div class="notice is-warn"><i class="pi pi-exclamation-triangle"></i><div><b>Clip Bin 里找不到这张卡</b><p>文件可能在 ComfyUI 里被删除了，导演台只保留了它的记录。</p></div></div>` : ""}
      ${c._recError ? `<div class="notice"><i class="pi pi-info-circle"></i><div><b>没读到这张卡的生成记录</b><p>${esc(c._recError)}</p><button class="btn sm" data-act="retry-record"><i class="pi pi-refresh"></i>重试</button></div></div>` : ""}
      <div class="insp-id"><h3>${idx >= 0 ? `版本 ${idx + 1}` : "旧分支"}</h3>
        <span class="tag${cover ? " is-cover" : ""}">${cover ? `<i class="pi pi-check"></i>正片` : !M.stack(s,g).includes(c) ? "历史版本" : "备选"}</span>
        <span class="tag is-${c.stage === "final" ? "final" : "draft"}">${c.stage === "final" ? "精修" : "草稿"}</span></div>
      <div class="ir-src">
        ${refineSizeHint(s,g,c,pc)}
        ${c.baseModel?`<div class="ir-kv"><span>${c.stage==="draft"?"精修沿用":"基础模型"}</span><span class="bm-name" data-tip="${esc(c.baseModel)}">${esc(DT.editor.modelLabel(c.baseModel))}</span></div>`:""}
        <div class="ir-kv"><span>实际上游</span>${ps ? `<button class="link" data-goseg="${esc(ps.id)}" data-source-card="${esc(pc.id)}">第 ${M.no(s, ps)} 段 · ${parentIndex >= 0 ? "版本 " + (parentIndex + 1) : "旧分支"} · ${esc(ps.title)}<i class="pi pi-angle-right"></i></button>` : `<span class="t2">${source ? "来源已失联 · " + esc(source) : "全新段落"}</span>`}</div>
        <div class="ir-kv"><span>当前上游</span><span class="t2">${upstream ? `第 ${M.no(s,upstream)} 段 · ${upstreamCover ? `版本 ${M.takeNo(s,upstreamCover)}` : "尚无正片"}` : "全新段落"}${!M.stack(s,g).includes(c)?" · 历史版本":""}</span>
        <button class="btn sm" data-act="new-version" ${g.job?"disabled":""}>生成新版本</button></div>
        <div class="ir-kv"><span>后续</span>${kidMap.size ? [...kidMap].map(([k, n]) => `<button class="link" data-goseg="${k.id}">第 ${M.no(s, k)} 段${n > 1 ? `（${n} 张卡）` : ""}<i class="pi pi-angle-right"></i></button>`).join("") : `<span class="t3">没有</span>`}</div></div>
      <section class="insp-sec"><div class="insp-sec-h"><h4>提示词</h4>${diffP ? `<span class="diff-tag">和当前编辑不同</span>` : ""}<span class="sep"></span>
          ${diffP ? `<button class="btn is-ghost sm" data-act="compare">对比</button>` : ""}${known ? `<button class="icon-btn sm" data-act="copy-prompt" data-tip="复制"><i class="pi pi-copy"></i></button>` : ""}</div>
        ${known ? `<pre id="inspPrompt" class="insp-prompt${promptOpen ? "" : " is-clamped"}">${promptHtml}</pre><button class="btn is-ghost sm insp-more" data-act="expand-prompt" aria-expanded="${promptOpen}" aria-controls="inspPrompt">${promptOpen ? "收起提示词" : "展开全部"}</button>` : `<p class="t3">${c.missing ? "卡片已不在 Clip Bin 里，提示词无法读取" : "生成记录还没读到"}</p>`}</section>
      <section class="insp-sec"><div class="insp-sec-h"><h4>出场</h4>${diffR ? `<span class="diff-tag">和当前编辑不同</span>` : ""}</div>
        ${refRow("image", "pi-image", "图片")}${refRow("audio", "pi-volume-up", "音频")}${refRow("video", "pi-video", "视频")}
        ${!c.refs.image.length && !c.refs.audio.length && !c.refs.video.length ? `<p class="t3">没有参考素材</p>` : ""}</section>
      <details class="insp-sec insp-rec" data-fold data-open="${recOpen}"${recOpen ? " open" : ""}><summary class="insp-sec-h"><i class="pi pi-angle-right"></i><h4>记录</h4><span class="t3">${ago(c.at)} · 种子 ${shortSeed(c.seed)}</span></summary>
        <div class="fold-body"${recOpen ? "" : " hidden inert"}><div class="ir-kvs">
        <div class="ir-kv"><span>生成</span><span>${c.at ? ago(c.at) : "–"} · 用时 ${took}</span></div>
        ${seedRows}
        ${single ? "" : `<div class="ir-kv"><span>草稿</span><span>${c.draftSkipped ? "已跳过解码" : videoText("一采", z.w, z.h)}</span></div>`}
        ${c.stage === "final" ? `<div class="ir-kv"><span>${single ? "成片" : "精修"}</span><span>${videoText(single ? "一采" : "二采", z.w2, z.h2)}</span></div>` : ""}
        ${kv("步数", `一采 ${execution["一采"]?.steps ?? c.steps[0]}` + (single || c.stage !== "final" ? "" : ` · 二采 ${execution["二采"]?.steps ?? c.steps[1]}`))}
        ${c.refSize?.megapixels != null ? `<div class="ir-kv"><span>参考图</span><span>${(+c.refSize.megapixels).toFixed(2)} MP${c.refSize.upscale ? " · 放大" : ""}（本段覆盖）</span></div>` : ""}
        <div class="ir-kv"><span>工作流</span><span>${esc(wfName)}</span></div>${structure}${compare}
        ${actual || requested ? `<details data-fold data-open="false"><summary>执行参数</summary><div class="fold-body ir-kvs" hidden>${requested ? kv("归档设置", requested) : ""}${actual}</div></details>` : ""}
        ${submitted || loraRows ? `<details data-fold data-open="false"><summary>提交参数</summary><div class="fold-body ir-kvs" hidden>${submitted}${loraRows}</div></details>` : ""}
        ${inputs || skipped.length ? `<details data-fold data-open="false"><summary>本次输入</summary><div class="fold-body ir-kvs" hidden>${inputs}${skipped.length ? kv("未出场", skipped.map(r => r.name || r.filename || r.segment_id).join("、")) : ""}</div></details>` : ""}
        </div></div></details>
      <div class="insp-acts">
        ${DT.sync.recoveryCard(c) ? DT.sync.recoveryLabel(DT.sync.recoveryCard(c)) : c.pending ? (g.job==="queued" ? `<span class="t3"><i class="pi pi-clock"></i> ${refineWait(s,DT.data.jobs.find(j=>j.series===s.id&&j.seg===g.id&&j.state==="waiting"))||"精修已排队"}</span>` : '<span class="t3"><i class="pi pi-spinner pi-spin"></i> 正在精修</span>') : !cover && !M.stack(s,g).includes(c) && canAdopt(c) ? `<button class="btn is-primary" data-cact="cover" ${g.job?"disabled":""}><i class="pi pi-check"></i>采纳历史版本…</button>` : ""}
        <button class="btn" data-cact="load" data-tip="把这张卡的提示词、出场、LoRA 和画面参数填回编辑区">用这张的参数</button>
        <button class="icon-btn" data-cact="more" data-tip="更多"><i class="pi pi-ellipsis-h"></i></button></div>
    </div>${rail}`;
    if (keep) {
      // Never detach the active video: moving it resets playback in Chromium.
      const fresh = document.createElement("div");
      fresh.innerHTML = markup;
      const body = player.parentElement, slot = fresh.querySelector("#inspPlayer");
      const offset = body.scrollTop;
      while (player.previousSibling) player.previousSibling.remove();
      while (player.nextSibling) player.nextSibling.remove();
      while (slot.previousSibling) body.prepend(slot.previousSibling);
      while (slot.nextSibling) body.append(slot.nextSibling);
      body.scrollTop = offset;
      el.querySelector(".insp-rail")?.replaceWith(fresh.querySelector(".insp-rail"));
    } else el.innerHTML = markup;
    const pre = el.querySelector(".insp-prompt.is-clamped");
    if (pre && pre.clientHeight && pre.scrollHeight <= pre.clientHeight + 1) {
      pre.classList.remove("is-clamped");
      el.querySelector(".insp-more").hidden = true;
    }
    el.querySelector(".insp-rec")?.addEventListener("dt-fold", (e) => { if(e.target===e.currentTarget)ui.recOpen=e.detail.open; });
    if (keep) return;
    if(ab) {
      const pair=ui.ab=abPair(s,g,c,options);
      const v=DT.compare.create({sources:options,left:pair.left,right:pair.right,quick:true,onPick:p=>{
        Object.assign(pair,p);showAB(pair);
      }});
      $("#inspPlayer").append(v.el);
      showAB(pair);
    } else if (c.video && ui.pmode === "compare") {
      // Two <video> is the page budget: the normal player is not created in compare mode.
      const sources = compareSources(s, g, c), ids = sources.map((x) => x.id);
      if (sources.length < 2) {
        $("#inspPlayer").textContent = c.draftSkipped ? "本次跳过了草稿解码，暂时没有其他视频可对比。" : "只有一个可用视频，暂时无法对比。";
        el.dataset.card = c.id;
        return;
      }
      const right = ids.includes(`${c.id}:final`) ? `${c.id}:final` : `${c.id}:draft`;
      const want = ui.cmp && ui.cmp.card === c.id && ids.includes(ui.cmp.left) && ids.includes(ui.cmp.right)
        ? ui.cmp : { left: ids.find((id) => id !== right), right };
      const v = DT.compare.create({ sources, left: want.left, right: want.right, onPick: (p) => (ui.cmp = { card: c.id, ...p }) });
      $("#inspPlayer").append(v.el);
    } else if (c.video) {
      const p = DT.player.create({ src: c.video, poster: DT.u.img(c), context: { segTitle: g.title, stage: c.stage } });
      Object.assign($("#inspPlayer").dataset, { source:c.video, series:s.id, segment:g.id });
      $("#inspPlayer").append(p.el);
    }
    el.dataset.card = c.id;
  }

  function shortSeed(seed) {
    const text = String(seed ?? "–");
    return esc(text.length > 12 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text);
  }

  // Compare sources (§5.8): this card's draft / refined, the segment's other versions, its reference videos.
  function compareSources(s, g, c) {
    const out = [], lib = DT.data.library;
    const vn = x => `版本 ${M.takeNo(s,x)}`;
    const add = (x) => {
      if (!x.video) return;
      if (x.stage === "final") {
        if (x.draftVideo) out.push({ id: `${x.id}:draft`, label: `${vn(x)} · 草稿`, short: "草稿", src: x.draftVideo, poster: DT.u.img(x) });
        out.push({ id: `${x.id}:final`, label: `${vn(x)} · 精修`, short: "精修", src: x.video, poster: DT.u.img(x) });
      } else out.push({ id: `${x.id}:draft`, label: `${vn(x)} · 草稿`, short: x === c ? "草稿" : vn(x), src: x.video, poster: DT.u.img(x) });
    };
    add(c);
    s.cards.filter((x) => x.seg === g.id && x !== c).sort((a, b) => a.at - b.at).forEach(add);
    g.refs.video.forEach((r, i) => { const it = lib.video.find((x) => x.id === r.id); if (it) out.push({ id: `ref:${it.id}`, label: `参考 V${i + 1} · ${it.name}`, short: `V${i + 1}`, src: it.src, poster: it.poster }); });
    return out;
  }

  function failHtml(s, g) {
    const c = s.cards.filter((x) => x.seg === g.id && x.stage === "failed").pop();
    if(c?.jobId) return `<p>上次生成没有成功</p><button class="btn" data-job-error="${esc(c.jobId)}">查看错误详情</button>`;
    return `<i class="pi pi-exclamation-triangle is-bad"></i><p>上次生成没有成功</p><p class="t2 pre">${esc(c ? c.error : "")}</p>
      <div class="row-btns"><button class="btn is-primary" data-act="retry">按原配置重试</button><button class="btn" data-act="copy-error">复制报错</button></div>`;
  }

  const hlPrompt = t => DT.promptRules.syntaxHTML(String(t??""),esc);

  function compare(g, c) {
    const body = h(`<div class="cmp"><div><h4>这张卡（版本 #${c.seed}）</h4><pre>${hlPrompt(c.prompt)}</pre></div><div><h4>当前编辑</h4><pre>${hlPrompt(g.prompt)}</pre></div></div>`);
    DT.dialog.open({ resize:"compare",title: "对比提示词", sub: `第 ${M.no(S(), g)} 段 · ${g.title || "未命名"}`, body, width: 860, buttons: [{ label: "载入这张卡", kind: "primary", run: () => cardAction("load", g, c.id) }, { label: "关闭", default: true }] });
  }

  // ---------- selection & segment actions ----------
  function chainControls(s) {
    const all=M.segments(s);
    const off=all.every(g=>!g.after),on=!off&&all.every((g,i)=>i?g.after===all[i-1].id:!g.after);
    return renderSwitch(off,on,all.length<2);
  }
  function renderSwitch(off,on,locked){
    const status = !off && !on ? '<span class="link-mixed">混合状态</span>' : '';
    return '<div class="link-scope"><div class="link-heading"><span>接续方式</span>'+status+'</div>'+
      '<div class="motion-switch" role="group" aria-label="全剧接续">'+
      [off,on].map((active,i)=>'<button data-bulk="'+i+'" aria-pressed="'+active+'" '+(active||locked?'disabled':'')+'>'+['全部独立','依次接续'][i]+'</button>').join('')+'</div></div>';
  }
  function pickRange(ids,id,e,initial){
    const anchor=ids.includes(ui.anchor)?ui.anchor:initial;
    if(e?.shiftKey&&ids.includes(anchor)){
      ui.anchor=anchor;
      if(!e.ctrlKey&&!e.metaKey)ui.sel.clear();
      const a=ids.indexOf(anchor),b=ids.indexOf(id);
      ids.slice(Math.min(a,b),Math.max(a,b)+1).forEach(x=>ui.sel.add(x));
    }else if(e?.ctrlKey||e?.metaKey){

      if(ui.sel.has(id))ui.sel.delete(id);else ui.sel.add(id);
      ui.anchor=id;
    }else{ui.sel.clear();ui.anchor=id}
  }
  function paintBatch(){
    const s=S();if(!s)return;
    const ids=new Set(M.segments(s).map(g=>g.id));
    for(const id of ui.sel)if(!ids.has(id))ui.sel.delete(id);
    for(const row of $$("#desk [data-ov-seg],#side .row[data-seg]")){
      const selected=ui.sel.has(row.dataset.ovSeg||row.dataset.seg);
      row.classList.toggle("is-sel",selected);
      if(row.dataset.seg)row.setAttribute("aria-pressed",String(selected||row.dataset.seg===s.ui.seg));
    }
    let bar=$("#desk .link-batch");
    if(!ui.sel.size||ui.view==="library"){bar?.remove();return}
    if(!bar){
      bar=h('<div class="link-batch" role="toolbar" aria-label="所选段落"><strong></strong><button class="btn sm" data-picked="1"><i class="pi pi-link"></i>依次接续</button><button class="btn sm" data-picked="0">断开接续</button><button class="btn sm" data-delete-picked>删除段落</button><button class="btn sm" data-picked="cancel">取消</button></div>');
      $("#desk").append(bar);
    }
    bar.querySelector("strong").textContent="已选 "+ui.sel.size+" 段";
    for(const b of bar.querySelectorAll('[data-picked]:not([data-picked="cancel"])')){
      const plan=M.relationPlan(s,b.dataset.picked==="1",ui.sel);
      b.disabled=!plan.changes.length;
      b.title=b.disabled?(b.dataset.picked==="1"?"请选择至少两个相邻且尚未接续的段落":"所选段落已独立"):"";
    }
  }
  function cancelBatch(){ui.sel.clear();ui.anchor=null;paintBatch()}
  function linkMenu(groups,label){
    const s=S(),ids=new Set(groups.map(g=>g.id));
    return [true,false].map(chain=>({
      label:label+(chain?"依次接续":label==="所选"?"断开接续":"全部独立"),icon:chain?"pi-link":"pi-circle",
      disabled:!M.relationPlan(s,chain,ids).changes.length,reason:"没有需要调整的连接",
      run:()=>changeLinks(s,chain,ids,label)
    }));
  }
  // Keep the actual mutation plan authoritative, including downstream clears.
  function linkNotice(s, plan, scope, summary) {
    const all = M.segments(s), cleared = new Set(plan.clear);
    const changes = new Map(plan.changes.map(x => [x.id, x.after]));
    const independent = new Set(s.cards.filter(c => !c.parent && !c.virtual && !c.pending &&
      !c.missing && c.stage !== "failed" && c.video).map(c => c.seg));
    const custom = [], outside = [], select = [], generate = [], follow = [];
    all.forEach((g, i) => {
      if (changes.has(g.id) && g.after && g.after !== all[i-1]?.id) custom.push(i+1);
      if (!cleared.has(g.id)) return;
      const after = changes.has(g.id) ? changes.get(g.id) : g.after;
      const list = scope && !scope.has(g.id) ? outside :
        after ? follow : independent.has(g.id) ? select : generate;
      list.push(i+1);
    });
    function line(nums, text) {
      if (!nums.length) return "";
      const parts = [];
      for (let i=0; i<nums.length; i++) {
        const start = nums[i];
        while (nums[i+1] === nums[i]+1) i++;
        const end = nums[i];
        parts.push(end > start+1 ? start+"–"+end : end > start ? start+"、"+end : start);
      }
      const numbers = parts.join("、");
      return numbers.length > 32
        ? '<details><summary>'+nums.length+' 段'+text+'</summary>第 '+numbers+' 段</details>'
        : '<p>第 '+numbers+' 段'+text+'</p>';
    }
    const impact = line(custom,plan.changes.some(x => x.after) ? "的自定义接续将改为接续上一段。" : "的自定义接续将断开。") +
      line(generate,"将取消正片选择。要作为独立段使用，需重新生成。") +
      line(select,"将取消正片选择，可改选已有的独立版本。") +
      line(follow,"将取消正片选择，请按新的接续关系选用或生成版本。") +
      line(outside,"在范围外，也会因依赖这些段落而取消正片选择。");
    return { body: summary, tone: impact ? "warn" : "info",
      extra: '<div class="link-impact">'+impact+
        '<p class="t3">已生成的视频、素材和提示词都会保留，不会自动生成。</p></div>' };
  }

  async function changeLinks(s,chain,ids=null,label="全剧",dialog=null){
    if(!s||S()!==s)return;
    const p=M.relationPlan(s,chain,ids);
    if(!p.changes.length)return DT.toast("没有需要调整的连接");
    if(p.cycle)return DT.toast("接续会形成循环，请先断开区间首段的自定义接续");
    if(p.blocked)return DT.toast("受影响的段落正在排队或生成，请完成后再切换");
    const unsupported=()=>chain&&DT.data.workflows.find(w=>w.id===s.workflow)?.canContinue===false;
    if(unsupported())return DT.toast("当前工作流不支持接续");
    const title=label+(chain?"依次接续":"断开接续");
    const count = ids ? ids.size : M.segments(s).length;
    const linked = new Set(M.segments(s).filter(g => g.after).map(g => g.id));
    const changed = p.changes.filter(x => linked.has(x.id)).length;
    const actions = chain ? [p.changes.length-changed && "新增 "+(p.changes.length-changed)+" 处接续",
      changed && "改接 "+changed+" 处"].filter(Boolean).join("，") : "断开 "+changed+" 处接续关系";
    const summary = label+(label==="所选"?"":"共")+" "+count+" 段，将"+actions+"。"+
      (chain && ids ? "每个连续区间的首段保持原设置。" : "");
    const ok=await DT.confirm({...linkNotice(s,p,ids,summary),
      title:chain ? title+"？" : ids ? "断开"+label+"段落的接续？" : "将全剧改为独立生成？",
      ok:chain?"确认接续":"确认断开"});
    if(!ok)return;
    if(S()!==s||unsupported()||p.signature!==M.relationPlan(s,chain,ids).signature)return DT.toast("剧集状态已变化，请重新确认");
    DT.history.push(title);
    for(const x of p.changes)M.seg(s,x.id).after=x.after;
    for(const id of p.clear)M.seg(s,id).cover=null;
    ui.sel.clear();ui.anchor=null;
    dialog?.close();refresh();DT.views.refreshBoard();DT.toast("已调整 "+p.changes.length+" 段",{undo:true});
  }

  function selectSeg(id, e) {
    const s = S(), ids = M.segments(s).map((g) => g.id);
    pickRange(ids,id,e,s.ui.seg);
    if(s.ui.seg!==id && ui.pmode==="ab"){ui.ab=null;ui.pmode="play";}
    s.ui.seg = id;
    ui.inspect = ui.previewDuringRun = null;
    if (ui.fresh !== id) ui.fresh = null;
    DT.pop.close();
    renderSide(); DT.editor.render(); renderInspector();
    $(`#side [data-seg="${id}"]`)?.focus({ preventScroll: true });
  }

  function segMenu(id) {
    const s = S(), g = M.seg(s, id);
    const many = ui.sel.size > 1 && ui.sel.has(id) ? [...ui.sel] : null;
    const n = many ? many.length : 1;
    const reasonLo = DT.editor.loraReason(s, g);
    return [
      ...(many?[...linkMenu(many.map(x=>M.seg(s,x)),"所选"),"-"]:[]),
      { label: many ? `出草稿（${n} 段）` : "出草稿", icon: "pi-image", kbd: "Ctrl+Enter", run: () => (many || [id]).forEach((x) => DT.editor.generate("draft", x, null, { silent: !!many })) },
      { label: many ? `直接出精修（${n} 段）` : "直接出精修", icon: "pi-bolt", kbd: "Ctrl+Shift+Enter", run: () => (many || [id]).forEach((x) => DT.editor.generate("full", x, null, { silent: !!many })) },
      "-",
      ...(!many?[{ label:"从此段向后精修…", icon:"pi-sparkles", run:()=>refineChain(g) }]:[]),
      { label: "从文件夹导入…", icon:"pi-folder-open", disabled:!!many, run:()=>DT.ingest.pick(id) },
      { label: "在后面新建段", icon: "pi-plus", kbd: "Alt+N", run: () => addSeg(id) },
      { label: "重命名", icon: "pi-pencil", kbd: "F2", disabled: !!many, run: () => { if (S().ui.seg !== id) selectSeg(id); setTimeout(() => { const i = $("#editor .ed-title input"); i?.focus(); i?.select(); }, 20); } },
      { label: g.after ? "改为全新段落" : "接续上一段", icon: g.after ? "pi-circle" : "pi-link", kbd: "Alt+L", disabled: !!many || !M.prevSeg(s, g), reason: "全剧第一段总是从头生成", run: () => setLink(id, !g.after) },
      { label: "复制段落", icon: "pi-copy", run: () => duplicateSeg(id) },
      { label: "沿用上段 LoRA", icon: "pi-sliders-v", disabled: !!reasonLo, reason: reasonLo, run: () => DT.editor.inheritLoras(id) },
      "-",
      { label: "在总览中显示", icon: "pi-sitemap", kbd: "Alt+2", run: () => { s.ui.seg = id; setView("board"); } },
      "-",
      { label: many ? `删除 ${n} 段` : "删除段落", icon: "pi-trash", danger: true, kbd: "Delete", run: () => deleteSegs(many || [id]) },
    ];
  }

  // Continuation switch (§2.1). Confirms only when the segment already has cards.
  // Act / scene menu: shared by the “⋯” button, right click and F2 (§5.1).
  // ---------- 全部生成 (§5.10) ----------
  function batchMenu(anchor) {
    const p = DT.data.prefs, scope = p.batchScope || "all";
    const set = (k, v) => { p[k] = v; render(); };
    DT.menu.atElement([
      { label: "全部出草稿（按顺序）", icon: "pi-image", checked: p.batchKind !== "full", run: () => { set("batchKind", "draft"); batchGenerate(); } },
      { label: "全部直接出精修（按顺序）", icon: "pi-bolt", checked: p.batchKind === "full", run: () => { set("batchKind", "full"); batchGenerate(); } },
      { label: "从此段向后精修…", icon:"pi-sparkles", run:()=>refineChain(cur()) },
      { label: "用当前提示词重跑精修", icon: "pi-refresh", run: () => batchGenerate({ rerun: true }) },
      "-",
      { label: "范围：全部段", checked: scope === "all", run: () => set("batchScope", "all") },
      { label: "范围：当前这一幕", checked: scope === "act", run: () => set("batchScope", "act") },
      { label: "范围：当前这一场", checked: scope === "scene", run: () => set("batchScope", "scene") },
    ], anchor);
  }
  // Plan the batch: which segments run, which are skipped and why (pure; used by the confirm dialog).
  function batchPlan(s, kind, scope, redo) {
    const g0 = cur(), w = M.where(s, g0.id);
    const pool = scope === "act" ? w.act.scenes.flatMap((x) => x.segments) : scope === "scene" ? w.scene.segments : M.segments(s);
    const run = [], skip = [];
    const busy = g => ["running","queued"].includes(M.status(s,g));
    const available = new Set(M.segments(s).filter(g=>M.cover(s,g)||busy(g)).map(g=>g.id));
    for (const g of pool) {
      const c=M.cover(s,g);
      const action=kind==="full" && c?.stage==="draft" && !redo ? "refine" : kind;
      if (busy(g)) skip.push([g,"已在队列"]);
      else if (c && !redo && action!=="refine") skip.push([g,"已有正片"]);
      else if (!g.prompt.trim() && action!=="refine") skip.push([g,"没写提示词"]);
      else if (action!=="refine" && g.after && !available.has(g.after)) skip.push([g,"接续来源尚无正片或前置任务"]);
      else { run.push({g,action}); available.add(g.id); }
    }
    return { run, skip };
  }
  const ranges = (nums) => {
    const out = []; let a = null, b = null;
    for (const n of nums) { if (a !== null && n === b + 1) b = n; else { if (a !== null) out.push(a === b ? `${a}` : `${a}–${b}`); a = b = n; } }
    if (a !== null) out.push(a === b ? `${a}` : `${a}–${b}`);
    return out.join("、");
  };
  function demoBatch(s, kind, scope, redo) {
    const {run,skip} = batchPlan(s,kind,scope,redo);
    const ids = new Set(run.map(x=>x.g.id));
    const conflicts = [];
    for (const {g,action} of run) {
      if (!g.after || action==="refine") continue;
      const parent = M.seg(s,g.after);
      if (!parent) continue;
      const old = M.cover(s,parent), existing = !ids.has(parent.id);
      const a = M.size(M.settings(s,parent)), b = M.size(M.settings(s,g));
      for (const second of action==="full" ? [false,true] : [false]) {
        const before = existing ? (second ? old?.size2 : old?.size1) : second ? [a.w2,a.h2] : [a.w,a.h];
        const after = second ? [b.w2,b.h2] : [b.w,b.h];
        if (before && before.join()!==after.join()) {
          conflicts.push({parent:parent.id,shot:g.id,before,after,existing,stage:second?"精修":"草稿",
            external:existing && !skip.some(([x])=>x===parent)});
          break;
        }
      }
    }
    return {plan:run.map(({g,action})=>({shot:g.id,action})), skipped:skip.map(([g,reason])=>({shot:g.id,reason})), conflicts};
  }

  function refineWait(s,j){
    const raw=j?.raw||j;
    if(j?.state!=="waiting"||raw.action!=="refine"||raw.state!=="waiting")return "";
    const upstream=DT.data.jobs.find(x=>x.series===s.id&&raw.depends_on?.includes(x.id)&&["running","waiting"].includes(x.state));
    const g=upstream&&M.seg(s,upstream.seg);
    return g?"等待第 "+M.no(s,g)+" 段精修完成":"";
  }

  async function refineChain(g, cardId=null, seed=null) {
    const s=S(), all=M.segments(s), at=all.indexOf(g);
    if(at<0)return;
    if(DT.live && (!s.workflow || !DT.data.workflows.some(w=>w.id===s.workflow)))return DT.toast("请先在剧集设置中选择工作流 API");
    const shots=cardId?[g.id]:all.slice(at).map(x=>x.id);
    const req={batch:true,action:"refine",shots,clip_id:cardId,seed};
    const result=DT.live?await DT.sync.enqueue({...req,preview:true}):DT.demoRefine(s,req,true);
    if(!result||S()!==s)return;
    if(cardId && !result.plan.length)return DT.toast(result.skipped[0]?.reason||"没有可精修的草稿");
    if(!cardId||result.plan.length>1)return batchGenerate({req,result,start:at+1});
    const done=DT.live?await DT.sync.enqueue({...req,expected:result.plan}):DT.demoRefine(s,req,false);
    if(!done||S()!==s)return;
    refresh();
    const parent=result.plan[0].parent;
    DT.toast(parent && done.jobs[0]?.depends_on?.length?
      `已排队，等待第 ${M.no(s,M.seg(s,parent))} 段精修完成`:"已加入队列：精修");
  }

  async function batchGenerate(chain=null) {
    const s=S(), p=DT.data.prefs, scope=p.batchScope || "all", w=M.where(s,cur().id);
    const kind=p.batchKind==="full"?"full":"draft", name=kind==="full"?"全部直接出精修":"全部出草稿";
    const pool=scope==="act"?w.act.scenes.flatMap(x=>x.segments):scope==="scene"?w.scene.segments:null;
    const base=chain?.req||{batch:true,action:kind,...(pool?{shots:pool.map(g=>g.id)}:{})};
    const no=id=>M.no(s,M.seg(s,id));
    let selected=null, seq=0;
    DT.recentKeys?.setConfirming(true);
    const ok=await new Promise(resolve=>DT.dialog.open({
      title:chain?"补精修":name, width:460, icon:chain?"pi-sparkles":kind==="full"?"pi-bolt":"pi-image", tone:"info",
      body:chain?'<div data-batch-plan aria-live="polite"></div>':'<div class="motion-switch" role="group" aria-label="生成方式"><button aria-pressed="true">仅补充缺失</button><button aria-pressed="false">全部重新生成</button></div><div data-batch-plan aria-live="polite" style="margin-top:var(--s3);overflow-wrap:anywhere"></div>',
      buttons:[{label:"核对中…",kind:"primary",value:true,risky:true,disabled:true},{label:"取消",value:false,default:true}],
      onClose(v){
        seq++;
        DT.recentKeys?.setConfirming(false);
        if(v===true && selected) DT.recentKeys?.confirmRecent(); else DT.recentKeys?.cancelRecent();
        resolve(v===true && selected);
      },
      init(root){
        const switches=root.querySelectorAll(".motion-switch button"), output=root.querySelector("[data-batch-plan]");
        const submit=root.querySelector("[data-risky]"), title=root.querySelector("h2");
        async function show(redo){
          const turn=++seq, req={...base,redo};
          selected=null; submit.disabled=true; submit.textContent="核对中…";
          title.textContent=name; output.textContent="正在核对段落…";
          switches.forEach((b,i)=>b.setAttribute("aria-pressed",String(!!i===redo)));
          let pre;
          try { pre=chain?.result || (DT.live ? await DT.sync.enqueue({...req,preview:true}) : demoBatch(s,kind,scope,redo)); }
          catch { pre=null; }
          if(turn!==seq || S()!==s) return;
          if(!pre){
            output.textContent="未能核对段落，请稍后重试。"; submit.textContent="无法排队"; return;
          }
          const {plan,skipped,conflicts=[]}=pre, n=plan.length;
          const why={}; skipped.forEach(x=>(why[x.reason] ||= []).push(no(x.shot)));
          const rows=Object.entries(why).map(([r,ns])=>`<li><span style="white-space:normal">第 ${ranges(ns)} 段</span><em>${esc(r)}</em></li>`).join("");
          if(chain){
            const upstream=plan.filter(x=>!base.shots.includes(x.shot)).map(x=>no(x.shot));
            const included=plan.filter(x=>base.shots.includes(x.shot)).map(x=>no(x.shot)).sort((a,b)=>a-b);
            title.textContent=base.clip_id?"先精修上游并排队？":"从第 "+chain.start+" 段向后精修";
            output.innerHTML=(n?`<p class="dlg-text">第 ${ranges(included)} 段只补精修，不重新出草稿。</p>`:'<p class="dlg-text">没有可补精修的草稿。</p>')+
              (upstream.length?`<p class="dlg-text">需先补精修上游第 ${ranges(upstream)} 段，已计入排队总数。</p>`:"")+
              (n?'<p class="t3">接续段等待对应版本精修完成。上游失败或取消时，依赖它的段落会被阻塞。</p>':"")+
              (rows?`<div class="dlg-label">跳过 ${skipped.length} 段</div><ul class="dlg-reasons">${rows}</ul>`:"");
            submit.disabled=!n;submit.textContent=n?`排队 ${n} 段`:"没有可排队段落";
            if(n)selected={req:{...base,expected:plan},plan};
            return;
          }
          const refine=plan.filter(x=>x.action==="refine").length;
          const skipDraft=plan.filter(x=>x.skip_draft_decode).map(x=>no(x.shot));
          const c=conflicts[0];
          const hint=c && (c.external?"请扩大生成范围，包含上游段落。":!redo && c.existing && skipped.some(x=>x.shot===c.parent && x.reason.includes("正片"))?"建议切换到「全部重新生成」，让接续段使用本批新版本。":"请先对齐两段的生成尺寸。");
          title.textContent=name+" · "+(scope==="act"?"当前幕":scope==="scene"?"当前场":"全剧");
          output.innerHTML=(n?`<p class="dlg-text">第 ${ranges(plan.map(x=>no(x.shot)))} 段，共 ${n} 段。${refine?`其中 ${refine} 段沿用草稿补精修。`:""}${redo?"生成成功后逐段设为正片。原版本保留，依赖旧正片的后续版本转入历史路线。":"接续段等待上游完成。"}</p>`:'<p class="dlg-text">当前没有可排队的段落。</p>')+
            (c?`<div class="notice" role="alert"><i class="pi pi-exclamation-triangle"></i><div>第 ${no(c.parent)} 段${c.existing?"正片":""}与第 ${no(c.shot)} 段的${esc(c.stage)}尺寸不一致（${esc(c.before.join("×"))} → ${esc(c.after.join("×"))}）。${hint}</div></div>`:"")+
            (skipDraft.length?`<p class="t2">第 ${ranges(skipDraft)} 段跳过草稿解码，完成后没有草稿视频。</p>`:"")+
            (rows?`<div class="dlg-label">跳过 ${skipped.length} 段</div><ul class="dlg-reasons">${rows}</ul>`:"");
          submit.textContent=c?"尺寸不一致":n?`排队 ${n} 段`:"没有可排队段落";
          submit.disabled=!n || !!c;
          if(!submit.disabled) selected={req,plan};
        }
        switches.forEach((b,i)=>b.onclick=()=>show(!!i));
        show(false);
      }
    }));
    if(!ok || S()!==s) return;
    let count=ok.plan.length;
    if(DT.live){
      const r=await DT.sync.enqueue(ok.req);
      if(!r) return;
      refresh(); count=r.jobs.length;
    }else{
      if(chain){
        if(!DT.demoRefine(s,ok.req,false))return;
      }else ok.plan.forEach(x=>DT.editor.generate(x.action,x.shot,x.action==="refine"?M.seg(s,x.shot).cover:null,{silent:true}));
      renderQueue();
    }
    DT.toast(`已排队 ${count} 段`,{action:{label:"查看队列",run:()=>DT.views.queue($("#desk .queue"))}});
  }

  function headMenu(kind, id) {
    const s = S();
    if (kind === "act") {
      const a = s.acts.find((x) => x.id === id), empty = !a.scenes.some((x) => x.segments.length);
      return [
        { label: "重命名", icon: "pi-pencil", kbd: "F2", run: () => renameHead("act", id) },
        ...linkMenu(a.scenes.flatMap(sc=>sc.segments),"本幕"),
        { label: "新建场", icon: "pi-plus", run: () => addScene(id) },
        { label: a.folded ? "展开" : "折叠", icon: "pi-angle-down", run: () => foldHead(a, id) }, "-",
        { label: "删除这一幕", icon: "pi-trash", danger: true, disabled: !empty || s.acts.length < 2, reason: s.acts.length < 2 ? "至少保留一幕" : "只能删除空的幕", run: () => { DT.history.push("删除幕"); s.acts = s.acts.filter((x) => x !== a); renderSide(); DT.toast("已删除这一幕", { undo: true }); } },
      ];
    }
    const x = s.acts.flatMap((a) => a.scenes).find((y) => y.id === id), owner = s.acts.find((a) => a.scenes.includes(x));
    return [
      { label: "重命名", icon: "pi-pencil", kbd: "F2", run: () => renameHead("scene", id) },
      ...linkMenu(x.segments,"本场"),
      { label: "新建段", icon: "pi-plus", kbd: "Alt+N", run: () => addSegToScene(id) },
      { label: x.folded ? "展开" : "折叠", icon: "pi-angle-down", run: () => foldHead(x, id) }, "-",
      { label: "删除这一场", icon: "pi-trash", danger: true, disabled: x.segments.length > 0 || owner.scenes.length < 2, reason: owner.scenes.length < 2 ? "每一幕至少保留一场" : "只能删除空的场", run: () => { DT.history.push("删除场"); owner.scenes = owner.scenes.filter((y) => y !== x); renderSide(); DT.toast("已删除这一场", { undo: true }); } },
    ];
  }
  function renameHead(kind, id) {
    const s = S(), el = $(kind === "act" ? `#side [data-rn-act="${id}"]` : `#side [data-rn-scene="${id}"]`); if (!el) return;
    const obj = kind === "act" ? s.acts.find((x) => x.id === id) : s.acts.flatMap((a) => a.scenes).find((x) => x.id === id);
    renameInline(el, obj.title, (v) => { DT.history.push(kind === "act" ? "重命名幕" : "重命名场"); obj.title = v; });
  }
  function addScene(actId) {
    const s = S(), a = s.acts.find((x) => x.id === actId); DT.history.push("新建场");
    a.folded = false; const sc = { id: DT.u.uid("sc"), title: "新场", segments: [] }; a.scenes.push(sc);
    renderSide(); setTimeout(() => renameHead("scene", sc.id), 20);
  }
  function newSegmentNotice(report){
    const parts=["已新建段"];
    if(report.added)parts.push("常驻已上场 "+report.added+" 项");
    if(report.missing)parts.push("失效 "+report.missing+" 项");
    if(report.full)parts.push("超额 "+report.full+" 项");
    if(report.unsupported)parts.push("当前工作流不支持参考素材");
    if(report.duplicate)parts.push("重复 "+report.duplicate+" 项");
    DT.toast(parts.join(" · "),{undo:true,ms:5500});
  }
  function addSegToScene(scId) {
    const s = S(), sc = s.acts.flatMap((a) => a.scenes).find((x) => x.id === scId); DT.history.push("新建段");
    sc.folded = false; const report={}, g = M.newSegment(s, sc.id, sc.segments[sc.segments.length - 1]?.id,{report}); s.ui.seg = g.id; refresh(); newSegmentNotice(report);
    setTimeout(() => $("#editor .ed-title input")?.focus(), 20);
  }

  async function setLink(id, on) {
    const s = S(), g = M.seg(s, id), prev = M.prevSeg(s, g);
    if (!prev) { DT.toast("全剧第一段总是从头生成"); return; }
    if (on && DT.data.workflows.find((w) => w.id === s.workflow)?.canContinue === false) {
      DT.toast("当前工作流的片段选择未连接保存节点，无法接续"); return;
    }
    if (on ? g.after === prev.id : !g.after) return;
    if (g.job) { DT.toast("这一段正在生成或排队，等它结束再切换接续"); return; }
    const n = M.linkCards(s, g);
    if (n && !DT.data.prefs.noLinkAsk) {
      const after = on ? prev.id : null;
      const clears = g.cover && !M.stack(s,{...g,after}).some(c => c.id === g.cover);
      const plan = {changes:[{id,after}], clear:clears?[id]:[]};
      const signature = M.relationPlan(s,on).signature;
      const ok = await DT.confirm({
        ...linkNotice(s,plan,null,"仅调整第 "+M.no(s,g)+" 段的接续设置。"),
        title: on ? `让第 ${M.no(s,g)} 段接续第 ${M.no(s,prev)} 段？` : `将第 ${M.no(s,g)} 段改为独立生成？`,
        ok: on ? "确认接续" : "确认断开",
      });
      if (!ok) return;
      if (S()!==s || M.seg(s,id)!==g || signature!==M.relationPlan(s,on).signature)
        return DT.toast("剧集状态已变化，请重新确认");
    }
    DT.history.push(on ? "接续上一段" : "改为全新段落");
    const focused = document.activeElement?.dataset.join === id;
    M.setLink(s, g, on);
    refresh();
    if (focused) $(`#side [data-join="${id}"]`)?.focus();
    DT.toast(on ? `第 ${M.no(s, g)} 段接续第 ${M.no(s, prev)} 段` : `第 ${M.no(s, g)} 段改为全新段落`, { undo: true });
  }

  function addSeg(afterId) {
    const s = S(), w = M.where(s, afterId);
    DT.history.push("新建段");
    const report={}, g = M.newSegment(s, w.scene.id, afterId,{report});
    s.ui.seg = g.id;
    refresh();
    setTimeout(() => $("#editor .ed-title input")?.focus(), 20);
    newSegmentNotice(report);
  }
  function duplicateSeg(id) {
    const s = S(), g = M.seg(s, id), w = M.where(s, id);
    DT.history.push("复制段落");
    const n = M.newSegment(s, w.scene.id, id, { copy: true });
    Object.assign(n, { title: `${g.title} 副本`, prompt: g.prompt, seconds: g.seconds, settings: DT.u.deep(g.settings), refs: DT.u.deep(g.refs) });
    for (const key of ["notes", "steps", "loras", "refSize", "seed", "lang", "skipDraftDecode", "keep_video_refs", "follow"]) {
      if (g[key] !== undefined) n[key] = DT.u.deep(g[key]);
    }
    s.ui.seg = n.id; refresh();
    DT.toast("已复制段落", { undo: true });
  }
  async function deleteSegs(ids) {
    const s = S();
    ids = [...new Set(ids)];
    const all = M.segments(s);
    if (!ids.length || ids.some(id => !M.seg(s,id))) return DT.toast("段落已变化，请重新选择");
    const pending = () => DT.data.jobs.some(j=>j.series===s.id && ids.includes(j.seg) && j.raw?.state==="unconfirmed");
    if (pending()) return DT.toast("所选段落有待核对任务，请先在队列中核对或停止核对");
    const busy = () => pending() || ids.some(id => M.seg(s,id)?.job);
    if (busy()) return DT.toast("请先取消所选段落的任务，或在队列中选择「全部中止运行」");
    const replace = ids.length === all.length;
    const withCards = s.cards.some(c => ids.includes(c.seg));
    const ok = await DT.confirm({
      title: replace ? (ids.length===1 ? "删除最后一个段落？" : `删除全部 ${ids.length} 个段落？`) : ids.length>1 ? `删除 ${ids.length} 段？` : "删除这一段？",
      body: (replace ? "删除后会在当前场新建一个空白段落。" : "") +
        (withCards ? "段落中的版本会从导演台移除，Clip Bin 中的视频保留。" : "") + "可以撤销。",
      ok:"删除", danger:true
    });
    if (!ok) return;
    if (S()!==s || ids.some(id=>!M.seg(s,id)) || replace!==(ids.length===M.segments(s).length))
      return DT.toast("段落已变化，请重新选择");
    if (busy()) return DT.toast("所选段落已开始生成或排队，未删除");
    const home = replace && M.where(s,ids.includes(s.ui.seg)?s.ui.seg:ids[0]);
    DT.history.push("删除段落");
    for (const id of ids) {
      const w = M.where(s, id), g = M.seg(s, id);
      M.segments(s).filter((x) => x.after === id).forEach((x) => (x.after = g.after));
      w.scene.segments.splice(w.index, 1);
    }
    s.cards = s.cards.filter((c) => !ids.includes(c.seg));
    if (home) {
      home.scene.folded = false;
      home.act.folded = false;
      s.ui.seg = M.newSegment(s,home.scene.id,null,{blank:true}).id;
      ui.inspect = ui.previewDuringRun = ui.ab = null;
      ui.pmode = "play";
    } else if (ids.includes(s.ui.seg)) s.ui.seg = M.segments(s)[0]?.id;
    ui.sel.clear(); refresh();
    DT.toast(replace ? "已删除并新建空白段落" : ids.length > 1 ? `已删除 ${ids.length} 段` : "已删除段落", { undo: true });
  }

  function renameInline(el, value, done) {
    const input = h(`<input class="field inline-rn" value="${esc(value)}">`);
    el.replaceWith(input); input.focus(); input.select();
    const fin = (ok) => { if (input._done) return; input._done = true; if (ok && input.value.trim()) done(input.value.trim()); renderSide(); };
    input.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") fin(true); if (e.key === "Escape") fin(false); });
    input.addEventListener("blur", () => fin(true));
  }

  function setView(v) {
    const from = ui.view, changed = from !== v;
    if (changed) {DT.menu.close();DT.pop.close();DT.toast.clear();}
    // Focus coming from the area about to hide moves to the target tab (plan §8.1).
    const hiding = from === "edit" ? $("#desk .work") : $("#fullview");
    const handoff = changed && hiding?.contains(document.activeElement);
    ui.view = v;
    $$("#desk .tb-c [data-v]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === (v === "library" ? "board" : v)));
    if (v === "edit") DT.views.close(); else DT.views.open(v);
    paintBatch();
    if (changed) { moveViewThumb(true); revealView(v); }
    if (handoff) $(`#desk .tb-c [data-v="${v}"]`)?.focus({ preventScroll: true });
  }

  // Selected-tab plate: one element under the buttons that slides to the target (160 ms, --ease).
  function moveViewThumb(animate) {
    const seg = $("#desk .tb-c .seg"), btn = seg?.querySelector(`[data-v="${ui.view === "library" ? "board" : ui.view}"]`);
    if (!seg || !btn) return;
    let plate = seg.querySelector(".seg-thumb");
    if (!plate) { plate = document.createElement("span"); plate.className = "seg-thumb"; plate.setAttribute("aria-hidden", "true"); seg.prepend(plate); animate = false; }
    seg.classList.add("has-thumb");
    const to = { x: btn.offsetLeft, w: btn.offsetWidth };
    const now = plate.getAnimations()[0] ? plate.getBoundingClientRect() : null, segR = seg.getBoundingClientRect();
    plate.getAnimations().forEach((a) => a.cancel());
    const prev = plate._at;
    plate.style.transform = `translateX(${to.x}px)`; plate.style.width = `${to.w}px`;
    plate._at = to;
    if (!animate || !prev || reduceFoldMotion.matches || !plate.animate) return;
    // Continue from what is on screen if a previous slide was interrupted.
    const from = now ? { x: now.left - segR.left - seg.clientLeft, w: now.width } : prev;
    plate.animate([{ transform: `translateX(${from.x}px)`, width: `${from.w}px` }, { transform: `translateX(${to.x}px)`, width: `${to.w}px` }],
      { duration: 160, easing: "cubic-bezier(.2, .8, .2, 1)" });
  }
  function revealView(v) {
    if (reduceFoldMotion.matches) return;
    const host = v === "edit" ? $("#desk .work") : $("#fullview > *");
    if (!host?.animate) return;
    host.getAnimations().filter((a) => a.id === "view-reveal").forEach((a) => a.cancel());
    const a = host.animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 140, easing: "cubic-bezier(.2, .8, .2, 1)" });
    a.id = "view-reveal";
  }

  const sideFold = new Map();
  const reduceFoldMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const sidePane = (which) => $(which === "left" ? "#side" : "#insp");
  const sideClosed = (work, which) => work.classList.contains(`${which}-closed`) || work.classList.contains(`auto-${which}`);
  const sideRail = (pane) => pane.querySelector(":is(.side-rail-head, .insp-rail) [data-collapse]");
  const sideBody = (pane) => pane.querySelector(":is(.side-body, .insp-body)");
  const focusSide = (pane, closed) =>
    (closed ? sideRail(pane) : pane.querySelector(":is(.side-h, .insp-h) [data-collapse]"))?.focus({ preventScroll: true });

  function labelSideRail(pane, which, closed) {
    const rail = sideRail(pane); if (!rail) return;
    const label = (closed ? "展开" : "收起") + (which === "left" ? "段落栏" : "检查器");
    rail.dataset.tip = label;
    rail.setAttribute("aria-label", label);
    rail.setAttribute("aria-expanded", String(!closed));
    const arrow = which === "left" ? (closed ? "right" : "left") : (closed ? "left" : "right");
    rail.firstElementChild.className = `pi pi-angle-double-${arrow}`;
  }

  function endSideFold(which, fold = sideFold.get(which), handoff = true) {
    if (!fold || sideFold.get(which) !== fold) return;
    const { work, pane } = fold, closed = sideClosed(work, which);
    const focused = pane.contains(document.activeElement);
    sideFold.delete(which);
    fold.track?.cancel(); fold.fade?.cancel();
    pane.querySelectorAll(":scope > :is(.side-h, .side-body, .insp-h, .insp-body)").forEach((el) => { el.inert = false; });
    work.classList.remove(`${which}-folding`);
    labelSideRail(pane, which, true);
    if (!closed && sideBody(pane) && pane._foldScroll != null) sideBody(pane).scrollTop = pane._foldScroll;
    if (handoff && focused && !closed) focusSide(pane, false);
    if (work.isConnected) DT.editor.layoutCast();
  }

  function resetSideFoldBeforeRender(which, pane) {
    const fold = sideFold.get(which);
    if (fold?.pane !== pane) return;
    const focused = pane.contains(document.activeElement);
    endSideFold(which, fold, false);
    if (focused) queueMicrotask(() => {
      if (pane.isConnected && document.activeElement === document.body) focusSide(pane, sideClosed(fold.work, which));
    });
  }

  // Drawer: an auto-collapsed side opened temporarily over the editor. Not a preference; never saved.
  let drawer = null;
  function toggleDrawer(which) {
    if (drawer === which) return closeDrawer(true);
    closeDrawer();
    const work = $("#desk .work"), pane = sidePane(which);
    if (!work || !pane) return;
    DT.pop.close();
    drawer = which;
    work.classList.add(`drawer-${which}`);
    labelSideRail(pane, which, false);
    pane.querySelector(`:is(.side-h, .insp-h) [data-collapse]`)?.setAttribute("aria-expanded", "true");
    if (sideBody(pane) && pane._foldScroll != null) sideBody(pane).scrollTop = pane._foldScroll;
    if (!reduceFoldMotion.matches && pane.animate) {
      const dx = which === "left" ? -16 : 16;
      pane.animate([{ transform: `translateX(${dx}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 180, easing: "cubic-bezier(.2, .8, .2, 1)" });
    }
    if (which === "right") paintLive();
    DT.editor.layoutCast();
    focusSide(pane, false);
  }
  function closeDrawer(returnFocus = false) {
    if (!drawer) return;
    const which = drawer, work = $("#desk .work"), pane = sidePane(which);
    drawer = null;
    if (!work || !pane) return;
    const focused = pane.contains(document.activeElement);
    if (sideBody(pane)) pane._foldScroll = sideBody(pane).scrollTop;
    work.classList.remove(`drawer-${which}`);
    labelSideRail(pane, which, true);
    if (returnFocus || focused) focusSide(pane, true);
  }
  document.addEventListener("pointerdown", (e) => {
    if (!drawer || !e.target.isConnected) return;
    const pane = sidePane(drawer);
    if (pane?.contains(e.target) || e.target.closest?.(".pop, .modal, .toast, .tip")) return;
    closeDrawer();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (!drawer || e.key !== "Escape" || e.defaultPrevented) return;
    if (document.querySelector(".pop.on, .modal.on")) return;
    e.preventDefault(); closeDrawer(true);
  });

  function toggleSide(which) {
    const p = DT.data.prefs;
    const work = $("#desk .work"), key = `${which}Closed`;
    const pane = sidePane(which);
    if (!work || !pane) return;
    // No room beside the editor: open as a drawer over it instead of refusing (§4.1 narrow windows).
    if (work.classList.contains(`auto-${which}`)) return toggleDrawer(which);
    closeDrawer();
    DT.pop.close();
    const focused = pane.contains(document.activeElement), old = sideFold.get(which), style = getComputedStyle(work);
    const from = pane.getBoundingClientRect().width, expanded = parseFloat(style.getPropertyValue(`--${which}`)) || p[which];
    const closed = !p[key], dest = closed ? 44 : expanded;
    const trackProp = `--track-${which}`, revealProp = `--reveal-${which}`;
    const reveal = old ? Number(style.getPropertyValue(revealProp)) : (closed ? 1 : 0);
    if (closed && !old && sideBody(pane)) pane._foldScroll = sideBody(pane).scrollTop;
    p[key] = !p[key];
    work.classList.toggle(`${which}-closed`, p[key]);
    if (reduceFoldMotion.matches || from < 1 || Math.abs(dest - from) < 2 || !work.animate || !window.CSS?.registerProperty) {
      endSideFold(which);
      if (focused) focusSide(pane, closed);
      if (!closed && sideBody(pane) && pane._foldScroll != null) sideBody(pane).scrollTop = pane._foldScroll;
      if (which === "right") paintLive();
      return;
    }
    work.classList.add(`${which}-folding`);
    labelSideRail(pane, which, closed);
    if (focused) focusSide(pane, true);
    pane.querySelectorAll(":scope > :is(.side-h, .side-body, .insp-h, .insp-body)").forEach((el) => { el.inert = true; });
    old?.track.cancel(); old?.fade.cancel();
    const full = parseFloat(style.getPropertyValue(closed ? "--fold-side-close" : "--fold-side-open"));
    const duration = full * Math.min(1, Math.abs(dest - from) / Math.max(1, expanded - 44));
    const easing = style.getPropertyValue(closed ? "--fold-ease-out" : "--ease").trim();
    const track = work.animate([{ [trackProp]: `${from}px` }, { [trackProp]: `${dest}px` }], { duration, easing, fill: "both" });
    const delay = !old && !closed ? 40 : 0;
    const end = closed ? 0 : 1;
    const fade = work.animate([{ [revealProp]: reveal }, { [revealProp]: end }],
      { duration: Math.max(0, Math.min(duration - delay, (closed ? 100 : 140) * Math.abs(end - reveal))), delay, easing: style.getPropertyValue("--ease").trim(), fill: "both" });
    const fold = { work, pane, track, fade };
    sideFold.set(which, fold);
    if (!closed && sideBody(pane) && pane._foldScroll != null) sideBody(pane).scrollTop = pane._foldScroll;
    track.finished.then(() => {
      if (sideFold.get(which) !== fold) return;
      endSideFold(which, fold);
      if (which === "right" && work.isConnected) paintLive();
    }, () => {});
  }

  function refresh() { renderSide(); DT.editor.render(); renderInspector(); renderQueue(); markSaved(); }
  function markSaved() {
    // With live data the autosave owns the indicator; a change only schedules a save.
    if (DT.live) { DT.sync.touch(); return; }
    const el = $("#saved"); if (!el) return;
    S().edited = Date.now();
    // Quiet autosave (§4.11): nothing while typing, “已保存” one second after the last change.
    el.classList.add("is-dirty");
    clearTimeout(markSaved.t);
    markSaved.t = setTimeout(() => $("#saved")?.classList.remove("is-dirty"), 1000);
  }

  // ---------- events ----------
  function bind() {
    const d = $("#desk");
    d.addEventListener("click", (e) => {
      const t = e.target;
      const bulk=t.closest("[data-bulk]"),picked=t.closest("[data-picked]");
      if(bulk)return changeLinks(S(),bulk.dataset.bulk==="1");
      if(t.closest("[data-delete-picked]"))return deleteSegs([...ui.sel]);
      if(picked)return picked.dataset.picked==="cancel"?cancelBatch():changeLinks(S(),picked.dataset.picked==="1",new Set(ui.sel),"所选");
      const act = t.closest("[data-act]")?.dataset.act;
      if (act === "clip-pack") return packClips(S());
      if (act === "clip-download") {
        const s=S(),c=M.card(s,$("#insp").dataset.card);
        if(!c)return DT.toast("当前版本已变化");
        const file=clipFile(s,M.seg(s,c.seg)||cur(),c);
        if(!file.url)return DT.toast(file.reason);
        return downloadLink(file.url,file.name);
      }
      if (act === "shelf") return DT.app.showShelf();
      if (t.closest("#saved.is-error")) return DT.sync.save().catch(() => {});
      if (act === "settings") return DT.views.seriesSettings();
      if (act === "global-lora") return DT.views.seriesSettings("lora");
      if (act === "queue") return DT.views.queue(t.closest("[data-act]"));
      if (act === "pause") {
        if (DT.live) return DT.api.pause(!DT.data.paused).then((r) => { DT.data.paused = r.paused; renderQueue(); DT.toast(r.paused ? "队列已暂停（正在跑的这一段会跑完）" : "队列已继续"); }).catch((e) => DT.toast(e.message));
        DT.data.paused = !DT.data.paused; render(); return DT.toast(DT.data.paused ? "队列已暂停" : "队列已继续");
      }
      if (act === "preview") return DT.views.preview();
      if (act === "shortcuts") return DT.views.shortcuts();
      if (act === "batch") return batchGenerate();
      if (act === "batch-menu") return batchMenu(t.closest("[data-act]"));
      if (act === "add-act") {
        DT.history.push("新建一幕"); const s = S(), a = { id: DT.u.uid("a"), title: `第${"一二三四五六七八九十"[s.acts.length] || s.acts.length + 1}幕`, scenes: [{ id: DT.u.uid("sc"), title: "新场", segments: [] }] };
        s.acts.push(a); renderSide(); $(`#side [data-act-id="${a.id}"]`)?.scrollIntoView({ block: "nearest" }); setTimeout(() => renameHead("act", a.id), 20); return;
      }
      const action=t.closest("[data-favorite-id],[data-adopt-id]");
      if(action) {
        const g=cur(),s=S();
        if(action.disabled || action.closest(".quick-versions")?.dataset.segment!==g?.id) return;
        if(action.hasAttribute("data-favorite-id")) return markVersion(action);
        const id=action.dataset.adoptId;
        if(id!==$("#insp")?.dataset.card || id===g.cover || g.job || !canAdopt(M.allTakes(s,g).find(v=>v.id===id))) return;
        action.disabled=true;
        return pickCover(g,id).finally(()=>{if(action.isConnected) action.disabled=false;});
      }
      const problem=t.closest("#insp [data-job-error]");
      if(problem) return DT.views.jobError(problem.dataset.jobError);
      const quick = t.closest("#insp [data-version-index]");
      if (quick) {
        if (quick.closest(".quick-versions").dataset.segment===cur()?.id && quick.getAttribute("aria-pressed")!=="true")
          inspectVersion(quick.dataset.versionId);
        return;
      }
      if (act==="return-live") return returnLive();
      if (act==="back-cover") return inspectVersion(cur().cover);
      const pm = t.closest("[data-pmode]"); if (pm) {
        if(pm.disabled || pm.getAttribute("aria-pressed")==="true")return;
        ui.ab=null; ui.pmode=pm.dataset.pmode; renderInspector();
        $("#insp [data-pmode][aria-pressed=true]")?.focus({preventScroll:true});
        return;
      }
      if (act === "new-version") return newVersion(cur().id);
      if (act === "draft-here") return DT.editor.generate("draft", cur().id);
      if (act === "board") return setView("board");
      if (act === "copy-prompt") { navigator.clipboard?.writeText(M.card(S(), $("#insp").dataset.card).prompt); return DT.toast("已复制提示词"); }
      if (act === "copy-seed") {
        const c = M.card(S(), $("#insp").dataset.card);
        if (!c || !navigator.clipboard) return DT.toast("无法访问剪贴板");
        return navigator.clipboard.writeText(t.closest("[data-act]").dataset.value ?? String(c.seed)).then(() => DT.toast("已复制种子"), () => DT.toast("无法访问剪贴板"));
      }
      if (act === "expand-prompt") {
        const button = t.closest("button"), pre = $("#inspPrompt"), open = pre.classList.contains("is-clamped");
        ui.openPrompt = open ? $("#insp").dataset.card : null;
        const start=pre.getBoundingClientRect().height;
        pre._resize?.cancel();
        pre.classList.toggle("is-clamped", !open);
        const end=pre.getBoundingClientRect().height;
        const settle=()=>{if(!open&&button.isConnected)button.scrollIntoView({block:"nearest"})};
        if(pre.animate && Math.abs(start-end)>1 && !matchMedia("(prefers-reduced-motion: reduce)").matches){
          const style=getComputedStyle(pre);
          const motion=pre.animate([{maxHeight:start+"px"},{maxHeight:end+"px"}],{
            duration:parseFloat(style.getPropertyValue(open?"--fold-inline-open":"--fold-inline-close")),
            easing:style.getPropertyValue(open?"--ease":"--fold-ease-out").trim()
          });
          pre._resize=motion;
          motion.finished.then(settle,()=>{});
        }else settle();
        button.setAttribute("aria-expanded", String(open));
        button.textContent = open ? "收起提示词" : "展开全部";

        return;
      }
      if (act === "retry-record") { const rc = M.card(S(), $("#insp").dataset.card); if (rc) { rc._recError = null; renderInspector(); } return; }
      if (act === "compare") return compare(cur(), M.card(S(), $("#insp").dataset.card));
      if (act === "retry") return DT.live ? DT.sync.retrySeg(cur().id) : DT.editor.generate("full", cur().id);
      if (act === "copy-error") { navigator.clipboard?.writeText(S().cards.filter((c) => c.seg === cur().id && c.error).pop()?.error || ""); return DT.toast("已复制报错"); }
      const cact = t.closest("[data-cact]")?.dataset.cact;
      if (cact) {
        const cid = t.closest(".source-draft")?.dataset.sourceId || $("#insp").dataset.card;
        if (cact === "more") return DT.menu.atElement(cardMenu(cur(), cid), t.closest("[data-cact]"));
        return cardAction(cact, cur(), cid);
      }
      const v = t.closest("[data-v]"); if (v) return setView(v.dataset.v);
      if (t.closest("#side [data-row-density-reset]")) return setRowDensity(ROW_DENSITY.def);
      const col = t.closest("[data-collapse]"); if (col) return toggleSide(col.dataset.collapse);
      const go = t.closest("[data-goseg]");
      if (go) {
        selectSeg(go.dataset.goseg);
        if (go.dataset.sourceCard) { ui.inspect = go.dataset.sourceCard; renderInspector(); }
        return;
      }
      const lr = t.closest("[data-look-ref]");
      if (lr) {
        const [k, ...parts] = lr.dataset.lookRef.split(":"), id = parts.join(":");
        const it = DT.data.library[k].find((x) => x.id === id);
        if (!it) return;
        const title = lr.dataset.recordName || it.name;
        return DT.player.quickLook(k === "video" ? { title, src: it.src, poster: it.poster, context: { title } }
          : k === "image" ? { title, img: it.src } : { title, img: "assets/shot1.jpg" });
      }
      if (t.closest("[data-add-scene]")) return addScene(t.closest("[data-add-scene]").dataset.addScene);
      if (t.closest("[data-add-seg]")) return addSegToScene(t.closest("[data-add-seg]").dataset.addSeg);
      const hm = t.closest("[data-hmenu]"); if (hm) { const [k, id] = hm.dataset.hmenu.split(":"); return DT.menu.atElement(headMenu(k, id), hm); }
      // Title text: second click on the same title renames (Explorer); the arrow folds.
      const ht = t.closest("[data-rn-act], [data-rn-scene]");
      if (ht && !t.closest("input")) {
        const key = ht.dataset.rnAct ? `act:${ht.dataset.rnAct}` : `scene:${ht.dataset.rnScene}`;
        if (ui.headSel === key && e.detail === 1) { clearTimeout(ui.headT); ui.headT = setTimeout(() => renameHead(...key.split(":")), 380); return; }
        ui.headSel = key; $$("#side .is-head-sel").forEach((x) => x.classList.remove("is-head-sel")); ht.closest(".act-h, .scene-h").classList.add("is-head-sel"); return;
      }
      const fa = t.closest("[data-fold]"); if (fa && !t.closest("input, button")) return foldHead(S().acts.find((x) => x.id === fa.dataset.fold), fa.dataset.fold);
      const fs = t.closest("[data-fold-scene]"); if (fs && !t.closest("input, button")) return foldHead(S().acts.flatMap((a) => a.scenes).find((x) => x.id === fs.dataset.foldScene), fs.dataset.foldScene);
      const stk = t.closest("[data-stack]");
      if (stk) { const id = stk.dataset.stack; if (S().ui.seg !== id) selectSeg(id); return openStack(id, $(`#side [data-stack="${id}"]`)); }
      const jn = t.closest("#side [data-join]");
      if (jn) { const s = S(), g = M.seg(s, jn.dataset.join), above = M.prevSeg(s, g); return setLink(g.id, g.after !== above?.id); }
      const row = t.closest("#side [data-seg], .rail [data-seg]"); if (row) return selectSeg(row.dataset.seg, e);
    });
    d.addEventListener("dblclick", (e) => {
      const a = e.target.closest("[data-rn-act]"), sc = e.target.closest("[data-rn-scene]");
      if (a || sc) { clearTimeout(ui.headT); return a ? renameHead("act", a.dataset.rnAct) : renameHead("scene", sc.dataset.rnScene); }
      const row = e.target.closest("#side .row");
      if (row && !e.target.closest("[data-stack]")) setTimeout(() => $("#editor .ed-prompt textarea")?.focus(), 10);
    });
    document.addEventListener("keydown",e=>{
      if(e.defaultPrevented||DT.u.composing(e)||DT.menu.isOpen()||!(e.key==="ContextMenu"||e.shiftKey&&e.key==="F10"))return;
      if(e.target.closest("input,textarea,[contenteditable]"))return;
      const el=e.target.closest("#insp .version-cell,.stack-pop [data-card],[data-ov-play],[data-path],[data-route],[data-lc],[data-lgo],.pvr [data-pi]");
      if(!el)return;
      e.preventDefault();e.stopPropagation();
      const r=el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.left+8,clientY:r.bottom-2}));
    },true);
    d.addEventListener("contextmenu", (e) => {
      const cell=e.target.closest("#insp .version-cell");
      if(cell){
        const g=cur(),id=cell.querySelector("[data-version-id]")?.dataset.versionId;
        if(!id||cell.closest(".quick-versions")?.dataset.segment!==g?.id)return;
        e.preventDefault();DT.menu.show(cardMenu(g,id),e.clientX,e.clientY,cell.querySelector("[data-version-id]"));return;
      }
      const row = e.target.closest("#side .row");
      if (row) { e.preventDefault(); if (!ui.sel.has(row.dataset.seg) && S().ui.seg !== row.dataset.seg) selectSeg(row.dataset.seg); DT.menu.show(segMenu(row.dataset.seg), e.clientX, e.clientY); return; }
      const act = e.target.closest(".act-h"), sc = e.target.closest(".scene-h");
      if (act) { e.preventDefault(); DT.menu.show(headMenu("act", act.dataset.fold), e.clientX, e.clientY); }
      else if (sc) { e.preventDefault(); DT.menu.show(headMenu("scene", sc.dataset.foldScene), e.clientX, e.clientY); }
    });
    d.addEventListener("input", (e) => {
      if (e.target.matches("#side [data-row-density-slider]")) return setRowDensity(e.target.valueAsNumber);
      if (e.target.matches("#side .side-h input")) { ui.filter = e.target.value; const pos = e.target.selectionStart; renderSide(); const i = $("#side .side-h input"); i.focus(); i.setSelectionRange(pos, pos); }
    });
    // Drag segments to reorder within / across scenes.
    d.addEventListener("dragstart", (e) => { const r = e.target.closest?.("#side .row"); if (!r) return; e.dataTransfer.setData("text/x-dt-seg", r.dataset.seg); e.dataTransfer.effectAllowed = "move"; r.classList.add("is-dragging"); });
    d.addEventListener("dragend", () => $$("#side .is-dragging, #side .drop-before, #side .drop-after").forEach((x) => x.classList.remove("is-dragging", "drop-before", "drop-after")));
    d.addEventListener("dragover", (e) => {
      if (![...e.dataTransfer.types].includes("text/x-dt-seg")) return;
      const r = e.target.closest("#side .row"); if (!r) return;
      e.preventDefault();
      $$("#side .drop-before, #side .drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
      const b = r.getBoundingClientRect(); r.classList.add(e.clientY < b.top + b.height / 2 ? "drop-before" : "drop-after");
    });
    d.addEventListener("drop", (e) => {
      const id = e.dataTransfer.getData("text/x-dt-seg"), r = e.target.closest("#side .row");
      if (!id || !r || r.dataset.seg === id) return;
      e.preventDefault();
      const s = S(), before = r.classList.contains("drop-before");
      DT.history.push("调整段落顺序");
      const from = M.where(s, id), [g] = from.scene.segments.splice(from.index, 1);
      const to = M.where(s, r.dataset.seg);
      to.scene.segments.splice(to.index + (before ? 0 : 1), 0, g);
      refresh();
      DT.toast("已调整顺序（接续关系不变）", { undo: true });
    });
    // Resizable split bars.
    d.addEventListener("pointerdown", (e) => {
      const sp = e.target.closest("[data-split]"); if (!sp) return;
      const side = sp.dataset.split, p = DT.data.prefs, x0 = e.clientX, work = $("#desk .work");
      // Ranges from §4.1; the editor keeps at least 560 px, so the bar stops there.
      const otherSide = side === "left" ? "right" : "left";
      const other = sideClosed(work, otherSide) ? 44 : sidePane(otherSide).offsetWidth;
      const [lo, hi0] = side === "left" ? [220, 520] : [280, 640], hi = Math.max(lo, Math.min(hi0, innerWidth - other - 560 - 8));
      if (sideClosed(work, side)) return;
      if (sideFold.has(side)) {
        const current = sidePane(side).getBoundingClientRect().width;
        p[side] = Math.max(lo, Math.min(hi, current));
        work.style.setProperty(`--${side}`, `${p[side]}px`);
        endSideFold(side);
      }
      const w0 = sidePane(side).offsetWidth;
      e.preventDefault(); sp.setPointerCapture(e.pointerId); document.body.classList.add("is-resizing");
      const mv = (ev) => { p[side+"Custom"] = true; p[side] = Math.max(lo, Math.min(hi, w0 + (side === "left" ? ev.clientX - x0 : x0 - ev.clientX))); $("#desk .work").style.setProperty(`--${side}`, `${p[side]}px`); DT.pop.reflow(); };
      const up = () => { for (const k of ["pointermove", "pointerup", "pointercancel"]) sp.removeEventListener(k, k === "pointermove" ? mv : up); document.body.classList.remove("is-resizing"); bind.fit?.(); };
      sp.addEventListener("pointermove", mv); sp.addEventListener("pointerup", up); sp.addEventListener("pointercancel", up);
    });
    d.addEventListener("dblclick", (e) => { const sp = e.target.closest("[data-split]"); if (!sp) return; const side = sp.dataset.split; endSideFold(side); DT.data.prefs[side+"Custom"] = false; DT.data.prefs[side] = side === "left" ? 280 : 340; $("#desk .work").style.setProperty(`--${side}`, `${DT.data.prefs[side]}px`); bind.fit?.(); });
    // Auto-collapse panels on narrow windows: inspector first, then the sidebar.
    const fit = () => {
      const w = innerWidth, p = DT.data.prefs, work = $("#desk .work"); if (!work) return;
      moveViewThumb(false);
      // Size from viewport on every fit. Never write automatic widths back to user preferences.
      const left = p.leftCustom || p.left !== 280 ? p.left : Math.round(Math.min(300, Math.max(220, w * .14)));
      const right = p.rightCustom || p.right !== 340 ? p.right : Math.round(Math.min(640, Math.max(292, w * .21)));
      work.style.setProperty("--left", left + "px");
      work.style.setProperty("--right", right + "px");
      const compact = w < 1440 || w - left - (p.rightClosed ? 44 : right) < 850;
      for (const [which, auto] of [["right", w < 1240 || w - right < 894], ["left", compact]]) {
        const pane = sidePane(which), wasClosed = sideClosed(work, which);
        const focused = pane?.contains(document.activeElement);
        if (work.classList.contains(`auto-${which}`) === auto) continue;
        // Room came back (or went away for another side): the drawer is no longer needed.
        if (drawer === which) closeDrawer();
        if (auto && !wasClosed && !sideFold.has(which) && sideBody(pane)) pane._foldScroll = sideBody(pane).scrollTop;
        work.classList.toggle(`auto-${which}`, auto);
        const closed = sideClosed(work, which);
        endSideFold(which);
        if (focused && wasClosed !== closed) focusSide(pane, closed);
        if (!closed && sideBody(pane) && pane._foldScroll != null) sideBody(pane).scrollTop = pane._foldScroll;
      }
    };
    addEventListener("resize", fit); fit();
    reduceFoldMotion.addEventListener("change", ({ matches }) => {
      if (!matches) return;
      endSideFold("left"); endSideFold("right"); paintLive();
    });
    bind.fit = fit;
  }

  function key(e) {
    const s = S(), g = cur(), segs = M.segments(s);
    const k = e.key.toLowerCase();
    // Modifier shortcuts work everywhere (but leave text editing defaults alone).
    if (e.altKey && !e.ctrlKey) {
      if (k === "1") { setView("edit"); return true; }
      if (k === "2") { setView("board"); return true; }
      if (k === "3") { if(g)DT.editor.castDialog("image");else DT.reference.manage(S()); return true; }
      if (e.key === "[") { toggleSide("left"); return true; }
      if (e.key === "]") { toggleSide("right"); return true; }
      if (e.key === ",") { DT.views.seriesSettings(); return true; }
      if (k === "n") { addSeg(g.id); return true; }
      if (k === "d") { newVersion(g.id); return true; }
      if (k === "l") { setLink(g.id, g.after !== M.prevSeg(s, g)?.id); return true; }
    }
    if (e.ctrlKey && e.altKey && e.key === "Enter") { batchGenerate(); return true; }
    if (e.ctrlKey && e.key === "Enter") { DT.editor.generate(e.shiftKey ? "full" : "draft", g.id); return true; }
    if (e.ctrlKey && k === "/") { DT.views.shortcuts(); return true; }
    if (DT.u.isText(e.target)) return false;
    if (e.ctrlKey && k === "z") { e.shiftKey ? DT.history.redo() : DT.history.undo(); return true; }
    if (ui.view !== "edit") return false;
    if (e.ctrlKey && k === "y") { DT.history.redo(); return true; }
    if (e.ctrlKey && k === "f") { $("#side .side-h input")?.focus(); return true; }
    if (e.ctrlKey && k === "a" && e.target.closest?.("#side")) { segs.forEach((x) => ui.sel.add(x.id)); renderSide(); return true; }
    const inSide = !!e.target.closest?.("#side") || e.target === document.body || e.target.closest?.("#editor") && !DT.u.isText(e.target);
    if (!inSide) return false;
    if (e.target.closest?.("button, summary") && (e.key === "Enter" || e.key === " ")) return false;
    const i = segs.indexOf(g);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const n = segs[Math.max(0, Math.min(segs.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (n) selectSeg(n.id, { shiftKey: e.shiftKey, ctrlKey: false });
      return true;
    }
    if (e.key === "Enter") { openStack(g.id, $(`#side [data-stack="${g.id}"]`)); return true; }
    if (e.key === " ") { const c = M.cover(s, g); if (c) lookCard(g, c); return true; }
    if (e.key === "F2") {
      // An act / scene title selected in the sidebar renames that; otherwise the segment title.
      if (ui.headSel && $("#side .is-head-sel")) { renameHead(...ui.headSel.split(":")); return true; }
      $("#editor .ed-title input")?.focus(); $("#editor .ed-title input")?.select(); return true;
    }
    if (e.key === "Delete") { deleteSegs(ui.sel.size ? [...ui.sel] : [g.id]); return true; }
    if (e.shiftKey && e.key === "F10") { DT.menu.atElement(segMenu(g.id), $(`#side [data-seg="${g.id}"]`)); return true; }
    return false;
  }

  DT.desk = { isFavorite, refineWait, refineChain, pickRange,paintBatch,cancelBatch,linkMenu,changeLinks,cardMenu, routeMenu, packClips, render, bind, key, refresh, redraw, redrawStatus, paintLive, renderSide, renderInspector, renderQueue, selectSeg, setView, openStack, pickCover, segMenu, setLink, ui, STATUS, markSaved, hlPrompt, cardAction };
})();
