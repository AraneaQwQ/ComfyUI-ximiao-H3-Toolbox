// Video compare (plan §5.8): same interaction as ximiao Toolbox “H3 视频对比滑块”
// (web/long_video/video_compare.js) — stacked videos with a draggable split, synced playback,
// audio source left / right, wheel zoom 1–6× around the pointer. The control bar is the shared
// player bar (§6) plus the audio source and zoom reset; full screen is the browser's.
(() => {
  const DT = window.DT, { h, esc, clamp } = DT.u;
  const P = DT.player;

  // sources: [{ id, label, src, poster }]; pick: { left, right } source ids.
  function create({ sources, left, right, onPick, quick=false }) {
    const extra = `<div class="seg vc-audio" role="radiogroup" aria-label="音频来源"><button data-aud="l" aria-pressed="true" data-tip="听左侧">左</button><button data-aud="r" aria-pressed="false" data-tip="听右侧">右</button></div>
        <button class="icon-btn sm" data-vc="reset" data-tip="恢复 100% 缩放" hidden><i class="pi pi-search-minus"></i></button>`;
    const el = h(`<div class="vc" tabindex="0">
      <div class="vc-pick"><select class="field sm" data-side="l" aria-label="左侧视频"></select><i class="pi pi-arrows-h"></i><select class="field sm" data-side="r" aria-label="右侧视频"></select></div>
      <div class="vc-stage"><video class="vc-a" playsinline muted preload="auto"></video><div class="vc-b"><video playsinline muted preload="auto"></video></div>
        <div class="vc-line"><span class="vc-grip" role="slider" tabindex="0" aria-label="对比分割位置" aria-valuemin="0" aria-valuemax="100"><i class="pi pi-arrows-h"></i></span></div>
        <span class="vc-tag is-l"></span><span class="vc-tag is-r"></span><span class="vc-zoom" hidden></span></div>
      ${P.barHtml({ extra })}</div>`);
    const [A, B] = [el.querySelector(".vc-a"), el.querySelector(".vc-b video")];
    const stage = el.querySelector(".vc-stage"), clip = el.querySelector(".vc-b"), line = el.querySelector(".vc-line");
    let split = 0.5, raf = 0, audio = "l", muted = false, loop = true, zoom = 1, origin = [50, 50], pick = { l: left, r: right }, dead = false;
    const fill = (sel, cur) => { sel.innerHTML = sources.map((s) => `<option value="${esc(s.id)}"${s.id === cur ? " selected" : ""}>${esc(s.label)}</option>`).join(""); };
    const src = (id) => sources.find((s) => s.id === id) || sources[0];
    if(quick){
      el.classList.add("vc-quick");
      const swap=h('<button class="icon-btn sm" aria-label="交换 A 与 B" title="交换 A 与 B"><i class="pi pi-arrows-h"></i></button>');
      el.querySelector(".vc-pick i").replaceWith(swap);
      swap.addEventListener("click",()=>{
        [pick.l,pick.r]=[pick.r,pick.l];
        onPick?.({left:pick.l,right:pick.r});load();
      });
      for(const [side,name] of [["l","A"],["r","B"]]){
        const select=el.querySelector("[data-side="+side+"]");
        select.setAttribute("aria-label","选择 "+name+" 版本");
        const label=h('<label><b>'+name+'</b></label>');
        select.replaceWith(label);label.append(select);
      }
    }
    const load = () => {
      if(quick){ A.pause(); B.pause(); cancelAnimationFrame(raf); raf=0; }
      const l = src(pick.l), r = src(pick.r);
      fill(el.querySelector("[data-side=l]"), l.id); fill(el.querySelector("[data-side=r]"), r.id);
      for (const [v, s] of [[A, l], [B, r]]) { if (v.dataset.src !== s.src) { v.src = s.src; v.dataset.src = s.src; if (s.poster && !quick) v.poster = s.poster; else v.removeAttribute("poster"); } }
      el.querySelector(".vc-tag.is-l").textContent = l.short || l.label; el.querySelector(".vc-tag.is-r").textContent = r.short || r.label;
      seek(0);
    };
    const setSplit = (p) => { split = clamp(p, 0, 1); clip.style.clipPath = `inset(0 0 0 ${split * 100}%)`; line.style.left = `${split * 100}%`; el.querySelector(".vc-grip").setAttribute("aria-valuenow", Math.round(split * 100)); };
    const setAudio = () => { A.muted = muted || audio !== "l"; B.muted = muted || audio !== "r"; el.querySelectorAll("[data-aud]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.aud === audio)); };
    const setZoom = (z, x = origin[0], y = origin[1]) => {
      zoom = clamp(z, 1, 6); origin = [clamp(x, 0, 100), clamp(y, 0, 100)];
      for (const v of [A, B]) { v.style.transform = `scale(${zoom})`; v.style.transformOrigin = `${origin[0]}% ${origin[1]}%`; }
      const zr = el.querySelector(".vc-zoom"); zr.hidden = zoom === 1; zr.textContent = `${Math.round(zoom * 100)}%`;
      el.querySelector("[data-vc=reset]").hidden = zoom === 1;
    };
    const dur = () => Math.min(A.duration || Infinity, B.duration || Infinity) || 0;
    const finite = () => (Number.isFinite(dur()) ? dur() : 0);
    const seek = (t) => { A.currentTime = t; B.currentTime = t; paint(); };
    const paint = () => {
      P.paintTrack(el, A.currentTime || 0, finite());
      P.setPlayIcon(el, !A.paused);
    };
    // Keep the right video locked to the left one while playing.
    const sync = () => {
      raf = 0; if (dead || A.paused) return paint();
      const d = dur();
      if (d && A.currentTime >= d - 0.03) { if (loop) seek(0); else { A.pause(); B.pause(); return paint(); } }
      if (Math.abs(B.currentTime - A.currentTime) > 0.075) B.currentTime = A.currentTime;
      paint(); raf = requestAnimationFrame(sync);
    };
    const play = () => { DT.player.pauseAll(); B.currentTime = A.currentTime; Promise.all([A.play(), B.play()]).catch(() => {}); if (!raf) raf = requestAnimationFrame(sync); };
    const toggle = () => (A.paused ? play() : (A.pause(), B.pause(), paint()));
    // Frame steps keep both sides on the same frame centre (§6.3).
    const step = (n) => { A.pause(); B.pause(); seek(P.frameTime(A.currentTime, finite(), n)); };
    // The grab takes whichever side the split shows more of.
    const grabSide = () => (split >= 0.5 ? A : B);
    el.addEventListener("click", (e) => {
      const a = e.target.closest("[data-aud]");
      if (a) { audio = a.dataset.aud; return setAudio(); }
      if (e.target.closest("[data-vc=reset]")) return setZoom(1, 50, 50);
      const b = e.target.closest("[data-pl]"); if (!b) return;
      const k = b.dataset.pl;
      if (k === "play") toggle(); else if (k === "prev") step(-1); else if (k === "next") step(1);
      else if (k === "loop") { loop = !loop; b.setAttribute("aria-pressed", loop); }
      else if (k === "mute") { muted = !muted; P.setMuteIcon(el, muted); setAudio(); }
      else if (k === "grab") { const v = grabSide(), s = src(split >= 0.5 ? pick.l : pick.r); P.grabVideo(v, { segTitle: s.label, stage: /精修/.test(s.label) ? "final" : /草稿/.test(s.label) ? "draft" : "" }, b); }
      else if (k === "full") P.toggleFull(el);
    });
    el.addEventListener("change", (e) => {
      const sd = e.target.dataset.side; if (!sd) return;
      const other=sd==="l"?"r":"l";
      if(quick && e.target.value===pick[other])pick[other]=pick[sd];
      pick[sd] = e.target.value; onPick?.({ left: pick.l, right: pick.r }); load();
    });
    P.bindTrack(el.querySelector(".pl-track"), { seek: (p) => seek(p * finite()), duration: finite });
    // Drag anywhere on the stage moves the split; the grip also takes ← →.
    stage.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const r = stage.getBoundingClientRect(); stage.setPointerCapture(e.pointerId);
      const mv = (ev) => setSplit((ev.clientX - r.left) / r.width); mv(e);
      const up = () => { stage.removeEventListener("pointermove", mv); stage.removeEventListener("pointerup", up); };
      stage.addEventListener("pointermove", mv); stage.addEventListener("pointerup", up);
    });
    el.querySelector(".vc-grip").addEventListener("keydown", (e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { setSplit(split + (e.key === "ArrowRight" ? 0.02 : -0.02)); e.preventDefault(); e.stopPropagation(); } });
    stage.addEventListener("wheel", (e) => { e.preventDefault(); const r = stage.getBoundingClientRect(); setZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), ((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100); }, { passive: false });
    el.addEventListener("keydown", (e) => {
      if (DT.u.isText(e.target) || e.target.closest(".vc-grip")) return;
      const k = e.key;
      if (k === " ") toggle(); else if (k === ",") step(-1); else if (k === ".") step(1);
      else if (k.toLowerCase() === "f" && !e.ctrlKey && !e.altKey) P.toggleFull(el);
      else return;
      e.preventDefault(); e.stopPropagation();
    });
    for (const v of [A, B]) v.addEventListener("loadedmetadata", () => {
      if (A.videoWidth && A.videoHeight) stage.style.aspectRatio = A.videoWidth + " / " + A.videoHeight;
      paint();
    });
    // Leaving full screen resets the zoom, as the Toolbox node does.
    const onFs = () => { DT.compare.full = document.fullscreenElement === el; if (!DT.compare.full) setZoom(1, 50, 50); };
    document.addEventListener("fullscreenchange", onFs);
    setSplit(0.5); setAudio(); load();
    const api = { el, destroy() { dead = true; cancelAnimationFrame(raf); document.removeEventListener("fullscreenchange", onFs); if (document.fullscreenElement === el) document.exitFullscreen?.(); for (const v of [A, B]) { v.pause(); v.removeAttribute("src"); v.load(); } el.remove(); } };
    el._compare = api;
    return api;
  }
  DT.compare = { create, full: false };
})();
