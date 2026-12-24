// 線性搜尋迴圈改寫差分測試：直譯原迴圈 vs JIT（跳到下一個相符元素的前一圈）。
// 比對暫存器、旗標、PF、堆疊區與資料區全部位元組，並確認改寫確實被採用。
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const PROG = 0x10000, ESP0 = 0x80000, EBP = 0x80100, MEM = 1 << 22, TABLE = 0x100000;
let seed = 20261224;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const d32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];

// 組出迴圈：mov [ebp+c],start; jmp cmp; H: i++; cmp: cmp [ebp+c],N; jae END; P; found: mov ebx,1; jmp END; S: jmp H; END: ret
function build(o) {
  const c = o.cb & 255;
  const head = o.incMem ? [0xff, 0x45, c] : [0x8b, 0x45, c, 0x83, 0xc0, 0x01, 0x89, 0x45, c];
  const cmp = [0x81, 0x7d, c, ...d32(o.n)];
  const load = [0x8b, 0x4d, c];
  const elem = o.kind === 'dword' ? [0x8b, 0x14, 0x8d, ...d32(o.table)] : [0x0f, o.kind === 'sbyte' ? 0xbe : 0xb6, 0x91, ...d32(o.table)];
  const test = o.test === 'mem' ? [0x3b, 0x55, o.v & 255] : o.test === 'imm' ? [0x81, 0xfa, ...d32(o.imm)] : [0x85, 0xd2];
  const found = [0xbb, 1, 0, 0, 0];
  const jneLen = 2, jmpEnd = 2, jmpH = o.direct ? 0 : 2;
  const pLen = load.length + elem.length + test.length + jneLen;
  const jae = [o.signedCmp ? 0x7d : 0x73, pLen + found.length + jmpEnd + jmpH];
  const init = [0xc7, 0x45, c, ...d32(o.start), 0xeb, head.length];
  const hAddr = init.length;
  const afterJne = hAddr + head.length + cmp.length + 2 + pLen;
  const jneTarget = o.direct ? hAddr : afterJne + found.length + jmpEnd;
  const code = [...init, ...head, ...cmp, ...jae, ...load, ...elem, ...test, 0x75, (jneTarget - afterJne) & 255, ...found, 0xeb, jmpH];
  if (!o.direct) code.push(0xeb, (hAddr - (code.length + 2)) & 255);
  code.push(0xc3);
  return code;
}
function runOne(jit, o, data) {
  const cpu = new X.X86Cpu({ memBytes: MEM, jit, threshold: 1, jitFactory: jit ? J.makeFactory() : undefined });
  const u8 = new Uint8Array(cpu.buf);
  u8.set(build(o), PROG);
  u8.set(data, TABLE);
  cpu.S.fill(0);
  cpu.S[0] = 0x12345678; cpu.S[1] = 7; cpu.S[2] = 9; cpu.S[3] = 0; cpu.S[4] = ESP0; cpu.S[5] = EBP;
  cpu.S[8] = 0; cpu.S[9] = 1; cpu.S[10] = 1; cpu.S[11] = 1;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  if (o.test === 'mem') cpu.dv.setUint32(EBP + o.v, o.val >>> 0, true);
  let err = null;
  try { cpu.run(PROG); } catch (e) { err = e.constructor.name + ':' + e.message; }
  return { err, S: Array.from(cpu.S.slice(0, 12)), pf: cpu.S[18], data: u8.slice(TABLE, TABLE + data.length), stack: u8.slice(ESP0 - 64, EBP + 64), hits: (cpu.stats && cpu.stats.searchIdiom) || 0 };
}
let cases = 0, fails = 0, used = 0;
function check(o, data, label, wantIdiom) {
  cases++;
  const a = runOne(false, o, data), b = runOne(true, o, data);
  const bad = [];
  if (a.err !== b.err) bad.push('err ' + a.err + ' vs ' + b.err);
  for (let i = 0; i < 12; i++) if (a.S[i] !== b.S[i]) bad.push('S' + i + ' ' + a.S[i] + ' vs ' + b.S[i]);
  if (a.pf !== b.pf) bad.push('PF ' + a.pf + ' vs ' + b.pf);
  if (Buffer.compare(Buffer.from(a.data), Buffer.from(b.data))) bad.push('data');
  if (Buffer.compare(Buffer.from(a.stack), Buffer.from(b.stack))) bad.push('stack');
  if (b.hits) used++;
  if (wantIdiom !== undefined && !!b.hits !== wantIdiom) bad.push('idiom used=' + b.hits);
  if (bad.length) { fails++; if (fails < 20) console.log("FAIL", label, JSON.stringify(o), bad.join("; ")); }
}
const base = { cb: -12, v: 8, start: 0, n: 20000, table: TABLE, kind: 'dword', test: 'mem', val: 0xdeadbee0, imm: 0, incMem: false, direct: false, signedCmp: false };
function table(o, hits) {
  const size = o.kind === 'dword' ? 4 : 1;
  const len = Math.max(64, (o.n + 8) * size);
  const d = new Uint8Array(len);
  const dv = new DataView(d.buffer);
  const want = o.test === 'mem' ? o.val : o.test === 'imm' ? o.imm : 0;
  for (let i = 0; i < o.n + 4; i++) {
    let x = (rnd() * 4294967296) >>> 0;
    if (size === 4) { if (x === (want >>> 0)) x ^= 1; dv.setUint32(i * 4, x, true); }
    else { x &= 255; if (x === (want & 255)) x ^= 1; d[i] = x; }
  }
  for (const h of hits) if (size === 4) dv.setUint32(h * 4, want >>> 0, true); else d[h] = want & 255;
  return d;
}
const shapes = [
  ['find dword', {}],
  ['alloc byte', { cb: -8, kind: 'sbyte', test: 'self' }],
  ['inc mem', { incMem: true }],
  ['direct jne', { direct: true }],
  ['jge', { signedCmp: true }],
  ['imm', { test: 'imm', imm: 0x1234567 }],
  ['ubyte imm', { kind: 'ubyte', test: 'imm', imm: 0xc8 }],
  ['sbyte imm', { kind: 'sbyte', test: 'imm', imm: -5 }],
];
for (const [name, s] of shapes) {
  for (const n of [3, 4, 5, 64, 2000]) {
    const o = Object.assign({}, base, s, { n });
    for (const hits of [[], [0], [1], [2], [n - 1], [n - 2], [(n / 2) | 0], [n], [n + 1], [(n / 3) | 0, (n / 2) | 0]]) {
      check(o, table(o, hits.filter((h) => h >= 0)), name + ' n=' + n + ' hits=' + hits, true);
    }
    for (const start of [1, n - 3, n - 2, n - 1, n, n + 5]) if (start >= 0) check(Object.assign({}, o, { start }), table(o, [n - 1]), name + ' start=' + start);
  }
}
for (let t = 0; t < 400; t++) {
  const s = shapes[(rnd() * shapes.length) | 0][1];
  const n = 3 + ((rnd() * 300) | 0);
  const o = Object.assign({}, base, s, { n, start: (rnd() * (n + 3)) | 0, incMem: rnd() < 0.3, direct: rnd() < 0.3 });
  const hits = []; while (rnd() < 0.5) hits.push((rnd() * (n + 3)) | 0);
  check(o, table(o, hits), 'random ' + t);
}
// 原版大小
for (const hits of [[], [19999], [12345]]) check(base, table(base, hits), '20000 ' + hits, true);
// 不可改寫：n 太小、比較值就是計數器本身、計數器落在表內
check(Object.assign({}, base, { n: 2 }), table(Object.assign({}, base, { n: 2 }), []), 'n=2', false);
{ const o = Object.assign({}, base, { n: 100, v: -12 }); check(o, table(o, [50]), 'v==cb'); }
{ const o = Object.assign({}, base, { n: 100, table: EBP - 12 - 40 }); check(o, table(o, []), 'cb in table'); }
console.log('search idiom diff:', cases, 'cases,', used, 'used idiom,', fails, 'fails');
assert.strictEqual(fails, 0);
console.log('search idiom diff ok');
