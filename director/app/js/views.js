// Full-screen views (board, library, preview) and secondary panels (queue, settings, import).
(() => {
  const DT = window.DT, { $, $$, esc, h, ago, mmss, clamp } = DT.u, M = DT.model;
  const S = () => M.series();
  let viewName = null, boardView = { x: 40, y: 80, k: 0.85 };

  function open(name) {
    const fv = $("#fullview");
    viewName = name;
    fv.hidden = false;
    $("#desk").classList.add("is-full");
    if (name === "board") overview(fv);
    if (name === "library") library(fv);
  }
  function close() {
    const fv = $("#fullview"); if (!fv) return;
    fv.querySelectorAll(".player").forEach((p) => p._player?.destroy());
    fv.hidden = true; fv.innerHTML = ""; viewName = null;
    $("#desk").classList.remove("is-full");
  }

  function validTake(c){
    return c && !c.virtual && !c.pending && !c.missing && c.stage!=="failed" && !!c.video;
  }
  function routePaths(s,shots){
    const byId=new Map(s.cards.map(c=>[c.id,c])),seq=new Map(shots.map((g,i)=>[g.id,i]));
    const parents=new Set(s.cards.filter(validTake).map(c=>c.parent));
    const old=new Set(shots.flatMap(g=>M.offLine(s,g).map(c=>c.id)));
    const paths=[];
    for(const leaf of s.cards){
      if(!validTake(leaf)||parents.has(leaf.id))continue;
      const path=[];
      let c=leaf,limit=shots.length;
      while(c && validTake(c) && seq.get(c.seg)<limit){
        path.unshift(c);limit=seq.get(c.seg);
        if(!c.parent)break;
        c=byId.get(c.parent);
      }
      if(!path.some(x=>old.has(x.id))||path[0].parent||path.every(x=>shots[seq.get(x.seg)].cover===x.id))continue;
      paths.push(path);
    }
    return paths.sort((a,b)=>b.length-a.length);
  }

  function routeChange(s,path,target){
    const shots=M.segments(s),copy={acts:[{scenes:[{segments:shots.map(g=>({...g}))}]}],cards:s.cards};
    const chain=M.switchLine(copy,target.id);
    if(!chain.length||chain.some((x,i)=>x.id!==path[i]?.id||!validTake(x)))return null;
    const changes=[];
    const affected=new Set();
    M.segments(copy).forEach((next,i)=>{
      const g=shots[i];
      if(next.cover!==g.cover||next.after!==g.after||next.job!==g.job){
        affected.add(g.id);
        const label=id=>{
          if(!id)return "空位";
          const v=M.card(s,id);
          if(!v)return "缺失";
          return "V"+M.takeNo(s,v);
        };
        changes.push("第 "+(i+1)+" 段　"+label(g.cover)+" → "+label(next.cover)+(g.after!==next.after?" · 接续变更":""));
      }
    });
    for(const g of shots)if(affected.has(g.after))affected.add(g.id);
    const busy=shots.some(g=>affected.has(g.id)&&["running","queued"].includes(g.job))||s.cards.some(c=>affected.has(c.seg)&&c.pending);
    return {changes,busy,key:JSON.stringify([s._rev,shots.map(g=>[g.id,g.cover,g.after,g.job]),chain.map(c=>[c.id,c.parent,c.seg])])};
  }

  let restoring=false;
  function confirmRoute(s,path,target,continuing){
    const origin=viewName, plan=routeChange(s,path,target);
    if(!plan||plan.busy||restoring)return DT.toast("路线不可用或相关段落有任务，请稍后重试");
    const shots=M.segments(s),n=shots.findIndex(g=>g.id===target.seg);
    const next=shots[n+1];
    if(continuing&&(!next||next.after!==target.seg))return DT.toast("下一段为独立段落，未改变接续");
    const body=h(`<div class="route-impact"><p>将同步所需前序版本。原片保留，不提交生成任务。</p>
      ${plan.changes.map(x=>`<p><b>${esc(x)}</b></p>`).join("")||"<p>当前已经采用此版本。</p>"}
      <p class="t2">${continuing?"确认后打开第 "+(n+2)+" 段编排。":""}</p></div>`);
    DT.dialog.open({title:continuing?"从第 "+(n+1)+" 段继续？":origin!=="board"?"采用此版本及所需上游？":target===path.at(-1)?"恢复这条历史路线？":"采用到第 "+(n+1)+" 段？",body,width:490,buttons:[
      {label:"取消",default:true},
      {label:continuing?"确认并继续":"确认采用",kind:"primary",risky:true,run:async()=>{
        const fresh=routeChange(s,path,target);
        if(restoring||S()!==s||viewName!==origin||!fresh||fresh.busy||fresh.key!==plan.key)return DT.toast("路线或任务状态已变化，请重新查看");
        restoring=true;
        try{
          if(plan.changes.length){
            if(DT.live){if(!await DT.sync.line(target.id,"overview"))return;}
            else{DT.history.push("恢复历史路线");M.switchLine(s,target.id);}
          }
          if(S()!==s||viewName!==origin)return;
          DT.desk.refresh();
          if(continuing){DT.desk.setView("edit");DT.desk.selectSeg(next.id);}
          else{if(origin==="board")overview($("#fullview"));else if(origin==="library")library($("#fullview"));DT.toast("已采用，原片已保留");}
        }finally{restoring=false;}
      }}
    ]});
  }

  function overview(fv) {
    const s=S(), shots=M.segments(s), prior=fv.querySelector(".route-line");
    const items=shots.map((g,i)=>{
      const stack=M.stack(s,g),history=M.offLine(s,g).filter(c=>!c.virtual);
      const cover=stack.find(c=>c.id===g.cover && !c.virtual && !c.missing && c.stage!=="failed");
      const status=M.status(s,g);
      const state=DT.sync.recovery(s,g)?DT.sync.recoveryLabel(DT.sync.recovery(s,g)):g.job==="running"||g.job==="queued"? DT.desk.STATUS[g.job]:
        cover?(cover.stage==="final"?"精修":"草稿"):g.cover?"正片不可用":
        stack.some(c=>!c.virtual&&!c.pending&&!c.missing&&c.stage!=="failed")?"待选正片":DT.desk.STATUS[status];
      return {g,i,stack,cover,history,state,title:M.segmentTitle(g)||"未命名段落"};
    });
    const active=prior?.dataset.series===s.id?prior.dataset.cursor:s.ui.seg;
    let index=Math.max(0,items.findIndex(x=>x.g.id===active));
    const previousPath=prior?.dataset.pathSelection;
    const wasOpen=prior?.querySelector("[data-paths]")?.getAttribute("aria-expanded")==="true";
    const oldHistory=prior?.querySelector("[data-history]")?.getAttribute("aria-expanded")==="true";
    const oldScroll=prior?.querySelector(".ov-scroll")?.scrollLeft;
    const restore=prior?.contains(document.activeElement) && document.activeElement.hasAttribute("data-route");
    const gaps=items.filter(x=>!x.cover);
    const art=c=>c?.img?`<img loading="lazy" src="${esc(DT.u.img(c))}" alt="">`:'<i class="pi pi-video"></i>';
    const num=n=>String(n+1).padStart(2,"0");
    const routeGroups=[];
    items.forEach(({g},i)=>{
      if(i && g.after===items[i-1].g.id) routeGroups.at(-1).push(i);
      else routeGroups.push([i]);
    });
    const tilesByIndex=items.map(({g,i,stack,cover,state,title})=>{
      const prev=items[i-1],linked=prev && prev.g.id===g.after;
      const join=linked?(cover && prev.cover && cover.parent===prev.cover.id?"connected":"broken"):"";
      return `<div class="route-step ${join}" data-ov-seg="${esc(g.id)}">
        <button data-route="${i}" title="${esc(title)}" aria-pressed="${i===index}">
        <span class="route-name"><b>${num(i)}</b><strong>${esc(title)}</strong></span>
        <span class="route-art ${cover?"":"vacant"}">${cover?art(cover):'<i class="pi pi-inbox"></i>暂缺正片'}</span>
        <span class="route-caption"><b>${cover?"V"+M.takeNo(s,cover)+" · ":""}${esc(state)}</b><span>${!g.after?"独立":linked?(join==="broken"?'<span class="route-pending" title="接续待补"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 14l-2 2a4 4 0 0 0 6 5l3-3M15 10l2-2a4 4 0 0 0-6-5L8 6M3 4l18 16"/></svg>待补</span>':"接续"):"接第 "+(shots.findIndex(x=>x.id===g.after)+1||"未知")+" 段"}</span></span></button></div>`;
    });
    const cols=routeGroups.map(indices=>{
      const start=indices[0], end=indices.at(-1);
      if(start===end)return tilesByIndex[start];
      const label=`接续 · ${indices.length} 段`;
      return `<div class="route-chain" role="group" aria-label="${label}，第 ${start+1} 至 ${end+1} 段">
        <div class="chain-label"><i class="pi pi-link" aria-hidden="true"></i>${label}<span>${num(start)} – ${num(end)}</span></div>
        ${indices.map(i=>tilesByIndex[i]).join("")}</div>`;
    }).join("");
    fv.innerHTML=`<div class="route-line" data-series="${esc(s.id)}">
      <div class="ov-tools"><h2>当前路线</h2><span class="t2">正片 ${items.length-gaps.length} / ${items.length} 段</span>
        ${gaps.length?`<button class="btn sm" data-gap>定位缺片 · ${gaps.length}</button>`:""}
        <span class="sep"></span><button class="btn sm" data-board-results>生成结果</button><button class="btn sm" data-export-routes><i class="pi pi-download"></i> 导出分支</button><button class="btn sm" data-ov-preview ${items.length===gaps.length?"disabled":""}>预览成片</button></div>
      <div class="route-main"><div class="route-panel">
        <div class="route-head"><strong>段落顺序</strong><span class="t2">同组依次接续</span><span class="sep"></span>
        <button class="btn sm" data-clues><i class="pi pi-sitemap"></i>线索板</button><button class="btn sm" data-paths aria-expanded="false">历史路线 <span></span> <i class="pi pi-chevron-down"></i></button><button class="btn sm" data-current>定位编排段</button>
        <button class="icon-btn" data-step="-1" aria-label="上一段"><i class="pi pi-chevron-left"></i></button>
        <button class="icon-btn" data-step="1" aria-label="下一段"><i class="pi pi-chevron-right"></i></button></div>
        <div class="ov-scroll"><div class="route-track">${cols||"还没有段落"}</div><div class="route-history path-drawer" inert><div></div></div></div><input type="range" min="0" step="1" class="route-pan" aria-label="横向浏览段落" hidden><div class="path-actions" hidden></div></div>
        <section class="route-panel route-detail" ${items.length?"":"hidden"}></section></div></div>`;
    const root=fv.querySelector(".route-line"),scroll=root.querySelector(".ov-scroll"),detail=root.querySelector(".route-detail");
    const buttons=[...root.querySelectorAll("[data-route]")];
    const reduce=matchMedia("(prefers-reduced-motion: reduce)").matches;
    let tiles;
    function show(i,focus=false,first=false){
      if(!items[i])return;
      index=i;
      const {g,stack,history,cover,title}=items[i];
      root.dataset.cursor=g.id;
      buttons.forEach((b,j)=>{b.setAttribute("aria-pressed",i===j);b.tabIndex=i===j?0:-1;});
      root.querySelectorAll("[data-step]").forEach(b=>b.disabled=!items[i+Number(b.dataset.step)]);
      const b=buttons[i];
      if(focus)b.focus({preventScroll:true});
      const dx=b.getBoundingClientRect().left-scroll.getBoundingClientRect().left;
      if(first && oldScroll!=null)scroll.scrollLeft=oldScroll;
      else if(dx<3||dx+b.offsetWidth>scroll.clientWidth-3)
        scroll.scrollBy({left:dx-(scroll.clientWidth-b.offsetWidth)/2,behavior:first||reduce?"instant":"smooth"});
      tiles=(list,old)=>list.map((c,j)=>{
        const playable=c.video&&!c.virtual&&!c.pending&&!c.missing&&c.stage!=="failed";
        const label=(old?"历史 V":"V")+M.takeNo(s,c)+" · "+(DT.sync.recoveryCard(c)?DT.sync.recoveryLabel(DT.sync.recoveryCard(c)):c.pending?"生成中":c.missing||c.virtual||c.stage==="failed"?"不可用":c.stage==="final"?"精修":"草稿");
        return `<button class="route-take" data-ov-play="${esc(c.id)}" ${playable?"":"disabled"} aria-label="${playable?"预览":"无法播放"}${label}">
          <span class="route-art">${art(c)}${playable?'<i class="pi pi-play"></i>':""}</span>
          <span class="route-caption">${label}${c===cover?"<b>正片</b>":""}</span></button>`;
      }).join("");
      detail.innerHTML=`<div class="route-head"><strong>第 ${i+1} 段 · ${esc(title)}</strong><span class="sep"></span>
        <button class="btn is-primary" data-ov-open="${esc(g.id)}">在编排中打开 <i class="pi pi-angle-right"></i></button></div>
        <p class="t2">当前路线 · ${stack.length} 版　点击预览</p><div class="route-takes">${tiles(stack,false)||'<span class="t2">暂无当前路线版本</span>'}</div>
        ${history.length?`<button class="btn sm" data-history aria-expanded="false">历史版本 · ${history.length} <i class="pi pi-chevron-down"></i></button><div class="route-history" inert><div><div class="route-takes"></div></div></div>`:""}`;
    }
    const pan=root.querySelector(".route-pan");
    function syncPan(){
      const max=scroll.scrollWidth-scroll.clientWidth;
      pan.hidden=max<=1;
      pan.max=max;
      pan.value=scroll.scrollLeft;
      scroll.classList.toggle("has-left",scroll.scrollLeft>1);
      scroll.classList.toggle("has-right",scroll.scrollLeft<max-1);
    }
    pan.oninput=()=>{scroll.scrollLeft=Number(pan.value)};
    scroll.addEventListener("scroll",syncPan,{passive:true});
    scroll.addEventListener("wheel",e=>{
      if(e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||Math.abs(e.deltaX)>=Math.abs(e.deltaY))return;
      const dx=e.deltaY*(e.deltaMode===1?32:e.deltaMode===2?scroll.clientWidth:1);
      const old=scroll.scrollLeft;
      scroll.scrollLeft+=dx;
      if(scroll.scrollLeft!==old)e.preventDefault();
    },{passive:false});
    const count=Math.max(1,Math.min(8,Math.floor((scroll.clientWidth+20)/230)));
    root.style.setProperty("--step-width",Math.min(264,Math.max(174,(scroll.clientWidth-24-28*(count-1))/count))+"px");
    show(index,restore,true);
    syncPan();
    new ResizeObserver(syncPan).observe(scroll);DT.desk.paintBatch();
    if(!items.length)root.querySelectorAll("[data-step],[data-current]").forEach(b=>b.disabled=true);
    root.addEventListener("keydown",e=>{
      if(!e.target.closest("[data-route]")||e.altKey||e.ctrlKey||e.metaKey)return;
      const target={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:items.length-1}[e.key];
      if(target!=null){e.preventDefault();e.stopPropagation();show(target,true);}
    });
    root.addEventListener("click",e=>{
      const b=e.target.closest("button");if(!b||b.disabled)return;
      const d=b.dataset;
      if(d.route!=null){
        DT.desk.pickRange(items.map(x=>x.g.id),items[+d.route].g.id,e,items[index]?.g.id);
        show(+d.route);DT.desk.paintBatch();
      }
      if(d.step)show(index+Number(d.step),true);
      if(d.current!=null)show(items.findIndex(x=>x.g.id===s.ui.seg),true);
      if(d.gap!=null)show((gaps.find(x=>x.i>index)||gaps[0]).i,true);
      if(d.boardResults!=null)DT.desk.setView("library");
      if(d.ovPreview!=null)preview();
      if(d.ovOpen){DT.desk.setView("edit");DT.desk.selectSeg(d.ovOpen);}
      if(d.ovPlay){const c=M.card(s,d.ovPlay);if(c?.video)DT.desk.cardAction("look",items[index].g,c.id);}
      if(d.history!=null){
        const panel=detail.querySelector(".route-history"),open=panel.inert;
        if(open)panel.querySelector(".route-takes").innerHTML=tiles(items[index].history,true);
        panel.inert=!open;b.setAttribute("aria-expanded",String(open));
      }
    });
    root.querySelector("[data-clues]").onclick=()=>DT.clues.open(s,preview);
    const toggle=root.querySelector("[data-paths]"),drawer=root.querySelector(".path-drawer"),bar=root.querySelector(".path-actions");
    const paths=routePaths(s,shots);
    function exportRoutes(selected){
      if(S()!==s)return;
      const groups=[{title:"当前路线",rows:items.map(x=>({g:x.g,c:x.cover}))},
        ...paths.map((path,j)=>({title:"历史路线 "+(j+1),rows:path.map(c=>({g:M.seg(s,c.seg),c}))}))];
      DT.desk.packClips(s,{groups,selected});
    }
    root.querySelector("[data-export-routes]").onclick=()=>exportRoutes(0);
    toggle.disabled=!paths.length;
    toggle.querySelector("span").textContent=paths.length;
    function selectPath(j,k){
      const path=paths[j],target=path[k],n=shots.findIndex(g=>g.id===target.seg);
      drawer.querySelectorAll("[data-path]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.path===j+"-"+k));
      root.dataset.pathSelection=JSON.stringify([path.at(-1).id,target.id]);
      const end=path.at(-1),last=shots.findIndex(g=>g.id===end.seg);
      const blocked=routeChange(s,path,end)?.busy;
      bar.innerHTML=`<strong>路线 ${j+1} · 第 ${n+1} 段</strong>
       <button class="btn sm" data-choice="look"><i class="pi pi-play"></i>预览</button>
       <button class="btn sm" data-choice="export"><i class="pi pi-download"></i> 导出此路线</button><span class="sep"></span>
       ${blocked?'<span class="t2">相关段落有任务，仅可预览</span>':`
       ${target!==end?'<button class="btn sm" data-choice="take">采用到此段</button>':""}
       ${shots[n+1]?.after===target.seg?'<button class="btn sm" data-choice="continue">从此版继续</button>':""}
       <button class="btn is-primary sm" data-choice="all">恢复路线至第 ${last+1} 段</button>`}`;
      bar.onclick=e=>{
        const action=e.target.closest("[data-choice]")?.dataset.choice;
        if(action==="export")return exportRoutes(j+1);
        if(action==="look")DT.desk.cardAction("look",shots[n],target.id);
        else if(action)confirmRoute(s,path,action==="all"?end:target,action==="continue");
      };
    }
    root.addEventListener("contextmenu",e=>{
      const el=e.target.closest("[data-path],[data-ov-play],[data-ov-seg]");
      if(!el||S()!==s)return;
      e.preventDefault();
      let menu;
      if(el.dataset.path){
        const [j,k]=el.dataset.path.split("-").map(Number),path=paths[j],target=path[k],end=path.at(-1);
        const busy=!!routeChange(s,path,end)?.busy;
        const restore=(label,c,continuing=false)=>({label,icon:"pi-history",disabled:busy,reason:"相关段落有任务",run:()=>confirmRoute(s,path,c,continuing)});
        menu=[
          {label:"预览视频",icon:"pi-play",disabled:!target.video||target.missing,reason:"暂无视频",run:()=>DT.desk.cardAction("look",M.seg(s,target.seg),target.id)},
          ...(target!==end?[restore("采用到此段",target)]:[]),
          ...(shots[shots.findIndex(g=>g.id===target.seg)+1]?.after===target.seg?[restore("从此版继续",target,true)]:[]),
          restore("恢复整条路线",end),
          {label:"导出此路线",icon:"pi-download",run:()=>exportRoutes(j+1)}
        ];
      }else if(el.dataset.ovPlay){
        const c=M.card(s,el.dataset.ovPlay);if(!c)return;
        menu=DT.desk.cardMenu(M.seg(s,c.seg),c.id);
      }else{
        const sel=DT.desk.ui.sel;
        menu=sel.has(el.dataset.ovSeg)&&sel.size>1
          ?DT.desk.linkMenu(M.segments(s).filter(g=>sel.has(g.id)),"所选")
          :DT.desk.routeMenu(M.seg(s,el.dataset.ovSeg));
      }
      DT.menu.show(menu,e.clientX,e.clientY,el);
    });
    function expand(open){
      toggle.setAttribute("aria-expanded",String(open));drawer.inert=!open;bar.hidden=!open;
      if(!open||!paths.length)return;
      drawer.firstElementChild.innerHTML=paths.map((path,j)=>{
        const bySeg=new Map(path.map((x,k)=>[x.seg,k]));
        return `<div class="route-track">${items.map(({g,i})=>{
          const k=bySeg.get(g.id),v=path[k];
          const group=i && g.after===items[i-1].g.id?"connected":"";
          if(!v)return `<div class="route-step route-blank ${group}">—</div>`;
          const same=g.cover===v.id;
          const record=M.takeNo(s,v);
          return `<div class="route-step ${group}"><button class="path-tile" data-path="${j}-${k}" aria-pressed="false">
            <span class="route-art">${art(v)}</span><span>第 ${i+1} 段 · V${record}<br><small>${same?"当前正片":v.stage==="final"?"精修":"草稿"}</small></span></button></div>`;
        }).join("")}</div>`;
      }).join("");
      if(previousPath){
        const [leaf,card]=JSON.parse(previousPath);
        const row=paths.findIndex(p=>p.at(-1).id===leaf);
        const col=paths[row]?.findIndex(v=>v.id===card);
        if(col>=0)return selectPath(row,col);
      }
      let j=paths.findIndex(p=>p.some(v=>v.seg===items[index]?.g.id&&v.id!==items[index].g.cover));
      if(j<0)j=0;
      const k=paths[j].findIndex(v=>v.seg===items[index]?.g.id);
      selectPath(j,k<0?paths[j].length-1:k);
    }
    toggle.onclick=()=>expand(drawer.inert);
    drawer.onclick=e=>{
      const b=e.target.closest("[data-path]");
      if(b)selectPath(...b.dataset.path.split("-").map(Number));
    };
    if(wasOpen&&paths.length)expand(true);

    if(oldHistory)detail.querySelector("[data-history]")?.click();
  }
  // ---------- board (§5.9) ----------
  function boardLayout(s, compact) {
    // Compact face: narrow cards, tighter columns, same wires (§5.9 semantic zoom).
    const W = compact ? 76 : 210, H = 112, COL = compact ? 136 : 270, ROW = 140;
    const byId = Object.fromEntries(s.cards.map((c) => [c.id, c]));
    const kids = {};
    s.cards.forEach((c) => { if (c.parent && byId[c.parent]) (kids[c.parent] ||= []).push(c); });
    Object.values(kids).forEach((ks) => ks.sort((a, b) => (M.seg(s, a.seg)?.cover === a.id ? -1 : 0) - (M.seg(s, b.seg)?.cover === b.id ? -1 : 0) || a.at - b.at));
    const segIdx = Object.fromEntries(M.segments(s).map((g, i) => [g.id, i]));
    const pos = {}; let row = 0;
    const walk = (c, r) => { pos[c.id] = { x: segIdx[c.seg] * COL, y: r * ROW }; (kids[c.id] || []).forEach((k, i) => walk(k, i === 0 ? r : ++row)); };
    const roots = s.cards.filter((c) => !c.parent || !byId[c.parent]).sort((a, b) => segIdx[a.seg] - segIdx[b.seg] || (M.seg(s, a.seg)?.cover === a.id ? -1 : 1) || a.at - b.at);
    roots.forEach((c, i) => { if (i) row++; walk(c, row); });
    const line = new Set(M.segments(s).map((g) => g.cover).filter(Boolean));
    return { W, H, COL, ROW, pos, kids, line, rows: row + 1, segIdx };
  }

  // Board (§5.9): 100 % by default; below 75 % cards switch to a compact face so no text gets tiny.
  // Column heads live outside the zoomed world: they pan sideways with it but keep their size.
  function board(fv) {
    const compact = boardView.k < 0.75;
    const s = S(), L = boardLayout(s, compact), segs = M.segments(s);
    let wires = "", cards = "";
    for (const c of s.cards) {
      const p = L.pos[c.id];
      if (c.parent && L.pos[c.parent]) {
        const a = L.pos[c.parent], x1 = a.x + L.W, y1 = a.y + L.H / 2, x2 = p.x, y2 = p.y + L.H / 2, dx = Math.max(30, (x2 - x1) / 2);
        const on = L.line.has(c.id) && L.line.has(c.parent);
        wires += `<path class="bw${on ? " is-on" : ""}" data-w="${c.parent}>${c.id}" d="M${x1} ${y1}C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}"/>`;
      }
      const g = M.seg(s, c.seg), on = L.line.has(c.id);
      const st = DT.sync.recoveryCard(c) ? "queued" : c.pending ? "running" : c.stage;
      cards += `<div class="bc${on ? " is-on" : " is-off"}${on && g && g.id === s.ui.seg ? " is-cur" : ""}" style="left:${p.x}px;top:${p.y}px" data-bc="${c.id}" tabindex="0">
        <div class="bc-media">${c.img ? `<img src="${DT.u.img(c)}" alt="" draggable="false">` : `<i class="pi ${DT.sync.recoveryCard(c) ? "pi-question-circle" : c.pending ? "pi-spinner pi-spin" : "pi-exclamation-triangle"}"></i>`}
          ${on ? `<span class="pc-cover"><i class="pi pi-check"></i></span>` : ""}<span class="bc-no">${M.no(s, g)}</span></div>
        <div class="bc-body"><div class="t3">第 ${M.no(s, g)} 段 · ${esc(M.where(s, g.id).scene?.title || "")}</div><b class="${g.title?.trim() ? "" : "t2"}">${esc(M.segmentTitle(g))}</b>
          <div class="bc-foot"><span class="dot is-${st}">${DT.sync.recoveryCard(c) ? DT.sync.recoveryLabel(DT.sync.recoveryCard(c)) : c.pending ? "生成中" : c.stage === "final" ? "精修" : c.stage === "draft" ? "草稿" : "失败"}</span>
          <span class="t3 bc-seed"${on ? "" : ` title="种子 ${esc(c.seed)}"`}>${on ? "正片" : `种子 ${esc(c.seed)}`}</span></div></div></div>`;
    }
    const width = segs.length * L.COL + 200, height = L.rows * L.ROW + 200;
    fv.innerHTML = `<div class="bd" tabindex="-1">
      <div class="bd-world" style="width:${width}px;height:${height}px">
        <svg class="bd-svg" width="${width}" height="${height}">${wires}</svg>${cards}</div>
      <div class="bd-heads"><div class="bd-heads-in">${segs.map((g, i) => `<div class="bd-col${g.id === s.ui.seg ? " is-cur" : ""}" data-i="${i}" data-tip="${esc(`第 ${M.no(s, g)} 段 · ${g.title || "未命名"}`)}"><span>${M.no(s, g)}</span><em>${esc(g.title || "未命名")}</em></div>`).join("")}</div></div>
      <div class="bd-tools glass"><b>总览</b><span class="sep"></span>
        <button class="btn sm" data-board-results>生成结果</button>
        <button class="icon-btn sm" data-bz="out" data-tip="缩小"><i class="pi pi-search-minus"></i></button><span class="bd-zoom">${Math.round(boardView.k * 100)}%</span>
        <button class="icon-btn sm" data-bz="in" data-tip="放大"><i class="pi pi-search-plus"></i></button>
        <button class="icon-btn sm" data-bz="fit" data-tip="适应窗口"><i class="pi pi-expand"></i></button>
        <span class="sep"></span><button class="btn sm" data-bz="back" data-kbd="Esc" data-tip="返回编排">返回编排</button></div>
      <div class="bd-legend glass"><span><i class="lg-on"></i>正片线</span><span><i class="lg-off"></i>旧分支</span></div></div>`;
    const bd = fv.querySelector(".bd"), world = fv.querySelector(".bd-world"), heads = fv.querySelector(".bd-heads-in");
    bd.classList.toggle("is-compact", compact);
    const apply = () => {
      // Crossing the 75 % line swaps the card face, which changes the layout: rebuild.
      if ((boardView.k < 0.75) !== compact) { DT.pop.close(); return board(fv); }
      world.style.transform = `translate(${boardView.x}px,${boardView.y}px) scale(${boardView.k})`;
      fv.querySelector(".bd-zoom").textContent = `${Math.round(boardView.k * 100)}%`;
      heads.querySelectorAll(".bd-col").forEach((c) => { c.style.left = `${boardView.x + +c.dataset.i * L.COL * boardView.k}px`; c.style.width = `${Math.max(28, (L.COL - 12) * boardView.k)}px`; });
    };
    const fit = () => { const r = bd.getBoundingClientRect(); const k = clamp(Math.min((r.width - 80) / width, (r.height - 140) / height), 0.6, 1); boardView = { k, x: 40, y: 100 }; apply(); };
    if (!board.fitted) { boardView = { k: 1, x: 40, y: 100 }; board.fitted = true; }
    apply();
    const zoom = (f, cx, cy) => { const k = clamp(boardView.k * f, 0.45, 1.6); boardView.x = cx - (cx - boardView.x) * (k / boardView.k); boardView.y = cy - (cy - boardView.y) * (k / boardView.k); boardView.k = k; apply(); };
    bd.addEventListener("wheel", (e) => { e.preventDefault(); const r = bd.getBoundingClientRect(); if (e.ctrlKey) zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top); else { boardView.x -= e.shiftKey ? e.deltaY : e.deltaX; boardView.y -= e.shiftKey ? 0 : e.deltaY; apply(); } }, { passive: false });
    let drag = null;
    bd.addEventListener("pointerdown", (e) => { if (e.button !== 0 || e.target.closest(".bc, .bd-tools, .bd-legend")) return; drag = { x: e.clientX, y: e.clientY, vx: boardView.x, vy: boardView.y }; bd.setPointerCapture(e.pointerId); bd.classList.add("is-pan"); });
    bd.addEventListener("pointermove", (e) => { if (!drag) return; boardView.x = drag.vx + e.clientX - drag.x; boardView.y = drag.vy + e.clientY - drag.y; apply(); });
    bd.addEventListener("pointerup", () => { drag = null; bd.classList.remove("is-pan"); });
    // Hover lights up the card's whole ancestor chain.
    bd.addEventListener("pointerover", (e) => {
      const bc = e.target.closest("[data-bc]");
      bd.querySelectorAll(".is-chain").forEach((x) => x.classList.remove("is-chain"));
      if (!bc) return;
      for (let c = M.card(s, bc.dataset.bc); c; c = c.parent ? M.card(s, c.parent) : null) {
        bd.querySelector(`[data-bc="${c.id}"]`)?.classList.add("is-chain");
        if (c.parent) bd.querySelector(`[data-w="${c.parent}>${c.id}"]`)?.classList.add("is-chain");
      }
    });
    bd.addEventListener("click", (e) => {
      if (e.target.closest("[data-board-results]")) {
        DT.desk.setView("library"); fv.querySelector("[data-lback]")?.focus(); return;
      }
      const z = e.target.closest("[data-bz]");
      if (z) { const r = bd.getBoundingClientRect(); if (z.dataset.bz === "in") zoom(1.2, r.width / 2, r.height / 2); if (z.dataset.bz === "out") zoom(1 / 1.2, r.width / 2, r.height / 2); if (z.dataset.bz === "fit") fit(); if (z.dataset.bz === "back") DT.desk.setView("edit"); return; }
      const bc = e.target.closest("[data-bc]"); if (!bc) return;
      const c = M.card(s, bc.dataset.bc), on = L.line.has(c.id), g = M.seg(s, c.seg);
      const body = h(`<div class="pop-body bc-pop"><div class="pop-title">第 ${M.no(s, g)} 段 · ${esc(g.title)}</div>
        <div class="bc-pop-tags"><span class="tag${on ? " is-cover" : ""}">${on ? `<i class="pi pi-check"></i>正片线` : "旧分支"}</span><span class="tag is-${c.stage === "final" ? "final" : "draft"}">${c.stage === "final" ? "精修" : "草稿"}</span><span class="t3">种子 ${c.seed}</span></div>
        <div class="pop-acts">${c.video ? `<button class="btn sm" data-b="look"><i class="pi pi-eye"></i>预览</button>` : ""}
          <button class="btn sm" data-b="open">在编排中打开</button>
          ${on ? "" : `<button class="btn sm is-primary" data-b="switch"><i class="pi pi-sitemap"></i>切回这条线</button>`}</div></div>`);
      body.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-b]")?.dataset.b; if (!b) return;
        if (b === "look") DT.player.quickLook({ title: g.title, src: c.video, poster: DT.u.img(c), context: { segTitle: g.title, stage: c.stage } });
        if (b === "open") { DT.pop.close(); s.ui.seg = g.id; DT.desk.setView("edit"); DT.desk.refresh(); }
        if (b === "switch") switchLine(c);
      });
      DT.pop.open(bc, body, { side: "right" });
    });
    bd.addEventListener("dblclick", (e) => { const bc = e.target.closest("[data-bc]"); if (!bc) return; const c = M.card(s, bc.dataset.bc); s.ui.seg = c.seg; DT.desk.setView("edit"); DT.desk.refresh(); });
  }


  async function switchLine(c) {
    const s = S(), chain = []; for (let x = c; x; x = x.parent ? M.card(s, x.parent) : null) chain.unshift(x);
    const changes = chain.filter((x) => M.seg(s, x.seg)?.cover !== x.id);
    if (!changes.length) return;
    const first = M.seg(s, changes[0].seg);
    const ok = await DT.confirm({ title: "切回这条线？", body: `将第 ${M.no(s, first)} 段起的路线切到所选版本为止。接不上这条路线的后续正片将留空，历史版本仍可选用。`, ok: "切回这条线", icon: "pi-sitemap", tone: "info" });
    if (!ok) return;
    const before = new Set(M.segments(s).filter((g) => g.cover).map((g) => g.id));
    if (DT.live) {
      if (!await DT.sync.line(c.id, "restore")) return;
    } else {
      DT.history.push("切回旧分支");
      M.switchLine(s, c.id);
    }
    const lost = M.segments(s).filter((g) => before.has(g.id) && !g.cover).length;
    DT.pop.close(); DT.desk.refresh(); board($("#fullview"));
    DT.toast(`已切回，${changes.length} 段换了正片${lost ? `，${lost} 段正片留空，历史版本已保留` : ""}`, { undo: !DT.live });
  }

  // ---------- library (§5.17) ----------
  let libFilter = "all", libQuery = "", libCard = null, libScroll = 0, libSeries = null;
  function library(fv) {
    const s = S(), segs = M.segments(s);
    if (libSeries !== s.id) { libSeries = s.id; libFilter = "all"; libQuery = ""; libCard = null; libScroll = 0; }
    const keep = (g, c) => libFilter === "all" || (libFilter === "cover" ? g.cover === c.id : libFilter === "alt" ? g.cover !== c.id : c.stage === "final");
    const groups = () => segs.map((g) => {
      const q = libQuery.trim().toLocaleLowerCase();
      const stack = M.stack(s, g), cards = s.cards.filter((c) => c.seg === g.id && c.img && keep(g, c)
        && (!q || [g.title, g.prompt, c.prompt].some((t) => t?.toLocaleLowerCase().includes(q)))).sort((a, b) => (stack.indexOf(a) < 0) - (stack.indexOf(b) < 0) || a.at - b.at);
      if (!cards.length) return "";
      return `<section class="lib-g"><button class="lib-gh" data-lgo="${g.id}" data-tip="在编排中打开"><span class="lib-no">${M.no(s, g)}</span><h3 class="${g.title?.trim() ? "" : "t2"}">${esc(M.segmentTitle(g))}</h3><span class="t3">${cards.length} 张</span><i class="pi pi-angle-right"></i></button>
        <div class="lib-grid">${cards.map((c) => {
          const cover = g.cover === c.id, n = stack.indexOf(c);
          return `<button class="lib-card${cover ? " is-cover" : ""}" data-lc="${esc(c.id)}" aria-pressed="${libCard === c.id}">
          <span class="lib-media"><img src="${DT.u.img(c)}" alt="" draggable="false">${cover ? `<span class="pc-cover"><i class="pi pi-check"></i></span>` : ""}
            <span class="pc-stage dot is-${c.stage}">${c.stage === "final" ? "精修" : "草稿"}</span></span>
          <span class="lib-meta"><b>V${M.takeNo(s,c)}${n<0?" · 旧分支":""}</b><span class="t3">${cover ? "正片" : `种子 ${c.seed}`}</span></span></button>`;
        }).join("")}</div></section>`;
    }).join("") || `<div class="empty"><p>没有符合筛选的卡片</p></div>`;
    fv.innerHTML = `<div class="lib"><div class="lib-h"><h2>生成结果</h2><span class="t3">${esc(s.project)}</span>
      <div class="seg" role="group" aria-label="筛选"><button aria-pressed="${libFilter === "all"}" data-lf="all">全部</button><button aria-pressed="${libFilter === "cover"}" data-lf="cover">只看正片</button><button aria-pressed="${libFilter === "final"}" data-lf="final">只看精修</button><button aria-pressed="${libFilter === "alt"}" data-lf="alt">只看备选</button></div>
      <label class="search lib-search"><i class="pi pi-search"></i><input class="field" type="search" placeholder="搜索段落或提示词" aria-label="搜索段落或提示词" value="${esc(libQuery)}"></label>
      <span class="sep"></span><button class="btn sm" data-lback="1">返回总览</button></div><div class="lib-body is-managing-refs"><div class="rm-main lib-results"><div class="rm-media">${groups()}</div><aside class="rm-info" aria-label="生成结果信息"></aside></div></div></div>`;
    const resultMedia = fv.querySelector(".lib-results .rm-media"), resultInfo = fv.querySelector(".lib-results .rm-info");
    const paintResult = () => {
      if (!resultInfo) return;
      const c = M.card(s, libCard), g = c && M.seg(s, c.seg);
      if (!g || !resultMedia.querySelector('[aria-pressed="true"]')) { resultInfo.innerHTML = '<div class="empty sm"><p>未选中生成结果</p></div>'; return; }
      const idx = M.stack(s, g).indexOf(c), cover = g.cover === c.id;
      resultInfo.innerHTML = `<div class="rm-inspect"><button class="rm-large" data-lact="look" aria-label="预览"><img src="${esc(DT.u.img(c))}" alt=""></button>
        <h3>第 ${M.no(s, g)} 段 · ${esc(g.title || "未命名")}</h3>
        <p class="t2">V${M.takeNo(s,c)}${idx<0?" · 旧分支":""} · ${cover ? "正片" : "备选"} · ${c.stage === "final" ? "精修" : "草稿"}</p>
        <p class="t2">种子 ${esc(c.seed)}</p>
        <div class="lib-actions"><button class="btn sm" data-lact="inspect">在检查器打开</button>
          ${cover || c.pending ? "" : '<button class="btn sm" data-lact="cover">设为正片</button>'}
          ${c.stage === "draft" && !c.pending ? '<button class="btn sm" data-lact="refine">精修</button>' : ""}
          <button class="btn sm" data-lact="load">用这张的参数</button>
          ${c.pending ? "" : '<button class="btn sm is-ghost" data-lact="delete">删除</button>'}</div>
        <section class="rm-usage"><h4>提示词</h4><pre class="lib-record">${esc(c.prompt || (c._rec ? "没有提示词" : "读取记录中…"))}</pre>
        <span class="t2">${c._rec ? `图片 ${c.refs.image.length} · 音频 ${c.refs.audio.length} · 视频 ${c.refs.video.length}` : ""}</span></section></div>`;
      if (DT.live && !c._rec && !c._recError) DT.sync.ensureRecord(c).then(() => {
        if (resultInfo.isConnected && libCard === c.id) {
          if (c._rec) paintResult(); else { const pre = resultInfo.querySelector(".lib-record"); if (pre) pre.textContent = c._recError || "没有记录"; }
        }
      });
    };
    paintResult();
    // Restore and keep the results scroll position across rebuilds (filter, tab, leaving and coming back).
    if (resultMedia) DT.u.keepScroll(resultMedia, libScroll, (y) => { libScroll = y; });
    fv.querySelector(".lib-search input")?.addEventListener("input", (e) => {
      libQuery = e.target.value; resultMedia.innerHTML = groups(); resultMedia.scrollTop = 0; paintResult();
    });
    fv.querySelector(".lib").addEventListener("contextmenu",e=>{
      const el=e.target.closest("[data-lc],[data-lgo]");if(!el||S()!==s)return;
      const c=el.dataset.lc&&M.card(s,el.dataset.lc),g=M.seg(s,c?.seg||el.dataset.lgo);
      if(!g)return;
      e.preventDefault();DT.menu.show(c?DT.desk.cardMenu(g,c.id):DT.desk.routeMenu(g),e.clientX,e.clientY,el);
    });
    fv.querySelector(".lib").addEventListener("click", (e) => {
      if (e.target.closest("[data-lback]")) { DT.desk.setView("board"); return fv.querySelector("[data-board-results]")?.focus(); }
      const lf = e.target.closest("[data-lf]"); if (lf) { if (libFilter !== lf.dataset.lf) libScroll = 0; libFilter = lf.dataset.lf; return library(fv); }
      const go = e.target.closest("[data-lgo]"); if (go) { s.ui.seg = go.dataset.lgo; DT.desk.setView("edit"); return DT.desk.refresh(); }
      const lc = e.target.closest("[data-lc]");
      if (lc) {
        libCard = lc.dataset.lc;
        resultMedia.querySelectorAll("[data-lc]").forEach((b) => b.setAttribute("aria-pressed", b === lc));
        return paintResult();
      }
      const action = e.target.closest("[data-lact]")?.dataset.lact;
      if (action && libCard) {
        const c = M.card(s, libCard), g = c && M.seg(s, c.seg);
        if (!g) return;
        if (action === "look") return DT.desk.cardAction("look", g, c.id);
        DT.desk.setView("edit"); DT.desk.selectSeg(g.id);
        DT.desk.ui.inspect = c.id; DT.desk.renderInspector();
        if (action !== "inspect") DT.desk.cardAction(action, g, c.id);
      }
    });
    resultMedia?.addEventListener("dblclick", (e) => {
      const c = M.card(s, e.target.closest("[data-lc]")?.dataset.lc);
      if (c) DT.desk.cardAction("look", M.seg(s, c.seg), c.id);
    });
  }

  // ---------- preview: the screening room (§5.15) ----------
  // Hold the outgoing frame until the standby video has decoded the requested frame.
  function preview(initial) {
    const s = S();
    const bySegment = new Map();
    for (const c of s.cards) {
      if (c.stage!=="final" || !c.video || c.pending || c.virtual || c.missing || c.single) continue;
      if (!bySegment.has(c.seg)) bySegment.set(c.seg,[]);
      bySegment.get(c.seg).push(c);
    }
    const line = M.segments(s).map(g => {
      const original = M.cover(s,g);
      const choices = bySegment.get(g.id) || [];
      if (original && !choices.includes(original)) choices.unshift(original);
      const pick = initial instanceof Map && choices.find(x=>x.id===initial.get(g.id));
      return {g, original, c:pick || original, choices};
    });
    if (!line.some(x=>x.c?.video || x.choices.length)) return DT.toast("还没有可播放的版本");
    const clips = [];
    let total = 0;
    const draftsOnly = line.every(x => !x.c || x.c.stage === "draft");
    const trigger = document.activeElement, desk = $("#desk"), wasInert = desk.inert;
    DT.pop.close(); DT.menu.close(); DT.toast.clear(); DT.player.pauseAll();
    const root = h(`<div class="pvr pv-work" tabindex="-1" role="dialog" aria-modal="true" aria-label="预览成片">
      <div class="pvr-bg" aria-hidden="true"></div>
        <div class="pvr-cap"><strong>成片预览</strong><b id="pvTitle"></b><span class="tag" id="pvStage"></span><span class="film-gap" data-gap></span><span class="sep"></span>
          <button class="btn sm" data-panel><i class="pi pi-th-large"></i>版本栏</button><select class="field sm" aria-label="成片预览背景" data-pvr-backdrop><option value="fixed">固定背景</option><option value="fade">背景淡换</option></select>
          <button class="btn" data-pv="pack" data-tip="按正片或全部版本打包，不使用本次选版"><i class="pi pi-download"></i>片段 ZIP</button><button class="btn is-primary" data-tip="${draftsOnly ? "按顺序拼接草稿，导出一个视频" : "拼接精修正片，导出一个视频"}" data-pv="export"><i class="pi pi-file-export"></i>${draftsOnly ? "导出草稿" : "导出成片"}</button>
          ${DT.live ? `<button class="icon-btn" data-pv="open-export-folder" data-tip="打开导出文件夹" aria-label="打开导出文件夹"><i class="pi pi-folder-open"></i></button>` : ""}</div>
      <div class="pvr-stage"><video playsinline preload="auto"></video><video playsinline preload="auto"></video></div>
      <button class="icon-btn pvr-x" data-pv="close" data-tip="退出" data-kbd="Esc" aria-label="退出"><i class="pi pi-times"></i></button>
      <div class="pvr-ui">
        ${DT.player.barHtml({ loop: false })}
      </div>
      <aside class="pv-side" aria-label="版本栏">
        <header><strong></strong><button class="icon-btn sm" data-fold-side aria-label="收起版本栏"><i class="pi pi-angle-double-right"></i></button></header>
        <div class="pv-tabs"><button data-filter="all"></button><button data-filter="fav"></button></div>
        <div class="pv-grid"></div>
        <footer><button class="btn sm is-ghost" data-reset>恢复正片</button><label>卡片 <input aria-label="版本卡片缩放" type="range" min="60" max="180" step="10" data-zoom="versions"><output></output></label></footer>
      </aside>
      <section class="pv-bottom">
        <header><strong>段落编排</strong><small data-pv-count></small><span class="pv-hint">选版仅用于本次预览和拼接</span><span role="status"></span><label>缩放 <input aria-label="段落缩放" type="range" min="60" max="180" step="10" data-zoom="strip"><output></output></label></header>
        <div class="pvr-film"></div>
      </section></div>`);
    document.body.append(root);
    desk.inert = true;
    requestAnimationFrame(() => root.classList.add("on"));
    const vids = [...root.querySelectorAll("video")];
    const backdrop = root.querySelector(".pvr-bg"), bgSelect = root.querySelector("[data-pvr-backdrop]");
    const bgKey = "dt.previewBackdrop";
    try { if (localStorage.getItem(bgKey) === "fade") bgSelect.value = "fade"; } catch {}
    let bgRequest = 0;
    async function updateBackdrop(poster) {
      const request = ++bgRequest;
      if (bgSelect.value !== "fade") { backdrop.replaceChildren(); return; }
      if (!poster || backdrop.lastElementChild?.getAttribute("src") === poster) return;
      const image = new Image();
      image.alt = "";
      image.src = poster;
      try { await image.decode(); } catch { return; }
      if (request !== bgRequest || !root.isConnected) return;
      const old = backdrop.lastElementChild;
      while (backdrop.firstElementChild && backdrop.firstElementChild !== old) backdrop.firstElementChild.remove();
      image.classList.add("is-loaded");
      backdrop.append(image);
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) { old?.remove(); return; }
      image.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: "ease-in-out" }).finished
        .then(() => { if (backdrop.lastElementChild === image) old?.remove(); }, () => {});
    }
    let k = 0, front = 0, idle = 0, loopAll = false, warm = 0, pending;
    bgSelect.addEventListener("change", () => {
      try { localStorage.setItem(bgKey, bgSelect.value); } catch {}
      if(clips.length) updateBackdrop(DT.u.img(clips[k].c));
    });
    const film=root.querySelector(".pvr-film");
    const side=root.querySelector(".pv-side"), grid=side.querySelector(".pv-grid");
    const narrow=matchMedia("(max-width:760px)");
    let selected=0, favorites=false;
    function panel(open){
      side.hidden=!open;
      root.classList.toggle("pv-wide",!open);
      root.querySelector("[data-panel]").setAttribute("aria-pressed",String(open));
    }
    panel(!narrow.matches);
    root.querySelector("[data-panel]").onclick=()=>panel(side.hidden);
    side.querySelector("[data-fold-side]").onclick=()=>panel(false);
    for(const input of root.querySelectorAll("[data-zoom]")){
      const name=input.dataset.zoom,key="dt.pvr."+name;
      input.value=100;
      try{input.value=localStorage.getItem(key)||100;}catch{}
      const paint=()=>{
        root.style.setProperty("--pv-"+name,(name==="strip"?1.48:1.37)*input.value+"px");
        input.nextElementSibling.textContent=input.value+"%";
        DT.paintRange(input);
      };
      input.oninput=paint;
      input.onchange=()=>{try{localStorage.setItem(key,input.value);}catch{}};
      paint();
    }
    film.addEventListener("wheel",e=>{
      if(e.ctrlKey||!e.deltaY||Math.abs(e.deltaX)>Math.abs(e.deltaY)||film.scrollWidth<=film.clientWidth)return;
      film.scrollLeft+=e.deltaY*(e.deltaMode?24:1);
      e.preventDefault();
    },{passive:false});
    function tileImage(c){
      return c?.img ? `<img loading="lazy" src="${esc(DT.u.img(c))}" alt="">` : '<i class="pi pi-video"></i>';
    }
    function drawSide(reset=false){
      const {g,c,choices,original}=line[selected];
      const starred=choices.filter(v=>DT.desk.isFavorite(s,g,v.id));
      const list=favorites?starred:choices;
      side.querySelector("strong").textContent=`第 ${M.no(s,g)} 段 · ${g.title||"未命名"}`;
      for(const b of side.querySelectorAll("[data-filter]")){
        const fav=b.dataset.filter==="fav";
        b.setAttribute("aria-pressed",String(fav===favorites));
        b.textContent=fav?`★ 收藏 ${starred.length}`:`全部 ${choices.length}`;
        b.onclick=()=>{favorites=fav;drawSide(true)};
      }
      const scroll=grid.scrollTop;
      grid.innerHTML=list.map(v=>`<button class="pv-take" data-version="${esc(v.id)}" aria-pressed="${v===c}">
        <div>${tileImage(v)}${starred.includes(v)?'<i class="pi pi-star-fill"></i>':""}${v===c?'<em>已选</em>':""}</div>
        <span>V${M.takeNo(s,v)} ${v.stage==="draft"?"草稿":"精修"}${v===original?"<b>正片</b>":""}</span></button>`).join("") ||
        `<p class="t3">${favorites?"本段暂无收藏，可切回「全部」查看。":"本段暂无可用版本"}</p>`;
      grid.scrollTop=reset?0:scroll;
      const restore=side.querySelector("[data-reset]");
      restore.textContent=original?"恢复本段正片":"清除本段选择";
      restore.disabled=c===original;
      restore.onclick=()=>pick(original);
    }
    grid.onclick=e=>{
      const button=e.target.closest("[data-version]");
      if(!button)return;
      const c=line[selected].choices.find(v=>v.id===button.dataset.version);
      if(c)pick(c);
    };
    function focusShot(i){
      const changed=i!==selected;
      selected=i;
      filmRows.forEach((el,n)=>el.classList.toggle("pv-current",n===i));
      filmRows[i].scrollIntoView({inline:"nearest",block:"nearest"});
      if(changed){favorites=false;drawSide(true);}
    }
    function pick(c){
      const i=selected;
      line[i].c=c;
      cur().pause();cancelSwitch();cancelGrab();cancelAnimationFrame(warm);
      rebuild();drawSide();
      k=Math.max(0,clips.findIndex(x=>x.i===i));
      if(narrow.matches && c)panel(false);
      if(c?.video)show(k,false);
      else clearFrame();
    }
    function clearFrame(){
      cancelSwitch();cancelGrab();cancelAnimationFrame(warm);
      vids.forEach(v=>{v.pause();v.removeAttribute("src");delete v.dataset.src;v.load()});
      root.querySelector("#pvStage").textContent="";
      root.querySelector("#pvTitle").textContent="请为本段选择版本";
      ++bgRequest;backdrop.replaceChildren();
    }
    const filmRows=line.map(({g},i)=>{
      const row=h(`<div class="pv-choice"><button class="pvr-seg" data-pi="${i}"></button><div class="pv-caption"></div></div>`);
      const linked=i>0 && g.after===line[i-1].g.id;
      if(linked)row.classList.add("pv-linked");
      if(line[i+1]?.g.after===g.id)row.classList.add("pv-next");
      film.append(row);
      return row;
    });
    focusShot(0);drawSide(true);
    function rebuild(){
      clips.length=0; total=0;
      const picks=new Map(line.map(x=>[x.g.id,x.c?.id]));
      const warnings=[];
      line.forEach(({g,c},i)=>{
        const row=filmRows[i], tile=row.querySelector("button");
        const ok=!!c?.video;
        tile.className="pvr-seg "+(ok?"is-"+c.stage:"is-none");
        tile.innerHTML=`${ok?tileImage(c):'<i class="pi pi-plus"></i>'}<span><b>${M.no(s,g)}</b>${esc(g.title||"未命名")}</span>`;
        row.querySelector(".pv-caption").innerHTML=`${c?"V"+M.takeNo(s,c):"待选择"}<small>${line[i].choices.length} 版</small>`;
        tile.dataset.tip=`第 ${M.no(s,g)} 段 · ${g.title||"未命名"} · ${c?"V"+M.takeNo(s,c):"未选择"}`;
        if(ok){
          const seconds=Number.isFinite(c.filmSeconds) && c.filmSeconds>0 ? c.filmSeconds : g.seconds;
          clips.push({g,c,i,start:total,seconds});
          total+=seconds;
        }
        const parent=c?.parent && M.card(s,c.parent);
        const mismatch=!!c && ((c.parent||null)!==(picks.get(g.after)||null) ||
          !!g.after && !picks.get(g.after) || !!c.parent && parent?.seg!==g.after);
        row.classList.toggle("pv-break",mismatch);
        if(mismatch)warnings.push(M.no(s,g));
      });
      root.querySelector("[data-pv-count]").textContent=`${line.length} 段 · ${DT.u.mmss(total)}`;
      root.querySelector(".pv-bottom [role=status]").textContent=warnings.length?` 第 ${warnings.join("、")} 段接续来源不同，请预览衔接。`:"";
      root.querySelector("[data-gap]").textContent=clips.length<line.length?`预览跳过 ${line.length-clips.length} 段`:"";
      const btn=root.querySelector('[data-pv="export"]');
      const draft=!line.some(x=>x.c?.stage==="final");
      root.querySelector(".pl-bar").inert=!clips.length;
      btn.disabled=!clips.length;
      btn.lastChild.textContent=draft?"导出草稿":"导出成片";
      btn.dataset.tip=draft?"按顺序拼接草稿":"拼接所选精修版本";
      root.querySelector(".pl-marks").innerHTML=clips.slice(1).map(x=>`<i style="left:${x.start/total*100}%"></i>`).join("");
      root.querySelector("#pvTitle").textContent=clips.length?"":"请在下方选择版本";
    }
    rebuild();
    const cur = () => vids[front];
    const load = (v, x) => { if (v.dataset.src !== x.c.video) { v.src = x.c.video; v.dataset.src = x.c.video; } };
    const preloadNext = () => {
      cancelAnimationFrame(warm);
      const standby = vids[1 - front];
      warm = requestAnimationFrame(() => {
        warm = requestAnimationFrame(() => {
          if (root.inert || pending || standby === cur()) return;
          standby.classList.remove("is-handoff");
          const next = clips[k + 1] || (loopAll ? clips[0] : null);
          if (next) {
            standby.preload = "auto";
            load(standby, next);
          }
        });
      });
    };
    let capture = null;
    const cancelGrab = () => {
      capture?.abort();
      capture = null;
    };
    const grabNow = () => {
      // The outgoing player stays in front until reveal. Keep one request on this swap only.
      if (pending) {
        const swap = pending;
        swap.grab ??= setTimeout(() => {
          swap.grab = null;
          DT.toast("画面还没加载出来，请重新截帧");
        }, 5000);
        return;
      }
      if (capture || root.inert) return;
      const v = cur(), x = clips[k], anchor = root.querySelector("[data-pl=grab]");
      const request = capture = new AbortController();
      const { signal } = request;
      const events = ["seeked", "loadeddata", "canplay"];
      const timeout = setTimeout(() => {
        cancelGrab();
        DT.toast("画面还没加载出来，请重新截帧");
      }, 5000);
      signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
      const ready = async () => {
        if (signal.aborted || v.seeking || v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        clearTimeout(timeout);
        for (const name of events) v.removeEventListener(name, ready);
        try {
          await DT.player.grabVideo(v, { segTitle: x.g.title, stage: x.c.stage, signal }, anchor);
        } finally {
          if (capture === request) cancelGrab();
        }
      };
      for (const name of events) v.addEventListener(name, ready, { signal });
      v.addEventListener("error", cancelGrab, { once: true, signal });
      void ready();
    };
    const cancelSwitch = () => {
      const swap = pending; pending = null;
      if (!swap) return;
      swap.events.abort();
      clearTimeout(swap.timer);
      clearTimeout(swap.grab);
      if (swap.frame != null) swap.video.cancelVideoFrameCallback?.(swap.frame);
      swap.video.pause();
    };
    const show = (n, play = true, time = 0) => {
      cancelGrab();
      cancelAnimationFrame(warm);
      cancelSwitch();
      const x = clips[n];
      const a = vids[front], b = vids[1 - front];
      const swap = pending = { events: new AbortController(), play, video: b };
      const opts = { signal: swap.events.signal };
      const commit = () => {
        if (swap !== pending || swap.armed || b.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || b.seeking) return;
        const at = Math.min(time, b.duration || time);
        if (Math.abs(b.currentTime - at) > 0.01) { b.currentTime = at; return; }
        swap.armed = true;
        const reveal = () => {
        if (swap !== pending) return;
        cancelSwitch();
        a.pause();
        // Keep the outgoing frame underneath until the incoming layer has painted.
        a.classList.remove("is-front");
        if (a.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) a.classList.add("is-handoff");
        b.classList.remove("is-handoff");
        b.classList.add("is-front");
        front = 1 - front; k = n;
        if (swap.grab) grabNow();
        if (swap.play) b.play().catch(() => {});
        preloadNext();
        updateBackdrop(DT.u.img(x.c));
        root.querySelector("#pvTitle").textContent = `第 ${M.no(s, x.g)} 段 · ${x.g.title || "未命名"}`;
        const st = root.querySelector("#pvStage"); st.className = `tag is-${x.c.stage === "final" ? "final" : "draft"}`; st.textContent = x.c.stage === "final" ? "精修" : "草稿";
        focusShot(x.i);

        };
        if (b.requestVideoFrameCallback) {
          swap.frame = b.requestVideoFrameCallback(reveal);
          if (swap.play) b.play().catch(() => {});
          // A paused, already decoded seek may have presented before registration.
          swap.timer = setTimeout(reveal, swap.play ? 750 : 100);
        } else {
          requestAnimationFrame(() => requestAnimationFrame(reveal));
        }
      };
      for (const event of ["loadeddata", "canplay", "seeked"]) b.addEventListener(event, commit, opts);
      const failed = () => { cancelSwitch(); DT.toast("这一段视频暂时无法播放"); };
      b.addEventListener("error", failed, opts);
      const same = b.dataset.src === x.c.video;
      b.classList.remove("is-handoff");
      load(b, x);
      if (same && b.error) b.load();
      commit();
    };
    const tick = () => {
      if (!clips.length) { raf=requestAnimationFrame(tick); return; }
      const x = clips[k], v = cur(), now = x.start + Math.min(v.currentTime || 0, x.seconds);
      DT.player.paintTrack(root, now, total); DT.player.setPlayIcon(root, !v.paused);
      raf = requestAnimationFrame(tick);
    };
    let raf = requestAnimationFrame(tick);
    vids.forEach((v) => v.addEventListener("ended", () => { if (v !== cur() || pending) return; if (k < clips.length - 1) show(k + 1); else if (loopAll) show(0); }));
    const seek = (p) => {
      if(!clips.length)return;
      const t = clamp(p, 0, 1) * total;
      let n = clips.findIndex((x) => t >= x.start && t < x.start + x.seconds); if (n < 0) n = clips.length - 1;
      const time = Math.max(0, Math.min(t - clips[n].start, clips[n].seconds - 0.05));
      if (n !== k || !cur().getAttribute("src")) show(n, pending?.play ?? !cur().paused, time);
      else { cancelSwitch(); cur().currentTime = time; }
    };
    const toggle = () => {
      const v = cur();
      if (!pending && !v.getAttribute("src")) return show(k);
      if (pending) { pending.play = !pending.play; if (!pending.play) v.pause(); }
      else if (v.paused) v.play().catch(() => {});
      else v.pause();
    };
    const step = (n) => { const v = cur(); v.pause(); v.currentTime = DT.player.frameTime(v.currentTime, v.duration, n); };
    const close = () => {
      if (!DT.preview.open) return;
      DT.pop.close("replace");
      if (document.fullscreenElement === root) document.exitFullscreen?.();
      cancelAnimationFrame(raf); clearTimeout(idle); cancelAnimationFrame(warm); cancelSwitch(); cancelGrab();
      ++bgRequest;
      vids.forEach((v) => { v.pause(); v.removeAttribute("src"); v.load(); });
      root.classList.remove("on"); setTimeout(() => root.remove(), 180);
      root.inert = true; desk.inert = wasInert;
      document.removeEventListener("keydown", onKey, true);
      DT.preview.open = false;
      untrack?.();
      DT.u.focus(trigger) || DT.u.focus($("#desk [data-act=preview]"));
    };
    const wake = () => { root.classList.remove("is-idle"); clearTimeout(idle); idle = setTimeout(() => !cur().paused && !root.querySelector(".pvr-ui:focus-within") && root.classList.add("is-idle"), 2000); };
    root.addEventListener("pointermove", wake);
    root.addEventListener("focusin", wake);
    root.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pv]")?.dataset.pv;
      if (b === "close") return close();
      if (b === "pack") return DT.desk.packClips(s);
      if (b === "export") return exportFilm(line.map(x=>({...x})));
      if (b === "open-export-folder") return openExportFolder(s.id);
      const tile=e.target.closest(".pv-choice");
      if(tile){
        const i=Number(tile.querySelector("[data-pi]").dataset.pi);
        const n=clips.findIndex(x=>x.i===i);
        cur().pause();focusShot(i);panel(true);
        if(n<0)clearFrame();else show(n,false);
        return;
      }
      if(!clips.length)return;
      const pl = e.target.closest("[data-pl]");
      if (pl) {
        const q = pl.dataset.pl, v = cur();
        if (q === "play") toggle(); else if (q === "prev") step(-1); else if (q === "next") step(1);
        else if (q === "loop") { loopAll = !loopAll; pl.setAttribute("aria-pressed", loopAll); preloadNext(); }
        else if (q === "mute") { const m = !v.muted; vids.forEach((x) => (x.muted = m)); DT.player.setMuteIcon(root, m); }
        else if (q === "grab") grabNow();
        else if (q === "full") DT.player.toggleFull(root);
        return;
      }

      if (e.target.closest(".pvr-stage")) toggle();
    });
    root.addEventListener("contextmenu", (e) => {
      const sg = e.target.closest("[data-pi]"); if (!sg) return;
      e.preventDefault();
      const g = line[+sg.dataset.pi].g;
      DT.menu.show(DT.desk.routeMenu(g,close),e.clientX,e.clientY,sg);
    });
    DT.player.bindTrack(root.querySelector(".pl-track"), { seek, duration: () => total });
    const onKey = (e) => {
      if (e.target.matches?.("[data-zoom]") && e.key.startsWith("Arrow")) return;
      if (e.isComposing || DT.dialog.isOpen() || DT.menu.isOpen() || DT.pop.isOpen()) return;
      if ((e.target.closest?.("select") || !clips.length) && e.key!=="Escape" && e.key!=="Tab") return;
      if (DT.u.cycleTab(e, root)) { wake(); return; }
      const v = cur();
      if (e.key === "Escape") { if (document.fullscreenElement) return; close(); }
      else if (e.key === " " && !e.target.closest?.("button")) toggle();
      else if (e.key === "ArrowRight") { if (k < clips.length - 1) show(k + 1, !v.paused); }
      else if (e.key === "ArrowLeft") { if (v.currentTime > 1 || k === 0) v.currentTime = 0; else show(k - 1, !v.paused); }
      else if (e.key === "," || e.key === ".") step(e.key === "." ? 1 : -1);
      else if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.altKey) DT.player.toggleFull(root);
      else if (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.altKey) grabNow();
      else return;
      e.preventDefault(); e.stopPropagation(); wake();
    };
    document.addEventListener("keydown", onKey, true);
    DT.preview.open = true;
    const untrack = DT.trackLayer?.(close);
    vids[1].classList.add("is-front"); front = 1;
    if(clips.length) {focusShot(clips[0].i);show(0,false);}
    wake();
    DT.u.focus(root.querySelector(".pvr-x"));
  }
  DT.preview = { open: false };


  async function openExportFolder(id) {
    try {
      await DT.sync.flush();
      await DT.api.openExportFolder(id);
    } catch (e) { DT.toast(e.message); }
  }

  // Export (§5.15): lossless copy of the refined covers in order. Drafts block the export
  // until they are refined or explicitly skipped; there is no mixing.
  async function exportFilm(line) {
    const s = S(), drafts = line.filter((x) => x.c && x.c.stage === "draft"), none = line.filter((x) => !x.c);
    const finals = line.filter((x) => x.c && x.c.stage === "final");
    const draftOnly = drafts.length > 0 && !finals.length;
    const count = draftOnly ? drafts.length : finals.length;
    const run = async () => {
      if (!count) { DT.toast("正片线上还没有精修过的段落"); return; }
      if (!DT.live) { DT.toast(`已导出 ${count} 段（演示数据不生成文件）`); return; }
      DT.toast(`正在导出 ${count} 段（无损直拷）…`, { ms: 60000 });
      try {
        await DT.sync.flush();
        if(S()!==s) return DT.toast("剧集已切换，请重新打开成片预览");
        const options=draftOnly ? {variant:"draft"} : {skip_drafts:true};
        options.selection=line.map(({g,c,original})=>({
          shot:g.id, original:original?.id||null, clip:c?.id||null,
          stage:c?.stage==="final"?"dual":"draft"
        }));
        const r = await DT.api.exportFilm(s.id, s._rev, options);
        const f = r.file;
        DT.toast(`已导出 ${f.segments.length} 段 · ${DT.u.mmss(f.duration_seconds)} · output/${f.subfolder}/${f.filename}`, { ms: 10000 });
      } catch (e) { DT.toast(e.message, { ms: 8000 }); }
    };
    if (draftOnly || !drafts.length) {
      if(none.length && !await DT.confirm({title:"跳过未选版本的段落？",body:"第 "+none.map(x=>M.no(s,x.g)).join("、")+" 段未选版本，只拼接其余 "+count+" 段。",ok:"继续导出"}))return;
      if(S()===s)return run();
      return;
    }
    const nums = drafts.map((x) => M.no(s, x.g)).join("、");
    DT.dialog.open({ title: `有 ${drafts.length} 段的正片还是草稿`, icon: "pi-exclamation-triangle", tone: "warn",
      body: `<p class="dlg-text">第 ${nums} 段还没有精修，不能和其他段拼在一起。${none.length ? `另有 ${none.length} 段还没有正片，会被跳过。` : ""}</p>`, width: 460,
      buttons: [
        { label: `去精修这 ${drafts.length} 段`, kind: "primary", risky: true, run: () => {
          if (DT.live) DT.sync.enqueue({ batch: true, action: "full", shots: drafts.map((x) => x.g.id) }).then((r) => r && DT.toast(`已把 ${r.jobs.length} 段排进精修队列，完成后再导出`));
          else { drafts.forEach((x) => DT.editor.generate("refine", x.g.id, x.c.id, { silent: true })); DT.toast(`已把 ${drafts.length} 段排进精修队列，完成后再导出`); }
        } },
        { label: `跳过这 ${drafts.length} 段导出`, run: () => { run(); } },
        { label: "取消", default: true },
      ] });
  }

  // ---------- queue drawer ----------
  function jobError(id) {
    const s=S(), find=()=>DT.data.jobs.find(x=>x.id===id && x.series===s.id && x.state==="failed");
    const j=find();
    if(!j) return DT.toast("任务记录已清除");
    DT.pop.close();
    const g=M.seg(s,j.seg), raw=String(j.raw?.error || j.note || "任务未返回详细错误");
    const node=raw.match(/(?:Node\s+ID\s*[:=]?\s*['"]?\s*#?|#)(\d+)(?:[ \t]+([\w.-]+))?/i);
    const target=g ? `第 ${M.no(s,g)} 段 · ${g.title || j.label}` : "原段落已移除";
    const body=h(`<div class="job-error"><strong>${esc(target)}</strong>
      <div class="job-error-tools"><span>${esc(j.action)}${node?` · 节点 #${esc(node[1])} ${esc(node[2]||"")}`:""}</span>
      <button class="btn" type="button">复制报错</button></div>
      <pre tabindex="0" aria-label="完整报错">${esc(raw)}</pre></div>`);
    body.querySelector("button").onclick=async()=>{
      try { await navigator.clipboard.writeText(raw); DT.toast("已复制报错"); }
      catch { const range=document.createRange(); range.selectNodeContents(body.querySelector("pre"));
        const sel=window.getSelection(); sel.removeAllRanges(); sel.addRange(range); DT.toast("已选中报错，请手动复制"); }
    };
    DT.dialog.open({resize:"error",title:"生成失败",body,width:600,buttons:[
      {label:"关闭",default:true},
      {label:"按原配置重试",risky:true,disabled:!g,run:()=>{
        if(S()?.id!==s.id || !find() || !M.seg(S(),j.seg)) return DT.toast("任务已变更，请重新查看");
        if(!DT.live){ DT.toast("预览模式，未提交任务"); return false; }
        DT.sync.retryJob(id);
      }},
      {label:g?`定位到第 ${M.no(s,g)} 段`:"段落已移除",kind:"primary",disabled:!g,run:()=>{
        if(S()?.id!==s.id || !M.seg(S(),j.seg)) return DT.toast("原段落已移除");
        if(DT.desk.ui.view!=="edit") DT.desk.setView("edit");
        DT.desk.selectSeg(j.seg);
        document.querySelector("#side [data-seg]:focus")?.scrollIntoView({block:"nearest"});
        DT.toast("已定位到"+target);
      }}
    ]});
  }

  function recoveryActions(j) {
    if (j.raw.state !== "unconfirmed") return "";
    const id = esc(j.id);
    return `<div class="recover-actions">
      ${j.raw.prompt_id ? `<button class="btn sm" data-check="${id}">重新核对</button>` : ""}
      <button class="btn sm is-ghost" data-release="${id}">停止核对</button></div>`;
  }
  const recovering = new Set();
  async function handleRecovery(button) {
    const id = button.dataset.check || button.dataset.release;
    const valid = () => DT.data.jobs.some(j => j.id === id && j.raw?.state === "unconfirmed");
    if (recovering.has(id)) return;
    if (!valid()) return DT.toast("任务状态已变化，请重新查看");
    recovering.add(id);
    try {
      if (button.dataset.release) {
        if (!await DT.confirm({title:"停止核对这次生成？", tone:"warn", risky:true,
          body:"已有版本会保留。停止后不会自动登记这次结果，依赖它的任务将被阻塞。此操作不会中断 ComfyUI 中的生成。",ok:"停止核对"})) return;
        if (!valid()) return DT.toast("任务状态已变化，请重新查看");
        await DT.api.release(id);
        DT.toast("已停止核对");
      } else {
        await DT.api.recheck(id);
        DT.toast("已请求核对原任务，不会重新生成");
      }
      DT.pop.close();
    } catch (err) { DT.toast(err.message); }
    finally {
      recovering.delete(id);
      await DT.sync.refreshJobs();
    }
  }

  const canStop = j => ["waiting","submitting","queued","running"].includes(j.raw?.state || j.state);
  async function cancelBatch(seriesId) {
    DT.pop.close();
    const live = DT.live;
    try {
      const jobs = live ? (await DT.api.jobs()).jobs : DT.data.jobs.map(j => ({
        id:j.id, board:j.series, state:j.raw?.state || j.state
      }));
      const scope = jobs.filter(j => j.board === seriesId && canStop(j));
      if (!scope.length) return DT.toast("本剧没有可中止的任务");
      const waiting = scope.filter(j => j.state === "waiting").length;
      const request = {board:seriesId,ids:scope.map(j=>j.id),include_active:true};
      if (!await DT.confirm({
        title:"中止本剧全部运行任务？",
        body:`提交或生成中 ${scope.length-waiting} 项，等待中 ${waiting} 项。保留已生成版本和待核对任务，不影响其他剧集。`,
        ok:"全部中止运行",danger:true
      })) return;
      if (live !== DT.live || S()?.id !== seriesId) return DT.toast("剧集已切换，请重新打开队列");
      if (!live) return DT.toast("预览模式，未中止实际任务");
      const result = await DT.api.cancelBatch(request);
      DT.toast(`已取消 ${result.cancelled} 项` + (result.skipped ? `，状态变化跳过 ${result.skipped} 项` : ""));
      await DT.sync.refreshJobs(true);
    } catch (err) { DT.toast(err.message); }
  }

  function queue(anchor) {
    const s = S();
    const icon = { running: "pi-spinner pi-spin", waiting: "pi-clock", failed: "pi-exclamation-triangle", blocked: "pi-ban", cancelled: "pi-times-circle", done: "pi-check-circle" };
    const body = h(`<div class="pop-body queue-pop"><div class="pop-title">任务队列</div><div class="q-list"></div>
      <div class="pop-acts"><button class="btn sm is-ghost" data-qcheckall hidden>全部核对</button><button class="btn sm is-ghost" data-qbatch>全部中止运行</button><button class="btn sm is-ghost" data-qclear="1">清除已结束</button></div></div>`);
    const checkable = j => j.series === s.id && j.raw?.state === "unconfirmed" && j.raw.prompt_id;
    const expanded = new Set();
    const measure = () => {
      for (const el of body.querySelectorAll(".qj-note")) {
        const toggle = el.nextElementSibling;
        if (toggle?.hasAttribute("data-detail")) toggle.hidden = !el.classList.contains("is-open") && el.scrollHeight <= el.clientHeight + 1;
      }
    };
    const draw = () => {
      const jobs = DT.data.jobs.filter((j) => j.series === s.id);
      body.querySelector("[data-qcheckall]").hidden = !jobs.some(checkable);
      body.querySelector("[data-qbatch]").disabled = !jobs.some(canStop);
      body.querySelector(".q-list").innerHTML = jobs.length ? jobs.map((j) => {
        const g = M.seg(s, j.seg), live = j.state === "running" && DT.live ? DT.sync.liveInfo(j.seg) : null;
        const note = live ? live.text : DT.desk.refineWait(s,j)||j.note;
        const act = j.raw?.state === "unconfirmed" ? `<span>${j.raw.prompt_id ? `<button class="icon-btn sm" data-check="${j.id}" aria-label="重新核对" data-tip="重新核对，不会重新生成"><i class="pi pi-search"></i></button>` : ""}<button class="icon-btn sm" data-release="${j.id}" aria-label="停止核对" data-tip="停止核对"><i class="pi pi-times"></i></button></span>`
          : j.state === "running" || j.state === "waiting" ? `<button class="icon-btn sm" data-qc="${j.id}" data-tip="取消"><i class="pi pi-times"></i></button>`
          : ["failed", "blocked", "cancelled"].includes(j.state) ? `<button class="icon-btn sm" data-qr="${j.id}" data-tip="按原配置重试"><i class="pi pi-refresh"></i></button>` : "<span></span>";
        const symbol = j.raw?.state === "unconfirmed" ? "pi-question-circle" : icon[j.state] || "pi-circle";
        const pending = j.raw?.state === "unconfirmed";
        const status = pending ? "待核对" : ({failed:"失败", blocked:"被阻塞", cancelled:"已取消"})[j.state];
        if(status){
          const reason = String(j.raw?.error || note || "").replace(/^待核对\s*·\s*/, "").trim();
          const failed = j.state === "failed", open = expanded.has(j.id);
          const detail = reason && reason !== status ? `<p class="qj-note t3${open?" is-open":""}">${esc(reason)}</p>` : "";
          return `<div class="qj qj-alert is-${pending?"unconfirmed":j.state}">
            <i class="pi ${symbol}"></i>
            <button class="qj-main" ${failed?`data-qerror="${esc(j.id)}"`:`data-qgo="${esc(j.seg)}"`} ${g||failed?"":"disabled"}>
              <b>${g?`${M.no(s,g)} `:""}${esc(j.label)}</b>
              <span class="t3">${esc(j.action)} · <strong>${status}</strong></span>
            </button>${act}${detail}
            ${failed?`<button class="qj-more" data-qerror="${esc(j.id)}">查看错误详情 ›</button>`:detail?`<button class="qj-more" data-detail="${esc(j.id)}" aria-expanded="${open}" ${open?"":"hidden"}>${open?"收起":"查看详情"}</button>`:""}
          </div>`;
        }
        return `<div class="qj is-${j.state}"><i class="pi ${symbol}"></i><button class="qj-main" data-qgo="${esc(j.seg)}" ${g?"":"disabled"}>
          <b>${g ? `${M.no(s,g)} ` : ""}${esc(j.label)}</b><span class="t3">${esc(j.action)}${note ? ` · ${esc(note)}` : ""}</span></button>${act}</div>`;
      }).join("") : `<p class="t3">队列是空的</p>`;
    };
    draw();
    body.addEventListener("click", async (e) => {
      const more=e.target.closest("[data-detail]");
      if(more){
        const id=more.dataset.detail, open=!expanded.has(id);
        if(open) expanded.add(id); else expanded.delete(id);
        more.previousElementSibling.classList.toggle("is-open",open);
        more.setAttribute("aria-expanded",String(open));
        more.textContent=open?"收起":"查看详情";
        DT.pop.reflow();
        return;
      }
      const check = e.target.closest("[data-qcheckall]");
      if (check) {
        if (!DT.live) return DT.toast("预览模式，未提交核对");
        const ids = DT.data.jobs.filter(checkable).map(j=>j.id);
        check.disabled = true;
        let count = 0;
        try {
          for (const id of ids) {
            if (!DT.live || S()?.id !== s.id) break;
            try { await DT.api.recheck(id); count++; } catch (err) { /* 状态可能已变化，继续其余任务 */ }
          }
          await DT.sync.refreshJobs(true);
          DT.toast(`已提交核对 ${count} 项` + (count < ids.length ? `，未提交 ${ids.length-count} 项` : ""));
        } catch (err) { DT.toast(err.message); }
        finally { check.disabled = false; }
        return;
      }
      if (e.target.closest("[data-qbatch]")) return cancelBatch(s.id);
      const failed=e.target.closest("[data-qerror]");
      if(failed) return jobError(failed.dataset.qerror);
      const c = e.target.closest("[data-qc]"), r = e.target.closest("[data-qr]"), go = e.target.closest("[data-qgo]");
      if (go && !go.disabled) { DT.pop.close(); return DT.desk.selectSeg(go.dataset.qgo); }
      const review = e.target.closest("[data-check],[data-release]");
      if (review) return handleRecovery(review);
      if (!DT.live) {
        if (c) { DT.data.jobs = DT.data.jobs.filter((j) => j.id !== c.dataset.qc); DT.pop.close(); DT.desk.renderQueue(); DT.toast("已取消"); }
        if (r) { DT.toast("预览模式，未提交任务"); return; }
        if (e.target.closest("[data-qclear]")) { DT.data.jobs = DT.data.jobs.filter((j) => j.series !== s.id || ["running", "waiting"].includes(j.state)); DT.pop.close(); DT.desk.renderQueue(); }
        return;
      }
      if (c) { try { await DT.api.cancel(c.dataset.qc); } catch (err) { DT.toast(err.message); } }
      if (r) await DT.sync.retryJob(r.dataset.qr);
      if (e.target.closest("[data-qclear]")) { try { await DT.api.clearJobs(s.id); } catch (err) { DT.toast(err.message); } }
      await DT.sync.refreshJobs(true);
      draw(); DT.pop.reflow();
    });
    const pop = DT.pop.open(anchor, body, { side: "bottom", align: "end", find: () => $("#desk .queue") });
    if(pop){
      pop._redraw=()=>{draw();measure()};
      const observer=new ResizeObserver(()=>{if(!body.isConnected)observer.disconnect();else measure()});
      observer.observe(body);
      measure();
    }
  }

  // ---------- series settings ----------
  function seriesSettings(tab = "general") {
    const s = S();
    const body = h(`<div class="settings"><nav class="seg st-tabs">
      <button data-t="general">常规</button><button data-t="lora">LoRA</button><button data-t="defaults">生成设置</button><button data-t="context">接续</button><button data-t="appearance">外观</button></nav><div class="st-body"></div></div>`);
    const lookup=id=>DT.data.workflows.find(w=>w.id===id&&!w.error);
    const options=[
      ["release_text_encoder","二采前卸载文本编码器","可降低内存和显存占用，下次生成可能需要重新加载模型。"],
      ["keep_video_refs","二采保留参考视频","保留动作细节。关闭可节省显存，同时移除视频附带的音频参考。"],
      ["skipDraftDecode","跳过一采草稿解码","仅直接出双采精修时生效，不输出草稿视频和对比预览。"]
    ];
    const policies = [
      ["each","每段清理","按工作流清理显存，下一段可能需要重新加载模型。"],
      ["idle","队列结束","连续生成时保留模型。最后一项成功且两边队列都空闲时，请求 ComfyUI 卸载模型。"],
      ["keep","不主动清理","跳过工作流末尾的清理，显存仍由 ComfyUI 按需管理。"]
    ];
    function cleanupHtml(wf) {
      if (!wf?.cleanup) return s.defaults.cleanup ? '<p class="t3">当前工作流无法识别清理节点，请恢复默认。</p>' : "";
      const current = policies.find(([id])=>id===s.defaults.cleanup) || policies[0];
      return `<div class="perf-row cleanup-row"><b>生成后显存清理</b>
        <div class="seg" role="group" aria-label="生成后显存清理">${policies.map(([id,label])=>
          `<button type="button" data-cleanup="${id}" aria-pressed="${id===current[0]}">${label}</button>`).join("")}</div>
        <p class="t3" aria-live="polite">${current[2]}</p></div>`;
    }
    function performanceHtml(){
      const wf=lookup(s.workflow);
      const rows=options.map(([key,label,help])=>{
        const p=M.performance(s,wf,key);
        if(!p)return "";
        return `<div class="perf-row"><div><b>${label}</b> <small class="t3">${p.custom?"剧集自定":key==="skipDraftDecode"?"默认":"跟随工作流"}</small>
          <p class="t3">${help}</p></div><label class="switch"><input type="checkbox" aria-label="${label}" data-perf="${key}"${p.value?" checked":""}><i></i></label></div>`;
      }).join("");
      const cleanup=cleanupHtml(wf);
      return rows||cleanup?`<section class="perf-group"><header><b>性能优化</b><button class="btn sm is-ghost" data-perf-reset ${s.defaults.cleanup||options.some(([k])=>M.performance(s,wf,k)?.custom)?"":"disabled"}>恢复默认</button></header>${rows}${cleanup}</section>`:"";
    }
    function updatePerformance(target){
      const key=target.dataset.perf;
      const policy=target.dataset.cleanup;
      if(policy && (!lookup(s.workflow)?.cleanup || policy===(s.defaults.cleanup||"each")))return;
      DT.history.push(key||policy?"修改剧集性能设置":"恢复性能默认值");
      if(!key){
        if(policy && policy!=="each")s.defaults.cleanup=policy;
        else delete s.defaults.cleanup;
      }
      if(!policy)for(const [k] of options){
        const p=M.performance(s,lookup(s.workflow),k);
        if(!p||(key&&key!==k))continue;
        if(!key||target.checked===p.fallback)delete s.defaults[k];
        else s.defaults[k]=target.checked;
      }
      DT.sync.touch();DT.desk.render();
      const group=body.querySelector(".perf-group");
      group.outerHTML=performanceHtml();
      body.querySelector(policy?`[data-cleanup="${policy}"]`:key?'[data-perf="'+key+'"]':"[data-perf],[data-cleanup]")?.focus({preventScroll:true});
    }
    const details=w=>w.baseModel?.supported?"默认模型 · "+esc(w.baseModel.default):"基础模型由工作流指定";
    async function switchWorkflow(w){
      if(!w||!body.isConnected||S()!==s)return;
      const before=s.workflow;
      if(before===w.id){draw("general");DT.desk.render();return;}
      const affected=[s.defaults,...M.segments(s)].filter(v=>v.baseModel&&!w.baseModel?.supported);
      const incompatible=[s.defaults,...M.segments(s)].filter(v=>v.keep_video_refs!=null&&!w.performance?.keep_video_refs);
      const dropRelease=s.defaults.release_text_encoder!=null&&!w.performance?.release_text_encoder;
      const dropCleanup=s.defaults.cleanup&&!w.cleanup;
      const dropRef=s.rules?.ref_size&&(w.noRefs||Object.keys(s.rules.ref_size).some(k=>w.refSize?.[k]===null));
      const dropSteps=s.rules?.steps&&!M.stepDefaults(w);
      const issues=[dropSteps&&"新工作流不支持采样步数设置，将关闭全剧步数覆盖",dropRef&&"新工作流不支持当前参考图覆盖，将关闭全剧参考图覆盖",dropCleanup&&"将恢复新工作流原有的清理方式",(incompatible.length||dropRelease)&&"将清除新工作流不支持的二采性能覆盖",affected.length&&("将清除不适用的模型设置："+affected.map(v=>v===s.defaults?"剧集默认":"第 "+M.no(s,v)+" 段").join("、")),w.noLora&&"不支持辅助 LoRA",w.noRefs&&"无参考素材入口",w.canContinue===false&&"不支持接续",...(Array.isArray(w.warnings)?w.warnings:[])].filter(Boolean);
      const ok=await DT.confirm({title:"切换本剧工作流？",body:esc(lookup(before)?.name||"未选择")+" → <strong>"+esc(w.name)+"</strong><br>"+details(w)+"<br><br>"+esc(issues.join(" · ")||"请确认本机模型、LoRA 和接续设置兼容。")+"<br>仅用于后续生成，已有版本与已排队任务保持原样。",ok:"切换工作流",icon:"pi-sitemap",tone:"warn"});
      if(!body.isConnected||S()!==s)return;
      if(ok && s.workflow===before && lookup(w.id)===w){
        DT.history.push("切换工作流 API");affected.forEach(v=>delete v.baseModel);
        incompatible.forEach(v=>delete v.keep_video_refs);
        if(dropSteps)delete s.rules.steps;
        if(dropRef)delete s.rules.ref_size;
        if(dropCleanup)delete s.defaults.cleanup;
        if(dropRelease)delete s.defaults.release_text_encoder;
        s.workflow=w.id;DT.sync.touch();DT.desk.render();
      }else if(ok)DT.toast("工作流已变化，请重新选择");
      draw("general");body.querySelector('[data-s="workflow"]')?.focus();
    }
    const projects = [...new Set([s.project, ...DT.data.projects])];
    const draw = (t) => {
      if (tab !== t) body.querySelector(".st-body").scrollTop = 0;
      tab = t;
      body.querySelectorAll("[data-t]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.t === t));
      const el = body.querySelector(".st-body");
      if (t === "appearance") el.replaceChildren(DT.appearance.panel());
      if (t === "context"){
        const off=M.relationPlan(s,false),on=M.relationPlan(s,true);
        el.innerHTML='<div class="row"><span>全剧生成方式</span><div class="motion-switch" role="group" aria-label="全剧生成方式">'+
          [off,on].map((p,i)=>'<button class="btn" data-chain-all="'+i+'" '+(!p.changes.length?'disabled aria-pressed="'+String(!i||!!off.changes.length)+'"':'aria-pressed="false"')+'>'+["独立生成","依次接续"][i]+'</button>').join("")+'</div></div>'+
          '<p class="form-note t3">当前为'+(!off.changes.length?"独立生成":!on.changes.length?"依次接续":"自定义接续")+"。依次接续将跨场、跨幕连接，首段独立。</p>"+DT.editor.contextHtml(s);
      }
      if (t === "general") el.innerHTML = `<div class="form">
        <label class="row"><span>剧名</span><input class="field" data-s="title" value="${esc(s.title)}" maxlength="80"></label>
        <label class="row"><span>Clip Bin 项目</span><select class="field" data-s="project">${projects.map((p) => `<option${p === s.project ? " selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
        <div class="row"><span>参考素材项目</span><button class="btn ref-project-trigger" data-ref-project aria-label="选择参考素材项目"><i class="pi pi-images"></i><span>${esc(s.refProject || s.project)}</span><i class="pi pi-angle-right"></i></button></div>
        <div class="row"><span>素材库</span><button class="btn" data-manage-library><i class="pi pi-folder-open"></i>整理素材库<span class="t3">${DT.reference.summary()}</span></button></div>
        <section class="wf-choice"><div class="row"><span>工作流 API</span><div class="row-in"><select class="field" aria-label="工作流 API" data-s="workflow">${s.workflow && !lookup(s.workflow) ? `<option value="" selected>（不可用，请重新选择）</option>` : !s.workflow ? `<option value="" selected>（未选择）</option>` : ""}${DT.data.workflows.filter((w) => !w.error).map((w) => `<option value="${esc(w.id)}"${w.id === s.workflow ? " selected" : ""}>${esc(w.name)}</option>`).join("")}</select>
          <button class="btn sm" data-imp="1">导入 API…</button></div></div>
        ${DT.editor.modelField(s,null)}
        <p>默认用于本剧新生成的片段。已单独设置的段落不受影响。</p></section>
        ${performanceHtml()}
        <p class="t3 form-note">换了 Clip Bin 项目或工作流 API 只影响之后的生成，已经生成的卡不受影响。参考素材项目决定素材池里显示哪个项目的图片、音频和视频，段落里已经选好的素材不会丢。</p>
        <label class="row"><span>换正片时</span><label class="switch"><input type="checkbox" data-s="autoRegen" ${DT.data.prefs.autoRegen ? "checked" : ""}><i></i>总是重新生成后续，不再询问</label></label></div>`;
      if (t === "lora") {
        // Turbo LoRA first (one file, both passes), then the per-pass global lists (§5.11).
        const wf = DT.data.workflows.find((w) => w.id === s.workflow), def = wf && wf.turbo, cur = turboOf(s);
        const turbo = def ? `<div class="st-group"><div class="st-gh"><b>Turbo LoRA</b><span class="t3">一采二采共用 · 默认取自工作流 API</span>
            ${turboChanged(s) ? `<button class="btn is-ghost sm" data-turbo-reset="1">恢复工作流默认</button>` : ""}</div>
          <div class="st-turbo"><button class="field lora-search" data-search-pass="turbo" title="${esc(cur.lora)}"><i class="pi pi-search"></i> ${esc(M.loraName(cur.lora))}</button>
            <label class="st-num"><span class="t3">强度</span><input class="field" type="number" min="0" max="2" step="0.05" value="${(+cur.strength).toFixed(2)}" data-turbo="strength" aria-label="Turbo LoRA 强度"></label></div></div>`
          : `<div class="st-group is-off"><div class="st-gh"><b>Turbo LoRA</b></div><p class="t3">这个工作流 API 没有 Turbo LoRA 节点。</p></div>`;
        const none = wf && wf.noLora;
        const line = (pass, name) => `<div class="st-group"><div class="st-gh"><b>${name}</b><span class="t3">${s.globalLoras[pass].length ? `${s.globalLoras[pass].length} 个` : "没有"}</span></div>
          ${s.globalLoras[pass].map((l, i) => `<div class="st-lrow${DT.data.loras.length && !DT.data.loras.includes(l.lora) ? " is-missing" : ""}"><button class="lora-search" data-search-pass="${pass}:${i}" title="${esc(l.lora)}">${esc(M.loraName(l.lora))} <i class="pi pi-angle-down"></i></button>
          ${DT.editor.weightFields(l,pass,i,true)}
          <button class="icon-btn sm" data-glrm="${pass}:${i}" data-tip="移除"><i class="pi pi-times"></i></button></div>`).join("")}
          <button class="btn sm st-add" data-search-pass="${pass}"><i class="pi pi-search"></i> 搜索添加 LoRA</button></div>`;
        el.innerHTML = `${turbo}${none ? `<p class="t3 st-note">这个工作流 API 没有“一采lora”“二采lora”加载器，不能挂辅助 LoRA。</p>`
          : `<p class="t3 st-note">全局 LoRA 应用于每一段。<br>拖动滑块可在 -2～2 之间调节权重，每次变化 0.05。点击右侧数值框可直接输入 <span class="lr-hint">-10～10</span>，用方向键可微调 0.01。</p><div class="st-pair">${line("first", "一采")}${line("second", "二采")}</div>`}`;
      }
      if (t === "defaults") {
        el.replaceChildren(DT.editor.picturePanel(s, null));
      }
    };
    body.addEventListener("click", (e) => {
      const t = e.target.closest("[data-t]"); if (t) return draw(t.dataset.t);
      if(e.target.closest("[data-cleanup]"))return updatePerformance(e.target.closest("[data-cleanup]"));
      if(e.target.closest("[data-perf-reset]"))return updatePerformance(e.target.closest("[data-perf-reset]"));
      const link=e.target.closest("[data-chain-all]");
      if(link)return DT.desk.changeLinks(s,link.dataset.chainAll==="1",null,"全剧",settingsDialog);
      if (e.target.closest("[data-manage-library]")) return DT.reference.manage(s, null, () => {
        const count = body.querySelector("[data-manage-library] .t3");
        if (count) count.textContent = DT.reference.summary();
      });
      if (e.target.closest("[data-ref-project]")) return DT.reference.open({ current: s.refProject || s.project, pick: async (name, loaded) => {
        if (name === (s.refProject || s.project)) return;
        if (DT.live) await DT.sync.loadLibrary(name, s, loaded);
        s.refProject = name;
        draw("general"); DT.desk.render(); DT.sync.touch();
        body.querySelector("[data-ref-project]")?.focus();
      } });
      const mb=e.target.closest("[data-model-pick]");
      if(mb)return DT.editor.pickModel(mb,s,null,()=>{draw("general");DT.editor.render();body.querySelector("[data-model-pick]")?.focus()});
      if (e.target.closest("[data-imp]")) return importWorkflow(w=>setTimeout(()=>switchWorkflow(w),0));
      const anchor = e.target.closest("[data-search-pass]");
      if (anchor) {
        const key = anchor.dataset.searchPass, [pass, index] = key.split(":");
        const find = () => body.querySelector(`[data-search-pass="${key}"]`);
        if (pass === "turbo") {
          const def = DT.data.workflows.find(w => w.id === s.workflow)?.turbo, cur = turboOf(s);
          if (!def || !cur) return;
          const files = [...new Set([def.lora, ...DT.data.turbos, cur.lora].filter(Boolean))];
          return DT.editor.pickLora(anchor, files, [cur], file => {
            DT.history.push("修改 Turbo LoRA");
            s.turbo = { ...cur, lora: file };
            if (!turboChanged(s)) delete s.turbo;
            draw("lora"); DT.desk.render();
          }, find);
        }
        const rows = s.globalLoras[pass];
        return DT.editor.pickLora(anchor, DT.data.loras, rows, file => {
          DT.history.push(index == null ? "添加全局 LoRA" : "替换全局 LoRA");
          if (index == null) rows.push({ lora: file, strength: 1 });
          else rows[index].lora = file;
          draw("lora"); DT.desk.refresh();
        }, find);
      }
      const rm = e.target.closest("[data-glrm]"); if (rm) { DT.history.push("移除全局 LoRA"); const [p, i] = rm.dataset.glrm.split(":"); s.globalLoras[p].splice(+i, 1); draw("lora"); DT.desk.refresh(); }
      if (e.target.closest("[data-turbo-reset]")) { DT.history.push("恢复 Turbo LoRA"); delete s.turbo; draw("lora"); DT.desk.render(); }
    });
    body.addEventListener("change", async (e) => {
      const t = e.target;
      if (t.dataset.context) {
        DT.history.push("修改剧集接续"); DT.editor.setContext(s.defaults, t);
        DT.editor.refreshContext(body, s); DT.desk.refresh(); return;
      }
      if(t.dataset.s==="workflow"){
        const next=lookup(t.value);t.value=lookup(s.workflow)?.id||"";
        if(next)return switchWorkflow(next);
        return;
      }
      if (t.dataset.s === "autoRegen") DT.data.prefs.autoRegen = t.checked;
      else if(t.dataset.perf)return updatePerformance(t);
      else if (t.dataset.s === "title") { const v = t.value.trim(); if (v) { DT.history.push("修改剧名"); s.title = v; DT.desk.render(); } else t.value = s.title; }
      else if (t.dataset.s === "project") {
        DT.history.push("修改 Clip Bin 项目"); s.project = t.value;
        DT.toast("之后的生成会存进这个 Clip Bin 项目");
      } else if (t.dataset.s) { DT.history.push("修改剧集设置"); s[t.dataset.s] = t.value; DT.desk.render(); }
      if (t.dataset.turbo) {
        DT.history.push("修改 Turbo LoRA");
        const v = turboOf(s); s.turbo = { ...v, [t.dataset.turbo]: t.dataset.turbo === "strength" ? Math.round(clamp(+t.value || 0, 0, 2) * 100) / 100 : t.value };
        if (!turboChanged(s)) delete s.turbo;
        draw("lora"); DT.desk.render();
      }
    });
    draw(tab);
    const settingsDialog=DT.dialog.open({ resize:"settings", title: "剧集设置", sub: s.title, body, width: 820, cls: "series-settings",
      returnFocus: () => $("#desk .tb-gear"),
      buttons: [{ label: "完成", kind: "primary", default: true }], onClose: () => DT.desk.render() });
  }

  // ---------- import workflow API (§5.14) ----------
  // The backend is the judge: it recognises the slots, clears leftovers and refuses what it cannot drive.
  const SLOT_NAMES = [["prompt", "提示词", true], ["settings", "生成设置", true], ["picker", "片段选择", true], ["saver", "片段保存", true],
    ["refs", "参考素材"], ["turbo", "Turbo LoRA"], ["first_loras", "一采 LoRA"], ["second_loras", "二采 LoRA"], ["steps", "步数"], ["seeds", "种子"], ["preview", "实时预览"]];
  function importWorkflow(done, file) {
    const body = h(`<div class="imp">
      <label class="drop-zone"><input type="file" accept=".json,application/json" hidden><i class="pi pi-upload"></i><span>拖入 API 格式的 JSON，或点击选择文件</span></label>
      <div class="imp-result" hidden></div></div>`);
    const res = body.querySelector(".imp-result"), zone = body.querySelector(".drop-zone");
    let graph = null, setOk = () => {};
    const found = (j) => {
      const types = Object.values(j).map((n) => n && n.class_type), titles = Object.values(j).map((n) => String(n?._meta?.title || "").trim().toLowerCase());
      const has = (x) => types.includes(x);
      return { prompt: has("AmiaomiaoH3_Prompt"), settings: has("AmiaomiaoH3_GenerationSettings"),
        picker: has("AmiaomiaoH3_MiniMaxClipStagePickerMotionV2") || has("AmiaomiaoH3_MiniMaxClipStagePicker"), saver: has("AmiaomiaoH3_MiniMaxClipStageSaver"),
        refs: has("AmiaomiaoH3_ReferenceHub"), turbo: Object.values(j).some((n) => n?.class_type === "LoraLoaderModelOnly" && (/加速/.test(n._meta?.title || "") || /turbo/i.test(n.inputs?.lora_name || ""))),
        first_loras: titles.includes("一采lora"), second_loras: titles.includes("二采lora"), steps: has("AmiaomiaoH3_TwoPassSigmas"), seeds: has("RandomNoise"), preview: has("ModelPreviewOverrideKJ") };
    };
    const read = async (f) => {
      zone.classList.add("is-busy");
      let j = null, err = null;
      try { j = JSON.parse(await f.text()); } catch { err = "这个文件不是有效的 JSON。"; }
      zone.classList.remove("is-busy");
      if (!err && (!j || typeof j !== "object" || Array.isArray(j))) err = "这个文件不是工作流。";
      if (!err && (j.nodes || j.links)) err = "这是画布格式的工作流。请在 ComfyUI 里打开它，用菜单“工作流 → 导出 (API)”重新导出。";
      const ok = !err ? found(j) : {};
      const missing = SLOT_NAMES.filter(([k, , req]) => req && !ok[k]).map(([, n]) => n);
      if (!err && missing.length) err = `缺少必需的节点：${missing.join("、")}。导演台需要这些节点才能提交。`;
      res.hidden = false;
      if (err) { graph = null; res.innerHTML = `<p class="warn"><i class="pi pi-exclamation-triangle"></i>${esc(err)}</p>`; setOk(false); return; }
      graph = j;
      const name = f.name.replace(/\.json$/i, "").replace(/[^\p{L}\p{N}_\- .·]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "工作流";
      res.innerHTML = `<div class="slots">${SLOT_NAMES.map(([k, n, req]) => `<span class="slot${ok[k] ? " is-ok" : req ? " is-bad" : " is-off"}"><i class="pi ${ok[k] ? "pi-check" : "pi-minus"}"></i>${n}</span>`).join("")}</div>
        <p class="t3">${SLOT_NAMES.some(([k, , req]) => !req && !ok[k]) ? "没有的可选节点，对应功能会隐藏。" : "所有插槽都识别到了。"}导出时残留的提示词、参考素材和 LoRA 会被清空。</p>
        <label class="row"><span>名称</span><input class="field" name="wfname" value="${esc(name)}" maxlength="60"></label>`;
      setOk(true);
      setTimeout(() => res.querySelector("[name=wfname]")?.select(), 20);
    };
    zone.querySelector("input").addEventListener("change", (e) => e.target.files[0] && read(e.target.files[0]));
    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("is-over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("is-over"));
    zone.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("is-over"); const f = e.dataTransfer.files[0]; if (f) read(f); });
    const d = DT.dialog.open({ title: "导入工作流 API", body, width: 520, buttons: [
      { label: "保存", kind: "primary", default: true, disabled: true, run: (close) => {
        if (!graph) return false;
        const name = res.querySelector("[name=wfname]").value.trim() || "工作流";
        if (!DT.live) {
          const nodes=Object.values(graph).filter(n=>n?.class_type==="AmiaomiaoH3_TwoPassSigmas");
          const steps=nodes.length===1?["first_steps","second_steps"].map(k=>nodes[0].inputs?.[k]):null;
          const w = { id: DT.u.uid("w"), name, imported: Date.now(), slots: { required: 4, optional: 7 }, steps, noSteps:!M.stepDefaults({steps}), noLora: false };
          if(w.noSteps)w.steps=null;
          DT.data.workflows.unshift(w); DT.toast(`已导入：${w.name}`); done?.(w); return true;
        }
        const btn = d.el.querySelector(".dlg-foot .is-primary"); btn.disabled = true;
        const taken = DT.data.workflows.find((w) => w.name.toLowerCase() === name.toLowerCase());
        const go = (async () => {
          if (taken && !await DT.confirm({ title: `替换“${taken.name}”？`, body: "已经有同名的工作流 API。替换后，用它的剧集之后都按新导入的这份生成。请确认基础模型、LoRA 和接续兼容。已有版本和排队任务保持原样。", ok: "替换", icon: "pi-sitemap", tone: "warn" })) { btn.disabled = false; return; }
          try {
            const r = await DT.api.saveTemplate(taken ? taken.id : name, graph);
            const w = DT.sync.wfFrom({ ...r, saved_at: r.saved_at || Date.now() / 1000 });
            DT.data.workflows = [w, ...DT.data.workflows.filter((x) => x.id !== w.id)];
            DT.toast(`已导入：${w.name}`); close(true); done?.(w);
          } catch (e) {
            btn.disabled = false;
            res.insertAdjacentHTML("afterbegin", `<p class="warn"><i class="pi pi-exclamation-triangle"></i>${esc(e.message)}</p>`);
          }
        })();
        void go;
        return false;
      } },
      { label: "取消" },
    ] });
    setOk = (v) => { d.el.querySelector(".dlg-foot .is-primary").disabled = !v; };
    if (file) read(file);
  }

  function workflowMenu(id, after) {
    const w = DT.data.workflows.find((x) => x.id === id), users = DT.sync.books().filter((b) => b.workflow === id);
    return [
      { label: "重命名", icon: "pi-pencil", kbd: "F2", disabled: !!w.error, run: () => {
        const el = document.querySelector(`[data-wf="${CSS.escape(id)}"] .wf-name`); if (!el) return;
        const input = DT.u.h(`<input class="field sh-rename" value="${DT.u.esc(w.name)}" aria-label="工作流 API 名称" maxlength="60">`);
        el.replaceWith(input); input.focus(); input.select();
        let fin = false;
        const done = async (save) => {
          if (fin) return; fin = true;
          const v = input.value.trim();
          if (save && v && v !== w.name) {
            if (!DT.live) w.name = v;
            else try { const r = await DT.api.renameTemplate(id, v); w.name = r.name; DT.toast("已重命名"); } catch (e) { DT.toast(e.message); }
          }
          after();
        };
        input.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); });
        input.addEventListener("blur", () => done(true));
      } },
      { label: "用新导出的 JSON 替换…", icon: "pi-upload", run: () => importWorkflow(after) },
      "-",
      { label: "删除", icon: "pi-trash", danger: true, run: async () => {
        const ok = await DT.confirm({ title: `删除“${w.name}”？`, body: users.length ? `有 ${users.length} 部剧集在用它，删除后需要在剧集设置里为它们重新选择工作流 API。` : "没有剧集在用它。", ok: "删除", danger: true });
        if (!ok) return;
        if (DT.live) {
          try { await DT.api.deleteTemplate(id, true); await DT.sync.loadShelf(); } catch (e) { DT.toast(e.message); return; }
        }
        DT.data.workflows = DT.data.workflows.filter((x) => x !== w); after(); DT.toast("已删除");
      } },
    ];
  }
  function shortcuts() {
    // Organized by context, as in plan §7.3.
    const groups = [
      ["生成", [["Ctrl+Enter", "出草稿"], ["Ctrl+Shift+Enter", "直接出精修"], ["Alt+D", "新版本"], ["Ctrl+Alt+Enter", "全部生成"]]],
      ["提示词", [["Ctrl+D", "添加 / 取消对白结构"], ["@", "引用素材"], ["#", "插入对白"]]],
      ["编排", [["Alt+N", "新建段"], ["Alt+L", "切换接续"], ["F2", "重命名"], ["Delete", "删除所选"], ["Ctrl+Z / Ctrl+Y", "撤销 / 重做"]]],
      ["导航", [["Alt+1 / 2", "编排 / 总览"], ["Alt+3", "素材中心"], ["Alt+[ / ]", "段落栏 / 检查器"], ["Alt+,", "剧集设置"], ["↑ / ↓", "切换段落"], ["Enter", "展开牌堆"], ["Ctrl+F", "搜索"], ["Shift+F10", "右键菜单"], ["Ctrl+/", "打开快捷键一览"], ["Esc", "关闭 / 返回"]]],
      ["播放器", [["Space", "播放 / 暂停"], [", / .", "上一帧 / 下一帧"], ["← / →", "后退 / 前进 1 秒"], ["S", "截帧"]]],
    ];
    const kbd = (k) => k.split(" / ").map((x) => x.split("+").map((y) => `<kbd class="key">${esc(y)}</kbd>`).join("<i>+</i>")).join("<i>/</i>");
    // 最近快捷键 (plan §11): opt-in toggle + this session's last 8 (nothing stored besides the on/off choice).
    const RK = DT.recentKeys;
    const recentHtml = () => {
      const rows = RK?.list() || [];
      return `<section class="keys-recent"><div class="keys-recent-h"><h4>最近使用</h4>
        <label class="switch sm"><input type="checkbox" data-recent-on${RK?.isOn() ? " checked" : ""}><i></i>在编排区底部显示</label></div>
        ${!RK?.isOn() ? `<p class="t3">已关闭</p>`
          : rows.length ? rows.map((r) => `<div class="key-row"><span>${esc(r.label)}${r.n > 1 ? ` <span class="t3">×${r.n}</span>` : ""}</span><span class="key-k">${kbd(r.combo)}</span></div>`).join("")
          : `<p class="t3">还没有记录</p>`}</section>`;
    };
    const dlg = DT.dialog.open({ resize:"keys",title: "快捷键", sub:"阿喵喵导演台", width: 640, body: `<div class="keys">${recentHtml()}${groups.map(([name, rows]) => `<section><h4>${name}</h4>${rows.map(([k, v]) => `<div class="key-row"><span>${v}</span><span class="key-k">${kbd(k)}</span></div>`).join("")}</section>`).join("")}</div>` });
    dlg.body.addEventListener("change", (e) => {
      if (!e.target.matches("[data-recent-on]")) return;
      RK?.setOn(e.target.checked);
      dlg.body.querySelector(".keys-recent").outerHTML = recentHtml();
    });
  }

  // Turbo LoRA: the workflow API default unless the series overrides it.
  function turboOf(s) {
    const wf = DT.data.workflows.find((w) => w.id === s.workflow), def = wf && wf.turbo;
    return def ? { ...def, ...(s.turbo || {}) } : null;
  }
  function turboChanged(s) {
    const wf = DT.data.workflows.find((w) => w.id === s.workflow), def = wf && wf.turbo, cur = turboOf(s);
    return !!(def && cur && (cur.lora !== def.lora || cur.strength !== def.strength));
  }

  function adoptHistory(c) {
    const s=S(), path=[], seen=new Set();
    for(let v=M.card(s,c.id);v;v=v.parent?M.card(s,v.parent):null){
      if(seen.has(v.seg)||!validTake(v)) return DT.toast("所需版本不可用");
      seen.add(v.seg); path.unshift(v);
    }
    if(!path.length||path[0].parent) return DT.toast("找不到原接续版本");
    confirmRoute(s,path,path.at(-1),false);
  }
  DT.views = { cancelBatch, canStop, adoptHistory, handleRecovery, recoveryActions, jobError, open, close, preview, queue, seriesSettings, importWorkflow, workflowMenu, shortcuts, turboOf, turboChanged, current: () => viewName, refreshBoard: () => viewName === "board" && overview($("#fullview")) };
})();
