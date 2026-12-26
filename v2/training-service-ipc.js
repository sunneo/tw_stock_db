'use strict';
// 訓練背景服務的主行程 IPC（薄包裝）。由 main-ext.js 以 loadWithHeal 載入（register）。
// 呼叫頻道：fa:trainsvc:start | cancel | status | list | readEvents（渲染端經 preload 的 desktopAPI.trainingService）。
// 推播頻道：fa:trainsvc:event（每筆事件；進度 step／loss 同一工作每秒至多 1 則，視窗結束時補送最後一則）。
// 服務在 register 時就建立，所以 app 啟動時會找回進行中的工作。
// python 來源：ctx.trainPython，或環境變數 FA_TRAIN_PYTHON；都沒有就 start 回 NO_PYTHON。
const path = require('path');
const os = require('os');
const fs = require('fs');
const { createTrainingService } = require('./training-service.js');

const SCRIPT = path.join(__dirname, 'renderer', 'src', 'studio-lib', 'python', 'diffusion_port.py');
const PROGRESS_KINDS = { step: 1, loss: 1 };
const PROGRESS_GAP_MS = 1000;

let svc = null;
let initError = null;
let ctxRef = null;
const lastSent = new Map();  // job -> 最後推播時間（ms）
const pending = new Map();   // job -> 節流中最新的進度事件
const timers = new Map();    // job -> 補送計時器

function trainPython(ctx) {
  return (ctx && ctx.trainPython) || process.env.FA_TRAIN_PYTHON || null;
}

function pushToRenderers(rec) {
  try {
    const E = ctxRef && ctxRef.electron;
    const BW = E && E.BrowserWindow;
    if (!BW) return;
    for (const w of BW.getAllWindows()) {
      try { if (!w.isDestroyed()) w.webContents.send('fa:trainsvc:event', rec); } catch (_) { /* 視窗已關 */ }
    }
  } catch (_) { /* 推播失敗不影響事件檔 */ }
}

function flush(job) {
  timers.delete(job);
  const rec = pending.get(job);
  if (!rec) return;
  pending.delete(job);
  lastSent.set(job, Date.now());
  pushToRenderers(rec);
}

// 節流：進度每工作每秒至多 1 則；其餘（start／eval／done／error／anomaly）立即送，並先補送該工作積壓的進度。
function onEvent(rec) {
  try {
    if (!rec || typeof rec.job !== 'string') return;
    if (!PROGRESS_KINDS[rec.kind]) {
      if (pending.has(rec.job)) flush(rec.job);
      pushToRenderers(rec);
      return;
    }
    const now = Date.now();
    const last = lastSent.get(rec.job) || 0;
    if (now - last >= PROGRESS_GAP_MS && !timers.has(rec.job)) {
      lastSent.set(rec.job, now);
      pushToRenderers(rec);
      return;
    }
    pending.set(rec.job, rec);
    if (!timers.has(rec.job)) {
      const t = setTimeout(() => flush(rec.job), Math.max(1, PROGRESS_GAP_MS - (now - last)));
      if (t && t.unref) t.unref();
      timers.set(rec.job, t);
    }
  } catch (_) { /* 節流失敗不影響事件檔 */ }
}

function getService(ctx) {
  if (svc || initError) return svc;
  ctxRef = ctx || ctxRef;
  try {
    const userDir = ctx && typeof ctx.userDataDir === 'function' ? ctx.userDataDir() : null;
    const baseDir = path.join(userDir || os.tmpdir(), 'training-service');
    svc = createTrainingService({
      baseDir: baseDir,
      pythonPath: trainPython(ctx),
      scriptPath: SCRIPT,
      onError: function (m) { try { console.warn(m); } catch (_) { /* 忽略 */ } },
      onEvent: onEvent
    });
  } catch (e) {
    initError = String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 200);
    svc = null;
  }
  return svc;
}

// 每個呼叫都包起來：不丟例外，錯誤一律結構化。
function wrap(ctx, fn) {
  return async (_evt, arg) => {
    try {
      const s = getService(ctx);
      if (!s) return { ok: false, code: 'INIT_FAILED', message: initError || '訓練服務未啟動' };
      return fn(s, arg && typeof arg === 'object' ? arg : {});
    } catch (e) {
      return { ok: false, code: 'INTERNAL', message: String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 200) };
    }
  };
}

function register(ipcMain, ctx) {
  const h = (ch, fn) => { try { ipcMain.removeHandler(ch); } catch (_) { /* 沒有舊的 */ } ipcMain.handle(ch, fn); };
  ctxRef = ctx || ctxRef;
  getService(ctx); // 啟動時就建立：找回進行中的工作
  h('fa:trainsvc:start', wrap(ctx, (s, a) => {
    if (!trainPython(ctx)) return { ok: false, code: 'NO_PYTHON', message: '未設定訓練用 python（ctx.trainPython 或 FA_TRAIN_PYTHON）' };
    if (!fs.existsSync(SCRIPT)) return { ok: false, code: 'SCRIPT_MISSING', message: '找不到訓練腳本（打包版不含 renderer/src）' };
    return s.start(a.job);
  }));
  h('fa:trainsvc:cancel', wrap(ctx, (s, a) => s.cancel(a.id)));
  h('fa:trainsvc:status', wrap(ctx, (s, a) => s.status(a.id)));
  h('fa:trainsvc:list', wrap(ctx, (s) => s.list()));
  h('fa:trainsvc:readEvents', wrap(ctx, (s, a) => s.readEvents(a.id, a.fromSeq, a.limit)));
}

module.exports = { register, onEvent };
