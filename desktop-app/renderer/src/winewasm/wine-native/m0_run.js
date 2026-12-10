// M0：只靠 ntdll 的 PE console 程式（m0_console.c，mingw i686 -nostdlib）在 x86 直譯器上執行，
// 系統呼叫經 ntdll 的 syscall 存根 → 陷阱（int 0x2e）→ wasm32 Unix 側骨架（unix_skel.c）。
// 用法：node m0_run.js [--native]（--native 另外在 WSL 原生 Wine 執行同一個 exe 並比對輸出）
// 需要：WSL（Ubuntu-22.04）與 i686-w64-mingw32 工具、ai-temp 內的 yowasp-clang 套件（見 YOWASP_BUNDLE）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { execFileSync } = require('child_process');
const X = require('../x86_subset.js');
const { loadImage } = require('./pe_load.js');

const HERE = __dirname;
const REPO = path.resolve(HERE, '../../../../..');
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
const WSL = 'Ubuntu-22.04';
const WSL_WORK = '/home/user/wine-m0';
const NTDLL_WSL = '/home/user/wine-mingw-cfg/dlls/ntdll/i386-windows/ntdll.dll';
const WINE_NATIVE = '/home/user/wine-install/bin/wine';

// 客體佈局（M0 的固定位址）
const NTDLL_BASE = 0x01000000, EXE_IMAGE_BASE = 0x00400000;
const TEB = 0x00300000, PEB = 0x00310000, PARAMS = 0x00320000, TRAP = 0x00330000;
const STACK_TOP = 0x00280000, MEM_BYTES = 0x02000000;
const STDOUT_HANDLE = 0x1234;
const SYSCALL_SLOT_RVA = 0xcd50;   // ntdll 的 ___wine_syscall：ff 25 <slot>（jmp *slot），RVA 0xcd50（7bc0cd50）；M0 的硬寫，之後改為匯出查詢
const SYS_NtWriteFile = 0xf1, SYS_NtTerminateProcess = 0xdc;
const STATUS_SUCCESS = 0, STATUS_INVALID_HANDLE = 0xC0000008;

const toWsl = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => '/mnt/' + d.toLowerCase());
const wsl = (cmd) => execFileSync('wsl', ['-d', WSL, '--', 'bash', '-c', cmd], { stdio: 'pipe', maxBuffer: 64 << 20 });

async function buildSkel() {
  const { runClang, runLLVM } = await import(pathToFileURL(BUNDLE).href);
  const src = fs.readFileSync(path.join(HERE, 'unix_skel.c'), 'utf8');
  const o = await runClang(['clang', '--target=wasm32', '-O1', '-nostdlib', '-ffreestanding', '-c', 'unix_skel.c', '-o', 'unix_skel.o'], { 'unix_skel.c': src });
  const w = await runLLVM(['wasm-ld', '--no-entry', '--export=nt_write_file', '--export=nt_terminate_process', '--export=wbuf_ptr',
    '--export-memory', '--allow-undefined', 'unix_skel.o', '-o', 'unix_skel.wasm'], { 'unix_skel.o': o['unix_skel.o'] });
  return w['unix_skel.wasm'];
}

function buildExe() {
  const dir = toWsl(path.join(os.tmpdir(), 'm0'));
  wsl(`mkdir -p ${WSL_WORK} && cd ${WSL_WORK} && ` +
      `i686-w64-mingw32-dlltool -d '${toWsl(path.join(HERE, 'ntdll_imports.def'))}' -l libntdll_imp.a && ` +
      `i686-w64-mingw32-gcc -O1 -nostdlib -ffreestanding -Wl,-e,_start -o m0.exe '${toWsl(path.join(HERE, 'm0_console.c'))}' libntdll_imp.a && ` +
      `mkdir -p '${dir}' && cp m0.exe '${dir}/m0.exe' && cp ${NTDLL_WSL} '${dir}/ntdll.dll'`);
  return { exe: fs.readFileSync(path.join(os.tmpdir(), 'm0', 'm0.exe')), ntdll: fs.readFileSync(path.join(os.tmpdir(), 'm0', 'ntdll.dll')) };
}

async function runEmulator(skelBytes, exeBuf, ntdllBuf) {
  const stdout = [];
  let exitCode = null;
  let skel = null;
  const imports = {
    env: {
      host_write: (p, n) => stdout.push(Buffer.from(new Uint8Array(skel.exports.memory.buffer, p, n))),
      host_exit: (code) => { exitCode = code >>> 0; },
    },
  };
  const { instance } = await WebAssembly.instantiate(skelBytes, imports);
  skel = instance;

  const onInt = (vec, c) => {
    if (vec !== 0x2e) throw new Error('M0：未預期的中斷 ' + vec.toString(16));
    const S = c.S, dv = c.dv;
    const esp = S[4] >>> 0;
    const arg = (i) => dv.getUint32(esp + 8 + 4 * i, true);   // 存根：call *edx 之後，參數在 esp+8（返回位址兩個）
    const num = S[0] >>> 0;
    if (num === SYS_NtWriteFile) {
      const handle = arg(0), iosb = arg(4), buf = arg(5), len = arg(6);
      let status;
      if (handle !== STDOUT_HANDLE) status = STATUS_INVALID_HANDLE;
      else {
        const n = Math.min(len, 65536);   // 與 unix_skel.c 的 wbuf 大小一致
        new Uint8Array(skel.exports.memory.buffer, skel.exports.wbuf_ptr(), n).set(new Uint8Array(c.buf, buf, n));
        status = skel.exports.nt_write_file(handle, n);
      }
      if (iosb) { dv.setUint32(iosb, status, true); dv.setUint32(iosb + 4, status === STATUS_SUCCESS ? len : 0, true); }
      S[0] = status | 0;
      return TRAP + 2;   // 陷阱之後的 ret
    }
    if (num === SYS_NtTerminateProcess) {
      skel.exports.nt_terminate_process(arg(1));
      return X.HALT;     // 行程結束：執行停在返回哨兵
    }
    throw new Error('M0：未實作的系統呼叫 0x' + num.toString(16));
  };

  const cpu = new X.X86Cpu({ memBytes: MEM_BYTES, onInt });
  const ntdll = loadImage(cpu, ntdllBuf, NTDLL_BASE, {});
  const exe = loadImage(cpu, exeBuf, EXE_IMAGE_BASE, { 'ntdll.dll': ntdll });

  // 系統呼叫陷阱：ntdll 的存根 jmp *slot，slot 指向 TRAP（int 0x2e; ret）
  const slotAddr = cpu.dv.getUint32(ntdll.base + SYSCALL_SLOT_RVA + 2, true);
  if (cpu.dv.getUint8(ntdll.base + SYSCALL_SLOT_RVA) !== 0xff || cpu.dv.getUint8(ntdll.base + SYSCALL_SLOT_RVA + 1) !== 0x25)
    throw new Error('M0：ntdll 的 SYSCALL_SLOT_RVA 不是 jmp *mem');
  cpu.dv.setUint32(slotAddr, TRAP, true);
  new Uint8Array(cpu.buf, TRAP, 3).set([0xcd, 0x2e, 0xc3]);

  // TEB／PEB／RTL_USER_PROCESS_PARAMETERS（只放 M0 用到的欄位）
  cpu.dv.setUint32(TEB + 0x30, PEB, true);
  cpu.dv.setUint32(PEB + 0x10, PARAMS, true);
  cpu.dv.setUint32(PARAMS + 0x1c, STDOUT_HANDLE, true);
  cpu.S[20] = TEB;   // FS 基底（SLOT_FSBASE）

  cpu.S[4] = STACK_TOP;
  cpu.S[4] -= 4; cpu.dv.setUint32(cpu.S[4], X.HALT, true);
  cpu.run(exe.entry);
  return { stdout: Buffer.concat(stdout).toString('latin1'), exitCode, slotAddr: slotAddr.toString(16) };
}

async function main() {
  const skelBytes = await buildSkel();
  const { exe, ntdll } = buildExe();
  const r = await runEmulator(skelBytes, exe, ntdll);
  console.log('emulator stdout: ' + JSON.stringify(r.stdout) + ' exit ' + r.exitCode + ' (slot ' + r.slotAddr + ')');
  const expected = 'M0: hello from PE ntdll via the wasm unix side\n';
  if (r.stdout !== expected) throw new Error('M0：輸出不符，期望 ' + JSON.stringify(expected));
  if (r.exitCode !== 0) throw new Error('M0：結束碼不是 0');
  console.log('M0 ok: PE ntdll.dll + wasm32 unix skeleton, stdout and exit code match');
  if (process.argv.includes('--native')) {
    const nat = execFileSync('wsl', ['-d', WSL, '--', 'bash', '-c', `${WINE_NATIVE} ${WSL_WORK}/m0.exe 2>/dev/null`], { maxBuffer: 1 << 20 }).toString('latin1');
    console.log('native wine stdout: ' + JSON.stringify(nat));
    if (nat !== r.stdout) throw new Error('M0：與原生 Wine 的輸出不同');
    console.log('M0 native compare ok');
  }
}

main().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
