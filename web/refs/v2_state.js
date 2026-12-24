import { LIMITS, activeCount, addCards } from "./refs_state.js";

export const V2_ID = "AmiaomiaoH3_ReferenceHubV2";
export const kinds = ["image", "audio", "video"];

// Logical pixels only. Canvas zoom must not change the number of columns.
export function libraryColumns(width,scale,wide=false) {
    const target = scale ? Math.max(138,(wide ? 322 : 256)*scale) : wide ? 274 : 214;
    return Math.max(1,Math.floor((width+10)/(target+10)));
}

export function fitTiles(width,height,count,scale = 0,portrait = false, footer = 40) {
    const gap = 10;
    const minWidth = footer>40 ? 226 : 175;
    const max = Math.min(count, Math.max(1,Math.floor((width+gap)/(minWidth+gap))));
    if (scale) {
        const columns = scale >= 2 ? 1 : Math.min(max,Math.max(1,Math.floor((width+gap)/(235*scale+gap))));
        return {columns,cover:Math.round((width+gap)/columns-10) / (portrait ? 1.1 : 1.78)};
    }
    let best = {columns:1,cover:115}, bestScore = -Infinity;
    for (let n=1; n<=max; n++) {
        const lines = Math.ceil(count/n);
        const w = (width+gap)/n-gap;
        const h = Math.min((height+gap)/lines-gap-footer,w*(portrait ? 1.45 : .94));
        if (h < 110 || h < w*(portrait ? .56 : .32)) continue;
        // Prefer readable previews over packing the maximum number of tiles into one row.
        const score = Math.min(w,h*(portrait ? .86 : 1.78)) + .18*Math.min(h,w) - 18*(lines*n-count);
        if (score > bestScore) {
            bestScore = score;
            best = {columns:n,cover:Math.floor(h)};
        }
    }
    if (bestScore === -Infinity) {
        const columns = Math.min(max,Math.max(1,Math.floor((width+gap)/230)));
        return {columns,cover:Math.max(110,Math.floor((width/columns-gap)/(portrait ? 1.1 : 1.78)))};
    }
    return best;
}

export function peakBars(values,width) {
    const count = Math.max(1,Math.min(values.length,Math.floor(width/3)));
    const bars = Array(count).fill(0);
    for (let i=0; i<values.length; i++) {
        const bin = Math.floor(i*count/values.length);
        bars[bin] = Math.max(bars[bin],values[i]);
    }
    return bars;
}

export function rows(doc, filter = "all", skip = false) {
    return kinds.filter(kind => filter === "all" || filter === kind)
        .flatMap(kind => doc[kind + "s"].filter(card => !!card.skip === skip)
            .map(card => ({ kind, card })));
}

export function replaceSlot(doc, kind, id, source) {
    if (!kinds.includes(kind) || !(kind === "video" ? source?.segment_id != null : source?.filename)) return false;
    const list = doc[kind + "s"];
    const index = list.findIndex(item => item.id === id);
    if (index < 0) return false;
    const { skip, purpose, note, max_side, use_audio } = list[index];
    if (kind === "video" && use_audio && source.view?.has_audio !== true) return false;
    list[index] = { name:"", ...source, id, skip, purpose, note };
    if (kind === "video") Object.assign(list[index], { max_side, use_audio, view:{...source.view} });
    return true;
}

export function appendEntries(doc, entries, parked = false) {
    let disabled = 0;
    for (const {kind, card} of entries) {
        const copy = { ...card };
        if (card.view) copy.view = { ...card.view };
        delete copy.id;
        copy.skip = parked || activeCount(doc, kind) >= LIMITS[kind];
        if (copy.skip) disabled++;
        addCards(doc, kind, [copy]);
    }
    return disabled;
}

export function mediaKey(kind, card) {
    return JSON.stringify(kind === "video" ? [kind, card.source, card.project, card.segment_id]
        : [kind, card.type || "input", card.subfolder || "", card.filename]);
}
