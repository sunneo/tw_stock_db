// 頁權限表測試（步驟 A 補充，見 docs/wine-vma-plan.md）：
//   PROT_NONE 讀／寫／執行各自 SIGSEGV（SEGV_ACCERR）、mprotect 後可存取、munmap 後 SEGV_MAPERR、
//   跨頁存取其中一頁不可存取、堆疊旁的保護頁（guard page）、執行權限（取指令）。
// 每個案例在直譯（interp）與 JIT（jit）各跑一次，信號編號、si_code、si_addr 必須相同。
// 用法：node prot_test.js
'use strict';
const assert = require('assert');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const MEM = 4 * 1024 * 1024 * 1024;   // 4 GiB 位址空間
const CODE = 0x20000, DATA = 0x10000, ESP0 = 0x12000;
const SEGV_MAPERR = 1, SEGV_ACCERR = 2, SIG_SEGV = 11;
const R = 1, W = 2, XX = 4;

function u32(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }

// 建立 CPU：預設全部未映射，再依案例映射；資料頁 [DATA, DATA+0x2000) 為讀寫，程式頁 [CODE, +0x1000) 為讀執行。
function mkCpu(jit) {
  const opts = { memBytes: MEM, jit, threshold: 1, chain: jit };
  if (jit) opts.jitFactory = J.makeFactory();
  const cpu = new X.X86Cpu(opts);
  cpu.unmapProt(0, cpu.cacheBase);
  cpu.setProt(DATA, DATA + 0x2000, R | W);
  cpu.setProt(CODE, CODE + 0x1000, R | XX);
  cpu.setProt(ESP0 - 0x1000, ESP0 + 0x100, R | W);   // 堆疊頁（含 ESP0 之上一點）
  return cpu;
}

// 執行一段機器碼（以 ret 結束；返回位址是 HALT）。回傳 {ok:true, eax} 或 {sig, code, addr}。
function run(jit, code, setup) {
  const cpu = mkCpu(jit);
  if (setup) setup(cpu);
  new Uint8Array(cpu.buf, CODE, code.length + 1).set([...code, 0xc3]);
  cpu.S.fill(0);
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.S[15] = 0; cpu.S[20] = 0;
  try {
    cpu.run(CODE);
    return { ok: true, eax: cpu.S[0] >>> 0, mem: cpu.dv.getUint32(DATA, true) };
  } catch (e) {
    if (e && e.sig !== undefined) return { sig: e.sig, code: e.code, addr: e.addr >>> 0, msg: e.message };
    return { other: String(e && e.message || e) };
  }
}

const cases = [];
// 讀未映射（MAPERR）
cases.push(['read unmapped', [0xa1, ...u32(0x30000)], null, { sig: SIG_SEGV, code: SEGV_MAPERR, addr: 0x30000 }]);
// 寫未映射
cases.push(['write unmapped', [0xc7, 0x05, ...u32(0x30000), ...u32(1)], null, { sig: SIG_SEGV, code: SEGV_MAPERR, addr: 0x30000 }]);
// PROT_NONE 讀（ACCERR）
cases.push(['read PROT_NONE', [0xa1, ...u32(0x14000)], (c) => c.setProt(0x14000, 0x15000, 0), { sig: SIG_SEGV, code: SEGV_ACCERR, addr: 0x14000 }]);
// PROT_NONE 寫（ACCERR）
cases.push(['write PROT_NONE', [0xc7, 0x05, ...u32(0x14000), ...u32(1)], (c) => c.setProt(0x14000, 0x15000, 0), { sig: SIG_SEGV, code: SEGV_ACCERR, addr: 0x14000 }]);
// 唯讀頁寫（ACCERR）
cases.push(['write read-only', [0xc7, 0x05, ...u32(0x14000), ...u32(1)], (c) => c.setProt(0x14000, 0x15000, R), { sig: SIG_SEGV, code: SEGV_ACCERR, addr: 0x14000 }]);
// mprotect 後可存取：先 PROT_NONE，再改成 RW，寫入後讀回
cases.push(['mprotect back to RW', [0xc7, 0x05, ...u32(0x14000), ...u32(0x5a5a1234), 0xa1, ...u32(0x14000)], (c) => { c.setProt(0x14000, 0x15000, 0); c.setProt(0x14000, 0x15000, R | W); }, { ok: true, eax: 0x5a5a1234 >>> 0 }]);
// munmap 後 MAPERR（而不是 ACCERR）
cases.push(['read after munmap', [0xa1, ...u32(0x14000)], (c) => c.unmapProt(0x14000, 0x15000), { sig: SIG_SEGV, code: SEGV_MAPERR, addr: 0x14000 }]);
// 跨頁讀：首位元組在可讀頁、末位元組在未映射頁 → 錯誤位址落在未映射的那一頁（0x15000..0x15fff）
cases.push(['cross-page read', [0xa1, ...u32(0x14ffe)], (c) => { c.setProt(0x14000, 0x15000, R | W); c.unmapProt(0x15000, 0x16000); }, { sig: SIG_SEGV, code: SEGV_MAPERR, addrIn: [0x15000, 0x15fff] }]);
// 執行權限：從 RW（無 X）頁取指令 → ACCERR，si_addr 為 eip
cases.push(['fetch from non-exec page', [0xc3], (c) => c.setProt(CODE, CODE + 0x1000, R | W), { sig: SIG_SEGV, code: SEGV_ACCERR, addr: CODE }]);
// 逃脫路徑：DF＝1 的字串指令，JIT 交給直譯器（escape）；直譯器的存取檢查在 PROT_NONE 頁丟出 ACCERR
cases.push(['escape: std rep stosb into PROT_NONE', [0xbf, ...u32(0x14000), 0xb9, 1, 0, 0, 0, 0xb8, 0x41, 0, 0, 0, 0xfd, 0xf3, 0xaa, 0xfc], (c) => c.setProt(0x14000, 0x15000, 0), { sig: SIG_SEGV, code: SEGV_ACCERR, addr: 0x14000 }]);
// PROT_NONE 執行：映射了但不可執行的頁取指令 → ACCERR
cases.push(['fetch from PROT_NONE', [0xc3], (c) => c.setProt(CODE, CODE + 0x1000, 0), { sig: SIG_SEGV, code: SEGV_ACCERR, addr: CODE }]);
// 保護頁（堆疊旁）：push 進入 PROT_NONE 的一頁 → ACCERR
cases.push(['guard page below stack', [0x68, ...u32(1), 0xc3], (c) => c.setProt(ESP0 - 0x1000, ESP0, 0), { sig: SIG_SEGV, code: SEGV_ACCERR, addr: ESP0 - 4 }]);

let n = 0;
for (const [name, code, setup, want] of cases) {
  const results = {};
  for (const jit of [false, true]) {
    const r = run(jit, code, setup);
    results[jit ? 'jit' : 'interp'] = r;
    const label = name + (jit ? ' [jit]' : ' [interp]');
    if (want.ok) {
      assert.ok(r.ok, label + ': expected success, got ' + JSON.stringify(r));
      assert.strictEqual(r.eax, want.eax, label + ': eax');
    } else if (want.addrIn) {
      assert.strictEqual(r.sig, want.sig, label + ': signal (got ' + JSON.stringify(r) + ')');
      assert.strictEqual(r.code, want.code, label + ': si_code');
      assert.ok(r.addr >= want.addrIn[0] && r.addr <= want.addrIn[1], label + ': si_addr ' + r.addr.toString(16) + ' not in the unmapped page');
    } else {
      assert.strictEqual(r.sig, want.sig, label + ': signal (got ' + JSON.stringify(r) + ')');
      assert.strictEqual(r.code, want.code, label + ': si_code');
      assert.strictEqual(r.addr, want.addr, label + ': si_addr');
    }
    n++;
  }
}
console.log('prot: ' + n + ' runs; PROT_NONE read/write, read-only write, mprotect back, munmap (MAPERR), cross-page, non-exec fetch, guard page; interp and jit give the same signal, si_code and si_addr');
