'use strict';
/* electron direct_main.js <draws.bin> <輸出資料夾> [--time] [--wait] [--visible] [--pace=none|yield|raf] [--loops=N] [--every=N] [--max-png=N] [--fast=spec,zpos,hwtex] [--swiftshader] */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=')[1] : d; };
const has = (n) => process.argv.includes('--' + n);
const [file, out] = args.slice(-2).map((p) => path.resolve(p));
fs.mkdirSync(out, { recursive: true });
app.commandLine.appendSwitch('ignore-gpu-blocklist');
if (has('swiftshader')) app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.setPath('userData', path.join(out, '.electron'));
const fast = Object.fromEntries(flag('fast', 'spec,zpos,hwtex').split(',').filter(Boolean).map((k) => [k, true]));
const opt = { fast, file, dump: out, compare: !has('time'), control: has('control'), noMerge: has('no-merge'), wait: has('wait'), pace: flag('pace', 'none'), loops: +flag('loops', 3), every: +flag('every', 40), maxPng: +flag('max-png', 6) };
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: has('visible'), useContentSize: true, width: 640, height: 480, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  ipcMain.once('done', (e, result, error) => {
    if (error) { console.error(error); app.exit(1); return; }
    result.run = { control: opt.control, noMerge: opt.noMerge, visible: has('visible'), wait: opt.wait, pace: opt.pace, compare: opt.compare };
    console.log(JSON.stringify(result));
    fs.appendFileSync(path.join(out, 'direct.jsonl'), JSON.stringify(result) + '\n');
    app.exit(0);
  });
  const page = path.join(out, 'page.html');
  fs.writeFileSync(page, `<meta charset="utf-8"><body><script>const {ipcRenderer}=require('electron');require(${JSON.stringify(path.join(__dirname, 'direct_page.js'))}).run(${JSON.stringify(opt)}).then(r=>ipcRenderer.send('done',r)).catch(e=>ipcRenderer.send('done',null,String(e.stack||e)));</script>`);
  w.loadFile(page);
});
