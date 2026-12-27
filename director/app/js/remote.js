(() => {
  // 仅在电脑本机（127.0.0.1 / localhost）显示「离线使用 / 在线访问」切换按钮；
  // 通过远程中继域名访问时用户已登录，不再重复显示。
  if (location.hostname !== "127.0.0.1" && location.hostname !== "localhost") {
    return;
  }
  const escape = value => { const node = document.createElement("span"); node.textContent = value; return node.innerHTML; };
  const API = window.DT.api.route("/amiaomiao_h3/director/remote");
  let state = { enabled: false, connected: false, logged_in: false, username: "", server: "https://h3direct.huibaolinks.com", last_error: "" };
  let busy = false, generation = 0;
  let authMode = "login";

  function el(tag, attrs, html) {
    const n = document.createElement(tag);
    if (attrs) Object.entries(attrs).forEach(([k, v]) => {
      if (k === "class") n.className = v;
      else n.setAttribute(k, v);
    });
    if (html != null) n.innerHTML = html;
    return n;
  }

  const fab = el("button", { type:"button", class:"btn is-ghost sm h3r-status", "aria-haspopup":"dialog" },
    '<span class="h3r-dot" aria-hidden="true"></span><span class="h3r-label"></span><i class="pi pi-globe" aria-hidden="true"></i>');
  DT.mountRemote = root => {
    if (root && !root.hidden) root.querySelector(".tb-r .tb-sep, .sh-tools [data-act=new]")?.before(fab);
  };
  const mask = el("div", { class: "h3r-mask", hidden: "" });
  const card = el("div", { class: "h3r-card" });
  mask.appendChild(card);

  mask.addEventListener("click", (e) => { if (e.target === mask) mask.hidden = true; });
  fab.addEventListener("click", () => { mask.hidden = false; render(); });

  function updateFab() {
    const label = !state.enabled ? "离线" : state.connected ? "在线" : "连接中";
    fab.classList.toggle("is-on", state.enabled && state.connected);
    fab.classList.toggle("is-wait", state.enabled && !state.connected);
    fab.querySelector(".h3r-label").textContent = label;
    fab.dataset.tip = "远程访问 · " + (state.enabled ? label : "离线，仅本机使用");
    fab.setAttribute("aria-label", fab.dataset.tip);
  }

  async function refresh() {
    try {
      const version = generation;
      const r = await fetch(API + "/status");
      if (r.ok) {
        const next = await r.json();
        if (version !== generation || busy) return;
        const changed = JSON.stringify(next) !== JSON.stringify(state);
        state = next;
        updateFab();
        if (changed && !mask.hidden && state.logged_in && !busy) render();
      }
    } catch (_) {}
  }

  async function change(path, body) {
    if (busy) return;
    busy = true; generation++;
    const msg = card.querySelector(".h3r-msg");
    card.querySelectorAll("button").forEach(b => b.disabled = true);
    try {
      const r = await fetch(API + "/" + path, {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)});
      const d = await r.json().catch(() => ({}));
      if (!r.ok || typeof d.enabled !== "boolean") { msg.textContent = d.error || "操作失败，请重试"; return; }
      state = d; updateFab(); render();
    } catch { msg.textContent = "连接失败，请稍后重试"; }
    finally { busy = false; card.querySelectorAll("button").forEach(b => b.disabled = false); }
  }
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !mask.hidden) { e.stopPropagation(); mask.hidden=true; } }, true);
  function render() {
    if (state.logged_in) {
      card.innerHTML = `
        <div class="h3r-head"><span class="h3r-title">阿喵喵导演台 · 访问模式</span><button class="h3r-close" id="h3rClose">×</button></div>
        <div class="h3r-info">
          <div>当前账号：<b>${escape(state.username || "-")}</b></div>
          <div>隧道状态：<b>${state.enabled ? (state.connected ? "● 已上线" : "○ 连接中…") : "○ 离线使用中"}</b></div>
          <div>手机访问：<b>${state.server}/</b></div>
          ${state.last_error ? `<div style="color:#ff8b8b;margin-top:4px">最近错误：${escape(state.last_error)}</div>` : ""}
        </div>
        <button class="h3r-btn" id="h3rToggle">${state.enabled ? "切回离线使用" : "开启在线访问"}</button>
        <button class="h3r-btn danger" id="h3rLogout">退出账号</button><div class="h3r-msg"></div>
      `;
      card.querySelector("#h3rClose").onclick = () => (mask.hidden = true);
      card.querySelector("#h3rToggle").onclick = () => change("toggle",{enabled:!state.enabled});
      card.querySelector("#h3rLogout").onclick = () => change("logout",{});
      return;
    }

    card.innerHTML = `
      <div class="h3r-head"><span class="h3r-title">阿喵喵导演台 · 开启在线访问</span><button class="h3r-close" id="h3rClose">×</button></div>
      <div class="h3r-seg">
        <button id="h3rMLogin" class="${authMode === "login" ? "on" : ""}">登录账号</button>
        <button id="h3rMReg" class="${authMode === "register" ? "on" : ""}">注册码开号</button>
      </div>
      <div class="h3r-field"><label>服务器地址</label><input readonly id="h3rSrv" value="${state.server || "https://h3direct.huibaolinks.com"}"></div>
      <div class="h3r-field"><label>用户名</label><input id="h3rUser" autocomplete="username"></div>
      <div class="h3r-field"><label>密码</label><input id="h3rPass" type="password" autocomplete="current-password"></div>
      ${authMode === "register" ? '<div class="h3r-field"><label>注册码</label><input id="h3rInv" placeholder="例如 H3-XXXX-XXXX"></div>' : ""}
      <button class="h3r-btn" id="h3rSubmit">${authMode === "login" ? "登录并上线" : "注册并上线"}</button>
      <div class="h3r-msg" id="h3rMsg"></div>
    `;
    card.querySelector("#h3rClose").onclick = () => (mask.hidden = true);
    card.querySelector("#h3rMLogin").onclick = () => { authMode = "login"; render(); };
    card.querySelector("#h3rMReg").onclick = () => { authMode = "register"; render(); };
    card.querySelector("#h3rSubmit").onclick = async () => {
      const msg = card.querySelector("#h3rMsg");
      msg.textContent = "";
      const body = {
        server: card.querySelector("#h3rSrv").value.trim(),
        username: card.querySelector("#h3rUser").value.trim(),
        password: card.querySelector("#h3rPass").value,
      };
      if (authMode === "register") body.invite_code = card.querySelector("#h3rInv").value.trim();
      await change(authMode,body);
    };
  }

  document.addEventListener("DOMContentLoaded", () => {
    updateFab();
    DT.mountRemote(document.querySelector("#desk:not([hidden]), #shelf:not([hidden])"));
    document.body.appendChild(mask);
    refresh();
    setInterval(() => { if (!busy && (state.enabled || !mask.hidden)) refresh(); }, 5000);
  });
})();
