'use strict';
const assert = require('assert'), { exeLocale, patchCodepages, patchBig5Space } = require('./exe_locale.js');
function pe(langs, type = 5) {   // 只有資源表的最小 PE
  const b = Buffer.alloc(0x400), o = 0x80 + 24; b.writeUInt32LE(0x80, 0x3c); b.writeUInt16LE(1, 0x86); b.writeUInt16LE(224, 0x94); b.writeUInt16LE(0x10b, o); b.writeUInt32LE(0x1000, o + 112);
  const s = o + 224; b.writeUInt32LE(0x200, s + 8); b.writeUInt32LE(0x1000, s + 12); b.writeUInt32LE(0x200, s + 16); b.writeUInt32LE(0x200, s + 20);
  const dir = (at, kids) => { b.writeUInt16LE(kids.length, 0x200 + at + 14); kids.forEach(([id, p], i) => { b.writeUInt32LE(id, 0x200 + at + 16 + i * 8); b.writeUInt32LE(p >>> 0, 0x200 + at + 20 + i * 8); }); };
  dir(0, [[type, 0x80000040]]); dir(0x40, [[1, 0x80000080]]); dir(0x80, langs.map((l) => [l, 0x100])); return new Uint8Array(b);
}
assert.strictEqual(exeLocale(pe([0x404])), 'zh_TW'); assert.strictEqual(exeLocale(pe([0x411])), 'ja_JP'); assert.strictEqual(exeLocale(pe([0x804])), 'zh_CN'); assert.strictEqual(exeLocale(pe([0x412])), 'ko_KR');
assert.strictEqual(exeLocale(pe([0x404, 0])), 'zh_TW'); assert.strictEqual(exeLocale(pe([0x409])), null); assert.strictEqual(exeLocale(pe([0x404, 0x409])), null, '多國語言程式不換'); assert.strictEqual(exeLocale(pe([0x404], 3)), null, '只有圖示不算'); assert.strictEqual(exeLocale(pe([0x404], 16)), 'zh_TW', '無 UI 資源時看版本資訊'); assert.strictEqual(exeLocale(pe([0x409], 16)), null); assert.strictEqual(exeLocale(pe([0x404, 0x409], 16)), null, '版本多語言不換');
assert.strictEqual(exeLocale(new Uint8Array(10)), null); assert.strictEqual(exeLocale(pe([0x409]), null, 'C:\\Program Files\\漢堂資訊\\天地劫'), 'zh_TW', '英文資源+中文路徑→Big5'); assert.strictEqual(exeLocale(pe([0x409]), 'en_US', '天地劫'), null, 'WINE_LANG 覆蓋'); assert.strictEqual(exeLocale(pe([0x409]), 'zh-TW'), 'zh_TW'); assert.strictEqual(exeLocale(pe([0x404]), 'en_US'), null);
{ const r = '[Software\\\\Wine\\\\Fonts] 1\n"Codepages"="1252,437"\n"LogPixels"=dword:60\n'; assert(patchCodepages(r, 'zh_TW').includes('"Codepages"="950,950"\n"LogPixels"')); assert.strictEqual(patchCodepages(r, null), r); }
{ // 最小的雙位元組字碼表：0x81 → 0x40＝U+EEB8、0x41＝U+EEB9
  const mk = (cp, v) => { const a = new Uint16Array(13 + 1 + 256 + 1 + 1 + 256 + 256); a[0] = 13; a[1] = cp; const o = 13 + 1 + 256 + 1 + 1; a[o - 1] = 1; a[o + 0x81] = 256; a[o + 256 + 0x40] = v; a[o + 256 + 0x41] = 0xeeb9; return new Uint8Array(a.buffer); };
  const a = mk(950, 0xeeb8), b = patchBig5Space(a), d = [...b].map((x, i) => (x !== a[i] ? i : -1)).filter((i) => i >= 0), W = new Uint16Array(b.buffer);
  assert(d.length === 2 && d[1] === d[0] + 1 && W[d[0] / 2] === 0x3000 && W[d[0] / 2 + 1] === 0xeeb9); const c = mk(936, 0xeeb8); assert.strictEqual(patchBig5Space(c), c); const e = mk(950, 0x1234); assert.strictEqual(patchBig5Space(e), e);
}
console.log('exe_locale OK');
