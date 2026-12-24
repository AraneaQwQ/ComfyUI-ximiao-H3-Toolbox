// One player for every video in the app (plan §6). Frame grabs happen in the browser:
// draw the current frame to a canvas at the video's own resolution, nothing is uploaded
// until the user chooses to keep it.
(() => {
  const DT = window.DT, { h, esc, clamp } = DT.u;
  const FPS = 24;
  const frameTime = (time, duration, delta) => clamp((Math.floor(time * FPS) + delta + 0.5) / FPS, 0, Math.max(0, (duration || 0) - 0.5 / FPS));
  const live = new Set();
  let grabs = []; // recent captures shown in the grab popover (max 5)

  const tc = (t) => { const f = Math.round(t * FPS), s = Math.floor(f / FPS); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.${String(f % FPS).padStart(2, "0")}`; };

  // One control bar for every player (§6): same order, icons and tips everywhere. Optional
  // `extra` goes before the volume button (compare adds its audio source and zoom reset).
  function barHtml({ compact = false, extra = "", loop = true } = {}) {
    return `<div class="pl-bar">
        <button class="icon-btn sm" data-pl="play" data-tip="播放" data-kbd="Space" aria-label="播放"><i class="pi pi-play"></i></button>
        ${compact ? "" : `<button class="icon-btn sm" data-pl="prev" data-tip="上一帧" data-kbd="," aria-label="上一帧"><i class="pi pi-step-backward"></i></button>
        <button class="icon-btn sm" data-pl="next" data-tip="下一帧" data-kbd="." aria-label="下一帧"><i class="pi pi-step-forward"></i></button>`}
        <span class="pl-time">0:00.00</span>
        <div class="pl-track"><div class="pl-marks"></div><div class="pl-fill"></div><div class="pl-knob"></div><div class="pl-hover"></div></div>
        <span class="pl-dur">0:00</span>
        ${compact ? "" : `<button class="icon-btn sm" data-pl="loop" data-tip="循环播放" aria-pressed="${loop}" aria-label="循环"><i class="pi pi-sync"></i></button>`}
        ${extra}
        <button class="icon-btn sm" data-pl="mute" data-tip="静音" aria-label="静音"><i class="pi pi-volume-up"></i></button>
        <button class="icon-btn sm pl-grab" data-pl="grab" data-tip="截取当前画面作为参考图" data-kbd="S" aria-label="截取画面"><i class="pi pi-camera"></i></button>
        <button class="icon-btn sm" data-pl="full" data-tip="全屏" data-kbd="F" aria-label="全屏"><i class="pi pi-window-maximize"></i></button>
        <button class="icon-btn sm pl-more" data-tip="更多播放控制" aria-label="更多播放控制" aria-haspopup="dialog" aria-expanded="false"><i class="pi pi-ellipsis-h"></i></button>
      </div>`;
  }
  document.addEventListener("click", (e) => {
    const anchor = e.target.closest?.(".pl-more"); if (!anchor) return;
    const bar = anchor.closest(".pl-bar"), box = h('<div class="pop-body pl-more-list"></div>');
    for (const b of bar.querySelectorAll('[data-pl]:not([data-pl=play]), [data-aud], [data-vc=reset]:not([hidden])')) {
      const item = h('<button class="btn is-ghost sm"></button>');
      item.dataset.playAction = b.dataset.pl || b.dataset.aud || b.dataset.vc;
      const icon = b.querySelector(".pi"); if (icon) item.append(icon.cloneNode());
      item.append(b.dataset.tip || b.getAttribute("aria-label") || b.textContent);
      if (b.hasAttribute("aria-pressed")) item.setAttribute("aria-pressed", b.getAttribute("aria-pressed"));
      item.onclick = () => { DT.pop.close(); anchor.focus(); b.click(); };
      box.append(item);
    }
    const pop = DT.pop.open(anchor, box, { side: "top", align: "end", onClose: (reason) => {
      anchor.setAttribute("aria-expanded", "false");
      if (reason === "esc") anchor.focus();
    } });
    if (pop) {
      pop.setAttribute("aria-label", "更多播放控制");
      anchor.setAttribute("aria-expanded", "true");
      box.querySelector("button")?.focus();
    }
  });
  // Browser full screen on the player frame itself; the button follows `fullscreenchange` (Esc included).
  function toggleFull(el) {
    if (document.fullscreenElement === el) document.exitFullscreen?.();
    else el.requestFullscreen?.().catch(() => DT.toast("浏览器拒绝了全屏"));
  }
  document.addEventListener("fullscreenchange", () => {
    document.querySelectorAll(".player, .vc, .pvr").forEach((el) => {
      const on = document.fullscreenElement === el;
      el.classList.toggle("is-fs", on);
      const b = el.querySelector("[data-pl=full]");
      if (b) { b.dataset.tip = on ? "退出全屏" : "全屏"; b.setAttribute("aria-label", b.dataset.tip); b.querySelector(".pi").className = `pi ${on ? "pi-window-minimize" : "pi-window-maximize"}`; }
    });
  });
  const setPlayIcon = (el, playing) => {
    el.querySelectorAll("[data-pl=play] .pi, .pl-big .pi").forEach((i) => (i.className = `pi ${playing ? "pi-pause" : "pi-play"}`));
    const b = el.querySelector("[data-pl=play]"); if (b) b.dataset.tip = playing ? "暂停" : "播放";
  };
  const setMuteIcon = (el, muted) => {
    const b = el.querySelector("[data-pl=mute]"); if (!b) return;
    b.querySelector(".pi").className = `pi ${muted ? "pi-volume-off" : "pi-volume-up"}`; b.dataset.tip = muted ? "取消静音" : "静音";
  };
  // Progress track: drag to seek, hover shows the timecode only (no thumbnails, §6.1).
  function bindTrack(track, { seek, duration }) {
    const hover = track.querySelector(".pl-hover");
    const at = (x) => { const r = track.getBoundingClientRect(); return clamp((x - r.left) / r.width, 0, 1); };
    track.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation(); seek(at(e.clientX)); track.setPointerCapture(e.pointerId);
      const mv = (ev) => seek(at(ev.clientX));
      const up = () => { track.removeEventListener("pointermove", mv); track.removeEventListener("pointerup", up); track.removeEventListener("pointercancel", up); };
      track.addEventListener("pointermove", mv); track.addEventListener("pointerup", up); track.addEventListener("pointercancel", up);
    });
    track.addEventListener("pointermove", (e) => { const p = at(e.clientX), d = duration(); hover.style.left = `${p * 100}%`; hover.textContent = d ? tc(p * d) : ""; });
  }
  const paintTrack = (el, t, d) => {
    const p = d ? clamp(t / d, 0, 1) : 0;
    el.querySelector(".pl-fill").style.width = `${p * 100}%`; el.querySelector(".pl-knob").style.left = `${p * 100}%`;
    el.querySelector(".pl-time").textContent = tc(t || 0);
    el.querySelector(".pl-dur").textContent = d ? tc(d).replace(/\.\d+$/, "") : "0:00";
  };

  function create({ src, poster, context = {}, compact = false, autoplay = false, loop = true }) {
    const el = h(`<div class="player${compact ? " is-compact" : ""}" tabindex="0">
      <div class="pl-stage"><video playsinline preload="none" ${loop ? "loop" : ""} ${poster ? `poster="${poster}"` : ""}></video>
        <button class="pl-big" data-tip="播放" aria-label="播放"><i class="pi pi-play"></i></button></div>
      ${barHtml({ compact, loop })}</div>`);
    const v = el.querySelector("video"), track = el.querySelector(".pl-track");
    let loaded = false, destroyed = false, autoTimer;
    const load = () => {
      if (destroyed || loaded || !src) return;
      v.src = src;
      loaded = true;
      live.add(api);
      // A fast scroll may skip the entire visible interval between observer callbacks.
      io.observe(el);
    };
    const sync = () => { paintTrack(el, v.currentTime, v.duration || 0); el.classList.toggle("is-playing", !v.paused); setPlayIcon(el, !v.paused); };
    const play = () => { load(); live.forEach((p) => p !== api && p.pause()); v.play().catch(() => {}); };
    const toggle = () => (v.paused ? play() : v.pause());
    const step = (n) => { load(); v.pause(); v.currentTime = frameTime(v.currentTime, v.duration, n); };
    const api = {
      el, video: v, context, play, pause: () => v.pause(), toggle, step, load, grab: () => grab(api),
      destroy() {
        destroyed = true;
        clearTimeout(autoTimer);
        if (document.fullscreenElement === el) document.exitFullscreen?.();
        api.release();
        el.remove();
      },
      release() {
        if (!loaded) return;
        io.disconnect();
        v.pause();
        v.removeAttribute("src");
        v.load();
        loaded = false;
        live.delete(api);
      },
    };
    el._player = api;
    ["timeupdate", "play", "pause", "loadedmetadata", "seeked"].forEach((ev) => v.addEventListener(ev, sync));
    el.querySelector(".pl-big").addEventListener("click", (e) => { e.stopPropagation(); toggle(); });
    v.addEventListener("click", toggle);
    el.querySelector(".pl-bar").addEventListener("click", (e) => {
      const b = e.target.closest("[data-pl]"); if (!b) return;
      e.stopPropagation();
      const k = b.dataset.pl;
      if (k === "play") toggle(); else if (k === "prev") step(-1); else if (k === "next") step(1);
      else if (k === "loop") { v.loop = !v.loop; b.setAttribute("aria-pressed", v.loop); }
      else if (k === "mute") { v.muted = !v.muted; setMuteIcon(el, v.muted); }
      else if (k === "grab") grab(api);
      else if (k === "full") toggleFull(el);
    });
    bindTrack(track, { seek: (p) => { load(); if (v.duration) v.currentTime = p * v.duration; }, duration: () => v.duration || 0 });
    el.addEventListener("keydown", (e) => {
      if (DT.u.isText(e.target)) return;
      const k = e.key;
      if (k === " ") { if (e.target.closest("button")) return; toggle(); }
      else if (k === ",") step(-1); else if (k === ".") step(1);
      else if (k === "ArrowLeft") { load(); v.currentTime = Math.max(0, v.currentTime - 1); }
      else if (k === "ArrowRight") { load(); v.currentTime = Math.min(v.duration || 0, v.currentTime + 1); }
      else if (k.toLowerCase() === "f" && !e.ctrlKey && !e.altKey) toggleFull(el);
      else if (k.toLowerCase() === "s" && !e.ctrlKey && !e.altKey) grab(api);
      else return;
      e.preventDefault(); e.stopPropagation();
    });
    // Free the decoder once the player scrolls out of view (not while it is full screen).
    const io = new IntersectionObserver((ents) => ents.forEach((en) => { if (!en.isIntersecting && document.fullscreenElement !== el) api.release(); }), { threshold: 0 });
    if (autoplay) autoTimer = setTimeout(() => { if (el.isConnected && !document.hidden) play(); }, 60);
    sync();
    return api;
  }

  // ---------- frame grab ----------
  const grab = (p) => grabVideo(p.video, p.context || {}, p.el.querySelector("[data-pl=grab]"), p.load);
  async function grabVideo(v, ctx = {}, anchor, load) {
    if (anchor && !anchor.getClientRects().length) anchor = anchor.closest(".pl-bar")?.querySelector(".pl-more");
    if (!v.getAttribute("src")) load?.();
    if (!v.getAttribute("src")) { DT.toast("这段视频还不能播放"); return; }
    if (v.readyState < 2) {
      v.preload = "auto"; v.load();
      const ok = await new Promise((r) => { v.addEventListener("loadeddata", () => r(true), { once: true }); v.addEventListener("error", () => r(false), { once: true }); setTimeout(() => r(false), 5000); });
      if (!ok) { DT.toast("画面还没加载出来，稍后再截"); return; }
    }
    if (ctx.signal?.aborted) return;
    const t = v.currentTime;
    const tail = v.duration && v.duration - t < 1;
    const c = document.createElement("canvas");
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext("2d").drawImage(v, 0, 0);
    let blob;
    try { blob = await new Promise((r, j) => { try { c.toBlob((b) => (b ? r(b) : j(new Error("empty"))), "image/png"); } catch (e) { j(e); } }); }
    catch { if (!ctx.signal?.aborted) DT.toast("浏览器不允许截取这段视频（需要通过 ComfyUI 地址打开）"); return; }
    if (ctx.signal?.aborted) return;
    const base = ctx.segTitle || ctx.title || "截帧";
    grabs.unshift({ id: DT.u.uid("g"), blob, url: URL.createObjectURL(blob), w: c.width, h: c.height, time: tc(t), name: `${base} · ${tc(t)}`, purpose: tail ? "尾帧" : "首帧",
      source: ctx.stage === "final" ? "精修" : ctx.stage === "draft" ? "草稿" : "视频" });
    grabs.splice(5).forEach(releaseGrab);
    showGrabs(anchor);
  }

  function showGrabs(anchor) {
    const purposes = ["首帧", "尾帧", "关键帧", "角色", "场景", "服装", "构图 / 分镜", "画风参考"];
    const box = h(`<div class="pop-body grab-pop"><div class="pop-title">已截取 ${grabs.length > 1 ? `${grabs.length} 张` : ""}</div><div class="grab-list"></div></div>`);
    const listEl = box.querySelector(".grab-list");
    const canAdd = !!DT.editor?.canAddImage?.();
    grabs.forEach((g, i) => {
      const row = h(`<div class="grab-row${i ? " is-old" : ""}">
        <img class="is-loaded" src="${g.url}" alt="" draggable="true">
        <div class="grab-form">
          <input class="field" value="${esc(g.name)}" aria-label="名称" maxlength="60">
          <div class="grab-line"><select class="field" aria-label="用途">${purposes.map((x) => `<option${x === g.purpose ? " selected" : ""}>${x}</option>`).join("")}</select>
            <span class="t3">${g.source} · ${g.w}×${g.h}</span></div>
          <div class="grab-acts">
            <button class="btn sm is-primary" data-g="add" ${canAdd ? "" : `disabled data-tip="${esc(DT.editor?.addImageReason?.() || "回到编排后可以加入出场")}"`}>加入这一段的出场</button>
            <button class="btn sm" data-g="lib"><i class="pi pi-bookmark"></i>只存入素材库</button>
            <button class="icon-btn sm" data-g="dl" data-tip="下载到本地" aria-label="下载"><i class="pi pi-download"></i></button>
          </div></div></div>`);
      row.querySelector("input").addEventListener("input", (e) => (g.name = e.target.value));
      row.querySelector("select").addEventListener("change", (e) => (g.purpose = e.target.value));
      row.querySelector("img").addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/x-dt-grab", g.id); e.dataTransfer.effectAllowed = "copy"; });
      row.addEventListener("click", async (e) => {
        const b = e.target.closest("[data-g]"); if (!b || b.disabled) return;
        if (b.dataset.g === "dl") { const a = document.createElement("a"); a.href = g.url; a.download = `${g.name}.png`; a.click(); return; }
        b.disabled = true;
        if (!await saveGrab(g, b.dataset.g === "add")) { b.disabled = false; return; }
        if (box.isConnected) {
          if (grabs.length && anchor?.isConnected) showGrabs(anchor);
          else DT.pop.close();
        }
      });
      listEl.append(row);
    });
    if (anchor && anchor.isConnected) DT.pop.open(anchor, box, { side: "top", align: "end", replace: true, cls: "is-grab" });
  }

  function releaseGrab(g) {
    // The demo library uses the same Blob URL as its image source.
    if (DT.data.library?.image?.some((it) => it.src === g.url)) return;
    URL.revokeObjectURL(g.url);
  }
  addEventListener("pagehide", (e) => {
    live.forEach((p) => p.release());
    if (!e.persisted) grabs.splice(0).forEach(releaseGrab);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) DT.player.pauseAll();
  });

  async function saveGrab(g, add) {
    if (g.saving || !grabs.includes(g)) return false;
    const owner = DT.model.series(), segment = owner?.ui?.seg;
    g.saving = true;
    try {
      const item = await keep(g);
      if (!item) return false;
      const current = DT.model.series();
      const attach = add && owner && current === owner && current.ui.seg === segment && DT.editor.canAddImage();
      if (attach) DT.editor.addImage(item.id, g.purpose);
      DT.toast(attach ? `已加入出场：${g.name}` : `已存入素材库：${g.name}`);
      const index = grabs.indexOf(g);
      if (index >= 0) {
        grabs.splice(index, 1);
        releaseGrab(g);
      }
      return true;
    } catch (e) {
      DT.toast(e.message || "保存截帧失败，请重试");
      return false;
    } finally { g.saving = false; }
  }

  // Upload once through ComfyUI's /upload/image and add the file to the series' image library (§6.3).
  async function keep(g) {
    if (!DT.live) {
      const item = { id: DT.u.uid("i"), name: g.name, src: g.url, purpose: g.purpose, note: "", fromGrab: true };
      DT.data.library.image.push(item);
      return item;
    }
    const safe = g.name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").slice(0, 50) || "截帧";
    const file = new File([g.blob], `${safe}.png`, { type: "image/png" });
    const [item] = await DT.sync.addFiles("image", [file], { name: g.name, purpose: g.purpose });
    if (item) item.fromGrab = true;
    return item || null;
  }
  const grabById = (id) => grabs.find((g) => g.id === id);
  // ---------- quick look (Space) ----------
  function quickLook({ title, sub, src, poster, img, context }) {
    const body = h(`<div class="ql"></div>`);
    let p = null;
    if (src) { p = create({ src, poster, context, autoplay: true }); body.append(p.el); }
    else body.append(h(`<img class="ql-img is-loaded" src="${img}" alt="">`));
    const d = DT.dialog.open({ resize:src?"video":"image",title, sub, body, width: 760, cls: "is-ql", onClose: () => p?.destroy() });
    if (p) setTimeout(() => p.el.focus(), 30);
    d.el.addEventListener("keydown", (e) => { if (e.key === " " && !p && !e.target.closest(".dlg-grip")) { e.preventDefault(); d.close(); } });
    return d;
  }

  DT.player = { create, quickLook, tc, frameTime, grabById, saveGrab, grabVideo, barHtml, bindTrack, paintTrack, setPlayIcon, setMuteIcon, toggleFull,
    pauseAll: () => { live.forEach((p) => p.pause()); document.querySelectorAll(".vc video, .pvr video").forEach((v) => v.pause()); }, liveCount: () => document.querySelectorAll("video[src]").length };
})();
