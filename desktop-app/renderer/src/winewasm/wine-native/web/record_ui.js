/* Wine 視窗標題列的「錄製」（UMD，頁面端）：左半按下開始／停止，右半的下拉選錄什麼（影片含聲音／執行紀錄）、存到哪裡。設計：desktop-app/docs/DESIGN.wine-record.md
 *   create({ doc, name, source, audio, dests, choice, deliver, z }) → { mount(view), unmount(), start() → Promise<是否開始>, stop() → Promise, dispose() → Promise, state() }
 *     source() → 目前主視窗的畫布（沒有就 null）；視窗重開、改變大小時每一格都重新問
 *     audio.open() → Promise<聲音的 MediaStreamTrack>（音訊開不起來就 null，只錄畫面）；audio.close()
 *     dests() → Promise<[{ id, label, note }]>；choice.get()／choice.set(id)：記住上次選的
 *     log（可省）：{ start() → Promise, stop() → Promise<Uint8Array> }：執行紀錄（wine-native/run_log.js）；choice.kind()／choice.setKind(k)，k＝'video'｜'log'
 *     deliver(blob, 檔名, id) → Promise<完成後給使用者看的一句話>；失敗時自動改成下載，不會丟掉錄好的東西
 *   fixDuration(Uint8Array) → Uint8Array：瀏覽器錄的 webm 沒寫長度，播放器拉不動時間軸；補上去
 * 沒有在錄的時候只有兩顆按鈕，不讀畫布、不碰聲音。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaWineRecord = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // 錄影分段全留記憶體：1 GiB 上限時連同存檔複製逼近 2 GB；512 MiB 約 13 分鐘（5.16 Mbps）
  var FPS = 30, MAX_BYTES = 512 * 1024 * 1024, VIDEO_BPS = 5000000, AUDIO_BPS = 160000, SHOW_MS = 6000;
  var TYPES = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
  var FONT = '-apple-system,"SF Pro Text","Segoe UI","Microsoft JhengHei",sans-serif';
  var CSS = [
    '.fa-wrec{display:inline-flex;flex:0 0 auto;height:28px;box-sizing:border-box;margin:-4px 8px -4px 10px;border-radius:999px;overflow:hidden;align-items:stretch;user-select:none;white-space:nowrap;font:500 12px/1 ' + FONT + ';font-variant-numeric:tabular-nums;border:1px solid rgba(0,0,0,.14);color:#1f2328;background:linear-gradient(180deg,#fff,#eef0f3)}',
    '.fa-wrec[data-tone=dark]{border-color:rgba(255,255,255,.12);color:#e6edf3;background:linear-gradient(180deg,rgba(255,255,255,.15),rgba(255,255,255,.06))}',
    '.fa-wrec button{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:100%;padding:0 10px 0 12px;cursor:pointer;font:inherit;color:inherit}.fa-wrec button+button{padding:0 9px 0 7px;border-left:1px solid rgba(127,127,127,.35)}',
    '.fa-wrec button:hover{background:rgba(127,127,127,.2)}.fa-wrec button:focus-visible{outline:2px solid #2f81f7;outline-offset:-2px;border-radius:999px}.fa-wrec button[disabled]{opacity:.45;cursor:default}',
    '.fa-wrec i{width:9px;height:9px;border-radius:50%;background:#e5484d;flex:0 0 auto}.fa-wrec.on i{border-radius:2px;animation:fa-wrec-b 1.2s ease-in-out infinite}@keyframes fa-wrec-b{50%{opacity:.35}}',
    '.fa-wrec-pop{position:fixed;box-sizing:border-box;min-width:230px;max-width:min(340px,calc(100vw - 16px));max-height:60vh;overflow:auto;padding:6px;border-radius:14px;border:1px solid rgba(0,0,0,.14);background:#fff;color:#1f2328;box-shadow:0 10px 34px rgba(0,0,0,.28);font:13px/1.45 ' + FONT + '}',
    '.fa-wrec-pop[data-tone=dark]{background:#22272e;color:#e6edf3;border-color:rgba(255,255,255,.16)}.fa-wrec-pop p{margin:4px 10px 6px;opacity:.7;font-size:12px}.fa-wrec-pop.tip{padding:9px 13px;overflow-wrap:anywhere}',
    '.fa-wrec-pop button{all:unset;box-sizing:border-box;display:block;width:100%;padding:8px 10px 8px 30px;border-radius:10px;cursor:pointer;position:relative}.fa-wrec-pop button:hover,.fa-wrec-pop button:focus-visible{background:rgba(127,127,127,.18)}',
    '.fa-wrec-pop button[aria-checked=true]::before{content:"✓";position:absolute;left:10px}.fa-wrec-pop small{display:block;opacity:.7;font-size:12px}',
    '@media (prefers-reduced-motion:reduce){.fa-wrec.on i{animation:none}}',
  ].join('\n');
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function clock(ms) { var s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + pad(s % 60); }
  function fileName(name, t, ext) { var d = new Date(t); return String(name || 'wine').replace(/\.[^.]*$/, '').replace(/[\\/:*?"<>|\s]+/g, '_') + '-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.' + ext; }
  // 固定大小的錄影畫面裡放進現在的畫布：等比縮放、置中（選單 800×600 進遊戲變 640×480 時不必中斷錄影）
  function fit(w, h, W, H) { var k = Math.min(W / w, H / h), a = Math.round(w * k), b = Math.round(h * k); return [Math.floor((W - a) / 2), Math.floor((H - b) / 2), a, b]; }

  function fixDuration(u8, ms) {
    var ID = [0x15, 0x49, 0xa9, 0x66], i = -1, k; for (k = 0; k < Math.min(u8.length - 12, 4096); k++) if (u8[k] === ID[0] && u8[k + 1] === ID[1] && u8[k + 2] === ID[2] && u8[k + 3] === ID[3]) { i = k; break; }
    if (i < 0) return u8; var p = i + 4, len = 1, first = u8[p]; while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++; if (len > 8) return u8;
    var size = first & (0x7f >> (len - 1)), full = size === (0x7f >> (len - 1)); for (k = 1; k < len; k++) { size = size * 256 + u8[p + k]; full = full && u8[p + k] === 255; } if (full || p + len + size > u8.length) return u8;
    var body = u8.subarray(p + len, p + len + size), q = 0, scale = 1000000;   // 逐項走，已經有長度就不動
    while (q < body.length) {
      var idl = 1; while (idl <= 4 && !(body[q] & (0x80 >> (idl - 1)))) idl++; if (idl > 4) return u8; var id = 0; for (k = 0; k < idl; k++) id = id * 256 + body[q + k]; q += idl;
      var sl = 1; while (sl <= 8 && !(body[q] & (0x80 >> (sl - 1)))) sl++; if (sl > 8) return u8; var n = body[q] & (0x7f >> (sl - 1)); for (k = 1; k < sl; k++) n = n * 256 + body[q + k]; q += sl;
      if (id === 0x4489) return u8; if (id === 0x2ad7b1) { scale = 0; for (k = 0; k < n; k++) scale = scale * 256 + body[q + k]; } q += n;
    }
    var add = new Uint8Array(11); add[0] = 0x44; add[1] = 0x89; add[2] = 0x88; new DataView(add.buffer).setFloat64(3, ms * 1e6 / (scale || 1000000));
    var ns = size + 11, head = new Uint8Array(8); head[0] = 1; for (k = 7; k > 0; k--) { head[k] = ns % 256; ns = Math.floor(ns / 256); }
    var out = new Uint8Array(u8.length + 11 + 8 - len), at = 0; [u8.subarray(0, p), head, body, add, u8.subarray(p + len + size)].forEach(function (x) { out.set(x, at); at += x.length; }); return out;
  }

  function create(o) {
    var doc = o.doc, win = doc.defaultView, view = null, ui = null, pop = null, tipTimer = null, rec = null, dead = false, saving = false, opening = false;
    var el = function (tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    // 按下時不搶走焦點，遊戲才會繼續收到鍵盤；也不觸發標題列的拖動與雙擊最大化
    var shield = function (e) { ['mousedown', 'dblclick', 'touchstart', 'wheel'].forEach(function (t) { e.addEventListener(t, function (ev) { ev.stopPropagation(); if (t === 'mousedown') ev.preventDefault(); }, { passive: t !== 'mousedown' }); }); return e; };
    var btn = function (fn) { var b = el('button'); b.type = 'button'; b.addEventListener('click', function (e) { e.stopPropagation(); fn(); }); return b; };
    function tone() {
      for (var e = view && view.querySelector('.gui-titlebar'); e; e = e.parentElement) { var m = /rgba?\(([\d.]+), ?([\d.]+), ?([\d.]+)(?:, ?([\d.]+))?/.exec(win.getComputedStyle(e).backgroundColor); if (m && !(m[4] !== undefined && +m[4] < 0.5)) return 0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3] < 128 ? 'dark' : 'light'; }
      return 'light';
    }
    function shut() { if (pop) { pop.remove(); pop = null; } clearTimeout(tipTimer); if (ui) ui.more.setAttribute('aria-expanded', 'false'); }
    function show(cls) {
      shut(); pop = shield(el('div', 'fa-wrec-pop' + (cls || ''))); pop.setAttribute('data-tone', tone()); (doc.fullscreenElement || doc.body).appendChild(pop); if (o.z) pop.style.zIndex = String(o.z(pop)); return pop;
    }
    function place() {
      if (!pop) return; var r = ui && ui.box.isConnected ? ui.box.getBoundingClientRect() : { left: 8, right: 8, bottom: 8, top: 0 }, b = pop.getBoundingClientRect();
      pop.style.left = Math.max(8, Math.min(r.right - b.width, win.innerWidth - b.width - 8)) + 'px'; pop.style.top = Math.max(8, r.bottom + 6 + b.height > win.innerHeight - 8 ? r.top - 6 - b.height : r.bottom + 6) + 'px';
    }
    function tip(text, bad) { var p = show(' tip'); p.setAttribute('role', bad ? 'alert' : 'status'); p.textContent = text; place(); tipTimer = setTimeout(shut, SHOW_MS); }
    function menu() {
      if (pop && ui.more.getAttribute('aria-expanded') === 'true') { shut(); return; }
      var p = show(''); p.setAttribute('role', 'menu'); 
      if (o.log) {
        p.appendChild(el('p', null, '錄什麼')); [['video', '影片（含聲音）', ''], ['log', '執行紀錄（文字檔）', '系統呼叫、執行中的程式碼、每秒統計，用來找慢的原因；錄的時候會慢一點']].forEach(function (k) {
          var b = btn(function () { o.choice.setKind(k[0]); shut(); label(); }); b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', String(k[0] === kind())); b.setAttribute('data-kind', k[0]); b.appendChild(doc.createTextNode(k[1])); if (k[2]) b.appendChild(el('small', null, k[2])); p.appendChild(b); });
      }
      if (o.log && kind() === 'log') {
        p.appendChild(el('p', null, '錄製等級'));
        [['light', '輕量', 'FPS／呼叫計數／各緒分帳，拖慢小（預設）'], ['pattern', 'Pattern', '熱迴圈形狀／家族命中近失／呼叫排行'], ['trace', '完整 trace', '逐次呼叫指令流，離線驗證用，拖慢較多']].forEach(function (k) {
          var b = btn(function () { if (o.choice.setLevel) o.choice.setLevel(k[0]); shut(); label(); }); b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', String(k[0] === level())); b.setAttribute('data-level', k[0]); b.appendChild(doc.createTextNode(k[1])); b.appendChild(el('small', null, k[2])); p.appendChild(b); });
      }
      p.appendChild(el('p', null, '存到')); place(); ui.more.setAttribute('aria-expanded', 'true');
      Promise.resolve(o.dests()).then(function (list) {
        if (pop !== p) return; var now = pick(list);
        list.forEach(function (d) { var b = btn(function () { o.choice.set(d.id); shut(); label(); }); b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', String(d.id === now.id)); b.appendChild(doc.createTextNode(d.label)); if (d.note) b.appendChild(el('small', null, d.note)); p.appendChild(b); });
        place();
      }, function (e) { if (pop === p) p.appendChild(el('p', null, '清單讀不出來：' + String((e && e.message) || e))); });
    }
    function kind() { return o.log && o.choice.kind() === 'log' ? 'log' : 'video'; }
    function level() { var v = o.choice.level && o.choice.level(); return ['light', 'pattern', 'trace'].indexOf(v) >= 0 ? v : 'light'; }
    function pick(list) { var id = o.choice.get(); return list.filter(function (d) { return d.id === id; })[0] || list[0]; }   // 選過的資料夾已經取消授權：回到第一個
    function label() {
      if (!ui) return; var on = !!rec, t = saving ? '儲存中…' : opening ? '準備中…' : on ? clock(Date.now() - rec.at) + ' 停止' : kind() === 'log' ? '錄製紀錄' : '錄製';
      ui.text.textContent = t; ui.box.classList.toggle('on', on); ui.main.disabled = saving || opening; ui.more.disabled = on || saving || opening; ui.main.title = on ? '停止並儲存' : kind() === 'log' ? '記錄系統呼叫與執行中的程式碼，用來找慢的原因' : '錄下這個視窗的畫面和聲音'; ui.main.setAttribute('aria-pressed', String(on));
    }
    function startLog() {
      if (rec || saving || opening || dead) return Promise.resolve(false); shut(); opening = true; label();
      return o.log.start(level()).then(function () { opening = false; rec = { at: Date.now(), log: true }; rec.tick = win.setInterval(label, 500); label(); return true; }, function (e) { opening = false; label(); tip('執行紀錄開不起來：' + String((e && e.message) || e), true); return false; });
    }
    function stopLog(j) {
      win.clearInterval(j.tick); rec = null; saving = true; label(); var ms = Date.now() - j.at;
      return o.log.stop().then(function (u8) { return hand(new win.Blob([u8], { type: 'text/plain' }), fileName(o.name, j.at, 'log.txt'), '', ms); }).catch(function (e) { return { ok: false, text: '執行紀錄沒有存成：' + String((e && e.message) || e) }; }).then(finish);
    }
    // 交給選的位置；存不進去就改成下載
    function hand(blob, name, note, ms) {
      return Promise.resolve(o.dests()).then(function (l) { return pick(l).id; }, function () { return 'file'; }).then(function (id) {
        return Promise.resolve().then(function () { return o.deliver(blob, name, id); }).catch(function (e) {
          if (id === 'file') throw e; return Promise.resolve(o.deliver(blob, name, 'file')).then(function (t) { return '存不進選的位置（' + String((e && e.message) || e) + '），改用下載。' + (t || ''); });
        }).then(function (t) { return { ok: true, name: name, bytes: blob.size, ms: ms, text: (t || '已儲存 ' + name) + note }; });
      });
    }
    function finish(res) { saving = false; label(); tip(res.text, !res.ok); return res; }
    function start() {
      if (kind() === 'log') return startLog();
      if (rec || saving || opening || dead) return Promise.resolve(false); var src = o.source(), Mr = win.MediaRecorder; if (!src) { tip('程式還沒有畫面，不能錄影', true); return Promise.resolve(false); }
      var type = Mr && TYPES.filter(function (t) { return Mr.isTypeSupported(t); })[0]; if (!type) { tip('這個瀏覽器不能錄影', true); return Promise.resolve(false); }
      shut(); opening = true; label();
      return Promise.resolve().then(function () { return o.audio.open(); }).catch(function () { return null; }).then(function (track) { opening = false; if (dead || !o.source()) { o.audio.close(); label(); return false; } return begin(type, track); });
    }
    function begin(type, track) {
      var src = o.source(), Mr = win.MediaRecorder; var c = el('canvas'); c.width = Math.max(2, src.width & ~1); c.height = Math.max(2, src.height & ~1); var x = c.getContext('2d', { alpha: false }), r;
      var draw = function () { var s = o.source(); if (!s || !s.width || !s.height) return; var f = fit(s.width, s.height, c.width, c.height); if (f[2] !== c.width || f[3] !== c.height) { x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height); } x.drawImage(s, f[0], f[1], f[2], f[3]); };
      try {
        draw(); var ms = c.captureStream(FPS); if (track) ms.addTrack(track); r = new Mr(ms, { mimeType: type, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS });
        rec = { at: Date.now(), r: r, type: type, parts: [], bytes: 0, silent: !track, why: '' };
        r.ondataavailable = function (e) { if (!rec || !e.data.size) return; rec.parts.push(e.data); rec.bytes += e.data.size; if (rec.bytes > MAX_BYTES) { rec.why = '已錄滿 512 MB，自動停止。'; stop(); } };
        r.onerror = function (e) { if (rec) { rec.why = '錄影中斷：' + String((e.error && e.error.message) || e.error || '不明原因') + '。'; stop(); } };
        r.start(1000);
      } catch (e) { rec = null; o.audio.close(); label(); tip('錄影開不起來：' + String((e && e.message) || e), true); return false; }
      rec.timer = win.setInterval(draw, 1000 / FPS); rec.tick = win.setInterval(label, 500); rec.stream = r.stream; label(); return true;
    }
    function stop() {
      var j = rec; if (!j) return Promise.resolve(null); if (j.done) return j.done; if (j.log) return stopLog(j);
      win.clearInterval(j.timer); win.clearInterval(j.tick); var ms = Date.now() - j.at;
      return j.done = new Promise(function (ok) { if (j.r.state === 'inactive') { setTimeout(ok, 50); return; } j.r.onstop = ok; j.r.stop(); }).then(function () {
        rec = null; saving = true; label(); try { j.stream.getVideoTracks().forEach(function (t) { t.stop(); }); } catch (_) { /* 已經停了 */ } o.audio.close();
        var webm = /webm/.test(j.type), name = fileName(o.name, j.at, webm ? 'webm' : 'mp4'), type = webm ? 'video/webm' : 'video/mp4';
        if (!j.parts.length) throw new Error('沒有錄到任何畫面');
        // 只改開頭（檔頭），其餘不讀進記憶體。第一段可能只有幾十個位元組、檔頭不完整：從合起來的檔案切
        var whole = new win.Blob(j.parts), cut = Math.min(4096, whole.size), kept = j.parts;
        j.parts = [];   // Blob 已持有分段，放掉陣列參照，存檔期間不留第二份
        return (webm ? whole.slice(0, cut).arrayBuffer().then(function (b) { return [fixDuration(new Uint8Array(b), ms), whole.slice(cut)]; }) : Promise.resolve(kept)).then(function (parts) {
          return hand(new win.Blob(parts, { type: type }), name, j.silent ? '（沒有聲音）' : '', ms).then(function (r) { r.text = j.why + r.text; return r; });
        });
      }).catch(function (e) { rec = null; return { ok: false, text: '錄影沒有存成：' + String((e && e.message) || e) }; }).then(finish);
    }
    function drop() { if (ui) { ui.box.remove(); ui = null; } }
    function build() {
      drop(); var bar = view && view.querySelector('.gui-titlebar'); if (!bar) return;
      if (!doc.getElementById('fa-wrec-css')) { var s = el('style'); s.id = 'fa-wrec-css'; s.textContent = CSS; (doc.head || doc.documentElement).appendChild(s); }
      var title = bar.querySelector('span:not(.fa-wine-fps)'), gap = bar.querySelector('.fa-wst-gap'), box = shield(el('div', 'fa-wrec')), main = btn(function () { if (rec) stop(); else start(); }), more = btn(menu), text = el('span');
      box.setAttribute('role', 'group'); box.setAttribute('aria-label', '錄製'); box.setAttribute('data-tone', tone()); main.appendChild(el('i')); main.appendChild(text); more.textContent = '▾'; more.title = '選擇錄影存到哪裡'; more.setAttribute('aria-label', '選擇錄影存到哪裡'); more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false');
      box.appendChild(main); box.appendChild(more); ui = { box: box, main: main, more: more, text: text }; var after = gap || title; bar.insertBefore(box, after ? after.nextSibling : bar.firstChild); label();
    }
    function outside(e) { if (pop && !(e.target && e.target.closest && e.target.closest('.fa-wrec,.fa-wrec-pop'))) shut(); }
    function key(e) { if (e.key === 'Escape' && pop && !pop.classList.contains('tip')) { e.preventDefault(); e.stopPropagation(); shut(); } }
    doc.addEventListener('pointerdown', outside, true); doc.addEventListener('keydown', key, true); win.addEventListener('resize', place);
    return {
      mount: function (v) { if (dead) return; view = v; if (v) build(); else drop(); },   // 視窗重開後是新的元素：再叫一次就接上，錄影不中斷
      unmount: function () { view = null; drop(); }, start: start, stop: stop,
      dispose: function () {   // 程式結束：正在錄的先存好
        if (dead) return Promise.resolve(null); dead = true; var p = rec ? stop() : Promise.resolve(null); view = null; drop(); if (pop && !pop.classList.contains('tip')) shut();
        doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', key, true); win.removeEventListener('resize', place); return p;
      },
      state: function () { return { recording: !!rec, saving: saving, menu: !!pop, bytes: rec ? rec.bytes : 0 }; },
    };
  }
  return { create: create, fixDuration: fixDuration, fit: fit, fileName: fileName, MAX_BYTES: MAX_BYTES };
});
