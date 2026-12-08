/* 群組分散式檔案系統的 node 測試：node renderer/src/group_train/dfs_test.js
 * 只寫系統暫存目錄下的一個新資料夾，結束後刪除。假通道（同一行程內的多個節點）。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const U = require('./dfs_util.js');
const S = require('./dfs_store.js');
const M = require('./dfs_manifest.js');
const T = require('./dfs_transport.js');
const N = require('./dfs_node.js');
const CK = require('./dfs_checkpoint.js');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'dfs-test-'));
let seq = 0;
const newTag = () => 'T' + (++seq);
const rnd = (n) => new Uint8Array(crypto.randomBytes(n));

async function makeNode(net, id, o) {
    const cap = (o.caps && o.caps[id]) || 64 * 1024 * 1024;
    const store = await new S.BlockStore({ dir: path.join(BASE, o.tag, id), capacityBytes: cap }).open();
    let t = net.connect(id);
    if (o.wrap) t = o.wrap(id, t);
    return new N.DfsNode({
        transport: t, store, replicas: o.replicas || 2, blockSize: o.blockSize || 1024,
        requestTimeoutMs: 2000, concurrency: o.concurrency || 4,
    });
}

// 建立群組：成員關係直接設定（真實流程由群組層呼叫 addPeer，另有測試覆蓋 addPeer）
async function makeCluster(ids, o) {
    o = o || {};
    const net = T.createLoopbackNetwork({ delayMs: o.delayMs || 0 });
    const nodes = {};
    for (const id of ids) nodes[id] = await makeNode(net, id, o);
    for (const a of ids) for (const b of ids) if (a !== b) nodes[a].members.add(b);
    return { net, nodes };
}

// 監看 get 要求的目的地與區塊代號
const spy = (log) => (id, t) => ({
    id: t.id, onMessage: t.onMessage,
    send: (to, msg) => {
        if (msg && msg.ns === 'dfs' && msg.k === 'get') log.push({ from: id, to, id: msg.id });
        return t.send(to, msg);
    },
});

// 讓指定節點送出的「區塊回覆」內容被改壞（模擬線路上的損壞或惡意節點）
const tamper = (bad) => (id, t) => ({
    id: t.id, onMessage: t.onMessage,
    send: (to, msg) => {
        if (bad.has(id) && msg && msg.k === 'reply' && msg.data) {
            const b = Buffer.from(msg.data, 'base64');
            b[0] ^= 0xff;
            msg = Object.assign({}, msg, { data: b.toString('base64') });
        }
        return t.send(to, msg);
    },
});

// 以原始訊息詢問某節點（繞過 DfsNode 的 API，用來測伺服器端的檢查）
function rawAsk(fromNode, toId, body) {
    const rid = 'raw' + Math.random().toString(36).slice(2);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('raw 逾時')), 2000);
        fromNode.t.onMessage((f, m) => {
            if (m && m.k === 'reply' && m.rid === rid) { clearTimeout(timer); resolve(m); }
        });
        fromNode.t.send(toId, Object.assign({ ns: 'dfs', rid }, body)).catch(reject);
    });
}

const results = [];
async function run(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log('  ok   ' + name);
    } catch (e) {
        results.push(false);
        console.log('  FAIL ' + name + '\n       ' + ((e && e.stack) || e).toString().split('\n').slice(0, 4).join('\n       '));
    }
}

(async () => {
    console.log('群組分散式檔案系統測試（暫存資料夾：' + BASE + '）');

    await run('兩節點互補副本：每個區塊兩台都有，讀出內容一致', async () => {
        const tag = newTag();
        const { nodes } = await makeCluster(['A', 'B'], { tag });
        const data = rnd(5000);
        const m = await nodes.A.write('train.bin', data);
        assert.strictEqual(m.blocks.length, 5);
        for (const id of m.blocks) {
            assert.ok(nodes.A.store.has(id), 'A 缺區塊');
            assert.ok(nodes.B.store.has(id), 'B 缺區塊（副本沒複製過去）');
        }
        const got = await nodes.B.read('train.bin');
        assert.deepStrictEqual(Buffer.from(got), Buffer.from(data));
    });

    await run('三節點兩副本：每塊正好兩份；少一個節點仍讀得到；補副本後恢復兩份', async () => {
        const tag = newTag();
        const { net, nodes } = await makeCluster(['A', 'B', 'C'], { tag });
        const data = rnd(6000);
        const m = await nodes.A.write('f', data);
        const loc = await nodes.C.locate('f');
        for (const id of m.blocks) assert.strictEqual(loc.holders.get(id).size, 2, '副本數不是 2');
        // 寫入者離線（它的副本不能再用）
        net.disconnect('A');
        await nodes.B.removePeer('A', { repair: false });
        await nodes.C.removePeer('A', { repair: false });
        const got = await nodes.C.read('f');
        assert.deepStrictEqual(Buffer.from(got), Buffer.from(data));
        // 補副本：剩下兩台應該各有一份
        await Promise.all([nodes.B.rebalance(), nodes.C.rebalance()]);
        for (const id of m.blocks) {
            assert.ok(nodes.B.store.has(id) && nodes.C.store.has(id), '補副本後 B、C 沒有各一份');
        }
    });

    await run('雜湊錯誤會被擋：某節點回壞資料時改向別人取，全部壞就失敗', async () => {
        const tag = newTag();
        const bad = new Set(['A']);
        const { nodes } = await makeCluster(['A', 'B', 'C'], { tag, wrap: tamper(bad), concurrency: 1 });
        const data = rnd(6000);
        const m = await nodes.A.write('f', data);
        const loc = await nodes.C.locate('f');
        const needA = m.blocks.filter((id) => !nodes.C.store.has(id) && loc.holders.get(id).has('A'));
        assert.ok(needA.length > 0, '前提不成立：沒有需要從 A 取的區塊（調整測試資料）');
        const got = await nodes.C.read('f');
        assert.deepStrictEqual(Buffer.from(got), Buffer.from(data));
        assert.ok(nodes.C.stats.hashFail >= 1, '應該記到至少一次雜湊不符');

        // 全部持有者都壞：要失敗，而且不回傳壞資料
        bad.add('B');
        await assert.rejects(nodes.C.read('f'), (e) => e.code === 'UNAVAILABLE' && /雜湊不符/.test(e.message));
    });

    await run('雜湊錯誤：磁碟上的壞檔會被丟掉，改向別人取', async () => {
        const tag = newTag();
        const { nodes } = await makeCluster(['A', 'B'], { tag });
        const data = rnd(3000);
        const m = await nodes.A.write('f', data);
        fs.writeFileSync(path.join(nodes.A.store.dir, m.blocks[0] + '.blk'), Buffer.from('壞掉的內容'));
        const got = await nodes.A.read('f');
        assert.deepStrictEqual(Buffer.from(got), Buffer.from(data));
        assert.strictEqual(nodes.A.store.corrupt, 1);
    });

    await run('雜湊錯誤：寫入時內容與代號不符會被拒絕（本機與遠端）', async () => {
        const tag = newTag();
        const { nodes } = await makeCluster(['A', 'B'], { tag });
        const good = rnd(100);
        const id = await U.sha256Hex(good);
        const wrong = rnd(100);
        await assert.rejects(nodes.B.store.put(id, wrong), (e) => e.code === 'HASH');
        const r = await rawAsk(nodes.A, 'B', { k: 'put', id, data: U.toB64(wrong) });
        assert.ok(r.error && /不符/.test(r.error), '遠端 put 應被拒絕，實際：' + JSON.stringify(r));
        assert.strictEqual(nodes.B.store.has(id), false);
    });

    await run('容量上限：超過就拒絕（倉庫層與整檔寫入），失敗時本機還原', async () => {
        const tag = newTag();
        const dir = path.join(BASE, tag, 'cap');
        const store = await new S.BlockStore({ dir, capacityBytes: 2500 }).open();
        const b1 = rnd(1024), b2 = rnd(1024), b3 = rnd(1024);
        await store.put(await U.sha256Hex(b1), b1);
        await store.put(await U.sha256Hex(b2), b2);
        await assert.rejects(store.put(await U.sha256Hex(b3), b3), (e) => e.code === 'CAPACITY');
        assert.strictEqual(store.usage().used, 2048);

        const { nodes } = await makeCluster(['S'], { tag: newTag(), caps: { S: 2500 } });
        await assert.rejects(nodes.S.write('big', rnd(5000)), (e) => e.code === 'CAPACITY');
        assert.strictEqual(nodes.S.store.usage().used, 0, '失敗後本機應還原');
        assert.strictEqual(nodes.S.manifests.has('big'), false);
    });

    await run('容量上限：小容量的節點被略過，副本仍放在別人那裡', async () => {
        const { nodes } = await makeCluster(['A', 'B', 'C'], { tag: newTag(), caps: { B: 1024 } });
        const m = await nodes.A.write('f', rnd(3000));
        assert.ok(nodes.B.store.usage().used <= 1024, 'B 超過容量');
        for (const id of m.blocks) {
            const n = ['A', 'B', 'C'].filter((x) => nodes[x].store.has(id)).length;
            assert.ok(n >= 2, '區塊 ' + id.slice(0, 8) + ' 副本不足（' + n + '）');
        }
    });

    await run('路徑穿越被擋：區塊代號、檔名、清單與遠端請求都驗格式', async () => {
        const { net, nodes } = await makeCluster(['A', 'B'], { tag: newTag() });
        const b = rnd(10);
        await assert.rejects(nodes.A.store.put('../../evil', b), (e) => e.code === 'BAD_ID');
        await assert.rejects(nodes.A.store.get('..\\x'), (e) => e.code === 'BAD_ID');
        await assert.rejects(nodes.A.write('../evil', b), (e) => e.code === 'BAD_NAME');
        await assert.rejects(nodes.A.write('a/b', b), (e) => e.code === 'BAD_NAME');
        await assert.rejects(nodes.A.write('..\\x', b), (e) => e.code === 'BAD_NAME');
        await assert.rejects(nodes.A.write('..', b), (e) => e.code === 'BAD_NAME');
        assert.throws(() => M.checkManifest({ name: '..', size: 0, blockSize: 1, blocks: [], owner: 'A', version: 1, redistribute: true }), (e) => e.code === 'BAD_MANIFEST');

        const r1 = await rawAsk(nodes.B, 'A', { k: 'get', id: '../../secret' });
        assert.ok(r1.error && /區塊代號/.test(r1.error), '遠端 get 應被拒絕：' + JSON.stringify(r1));
        const stranger = net.connect('Z');
        const r2 = await rawAsk({ t: stranger }, 'A', { k: 'have', ids: [] });
        assert.ok(r2.error && /不是群組成員/.test(r2.error), '非成員請求應被拒絕');
    });

    await run('不可再散布的檔案不會被複製到別的節點', async () => {
        const { nodes } = await makeCluster(['A', 'B', 'C'], { tag: newTag() });
        const data = rnd(3000);
        const m = await nodes.A.write('secret.bin', data, { redistribute: false });
        assert.strictEqual(nodes.B.store.list().length, 0, 'B 收到了區塊');
        assert.strictEqual(nodes.C.store.list().length, 0, 'C 收到了區塊');
        assert.strictEqual(nodes.B.manifests.has('secret.bin'), false, 'B 收到了清單');
        await nodes.A.rebalance();
        await nodes.B.rebalance();
        assert.strictEqual(nodes.B.store.list().length + nodes.C.store.list().length, 0, '補副本時複製了');
        const r = await rawAsk(nodes.B, 'A', { k: 'get', id: m.blocks[0] });
        assert.ok(r.error && /不可再散布/.test(r.error), '遠端不應能取得：' + JSON.stringify(r));
        await assert.rejects(nodes.B.read('secret.bin'), (e) => e.code === 'NO_FILE');
        assert.deepStrictEqual(Buffer.from(await nodes.A.read('secret.bin')), Buffer.from(data));
    });

    await run('持有者查詢與並行取：同時向多台取不同區塊', async () => {
        const tag = newTag();
        const log = [];
        const { nodes } = await makeCluster(['A', 'B', 'C'], { tag, delayMs: 3, wrap: spy(log) });
        const data = rnd(12 * 1024);
        const m = await nodes.A.write('f', data);
        const loc = await nodes.C.locate('f');
        assert.strictEqual(loc.holders.size, m.blocks.length);
        for (const id of m.blocks) await nodes.C.store.delete(id); // 強迫 C 遠端取
        log.length = 0;
        const got = await nodes.C.read('f');
        assert.deepStrictEqual(Buffer.from(got), Buffer.from(data));
        const targets = new Set(log.filter((x) => x.from === 'C').map((x) => x.to));
        assert.ok(targets.size >= 2, '只向一台取：' + [...targets].join(','));
    });

    await run('檢查點按層分塊存放，只取部分層', async () => {
        const tag = newTag();
        const log = [];
        const { nodes } = await makeCluster(['A', 'B', 'C'], { tag, wrap: spy(log) });
        const layers = { embed: rnd(3000), 'layer.0': rnd(2500), 'layer.1': rnd(2500) };
        await CK.saveCheckpoint(nodes.A, 'run1', layers, {});
        for (const id of nodes.C.store.list()) await nodes.C.store.delete(id);
        const otherIds = new Set();
        for (const f of ['run1#embed', 'run1#layer.0']) for (const b of nodes.C.manifests.get(f).blocks) otherIds.add(b);
        log.length = 0;
        const idx = await CK.loadIndex(nodes.C, 'run1');
        assert.strictEqual(idx.layers.length, 3);
        const got = await CK.loadLayers(nodes.C, 'run1', ['layer.1']);
        assert.deepStrictEqual(Buffer.from(got['layer.1']), Buffer.from(layers['layer.1']));
        assert.strictEqual(Object.keys(got).length, 1);
        const requested = new Set(log.map((x) => x.id));
        for (const id of otherIds) assert.ok(!requested.has(id), '取了不需要的層的區塊');
        await assert.rejects(CK.loadLayers(nodes.C, 'run1', ['nope']), (e) => e.code === 'NO_LAYER');
    });

    await run('新節點加入：addPeer 同步清單後可讀取', async () => {
        const tag = newTag();
        const { net, nodes } = await makeCluster(['A', 'B'], { tag });
        const data = rnd(2500);
        await nodes.A.write('f', data);
        nodes.C = await makeNode(net, 'C', { tag, replicas: 2, blockSize: 1024 });
        nodes.A.members.add('C');
        nodes.B.members.add('C');
        await nodes.C.addPeer('A');
        await nodes.C.addPeer('B');
        assert.deepStrictEqual(Buffer.from(await nodes.C.read('f')), Buffer.from(data));
    });

    const fails = results.filter((x) => !x).length;
    console.log('\n' + (results.length - fails) + '/' + results.length + ' 通過' + (fails ? '（有失敗）' : ''));
    try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* 暫存資料夾清理失敗不影響結果 */ }
    process.exitCode = fails ? 1 : 0;
})();
