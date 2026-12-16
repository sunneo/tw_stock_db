// 三方合併接線的整合測試（純 node，不開桌面程式）。
// 三條路徑：
//   (一) coding-workspace.js deployWorkspace：AI 修改套回原資料夾（merge3=true 才合併，預設維持原本的衝突行為）
//   (二) code_patch_core.js applyPatch：外部 patch 的 hunk 衝突點，經 opts.merge3Fn 注入（預設 null＝不變）
//   (三) git_merge3.js mergePatchWithMerge3：git apply --check 失敗時的退路（main.js 的 fa:git:applyPatch，merge3=true 才走）
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const { safeMerge, makeLineMerger } = require(path.join(ROOT, "renderer/src/harness/merge3_wire_core.js"));
const { applyPatch } = require(path.join(ROOT, "renderer/src/recipe/code_patch_core.js"));
const codingWs = require(path.join(ROOT, "coding-workspace.js"));
const { mergePatchWithMerge3 } = require(path.join(ROOT, "git_merge3.js"));

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log("  ok  " + name); }
  catch (e) { fail++; console.log("  FAIL " + name + "\n       " + (e && e.stack || e).toString().split("\n").slice(0, 4).join("\n       ")); }
}
const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), "m3wire-" + tag + "-"));
const lines = (n, tag) => Array.from({ length: n }, (_, i) => tag + (i + 1)).join("\n") + "\n";

(async () => {
  console.log("merge3_wire_core（共用判斷）");
  await t("不重疊的兩邊修改 → merged，兩邊都保留", () => {
    const base = "a\nb\nc\nd\ne\n", ours = "A\nb\nc\nd\ne\n", theirs = "a\nb\nc\nd\nE\n";
    const r = safeMerge("x.txt", base, ours, theirs);
    assert.strictEqual(r.status, "merged");
    assert.strictEqual(r.text, "A\nb\nc\nd\nE\n");
  });
  await t("CRLF 檔沿用 ours 的換行格式", () => {
    const r = safeMerge("x.txt", "a\r\nb\r\nc\r\n", "A\r\nb\r\nc\r\n", "a\r\nb\r\nC\r\n");
    assert.strictEqual(r.status, "merged");
    assert.strictEqual(r.text, "A\r\nb\r\nC\r\n");
  });
  await t("同一行兩邊都改成不同內容 → conflict，不回傳 text（語意衝突不猜）", () => {
    const r = safeMerge("x.txt", "a\nb\nc\n", "a\nU\nc\n", "a\nAI\nc\n");
    assert.strictEqual(r.status, "conflict");
    assert.strictEqual(r.text, null);
    assert.ok(r.marked && r.marked.indexOf("<<<<<<<") !== -1, "保留衝突標記供回報");
  });
  await t("生成檔（.min.js）→ generated-regenerate，不合併", () => {
    const r = safeMerge("dist/app.min.js", "a\n", "A\n", "a\nB\n");
    assert.strictEqual(r.status, "generated-regenerate");
    assert.strictEqual(r.text, null);
  });
  await t("makeLineMerger：安全的行陣列合併 clean；同行衝突 clean=false", () => {
    const f = makeLineMerger();
    const ok = f(["a", "b", "c"], ["A", "b", "c"], ["a", "b", "C"]);
    assert.strictEqual(ok.clean, true);
    assert.deepStrictEqual(ok.lines, ["A", "b", "C"]);
    assert.strictEqual(f(["a", "b", "c"], ["a", "U", "c"], ["a", "AI", "c"]).clean, false);
  });

  console.log("路徑二：code_patch_core 的 hunk 衝突點（opts.merge3Fn）");
  // 注意：錨點行要有足夠長度（單字母行會被判成沒有錨點），所以用長一點的文字
  const base2 = "function alpha() {\n  return first_value;\n}\nfunction beta() {\n  return second_value;\n}\n";
  const userEdit2 = base2.replace("return first_value;", "return first_value_USER_EDIT;");
  const { makeDiff } = require(path.join(ROOT, "renderer/src/recipe/code_patch_core.js"));
  const patch2 = makeDiff(base2, base2.replace("return first_value;", "return first_value_PATCH;"), { oldName: "a/f.txt", newName: "b/f.txt" });
  await t("預設（沒有 merge3Fn）：同一行被改 → 仍是 conflict，行為不變", async () => {
    const r = await applyPatch({ source: userEdit2, diff: patch2, fileName: "f.txt", opts: { requireVerify: false } });
    assert.strictEqual(r.ok, false);
    assert.ok(["conflict", "locate_failed", "ambiguous"].indexOf(r.status) !== -1, "status=" + r.status);
  });
  await t("注入 merge3Fn（stub 判定安全）→ hunk 標 resolved，resolvedBy=merge3", async () => {
    const stub = () => ({ clean: true, lines: userEdit2.replace("return first_value_USER_EDIT;", "return first_value_PATCH_AND_USER;").split("\n") });
    const r = await applyPatch({ source: userEdit2, diff: patch2, fileName: "f.txt", opts: { requireVerify: false, merge3Fn: stub } });
    console.log("       status=" + r.status + " hunks=" + JSON.stringify((r.hunks || []).map((h) => h.status)));
    assert.strictEqual(r.ok, true, "status=" + r.status + " reason=" + (r.reason || ""));
    assert.ok(r.hunks.some((h) => h.status === "resolved" && h.resolvedBy === "merge3"));
    assert.ok(r.source.indexOf("first_value_PATCH_AND_USER") !== -1);
  });
  await t("makeLineMerger 接進 applyPatch：語意衝突（同行兩邊都改）不被自動解", async () => {
    const r = await applyPatch({ source: userEdit2, diff: patch2, fileName: "f.txt", opts: { requireVerify: false, merge3Fn: makeLineMerger() } });
    assert.strictEqual(r.ok, false);
  });

  console.log("路徑一：coding-workspace deploy（AI 修改套回原資料夾）");
  const src1 = tmpDir("src1");
  fs.writeFileSync(path.join(src1, "a.txt"), lines(6, "l"));
  fs.writeFileSync(path.join(src1, "c.txt"), "x\ny\n");
  fs.writeFileSync(path.join(src1, "app.min.js"), "v1\n");
  const open1 = await codingWs.openWorkspace({ sourceAbs: src1 });
  assert.strictEqual(open1.ok, true, JSON.stringify(open1));
  const ws1 = open1.workspace_path;
  // AI 修改（暫存區）：a.txt 第 2 行、c.txt 第 2 行、app.min.js
  fs.writeFileSync(path.join(ws1, "a.txt"), lines(6, "l").replace("l2\n", "AI2\n"));
  fs.writeFileSync(path.join(ws1, "c.txt"), "x\nAI\n");
  fs.writeFileSync(path.join(ws1, "app.min.js"), "v2-AI\n");
  // 使用者在原資料夾的修改：a.txt 第 5 行、c.txt 第 2 行、app.min.js
  fs.writeFileSync(path.join(src1, "a.txt"), lines(6, "l").replace("l5\n", "U5\n"));
  fs.writeFileSync(path.join(src1, "c.txt"), "x\nUSER\n");
  fs.writeFileSync(path.join(src1, "app.min.js"), "v2-USER\n");

  await t("預設 merge3=false：原資料夾被改過 → 衝突、不覆蓋（與原本一致）", async () => {
    const r = await codingWs.deployWorkspace({ workspaceAbs: ws1 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.conflicts.length, 3);
    assert.ok(r.conflicts.every((c) => c.merge3 === undefined));
    assert.ok(fs.readFileSync(path.join(src1, "a.txt"), "utf8").indexOf("U5") !== -1);
  });
  await t("merge3=true dry-run：a.txt 標 merged；c.txt 與生成檔仍是衝突", async () => {
    const r = await codingWs.deployWorkspace({ workspaceAbs: ws1, dryRun: true, merge3: true });
    assert.ok(r.would_apply.some((x) => x.path === "a.txt" && x.merged === true), JSON.stringify(r.would_apply));
    const cs = Object.fromEntries(r.conflicts.map((c) => [c.path, c.merge3]));
    assert.strictEqual(cs["c.txt"], "conflict");
    assert.strictEqual(cs["app.min.js"], "generated-regenerate");
  });
  await t("merge3=true 實際 deploy：a.txt 兩邊修改都保留並寫回；衝突檔不動", async () => {
    const before = fs.readFileSync(path.join(src1, "c.txt"), "utf8");
    const r = await codingWs.deployWorkspace({ workspaceAbs: ws1, merge3: true });
    assert.strictEqual(r.ok, false, "還有衝突，整體 ok 仍為 false");
    const merged = fs.readFileSync(path.join(src1, "a.txt"), "utf8");
    assert.ok(merged.indexOf("AI2") !== -1 && merged.indexOf("U5") !== -1, merged);
    assert.strictEqual(fs.readFileSync(path.join(src1, "c.txt"), "utf8"), before);
    assert.strictEqual(fs.readFileSync(path.join(src1, "app.min.js"), "utf8"), "v2-USER\n");
    const st = await codingWs.workspaceStatus({ workspaceAbs: ws1 });
    assert.ok(st.pending.counts.modified <= 2, JSON.stringify(st.pending));
  });
  await t("沒有基準快照（舊版暫存區）→ 原本的衝突行為，原因寫明", async () => {
    const src2 = tmpDir("src2");
    fs.writeFileSync(path.join(src2, "b.txt"), "p\nq\n");
    const o = await codingWs.openWorkspace({ sourceAbs: src2 });
    fs.rmSync(path.join(o.workspace_path, ".floating-assistant", "base"), { recursive: true, force: true });
    fs.writeFileSync(path.join(o.workspace_path, "b.txt"), "p\nAI\n");
    fs.writeFileSync(path.join(src2, "b.txt"), "p\nUSER\n");
    const r = await codingWs.deployWorkspace({ workspaceAbs: o.workspace_path, merge3: true });
    assert.strictEqual(r.conflicts[0].merge3, "no-base");
    await codingWs.discardWorkspace({ workspaceAbs: o.workspace_path });
  });
  await codingWs.discardWorkspace({ workspaceAbs: ws1 });

  console.log("路徑三：git patch 失敗時的三方合併退路（git_merge3.js）");
  const repo = tmpDir("repo");
  const git = (args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
  git(["init", "-q"]); git(["config", "user.name", "t"]); git(["config", "user.email", "t@t"]); git(["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(repo, "f.txt"), lines(8, "l"));
  git(["add", "-A"]); git(["commit", "-q", "-m", "base"]);
  // patch：改第 5 行（脈絡含第 2～8 行的一部分）
  fs.writeFileSync(path.join(repo, "f.txt"), lines(8, "l").replace("l5\n", "P5\n"));
  const patchText = git(["diff", "--", "f.txt"]);
  git(["checkout", "--", "f.txt"]);
  const userOk = lines(8, "l").replace("l2\n", "U2\n"); // 使用者改第 2 行（落在 patch 的脈絡內）
  fs.writeFileSync(path.join(repo, "f.txt"), userOk);
  let gitCheckFailed = false;
  const pfile = path.join(repo, "..", "m3wire-p-" + Date.now() + ".patch");
  fs.writeFileSync(pfile, patchText);
  try { execFileSync("git", ["apply", "--check", pfile.split("\\").join("/")], { cwd: repo, windowsHide: true }); } catch (_) { gitCheckFailed = true; }
  fs.rmSync(pfile, { force: true });
  await t("前提：git apply --check 真的失敗（脈絡已被使用者改動）", () => assert.strictEqual(gitCheckFailed, true));
  await t("三方合併：兩邊的修改都保留並寫入", async () => {
    const r = await mergePatchWithMerge3({ cwd: repo, patchText });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const got = fs.readFileSync(path.join(repo, "f.txt"), "utf8");
    assert.ok(got.indexOf("U2") !== -1 && got.indexOf("P5") !== -1, got);
  });
  await t("write=false（check_only）：驗證通過但不寫入", async () => {
    fs.writeFileSync(path.join(repo, "f.txt"), userOk);
    const r = await mergePatchWithMerge3({ cwd: repo, patchText, write: false });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.applied, false);
    assert.strictEqual(fs.readFileSync(path.join(repo, "f.txt"), "utf8"), userOk);
  });
  await t("同一行被使用者也改 → 語意衝突，整批不寫入", async () => {
    const clash = lines(8, "l").replace("l5\n", "U5\n");
    fs.writeFileSync(path.join(repo, "f.txt"), clash);
    const r = await mergePatchWithMerge3({ cwd: repo, patchText });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.applied, false);
    assert.strictEqual(fs.readFileSync(path.join(repo, "f.txt"), "utf8"), clash);
  });

  console.log("\n" + pass + " 通過、" + fail + " 失敗");
  process.exit(fail ? 1 : 0);
})();
