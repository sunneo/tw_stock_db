'use strict';
// 純 Node 模擬（無 GUI、不開任何視窗）：
//   1. 用 publish 的組裝流程（scripts/make-live-patch.js）把 patch 組到臨時目錄；
//   2. 乾淨的「已安裝」目錄＝訓練服務之前的 main-ext.js（git show 7019855ea~1）＋ 套用 patch 的扁平主行程模組；
//   3. 同一個 node 行程裡載入 main-ext.js，require('electron') 以假物件取代（Module._load 掛勾），假 ipcMain 記錄 handle 註冊；
//   4. 斷言五個 fa:trainsvc:* 都有註冊、list() 回 ok:true；經服務啟動 20 步真擴散（python 以 spawn、windowsHide:true、stdio 導向檔案），
//      readEvents 有 start／step／done，完成後行程已不在；
//   5. 另開一個 node 行程模擬「app 重啟」：重新載入、status 找回進行中的工作、cancel 能控制（行程樹收乾淨）；
//   6. 載入失敗（訓練服務模組壞掉）時，IPC 仍有處理器，回傳 {ok:false, code:'service_unavailable', message:'背景服務未載入'}。
// 未涵蓋：真 Electron 視窗內的實機行為（這裡不啟動 Electron）。
// 執行：node training-service/install-sim.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const Module = require('module');

const DESK = path.join(__dirname, '..');
const ROOT = path.join(DESK, '..');
const BASE_REV = '7019855ea~1';   // 訓練服務之前的版本（＝已安裝、尚未有訓練服務）
const PY = path.join(ROOT, 'ai-temp', 'diffusers-env', 'Scripts', 'python.exe');
const DATA = path.join(ROOT, 'ai-temp', 'diffusion', 'shapes.json');
const HAS_PY = fs.existsSync(PY) && fs.existsSync(DATA);

const RESTART_MODE = process.argv.includes('--restart');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function gitShow(rel) {
  return cp.execFileSync('git', ['-C', ROOT, 'show', BASE_REV + ':' + rel], { windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 26 });
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// 假的 electron：未知 API 回傳無害的代理，讓 main-ext.js 的頂層程式碼可以跑。
function makeNoop() {
  const fn = function () {};
  return new Proxy(fn, {
    get: (t, k) => (k === 'then' ? undefined : k in t ? t[k] : makeNoop()),
    apply: () => makeNoop(),
    construct: () => makeNoop()
  });
}
function makeFakeElectron(userData) {
  const handlers = new Map();
  const ipcMain = {
    handle(ch, fn) { if (handlers.has(ch)) throw new Error('Attempted to register a second handler for ' + ch); handlers.set(ch, fn); },
    removeHandler(ch) { handlers.delete(ch); },
    on() {}, once() {}, removeListener() {}, removeAllListeners() {},
    handlers   // 測試用：看得到目前註冊的處理器
  };
  const app = {
    getPath: (n) => (n === 'userData' ? userData : os.tmpdir()),
    getVersion: () => '1.1.0', getName: () => 'FloatingAssistant', isPackaged: false,
    whenReady: () => new Promise(() => {}), on() {}, once() {}, quit() {}, exit() {}, relaunch() {}, setPath() {},
    disableHardwareAcceleration() {}, commandLine: { getSwitchValue: () => '', appendSwitch() {}, hasSwitch: () => false }
  };
  const BrowserWindow = function () {};
  BrowserWindow.getAllWindows = () => [];
  const el = { app, ipcMain, BrowserWindow, handlers };
  return new Proxy(el, { get: (t, k) => (k in t ? t[k] : makeNoop()) });
}

// 掛勾 require('electron')；回傳還原函式
function hookElectron(fake) {
  const orig = Module._load;
  Module._load = function (req) { return req === 'electron' ? fake : orig.apply(this, arguments); };
  return () => { Module._load = orig; };
}

function linkNodeModules(installDir) {
  // Windows 用 junction（不需要系統管理員）；cmd 也帶 windowsHide
  cp.execFileSync('cmd', ['/c', 'mklink', '/J', path.join(installDir, 'node_modules'), path.join(DESK, 'node_modules')], { windowsHide: true, stdio: 'ignore' });
}

// 組出「已安裝的乾淨目錄」：訓練服務之前的主行程檔案，再把 patch 的扁平主行程模組覆蓋上去（模擬 live-update 套用）。
function buildInstall(dir, patchDir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(DESK)) {
    const p = path.join(DESK, f);
    if (f.endsWith('.js') && fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(dir, f));
  }
  for (const f of fs.readdirSync(dir)) if (/^training-.*\.js$/.test(f)) fs.unlinkSync(path.join(dir, f)); // 安裝版沒有訓練服務
  fs.writeFileSync(path.join(dir, 'main-ext.js'), gitShow('desktop-app/main-ext.js'));
  fs.mkdirSync(path.join(dir, 'renderer'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'renderer', 'update-manifest.json'), gitShow('desktop-app/renderer/update-manifest.json'));
  // 訓練腳本（開發路徑；打包版不含 renderer/src，見設計頁 §9.3）
  fs.cpSync(path.join(DESK, 'renderer', 'src', 'studio-lib', 'python'), path.join(dir, 'renderer', 'src', 'studio-lib', 'python'), { recursive: true });
  linkNodeModules(dir);
  if (patchDir) applyPatch(dir, patchDir);
  return dir;
}

// 套用 patch：只覆蓋扁平主行程模組（熱更新載入器認得的檔名），含 preload.js；有分段的大檔不在這裡處理。
function applyPatch(dir, patchDir) {
  const m = JSON.parse(fs.readFileSync(path.join(patchDir, 'manifest.v2.json'), 'utf8'));
  const applied = [];
  for (const [rel, info] of Object.entries(m.files)) {
    if (!/^[\w.-]+\.js$/.test(rel) || (info && info.parts)) continue;
    const src = path.join(patchDir, (info && info.path) || rel);
    fs.copyFileSync(src, path.join(dir, rel));
    applied.push(rel);
  }
  return applied;
}

function loadMainExt(installDir, fake, ctxExtra) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(installDir)) delete require.cache[k];
  const ext = require(path.join(installDir, 'main-ext.js'));
  const ctx = Object.assign({ electron: fake, userDataDir: () => fake.app.getPath('userData'), trainPython: PY, fs, path }, ctxExtra || {});
  ext.register(fake.ipcMain, ctx);
  return ext;
}

const CH = ['fa:trainsvc:start', 'fa:trainsvc:cancel', 'fa:trainsvc:status', 'fa:trainsvc:list', 'fa:trainsvc:readEvents'];

// ---------- 重啟模式（獨立行程）：模擬 app 重啟後找回 ----------
if (RESTART_MODE) {
  const [installDir, ud, jobId] = process.argv.slice(process.argv.indexOf('--restart') + 1);
  (async () => {
    const fake = makeFakeElectron(ud);
    const restore = hookElectron(fake);
    const out = {};
    try {
      loadMainExt(installDir, fake);
      const h = (ch) => fake.ipcMain.handlers.get(ch);
      out.statusAfterRestart = await h('fa:trainsvc:status')({}, { id: jobId });
      out.cancel = await h('fa:trainsvc:cancel')({}, { id: jobId });
      await sleep(1500);
      out.statusAfterCancel = await h('fa:trainsvc:status')({}, { id: jobId });
      out.events = await h('fa:trainsvc:readEvents')({}, { id: jobId, fromSeq: 0, limit: 200 });
    } catch (e) { out.error = String((e && e.stack) || e).slice(0, 500); }
    restore();
    process.stdout.write('RESTART_RESULT ' + JSON.stringify(out) + '\n');
    process.exit(0);
  })();
} else {
  // ---------- 主模式 ----------
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-sim-'));
  const patchDir = path.join(tmp, 'patch');
  const installDir = path.join(tmp, 'install');
  const ud = path.join(tmp, 'userdata');
  const failDir = path.join(tmp, 'install-broken');
  let restore = null;
  let patchApplied = [];

  test.before(() => {
    // 1. publish 的組裝流程（不推送、不跑 publish.sh）
    fs.mkdirSync(patchDir, { recursive: true });
    cp.execFileSync(process.execPath, [path.join(DESK, 'scripts', 'make-live-patch.js'), patchDir, '9999', 'install-sim'], { windowsHide: true, stdio: 'ignore' });
    // 2. 乾淨安裝（訓練服務之前）＋ 3. 套用 patch
    buildInstall(installDir, patchDir);
    patchApplied = applyPatch(installDir, patchDir); // 已套用的內容已經在裡面了；這裡只是確認清單
    fs.mkdirSync(ud, { recursive: true });
  });

  test.after(() => {
    try { if (restore) restore(); } catch (_) { /* */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* 殘留的 junction 交給系統 */ }
  });

  test('patch 內容含訓練服務的三個扁平模組，且安裝目錄的檔案 md5 與 patch 一致', () => {
    const m = JSON.parse(fs.readFileSync(path.join(patchDir, 'manifest.v2.json'), 'utf8'));
    const crypto = require('crypto');
    for (const f of ['training-service.js', 'training-event-log.js', 'training-service-ipc.js', 'main-ext.js']) {
      assert.ok(m.files[f], 'patch 缺 ' + f);
      const md5 = crypto.createHash('md5').update(fs.readFileSync(path.join(installDir, f))).digest('hex');
      const want = crypto.createHash('md5').update(fs.readFileSync(path.join(patchDir, (m.files[f].path || f)))).digest('hex');
      assert.equal(md5, want, f + ' 安裝後內容與 patch 不同');
    }
    assert.ok(patchApplied.includes('training-service-ipc.js'));
  });

  test('載入完整的 main-ext.js（electron 為假物件）：五個 fa:trainsvc:* 都有註冊；list() 回 ok:true', async () => {
    const fake = makeFakeElectron(ud);
    restore = hookElectron(fake);
    loadMainExt(installDir, fake);
    for (const ch of CH) assert.equal(typeof fake.ipcMain.handlers.get(ch), 'function', '未註冊 ' + ch);
    const list = await fake.ipcMain.handlers.get('fa:trainsvc:list')({}, {});
    assert.equal(list.ok, true, JSON.stringify(list));
    global.__simFake = fake;
  });

  test('經 IPC 啟動 20 步真擴散：start → status（done）→ readEvents（start／step／done），行程完成後已不在', { skip: !HAS_PY && 'ai-temp 的 python 或資料不在' }, async () => {
    const h = (ch) => global.__simFake.ipcMain.handlers.get(ch);
    const runDir = path.join(tmp, 'run20'); fs.mkdirSync(runDir);
    const start = await h('fa:trainsvc:start')({}, { job: { id: 'sim20', runDir, data: DATA, steps: 20, seed: 1, pred: 'epsilon', lr: 1e-4, batch: 16, T: 1000, ckptEvery: 10 } });
    assert.equal(start.ok, true, JSON.stringify(start));
    // 行程 pid：從狀態檔讀（重啟找回也靠它）
    const stateFile = path.join(ud, 'training-service', 'jobs', 'sim20', 'state.json');
    let pid = null, st = null;
    for (let i = 0; i < 240; i++) {
      if (!pid && fs.existsSync(stateFile)) { try { pid = JSON.parse(fs.readFileSync(stateFile, 'utf8')).pid || null; } catch (_) { /* 寫到一半 */ } }
      st = await h('fa:trainsvc:status')({}, { id: 'sim20' });
      if (st.job && ['done', 'failed', 'lost', 'cancelled'].includes(st.job.state)) break;
      await sleep(500);
    }
    assert.equal(st.job.state, 'done', JSON.stringify(st));
    assert.equal(st.job.step, 20);
    const ev = await h('fa:trainsvc:readEvents')({}, { id: 'sim20', fromSeq: 0, limit: 50 });
    const kinds = ev.events.map((e) => e.kind);
    for (const k of ['start', 'step', 'done']) assert.ok(kinds.includes(k), '事件缺 ' + k + '：' + kinds.join(','));
    assert.equal(ev.more, false);
    // 行程樹收乾淨：完成後 pid 不在（若還在就用 taskkill /T 收掉再判）
    if (pid && pidAlive(pid)) cp.spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    await sleep(300);
    assert.equal(pidAlive(pid), false, '訓練行程完成後仍在：pid ' + pid);
  });

  test('app 重啟後找回進行中的工作：獨立行程重新載入，status 看得到、cancel 能收乾淨', { skip: !HAS_PY && 'ai-temp 的 python 或資料不在' }, async () => {
    const h = (ch) => global.__simFake.ipcMain.handlers.get(ch);
    const runDir = path.join(tmp, 'run-rec'); fs.mkdirSync(runDir);
    const start = await h('fa:trainsvc:start')({}, { job: { id: 'simrec', runDir, data: DATA, steps: 3000, seed: 2, pred: 'epsilon', lr: 1e-4, batch: 16, T: 1000, ckptEvery: 1000 } });
    assert.equal(start.ok, true, JSON.stringify(start));
    const stateFile = path.join(ud, 'training-service', 'jobs', 'simrec', 'state.json');
    let pid = null;
    for (let i = 0; i < 120 && !pid; i++) { await sleep(250); try { pid = JSON.parse(fs.readFileSync(stateFile, 'utf8')).pid || null; } catch (_) { /* */ } }
    assert.ok(pid, '沒有取得行程 pid');
    // 模擬 app 關閉：這個行程不做任何收尾（不 cancel、不 dispose），子行程不 detached，但父行程仍活著，所以行程還在
    const out = cp.execFileSync(process.execPath, [__filename, '--restart', installDir, ud, 'simrec'], { windowsHide: true, encoding: 'utf8', timeout: 120000 });
    const line = out.split('\n').find((l) => l.startsWith('RESTART_RESULT '));
    assert.ok(line, '重啟行程沒有輸出結果：' + out.slice(0, 300));
    const r = JSON.parse(line.slice('RESTART_RESULT '.length));
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.statusAfterRestart.job.state, 'running', JSON.stringify(r.statusAfterRestart));
    assert.equal(r.cancel.ok, true);
    assert.equal(r.cancel.state, 'cancelled');
    assert.equal(r.cancel.processLeft, false, '取消後行程還在');
    assert.equal(r.statusAfterCancel.job.state, 'cancelled');
    assert.ok(r.events.events.some((e) => e.kind === 'anomaly' && /重新接上行程/.test(e.message || '')), '事件沒有記錄重新接上');
    await sleep(500);
    assert.equal(pidAlive(pid), false, '取消後訓練行程仍在：pid ' + pid);
  });

  test('載入失敗（訓練服務模組壞掉）：IPC 仍有處理器，回傳 service_unavailable（不是 No handler registered）', async () => {
    // 壞掉的副本：training-service-ipc.js 丟例外（不是 MODULE_NOT_FOUND，所以不會去網路補）
    fs.mkdirSync(failDir, { recursive: true });
    for (const f of fs.readdirSync(installDir)) {
      const p = path.join(installDir, f);
      if (f.endsWith('.js') && fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(failDir, f));
    }
    fs.writeFileSync(path.join(failDir, 'training-service-ipc.js'), "throw new Error('模擬：訓練服務模組壞掉');\n");
    fs.mkdirSync(path.join(failDir, 'renderer'), { recursive: true });
    fs.copyFileSync(path.join(installDir, 'renderer', 'update-manifest.json'), path.join(failDir, 'renderer', 'update-manifest.json'));
    linkNodeModules(failDir);
    if (restore) restore();
    const fake = makeFakeElectron(path.join(tmp, 'ud-broken'));
    restore = hookElectron(fake);
    loadMainExt(failDir, fake);
    for (const ch of CH) assert.equal(typeof fake.ipcMain.handlers.get(ch), 'function', '降級處理器缺 ' + ch);
    const r = await fake.ipcMain.handlers.get('fa:trainsvc:list')({}, {});
    assert.deepEqual(r, { ok: false, code: 'service_unavailable', message: '背景服務未載入' });
    const s = await fake.ipcMain.handlers.get('fa:trainsvc:start')({}, { job: {} });
    assert.equal(s.code, 'service_unavailable');
  });
}
