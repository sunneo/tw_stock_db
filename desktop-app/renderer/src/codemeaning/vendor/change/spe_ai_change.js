// A change the assistant proposes for a project, as a merge request. Nothing is written to the project until the person accepts it. The order of work is held by the
// program, not left to the model: (1) the cause is reported before anything can be changed, (2) the texts as they were are kept, (3) changes go into a stage,
// (4) the stage is checked and built, (5) the errors before and after are compared (and the command that shows the problem is run again), (6) what stands then is
// offered as patches, each to accept or to reject. A patch that no longer fits is merged three ways (spe_code_patch.js) or refused with the reason.
//   SpeAiChange({ read(path), write(path, text), files(), check(path, text) -> [text], build(stage: Map, command) -> { built, code, errors: [{ path, line, text }], output } | null, merge(base, ours, theirs) })
(function (root, factory) { var f = factory(root); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeAiChange = f; } })(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  var TRIES = 3;
  return function (io) {
    var P = root.SpeCodePatch || root.FaCodePatch || (typeof require === 'function' ? require('./spe_code_patch.js') : null);
    var merge = io.merge || function (base, ours, theirs) { var eol = /\r\n/.test(ours) ? '\r\n' : '\n', cut = function (t) { return t.split(/\r?\n/); }, r = P.merge3(cut(base), cut(ours), cut(theirs)); return r.clean ? r.lines.join(eol) : null; };
    var patches = [], stage = new Map(), seq = 0, now = null, base = null, tries = 0, last = null;
    // what still waits is kept outside the page (io.save), so that a reload does not lose it
    function save() { if (!io.save) { return; } var l = live(); io.save(l.length ? { v: 1, seq: seq, patches: l.map(function (p) { return Object.assign({}, p, { files: Array.from(p.files.values()) }); }) } : null); }
    async function restore(data) {
      if (!data || data.v !== 1 || patches.length) { return 0; }
      patches = data.patches.filter(function (p) { return p && p.state === 'pending' && Array.isArray(p.files); }).map(function (p) { return Object.assign({}, p, { files: new Map(p.files.map(function (f) { return [f.path, f]; })), note: '' }); });
      seq = Math.max(data.seq || 0, patches.reduce(function (n, p) { return Math.max(n, p.id); }, 0)); await rebuild(); return patches.length;
    }
    function pending() { return patches.filter(function (p) { return p.state === 'pending'; }); }
    function live() { return pending().filter(function (p) { return p.files.size; }); }
    async function read(path) { return stage.has(path) ? stage.get(path) : io.read(path); }
    // the command that shows the problem, as it behaves without any change; kept for the comparison afterwards
    async function before(command) { var r = await io.build(new Map(), command || ''); return r || null; }
    function report(a) {
      var title = String(a.title || '').trim(), cause = String(a.cause || '').trim(); if (!title || !cause) { throw new Error('Give a title and the cause you found.'); }
      if (now && !now.files.size) { patches.splice(patches.indexOf(now), 1); }
      now = { id: ++seq, title: title.slice(0, 120), cause: cause.slice(0, 2000), command: String(a.check_command || '').trim().slice(0, 300), files: new Map(), state: 'pending', note: '' }; patches.push(now); tries = 0; save(); return now;
    }
    async function write(path, text) {
      if (!now || now.state !== 'pending') { throw new Error('Nothing was changed. First find the cause, then call report_cause, then change the files.'); }
      if (base === null) { base = { r: await before(now.command), command: now.command }; }
      else if (now.command && now.command !== base.command) { base = { r: await before(now.command), command: now.command }; }
      var f = now.files.get(path); if (!f) { f = { path: path, before: stage.has(path) ? stage.get(path) : await io.read(path) }; now.files.set(path, f); } // the backup
      f.after = text; stage.set(path, text); last = null; if (text === f.before) { now.files.delete(path); } save();
    }
    function key(e) { return (e.path || '') + '\u0001' + String(e.text || '').replace(/\d+/g, '#'); }
    function minus(a, b) { var left = new Map(); b.forEach(function (e) { left.set(key(e), (left.get(key(e)) || 0) + 1); }); return a.filter(function (e) { var k = key(e), n = left.get(k) || 0; if (n) { left.set(k, n - 1); return false; } return true; }); }
    function say(l) { return l.slice(0, 12).map(function (e) { return (e.path ? e.path + (e.line ? ':' + e.line : '') + ' ' : '') + e.text; }).join('\n'); }
    // -> { ok, feedback, lines: [what was checked and what came out] }
    async function check() {
      if (!live().length) { return null; }
      var wrong = [], lines = [];
      live().forEach(function (p) { p.files.forEach(function (f) { var was = f.before === null ? [] : io.check(f.path, f.before), is = io.check(f.path, stage.get(f.path)); if (is.length > was.length) { wrong.push(f.path + ': ' + is.slice(0, 3).join('; ')); } }); });
      lines.push({ ok: !wrong.length, en: wrong.length ? 'Syntax: ' + wrong.join(' | ') : 'Syntax check passed', zh: wrong.length ? '語法：' + wrong.join('｜') : '語法檢查通過' });
      var was = base && base.r, is = await io.build(stage, base ? base.command : '');
      if (!is || !is.built && !(base && base.command)) { lines.push({ ok: null, en: 'There is nothing to build or run here: the change was not run', zh: '這裡沒有可建置或執行的項目：這次的修改沒有實際跑過' }); }
      else {
        var b = was ? was.errors : [], fresh = minus(is.errors, b), fixed = minus(b, is.errors), failed = is.code !== 0;
        if (fresh.length) { wrong.push('New errors:\n' + say(fresh)); lines.push({ ok: false, en: fresh.length + ' new error(s):\n' + say(fresh), zh: '新出現 ' + fresh.length + ' 個錯誤：\n' + say(fresh) }); }
        if (b.length) { var none = !fixed.length; if (none) { wrong.push('None of the errors from before is gone:\n' + say(b)); } lines.push({ ok: !none, en: 'Errors: ' + b.length + ' before, ' + is.errors.length + ' after', zh: '錯誤：修改前 ' + b.length + ' 個，修改後 ' + is.errors.length + ' 個' }); }
        if (failed && !fresh.length) { var ran = was && was.code !== 0; wrong.push((ran ? 'It still fails' : 'It fails now') + ' with code ' + is.code + ':\n' + String(is.output || '').slice(-2000)); lines.push({ ok: false, en: (ran ? 'Still fails' : 'Fails now') + ', exit code ' + is.code, zh: (ran ? '仍然失敗' : '改完反而失敗') + '，結束代碼 ' + is.code }); }
        else if (!failed) { var proven = was && was.code !== 0; lines.push({ ok: true, en: proven ? 'It failed before and succeeds now' : (base && base.command ? 'Build and check command succeed (they did not fail before, so this does not prove the problem is gone)' : 'The build succeeds'), zh: proven ? '修改前失敗、修改後成功' : (base && base.command ? '建置與驗證指令成功（修改前並沒有失敗，所以不能證明問題已解決）' : '建置成功') }); }
      }
      var ok = !wrong.length; live().forEach(function (p) { p.checks = lines; p.verified = ok; });
      last = { ok: ok, lines: lines }; save();
      if (ok) { return last; }
      if (++tries >= TRIES) { lines.push({ ok: false, en: 'Gave up after ' + TRIES + ' tries: read the change with care', zh: '試了 ' + TRIES + ' 次仍未通過：請仔細檢查這份修改' }); return last; }
      last.feedback = 'The program checked your change and it does not pass. Find out why and put it right (report_cause again only for a different problem):\n' + wrong.join('\n'); return last;
    }
    // the stage anew from the project as it is now and the patches still waiting, in their order
    async function rebuild() {
      stage = new Map(); var l = live();
      for (var i = 0; i < l.length; i++) {
        var files = Array.from(l[i].files.values());
        for (var j = 0; j < files.length; j++) {
          var f = files[j], cur = await read(f.path), t = cur === f.before ? f.after : cur === null || f.before === null ? null : merge(f.before, cur, f.after);
          if (t === null) { l[i].note = f.path; continue; } stage.set(f.path, t);
        }
      }
    }
    async function accept(ids) {
      var out = [];
      for (var i = 0; i < patches.length; i++) {
        var p = patches[i]; if (p.state !== 'pending' || ids.indexOf(p.id) < 0 || !p.files.size) { continue; }
        var files = Array.from(p.files.values()), todo = [], bad = '';
        for (var j = 0; j < files.length; j++) {
          var f = files[j], cur = await io.read(f.path), t = cur === f.before ? f.after : cur === f.after ? null : cur === null || f.before === null ? undefined : merge(f.before, cur, f.after);
          if (t === undefined || t === null && cur !== f.after) { bad = f.path; break; } if (t !== null) { todo.push([f.path, t, cur !== f.before]); }
        }
        if (bad) { p.note = bad; out.push({ id: p.id, ok: false, path: bad }); continue; } // all of a patch or none of it
        for (var k = 0; k < todo.length; k++) { await io.write(todo[k][0], todo[k][1]); }
        p.state = 'accepted'; p.note = '';
        if (io.learn && p.verified) { for (var n = 0; n < files.length; n++) { io.learn(files[n].path, files[n].before, files[n].after); } } // only what passed the checks
        out.push({ id: p.id, ok: true, merged: todo.some(function (x) { return x[2]; }) });
      }
      await rebuild(); settle(); save(); return out;
    }
    async function reject(ids) { patches.forEach(function (p) { if (p.state === 'pending' && ids.indexOf(p.id) >= 0) { p.state = 'rejected'; p.note = ''; } }); await rebuild(); settle(); save(); }
    function settle() { if (!live().length) { base = null; now = null; last = null; } else if (now && now.state !== 'pending') { now = null; } }
    return {
      report: report, restore: restore, write: write, read: read, check: check, accept: accept, reject: reject,
      files: function () { var l = io.files().slice(); stage.forEach(function (t, p) { if (l.indexOf(p) < 0) { l.push(p); } }); return l; },
      stage: function () { return stage; }, patches: live, all: function () { return patches; }, open: function () { return now && now.state === 'pending' ? now : null; }, last: function () { return last; }
    };
  };
});
