// In-page replacements for window.alert / confirm / prompt. Browser dialogs block the page and cannot be driven by Playwright / Selenium; these are plain DOM
// (role="dialog", data-testid attributes) so a test can read and click them, and nothing blocks the page.
//   AiChatDialog.notify(message, {kind:'error'|'info'})        -> a notice (data-testid="ai-chat-notice") that fades after 10 s; the last text is also in window.__aiChatLastNotice
//   AiChatDialog.confirm(message, {ok, cancel})                 -> Promise<boolean>   (data-testid="ai-chat-dialog", "ai-chat-dialog-ok", "ai-chat-dialog-cancel")
//   AiChatDialog.choose(message, [{value,label}], defaultValue, {ok, cancel})  -> Promise<value|null>   (a drop-down)
//   AiChatDialog.prompt(message, defaultValue, {ok, cancel, extra:{label, value}})   (extra: a third button that resolves with its value)
//   AiChatDialog.prompt(message, defaultValue, {ok, cancel})    -> Promise<string|null> (input data-testid="ai-chat-dialog-input")
(function () {
  'use strict';
  var LANG = /^zh/i.test(document.documentElement.lang || navigator.language || '') ? 'zh' : 'en';
  var T = function (zh, en) { return LANG === 'zh' ? zh : en; };
  function ensureStyle() {
    if (document.getElementById('ai-chat-dialog-style')) { return; }
    var st = document.createElement('style'); st.id = 'ai-chat-dialog-style';
    st.textContent = '.ai-dlg-back{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:100000;display:flex;align-items:center;justify-content:center}.ai-dlg{background:#fff;color:#1f2328;border-radius:10px;padding:16px 18px;min-width:300px;max-width:min(560px,92vw);box-shadow:0 10px 40px rgba(0,0,0,.4);font:14px/1.5 sans-serif}' +
      '.ai-dlg .m{white-space:pre-wrap;margin-bottom:10px}.ai-dlg input{width:100%;box-sizing:border-box;padding:4px 6px;margin-bottom:10px}.ai-dlg .b{display:flex;gap:8px;justify-content:flex-end}.ai-dlg button{padding:3px 14px;border:1px solid #888;border-radius:6px;background:#fff;cursor:pointer}.ai-dlg button.p{background:#0969da;border-color:#0969da;color:#fff}' +
      '#ai-chat-notices{position:fixed;top:12px;right:12px;z-index:100001;display:flex;flex-direction:column;gap:6px;max-width:min(460px,90vw)}.ai-notice{background:#1f2328;color:#fff;border-radius:8px;padding:8px 12px;box-shadow:0 4px 16px rgba(0,0,0,.35);font:13px/1.45 sans-serif;white-space:pre-wrap;cursor:pointer}.ai-notice.error{background:#cf222e}';
    document.head.appendChild(st);
  }
  function notify(message, opts) {
    ensureStyle(); var text = String(message == null ? '' : message); window.__aiChatLastNotice = text;
    var box = document.getElementById('ai-chat-notices'); if (!box) { box = document.createElement('div'); box.id = 'ai-chat-notices'; box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    var n = document.createElement('div'); n.className = 'ai-notice' + ((opts && opts.kind) === 'info' ? '' : ' error'); n.setAttribute('data-testid', 'ai-chat-notice'); n.textContent = text; n.title = T('點一下關閉', 'Click to dismiss');
    var gone = function () { if (n.parentNode) { n.parentNode.removeChild(n); } }; n.addEventListener('click', gone); box.appendChild(n); setTimeout(gone, 10000);
  }
  function ask(message, withInput, def, opts) {
    ensureStyle(); opts = opts || {};
    return new Promise(function (resolve) {
      var back = document.createElement('div'); back.className = 'ai-dlg-back'; var d = document.createElement('div'); d.className = 'ai-dlg'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('data-testid', 'ai-chat-dialog');
      var m = document.createElement('div'); m.className = 'm'; m.textContent = String(message == null ? '' : message); d.appendChild(m);
      var inp = null;
      if (withInput && opts.choices) {     // a drop-down of {value, label, hint?}: the answer is the chosen value
        inp = document.createElement('select'); inp.setAttribute('data-testid', 'ai-chat-dialog-input'); inp.style.cssText = 'width:100%;padding:.35em;margin-top:.5em';
        opts.choices.forEach(function (c) { var o = document.createElement('option'); o.value = c.value; o.textContent = c.label; if (String(c.value) === String(def)) { o.selected = true; } inp.appendChild(o); });
        d.appendChild(inp);
      } else if (withInput) { inp = document.createElement('input'); inp.type = 'text'; inp.value = def == null ? '' : String(def); inp.setAttribute('data-testid', 'ai-chat-dialog-input'); d.appendChild(inp); }
      var bar = document.createElement('div'); bar.className = 'b'; var no = document.createElement('button'); no.type = 'button'; no.textContent = opts.cancel || T('取消', 'Cancel'); no.setAttribute('data-testid', 'ai-chat-dialog-cancel');
      var ok = document.createElement('button'); ok.type = 'button'; ok.className = 'p'; ok.textContent = opts.ok || T('確定', 'OK'); ok.setAttribute('data-testid', 'ai-chat-dialog-ok'); bar.appendChild(no); var extra = null; if (opts.extra) { extra = document.createElement('button'); extra.type = 'button'; extra.textContent = opts.extra.label; extra.setAttribute('data-testid', 'ai-chat-dialog-extra'); bar.appendChild(extra); } bar.appendChild(ok); d.appendChild(bar); back.appendChild(d); document.body.appendChild(back);
      var done = function (v) { document.removeEventListener('keydown', onKey, true); back.remove(); resolve(v); };
      var onKey = function (e) { if (e.key === 'Escape') { e.preventDefault(); done(withInput ? null : false); } else if (e.key === 'Enter' && !(e.target && e.target.tagName === 'BUTTON')) { e.preventDefault(); done(withInput ? inp.value : true); } };
      document.addEventListener('keydown', onKey, true); no.onclick = function () { done(withInput ? null : false); }; ok.onclick = function () { done(withInput ? inp.value : true); }; if (extra) { extra.onclick = function () { done(opts.extra.value); }; } (inp || ok).focus(); if (inp && inp.select) { inp.select(); }
    });
  }
  window.AiChatDialog = { notify: notify, confirm: function (m, o) { return ask(m, false, null, o); }, prompt: function (m, def, o) { return ask(m, true, def, o); },
    // choose(message, choices:[{value,label}], defaultValue, {ok, cancel}) -> Promise<value|null>
    choose: function (m, choices, def, o) { return ask(m, true, def, Object.assign({}, o, { choices: choices })); } };
})();
