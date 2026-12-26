// Entry: routing between the shelf and an open series, plus the global keyboard handler.
(() => {
  const DT = window.DT, { $ } = DT.u;

  // Keep transient UI out of forward replay: never resurrect a confirmation.
  const layers = [];
  let pending = null, leaving = false, routing = Promise.resolve();
  const route = fn => routing = routing.then(fn).catch(e => DT.toast(e.message));
  const state = (id, depth = 0) => ({ h3: 'director26', id, depth });
  const url = id => location.pathname + (id ? '?open=' + encodeURIComponent(id) : '');
  function align() {
    const s = history.state;
    if (pending || leaving || s?.h3 !== 'director26') return;
    if (s.depth > layers.length) {
      let resolve;
      const done = new Promise(r => { resolve = r; });
      pending = {done, resolve};
      history.go(layers.length - s.depth);
    } else for (let i = s.depth; i < layers.length; i++) history.pushState(state(s.id, i+1), '');
  }
  DT.trackLayer = close => {
    if (!DT.live || history.state?.h3 !== 'director26') return () => {};
    layers.push(close); align();
    return () => {
      const i = layers.indexOf(close);
      if (i >= 0) { layers.splice(i, 1); align(); }
    };
  };
  window.addEventListener('popstate', ({state:s}) => {
    if (!DT.live || s?.h3 !== 'director26') return;
    if (pending) { pending.resolve(); pending = null; align(); return; }
    const removed = layers.splice(s.depth);
    for (const close of removed.reverse()) close(null);
    if (s.depth > layers.length) { align(); return; }
    route(async () => {
      if (s.id === DT.model.current) return;
      if (s.id) await openSeries(s.id, {fromHistory:true});
      else await showShelf();
    });
  });

  async function showShelf() {
    DT.pop.close(); DT.menu.close(); DT.player.pauseAll(); DT.toast.clear();
    if (DT.live && DT.model.current) {
      leaving = true;
      try { await DT.sync.flush(); }
      catch (e) {
        const id = DT.model.current;
        history.pushState(state(id), '', url(id));
        leaving = false; align();
        DT.toast(e.message); return;
      }
      leaving = false;
      await DT.sync.close();
      await DT.sync.loadShelf().catch(e => DT.toast(e.message));
    }
    DT.views.close(); // Release overview state before removing its host.
    $("#desk").hidden = true; $("#desk").innerHTML = "";
    $("#shelf").hidden = false;
    DT.model.current = null;
    document.title = "阿喵喵导演台";

    DT.shelf.render();
    $("#shelf .sh-main")?.focus();
  }
  async function openSeries(id, opt = {}) {
    DT.pop.close(); DT.menu.close();
    if (DT.live) {
      DT.shelf.busy(id, true);
      try { if (!await DT.sync.open(id)) return; }
      catch (e) { if (opt.fromHistory) history.back(); DT.toast(e.message); return; }
      finally { DT.shelf.busy(id, false); }
      if (!opt.fromHistory) history.pushState(state(id), '', url(id));
    }
    DT.desk.ui.sel.clear();DT.desk.ui.anchor=null;
    DT.model.current = id;
    DT.history.back = []; DT.history.fwd = [];
    $("#shelf").hidden = true;
    $("#desk").hidden = false;
    DT.desk.ui.view = "edit";
    DT.desk.render();
    setTimeout(() => (opt.focusPrompt ? $("#editor .ed-prompt textarea") : $("#side .row.is-cur"))?.focus(), 30);
  }
  DT.afterRestore = () => {
    if (!DT.model.current) return;
    DT.desk.ui.fresh = null;
    if (DT.live) DT.sync.refreshJobs(true);
    DT.desk.refresh(); DT.views.refreshBoard();
  };

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || DT.u.composing(e)) return;
    if (DT.menu.key(e)) return;
    if (DT.pop.key(e)) return;
    if (DT.dialog.key(e)) return;
    if (DT.dialog.isOpen()) return;
    // The screening room handles its own keys (capture phase); nothing else reacts underneath it.
    if (DT.preview?.open) return;
    if(e.key==="Escape"&&DT.model.current&&DT.desk.ui.sel.size){DT.desk.cancelBatch();e.preventDefault();return}
    if (e.key === "Escape" && DT.desk.ui.view !== "edit" && DT.model.current) { DT.desk.setView("edit"); e.preventDefault(); return; }
    const handled = DT.model.current ? DT.desk.key(e) : DT.shelf.key(e);
    if (handled) { e.preventDefault(); if (DT.model.current) DT.recentKeys?.record(e); }
  });
  // Right-click anywhere else falls back to the browser only inside text fields.
  document.addEventListener("contextmenu", (e) => { if (!DT.u.isText(e.target) && !e.defaultPrevented) e.preventDefault(); });

  DT.app = {
    showShelf: () => DT.live && history.state?.id ? history.back() : showShelf(),
    openSeries: (id, opt) => route(async () => {
      while (pending) await pending.done;
      if (DT.model.current !== id) await openSeries(id, opt);
    })
  };
  document.addEventListener("DOMContentLoaded", async () => {
    DT.shelf.bind();
    DT.desk.bind();
    DT.editor.bind();
    if (DT.live) {
      $("#shelf").hidden = false;
      $("#shelf").innerHTML = `<div class="boot"><i class="pi pi-spinner pi-spin"></i></div>`;
      await DT.sync.boot();
    }
    const want = new URLSearchParams(location.search).get("open");
    const restored = DT.live && history.state?.h3 === 'director26' && history.state.id === want;
    if (DT.live && !restored) history.replaceState(state(null), '', url(null));
    if (restored) align();
    if (want && (!DT.live || DT.data.shelf.some((b) => b.id === want))) route(() => openSeries(want, {fromHistory: restored})); else showShelf();
  });
})();
