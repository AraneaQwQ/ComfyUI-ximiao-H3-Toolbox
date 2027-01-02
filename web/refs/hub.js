import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { NODE_ID, PROMPT_NODE_ID, SINGLE_SETTINGS_NODE_ID, isGenerationSettingsNode, parseDocument, matchLibrary, secondsToLength } from "./refs_state.js";
import { RefHubPanel, IMAGE_SETTINGS } from "./panel.js";
import { Workbench } from "./v2_panel.js";
import { V2_ID } from "./v2_state.js";
import { SettingsPanel } from "./settings_panel.js";
import { TwoPassSigmasPanel } from "./sigmas_panel.js";
import { PromptPanel } from "./prompt_panel.js";
import { ClipPickerPanel, ClipSaverPanel } from "./clip_panel.js";
import { CLIP_PICKER_ID, CLIP_SAVER_ID, STAGE_PICKER_ID, STAGE_PICKER_MOTION_V2_ID, STAGE_SAVER_ID, STAGE_FIELDS } from "./clip_state.js";

const REF2V_NODE_ID = "AmiaomiaoH3_ReferenceToVideo";
const SIGMAS_NODE_ID = "AmiaomiaoH3_TwoPassSigmas";
const SIGMAS_FIELDS = ["scheduler", "first_steps", "second_steps", "extra_steps", "start_at_sigma", "end_at_sigma", "spacing"];
const MOTION_CONTEXT_NODE_ID = "AmiaomiaoH3_MiniMaxH3MotionContextClipStream";
const MOTION_CONTEXT_V2_NODE_ID = "AmiaomiaoH3_MiniMaxH3MotionContextClipStreamV2";
const OVERLAP_RESTORE_NODE_ID = "AmiaomiaoH3_MiniMaxH3OverlapRestoreClipStream";
const CONTEXT_FIELDS = ["context_length", "enable_audio_context", "audio_context_length"];
const HUB_CHANGED = "amiaomiao-h3-refs-changed";
const GUIDE_DURATION_CHANGED = "amiaomiao-h3-guide-duration-changed";
// Widgets the generation-settings node takes over on the Ref2V node while it is connected.
const SETTINGS_OVERRIDES = ["width", "height", "length", "follow_reference", "pad_reference"];
const SETTINGS_FIELDS = ["seconds", "follow_reference", "ratio", "orientation", "megapixels", "upscale",
    "pad_reference", "custom_width", "custom_height"];

function normalizeClipboardMetadata(nodeType) {
    const serialize = nodeType.prototype.onSerialize;
    nodeType.prototype.onSerialize = function (data) {
        const result = serialize?.apply(this, arguments);
        if (data.properties?.aux_id === null) {
            data.properties = { ...data.properties };
            delete data.properties.aux_id;
        }
        return result;
    };
}

if (!document.getElementById("amiaomiao-h3-refs-style")) {
    const link = document.createElement("link");
    link.id = "amiaomiao-h3-refs-style";
    link.rel = "stylesheet";
    link.href = new URL("./refs.css?v=20261227c", import.meta.url).href;
    document.head.append(link);
}

app.registerExtension({
    name: "Amiaomiao.H3.ReferenceHub",
    setup() {
        const queuePrompt = api.queuePrompt;
        if (typeof queuePrompt !== "function") return;
        api.queuePrompt = async function (...args) {
            try {
                return await queuePrompt.apply(this, args);
            } catch (error) {
                for (const node of Object.values(error?.response?.node_errors ?? {})) {
                    if (node.class_type !== "AmiaomiaoH3_MiniMaxClipStageError") continue;
                    for (const issue of node.errors ?? []) {
                        if (issue.type !== "custom_validation_failed" || issue.extra_info?.input_name !== "message") continue;
                        // First line of the backend message is the short title; show it instead of "message".
                        const title = String(issue.details ?? "").match(/H3 抽卡：([^\n]+)/)?.[1]?.trim();
                        if (title) issue.extra_info.input_name = title;
                    }
                }
                throw error;
            }
        };
    },
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name.startsWith("AmiaomiaoH3_")) normalizeClipboardMetadata(nodeType);
        if (nodeData.name === CLIP_PICKER_ID) nodeData.display_name = "H3 片段选择 v1";
        if (isGenerationSettingsNode(nodeData.name)) return registerSettingsNode(nodeType, nodeData.name === SINGLE_SETTINGS_NODE_ID);
        if (nodeData.name === SIGMAS_NODE_ID) return registerTwoPassSigmasNode(nodeType);
        if (nodeData.name === REF2V_NODE_ID) return registerRef2V(nodeType);
        if (nodeData.name === PROMPT_NODE_ID) return registerPromptNode(nodeType);
        if ([CLIP_PICKER_ID, STAGE_PICKER_ID, STAGE_PICKER_MOTION_V2_ID].includes(nodeData.name))
            return registerClipPicker(nodeType, nodeData.name !== CLIP_PICKER_ID, nodeData.name === STAGE_PICKER_MOTION_V2_ID);
        if (nodeData.name === CLIP_SAVER_ID || nodeData.name === STAGE_SAVER_ID) return registerClipSaver(nodeType);
        if ([MOTION_CONTEXT_NODE_ID, MOTION_CONTEXT_V2_NODE_ID].includes(nodeData.name))
            return registerMotionContext(nodeType, nodeData.name === MOTION_CONTEXT_V2_NODE_ID);
        if (nodeData.name === OVERLAP_RESTORE_NODE_ID) return registerOverlapRestore(nodeType);
        const v2 = nodeData.name === V2_ID;
        if (!v2 && nodeData.name !== NODE_ID) return;
        const Panel = v2 ? Workbench : RefHubPanel;
        if (v2) {
            const serialize = nodeType.prototype.onSerialize;
            nodeType.prototype.onSerialize = function (data) {
                const result = serialize?.apply(this, arguments);
                const panel = this.h3RefHub;
                if (panel) {
                    data.properties = {...data.properties, h3_v2_layout:panel.layout()};
                }
                return result;
            };
        }
        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = created?.apply(this, arguments);
            const field = this.widgets?.find(widget => widget.name === "references");
            if (!field) return result;
            field.options = { ...field.options, hidden: true };
            // Image-only settings live on the image page; the widgets stay (hidden) so saved
            // workflows keep their values in place and the backend reads them as before.
            const settingWidgets = new Map();
            for (const name of IMAGE_SETTINGS) {
                const widget = this.widgets?.find(item => item.name === name);
                if (!widget) continue;
                widget.options = { ...widget.options, hidden: true };
                settingWidgets.set(name, widget);
            }
            const panel = new Panel({
                api, value: field.value,
                onChange: value => {
                    field.value = value;
                    app.graph?.setDirtyCanvas(true, true);
                    window.dispatchEvent(new CustomEvent(HUB_CHANGED));
                },
                settings: settingWidgets.size === IMAGE_SETTINGS.length ? {
                    get: name => settingWidgets.get(name)?.value,
                    set: (name, value) => {
                        const widget = settingWidgets.get(name);
                        if (!widget) return;
                        widget.value = value;
                        widget.callback?.(value);
                        app.graph?.setDirtyCanvas(true, true);
                    },
                } : null,
            });
            this.h3RefHub = panel;
            const widget = this.addDOMWidget("h3_ref_hub", "h3-ref-hub", panel.root, {
                serialize: false, hideOnZoom: false, getMinHeight: () => 420,
            });
            widget.serialize = false;
            this.size = v2 ? [Math.max(this.size[0], 880), Math.max(this.size[1], 1100)]
                : [Math.max(this.size[0], 920), Math.max(this.size[1], 800)];
            return result;
        };
        const configure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = configure?.apply(this, arguments);
            const field = this.widgets?.find(widget => widget.name === "references");
            if (field) this.h3RefHub?.load(field.value, this.properties?.h3_v2_layout);
            window.dispatchEvent(new CustomEvent(HUB_CHANGED));
            return result;
        };
        const executed = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            const result = executed?.apply(this, arguments);
            this.h3RefHub?.showResults(message);
            return result;
        };
        const removed = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this.h3RefHub?.dispose();
            return removed?.apply(this, arguments);
        };
    },
});

function registerSettingsNode(nodeType, singlePass) {
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        const widgets = new Map();
        for (const name of SETTINGS_FIELDS) {
            if (singlePass && name === "upscale") continue;
            const widget = this.widgets?.find(item => item.name === name);
            if (!widget) return result;  // unexpected schema: leave the plain widgets visible
            widgets.set(name, widget);
        }
        for (const widget of widgets.values()) widget.options = { ...widget.options, hidden: true };
        this.h3GuideDurationFrames = () => {
            const seconds = Number(widgets.get("seconds").value);
            return !widgets.get("follow_reference").value && Number.isFinite(seconds) && seconds > 0
                ? secondsToLength(seconds) : 0;
        };
        const panel = new SettingsPanel({
            get: name => widgets.get(name)?.value,
            set: (name, value) => {
                const widget = widgets.get(name);
                if (!widget) return;
                widget.value = value;
                widget.callback?.(value);
                if (name === "seconds" || name === "follow_reference") {
                    window.dispatchEvent(new CustomEvent(GUIDE_DURATION_CHANGED, { detail: this }));
                }
                app.graph?.setDirtyCanvas(true, true);
            },
        }, { singlePass });
        this.h3Settings = panel;
        const refreshReference = () => updateSettingsReference(this);
        this.h3SettingsReferenceRefresh = refreshReference;
        window.addEventListener(HUB_CHANGED, refreshReference);
        queueMicrotask(refreshReference);
        const widget = this.addDOMWidget("h3_settings", "h3-settings", panel.root, {
            serialize: false, hideOnZoom: false, margin: 10, getMinHeight: () => 360,
        });
        widget.serialize = false;
        this.size = [Math.max(this.size[0], 496), Math.max(this.size[1], singlePass ? 830 : 710)];
        return result;
    };
    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const result = configure?.apply(this, arguments);
        this.h3Settings?.render();  // widget values were restored after the panel was built
        requestAnimationFrame(() => this.h3SettingsReferenceRefresh?.());
        return result;
    };
    const connections = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
        const result = connections?.apply(this, arguments);
        this.h3SettingsReferenceRefresh?.();
        return result;
    };
    const removed = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
        window.removeEventListener(HUB_CHANGED, this.h3SettingsReferenceRefresh);
        this.h3Settings?.dispose?.();
        return removed?.apply(this, arguments);
    };
}

function registerTwoPassSigmasNode(nodeType) {
    const COLLAPSED_MIN = 248;
    const EXPANDED_MIN = 432;
    const EXPAND_DELTA = 188;

    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        const widgets = new Map();
        for (const name of SIGMAS_FIELDS) {
            const widget = this.widgets?.find(item => item.name === name);
            if (!widget) return result;
            widgets.set(name, widget);
        }
        for (const widget of widgets.values()) widget.options = { ...widget.options, hidden: true };

        let collapsedHeight = null;
        const panel = new TwoPassSigmasPanel({
            get: name => widgets.get(name)?.value,
            set: (name, value) => {
                const widget = widgets.get(name);
                if (!widget) return;
                widget.value = value;
                widget.callback?.(value);
                app.graph?.setDirtyCanvas(true, true);
            },
            options: name => {
                const values = widgets.get(name)?.options?.values;
                return Array.isArray(values) ? values : [];
            },
            isLinked: name => Boolean(this.inputs?.find(port => port.name === name)?.link != null),
        }, {
            onToggleAdvanced: open => {
                if (open) {
                    collapsedHeight = this.size[1];
                    this.size = [this.size[0], Math.max(this.size[1] + EXPAND_DELTA, EXPANDED_MIN + 94)];
                } else if (collapsedHeight != null) {
                    this.size = [this.size[0], Math.max(COLLAPSED_MIN + 88, collapsedHeight)];
                    collapsedHeight = null;
                }
                app.graph?.setDirtyCanvas(true, true);
            },
        });

        this.h3TwoPassSigmas = panel;
        const domWidget = this.addDOMWidget("h3_two_pass_sigmas", "h3-two-pass-sigmas", panel.root, {
            serialize: false,
            hideOnZoom: false,
            margin: 8,
            getMinHeight: () => (panel.isExpanded() ? EXPANDED_MIN : COLLAPSED_MIN),
        });
        domWidget.serialize = false;
        this.size = [Math.max(this.size[0], 350), Math.max(this.size[1], 338)];
        return result;
    };

    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const result = configure?.apply(this, arguments);
        this.h3TwoPassSigmas?.render();
        return result;
    };
    const connections = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
        const result = connections?.apply(this, arguments);
        this.h3TwoPassSigmas?.render();
        return result;
    };
    const removed = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
        this.h3TwoPassSigmas?.dispose?.();
        return removed?.apply(this, arguments);
    };
}

async function updateSettingsReference(node) {
    const panel = node.h3Settings;
    if (!panel) return;
    const ticket = {};
    node.h3SettingsReferenceTicket = ticket;
    const hub = upstreamHub(node);
    const card = hub ? parseDocument(hub.widgets?.find(widget => widget.name === "references")?.value).videos.find(item => !item.skip) : null;
    if (!card?.segment_id) {
        panel.setReference({ status: "missing", text: "当前没有启用的参考视频" });
        return;
    }
    panel.setReference({ status: "loading", text: "正在读取 Video 1 时长…" });
    try {
        const path = card.source === "uploads"
            ? `/amiaomiao_h3/lvm/uploads?project=${encodeURIComponent(card.project)}`
            : `/amiaomiao_h3/lvm/segments?project=${encodeURIComponent(card.project)}`;
        const data = await fetchJson(path);
        if (node.h3SettingsReferenceTicket !== ticket) return;
        const records = (card.source === "uploads" ? data.videos : data.segments) || [];
        const { record } = matchLibrary(card, records);
        const name = card.name || record?.original_name || record?.label || "Video 1";
        const exact = Number(record?.frames) || 0;
        const estimate = Math.round((Number(record?.duration_sec) || 0) * 24);
        if (exact > 0) panel.setReference({ status: "ready", frames: exact, name, text: `Video 1：${name} · ${exact} 帧` });
        else if (estimate > 0) panel.setReference({ status: "estimate", frames: estimate, name, text: `Video 1：${name} · 约 ${estimate} 帧（运行时按实际解码帧数）` });
        else panel.setReference({ status: "missing", label: "时长未知", text: "读不到 Video 1 的时长，请重新选择视频" });
    } catch (error) {
        if (node.h3SettingsReferenceTicket === ticket) {
            panel.setReference({ status: "missing", label: "时长未知", text: `读不到 Video 1：${error.message}` });
        }
    }
}

// While 生成设置 is connected, the Ref2V widgets it replaces are hidden so there is one source.
function registerRef2V(nodeType) {
    const sync = node => {
        const linked = node.inputs?.some(input => input.name === "settings" && input.link != null);
        let changed = false;
        for (const widget of node.widgets || []) {
            if (widget.name === "sampling_pass") {
                if (!!widget.options?.hidden === linked) { widget.options = { ...widget.options, hidden: !linked }; changed = true; }
                continue;
            }
            if (!SETTINGS_OVERRIDES.includes(widget.name)) continue;
            if (!!widget.options?.hidden !== linked) { widget.options = { ...widget.options, hidden: linked }; changed = true; }
        }
        if (changed) {
            node.setSize?.([node.size[0], node.computeSize?.()[1] ?? node.size[1]]);
            app.graph?.setDirtyCanvas(true, true);
        }
    };
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        sync(this);
        return result;
    };
    const connections = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
        const result = connections?.apply(this, arguments);
        sync(this);
        if (arguments[0] === 1 && this.inputs?.[arguments[1]]?.name === "settings") {
            window.dispatchEvent(new CustomEvent(GUIDE_DURATION_CHANGED, { detail: this }));
        }
        return result;
    };
    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const result = configure?.apply(this, arguments);
        sync(this);
        return result;
    };
}

// The hub feeding a node's "refs" input, following reroutes and bypassed pass-through nodes.
function upstreamHub(node, inputName = "refs", seen = new Set()) {
    const graph = node?.graph || app.graph;
    const input = node?.inputs?.find(item => item.name === inputName) ?? node?.inputs?.find(item => item.type === "H3_REFS");
    const link = input?.link != null ? (graph?.links?.get?.(input.link) ?? graph?.links?.[input.link]) : null;
    const origin = link ? graph.getNodeById(link.origin_id) : null;
    if (!origin || seen.has(origin.id)) return null;
    seen.add(origin.id);
    if (origin.type === NODE_ID || origin.type === V2_ID) return origin;
    if (origin.type === "Reroute" || origin.mode === 4) {
        const pass = origin.inputs?.find(item => item.link != null && (item.type === "H3_REFS" || item.type === "*"));
        return pass ? upstreamHub(origin, pass.name, seen) : null;
    }
    return null;
}

const LLM_WIDGET_META = [
    ["llm_model", "LLM 模型", "combo"],
    ["llm_mmproj", "视觉投影 (mmproj)", "combo"],
    ["llm_system_prompt", "系统提示词预设", "combo"],
    ["llm_custom_sys_mode", "自定义预设模式", "combo"],
    ["llm_custom_system_prompt", "自定义 AI 预设提示词", "textarea"],
    ["llm_cache_enabled", "缓存相同输入结果", "bool"],
    ["llm_lock_last", "锁定上次推理结果", "bool"],
    ["llm_language", "镜头语言 (language)", "combo"],
    ["llm_shot_type", "景别 (shot_type)", "combo"],
    ["llm_perspective", "视角 (perspective)", "combo"],
    ["llm_lens_optics", "镜头光学 (lens_optics)", "combo"],
    ["llm_camera_movement", "运镜 (camera_movement)", "combo"],
    ["llm_max_tokens", "最大 Tokens", "number"],
    ["llm_temperature", "温度 (temp)", "number"],
    ["llm_top_p", "Top-P", "number"],
    ["llm_top_k", "Top-K", "number"],
    ["llm_repeat_penalty", "重复惩罚", "number"],
    ["llm_ctx_size", "上下文 (ctx)", "number"],
    ["llm_memory_mode", "显存模式", "combo"],
    ["llm_n_gpu_layers", "GPU 层数", "number"],
    ["llm_n_cpu_moe_layers", "CPU MoE 层数", "number"],
    ["llm_seed", "种子 (-1随机)", "number"],
    ["llm_timeout_seconds", "超时 (秒)", "number"],
    ["llm_reasoning", "思考模式", "combo"],
    ["llm_ref_max_height", "拼图高度 (0=原图)", "number"],
    ["llm_draw_ref_labels", "拼图标注编号", "bool"],
    ["llm_clean_gpu_after", "推理后清理显存", "bool"],
    ["llm_extra_args", "额外参数", "text"],
];

function buildLlmControlPanel(node, promptPanel) {
    const widgetMap = new Map();
    const allNames = ["use_local_llm", ...LLM_WIDGET_META.map(m => m[0])];
    for (const name of allNames) {
        const w = node.widgets?.find(item => item.name === name);
        if (!w) continue;
        widgetMap.set(name, w);
        w.options = { ...w.options, hidden: true };
        w.computeSize = () => [0, -4];
        if (w.element) w.element.style.display = "none";
    }

    const root = document.createElement("div");
    root.style.cssText = "position:relative;flex:none;height:44px;min-height:44px;max-height:44px;box-sizing:border-box;display:flex;align-items:center;padding:0 12px;border-top:1px solid var(--ahr-line, rgba(255,255,255,0.08));background:var(--ahr-panel, rgba(16,21,32,0.92));";

    const bar = document.createElement("div");
    bar.style.cssText = "width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;";

    const enableWidget = widgetMap.get("use_local_llm");
    const toggleGroup = document.createElement("div");
    toggleGroup.className = "ahp-templates";
    toggleGroup.style.cssText = "height:28px;";
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "ahp-tool";
    toggleBtn.style.cssText = "padding:0 12px;gap:7px;cursor:pointer;font-weight:700;";
    const dot = document.createElement("span");
    dot.className = "ahp-conn-dot";
    const toggleLabel = document.createElement("span");
    toggleBtn.append(dot, toggleLabel);

    const helpBtn = document.createElement("button");
    helpBtn.type = "button";
    helpBtn.className = "ahp-tool";
    helpBtn.style.cssText = "width:28px;padding:0;cursor:pointer;font-weight:800;";
    helpBtn.textContent = "?";
    helpBtn.title = "查看本地推理流程说明";

    toggleGroup.append(toggleBtn, helpBtn);

    const renderToggle = () => {
        const on = Boolean(enableWidget?.value);
        toggleBtn.classList.toggle("is-on", on);
        toggleLabel.textContent = on ? "本地推理：已开启" : "本地推理：已关闭";
        dot.style.background = on ? "var(--ahr-accent, #7c9cff)" : "var(--ahr-faint, #64748b)";
    };
    renderToggle();
    toggleBtn.addEventListener("click", () => {
        if (enableWidget) enableWidget.value = !enableWidget.value;
        renderToggle();
        app.graph?.setDirtyCanvas(true, false);
    });

    const rightGroup = document.createElement("div");
    rightGroup.className = "ahp-templates";
    rightGroup.style.cssText = "height:28px;";

    const resultBtn = document.createElement("button");
    resultBtn.type = "button";
    resultBtn.className = "ahp-tool";
    resultBtn.style.cssText = "padding:0 10px;cursor:pointer;font-weight:600;";
    resultBtn.textContent = "上次结果";
    resultBtn.title = "查看上次本地 LLM 推理结果，并可复制或回填到输入框";

    const advBtn = document.createElement("button");
    advBtn.type = "button";
    advBtn.className = "ahp-tool";
    advBtn.style.cssText = "padding:0 12px;cursor:pointer;font-weight:600;gap:5px;";
    advBtn.textContent = "高级选项 ▾";
    rightGroup.append(resultBtn, advBtn);

    bar.append(toggleGroup, rightGroup);
    root.append(bar);

    const popoverStyle = "display:none;position:absolute;left:12px;right:12px;bottom:calc(100% + 6px);z-index:45;padding:12px 14px;border-radius:10px;border:1px solid var(--ahr-line-strong, rgba(255,255,255,0.14));background:var(--ahr-panel, #141925);color:var(--ahr-text, #eef2f8);box-shadow:0 14px 36px rgba(0,0,0,0.52);";

    // Help popover
    const helpPop = document.createElement("div");
    helpPop.style.cssText = popoverStyle + "width:min(460px, calc(100% - 24px));right:auto;font-size:12px;line-height:1.6;";
    helpPop.innerHTML =
        "<div style='font-weight:800;margin-bottom:6px;color:var(--ahr-accent, #7c9cff);'>本地推理（LLM）是如何工作的？</div>" +
        "<ol style='margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;'>" +
        "<li><b>读取文字指令</b>：使用上方「提示词」输入框里的文字；若留空则自动用 <code>Describe this image in detail.</code>。</li>" +
        "<li><b>附加镜头语言</b>：把「高级选项」中选中的景别 / 视角 / 镜头光学 / 运镜（非 none）按 EN/CN 追加到指令末尾。</li>" +
        "<li><b>自动拼接参考图</b>：若连接了「H3 参考素材」且有启用图片，会自动拼成带 <code>&lt;Picture N&gt;</code> 标注的图送入视觉投影 (mmproj)；无图时自动走纯文本推理。</li>" +
        "<li><b>系统提示词</b>：支持 <b>追加 / 覆盖</b> 模式，可保留基础预设文件并在末尾追加自定义要求。</li>" +
        "<li><b>缓存与锁定</b>：支持按输入缓存结果，或开启「锁定上次推理结果」抽卡时直接跳过重复推理。</li>" +
        "</ol>";

    // Last inference result popover (#1)
    let lastResultText = node.properties?.h3_llm_last_result || "";
    const resultPop = document.createElement("div");
    resultPop.style.cssText = popoverStyle + "flex-direction:column;gap:8px;max-height:360px;";
    const resultHead = document.createElement("div");
    resultHead.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
    const resultTitle = document.createElement("span");
    resultTitle.textContent = "上次推理结果";
    resultTitle.style.cssText = "font-weight:800;font-size:12px;color:var(--ahr-accent, #7c9cff);";
    const resultActs = document.createElement("div");
    resultActs.className = "ahp-templates";
    resultActs.style.cssText = "height:26px;";
    const copyResBtn = document.createElement("button");
    copyResBtn.type = "button"; copyResBtn.className = "ahp-tool"; copyResBtn.style.cssText = "padding:0 10px;cursor:pointer;"; copyResBtn.textContent = "复制";
    const fillResBtn = document.createElement("button");
    fillResBtn.type = "button"; fillResBtn.className = "ahp-tool"; fillResBtn.style.cssText = "padding:0 10px;cursor:pointer;"; fillResBtn.textContent = "填入输入框";
    resultActs.append(copyResBtn, fillResBtn);
    resultHead.append(resultTitle, resultActs);
    const resultArea = document.createElement("textarea");
    resultArea.readOnly = true;
    resultArea.placeholder = "还没有推理结果。开启本地推理并运行一次后，这里会显示 AI 实际生成的提示词。";
    resultArea.value = lastResultText;
    resultArea.style.cssText = "width:100%;box-sizing:border-box;min-height:140px;max-height:260px;resize:vertical;padding:8px;border-radius:6px;border:1px solid var(--ahr-line, rgba(255,255,255,0.1));background:var(--ahr-bg, #0e121b);color:var(--ahr-text, #eef2f8);font-size:12px;line-height:1.5;";
    copyResBtn.addEventListener("click", async () => {
        if (!resultArea.value) return;
        try { await navigator.clipboard.writeText(resultArea.value); copyResBtn.textContent = "已复制"; setTimeout(() => { copyResBtn.textContent = "复制"; }, 1200); } catch {}
    });
    fillResBtn.addEventListener("click", () => {
        if (!resultArea.value) return;
        const field = node.widgets?.find(w => w.name === "text");
        if (field) field.value = resultArea.value;
        promptPanel?.setValue?.(resultArea.value);
        app.graph?.setDirtyCanvas(true, false);
    });
    resultPop.append(resultHead, resultArea);

    // Floating overlay drawer anchored above the fixed 44px footer -> NEVER changes node or bar size!
    const drawer = document.createElement("div");
    drawer.style.cssText = popoverStyle + "max-height:400px;overflow-y:auto;grid-template-columns:1fr 1fr;gap:8px 10px;";

    const syncers = [renderToggle];
    const selectEls = new Map();
    const ctrlStyle = "width:100%;box-sizing:border-box;height:28px;padding:0 8px;border-radius:6px;border:1px solid var(--ahr-line, rgba(255,255,255,0.1));background:var(--ahr-bg, #0e121b);color:var(--ahr-text, #eef2f8);font-size:calc(11.5px * var(--h3-font-scale, 1));";

    const refillSelect = (sel, opts, current) => {
        sel.replaceChildren();
        for (const val of opts) {
            const opt = document.createElement("option");
            opt.value = val; opt.textContent = val;
            sel.append(opt);
        }
        sel.value = opts.includes(current) ? current : (opts[0] ?? "");
    };

    for (const [name, labelText, kind] of LLM_WIDGET_META) {
        const w = widgetMap.get(name);
        if (!w) continue;
        const cell = document.createElement("div");
        const isFull = [
            "llm_model", "llm_mmproj", "llm_system_prompt", "llm_custom_system_prompt",
            "llm_lens_optics", "llm_camera_movement", "llm_extra_args",
        ].includes(name);
        cell.style.cssText = isFull
            ? "grid-column:1 / -1;display:flex;flex-direction:column;gap:3px;"
            : "display:flex;flex-direction:column;gap:3px;";
        const lbl = document.createElement("span");
        lbl.textContent = labelText;
        lbl.style.cssText = "font-size:calc(11px * var(--h3-font-scale, 1));color:var(--ahr-muted, #94a3b8);font-weight:600;";

        if (kind === "combo") {
            const sel = document.createElement("select");
            sel.className = "ahp-lang";
            sel.style.cssText = ctrlStyle;
            const opts = Array.isArray(w.options?.values) ? w.options.values : [];
            refillSelect(sel, opts, w.value ?? "");
            sel.addEventListener("change", () => { w.value = sel.value; app.graph?.setDirtyCanvas(true, false); });
            syncers.push(() => { sel.value = w.value ?? ""; });
            selectEls.set(name, { sel, w });
            if (name === "llm_model") {
                // Feature #4: Hot-refresh models/mmproj/system_prompts without restarting ComfyUI
                const rowWrap = document.createElement("div");
                rowWrap.style.cssText = "display:flex;gap:6px;align-items:center;";
                const refreshBtn = document.createElement("button");
                refreshBtn.type = "button";
                refreshBtn.className = "ahp-tool";
                refreshBtn.style.cssText = "flex:none;width:28px;height:28px;padding:0;border-radius:6px;border:1px solid var(--ahr-line, rgba(255,255,255,0.1));cursor:pointer;";
                refreshBtn.textContent = "↻";
                refreshBtn.title = "免重启刷新 LLM 模型、mmproj 和系统提示词列表";
                refreshBtn.addEventListener("click", async () => {
                    refreshBtn.disabled = true;
                    try {
                        const data = await fetchJson("/amiaomiao_h3/llm_options");
                        for (const [k, listKey] of [["llm_model", "models"], ["llm_mmproj", "mmprojs"], ["llm_system_prompt", "system_prompts"]]) {
                            const entry = selectEls.get(k);
                            const vals = data?.[listKey];
                            if (entry && Array.isArray(vals) && vals.length) {
                                entry.w.options = { ...entry.w.options, values: vals };
                                refillSelect(entry.sel, vals, entry.w.value);
                                entry.w.value = entry.sel.value;
                            }
                        }
                    } catch (err) {
                        console.warn("[H3 Prompt] 刷新模型列表失败:", err);
                    } finally {
                        refreshBtn.disabled = false;
                    }
                });
                rowWrap.append(sel, refreshBtn);
                cell.append(lbl, rowWrap);
            } else {
                cell.append(lbl, sel);
            }
        } else if (kind === "textarea") {
            const ta = document.createElement("textarea");
            ta.rows = 4;
            ta.placeholder = "例如：请结合参考图自由发挥，输出一段电影级视频提示词，包含主体动作、运镜、光影和环境音…（非空时按「自定义预设模式」追加或覆盖）";
            ta.style.cssText = "width:100%;box-sizing:border-box;min-height:76px;resize:vertical;padding:6px 8px;border-radius:6px;border:1px solid var(--ahr-line, rgba(255,255,255,0.1));background:var(--ahr-bg, #0e121b);color:var(--ahr-text, #eef2f8);font-size:calc(11.5px * var(--h3-font-scale, 1));line-height:1.45;";
            ta.value = w.value ?? "";
            ta.addEventListener("input", () => { w.value = ta.value; app.graph?.setDirtyCanvas(true, false); });
            syncers.push(() => { ta.value = w.value ?? ""; });
            cell.append(lbl, ta);
        } else if (kind === "bool") {
            cell.style.cssText = "display:flex;align-items:center;justify-content:flex-start;padding-top:14px;";
            const b = document.createElement("button");
            b.type = "button";
            b.className = "ahp-tool";
            b.style.cssText = "height:26px;padding:0 10px;border-radius:7px;border:1px solid color-mix(in srgb, var(--ahr-text, #eef2f8) 14%, transparent);cursor:pointer;font-size:11px;gap:5px;";
            const renderBool = () => {
                const on = Boolean(w.value);
                b.classList.toggle("is-on", on);
                b.textContent = `${on ? "✓ " : ""}${labelText}`;
            };
            renderBool();
            b.addEventListener("click", () => {
                w.value = !w.value;
                renderBool();
                app.graph?.setDirtyCanvas(true, false);
            });
            syncers.push(renderBool);
            cell.append(b);
        } else if (kind === "number") {
            const inp = document.createElement("input");
            inp.type = "number";
            inp.style.cssText = ctrlStyle;
            if (w.options?.min !== undefined) inp.min = w.options.min;
            if (w.options?.max !== undefined) inp.max = w.options.max;
            if (w.options?.step !== undefined) inp.step = w.options.step;
            inp.value = w.value ?? "";
            inp.addEventListener("change", () => {
                const v = Number(inp.value);
                if (!Number.isNaN(v)) w.value = v;
                app.graph?.setDirtyCanvas(true, false);
            });
            syncers.push(() => { inp.value = w.value ?? ""; });
            cell.append(lbl, inp);
        } else {
            const inp = document.createElement("input");
            inp.type = "text";
            inp.style.cssText = ctrlStyle;
            inp.value = w.value ?? "";
            inp.addEventListener("input", () => { w.value = inp.value; app.graph?.setDirtyCanvas(true, false); });
            syncers.push(() => { inp.value = w.value ?? ""; });
            cell.append(lbl, inp);
        }
        drawer.append(cell);
    }

    let mode = ""; // "", "adv", "help", "res"
    const setMode = next => {
        mode = mode === next ? "" : next;
        drawer.style.display = mode === "adv" ? "grid" : "none";
        helpPop.style.display = mode === "help" ? "block" : "none";
        resultPop.style.display = mode === "res" ? "flex" : "none";
        advBtn.classList.toggle("is-on", mode === "adv");
        advBtn.textContent = mode === "adv" ? "高级选项 ▴" : "高级选项 ▾";
        helpBtn.classList.toggle("is-on", mode === "help");
        resultBtn.classList.toggle("is-on", mode === "res");
    };
    advBtn.addEventListener("click", () => setMode("adv"));
    helpBtn.addEventListener("click", () => setMode("help"));
    resultBtn.addEventListener("click", () => setMode("res"));

    root.append(helpPop, resultPop, drawer);
    return {
        root,
        isOpen: () => mode === "adv",
        setLastResult: text => {
            lastResultText = text || "";
            resultArea.value = lastResultText;
            node.properties = { ...node.properties, h3_llm_last_result: lastResultText };
        },
        sync: () => {
            syncers.forEach(fn => fn());
            resultArea.value = node.properties?.h3_llm_last_result || lastResultText || "";
        },
    };
}

function registerPromptNode(nodeType) {
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        const field = this.widgets?.find(widget => widget.name === "text");
        if (!field) return result;
        field.options = { ...field.options, hidden: true };
        // the stock multiline widget keeps its own textarea in the DOM; hide that too
        if (field.element) field.element.style.display = "none";
        const panel = new PromptPanel({
            value: field.value,
            url: path => api.apiURL(path),
            onChange: value => { field.value = value; app.graph?.setDirtyCanvas(true, false); },
            // a node property: saved with the workflow, no backend widget to shift
            language: {
                get: () => this.properties?.h3_dialogue_language || "auto",
                set: value => { this.properties = { ...this.properties, h3_dialogue_language: value }; },
            },
            source: () => {
                const hub = upstreamHub(this);
                const raw = hub?.widgets?.find(widget => widget.name === "references")?.value;
                return hub ? { doc: parseDocument(raw), title: hub.title } : null;
            },
        });
        this.h3Prompt = panel;
        this.h3PromptRefresh = () => panel.refresh();
        window.addEventListener(HUB_CHANGED, this.h3PromptRefresh);
        const widget = this.addDOMWidget("h3_prompt", "h3-prompt", panel.root, {
            serialize: false, hideOnZoom: false, getMinHeight: () => 240,
        });
        widget.serialize = false;
        const llmPanel = buildLlmControlPanel(this, panel);
        this.h3PromptLlm = llmPanel;
        // Mount INSIDE panel.root (.ahr.ahp) so it shares exact theme tokens & fixed 44px height with zero gray gap!
        panel.root.append(llmPanel.root);
        this.size = [Math.max(this.size[0], 720), Math.max(this.size[1], 500)];
        return result;
    };
    const executed = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
        const result = executed?.apply(this, arguments);
        const res = message?.h3_llm_result?.[0];
        if (typeof res === "string") this.h3PromptLlm?.setLastResult(res);
        return result;
    };
    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const result = configure?.apply(this, arguments);
        const field = this.widgets?.find(widget => widget.name === "text");
        if (field) this.h3Prompt?.setValue(field.value ?? "");
        this.h3Prompt?.setLanguage(this.properties?.h3_dialogue_language || "auto");
        this.h3PromptLlm?.sync();
        // links are restored after every node is configured
        requestAnimationFrame(() => this.h3Prompt?.refresh());
        return result;
    };
    const connections = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
        const result = connections?.apply(this, arguments);
        this.h3Prompt?.refresh();
        return result;
    };
    const removed = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
        window.removeEventListener(HUB_CHANGED, this.h3PromptRefresh);
        this.h3Prompt?.dispose();
        return removed?.apply(this, arguments);
    };
}

async function fetchJson(path, options) {
    const response = await api.fetchApi(path, { cache: "no-store", ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
    return data;
}

const PICKER_FIELDS = ["project_name", "mode", "clip_selection", "passes", ...CONTEXT_FIELDS];

function stagePickerFeeds(node, linkId, seen = new Set()) {
    const graph = node.graph;
    const link = graph?.getLink?.(linkId) ?? graph?.links?.[linkId];
    const source = link && graph.getNodeById(link.origin_id);
    if (!source || seen.has(source)) return false;
    if ([STAGE_PICKER_ID, STAGE_PICKER_MOTION_V2_ID].includes(source.type)) return source.mode === 0;
    seen.add(source);
    if (source.type === "GetNode" && source.mode === 0) {
        const setter = source.findSetter?.(graph) ?? graph._nodes?.find(candidate =>
            candidate.type === "SetNode" && candidate.widgets?.[0]?.value === source.widgets?.[0]?.value);
        return setter ? stagePickerFeeds(setter, setter.inputs?.[link.origin_slot]?.link, seen) : false;
    }
    if (source.type === "Reroute") return stagePickerFeeds(source, source.inputs?.[0]?.link, seen);
    return false;
}

function registerMotionContext(nodeType, motionV2) {
    // Keep saved values so standalone nodes and old workflows can still use the local settings.
    const sync = node => {
        const linkId = node.inputs?.find(input => input.name === "link")?.link;
        const linked = linkId != null;
        const autoHold = motionV2 && linked && stagePickerFeeds(node, linkId);
        for (const widget of node.widgets || []) {
            if (CONTEXT_FIELDS.includes(widget.name)) widget.options.hidden = linked;
            if (motionV2 && widget.name === "defer_hold") widget.options.hidden = autoHold;
        }
        node.setDirtyCanvas?.(true, true);
    };
    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const result = configure?.apply(this, arguments);
        queueMicrotask(() => sync(this));
        return result;
    };
    const connections = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function (kind, index) {
        const result = connections?.apply(this, arguments);
        if (kind === 1 && this.inputs?.[index]?.name === "link")
            queueMicrotask(() => sync(this));
        return result;
    };
}

function registerOverlapRestore(nodeType) {
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        const follow = this.widgets?.find(widget => widget.name === "color_follow_overlap");
        if (follow) follow.value = true;
        return result;
    };
    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
        const result = configure?.apply(this, arguments);
        const index = this.widgets?.findIndex(widget => widget.name === "color_follow_overlap");
        if (index >= 0 && info?.widgets_values?.[index] == null) this.widgets[index].value = false;
        return result;
    };
}

function registerClipPicker(nodeType, stageWorkflow, motionV2) {
    nodeType.prototype.setSizeForImage = function () {};
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        const widgets = new Map();
        for (const name of [...PICKER_FIELDS, ...(stageWorkflow ? STAGE_FIELDS : []), ...(motionV2 ? ["hold_mode", "geiru_drop"] : [])]) {
            const widget = this.widgets?.find(item => item.name === name);
            if (!widget && CONTEXT_FIELDS.includes(name)) continue;
            if (!widget) return result;
            widgets.set(name, widget);
        }
        for (const widget of widgets.values()) widget.options = { ...widget.options, hidden: true };
        const panel = new ClipPickerPanel({
            url: path => api.apiURL(path), fetchJson, stageWorkflow,
            fields: {
                get: name => widgets.get(name)?.value,
                set: (name, value) => {
                    const widget = widgets.get(name);
                    if (!widget) return;
                    widget.value = value;
                    widget.callback?.(value);
                    app.graph?.setDirtyCanvas(true, false);
                },
            },
        });
        this.h3ClipPicker = panel;
        const widget = this.addDOMWidget("h3_clip_picker", "h3-clip-picker", panel.root, {
            serialize: false, hideOnZoom: false, getMinHeight: () => 360,
        });
        widget.serialize = false;
        this.size = [Math.max(this.size[0], 880), Math.max(this.size[1], 680)];
        // folder names drop characters other than letters, digits, space, _ and -
        const folder = name => String(name || "").replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "Default_Project";
        this.h3ClipChanged = event => {
            const project = event?.detail?.project;
            if (!project || folder(project) === folder(widgets.get("project_name")?.value)) panel.reload({ projects: true });
            else panel.projects = null;  // another project's count changed
        };
        // Savers (v2 and the old ones' delete/lock routes) announce changes per project;
        // only those reload the wall, so unrelated runs cost no request.
        api.addEventListener("amiaomiao_h3/clip_bin/changed", this.h3ClipChanged);
        return result;
    };
    const configure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const result = configure?.apply(this, arguments);
        // old picker strings map onto the two v2 modes
        const mode = this.widgets?.find(widget => widget.name === "mode");
        if (mode && !["接续前段", "全新段落"].includes(mode.value)) {
            mode.value = String(mode.value || "").startsWith("Force Initial") ? "全新段落" : "接续前段";
        }
        this.h3ClipPicker?.reload({ restorePage: true });
        return result;
    };
    const executed = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
        const result = executed?.apply(this, arguments);
        this.imgs = null;
        this.h3ClipPicker?.showResult(message);
        return result;
    };
    const removed = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
        api.removeEventListener("amiaomiao_h3/clip_bin/changed", this.h3ClipChanged);
        this.h3ClipPicker?.dispose();
        return removed?.apply(this, arguments);
    };
}

function registerClipSaver(nodeType) {
    nodeType.prototype.setSizeForImage = function () {};
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        const panel = new ClipSaverPanel();
        this.h3ClipSaver = panel;
        const widget = this.addDOMWidget("h3_clip_saver", "h3-clip-saver", panel.root, {
            serialize: false, hideOnZoom: false, getMinHeight: () => 44,
        });
        widget.serialize = false;
        this.size = [Math.max(this.size[0], 360), this.size[1]];
        return result;
    };
    const executed = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
        const result = executed?.apply(this, arguments);
        this.imgs = null;
        this.h3ClipSaver?.showResult(message);
        const info = message?.h3_clip_v2?.[0];
        if (info?.stage && this.graph) {
            const input = this.inputs?.find(item => item.name === "link");
            const link = this.graph.getLink?.(input?.link) || this.graph.links?.[input?.link];
            if (link) this.graph.getNodeById(link.origin_id)?.h3ClipPicker?.saved(info);
        }
        return result;
    };
}
