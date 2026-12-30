'use strict';
const assert = require('assert'), { start } = require('./run_log.js');
// 假的處理器：每次切片「執行」一段、中間呼叫一次系統呼叫；呼叫裡面再回呼一次客體。時間自己控制
let T = 0; const cpu = { S: new Int32Array(128), stats: { interp: 0, compileMs: 0, compiled: 0 }, dv: new DataView(new ArrayBuffer(65536)), trapEip: 0x1234, sysName: (n) => 'NtTest' + n };
cpu.onInt = (vec) => { if (vec === 0x2e && cpu.S[0] === 7) { T += 2; cpu.S[0] = 0; cpu.runSlice(0x3000, 0x3fffffff); } else { T += 5; cpu.S[0] = 0xC0000001 | 0; } cpu.S[14] = 100; };
const orig = { onInt: cpu.onInt }; let mode = 0;

class C { runSlice(eip, budget) { if (budget === 0x3fffffff) { T += 3; return { reason: 'halt', eip }; } T += 10; cpu.S[14] = 0; cpu.S[14] = 1; mode++; cpu.S[0] = mode & 1 ? 7 : 9; cpu.onInt(0x2e); return { reason: 'budget', eip: 0x2000 + (mode & 1) * 0x400 }; } }
Object.setPrototypeOf(cpu, C.prototype);
let frames = 0; const rec = start(cpu, { now: () => T, frames: () => frames, maxCalls: 50, program: 'x.exe', level: 'trace' });
assert.throws(() => start(cpu), /已經在錄/);
for (let i = 0; i < 200; i++) { cpu.runSlice(0x1000, 500); frames++; }
const text = rec.stop(); assert.strictEqual(rec.stop(), '');
assert.ok(!Object.prototype.hasOwnProperty.call(cpu, 'runSlice') && cpu.onInt === orig.onInt && !cpu.runLog, '停止後要還原');
const row = (re) => text.split('\n').find((l) => re.test(l)).split('\t');
assert.strictEqual(row(/^NtTest7\t/)[1], '100'); assert.strictEqual(row(/^NtTest7\t/)[2], '200.0', '回呼的時間不算在呼叫上');
assert.strictEqual(row(/^NtTest9\t/)[2], '500.0'); assert.ok(/呼叫：200 次/.test(text) && /只列前 50 次/.test(text));
const share = (re) => +text.split('\n').find((l) => re.test(l)).match(/：([\d.]+)%/)[1];
assert.ok(Math.abs(share(/^程式自己/) - 100 * 11.5 / 15) < 2, '客體占比 ' + share(/^程式自己/)); assert.ok(Math.abs(share(/^Windows 呼叫/) - 100 * 3.5 / 15) < 2);
assert.ok(text.includes('0x2000') && text.includes('0x2400'), '熱點位址'); assert.strictEqual(text.split('## 逐次呼叫')[1].trim().split('\n').length, 52);
assert.ok(text.includes('錄製等級：完整 trace'));
for (const lv of ['light', 'pattern']) { T = 0; frames = 0; const r2 = start(cpu, { now: () => T, frames: () => frames, program: 'x.exe', level: lv }); for (let i = 0; i < 20; i++) { cpu.runSlice(0x1000, 500); frames++; } const t2 = r2.stop();
  assert.ok(t2.includes('錄製等級：' + (lv === 'light' ? '輕量' : 'Pattern')), lv + ' 等級標示');
  assert.ok(!t2.includes('## 逐次呼叫'), lv + ' 不列逐次呼叫');
  if (lv === 'light') assert.ok(!t2.includes('最熱的位置'), 'light 不取樣熱點'); else assert.ok(t2.includes('Pattern 家族命中'), 'pattern 家族表'); }
console.log('run_log.test.js OK');
