// 獨立的真桌面版：自己的 userData、工作資料夾、家目錄；視窗放在螢幕外；資產走本機
const { app, ipcMain } = require('electron'), fs = require('fs'), path = require('path'), http = require('http');
const D = process.env.T_DIR, OUT = process.env.T_OUT, W = D + '/ws', H = D + '/home'; for (const d of [W, H, OUT, D + '/udd']) fs.mkdirSync(d, { recursive: true });
app.setPath('userData', path.resolve(D + '/udd')); app.setPath('home', path.resolve(H));
fs.writeFileSync(D + '/udd/desktop-settings.json', JSON.stringify({ execConfirmRequired: true, execEnabled: false, activeWorkspaceFolder: path.resolve(W) }));
const G = 'D:\\Downloads\\muse-wine-worker\\.wine-work\\games\\', ROOTS = (process.env.T_ROOTS || 'cubes=' + G + 'cubes;wcon=' + G + 'wcon').split(';').map((x) => x.split('='));
fs.writeFileSync(D + '/udd/fap-roots.json', JSON.stringify(ROOTS.map(([label, rootPath], i) => ({ id: 'root_t' + i, label, rootPath, addedAt: 1 }))));
const A = process.env.WINE_ASSETS || 'D:/Downloads/muse-wine-worker/.wine-work/assets/wine', PORT = +process.env.T_ASSET_PORT || 8782;
http.createServer((q, r) => { const p = path.join(A, decodeURIComponent(q.url.split('?')[0])); const h = { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' }; if (!p.startsWith(path.resolve(A)) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404, h); return r.end(); } r.writeHead(200, h); fs.createReadStream(p).pipe(r); }).listen(PORT, '127.0.0.1');
const log = (...a) => fs.appendFileSync(OUT + '/log.txt', a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') + '\n'); fs.writeFileSync(OUT + '/log.txt', '');
app.commandLine.appendSwitch('disable-renderer-backgrounding'); app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
let main = null;
app.on('browser-window-created', (_e, w) => { try { w.setSkipTaskbar(true); w.setPosition(-6000, 0); w.on('show', () => w.setPosition(-6000, 0)); } catch (_) {} if (main) return; main = w; w.webContents.setBackgroundThrottling(false); if (process.env.T_MUTE) w.webContents.setAudioMuted(true);
  w.webContents.on('console-message', (_e2, l, m) => { if (l >= 2) log('[console]', m.slice(0, 400)); });
  w.webContents.once('did-finish-load', () => go(w).catch((e) => log('FAIL', String(e && e.stack || e))).then(() => app.exit(0))); });
setTimeout(() => { log('TIMEOUT'); app.exit(3); }, (+process.env.T_SECS || 110) * 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function go(w) {
  const ev = (c) => w.webContents.executeJavaScript('(async()=>{' + c + '\n})()', true), shot = async (n) => fs.writeFileSync(OUT + '/' + n + '.png', (await w.webContents.capturePage()).toPNG());
  const click = async (x, y) => { for (const t of ['mouseMove', 'mouseDown', 'mouseUp']) { w.webContents.sendInputEvent({ type: t, x, y, button: 'left', clickCount: 1 }); await sleep(60); } };
  await ev('while(!window.__faBootstrapReady) await new Promise(r=>setTimeout(r,50))'); log('ready');
  await require(process.env.T_STEP)({ base: 'http://127.0.0.1:' + PORT + '/', w, ev, shot, click, sleep, log });
}
