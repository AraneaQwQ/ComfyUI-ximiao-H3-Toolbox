// HTTP client for /amiaomiao_h3/director and the shared Toolbox libraries (plan §10.2).
// Same origin as ComfyUI, so every POST carries the Origin header the CSRF guard expects.
window.DT = window.DT || {};
(() => {
  const DT = window.DT;
  // The relay and older hosts serve the original path. Follow the page mount.
  const prefix = globalThis.location?.pathname?.startsWith("/api/amiaomiao_h3/director/app") ? "/api" : "";
  const route = path => prefix && typeof path === "string" && /^\/(?:amiaomiao_h3|models|upload|view)(?:[/?]|$)/.test(path)
    ? prefix + path : path;
  const BASE = "/amiaomiao_h3/director";

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  async function request(method, path, body, { raw = false } = {}) {
    const opts = { method, headers: {}, cache: "no-store" };
    if (body instanceof FormData || (typeof Blob !== "undefined" && body instanceof Blob)) opts.body = body;
    else if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(route(path), opts); }
    catch { throw new ApiError("连不上 ComfyUI，请确认它还在运行。", 0); }
    if (raw) return res;
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 300) }; }
    if (!res.ok) {
      const error = new ApiError(data.error || `请求失败（${res.status}）`, res.status);
      error.code = data.code;
      throw error;
    }
    return data;
  }
  const get = (p) => request("GET", p);
  const post = (p, b = {}) => request("POST", p, b);
  const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)).toString();

  // /view URL for a file under ComfyUI's input/output folders.
  const view = (e) => `/view?${q({ filename: e.filename, subfolder: e.subfolder || "", type: e.type || "input" })}`;
  const thumb = (e) => `/amiaomiao_h3/lvm/image_thumbnail?${q({ filename: e.filename, subfolder: e.subfolder || "", type: e.type || "input" })}`;

  DT.api = {
    ApiError,
    async tinyPreview(id,cid) {
      const path = BASE+"/boards/"+encodeURIComponent(id)+"/cards/"+encodeURIComponent(cid)+"/tiny-preview";
      const r = await request("POST",path,{}, {raw:true});
      if (!r.ok || !r.headers.get("content-type")?.startsWith("video/mp4"))
        throw new ApiError((await r.json().catch(()=>null))?.error || "轻量预览不可用，请检查插件版本",r.status);
      return r.blob();
    },
    route, view: e => route(view(e)), thumb: e => route(thumb(e)),
    referenceChange: data => post(BASE + "/reference-change", data),
    duplicates: (project,kind) => post(BASE + "/reference-duplicates",{project,kind}),
    referenceImpact: (project, kind, ids) => post(BASE + "/reference-impact", {project, kind, ids}),
    importPreview: project => post(BASE+"/clip-import",{project}),
    boards: () => get(`${BASE}/boards`),
    board: (id, media = "board") => get(`${BASE}/boards/${id}?media=${media}`),
    createBoard: (board) => post(`${BASE}/boards`, { board }),
    saveBoard: (id, board, revision) => request("PUT", `${BASE}/boards/${id}`, { board, revision }),
    deleteBoard: (id, confirm) => post(`${BASE}/boards/${id}/delete`, { confirm }),
    line: (id, clip_id, mode, revision) => post(`${BASE}/boards/${id}/line`, { clip_id, mode, revision }),
    card: (id, cid) => get(`${BASE}/boards/${id}/cards/${cid}`),
    deleteCard: (id, cid, revision) => post(`${BASE}/boards/${id}/cards/${cid}/delete`, { revision }),
    exportFilm: (id, revision, opts = {}) => post(`${BASE}/boards/${id}/export`, { revision, ...opts }),
    openExportFolder: (id) => post(`${BASE}/boards/${id}/export/open-folder`, {}),
    baseModels: () => get(`${BASE}/base-models`),
    templates: () => get(`${BASE}/templates`),
    template: (id) => get(`${BASE}/templates/${encodeURIComponent(id)}`),
    saveTemplate: (name, prompt) => post(`${BASE}/templates`, { name, prompt }),
    renameTemplate: (id, name) => post(`${BASE}/templates/${encodeURIComponent(id)}/rename`, { name }),
    deleteTemplate: (id, confirm) => post(`${BASE}/templates/${encodeURIComponent(id)}/delete`, { confirm }),
    jobs: (board) => get(`${BASE}/jobs?${q({ board })}`),
    enqueue: (body) => post(`${BASE}/jobs`, body),
    cancelBatch: (data) => post(`${BASE}/jobs/cancel-batch`, data),
    cancel: (jid) => post(`${BASE}/jobs/${jid}/cancel`),
    retry: (jid) => post(`${BASE}/jobs/${jid}/retry`),
    recheck: (jid) => post(`${BASE}/jobs/${jid}/recheck`),
    release: (jid) => post(`${BASE}/jobs/${jid}/release`),
    clearJobs: (board) => post(`${BASE}/jobs/clear`, { board }),
    runner: () => get(`${BASE}/runner`),
    pause: (paused) => post(`${BASE}/runner`, { paused }),
    // Shared ComfyUI / Toolbox libraries.
    renameVideo: (entry, name) => post(`/amiaomiao_h3/lvm/${entry.source}/rename`, { ...entry, display_name: name }),
    loras: () => get("/models/loras"),
    clipProjects: () => get("/amiaomiao_h3/clip_bin/projects?asset_kind=stage_dual"),
    openClipProject: (project) => post("/amiaomiao_h3/clip_bin/project/open", { project }),
    openAssetFolder: (scope,project) => post("/amiaomiao_h3/lvm/project/open", {scope,project}),
    refProjects: (scope) => get(`/amiaomiao_h3/lvm/projects?scope=${scope}`),
    matchAsset: (body, stream) => stream
      ? post("/amiaomiao_h3/lvm/ref_presets/match?" + q(body), stream.slice(0, stream.size, "application/octet-stream"))
      : post("/amiaomiao_h3/lvm/ref_presets/match", body),
    refs: (kind, project) => get(`/amiaomiao_h3/lvm/ref_presets?${q({ kind, project, strict: 1 })}`),
    saveRefs: (kind, project, entries, expected_revision, verification) => post("/amiaomiao_h3/lvm/ref_presets", { kind, project, entries, expected_revision, verification }),
    segments: (project) => get(`/amiaomiao_h3/lvm/segments?${q({ project })}`),
    uploads: (project) => get(`/amiaomiao_h3/lvm/uploads?${q({ project })}`),
    async uploadVideo(project, file) {
      const f = new FormData(); f.append("project", project); f.append("file", file, file.name);
      return request("POST", "/amiaomiao_h3/lvm/uploads/import", f);
    },
    // Images and audio go through ComfyUI's own upload into input/amiaomiao-h3-refs/<kind>/<project>/.
    async uploadMedia(kind, project, file) {
      const f = new FormData(), sub = `amiaomiao-h3-refs/${kind}/${DT.api.folder(project)}`;
      f.append("image", file, file.name); f.append("subfolder", sub); f.append("type", "input");
      const d = await request("POST", "/upload/image", f);
      if (!d.name) throw new ApiError(`上传失败：${file.name}`, 400);
      return { filename: d.name, subfolder: d.subfolder || sub, type: d.type || "input" };
    },
    // Same rule as refs_state.js projectFolder.
    folder: (name) => String(name ?? "").trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").trim().replace(/^\.+|\.+$/g, "") || "H3_LVM",
  };
})();
