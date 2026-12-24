// 驗證 indeo.wasm：與 ffmpeg 逐格比對 YUV 平面（framemd5），並驗隨機定位／循環、量時間、比對 RGB 轉換。
//   node verify.js <indeo.wasm> <影片.avi> <ffmpeg 執行檔> [循環起 循環訖]
'use strict';
const fs = require('fs'), crypto = require('crypto'), { execFileSync } = require('child_process');
const { createIndeoDecoder, createIndeoStream, isKeyFrame, parseWasm } = require('../../indeo_host.js');
const [, , wasmPath, avi, ff, a = '1605', b = '1699'] = process.argv;

function packets(buf) {   // RIFF AVI：依序取第 0 號串流的影像區塊
  const out = []; let fcc = '', w = 0, h = 0, keys = null;
  const walk = (p, end) => {
    while (p + 8 <= end) {
      const id = buf.toString('latin1', p, p + 4), n = buf.readUInt32LE(p + 4), q = p + 8;
      if (id === 'RIFF' || id === 'LIST') walk(q + 4, Math.min(end, q + n));
      else if (id === 'strf' && !fcc) { w = buf.readInt32LE(q + 4); h = buf.readInt32LE(q + 8); fcc = buf.toString('latin1', q + 16, q + 20); }
      else if (id === '00dc' || id === '00db') out.push(buf.subarray(q, q + n));
      else if (id === 'idx1') { keys = []; for (let i = q; i + 16 <= q + n; i += 16) if (/^00d/.test(buf.toString('latin1', i, i + 4))) keys.push(!!(buf.readUInt32LE(i + 4) & 16)); }
      p = q + n + (n & 1);
    }
  };
  walk(0, buf.length); return { out, fcc, w, h, keys };
}
const md5 = (x) => crypto.createHash('md5').update(x).digest('hex');
const { out: pk, fcc, w, h, keys } = packets(fs.readFileSync(avi));
const mod = parseWasm(fs.readFileSync(wasmPath));
const planes = (d) => {
  const o = [];
  for (let i = 0; i < 3; i++) { const p = d.plane(i), pw = i ? (w + 3) >> 2 : w, ph = i ? (h + 3) >> 2 : h; for (let y = 0; y < ph; y++) o.push(Buffer.from(p.mem.slice(p.at + y * p.stride, p.at + y * p.stride + pw))); }
  return Buffer.concat(o);
};
const ref = execFileSync(ff, ['-v', 'error', '-i', avi, '-an', '-vsync', '0', '-pix_fmt', 'yuv410p', '-f', 'framemd5', '-'], { maxBuffer: 1 << 26 }).toString().split('\n').filter((l) => /^0,/.test(l)).map((l) => l.split(',').map((t) => t.trim()));
// ffmpeg 對「沒有新內容」的壓縮資料不輸出畫格；以時間戳對齊，那幾格應維持上一格
const refAt = new Map(ref.map((l, n) => [+l[2], { md5: l[5], n }]));
const rgb = execFileSync(ff, ['-v', 'error', '-i', avi, '-an', '-vsync', '0', '-vf', "select='not(mod(n,37))',scale=flags=bilinear+accurate_rnd+full_chroma_int", '-pix_fmt', 'bgr24', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });

let d = createIndeoDecoder(mod, fcc, w, h), bad = 0, maxDiff = 0, sum = 0, cnt = 0, held = 0, heldBad = 0; const seq = [], ms = [], cms = [];
for (let i = 0; i < pk.length; i++) {
  const t0 = process.hrtime.bigint(); const r = d.decode(pk[i]); const t1 = process.hrtime.bigint(); const c = d.convert(24, false); const t2 = process.hrtime.bigint();
  ms.push(Number(t1 - t0) / 1e6); cms.push(Number(t2 - t1) / 1e6);
  if (r < 0) console.log('解碼錯誤', i, r);
  const m = md5(planes(d)); seq.push(m); const rf = refAt.get(i);
  if (!rf) { held++; if (r !== 0 || m !== seq[i - 1]) heldBad++; } else if (m !== rf.md5) { if (!bad++) console.log('第一個不同的畫格', i); }
  if (rf && rf.n % 37 === 0) { const k = rf.n / 37 * w * h * 3; for (let j = 0; j < w * h * 3; j++) { const e = Math.abs(c[j] - rgb[k + j]); if (e > maxDiff) maxDiff = e; sum += e; cnt++; } }
}
const st = (v) => { const s = [...v].sort((x, y) => x - y); return '中位 ' + s[s.length >> 1].toFixed(2) + ' p99 ' + s[Math.floor(s.length * 0.99)].toFixed(2) + ' 最大 ' + s[s.length - 1].toFixed(2) + ' ms'; };
console.log(fcc, w + 'x' + h, '畫格', pk.length, 'ffmpeg', ref.length, 'YUV 不同', bad, '｜維持上一格', held, '（不符', heldBad + '）', '｜解碼', st(ms), '｜轉 RGB', st(cms), '｜RGB 最大差', maxDiff, '平均差', (sum / cnt).toFixed(3));
d.close();

// 隨機定位：關鍵格來自檔案索引；另一個實例跳著解，必須與順序解碼相同
d = createIndeoDecoder(mod, fcc, w, h); let cur = -1, badSeek = 0, n = 0;
const seek = (f) => { let k = f; while (!keys[k]) k--; if (k <= cur && cur < f) k = cur + 1; for (; k <= f; k++) d.decode(pk[k]); cur = f; n++; if (md5(planes(d)) !== seq[f]) badSeek++; };
let x = 12345; for (let i = 0; i < 300; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; seek(x % pk.length); }
for (let r = 0; r < 3; r++) for (let f = +a; f <= +b; f++) seek(f);
console.log('隨機定位 300 次＋循環 ' + a + '–' + b + ' 三輪：檢查', n, '不同', badSeek, '｜循環起點是關鍵格', keys[+a]);
d.close();
// 產品路徑（雜湊鏈＋快取，16 位元由下往上）：隨機定位＋循環三輪，與不經快取的結果相同
{
  const plain = createIndeoDecoder(mod, fcc, w, h), want = pk.map((b) => { plain.decode(b); return md5(plain.convert(15, true)); });
  const st2 = { hits: 0, decoded: 0, badFrames: 0 }, s = createIndeoStream(mod, fcc, w, h, st2); let c2 = -1, n2 = 0; const t = [];
  const go = (f) => { let k = f; while (!keys[k]) k--; if (k <= c2 && c2 < f) k = c2 + 1; let o; const t0 = process.hrtime.bigint(); for (; k <= f; k++) o = s.frame(pk[k], 15, true); t.push(Number(process.hrtime.bigint() - t0) / 1e6); c2 = f; n2++; if (!o || md5(o) !== want[f]) badSeek++; };
  for (let i = 0; i < 300; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; go(x % pk.length); }
  t.length = 0; const before = st2.decoded; let afterFirst = 0;
  for (let r = 0; r < 4; r++) { for (let f = +a; f <= +b; f++) go(f); if (!r) afterFirst = st2.decoded; }
  console.log('快取路徑：檢查', n2, '｜累計不同', badSeek, '｜第一輪解碼', afterFirst - before, '次、之後三輪', st2.decoded - afterFirst, '次｜循環每格', st(t));
  const keyBad = pk.filter((p, i) => isKeyFrame(fcc, p) !== keys[i]).length;
  console.log('關鍵格判斷與檔案索引不符', keyBad); if (keyBad) badSeek++;
}
process.exit(bad || heldBad || badSeek ? 1 : 0);
