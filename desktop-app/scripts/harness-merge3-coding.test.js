// 寫程式領域（programming）三個離線動作的測試：讀 patch、套用 merge（含 port 退路）、解合併衝突。
// 純 node，不開桌面程式。網頁版的 git 合併（isomorphic-git）I/O 部分無法在 node 驗證，標為「未驗證」。
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const W = require(path.join(ROOT, "renderer/src/harness/merge3_wire_core.js"));
const P = require(path.join(ROOT, "renderer/src/recipe/code_patch_core.js"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log("  ok  " + name); }
  catch (e) { fail++; console.log("  FAIL " + name + "\n       " + String(e && e.message || e).split("\n").slice(0, 3).join("\n       ")); }
}

console.log("解合併衝突（resolveConflicts）");
const C1 = "a\n<<<<<<< ours\nUSER\n=======\nAI\n>>>>>>> theirs\nz\n";
t("兩邊都改同一段（語意衝突）→ needs-choice，保留標記，回報位置與雙方內容", () => {
  const r = W.resolveConflicts(C1);
  assert.strictEqual(r.status, "needs-choice");
  assert.strictEqual(r.choices.length, 1);
  assert.strictEqual(r.choices[0].line, 2);
  assert.deepStrictEqual(r.choices[0].ours, ["USER"]);
  assert.deepStrictEqual(r.choices[0].theirs, ["AI"]);
  assert.ok(r.text.indexOf("<<<<<<<") !== -1, "未選之前保留標記");
});
t("picks 選 both → resolved，兩邊都保留", () => {
  const r = W.resolveConflicts(C1, { "0": "both" });
  assert.strictEqual(r.status, "resolved");
  assert.strictEqual(r.text, "a\nUSER\nAI\nz\n");
});
t("picks 選 theirs → 取修補那邊", () => {
  assert.strictEqual(W.resolveConflicts(C1, { "0": "theirs" }).text, "a\nAI\nz\n");
});
t("兩邊內容相同 → 自動解（same）", () => {
  const r = W.resolveConflicts("<<<<<<< ours\nX\n=======\nX\n>>>>>>> theirs\n");
  assert.strictEqual(r.status, "resolved");
  assert.strictEqual(r.text, "X\n");
});
t("一邊只是空白 → 自動取另一邊", () => {
  const r = W.resolveConflicts("<<<<<<< ours\n\n=======\nB\n>>>>>>> theirs\n");
  assert.strictEqual(r.status, "resolved");
  assert.strictEqual(r.text, "B\n");
});
t("diff3 標記（有 base）：一邊改、另一邊沒改的不同行 → 三方合併自動解", () => {
  const txt = "<<<<<<< ours\nx\n||||||| base\nx0\n=======\nx0\n>>>>>>> theirs\n";
  const r = W.resolveConflicts(txt);
  assert.strictEqual(r.status, "resolved");
  assert.strictEqual(r.text, "x\n");
});
t("diff3 標記：兩邊都改同一行 → 語意衝突，kind 為 both-modified-diff3 並附 base", () => {
  const txt = "<<<<<<< ours\nU\n||||||| base\nB\n=======\nA\n>>>>>>> theirs\n";
  const r = W.resolveConflicts(txt);
  assert.strictEqual(r.status, "needs-choice");
  assert.strictEqual(r.choices[0].kind, "both-modified-diff3");
  assert.deepStrictEqual(r.choices[0].base, ["B"]);
});
t("標記不完整（缺 >>>>>>>）→ 不自動處理，回報 incomplete-markers", () => {
  const r = W.resolveConflicts("a\n<<<<<<< ours\nU\n=======\nA\n");
  assert.strictEqual(r.status, "needs-choice");
  assert.strictEqual(r.choices[0].kind, "incomplete-markers");
});
t("沒有標記 → resolved、原文不變", () => {
  const r = W.resolveConflicts("a\nb\n");
  assert.strictEqual(r.status, "resolved");
  assert.strictEqual(r.text, "a\nb\n");
  assert.strictEqual(r.autoCount, 0);
});
t("多個衝突：自動的先解，語意的留下並照序號編號", () => {
  const txt = "<<<<<<< ours\nX\n=======\nX\n>>>>>>> theirs\nm\n<<<<<<< ours\nU\n=======\nA\n>>>>>>> theirs\n";
  const r = W.resolveConflicts(txt);
  assert.strictEqual(r.autoCount, 1);
  assert.strictEqual(r.choices.length, 1);
  assert.strictEqual(r.choices[0].index, 0);
  assert.strictEqual(r.choices[0].line, 7);
});
t("CRLF 檔沿用原本換行", () => {
  const r = W.resolveConflicts("a\r\n<<<<<<< ours\r\nX\r\n=======\r\nX\r\n>>>>>>> theirs\r\n");
  assert.strictEqual(r.text, "a\r\nX\r\n");
});

console.log("檔案三方合併（mergeFileTexts，git 合併路徑用）");
t("兩邊改不同行 → merged", () => {
  const r = W.mergeFileTexts("f.txt", "a\nb\nc\nd\n", "A\nb\nc\nd\n", "a\nb\nc\nD\n");
  assert.strictEqual(r.status, "merged");
  assert.strictEqual(r.text, "A\nb\nc\nD\n");
});
t("同一行兩邊都改 → conflict，附標記與 choices", () => {
  const r = W.mergeFileTexts("f.txt", "a\nb\nc\n", "a\nU\nc\n", "a\nAI\nc\n");
  assert.strictEqual(r.status, "conflict");
  assert.ok(r.marked.indexOf("<<<<<<< ours") !== -1);
  assert.strictEqual(r.choices.length, 1);
});
t("生成檔（.min.js）→ generated-regenerate，不合併", () => {
  assert.strictEqual(W.mergeFileTexts("dist/app.min.js", "a\n", "A\n", "a\nB\n").status, "generated-regenerate");
});

console.log("讀 patch 與套用（port 退路 portHunks）");
const basePy = "a\nb\nc\nd\ne\n";
const diffC = P.makeDiff(basePy, "a\nb\nC\nd\ne\n", { oldName: "a/f", newName: "b/f" });
const hunks = P.parseDiff(diffC).files[0].hunks;
t("parseDiff 能讀出 hunk（讀 patch 的前提）", () => {
  assert.strictEqual(hunks.length, 1);
  assert.ok(hunks[0].ops.some((o) => o.t === "+" && o.s === "C"));
});
t("目標與 patch 的前像一致 → exact，結果正確", () => {
  const r = W.portHunks(["a", "b", "c", "d", "e"], hunks);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.lines, ["a", "b", "C", "d", "e"]);
  assert.deepStrictEqual(r.methods, ["exact"]);
});
t("已經套用過 → already-applied（不重複套）", () => {
  const r = W.portHunks(["a", "b", "C", "d", "e"], hunks);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.lines, ["a", "b", "C", "d", "e"]);
});
t("找不到對應位置 → ok:false，不改動輸入", () => {
  const input = ["x", "y", "z"];
  const r = W.portHunks(input, hunks);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(input, ["x", "y", "z"]);
});

console.log("嵌入環境（vm）：FaMergeWire 含 port 與衝突解法");
const floatSrc = read("renderer/src/floating-assistant.js");
t("嵌入區塊內 FaMergeWire 暴露 resolveConflicts／mergeFileTexts／portHunks", () => {
  const a = floatSrc.indexOf("/* MERGE3-BEGIN */"), b = floatSrc.indexOf("/* MERGE3-END */");
  assert.ok(a > 0 && b > a, "找不到 MERGE3 標記");
  const ctx = vm.createContext({});
  const E = vm.runInContext(floatSrc.slice(a, b) + "\n;FaMergeWire", ctx);
  assert.strictEqual(typeof E.resolveConflicts, "function");
  assert.strictEqual(typeof E.mergeFileTexts, "function");
  assert.strictEqual(typeof E.portHunks, "function");
  assert.strictEqual(E.resolveConflicts(C1).status, "needs-choice");
  assert.strictEqual(E.portHunks(["a", "b", "c", "d", "e"], hunks).ok, true);
});

console.log("接線（靜態檢查：開關閘門、工具登記、git 合併退路）");
t("merge3 開關閘門 _mergeSwitchOn 存在，且讀 offlineMerge3", () => {
  assert.ok(/_mergeSwitchOn\(\) \{ return !!\(this\.advancedSettings && this\.advancedSettings\.offlineMerge3 === true\); \}/.test(floatSrc));
});
t("apply patch 失敗時：開關開著才試 port，再試整檔三方合併", () => {
  assert.ok(/if \(!r\.ok && this\._mergeSwitchOn\(\)\) \{/.test(floatSrc));
  assert.ok(/FaMergeWire\.portHunks\(sp\.lines, f\.hunks\)/.test(floatSrc));
  assert.ok(/FaCodePatch\.applyPatch\(\{ source: cur, diff: patchText, fileName: f\.path, opts: \{ requireVerify: false, merge3Fn: FaMergeWire\.makeLineMerger\(\) \} \}\)/.test(floatSrc));
});
t("工具登記：read_patch 與 resolve_merge_conflict 已註冊，並在程式領域的工具清單裡", () => {
  assert.ok(/registerOptional\('read_patch',/.test(floatSrc));
  assert.ok(/registerOptional\('resolve_merge_conflict',/.test(floatSrc));
  const n = (floatSrc.match(/'read_patch', 'resolve_merge_conflict'/g) || []).length;
  assert.ok(n >= 2, "程式領域的工具清單（coding 意圖與 coding domain）都要登記，實際 " + n);
});
t("解衝突工具沒開開關時拒絕執行（閘門）", () => {
  assert.ok(/if \(!this\._mergeSwitchOn\(\)\) return \{ ok: false, error: '三方合併開關未開/.test(floatSrc));
});
t("git 合併衝突：開關開著才接手（MergeConflictError → _gitMergeConflictFallback）", () => {
  assert.ok(/err\.code === 'MergeConflictError'\) return await this\._gitMergeConflictFallback/.test(floatSrc));
  assert.ok(/async _gitMergeConflictFallback\(rec, fs, err, \{ branch, author \}\)/.test(floatSrc));
});

console.log("\n" + pass + " 通過、" + fail + " 失敗");
process.exit(fail ? 1 : 0);
