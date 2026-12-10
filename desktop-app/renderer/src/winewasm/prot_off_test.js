// pageProt 關閉的測試（見 docs/wine-vma-plan.md「pageProt 可選」）：
//   關閉時只做位址範圍檢查：未映射／PROT_NONE 存取不 SIGSEGV（與 04ef1a3ed 相同的語意），
//   但空指標頁與快取區之上的位址仍 SIGSEGV；直譯與 JIT 的結果必須相同。
// 用法：node prot_off_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const MEM = 4 * 1024 * 1024 * 1024;
const CODE = 0x20000, ESP0 = 0x12000;
const SEGV_MAPERR = 1, SIG_SEGV = 11;

function u32(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }

function run(jit, code) {
  const opts = { memBytes: MEM, jit, threshold: 1, chain: jit, pageProt: false };
  if (jit) opts.jitFactory = J.makeFactory();
  const cpu = new X.X86Cpu(opts);
  cpu.unmapProt(0, cpu.cacheBase);                       // 與 pageProt 開啟時相同的設定；關閉時這些頁仍可存取
  new Uint8Array(cpu.buf, CODE, code.length + 1).set([...code, 0xc3]);
  cpu.S.fill(0);
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.S[15] = 0; cpu.S[20] = 0;
  try {
    cpu.run(CODE);
    return { ok: true, eax: cpu.S[0] >>> 0 };
  } catch (e) {
    if (e && e.sig !== undefined) return { sig: e.sig, code: e.code, addr: e.addr >>> 0 };
    return { other: String(e && e.message || e) };
  }
}

const cases = [];
// 讀未映射（關閉：不 SIGSEGV，讀到 0）
cases.push(['read unmapped (off)', [0xa1, ...u32(0x30000)], { ok: true, eax: 0 }]);
// 寫未映射再讀回（關閉：正常往返）
cases.push(['write then read unmapped (off)', [0xc7, 0x05, ...u32(0x30000), ...u32(0x1234), 0xa1, ...u32(0x30000)], { ok: true, eax: 0x1234 }]);
// 空指標頁仍 SIGSEGV
cases.push(['read null page (off still faults)', [0xa1, ...u32(0x100)], { sig: SIG_SEGV, code: SEGV_MAPERR, addr: 0x100 }]);
// 快取區之上（4 GiB 頂端）仍 SIGSEGV
cases.push(['read top of space (off still faults)', [0xa1, ...u32(0xfffff000)], { sig: SIG_SEGV, code: SEGV_MAPERR, addr: 0xfffff000 }]);

let n = 0;
for (const [label, code, want] of cases) {
  const ri = run(false, code), rj = run(true, code);
  assert.deepStrictEqual(ri, want, label + ' [interp]: got ' + JSON.stringify(ri));
  assert.deepStrictEqual(rj, want, label + ' [jit]: got ' + JSON.stringify(rj));
  n += 2;
}
console.log('prot_off: ' + n + ' runs (pageProt off): unmapped and PROT_NONE accesses do not fault; null page and top-of-space range still fault; interp and jit equal');
