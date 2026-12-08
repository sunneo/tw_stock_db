#!/usr/bin/env node
'use strict';
// G2：群組平行訓練的命令列工具（真實訓練實作：studio-lib 的 cpu-py 梯度工作者，PyTorch；合成語料）。
//
// 子命令：
//   single   --steps S --batch B [--size medium] [--out f.json]          單機基準（一台機器，批次 B）
//   coord    --host H --port P --token T --peers 1 --steps S --batch B --sync K [--out f.json]
//                                                                         協調端：等 peers 台節點連上，自己也算一份
//   node     --connect HOST:PORT --token T                                節點：連上協調端，接受訓練工作
//   compare  base.json other.json ...                                     到同一損失的牆鐘時間比較（目標＝base 最後一步的損失）
//   bench    --steps S --batch B --sync K                                 本機 loopback 煙霧測試（會開子行程當節點，含軌跡比對）
//
// 同步方式（寫明選擇與理由）：
//   K = 1：梯度模式（每步同步）。每台算自己那份批次的梯度，協調端依樣本數加權合併（與單機整批相同），由協調端做 AdamW，
//          再把新參數分發下去。這是「間隔 1 對單機」的精確版，可以逐步對單機軌跡。
//   K > 1：區域 SGD（參數平均）。每台用自己的 AdamW 狀態連續跑 K 步（各自批次），然後把參數平均後分發。
//          選它而不選「梯度累加」的理由：梯度累加只是把批次放大、每步仍要等對方，省不了傳輸，也不會讓每台的進度變快；
//          參數平均讓每台 K 步內完全不通訊，通訊次數變成 1/K。代價：K 步內各台參數會漂移，不再等於單機（會在報告中標出）。
//
// 安全：協調端與節點都必須給 --token；節點連上時做一次 HMAC 挑戰（單向：協調端驗證節點）。
//       跨機監聽（--host 不是 127.0.0.1）必須明確給 --host，且 token 至少 16 字元。預設只綁 127.0.0.1。
//       token 不加密傳輸（HMAC 只證明持有者，不保護後續內容）；只在可信的區網使用。
// 限制：邊算邊傳只做到「整個節點算完後一次送出各層」；逐層在反向傳播中送出需要改訓練實作，這裡沒有做。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createMux, WCLASS, STREAM, utf8 } = require('./link_mux.js');
const { listenLoopback, connectLoopback } = require('./link_tcp.js');
const W = require('./reduce_wire.js');
const { createMerger } = require('./reduce_merge.js');
const { createGpuWorker } = require('./reduce_gpu_worker.js');
const { createAdamW } = require('./reduce_optim.js');
const D = require('./reduce_data.js');
const { createCpuPyResource } = require('../studio-lib/host/hetero_cpu_py.js');

const SIZES = {
    tiny: { V: 256, d: 32, L: 1, H: 2, kvH: 1, F: 64, T: 16, qkNorm: true },   // G3 找交叉點用
    small: { V: 256, d: 64, L: 2, H: 4, kvH: 2, F: 128, T: 32, qkNorm: true },
    xl: { V: 256, d: 512, L: 6, H: 8, kvH: 4, F: 1024, T: 128, qkNorm: true },  // G3 找交叉點用（大端）
    medium: { V: 512, d: 128, L: 2, H: 4, kvH: 2, F: 256, T: 64, qkNorm: true },
    large: { V: 256, d: 256, L: 4, H: 4, kvH: 2, F: 512, T: 64, qkNorm: true },
};
const LOOPBACK = '127.0.0.1';
const DATA_SEED = 4242, INIT_SEED = 20261209, CORPUS_M = 4096;
const DEFAULT_LR = 3e-3;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const gpuHandles = [];
process.on('exit', () => {   // 同步殺除 GPU 工作者行程樹（不論正常結束、fail 或節點斷線）
    for (const g of gpuHandles) {
        const pid = g.pid();
        if (pid) try { require('child_process').execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) { /* 已結束 */ }
    }
});

// ── 參數編碼：協定負載 ＝ u32 jsonLen | json | 參數（f32，依 json.names 順序）。線上參數一律 f32，兩端都用 fround 後的值。
// 以整塊 TypedArray 複製（不逐元素 DataView），大模型每步省下可觀的序列化時間。線上格式為小端序；非小端平台直接拒絕。
if (require('os').endianness() !== 'LE') throw new Error('本工具只支援小端序平台（x86／ARM）');
function encodeJob(json, params) {
    const jb = Buffer.from(JSON.stringify(json), 'utf8');
    const nP = json.names.reduce((s, [, n]) => s + n, 0);
    const flat = new Float32Array(nP);
    let k = 0;
    for (const [name, len] of json.names) { flat.set(params[name].subarray(0, len), k); k += len; }
    const body = json.wire === 'q8' ? W.q8Pack(flat) : new Uint8Array(flat.buffer);
    const out = new Uint8Array(4 + jb.length + body.length);
    new DataView(out.buffer).setUint32(0, jb.length, true);
    out.set(jb, 4);
    out.set(body, 4 + jb.length);
    return out;
}
function decodeJob(p) {
    const jl = new DataView(p.buffer, p.byteOffset, p.byteLength).getUint32(0, true);
    const json = JSON.parse(Buffer.from(p.subarray(4, 4 + jl)).toString('utf8'));
    const nP = json.names.reduce((s, [, n]) => s + n, 0);
    // slice 複製成對齊的新緩衝區，之後的 Float32Array 視圖才合法
    const flat = json.wire === 'q8' ? Float32Array.from(W.q8Unpack(p, 4 + jl, nP)) : new Float32Array(p.buffer.slice(p.byteOffset + 4 + jl, p.byteOffset + 4 + jl + nP * 4));
    const params = {};
    let k = 0;
    for (const [name, len] of json.names) { params[name] = Float64Array.from(flat.subarray(k, k + len)); k += len; }
    return { json, params };
}

const fround = (params) => { for (const k of Object.keys(params)) { const a = params[k]; for (let i = 0; i < a.length; i++) a[i] = Math.fround(a[i]); } return params; };
const clone = (params) => { const o = {}; for (const k of Object.keys(params)) o[k] = Float64Array.from(params[k]); return o; };
const hmac = (token, nonce) => crypto.createHmac('sha256', token).update(nonce).digest('hex');

async function makeTrainer(python, cfg, device) {
    const adam = createAdamW({ lr: DEFAULT_LR, wd: 0.01, betas: [0.9, 0.999], eps: 1e-8, clip: 1.0 });
    if (device === 'gpu') {
        // GPU：cudaweb（WebGPU）在隱藏的 Electron 裡算；佈局由 cfg 直接算出（與 Python 佈局逐項相同，見 run_gpu_check）
        const layout = D.layoutOf(cfg);
        const gw = createGpuWorker({ cfg, names: layout, log });
        gpuHandles.push(gw);   // 行程結束（含 fail／斷線）時一定要殺掉隱藏的 Electron 行程樹
        return { impl: gw.impl, layout, adam, device };
    }
    const r = await createCpuPyResource({ id: 'g2', python, cfg, dtype: 'float32', rate: 1 });
    return { impl: r.impl, layout: r.layout, adam, device: 'cpu' };
}

// 區域 SGD：tr 用自己的 AdamW 狀態跑 batches 的每一步；回傳新參數與每步損失
async function localRound(tr, params, batches, lr) {
    const p = clone(params);
    const losses = [];
    let computeMs = 0;
    for (const seqs of batches) {
        const g = await tr.impl.gradient({ params: p, seqs });
        computeMs += g.ms;
        tr.adam.step(p, g.grads, lr);
        fround(p);
        losses.push(g.loss);
    }
    return { params: p, losses, computeMs };
}

function totalTx(muxes) { return muxes.reduce((s, m) => s + m.stats.txBytes, 0); }

// ── 節點（遠端）
async function runNode(o) {
    const [host, portS] = o.connect.split(':');
    const port = Number(portS);
    if (!port || !o.token) throw new Error('節點需要 --connect HOST:PORT 與 --token');
    const transport = await connectLoopback(port, host);
    const mux = createMux({ transport });
    mux.handle(WCLASS.CTRL, (msg) => utf8.toBytes(hmac(o.token, utf8.fromBytes(msg.payload))));
    const trainers = new Map();
    mux.handle(WCLASS.TRAIN, async (msg) => {
        const { json, params } = decodeJob(msg.payload);
        const key = JSON.stringify(json.cfg);
        if (!trainers.has(key)) trainers.set(key, makeTrainer(o.python, json.cfg, o.device || 'cpu'));
        const tr = await trainers.get(key);
        const tx0 = mux.stats.txBytes;
        if (json.op === 'grad') {
            const g = await tr.impl.gradient({ params, seqs: json.seqs });
            const sender = W.createLayerSender({ mux, wclass: WCLASS.TRAIN, rid: msg.rid, slice: json.slice, n: json.n, dtype: json.wire === 'q8' ? 'q8' : 'f32' });
            for (const [name] of json.names) await sender.pushLayer(name, g.grads[name]);
            await sender.finish();
            return utf8.toBytes(JSON.stringify({ ms: g.ms, loss: g.loss, n: g.n, tx: mux.stats.txBytes - tx0, dev: tr.device }));
        }
        if (json.op === 'round') {
            const r = await localRound(tr, params, json.batches, json.lr);
            const sender = W.createLayerSender({ mux, wclass: WCLASS.TRAIN, rid: msg.rid, slice: json.slice, n: 1, dtype: json.wire === 'q8' ? 'q8' : 'f32' });
            for (const [name] of json.names) await sender.pushLayer(name, r.params[name]);
            await sender.finish();
            return utf8.toBytes(JSON.stringify({ ms: r.computeMs, losses: r.losses, tx: mux.stats.txBytes - tx0 }));
        }
        throw new Error('未知的工作：' + json.op);
    });
    log('節點：已連上 ' + o.connect + '，等待工作');
    transport.socket.on('close', () => { log('節點：協調端已斷線，結束'); process.exit(0); });
}

// ── 協調端（含單機：peers=0）
function acceptPeers(o) {
    if (o.peers === 0) return Promise.resolve({ server: null, remotes: [] });   // 單機：不開監聽
    return new Promise((resolve, reject) => {
        const got = [];
        let server = null;
        const timer = setTimeout(() => reject(new Error('等待節點逾時：已驗證 ' + got.length + '/' + o.peers)), o.connectTimeoutMs || 600000);
        listenLoopback((transport) => {
            const mux = createMux({ transport });
            (async () => {
                const nonce = crypto.randomBytes(16).toString('hex');
                let reply = '';
                try { reply = utf8.fromBytes(await mux.request(WCLASS.CTRL, utf8.toBytes(nonce), STREAM.CONTROL)); }
                catch (e) { log('節點連線中斷（驗證）：' + e.message); transport.close(); return; }
                if (reply !== hmac(o.token, nonce)) { log('拒絕連線：token 不符'); transport.close(); return; }
                got.push({ mux, transport });
                log('協調端：節點 ' + got.length + '/' + o.peers + ' 已驗證');
                if (got.length === o.peers) { clearTimeout(timer); resolve({ server, remotes: got }); }
            })();
        }, o.port || 0, o.host || LOOPBACK).then((r) => {
            server = r.server;
            log('協調端：監聽 ' + (o.host || LOOPBACK) + ':' + r.port + '，等待 ' + o.peers + ' 台節點');
            if (o.onListen) o.onListen(r.port);
        }, reject);
    });
}

async function runCoordinator(o) {
    const cfg = o.cfg;
    // 每個工作者的批次（sizes[0]＝協調端，其後依節點順序）；B＝每步總批次，與單機基準相同，所以資料順序與單機一致
    if (o.batches && o.batches.length !== o.peers + 1) throw new Error('--batches 要有 ' + (o.peers + 1) + ' 個數字（協調端＋每個節點各一個）');
    let sizes = o.batches ? o.batches.slice() : new Array(o.peers + 1).fill(o.batch);
    let B = sizes.reduce((a, b) => a + b, 0);
    const local = await makeTrainer(o.python, cfg, o.device || 'cpu');
    const layout = local.layout;
    const names = layout.map((x) => x[0]);
    const seedOff = o.seed || 0;   // 多種子：資料與初始化各加上偏移；0 ＝ 原本的固定種子
    let params = fround(D.initParams(layout, INIT_SEED + seedOff));
    const corpus = D.makeCorpus({ V: cfg.V, T: cfg.T, M: CORPUS_M, seed: DATA_SEED + seedOff });
    const { server, remotes } = await acceptPeers(o);
    const muxes = remotes.map((r) => r.mux);
    let current = null;
    muxes.forEach((m) => W.attachLayerReceiver(m, WCLASS.TRAIN, () => current));

    const points = [];
    const steps = o.steps;
    const workers = o.peers + 1;
    // 暖機（不計入牆鐘）：節點與本機第一次載入工作者（torch 匯入、建模型）要花數秒，不能算進訓練時間
    const remoteDevices = [];
    {
        const warmSeq = [corpus[0]];
        const wr = remotes.map((r) => r.mux.request(WCLASS.TRAIN,
            encodeJob({ op: 'grad', wire: o.wire, cfg, slice: 1, n: 1, seqs: warmSeq, names: layout }, params), STREAM.BULK));
        await local.impl.gradient({ params, seqs: warmSeq });
        for (const b of await Promise.all(wr)) remoteDevices.push(JSON.parse(Buffer.from(b).toString('utf8')).dev);
        // 第二次暖機（GPU 的 shader 編譯、CPU 的快取在第一次之後才穩定）：同時也量各工作者的速度，給自動分配用
        // 量測要在「與實際探針同形狀」的呼叫上做：先暖機兩次（GPU 對新的序列數會重建緩衝，第一次很慢），再取 3 次中位數。
        // 舊版只量一次，GPU 的首次成本被算進去，導致 GPU 分到的批次偏少。
        const probe = corpus.slice(0, 4);
        const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
        const timeWorker = async (call) => { await call(); await call(); const ts = []; for (let i = 0; i < 3; i++) ts.push(await call()); return med(ts); };
        const rate = [];
        rate.push(probe.length / await timeWorker(async () => (await local.impl.gradient({ params, seqs: probe })).ms));
        for (const r of remotes) {
            rate.push(probe.length / await timeWorker(async () => {
                const rb = await r.mux.request(WCLASS.TRAIN, encodeJob({ op: 'grad', wire: o.wire, cfg, slice: 1, n: probe.length, seqs: probe, names: layout }, params), STREAM.BULK);
                return JSON.parse(Buffer.from(rb).toString('utf8')).ms;
            }));
        }
        if (o.autoSplit && workers > 1) {
            const total = sizes.reduce((a, b) => a + b, 0), R = rate.reduce((a, b) => a + b, 0);
            sizes = rate.map((r) => Math.max(1, Math.floor(total * r / R)));
            let left = total - sizes.reduce((a, b) => a + b, 0);
            const order = rate.map((r, i) => i).sort((i, j) => rate[j] - rate[i]);
            for (let k = 0; left > 0; k++, left--) sizes[order[k % order.length]] += 1;
            B = sizes.reduce((a, b) => a + b, 0);
        }
        log('工作者每毫秒序列數（暖機後量測）：' + rate.map((r) => r.toFixed(2)).join(', ') + '；批次分配：' + sizes.join(' + ') + ' ＝ ' + B);
    }
    const offs = []; { let a = 0; for (const x of sizes) { offs.push(a); a += x; } }
    const t0 = performance.now();
    const mode = o.sync <= 1 ? 'grad' : 'round';
    log('協調端：模式 ' + (mode === 'grad' ? '梯度同步（每步）' : '區域 SGD 參數平均（每 ' + o.sync + ' 步）') + '；工作者 ' + workers + ' 台；每台批次 ' + o.batch + '；模型參數 ' + D.paramCount(layout));

    if (mode === 'grad') {
        for (let s = 0; s < steps; s++) {
            const batch = D.batchAt(corpus, s, B);
            const shards = [];
            for (let w = 0; w < workers; w++) shards.push(batch.slice(offs[w], offs[w] + sizes[w]));
            current = createMerger({ slices: shards.map((sh, w) => ({ slice: w, n: sh.length })), names });
            const tx0 = totalTx(muxes);
            const tS = performance.now();
            const remoteP = remotes.map((r, i) => r.mux.request(WCLASS.TRAIN,
                encodeJob({ op: 'grad', wire: o.wire, cfg, slice: i + 1, n: shards[i + 1].length, seqs: shards[i + 1], names: layout }, params), STREAM.BULK));
            const lg = await local.impl.gradient({ params, seqs: shards[0] });
            for (const nm of names) current.pushLayer(0, nm, lg.grads[nm]);
            const infos = (await Promise.all(remoteP)).map((b) => JSON.parse(Buffer.from(b).toString('utf8')));
            const merged = await current.whenComplete();
            const tA = performance.now();
            local.adam.step(params, merged.grads, o.lr);
            fround(params);
            const adamMs = performance.now() - tA;
            const wall = performance.now() - tS;
            const compute = Math.max(lg.ms, ...infos.map((i) => i.ms));
            const loss = (lg.loss * shards[0].length + infos.reduce((a, i) => a + i.loss * i.n, 0)) / B;
            const bytes = (totalTx(muxes) - tx0) + infos.reduce((a, i) => a + i.tx, 0);
            points.push({ step: s + 1, loss, wallMs: performance.now() - t0, stepMs: wall, computeMs: compute, adamMs, bytes, workerMs: [lg.ms].concat(infos.map((i) => i.ms)) });
            if (s === 0 || (s + 1) % 5 === 0 || s + 1 === steps) log(`step ${s + 1}/${steps} loss ${loss.toFixed(5)} 步時 ${wall.toFixed(0)} ms（計算 ${compute.toFixed(0)}，更新 ${adamMs.toFixed(0)}）傳輸 ${bytes} B`);
        }
    } else {
        for (let r0 = 0; r0 < steps; r0 += o.sync) {
            const K = Math.min(o.sync, steps - r0);
            const perWorker = [];
            for (let w = 0; w < workers; w++) {
                const bs = [];
                for (let j = 0; j < K; j++) bs.push(D.batchAt(corpus, r0 + j, B).slice(offs[w], offs[w] + sizes[w]));
                perWorker.push(bs);
            }
            current = createMerger({ slices: perWorker.map((_, w) => ({ slice: w, n: 1 })), names });
            const tx0 = totalTx(muxes);
            const tR = performance.now();
            const remoteP = remotes.map((rm, i) => rm.mux.request(WCLASS.TRAIN,
                encodeJob({ op: "round", wire: o.wire, cfg, lr: o.lr, slice: i + 1, n: 1, batches: perWorker[i + 1], names: layout }, params), STREAM.BULK));
            const lr0 = await localRound(local, params, perWorker[0], o.lr);
            for (const nm of names) current.pushLayer(0, nm, lr0.params[nm]);
            const infos = (await Promise.all(remoteP)).map((b) => JSON.parse(Buffer.from(b).toString('utf8')));
            const merged = await current.whenComplete();
            params = fround(merged.grads);                                  // 平均後的參數（權重 1/工作者數）
            const wall = performance.now() - tR;
            const compute = Math.max(lr0.computeMs, ...infos.map((i) => i.ms));
            const bytes = (totalTx(muxes) - tx0) + infos.reduce((a, i) => a + i.tx, 0);
            for (let j = 0; j < K; j++) {
                const loss = (lr0.losses[j] + infos.reduce((a, i) => a + i.losses[j], 0)) / workers;
                points.push({ step: r0 + j + 1, loss, wallMs: performance.now() - t0, stepMs: wall / K, computeMs: compute / K, adamMs: 0, bytes: bytes / K, roundEnd: j === K - 1, workerMs: [lr0.computeMs].concat(infos.map((i) => i.ms)).map((x) => x / K) });
            }
            const lastLoss = points[points.length - 1].loss;
            log(`第 ${r0 + 1}–${r0 + K} 步（一輪）末損失 ${lastLoss.toFixed(5)}；一輪 ${wall.toFixed(0)} ms（計算 ${compute.toFixed(0)}）傳輸 ${bytes} B`);
        }
    }

    const wallMs = performance.now() - t0;
    // 計算利用率：所有工作者實際計算的毫秒加總，除以「工作者數 × 步時加總」。
    // 1.0 ＝ 所有工作者每一刻都在算；低代表有人在等（同步、傳輸、更新）。
    const sumWorkerMs = points.reduce((a, p) => a + p.workerMs.reduce((x, y) => x + y, 0), 0);
    const sumStepMs = points.reduce((a, p) => a + p.stepMs, 0);
    const totals = {
        wallMs,
        computeMs: points.reduce((a, p) => a + p.computeMs, 0),   // 關鍵路徑上的計算（每步取最慢的工作者）
        bytes: points.reduce((a, p) => a + p.bytes, 0),
        sumWorkerComputeMs: sumWorkerMs,                          // 所有工作者計算量加總
        computeUtil: sumWorkerMs / (workers * sumStepMs),
        seqPerSec: (B * steps) / (wallMs / 1000),                 // 端到端吞吐（序列／秒）
    };
    const out = {
        label: o.label, role: o.peers === 0 ? 'single' : 'group', mode, meta: {
            size: o.sizeName, cfg, batchPerWorker: sizes.join(','), workers, sync: o.sync, steps, paramCount: D.paramCount(layout), lr: o.lr,
            devices: [local.device].concat(remoteDevices), autoSplit: !!o.autoSplit, wire: o.wire || 'f32',
            dataSeed: DATA_SEED, initSeed: INIT_SEED, host: o.host || LOOPBACK, python: o.python,
        },
        totals, points,
    };
    if (o.out) fs.writeFileSync(o.out, JSON.stringify(out, null, 1));
    log(`完成：牆鐘 ${(wallMs / 1000).toFixed(2)} s；最後損失 ${points[points.length - 1].loss.toFixed(5)}`);
    for (const r of remotes) r.transport.close();
    local.impl.close();
    if (server) server.close();
    return out;
}

// ── 比較：到同一損失的牆鐘時間（目標＝base 最後一步的損失）
// 每批損失有雜訊，判斷「到達」用尾端 W 步平均（W＝5，不足時取已有的）；目標也用同樣的平滑值
const SMOOTH_W = 5;
function smoothLoss(points) {
    return points.map((p, i) => {
        const lo = Math.max(0, i - SMOOTH_W + 1);
        let s = 0;
        for (let j = lo; j <= i; j++) s += points[j].loss;
        return Object.assign({}, p, { sloss: s / (i - lo + 1) });
    });
}
function timeToTarget(points, target) {
    const p = smoothLoss(points).find((x) => x.sloss <= target);
    return p ? { step: p.step, wallMs: p.wallMs } : null;
}
function compare(files) {
    const runs = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    const base = runs[0];
    const target = smoothLoss(base.points).slice(-1)[0].sloss;
    const rows = [];
    for (const r of runs) {
        const t = timeToTarget(r.points, target);
        const avgCompute = r.points.reduce((a, p) => a + p.computeMs, 0) / r.points.length;
        const bytes = r.points.reduce((a, p) => a + p.bytes, 0);
        // 傳輸秒（估）：每步牆鐘 − 計算（關鍵路徑）− 更新；含序列化、網路、等待
        const commSec = r.points.reduce((a, p) => a + Math.max(0, p.stepMs - p.computeMs - p.adamMs), 0) / 1000;
        rows.push({ label: r.label, workers: r.meta.workers, batch: r.meta.batchPerWorker, sync: r.meta.sync, steps: r.meta.steps,
            tStep: t, avgCompute, bytes, commSec, wall: r.totals.wallMs, final: r.points[r.points.length - 1].loss });
    }
    console.log('目標損失（base 最後 ' + SMOOTH_W + ' 步平均）＝ ' + target.toFixed(5) + '（base：' + base.label + '）');
    for (const r of rows) {
        const tt = r.tStep ? (r.tStep.wallMs / 1000).toFixed(2) + ' s（第 ' + r.tStep.step + ' 步）' : '未達';
        console.log(`- ${r.label}：工作者 ${r.workers}、每台批次 ${r.batch}、同步間隔 ${r.sync}；到目標 ${tt}；每步計算均值 ${(r.avgCompute / 1000).toFixed(3)} s；傳輸 ${r.bytes} B（傳輸秒估 ${r.commSec.toFixed(2)} s）；最後損失 ${r.final.toFixed(5)}`);
    }
    for (const r of rows.slice(1)) {
        if (!r.tStep) console.log(`  ${r.label}：未達目標損失（步數 ${r.steps} 內）`);
        else if (r.tStep.wallMs >= rows[0].tStep.wallMs) console.log(`  ${r.label}：這個群組不會更快（到目標 ${(r.tStep.wallMs / 1000).toFixed(2)} s ≥ 基準 ${(rows[0].tStep.wallMs / 1000).toFixed(2)} s）`);
        else console.log(`  ${r.label}：比基準快 ${(rows[0].tStep.wallMs / r.tStep.wallMs).toFixed(2)} 倍（到目標）`);
    }
    return rows;
}

// ── 本機煙霧測試：兩個行程（協調端＋子行程節點）＋單機基準，並做軌跡比對（間隔 1 對單機整批）
async function bench(o) {
    const token = crypto.randomBytes(16).toString('hex');
    const cfg = SIZES[o.sizeName];
    const dir = o.outDir || path.join(process.cwd(), 'run-group-out');
    fs.mkdirSync(dir, { recursive: true });
    const runCfg = (extra) => Object.assign({ cfg, sizeName: o.sizeName, python: o.python, steps: o.steps, lr: o.lr, token, host: LOOPBACK, connectTimeoutMs: 120000 }, extra);
    const spawnNode = (port) => spawn(process.execPath, [__filename, 'node', '--connect', LOOPBACK + ':' + port, '--token', token, '--python', o.python],
        { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });

    const results = {};
    results.single_b = await runCoordinator(runCfg({ peers: 0, batch: o.batch, sync: 1, label: '單機（批次 ' + o.batch + '）', out: path.join(dir, 'single_b.json') }));
    results.single_2b = await runCoordinator(runCfg({ peers: 0, batch: 2 * o.batch, sync: 1, label: '單機（批次 ' + 2 * o.batch + '，對照）', out: path.join(dir, 'single_2b.json') }));
    for (const sync of [1, o.sync]) {
        const key = 'group_k' + sync;
        if (key in results) continue;
        let child = null;
        results[key] = await runCoordinator(runCfg({ peers: 1, batch: o.batch, sync, label: '兩台（協調端＋1 節點，間隔 ' + sync + '）',
            out: path.join(dir, key + '.json'), onListen: (port) => { child = spawnNode(port); } })).finally(() => { if (child) try { child.kill(); } catch (e) { /* 忽略 */ } });
    }

    // 軌跡比對：間隔 1 的群組 vs 單機整批（2b）。損失應該逐步一致（f32 誤差）
    const a = results.group_k1.points, b = results.single_2b.points;
    let maxRel = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) maxRel = Math.max(maxRel, Math.abs(a[i].loss - b[i].loss) / Math.max(1e-12, Math.abs(b[i].loss)));
    const first = a[0].loss, last = a[a.length - 1].loss;
    console.log('');
    console.log(`軌跡比對（${a.length} 步，間隔 1 的兩台 vs 單機整批 ${2 * o.batch}）：逐步損失最大相對誤差 ${maxRel.toExponential(3)}（門檻 1e-4）；損失 ${first.toFixed(4)} → ${last.toFixed(4)}`);
    console.log(maxRel <= 1e-4 ? 'TRAJECTORY PASS' : 'TRAJECTORY FAIL');
    console.log('');
    compare([path.join(dir, 'single_b.json'), path.join(dir, 'group_k1.json'), path.join(dir, 'group_k' + o.sync + '.json')]);
}

// ── CLI
function parseArgs(argv) {
    const pos = [], kv = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]; kv[k] = (v === undefined || v.startsWith('--')) ? true : (i++, v); }
        else pos.push(a);
    }
    return { cmd: pos[0], pos: pos.slice(1), kv };
}

function main() {
    const { cmd, pos, kv } = parseArgs(process.argv.slice(2));
    const num = (k, d) => (kv[k] === undefined ? d : Number(kv[k]));
    const python = kv.python || process.env.FA_PYTHON || 'python';
    const sizeName = kv.size || "large";
    if (!SIZES[sizeName]) throw new Error('未知的 --size：' + sizeName + '（small／medium／large）');
    const device = kv.device || 'cpu';
    if (device !== 'cpu' && device !== 'gpu') throw new Error('未知的 --device：' + device + '（cpu／gpu）');
    const batches = kv.batches ? String(kv.batches).split(',').map(Number) : null;
    if (batches && batches.some((x) => !(x >= 1))) throw new Error('--batches 必須是逗號分隔的正整數，例如 --batches 6,2');
    const common = { python, sizeName, cfg: SIZES[sizeName], steps: num("steps", 50), batch: num("batch", 4), sync: num("sync", 4), lr: num("lr", DEFAULT_LR), seed: num("seed", 0), device, batches, autoSplit: !!kv['auto-split'], wire: kv.wire || 'f32' };
    if (common.wire !== 'f32' && common.wire !== 'q8') throw new Error('未知的 --wire：' + common.wire + '（f32／q8）');

    if (cmd === 'node') return runNode({ connect: kv.connect, token: kv.token, python, device }).catch(fail);
    if (cmd === 'compare') { if (pos.length < 2) throw new Error('用法：compare base.json other.json ...'); compare(pos); return; }
    if (cmd === 'bench') return bench(Object.assign({}, common, { outDir: kv['out-dir'] })).catch(fail);
    if (cmd === 'single' || cmd === 'coord') {
        const host = kv.host || LOOPBACK;
        const token = kv.token || (cmd === 'single' ? crypto.randomBytes(8).toString('hex') : '');
        if (cmd === 'coord') {
            if (!kv.token) throw new Error('協調端必須給 --token（與節點相同）');
            if (host !== LOOPBACK && (!kv.host || kv.token.length < 16)) throw new Error('跨機監聽需要 --host 明確指定，且 --token 至少 16 字元');
        }
        const peers = cmd === 'single' ? 0 : num('peers', 1);
        const label = kv.label || (peers === 0 ? '單機' : '群組協調端');
        return runCoordinator(Object.assign({}, common, { peers, host, port: num('port', 0), token, label, out: kv.out, connectTimeoutMs: num('timeout', 600) * 1000 }))
            .catch(fail);
    }
    console.log('用法：run_group.js single|coord|node|compare|bench（見檔案開頭）');
    process.exit(2);
}

function fail(e) { console.error('錯誤：' + (e && e.message ? e.message : e)); process.exit(1); }

if (require.main === module) { try { main(); } catch (e) { fail(e); } }
module.exports = { encodeJob, decodeJob, timeToTarget, SIZES };
