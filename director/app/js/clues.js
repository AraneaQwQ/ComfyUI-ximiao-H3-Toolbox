(function(){
  const cache=new Map(), {esc,img}=DT.u;
  let busy=false;
  const key=(s,c)=>JSON.stringify([s.id,c.id,c.revision]);
  async function proxy(s,c){
    const k=key(s,c);
    if(cache.has(k))return cache.get(k);
    if(busy)throw Error("已有预览正在解码");
    busy=true;
    try{
      const blob=await DT.api.tinyPreview(s.id,c.id);
      const url=URL.createObjectURL(blob);
      cache.set(k,url);
      if(cache.size>8){
        const oldest=cache.keys().next().value;
        URL.revokeObjectURL(cache.get(oldest));cache.delete(oldest);
      }
      return url;
    }finally{busy=false}
  }
  async function quick(s,c){
    if(busy)return DT.toast("正在解码，请稍候");
    DT.toast("正在生成轻量预览，首次可能需要约 20 秒",{ms:60000});
    try{
      const url=await proxy(s,c);
      DT.toast.clear();
      if(DT.model.series()===s && s.ui.seg===c.seg && document.querySelector("#insp")?.dataset.card===c.id)
        DT.player.quickLook({title:"来源草稿 · 轻量预览",sub:"静音，仅供参考",src:url,context:{stage:"draft"}});
    }catch(e){DT.toast(e.message)}
  }
  function open(s,preview){
    const M=DT.model, shots=M.segments(s), byId=new Map(), nodes=[];
    const rows=shots.map((g,i)=>{
      const row=s.cards.filter(c=>c.seg===g.id&&!c.virtual&&!c.pending&&!c.missing&&c.stage!=="failed")
        .map(c=>({c,i,v:M.takeNo(s,c),kids:[],idx:nodes.length}));
      row.sort((a,b)=>a.v-b.v);
      for(const n of row){n.idx=nodes.length;nodes.push(n);byId.set(n.c.id,n)}
      return row;
    });
    if(!nodes.length)return DT.toast("还没有可查看的版本");
    for(const n of nodes){
      const p=byId.get(n.c.parent);
      if(p&&p.i<n.i){n.parent=p;p.kids.push(n)}
    }
    // Independent sequences reuse lanes once the earlier sequence ends.
    const lanes=[];
    function place(n,start){
      if(!n.kids.length){
        let x=start;
        while(lanes[x]>=n.root)x++;
        lanes[x]=n.i;n.col=x;return x+1;
      }
      for(const child of n.kids){child.root=n.root;start=place(child,start)}
      n.col=(n.kids[0].col+n.kids.at(-1).col)/2;
      return start;
    }
    for(const n of nodes)if(!n.parent){n.root=n.i;place(n,0)}
    const initial=shots.map(g=>byId.get(g.cover)),undo=[];
    let picks=initial.slice(),active=picks[shots.findIndex(g=>g.id===s.ui.seg)]||picks.find(Boolean)||nodes[0];
    const root=document.createElement("dialog");
    root.className="clue51";
    root.innerHTML=`<header><strong>线索板</strong><span>${rows.length} 段 · ${nodes.length} 版</span>
      <button data-fit>适应窗口</button><button data-home>定位选片</button>
      <input aria-label="画布缩放" type="range" min="10" max="240"><output></output>
      <button data-undo>撤销</button><button data-film class="btn is-primary">成片预览</button><button data-close aria-label="关闭">✕</button></header>
      <div class="cl-main"><div class="cl-view"><div class="cl-map"></div></div><aside></aside></div>
      <footer>仅用于本次成片预览和导出，不改剧集正片。<button data-issues></button></footer>
      <dialog><header><strong></strong><button data-back>关闭</button></header><video controls playsinline></video></dialog>`;
    const $=q=>root.querySelector(q),view=$(".cl-view"),map=$(".cl-map"),side=$("aside"),big=$("dialog"),full=$("dialog video");
    const W=140+lanes.length*130,H=rows.length*124+18;
    map.style.width=W+"px";map.style.height=H+"px";
    const art=n=>img(n.c)?`<img draggable="false" loading="lazy" src="${esc(img(n.c))}" alt="">`:"";
    const title=n=>`第 ${n.i+1} 段 · V${n.v}`;
    const eligible=n=>!!n.c.video&&(n.c.id===shots[n.i].cover||n.c.stage==="final"&&!n.c.single);
    const source=n=>n.c.video||(n.c.stage==="draft"&&cache.get(key(s,n.c)));
    const x=n=>142+n.col*130,y=n=>16+n.i*124;
    map.innerHTML=`<svg width="${W}" height="${H}"></svg>`+shots.map((g,i)=>`<div class="cl-row" style="top:${24+i*124}px">第 ${i+1} 段 · ${g.seconds}s<br><b>${esc(M.segmentTitle(g)||"未命名")}</b>${rows[i].length?"":"<br>暂无版本"}</div>`).join("")+
      nodes.map(n=>`<div class="cl-tile" data-n="${n.idx}" style="left:${x(n)}px;top:${y(n)}px">
      <button class="cl-card" aria-label="${title(n)}"><span>${art(n)}</span>V${n.v}</button>
      <button class="cl-pick"></button></div>`).join("");
    const tiles=[...map.querySelectorAll(".cl-tile")];
    let breaks=[],scale=1,drag,hoverTimer,lineTimer;
    const peek=document.createElement("video");
    peek.muted=true;peek.loop=true;peek.playsInline=true;
    function stop(){
      clearTimeout(hoverTimer);
      if(peek.isConnected){peek.pause();peek.remove();peek.removeAttribute("src");peek.load()}
    }
    function wire(a,b,cls){
      const X=x(a)+55,Y=y(a)+90,U=x(b)+55,V=y(b);
      return `<path class="${cls}" data-edge="${b.idx}" d="M${X} ${Y} C${X} ${Y+23} ${U} ${V-23} ${U} ${V}"/>`;
    }
    function update(){
      const picked=new Map(shots.map((g,i)=>[g.id,picks[i]]));
      breaks=picks.filter(n=>{
        if(!n)return false;
        const after=shots[n.i].after, prior=picked.get(after);
        return !!after&&!prior || (n.c.parent||null)!==(prior?.c.id||null);
      });
      const edges=[];
      for(const n of nodes){
        const chosen=picks[n.i]===n,t=tiles[n.idx],btn=t.lastElementChild;
        t.classList.toggle("chosen",chosen);
        btn.textContent=chosen?"✓ 已选":eligible(n)?"选入成片":n.c.stage==="draft"?"草稿":"仅查看";
        btn.disabled=chosen||!eligible(n);
        if(n.parent)edges.push(wire(n.parent,n,chosen&&picks[n.parent.i]===n.parent?"used":""));
      }
      for(const n of breaks){const a=picked.get(shots[n.i].after);if(a)edges.push(wire(a,n,"gap"))}
      $("svg").innerHTML=edges.join("");
      $("[data-issues]").textContent=breaks.length?`检查 ${breaks.length} 处衔接`:"衔接一致";
      $("[data-issues]").disabled=!breaks.length;
      $("[data-undo]").disabled=!undo.length;
      $("[data-film]").disabled=!picks.some(n=>n?.c.video);
    }
    function inspect(n,reveal=false){
      active=n;
      for(const t of tiles)t.classList.toggle("active",t===tiles[n.idx]);
      if(reveal)tiles[n.idx].scrollIntoView({block:"nearest",inline:"nearest"});
      const {c,i}=n, chosen=picks[i]===n;
      const upstream=picks[shots.findIndex(g=>g.id===shots[i].after)];
      const link=a=>`<button data-target="${a.idx}">${title(a)}</button>`;
      side.innerHTML=`<strong>检查器</strong>
        ${c.video?`<video controls playsinline preload="metadata" poster="${esc(img(c)||"")}" src="${esc(c.video)}"></video><button data-expand>放大预览</button>`:art(n)}
        <h3>${title(n)} · ${c.stage==="draft"?"草稿":"精修"}${c.id===shots[i].cover?" · 正片":""}</h3>
        ${c.draftSkipped&&!c.draftVideo&&c.canRefineAgain?'<button data-tiny>来源草稿 · 快速预览</button><small>静音轻量解码，首次约需 20 秒，仅供参考</small>':""}
        <p>实际生成来源　${n.parent?link(n.parent):c.parent?"来源不可用":"独立起始"}</p>
        <p>当前上游选片　${upstream?link(upstream):"无"}</p>
        ${n.kids.length?`<p>后续版本</p>${n.kids.map(link).join(" ")}`:""}
        <button class="btn is-primary" data-use ${chosen||!eligible(n)?"disabled":""}>${chosen?"✓ 已选入成片":eligible(n)?"仅替换这一段":"此版本仅供查看"}</button>
        ${breaks.includes(n)?"<p class='cl-warning'>生成来源与选片不同，建议检查衔接。</p>":""}
        <p>悬停静音试看，双击放大。拖动画布平移，滚轮缩放。</p>`;
      side.scrollTop=0;
    }
    function choose(n){
      if(!eligible(n)||picks[n.i]===n)return;
      undo.push(picks.slice());picks[n.i]=n;update();inspect(n);
    }
    function expand(url,label){
      if(!url)return;
      stop();side.querySelector("video")?.pause();
      $("dialog strong").textContent=label;full.src=url;big.showModal();full.play().catch(()=>{});
    }
    big.onclose=()=>{full.pause();full.removeAttribute("src");full.load()};
    function zoom(z,px,py){
      const a=map.getBoundingClientRect(),dx=(px-a.left)/scale,dy=(py-a.top)/scale;
      scale=Math.min(2.4,Math.max(.1,z));map.style.zoom=scale;
      $("input").value=scale*100;$("output").textContent=Math.round(scale*100)+"%";
      const b=map.getBoundingClientRect();view.scrollBy(b.left+dx*scale-px,b.top+dy*scale-py);
    }
    function fit(){
      zoom(Math.min(1.4,(view.clientWidth-8)/W,(view.clientHeight-8)/H),0,0);view.scrollTo(0,0);
    }
    $("input").oninput=e=>{const r=view.getBoundingClientRect();zoom(e.target.value/100,r.left+r.width/2,r.top+r.height/2)};
    view.onwheel=e=>{e.preventDefault();zoom(scale*(e.deltaY>0?.89:1.12),e.clientX,e.clientY)};
    view.onpointerdown=e=>{
      if(e.button||e.target.closest("button"))return;
      drag=[e.clientX+view.scrollLeft,e.clientY+view.scrollTop];view.setPointerCapture(e.pointerId);
    };
    view.onpointermove=e=>{if(drag)view.scrollTo(drag[0]-e.clientX,drag[1]-e.clientY)};
    view.onlostpointercapture=()=>{drag=null};
    function light(n){
      const lit=new Set();
      function walk(a){lit.add(a.idx);a.kids.forEach(walk)}
      if(n){walk(n);while(n.parent){n=n.parent;lit.add(n.idx)}}
      for(const path of map.querySelectorAll("path"))path.classList.toggle("lit",lit.has(+path.dataset.edge));
    }
    map.onpointerover=e=>{
      const t=e.target.closest(".cl-tile");
      if(!t||t.contains(e.relatedTarget)||drag||e.pointerType==="touch")return;
      const n=nodes[t.dataset.n];
      clearTimeout(lineTimer);lineTimer=setTimeout(()=>light(n),230);
      stop();hoverTimer=setTimeout(()=>{
        if(!source(n)||!t.matches(":hover")||big.open)return;
        peek.src=source(n);t.querySelector("span").append(peek);peek.play().catch(()=>{});
      },400);
    };
    map.onpointerout=e=>{
      const t=e.target.closest(".cl-tile");
      if(!t||t.contains(e.relatedTarget))return;
      stop();clearTimeout(lineTimer);lineTimer=setTimeout(()=>light(null),180);
    };
    map.ondblclick=e=>{
      const t=e.target.closest(".cl-card");
      if(t){const n=nodes[t.parentElement.dataset.n];expand(source(n),title(n))}
    };
    root.onclick=async e=>{
      const b=e.target.closest("button");if(!b)return;
      const d=b.dataset,t=b.closest(".cl-tile");
      if(t){const n=nodes[t.dataset.n];if(b.matches(".cl-pick"))choose(n);else if(n!==active)inspect(n)}
      else if("fit" in d)fit();
      else if("back" in d)big.close();
      else if("close" in d)root.close();
      else if("expand" in d)expand(source(active),title(active));
      else if("target" in d)inspect(nodes[d.target],true);
      else if("use" in d)choose(active);
      else if("undo" in d&&undo.length){picks=undo.pop();update();inspect(active)}
      else if("home" in d){
        const n=picks[active.i]||picks.find(Boolean)||active;
        zoom(Math.max(scale,1),0,0);inspect(n,true);
      }else if("issues" in d)inspect(breaks[(breaks.indexOf(active)+1)%breaks.length],true);
      else if("film" in d){
        root.close();
        if(M.series()!==s)return DT.toast("剧集已切换，请重新打开线索板");
        preview(new Map(shots.map((g,i)=>[g.id,picks[i]?.c.id])));
      }else if("tiny" in d){
        const n=active;
        b.disabled=true;b.textContent="正在解码…";b.nextElementSibling.textContent="首次约需 20 秒";
        try{
          const url=await proxy(s,n.c);
          if(b.isConnected&&root.open&&!big.open)expand(url,title(n)+" · 轻量草稿");
          b.textContent="播放轻量草稿";b.nextElementSibling.textContent="静音轻量预览，仅供参考";
        }catch(err){b.nextElementSibling.textContent=err.message;b.textContent="重试快速预览"}
        finally{b.disabled=false}
      }
    };
    root.onclose=()=>{clearTimeout(lineTimer);stop();root.querySelectorAll("video").forEach(v=>v.pause());root.remove()};
    root.onkeydown=e=>e.stopPropagation();
    DT.player.pauseAll();document.body.append(root);root.showModal();update();inspect(active);fit();
    if(scale<.68){zoom(.75,0,0);inspect(active,true)}
  }
  DT.clues={open,quick};
})();
