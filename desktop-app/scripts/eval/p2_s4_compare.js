'use strict';
// node scripts/eval/p2_s4_compare.js <評估日誌路徑>
// 讀真 Electron 評估檔（gen_p2_pretrain_eval.js）輸出的 "[eval-file] result: {...}"，比較：
//   1) cudaweb 直跑 12 步 vs cudaweb 6＋6 續訓（逐位與差距）
//   2) cudaweb 直跑 12 步 vs cpu-py 12 步（每步損失差、相對差）
// 只做比對與摘要，不呼叫 GPU。
const fs = require('fs');

const logPath = process.argv[2];
if (!logPath) { console.error('用法：node p2_s4_compare.js <評估日誌>'); process.exit(2); }
const text = fs.readFileSync(logPath, 'utf8');
const line = text.split('\n').find((l) => l.indexOf('[eval-file] result: ') === 0);
if (!line) { console.error('日誌裡沒有 [eval-file] result 行'); process.exit(1); }
const R = JSON.parse(line.slice('[eval-file] result: '.length));

const losses = (run) => (run && run.records ? run.records.map((r) => r.loss) : null);
const cuda12 = losses(R.cudaStraight12);
const cudaFirst = losses(R.cudaFirst6);
const cudaResume = losses(R.cudaResume6);
const cpu12 = losses(R.cpuStraight12);
const out = { ok: {}, detail: {} };

function diff(a, b) {
  const d = a.map((x, i) => Math.abs(x - b[i]));
  const rel = a.map((x, i) => d[i] / Math.max(Math.abs(x), 1e-12));
  return { maxAbs: Math.max(...d), maxRel: Math.max(...rel), perStepAbs: d };
}

if (cuda12 && cudaFirst && cudaResume) {
  const seq = cudaFirst.concat(cudaResume);
  out.detail.cudaSplitVsStraight = diff(cuda12, seq);
  out.ok.cudaSplitVsStraightBitwise = cuda12.length === seq.length && cuda12.every((x, i) => x === seq[i]);
}
if (cuda12 && cpu12) {
  out.detail.cudaVsCpuPy = diff(cuda12, cpu12);
  out.detail.cudaVsCpuPy.cudaLosses = cuda12;
  out.detail.cudaVsCpuPy.cpuLosses = cpu12;
  out.ok.cudaVsCpuBitwise = cuda12.length === cpu12.length && cuda12.every((x, i) => x === cpu12[i]);
}
out.runs = {
  cudaStraight12: { state: R.cudaStraight12 && R.cudaStraight12.state, error: R.cudaStraight12 && (R.cudaStraight12.error || R.cudaStraight12.startError) },
  cudaFirst6: { state: R.cudaFirst6 && R.cudaFirst6.state, error: R.cudaFirst6 && (R.cudaFirst6.error || R.cudaFirst6.startError), ckpt: R.cudaFirst6 && R.cudaFirst6.ckpt },
  cudaResume6: { state: R.cudaResume6 && R.cudaResume6.state, error: R.cudaResume6 && (R.cudaResume6.error || R.cudaResume6.startError), ckpt: R.cudaResume6 && R.cudaResume6.ckpt },
  cpuStraight12: { state: R.cpuStraight12 && R.cpuStraight12.state, error: R.cpuStraight12 && (R.cpuStraight12.error || R.cpuStraight12.startError) },
};
out.cudaMs = R.cudaStraight12 && R.cudaStraight12.records ? R.cudaStraight12.records.map((r) => r.ms) : null;
out.cpuMs = R.cpuStraight12 && R.cpuStraight12.records ? R.cpuStraight12.records.map((r) => r.ms) : null;
console.log(JSON.stringify(out, null, 2));
