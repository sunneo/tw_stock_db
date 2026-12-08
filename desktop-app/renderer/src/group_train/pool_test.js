/* 切片池（G3）測試：node renderer/src/group_train/pool_test.js
 * 狀態機用假時鐘；網路部分用同一行程的假節點（假延遲：快的 5 毫秒、慢的 80 毫秒）。只寫系統暫存資料夾。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { Pool } = require('./pool_core.js');
const R = require('./pool_rpc.js');
const T = require('./dfs_transport.js');
const S = require('./dfs_store.js');
const N = require('./dfs_node.js');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mkShards = (n, samples) => Array.from({ length: n }, (_, i) => ({ seq: i, name: 'x/' + i, samples: samples || 10 }));

function fakeClock(t0) { const c = { t: t0 || 0, now: () => c.t, advance: (ms) => { c.t += ms; } }; return c; }

const results = [];
async function run(name, fn) {
    try { await fn(); results.push(true); console.log('  ok   ' + name); }
    catch (e) { results.push(false); console.log('  FAIL ' + name + '\n       ' + ((e && e.stack) || e).toString().split('\n').slice(0, 4).join('\n       ')); }
}

// ---------- 狀態機 ----------
async function coreTests() {
    await run('不重複不遺漏：多個工作者輪流領、完成，每片恰好計一次', async () => {
        const pool = new Pool({ shards: mkShards(20, 10) });
        const workers = ['W1', 'W2', 'W3'];
        let i = 0;
        for (let guard = 0; guard < 1000; guard++) {
            const w = workers[i++ % workers.length];
            const c = pool.claim(w);
            if (!c) break;
            assert.strictEqual(pool.complete(w, c.seq, c.token, { seq: c.seq }).accepted, true);
        }
        assert.ok(pool.done());
        const f = pool.finish((acc, r) => { acc.push(r.seq); return acc; }, []);
        assert.deepStrictEqual(f.value, [...Array(20).keys()], '合併沒有依序號或有遺漏');
        assert.strictEqual(f.samples, 200);
        assert.strictEqual(pool.status().stale, 0);
    });

    await run('每個樣本只計一次：重複提交被拒並記錄，不會重複計數', async () => {
        const pool = new Pool({ shards: mkShards(2, 10) });
        const c = pool.claim('W1');
        assert.strictEqual(pool.complete('W1', c.seq, c.token, 1).accepted, true);
        const again = pool.complete('W1', c.seq, c.token, 1);
        assert.deepStrictEqual(again, { accepted: false, reason: 'duplicate' });
        assert.strictEqual(pool.stale.length, 1);
        assert.strictEqual(pool.stale[0].reason, 'duplicate');
        const c2 = pool.claim('W1');
        pool.complete('W1', c2.seq, c2.token, 1);
        assert.strictEqual(pool.finish((a) => a + 1, 0).samples, 20);
    });

    await run('租約逾時放回待辦；逾時後才回來的結果丟掉並記錄', async () => {
        const clock = fakeClock(0);
        const pool = new Pool({ shards: mkShards(1), leaseMs: 100, now: clock.now });
        const c1 = pool.claim('W1');
        clock.advance(150);
        const c2 = pool.claim('W2');
        assert.strictEqual(c2.seq, 0, '逾時的片沒有放回');
        assert.notStrictEqual(c2.token, c1.token);
        const late = pool.complete('W1', c1.seq, c1.token, 'late');
        assert.strictEqual(late.accepted, false);
        assert.strictEqual(pool.stale[pool.stale.length - 1].reason, 'reassigned');
        assert.strictEqual(pool.complete('W2', c2.seq, c2.token, 'ok').accepted, true);
        assert.strictEqual(pool.finish((a, r) => r, null).value, 'ok', '過期結果不該被算進去');
    });

    await run('租約逾時且沒人接手：逾時後回報同樣被拒（not-leased）', async () => {
        const clock = fakeClock(0);
        const pool = new Pool({ shards: mkShards(1), leaseMs: 100, now: clock.now });
        const c1 = pool.claim('W1');
        clock.advance(101);
        assert.deepStrictEqual(pool.complete('W1', c1.seq, c1.token, 'x'), { accepted: false, reason: 'not-leased' });
        assert.strictEqual(pool.status().todo, 1);
    });

    await run('工作者離線：手上的片立刻放回；它之後的結果被拒並記錄', async () => {
        const pool = new Pool({ shards: mkShards(3) });
        const c0 = pool.claim('W1');
        pool.claim('W2');
        assert.strictEqual(pool.abandon('W1'), 1);
        const c3 = pool.claim('W3');
        assert.strictEqual(c3.seq, c0.seq, '離線的片沒有被接手');
        assert.strictEqual(pool.complete('W1', c0.seq, c0.token, 'ghost').accepted, false);
        assert.strictEqual(pool.stale[0].worker, 'W1');
    });

    await run('派工優先給持有該片區塊的節點；沒有持有者時照樣派，不讓節點空等', async () => {
        const holders = new Map([[3, new Set(['W2'])], [5, new Set(['W2'])]]);
        const pool = new Pool({ shards: mkShards(6), holders });
        const a = pool.claim('W2'), b = pool.claim('W2'), c = pool.claim('W2');
        assert.deepStrictEqual([a.seq, a.local], [3, true]);
        assert.deepStrictEqual([b.seq, b.local], [5, true]);
        assert.deepStrictEqual([c.seq, c.local], [0, false]);
        const d = pool.claim('W1');
        assert.strictEqual(d.seq, 1, '沒有持有者的節點應該拿到待辦片');
    });

    await run('未完成時不能合併', async () => {
        const pool = new Pool({ shards: mkShards(2) });
        assert.throws(() => pool.finish((a) => a, 0), /沒做完/);
    });
}

// ---------- 網路（假節點，假延遲） ----------
async function makeCluster(ids, tag, delayMs) {
    const net = T.createLoopbackNetwork({ delayMs: delayMs || 0 });
    const nodes = {};
    for (const id of ids) {
        const store = await new S.BlockStore({ dir: path.join(BASE, tag, id), capacityBytes: 64 * 1024 * 1024 }).open();
        nodes[id] = new N.DfsNode({ transport: net.connect(id), store, replicas: 2, blockSize: 1024, requestTimeoutMs: 5000 });
    }
    for (const a of ids) for (const b of ids) if (a !== b) nodes[a].members.add(b);
    return { net, nodes };
}

async function netTests() {
    const dataSetup = async (tag, nShards, shardSize) => {
        const { net, nodes } = await makeCluster(["C","W1","W2"], tag, 0);
        const bytesList = [], samples = [];
        let total = 0;
        for (let i = 0; i < nShards; i++) {
            const b = new Uint8Array(crypto.randomBytes(shardSize));
            bytesList.push(b);
            samples.push(10);
            for (const x of b) total += x;
        }
        const shards = await R.createDataset(nodes.C, 'ds-' + tag, bytesList, samples);
        const holders = await R.holdersForShards(nodes.C, shards);
        return { net, nodes, shards, holders, total };
    };

    const sumCombine = (acc, r) => ({ sum: acc.sum + r.sum, seqs: acc.seqs.concat([r.seq]), by: acc.by.concat([r.by]) });

    await run('網路：兩個速度不同的工作者，切片不重複不遺漏，快的拿得多、慢的也有做', async () => {
        const tag = 'n1';
        const { net, nodes, shards, holders, total } = await dataSetup(tag, 24, 1000);
        const pool = new Pool({ shards, holders, leaseMs: 60000 });
        R.servePool(nodes.C, pool);
        const count = { W1: 0, W2: 0 }, localCount = { W1: 0, W2: 0 };
        const work = (id, delay) => R.runWorker({
            node: nodes[id], coord: 'C',
            process: async (bytes, shard) => {
                await sleep(delay);
                count[id]++;
                if (pool.claims.find((c) => c.seq === shard.seq && c.worker === id && c.local)) localCount[id]++;
                let sum = 0; for (const x of bytes) sum += x;
                return { seq: shard.seq, sum, by: id };
            },
        });
        const t0 = Date.now();
        await Promise.all([work('W1', 0), work('W2', 150)]);
        const makespan = Date.now() - t0;
        assert.ok(pool.done(), '還有片沒做完');
        const f = pool.finish(sumCombine, { sum: 0, seqs: [], by: [] });
        assert.deepStrictEqual(f.value.seqs, [...Array(24).keys()], '不重複不遺漏／序號順序');
        assert.strictEqual(f.value.sum, total, '資料內容不對');
        assert.strictEqual(f.samples, 240);
        assert.strictEqual(count.W1 + count.W2, 24);
        assert.ok(count.W2 >= 1, '慢的節點沒做');
        assert.ok(count.W1 > 2 * count.W2, '快的節點沒有拿得多：W1=' + count.W1 + ' W2=' + count.W2);
        // 靜態平分的估計：慢的一半 12 片 × 80 毫秒 ≈ 960 毫秒；動態派工應明顯低於這個數
        assert.ok(makespan < 800, '總時間太長：' + makespan + ' 毫秒（靜態平分估計 960）');
        console.log('       （W1 快：' + count.W1 + ' 片；W2 慢：' + count.W2 + ' 片；總時間 ' + makespan + ' 毫秒；派給持有者 ' + (localCount.W1 + localCount.W2) + ' 次）');
    });

    await run('網路：工作者中途離線，它的片被另一台接手，全部仍完成', async () => {
        const tag = 'n2';
        const { net, nodes, shards, holders, total } = await dataSetup(tag, 12, 500);
        const pool = new Pool({ shards, holders, leaseMs: 60000 });
        R.servePool(nodes.C, pool);
        let crashed = false;
        const w2 = R.runWorker({
            node: nodes.W2, coord: 'C',
            process: async (bytes, shard) => {
                if (!crashed) {
                    crashed = true;
                    // 模擬 W2 斷線：連線斷、群組層通知協調者（removePeer + 池子 abandon）
                    net.disconnect('W2');
                    nodes.C.removePeer('W2', { repair: false });
                    pool.abandon('W2');
                    return new Promise(() => {}); // 永遠不回覆
                }
                return { seq: shard.seq, sum: 0 };
            },
        }).catch(() => 0);
        const w1 = R.runWorker({
            node: nodes.W1, coord: 'C',
            process: async (bytes, shard) => {
                await sleep(2);
                let sum = 0; for (const x of bytes) sum += x;
                return { seq: shard.seq, sum, by: 'W1' };
            },
        });
        await w1;
        assert.ok(pool.done(), '還有片沒做完');
        const f = pool.finish(sumCombine, { sum: 0, seqs: [], by: [] });
        assert.deepStrictEqual(f.value.seqs, [...Array(12).keys()]);
        assert.strictEqual(f.value.sum, total);
        assert.ok(f.value.by.every((b) => b === 'W1'), '離線的節點的結果不該被接受');
        void w2;
    });

    await run('網路：非成員（或冒充）的工作者拿不到片', async () => {
        const tag = 'n3';
        const { net, nodes, shards, holders } = await dataSetup(tag, 3, 100);
        const pool = new Pool({ shards, holders });
        R.servePool(nodes.C, pool);
        // Z 連在同一個網路上，但不是 C 的成員
        const storeZ = await new S.BlockStore({ dir: path.join(BASE, tag, 'Z'), capacityBytes: 1 << 20 }).open();
        const z = new N.DfsNode({ transport: net.connect('Z'), store: storeZ, replicas: 2, blockSize: 1024 });
        z.members.add('C');
        await assert.rejects(z.request('C', 'pool.claim', {}), /不是群組成員/);
        assert.strictEqual(pool.status().leased, 0);
    });
}

(async () => {
    console.log('切片池測試（暫存資料夾：' + BASE + '）');
    await coreTests();
    await netTests();
    const fails = results.filter((x) => !x).length;
    console.log('\n' + (results.length - fails) + '/' + results.length + ' 通過' + (fails ? '（有失敗）' : ''));
    try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* */ }
    process.exitCode = fails ? 1 : 0;
    setTimeout(() => process.exit(process.exitCode), 50);
})();
