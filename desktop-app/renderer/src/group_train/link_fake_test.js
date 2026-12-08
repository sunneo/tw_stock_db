'use strict';
// G1 傳輸層的假節點測試（假延遲、假頻寬）：編解碼、請求回應、控制／同步優先於大宗、背壓上限、錯誤傳遞、雙向並行。
// 用法：node renderer/src/group_train/link_fake_test.js
const F = require('./link_frame.js');
const { createMux, WCLASS, STREAM, KIND } = require('./link_mux.js');
const { createFakePair } = require('./link_fake.js');

let ok = 0, bad = 0;
const check = (name, cond, detail) => {
    if (cond) { ok++; console.log('ok   ' + name); }
    else { bad++; console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 300))); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 確定性的偽隨機（測試用，不影響產品程式）
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function bytesOf(n, seed) { const r = rng(seed), u = new Uint8Array(n); for (let i = 0; i < n; i++) u[i] = (r() * 256) | 0; return u; }
const eqBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

async function codecTests() {
    // 1. 單框往返
    const p = bytesOf(1000, 1);
    const enc = F.encodeFrame({ kind: KIND.DATA, wclass: WCLASS.TRAIN, stream: STREAM.BULK, flags: 1, rid: 0xdeadbeef }, p);
    const d = new F.FrameDecoder();
    const out = d.push(enc);
    check('codec：單框往返（表頭欄位與負載）', out.length === 1 && out[0].h.kind === KIND.DATA && out[0].h.wclass === WCLASS.TRAIN
        && out[0].h.stream === STREAM.BULK && out[0].h.flags === 1 && out[0].h.rid === 0xdeadbeef && eqBytes(out[0].payload, p), out.map((x) => x.h));
    check('codec：表頭 14 位元組、版本 1', enc.length === F.HEADER + p.length && enc[0] === 1);

    // 2. 任意切法（一次一位元組、隨機切）都解得出同樣的框
    const frames = [];
    for (let i = 0; i < 40; i++) frames.push({ h: { kind: i % 3, wclass: i % 3, stream: i % 3, flags: i & 1, rid: i * 7 }, p: bytesOf((i * 37) % 300, 100 + i) });
    const wire = Uint8Array.from(Buffer.concat(frames.map((f) => Buffer.from(F.encodeFrame(f.h, f.p)))));
    const r = rng(9);
    for (const mode of ['byte', 'random']) {
        const dd = new F.FrameDecoder(); const got = []; let o = 0;
        while (o < wire.length) {
            const k = mode === 'byte' ? 1 : 1 + ((r() * 50) | 0);
            for (const x of dd.push(wire.subarray(o, o + k))) got.push(x);
            o += k;
        }
        const same = got.length === frames.length && frames.every((f, i) => got[i].h.rid === f.h.rid && got[i].h.flags === f.h.flags && eqBytes(got[i].payload, f.p));
        check('codec：切法 ' + mode + '，40 框全部逐位正確', same, { n: got.length });
    }

    // 3. 版本錯誤要丟例外
    let threw = false;
    try { new F.FrameDecoder().push(Uint8Array.from([9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])); } catch (e) { threw = true; }
    check('codec：版本不符拒收', threw);
}

function pairMux(opts) {
    const [a, b] = createFakePair(opts && opts.pair);
    const ma = createMux(Object.assign({ transport: a }, opts && opts.mux));
    const mb = createMux(Object.assign({ transport: b }, opts && opts.mux));
    return { ma, mb, close: () => { ma.close(); mb.close(); } };
}

async function muxTests() {
    // 4. 請求／回應往返（假延遲 6 ms 單向，RTT 應接近 12 ms）
    {
        const { ma, mb, close } = pairMux({ pair: { latencyMs: 6 } });
        mb.handle(WCLASS.SERVE, (msg) => Uint8Array.from(msg.payload).map((v) => v ^ 0x5a));
        const req = bytesOf(50, 4);
        const t0 = performance.now();
        const res = await ma.request(WCLASS.SERVE, req, STREAM.SYNC);
        const rtt = performance.now() - t0;
        check('請求回應：負載往返正確（服務類）', eqBytes(res, req.map((v) => v ^ 0x5a)));
        check('請求回應：RTT 符合假延遲（≥ 12 ms，< 100 ms）', rtt >= 11.5 && rtt < 100, { rtt });
        close();
    }

    // 5. 處理函式丟例外 → 請求端收到錯誤（不卡住）
    {
        const { ma, mb, close } = pairMux();
        mb.handle(WCLASS.TRAIN, () => { throw new Error('故意的錯誤'); });
        let msg = null;
        try { await ma.request(WCLASS.TRAIN, new Uint8Array(0)); } catch (e) { msg = e.message; }
        check('錯誤傳遞：處理函式例外成為請求的錯誤', msg === '故意的錯誤', { msg });
        // 沒有處理函式的工作類別也要明確回錯
        let msg2 = null;
        try { await ma.request(WCLASS.SERVE, new Uint8Array(0)); } catch (e) { msg2 = e.message; }
        check('錯誤傳遞：無處理函式明確回錯', typeof msg2 === 'string' && msg2.indexOf('沒有處理函式') >= 0, { msg2 });
        close();
    }

    // 6. 優先序：2 MB/s 的假頻寬下，先排 1 MB 大宗，接著送一個同步小封包。
    //    同步封包應在大宗最後一框之前抵達（大宗不能卡住同步）；大宗內容要逐位正確。
    {
        const { ma, mb, close } = pairMux({ pair: { latencyMs: 2, bytesPerMs: 2000 } });
        const big = bytesOf(1 << 20, 6);
        let tBulk = 0, tSync = 0, bulkOk = false;
        mb.onData(WCLASS.TRAIN, (msg) => {
            if (msg.stream === STREAM.BULK) { tBulk = performance.now(); bulkOk = eqBytes(msg.payload, big); }
            else if (msg.stream === STREAM.SYNC) tSync = performance.now();
        });
        const pBulk = ma.push(WCLASS.TRAIN, 1, big, STREAM.BULK);
        await sleep(5);
        const pSync = ma.push(WCLASS.TRAIN, 2, bytesOf(200, 7), STREAM.SYNC);
        await Promise.all([pBulk, pSync]);
        await sleep(20);
        check('優先序：大宗 1 MB 逐位正確', bulkOk);
        check('優先序：同步小封包在大宗完成前抵達（大宗不卡同步）', tSync > 0 && tBulk > 0 && tSync < tBulk - 150,
            { tSync: Math.round(tSync), tBulk: Math.round(tBulk) });
        close();
    }

    // 7. 背壓：大宗佇列上限 64 KB、框 16 KB；推入 512 KB。佇列峰值不得超過「上限＋一框」。
    {
        const { ma, mb, close } = pairMux({
            pair: { latencyMs: 0, bytesPerMs: 1000 },
            mux: { maxQueued: { 0: 1 << 20, 1: 4 << 20, 2: 64 * 1024 } },
        });
        mb.onData(WCLASS.TRAIN, () => {});
        await ma.push(WCLASS.TRAIN, 3, bytesOf(512 * 1024, 8), STREAM.BULK);
        await sleep(10);
        const peak = ma.stats.maxQueued[STREAM.BULK];
        check('背壓：大宗佇列峰值 ≤ 上限＋一框（64 KB＋16 KB）', peak <= 64 * 1024 + 16 * 1024, { peak });
        check('背壓：大宗 512 KB 全部送出（txBytes ≥ 512 KB）', ma.stats.txBytes >= 512 * 1024, { tx: ma.stats.txBytes });
        close();
    }

    // 8. 雙向並行：兩端同時發大宗、同步、請求，互相回應都正確
    {
        const { ma, mb, close } = pairMux({ pair: { latencyMs: 1, bytesPerMs: 20000 } });
        mb.handle(WCLASS.SERVE, (msg) => msg.payload.slice(0, 8));
        ma.handle(WCLASS.SERVE, (msg) => msg.payload.slice(-8));
        const got = { a: 0, b: 0 };
        ma.onData(WCLASS.TRAIN, () => got.a++);
        mb.onData(WCLASS.TRAIN, () => got.b++);
        const jobs = [];
        for (let i = 0; i < 6; i++) {
            jobs.push(ma.push(WCLASS.TRAIN, 100 + i, bytesOf(100000, 20 + i), STREAM.BULK));
            jobs.push(mb.push(WCLASS.TRAIN, 200 + i, bytesOf(100000, 40 + i), STREAM.BULK));
            jobs.push(ma.request(WCLASS.SERVE, bytesOf(64, 60 + i), STREAM.SYNC).then((r) => r.length === 8 ? 1 : 0));
            jobs.push(mb.request(WCLASS.SERVE, bytesOf(64, 80 + i), STREAM.SYNC).then((r) => r.length === 8 ? 1 : 0));
        }
        const res = await Promise.all(jobs);
        await sleep(50);
        check('雙向並行：6 組大宗＋同步互送，請求回應全部正確，推送全部抵達', res.every((v) => v === undefined || v === 1) && got.a === 6 && got.b === 6, { got });
        close();
    }
}

(async () => {
    await codecTests();
    await muxTests();
    console.log(`\n${bad === 0 ? 'PASS' : 'FAIL'} link_fake_test：${ok} 項通過，${bad} 項失敗`);
    process.exit(bad === 0 ? 0 : 1);
})().catch((e) => { console.error('未預期的錯誤', e); process.exit(1); });
