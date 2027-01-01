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
const { createSliceCut } = require('./slice_cut.js');
const { allocGuard, commitJsRange, freeJsReserved, pickJsBase, addLiveRange, removeLiveRange } = require('./alloc_guard.js');
const { createSpinState, observeSpin } = require('./coop_spin.js');   // busy-spin 偵測＋等待合成
const { createAuxManager, auxTopOffset } = require('./aux_worker.js');   // aux worker 骨架（pending/喚醒表、wsrv current 分離、存檔 quiesce）
const { UnixHost } = require('./unix_host.js');
const { makeSystem32Overlay, makeNlsOverlay, makeFontOverlay } = require('./host_overlay.js');
const NT_ARGC = require('./nt_syscalls.json');   // 系統呼叫名 → 參數個數（ntsyscalls.h）
const UNIX_SYSCALLS = {   // 系統呼叫名 → 參數個數（Unix 側實作）
  NtOpenFile: 6, NtQueryVolumeInformationFile: 5, NtOpenKey: 3, NtQuerySystemInformation: 4,
  NtQueryInformationToken: 5, NtCreateKey: 7, NtClose: 1,
  NtQueryValueKey: 6, NtQueryInformationProcess: 5,
  NtQueryVirtualMemory: 6, NtFsControlFile: 10,
  NtInitializeNlsFiles: 3, NtCreateSection: 7, NtMapViewOfSection: 10, NtProtectVirtualMemory: 5, NtQueryDefaultLocale: 2, NtGetNlsSectionPtr: 5, NtQuerySection: 5, NtOpenKeyEx: 4, NtQueryAttributesFile: 2, NtUnmapViewOfSection: 2, NtWow64IsProcessorFeaturePresent: 1, NtQueryInformationThread: 5, NtGetNextThread: 6, NtQuerySystemTime: 1, NtWriteFile: 9, NtTerminateProcess: 2, NtSetValueKey: 6, NtQuerySystemTime: 1, NtCreateFile: 11, NtAllocateVirtualMemory: 6,
};   // Unix 側（unix_min.wasm）：NtOpenFile 等經此執行
const { loadImage } = require('./pe_load.js');
const { ldrModules, describeAddr, exportsOf } = require('./guest_debug.js');
const { traceFromEnv } = require('./trace.js');
const { deriveSyscalls } = require('./nt_table.js');

const HERE = __dirname;
const REPO = path.resolve(HERE, '../../../../..');
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
const HE = require('./host_env.js');   // Windows 走 WSL、Linux 直接本機；路徑可用環境變數覆寫（見 host_env.js）
const WSL_WORK = HE.WORK;
const NTDLL_WSL = HE.BUILD + '/dlls/ntdll/i386-windows/ntdll.dll';
const WINE_NATIVE = HE.INSTALL + '/bin/wine';
const WINE_ENV = 'WINEPREFIX=' + HE.PREFIX + ' WINEDEBUG=' + (process.env.WINEDEBUG || '-all') + '';

// 客體佈局（固定位址）
const NTDLL_BASE = 0x01000000, EXE_IMAGE_BASE = 0x00400000;
const TEB = 0x00300000, PEB = 0x00310000, PARAMS = 0x00320000, TRAP = 0x00330000;
const UCALL = TRAP + 0x10;   // PE→Unix 呼叫陷阱：int 0x2f; ret 12（見 unixCall）
// MEM_BYTES：客體線性記憶體。原生 32 位元 Wine 的 KUSER_SHARED_DATA 固定在 0x7ffe0000（virtual_map_user_shared_data 會映射它），
// 所以記憶體必須涵蓋該位址；x86_subset 的狀態區與快取區位於記憶體頂端（protBase/stateBase/cacheBase 由 memBytes 推導），故頂端留 4 MiB。
// wasm 線性記憶體惰性提交（Node 實測 2 GiB 配置後 RSS 約 34 MB）。
const STACK_TOP = 0x00280000, STACK_LOW = 0x00200000, MEM_BYTES = 0x80400000;
// M1：CONTEXT 放在執行緒堆疊的頂端：_signal_start_thread 會清零 (CTX 頁取整) − 0xf0000 起的 0xf0000 位元組（即新堆疊），
// 因此 CTX 必須位於 TEB（0x300000）之前、且 CTX−0xf0000 之後不與 TEB／PEB／PARAMS／TRAP 重疊（原為 0x380000，清零範圍
// 0x290000..0x380000 把 TEB.Peb 清成 0；見 HANDOFF §2.3）。
const CTX = 0x002f0000, LDR = 0x003a0000;
const ALLOC_BASE = 0x01400000;               // ntdll 之後的空閒區（NtAllocateVirtualMemory 的配置起點）
const STDOUT_HANDLE = 0x1234;
const STATUS_SUCCESS = 0, STATUS_INVALID_HANDLE = 0xC0000008;

const toWsl = HE.toShellPath;
const wsl = (cmd) => HE.sh(cmd);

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
  if (process.env.M1_EXE) fs.copyFileSync(process.env.M1_EXE, path.join(os.tmpdir(), 'm0', path.basename(process.env.M1_EXE)));   // M1_EXE：改跑別的 exe（例：hello.exe）；放進同一覆蓋層目錄
  return { exe: fs.readFileSync(path.join(os.tmpdir(), 'm0', 'm0.exe')), ntdll: fs.readFileSync(path.join(os.tmpdir(), 'm0', 'ntdll.dll')) };
}

// 從 PE 的 COFF 符號表找出符號的 RVA（ntdll 的私有符號如 ___wine_unix_call_dispatcher 不在匯出表中）
function coffRva(buf, name) {
  const pe = buf.readUInt32LE(0x3c);
  const nsec = buf.readUInt16LE(pe + 6), symOff = buf.readUInt32LE(pe + 12), nsym = buf.readUInt32LE(pe + 16);
  const secTab = pe + 24 + buf.readUInt16LE(pe + 20);
  const strTab = symOff + nsym * 18;
  const cstr = (p) => { let e = p; while (buf[e]) e++; return buf.toString('latin1', p, e); };
  for (let i = 0; i < nsym;) {
    const s = symOff + i * 18;
    const nm = buf.readUInt32LE(s) === 0 ? cstr(strTab + buf.readUInt32LE(s + 4)) : buf.toString('latin1', s, s + 8).replace(/\0.*$/, '');
    const value = buf.readUInt32LE(s + 8), secNo = buf.readInt16LE(s + 12), aux = buf[s + 17];
    if (nm === name && secNo > 0 && secNo <= nsec) return buf.readUInt32LE(secTab + (secNo - 1) * 40 + 12) + value;
    i += 1 + aux;
  }
  throw new Error('PE 符號未找到：' + name);
}

// 讓出事件迴圈用 MessageChannel：瀏覽器的巢狀 setTimeout(0) 最少 4 毫秒，每 30 毫秒讓一次等於白等約一成時間。
// 只送一則訊息時，剛到期的計時器排在它後面，常常整片輪不到（10 毫秒間隔 3 秒只觸發 71 次，舊法 140 次以上），
// 所以讓兩跳（第二跳之前到期的計時器先跑），並把讓出間隔縮到 20 毫秒（sliceMs）。
// useMc=false（WINE_YIELD_MC=0）改回 setTimeout＋30 毫秒。測試：tools/yield_loop_test。函式要能獨立執行（測試取它的原始碼丟進工作執行緒）。
function makeYielder(useMc, hops = 2, sliceMs = 20) {
  let ch = null, done = null, left = 0;
  if (!useMc || typeof MessageChannel !== 'function') return { sliceMs: 30, yield: () => new Promise((res) => setTimeout(res, 0)), close() {} };
  return {
    sliceMs,
    yield: () => new Promise((res) => {
      if (!ch) { ch = new MessageChannel(); ch.port1.onmessage = () => { if (--left > 0) { ch.port2.postMessage(0); return; } const f = done; done = null; if (f) f(); }; }
      done = res; left = hops; ch.port2.postMessage(0);
    }),
    close() { if (ch) { ch.port1.close(); ch.port2.close(); ch = null; } },
  };
}

// opts（網頁／桌面 Worker 的執行器用；命令列工具不傳）：
//   init     是否啟動 Unix 側（預設讀 M1_INIT）；real 是否走真映射流程（預設 init && REAL_EXE≠0）
//   overlays 覆蓋層陣列（預設：開發機的 Wine 安裝樹）；exeName 主程式在 /work 下的檔名；args 命令列（不含 argv[0]）
//   onStdout／onStderr(Uint8Array) 客體寫 fd 1／2 時即時回呼（串流輸出）
async function runEmulator(skelBytes, exeBuf, ntdllBuf, opts = {}) {
  if (globalThis.__winePhase) globalThis.__winePhase('emuStart');   // 啟動分段量測 hook（sampler 設定；正式版未設定時為 no-op，§2.104）
  const INIT = opts.init !== undefined ? opts.init : !!process.env.M1_INIT;
  // 音訊 worker 搬移地基：WINE_AUDIO_WORKER=1 且 SAB 可用時 guest RAM shared，aux worker 可共用；否則舊路徑
  let audioWorkerShared = process.env.WINE_AUDIO_WORKER === '1' && typeof SharedArrayBuffer !== 'undefined';
  let memory;
  try {
    memory = new WebAssembly.Memory(audioWorkerShared
      ? { initial: MEM_BYTES / 65536, maximum: MEM_BYTES / 65536, shared: true }
      : { initial: MEM_BYTES / 65536, maximum: MEM_BYTES / 65536 });
  } catch (e) {   // SAB 存在但 shared 配置失敗（未 cross-origin isolated／上限）時退回舊路徑，不讓整場死在配置
    if (!audioWorkerShared) throw e;
    audioWorkerShared = false;
    console.log('[wine] shared guest RAM 配置失敗，退回非 shared：' + e.message);
    memory = new WebAssembly.Memory({ initial: MEM_BYTES / 65536, maximum: MEM_BYTES / 65536 });
  }
  globalThis.__wineGuestMemory = memory; globalThis.__wineAudioWorkerShared = audioWorkerShared;
  const stdout = [];
  let exitCode = null;
  const bytesAt = (p, n) => {
    if (p + n > memory.buffer.byteLength) throw new Error('客體指標越界：' + p.toString(16) + '+' + n);
    return new Uint8Array(memory.buffer, p, n);
  };
  const skel = skelBytes ? (await WebAssembly.instantiate(skelBytes, {
    env: {
      memory,
      host_write: (p, n) => stdout.push(Buffer.from(bytesAt(p, n))),
      host_exit: (code) => { exitCode = code >>> 0; },
    },
  })).instance : null;   // 舊路徑（REAL 以外）才需要；網頁版不帶

  let cpu = null, sys = null;
  // 宿主加速：user32 _create_alpha_bitmap 內層迴圈（x86_subset.js installAlphaLoop；opts.accel 或 M1_ACCEL=1 才開）。
  // user32 的基址只在執行期才知道（由 PEB 模組表 ldrModules 取得），所以在每次 PE→Unix 呼叫時檢查一次：找到 user32 就試登記，之後不再檢查。
  // 指紋不符就不登記（不報錯，照常直譯）。狀態：0＝待找，1＝已試，2＝關閉。
  let alphaState = (opts.accel !== undefined ? !!opts.accel : !!process.env.M1_ACCEL) ? 0 : 2;
  // §2.283 CRT f64 加速：floor/ceil/fabs 的實作在 msvcrt/ucrtbase（與 ntdll 同一份 Wine 靜態碼、指紋相同），
  // 只登記 ntdll 攔不到遊戲實際呼叫（WinQuake hits=0 實測）。模組基址執行期才知道，比照 alpha_loop 在
  // PE→Unix 呼叫時掃模組表登記（每 64 次掃一次，兩模組都登記或掃滿 512 次後停）。
  const crtAccelDone = new Set();
  let crtAccelScans = 0, crtAccelTick = 0;
  function tryCrtAccel() {
    if (alphaState === 2 || cpu === null || crtAccelScans >= 512) return;
    if ((++crtAccelTick & 63) !== 0 && crtAccelScans > 0) return;
    crtAccelScans++;
    for (const m of ldrModules(cpu)) {
      if ((m.name !== 'msvcrt.dll' && m.name !== 'ucrtbase.dll') || crtAccelDone.has(m.base)) continue;
      const exports = {};
      for (const x of exportsOf(cpu, m.base)) if (x.name === 'floor' || x.name === 'ceil' || x.name === 'fabs') exports[x.name] = (m.base + x.rva) >>> 0;
      if (!Object.keys(exports).length) continue;
      crtAccelDone.add(m.base);
      const acc = X.installAccel(cpu, { base: m.base, sizeOfImage: m.size, exports }, ['floor', 'ceil', 'fabs']);
      console.log('ACCEL CRT 登記 ' + m.name + ' 基址 0x' + (m.base >>> 0).toString(16) + ' map=' + acc.map.size + ' 略過 ' + JSON.stringify(acc.stats.skipped));
    }
    if (crtAccelDone.size >= 2) crtAccelScans = 512;
  }
  // lstrcmpiA／lstrcmpA 快速路徑（預設開；WINE_STRCMP_ACCEL=0 關）：kernelbase 載入後登記一次。
  let strcmpDone = (opts.env && opts.env.WINE_STRCMP_ACCEL === '0') || process.env.WINE_STRCMP_ACCEL === '0', strcmpTick = 0;
  function tryStrcmpAccel() {
    if (strcmpDone || cpu === null || (strcmpTick++ & 63) !== 0) return;
    const m = ldrModules(cpu).find((x) => x.name === 'kernelbase.dll');
    if (!m) return;
    const exps = exportsOf(cpu, m.base);
    strcmpDone = true;
    for (const name of ['lstrcmpiA', 'lstrcmpA']) {
      const e = exps.find((x) => x.name === name);
      console.log('ACCEL ' + name + ' ' + (e ? '\u767b\u8a18 0x' + ((m.base + e.rva) >>> 0).toString(16) : '\u627e\u4e0d\u5230\u532f\u51fa'));
      if (e) X.installStringCompare(cpu, (m.base + e.rva) >>> 0, name);
    }
  }
  function tryAlphaLoop() {
    if (alphaState !== 0 || cpu === null) return;
    const u = ldrModules(cpu).find((m) => m.name === 'user32.dll');
    if (!u) return;
    alphaState = 1;
    const acc = X.installAlphaLoop(cpu, u.base);
    console.log(acc ? 'ACCEL alpha_loop 登記（user32 基址 0x' + (u.base >>> 0).toString(16) + '）' : 'ACCEL alpha_loop 指紋不符，未登記');
  }
  let dbgOverlays = [];          // 差分除錯器：M1_INIT 的覆蓋層（修補 API 用）
  const tsink = opts.trace !== undefined ? opts.trace : traceFromEnv();  // 差分除錯器：TRACE_OUT=路徑 時寫入軌跡（nt+／nt-／srv，見 trace.js）
  let nextAlloc = ALLOC_BASE;   // 配置區（NtAllocateVirtualMemory 用）
  let jsNextAlloc = 0x60000000; // JS 承接區：避開 unix 配置/DLL/heap 區，避免覆寫既有資料（notepad 文字消失嫌疑）
  globalThis.__jsReserved = []; // 每場重置：上一場的 JS reserve 表若殘留，本場 commit 會誤攔截 unix 已重用的位址並清零活資料
  // 非模組活區（unix NtAllocate/NtMapView 成功登記，free/unmap 移除）：mappedRanges 只含模組時，
  // trap/高位址首次 commit 仍會清掉 heap segment/section 等活資料（alloc 三洞之二）。
  const liveRanges = [];
  globalThis.__liveRanges = liveRanges;
  // mappedRanges 永遠傳給 allocGuard/commitJsRange：模組（ldrModules）＋非模組活區＋固定活區。
  // base=0 reserve 也要傳，JS 承接選址才避得開已映射區、不 bump 進 win32u/system 區（洞三）。
  const mappedRanges = () => {
    const fixed = [
      { base: 0, size: 0x10000 },                              // null 頁/低位址保留
      { base: STACK_LOW, size: STACK_TOP - STACK_LOW },        // 主執行緒堆疊
      { base: CTX, size: 0x3b0000 - CTX },                     // CTX/TEB/PEB/PARAMS/TRAP/LDR
      { base: 0x7ffe0000, size: 0x1000 },                      // KUSER_SHARED_DATA
      { base: MEM_BYTES - 0x400000, size: 0x400000 },          // x86 狀態/快取頂端區
    ];
    // EXE/ntdll 固定基址：PEB_LDR 可能未列全，直接讀 PE SizeOfImage 補上
    for (const b of [EXE_IMAGE_BASE, NTDLL_BASE]) {
      try {
        if (cpu && cpu.dv.getUint16(b, true) === 0x5a4d) {
          const pe = b + cpu.dv.getUint32(b + 0x3c, true);
          const sz = cpu.dv.getUint32(pe + 0x50, true);
          if (sz) fixed.push({ base: b, size: sz });
        }
      } catch (_) {}
    }
    return [...fixed, ...(cpu ? ldrModules(cpu) : []), ...liveRanges];
  };
  const trace = [];             // 系統呼叫軌跡（名稱與呼叫者位址），錯誤時附上最後幾筆
  let lastCaller = null;        // 最後一次系統呼叫的呼叫者（客體位址）
  // 系統呼叫處理器：名稱 → (參數取得函式) → 回傳 { status } 或 { halt }
  let unix = null;              // M1_INIT：Unix 側宿主（與客體共用記憶體）
  // Unix wasm 堆疊指標保存/還原：coop yield／trap 以 JS 例外 abandon wasm frames，
  // __stack_pointer 不會自動回捲，每次 yield 漏掉該呼叫鏈的堆疊深度，累積下溢
  // （Diablo town ~18s 後 unixSP=0xfffffda0，任意 win32u 入口 OOB）。每次進 unix
  // 入口存 SP、離開（含例外）還原；巢狀 callback 依 LIFO 各還原自己的入口值。
  const withUnixSP = (fn) => {
    const sp = unix && unix.u && unix.u.__stack_pointer;
    if (!sp) return fn();
    const saved = sp.value;
    try { return fn(); } finally { if (sp.value !== saved) sp.value = saved; }
  };
  const modOf = (x) => { let b = x & ~0xffff; for (let k = 0; k < 600 && b > 0x10000; k++, b -= 0x10000) if (cpu.dv.getUint16(b, true) === 0x5a4d) { let n = ''; try { const pe = b + cpu.dv.getUint32(b + 0x3c, true), ex = b + cpu.dv.getUint32(pe + 0x78, true); n = Buffer.from(new Uint8Array(cpu.dv.buffer, b + cpu.dv.getUint32(ex + 12, true), 16)).toString('latin1').split('\0')[0]; } catch (_) {} return n + '+0x' + (x - b).toString(16); } return '?'; };
  let pendingDispatch = null;   // 例外分派器位址：目前的系統呼叫返回時改跳到它（見 callUserExceptionDispatcher）
  let cbActive = null;          // 進行中的 KeUserModeCallback（巢狀執行 PE 側的 KiUserCallbackDispatcher）
  let startThread = null;       // signal_start_thread 的參數（entry、peb、suspend、teb）：Unix 側完成行程初始化後要啟動的執行緒
  const HANDLERS = {
    // Unix 側（unix_min.wasm）實作的系統呼叫：客體指標與 Unix 側共用線性記憶體，直接以原參數呼叫同名函式。
    // 名稱與參數個數見 UNIX_SYSCALLS（須與 unix_link.js 的入口清單一致）。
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
    // NtAllocateVirtualMemory(ProcessHandle, BaseAddress*, ZeroBits, RegionSize*, AllocationType, Protect)
    // 客體記憶體是平坦的：沒有保護位元（Protect 尚未強制，見 PLAN §12）；BaseAddress 為 0 時從 ALLOC_BASE 配置（向上取整到頁）。
    NtAllocateVirtualMemory: (arg) => {
      const pBase = arg(1), pSize = arg(3), dv = cpu.dv;
      const want = dv.getUint32(pSize, true), size = Math.ceil(want / 0x1000) * 0x1000;
      let base = dv.getUint32(pBase, true);
      if (base === 0) {
        base = nextAlloc;
        if (base + size > MEM_BYTES) return { status: 0xC0000017 };   // STATUS_NO_MEMORY
        nextAlloc += size;
      }
      dv.setUint32(pBase, base, true);
      dv.setUint32(pSize, size, true);
      return { status: STATUS_SUCCESS };
    },
    // NtFreeVirtualMemory(ProcessHandle, BaseAddress*, RegionSize*, FreeType)：只把「整塊釋放」（MEM_RELEASE、位址在客體配置區
    // 0x20000000..0x40000000）交給 Unix 側 virtual.c 回收；其餘維持只回報成功。全部不回收時，反覆保留／釋放大區塊的遊戲
    // （魔法少年每次 1984 KB）幾百次後配置失敗，圖片退成單色、字框空白。全部轉交則啟動時 free_ranges 斷言失敗。
    NtFreeVirtualMemory: (arg) => {
      if (unix && arg(3) === 0x8000) {
        const base = cpu.dv.getUint32(arg(1), true);
        if (base >= 0x20000000 && base < 0x40000000) {
          const st = withUnixSP(() => unix.u.NtFreeVirtualMemory(arg(0), arg(1), arg(2), arg(3)) >>> 0);
          if (st === STATUS_SUCCESS) removeLiveRange(liveRanges, base, 0);
          return { status: st };
        }
      }
      // JS 承接區 RELEASE/DECOMMIT 由 unix 轉交層的 freeJsReserved 先攔；到這裡的 RELEASE
      // 是 unix 活區，移除追蹤（之後該址重用不再被誤判活區擋下）。DECOMMIT 保留 reserve 追蹤。
      try { if (arg(3) & 0x8000) removeLiveRange(liveRanges, cpu.dv.getUint32(arg(1), true), 0); } catch (_) {}
      return { status: STATUS_SUCCESS };
    },
    // NtContinue(CONTEXT*, TestAlert)：把 CONTEXT 裝回暫存器並跳到 Eip（i386 CONTEXT 偏移：Edi 9c、Esi a0、Ebx a4、Edx a8、Ecx ac、Eax b0、Ebp b4、Eip b8、Esp c4）
    // NtCallbackReturn(ret_ptr, ret_len, status)：結束巢狀的 KiUserCallbackDispatcher（見 unix.keUserCallback）
    NtCallbackReturn: (arg) => {
      if (!cbActive) return { status: 0xC0000258 };   // STATUS_NO_CALLBACK_ACTIVE
      cbActive.ret = { ptr: arg(0), len: arg(1), status: arg(2) >>> 0 };
      return { halt: true };
    },
    NtContinue: (arg) => {
      const C = arg(0), dv = cpu.dv;
      // 原生 NtContinue(ctx, TRUE) 先 NtTestAlert（server.c：select flags=3 timeout=0，檢查待處理的 APC）；之後的暫存器還原是組合語言，由這裡代替
      if (unix && arg(1) && unix.u.NtTestAlert) { const st = unix.u.NtTestAlert() >>> 0; if (st !== 0 && st !== 0x102) throw new Error('NtTestAlert 0x' + st.toString(16) + '：待處理 APC 尚未支援'); }
      cpu.S[7] = dv.getUint32(C + 0x9c, true); cpu.S[6] = dv.getUint32(C + 0xa0, true);
      cpu.S[3] = dv.getUint32(C + 0xa4, true); cpu.S[2] = dv.getUint32(C + 0xa8, true);
      cpu.S[1] = dv.getUint32(C + 0xac, true); cpu.S[0] = dv.getUint32(C + 0xb0, true);
      cpu.S[5] = dv.getUint32(C + 0xb4, true); cpu.S[4] = dv.getUint32(C + 0xc4, true);
      return { jump: dv.getUint32(C + 0xb8, true) };
    },
  };
  const cdromHandles = new Set();   // 虛擬光碟 handle 追蹤（HANDOFF 2.124，見下方攔截）
  // Unix 側轉交：UNIX_SYSCALLS 的每個名稱以客體參數呼叫 unix 側同名函式（回傳 NTSTATUS）
  for (const [name, argc] of Object.entries(UNIX_SYSCALLS)) {
    // 同名的 PE 側桩（M0 的位元組配置器）保留為未啟動 Unix 側時的備援；M1_INIT 起一律走 unix（virtual.c 的配置器，與原生相同）。
    const legacy = HANDLERS[name];
    HANDLERS[name] = (arg) => {
      if (!unix && legacy) return legacy(arg);
      if (!unix) return { status: 0xC0000002 };   // STATUS_NOT_IMPLEMENTED：未啟動 Unix 側
      // 部分 DLL 的 Unix 側尚未連進 unix_min.wasm，其 DllMain 在 MemoryWineUnixFuncs(1000) 查詢失敗時
      // 直接回 FALSE（bcrypt 則容忍），使匯入它們的程式（如 Notepad++）以 0xc0000142 結束：
      //   crypt32（gnutls 根憑證列舉）、ws2_32（Unix socket）。
      // 過渡做法：只對名單內的模組回 SUCCESS＋handle 0；之後的 unix call 走 unixCall 的 handle 0 路徑回
      // STATUS_NOT_SUPPORTED（兩者 DllMain 都忽略 process_attach 結果；crypt32 enum_root_certs 失敗＝
      // 無系統根憑證、ws2_32 socket 失敗＝無網路，皆與缺對應 Unix 支援的原生 Wine 行為相同）。
      // 正途是把這些 unixlib 連進 unix_min（比照 unix_probe.js 的 win32u.so 特例），屆時移除此攔截。
      if (name === 'NtQueryVirtualMemory' && arg(2) === 1000) {
        const mod = ldrModules(cpu).find((m) => m.base === (arg(1) >>> 0));
        if (mod && (mod.name === 'crypt32.dll' || mod.name === 'ws2_32.dll')) {
          cpu.dv.setUint32(arg(3), 0, true); cpu.dv.setUint32(arg(3) + 4, 0, true);
          if (process.env.UNIX_TRACE) console.log('UNIXSTUB ' + mod.name + ' MemoryWineUnixFuncs -> handle 0');
          return { status: STATUS_SUCCESS };
        }
      }
      const args = [];
      for (let i = 0; i < argc; i++) args.push(arg(i));
      // 虛擬光碟身分（HANDOFF 2.124）：unix 側 get_device_info 是 stub（fixme:file:
      // get_device_info not properly supported），GetDriveType 對所有磁碟都回 FIXED、
      // GetVolumeInformation 失敗。宿主攔截：追蹤開到虛擬光碟的 handle，
      // NtQueryVolumeInformationFile 對該 handle 回 CD-ROM device type／label／CDFS。
      // 正途是 unix_min 重建時在 file.c 依 dosdevice 判斷，屆時移除此攔截。
      const cdPlan = globalThis.__faVirtualCdrom;
      let cdromOpenName = null;
      if (cdPlan && (name === 'NtCreateFile' || name === 'NtOpenFile')) {
        try {
          const oa = arg(2) >>> 0, np = cpu.dv.getUint32(oa + 8, true);
          const nl = cpu.dv.getUint16(np, true), nb = cpu.dv.getUint32(np + 4, true);
          cdromOpenName = Buffer.from(new Uint8Array(memory.buffer, nb, nl)).toString('utf16le');
        } catch (e) { cdromOpenName = null; }
      }
      // 裝置路徑 \\.\D:（NT 名 \??\D:，無尾斜線，mcicda MCICDA_Open 用）：
      // unix 側 dosdevice symlink 本身開不起來（ENOENT），D:\ 則可。宿主暫時把
      // UNICODE_STRING 補上尾斜線再呼叫、事後還原（HANDOFF 2.126）；正途是
      // unix_min 重建時 file.c 處理 volume device open，屆時移除。
      let cdDevFix = null;
      if (cdPlan && cdromOpenName !== null &&
          (cdromOpenName.toUpperCase() === '\\??\\' + cdPlan.drive[0].toUpperCase() + ':' ||
           cdromOpenName.toUpperCase() === '\\DOSDEVICES\\' + cdPlan.drive[0].toUpperCase() + ':')) {
        try {
          const oa = arg(2) >>> 0, np = cpu.dv.getUint32(oa + 8, true);
          const nl = cpu.dv.getUint16(np, true), maxl = cpu.dv.getUint16(np + 2, true);
          const nb = cpu.dv.getUint32(np + 4, true);
          if (maxl >= nl + 2) {
            cpu.dv.setUint16(nb + nl, 0x5c, true);          // '\'
            cpu.dv.setUint16(np, nl + 2, true);
            cdDevFix = { np, nl };
            // mcicda 以 flags=0 開裝置；改成目錄路徑後需 backup intent 才開得了目錄
            // （NtCreateFile arg8=CreateOptions，FILE_OPEN_FOR_BACKUP_INTENT=0x4000；
            // 只改本地 args 陣列，不動客體 stack）
            if (name === 'NtCreateFile' && args.length > 8) args[8] = ((args[8] | 0x4001) & ~0x40) >>> 0; // +FILE_DIRECTORY_FILE, -FILE_NON_DIRECTORY_FILE
            // NtOpenFile argc=6，openOptions 在 args[5]；無 backup intent 開目錄回 0xc00000ba
            if (name === 'NtOpenFile' && args.length > 5) args[5] = ((args[5] | 0x4001) & ~0x40) >>> 0;
            if (process.env.CDDBG) console.log('CDDBG devpath fix', JSON.stringify(cdromOpenName), '-> root');
          } else if (process.env.CDDBG) console.log('CDDBG devpath skip maxl', maxl, 'nl', nl, JSON.stringify(cdromOpenName));
        } catch (e) { cdDevFix = null; }
      }
      // 一般位址（含 base=0 由系統挑）的「只保留」照常交給 Wine：由 JS 自己發位址時 Wine 不知道那塊區域，之後查詢／設保護就出錯
      //（Diablo II 啟動即當）。Wine 端真的丟例外時，下面的攔截降級仍會接手。
      if (name === 'NtAllocateVirtualMemory' && !((arg(4) & 0x3000) === 0x2000 && (cpu.dv.getUint32(arg(1) >>> 0, true) >>> 0) < 0x60000000)) {
        try {
          const dv = cpu.dv, pBase = arg(1) >>> 0, pSize = arg(3) >>> 0;
          const wantBase = dv.getUint32(pBase, true);
          const g = allocGuard({ base: wantBase, size: dv.getUint32(pSize, true), type: arg(4) >>> 0, protect: arg(5) >>> 0, memBytes: MEM_BYTES, nextAlloc: jsNextAlloc, jsFloor: 0x60000000, jsReserved: globalThis.__jsReserved || (globalThis.__jsReserved = []), mappedRanges: mappedRanges() });
          if (g.action === 'error') return { status: g.status };
          if (g.action === 'js') {
            dv.setUint32(pBase, g.base, true); dv.setUint32(pSize, g.size, true); jsNextAlloc = (!wantBase && g.reserve) ? g.nextAlloc : Math.max(jsNextAlloc, g.nextAlloc); // base=0 選址可能 wrap 回空洞，nextAlloc 跟著走不保留高水位
            // 只清零新 commit 的頁（zeroRanges）：重複 commit 已 commit 區不清零，否則抹掉 heap/活資料
            for (const [zb, zs] of g.zeroRanges || []) new Uint8Array(memory.buffer, zb, Math.min(zs, MEM_BYTES - zb)).fill(0);
            if (g.reserve) globalThis.__jsReserved.push({ base: g.base, size: g.size, committed: g.committed || [] });
            return { status: 0 };
          }
        } catch (e) { return { status: 0xC000000D }; }
      }
      if (name === 'NtFreeVirtualMemory') {
        // JS 承接區的 RELEASE/DECOMMIT 在宿主結清，不進 unix（unix 不知道這段 reserve）；
        // RELEASE 後移除追蹤，unix 日後重用該址的配置不再被誤攔截清零
        try {
          const fb = cpu.dv.getUint32(arg(1) >>> 0, true);
          if (freeJsReserved(globalThis.__jsReserved || [], fb, cpu.dv.getUint32(arg(2) >>> 0, true), arg(3) >>> 0)) return { status: 0 };
        } catch (e) { /* 落回 unix 路徑 */ }
      }
      let st;
      try { st = unix.u[name](...args) >>> 0; }
      catch (e) {   // NtTerminateProcess：unix 側在伺服端 terminate_process 之後呼叫 exit(code)（libc 墊片以例外表示）：行程結束
        const m = /^exit\((-?\d+)\)$/.exec(String(e && e.message));
        if (!m && (name === 'NtAllocateVirtualMemory' || name === 'NtMapViewOfSection' || name === 'NtProtectVirtualMemory' || name === 'NtFreeVirtualMemory')) {
          // virtual.c create_view assert/unreachable trap 不可殺行程（天地劫魔法 bug、
          // 踩地雷最佳成績對話框、notepad 皆同源）：平坦記憶體 JS 承接或回錯誤碼，程式繼續。
          console.log('[wine] ' + name + ' unix trap 已攔截降級：' + String(e && e.message) + ' args=' + args.map((v) => '0x' + (v >>> 0).toString(16)).join(' '));
          if (name === 'NtAllocateVirtualMemory') {
            try {
              const dv2 = cpu.dv, pB = arg(1) >>> 0, pS = arg(3) >>> 0;
              const want2 = dv2.getUint32(pS, true) >>> 0;
              const size2 = Math.max(0x1000, Math.ceil(want2 / 0x1000) * 0x1000);
              const type2 = arg(4) >>> 0;
              let base2 = dv2.getUint32(pB, true) >>> 0;
              const wasBase0 = !base2;
              if (wasBase0) {
                // JS 承接選址避開已映射區（模組＋非模組活區＋JS reserve）、不越 0x70000000；
                // nextAlloc 已 bump 到高位址時 wrap 回 0x60000000 空洞，不逼近 win32u（洞三）
                base2 = pickJsBase(jsNextAlloc, size2, globalThis.__jsReserved || [], mappedRanges(), MEM_BYTES, 0x60000000);
                if (base2 === null) return { status: 0xC0000017 }; // STATUS_NO_MEMORY：不盲配活區
              }
              if (base2 + size2 > MEM_BYTES) return { status: 0xC0000017 };
              const cbase = base2 & ~0xfff;
              const csize = Math.ceil((base2 - cbase + size2) / 0x1000) * 0x1000;
              // 同 allocGuard 語意：只清零確定新 commit 頁。首次 commit 撞活映射回 CONFLICTING
              // 不清零（洞一）；commit-only 所有權不確定不清零。base=0 新配區視為新 reserve。
              const zero2 = commitJsRange(globalThis.__jsReserved || (globalThis.__jsReserved = []), cbase, csize, !!(type2 & 0x1000), { mappedRanges: mappedRanges(), reserve: !!(type2 & 0x2000) || wasBase0 });
              if (zero2 === null) return { status: 0xC0000018 }; // STATUS_CONFLICTING_ADDRESSES
              dv2.setUint32(pB, base2, true); dv2.setUint32(pS, size2, true);
              if (wasBase0) jsNextAlloc = base2 + size2;
              for (const [zb, zs] of zero2) new Uint8Array(memory.buffer, zb, Math.min(zs, MEM_BYTES - zb)).fill(0);
              return { status: 0 };
            } catch (_) { return { status: 0xC000000D }; }
          }
          return { status: name === 'NtFreeVirtualMemory' ? 0 : 0xC000000D };
        }
        if (!m) throw e;
        exitCode = +m[1] >>> 0;
        return { halt: true };
      }
      if (cdDevFix) { try { cpu.dv.setUint16(cdDevFix.np, cdDevFix.nl, true); } catch (e) {}
        if (process.env.CDDBG) console.log('CDDBG devpath st 0x' + st.toString(16), name, args.map(v=>'0x'+(v>>>0).toString(16)).join(' ')); }
      if (cdPlan && cdromOpenName !== null && st === STATUS_SUCCESS) {
        const drv = cdPlan.drive[0];
        const up = cdromOpenName.toUpperCase();
        const isCd = up.startsWith('\\??\\' + drv + ':') || up.startsWith('\\DOSDEVICES\\' + drv + ':');
        if (process.env.CDDBG) console.log('CDDBG open', JSON.stringify(cdromOpenName), 'st', st.toString(16));
        if (isCd) { try { cdromHandles.add(cpu.dv.getUint32(arg(0), true) >>> 0); } catch (e) {} }
      }
      if (cdPlan && name === 'NtClose' && cdromHandles.has(arg(0) >>> 0)) cdromHandles.delete(arg(0) >>> 0);
      if (cdPlan && name === 'NtQueryVolumeInformationFile' && process.env.CDDBG) console.log('CDDBG query handle', (arg(0)>>>0).toString(16), 'cls', arg(4), 'len', arg(3) >>> 0, 'tracked', [...cdromHandles].map(h=>h.toString(16)).join(','));
      if (cdPlan && name === 'NtQueryVolumeInformationFile' && cdromHandles.has(arg(0) >>> 0)) {
        const iosb = arg(1) >>> 0, buf = arg(2) >>> 0, len = arg(3) >>> 0, cls = arg(4) >>> 0;
        const dv = cpu.dv;
        const putIosb = (info) => { if (iosb) { dv.setUint32(iosb, 0, true); dv.setUint32(iosb + 4, info, true); } };
        if (cls === 4 && len >= 8) {           // FileFsDeviceInformation
          dv.setUint32(buf, 3, true);          // FILE_DEVICE_CD_ROM_FILE_SYSTEM
          dv.setUint32(buf + 4, 0x22, true);  // FILE_READ_ONLY_DEVICE(2) | FILE_DEVICE_IS_MOUNTED(0x20)
          putIosb(8); st = STATUS_SUCCESS;
          if (process.env.CDDBG) console.log('CDDBG deviceinfo buf', buf.toString(16), 'len', len, 'type', dv.getUint32(buf, true), 'chars', dv.getUint32(buf + 4, true).toString(16));
        } else if (cls === 1 && len >= 24) {   // FileFsVolumeInformation
          const label = Buffer.from(cdPlan.volumeId || '', 'utf16le');
          dv.setUint32(buf, 0, true); dv.setUint32(buf + 4, 0, true);       // CreationTime
          dv.setUint32(buf + 8, 0x1234abcd, true);                          // VolumeSerialNumber
          dv.setUint32(buf + 12, label.length, true);                       // VolumeLabelLength
          dv.setUint8(buf + 16, 0);                                         // SupportsObjects
          new Uint8Array(memory.buffer).set(label.subarray(0, Math.max(0, len - 18)), buf + 18);  // VolumeLabel offset 18 (WCHAR alignment after BOOLEAN)
          putIosb(18 + label.length); st = STATUS_SUCCESS;
          if (process.env.CDDBG) console.log('CDDBG volumeinfo label', JSON.stringify(cdPlan.volumeId || ''), 'len', len);
        } else if (cls === 5 && len >= 12) {   // FileFsAttributeInformation
          const fsn = Buffer.from('CDFS', 'utf16le');
          dv.setUint32(buf, 0x00000001, true);  // FILE_CASE_SENSITIVE_SEARCH（唯讀光碟不宣稱寫入屬性）
          dv.setUint32(buf + 4, 255, true);      // MaximumComponentNameLength
          dv.setUint32(buf + 8, fsn.length, true);
          new Uint8Array(memory.buffer).set(fsn.subarray(0, Math.max(0, len - 12)), buf + 12);
          putIosb(12 + fsn.length); st = STATUS_SUCCESS;
          if (process.env.CDDBG) console.log('CDDBG attrinfo fs CDFS len', len);
        } else if (process.env.CDDBG) console.log('CDDBG query miss cls', cls, 'len', len);
      }
      if (process.env.UNIX_TRACE && (name === 'NtOpenFile' || name === 'NtOpenKey')) { const oa = args[2] >>> 0; const np = memory.buffer.byteLength ? new DataView(memory.buffer).getUint32(oa + 8, true) : 0; const nl = new DataView(memory.buffer).getUint16(np, true); const nb = new DataView(memory.buffer).getUint32(np + 4, true); console.log('UNIXNAME', name, Buffer.from(new Uint8Array(memory.buffer, nb, nl)).toString('utf16le')); }
      // 非模組活區追蹤：unix 配置/映射成功登記，之後 trap/高位址 commit 才擋得住清零活資料
      if (st === STATUS_SUCCESS) {
        try {
          if (name === 'NtAllocateVirtualMemory') addLiveRange(liveRanges, cpu.dv.getUint32(arg(1) >>> 0, true), cpu.dv.getUint32(arg(3) >>> 0, true));
          else if (name === 'NtMapViewOfSection') addLiveRange(liveRanges, cpu.dv.getUint32(arg(2) >>> 0, true), cpu.dv.getUint32(arg(6) >>> 0, true));
          else if (name === 'NtUnmapViewOfSection') removeLiveRange(liveRanges, arg(1) >>> 0, 0);
          else if (name === 'NtFreeVirtualMemory' && (arg(3) & 0x8000)) removeLiveRange(liveRanges, cpu.dv.getUint32(arg(1) >>> 0, true), 0);
        } catch (_) {}
      }
      if (process.env.UNIX_TRACE) console.log('UNIX', name, args.map((v) => '0x' + (v >>> 0).toString(16)).join(' '), '->', '0x' + st.toString(16));
      return { status: st };
    };
  }
  // PE → Unix 呼叫（__wine_unix_call_dispatcher，stdcall：handle、code、args）。code 對應 unixlib.h 的 enum ntdll_unix_funcs，
  // 實作為 unix/loader.c 的 unix_call_funcs[code]（即 unixcall_<name>）。只接已連結的 code；其他 code 直接報錯（不做寬鬆處理）。
  let ntdllUnixHandle = 0;
  const UNIX_CALL_NAMES = ['load_so_dll', 'unwind_builtin_dll', 'wine_dbg_write', 'wine_server_call',
    'wine_server_fd_to_handle', 'wine_server_handle_to_fd', 'wine_spawnvp', 'system_time_precise'];
  const unixCall = (c) => {
    if (alphaState === 0) tryAlphaLoop();
    tryCrtAccel();   // §2.283
    const esp = c.S[4] >>> 0;
    // stdcall：[esp]＝返回位址；第 1 個參數 handle 是 UINT64（unixlib_handle_t，占 esp+4..esp+12）；code 在 esp+12，args 在 esp+16
    const code = c.dv.getUint32(esp + 12, true) >>> 0;
    const argsP = c.dv.getUint32(esp + 16, true) >>> 0;   // args 結構（客體位址）
    if (!unix) throw new Error('unix 呼叫 code ' + code + '：Unix 側尚未啟動');
    // handle（unixlib_handle_t）就是該 Unix 函式庫的 unixlib_entry_t 表位址（ntdll 的 unix_call_funcs、win32u 的 __wine_unix_call_funcs…）：
    // 依 code 取表項（wasm32 的函式指標＝間接函式表索引），經匯出的 __indirect_function_table 呼叫
    const handle = c.dv.getUint32(esp + 4, true) >>> 0;
    const fidx = handle ? c.dv.getUint32(handle + 4 * code, true) >>> 0 : 0;
    // handle 0＝這個 Unix 函式庫載入失敗（unix_host.js 的 dlopen 存根回 0，與原生在缺少該 .so 時 dlopen 回 NULL 相同）。
    // 原生沒有該函式庫時（winspool 無 CUPS：dlls/winspool.drv/cups.c 的 #else 分支）的狀態碼：
    //   process_attach(0)、enum_printers(1)、get_ppd(3) → STATUS_NOT_SUPPORTED；get_default_page_size(2) → STATUS_NOT_IMPLEMENTED。
    // 直接回同一個狀態碼（不做萬用的 0 回傳）；DllMain 忽略 process_attach 的結果，與原生一樣。
    if (!handle) {
      const st0 = code === 2 ? 0xC0000002 : 0xC00000BB;
      if (process.env.UNIX_TRACE) console.log('UNIXCALL handle0 code', code, '->', '0x' + st0.toString(16));
      c.S[0] = st0 | 0;
      return UCALL + 2;
    }
    const tbl = unix.u.__indirect_function_table;
    const fn = fidx && tbl && tbl.get(fidx);
    if (!fn) throw new Error('未實作的 unix 呼叫：handle 0x' + handle.toString(16) + ' code ' + code);
    const name = handle === ntdllUnixHandle ? (UNIX_CALL_NAMES[code] || 'code' + code) : 'h' + handle.toString(16) + ':' + code;
    const wm = () => process.env.WATCH ? Buffer.from(new Uint8Array(memory.buffer, +process.env.WATCH, 16)).toString('hex') : '';
    const w0 = wm();
    const st = withUnixSP(() => fn(argsP)) >>> 0;
    if (process.env.WATCH && wm() !== w0) console.log('WATCHUNIXCALL', 'handle 0x' + handle.toString(16), 'code', code, w0, '->', wm());
    if (process.env.UNIX_TRACE) console.log('UNIXCALL', name, 'args 0x' + argsP.toString(16), '->', '0x' + st.toString(16));
    c.S[0] = st | 0;
    return UCALL + 2;   // 陷阱之後的 ret 16（stdcall：handle 8 + code 4 + args 4）
  };
  // §2.174 host 快取：NtUserGetProp(0x112e) 結果快取（hwnd+prop 名/atom 為鍵，含
  // LastError 重放）；set/remove_window_property、destroy/create_window request 時
  // 由 unix_host dispatch 經 __winePropCacheClear 全清（138 次/50 秒級，重填便宜），
  // 語意與逐次問 wineserver 相同。WINE_NO_PROP_CACHE=1 關閉（A/B）。
  const propCache = new Map();
  // §2.247 GetProp hit 快速路徑：§2.174 快取 hit 仍走完整 onInt（coop 快照配置、
  // handler 查找、trace），83-87k 次/46 秒、約 5us/次。onInt 頂部直接命中回值+
  // LastError 重放（GetProp 不阻塞，coop 快照重播不需要，同 peek/cursor 模式）；
  // atom 形狀加 last-entry memo（hwnd+atom 完全決定鍵，命中前以 propCache.get
  // 驗證未被 clear/覆寫）。WINE_PROP_FAST=0 回舊路徑 A/B；WINE_NO_PROP_CACHE 全關。
  const propFast = process.env.WINE_PROP_FAST !== '0';
  let propMemo = null;   // {hwnd, atom, key, hit}
  const hostStats = { propHit: 0, propMiss: 0, propClear: 0, peekN: 0, peekTrue: 0, peekFlags: {}, peekRealN: 0, peekCacheHit: 0, peekFastHit: 0, callOne: {}, cursorReal: 0, cursorHit: 0, propFastHit: 0, msgCall: {}, setEvent: {} , peekRealMs: 0, peekReflushMs: 0, stretchN: 0, stretchMs: 0, guiFlushN: 0, guiFlushMs: 0, getDcTrapGuard: 0, presentTrapGuard: {} };   // §2.281 trap sub-timing: peek real-call vs reflush, StretchDIBits, gui flush consumer
  // §2.244 PeekMessage false 快取（env WINE_PEEK_CACHE_MS，預設 4（§2.249）、設 0 關閉）：Diablo 選單/town 以 ~900/s 輪詢
  // NtUserPeekMessage（41k 次僅 328 true、host 約 47us/次＝1.96 秒/46 秒跑），spin 偷 coop slice。
  // 同參數（msg/hwnd/filter/flags）的 false 結果在窗內直接回 0 不進 unix win32u；窗滿必真查，
  // 輸入/timer/paint 最多延遲一個窗（量測窗 1ms）。true 結果不快取、參數不同不命中。
  const peekCacheMs = process.env.WINE_PEEK_CACHE_MS === undefined ? 4 : +process.env.WINE_PEEK_CACHE_MS;   // §2.249：1->4ms，A/B/A poll +7%（真查 4.0k->1.4k/46 秒），輸入延遲上限 4ms << 幀 57-70ms
  let peekCacheArgs = null, peekCacheUntil = 0;
  const peekFast = process.env.WINE_PEEK_FAST !== '0';
  // §2.246 GetCursorPos 快取：NtUserCallOneParam(param=POINT*, code=7) 是 Diablo poll
  // 每圈第三個 trap（58.6k/46 秒、約 10.6us/次進 unix win32u）。同 peek 模式：真查結果
  // (x,y,status) 在窗內（env WINE_CURSOR_CACHE_MS，預設 4（§2.249）、設 0 關閉）直接寫回 POINT*
  // 不進 unix；游標移動最多延遲一個窗。參數不同（code!=7 或 param=0）不命中。
  const cursorCacheMs = process.env.WINE_CURSOR_CACHE_MS === undefined ? 4 : +process.env.WINE_CURSOR_CACHE_MS;   // §2.249 同 peek 窗
  let cursorCache = null, cursorCacheUntil = 0;   // §2.245 hit 提前返回（跳 coop 快照/trace/handler 查找），WINE_PEEK_FAST=0 回舊路徑 A/B
  globalThis.__wineHostStats = hostStats;
  // §2.201 pacing 儀器化（env WINE_PACE_TRACE，預設關）：主執行緒 syscall 逐秒直方圖
  // （name/號碼＋caller），每秒結束印 top 8 與 KUSER TickCount（0xf00320），
  // 回答 §2.200 guest pacing 自旋期間主執行緒每秒在呼叫什麼、tick 是否前進。
  const pace = { sec: -1, counts: new Map(), t0: Date.now() };
  const paceFlush = () => {
    if (pace.sec < 0 || !pace.counts.size) return;
    const top = [...pace.counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([k, n]) => k + 'x' + n).join(' ');
    let tick = -1; try { tick = cpu.dv.getUint32(0xf00320, true); } catch (_) {}
    console.log('PACETRACE sec=' + pace.sec + ' tick=' + tick + ' ' + top);
    pace.counts.clear();
  };
  globalThis.__winePropCacheClear = () => { propCache.clear(); hostStats.propClear++; };
  const w32uHandlers = new Map();
  // §2.718 native screen: host calls NtUserChangeDisplaySettings (0x10d7, captured r717) once,
  // before guest window creation, so the desktop/main surface is native guiScreen size instead
  // of 1024x768 + stretch/convert (r719/r720 A/B: convert/stretch per-frame cost down both pairs).
  // §2.721 default ON (drawing acceleration default, winecfg-adjustable): resolution order is
  // env WINE_NATIVE_SCREEN (explicit, '0'/'off' disables) > opts.nativeScreen (true=createwindow,
  // false/'off' disables, string passthrough; winecfg/host knob) > 'createwindow' when opts.screen
  // is set. No screen and no knob = off, as before.
  const nativeScreenMode = process.env.WINE_NATIVE_SCREEN !== undefined ? process.env.WINE_NATIVE_SCREEN
    : opts.nativeScreen !== undefined ? (opts.nativeScreen === true ? 'createwindow' : opts.nativeScreen)
    : (opts.screen ? 'createwindow' : null);
  let nativeScreenDone = false, coopState = null, auxManager = null;   // auxManager 只在 WINE_AUDIO_WORKER=1 且宿主注入 opts.auxSpawn 時建立
  let lastYield = 0;   // 主迴圈上次讓出（並推進伺服端時間）的時間；放在這裡是因為存檔要帶著它，否則讀檔後時鐘倒退，伺服端時間會停一段
  const maybeNativeScreen = (num, c) => {
    if (nativeScreenDone) return;
    const mode = nativeScreenMode;
    if (!mode || mode === '0' || mode === 'off' || mode === false || !unix) return;
    if (mode === 'createwindow' ? num !== 0x10bd : (num >>> 12) !== 1) return;
    nativeScreenDone = true;
    try {
      const scr = (unix.ctx && unix.ctx.guiScreen) || opts.screen;
      if (!scr) { console.log('NATIVESCREEN no guiScreen'); return; }
      const ent = unix.u.KeServiceDescriptorTable.value + 16;
      const funcs = c.dv.getUint32(ent, true), limit = c.dv.getUint32(ent + 8, true);
      if (!funcs || 0xd7 >= limit) { console.log('NATIVESCREEN no service table funcs=0x' + funcs.toString(16) + ' limit=' + limit); return; }
      const fn = unix.u.__indirect_function_table.get(c.dv.getUint32(funcs + 4 * 0xd7, true));
      const base = TRAP + 0x400, nameP = base + 0x40, dm = base + 0x100;
      new Uint8Array(memory.buffer, base, 0x400).fill(0);
      const dev = '\\\\.\\DISPLAY1';
      for (let i = 0; i < dev.length; i++) c.dv.setUint16(nameP + 2 * i, dev.charCodeAt(i), true);
      c.dv.setUint16(base, dev.length * 2, true);
      c.dv.setUint16(base + 2, (dev.length + 1) * 2, true);
      c.dv.setUint32(base + 4, nameP, true);
      c.dv.setUint16(dm + 68, 220, true);                    // dmSize = sizeof(DEVMODEW)
      c.dv.setUint32(dm + 72, 0x00040000 | 0x00080000 | 0x00100000, true);  // dmFields BITSPERPEL|PELSWIDTH|PELSHEIGHT
      c.dv.setUint32(dm + 168, 32, true);                    // dmBitsPerPel
      c.dv.setUint32(dm + 172, scr[0], true);                // dmPelsWidth
      c.dv.setUint32(dm + 176, scr[1], true);                // dmPelsHeight
      const st = withUnixSP(() => fn(base, dm, 0, 0, 0)) >>> 0;
      console.log('NATIVESCREEN mode=' + mode + ' at=0x' + num.toString(16) + ' ' + scr[0] + 'x' + scr[1] + ' ret=' + st);
    } catch (e) { console.log('NATIVESCREEN fail ' + (e && e.message)); }
  };
   // num -> {funcs, h}（服務表 funcs 指標變了才重建）
  let sliceCut = null;   // 主迴圈的切片停點（slice_cut.js），只有即時執行才建
  const onInt = (vec, c) => {
    if (sliceCut !== null && cbActive === null && !globalThis.__wineCoopRunning && sliceCut.sys()) {   // 額度（狀態區第 14 格）歸零：這次系統呼叫一返回就結束切片；負值是別人寫的停止要求，不蓋掉
      const f = Atomics.load(c.S, 14); if (f > 0) Atomics.compareExchange(c.S, 14, f, 0);
    }
    // §2.245 peek 快取 hit 快速路徑：窗內同參數直接回 0，跳過 coop 快照配置、trace 字串、
    // handler 查找與 guiReflush（真查每窗至少一次，reflush 節流 300ms 不受影響）。
    if (propFast && vec === 0x2e && (c.S[0] >>> 0) === 0x112e && !process.env.WINE_NO_PROP_CACHE) {
      const espP = c.S[4] >>> 0;
      const hwndP = c.dv.getUint32(espP + 8, true) >>> 0, strP2 = c.dv.getUint32(espP + 12, true) >>> 0;
      let hitP = null;
      if (strP2 < 0x10000) {
        if (propMemo && propMemo.hwnd === hwndP && propMemo.atom === strP2 && propCache.get(propMemo.key) === propMemo.hit) hitP = propMemo.hit;
        else { const keyP = hwndP + '|#' + strP2; hitP = propCache.get(keyP) || null; if (hitP) propMemo = { hwnd: hwndP, atom: strP2, key: keyP, hit: hitP }; }
      } else {
        let str2 = '', keyP = null;
        for (let i = 0; i < 256; i++) { const ch = c.dv.getUint16(strP2 + 2 * i, true); if (!ch) { keyP = hwndP + '|' + str2; break; } str2 += String.fromCharCode(ch); }
        if (keyP !== null) hitP = propCache.get(keyP) || null;
      }
      if (hitP) {
        hostStats.propHit++; hostStats.propFastHit++;
        const tebP = c.S[20] >>> 0; if (tebP) { try { c.dv.setUint32(tebP + 0x34, hitP.le, true); } catch (_) {} }
        c.S[0] = hitP.val | 0;
        return TRAP + 2;
      }
    }
    if (vec === 0x2e && cursorCacheMs > 0 && cursorCache && (c.S[0] >>> 0) === 0x10d4 && performance.now() < cursorCacheUntil) {
      const esp1 = c.S[4] >>> 0;
      const param = c.dv.getUint32(esp1 + 8, true) >>> 0;
      if (param && (c.dv.getUint32(esp1 + 12, true) >>> 0) === 7) {
        c.dv.setInt32(param, cursorCache.x, true); c.dv.setInt32(param + 4, cursorCache.y, true);
        hostStats.cursorHit++;
        c.S[0] = cursorCache.status | 0;
        return TRAP + 2;
      }
    }
    if (peekFast && vec === 0x2e && peekCacheMs > 0 && peekCacheArgs && (c.S[0] >>> 0) === 0x1157 && performance.now() < peekCacheUntil) {
      const esp0 = c.S[4] >>> 0;
      if ((c.dv.getUint32(esp0 + 8, true) >>> 0) === peekCacheArgs[0] && (c.dv.getUint32(esp0 + 12, true) >>> 0) === peekCacheArgs[1] &&
          (c.dv.getUint32(esp0 + 16, true) >>> 0) === peekCacheArgs[2] && (c.dv.getUint32(esp0 + 20, true) >>> 0) === peekCacheArgs[3] &&
          ((c.dv.getUint32(esp0 + 24, true) >>> 0) & ~3) === (peekCacheArgs[4] & ~3)) {   /* §2.278 false 結果與 PM_REMOVE/PM_NOYIELD 無關，QS 位仍比對 */
        hostStats.peekN++; hostStats.peekCacheHit++; hostStats.peekFastHit++;
        c.S[0] = 0;
        return TRAP + 2;
      }
    }
    // §2.163 協作式執行緒 yield 快照：阻塞等待逾時讓出時，排程器以此狀態重播同一個 syscall trap
    if (globalThis.__wineCoopRunning) globalThis.__coopTrap = { S: Int32Array.from(c.S), eip: vec === 0x2f ? UCALL : TRAP };
    if (vec === 0x2f) return unixCall(c);
    if (!strcmpDone) tryStrcmpAccel();
    if (vec !== 0x2e) throw new Error('未預期的中斷 ' + vec.toString(16));
    if (process.env.WATCH) { const wa = +process.env.WATCH, cur = Buffer.from(new Uint8Array(memory.buffer, wa, 16)).toString('hex'); if (cur !== globalThis.__watchPrev) { console.log('WATCH', '0x' + (c.S[0] >>> 0).toString(16), sys.byNum.get(c.S[0] >>> 0), 'prev:', globalThis.__lastName, cur); globalThis.__watchPrev = cur; } }
    const esp = c.S[4] >>> 0;
    const arg = (i) => c.dv.getUint32(esp + 8 + 4 * i, true);   // 存根：call *edx 之後，參數在 esp+8
    const num = c.S[0] >>> 0;
    if (num === 0x10d4 && process.env.WINE_CALLONE_TRACE) { const k = 'p' + (arg(0) >>> 0).toString(16) + '/c' + (arg(1) >>> 0) + '@' + (c.dv.getUint32(esp + 4, true) >>> 0).toString(16); hostStats.callOne[k] = (hostStats.callOne[k] || 0) + 1; }
    if (process.env.WINE_SHAPE_TRACE && num === 0x114e) { const k = 'hwnd' + (arg(0) >>> 0).toString(16) + '/msg' + (arg(1) >>> 0).toString(16) + '/type' + (arg(5) >>> 0) + '@' + (c.dv.getUint32(esp + 4, true) >>> 0).toString(16); hostStats.msgCall[k] = (hostStats.msgCall[k] || 0) + 1; }
    if (process.env.WINE_SHAPE_TRACE && num === 0xc0) { const k = 'h' + (arg(0) >>> 0).toString(16) + '@' + (c.dv.getUint32(esp + 4, true) >>> 0).toString(16); hostStats.setEvent[k] = (hostStats.setEvent[k] || 0) + 1; }
    const name = sys.byNum.get(num);
    const caller = c.dv.getUint32(esp + 4, true);   // 存根的返回位址（呼叫 Nt 存根的地方）：出錯的客體指令在這裡
    lastCaller = caller;
    globalThis.__lastName = name || ('0x' + num.toString(16));
    if (globalThis.__wineCoopRunning && globalThis.__coopTrap) { globalThis.__coopTrap.name = globalThis.__lastName; globalThis.__coopTrap.caller = caller; }
    if (!globalThis.__wineCoopRunning) globalThis.__mainLastSys = (name || num) + ' caller=' + caller.toString(16) + ' esp=' + esp.toString(16);
    if (process.env.WINE_PACE_TRACE && !globalThis.__wineCoopRunning) {
      const sec = Math.floor((Date.now() - pace.t0) / 1000);
      if (sec !== pace.sec) { paceFlush(); pace.sec = sec; }
      const k = (name || ('0x' + num.toString(16))) + '@' + caller.toString(16);
      pace.counts.set(k, (pace.counts.get(k) || 0) + 1);
    }
    let h = name && HANDLERS[name];
    if (!h && (num >>> 12) >= 1 && unix) {   // 其他服務表（1＝win32u 的 NtUser／NtGdi）：由 Unix 側 KeAddSystemServiceTable 登記（ntdll/unix/loader.c 的 KeServiceDescriptorTable）
      const ent = unix.u.KeServiceDescriptorTable.value + 16 * ((num >>> 12) & 3);   // SYSTEM_SERVICE_TABLE { funcs*, counters*, limit, args* }（wasm32：各 4 位元組）
      const funcs = c.dv.getUint32(ent, true);
      const cached = w32uHandlers.get(num);
      if (cached && cached.funcs === funcs) h = cached.h;
      else {
        const limit = c.dv.getUint32(ent + 8, true), argt = c.dv.getUint32(ent + 12, true), id = num & 0xfff;
        if (!funcs || id >= limit) throw new Error('未登記的系統呼叫表／號碼 0x' + num.toString(16));
        const fn = unix.u.__indirect_function_table.get(c.dv.getUint32(funcs + 4 * id, true));
        const argc = new Uint8Array(memory.buffer)[argt + id] / 4;
        h = (a) => { const args = []; for (let i = 0; i < argc; i++) args.push(a(i)); if (process.env.GUIDBG) { const seen = globalThis.__w32uSeen || (globalThis.__w32uSeen = new Set()); if (!seen.has(num)) { seen.add(num); console.log('W32UFIRST 0x' + num.toString(16), 'argc', argc, args.map((v) => '0x' + (v >>> 0).toString(16)).join(' ')); } } const st = fn(...args) >>> 0; if (process.env.UNIX_TRACE) console.log('W32U 0x' + num.toString(16), args.map((v) => '0x' + (v >>> 0).toString(16)).join(' '), '->', '0x' + st.toString(16)); return { status: st }; };
        w32uHandlers.set(num, { funcs, h });
      }
    }
    if (!h && name && unix && NT_ARGC[name] !== undefined && unix.u[name]) {   // 通用轉交：unix 側有同名函式就直接呼叫（參數個數取自 ntsyscalls.h）
      const argc = NT_ARGC[name];
      h = HANDLERS[name] = (a) => { const args = []; for (let i = 0; i < argc; i++) args.push(a(i)); const st = unix.u[name](...args) >>> 0; if (process.env.UNIX_TRACE) console.log('UNIX*', name, '->', '0x' + st.toString(16)); return { status: st }; };
    }
    if (!h) throw new Error('未實作的系統呼叫 ' + (name || '?') + '（號碼 0x' + num.toString(16) + '），呼叫者 0x' + caller.toString(16));
    maybeNativeScreen(num, c);
    trace.push((name || ('sys0x' + num.toString(16))) + ' <- 0x' + caller.toString(16));
    if (process.env.MAPDBG && (name === 'NtMapViewOfSection' || name === 'NtCreateSection')) {
      const a = Array.from({ length: 10 }, (_, i) => arg(i) >>> 0);
      const deref = (ptr) => { try { return ptr ? '0x' + (c.dv.getUint32(ptr, true) >>> 0).toString(16) : 'null'; } catch (e) { return '?'; } };
      console.log('MAPDBG', name, a.map((v) => '0x' + v.toString(16)).join(' '),
        name === 'NtMapViewOfSection' ? ('*base=' + deref(a[2]) + ' *size=' + deref(a[6])) : ('*size=' + deref(a[2])),
        'caller 0x' + caller.toString(16));
    }
    if (process.env.MAPDBG && (name === 'NtCreateFile' || name === 'NtOpenFile')) {
      try {
        const attr = arg(2) >>> 0, nameP = c.dv.getUint32(attr + 8, true) >>> 0;
        const len = c.dv.getUint16(nameP, true), buf = c.dv.getUint32(nameP + 4, true) >>> 0;
        let nm = ''; for (let i = 0; i < len / 2 && i < 200; i++) nm += String.fromCharCode(c.dv.getUint16(buf + 2 * i, true));
        console.log('MAPDBG', name, nm);
      } catch (e) { console.log('MAPDBG', name, '?', e.message); }
    }   // win32u 服務表（NtUser/NtGdi）不在 byNum：以號碼標記，不要 undefined
    // 原生 relay 只記經匯入表的呼叫；ntdll 內部直接呼叫的 Nt*（呼叫者在 ntdll 映像內）不會出現，我們這端比照
    const traced = !(REAL && caller >= ntdllRange[0] && caller < ntdllRange[1]);
    if (tsink && traced) tsink.emit({ layer: 'nt+', name, args: Array.from({ length: 12 }, (_, i) => arg(i)) });
    let r = null, propKey = null;
    if (num === 0x112e && !process.env.WINE_NO_PROP_CACHE) {   // NtUserGetProp(hwnd, str/atom)
      const hwnd = arg(0) >>> 0, strP = arg(1) >>> 0;
      let key = null;
      if (strP < 0x10000) key = hwnd + '|#' + strP;
      else { let str = ''; for (let i = 0; i < 256; i++) { const ch = c.dv.getUint16(strP + 2 * i, true); if (!ch) { key = hwnd + '|' + str; break; } str += String.fromCharCode(ch); } }
      if (key !== null) {
        const hit = propCache.get(key);
        if (hit) { hostStats.propHit++; const teb = c.S[20] >>> 0; if (teb) { try { c.dv.setUint32(teb + 0x34, hit.le, true); } catch (_) {} } r = { status: hit.val }; }
        else { hostStats.propMiss++; propKey = key; }
      }
    }
    let peekCached = false;
    if (!r && num === 0x1157 && peekCacheMs > 0) {
      const a0 = arg(0) >>> 0, a1 = arg(1) >>> 0, a2 = arg(2) >>> 0, a3 = arg(3) >>> 0, a4 = arg(4) >>> 0;
      if (peekCacheArgs && a0 === peekCacheArgs[0] && a1 === peekCacheArgs[1] && a2 === peekCacheArgs[2] && a3 === peekCacheArgs[3] && (a4 & ~3) === (peekCacheArgs[4] & ~3) && performance.now() < peekCacheUntil)   /* §2.278 同上 */ { r = { status: 0 }; peekCached = true; hostStats.peekCacheHit++; }
      else peekCacheArgs = [a0, a1, a2, a3, a4];
    }
    if (!r) {
      const ht0 = (num === 0x1157 || num === 0x10bd) ? performance.now() : 0;
      try { r = withUnixSP(() => h(arg)); } catch (e) {
        // §2.339 tail OOB guard: NtUserGetDC (0x1113) can trap OOB inside
        // unix_min win32u (get_desktop_window -> NtUserGetThreadInfo) after
        // ~7s in Diablo town, killing the guest main thread silently.
        // Present callers already null-check the DC (ddraw_shim if(dc)),
        // so return NULL DC for this one syscall instead of dying; every
        // other syscall / error still throws. WINE_NO_GETDC_TRAP_GUARD=1
        // restores the old behaviour for A/B. Counted in hostStats so a
        // permanently-broken desktop structure stays visible, not hidden.
        // §2.340: the same broken desktop structure also traps on the
        // StretchDIBits path (0x10bd, measured 02:05: GetDC succeeded,
        // trap moved there). Guard only these two present-path entries;
        // Stretch return (scanlines copied) is ignored by the shim
        // except diagnostics, so 0 is safe. Per-syscall counts in
        // hostStats.presentTrapGuard keep a dead present path visible.
        // §2.341: measured 02:10 the trap moved again, to
        // NtUserGetForegroundWindow (0x1118, ddraw present path);
        // the shim null-checks the foreground HWND, so 0 is safe.
        // Guard set is now {0x1113, 0x10bd, 0x1118}; if the trap
        // keeps rotating entries the root fix stays the C-side
        // desktop-structure guard (pending WSL rebuild batch).
        // §2.342: names verified via sampler sysNames (hex-string keys):
        // 0x1165=NtUserReleaseDC (02:15 trap after Stretch was guarded),
        // 0x1068=NtGdiGetDCObject (02:22 interpreter-only arm trapped
        // there, proving the OOB is not JIT-caused). ReleaseDC BOOL and
        // GetDCObject handle returns are not depended on by the present
        // shim on the failure path, so 0 is safe. Guard set is now the
        // full measured present sequence {0x1113, 0x10bd, 0x1118,
        // 0x1165, 0x1068}; counts stay visible in presentTrapGuard.
        // §2.343: with the present sequence guarded, the trap rotated
        // to NtUserPeekMessage (0x1157, user32 present-loop caller);
        // returning FALSE (no message) is what the peek cache already
        // returns in-window, so 0 is semantically safe. If the trap
        // rotates again past this, JS guarding is life-support only
        // and the C-side desktop guard (WSL rebuild) is the fix.
        // §2.344: it did rotate, to NtUserGetProcessDpiAwarenessContext
        // (0x112c, name verified from win32u.dll export stubs; user32
        // caller after PeekMessage/ForegroundWindow were guarded).
        // Returning 0 (no DPI context) is the unaware fallback. WSL
        // rebuild still unreachable sandboxed (wsl.exe E_ACCESSDENIED
        // measured 02:35), so this stays life-support, counts visible.
        if ((num !== 0x1113 && num !== 0x10bd && num !== 0x1118 && num !== 0x1165 && num !== 0x1068 && num !== 0x1157 && num !== 0x112c) || process.env.WINE_NO_GETDC_TRAP_GUARD === '1' ||
            !/out of bounds/.test(String(e && e.message))) throw e;
        const gk = '0x' + num.toString(16);
        hostStats.presentTrapGuard[gk] = (hostStats.presentTrapGuard[gk] || 0) + 1;
        if (num === 0x1113) hostStats.getDcTrapGuard++;
        if (hostStats.presentTrapGuard[gk] === 1 || hostStats.presentTrapGuard[gk] % 100 === 0)
          console.log('PRESENT_TRAP_GUARD sys=' + gk + ' n=' + hostStats.presentTrapGuard[gk] + ' arg0=0x' + (arg(0) >>> 0).toString(16));
        r = { status: 0 };
      }
      if (ht0) { const hd = performance.now() - ht0; if (num === 0x1157) hostStats.peekRealMs += hd; else { hostStats.stretchN++; hostStats.stretchMs += hd; } }
      if (propKey !== null && !r.halt && r.jump === undefined) {
        const teb = c.S[20] >>> 0; let le = 0; try { le = teb ? c.dv.getUint32(teb + 0x34, true) : 0; } catch (_) {}
        propCache.set(propKey, { val: r.status >>> 0, le });
        if (propCache.size > 4096) propCache.clear();
      }
    }
    if (num === 0x10d4 && cursorCacheMs > 0 && (arg(1) >>> 0) === 7 && (arg(0) >>> 0) && !r.halt && r.jump === undefined) {
      const param = arg(0) >>> 0;
      try { cursorCache = { x: c.dv.getInt32(param, true), y: c.dv.getInt32(param + 4, true), status: r.status >>> 0 }; cursorCacheUntil = performance.now() + cursorCacheMs; hostStats.cursorReal++; } catch (_) { cursorCache = null; }
    }
    if (num === 0x1157) { hostStats.peekN++; if (!peekCached) { hostStats.peekRealN++; if (!r.status && peekCacheMs > 0) peekCacheUntil = performance.now() + peekCacheMs; else peekCacheUntil = 0; } if (r.status) hostStats.peekTrue++; const fl = arg(4) >>> 0; hostStats.peekFlags[fl] = (hostStats.peekFlags[fl] || 0) + 1;
      // §2.180 modal poll 是 dialog paint 後唯一還在跑的宿主節點：surface 變了才 re-flush（unix_host 內節流 300ms）
      if (unix && unix.ctx.reflushGuiIfChanged) { const rt0 = performance.now(); hostStats.guiReflush = (hostStats.guiReflush || 0) + unix.ctx.reflushGuiIfChanged(); hostStats.peekReflushMs += performance.now() - rt0; }
    }   // NtUserPeekMessage 分布（§2.174 量測）＋ §2.180 GUI re-flush
    if (pendingDispatch !== null) { const to = pendingDispatch; pendingDispatch = null; if (tsink && traced) tsink.emit({ layer: 'nt-', name, status: null }); return to; }   // 例外：跳到 KiUserExceptionDispatcher
    // 原生不會為不返回的呼叫（NtTerminateProcess、NtContinue）記錄 Ret，對應回 status: null
    if (tsink && traced) tsink.emit({ layer: 'nt-', name, status: (r.halt || r.jump !== undefined) ? null : (r.status >>> 0) });
    if (r.halt) return X.HALT;      // 行程結束：執行停在返回哨兵
    if (r.jump !== undefined) return r.jump;   // NtContinue：暫存器已由處理器裝好，跳到 CONTEXT.Eip
    c.S[0] = r.status | 0;
    return TRAP + 2;                // 陷阱之後的 ret
  };

  // 翻譯器（JIT）：預設關閉。opts.jit 或環境變數 M1_JIT=1 開啟；門檻（同一進入點派送幾次才編譯）：opts.jitThreshold 或 M1_JIT_THRESHOLD（預設 50）。
  const JIT_ON = opts.jit !== undefined ? !!opts.jit : !!process.env.M1_JIT;
  const JIT_THRESHOLD = +(opts.jitThreshold || process.env.M1_JIT_THRESHOLD || 50);
  // §2.275 大複合區塊（>=250 指令）延後到 500 hits 才編，小區塊維持 50；M1_JIT_DEFER_INSTR=0 關閉 A/B。
  const JIT_DEFER_INSTR = opts.jitDeferInstr !== undefined ? +opts.jitDeferInstr : (process.env.M1_JIT_DEFER_INSTR !== undefined ? +process.env.M1_JIT_DEFER_INSTR : 250);
  const JIT_DEFER_THR = +(opts.jitDeferThreshold || process.env.M1_JIT_DEFER_THR || 500);
  // §2.737 同步編譯預算（x86_subset tryCompile 閘）：每 33ms 窗口最多 6ms 花在
  // 同步編譯，其餘延後續直譯/baseline，幀率不被編譯 churn 吃掉；0＝關（A/B）。
  const JIT_COMPILE_BUDGET_MS = opts.jitCompileBudgetMs !== undefined ? +opts.jitCompileBudgetMs
    : (process.env.M1_JIT_COMPILE_BUDGET_MS !== undefined ? +process.env.M1_JIT_COMPILE_BUDGET_MS : 6);
  const JIT_COMPILE_BUDGET_WINDOW_MS = +(opts.jitCompileBudgetWindowMs || process.env.M1_JIT_COMPILE_BUDGET_WINDOW_MS || 33);
  // §2.294 BFS tune 定案：tiered 翻產品預設開（WinQuake §2.293 + Diablo town 交替 A/B busy/interp/median 全向好）；
  // opts.jitEnable / M1_JIT_ENABLE 可覆寫（空字串＝全關 A/B），其餘概念維持預設關逐項 tune。
  const JIT_ENABLE = opts.jitEnable !== undefined ? opts.jitEnable : (process.env.M1_JIT_ENABLE !== undefined ? process.env.M1_JIT_ENABLE : 'tiered,regpromo,lazyflags');   // §2.462 lazyflags 翻預設（Gage 2026-12-21 17:13 決定；暖跑兩場景≈compat、冷 compileMs +10% §2.457；jitEnable 入 tcache key，舊 compat 條目不串味、首次冷重編）
  cpu = new X.X86Cpu(Object.assign({ memory, memBytes: MEM_BYTES, shared: audioWorkerShared, onInt, mirrorSnap: process.env.WINE_MIRROR_SNAP !== '0' }, JIT_ON ? { jit: true, threshold: JIT_THRESHOLD, deferInstr: JIT_DEFER_INSTR, deferThreshold: JIT_DEFER_THR, compileBudgetMs: JIT_COMPILE_BUDGET_MS, compileBudgetWindowMs: JIT_COMPILE_BUDGET_WINDOW_MS, jitEnable: JIT_ENABLE, maxCompiled: +process.env.WINE_JIT_CACHE >= 2048 ? Math.min(65536, Math.floor(+process.env.WINE_JIT_CACHE)) : undefined, jitFactory: require('../x86_jit.js').makeFactory() } : {}));
  // 獨立優化層（DESIGN.wine-opt-layer.md）：WINE_OPT 控制各項開關。要在任何翻譯之前掛上。
  cpu.opt = require('../opt_registry.js').createRegistry(process.env.WINE_OPT)
    .register({ id: 'op.search', kind: 'compute', site: 'loop', example: 'patterns/scan_fill' })
    .register({ id: 'op.guard_merge', kind: 'compute', site: 'loop', example: 'patterns/glide_like' })
    .register({ id: 'op.x87_span', kind: 'compute', site: 'loop', example: 'patterns/d3d_like' });
  if (audioWorkerShared) {   // aux CPU 頂端區預留：[auxCacheBase, cacheBase) 不再是客體可映射區，雙 CPU state/cache 不被客體踩
    const auxCacheBase = cpu.cacheBase - auxTopOffset(cpu.cacheEntries, X.STATE_BYTES);
    cpu.prot.fill(0, Math.floor(auxCacheBase / 4096), Math.floor(cpu.cacheBase / 4096));
  }
  globalThis.__wineCpu = cpu; cpu.hostStats = hostStats;   // 停頓量測（web/worker_entry.js WINE_STALL_LOG）與量測版執行器讀統計用
  // 唯讀碼頁追蹤（wsrv_host.js 的 mmap／mprotect 填寫）；WINE_SMC_RO=0 關閉。
  globalThis.__smcProt = undefined;
  if (process.env.WINE_SMC_RO !== '0') cpu.smcProt = globalThis.__smcProt = { buf: memory.buffer, epoch: 1, ro: new Uint8Array(Math.ceil(MEM_BYTES / 4096)) };
  if (process.env.WINE_RASTER_HOST !== '0') require('./raster_host.js').attach(cpu);   // ddraw 轉接層的三角形由宿主畫
  if (globalThis.__faGlide) globalThis.__faGlide.attach(cpu);   // Glide 轉 WebGL2（web/worker_entry.js 掛）
  if (opts.modWarm) cpu.modWarm = opts.modWarm;
  if (opts.batchCompile) cpu.batchCompile = 1;   // v879 湊批編譯接線（x86_jit §2.560，預設關＝原路徑）   // 背景暖機（mod_warm.js），預設關
  if (opts.translationCache && !cpu.translationCache) cpu.translationCache = opts.translationCache;   // 不覆寫 probe（sampler 檔案後端）已設者：建構子內 probe 先跑   // §2.216 宿主注入持久化翻譯快取（同步 get/put；瀏覽器 IndexedDB 預載後注入，見 web/worker_entry.js）
  // REAL（M1_INIT 預設）：ntdll 與 exe 都由 Unix 側（load_ntdll／load_main_exe，真 virtual.c＋伺服端映射）載入，
  // JS 不預載；Unix 側完成 start_main_thread 後再依 load_ntdll_functions 的結果建立 ntdll 描述（setupNtdll）。
  const REAL = opts.real !== undefined ? opts.real : (INIT && process.env.REAL_EXE !== '0');
  let ntdll = REAL ? null : loadImage(cpu, ntdllBuf, NTDLL_BASE, {});
  const exe = REAL ? { entry: 0 } : loadImage(cpu, exeBuf, EXE_IMAGE_BASE, { 'ntdll.dll': ntdll });
  let ntdllRange = [0, 0];   // PE ntdll 的位址範圍：nt+ 只記錄來自範圍外的呼叫（原生 relay 只記經匯入表的呼叫，ntdll 內部直接呼叫的 Nt* 不會出現）
  const setupNtdll = (nd) => {
  ntdll = nd; ntdllRange = [nd.base, nd.base + nd.sizeOfImage];
  sys = deriveSyscalls(cpu, ntdll);
  // 0x88 的存根是 call *%fs:0xc0（WOW32Reserved），不符合 deriveSyscalls 的 mov/call 形式：依 ntsyscalls.h 補上名稱
  if (!sys.byNum.has(0x88)) { sys.byNum.set(0x88, 'NtQueryInformationProcess'); }
  cpu.dv.setUint32(sys.slot, TRAP, true);
  new Uint8Array(cpu.buf, TRAP, 3).set([0xcd, 0x2e, 0xc3]);
  new Uint8Array(cpu.buf, UCALL, 5).set([0xcd, 0x2f, 0xc2, 0x10, 0x00]);   // int 0x2f; ret 16
  cpu.dv.setUint32(nd.base + coffRva(ntdllBuf, '___wine_unix_call_dispatcher'), UCALL, true);   // Unix 側初始化時設定的分派器指標（unix/loader.c）
  };   // setupNtdll
  if (!REAL) setupNtdll(ntdll);

  // TEB／PEB／RTL_USER_PROCESS_PARAMETERS（只放已用到的欄位）
  cpu.dv.setUint32(TEB + 0x00, 0xffffffff, true);    // ExceptionList：SEH 鏈尾（native init_teb 設 ~0；缺了 handler 的 prev=0，RtlDispatchException 判 STACK_INVALID）
  cpu.dv.setUint32(TEB + 0x04, STACK_TOP, true);     // StackBase
  cpu.dv.setUint32(TEB + 0x08, STACK_LOW, true);     // StackLimit
  cpu.dv.setUint32(TEB + 0x18, TEB, true);           // Self
  cpu.dv.setUint32(TEB + 0x20, 0x1000, true);        // ClientId.UniqueProcess
  cpu.dv.setUint32(TEB + 0x24, 0x1004, true);        // ClientId.UniqueThread
  cpu.dv.setUint32(TEB + 0x30, PEB, true);
  cpu.dv.setUint32(TEB + 0xc0, TRAP, true);
  // 活化內容堆疊（native：unix/virtual.c init_teb）：ActivationContextStackPointer(0x1a8) 指向內嵌的 ActivationContextStack(0x184)，FrameListCache(0x188) 自我連結
  cpu.dv.setUint32(TEB + 0x1a8, TEB + 0x184, true);
  cpu.dv.setUint32(TEB + 0x188, TEB + 0x188, true);   // FrameListCache.Flink
  cpu.dv.setUint32(TEB + 0x18c, TEB + 0x188, true);   // FrameListCache.Blink
  cpu.dv.setUint16(TEB + 0xbfa, 0x20a, true); cpu.dv.setUint32(TEB + 0xbfc, TEB + 0xc00, true);   // StaticUnicodeString（init_teb）：MaximumLength＝sizeof(StaticUnicodeBuffer)、Buffer＝StaticUnicodeBuffer（LoadLibraryA 等 ANSI→Unicode 轉換用）
  if (!REAL) {   // REAL：PEB->ProcessParameters 由 Unix 側 build_initial_params 建立（原生相同），不手造
  cpu.dv.setUint32(PEB + 0x10, PARAMS, true);
  cpu.dv.setUint32(PARAMS + 0x1c, STDOUT_HANDLE, true);
  // RTL_USER_PROCESS_PARAMETERS（i386）：MaximumLength／Length／Flags，以及 UNICODE_STRING 欄位（寬字串放在 PARAMS+0x200 起）
  {
    const dv = cpu.dv;
    let strAt = PARAMS + 0x200;
    const put = (text) => {   // 寫入 UTF-16LE 字串，回傳 UNICODE_STRING 的位址（用於欄位）
      const bytes = Buffer.from(text + '\0', 'utf16le');
      new Uint8Array(cpu.dv.buffer).set(bytes, strAt);
      const us = { len: bytes.length - 2, max: bytes.length, buf: strAt };
      strAt += bytes.length + 4;
      return us;
    };
    const setUS = (off, us) => {
      dv.setUint16(PARAMS + off, us.len, true);
      dv.setUint16(PARAMS + off + 2, us.max, true);
      dv.setUint32(PARAMS + off + 4, us.buf, true);
    };
    dv.setUint32(PARAMS + 0x00, 0x400, true);   // MaximumLength
    dv.setUint32(PARAMS + 0x04, 0x400, true);   // Length
    dv.setUint32(PARAMS + 0x08, 0x1, true);     // Flags：NORMALIZED
    setUS(0x24, put('C:\\'));                  // CurrentDirectory.DosPath
    dv.setUint32(PARAMS + 0x2c, 0, true);      // CurrentDirectory.Handle
    dv.setUint32(PARAMS + 0x30, 0, true); dv.setUint32(PARAMS + 0x34, 0, true);   // DllPath（UNICODE_STRING 清零）：原生為 NULL（in (null)），系統 dll 由 WINESYSTEMDLLPATH 搜尋
    setUS(0x38, put('C:\\m0.exe'));            // ImagePathName
    setUS(0x40, put('m0.exe'));                // CommandLine
    // 環境區塊（UTF-16，NAME=VALUE 以 NUL 分隔、結尾雙 NUL）：與原生 unix/env.c 相同的變數。
    // WINESYSTEMDLLPATH＝系統 dll 搜尋路徑（NT 名稱）；內建 dll 由宿主覆蓋層（host_overlay.js）提供於 C:\windows\system32。
    const envText = ['WINESYSTEMDLLPATH=\\??\\C:\\windows\\system32', 'SystemRoot=C:\\windows', 'SystemDrive=C:'].join('\0') + '\0\0';
    const envBytes = Buffer.from(envText, 'utf16le');
    new Uint8Array(cpu.dv.buffer).set(envBytes, PARAMS + 0x600);
    dv.setUint32(PARAMS + 0x48, PARAMS + 0x600, true);      // Environment
  }
  }   // !REAL
  cpu.S[20] = TEB;   // FS 基底（SLOT_FSBASE）

  let entry = exe.entry;
  if (INIT) {
    // Unix 側：與真 wineserver 模組（wsrv.wasm）連線，執行 server_init_process（應回 0）
    // 主程式檔案（exe）的覆蓋層：宿主目錄（buildExe 放 m0.exe 之處）掛在虛擬路徑 /work，供 load_main_exe 以 argv[1]＝/work/<exe> 載入
    const { Overlay, TreeProvider } = require('./host_overlay.js');
    dbgOverlays = opts.overlays || [makeSystem32Overlay(), makeNlsOverlay(), ...(process.env.WINE_FONTS ? [makeFontOverlay()] : []), new Overlay(new TreeProvider(path.join(os.tmpdir(), 'm0')), '/work'),
      new Overlay(new TreeProvider(HE.nativeToHost(HE.INSTALL + '/lib/wine')), '/usr/lib/wine')];   // dll_dir：load_ntdll／load_apiset_dll 用的 <dll_dir>/i386-windows/*.dll
    unix = await new UnixHost({ memory, teb: TEB, overlays: dbgOverlays, trace: tsink }).init().then((u) => u.loadUnix());
    // 可存檔點檢查（DESIGN.wine-savestate.md）：只在要求存檔或量測時呼叫，平時不跑。呼叫者要在最外層切片返回之後才問。回 null＝可存，否則回原因。
    cpu.wineHost = () => unix; cpu.sysName = (n) => sys && sys.byNum.get(n);   // 錄製工具（call_rec.js）用
    cpu.runState = {   // 即時存檔（savestate.js）用：本函式閉包裡的狀態。dropCaches＝只影響快慢的快取，存檔與讀檔兩邊都要清，之後的執行才會一致
      get: () => ({ exitCode, nextAlloc, nativeScreenDone, cdromHandles, alphaState, crtAccelDone, crtAccelScans, crtAccelTick, strcmpDone, strcmpTick, lastYield, cut: sliceCut && sliceCut.getState(), coop: coopState && coopState.get(), aux: auxManager ? auxManager.snapshot() : null }),
      set(s) {
        ({ exitCode, nextAlloc, nativeScreenDone, alphaState, crtAccelScans, crtAccelTick, strcmpDone, strcmpTick, lastYield } = s);
        for (const [a, b] of [[cdromHandles, s.cdromHandles], [crtAccelDone, s.crtAccelDone]]) { a.clear(); for (const v of b) a.add(v); }
        if (sliceCut && s.cut) sliceCut.setState(s.cut);
        if (coopState && s.coop) coopState.set(s.coop);
        // 讀檔後 aux 失效：終止舊 aux、緒降回 coop（pending trap 快照保留重播）；沒有 manager 時同樣降級，不讓 state='aux' 的緒擱淺
        if (auxManager) auxManager.restore(s.aux, coopState ? coopState.get().coopThreads : []);
        else if (coopState) for (const th of coopState.get().coopThreads) if (th.state === 'aux') { th.state = 'runnable'; th.pendingYield = !!(s.aux && s.aux.pending && s.aux.pending.some((e) => e.tid === th.tid)); }
        pendingDispatch = null; cbActive = null;
      },
      dropCaches() { propCache.clear(); propMemo = null; peekCacheArgs = null; peekCacheUntil = 0; cursorCache = null; cursorCacheUntil = 0; w32uHandlers.clear(); },
    };
    cpu.stopPoint = null;   // 存檔、錄製工具設成函式 (eip) => 接著跑的 eip；主迴圈每次停在可以停的地方（slice_cut.js）才看一次
    cpu.saveState = require('./savestate.js');   // 平時只是一個參照
    cpu.saveReady = () => {
      const why = unix.con ? '主控台視窗還不能存檔' : cbActive ? '客體回呼進行中' : globalThis.__wineCoopRunning ? '協作執行緒執行中' : pendingDispatch !== null ? '例外待分派'
        : unix.pending || unix.reqLen ? '伺服端請求只送了一半' : unix.srv.callBusy ? '伺服端請求進行中'
          : unix.replyQ && unix.replyQ.buf.length ? '回覆未收完' : null;
      if (why) return why;
      // aux 緒停駐（切片邊界 quiesce 或 pending syscall 快照）才可存；未停下先觸發停駐，state_slots 重試等它
      return auxManager ? auxManager.saveBlocked() : null;
    };
    if (globalThis.__winePhase) globalThis.__winePhase('unixLoaded');   // 啟動分段量測 hook（sampler 設定；正式版未設定時為 no-op，§2.104）
    // 內建主控台視窗（console_host.js）：程式要啟動 conhost.exe 時由宿主接手，不開第二個行程
    if (opts.console) HANDLERS.NtCreateUserProcess = (a) => { const args = Array.from({ length: 11 }, (_, i) => a(i)); return require('./console_host.js').takeConhost(unix, opts.console, cpu.dv, memory.buffer, args) || { status: unix.u.NtCreateUserProcess(...args) >>> 0 }; };
    // 輸入注入（§2.23）：opts.input 或環境變數 INPUT（JSON 事件陣列）→ 伺服端的事件佇列
    if (opts.input || process.env.INPUT || opts.live) { unix.srv.setInput(opts.input || (process.env.INPUT ? JSON.parse(process.env.INPUT) : [])); unix.srv.inputDebug = !!(opts.inputDebug || process.env.INPUTDBG); unix.srv.live = opts.live;
      // 按鍵變動計數：0x4B（'K'）標記＋遞增值，位址見 dinput8_shim.c 的 KEY_GEN
      cpu.dv.setUint32(0x00f011c4, 0x4B000001, true); unix.srv.onKeyChange = () => { cpu.dv.setUint32(0x00f011c4, (0x4B000000 | ((cpu.dv.getUint32(0x00f011c4, true) + 1) & 0xffffff)) >>> 0, true); }; }
    // KeUserModeCallback(id, args, len, &ret_ptr, &ret_len)：win32u 要 PE 側（user32）回呼。與 signal_i386.c 相同：在目前客體堆疊上
    // 組 callback_stack_layout（[eip][id][args][len][..][esp][args_data]），以 KiUserCallbackDispatcher 巢狀執行到 NtCallbackReturn 為止，
    // 之後還原暫存器、回報 ret_ptr／ret_len／status。
    unix.ctx.keUserCallback = (id, args, len, pRetPtr, pRetLen) => {
      const dv = cpu.dv, S = cpu.S, saved = Int32Array.from(S);
      const pDisp = dv.getUint32(unix.u.pKiUserCallbackDispatcher.value, true);
      if (!pDisp) return 0xC0000002;
      const esp0 = S[4] >>> 0, esp = ((esp0 - (0x1c + len)) & ~3) >>> 0;
      dv.setUint32(esp, X.HALT, true); dv.setUint32(esp + 4, id, true); dv.setUint32(esp + 8, esp + 0x1c, true); dv.setUint32(esp + 12, len, true);
      dv.setUint32(esp + 0x18, esp0, true);
      new Uint8Array(memory.buffer).copyWithin(esp + 0x1c, args, args + len);
      if (process.env.CBDBG) console.log('KeUserModeCallback id', id, 'len', len, Array.from({ length: Math.min(11, len >> 2) }, (_, i) => '0x' + dv.getUint32(args + 4 * i, true).toString(16)).join(' '));
      const prev = cbActive; cbActive = { ret: null }; const cur = cbActive;
      S[4] = esp;
      let r;
      try { r = cpu.runSlice(pDisp, 0x3fffffff); }
      catch (e) { if (e && e.guestEip !== undefined) { const h = (v) => '0x' + (v >>> 0).toString(16); console.error('巢狀回呼(' + id + ')內的客體錯誤：eip ' + h(e.guestEip) + ' esp ' + h(S[4]) + ' regs eax..edi ' + Array.from(S.subarray(0, 8)).map(h).join(' ') + ' ole32ptrs ' + [0x7a668000, 0x7a668020, 0x7a668024, 0x7a668028, 0x7a66802c].map((a) => h(dv.getUint32(a, true))).join(' ') + ' ebx內容 ' + Array.from({ length: 8 }, (_, i) => h(dv.getUint32((S[3] >>> 0) + 4 * i, true))).join(' ') + ' 返回於 ' + modOf(dv.getUint32(S[4] >>> 0, true)) + ' 堆疊 ' + Array.from({ length: 6 }, (_, i) => h(dv.getUint32((S[4] >>> 0) + 4 * i, true))).join(' ')); } throw e; }
      finally { cbActive = prev; S.set(saved, 0); }
      if (r.reason === 'halt' && !cur.ret && exitCode !== null) throw new Error('exit(' + (exitCode | 0) + ')');   // 程式在回呼裡結束自己（WinQuake 在 WM_CLOSE 裡離開）：穿過 Unix 側，讓外層 Nt* 處理器照 NtTerminateProcess 收尾
      if (r.reason !== 'halt' || !cur.ret) throw new Error('KeUserModeCallback(' + id + ') 沒有以 NtCallbackReturn 結束：' + r.reason + ' eip 0x' + (r.eip >>> 0).toString(16));
      dv.setUint32(pRetPtr, cur.ret.ptr, true); dv.setUint32(pRetLen, cur.ret.len, true);
      return cur.ret.status;
    };
    // call_user_exception_dispatcher(rec, context)（signal_i386.c）：Unix 側 NtRaiseException／訊號要把例外交給 PE 側
    // KiUserExceptionDispatcher。在 context->Esp 之下組 stack_layout（[rec*][context*][EXCEPTION_RECORD][CONTEXT]，
    // rec／context 可能就在該堆疊下方，copyWithin 的 memmove 語意處理重疊），巢狀執行 dispatcher。
    // dispatcher 不返回：例外被處理時 RtlDispatchException 以 NtContinue 跳進 handler，客體執行就在巢狀 slice 繼續
    // 到行程結束（halt）為止；未處理時 KiUserExceptionDispatcher 的 int3 會以客體錯誤丟出。halt 後以 exit(code)
    // 例外穿過 Unix 側，讓外層 Nt* 處理器比照 NtTerminateProcess 收尾（見 HANDLERS 的 exit 攔截）。
    unix.ctx.callUserExceptionDispatcher = (rec, context) => {
      const dv = cpu.dv, S = cpu.S;
      const pDisp = ntdll && ntdll.exports.KiUserExceptionDispatcher;
      if (!pDisp) throw new Error('call_user_exception_dispatcher：PE ntdll 尚未建立，找不到 KiUserExceptionDispatcher');
      const REC = 0x50, CTXSZ = 0x2cc;   // sizeof(EXCEPTION_RECORD)／sizeof(CONTEXT)（i386）
      const espCtx = dv.getUint32(context + 0xc4, true) >>> 0;
      const stack = ((espCtx - (8 + REC + CTXSZ)) & ~3) >>> 0;
      const recData = stack + 8, ctxData = recData + REC;
      const u8 = new Uint8Array(memory.buffer);
      u8.copyWithin(ctxData, context, context + CTXSZ);
      u8.copyWithin(recData, rec, rec + REC);
      dv.setUint32(stack, recData, true); dv.setUint32(stack + 4, ctxData, true);
      if (process.env.EXCDBG) console.log('EXC dispatch code=0x' + (dv.getUint32(recData, true) >>> 0).toString(16) + ' addr=0x' + (dv.getUint32(recData + 12, true) >>> 0).toString(16) + ' espCtx=0x' + espCtx.toString(16) + ' stack=0x' + stack.toString(16));
      if (process.env.EXCDBG) { const hx = (v) => '0x' + (v >>> 0).toString(16); console.log('EXC teb excList=' + hx(dv.getUint32(TEB, true)) + ' stackBase=' + hx(dv.getUint32(TEB + 4, true)) + ' stackLimit=' + hx(dv.getUint32(TEB + 8, true)) + ' ctx ebp=' + hx(dv.getUint32(ctxData + 0xb4, true)) + ' eip=' + hx(dv.getUint32(ctxData + 0xb8, true)) + ' eflags=' + hx(dv.getUint32(ctxData + 0xc0, true)) + ' esp=' + hx(dv.getUint32(ctxData + 0xc4, true)) + ' fsBase=' + hx(S[20])); let fr = dv.getUint32(TEB, true) >>> 0; for (let i = 0; i < 32 && fr !== 0xffffffff && fr !== 0; i++) { console.log('EXC frame[' + i + '] @' + hx(fr) + ' prev=' + hx(dv.getUint32(fr, true)) + ' handler=' + hx(dv.getUint32(fr + 4, true)) + ' w2=' + hx(dv.getUint32(fr + 8, true)) + ' w3=' + hx(dv.getUint32(fr + 12, true))); fr = dv.getUint32(fr, true) >>> 0; } console.log('EXC chain end=' + hx(fr)); console.log('EXC regs ' + Array.from({ length: 8 }, (_, i) => hx(S[i])).join(' ')); const sw = []; for (let o = 0; o < 0x200; o += 4) sw.push(hx(dv.getUint32(espCtx + o, true))); console.log('EXC stack@espCtx ' + sw.join(' ')); }
      // 不巢狀執行：只擺好堆疊，目前這個系統呼叫返回時跳到分派器（和 NtContinue 同一招）。以前在這裡同步跑
      // dispatcher 直到行程結束，例外一旦被接住，整個程式就在巢狀迴圈裡跑：主迴圈不再讓出，計時器、輸入、
      // 協作執行緒全部停擺（Diablo II 標題畫面後停住的原因）。
      S[4] = stack;
      pendingDispatch = pDisp;
    };
    // 視窗表面 flush（wasmdrv.c）：{ hwnd, x, y, w, h, sw, sh, bits(BGRA, sw*sh*4) }；opts.onGuiFlush 接到畫布，GUIDBG 印出摘要
    unix.ctx.onGuiFlush = (f) => {
      const gt0 = performance.now();
      if (process.env.GUIDBG) { let nz = 0; for (let i = 0; i < f.bits.length; i += 4) if (f.bits[i] | f.bits[i + 1] | f.bits[i + 2]) nz++; console.log('GUIFLUSH hwnd 0x' + f.hwnd.toString(16), 'rect', f.x, f.y, f.w, f.h, 'surface', f.sw + 'x' + f.sh, '非黑像素', nz); }
      if (process.env.GUIPNG) require('./tools/' + 'gui_png.js').save(process.env.GUIPNG, f);   // 除錯：存成 PNG（動態路徑：不進網頁執行包）
      if (opts.onGuiFlush) opts.onGuiFlush(f);
      hostStats.guiFlushN++; hostStats.guiFlushMs += performance.now() - gt0;
    };
    // 頂層視窗的可見矩形（wasmdrv 的 pWindowPosChanged）：宿主用它把外層視窗裁成實際大小
    if (opts.onGuiWindow) unix.ctx.onGuiWindow = opts.onGuiWindow;
    if (opts.screen) unix.ctx.guiScreen = opts.screen;
    if (opts.cwd) unix.ctx.vcwd = opts.cwd;   // 行程的目前資料夾（終端機的 cwd）；之後 getcwd／相對路徑以它為準
    unix.onFdData = (fd, bytes) => { if (fd === 1 && opts.onStdout) opts.onStdout(bytes); else if (fd === 2 && opts.onStderr) opts.onStderr(bytes); };
    // server_init_process 的回傳值是 startup info 的大小（server.c:1660 的 info_size），不是錯誤碼；失敗為 fatal。
    // 目前根行程沒有父行程建立的啟動資訊（原生為 4070，見 HANDOFF §2.5），因此為 0；非 0 時尚未接線，明確丟錯。
    unix.setMainArgv(['wine', (opts.exeDir || '/work') + '/' + (opts.exeName || (process.env.M1_EXE ? path.basename(process.env.M1_EXE) : 'm0.exe')), ...(opts.args || [])]);   // 原生 `wine m0.exe`：main_argv[1]＝exe（init_startup_info 的 load_main_exe 用）
    const startupInfoSize = unix.u.server_init_process() >>> 0;
    if (startupInfoSize !== 0) throw new Error('啟動資訊（startup_info_size=' + startupInfoSize + '）尚未接線：見 HANDOFF §2.5');
    if (globalThis.__winePhase) globalThis.__winePhase('serverInitDone', unix.importStats ? [...unix.importStats].map(([name, s]) => ({ name, n: s.n, ms: Math.round(s.ms) })).sort((a, b) => b.ms - a.ms).slice(0, 15) : null);   // 附帶 server_init_process 期間 host import 排名（§2.104）
  }
  if (INIT) {
    // 執行緒啟動路徑（M1）：PEB->Ldr（空的清單）＋ImageBaseAddress，然後以 LdrInitializeThunk(CONTEXT*, …)（stdcall）啟動；
    // CONTEXT 的 Eip＝exe 入口，Esp＝exe 堆疊；LdrInitializeThunk 應以 NtContinue(CONTEXT*) 結束。
    // M1 過渡（PLAN §18）：把模擬器直接放在共用記憶體中的區段登錄為 Unix 側 virtual.c 的 view（NtQueryVirtualMemory 的 AllocationBase 來源）。
    // 正途是 NtCreateSection＋NtMapViewOfSection(SEC_IMAGE)，M2 前必須改掉。保護位元：VPROT_READ|WRITE|EXEC|COMMITTED（平坦記憶體，見 §12）。
    const VPROT_RWX_COMMITTED = 0x01 | 0x02 | 0x04 | 0x20;
    const pageUp = (n) => (n + 0xfff) & ~0xfff;
    const peSizeOf = (buf) => buf.readUInt32LE(buf.readUInt32LE(0x3c) + 0x50);   // OptionalHeader.SizeOfImage
    const regions = [
      ...(REAL ? [] : [[NTDLL_BASE, pageUp(peSizeOf(ntdllBuf))]]), ...(process.env.REAL_EXE !== '0' ? [] : [[EXE_IMAGE_BASE, pageUp(peSizeOf(exeBuf))]]),   // 預設（REAL_EXE≠0）：exe 由 Unix 側 load_main_exe 真映射，不 adopt；REAL_EXE=0 為舊路徑（exe 預載＋adopt，已不維護）
      [STACK_LOW, STACK_TOP - STACK_LOW], [TEB, 0x1000], [PEB, 0x1000], [PARAMS, 0x1000],
      [TRAP, 0x1000], [CTX, 0x1000], [LDR, 0x1000],
    ];
    for (const [base, size] of regions) {
      const st = unix.u.virtual_adopt_guest_view(base, size, VPROT_RWX_COMMITTED) >>> 0;
      if (st !== 0) throw new Error('virtual_adopt_guest_view 失敗：0x' + base.toString(16) + ' 狀態 0x' + st.toString(16));
    }
    // 與 loader.c 相同順序：virtual_init 之後呼叫 init_environment（init_unix_codepage、init_locale 設定 system_lcid、l_intl.nls）。
    // 缺它時 system_lcid 為 0，NtInitializeNlsFiles 回 lcid 0，ntdll locale_init 查無條目（_locale_init.cold 讀 NULL+4）。
    unix.u.init_environment();
    // free_ranges 空隙區 runtime 修補（HANDOFF 2.123/2.125）：unix_min.wasm 內的 virtual_init
    // free_ranges 未涵蓋 [0x20000000,0x60000000) native DLL 偏好基址區，register_view 損壞自由範圍
    // 後 virtual.c:1416 assert（Diablo diabloui/smackw32）。正式修法已寫入 unix_probe.js 的 C patch，
    // 待 unix_min 重建；重建前宿主在客體啟動前掃描簽名並插入該段（與 C patch 相同結果）。
    // 簽名：[0x400000,0x1000000,0x1400000,0x1fd0000,0x10000000,0x20000000,0x60000000,0x7c000000]
    // 實測（HANDOFF 2.128）：陣列在 0x7fde0000（unix arena 頂，高於客體位址空間，
    // 舊掃描上限 0x7c000000 把它排除）；free_ranges/free_ranges_end 全域不相鄰
    // （0xdb8b4/0xdb8c4，相距 16B）。故以簽名＋容量零格定位陣列，再在全域附近
    // ±64B 找值為 a+32 的 free_ranges_end 一併更新。找不到不動並 log，不靜默。
    {
      const sig = [0x400000, 0x1000000, 0x1400000, 0x1fd0000, 0x10000000, 0x20000000, 0x60000000, 0x7c000000];
      const dv = cpu.dv; let done = false;
      for (let g = 0x10000; g < 0x200000 && !done; g += 4) {
        const a = dv.getUint32(g, true);
        if (a < 0x1000000 || (a & 3) || a + 64 >= dv.byteLength) continue;
        let ok = true;
        for (let i = 0; i < sig.length; i++) if (dv.getUint32(a + i * 4, true) !== sig[i]) { ok = false; break; }
        if (!ok) continue;
        if (dv.getUint32(a + 32, true) !== 0 || dv.getUint32(a + 36, true) !== 0) continue;
        let gEnd = -1;
        for (let g2 = Math.max(0x10000, g - 64); g2 <= g + 64; g2 += 4)
          if (g2 !== g && dv.getUint32(g2, true) === a + 32) { gEnd = g2; break; }
        if (gEnd < 0) continue;
        dv.setUint32(a + 24, 0x20000000, true); dv.setUint32(a + 28, 0x60000000, true);
        dv.setUint32(a + 32, 0x60000000, true); dv.setUint32(a + 36, 0x7c000000, true);
        dv.setUint32(gEnd, a + 40, true);
        console.log('FREERANGE_PATCH applied at 0x' + a.toString(16) + ' globals 0x' + g.toString(16) + '/0x' + gEnd.toString(16));
        done = true;
      }
      if (!done) {
        console.log('FREERANGE_PATCH not applied (signature/globals not found; rebuilt unix_min may already include it)');
        if (process.env.FREERANGE_DEBUG) {
          // 診斷（HANDOFF 2.128）：全記憶體掃簽名前四值，找 free_ranges 陣列實際位置/內容，
          // 再反查指向它的全域指標（不限低位址），釐清簽名或指標對哪個假設不成立。
          const limit = dv.byteLength - 64;
          const hits = [];
          const u32 = new Uint32Array(dv.buffer, 0, Math.floor(limit / 4));
          for (let i = 0; i < u32.length && hits.length < 8; i++) {
            // 稀有邊界值 0x1fd0000（ARENA_END）或 0x7c000000（DLL 區尾）出現處印上下文
            if (u32[i] !== 0x1fd0000 && u32[i] !== 0x7c000000) continue;
            const a = i * 4;
            const vals = [];
            for (let k = -4; k < 12; k++) vals.push('0x' + (u32[i + k] >>> 0).toString(16));
            hits.push(a - 16);
            console.log('FREERANGE_DEBUG boundary at 0x' + a.toString(16) + ' ctx[-4..] ' + vals.join(','));
          }
          console.log('FREERANGE_DEBUG memBytes=0x' + dv.byteLength.toString(16) + ' hits=' + hits.length);
          for (const a of hits) {
            let found = 0;
            for (let g = 0; g < Math.min(limit, 0x4000000) && found < 8; g += 4) {
              if (dv.getUint32(g, true) === a || dv.getUint32(g, true) === a + 16) {
                console.log('FREERANGE_DEBUG ptr g=0x' + g.toString(16) + ' -> a=0x' + a.toString(16) +
                  ' next=0x' + dv.getUint32(g + 4, true).toString(16) + ' prev=0x' + (g >= 4 ? dv.getUint32(g - 4, true).toString(16) : '-'));
                found++;
              }
            }
            if (!found) console.log('FREERANGE_DEBUG no ptr to a=0x' + a.toString(16));
          }
        }
        for (let g = 0x10000; g < 0x200000; g += 4) {
          const a = dv.getUint32(g, true);
          if (a < 0x10000 || a > 0x7c000000 || (a & 3)) continue;
          try {
            if (dv.getUint32(a, true) === 0x400000 && dv.getUint32(a + 4, true) === 0x1000000) {
              const vals = [];
              for (let i = 0; i < 12; i++) vals.push('0x' + dv.getUint32(a + i * 4, true).toString(16));
              console.log('FREERANGE_PATCH ptr g=0x' + g.toString(16) + ' a=0x' + a.toString(16) + ' next=0x' + dv.getUint32(g + 4, true).toString(16) + ' vals ' + vals.join(','));
            }
          } catch (e) {}
        }
      }
    }
    // start_main_thread（loader.c）的非靜態步驟，依原順序（server_init_process 之後）：
    // virtual_map_user_shared_data → init_cpu_info → init_files → init_startup_info。
    // 每段都是真 Unix 側函式；補上後以 align.js 比對原生軌跡，分歧位置前移。
    // 目前預設不呼叫（保留既有通過的 M1 路徑）；M1_STEPS=virtual_map_user_shared_data,init_cpu_info,init_files,init_startup_info 開啟對齊實驗。
    // 開啟後會卡在 init_startup_info（根行程無父行程的啟動資訊，見 HANDOFF §2.5）。
    // 預設四步全開（已與原生對齊至事件 #140，見 HANDOFF §2.6）；M1_STEPS=（空字串）可關閉，或列出部分步驟。
    const STEPS = (process.env.M1_STEPS !== undefined ? process.env.M1_STEPS : 'virtual_map_user_shared_data,init_cpu_info,init_files,init_startup_info,wasm_tail_a,wasm_load_ntdll,wasm_load_apiset,server_init_process_done').split(',').filter(Boolean);
    unix.setPeb(PEB);   // 原生：virtual_alloc_first_teb 設定 peb；模擬器的 PEB 固定在 0x310000（adopt 區段）
    for (const fn of STEPS) {
      try { unix.u[fn](fn === 'wasm_tail_a' ? TEB : undefined); }   // wasm_tail_a 需要 TEB 指標
      catch (e) { if (e && e.startThread) { startThread = e.startThread; break; } throw e; }   // server_init_process_done 以 signal_start_thread 結束（不返回）
      if (globalThis.__winePhase) globalThis.__winePhase('step:' + fn);
    }
    // 主控台程式開內建視窗：照 Windows 從檔案總管開啟的樣子（ConsoleHandle＝CONSOLE_HANDLE_ALLOC、沒有標準代碼），kernelbase 就會配置新的主控台
    if (opts.console && opts.console.window) { const pp = cpu.dv.getUint32(PEB + 0x10, true); cpu.dv.setUint32(pp + 0x10, 0xffffffff, true); for (const o of [0x18, 0x1c, 0x20]) cpu.dv.setUint32(pp + o, 0, true); }
    // wasm_tail_a 的 init_thread_stack(teb,0,0,0) 會把 TEB StackBase／StackLimit 改成 Unix 側另配的堆疊
    // （實測 0xd90000／0xc92000），但客體實際執行堆疊是宿主的 STACK_LOW..STACK_TOP；不還原的話
    // RtlDispatchException 檢查 SEH frame 是否在 [StackLimit,StackBase] 內必判 STACK_INVALID，
    // C++ 例外（0xe06d7363）全變未處理。正式修法是讓 init_thread_stack 與客體堆疊配置一致，屆時移除還原。
    cpu.dv.setUint32(TEB + 0x04, STACK_TOP, true);     // StackBase（還原，見上）
    cpu.dv.setUint32(TEB + 0x08, STACK_LOW, true);     // StackLimit（還原，見上）
    // 前綴已啟動狀態：原生 wineboot 事先建立的 NLS 區段（不記入軌跡；見 unix_probe.js 的 wasm_prepare_nls）。type：9＝sortkeys、10＝casemap、11＝codepage、12＝normalize（NLS_SECTION_*）
    if (REAL && unix.u.wasm_prepare_nls) {
      if (tsink) tsink.muted = true;
      for (const [t, i] of [[10, 0], [11, 1252], [11, 437], [11, 20127], [9, 0], [12, 1]]) { const st = unix.u.wasm_prepare_nls(t, i) >>> 0; if (st) throw new Error('wasm_prepare_nls(' + t + ',' + i + ') 失敗 0x' + st.toString(16)); }
      if (tsink) tsink.muted = false;
      if (globalThis.__winePhase) globalThis.__winePhase('nlsDone');   // 啟動分段量測 hook（sampler 設定；正式版未設定時為 no-op，§2.104）
    }
    if (REAL) {
      // 與 signal_i386.c 的 signal_start_thread → call_init_thunk 相同：Unix 側已把 PE ntdll 映射好並綁定 pLdrInitializeThunk／pRtlUserThreadStart。
      // 這裡建立 ntdll 描述（匯出表、系統呼叫表），再組出 CONTEXT（Eax＝入口、Ebx＝PEB、Eip＝RtlUserThreadStart、Esp＝StackBase−16），
      // 以 LdrInitializeThunk(CONTEXT*) 啟動；它以 NtContinue(CONTEXT*) 結束。
      if (!startThread) throw new Error('Unix 側沒有走到 signal_start_thread（M1_STEPS 未含 server_init_process_done？）');
      const u32 = (a) => cpu.dv.getUint32(a, true);
      const pLdr = u32(unix.u.pLdrInitializeThunk.value), pRtl = u32(unix.u.pRtlUserThreadStart.value);
      let nb = pLdr & 0xffff0000;
      while (cpu.dv.getUint16(nb, true) !== 0x5a4d) { nb -= 0x10000; if (nb < 0x10000) throw new Error('找不到 PE ntdll 的映像基底（pLdrInitializeThunk=0x' + pLdr.toString(16) + '）'); }
      setupNtdll(loadImage(cpu, ntdllBuf, nb, {}, { mapped: true }));
      if (ntdll.exports.LdrInitializeThunk !== pLdr) throw new Error('LdrInitializeThunk 位址不符：匯出 0x' + ntdll.exports.LdrInitializeThunk.toString(16) + ' ≠ Unix 側 0x' + pLdr.toString(16));
      const esp0 = STACK_TOP - 16, ctx = ((esp0 & ~3) - 0x2cc) >>> 0;   // call_init_thunk：ctx＝(Esp&~3)−sizeof(CONTEXT)
      new Uint8Array(cpu.buf, ctx, 0x2cc).fill(0);
      const dv = cpu.dv;
      dv.setUint32(ctx + 0x00, 0x1002f, true);            // CONTEXT_FULL｜FLOATING_POINT｜EXTENDED_REGISTERS
      dv.setUint32(ctx + 0x90, 0x3b, true);               // SegFs
      dv.setUint32(ctx + 0xa4, startThread.peb, true);    // Ebx＝arg（PEB）
      dv.setUint32(ctx + 0xb0, startThread.entry, true);  // Eax＝entry（exe 入口，main_image_info.TransferAddress）
      dv.setUint32(ctx + 0xb8, pRtl, true);               // Eip＝RtlUserThreadStart
      dv.setUint32(ctx + 0xbc, 0x23, true);               // SegCs
      dv.setUint32(ctx + 0xc0, 0x202, true);              // EFlags
      dv.setUint32(ctx + 0xc4, esp0, true);               // Esp
      dv.setUint32(ctx + 0xc8, 0x2b, true);               // SegSs
      cpu.S[4] = ctx - 20;                                // *(--stack)＝0,0,0,ctx,返回哨兵（原生為 0xdeadbabe）
      dv.setUint32(cpu.S[4], X.HALT, true); dv.setUint32(cpu.S[4] + 4, ctx, true);
      for (let k = 2; k < 5; k++) dv.setUint32(cpu.S[4] + 4 * k, 0, true);
      entry = pLdr;
      // §2.163 協作式多執行緒排程器（env WINE_COOP_PTHREAD=1 才啟用，預設關）：
      // pthread_create 只登記（unix_host.js coopPending）；主執行緒阻塞在 pipe/select 等待（wsrv_host.js 鉤子）
      // 或輸入主迴圈切片間隙時，保存 cpu.S＋unix TLS＋replyQ，巢狀跑新執行緒的 guest slice（每片 300k 指令），
      // 之後還原。限制：執行緒自己阻塞等待時無法切回主執行緒（主執行緒的等待迴圈在 JS 堆疊下方），
      // 靠其等待逾時/事件自行醒來；errno/pthread_self/mutex 仍為單執行緒墊片（共享）。
      if (process.env.WINE_COOP_PTHREAD) {
        const coopThreads = []; let coopRunning = false, coopLast = 0, coopCursor = 0, coopMainInstr = 0;
        coopState = { get: () => ({ coopThreads, coopLast, coopCursor, coopMainInstr }), set(s) { coopThreads.length = 0; coopThreads.push(...s.coopThreads); ({ coopLast, coopCursor, coopMainInstr } = s); } };   // 即時存檔用
        const COOP_NEW_INSTR = +(process.env.WINE_COOP_NEW_INSTR || 1000000);
        // §2.200 stall 儀器化：供 wsrv pipe wait 在長等待窗口印 coop 執行緒狀態快照
        // （state/pendingYield/waitQ 長度/yields/slices/距上次 replay/sameWait/lastWaitKey）。
        globalThis.__wineCoopState = () => coopThreads.map((t) =>
          hx(t.id) + ':' + t.state + (t.pendingYield ? '/pend' : '') +
          '/wq' + (t.waitQ ? t.waitQ.buf.length : -1) + '/y' + (t.yields || 0) +
          '/s' + (t.slices || 0) + '/age' + (t.lastReplay ? Date.now() - t.lastReplay : -1) +
          '/same' + (t.sameWait || 0) + '/' + (t.lastWaitKey || '-')).join(' ');
        const hx = (v) => '0x' + (v >>> 0).toString(16);
        // 距離最早一個協作執行緒該醒來還有幾毫秒（沒有任何待醒者回 Infinity）。主執行緒等伺服端計時器時
        // 不可以一口氣睡過頭：Sleep(100) 中的音樂串流緒要能在主執行緒的 WaitForSingleObject(1000) 內醒來
        // 結束自己，否則遊戲逾時後 TerminateThread，鎖沒放掉（魔法少年換曲失敗、開新遊戲卡死）。
        if (audioWorkerShared && opts.auxSpawn) {
          auxManager = createAuxManager({
            cpu, unix, onInt, haltEip: X.HALT, trapEip: TRAP, ucallEip: UCALL,
            cacheEntries: cpu.cacheEntries, stateBytes: X.STATE_BYTES, spawn: opts.auxSpawn,
            log: (m) => console.log(m),
            // 延遲緩衝調節用：下游還存著幾毫秒聲音、目標是多少（和頁面的聲音緩衝同一個設定）
            audioAheadMs: () => (globalThis.__faPcmStreams ? globalThis.__faPcmStreams.aheadMs() : 0),
            audioTargetMs: Math.min(1000, Math.max(20, Number(process.env.WINE_AUDIO_LATENCY_MS) || 80)),
            onExit: (th, r) => {   // 與 coop CoopExit 同一套收尾：server 結束請求＋合成喚醒等 thread handle 的主緒
              if (!r.exit) return;
              const reaped = th.tid !== undefined && unix.reapCoopThread(th.tid, unix.coopExitCode || 0);
              unix.coopExitCode = 0;
              for (let i = 0; i < 5; i++) unix.srv.poll();
              if (!reaped) unix.threadExited(cpu.dv.getUint32(th.teb + 0x24, true));
            },
          });
          globalThis.__wineAuxManager = auxManager;
        }
        globalThis.__wineCoopAlive = () => coopThreads.some((t) => t.state === 'new' || t.state === 'runnable');
        globalThis.__wineCoopNextWake = () => {
          if (auxManager) { const aw = auxManager.nextWakeMs(); if (aw === 0) return 0; }
          if ((unix.ctx.coopPending || []).length) return 0;
          let best = auxManager ? auxManager.nextWakeMs() : Infinity; const now = Date.now();
          for (const t of coopThreads) {
            if (t.state !== 'new' && t.state !== 'runnable') continue;
            let at = t.sleepUntil || 0;
            if (t.pendingYield && t.waitQ && t.waitQ.buf.length < 16) at = Math.max(at, (t.lastReplay || 0) + (t.retryMs || 500));
            best = Math.min(best, Math.max(0, at - now));
          }
          return best;
        };
        globalThis.__wineCoopHook = (force, mainInstr, inner) => {
          if (mainInstr) coopMainInstr += mainInstr;
          if (coopRunning) return false;   // §2.199 回報是否有跑 slice，供 pipe wait 決定睡不睡 timer
          // aux syscall 非阻塞服務：主緒阻塞等待（force）與切片間隙都先 poll，不受 coop 節流；
          // pending 停駐時 poll 立刻返回，主緒不陪 aux 等事件
          if (auxManager && auxManager.poll()) return true;
          // §2.236 40ms 節流（僅非 force 的主迴圈呼叫；wsrv 等待 force 繞過）須在選緒前檢查：
          // 舊版在 th.lastReplay=now 之後才節流 return，被節流的呼叫刷新 lastReplay 卻沒跑 slice，
          // pendingYield 執行緒隨後被 500ms 重播節流跳過（音訊緒可被無故延後）。coopLast 只在真的跑 slice 時更新。
          if (!force && !inner && Date.now() - coopLast < 40) {
            // 到期執行緒（sleepUntil 已到／pendingYield 可重播）不等滿 40ms：主執行緒忙像素迴圈時
            // 音樂緒被 40ms 節流壓到 25 次/秒、PCM 供給只有約四成即時（天地劫 log 實測）而斷音。
            // 到期者 10ms 節流；沒到期者維持 40ms，不搶主執行緒。
            const nowMs = Date.now();
            const due = coopThreads.some((t) => (t.state === 'new' || t.state === 'runnable') &&
              !(t.sleepUntil && nowMs < t.sleepUntil) &&
              !(t.pendingYield && t.waitQ && t.waitQ.buf.length < 16 && nowMs - (t.lastReplay || 0) < (t.retryMs || 500)));
            if (!due || nowMs - coopLast < 10) return false;
          }
          const pend = unix.ctx.coopPending || [];
          while (pend.length) { const q = pend.shift(); coopThreads.push({ ...q, state: 'new', slices: 0, born: coopMainInstr }); if (process.env.WINE_COOP_DEBUG) console.log('COOP thread queued id=' + hx(q.id) + ' start=' + q.start + ' arg=' + hx(q.arg)); }
          // 切片邊界交接重試（init 當下 srvThread/waitQ 未齊或 spawn 晚到）；spawn 失敗的緒 manager 內記住不再重試
          if (auxManager) for (const cand of coopThreads) if (cand.state === 'runnable' && !cand.pendingYield && !(cand.sleepUntil && Date.now() < cand.sleepUntil) && auxManager.maybeHandoff(cand, memory, MEM_BYTES)) return true;
          // §2.169：round-robin 選執行緒。舊版永遠選第一個 runnable，第一個執行緒
          // 阻塞重播時會壟斷排程、餓死後建的執行緒（winmm driver／Storm audio）。
          // §2.164 的 pendingYield 節流保留：waitQ 無 wake 時 500ms 內不重播 select，
          // 但只跳過該執行緒、改跑下一個；wake 落入 waitQ 後立即合成返回。
          // 有執行緒在等伺服端回覆：推進一次伺服端，讓到期的等待寫出喚醒回覆（主執行緒忙著運算時沒有別人推進）
          if (process.env.WINE_COOP_TIMED_YIELD !== '0' && coopThreads.some((t) => t.state === 'runnable' && t.pendingYield && t.waitQ && t.waitQ.buf.length < 16)) unix.srv.poll();
          let th = null;
          for (let k = 0; k < coopThreads.length; k++) {
            const cand = coopThreads[(coopCursor + k) % coopThreads.length];
            if (cand.state !== 'new' && cand.state !== 'runnable') continue;
            if (unix.coopKilled && unix.coopKilled.has(cand.tid)) { cand.state = 'done'; continue; }   // 被 TerminateThread
            // 剛建立的執行緒：主執行緒沒有阻塞時先讓建立者再跑 COOP_NEW_INSTR 道客體指令（單核心 Windows 也是建立者跑完時間片才換人；
            // 用指令數不用牆鐘，快慢與負載不影響結果，主執行緒忙等旗標時也一定會輪到）。立刻插進來會撞上遊戲自己的競態：
            // 魔法少年建立音樂執行緒後，馬上用同一塊全域緩衝組影片路徑，被蓋掉就不播影片（全黑）。主執行緒一等待（force）就照舊立刻跑。
            if (cand.state === 'new' && !force && coopMainInstr - cand.born < COOP_NEW_INSTR) continue;
            if (cand.sleepUntil && Date.now() < cand.sleepUntil) continue;
            // §2.234 pendingYield 節流可調：WINE_COOP_PENDING_MS（預設 500ms 不變），與 WINE_COOP_YIELD_MS 成對 A/B。
            if (cand.pendingYield && cand.waitQ && cand.waitQ.buf.length < 16 && Date.now() - (cand.lastReplay || 0) < (cand.retryMs || 500)) continue;
            th = cand; coopCursor = (coopCursor + k + 1) % coopThreads.length; break;
          }
          if (!th) return false;
          th.lastReplay = Date.now(); coopLast = Date.now();
          coopRunning = true; globalThis.__wineCoopRunning = true; globalThis.__wineCoopSliceStart = Date.now();
          const savedS = Int32Array.from(cpu.S), savedTls = new Map(unix.ctx.tls), savedReplyQ = unix.replyQ, savedTeb = unix.ctx.tebValue;
          // §2.164 診斷：主執行緒卡點取樣（esp 上看起來像 code 位址的字＋最後 syscall），每 10 片印一次
          th.hookN = (th.hookN || 0) + 1;
          if (th.hookN % 10 === 1) {
            const esp0 = savedS[4] >>> 0, words = [];
            for (let i = 0; i < 64 && words.length < 14; i++) { const v = cpu.dv.getUint32(esp0 + 4 * i, true); if (v > 0x10000 && v < 0x80000000) words.push('+' + (4 * i) + ':0x' + v.toString(16)); }
            if (process.env.WINE_COOP_DEBUG) console.log('COOPMAIN hook#' + th.hookN + ' esp=0x' + esp0.toString(16) + ' lastSys=' + globalThis.__mainLastSys + ' stack=' + words.join(' '));
          }
          // §2.164：wsrv current 全域（127648）切到新 thread struct（new_thread 已建、unix_host 掃描存下），
          // 否則 init_thread 因 current 已初始化回 STATUS_INVALID_PARAMETER，select 等待全記在主執行緒名下、
          // event_op 喚醒不到協作執行緒。start_thread 內的 sendmsg inflight 登記也要在 coop current 下。
          if (!th.srvThread && unix.coopSrvThreads && unix.coopSrvThreads.length) th.srvThread = unix.coopSrvThreads.shift();
          const srvDv = unix.srv.dv(), savedSrvCurrent = srvDv.getUint32(127648, true);
          if (th.srvThread) { srvDv.setUint32(127648, th.srvThread, true); if (process.env.WINE_COOP_DEBUG) console.log('COOP srv current -> 0x' + th.srvThread.toString(16)); }
          try {
            if (th.state === 'new') {
              // unix start_thread(arg)：init_thread 後以 signal_start_thread(entry, arg, suspend, teb) 例外結束（與主執行緒相同路徑）
              let st = null;
              if (process.env.WINE_COOP_DEBUG) console.log('COOP calling start_thread start=' + th.start + ' arg=' + hx(th.arg));
              try { withUnixSP(() => unix.u.__indirect_function_table.get(th.start)(th.arg)); }
              catch (e) { if (e && e.startThread) st = e.startThread; else throw e; }
              if (!st) throw new Error('COOP start_thread 未走到 signal_start_thread');
              th.tid = new DataView(memory.buffer).getUint32(st.teb + 0x24, true);   // TEB.ClientId.UniqueThread
              th.teb = st.teb; th.entry = st.entry;
              const dv = cpu.dv, stackBase = dv.getUint32(st.teb + 4, true) >>> 0, stackLimit = dv.getUint32(st.teb + 8, true) >>> 0;
              if (process.env.WINE_COOP_DEBUG) console.log('COOP start_thread entry=' + hx(st.entry) + ' arg=' + hx(st.peb) + ' suspend=' + st.suspend + ' teb=' + hx(st.teb) + ' stack=' + hx(stackLimit) + '..' + hx(stackBase));
              const esp0 = stackBase - 16, ctx = ((esp0 & ~3) - 0x2cc) >>> 0;
              new Uint8Array(cpu.buf, ctx, 0x2cc).fill(0);
              dv.setUint32(ctx + 0x00, 0x1002f, true); dv.setUint32(ctx + 0x90, 0x3b, true);
              dv.setUint32(ctx + 0xa4, st.peb, true); dv.setUint32(ctx + 0xb0, st.entry, true);
              dv.setUint32(ctx + 0xb8, pRtl, true); dv.setUint32(ctx + 0xbc, 0x23, true);
              dv.setUint32(ctx + 0xc0, 0x202, true); dv.setUint32(ctx + 0xc4, esp0, true); dv.setUint32(ctx + 0xc8, 0x2b, true);
              th.S = Int32Array.from(savedS); th.S[4] = ctx - 20; th.S[20] = st.teb;   // esp／FS 基底（SLOT_FSBASE）
              dv.setUint32(ctx - 20, X.HALT, true); dv.setUint32(ctx - 16, ctx, true);
              for (let k = 2; k < 5; k++) dv.setUint32(ctx - 20 + 4 * k, 0, true);
              th.eip = pLdr; th.state = 'runnable'; th.tls = new Map(unix.ctx.tls); th.replyQ = unix.replyQ;
            }
            if (!th.waitQ && unix.coopWaitQs && unix.coopWaitQs.length) th.waitQ = unix.coopWaitQs.shift();
            // 緒切換切點：init 完成（th.S/eip/teb/tid/srvThread/waitQ 齊）交 aux worker 跑 x86 CPU，
            // syscall 經 mailbox 代理回主 worker；交接失敗（無 spawn／條件不齊）照舊 coop 切片
            if (auxManager && th.state === 'runnable' && auxManager.maybeHandoff(th, memory, MEM_BYTES)) return true;
            // §2.164：yield 後若 server 已寫 wake_up_reply（cookie+signaled+pad=16B）到 wait pipe，
            // 事件已被 wake 消耗（auto-reset），replay 重送 select 永遠 pending；改合成 syscall 返回：
            // eax=signaled、eip=TRAP+2（ret 回存根），與 onInt 正常返回路徑相同。
            if (th.pendingYield && th.waitQ && th.waitQ.buf.length >= 16) {
              const wb = th.waitQ.buf.splice(0, 16);
              const signaled = Buffer.from(wb).readInt32LE(8);
              th.pendingYield = false;
              // NtContinue 不返回（讓出點是它內部的 NtTestAlert，例如以暫停狀態建立的執行緒）：保留重播，不可合成返回值（會落到呼叫後的 int3）
              if (th.trapName !== 'NtContinue') { th.S[0] = signaled | 0; th.eip = TRAP + 2; }
              if (process.env.WINE_COOP_DEBUG) console.log('COOP wake signaled=' + signaled + ' synthesize return');
            }
            cpu.S.set(th.S); unix.ctx.tls = new Map(th.tls || []); unix.replyQ = th.replyQ || savedReplyQ; unix.ctx.tebValue = th.teb;
            if (process.env.WINE_COOP_DEBUG) console.log('COOP slice start eip=' + hx(th.eip));
            const sliceT0 = Date.now();
            const r = cpu.runSlice(th.eip, th.sliceInstr || +(process.env.WINE_COOP_SLICE_INSTR || 300000)); th.slices++;
            // 牆鐘預算自適應：300k 指令在慢迴圈可阻塞主執行緒十幾 ms（音樂拖慢幀的主因之一）。
            // 依實測 slice 牆鐘調整下次指令預算，目標 WINE_COOP_SLICE_MS（預設 6ms，0=關閉自適應回舊行為）。
            { let targetMs = process.env.WINE_COOP_SLICE_MS === undefined ? 6 : +process.env.WINE_COOP_SLICE_MS;
              // 公平上限：主緒忙時（非 force hook）單片最多 3ms，否則音樂緒空轉可吃掉大半牆鐘（天地劫有音樂 7fps log：音樂緒 736ms/s、PCM 只剩約半速）
              const capMs = globalThis.__wineCoopSliceCapMs; if (capMs > 0 && targetMs > capMs) targetMs = capMs;
              if (targetMs > 0 && r.reason === 'budget') { const dt = Math.max(1, Date.now() - sliceT0);
                const cur = th.sliceInstr || +(process.env.WINE_COOP_SLICE_INSTR || 300000);
                th.sliceInstr = Math.max(20000, Math.min(300000, Math.round(cur * targetMs / dt))); } } // §2.234 slice 指令預算可調（預設 300k 不變）；§2.279 slices++ 原在註解內永不執行
            th.S = Int32Array.from(cpu.S); th.eip = r.eip; th.tls = new Map(unix.ctx.tls); th.replyQ = unix.replyQ;
            // busy-spin 等待合成（coop_spin.js）：連續 slice 無 PCM 產出＝輪詢游標／旗標，park 一小段讓主緒拿回牆鐘；產出 PCM 立刻重置。WINE_COOP_SPIN_PARK=0 關閉 A/B。
            if (process.env.WINE_COOP_SPIN_PARK !== '0' && r.reason === 'budget') {
              if (!th.spin) th.spin = createSpinState();
              const pcmNow = (globalThis.__faPcmStreams && globalThis.__faPcmStreams.stats().bytesIn) || 0;
              const sr = observeSpin(th.spin, { sliceMs: Date.now() - sliceT0, pcmDelta: pcmNow - (th.spinPcm0 || 0) });
              th.spinPcm0 = pcmNow;
              if (sr.parkMs > 0) { th.sleepUntil = Math.max(th.sleepUntil || 0, Date.now() + sr.parkMs); if (process.env.WINE_COOP_DEBUG) console.log('COOP spin park ' + sr.parkMs + 'ms level=' + th.spin.level + ' parks=' + th.spin.parks); }
            }
            if (process.env.WINE_COOP_DEBUG && (th.slices <= 5 || r.reason !== 'budget')) console.log('COOP slice#' + th.slices + ' reason=' + r.reason + ' eip=' + hx(r.eip));
            if (r.reason === 'halt') { th.state = 'done'; if (process.env.WINE_COOP_DEBUG) console.log('COOP thread done slices=' + th.slices); }
          } catch (e) {
            if (e && e.name === 'DeadlineError') throw e;
            if (e && e.name === 'CoopExit') {
              th.state = 'done'; if (process.env.WINE_COOP_DEBUG) console.log('COOP thread exit slices=' + th.slices + ' yields=' + (th.yields || 0));
              // terminate_thread 後 server 應喚醒等 thread handle 的主執行緒；切回 main current 後 poll 推進
              unix.srv.dv().setUint32(127648, savedSrvCurrent, true);
              const reaped = th.tid !== undefined && unix.reapCoopThread(th.tid, unix.coopExitCode || 0);
              unix.coopExitCode = 0;
              for (let i = 0; i < 5; i++) { const ms = unix.srv.poll(); if (process.env.WINE_COOP_DEBUG) console.log('COOP exit poll#' + i + ' ms=' + ms); }
              // 結束請求失敗時才退回合成喚醒，且只喚醒正在等這條 thread handle 的主執行緒
              if (!reaped) { console.log('COOP exit: 伺服端結束請求失敗，改用合成喚醒'); unix.threadExited(cpu.dv.getUint32(th.teb + 0x24, true)); }
            } else
            if (e && e.name === 'CoopYield' && th.state === 'runnable') {
              // 阻塞等待讓出：以 trap 快照重播該 syscall（reply 尚未到達才 yield，見 wsrv_host.js）；TLS/replyQ 保留執行緒現值
              const trap = globalThis.__coopTrap;
              if (trap) { th.S = trap.S; th.eip = trap.eip; th.trapName = trap.name; }
              th.tls = new Map(unix.ctx.tls); th.replyQ = unix.replyQ; th.yields = (th.yields || 0) + 1; th.pendingYield = true;
              // 有限時間等待讓出：只等喚醒回覆（含逾時）到達才恢復。提早重送系統呼叫會重算逾時、永遠不到期。
              th.retryMs = e.timed && th.waitQ ? 5000 : +(process.env.WINE_COOP_PENDING_MS || 500);
              if (e.sleepMs !== undefined && trap) {   // 純睡眠：不重播系統呼叫，時間到直接以 STATUS_SUCCESS 返回
                th.S[0] = 0; th.eip = TRAP + 2; th.pendingYield = false; th.sleepUntil = Date.now() + e.sleepMs;
              } else th.sleepUntil = 0;
              // §2.164 診斷：NtWaitForMultipleObjects 的 timeout 參數（esp+8 起：count,handles,type,alertable,timeoutPtr）；
              // yield+replay 會讓有限 timeout 永不過期（每次重播重算），連續 yield 達門檻改合成 STATUS_TIMEOUT 返回。
              if (trap && trap.name === 'NtWaitForMultipleObjects') {
                const esp = trap.S[4] >>> 0, dv2 = cpu.dv;
                const cnt = dv2.getUint32(esp + 8, true), hp = dv2.getUint32(esp + 12, true), tp = dv2.getUint32(esp + 24, true);
                const handles = Array.from({ length: Math.min(cnt, 4) }, (_, i) => dv2.getUint32(hp + 4 * i, true));
                const tmo = tp ? dv2.getBigInt64(tp, true).toString() : 'null';
                if (process.env.WINE_COOP_DEBUG) console.log('COOPWAIT yield#' + th.yields + ' cnt=' + cnt + ' handles=' + handles.join(',') + ' timeoutPtr=' + hx(tp) + ' timeout=' + tmo);
                const synthN = +(process.env.WINE_COOP_TIMEOUT_SYNTH || 0);
                th.sameWait = (th.lastWaitKey === handles.join(',') + ':' + tmo) ? (th.sameWait || 0) + 1 : 1;
                th.lastWaitKey = handles.join(',') + ':' + tmo;
                if (synthN && tp && th.sameWait >= synthN) {
                  th.S = Int32Array.from(trap.S); th.S[0] = 0x102; th.eip = TRAP + 2; th.pendingYield = false; th.sameWait = 0;
                  if (process.env.WINE_COOP_DEBUG) console.log('COOP synthesize STATUS_TIMEOUT after ' + synthN + ' yields handles=' + handles.join(','));
                }
              }
              if (process.env.WINE_COOP_DEBUG && (th.yields <= 5 || th.yields % 50 === 0)) console.log('COOP yield#' + th.yields + ' sliceMs=' + (Date.now() - (globalThis.__wineCoopSliceStart || Date.now())) + ' replay eip=' + hx(th.eip) + ' syscall=' + (trap && trap.name) + ' caller=' + (trap && trap.caller !== undefined ? hx(trap.caller) : '-'));
            } else {
            th.state = 'error';
            console.log('COOP thread error: ' + (e && e.message) + ' guestEip=' + (e && e.guestEip !== undefined ? hx(e.guestEip) : '-'));
            }
          } finally {
            cpu.S.set(savedS); unix.ctx.tls = savedTls; unix.replyQ = savedReplyQ; unix.ctx.tebValue = savedTeb; coopRunning = false; globalThis.__wineCoopRunning = false; globalThis.__wineCoopSliceStart = 0;
            unix.srv.dv().setUint32(127648, savedSrvCurrent, true);   // §2.164 還原主執行緒 current
          }
          return true;   // §2.199 本次真的跑了一個 coop slice（有進展）
        };
        { // 一次 hook 跑多緒：舊版一次只跑一緒，4 條 coop 緒輪一圈要 4 次 hook（忙時 40ms×4），音樂緒餓死。
          // 改為牆鐘預算內逐緒各跑一片（force=主緒等待中 16ms、非 force 8ms，WINE_COOP_HOOK_MS 可調，0=舊行為一片）。
          const coopOnce = globalThis.__wineCoopHook;
          globalThis.__wineCoopHook = (force, mainInstr) => {
            // 公平預算：非 force（主緒忙繪圖）一次 hook 總共最多 3ms、到期節流 10ms → coop 牆鐘占比上限約 23%；
            // 舊值 8ms/10ms 可達約 80%，音樂緒空轉餓死主緒（7fps）。force（主緒等待）維持 16ms 用閒置時間。
            // WINE_COOP_HOOK_MS 明確設定時照使用者值（同時作為單片上限）。
            const envBudget = process.env.WINE_COOP_HOOK_MS === undefined ? null : +process.env.WINE_COOP_HOOK_MS;
            const budget = envBudget === null ? (force ? 16 : 3) : envBudget;
            globalThis.__wineCoopSliceCapMs = envBudget === null ? (force ? 6 : 3) : envBudget;
            try {
              if (!coopOnce(force, mainInstr)) return false;
              const t0 = Date.now();
              for (let i = 1; i < Math.max(1, coopThreads.length) && Date.now() - t0 < budget; i++)
                if (!coopOnce(true, 0, true)) break;
              return true;
            } finally { globalThis.__wineCoopSliceCapMs = 0; }
          }; }
        if (process.env.WINE_COOP_DEBUG) console.log('COOP scheduler installed');
      }
    } else {
    cpu.dv.setUint32(PEB + 0x08, EXE_IMAGE_BASE, true);
    cpu.dv.setUint32(PEB + 0x0c, LDR, true);
    cpu.dv.setUint32(LDR + 0x00, 0x30, true);   // PEB_LDR_DATA.Length
    cpu.dv.setUint32(LDR + 0x04, 1, true);      // Initialized
    for (const off of [0x0c, 0x14, 0x1c]) {     // InLoadOrder／InMemoryOrder／InInitializationOrder：空的循環串列
      cpu.dv.setUint32(LDR + off, LDR + off, true);
      cpu.dv.setUint32(LDR + off + 4, LDR + off, true);
    }
    cpu.dv.setUint32(CTX + 0x00, 0x10007, true);           // ContextFlags＝CONTEXT_FULL
    cpu.dv.setUint32(CTX + 0x90, 0x3b, true);              // SegFs
    cpu.dv.setUint32(CTX + 0xb8, exe.entry, true);         // Eip
    cpu.dv.setUint32(CTX + 0xbc, 0x23, true);              // SegCs
    cpu.dv.setUint32(CTX + 0xc0, 0x202, true);             // EFlags
    cpu.dv.setUint32(CTX + 0xc4, STACK_TOP - 0x100, true); // Esp
    cpu.dv.setUint32(CTX + 0xc8, 0x2b, true);              // SegSs
    cpu.S[4] = STACK_TOP - 0x100 - 8;
    cpu.dv.setUint32(cpu.S[4], X.HALT, true);              // 返回哨兵
    cpu.dv.setUint32(cpu.S[4] + 4, CTX, true);             // LdrInitializeThunk 的第一個參數
    entry = ntdll.exports.LdrInitializeThunk;
    }
  } else {
    cpu.S[4] = STACK_TOP - 4; cpu.dv.setUint32(cpu.S[4], X.HALT, true);
  }
  // 除錯模式（DBG=1）：guest_debug.js 單步執行。環境變數：
  //   DBG_BP=0x401049,0x...   斷點（十六進位位址，逗號分隔）
  //   DBG_WATCH=0x...:len:label,...  watch 範圍（寫入事件報告是哪一條指令寫的）
  //   DBG_SCRIPT=path.js      模組匯出 onBreak(dbg, info)：可讀寫暫存器／記憶體／eip，回傳 'continue' 續跑；沒有腳本則停下
  const runDebug = (entryAddr) => {
    const { GuestDebugger } = require('./guest_debug.js');
    const hx = (v) => '0x' + (v >>> 0).toString(16);
    const dbg = new GuestDebugger(cpu, { halt: X.HALT, traceLimit: +(process.env.DBG_TRACE_N || 4096), ctlLimit: +(process.env.DBG_CTL_N || 200), ctlStop: !!process.env.DBG_CTL, ctlModules: process.env.DBG_CTL === '2' });   // DBG_TRACE_N：環狀軌跡長度（故障時 dump 印出末 40 條；要看更早的流程就加大）；DBG_CTL=1：控制轉移目標全零或未載入時停下；DBG_CTL_N：控制轉移環長度（預設 200）
    // 修補 API（DBG_SCRIPT 的 onBreak(dbg, info) 內可用；見 renderer/src/winewasm/wine-native/guest_debug.js 檔頭）：
    //   dbg.ctx.unix          UnixHost（M1_INIT 才有，否則 null）
    //   dbg.ctx.trace         TraceSink（TRACE_OUT 才有，否則 null）
    //   dbg.ctx.patchFile(絕對路徑, bytes)  覆寫覆蓋層檔案（例：/wineprefix/drive_c/windows/system32/x.dll）；開檔時讀到修補內容，宿主檔案不變
    dbg.ctx = {
      unix,
      trace: tsink,
      patchFile(absPath, bytes) {
        const hit = dbgOverlays.find((o) => absPath.startsWith(o.mount.replace(/\/$/, '') + '/'));
        if (!hit) throw new Error('patchFile：沒有覆蓋層掛載在 ' + absPath + ' 之下');
        hit.patch(absPath.slice(hit.mount.replace(/\/$/, '').length + 1), bytes);
        return hit;
      },
    };
    for (const a of (process.env.DBG_BP || '').split(',').filter(Boolean)) dbg.setBreak(parseInt(a, 16));
    for (const spec of (process.env.DBG_WATCH || '').split(',').filter(Boolean)) {
      const [a, l, lab] = spec.split(':');
      dbg.watch(parseInt(a, 16), parseInt(l, 16), lab || '');
    }
    // DBG_TRACE=dll!函式:參數個數,...　函式呼叫追蹤（進入記參數、返回記 eax）；符號在模組載入後才解析
    for (const spec of (process.env.DBG_TRACE || '').split(',').filter(Boolean)) {
      const i = spec.lastIndexOf(':');
      dbg.traceCall(spec.slice(0, i), parseInt(spec.slice(i + 1), 10));
    }
    const script = process.env.DBG_SCRIPT ? require(path.resolve(process.env.DBG_SCRIPT)) : null;
    const onBreak = (d, info) => {
      console.log('DBG break ' + hx(info.eip) + ' 第' + info.hits + '次 step ' + info.step);
      console.log(d.dump());
      return script && typeof script.onBreak === 'function' ? script.onBreak(d, info) : undefined;
    };
    console.log('DBG start entry=' + hx(entryAddr));
    const r = dbg.run(entryAddr, { onBreak });
    for (const ev of dbg.events) {
      console.log('DBG write ' + ev.label + ' @' + hx(ev.addr) + ' 由 eip ' + hx(ev.eip) + ' 寫入（step ' + ev.step + '）old=' +
        Buffer.from(ev.old).toString('hex') + ' new=' + Buffer.from(ev.new).toString('hex'));
    }
    console.log('DBG end reason=' + r.reason + ' eip=' + hx(r.eip) + ' steps=' + dbg.steps);
    // 控制轉移環形緩衝：觸發停止條件（DBG_CTL）或故障時印出（最舊到最新，最後一筆即進入壞區的那次轉移）
    if (r.reason === 'ctl' || r.reason === 'fault') console.log(dbg.dumpCtl());
    if (r.reason === 'ctl') {
      console.log(dbg.dump(20));
      for (const m of dbg.modules()) console.log('CTL 模組 ' + m.name + ' ' + hx(m.base) + '..' + hx(m.base + m.size));   // 觸發時的已載入模組表（判斷目標是否真的在外面）
      return;
    }
    if (r.reason === 'fault') { console.log(dbg.dump(40)); throw r.error; }   // 故障時印出最後 40 條指令（差分除錯器的指令軌跡）
    if (r.reason === 'break' || r.reason === 'steps') throw new Error('DBG 停在 ' + hx(r.eip) + '（未續跑）');
  };
  // 宿主加速（opts.accel 或 M1_ACCEL=1；預設關閉）：ntdll 的 strcmp／strlen／wcslen／wcscmp／memcpy／memmove／memset／memcmp 改以 JS 原生實作（x86_subset.js installAccel；位元組指紋不符就不攔截）。
  const ACCEL_ON = opts.accel !== undefined ? !!opts.accel : !!process.env.M1_ACCEL;
  if (ACCEL_ON && ntdll && ntdll.exports && ntdll.base !== undefined) {
    const acc = X.installAccel(cpu, ntdll, null);
    console.log("ACCEL 登記 " + acc.map.size + " 個函式；略過 " + JSON.stringify(acc.stats.skipped));
  }
  try {
    if (process.env.DBG) runDebug(entry);
    else if (process.env.SPINDBG) {   // 卡住時看客體 eip：每 SPINDBG 個指令的片段印一次（最多 12 次）
      let ev = entry, n = 0;
      for (;;) { const r = cpu.runSlice(ev, +process.env.SPINDBG); if (r.reason === 'halt') break; ev = r.eip; if (n++ < 12) console.log('SPIN eip=0x' + (r.eip >>> 0).toString(16), r.reason, 'caller=0x' + (lastCaller >>> 0).toString(16)); }
    } else if (opts.input || process.env.INPUT || opts.live) {
      // 輸入注入（§2.23）：客體可能在沒有系統呼叫的程式碼裡空轉（例如 PeekMessage 輪詢），cpu.run 不會回到宿主。
      // 因此切片執行（每切片 INPUT_SLICE 個指令，固定大小，結果可重現）；每個切片之後送出腳本的下一個事件。
      // 即時輸入用小切片、按時間讓出：閒置程式每次醒來只跑少量指令，固定大切片要累積很多次才讓得出事件迴圈（輸入因此延遲數十秒）
      const slice = +(opts.inputSlice || process.env.INPUT_SLICE || (opts.live ? 500 : 20000));
      sliceCut = opts.live ? createSliceCut(() => Date.now()) : null;
      const yielder = makeYielder(process.env.WINE_YIELD_MC !== '0');
      // SPINLOG=<ms>：卡住時的取樣器（除錯用，預設關閉）。每 <ms> 印一次最後切片的客體 eip、所在模組，以及堆疊上落在模組內的返回位址（呼叫鏈）。
      let lastR = null, nSlice = 0, spinTimer = null;
      if (process.env.SPINLOG) spinTimer = setInterval(() => {
        if (!lastR) return;
        const mods = ldrModules(cpu), eipv = lastR.eip >>> 0, sp = cpu.S[4] >>> 0;
        const rets = [];
        for (let k = 0; k < 96 && rets.length < 8; k++) { const w = cpu.dv.getUint32(sp + 4 * k, true) >>> 0; const d = describeAddr(mods, w); if (d !== "?") rets.push(d); }
        console.log("SPINLOG slices=" + nSlice + " reason=" + lastR.reason + " eip=0x" + eipv.toString(16) + " " + describeAddr(mods, eipv) + " esp=0x" + sp.toString(16) + " ret: " + rets.join(" <- "));
      }, +process.env.SPINLOG);
      if (opts.onReady) opts.onReady();   // 主迴圈開始，之後才有可存檔點
      let ev = entry, nPump = 0; if (unix.srv.inputDebug) console.log('PUMP start slice=' + slice + ' pending=' + unix.srv.inputPending());
      for (;;) {
        const budget = sliceCut ? sliceCut.budget(slice) : slice, r = cpu.runSlice(ev, budget); lastR = r; nSlice++; if (unix.srv.inputDebug && (++nPump <= 3 || r.reason !== 'budget')) console.log('PUMP slice#' + nPump + ' reason=' + r.reason + ' eip=0x' + (r.eip>>>0).toString(16));
        if (r.reason === 'halt') { if (spinTimer) clearInterval(spinTimer); break; }
        ev = r.eip;
        const ran = sliceCut ? sliceCut.end(budget) : budget; if (!ran) continue;   // 還不到可以停的地方（規則見 slice_cut.js）
        if (typeof __wineCoopHook === 'function') __wineCoopHook(false, ran);   // §2.163 切片間隙給協作式執行緒（內部 40ms 節流）
        if (unix && cpu.stopPoint) ev = cpu.stopPoint(ev);   // 存檔點：切片停點與協作執行緒都處理完，之後要用的狀態都在 cpu.runState 裡
        // 即時輸入：讓出事件迴圈（worker 的 onmessage 才能跑），再把新到的事件排進伺服端佇列
        if (opts.live) { if (Date.now() - lastYield < yielder.sliceMs) continue; await yielder.yield(); lastYield = Date.now(); for (const e of opts.live.drain()) unix.srv.inputEvents.push(e); unix.srv.feedLive(); }
        unix.srv.poll();          // 伺服端時間（KUSER_SHARED_DATA.TickCount，見 server/fd.c set_current_time）：客體空轉時也要前進，否則 peek_message 永遠不取伺服端訊息
        // 腳本輸入不在這裡送：事件在客體送 get_message（unix_host.js）或 pipe 上閒置等待（wsrv_host.js pipe_r）時才送，確保視窗已存在
      }
      yielder.close();
    } else { if (process.env.TEBDBG) console.log('TEB static', [0xbf8, 0xbfc, 0xc00].map((o) => '0x' + cpu.dv.getUint32(TEB + o, true).toString(16)).join(' '));
      // 主控台類型的程式（沒有即時輸入）：也要分段跑，隔 10 毫秒推進一次伺服端時間；一口氣跑到底的話 GetTickCount 整場都是 0，
      // 靠它計時或限時的程式（例如 d3d8test 的 12 秒上限）永遠等不到時間到
      let ev = entry;
      for (;;) {
        const r = cpu.runSlice(ev, 20000); if (r.reason === 'halt') break;
        if (r.reason === 'stopped') throw new Error('guest stopped by request at eip 0x' + (r.eip >>> 0).toString(16));
        ev = r.eip; const now = Date.now(); if (unix && now - lastYield >= 10) { lastYield = now; unix.srv.poll(); } if (unix && cpu.stopPoint) ev = cpu.stopPoint(ev);
      }
    }
  } catch (e) {
    // 錯誤回報：統一用除錯器的模組表（ldrModules，讀客體 PEB_LDR）把位址對回「模組名+0x偏移」。
    // eip：x86 直譯器回報的精確客體 eip（guestEip）；系統呼叫失敗時 eip 取呼叫者（lastCaller）。
    // 返回位址：堆疊頂；堆疊上落在模組內的字也標出模組名。讀不到模組表（非 REAL 路徑）時退回 PE 標頭往回掃。
    const eip = (e.guestEip !== undefined ? e.guestEip : (lastCaller !== null ? lastCaller : cpu.lastEip)) >>> 0;
    const mods = ldrModules(cpu);
    const scanPeOf = (x) => { let b = x & ~0xffff; for (let k = 0; k < 400 && b > 0x10000; k++, b -= 0x10000) if (cpu.dv.getUint16(b, true) === 0x5a4d) { let n = ''; try { const pe = b + cpu.dv.getUint32(b + 0x3c, true), ex = b + cpu.dv.getUint32(pe + 0x78, true); n = Buffer.from(new Uint8Array(cpu.dv.buffer, b + cpu.dv.getUint32(ex + 12, true), 16)).toString('latin1').split('\0')[0]; } catch (_) {} return n + '+0x' + (x - b).toString(16); } return '?'; };
    const where = (x) => { const d = describeAddr(mods, x); return d !== '?' || mods.length ? d : scanPeOf(x); };
    let best = null;
    for (const [n, a] of Object.entries(ntdll.exports)) if (a <= eip && (!best || a > best[1])) best = [n, a];
    let tail = '';
    try {
      const sp = cpu.S[4] >>> 0;
      const words = Array.from({ length: 10 }, (_, i) => cpu.dv.getUint32(sp + 4 * i, true) >>> 0);
      const fmt = (w) => { const d = where(w); return '0x' + w.toString(16) + (d !== '?' ? '(' + d + ')' : ''); };
      tail = ' | 返回位址在 ' + where(words[0]) + ' | esp 0x' + sp.toString(16) + ' 堆疊：' + words.map(fmt).join(' ');
    } catch (_) { tail = ''; }
    // 原始 stack 一併帶上：只留 message 會把 JS 宿主側錯誤（如 DataView 越界，§2.98）的發生點吃掉
    const origStack = e && e.stack ? '\n原始 stack:\n' + String(e.stack).split('\n').slice(0, 14).join('\n') : '';
    throw new Error(String(e.message || e) + ' | eip 0x' + eip.toString(16) + ' (' + where(eip) + ')' + (best ? ' (ntdll!' + best[0] + '+0x' + (eip - best[1]).toString(16) + ')' : '') +
      ' | 系統呼叫軌跡末 5 筆：' + trace.slice(-5).join('；') + tail + origStack);
  }
  if (REAL && unix) {   // 客體經 unix 側 NtWriteFile 寫出：內容落在伺服端登記的 capture fd（unix_host.js onSendmsg）
    const caps = [...unix.srv.fds.entries()].filter(([, o]) => o.t === 'capture');
    if (process.env.TRACE_TAIL) console.log('capture fds: ' + caps.map(([f, o]) => f + ':' + o.buf.length).join(' '));
    for (const [, o] of caps) stdout.push(Buffer.from(o.buf));
  }
  if (process.env.TRACE_TAIL) console.log('Nt 呼叫軌跡末 12 筆：' + trace.slice(-12).join('；') + ' | eip 0x' + (cpu.lastEip >>> 0).toString(16));
  return { stdout: Buffer.concat(stdout).toString('latin1'), exitCode, syscalls: sys.byName };
}

async function main() {
  const skelBytes = await buildSkel();
  const { exe, ntdll } = buildExe();
  const r = await runEmulator(skelBytes, exe, ntdll);
  console.log('emulator stdout: ' + JSON.stringify(r.stdout) + ' exit ' + r.exitCode + ' (derived ' + Object.keys(r.syscalls).length + ' Nt stubs)');
  if (process.env.M1_EXE) { console.log('M1_EXE 結束碼 ' + r.exitCode + '（不做 M0 輸出檢查）'); return; }
  const expected = 'M0: hello from PE ntdll via the wasm unix side\n';
  if (r.stdout !== expected) throw new Error('輸出不符，期望 ' + JSON.stringify(expected));
  if (r.exitCode !== 0) throw new Error('結束碼不是 0');
  console.log('M1 ok: PE ntdll.dll + shared memory + table-driven syscalls; stdout and exit code match');
  if (process.argv.includes('--native')) {
    const nat = HE.sh(`${WINE_ENV} ${WINE_NATIVE} ${WSL_WORK}/m0.exe`, { maxBuffer: 1 << 20 }).toString('latin1');
    console.log('native wine stdout: ' + JSON.stringify(nat));
    if (nat !== r.stdout) throw new Error('與原生 Wine 的輸出不同');
    console.log('native compare ok');
  }
}

if (require.main === module) main().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
module.exports = { runEmulator, coffRva, makeYielder };
