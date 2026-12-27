// Bookshelf (plan §5.13): source sidebar + grid / list of series. Works on book summaries
// (DT.sync.books()) so it never loads a whole series just to draw a cover.
(() => {
  const DT = window.DT, { $, esc, h, ago } = DT.u, M = DT.model;
  const st = { source: "all", view: "grid", sort: "edited", q: "", size: 180, sel: new Set(), anchor: null, busy: null };
  const books = () => DT.sync.books();
  const book = (id) => books().find((b) => b.id === id);
  const wfName = (id) => DT.data.workflows.find((w) => w.id === id)?.name;

  // Typographic cover (§5.13): first character + full title on a soft hue derived from the title.
  const hue = (t) => [...t].reduce((a, c) => (a * 31 + c.codePointAt(0)) % 360, 7);
  const bar = (b) => {
    const n = b.shots || 1;
    return `<span class="cover-bar"><i style="width:${(b.finals / n) * 100}%"></i><b style="width:${(b.drafts / n) * 100}%"></b></span>`;
  };
  const coverHtml = (b, cls = "") => b.cover
    ? `<div class="cover ${cls}" style="--h:${hue(b.title)}"><img src="${esc(DT.api.route(b.cover))}" alt="" draggable="false" onerror="this.remove()"><span class="cover-fb"><span>${esc([...b.title][0] || "?")}</span>${cls ? "" : `<em>${esc(b.title)}</em>`}</span>${cls ? "" : bar(b)}</div>`
    : `<div class="cover is-type ${cls}" style="--h:${hue(b.title)}"><span>${esc([...b.title][0] || "?")}</span>${cls ? "" : `<em>${esc(b.title)}</em>${bar(b)}`}</div>`;
  const meta = (b) => `${b.shots} 段 · ${b.finals} 精修${b.drafts ? ` · ${b.drafts} 草稿` : ""} · ${ago(b.edited)}`;

  function list() {
    let out = books().slice();
    if (st.source === "recent") out = out.filter((b) => Date.now() - b.edited < 7 * 864e5);
    if (st.q) {
      const q = st.q.toLowerCase();
      out = out.filter((b) => b.title.toLowerCase().includes(q) || (b.titles || []).some((t) => t.toLowerCase().includes(q)));
    }
    const by = { edited: (a, b) => b.edited - a.edited, title: (a, b) => a.title.localeCompare(b.title, "zh"), created: (a, b) => b.created - a.created }[st.sort];
    return out.sort(by);
  }

  function render() {
    const root = $("#shelf");
    const items = list(), all = books().length;
    const recent = books().filter((b) => Date.now() - b.edited < 7 * 864e5).length;
    const head = st.source === "workflows" ? "工作流 API" : st.source === "recent" ? "最近" : "全部剧集";
    root.innerHTML = `
      <header class="sh-bar">
        <div class="sh-brand"><i class="pi pi-video"></i><span>阿喵喵导演台</span></div>
        <div class="sh-tools">
          ${st.source === "workflows" ? "" : `
          <div class="seg" role="group" aria-label="视图">
            <button aria-pressed="${st.view === "grid"}" data-view="grid" data-tip="网格"><i class="pi pi-th-large"></i></button>
            <button aria-pressed="${st.view === "list"}" data-view="list" data-tip="列表"><i class="pi pi-list"></i></button></div>
          ${st.view === "grid" ? `<input type="range" class="sh-size" min="140" max="260" step="10" value="${st.size}" aria-label="卡片大小" data-tip="卡片大小（Ctrl + 滚轮）">` : ""}
          <select class="field sh-sort" aria-label="排序" data-tip="排序">
            <option value="edited"${st.sort === "edited" ? " selected" : ""}>按最后编辑</option>
            <option value="title"${st.sort === "title" ? " selected" : ""}>按剧名</option>
            <option value="created"${st.sort === "created" ? " selected" : ""}>按创建时间</option></select>
          <label class="search sh-search"><i class="pi pi-search"></i><input class="field" placeholder="搜索剧集或段落" value="${esc(st.q)}" aria-label="搜索"></label>`}
          <button class="icon-btn" data-appearance data-tip="外观" aria-label="外观"><i class="pi pi-palette"></i></button>
          <button class="btn is-primary" data-act="new" data-tip="新建剧集" data-kbd="Alt+N"><i class="pi pi-plus"></i>新建剧集</button>
        </div>
      </header>
      <nav class="sh-side" aria-label="来源">
        ${[["all", "pi-book", "全部剧集", all], ["recent", "pi-clock", "最近", recent], ["workflows", "pi-sitemap", "工作流 API", DT.data.workflows.length]]
          .map(([k, ic, name, n]) => `<button class="sh-src${st.source === k ? " is-on" : ""}" data-src="${k}"><i class="pi ${ic}"></i><span>${name}</span><em>${n}</em></button>`).join("")}
      </nav>
      <main class="sh-main" tabindex="-1">
        <h1 class="sh-title">${head}</h1>
        ${DT.data.shelfError ? `<div class="notice is-bad"><i class="pi pi-exclamation-triangle"></i><div><b>读不到剧集</b><p>${esc(DT.data.shelfError)}</p></div><button class="btn sm" data-act="reload">重试</button></div>` : ""}
        ${st.source === "workflows" ? workflowsHtml() : items.length ? (st.view === "grid" ? gridHtml(items) : listHtml(items)) : emptyHtml()}
      </main>`;
    DT.mountRemote?.(root);
    root.style.setProperty("--card", `${st.size}px`);
  }

  const gridHtml = (items) => `<div class="sh-grid" role="listbox" aria-multiselectable="true">${items.map((b) => `
    <div class="sh-card${st.sel.has(b.id) ? " is-sel" : ""}${st.busy === b.id ? " is-busy" : ""}" role="option" tabindex="0" data-id="${b.id}" aria-selected="${st.sel.has(b.id)}">
      ${coverHtml(b)}
      <div class="sh-name" data-rename="${b.id}">${esc(b.title)}</div>
      <div class="sh-meta">${b.error ? `<span class="is-bad">读不出来</span>` : meta(b)}</div></div>`).join("")}</div>`;

  // The workflow API column only appears when the shelf uses more than one (§5.13).
  const listHtml = (items) => {
    const many = new Set(items.map((b) => b.workflow)).size > 1;
    const cols = [["", ""], ["title", "剧名"], ["", "段数"], ["", "精修"], ["", "Clip Bin 项目"], ...(many ? [["", "工作流 API"]] : []), ["edited", "最后编辑"]];
    return `<div class="sh-table${many ? "" : " no-wf"}" role="listbox" aria-multiselectable="true">
      <div class="sh-tr sh-th">${cols.map(([k, n]) => `<div${k ? ` data-sort="${k}" class="${st.sort === k ? "is-sorted" : ""}"` : ""}>${n}${st.sort === k && k ? ` <i class="pi pi-angle-down"></i>` : ""}</div>`).join("")}</div>
      ${items.map((b) => `<div class="sh-tr${st.sel.has(b.id) ? " is-sel" : ""}" role="option" tabindex="0" data-id="${b.id}" aria-selected="${st.sel.has(b.id)}">
        <div>${coverHtml(b, "is-mini")}</div><div class="sh-tname" data-rename="${b.id}">${esc(b.title)}</div><div>${b.shots}</div><div>${b.finals}</div>
        <div class="t2">${esc(b.project)}</div>${many ? `<div class="t2">${esc(wfName(b.workflow) || "未选择")}</div>` : ""}<div class="t2">${ago(b.edited)}</div></div>`).join("")}</div>`;
  };

  const emptyHtml = () => st.q
    ? `<div class="empty"><p>没有匹配“${esc(st.q)}”的剧集</p><button class="btn" data-act="clear-q">清除搜索</button></div>`
    : `<div class="empty"><p>还没有剧集</p><button class="btn is-primary lg" data-act="new">新建剧集</button><span class="t3">或把工作流 API 拖到这里导入</span></div>`;

  const workflowsHtml = () => `${DT.data.workflows.length ? "" : `<p class="t2 wf-empty">还没有工作流 API。在 ComfyUI 里调好工作流，用“导出 (API)”存成 JSON，再拖到这里。</p>`}<div class="wf-list">${DT.data.workflows.map((w) => {
    const users = books().filter((b) => b.workflow === w.id).length;
    const mode = { single: "单采", dual: "双采" }[w.sampling];
    const preview = { single: "KJ 预览", separate: "分采预览", shared: "共用预览", partial: "预览连线待核对" }[w.previewMode];
    const features = [mode, preview, w.canContinue && "可接续", w.canSkipDraftDecode && "可跳过草稿解码"].filter(Boolean);
    const info = w.error ? `<span class="is-bad">${esc(w.error)}</span>`
      : `导入于 ${ago(w.imported)} · ${esc(features.join(" · ") || "可选插槽 " + w.slots.optional + "/7")}${w.noLora ? " · 没有 LoRA 加载器" : ""}${w.steps ? ` · 步数 ${w.steps[0]} / ${w.steps[1]}` : ""}`;
    return `<div class="wf-row" data-wf="${esc(w.id)}"><i class="pi pi-sitemap"></i><div class="wf-main"><div class="wf-name">${esc(w.name)}</div>
      <div class="t3">${info}</div>${(w.warnings || []).map((msg) => `<div class="t3 is-warn">${esc(msg)}</div>`).join("")}</div>
      <span class="t2">${users ? `${users} 部剧集使用` : "未使用"}</span><button class="icon-btn" data-wfmenu="${esc(w.id)}" data-tip="更多"><i class="pi pi-ellipsis-h"></i></button></div>`;
  }).join("")}</div>
    <div class="drop-zone" data-act="import"><i class="pi pi-upload"></i><span>拖入 API 格式的工作流 JSON，或点击选择文件</span></div>`;

  // ----- selection (Windows: click / Ctrl+click / Shift+click / Ctrl+A) -----
  function select(id, e) {
    const ids = list().map((b) => b.id);
    if (e && e.shiftKey && st.anchor) {
      const a = ids.indexOf(st.anchor), b = ids.indexOf(id);
      if (!e.ctrlKey) st.sel.clear();
      ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((x) => st.sel.add(x));
    } else if (e && e.ctrlKey) {
      st.sel.has(id) ? st.sel.delete(id) : st.sel.add(id);
      st.anchor = id;
    } else { st.sel = new Set([id]); st.anchor = id; }
    render();
    $(`#shelf [data-id="${id}"]`)?.focus();
  }

  // Live renames load the series once, change only the title and save it back.
  async function setTitle(id, title) {
    if (!DT.live) { const s = DT.data.series.find((x) => x.id === id); s.title = title; s.edited = Date.now(); return; }
    const { board } = await DT.api.board(id, "none");
    const saved = (await DT.api.saveBoard(id, { ...board, title }, board.edit_revision ?? board.revision)).board;
    Object.assign(book(id), { title: saved.title, edited: saved.updated_at * 1000 });
  }

  function rename(id) {
    const b = book(id), el = $(`#shelf [data-rename="${id}"]`);
    if (!b || !el) return;
    const input = h(`<input class="field sh-rename" value="${esc(b.title)}" aria-label="剧名">`);
    el.replaceWith(input);
    input.focus(); input.select();
    let fin = false;
    const done = async (save) => {
      if (fin) return; fin = true;
      const v = input.value.trim();
      if (save && v && v !== b.title) {
        try { await setTitle(id, v); DT.toast("已重命名"); } catch (e) { DT.toast(e.message); }
      }
      render();
    };
    input.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); });
    input.addEventListener("blur", () => done(true));
  }

  async function remove(ids) {
    const names = ids.map((id) => book(id)?.title).filter(Boolean);
    const ok = await DT.confirm({
      title: ids.length > 1 ? `删除 ${ids.length} 部剧集？` : `删除“${names[0]}”？`,
      body: "只删除导演台里的剧集记录。Clip Bin 里的卡片和视频都会保留，可以在 ComfyUI 里继续使用。",
      ok: "删除", danger: true,
    });
    if (!ok) return;
    let n = 0;
    for (const id of ids) {
      if (!DT.live) { DT.data.series = DT.data.series.filter((s) => s.id !== id); n++; continue; }
      try { await DT.api.deleteBoard(id, book(id).title); DT.data.shelf = DT.data.shelf.filter((b) => b.id !== id); n++; }
      catch (e) { DT.toast(`“${book(id)?.title}”：${e.message}`); }
    }
    st.sel.clear();
    render();
    if (n) DT.toast(n > 1 ? `已删除 ${n} 部剧集` : "已删除剧集");
  }

  function menuFor(id) {
    const ids = st.sel.has(id) ? [...st.sel] : [id];
    if (!st.sel.has(id)) { st.sel = new Set([id]); render(); }
    const one = ids.length === 1;
    return [
      { label: "打开", icon: "pi-folder-open", kbd: "Enter", disabled: !one, run: () => DT.app.openSeries(id) },
      { label: "预览开头", icon: "pi-play", kbd: "Space", disabled: !one, run: () => quickLook(id) },
      "-",
      { label: "重命名", icon: "pi-pencil", kbd: "F2", disabled: !one, run: () => rename(id) },
      { label: "复制剧集", icon: "pi-copy", disabled: !one, run: () => duplicate(id) },
      { label: "打开 Clip Bin 文件夹", icon: "pi-folder", disabled: !one || !DT.live, run: () => DT.api.openClipProject(book(id).project).catch((e) => DT.toast(e.message)) },
      "-",
      { label: one ? "删除剧集" : `删除 ${ids.length} 部剧集`, icon: "pi-trash", danger: true, kbd: "Delete", run: () => remove(ids) },
    ];
  }

  // The copy keeps the script (acts, scenes, prompts, references, LoRA), not the generated cards.
  async function duplicate(id) {
    try {
      if (DT.live) {
        const { board } = await DT.api.board(id, "none");
        const copy = { ...board, title: `${board.title} 副本`, shots: board.shots.map((x) => ({ ...x, take: null })) };
        const made = (await DT.api.createBoard(copy)).board;
        await DT.sync.loadShelf();
        st.sel = new Set([made.id]);
      } else {
        const s = DT.data.series.find((x) => x.id === id), copy = JSON.parse(JSON.stringify(s));
        copy.id = DT.u.uid("ser"); copy.title = `${s.title} 副本`; copy.edited = copy.created = Date.now(); copy.cards = [];
        M.segments(copy).forEach((g) => (g.cover = null));
        DT.data.series.unshift(copy);
        st.sel = new Set([copy.id]);
      }
      render();
      DT.toast("已复制剧集（不含已生成的卡）");
    } catch (e) { DT.toast(e.message); }
  }

  async function quickLook(id) {
    let clip = null, title = book(id)?.title || "";
    if (DT.live) {
      try {
        const r = await DT.api.board(id, "board");
        const shot = r.board.shots.find((x) => x.take && r.clips[x.take]?.video_url);
        if (shot) clip = { src: DT.api.route(r.clips[shot.take].video_url), poster: DT.api.route(r.clips[shot.take].thumbnail_url), stage: r.clips[shot.take].clip_stage === "draft" ? "draft" : "final", seg: shot.title };
      } catch (e) { DT.toast(e.message); return; }
    } else {
      const s = DT.data.series.find((x) => x.id === id);
      const first = M.segments(s).map((g) => M.cover(s, g)).find((c) => c && c.video);
      if (first) clip = { src: first.video, poster: DT.u.img(first), stage: first.stage, seg: M.seg(s, first.seg)?.title };
    }
    if (!clip) { DT.toast("这部剧集还没有可以播放的正片"); return; }
    DT.player.quickLook({ title, src: clip.src, poster: clip.poster, context: { segTitle: clip.seg, stage: clip.stage } });
  }

  // Single click on a book: an info popover with 打开 as the primary action (§5.13).
  function infoPop(id) {
    const b = book(id), anchor = $(`#shelf [data-id="${id}"] .cover`) || $(`#shelf [data-id="${id}"]`);
    if (!b || !anchor) return;
    const body = h(`<div class="pop-body book-pop">
      <div class="bp-top">${coverHtml(b, "is-mini bp-cover")}<div class="bp-t"><b class="bp-name">${esc(b.title)}</b>
        <span class="t3">${b.shots} 段 · ${b.finals} 精修${b.drafts ? ` · ${b.drafts} 草稿` : ""}</span></div></div>
      <dl class="bp-kv"><dt>工作流 API</dt><dd>${esc(wfName(b.workflow) || "未选择")}</dd><dt>Clip Bin</dt><dd>${esc(b.project)}</dd><dt>最后编辑</dt><dd>${ago(b.edited)}</dd></dl>
      <div class="pop-acts">
        <button class="btn is-primary" data-bp="open"><i class="pi pi-folder-open"></i>打开</button>
        <button class="icon-btn" data-bp="look" data-tip="预览开头" data-kbd="Space"><i class="pi pi-play"></i></button>
        <button class="icon-btn" data-bp="rename" data-tip="重命名" data-kbd="F2"><i class="pi pi-pencil"></i></button>
        <button class="icon-btn" data-bp="more" data-tip="更多"><i class="pi pi-ellipsis-h"></i></button></div></div>`);
    body.addEventListener("click", (e) => {
      const k = e.target.closest("[data-bp]")?.dataset.bp; if (!k) return;
      if (k === "open") { DT.pop.close(); DT.app.openSeries(id); }
      if (k === "look") { DT.pop.close(); quickLook(id); }
      if (k === "rename") { DT.pop.close(); rename(id); }
      if (k === "more") DT.menu.atElement(menuFor(id).filter((x) => x === "-" || !["打开", "预览开头", "重命名"].includes(x.label)), e.target.closest("button"));
    });
    DT.pop.open(anchor, body, { side: "right", replace: true, find: () => $(`#shelf [data-id="${id}"] .cover`) });
    setTimeout(() => body.querySelector("[data-bp=open]")?.focus(), 30);
  }

  const clipLibraryRoot = "/extensions/ComfyUI-ximiao-H3-Toolbox/refs/";
  let clipLibraryStyle;
  async function browseClipProjects(trigger, select) {
    if(!DT.live){select.focus();try{select.showPicker?.();}catch{}return;}
    trigger.disabled = true;
    try {
      clipLibraryStyle ||= new Promise((resolve, reject) => {
        const css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = clipLibraryRoot + "refs.css?v=director-picker";
        css.onload = resolve;
        css.onerror = () => { css.remove(); reject(new Error("片段项目库样式未加载")); };
        document.head.append(css);
      }).catch(error => { clipLibraryStyle = null; throw error; });
      const [{ openLibraryBrowser }] = await Promise.all([
        import(clipLibraryRoot + "library_browser.js?v=director-picker"), clipLibraryStyle,
      ]);
      const parent = trigger.closest(".modal.on");
      if (!parent) return;
      parent.inert = true;
      try {
        openLibraryBrowser({
          scope: "clips", current: select.value, clipAssetKind: "stage_dual", selectionOnly: true,
          url: path => path,
          fetchJson: async path => {
            const response = await fetch(path, { cache: "no-store" });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            return data;
          },
          onClose: () => { parent.inert = false; trigger.focus(); },
          onUse: name => {
            if (![...select.options].some(option => option.value === name)) select.add(new Option(name, name));
            select.value = name;
            select.dispatchEvent(new Event("change", { bubbles: true }));
          },
        });
      } catch (error) {
        parent.inert = false;
        throw error;
      }
    } catch (error) {
      DT.toast(`打不开片段项目库：${error.message}`);
    } finally {
      trigger.disabled = false;
    }
  }

  function motionPanel(body,button){
    const s={acts:[]},current=DT.live?"":"演示项目",lib=DT.data.library;
    const initial=DT.live?[]:lib.video.filter(x=>!x.orphan);
    const demos=DT.live?null:{...DT.demoProjects,[current]:{image:lib.image.filter(x=>!x.orphan),video:initial,audio:[]}};
    let images=[];
    const roles=new Set();
    const root=h(`<div class="motion-form">
      <div class="motion-line"><b>生成方式</b><div class="motion-switch" role="group" aria-label="生成方式"><button data-chain="off" aria-pressed="true">独立生成</button><button data-chain="on" aria-pressed="false">依次接续</button></div></div>
      <div class="t3" data-explain aria-live="polite">每段独立生成，适合分镜剪辑。</div>
      <div class="motion-line"><b>动作视频</b><span class="t3" data-source-name></span><button class="btn sm" data-project-motion>从项目库选择</button></div>
      <div class="motion-line"><b>主体角色（可选）</b><span class="t3" data-role-count></span><button class="btn sm" data-role-project>从项目库选择</button></div>
      <div class="motion-roles" aria-label="角色图"></div><small class="t3" data-hint></small>
      <label>基础提示词（可选）<textarea class="field" rows="2" maxlength="20000" placeholder="可选，写入每个新段落"></textarea></label>
      <details><summary></summary><div class="motion-line"><button class="btn sm" data-all-motion>全选</button><button class="btn sm" data-none-motion>清空选择</button></div><div class="transfer-list"></div></details>
      <div class="t3">每个视频对应一段，时长跟随 Video 1。创建后可继续编辑，不自动生成。</div>
      <div role="status" aria-live="polite"></div></div>`);
    const q=sel=>root.querySelector(sel);
    let from=current, rows=[], chosen=new Set(), busy=false,roleProject="";
    const selected=()=>rows.filter(x=>chosen.has(x.id));
    const roleList=()=>[...roles].map(id=>images.find(x=>x.id===id));
    function update(){
      const list=selected(),sec=list.reduce((sum,v)=>sum+(+v.dur||0),0);
      q("summary").textContent=`编排明细 · 已选 ${list.length}/${rows.length} · 共 ${sec.toFixed(1)} 秒`;
      q("[data-role-count]").textContent=roles.size?`已选 ${roles.size}/9`:"";
      button.textContent=busy?"核对素材中…":`一键创建 ${list.length} 段`;
      let reason="";
      try{M.validateMotion(s,list,roleList())}catch(err){reason=err.message}
      button.disabled=busy||!!reason;
      q("[role=status]").textContent=reason;
      let pos=0;
      q(".transfer-list").querySelectorAll("input").forEach((box,i)=>{
        box.checked=chosen.has(rows[i].id);
        box.nextElementSibling.textContent=box.checked?String(++pos).padStart(2,"0"):"—";
      });
    }
    function renderRoles(){
      q("[data-hint]").textContent=roles.size?"按选择顺序放入各段，点击图片移除。创建后可逐段更换。":"";

      q(".motion-roles").innerHTML=roleList().map((x,i)=>`<button aria-label="移除 ${esc(x.name)}" data-role-index="${i}" aria-pressed="${roles.has(x.id)}" title="${esc(x.name)}"><img loading="lazy" src="${esc(x.src)}" alt=""><span>${esc(x.name)}</span><b>${roles.has(x.id)?[...roles].indexOf(x.id)+1:""}</b></button>`).join("")||"可稍后在各段单独添加";
    }
    function source(name,items){
      from=name;
      rows=items.slice().sort((a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true}));
      const slices=rows.filter(x=>x.entry?.source==="segments");
      chosen=new Set((slices.length?slices:rows).map(x=>x.id));
      q("[data-source-name]").textContent=name;
      q(".transfer-list").innerHTML=rows.map((x,i)=>`<label><input type="checkbox" data-row-motion="${i}"><b></b>${x.poster?`<img loading="lazy" src="${esc(x.poster)}" alt="">`:""}<span>${esc(x.name)}</span><small>${M.availableRef("video",x)&&x.dur?(+x.dur.toFixed(2))+" 秒":"不可用"}</small></label>`).join("");
      update();
    }
    root.onclick=e=>{
      const b=e.target.closest("button");if(!b||busy)return;
      if(b.dataset.chain){
        q("[data-explain]").textContent=b.dataset.chain==="on"?"后一段承接前一段，适合一镜到底。":"每段独立生成，适合分镜剪辑。";
        root.querySelectorAll("[data-chain]").forEach(x=>x.setAttribute("aria-pressed",String(x===b)));
        return;
      }
      if(b.hasAttribute("data-role-project")||b.hasAttribute("data-project-motion")){
        const role=b.hasAttribute("data-role-project"),project=role?roleProject:from;
        return DT.reference.open({current:project,selected:project||current,kind:role?"image":"video",
          multi:{demos,ids:[...(role?roles:chosen)],limit:role?9:500},label:role?"使用角色":"使用视频",
          pick:(name,data,ids)=>{
            if(role){
              roleProject=name;images=data.items.image;roles.clear();ids.forEach(id=>roles.add(id));renderRoles();
            }else{source(name,data.items.video);chosen=new Set(ids)}
            update();
          }});
      }
      if(b.dataset.roleIndex!=null){
        roles.delete(roleList()[+b.dataset.roleIndex].id);renderRoles();q("[data-role-project]").focus();
      }else if(b.hasAttribute("data-all-motion"))chosen=new Set(rows.map(x=>x.id));
      else if(b.hasAttribute("data-none-motion"))chosen.clear();
      update();
    };
    root.onchange=e=>{
      const i=e.target.dataset.rowMotion;
      if(i!=null){const id=rows[+i].id;if(e.target.checked)chosen.add(id);else chosen.delete(id);update()}
    };
    body.append(root);renderRoles();source(current,initial);
    async function createMotion(title,workflow){
      const wf=DT.data.workflows.find(w=>w.id===workflow),chain=q("[data-chain=on]").getAttribute("aria-pressed")==="true";
      if(!wf||wf.noRefs||(chain&&wf.canContinue===false))throw Error("请选择支持参考素材和所选生成方式的工作流");
      busy=true;update();
      try{
        if(DT.live){
          const check=async(project,kind,list)=>{
            const fresh=await DT.sync.readKind(project,kind);
            for(const x of list){
              const v=fresh.find(y=>y.id===x.id);
              if(!v||!M.availableRef(kind,v)||v.name!==x.name||v.dur!==x.dur||v.entry?.segment_id!==x.entry?.segment_id)throw Error("素材已变化，请重新选择项目");
            }
          };
          await Promise.all([check(from,"video",selected()),roles.size&&check(roleProject,"image",roleList())]);
        }
        if(!root.isConnected)return;
        const scene=M.motionScene(s,selected(),roleList(),q("textarea").value,chain);
        const book={id:DT.u.uid("ser"),title,project:title,workflow,refProject:roles.size?roleProject:from,creationMode:"motion",
          created:Date.now(),edited:Date.now(),cards:[],ui:{seg:scene.segments[0].id},
          defaults:{seconds:6,ratio:"16:9",orientation:"竖",megapixels:0.9,upscale:1.5,...wf.settings},
          globalLoras:{first:[],second:[]},rules:{duration:{kind:"video",slot:1,seconds:6}},
          acts:[{id:DT.u.uid("a"),title:"第一幕",scenes:[scene]}]};
        const library={video:selected(),image:roleList(),audio:[]};
        if(!DT.live){
          for(const k of ["video","image"])for(const x of library[k])if(!lib[k].some(y=>y.id===x.id))lib[k].push({...x,orphan:true});
          DT.data.series.unshift(book);return book.id;
        }
        const payload=DT.sync.boardFrom(book,library);
        if(new Blob([JSON.stringify(payload)]).size>7900000)throw Error("剧集过大，请减少视频或缩短提示词");
        const {board}=await DT.api.createBoard(payload);
        await DT.sync.loadShelf().catch(()=>DT.toast("剧集已创建，书架稍后刷新"));
        return board.id;
      }finally{busy=false;update()}
    }
    return {root,update,createMotion};
  }

  function newSeries() {
    const recentWf = DT.data.workflows.find((w) => w.id === DT.data.prefs.lastWorkflow && !w.error) || DT.data.workflows.find((w) => !w.error);
    const body = h(`<div class="form">
      <label class="row"><span>剧名</span><input class="field" name="title" placeholder="例如：短片 001" autofocus maxlength="80"></label>
      <div class="row"><label for="new-series-project">Clip Bin 项目</label><div class="row-in"><select class="field" id="new-series-project" name="project"><option value="">按剧名新建项目</option>
        ${DT.data.projects.map((p) => `<option>${esc(p)}</option>`).join("")}</select><button class="btn" type="button" data-clip-library><i class="pi pi-video" aria-hidden="true"></i>片段库</button></div></div>
      <label class="row"><span>工作流 API</span><select class="field" name="wf">${DT.data.workflows.filter((w) => !w.error).map((w) => `<option value="${esc(w.id)}"${w === recentWf ? " selected" : ""}>${esc(w.name)}</option>`).join("")}
        <option value="__import">导入新的工作流 API…</option></select></label>
      <p class="t3 form-note">生成用的模型、采样器和显存设置都来自所选的工作流 API。</p></div>`);
    const select = body.querySelector("[name=project]");
    const panel = h('<section class="clip-transfer" hidden></section>');
    select.closest(".row").after(panel);
    let epoch=0, inventory=null, mode="link", busy=false;
    const selected=()=>[...panel.querySelectorAll("input[data-item]:checked")].map(el=>inventory.items[Number(el.dataset.item)]);
    function count(){
      if(!inventory||!panel.querySelector("output"))return;
      const rows=selected(), ids=new Set(rows.map(x=>x.id));
      panel.querySelector("[data-all]").textContent=rows.length===inventory.items.length?"清空选择":"全选";
      const detached=rows.filter(x=>x.parent&&!ids.has(x.parent)).length;
      panel.querySelector("output").textContent=`${rows.length} 个片段 · ${new Set(rows.map(x=>x.group)).size} 段`+(detached?` · ${detached} 个缺少上游`:"");
    }
    panel.addEventListener("change",count);
    panel.addEventListener("click",e=>{
      const button=e.target.closest("button");
      if(!button)return;
      if(button.dataset.mode){
        mode=button.dataset.mode;
        panel.querySelectorAll("[data-mode]").forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
        panel.querySelector(".transfer-body").hidden=mode==="link";
        panel.querySelector(".link-info").hidden=mode!=="link";
      }else if(button.hasAttribute("data-all")){
        const boxes=[...panel.querySelectorAll("[data-item]")], all=boxes.every(x=>x.checked);
        boxes.forEach(x=>x.checked=!all);count();
      }
    });
    select.addEventListener("change",async()=>{
      const project=select.value,ticket=++epoch;
      const titleInput=body.querySelector("[name=title]");
      if(!titleInput.value.trim()||titleInput.value===titleInput.dataset.inferred){
        titleInput.value=project.slice(0,80);titleInput.dataset.inferred=titleInput.value;
      }
      inventory=null; mode="link";panel.hidden=!project;panel.replaceChildren();
      if(!project)return;
      mode="loading";panel.textContent="正在核对片段…";
      let result;
      try{
        result=DT.live?await DT.api.importPreview(project):DT.demoImport(project);
      }catch(err){
        if(ticket!==epoch)return;
        mode="error";panel.textContent=err.message+" ";
        const retry=h('<button type="button" class="btn">重新读取</button>');
        retry.onclick=()=>select.dispatchEvent(new Event("change"));
        const link=h('<button type="button" class="btn">仅关联项目</button>');
        link.onclick=()=>{mode="link";panel.textContent="仅关联项目，创建空白段落。";};
        panel.append(retry,link);return;
      }
      if(ticket!==epoch)return;
      inventory=result;
      if(!result.items.length){mode="link";panel.textContent=`无可导入的双采片段，将创建空白段落。已跳过 ${result.skipped} 项。`;return;}
      mode="import";
      panel.innerHTML=`<div class="transfer-modes"><button type="button" class="btn" data-mode="import" aria-pressed="true">导入已有片段</button><button type="button" class="btn" data-mode="link" aria-pressed="false">仅关联项目</button></div>
        <p class="link-info" hidden>从空白段落开始，已有片段保留在项目库。</p>
        <div class="transfer-body"><div class="transfer-count"><output aria-live="polite"></output><button type="button" class="btn sm" data-all>清空选择</button></div>
        <div class="transfer-list">${result.items.map((x,i)=>`<label><input type="checkbox" checked data-item="${i}">${x.thumb?`<img alt="" loading="lazy" src="${esc(x.thumb)}">`:""}<span>${esc(x.title)}${x.version?" · V"+x.version:""}<small>${esc(x.date)}${x.prompt?"":" · 无提示词"}${x.refs?"":" · 无素材记录"}</small></span><span>${x.final?"精修":"草稿"}${x.seconds?" · "+Number(x.seconds).toFixed(1)+"s":""}</span></label>`).join("")}</div>
        <p>同段版本合并，原文件留在项目库。导入后请核对素材和接续，精修导入草稿需先另出新版本。${result.skipped?"已跳过 "+result.skipped+" 项。":""}</p></div>`;
      count();
    });
    const sel = body.querySelector("[name=wf]");
    body.querySelector("[data-clip-library]").addEventListener("click", e => browseClipProjects(e.currentTarget, body.querySelector("[name=project]")));
    const pickImport = () => DT.views.importWorkflow((w) => {
      sel.querySelector(`option[value="${CSS.escape(w.id)}"]`)?.remove();
      sel.insertAdjacentHTML("afterbegin", `<option value="${esc(w.id)}">${esc(w.name)}</option>`); sel.value = w.id;
    });
    sel.addEventListener("change", () => { if (sel.value === "__import") { sel.value = recentWf?.id || ""; pickImport(); } });
    const d = DT.dialog.open({
      resize:"create",title: "新建剧集", body, width: 660,
      buttons: [
        { label: "创建", kind: "primary", default: true, run: (close) => {
          const tEl = body.querySelector("[name=title]"), title = tEl.value.trim();
          if (!title) { tEl.focus(); tEl.classList.add("is-invalid"); return false; }
          if (!sel.value || sel.value === "__import") { DT.toast("先导入一份工作流 API"); pickImport(); return false; }
          const project = body.querySelector("[name=project]").value || title;
          DT.data.prefs.lastWorkflow = sel.value;
          if(busy)return false;
          if(motion){
            busy=true;body.inert=true;
            panelMotion.createMotion(title,sel.value).then(id=>{
              if(id&&body.isConnected){close(true);DT.app.openSeries(id)}
            }).catch(err=>DT.toast(err.message)).finally(()=>{busy=false;body.inert=false});
            return false;
          }
          if(mode==="error"){DT.toast("请重新读取片段或选择仅关联项目");return false;}
          if(busy||mode==="loading"){DT.toast("请稍候");return false;}
          const rows=mode==="import"?selected():[];
          if(mode==="import"&&!rows.length){DT.toast("请至少选择一个片段，或切换到仅关联项目");return false;}
          const payload=mode==="import"?{ids:rows.map(x=>x.id),token:inventory.token}:null;
          busy=true;
          create(title,project,sel.value,payload,rows).then(id=>{
            if(id&&body.isConnected){close(true);DT.app.openSeries(id,{focusPrompt:!payload});}
          }).finally(()=>{busy=false;});
          return false;
        } },
        { label: "取消" },
      ],
    });
    let motion=false,panelMotion;
    const go=d.el.querySelector(".dlg-foot .is-primary");
    const modes=h('<div class="motion-switch" role="group" aria-label="创作模式"><button class="btn" data-create-mode="normal" aria-pressed="true">普通创作</button><button class="btn" data-create-mode="motion" aria-pressed="false">动作迁移</button></div>');
    body.prepend(modes);
    modes.onclick=e=>{
      const target=e.target.closest("[data-create-mode]");if(!target||busy)return;
      motion=target.dataset.createMode==="motion";
      for(const x of modes.children)x.setAttribute("aria-pressed",String(x===target));
      for(const x of [select.closest(".row"),panel,body.querySelector(".form-note")])x.style.display=motion?"none":"";
      if(motion)panelMotion??=motionPanel(body,go);
      if(panelMotion)panelMotion.root.style.display=motion?"":"none";
      if(motion)panelMotion.update();else{go.disabled=false;go.textContent="创建"}
    };
    if (!DT.data.workflows.some((w) => !w.error)) setTimeout(() => d.el.isConnected && pickImport(), 80);
  }

  async function create(title, project, workflow, payload, rows) {
    const ids = { act: DT.u.uid("a"), scene: DT.u.uid("sc"), shot: DT.u.uid("s") };
    if (!DT.live) {
      const firstSeg = { id: ids.shot, title: "", after: null, cover: null, seconds: 6, settings: {}, steps: null, notes: "", prompt: "", refs: { image: [], audio: [], video: [] }, loras: { first: [], second: [] } };
      DT.data.series.unshift({ id: DT.u.uid("ser"), title, project, workflow, cover: null, created: Date.now(), edited: Date.now(),
        defaults: { seconds: 6, ratio: "16:9", orientation: "竖", megapixels: 0.9, upscale: 1.5 }, globalLoras: { first: [], second: [] },
        acts: [{ id: ids.act, title: "第一幕", scenes: [{ id: ids.scene, title: "第一场", segments: [firstSeg] }] }], cards: [], ui: { seg: firstSeg.id } });
      const book=DT.data.series[0];
      if(payload)DT.demoApply(book,firstSeg,rows);
      return book.id;
    }
    const wf = DT.data.workflows.find((w) => w.id === workflow);
    const set = wf?.settings || {};
    const defaults = { seconds: set.seconds || 6, ratio: set.ratio || "16:9", orientation: set.orientation || "竖", megapixels: set.megapixels || 0.9, upscale: set.upscale || 1.5 };
    try {
      const { board } = await DT.api.createBoard({ ...(payload?{clip_import:payload}:{}), title, project, ref_project: project, template: workflow, defaults,
        acts: [{ id: ids.act, title: "第一幕" }], scenes: [{ id: ids.scene, act: ids.act, title: "第一场" }],
        shots: [{ id: ids.shot, title: "", scene: ids.scene, prompt: "", seconds: defaults.seconds }] });
      await DT.sync.loadShelf();
      return board.id;
    } catch (e) { DT.toast(e.message); return null; }
  }

  // ----- events -----
  function bind() {
    const root = $("#shelf");
    root.addEventListener("click", (e) => {
      if (e.target.closest("[data-appearance]")) return DT.appearance.open();
      const t = e.target;
      if (t.closest("[data-act=new]")) return newSeries();
      if (t.closest("[data-act=clear-q]")) { st.q = ""; return render(); }
      if (t.closest("[data-act=reload]")) return DT.sync.loadShelf().then(render);
      if (t.closest("[data-act=import]")) return DT.views.importWorkflow(() => render());
      const src = t.closest("[data-src]"); if (src) { st.source = src.dataset.src; st.sel.clear(); return render(); }
      const v = t.closest("[data-view]"); if (v) { st.view = v.dataset.view; return render(); }
      const so = t.closest("[data-sort]"); if (so) { st.sort = so.dataset.sort; return render(); }
      const wm = t.closest("[data-wfmenu]"); if (wm) return DT.menu.atElement(DT.views.workflowMenu(wm.dataset.wfmenu, render), wm);
      const card = t.closest("[data-id]");
      if (card) {
        if (st.busy) return;
        if (e.ctrlKey || e.shiftKey) return select(card.dataset.id, e);
        // Plain click selects and shows the info popover (§5.13); double click opens. The first click
        // re-renders the shelf, so the second one is detected here instead of via “dblclick”.
        if (e.detail >= 2 || window.innerWidth <= 900) { DT.pop.close(); return DT.app.openSeries(card.dataset.id); }
        select(card.dataset.id, e);
        return infoPop(card.dataset.id);
      }
      if (t.closest(".sh-main") && !e.ctrlKey && !e.shiftKey) { st.sel.clear(); render(); }
    });
    root.addEventListener("contextmenu", (e) => {
      const c = e.target.closest("[data-id]");
      if (!c) return;
      e.preventDefault();
      if (!st.sel.has(c.dataset.id)) { st.sel = new Set([c.dataset.id]); st.anchor = c.dataset.id; render(); }
      DT.menu.show(menuFor(c.dataset.id), e.clientX, e.clientY);
    });
    root.addEventListener("input", (e) => {
      if (e.target.matches(".sh-search input")) { st.q = e.target.value; const pos = e.target.selectionStart; render(); const i = $("#shelf .sh-search input"); i.focus(); i.setSelectionRange(pos, pos); }
      if (e.target.matches(".sh-size")) { st.size = +e.target.value; root.style.setProperty("--card", `${st.size}px`); }
    });
    root.addEventListener("change", (e) => { if (e.target.matches(".sh-sort")) { st.sort = e.target.value; render(); } });
    root.addEventListener("wheel", (e) => {
      if (!e.ctrlKey || st.view !== "grid") return;
      e.preventDefault();
      st.size = Math.max(140, Math.min(260, st.size + (e.deltaY < 0 ? 10 : -10)));
      root.style.setProperty("--card", `${st.size}px`);
      const r = $("#shelf .sh-size"); if (r) r.value = st.size;
    }, { passive: false });
    // Drag a workflow API JSON anywhere onto the shelf.
    root.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); root.classList.add("is-drop"); } });
    root.addEventListener("dragleave", (e) => { if (e.target === root || !root.contains(e.relatedTarget)) root.classList.remove("is-drop"); });
    root.addEventListener("drop", (e) => {
      e.preventDefault(); root.classList.remove("is-drop");
      const f = [...e.dataTransfer.files].find((x) => x.name.endsWith(".json"));
      if (f) DT.views.importWorkflow(() => render(), f); else DT.toast("请拖入 .json 格式的工作流 API");
    });
  }

  function key(e) {
    if (DT.u.isText(e.target)) return false;
    const ids = list().map((b) => b.id);
    const cur = st.anchor && ids.includes(st.anchor) ? st.anchor : null;
    if (e.altKey && e.key.toLowerCase() === "n") { newSeries(); return true; }
    if (e.ctrlKey && e.key.toLowerCase() === "a") { st.sel = new Set(ids); render(); return true; }
    if (e.ctrlKey && e.key.toLowerCase() === "f") { $("#shelf .sh-search input")?.focus(); return true; }
    if (!cur) {
      if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key) && ids.length) { select(ids[0]); return true; }
      return false;
    }
    if (e.key === "Enter") { DT.app.openSeries(cur); return true; }
    if (e.key === " ") { quickLook(cur); return true; }
    if (e.key === "F2") { rename(cur); return true; }
    if (e.key === "Delete") { remove(st.sel.size ? [...st.sel] : [cur]); return true; }
    if (e.shiftKey && e.key === "F10") { const el = $(`#shelf [data-id="${cur}"]`); DT.menu.atElement(menuFor(cur), el); return true; }
    const cols = st.view === "grid" ? Math.max(1, Math.round($("#shelf .sh-grid").clientWidth / (st.size + 24))) : 1;
    const step = { ArrowRight: st.view === "grid" ? 1 : 0, ArrowLeft: st.view === "grid" ? -1 : 0, ArrowDown: cols, ArrowUp: -cols }[e.key];
    if (step) { const i = Math.max(0, Math.min(ids.length - 1, ids.indexOf(cur) + step)); select(ids[i], { shiftKey: e.shiftKey, ctrlKey: false }); return true; }
    return false;
  }

  // Opening a book takes a moment over the network; dim it meanwhile.
  function busy(id, on) {
    st.busy = on ? id : null;
    $(`#shelf [data-id="${id}"]`)?.classList.toggle("is-busy", on);
  }

  DT.shelf = { render, bind, key, newSeries, busy, state: st };
})();
