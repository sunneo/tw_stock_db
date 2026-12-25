'use strict';
const assert = require('assert'), { exeLocale } = require('./exe_locale.js');
function pe(langs, type = 5) {   // 只有資源表的最小 PE
  const b = Buffer.alloc(0x400), o = 0x80 + 24; b.writeUInt32LE(0x80, 0x3c); b.writeUInt16LE(1, 0x86); b.writeUInt16LE(224, 0x94); b.writeUInt16LE(0x10b, o); b.writeUInt32LE(0x1000, o + 112);
  const s = o + 224; b.writeUInt32LE(0x200, s + 8); b.writeUInt32LE(0x1000, s + 12); b.writeUInt32LE(0x200, s + 16); b.writeUInt32LE(0x200, s + 20);
  const dir = (at, kids) => { b.writeUInt16LE(kids.length, 0x200 + at + 14); kids.forEach(([id, p], i) => { b.writeUInt32LE(id, 0x200 + at + 16 + i * 8); b.writeUInt32LE(p >>> 0, 0x200 + at + 20 + i * 8); }); };
  dir(0, [[type, 0x80000040]]); dir(0x40, [[1, 0x80000080]]); dir(0x80, langs.map((l) => [l, 0x100])); return new Uint8Array(b);
}
assert.strictEqual(exeLocale(pe([0x404])), 'zh_TW'); assert.strictEqual(exeLocale(pe([0x411])), 'ja_JP'); assert.strictEqual(exeLocale(pe([0x804])), 'zh_CN'); assert.strictEqual(exeLocale(pe([0x412])), 'ko_KR');
assert.strictEqual(exeLocale(pe([0x404, 0])), 'zh_TW'); assert.strictEqual(exeLocale(pe([0x409])), null); assert.strictEqual(exeLocale(pe([0x404, 0x409])), null, '多國語言程式不換'); assert.strictEqual(exeLocale(pe([0x404], 3)), null, '只有圖示不算');
assert.strictEqual(exeLocale(new Uint8Array(10)), null); assert.strictEqual(exeLocale(pe([0x409]), 'zh-TW'), 'zh_TW'); assert.strictEqual(exeLocale(pe([0x404]), 'en_US'), null);
console.log('exe_locale OK');
