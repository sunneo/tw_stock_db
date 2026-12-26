// 狀態存檔介面的整條驗收：真的 _terminalRunPe、視窗主機、外殼 FaWin 與私有檔案系統介面，只有執行器是假的（照 state_slots.js 的訊息回應）。
// 用法：electron state-ui <版本庫> <輸出資料夾> <當作遊戲畫面的 PNG>；逐項結果寫到 result.txt，深淺色各拍一組截圖。
const { app, BrowserWindow, ipcMain } = require('electron');
const http = require('http'), fs = require('fs'), path = require('path');
const [repo, out, png] = process.argv.slice(process.argv.findIndex((a) => /state-ui$/.test(a.replace(/[\\/]+$/, ''))) + 1);
const css = /<style>([\s\S]*?)<\/style>/.exec(fs.readFileSync(path.join(repo, 'desktop-app/renderer/index.html'), 'utf8'))[1];

async function page(C) {
  const fs = require('fs'), { ipcRenderer } = require('electron'), res = [];
  const src = fs.readFileSync(C.repo + '/desktop-app/renderer/src/floating-assistant.js', 'utf8').replace(/\r\n/g, '\n');
  const method = (name) => { const m = new RegExp('^    (async )?' + name + '\\(', 'm').exec(src); if (!m) throw new Error('缺方法 ' + name); return src.slice(m.index, src.indexOf('\n    }\n', m.index) + 7); };
  const blk = (n, t) => { const i = src.indexOf('/* ' + t + '-BEGIN */'), j = src.indexOf('/* ' + t + '-END */', i); if (i < 0) throw new Error('缺區塊 ' + t); return new Function(src.slice(i, j) + '; return ' + n + ';')(); };
  const FaWin = blk('FaWin', 'WIN'), FaWineState = blk('FaWineState', 'WINESTATE'), FaPrivFs = blk('FaPrivFs', 'PRIVFS'), Fap = blk('FaFapFs', 'FAPFS');
  const strs = ['FA_GUI_BRIDGE_SRC', 'FA_GUI_RENDER_SRC', 'FA_GUI_HOST_SRC', 'FA_GUI_PYWORKER_SRC'].map((n) => src.split('\n').find((l) => l.startsWith('const ' + n + ' = ')));
  const rest = ['FA_GUI_ZENITY_SRC', 'FA_GUI_AUDIO_SRC', 'FA_GUI_PYASYNC_SRC', 'FA_GUI_JSPROGRAM_SRC'].map((n) => 'const ' + n + " = '';");
  const a = src.indexOf('    _wineAlloc(size) {'), b = src.indexOf('    _isElf(b)', a);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (s, r) => (r || document).querySelector(s), $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const ok = (name, v, more) => { res.push([!!v, name, v ? undefined : more]); console.log((v ? 'PASS ' : 'FAIL ') + name + (v ? '' : ' ' + JSON.stringify(more === undefined ? null : more))); };
  const shot = (n) => new Promise((r) => { ipcRenderer.once('shot-done', r); requestAnimationFrame(() => requestAnimationFrame(() => ipcRenderer.send('shot', n))); });
  const winSize = async (w, h) => { await new Promise((r) => { ipcRenderer.once('size-done', r); ipcRenderer.send('size', w, h); }); await sleep(250); };
  const click = async (e, wait) => { e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); e.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); e.click(); await sleep(wait === undefined ? 220 : wait); };
  const item = (t, r) => $$('button', r).find((x) => x.textContent === t);
  const im = new Image(); im.src = C.img; await im.decode();
  const gc = new OffscreenCanvas(640, 480), gx = gc.getContext('2d', { willReadFrequently: true }); gx.drawImage(im, 0, 0, 640, 480); const game = gx.getImageData(0, 0, 640, 480).data; gx.drawImage(im, 0, 0, 512, 384); const small = gx.getImageData(0, 0, 512, 384).data;
  // 記憶體當私有檔案系統；假執行器直接把檔案放進來
  const be = new Fap.MemoryBackend({}), T0 = new Date(2026, 11, 26, 21, 4, 9).getTime(); let openErr = null;
  const wipe = () => { be.files.clear(); be.dirs.clear(); be.dirs.add('/'); };
  const put = (name, o) => { const base = '/abc123/' + name, n = o.data === undefined ? 2e6 : o.data; be._put(base + '.wsave', new Uint8Array(n)); be._put(base + '.json', new TextEncoder().encode(JSON.stringify(Object.assign({ v: 1, name, program: 'Game.exe', time: T0, format: 1, pack: 'p1', exe: 'e1', bytes: n, thumb: name + '.jpg' }, o.json)))); };
  let W = null, plan = null, sent = [], say = null;
  class FakeWorker {
    constructor() { W = this; }
    terminate() { this.dead = true; }
    emit(m) { if (!this.dead) this.onmessage({ data: m }); }
    postMessage(m) {
      if (m.type === 'run') { this.run = m; setTimeout(() => { this.emit({ type: 'gui_window', hwnd: 7, x: 0, y: 0, w: 640, h: 480 }); this.emit({ type: 'gui_frame', hwnd: 7, x: 0, y: 0, w: 640, h: 480, sw: 640, sh: 480, rgba: new Uint8Array(game) }); }, 20); return; }
      if (m.type === 'state') { sent.push(m); if (plan) plan(m, (x) => this.emit(Object.assign({ type: 'state', op: m.op, id: m.id }, x))); }
    }
  }
  const Cls = new Function('FA_WINE_CONSOLE_SRC', 'Worker', 'URL', 'FaWin', 'FaWineState', 'FaPrivFs', strs.concat(rest).join('\n') + '\nreturn class {\n' + src.slice(a, b) + ['_faGuiModule', '_pyBridgeGui', '_terminalGuiHost', '_wineStateStore', '_terminalWineState', '_terminalStdinFeed', '_terminalReadStdinLine'].map(method).join('') + '}')('x', FakeWorker, { createObjectURL: () => 'x', revokeObjectURL() {} }, FaWin, FaWineState, FaPrivFs);
  const box = $('#term'), keys = []; let running = null, subsystem = 2, launched = null;
  const o = new Cls(), fsStub = { readdirSync: () => [], statSync() { throw new Error('ENOENT'); } };
  Object.assign(o, {
    advancedSettings: {}, _peInfo: () => ({ machine: 0x14c, subsystem }), _elfParseArgs: () => ({ args: [], error: null }), _hydrateReferencedFapMounts: async () => {}, _terminalResolvePath: (c, t) => (t[0] === '/' ? t : c + '/' + t), _terminalIsDir: (f, p) => p === '/work',
    _terminalSandboxFileBytes: () => new Uint8Array(0), _terminalRegisterAbort: () => () => {}, _terminalSetExit(s, c) { s.code = c; }, _ensureTerminalFsStore: async () => fsStub, _ensureBashWasmLoaded: async () => null, _shQuote: (x) => "'" + x + "'",
    _terminalWine: async (s, text, t, onProc) => { launched = { text, cwd: s.cwd }; await o._terminalRunPe(s, fsStub, 'Game.exe', new Uint8Array(8), '-w', 0, '/work/Game.exe', onProc); return s.code; }, _privWineC: async () => {}, _terminalFlushLive() {}, _wineCdromMessage: async () => ({}), _wineLoadTree: async () => ({ files: {}, count: 0, bytes: 0 }), _guiAudio: async () => ({}),
    _privOpen: async () => ({ kind: 'opfs', part: async (p, fn) => { if (p !== 'wine-states') throw new Error('分區 ' + p); if (openErr) throw new Error(openErr); return fn(new Fap.FapMountFs(be, { label: p, writable: true })); } }),
  });
  const session = (name) => { const s = { name, cwd: '/work', container: box, userExportedEnv: new Map(), out: '', term: { write: (t) => { s.out += String(t).replace(/\x1b\[\d*m/g, ''); } } }; return s; };
  const READY = { type: 'state', op: 'ready', supported: true, dir: 'wine-states/abc123', compat: { format: 1, pack: 'p1', exe: 'e1' } };
  const start = async () => {
    sent = []; plan = null; subsystem = 2;
    running = o._terminalRunPe(session('終端機1'), fsStub, 'Game.exe', new Uint8Array(8), "-w 'a b'", 0, '/work/Game.exe');
    for (let i = 0; i < 100 && !$('.gui-window canvas'); i++) await sleep(20);
    await sleep(260); return $('.gui-window');
  };
  const pill = () => $('.fa-wst'), main = () => $('.fa-wst-main'), phase = () => pill() && pill().getAttribute('data-phase'), size = (v, w) => { v.style.width = w + 'px'; return sleep(80); };
  const open = () => ($('.fa-wst-items').offsetWidth ? $('.fa-wst-items') : $('.fa-wst-menu'));   // 展開或下拉，看當下是哪一種
  const inside = (e, p) => { const x = e.getBoundingClientRect(), y = p.getBoundingClientRect(); return x.left >= y.left - 0.5 && x.right <= y.right + 0.5 && x.top >= y.top - 0.5 && x.bottom <= y.bottom + 0.5; };
  const apart = (x, y) => x.getBoundingClientRect().right <= y.getBoundingClientRect().left + 0.5;
  const dark = (v) => { const d = { bg: '#1b2027', surface: '#262c35', fg: '#e6edf3', muted: '#9fb0c3', border: '#3b434e', hover: '#333b46' }; for (const [k, x] of Object.entries(d)) v.style.setProperty('--gui-' + k, x); v.style.background = d.bg; v.style.color = d.fg; v.setAttribute('data-scheme', 'dark'); };

  for (const theme of ['light', 'dark']) {
    const T = (name, v, more) => ok(theme + ' ' + name, v, more), S = (n) => shot(theme + '-' + n);
    document.documentElement.setAttribute('data-theme', theme); document.body.style.background = theme === 'light' ? '#e9edf2' : '#0f1419'; wipe();
    let v = await start(); if (theme === 'dark') dark(v); v.style.left = '40px'; v.style.top = '40px';
    const barH = $('.gui-titlebar', v).offsetHeight; T('沒收到 ready 不顯示', !pill());
    W.emit({ type: 'state', op: 'ready', supported: false, reason: 'x' }); T('不支援不顯示', !pill());
    W.emit(READY); await sleep(60);
    T('ready 後出現', pill() && main().textContent === '狀態存檔'); T('標題列高度不變', $('.gui-titlebar', v).offsetHeight === barH, [$('.gui-titlebar', v).offsetHeight, barH]); T('配色跟標題列', pill().dataset.tone === theme, pill().dataset.tone);
    T('高 28 像素、橢圓', pill().offsetHeight === 28 && getComputedStyle(pill()).borderTopLeftRadius === '999px', pill().offsetHeight); 
    await S('01-收合');
    // 往右展開
    const x0 = v.getBoundingClientRect().left; await click(main());
    const items = $('.fa-wst-items'), tb = $('.gui-titlebar', v), ctl = $$('.gui-titlebar>button', v)[0], title = $('.gui-titlebar>span', v), c = $('canvas', v);
    T('往右展開三項', main().getAttribute('aria-expanded') === 'true' && !$('.fa-wst-menu') && items.offsetWidth > 100 && $$('button', items).map((x) => x.textContent).join() === '存檔,讀檔,管理');
    T('不蓋住標題與視窗按鈕', apart(title, pill()) && apart(pill(), ctl) && inside(pill(), tb) && title.scrollWidth <= title.clientWidth + 1); await S('02-往右展開');
    main().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 60 })); document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 300, clientY: 200 })); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); T('按按鈕不拖動視窗', v.getBoundingClientRect().left === x0);
    await click(main()); T('再點一次收合', items.offsetWidth === 0); await click(main()); await click(c); T('點別處收合', items.offsetWidth === 0);
    c.addEventListener('keydown', (e) => keys.push(e.key)); keys.length = 0; await click(main()); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); T('Esc 收合而且不傳給遊戲', main().getAttribute('aria-expanded') === 'false' && !keys.length, keys); await sleep(200);
    c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); T('收合時 Esc 照常給遊戲', keys.join() === 'Escape');
    // 放不下就下拉；縮放時重新判斷
    await click(main()); await size(v, 420); T('展開中縮窄改成下拉', $('.fa-wst-menu') && !items.style.width.replace(/^0(px)?$/, '')); await sleep(200);
    T('放得下文字就留著', !pill().classList.contains('mini')); T('下拉三項、每項至少 40 像素', $$('.fa-wst-menu button').length === 3 && $$('.fa-wst-menu button').every((x) => x.offsetHeight >= 40)); T('下拉在按鈕下方', $('.fa-wst-menu').getBoundingClientRect().top >= pill().getBoundingClientRect().bottom); await S('03-下拉');
    await size(v, 800); T('下拉中拉寬改成展開', !$('.fa-wst-menu') && main().getAttribute('aria-expanded') === 'true'); await click(main());
    await size(v, 270); T('標題太窄只留圖示', pill().classList.contains('mini') && inside(pill(), tb) && apart(pill(), ctl) && inside(ctl, tb)); await click(main()); await S('04-標題太窄'); await click(main()); await size(v, 700); T('拉寬後文字回來', !pill().classList.contains('mini'));
    // 存檔：進行中 → 等待 → 進行中 → 完成
    plan = (m, s) => { say = s; }; await click(main()); await click(item('存檔', items), 60); T('送出存檔訊息', sent.length === 1 && sent[0].op === 'save' && sent[0].id && /^\d{8}-\d{6}$/.test(sent[0].name), sent);
    T('進行中停用', main().disabled && phase() === 'busy' && /存檔中/.test(main().textContent)); await click(main(), 30); T('停用時點了沒反應', main().getAttribute('aria-expanded') === 'false');
    say({ phase: 'wait' }); await sleep(30); T('等待提示', /等待可存檔的時機/.test(main().textContent) && phase() === 'wait', main().textContent); await sleep(200); await S('05-等待'); say({ phase: 'busy' }); await sleep(30); await S('06-存檔中');
    W.emit({ type: 'state', op: 'save', id: '別的', phase: 'done', ms: 1 }); T('不是這次的回覆不理會', main().disabled);
    put(sent[0].name, {}); say({ phase: 'done', ms: 1234, bytes: 2e6 }); await sleep(120); T('完成顯示花費時間', main().textContent === '已存檔 1.2 秒' && !main().disabled, main().textContent); await S('07-完成');
    const jpg = be.files.get('/abc123/' + sent[0].name + '.jpg'); T('縮圖存在同一資料夾', jpg && jpg.bytes[0] === 0xff && jpg.bytes[1] === 0xd8 && jpg.bytes.length < 60000, jpg && jpg.bytes.length);
    const st = JSON.parse(new TextDecoder().decode(be.files.get('/abc123/' + sent[0].name + '.start').bytes)); T('記下啟動方式', st.path === '/work/Game.exe' && st.args === "-w 'a b'" && st.cwd === '/work', st);
    await sleep(2600); T('一會兒後復原', main().textContent === '狀態存檔' && phase() === 'idle');
    plan = (m, s) => s({ phase: 'error', reason: '影片播放中不能存檔，請等影片播完再試' }); await click(main()); await click(item('存檔', items)); T('失敗說明原因', phase() === 'error' && /影片播放中/.test($('.fa-wst-tip').textContent)); await S('08-失敗'); await click(c); T('點別處關掉說明', !$('.fa-wst-tip'));
    plan = (m, s) => s({ phase: 'done', ms: 500, note: '存檔之後改過的檔案：save.dat' }); await click(main()); await click(item('存檔', items)); T('成功但有提醒也會說', phase() === 'done' && /save\.dat/.test($('.fa-wst-tip').textContent)); await click(c);
    // 讀檔
    wipe(); await click(main()); await click(item('讀檔', items)); T('清單空白', /還沒有存檔/.test($('.fa-wst-dlg').textContent)); await S('09-清單空白'); await click($('.fa-wst-dlg .x'));
    const thumb = (n) => be._put('/abc123/' + n + '.jpg', jpg.bytes), A = '20261226-210409', B = '20261226-195500', D = '20261225-223010', E = '20261225-120000';
    const fill = () => { put(A, {}); thumb(A); put(B, { data: 34e6, json: { time: T0 - 4149000 } }); thumb(B); put(D, { json: { time: T0 - 81e6, pack: 'p0' } }); thumb(D); put(E, { json: { time: T0 - 119e6, bytes: 9 } }); be._put('/abc123/half.tmp', new Uint8Array(3)); };
    fill(); await click(main()); await click(item('讀檔', items)); let rows = $$('.fa-wst-row'); T('清單依時間排、有縮圖', rows.length === 4 && $('.t', rows[0]).textContent === '2026/12/26 21:04:09' && $('img', rows[0]) && !$('img', rows[3]), rows.map((x) => x.textContent));
    T('版本不合與不完整不能讀', item('讀取', rows[2]).disabled && /別的版本/.test(rows[2].textContent) && item('讀取', rows[3]).disabled && /沒有寫完整/.test(rows[3].textContent) && !item('讀取', rows[0]).disabled); await sleep(120); await S('10-讀檔清單');
    keys.length = 0; c.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); T('清單開著時按鍵不進遊戲', !keys.length);
    sent = []; plan = (m, s) => { say = s; }; await click(item('讀取', rows[1])); T('讀之前先確認', !sent.length && /目前的進度會被蓋掉/.test($('.fa-wst-dlg').textContent)); await S('11-讀檔確認');
    await click(item('取消', $('.fa-wst-askbox'))); T('取消就不讀', !sent.length && !$('.fa-wst-askbox')); await click(item('讀取', $$('.fa-wst-row')[1])); await click(item('讀取', $('.fa-wst-askbox')));
    T('送出讀檔訊息', sent.length === 1 && sent[0].op === 'load' && sent[0].name === B && !$('.fa-wst-dlg') && /讀檔中/.test(main().textContent), sent);
    // 讀檔途中視窗大小改變：標題列是新的元素，狀態要接得上
    W.emit({ type: 'gui_window', hwnd: 7, x: 0, y: 0, w: 512, h: 384 }); await sleep(300); W.emit({ type: 'gui_frame', hwnd: 7, x: 0, y: 0, w: 512, h: 384, sw: 512, sh: 384, rgba: new Uint8Array(small) }); v = $('.gui-window'); if (theme === 'dark') dark(v); await sleep(60); T('視窗重開後按鈕還在、狀態不斷', pill() && inside(pill(), v) && /讀檔中/.test(main().textContent), main() && main().textContent);
    T('還沒開始讀時不遮', !$('.fa-wst-cover')); say({ phase: 'busy' }); await sleep(120); const cv = $('.fa-wst-cover'), near = (a, b) => ['left', 'top', 'right', 'bottom'].every((k) => Math.abs(a[k] - b[k]) < 1.5);
    T('讀檔時用縮圖蓋住畫面', cv && /blob:/.test(cv.style.backgroundImage) && near(cv.getBoundingClientRect(), $('canvas', v).getBoundingClientRect()) && getComputedStyle(cv).pointerEvents === 'none', cv && [cv.style.cssText, $('canvas', v).getBoundingClientRect()]); await S('17-讀檔遮罩');
    say({ phase: 'done', ms: 800 }); await sleep(50); T('新畫面還沒到時繼續蓋著', $('.fa-wst-cover')); W.emit({ type: 'gui_frame', hwnd: 7, x: 0, y: 0, w: 512, h: 384, sw: 512, sh: 384, rgba: new Uint8Array(small) }); await sleep(80); T('新畫面一到就拿掉', !$('.fa-wst-cover')); T('讀檔完成', main().textContent === '已讀檔 0.8 秒', main().textContent); await sleep(2600);
    // 管理
    v.style.left = '40px'; v.style.top = '40px'; await size(v, 700); await click(main()); await click(item('管理', open())); T('管理顯示合計', /4 個，共 /.test($('.fa-wst-head').textContent), $('.fa-wst-head').textContent); await sleep(120); await S('12-管理');
    await click(item('刪除', $$('.fa-wst-row')[2])); T('刪除先確認', be.files.has('/abc123/' + D + '.wsave') && /救不回來/.test($('.fa-wst-dlg').textContent)); await S('13-刪除確認'); await click(item('刪除', $('.fa-wst-askbox')));
    T('只刪那一個，三個檔都刪', $$('.fa-wst-row').length === 3 && ![...be.files.keys()].some((k) => k.includes(D)) && be.files.has('/abc123/' + A + '.wsave')); await click(item('全部刪除')); await click(item('全部刪除', $('.fa-wst-askbox')));
    T('全部刪除', /還沒有存檔/.test($('.fa-wst-dlg').textContent) && ![...be.files.keys()].some((k) => /wsave|json|jpg/.test(k)), [...be.files.keys()]); await click($('.fa-wst-dlg .x'));
    openErr = '磁碟忙碌'; await click(main()); await click(item('讀檔', open())); T('清單讀不出來會說明', /磁碟忙碌/.test($('.fa-wst-msg.bad').textContent)); openErr = null; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(30); T('Esc 關閉清單', !$('.fa-wst-dlg'));
    // 手機寬度：一律下拉
    await winSize(390, 760); v.style.left = '0px'; await size(v, 390); fill(); await click(main()); T('手機寬度用下拉', $('.fa-wst-menu') && $('.fa-wst-items').offsetWidth === 0); await sleep(160); await S('14-手機下拉');
    await click(item('讀檔', $('.fa-wst-menu'))); await sleep(200); const d = $('.fa-wst-dlg').getBoundingClientRect(); T('手機清單不超出畫面', d.left >= 0 && d.right <= innerWidth && $('.fa-wst-list').scrollWidth <= $('.fa-wst-list').clientWidth); await S('15-手機清單'); await click($('.fa-wst-dlg .x')); await winSize(1000, 720);
    // 對話框不放按鈕；程式結束全部收掉
    W.emit({ type: 'gui_window', hwnd: 9, x: 700, y: 10, w: 200, h: 100 }); W.emit({ type: 'gui_frame', hwnd: 9, x: 0, y: 0, w: 200, h: 100, sw: 200, sh: 100, rgba: new Uint8Array(80000).fill(200) }); await sleep(250); T('只有主視窗有按鈕', $$('.gui-window').length === 2 && $$('.fa-wst').length === 1);
    W.emit({ type: 'gui_window', hwnd: 7, gone: true }); await sleep(250); T('主視窗關掉後按鈕移到還開著的視窗', $$('.gui-window').length === 1 && $$('.fa-wst').length === 1 && $('.gui-window .fa-wst')); await size($('.gui-window'), 700);
    plan = () => {}; await click(main()); await click(item('存檔', open()), 30); W.emit({ type: 'end', exitCode: 0 }); await running; await sleep(50); T('程式結束後收乾淨', !$('.fa-wst') && !$('.gui-window') && !$('.fa-wst-menu,.fa-wst-dlg,.fa-wst-tip') && !o._wineProcs.size);
  }

  // 另一個終端機：遊戲占住終端機1 時，從終端機2 下 winestate
  {
    const T = (name, v, more) => ok('指令 ' + name, v, more), B = session('終端機2'), cmd = async (...a) => { B.out = ''; const code = await o._terminalWineState(B, a); return { code, text: B.out }; };
    document.body.style.background = '#e9edf2'; wipe(); let r = await cmd('ps'); T('沒有程式', r.code === 0 && /沒有執行中/.test(r.text)); r = await cmd('save', 'a'); T('沒有程式不能存', r.code === 1);
    await start(); r = await cmd('ps'); T('看得到別的終端機的程式', r.code === 0 && /Game\.exe +0:0\d +終端機1 +啟動中/.test(r.text), r.text); r = await cmd('save', 'a'); T('還沒準備好', r.code === 1 && /啟動中/.test(r.text) && !sent.length, r.text);
    W.emit(READY); await sleep(60);
    const posted = []; W.postMessage = ((f) => function (m) { if (m.type === 'input') posted.push(m.ev); return f.call(this, m); })(W.postMessage); let ring = W.run.inputSab && new Int32Array(W.run.inputSab), n0 = ring && Atomics.load(ring, 0);
    plan = (m, s) => { say = s; }; let p = cmd('save', '魔王前'); await sleep(700); T('同一種訊息', sent.length === 1 && sent[0].type === 'state' && sent[0].op === 'save' && sent[0].name === '魔王前', sent); T('按鈕同步顯示進度', main().disabled && /存檔中/.test(main().textContent));
    const wakes = ring ? Atomics.load(ring, 0) - n0 : posted.length; T('沒有回覆時叫醒程式', wakes >= 1 && wakes <= 3 && (!ring || (ring[4 + (n0 % 256) * 8] === 7 && ring[4 + (n0 % 256) * 8 + 3] === 0 && ring[4 + (n0 % 256) * 8 + 6] === 7)), wakes);
    r = await o._terminalWineState(session('終端機3'), ['save', '別的']); T('同時只做一件', r === 1 && sent.length === 1);
    say({ phase: 'wait' }); await sleep(20); say({ phase: 'busy' }); await sleep(20); const n1 = ring ? Atomics.load(ring, 0) : posted.length; await sleep(700); T('開始後不再叫', (ring ? Atomics.load(ring, 0) : posted.length) === n1);
    put('魔王前', {}); say({ phase: 'done', ms: 300, bytes: 2e6 }); r = await p; T('存檔完成', r.code === 0 && /等待可存檔/.test(r.text) && /已存檔 魔王前（Game\.exe，1\.9 MB，程式停住 0\.3 秒）/.test(r.text), r.text); T('指令也有縮圖與啟動方式', be.files.has('/abc123/魔王前.jpg') && be.files.has('/abc123/魔王前.start')); T('按鈕也顯示結果', /已存檔 0\.3 秒/.test(main().textContent), main().textContent); await shot('16-指令存檔');
    r = await cmd('save', '魔王前'); T('同名不覆寫', r.code === 1 && /--force/.test(r.text) && sent.length === 1); plan = (m, s) => s({ phase: 'error', reason: '影片播放中不能存檔' }); r = await cmd('save', '--force', '魔王前'); T('失敗印原因', r.code === 1 && /影片播放中/.test(r.text) && sent.length === 2);
    plan = (m, s) => s({ phase: 'done', ms: 100 }); r = await cmd('load', '魔王前'); T('讀檔', r.code === 0 && sent[2].op === 'load' && /已讀檔/.test(r.text), r.text); r = await cmd('load', '沒有'); T('讀不存在的', r.code === 1 && sent.length === 3);
    // 第二個程式（主控台）：要指定編號
    const W1 = W; subsystem = 3; const s3 = session('終端機3'), run2 = o._terminalRunPe(s3, fsStub, 'con.exe', new Uint8Array(8), '', 0, '/work/con.exe'); await sleep(60); r = await cmd('save', 'x'); T('兩個程式要指定編號', r.code === 1 && /指定編號/.test(r.text) && /con\.exe.*主控台程式，還不能存檔/.test(r.text), r.text);
    const ids = [...o._wineProcs.keys()]; r = await cmd('save', String(ids[1]), 'x'); T('主控台程式說明不能存', r.code === 1 && /主控台/.test(r.text)); r = await cmd('load', String(ids[0]), '魔王前'); T('指定編號', r.code === 0); r = await cmd('load', '99', '魔王前'); T('沒有這個編號', r.code === 1);
    W.emit({ type: 'end', exitCode: 0 }); await run2;
    // 存到一半程式結束
    plan = () => {}; p = cmd('save', '半途'); await sleep(50); W1.emit({ type: 'end', exitCode: 0 }); r = await p; await running; T('存檔中程式結束', r.code === 1 && /程式已經結束/.test(r.text), r.text);
    // run：啟動並直接讀到該點
    const go = (ready, reply) => { subsystem = 2; sent = []; plan = reply; const q = cmd('run', '魔王前'); return (async () => { for (let i = 0; i < 100 && (!W || W.dead || !W.run || !$('.gui-window')); i++) await sleep(20); await sleep(100); const w = W; w.emit(ready); return { q, w }; })(); };
    W = null; let g = await go(READY, (m, s) => s({ phase: 'done', ms: 200 })); await sleep(100); T('run 啟動後讀檔', sent.length === 1 && sent[0].op === 'load' && launched.text === "'Game.exe' -w 'a b'" && launched.cwd === '/work', [sent, launched]); g.w.emit({ type: 'end', exitCode: 5 }); r = await g.q; T('run 傳回程式的結束碼', r.code === 5 && /已讀檔/.test(r.text), r);
    W = null; g = await go(Object.assign({}, READY, { dir: 'wine-states/zzz' }), () => {}); r = await g.q; T('執行檔不同就停下', r.code === 1 && /不是存檔時的版本/.test(r.text) && g.w.dead && !sent.length, r); W = null; g = await go(READY, (m, s) => s({ phase: 'error', reason: '壞了' })); r = await g.q; T('讀不到就停下', r.code === 1 && /壞了/.test(r.text) && g.w.dead, r);
    // list 與 rm
    be._put('/def/魔王前.wsave', new Uint8Array(9)); be._put('/def/魔王前.json', new TextEncoder().encode('{"program":"B.exe","time":"2026-12-26T01:00:00Z","version":8,"fp":"def","bytes":9}')); r = await cmd('list'); T('list 列出全部', r.code === 0 && /abc123\/魔王前/.test(r.text) && /def\/魔王前/.test(r.text) && /共 2 個/.test(r.text), r.text);
    r = await cmd('rm', '魔王前'); T('同名要寫清楚', r.code === 1 && /def\/魔王前/.test(r.text) && be.files.has('/def/魔王前.wsave')); r = await cmd('run', 'def/魔王前'); T('沒有啟動方式', r.code === 1 && /winestate load/.test(r.text));
    const type = async (t, ...a) => { const q = cmd(...a); await sleep(60); o._terminalStdinFeed(B, t); return q; }; r = await type('n\r', 'rm', 'def/魔王前'); T('不確認就不刪', r.code === 1 && /救不回來/.test(r.text) && be.files.has('/def/魔王前.wsave'), r.text); r = await type('y\r', 'rm', 'def/魔王前'); T('確認後刪除', r.code === 0 && !be.files.has('/def/魔王前.wsave') && be.files.has('/abc123/魔王前.wsave'));
    B.out = ''; T('不能問就不刪', (await o._terminalWineState(B, ['rm', '魔王前'], true)) === 1 && /--yes/.test(B.out) && be.files.has('/abc123/魔王前.wsave')); r = await cmd('rm', '魔王前', '--yes'); T('--yes 直接刪，附屬檔一起', r.code === 0 && ![...be.files.keys()].some((k) => /abc123/.test(k)), [...be.files.keys()]);
    r = await cmd('--help'); T('說明', r.code === 0 && /winestate run/.test(r.text)); for (const a of [[], ['nope'], ['save'], ['save', 'x', 'y'], ['ps', '--x'], ['save', 'a/b']]) T('用法錯誤 ' + a.join(' '), [1, 2].includes((await cmd(...a)).code)); T('全部收乾淨', !o._wineProcs.size && !$('.fa-wst') && !$('.gui-window'));
  }
  ipcRenderer.send('done', res);
}

app.commandLine.appendSwitch('force-device-scale-factor', '1'); app.setPath('userData', path.join(out, '..', 'savestate-ui-udd'));
app.whenReady().then(() => {
  fs.mkdirSync(out, { recursive: true });
  const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Content-Type': 'text/html; charset=utf-8' };
  const img = 'data:image/png;base64,' + fs.readFileSync(png).toString('base64');
  const html = '<!doctype html><style>' + css + '</style><style>body{margin:0;min-height:100vh}#term{position:fixed;inset:0}</style><div id="term"></div><script>(' + page.toString() + ')(' + JSON.stringify({ repo, img }) + ').catch((e) => { console.log("FAIL 例外 " + (e && e.stack || e)); require("electron").ipcRenderer.send("done", [[false, "例外", String(e && e.stack || e)]]); });</script>';
  const srv = http.createServer((q, r) => { r.writeHead(200, H); r.end(html); });
  srv.listen(0, '127.0.0.1', () => {
    const win = new BrowserWindow({ show: false, width: 1000, height: 720, useContentSize: true, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, offscreen: true } }); win.webContents.setFrameRate(60);
    ipcMain.on('shot', async (e, n) => { fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); e.reply('shot-done'); });
    ipcMain.on('size', (e, w, h) => { win.setContentSize(w, h); setTimeout(() => e.reply('size-done'), 200); });
    win.webContents.on('console-message', (e, l, m) => { if (/^(PASS|FAIL)/.test(m) || l >= 3) console.log(m); });
    ipcMain.on('done', (e, r) => { const bad = r.filter((x) => !x[0]).length; fs.writeFileSync(path.join(out, 'result.txt'), r.map((x) => (x[0] ? 'PASS ' : 'FAIL ') + x[1] + (x[2] === undefined ? '' : ' ' + JSON.stringify(x[2]))).join('\n') + '\nRESULT pass ' + (r.length - bad) + ' fail ' + bad + '\n'); app.exit(bad ? 1 : 0); });
    setTimeout(() => { console.log('RESULT 逾時'); app.exit(2); }, 150000);
    win.loadURL('http://127.0.0.1:' + srv.address().port + '/');
  });
});
