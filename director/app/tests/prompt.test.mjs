// node work/director-v2/tests/prompt.test.mjs — prompt rules, mirroring ximiao Toolbox refs_state.js behaviour.
import strict from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const ctx = { window: {} }; ctx.globalThis = ctx.window; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL("../js/prompt.js", import.meta.url), "utf8"), ctx);
const P = ctx.window.DT.promptRules;
const plain = (v) => JSON.parse(JSON.stringify(v));
let pass = 0;
const test = (name, fn) => { fn(); pass++; console.log("ok", name); };

test("auto language follows the script of the selection", () => {
  strict.equal(P.detectLanguage("好冰！"), "Chinese");
  strict.equal(P.detectLanguage("つめたい"), "Japanese");
  strict.equal(P.detectLanguage("차가워"), "Korean");
  strict.equal(P.detectLanguage("So cold"), "English");
});
test("dialogue wraps the selection, keeps spaces outside, then toggles off", () => {
  const t = "她说 So cold 然后笑了";
  const s = t.indexOf(" So"), e = s + " So cold ".length;
  const r = P.toggleDialogue(t, s, e, "auto");
  strict.equal(r.text, "她说 <d>[English] So cold</d> 然后笑了");
  const a = r.text.indexOf("<d>"), b = r.text.indexOf("</d>") + 4;
  strict.equal(P.toggleDialogue(r.text, a, b).text, "她说 So cold 然后笑了");
  const inner = r.text.indexOf("So"), innerEnd = inner + 7;
  strict.equal(P.insideDialogue(r.text, inner, innerEnd), true);
  strict.equal(P.toggleDialogue(r.text, inner, innerEnd).text, "她说 So cold 然后笑了");
});
test("dialogue with an explicit language tag is not tagged twice; empty selection leaves the caret inside", () => {
  strict.equal(P.toggleDialogue("[Chinese] 好冰", 0, 12).text, "<d>[Chinese] 好冰</d>");
  const r = P.toggleDialogue("ab", 1, 1, "Japanese");
  strict.equal(r.text, "a<d>[Japanese] </d>b");
  strict.equal(r.start, 1 + "<d>[Japanese] ".length);
});
test("tag checks count unclosed and stray dialogue tags", () => {
  strict.deepEqual(plain(P.dialogueIssues("<d>a</d> <d>b")), { unclosed: 1, stray: 0, first: 9 });
  strict.equal(P.dialogueIssues("a</d>").stray, 1);
});
test("templates insert field titles on their own lines with the caret under the first", () => {
  const r = P.insertTemplate("开头", 2, 2, "keyframes");
  strict.equal(r.text, "开头\n\nintegrated_multimodal_description:\n\noverall_soundscape:\n\nnon_diegetic_music:\n");
  strict.equal(r.text.slice(0, r.start).endsWith("integrated_multimodal_description:\n"), true);
});
test("@ and # trigger only outside words; # languages accept aliases", () => {
  strict.equal(P.triggerAt("mail@x", 6, "@"), null);
  strict.equal(P.triggerAt("引用 @太阳", 6, "@").query, "太阳");
  strict.equal(P.triggerAt("x #ja", 5, "#").query, "ja");
  strict.deepEqual(plain(P.filterLanguages("jp").map((x) => x.value)), ["Japanese"]);
  strict.deepEqual(plain(P.filterLanguages("中").map((x) => x.value)), ["Chinese"]);
});
test("problems name missing labels and dialogue issues with a jump offset", () => {
  const known = new Set(["<Picture 1>"]);
  const out = P.problems("<Picture 1> <Picture 4> <d>hi", known);
  strict.equal(out.length, 2);
  strict.equal(out[0].msg, "<Picture 4> 没有对应的出场素材");
  strict.equal(out[0].at, 12);
});
test("tokens mark fields only at real line starts and dialogue body separately", () => {
  const known = new Set(["<Video 1>"]), kinds = new Map([["<Video 1>", "video"]]);
  const t = P.tokens("summary:\nx summary: <Video 1> <d>[Chinese] 好</d>", kinds, known);
  strict.deepEqual(plain(t.filter((x) => x.c).map((x) => [x.c, x.t])), [["field", "summary:"], ["video", "<Video 1>"], ["dlg", "<d>[Chinese]"], ["dline", " 好"], ["dlg", "</d>"]]);
});

console.log(`\n${pass} passed`);
