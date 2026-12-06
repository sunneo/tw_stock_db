// 自動產生：由 build-assistant.js 從 renderer/video-report/ 產生（pipeline.js），請改原檔，不要手改這個副本。
// pipeline.js — 單一影片：ffprobe 長度 → ffmpeg 場景變化 → faster-whisper 逐字稿 → 關鍵影格 → build_report.py（pptx／docx／pdf）。
// 非同步（子行程用 spawn，不阻塞呼叫端）：命令列與桌面版主行程共用這一份。
// 來源：renderer/video-report/。建置時 build-assistant.js 會產生根目錄的扁平副本 video-report-pipeline.js（熱更新用），不要手改副本。
// 注意：根目錄副本沒有 .py 檔，呼叫端要傳 o.pyDir（含 transcribe.py、build_report.py 的資料夾，見 video-report-py.js 的 ensure）。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const core = require('./video-report-core.js');

// 建置時會把下面這一行改成 null（根目錄副本沒有 .py），命令列則用本檔旁邊的 .py
const pyDirDefault = null;

function runAsync(cmd, args) {
  return new Promise(function (resolve, reject) {
    let child;
    try { child = spawn(cmd, args, { windowsHide: true }); } catch (e) { reject(e); return; }
    let out = '', err = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', function (d) { out += d; });
    child.stderr.on('data', function (d) { err += d; if (err.length > 2000000) err = err.slice(-1000000); });
    child.on('error', reject);
    child.on('close', function (code) {
      if (code === 0) resolve({ stdout: out, stderr: err });
      else reject(new Error(path.basename(cmd) + ' 結束碼 ' + code + '：' + String(err).slice(-400).trim()));
    });
  });
}

// LibreOffice：Windows 預設路徑（找得到就用，否則用 PATH 上的 soffice）
function pickSoffice(given) {
  if (given && given !== 'soffice') return given;
  const win = 'C:/Program Files/LibreOffice/program/soffice.exe';
  return process.platform === 'win32' && fs.existsSync(win) ? win : 'soffice';
}

// opts: { python, soffice, work, deliver:[格式], build:{pptx,docx,pdf}, pptxKept, whisper:{model,device,compute,language,noMultilingual}, pyDir, onLog }
// 回傳 Promise<{ files:{pptx?,docx?,pdf?}, slides, durationSec, sceneCandidates }>
async function processVideo(video, outDir, base, opts) {
  const o = opts || {};
  const absVideo = path.resolve(video);
  const pyDir = o.pyDir || pyDirDefault;
  if (!pyDir) throw new Error('缺少 pyDir（含 transcribe.py、build_report.py 的資料夾）');
  const python = o.python || 'python';
  const soffice = pickSoffice(o.soffice);
  const work = path.resolve(o.work);
  const build = o.build || { pptx: true, docx: true, pdf: true };
  const deliver = o.deliver || ['pptx', 'docx', 'pdf'];
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const probe = await runAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', absVideo]);
  const duration = parseFloat(String(probe.stdout).trim());
  if (!isFinite(duration) || duration <= 0) throw new Error('ffprobe 讀不到影片長度（檔案可能損壞）');

  const scene = await runAsync('ffmpeg', ['-hide_banner', '-nostats', '-i', absVideo, '-an', '-vf',
    "select='gt(scene," + core.SCENE_THRESHOLD + ")',showinfo", '-f', 'null', '-']);
  const sceneTimes = core.parseSceneTimes(scene.stderr);

  const tJson = path.join(work, 'transcript.json');
  const wh = o.whisper || {};
  const whArgs = ['--model', wh.model || 'base', '--device', wh.device || 'auto', '--compute', wh.compute || 'auto', '--language', wh.language || 'auto'];
  if (wh.noMultilingual) whArgs.push('--no-multilingual');
  const tr0 = await runAsync(python, ['-X', 'utf8', path.join(pyDir, 'transcribe.py'), absVideo, tJson].concat(whArgs));
  if (o.onLog) o.onLog(String(tr0.stdout || '').trim().split(/\r?\n/).pop() || '');
  const tr = JSON.parse(fs.readFileSync(tJson, 'utf8'));

  const plan0 = core.buildPlan(sceneTimes, duration, tr.segments);
  const slides = [];
  for (const s of plan0.slides) {
    const img = path.join(work, 'slide-' + String(s.index).padStart(3, '0') + '.jpg');
    await runAsync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', absVideo, '-ss', String(s.start), '-frames:v', '1', '-q:v', '3', img]);
    slides.push(Object.assign({}, s, { image: img, timeLabel: { start: core.fmtTime(s.start), end: core.fmtTime(s.end) } }));
  }

  // pptx 若只為了 pdf 而產：不保留時放在工作資料夾
  const pptxPath = (build.pptx && deliver.indexOf('pptx') >= 0) || (build.pdf && o.pptxKept)
    ? path.join(outDir, base + '.pptx') : path.join(work, base + '.pptx');
  const plan = {
    title: base, durationLabel: core.fmtTime(duration), slides: slides, transcript: plan0.transcript,
    build: build, paths: { pptx: pptxPath, docx: path.join(outDir, base + '.docx'), pdfDir: outDir }
  };
  const planPath = path.join(work, 'plan.json');
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');
  const out = await runAsync(python, ['-X', 'utf8', path.join(pyDir, 'build_report.py'), planPath, soffice]);
  const made = JSON.parse(String(out.stdout).trim().split(/\r?\n/).pop());
  const files = {};
  ['pptx', 'docx', 'pdf'].forEach(function (k) { if (made[k]) files[k] = made[k]; });
  return { files: files, slides: slides.length, durationSec: duration, sceneCandidates: sceneTimes.length };
}

module.exports = { processVideo: processVideo, pickSoffice: pickSoffice };
