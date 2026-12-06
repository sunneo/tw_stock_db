#!/usr/bin/env node
// video-report.js — 影片 → 逐字稿＋關鍵影格 → .pptx／.docx／.pdf（pdf 由 pptx 經 LibreOffice 轉出）。
// 用法：node scripts/video-report.js <影片> <輸出資料夾> [--base 檔名] [--python 路徑] [--soffice 路徑] [--work 暫存資料夾]
// 三個檔案同名放在輸出資料夾；中間檔（關鍵影格 jpg、plan.json、逐字稿 json）放在 --work（預設 <輸出資料夾>/.<檔名>-work）。
// 規則見 renderer/src/media/video_report_core.js 檔頭。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const core = require('../renderer/src/media/video_report_core.js');

function argOf(args, name, def) { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; }

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, Object.assign({ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }, opts || {}));
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(cmd + ' 結束碼 ' + r.status + '：' + String(r.stderr || '').slice(-600));
  return r;
}

function main() {
  const args = process.argv.slice(2);
  const video = args[0], outDir = args[1];
  if (!video || !outDir) { console.error('用法：node scripts/video-report.js <影片> <輸出資料夾> [--base 檔名]'); process.exit(2); }
  const absVideo = path.resolve(video), absOut = path.resolve(outDir);
  const base = argOf(args, '--base', path.parse(absVideo).name);
  const python = argOf(args, '--python', 'python');
  const soffice = argOf(args, '--soffice', 'soffice');
  const work = path.resolve(argOf(args, '--work', path.join(absOut, '.' + base + '-work')));
  const scriptDir = __dirname;
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(absOut, { recursive: true });

  // 1. 長度
  const probe = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', absVideo]);
  const duration = parseFloat(String(probe.stdout).trim());
  if (!isFinite(duration) || duration <= 0) throw new Error('ffprobe 讀不到影片長度');

  // 2. 場景變化時間點（showinfo 把 pts_time 寫在 stderr）
  const scene = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', absVideo, '-an', '-vf',
    "select='gt(scene," + core.SCENE_THRESHOLD + ")',showinfo", '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const sceneTimes = core.parseSceneTimes(scene.stderr);

  // 3. 逐字稿（faster-whisper，離線）
  const tJson = path.join(work, 'transcript.json');
  run(python, ['-X', 'utf8', path.join(scriptDir, 'video-report', 'transcribe.py'), absVideo, tJson], { stdio: ['ignore', 'pipe', 'pipe'] });
  const tr = JSON.parse(fs.readFileSync(tJson, 'utf8'));

  // 4. 規則決定關鍵影格與投影片
  const plan0 = core.buildPlan(sceneTimes, duration, tr.segments);

  // 5. 逐張抽取關鍵影格（-ss 放在 -i 後，精準到幀）
  const slides = plan0.slides.map(function (s) {
    const img = path.join(work, 'slide-' + String(s.index).padStart(3, '0') + '.jpg');
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', absVideo, '-ss', String(s.start), '-frames:v', '1', '-q:v', '3', img]);
    return Object.assign({}, s, { image: img, timeLabel: { start: core.fmtTime(s.start), end: core.fmtTime(s.end) } });
  });

  // 6. 計畫 → python 產生 pptx／docx，並把 pptx 轉 pdf
  const plan = { title: base, durationLabel: core.fmtTime(duration), slides: slides, transcript: plan0.transcript };
  const planPath = path.join(work, 'plan.json');
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');
  const out = run(python, ['-X', 'utf8', path.join(scriptDir, 'video-report', 'build_report.py'), planPath, absOut, base, soffice]);
  process.stdout.write(out.stdout);
  console.log(JSON.stringify({ slides: slides.length, sceneCandidates: sceneTimes.length, durationSec: duration }));
}

try { main(); } catch (e) { console.error('[video-report] ' + (e && e.message || e)); process.exit(1); }
