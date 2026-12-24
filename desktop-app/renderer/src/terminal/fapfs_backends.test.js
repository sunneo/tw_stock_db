'use strict';
/* electron fapfs_backends.test.js：OPFS、IndexedDB、真實資料夾（同步 IPC 形狀）三種後端跑同一套測試：
 * 讀寫、跨塊、建刪資料夾、衝突、重開仍在、寫到一半強制終止（worker.terminate）後仍是完整舊檔、兩個使用端同時開。 */
const { app, BrowserWindow, ipcMain } = require('electron'); const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabk-')); app.setPath('userData', dir);
async function page(HERE, REAL) {
    const T = require(HERE + '/fapfs_transport.js'), { FapMountFs } = require(HERE + '/fapfs_core.js'), assert = require('assert'), out = [];
    const fsx = require(HERE + '/../../../fsx-sync.js').create({ find: () => ({ rootPath: REAL }) });
    const root = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('t', { create: true });
    const open = { opfs: async () => { const b = new T.WorkerBackend(); await b.init(await root(), { writable: true }); return b; }, idb: async () => { const b = new T.WorkerBackend(); await b.init(null, { writable: true, idb: 'fa-test' }); return b; }, folder: async () => new T.IpcSyncBackend('r', (q) => fsx.handle(q)) };
    const big = new Uint8Array(5 * 1048576 + 77); for (let i = 0; i < big.length; i++) big[i] = (i * 13 + (i >> 9)) & 255; const old = big.slice(0, 3000000); const eq = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
    const rd = (s, p) => { const n = s.statSync(p).size, b = new Uint8Array(n); s.readSync(p, b, 0, n); return b; };
    for (const k of Object.keys(open)) {
        const t0 = performance.now(); let be = await open[k](), s = new FapMountFs(be, { label: k });
        s.mkdirSync('/a'); s.mkdirSync('/a/b'); s.replaceSync('/a/b/big.bin', old); s.replaceSync('/a/中文.txt', new TextEncoder().encode('你好')); s.replaceSync('/a/empty', new Uint8Array(0)); let r = s.flush(); assert.deepStrictEqual([r.written, r.conflicts, r.errors], [3, [], []], k);
        s.dropCaches(); assert(eq(rd(s, '/a/b/big.bin'), old), k); assert.deepStrictEqual(s.readdirSync('/a').sort(), ['b', 'empty', '中文.txt']);
        const mid = new Uint8Array(1200000); s.readSync('/a/b/big.bin', mid, 900000, 2100000); assert(eq(mid, old.subarray(900000, 2100000)));
        assert.throws(() => s.rmdirSync('/a/b'), /ENOTEMPTY/); assert.throws(() => be.rmdir('/a'), k); assert.strictEqual(be.stat('/none'), null); assert.strictEqual(be.list('/none'), null);
        // 兩個使用端：第二個先改，第一個用舊身分寫要報衝突、不覆蓋
        const be2 = await open[k](), s2 = new FapMountFs(be2, { label: k + '2' }); s.statSync('/a/中文.txt'); s2.replaceSync('/a/中文.txt', new TextEncoder().encode('第二個改的')); s2.flush(); s.replaceSync('/a/中文.txt', new TextEncoder().encode('舊身分')); r = s.flush(); assert.deepStrictEqual(r.conflicts, ['/a/中文.txt'], k); s.dropPath('/a/中文.txt'); s.newEpoch(); assert.strictEqual(new TextDecoder().decode(rd(s, '/a/中文.txt')), '第二個改的');
        // 寫到一半強制終止：只送開頭與兩塊就殺掉
        if (be2._call) { const id = be2.stat('/a/b/big.bin'); be2._call({ op: 'wBegin', path: '/a/b/big.bin', expect: { size: id.size, mtime: id.mtime }, force: false }); be2._call({ op: 'wChunk', path: '/a/b/big.bin' }, big.subarray(0, 4 * 1048576)); } be2.close(); be.close();
        be = await open[k](); s = new FapMountFs(be, { label: k }); assert(eq(rd(s, '/a/b/big.bin'), old), k + '：強制終止後要是完整舊版');
        s.replaceSync('/a/b/big.bin', big); assert.strictEqual(s.flush().written, 1); be.close(); be = await open[k](); s = new FapMountFs(be, { label: k }); assert(eq(rd(s, '/a/b/big.bin'), big), k + '：重開');
        s.unlinkSync('/a/b/big.bin'); s.flush(); s.rmdirSync('/a/b'); assert.deepStrictEqual(s.readdirSync('/a').sort(), ['empty', '中文.txt']); be.close(); out.push(k + ' ' + Math.round(performance.now() - t0) + 'ms');
    }
    return out;
}
app.whenReady().then(() => {
    const real = path.join(dir, 'real'); fs.mkdirSync(real);
    const srv = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }); r.end('<script>(' + page + ')(' + JSON.stringify(__dirname.replace(/\\/g, '/')) + ',' + JSON.stringify(real) + ').then((o)=>require("electron").ipcRenderer.send("done",o),(e)=>require("electron").ipcRenderer.send("done",null,String(e&&e.stack||e)))</script>'); });
    const w = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } });
    ipcMain.once('done', (e, o, err) => { console.log(err ? 'fapfs_backends FAIL ' + err : 'fapfs_backends OK ' + JSON.stringify(o)); app.exit(err ? 1 : 0); });
    setTimeout(() => { console.log('fapfs_backends FAIL 逾時'); app.exit(1); }, 50000);
    if (process.argv.includes('--file')) { const f = path.join(dir, 'p.html'); fs.writeFileSync(f, '<meta charset="utf-8"><script>(' + page + ')(' + JSON.stringify(__dirname.replace(/\\/g, '/')) + ',' + JSON.stringify(real) + ').then((o)=>require("electron").ipcRenderer.send("done",o),(e)=>require("electron").ipcRenderer.send("done",null,String(e&&e.stack||e)))</script>'); w.loadFile(f); } else srv.listen(20000 + process.pid % 40000, '127.0.0.1', () => w.loadURL('http://127.0.0.1:' + srv.address().port + '/'));
});
