'use strict';
/* WINE_PREFIX_FAP：C 槽改放指定 fap 的子資料夾（partCAt/openCAt），與預設 C 槽互不擋、檔案落在子目錄底下。 */
const assert = require('assert'), P = require('./private_fs.js'), { FapMountFs, MemoryBackend } = require('./fapfs_core.js');
const E = (s) => new TextEncoder().encode(s), D = (b) => new TextDecoder().decode(b);
(async () => {
    const be = new MemoryBackend({});
    const T = { ipcSupported: () => true, IpcSyncBackend: class { constructor(rootId) { assert.strictEqual(rootId, 'root-1'); return be; } },
        MountPort: class { constructor(o) { this.o = o; } async open() { const fs = new FapMountFs(this.o.backend, { label: 'c', writable: true }); return { fs, close() {} }; } } };
    const store = new P.PrivateStore({ T, Fap: { FapMountFs }, resolveFap: async (label) => { assert.strictEqual(label, 'game'); return { handle: { rootId: 'root-1' } }; } });
    // partCAt 寫入：落在 /fa-wine-prefix/drive_c/... 與 /fa-wine-prefix/registry.json
    await store.partCAt('game', 'fa-wine-prefix', async (fs) => {
        P.F.write(fs, '/drive_c/Program Files/天地劫/game.exe', E('MZ'));
        P.F.write(fs, '/registry.json', E('{"v":1,"keys":[]}'));
        const r = fs.flush({ force: true }); assert(!r.errors.length, r.errors[0]);
    });
    assert(be.files.has('/fa-wine-prefix/drive_c/Program Files/天地劫/game.exe'));
    assert(be.files.has('/fa-wine-prefix/registry.json'));
    assert(!be.files.has('/drive_c/Program Files/天地劫/game.exe'));
    // 再開一次讀得回來
    await store.partCAt('game', 'fa-wine-prefix', async (fs) => {
        assert.strictEqual(D(P.F.read(fs, '/drive_c/Program Files/天地劫/game.exe')), 'MZ');
    });
    // openCAt 拿得到 port 且 writable；同一個 prefix 第二個 openCAt 拿不到鎖（writable=false）
    const p1 = await store.openCAt('game', 'fa-wine-prefix');
    assert.strictEqual(p1.writable, true);
    const p2 = await store.openCAt('game', 'fa-wine-prefix');
    assert.strictEqual(p2.writable, false);
    p2.close(); p1.close();
    // 不同的子目錄互不擋（A/B 兩份 prefix 可同時開）
    const p3 = await store.openCAt('game', 'prefix-b');
    assert.strictEqual(p3.writable, true); p3.close();
    console.log('private_fs prefix (WINE_PREFIX_FAP) 4 passed');
})().catch((e) => { console.error(e); process.exit(1); });
