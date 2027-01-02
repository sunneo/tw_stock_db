// 瀏覽器裡的 Linux（QEMU 編成 wasm）在桌面版：/run-qemu-terminal-x86、/run-qemu-desktop、/run-qemu-conf、/run-qemu-mount。
// 程式是 redmine_ai_chat 外掛的那一份（qemu-program.js，scripts/qemu-sync.js 抄來）。它要 SharedArrayBuffer，主視窗的 file:// 沒有跨來源隔離，
// 所以在本機 127.0.0.1 開一個帶 COOP／COEP 的伺服器，用獨立視窗顯示。模擬器、系統映像、機器碼全部在那個視窗裡跑，這裡只送檔案。
//   系統檔（約 350 MB，已壓縮）從哪來：FA_QEMU_ASSETS → 下載過的（userData/qemu/assets）→ 隔壁的 WebServices 原始碼 → 第一次用到時下載（qemu-assets-list.js，每片核對 sha256）。
//   虛擬磁碟、休眠影像、授權的資料夾存在這個來源的瀏覽器儲存空間，所以連接埠固定。
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto"), http = require("http"), https = require("https"), dns = require("dns"), net = require("net");
const LIST = require("./qemu-assets-list.js"), PORT = 47921;
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const COMMON = ["qemu-assets.json", "out.js", "qemu-system-x86_64.worker.js", "qemu-system-x86_64.wasm.gz", "c2w-net-proxy.wasm.gz", "disk-data-base.bin.gz", "load-rom.js", "load-rom.data.gz", "load-debian.js", "load-debian.data.gz"];
const NEED = {
  x86: COMMON.concat("load-kernel.js", "load-kernel.data.gz", "load-initramfs.js", "load-initramfs.data.gz", "tcache-terminal.bin.gz", "tcache-terminal.wasm.gz"),
  desktop: COMMON.concat("load-desktop.js", "load-desktop.data.gz", "tcache-desktop.bin.gz", "tcache-desktop.wasm.gz")
};
const ALL = [...new Set(NEED.x86.concat(NEED.desktop))];
const TYPE = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".py": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8" };

// ---------- 系統檔 ----------
function assets(o) {
  const own = path.join(o.userDataDir, "qemu", "assets"), list = o.list || LIST, mark = path.join(own, "installed.json"), get = o.fetch || fetch;
  const near = path.join(__dirname, "..", "..", "WebServices", "redmine", "plugins", "redmine_ai_chat", "assets", "qemu");
  const whole = (dir, guest) => !!dir && NEED[guest].every((n) => fs.existsSync(path.join(dir, n)));
  const marks = () => { try { return JSON.parse(fs.readFileSync(mark, "utf8")); } catch (_) { return {}; } };
  const missing = (guest) => { const m = marks(); return NEED[guest].filter((n) => !list.files[n] || m[n] !== list.files[n].sha256 || !fs.existsSync(path.join(own, n))); };
  let dir = null, job = null;
  // 一片一片下載；核對過的片留著，斷線後接著下載。整個檔案齊了才換上去
  async function download(guest, say) {
    const todo = missing(guest), none = todo.filter((n) => !list.files[n]); if (none.length || !list.url) throw new Error("這一版還沒有可以下載的系統檔");
    const total = todo.reduce((a, n) => a + list.files[n].size, 0), base = list.url.replace(/\/?$/, "/"), tmp = path.join(own, ".parts"); let done = 0;
    await fs.promises.mkdir(tmp, { recursive: true }); say({ done, total });
    for (const n of todo) {
      const want = list.files[n], got = [];
      for (const p of want.parts) {
        const at = path.join(tmp, p.sha256); got.push(at);
        if (!fs.existsSync(at)) {
          let last = null, ok = false;
          for (let k = 0; k < 4 && !ok; k++) {
            try {
              const r = await get(base + p.file); if (!r.ok) throw new Error("HTTP " + r.status + "：" + p.file); const b = Buffer.from(await r.arrayBuffer()); if (b.length !== p.size || sha(b) !== p.sha256) throw new Error("核對不過：" + p.file);
              await fs.promises.writeFile(at + ".new", b); await fs.promises.rename(at + ".new", at); ok = true;
            } catch (e) { last = e; if (k < 3) await new Promise((r) => setTimeout(r, o.retryMs || 800 * (k + 1))); }
          }
          if (!ok) throw new Error("系統檔下載失敗（" + String((last && last.message) || last) + "）");
        }
        done += p.size; say({ done, total });
      }
      const to = path.join(own, n), h = crypto.createHash("sha256"), w = fs.createWriteStream(to + ".new");
      for (const f of got) { const b = await fs.promises.readFile(f); h.update(b); if (!w.write(b)) await new Promise((r) => w.once("drain", r)); }
      await new Promise((ok, no) => { w.on("error", no); w.end(ok); });
      if (h.digest("hex") !== want.sha256) { for (const f of got) fs.rmSync(f, { force: true }); throw new Error("合併後核對不過：" + n); }
      await fs.promises.rename(to + ".new", to); await fs.promises.writeFile(mark, JSON.stringify(Object.assign(marks(), { [n]: want.sha256 }))); for (const f of got) fs.rmSync(f, { force: true });
    }
  }
  return {
    own, missing, dir: () => dir,
    from: (guest) => { const env = o.assets || process.env.FA_QEMU_ASSETS; return whole(env, guest) ? "env" : !missing(guest).length ? "pack" : whole(near, guest) ? "source" : list.url && NEED[guest].every((n) => list.files[n]) ? "download" : null; },
    async prepare(guest, say) {
      const from = this.from(guest); if (!from) throw new Error("沒有系統檔，這一版也還沒有可以下載的來源");
      if (from === "download") { const wait = job || Promise.resolve(); const mine = job = wait.catch(() => {}).then(() => (missing(guest).length ? download(guest, say) : null)); try { await mine; } finally { if (job === mine) job = null; } }
      dir = from === "env" ? o.assets || process.env.FA_QEMU_ASSETS : from === "source" ? near : own; return dir;
    }
  };
}

// ---------- 客體的網路：瀏覽器自己抓不到的（CORS、混合內容）由這裡代抓。規則同外掛的 QemuNetRelay：不准連本機、內網與不是網頁的埠 ----------
const never = new net.BlockList(), REFUSED = new Set([22, 23, 25, 110, 143, 135, 139, 445, 465, 587, 993, 995, 1433, 1521, 2375, 2376, 2379, 3306, 3389, 5432, 5984, 6379, 9200, 11211, 27017]);
for (const [a, n] of [["0.0.0.0", 8], ["127.0.0.0", 8], ["169.254.0.0", 16], ["192.0.0.0", 24], ["192.0.2.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10]]) never.addSubnet(a, n, "ipv4");
for (const [a, n] of [["::", 128], ["::1", 128], ["fe80::", 10], ["ff00::", 8], ["2001:db8::", 32], ["64:ff9b::", 96], ["fc00::", 7]]) never.addSubnet(a, n, "ipv6");
const allowed = (ip) => { const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip), a = m ? m[1] : ip; return !never.check(a, net.isIPv6(a) ? "ipv6" : "ipv4"); };
// 連線用的就是這裡查到、檢查過的位址，中途換 DNS 答案沒有用
const lookup = (host, opts, cb) => dns.lookup(host, { all: true, family: opts.family || 0 }, (e, l) => { if (e) return cb(e); const bad = l.find((x) => !allowed(x.address)); if (bad) return cb(Object.assign(new Error(host + " 是本機或內網位址，不代抓"), { refused: true })); return opts.all ? cb(null, l) : cb(null, l[0].address, l[0].family); });
const SKIP = /^(host|content-length|connection|transfer-encoding|te|upgrade|expect|accept-encoding|proxy-.*|keep-alive|forwarded|x-forwarded-.*|x-real-ip)$/i;
function once(u, method, headers, body, cap, until, look) {
  return new Promise((ok, no) => {
    const no2 = (m) => no(Object.assign(new Error(m), { refused: true })), host = u.hostname.replace(/^\[|\]$/g, "");
    if (!/^https?:$/.test(u.protocol)) return no2("不支援的網址"); if (REFUSED.has(+u.port)) return no2("不准連 " + u.port + " 埠"); if (net.isIP(host) && look === lookup && !allowed(host)) return no2(host + " 是本機或內網位址，不代抓");
    const rq = (u.protocol === "https:" ? https : http).request(u, { method, headers, lookup: look }, (r) => {
      const c = []; let n = 0; r.on("data", (d) => { n += d.length; if (n > cap) rq.destroy(new Error("回應超過 " + cap / 1048576 + " MB")); else c.push(d); }); r.on("end", () => { clearTimeout(t); ok({ status: r.statusCode, headers: r.headers, body: Buffer.concat(c) }); }); r.on("error", no);
    }), t = setTimeout(() => rq.destroy(new Error("逾時")), Math.max(1, until - Date.now()));
    rq.on("error", (e) => { clearTimeout(t); no(e); }); rq.end(body || undefined);
  });
}
async function relay(q, look = lookup) {
  let u, method = String(q.method || "GET").toUpperCase(), body = q.body_base64 ? Buffer.from(String(q.body_base64), "base64") : null, hops = 0; const headers = {}, cap = Math.min(256, Math.max(1, +q.max_mb || 128)) * 1048576, until = Date.now() + Math.min(110, Math.max(1, +q.timeout || 110)) * 1000;
  try {
    u = new URL(String(q.url)); if (!["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"].includes(method)) method = "GET"; for (const [k, v] of Object.entries(q.headers || {})) if (!SKIP.test(k)) headers[k] = String(v);
    for (;;) {
      const r = await once(u, method, body && !/^(GET|HEAD)$/.test(method) ? Object.assign({ "content-length": body.length }, headers) : headers, /^(GET|HEAD)$/.test(method) ? null : body, cap, until, look);
      if (q.follow !== false && q.follow !== "false" && [301, 302, 303, 307, 308].includes(r.status) && r.headers.location) {
        if (++hops > 5) throw new Error("轉址太多次"); const to = new URL(r.headers.location, u); if (to.origin !== u.origin) for (const k of Object.keys(headers)) if (/^(authorization|cookie)$/i.test(k)) delete headers[k]; u = to; if (r.status < 304 && !/^(GET|HEAD)$/.test(method)) { method = "GET"; body = null; } continue;
      }
      const h = {}; for (const [k, v] of Object.entries(r.headers)) h[k] = Array.isArray(v) ? v.join(", ") : v; return { ok: true, status: r.status, headers: h, body_base64: r.body.toString("base64"), final_url: u.href, redirects: hops };
    }
  } catch (e) { return { ok: false, error: String((e && e.message) || e), refused: !!(e && e.refused) }; }
}

// ---------- 伺服器 ----------
function server(o) {
  const A = assets(o), key = crypto.randomBytes(24).toString("hex"), prog = o.program || require("./qemu-program.js"); let origin = "", relays = 0;
  const HEAD = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
  function file(req, res, name, more) {
    const at = A.dir() && ALL.includes(name) && path.join(A.dir(), name); if (!at || !fs.existsSync(at)) { res.writeHead(404, HEAD); return res.end(); }
    const size = fs.statSync(at).size, m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || ""), h = Object.assign({}, HEAD, { "Content-Type": TYPE[path.extname(name)] || "application/octet-stream", "Accept-Ranges": "bytes", "Cache-Control": "no-cache" }, more);
    let from = 0, to = size - 1, code = 200; if (m && !more) { from = +m[1]; to = m[2] ? Math.min(+m[2], size - 1) : size - 1; if (from > to) { res.writeHead(416, Object.assign(HEAD, { "Content-Range": "bytes */" + size })); return res.end(); } code = 206; h["Content-Range"] = "bytes " + from + "-" + to + "/" + size; }
    h["Content-Length"] = to - from + 1; res.writeHead(code, h); if (req.method === "HEAD") return res.end();
    const s = fs.createReadStream(at, { start: from, end: to }); s.on("error", () => res.destroy()); res.on("close", () => s.destroy()); s.pipe(res);
  }
  async function answer(req, res) {
    const u = new URL(req.url, origin), p = decodeURIComponent(u.pathname); if (req.headers.host !== new URL(origin).host) { res.writeHead(403); return res.end(); }
    if (p === "/enter" && u.searchParams.get("key") === key) { const mv = u.searchParams.get("moved"); res.writeHead(302, { "Set-Cookie": "fa_qemu=" + key + "; Path=/; HttpOnly; SameSite=Strict", Location: "/" + (/^\d+$/.test(mv || "") ? "?moved=" + mv : "") }); return res.end(); }
    if (!(req.headers.cookie || "").split(/;\s*/).includes("fa_qemu=" + key)) { res.writeHead(403); return res.end(); }
    if (p === "/relay" && req.method === "POST") {
      if (req.headers.origin !== origin) { res.writeHead(403); return res.end(); }
      const c = []; let n = 0; for await (const d of req) { n += d.length; if (n > 30 * 1048576) { res.writeHead(413, HEAD); return res.end(); } c.push(d); } let q; try { q = JSON.parse(Buffer.concat(c).toString("utf8")); } catch (_) { res.writeHead(400, HEAD); return res.end(); }
      if (relays >= 8) { res.writeHead(503, HEAD); return res.end(); } relays++; let r; try { r = await relay(q, o.lookup); } finally { relays--; } res.writeHead(r.ok ? 200 : r.refused ? 403 : 502, Object.assign({}, HEAD, { "Content-Type": "application/json" })); return res.end(JSON.stringify(r));
    }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, HEAD); return res.end(); }
    if (p === "/prepare") {
      const g = u.searchParams.get("guest"); if (!NEED[g]) { res.writeHead(404, HEAD); return res.end(); } res.writeHead(200, Object.assign({}, HEAD, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" }));
      const say = (x) => res.write(JSON.stringify(x) + "\n"); try { await A.prepare(g, say); say({ ok: true }); } catch (e) { say({ error: String((e && e.message) || e) }); } return res.end();
    }
    // 預先翻好的程式：瀏覽器只替「從 HTTP 直接編譯的模組」留機器碼，所以送成 application/wasm＋gzip（外掛的 AiChatQemuTcacheController）
    const t = /^\/tcache\/(terminal|desktop)$/.exec(p); if (t) return file(req, res, "tcache-" + t[1] + ".wasm.gz", { "Content-Type": "application/wasm", "Content-Encoding": "gzip", "Cache-Control": "private, max-age=31536000, immutable" });
    if (p.startsWith("/q/")) return file(req, res, p.slice(3));
    const f = Object.prototype.hasOwnProperty.call(prog.files, p) ? prog.files[p] : null; if (f === null) { res.writeHead(404, HEAD); return res.end(); }
    res.writeHead(200, Object.assign({}, HEAD, { "Content-Type": p === "/" ? "text/html; charset=utf-8" : TYPE[path.extname(p)] || "text/plain; charset=utf-8", "Cache-Control": "no-cache" })); res.end(f);
  }
  const srv = http.createServer((req, res) => { answer(req, res).catch((e) => { console.warn("[qemu] " + ((e && e.message) || e)); if (!res.headersSent) res.writeHead(500); res.end(); }); });
  async function listen() {
    const first = o.port === undefined ? PORT : o.port;
    for (let p = first; ; p++) {
      const ok = await new Promise((done, no) => { const e = (x) => (x.code === "EADDRINUSE" && p < first + 20 ? done(false) : no(x)); srv.once("error", e); srv.listen(p, "127.0.0.1", () => { srv.off("error", e); done(true); }); });
      if (ok) { origin = "http://127.0.0.1:" + srv.address().port; return { origin, url: origin + "/enter?key=" + key + (first && p !== first ? "&moved=" + first : "") }; }
    }
  }
  return { listen, assets: A, close: () => { srv.close(); srv.closeAllConnections(); } };
}

// ---------- 視窗與指令 ----------
function register(ipcMain, deps) {
  const E = deps.electron; let s = null, at = null, win = null, opening = null;
  const js = (code) => win.webContents.executeJavaScript(code, true), alive = () => win && !win.isDestroyed();
  async function show() {
    if (alive()) { if (win.isMinimized()) win.restore(); win.show(); return; } if (opening) return opening;
    return (opening = (async () => {
      if (!s) { s = server(Object.assign({ userDataDir: deps.userDataDir }, deps.options)); try { at = await s.listen(); } catch (e) { s = null; throw e; } }
      const sess = E.session.fromPartition("persist:fa-qemu"), may = ["clipboard-read", "clipboard-sanitized-write", "fullscreen", "fileSystem", "keyboardLock", "pointerLock", "persistent-storage", "durable-storage"]; // fileSystem：只有使用者在選資料夾視窗選過的
      sess.setPermissionRequestHandler((_w, p, ok) => ok(may.includes(p))); sess.setPermissionCheckHandler((_w, p, from) => may.includes(p) && String(from || "").replace(/\/$/, "") === at.origin);
      const w = win = new E.BrowserWindow({ width: 1280, height: 860, title: "Linux（QEMU）", autoHideMenuBar: true, backgroundColor: "#0d1117", show: deps.show !== false, webPreferences: { session: sess, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
      const away = (u) => { if (/^https?:/.test(u)) E.shell.openExternal(u); };
      w.webContents.setWindowOpenHandler(({ url }) => { away(url); return { action: "deny" }; }); w.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(at.origin + "/")) { e.preventDefault(); away(url); } });
      let leaving = false; const limit = (p, ms, other) => Promise.race([p.catch(() => other), new Promise((ok) => setTimeout(() => ok(other), ms))]);
      w.on("close", (e) => {
        if (leaving) return; e.preventDefault();
        (async () => {
          const c = await limit(w.webContents.executeJavaScript("window.FaQemuHost ? FaQemuHost.closing() : {}"), 3000, {});
          if (c.running && !c.kept) { const a = await E.dialog.showMessageBox(w, { type: "question", message: "關掉這個 Linux？", detail: "系統變更放在記憶體裡，關掉就沒有了。要保留請先用「State」選單休眠，或在設定把系統變更改放虛擬磁碟。", buttons: ["取消", "關掉"], defaultId: 0, cancelId: 0, noLink: true }); if (a.response !== 1) return; }
          leaving = true; if (c.running) await limit(w.webContents.executeJavaScript("FaQemuHost.leave().then(() => 1)"), 30000, 0); if (!w.isDestroyed()) w.destroy();
        })();
      });
      w.on("closed", () => { if (win === w) win = null; });
      w.webContents.on("render-process-gone", () => { leaving = true; });
      await w.loadURL(at.url);
    })().finally(() => { opening = null; }));
  }
  const on = (n, f) => ipcMain.handle("fa:qemu:" + n, async (_e, a) => { try { return await f(a || {}); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } });
  on("open", async (a) => { const g = a.guest === "desktop" ? "desktop" : "x86"; await show(); win.focus(); js("FaQemuHost.start(" + JSON.stringify(g) + "," + JSON.stringify(String(a.args || "")) + "," + !!a.restore + ").catch((e) => AiChatDialog.notify(e.message))").catch(() => {}); return { ok: true }; });
  on("conf", async () => { await show(); win.focus(); await js("FaQemuHost.conf()"); return { ok: true }; });
  on("mount", async (a) => { if (!alive()) return { ok: false, error: "沒有執行中的 Linux：先用 /run-qemu-terminal-x86 或 /run-qemu-desktop 開一台" }; const r = await js("FaQemuHost.mount(" + JSON.stringify(a.what === "umount" ? "umount" : "mount") + "," + JSON.stringify(String(a.text || "")) + ")"); return r.ok ? r : { ok: false, error: r.text }; });
  if (E.app) E.app.on("will-quit", () => { if (s) s.close(); });
  return { show, window: () => win, origin: () => at && at.origin };
}
module.exports = { register, server, assets, relay, allowed, NEED, ALL, PORT };
