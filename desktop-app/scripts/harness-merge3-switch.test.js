// 三方合併開關的整合測試（純 node，不開桌面程式）。
// 檢查「離線模型開關」面板的三方合併開關（預設關）如何接到三個入口：
//   merge_patch（_codePatch 傳 merge3Fn）、AI 修改套回（coding_workspace deploy 的 merge3）、git patch 退路（apply_git_patch 的 merge3）。
// 同時確認嵌入到 floating-assistant 的 FaMergeWire 與來源模組一致、而且在嵌入環境裡能跑。
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log("  ok  " + name); }
  catch (e) { fail++; console.log("  FAIL " + name + "\n       " + String(e && e.message || e).split("\n").slice(0, 3).join("\n       ")); }
}

const src = read("renderer/src/floating-assistant.js");
const bootstrap = read("renderer/bootstrap.js");
const preload = read("preload.js");
const main = read("main.js");

console.log("面板與設定（預設關）");
t("預設值 offlineMerge3 為 false", () => assert.ok(/offlineMerge3: false,/.test(src)));
t("讀設定時只有明確 true 才開（raw.offlineMerge3 === true）", () => assert.ok(/offlineMerge3: raw\.offlineMerge3 === true,/.test(src)));
t("面板有 data-om-switch=\"merge3\" 的勾選框，文字用白話說明", () => {
  const m = src.match(/data-om-switch="merge3"[^\n]*/);
  assert.ok(m, "找不到 merge3 開關");
  assert.ok(/三方合併：/.test(m[0]) && /預設關/.test(m[0]), "說明文字要寫明預設關");
});
t("切換事件會寫回 offlineMerge3", () => assert.ok(/sw === 'merge3'\) this\.advancedSettings\.offlineMerge3 = on;/.test(src)));
t("離線設定快照 S.merge3 來自 offlineMerge3", () => assert.ok(/merge3: s\.offlineMerge3 === true/.test(src)));

console.log("merge_patch 入口");
t("_codePatch 只在開關開著時傳 merge3Fn（關著就是 undefined，行為不變）", () => {
  assert.ok(/const merge3Fn = this\.advancedSettings\.offlineMerge3 === true && typeof FaMergeWire !== 'undefined' \? FaMergeWire\.makeLineMerger\(\) : undefined;/.test(src));
  assert.ok(/opts: \{ requireVerify: !!a\.require_verify, merge3Fn \}/.test(src));
});

console.log("coding_workspace 與 git 退路（同一個開關）");
t("apply_git_patch 的 git.applyPatch 帶 merge3（由開關決定）", () => {
  assert.ok(/merge3: !!\(window\.fa && window\.fa\.advancedSettings && window\.fa\.advancedSettings\.offlineMerge3 === true\)/.test(bootstrap));
});
t("coding_workspace deploy 帶 merge3（由開關決定）", () => {
  assert.ok(/api\.deploy\(ws, \{ dryRun: !!parsed\.dry_run, force: !!parsed\.force, merge3: /.test(bootstrap));
});
t("preload 原樣轉傳 opts（merge3 會到主行程）", () => {
  assert.ok(/applyPatch: \(cwdAbs, patch, opts\) => ipcRenderer\.invoke\("fa:git:applyPatch", \{ cwdAbs, patch, \.\.\.\(opts \|\| \{\}\) \}\)/.test(preload));
  assert.ok(/deploy: \(workspaceAbs, opts\) => ipcRenderer\.invoke\("fa:codingws:deploy", \{ workspaceAbs, \.\.\.\(opts \|\| \{\}\) \}\)/.test(preload));
});
t("主行程兩個入口都讀 merge3 參數", () => {
  assert.ok(/fa:git:applyPatch", async \(_evt, \{ cwdAbs, patch, checkOnly, strip, merge3 \}/.test(main));
  assert.ok(/force: !!a\.force, merge3: !!a\.merge3 \}\)/.test(main));
});

console.log("嵌入一致性與嵌入環境");
const blockStart = src.indexOf("/* MERGE3-BEGIN */"), blockEnd = src.indexOf("/* MERGE3-END */");
t("嵌入區塊存在，且內容包含來源模組（merge3_core 與 merge3_wire_core）", () => {
  assert.ok(blockStart > 0 && blockEnd > blockStart, "找不到 MERGE3 標記");
  const block = src.slice(blockStart, blockEnd);
  const core = read("renderer/src/harness/merge3_core.js");
  const wire = read("renderer/src/harness/merge3_wire_core.js");
  assert.ok(block.indexOf(core) !== -1, "嵌入的 merge3_core 與來源不一致，請重新跑 scripts/embed-code-ui.js");
  assert.ok(block.indexOf(wire) !== -1, "嵌入的 merge3_wire_core 與來源不一致，請重新跑 scripts/embed-code-ui.js");
});
t("嵌入環境（瀏覽器式全域）裡 FaMergeWire 能跑：不重疊修改 merged、同行衝突 conflict、生成檔 regenerate", () => {
  const block = src.slice(blockStart, blockEnd);
  const ctx = vm.createContext({});
  const FaMergeWire = vm.runInContext(block + "\n;FaMergeWire", ctx);
  assert.ok(FaMergeWire && typeof FaMergeWire.safeMerge === "function");
  const ok = FaMergeWire.safeMerge("x.txt", "a\nb\nc\nd\ne\n", "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nE\n");
  assert.strictEqual(ok.status, "merged");
  assert.strictEqual(ok.text, "A\nb\nc\nd\nE\n");
  assert.strictEqual(FaMergeWire.safeMerge("x.txt", "a\nb\nc\n", "a\nU\nc\n", "a\nAI\nc\n").status, "conflict");
  assert.strictEqual(FaMergeWire.safeMerge("app.min.js", "a\n", "A\n", "a\nB\n").status, "generated-regenerate");
  const f = FaMergeWire.makeLineMerger();
  assert.strictEqual(f(["a", "b", "c"], ["A", "b", "c"], ["a", "b", "C"]).clean, true);
  assert.strictEqual(f(["a", "b", "c"], ["a", "U", "c"], ["a", "AI", "c"]).clean, false);
});

console.log("\n" + pass + " 通過、" + fail + " 失敗");
process.exit(fail ? 1 : 0);
