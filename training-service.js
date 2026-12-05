'use strict';
// 訓練背景服務：工作佇列（一次一個、其餘排隊、可取消）、行程管理、心跳與狀態檔、續訓守門、重啟後找回。
// 純 node、無相依、不碰 DOM／Electron；由 main-ext.js 注入 python 路徑與腳本路徑。
// 設計見 desktop-app/docs/DESIGN.training-service.md。
//
// 對外介面（每個回傳都是 { ok, ... }；不拋例外，錯誤轉成 { ok:false, code, message }）：
//   start(job) | cancel(id) | status(id) | list() | readEvents(id, fromSeq, limit) | dispose()
//
// 關鍵防護：
//   - 子行程 stdout 導向檔案 stdout.log；服務只用有上限的分段讀取，逐行過濾（只收白名單 JSON 事件），
//     單行上限、總位元組上限（超過即停止行程），事件數上限（EventLog 端）。
//   - 行程用 taskkill /T /F（Windows）或 kill（其他）整棵殺掉；取消與逾時都會同步確認。
//   - 狀態檔原子寫入（tmp＋rename）；寫失敗降級一次、不循環。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const { StringDecoder } = require('string_decoder');
const { EventLog, clampText, redact, firstLine } = require('./training-event-log.js');

const LIMITS = {
  maxRunning: 1,
  maxQueue: 20,
  listMax: 100,
  listScan: 500,
  pathMax: 260,
  stepsMax: 10000000,
  timeoutMaxMs: 7 * 24 * 3600 * 1000,
  defaultTimeoutMs: 6 * 3600 * 1000,
  lineMaxBytes: 8192,
  readChunk: 64 * 1024,
  readChunksPerTick: 8
};
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TERMINAL = { done: 1, failed: 1, cancelled: 1, lost: 1 };
const PRED = ['epsilon', 'sample', 'v_prediction'];
const BETA = ['linear', 'squaredcos_cap_v2'];

function err(code, message) { return { ok: false, code: code, message: clampText(redact(message), 200) }; }

function isInt(v, lo, hi) { return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi; }

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function writeJsonAtomic(p, obj) {
  const tmp = p + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
  fs.renameSync(tmp, p);
}

function pidAlive(pid) {
  if (!isInt(pid, 1, 2147483647)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

// 預設殺行程樹：Windows 用 taskkill /T /F；其他平台 SIGKILL 本身。
function defaultKillTree(pid) {
  if (!isInt(pid, 1, 2147483647)) return;
  if (process.platform === 'win32') {
    cp.spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000, stdio: 'ignore' });
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch (_) { /* 已結束 */ }
  }
}

// 把工作規格正規化：只收白名單欄位，型別與範圍都檢查。回傳 { ok, job } 或 { ok:false, code, message }。
function normalizeJob(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return err('BAD_SPEC', '規格必須是物件');
  const kind = spec.kind === undefined ? 'diffusion' : spec.kind;
  if (kind !== 'diffusion') return err('BAD_KIND', '目前只支援 kind=diffusion');
  for (const k of ['runDir', 'data']) {
    const v = spec[k];
    if (typeof v !== 'string' || !v || v.length > LIMITS.pathMax || /[\r\n\u0000]/.test(v) || !path.isAbsolute(v)) {
      return err('BAD_PATH', k + ' 必須是絕對路徑（≤' + LIMITS.pathMax + ' 字元、無換行）');
    }
  }
  const job = {
    kind: 'diffusion',
    runDir: path.normalize(spec.runDir),
    data: path.normalize(spec.data),
    steps: spec.steps === undefined ? 1000 : spec.steps,
    seed: spec.seed === undefined ? 1 : spec.seed,
    pred: spec.pred === undefined ? 'epsilon' : spec.pred,
    beta: spec.beta === undefined ? 'linear' : spec.beta,
    lr: spec.lr === undefined ? 1e-4 : spec.lr,
    batch: spec.batch === undefined ? 16 : spec.batch,
    T: spec.T === undefined ? 1000 : spec.T,
    ckptEvery: spec.ckptEvery === undefined ? 1000 : spec.ckptEvery,
    resume: spec.resume === true,
    timeoutMs: spec.timeoutMs === undefined ? LIMITS.defaultTimeoutMs : spec.timeoutMs
  };
  if (!isInt(job.steps, 1, LIMITS.stepsMax)) return err('BAD_STEPS', 'steps 必須是 1 到 ' + LIMITS.stepsMax + ' 的整數');
  if (!isInt(job.seed, 0, 2147483647)) return err('BAD_SEED', 'seed 必須是 0 到 2147483647 的整數');
  if (!PRED.includes(job.pred)) return err('BAD_PRED', 'pred 必須是 ' + PRED.join('、'));
  if (!BETA.includes(job.beta)) return err('BAD_BETA', 'beta 必須是 ' + BETA.join('、'));
  if (typeof job.lr !== 'number' || !(job.lr > 0 && job.lr < 1)) return err('BAD_LR', 'lr 必須在 (0,1)');
  if (!isInt(job.batch, 1, 4096)) return err('BAD_BATCH', 'batch 必須是 1 到 4096 的整數');
  if (!isInt(job.T, 1, 10000)) return err('BAD_T', 'T 必須是 1 到 10000 的整數');
  if (!isInt(job.ckptEvery, 1, 1000000)) return err('BAD_CKPT', 'ckptEvery 必須是 1 到 1000000 的整數');
  if (!isInt(job.timeoutMs, 1000, LIMITS.timeoutMaxMs)) return err('BAD_TIMEOUT', 'timeoutMs 超出範圍');
  if (spec.id !== undefined && (typeof spec.id !== 'string' || !ID_RE.test(spec.id))) return err('BAD_ID', 'id 只能是英數、底線、連字號（≤64）');
  return { ok: true, job: job, id: spec.id };
}

// 組訓練命令：只用白名單參數，數字與列舉值已在 normalizeJob 驗過，不拼接任何自由字串。
function defaultBuildCommand(job, cfg) {
  const args = ['-X', 'utf8', cfg.scriptPath,
    '--run-dir', job.runDir, '--data', job.data,
    '--steps', String(job.steps), '--seed', String(job.seed), '--pred', job.pred, '--beta', job.beta,
    '--lr', String(job.lr), '--batch', String(job.batch), '--T', String(job.T), '--ckpt-every', String(job.ckptEvery)];
  return { file: cfg.pythonPath, args: args, cwd: path.dirname(cfg.scriptPath) };
}

// 設定指紋：不含 steps／timeout／resume／id（續訓可加步數）；與 python 端的檢查點指紋是另外一層防護。
function configHash(job) {
  const keys = ['kind', 'runDir', 'data', 'seed', 'pred', 'beta', 'lr', 'batch', 'T', 'ckptEvery'];
  const o = {};
  for (const k of keys) o[k] = job[k];
  return crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
}

function hasCheckpoint(runDir) {
  try {
    return fs.readdirSync(runDir).some((x) => /^step\d+$/.test(x));
  } catch (_) { return false; }
}

function createTrainingService(opts) {
  const o = Object.assign({
    baseDir: null,
    pythonPath: 'python',
    scriptPath: null,
    buildCommand: defaultBuildCommand,
    spawn: cp.spawn,
    killTree: defaultKillTree,
    now: function () { return Date.now(); },
    pollMs: 1000,
    heartbeatMs: 5000,
    staleMs: 60000,
    rawMaxBytes: 64 * 1024 * 1024,
    recover: true,
    autoPoll: true,
    onError: function () {},
    onEvent: null,
    eventOpts: {}
  }, opts || {});

  if (!o.baseDir) throw new Error('baseDir 必填');
  const jobsDir = path.join(o.baseDir, 'jobs');
  const jobs = new Map();      // id -> state（記憶體索引；權威來源是 state.json）
  const active = new Map();    // id -> runtime（只在本行程內有 child 或 pid）
  const logs = new Map();      // id -> EventLog
  const queue = [];            // 排隊中的 id
  let stateDegraded = false;
  let timer = null;

  function safe(fn) {
    try { return fn(); } catch (e) {
      try { o.onError('[訓練服務] 內部錯誤（已攔下）：' + clampText(redact(firstLine(e)), 160)); } catch (_) { /* 忽略 */ }
      return err('INTERNAL', '內部錯誤（已攔下）：' + firstLine(e));
    }
  }

  function jobDir(id) { return path.join(jobsDir, id); }
  function statePath(id) { return path.join(jobDir(id), 'state.json'); }
  function stdoutPath(id) { return path.join(jobDir(id), 'stdout.log'); }

  function saveState(id) {
    const st = jobs.get(id);
    if (!st) return;
    try {
      st.updatedAt = o.now();
      writeJsonAtomic(statePath(id), st);
    } catch (e) {
      if (!stateDegraded) {
        stateDegraded = true;
        try { o.onError('[訓練服務] 狀態檔寫入失敗，已降級（狀態只留在記憶體）：' + clampText(redact(firstLine(e)), 120)); } catch (_) { /* 忽略 */ }
      }
    }
  }

  function logOf(id) {
    let lg = logs.get(id);
    if (!lg) {
      lg = new EventLog(path.join(jobDir(id), 'events'), Object.assign({ onError: o.onError, now: o.now }, o.eventOpts));
      logs.set(id, lg);
    }
    return lg;
  }

  function emit(id, ev) {
    try {
      const r = logOf(id).append(Object.assign({ job: id }, ev));
      // 通知（給 IPC 推播）：只在寫進事件檔之後；通知失敗不影響事件本身。
      if (r.ok && typeof o.onEvent === 'function') { try { o.onEvent(r.rec); } catch (_) { /* 忽略 */ } }
      return r;
    } catch (e) { return { ok: false, code: 'LOG_DEGRADED' }; }
  }

  // 對外（訊息中心、IPC）的固定欄位：只有這七個，數值與字串都有上限。pid 等內部欄位不外露。
  function view(st) {
    return {
      id: st.id,
      state: st.status,
      step: Number.isInteger(st.step) ? st.step : 0,
      totalSteps: Number.isInteger(st.total) ? st.total : null,
      lastLoss: typeof st.lastLoss === 'number' && Number.isFinite(st.lastLoss) ? st.lastLoss : null,
      startedAt: st.startedAt || null,
      updatedAt: st.updatedAt || null,
      error: st.lastError ? clampText(redact(st.lastError), 200) : null
    };
  }

  // ---------- 啟動與佇列 ----------

  function start(spec) {
    return safe(() => {
      const n = normalizeJob(spec);
      if (!n.ok) return n;
      const job = n.job;
      const id = n.id || ('j' + crypto.createHash('sha256').update(configHash(job) + '|' + job.steps + '|' + job.timeoutMs).digest('hex').slice(0, 12));
      const existing = jobs.get(id);
      if (existing) {
        if (!TERMINAL[existing.status]) return { ok: true, id: id, state: existing.status, duplicate: true };
        return err('ALREADY_FINISHED', '工作 ' + id + ' 已結束（' + existing.status + '），要重跑請換 id 並設 resume');
      }
      for (const st of jobs.values()) {
        if (!TERMINAL[st.status] && st.runDir === job.runDir) return err('RUNDIR_BUSY', '同一個 runDir 已有進行中的工作：' + st.id);
      }
      const ckpt = hasCheckpoint(job.runDir);
      const cfgFile = path.join(job.runDir, 'service-config.json');
      if (!job.resume && ckpt) return err('CHECKPOINT_EXISTS', 'runDir 已有檢查點；要續訓請設 resume:true，否則換新的 runDir');
      if (job.resume && fs.existsSync(cfgFile)) {
        const prev = readJsonSafe(cfgFile);
        if (!prev || prev.hash !== configHash(job)) return err('CONFIG_MISMATCH', '設定與檢查點不符，拒絕續訓（請改用新的 runDir）');
      }
      if (queue.length >= LIMITS.maxQueue) return err('QUEUE_FULL', '佇列已滿（' + LIMITS.maxQueue + '）');
      fs.mkdirSync(jobDir(id), { recursive: true });
      const st = {
        id: id, kind: 'diffusion', status: 'queued', runDir: job.runDir, data: job.data,
        step: 0, total: job.steps, pid: null, startedAt: null, updatedAt: null, lastError: null, lastLoss: null,
        spec: job, configHash: configHash(job), heartbeatAt: null, exitCode: null
      };
      jobs.set(id, st);
      saveState(id);
      queue.push(id);
      pump();
      return { ok: true, id: id, state: st.status };
    });
  }

  function pump() {
    while (active.size < LIMITS.maxRunning && queue.length) {
      const id = queue.shift();
      const st = jobs.get(id);
      if (!st || st.status !== 'queued') continue;
      launch(id);
    }
  }

  function launch(id) {
    const st = jobs.get(id);
    let fd = null;
    try {
      const cmd = o.buildCommand(st.spec, { pythonPath: o.pythonPath, scriptPath: o.scriptPath });
      fd = fs.openSync(stdoutPath(id), 'w');
      // 不用 detached：Windows 上 detached 會另開主控台視窗（會搶焦點），之前已確認會出現。代價：應用程式異常結束時訓練行程會一起結束，重啟後只能看到 lost。
      const child = o.spawn(cmd.file, cmd.args, { cwd: cmd.cwd, stdio: ['ignore', fd, fd], windowsHide: true });
      const rt = newRuntime(id, child, child && child.pid);
      active.set(id, rt);
      st.status = 'running';
      st.pid = rt.pid || null;
      st.startedAt = o.now();
      st.heartbeatAt = st.startedAt;
      saveState(id);
      emit(id, { kind: 'start', total: st.total, lr: st.spec.lr, step: 0, message: st.spec.resume ? '續訓' : '開始' });
      child.on('error', (e) => { finishRun(id, 'failed', 'spawn 失敗：' + firstLine(e)); });
      child.on('exit', (code, signal) => { onChildExit(id, code, signal); });
      if (typeof child.unref === 'function') child.unref(); // 父行程不等它
    } catch (e) {
      st.status = 'failed';
      st.lastError = 'spawn 失敗：' + clampText(redact(firstLine(e)), 160);
      saveState(id);
      emit(id, { kind: 'error', message: st.lastError });
    } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) { /* 忽略 */ } }
    }
  }

  function newRuntime(id, child, pid) {
    return {
      id: id, child: child || null, pid: pid || null,
      offset: 0, rawBytes: 0, buf: '', skipping: false, decoder: new StringDecoder('utf8'),
      lines: 0, dropped: 0, lastOutputAt: o.now(), lastHeartbeatWrite: 0, staleReported: false,
      deadline: o.now() + (jobs.get(id).spec.timeoutMs || LIMITS.defaultTimeoutMs),
      finished: false, killReason: null, doneSeen: false
    };
  }

  function onChildExit(id, code, signal) {
    const rt = active.get(id);
    if (!rt || rt.finished) return;
    tailOnce(id, true);   // 行程已結束，輸出檔已定：全部讀完（仍受原始位元組上限）再判定
    if (rt.killReason) return finishRun(id, 'failed', rt.killReason);
    if (code === 0) return finishRun(id, 'done', null, code);
    const why = signal ? '行程被信號 ' + clampText(String(signal), 20) + ' 終止' : '行程退出碼 ' + code;
    finishRun(id, 'failed', why, code);
  }

  // 結束一次執行：殺行程（若還活著）、收尾狀態與事件、釋放名額。冪等。
  function finishRun(id, status, reason, exitCode) {
    const rt = active.get(id);
    const st = jobs.get(id);
    if (!st || TERMINAL[st.status]) { active.delete(id); return; }
    if (rt) {
      if (rt.finished) return;
      rt.finished = true;
      if (rt.pid && pidAlive(rt.pid)) { try { o.killTree(rt.pid); } catch (_) { /* 忽略 */ } }
      if (rt.child) tailOnce(id);
      active.delete(id);
    }
    st.status = status;
    st.pid = null;
    st.exitCode = exitCode === undefined ? null : exitCode;
    if (status === 'done') {
      if (!rt || !rt.doneSeen) emit(id, { kind: 'done', step: st.step });
    } else if (status === 'failed') {
      st.lastError = clampText(redact(reason || '失敗'), 200);
      emit(id, { kind: 'error', message: st.lastError, step: st.step });
    } else if (status === 'cancelled') {
      emit(id, { kind: 'anomaly', message: '已取消' });
    }
    saveState(id);
    pump();
  }

  // ---------- 讀 stdout（有上限、逐行過濾） ----------

  function tailOnce(id, drain) {
    const rt = active.get(id);
    if (!rt) return;
    let fd = null;
    try {
      const size = fs.statSync(stdoutPath(id)).size;
      if (size <= rt.offset) return;
      fd = fs.openSync(stdoutPath(id), 'r');
      const chunk = Buffer.alloc(LIMITS.readChunk);
      const maxIter = drain ? Infinity : LIMITS.readChunksPerTick;
      for (let i = 0; i < maxIter && rt.offset < size; i++) {
        const n = fs.readSync(fd, chunk, 0, Math.min(LIMITS.readChunk, size - rt.offset), rt.offset);
        if (n <= 0) break;
        rt.offset += n;
        rt.rawBytes += n;
        rt.lastOutputAt = o.now();
        rt.staleReported = false;
        consume(id, rt, rt.decoder.write(chunk.subarray(0, n)));
        if (rt.rawBytes > o.rawMaxBytes && !rt.killReason) {
          rt.killReason = '輸出超過上限（' + Math.round(o.rawMaxBytes / 1048576) + ' MB），已停止行程';
          emit(id, { kind: 'anomaly', message: rt.killReason, step: jobs.get(id).step });
          try { o.killTree(rt.pid); } catch (_) { /* 忽略 */ }
          return;
        }
      }
    } catch (e) {
      if (!rt.readErrNoted) {
        rt.readErrNoted = true;
        emit(id, { kind: 'anomaly', message: '讀取行程輸出失敗：' + firstLine(e) });
      }
    } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) { /* 忽略 */ } }
    }
  }

  function consume(id, rt, text) {
    let t = text;
    while (t.length) {
      if (rt.skipping) {
        const nl = t.indexOf('\n');
        if (nl < 0) return;
        t = t.slice(nl + 1);
        rt.skipping = false;
        continue;
      }
      const nl = t.indexOf('\n');
      if (nl < 0) {
        rt.buf += t;
        if (rt.buf.length > LIMITS.lineMaxBytes) { rt.buf = ''; rt.skipping = true; rt.dropped++; }
        return;
      }
      const line = rt.buf + t.slice(0, nl);
      rt.buf = '';
      t = t.slice(nl + 1);
      handleLine(id, rt, line);
    }
  }

  // 只收白名單事件；其他一律計數丟棄（不進事件檔）。
  function handleLine(id, rt, line) {
    rt.lines++;
    if (line.length > LIMITS.lineMaxBytes || line.charCodeAt(0) !== 123 /* { */) { rt.dropped++; return; }
    let ev;
    try { ev = JSON.parse(line); } catch (_) { rt.dropped++; return; }
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) { rt.dropped++; return; }
    const st = jobs.get(id);
    switch (ev.event) {
      case 'step': {
        if (!isInt(ev.step, 0, LIMITS.stepsMax)) { rt.dropped++; return; }
        st.step = ev.step;
        st.heartbeatAt = o.now();
        saveState(id); // 步數要立刻落到狀態檔：重啟後判斷是否完成靠它
        emit(id, { kind: 'step', step: ev.step, total: st.total });
        if (typeof ev.loss === 'number' && Number.isFinite(ev.loss)) {
          st.lastLoss = ev.loss;
          emit(id, { kind: 'loss', step: ev.step, total: st.total, loss: ev.loss });
        }
        return;
      }
      case 'resume': {
        if (!isInt(ev.step, 0, LIMITS.stepsMax)) { rt.dropped++; return; }
        st.step = ev.step;
        emit(id, { kind: 'start', step: ev.step, total: st.total, message: '續訓自第 ' + ev.step + ' 步' });
        return;
      }
      case 'eval': {
        if (typeof ev.score !== 'number' || !Number.isFinite(ev.score)) { rt.dropped++; return; }
        emit(id, { kind: 'eval', evalName: String(ev.evalName || '未命名'), score: ev.score, passed: ev.passed === true, step: st.step });
        return;
      }
      case 'done': {
        rt.doneSeen = true;
        emit(id, { kind: 'done', step: st.step });
        return;
      }
      case 'error': {
        emit(id, { kind: 'error', message: String(ev.message || '（無訊息）'), step: st.step });
        return;
      }
      default:
        rt.dropped++;
    }
  }

  // ---------- 週期檢查：讀輸出、心跳、逾時、重啟後的存活檢查 ----------

  function tick() {
    for (const id of Array.from(active.keys())) {
      safe(() => {
        const rt = active.get(id);
        if (!rt || rt.finished) return;
        if (rt.child) tailOnce(id);
        else if (!pidAlive(rt.pid)) return finishRun(id, 'lost', '應用程式重啟前的行程已不在（退出碼未知）');
        const now = o.now();
        if (rt.killReason) { return; }
        if (now > rt.deadline) {
          rt.killReason = '逾時（超過 ' + Math.round((rt.deadline - jobs.get(id).startedAt) / 1000) + ' 秒），已停止行程';
          emit(id, { kind: 'anomaly', message: rt.killReason, step: jobs.get(id).step });
          try { o.killTree(rt.pid); } catch (_) { /* 忽略 */ }
          return finishRun(id, 'failed', rt.killReason);
        }
        if (now - rt.lastOutputAt > o.staleMs && !rt.staleReported) {
          rt.staleReported = true;
          emit(id, { kind: 'anomaly', message: '心跳遺失：' + Math.round((now - rt.lastOutputAt) / 1000) + ' 秒無輸出（PID ' + rt.pid + '）', step: jobs.get(id).step });
        }
        if (now - rt.lastHeartbeatWrite >= o.heartbeatMs) {
          rt.lastHeartbeatWrite = now;
          const st = jobs.get(id);
          st.heartbeatAt = now;
          st.dropped = rt.dropped;
          st.lines = rt.lines;
          saveState(id);
        }
      });
    }
  }

  // ---------- 重啟後找回 ----------

  function recover() {
    fs.mkdirSync(jobsDir, { recursive: true });
    const names = fs.readdirSync(jobsDir).filter((n) => ID_RE.test(n)).slice(0, LIMITS.listScan);
    for (const id of names) {
      const st = readJsonSafe(statePath(id));
      if (!st || st.id !== id || !st.spec) continue;
      jobs.set(id, st);
      if (TERMINAL[st.status]) continue;
      if (st.status === 'queued') { queue.push(id); continue; }
      // 之前在跑：有活著的 pid 就重新接上（只能看檔案尾端，之後的輸出照常讀）；沒有就收尾為失敗或完成。
      if (pidAlive(st.pid)) {
        let size = 0;
        try { size = fs.statSync(stdoutPath(id)).size; } catch (_) { size = 0; }
        const rt = newRuntime(id, null, st.pid);
        rt.offset = size;
        rt.deadline = (st.startedAt || o.now()) + st.spec.timeoutMs;
        active.set(id, rt);
        emit(id, { kind: 'anomaly', message: '應用程式重啟，重新接上行程（PID ' + st.pid + '）' });
      } else {
        const ok = st.step >= st.total;
        if (ok) { st.status = 'done'; st.pid = null; saveState(id); emit(id, { kind: 'done', step: st.step }); }
        else {
          st.status = 'lost'; st.pid = null;
          st.lastError = '應用程式重啟時行程已不在（退出碼未知）';
          saveState(id);
          emit(id, { kind: 'error', message: st.lastError, step: st.step });
        }
      }
    }
    pump();
  }

  function startTimer() {
    if (!o.autoPoll || timer) return;
    timer = setInterval(() => { safe(tick); }, o.pollMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  // ---------- 對外 ----------

  function cancel(id) {
    return safe(() => {
      if (!ID_RE.test(String(id))) return err('BAD_ID', 'id 格式不對');
      const st = jobs.get(id);
      if (!st) return err('NOT_FOUND', '找不到工作 ' + id);
      if (TERMINAL[st.status]) return { ok: true, id: id, state: st.status, alreadyFinished: true };
      if (st.status === 'queued') {
        const i = queue.indexOf(id);
        if (i >= 0) queue.splice(i, 1);
        st.status = 'cancelled';
        saveState(id);
        emit(id, { kind: 'anomaly', message: '已取消（排隊中）' });
        return { ok: true, id: id, state: 'cancelled' };
      }
      const rt = active.get(id);
      if (rt) {
        rt.killReason = rt.killReason || '已取消';
        finishRun(id, 'cancelled', null);
        // 確認行程真的不在了
        const left = rt.pid && pidAlive(rt.pid);
        return { ok: true, id: id, state: 'cancelled', processLeft: !!left };
      }
      st.status = 'cancelled';
      saveState(id);
      return { ok: true, id: id, state: 'cancelled' };
    });
  }

  function status(id) {
    return safe(() => {
      if (!ID_RE.test(String(id))) return err('BAD_ID', 'id 格式不對');
      const st = jobs.get(id);
      if (!st) return err('NOT_FOUND', '找不到工作 ' + id);
      return { ok: true, job: view(st) };
    });
  }

  function list() {
    return safe(() => {
      const all = Array.from(jobs.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const shown = all.slice(0, LIMITS.listMax).map(view);
      return { ok: true, jobs: shown, total: all.length, truncated: all.length > LIMITS.listMax };
    });
  }

  function readEvents(id, fromSeq, limit) {
    return safe(() => {
      if (!ID_RE.test(String(id))) return err('BAD_ID', 'id 格式不對');
      if (!jobs.has(id)) return err('NOT_FOUND', '找不到工作 ' + id);
      const from = fromSeq === undefined ? 0 : fromSeq;
      if (!isInt(from, 0, Number.MAX_SAFE_INTEGER)) return err('BAD_SEQ', 'fromSeq 必須是非負整數');
      const lim = limit === undefined ? 50 : limit;
      if (!isInt(lim, 1, 200)) return err('BAD_LIMIT', 'limit 必須是 1 到 200');
      const r = logOf(id).read(from, lim);
      if (!r.ok) return r;
      r.id = id;
      r.logDir = path.join(jobDir(id), 'events');
      return r;
    });
  }

  function dispose() {
    return safe(() => {
      if (timer) { clearInterval(timer); timer = null; }
      return { ok: true };
    });
  }

  // 初始化
  const init = safe(() => {
    fs.mkdirSync(jobsDir, { recursive: true });
    if (o.recover) recover();
    startTimer();
    return { ok: true };
  });
  if (!init.ok) o.onError('[訓練服務] 啟動時發生錯誤（已攔下）：' + init.message);

  // pidOf 只供測試使用，不是對外介面。
  function pidOf(id) { const s = jobs.get(id); return s ? s.pid : null; }

  return { start: start, cancel: cancel, status: status, list: list, readEvents: readEvents, dispose: dispose, pidOf: pidOf, _tick: tick, _jobs: jobs };
}

module.exports = { createTrainingService, normalizeJob, configHash, LIMITS };
