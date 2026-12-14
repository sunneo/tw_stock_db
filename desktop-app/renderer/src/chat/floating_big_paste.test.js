// node renderer/src/chat/floating_big_paste.test.js
// 步驟 2/4：貼上超長文字的入口（faBigPasteText）。直接從 renderer/src/floating-assistant.js 抽出真的程式碼來跑：
//   FA_BIG_STASH_SRC（暫存）、FA_BIG_INPUT_SRC（請求大小）、faBigPasteText／faBigPasteStash（貼上入口）。
// 不起瀏覽器：假的 ev／ta（與 DOM 的 setRangeText、dispatchEvent 同介面），假的宿主 FaLlm.host._bigStash。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC_FILE = path.join(__dirname, '..', 'floating-assistant.js');
const src = fs.readFileSync(SRC_FILE, 'utf8');

function constLine(name) {
  const line = src.split('\n').find((l) => l.startsWith('const ' + name + ' = '));
  assert.ok(line, 'missing ' + name);
  return eval(line.replace(/^const [A-Za-z_]+ = /, '').replace(/;\s*$/, ''));
}
function fnBlock(startMarker) {
  const i = src.indexOf(startMarker);
  assert.ok(i >= 0, 'missing ' + startMarker);
  const j = src.indexOf('\n}\n', i);
  assert.ok(j > i, 'no end for ' + startMarker);
  return src.slice(i, j + 3);
}

const STASH_SRC = constLine('FA_BIG_STASH_SRC');
const INPUT_SRC = constLine('FA_BIG_INPUT_SRC');
const PASTE_SRC = src.slice(src.indexOf('const FA_PASTE_BIG_CHARS'), src.indexOf('\n}\n', src.indexOf('function faBigPasteText')) + 3);

function umd(code) { const h = { exports: {} }; new Function('module', code)(h); return h.exports; }
const STASH = umd(STASH_SRC);
const BI = umd(INPUT_SRC);

// 假的宿主：_bigStash 與 chat 宿主同一個暫存介面（memory 版；磁碟層略）
function makeHost() {
  const store = STASH.createBigStash({ capBytes: 1e9, spillChars: 1e9, chunkChars: 1e9 });
  return { store, _bigStash: (t, l) => store.add(t, l) };
}
function loadPaste(host) {
  const ctx = { FaLlm: { host }, Event: class { constructor(t) { this.type = t; } }, console };
  vm.createContext(ctx);
  vm.runInContext(PASTE_SRC, ctx);
  return ctx.faBigPasteText;
}
function fakeEvent(text, files) {
  return {
    clipboardData: { files: files || [], getData: (t) => (t === 'text/plain' ? text : '') },
    prevented: false, preventDefault() { this.prevented = true; },
  };
}
function fakeTa(value) {
  const ta = {
    value, selectionStart: value.length, selectionEnd: value.length, events: [],
    setRangeText(rep, s, e) { this.value = this.value.slice(0, s) + rep + this.value.slice(e); this.selectionStart = this.selectionEnd = s + rep.length; },
    dispatchEvent(ev) { this.events.push(ev.type); return true; },
  };
  return ta;
}
// 一段含 needle 的文字：頭、中、尾各一個，長度 n
function needleText(n) {
  const marks = ['NEEDLE-HEAD', 'NEEDLE-MID', 'NEEDLE-TAIL'];
  const body = [];
  let len = 0; let i = 0;
  while (len < n) { const line = '第' + i + '行 ' + 'x'.repeat(60) + '\n'; body.push(line); len += line.length; i++; }
  const s = body.join('');
  const mid = Math.floor(s.length / 2);
  return marks[0] + '\n' + s.slice(0, mid) + '\n' + marks[1] + '\n' + s.slice(mid) + '\n' + marks[2];
}

let n = 0;
const itSync = (name, fn) => { fn(); n++; console.log('ok - ' + name); };

itSync('短貼上（30000 字以下）照常貼上：不攔、不暫存', () => {
  const host = makeHost(); const paste = loadPaste(host);
  const ev = fakeEvent('a'.repeat(30000)); const ta = fakeTa('');
  assert.strictEqual(paste(ev, ta, (t, l) => host._bigStash(t, l)), false);
  assert.strictEqual(ev.prevented, false); assert.strictEqual(Array.from(host.store.keys()).length, 0);
});

itSync('60k 字貼上：全文暫存、輸入框只剩指標與推回說明，且送出的請求在上限內', () => {
  const host = makeHost(); const paste = loadPaste(host);
  const text = needleText(60000); assert.ok(text.length >= 60000);
  const ev = fakeEvent(text); const ta = fakeTa('請分析：');
  assert.strictEqual(paste(ev, ta, (t, l) => host._bigStash(t, l)), true);
  assert.strictEqual(ev.prevented, true);
  assert.ok(ta.value.startsWith('請分析：'), 'user text kept');
  const m = /代號 (bc_\d+)/.exec(ta.value); assert.ok(m, 'pointer id in box');
  assert.ok(ta.value.includes('big_content'), 'tells how to read');
  assert.ok(ta.value.length < 1000, 'box holds a pointer, not the text: ' + ta.value.length);
  assert.deepStrictEqual(ta.events, ['input'], 'input event fired so the pane syncs');
  // 全文在暫存裡，三個 needle 都在、長度一致
  const rec = host.store.get(m[1]); assert.ok(rec, 'stashed');
  assert.strictEqual(rec.text, text, 'full text stored byte-for-byte');
  // 送出的請求：只含指標，遠小於上限
  const req = [{ role: 'user', content: ta.value }];
  assert.ok(BI.requestSize(req) <= BI.DEFAULTS.requestMaxChars, 'request within limit');
  n++;
});

itSync('5 MB 貼上：指標仍是小的，全文照樣完整暫存（needle 頭中尾都在）', async () => {
  const host = makeHost(); const paste = loadPaste(host);
  const text = needleText(5 * 1024 * 1024);
  const ev = fakeEvent(text); const ta = fakeTa('');
  assert.strictEqual(paste(ev, ta, (t, l) => host._bigStash(t, l)), true);
  const id = /代號 (bc_\d+)/.exec(ta.value)[1];
  assert.ok(ta.value.length < 1000);
  const back = await host.store.text(id);
  assert.strictEqual(back, text, '5 MB full text readable from store');
  for (const mk of ['NEEDLE-HEAD', 'NEEDLE-MID', 'NEEDLE-TAIL']) assert.ok(back.includes(mk), 'needle ' + mk);
  n++;
});

itSync('暫存不可用（stash 回傳 null／丟錯）：不接手，照常貼上，不默默丟字', () => {
  const host = makeHost(); const paste = loadPaste(host);
  const ev = fakeEvent('b'.repeat(40000)); const ta = fakeTa('');
  assert.strictEqual(paste(ev, ta, () => null), false);
  assert.strictEqual(ev.prevented, false);
  const ev2 = fakeEvent('b'.repeat(40000));
  assert.strictEqual(paste(ev2, fakeTa(''), () => { throw new Error('disk'); }), false);
  assert.strictEqual(ev2.prevented, false);
});

itSync('有圖片檔的貼上不走文字守門（交給圖片附件路徑）', () => {
  const host = makeHost(); const paste = loadPaste(host);
  const ev = fakeEvent('c'.repeat(50000), [{ type: 'image/png' }]); const ta = fakeTa('');
  assert.strictEqual(paste(ev, ta, (t, l) => host._bigStash(t, l)), false);
  assert.strictEqual(Array.from(host.store.keys()).length, 0);
});

itSync('faBigPasteStash 讀宿主：沒有宿主時回 null', () => {
  const ctx = { FaLlm: { host: null }, console };
  vm.createContext(ctx);
  vm.runInContext(src.slice(src.indexOf('function faBigPasteStash'), src.indexOf('\n}\n', src.indexOf('function faBigPasteStash')) + 3), ctx);
  assert.strictEqual(ctx.faBigPasteStash('x', 'paste'), null);
});

// 步驟 4 的請求層保證：5 MB 內容與長達數十則的工具結果累積，每一次要送出的請求都在上限內，
// 而且被移出的完整內容都在暫存裡（之後用 big_content 分頁讀取）。
itSync('5 MB 內容（檔案讀取的結果）進請求：請求 ≤ 上限，完整文字在暫存、needle 頭中尾都在', async () => {
  const host = makeHost();
  const text = needleText(5 * 1024 * 1024);
  const msgs = [{ role: 'system', content: 'S' }, { role: 'user', content: '讀這份檔案' }, { role: 'tool', tool_call_id: 'f1', content: text }];
  const plan = BI.planShrink(msgs, { requestMaxChars: BI.DEFAULTS.requestMaxChars, stash: (t, l) => host._bigStash(t, l) });
  assert.strictEqual(plan.fits, true);
  assert.ok(BI.requestSize(plan.messages) <= BI.DEFAULTS.requestMaxChars, 'request within limit');
  const id = plan.shrunk[0].id;
  const back = await host.store.text(id);
  assert.strictEqual(back, text, '5 MB full text readable');
  for (const mk of ['NEEDLE-HEAD', 'NEEDLE-MID', 'NEEDLE-TAIL']) assert.ok(back.includes(mk), mk);
  n++;
});

itSync('60 則各 9 萬字的工具結果累積：每次送出都 ≤ 上限，舊的變指標、最近 4 則完整，全部可讀回', async () => {
  const host = makeHost();
  const hist = [{ role: 'system', content: 'S' }, { role: 'user', content: '問題' }];
  const originals = {};
  for (let i = 0; i < 60; i++) {
    hist.push({ role: 'tool', tool_call_id: 't' + i, content: ('R' + i + '|').padEnd(90000, 'y') });
    const plan = BI.planShrink(hist, { requestMaxChars: BI.DEFAULTS.requestMaxChars, stash: (t, l) => { const id = host._bigStash(t, l); originals[id] = t; return id; } });
    assert.strictEqual(plan.fits, true, 'round ' + i + ' fits');
    assert.ok(BI.requestSize(plan.messages) <= BI.DEFAULTS.requestMaxChars, 'round ' + i + ' within limit');
    // 被移出的每一則都能從暫存讀回原文
    for (const s of plan.shrunk) assert.strictEqual(await host.store.text(s.id), originals[s.id], 'stash ' + s.id + ' readable');
  }
  n++;
});

console.log('\n' + n + ' passed');
