// 修改提案的試編譯（主行程）：在專案的暫存副本裡套上還沒寫入的修改、跑編譯與驗證指令。使用者的資料夾只讀不寫；只有 apply 會寫，而且先備份。
//   tree    列出專案的文字檔與內容     trial   套上 stage 跑 steps（同一個 session 重用副本，才能增量編譯）     apply   寫一個檔（內容跟提案時不同就拒絕）     end   刪掉副本
"use strict";
const fs = require("fs/promises");
const path = require("path");
const os = require("os");
const { spawn, spawnSync } = require("child_process");

const SKIP = new Set([".git", "node_modules", ".floating-assistant", "__pycache__", ".venv", "venv", "dist", "build", "target", ".next", ".cache", "coverage", "bin", "obj"]);
const LINK = ["node_modules", ".venv", "venv"]; // 相依套件：連結過去，不複製
const MAX_TEXT = 2 * 1024 * 1024, MAX_FILES = 20000, MAX_TOTAL = 400 * 1024 * 1024, MAX_OUT = 400 * 1024;
const sessions = new Map(); // key → { dir, src, seen: Map 路徑→"mtime:size", over: Set, ok: Set 已同意的指令, busy }

const safe = (p) => typeof p === "string" && !!p && !/^[/\\]|^[A-Za-z]:|[\0\n\r]/.test(p) && !p.split(/[/\\]/).some((x) => x === ".." || x === ".git");
async function root(cwdAbs) { const d = await fs.realpath(path.resolve(String(cwdAbs || ""))).catch(() => null); const st = d && (await fs.stat(d).catch(() => null)); if (!st || !st.isDirectory()) throw new Error("不是資料夾：" + cwdAbs); if (d === path.parse(d).root || d === (await fs.realpath(os.homedir()).catch(() => ""))) throw new Error("請指定專案的資料夾，不可以是整個磁碟或家目錄：" + d); return d; }
// 路徑裡若有連結指到專案外面，不讀也不寫
async function inside(top, rel) { let p = path.join(top, rel); for (;;) { const r = await fs.realpath(p).catch(() => null); if (r) { if (r !== top && !r.startsWith(top + path.sep)) throw new Error("這個路徑連到專案外面：" + rel); return path.join(top, rel); } p = path.dirname(p); } }
async function walk(top) {
  const out = []; let total = 0;
  async function rec(rel, depth) {
    const list = await fs.readdir(path.join(top, rel), { withFileTypes: true }).catch(() => []);
    for (const e of list) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name) && depth < 30) await rec(r, depth + 1); continue; } if (!e.isFile()) continue;
      const st = await fs.stat(path.join(top, r)).catch(() => null); if (!st) continue; total += st.size; if (out.length >= MAX_FILES || total > MAX_TOTAL) throw new Error("專案太大（超過 " + MAX_FILES + " 個檔或 " + MAX_TOTAL / 1048576 + " MB），請指定比較小的子資料夾"); out.push({ path: r, size: st.size, key: st.mtimeMs + ":" + st.size, mode: st.mode });
    }
  }
  await rec("", 0); return out;
}
async function text(abs) { const st = await fs.stat(abs).catch(() => null); if (!st || !st.isFile() || st.size > MAX_TEXT) return null; const b = await fs.readFile(abs); if (b.includes(0)) return null; const s = b.toString("utf8"); return Buffer.from(s, "utf8").equals(b) ? s : null; } // 不是 UTF-8 的檔寫回去會壞，當成不能改
async function tree(a) { const top = await root(a.cwdAbs), l = await walk(top); return { ok: true, root: top, files: l.map((f) => f.path) }; }
async function read(a) { const top = await root(a.cwdAbs); if (!safe(a.path)) return { ok: false, error: "路徑不合法" }; return { ok: true, text: await text(await inside(top, a.path)) }; }

const which = (c) => { const r = spawnSync(process.platform === "win32" ? "where" : "sh", process.platform === "win32" ? [c] : ["-c", 'command -v "$1"', "sh", c], { encoding: "utf8", windowsHide: true }); return r.status === 0 ? String(r.stdout).split(/\r?\n/)[0].trim() : ""; };
// 專案格式產生的指令用 clang、python：沒裝就轉給同樣用途的工具
async function shims(dir) {
  await fs.mkdir(dir, { recursive: true }); const write = (n, line) => fs.writeFile(path.join(dir, n), "#!/bin/sh\n" + line + "\n", { mode: 0o755 }), same = async (n, subs) => { if (!which(n)) { const s = subs.map(which).find(Boolean); if (s) await write(n, "exec '" + s + "' \"$@\""); } };
  // -fstandalone-debug 只有 clang 認得
  for (const [n, s] of [["clang", ["gcc", "cc"]], ["clang++", ["g++", "c++"]]]) if (!which(n)) { const t = s.map(which).find(Boolean); if (t) await write(n, 'for a; do shift; [ "$a" = -fstandalone-debug ] || set -- "$@" "$a"; done\nexec \'' + t + "' \"$@\""); }
  await same("python", ["python3"]); await same("python3", ["python"]); await same("csc", ["mcs"]);
  if (!which("node")) await write("node", "ELECTRON_RUN_AS_NODE=1 exec '" + process.execPath + "' \"$@\"");
}
function findSh() { if (process.platform !== "win32") return "sh"; const g = which("git"); for (const c of [g && path.join(path.dirname(g), "..", "bin", "sh.exe"), "C:\\Program Files\\Git\\bin\\sh.exe"]) if (c && require("fs").existsSync(c)) return c; return which("sh.exe") || ""; }
function run(shell, cmd, cwd, env, ms) {
  return new Promise((resolve) => {
    const win = process.platform === "win32", p = spawn(shell, ["-c", cmd], { cwd, env, windowsHide: true, detached: !win, stdio: ["ignore", "pipe", "pipe"] }); let out = "", late = false, done = false;
    const add = (b) => { if (out.length < MAX_OUT) out += b.toString("utf8"); }, kill = () => { try { if (win) spawnSync("taskkill", ["/pid", String(p.pid), "/T", "/F"], { windowsHide: true }); else process.kill(-p.pid, "SIGKILL"); } catch (_) { /* 已經結束 */ } };
    const t = setTimeout(() => { late = true; kill(); }, ms), end = (code) => { if (done) return; done = true; clearTimeout(t); kill(); resolve({ code: late ? 124 : code == null ? 1 : code, output: out, timeout: late || undefined }); };
    p.stdout.on("data", add); p.stderr.on("data", add); p.on("error", (e) => { out += String(e.message); end(127); }); p.on("exit", (c) => setTimeout(() => end(c), 30)); p.on("close", end);
  });
}
async function sync(s) {
  const now = await walk(s.src), keep = new Set(now.map((f) => f.path));
  for (const f of now) { if (s.seen.get(f.path) === f.key && !s.over.has(f.path)) continue; const to = path.join(s.dir, "p", f.path); await fs.mkdir(path.dirname(to), { recursive: true }); await fs.rm(to, { force: true }); await fs.copyFile(path.join(s.src, f.path), to); await fs.chmod(to, f.mode | 0o600).catch(() => {}); s.seen.set(f.path, f.key); }
  for (const p of Array.from(s.seen.keys())) if (!keep.has(p)) { await fs.rm(path.join(s.dir, "p", p), { force: true }); s.seen.delete(p); } for (const p of s.over) if (!keep.has(p)) await fs.rm(path.join(s.dir, "p", p), { force: true }); s.over.clear();
}
async function links(s) { async function rec(rel, d) { for (const e of await fs.readdir(path.join(s.src, rel), { withFileTypes: true }).catch(() => [])) { const r = rel ? rel + "/" + e.name : e.name; if (LINK.includes(e.name)) { await fs.mkdir(path.dirname(path.join(s.dir, "p", r)), { recursive: true }); await fs.symlink(path.join(s.src, r), path.join(s.dir, "p", r), "junction").catch(() => {}); } else if (e.isDirectory() && !SKIP.has(e.name) && d < 3) await rec(r, d + 1); } } await rec("", 0); }

async function trial(a, gate) {
  const src = await root(a.cwdAbs), key = String(a.session || "").slice(0, 80); if (!key) return { ok: false, error: "缺少 session" }; const steps = (Array.isArray(a.steps) ? a.steps : []).slice(0, 30), shell = findSh();
  if (!shell) return { ok: false, error: "這台電腦沒有 sh（Windows 要裝 Git for Windows）" };
  let s = sessions.get(key); if (s && s.src !== src) return { ok: false, error: "這個 session 屬於別的專案" }; if (!s) { s = { src, dir: "", seen: new Map(), over: new Set(), ok: new Set(), busy: Promise.resolve() }; sessions.set(key, s); }
  const job = s.busy.then(async () => {
    // 指令會執行專案的程式：跟 run_command 同一個確認。反覆試（規則修 bug）只問一次，問的時候寫明
    const ask = a.repeat ? [String(a.repeat)] : steps.map((x) => String(x.cmd)), fresh = ask.filter((c) => !s.ok.has(c)); if (fresh.length) { await gate("在暫存副本裡試編譯（不會動到你的檔案）" + (a.repeat ? "，接下來會反覆編譯與執行，不再逐次詢問" : "") + "：\n" + fresh.join("\n"), src); fresh.forEach((c) => s.ok.add(c)); }
    if (!s.dir) { s.dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "fa-trial-"))); await shims(path.join(s.dir, "bin")); await fs.mkdir(path.join(s.dir, "p")); await links(s); }
    await sync(s); const top = path.join(s.dir, "p");
    for (const [p, t] of Object.entries(a.stage || {})) { if (!safe(p)) throw new Error("路徑不合法：" + p); const abs = path.join(top, p); await inside(top, p); await fs.mkdir(path.dirname(abs), { recursive: true }); await fs.writeFile(abs, String(t), "utf8"); s.over.add(p); }
    const env = Object.assign({}, process.env, { PATH: path.join(s.dir, "bin") + path.delimiter + (process.env.PATH || ""), PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8", LANGUAGE: "en", LC_ALL: process.platform === "win32" ? undefined : "C.UTF-8", MSYS2_ENV_CONV_EXCL: "*" }); delete env.ELECTRON_RUN_AS_NODE; if (env.LC_ALL === undefined) delete env.LC_ALL;
    const ms = Math.max(2, Math.min(600, Number(a.timeoutSec) || 180)) * 1000, results = [];
    for (const x of steps) { const r = await run(shell, String(x.cmd), top, env, ms); const miss = r.code === 127 && /(?:^|[\s:])([\w.+-]+): (?:command )?not found/m.exec(r.output); results.push({ id: x.id, code: r.code, output: r.output, timeout: r.timeout, missing: miss ? miss[1] : undefined }); }
    return { ok: true, root: top, results };
  });
  s.busy = job.catch(() => {}); return job;
}
async function end(a) { const s = sessions.get(String(a.session || "")); if (!s) return { ok: true }; sessions.delete(String(a.session)); await s.busy; if (s.dir) await fs.rm(s.dir, { recursive: true, force: true }); return { ok: true }; }
process.on("exit", () => { for (const s of sessions.values()) if (s.dir) { try { require("fs").rmSync(s.dir, { recursive: true, force: true }); } catch (_) { /* 系統會清暫存區 */ } } });
async function endAll() { for (const k of Array.from(sessions.keys())) await end({ session: k }); }

// 寫一個檔：現在的內容要跟呼叫端以為的一樣；原檔先備份；寫完讀回來比
async function apply(a) {
  const top = await root(a.cwdAbs); if (!safe(a.path)) return { ok: false, error: "路徑不合法：" + a.path }; const abs = await inside(top, a.path), exists = !!(await fs.lstat(abs).catch(() => null)), was = await text(abs), before = a.before == null ? null : String(a.before);
  if (exists !== (before !== null) || was !== before) return { ok: false, error: a.path + " 跟提案時的內容不同，沒有寫入" };
  let backup; if (exists) { backup = ".floating-assistant/backups/" + String(a.stamp || Date.now()).replace(/[^\w-]/g, "") + "/" + a.path; const b = await inside(top, backup); await fs.mkdir(path.dirname(b), { recursive: true }); if (!(await fs.stat(b).catch(() => null))) await fs.copyFile(abs, b); }
  if (a.text == null) { await fs.rm(abs, { force: true }); return { ok: true, backup }; }
  await fs.mkdir(path.dirname(abs), { recursive: true }); await fs.writeFile(abs, String(a.text), "utf8"); if ((await text(abs)) !== String(a.text)) return { ok: false, error: a.path + " 寫入後讀回來內容不同", backup }; return { ok: true, backup };
}

function register(ipcMain, deps) {
  const wrap = (fn) => async (e, a) => { try { return await fn(a || {}, e); } catch (x) { return { ok: false, error: String((x && x.message) || x) }; } };
  ipcMain.handle("fa:codingtools:tree", wrap(tree)); ipcMain.handle("fa:codingtools:read", wrap(read)); ipcMain.handle("fa:codingtools:apply", wrap(apply)); ipcMain.handle("fa:codingtools:trialEnd", wrap(end));
  ipcMain.handle("fa:codingtools:trial", wrap((a, e) => (deps && deps.execConfirmGate ? trial(a, (cmd, cwd) => deps.execConfirmGate(cmd, cwd, e.sender.id)) : { ok: false, error: "這個動作需要新版主程式" })));
}
module.exports = { register, tree, read, trial, apply, end, endAll };
