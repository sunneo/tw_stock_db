// 在 Electron 渲染頁裡跑取樣器，讓客體的 int 0xfa 能接到 WebGL2。只供量測。
// 用法：electron.exe <本目錄> <worker.js> <assets> <exe> <秒數> <輸出 json>；紀錄寫到環境變數 FA_GL_LOG。
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'fa-glrun-')));
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=4096');
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
const log = (s) => fs.appendFileSync(process.env.FA_GL_LOG, s + '\n');
/* FA_GL_CPUPROF=起秒,迄秒：取樣器所在的 Worker 沒有 inspector，改由除錯協定開 V8 取樣器（間隔 1 毫秒），
   秒數從工作執行緒建立起算；紀錄檔寫一行「取樣開始」的實際秒數。 */
async function profileWorker(wc, spec, file) {
  const [from, to] = spec.split(',').map(Number), dbg = wc.debugger;
  dbg.attach('1.3');
  dbg.on('message', async (_e, method, p) => {
    if (method !== 'Target.attachedToTarget' || p.targetInfo.type !== 'worker') return;
    const sid = p.sessionId, t0 = Date.now(), send = (m, a) => dbg.sendCommand(m, a, sid);
    try {
      await send('Profiler.enable');
      await send('Profiler.setSamplingInterval', { interval: 1000 });
      setTimeout(async () => {
        await send('Profiler.start'); log('[gl-run] 取樣開始 ' + ((Date.now() - t0) / 1000).toFixed(1));
        setTimeout(async () => {
          try { const r = await send('Profiler.stop'); fs.writeFileSync(file, JSON.stringify(r.profile)); log('[gl-run] 取樣結束 ' + ((Date.now() - t0) / 1000).toFixed(1)); }
          catch (e) { log('[gl-run] 取樣失敗 ' + e.message); }
        }, (to - from) * 1000);
      }, from * 1000);
    } catch (e) { log('[gl-run] 取樣失敗 ' + e.message); }
  });
  await dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
}
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, nodeIntegrationInWorker: true, contextIsolation: false, sandbox: false, backgroundThrottling: false } });
  win.webContents.on('render-process-gone', (_e, d) => { log('[gl-run] 渲染行程結束 ' + d.reason + ' ' + d.exitCode); app.exit(d.exitCode === 0 ? 0 : 1); });
  ipcMain.on('fa-exit', (_e, code) => app.exit(code));
  await win.loadFile(path.join(__dirname, 'page.html'));
  const args = process.argv.slice(process.argv.findIndex((a) => path.resolve(a) === __dirname) + 1);
  if (process.env.FA_GL_CPUPROF) await profileWorker(win.webContents, process.env.FA_GL_CPUPROF, args[4] + '.cpuprofile');
  win.webContents.executeJavaScript('faRun(' + JSON.stringify(args) + ')').catch((e) => { log('[gl-run] ' + e); app.exit(1); });
  setTimeout(() => { log('[gl-run] 逾時'); app.exit(3); }, (Number(args[3]) + 120) * 1000);
});
