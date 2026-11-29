"use strict";
// node range-read-core.test.js：範圍讀取的路徑限制（含路徑穿越）與讀取內容。
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const RR = require("./range-read-core.js");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "rr-test-"));
const root = path.join(base, "src");
const sibling = path.join(base, "src2");
const outside = path.join(base, "outside.bin");
fs.mkdirSync(root); fs.mkdirSync(sibling);
const data = Buffer.from("0123456789abcdefghij", "utf8");
fs.writeFileSync(path.join(root, "a.bin"), data);
fs.writeFileSync(path.join(sibling, "b.bin"), data);
fs.writeFileSync(outside, data);

let pass = 0, fail = 0, skip = 0;
async function check(name, fn) {
  try { const r = await fn(); if (r === "skip") { skip++; console.log("skip " + name); } else { pass++; console.log("ok   " + name); } }
  catch (e) { fail++; console.log("FAIL " + name + "\n     " + ((e && e.message) || e)); }
}
async function rejects(p, re) {
  let msg = null;
  try { await RR.resolveInRoots(p, [root]); } catch (e) { msg = e.message; }
  assert.ok(msg, "應該被拒絕：" + p);
  assert.ok(re.test(msg), "拒絕原因不對：" + msg);
}

(async () => {
  await check("來源根之內：解析成功，讀到正確位元組（offset 5、長 4）", async () => {
    const t = await RR.resolveInRoots(path.join(root, "a.bin"), [root]);
    const r = await RR.readRangeFile(t, 5, 4);
    assert.strictEqual(Buffer.from(r.base64, "base64").toString("utf8"), "5678");
    assert.strictEqual(r.bytesRead, 4);
    assert.strictEqual(r.eof, false);
  });

  await check("讀到檔尾：bytesRead 少於要求、eof 為真", async () => {
    const t = await RR.resolveInRoots(path.join(root, "a.bin"), [root]);
    const r = await RR.readRangeFile(t, 18, 10);
    assert.strictEqual(r.bytesRead, 2);
    assert.strictEqual(r.eof, true);
    const z = await RR.readRangeFile(t, 500, 4);
    assert.strictEqual(z.bytesRead, 0);
  });

  // 注意：path.join 會先把 .. 正規化掉，所以這裡用原始字串，確認「收到的字串含 .. 段就拒絕」
  await check("路徑穿越：含 .. 段被拒絕（即使最後落在來源根之內）", () => rejects(root + path.sep + ".." + path.sep + "src" + path.sep + "a.bin", /\.\./));
  await check("路徑穿越：用 .. 指向來源根之外被拒絕", () => rejects(root + path.sep + ".." + path.sep + "outside.bin", /\.\./));
  await check("相對路徑被拒絕", () => rejects("a.bin", /絕對路徑/));
  await check("NUL 字元被拒絕", () => rejects(path.join(root, "a\0.bin"), /NUL/));
  await check("來源根之外的絕對路徑被拒絕", () => rejects(outside, /不在使用者選的資料來源內/));
  await check("同名前綴不算在內（src2 不在 src 之下）", () => rejects(path.join(sibling, "b.bin"), /不在使用者選的資料來源內/));
  await check("沒有任何來源根：全部拒絕", async () => {
    let msg = null;
    try { await RR.resolveInRoots(path.join(root, "a.bin"), []); } catch (e) { msg = e.message; }
    assert.ok(/不在使用者選的資料來源內/.test(msg));
  });
  await check("不存在的檔案：明確拒絕", () => rejects(path.join(root, "nope.bin"), /不存在/));

  await check("連結：來源根之內的目錄連結（junction／symlink）指向根之外，經由它的路徑被拒絕", async () => {
    const outDir = path.join(base, "outdir");
    fs.mkdirSync(outDir);
    fs.writeFileSync(path.join(outDir, "c.bin"), data);
    const link = path.join(root, "linkdir");
    try { fs.symlinkSync(outDir, link, "junction"); }
    catch (e) { return "skip"; }   // 建不了連結（權限）時標記略過，不假裝通過
    await rejects(path.join(link, "c.bin"), /不在使用者選的資料來源內/);
  });

  await check("單次讀取上限：超過 8 MB 拒絕，offset 為負或非整數拒絕", async () => {
    const t = await RR.resolveInRoots(path.join(root, "a.bin"), [root]);
    await assert.rejects(RR.readRangeFile(t, 0, RR.MAX_BYTES + 1), /單次上限/);
    await assert.rejects(RR.readRangeFile(t, -1, 4), /非負整數/);
    await assert.rejects(RR.readRangeFile(t, 1.5, 4), /非負整數/);
  });

  await check("rootPathsFrom：只取 rootPath 字串", () => {
    assert.deepStrictEqual(RR.rootPathsFrom([{ rootPath: "C:\\a" }, { id: 1 }, null]), ["C:\\a"]);
    assert.deepStrictEqual(RR.rootPathsFrom(null), []);
  });

  console.log("\n" + pass + " 通過，" + fail + " 失敗，" + skip + " 略過（需要符號連結權限）");
  try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* */ }
  process.exitCode = fail ? 1 : 0;
})();
