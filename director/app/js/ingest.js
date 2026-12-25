// B3.13: directory entries are read locally. Only selected media files reach the library.
(() => {
  const {esc,h,uid}=DT.u, M=DT.model, types=["image","audio","video"], limits={image:9,audio:3,video:3};
  const order=new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"});
  const byName=(a,b)=>order.compare(a,b)||a.localeCompare(b);
  const ext={txt:/\.txt$/i,image:/\.(png|jpe?g|jfif|tiff?|webp|bmp|gif)$/i,audio:/\.(wav|mp3|flac|oga|ogg|m4a|aac|opus)$/i,video:/\.(mp4|webm|mov|mkv|avi|m4v)$/i};
  const kind=f=>f.type==="audio/webm"?"audio":Object.keys(ext).find(k=>ext[k].test(f.name));
  const scenes=s=>s.acts.flatMap(a=>a.scenes);
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  async function scan(dt){
    // Capture all access tokens synchronously while the drop is active.
    const items=Array.from(dt.items||[]).filter(i=>i.kind==="file");
    if(!items.length)return read(Array.from(dt.files));
    const roots=items.map(i=>{
      let handle,entry,file;
      try{handle=i.getAsFileSystemHandle?.()?.catch(()=>null)}catch{}
      try{entry=i.webkitGetAsEntry?.()}catch{}
      try{file=i.getAsFile?.()}catch{}
      return {handle,entry,file};
    });
    const files=[];
    for(const root of roots){
      const handle=await root.handle;
      if(handle){
        try{
          const batch=await read([handle]);
          for(const f of batch)files.push(f);
          continue;
        }catch(e){if(!root.entry && (handle.kind==="directory"||!root.file))throw e}
      }
      const fallback=root.entry?.isDirectory?root.entry:root.file||root.entry;
      for(const f of await read([fallback]))files.push(f);
    }
    return files;
  }
  async function read(entries){
    const files=[];
    async function visit(e,path){
      check(e,"无法读取拖入内容，请改用文件夹选择器");
      if(e.kind==="directory"){
        for await(const child of e.values())await visit(child,path+e.name+"/");
      }else if(e.isDirectory){
        const reader=e.createReader();
        for(;;){
          const batch=await new Promise((yes,no)=>reader.readEntries(yes,no));
          if(!batch.length)break;
          for(const child of batch)await visit(child,path+e.name+"/");
        }
      }else{
        const file=e.kind==="file"?await e.getFile():e.isFile?await new Promise((yes,no)=>e.file(yes,no)):e;
        files.push({file,path:path||file.webkitRelativePath?.replace(/[^/]+$/,"")||""});
      }
    }
    for(const e of entries)await visit(e,"");
    return files;
  }
  function group(files){
    const dirs=new Map();let skipped=0;
    for(const {file,path} of files){
      const k=kind(file);
      if(!k||/(^|\/)(\.|__MACOSX\/)/.test(path+file.name)){skipped++;continue}
      if(!dirs.has(path))dirs.set(path,{path,on:true,txt:[],image:[],audio:[],video:[]});
      dirs.get(path)[k].push(file);
    }
    const rows=[...dirs.values()].sort((a,b)=>byName(a.path,b.path));
    for(const r of rows){
      for(const k of [...types,"txt"])r[k].sort((a,b)=>byName(a.name,b.name));
      const picks=r.txt.filter(f=>/^(prompt|提示词)\.txt$/i.test(f.name));
      r.file=r.txt.length===1?r.txt[0]:picks.length===1?picks[0]:null;
    }
    check(rows.length,"未找到 TXT、图片、音频或视频");
    return {rows,skipped};
  }
  async function textOf(f){
    check(f.size<=80003,"提示词文件过大，最多 20000 字");
    const bytes=await f.arrayBuffer();
    let str;
    try{str=new TextDecoder("utf-8",{fatal:true}).decode(bytes)}
    catch{str=new TextDecoder("gb18030",{fatal:true}).decode(bytes)}
    str=str.replace(/\r\n?/g,"\n");
    check(str.trim()&&!str.includes("\0"),"提示词为空或编码不支持");
    return str;
  }
  function plan(s,rows,opt){
    const all=M.segments(s);
    const start=opt.mode==="new"?all.length:opt.mode==="all"?0:all.findIndex(g=>g.id===opt.id);
    check(start>=0,"目标段落已变化，请重新导入");
    const target=opt.mode==="new"?opt.scene:scenes(s).at(-1)?.id;
    let next=all.length;
    if(opt.mode==="new"){
      next=0;
      for(const sc of scenes(s)){
        next+=sc.segments.length;
        if(sc.id===target)break;
      }
    }
    return rows.flatMap((r,i)=>{
      if(!r.on)return [];
      const g=all[start+i], n=g?start+i+1:++next;
      const count=k=>g?(opt.append?g.refs[k].length:0):(s.castBench?.[k]||[]).filter(ref=>ref.pinned).length;
      const extra=types.reduce((a,k)=>a+Math.max(0,count(k)+r[k].length-limits[k]),0);
      return {r,g,n,extra,target};
    });
  }
  async function loadFile(k,f){
    if(DT.live){
      const [it]=await DT.sync.addFiles(k,[f]);
      check(it,"上传未完成，请核对格式、容量和素材库");
      if(k==="audio")DT.sync.audioDuration(it);
      return it;
    }
    const src=URL.createObjectURL(f);
    const it={id:uid(k),name:f.name.replace(/\.[^.]+$/,""),src,purpose:"未设置",note:""};
    if(k!=="image"){
      const media=document.createElement(k);
      it.dur=await new Promise(resolve=>{
        const end=()=>resolve(Number.isFinite(media.duration)?media.duration:0);
        media.onloadedmetadata=media.onerror=end;media.preload="metadata";media.src=src;
        setTimeout(end,2500);
      });
    }
    DT.data.library[k].push(it);return it;
  }
  function folderTitle(r,g,opt){
    if(g&&(!opt.syncTitles||opt.append))return "";
    return r.path.split("/").filter(Boolean).at(-1)?.trim().slice(0,100)||"";
  }
  function keptRanges(all,steps){
    const changed=new Set(steps.map(x=>x.g)), ranges=[];
    for(let i=0;i<all.length;){
      if(changed.has(all[i])){i++;continue;}
      const start=++i;
      while(i<all.length&&!changed.has(all[i]))i++;
      ranges.push(start===i?String(i):`${start}–${i}`);
    }
    return ranges.join("、");
  }
  function build(s,steps,opt,cache){
    const draft={...s,acts:structuredClone(s.acts),ui:{...s.ui},
      castBench:structuredClone(s.castBench||{image:[],audio:[],video:[]})};
    const bench=M.bench(draft), all=M.segments(draft);
    const links=all.map(g=>g.after);
    const wf=DT.data.workflows.find(w=>w.id===s.workflow);
    for(const {r,g,target} of steps){
      const dest=g?M.seg(draft,g.id):M.newSegment(draft,target,null);
      const title=folderTitle(r,g,opt);
      if(title)dest.title=title;
      if(!g){
        M.where(draft,dest.id).scene.folded=false;

        if(wf?.canContinue===false || (s.creationMode==="motion"&&!all.some(x=>x.after)))dest.after=null;
      }
      if(r.file)dest.prompt=r.nextText;
      for(const k of types){
        if(!r[k].length)continue;
        const orig=dest.refs[k];
        const refs=g&&opt.append?[...orig]:[];
        for(const f of r[k]){
          const it=cache.get(f);
          if(!bench[k].some(x=>x.id===it.id))bench[k].push({id:it.id,pinned:false});
          if(!refs.some(x=>x.id===it.id))refs.push({id:it.id,purpose:it.purpose||"未设置",
            ...(k==="audio"?{start:0,end:null}:k==="video"?{audio:false}:{})});
        }
        if(!g)for(const pin of orig)if(!refs.some(x=>x.id===pin.id))refs.push(pin);
        dest.refs[k]=refs.slice(0,limits[k]);
      }
      if(r===steps[0].r)draft.ui.seg=dest.id;
    }
    all.forEach((g,i)=>g.after=links[i]);
    return draft;
  }

  function preview(s,pack,target){
    const {rows,skipped}=pack, library=DT.data.library, project=DT.data.libraryProject;
    const multi=rows.length>1, currentIndex=M.segments(s).findIndex(g=>g.id===target.id);
    const create=currentIndex<0||(target.create&&!(multi&&target.boardBackground));
    const modes=multi?[["all","从第一段覆盖"],...(currentIndex>0?[["here",`从第 ${currentIndex+1} 段覆盖`]]:[]),["new","新建段落"]]:
      [["new","新建段落"],["here",`从第 ${currentIndex+1} 段覆盖`],["all","从全剧开头覆盖"]];
    const options={id:target.id,scene:target.scene||M.where(s,target.id).scene?.id||scenes(s)[0]?.id,
      mode:create?"new":multi?"all":"here",syncTitles:multi,append:!rows[0].path&&rows.length===1};
    const media=rows.some(r=>types.some(k=>r[k].length));
    const cache=new Map(), promptOnly=!media&&!multi;
    const root=h('<div class="ingest"></div>');
    const q=sel=>root.querySelector(sel);
    let dlg,busy=false,closed=false,saving=false;
    const current=()=>!closed&&M.series()===s&&DT.data.library===library&&DT.data.libraryProject===project;
    const signature=()=>JSON.stringify([s.workflow,s.refProject,s.acts.map(a=>a.scenes.map(sc=>[sc.id,sc.segments.map(g=>[g.id,g.title,g.prompt,g.refs])]))]);
    const baseline=signature();
    const guard=()=>check(current()&&baseline===signature(),"剧集或素材库已变化，请关闭后重新导入");
    const summaries=new WeakMap();
    function showTitle(node,{r,g}){
      const old=g&&M.segmentTitle(g), title=folderTitle(r,g,options)||g?.title?.trim();
      const show=next=>{node.textContent=!g?`新标题：${next}`:old===next?`标题不变：${old}`:`标题：${old} → ${next}`;};
      if(title)return show(title);
      if(!r.file)return show(old||"未命名段落");
      const prefix=options.append&&g?.prompt?g.prompt+"\n":"";
      node.textContent="正在读取标题…";
      if(!summaries.has(r.file))summaries.set(r.file,textOf(r.file));
      summaries.get(r.file).then(text=>show(M.segmentTitle({prompt:prefix+text})))
        .catch(()=>{node.textContent="无法预览标题，请检查 TXT";});
    }
    function draw(){
      const steps=plan(s,rows,options), count=steps.length, added=steps.filter(x=>!x.g).length;
      const overflow=steps.reduce((n,x)=>n+x.extra,0);
      const existing=steps.filter(x=>x.g).length;
      const all=M.segments(s), kept=all.length-existing;
      const ranges=multi&&kept?keptRanges(all,steps):"";
      const warn=steps.find(x=>x.g?.job)?"目标段落正在生成或排队，请取消勾选":!count?"请选择文件夹":
        M.segments(s).length+added>500?"剧集最多 500 段":added&&!options.scene?"请选择目标场":
        steps.some(x=>x.r.txt.length&&!x.r.file)?"请指定提示词文件":
        DT.data.workflows.find(w=>w.id===s.workflow)?.noRefs&&steps.some(x=>types.some(k=>x.r[k].length))?"当前工作流不支持参考素材":"";
      const old=q(".imp-list")?.scrollTop||0;
      const focused=document.activeElement?.closest("[data-row]")?.dataset.row;
      const tag=document.activeElement?.tagName;
      const seg=(key,values)=>'<div class="seg">'+values.filter(([id])=>options.id||id==="new").map(([id,label])=>`<button type="button" data-${key}="${id}" aria-pressed="${String(options[key])===id}">${label}</button>`).join("")+'</div>';
      const index=new Map(steps.map(x=>[x.r,x]));
      root.innerHTML=`
        ${promptOnly&&!target.create&&!rows[0].path?"":`<div class="imp-tools">${seg("mode",modes)}
          ${options.mode==="new"?`<select class="field" aria-label="新建到">${s.acts.map(a=>a.scenes.map(sc=>`<option value="${esc(sc.id)}" ${sc.id===options.scene?"selected":""}>${esc(a.title)} · ${esc(sc.title)}</option>`).join("")).join("")}</select>`:""}</div>`}
        ${existing?`<div class="imp-tools">${seg("append",[["false",media?"替换同类内容":"替换提示词"],["true",media?"追加到末尾":"追加提示词"]])}<span class="t3">已有版本保留</span></div>`:""}
        ${multi&&existing&&!options.append&&steps.some(({r,g})=>g&&r.path)?`<label class="imp-tools"><input type="checkbox" data-sync-titles ${options.syncTitles?"checked":""}>同步文件夹名称为段落标题</label>`:""}
        <div class="imp-list">${rows.map((r,i)=>{
          const step=index.get(r);
          const files=types.flatMap(k=>r[k].map(f=>f.name));
          const names=[r.file?.name,...files].filter(Boolean).join(" · ");
          return `<div class="imp-row" data-row="${i}">
            <label>${multi?`<input type="checkbox" ${r.on?"checked":""}>`:""}<b>${esc(r.path.slice(0,-1)||r.file?.name||files[0]||"所选文件")}</b></label>
            <span>${!step?"跳过":(step.g?(multi?(options.append?"追加到第 ":"覆盖第 "):"第 "):"新建第 ")+step.n+" 段"}</span>
            <span>${r.txt.length>1?`<select class="field" aria-label="选择提示词"><option value="">选择 TXT</option>${r.txt.map((f,j)=>`<option value="${j}" ${r.file===f?"selected":""}>${esc(f.name)}</option>`).join("")}</select>`:r.file?`<span title="${esc(r.file.name)}">TXT</span>`:"—"}</span>
            ${media?`<span class="t3" title="${esc(files.join("\n"))}">图 ${r.image.length}　音 ${r.audio.length}　视 ${r.video.length}</span>`:""}
            ${multi&&step?`<small class="imp-names" data-title-preview="${i}"></small>`:""}
            ${files.length?`<small class="t3 imp-names" title="${esc(names)}">${esc(names)}</small>`:""}
          </div>`;
        }).join("")}</div>
        <div class="imp-summary">${existing?(options.append?"追加到 ":"覆盖 ")+existing+" 段　":""}${added?"新建 "+added+" 段　":""}${ranges?"保留 "+kept+" 段　":""}${overflow?"预计 "+overflow+" 项仅入候场　":""}${skipped?"忽略 "+skipped+" 个文件":""}</div>
        ${ranges?`<small class="t3 imp-names" style="max-height:4em;overflow:auto">原第 ${ranges} 段保留，不作修改。</small>`:""}
        <small class="t3">${added?"新段追加到场末。":""}${media?"按文件名排序，保留未提供的类型。取消或撤销不会删除已上传素材。":""}</small>
        <div class="imp-status" role="status">${esc(warn)}</div>`;
      root.querySelectorAll("[data-title-preview]").forEach(node=>showTitle(node,index.get(rows[node.dataset.titlePreview])));
      q(".imp-list").scrollTop=old;
      if(focused!=null)q(`[data-row="${focused}"] ${tag}`)?.focus({preventScroll:true});
      if(!multi&&rows[0].file){
        const snippet=h('<div class="t3 imp-snippet"></div>');
        q(".imp-list").after(snippet);
        textOf(rows[0].file).then(str=>{snippet.textContent=str.slice(0,160)+(str.length>160?"…":"")})
          .catch(err=>{snippet.textContent=err.message});
      }
      const ok=dlg.el.querySelector(".dlg-foot .is-primary");
      ok.disabled=!!warn;ok.textContent=multi?"导入 "+count+" 段":"确认导入";
    }
    root.onclick=e=>{
      if(busy)return;
      const btn=e.target.closest("button");if(!btn)return;
      if(btn.dataset.mode)options.mode=btn.dataset.mode;
      else options.append=btn.dataset.append==="true";
      draw();
    };
    root.onchange=e=>{
      if(busy)return;
      const el=e.target,row=el.closest("[data-row]");
      if(el.hasAttribute("data-sync-titles")){options.syncTitles=el.checked;draw();q("[data-sync-titles]")?.focus({preventScroll:true});return;}
      if(!row)options.scene=el.value;
      else if(el.type==="checkbox")rows[row.dataset.row].on=el.checked;
      else rows[row.dataset.row].file=el.value===""?null:rows[row.dataset.row].txt[+el.value];
      draw();
    };
    async function apply(){
      if(busy)return;
      busy=true;root.inert=true;
      const btn=dlg.el.querySelector(".dlg-foot .is-primary"),status=q(".imp-status");
      btn.disabled=true;
      let file="";
      try{
        guard();
        const steps=plan(s,rows,options);
        for(const {r,g} of steps)if(r.file){
          file=r.file.name;
          const str=await textOf(r.file);
          r.nextText=options.append&&g?.prompt?g.prompt+"\n"+str:str;
          check([...r.nextText].length<=20000,"合并后提示词超过 20000 字");
        }
        const total=steps.reduce((n,{r})=>n+types.reduce((a,k)=>a+r[k].length,0),0);
        let done=0;
        for(const {r} of steps)for(const k of types)for(const f of r[k]){
          check(current(),"已取消或素材库已切换");file=r.path+f.name;
          status.textContent="载入 "+(++done)+" / "+total+" · "+file;
          if(!cache.has(f))cache.set(f,await loadFile(k,f));
        }
        file="";guard();
        if(DT.live)await DT.sync.flush();
        guard();
        check(!steps.some(x=>x.g&&M.seg(s,x.g.id)?.job),"目标段落正在排队，稍后再试");
        const ids=new Set(types.flatMap(k=>library[k].map(it=>it.id)));
        check([...cache.values()].every(it=>ids.has(it.id)),"素材库已变化，请重新导入");
        const draft=build(s,steps,options,cache);
        saving=true;status.textContent="正在保存…";
        dlg.el.querySelectorAll(".dlg-x,.dlg-foot button").forEach(b=>b.disabled=true);
        await DT.sync.commitImport(s,draft);
        dlg.close();
        DT.desk.ui.sel.clear();
        if(DT.desk.ui.view!=="edit")DT.desk.setView("edit");
        DT.desk.refresh();DT.toast("已导入 "+steps.length+" 段，可一次撤销");
      }catch(err){
        status.textContent=(file?file+" · ":"")+err.message;
        btn.textContent="重试";btn.disabled=false;
      }finally{
        saving=false;busy=false;root.inert=false;
        dlg.el.querySelectorAll(".dlg-x,.dlg-foot button").forEach(b=>b.disabled=false);
      }
    }
    dlg=DT.dialog.open({title:multi?"批量导入段落":promptOnly?"导入提示词":"导入段落",body:root,width:media?800:600,
      resize:promptOnly?null:"ingest",buttons:[{label:"取消"},{label:"确认导入",kind:"primary",risky:true,run:()=>{apply();return false}}],
      onClose:()=>{closed=true;if(saving)DT.toast("正在完成保存") }});
    dlg.el.addEventListener("keydown",e=>{
      if(saving&&e.key==="Escape"){e.stopPropagation();e.preventDefault()}
    },true);
    draw();
    if(!target.create&&!rows[0].path&&promptOnly&&rows[0].txt.length===1&&!M.seg(s,target.id)?.prompt&&!dlg.el.querySelector(".dlg-foot .is-primary").disabled)apply();
  }

  async function ingest(source,target){
    const s=M.series();
    try{
      const files=await source;
      if(M.series()!==s||!s)return;
      preview(s,group(files),target);
    }catch(e){
      if(!s||s!==M.series())return;
      if(e instanceof DOMException){
        DT.dialog.open({title:"无法读取拖入的内容",body:h("<div>请重新选择本地文件夹。导入前可以预览，当前段落尚未修改。</div>"),
          buttons:[{label:"取消"},{label:"选择文件夹",kind:"primary",run:()=>pick(target.id,target)}]});
      }else DT.toast(e.message||"读取文件夹失败");
    }
  }
  function pick(id,target={id,explicit:true}){
    const input=document.createElement("input");
    input.type="file";input.webkitdirectory=true;input.multiple=true;
    const owner=M.series();
    input.onchange=()=>{if(owner===M.series())ingest(read([...input.files]),target)};
    input.click();
  }
  function drop(e){
    const el=e.target,s=M.series();
    if(!s||!el.closest?.("#desk")||!DT.u.externalFiles(e)||DT.dialog.isOpen())return;
    const row=el.closest("[data-seg],[data-ov-seg]"),heading=el.closest(".scene-h,.act-h");
    const board=el.closest("#fullview")&&DT.desk.ui.view==="board";
    const zone=row||heading||el.closest(".ed-prompt,#editor")||(board&&el.closest("#fullview"));
    if(!zone)return;
    const items=Array.from(e.dataTransfer.items||[]).filter(i=>i.kind==="file");
    const native=el.closest("#cast .cg")?.dataset.kind;
    if(native&&items.length&&items.every(i=>i.type.startsWith(native+"/")))return;
    const id=row?.dataset.seg||row?.dataset.ovSeg||s.ui.seg||M.segments(s)[0]?.id;
    const scene=heading?.closest("[data-scene]")?.dataset.scene||heading?.closest("[data-act-id]")?.querySelector("[data-scene]")?.dataset.scene;
    const target={id,scene,create:!id||!!heading||!!board&&!row,boardBackground:!!board&&!row&&!heading};
    e.preventDefault();e.stopImmediatePropagation();
    if(e.type==="dragover"){
      const txt=items.length===1&&items[0].type==="text/plain"&&el.closest(".ed-prompt");
      const label=heading||!id?"新建段落":txt?"载入提示词":"导入段落";
      DT.u.fileHint(e,zone,label,"import");
    }else ingest(scan(e.dataTransfer),target);
  }
  for(const event of ["dragover","drop"])document.addEventListener(event,drop,true);
  DT.ingest={pick,ingest,read,group,plan,textOf,build};
})();


