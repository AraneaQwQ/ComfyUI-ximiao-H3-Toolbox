import { RefHubPanel } from "./panel.js";
import { activeCount, assignLabels, customVideoSide, formatSeconds, fromPresetEntries, KIND_NAMES,
    libraryKey, LIMITS, matchLibrary, mediaKind, newId, parseDocument, PURPOSES,
    removeCard, serializeDocument, trimWindow, VIDEO_SIZES } from "./refs_state.js";
import { legacyFallbackViewUrl } from "./ref_storage_sync.js";
import { appendEntries, libraryColumns, fitTiles, kinds, mediaKey, peakBars, replaceSlot, rows } from "./v2_state.js";

function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    node.className = cls;
    node.append(...children);
    return node;
}
const line = (...children) => el("div", "v-line", ...children);
const mediaIcons = {all:"th-large", image:"image", video:"video", audio:"volume-up"};
function icon(name) {
    const node = el("i","pi pi-"+name);
    node.setAttribute("aria-hidden","true");
    return node;
}
const actions = {
    "素材库":"folder-open","分类管理":"sliders-h","项目管理":"folder","保存改动":"save",
    "替换图片":"sync","替换音频":"sync","替换视频":"sync","重置全长":"refresh",
    "移除引用":"trash","停用":"pause","启用":"play","展开":"expand","返回总览":"arrow-left",
    "刷新":"refresh","投放":"plus","加入素材":"plus","整组管理":"folder"
};
const iconTools = {
    "撤销":"undo","重做":"refresh","上移":"arrow-up","下移":"arrow-down",
    "关闭素材库":"times","关闭编辑器":"times","刷新":"refresh",
    "正序":"sort-amount-up","倒序":"sort-amount-down","播放视频":"play","放大图片":"window-maximize"
};
function segment(...items) {
    const group = el("div","hub-seg v-segment",...items);
    for (const item of items) {
        item.classList.remove("ahr-btn","hub-btn","is-accent");
        item.setAttribute("aria-pressed",String(item.classList.contains("active")));
    }
    return group;
}
function btn(label, action, cls = "") {
    const b = el("button", "v-btn " + cls, label);
    const tool = iconTools[label];
    if (tool) {
        b.classList.add("ahr-icon-btn","hub-icon-btn");
        b.title = label;
        b.setAttribute("aria-label",b.title);
        b.replaceChildren(icon(tool));
    } else if (!/v-(tile|option|add|play)/.test(cls)) {
        b.classList.add("ahr-btn","hub-btn");
        if (cls === "primary") b.classList.add("is-primary");
        if (cls === "active" || label === "投放" || label === "保存改动") b.classList.add("is-accent");
        if (label === "移除引用") b.classList.add("is-danger");
        if (actions[label]) b.prepend(icon(actions[label]));
    }
    b.type = "button";
    b.onclick = action;
    return b;
}
function field(value, title, change, type = "text") {
    const f = el("input", "v-field");
    f.type = type;
    f.placeholder = f.title = title;
    f.setAttribute("aria-label", title);
    f.value = value;
    f.onchange = () => change(f.value);
    return f;
}
function menu(options, value, title, change) {
    const list = el("select", "v-field");
    list.setAttribute("aria-label", title);
    for (const [key, name] of options) list.add(new Option(name, key));
    list.value = value;
    list.onchange = () => change(list.value);
    return list;
}
const titleOf = c => c.name || c.view?.title || c.filename || "未选片段";

export class Workbench extends RefHubPanel {
    bindDrop() {
        super.bindDrop();
        if (!document.querySelector("#h3-v2-css")) {
            const css = el("link", "");
            css.rel = "stylesheet";
            css.id = "h3-v2-css";
            css.href = new URL("./v2.css", import.meta.url).href;
            document.head.append(css);
        }
        this.root.classList.add("v2");
        this.resetView();
        this.root.addEventListener("dragend", () => this.drag = null);
        this.root.addEventListener("wheel", e => e.stopPropagation(), {passive:true});
    }

    resetView() {
        this.replacement = null;
        this.view = { filter:"all", tag:"all", shelf:false, expanded:false, kind:"image", pool:"uploads",
            projects:{}, selected:null, target:null, choices:new Map(), search:"", reversed:false,
            editing:false, cache:new Map(), positions:new Map(), density:{side:0,wide:0}, libraryList:false, cardInfo:{}, drafts:new Map(), scale:1, auto:true, history:[], future:[] };
        this.snapshot = serializeDocument(this.doc);
        this.advanced = false;
        this.drag = null;
    }

    layout() {
        const {scale,auto,shelf,kind,pool,filter,tag,parked,width,density,libraryList,cardInfo,list,output} = this.view;
        return {scale,auto,shelf,kind,pool,filter,tag,parked,width,density,libraryList,cardInfo,list,output};
    }

    load(value,layout) {
        this.stopAudio();
        this.waveObserver?.disconnect();
        this.resetView();
        if (layout) {
            const v = this.view;
            v.auto = layout.auto ?? (!layout.scale || layout.scale === 1);
            for (const key of ["shelf","parked","list","output"]) v[key] = !!layout[key];
            if (kinds.includes(layout.kind)) v.kind = layout.kind;
            if (kinds.includes(layout.filter)) v.filter = layout.filter;
            if (layout.tag==="__none__" || kinds.some(k=>(v.filter==="all" || v.filter===k) &&
                PURPOSES[k].some(([id])=>id && id===layout.tag))) v.tag=layout.tag;
            if (layout.pool === "segments") v.pool = layout.pool;
            v.libraryList=!!layout.libraryList;
            for (const kind of kinds) if (layout.cardInfo?.[kind]) v.cardInfo[kind]={...layout.cardInfo[kind]};
            for (const key of ["side","wide"]) {
                const scale=layout.density?.[key];
                if (Number.isFinite(scale) && scale>0) v.density[key]=Math.min(2,Math.max(.5,scale));
            }
            for (const [key,min,max] of [["scale",.5,2],["width",25,55]]) {
                if (Number.isFinite(layout[key])) v[key] = Math.max(min,Math.min(max,layout[key]));
            }
        }
        super.load(value);
        this.snapshot = serializeDocument(this.doc);
    }

    save(redraw = false) {
        if (this.disposed) return;
        const v = this.view;
        const previous = this.snapshot;
        super.save(false);
        this.snapshot = serializeDocument(this.doc);
        if (previous !== this.snapshot && !this.restoring) {
            this.body?.querySelector(".v-undo")?.remove();
            // Disk revisions cannot be undone by restoring just the in-memory document.
            if (this.projectOperation) v.history.length = 0;
            else if (v.history.at(-1) !== previous) {
                v.history.push(previous);
                if (v.history.length > 30) v.history.shift();
            }
            v.future.length = 0;
            if (this.undoButton?.isConnected) {
                this.undoButton.disabled = !v.history.length;
                this.redoButton.disabled = true;
            }
        }
        if (redraw) this.render();
    }

    undo(back) {
        if (this.view.drafts.size) return this.toast("请先应用或放弃音频裁切",true);
        const {history, future} = this.view;
        const prev = (back ? history : future).pop();
        if (!prev) return;
        (back ? future : history).push(this.snapshot);
        this.doc = parseDocument(prev);
        this.view.drafts.clear();
        this.view.target = null;
        this.restoring = true;
        try { this.save(true); } finally { this.restoring = false; }
    }

    // Keep the catalog alive while inspecting a card. Never resize the host.
    showSide(changes={}) {
        const v = this.view;
        const split = this.body?.querySelector(".v-split");
        if (!split?.querySelector(".v-column") || this.advanced || this.disposed) return;
        const old = split.querySelector(".v-library");
        if (old) {
            if (this.previewAudioButton && old.contains(this.previewAudioButton)) this.stopAudio();
            this.pauseViewer(old);
            for (const wave of old.querySelectorAll("canvas,.v-list")) this.sizing.unobserve(wave);
            old.remove();
        }
        Object.assign(v,changes);
        const current = v.selected && [...rows(this.doc),...rows(this.doc,"all",true)]
            .find(r=>r.kind!=="image" && r.card.id===v.selected);
        if (!current) v.editing=false;
        if (!v.shelf) v.expanded=false;
        const column = split.querySelector(".v-column");
        column.hidden = !!v.expanded;
        split.querySelector(".v-divider").hidden = !v.shelf || v.expanded;
        for (const node of column.querySelectorAll(".v-card"))
            node.classList.toggle("v-selected",!!v.shelf && v.editing && node.dataset.id===v.selected);
        this.shelfButton.classList.toggle("is-accent",v.shelf);
        if (!v.shelf) return;
        const pane = el("aside","v-library"+(v.expanded?" wide":""));
        split.append(pane);
        const tab = (label,editing)=>{
            const t = btn(label,()=>this.showSide({editing,target:null,candidate:null}),!!v.editing===editing?"active":"");
            t.disabled=editing && !current;
            if (t.disabled) t.title="点击左侧音频波形或视频封面开始编辑";
            return t;
        };
        const head=line(segment(tab("素材库",false),tab("编辑器",true)),
            btn(v.expanded?"返回总览":"展开",()=>this.showSide({expanded:!v.expanded})),
            btn("关闭素材库",()=>this.showSide({shelf:false,target:null,candidate:null})));
        head.classList.add("v-side-head");
        pane.append(head);
        if (v.editing) {
            this.editor(current,pane);
            this.syncProjectDirtyUi();
        } else {
            const signature=JSON.stringify([v.kind,v.pool,v.projects[v.kind==="video"?v.pool:v.kind],v.target || null]);
            if (v.catalog?.signature===signature && Date.now()<v.catalog.until) {
                pane.append(v.catalog);
                v.catalog.sync?.();
            } else {
                this.waveObserver?.disconnect();
                const catalog = v.catalog = el("div","v-catalog");
                catalog.signature=signature;
                catalog.until=Date.now()+30000;
                pane.append(catalog);
                this.shelf(catalog);
            }
        }
    }

    pauseViewer(root) {
        for (const player of root.querySelectorAll("video.v-preview")) {
            if (player.currentSrc) this.view.positions.set(player.src,player.currentTime);
            player.pause();
        }
    }

    invalidateCatalog(scope) {
        const v=this.view;
        if (!v) return;
        if (!scope || v.catalog?.scope===scope) v.catalog=null;
        for (const key of v.cache.keys()) if (!scope || key.startsWith(scope+":")) v.cache.delete(key);
        for (const key of this.libraries.keys()) if (!scope || key.startsWith(scope+":")) this.libraries.delete(key);
    }

    openShelfLibrary(kind,project,scope) {
        const before=this.doc.ui[kind+"_project"];
        this.doc.ui[kind+"_project"]=project;
        try { this.openRefLibrary(kind); }
        finally { this.doc.ui[kind+"_project"]=before; }
        const browser=[...document.querySelectorAll(".ahl-overlay")].at(-1);
        if (!browser) return this.toast("整组管理未能打开",true);
        new MutationObserver((_,observer)=>{
            if (browser.isConnected) return;
            observer.disconnect();
            this.invalidateCatalog(scope);
            if (!this.disposed) this.showSide();
        }).observe(document.body,{childList:true});
    }

    async writeRefProject(kind,...args) {
        const saved=await super.writeRefProject(kind,...args);
        this.invalidateCatalog(kind);
        return saved;
    }

    cachedShelf(key,read) {
        const cache=this.view.cache;
        const old=cache.get(key);
        if (old && old.until>Date.now()) return old.promise;
        const entry={until:Date.now()+30000,promise:Promise.resolve().then(read)};
        cache.set(key,entry);
        entry.promise.catch(()=>{if (cache.get(key)===entry) cache.delete(key);});
        return entry.promise;
    }

    divider() {
        const v = this.view;
        const grip = el("div","v-divider vertical");
        grip.title = "调整素材库宽度";
        grip.onpointerdown = e => {
            e.preventDefault();
            e.stopPropagation();
            grip.setPointerCapture(e.pointerId);
        };
        grip.onpointermove = e => {
            if (!grip.hasPointerCapture(e.pointerId)) return;
            e.stopPropagation();
            const rect = grip.parentElement.getBoundingClientRect();
            v.width = Math.min(55,Math.max(25,100*(rect.right-e.clientX)/rect.width));
            this.body.style.setProperty("--v-width",v.width+"%");
        };
        grip.onlostpointercapture = () => this.drawWaveforms();
        return grip;
    }

    render() {
        if (this.disposed) return;
        this.sizing?.disconnect();
        this.sizing = new ResizeObserver(entries => {
            for (const {target} of entries) if (target.isConnected) target.vResize?.();
        });
        const v = this.view;
        this.replacement = null;
        this.projectControls = new Map();
        this.pauseViewer(this.root);
        this.drag = null;
        this.closePreview();
        this.stopAudio();
        this.cancelPointerDrag();
        this.root.querySelectorAll("video").forEach(m => m.pause());
        this.root.classList.toggle("v-classic", this.advanced);
        if (this.advanced) {
            this.invalidateCatalog();
            super.render();
            this.railScroll.prepend(btn("‹ 返回 V2 总览", () => {
                this.advanced = false;
                this.tabs = null;
                this.render();
            }, "primary"));
            return;
        }
        this.root.dataset.hideNotes = this.showNotes ? "0" : "1";
        const top = this.root.querySelector(".v-main")?.scrollTop ?? v.scroll ?? 0;
        v.scroll = top;
        this.labels = assignLabels(this.doc);
        const update = patch => { v.candidate = null; Object.assign(v, patch); this.render(); };
        const bar = line(el("strong","v-grow v-brand","H3 参考素材 V2"),
            btn("撤销", () => this.undo(true)), btn("重做", () => this.undo(false)),
            btn("分类管理", () => {
                if (this.pendingImports) return this.toast("请等待导入完成", true);
                if (v.drafts.size) return this.toast("请先应用或放弃音频裁切", true);
                this.advanced = true;
                this.render();
            }),
            btn("素材库", () => this.showSide({shelf:!v.shelf || v.editing,editing:false,expanded:false,target:null,candidate:null})));
        this.shelfButton=bar.lastElementChild;
        bar.classList.add("v-top");
        this.undoButton = bar.children[1];
        this.redoButton = bar.children[2];
        this.undoButton.disabled = !v.history.length;
        this.redoButton.disabled = !v.future.length;
        this.body = el("div","v-shell",bar);
        if (v.width) this.body.style.setProperty("--v-width",v.width+"%");
        this.body.inert = !!this.projectOperation;
        this.status = el("div","ahr-toast");
        this.status.setAttribute("role","status");
        this.root.replaceChildren(this.body, this.status);
        if (this.projectChoice) {
            bar.inert = true;
            this.body.append(this.renderProjectChoice());
        }
        const split = el("div","v-split");
        split.inert = !!this.projectChoice;
        this.body.append(split);
        const column = el("div","v-column");
        {
            const main = el("div","v-main");
            const tabs = line();
            for (const k of ["all", ...kinds]) {
                const name = k === "all" ? "全部 " + rows(this.doc).length :
                    KIND_NAMES[k] + " " + activeCount(this.doc,k) + "/" + LIMITS[k];
                const tab = btn(name, () => update({filter:k,tag:"all"}), v.filter === k ? "active" : "");
                tab.prepend(icon(mediaIcons[k]));
                tab.dataset.kind = k;
                tab.setAttribute("aria-pressed",String(v.filter === k));
                tabs.append(tab);
            }
            const scale = field(v.scale,"卡片大小",()=>{},"range");
            Object.assign(scale,{min:"0.5",max:"2",step:"0.05",value:String(v.scale)});
            const size = el("output","v-percent");
            const automatic = btn("自动",()=>{ v.auto = true; resize(); });
            automatic.title = "按素材数量与可用空间自动排版";
            const density = line(automatic,scale,size);
            density.classList.add("v-density");
            tabs.replaceChildren(segment(...tabs.children));
            if (!v.list) tabs.append(density);
            scale.ondblclick = ()=>{scale.value="1"; scale.oninput();};
            const tools = this.globalTools(update);
            const gridClass = v.list ? "v-grid v-rows" : "v-grid";
            const grid = el("div",gridClass);
            const matches = ({card})=>v.tag==="all" || (card.purpose || "__none__")===v.tag;
            const shown = rows(this.doc,v.filter).filter(matches);
            for (const r of shown) grid.append(this.tile(r));
            const add = btn("添加文件", () => this.pick(), "v-add");
            add.prepend(el("span","v-plus",icon("plus")));
            grid.append(add);
            const parked = rows(this.doc,v.filter,true).filter(matches);
            const disabled = el("div",gridClass);
            if (v.parked) for (const r of parked) disabled.append(this.tile(r));
            const toggle = btn("已停用 "+parked.length, () => update({parked:!v.parked}));
            toggle.prepend(icon(v.parked ? "chevron-down" : "chevron-right"));
            toggle.classList.add("v-parked");
            toggle.classList.toggle("empty",!parked.length);
            this.dropZone(toggle, null, true);
            this.dropZone(grid, null);
            main.append(tabs,tools,grid,toggle,disabled);
            column.append(main);
            split.append(column);
            const resize = () => {
                const height = main.clientHeight-tabs.offsetHeight-tools.offsetHeight-toggle.offsetHeight-32;
                const portrait = shown.some(({card}) => card.view?.height > card.view?.width);
                const overhead = this.showNotes ? 132 : 104;
                const plan = v.list ? {columns:1,cover:104} :
                    fitTiles(grid.clientWidth,height,grid.childElementCount,v.auto ? 0 : v.scale,portrait,overhead);
                main.style.setProperty("--columns",plan.columns);
                main.style.setProperty("--cover",Math.round(plan.cover)+"px");
                automatic.classList.toggle("is-accent",v.auto);
                automatic.setAttribute("aria-pressed",String(v.auto));
                size.textContent = v.auto ? plan.columns+" 列" : Math.round(v.scale*100)+"%";
            };
            scale.oninput = () => {v.scale = Number(scale.value); v.auto = false; resize();};
            for (const node of [main,tabs,toggle,tools]) {
                node.vResize = resize;
                this.sizing.observe(node);
            }
        }
        split.append(this.divider());
        this.showSide();
        requestAnimationFrame(() => {
            if (!this.disposed && !this.advanced && split.isConnected) this.drawWaveforms();
        });
        this.syncProjectDirtyUi();
        const wall = column.firstElementChild;
        if (wall) {
            wall.vResize();
            wall.scrollTop = top;
        }
    }

    picture(kind,c) {
        if (kind === "video" && !c.view?.cover_url) return el("span","v-cover v-missing","视频 · 暂无封面");
        const img = el("img","v-cover");
        img.loading = "lazy";
        img.alt = titleOf(c);
        img.draggable = false;
        if (kind === "image") {
            img.onerror = () => {
                img.onerror = null;
                const fallback = legacyFallbackViewUrl(p => this.url(p), c);
                if (fallback) img.src = fallback;
            };
            const legacy=img.onerror;
            img.onerror=()=>{img.onerror=legacy;img.src=this.fileUrl(c);};
            img.src=this.fileUrl(c,"/amiaomiao_h3/lvm/image_thumbnail");
        } else {
            img.onerror = () => img.replaceWith(el("span","v-cover v-missing","封面不可用"));
            img.src = this.url(c.view.cover_url);
        }
        return img;
    }

    globalTools(update) {
        const v = this.view;
        const tools = el("div","v-global");
        const mode = segment(...[["网格",false],["列表",true]].map(([text,list])=>{
            const b = btn(text,()=>update({list}),!!v.list===list?"active":"");
            b.prepend(icon(list?"list":"th-large"));
            return b;
        }));
        const tags = new Map([["all","全部用途"],["__none__","未打标"]]);
        for (const kind of kinds) if (v.filter==="all" || v.filter===kind)
            for (const [id,name] of PURPOSES[kind]) if (id) tags.set(id,name);
        const filter = menu(tags,v.tag,"按用途标签筛选素材",tag=>update({tag}));
        tools.append(line(mode,filter,this.buildNotesTools(kinds)));
        if (v.filter==="all" || v.filter==="image") {
            const summary = el("summary","");
            const output = el("details","v-output",summary);
            output.open = !!v.output;
            output.ontoggle = () => {v.output=output.open;};
            if (this.settings) {
                const refresh = () => {
                    summary.textContent = "图片输出设置";
                    summary.append(el("span","v-muted",this.settings.get("target_megapixels")+" MP · "+
                        this.settings.get("resampling_method")+" · 32 对齐"));
                };
                output.append(this.buildImageSettingsBlock());
                output.addEventListener("change",refresh);
                refresh();
                tools.append(output);
            }
            tools.append(this.projectLine("image"));
        }
        return tools;
    }

    projectLine(kind) {
        const v = this.view;
        const save = btn("保存改动", () => {
            if (v.drafts.size) return this.toast("请先应用或放弃裁切",true);
            this.saveRefProject(kind);
        });
        const project = line(el("span","v-grow",KIND_NAMES[kind]+"项目 · "+this.refProject(kind)),
            btn("项目管理", () => {
                if (v.drafts.size) return this.toast("请先应用或放弃裁切",true);
                this.openRefLibrary(kind);
            }),
            save);
        const status = el("span","v-muted");
        project.classList.add("v-project");
        project.prepend(status);
        this.projectControls.set(kind,{status,save});
        project.dataset.kind = kind;
        return project;
    }

    syncProjectDirtyUi() {
        if (this.advanced) return super.syncProjectDirtyUi();
        for (const [kind,{status,save}] of this.projectControls || []) {
            const {bound,dirty} = this.projectDirtyState(kind);
            save.classList.toggle("is-warn-pulse",bound && dirty);
            status.classList.toggle("hub-dirty-pill",bound && dirty);
            status.textContent = !bound ? "未绑定" : dirty ? "未保存" : "已同步";
        }
    }

    bindImagePointerDrag(...args) {
        if (this.advanced) return super.bindImagePointerDrag(...args);
        // The mixed wall uses one drag protocol for all three media types.
    }

    requestDeleteRefCard(kind,card) {
        if (this.advanced) return super.requestDeleteRefCard(kind,card);
        const v = this.view;
        if (v.drafts.size) return this.toast("请先应用或放弃音频裁切",true);
        removeCard(this.doc,kind,card.id);
        if (v.selected===card.id) v.selected=null;
        if (v.target===card.id) v.target=v.candidate=null;
        this.save(true);
        const token=this.snapshot;
        const notice=el("div","v-undo","已移除引用 · 文件保留",btn("撤销移除",()=>{
            if (this.snapshot===token) this.undo(true);
            notice.remove();
        },"active"));
        this.body.querySelector(".v-column").append(notice);
        setTimeout(()=>notice.remove(),5000);
    }

    mediaCard(kind,c) {
        const label = this.labels.get(c.id);
        const badge = el("span","hub-img-badge",el("span","hub-drag-dots","⋮⋮"),label?.display || "停用");
        const name = this.buildCardName(c);
        name.placeholder = c.filename || c.view?.title || "名称";
        name.addEventListener("input",()=>{
            const title = this.root.querySelector(".v-current-title");
            if (title && this.view.selected===c.id) title.textContent=titleOf(c);
        });
        const title = el("div","hub-img-head",badge,name);
        const open = btn("",()=>{
            this.showSide({selected:c.id,shelf:true,editing:true,target:null,candidate:null});
        },"v-tile "+kind);
        open.title = "打开"+KIND_NAMES[kind]+"编辑器";
        open.setAttribute("aria-label",open.title);
        const media = el("div","v-card-media",open);
        let facts = c.view?.facts || "";
        if (kind==="audio") {
            const canvas = el("canvas","ahr-wave v-cover");
            canvas.dataset.id = c.id;
            open.append(canvas);
            media.append(this.audioPreviewButton(c));
            facts = c.duration ? "已裁切 · "+formatSeconds(c.duration) : "完整音频";
        } else {
            open.append(this.picture(kind,c));
            if (c.view?.video_url) media.append(btn("播放视频",()=>this.openPreview(kind,this.url(c.view.video_url),titleOf(c)),"v-play"));
            if (label?.audioLabel) facts += " · 原声 "+label.audioLabel.slice(1,-1);
        }
        const purpose = menu(PURPOSES[kind],c.purpose,"用途标签",value=>{
            c.purpose=value;
            this.save(this.view.tag!=="all");
        });
        purpose.className="ahr-select hub-img-purpose";
        const toggle = el("button","hub-tbtn "+(c.skip?"is-enable":"is-pause"),c.skip?"启用":"停");
        toggle.title = c.skip?"启用":"停用";
        toggle.setAttribute("aria-label",toggle.title);
        toggle.onclick=()=>this.applyPlace(kind,c.id,!c.skip,Infinity);
        const del = el("button","hub-tbtn is-del","×");
        del.onclick=()=>this.requestDeleteRefCard(kind,c);
        const foot = el("div","hub-img-foot",purpose,el("div","hub-img-acts",toggle,del));
        return el("article","ahr-card hub-img-card"+(c.skip?" is-skipped":""),title,media,
            el("div","hub-img-body",el("div","hub-img-dim",facts),foot,this.buildCardNote(c)));
    }

    tile({kind,card:c}) {
        const v = this.view;
        const node = kind==="image" ? this.imageCard(c) : this.mediaCard(kind,c);
        node.classList.add("v-card");
        node.dataset.kind=kind;
        node.dataset.id=c.id;
        node.classList.toggle("v-selected",kind!=="image" && v.selected===c.id);
        const del = node.querySelector(".is-del");
        del.title="仅移除当前引用，保留文件";
        del.setAttribute("aria-label","移除引用");
        const replace = el("button","hub-tbtn v-replace",icon("sync"));
        replace.type="button";
        replace.onclick=()=>{
            Object.assign(v,{shelf:true,kind,target:c.id,search:"",candidate:null});
            if (kind==="video") v.pool=c.source;
            this.showSide({editing:false});
        };
        replace.title="替换"+KIND_NAMES[kind];
        replace.setAttribute("aria-label",replace.title);
        node.querySelector(".hub-img-acts").prepend(replace);
        if (kind==="image" && v.tag!=="all")
            node.querySelector(".hub-img-purpose").addEventListener("change",()=>this.render());
        for (const handle of node.querySelectorAll(".hub-img-badge,.hub-img-media,.v-tile")) {
            handle.draggable=true;
            handle.ondragstart=e=>this.startDrag(e,{kind,card:c,internal:true});
        }
        this.dropZone(node,{kind,card:c});
        return node;
    }

    editor({kind,card:c},dock) {
        const label = this.labels.get(c.id);
        const group = this.doc[kind+"s"].filter(x => !!x.skip === !!c.skip);
        const move = delta => this.applyPlace(kind,c.id,c.skip,group.indexOf(c)+delta);
        const heading = el("strong","v-grow",icon(mediaIcons[kind]),label?.display || "已停用"," · ",el("span","v-current-title",titleOf(c)));
        const header = line(heading,btn("上移",()=>move(-1)),btn("下移",()=>move(1)));
        header.classList.add("v-head");
        const edit = el("section","v-edit v-"+kind,header);
        dock.append(edit);
        if (kind==="audio") {
            edit.append(this.projectLine(kind));
            this.audioEditor(c,edit);
        } else if (kind==="video") {
            const info = el("div","v-info");
            if (c.view?.video_url) {
                const player = el("video","v-preview");
                player.controls = true;
                player.preload = "metadata";
                player.src = this.url(c.view.video_url);
                const resume=this.view.positions.get(player.src);
                if (resume) player.onloadedmetadata=()=>{player.currentTime=Math.min(resume,player.duration);};
                edit.append(el("div","v-media",player,info));
            } else {
                const preview = this.picture(kind,c);
                preview.className="v-preview";
                edit.append(el("div","v-media",preview,info));
                info.append("当前无预览",btn("重新读取预览",()=>this.restoreVideo(c)));
                if (!c.view && c.segment_id!=null) void this.restoreVideo(c);
            }
            this.videoOptions(c,info);
        }
        header.prepend(btn("返回素材库",()=>this.showSide({editing:false}),"v-back"));
    }

    async restoreVideo(c) {
        const doc = this.doc;
        const previousKey = mediaKey("video",c);
        const current = () => !this.disposed && doc === this.doc && doc.videos.includes(c)
            && previousKey === mediaKey("video",c) && !this.projectOperation && !this.advanced;
        try {
            const items = await this.currentLibrary(c);
            if (!items) return;
            const {record} = matchLibrary(c,items);
            if (!current()) return;
            if (!record) return this.toast("在原项目中找不到视频，请核对来源",true);
            c.view = this.viewFor(c,record);
            c.key = libraryKey(c.source,record);
            c.segment_id = record.segment_id;
            this.save(true);
        } catch (err) {
            if (current()) this.toast(err.message,true);
        }
    }

    videoOptions(c,info) {
        const display = this.labels.get(c.id);
        const custom = !VIDEO_SIZES.some(([n]) => n === c.max_side);
        const side = menu(VIDEO_SIZES,custom ? "custom" : c.max_side,"最长边", value => {
            c.max_side = value === "custom" ? 1024 : Number(value);
            this.save(true);
        });
        const silent=!c.use_audio && c.view?.has_audio===false;
        const original=btn(silent?"无原声":c.use_audio?"携带原声":"不带原声",()=>{
            c.use_audio=!c.use_audio;
            this.save(true);
            this.toast("原声设置已更新，请核对 Audio 编号。提示词保持原文");
        });
        original.prepend(icon(c.use_audio?"volume-up":"volume-off"));
        original.classList.add("v-audio-toggle");
        original.classList.toggle("active",!!c.use_audio);
        original.setAttribute("aria-pressed",String(!!c.use_audio));
        original.disabled=silent;
        const uploaded = c.source === "uploads";
        const property = (name,value) => el("div","v-prop",el("span","v-muted",name),el("div","v-value",value));
        const facts=el("section","v-panel",el("strong","v-section","素材信息"),property("来源",uploaded ? "投放视频池" : "裁切片段池"),
            property("项目",c.project), property("视频",c.view?.facts || "读取中"));
        const output=el("section","v-panel",el("strong","v-section","输出设置"),uploaded ? property("最长边",side) : property("片段",c.segment_id+" · 使用已裁片段尺寸"));
        info.append(facts,output);
        if (uploaded && custom) output.append(field(c.max_side,"最长边（像素）",value => {
            c.max_side = customVideoSide(value);
            this.save(true);
        },"number"));
        output.append(property("原声",line(original,el("span","v-muted",display?.audioLabel || ""))));
    }

    // The legacy renderer writes the first matching data-info in the entire hub.
    // In V2 a tile, library audition and trim draft may share the same source.
    async drawWaveform(canvas,card) {
        if (this.advanced) return super.drawWaveform(canvas,card);
        const editor = canvas.closest(".hub-wave-wrap");
        if (!canvas.vResize) {
            canvas.vResize = () => this.drawWaveform(canvas,card);
            this.sizing.observe(canvas);
        }
        let data;
        try { data = await this.peaks(card); } catch { return; }
        if (this.disposed || !canvas.isConnected || !canvas.clientWidth) return;
        const {duration,values} = data;
        this.audioDurations.set(this.audioCardKey(card),duration);
        const range = trimWindow(duration,card.start,card.duration);
        const w = canvas.clientWidth, h = canvas.clientHeight;
        const ratio = Math.min(window.devicePixelRatio || 1,2);
        canvas.width = Math.round(w*ratio);
        canvas.height = Math.round(h*ratio);
        const ctx = canvas.getContext("2d");
        ctx.scale(ratio,ratio);
        const bars = peakBars(values,w);
        const step = w/bars.length;
        ctx.fillStyle = getComputedStyle(canvas).getPropertyValue("--ahr-audio").trim() || "#f0b45a";
        for (let i=0;i<bars.length;i++) {
            const time = (i+.5)*duration/bars.length;
            ctx.globalAlpha = time >= range.start && time <= range.end ? 1 : .24;
            const height = Math.max(1,Math.min(1,bars[i])*h*.76);
            ctx.fillRect(i*step+step*.18,(h-height)/2,step*.64,height);
        }
        if (editor) {
            this.syncWaveSelection(editor,duration,card);
            editor.querySelector(".ahr-audio-info").textContent =
                formatSeconds(range.start)+"–"+formatSeconds(range.end)+" / "+formatSeconds(duration);
            const ruler = editor.previousElementSibling;
            const count = Math.min(10,Math.max(2,Math.floor(w/78)));
            if (ruler?.classList.contains("v-ruler") && ruler.childElementCount !== count+1)
                ruler.replaceChildren(...Array.from({length:count+1},(_,i) =>
                    el("span","",formatSeconds(i*duration/count))));
        }
    }

    startAudioPlayhead(card) {
        if (this.advanced) return super.startAudioPlayhead(card);
        const audio = this.audio;
        const host = this.previewAudioButton.closest(".v-card-media,.v-cell,.v-edit");
        const parent = host?.querySelector(".hub-wave-wrap") || host;
        if (!parent || !audio) return;
        const cursor = this.playCursor = el("span","v-cursor");
        parent.append(cursor);
        const tick = () => {
            if (audio !== this.audio || audio.paused || !cursor.isConnected) return;
            cursor.style.left = (100*audio.currentTime/audio.duration)+"%";
            this.audioPlayRaf = requestAnimationFrame(tick);
        };
        tick();
    }

    stopAudio() {
        this.playCursor?.remove();
        super.stopAudio();
    }

    audioEditor(c,edit) {
        const v = this.view;
        const draft = v.drafts.get(c.id) || {...c};
        const {waveWrap,wave} = this.buildAudioWaveBox(draft);
        const overview=el("canvas","v-mini v-overview");
        const track=el("div","v-track",el("div","v-ruler"),waveWrap);
        const scroll=el("div","v-wave-scroll",track);
        const zoom=el("input");
        Object.assign(zoom,{type:"range",min:1,max:4,step:.25,value:1});
        zoom.setAttribute("aria-label","波形缩放");
        zoom.oninput=()=>{track.style.width=Number(zoom.value)*100+"%";};
        overview.onclick=e=>{
            const box=overview.getBoundingClientRect();
            scroll.scrollLeft=(e.clientX-box.left)/box.width*scroll.scrollWidth-scroll.clientWidth/2;
        };
        wave.removeAttribute("data-id");
        const start = field(0,"起点",change,"number");
        const end = field(0,"终点",change,"number");
        const length = el("span","v-muted");
        let total = this.audioDurations.get(this.audioCardKey(c));
        const sync = () => {
            if (!total) return;
            const range = trimWindow(total,draft.start,draft.duration);
            start.value = range.start.toFixed(2);
            end.value = range.end.toFixed(2);
            length.textContent = "时长 "+formatSeconds(range.end-range.start);
        };
        const mark = () => { v.drafts.set(c.id,draft); sync(); this.drawWaveform(overview,draft); };
        const panel = this;
        function change() {
            if (!total) return;
            const a = Math.max(0,Number(start.value)), b = Math.min(total,Number(end.value));
            if (a >= b) { sync(); return; }
            draft.start = a;
            draft.duration = b-a;
            mark();
            panel.drawWaveform(wave,draft);
        }
        for (const input of [start,end]) Object.assign(input,{step:.01,min:0});
        this.bindWaveScrubTrim(waveWrap,wave,draft,mark);
        const play = this.audioPreviewButton(draft);
        play.classList.remove("ahr-icon-btn");
        play.append("试听选区");
        const trimActions = line(
            btn("重置全长", () => {
                draft.start = draft.duration = 0;
                mark();
                this.drawWaveform(wave,draft);
            }),
            btn("放弃", () => {v.drafts.delete(c.id); this.render();}),
            btn("应用裁切", () => {
                if (!total) return this.toast("音频尚未加载",true);
                c.start = draft.start;
                c.duration = draft.duration;
                v.drafts.delete(c.id);
                this.save(true);
            },"primary"));
        trimActions.classList.add("v-trim-actions");
        edit.append(line(play,"波形缩放",zoom),scroll,overview,line(line("起点",start),line("终点",end),length),trimActions);
        this.drawWaveform(wave,draft).then(() => {
            total = this.audioDurations.get(this.audioCardKey(c));
            if (overview.isConnected) this.drawWaveform(overview,draft);
            if (!total) length.textContent = "无法读取音频";
            sync();
        });
    }

    videoEntry(source,project,item) {
        const card = {id:newId("video"),source,project,segment_id:item.segment_id,
            key:libraryKey(source,item), use_audio:false, max_side:0};
        card.view = this.viewFor(card,item);
        card.name = card.view.title;
        return card;
    }

    async shelf(aside) {
        const v = this.view, k = v.kind, scope = k === "video" ? v.pool : k;
        aside.scope=scope;
        const alive=()=>!this.disposed && this.view===v && v.catalog===aside;
        const redraw=changes=>this.showSide({...changes,candidate:null});
        const target = this.doc[k+"s"].find(x => x.id === v.target);
        const tabs = line();
        for (const kind of kinds) {
            const tab = btn(KIND_NAMES[kind],() => {if(k!==kind) redraw({kind,search:""});}, k === kind ? "active" : "");
            tab.prepend(icon(mediaIcons[kind]));
            tab.dataset.kind = kind;
            tab.setAttribute("aria-pressed",String(k === kind));
            tab.disabled = !!target && kind !== k;
            tabs.append(tab);
        }
        aside.append(segment(...tabs.children));
        if (k === "video") {
            aside.append(segment(...["uploads","segments"].map(pool => btn(pool === "uploads" ? "投放视频池" : "裁切片段池",
                () => {if(pool!==v.pool) redraw({pool,search:"",candidate:null});},v.pool === pool ? "active" : ""))));
        }
        const tools = line();
        const search = field(v.search,"搜索素材",()=>{},"search");
        const grid = el("div","v-list","正在读取…");
        const footer = line();
        footer.classList.add("v-footer");
        tools.classList.add("v-tools");
        const slider=el("input"), readout=el("span","v-muted");
        Object.assign(slider,{type:"range",min:.5,max:2,step:.05});
        slider.setAttribute("aria-label","素材库卡片大小");
        const mode=()=>v.expanded?"wide":"side";
        const resize=()=>{
            const scale=v.density[mode()];
            const cols=v.libraryList?1:libraryColumns(grid.clientWidth,scale,v.expanded);
            grid.style.setProperty("--library-columns",cols);
            grid.classList.toggle("is-rows",v.libraryList);
            slider.value=scale || 1;
            slider.disabled=!!v.libraryList;
            readout.textContent=scale?Math.round(scale*100)+"%":cols+" 列";
        };
        const info=v.cardInfo[k] ||= {name:true,label:true,facts:true,source:false,note:false,lines:2};
        const infoMenu=el("details","v-card-info");
        const choices=[["name","名称"],["label","引用编号"],["facts",k==="image"?"尺寸":"时长"],["source","来源"],["note","备注"]].map(([key,label])=>{
            const box=el("input");
            box.type="checkbox";
            box.checked=!!info[key];
            box.onchange=()=>{info[key]=box.checked;aside.sync?.();};
            return el("label","",box,label);
        });
        const lines=menu([["1","单行"],["2","两行"],["0","悬停全文"]],String(info.lines),"名称样式",value=>{info.lines=Number(value);aside.sync?.();});
        infoMenu.append(el("summary","v-btn",icon("sliders-h"),"卡片信息"),el("div","v-card-menu",...choices,lines));
        const toggle=btn("列表",()=>{v.libraryList=!v.libraryList;aside.sync?.();});
        const density=line(infoMenu,toggle,btn("自动",()=>{v.density[mode()]=0;resize();}),slider,readout);
        density.classList.add("v-library-density");
        slider.oninput=()=>{v.density[mode()]=Number(slider.value);resize();};
        const order=btn(v.reversed?"倒序":"正序",()=>{
            v.reversed=!v.reversed;
            order.setAttribute("aria-label",order.title=v.reversed?"倒序":"正序");
            order.replaceChildren(icon(iconTools[order.title]));
            aside.sync?.();
        });
        const searchRow=line(search,order);
        searchRow.classList.add("v-search");
        aside.append(tools,searchRow,density,grid,footer);
        const actions = () => {
            if (target) footer.replaceChildren(btn("取消替换",()=>redraw({target:null})),
                btn("替换 "+(this.labels.get(target.id)?.display || "停用项"),() => {
                    if (v.candidate) this.accept([v.candidate],target);
                },"primary"));
            else footer.replaceChildren(btn("待加入 "+v.choices.size+" 项", () => {
                if (v.choices.size && window.confirm("清空待加入的勾选？")) {
                    v.choices.clear(); aside.sync?.();
                }
            }),btn("加入素材",()=>this.accept([...v.choices.values()]),"primary"));
            footer.lastChild.disabled = target ? !v.candidate : !v.choices.size;
        };
        actions();
        try {
            const data = await this.cachedShelf(scope+":projects",()=>this.fetchJson("/amiaomiao_h3/lvm/projects?scope="+scope));
            if (!alive()) return;
            const names = (data.projects || []).map(x => x.name).filter(Boolean);
            const project = v.projects[scope] || (names.includes(this.refProject(k)) ? this.refProject(k) : names[0]) || "H3_LVM";
            v.projects[scope] = project;
            aside.signature=JSON.stringify([k,v.pool,project,v.target||null]);
            const selection = menu([...new Set([project,...names])].map(x=>[x,x]),project,"浏览项目", name => {
                v.projects[scope] = name;
                redraw({search:"",candidate:null});
            });
            tools.append(selection,btn("刷新", () => {this.invalidateCatalog(scope);this.showSide();}));
            if (scope === "uploads") tools.append(btn("投放",()=>this.pick("video")));
            if (k !== "video") tools.append(btn("整组管理", () => {
                if (v.drafts.size) return this.toast("请先应用或放弃裁切",true);
                this.openShelfLibrary(k,project,scope);
            }));
            let items;
            if (k === "video") {
                const records=await this.cachedShelf(scope+":items:"+project,()=>{
                    this.libraries.delete(scope+":"+project);
                    return this.library({source:scope,project});
                });
                items=records.map(x=>this.videoEntry(scope,project,x));
            } else {
                const preset = await this.cachedShelf(scope+":items:"+project,()=>this.readRefProject(k,project));
                const tmp = parseDocument("");
                fromPresetEntries(tmp,k,preset.references);
                items = tmp[k+"s"];
            }
            if (!alive()) return;

            const key = ()=>JSON.stringify([scope,project,v.expanded]);
            v.scrolls ||= new Map();
            this.waveObserver = new IntersectionObserver(entries => {
                for (const entry of entries) {
                    if (!entry.isIntersecting || !entry.target.isConnected) continue;
                    this.waveObserver.unobserve(entry.target);
                    entry.target.paint?.();
                }
            },{root:grid});
            const cells=[];
            const updateChoice=({pick,check,checked})=>{
                const active=checked();
                check.hidden=!active;
                pick.classList.toggle("selected",active);
                pick.setAttribute("aria-pressed",String(active));
            };
            grid.replaceChildren();
            for (const c of items) {
                const id = mediaKey(k,c);
                const entry = {kind:k,card:c,key:id};
                const checked = () => target ? v.candidate?.key === id : v.choices.has(id);
                const pick = btn("", () => {
                    const previous=v.candidate?.key;
                    if (target) v.candidate = checked() ? null : entry;
                    else if (checked()) v.choices.delete(id);
                    else v.choices.set(id,entry);
                    for (const row of cells) if (row.id===id || (target && row.id===previous)) updateChoice(row);
                    actions();
                }, "v-option");
                pick.draggable = true;
                pick.ondragstart = e => this.startDrag(e,entry);
                if (k !== "audio") pick.append(this.picture(k,c));
                else {
                    const wave = el("canvas","v-mini");
                    wave.paint = () => this.drawWaveform(wave,{...c,id:"lib-"+c.id});
                    pick.append(wave);
                    this.waveObserver.observe(wave);
                }
                pick.title = titleOf(c);
                pick.dataset.kind = k;
                const check=el("span","v-check",icon("check"));
                pick.append(check);
                const tag=el("b","v-tag");
                const name=el("span","v-name",titleOf(c));
                const meta=el("span","v-meta");
                const factText=k==="image"&&c.width?c.width+"×"+c.height:(c.view?.facts||"");
                const sourceText=c.source==="segments"?"裁切片段池":c.source==="uploads"?"投放视频池":project;
                const note=el("span","v-note",c.note||"");
                const caption=el("div","v-caption",line(tag,name),meta,note);
                pick.append(caption);
                const cell = el("div","v-cell",pick);
                if (c.view?.facts) cell.append(el("span","v-time",c.view.facts.split(" · ")[0]));
                if (k === "audio") cell.append(this.audioPreviewButton({...c,id:"lib-"+c.id}));
                else if (k === "image" || c.view.video_url) cell.append(btn(k === "video" ? "播放视频" : "放大图片",() =>
                    this.openPreview(k,k === "video" ? this.url(c.view.video_url) : this.fileUrl(c),titleOf(c)),"v-play"));
                grid.append(cell);
                cells.push({cell,pick,tag,check,checked,id,name,meta,note,factText,sourceText});
            }
            const empty=el("span","v-muted","暂无匹配素材");
            grid.append(empty);
            grid.vResize=resize;
            aside.sync=()=>{
                const used=new Map(this.doc[k+"s"].map(c=>[mediaKey(k,c),this.labels.get(c.id)?.display]));
                let visible=0;
                cells.forEach(({cell,pick,tag,check,checked,id,name,meta,note,factText,sourceText},i)=>{
                    name.hidden=!info.name;
                    meta.textContent=[info.facts?factText:"",info.source?sourceText:""].filter(Boolean).join(" · ");
                    meta.hidden=!meta.textContent;
                    note.hidden=!info.note || !note.textContent;
                    name.dataset.lines=info.lines;
                    cell.hidden=!pick.title.toLowerCase().includes(v.search.toLowerCase());
                    if (!cell.hidden) visible++;
                    cell.style.order=v.reversed?-i:i;
                    tag.textContent=used.get(id)||"";
                    tag.hidden=!info.label || !tag.textContent;
                    updateChoice({pick,check,checked});
                });
                empty.hidden=!!visible;
                toggle.textContent=v.libraryList?"网格":"列表";
                actions();
                resize();
                this.sizing.observe(grid);
                for (const w of grid.querySelectorAll("canvas")) if(w.vResize) this.sizing.observe(w);
                grid.scrollTop=v.scrolls.get(key())||0;
            };
            grid.onscroll=()=>{if(alive() && grid.isConnected) v.scrolls.set(key(),grid.scrollTop);};
            search.oninput=()=>{v.search=search.value;v.scrolls.delete(key());aside.sync();};
            aside.sync();
        } catch (error) {
            aside.until=0;
            if (alive()) grid.replaceChildren(error.message,btn("重试",()=>redraw({})));
        }
    }

    dispose() {
        this.sizing?.disconnect();
        this.waveObserver?.disconnect();
        super.dispose();
    }

    async verifySource(kind,card) {
        if (kind === "image") {
            const image = new Image();
            image.src = this.fileUrl(card);
            try { await image.decode(); }
            catch (err) {
                const alt = legacyFallbackViewUrl(p=>this.url(p),card);
                if (!alt) throw err;
                image.src = alt;
                await image.decode();
            }
        } else if (kind === "audio") {
            const {duration} = await this.peaks(card);
            const range = trimWindow(duration,card.start,card.duration);
            if (!(range.end > range.start)) throw Error("音频选区无效");
        } else {
            const {source,project} = card;
            this.libraries.delete(source+":"+project);
            const {record} = matchLibrary(card,await this.library(card));
            if (!record) throw Error("片段已失效");
            return this.videoEntry(source,project,record);
        }
        return card;
    }

    async accept(entries,target=null,parked=false,insert=null) {
        if (!entries.length || this.projectOperation || this.disposed) return;
        if (!target && kinds.some(k => this.doc[k+"s"].length + entries.filter(e=>e.kind===k).length > 64))
            return this.toast("含停用素材在内，每类最多 64 项。请减少选择后重试",true);
        const v = this.view;
        let disabled = 0;
        if (target) {
            const {kind,card} = entries[0];
            if (entries.length !== 1 || !this.doc[kind+"s"].includes(target))
                return this.toast("仅支持单个同类素材替换",true);
            if (v.drafts.has(target.id)) return this.toast("请先处理当前裁切",true);
            const ticket = this.replacement = {};
            let checked;
            try { checked = await this.verifySource(kind,card); }
            catch (err) {
                if (ticket === this.replacement && !this.disposed) this.toast("替换失败，原素材已保留："+err.message,true);
                return;
            }
            if (this.disposed || this.projectOperation || ticket !== this.replacement ||
                !this.doc[kind+"s"].includes(target) || v.drafts.has(target.id)) return;
            if (!replaceSlot(this.doc,kind,target.id,checked))
                return this.toast("素材无效或无法确认原声，请检查后重试",true);
            if (kind!=="image") v.selected = target.id;
        } else {
            disabled = appendEntries(this.doc,entries,parked);
            if (insert && !disabled && entries.length === 1) {
                const {kind,index} = insert;
                const card = this.doc[kind+"s"].at(-1);
                this.applyOrder(kind,card,index);
            }
            for (const entry of entries) v.choices.delete(entry.key);
        }
        v.target = v.candidate = null;
        this.save(true);
        this.toast(target ? "已原位替换，保留用途" : "已添加 "+entries.length+" 项"+(disabled ? "，停用 "+disabled+" 项" : ""));
    }

    startDrag(event,entry) {
        this.drag = entry;
        event.dataTransfer.setData("application/x-h3-workbench",entry.kind);
        event.stopPropagation();
    }

    applyOrder(kind,card,index) {
        const list = this.doc[kind+"s"];
        const active = list.filter(x=>!x.skip && x!==card);
        active.splice(index,0,card);
        this.doc[kind+"s"] = active.concat(list.filter(x=>x.skip));
    }

    dropZone(node,target,parked=false) {
        const edge = event => {
            if (!target || target.card.skip) return "";
            const r = node.getBoundingClientRect();
            const ratio = (event.clientX-r.left)/r.width;
            return ratio < .18 ? "before" : ratio > .82 ? "after" : "";
        };
        const clear = () => { delete node.dataset.drop; delete node.dataset.edge; };
        node.ondragover = e => {
            if (!this.drag && !e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            e.stopPropagation();
            node.dataset.edge = edge(e);
            node.dataset.drop = target && this.drag && target.kind !== this.drag.kind ? "类型不符" :
                edge(e) ? "插入" : target ? (this.drag?.internal ? "移动至此" : "同类替换") : parked ? "停用" : "追加";
        };
        node.ondragleave = clear;
        node.ondrop = e => {
            clear();
            const drag = this.drag;
            this.drag = null;
            if (!drag && !e.dataTransfer.files.length) return;
            e.stopPropagation();
            e.preventDefault();
            const side = edge(e);
            if (side && (!drag || target.kind === drag.kind)) {
                const {kind,card} = target;
                if (card === drag?.card) return;
                const active = this.doc[kind+"s"].filter(x=>!x.skip && x!==drag?.card);
                const index = active.indexOf(card) + Number(side === "after");
                if (drag?.internal) return this.applyPlace(kind,drag.card.id,false,index);
                if (drag) return this.accept([drag],null,false,{kind,index});
                return this.importFiles([...e.dataTransfer.files],null,target,false,{kind,index});
            }
            if (!drag) return this.importFiles([...e.dataTransfer.files],null,target,parked);
            if (target && drag.kind !== target.kind) return this.toast("只能拖到同类卡片",true);
            if (!drag.internal) return this.accept([drag],target?.card,parked);
            const skip = target ? target.card.skip : parked;
            const list = this.doc[drag.kind+"s"].filter(c => !!c.skip === !!skip);
            this.applyPlace(drag.kind,drag.card.id,skip,target ? list.indexOf(target.card) : Infinity);
        };
    }

    pick(kind) {
        const picker = el("input","");
        picker.type = "file";
        picker.multiple = true;
        picker.accept = kind === "video" ? "video/*" : "image/*,video/*,audio/*";
        const doc = this.doc;
        picker.onchange = () => {
            if (this.doc === doc) this.importFiles([...picker.files],kind);
        };
        picker.click();
    }

    async importFiles(files,forcedKind,target,parked,insert) {
        if (this.advanced) return super.importFiles(files,forcedKind);
        if (this.disposed || this.projectOperation || this.pendingImports) return this.toast("请等待当前操作完成",true);
        if (target && (files.length !== 1 || mediaKind(files[0].name) !== target.kind))
            return this.toast("替换时请拖入一个同类文件",true);
        const doc = this.doc, v = this.view;
        const project = v.projects.uploads || "H3_LVM";
        const signature = JSON.stringify([this.refProject("audio"),this.refProject("image")]);
        const valid = () => !this.disposed && doc === this.doc && !this.advanced &&
            signature === JSON.stringify([this.refProject("audio"),this.refProject("image")]) &&
            project === (v.projects.uploads || "H3_LVM") && (!target || doc[target.kind+"s"].includes(target.card));
        const entries = [], errors = [];
        this.pendingImports++;
        try {
            for (const file of files) {
                if (!valid()) break;
                const kind = mediaKind(file.name);
                try {
                    if (!kind || (forcedKind && kind !== forcedKind)) throw new Error("不支持的类型");
                    let card;
                    if (kind === "video") {
                        const form = new FormData();
                        form.append("file",file);
                        form.append("project",project);
                        const record = await this.fetchJson("/amiaomiao_h3/lvm/uploads/import",{method:"POST",body:form});
                        this.invalidateCatalog("uploads");
                        const items = await this.library({source:"uploads",project});
                        card = this.videoEntry("uploads",project,items.find(x=>x.segment_id===record.segment_id) || record);
                    } else card = await this.uploadFile(file,kind);
                    entries.push({kind,card});
                } catch (error) { errors.push(file.name+"："+error.message); }
            }
            if (!valid()) return this.toast("目标已变化，未写入引用",true);
            await this.accept(entries,insert ? null : target?.card,parked,insert);
            if (errors.length) this.toast("成功 "+entries.length+" 项，"+errors.join("；"),true);
        } finally { this.pendingImports--; }
    }
}
