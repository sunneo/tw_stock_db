/* 切片池接上 DFS 節點（G3）。
 *  - 協調者（coordinator）：servePool(node, pool) 把池子掛到 node 的擴充訊息上：pool.claim、pool.complete。
 *    工作者 id 一律取自傳輸層的來源（from），不信訊息內容。
 *  - 工作者：runWorker({ node, coord, process }) 反覆 claim → 讀切片（DFS，優先本機／就近持有者）→ process → complete，
 *    直到池子沒有待辦為止。
 *  - createDataset(node, prefix, shardBytesList, samplesList)：把切片寫進 DFS（每片一個檔），回傳切片清單給 Pool。
 *  - holdersForShards(node, shards)：查每片的區塊在哪些節點，餵給 Pool 做「派給持有者」。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dfs_util.js'));
    else root.FaPoolRpc = factory(root.FaDfsUtil);
})(typeof self !== 'undefined' ? self : this, function (U) {
    'use strict';

    function servePool(node, pool) {
        node.handle('pool.claim', (from) => pool.claim(from));
        node.handle('pool.complete', (from, msg) => pool.complete(from, msg.seq, msg.token, msg.result));
    }

    async function createDataset(node, prefix, shardBytes, samples) {
        if (!U.isValidName(prefix)) throw new U.DfsError('BAD_NAME', '資料集名稱不合法');
        const shards = [];
        for (let i = 0; i < shardBytes.length; i++) {
            const name = prefix + '.shard-' + String(i).padStart(6, '0'); // 檔名不可含 /
            await node.write(name, shardBytes[i]);
            shards.push({ seq: i, name, samples: samples[i] });
        }
        return shards;
    }

    async function holdersForShards(node, shards) {
        const out = new Map();
        for (const s of shards) {
            const loc = await node.locate(s.name);
            const all = new Set();
            for (const set of loc.holders.values()) for (const n of set) all.add(n);
            out.set(s.seq, all);
        }
        return out;
    }

    // 工作者迴圈。process(bytes, shard) → 可 JSON 序列化的結果。回傳這個工作者完成的片數。
    async function runWorker(opts) {
        const { node, coord, process } = opts;
        let done = 0;
        for (;;) {
            const r = await node.request(coord, 'pool.claim', {});
            const shard = r.value;
            if (!shard) break;
            const bytes = await node.read(shard.name);
            const result = await process(bytes, shard);
            await node.request(coord, 'pool.complete', { seq: shard.seq, token: shard.token, result });
            done++;
        }
        return done;
    }

    return { servePool, createDataset, holdersForShards, runWorker };
});
