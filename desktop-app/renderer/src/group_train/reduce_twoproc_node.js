'use strict';
// 兩行程 S1 的子節點（G1）：連上協調端的 127.0.0.1 連線，接收「一個切片的梯度工作」，
// 用既有的真實實作（studio-lib 的 cpu-py 梯度工作者，PyTorch）算梯度，再把分層梯度用 reduce_wire 送回去。
// 用法（由 reduce_twoproc_test.js 啟動）：node reduce_twoproc_node.js <port> <python>
//
// 請求負載（小端序）：u32 jsonLen | json | 參數（Float64，依 json.names 順序連續）
//   json = { dtype: 'float64'|'float32'（Python 工作者的計算精度）, wire: 'f64'|'f32'（線上格式）,
//            cfg, seqs, slice, n, names: [[名稱, 長度], ...] }
// 回應（RES）：JSON { ms, loss, n, txBytes }（txBytes ＝ 本節點連線的實際傳輸位元組，含表頭）
const path = require('path');
const { connectLoopback } = require('./link_tcp.js');
const { createMux, WCLASS } = require('./link_mux.js');
const W = require('./reduce_wire.js');
const { createCpuPyResource } = require(path.join(__dirname, '..', 'studio-lib', 'host', 'hetero_cpu_py.js'));

const port = Number(process.argv[2]);
const python = process.argv[3];
if (!port || !python) { console.error('用法：node reduce_twoproc_node.js <port> <python>'); process.exit(2); }

const workers = new Map();   // dtype → Promise<impl>
function workerFor(dtype, cfg) {
    if (!workers.has(dtype)) workers.set(dtype, createCpuPyResource({ id: 'node-' + dtype, python, cfg, dtype, rate: 1 }).then((r) => r.impl));
    return workers.get(dtype);
}

function decodeReq(p) {
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
    const jl = dv.getUint32(0, true);
    const json = JSON.parse(Buffer.from(p.subarray(4, 4 + jl)).toString('utf8'));
    let o = 4 + jl;
    const params = {};
    for (const [name, len] of json.names) {
        const a = new Float64Array(len);
        for (let i = 0; i < len; i++) a[i] = dv.getFloat64(o + i * 8, true);
        params[name] = a;
        o += len * 8;
    }
    return { json, params };
}

connectLoopback(port).then((transport) => {
    const mux = createMux({ transport });
    transport.socket.on('close', () => { for (const w of workers.values()) w.then((i) => i.close()).catch(() => {}); process.exit(0); });
    mux.handle(WCLASS.TRAIN, async (msg) => {
        const { json, params } = decodeReq(msg.payload);
        const tx0 = mux.stats.txBytes;
        const impl = await workerFor(json.dtype, json.cfg);
        const t0 = Date.now();
        const out = await impl.gradient({ params, seqs: json.seqs });
        const ms = Date.now() - t0;
        const sender = W.createLayerSender({ mux, wclass: WCLASS.TRAIN, rid: msg.rid, slice: json.slice, n: json.n, dtype: json.wire });
        for (const [name] of json.names) await sender.pushLayer(name, out.grads[name]);
        await sender.finish();
        // txBytes ＝ 本次請求的梯度回傳位元組（差值，不是行程累計）
        return mux.utf8.toBytes(JSON.stringify({ ms, loss: out.loss, n: out.n, txBytes: mux.stats.txBytes - tx0 }));
    });
}).catch((e) => { console.error('子節點連線失敗：' + e.message); process.exit(1); });
