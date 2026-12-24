'use strict';
/* electron gl_main.js <draws.bin> <輸出資料夾> [--mode=each|lazy] [--per-draw] [--max-frames=N] [--every=N] [--max-png=N] [--swiftshader] [--split-wait] [--fast=spec,zpos,hwtex,flt] */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=')[1] : d; };
const [file, out] = args.slice(-2).map((p) => path.resolve(p));
fs.mkdirSync(out, { recursive: true });
app.commandLine.appendSwitch('ignore-gpu-blocklist');
if (process.argv.includes('--swiftshader')) app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.setPath('userData', path.join(out, '.electron'));
const fast = Object.fromEntries(flag('fast', '').split(',').filter(Boolean).map((k) => [k, true]));
const opt = { fast, file, dump: out, mode: flag('mode', 'lazy'), perDraw: process.argv.includes('--per-draw'), splitWait: process.argv.includes('--split-wait'), maxFrames: +flag('max-frames', 0), every: +flag('every', 20), maxPng: +flag('max-png', 8) };
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  ipcMain.once('done', (e, result, error) => {
    if (error) { console.error(error); app.exit(1); return; }
    fs.writeFileSync(path.join(out, 'result_' + opt.mode + (opt.perDraw ? '_perdraw' : '') + '.json'), JSON.stringify(result, null, 1));
    console.log(JSON.stringify(result));
    app.exit(0);
  });
  const page = path.join(out, 'page.html');
  fs.writeFileSync(page, `<script>const {ipcRenderer}=require('electron');require(${JSON.stringify(path.join(__dirname, 'gl_page.js'))}).run(${JSON.stringify(opt)}).then(r=>ipcRenderer.send('done',r)).catch(e=>ipcRenderer.send('done',null,String(e.stack||e)));</script>`);
  w.loadFile(page);
});
