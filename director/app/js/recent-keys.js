// 最近快捷键 (plan §11): opt-in, session only. Records a shortcut only when the director handled it, shows the
// latest one briefly at the bottom of the editor (out of layout), and keeps the last 8 for the shortcuts dialog.
// Never records text input, IME composition, unrecognized keys or browser shortcuts; nothing is stored or sent.
(() => {
  const DT = window.DT, { esc } = DT.u;
  const KEY = "dt.recentKeys";
  // Combo → label. Only these are ever recorded (anything else = not ours).
  const NAMES = {
    "Ctrl+Enter": "出草稿", "Ctrl+Shift+Enter": "直接出精修", "Alt+D": "新版本", "Ctrl+Alt+Enter": "全部生成",
    "Alt+N": "新建段", "Alt+L": "切换接续", "F2": "重命名", "Delete": "删除所选", "Ctrl+Z": "撤销", "Ctrl+Shift+Z": "重做", "Ctrl+Y": "重做",
    "Alt+1": "切到编排", "Alt+2": "切到线索板", "Alt+3": "整理素材库", "Alt+[": "段落栏", "Alt+]": "检查器", "Alt+,": "剧集设置",
    "ArrowUp": "上一段", "ArrowDown": "下一段", "Enter": "展开牌堆", "Space": "看正片", "Ctrl+F": "搜索", "Ctrl+A": "全选段落", "Shift+F10": "右键菜单", "Ctrl+/": "快捷键一览",
  };
  const combo = (e) => {
    const k = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (["Control", "Shift", "Alt", "Meta"].includes(k)) return null;
    // Shift counts as a modifier for named keys (Enter, F10, Z…), not for punctuation it produces.
    const shift = e.shiftKey && (k.length > 1 || /[A-Z]/.test(k));
    return [e.ctrlKey && "Ctrl", e.altKey && "Alt", shift && "Shift", k].filter(Boolean).join("+");
  };
  // `pending`: the row just recorded by a key that opened a confirmation; only that one can be withdrawn.
  let on = false, list = [], hideT = 0, chip = null, pending = null;
  // Set by core.js while a DT.confirm is open; other dialogs (shortcuts list, settings) count as success.
  let confirming = false;
  const setConfirming = (v) => { confirming = !!v; };
  try { on = localStorage.getItem(KEY) === "1"; } catch { /* optional */ }
  const show = (row) => {
    // Lives on the stable .work (not #editor, which is re-rendered on every segment change) and is centred over
    // the editor column via CSS variables measured here.
    const host = document.querySelector("#desk .work"), ed = document.querySelector("#editor");
    if (!host) return;
    if (!chip || !chip.isConnected) { chip = document.createElement("div"); chip.className = "recent-key"; chip.setAttribute("aria-live", "polite"); host.append(chip); }
    if (ed) { const r = ed.getBoundingClientRect(), w = host.getBoundingClientRect(); chip.style.setProperty("--rk-x", `${r.left - w.left + r.width / 2}px`); }
    chip.innerHTML = `${row.combo.split("+").map((p) => `<kbd class="key">${esc(p)}</kbd>`).join("<i>+</i>")}<span>${esc(row.label)}</span>${row.n > 1 ? `<span class="t3">×${row.n}</span>` : ""}`;
    chip.classList.add("on"); clearTimeout(hideT);
    hideT = setTimeout(() => chip?.classList.remove("on"), 1600);
  };
  // Called by app.js after a key was handled by the director.
  function record(e) {
    if (!on || e.isComposing) return;
    const c = combo(e); if (!c || !NAMES[c]) return;
    const last = list[0];
    // Holding a key (auto-repeat) or repeating it right away merges into one row.
    if (last && last.combo === c && (e.repeat || Date.now() - last.at < 1200)) { last.n++; last.at = Date.now(); }
    else { list.unshift({ combo: c, label: NAMES[c], n: 1, at: Date.now() }); list = list.slice(0, 8); }
    // If this key opened a confirmation, wait for its answer before showing; otherwise show now.
    pending = list[0];
    queueMicrotask(() => {
      if (pending !== list[0]) return;
      if (confirming) return; // a DT.confirm opened: its answer decides (cancelRecent / confirmRecent)
      pending = null; show(list[0]);
    });
  }
  // A command that asked for confirmation and was cancelled withdraws its record (only if it was just recorded,
  // so cancelling an unrelated dialog later never removes an older, genuinely successful entry).
  function cancelRecent() {
    const last = list[0];
    if (!last || pending !== last) return;
    pending = null;
    if (last.n > 1) last.n--; else list.shift();
    chip?.classList.remove("on");
  }
  function confirmRecent() { if (pending && pending === list[0]) { pending = null; show(list[0]); } }
  function setOn(v) { on = !!v; try { localStorage.setItem(KEY, on ? "1" : "0"); } catch { /* optional */ } if (!on) { list = []; chip?.classList.remove("on"); } }
  addEventListener("pagehide", () => { list = []; });
  DT.recentKeys = { record, cancelRecent, confirmRecent, setConfirming, setOn, isOn: () => on, list: () => list.slice(), names: NAMES };
})();
