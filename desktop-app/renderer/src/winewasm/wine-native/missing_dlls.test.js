'use strict';
/* node missing_dlls.test.js [Wine 資產的 i386-windows 資料夾] [exe]：給真檔案時，拿掉一個 DLL 必須列得出來 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const { importedDlls, missingDlls, DllWatch } = require('./missing_dlls.js');
// 最小 PE32：一個區段放匯入表
const pe = (names) => {
  const b = Buffer.alloc(0x600), P = 0x40, S = P + 24 + 224; b.writeUInt16LE(0x5a4d, 0); b.writeUInt32LE(P, 0x3c); b.writeUInt32LE(0x4550, P); b.writeUInt16LE(1, P + 6); b.writeUInt16LE(224, P + 20); b.writeUInt16LE(0x10b, P + 24); b.writeUInt32LE(0x200, P + 24 + 60); b.writeUInt32LE(16, P + 24 + 92);
  b.writeUInt32LE(names.length ? 0x1000 : 0, P + 24 + 104); b.writeUInt32LE(0x400, S + 8); b.writeUInt32LE(0x1000, S + 12); b.writeUInt32LE(0x400, S + 16); b.writeUInt32LE(0x200, S + 20);
  names.forEach((n, i) => { b.writeUInt32LE(0x1200 + i * 32, 0x200 + i * 20 + 12); b.write(n + '\0', 0x400 + i * 32, 'latin1'); }); return new Uint8Array(b);
};
assert.deepStrictEqual(importedDlls(pe(['KERNEL32.dll', 'WINMM.dll'])), ['kernel32.dll', 'winmm.dll']); assert.deepStrictEqual(importedDlls(new Uint8Array(10)), []); assert.deepStrictEqual(importedDlls(pe([])), []);
const have = { 'kernel32.dll': pe([]), 'a.dll': pe(['WINMM', 'kernel32.dll', 'API-MS-WIN-core-x-l1-1-0.dll']), 'own.dll': true };
assert.deepStrictEqual(missingDlls('g.exe', pe(['A.dll', 'own.dll', 'Nope.dll']), (n) => have[n] || null), [{ dll: 'nope.dll', by: 'g.exe' }, { dll: 'winmm.dll', by: 'a.dll' }]);
const ov = { stat: (r) => (r === 'x.dll' ? { size: 1 } : null) }, w = new DllWatch(ov, (n) => n === 'near.dll');
for (const r of ['x.dll', 'Lost.dll', 'near.dll', 'sub/y.dll', 'a.txt', 'api-ms-win-core-y-l1-1-0.dll']) ov.stat(r); assert.deepStrictEqual(w.list(), ['lost.dll']);
if (process.argv[3]) {
  const D = process.argv[2], files = new Map(fs.readdirSync(D).map((n) => [n.toLowerCase(), n])), get = (skip) => (n) => (n !== skip && files.has(n) ? new Uint8Array(fs.readFileSync(path.join(D, files.get(n)))) : null), exe = new Uint8Array(fs.readFileSync(process.argv[3]));
  console.log('匯入', importedDlls(exe).join(' ')); console.log('齊全時缺', JSON.stringify(missingDlls('exe', exe, get(null))), '｜拿掉 winmm', JSON.stringify(missingDlls('exe', exe, get('winmm.dll'))));
}
console.log('missing_dlls.test OK');
