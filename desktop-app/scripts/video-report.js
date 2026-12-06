#!/usr/bin/env node
// video-report.js — 批次：影片 → 逐字稿＋關鍵影格 → .pptx／.docx／.pdf（pdf 由 pptx 經 LibreOffice 轉出）。
// 用法：
//   node scripts/video-report.js <影片或資料夾> [更多影片或資料夾 ...] [--out 輸出資料夾] [--prompt "要 pptx 和 pdf"]
//          [--recursive] [--force] [--drop-pptx] [--python 路徑] [--soffice 路徑] [--keep-work]
//          [--detail sentence|normal|summary] [--max-chars N] [--max-sec N]
// 預設輸出：輸入資料夾底下的「逐字稿投影片報告」（單檔則是該檔所在資料夾）。
// 續跑：要交付的檔案都在且大於 0 就跳過（--force 重做）。逐檔獨立：一支失敗不影響其他。
'use strict';
const fs = require('fs');
const path = require('path');
const batch = require('../renderer/src/media/video_report_batch_core.js');
const { processVideo } = require('../renderer/video-report/pipeline.js');

function argList(args, name) { const out = []; for (let i = 0; i < args.length; i++) { if (args[i] === name && args[i + 1] !== undefined) out.push(args[i + 1]); } return out; }
function flag(args, name) { return args.indexOf(name) >= 0; }
function valueOf(args, name, def) { const v = argList(args, name); return v.length ? v[v.length - 1] : def; }

// 收集 raw 項目：每一個輸入回傳 {entries, root, outDefault}
function listEntries(dir, recursive) {
  const entries = [];
  (function walk(d, rel) {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) { entries.push({ rel: r, name: ent.name, type: 'directory' }); if (recursive && batch.SKIP_DIRS.indexOf(ent.name) < 0) walk(path.join(d, ent.name), r); }
      else if (ent.isFile()) entries.push({ rel: r, name: ent.name, type: 'file' });
    }
  })(dir, '');
  return entries;
}

function main() {
  const args = process.argv.slice(2);
  const VALUE_OPTS = ['--detail', '--max-chars', '--max-sec', '--out', '--prompt', '--python', '--soffice', '--only', '--skip', '--model', '--device', '--compute', '--language'];
  const inputs = args.filter(function (a, i) { return !a.startsWith('--') && (i === 0 || !VALUE_OPTS.includes(args[i - 1])); });
  if (flag(args, '--help') || flag(args, '-h')) {
    console.log([
      '影片報告（命令列）：影片 → 逐字稿＋關鍵影格 → .pptx／.docx／.pdf',
      '',
      '用法：node scripts/video-report.js <影片或資料夾> [更多…] [選項]',
      '',
      '  --out <資料夾>        輸出資料夾（預設：輸入資料夾底下的「逐字稿投影片報告」）',
      '  --prompt "<文字>"     格式關鍵字，例如 "要 pptx 和 pdf"（沒寫就三種都產）',
      '  --recursive           資料夾要往下找子資料夾',
      '  --only "<樣式>"       只跑名稱符合的檔案，例如 "2-*"（多個用逗號）',
      '  --skip "<樣式>"       略過名稱符合的檔案，例如 "0-*,1-*"（skip 優先）',
      '  --detail <sentence|normal|summary>  逐字稿精細度：sentence＝逐句（每段一頁、不併短段，最細）；normal＝標準（預設）；summary＝概要（段落併大，頁數最少）',
      '  --max-chars <N>      每頁最多幾個字（覆寫精細度的字數上限）',
      '  --max-sec <N>        每頁最多幾秒（超過就在段落邊界換頁）',
      '  --force               已有輸出也重做（預設續跑：輸出都在就跳過）',
      '  --model <名稱>        whisper 模型（tiny／base／small／medium／large-v3，預設 base）',
      '  --device <auto|cpu|cuda>   裝置（預設 auto；cuda 失敗會退回 cpu 並寫明原因）',
      '  --compute <型別>      計算型別（預設 auto）',
      '  --language <代碼|auto>     語言（預設 auto）；--no-multilingual 只偵測一次整支影片的語言',
      '  --python <路徑>       Python 執行檔（預設 python）',
      '  --soffice <路徑>      LibreOffice 的 soffice（預設 soffice）',
      '  --doctor              檢查相依套件與字型，列出缺的項目與安裝指令（不會自動安裝）',
      '  --help                顯示這份說明',
    ].join('\n'));
    return;
  }
  if (flag(args, '--doctor')) {
    const doctor = require('./video-report/doctor.js');
    const rows = doctor.checkAll({ python: valueOf(args, '--python', 'python'), soffice: valueOf(args, '--soffice', 'soffice') });
    console.log(doctor.formatReport(rows));
    // CUDA 沒有只代表用 cpu，不算失敗
    process.exitCode = rows.some((r) => r.status !== '有' && r.item.indexOf('CUDA') < 0) ? 1 : 0;
    return;
  }
  const whisper = {
    model: valueOf(args, '--model', 'base'), device: valueOf(args, '--device', 'auto'), compute: valueOf(args, '--compute', 'auto'),
    language: valueOf(args, '--language', 'auto'), noMultilingual: flag(args, '--no-multilingual')
  };
  if (!inputs.length) { console.error('用法：node scripts/video-report.js <影片或資料夾> [--out 輸出資料夾] [--prompt "…"]'); process.exit(2); }
  const recursive = flag(args, '--recursive'), force = flag(args, '--force'), keepWork = flag(args, '--keep-work');
  const prompt = valueOf(args, '--prompt', '');
  const pf = batch.parseFormats(prompt);
  const plan = batch.planOutputs(pf.formats, !flag(args, '--drop-pptx'));
  const python = valueOf(args, '--python', 'python');
  // 精細度：沒給就是標準；數字要是正整數，detail 只認三個值
  const detailOpt = valueOf(args, '--detail', null);
  if (detailOpt !== null && ['sentence', 'normal', 'summary'].indexOf(detailOpt) < 0) { console.error('--detail 只能是 sentence、normal 或 summary'); process.exit(2); }
  const maxCharsOpt = Number(valueOf(args, '--max-chars', '0')), maxSecOpt = Number(valueOf(args, '--max-sec', '0'));
  const planOpt = { detail: detailOpt || null, maxChars: maxCharsOpt > 0 ? maxCharsOpt : null, maxSec: maxSecOpt > 0 ? maxSecOpt : null };
  const soffice = valueOf(args, '--soffice', 'soffice');
  const outOpt = valueOf(args, '--out', null);
  console.log('格式：' + (pf.explicit ? '依說明判讀' : '未指定，三種都產') + ' → ' + plan.deliver.join(' ') + (plan.pptxOnlyForPdf ? '（pdf 需要 pptx' + (plan.pptxKept ? '，pptx 保留在輸出資料夾）' : '，pptx 不保留）') : ''));

  // 1. 把輸入展開成影片清單（每支記下它的輸出資料夾）
  const items = [];
  for (const input of inputs) {
    const abs = path.resolve(input);
    if (!fs.existsSync(abs)) { items.push({ name: input, rel: input, error: '找不到這個路徑' }); continue; }
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      const outDir = outOpt ? path.resolve(outOpt) : path.join(abs, batch.DEFAULT_OUT_NAME);
      const outRel = path.relative(abs, outDir).split(path.sep).join('/');
      const sel = batch.selectVideos(listEntries(abs, recursive), { recursive, outRel: outRel.startsWith('..') ? '' : outRel });
      sel.forEach(function (v) { items.push({ name: v.name, rel: v.rel, src: path.join(abs, v.rel), outDir: outDir }); });
    } else {
      if (!batch.isVideoName(abs)) { items.push({ name: path.basename(abs), rel: abs, error: '不是影片副檔名（mp4／mkv／mov／webm／avi）' }); continue; }
      const outDir = outOpt ? path.resolve(outOpt) : path.join(path.dirname(abs), batch.DEFAULT_OUT_NAME);
      items.push({ name: path.basename(abs), rel: path.basename(abs), src: abs, outDir: outDir });
    }
  }
  if (!items.length) { console.error('輸入資料夾裡沒有影片'); process.exit(1); }

  // 1-b. 名稱範圍（--only／--skip）：不在範圍的列為跳過，並寫明原因
  const nameFilter = batch.filterByNames(items.filter(function (i) { return !i.error; }), { only: valueOf(args, '--only', ''), skip: valueOf(args, '--skip', '') });
  const droppedNames = nameFilter.dropped.map(function (d) { return { name: d.name, reason: d.reason }; });
  const keptSet = new Set(nameFilter.keep.map(function (i) { return i; }));
  const kept = items.filter(function (i) { return i.error || keptSet.has(i); });

  // 2. 續跑判斷＋逐檔執行
  const sizeOf = function (p) { try { return fs.statSync(p).size; } catch (_) { return 0; } };
  const runItems = kept.map(function (it) {
    if (it.error) return { name: it.name, skipReason: null, fail: it.error };
    const base = it.rel.replace(/\.[^./\\]+$/, '').split('/').join(' - ');
    it.base = base;
    if (!force) {
      const sizes = {};
      plan.deliver.forEach(function (f) { sizes[base + '.' + f] = sizeOf(path.join(it.outDir, base + '.' + f)); });
      if (batch.isComplete(base, plan.deliver, sizes)) return { name: it.name, skipReason: '已完成（續跑：' + plan.deliver.join('、') + ' 都在）' };
    }
    return { name: it.name, skipReason: null, item: it };
  });
  console.log('共 ' + runItems.length + ' 項（影片與路徑）');

  // 錯誤項目（找不到、副檔名不對）直接記成失敗，其他逐檔獨立執行
  const queue = runItems.map(function (r) { return r.fail ? { name: r.name, skipReason: null, _err: r.fail } : r; });
  batch.runBatch(queue,
    async function (it) {
      if (it._err) throw new Error(it._err);
      const item = it.item;
      const r = await processVideo(item.src, item.outDir, item.base, {
        python: python, soffice: soffice, work: path.join(item.outDir, '.work', item.base),
        deliver: plan.deliver, build: plan.build, pptxKept: plan.pptxKept, whisper: whisper, plan: planOpt,
        onLog: function (l) { console.log('  ' + l); }
      });
      if (!keepWork) {
        fs.rmSync(path.join(item.outDir, '.work', item.base), { recursive: true, force: true });
        try { fs.rmdirSync(path.join(item.outDir, '.work')); } catch (_) { /* 還有別支的中間檔就保留 */ }
      }
      return r.files;
    },
    function (line) { console.log(line); }
  ).then(function (summary) {
    summary.skipped = droppedNames.concat(summary.skipped);
    console.log('\n' + batch.formatSummary(summary));
    if (summary.failed.length) process.exitCode = 1;
  });
}

try { main(); } catch (e) { console.error('[video-report] ' + (e && e.message || e)); process.exit(1); }
