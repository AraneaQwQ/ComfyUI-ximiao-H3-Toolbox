// Prompt editor (plan §5.6). Rules follow ximiao Toolbox “H3 提示词”
// (web/refs/prompt_panel.js + refs_state.js): dialogue toggle, auto language, @ / # menus,
// format skeletons, in-box highlighting and tag checks. Pure helpers are exported for Node tests.
(function (root) {
  const DT = root.DT = root.DT || {};

  // ---------- pure rules (same behaviour as refs_state.js) ----------
  const LANGS = [["auto", "自动"], ["Chinese", "中文"], ["English", "英文"], ["Japanese", "日文"], ["Korean", "韩文"]];
  const ALIASES = { Chinese: ["zh", "cn", "中", "汉", "普通话"], English: ["en", "英"], Japanese: ["ja", "jp", "日"], Korean: ["ko", "kr", "韩"] };
  const TEMPLATES = {
    keyframes: ["integrated_multimodal_description", "overall_soundscape", "non_diegetic_music"],
    reference: ["subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"],
  };
  const FIELDS = [...new Set(Object.values(TEMPLATES).flat())];
  const DIALOGUE_BLOCK = /^<d>(?:\[[^\]\n]*\]\s*)?([\s\S]*)<\/d>$/;

  function detectLanguage(text) {
    const s = String(text);
    if (/[\u3040-\u30ff]/.test(s)) return "Japanese";
    if (/[\uac00-\ud7af]/.test(s)) return "Korean";
    if (/[\u4e00-\u9fff]/.test(s)) return "Chinese";
    if (/[A-Za-z]/.test(s)) return "English";
    return "Chinese";
  }
  // Wrap the selection in <d>[Language] …</d>, or unwrap when it already is (or sits right inside) one.
  function toggleDialogue(text, start, end, language = "auto") {
    text = String(text);
    const selected = text.slice(start, end), whole = selected.match(DIALOGUE_BLOCK);
    if (whole) return { text: text.slice(0, start) + whole[1] + text.slice(end), start, end: start + whole[1].length, removed: true };
    const before = text.slice(0, start).match(/<d>(?:\[[^\]\n]*\]\s*)?$/);
    if (before && text.startsWith("</d>", end) && !selected.includes("<d>") && !selected.includes("</d>")) {
      const from = start - before[0].length;
      return { text: text.slice(0, from) + selected + text.slice(end + 4), start: from, end: from + selected.length, removed: true };
    }
    const lead = selected.match(/^\s*/)[0].length, core = selected.trim(), trail = selected.length - lead - core.length;
    const lang = language === "auto" ? detectLanguage(core) : language;
    const open = /^\[[^\]\n]+\]/.test(core) ? "<d>" : `<d>[${lang}] `;
    const s = start + lead, e = end - trail;
    const next = text.slice(0, s) + open + core + "</d>" + text.slice(e);
    if (!core) return { text: next, start: s + open.length, end: s + open.length };
    const after = s + open.length + core.length + 4;
    return { text: next, start: after, end: after };
  }
  function insideDialogue(text, s, e) {
    const selected = text.slice(s, e);
    return /^<d>[\s\S]*<\/d>$/.test(selected) || (/<d>(?:\[[^\]\n]*\]\s*)?$/.test(text.slice(0, s)) && text.startsWith("</d>", e));
  }
  function dialogueIssues(text) {
    let open = false, unclosed = 0, stray = 0, first = -1;
    for (const m of String(text).matchAll(/<\/?d>/g)) {
      if (m[0] === "<d>") { if (open) { unclosed++; if (first < 0) first = m.index; } open = m.index + 1; }
      else if (open) open = false;
      else { stray++; if (first < 0) first = m.index; }
    }
    if (open) { unclosed++; if (first < 0) first = open - 1; }
    return { unclosed, stray, first };
  }
  function insertTemplate(text, start, end, kind) {
    const fields = TEMPLATES[kind]; if (!fields) return { text, start, end };
    text = String(text);
    const before = text.slice(0, start).replace(/[ \t]+$/, ""), after = text.slice(end).replace(/^[ \t]+/, "");
    const lead = !before ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const block = fields.map((n) => `${n}:\n`).join("\n");
    const tail = !after || after.startsWith("\n") ? "" : "\n";
    const caret = before.length + lead.length + fields[0].length + 2;
    return { text: before + lead + block + tail + after, start: caret, end: caret };
  }
  // "@query" / "#query" right before the caret; the trigger must not sit inside a word.
  function triggerAt(text, caret, char) {
    const re = char === "#" ? /(?:^|[^\w#&])#([^\s#<>]{0,20})$/u : /(?:^|[^\w@])@([^\s@<>]{0,30})$/u;
    const m = String(text).slice(0, caret).match(re);
    return m ? { start: caret - m[1].length - 1, end: caret, query: m[1], char } : null;
  }
  function filterLanguages(q) {
    q = String(q || "").trim().toLowerCase();
    return LANGS.filter(([v]) => v !== "auto").filter(([v, n]) => !q || v.toLowerCase().startsWith(q) || n.includes(q)
      || ALIASES[v].some((a) => a.startsWith(q) || q.startsWith(a))).map(([value, name]) => ({ value, name }));
  }
  function filterItems(items, q) {
    q = String(q || "").trim().toLowerCase();
    return q ? items.filter((it) => [it.name, it.label, it.short, it.purpose, it.kindName].some((t) => String(t || "").toLowerCase().includes(q))) : items;
  }
  const LABEL_RE = /<(?:Picture|Video|Audio) \d+>/g;
  function missingLabels(text, known) {
    const out = [];
    for (const m of String(text).matchAll(LABEL_RE)) if (!known.has(m[0]) && !out.includes(m[0])) out.push(m[0]);
    return out;
  }
  // Problems for the status line, each with the first offset so a click can jump there.
  function problems(text, known) {
    const out = [], miss = missingLabels(text, known), d = dialogueIssues(text);
    if (miss.length) out.push({ msg: `${miss.join("、")} 没有对应的出场素材`, at: text.indexOf(miss[0]) });
    // A reference whose asset was moved to 候场: never sent to the model, so it must be fixed or brought back.
    const benched = String(text).match(/<已下场 (?:Picture|Audio|Video) \d+ #[0-9a-z]+>/);
    if (benched) out.push({ msg: "正文有旧的下场标记，请手动更新这处引用", at: benched.index });
    if (d.unclosed) out.push({ msg: `${d.unclosed} 处 <d> 没有闭合`, at: d.first });
    if (d.stray) out.push({ msg: `${d.stray} 处多余的 </d>`, at: d.first });
    return out;
  }
  // Highlight runs for the backdrop: labels by kind, dialogue tags and body, field titles at line start.
  const TAG_RE = /(<(?:已下场 )?(?:Picture|Video|Audio) \d+(?: #[0-9a-z]+)?>|<d>(?:\[[^\]\n]*\])?|<\/d>)/g;
  function tokens(text, kinds, known) {
    const out = []; let inD = false;
    const field = new RegExp(`^(?:${FIELDS.join("|")}):`, "gm");
    const plain = (s, lineStart) => {
      // split plain text further into field titles at real line starts
      let last = 0;
      for (const m of s.matchAll(field)) {
        if (m.index === 0 && !lineStart) continue;
        if (m.index > last) out.push({ t: s.slice(last, m.index), c: inD ? "dline" : "" });
        out.push({ t: m[0], c: "field" }); last = m.index + m[0].length;
      }
      if (last < s.length) out.push({ t: s.slice(last), c: inD ? "dline" : "" });
    };
    let prevEnd = "\n";
    for (const piece of String(text).split(TAG_RE)) {
      if (!piece) continue;
      if (piece.startsWith("<d>")) { out.push({ t: piece, c: "dlg" }); inD = true; }
      else if (piece === "</d>") { out.push({ t: piece, c: "dlg" }); inD = false; }
      else if (/^<已下场 /.test(piece)) out.push({ t: piece, c: "missing" });
      else if (/^<(?:Picture|Video|Audio) \d+>$/.test(piece)) out.push({ t: piece, c: known.has(piece) ? kinds.get(piece) || "audio" : "missing" });
      else plain(piece, prevEnd.endsWith("\n"));
      prevEnd = piece;
    }
    return out;
  }

  // Read-only visual fragments. The caller escapes all literal text.
  function syntaxHTML(text,escape,interactive=false){
    const pattern=/<(?:Picture|Subject|Video|Audio) \d+>|\[Shot\s+\d+\]|\[(?:reference generation|video continuation|video editing|image to video|text to video|first and last frame|first frame|audio reference)(?:\s*\+\s*[a-z ]+)*\]|\(S\d+\)|<(?:scenetrans|cutoff)>|<\/?d>|\[(?:Chinese|English|Japanese|Korean)\]|(?:^|(?<=\n))(?:subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music|integrated_multimodal_description):/gi;
    let html="",pos=0;
    for(const m of text.matchAll(pattern)){
      const token=m[0],safe=escape(token),name=/^<(Picture|Subject|Video|Audio) \d+>$/.exec(token)?.[1];
      const kind=name||(
        token.endsWith(":")?"field":
        token.startsWith("(")?"speaker":
        /^<\/?d>$/i.test(token)?"dialogue":
        token.startsWith("<")?"transition":
        /^\[Shot\s/i.test(token)?"shot":
        /^\[(Chinese|English|Japanese|Korean)\]$/i.test(token)?"lang":"task");
      html+=escape(text.slice(pos,m.index));
      const attr=interactive&&name?' data-reader="'+safe+'"':"";
      html+='<span class="pt-syntax syn-'+kind+'"'+attr+'>'+safe+'</span>';
      pos=m.index+token.length;
    }
    return html+escape(text.slice(pos));
  }

  const P = { syntaxHTML, LANGS, TEMPLATES, detectLanguage, toggleDialogue, insideDialogue, dialogueIssues, insertTemplate, triggerAt, filterLanguages, filterItems, missingLabels, problems, tokens };
  DT.promptRules = P;
  if (typeof module !== "undefined") module.exports = P;
})(typeof window !== "undefined" ? window : globalThis);
