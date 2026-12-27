// Shared non-destructive image lightbox & Photoshop-style crop editor
// Used by both H3 参考素材 (web/refs/panel.js) and H3 图片参考加载器 (web/long_video/ref_loader.js).

const MIN_NORM = 0.02;
const FULL_EPS = 1e-4;

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function cropSvgIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.6");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const p1 = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p1.setAttribute("d", "M4 1.5V12h10.5");
    const p2 = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p2.setAttribute("d", "M1.5 4H12v10.5");
    svg.append(p1, p2);
    return svg;
}

function closeSvgIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("aria-hidden", "true");
    const p1 = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p1.setAttribute("d", "M3.5 3.5l9 9M12.5 3.5l-9 9");
    svg.append(p1);
    return svg;
}

export function normalizeCrop(raw) {
    if (!raw || typeof raw !== "object") return null;
    const x0 = Number(raw.x);
    const y0 = Number(raw.y);
    const w0 = Number(raw.w);
    const h0 = Number(raw.h);
    if (![x0, y0, w0, h0].every(Number.isFinite)) return null;
    const x = Math.max(0, Math.min(1, x0));
    const y = Math.max(0, Math.min(1, y0));
    const w = Math.max(0, Math.min(1 - x, w0));
    const h = Math.max(0, Math.min(1 - y, h0));
    if (w <= 1e-6 || h <= 1e-6) return null;
    if (x <= FULL_EPS && y <= FULL_EPS && w >= 1 - FULL_EPS && h >= 1 - FULL_EPS) return null;
    const r = v => Math.round(v * 1e6) / 1e6;
    return { x: r(x), y: r(y), w: r(w), h: r(h) };
}

export function cropPixelSize(naturalW, naturalH, crop) {
    const w = Math.max(0, Math.round(Number(naturalW) || 0));
    const h = Math.max(0, Math.round(Number(naturalH) || 0));
    if (!w || !h) return null;
    const c = normalizeCrop(crop);
    if (!c) return [w, h];
    const left = Math.max(0, Math.min(w - 1, Math.round(c.x * w)));
    const top = Math.max(0, Math.min(h - 1, Math.round(c.y * h)));
    const right = Math.max(left + 1, Math.min(w, Math.round((c.x + c.w) * w)));
    const bottom = Math.max(top + 1, Math.min(h, Math.round((c.y + c.h) * h)));
    return [right - left, bottom - top];
}

function isFullRect(r) {
    return r.x <= FULL_EPS && r.y <= FULL_EPS && r.w >= 1 - FULL_EPS && r.h >= 1 - FULL_EPS;
}

function buildMaskPanes(parent) {
    const top = el("div", "ahr-crop-mask ahr-crop-mask-t");
    const bottom = el("div", "ahr-crop-mask ahr-crop-mask-b");
    const left = el("div", "ahr-crop-mask ahr-crop-mask-l");
    const right = el("div", "ahr-crop-mask ahr-crop-mask-r");
    parent.append(top, bottom, left, right);
    return { top, bottom, left, right };
}

function applyMaskRect(panes, boxEl, rect) {
    const x1 = Math.max(0, Math.min(1, rect.x));
    const y1 = Math.max(0, Math.min(1, rect.y));
    const x2 = Math.max(x1, Math.min(1, rect.x + rect.w));
    const y2 = Math.max(y1, Math.min(1, rect.y + rect.h));
    const pct = v => `${(v * 100).toFixed(4)}%`;

    panes.top.style.top = "0";
    panes.top.style.left = "0";
    panes.top.style.right = "0";
    panes.top.style.height = pct(y1);

    panes.bottom.style.top = pct(y2);
    panes.bottom.style.left = "0";
    panes.bottom.style.right = "0";
    panes.bottom.style.bottom = "0";

    panes.left.style.top = pct(y1);
    panes.left.style.height = pct(y2 - y1);
    panes.left.style.left = "0";
    panes.left.style.width = pct(x1);

    panes.right.style.top = pct(y1);
    panes.right.style.height = pct(y2 - y1);
    panes.right.style.left = pct(x2);
    panes.right.style.right = "0";

    if (boxEl) {
        boxEl.style.left = pct(x1);
        boxEl.style.top = pct(y1);
        boxEl.style.width = pct(x2 - x1);
        boxEl.style.height = pct(y2 - y1);
    }
}

/**
 * Attach a non-destructive dimmed/blurred crop preview overlay onto a card thumbnail
 * whose <img> uses object-fit: contain inside `container`.
 */
export function attachThumbCropOverlay(container, img, crop, { compact = false } = {}) {
    const norm = normalizeCrop(crop);
    if (!norm) return;
    container.classList.add("has-crop");

    const layer = el("div", "hub-thumb-crop-layer");
    const panes = buildMaskPanes(layer);
    const frame = el("div", "hub-thumb-crop-box");
    layer.append(frame);
    applyMaskRect(panes, frame, norm);

    const badge = el("span", `hub-thumb-crop-badge${compact ? " is-compact" : ""}`, compact ? "裁" : "已裁切");
    badge.title = "已设置非破坏性裁切（点击放大后可重新调整或重置）";
    container.append(layer, badge);

    const syncBounds = () => {
        const cw = container.clientWidth;
        const ch = container.clientHeight;
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;
        if (!cw || !ch || !nw || !nh) return;
        const scale = Math.min(cw / nw, ch / nh);
        const rw = nw * scale;
        const rh = nh * scale;
        const ox = (cw - rw) / 2;
        const oy = (ch - rh) / 2;
        layer.style.left = `${ox}px`;
        layer.style.top = `${oy}px`;
        layer.style.width = `${rw}px`;
        layer.style.height = `${rh}px`;
        layer.style.opacity = "1";
    };

    if (img.complete && img.naturalWidth > 0) {
        requestAnimationFrame(syncBounds);
    } else {
        img.addEventListener("load", syncBounds, { once: true });
    }
    if (typeof ResizeObserver === "function") {
        const ro = new ResizeObserver(syncBounds);
        ro.observe(container);
        // Disconnect automatically if container is detached
        const prev = container._h3CropRo;
        prev?.disconnect?.();
        container._h3CropRo = ro;
    }
}

/**
 * Open an image preview lightbox with optional Photoshop-style non-destructive crop editing.
 * Returns { overlay, close }.
 */
export function openImageCropPreview({
    src,
    title = "",
    fallbackSrc = "",
    crop = null,
    onSave = null,
    onClose = null,
} = {}) {
    let savedCrop = normalizeCrop(crop);
    let draftCrop = savedCrop ? { ...savedCrop } : { x: 0, y: 0, w: 1, h: 1 };
    let editing = false;
    let dragging = null;
    let closed = false;

    const overlay = el("div", "ahr-preview");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", title || "图片预览");

    const frame = el("div", "ahr-preview-frame ahr-crop-dialog");
    const head = el("div", "ahr-preview-head");

    const titleWrap = el("div", "ahr-preview-title-wrap");
    const titleEl = el("span", "ahr-preview-title", title || "");
    const statusPill = el("span", "ahr-preview-pill");
    titleWrap.append(titleEl, statusPill);

    // Shortcut hints positioned right beside the title & resolution pill in the header
    const hintsBar = el("div", "ahr-preview-hints");
    const makeHint = (keyText, descText, modKey = "") => {
        const chip = el("span", "ahr-hint-chip");
        if (modKey) chip.dataset.mod = modKey;
        chip.append(el("kbd", "", keyText), el("span", "", descText));
        return chip;
    };
    const hintShift = makeHint("Shift", "等比", "shift");
    const hintAlt = makeHint("Alt", "中心对称", "alt");
    const hintCtrl = makeHint("Ctrl", "原图比例", "ctrl");
    const hintEnter = makeHint("Enter", "确定");
    const hintEsc = makeHint("Esc", "取消");
    hintEnter.classList.add("is-edit-only");
    hintEsc.classList.add("is-edit-only");
    if (onSave) {
        hintsBar.append(hintShift, hintAlt, hintCtrl, hintEnter, hintEsc);
        titleWrap.append(hintsBar);
    }

    const headTools = el("div", "ahr-preview-tools");

    // View-mode edit button (sits directly beside the close × button)
    const editBtn = el("button", "ahr-preview-btn ahr-preview-edit");
    editBtn.type = "button";
    editBtn.title = "裁切图片（非破坏性，保留原图）";
    const editLabel = el("span", "", "");
    editBtn.append(cropSvgIcon(), editLabel);

    // Edit-mode action buttons
    const editActions = el("div", "ahr-preview-edit-acts");
    const resetBtn = el("button", "ahr-preview-btn", "重置");
    resetBtn.type = "button";
    resetBtn.title = "恢复完整原图";

    const cancelBtn = el("button", "ahr-preview-btn", "取消");
    cancelBtn.type = "button";
    cancelBtn.title = "取消编辑 (Esc)";

    const applyBtn = el("button", "ahr-preview-btn is-primary", "确定");
    applyBtn.type = "button";
    applyBtn.title = "确认裁切 (Enter)";

    editActions.append(resetBtn, cancelBtn, applyBtn);

    const closeBtn = el("button", "ahr-icon-btn ahr-preview-close");
    closeBtn.type = "button";
    closeBtn.title = "关闭 (Esc)";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.append(closeSvgIcon());

    if (onSave) headTools.append(editBtn, editActions);
    headTools.append(closeBtn);
    head.append(titleWrap, headTools);

    // Stage: preserves original preview window dimensions; canvas hugs the rendered image 1:1
    const stage = el("div", "ahr-preview-stage");
    const canvas = el("div", "ahr-preview-canvas");
    const img = el("img", "ahr-preview-img");
    img.alt = title || "";
    img.draggable = false;
    img.src = src;
    if (fallbackSrc) {
        img.addEventListener("error", () => {
            if (!img.dataset.fallback) {
                img.dataset.fallback = "1";
                img.src = fallbackSrc;
            }
        });
    }

    // Non-destructive mask + crop selection layer
    const cropLayer = el("div", "ahr-crop-layer");
    const maskPanes = buildMaskPanes(cropLayer);
    const cropBox = el("div", "ahr-crop-box");

    // Photoshop rule-of-thirds grid
    const grid = el("div", "ahr-crop-grid");
    grid.append(
        el("span", "ahr-crop-gl is-h1"),
        el("span", "ahr-crop-gl is-h2"),
        el("span", "ahr-crop-gl is-v1"),
        el("span", "ahr-crop-gl is-v2"),
    );
    const readout = el("div", "ahr-crop-readout");
    cropBox.append(grid, readout);

    // 8 Photoshop handles (4 L-bracket corners + 4 edge bars)
    const HANDLES = ["nw", "ne", "sw", "se", "n", "s", "w", "e"];
    for (const dir of HANDLES) {
        const h = el("div", `ahr-crop-handle is-${dir}`);
        h.dataset.handle = dir;
        cropBox.append(h);
    }

    cropLayer.append(cropBox);
    canvas.append(img, cropLayer);
    stage.append(canvas);
    frame.append(head, stage);
    overlay.append(frame);

    const updateReadout = rect => {
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;
        if (!nw || !nh) {
            statusPill.hidden = !savedCrop && !editing;
            statusPill.textContent = editing ? "拖动选框裁切 · Enter 确定" : (savedCrop ? "已裁切" : "");
            readout.textContent = "";
            return;
        }
        const active = editing ? rect : savedCrop;
        if (!active || isFullRect(active)) {
            statusPill.hidden = false;
            statusPill.classList.remove("is-cropped");
            statusPill.textContent = `${nw}×${nh}`;
            readout.textContent = `${nw} × ${nh}`;
            return;
        }
        const sz = cropPixelSize(nw, nh, active);
        const label = sz ? `${sz[0]}×${sz[1]}` : "";
        statusPill.hidden = false;
        statusPill.classList.add("is-cropped");
        statusPill.textContent = editing ? `裁切 ${label}` : `已裁切 ${label}`;
        readout.textContent = sz ? `${sz[0]} × ${sz[1]}` : "";
    };

    const syncUi = () => {
        overlay.classList.toggle("is-editing", editing);
        editBtn.hidden = editing;
        editActions.hidden = !editing;
        editBtn.classList.toggle("is-active", Boolean(savedCrop));
        editLabel.textContent = savedCrop ? "编辑裁切" : "裁切";

        const activeRect = editing ? draftCrop : savedCrop;
        const showMask = editing || Boolean(savedCrop);
        cropLayer.hidden = !showMask;
        cropLayer.classList.toggle("is-interactive", editing);
        cropLayer.classList.toggle("is-view-mask", !editing && Boolean(savedCrop));

        if (activeRect) {
            applyMaskRect(maskPanes, cropBox, activeRect);
        }
        resetBtn.disabled = isFullRect(draftCrop);
        updateReadout(activeRect);
    };

    const enterEdit = () => {
        if (!onSave || editing) return;
        draftCrop = savedCrop ? { ...savedCrop } : { x: 0, y: 0, w: 1, h: 1 };
        editing = true;
        syncUi();
    };

    const cancelEdit = () => {
        if (!editing) return;
        editing = false;
        dragging = null;
        cropLayer.classList.remove("is-dragging");
        syncUi();
    };

    const confirmEdit = () => {
        if (!editing) return;
        const committed = normalizeCrop(draftCrop);
        savedCrop = committed;
        editing = false;
        dragging = null;
        cropLayer.classList.remove("is-dragging");
        syncUi();
        onSave?.(committed);
    };

    const resetEdit = () => {
        if (!editing) return;
        draftCrop = { x: 0, y: 0, w: 1, h: 1 };
        syncUi();
    };

    // Pointer interaction for PS-style crop box (move, 8-handle resize, or draw new box)
    // Modifiers:
    //   Shift — lock current aspect ratio (1:1 on draw; axis-lock on move)
    //   Alt   — center-symmetric resize/draw around anchor
    //   Ctrl  — lock original image aspect ratio (combinable with Alt for center-symmetric original ratio)
    const updateModHighlight = (shiftOn, altOn, ctrlOn) => {
        hintShift.classList.toggle("is-held", editing && !!shiftOn);
        hintAlt.classList.toggle("is-held", editing && !!altOn);
        hintCtrl.classList.toggle("is-held", editing && !!ctrlOn);
    };

    const computeDragRect = (clientX, clientY, mods) => {
        if (!dragging) return;
        const { mode, startX, startY, init, bounds } = dragging;
        const W = bounds.width;
        const H = bounds.height;
        if (!W || !H) return;

        const minPx = Math.min(20, W * 0.25, H * 0.25);
        const mx = Math.max(0, Math.min(W, clientX - bounds.left));
        const my = Math.max(0, Math.min(H, clientY - bounds.top));
        const sx = startX * W;
        const sy = startY * H;

        const L0 = init.x * W;
        const T0 = init.y * H;
        const R0 = (init.x + init.w) * W;
        const B0 = (init.y + init.h) * H;
        const w0 = R0 - L0;
        const h0 = B0 - T0;
        const cx0 = (L0 + R0) / 2;
        const cy0 = (T0 + B0) / 2;

        const fromCenter = !!mods.alt;
        const lockOrig = !!mods.ctrl;
        const lockCur = !!mods.shift;
        const targetRatio = lockOrig
            ? (W / H)
            : (lockCur ? (mode === "draw" ? 1 : (w0 / Math.max(1, h0))) : 0);

        let L = L0, T = T0, R = R0, B = B0;

        const fitRatioToMax = (dw, dh, ratio, maxW, maxH) => {
            if (dw / ratio >= dh) dh = dw / ratio;
            else dw = dh * ratio;
            const scale = Math.min(1, maxW / Math.max(1e-6, dw), maxH / Math.max(1e-6, dh));
            return [dw * scale, dh * scale];
        };

        if (mode === "move") {
            let dx = mx - sx;
            let dy = my - sy;
            if (lockCur) {
                if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
                else dx = 0;
            }
            L = Math.max(0, Math.min(W - w0, L0 + dx));
            T = Math.max(0, Math.min(H - h0, T0 + dy));
            R = L + w0;
            B = T + h0;
        } else if (mode === "draw") {
            if (fromCenter) {
                const maxHW = Math.min(sx, W - sx);
                const maxHH = Math.min(sy, H - sy);
                let hw = Math.max(minPx / 2, Math.abs(mx - sx));
                let hh = Math.max(minPx / 2, Math.abs(my - sy));
                if (targetRatio > 0) {
                    [hw, hh] = fitRatioToMax(hw, hh, targetRatio, maxHW, maxHH);
                } else {
                    hw = Math.min(hw, maxHW);
                    hh = Math.min(hh, maxHH);
                }
                L = sx - hw; R = sx + hw;
                T = sy - hh; B = sy + hh;
            } else {
                const signX = mx >= sx ? 1 : -1;
                const signY = my >= sy ? 1 : -1;
                const maxW = signX > 0 ? (W - sx) : sx;
                const maxH = signY > 0 ? (H - sy) : sy;
                let dw = Math.max(minPx, Math.abs(mx - sx));
                let dh = Math.max(minPx, Math.abs(my - sy));
                if (targetRatio > 0) {
                    [dw, dh] = fitRatioToMax(dw, dh, targetRatio, maxW, maxH);
                } else {
                    dw = Math.min(dw, maxW);
                    dh = Math.min(dh, maxH);
                }
                L = signX > 0 ? sx : sx - dw;
                R = signX > 0 ? sx + dw : sx;
                T = signY > 0 ? sy : sy - dh;
                B = signY > 0 ? sy + dh : sy;
            }
        } else if (fromCenter) {
            const maxHW = Math.min(cx0, W - cx0);
            const maxHH = Math.min(cy0, H - cy0);
            const hasH = mode.includes("w") || mode.includes("e");
            const hasV = mode.includes("n") || mode.includes("s");
            let hw = hasH ? Math.max(minPx / 2, Math.abs(mx - cx0)) : (w0 / 2);
            let hh = hasV ? Math.max(minPx / 2, Math.abs(my - cy0)) : (h0 / 2);

            if (targetRatio > 0) {
                if (hasH && !hasV) {
                    hh = hw / targetRatio;
                } else if (hasV && !hasH) {
                    hw = hh * targetRatio;
                }
                [hw, hh] = fitRatioToMax(hw, hh, targetRatio, maxHW, maxHH);
            } else {
                hw = Math.min(hw, maxHW);
                hh = Math.min(hh, maxHH);
            }
            L = cx0 - hw; R = cx0 + hw;
            T = cy0 - hh; B = cy0 + hh;
        } else {
            const hasH = mode.includes("w") || mode.includes("e");
            const hasV = mode.includes("n") || mode.includes("s");
            if (hasH && hasV) {
                const ax = mode.includes("w") ? R0 : L0;
                const ay = mode.includes("n") ? B0 : T0;
                const maxW = mode.includes("w") ? ax : (W - ax);
                const maxH = mode.includes("n") ? ay : (H - ay);
                let dw = mode.includes("w") ? Math.max(minPx, ax - mx) : Math.max(minPx, mx - ax);
                let dh = mode.includes("n") ? Math.max(minPx, ay - my) : Math.max(minPx, my - ay);
                if (targetRatio > 0) {
                    [dw, dh] = fitRatioToMax(dw, dh, targetRatio, maxW, maxH);
                } else {
                    dw = Math.min(dw, maxW);
                    dh = Math.min(dh, maxH);
                }
                L = mode.includes("w") ? ax - dw : ax;
                R = mode.includes("w") ? ax : ax + dw;
                T = mode.includes("n") ? ay - dh : ay;
                B = mode.includes("n") ? ay : ay + dh;
            } else if (hasH) {
                const ax = mode.includes("w") ? R0 : L0;
                const maxW = mode.includes("w") ? ax : (W - ax);
                let dw = mode.includes("w") ? Math.max(minPx, ax - mx) : Math.max(minPx, mx - ax);
                if (targetRatio > 0) {
                    const maxH = 2 * Math.min(cy0, H - cy0);
                    const [fw, fh] = fitRatioToMax(dw, dw / targetRatio, targetRatio, maxW, maxH);
                    dw = fw;
                    T = cy0 - fh / 2;
                    B = cy0 + fh / 2;
                } else {
                    dw = Math.min(dw, maxW);
                }
                L = mode.includes("w") ? ax - dw : ax;
                R = mode.includes("w") ? ax : ax + dw;
            } else if (hasV) {
                const ay = mode.includes("n") ? B0 : T0;
                const maxH = mode.includes("n") ? ay : (H - ay);
                let dh = mode.includes("n") ? Math.max(minPx, ay - my) : Math.max(minPx, my - ay);
                if (targetRatio > 0) {
                    const maxW = 2 * Math.min(cx0, W - cx0);
                    const [fw, fh] = fitRatioToMax(dh * targetRatio, dh, targetRatio, maxW, maxH);
                    dh = fh;
                    L = cx0 - fw / 2;
                    R = cx0 + fw / 2;
                } else {
                    dh = Math.min(dh, maxH);
                }
                T = mode.includes("n") ? ay - dh : ay;
                B = mode.includes("n") ? ay : ay + dh;
            }
        }

        const x = Math.max(0, Math.min(1, L / W));
        const y = Math.max(0, Math.min(1, T / H));
        const w = Math.max(minPx / W, Math.min(1 - x, (R - L) / W));
        const h = Math.max(minPx / H, Math.min(1 - y, (B - T) / H));
        draftCrop = { x, y, w, h };
        syncUi();
    };

    cropLayer.addEventListener("pointerdown", event => {
        if (!editing || event.button !== 0) return;
        const bounds = canvas.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;

        event.preventDefault();
        event.stopPropagation();

        const px = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
        const py = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
        const handleEl = event.target.closest(".ahr-crop-handle");
        const insideBox = event.target.closest(".ahr-crop-box");

        let mode = "draw";
        if (handleEl) {
            mode = handleEl.dataset.handle;
        } else if (insideBox && !isFullRect(draftCrop)) {
            mode = "move";
        }

        dragging = {
            pointerId: event.pointerId,
            mode,
            startX: px,
            startY: py,
            lastClientX: event.clientX,
            lastClientY: event.clientY,
            init: { ...draftCrop },
            bounds,
        };
        cropLayer.classList.add("is-dragging");
        cropLayer.setPointerCapture?.(event.pointerId);
        updateModHighlight(event.shiftKey, event.altKey, event.ctrlKey || event.metaKey);
    });

    cropLayer.addEventListener("pointermove", event => {
        if (!dragging || event.pointerId !== dragging.pointerId) return;
        event.preventDefault();
        dragging.lastClientX = event.clientX;
        dragging.lastClientY = event.clientY;
        const mods = { shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey || event.metaKey };
        updateModHighlight(mods.shift, mods.alt, mods.ctrl);
        computeDragRect(event.clientX, event.clientY, mods);
    });

    const endDrag = event => {
        if (!dragging || (event && event.pointerId !== dragging.pointerId)) return;
        cropLayer.releasePointerCapture?.(dragging.pointerId);
        dragging = null;
        cropLayer.classList.remove("is-dragging");
        updateModHighlight(false, false, false);
    };
    cropLayer.addEventListener("pointerup", endDrag);
    cropLayer.addEventListener("pointercancel", endDrag);

    // Double-click image in view mode to quickly start/adjust crop
    canvas.addEventListener("dblclick", event => {
        if (!onSave || editing) return;
        event.preventDefault();
        event.stopPropagation();
        enterEdit();
    });

    editBtn.addEventListener("click", enterEdit);
    resetBtn.addEventListener("click", resetEdit);
    cancelBtn.addEventListener("click", cancelEdit);
    applyBtn.addEventListener("click", confirmEdit);

    const close = () => {
        if (closed) return;
        closed = true;
        document.removeEventListener("keydown", onKeyDown, true);
        document.removeEventListener("keyup", onKeyUp, true);
        overlay.remove();
        onClose?.();
    };

    const refreshModsFromKeyEvent = event => {
        if (!editing) return;
        const mods = { shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey || event.metaKey };
        updateModHighlight(mods.shift, mods.alt, mods.ctrl);
        if (dragging) {
            computeDragRect(dragging.lastClientX, dragging.lastClientY, mods);
        }
    };

    const onKeyUp = event => {
        if (closed) return;
        if (editing && (event.key === "Shift" || event.key === "Alt" || event.key === "Control" || event.key === "Meta")) {
            if (event.key === "Alt") event.preventDefault();
            refreshModsFromKeyEvent(event);
        }
    };

    const onKeyDown = event => {
        if (closed) return;
        if (editing) {
            if (event.key === "Shift" || event.key === "Alt" || event.key === "Control" || event.key === "Meta") {
                if (event.key === "Alt") event.preventDefault();
                refreshModsFromKeyEvent(event);
                return;
            }
            if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                confirmEdit();
                return;
            }
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelEdit();
                return;
            }
        } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
        }
    };

    closeBtn.addEventListener("click", close);
    overlay.addEventListener("pointerdown", event => { overlay._backdropDown = event.target === overlay; });
    overlay.addEventListener("click", event => {
        if (event.target === overlay && overlay._backdropDown && !editing) close();
    });
    for (const type of ["pointerdown", "mousedown", "wheel", "dblclick"]) {
        overlay.addEventListener(type, e => e.stopPropagation());
    }
    img.addEventListener("load", () => syncUi());

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    document.body.append(overlay);
    syncUi();

    return { overlay, close };
}
