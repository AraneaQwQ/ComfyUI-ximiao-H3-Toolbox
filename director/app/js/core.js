// Shared helpers and UI primitives: tooltip, context menu, popover, dialog, toast, undo.
window.DT = window.DT || {};
(() => {
  const DT = window.DT;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const uid = (p = "x") => p + Math.random().toString(36).slice(2, 9);
  const pad = (n) => String(n).padStart(2, "0");
  const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const ago = (t) => {
    const d = Date.now() - t, dt = new Date(t), today = new Date();
    if (d < 6e4) return "刚刚";
    if (d < 36e5) return `${Math.floor(d / 6e4)} 分钟前`;
    if (dt.toDateString() === today.toDateString()) return `今天 ${clock(t)}`;
    const y = new Date(today); y.setDate(today.getDate() - 1);
    if (dt.toDateString() === y.toDateString()) return `昨天 ${clock(t)}`;
    return `${Math.max(2, Math.floor(d / 864e5))} 天前`;
  };
  const mmss = (sec) => `${Math.floor(sec / 60)}:${pad(Math.floor(sec % 60))}`;
  const deep = (o) => JSON.parse(JSON.stringify(o));
  const isText = (el) => !!el && (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT" ||
    (el.tagName === "INPUT" && !["range", "checkbox", "radio", "button"].includes(el.type)));
  // Card stills: real cards carry a /view URL, the offline demo a file name under assets/.
  const img = (c) => (!c || !c.img ? null : /[/?]/.test(c.img) ? c.img : `assets/${c.img}.jpg`);
  // IME boundaries can report isComposing=false on the first or last key.
  const composingFields = new WeakSet();
  document.addEventListener("compositionstart", e => composingFields.add(e.target), true);
  for (const type of ["compositionend", "focusout"])
    document.addEventListener(type, e => composingFields.delete(e.target), true);
  const composing = e => e.isComposing || e.keyCode === 229 || composingFields.has(e.target);

  DT.u = { composing, $, $$, esc, h, clamp, uid, pad, clock, ago, mmss, deep, isText, img };
  // Restore a scroll offset in a rebuilt list whose thumbnails may still be loading: re-apply as content grows,
  // until the user scrolls or ~1.5 s pass. `save(y)` receives user-driven positions only.
  DT.u.keepScroll = (el, want, save) => {
    let restoring = want > 0, user = false;
    const apply = () => { if (restoring && !user) el.scrollTop = want; if (el.scrollTop >= want - 1) restoring = false; };
    const stop = () => { user = true; restoring = false; };
    apply();
    el.addEventListener("load", apply, true);
    for (const k of ["wheel", "pointerdown", "keydown", "touchstart"]) el.addEventListener(k, stop, { passive: true });
    setTimeout(() => { restoring = false; }, 1500);
    el.addEventListener("scroll", () => { if (!restoring || user) save(el.scrollTop); }, { passive: true });
  };

  // Inline vertical fold (docs/director-fold-motion.md §3). `body` is a .fold-body directly under a fixed header.
  // Height and opacity animate from whatever is on screen now, so reversing mid-way continues smoothly.
  DT.fold = (() => {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    const OPEN = { size: 200, fade: [30, 120], ease: "cubic-bezier(.2, .8, .2, 1)" };
    // Closing keeps the content visible for most of the collapse; an early fade reads as an instant cut on tall panels.
    const SHUT = { size: 160, fade: [20, 130], ease: "cubic-bezier(.4, 0, .6, 1)" };
    function run(body, open, { trigger, prep, done } = {}) {
      const st = body._fold || (body._fold = { token: 0, anims: [] });
      const shown = !body.hidden && body.isConnected;
      const from = shown ? body.getBoundingClientRect().height : 0;
      const op = shown && from ? +getComputedStyle(body).opacity : 0;
      st.anims.forEach((a) => a.cancel()); st.anims = [];
      const token = ++st.token;
      if (!open && body.contains(document.activeElement)) trigger?.focus({ preventScroll: true });
      prep?.();
      body.hidden = false; body.inert = !open;
      const to = open ? body.getBoundingClientRect().height : 0;
      const end = () => {
        if (st.token !== token) return;
        body.classList.remove("is-folding");
        if (!open) body.hidden = true;
        done?.();
      };
      const span = Math.max(from, to), dist = Math.abs(to - from);
      if (reduce.matches || !span || dist < 2 || !body.animate) return end();
      const t = open ? OPEN : SHUT, k = Math.min(1, dist / span);
      body.classList.add("is-folding");
      const size = body.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: Math.max(60, t.size * k), easing: t.ease });
      const fade = body.animate([{ opacity: op }, { opacity: open ? 1 : 0 }], { delay: t.fade[0] * k, duration: Math.max(40, t.fade[1] * k), easing: OPEN.ease, fill: "both" });
      st.anims = [size, fade];
      size.finished.then(end, () => {});
    }
    // <details data-fold data-open> with a .fold-body after <summary>; keeps native open/toggle semantics.
    function details(d, open) {
      const body = d.querySelector(":scope > .fold-body"), sum = d.querySelector(":scope > summary");
      d.dataset.open = String(open);
      d.dispatchEvent(new CustomEvent("dt-fold", { bubbles: true, detail: { open } }));
      if (!body) { d.open = open; return; }
      run(body, open, { trigger: sum, prep: () => { if (open) d.open = true; }, done: () => { if (!open) d.open = false; } });
    }
    document.addEventListener("click", (e) => {
      const sum = e.target.closest?.("details[data-fold] > summary");
      if (!sum || e.target.closest("button, input, select, a, label")) return;
      e.preventDefault();
      const d = sum.parentElement;
      details(d, d.dataset.open !== "true");
    });
    return { run, details };
  })();

  const visible = (el) => el?.isConnected && el.getClientRects().length && !el.closest("[inert]") && getComputedStyle(el).visibility !== "hidden";
  const focus = (el) => { if (!visible(el) || el.matches(":disabled")) return false; el.focus(); return document.activeElement === el; };
  const tabbable = (root) => $$("button, input, select, textarea, a[href], summary, audio[controls], video[controls], [tabindex], [contenteditable=true]", root)
    .filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && visible(el));
  function cycleTab(e, root) {
    if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey) return false;
    const stops = tabbable(root), i = stops.indexOf(document.activeElement);
    if (i < 0 || (e.shiftKey ? i === 0 : i === stops.length - 1)) {
      e.preventDefault();
      focus((e.shiftKey ? stops.at(-1) : stops[0]) || root);
    }
    return true;
  }
  Object.assign(DT.u, { focus, cycleTab });

  // ---------- tooltip (500 ms, instant between neighbours) ----------
  const tip = h(`<div class="tip" role="tooltip"></div>`);
  function nameIcons(root) {
    const selector = "button[data-tip], [role=button][data-tip], [role=switch][data-tip]";
    const controls = root.matches?.(selector) ? [root, ...$$(selector, root)] : $$(selector, root);
    for (const el of controls) {
      const prior = el.dataset.tipLabel;
      if (el.hasAttribute("aria-labelledby") || (el.hasAttribute("aria-label") && el.getAttribute("aria-label") !== prior)) continue;
      if (el.textContent.trim() && prior === undefined) continue;
      if (el.dataset.tip === prior) continue;
      el.setAttribute("aria-label", el.dataset.tip);
      el.dataset.tipLabel = el.dataset.tip;
    }
  }
  document.addEventListener("DOMContentLoaded", () => {
    document.body.append(tip);
    nameIcons(document.body);
    new MutationObserver((entries) => {
      for (const entry of entries) {
        if (entry.type === "attributes") nameIcons(entry.target);
        else for (const node of entry.addedNodes) if (node.nodeType === Node.ELEMENT_NODE) nameIcons(node);
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-tip"] });
  });
  let tipFor = null, tipTimer = 0, tipHiddenAt = 0;
  const hideTip = () => { clearTimeout(tipTimer); if (tip.classList.contains("on")) tipHiddenAt = Date.now(); tip.classList.remove("on"); tipFor = null; };
  function showTip(el) {
    if (!el.isConnected) return;
    tip.innerHTML = `${esc(el.dataset.tip)}${el.dataset.kbd ? `<kbd>${esc(el.dataset.kbd)}</kbd>` : ""}`;
    tip.classList.add("on");
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, hh = tip.offsetHeight;
    let top = r.bottom + 6;
    if (top + hh > innerHeight - 6) top = r.top - hh - 6;
    tip.style.top = `${top}px`;
    tip.style.left = `${clamp(r.left + r.width / 2 - w / 2, 6, innerWidth - w - 6)}px`;
  }
  document.addEventListener("pointerover", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el === tipFor) return;
    clearTimeout(tipTimer);
    if (!el) { hideTip(); return; }
    const warm = tip.classList.contains("on") || Date.now() - tipHiddenAt < 400;
    tipFor = el;
    tip.classList.remove("on");
    tipTimer = setTimeout(() => showTip(el), warm ? 0 : 500);
  });
  document.addEventListener("pointerdown", hideTip, true);
  document.addEventListener("keydown", hideTip, true);
  DT.hideTip = hideTip;

  // Track only live overlays. Scroll events are captured on nested scrollers.
  document.addEventListener("scroll",hideTip,true);
  window.addEventListener("resize",hideTip);
  function anchorVisible(anchor) {
    if(!visible(anchor))return false;
    const r=anchor.getBoundingClientRect();
    let t=Math.max(0,r.top),l=Math.max(0,r.left),b=Math.min(innerHeight,r.bottom),right=Math.min(innerWidth,r.right);
    for(let el=anchor.parentElement;el;el=el.parentElement){
      const css=getComputedStyle(el);
      if(css.overflowX==="visible"&&css.overflowY==="visible")continue;
      const box=el.getBoundingClientRect();
      if(css.overflowY!=="visible"){t=Math.max(t,box.top+el.clientTop);b=Math.min(b,box.top+el.clientTop+el.clientHeight)}
      if(css.overflowX!=="visible"){l=Math.max(l,box.left+el.clientLeft);right=Math.min(right,box.left+el.clientLeft+el.clientWidth)}
    }
    const bar=anchor.closest(".ed-side")?.querySelector(".cast-toolbar");
    if(bar&&!bar.contains(anchor)&&anchor.closest("#cast")&&getComputedStyle(bar).position==="sticky")t=Math.max(t,bar.getBoundingClientRect().bottom);
    return b>t&&right>l;
  }
  function trackLayer(layer,anchor,update) {
    let frame=0,stopped=false,last="";
    const tick=()=>{
      if(stopped||!layer.isConnected)return;
      const el=anchor(),r=el?.getBoundingClientRect();
      const state=[r?.x,r?.y,r?.width,r?.height,layer.offsetWidth,layer.offsetHeight,innerWidth,innerHeight,el?.isConnected].join("/");
      if(last!==state){last=state;update()}
      if(!stopped)frame=requestAnimationFrame(tick);
    };
    const invalidate=e=>{if(!layer.contains(e.target))last=""};
    document.addEventListener("scroll",invalidate,true);
    frame=requestAnimationFrame(tick);
    return ()=>{stopped=true;cancelAnimationFrame(frame);document.removeEventListener("scroll",invalidate,true)};
  }
  function attachBox(box,anchor,gap=5){
    const r=anchor.getBoundingClientRect(),w=box.offsetWidth;
    const below=innerHeight-r.bottom-gap-6,above=r.top-gap-6;
    const menu=box.matches(".menu");
    const natural=menu?box.scrollHeight+box.offsetHeight-box.clientHeight:box.offsetHeight;
    const down=below>=natural||below>=above;
    if(menu){
      const room=Math.max(above,below);
      const limit=room>=100?Math.floor(room)+"px":"";
      if(box.style.maxHeight!==limit)box.style.maxHeight=limit;
    }
    const h=box.offsetHeight,y=down?r.bottom+gap:r.top-gap-h;
    box.style.left=clamp(r.left,6,Math.max(6,innerWidth-w-6))+"px";
    box.style.top=clamp(y,6,Math.max(6,innerHeight-h-6))+"px";
  }
  DT.anchorUI={trackLayer,anchorVisible,attachBox};
  // ---------- context menu ----------
  DT.menu = (() => {
    let open = [], origin = null, stop=null;
    const scrollAtOpen=new Map();
    const dismissOutsideScroll=e=>{
      const before=scrollAtOpen.get(e.target);
      if(before&&before[0]===e.target.scrollLeft&&before[1]===e.target.scrollTop)return;
      if(e.type==="resize"||!open.some(m=>m.contains(e.target))) close();
    };
    let hoverTimer;
    function clearHover() { clearTimeout(hoverTimer); }
    const close = (restore = false) => {
      clearHover();
      stop?.();stop=null;scrollAtOpen.clear();
      document.removeEventListener("scroll",dismissOutsideScroll,true);
      window.removeEventListener("resize",dismissOutsideScroll);
      open.forEach((m) => m.remove()); open = []; document.removeEventListener("pointerdown", outside, true);
      const el = origin; origin = null; if (restore) focus(el);
    };
    const outside = (e) => { if (!e.target.closest(".menu")) close(); };
    const enabled = (m) => $$(".menu-item:not([aria-disabled=true])", m);
    function activate(row) {
      $$(".menu-item.on", row.parentElement).forEach((el) => el.classList.remove("on"));
      row.classList.add("on"); focus(row);
    }
    function placeChild(menu, row) {
      const r = row.parentElement.getBoundingClientRect(), w = menu.offsetWidth;
      const right = innerWidth - r.right - 6, left = r.left - 6;
      const fits = Math.max(right,left) >= w;
      const x = right >= w || right >= left ? r.right : r.left - w;
      menu.style.left = clamp(x,6,Math.max(6,innerWidth-w-6))+"px";
      menu.style.top = clamp(row.getBoundingClientRect().top-5,6,Math.max(6,innerHeight-menu.offsetHeight-6))+"px";
      return fits;
    }
    function openChild(row, level, it, keyboard = false) {
      const r = row.getBoundingClientRect(), menu = build(it.sub, r.right + 2, r.top - 5, level + 1, row);
      if (!keyboard && !menu._fits) return trim(level+1);
      row.setAttribute("aria-expanded", "true");
      if (keyboard && enabled(menu).length) activate(enabled(menu)[0]);
    }
    function trim(level) {
      clearHover();
      for (const m of open.splice(level)) { m._parent?.setAttribute("aria-expanded", "false"); m.remove(); }
    }
    function build(items, x, y, level = 0, parent = null) {
      trim(level);
      const m = h(`<div class="menu" role="menu" tabindex="-1" aria-label="操作菜单"></div>`);
      const assetMenu=origin?.closest?.("#cast .tile,.bench-tile,.castdlg .cd-row,.castdlg .cd-lib-item");
      if(assetMenu)m.classList.add("asset-menu");
      m.addEventListener("scroll",()=>{if(open[level]===m)trim(level+1)});
      m._parent = parent;
      items.forEach((it, i) => {
        if (it === "-") { m.append(h(`<div class="menu-sep"></div>`)); return; }
        const row = h(`<div class="menu-item${it.danger ? " danger" : ""}${it.checked ? " checked" : ""}" role="menuitem" data-i="${i}"
          tabindex="-1" aria-disabled="${!!it.disabled}"${it.sub ? ' aria-haspopup="menu" aria-expanded="false"' : ""}><i class="pi ${it.checked ? "pi-check" : it.icon || ""}"></i><span>${esc(it.label)}</span>
          ${it.sub ? `<i class="pi pi-angle-right menu-sub"></i>` : it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : ""}</div>`);
        if (it.disabled && it.reason) row.dataset.tip = it.reason;
        row.addEventListener("pointerleave", clearHover);
        row.addEventListener("pointerenter", (event) => {
          m.querySelectorAll(".menu-item.on").forEach((x) => x.classList.remove("on"));
          row.classList.add("on");
          if (open[level+1]?._parent === row) return;
          trim(level + 1);
          if (it.sub && !it.disabled && event.pointerType === "mouse") {
            hoverTimer = setTimeout(() => {
              if (open[level] === m && row.matches(":hover")) openChild(row, level, it);
            }, 220);
          }
        });
        row.addEventListener("click", (e) => {
          e.stopPropagation();
          if (it.disabled) return;
          if (it.sub) return openChild(row, level, it, true);
          close(true);
          it.run?.();
        });
        m.append(row);
      });
      (document.fullscreenElement || document.body).append(m);
      const r = m.getBoundingClientRect();
      if (parent) m._fits = placeChild(m, parent);
      else {
        const left = x + r.width > innerWidth - 6 && !assetMenu ? x - r.width : x;
        m.style.left = clamp(left,6,Math.max(6,innerWidth-r.width-6))+"px";
        m.style.top = clamp(y,6,Math.max(6,innerHeight-r.height-6))+"px";
      }
      m._items = items;
      open.push(m);
      return m;
    }
    function show(items, x, y, anchor = document.activeElement, attached=false) {
      close();
      DT.hideTip();
      origin = anchor;
      const menu = build(items.filter((it, i, a) => !(it === "-" && (i === 0 || a[i - 1] === "-" || i === a.length - 1))), x, y);
      if(attached){
        const sync=()=>{
          if(!anchorVisible(anchor))return close();
          attachBox(menu,anchor);
          for(const child of open.slice(1)) placeChild(child,child._parent);
        };
        attachBox(menu,anchor);
        stop=trackLayer(menu,()=>anchor,sync);
      }else{
        // A previous scrollIntoView can deliver its event after contextmenu.
        for(let node=anchor;node;node=node.parentElement)
          scrollAtOpen.set(node,[node.scrollLeft,node.scrollTop]);
        document.addEventListener("scroll",dismissOutsideScroll,true);
        window.addEventListener("resize",dismissOutsideScroll);
      }
      const first = enabled(menu)[0]; if (first) activate(first); else focus(menu);
      document.addEventListener("pointerdown", outside, true);
    }
    function atElement(items, el) { const r = el.getBoundingClientRect(); show(items, r.left + 8, r.bottom + 2, el,true); }
    function key(e) {
      if (!open.length) return false;
      clearHover();
      const m = open[open.length - 1];
      const rows = enabled(m);
      const cur = rows.findIndex((r) => r.classList.contains("on"));
      const back = () => { if (m._parent) { trim(open.length - 1); activate(m._parent); } else close(true); };
      if (e.key === "Escape") back();
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const n = rows[cur < 0 ? (e.key === "ArrowDown" ? 0 : rows.length - 1) : (cur + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length];
        if (n) activate(n);
      } else if (e.key === "Home" || e.key === "End") { const n = e.key === "Home" ? rows[0] : rows.at(-1); if (n) activate(n); }
      else if (e.key === "ArrowRight" && rows[cur]?.hasAttribute("aria-haspopup")) rows[cur].click();
      else if (e.key === "ArrowLeft" && m._parent) back();
      else if (e.key === "Enter" || e.key === " ") rows[cur]?.click();
      else if (e.key === "Tab") { close(true); return true; }
      else return true;
      e.preventDefault();
      return true;
    }
    return { show, atElement, close, key, isOpen: () => open.length > 0 };
  })();

  // ---------- popover (in place, with an arrow to its anchor) ----------
  DT.pop = (() => {
    let cur = null;
    function close(reason = "close") {
      if (!cur) return;
      const c = cur; cur = null; c.stop?.();
      const hadFocus = c.el.contains(document.activeElement);
      c.el.classList.remove("on");
      c.el.inert = true;
      setTimeout(() => c.el.remove(), 170);
      document.removeEventListener("pointerdown", c.outside, true);
      c.anchor.setAttribute("aria-expanded", "false");
      c.opts.onClose?.(reason);
      if (reason === "esc" || (hadFocus && !["outside", "replace", "anchor-gone"].includes(reason))) {
        focus(visible(c.anchor) ? c.anchor : c.opts.find?.());
      }
    }
    function place(el, anchor, opts) {
      const r = anchor.getBoundingClientRect(), w = el.offsetWidth, hh = el.offsetHeight, gap = 10;
      const arrow = el.querySelector(".pop-arrow");
      let side = opts.side || "bottom", left, top;
      if (side === "right" && r.right + gap + w > innerWidth - 8) side = "left";
      if (side === "left" && r.left - gap - w < 8) side = "right";
      if (side === "bottom" && r.bottom + gap + hh > innerHeight - 8 && r.top - gap - hh > 8) side = "top";
      if (side === "top" && r.top - gap - hh < 8 && r.bottom + gap + hh <= innerHeight - 8) side = "bottom";
      if (side === "right" || side === "left") {
        left = clamp(side === "right" ? r.right + gap : r.left - gap - w,8,Math.max(8,innerWidth-w-8));
        top = clamp(r.top + r.height / 2 - hh / 2, 8, innerHeight - hh - 8);
        arrow.style.top = `${clamp(r.top + r.height / 2 - top, 16, hh - 16)}px`; arrow.style.left = "";
      } else {
        top = clamp(side === "bottom" ? r.bottom + gap : r.top - gap - hh, 8, Math.max(8, innerHeight - hh - 8));
        const want = opts.align === "start" ? r.left - 8 : opts.align === "end" ? r.right - w + 8 : r.left + r.width / 2 - w / 2;
        left = clamp(want, 8, Math.max(8,innerWidth - w - 8));
        arrow.style.left = `${clamp(r.left + r.width / 2 - left, 16, w - 16)}px`; arrow.style.top = "";
      }
      if(el.classList.contains("anchor-away"))top=r.top<innerHeight/2?8:Math.max(8,innerHeight-hh-8);
      el.dataset.side = side;
      el.style.left = `${left}px`; el.style.top = `${top}px`;
    }
    function open(anchor, content, opts = {}) {
      if (cur && cur.anchor === anchor && !opts.replace) { close("toggle"); return null; }
      close("replace");
      DT.hideTip();
      const el = h(`<div id="${uid("pop")}" class="pop ${opts.cls || ""}" role="dialog" tabindex="-1"><span class="pop-arrow"></span></div>`);
      el.append(content);
      el.setAttribute("aria-label", opts.label || $(".pop-title", el)?.textContent.trim() || anchor.getAttribute("aria-label") || anchor.dataset.tip || anchor.textContent.trim() || "选项");
      const markAnchor = (a) => { a.setAttribute("aria-expanded", "true"); a.setAttribute("aria-controls", el.id); };
      markAnchor(anchor);
      (document.fullscreenElement?.contains(anchor) ? document.fullscreenElement : document.body).append(el);
      place(el, anchor, opts);
      requestAnimationFrame(() => {
        if (cur?.el !== el) return;
        el.classList.add("on");
        if (!el.contains(document.activeElement)) {
          focus($("[autofocus], input:not([type=checkbox]):not([type=range]):not(:disabled)", el)) || focus(tabbable(el)[0]) || focus(el);
        }
      });
      const outside = (e) => {
        if (el.contains(e.target) || e.target.closest(".menu, .toast") || cur?.anchor.contains(e.target)) return;
        close("outside");
      };
      document.addEventListener("pointerdown", outside, true);
      // Re-rendering may replace the anchor element; opts.find() locates the new one (§4.10).
      let edited=false;
      el.addEventListener("input",()=>{edited=true});
      const reflow = () => {
        if (cur?.el!==el) return;
        if (!cur.anchor.isConnected && opts.find) { const next = opts.find(); if (next) { cur.anchor = next; markAnchor(next); } }
        if (!cur.anchor.isConnected) { close("anchor-gone"); return; }
        const off=!anchorVisible(cur.anchor);
        if(off&&!edited)return close("anchor-gone");
        el.classList.toggle("anchor-away",off);
        place(el, cur.anchor, opts);
      };
      cur = { el, anchor, opts, outside, reflow };
      cur.stop=trackLayer(el,()=>cur?.anchor,reflow);
      return el;
    }
    function key(e) {
      if (!cur) return false;
      if (e.key === "Escape") { close("esc"); e.preventDefault(); return true; }
      return cycleTab(e, cur.el);
    }
    return { open, close, key, isOpen: () => !!cur, el: () => cur?.el, anchor: () => cur?.anchor, reflow: () => cur?.reflow() };
  })();

  // ---------- dialog (modal; Windows button order: primary first, cancel last) ----------
  DT.dialog = (() => {
    const stack = [], blocked = new Set();
    const top = () => stack.at(-1);
    function updateInert() {
      for (const el of blocked) el.inert = false;
      blocked.clear();
      if (!top()) return;
      const current = top().wrap;
      for (const el of [...$$("#shelf, #desk, .pvr"), ...stack.map((d) => d.wrap)]) {
        if (!el.inert && !el.contains(current)) { el.inert = true; blocked.add(el); }
      }
    }
    // Size preferences belong to a workspace type, never to a series or asset.
    function enableResize(el, kind) {
      const drawer=kind==="library";
      const key=({cast:"dt.cast-size",projects:"dt.ref-picker-size"})[kind] || "dt.dialog."+kind;
      const [minW,minH]=({settings:[580,420],create:[500,380],compare:[640,360],
        projects:[580,320],cast:[580,320],library:[520,0],original:[500,360],
        keys:[540,320],video:[460,300],pack:[500,360]})[kind]||[380,260];
      el.dataset.resize=kind;
      const grip=h('<button type="button" class="dlg-grip" aria-label="调整窗口大小，方向键微调，Home 恢复默认" data-tip="拖动调整大小 · 双击恢复默认"><i aria-hidden="true"></i></button>');
      el.append(grip);
      const write=value=>{
        try { if(value)localStorage.setItem(key,JSON.stringify(value));else localStorage.removeItem(key); } catch {}
      };
      // CSS caps the saved size against the current viewport, without overwriting it.
      function apply(w,h){
        el.style.setProperty("--user-w",Math.max(minW,w)+"px");
        if(!drawer)el.style.setProperty("--user-h",Math.max(minH,h)+"px");
        el.classList.add("sized");
      }
      try {
        const v=JSON.parse(localStorage.getItem(key));
        if(Array.isArray(v)&&v.length===2&&v.every(n=>Number.isFinite(n)&&n>0))apply(...v);
      } catch {}
      function reset(){
        el.classList.remove("sized");
        for(const k of ["--user-w","--user-h"])el.style.removeProperty(k);
        write(null);
      }
      const remember=()=>write([el.offsetWidth,el.offsetHeight]);
      const adjust=(w,h)=>apply(Math.min(w,el.parentElement.clientWidth*(drawer?1:.95)),Math.min(h,el.parentElement.clientHeight*.92));
      let drag;
      grip.onpointerdown=e=>{
        if(e.button!==0||drag)return;
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        drag={id:e.pointerId,x:e.clientX,y:e.clientY,w:el.offsetWidth,h:el.offsetHeight};
      };
      grip.onpointermove=e=>{
        if(!drag||drag.id!==e.pointerId)return;
        const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
        if(!drag.moved&&Math.abs(dx)+(drawer?0:Math.abs(dy))<3)return;
        drag.moved=true;
        adjust(drag.w+dx*(drawer?-1:2),drag.h+2*dy);
      };
      grip.onlostpointercapture=e=>{
        if(drag?.id!==e.pointerId)return;
        if(drag.moved)remember();
        drag=null;
      };
      grip.ondblclick=reset;
      grip.onclick=e=>{if(e.detail===0)reset()};
      grip.onkeydown=e=>{
        const step=e.shiftKey?48:16;
        const delta={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[e.key];
        if(!delta&&e.key!=="Home")return;
        e.preventDefault();e.stopPropagation();
        if(!delta)return reset();
        if(drawer&&delta[1])return;
        adjust(el.offsetWidth+delta[0]*(drawer?-1:1),el.offsetHeight+delta[1]);
        remember();
      };
    }
    // Three templates (§4.10): confirm (icon), form (title + sub), workbench (wide, “完成”).
    // Buttons that queue generation or delete data carry `risky`; they never answer Enter (§4.10).
    function open({ title, sub, icon, tone, body, buttons = [], width = 460, cls = "", resize, onClose, init, returnFocus }) {
      const prev = DT.pop.anchor() || document.activeElement;
      DT.pop.close("replace"); DT.menu.close(); DT.hideTip();
      const labelId = uid("dialog");
      const head = title ? `<div class="dlg-head"><div class="dlg-titles"><h2 id="${labelId}">${esc(title)}</h2>${sub ? `<div class="dlg-sub">${esc(sub)}</div>` : ""}</div>
        ${icon ? "" : `<button class="icon-btn sm dlg-x" data-tip="关闭" data-kbd="Esc" aria-label="关闭"><i class="pi pi-times"></i></button>`}</div>` : "";
      const main = icon
        ? `<div class="dlg-wrap"><span class="dlg-ic is-${tone || "info"}"><i class="pi ${icon}"></i></span><div>${head}<div class="dlg-body"></div></div></div>`
        : `${head}<div class="dlg-body"></div>`;
      const wrap = h(`<div class="modal"><div class="dialog ${icon ? "is-confirm " : ""}${cls}" role="dialog" aria-modal="true" tabindex="-1" ${title ? `aria-labelledby="${labelId}"` : 'aria-label="对话框"'} style="--w:${width}px">
        ${main}${buttons.length ? `<div class="dlg-foot"></div>` : ""}</div></div>`);
      const bodyEl = wrap.querySelector(".dlg-body");
      if (typeof body === "string") bodyEl.innerHTML = body; else if (body) bodyEl.append(body);
      const foot = wrap.querySelector(".dlg-foot");
      const surface = $(".dialog", wrap);
      let done = false;
      const close = (val) => {
        if (done) return; done = true;
        wrap.classList.remove("on");
        setTimeout(() => wrap.remove(), 180);
        const i = stack.findIndex((d) => d.wrap === wrap); if (i >= 0) stack.splice(i, 1);
        updateInert();
        wrap.inert = true;
        const parent = top();
        untrack?.();
        onClose?.(val);
        if (top() === parent && !focus(prev) && !focus(returnFocus?.()) && parent) {
          focus(parent.initial()) || focus(parent.surface);
        }
      };
      buttons.forEach((b) => {
        const btn = h(`<button class="btn lg${b.kind === "primary" ? " is-primary" : b.kind === "danger" ? " is-danger-fill" : ""}">${esc(b.label)}</button>`);
        if (b.default && !b.risky) btn.dataset.default = "";
        if (b.risky) btn.dataset.risky = "";
        if (b.disabled) btn.disabled = true;
        btn.addEventListener("click", () => { const r = b.run?.(close, wrap); if (r !== false) close(b.value); });
        foot.append(btn);
      });
      (document.fullscreenElement || document.body).append(wrap);
      wrap.querySelector(".dlg-x")?.addEventListener("click", () => close(null));
      // View-only dialogs (no footer buttons) also close on a click outside the panel.
      if (!buttons.length) wrap.addEventListener("pointerdown", (e) => { if (e.target === wrap) close(null); });
      const initial = () => $(".dlg-body [autofocus]", wrap) || $("[data-default]", foot || wrap) ||
        $(".dlg-body input:not([type=range]):not([type=checkbox]):not([type=hidden]):not(:disabled), .dlg-body textarea:not(:disabled)", wrap) ||
        foot?.querySelector("button:not([data-risky]):not(:disabled)") || $(".dlg-x", wrap) || tabbable(surface)[0];
      if(resize && !icon)enableResize(surface,resize);
      const entry = { wrap, surface, close, initial };
      stack.push(entry);
      const untrack = DT.trackLayer?.(close);
      updateInert();
      requestAnimationFrame(() => { if (!done) wrap.classList.add("on"); });
      init?.(wrap, close);
      if (top() === entry && !wrap.contains(document.activeElement)) focus(initial()) || focus(surface);
      return { el: wrap, close, body: bodyEl };
    }
    function key(e) {
      const d = top();
      if (!d) return false;
      if (e.key === "Escape") { e.preventDefault(); d.close(null); return true; }
      if (cycleTab(e, d.surface)) return true;
      if (e.key === "Enter" && !e.isComposing && !e.shiftKey && !e.target.closest?.("textarea, button, summary, a, select, [contenteditable=true]")) {
        const def = d.wrap.querySelector(".dlg-foot [data-default]") || d.wrap.querySelector(".dlg-foot .is-primary:not([data-risky])");
        if (def && !def.disabled) { e.preventDefault(); def.click(); return true; }
      }
      return false;
    }
    return { open, key, isOpen: () => stack.length > 0 };
  })();

  // `extra` is trusted markup shown under the sentence, e.g. a short list of reasons.
  // `risky` (queues generation) and `danger` (deletes) both make Enter land on “取消”.
  DT.confirm = ({ title, body, extra = "", ok = "确定", danger = false, risky = false, cancel = "取消", icon, tone }) => new Promise((resolve) => {
    DT.recentKeys?.setConfirming(true);
    DT.dialog.open({
      // A cancelled confirmation is not a successful command: withdraw a just-recorded shortcut (plan §11 最近快捷键).
      title, body: `<p class="dlg-text">${body}</p>${extra}`, width: 420, onClose: (v) => { DT.recentKeys?.setConfirming(false); if (v !== true) DT.recentKeys?.cancelRecent(); else DT.recentKeys?.confirmRecent(); resolve(v === true); },
      icon: icon || (danger ? "pi-trash" : "pi-info-circle"), tone: tone || (danger ? "danger" : "info"),
      buttons: [{ label: ok, kind: danger ? "danger" : "primary", value: true, default: true, risky: danger || risky }, { label: cancel, value: false, default: danger || risky }],
    });
  });

  // ---------- toast (§4.11): bottom right, cleared on view change ----------
  let toastEl = null, toastTimer = 0;
  DT.toast = (msg, { undo = false, action = null, ms } = {}) => {
    toastEl?.remove(); clearTimeout(toastTimer);
    if (undo) action = { label: "撤销", run: () => DT.history.undo() };
    const el = h(`<div class="toast" role="status"><span>${esc(msg)}</span>${action ? `<button class="btn is-ghost sm">${esc(action.label)}</button>` : ""}</div>`);
    if (action) el.querySelector("button").addEventListener("click", () => { el.remove(); action.run(); });
    document.body.append(el);
    // Inside a series the toast sits at the editor’s bottom-right, above the generate bar,
    // so it never covers the inspector or the generate buttons (§4.11).
    const ed = document.querySelector("#desk:not([hidden]) #editor"), foot = ed?.querySelector(".ed-foot");
    if (ed && !document.querySelector(".pvr")) {
      const r = ed.getBoundingClientRect();
      el.style.setProperty("--toast-right", `${innerWidth - r.right}px`);
      el.style.setProperty("--toast-bottom", `${innerHeight - r.bottom + (foot ? foot.offsetHeight : 0) + 12}px`);
    }
    toastEl = el;
    requestAnimationFrame(() => el.classList.add("on"));
    toastTimer = setTimeout(() => { el.classList.remove("on"); setTimeout(() => el.remove(), 200); }, ms || (action ? 5000 : 2400));
  };
  DT.toast.clear = () => { clearTimeout(toastTimer); toastEl?.remove(); toastEl = null; };

  // ---------- undo / redo on the open series ----------
  // With live data, cards and job state belong to the server; snapshots hold only what the
  // user edits, and keep() carries the current cards over when one is restored.
  const snap = (s) => JSON.stringify(DT.live ? { ...s, cards: [] } : s);
  DT.history = {
    back: [], fwd: [],
    push(label) {
      const s = DT.model?.series(); if (!s) return;
      this.back.push({ label, id: s.id, snap: snap(s) });
      if (this.back.length > 80) this.back.shift();
      this.fwd = [];
    },
    swap(from, to, verb) {
      const e = from.pop();
      if (!e) { DT.toast(verb === "撤销" ? "没有可以撤销的操作" : "没有可以重做的操作"); return; }
      const i = DT.data.series.findIndex((x) => x.id === e.id);
      if (i < 0) return;
      const now = DT.data.series[i], next = JSON.parse(e.snap);
      to.push({ label: e.label, id: e.id, snap: snap(now) });
      this.keep?.(next, now);
      DT.data.series[i] = next;
      DT.toast(`已${verb}：${e.label}`);
      DT.afterRestore?.();
    },
    undo() { this.swap(this.back, this.fwd, "撤销"); },
    redo() { this.swap(this.fwd, this.back, "重做"); },
  };

  // ---------- thin scrollbars that appear while scrolling ----------
  document.addEventListener("scroll", (e) => {
    const t = e.target === document ? document.documentElement : e.target;
    if (!t.classList) return;
    t.classList.add("is-scrolling");
    clearTimeout(t._scrollT);
    t._scrollT = setTimeout(() => t.classList.remove("is-scrolling"), 900);
  }, true);

  // Inactive window: selection turns grey.
  addEventListener("blur", () => document.body.classList.add("is-inactive"));
  addEventListener("focus", () => document.body.classList.remove("is-inactive"));

  // Focus rings only after real keyboard use (§7.6); programmatic focus after a click stays quiet.
  document.addEventListener("keydown", (e) => { if (["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "F6"].includes(e.key)) document.body.classList.add("kb"); }, true);
  document.addEventListener("pointerdown", () => document.body.classList.remove("kb"), true);

  // Fade images in once loaded so placeholders never jump.
  // Drags that start inside the page are never file uploads. Chrome attaches a dragged <img> as a
  // File, so without this, dragging a library thumbnail onto any drop zone would upload the
  // thumbnail as a new asset. Marked here; every file drop zone checks DT.u.externalFiles(e).
  let zone, hint, frame, timer;
  function positionFrame() {
    if (!zone) return;
    if (!zone.isConnected) return clearFileHint();
    let {left,top,right,bottom}=zone.getBoundingClientRect();
    for(let el=zone.parentElement;el;el=el.parentElement){
      const css=getComputedStyle(el);
      if(css.overflowX==="visible"&&css.overflowY==="visible")continue;
      const r=el.getBoundingClientRect();
      if(css.overflowX!=="visible"){left=Math.max(left,r.left);right=Math.min(right,r.right)}
      if(css.overflowY!=="visible"){top=Math.max(top,r.top);bottom=Math.min(bottom,r.bottom)}
    }
    left=Math.max(0,left); top=Math.max(0,top);
    right=Math.min(innerWidth,right); bottom=Math.min(innerHeight,bottom);
    if(right<=left||bottom<=top)return clearFileHint();
    Object.assign(frame.style,{left:left+"px",top:top+"px",width:(right-left)+"px",height:(bottom-top)+"px"});
  }
  window.addEventListener("scroll",positionFrame,true);
  window.addEventListener("resize",positionFrame);
  document.addEventListener("keydown",e=>{if(e.key==="Escape")clearFileHint()},true);
  function clearFileHint() {
    clearTimeout(timer);
    frame?.remove(); frame=null;
    hint?.remove();
    zone = hint = null;
  }
  for (const type of ["drop", "dragend", "blur", "pagehide"])
    window.addEventListener(type, clearFileHint, type === "drop" || type === "dragend");
  document.addEventListener("dragover", e => {
    if (zone && !zone.contains(e.target)) clearFileHint();
  }, true);
  document.addEventListener("dragleave", e => {
    if (!zone || zone.contains(e.relatedTarget)) return;
    clearTimeout(timer);
    timer = setTimeout(clearFileHint, 65);
  }, true);
  DT.u.fileHint = (e, target, text, kind, reason = "") => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.items || []).filter(i => i.kind === "file");
    const valid = files.filter(i => kind === "import" || !i.type || (kind ? i.type.startsWith(kind + "/") : /^(audio|image|video)\//.test(i.type)));
    if (!reason && files.length && !valid.length) reason = "文件类型不符，请更换素材区域";
    e.dataTransfer.dropEffect = reason ? "none" : "copy";
    clearTimeout(timer);
    if (zone !== target) {
      clearFileHint();
      zone = target;
      frame=document.createElement("div");
      frame.className="dt-file-target";
      frame.setAttribute("aria-hidden","true");
      frame.style.borderRadius=getComputedStyle(zone).borderTopLeftRadius==="0px"?"8px":getComputedStyle(zone).borderTopLeftRadius;
      hint = document.createElement("div");
      hint.className = "dt-file-hint";
      hint.innerHTML='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path/></svg><span></span>';
      document.body.append(frame,hint);
    }
    positionFrame();
    if(!frame)return;
    frame.classList.toggle("dt-file-denied", !!reason);
    hint.classList.toggle("dt-file-denied", !!reason);
    const label = reason || text + (valid.length < files.length ? " · 忽略其他类型" : "");
    if (hint.textContent !== label) {
      hint.lastElementChild.textContent=label;
      hint.querySelector("path").setAttribute("d",reason?"M12 3 2 21h20L12 3Zm0 6v5m0 3v.2":"M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4");
    }
    hint.style.left = Math.max(8, Math.min(innerWidth - hint.offsetWidth - 8, e.clientX + 16)) + "px";
    hint.style.top = Math.max(8, e.clientY + hint.offsetHeight + 30 < innerHeight ? e.clientY + 20 : e.clientY - hint.offsetHeight - 16) + "px";
  };
  let innerDrag = false;
  document.addEventListener("dragstart", () => { innerDrag = true; }, true);
  document.addEventListener("dragend", () => { innerDrag = false; }, true);
  document.addEventListener("drop", () => { setTimeout(() => { innerDrag = false; }, 0); }, true);
  DT.u.externalFiles = (e) => !innerDrag && [...(e.dataTransfer?.types || [])].includes("Files");
  document.addEventListener("load", (e) => { if (e.target.tagName === "IMG") e.target.classList.add("is-loaded"); }, true);
  // Re-rendered images that are already decoded show at once; otherwise every re-render blinks through opacity 0.
  const settle = (img) => { if (img.complete && img.naturalWidth && !img.classList.contains("is-loaded")) img.classList.add("is-loaded", "no-fade"); };
  new MutationObserver((ms) => {
    for (const m of ms) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.tagName === "IMG") settle(n); else n.querySelectorAll?.("img").forEach(settle);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // Range sliders paint their filled part from --p (neutral fill, §4.5).
  const paintRange = (r) => { const lo = +r.min || 0, hi = +r.max || 100; r.style.setProperty("--p", `${((+r.value - lo) / (hi - lo || 1)) * 100}%`); };
  document.addEventListener("input", (e) => { if (e.target.type === "range") paintRange(e.target); }, true);
  new MutationObserver(() => document.querySelectorAll('input[type="range"]:not([data-painted])').forEach((r) => { r.dataset.painted = ""; paintRange(r); }))
    .observe(document.documentElement, { childList: true, subtree: true });
  DT.paintRange = paintRange;
})();

// Match the view switcher, even for controls rebuilt by their click handler.
(() => {
  const tracks=".seg:not(.has-thumb),.bench-modes,.af-tabs,.cast-shortcuts,.ap-swatches";
  const selected=':scope > button:is([aria-pressed="true"],[aria-selected="true"],[aria-current="location"]),:scope > label:has(input:checked)';
  const reduce=matchMedia("(prefers-reduced-motion: reduce)");
  const pending=new WeakMap();
  function snapshot(track){
    const active=track.querySelector(selected);
    if(!active||!active.offsetWidth)return;
    const plate=track.querySelector(":scope > .choice-slide");
    const box=(plate||active).getBoundingClientRect(),r=track.getBoundingClientRect();
    return {index:[...track.children].indexOf(active),x:box.left-r.left,y:box.top-r.top,w:box.width,h:box.height};
  }
  function slide(track,prev){
    if(!prev||!track?.isConnected)return;
    const active=track.querySelector(selected);
    if(!active||!active.offsetWidth||[...track.children].indexOf(active)===prev.index)return;
    track._endChoice?.();
    if(reduce.matches||!track.animate)return;
    const r=track.getBoundingClientRect(),box=active.getBoundingClientRect();
    const style=getComputedStyle(active),plate=document.createElement("span");
    plate.className="choice-slide";plate.setAttribute("aria-hidden","true");
    Object.assign(plate.style,{background:style.backgroundColor,boxShadow:style.boxShadow,borderRadius:style.borderRadius});
    track.classList.add("choice-running");track.append(plate);
    const frame=(x,y,w,h)=>({transform:"translate("+(x-track.clientLeft+track.scrollLeft)+"px,"+(y-track.clientTop+track.scrollTop)+"px)",width:w+"px",height:h+"px"});
    const anim=plate.animate([frame(prev.x,prev.y,prev.w,prev.h),frame(box.left-r.left,box.top-r.top,box.width,box.height)],{duration:160,easing:"cubic-bezier(.2,.8,.2,1)",fill:"both"});
    const finish=()=>{
      if(track._endChoice!==finish)return;
      delete track._endChoice;track.classList.remove("choice-running");plate.remove();anim.cancel();
    };
    track._endChoice=finish;
    anim.finished.then(finish,finish);
  }
  function capture(e){
    if(e.type==="click"&&e.target.matches?.("input[type=radio]"))return;
    const button=e.target.closest?.("button,.ap-options label"),track=button?.parentElement;
    if(!track?.matches(tracks)||button.disabled||button.matches("[data-v],[data-reload]"))return;
    const prev=snapshot(track);
    if(!prev||reduce.matches)return;
    const attr=["bench-mode","pmode","view","lf","rm-kind","rm-view","rp-kind","rp-has","mode","cwk","t","o","aud","jump-kind"].map(k=>"data-"+k).find(a=>button.hasAttribute(a));
    const scope=track.closest(".castdlg")?".castdlg ":track.closest("#cast")?"#cast ":"";
    const kind=track.closest("[data-shelf]")?.dataset.shelf;
    const query=scope+(kind?'[data-shelf="'+kind+'"] ':"")+(attr?'button['+attr+']':"button");
    const id=requestAnimationFrame(()=>{
      if(pending.get(track)!==id)return;
      pending.delete(track);
      const next=track.isConnected?track:attr&&[...document.querySelectorAll(query)].find(b=>b.getAttribute(attr)===button.getAttribute(attr)&&b.offsetWidth&&b.parentElement.matches(tracks))?.parentElement;
      slide(next,prev);
    });
    pending.set(track,id);
  }
  document.addEventListener("click",capture,true);
  document.addEventListener("keydown",e=>{
    if(e.target.matches?.("[data-cwk],.ap-options input")&&["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))capture(e);
  },true);
})();
