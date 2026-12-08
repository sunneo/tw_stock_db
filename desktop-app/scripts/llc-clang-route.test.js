#!/usr/bin/env node
// 測試：lli 的 clang 路線（floating-assistant.js 的 _llcClangRoute／_llcAssetsInstall／_terminalTryLliClang）與小編譯器路線的回歸。
// 方法從 floating-assistant.js 抽出來執行（先把 CRLF 換成 LF）；終端機、快取、網路都用假的，clang 用套件內的 wasm（需要 FA_CLANG_BUNDLE）。
//
// 用法：
//   node scripts/llc-clang-route.test.js                     # 只跑不需要網路與 clang 的部分（路由與回歸）
//   FA_CLANG_BUNDLE=<bundle.js 路徑> FA_DOOM_UPLOAD=<doom 資產資料夾> node scripts/llc-clang-route.test.js
//     → 另外跑完整流程：本機資產（假網路）→ 切片驗證 → clang 連結 .ll → runHost 執行 → 畫面 PNG（標題畫面）。
//   FA_DOOM_PNG_DIR=<輸出資料夾>（預設在系統暫存資料夾）
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const FA = path.join(ROOT, 'renderer', 'src', 'floating-assistant.js');
const LLVM_CORE = path.join(ROOT, 'renderer', 'src', 'uml', 'llvm_core.js');
const LLVM_HOST = path.join(ROOT, 'renderer', 'src', 'uml', 'llvm_host.js');
const EXAMPLES = path.join(ROOT, 'renderer', 'src', 'examples', 'llc');
const STUB = path.join(EXAMPLES, 'doom', 'doom.ll');

let pass = 0, fail = 0, skip = 0;
const check = (name, cond, extra) => { if (cond) { pass++; console.log('ok   ' + name); } else { fail++; console.log('FAIL ' + name + (extra ? '：' + extra : '')); } };
const note = (msg) => { skip++; console.log('skip ' + msg); };

function extractMethods(names) {
    const src = fs.readFileSync(FA, 'utf8').split('\r\n').join('\n');
    return names.map((name) => {
        const m = new RegExp('\\n    (async )?' + name + '\\(').exec(src);
        if (!m) throw new Error('找不到方法 ' + name);
        const start = m.index + 1, lineEnd = src.indexOf('\n', start), line = src.slice(start, lineEnd);
        if (/\{ return .*\}$/.test(line)) return line;
        const end = src.indexOf('\n    }\n', start);
        if (end < 0) throw new Error('方法 ' + name + ' 結尾找不到');
        return src.slice(start, end + '\n    }'.length);
    });
}
const METHODS = ['_clangBase', '_clangFallbackBase', '_clangCacheName', '_clangFiles', '_clangSha256Hex', '_clangGunzip', '_clangGet', '_clangMergeItem', '_clangFetchSlices', '_clangInstallFetchShim', '_clangEnsure',
    '_llcClangRoute', '_llcAssetsInstall', '_terminalTryLliClang'];
const Klass = new Function('"use strict"; return class T {\n' + extractMethods(METHODS).join('\n') + '\n};')();

// ---------- 1. 路由與回歸（不需要網路、不需要 clang）----------
const T = new Klass();
const stubText = fs.existsSync(STUB) ? fs.readFileSync(STUB, 'utf8') : null;
check('1a 啟動檔 examples/llc/doom/doom.ll 存在', stubText !== null, STUB);
if (stubText) {
    const r = T._llcClangRoute(stubText);
    check('1b 標記：fa-llc: clang → 路由', !!r);
    check('1c 資產網址以 / 結尾、是 https', r && /^https:\/\/.+\/$/.test(r.base || ''), r && r.base);
    check('1d 參數與輸出名稱', r && r.args.join(' ') === '-iwad game/freedoom1.wad' && r.out === 'doom.wasm', JSON.stringify(r));
}
// 回歸：手寫的 .ll（沒有標記）一律不走 clang 路線，行為不變
const hand = fs.readdirSync(path.join(EXAMPLES, 'game')).filter((f) => f.endsWith('.ll')).map((f) => path.join(EXAMPLES, 'game', f))
    .concat(fs.readdirSync(path.join(EXAMPLES, 'gui')).filter((f) => f.endsWith('.ll')).map((f) => path.join(EXAMPLES, 'gui', f)))
    .concat(fs.readdirSync(path.join(EXAMPLES, 'gpgpu')).filter((f) => f.endsWith('.ll')).map((f) => path.join(EXAMPLES, 'gpgpu', f)));
let handOk = hand.length > 0;
for (const f of hand) { const t = fs.readFileSync(f, 'utf8'); if (T._llcClangRoute(t) !== null) { handOk = false; console.log('     誤判為 clang 路線：' + f); } }
check('1e 手寫的範例 .ll（' + hand.length + ' 個）都不走 clang 路線', handOk);
check('1f 標記在檔案中間（超過前 800 字元）不算', T._llcClangRoute('x'.repeat(900) + '\n; fa-llc: clang\n') === null);
check('1g 標記是註解行（非註解的 fa-llc 字樣不算）', T._llcClangRoute('  fa-llc: clang\n') === null && T._llcClangRoute('@x = global i32 0 ; fa-llc: clang\n') === null);

// ---------- 2. 完整流程（需要 FA_CLANG_BUNDLE 與 FA_DOOM_UPLOAD）----------
const BUNDLE = process.env.FA_CLANG_BUNDLE, UPLOAD = process.env.FA_DOOM_UPLOAD;
// FA_DOOM_REMOTE=1：資產走真的網路（route 裡的 fa-llc-assets 網址），clang 套件也走真的網路（_clangEnsure 不替換）；不需要 FA_DOOM_UPLOAD
const REMOTE = process.env.FA_DOOM_REMOTE === '1', OPL = process.env.FA_DOOM_OPL === '1';
if ((!REMOTE && (!BUNDLE || !UPLOAD)) || !stubText) {
    note('完整流程（需要 FA_CLANG_BUNDLE、FA_DOOM_UPLOAD；或 FA_DOOM_REMOTE=1）：未執行');
} else {
    main().catch((e) => { console.error('測試程式錯誤：', e); process.exitCode = 2; }).then(() => {
        console.log('\n通過 ' + pass + '、失敗 ' + fail + '、略過 ' + skip);
        process.exitCode = fail ? 1 : 0;
    });
    return;
}
console.log('\n通過 ' + pass + '、失敗 ' + fail + '、略過 ' + skip);
process.exitCode = fail ? 1 : 0;

async function main() {
    const route = T._llcClangRoute(stubText);
    const REAL = route.base;
    const realFetch0 = global.fetch;
    // 假網路：REAL 底下的檔案＝UPLOAD 資料夾（REMOTE 模式不替換，走真的網路）
    if (!REMOTE) global.fetch = async (url) => {
        const u = String(url);
        if (u.startsWith(REAL)) { const f = path.join(UPLOAD, u.slice(REAL.length)); if (fs.existsSync(f) && fs.statSync(f).isFile()) return new Response(fs.readFileSync(f), { status: 200 }); }
        return new Response('not found', { status: 404 });
    };
    // 假的 Cache Storage
    class FakeCache {
        constructor() { this.m = new Map(); }
        async match(u) { const v = this.m.get(u); if (!v) return undefined; const ct = /\.wasm(\?|$)/.test(u) ? 'application/wasm' : /\.js(\?|$)/.test(u) ? 'text/javascript' : 'application/octet-stream'; return new Response(v.slice(0), { status: 200, headers: { 'content-type': ct } }); }
        async put(u, resp) { this.m.set(u, new Uint8Array(await resp.arrayBuffer())); }
        async delete(u) { return this.m.delete(u); }
    }
    const cacheMap = new Map();
    global.caches = { open: async (name) => { if (!cacheMap.has(name)) cacheMap.set(name, new FakeCache()); return cacheMap.get(name); } };
    // 假的終端機沙盒（路徑＝絕對路徑）
    const store = { files: new Map() };
    const norm = (p) => path.posix.normalize(p);
    const session = { cwd: '/', term: { write: (s) => process.stdout.write(String(s).replace(/\r?\n/g, '\n').replace(/\x1b\[[0-9;]*m/g, '')) }, lastExitCode: null };
    T._ensureTerminalFsStore = async () => store;
    T._terminalLoadRuntime = async () => null;
    T._ensureBashWasmLoaded = async () => null;
    T._terminalResolvePath = (cwd, p) => (p.startsWith('/') ? norm(p) : norm(cwd.replace(/\/+$/, '') + '/' + p));
    T._terminalSandboxFileBytes = (st, abs) => { const b = st.files.get(abs); if (!b) throw new Error('沒有檔案：' + abs); return b; };
    T._writeBytesToTerminalFs = (st, abs, bytes) => { st.files.set(abs, new Uint8Array(bytes)); };
    T._terminalRegisterAbort = () => () => {};
    T._terminalGuiScope = (s, fn) => fn();
    T._terminalGuiHost = () => ({ closeAll() {} });
    T._terminalFlushLive = () => {};
    if (REMOTE) {
        // Node 沒有 window，也不能 import blob: 網址；瀏覽器才有的這兩樣在這裡用等價的假物件補上：
        // Blob 記下文字，createObjectURL 把文字寫成暫存 .mjs 檔，回傳 file: 網址給 import()。
        if (typeof global.window === 'undefined') global.window = global;
        const RealBlob = global.Blob;
        global.Blob = class extends RealBlob { constructor(parts, opts) { super(parts, opts); this._text = (parts || []).map((x) => String(x)).join(''); } };
        const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fa-clang-blob-'));
        let n = 0;
        URL.createObjectURL = (blob) => { const f = path.join(tmpDir, 'bundle-' + (n++) + '.mjs'); fs.writeFileSync(f, blob._text || ''); return pathToFileURL(f).href; };
        URL.revokeObjectURL = () => {};
    }
    if (!REMOTE) {
        const bundleUrl = pathToFileURL(path.resolve(BUNDLE)).href;
        const bundle = await import(bundleUrl);
        T._clangEnsure = async () => ({ runClang: bundle.runClang });
    }
    // 寫進沙盒：啟動檔（路徑 examples/llc/doom/doom.ll，以 / 為根）
    store.files.set('/examples/llc/doom/doom.ll', new Uint8Array(Buffer.from(stubText, 'utf8')));

    // 2a. 資產安裝（切片驗證、合併、寫進沙盒）
    const t0 = Date.now();
    const writes = [];
    const m = await T._llcAssetsInstall(store, '/examples/llc/doom', REAL, (s) => writes.push(s));
    if (REMOTE) check('2a 遠端資產清單：項目數 > 0（' + REAL + '）', !!m && m.items.length > 0, m && m.items.length);
    else check('2a 資產清單：項目數 = UPLOAD 清單', m && m.items.length === JSON.parse(fs.readFileSync(path.join(UPLOAD, 'manifest.json'), 'utf8')).items.length, m && m.items.length);
    const wadSrc = path.join(ROOT, '..', 'ai-temp', 'doom-work', 'game', 'freedoom-0.13.0', 'freedoom1.wad');
    const wadOk = fs.existsSync(wadSrc) && Buffer.from(store.files.get('/examples/llc/doom/game/freedoom1.wad') || []).equals(fs.readFileSync(wadSrc));
    check('2b WAD 解壓後位元相同（切片→合併→沙盒）', wadOk);
    const llOk = m.items.filter((i) => i.path.endsWith('.ll')).every((i) => store.files.has('/examples/llc/doom/' + i.path));
    check('2c 每個 .ll 都寫進沙盒（src/）', llOk);
    // 2d. 破壞一片（假網路回壞的內容）→ 安裝失敗、不寫成品
    if (REMOTE) note('2d 壞片測試：遠端模式略過（需要本機資產來竄改）');
    else {
        const badStore = { files: new Map() }; const realFetch = global.fetch; const badCaches = new Map(); const savedCaches = global.caches;
        global.caches = { open: async (n) => { if (!badCaches.has(n)) badCaches.set(n, new FakeCache()); return badCaches.get(n); } };
        const wadPart = 'game__freedoom1.wad.gz.000';
        global.fetch = async (url) => { const u = String(url); if (u.endsWith(wadPart)) { const b = Buffer.from(fs.readFileSync(path.join(UPLOAD, wadPart))); b[100] ^= 0xff; return new Response(b, { status: 200 }); } return realFetch(url); };
        let err = null; try { await T._llcAssetsInstall(badStore, '/x', REAL, () => {}); } catch (e) { err = e; }
        check('2d 壞片被擋（丟錯，訊息含片名）', !!err && err.message.includes(wadPart), err && err.message);
        check('2e 壞片不寫進沙盒', !badStore.files.has('/x/game/freedoom1.wad'));
        global.fetch = realFetch; global.caches = savedCaches;
    }
    // 2f. 整條 lli 路線：clang 連結 .ll → runHost 執行 → 畫面
    const { createRequire } = require('module');
    const req = createRequire(__filename);
    global.FaLlvm = req(LLVM_CORE);
    const FaLlvmHost = req(LLVM_HOST);
    const FaMidiOpl = req(path.join(ROOT, 'renderer', 'src', 'music', 'midi_opl2.js'));   // 與 app 的 renderOpl 相同的渲染
    const pngDir = process.env.FA_DOOM_PNG_DIR || path.join(os.tmpdir(), 'fa-doom-png');
    fs.mkdirSync(pngDir, { recursive: true });
    const images = new Map(); const pending = new Map();
    let musicBytes = 0;
    const audio = { open: 0, queue: 0, bytes: 0 };
    let frames = 0; const saved = []; const MAX_FRAMES = Number(process.env.FA_DOOM_FRAMES || 120);
    const gui = async (op, a) => {
        if (op === 'wait') return null;
        if (op === 'audio') { if (a.cmd === 'stream_open') audio.open++; if (a.cmd === 'stream_queue') { audio.queue++; audio.bytes += a.data.length; if (a.id === 'doom-music') musicBytes += a.data.length; } return; }
        if (op === 'image') {
            if (a.data !== undefined) { images.set(a.name, a.data); return; }
            const list = pending.get(a.name) || []; list[a.part] = a.chunk; pending.set(a.name, list);
            if (list.filter((x) => x !== undefined).length === a.parts) { images.set(a.name, 'data:image/png;base64,' + list.join('')); pending.delete(a.name); }
            return;
        }
        if (op === 'draw') {
            frames++;
            if (frames % 20 === 0 || frames === 1) {
                const url = images.get('frame'); const f = path.join(pngDir, 'doom-frame-' + String(frames).padStart(4, '0') + '.png');
                fs.writeFileSync(f, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')); saved.push(f);
            }
            if (frames >= MAX_FRAMES) throw new Error('測試停止於第 ' + frames + ' 幀');
        }
    };
    const H = FaLlvmHost.create({
        gui, warn: (t) => process.stdout.write(String(t)), now: () => Date.now(),
        renderOpl: (b, g) => FaMidiOpl.renderSmf(b, g, { rate: 22050, tail: 1 }),
        fs: { read: (p) => store.files.get(T._terminalResolvePath('/', p)) || null, write: (p, b) => store.files.set(T._terminalResolvePath('/', p), b), exists: (p) => store.files.has(T._terminalResolvePath('/', p)), remove: () => false },
    });
    const t1 = Date.now();
    const ok = await T._terminalTryLliClang(session, 'examples/llc/doom/doom.ll', route, OPL ? ['-fa-opl'] : [], 0, H);
    const t2 = Date.now();
    check('2f 整條路線回傳 true（已處理）', ok === true);
    check('2i 音效串流已開且有資料送出（DG_sound_module）', audio.open > 0 && audio.queue > 0, 'open=' + audio.open + ' queue=' + audio.queue + ' base64 bytes=' + audio.bytes);
    check('2g 有畫面（PNG 已寫出）', frames > 0 && saved.length > 0, 'frames=' + frames);
    console.log('     資產安裝 ' + (t1 - t0) + ' ms；編譯＋執行 ' + (t2 - t1) + ' ms；畫面 ' + frames + ' 幀；PNG：' + saved.length + ' 張 → ' + pngDir);
    console.log('     結束碼 ' + session.lastExitCode);
    // 2h. 第二次執行：用快取的 wasm（不再用 clang）
    const framesBefore = frames; const t3 = Date.now();
    await T._terminalTryLliClang(session, 'examples/llc/doom/doom.ll', route, OPL ? ['-fa-opl'] : [], 0, H);
    console.log('     第二次執行（快取 wasm）' + (Date.now() - t3) + ' ms，畫面 +' + (frames - framesBefore));
    check('2h 第二次執行仍有畫面', frames > framesBefore);
    if (OPL) check('2j 音樂（OPL2，-fa-opl）：doom-music 串流送出 PCM', musicBytes > 0, 'bytes=' + musicBytes);
}
