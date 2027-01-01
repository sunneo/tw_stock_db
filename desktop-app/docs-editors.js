// 完整編輯器（shared documents 的那一套）在桌面版裡用：文件、試算表、簡報、PDF、OpenDocument、md、ipynb、CAD（dxf／dwg）、3D 場景，
// 以及整個資料夾當專案（C/C++、C#／WPF、Java、Python… 的編輯、編譯、執行）。做法：在本機 127.0.0.1 開它原本的伺服器，用獨立視窗顯示。
//   程式從哪來：FA_DOCS_EDITORS_ROOT → 下載過的資產包（userData/docs-editors/root）→ 隔壁的 WebServices 原始碼；
//   Java、.NET、C/C++ 標頭：專案第一次用到才下載（docs-packs.js；每片與合併後都核對 sha256）。
//   AI：編輯器裡的 AI 請求轉給 Floating AI Assistant 目前設定的模型（渲染端代答），沒有另外的設定。
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const Packs = require("./docs-packs.js"), LIST = require("./docs-packs-list.js");
const DESK = "shared-documents-desktop", MAX_BYTES = 100 * 1024 * 1024;

// 用得到哪一包：看編輯器要的網址
function packOf(url) {
  const m = /^\/plugin_assets\/(redmine_sharepoint_editors\/java\/(\d+)\/|redmine_sharepoint_editors\/dotnet\/|redmine_ai_chat\/clang\/)/.exec(url); if (!m) return null;
  return m[2] ? { name: "java-" + m[2], dir: DESK + "/runtimes/java/" + m[2] } : /dotnet/.test(m[1]) ? { name: "dotnet", dir: DESK + "/runtimes/dotnet" } : { name: "cxx-headers", dir: "redmine/plugins/redmine_ai_chat/assets/clang" };
}
const complete = (root) => !!root && ["server.js", "paths.js", "formats.json"].every((f) => fs.existsSync(path.join(root, DESK, f))) && fs.existsSync(path.join(root, "redmine/plugins/redmine_sharepoint_editors/assets/javascripts"));

// deps: { userDataDir, electron, getMainWindow, root, get(下載) }；測試時 electron 可以沒有（只開伺服器）
function host(deps) {
  const own = path.join(deps.userDataDir, "docs-editors", "root"), E = deps.electron, key = crypto.randomBytes(24).toString("hex");
  const open = new Map(), asks = new Map(), loads = new Map(); let next = 1, lib = null;
  const main = () => { try { const w = deps.getMainWindow && deps.getMainWindow(); return w && !w.isDestroyed() ? w : null; } catch (_) { return null; } };
  const tell = (m) => { const w = main(); if (w) w.webContents.send("fa:docsEditors:event", m); if (deps.onEvent) deps.onEvent(m); };
  const root = () => [deps.root, process.env.FA_DOCS_EDITORS_ROOT, own, path.join(__dirname, "..", "..", "WebServices")].find(complete) || null;

  async function ensure(name) {
    const want = LIST[name]; if (!want) return false; if (loads.has(name)) return loads.get(name);
    const job = Packs.install(own, want, { get: deps.get, progress: (p) => tell({ type: "download", name: p.name, label: p.label, done: p.done, total: p.total }) })
      .then(() => { tell({ type: "downloaded", name, label: want.label }); return true; }, (e) => { tell({ type: "download-failed", name, label: want.label, error: String((e && e.message) || e) }); throw e; }).finally(() => loads.delete(name));
    loads.set(name, job); return job;
  }
  // 編輯器的程式沒有裝：清單裡有這一包才下載得到
  async function program() {
    let r = root(); const want = LIST.editors;
    if (!r && want) { await ensure("editors"); r = root(); }
    else if (r === own && !lib && want && !Packs.installed(own, want)) await ensure("editors").catch(() => {}); // 有新版：更新；連不上就用舊的
    if (!r) throw new Error("完整編輯器的程式裝不起來。");
    if (!lib || lib.root !== r) { const at = path.join(r, DESK); lib = { root: r, server: require(path.join(at, "server.js")), formats: require(path.join(at, "formats.js")) }; }
    return lib;
  }

  const ai = {
    state: () => ({ online: !!(main() || deps.ask), extra: false, model: "Floating AI Assistant", fresh: true }),
    settings: () => ({ model: null, models: [], external: "Floating AI Assistant 目前設定的模型" }),
    chat: async (d) => { const r = await ask({ messages: d.messages, tools: d.tools, max_tokens: d.max_tokens, temperature: d.temperature }); return { model: r.model, choices: r.choices, usage: r.usage }; },
    choose: async (messages, letters) => { const r = await ask({ messages, temperature: 0, max_tokens: 400 }), t = String((r.choices[0].message || {}).content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim(); return letters.indexOf(t.charAt(0)); },
    stop: () => { for (const [id, a] of asks) { asks.delete(id); a.no(new Error("已停止")); } }, close: () => {}
  };
  function ask(body) {
    if (deps.ask) return deps.ask(body); const w = main(); if (!w) return Promise.reject(new Error("Floating AI Assistant 的主視窗沒有開"));
    return new Promise((ok, no) => { const id = next++, t = setTimeout(() => { asks.delete(id); no(new Error("模型 5 分鐘沒有回應")); }, 300000); const end = (f) => (v) => { clearTimeout(t); f(v); }; asks.set(id, { ok: end(ok), no: end(no) }); w.webContents.send("fa:docsEditors:event", { type: "ai", id, body }); });
  }
  function answer(id, r) { const a = asks.get(id); if (!a) return; asks.delete(id); if (r && r.error) a.no(new Error(String(r.error))); else if (!r || !Array.isArray(r.choices) || !r.choices[0]) a.no(new Error("模型沒有回答")); else a.ok(r); }

  async function serve(folder) {
    const at = fs.realpathSync(folder), had = open.get(at); if (had) return had; const L = await program();
    const s = { folder: at, windows: new Set(), app: null, url: "" };
    s.app = L.server.create({ folder: at, ai, key, redmine: path.join(deps.userDataDir, "docs-editors", "redmine.json"),
      confirm: async (title, lines) => !!(E && (await E.dialog.showMessageBox(main(), { type: "question", title, message: title, detail: lines.join("\n").slice(0, 2000), buttons: ["取消", "確定"], defaultId: 0, cancelId: 0, noLink: true })).response) });
    // 還沒下載的執行器：先裝好再回答這個請求；Java、.NET 下載到 own，原始碼資料夾不寫
    const handle = s.app.server.listeners("request")[0]; s.app.server.removeAllListeners("request");
    s.app.server.on("request", async (req, res) => {
      const p = packOf(String(req.url || ""));
      if (p && (req.headers.cookie || "").includes("spe_key=" + key) && !(L.root === own ? LIST[p.name] && Packs.installed(own, LIST[p.name]) : fs.existsSync(path.join(L.root, p.dir)))) {
        try { if (L.root === own) await ensure(p.name); } catch (e) { res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" }); res.end("執行器下載失敗：" + e.message); return; }
      }
      handle(req, res);
    });
    s.url = await s.app.listen(0); open.set(at, s); return s;
  }
  // target: 檔案或資料夾的絕對路徑；mode: "project"（整個資料夾：檔案樹、終端機、編譯執行）、"list"（文件清單）、省略＝檔案開編輯器、資料夾開專案
  async function address(target, mode) {
    const st = fs.statSync(target), dir = st.isDirectory() ? target : path.dirname(target), L = await program();
    if (!st.isDirectory() && !L.formats.formatOf(path.basename(target))) throw new Error("完整編輯器不支援這種檔案：" + path.basename(target));
    const s = await serve(dir), B = L.server.B; let to = B;
    if (mode === "project" || (!mode && st.isDirectory())) { to = B + "/workspace?folder=" + s.app.rootId(); const id = st.isDirectory() ? null : s.app.idOfFile(target); if (id) to += "&open=" + id; }
    else if (!st.isDirectory()) { const id = s.app.idOfFile(target); if (!id) throw new Error("打不開：" + target); to = B + "/" + id + "?edit=1"; }
    return { s, url: s.url + "/enter?key=" + key + "&to=" + encodeURIComponent(to) };
  }
  // 打的字先進檔案，視窗才關
  const flush = (win) => Promise.race([win.webContents.executeJavaScript(FLUSH).catch(() => null), new Promise((ok) => setTimeout(ok, 8000))]);
  async function show(target, mode, back) {
    const a = await address(target, mode), sess = E.session.fromPartition("persist:fa-docs-editors");
    sess.setPermissionRequestHandler((w, p, ok) => ok(["clipboard-read", "clipboard-sanitized-write", "fullscreen"].includes(p)));
    const win = new E.BrowserWindow({ width: 1280, height: 860, title: path.basename(target), autoHideMenuBar: true, show: deps.show !== false, webPreferences: { session: sess, contextIsolation: true, sandbox: true, nodeIntegration: false, plugins: true } });
    const away = (u) => { if (/^https?:|^mailto:/.test(u)) E.shell.openExternal(u); };
    win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith(a.s.url + "/")) return { action: "allow", overrideBrowserWindowOptions: { webPreferences: { session: sess, contextIsolation: true, sandbox: true, nodeIntegration: false } } }; away(url); return { action: "deny" }; });
    win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(a.s.url + "/")) { e.preventDefault(); away(url); } });
    win.webContents.on("will-prevent-unload", (e) => e.preventDefault());
    a.s.windows.add(win); let leaving = false;
    win.on("close", (e) => { if (leaving) return; e.preventDefault(); leaving = true; flush(win).then(() => { if (!win.isDestroyed()) win.destroy(); }); });
    win.on("closed", () => { a.s.windows.delete(win); if (back) back(); if (!a.s.windows.size) { open.delete(a.s.folder); a.s.app.server.close(); a.s.app.server.closeAllConnections(); } });
    await win.loadURL(a.url); return { ok: true, folder: a.s.folder, window: win.id };
  }
  // 對話裡的檔案（沒有路徑）：放進自己的資料夾開，關窗時內容有變就交回對話
  async function showBytes(name, bytes, token) {
    const safe = path.basename(String(name || "document")).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 150) || "document", b = Buffer.from(bytes); if (b.length > MAX_BYTES) throw new Error("檔案超過 100 MB");
    const before = Packs.sha(b), dir = path.join(deps.userDataDir, "docs-editors", "documents", before.slice(0, 16)), file = path.join(dir, safe);
    fs.mkdirSync(dir, { recursive: true }); if (!fs.existsSync(file)) fs.writeFileSync(file, b); let was = Packs.sha(fs.readFileSync(file));
    return show(file, undefined, () => { try { const now = fs.readFileSync(file), h = Packs.sha(now); if (h !== was) { was = h; tell({ type: "saved", name: safe, token: token || null, bytes: new Uint8Array(now) }); } } catch (_) { /* 檔案在編輯器裡被刪掉 */ } });
  }
  async function status() { const r = root(), can = !!r || !!LIST.editors; return { ok: true, ready: can, installedProgram: !!r, from: !r ? null : r === own ? "pack" : "source", formats: r ? Object.keys((await program()).formats.data.formats) : (LIST.editors || { formats: [] }).formats, packs: Object.values(LIST).map((p) => ({ name: p.name, label: p.label, size: p.size, installed: Packs.installed(own, p) })) }; }
  // 還沒下載編輯器時看清單裡的副檔名
  async function supports(name) { const r = root(); if (!r) { const x = /\.([a-z0-9]+)$/i.exec(String(name || "")); return x && LIST.editors && LIST.editors.formats.includes(x[1].toLowerCase()) ? x[1].toLowerCase() : null; } const f = (await program()).formats.formatOf(String(name || "")); return f && f !== "bin" ? f : null; }
  function close() { for (const s of open.values()) { s.app.server.close(); s.app.server.closeAllConnections(); } open.clear(); }
  return { address, show, showBytes, status, supports, ensure, answer, close, own };
}
const FLUSH = '(async () => { const s = window.speShell && window.speShell.session; if (s && s.doc && s.mayEdit() && (s.doc.pending() || s.doc.rev > s.head.rev)) { await s.save("", "auto"); } })()';

function register(ipcMain, deps) {
  const h = host(deps), on = (n, f) => ipcMain.handle("fa:docsEditors:" + n, async (_e, a) => { try { return await f(a || {}); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } });
  on("status", () => h.status()); on("supports", async (a) => ({ ok: true, format: await h.supports(a.name) }));
  on("open", (a) => { const p = String(a.path || ""); if (!path.isAbsolute(p) || !fs.existsSync(p)) throw new Error("找不到：" + p); return h.show(p, ["project", "list"].includes(a.mode) ? a.mode : undefined); });
  on("openBytes", (a) => h.showBytes(a.name, a.bytes, a.token)); on("aiReply", (a) => { h.answer(a.id, a.result); return { ok: true }; });
  if (deps.electron && deps.electron.app) deps.electron.app.on("will-quit", () => h.close());
  return h;
}
module.exports = { register, host, packOf };
