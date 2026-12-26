/* Wine 視窗標題列的「狀態存檔」（UMD，頁面端）：收合成一顆橢圓按鈕；放得下就往右展開成「存檔｜讀檔｜管理」，放不下（或手機寬度）改成下拉選單。
 * 真正的存檔、讀檔由執行器做，這裡只送訊息、顯示進度、列出與刪除檔案、補縮圖。規格：desktop-app/docs/DESIGN.wine-savestate.md「按鈕樣式」。
 *   create({ doc, send(msg), store, snapshot(), z(el), reduced }) → { onMessage(m), mount(view), unmount(), dispose(), state() }
 *     send：送 { type:'state', op:'save'|'load', id, name } 給執行器
 *     onMessage：執行器的 { type:'state', op:'ready'|'save'|'load', … }；收到 ready 且 supported 才會出現按鈕
 *     store：{ list(ready) → Promise<項目[]>, thumb(ready, name, bytes) → Promise, remove(ready, names) → Promise }（見 createStore）
 *     snapshot：目前畫面縮小成 JPEG 位元組（沒有就 null）
 *   createStore({ open(fn) })：私有檔案系統 wine-states/<程式指紋>/ 的列表、縮圖與刪除；open(fn) 開分區並交給 fn(fs)。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaWineState = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // 橢圓按鈕的材質以桌面版右上角（renderer/index.html 的 .fa-pill）為準；網頁版沒有那份樣式時才用這份，內容由測試比對保持一致
  var PILL = {
    base: 'height:var(--fa-pill-h,28px) !important;box-sizing:border-box !important;border-radius:999px !important;align-items:center;justify-content:center;line-height:1 !important;vertical-align:middle;'
      + 'font-family:-apple-system,"SF Pro Text","Segoe UI","Microsoft JhengHei",sans-serif;font-size:12px !important;font-weight:500 !important;border:1px solid rgba(255,255,255,.12) !important;color:#e6edf3;'
      + 'background:linear-gradient(180deg,rgba(255,255,255,.15),rgba(255,255,255,.06)) !important;box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 1px 2px rgba(0,0,0,.35);transition:background .15s ease,box-shadow .15s ease,transform .1s ease;',
    light: 'color:#1f2328;border-color:rgba(0,0,0,.14) !important;background:linear-gradient(180deg,#ffffff,#eef0f3) !important;box-shadow:inset 0 1px 0 #fff,0 1px 2px rgba(0,0,0,.12);',
  };
  var FALLBACK = '.fa-pill{' + PILL.base + '}.fa-pill[data-tone="light"]{' + PILL.light + '}';
  var CSS = [
    // 標題列：標題只占自己的寬度，按鈕接在後面，剩下的空白由 .fa-wst-gap 吃掉
    '.fa-wst.fa-pill{display:inline-flex;flex:0 0 auto;margin:-4px 0 -4px 10px;padding:0;overflow:hidden;cursor:default;user-select:none;letter-spacing:0;white-space:nowrap;font-variant-numeric:tabular-nums}',
    '.fa-wst-gap{flex:1 1 0;min-width:0;align-self:stretch}',
    '.fa-wst button{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:100%;padding:0 12px;cursor:pointer;font:inherit;color:inherit;white-space:nowrap}',
    '.fa-wst button:hover{background:rgba(127,127,127,.2)}.fa-wst button:active{background:rgba(127,127,127,.32)}',
    '.fa-wst button:focus-visible,.fa-wst-menu button:focus-visible,.fa-wst-dlg button:focus-visible{outline:2px solid #2f81f7;outline-offset:-2px;border-radius:999px}',
    '.fa-wst button[disabled]{cursor:default;opacity:.85}.fa-wst button[disabled]:hover{background:none}',
    '.fa-wst svg{width:12px;height:12px;flex:0 0 auto}.fa-wst.mini .fa-wst-label{display:none}.fa-wst.mini .fa-wst-main{padding:0 9px}',
    '.fa-wst-items{display:inline-flex;height:100%;width:0;overflow:hidden;transition:width .15s ease}.fa-wst-items>button{border-left:1px solid rgba(127,127,127,.35);flex:0 0 auto}',
    '.fa-wst-spin{width:11px;height:11px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:fa-wst-r .8s linear infinite;flex:0 0 auto;box-sizing:border-box}@keyframes fa-wst-r{to{transform:rotate(1turn)}}',
    '.fa-wst[data-res=ok] .fa-wst-main{color:#1a7f37}.fa-wst[data-res=bad] .fa-wst-main{color:#cf222e}.fa-wst[data-tone=dark][data-res=ok] .fa-wst-main{color:#56d364}.fa-wst[data-tone=dark][data-res=bad] .fa-wst-main{color:#ff7b72}',
    '.fa-wst-menu,.fa-wst-tip,.fa-wst-dlg{--bg:#fff;--fg:#1f2328;--mut:#59636e;--bd:rgba(0,0,0,.14);--hov:#eef0f3;--bad:#cf222e;color:var(--fg);background:var(--bg);border:1px solid var(--bd);box-shadow:0 10px 34px rgba(0,0,0,.28);'
      + 'font:13px/1.5 -apple-system,"SF Pro Text","Segoe UI","Microsoft JhengHei",sans-serif;box-sizing:border-box}',
    '.fa-wst-menu[data-tone=dark],.fa-wst-tip[data-tone=dark],.fa-wst-dlg[data-tone=dark]{--bg:#22272e;--fg:#e6edf3;--mut:#9fb0c3;--bd:rgba(255,255,255,.16);--hov:rgba(255,255,255,.1);--bad:#ff7b72}',
    '.fa-wst-menu{position:fixed;min-width:150px;padding:5px;border-radius:14px;animation:fa-wst-in .15s ease}@keyframes fa-wst-in{from{opacity:0;transform:translateY(-4px)}}',
    '.fa-wst-menu button{all:unset;box-sizing:border-box;display:flex;align-items:center;width:100%;min-height:40px;padding:0 14px;border-radius:10px;cursor:pointer}.fa-wst-menu button:hover{background:var(--hov)}',
    '.fa-wst-tip{position:fixed;max-width:min(320px,calc(100vw - 16px));padding:9px 13px;border-radius:12px;white-space:normal}.fa-wst-tip b{color:var(--bad);font-weight:600}',
    '.fa-wst-back{position:fixed;inset:0;background:rgba(0,0,0,.36);display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box}',
    '.fa-wst-dlg{width:min(520px,100%);max-height:min(620px,100%);display:flex;flex-direction:column;border-radius:16px;overflow:hidden;animation:fa-wst-in .15s ease}',
    '.fa-wst-head{display:flex;align-items:center;gap:10px;padding:12px 10px 10px 18px;border-bottom:1px solid var(--bd)}.fa-wst-head b{font-size:15px;font-weight:600}.fa-wst-head span{color:var(--mut);flex:1;min-width:0}',
    '.fa-wst-list{overflow:auto;padding:8px;min-height:120px}.fa-wst-msg{padding:34px 20px;text-align:center;color:var(--mut)}.fa-wst-msg.bad{color:var(--bad)}',
    '.fa-wst-row{display:flex;align-items:center;gap:12px;padding:8px;border-radius:12px;flex-wrap:wrap}.fa-wst-row:hover{background:var(--hov)}.fa-wst-row.ask{background:var(--hov)}',
    '.fa-wst-row img,.fa-wst-noimg{width:112px;height:84px;object-fit:contain;background:#000;border-radius:8px;flex:0 0 auto}.fa-wst-noimg{display:flex;align-items:center;justify-content:center;color:#9aa4af;font-size:12px}',
    '.fa-wst-row.no img{opacity:.45}.fa-wst-info{flex:1 1 130px;min-width:0}.fa-wst-info div{overflow-wrap:anywhere}.fa-wst-info .t{font-weight:600}.fa-wst-info .m{color:var(--mut);font-size:12px}.fa-wst-info .w{color:var(--bad);font-size:12px}',
    '.fa-wst-dlg button{all:unset;box-sizing:border-box;min-height:40px;min-width:40px;padding:0 16px;border-radius:999px;text-align:center;cursor:pointer;border:1px solid var(--bd);white-space:nowrap}.fa-wst-dlg button:hover{background:var(--hov)}',
    '.fa-wst-dlg button.x{border:none;padding:0;font-size:18px}.fa-wst-dlg button.go{background:#2f81f7;border-color:#2f81f7;color:#fff}.fa-wst-dlg button.del{background:#cf222e;border-color:#cf222e;color:#fff}.fa-wst-dlg button.go:hover,.fa-wst-dlg button.del:hover{filter:brightness(1.08)}',
    '.fa-wst-dlg button[disabled]{opacity:.45;cursor:default}.fa-wst-askbox{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:1 1 100%;flex-wrap:wrap}.fa-wst-askbox span{flex:1 1 180px}',
    '@media (prefers-reduced-motion:reduce){.fa-wst-items{transition:none}.fa-wst-menu,.fa-wst-dlg{animation:none}.fa-wst-spin{animation-duration:3s}}',
  ].join('\n');
  var ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 1h7a.8.8 0 0 1 .8.8v9.2L6 8 1.7 11V1.8A.8.8 0 0 1 2.5 1z" fill="currentColor"/></svg>';
  var WAIT_MS = 120000, SHOW_OK_MS = 2500, SHOW_BAD_MS = 8000, NARROW = 640;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function stamp(t) { var d = new Date(t); return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()); }
  function when(t) { var d = new Date(t); return isNaN(d) ? '時間不明' : d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
  function size(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB'; }
  function secs(ms) { return (Math.max(0, ms) / 1000).toFixed(1) + ' 秒'; }
  // 頁面先標示不能讀的原因；真正的把關仍在執行器
  function whyNot(it, c) {
    if (it.broken) return it.broken;
    if (!c) return '';
    if (c.exe !== undefined && it.exe !== c.exe) return '遊戲程式已經不是存檔時的版本，不能讀';
    if ((c.format !== undefined && it.format !== c.format) || (c.pack !== undefined && it.pack !== c.pack)) return '這是用別的版本的執行環境存的，不能讀';
    return '';
  }

  function createStore(o) {
    var okName = function (s) { return typeof s === 'string' && /^[\w.\-]+$/.test(s) && s.charAt(0) !== '.'; };
    var dirOf = function (ready) { if (!okName(ready && ready.dir)) throw new Error('執行器沒有給這個程式的存檔資料夾'); return '/' + ready.dir; };
    var stat = function (fs, p) { try { return fs.statSync(p); } catch (e) { return null; } };
    var read = function (fs, p) { var n = fs.statSync(p).size, b = new Uint8Array(n); if (n) fs.readSync(p, b, 0, n); return b; };
    var flush = function (fs) { var r = fs.flush({ force: true }); if (r && r.errors && r.errors.length) throw new Error(r.errors[0]); };
    return {
      list: function (ready) {
        return o.open(function (fs) {
          var dir = dirOf(ready), out = []; if (!stat(fs, dir)) return out;
          fs.readdirSync(dir).forEach(function (n) {
            var m = /^(.+)\.json$/.exec(n); if (!m || !okName(m[1])) return;
            var base = dir + '/' + m[1], data = stat(fs, base + '.wsave'), it = { name: m[1], bytes: data ? data.size : 0 }, j;
            try { j = JSON.parse(new TextDecoder().decode(read(fs, dir + '/' + n))) || {}; } catch (e) { j = {}; it.broken = '存檔說明讀不出來，不能讀'; }
            it.time = Number(j.time) || Date.parse(j.time) || 0; it.program = j.program || ''; it.format = j.format; it.pack = j.pack; it.exe = j.exe;
            if (!data) it.broken = '存檔內容不見了，不能讀'; else if (Number(j.bytes) > 0 && Number(j.bytes) !== data.size) it.broken = '存檔沒有寫完整，不能讀';
            try { var t = stat(fs, base + '.jpg'); if (t && t.size && t.size < 1048576) it.thumb = read(fs, base + '.jpg'); } catch (e) { /* 沒有縮圖就用文字 */ }
            out.push(it);
          });
          return out.sort(function (a, b) { return b.time - a.time || (a.name < b.name ? 1 : -1); });
        });
      },
      thumb: function (ready, name, bytes) {
        return o.open(function (fs) {
          var p = dirOf(ready) + '/' + name; if (!okName(name) || !stat(fs, p + '.json')) return false;   // 存檔已不在就不要留下孤兒縮圖
          if (stat(fs, p + '.jpg')) fs.unlinkSync(p + '.jpg'); fs.createFileSync(p + '.jpg'); fs.writeSync(p + '.jpg', bytes, 0); flush(fs); return true;
        });
      },
      remove: function (ready, names) {
        return o.open(function (fs) {
          var dir = dirOf(ready); names.forEach(function (n) { if (!okName(n)) return; ['.json', '.wsave', '.jpg'].forEach(function (x) { if (stat(fs, dir + '/' + n + x)) fs.unlinkSync(dir + '/' + n + x); }); });   // 先刪說明檔：中途失敗也不會列出殘缺的存檔
          flush(fs); return true;
        });
      },
    };
  }

  function create(o) {
    var doc = o.doc, win = doc.defaultView, ready = null, view = null, ui = null, mode = '', job = null, result = null, seq = 0, pop = null, dlg = null, tip = null, tick = null, resTimer = null, ro = null, dead = false;
    var el = function (tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    var btn = function (text, fn, cls) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', function (e) { e.stopPropagation(); fn(e); }); return b; };
    // 按下時不搶走焦點：遊戲畫布才會繼續收到鍵盤；也不觸發標題列的拖動與雙擊最大化
    var shield = function (e) { ['mousedown', 'dblclick', 'touchstart', 'wheel'].forEach(function (t) { e.addEventListener(t, function (ev) { ev.stopPropagation(); if (t === 'mousedown') ev.preventDefault(); }, { passive: t !== 'mousedown' }); }); return e; };
    function css() {
      if (doc.getElementById('fa-wst-css')) return; var s = el('style'); s.id = 'fa-wst-css';
      var p = el('i', 'fa-pill'); p.style.cssText = 'position:absolute;visibility:hidden'; (doc.body || doc.documentElement).appendChild(p); var has = win.getComputedStyle(p).borderTopLeftRadius === '999px'; p.remove();
      s.textContent = (has ? '' : FALLBACK + '\n') + CSS; (doc.head || doc.documentElement).appendChild(s);
    }
    // 視窗的配色由程式視窗自己決定，所以看標題列實際的底色選深淺
    function tone() {
      for (var e = view && view.querySelector('.gui-titlebar'); e; e = e.parentElement) { var m = /rgba?\(([\d.]+), ?([\d.]+), ?([\d.]+)(?:, ?([\d.]+))?/.exec(win.getComputedStyle(e).backgroundColor); if (m && !(m[4] !== undefined && +m[4] < 0.5)) return 0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3] < 128 ? 'dark' : 'light'; }
      return 'light';
    }
    function layer(e) { e.setAttribute('data-tone', tone()); (doc.fullscreenElement || doc.body).appendChild(e); if (o.z) e.style.zIndex = String(o.z(e)); return shield(e); }
    function narrow() { return win.innerWidth <= NARROW; }

    function fits() { return !narrow() && ui.items.scrollWidth <= ui.gap.getBoundingClientRect().width + ui.items.getBoundingClientRect().width - 8; }
    function place(e, at) {   // 貼在按鈕下方，不超出頁面
      var r = at.getBoundingClientRect(), b = e.getBoundingClientRect();
      e.style.left = Math.max(8, Math.min(r.left, win.innerWidth - b.width - 8)) + 'px'; e.style.top = (r.bottom + 6 + b.height > win.innerHeight - 8 && r.top - 6 - b.height > 8 ? r.top - 6 - b.height : r.bottom + 6) + 'px';
    }
    function menuButtons() { return [['存檔', save], ['讀檔', function () { panel('load'); }], ['管理', function () { panel('manage'); }]].map(function (x) { return btn(x[0], function () { close(); x[1](); }); }); }
    function open() {
      hideTip(); if (mode) return;
      if (fits()) { mode = 'expand'; ui.items.style.width = ui.items.scrollWidth + 'px'; }
      else { mode = 'menu'; pop = el('div', 'fa-wst-menu'); pop.setAttribute('role', 'menu'); menuButtons().forEach(function (b) { b.setAttribute('role', 'menuitem'); pop.appendChild(b); }); layer(pop); place(pop, ui.box); }
      ui.main.setAttribute('aria-expanded', 'true'); ui.items.toggleAttribute('inert', mode !== 'expand');
    }
    function close() {
      if (!mode) return; mode = ''; if (pop) { pop.remove(); pop = null; }
      if (ui) { ui.items.style.width = '0'; ui.items.setAttribute('inert', ''); ui.main.setAttribute('aria-expanded', 'false'); }
    }
    function relayout() {   // 視窗縮放：先看標題放不放得下，再看展開還是下拉
      if (!ui || !ui.box.isConnected) return;
      ui.box.setAttribute('data-tone', tone()); ui.box.classList.remove('mini'); if (ui.title && ui.title.scrollWidth > ui.title.clientWidth + 1) ui.box.classList.add('mini');   // 標題被截短：按鈕只留圖示
      if (mode === 'expand' && !fits()) { close(); open(); } else if (mode === 'menu') { if (fits()) { close(); open(); } else place(pop, ui.box); }
      if (tip) place(tip, ui.box);
    }
    function outside(e) { if (e.target && e.target.closest && e.target.closest('.fa-wst,.fa-wst-menu,.fa-wst-dlg')) return; close(); hideTip(); }
    function key(e) {
      if (dlg && e.key !== 'Escape' && !dlg.box.contains(e.target)) { e.stopPropagation(); return; }   // 清單開著時，按鍵不要傳進遊戲
      if (e.key !== 'Escape' || !(mode || dlg || tip)) return; e.preventDefault(); e.stopPropagation(); if (dlg) dlg.shut(); else { close(); hideTip(); }   // 收合用的 Esc 不要傳給遊戲
    }

    function label() {
      if (!ui) return; var m = ui.main, busy = !!job, t = '狀態存檔';
      if (busy) t = (job.phase === 'wait' ? '等待可' + (job.op === 'save' ? '存檔' : '讀檔') + '的時機' : job.op === 'save' ? '存檔中' : '讀檔中') + ' ' + secs(Date.now() - job.at).replace(/\.\d/, '');
      else if (result) t = result.text;
      m.disabled = busy; m.innerHTML = busy ? '<i class="fa-wst-spin"></i>' : ICON; m.appendChild(el('span', 'fa-wst-label', t)); m.title = result && result.why ? result.why : busy ? t : '狀態存檔：把整個程式目前的狀態存起來，之後可以接著玩'; m.setAttribute('aria-label', t);
      if (result && !busy) ui.box.setAttribute('data-res', result.ok ? 'ok' : 'bad'); else ui.box.removeAttribute('data-res');
      ui.box.setAttribute('data-phase', busy ? job.phase : result ? (result.ok ? 'done' : 'error') : 'idle'); relayout();
    }
    function hideTip() { if (tip) { tip.remove(); tip = null; } }
    function finish(ok, text, why) {
      job = null; clearInterval(tick); tick = null; result = { ok: ok, text: text, why: why || '' }; label(); hideTip();
      if (!ok && why && ui) { tip = el('div', 'fa-wst-tip'); tip.setAttribute('role', 'alert'); tip.appendChild(el('b', null, text + '：')); tip.appendChild(doc.createTextNode(why)); layer(tip); place(tip, ui.box); }
      clearTimeout(resTimer); resTimer = setTimeout(function () { result = null; hideTip(); label(); }, ok ? SHOW_OK_MS : SHOW_BAD_MS);
    }
    function start(op, name) {
      if (job || !ready || dead) return false; clearTimeout(resTimer); result = null; hideTip(); close();
      job = { op: op, id: 's' + Date.now().toString(36) + (++seq), name: name, phase: 'busy', at: Date.now(), last: Date.now(), shot: null };
      if (op === 'save') job.shot = Promise.resolve().then(o.snapshot).catch(function () { return null; });
      tick = setInterval(function () { if (job && Date.now() - job.last > WAIT_MS) finish(false, op === 'save' ? '存檔失敗' : '讀檔失敗', '執行器超過兩分鐘沒有回應'); else label(); }, 500); label();
      try { o.send({ type: 'state', op: op, id: job.id, name: name }); } catch (e) { finish(false, op === 'save' ? '存檔失敗' : '讀檔失敗', String((e && e.message) || e)); }
      return true;
    }
    function save() { start('save', stamp(Date.now())); }
    function onMessage(m) {
      if (dead || !m || m.type !== 'state') return;
      if (m.op === 'ready') { ready = m.supported ? m : null; if (!ready) { close(); if (dlg) dlg.shut(); if (job) finish(false, '不能使用', m.reason || ''); drop(); } else if (view) build(); return; }
      if (!job || m.op !== job.op || m.id !== job.id) return;   // 逾時後才到的回覆不理會
      job.last = Date.now();
      if (m.phase === 'wait' || m.phase === 'busy') {
        if (job.op === 'save' && m.phase === 'busy' && job.phase === 'wait') job.shot = Promise.resolve().then(o.snapshot).catch(function () { return null; });   // 等到時機才真的存：縮圖換成那時的畫面
        job.phase = m.phase; label(); return;
      }
      if (m.phase === 'error') { finish(false, job.op === 'save' ? '存檔失敗' : '讀檔失敗', m.reason || '執行器沒有說明原因'); return; }
      if (m.phase === 'done') {
        var j = job, r = ready, took = secs(m.ms === undefined ? Date.now() - j.at : m.ms); finish(true, (j.op === 'save' ? '已存檔 ' : '已讀檔 ') + took);
        if (j.op === 'save') j.shot.then(function (b) { return b && b.length ? o.store.thumb(r, j.name, b) : null; }).catch(function () { /* 沒有縮圖不影響存檔 */ });
      }
    }

    function panel(kind) {
      if (dlg) dlg.shut(); var urls = [], items = null, ask = null, r = ready, gone = false;
      var back = el('div', 'fa-wst-back'), box = el('div', 'fa-wst-dlg'), head = el('div', 'fa-wst-head'), sum = el('span'), list = el('div', 'fa-wst-list'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', kind === 'load' ? '讀檔' : '管理存檔');
      var shut = function () { if (gone) return; gone = true; back.remove(); urls.forEach(function (u) { win.URL.revokeObjectURL(u); }); dlg = null; };
      var x = btn('×', shut, 'x'); x.title = '關閉'; x.setAttribute('aria-label', '關閉'); head.appendChild(el('b', null, kind === 'load' ? '讀檔' : '管理存檔')); head.appendChild(sum); head.appendChild(x);
      box.appendChild(head); box.appendChild(list); back.appendChild(box); layer(back); box.setAttribute('data-tone', back.getAttribute('data-tone')); back.addEventListener('click', function (e) { if (e.target === back) shut(); });
      var msg = function (t, bad) { list.textContent = ''; list.appendChild(el('div', 'fa-wst-msg' + (bad ? ' bad' : ''), t)); };
      var remove = function (names) { ask = null; msg('刪除中…'); o.store.remove(r, names).then(load, function (e) { if (!gone) msg('刪不掉：' + String((e && e.message) || e), true); }); };
      var askBox = function (text, yes, cls, fn) { var a = el('div', 'fa-wst-askbox'); a.appendChild(el('span', null, text)); a.appendChild(btn('取消', function () { ask = null; draw(); })); a.appendChild(btn(yes, fn, cls)); return a; };
      function draw() {
        list.textContent = ''; var total = items.reduce(function (a, it) { return a + it.bytes; }, 0); sum.textContent = items.length ? items.length + ' 個，共 ' + size(total) : '';
        if (!items.length) { msg(kind === 'load' ? '這個程式還沒有存檔。按「存檔」就會出現在這裡。' : '這個程式還沒有存檔。'); return; }
        items.forEach(function (it) {
          var why = whyNot(it, r.compat), row = el('div', 'fa-wst-row' + (why ? ' no' : '') + (ask === it.name ? ' ask' : '')), info = el('div', 'fa-wst-info');
          if (it.thumb) { if (!it.url) { it.url = win.URL.createObjectURL(new win.Blob([it.thumb], { type: 'image/jpeg' })); urls.push(it.url); } var im = el('img'); im.alt = '存檔時的畫面'; im.src = it.url; row.appendChild(im); } else row.appendChild(el('div', 'fa-wst-noimg', '沒有縮圖'));
          info.appendChild(el('div', 't', when(it.time))); info.appendChild(el('div', 'm', (it.program ? it.program + '・' : '') + size(it.bytes))); if (why) info.appendChild(el('div', 'w', why)); row.appendChild(info);
          if (kind === 'load') { var b = btn('讀取', function () { ask = it.name; draw(); }); b.disabled = !!why || !!job; row.appendChild(b); } else row.appendChild(btn('刪除', function () { ask = it.name; draw(); }));
          if (ask === it.name) row.appendChild(kind === 'load' ? askBox('讀取後，目前的進度會被蓋掉。要繼續嗎？', '讀取', 'go', function () { shut(); start('load', it.name); }) : askBox('刪除後救不回來。要刪除嗎？', '刪除', 'del', function () { remove([it.name]); }));
          list.appendChild(row); if (ask === it.name && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
        });
        if (kind === 'manage' && items.length > 1) { if (ask === '*') list.appendChild(askBox('全部 ' + items.length + ' 個都刪除，救不回來。要刪除嗎？', '全部刪除', 'del', function () { remove(items.map(function (it) { return it.name; })); })); else { var a = el('div', 'fa-wst-askbox'); a.appendChild(btn('全部刪除', function () { ask = '*'; draw(); })); list.appendChild(a); } }
      }
      function load() { if (gone) return; msg('讀取清單中…'); o.store.list(r).then(function (l) { if (gone) return; items = l; draw(); }, function (e) { if (!gone) msg('清單讀不出來：' + String((e && e.message) || e), true); }); }
      dlg = { shut: shut, box: box }; load();
    }

    function drop() { close(); if (ro) { ro.disconnect(); ro = null; } if (ui) { ui.box.remove(); ui.gap.remove(); if (ui.title) ui.title.style.cssText = ui.titleCss; ui = null; } }
    function build() {
      drop(); hideTip(); if (!ready || !view) return; var bar = view.querySelector('.gui-titlebar'); if (!bar) return; css();
      var title = bar.querySelector('span'), box = el('div', 'fa-pill fa-wst'), main = btn('', function () { if (mode) close(); else open(); }, 'fa-wst-main'), items = el('div', 'fa-wst-items'), gap = el('div', 'fa-wst-gap');
      box.setAttribute('role', 'group'); box.setAttribute('aria-label', '狀態存檔'); box.setAttribute('data-tone', tone()); main.setAttribute('aria-expanded', 'false'); main.setAttribute('aria-haspopup', 'menu'); items.setAttribute('inert', '');
      menuButtons().forEach(function (b) { items.appendChild(b); }); box.appendChild(main); box.appendChild(items); shield(box); items.addEventListener('transitionend', relayout);
      ui = { box: box, main: main, items: items, gap: gap, title: title, titleCss: title ? title.style.cssText : '' }; if (title) title.style.cssText += 'flex:0 1 auto;';
      bar.insertBefore(gap, title ? title.nextSibling : bar.firstChild); bar.insertBefore(box, gap); if (win.ResizeObserver) { ro = new win.ResizeObserver(function () { relayout(); }); ro.observe(bar); } label();
    }
    doc.addEventListener('pointerdown', outside, true); doc.addEventListener('keydown', key, true); win.addEventListener('resize', relayout);
    return {
      onMessage: onMessage,
      mount: function (v) { if (dead) return; view = v; if (ready && v) build(); else drop(); },   // 視窗重開（大小改變）後會是新的元素：再叫一次就接上，進行中的狀態不會斷
      unmount: function () { view = null; drop(); hideTip(); },
      dispose: function () { if (dead) return; dead = true; if (dlg) dlg.shut(); hideTip(); drop(); view = null; job = null; clearInterval(tick); clearTimeout(resTimer); doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', key, true); win.removeEventListener('resize', relayout); },
      state: function () { return { ready: !!ready, mode: mode, phase: ui ? ui.box.getAttribute('data-phase') : '', busy: !!job, panel: !!dlg }; },
    };
  }
  return { create: create, createStore: createStore, whyNot: whyNot, stamp: stamp, when: when, size: size, PILL: PILL, FALLBACK: FALLBACK };
});
