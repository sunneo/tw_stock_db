// pipeline.js — 單一影片：ffprobe 長度 → ffmpeg 場景變化 → faster-whisper 逐字稿 → 關鍵影格 → build_report.py（pptx／docx／pdf）。
// 只做一支影片；批次（逐檔獨立、續跑、清單）在 scripts/video-report.js 與 renderer/src/media/video_report_batch_core.js。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const core = require('./video_report_core.js');

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, Object.assign({ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }, opts || {}));
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(path.basename(cmd) + ' 結束碼 ' + r.status + '：' + String(r.stderr || '').slice(-400).trim());
  return r;
}

// opts: { python, soffice, work, deliver:[格式], build:{pptx,docx,pdf}, pptxKept }
// 回傳 { files:{pptx?,docx?,pdf?}, slides, durationSec }
function processVideo(video, outDir, base, opts) {
  const o = opts || {};
  const absVideo = path.resolve(video);
  const scriptDir = __dirname;
  const work = path.resolve(o.work);
  const build = o.build || { pptx: true, docx: true, pdf: true };
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const probe = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', absVideo]);
  const duration = parseFloat(String(probe.stdout).trim());
  if (!isFinite(duration) || duration <= 0) throw new Error('ffprobe 讀不到影片長度（檔案可能損壞）');

  const scene = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', absVideo, '-an', '-vf',
    "select='gt(scene," + core.SCENE_THRESHOLD + ")',showinfo", '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const sceneTimes = core.parseSceneTimes(scene.stderr);

  const tJson = path.join(work, 'transcript.json');
  const wh = o.whisper || {};
  const whArgs = ['--model', wh.model || 'base', '--device', wh.device || 'auto', '--compute', wh.compute || 'auto', '--language', wh.language || 'auto'];
  if (wh.noMultilingual) whArgs.push('--no-multilingual');
  const tr0 = run(o.python, ['-X', 'utf8', path.join(scriptDir, 'transcribe.py'), absVideo, tJson].concat(whArgs));
  if (o.onLog) o.onLog(String(tr0.stdout || '').trim().split(/\r?\n/).pop() || '');
  const tr = JSON.parse(fs.readFileSync(tJson, 'utf8'));

  const plan0 = core.buildPlan(sceneTimes, duration, tr.segments);
  const slides = plan0.slides.map(function (s) {
    const img = path.join(work, 'slide-' + String(s.index).padStart(3, '0') + '.jpg');
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', absVideo, '-ss', String(s.start), '-frames:v', '1', '-q:v', '3', img]);
    return Object.assign({}, s, { image: img, timeLabel: { start: core.fmtTime(s.start), end: core.fmtTime(s.end) } });
  });

  // pptx 若只為了 pdf 而產：放在工作資料夾；保留時再複製到輸出資料夾（由 build_report 直接寫到 outDir）
  const pptxPath = (build.pptx && o.deliver.indexOf('pptx') >= 0) || (build.pdf && o.pptxKept)
    ? path.join(outDir, base + '.pptx') : path.join(work, base + '.pptx');
  const plan = {
    title: base, durationLabel: core.fmtTime(duration), slides: slides, transcript: plan0.transcript,
    build: build, paths: { pptx: pptxPath, docx: path.join(outDir, base + '.docx'), pdfDir: outDir }
  };
  const planPath = path.join(work, 'plan.json');
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');
  const out = run(o.python, ['-X', 'utf8', path.join(scriptDir, 'build_report.py'), planPath, o.soffice]);
  const made = JSON.parse(String(out.stdout).trim().split(/\r?\n/).pop());
  // 只為了 pdf 而產、且不保留的 pptx：不放進輸出資料夾（上面已把它寫在工作資料夾）
  const files = {};
  ['pptx', 'docx', 'pdf'].forEach(function (k) { if (made[k]) files[k] = made[k]; });
  return { files: files, slides: slides.length, durationSec: duration, sceneCandidates: sceneTimes.length };
}

module.exports = { processVideo: processVideo };
