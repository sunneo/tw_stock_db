// 檔案與記憶體樣本：samples/ 的 filecat、filecopy、mmapfill 各跑多組輸入，直譯與 wasm 翻譯的
// stdout、結束碼、寫出的檔案（大小與 sha256）都必須與 WSL 原生執行（expected/）一致。
// 檔案系統是記憶體版（同 terminal llFs 的形狀），輸入來自 samples/fixtures.js。
// 用法：node samples_fs_test.js   （ELF 先用 samples/build.sh 編好；expected 用 samples/record_wsl.js 錄製）
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { runElf } = require('./linux_abi.js');
const { FIXTURES } = require('./samples/fixtures.js');

const SAMPLES = path.join(__dirname, 'samples');
const cases = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'cases_fs.json'), 'utf8'));
const CWD = '/w';
const MAX_INSTR = 500000000;   // 上限：有迴圈 bug 時以錯誤結束，不會卡住
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// 每次執行用新的記憶體 fs：read 回 Uint8Array 或 null，write 收下內容，exists 查存在。
function memFs() {
  const files = new Map();
  for (const [name, bytes] of Object.entries(FIXTURES)) files.set(CWD + '/files/' + name, new Uint8Array(bytes));
  return {
    files,
    read: (p) => (files.has(p) ? files.get(p) : null),
    write: (p, bytes) => { files.set(p, new Uint8Array(bytes)); },
    exists: (p) => files.has(p),
  };
}

let ok = 0;
for (const c of cases) {
  const elf = fs.readFileSync(path.join(SAMPLES, c.prog + '.elf'));
  const expOut = fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.out'));
  const expCode = parseInt(fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.code'), 'utf8'), 10);
  const expFile = c.out ? fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.file'), 'utf8').trim() : null;
  for (const jit of [false, true]) {
    const label = c.name + (jit ? ' [jit]' : ' [interp]');
    const fsys = memFs();
    const r = runElf(elf, { args: c.args || [], stdin: new Uint8Array(0), jit, threshold: 2, maxInstructions: MAX_INSTR,
      argv0: c.prog, fs: fsys, cwd: CWD });
    assert.strictEqual(r.error, null, label + ': ' + r.error);
    assert.strictEqual(r.exitCode, expCode, label + ': exit code');
    assert.ok(Buffer.from(r.stdout).equals(expOut),
      label + ': stdout differs\n--- expected\n' + expOut.toString('latin1') + '\n--- got\n' + Buffer.from(r.stdout).toString('latin1'));
    if (expFile !== null) {
      const key = CWD + '/' + c.out;
      if (expFile === 'absent') {
        assert.ok(!fsys.exists(key), label + ': output file must not be created');
      } else {
        const got = fsys.files.get(key);
        assert.ok(got, label + ': output file was not written');
        assert.strictEqual(got.length + ' ' + sha256(got), expFile, label + ': output file differs from WSL-native');
      }
    }
    ok++;
  }
}
console.log('samples_fs: ' + ok + ' runs passed (' + cases.length + ' cases x interp/jit: stdout, exit code and written files byte-equal to WSL-native)');

// ---- 系統呼叫表：用位元組直接組出 int 0x80 序列，逐一核對回傳值（樣本沒用到的呼叫也要測）----
// 每個呼叫：mov eax,nr／mov ebx,a／mov ecx,b／mov edx,c／mov esi,e／mov edi,f／int 0x80
const REG_OP = { eax: 0xb8, ebx: 0xbb, ecx: 0xb9, edx: 0xba, esi: 0xbe, edi: 0xbf };
function imm32(op, v) { return [op, v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }
function callBytes(args) {
  const names = ['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi'];
  if (args.length > names.length) throw new Error('callBytes: at most 6 arguments (ebp stays 0 at entry)');
  let out = [];
  args.forEach((v, i) => { if (v !== undefined) out = out.concat(imm32(REG_OP[names[i]], v)); });
  return out.concat([0xcd, 0x80]);
}
// 一個只有一個 PT_LOAD 段的 ELF32，入口在 code 開頭（與 samples_test.js 的 makeElf 同）。
function makeElfBytes(code) {
  const hdr = 52, phSize = 32, codeOff = hdr + phSize, total = codeOff + code.length;
  const b = Buffer.alloc(total);
  b.write('\x7fELF', 0, 'latin1'); b[4] = 1; b[5] = 1; b[6] = 1;
  b.writeUInt16LE(2, 16); b.writeUInt16LE(3, 18); b.writeUInt32LE(1, 20);
  b.writeUInt32LE(0x10000 + codeOff, 24); b.writeUInt32LE(hdr, 28);
  b.writeUInt16LE(hdr, 40); b.writeUInt16LE(phSize, 42); b.writeUInt16LE(1, 44);
  b.writeUInt32LE(1, hdr); b.writeUInt32LE(0, hdr + 4); b.writeUInt32LE(0x10000, hdr + 8); b.writeUInt32LE(0x10000, hdr + 12);
  b.writeUInt32LE(total, hdr + 16); b.writeUInt32LE(total, hdr + 20); b.writeUInt32LE(5, hdr + 24); b.writeUInt32LE(0x1000, hdr + 28);
  Buffer.from(code).copy(b, codeOff);
  return new Uint8Array(b);
}
// 字串放在程式最後面；字串位址要先算出來，所以組兩遍（每個呼叫的長度固定，第一遍的長度就是第二遍的長度）。
const PATH_STR = Buffer.from('files/hello.txt\0', 'latin1');
function buildSyscallProgram(strAddr) {
  const calls = [
    [20],                                  // getpid → 4242
    [54, 0, 0x5401, 0],                    // ioctl(0, TCGETS) → -ENOTTY
    [54, 7, 0, 0],                         // ioctl(7, …) → -EBADF
    [162, 0x20000],                        // nanosleep（0 秒）→ 0
    [78, 0x20000, 0],                      // gettimeofday → 0
    [122, 0x20100],                        // uname → 0
    [999],                                 // 未支援 → -ENOSYS
    [192, 0, 4096, 3, 0x22, -1],           // mmap2（匿名；ebp＝offset＝0）→ 0x400000
    [91, 0x400000, 4096],                  // munmap → 0
    [5, strAddr, 0],                       // open("files/hello.txt") → 3
    [108, 3, 0x20200],                     // fstat(3) → 0
    [19, 3, 0, 2],                         // lseek(3, 0, SEEK_END) → 24（hello.txt 的大小）
    [19, 3, 0, 0],                         // lseek(3, 0, SEEK_SET) → 0
    [3, 3, 0x20400, 5],                    // read(3, buf, 5) → 5
    [6, 3],                                // close(3) → 0
    [6, 9],                                // close(9) → -EBADF
    [106, strAddr, 0x20200],               // stat("files/hello.txt") → 0
    [183, 0x20300, 64],                    // getcwd → 3（"/w\0"）
    [4, 1, 0x20400, 5],                    // write(1, buf, 5) → 5
    [4, 1, 0x20000, 0],                    // write(1, _, 0) → 0
    [20],                                  // getpid → 4242
  ];
  let code = [];
  for (const c of calls) code = code.concat(callBytes(c));
  code = code.concat([0xb8, 1, 0, 0, 0], [0xbb, 0, 0, 0, 0], [0xcd, 0x80]);   // exit(0)
  return code;
}
// mmap 的匿名配置為 top-down（VMA 區間表），上限 MMAP_TOP（0xFF000000；堆疊在其上方，同原生的 mmap_base 位於堆疊之下）：第一頁 = 0xFF000000 − 0x1000 = 0xFEFFF000。
const SYS_EXPECT = [4242, -25, -9, 0, 0, 0, -38, 0xfefff000, 0, 3, 0, 24, 0, 5, 0, -9, 0, 3, 5, 0, 4242];
const codeLen = buildSyscallProgram(0).length;
const strAddr = 0x10000 + 84 + codeLen;   // 84 = 52（ELF 表頭）+ 32（程式表頭）
const sysCode = buildSyscallProgram(strAddr).concat(Array.from(PATH_STR));
const sysElf = makeElfBytes(sysCode);
for (const jit of [false, true]) {
  const label = 'syscall-table' + (jit ? ' [jit]' : ' [interp]');
  const r = runElf(sysElf, { jit, threshold: 2, maxInstructions: MAX_INSTR, cwd: CWD, fs: memFs() });
  assert.strictEqual(r.error, null, label + ': ' + r.error);
  assert.strictEqual(r.exitCode, 0, label + ': exit code');
  const rets = r.log.filter((e) => e.nr !== 1).map((e) => e.ret);   // 不算最後的 exit
  assert.deepStrictEqual(rets, SYS_EXPECT, label + ': return values');
  assert.strictEqual(Buffer.from(r.stdout).toString('latin1'), 'alpha', label + ': write(1) bytes come from the read buffer');
  ok++;
}
console.log('samples_fs syscall table: ' + SYS_EXPECT.length + ' calls checked on interp and jit');
