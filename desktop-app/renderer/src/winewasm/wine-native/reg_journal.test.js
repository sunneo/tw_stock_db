'use strict';
const assert = require('assert'), { RegJournal } = require('./reg_journal.js'); const C = require('./request_codes.json');
const w = (s) => new Uint8Array(Buffer.from(s, 'utf16le')), hdr = (...a) => { const b = Buffer.alloc(64); a.forEach((x, i) => b.writeUInt32LE(x >>> 0, 12 + i * 4)); return new Uint8Array(b); }, ok = (h) => { const b = Buffer.alloc(64); b.writeUInt32LE(h || 0, 8); return { status: 0, reply: new Uint8Array(b) }; };
const attr = (root, name) => { const n = w(name), b = Buffer.alloc(16 + n.length); b.writeUInt32LE(root, 0); b.writeUInt32LE(n.length, 12); b.set(n, 16); return new Uint8Array(b); }, cat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
const U = '\\Registry\\User\\S-1-5-21-0-0-0-1000', base = 'WINE REGISTRY Version 2\n;; x\n\n[Software\\\\Old] 1\n#time=1\n"A"="1"\n"B"=hex:01,\\\n  02,03\n"C"="c"\n\n[Software\\\\Old\\\\Sub] 1\n"Z"="1"\n\n[Software\\\\Keep] 1\n"K"="k"\n';
const j = new RegJournal(C); const set = (h, n, t, d) => j.onRequest(C.set_key_value, hdr(h, t, w(n).length), cat(w(n), d), ok());
j.onRequest(C.open_key, hdr(0, 0, 0), w(U), ok(4)); j.onRequest(C.create_key, hdr(0, 0), attr(4, 'Software\\遊戲 [x]'), ok(8)); j.onRequest(C.open_key, hdr(4), w('Software\\Old'), ok(12));
set(8, 'Name', 1, w('中文\0')); set(8, '', 4, new Uint8Array([5, 0, 0, 0])); set(12, 'b', 3, new Uint8Array([9]));
j.onRequest(C.delete_key_value, hdr(12), w('A'), ok());
j.onRequest(C.create_key, hdr(0, 1), attr(4, 'Volatile X'), ok(16)); set(16, 'v', 1, w('x')); assert.strictEqual(j.keys.size, 2, '揮發性的不記');
j.onRequest(C.set_key_value, hdr(12, 1, 2), cat(w('q'), w('x')), { status: 0xC0000022, reply: new Uint8Array(64) });
{ // 建立已存在的機碼：狀態碼 0x40000000 也算成功，代號要跟著換（曾經當成失敗，之後的路徑全錯）
  const m = new RegJournal(C); m.onRequest(C.open_key, hdr(0, 0, 0), w('\\Registry\\Machine\\Software\\X'), ok(8)); m.onRequest(C.create_key, hdr(0, 0), attr(0, '\\Registry\\Machine'), Object.assign(ok(8), { status: 0x40000000 })); m.onRequest(C.create_key, hdr(0, 0), attr(8, 'Software\\Y'), ok(20)); m.onRequest(C.set_key_value, hdr(20, 1, 2), cat(w('q'), w('x')), ok()); assert.deepStrictEqual([...m.keys.keys()], ['\\registry\\machine\\software\\y']);
}
const t = j.apply('user.reg', base); assert(!/"A"=/.test(t) && !/02,03/.test(t) && /"b"=hex\(3\):09/.test(t) && /"C"="c"/.test(t) && /"K"="k"/.test(t) && /@=dword:00000005/.test(t), t); assert(t.includes('[Software\\\\\\x904a\\x6232 \\[x\\]]'), t);
assert.strictEqual(j.apply('system.reg', base), base, '別的登錄檔不動');
const k = new RegJournal(C, JSON.parse(JSON.stringify(j))); assert.strictEqual(k.apply('user.reg', base), t, '存了再讀結果相同'); assert.strictEqual(k.dirty, false);
assert.strictEqual(k.apply('user.reg', k.apply('user.reg', base)).split('"Name"=').length, 2, '重複套用時同一個值只有一份');
j.onRequest(C.delete_key, hdr(12), new Uint8Array(0), ok()); const g = j.apply('user.reg', base); assert(!/Old/.test(g) && /Keep/.test(g));
set(12, 'N', 1, w('n')); assert(/\[Software\\\\Old\] /.test(j.apply('user.reg', base)) && !/"C"=/.test(j.apply('user.reg', base)), '刪了再建只剩新值');
j.dirty = false; set(12, 'N', 1, w('n')); assert.strictEqual(j.dirty, false, '寫一樣的值不算變更');
console.log('reg_journal：全部通過');
