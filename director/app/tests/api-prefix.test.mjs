import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const js = file => fs.readFileSync(new URL("../js/" + file, import.meta.url), "utf8");
for (const prefix of ["", "/api"]) {
  const paths = [];
  const ctx = vm.createContext({ location:{pathname:prefix+"/amiaomiao_h3/director/app/", search:""},
    URLSearchParams, FormData, localStorage:{getItem:()=>null},
    fetch:async path=>{paths.push(path);return {ok:true,text:async()=>"{}"}} });
  ctx.window=ctx;
  vm.runInContext(js("api.js"),ctx);
  const api=ctx.DT.api;
  await api.boards();
  await api.loras();
  await api.refProjects("image");
  await api.clipProjects();
  await api.clearJobs("test");
  assert.equal(paths.length,5);
  for(const path of paths) assert.ok(path.startsWith(prefix+"/amiaomiao_h3/") || path===prefix+"/models/loras",path);
  assert.ok(api.view({filename:"a.png"}).startsWith(prefix+"/view?"));
  assert.ok(api.thumb({filename:"a.png"}).startsWith(prefix+"/amiaomiao_h3/"));
  for(const path of ["/api/view?a","https://example.org/view","blob:a","/ws","/relay/login","//example.org/view",null])
    assert.equal(api.route(path),path);
  assert.equal(api.route("/view?a"),prefix+"/view?a");
}
