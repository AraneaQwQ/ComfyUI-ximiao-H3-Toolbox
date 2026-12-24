(() => {
  const DT = window.DT = window.DT || {}, key = "dt.appearance", root = document.documentElement;
  const themes = [["graphite", "石墨"], ["light", "浅色"], ["warm", "护眼"],
    ["sand", "暖灰"], ["dimmed", "冷灰"], ["paper", "纸面"], ["gruvbox", "黄纸"]];
  const accents = [["default", "随主题"], ["teal", "青绿"], ["blue", "蓝"], ["amber", "琥珀"], ["rose", "玫红"], ["violet", "紫"]];
  const sizes = [["compact","紧凑"],["standard","标准"],["comfort","舒适"],["large","大字"]];
  function normalize(raw) {
    return {
      uiSize: sizes.some(([id])=>id===raw?.uiSize) ? raw.uiSize : "comfort",
      theme: themes.some(([id]) => id === raw?.theme) ? raw.theme : "graphite",
      accent: accents.some(([id]) => id === raw?.accent) ? raw.accent : "default",
      glass: raw?.glass === true,
    };
  }
  function read() {
    try { return normalize(JSON.parse(localStorage.getItem(key))); }
    catch { return normalize(null); }
  }
  let prefs = read();
  function apply() {
    root.dataset.uiSize = prefs.uiSize;
    root.dataset.theme = prefs.theme;
    root.dataset.accent = prefs.accent;
    root.toggleAttribute("data-glass", prefs.glass);
  }
  apply();
  window.addEventListener("storage", (e) => {
    if (e.storageArea !== localStorage || (e.key !== key && e.key !== null)) return;
    prefs = read(); apply();
    refreshPanels();
  });

  function refreshPanels() {
    for (const el of document.querySelectorAll(".appearance")) fill(el);
  }
  function fill(el) {
    for (const input of el.querySelectorAll("input")) input.checked = input.type === "checkbox" ? prefs.glass : prefs[input.name] === input.value;
  }
  function panel() {
    const el = DT.u.h(`<div class="appearance">
      <fieldset class="ap-row"><legend>界面字号</legend><div class="ap-options seg">
        ${sizes.map(([id,label])=>`<label><input type="radio" name="uiSize" value="${id}"><span>${label}</span></label>`).join("")}
      </div><div class="ap-type-note">素材名称随卡片适度缩放。提示词正文字号单独设置。</div></fieldset>
      <fieldset class="ap-row"><legend>主题</legend><div class="ap-options seg">
        ${themes.map(([id, label]) => `<label><input type="radio" name="theme" value="${id}"><span>${label}</span></label>`).join("")}
      </div></fieldset>
      <fieldset class="ap-row"><legend>强调色</legend><div class="ap-options ap-swatches">
        ${accents.map(([id, label]) => `<label data-swatch="${id}"><input type="radio" name="accent" value="${id}"><span class="ap-swatch" aria-hidden="true"></span><span>${label}</span></label>`).join("")}
      </div></fieldset>
      <div class="ap-row"><label class="switch"><input type="checkbox" name="glass"><i></i>毛玻璃</label></div>
    </div>`);
    fill(el);
    el.addEventListener("change", ({ target }) => {
      prefs = normalize({ ...prefs, [target.name]: target.type === "checkbox" ? target.checked : target.value });
      apply();
      try { localStorage.setItem(key, JSON.stringify(prefs)); } catch { /* Optional persistence. */ }
      refreshPanels();
    });
    return el;
  }
  DT.appearance = {
    panel,
    open() {
      DT.dialog.open({ title: "外观", width: 540, body: panel(),
        buttons: [{ label: "完成", kind: "primary", default: true }] });
    },
  };
})();
