'use strict';
// G0 的 node 測試：協定解析、百分位、分頁統計、壓縮無失真、net_probe 同機端到端、token 拒絕、真梯度統計。
// 用法：node g0_test.js   （全部通過才印 ALL PASS，否則 exit 1）
const assert = require('assert');
const path = require('path');
const NP = require('./net_probe.js');
const GS = require('./grad_stats.js');

let fail = 0, pass = 0;
const results = [];
async function t(name, fn) {
  try { await fn(); pass++; results.push('ok   ' + name); }
  catch (e) { fail++; results.push('FAIL ' + name + ' : ' + e.message); }
}

(async () => {
  await t('Parser 把切碎的位元組拼回完整訊息（每次 1 byte 餵入）', async () => {
    const msgs = [[1, Buffer.from('hello')], [7, Buffer.alloc(200000, 3)], [8, null], [4, Buffer.from([1, 2, 3])]];
    const wire = Buffer.concat(msgs.map(([ty, p]) => NP.encodeFrame(ty, p)));
    const got = [];
    const P = new NP.Parser((type, payload, len) => got.push({ type, len, payload: Buffer.from(payload) }));
    for (let i = 0; i < wire.length; i++) P.push(wire.subarray(i, i + 1));
    assert.strictEqual(got.length, 4);
    assert.deepStrictEqual(got.map((g) => g.type), [1, 7, 8, 4]);
    assert.strictEqual(got[1].len, 200000);
    assert.strictEqual(got[1].payload.length, 0); // DATA 不緩存內容，只計長度
    assert.strictEqual(got[0].payload.toString(), 'hello');
    assert.strictEqual(got[2].len, 0);
    assert.deepStrictEqual([...got[3].payload], [1, 2, 3]);
  });

  await t('percentile 中位數與 p95 的索引正確', async () => {
    const a = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100
    assert.strictEqual(NP.percentile(a, 50), 50);
    assert.strictEqual(NP.percentile(a, 95), 95);
    assert.strictEqual(NP.percentile([7], 95), 7);
  });

  await t('token 比對：相同通過、不同或空白拒絕', async () => {
    assert.strictEqual(NP.tokenOk(Buffer.from('abc'), 'abc'), true);
    assert.strictEqual(NP.tokenOk(Buffer.from('abd'), 'abc'), false);
    assert.strictEqual(NP.tokenOk(Buffer.alloc(0), 'abc'), false);
  });

  await t('零分頁統計：一頁全零、一頁含一個非零、末尾不滿一頁', async () => {
    const f = new Float32Array(1024 + 1024 + 10); // 4 KB 頁 = 1024 個 f32
    f[1024 + 5] = 1; // 第 2 頁有一個非零
    const s = GS.zeroPageStats(f, 4096);
    assert.strictEqual(s.pages, 3);
    assert.strictEqual(s.zeroPages, 2); // 第 1 頁與末尾不滿的第 3 頁全零
  });

  await t('-0 不算零（以位元組判定）', async () => {
    const f = new Float32Array(1024);
    f[3] = -0;
    assert.strictEqual(GS.zeroPageStats(f, 4096).zeroPages, 0);
  });

  await t('壓縮：全零資料比率高，且解壓後逐位元組相同', async () => {
    const f = new Float32Array(65536);
    const w = GS.wholeStats(f, 1);
    assert.ok(w.ratio > 100, 'ratio=' + w.ratio);
    assert.strictEqual(w.lossless, true);
    const p = GS.pagedStats(f, 4096, 6);
    assert.strictEqual(p.lossless, true);
  });

  await t('changedPageFrac：只改一個元素就只算一頁變髒', async () => {
    const a = new Float32Array(4096), b = new Float32Array(4096);
    b[2000] = 1; // 第 2 頁（4 KB 頁 = 1024 個 f32）
    const c = GS.changedPageFrac(a, b, 4096);
    assert.strictEqual(c.pages, 4);
    assert.strictEqual(c.changedPages, 1);
  });

  await t('net_probe 同機端到端：延遲 n 次、三種模式位元組數對得上', async () => {
    const server = await NP.serve({ port: 0, host: '127.0.0.1', token: 'tk-test', log: () => {} });
    try {
      const port = server.address().port;
      const r = await NP.measure('127.0.0.1', { port, token: 'tk-test', pings: 20, mb: 1, reps: 1 });
      assert.strictEqual(r.latency.n, 20);
      assert.ok(r.latency.median_ms > 0 && r.latency.p95_ms >= r.latency.median_ms);
      for (const m of ['up', 'down', 'both']) assert.ok(r.bw[m].total_MBps > 0, m);
      assert.strictEqual(r.loopback, true);
    } finally { server.close(); }
  });

  await t('net_probe：token 不符時連線被拒絕（不回任何資料）', async () => {
    const server = await NP.serve({ port: 0, host: '127.0.0.1', token: 'right', log: () => {} });
    try {
      const port = server.address().port;
      await assert.rejects(() => NP.connect('127.0.0.1', { port, token: 'wrong' }), /token/);
    } finally { server.close(); }
  });

  await t('net_probe：沒給 token 也被拒絕', async () => {
    const server = await NP.serve({ port: 0, host: '127.0.0.1', token: 'right', log: () => {} });
    try {
      const port = server.address().port;
      await assert.rejects(() => NP.connect('127.0.0.1', { port, token: '' }), /token/);
    } finally { server.close(); }
  });

  await t('真梯度（PyTorch fixture step1）統計：長度與位元組數對得上，壓縮無失真', async () => {
    const fx = require(path.join(__dirname, '..', 'studio-lib', 'fixtures', 'full_param_parity_f32.json'));
    const arrays = Object.keys(fx.step1Grads).map((k) => fx.step1Grads[k]);
    const f32 = GS.concatF32(arrays);
    assert.strictEqual(f32.length, 22176);
    const s = GS.gradStats(f32);
    assert.ok(s.whole.every((w) => w.lossless));
    assert.ok(s.paged.every((p) => p.lossless));
  });

  results.forEach((l) => console.log(l));
  console.log(`\n${pass} 通過，${fail} 失敗`);
  if (fail === 0) console.log('ALL PASS');
  process.exit(fail ? 1 : 0);
})();
