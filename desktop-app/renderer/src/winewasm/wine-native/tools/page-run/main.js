// 產品頁面路徑：用 floating-assistant.js 原始碼裡的 _terminalRunPe（含直接掛載）在隱藏視窗實跑 Windows 程式；GUI 主機是替身（畫面貼進 canvas、輸入走 host.poll），並錄影（含聲音）。
// 用法：electron page-run <版本庫> <遊戲資料夾> <exe> <輸出資料夾> <秒> <截圖秒,..> [<按鍵秒:鍵[*按住秒數],..>]
// 環境變數：WORKER_SRC=執行器檔（省略＝內嵌的）、PARGS=JSON 字串（程式參數）、XENV=JSON（終端機 export）、ASSETS=Wine 資產、CDROM／AUDIO=資料夾、CMDS=即時指令檔（key／kdown／kup 鍵、click／rclick x y、shot 名、save／load 存檔名、end）、REC_W／REC_H=錄影大小、NOREC=1 不錄影、
// SCN=步驟檔：照腳本操作狀態存檔的真介面與 winestate 指令（見 scenario.js；要同時設 HOST=real）；關掉重開要用同一個 PORT 與 UDD
// PRESENT=every（預設，和產品一樣每張都畫）｜raf（頁面每次更新只畫最新一張）｜none（收到就丟，只量訊息本身的負擔）
// HOST=real 用產品自己的視窗主機（gui_host／gui_render，含外殼 FaWin）；FA_SRC=換一份 floating-assistant.js 對照；按鍵多一種 pclick@x@y[@鍵]（整頁座標的真滑鼠）；截圖改截整頁

// TERMUI=1 用真的 xterm 顯示輸出（和產品終端機相同設定，從產品用的網址載入）並量頁面負擔：畫格時間（毫秒）、長任務、計時器延遲、瀏覽器回報的主執行緒累計時間（寫進 ev.json 的 load）
const { app, BrowserWindow, ipcMain } = require('electron');
const http = require('http'), fs = require('fs'), path = require('path');
const [repo, game, exe, out, secs, shots, keys] = process.argv.slice(process.argv.findIndex((a) => /page-run$/.test(a.replace(/[\\/]+$/, ''))) + 1);
const assets = process.env.ASSETS || 'D:/Downloads/muse-wine-worker/.wine-work/assets/wine';
const CFG = { scn: process.env.SCN ? fs.readFileSync(process.env.SCN, 'utf8') : '', snap: process.env.SNAP ? JSON.parse(process.env.SNAP) : null, state: (process.env.STATE || '').split(',').filter(Boolean).map((x) => { const [, op, t, name] = /^(\w+)@([\d.]+):(.+)$/.exec(x); return [op, +t, name]; }), out: out.replace(/\\/g, '/'), real: process.env.HOST === 'real', pmode: process.env.PRESENT || 'every', norec: process.env.NOREC === '1', termui: process.env.TERMUI === '1', args: process.env.PARGS ? JSON.parse(process.env.PARGS) : null, rw2: +(process.env.REC_W || 648), rh2: +(process.env.REC_H || 512), cmds: process.env.CMDS || '', stall: process.env.STALL ? process.env.STALL.split(':').map(Number) : null, repo, rw: process.env.RW === '1', xenv: process.env.XENV, src: process.env.FA_SRC || path.join(repo, 'desktop-app/renderer/src/floating-assistant.js'), game, exe, secs: +secs, shots: String(shots).split(',').filter(Boolean).map(Number), keys: String(keys || '').split(',').filter(Boolean).map((s) => { const [t, k] = s.split(':'); return [+t, k]; }), cdrom: process.env.CDROM || '', audio: process.env.AUDIO || '', skip: (process.env.SKIP || '').split(',').filter(Boolean), workerSrc: process.env.WORKER_SRC || '', indeo: process.env.INDEO_LOCAL === '1', extraEnv: process.env.XENV ? JSON.parse(process.env.XENV) : null };

async function page(C) {
  const fs = require('fs'), path = require('path'), { ipcRenderer } = require('electron');
  const src = fs.readFileSync(C.src, 'utf8').replace(/\r\n/g, '\n');
  const method = (name) => { const m = new RegExp('^    (async )?' + name + '\\(', 'm').exec(src); if (!m) throw new Error('缺方法 ' + name); const e = src.indexOf('\n    }\n', m.index); const one = src.slice(m.index, src.indexOf('\n', m.index)); return /\}\s*$/.test(one) ? one : src.slice(m.index, e + 7); };
  const a = src.indexOf('    // Windows 程式的整個資料夾／光碟資料夾載入'), b = src.indexOf('    async _terminalRunPe(', a);
  const parts = [src.slice(a, b), method('_terminalRunPe')].concat(['_peInfo', '_terminalTokenizeArgs', '_elfParseArgs', '_terminalIsDir', '_terminalSandboxFileBytes', '_terminalResolvePath'].map(method), C.scn ? ['_wineStateStore', '_terminalWineState', '_terminalWine', '_terminalStdinFeed', '_terminalReadStdinLine', '_shQuote', '_isPe'].map(method) : []);
  const line = src.split('\n').find((l) => l.startsWith('const FA_WINE_CONSOLE_SRC = '));
  const CONSOLE = JSON.parse(line.replace(/^const FA_WINE_CONSOLE_SRC = /, '').replace(/;$/, ''));
  const CONSOLE2 = C.workerSrc ? fs.readFileSync(C.workerSrc, 'utf8') : CONSOLE;   // WORKER_SRC：換成指定的執行器檔
  const blk = (n, a, b) => { const i = src.indexOf('/* ' + a + ' */'), j = src.indexOf('/* ' + b + ' */', i); return new Function(src.slice(i, j) + '; return ' + n + ';')(); };
  const roots0 = { game: C.game, cd: C.cdrom, music: C.audio };
  const fsx = require(C.repo + '/desktop-app/fsx-sync.js').create({ find: (id) => roots0[id] ? { rootPath: roots0[id] } : null });
  const calls = {}; let ipcMs = 0; const RO = !C.rw;
  window.desktopAPI = { fsx: { call: (q) => { calls[q.op] = (calls[q.op] || 0) + 1; { const B = (ev.callT = ev.callT || {}), k = Math.floor(at() / 10) * 10; B[k] = (B[k] || 0) + 1; } if (RO && !['stat', 'list', 'read'].includes(q.op)) { (ev.blocked = ev.blocked || []).push(q.op + ' ' + q.path); return { error: { code: 'EACCES', message: '量測頁唯讀' } }; } const t = performance.now(); const x = fsx.handle(q); ipcMs += performance.now() - t; return x; } } };
  const FaFapFs = blk('FaFapFs', 'FAPFS-BEGIN', 'FAPFS-END'), FaFapFsTransport = blk('FaFapFsTransport', 'FAPT-BEGIN', 'FAPT-END');
  const UI = C.scn || C.real;   // 真視窗外殼：標題列和產品一樣有狀態存檔、錄製、每秒張數
  const FaWineState = UI ? blk('FaWineState', 'WINESTATE-BEGIN', 'WINESTATE-END') : undefined, FaPrivFs = UI ? blk('FaPrivFs', 'PRIVFS-BEGIN', 'PRIVFS-END') : undefined, FaWineRecord = C.real && src.includes('/* WINEREC-BEGIN */') ? blk('FaWineRecord', 'WINEREC-BEGIN', 'WINEREC-END') : undefined;
  const Cls = new Function('FA_WINE_CONSOLE_SRC', 'FaFapFs', 'FaFapFsTransport', 'FaWineState', 'FaPrivFs', 'FaWineRecord', 'FA_WINE_APPS', 'FA_WINE_LINK_DIRS', 'return class {\n' + parts.join('\n') + '}')(CONSOLE2, FaFapFs, FaFapFsTransport, FaWineState, FaPrivFs, FaWineRecord, {}, {});
  const T0 = performance.now(), at = () => +((performance.now() - T0) / 1000).toFixed(2);
  const ev = { term: [], marks: {}, presents: 0, msg: null };
  const mark = (k) => { if (!(k in ev.marks)) ev.marks[k] = at(); };
  const roots = { '/mnt/game': C.game, '/mnt/cd': C.cdrom, '/mnt/music': C.audio };
  const real = (p) => { for (const [k, v] of Object.entries(roots)) if (v && (p === k || p.startsWith(k + '/'))) return v + p.slice(k.length); throw new Error('ENOENT ' + p); };
  const mem = new Map();
  const fsStore = FaFapFs.mountRouter({ statSync: (p) => { if (mem.has(p)) return { size: mem.get(p).length, mode: 0o100000 }; throw new Error('ENOENT ' + p); }, readdirSync: () => [], mkdirSync() {}, syncSync() {} });
  for (const k of Object.keys(roots0)) if (roots0[k]) fsStore.mount(k, new FaFapFs.FapMountFs(new FaFapFsTransport.IpcSyncBackend(k), { label: k, writable: true }));
  const dirHandle = (dir) => ({ kind: 'directory', async getDirectoryHandle(n) { return dirHandle(path.join(dir, n)); },
    async *entries() { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if ((C.skip || []).includes(e.name)) continue; const p = path.join(dir, e.name); yield [e.name, e.isDirectory() ? dirHandle(p) : { kind: 'file', async getFile() { const size = fs.statSync(p).size; return { size, stream: () => { const it = fs.createReadStream(p, { highWaterMark: 1 << 20 })[Symbol.asyncIterator](); return { getReader: () => ({ read: async () => { const x = await it.next(); return x.done ? { done: true } : { done: false, value: x.value }; } }) }; } }; } }]; } } });
  const canvas = document.getElementById('s'), queue = [];
  const rec = document.createElement('canvas'); rec.width = C.rw2; rec.height = C.rh2; const rx = rec.getContext('2d'); rx.fillRect(0, 0, C.rw2, C.rh2);
  const AMOD = { exports: {} }; new Function('module', 'exports', JSON.parse(src.split('\n').find((l) => l.startsWith('const FA_GUI_AUDIO_SRC')).replace(/^const FA_GUI_AUDIO_SRC = /, '').replace(/;\r?$/, '')))(AMOD, AMOD.exports);
  let actx; class RecCtx extends AudioContext { constructor() { super(); actx = this; this.recDest = this.createMediaStreamDestination(); } get destination() { return this.recDest || super.destination; } }
  const audioHost = AMOD.exports.create({ AudioContext: RecCtx }); await audioHost.handle({ cmd: 'stream_open', id: 'warm', rate: 44100, channels: 2 }, 'r');
  const ms = rec.captureStream(30); ms.addTrack(actx.recDest.stream.getAudioTracks()[0]);
  const mr = new MediaRecorder(ms, { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 6000000, audioBitsPerSecond: 160000 });
  const chunks = []; mr.ondataavailable = (e) => chunks.push(e.data);
  const stopRec = () => new Promise((ok) => { if (mr.state === 'inactive') return ok(); mr.onstop = async () => { ipcRenderer.send('video', Buffer.from(await new Blob(chunks).arrayBuffer())); ok(); }; mr.stop(); });
  const o = new Cls();
  o.advancedSettings = { terminal: { wineAssetsBase: location.origin + '/assets/', wineShowFps: C.real } }; o._saveAdvancedSettings = () => {}; o._audioHost = audioHost;
  o._wineRecordDests = async () => [{ id: 'file', label: '這次測試的輸出資料夾', note: '' }]; o._wineRecordDeliver = async (blob, name) => { fs.writeFileSync(C.out + '/' + name, Buffer.from(await blob.arrayBuffer())); return '已存到 ' + C.out + '/' + name; };
  o._resolveFapAccessPoint = async (label) => ({ handle: { rootId: label } });
  if (C.real && !C.scn) { let pv = null; o._wineStateStore = () => FaWineState.createStore({ open: async (fn) => (pv = pv || await new FaPrivFs.PrivateStore({ T: FaFapFsTransport, Fap: FaFapFs }).open('memory')).part(FaPrivFs.STATES, fn) }); }   // C 槽照舊不保存
  o._privOpen = async () => null; o._privFlush = () => null; o._privMark = () => {};
  o._checkFapPermission = async () => {}; o._terminalFlushLive = () => {}; o._hydrateReferencedFapMounts = async () => {};
  o._terminalRegisterAbort = () => () => {}; o._terminalSetExit = () => {};
  o._writeBytesToTerminalFs = (s, p, bytes) => { (ev.written = ev.written || []).push([at(), p, bytes.length]); };   // 原遊戲目錄唯讀：只記錄
  o._pyBridgeGui = async (op, arg) => { if (op === 'audio') { ev.audioCmds = (ev.audioCmds || 0) + 1; if (arg.cmd === 'stream_open') (ev.streams = ev.streams || []).push([at(), arg.id, actx.state]); return audioHost.handle(arg, 'r'); } if (op !== 'audio') (ev.gui = ev.gui || []).push([at(), op, arg.title || arg.id, arg.width, arg.height]); else ev.audio = (ev.audio || 0) + 1; };
  o._terminalGuiHost = () => ({ present: (id, node, bmp) => { mark('firstPresent'); window.__chkPresent(bmp); ev.presents++; if (canvas.width !== bmp.width || canvas.height !== bmp.height) { canvas.width = bmp.width; canvas.height = bmp.height; } if (C.pmode === 'none') { if (ev.load) ev.load.frames.push(Math.round(performance.now() - T0)); bmp.close(); return; }
    if (C.pmode === 'raf') { if (ev.load) ev.load.frames.push(Math.round(performance.now() - T0)); const p = window.__bmpPending; window.__bmpPending = bmp; if (p) { p.close(); return; }
      requestAnimationFrame(() => { const b = window.__bmpPending; window.__bmpPending = null; ev.drawn = (ev.drawn || 0) + 1; canvas.getContext('2d').drawImage(b, 0, 0); b.close(); }); return; }
    canvas.getContext('2d').drawImage(bmp, 0, 0); if (ev.recStart === undefined) { ev.recStart = at(); if (!C.norec && !C.snap) mr.start(1000); } if (ev.load) ev.load.frames.push(Math.round(performance.now() - T0)); if (!C.norec) { rx.fillStyle = '#000'; rx.fillRect(0, 0, C.rw2, C.rh2); rx.drawImage(bmp, 0, 0); } (ev.pt = ev.pt || []).push(at()); bmp.close(); if (ev.presents % 300 === 0 && !C.snap) ipcRenderer.send('shot', 'p' + ev.presents, canvas.toDataURL('image/png'), ev.presents); }, poll: () => queue.shift() || null });
  if (C.real) {   // 產品的視窗主機：開關視窗、畫布、輸入事件都走它；這裡只包一層記錄與錄影
    const strOf = (n) => JSON.parse(src.split('\n').find((l) => l.startsWith('const ' + n + ' = ')).replace(/^const \w+ = /, '').replace(/;\r?$/, ''));
    const mod = (n) => { const h = { exports: {} }; new Function('module', strOf(n))(h); return h.exports; };
    const FaWin = blk('FaWin', 'WIN-BEGIN', 'WIN-END');   // 產品的視窗外殼（彈出、拖曳、縮放、最大化）
    canvas.style.display = 'none'; document.body.style.margin = '0';
    const box = document.createElement('div'); box.style.cssText = 'position:fixed;left:0;top:0;width:1100px;height:850px'; document.body.append(box);
    const H = mod('FA_GUI_HOST_SRC').createHost({ keepOnUserClose: (id) => /^wine/.test(id), doc: document, container: box, bridge: mod('FA_GUI_BRIDGE_SRC'), render: mod('FA_GUI_RENDER_SRC'), decorate: (el, q) => FaWin.decorate(el, Object.assign({}, q, { band: 'term' })) }), PW = mod('FA_GUI_PYWORKER_SRC'), audioOp = o._pyBridgeGui;
    o._pyBridgeGui = async (op, arg) => { const x = await audioOp(op, arg); if (op === 'audio') return x; if (op === 'close') { H.close(arg.id); return null; } const q = H.apply('@gui ' + JSON.stringify(PW.guiMessage(op, arg))); if (!q.ok) throw new Error(q.error); return null; };
    const host = { present: (id, node, bmp) => { mark('firstPresent'); ev.presents++; (ev.ptMs = ev.ptMs || []).push(Math.round((performance.now() - T0) * 10) / 10); if (window.__bmpAt) { (ev.lagMs = ev.lagMs || []).push([at(), Math.round((performance.now() - window.__bmpAt) * 10) / 10]); window.__bmpAt = 0; }   // 最近一張送到之後多久畫出來
      if (ev.load) ev.load.frames.push(Math.round(performance.now() - T0));
      if (!C.norec) { if (ev.recStart === undefined) { ev.recStart = at(); mr.start(1000); } rx.fillStyle = '#000'; rx.fillRect(0, 0, C.rw2, C.rh2); rx.drawImage(bmp, 0, 0); }
      if (!H.present(id, node, bmp)) ev.presentMiss = (ev.presentMiss || 0) + 1; }, poll: (id) => queue.shift() || H.poll(id) };
    o._terminalGuiHost = () => host; window.__chkPresent = () => {};
  }
  const session = { fsRouter: fsStore, cwd: '/mnt/game', fapLabels: ['game', 'cd', 'music'], userExportedEnv: new Map(Object.entries(Object.assign({ WINE_MOUNT_STATS: '1' }, JSON.parse(C.xenv || '{}')))), term: { write: (t) => { ev.term.push([at(), String(t).slice(0, 2000)]); } } };
  if (C.cdrom) session.userExportedEnv.set('WINE_CDROM', '/mnt/cd');
  if (C.audio) session.userExportedEnv.set('WINE_CDROM_AUDIO', '/mnt/music');
  if (C.termui) {
    await new Promise((ok, no) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.crossOrigin = 'anonymous'; l.href = 'https://cdn.jsdelivr.net/npm/xterm@5.3.0/css/xterm.css'; document.head.append(l); const x = document.createElement('script'); x.crossOrigin = 'anonymous'; x.src = 'https://cdn.jsdelivr.net/npm/xterm@5.3.0/lib/xterm.js'; const m = window.module; window.module = undefined; x.onload = () => { window.module = m; ok(); }; x.onerror = () => no(new Error('xterm 載不到')); document.head.append(x); });
    const box = document.createElement('div'); box.style.cssText = 'position:fixed;left:0;top:300px;width:1000px;height:480px'; document.body.append(box);
    const xt = new window.Terminal({ convertEol: true, cursorBlink: true, fontFamily: 'monospace, monospace', fontSize: 13, scrollback: 1000, cols: 120, rows: 28 }); xt.open(box);
    const L = ev.load = { frames: [], long: [], lag: [], raf: 0, renders: 0, lines: 0, chars: 0 }, w0 = session.term.write; xt.onRender(() => L.renders++);
    session.term.write = (t) => { w0(t); L.lines++; L.chars += String(t).length; xt.write(t); };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) L.long.push([Math.round(e.startTime - T0), Math.round(e.duration)]); }).observe({ entryTypes: ['longtask'] });
    let due = performance.now() + 50; const tick = () => { const n = performance.now(); if (n - due > 20) L.lag.push([Math.round(n - T0), Math.round(n - due)]); due = n + 50; setTimeout(tick, 50); }; setTimeout(tick, 50);
    const raf = () => { L.raf++; (L.rafMs = L.rafMs || []).push(Math.round((performance.now() - T0) * 10) / 10); const s = Math.floor((performance.now() - T0) / 1000); (L.rafS = L.rafS || [])[s] = (L.rafS[s] || 0) + 1; requestAnimationFrame(raf); }; requestAnimationFrame(raf);
  }
  const W = window.Worker;
  window.Worker = function (url) { const w = new W(url); window.__w = w; w.addEventListener('message', (e) => { if (window.__stMsg) window.__stMsg(e); window.__chkMsg(e.data); if (e.data && e.data.type === 'mount_stats') (ev.statT = ev.statT || []).push([at(), e.data.id, e.data.stats]); }); const post = w.postMessage.bind(w); w.postMessage = (m) => { if (m && m.type === 'run') { mark('runPosted'); const sum = (f) => [Object.keys(f || {}).length, Object.values(f || {}).reduce((x, y) => x + y.length, 0)];
        ev.msg = { keys: Object.keys(m), jit: m.jit, live: m.live, screen: m.screen, cwd: m.cwd, env: m.env, files: sum(m.files), cdromFiles: sum(m.cdromFiles), tracks: (m.cdromAudioTracks || []).length, inputSab: !!m.inputSab, sharedFiles: Object.values(m.files).every((x) => x.buffer instanceof SharedArrayBuffer) };   if (C.indeo) m.indeoBase = location.origin + '/indeo/'; if (C.extraEnv) m.env = Object.assign({}, m.env, C.extraEnv); } post(m); };
    w.addEventListener('message', (e) => { const t = e.data && e.data.type; if (t === 'gui_frame') mark('firstFrame'); if (t === 'end') ev.end = [at(), e.data.exitCode, e.data.error]; }); return w; };
  let done = false;
  const finish = async () => { if (done) return; done = true; ev.calls = calls; ev.ipcMs = Math.round(ipcMs); await stopRec(); ev.isolated = crossOriginIsolated; ev.ended = at(); ipcRenderer.send('done', ev); };
  // SNAP（wsnap.sh 用）：{ load?:書籤檔, dir:匯出資料夾, rec?, calls? }。有 load 時，截圖、按鍵、存檔、結束的時間都從讀完起算
  const S = C.snap, pend = []; let go = !(S && S.load); const later = (fn, ms) => { if (go) setTimeout(fn, ms); else pend.push([fn, ms]); };
  const box = async (d) => { let r = await navigator.storage.getDirectory(); for (const k of d.split('/')) r = await r.getDirectoryHandle(k, { create: true }); return r; };
  const started = () => { ev.loadedAt = at(); go = true; for (const [f, ms] of pend) setTimeout(f, ms); setTimeout(() => { ev.from = at(); ipcRenderer.send('loaded'); if (S.rec) mr.start(1000); if (S.calls) { wait.add('rec'); window.__w.postMessage({ type: 'dev_rec', id: 'rec', ms: S.calls }); } if (S.raster) { wait.add('raster'); fs.writeFileSync(C.out + '/draws.bin', ''); window.__w.postMessage({ type: 'dev_raster_rec', id: 'raster', ms: S.raster }); } }, (S.after || 0) * 1000); };
  const snapMsg = async (m) => {
    if (m.type === 'dev_rec') { if (m.phase !== 'x') wait.delete('rec'); if (m.phase === 'done') { fs.writeFileSync(C.out + '/calls.wrec', Buffer.from(m.buffer)); ev.rec = m.stats; } if (m.phase === 'error') ev.fail = '錄製：' + m.reason; return; }
    if (m.type === 'dev_raster_rec') { if (m.phase === 'chunk') fs.appendFileSync(C.out + '/draws.bin', Buffer.from(m.buffer)); else { wait.delete('raster'); if (m.phase === 'done') ev.raster = m.stats; if (m.phase === 'error') ev.fail = '繪圖錄製：' + m.reason; } return; }
    if (m.op === 'ready') {
      if (!m.supported) { ev.fail = m.reason; return finish(); } S.at = m.dir;
      if (S.load) { const d = await box(m.dir); for (const x of ['.wsave', '.json']) { const w = await (await d.getFileHandle('wsnap' + x, { create: true })).createWritable(); await w.write(fs.readFileSync(S.load.replace(/\.wsave$/, x))); await w.close(); } window.__w.postMessage({ type: 'state', op: 'load', id: 'snap', name: 'wsnap', dev: true }); }
    } else if (m.op === 'load' && m.id === 'snap') { if (m.phase === 'error') { ev.fail = '讀書籤：' + m.reason; finish(); } if (m.phase === 'done') started(); }
    else if (m.op === 'save' && m.phase === 'done') { const d = await box(S.at), n = C.state[+m.id][2]; fs.mkdirSync(S.dir, { recursive: true }); for (const x of ['.wsave', '.json']) fs.writeFileSync(S.dir + '/' + n + x, Buffer.from(await (await (await d.getFileHandle(n + x)).getFile()).arrayBuffer())); (ev.made = ev.made || []).push(n); console.log('SNAP 已存 ' + n); if (ev.made.length === C.state.length) finish(); }
    else if (m.op === 'save' && m.phase === 'error') ev.fail = '存書籤：' + m.reason;
  };
  if (S && S.load) setTimeout(() => { if (!go) { ev.fail = '90 秒內沒有讀完書籤（這版執行器可能沒有狀態存檔）'; finish(); } }, 90000);
  for (const t of C.shots) later(() => { if (C.real) return ipcRenderer.send('pageshot', t, ev.presents); ipcRenderer.send('shot', t, canvas.toDataURL('image/png'), ev.presents); }, t * 1000);
  for (const [t, k0] of C.keys) later(() => { const [k, hold] = k0.split('*'); if (k.startsWith('pclick@')) { const [, x, y, b] = k.split('@'); ipcRenderer.send('mouse', +x, +y, b || 'left'); return; } if (k.startsWith('click@')) { const [, x, y] = k.split('@').map(Number); const m = (kind) => queue.push(JSON.stringify({ event: 'mouse', value: { kind, x, y, button: 0 } })); m('move'); setTimeout(() => m('down'), 300); setTimeout(() => m('up'), 600); return; } queue.push(JSON.stringify({ event: 'key', value: { key: k, down: true } })); setTimeout(() => queue.push(JSON.stringify({ event: 'key', value: { key: k, down: false } })), (+hold || 0.2) * 1000); }, t * 1000);
  // STATE=save@20:a,load@35:a　狀態存檔：送要求、記下每一則回覆與前後的畫面（存檔前一張、讀檔後 0.5 秒一張）。關掉重開要用同一個 PORT（私有檔案系統跟著網址）
  const stMsg = (e) => { const m = e.data; if (S && m && (m.type === 'state' || m.type === 'dev_rec' || m.type === 'dev_raster_rec')) snapMsg(m).catch((x) => { ev.fail = String(x && x.stack || x); finish(); }); if (m && m.type === 'state') { (ev.state = ev.state || []).push([at(), m]); console.log('STATE ' + at() + ' ' + JSON.stringify(m)); if (m.op === 'load' && m.phase === 'done') setTimeout(() => ipcRenderer.send('shot', 'load-' + m.id, canvas.toDataURL('image/png'), ev.presents), 500); } };
  C.state.forEach(([op, t, name], i) => later(() => { const w = window.__w; if (!w.__st) { w.__st = 1; } if (op === 'save') ipcRenderer.send('shot', S ? 'save-' + name : 'save-' + i, canvas.toDataURL('image/png'), ev.presents); w.postMessage({ type: 'state', op, id: String(i), name }); }, t * 1000));
  // 程式停在等訊息時 Worker 收不到要求：和產品頁面一樣，300 毫秒沒回覆就送一筆 WM_NULL，直到 busy／done／error
  const wait = new Set(), poke = setInterval(() => { const c = window.__ring, w = [...(window.__wins || [])][0]; if (!wait.size || !c || !w) return; const n = Atomics.load(c, 0), b = 4 + (n % 256) * 8; c.fill(0, b, b + 8); c[b] = 7; c[b + 6] = w; Atomics.store(c, 0, n + 1); Atomics.notify(c, 0); ev.pokes = (ev.pokes || 0) + 1; }, 300);
  { const W0 = window.Worker; window.Worker = function (u) { const w = new W0(u), post = w.postMessage; w.postMessage = (m, l) => { if (m && m.type === 'state') wait.add(m.id); if (m && m.inputSab) window.__ring = new Int32Array(m.inputSab); return post(m, l); };
    w.addEventListener('message', (e) => { const m = e.data; if (!m) return; if (m.type === 'gui_window') { const s = window.__wins = window.__wins || new Set(); if (m.gone) s.delete(m.hwnd); else s.add(m.hwnd); } if (m.type === 'state' && /busy|done|error/.test(m.phase)) wait.delete(m.id); }); return w; }; }
  window.__stMsg = stMsg;
  later(finish, C.secs * 1000);
  if (C.cmds) { let off = 0; setInterval(() => { let t = ''; try { t = fs.readFileSync(C.cmds, 'utf8'); } catch (_) { return; } const ls = t.split('\n'); for (; off < ls.length - 1; off++) { const [c, ...a] = ls[off].trim().split(' '); const kd = (k, d) => queue.push(JSON.stringify({ event: 'key', value: { key: k, down: d } })), ms = (kind, b) => queue.push(JSON.stringify({ event: 'mouse', value: { kind, x: +a[0], y: +a[1], button: b } }));
    if (c === 'save' || c === 'load') window.__w.postMessage({ type: 'state', op: c, id: 'c' + off, name: a[0] }); else if (c === 'kdown' || c === 'kup') kd(a[0], c === 'kdown'); else if (c === 'key') { kd(a[0], true); setTimeout(() => kd(a[0], false), 200); } else if (c === 'click' || c === 'rclick') { const b = c === 'click' ? 0 : 2; ms('move'); setTimeout(() => ms('down', b), 300); setTimeout(() => ms('up', b), 550); } else if (c === 'shot' && C.real) ipcRenderer.send('pageshot', a[0], ev.presents); else if (c === 'shot') ipcRenderer.send('shot', a[0], canvas.toDataURL('image/png'), ev.presents); else if (c === 'rdump') window.__w.postMessage({ type: 'rdump', tag: a[0], ms: +(a[1] || 150) }); else if (c === 'mark') mark(a[0]); else if (c === 'end') finish(); else if (c === 'term') fs.writeFileSync(C.cmds + '.term', ev.term.map((x) => x[0] + '\t' + x[1]).join('\n')); } }, 250); }
  if (C.stall) setTimeout(() => { ev.stall = [at()]; const e = performance.now() + C.stall[1] * 1000; while (performance.now() < e) { /* 頁面主執行緒忙住 */ } ev.stall.push(at()); }, C.stall[0] * 1000);
  setInterval(async () => { for (const id of new Set((ev.streams || []).map((x) => x[1]))) { try { const q = await audioHost.handle({ cmd: 'stream_queued', id }, 'r'); if (q.seconds > 0) (ev.queued = ev.queued || []).push([at(), id, +q.seconds.toFixed(3)]); } catch (_) { /* 已關 */ } } }, 1000);
  const chkQ = [], hash = (bmp) => { const c = new OffscreenCanvas(640, 480), x = c.getContext('2d'); x.drawImage(bmp, 0, 0); const d = new Uint32Array(x.getImageData(0, 0, 640, 480).data.buffer); let h = 0; for (let i = 0; i < d.length; i++) h = (Math.imul(h, 31) + (d[i] & 0xffffff)) | 0; return h; };
  window.__chkPresent = (bmp) => { const c = chkQ.shift(); ev.over = (ev.over || 0) + (c && c.over ? 1 : 0); if (!c || c.chk === undefined) return; const t = at(), post = ev.stall && ev.stall[1]; ev.chkN = ev.chkN || { before: [0, 0], after: [0, 0] }; const k = ev.chkN[post ? 'after' : 'before']; ev.sizes = ev.sizes || {}; { const z = c.size + '/' + bmp.width + 'x' + bmp.height; ev.sizes[z] = (ev.sizes[z] || 0) + 1; } if (bmp.width < 640 || bmp.height < 480) return; k[0]++; if (hash(bmp) !== c.chk) { k[1]++; (ev.chkBad = ev.chkBad || []).push([t, c.rect]); } };
  window.__chkMsg = (m) => { if (m.type === 'gui_bitmap') { ev.bitmaps = (ev.bitmaps || 0) + 1; window.__bmpAt = performance.now(); } if (m.type === 'gui_frame' || m.type === 'gui_bitmap') { chkQ.push({ chk: m.chk, over: m.over, size: m.sw + 'x' + m.sh, rect: [m.x, m.y, m.w, m.h] }); const T = Math.floor(at()); ev.kinds = ev.kinds || {}; ev.kinds[m.type + (m.w === m.sw ? '' : '/部分')] = (ev.kinds[m.type + (m.w === m.sw ? '' : '/部分')] || 0) + 1; } if (m.type === 'page_flow') (ev.flow = ev.flow || []).push([at(), Object.assign({}, m)]); };
  const bytes = new Uint8Array(fs.readFileSync(path.join(C.game, C.exe)));
  if (C.scn) {
    const pv = await new FaPrivFs.PrivateStore({ T: FaFapFsTransport, Fap: FaFapFs }).open('memory'); o._privOpen = async () => pv; session.name = '終端機1';
    o._ensureTerminalFsStore = async () => fsStore; o._ensureBashWasmLoaded = async () => null; o._terminalSetExit = (s, c) => { s.code = c; };
    const term2 = { name: '終端機2', cwd: '/', fsRouter: fsStore, fapLabels: session.fapLabels, userExportedEnv: session.userExportedEnv, out: '', term: { write: (t) => { term2.out += String(t).replace(/\x1b\[\d*m/g, ''); ev.term.push([at(), '[2] ' + String(t).slice(0, 500)]); } } };
    const launch = () => { o._terminalWine(session, "'" + C.exe + "' " + (C.args || '')).catch((e) => { ev.fail = String(e && e.stack || e); }); };
    const shot = (n) => new Promise((ok) => { ipcRenderer.once('pageshot-done', ok); ipcRenderer.send('pageshot', n, ev.presents); });
    launch(); require(C.repo + '/desktop-app/renderer/src/winewasm/wine-native/tools/page-run/scenario.js')({ text: C.scn, o, session, term2, ev, at, launch, ended: () => session.code, mouse: (x, y) => ipcRenderer.send('mouse', x, y, 'left'), shot, queue, finish }); return;
  }
  o._terminalRunPe(session, fsStore, C.exe, bytes, C.args || '', 0, '/mnt/game/' + C.exe).then(finish, (e) => { ev.fail = String(e && e.stack || e); finish(); });
}

const PAGE = '<canvas id="s"></canvas><script>(' + page.toString() + ')(' + JSON.stringify(CFG) + ').catch((e) => require("electron").ipcRenderer.send("done", { fail: String(e && e.stack || e) }));</script>';
app.commandLine.appendSwitch('disable-renderer-backgrounding'); app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setPath('userData', process.env.UDD || path.join(out, 'udd'));
app.whenReady().then(() => { require('electron').session.defaultSession.webRequest.onCompleted((d) => { if (/githubusercontent/.test(d.url)) console.log('NET', d.statusCode, d.fromCache, d.url.slice(-60)); });
  fs.mkdirSync(out, { recursive: true });
  const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };
  const srv = http.createServer((q, r) => {
    const u = q.url.split('?')[0];
    if (u === '/') { r.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8' }, H)); return r.end(PAGE); }
    if (u.startsWith('/indeo/')) { console.log('indeo 下載', u); r.writeHead(200, H); return r.end(fs.readFileSync(process.env.INDEO_DIR + '/indeo.wasm')); }
    const p = path.join(assets, decodeURIComponent(u.replace(/^\/assets\//, '')));
    if (!u.startsWith('/assets/') || !p.startsWith(path.resolve(assets)) || !fs.existsSync(p)) { r.writeHead(404, H); return r.end(); }
    r.writeHead(200, H); fs.createReadStream(p).pipe(r);
  });
  srv.listen(+(process.env.PORT || 0), '127.0.0.1', () => {
    const win = new BrowserWindow({ show: false, width: 1100, height: 850, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, offscreen: true } });   // 離屏繪製：隱藏視窗每秒只給一兩次畫面更新，整格畫面要等更新才畫，錄影和頁面負擔都會失真
    win.webContents.setFrameRate(60);
    const mem = [], t0 = Date.now(), cpu = [];
    if (CFG.termui) { const d = win.webContents.debugger; win.webContents.once('did-finish-load', async () => { try { d.attach('1.3'); await d.sendCommand('Performance.enable', { timeDomain: 'timeTicks' }); setInterval(async () => { try { const m = Object.fromEntries((await d.sendCommand('Performance.getMetrics')).metrics.map((x) => [x.name, x.value])); cpu.push([(Date.now() - t0) / 1000, m.TaskDuration, m.ScriptDuration, m.LayoutDuration, m.RecalcStyleDuration]); } catch (_) { /* 頁面關了 */ } }, 1000); } catch (e) { console.log('量不到主執行緒時間', e.message); } }); }
    const sample = setInterval(() => { const m = app.getAppMetrics(); mem.push([(Date.now() - t0) / 1000, Math.round(m.reduce((a, p) => a + p.memory.workingSetSize, 0) / 1024), Math.round(Math.max(0, ...m.filter((p) => p.type === 'Tab').map((p) => p.memory.workingSetSize)) / 1024)]); }, 1000);
    ipcMain.on('shot', (e, t, url, n) => { fs.writeFileSync(path.join(out, 'shot-' + t + '.png'), Buffer.from(url.split(',')[1] || '', 'base64')); console.log('shot', t, 'presents', n); });
    // PROF=起秒:長度秒：用瀏覽器內建的剖析器量所有工作執行緒，寫 prof-<n>.cpuprofile，並印出最花時間的函式
    if (process.env.PROF) {
      const [pf, pd] = process.env.PROF.split(':').map(Number), dbg = win.webContents.debugger, sess = [];
      dbg.attach('1.3'); dbg.on('message', (_e, m, q) => { if (m === 'Target.attachedToTarget') sess.push(q.sessionId); });
      dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      setTimeout(async () => {
        for (const s of sess) { await dbg.sendCommand('Profiler.enable', {}, s); await dbg.sendCommand('Profiler.setSamplingInterval', { interval: 1000 }, s); await dbg.sendCommand('Profiler.start', {}, s); }
        setTimeout(async () => { let n = 0; for (const s of sess) {
          const { profile } = await dbg.sendCommand('Profiler.stop', {}, s); fs.writeFileSync(path.join(out, 'prof-' + (n++) + '.cpuprofile'), JSON.stringify(profile));
          const by = {}, nd = new Map(profile.nodes.map((x) => [x.id, x])); let tot = 0; profile.samples.forEach((id, i) => { const c = nd.get(id).callFrame, w = profile.timeDeltas[i] / 1000, k = c.functionName + ' ' + c.url.slice(-30) + ':' + (c.lineNumber + 1); by[k] = (by[k] || 0) + w; tot += w; });
          console.log('PROF', n - 1, Math.round(tot) + 'ms\n' + Object.entries(by).sort((x, y) => y[1] - x[1]).slice(0, 40).map(([k, v]) => (v / tot * 100).toFixed(1) + '% ' + k).join('\n')); } }, pd * 1000);
      }, pf * 1000);
    }
    ipcMain.on('pageshot', async (e, t, n) => { const i = await win.webContents.capturePage(); fs.writeFileSync(path.join(out, 'shot-' + t + '.png'), i.toPNG()); console.log('shot', t, 'presents', n); e.reply('pageshot-done'); });
    ipcMain.on('mouse', (e, x, y, button) => { const send = (type) => win.webContents.sendInputEvent({ type, x, y, button, clickCount: 1 }); send('mouseMove'); setTimeout(() => send('mouseDown'), 250); setTimeout(() => send('mouseUp'), 500); });
    ipcMain.on('video', (e, b) => { fs.writeFileSync(path.join(out, 'rec.webm'), b); console.log('video', b.length); });
    // PROF=1：用除錯協定剖析各個工作執行緒（間隔 1 毫秒），留最忙的一個
    const prof = []; let dbg = null;
    if (process.env.PROF) { dbg = win.webContents.debugger; win.webContents.once('did-finish-load', async () => { dbg.attach('1.3'); dbg.on('message', async (_e, method, p) => { if (method !== 'Target.attachedToTarget' || p.targetInfo.type !== 'worker') return; prof.push(p.sessionId); try { await dbg.sendCommand('Profiler.enable', {}, p.sessionId); await dbg.sendCommand('Profiler.setSamplingInterval', { interval: 1000 }, p.sessionId); await dbg.sendCommand('Profiler.start', {}, p.sessionId); } catch (_) { /* 已結束 */ } }); await dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }); }); }
    // 從一開始就取樣：中途才開始的話，已經編好的翻譯碼不在引擎的名冊裡，時間會全算到進入點 js-to-wasm 上（大戰佔四成）。結束時只留讀完之後的
    let profFrom = 0; ipcMain.on('loaded', () => { profFrom = Date.now(); });
    const trim = (q) => { const cut = profFrom ? q.endTime - (Date.now() - profFrom) * 1000 : 0; let t = q.startTime; const keep = q.timeDeltas.map((d) => (t += d) >= cut); q.samples = q.samples.filter((_, i) => keep[i]); q.timeDeltas = q.timeDeltas.filter((_, i) => keep[i]); return q; };
    const profEnd = async () => { let best = null, most = -1; for (const s of prof) { try { const { profile: q } = await dbg.sendCommand('Profiler.stop', {}, s), idle = new Set(q.nodes.filter((n) => /^\((idle|program)\)$/.test(n.callFrame.functionName)).map((n) => n.id)), n = trim(q).samples.filter((x) => !idle.has(x)).length; if (n > most) { most = n; best = q; } } catch (_) { /* 沒開始或已結束 */ } } if (best) fs.writeFileSync(path.join(out, 'worker.cpuprofile'), JSON.stringify(best)); };
    ipcMain.on('done', async (e, ev) => { await profEnd(); clearInterval(sample); ev.memPeakTotalMB = Math.max(0, ...mem.map((x) => x[1])); ev.memPeakRendererMB = Math.max(0, ...mem.map((x) => x[2])); ev.memEnd = mem[mem.length - 1]; ev.memCurve = mem; ev.cpu = cpu; fs.writeFileSync(path.join(out, 'ev.json'), JSON.stringify(ev, null, 1));
      console.log(JSON.stringify({ marks: ev.marks, calls: ev.calls, ipcMs: ev.ipcMs, streams: ev.streams, presents: ev.presents, msg: ev.msg, mem: [ev.memPeakRendererMB, ev.memPeakTotalMB], end: ev.end, fail: ev.fail })); app.exit(0); });
    win.webContents.on('console-message', (e, l, m) => { if (/^STATE /.test(String(m))) console.log(m); if (/^COOP/.test(String(m))) fs.appendFileSync(path.join(out, 'coop.txt'), Date.now() % 1e6 + ' ' + m + '\n'); if (l >= 3) console.log('console', String(m).slice(0, 300)); });
    win.loadURL('http://127.0.0.1:' + srv.address().port + '/');
  });
});
