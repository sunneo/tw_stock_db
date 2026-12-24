'use strict';
/* electron runtime_gl.test.js：需要 WebGL2（Electron 畫面端） */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), path = require('path'), os = require('os');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rgl-'));
app.setPath('userData', dir);
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  ipcMain.once('done', (e, r, err) => { console.log(err ? 'runtime_gl.test FAIL ' + err : 'runtime_gl.test OK ' + JSON.stringify(r)); app.exit(err ? 1 : 0); });
  const page = path.join(dir, 'page.html');
  fs.writeFileSync(page, `<script>const {ipcRenderer}=require('electron');require(${JSON.stringify(path.join(__dirname, 'runtime_gl_page.js'))}).run().then(r=>ipcRenderer.send('done',r)).catch(e=>ipcRenderer.send('done',null,String(e.stack||e)));</script>`);
  w.loadFile(page);
});
