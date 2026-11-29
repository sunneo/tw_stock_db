'use strict';
// node scripts/eval/p2_pretrain_cpu_check.js <暫存資料夾>
// P2 S3／S4（cpu-py 路徑）：預訓練資料（fap 分片 → 位元組 BPE → 打包）經讀取器產生窗口，餵給既有的 llm_full_cpu.py。
//   1) 直跑 N 步；2) 跑 K 步存檔、再續訓 N−K 步；比較兩者第 K+1 步起的損失。
//   3) 檢查：續訓用的 next_batch 與讀取器的窗口位置一致（每步一窗、列循環）。
// 只用 CPU（torch），不取 GPU 鎖。資料：renderer/src/studio/fixtures/p2_m1_shard.jsonl（19 列，自製小分片）。
// 不下載任何資料；datasets 套件未安裝，因此這裡沒有 datasets 比對。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const STUDIO = path.join(ROOT, 'renderer', 'src', 'studio');
const BPE = require(path.join(STUDIO, 'bpe_bytelevel.js'));
const LD = require(path.join(STUDIO, 'llm_full_data.js'));
const CK = require(path.join(STUDIO, 'checkpoint_core.js'));
const P = require(path.join(STUDIO, 'p2_pretrain_data.js'));

const work = process.argv[2];
if (!work) { console.error('用法：node p2_pretrain_cpu_check.js <暫存資料夾>'); process.exit(2); }
fs.mkdirSync(work, { recursive: true });

const TOTAL = 12, CUT = 6;
const T = 12;
const tokJson = JSON.parse(fs.readFileSync(path.join(STUDIO, 'fixtures', 'p2_m1_tokenizer.json'), 'utf8'));
const tok = BPE.load(tokJson);
const EOS = Object.keys(tokJson.model.vocab).length;     // 320
const V = EOS + 1;                                         // 321
const cfg = { V, d: 32, L: 2, H: 4, kvH: 2, F: 64, T, qkNorm: true };

// 1) 讀取器：一個分片、單 epoch，窗口全部取出來當列（列循環由 llm_full_cpu.py 做）
const raw = fs.readFileSync(path.join(STUDIO, 'fixtures', 'p2_m1_shard.jsonl'));
const shard = { name: 'p2_m1_shard', size: raw.length, read: async (o, l) => new Uint8Array(raw.buffer, raw.byteOffset + o, l) };
const readerOpts = { shards: [shard], T, eos: EOS, seed: 1, epochs: 1, chunkSize: 64, encodeDoc: (t) => BPE.encode(tok, t), textOf: (obj) => LD.flattenRow(obj) };

(async () => {
  const all = [];
  const rd = P.createPretrainReader(Object.assign({}, readerOpts));
  for (;;) { const b = await rd.nextBatch(1); if (!b) break; all.push(b.rows[0]); }
  if (all.length < CUT + 1) throw new Error('窗口太少（' + all.length + '），測不到續訓');
  const rowsPath = path.join(work, 'rows.json');
  fs.writeFileSync(rowsPath, JSON.stringify(all));

  // 2) 初始權重（與 cudaweb 路徑相同的產生方式）
  const init = LD.makeInit(cfg, 1);
  const lst = [];
  const pushT = (n, a) => lst.push({ name: n, shape: [a.length], data: Float64Array.from(a) });
  pushT('emb', init.emb); pushT('nf', init.nf);
  init.layers.forEach((Lw, l) => ['n1', 'n2', 'Wq', 'Wk', 'Wv', 'Wo', 'qn', 'kn', 'Wg', 'Wu', 'Wd'].forEach((k) => pushT('L' + l + '.' + k, Lw[k])));
  const initPath = path.join(work, 'params_init.f32');
  fs.writeFileSync(initPath, Buffer.from(CK.encodeTensors(lst)));

  const py = process.env.P2_PYTHON || 'python';
  const script = path.join(STUDIO, 'llm_full_cpu.py');
  function runJob(name, steps, resumeDir) {
    const dir = path.join(work, name);
    fs.mkdirSync(dir, { recursive: true });
    const job = Object.assign(LD.makeJob({ cfg, lr: 0.001, wd: 0.01, clip: 1, steps, seed: 1, dtype: 'float32' }),
      { rows_file: rowsPath, init_file: initPath, out_dir: path.join(dir, 'ckpt'), resume_dir: resumeDir || null });
    const jobPath = path.join(dir, 'job.json');
    fs.writeFileSync(jobPath, JSON.stringify(job));
    const out = execFileSync(py, [script, '--job', jobPath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: Object.assign({}, process.env, { OMP_NUM_THREADS: '2', MKL_NUM_THREADS: '2' }) });
    const recs = [], events = [];
    out.split('\n').forEach((ln) => { if (!ln.trim()) return; const o = JSON.parse(ln); if (o.event) events.push(o); else recs.push(o); });
    return { recs, events, ckptDir: path.join(dir, 'ckpt') };
  }

  const straight = runJob('straight', TOTAL, null);
  const first = runJob('first', CUT, null);
  const second = runJob('second', TOTAL - CUT, first.ckptDir);

  const L = (r) => r.map((x) => x.loss);
  const sLoss = L(straight.recs);
  const fLoss = L(first.recs).concat(L(second.recs));
  let maxDiff = 0;
  for (let i = 0; i < TOTAL; i++) maxDiff = Math.max(maxDiff, Math.abs(sLoss[i] - fLoss[i]));
  const doneFirst = first.events.find((e) => e.event === 'done') || {};
  const doneSecond = second.events.find((e) => e.event === 'done') || {};
  const resumeEv = second.events.find((e) => e.event === 'resume') || null;

  // 讀取器位置：走 CUT 批後的 windows 數應等於 next_batch（每步消耗一列）
  const rdCheck = P.createPretrainReader(Object.assign({}, readerOpts));
  let wcount = 0; for (let i = 0; i < CUT; i++) { const b = await rdCheck.nextBatch(1); if (b) wcount++; }

  const res = {
    rows: all.length, V, T, steps: TOTAL, cut: CUT,
    losses_straight: sLoss, losses_resumed: fLoss,
    max_abs_loss_diff_straight_vs_resumed: maxDiff,
    next_batch_after_first: doneFirst.next_batch, next_batch_after_second: doneSecond.next_batch,
    reader_windows_at_cut: wcount, reader_consistent: doneFirst.next_batch === wcount && doneSecond.next_batch === TOTAL,
    resume_event: resumeEv,
    ms_straight_median: median(straight.recs.map((x) => x.ms)),
  };
  function median(a) { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; }
  fs.writeFileSync(path.join(work, 'p2_pretrain_cpu_check.result.json'), JSON.stringify(res, null, 2));
  console.log(JSON.stringify(res, null, 2));
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
