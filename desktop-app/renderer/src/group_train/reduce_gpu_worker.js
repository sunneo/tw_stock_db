'use strict';
// G3：GPU 梯度工作者（Node 端配接器）。與 hetero_cpu_py.js 的 createCpuPyResource 相同介面：impl.gradient({params, seqs}) → {loss, n, grads, ms, computeMs}。
// 實作：啟動一個隱藏的 Electron（reduce_gpu_electron.js，暫存 userData），本機 HTTP（127.0.0.1、隨機埠、隨機 token）
// 把工作交給渲染程序，渲染程序用 cudaweb（WebGPU）算平均梯度後送回。
// 關閉：taskkill /T /F 整棵行程樹（Electron 會開 GPU／渲染子行程，只殺主行程會留下孤兒）。
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const ELECTRON_MAIN = path.join(__dirname, 'reduce_gpu_electron.js');
const APP = path.resolve(__dirname, '..', '..', '..');
const EXE = path.join(APP, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');

function encodeGpuJob(cfg, names, params, seqs) {
    const hb = Buffer.from(JSON.stringify({ cfg, names, seqs }), 'utf8');
    const nP = names.reduce((s, [, n]) => s + n, 0);
    const flat = new Float32Array(nP);
    let k = 0;
    for (const [name, len] of names) { flat.set(params[name].subarray(0, len), k); k += len; }
    const out = new Uint8Array(4 + hb.length + nP * 4);
    new DataView(out.buffer).setUint32(0, hb.length, true);
    out.set(hb, 4);
    out.set(new Uint8Array(flat.buffer), 4 + hb.length);
    return out;
}

function createGpuWorker(opts) {
    const o = Object.assign({ log: () => {}, userData: null }, opts || {});
    if (!fs.existsSync(EXE)) throw new Error('找不到 Electron：' + EXE);
    const token = crypto.randomBytes(16).toString('hex');
    const queue = [];
    let poll = null, current = null, dead = null, closed = false;
    const ud = o.userData || fs.mkdtempSync(path.join(os.tmpdir(), 'fa-gpu-worker-'));
    const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-token', 'access-control-allow-methods': 'GET,POST,OPTIONS' };

    function fail(err) {
        dead = err;
        if (current) { current.reject(err); current = null; }
        while (queue.length) queue.shift().reject(err);
        if (poll) { poll.writeHead(410, CORS); poll.end(); poll = null; }
    }
    function flush() {
        if (!poll || queue.length === 0) return;
        current = queue.shift();
        current.tSent = performance.now();   // 量 IPC 用：工作要送出的時刻
        poll.writeHead(200, Object.assign({ 'content-type': 'application/octet-stream' }, CORS));
        poll.end(Buffer.from(current.body.buffer, current.body.byteOffset, current.body.byteLength));
        poll = null;
    }
    const readBody = (req) => new Promise((res, rej) => { const cs = []; req.on('data', (c) => cs.push(c)); req.on('end', () => res(Buffer.concat(cs))); req.on('error', rej); });

    const server = http.createServer(async (req, res) => {
        if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
        if (req.headers['x-token'] !== token) { res.writeHead(403, CORS); res.end(); return; }
        if (req.method === 'GET' && req.url === '/job') {
            if (dead) { res.writeHead(410, CORS); res.end(); return; }
            poll = res;
            flush();
            return;
        }
        if (req.method === 'POST' && req.url === '/result') {
            const b = await readBody(req);
            res.writeHead(200, CORS); res.end();
            const job = current; current = null;
            if (!job) return;
            const hl = b.readUInt32LE(0);
            const hdr = JSON.parse(b.subarray(4, 4 + hl).toString('utf8'));
            if (!hdr.ok) { job.reject(new Error('GPU 工作者錯誤：' + hdr.error)); return; }
            const tRecv = performance.now();
            const f = new Float32Array(b.buffer.slice(b.byteOffset + 4 + hl, b.byteOffset + b.length));
            const grads = {}; let k = 0;
            for (const [name, len] of job.names) { grads[name] = Float64Array.from(f.subarray(k, k + len)); k += len; }
            const tDone = performance.now();
            // timing：encodeMs（Node 端打包）、rtMs（送出到結果抵達）、parseMs（Node 端解包成 Float64）；hdr.ms 是 Electron 內部計算時間
            job.resolve({ loss: hdr.loss, n: hdr.n, grads, ms: hdr.ms, computeMs: hdr.computeMs,
                timing: { encodeMs: job.encodeMs, rtMs: tRecv - job.tSent, parseMs: tDone - tRecv, bodyBytes: job.body.length } });
            return;
        }
        if (req.method === 'POST' && req.url === '/fatal') {
            const b = await readBody(req);
            res.writeHead(200, CORS); res.end();
            fail(new Error('GPU 工作者致命錯誤：' + b.toString('utf8').slice(0, 300)));
            return;
        }
        res.writeHead(404, CORS); res.end();
    });

    const ready = new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
    let pid = null;
    const child = ready.then((port) => {
        const env = Object.assign({}, process.env, { FA_GPU_PORT: String(port), FA_GPU_TOKEN: token, FA_GPU_PARENT: String(process.pid), FA_GPU_UD: ud });
        const p = spawn(EXE, [ELECTRON_MAIN, '--no-sandbox', '--user-data-dir=' + ud], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        p.stdout.on('data', (d) => { const s = String(d); if (/GPU_WORKER|error|Error/.test(s)) o.log('[gpu-electron] ' + s.trim().slice(0, 300)); });
        p.stderr.on('data', (d) => { const s = String(d); if (/error|Error/.test(s)) o.log('[gpu-electron:err] ' + s.trim().slice(0, 300)); });
        p.on('exit', (code) => { if (!closed) fail(new Error('GPU 工作者行程結束（代碼 ' + code + '）')); });
        pid = p.pid;
        return p;
    });
    child.catch((e) => fail(e));

    return {
        impl: {
            gradient({ params, seqs }) {
                return new Promise((resolve, reject) => {
                    if (dead) { reject(dead); return; }
                    const te = performance.now();
                    const body = encodeGpuJob(o.cfg, o.names, params, seqs);
                    const encodeMs = performance.now() - te;
                    queue.push({ body, names: o.names, resolve, reject, encodeMs });
                    flush();
                });
            },
            close() { return close(); },
        },
        pid: () => pid,
    };

    function close() {
        if (closed) return;
        closed = true;
        try { if (poll) { poll.writeHead(410, CORS); poll.end(); poll = null; } } catch (e) { /* 忽略 */ }
        server.close();
        child.then((p) => {
            try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) { try { p.kill(); } catch (_) { /* 已結束 */ } }
        }, () => {});
    }
}

module.exports = { createGpuWorker, encodeGpuJob };
