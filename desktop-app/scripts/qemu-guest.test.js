// 瀏覽器裡的 Linux（QEMU）的主行程部分：下載、核對、續傳；伺服器的金鑰、標頭、Range、tcache；代抓的規則；qemu-program.js 是最新的。用法：node scripts/qemu-guest.test.js
"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), crypto = require("crypto"), zlib = require("zlib");
const Q = require("../qemu-guest.js"), LIST = require("../qemu-assets-list.js"); let n = 0; const ok = (c, m) => { assert(c, m); n++; }, sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const get = (url, headers, method, body) => new Promise((done, no) => { const r = http.request(url, { headers, method }, (x) => { const c = []; x.on("data", (d) => c.push(d)); x.on("end", () => done({ status: x.statusCode, headers: x.headers, body: Buffer.concat(c) })); }); r.on("error", no); r.end(body); });
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fa-qemu-"));
  try {
    // 假的系統檔，每檔兩片
    const list = { version: "t", url: "http://x/y", files: {} }, parts = {}; for (const f of Q.ALL) { const b = f.endsWith(".gz") ? zlib.gzipSync(Buffer.from(f)) : Buffer.from(f + " ".repeat(50)), p = [b.subarray(0, 9), b.subarray(9)].map((d, i) => { const file = f + ".00" + i; parts[file] = d; return { file, size: d.length, sha256: sha(d) }; }); list.files[f] = { size: b.length, sha256: sha(b), parts: p }; }
    let asked = [], spoil = null; const fake = async (u) => { const f = u.split("/").pop(); asked.push(f); if (spoil === f) return { ok: true, arrayBuffer: async () => Buffer.from("bad") }; return { ok: !!parts[f], status: 404, arrayBuffer: async () => parts[f] }; };
    const near = process.env.FA_QEMU_ASSETS; delete process.env.FA_QEMU_ASSETS;
    const A = Q.assets({ userDataDir: tmp, list, fetch: fake, retryMs: 1 }); spoil = "load-debian.js.001"; const from = A.from("x86");
    if (from === "source") console.log("（隔壁有 WebServices 原始碼：下載的部分用 own 目錄測不到來源選擇，只測下載）");
    // 來源選擇看得到隔壁的原始碼時就不會下載；用一份搬走的模組測下載
    const iso = path.join(tmp, "iso", "a", "b"); fs.mkdirSync(iso, { recursive: true }); for (const f of ["qemu-guest.js", "qemu-assets-list.js"]) fs.copyFileSync(path.join(__dirname, "..", f), path.join(iso, f)); const I = require(path.join(iso, "qemu-guest.js"));
    const B = I.assets({ userDataDir: tmp, list, fetch: fake, retryMs: 1 }), says = []; ok(B.from("x86") === "download", "沒有別的來源就下載");
    await assert.rejects(B.prepare("x86", (x) => says.push(x)), /核對不過/); n++; ok(asked.filter((x) => x === spoil).length === 4, "壞片重試四次"); ok(B.from("x86") === "download" && !fs.existsSync(path.join(B.own, "load-debian.js")), "沒齊的檔不會留下");
    const before = asked.length; spoil = null; const done = await B.prepare("x86", (x) => says.push(x)); ok(done === B.own && Q.NEED.x86.every((f) => sha(fs.readFileSync(path.join(done, f))) === list.files[f].sha256), "下載完整"); ok(!asked.slice(before).includes("out.js.000") && !asked.slice(before).includes("load-debian.js.000"), "已有的片不重抓"); ok(says.every((x) => x.done <= x.total), "進度");
    const c0 = asked.length; await B.prepare("desktop", () => {}); ok(!asked.slice(c0).includes("out.js.000") && asked.slice(c0).includes("load-desktop.js.000"), "另一台只補缺的"); ok(B.from("desktop") === "pack", "裝好了");
    list.files["out.js"].sha256 = "0"; ok(B.missing("x86").join() === "out.js", "清單換版就重抓");
    ok(I.assets({ userDataDir: path.join(tmp, "none"), list: { files: {} } }).from("x86") === null, "沒有來源"); await assert.rejects(I.assets({ userDataDir: path.join(tmp, "none"), list: { files: {} } }).prepare("x86", () => {}), /沒有系統檔/); n++;

    // 伺服器
    const s = Q.server({ userDataDir: tmp, assets: B.own, port: 0 }), at = await s.listen(), key = /key=(\w+)/.exec(at.url)[1], ck = { cookie: "fa_qemu=" + key };
    ok((await get(at.origin + "/")).status === 403 && (await get(at.origin + "/q/out.js", { cookie: "fa_qemu=x" })).status === 403, "沒有金鑰不給"); ok((await get(at.origin + "/enter?key=bad")).status === 403, "錯的金鑰");
    const e = await get(at.url); ok(e.status === 302 && /HttpOnly; SameSite=Strict/.test(e.headers["set-cookie"][0]), "進門換 cookie"); ok((await get(at.origin + "/", Object.assign({ host: "evil.example" }, ck))).status === 403, "Host 不對不給");
    const h = await get(at.origin + "/", ck); ok(h.headers["cross-origin-opener-policy"] === "same-origin" && h.headers["cross-origin-embedder-policy"] === "require-corp" && /FaQemuLocal/.test(h.body), "頁面有隔離標頭");
    for (const m of h.body.toString().matchAll(/(?:src|href)="(\/[^"?]+)/g)) ok((await get(at.origin + m[1], ck)).status === 200, m[1]);
    ok((await get(at.origin + "/q/out.js", ck)).status === 404, "還沒準備好"); ok((await get(at.origin + "/prepare?guest=zzz", ck)).status === 404, "沒有這種機器"); ok(/"ok":true/.test((await get(at.origin + "/prepare?guest=x86", ck)).body), "準備");
    const r = await get(at.origin + "/q/load-debian.js", Object.assign({ range: "bytes=2-5" }, ck)); ok(r.status === 206 && r.body.toString() === "ad-d" && r.headers["content-range"].startsWith("bytes 2-5/"), "Range"); ok((await get(at.origin + "/q/load-debian.js", Object.assign({ range: "bytes=999-" }, ck))).status === 416, "超出範圍");
    const t = await get(at.origin + "/tcache/terminal?v=1", ck); ok(t.headers["content-encoding"] === "gzip" && t.headers["content-type"] === "application/wasm" && zlib.gunzipSync(t.body).toString() === "tcache-terminal.wasm.gz", "tcache 送成壓縮的 wasm");
    for (const p of ["/q/..%2f..%2finstalled.json", "/q/installed.json", "/q/%2e%2e/x", "/__proto__", "/j/../x"]) ok((await get(at.origin + p, ck)).status === 404, p);
    const post = (b, o) => get(at.origin + "/relay", Object.assign({ origin: at.origin }, ck, o), "POST", JSON.stringify(b)); ok((await post({ url: "http://example.com" }, { origin: "http://evil.example" })).status === 403, "別的來源不能代抓");
    for (const u of ["http://127.0.0.1:" + new URL(at.origin).port + "/", "http://localhost/", "http://[::1]/", "http://10.1.2.3/", "http://[::ffff:127.0.0.1]/", "http://169.254.169.254/", "http://2130706433/", "file:///etc/passwd", "http://example.com:22/"]) { const x = await post({ url: u }); ok(x.status === 403 && /"refused":true/.test(x.body), u + " " + x.body); }
    s.close();

    // 代抓本身：用測試的 lookup 指到本機伺服器
    const seen = [], T = http.createServer((q, a) => { const c = []; q.on("data", (d) => c.push(d)); q.on("end", () => { seen.push([q.method, q.url, q.headers, Buffer.concat(c).toString()]); if (q.url === "/go") { a.writeHead(302, { location: "/end" }); return a.end(); } if (q.url === "/out") { a.writeHead(302, { location: "http://127.0.0.1:1/" }); return a.end(); } if (q.url === "/big") return a.end(Buffer.alloc(2 * 1048576)); a.setHeader("x-a", "b"); a.end("hi"); }); }); await new Promise((d) => T.listen(0, "127.0.0.1", d));
    const look = (_h, o, cb) => (o.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4)), base = "http://site.test:" + T.address().port; let x = await Q.relay({ url: base + "/go", method: "POST", headers: { A: "1", Host: "zz", "Content-Length": "99" }, body_base64: Buffer.from("abc").toString("base64") }, look);
    ok(x.ok && x.status === 200 && Buffer.from(x.body_base64, "base64").toString() === "hi" && x.redirects === 1 && x.headers["x-a"] === "b", "轉址與內容"); ok(seen[0][0] === "POST" && seen[0][3] === "abc" && seen[0][2].a === "1" && seen[0][2].host.startsWith("site.test") && seen[1][0] === "GET", "標頭與本體"); ok(!(await Q.relay({ url: base + "/big", max_mb: 1 }, look)).ok, "太大就停"); T.close();
    ok(!Q.allowed("172.20.1.1") && !Q.allowed("fd00::1") && Q.allowed("8.8.8.8") && Q.allowed("2606:4700::1"), "位址規則");

    ok(Q.ALL.every((f) => LIST.files[f] && LIST.files[f].parts.every((p) => p.size <= 20 * 1024 * 1024) && LIST.files[f].parts.reduce((a, p) => a + p.size, 0) === LIST.files[f].size), "清單齊全");
    ok(require("./build-qemu-program.js").build() === fs.readFileSync(path.join(__dirname, "..", "qemu-program.js"), "utf8"), "qemu-program.js 不是最新的：執行 node scripts/build-qemu-program.js"); if (near) process.env.FA_QEMU_ASSETS = near;
    console.log("qemu-guest: " + n + " 項通過");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
