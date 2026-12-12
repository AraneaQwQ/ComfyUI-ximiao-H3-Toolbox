// Shared frontend helpers for reference media lifecycle sync, legacy subfolder fallback,
// card delete confirmation, and legacy backup folder (input/h3-lvm-refs) cleanup banner.

export const LEGACY_INPUT_ROOT = "h3-lvm-refs";
export const CURRENT_INPUT_ROOT = "amiaomiao-h3-refs";

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function icon(name) {
    const node = el("i", `pi pi-${name}`);
    node.setAttribute("aria-hidden", "true");
    return node;
}

export function legacyFallbackSubfolder(subfolder) {
    const sf = String(subfolder || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (sf === LEGACY_INPUT_ROOT) return CURRENT_INPUT_ROOT;
    if (sf.startsWith(`${LEGACY_INPUT_ROOT}/`)) {
        return `${CURRENT_INPUT_ROOT}${sf.slice(LEGACY_INPUT_ROOT.length)}`;
    }
    return null;
}

export function entryStorageKey(entry) {
    const sf = String(entry?.subfolder || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    return `${entry?.type || "input"}/${sf}/${entry?.filename || ""}`;
}

export function entryMatchesRecord(entry, record) {
    if (!entry || !record) return false;
    if ((entry.type || "input") !== (record.type || "input")) return false;
    const eFn = String(entry.filename || "").split("/").pop();
    const rFn = String(record.filename || "").split("/").pop();
    if (eFn !== rFn) return false;
    const eSf = String(entry.subfolder || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const rSf = String(record.subfolder || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (eSf === rSf) return true;
    const eAlt = legacyFallbackSubfolder(eSf);
    const rAlt = legacyFallbackSubfolder(rSf);
    return Boolean((eAlt && eAlt === rSf) || (rAlt && rAlt === eSf));
}

export function legacyFallbackViewUrl(buildUrl, entry, endpoint = "/view") {
    if ((entry?.type || "input") !== "input") return "";
    const altSf = legacyFallbackSubfolder(entry?.subfolder);
    if (!altSf || !entry?.filename) return "";
    const query = new URLSearchParams({
        filename: entry.filename,
        subfolder: altSf,
        type: "input",
    });
    return buildUrl(`${endpoint}?${query}`);
}

export function attachLegacyImageFallback(imgEl, { primaryFallbackUrl, legacyFallbackUrl }) {
    imgEl.addEventListener("error", () => {
        if (!imgEl.dataset.fallback && primaryFallbackUrl) {
            imgEl.dataset.fallback = "1";
            imgEl.src = primaryFallbackUrl;
            return;
        }
        if (imgEl.dataset.fallback !== "2" && legacyFallbackUrl) {
            imgEl.dataset.fallback = "2";
            imgEl.src = legacyFallbackUrl;
        }
    });
}

// A project rename moves every card's media folder. Cards still naming the old folder
// point at nothing, and the next save would write those dead paths back into the renamed
// project's preset, so point them at the new folder first.
export function retargetProjectEntries(entries, kind, from, to, files = null) {
    const roots = [`${CURRENT_INPUT_ROOT}/${kind}`, `${LEGACY_INPUT_ROOT}/${kind}`];
    const stale = new Set(roots.map(root => `${root}/${from}`));
    const target = `${CURRENT_INPUT_ROOT}/${kind}/${to}`;
    let changed = false;
    const out = (entries ?? []).map(entry => {
        const sf = String(entry?.subfolder || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
        if (!stale.has(sf)) return entry;
        changed = true;
        const next = { ...entry, subfolder: target };
        const renamed = files?.[entry.filename];
        if (renamed) next.filename = renamed;
        return next;
    });
    return changed ? out : entries;
}

export function syncSavedEntryPaths(localEntries, savedEntries) {
    if (!Array.isArray(localEntries) || !Array.isArray(savedEntries)) return false;
    if (localEntries.length !== savedEntries.length) return false;
    let changed = false;
    for (let i = 0; i < localEntries.length; i++) {
        const local = localEntries[i];
        const saved = savedEntries[i];
        if (!local || !saved || (local.type || "input") !== (saved.type || "input")) continue;
        const localSf = String(local.subfolder || "");
        const savedSf = String(saved.subfolder || "");
        const localFn = String(local.filename || "");
        const savedFn = String(saved.filename || "");
        if (localSf !== savedSf || localFn !== savedFn) {
            local.subfolder = savedSf;
            local.filename = savedFn;
            changed = true;
        }
    }
    return changed;
}

export async function postRemoveCard({
    fetchJson,
    kind,
    project,
    entry,
    expectedRevision,
    deleteFile = true,
    keepEntries = [],
}) {
    const body = { kind, project, entry, delete_file: deleteFile, keep_entries: keepEntries };
    if (expectedRevision !== undefined) body.expected_revision = expectedRevision;
    return fetchJson("/amiaomiao_h3/lvm/ref_presets/remove_card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
}

export async function postDeleteUnreferencedMedia({
    fetchJson,
    kind,
    project,
    entry,
    keepEntries = [],
}) {
    return fetchJson("/amiaomiao_h3/lvm/ref_media/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, project, entry, keep_entries: keepEntries }),
    });
}

export function buildCardDeleteConfirm({
    compact = false,
    project,
    onDeleteBoth,
    onRemoveOnly,
    onCancel,
}) {
    const box = el("div", compact ? "hub-card-confirm" : "ahr-clear-confirm hub-row-confirm");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", `从「${project}」移除卡片`);

    const text = el("span", compact ? "hub-card-confirm-title" : "ahr-clear-text",
        compact ? `从「${project}」删除？` : `已入库「${project}」：`);

    const acts = el("div", compact ? "hub-card-confirm-acts" : "hub-row-confirm-acts");
    const delBoth = el("button", "ahr-btn hub-btn is-danger-solid");
    delBoth.type = "button";
    delBoth.append(icon("trash"), el("span", "", compact ? "删卡片+本地" : "删除卡片和本地文件"));
    delBoth.title = "从项目库索引移出，并删除本地 input 目录里的对应文件";

    const removeOnly = el("button", "ahr-btn hub-btn");
    removeOnly.type = "button";
    removeOnly.append(el("span", "", compact ? "仅移出面板" : "仅从面板移出"));
    removeOnly.title = "仅从当前节点移出卡片（稍后点「保存改动」时会同步清理未引用文件）";

    const cancel = el("button", "ahr-btn hub-btn");
    cancel.type = "button";
    cancel.append(el("span", "", "取消"));

    let busy = false;
    const wrapBusy = fn => async event => {
        event.stopPropagation();
        if (busy) return;
        busy = true;
        delBoth.disabled = removeOnly.disabled = cancel.disabled = true;
        try {
            await fn();
        } finally {
            if (box.isConnected) {
                busy = false;
                delBoth.disabled = removeOnly.disabled = cancel.disabled = false;
            }
        }
    };

    delBoth.addEventListener("click", wrapBusy(onDeleteBoth));
    removeOnly.addEventListener("click", event => {
        event.stopPropagation();
        onRemoveOnly();
    });
    cancel.addEventListener("click", event => {
        event.stopPropagation();
        onCancel();
    });
    for (const evt of ["pointerdown", "mousedown", "click"]) {
        box.addEventListener(evt, e => e.stopPropagation());
    }
    box.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
        }
    });

    acts.append(delBoth, removeOnly, cancel);
    box.append(text, acts);
    queueMicrotask(() => { if (box.isConnected) cancel.focus({ preventScroll: true }); });
    return box;
}

// Shared status cache across RefHub & RefLoader nodes so switching tabs/panels doesn't spam requests.
let cachedLegacyStatus = undefined;
let inflightLegacyFetch = null;
let autoRechecked = false;

export function invalidateLegacyRefsStatus() {
    cachedLegacyStatus = undefined;
    inflightLegacyFetch = null;
}

export async function getLegacyRefsStatus(fetchJson, force = false) {
    if (!force && cachedLegacyStatus !== undefined) return cachedLegacyStatus;
    if (!force && inflightLegacyFetch) return inflightLegacyFetch;
    inflightLegacyFetch = fetchJson("/amiaomiao_h3/lvm/legacy_refs/status")
        .then(data => {
            cachedLegacyStatus = data;
            return data;
        })
        .catch(() => cachedLegacyStatus)
        .finally(() => { inflightLegacyFetch = null; });
    return inflightLegacyFetch;
}

export function buildLegacyRefsBanner({ fetchJson, toast, onChanged, state }) {
    const status = cachedLegacyStatus;
    if (status === undefined) {
        void getLegacyRefsStatus(fetchJson).then(fresh => {
            if (fresh?.has_legacy && !fresh?.dismissed) onChanged?.();
        });
        return null;
    }
    if (!status || !status.has_legacy || status.dismissed) return null;

    if (status.unmigrated_references > 0 && !autoRechecked) {
        autoRechecked = true;
        setTimeout(() => {
            void getLegacyRefsStatus(fetchJson, true).then(() => onChanged?.());
        }, 1500);
    }

    const banner = el("div", "hub-legacy-banner");
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "旧版参考素材备份提示");

    const head = el("div", "hub-legacy-main");
    const ico = el("span", "hub-legacy-ico");
    ico.append(icon(status.unmigrated_references > 0 ? "exclamation-triangle" : "folder-open"));

    const copy = el("div", "hub-legacy-copy");
    const sizeText = status.size_mb >= 0.01 ? `${status.size_mb} MB` : `${Math.max(1, Math.round((status.total_bytes || 0) / 1024))} KB`;
    if (status.unmigrated_references > 0) {
        copy.append(
            el("strong", "", `检测到旧备份目录 input/h3-lvm-refs/（仍有 ${status.unmigrated_references} 条索引待完成迁移）`),
            el("p", "", `旧目录共 ${status.file_count} 个文件（${sizeText}），待全部索引迁移完成后才允许一键清理。`)
        );
    } else {
        copy.append(
            el("strong", "", `旧版参考素材已迁移至新目录，旧备份默认保留（${status.file_count} 个文件 · ${sizeText}）`),
            el("p", "", `所有已入库项目索引已归集至 input/amiaomiao-h3-refs/。确认无误后，你可打开旧目录手动检查或一键删除 ${status.legacy_path || "ComfyUI/input/h3-lvm-refs"}。`)
        );
    }
    head.append(ico, copy);

    const actions = el("div", "hub-legacy-acts");
    const openBtn = el("button", "ahr-btn hub-btn");
    openBtn.type = "button";
    openBtn.append(icon("folder-open"), el("span", "", "打开旧目录"));
    openBtn.addEventListener("click", async () => {
        openBtn.disabled = true;
        try {
            await fetchJson("/amiaomiao_h3/lvm/legacy_refs/cleanup", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "open" }),
            });
            toast("已打开旧版备份目录");
        } catch (err) {
            toast(`打开失败：${err.message}`, true);
        } finally {
            openBtn.disabled = false;
        }
    });
    actions.append(openBtn);

    const dismissBtn = el("button", "ahr-btn hub-btn");
    dismissBtn.type = "button";
    dismissBtn.append(el("span", "", "保留并隐藏提示"));
    dismissBtn.addEventListener("click", async () => {
        dismissBtn.disabled = true;
        try {
            await fetchJson("/amiaomiao_h3/lvm/legacy_refs/cleanup", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "dismiss" }),
            });
            invalidateLegacyRefsStatus();
            if (cachedLegacyStatus) cachedLegacyStatus.dismissed = true;
            else cachedLegacyStatus = { ...status, dismissed: true };
            onChanged?.();
            toast("已隐藏旧备份提示（文件仍保留在 input/h3-lvm-refs/）");
        } catch (err) {
            toast(`操作失败：${err.message}`, true);
        } finally {
            dismissBtn.disabled = false;
        }
    });

    if (status.unmigrated_references > 0) {
        const retryBtn = el("button", "ahr-btn hub-btn is-accent");
        retryBtn.type = "button";
        retryBtn.append(icon("refresh"), el("span", "", "重试检测"));
        retryBtn.addEventListener("click", async () => {
            retryBtn.disabled = true;
            try {
                await getLegacyRefsStatus(fetchJson, true);
                onChanged?.();
            } finally {
                retryBtn.disabled = false;
            }
        });
        actions.append(retryBtn, dismissBtn);
    } else if (state?.confirmingLegacyDelete) {
        const confirmText = el("span", "hub-legacy-confirm-lbl", "确认永久删除整个 input/h3-lvm-refs/？不影响新版项目库");
        const confirmDelBtn = el("button", "ahr-btn hub-btn is-danger-solid");
        confirmDelBtn.type = "button";
        confirmDelBtn.append(icon("trash"), el("span", "", "确认删除旧备份"));
        confirmDelBtn.addEventListener("click", async () => {
            confirmDelBtn.disabled = true;
            try {
                const res = await fetchJson("/amiaomiao_h3/lvm/legacy_refs/cleanup", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "delete", confirm: "DELETE_LEGACY_REFS" }),
                });
                if (state) state.confirmingLegacyDelete = false;
                invalidateLegacyRefsStatus();
                await getLegacyRefsStatus(fetchJson, true);
                onChanged?.();
                toast(res.deleted
                    ? `已删除旧备份目录（释放 ${res.file_count} 个文件 · ${res.size_mb ?? sizeText}）`
                    : "旧备份目录已不存在");
            } catch (err) {
                toast(`清理失败：${err.message}`, true);
            } finally {
                confirmDelBtn.disabled = false;
            }
        });
        const cancelDelBtn = el("button", "ahr-btn hub-btn");
        cancelDelBtn.type = "button";
        cancelDelBtn.append(el("span", "", "取消"));
        cancelDelBtn.addEventListener("click", () => {
            if (state) state.confirmingLegacyDelete = false;
            onChanged?.();
        });
        actions.append(confirmText, confirmDelBtn, cancelDelBtn);
    } else {
        const delBtn = el("button", "ahr-btn hub-btn is-danger");
        delBtn.type = "button";
        delBtn.append(icon("trash"), el("span", "", "删除旧备份"));
        delBtn.addEventListener("click", () => {
            if (state) state.confirmingLegacyDelete = true;
            onChanged?.();
        });
        actions.append(delBtn, dismissBtn);
    }

    banner.append(head, actions);
    return banner;
}
