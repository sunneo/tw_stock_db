'use strict';
// G1 驗收：同機兩個行程 對 單機（P8 S1）。
//   協調端（本檔）＋ 兩個子行程（reduce_twoproc_node.js），子行程之間不直接連線，全部經 127.0.0.1 TCP 與協調端通訊。
//   每個子行程拿一半批次（各 1 個序列），用既有的真實實作（studio-lib 的 cpu-py 工作者，PyTorch）算梯度，
//   分層送回；協調端用 reduce_merge 合併。對照：單機同一個真實工作者一次算整批（2 個序列）。
//   fixture ＝ studio-lib/fixtures/full_param_parity_gqa_qkn_f64.json（與 hetero_parity.test.js 同一份）。
// 門檻（事前定好，不事後調；沿用 hetero_parity.test.js 的 (a)）：
//   A. Python fp64 ＋ 線上 f64：逐名稱相對誤差（max|差| ÷ max|參考|）≤ 1e-9
//   B. Python fp32 ＋ 線上 f32：逐名稱相對誤差 ≤ 1e-5（與參考同為 fp32 工作者）
// 用法：node renderer/src/group_train/reduce_twoproc_test.js [python 路徑]（預設 python，或環境變數 FA_PYTHON）
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { listenLoopback } = require('./link_tcp.js');
const { createMux, WCLASS, STREAM } = require('./link_mux.js');
const { createMerger } = require('./reduce_merge.js');
const W = require('./reduce_wire.js');
const { createCpuPyResource } = require('../studio-lib/host/hetero_cpu_py.js');

const PY = process.argv[2] || process.env.FA_PYTHON || 'python';
const SL = path.join(__dirname, '..', 'studio-lib');
const fx = JSON.parse(fs.readFileSync(path.join(SL, 'fixtures', 'full_param_parity_gqa_qkn_f64.json'), 'utf8'));
const KEYS = ['n1', 'n2', 'Wq', 'Wk', 'Wv', 'Wo', 'qn', 'kn', 'Wg', 'Wu', 'Wd'];

let ok = 0, bad = 0;
const check = (name, cond, detail) => {
    if (cond) { ok++; console.log('ok   ' + name); }
    else { bad++; console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 300))); }
};

function initParams() {
    const p = { emb: Float64Array.from(fx.init.emb), nf: Float64Array.from(fx.init.nf) };
    fx.init.layers.forEach((Lw, l) => KEYS.forEach((k) => { p['L' + l + '.' + k] = Float64Array.from(Lw[k]); }));
    return p;
}

// 請求負載：u32 jsonLen | json | 參數（Float64，依 names 順序）
function encodeReq(json, params) {
    const jb = Buffer.from(JSON.stringify(json), 'utf8');
    const total = 4 + jb.length + json.names.reduce((s, [, len]) => s + len * 8, 0);
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, jb.length, true);
    out.set(jb, 4);
    let o = 4 + jb.length;
    for (const [name, len] of json.names) {
        const a = params[name];
        for (let i = 0; i < len; i++) { dv.setFloat64(o, a[i], true); o += 8; }
    }
    return out;
}

function relErrs(a, b) {
    const out = {};
    for (const k of Object.keys(b)) {
        let m = 0, s = 0;
        for (let i = 0; i < b[k].length; i++) { s = Math.max(s, Math.abs(b[k][i])); m = Math.max(m, Math.abs(a[k][i] - b[k][i])); }
        out[k] = s > 0 ? m / s : m;
    }
    return out;
}
const worst = (e) => Object.keys(e).reduce((w, k) => Math.max(w, e[k]), 0);

function spawnChild(port) {
    const child = spawn(process.execPath, [path.join(__dirname, 'reduce_twoproc_node.js'), String(port), PY], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stderrBuf = '';
    child.stderr.on('data', (d) => { child.stderrBuf = (child.stderrBuf + d).slice(-2000); });
    return child;
}

async function main() {
    const batch = [fx.batches[0], fx.batches[1]];   // 與 hetero_parity.test.js 的 batchFor(0, 2) 相同
    const params = initParams();
    const names = Object.keys(params);

    // 單機參考：同一個真實工作者一次算整批（2 個序列）
    const refW = {};
    for (const dtype of ['float64', 'float32']) {
        const r = await createCpuPyResource({ id: 'ref-' + dtype, python: PY, cfg: fx.cfg, dtype, rate: 1 });
        refW[dtype] = { impl: r.impl, ref: await r.impl.gradient({ params, seqs: batch }) };
        // 陰性對照：換一個批次（兩個序列都是 batch[0]）算出的梯度，必須與參考明顯不同，證明比對有鑑別力
        refW[dtype].alt = await r.impl.gradient({ params, seqs: [batch[0], batch[0]] });
    }
    check('陰性對照：不同批次的梯度與參考差異明顯（相對誤差 > 1e-6）',
        worst(relErrs(refW.float64.alt.grads, refW.float64.ref.grads)) > 1e-6,
        { worst: worst(relErrs(refW.float64.alt.grads, refW.float64.ref.grads)) });

    // 兩個子行程經 127.0.0.1 連上協調端
    const conns = [];
    let notify = null;
    const connected = new Promise((res) => { notify = res; });
    const { server, port } = await listenLoopback((t) => { conns.push(t); if (conns.length === 2) notify(); });
    const children = [spawnChild(port), spawnChild(port)];
    const killAll = () => children.forEach((c) => { try { c.kill(); } catch (e) { /* 忽略 */ } });
    try {
        await Promise.race([connected, new Promise((_, rej) => setTimeout(() => rej(new Error('子行程未連上：' + children.map((c) => c.stderrBuf).join(' | '))), 30000))]);
        const muxes = conns.map((t) => createMux({ transport: t }));
        let current = null;                                  // 目前這一步的合併器
        muxes.forEach((m) => W.attachLayerReceiver(m, WCLASS.TRAIN, () => current));

        const scenarios = [
            { label: 'A（Python fp64、線上 f64）', dtype: 'float64', wire: 'f64', gate: 1e-9, refKey: 'float64' },
            { label: 'B（Python fp32、線上 f32）', dtype: 'float32', wire: 'f32', gate: 1e-5, refKey: 'float32' },
        ];
        const report = [];
        for (const sc of scenarios) {
            const ref = refW[sc.refKey].ref;
            const slices = [{ slice: 0, n: 1 }, { slice: 1, n: 1 }];
            current = createMerger({ slices, names });
            const txBefore = muxes.map((m) => m.stats.txBytes);
            const t0 = Date.now();
            const rs = await Promise.all(muxes.map((m, i) => m.request(WCLASS.TRAIN,
                encodeReq({ dtype: sc.dtype, wire: sc.wire, cfg: fx.cfg, seqs: [batch[i]], slice: i, n: 1,
                    names: names.map((k) => [k, params[k].length]) }, params), STREAM.BULK)));
            const info = rs.map((b) => JSON.parse(Buffer.from(b).toString('utf8')));
            const merged = await current.whenComplete();
            const wall = Date.now() - t0;
            const e = relErrs(merged.grads, ref.grads);
            const w = worst(e);
            // 陽性對照：合併結果不能是零（否則誤差為零也不代表對）
            const normRef = Math.sqrt(names.reduce((s, k) => s + ref.grads[k].reduce((a, v) => a + v * v, 0), 0));
            check('S1 ' + sc.label + '：參考梯度範數非零（陽性對照）', normRef > 0, { normRef });
            check('S1 ' + sc.label + '：兩行程合併 vs 單機整批，逐名稱相對誤差 ≤ ' + sc.gate.toExponential(0) + '（最差 ' + w.toExponential(3) + '）', w <= sc.gate,
                { worst: w, name: Object.keys(e).sort((x, y) => e[y] - e[x])[0] });
            // 損失也要對（兩行程各自的平均損失依序列數加權 ＝ 整批損失）
            const lossTwo = (info[0].loss * info[0].n + info[1].loss * info[1].n) / (info[0].n + info[1].n);
            check('S1 ' + sc.label + '：加權損失 vs 單機整批（相對誤差 ≤ ' + sc.gate.toExponential(0) + '）',
                Math.abs(lossTwo - ref.loss) <= sc.gate * Math.max(1, Math.abs(ref.loss)), { lossTwo, single: ref.loss });
            const txChildren = info.reduce((s, x) => s + x.txBytes, 0);          // 子行程本次請求的梯度回傳（不含 RES 本身）
            const txCoord = muxes.reduce((s, m, i) => s + m.stats.txBytes - txBefore[i], 0);   // 協調端本次下發
            report.push({ label: sc.label, worst: w, wall, txChildren, txCoord, paramBytes: names.reduce((s, k) => s + params[k].length * 8, 0) * 2 });
        }
        console.log('');
        for (const r of report) {
            console.log('     ' + r.label + '：最差相對誤差 ' + r.worst.toExponential(3) + '；子行程梯度回傳（線上實際位元組，含表頭，兩節點合計）' + r.txChildren
                + '；協調端下發（參數＋請求，含表頭，兩節點合計）' + r.txCoord + '；參數本體（兩節點合計，f64）' + r.paramBytes
                + ' 位元組；牆鐘 ' + r.wall + ' ms（含子行程內工作者啟動與 torch 載入，未量速度）');
        }
    } finally {
        killAll();
        server.close();
        for (const w of Object.values(refW)) { try { w.impl.close(); } catch (e) { /* 忽略 */ } }
    }
}

main().then(() => {
    console.log(`\n${bad === 0 ? 'PASS' : 'FAIL'} reduce_twoproc_test：${ok} 項通過，${bad} 項失敗`);
    process.exit(bad === 0 ? 0 : 1);
}).catch((e) => { console.error('未預期的錯誤：' + (e && e.stack ? e.stack : e)); process.exit(1); });
