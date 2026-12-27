// node renderer/src/terminal/terminal_progress.test.js
// bash 執行環境：位元組級下載進度、主要→備份切換、Cache API 快取（含開啟失敗）、背景預載、
// ls／cat／cd 快路徑（不等 busybox.wasm）、diag 的階段耗時。方法本體從 floating-assistant.js 抽出，
// 用假的 fetch／caches／模組匯入／檔案系統執行，不碰網路。
const fs = require('fs'); const path = require('path'); const vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8');
let ok = 0, bad = 0; const check = (n, c, x) => { if (c) ok++; else { bad++; console.log('FAIL ' + n + (x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 300))); } };
// 從方法本體的 { 開始做括號配對取出整個方法（不能用 lastIndexOf，方法間的註解裡也可能有成對的大括號）
function methodSource(name) {
    const re = new RegExp('\\n    (async )?' + name + '\\(');
    const m = re.exec(SRC); if (!m) throw new Error('找不到方法 ' + name);
    let i = SRC.indexOf('{', m.index + m[0].length); let depth = 0;
    for (; i < SRC.length; i++) { if (SRC[i] === '{') depth++; else if (SRC[i] === '}') { depth--; if (depth === 0) break; } }
    return SRC.slice(m.index + 1, i + 1);
}
const METHODS = ['_fetchAssetBytesWithBackup', '_bashReadBody', '_bashWasmEmit', '_bashFileLabel', '_bashProgressText',
    '_terminalBashProgressWriter', '_bashCacheOpen', '_bashCacheKey', '_bashCacheGet', '_bashCachePut', '_bashLoadJsModules',
    '_ensureBashWasmLoaded', '_fetchAssetBackupFile', '_fetchViaProxyThenDirect', '_scheduleBashWasmPreload', '_terminalDiagText',
    '_terminalFsFastPath', '_terminalCdTarget', '_terminalCd', '_termTimed', '_runTerminalCommand', '_bashDownloading', '_bashCancelLoads', '_bashRetryWait', '_terminalRecordInput', '_terminalBuildTag', '_terminalPrintDiag',
    '_terminalAndOrNeedsJs', '_terminalHasSubstitution', '_terminalVirtualFs', '_terminalFsView', '_terminalWithBashProgress', '_terminalLoadRuntime', '_pyodidePrefetch', '_termBeginLoad', '_terminalTryLliHost', '_bashBundleSource', '_ensureTerminalFsStore', '_fapWarm', '_terminalKnownCommand', '_terminalNotFoundBasis', '_terminalSelfTest', '_bashSettings', '_bashStallMs', '_bashJoin', '_bashFetchBytes', '_bashWithStall', '_bashJsSourceList', '_bashLoadOneJsSource', '_normalizeTerminalSettings', '_terminalResolvePath', '_terminalIsDir', '_terminalSandboxFileBytes'];
const CLASS_SRC = '({' + METHODS.map(methodSource).join(',\n') + '})';

const PRIMARY = 'https://cdn.example/wasi/dist/busybox.wasm';
const BACKUP = 'https://backup.example/bash/';
const REL = 'dist/busybox.wasm';
const MB12 = 1200000;
const PRIMARY_PY = 'https://cdn.example/pyodide/v1/';

class FakeResponse { constructor(buf) { this._b = buf; } arrayBuffer() { return Promise.resolve(this._b); } }
class FakeBlob { constructor(parts) { this.parts = parts; } }
function fakeRes(status, chunks, len) {
    const hdr = { get: (k) => (k.toLowerCase() === 'content-length' && len != null ? String(len) : null) };
    return {
        ok: status >= 200 && status < 300, status, headers: hdr,
        body: { getReader() { let i = 0; return { read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined }) }; } },
        arrayBuffer: async () => { const n = chunks.reduce((s, c) => s + c.byteLength, 0); const o = new Uint8Array(n); let f = 0; for (const c of chunks) { o.set(c, f); f += c.byteLength; } return o.buffer; },
    };
}
function fakeNet(routes) {
    const calls = [];
    const fetchFn = async (url) => {
        calls.push(url);
        const r = routes[url];
        if (!r) return fakeRes(404, [], null);
        return fakeRes(r.status || 200, r.chunks || [], r.len === undefined ? null : r.len);
    };
    return { fetch: fetchFn, calls };
}
function fakeCaches() {
    const store = new Map();
    return { store, open: async () => ({ match: async (k) => store.get(k), put: async (k, res) => { store.set(k, res); } }) };
}
function fakeFs(entries) {
    const files = new Map(); const dirs = new Set(['/']);
    for (const [p, v] of Object.entries(entries)) {
        if (v === null) dirs.add(p.replace(/\/$/, ''));
        else files.set(p, new TextEncoder().encode(v));
    }
    return {
        statSync(p) { if (dirs.has(p)) return { mode: 0o40755, size: 0 }; if (files.has(p)) return { mode: 0o100644, size: files.get(p).length }; throw new Error('ENOENT ' + p); },
        readSync(p, buf, off, len) { buf.set(files.get(p).subarray(0, len), off); return len; },
        readdirSync(p) {
            const pre = p === '/' ? '/' : p + '/'; const names = new Set();
            for (const x of [...dirs, ...files.keys()]) { if (x !== p && x.startsWith(pre)) { const rest = x.slice(pre.length); if (rest && !rest.includes('/')) names.add(rest); } }
            return [...names];
        },
    };
}
function makeCtx(extra) {
    const ctx = Object.assign({
        console, Promise, JSON, Math, Number, Array, Object, String, Error, Set, Map, Uint8Array, TextDecoder, TextEncoder,
        Response: FakeResponse, Blob: FakeBlob, URL: { createObjectURL: () => 'blob:fake', revokeObjectURL() {} },
        FA_PATCH_VERSION: 860, FA_ASSET_URLS: { bashWasmJsBase: 'https://cdn.example/wasi/', bashWasmBackupBase: BACKUP },
        setTimeout: (fn) => { ctx.timers.push(fn); return ctx.timers.length; }, clearTimeout() {},
        timers: [], intervals: [], setInterval: (fn) => { ctx.intervals.push(fn); return ctx.intervals.length; }, clearInterval() {},
        caches: undefined, navigator: undefined, requestIdleCallback: undefined, fetch: undefined,
        Date: { now: () => (ctx.tick += 150) }, tick: 0,
        TERMINAL_SHELL_BUILTINS: ['cd', 'pwd'], TERMINAL_BUSYBOX_APPLETS: ['ls', 'cat', 'ash', 'xargs', 'awk', 'sh', 'true', 'false', 'unlink', 'echo', 'pwd'], SANDBOX_COMMAND_REGISTRY: { sleep: {} }, FA_PY_EXAMPLES: { 'demo.py': 'print(1)', 'llc/gpgpu/nbody3d_cl.ll': 'define i32 @main() { ret i32 0 }' }, FaLlvm: {}, FaLlvmHost: { create() { return {}; } },
    }, extra || {});
    vm.createContext(ctx);
    return ctx;
}
function makeSelf(ctx, over) {
    const M = vm.runInContext(CLASS_SRC, ctx);
    const stubs = {
        _viaAssetProxy: (u) => u,
        _bashImportModule: async (u) => {
            if (u.endsWith('index.mjs')) return { run: () => 'run' };
            if (u.endsWith('fs.mjs')) return { memoryFs: () => 'mfs' };
            if (u.startsWith('blob:')) return { run: () => 'run', memoryFs: () => 'mfs' };
            throw new Error('找不到模組 ' + u);
        },
        _terminalHasShellOps: (t) => /[|&;<>$`()]/.test(String(t || '')),
        _terminalTokenizeArgs: (t) => (String(t || '').trim() ? String(t).trim().split(/\s+/) : []),
        _hydrateReferencedFapMounts: async () => {},
        _terminalSetExit: (sess, code) => { sess.exit = code; },
        _terminalLiveSupported: () => false,
    };
    return Object.assign({}, M, stubs, over || {});
}
const sink = () => { const out = []; return { out, sess: { cwd: '/work', term: { write: (s) => out.push(s) } } }; };
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
    // T1：有 Content-Length 的分塊串流：進度單調遞增、總量正確、完成事件標主要來源；進度行用 \r 就地更新、不換行
    {
        const chunk = new Uint8Array(300000).fill(1);
        const net = fakeNet({ [PRIMARY]: { chunks: [chunk, chunk, chunk, chunk], len: MB12 } });
        const ctx = makeCtx({ fetch: net.fetch });
        const self = makeSelf(ctx);
        const evs = []; const { out, sess } = sink(); const writer = self._terminalBashProgressWriter(sess);
        self._bashWasmSubs = new Set([(ev) => { evs.push(ev); writer(ev); }]);
        const buf = await self._fetchAssetBytesWithBackup(PRIMARY, BACKUP, REL, null);
        const prog = evs.filter((e) => e.kind === 'progress' && !e.final);
        check('T1 位元組完整', buf.byteLength === MB12, buf.byteLength);
        check('T1 每塊都回報進度，已下載量遞增到總量', prog.length === 4 && prog.every((e, i) => i === 0 || e.loaded > prog[i - 1].loaded) && prog[3].loaded === MB12, prog.map((e) => e.loaded));
        check('T1 total 取自 Content-Length', prog.every((e) => e.total === MB12));
        check('T1 完成事件標主要來源', evs.some((e) => e.kind === 'done' && e.source === '主要' && e.bytes === MB12));
        check('T1 進度行以 \\r 就地更新（進行中不換行）', out.slice(0, 4).every((s) => s.startsWith('\r\x1b[2K') && !s.includes('\n')), out.slice(0, 4));
        check('T1 進度文字含 百分比與來源', /下載 shell 0\.3\/1\.1 MB 25% 已用 \ds 來源：主要/.test(out.find((x) => x.includes('MB 25%'))), out[0]);
        check('T1 完成時換行定稿（只有一行 \\r\\n）', out[out.length - 1].endsWith('\r\n') && out.join('').split('\r\n').length === 2, out.length);
    }
    // T2：沒有 Content-Length：只顯示已下載量，不顯示百分比
    {
        const net = fakeNet({ [PRIMARY]: { chunks: [new Uint8Array(200000), new Uint8Array(200000)], len: null } });
        const ctx = makeCtx({ fetch: net.fetch });
        const self = makeSelf(ctx); const { out, sess } = sink(); const writer = self._terminalBashProgressWriter(sess);
        self._bashWasmSubs = new Set([writer]);
        await self._fetchAssetBytesWithBackup(PRIMARY, BACKUP, REL, null);
        check('T2 無 Content-Length：顯示已下載量且無百分比', out.some((s) => s.includes('已下載')) && out.every((s) => !s.includes('%')), out);
    }
    // T3：主要來源 HTTP 500 → 切到備份（manifest 404 就當單檔），writer 顯示切換，診斷記下原因
    {
        const net = fakeNet({ [PRIMARY]: { status: 500 }, [BACKUP + 'dist/busybox.wasm']: { chunks: [new Uint8Array(10)], len: 10 } });
        const ctx = makeCtx({ fetch: net.fetch });
        const self = makeSelf(ctx); const { out, sess } = sink(); const writer = self._terminalBashProgressWriter(sess);
        const evs = [];
        self._bashWasmSubs = new Set([(ev) => { evs.push(ev); writer(ev); }]);   // 走正式的 emit 路徑（_bashWasmEmit 會記 diag）
        const buf = await self._fetchAssetBytesWithBackup(PRIMARY, BACKUP, REL, null);
        const fb = evs.find((e) => e.kind === 'fallback');
        check('T3 備份成功', buf.byteLength === 10);
        check('T3 切換事件寫明網址、階段、原因', !!fb && fb.reason.includes(PRIMARY) && fb.reason.includes('階段：下載') && fb.reason.includes('HTTP 500'), fb);
        check('T3 完成事件標備份來源', evs.some((e) => e.kind === 'done' && e.source === '備份'));
        check('T3 終端機顯示切換備份來源', out.some((s) => s.includes('切換備份來源')));
        check('T3 diag 可看到最近的主要來源失敗', self._terminalDiagText({}).includes('最近一次主要來源失敗：jsDelivr（' + PRIMARY));
    }
    // T4：主要與備份都失敗 → 不丟錯、列出每個來源的網址與原因、排程 15 秒後自動重試；Ctrl-C（_bashCancelLoads）後才以已取消結束
    {
        const net = fakeNet({ [PRIMARY]: { status: 500 } });
        const ctx = makeCtx({ fetch: net.fetch });
        const self = makeSelf(ctx); const evs = []; self._bashWasmSubs = new Set([(ev) => evs.push(ev)]);
        let settled = false; let msg = '';
        const p = self._fetchAssetBytesWithBackup(PRIMARY, BACKUP, REL, null).then(() => { settled = true; }, (e) => { settled = true; msg = e.message; });
        await tick(); await tick();
        check('T4 全部失敗：不丟錯，排程自動重試', !settled && ctx.timers.length >= 1 && evs.some((e) => e.kind === 'notice' && e.text.includes('15 秒後自動重試')), evs.map((e) => e.kind));
        const f = evs.filter((e) => e.kind === 'fallback').map((e) => e.reason).join(' | ');
        check('T4 每個來源的失敗都寫明網址與原因', f.includes(PRIMARY) && f.includes('HTTP 500') && f.includes('備份分支（GitHub）') && f.includes('HTTP 404'), f);
        self._bashCancelLoads();
        ctx.timers[ctx.timers.length - 1]();
        await p;
        check('T4 Ctrl-C 後才結束，訊息為已取消', settled && msg.includes('已取消'), msg);
        check('T4 取消後不再算下載中', self._bashDownloading() === false);
    }
    // T5：快取命中：第二次不打網路，事件為 cache；寫入與讀出都走 Cache API
    {
        const net = fakeNet({ [PRIMARY]: { chunks: [new Uint8Array(1000)], len: 1000 } });
        const caches = fakeCaches();
        const ctx = makeCtx({ fetch: net.fetch, caches });
        const self = makeSelf(ctx);
        await self._fetchAssetBytesWithBackup(PRIMARY, BACKUP, REL, null);
        const evs = []; const { out, sess } = sink(); const writer = self._terminalBashProgressWriter(sess);
        self._bashWasmSubs = new Set([(ev) => { evs.push(ev); writer(ev); }]);
        const buf = await self._fetchAssetBytesWithBackup(PRIMARY, BACKUP, REL, null);
        check('T5 第二次快取命中：位元組正確', buf.byteLength === 1000);
        check('T5 第二次不再下載', net.calls.filter((u) => u === PRIMARY).length === 1, net.calls);
        check('T5 事件為快取命中，終端機顯示已使用快取', evs.some((e) => e.kind === 'cache') && out.some((s) => s.includes('已使用快取')), evs);
    }
    // T6：IndexedDB／Cache API 開啟被拒（或逾時）：照常下載，不因快取失敗
    {
        const net = fakeNet({ [PRIMARY]: { chunks: [new Uint8Array(500)], len: 500 } });
        const ctx = makeCtx({ fetch: net.fetch, caches: { open: () => Promise.reject(new Error('denied')) } });
        const self = makeSelf(ctx);
        const buf = await self._fetchAssetBytesWithBackup(PRIMARY, BACKUP, REL, null);
        check('T6 快取開啟被拒仍可載入', buf.byteLength === 500);
    }
    // T7：JS 模組：原生 import 失敗（index.mjs）→ 改用 GitHub 備份的單檔 bundle；事件標來源「備份」
    {
        const net = fakeNet({ [BACKUP + 'wasi-sh.bundle.mjs']: { chunks: [new TextEncoder().encode('export const run = 1;')], len: 21 } });
        const ctx = makeCtx({ fetch: net.fetch });
        const self = makeSelf(ctx, { _bashImportModule: async (u) => { if (u.startsWith('blob:')) return { run: () => 'bundle-run', memoryFs: () => 'mfs' }; throw new Error('import 失敗'); } });
        const evs = []; self._bashWasmSubs = new Set([(ev) => evs.push(ev)]);
        const rt = await self._bashLoadJsModules();
        check('T7 備份 bundle 可用（原生 import 不需要）', rt.run() === 'bundle-run', rt);
        check('T7 完成事件標來源備份', evs.some((e) => e.kind === 'done' && e.source === '備份' && e.file === 'wasi-sh.bundle.mjs'), evs.map((e) => e.kind));
    }
    // T7b：JS 模組全部來源失敗 → 列出各來源網址與原因、排程重試，不中斷；Ctrl-C 後才結束
    {
        const ctx = makeCtx({ fetch: fakeNet({ [BACKUP + 'wasi-sh.bundle.mjs']: { status: 500 } }).fetch });
        const self = makeSelf(ctx, { _bashImportModule: async () => { throw new Error('import 被擋'); } });
        const evs = []; self._bashWasmSubs = new Set([(ev) => evs.push(ev)]);
        let settled = false; let msg = '';
        const p = self._bashLoadJsModules().then(() => { settled = true; }, (e) => { settled = true; msg = e.message; });
        await tick(); await tick();
        check('T7b 下載中：看門狗會順延', self._bashDownloading() === true);
        const f = evs.filter((e) => e.kind === 'fallback').map((e) => e.reason).join(' | ');
        check('T7b 全部失敗：不中斷、排程重試，原因列出備份網址與原生 import', !settled && ctx.timers.length >= 1 && f.includes(BACKUP + 'wasi-sh.bundle.mjs') && f.includes('src/index.mjs') && f.includes('import 被擋'), f);
        self._bashCancelLoads();
        ctx.timers[ctx.timers.length - 1]();
        await p;
        check('T7b Ctrl-C 後才以已取消結束', settled && msg.includes('已取消'), msg);
        check('T7b 取消後不再算下載中（看門狗可以正常生效）', self._bashDownloading() === false);
    }
    // T7c：設定指定來源（bashSource=jsdelivr）→ 不嘗試備份；自訂網址先於備份
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx, { advancedSettings: { terminal: { bashSource: 'jsdelivr' } } });
        const names = self._bashJsSourceList().map((x) => x.key);
        check('T7c 指定 jsDelivr 時只剩 jsDelivr（匯入的檔案仍保留在最前）', names.join(',') === 'imported,jsdelivr', names);
        const self2 = makeSelf(ctx, { advancedSettings: { terminal: { bashCustomUrl: 'https://mirror.example/wasi' } } });
        const n2 = self2._bashJsSourceList();
        check('T7c 自訂網址排在備份之前，並補上斜線與檔名', n2[1].key === 'custom' && n2[1].url === 'https://mirror.example/wasi/wasi-sh.bundle.mjs', n2.map((x) => x.key));
    }
    // T8：wasm 尚未載入（永遠不 resolve）時，ls／cat 仍立即輸出（只用 JS 檔案系統）
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        let wasmCalls = 0;
        const fsA = fakeFs({ '/work': null, '/work/a.txt': 'hello\n', '/work/.hidden': 'x', '/work/sub': null, '/work/sub/b.txt': 'bbb' });
        const self = makeSelf(ctx, {
            _ensureTerminalFsStore: async () => fsA,
            _ensureBashWasmLoaded: () => { wasmCalls++; return new Promise(() => {}); },
            _fetchAssetBytesWithBackup: () => new Promise(() => {}),
        });
        const a = sink(); a.sess.fsStore = fsA;
        check('T8 ls 列出可見檔案（隱藏檔不列）', (await self._terminalFsFastPath(a.sess, 'ls', '')) === true && a.out.join('') === 'a.txt\r\nsub\r\n', a.out);
        const b = sink(); b.sess.fsStore = fsA;
        check('T8 cat 直接輸出檔案內容', (await self._terminalFsFastPath(b.sess, 'cat', 'a.txt')) === true && b.out.join('') === 'hello\r\n', b.out);
        const c = sink(); c.sess.fsStore = fsA;
        check('T8 ls 子目錄', (await self._terminalFsFastPath(c.sess, 'ls', 'sub')) === true && c.out.join('') === 'b.txt\r\n', c.out);
        const d = sink(); d.sess.fsStore = fsA;
        check('T8 有旗標、shell 運算子、不存在的路徑都交給 shell', (await self._terminalFsFastPath(d.sess, 'ls', '-a')) === false
            && (await self._terminalFsFastPath(d.sess, 'cat', 'a.txt | wc')) === false
            && (await self._terminalFsFastPath(d.sess, 'cat', 'nope.txt')) === false
            && (await self._terminalFsFastPath(d.sess, 'cat', '')) === false, d.out);
        check('T8 全部快路徑沒有等 wasm', wasmCalls === 0, wasmCalls);
    }
    // T9：cd 到現成目錄不等 wasm；不存在的目錄才走 shell 路徑（這裡 wasm 永遠不回，所以會卡住，證明確實走了 shell）
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        let wasmCalls = 0;
        const fsA = fakeFs({ '/work': null, '/work/sub': null });
        const self = makeSelf(ctx, {
            _ensureTerminalFsStore: async () => fsA,
            _ensureBashWasmLoaded: () => { wasmCalls++; return new Promise(() => {}); },
        });
        const s = sink(); s.sess.fsStore = fsA;
        const r = await self._terminalCd(s.sess, 'sub');
        check('T9 cd 到現成目錄：立即換 cwd、不等 wasm', r.ok === true && s.sess.cwd === '/work/sub' && wasmCalls === 0, { r, cwd: s.sess.cwd, wasmCalls });
        self._terminalCd(s.sess, 'nope');
        await tick();
        check('T9 cd 不存在的目錄：交給 shell 路徑', wasmCalls === 1, wasmCalls);
    }
    // T10：背景預載：閒置排程只一次；前景在預載進行中加入，共用同一個載入，每次只下載一次
    {
        const net = fakeNet({ [PRIMARY]: { chunks: [new Uint8Array(4000)], len: 4000 } });
        const ctx = makeCtx({ fetch: net.fetch });
        const self = makeSelf(ctx);
        self._scheduleBashWasmPreload();
        self._scheduleBashWasmPreload();
        check('T10 預載只排程一次', ctx.timers.length === 1, ctx.timers.length);
        ctx.timers[0]();
        const fg = [];
        const rt = await self._ensureBashWasmLoaded((ev) => fg.push(ev));
        check('T10 前景加入進行中的預載：拿到 wasm 位元組', rt.wasmBytes.byteLength === 4000);
        check('T10 前景加入時也收到下載完成事件', fg.some((e) => e.kind === 'done'), fg);
        const rt2 = await self._ensureBashWasmLoaded(null);
        check('T10 預載完成後，後續指令直接拿到 runtime', rt2 === rt);
        check('T10 busybox 只下載一次', net.calls.filter((u) => u === PRIMARY).length === 1, net.calls);
    }
    // T11：省流量模式（saveData）不預載
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch, navigator: { connection: { saveData: true } } });
        const self = makeSelf(ctx);
        self._scheduleBashWasmPreload();
        check('T11 saveData 時不預載', ctx.timers.length === 0);
    }
    // T12：diag 列出階段耗時與成敗；session 已結束時終端機不再寫入
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const s = sink();
        await self._termTimed(s.sess, '檔案系統初始化', Promise.resolve(1), 1000);
        await self._termTimed(s.sess, 'FAP 掛載讀取', Promise.reject(new Error('x')), 1000).catch(() => {});
        const txt = self._terminalDiagText(s.sess);
        check('T12 diag 列出各階段與成敗', txt.includes('檔案系統初始化：') && txt.includes('（完成）') && txt.includes('FAP 掛載讀取') && txt.includes('（失敗或逾時）'), txt);
        const ended = sink(); ended.sess.ended = true;
        self._terminalBashProgressWriter(ended.sess)({ kind: 'progress', file: REL, source: '主要', loaded: 1, total: 2, elapsedMs: 0 });
        check('T12 session 已結束：不寫入', ended.out.length === 0);
    }

    // T13：停滯換源：來源 N 秒沒有新位元組就放棄它（呼叫端換下一個來源），訊息寫明秒數
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const p = self._bashWithStall(new Promise(() => {}), 20000, '測試來源');
        ctx.tick += 25000;
        ctx.intervals[0]();
        let err = null; await p.catch((e) => { err = e; });
        check('T13 無位元組超過門檻：放棄此來源並寫明原因', !!err && err.message.includes('測試來源') && err.message.includes('20 秒沒有新的位元組'), err && err.message);
    }
    // T14：有新位元組就不放棄；完成後正常回傳
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        let resolveP; const work = new Promise((r) => { resolveP = r; });
        const p = self._bashWithStall(work, 20000, '測試來源');
        ctx.tick += 25000;
        self._bashWasmEmit({ kind: 'progress', file: REL, source: '主要', loaded: 5, total: 10, elapsedMs: 1 });
        ctx.intervals[0]();
        resolveP(42);
        check('T14 有新位元組：不放棄，正常回傳', (await p) === 42);
    }
    // T15：互動路徑的 echo：在任何載入（_ensureTerminalProgramLoaded 永不回）之前就輸出
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx, {
            _terminalGroupCompoundLine: () => [{ type: 'shell', text: '' }],
            _terminalSplitAiPipe: () => null,
            _terminalSplitPyPipe: () => null,
            _terminalSetExit: (sess, code) => { sess.exit = code; },
            _ensureTerminalProgramLoaded: () => new Promise(() => {}),
        });
        const a = sink();
        await self._runTerminalCommand(a.sess, 'echo hi there');
        check('T15 echo 互動路徑：立即輸出、不等載入', a.out.join('') === 'hi there\r\n' && a.sess.exit === 0, a.out);
        const b = sink();
        await self._runTerminalCommand(b.sess, 'echo -n x');
        check('T15 echo -n：不換行', b.out.join('') === 'x', b.out);
    }
    // T16：diag 顯示版本、輸入事件紀錄（最後 10 筆）；沒有輸入時明說沒有事件到達
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const s = sink(); s.sess._inputLog = [];
        const empty = self._terminalDiagText(s.sess);
        check('T16 diag 有版本與「沒有輸入事件」的明說', empty.includes('版本：v860') && empty.includes('沒有任何輸入事件到達終端機'), empty);
        for (let i = 0; i < 12; i++) self._terminalRecordInput(s.sess, 'keydown', { key: 'e', keyCode: 229 });
        self._terminalRecordInput(s.sess, 'data', { data: 'e' });
        const txt = self._terminalDiagText(s.sess);
        check('T16 輸入紀錄只留最後 10 筆', s.sess._inputLog.length === 10 && txt.includes('data "e"') && txt.includes('keydown e/keyCode=229'), s.sess._inputLog.length);
    }
    // T17：快捷列「診斷」：直接把 diag 印到終端機，不送進指令
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const s = sink(); s.sess._inputLog = [];
        self._terminalPrintDiag(s.sess);
        check('T17 診斷按鈕印出版本與輸入紀錄', s.out.join('').includes('版本：v860') && s.out.join('').includes('最後 10 個輸入事件'), s.out.length);
    }
    // T18：設定白名單：來源只收已知值、自訂網址只收 http(s)、逾時秒數夾在 5–120、預載預設開
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch, TERMINAL_THEME_PRESETS: { dark: {} } });
        const self = makeSelf(ctx, { _createDefaultAdvancedSettings: () => ({ terminal: { fontFamily: 'monospace', fontSize: 13, cols: 0, scrollback: 1000, theme: 'system', resourcePolicy: 'focus', resourceCountLimit: 3 } }) });
        const ok = self._normalizeTerminalSettings({ bashSource: 'backup', bashCustomUrl: 'https://mirror.example/x', bashStallSec: 999, bashPreload: false });
        check('T18 來源、自訂網址、預載保留合法值', ok.bashSource === 'backup' && ok.bashCustomUrl === 'https://mirror.example/x' && ok.bashPreload === false, ok);
        check('T18 逾時秒數夾在 5–120（超過回到預設 20）', ok.bashStallSec === 20 && self._normalizeTerminalSettings({ bashStallSec: 3 }).bashStallSec === 20 && self._normalizeTerminalSettings({ bashStallSec: 45 }).bashStallSec === 45);
        const bad = self._normalizeTerminalSettings({ bashSource: 'evil', bashCustomUrl: 'javascript:alert(1)' });
        check('T18 未知來源退回自動；非 http(s) 網址清空；預載預設開', bad.bashSource === 'auto' && bad.bashCustomUrl === '' && bad.bashPreload === true, bad);
    }
    // T20：沒有掛載時 ls／cat／cd 立即完成：不碰 FAP、IndexedDB、bash 下載（它們在這裡都是永不回的假物件）
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const never = () => new Promise(() => {});
        const self = makeSelf(ctx, { _ensureTerminalFsStore: never, _bashLoadJsModules: never, _ensureBashWasmLoaded: never, _listAllFapAccessPoints: never });
        const a = sink();
        const r1 = await self._terminalFsFastPath(a.sess, 'ls', '/work');
        check('T20 ls /work（無掛載）立即輸出虛擬目錄', r1 === true && a.out.join('') === 'examples\r\n', a.out);
        const b = sink();
        check('T20 ls /bin 列出內建指令名稱', (await self._terminalFsFastPath(b.sess, 'ls', '/bin')) === true && b.out.join('').includes('cd\r\n') && b.out.join('').includes('ls\r\n'), b.out.join('').slice(0, 80));
        const c = sink();
        check('T20 cat 範例檔立即輸出', (await self._terminalFsFastPath(c.sess, 'cat', '/work/examples/demo.py')) === true && c.out.join('') === 'print(1)', c.out);
        const d = sink();
        const cdr = await self._terminalCd(d.sess, '/work/examples');
        check('T20 cd 到虛擬目錄：立即換 cwd，不等載入', cdr.ok === true && d.sess.cwd === '/work/examples', cdr);
        check('T20 虛擬目錄階段名稱清楚', d.sess._stage === '虛擬目錄（記憶體，不需下載）', d.sess._stage);
    }
    // T21：有掛載（/mnt）時：顯示階段名稱，卡住也不自動結束（只有 Ctrl-C 或看門狗在下載完成後的指令執行才會處理）
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const never = () => new Promise(() => {});
        const self = makeSelf(ctx, { _ensureTerminalFsStore: never, _listAllFapAccessPoints: never });
        const a = sink();
        let done = false;
        self._terminalFsFastPath(a.sess, 'ls', '/mnt').then(() => { done = true; });
        await tick(); await tick();
        check('T21 有掛載且卡住：不自動結束', done === false);
        check('T21 卡住時階段名稱指出「開啟儲存」', a.sess._stage.startsWith('開啟儲存'), a.sess._stage);
        const dg = self._terminalDiagText(a.sess);
        check('T21 diag 顯示目前階段', dg.includes('目前階段：開啟儲存'), dg.split('\n').slice(0, 6));
    }
    // T22：下載進度確實顯示在這個終端機：_terminalWithBashProgress 期間，bash 事件會寫進 session.term
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const a = sink();
        await self._terminalWithBashProgress(a.sess, async () => {
            self._bashWasmEmit({ kind: 'progress', file: REL, source: '備份', loaded: 300000, total: 1200000, elapsedMs: 6000 });
            self._bashWasmEmit({ kind: 'stage', text: '載入 JS 模組：嘗試 備份分支（GitHub）' });
        });
        check('T22 下載進度與階段顯示在終端機', a.out.some((x) => x.includes('25%') && x.includes('來源：備份')) && a.out.some((x) => x.includes('載入 JS 模組：嘗試')), a.out);
        const before = a.out.length;
        self._bashWasmEmit({ kind: 'progress', file: REL, source: '備份', loaded: 1, total: 2, elapsedMs: 1 });
        check('T22 結束後退訂：之後的事件不再寫入這個終端機', a.out.length === before);
    }
    // T23：統一的「第一次使用才下載」入口：未載入時先印準備行，下載進度與階段都進到終端機；已載入就不印
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const a = sink();
        const got = await self._terminalLoadRuntime(a.sess, 'python', false, async () => {
            self._bashWasmEmit({ kind: 'progress', file: 'pyodide.asm.wasm', source: '主要', loaded: 500000, total: 1000000, elapsedMs: 3000 });
            return 7;
        });
        check('T23 未載入：先印準備行，進度顯示，回傳值保留', got === 7 && a.out.some((x) => x.includes('準備中：載入 python')) && a.out.some((x) => x.includes('python 核心 0.5/1.0 MB 50%')), a.out.map((x) => x.slice(0, 40)));
        check('T23 階段名稱寫進 session', a.sess._stage === '載入 python', a.sess._stage);
        const b = sink();
        await self._terminalLoadRuntime(b.sess, 'python', true, async () => 1);
        check('T23 已載入：不印準備行', b.out.length === 0, b.out);
    }
    // T24：python 大檔先串流下載（進度可見）；停滯的來源會被放棄（不中斷）
    {
        const net = fakeNet({ [PRIMARY_PY + 'pyodide.asm.wasm']: { chunks: [new Uint8Array(1000)], len: 1000 }, [PRIMARY_PY + 'python_stdlib.zip']: { chunks: [new Uint8Array(500)], len: 500 } });
        const ctx = makeCtx({ fetch: net.fetch });
        const self = makeSelf(ctx);
        const evs = [];
        await self._pyodidePrefetch(PRIMARY_PY, (ev) => evs.push(ev));
        const files = [...new Set(evs.filter((e) => e.kind === 'progress').map((e) => e.file))];
        check('T24 python 核心與標準庫都經過串流下載', files.includes('pyodide.asm.wasm') && files.includes('python_stdlib.zip'), files);
    }
    // T25：分派之後載入永不結束（lli）：階段必須變成具體名稱，畫面有準備行，之後的下載進度也顯示
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const never = () => new Promise(() => {});
        const self = makeSelf(ctx, { _bashLoadJsModules: never, _ensureBashWasmLoaded: never });
        const a = sink();
        a.sess._stage = '派送指令（尚未進入任何階段）';
        self._termCurrent = a.sess;
        let done = false;
        self._terminalTryLliHost(a.sess, '/work/examples/llc/gpgpu/nbody3d_cl.ll').then(() => { done = true; });
        await tick();
        check('T25 分派之後載入永不結束：階段變成具體名稱', a.sess._stage === '載入 shell 執行環境', a.sess._stage);
        check('T25 畫面有準備行（不是空白）', a.out.some((x) => x.includes('準備中：載入 shell 執行環境')), a.out.map((x) => x.slice(0, 30)));
        check('T25 載入中不自動結束', done === false);
    }
    // T26：不論呼叫端是誰（沒有傳進度對象），目前執行中的終端機都會收到進度與準備行，且只印一次
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx, { _bashLoadJsModules: async () => { throw new Error('unused'); } });
        const a = sink();
        self._termCurrent = a.sess; a.sess._prepLabels = new Set();
        const p = self._ensureBashWasmLoaded(null).catch(() => {});
        self._bashWasmEmit({ kind: 'progress', file: REL, source: '主要', loaded: 300000, total: 1200000, elapsedMs: 1000 });
        const prepCount = a.out.filter((x) => x.includes('準備中：載入 shell 執行環境')).length;
        check('T26 目前執行中的終端機收到準備行（只一次）與進度', prepCount === 1 && a.out.some((x) => x.includes('25%')), a.out.map((x) => x.slice(0, 30)));
        await self._ensureBashWasmLoaded(null).catch(() => {});
        check('T26 同一指令再次呼叫不重複印準備行', a.out.filter((x) => x.includes('準備中：載入 shell 執行環境')).length === 1);
        self._termCurrent = null;
    }
    // T27：Invalid URL：備份 bundle 的 import.meta.url 換成 CDN 基底後，相對路徑能解析（blob: 基底會拋 Invalid URL，這裡先確認那個失敗點）
    {
        let blobErr = ''; try { new URL('./busybox.wasm', 'blob:https://example.com/abc'); } catch (e) { blobErr = e.message; }
        check('T27 對照：blob: 基底的相對網址確實拋 Invalid URL', blobErr.includes('Invalid URL'), blobErr);
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const src = self._bashBundleSource("new URL('./busybox.wasm', import.meta.url).href");
        const val = new Function('return ' + src)();
        check('T27 替換後能解析到 CDN 上的同目錄檔案', val === 'https://cdn.example/wasi/src/busybox.wasm', { src, val });
    }
    // T28：shell 已載入時，階段名稱仍會更新（不再停在「派送指令」），而且不印準備行
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const a = sink();
        self._termBeginLoad('shell 執行環境', true, a.sess);
        check('T28 已載入：階段更新為具體名稱、不印準備行', a.sess._stage === '檢查 shell 執行環境' && a.out.length === 0, a.sess._stage);
    }
    // T29：lli 的檔案不存在：明確報錯、不進入執行
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx, { _ensureTerminalFsStore: async () => { throw new Error('should not reach'); } });
        const a = sink();
        const handled = await self._terminalTryLliHost(a.sess, 'nope.ll');
        check('T29 lli 找不到檔案：明確中文錯誤、視為已處理', handled === true && a.out.join('').includes('找不到這個檔案') && a.sess.exit === 1, a.out);
    }
    // T31：打錯的指令（llo）：JS 端直接回答 command not found，不等任何載入或掛載
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const never = () => new Promise(() => {});
        const self = makeSelf(ctx, {
            _terminalGroupCompoundLine: () => [{ type: 'shell', text: '' }], _terminalSplitAiPipe: () => null, _terminalSplitPyPipe: () => null,
            _terminalSetExit: (sess, code) => { sess.exit = code; },
            _ensureBashWasmLoaded: never, _ensureTerminalFsStore: never, _listAllFapAccessPoints: never, _ensureTerminalProgramLoaded: never,
        });
        const a = sink();
        await self._runTerminalCommand(a.sess, 'llo');
        check('T31 打錯的指令：立即顯示 command not found 與 127', a.out.join('').includes('llo: command not found') && a.sess.exit === 127, a.out);
        check('T31 已知指令不會被誤判（cd 走自己的路徑）', self._terminalKnownCommand(a.sess, 'cd') && self._terminalKnownCommand(a.sess, 'lli') && !self._terminalKnownCommand(a.sess, 'llo'));
        a.sess.userFunctionDefs = new Map([['myfn', 'myfn() { :; }']]);
        check('T31 使用者定義的函式也算已知', self._terminalKnownCommand(a.sess, 'myfn'));
    }
    // T32：掛載清單還沒讀到：指令路徑立即用空清單執行（不等、不印警告）
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx, { _listAllFapAccessPoints: () => new Promise(() => {}) });
        const a = sink();
        const store = await Promise.race([self._ensureTerminalFsStore(a.sess, { memoryFs: () => ({ ok: true }) }), new Promise((r) => setTimeout(() => r('TIMEOUT'), 0))]);
        check('T32 掛載清單未就緒：立即回傳檔案系統，不等', store !== 'TIMEOUT' && store.ok === true, store);
        check('T32 不印掛載清單警告，只標記待讀', !a.out.join('').includes('掛載清單') && a.sess._fapPending === true, a.out);
    }
    // T33：掛載清單背景只讀一次（60 秒內重複呼叫不重讀）；diag 顯示耗時
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        let calls = 0;
        const self = makeSelf(ctx, { _listAllFapAccessPoints: async () => { calls++; self._fapTiming = { openMs: 0, getAllMs: 1, permMs: 2, opfsMs: 3 }; return [{ label: 'docs' }]; } });
        await self._fapWarm(); await self._fapWarm();
        check('T33 背景只讀一次', calls === 1, calls);
        const dg = self._terminalDiagText({ term: { write() {} }, _stage: 'x' });
        check('T33 diag 顯示掛載清單數量與分段耗時', dg.includes('掛載清單：1 個') && dg.includes('讀取 1ms'), dg.split('\n').filter((x) => x.includes('掛載清單')));
    }
    // T34：誤判防線：每一類都不能被判成 not found（回傳 null＝交給 shell 或已知）
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const self = makeSelf(ctx);
        const sess = { cwd: '/work', userFunctionDefs: new Map([['myfn', 'myfn() { :; }']]) };
        const cases = [
            ['busybox applet（ash、xargs、unlink，舊清單會漏）', 'xargs', 'xargs -n1'], ['busybox applet：sh', 'sh', 'sh x.sh'], ['busybox applet：true', 'true', 'true'],
            ['shell 內建：cd', 'cd', 'cd /work'], ['shell 內建：export', 'export', 'export A=1'], ['shell 內建：source', 'source', 'source x'],
            ['shell 內建：eval', 'eval', 'eval x'], ['shell 內建：read', 'read', 'read x'], ['shell 內建：wait', 'wait', 'wait'],
            ['shell 內建：:', ':', ':'], ['shell 內建：exit', 'exit', 'exit'], ['shell 內建：test', 'test', 'test -f x'],
            ['session 函式', 'myfn', 'myfn'], ['已註冊執行環境：python', 'python', 'python -c 1'], ['程式：lli', 'lli', 'lli x.ll'],
            ['路徑：./x.sh', './x.sh', './x.sh'], ['路徑：/bin/ls', 'ls', '/bin/ls'], ['路徑：~/x', '~/x', '~/x'],
            ['有副檔名的腳本：my.sh', 'my.sh', 'my.sh'], ['賦值前綴：FOO=1 ls', 'FOO=1', 'FOO=1 ls'],
            ['管線：llo | cat', 'llo', 'llo | cat'], ['邏輯運算：llo && ls', 'llo', 'llo && ls'], ['重導向：llo > out', 'llo', 'llo > out'],
            ['command substitution：$(llo)', 'llo', 'echo $(llo)'], ['反引號：`llo`', 'llo', 'echo `llo`'], ['括號：(llo)', 'llo', '(llo)'],
            ['引號：llo "x"', 'llo', 'llo "x"'], ['斜線指令：/xxx', '', '/xxx'],
        ];
        for (const [name, cmd, line] of cases) {
            const basis = self._terminalNotFoundBasis(sess, line, cmd);
            const expectNull = !(name.startsWith('path') || false);
            if (!name.startsWith('__')) check('T34 不誤判：' + name, basis === null, { cmd, line, basis: basis && basis.slice(0, 40) });
        }
        check('T34 不存在的單字 llo 才判為 not found', self._terminalNotFoundBasis(sess, 'llo', 'llo') !== null);
        check('T34 依據文字寫出判定規則與 applet 數量', String(self._terminalNotFoundBasis(sess, 'llo', 'llo')).includes('busybox applet（11 個'));
    }
    // T35：llo 立即回應：不碰儲存、不碰掛載、不印掛載警告；diag 記下依據
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        let storageCalls = 0; const never = () => { storageCalls++; return new Promise(() => {}); };
        const self = makeSelf(ctx, {
            _terminalGroupCompoundLine: () => [{ type: 'shell', text: '' }], _terminalSplitAiPipe: () => null, _terminalSplitPyPipe: () => null,
            _terminalSetExit: (sess, code) => { sess.exit = code; },
            _ensureBashWasmLoaded: never, _ensureTerminalFsStore: never, _listAllFapAccessPoints: never, _fapWarm: never, _ensureTerminalProgramLoaded: never,
        });
        const a = sink();
        await self._runTerminalCommand(a.sess, 'llo');
        check('T35 llo：立即印出 llo: command not found、exit 127', a.out.join('').includes('llo: command not found') && a.sess.exit === 127, a.out);
        check('T35 llo：不碰儲存、掛載、bash 載入', storageCalls === 0, storageCalls);
        const dg = self._terminalDiagText(a.sess);
        check('T35 diag 顯示最近一次被判為 not found 的指令與依據', dg.includes('最近一次被 JS 判為 not found：llo（依據：純單字'), dg.split('\n').filter((x) => x.includes('not found')));
    }
    // T36：selftest examples：每項有進度行與結果（通過／失敗＋原因）；單項篩選；失敗時 Traceback 的最後一行當原因
    {
        const ctx = makeCtx({ fetch: fakeNet({}).fetch });
        const outputs = { 'nbody3d': 'cpu: 1.0 ms per step (median)\n', 'fluid3d': 'cpu: 24.0 ms per step (median)\n', 'swap_stream': 'swap：熱頁 1\n', 'nbody3d_cl': 'trap: window not open\n' };
        const self = makeSelf(ctx, {
            _runTerminalCommand: async () => {},
            _terminalCaptureWrites: async (sess, fn) => {
                await fn();
                const name = Object.keys(outputs).find((k) => sess._stage === 'selftest ' + k);
                if (name === 'fluid3d') return { text: 'Traceback (most recent call last):\nValueError: bad\n', hadError: false };
                return { text: outputs[name] || '', hadError: false };
            },
        });
        const a = sink();
        await self._terminalSelfTest(a.sess, 'examples');
        const txt = a.out.join('');
        check('T36 進度行：每項有開始與結果', txt.includes('▶ nbody3d') && txt.includes('✔ 通過') && txt.includes('▶ fluid3d'), txt.slice(0, 200));
        check('T36 失敗項：列出 Traceback 最後一行當原因', txt.includes('✘ 失敗') && txt.includes('ValueError: bad'), txt);
        check('T36 尾端彙總：通過數', /selftest：通過 \d／4/.test(txt) || /selftest：通過 \d\／4/.test(txt), txt.slice(-120));
        const b = sink();
        await self._terminalSelfTest(b.sess, 'examples swap_stream');
        check('T36 單項篩選只跑一項', b.out.join('').includes('▶ swap_stream') && !b.out.join('').includes('▶ nbody3d'), b.out.join('').slice(0, 120));
    }
    console.log('terminal_progress.test.js: ' + ok + ' passed, ' + bad + ' failed');
    process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
