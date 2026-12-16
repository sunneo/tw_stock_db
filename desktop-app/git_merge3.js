// 三方合併接到「套用 git patch 失敗」的分岔點（main.js 的 fa:git:applyPatch，merge3=true 才會走到這裡，預設關閉）。
// git apply --check 失敗通常是 patch 的脈絡行和工作區對不上（例如使用者在附近改過幾行）。
// 這裡改用三方合併：base＝HEAD 版本、ours＝工作區目前內容、theirs＝HEAD 套上 patch 的結果（純 JS，不依賴 git apply）。
// 只有每個檔案都 merge3 判定安全才寫入；任何一個檔有語意衝突、生成檔、新增／刪除／改名，整批不寫、回報原因。
"use strict";
const fs = require("fs/promises");
const path = require("path");
const { execFile } = require("child_process");
const { parseDiff, applyPatch } = require("./renderer/src/recipe/code_patch_core.js");
const { safeMerge } = require("./renderer/src/harness/merge3_wire_core.js");

function gitOut(cwd, args) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

// write=false 時只驗證不寫入（對應 check_only）
async function mergePatchWithMerge3({ cwd, patchText, write = true }) {
  const pd = parseDiff(patchText);
  if (!pd.ok) return { ok: false, stage: "merge3", applied: false, errorMessage: "patch 解析失敗：" + pd.error };
  const results = [];
  const blockers = [];
  for (const f of pd.files) {
    const nm = f.newName || f.oldName;
    if (!f.oldName || !f.newName || f.oldName !== f.newName) {
      blockers.push({ path: nm, status: "unsupported", reason: "新增、刪除、改名的檔案不走三方合併，請用 git apply 或人工處理" });
      continue;
    }
    const base = await gitOut(cwd, ["show", "HEAD:" + nm]);
    if (base == null) { blockers.push({ path: nm, status: "no-base", reason: "HEAD 裡找不到這個檔案，無法當基準" }); continue; }
    let ours;
    try { ours = await fs.readFile(path.join(cwd, nm), "utf8"); } catch (_) { blockers.push({ path: nm, status: "no-ours", reason: "工作區沒有這個檔案" }); continue; }
    const t = await applyPatch({ source: base, diff: patchText, fileName: nm, opts: { requireVerify: false } });
    if (!t.ok) { blockers.push({ path: nm, status: "patch-not-on-base", reason: t.reason || t.status }); continue; }
    const r = safeMerge(nm, base, ours, t.source);
    if (r.status !== "merged") { blockers.push({ path: nm, status: r.status, reason: r.note, conflicts: r.conflicts.length }); continue; }
    results.push({ path: nm, text: r.text, changed: r.text !== ours });
  }
  if (blockers.length) return { ok: false, stage: "merge3", applied: false, files: blockers, note: "三方合併沒有全部通過，沒有寫入任何檔案" };
  if (write) for (const f of results) if (f.changed) await fs.writeFile(path.join(cwd, f.path), f.text, "utf8");
  return { ok: true, stage: "merge3", applied: write, files: results.map((f) => ({ path: f.path, changed: f.changed })) };
}

module.exports = { mergePatchWithMerge3 };
