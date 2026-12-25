'use strict';
// Windows 程式資料夾／光碟載入（floating-assistant.js 的 _wine* 方法）的離線測試：直接取原始碼裡那段方法執行。
// 用法：node wine_load.test.js [真實遊戲資料夾（唯讀，逐檔比對 sha256）]
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const a = src.indexOf('    // Windows 程式的整個資料夾／光碟資料夾載入'), b = src.indexOf('    async _terminalRunPe(', a);
assert(a > 0 && b > a, '找不到載入方法');
const Loader = new Function('return class {\n' + src.slice(a, b) + '}')();
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const listDisk = (root, rel = '', out = []) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) { const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) listDisk(root, r, out); else out.push(r); }
    return out;
};
// 假的 FAP 目錄把手（File System Access API 的子集），讀磁碟
const dirHandle = (dir) => ({
    kind: 'directory',
    async getDirectoryHandle(n) { return dirHandle(path.join(dir, n)); },
    async *entries() {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            yield [e.name, e.isDirectory() ? dirHandle(p) : { kind: 'file', async getFile() {
                const size = fs.statSync(p).size;
                return { size, stream: () => { const it = fs.createReadStream(p)[Symbol.asyncIterator](); return { getReader: () => ({ read: async () => { const x = await it.next(); return x.done ? { done: true } : { done: false, value: x.value }; } }) }; } };
            } }];
        }
    },
});
// 假的終端機同步檔案系統（讀磁碟）
const storeOf = (root) => {
    const real = (p) => path.join(root, p.replace(/^\/game/, ''));
    return { readdirSync: (p) => fs.readdirSync(real(p)), statSync: (p) => { const s = fs.statSync(real(p)); return { size: s.size, mode: s.isDirectory() ? 0o040000 : 0o100000 }; },
        readSync: (p, buf, start, end) => { const fd = fs.openSync(real(p), 'r'); try { return fs.readSync(fd, buf, 0, Math.min(buf.length, end - start), start); } finally { fs.closeSync(fd); } } };
};
const make = (root, env = {}) => {
    const l = new Loader();
    l._resolveFapAccessPoint = async () => ({ handle: dirHandle(root) });
    l._checkFapPermission = async () => {};
    l._terminalFlushLive = () => {};
    l._terminalIsDir = (s, p) => (s.statSync(p).mode & 0o170000) === 0o040000;
    l._terminalResolvePath = (cwd, t) => path.posix.resolve(cwd, t);
    const session = { fapLabels: ['game'], fsRouter: {}, cwd: '/game', userExportedEnv: new Map(Object.entries(env)) };
    return { l, session };
};
const check = async (root, label) => {
    const want = listDisk(root).sort();
    for (const [mode, abs] of [['FAP 目錄把手', '/mnt/game'], ['沙盒檔案系統', '/game']]) {
        const { l, session } = make(root);
        const t0 = Date.now();
        const t = await l._wineLoadTree(session, storeOf(root), abs, { used: 0, max: 4096 * 1048576 });
        assert.deepStrictEqual(Object.keys(t.files).sort(), want, mode + '：檔案清單');
        for (const r of want) assert.strictEqual(sha(t.files[r]), sha(fs.readFileSync(path.join(root, r))), mode + '：' + r);
        console.log('ok ' + label + ' ' + mode + '：' + want.length + ' 檔、' + (t.bytes / 1048576).toFixed(1) + ' MB，sha256 全部一致（含比對 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒）');
    }
};
(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wineload-'));
    fs.mkdirSync(path.join(tmp, 'data', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'a.exe'), crypto.randomBytes(1000));
    fs.writeFileSync(path.join(tmp, 'data', 'big.dat'), crypto.randomBytes(12 * 1048576 + 7));
    fs.writeFileSync(path.join(tmp, 'data', 'deep', 'empty'), Buffer.alloc(0));
    await check(tmp, '合成');
    // 超過上限：在讀內容之前就丟錯
    const { l, session } = make(tmp);
    await assert.rejects(l._wineLoadTree(session, storeOf(tmp), '/mnt/game', { used: 0, max: 1048576 }), (e) => /超過上限 1 MB/.test(e.message) && /\/mnt\/game\/data\/big\.dat（12\.0 MB）/.test(e.message) && /a\.exe（1000 位元組）/.test(e.message));
    console.log('ok 超過上限有明確錯誤');
    // 項目數上限：同樣是可辨識的超限錯誤
    { const x = make(tmp); x.l._wineMaxEntries = 2; await assert.rejects(x.l._wineLoadTree(x.session, storeOf(tmp), '/game', { used: 0, max: 1 << 30 }), (e) => e.wineOverLimit && /超過上限 2 個/.test(e.message)); console.log('ok 項目數上限'); }
    // 寫回：走真的 fapfs 即時掛載（記憶體後端）。新增（含新子資料夾）、覆寫、沒改的不動、唯讀時另存不遺失
    {
        const X = require('./fapfs_core.js');
        const base = () => { const f = new Map(), d = new Set(['/', '/work', '/mnt']); return { files: f, mkdirSync: (p) => { if (d.has(p)) throw new Error('EEXIST'); d.add(p); }, unlinkSync: (p) => { if (!f.delete(p)) throw new Error('ENOENT'); }, createFileSync: (p) => { f.set(p, new Uint8Array(0)); }, writeSync: (p, b) => { f.set(p, b.slice()); return b.length; }, statSync: (p) => ({ size: (f.get(p) || []).length, mode: d.has(p) ? 0o040000 : 0o100000 }), readdirSync: () => [] }; };
        const enc = (x) => new TextEncoder().encode(x);
        for (const writable of [true, false]) {
            const be = new X.MemoryBackend({ '/save.dat': 'old', '/keep.bin': 'keep' }); 
            const b = base(), router = X.mountRouter(b); router.mount('g', new X.FapMountFs(be, { label: 'g', writable }));
            const said = [], session = { term: { write: (x) => said.push(x) } };
            const { l } = make(tmp);
            l._writeBytesToTerminalFs = (s, p, bytes) => { try { s.unlinkSync(p); } catch (_) { /* 新檔 */ } s.createFileSync(p); s.writeSync(p, bytes, 0); };
            const a = l._wineWriteBack(session, router, 'g.exe', '/mnt/g/save.dat', enc('new')), c = l._wineWriteBack(session, router, 'g.exe', '/mnt/g/sav/slot1.dat', enc('slot'));
            const out = router.flushAll();
            const get = (p) => { try { return Buffer.from(be.read(p, 0, 100).bytes).toString(); } catch (_) { return null; } };
            if (writable) {
                assert.deepStrictEqual([a, c, out.errors, out.conflicts], [true, true, [], []], said.join('') + JSON.stringify(out));
                assert.deepStrictEqual([get('/save.dat'), get('/sav/slot1.dat'), get('/keep.bin'), out.written, out.deleted], ['new', 'slot', 'keep', 2, 0]);
                console.log('ok 寫回：覆寫、新子資料夾新增、其他檔案不動');
            } else {
                assert.deepStrictEqual([a, c], [false, false]);
                assert.deepStrictEqual([get('/save.dat'), get('/sav/slot1.dat')], ['old', null]);
                assert.strictEqual(Buffer.from(b.files.get('/work/wine-unsaved/mnt/g/save.dat')).toString(), 'new');
                assert.ok(/寫不進 \/mnt\/g\/save\.dat/.test(said.join('')) && /wine-unsaved/.test(said.join('')));
                console.log('ok 唯讀授權：明確報錯，內容另存不遺失');
            }
        }
    }
    // 虛擬光碟與 22.05 kHz 音軌升頻
    const wav = Buffer.alloc(44 + 8);
    wav.write('RIFF', 0); wav.writeUInt32LE(44, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(22050, 24); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(8, 40); wav.writeUInt32LE(0x11112222, 44); wav.writeUInt32LE(0x33334444, 48);
    fs.mkdirSync(path.join(tmp, 'music'));
    fs.writeFileSync(path.join(tmp, 'music', 'b.wav'), wav);
    const cd = make(tmp, { WINE_CDROM: '/mnt/game/data', WINE_CDROM_AUDIO: '/mnt/game/music' }); let refs = ''; cd.l._hydrateReferencedFapMounts = async (_, __, t) => { refs = t; };
    const msg = await cd.l._wineCdromMessage(cd.session, storeOf(tmp), { used: 0, max: 1 << 30 }, () => {});
    assert.deepStrictEqual(Object.keys(msg.cdromFiles).sort(), ['big.dat', 'deep/empty']);
    assert.strictEqual(msg.cdromAudioTracks.length, 1); assert.strictEqual(refs, '/mnt/game/data /mnt/game/music');   // 只在環境變數裡提到的資料夾也要先掛上
    assert.strictEqual(Buffer.from(msg.cdromAudioTracks[0].pcm).toString('hex'), '22221111222211114444333344443333');
    console.log('ok 虛擬光碟資料夾與音軌');
    fs.rmSync(tmp, { recursive: true, force: true });
    if (process.argv[2]) await check(process.argv[2], '真實資料夾');
})().catch((e) => { console.error(e); process.exit(1); });
