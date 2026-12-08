/* dfs_link_test.js 用的子行程：一台群組節點（代號 B），經 127.0.0.1 TCP 連到父行程（A）。
 * 只由 dfs_link_test.js 以 fork 啟動；參數：<埠> <本機代號> <資料夾>。父行程用 IPC 下指令。 */
'use strict';
const path = require('path');
const crypto = require('crypto');
const Tcp = require('./link_tcp.js');
const MX = require('./link_mux.js');
const L = require('./dfs_link.js');
const S = require('./dfs_store.js');
const N = require('./dfs_node.js');
const U = require('./dfs_util.js');

const [port, selfId, dir] = [Number(process.argv[2]), process.argv[3], process.argv[4]];

(async () => {
    const store = await new S.BlockStore({ dir: path.join(dir, 'store'), capacityBytes: 256 * 1024 * 1024 }).open();
    const link = L.createDfsLink({ selfId });
    const node = new N.DfsNode({ transport: link.transport, store, replicas: 2, blockSize: 64 * 1024, requestTimeoutMs: 20000 });
    const mux = MX.createMux({ transport: await Tcp.connectLoopback(port) });
    await L.connectPeer(mux, link, selfId, (peer) => node.members.add(peer));
    await node.addPeer(String(process.argv[5] || 'A'));
    process.send({ ready: true, selfId });

    process.on('message', async (m) => {
        try {
            if (m.cmd === 'read') {
                const bytes = await node.read(m.name);
                process.send({ id: m.id, ok: true, sha: await U.sha256Hex(bytes), size: bytes.length });
            } else if (m.cmd === 'write') {
                const bytes = new Uint8Array(crypto.randomBytes(m.size));
                const mf = await node.write(m.name, bytes);
                process.send({ id: m.id, ok: true, sha: await U.sha256Hex(bytes), blocks: mf.blocks });
            } else if (m.cmd === 'holds') {
                process.send({ id: m.id, ok: true, have: m.ids.filter((x) => store.has(x)).length, total: m.ids.length, mux: { txBytes: mux.stats.txBytes, rxBytes: mux.stats.rxBytes } });
            } else if (m.cmd === 'exit') {
                mux.close();
                process.exit(0);
            }
        } catch (e) {
            process.send({ id: m.id, ok: false, error: String((e && e.message) || e) });
        }
    });
})().catch((e) => {
    process.send({ ready: false, error: String((e && e.stack) || e) });
    process.exit(1);
});
