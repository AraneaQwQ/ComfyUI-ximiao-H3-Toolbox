(() => {
  const DT = window.DT, { h, esc, clamp } = DT.u;
  const KINDS = [["image", "图片", "image"], ["audio", "音频", "volume-up"], ["video", "视频", "video"]];
  const duration = (sec) => sec > 0 ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}` : "";
  const thumb = (kind, it) => {
    const url = kind === "image" ? it.src : kind === "video" ? it.poster : "";
    const icon = KINDS.find(([k]) => k === kind)?.[2] || "images";
    return url ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async" draggable="false">` : `<i class="pi pi-${icon}" aria-hidden="true"></i>`;
  };
  function preview(kind, it) {
    if (!it?.src) return;
    if (kind === "audio") {
      DT.player.pauseAll();
      const audio = h(`<audio class="ref-audio" controls preload="metadata" src="${esc(it.src)}"></audio>`);
      DT.dialog.open({ title: it.name, body: audio, onClose: () => audio.pause() }); return;
    }
    DT.player.quickLook(kind === "image" ? { title: it.name, img: it.full || it.src }
      : { title: it.name, src: it.src, poster: it.poster, context: { title: it.name } });
  }

  // `kind` both picks the detail tab and (when it is a real kind) defaults the "contains" filter, so opening from
  // the audio pane lists projects that have audio first. Projects without it stay visible, faded and last.
  function open({ current, selected = current, kind = "all", label = "使用这个项目", multi, pick }) {
    const demos=multi?.demos, selections=new Map(), target=kind;
    let chosen=new Set();
    let has = kind === "all" ? "all" : kind;
    const body = h(`<div class="rp">
      <aside class="rp-side" aria-label="项目列表">
        <div class="rp-tools"><label class="search"><i class="pi pi-search"></i><input class="field" placeholder="搜索项目" aria-label="搜索项目" autofocus></label>
          <select class="field" aria-label="项目排序"><option value="recent">最近更新</option><option value="name">名称</option></select>
          <button class="icon-btn sm rp-refresh" aria-label="刷新项目" data-tip="刷新项目"><i class="pi pi-refresh"></i></button>
          <div class="seg rp-has" role="group" aria-label="只看含有"><button data-rp-has="all">全部</button>${KINDS.map(([k, label]) => `<button data-rp-has="${k}">有${label}</button>`).join("")}</div></div>
        <div class="rp-projects"></div>
      </aside>
      <section class="rp-detail" aria-label="项目内容">
        <header class="rp-head"><h3></h3><div class="seg" role="group" aria-label="素材类型">
          <button data-rp-kind="all">全部</button>${KINDS.map(([k, label]) => `<button data-rp-kind="${k}">${label}</button>`).join("")}</div></header>
        <div class="rp-items" aria-live="polite"></div>
      </section></div>`);
    const list = body.querySelector(".rp-projects"), detail = body.querySelector(".rp-items");
    const query = body.querySelector("input"), sort = body.querySelector("select"), refresh = body.querySelector(".rp-refresh");
    const cache = new Map();
    const forProject = (name) => {
      if (!cache.has(name)) cache.set(name, (DT.live ? DT.sync.readLibrary(name) : Promise.resolve({ items: demos?.[name]||DT.data.library })));
      return cache.get(name);
    };
    let stamp = 0, closed = false, loaded;
    // The filtered kind is emphasized so its count reads first; zero counts are quiet.
    const counts = (row) => KINDS.map(([k, name]) => { const n = row[k] || 0; return `<span class="rp-n${k === has ? " is-on" : ""}${n ? "" : " is-zero"}">${name} ${n}</span>`; }).join(" · ");
    const projects = () => {
      const index = demos?Object.entries(demos).map(([name,x])=>({name,image:x.image.length,video:x.video.length,cover:x.image[0]?.src})): (DT.data.refProjectIndex || []).slice();
      for (const name of new Set([current, selected].filter(Boolean))) if (!index.some((p) => p.name === name)) index.push({ name });
      const term = query.value.trim().toLocaleLowerCase();
      const rows = index.filter((p) => p.name.toLocaleLowerCase().includes(term));
      // Empty for the wanted kind = still listed (never surprising), but faded and after the ones that have it.
      const empty = (p) => has !== "all" && !(p[has] > 0);
      rows.sort((a, b) => (empty(a) - empty(b)) || (sort.value === "recent" ? (b.updated || "").localeCompare(a.updated || "") : 0) || a.name.localeCompare(b.name, "zh"));
      body.querySelectorAll("[data-rp-has]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.rpHas === has));
      const firstEmpty = rows.findIndex(empty);
      list.innerHTML = rows.map((p, i) => `${i === firstEmpty && i > 0 ? `<p class="rp-divider t3">没有${KINDS.find(([k]) => k === has)[1]}的项目</p>` : ""}<button class="rp-project${empty(p) ? " is-empty" : ""}" data-rp-project="${esc(p.name)}" aria-pressed="${p.name === selected}">
        <span class="rp-cover">${thumb("image", { src: p.cover })}</span><span class="rp-meta"><b>${esc(p.name)}</b>
        <span class="t2">${counts(p)}</span><span class="t2">${esc([p.name === current ? "剧集正在使用" : "", p.updated?.slice(0, 10)].filter(Boolean).join(" · "))}</span></span></button>`).join("")
        || '<p class="rp-status">没有匹配的项目</p>';
    };
    const usable=x=>DT.model.availableRef(target,x)&&(target==="image"||x.dur>=0.2&&x.dur<=150);
    function mark(){
      choose.disabled=!chosen.size||chosen.size>multi.limit;
      choose.textContent=label+" · "+chosen.size;
      const order=new Map([...chosen].map((id,i)=>[id,i+1]));
      detail.querySelectorAll("[data-pick-index]").forEach(b=>{
        const pos=order.get(loaded.items[target][+b.dataset.pickIndex].id);
        b.textContent=pos?(target==="image"?pos:"✓"):"+";
        b.setAttribute("aria-pressed",String(!!pos));
      });
    }
    if(multi){
      body.querySelector(".rp-has").remove();
      body.querySelector(".rp-head .seg").remove();
      body.querySelector(".rp-head").insertAdjacentHTML("beforeend",'<div class="row-in">'+(target==="video"?'<button class="btn sm" data-check-all>全选</button>':'')+'<button class="btn sm" data-uncheck>清空选择</button></div>');
      body.addEventListener("click",e=>{
        if(!loaded)return;
        const b=e.target.closest("[data-pick-index]");
        if(b){
          const id=loaded.items[target][+b.dataset.pickIndex].id;
          if(chosen.has(id))chosen.delete(id);
          else if(chosen.size<multi.limit)chosen.add(id);
          else return DT.toast("最多选择 "+multi.limit+" 项");
        }else if(e.target.closest("[data-uncheck]"))chosen.clear();
        else if(e.target.closest("[data-check-all]")){
          const all=loaded.items[target].filter(usable);
          if(all.length>multi.limit)return DT.toast("超过 500 段，请分批选择");
          all.forEach(x=>chosen.add(x.id));
        }else return;
        mark();
      });
    }
    const draw = () => {
      body.querySelector(".rp-head h3").textContent = selected || "未选择项目";
      body.querySelectorAll("[data-rp-kind]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.rpKind === kind));
      if (!loaded || loaded.failed) return;
      detail.innerHTML = KINDS.filter(([k]) => kind === "all" || k === kind).map(([k, name]) => `<section class="rp-group">
        <h4>${name} <span class="t2">${loaded.items[k].length}</span></h4>${loaded.items[k].length ? `<div class="rp-grid">${loaded.items[k].map((it, i) => `<button class="rp-tile" data-rp-asset="${k}:${i}" ${it.src ? "" : "disabled"} aria-label="预览 ${esc(it.name)}">
        <span class="rp-thumb">${thumb(k, it)}${it.dur ? `<span class="tile-dur">${duration(it.dur)}</span>` : ""}</span><b title="${esc(it.name)}">${esc(it.name)}</b></button>`).join("")}</div>`
          : `<p class="rp-status">没有${name}</p>`}</section>`).join("");
      if(multi){
        detail.querySelectorAll("[data-rp-asset]").forEach((tile,i)=>{
          const x=loaded.items[target][i],wrap=h('<div class="pick-wrap"></div>');
          tile.replaceWith(wrap);wrap.append(tile,h(`<button class="pick-check" data-pick-index="${i}" aria-label="选择 ${esc(x.name)}" ${usable(x)?"":"disabled"}></button>`));
        });
        mark();
      }
    };
    async function select(name) {
      selected = name; loaded = null; const serial = ++stamp;
      choose.disabled = true; projects(); draw();
      if (!name) { detail.innerHTML = ""; return; }
      detail.innerHTML = '<p class="rp-status">正在读取项目…</p>';
      try {
        const result = await forProject(name);
        if (closed || serial !== stamp) return;
        if (result.failed) throw new Error("项目暂时无法读取");
        loaded = result; choose.disabled = false;
        if(multi&&target==="video")loaded={...result,items:{...result.items,video:result.items.video.slice().sort((a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true}))}};
        if(multi){
          const rows=loaded.items[target].filter(usable);
          const slices=rows.filter(x=>x.entry?.source==="segments");
          const ids=selections.get(name)??(name===current?multi.ids:target==="image"?[]:(slices.length?slices:rows).map(x=>x.id));
          const available=new Set(rows.map(x=>x.id));
          chosen=new Set([...ids].filter(id=>available.has(id)));
          selections.set(name,chosen);
        }
        draw();
      } catch (e) {
        if (closed || serial !== stamp) return;
        cache.delete(name);
        detail.innerHTML = `<p class="rp-status">${esc(e.message)} <button class="btn sm" data-rp-retry>重试</button></p>`;
      }
    }
    const dialog = DT.dialog.open({ resize:"projects", title: multi?"项目库 · "+(target==="image"?"主体角色":"动作视频"):"参考素材项目", body, width: 1080, cls: "is-ref-picker", onClose: () => { closed = true; },
      buttons: [{ label, kind: "primary", run: () => {
        if (!loaded||(multi&&choose.disabled)) return false;
        choose.disabled = true;
        Promise.resolve().then(() => multi?pick(selected, loaded, [...chosen]):pick(selected, loaded)).then(() => dialog.close())
          .catch((err) => { choose.disabled = false; DT.toast(err.message); });
        return false;
      } }, { label: "取消" }] });
    const choose = dialog.el.querySelector(".dlg-foot .is-primary");

    query.addEventListener("input", projects);
    sort.addEventListener("change", projects);
    refresh.hidden = !DT.live;
    refresh.onclick = async () => {
      refresh.disabled = true;
      try { await DT.sync.loadReferenceProjects(); if (!closed) { cache.clear(); await select(selected); } }
      catch (e) { if (!closed) DT.toast(e.message); }
      finally { refresh.disabled = false; }
    };
    body.addEventListener("click", (e) => {
      const p = e.target.closest("[data-rp-project]"), media = e.target.closest("[data-rp-kind]"), asset = e.target.closest("[data-rp-asset]"), hasBtn = e.target.closest("[data-rp-has]");
      if (hasBtn) { has = hasBtn.dataset.rpHas; if (has !== "all") kind = has; projects(); draw(); return; }
      if (p) { const name = p.dataset.rpProject; select(name); list.querySelector('[aria-pressed="true"]')?.focus(); }
      else if (media) { kind = media.dataset.rpKind; draw(); }
      else if (asset) { const [k, i] = asset.dataset.rpAsset.split(":"); preview(k, loaded?.items[k][i]); }
      else if (e.target.closest("[data-rp-retry]")) select(selected);
    });
    if(multi&&DT.live)DT.sync.loadReferenceProjects().then(()=>{if(!closed)projects()}).catch(err=>DT.toast(err.message));
    select(selected);
    return dialog;
  }

  // Survives the library view being rebuilt (tab switches, back from edit). Reset when the series changes.
  const libState = { series: null, filter: "all", view: "grid", query: "", purpose: "", sort: "native", scroll: 0, selected: [], unused: false };
  function manage(series, kind, onClose, locateId) {
    if (!series) return;
    const host = h('<div class="rm-host"></div>');
    mountLibrary(host, series, kind, locateId);
    DT.dialog.open({ resize:"library", title: "整理素材库", sub: series.refProject || series.project, body: host, cls: "rm-drawer", onClose });
  }
  function summary() {
    return KINDS.map(([k, label]) => `${label} ${DT.data.library[k].filter((it) => !it.orphan).length}`).join(" · ");
  }
  const undoBySeries=new WeakMap();
  function demoUndo(series,kind){
    if(!undoBySeries.has(series))undoBySeries.set(series,new Map());
    const stacks=undoBySeries.get(series),key=JSON.stringify([series.refProject||series.project,kind]);
    if(!stacks.has(key))stacks.set(key,[]);
    return stacks.get(key);
  }
  function libraryActions({series,current,root,choices,usage,draw,paintInfo,getBusy,setBusy,valid=()=>true,demoKind}){
    async function edit(rows, patch, remove = false, impact) {
      if (getBusy() || !rows.length || !stillHere()) return;
      setBusy(true); paintInfo();
      try {
        if (DT.live) {
          await DT.sync.editLibrary(current, rows[0].k, rows.map(({ it }) => it.id), patch, remove, impact);
        } else if (!remove) rows.forEach(({ it }) => Object.assign(it, patch));
        else {
          const stack = demoUndo(series,rows[0].k);
          stack.push(rows.map(r=>r.it));
          rows.forEach(({ it }) => { it.orphan = true; });
        }
        DT.toast(remove ? "已解除项目关联，原文件已保留" : "素材信息已保存");
      } catch (err) { DT.toast(err.message); }
      finally { setBusy(false); if (root.isConnected) draw(); }
    }
    const stillHere = () => root.isConnected && DT.model.series() === series &&
      current === (series.refProject || series.project) && (!DT.live || current === DT.data.libraryProject) && valid();
    async function historyDialog() {
      if (getBusy() || !stillHere()) return;
      setBusy(true);
      try {
        if(!DT.live){
          const stack=demoUndo(series,demoKind);
          if(!stack.length)return DT.toast("没有可恢复的关联");
          stack.pop().forEach(it=>it.orphan=false);
          draw();DT.toast("已恢复上一批关联");return;
        }
        const records = await Promise.all(["image", "audio"].map(async kind => ({
          kind, ...await DT.api.referenceChange({action:"list", project:current, kind})
        })));
        if (!stillHere()) return;
        const panel = h('<div class="dlg-text"><p>每类可按解除顺序逐批撤销，最多保留 50 批。恢复前会核对目录和原文件。</p></div>');
        for (const r of records.filter(x => x.token)) {
          const term = r.kind === "image" ? "图片" : "音频";
          const block = h('<section><p></p><p></p><button class="btn sm"></button></section>');
          block.children[0].textContent = term + " · " + r.count + " 项 · " + new Date(r.at*1000).toLocaleString();
          block.children[1].textContent = r.labels.join("、") + (r.count > r.labels.length ? "…" : "");
          const button = block.querySelector("button");
          button.textContent = r.available ? "恢复这批" + term : "目录已变化，无法直接恢复";
          button.disabled = !r.available;
          button.onclick = async () => {
            if (getBusy() || !stillHere()) return;
            setBusy(true); button.disabled = true;
            try {
              const result = await DT.api.referenceChange({action:"restore", project:current, kind:r.kind, token:r.token});
              if (!stillHere()) return;
              await DT.sync.refreshReferenceProject(current, series);
              if (stillHere()) { draw(); dialog.close(); DT.toast(result.journal_pending ? "关联已恢复，恢复记录未写完，请检查磁盘" : "已恢复" + r.count + "项" + term + "关联"); }
            } catch (err) { DT.toast(err.message); button.disabled = false; }
            finally { setBusy(false); }
          };
          panel.append(block);
        }
        if (!panel.querySelector("section")) panel.append("本项目暂无可恢复的记录。");
        const dialog = DT.dialog.open({title:"恢复项目关联", sub:current, body:panel, buttons:[{label:"关闭"}]});
      } catch (err) { DT.toast(err.message); }
      finally { setBusy(false); }
    }
    async function remove(rows,keepers,revision) {
      if (getBusy() || !stillHere() || !rows.length || rows.some(r => r.k === "video" || r.k !== rows[0].k)) return;
      const ids = rows.map(r => r.it.id), kind = rows[0].k;
      const active = () => stillHere() && rows.every(r=>DT.data.library[r.k].includes(r.it)&&!r.it.orphan);
      let impact;
      if (DT.live) {
        setBusy(true); paintInfo();
        try {
          impact = await DT.api.referenceImpact(current, kind, ids);
          if(keepers&&revision!==impact?.revision)throw Error("素材库已变化，请重新查重");
          if (!impact?.revision || !impact.counts) throw new Error("未取得引用检查结果");
        } catch (err) {
          DT.toast(err.message); return;
        } finally {
          setBusy(false);
          if (root.isConnected) paintInfo();
        }
        if (!active() || JSON.stringify(choices().map(r => r.key)) !== JSON.stringify(rows.map(r => r.key))) return;
      }
      const affected = [...new Set(rows.flatMap(usage))].map(g => "第 " + DT.model.no(series, g) + " 段 " + (g.title || "未命名"));
      const parked = DT.model.bench(series)[kind].filter(r => ids.includes(r.id)).length;
      const c = impact?.counts;
      const detail = c ? [
        "已核对 " + impact.files + " 个文件，其他素材卡引用 " + c.catalogs + " 处",
        "剧本 " + c.boards + " 处 · 历史 " + c.history + " 处 · 其他任务记录 " + c.jobs + " 处 · 模板 " + c.templates + " 处",
        "独立片段历史 " + c.clips + " 处",
        impact.queue_ok ? "实时队列 · 运行中 " + c.running + " 处 · 排队中 " + c.waiting + " 处" : "实时队列不可读取，请稍后重新核对。",
        "后续改动目录或原文件会阻止恢复。",
        c.pending && "未完成任务仍引用所选素材 " + c.pending + " 处。",
        impact.linked && "有 " + impact.linked + " 个文件存在硬链接。",
        c.unknown && "有 " + c.unknown + " 处无法核验，引用统计可能不完整。",
        "统计仅覆盖已保存的可识别引用，不能据此删除文件。"
      ] : ["演示模式未扫描磁盘引用。"];
      if (affected.length) detail.unshift("本剧正在使用：" + affected.join("、"));
      if (parked) detail.unshift("剧集候场 " + parked + " 项");
      DT.dialog.open({
        title: keepers ? "收起 "+ids.length+" 张重复库卡？" : "从「" + current + "」素材库移除 " + ids.length + " 项？",
        body: '<div class="dlg-text">保留原文件、段落和候场引用。可在「恢复关联」中撤销。' +
          detail.filter(Boolean).map(line => "<p>" + esc(line) + "</p>").join("") + "</div>",
        buttons: impact && !impact.queue_ok ? [{ label:"关闭" }] : [{ label: keepers?"确认整理":"从素材库移除", kind: "danger", risky: true, run: () => {
          if (!active()) return DT.toast("项目已切换，请重新选择");
          edit(rows, {}, true, keepers?{...impact,keepers}:impact);
        } }, { label: "取消" }]
      });
    }
    return {edit,remove,historyDialog};
  }
  function mountLibrary(host, series, kind, locateId) {
    const current = series.refProject || series.project;
    const scope = JSON.stringify([series.id, current]);
    if (libState.series !== scope) Object.assign(libState, { series: scope, filter: "all", view: "grid", query: "", purpose: "", sort: "native", scroll: 0, selected: [], unused: false });
    let filter = kind || libState.filter, view = libState.view, anchor, visible = [], busy = false;
    // A direct jump starts unfiltered without discarding the previous library search.
    const startState = locateId ? { ...libState,query:"",purpose:"",unused:false,scroll:0,selected:[JSON.stringify([kind,locateId])] } : libState;
    const selected = new Set(startState.selected);
    host.innerHTML = `<div class="rm"><div class="rm-tools">
      <div class="seg" aria-label="素材类型"><button data-rm-kind="all">全部</button>${KINDS.map(([k, label]) => `<button data-rm-kind="${k}">${label}<span class="rm-kind-n"></span></button>`).join("")}</div>
      <label class="search"><i class="pi pi-search"></i><input class="field" type="search" aria-label="搜索素材" placeholder="搜索素材"></label>
      <select class="field rm-purpose" aria-label="素材用途"></select>
      <label class="rm-unused"><input type="checkbox" data-rm-unused>本剧未出场</label>
      <select class="field rm-sort" aria-label="素材排序"><option value="native">原有顺序</option><option value="name">名称</option><option value="duration">时长</option></select>
      <div class="seg" aria-label="显示方式"><button class="icon-btn sm" data-rm-view="grid" aria-label="网格" data-tip="网格"><i class="pi pi-th-large"></i></button><button class="icon-btn sm" data-rm-view="list" aria-label="列表" data-tip="列表"><i class="pi pi-list"></i></button></div>
      <button class="btn sm" data-rm-act="upload"><i class="pi pi-upload"></i>上传</button>
      </div><div class="rm-main"><div class="rm-media"></div><aside class="rm-info" aria-label="素材信息"></aside></div>
      <div class="rm-footer"><span role="status"></span>${DT.live ? '<button class="btn sm" data-rm-act="restore">恢复关联</button>' : ""}</div></div>`;
    const root = host.firstElementChild, media = root.querySelector(".rm-media"), info = root.querySelector(".rm-info");
    const search = root.querySelector("input[type=search]"), purpose = root.querySelector(".rm-purpose"), sort = root.querySelector(".rm-sort");
    const choices = () => visible.filter((r) => selected.has(r.key));
    const unused = root.querySelector("[data-rm-unused]");
    const keyOf = (k, id) => JSON.stringify([k, id]);
    const entries = () => KINDS.flatMap(([k]) => DT.data.library[k].filter((it) => !it.orphan).map((it) => ({ k, it, key: keyOf(k, it.id) })));
    let usages;
    const usage = (row) => usages.get(row.key) || [];
    function paintInfo() {
      const rows = choices(), one = rows.length === 1 ? rows[0] : null, k = rows[0]?.k;
      const editable = rows.length && rows.every((r) => r.k === k) && (k !== "video" || one);
      root.querySelector(".rm-footer span").textContent = rows.length ? `已选 ${rows.length} 项` : `${visible.length} 项`;
      const used = one ? usage(one) : [];
      info.innerHTML = one ? `<div class="rm-inspect"><button class="rm-large" data-rm-act="preview" ${one.it.src ? "" : "disabled"} aria-label="预览素材">${thumb(k, one.it)}</button>
        <h3>${esc(one.it.name)}</h3><p class="t2">${esc([duration(one.it.dur), one.it.pool].filter(Boolean).join(" · "))}</p>
        <form class="rm-form"><label>名称<input class="field" name="name" maxlength="60" value="${esc(one.it.name)}" required></label>
        ${k === "video" ? "" : `<label>用途<select class="field" name="purpose">${DT.editor.PURPOSES[k].map((p) => `<option${p === one.it.purpose ? " selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
        <label>备注<textarea class="field" name="note" maxlength="400" rows="3">${esc(one.it.note || "")}</textarea></label>`}
        <button class="btn sm" type="submit" ${busy ? "disabled" : ""}>保存信息</button></form>
        <section class="rm-usage"><h4>本剧引用</h4>${DT.model.bench(series)[k].some((r) => r.id === one.it.id) ? '<p class="t2">已加入剧集候场</p>' : ""}${used.length ? used.map((g) => `<p class="t2">第 ${DT.model.no(series, g)} 段 · ${esc(g.title || "未命名段落")}</p>`).join("") : '<span class="t2">没有段落引用</span>'}</section></div>`
        : rows.length ? `<div class="rm-inspect"><h3>已选 ${rows.length} 项</h3>${editable ? `<form class="rm-form"><label>批量改用途<select class="field" name="purpose">${DT.editor.PURPOSES[k].map((p) => `<option>${esc(p)}</option>`).join("")}</select></label><button class="btn sm" type="submit" ${busy ? "disabled" : ""}>应用用途</button></form>` : ""}</div>`
          : '<div class="empty sm"><p>未选中素材</p></div>';
      if (editable && k !== "video") info.insertAdjacentHTML("beforeend", `<button class="btn is-ghost sm rm-remove" data-rm-act="remove" ${busy ? "disabled" : ""}>${busy ? "处理中…" : "从本剧素材库移除"}</button>`);
    }
    function draw() {
      usages = new Map();
      for (const g of DT.model.segments(series)) for (const [k] of KINDS) {
        for (const id of new Set(g.refs[k].map((ref) => ref.id))) {
          const key = keyOf(k, id);
          if (!usages.has(key)) usages.set(key, []);
          usages.get(key).push(g);
        }
      }
      const all = entries(), available = all.filter((r) => filter === "all" || r.k === filter);
      const options = [...new Set(available.map(({ it }) => it.purpose).filter(Boolean))];
      const old = purpose.value;
      purpose.innerHTML = '<option value="">全部用途</option>' + options.map((p) => `<option>${esc(p)}</option>`).join("");
      if (options.includes(old)) purpose.value = old;
      const term = search.value.trim().toLocaleLowerCase();
      visible = available.filter((r) => (!unused.checked || !usage(r).length) && (!purpose.value || r.it.purpose === purpose.value) && [r.it.name, r.it.note].some((v) => String(v || "").toLocaleLowerCase().includes(term)));
      if (sort.value !== "native") visible.sort((a, b) => (sort.value === "duration" ? (b.it.dur || 0) - (a.it.dur || 0) : 0) || a.it.name.localeCompare(b.it.name, "zh"));
      const keys = new Set(visible.map((r) => r.key));
      for (const key of selected) if (!keys.has(key)) selected.delete(key);
      media.classList.toggle("is-list", view === "list");
      media.innerHTML = KINDS.filter(([k]) => visible.some((r) => r.k === k)).map(([k, label]) => `<section class="rp-group">
        <h4>${label}</h4><div class="rp-grid">${visible.filter((r) => r.k === k).map((r) => {
          const { it, key } = r, used = usage(r);
          const mark = used.length > 2 ? `${used.length} 段引用` : used.length ? `第 ${used.map((g) => DT.model.no(series, g)).join("、")} 段引用` : "";
          return `<button class="rp-tile" aria-pressed="${selected.has(key)}" data-rm-key="${esc(key)}">
          <span class="rp-thumb">${thumb(k, it)}</span><span class="rm-tile-name"><b title="${esc(it.name)}">${esc(it.name)}</b><small class="t2 lib-purpose">${esc(it.purpose || "未设置")}</small>${mark ? `<small class="rm-used">${mark}</small>` : ""}</span></button>`;
        }).join("")}</div></section>`).join("")
        || '<div class="empty"><p>没有匹配的素材</p></div>';
      root.querySelector("[data-rm-act=upload]").disabled = busy || !DT.live;
      root.querySelectorAll("[data-rm-kind]").forEach((el) => el.setAttribute("aria-pressed", el.dataset.rmKind === filter));
      // Count per kind on its button; zero is faded but stays clickable.
      root.querySelectorAll("[data-rm-kind]").forEach((el) => {
        const k = el.dataset.rmKind; if (k === "all") return;
        const n = all.filter((r) => r.k === k).length;
        el.querySelector(".rm-kind-n").textContent = ` ${n}`; el.classList.toggle("is-empty", !n);
      });
      root.querySelectorAll("[data-rm-view]").forEach((el) => el.setAttribute("aria-pressed", el.dataset.rmView === view));
      paintInfo();
    }
    function select(key, multi, range) {
      if (range && anchor && visible.some((r) => r.key === anchor)) {
        const at = visible.findIndex((r) => r.key === key), from = visible.findIndex((r) => r.key === anchor);
        if (!multi) selected.clear();
        visible.slice(Math.min(at, from), Math.max(at, from) + 1).forEach((r) => selected.add(r.key));
      } else {
        if (!multi) selected.clear();
        if (multi && selected.has(key)) selected.delete(key); else selected.add(key);
        anchor = key;
      }
      media.querySelectorAll("[data-rm-key]").forEach((el) => el.setAttribute("aria-pressed", selected.has(el.dataset.rmKey)));
      paintInfo();
    }
    const {edit,remove,historyDialog}=libraryActions({series,current,root,choices,usage,draw,paintInfo,
      getBusy:()=>busy,setBusy:v=>busy=v});
    async function upload(files) {
      if (!DT.live || busy || !files.length) return;
      busy = true; draw();
      let uploaded = 0;
      try { for (const [k] of KINDS) { const batch = files.filter((f) => f.type.startsWith(`${k}/`)); if (batch.length) uploaded += (await DT.sync.addFiles(k, batch)).length; }
        if (uploaded) DT.toast(`已上传 ${uploaded} 项`);
      } finally { busy = false; if (root.isConnected) draw(); }
    }
    root.addEventListener("click", (e) => {
      const row = e.target.closest("[data-rm-key]"), kind = e.target.closest("[data-rm-kind]"), mode = e.target.closest("[data-rm-view]");
      if (row) return select(row.dataset.rmKey, e.ctrlKey || e.metaKey, e.shiftKey);
      if (kind) { filter = kind.dataset.rmKind; purpose.value = ""; draw(); media.scrollTop = 0; return; }
      if (mode) { view = mode.dataset.rmView; draw(); return; }
      switch (e.target.closest("[data-rm-act]")?.dataset.rmAct) {
        case "preview": { const r = choices()[0]; if (r) preview(r.k, r.it); break; }
        case "remove": remove(choices()); break;
        case "restore": historyDialog(); break;
        case "upload": { const input = document.createElement("input"); input.type = "file"; input.accept = "image/*,audio/*,video/*"; input.multiple = true;
          input.onchange = () => upload([...input.files]).catch((err) => DT.toast(err.message)); input.click(); break; }
      }
    });
    root.addEventListener("dblclick", (e) => {
      const row = visible.find((r) => r.key === e.target.closest("[data-rm-key]")?.dataset.rmKey);
      if (row) preview(row.k, row.it);
    });
    root.addEventListener("contextmenu", (e) => {
      const row = visible.find((r) => r.key === e.target.closest("[data-rm-key]")?.dataset.rmKey);
      if (!row) return;
      e.preventDefault();
      if (!selected.has(row.key)) select(row.key);
      const rows=choices();
      const allowed=row.k!=="video"&&rows.every(r=>r.k===row.k);
      DT.menu.show([{ label:"预览",icon:"pi-eye",run:()=>preview(row.k,row.it) },"-",
        {label:"从本剧素材库移除",danger:true,disabled:!allowed,reason:"请选择同类图片或音频，视频由投放池或裁切池管理",run:()=>remove(rows)}], e.clientX, e.clientY);
    });
    root.addEventListener("submit", (e) => {
      if (!e.target.matches(".rm-form")) return;
      e.preventDefault();
      const patch = Object.fromEntries(new FormData(e.target));
      if (patch.name !== undefined) { patch.name = patch.name.trim(); if (!patch.name) return; }
      edit(choices(), patch);
    });
    root.addEventListener("dragover", e => {
      if (DT.u.externalFiles(e)) DT.u.fileHint(e, root, "松开上传到本剧素材库",
        null, !DT.live ? "演示模式不支持素材库上传" : busy ? "正在处理素材，请稍后" : "");
    });
    root.addEventListener("drop", (e) => {
      if (!DT.u.externalFiles(e) || !e.dataTransfer.files.length) return;
      e.preventDefault();
      upload([...e.dataTransfer.files]).catch((err) => DT.toast(err.message));
    });
    const redraw = () => { draw(); media.scrollTop = 0; };
    search.addEventListener("input", redraw); purpose.addEventListener("change", redraw); unused.addEventListener("change", redraw); sort.addEventListener("change", draw);
    unused.checked = startState.unused;
    search.value = startState.query; sort.value = libState.sort;
    purpose.innerHTML = `<option value="${esc(startState.purpose)}">${esc(startState.purpose)}</option>`; purpose.value = startState.purpose;
    draw();
    if(locateId) requestAnimationFrame(()=>{
      const tile=[...media.querySelectorAll("[data-rm-key]")].find(el=>el.dataset.rmKey===keyOf(kind,locateId));
      tile?.scrollIntoView({block:"center"});tile?.focus({preventScroll:true});
    });
    DT.u.keepScroll(media, startState.scroll, (y) => { startState.scroll = y; });
    // Persist on every change so a rebuild (or view switch) restores exactly this.
    const keep = () => Object.assign(libState, { filter, view, query: search.value, purpose: purpose.value, sort: sort.value, selected: [...selected], unused: unused.checked });
    root.addEventListener("click", keep); root.addEventListener("input", keep); root.addEventListener("change", keep);
  }

  DT.reference = { libraryActions, open, preview, manage, summary };
})();

// Record recent assets within one series, project and media type.
(() => {
  const DT=window.DT, {h,esc}=DT.u;
  const key=(...parts)=>JSON.stringify(parts);
  const recentKey=(s,k)=>"dt.recentAssets."+key(s.id,s.refProject||s.project,k);
  function recent(s,k) {
    try { const ids=JSON.parse(localStorage.getItem(recentKey(s,k))||"[]"); return Array.isArray(ids)?ids:[]; }
    catch {return []}
  }
  function record(s,k,id) {
    if (!s||!id) return;
    try { localStorage.setItem(recentKey(s,k),JSON.stringify([id,...recent(s,k).filter(x=>x!==id)].slice(0,60))); } catch {}
  }
  DT.assetFind={recent,record};
})();
