'use strict';
// 訓練背景服務的主行程 IPC（薄包裝）。由 main-ext.js 以 loadWithHeal 載入；服務本身見 service.js。
// 頻道：fa:trainsvc:start | cancel | status | list | readEvents。每個回傳都是 { ok, ... }，不丟例外。
// 沒有設定 python（ctx.trainPython）或找不到腳本時，start 回 NO_PYTHON／SCRIPT_MISSING，不啟動任何東西。
const path = require('path');
const os = require('os');
const fs = require('fs');
const { createTrainingService } = require('./service');

let svc = null;
let initError = null;

function getService(ctx) {
  if (svc || initError) return svc;
  try {
    const userDir = ctx && typeof ctx.userDataDir === 'function' ? ctx.userDataDir() : os.tmpdir();
    const baseDir = path.join(userDir || os.tmpdir(), 'training-service');
    const scriptPath = path.join(__dirname, '..', 'renderer', 'src', 'studio-lib', 'python', 'diffusion_port.py');
    svc = createTrainingService({
      baseDir: baseDir,
      pythonPath: (ctx && ctx.trainPython) || null,
      scriptPath: scriptPath,
      onError: function (m) { try { console.warn(m); } catch (_) { /* 忽略 */ } }
    });
  } catch (e) {
    initError = String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 200);
    svc = null;
  }
  return svc;
}

function wrap(ctx, fn) {
  return async (_evt, arg) => {
    try {
      const s = getService(ctx);
      if (!s) return { ok: false, code: 'INIT_FAILED', message: initError || '訓練服務未啟動' };
      return fn(s, arg || {});
    } catch (e) {
      return { ok: false, code: 'INTERNAL', message: String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 200) };
    }
  };
}

function register(ipcMain, ctx) {
  ipcMain.handle('fa:trainsvc:start', wrap(ctx, (s, a) => {
    if (!ctx || !ctx.trainPython) return { ok: false, code: 'NO_PYTHON', message: '未設定訓練用 python' };
    const script = path.join(__dirname, '..', 'renderer', 'src', 'studio-lib', 'python', 'diffusion_port.py');
    if (!fs.existsSync(script)) return { ok: false, code: 'SCRIPT_MISSING', message: '找不到訓練腳本（打包版不含 renderer/src）' };
    return s.start(a.job);
  }));
  ipcMain.handle('fa:trainsvc:cancel', wrap(ctx, (s, a) => s.cancel(a.id)));
  ipcMain.handle('fa:trainsvc:status', wrap(ctx, (s, a) => s.status(a.id)));
  ipcMain.handle('fa:trainsvc:list', wrap(ctx, (s) => s.list()));
  ipcMain.handle('fa:trainsvc:readEvents', wrap(ctx, (s, a) => s.readEvents(a.id, a.fromSeq, a.limit)));
}

module.exports = { register };
