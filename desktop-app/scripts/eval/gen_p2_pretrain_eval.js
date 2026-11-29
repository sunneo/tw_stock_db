'use strict';
// node scripts/eval/gen_p2_pretrain_eval.js [輸出路徑（預設 scripts/eval/p2_pretrain.eval.js；建議放暫存資料夾，不進版控）]
// 產生 scripts/eval/p2_pretrain.eval.js（真 Electron 評估檔）：窗口與讀取位置由 Node 端的讀取器算好、內嵌進評估檔，
// 評估檔在渲染行程裡走產品路由 /api/llmfull/start（cudaweb 直跑 12 步、6＋6 續訓、cpu-py 同資料 12 步）。
// 產生的評估檔不進版控（由 .gitignore 之外的方式處理：提交時不 add）。
const fs = require('fs');
const path = require('path');
const STUDIO = path.join(__dirname, '..', '..', 'renderer', 'src', 'studio');
const BPE = require(path.join(STUDIO, 'bpe_bytelevel.js'));
const LD = require(path.join(STUDIO, 'llm_full_data.js'));
const P = require(path.join(STUDIO, 'p2_pretrain_data.js'));

const tokJson = JSON.parse(fs.readFileSync(path.join(STUDIO, 'fixtures', 'p2_m1_tokenizer.json'), 'utf8'));
const tok = BPE.load(tokJson);
const EOS = Object.keys(tokJson.model.vocab).length;
const V = EOS + 1, T = 12;
const raw = fs.readFileSync(path.join(STUDIO, 'fixtures', 'p2_m1_shard.jsonl'));
const shard = { name: 'p2_m1_shard', size: raw.length, read: async (o, l) => new Uint8Array(raw.buffer, raw.byteOffset + o, l) };
const opts = { shards: [shard], T, eos: EOS, seed: 1, epochs: 1, chunkSize: 64, encodeDoc: (t) => BPE.encode(tok, t), textOf: (obj) => LD.flattenRow(obj) };

(async () => {
  const rows = [];
  const rd = P.createPretrainReader(opts);
  for (;;) { const b = await rd.nextBatch(1); if (!b) break; rows.push(b.rows[0]); }
  const stateAt = async (n) => { const r = P.createPretrainReader(opts); let s = null; for (let i = 0; i < n; i++) { const x = await r.nextBatch(1); s = x.state; } return JSON.parse(JSON.stringify(s)); };
  const S6 = await stateAt(6), S12 = await stateAt(12);
  const src = `// 自動產生（scripts/eval/gen_p2_pretrain_eval.js）。不要手改。
return (async () => {
  const R = { rowsCount: ${rows.length}, V: ${V}, T: ${T} };
  const fa = window.fa;
  const srv = await fa._studioServer();
  const route = async (m, p, b) => (await srv.core.route(m, new URL('http://mock.local' + p), b)).j;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ROWS = ${JSON.stringify(rows)};
  const S6 = ${JSON.stringify(S6)};
  const S12 = ${JSON.stringify(S12)};
  const cfg = { V: ${V}, d: 32, L: 2, H: 4, kvH: 2, F: 64, T: ${T}, qkNorm: true };
  const body = (backend, steps, extra) => Object.assign({ name: 'p2_' + backend + '_' + steps, backend: backend, rows: ROWS, steps: steps, lr: 0.001, wd: 0.01, clip: 1, seed: 1, cfg: cfg }, extra || {});
  async function runOne(b) {
    const t0 = Date.now();
    const st = await route('POST', '/api/llmfull/start', b);
    if (!st.ok) return { startError: st.error || st, status: st.status || null };
    let s = null;
    for (let i = 0; i < 1200; i++) { s = await route('GET', '/api/llmfull/status'); if (s.state !== 'running') break; await wait(250); }
    return { rows: st.rows, steps: st.steps, state: s.state, error: s.error, records: s.records, ckpt: s.ckpt, wallMs: Date.now() - t0 };
  }
  R.cudaStraight12 = await runOne(body('cudaweb', 12, { dataState: S12 }));
  R.cudaFirst6 = await runOne(body('cudaweb', 6, { dataState: S6 }));
  R.cudaResume6 = await runOne(body('cudaweb', 6, { dataState: S12, dataStart: S6, resume: true }));
  R.cpuStraight12 = await runOne(body('cpu-py', 12, { dataState: S12 }));
  return R;
})();
`;
  const outFile = process.argv[2] || path.join(__dirname, 'p2_pretrain.eval.js');
  fs.writeFileSync(outFile, src, 'utf8');
  console.log('wrote ' + outFile);
  console.log('rows=' + rows.length + ' S6.windows=' + S6.windows + ' S12.windows=' + S12.windows);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
