// Unix 側最小可達集合：把 wine_unix_obj 下的 .o 以 --gc-sections 連結，只保留自指定入口可達的函式，
// 並列出仍需要的匯入（即必須由宿主或墊片提供的函式）。用於 M1_INIT 的 hello 路徑（見 PLAN §18）。
// 用法：node unix_link.js [入口名 ...]（預設：NtOpenFile NtCreateFile NtWriteFile NtReadFile NtClose
//       NtAllocateVirtualMemory NtTerminateProcess server_init_process）
// 產出：$TMPDIR/unix_min.wasm、$TMPDIR/unix_min_imports.txt
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const REPO = path.resolve(__dirname, '../../../../..');
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
const OBJDIR = path.join(os.tmpdir(), 'wine_unix_obj');
const DEFAULT_ENTRIES = ['NtOpenFile', 'NtCreateFile', 'NtWriteFile', 'NtReadFile', 'NtClose',
  'NtAllocateVirtualMemory', 'NtTerminateProcess', 'server_init_process',
  'NtQueryVolumeInformationFile', 'NtOpenKey',
  'NtQuerySystemInformation', 'NtQueryInformationToken', 'NtCreateKey', 'NtClose', 'NtQueryValueKey',
  'NtQueryInformationProcess', 'NtQueryVirtualMemory',
  'virtual_adopt_guest_view', 'init_environment', 'unixcall_wine_dbg_write', 'unixcall_wine_server_call', 'NtFsControlFile',
  'NtInitializeNlsFiles', 'NtQueryDefaultLocale', 'NtGetNlsSectionPtr', 'NtQuerySection', 'NtOpenKeyEx', 'NtQueryAttributesFile', 'NtCreateFile', 'NtUnmapViewOfSection', 'NtWow64IsProcessorFeaturePresent', 'NtQueryInformationThread', 'NtGetNextThread', 'NtQuerySystemTime', 'NtWriteFile', 'NtTerminateProcess', 'NtTestAlert', 'NtSetValueKey', 'NtQuerySystemTime', 'NtCreateSection', 'NtMapViewOfSection', 'NtProtectVirtualMemory',
  'virtual_map_user_shared_data', 'init_cpu_info', 'init_files', 'init_startup_info', 'server_init_process_done', 'wasm_tail_a', 'wasm_load_ntdll', 'wasm_load_apiset', 'wasm_set_dll_dir', 'wasm_prepare_nls'];   // start_main_thread 的非靜態步驟（loader.c 順序，見 HANDOFF §2.5）   // 映像／NLS 區段（PLAN §18.4）   // PE→Unix 呼叫（UNIX_CALL_NAMES）   // M1 過渡：登錄模擬器映像區段（見 unix_probe.js 的 virtual.c 補丁）   // 與 m0_run.js 的 UNIX_SYSCALLS 一致（登錄：unix/registry.c，經 server open_key）   // RtlSetCurrentDirectory_U 的下一個系統呼叫（M1_INIT）

async function main() {
  const entries = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_ENTRIES;
  const { runLLVM } = await import(pathToFileURL(BUNDLE).href);
  const files = {};
  for (const f of fs.readdirSync(OBJDIR)) if (f.endsWith('.o')) files[f] = fs.readFileSync(path.join(OBJDIR, f));
  const log = [];
  const sink = (c) => { if (c && typeof c === 'object') log.push(Buffer.from(Object.values(c)).toString('utf8')); };
  // --import-memory：與 x86 客體共用線性記憶體（同 M0 的 unix_skel），指標直接可用；
  // 資料段與堆疊由 wasm-ld 置於低位址，客體的映像區自 0x00200000 起（見 m0_run.js 的版面）
  // UNIX_SHARED_MEMORY=1：正式重建 shared 版（env.memory 宣告 shared+maximum，只能餵 SAB-backed memory，
  // 與預設版互斥、需雙資產；物件須以 unix_probe.js UNIX_ATOMICS=1 的 -matomics -mbulk-memory 編譯）。
  // 預設仍產非 shared 版，shared guest RAM 由 unix_host.js 的 patchSharedMemoryImport 在載入時轉換。
  const SHARED = process.env.UNIX_SHARED_MEMORY === '1';
  const OUT_NAME = SHARED ? 'unix_min_shared.wasm' : 'unix_min.wasm';
  const args = ['wasm-ld', '--no-entry', '--import-memory', ...(SHARED ? ['--shared-memory', '--max-memory=2151677952'] : []), '--global-base=524288', '--allow-undefined', '--gc-sections', '--no-merge-data-segments',
    '--stack-first', '-z', 'stack-size=520192',   // 資料先、堆疊在資料之後：堆疊位址要 >= 0x10000（Wine 以「高 16 位元為 0」判斷 IS_INTRESOURCE；堆疊在 0..64K 內會被當成資源編號／原子）
    '--export=__heap_base', '--export=__data_end', '--export=__stack_pointer',
    // config_dir（loader.c）：由 loader 的 init_paths 設定；宿主以此匯出的位址代為設定（見 unix_host.js）
    '--export=config_dir',
    '--export=user_name',   // loader.c：WINEUSERNAME 的來源（原生由 init_paths 以 getenv("USER") 設定）；宿主以 unix_host.js 代為設定
    '--export=data_dir',
    '--export=pLdrInitializeThunk', '--export=pRtlUserThreadStart', '--export=pKiUserCallbackDispatcher',   // load_ntdll_functions 的結果（PE ntdll 的位址）：宿主據此啟動執行緒（signal_i386.c call_init_thunk）
    '--export=peb',   // env.c：PEB 指標（原生由 virtual_alloc_first_teb 設定；宿主以 UnixHost.setPeb 代為設定）
    '--export-table', '--export=KeServiceDescriptorTable', '--export=__wine_unix_call_funcs',   // win32u 的 Unix 側（連進本模組；virtual.c 補丁取用，保證不被 gc）
    '--export=main_argc', '--export=main_argv',   // env.c：__wine_main 設定的命令列（argv[1]＝要執行的 exe）；宿主代為設定（unix_host.js setMainArgv）   // data_dir（loader.c）：NLS 等資料檔的根（DATADIR/wine）；宿主設為 /usr/share/wine（覆蓋層掛載點）
    ...entries.map((e) => '--export=' + e),
    // 其餘的 Nt 系統呼叫（nt_syscalls.json：ntsyscalls.h 的 32 位元清單）：unix 側有定義就匯出，供 m0_run.js 的通用轉交使用
    ...Object.keys(require('./nt_syscalls.json')).filter((n) => !entries.includes(n)).map((n) => '--export-if-defined=' + n),
    ...Object.keys(files), '-o', OUT_NAME];
  const res = await runLLVM(args, files, { stderr: sink, stdout: sink });
  const outPath = path.join(os.tmpdir(), OUT_NAME);
  fs.writeFileSync(outPath, Buffer.from(res[OUT_NAME]));
  const mod = new WebAssembly.Module(res[OUT_NAME]);
  const imps = WebAssembly.Module.imports(mod).filter((i) => i.kind === 'function');
  const exps = WebAssembly.Module.exports(mod).filter((e) => e.kind === 'function');
  fs.writeFileSync(path.join(os.tmpdir(), 'unix_min_imports.txt'), imps.map((i) => i.module + '.' + i.name).join('\n') + '\n');
  console.log(`入口 ${entries.length} 個，保留匯出 ${exps.length} 個，需要的匯入 ${imps.length} 個 -> ${outPath}`);
  for (const i of imps) console.log('  import ' + i.module + '.' + i.name);
}

main().catch((e) => { console.error('連結失敗：' + e.message); process.exit(1); });
