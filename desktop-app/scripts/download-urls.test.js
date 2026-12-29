// 用本機 HTTP 伺服器實測批次下載。跑法：node scripts/download-urls.test.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { downloadUrls, planItems, cleanPart } = require("../download-urls.js");

// Node 18 以下沒有 fetch：用 http 模組湊一個只夠這支測試用的
if (typeof globalThis.fetch !== "function") {
  globalThis.fetch = (url, { signal } = {}) => new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      signal.addEventListener("abort", () => res.destroy(new Error("aborted")));
      resolve({ ok: res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[k] || null }, body: res });
    });
    req.on("error", reject);
    signal.addEventListener("abort", () => req.destroy(new Error("aborted")));
  });
}

(async () => {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/ok/")) { res.writeHead(200, { "content-type": "audio/mpeg" }); return res.end("data:" + req.url); }
    if (req.url === "/page.mp3") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>login</html>"); }
    if (req.url === "/stall.mp3") { res.writeHead(200, { "content-type": "audio/mpeg" }); res.write("x"); return; }
    res.writeHead(404); res.end();
  });
  const sockets = new Set(); server.on("connection", (s) => sockets.add(s));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fa-dl-"));
  const dir = path.join(root, "英語", "LUT Baby Wonderland");
  try {
    const urls = [base + "/ok/story_ch_E1_Hurry%20Little%20Red.mp3", base + "/ok/a/same.mp3", base + "/ok/b/same.mp3", base + "/missing.mp3", base + "/page.mp3", base + "/stall.mp3", "file:///etc/passwd", { url: base + "/ok/x", name: "..\\..\\evil.mp3" }];
    const r = await downloadUrls({ items: urls, dir }, { allowedRoots: [root], idleMs: 500 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.downloaded, 4);
    assert.strictEqual(r.failed_count, 4);
    const names = fs.readdirSync(dir).sort();
    assert.ok(names.includes("story_ch_E1_Hurry Little Red.mp3"), names.join());
    assert.ok(names.includes("same.mp3") && names.includes("same (1).mp3"), names.join());
    assert.ok(!names.some((n) => n.endsWith(".part") || n === "page.mp3" || n === "stall.mp3"), names.join());
    assert.deepStrictEqual(fs.readdirSync(root), ["英語"], "檔名不能跳出資料夾");

    const again = await downloadUrls({ items: urls.slice(0, 1), dir }, { allowedRoots: [root] });
    assert.strictEqual(again.skipped, 1);

    // 授權資料夾以外：沒同意就不寫
    const outside = path.join(root, "outside");
    const no = await downloadUrls({ items: urls.slice(0, 1), dir: outside }, { allowedRoots: [dir], confirm: async () => false });
    assert.strictEqual(no.ok, false);
    assert.ok(!fs.existsSync(outside));
    const yes = await downloadUrls({ items: urls.slice(0, 1), dir: outside }, { allowedRoots: [dir], confirm: async () => true });
    assert.strictEqual(yes.ok, true);

    assert.strictEqual(planItems(["http://x/con.mp3"])[0].name, "_con.mp3");

    // 照指定格式命名（使用者的範本範例）
    assert.strictEqual(cleanPart("Dino's Gift"), "Dinos_Gift");
    assert.strictEqual(cleanPart("Run！Alice?"), "Run_Alice");
    assert.strictEqual(cleanPart("Dino&#39;s &amp; 中文"), "Dinos_中文");
    const named = planItems([
      { url: "http://x/a/pic.png", seq: 1, title: "Hurry Little Red" },
      { url: "http://x/story_ch_E1_Hurry%20Little%20Red.mp3", seq: 1 },
      { url: "http://x/story_en_E1_Hurry%20Little%20Red.mp3", seq: 1 },
    ], { namePattern: "{seq}-{title}{ext}", strip: /^story_(ch|en)_[A-Za-z]+\d+_/g }).map((p) => p.name);
    assert.deepStrictEqual(named, ["1-Hurry_Little_Red.png", "1-Hurry_Little_Red.mp3", "1-Hurry_Little_Red (1).mp3"]);
    assert.strictEqual(planItems(["http://x/q.mp3"], { namePattern: "{seq:03}-{name}" })[0].name, "001-q.mp3");
    assert.strictEqual(planItems([{ url: "http://x/q.mp3", title: "../../up" }], { namePattern: "{title}" })[0].name, "up.mp3");

    const dryDir = path.join(root, "dry");
    const dry = await downloadUrls({ items: urls.slice(0, 1), dir: dryDir, name_pattern: "{seq}-{name}{ext}", dry_run: true }, { allowedRoots: [root] });
    assert.strictEqual(dry.files[0].name, "1-story_ch_E1_Hurry_Little_Red.mp3");
    assert.ok(!fs.existsSync(dryDir));

    // 暫時性錯誤重試，404 不重試
    const hits = {};
    const flaky = async (u) => { hits[u] = (hits[u] || 0) + 1; const st = u.endsWith("404") ? 404 : (hits[u] < 3 ? 503 : 200); return { ok: st === 200, status: st, headers: { get: () => null }, body: [Buffer.from("z")] }; };
    const rr = await downloadUrls({ items: ["http://x/f.bin", "http://x/404"], dir: path.join(root, "retry") }, { allowedRoots: [root], fetchImpl: flaky });
    assert.strictEqual(rr.downloaded, 1);
    assert.strictEqual(hits["http://x/f.bin"], 3);
    assert.strictEqual(hits["http://x/404"], 1);
    console.log("download-urls: all passed");
  } finally {
    sockets.forEach((s) => s.destroy()); server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
