'use strict';
/* electron terminal_fs.test.js：終端機檔案系統的整合測試。用 floating-assistant.js 裡真的方法、真的 OPFS／IndexedDB／真實資料夾後端，
 * 每一階段重新載入頁面（＝關掉再開）：永久保存、範例換版、sync、fs-reset 兩級、設定頁按鈕、換存放位置、同時執行、退回記憶體。
 * 每個動作前後比對真實資料夾的清單、內容與修改時間：重置絕不能動它。 */
const { app, BrowserWindow, ipcMain } = require('electron'); const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fafs-')); app.setPath('userData', path.join(dir, 'udd'));
async function page(HERE, REAL, step) {
    const fs = require('fs'), path = require('path'), assert = require('assert'), crypto = require('crypto');
    const src = fs.readFileSync(HERE + '/../floating-assistant.js', 'utf8').replace(/\r\n/g, '\n');
    const method = (name) => { const m = new RegExp('^    (async )?' + name + '\\(', 'm').exec(src); if (!m) throw new Error('缺方法 ' + name); const one = src.slice(m.index, src.indexOf('\n', m.index)); return /\}\s*$/.test(one) ? one : src.slice(m.index, src.indexOf('\n    }\n', m.index) + 7); };
    const a = src.indexOf('    // ===== 終端機私有檔案系統'), b = src.indexOf('    _terminalLiveSupported() {', a);
    const parts = [src.slice(a, b)].concat(['_terminalLiveSupported', '_terminalMountLive', '_terminalFlushLive', '_terminalSync', '_terminalSyncLive', '_ensureTerminalFsStore', '_terminalBuildFsStore', '_terminalSandboxFileBytes', '_terminalResolvePath', '_privWineC'].map(method));
    const EX = Object.assign({ 'a.py': 'a2', 'b.py': 'b2', 'c/d.txt': 'd2', 'm.mid.b64': btoa('MThd') }, window.EXTRA_SEEDS);
    const D = { FA_PY_EXAMPLES: EX, TERMINAL_SHELL_BUILTINS: ['ls'], TERMINAL_BUSYBOX_APPLETS: [], SANDBOX_COMMAND_REGISTRY: {}, FA_WINE_PATH_DIRS: [], FA_WINE_LINK_DIRS: {}, FaFapFs: require(HERE + '/fapfs_core.js'), FaFapFsTransport: require(HERE + '/fapfs_transport.js'), FaPrivFs: require(HERE + '/private_fs.js') };
    const Cls = new Function(...Object.keys(D), 'return class {\n' + parts.join('\n') + '}')(...Object.values(D)); const P = D.FaPrivFs, F = P.F;
    const fsx = require(HERE + '/../../../fsx-sync.js').create({ find: () => ({ rootPath: REAL }) }); window.desktopAPI = { fsx: { call: (q) => fsx.handle(q) } };
    const mk = (settings) => { const o = new Cls(); o.advancedSettings = { terminal: settings || {} }; o.saved = 0; o._saveAdvancedSettings = () => { o.saved++; }; o._fapWarm = async () => [{ label: 'real' }]; o._fapState = { ready: true, points: [{ label: 'real' }] };
        o._resolveFapAccessPoint = async (label) => { if (label !== 'real') throw new Error('找不到 ' + label); return { handle: { rootId: 'r' } }; }; o._checkFapPermission = async () => {}; o._refreshTerminalFapLabels = async () => {}; o._ensureBashWasmLoaded = async () => rt; o._escapeHtml = (s) => s;
        o._hydrateReferencedFapMounts = async (s, f, t) => { if (/\/mnt\/real/.test(t)) await o._terminalMountLive(s, 'real'); }; o._writeBytesToTerminalFs = (f, p, u) => F.write(f, p, u); o._getMountedTerminalSessions = () => o.sess; o.sess = []; return o; };
    const rt = { memoryFs: (seed) => { const m = new D.FaFapFs.FapMountFs(new D.FaFapFs.MemoryBackend(seed), { writable: true }); m.syncSync = () => {}; m.replaceSync = undefined; return m; } };
    const S = (o) => { const s = { cwd: '/work', out: [], term: { write: (t) => s.out.push(String(t).replace(/\x1b\[\d*m/g, '')) } }; o.sess.push(s); return s; }, text = (s) => { const t = s.out.join(''); s.out.length = 0; return t; };
    const E = (s) => new TextEncoder().encode(s), rd = (s, p) => new TextDecoder().decode(F.read(s.fsStore, p)), has = (s, p) => !!F.stat(s.fsStore, p);
    const snap = () => { const l = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) { const p = path.join(d, e.name); if (e.isDirectory()) { l.push(p + '/'); walk(p); } else l.push(p + ' ' + crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') + ' ' + fs.statSync(p).mtimeMs); } }; walk(REAL); return l.join('\n'); };
    const reset = (o, s, ...a) => o._terminalFsReset(s, a), put = (s, p, t) => F.write(s.fsStore, p, E(t)); const out = [];
    const putC = async (o, files) => { const p = await o._privOpen(); await p.part('c', (f) => { for (const [k, v] of Object.entries(files)) F.write(f, k, E(v)); f.flush(); }); }, usageC = async (o) => (await (await o._privOpen()).part('c', (f) => P.PrivateStore.usage(f))).files;

    if (step === 0) { // 第一次：保存、改範例、刪範例
        const o = mk(), s = S(o); await Promise.all([o._ensureTerminalFsStore(s, rt), o._ensureTerminalFsStore(s, rt)]); assert.strictEqual((await o._privOpen()).kind, 'opfs'); assert.strictEqual(rd(s, '/work/examples/a.py'), 'a2'); assert.strictEqual(F.stat(s.fsStore, '/work/examples/m.mid').size, 4);
        assert.strictEqual(o._privHasData(), false); put(s, '/work/my.txt', '我的'); put(s, '/work/dir/x.txt', 'x'); put(s, '/work/examples/a.py', 'mine'); s.fsStore.unlinkSync('/work/examples/b.py'); const r = o._privFlush(s); assert(r.written >= 3 && !r.errors.length, JSON.stringify(r)); assert(o._privHasData()); assert.strictEqual(o._privFlush(s).written, 0);
        await putC(o, { '/drive_c/app/save.dat': 'save', '/registry.json': '{"v":1,"keys":[]}' }); out.push(text(s));
    } else if (step === 1) { // 重開：都還在；sync 同版不做事
        const o = mk(), s = S(o), t0 = performance.now(); await o._ensureTerminalFsStore(s, rt); out.push('開啟 ' + Math.round(performance.now() - t0) + 'ms'); assert.strictEqual(rd(s, '/work/my.txt'), '我的'); assert.strictEqual(rd(s, '/work/dir/x.txt'), 'x'); assert.strictEqual(rd(s, '/work/examples/a.py'), 'mine'); assert(!has(s, '/work/examples/b.py')); assert.strictEqual(await usageC(o), 2);
        await o._terminalSync(s, ''); assert(/已是目前版本/.test(text(s)));
    } else if (step === 2) { // 內建範例換版（EXTRA_SEEDS 換了 a.py、c/d.txt，多了 new.py）：開啟時沒改過的是新版、改過的保留並列名；強制才更新且先備份
        const o = mk(), s = S(o); await o._ensureTerminalFsStore(s, rt); const t = text(s); assert(/更新 1 個/.test(t) && /a\.py/.test(t), t); assert.strictEqual(rd(s, '/work/examples/c/d.txt'), 'd3'); assert.strictEqual(rd(s, '/work/examples/new.py'), 'n3'); assert.strictEqual(rd(s, '/work/examples/a.py'), 'mine'); assert(!has(s, '/work/examples/b.py'));
        // 執行中的樹還是舊版（舊紀錄）→ sync 變新版
        put(s, '/work/examples/c/d.txt', 'd2'); s._seedRec = { version: 'old', files: Object.assign({}, s._seedRec.files, { 'c/d.txt': P.hash(E('d2')) }) }; await o._terminalSync(s, ''); const u = text(s); assert(/更新 1、補回或新增 0、保留你改過的 1、略過 1/.test(u), u); assert.strictEqual(rd(s, '/work/examples/c/d.txt'), 'd3');
        await o._terminalSync(s, '--force-examples'); const f = text(s); assert(/備份/.test(f), f); assert.strictEqual(rd(s, '/work/examples/a.py'), 'a3'); const bak = s.fsStore.readdirSync('/work/examples').find((n) => n.startsWith('a.py.bak-')); assert.strictEqual(rd(s, '/work/examples/' + bak), 'mine'); assert.strictEqual(rd(s, '/work/my.txt'), '我的');
    } else if (step === 3) { // fs-reset 兩級、指令與設定頁結果相同、真實資料夾不動
        const o = mk(), s = S(o); await o._ensureTerminalFsStore(s, rt); await o._terminalMountLive(s, 'real'); assert.strictEqual(rd(s, '/mnt/real/sub/k.txt'), 'kk'); text(s);
        const before = snap(); let rc = await reset(o, s); let t = text(s); assert.strictEqual(rc, 0, t); assert(/重新掛載 1 個/.test(t) && /補回或新增 1/.test(t), t); assert.strictEqual(snap(), before); assert(has(s, '/work/examples/b.py')); assert.strictEqual(rd(s, '/work/my.txt'), '我的'); assert.strictEqual(await usageC(o), 2);
        fs.writeFileSync(REAL + '/sub/k.txt', 'changed outside'); await o._terminalMountLive(s, 'real'); assert.strictEqual(rd(s, '/mnt/real/sub/k.txt'), 'changed outside');
        // 設定頁：同一組函式，結果文字相同
        const html = src.slice(src.indexOf('<div class="ai-advanced-stack" id="ai-terminal-fs-box">')); document.body.insertAdjacentHTML('beforeend', html.slice(0, html.indexOf('終端機資源管理'))); o._bindTerminalFsUi(); await o._refreshTerminalFsUi(); const st = document.getElementById('ai-terminal-fs-status'); assert(/OPFS/.test(st.textContent), st.textContent);
        const click = async (id) => { const b = document.getElementById('ai-terminal-fs-' + id); b.click(); await new Promise((r) => setTimeout(r, 0)); while (b.disabled) await new Promise((r) => setTimeout(r, 5)); return st.textContent; };
        s.fsStore.unlinkSync('/work/examples/b.py'); const ui = await click('sync'); s.fsStore.unlinkSync('/work/examples/b.py'); await o._terminalMountLive(s, 'real'); text(s); s.fsRouter.unmount('real'); await reset(o, s); assert.strictEqual(ui.replace(/重新掛載 \d+/, ''), text(s).trim().split('\r\n').map((x) => x.trim()).join('　').replace(/重新掛載 \d+/, ''));
        // 寫不回去（外部改過）就停下，什麼都不清
        await o._terminalMountLive(s, 'real'); rd(s, '/mnt/real/sub/k.txt'); fs.writeFileSync(REAL + '/sub/k.txt', 'changed again!'); put(s, '/mnt/real/sub/k.txt', 'mine'); text(s); rc = await reset(o, s); t = text(s); assert.strictEqual(rc, 1); assert(/先停下/.test(t) && /k\.txt/.test(t), t); assert.strictEqual(fs.readFileSync(REAL + '/sub/k.txt', 'utf8'), 'changed again!'); s.fsRouter.mounts.get('real').discard();
        // Windows 程式執行中要先結束
        o._wineRuns = 1; for (const a of [[], ['--factory', '--yes'], ['--store', 'idb']]) { assert.strictEqual(await reset(o, s, ...a), 1); assert(/先結束/.test(text(s))); } o._wineRuns = 0;
        // 恢復原始狀態：先只列出；--yes 才做；/work 自己的檔案與真實資料夾都在
        const b2 = snap(); rc = await reset(o, s, '--factory'); t = text(s); assert.strictEqual(rc, 0); assert(/save\.dat/.test(t) && /--export/.test(t) && /--yes/.test(t), t); assert.strictEqual(await usageC(o), 2);
        rc = await reset(o, s, '--export', '/mnt/real/bk.tar'); assert.strictEqual(rc, 0, text(s)); const b3 = snap(); assert.notStrictEqual(b3, b2); text(s);
        put(s, '/work/examples/c/d.txt', 'edited'); rc = await reset(o, s, '--factory', '--yes'); t = text(s); assert.strictEqual(rc, 0, t); assert(/清除 2 個檔案/.test(t), t); assert.strictEqual(await usageC(o), 0); assert.strictEqual(rd(s, '/work/my.txt'), '我的'); assert.strictEqual(rd(s, '/work/examples/c/d.txt'), 'd3'); assert.strictEqual(snap(), b3);
        rc = await reset(o, s, '--import', '/mnt/real/bk.tar'); assert.strictEqual(rc, 0, text(s)); assert.strictEqual(await usageC(o), 2); await o._ensureTerminalFsStore(s, rt); assert.strictEqual(rd(s, '/work/my.txt'), '我的');
        assert.strictEqual(await reset(o, s, '--nope'), 2); assert.strictEqual(await reset(o, s, '--help'), 0); text(s); assert.strictEqual(snap(), b3); out.push('重置前後真實資料夾相同');
        // 同時執行：第二個 Windows 程式讀得到、不能寫；C 槽使用中不能清
        const p1 = new Map(), p2 = new Map(), w = []; await o._privWineC(s, p1, (x) => w.push(x)); await o._privWineC(s, p2, (x) => w.push(x)); assert(p1.get('#c').writable && !p2.get('#c').writable && /不會保存/.test(w.join('')), w.join('')); await assert.rejects(() => usageC(o), /先結束/); p2.get('#c').close(); p1.get('#c').close(); await new Promise((r) => setTimeout(r, 50)); assert.strictEqual(await usageC(o), 2);
    } else if (step === 4) { // 換存放位置：IndexedDB → 真實資料夾；存在真實資料夾時重置不刪它
        const o = mk(), s = S(o); await o._ensureTerminalFsStore(s, rt); let rc = await reset(o, s, '--store', 'idb'), t = text(s); assert.strictEqual(rc, 0, t); assert(/檢查碼全部相符/.test(t) && /IndexedDB/.test(t), t); assert.strictEqual(o.advancedSettings.terminal.fsStore, 'idb'); await o._ensureTerminalFsStore(s, rt); assert.strictEqual(rd(s, '/work/my.txt'), '我的'); assert.strictEqual(await usageC(o), 2);
        assert.strictEqual(await reset(o, s, '--store', 'fap:nope'), 1); assert(/維持原來/.test(text(s))); assert.strictEqual((await o._privOpen()).kind, 'idb');
        assert.strictEqual(await reset(o, s, '--store', 'fap:real'), 0, text(s)); await o._ensureTerminalFsStore(s, rt); assert.strictEqual(fs.readFileSync(REAL + '/fa-terminal/work/my.txt', 'utf8'), '我的'); assert.strictEqual(fs.readFileSync(REAL + '/fa-terminal/c/drive_c/app/save.dat', 'utf8'), 'save'); text(s);
        const b = snap(); for (const a of [['--factory', '--yes'], ['--factory', '--all', '--yes']]) { assert.strictEqual(await reset(o, s, ...a), 1); t = text(s); assert(/不刪真實資料夾/.test(t), t); } await assert.rejects(async () => (await o._privOpen()).wipe('c'), /EPERM/); assert.strictEqual(await reset(o, s), 0, text(s)); assert.strictEqual(snap().replace(/.*fa-meta.*\n?/, ''), b.replace(/.*fa-meta.*\n?/, '')); assert.strictEqual(await reset(o, s, '--status'), 0); assert(/你選的資料夾：real/.test(text(s)));
        assert.strictEqual(await reset(o, s, '--store', 'opfs'), 0, text(s)); await o._ensureTerminalFsStore(s, rt); const c = snap(); text(s); assert.strictEqual(await reset(o, s, '--factory', '--all', '--yes'), 0, text(s)); await o._ensureTerminalFsStore(s, rt); assert(!has(s, '/work/my.txt') && has(s, '/work/examples/a.py')); assert.strictEqual(await usageC(o), 0); assert.strictEqual(snap(), c); assert.strictEqual(o._privHasData(), false);
    } else { // OPFS 不可用 → IndexedDB；都不可用 → 記憶體並說明
        const P2 = P.PrivateStore, open = async (nav, T) => new P2({ T: T || D.FaFapFsTransport, Fap: D.FaFapFs, nav }).open('auto'); let p = await open({ storage: { persisted: async () => true, persist: async () => true } }); assert.strictEqual(p.kind, 'idb'); assert(/OPFS/.test(p.reasons[0])); p.close();
        const T0 = Object.assign({}, D.FaFapFsTransport, { supported: () => false }); p = await open(navigator, T0); assert.strictEqual(p.kind, 'memory'); assert.strictEqual(p.reasons.length, 2);
        const o = mk(), s = S(o); o._privP = Promise.resolve(p); await o._ensureTerminalFsStore(s, rt); assert(/這次不會保存/.test(text(s))); assert.strictEqual(rd(s, '/work/examples/a.py'), 'a2'); assert.strictEqual(await reset(o, s), 0); text(s); const m = new Map(); await o._privWineC(s, m, () => {}); assert.strictEqual(m.size, 0);
    }
    return out;
}
app.whenReady().then(() => {
    const real = path.join(dir, 'real'); fs.mkdirSync(real + '/sub', { recursive: true }); fs.writeFileSync(real + '/sub/k.txt', 'kk'); fs.writeFileSync(real + '/top.bin', Buffer.alloc(3000, 7)); let step = 0; const N = 6, file = process.argv.includes('--file');
    const html = () => '<!DOCTYPE html><meta charset="utf-8"><body><script>window.EXTRA_SEEDS = ' + (step === 2 || step === 3 || step === 4 ? '{"a.py":"a3","c/d.txt":"d3","new.py":"n3"}' : '{}') + ';(' + page + ')(' + JSON.stringify(__dirname.replace(/\\/g, '/')) + ',' + JSON.stringify(real.replace(/\\/g, '/')) + ',' + step + ').then((o)=>require("electron").ipcRenderer.send("done",o),(e)=>require("electron").ipcRenderer.send("done",null,String(e&&e.stack||e)))</script>';
    const srv = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }); r.end(html()); });
    const w = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } }); const f = path.join(dir, 'p.html');
    const go = () => { if (file) { fs.writeFileSync(f, html()); w.loadFile(f); } else w.loadURL('http://127.0.0.1:' + srv.address().port + '/'); };
    ipcMain.on('done', (e, o, err) => { console.log(err ? 'FAIL 第 ' + step + ' 段 ' + err : 'ok 第 ' + step + ' 段 ' + JSON.stringify(o)); if (err) return app.exit(1); if (++step === N) { console.log('terminal_fs OK'); return app.exit(0); } go(); });
    setTimeout(() => { console.log('FAIL 逾時（第 ' + step + ' 段）'); app.exit(1); }, 55000);
    if (file) go(); else srv.listen(20000 + process.pid % 40000, '127.0.0.1', go);
});
