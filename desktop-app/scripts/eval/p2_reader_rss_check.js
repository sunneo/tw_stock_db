'use strict';
// node scripts/eval/p2_reader_rss_check.js <暫存資料夾> <大小 MB 列表，例如 32,128>
// P2 S2：預訓練讀取器對「大檔」的峰值 RSS。讀取走 range-read-core.js 的 readRangeFile（與主行程 IPC 相同的 base64 路徑），
// 每次讀 1 MB 分段；編碼用位元組（不跑 BPE，以隔離讀取器本身的記憶體）。取樣 RSS 的最大值，比較不同檔案大小。
// 只讀暫存資料夾裡自己產生的檔案；不下載任何資料。
const fs = require('fs');
const path = require('path');
const RR = require('../../range-read-core.js');
const P = require('../../renderer/src/studio-lib/core/p2_pretrain_data.js');

const work = process.argv[2];
const sizes = (process.argv[3] || '32,128').split(',').map((s) => Number(s));
if (!work) { console.error('用法：node p2_reader_rss_check.js <暫存資料夾> [大小 MB 列表]'); process.exit(2); }
fs.mkdirSync(work, { recursive: true });

// 產生一個 jsonl（每行約 200 位元組的繁中文字，帶編號）
function makeFile(file, mb) {
  const fd = fs.openSync(file, 'w');
  const target = mb * 1024 * 1024;
  let written = 0, i = 0;
  const stem = '今天天氣很好，我們去公園散步，順便討論資料與訓練的事情。';
  while (written < target) {
    const line = Buffer.from(JSON.stringify({ text: stem.repeat(3) + '第' + i + '筆' }) + '\n', 'utf8');
    fs.writeSync(fd, line); written += line.length; i++;
  }
  fs.closeSync(fd);
  return { lines: i, bytes: written };
}

async function measure(mb) {
  const file = path.join(work, 'big-' + mb + 'mb.jsonl');
  const gen = makeFile(file, mb);
  const resolved = await RR.resolveInRoots(file, [work]);
  const size = fs.statSync(resolved).size;
  const shard = {
    name: 'big-' + mb + 'mb', size,
    read: async (off, len) => { const r = await RR.readRangeFile(resolved, off, len); return new Uint8Array(Buffer.from(r.base64, 'base64')); },
  };
  global.gc && global.gc();
  const base = process.memoryUsage().rss;
  let peak = base;
  const timer = setInterval(() => { const r = process.memoryUsage().rss; if (r > peak) peak = r; }, 20);
  const t0 = Date.now();
  const rd = P.createPretrainReader({
    shards: [shard], T: 127, eos: 320, seed: 1, epochs: 1, chunkSize: 1024 * 1024,
    encodeDoc: (text) => Array.from(Buffer.from(text, 'utf8')),   // 位元組編碼（隔離 BPE 的記憶體）
    textOf: (obj) => obj.text,
  });
  let windows = 0, batches = 0;
  for (;;) { const b = await rd.nextBatch(8); if (!b) break; batches++; windows += b.rows.length; }
  clearInterval(timer);
  const ms = Date.now() - t0;
  const r = { mb, bytes: size, lines: gen.lines, windows, batches, ms, rssBaselineMB: +(base / 1048576).toFixed(1), rssPeakMB: +(peak / 1048576).toFixed(1), rssGrowthMB: +((peak - base) / 1048576).toFixed(1), chunkBytes: 1048576 };
  fs.unlinkSync(file);
  return r;
}

(async () => {
  const out = [];
  for (const mb of sizes) out.push(await measure(mb));
  fs.writeFileSync(path.join(work, 'p2_reader_rss.result.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
