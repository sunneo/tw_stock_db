// node renderer/src/winewasm/linux_abi_m4_test.js
// G4 里程碑 4 的單元測試（直譯與 JIT 都要過）：
//   1. mmap2 的非固定提示：空閒就照提示配置；MAP_FIXED_NOREPLACE 撞到時回 -EEXIST；沒有 NOREPLACE 撞到時改配到別處。
//   2. set_thread_area（TLS 表）：entry -1 依序配到 6、7。
//   3. FS 段：mov fs, ax 載入 user_desc 的基底後，fs:[disp] 的讀寫對應到基底；66 前綴的 8C 讀回選擇子。
// 測試程式用位元組直接組成（ELF32，與 linux_abi_test.js 相同的格式），結果從系統呼叫記錄（log）或結束碼取得。
'use strict';
const assert = require('assert');
const L = require('./linux_abi.js');

let ok = 0;
const check = (cond, msg) => { assert.ok(cond, msg); ok++; };

const VA = 0x1000;
const HDR = 52, PH = 32;
const SYS = { exit: 1, mmap2: 192, set_thread_area: 243 };
const EEXIST = 17, MAP_PRIVATE = 0x02, MAP_ANON = 0x20, MAP_FIXED_NOREPLACE = 0x100000;
const PROT_RW = 3;
const HINT = 0x500000;   // 在 mmap 區段裡（靜態程式：4 MiB 起，2 MiB 的容量）

const le32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const movImm = (reg, imm) => [0xb8 + reg, ...le32(imm)];   // mov r32, imm32（eax 0、ecx 1、edx 2、ebx 3、ebp 5、esi 6、edi 7）
const INT80 = [0xcd, 0x80];
const sys = (nr) => [...movImm(0, nr), ...INT80];
const exitWithEbx = () => sys(SYS.exit);

// 組 ELF32：程式在前，資料接在後面；codeFn(dataAddr) 回傳程式位元組，data(dataAddr) 或固定位元組陣列給資料。
// 資料位址在程式長度確定後才知道，所以程式位元組可以引用它（程式長度不依賴資料位址）。
function buildElf(codeFn, data) {
  const codeOff = HDR + PH;
  const probe = codeFn(0).length;
  const dataAddr = VA + codeOff + probe;
  const code = codeFn(dataAddr);
  const dataBytes = typeof data === 'function' ? data(dataAddr) : data;
  const body = code.concat(dataBytes);
  const total = codeOff + body.length;
  const b = new Uint8Array(total);
  const dv = new DataView(b.buffer);
  b.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0], 0);
  dv.setUint16(16, 2, true); dv.setUint16(18, 3, true); dv.setUint32(20, 1, true);
  dv.setUint32(24, VA + codeOff, true); dv.setUint32(28, HDR, true);
  dv.setUint16(40, HDR, true); dv.setUint16(42, PH, true); dv.setUint16(44, 1, true); dv.setUint16(46, 40, true);
  dv.setUint32(HDR, 1, true); dv.setUint32(HDR + 4, 0, true); dv.setUint32(HDR + 8, VA, true); dv.setUint32(HDR + 12, VA, true);
  dv.setUint32(HDR + 16, total, true); dv.setUint32(HDR + 20, total + 0x100, true);
  dv.setUint32(HDR + 24, 7, true); dv.setUint32(HDR + 28, 0x1000, true);   // RWX：資料可寫
  b.set(body, codeOff);
  return b;
}

const run = (bytes, jit) => L.runElf(bytes, { args: [], stdin: new Uint8Array(0), jit, threshold: 2, maxInstructions: 50000000, argv0: 'm4' });
const retsOf = (r, nr) => r.log.filter((e) => e.nr === nr).map((e) => e.ret);

// mmap2(addr, len, prot, flags, -1, 0)
const mmapCall = (addr, flags) => [...movImm(3, addr), ...movImm(1, 0x1000), ...movImm(2, PROT_RW), ...movImm(6, flags),
  ...movImm(7, 0xffffffff), ...movImm(5, 0), ...sys(SYS.mmap2)];

for (const jit of [false, true]) {
  const tag = jit ? '[jit]' : '[interp]';

  // ---- 1. mmap 提示 ----
  // 提示空閒：照提示配置；同一提示再要一次並加 MAP_FIXED_NOREPLACE：-EEXIST
  const r1 = run(buildElf(() => [...mmapCall(HINT, MAP_PRIVATE | MAP_ANON), ...mmapCall(HINT, MAP_PRIVATE | MAP_ANON | MAP_FIXED_NOREPLACE), ...movImm(3, 0), ...exitWithEbx()], []), jit);
  assert.strictEqual(r1.error, null, 'mmap noreplace ' + tag + ': ' + r1.error);
  const m1 = retsOf(r1, SYS.mmap2);
  check(m1[0] === HINT, 'mmap hint honored when free ' + tag + ': got 0x' + (m1[0] >>> 0).toString(16));
  check(m1[1] === -EEXIST, 'MAP_FIXED_NOREPLACE on occupied hint -> -EEXIST ' + tag + ': got ' + m1[1]);

  // 同一提示被佔用、沒有 NOREPLACE：配到別處（不是錯誤、位址不同）
  const r2 = run(buildElf(() => [...mmapCall(HINT, MAP_PRIVATE | MAP_ANON), ...mmapCall(HINT, MAP_PRIVATE | MAP_ANON), ...movImm(3, 0), ...exitWithEbx()], []), jit);
  assert.strictEqual(r2.error, null, 'mmap moves ' + tag + ': ' + r2.error);
  const m2 = retsOf(r2, SYS.mmap2);
  check(m2[0] === HINT, 'first call honors hint ' + tag);
  check(m2[1] >= 0 && m2[1] !== HINT, 'occupied hint without NOREPLACE moves elsewhere ' + tag + ': got 0x' + (m2[1] >>> 0).toString(16));

  // ---- 2. TLS 表：entry -1 依序配到 6、7 ----
  // 兩個 user_desc：第一個在 d，第二個在 d+32（中間留空）；都是 entry -1、base 0
  const desc = () => [...le32(-1), ...le32(0), ...le32(0xfffff), ...le32(0x51)];
  // Linux 的 set_thread_area 回 0，配到的 entry 寫回 user_desc：用結束碼讀回來（ebx＝[位址]）
  const tlsData = () => [...desc(), ...le32(0), ...le32(0), ...le32(0), ...le32(0), ...desc()];
  const r3 = run(buildElf((d) => [...movImm(3, d), ...sys(SYS.set_thread_area), ...movImm(3, d + 32), ...sys(SYS.set_thread_area),
    0x8b, 0x1d, ...le32(d + 32), ...exitWithEbx()], tlsData), jit);   // ebx＝第二個的 entry
  assert.strictEqual(r3.error, null, 'tls ' + tag + ': ' + r3.error);
  check(r3.exitCode === 7, 'second entry -1 allocates 7 ' + tag + ': exit ' + r3.exitCode);
  const r3b = run(buildElf((d) => [...movImm(3, d), ...sys(SYS.set_thread_area), ...movImm(3, d + 32), ...sys(SYS.set_thread_area),
    0x8b, 0x1d, ...le32(d), ...exitWithEbx()], tlsData), jit);   // ebx＝第一個的 entry
  check(r3b.exitCode === 6, 'first entry -1 allocates 6 ' + tag + ': exit ' + r3b.exitCode);

  // ---- 3. FS 段 ----
  // user_desc 在 d：base_addr＝d+16，那裡放 42。fs:[0] 就是 42；fs:[4] 就是 d+20。
  const fsData = (d) => [...le32(-1), ...le32(d + 16), ...le32(0xfffff), ...le32(0x51), ...le32(42), ...le32(0)];
  const setFs = () => [0x8e, 0xe0];   // mov fs, ax（ax＝0x33：entry 6、RPL 3）
  // 3a. fs:[0] 讀到基底的第一個字
  const r4 = run(buildElf((d) => [...movImm(3, d), ...sys(SYS.set_thread_area), ...movImm(0, 0x33), ...setFs(),
    0x64, 0x8b, 0x1d, 0, 0, 0, 0,                       // mov ebx, fs:[0]
    ...exitWithEbx()], fsData), jit);
  assert.strictEqual(r4.error, null, 'fs read ' + tag + ': ' + r4.error);
  check(r4.exitCode === 42, 'mov fs + fs:[0] reads user_desc base ' + tag + ': exit ' + r4.exitCode);

  // 3b. fs:[4] 寫入 77，再用一般記憶體位址讀回（d+20），必須同一處
  const r5 = run(buildElf((d) => [...movImm(3, d), ...sys(SYS.set_thread_area), ...movImm(0, 0x33), ...setFs(),
    0x64, 0xc7, 0x05, 4, 0, 0, 0, ...le32(77),          // mov dword fs:[4], 77
    0x8b, 0x1d, ...le32(d + 20),                         // mov ebx, [d+20]
    ...exitWithEbx()], fsData), jit);
  assert.strictEqual(r5.error, null, 'fs write ' + tag + ': ' + r5.error);
  check(r5.exitCode === 77, 'fs:[4] write lands at base+4 ' + tag + ': exit ' + r5.exitCode);

  // 3c. 66 前綴的 8C：mov bx, fs 讀回選擇子 0x33
  const r6 = run(buildElf(() => [...movImm(0, 0x33), ...setFs(), 0x66, 0x8c, 0xe3, ...exitWithEbx()], []), jit);
  assert.strictEqual(r6.error, null, '66 8C ' + tag + ': ' + r6.error);
  check(r6.exitCode === 0x33, '66 8C reads fs selector ' + tag + ': exit ' + r6.exitCode);
}

console.log('linux_abi_m4_test: ' + ok + ' checks passed');
