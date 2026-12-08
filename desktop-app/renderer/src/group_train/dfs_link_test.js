/* DFS 接上多工連線的兩行程測試：node renderer/src/group_train/dfs_link_test.js
 * 父行程（A）在 127.0.0.1 監聽；子行程（B，dfs_link_child.js）以 fork 啟動並經 TCP 連入。
 * 區塊走大宗串流，清單與查詢走控制串流。只寫系統暫存資料夾，結束後刪除。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { fork } = require('child_process');

const Tcp = require('./link_tcp.js');
const MX = require('./link_mux.js');
const L = require('./dfs_link.js');
const S = require('./dfs_store.js');
const N = require('./dfs_node.js');
const U = require('./dfs_util.js');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'dfs-link-test-'));
const BLOCK = 64 * 1024;
let reqSeq = 0;

function askChild(child, cmd) {
    const id = ++reqSeq;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('子行程沒有回應：' + cmd.cmd)), 60000);
        const onMsg = (m) => {
            if (m && m.id === id) {
                clearTimeout(timer); child.off('message', onMsg);
                if (m.ok) resolve(m); else reject(new Error(m.error));
            }
        };
        child.on('message', onMsg);
        child.send(Object.assign({ id }, cmd));
    });
}

async function main() {
    const storeA = await new S.BlockStore({ dir: path.join(BASE, 'A', 'store'), capacityBytes: 256 * 1024 * 1024 }).open();
    const link = L.createDfsLink({ selfId: 'A' });
    const node = new N.DfsNode({ transport: link.transport, store: storeA, replicas: 2, blockSize: BLOCK, requestTimeoutMs: 20000 });
    const wiredErrors = [];
    let mux = null;

    const { server, port } = await Tcp.listenLoopback((tr) => {
        // 子行程結束時 socket 會丟 ECONNRESET；這是預期的收尾，不能讓它變成未處理的錯誤
        tr.socket.on('error', () => { /* 對端已關閉 */ });
        mux = MX.createMux({ transport: tr });
        L.connectPeer(mux, link, 'A', (peer) => node.members.add(peer)).catch((e) => wiredErrors.push(e));
    }, 0);

    const child = fork(path.join(__dirname, 'dfs_link_child.js'), [String(port), 'B', path.join(BASE, 'B')], { windowsHide: true });
    const cleanup = async () => {
        try { child.send({ cmd: 'exit' }); } catch (_) { /* 子行程可能已結束 */ }
        child.kill();
        await new Promise((r) => server.close(r));
        try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* 清理失敗不影響結果 */ }
    };
    const watchdog = setTimeout(() => { console.log('FAIL 超時'); child.kill(); process.exit(1); }, 120000);

    try {
        await new Promise((resolve, reject) => {
            child.once('message', (m) => (m.ready ? resolve() : reject(new Error('子行程啟動失敗：' + m.error))));
            child.once('exit', (code) => reject(new Error('子行程提早結束，代碼 ' + code)));
        });
        assert.deepStrictEqual(wiredErrors, []);
        assert.ok(node.members.has('B'), 'B 沒有登記為成員');

        const results = [];
        const check = async (name, fn) => {
            try { await fn(); results.push(true); console.log('  ok   ' + name); }
            catch (e) { results.push(false); console.log('  FAIL ' + name + '\n       ' + ((e && e.stack) || e).toString().split('\n').slice(0, 3).join('\n       ')); }
        };

        let writtenA = null;
        await check('A 寫 3 MB：區塊經大宗串流送到 B（每塊兩份）', async () => {
            const data = new Uint8Array(crypto.randomBytes(3 * 1024 * 1024));
            const m = await node.write('train.bin', data);
            writtenA = { m, sha: await U.sha256Hex(data), data };
            const r = await askChild(child, { cmd: 'holds', ids: m.blocks });
            assert.strictEqual(r.have, m.blocks.length, 'B 只有 ' + r.have + ' / ' + r.total + ' 區塊');
            assert.ok(mux.stats.txBytes >= 3 * 1024 * 1024, '位元組沒有走連線');
        });

        await check('A 刪掉本機副本後讀回：區塊從 B 經 TCP 取回，雜湊一致', async () => {
            for (const id of writtenA.m.blocks) await storeA.delete(id);
            const got = await node.read('train.bin');
            assert.strictEqual(await U.sha256Hex(got), writtenA.sha);
            assert.ok(node.stats.fetched >= writtenA.m.blocks.length, '沒有從 B 取');
        });

        await check('B 寫 1 MB，A 刪掉本機副本後從 B 讀回（反方向）', async () => {
            const r = await askChild(child, { cmd: 'write', name: 'fromB.bin', size: 1024 * 1024 });
            assert.ok(node.manifests.has('fromB.bin'), 'A 沒有收到 B 的清單');
            for (const id of r.blocks) await storeA.delete(id);
            const got = await node.read('fromB.bin');
            assert.strictEqual(await U.sha256Hex(got), r.sha);
        });

        await check('控制與大宗共用連線：清單查詢在大宗傳輸期間仍能往返', async () => {
            const data = new Uint8Array(crypto.randomBytes(2 * 1024 * 1024));
            const big = node.write('bulk2.bin', data); // 不等它
            const t0 = Date.now();
            const loc = await node.locate('train.bin');
            assert.ok(loc.holders.size > 0);
            await big;
            assert.ok(Date.now() - t0 < 60000, '查詢拖太久');
        });

        console.log('\n' + results.filter(Boolean).length + '/' + results.length + ' 通過');
        process.exitCode = results.every(Boolean) ? 0 : 1;
    } finally {
        clearTimeout(watchdog);
        await cleanup();
    }
}

main().catch(async (e) => {
    console.log('FAIL ' + ((e && e.stack) || e));
    process.exitCode = 1;
    try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* */ }
    process.exit(1);
});
