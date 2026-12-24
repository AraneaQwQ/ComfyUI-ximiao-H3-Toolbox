// Entry: routing between the shelf and an open series, plus the global keyboard handler.
(() => {
  const DT = window.DT, { $ } = DT.u;

  async function showShelf() {
    DT.pop.close(); DT.menu.close(); DT.player.pauseAll(); DT.toast.clear();
    if (DT.live && DT.model.current) {
      await DT.sync.close();
      await DT.sync.loadShelf();
    }
    DT.views.close(); // Release overview state before removing its host.
    $("#desk").hidden = true; $("#desk").innerHTML = "";
    $("#shelf").hidden = false;
    DT.model.current = null;
    document.title = "导演台";
    if (DT.live) history.replaceState(null, "", location.pathname);
    DT.shelf.render();
    $("#shelf .sh-main")?.focus();
  }
  async function openSeries(id, opt = {}) {
    DT.pop.close(); DT.menu.close();
    if (DT.live) {
      DT.shelf.busy(id, true);
      try { if (!await DT.sync.open(id)) return; }
      catch (e) { DT.toast(e.message); return; }
      finally { DT.shelf.busy(id, false); }
      history.replaceState(null, "", `${location.pathname}?open=${id}`);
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

  DT.app = { showShelf, openSeries };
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
    if (want && (!DT.live || DT.data.shelf.some((b) => b.id === want))) openSeries(want); else showShelf();
  });
})();
