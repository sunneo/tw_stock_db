// 列出翻譯器缺口：逐一產生指令編碼，直譯器能執行、翻譯器卻只能逃脫（或整塊不翻）的全部列出。
// 用法：node tools/jit_coverage.js [--json 輸出檔]
'use strict';
const fs = require('fs');
const X = require('../x86_subset.js');
const J = require('../x86_jit.js');

const PROG = 0x1000, DATA = 0x8000, STK = 0x40000;
const mk = (jit) => { const o = { memBytes: 1 << 20, jitThreshold: 1 }; if (jit) o.jitFactory = J.makeFactory(); return new X.X86Cpu(o); };
const interp = mk(false), jit = mk(true);
const d32 = [DATA & 0xff, DATA >> 8, 0, 0];

function reset(c, code) {
  c.flushCache(); c.dcache.clear(); c.compileCount.clear(); if (c.escInfo) c.escInfo.clear(); if (c.badEips) c.badEips.clear(); c.stats.failed.length = 0;
  c.S.fill(0); c.fpu = null;
  for (let i = 0; i < 8; i++) c.S[i] = DATA + 0x100;
  c.S[1] = 2; c.S[2] = 0; c.S[4] = STK;
  c.dv.setUint32(STK, X.HALT, true);
  for (let i = 0; i < 0x400; i += 4) c.dv.setUint32(DATA + i, 0x3fc00000, true);
  new Uint8Array(c.buf, PROG, 32).fill(0x90);
  new Uint8Array(c.buf, PROG, code.length).set(code);
}
function probe(code) {
  reset(interp, code);
  try { interp.step(PROG); } catch (e) {
    const m = String(e && e.message || e);
    if (!/SIGFPE|divide|除/.test(m)) return { interp: false };
  }
  reset(jit, code.concat([0xc3]));
  let err = null;
  try { jit.tryCompile(PROG); } catch (e) { err = String(e && e.message || e); }
  const blk = jit.blocks.get(PROG);
  if (!blk) return { interp: true, why: 'block not translated: ' + (err || (jit.stats.failed[0] && jit.stats.failed[0].why) || '?') };
  const rec = jit.escInfo && jit.escInfo.get(PROG);
  if (rec) return { interp: true, why: rec.reason, desc: rec.desc };
  return { interp: true, why: null };
}

const forms = [];
const add = (group, name, code) => forms.push({ group, name, code });
const hx = (v) => v.toString(16).padStart(2, '0');
// x87：D8..DF 的全部記憶體形式（8 個 reg）與全部暫存器形式（C0..FF）
for (let b = 0xd8; b <= 0xdf; b++) {
  for (let r = 0; r < 8; r++) add('x87 mem', hx(b) + ' /' + r, [b, (r << 3) | 5].concat(d32));
  for (let m = 0xc0; m <= 0xff; m++) add('x87 reg', hx(b) + ' ' + hx(m), [b, m]);
}
// 整數指令：一位元組與 0F 兩位元組；暫存器形式與記憶體形式、有無 66 前綴。立即值補零。
const pad = [0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90];
const skip = new Set([0x0f, 0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65, 0x66, 0x67, 0xf0, 0xf2, 0xf3]);
for (const two of [false, true]) for (let o = 0; o < 256; o++) {
  if (!two && (skip.has(o) || (o >= 0xd8 && o <= 0xdf))) continue;
  const op = two ? [0x0f, o] : [o];
  for (const pre of [[], [0x66]]) for (let r = 0; r < 8; r++) {
    const tag = (pre.length ? '66 ' : '') + (two ? '0f ' : '') + hx(o) + ' /' + r;
    add(two ? '0f reg' : 'int reg', tag, pre.concat(op, [0xc0 | (r << 3) | 3], pad));
    add(two ? '0f mem' : 'int mem', tag, pre.concat(op, [(r << 3) | 5], d32, pad));
  }
}
for (const p of [0xf3, 0xf2]) for (const o of [0xa4, 0xa5, 0xa6, 0xa7, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf])
  for (const pre of [[p], [0x66, p]]) add('string rep', pre.map(hx).join(' ') + ' ' + hx(o), pre.concat([o]));

const gaps = [], count = {};
for (const f of forms) {
  const r = probe(f.code);
  if (!r.interp) continue;
  const c = count[f.group] || (count[f.group] = { total: 0, gap: 0 }); c.total++;
  // 執行期條件不過（有內嵌翻譯，這組運算元走直譯）不算翻譯器缺口
  if (r.why && !/inline gate fallback|不在快速路徑/.test(r.why)) { c.gap++; gaps.push({ group: f.group, name: f.name, why: r.why }); }
}
console.log('直譯器支援的編碼／翻譯器缺口：');
for (const [g, c] of Object.entries(count)) console.log('  ' + g.padEnd(11) + c.total + ' / ' + c.gap);
const by = new Map();
for (const g of gaps) { const k = g.group + ' | ' + g.why; (by.get(k) || by.set(k, []).get(k)).push(g.name); }
for (const [k, v] of [...by].sort((a, b) => b[1].length - a[1].length)) console.log(k + ' (' + v.length + '): ' + v.slice(0, 40).join(', ') + (v.length > 40 ? ' …' : ''));
const j = process.argv.indexOf('--json');
if (j > 0) fs.writeFileSync(process.argv[j + 1], JSON.stringify(gaps, null, 1));
