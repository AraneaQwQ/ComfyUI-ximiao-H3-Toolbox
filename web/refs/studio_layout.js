// UI state lives on the panel root, never in workflow widgets.
const layouts = new WeakMap();
function state(root) {
    if (!layouts.has(root)) layouts.set(root, { open: new Map() });
    return layouts.get(root);
}

export function advanced(root, key, title, content) {
    const memory = state(root).open;
    const details = document.createElement("details");
    details.className = "h3-extra";
    details.open = memory.get(key) ?? false;
    const summary = document.createElement("summary");
    summary.textContent = title;
    details.append(summary, content);
    details.addEventListener("toggle", () => {
        if (root.contains(details)) memory.set(key, details.open);
    });
    return details;
}

export function studioLayout(root, split, bar, scale) {
    if (!document.getElementById("h3-studio-layout")) {
        const link = document.createElement("link");
        link.id = "h3-studio-layout";
        link.rel = "stylesheet";
        link.href = new URL("./studio_layout.css?v=20261227a", import.meta.url).href;
        document.head.append(link);
    }
    const memory = state(root);
    split.classList.add("h3-studio");
    bar.classList.add("h3-tools");
    scale.classList.add("h3-zoom");
    const imgTip = bar.querySelector(".hub-stage-tip.is-image");
    if (imgTip) {
        const sub = document.createElement("div");
        sub.className = "h3-tools-sub";
        sub.append(imgTip, scale);
        bar.append(sub);
    } else {
        bar.append(scale);
    }
    const grip = document.createElement("div");
    grip.className = "h3-divider";
    grip.tabIndex = 0;
    grip.title = "拖动或按左右键调整侧栏，双击或按 Home 恢复";
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-label", "调整侧栏宽度");
    grip.setAttribute("aria-orientation", "vertical");
    grip.setAttribute("aria-valuemin", "300");
    grip.setAttribute("aria-valuemax", "480");
    split.insertBefore(grip, split.lastElementChild);
    function resize(width) {
        memory.width = width == null ? null : Math.max(300, Math.min(480, Math.round(width)));
        if (memory.width) split.style.setProperty("--rail-size", memory.width + "px");
        else split.style.removeProperty("--rail-size");
        grip.setAttribute("aria-valuenow", String(memory.width ?? 360));
    }
    resize(memory.width);
    grip.onpointerdown = e => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove = e => {
        if (!grip.hasPointerCapture(e.pointerId)) return;
        const rect = split.getBoundingClientRect();
        if (rect.width) resize((e.clientX - rect.left) * split.clientWidth / rect.width);
    };
    grip.ondblclick = e => { e.stopPropagation(); resize(null); };
    grip.onkeydown = e => {
        if (!["ArrowLeft", "ArrowRight", "Home"].includes(e.key)) return;
        e.stopPropagation();
        e.preventDefault();
        resize(e.key === "Home" ? null : split.firstElementChild.offsetWidth + (e.key === "ArrowRight" ? 12 : -12));
    };
    split.addEventListener("pointerover", e => {
        const item = e.target.closest(".hub-img-name,.hub-aud-mini-name,.hub-row-note,.hub-vid-note-preview,.ahc-lib-name,.ahc-name,.ahc-mode-card small,.ahc-hud-main,.ahv3-card-name,.ahv3-lib-name");
        if (item && (!item.title || item.dataset.autoTip)) {
            item.title = item.value || item.textContent;
            item.dataset.autoTip = "1";
        }
    });
}
