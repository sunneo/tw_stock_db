// 自動產生：由 build-assistant.js 從 renderer/video-report/ 產生（pipeline.js），請改原檔，不要手改這個副本。
// pipeline.js — 單一影片：ffprobe 長度 → ffmpeg 場景變化 → faster-whisper 逐字稿 → 關鍵影格 → build_report.py（pptx／docx／pdf）。
// 非同步（子行程用 spawn，不阻塞呼叫端）：命令列與桌面版主行程共用這一份。
// 來源：renderer/video-report/。建置時 build-assistant.js 會產生根目錄的扁平副本 video-report-pipeline.js（熱更新用），不要手改副本。
// 注意：根目錄副本沒有 .py 檔，呼叫端要傳 o.pyDir（含 transcribe.py、build_report.py 的資料夾，見 video-report-py.js 的 ensure）。
//
// 診斷資訊：processVideo 成功時回傳 diag（環境事實＋每個階段的結果與耗時）；失敗時丟出的 Error 帶 err.diag
// （失敗的階段、退出碼、stderr 尾段、已完成的階段）。工具找不到時一律寫「找不到＋原因」，不丟例外。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const core = require('./video-report-core.js');

// 建置時會把下面這一行改成 null（根目錄副本沒有 .py），命令列則用本檔旁邊的 .py
const pyDirDefault = null;

function errTail(s, n) { return String(s || '').slice(-(n || 600)).trim(); }
function uniq(list) { const seen = {}; return list.filter(function (x) { if (!x || seen[x]) return false; seen[x] = true; return true; }); }

// 子行程（串流）：失敗時的 Error 帶 code、stderr 尾段與指令，給診斷用
function runAsync(cmd, args) {
  return new Promise(function (resolve, reject) {
    let child;
    try { child = spawn(cmd, args, { windowsHide: true }); } catch (e) { reject(e); return; }
    let out = '', err = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', function (d) { out += d; });
    child.stderr.on('data', function (d) { err += d; if (err.length > 2000000) err = err.slice(-1000000); });
    child.on('error', function (e) {
      const rej = new Error(e.code === 'ENOENT' ? '找不到指令 ' + cmd + '（PATH 上沒有，或路徑不對）' : String(e.message || e));
      rej.cmd = cmd; rej.code = null; rej.spawnError = e.code || 'error'; rej.stderr = err; reject(rej);
    });
    child.on('close', function (code) {
      if (code === 0) resolve({ stdout: out, stderr: err });
      else {
        const rej = new Error(path.basename(cmd) + ' 結束碼 ' + code + '：' + errTail(err, 400));
        rej.cmd = cmd; rej.exitCode = code; rej.stderr = errTail(err, 1200); reject(rej);
      }
    });
  });
}

// 同步探測：找得到、跑得起來與版本第一行；失敗回傳原因（不丟例外）。timeout 短，不會卡住
function probeCmd(cmd, args) {
  const r = { cmd: cmd, found: false, path: null, version: null, reason: null };
  let res;
  try { res = spawnSync(cmd, args, { windowsHide: true, timeout: 8000, encoding: 'utf8' }); }
  catch (e) { r.reason = '執行失敗：' + String((e && e.message) || e); return r; }
  if (res.error) { r.reason = res.error.code === 'ENOENT' ? '找不到指令（PATH 上沒有這個名稱）' : '執行失敗：' + String(res.error.message || res.error); return r; }
  if (res.status !== 0) { r.reason = '結束碼 ' + res.status + '：' + errTail(res.stderr || res.stdout, 200); return r; }
  r.found = true; r.path = cmd;
  r.version = String(res.stdout || res.stderr || '').trim().split(/\r?\n/)[0].slice(0, 160);
  return r;
}

// Python：給的名稱找不到就依序試 python3、python（Linux 常只有 python3；Windows 常只有 python）
function pythonCandidates(given) {
  return uniq([given, 'python3', 'python']);
}
function resolvePython(given) {
  const tried = [];
  for (const c of pythonCandidates(given || 'python')) {
    const p = probeCmd(c, ['--version']);
    tried.push(p);
    if (p.found) return { cmd: c, probe: p, tried: tried };
  }
  return { cmd: null, probe: null, tried: tried };
}

// LibreOffice：Windows 預設路徑、PATH 上的 soffice／libreoffice、Linux／macOS 常見路徑。
// 只查檔案是否存在（或用 where／which 查 PATH），不啟動 soffice（避免留下殘留行程，見 doctor.js 的說明）。
function sofficeCandidates(given) {
  const list = [];
  if (given && given !== 'soffice') list.push(given);
  if (process.platform === 'win32') list.push('C:/Program Files/LibreOffice/program/soffice.exe', 'C:/Program Files (x86)/LibreOffice/program/soffice.exe');
  list.push('soffice', 'libreoffice');
  if (process.platform === 'linux') list.push('/usr/bin/soffice', '/usr/bin/libreoffice', '/snap/bin/libreoffice', '/opt/libreoffice/program/soffice');
  if (process.platform === 'darwin') list.push('/Applications/LibreOffice.app/Contents/MacOS/soffice');
  return uniq(list);
}
function locateSoffice(given) {
  const tried = [];
  for (const c of sofficeCandidates(given)) {
    if (c.indexOf('/') >= 0 || c.indexOf('\\') >= 0) {
      const ok = fs.existsSync(c);
      tried.push({ cmd: c, found: ok, path: ok ? c : null, reason: ok ? null : '檔案不存在' });
      if (ok) return { cmd: c, found: true, path: c, version: '未檢查（不啟動 LibreOffice，避免殘留行程）', reason: null, tried: tried };
    } else {
      const w = spawnSync(process.platform === 'win32' ? 'where' : 'which', [c], { windowsHide: true, timeout: 5000, encoding: 'utf8' });
      const first = String(w.stdout || '').trim().split(/\r?\n/)[0];
      const ok = w.status === 0 && !!first;
      tried.push({ cmd: c, found: ok, path: ok ? first : null, reason: ok ? null : '不在 PATH 上' });
      if (ok) return { cmd: c, found: true, path: first, version: '未檢查（不啟動 LibreOffice，避免殘留行程）', reason: null, tried: tried };
    }
  }
  return { cmd: null, found: false, path: null, version: null, reason: '找不到 LibreOffice（試過：' + tried.map(function (t) { return t.cmd; }).join('、') + '）', tried: tried };
}

// 環境事實（給診斷用）：作業系統、Node、Python、ffmpeg、ffprobe、LibreOffice 實際找到的路徑與版本
function diagnoseEnv(o) {
  const py = resolvePython(o && o.python);
  return {
    platform: process.platform, arch: process.arch, osRelease: os.release(), node: process.version,
    python: py.found ? { cmd: py.cmd, path: py.cmd, version: py.probe.version } : { cmd: null, reason: '找不到 Python（試過：' + py.tried.map(function (t) { return t.cmd + '→' + (t.reason || '') ; }).join('；') + '）' },
    ffmpeg: probeCmd('ffmpeg', ['-version']),
    ffprobe: probeCmd('ffprobe', ['-version']),
    soffice: locateSoffice(o && o.soffice),
  };
}

// 階段紀錄：每個階段一筆 {name, ok, ms, error?, exitCode?, stderr?}；失敗時把已完成的階段與失敗資訊掛在錯誤上
async function stage(log, name, fn) {
  const t0 = Date.now();
  try {
    const v = await fn();
    log.push({ name: name, ok: true, ms: Date.now() - t0 });
    return v;
  } catch (e) {
    const rec = { name: name, ok: false, ms: Date.now() - t0, error: String((e && e.message) || e) };
    if (e && e.exitCode !== undefined && e.exitCode !== null) rec.exitCode = e.exitCode;
    if (e && e.stderr) rec.stderr = errTail(e.stderr, 800);
    if (e && e.cmd) rec.cmd = e.cmd;
    log.push(rec);
    const err = e instanceof Error ? e : new Error(String(e));
    err.stage = name; err.stages = log.slice();
    err.exitCode = rec.exitCode !== undefined ? rec.exitCode : null; err.stderr = rec.stderr || null; err.cmd = rec.cmd || null;
    throw err;
  }
}

// opts: { python, soffice, work, deliver:[格式], build:{pptx,docx,pdf}, pptxKept, whisper:{model,device,compute,language,noMultilingual}, pyDir, onLog }
// 回傳 Promise<{ files:{pptx?,docx?,pdf?}, slides, durationSec, sceneCandidates, diag }>
async function processVideo(video, outDir, base, opts) {
  const o = opts || {};
  const absVideo = path.resolve(video);
  const pyDir = o.pyDir || pyDirDefault;
  const stages = [];
  const env = diagnoseEnv(o);
  const diag = function (extra) { return Object.assign({ env: env, stages: stages.slice(), video: absVideo, outDir: path.resolve(outDir || '.') }, extra || {}); };
  try {
    if (!pyDir) throw new Error('缺少 pyDir（含 transcribe.py、build_report.py 的資料夾）');
    if (!env.python.cmd) throw new Error('找不到 Python（' + env.python.reason + '）');
    const python = env.python.cmd;
    const soffice = env.soffice.cmd ? env.soffice.cmd : pickSoffice(o.soffice);
    const work = path.resolve(o.work);
    const build = o.build || { pptx: true, docx: true, pdf: true };
    const deliver = o.deliver || ['pptx', 'docx', 'pdf'];
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    const duration = await stage(stages, 'probe', async function () {
      const probe = await runAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', absVideo]);
      const d = parseFloat(String(probe.stdout).trim());
      if (!isFinite(d) || d <= 0) throw new Error('ffprobe 讀不到影片長度（檔案可能損壞）');
      return d;
    });

    const sceneTimes = await stage(stages, 'scene', async function () {
      const scene = await runAsync('ffmpeg', ['-hide_banner', '-nostats', '-i', absVideo, '-an', '-vf',
        "select='gt(scene," + core.SCENE_THRESHOLD + ")',showinfo", '-f', 'null', '-']);
      return core.parseSceneTimes(scene.stderr);
    });

    const tJson = path.join(work, 'transcript.json');
    const wh = o.whisper || {};
    const whArgs = ['--model', wh.model || 'base', '--device', wh.device || 'auto', '--compute', wh.compute || 'auto', '--language', wh.language || 'auto'];
    if (wh.noMultilingual) whArgs.push('--no-multilingual');
    const tr = await stage(stages, 'transcribe', async function () {
      const tr0 = await runAsync(python, ['-X', 'utf8', path.join(pyDir, 'transcribe.py'), absVideo, tJson].concat(whArgs));
      if (o.onLog) o.onLog(String(tr0.stdout || '').trim().split(/\r?\n/).pop() || '');
      return JSON.parse(fs.readFileSync(tJson, 'utf8'));
    });

    const plan0 = core.buildPlan(sceneTimes, duration, tr.segments);
    const slides = await stage(stages, 'keyframes', async function () {
      const out = [];
      for (const s of plan0.slides) {
        const img = path.join(work, 'slide-' + String(s.index).padStart(3, '0') + '.jpg');
        await runAsync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', absVideo, '-ss', String(s.start), '-frames:v', '1', '-q:v', '3', img]);
        out.push(Object.assign({}, s, { image: img, timeLabel: { start: core.fmtTime(s.start), end: core.fmtTime(s.end) } }));
      }
      return out;
    });

    // pptx 若只為了 pdf 而產：不保留時放在工作資料夾
    const pptxPath = (build.pptx && deliver.indexOf('pptx') >= 0) || (build.pdf && o.pptxKept)
      ? path.join(outDir, base + '.pptx') : path.join(work, base + '.pptx');
    const plan = {
      title: base, durationLabel: core.fmtTime(duration), slides: slides, transcript: plan0.transcript,
      build: build, paths: { pptx: pptxPath, docx: path.join(outDir, base + '.docx'), pdfDir: outDir }
    };
    const planPath = path.join(work, 'plan.json');
    await stage(stages, 'plan', async function () { fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8'); });

    const built = await stage(stages, 'build', async function () {
      const out = await runAsync(python, ['-X', 'utf8', path.join(pyDir, 'build_report.py'), planPath, soffice]);
      const last = String(out.stdout).trim().split(/\r?\n/).pop();
      try { return { made: JSON.parse(last), stderr: errTail(out.stderr, 800) }; }
      catch (e) { const bad = new Error('build_report.py 的輸出不是結果 JSON：' + errTail(last, 200)); bad.stderr = errTail(out.stderr, 800); throw bad; }
    });
    const made = built.made;
    const files = {};
    // 每個要交付的格式各一筆：有沒有檔、路徑、是否確實存在
    deliver.forEach(function (k) {
      const p = made[k] || null;
      const exists = !!(p && fs.existsSync(p));
      stages.push({ name: k, ok: exists, path: p, error: exists ? null : (p ? '回報的檔不存在：' + p : 'build_report.py 沒有回傳這個格式') });
    });
    ['pptx', 'docx', 'pdf'].forEach(function (k) { if (made[k]) files[k] = made[k]; });
    return { files: files, slides: slides.length, durationSec: duration, sceneCandidates: sceneTimes.length, diag: diag({ buildStderr: built.stderr, pythonCmd: python, sofficeCmd: soffice }) };
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    err.diag = diag({ failedStage: err.stage || null, exitCode: err.exitCode !== undefined ? err.exitCode : null, stderr: err.stderr || null, failedCmd: err.cmd || null });
    throw err;
  }
}

// 沒有找到 LibreOffice 時的舊行為：沿用 soffice 名稱（由 PATH 解析）
function pickSoffice(given) {
  if (given && given !== 'soffice') return given;
  const win = 'C:/Program Files/LibreOffice/program/soffice.exe';
  return process.platform === 'win32' && fs.existsSync(win) ? win : 'soffice';
}

module.exports = { processVideo: processVideo, pickSoffice: pickSoffice, diagnoseEnv: diagnoseEnv, resolvePython: resolvePython, locateSoffice: locateSoffice, pythonCandidates: pythonCandidates, sofficeCandidates: sofficeCandidates, probeCmd: probeCmd };
