// M0／M1：只靠 ntdll 的 PE console 程式（m0_console.c，mingw i686 -nostdlib）在 x86 直譯器上執行。
// 系統呼叫：ntdll 的 Nt 存根（號碼與分派點從存根推出，見 nt_table.js）→ 分派點 jmp *slot → 陷阱（int 0x2e）→
// 依號碼查表，呼叫 wasm32 Unix 側（unix_skel.c）。PE 側與 Unix 側共用同一塊線性記憶體（不複製）。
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
const { deriveSyscalls } = require('./nt_table.js');

const HERE = __dirname;
const REPO = path.resolve(HERE, '../../../../..');
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
const WSL = 'Ubuntu-22.04';
const WSL_WORK = '/home/user/wine-m0';
const NTDLL_WSL = '/home/user/wine-mingw-cfg/dlls/ntdll/i386-windows/ntdll.dll';
const WINE_NATIVE = '/home/user/wine-install/bin/wine';
const WINE_ENV = 'WINEPREFIX=/home/user/.m0prefix WINEDEBUG=-all';

// 客體佈局（固定位址）
const NTDLL_BASE = 0x01000000, EXE_IMAGE_BASE = 0x00400000;
const TEB = 0x00300000, PEB = 0x00310000, PARAMS = 0x00320000, TRAP = 0x00330000;
const STACK_TOP = 0x00280000, STACK_LOW = 0x00200000, MEM_BYTES = 0x02000000;
const STDOUT_HANDLE = 0x1234;
const STATUS_SUCCESS = 0, STATUS_INVALID_HANDLE = 0xC0000008;

const toWsl = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => '/mnt/' + d.toLowerCase());
const wsl = (cmd) => execFileSync('wsl', ['-d', WSL, '--', 'bash', '-c', cmd], { stdio: 'pipe', maxBuffer: 64 << 20 });

async function buildSkel() {
  const { runClang, runLLVM } = await import(pathToFileURL(BUNDLE).href);
  const src = fs.readFileSync(path.join(HERE, 'unix_skel.c'), 'utf8');
  const o = await runClang(['clang', '--target=wasm32', '-O1', '-nostdlib', '-ffreestanding', '-c', 'unix_skel.c', '-o', 'unix_skel.o'], { 'unix_skel.c': src });
  const w = await runLLVM(['wasm-ld', '--no-entry', '--export=nt_write_file', '--export=nt_terminate_process',
    '--import-memory', '--allow-undefined', 'unix_skel.o', '-o', 'unix_skel.wasm'], { 'unix_skel.o': o['unix_skel.o'] });
  return w['unix_skel.wasm'];
}

function buildExe() {
  const dir = toWsl(path.join(os.tmpdir(), 'm0'));
  // -k：匯入名不帶 stdcall 修飾（@N）；原生 Wine 的 loader 不剝 @N（見 PLAN §9）
  wsl(`mkdir -p ${WSL_WORK} && cd ${WSL_WORK} && ` +
      `i686-w64-mingw32-dlltool -k -d '${toWsl(path.join(HERE, 'ntdll_imports.def'))}' -l libntdll_imp.a && ` +
      `i686-w64-mingw32-gcc -O1 -nostdlib -ffreestanding -Wl,-e,_start -o m0.exe '${toWsl(path.join(HERE, 'm0_console.c'))}' libntdll_imp.a && ` +
      `mkdir -p '${dir}' && cp m0.exe '${dir}/m0.exe' && cp ${NTDLL_WSL} '${dir}/ntdll.dll'`);
  return { exe: fs.readFileSync(path.join(os.tmpdir(), 'm0', 'm0.exe')), ntdll: fs.readFileSync(path.join(os.tmpdir(), 'm0', 'ntdll.dll')) };
}

async function runEmulator(skelBytes, exeBuf, ntdllBuf) {
  const memory = new WebAssembly.Memory({ initial: MEM_BYTES / 65536, maximum: MEM_BYTES / 65536 });
  const stdout = [];
  let exitCode = null;
  const bytesAt = (p, n) => {
    if (p + n > memory.buffer.byteLength) throw new Error('客體指標越界：' + p.toString(16) + '+' + n);
    return new Uint8Array(memory.buffer, p, n);
  };
  const { instance: skel } = await WebAssembly.instantiate(skelBytes, {
    env: {
      memory,
      host_write: (p, n) => stdout.push(Buffer.from(bytesAt(p, n))),
      host_exit: (code) => { exitCode = code >>> 0; },
    },
  });

  let cpu = null, sys = null;
  // 系統呼叫處理器：名稱 → (參數取得函式) → 回傳 { status } 或 { halt }
  const HANDLERS = {
    NtWriteFile: (arg) => {
      const handle = arg(0), iosb = arg(4), buf = arg(5), len = arg(6);
      const status = handle === STDOUT_HANDLE ? skel.exports.nt_write_file(handle, buf, len) : STATUS_INVALID_HANDLE;
      if (iosb) { cpu.dv.setUint32(iosb, status, true); cpu.dv.setUint32(iosb + 4, status === STATUS_SUCCESS ? len : 0, true); }
      return { status };
    },
    NtTerminateProcess: (arg) => {
      skel.exports.nt_terminate_process(arg(1));
      return { halt: true };
    },
  };
  const onInt = (vec, c) => {
    if (vec !== 0x2e) throw new Error('未預期的中斷 ' + vec.toString(16));
    const esp = c.S[4] >>> 0;
    const arg = (i) => c.dv.getUint32(esp + 8 + 4 * i, true);   // 存根：call *edx 之後，參數在 esp+8
    const num = c.S[0] >>> 0;
    const name = sys.byNum.get(num);
    const h = name && HANDLERS[name];
    if (!h) throw new Error('未實作的系統呼叫 ' + (name || '?') + '（號碼 0x' + num.toString(16) + '）');
    const r = h(arg);
    if (r.halt) return X.HALT;      // 行程結束：執行停在返回哨兵
    c.S[0] = r.status | 0;
    return TRAP + 2;                // 陷阱之後的 ret
  };

  cpu = new X.X86Cpu({ memory, memBytes: MEM_BYTES, onInt });
  const ntdll = loadImage(cpu, ntdllBuf, NTDLL_BASE, {});
  const exe = loadImage(cpu, exeBuf, EXE_IMAGE_BASE, { 'ntdll.dll': ntdll });

  sys = deriveSyscalls(cpu, ntdll);
  cpu.dv.setUint32(sys.slot, TRAP, true);
  new Uint8Array(cpu.buf, TRAP, 3).set([0xcd, 0x2e, 0xc3]);

  // TEB／PEB／RTL_USER_PROCESS_PARAMETERS（只放已用到的欄位）
  cpu.dv.setUint32(TEB + 0x04, STACK_TOP, true);     // StackBase
  cpu.dv.setUint32(TEB + 0x08, STACK_LOW, true);     // StackLimit
  cpu.dv.setUint32(TEB + 0x18, TEB, true);           // Self
  cpu.dv.setUint32(TEB + 0x20, 0x1000, true);        // ClientId.UniqueProcess
  cpu.dv.setUint32(TEB + 0x24, 0x1004, true);        // ClientId.UniqueThread
  cpu.dv.setUint32(TEB + 0x30, PEB, true);
  cpu.dv.setUint32(PEB + 0x10, PARAMS, true);
  cpu.dv.setUint32(PARAMS + 0x1c, STDOUT_HANDLE, true);
  cpu.S[20] = TEB;   // FS 基底（SLOT_FSBASE）

  cpu.S[4] = STACK_TOP - 4; cpu.dv.setUint32(cpu.S[4], X.HALT, true);
  cpu.run(exe.entry);
  return { stdout: Buffer.concat(stdout).toString('latin1'), exitCode, syscalls: sys.byName };
}

async function main() {
  const skelBytes = await buildSkel();
  const { exe, ntdll } = buildExe();
  const r = await runEmulator(skelBytes, exe, ntdll);
  console.log('emulator stdout: ' + JSON.stringify(r.stdout) + ' exit ' + r.exitCode + ' (derived ' + Object.keys(r.syscalls).length + ' Nt stubs)');
  const expected = 'M0: hello from PE ntdll via the wasm unix side\n';
  if (r.stdout !== expected) throw new Error('輸出不符，期望 ' + JSON.stringify(expected));
  if (r.exitCode !== 0) throw new Error('結束碼不是 0');
  console.log('M1 ok: PE ntdll.dll + shared memory + table-driven syscalls; stdout and exit code match');
  if (process.argv.includes('--native')) {
    const nat = execFileSync('wsl', ['-d', WSL, '--', 'bash', '-c', `${WINE_ENV} ${WINE_NATIVE} ${WSL_WORK}/m0.exe`], { maxBuffer: 1 << 20 }).toString('latin1');
    console.log('native wine stdout: ' + JSON.stringify(nat));
    if (nat !== r.stdout) throw new Error('與原生 Wine 的輸出不同');
    console.log('native compare ok');
  }
}

main().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
