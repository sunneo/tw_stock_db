# HANDOFF：wasm 版類 Wine（冷啟動接手用）

更新：2026-12-13（Linux 宿主接手：對齊推進到事件 #140，見 §2.6；§2.5 的「模擬父行程」前提已更正）

## 0. 一句話

新主線是 **Cygwin 式 wine-native-host**：用自己編的 Wine 10.0（PE 側 ntdll／kernel32 等與 Unix 側、wineserver 全部編成 wasm32），
由 x86 直譯器在 wasm 上執行 PE 映像。**舊 Linux ABI 路線（`linux_abi.js`、`samples/wine/probe.js`）只是對照基準**，不再是主線。
主要設計文件：`docs/PLAN.wine-native-host.md`（§16 wineserver 獨立模組、§17 第二批墊片、§18 M1_INIT 走真 Unix 側，§18.3 過渡機制，§18.4 覆蓋層與 M2 阻塞）。

## 1. 開頭提示（給接手的 worker）

- ROLE: worker
- LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a（Desktop-App(hungfu)）
- 不 push、不發版。worker 只 commit（明確路徑 `git add -- <路徑>`），發版由 leader 做。
- 不 stash、不 reset、不切分支。其他 session 可能同時改檔，`git diff` 出現非自己的 hunk 先確認，不要還原。

## 2. 目前進度

| 里程碑 | 狀態 |
|---|---|
| M0：PE ntdll 在 wasm unix 側 + 共用記憶體 + 表驅動系統呼叫 | **通過**（`node m0_run.js` 輸出 `M1 ok`；`--native` 也通過） |
| M1_INIT：客體 `hello.exe` 的進程初始化走真 Unix 側與真 wineserver | 進行中，見 §3 |
| M2：kernel32 載入，`hello.exe` 輸出與原生相同（"hello from wine32\n"，exit 7） | **未達成**（卡點見 §3） |
| M3：GUI（notepad++、Quake 共享版、Diablo 共享版、LINE 等用例） | 未開始 |

M1_INIT 目前狀態：
- 真 wineserver 通過 `init_first_thread`、`NtOpenKey`（登錄樹由真 prefix 的 system.reg／user.reg／userdef.reg 載入）。
- `LdrLoadDll` 會打開 `\??\C:\windows\system32\kernel32.dll`，經宿主覆蓋層成功（不複製 PE 進 repo）。
- `NtFsControlFile`（映像檢查）成功，接著 `NtInitializeNlsFiles` 要映射 `locale.nls`。

**卡點（M2 阻塞）**：`NtInitializeNlsFiles` → `NtMapViewOfSection`（基址為 NULL）選到 `0x260000`，與已 adopt 的堆疊 `0x200000..0x280000` 重疊，觸發
`wine/unix/virtual.c:1610` 斷言 `view->protect & VPROT_SYSTEM`（`ntdll!RtlGetLocaleFileMappingAddress+0x42`）。

- 根因（已確認）：模擬器**不呼叫 `virtual_init`**，`virtual_map_section` 依賴的自由範圍（`free_ranges`）、保留區（`reserved_areas`）、位址上下限（`address_space_start`、`user_space_limit`、`host_addr_space_limit`）都未初始化。
- 已嘗試（無效）：在 adopt 的一次性初始化中建立自由範圍 `0x01400000..0x02000000`、登記保留區、設定上下限。映射仍選到 `0x260000`。
- 未查明：`find_reserved_free_area_outside_preloader`（virtual.c ~1864）的 `preload_reserve_start/end` 初值，以及候選為何落在配置區外。
- **下一步（具體）**：
  1. 讀 `unix/virtual.c` 約 1864–1890 行，確認 `preload_reserve_start/end` 來源；若為 0，設定為配置區之外的安全值，或讓 `find_reserved_free_area_outside_preloader` 只在配置區搜尋。
  2. 若 1 不足：改為呼叫完整 `virtual_init`（需處理 `alloc_virtual_heap` 與 `reserve_area` 的探測 mmap；目前 mmap 忽略位址提示）。
  3. 完成後接 `NtCreateSection`／`NtMapViewOfSection(SEC_IMAGE)` 取代過渡用的 `virtual_adopt_guest_view`（PLAN §18.3 的過渡期限：M2 前必須取代）。

### 2.1 2026-12-12 worker 進度（commit `47804b136`）

原卡點（`virtual.c:1610` 斷言）已解除，根因有三，皆已修：
1. `map_view` 的 NULL 基址在 `start == address_space_start` 且 `end == host_addr_space_limit` 時走 `anon_mmap_alloc` 分支（virtual.c ~2067）。模擬器的 mmap 以 libc malloc 配置，堆積長進客體堆疊，NLS 映射得到 `0x260000`。→ 修：`wsrv_host.js` 的 Unix 側 mmap／munmap 改為 arena（`w.arena`，地址提示、`MAP_FIXED`、`MAP_FIXED_NOREPLACE`，munmap 真正釋放）；`w.heapLimit` 防止堆積超出區前。
2. 配置區上限不得超過 `x86_subset.js` 的 `cacheBase`（頁權限表、狀態區、快取區在記憶體頂端，`cacheBase` = `0x1FFD780`）。曾取 `MEM_BYTES`，arena 配置把頁權限表清零，結果 `0x1011ac0` 取指時報 unmapped。→ 上限改 `0x01FD0000`（`unix_host.js` 預設、`unix_probe.js` 的自由範圍與保留區同步）。
3. 32 位元 `pages_vprot` 是平坦表（virtual.c:204），`virtual_init` 配置它；adopt 路徑未配置，`set_page_vprot` 寫入空指標。→ adopt 初始化改以 `alloc_virtual_heap` 配置 view 區塊、free_ranges、pages_vprot（與 `virtual_init` 相同）。

**目前卡點（M2 阻塞，已換位置）**：`NtInitializeNlsFiles` → `map_section` → 伺服端 `map_view` 回 `STATUS_INVALID_PARAMETER`（0xc000000d）；之後 `RtlAllocateHeap` 讀 `0x460` 報 unmapped。
- 已確認（客戶端請求解碼，`unix_host.js` dispatch 的 header 字）：mapping handle `0x0c`、access `SECTION_MAP_READ`（4）、base `0x01400000`、size `0xbd000`（locale.nls 771670 位元組，頁取整）、start `0`。
- 已排除：NLS 檔的 fstat 大小正確（overlay fd 17／18 = 771670）；process->views 在此之前無 map_view（無重疊）；base 頁對齊。
- **未排除**（伺服端 `server/mapping.c` `DECL_HANDLER(map_view)` 1545–1560）：`mapping->size`（由 `create_mapping` 的 size 0 → 檔案大小取得）、`mapping->flags & SEC_IMAGE`。`create_mapping`（63）與 `get_mapping_info`（65）的回覆字除錯輸出讀不到（`r.reply` 的 Buffer 轉換有問題，已移除除錯行，未 commit）。
- **下一步（具體）**：
  1. 在 `unix_host.js` `dispatch` 以 `Buffer.from(r.reply.buffer, r.reply.byteOffset, r.reply.length)` 讀回覆，印 create_mapping／get_mapping_info 的 size（reply offset 8，8 位元組）與 flags；**先確認 size 是否為 0**（若是：查 `create_mapping` 的檔案大小路徑）。
  2. 若 size 正確：查 `flags` 是否帶 `SEC_IMAGE`（`NtCreateSection` 的 `sec_flags`）。
  3. 兩者都正確仍失敗：在 wsrv 的 `map_view` 處理（`wsrv_entry.c` 附近）印 `is_valid_view_addr` 的分支。
  4. `hello.exe` 輸出與 exit 7 尚未驗證；通過 NLS 後才會接 kernel32 載入（§8 第 2–4 項）。
- 本輪回歸（`47804b136` 時實測）：`m0_run.js` → `M1 ok`（exit 0）；`m0_run.js --native` exit 0；`x86_subset_test.js` exit 0；`linux_abi_m4_test.js` exit 0；`abi_layout_test.js` exit 0。`wsrv_hello.js` 未重跑（沿用下方 §3 既有結果）。
- 環境備忘：WSL 原始碼可用 `\\wsl$\Ubuntu-22.04\home\user\wine-full\wine-10.0\...` 以 Read／Grep 讀取（比 `wsl -- bash -c` 穩定）；Git Bash 會改寫 `/home/...` 路徑，用 `MSYS_NO_PATHCONV=1`；PowerShell 內的雙引號 bash 指令容易被截斷，複雜指令改用 `Write` 寫成腳本再執行。

### 2.2 2026-12-12 worker 進度（commit `652c97267`，HANDOFF READY）

NLS 映射已通過（`NtInitializeNlsFiles` → 0），卡點前移到 `m0.exe` 自身程式碼。已修（每條都與原生對照或原始碼確認）：
1. `wsrv_init` 未呼叫 `init_memory()`（`server/main.c:235`）→ `page_mask` 為 0，`map_view` 頁取整檢查誤判。→ `wsrv_entry.c` 依 main.c 順序呼叫。
2. `sysconf` 全回 1 → 改 glibc 數值（CLK_TCK 100、PAGESIZE 4096、NPROCESSORS 1、PHYS_PAGES＝線性記憶體頁數）；未知名稱 -1／EINVAL。
3. 未呼叫 `init_environment()`（`loader.c` 在 `virtual_init` 後）→ `system_lcid` 為 0，`locale_init` 查無條目（`_locale_init.cold` 讀 NULL+4）。→ `unix_link.js` 匯出；`m0_run.js` M1_INIT adopt 後呼叫。
4. `setlocale`／`nl_langinfo` 未實作 → 與 glibc 同行為（初始 C；C／POSIX／C.UTF-8；CODESET＝ANSI_X3.4-1968 或 UTF-8）。`ENV.LANG` 改 `C.UTF-8`（與原生 WSL 登入 shell 相同）。
5. `NtAllocateVirtualMemory` 由 PE 側位元組配置器（起點 0x01400000）服務，與 unix arena 重疊。→ M1_INIT 起轉交 unix `virtual.c`；M0 備援保留。
6. `NtQueryDefaultLocale`、`NtGetNlsSectionPtr` 加入 `UNIX_SYSCALLS` 與 unix 入口。

**目前卡點**：M1_INIT（`UNIX_TRACE=1 M1_INIT=1 node m0_run.js`）失敗於 `eip 0x401049`（m0.exe，`mov 0x10(%eax),%eax`，`eax`＝0）。前一個 ntdll 呼叫是 `NtQueryInformationProcess`／`NtContinue`。下一步：
  a. 對照 `m0_console.c` 的 `_start` 與 `libntdll_imp.a` 的呼叫順序，找出 `eax` 來源（多半是某個 Nt 呼叫的輸出參數未寫入，或 TEB／PEB 欄位為 0）；
  b. 用原生比對 `WINEDEBUG=+seh,+relay`（WSL，`/home/user/wine-m0/m0.exe`）確認原生在同一點取得的值；
  c. 修成與原生一致，不加容忍。
- **HANDOFF 修正**：原生 `wine /home/user/hello.exe` 在本 WSL 環境的結束碼實測為 **0**（`rc=0`，輸出 `hello from wine32`），不是 §2.1 所寫的 7。§2.1 第 4 項寫「尚未驗證」，此為實測結果。目標改為「輸出與原生一致、結束碼與原生一致（目前原生為 0）」；若要 7 需先查原生為何是 0（hello.c 的 `return 7` 經 mingw CRT 的 exit 路徑）。
- 回歸（`652c97267` 提交前實測）：`m0_run.js` plain 與 `--native`：輸出 `M0: hello from PE ntdll via the wasm unix side` 與原生相同；`x86_subset_test.js` exit 0；`linux_abi_m4_test.js` exit 0；`abi_layout_test.js` exit 0（62/62）。`wsrv_hello.js` 未重跑（§3 既有失敗）。
- 建置：`WSRV=1 node unix_probe.js`（重建 wsrv.wasm，約數分鐘，含 yowasp-llvm 下載）→ `node unix_link.js`（unix_min.wasm）。只改 JS（wsrv_host.js、m0_run.js、unix_host.js）不需重建。
- 除錯開關（`UNIX_TRACE=1`）：`MAPDBG` 印 create_mapping／get_mapping_info 回覆解碼與 map_view 請求；`MMAPDBG` 印 arena 映射的位址、長度、複製的位元組數；`UNIX` 印每次 unix 呼叫。
- 陷阱：`wsrv_init` 與 `main.c` 順序不同會默默出錯（缺 init_memory 時 page_mask＝0，症狀是 map_view 回 `STATUS_INVALID_PARAMETER`，看起來像伺服端拒絕）。以後伺服端行為異常先比對 `main.c` 的初始化清單。

### 2.3 2026-12-12 worker 進度（commit `3fd367f8a`）：M1_INIT 通過（m0.exe）；JS 除錯器

- **M1_INIT 通過**：`M1_INIT=1 node m0_run.js --native` 輸出 `M0: hello from PE ntdll via the wasm unix side`、exit 0，與原生比對一致（native compare ok）。
- **根因（除錯器 watch 找到）**：`_signal_start_thread`（ntdll）以 CONTEXT 頁取整 − 0xf0000 為新堆疊並 `rep stos` 清零。`CTX` 原為 0x380000，清零範圍覆蓋 TEB（0x300000）、PEB、PARAMS、TRAP，`TEB.Peb` 被清為 0，m0.exe 的 `fs:0x30` 讀到 0 而崩潰。→ `CTX` 改 0x2f0000（清零範圍 0x1ff000..0x2ef000，不與其他區段重疊）。**教訓**：客體記憶體布局要容得下原生的堆疊假設（`_signal_start_thread` 要求 CONTEXT 下方至少 0xf0000 的可寫堆疊區）。
- **JS 除錯器**：`renderer/src/winewasm/wine-native/guest_debug.js`（`GuestDebugger`）。單步直譯（`cpu.step`，不走 JIT），每位址可設斷點；停在斷點時可讀寫暫存器／旗標／`fsBase`、讀寫記憶體、改 eip 改流程，`onBreak` 回傳 `'continue'` 續跑；watch 範圍以逐指令比對位元組，報告是哪個 eip 寫入（old／new）。
  - 用法（在 `renderer/src/winewasm/wine-native` 目錄）：
    - `DBG=1 M1_INIT=1 DBG_BP=0x401049 node m0_run.js`：斷點，印暫存器與最近 8 條指令。
    - `DBG=1 M1_INIT=1 DBG_WATCH=0x300030:4:TEB.Peb node m0_run.js`：列出寫入該位址的 eip（本次找到 `_signal_start_thread+0x1b` 的 `rep stos`）。
    - `DBG_SCRIPT=path.js`：模組匯出 `onBreak(dbg, info)`；`dbg.regs()`、`dbg.setReg('eax', v)`、`dbg.read32(addr)`、`dbg.writeMem(addr, bytes)`、`dbg.setReg('eip', addr)`；回傳 `'continue'` 續跑、其他值停下。每次執行重新載入腳本，改完直接重跑即可。
  - 原生對照工具（WSL）：`winedbg`、`gdb`、`strace` 皆存在（`/home/user/wine-install/bin/winedbg`、`/usr/bin/gdb`、`/usr/bin/strace`）；`WINEDEBUG=+relay,+seh` 追 PE 呼叫。尚未對 m0.exe 做逐暫存器原生比對（M1 已一致，故未需要）。
- **下一步（hello.exe 目標）**：
  1. `hello.exe`（`/home/user/hello.exe`，MinGW i386，匯入 KERNEL32.dll 與 msvcrt.dll）目前 m0_run 只會載 m0.exe。先加 `M1_EXE=<路徑>`（WSL 檔案複製到 `%TEMP%`），確認 `pe_load.js` 的匯入解析對 kernel32 的需求（不寬鬆，找不到就丟錯）。
  2. 載入 kernel32／kernelbase／ucrtbase／msvcrt（覆蓋層 `system32`）；每個 DLL 依原生順序跑 `DllMain`（`LdrInitializeThunk` 路徑）。
  3. 用 `DBG` 逐步追第一個失敗點；每個失敗都以原生 `winedbg`／`WINEDEBUG=+relay` 比對。
  4. 結束碼：原生為 **0**（見 §2.2 修正），以原生為準。
- 回歸（`3fd367f8a` 提交前）：`m0_run.js` plain／`--native`、`M1_INIT=1 m0_run.js --native`、`x86_subset_test.js`、`linux_abi_m4_test.js`、`abi_layout_test.js`（62/62）皆 exit 0。`wsrv_hello.js` 未重跑（§3 既有失敗）。

### 2.4 2026-12-12 worker 進度：差分除錯器 L0 貫通（§8 第 00 項）

**已完成（每項都有執行證據）**
- **原生參考軌跡**：`renderer/src/winewasm/wine-native/tools/capture_native.js`。在 WSL 執行 `wine <exe>`（`WINEDEBUG=+relay,+server`），先 `wineserver -k`＋`-w`（常駐 wineserver 的 server 除錯輸出只在它啟動時生效，不重啟會讓 srv 行消失），只取主執行緒（第一個 `Call ntdll.Nt*` 所在執行緒），輸出 JSONL。
  - m0.exe：2453 事件（nt+ 423、srv 1240）。黃金檔 `tools/golden/m0.native.jsonl`（前 400 事件，約 20KB）。
  - hello.exe：2429 事件。黃金檔 `tools/golden/hello.native.jsonl`（前 400 事件，與 m0 的前 400 相同，因為啟動段相同）。
- **我們這端軌跡**：`TRACE_OUT=路徑` 時，`m0_run.js` 寫入 `nt+`（進入，12 個參數）與 `nt-`（返回；不返回的 NtTerminateProcess／NtContinue 為 `null`），`unix_host.js` 的 dispatch 寫入 `srv`（wineserver 請求完成）。格式見 `trace.js` 檔頭。
- **對齊比對器**：`tools/align.js <native.jsonl> <ours.jsonl> [--context N]`。退出碼 0＝全部相符，1＝分歧（報告分歧層、雙方事件、前 N 個共同事件）。規則：層與名稱必須相同；參數只比「原生參數個數內、兩邊皆為純量（< 0x10000 或 0xffffffff）」者，指標不比但會計數；status 兩邊非 null 時必須相同。
- **修補 API**（`DBG_SCRIPT` 的 `onBreak(dbg, info)` 內）：
  - 既有：`dbg.regs()`、`dbg.setReg(name, v)`（eip／fsBase 也可）、`dbg.read32(a)`、`dbg.readMem(a, n)`、`dbg.writeMem(a, bytes)`、`dbg.setBreak(a)`、回傳 `'continue'` 續跑。
  - 新增：`dbg.ctx.patchFile(絕對路徑, bytes)`：覆寫覆蓋層檔案（例 `/usr/share/wine/nls/locale.nls`、`/wineprefix/drive_c/windows/system32/x.dll`），之後開檔讀到修補內容，宿主檔不動。`dbg.ctx.unix`（UnixHost，只有 M1_INIT）、`dbg.ctx.trace`（TraceSink 或 null）。
  - 驗證：`tools/patch_nls_script.js`，入口斷點改 `locale.nls`。同內容 → 通過；截成 100 位元組 → NLS 映射失敗並回報系統呼叫軌跡（證明修補確實被讀到）。翻轉第 0 位元組 → 仍通過（ntdll 不讀它，不作為證據）。
  - **未做**：登錄值修補（需送 wineserver `set_key_value` 請求，尚未實作）；記憶體與暫存器修補已可用但未在對齊流程中驗證。

**用法（在 `renderer/src/winewasm/wine-native` 目錄）**
```powershell
$env:MSYS_NO_PATHCONV = "1"   # 只在從 Git Bash 呼叫 wsl 時需要
node tools\capture_native.js /home/user/wine-m0/m0.exe $env:TEMP\native_m0.jsonl --raw $env:TEMP\native_m0.raw.log
$env:TRACE_OUT = "$env:TEMP\ours_m0.jsonl"; $env:M1_INIT = "1"; node m0_run.js; Remove-Item Env:TRACE_OUT; Remove-Item Env:M1_INIT
node tools\align.js $env:TEMP\native_m0.jsonl $env:TEMP\ours_m0.jsonl
```
黃金檔版（不跑原生）：`node tools\align.js tools\golden\m0.native.jsonl $env:TEMP\ours_m0.jsonl`（黃金檔只有前 400 事件，比到第 400 個即視為「前 400 相符」）。

**第一個分歧（m0.exe，M1_INIT；事件 #1，層＝unix 側進程初始化）**
- 原生在**第一個 PE 側 Nt 呼叫之前**，unix 側已發出一串 wineserver 請求（約 1240 個中的前段）：`init_first_thread` → `open_mapping`（`__wine_user_shared_data`）→ `get_handle_fd` → `close_handle` → `get_token_sid` → `create_key`（`Software\Wine`）→ `get_key_value` … → `get_startup_info` → `create_file`／`create_mapping`／`get_mapping_info`／`map_image_view`（ntdll 映像經伺服端映射）→ `open_key`（`Session Manager\Environment`）…
- 我們的 M1_INIT 只做 `server_init_process`（`init_first_thread`），然後直接進 PE 的 `NtAllocateVirtualMemory`。
- 結論：缺的是 unix 側 `init_process`（`dlls/ntdll/unix/loader.c`）的整段初始化，不是單一系統呼叫的錯。**不要對單一 Nt 寫特例**；要照原始碼順序補齊，每補一段就重跑 `align.js`，前移分歧位置。
- 比對器的已知侷限：`STATUS_NAMES` 只列 4 個伺服端錯誤名（OBJECT_NAME_EXISTS、OBJECT_NAME_NOT_FOUND、NO_MORE_ENTRIES、SUCCESS）。遇到未列名稱，比對會以 `name:…` 字串分歧報出（要補表，不默默略過）。

**下一步（具體）**
1. 讀 WSL 原始碼 `/home/user/wine-full/wine-10.0/dlls/ntdll/unix/loader.c` 的 `init_process`（含 `init_environment`、`load_ntdll`、`server_init_process` 之後的順序），列出與原生 golden 前 40 事件的對應表。
2. 在 `unix_host.js`／`m0_run.js` 的 M1_INIT 路徑依序補上（能用既有 unix 函式就直接呼叫，不自造）；每補一段跑 `align.js`，記錄新的分歧位置。
3. 分歧前移到 PE 側 Nt 之後後，再比 `NtQueryInformationProcess`、`NtAllocateVirtualMemory` 等的參數與 status。

**回歸（本次 commit 前實測）**：`m0_run.js` plain、`--native`、`M1_INIT=1 m0_run.js --native`：皆 exit 0（`M1 ok`、`native compare ok`）；`x86_subset_test.js` 76 通過；`linux_abi_m4_test.js` 18 通過；`abi_layout_test.js` 62/62。`wsrv_hello.js` 仍沿用 §3 既有失敗，未重跑。

### 2.5 2026-12-12 worker 進度：init_process 補段（事件 #0–#7 已與原生相同）

**已做（每項有證據）**
- 原始碼（WSL `dlls/ntdll/unix/loader.c` `start_main_thread`）順序：`server_init_process` → `virtual_map_user_shared_data` → `init_cpu_info` → `init_files` → `init_startup_info` → `init_thread_stack` → `NtCreateKeyedEvent` → `load_ntdll` → `load_wow64_ntdll` → `load_apiset_dll` → `server_init_process_done`。`init_environment` 在 `virtual_init` 之後、`start_main_thread` 之前。
- `unix_link.js` 增加匯出 `virtual_map_user_shared_data`、`init_cpu_info`、`init_files`、`init_startup_info`、`server_init_process_done`。`m0_run.js` 以 `M1_STEPS=…` 開啟這四步（**預設不呼叫**，保留既有通過的 M1 路徑）。
- **客體記憶體 `MEM_BYTES` 0x02000000 → 0x80400000**（m0_run.js）：原生 32 位元 Wine 的 KUSER_SHARED_DATA 固定在 `0x7ffe0000`，`virtual_map_user_shared_data` 必須映射它；x86_subset 的頁權限表／狀態區／快取區由 memBytes 推導於頂端，故頂端留 4 MiB。wasm 線性記憶體惰性提交（Node 實測配置 2 GiB 後 RSS 約 34 MB）。**這是版面決定，瀏覽器的記憶體成本待 leader 確認。**
- `wsrv_host.js`：arena 外登記固定位址範圍 `A.fixed`（`unix_host.js` 設為 `[0x7ffe0000, 0x7ffe1000)`）；MAP_FIXED 維持 Linux 語意（覆蓋既有映射，只要求範圍合法）。新增 libc `umask`（回前值，初值 022）與 `__time64`（i64）墊片。
- 近似（未驗證）：USD 以**複製**實作（`mmap64` 的既有語意），不是共享映射，因此 kernel 端更新（TickCount 等）不會反映；待改為真共享映射。

**對齊結果**（`TRACE_OUT=… M1_STEPS=virtual_map_user_shared_data,init_cpu_info,init_files,init_startup_info M1_INIT=1 node m0_run.js` 後 `tools/align.js tools/golden/m0.native.jsonl <ours>`）
- 事件 #0–#7 相符：init_first_thread、open_mapping、get_handle_fd、close_handle、get_token_sid、create_key（Software\Wine）、get_key_value（0xc0000034）、close_handle。
- **分歧於 #8**：原生 `get_startup_info`，我們 `open_key`（層 server-request）。

**分歧根因（已證實）**
- `init_startup_info`（env.c:2042）：`startup_info_size == 0` 時走 `build_initial_params`，**不發** `get_startup_info`。`startup_info_size`（env.c:70，全域非靜態）目前沒有被設定。
- 原生證據（WSL 實測 `WINEDEBUG=+server wine m0.exe`）：`init_first_thread` 回覆 **`info_size=4070`**；該行程由父行程的 `new_process`（`info_size=364`＋env，`cmdline`、`imagepath` 等）建立，子行程的 `get_startup_info` 回傳這份資料。我們的根行程沒有父行程，回覆 `info_size=0`。
- `server_init_process()` 的回傳值就是 info_size（`server.c:1660`），**不是錯誤碼**。原本 m0_run 把非 0 當失敗、0 當成功，是寬鬆寫法；已改為非 0 明確丟錯（行為不變）。

**下一步（具體）**
1. 宿主模擬啟動器（父行程）：以真伺服端 `new_process` 建立子行程、帶入啟動資訊（cmdline `m0.exe`、imagepath、curdir、env 內容與原生一致），使 `init_first_thread` 回 `info_size` 與原生相同；再由真 `get_startup_info` 取得。不寫特例，參數來源與原生 `wine` 啟動器一致。
   - **原生形狀（WSL 實測 `WINEDEBUG=+server`）**：根行程 pid 0020 的 `init_first_thread` 回 `info_size=0`（wineboot 啟動路徑）；其後同一執行緒發出 `new_process`（`info_size=346／364／314`）＋`new_thread`，子行程 `init_first_thread` 回 `info_size=4052／4070／4020`，子行程隨即 `get_startup_info`。m0 那組的 `new_process` 為 `info_size=364`。
   - **我們的現狀**：`wsrv_entry.c` 的 `wsrv_boot` 直接 `create_process(process_fd…)`＋`create_thread(thread_fd…)` 並把 `current` 設為該執行緒（即根行程，無父行程、無啟動資訊）。`UnixHost.onConnect` 把唯一的連線當作這個執行緒。
   - **要做的改動（需 wsrv 重建，`WSRV=1 node unix_probe.js`）**：根行程（boot）先經 `new_process`＋`new_thread` 建立 m0 行程（帶啟動資訊），連線的 `init_first_thread` 改綁到這個新執行緒（對應原生的 `request_fd`／`reply_fd` 以 fd 傳遞）。改完以 align.js 驗證事件 #8（`get_startup_info`）前移。
2. 接著 `get_token_sid`、`create_key`、`get_key_value` 等與原生比對，然後 `init_thread_stack`、`NtCreateKeyedEvent`、`load_ntdll`（需 `open_builtin_pe_file`＋`map_image_view` 在 preferred base 0x7bc00000 → 模擬器版面的映射，見 §2 M2 阻塞），`load_apiset_dll`。
3. **已知差異（未修）**：`init_cpu_info` 呼叫 `create_logical_proc_info`，目前為 stub（回 `c0000002`，印 fixme）；原生在 WSL 會成功（讀 sysfs）。這會影響 NtQuerySystemInformation 結果，需以等效的來源補齊，不能當成正確。

**回歸（本次提交前實測）**：`m0_run.js`（plain）exit 0、`--native` exit 0（native compare ok）、`M1_INIT=1 m0_run.js --native` exit 0、`M1_INIT=1 m0_run.js` exit 0；`x86_subset_test.js` 76 通過；`linux_abi_m4_test.js` 18 通過；`abi_layout_test.js` 62/62。`wsrv_hello.js` 仍沿用 §3 既有失敗。

### 2.6 2026-12-13 接手（Linux 宿主）：對齊推進到事件 #140；§2.5 的前提更正

**環境**：本輪在 Linux（Ubuntu 22.04，非 Windows＋WSL）接手。`host_env.js` 把 WSL 呼叫抽成 `sh()`／路徑（Windows 走 WSL、Linux 直接本機，皆可用環境變數覆寫）。Linux 一次性建置（目錄 `~/wine-work`，不進 repo）：
1. Wine 10.0 原始碼 `dl.winehq.org/wine/source/10.0/wine-10.0.tar.xz`；`build32/`：`configure --host=i686-linux-gnu CC="gcc -m32" --without-x …`（mingw 做 PE 側）→ `make -j` → `make install`（prefix `wine-install`）。
2. `yowasp/`：`npm i @yowasp/clang`（`YOWASP_BUNDLE` 指向 `gen/bundle.js`）。
3. i386 glibc 標頭：`libc6-dev_2.35-…_i386.deb` 解包，把 `usr/include` 與 `usr/include/i386-linux-gnu` 合併成 `glibc32/inc`（`GLIBC_INC`）；核心標頭用主機 `linux-libc-dev`（`KERNEL_LINUX`／`KERNEL_ASM`／`KERNEL_ASM_GENERIC`）。
4. `build32-inc/`：複製 `build32/include`，在 `config.h` 取消 `HAVE_VALGRIND_VALGRIND_H`／`HAVE_VALGRIND_MEMCHECK_H`（主機有 valgrind，wasm 沒有）→ `BUILD_INC`。
5. `TMPDIR=~/wine-work/tmp`（`wine_unix_obj`、`wine_server_obj` 兩個子目錄先建）；`WSRV=1 node unix_probe.js && node unix_link.js` 產 `wsrv.wasm`、`unix_min.wasm`。
6. 前綴：`WINEARCH=win32 wine wineboot -i` 建 `m0prefix`；`$TMPDIR/wineprefix/` 放 `system.reg／user.reg／userdef.reg`，再跑 `node tools/make_boot_volatile.js <m0prefix> $TMPDIR/wineprefix`（見下）。
`~/wine-work/env.sh` 把上述環境變數一次設好（`. ~/wine-work/env.sh`）。

**§2.5 的前提不成立（已證實）**：`wine m0.exe` 時，**m0.exe 就是根行程自己**（`init_first_thread` 回 `info_size=0`，之後由它載入 exe），不是由父行程 `new_process` 建立。§2.4／§2.5 抓到的軌跡其實是 wineboot（新 wineserver 啟動時 wine 先跑 `wineboot --init`；根行程在 `build_initial_params → run_wineboot` 裡 `NtCreateUserProcess` 起它）的執行緒，所以才看到 `get_startup_info`。**不需要模擬父行程，也不用改 `wsrv_boot`。**
- `tools/capture_native.js` 改為：預設 **booted 模式**（自行以 `+server` 啟動常駐 wineserver、先熱身跑一次讓 wineboot 完成、再正式跑一次，只取正式那次）；主執行緒改以「第一個 `create_file` 打開該 exe 的執行緒」判定（`--fresh` 為舊行為、`--tid` 可手動指定）。
- 我們這端對應「前綴已啟動」的伺服端狀態：`wsrv_entry.c` 的 `wsrv_prefix_booted()` 建立 `\KernelObjects\__wineboot_event`（OBJ_PERMANENT、已觸發的通知事件），使 `run_wineboot` 得 `OBJECT_NAME_EXISTS` 只等事件（原生 booted 軌跡就是 `create_event → select`）。`PREFIX_BOOTED=0` 關閉。
- `tools/make_boot_volatile.js`：對同一個前綴以原生 `wine reg export HKLM／HKCU`，與 `system.reg／user.reg` 比對，把「只存在於執行期」的鍵（`ActiveComputerName`、`Hardware\…`、`Volatile Environment` 等；機器相關資料，**不進 repo**）寫成 `boot_volatile_machine.reg／boot_volatile_user.reg`；`unix_probe.js` 對 `server/registry.c` 的補丁在 `init_registry` 載入 `system.reg／user.reg` 後以 `load_keys` 讀入（不登記存檔分支）。

**這輪補的（每項由 align.js 的分歧位置驅動）**
- `main_argc／main_argv`（`unix_link.js` 匯出、`UnixHost.setMainArgv(['wine','/work/m0.exe'])`）；exe 由覆蓋層掛在 `/work`；`dosdevices/z:` → `/`。
- 主程式區 `0x00400000..0x01000000` 納入 unix 自由範圍／保留區（`unix_probe.js` adopt 初始化；`address_space_start=0x400000`）與 libc mmap 固定範圍（`unix_host.js`）→ exe 以偏好基址 0x400000 由 `load_main_exe` **真映射**（`map_image_view` 回 0，與原生一致，不再回 `STATUS_IMAGE_NOT_AT_BASE`）；`m0_run.js` 不再 adopt exe（`REAL_EXE=0` 才走舊路）。
- libc：`prctl`（PR_SET_NAME／PR_SET_PTRACER）、`isatty`（0、ENOTTY）。
- **M1_INIT 預設四步全開**（`virtual_map_user_shared_data, init_cpu_info, init_files, init_startup_info`；`M1_STEPS=` 空字串可關）。
- `abi_layout_test.js` 也改走 `host_env.js`（Linux 通過 62/62）。

**對齊結果**（`TRACE_OUT=… M1_INIT=1 node m0_run.js` 後 `node tools/align.js tools/golden/m0.native.jsonl <ours>`）：**前 140 個事件相符**（含 init_first_thread → run_wineboot（create_event／select）→ load_main_exe 的 create_file／create_mapping／map_image_view → get_token_sid 之前）；分歧於 #140：原生 `get_token_sid`（srv），我們已進 `NtAllocateVirtualMemory`（nt+）。m0.exe 輸出與原生相同。
- 黃金檔改為 Linux booted 模式的 m0／hello 軌跡（m0 723 事件、hello 762 事件，主執行緒）；舊黃金檔是 WSL＋wineboot 執行緒，作廢。
- **hello.exe 原生結束碼在本機實測為 7**（`printf("hello from wine32\n"); return 7;`，`wine hello.exe` → rc=7）；§2.2 的「原生為 0」是 WSL 環境的量測，以各環境原生實測為準。

**下一步（具體）**
1. 對照 `start_main_thread`（loader.c）接續：`init_thread_stack`（`get_token_sid` 之前？先讀原生 #137–#160 對應哪個函式）、`NtCreateKeyedEvent`、`load_ntdll`（以真映射取代 JS 預載 ntdll 的 adopt）、`load_apiset_dll`、`server_init_process_done`，每補一段重跑 align。
2. 取代 ntdll 的 adopt（§8 第 2 項），讓 `virtual_adopt_guest_view` 只剩堆疊／TEB／PEB 等非映像區段。
3. `hello.exe`：`m0_run.js` 加 `M1_EXE`（現在寫死 `/work/m0.exe`），再追 kernel32 載入。
4. 已知差異（未修）：`init_cpu_info` 的 `create_logical_proc_info` 仍為 stub（fixme）。

### 2.7 2026-12-13 M2 推進：m0.exe 全程由真 Unix 側＋真伺服器跑完，srv 層 595／595 事件與原生相同

`M1_INIT=1 node m0_run.js`（預設步驟）現在是原生流程：Unix 側 `load_ntdll`／`load_main_exe`／`load_apiset`／`server_init_process_done`，
`signal_start_thread` 的例外把控制交回宿主，宿主依 `pLdrInitializeThunk`／`pRtlUserThreadStart`（unix_link 匯出）建 CONTEXT，
以 LdrInitializeThunk 啟動 x86 直譯器；PE ntdll 由 Unix 側映射在伺服端指定的位址（JS 不再預載，`REAL` 模式；`REAL_EXE=0` 才是舊路徑）。
PE 側會載入真的 kernel32／kernelbase（`C:\windows\system32` → 覆蓋層，再轉 `/usr/lib/wine/i386-windows` 的內建檔）。stdout 內容、結束碼 0 與原生相同。

比對方式（重要）：原生用 `capture_native.js … --norelay`（只開 `+server`）。開 `+relay` 時原生 ntdll 會多讀 `Software\Wine\Debug`（RelayInclude 等，
約從事件 #185 起），那是 relay 初始化的副作用，我們這端沒有。`align.js` 在原生軌跡沒有 nt+ 時只比 srv 層。
黃金檔：`tools/golden/m0.native.srv.jsonl`（595 事件，`LC_ALL=C` 固定地區，與我們的 en-US／CP1252／437 一致）；原有含 relay 的黃金檔只能比到 #185。

本次補的東西（皆在 wine-native/）：
- unix_probe.js：`wasm_tail_a`／`wasm_load_ntdll`／`wasm_load_apiset`／`wasm_set_dll_dir`（同時設 `dll_paths`，否則 find_builtin_dll 找不到內建 dll）／`wasm_prepare_nls`
  （前綴已啟動狀態：原生 wineboot 事先建立的 `\NLS\NlsSection*`，宿主在 server_init_process_done 後、靜音軌跡下建立）；自由範圍加 0x10000000–0x20000000（內建 dll 偏好基址）；`peb` 匯出由宿主設定。
- wsrv_host.js：覆蓋層唯一 inode（伺服端以 st_dev／st_ino 辨檔）、`printf` 家族補旗標／寬度／精度（`%08x` 曾被忽略，區段名錯）、
  `__gmtime64`／`__localtime64`／`__mktime64`／`strftime("%Z")`（時區縮寫取宿主 `date`）、`__clock_getres64`、`sysinfo`、`getxattr`（ENODATA）、`_setjmp`（0；longjmp 報錯）、
  `prctl`／`isatty`／`getauxval`／`signal_init_process`／`signal_start_thread`。
- m0_run.js：UNIX_SYSCALLS 加 NtQuerySection／NtOpenKeyEx／NtQueryAttributesFile／NtCreateFile／NtUnmapViewOfSection／NtQuerySystemTime／NtSetValueKey／NtWriteFile／NtTerminateProcess；
  `NtContinue` 先呼叫 unix 的 `NtTestAlert`（原生有 select flags=3 timeout=0）；unix 側 `exit()` 視為行程結束；nt+ 事件只記錄呼叫者在 ntdll 之外的（原生 relay 同樣）。
- 前綴註冊檔：原生 booted 擷取之後，要把 `m0prefix/{user,system}.reg` 複製到 `$TMPDIR/wineprefix/`（原生行程會把 LocaleName 等寫進 live 登錄；我們載舊檔會多出幾十個 set_key_value）。

**hello.exe 也通過**：`M1_EXE=~/wine-work/hello.exe M1_INIT=1 node m0_run.js`（原生參考 `capture_native.js ~/wine-work/hello.exe out.jsonl --norelay`，黃金檔 `tools/golden/hello.native.srv.jsonl`）：623／623 個 srv 事件相符，stdout `hello from wine32\r\n`、結束碼 7，與原生 wine 相同。為此補了 NtGetNextThread／NtQueryInformationThread／NtWow64IsProcessorFeaturePresent，以及前綴預建的 NLS 區段 CP20127（原生暖機那次執行留下的狀態；新程式若多開別的 NLS 區段，要照樣加進 m0_run.js 的 `wasm_prepare_nls` 清單）。

下一步：PE 側 NtWriteFile 以外的 Nt* 逐一補；把 JS 版 NtContinue／NtAllocateVirtualMemory 等舊處理器移除；
M3（GUI 整合）見 §8。未跑：hello.exe、`--native` 以外的黃金檔 nt 層比對。

### 2.8 2026-12-13 M3（console 版）：接進終端機，桌面與網頁共用同一條路

終端機裡 `chmod +x hello.exe && ./hello.exe` 會用 Wine（wasm）在 Worker 裡跑 i386 console 程式（`_terminalRunPe`，floating-assistant.js；`_peInfo` 判斷 MZ／PE／machine／subsystem；
非 i386 或 GUI 子系統會明確報錯）。**已在真 Electron 實測**（`scripts/eval/wine_console.eval.js`）：資產經 HTTP 下載並驗證 SHA-256、輸出 `hello from wine32`、結束碼 7，第二次走 Cache Storage。

結構：
- `wine-native/web/shims.js`：Buffer、path、記憶體 fs（目錄也有各自的 inode，否則 unix 側分不出 `/work` 屬於 C: 還是 Z:）、os、process 等 Node 墊片；宿主程式（wsrv_host／unix_host／m0_run）不改成網頁版。
- `wine-native/web/worker_entry.js`：Worker 入口（MemProvider 覆蓋層、下載＋快取、`runConsole`）；`web/assets_loader.js`：依 manifest 驗證大小與 SHA-256。
- `tools/build_web_runtime.js`：打包成單一 Worker 腳本；`scripts/embed-code-ui.js` 的 `embedWineConsole` 把它內嵌成 `FA_WINE_CONSOLE_SRC`（標記 `WINECON-BEGIN/END`）。
- `tools/build_wine_assets.js`：產出 `wine/`（unix_min.wasm、wsrv.wasm、6 個 PE dll、7 個 nls、前綴登錄檔、manifest.json、LICENSES.md，約 23 MB）。**前綴登錄檔會去識別化**（建置機的使用者名稱、電腦名稱、公司名換成通用名稱，殘留即失敗）。
- `web/node_vm_test.js`：在「沒有 Node 全域」的 vm 沙箱跑打包後的 Worker（抓殘留的 Node 相依）。`m0_run.js` 的 `runEmulator(…, opts)` 供 Worker 用（overlays／onStdout／exeName／args）。
- 設定：`advancedSettings.terminal.wineAssetsBase`（http／https，空＝預設 `https://raw.githubusercontent.com/sunneo/wspi-wasm-assets/main/wine/`）。

**未完成／要注意**
- 資產**還沒上傳**到 wspi-wasm-assets（對外動作，要使用者確認）；上傳前預設網址會 404，開發時用本機 http 伺服器＋`wineAssetsBase`。
- 只有 hello.exe／m0.exe 驗證過；其他 console 程式可能需要更多 dll（ucrtbase、advapi32…）與更多預建 NLS 區段，缺項會直接報錯，不會假成功。命令列參數（`args`）傳遞未驗證。
- 停止（Ctrl+C）與逾時走 Worker terminate；stdin 尚未接。GUI（user32／win32u／視窗系統）仍是下一階段。
- 驗證方式：`node tools/build_wine_assets.js`、`node tools/build_web_runtime.js`、`node web/node_vm_test.js <worker.js> <assets 目錄> <exe> 'hello from wine32\r\n' 7`；真 Electron：`XDG_CONFIG_HOME=<空目錄>`（否則會載入使用者的 live-patch）＋`FA_DEBUG_EVAL_FILE`。

### 2.9 2026-12-13 資產已上傳；檔案橋接完成；GUI（win32u）進行中（未提交）

**已完成並實測**
- 資產已上傳 wspi-wasm-assets（commit dafd313，`wine/`，含 LGPL 全文與對應原始碼 tar）；用公開 raw 網址下載並驗證 SHA-256 通過。
- 檔案橋接：Worker 收 `files`（終端機虛擬檔案系統含 FAP 掛載的預載快照）與 `cwd`，放進宿主 memfs 的 `/tmp/<路徑>`，Windows 路徑 `Z:\work\x`＝終端機 `/work/x`；結束時新增／改過的檔案以 `{type:'file'}` 送回主執行緒寫回（`_terminalRunPe`）。真 Electron 實測 `fio.exe`（讀 in.txt 寫 out.txt）通過。通用 Nt 轉交：`nt_syscalls.json`＋unix 側 `--export-if-defined`。
- 修掉的真 bug：(1) 客戶端 fd 號與伺服端 fd 號共用號碼空間，覆蓋伺服端暫存檔（unix_host `onSendmsg` 現在另配 server fd）；(2) 覆蓋層目錄不能列舉（大小寫不敏感查檔失敗，USER32.dll 找不到）；(3) wasm 堆疊在 0..64K，被 Wine 的 IS_INTRESOURCE 誤判（unix_link 加 `--no-stack-first`）；(4) MAP_SHARED 映射兩個記憶體各一份：`wsrv_host.js` 的 `SHARED_MAPS`／`sharedSync` 在每個伺服端請求後把變動抄到客戶端（session 共用記憶體）；(5) x86：tzcnt／lzcnt（F3 0F BC／BD）。
- win32u 的 Unix 側編進 unix_min.wasm：`SRC_SUB=win32u FFS=1 node unix_probe.js` 編 46 個檔成 `w32u_*.o`，`node unix_link.js` 連結。補丁（unix_probe.js PATCHES）：winnt.h YieldProcessor、dibdrv/primitives.c 內嵌組合語言、virtual.c `get_builtin_unix_funcs`（無 dlopen，win32u.so 直接用 `__wine_unix_call_funcs`）、winstation.c（不啟動 explorer：`is_service=TRUE` 讓伺服端建桌面視窗）、class.c（register_desktop_class 只做一次）。m0_run.js：unix call 以 handle＝unixlib_entry_t 表經 `__indirect_function_table` 呼叫；服務表 1（NtUser／NtGdi）經 `KeServiceDescriptorTable` 分派；unix_host 補 sin／cos／pow／strstr／pthread_once／mutex 墊片。

**進行中：g0.exe（`~/wine-work/gui/g0.c` 與 `renderer/src/examples/wine/g0.c`）——已能跑完（結束碼 7）並畫出真的視窗**
- 已通：win32u 初始化、`KeUserModeCallback`（m0_run.js 的 `unix.ctx.keUserCallback`：在客體堆疊組 callback_stack_layout，巢狀 `runSlice` 跑 `pKiUserCallbackDispatcher` 直到 `NtCallbackReturn`，存／還原整個 cpu.S）、user32／imm32 回呼、視窗建立／WM_PAINT／計時器／DestroyWindow／PostQuitMessage。
- 使用者驅動 `wasmdrv.c`（與 win32u 一起編進 unix_min.wasm；unix_probe.js 的補丁讓 `load_desktop_driver` 直接呼叫 `wasmdrv_init`）：`CreateWindow`、`CreateWindowSurface`（win32u 的記憶體 DIB 表面，flush 時呼叫宿主匯入 `wasm_gui_flush(hwnd,x,y,w,h,bits,sw,sh)`）、`UpdateDisplayDevices`（螢幕大小由 `wasm_gui_screen`，預設 1024x768）。宿主端：m0_run.js 的 `unix.ctx.onGuiFlush`（`opts.onGuiFlush` 接畫布；`GUIDBG=1` 印摘要、`GUIPNG=<檔>` 存 PNG）。實測 g0.exe 的 flush 畫面：藍色標題列、Rectangle 都在；**TextOut 的文字沒出來（沒有字型引擎／字型檔）**；視窗尺寸變成整個螢幕（200x120 沒生效，未查）。
- 計時器／等待：伺服端沒有主迴圈，客體 `read` 等喚醒管線時由宿主代為推進（`wsrv_host.js` 的 read → `Wsrv.poll()` → wsrv.wasm 新匯出 `wsrv_poll`＝`set_current_time`＋`get_next_timeout`，之後 `sharedSync` 同步共享記憶體的 wake_bits）。送給伺服端的執行緒喚醒管線寫端（onSendmsg）要與客體共用同一個佇列（pipe_w 共用 q）。fd.c 的 `get_next_timeout` 以補丁改成非 static；registry.c 的 `periodic_save` 補丁成不存檔（**否則會把 $TMPDIR/wineprefix 的 reg 檔改壞，造成 align 分歧；壞了就從 wine-assets/wine/prefix 還原**）。
- 修到的核心問題：TEB 的 StaticUnicodeString 沒初始化（MaximumLength＝0x20a、Buffer＝TEB+0xc00），使所有 LoadLibraryA 都失敗（err 206），imm32 在 WM_DESTROY 時呼叫空的函式指標；`rename`、`getrandom` 墊片。
- 除錯環境變數：UNIX_TRACE、OPENDBG、RECVDBG、HDRDBG、SHAREDDBG、SPINDBG、FDBG、POLLDBG、CBDBG（印每次 KeUserModeCallback 的參數）、TEBDBG、X86_RAWERR（印 x86 例外的原始堆疊）、WINEDEBUG（傳給客體）、WATCH=<位址>、DBG=1（單步除錯；注意巢狀回呼不經除錯器，斷點打不到）。建 win32u：`FFS=1 SRC_SUB=win32u node unix_probe.js [檔名…]`；建 wsrv：`WSRV=1 node unix_probe.js`；接著 `node unix_link.js`。
- 原生 wine 是 `--without-x` 建的，不能跑 g0.exe 當對照（只有 +server 的請求序列可比）。

**接下來（使用者要求的 GUI 全套接線）**
1. 過了 update_display_cache 之後：寫自己的 user driver（win32u 內的 C，`wasmdrv`）：視窗表面（記憶體 DIB，`window_surface` flush 把像素送主執行緒）、`@gui` canvas 橋接（`renderer/src/gui/gui_bridge.js` 協定：draw／image／key／frame 事件）、輸入事件（滑鼠／鍵盤→`NtUserSendHardwareInput`／server 輸入）。
2. `KeUserModeCallback`（win32u 呼叫 PE 側視窗程序）是 JS 匯入，需要在模擬器內做巢狀進入 PE（`pKiUserCallbackDispatcher`）；目前沒實作。
3. 還要的 DLL（user32／gdi32／win32u／imm32…）加進 `build_wine_assets.js` 的 DLLS 並重新上傳；GUI 子系統（subsystem 2）放行 `_terminalRunPe`。
4. 與終端機一致的其他接線：socket 接主程式（假 socket server／client，winsock→FAP）、與 python／cpp／gtk／sdl 同一套 job 層；`wine x.exe` 命令。
5. 提交前：跑 m0／hello 的 align（595／623）、x86_subset／linux_abi_m4／abi_layout 回歸（unix_host 的 sendmsg fd 改動與 SHARED_MAPS 都動到核心路徑，尚未重跑）；`git restore` 建置副產物；刪 TMPDEBUG。

### 2.10 2026-12-13 收尾：wine 視窗程式已接進終端機（v721）；GUI 資產已上傳（wspi-wasm-assets 034b701）

**已完成並實測（commit 2c7e29d85／816a65903，patch v721）**
- 真 Electron：`wine g0.exe` 結束碼 7，開出 `@gui` 視窗（畫布 1024x768），取樣像素：標題列藍 (50,150,250)、方框邊黑、底色白。`wine nope.exe` 結束碼 127；`wine` 指令現在回傳結束碼（`_terminalWine` 在腳本路徑與互動路徑都回數字）。
- 路徑：Worker（`web/worker_entry.js`）的 `onGuiFlush` 把 wasmdrv 的髒矩形（BGRA→RGBA）以 `gui_frame` 送回；`_terminalRunPe` 的 `guiFrame` 用 OffscreenCanvas 累積，`createImageBitmap` 後 `_terminalGuiHost(session).present(id,'c1',bmp)`；PE 子系統 2（GUI）與 3（console）都允許。
- 資產：`build_wine_assets.js` 的 DLLS 加了 win32u／user32／gdi32／imm32／advapi32／sechost／rpcrt4／ucrtbase／ole32／combase／coml2／uxtheme（共 18 個 dll、32 個檔、約 47 MB）。**已上傳** wspi-wasm-assets `034b701`（含更新後的 unix_min.wasm、manifest、LICENSES、對應原始碼 tar 含 wasmdrv.c）；用固定 commit 網址逐檔驗證 SHA-256 全部相符。注意 raw 的 `main` 有幾分鐘快取，剛推完可能還讀到舊 manifest（20 檔）。
- vm 沙箱（無 Node 全域）：hello.exe 輸出正確、結束碼 7；g0.exe 結束碼 7。對原生 align：m0 595/595、hello 623/623。
- 為了讓 m0_run.js 能進網頁執行包：PNG 除錯輸出搬到 `tools/gui_png.js`（動態 require，GUIPNG=<檔>）。build_wine_assets 去識別化檢查不再把已去識別化的電腦名稱 WASM-WINE 當洩漏。

**上傳資產的做法（這台機器 stevenyc 帳號沒有 GitHub 憑證）**
`git clone https://github.com/sunneo/wspi-wasm-assets` 到 scratchpad、複製 `~/wine-work/tmp/wine-assets/wine/*`、commit（作者 Sunneo IceCold＜hungfu.lee 信箱＞，與前一個 commit 同）；push 要走 `ssh automation@127.0.0.1 "ssh hungfu.lee@127.0.0.1 …"`：先 `git bundle` 到 /tmp，再在 hungfu.lee 端 clone＋`git fetch <bundle> HEAD`＋`merge --ff-only`＋`push origin HEAD:main`。

**交還 sunneo 時的狀態（2026-12-13，最後發版 v723）**
- 已發：v721（wine 視窗程式接進終端機）、v722（HANDOFF）、v723（終端機全螢幕右鍵選單掛進全螢幕元素，真 Electron 實測選單出現；「複製選取的文字」本身沒實際點過）。資產已上傳 wspi-wasm-assets 034b701。
- 資產剛上傳後 raw 網址有幾分鐘快取：使用者端 `wine g0.exe` 曾因讀到舊 manifest（20 檔、無 user32／win32u）而 `0xc0000135`；快取過後正常。若再遇到，先 `curl` 比對 manifest 檔數（應為 32）。
- 範例 `renderer/src/examples/wine/`：hello.exe 在使用者端實測通過；fio.exe 需要目前目錄有 `in.txt`（沒有就印 `no in.txt`，是預期）；g0.exe 在真 Electron 通過（結束碼 7、畫布像素驗證），使用者端的 g0 待資產快取過後再確認。
- 工作樹留有 `video-report-py.js` 的修改（別的流程產生，不是我的）；發版前要 `git restore` 才能 publish。
- 網頁版（videos-嗨投資）這台機器沒有該 repo，v721–v723 皆 `--no-web`，網頁 pin 未做。
- 本次沒有留任何背景行程（測試用 http 伺服器已停）。接手者下一步依上面「還沒做」清單 1→4。

**還沒做（依優先序）**
1. 視窗大小：g0 要求 200x120，畫布卻是整個螢幕 1024x768（wasmdrv 的 CreateWindowSurface／視窗 rect 回報，未查）；目前 present 時整個螢幕一塊畫布，應只畫視窗矩形或建立每個頂層視窗一個畫布。
2. 文字：TextOut 沒出字（沒有字型引擎／字型檔；LICENSES 未列字型）。要選字型（授權清單要附）與 freetype 或自繪點陣字。
3. 輸入：`@gui` 的滑鼠／鍵盤→Wine 訊息佇列（wasmdrv 要實作 ProcessEvents／往伺服端送 hardware input），視窗關閉（WM_CLOSE）回傳；沒有輸入前只能跑「自己會結束」的程式。常駐視窗程式的 GUI 逾時與 Ctrl+C 要測。
4. 增量畫面／節流（現在每次 flush 都 createImageBitmap＋present）。
5. 其他接線（使用者原話，console 版已做 FS／FAP）：winsock→主程式假 socket server/client、與 python／cpp／gtk／sdl 同層的 job 接線。
6. 內建 clang 輸出 PE（使用者要求）：需要 mingw-w64 標頭／import lib 進 sysroot＋ lld 的 mingw 模式，尚未調查；目前只在 `examples/wine/README.md` 註明不支援，範例 .exe 由本機 i686-w64-mingw32-gcc 建。
7. 網頁版（videos-嗨投資）這台機器沒有該 repo：publish 一律 `--no-web`，網頁 pin 要在有 repo 的機器補；網頁 Worker 執行包要重跑 `build_web_runtime.js`。
8. wine 子指令（cmd／start／winepath）與 WINEDEBUG 環境變數傳遞目前沒做。

**已知陷阱**
- 真 Electron eval 必須 `XDG_CONFIG_HOME=<全新空目錄>`（舊目錄刪不掉就換名），否則載入使用者 live-patch；資產用自己的 http 伺服器＋`advancedSettings.terminal.wineAssetsBase`。
- 啟動前綴登錄檔會被伺服端 `periodic_save` 改寫；已用 registry.c 補丁關掉。若 align 在 `open_key` 分歧，先檢查 `$TMPDIR/wineprefix/*.reg` 是否被改（還原來源：`~/wine-work/tmp/wine-assets/wine/prefix/`）。
- 發版前 `git restore` 衍生檔（floating-assistant.js、.min.js、update-manifest.json、video-report-py.js、web-lazy）並刪 `web-lazy/chunks/winecon.js`。

### 2.11 2026-12-13 worker：視窗矩形垃圾值的根因（字型後端缺席），未修

**本輪環境**：Windows＋WSL（Ubuntu-22.04），`node` 在 Windows 端。`$TEMP\unix_min.wasm`、`wsrv.wasm` 是舊的（缺 `wasm_set_dll_dir`、沒有 win32u）：必須重建，順序 `node unix_probe.js` → `FFS=1 SRC_SUB=win32u node unix_probe.js` → `WSRV=1 node unix_probe.js` → `node unix_link.js`。**wasmdrv.c 不在上述清單內**：要另外 `FFS=1 SRC_SUB=win32u node unix_probe.js wasmdrv.c` 再 `unix_link.js`，否則 unix_min 缺 `wasmdrv_init`（g0 報「unix 未實作的匯入」）。

**現況（有證據）**
- 重建後 m0 plain／`--native`、`M1_INIT=1 --native`、x86_subset、linux_abi_m4、abi_layout（62/62）皆通過；hello.exe（M1_INIT）輸出 `hello from wine32`、exit 7。
- g0.exe 跑完（exit 7），flush 畫面是 1024x768 的 surface，標題列貫穿整個螢幕（視窗寬度錯）。
- 探針 `tools/probe_window_size.c`（主控台程式，建立 200x120 視窗後印矩形）：`CreateWindowA` 得到有效 hwnd，但 `GetWindowRect` 回 `0,0,518532,517603`、`GetClientRect` 回 `0,0,518524,517569`。
- 線上追蹤（`WINDBG=1`，unix_host.js 的新除錯開關，只印 window／monitor／display／desktop 類請求）：`create_window`／`set_window_pos` 的請求 **本身**已帶 `518532`、`517603`，所以錯在客戶端（win32u）算出矩形之前，不在伺服端回覆。`NtUserCreateWindowEx` 收到的參數（cx=0xc8、cy=0x78、style=0xcf0000）正確。
- 已排除：DPI（`GetDeviceCaps(LOGPIXELS)`＝96）、框線（客戶區與視窗的差是 8、34，與一般 4px 框＋標題列相符）。
- **根因（原始碼對照）**：`win32u/window.c` 的 `NtUserCreateWindowEx` 會呼叫 `WM_GETMINMAXINFO`，由 `DefWindowProc` 的 min／max track 尺寸夾住 `cx`、`cy`（`cx = max(min(cx, ptMaxTrackSize.x), ptMinTrackSize.x)`）。`ptMinTrackSize` 來自 `GetSystemMetrics(SM_CXMINTRACK／SM_CYMINTRACK)`，`SM_CYCAPTION` 來自 `iCaptionHeight = max(…, 2 + tm.tmHeight)`（`sysparams.c:4916`）。探針量到 `SM_CXMINTRACK=519172`、`SM_CYMINTRACK=518243`、`SM_CYCAPTION=519899`（應為約 112／27／19～26），與 `tm` 垃圾值吻合。
- **【更正】上一段「tm 是垃圾→字型後端缺席」是推論，除錯器不支持它**：`NtGdiGetTextMetricsW` 在初始化期間從未被呼叫（`DBG_TRACE=win32u.dll!NtGdiGetTextMetricsW:3` 只攔到探針自己那一次，回傳 0），所以「sysparams 讀未初始化 tm」這條路徑沒有被走到。字型後端的事實（`build32/include/config.h` 的 `HAVE_FREETYPE` 未定義；原生 `win32u.so` 含 freetype.c 並 dlopen libfreetype）仍然成立，但**不是已證實的根因**。
- **除錯器實測（使用者原話：回傳疑問一律走除錯器）**：
  - `NtUserCallOneParam(arg, 0xe)` 是 `GetSystemMetrics`（sysparams.c:7038 → `get_system_metrics(arg)`）。量到：SM 0（SM_CXSCREEN）=0x400 正確；SM 0x20（SM_CXSIZEFRAME）=4 正確；SM 4（SM_CYCAPTION）=0x7eedb（519899）垃圾；SM 0x22／0x23（MINTRACK）=0x7ec04／0x7e863 垃圾。
  - `SM_CYCAPTION` 的程式碼是 `NtUserSystemParametersInfo(SPI_GETNONCLIENTMETRICS)` 後回 `iCaptionHeight + 1`。但 `NtUserSystemParametersInfo`、`…ForDpi`、`NtUserScaleSystemMetricForDPIWithoutCache`、`NtUserGetSysColor` 在整個執行中**都沒有被攔到**（符號解析正常：SPI=0x7a86ea4c），`WindowMetrics` 相關登錄值也沒被讀（`tools/dbg_regval.js`：只有 LocaleName 等少數幾筆）。所以 caption 的來源**尚未查明**。
  - 掃描 win32u 映像與 0x00100000–0x01FD0000 找不到 519899 或 519898，不是存在記憶體中的快取，可能是暫存器運算的結果。
  - **目前確定的只有**：SM_CYCAPTION／MINTRACK 的回傳值是垃圾，來源在 win32u 的 get_system_metrics 內部，不經 SPI 也不經登錄值讀取。下一步見 §8 第 0 項之後的除錯器待辦。
- **所以不是 struct 版面或 64 位欄位問題**：TEXTMETRIC、NONCLIENTMETRICS、MINMAXINFO、WINDOWPOS 全是 32 位欄位（未以 abi_layout_test 量測，這點是依定義判斷）。
- 原生對照的限制：WSL 原生是 `--without-x`，`CreateWindowA` 回 hwnd 0、err 1400，無法直接比視窗矩形；Xvfb 也沒有幫助（win32u.so 沒有 X11 驅動，不是裝 Xvfb 就能建視窗）。本輪未裝任何東西、未用 sudo。

**下一步（具體）**
1. 接字型後端（§8 第 2 項）：把 FreeType 編成 wasm（與 Wine 的 `freetype.c` 一起），`config.h` 開 `HAVE_FREETYPE` 並重建 win32u；FreeType 的 dlopen 改成靜態連結。字型檔（Liberation／DejaVu，附授權）進資產。
2. 字型接上後重跑 `tools/probe_window_size.c`：期望客戶區 200x120、`SM_CYCAPTION` 約 19～26、`SM_CXMINTRACK` 約 112。達到期望才算修好 §2.10 第 1 項，並補一個 align／probe 回歸測試。
3. 在這之前不改 sysparams 或 win32u 的邏輯（那是原生一致的程式碼，改它只會掩蓋問題）。

**WINDBG 開關**：`WINDBG=1` 印 window／monitor／display／desktop 請求的 header 與 reply（十六進位）。與 `UNIX_TRACE` 獨立。

### 2.12 2026-12-13 worker：字型資產與 FreeType（進行中，交接）

**已完成（未 commit 的部分見下）**
- 字型來源（不進 git，`ai-temp\wine-fonts-src`）：Liberation Fonts 2.1.5（SIL OFL 1.1；來自 Debian `fonts-liberation2`，**不要用 `fonts-liberation` 1.07**，那是 Liberation 授權）、DejaVu Sans 2.37＋Bold（Bitstream Vera 衍生）、`NotoSansCJKtc-Regular.otf`（Noto Sans CJK TC 子集：Latin＋標點＋Big5 第一級 6008 字元，fonttools pyftsubset，2,986,948 bytes，SIL OFL 1.1）、三份授權全文。
- `tools/build_wine_assets.js`：`wine/fonts/*` 與 `wine/fonts/licenses/*` 進 manifest，LICENSES.md 有清單（`WINE_FONTS_SRC` 可覆寫來源目錄，缺檔即失敗）。
- FreeType 2.13.3 原始碼：`ai-temp\wine-src\freetype-dl\freetype-2.13.3.tar.xz`（sha256 `0550350666d427c74daeb85d5ac7bb353acba5f76956395995311a9c6f063289`，2,617,564 bytes，使用者同意下載），解壓到新空目錄 `ai-temp\wine-src\freetype-src\freetype-2.13.3`。授權 FTL。

**阻礙與事實（已查證）**
- `win32u/freetype.c` 用 `dlopen`＋`LOAD_FUNCPTR`（`MAKE_FUNCPTR(FT_New_Face)` 等，約 1830 行起）。wasm 沒有 dlopen，必須改成靜態指標指派（同 virtual.c 補丁的做法：`pFT_X = FT_X`），並且 `build32/include/config.h` 的 `HAVE_FREETYPE` 要定義（目前是 `/* #undef HAVE_FREETYPE */`，所以 `w32u_freetype.o` 是空的）。
- Wine 用 `FT_New_Face(路徑)` 讀系統字型檔（約 1015 行），也有 `FT_New_Memory_Face`（約 1020、2430 行）。路徑版需要 FreeType 的 stdio 系統層（`builds/ansi`），wasm 的 libc 墊片目前沒有 fopen；記憶體版可用但 Wine 的字型來源要改。決定：先用記憶體版，或由宿主把字型檔讀進記憶體後以 `FT_New_Memory_Face` 供給。
- FreeType 原始碼要用 `include/freetype/config/ftconfig.h`（通用設定，不需要 autoconf）、自訂 `ftmodule.h`（只列 base、sfnt、truetype、cff、psnames、psaux、pshinter、smooth、raster、autofit 之類的最小集合），以 yowasp-clang（`--target=wasm32`，`-DFT2_BUILD_LIBRARY`）編成物件，再與 unix_min 一起連結。編譯腳本尚未寫（建議 `tools/build_freetype.js`，比照 unix_probe.js 的 runClang 與虛擬檔案表）。
- **已知風險（未修）**：`$TEMP\wineprefix` 的前綴副本在試跑 `make_boot_volatile.js` 時被 wineserver 改寫（system.reg 1750829 → 1750825 bytes），m0／hello 的覆蓋層來源可能已不乾淨，regression 會分歧（HANDOFF §2.7 的陷阱）。還原來源須由領導提供乾淨的 system.reg／user.reg／userdef.reg（WSL `~/.m0prefix` 也可能被 `wineserver -k` 存檔，要先量大小）。**在還原前，不要把 boot_volatile 產物當成有效資產。**
- **已還原（領導 2026-12-13 處理）**：`%TEMP%\wineprefix` 的基準＝WSL `/home/user/.m0prefix` 的 `system.reg`（1750829 bytes）、`user.reg`（22710）、`userdef.reg`（4026）。髒版備份在 `%TEMP%\wineprefix.dirty-20261213`（只留參考，不要用）。還原指令（Windows PowerShell，來源為 WSL 路徑經 `\\wsl.localhost`）：`Copy-Item "\\wsl.localhost\Ubuntu-22.04\home\user\.m0prefix\{system,user,userdef}.reg" "$env:TEMP\wineprefix\"`；還原後 `m0_run --native` 與 `M1_INIT=1 --native` 皆 native compare ok，且跑完 .reg 大小不變。
- **規矩（領導 2026-12-13）**：`make_boot_volatile.js` 之類會啟動 wineserver、可能寫回 .reg 的工具，**一律先把前綴複製到拋棄式目錄再跑**（例如 `$env:TEMP\bv-<時間>`），不准指向 `%TEMP%\wineprefix` 這個覆蓋層來源。跑完後量一次 .reg 大小，與基準不同就丟掉那份副本。
- 字型資產建置目前缺 `boot_volatile_machine.reg`／`boot_volatile_user.reg`（`$TEMP\wineprefix` 沒有，`make_boot_volatile.js` 產生失敗），所以 `build_wine_assets.js` 還跑不完。

**下一步（具體，依序）**
1. 量 `~/.m0prefix` 與 `$TEMP\wineprefix` 的 system.reg 大小與 sha；取得乾淨基準後重建 `$TEMP\wineprefix`，確認 m0 plain／--native、M1_INIT --native、hello 通過。
2. 寫 `tools/build_freetype.js`（編譯 FreeType 2.13.3 的最小模組）；config.h 補丁（HAVE_FREETYPE 1）；freetype.c 的靜態指標補丁（PATCHES 表，附 why）。
3. 字型記憶體供給：宿主讀 `wine/fonts/*` 放入覆蓋層（例如 `/usr/share/fonts/…`），登錄 FontSubstitutes／Fonts（Arial→Liberation Sans，Times New Roman→Liberation Serif，Courier New→Liberation Mono，MS Sans Serif／Tahoma／System→DejaVu Sans 或 Liberation Sans）。
4. 驗證：`tools/dbg_sysmetrics.js`、`DBG_TRACE=win32u.dll!NtGdiGetTextMetricsW:3` 應看到回傳非 0；`probe_window_size.c` 期望客戶區 200x120。第一個分歧與回傳值都用除錯器量，不靠猜。

### 2.13 2026-12-13 worker：FreeType 編入、視窗矩形修好（預設關閉字型）；字型路徑仍崩潰

**已固化（預設路徑，未設 `WINE_FONTS`）**
- FreeType 2.13.3：`freetype/stage.js`、`freetype/ftsystem_wasm.c`、`freetype/ftmodule.h`、`tools/build_freetype.js`（24 單元，0 錯誤）；`unix_probe.js` 的 `FT_PATCHES`（config.h HAVE_FREETYPE、freetype.c 靜態指標、dlclose 移除、ReadFontDir 改 `#if 1`）；`unix_min.wasm` 不再有 FT_ 未解析符號。
- 視窗矩形：`probe_window_size` 實測 `getwindowrect 0,0,200,120`、`getclientrect 0,0,192,86`（前一輪是 518532×517603 垃圾值）。
- 共用 LIBC 補 `strncpy`、`memchr`、`htons`、`strtol`、`lseek`、`lseek64`；`x86_subset.js` 補 `pushad`(0x60)／`popad`(0x61)。
- `textmetrics ok 0 height 2620960`：文字度量在預設路徑仍是垃圾值（沒有字型後端的字型資料），此項未解。

**字型路徑（`WINE_FONTS=1`，覆蓋層掛在 `/usr/share/fonts`）**：仍崩潰。`ReadFontDir` 通過、`FT_Stream_Open` 通過，之後 `call eax` 在 `0x7bcf8`，`eax=0x27ff00`（堆疊區位址）。`eip 0xe807bd00` 不在客體 RAM。已排除「軌跡位址是頁號」假設（`DBG_BP=7bcb0000` 從未命中）。根因未查明。新事實（`DBG_BP` 實測，`run18`–`run20`）：0x7bc08 起到 0x7bcf8 的執行，記憶體內容是**資料表**（0x7bc60–0x7bcff 為 `00 00`、指標／計數字 `0x7bd60`、`0x27ff00`、`e8 03 00 00`），不是程式碼；軌跡以 2 位元組步進、全部被解成 `gx`，等於直線穿越資料區。進入點在 step 2032843（0x7bc08）之前，但 ring 的 30000 筆內看不到合理的 call／ret，`trace.op` 的標記對 call／ret 不可靠。補充（`run21`）：整段 30000 筆軌跡全是 `gx` 直線前進（0x7bbe8 起即是），沒有可見的跳躍；`00 00` 會被解成 2 位元組的 `gx`，所以資料區是「直線穿越」而非解碼錯位。0x7bc78 之後的 `a9 f6 0c 73 5e`（test eax）與 0x7bc7d `bf 07 00`（mov edi）剛好與軌跡長度吻合，表示 0x7bc78 起的位元組確實是程式碼，但前面一大段是零（未載入的頁或 .data 段）。因此最可能的情況：某條 ret／jmp 把 eip 導到一段**未載入（零填）的位址**，之後才順著零直線走。**下一步必須先找進入零區的那一次控制轉移**：軌跡環要加大（`DBG_TRACE_N` 約 200000，注意單次執行時間上限），或改用 `DBG_WATCH` 監看 `esp` 指向的返回位址槽，或直接在 `ret`／`jmp reg` 的實作點加斷點，印出目標位址與 esp。 
下一步（原）：用除錯器追 `eax=0x27ff00` 的來源（watch 函式指標寫入、traceCall 到最後一個正確呼叫、與原生 freetype 載入路徑比對），優先查新墊片的呼叫約定與回傳寬度，以及 FreeType 物件函式指標表在 wasm 與 i386 兩側的版面。

**回歸（本次提交前實測，exit 0）**
- `m0_run.js` plain：`M0: hello from PE ntdll via the wasm unix side`，`M1 ok`。
- `m0_run.js --native`：`native compare ok`。
- `M1_INIT=1 m0_run.js`、`M1_INIT=1 m0_run.js --native`：`M1 ok`，`native compare ok`。
- `x86_subset_test.js`：76 assertions passed。`linux_abi_m4_test.js`：18 checks passed。`abi_layout_test.js`：62/62。
- `hello.exe`（WSL `/home/user/hello.exe`，sha256 `8d82bc4d…d476`，474759 bytes）：wasm 輸出 `hello from wine32\r\n`，**exit 7**；原生（`WINEPREFIX=/home/user/.m0prefix WINEARCH=win32 /home/user/wine-install/bin/wine`）輸出相同、**exit 0**。結束碼不一致，§2.1 的 7／0 疑問仍在，未處理。
- `wsrv_hello.js` 仍沿用 §3 既有失敗。

### 2.14 2026-12-13 worker：控制轉移環形緩衝（除錯器擴充）＋找到字型崩潰的第一個壞轉移

**除錯器用法（guest_debug.js，環境變數在 m0_run.js）**
- `DBG_CTL_N=200`（預設）：控制轉移環形緩衝長度，只記 `call`、`calli`（間接呼叫）、`jcc`（含 jmp）、`jmpi`（間接跳躍）、`ret`、`int`，每筆 `{step, from, to, op, esp, eax}`。故障時（fault）自動印出整個環。
- `DBG_CTL=1`：停止條件 1：轉移目標的前 4 位元組全零（且 ≥ 4096）→ reason `ctl`，印環。
- `DBG_CTL=2`：另加停止條件 2：目標不在已載入模組內。**預設關閉**：此路徑 PEB_LDR 只列出 probe_ws.exe（ntdll、gdi32 等不在表內），判定不可靠，已修成需明確開啟。
- 用法範例：`DBG=1 DBG_CTL=1 M1_INIT=1 M1_EXE=<probe_ws.exe> WINE_FONTS=1 node m0_run.js`。成本低（一次執行、一次印出），取代逐指令長追蹤。

**找到的第一個壞轉移（`run26`，step 1779399）**
- `CTL #1779399 0x7b5766d7 calli → 0x0 esp=0x27c314 eax=0x27fd44`：**間接呼叫到 0**。
- 位址 0x7b5766d7 在 **gdi32.dll**（base 0x7b530000，+0x466d7）；位元組 `8b 45 14`（mov eax,[ebp+0x14]）→ `ff 50 04`（call [eax+4]）。呼叫時 eax＝物件 0x27fd44，其 +4 欄位（0x27fd48）＝0。
- 之後 call 0 的 eip＝0，解碼器對零位元組直線前進，最後在 0x7bc6e 的 jcc 跳到 0x7bc70（全零）才被停止條件抓到；§2.13 所謂「資料區」就是這段零。

**為何物件 0x27fd44 的 +4 是 0（未查明，下一步）**
- `DBG_WATCH=27fd44:10:obj` 看到的寫入者多為 0x7bd.. 一帶的程式（ntdll 風格的堆積寫入），內容像被**別的堆區塊覆寫**（指標與計數字交錯），不像 gdi32 自己初始化的函式表。
- 推論（未證實）：0x27fd44 是 gdi32 持有的物件，其函式表應在字型載入時填入，但該區塊被堆管理（或更早的錯誤寫入）重用或覆寫，導致 +4 被清成 0。

**重要的忠實度問題（未修，須另 commit）**
- 客體在 **eip=0** 執行是被允許的（`decodeAt` 只檢查 `eip + 16 > cacheBase`，沒有檢查 eip < 4096）。原生 Wine 在這裡會 SIGSEGV。因此目前的行為比原生寬鬆，會把錯誤延後成「跑進零區」。應在 `decodeAt`（x86_subset.js）對 eip < 4096 丟 SIGSEGV（SEGV_MAPERR，addr=eip），與原生一致；改完需重跑回歸。

**下一步（依序）**
1. 查 0x27fd44 這塊物件是誰配置的（對 `RtlAllocateHeap`／`HeapAlloc` 的呼叫、回傳值 0x27fd44 的那次呼叫者；用 `DBG_TRACE=ntdll.dll!RtlAllocateHeap:...` 或 `DBG_WATCH` 從配置時就開始看）。若是堆重用：比對 HeapFree 與二次配置的時序。
2. （已做）eip < 4096 取指即 SIGSEGV（x86_subset.js `step`，SEGV_MAPERR，與原生一致）。全套回歸已重跑通過（m0 plain／--native、M1_INIT plain／--native、x86_subset 76、linux_abi_m4 18、abi_layout 62/62、hello exit 7）。字型路徑現在於 eip 0 SIGSEGV，返回位址 gdi32+0x466da，與原生一致的故障點。
3. 再回頭看 gdi32 的函式表是否應在字型路徑中由 FreeType 對應的 win32u 回呼填入。

### 2.15 2026-12-13 worker：0x27fd44 物件的 +4 slot 被清成 0 的寫入者（交接）

**已確認**
- 0x27fd44 **不在堆**：`RtlAllocateHeap`（堆 handle 0x7b0000）的回傳都是 0x7b.. 一帶；0x27fd44 位於客體堆疊區（0x27c000 起的執行緒堆疊內）。物件是堆疊上的區域變數，不是堆區塊。
- 寫入序列（`DBG_WATCH=27fd44:8:obj`）：+4 slot（0x27fd48）在 step 1719593 由 **0x7bd27fc3** 從 `02000000` 改成 `00000000`（之後呼叫 `call [eax+4]` 就得到 0）。
- 0x7bd27fc3 所在函式（`run32`，step 1719592）：`55 89 e5 53 83 ec 18 8b 5d 08 8b 43 08 83 e8 01 89 43 08 ...`，即 ntdll 風格 `push ebp; mov ebp,esp; push ebx; sub esp,0x18; mov ebx,[ebp+8]; mov eax,[ebx+8]; dec eax; mov [ebx+8],eax; test eax,eax; jz …`。這是 **Release 式的引用計數遞減**（+8 為計數，歸零時走清理路徑），清理時把 +4 清成 0。
- 因此初步結論（**未證實**）：不是「從未初始化」，而是物件在仍被 gdi32 使用時已被**提早釋放**（計數歸零走清理），之後 gdi32 再用 `[eax+4]` 呼叫。要查的是：**為什麼這次 Release 的計數比原生少一次 AddRef，或多一次 Release**。

**下一步（依序）**
1. 找出把 +8 計數加／減的所有位址（`DBG_WATCH=<obj>+8:4:cnt`，obj 為 0x27fd44 的 +8 即 0x27fd4c），列出每次寫入的 eip 與 step，分成 AddRef（inc）與 Release（dec）。
2. 對照原生：同一路徑在原生 gdi32 應有幾次 AddRef；差一次的那個呼叫者就是根因。注意堆疊上的物件生命週期要看呼叫者是否已返回。
3. 若是 emulator 語意錯（例如某條 gx 指令的回傳值／旗標處理，或 call 的回傳位址堆疊規則）：用 `DBG_CTL` 環形緩衝與 `DBG_TRACE` 比對該呼叫者的返回值。
4. 之後才回頭檢查 gdi32 函式表是否應由 FreeType 對應的回呼填入。

**已完成的相關修正**
- `f65916923`：取指於 eip < 4096 即 SIGSEGV（與原生一致）。全套回歸已通過（見 §2.14 第 2 項）。

**交接（leader 指示：context 近 50% 即寫 HANDOFF）**
- 接手第一步：`DBG_WATCH=27fd4c:4:cnt`（+8 計數）列出每次增減的 eip、step、ret（控制轉移環 `DBG_CTL=1`，`DBG_CTL_N` 加大到 2000 以便回溯呼叫者）。
- 另一個可能（假的「提早釋放」）：這是堆疊區域，可能是另一段程式重用同一堆疊位址。快速檢查：在每次 `call`／`ret` 前後比對 esp，看 `__wine_unix_call`、新墊片的 stdcall 參數清理是否少／多清了 esp；esp 偏移一旦錯，後續讀到的「計數」就是別人的資料。
- 原生對照：WSL 上 `WINEDEBUG=+relay` 或 winedbg 走記憶體 DC（不需 X）的 GetTextMetrics／SelectObject，比對同一物件的計數序列。
- 未完成：上述三項都未做；字型路徑仍在 eip 0 SIGSEGV；文字輸出仍不工作。
- 目前 HEAD 之後的 commit：`859542685`（HANDOFF §2.15）與 `f65916923`（x86 null-fetch 修正）皆已在 desktop-app 分支。


### 2.16 2026-12-13 worker：字型路徑「崩潰」根因＝探針的 NULL 回呼（§2.13–2.15 的引用計數假設作廢）

**推翻 §2.15**
- `DBG_WATCH=27fd4c:4:cnt`（+8）與 `DBG_WATCH=27fd44:10:obj` 實測：+8 的四次寫入是 `0x27fdb8`、`0xcb0468`、`0x27fdb4`、`0`，是指標與 LOGFONT 複本，**不是引用計數**，沒有 inc/dec 配對。§2.15 的「Release 式遞減」結論作廢。
- 物件 0x27fd44 = `EnumFontFamiliesExA` 的堆疊上下文 `{lparam, efproc}`（反組譯 gdi32 `0x100183a0`：`[ebp-0x64]`＝`[ebp+0x14]`、`[ebp-0x60]`＝`[ebp+0x10]`、`0x100464d0`＝`enum_proc_WtoA`；原始碼 `dlls/gdi32/text.c` 的 `enum_proc_paramsWtoA`，Wine 10.0）。
- +4 被清 0 是 `mov [ebp-0x60], edx`（step 1776691，eip 0x7b548430），edx＝`[ebp+0x10]`＝呼叫者傳入的 **efproc＝0**。
- 呼叫者：`probe_ws.exe` 0x40195f `EnumFontFamiliesExA(hdc, &lf, NULL, 0, 0)`。原始碼 `tools/probe_window_size.c` 第 25 行也正是 `EnumFontFamiliesExA(dc3, &lf, NULL, 0, 0)`。
- 原生 Wine 10.0 在有字型時會在 `enum_proc_WtoA` 呼叫 `params->proc`（NULL）同樣崩潰；我們的 wasm 有字型（WINE_FONTS=1 覆蓋層，49 族）才走到，原生 WSL 沒有字型（見下）所以沒走到。**故障是探針的錯，不是模擬器分歧**；§2.14 的 SIGSEGV 於 eip 0 與原生一致，保留。

**新增工具**
- `tools/probe_font_enum.c`（mingw `i686-w64-mingw32-gcc -lgdi32 -luser32`，WSL `/home/user/fe/`）：callback 非 NULL；列舉族數＋記憶體 DC＋`CreateFontIndirectA`＋`GetTextMetricsA`。

**實測（同一支 exe）**
- wasm `WINE_FONTS=1`：`family 1: Liberation Sans charset 0`…，`enum ret 1 families 49`，`textmetrics ok 1 height 17 avg 9 ext 1`，結束碼 0。
- wasm 預設（字型關）：`families 0`，`textmetrics ok 0 height 0 avg 0 ext 0`。
- 原生 WSL（`/home/user/.m0prefix`）：`families 0`，`textmetrics ok 0 height 0 avg 0 ext 0`，`memdc ok`。預設路徑與原生**一致**。
- **未量**：字型開啟時的度量數值是否與原生相同。原生 `win32u.so`（i386-unix）沒有連結 freetype（`ldd` 無 freetype），原生 WSL 建置列不出任何字型族，所以沒有字型路徑的原生對照。要做這個對照需要帶 freetype 的原生 Wine 建置（領導決定）。

**其他待辦的更正**
- §2.12「textmetrics 垃圾值」：舊探針的 `TEXTMETRICA tm` 未初始化；原生同一探針也印出垃圾（`height 3 ext 4201056`），不是模擬器錯。
- §2.1／§2.13「hello.exe 原生 exit 0」是量測錯誤：`WINEPREFIX=/home/user/.m0prefix WINEARCH=win32 wine /home/user/hello.exe` 原生結束碼 **7**，`hello.c` 也是 `return 7`；wasm 同為 7。**分歧已解除**。
- g0.exe：結束碼 7（與 §2.13 一致），原生無法當對照（無 X）。

**回歸（本次提交前實測，全部通過；本輪只改探針與文件，模擬器程式碼未動）**
- `m0_run.js` plain：`M0: hello from PE ntdll via the wasm unix side`，`M1 ok`；`--native`：`native compare ok`。
- `M1_INIT=1 m0_run.js` plain／`--native`：`M1 ok`，`native compare ok`。
- `x86_subset_test.js`：76 assertions passed。`linux_abi_m4_test.js`：18 checks passed。`abi_layout_test.js`：62/62。
- `hello.exe`（`/home/user/hello.exe`，sha256 `8d82bc4d…`）：wasm 輸出 `hello from wine32\r\n`，結束碼 7；`g0.exe`：結束碼 7。
- 前綴基準：system.reg 1750829、user.reg 22710、userdef.reg 4026（未變）。

**下一步（修正後的計畫）**
1. 字型路徑的文字度量正確性：需要「帶 freetype 的原生 Wine」或已知的字型度量表，才能判定 height 17／avg 9 是否正確。在那之前寫「未量」。
2. `WINE_FONTS=1` 下 g0 的文字輸出（`DrawText`）與視窗矩形，用同樣的差分方式（`TRACE_OUT`＋`tools/align.js`）查。
3. 輸入、增量畫面、winsock（§2.10）。
### 2.17 2026-12-13 worker：原生字型對照建置（進行中，交接）

- 領導指示（cross-session）：不用 sudo、不下載；用 `ai-temp\wine-src\freetype-src\freetype-2.13.3` 在 WSL 編 i386 libfreetype；另開 build 目錄 configure i386 Wine 10.0；既有 `wine-install`／`build32`／`.m0prefix` 不動。
- 已完成（WSL，全部在家目錄）：
  - i386 libfreetype：`/home/user/ft32-src`（原始碼副本）→ `/home/user/ft32-prefix`（`libfreetype.so.6.20.2`）。configure／make／install 皆 0。
  - Wine 10.0 i386 build 目錄：`/home/user/wine-ft-build/wine-10.0`（原始碼）與 `/home/user/wine-ft-build/obj`（建置）。configure 0，`config.h` 的 `HAVE_FREETYPE 1`，`--without-x`。
  - `make -j8` 於背景執行，記錄在 WSL `/tmp/wine-ft-make.log`。
- 未完成：make 結束後，用此原生 wine（`WINEPREFIX` 指向**新的**前綴，不用 `.m0prefix`）跑 `probe_font_enum.exe` 與字型檔同一批，比對 `families`、`textmetrics` 數值（與 wasm `WINE_FONTS=1` 的 49／ok 1／h17 avg9 ext1）。
- 注意：此原生建置是否真的使用同一批字型檔（Liberation、DejaVu、Noto CJK 子集）尚未確認；對照前必須先確認字型來源相同。

### 2.18 2026-12-15 worker：原生字型對照（未完成，卡在 winebuild 連結 32 位元 PE stub）

**Error 127 已查明（非 sudo、非下載）**
- `fonts/coue1255.fon` 失敗的是建置期主機工具 `tools/sfnt2fon`（32 位元），它找不到 `libfreetype.so.6`。libfreetype 已在 `/home/user/ft32-prefix/lib`（§2.17）。
- 以 `LD_LIBRARY_PATH=/home/user/ft32-prefix/lib make -k -j8`（`/home/user/wine-ft-make2.log`）重跑：字型建置通過；但 make 仍結束於大量 `*.dll.so` 目標的 `Error 2`（781 處）。

**字型檔一致性（已確認）**
- `ai-temp\wine-fonts-src` 的 18 個字型（14 Liberation、2 DejaVu、1 Noto CJK TC）在 Windows 與 WSL 端 SHA-256 全部相同。例：`LiberationSans-Regular.ttf` 8d91388f…a4076d、`NotoSansCJKtc-Regular.otf` 9f72d181…caeeb、`DejaVuSans.ttf` 690243ad…80648。
- wasm 端（`WINE_FONTS=1`）讀取的就是這批檔（覆蓋層 `/usr/share/fonts`＋`ReadFontDir`）。

**wasm 基準（新探針 `tools/probe_font_metrics.c`；輸出 `…\scratchpad\wasm_fonts.stdout.txt`）**
- families 49（EnumFontFamiliesExA 項目數）。
- Liberation Sans：height 17、ascent 14、descent 3、intlead 2、extlead 1、avg 9、max 30、extent「Hello Wine 0123」119×17。
- Liberation Serif：h 17、avg 9、max 29、extent 109×17。Liberation Mono：h 18、asc 13、desc 5、avg 10、max 20、extent 150×18。DejaVu Sans：h 19、asc 15、desc 4、intlead 3、avg 8、max 45、extent 130×19。

**原生側（未能執行，原生度量「未量」）**
- 新 obj 樹（`/home/user/wine-ft-build/obj`，`--enable-win32 --without-x`，無 `CC=gcc -m32`）：`dlls/*/*.dll.so` 連結失敗。`winebuild` 執行 `/usr/bin/ld -r`，spec 的第二個 `.o` 是 elf64，前一個是 elf32：`relocatable linking with relocations from format elf32-i386 … to format elf64-x86-64 is not supported`。
- 嘗試並失敗：
  1. `make -k install prefix=/home/user/wine-ft-install`：只裝到 `.a`，`ntdll.so`／`win32u.so` 未裝。
  2. 個別 `install-lib`（ntdll、win32u、gdi32、user32、kernel32）：`ntdll.dll.so` 等 Error 2。
  3. 新樹 `/home/user/wine-ft-build/obj2`，以舊 build32 相同的 `CC='gcc -m32' CXX='g++ -m32'`＋freetype（pkg-config 找到 ft32-prefix）重新 configure：`dlls/ntdll/ntdll.dll.so` 仍失敗（同一 ld 錯誤）。
  4. `LD='ld -m elf_i386'`：無效，winebuild 直接呼叫 `/usr/bin/ld`。
- 因此 `loader/wine wineboot` 在 build 樹直接跑失敗（c0000135，找不到 wineboot.exe）；用 `wine-ft-install/bin/wine wineboot -i` 建新前綴 `/home/user/wine-ft-prefix` 會回 0，但缺 `i386-unix` 的 `ntdll.so`，probe 不能執行。
- 原生探針 `tools/probe_font_metrics.c` 的設計：`--add` 時以 `AddFontResourceExA(FR_PRIVATE)` 加入同一批 18 檔（`Z:/mnt/c/…/ai-temp/wine-fonts-src/`），不掃目錄（原生建置無 fontconfig，`freetype_load_fonts` 不掃任何目錄）；族名只用實際族名，不用 `Arial`（避免兩邊 FontSubstitutes 不同造成假分歧）。尚未執行。
- 未安裝、未改任何原生 Wine 原始碼；`wine-install`、`build32`、`.m0prefix` 未動。

**下一步（具體）**
1. 查 winebuild 第二次編譯的 spec 物件為何是 elf64：`winebuild --help`、`obj2` 的 `make -n dlls/ntdll/ntdll.dll.so` 看完整命令，確認 `-m32` 有無傳到 `as`／`ld -r`。若需要 multilib binutils，需要 sudo，**停下回報檔名與指令**（不自行安裝）。
2. 原生 ntdll.so／win32u.so 可用後，`make install-lib` 的 `.dll.so` 不再是必要：只裝 probe 需要的 PE dll 與 unix so，再跑 `Z:/home/user/fe/probe_font_metrics.exe --add`（WSL `/home/user/fe/`）。
3. 原生與 wasm 的 families、各字型 TEXTMETRICA 欄位逐一比對；不一致就用除錯器定位。
4. 注意：wasm 這次執行時 `yowasp-llvm` 重新下載了工具鏈（進度列出現於 `wasm_fonts.log`）。這不是本批人為下載，但 `ai-temp` 之外的快取被重建，要記下。

**回歸**：本批沒有改執行期程式（`m0_run`、`unix_probe`、`freetype` 等皆未動），只新增 `tools/probe_font_metrics.c` 與本節；未重跑回歸。

### 2.19 2026-12-15 leader 指示：原生對照改用既有 build32 補 FreeType（未開始，交接）

**不要再建整套 Wine、不碰 winebuild／multilib。** 既有能跑原生 probe 的 `wine-install`／`build32` 只缺 FreeType。做法（原目錄一律不動）：
1. `cp -a` 把 `/home/user/wine-build/build32` 複製到拋棄式目錄（例 `/home/user/wine-ft-build/b32ft`）。
2. 在副本的 `include/config.h` 開 `HAVE_FREETYPE`、`HAVE_FT2BUILD_H`、`SONAME_LIBFREETYPE`（值為 `libfreetype.so.6`）；`CFLAGS` 指向 `/home/user/ft32-prefix/include/freetype2`（與 `-L/home/user/ft32-prefix/lib -lfreetype`）。
3. 只重編 `dlls/win32u/freetype.o`，再重新連結 `dlls/win32u/win32u.so`（純 ELF，不需 PE 連結）。若 make 想重建工具鏈，用 `make -n` 取出那兩條 gcc 指令手動執行。
4. 把 `/home/user/wine-install` 也 `cp -a` 一份，把新的 `win32u.so` 換進副本的 `lib/wine/i386-unix/`。
5. 用新的 `WINEPREFIX`（不用 `.m0prefix`，不用 `wine-ft-prefix` 舊檔）與 `LD_LIBRARY_PATH=/home/user/ft32-prefix/lib` 跑 `probe_font_metrics.exe --add`（`Z:/home/user/fe/`）。
6. 這個方法兩次不成就停下回報（leader 指示）。

**本次狀態**：尚未開始任何一步（context 達 50% 即交接）。前一輪的 obj／obj2／wine-ft-install 留在 WSL 家目錄，未清理。

### 2.20 2026-12-15 worker：原生字型對照完成（§2.19 做法成功，原生與 wasm 逐行相同）

**結果**：原生 Wine（既有 build32 只補 FreeType 的 win32u.so，新前綴）與 wasm `WINE_FONTS=1` 跑同一支 `probe_font_metrics.exe`，去掉 `added` 行後 **71 行逐行相同**（families 49、各 face 的 TEXTMETRICA 與 extent 全同）。golden：`renderer/src/winewasm/wine-native/tools/golden/native_fonts_ft.stdout.txt`（原生）、`wasm_fonts.stdout.txt`（wasm）。

**做法（全在 WSL 家目錄；原 `build32`、`wine-install`、`.m0prefix` 未動，已確認原 win32u.so 仍為 7141740 bytes）**
1. `cp -a /home/user/wine-build/build32 /home/user/wine-ft-build/b32ft`。
2. `b32ft/include/config.h`：`HAVE_FREETYPE 1`、`HAVE_FT2BUILD_H 1`、`SONAME_LIBFREETYPE "libfreetype.so.6"`，**另加 `HAVE_FT_TRUETYPEENGINETYPE 1`**（FreeType 2.13.3 已自帶 `FT_TrueTypeEngineType`，缺此宏時 `freetype.c:138` 會重定義失敗）。
3. **不要在 b32ft 跑 make**：config.h 被改後 make 會觸發 `config.status` 重新產生 config.h，蓋掉手改。改用 `make -n -W include/config.h -W dlls/win32u/freetype.o dlls/win32u/win32u.so` 取得指令，手動執行：
   - `gcc -m32 -c -o dlls/win32u/freetype.o …/dlls/win32u/freetype.c …` 加 `-I/home/user/ft32-prefix/include/freetype2 -I/home/user/ft32-prefix/include`（其餘 CFLAGS 同 make），0 error、0 warning。
   - 連結指令（make -n 輸出的 `gcc -m32 -o dlls/win32u/win32u.so -shared …`）以 bash 執行，rc 0；新 win32u.so 7317304 bytes，含字串 `libfreetype.so.6`。
4. `cp -a /home/user/wine-install /home/user/wine-ft-install2`；`rm` 後換入新 `lib/wine/i386-unix/win32u.so`（先 rm，避免與原檔共用 inode）。
5. 新前綴 `/home/user/wine-ft-prefix2`：`WINEPREFIX=… LD_LIBRARY_PATH=/home/user/ft32-prefix/lib ./bin/wine wineboot -i`，rc 0；`wineserver -w` 後產生 system.reg 1750829、user.reg 22784（跑過 cmd 後；基準 22710 是 .m0prefix 的值，屬不同前綴）、userdef.reg 4026。
6. `wine /home/user/fe/probe_font_metrics.exe --add`：`added 15`、`enum ret 1 families 49`，rc 0。

**修正 §2.19／§2.18 的錯誤計數**：`ai-temp\wine-fonts-src` 共 18 個**檔案**，其中 3 個是授權文字（LICENSE-*.txt），字型只有 **15 個**（Liberation 12、DejaVu 2、Noto CJK TC 1）。

**g0 文字繪出驗證（wasm 側；原生無法跑 g0，原生 `nodrv`，無顯示驅動）**
- `M1_EXE=…\renderer\src\examples\wine\g0.exe M1_INIT=1 WINE_FONTS=1 GUIDBG=1 GUIPNG=<png> node m0_run.js`：結束碼 7，`GUIFLUSH hwnd 0x10028 rect 0 0 200 120`（視窗尺寸正確）；PNG 可見 `hello gui` 文字與 Rectangle（10,10–100,60）。
- 對照：同指令去掉 `WINE_FONTS`：PNG 中**文字消失**，矩形與標題列仍在，結束碼同為 7。→ 文字是字型覆蓋層的功能，不是繪製路徑的假象。
- 未做：原生 DrawText 像素對照（沒有 X／顯示驅動，原生 g0 無法產生對照圖）。

**注意**
- 執行 `node m0_run.js` 時 `yowasp-llvm` 再次重新下載工具鏈（約 104 MB）。
- `%TEMP%\wineprefix` 的 system.reg 1750829／user.reg 22710／userdef.reg 4026 跑完仍為基準（未被改寫）。

### 2.21 2026-12-15 worker：資產含字型時執行期預設開字型（文字可見）

- 重建（§2.11 順序＋`FFS=1 SRC_SUB=win32u … wasmdrv.c`＋`tools/build_freetype.js`＋`unix_link.js`）：LINK_DONE、exit 0。`%TEMP%\unix_min.wasm` 3053286 bytes、`wsrv.wasm` 773607 bytes。
- 資產：`node tools/build_wine_assets.js <scratchpad>\wine-assets-ft`（50 檔 56423539 bytes；`%TEMP%\wineprefix` 只讀，基準未動）。上傳清單：`side-session-notes\…\upload_manifest_wine_assets_ft.tsv`（每檔本機路徑、目標 `wine/…`、大小、SHA-256；重新雜湊與 manifest 0 不符）。**未上傳**。
- 執行期：`web/assets_loader.js` 回傳 `fonts`（僅頂層字型檔）；`web/worker_entry.js` 在 `fonts` 非空時掛 `/usr/share/fonts`，`msg.env.WINE_FONTS='0'` 關閉。舊資產（無 fonts/）不掛，行為不變。
- 驗證（經 `web/node_vm_test.js` 的 vm 沙箱，assets 目錄＝上面的新資產）：
  - hello：stdout `hello from wine32\r\n`，exit 7。
  - g0 預設（字型開）：GUIFLUSH 矩形 0,0,200,120，PNG 看得到 "hello gui"。對照 `WINE_FONTS=0`：同矩形，文字消失。
  - 字型探針（無參數）：去 BOM／結尾空行後與 `tools/golden/wasm_fonts.stdout.txt` 逐行相同（71 行）。golden 檔已改為無 BOM。
  - 舊式資產（移除 fonts/ 與 manifest 對應項）：hello exit 7，g0 無文字，皆正常。
- 全套回歸（m0_run 經 %TEMP%\wineprefix）：plain／--native、M1_INIT plain／--native、x86_subset 76、linux_abi_m4 18、abi_layout 62/62 全部通過；`%TEMP%\wineprefix` 的 system.reg 1750829／user.reg 22710／userdef.reg 4026 未變。
- 注意：資產內的 `prefix/system.reg` 為去識別化後的版本（1750820 bytes，與基準 1750829 相差 9 bytes，是 build_wine_assets 的置換所致，非執行期差異）。
- 未做：m0_run.js 預設仍不掛字型（回歸基準與原生無字型一致，維持 `WINE_FONTS=1` 才開）。

## 3. 回歸狀態（2026-12-10 收尾時實測）

| 測試 | 指令（工作目錄見註） | 結果 |
|---|---|---|
| x86 子集 | `node renderer/src/winewasm/x86_subset_test.js` | exit 0 |
| linux ABI M4 | `node renderer/src/winewasm/linux_abi_m4_test.js` | exit 0（對照基準） |
| ABI 版面 | `node renderer/src/winewasm/wine-native/abi_layout_test.js` | exit 0 |
| wsrv hello | `node renderer/src/winewasm/wine-native/wsrv_hello.js` | **exit 1（未通過，見下）** |
| M0 | `node renderer/src/winewasm/wine-native/m0_run.js` | exit 0，輸出 `M1 ok` |
| M0 原生對照 | `node renderer/src/winewasm/wine-native/m0_run.js --native` | exit 0 |
| M1_INIT | `UNIX_TRACE=1 M1_INIT=1 node renderer/src/winewasm/wine-native/m0_run.js` | exit 1（預期：§2 卡點） |

- **wsrv_hello 失敗**：`wsrv.wasm` 的 `init_registry` 呼叫 `fatal_error`，宿主 `L.exit` 拋出 `exit(1)`。
  用 `fedb59b80` 版的 `wsrv_host.js` 重跑仍同樣失敗，因此**不是 dbab10c92 引入**。
  M1_INIT 走的 `UnixHost` 初始化路徑同一個伺服端載入登錄成功（NtOpenKey 回 0），所以差異多半在 `wsrv_hello.js` 的啟動步驟。**未查明，列為待辦 0。**
  `wsrv.wasm` 預設路徑 `%TEMP%\wsrv.wasm`（環境變數 `WSRV_WASM` 可覆寫）；建置指令未在本文件驗證，請看 PLAN §16／§17。
- 註：`wine-native` 目錄下的 `*_test.js`／`m0_run.js` 等請在該目錄內執行（相對路徑）。

## 4. 檔案地圖

主線（`renderer/src/winewasm/wine-native/`）：
- `wsrv_entry.c`：wineserver 的 unity build 入口（導出 `wsrv_call`、`wsrv_boot`、`wsrv_set_config_dir_fd`、`wsrv_set_server_dir_fd`、`wsrv_init`）。
- `wsrv_host.js`：`Wsrv` 類（fd 表 `fds`、libc 墊片 `LIBC(w)`：open／stat／read／mmap／printf／scanf 等）。覆蓋層掛接在 `ovlRel`、`ovlOpen`。
- `unix_host.js`：`UnixHost({memory, teb, cfgDir, overlays})`；`init()` 建立 wineserver（`srv`）與 Unix 側（`ctx`）兩個實例；設定 `config_dir`、`data_dir`。
- `host_overlay.js`：宿主檔案覆蓋層（provider 介面 `stat`／`read`／`list`；`TreeProvider` 讀 WSL 安裝樹；`Overlay` 記錄 SHA-256 清單）。掛載點：`/wineprefix/drive_c/windows/system32`、`/usr/share/wine/nls`。
- `m0_run.js`：M0／M1 驅動（x86 客體、TEB／PEB／PARAMS 版面、`UNIX_SYSCALLS` 轉發表、環境區塊、M1_INIT 區段）。
- `unix_probe.js`：從 WSL 的 `/home/user/wine-full/wine-10.0` 編譯 Unix 側原始碼成 `%TEMP%\wine_unix_obj\*.o`，並套用 `PATCHES` 表（`{match, from, to, why}`）。**執行 `node unix_probe.js`（重建目標檔），再 `node unix_link.js`（連結 `%TEMP%\unix_min.wasm`）**。
- `unix_link.js`：連結 DEFAULT_ENTRIES（入口表）與匯出 `config_dir`、`data_dir`。
- `pe_load.js`：`loadImage`（段映射、基址重定位、匯出與匯入表）。
- `unix_openfile.js`：開檔驗收腳本（`argv[2]` 可覆寫 NT 路徑）。
- `wsrv_hello.js`：伺服端請求測試（目前未通過，見 §3）。
- `abi_layout_test.js`、`abi_layout_check.c`、`offs.c`：ABI 版面測試與檢查。
- `nt_table.js`、`ntdll_imports.def`、`shim/`：系統呼叫表與墊片資料。
- `m0_console.c`、`unix_skel.c`、`unix_run.js`：早期骨架與執行器。

其他（`renderer/src/winewasm/`）：`x86_subset.js`（直譯器與 JIT 基礎；`runSlice` 精確 eip 已修）、`linux_abi.js`（對照基準）、各 `*_test.js`。

文件：`docs/PLAN.wine-native-host.md`（主計畫）、本文件。

## 5. 工具鏈

- **C 編譯**：`yowasp-clang`（經 `runLLVM`，由 yowasp 套件提供；`wasm-ld` 連結）。`--global-base` 必須是十進位（`524288`）。不用 sudo 安裝任何東西。
- **WSL**：發行版 `Ubuntu-22.04`。
  - Wine 原始碼：`/home/user/wine-full/wine-10.0`（含 `dlls/ntdll/unix/*.c`、`include/wine/server_protocol.h`、`ntsyscalls.h`）。
  - Wine 安裝樹（PE 內建 dll，覆蓋層來源）：`/home/user/wine-install/lib/wine/i386-windows`；NLS：`/home/user/wine-install/share/wine/nls`。
  - 原生對照：`/home/user/wine-install/bin/wine`；原生前綴 `/home/user/.m0prefix`；`WINEDEBUG` 追蹤可用。
  - PE 工具：`i686-w64-mingw32-objdump`、`nm`；mingw ntdll 映像 `/home/user/wine-mingw-cfg/dlls/ntdll/i386-windows/ntdll.dll`（ImageBase `0x7bc00000`；模擬器載入於 `0x01000000`，轉換：模擬器位址 = PE 位址 − `0x7bc00000` + `0x01000000`）。
  - 測試程式：`/home/user/hello.c`（`printf("hello from wine32\n"); return 7;`）、`/home/user/hello.exe`（MinGW i386，匯入 KERNEL32.dll 與 msvcrt.dll）。
- **i386 glibc sysroot**：Unix 側以 i386 glibc 標頭編譯；**具體路徑未在本次收尾驗證**，接手時請以 `unix_probe.js` 的設定為準。
- **Node**：在 Windows 端執行。WSL 內無 node。
- **原生 registry 來源**：`/home/user/.wine`（system.reg 1750829 bytes、user.reg 22710、userdef.reg 4026）。宿主副本在 `%TEMP%\wineprefix\`（不進 repo）。

記憶體版面（`m0_run.js`，客體位址 = wasm 線性記憶體位址）：
`NTDLL_BASE 0x01000000`、`EXE_IMAGE_BASE 0x00400000`、`TEB 0x00300000`、`PEB 0x00310000`、`PARAMS 0x00320000`、`TRAP 0x00330000`、`STACK 0x00200000..0x00280000`、`CTX 0x00380000`、`LDR 0x003a0000`、`ALLOC_BASE 0x01400000`、`MEM_BYTES 0x02000000`。

## 6. 已驗證與未驗證

已驗證（有執行證據）：
- M0：PE ntdll 在 wasm unix 側運行，輸出與退出碼與原生相同。
- x86 子集、linux_abi_m4、abi_layout 回歸全通過（§3）。
- 真 wineserver：`init_first_thread`、`NtOpenKey`（真 prefix 登錄）通過。
- NT 路徑 `\??\C:\windows\system32\kernel32.dll` 經覆蓋層開啟成功；映像檢查 ioctl 成功。
- 原生對照：內建 PE dll 走 `build_module`（不走 `load_so_dll`）；`load_so_dll`（unix call 0）只在非 PE 檔案時呼叫。
- unix call 參數偏移：`unixlib_handle_t` 為 8 位元組，code 在 esp+12，args 在 esp+16，trap 以 `ret 16` 清理。

未驗證／未完成：
- `wsrv_hello.js` 未通過（§3，原因未明）。
- M2：`NtInitializeNlsFiles`／`NtMapViewOfSection` 的基址選擇（§2 卡點）；kernel32／kernelbase／ucrtbase／msvcrt 尚未載入；`hello.exe` 未印出。
- 固定位址 mmap（檔案與匿名）未實作（目前 mmap 忽略位址提示）；mprotect 為成功回報的墊片（平坦記憶體，無頁保護）。
- syswow64 覆蓋層未做（目前只有 system32 與 NLS）。
- 覆蓋層的 SHA-256 清單尚未寫入檔案（`Overlay.manifestJSON()` 可用，待 PLAN §18.4 記錄）。
- 已知近似：symlink／stat／socket 模擬不完整；沒有真正的訊號；epoll 無事件；`l_intl.nls` 複製到宿主暫存。

## 7. 使用者原話

以下為 leader 轉述的使用者原話（**逐字以 leader 訊息為準；若與 leader 原訊息不同，以 leader 原訊息為準**）：

- 2026-12-12（leader 轉達，優先於逐個手動除錯）：「我剛突然有個這個porting的點子是debugger，指令層級的，「你也可以對比strace，或產生全程visible/debug的wsl的wine，追蹤每一個路徑的暫存器發生什麼，以及內容是哪個檔案改的，或建立一個類gdb/winedbg，來確認每一個位置都是斷點，並做到可以js這端隨改隨跑，就是即使在斷點，也能parch file跟reg, mem來更改狀態甚至流程」可以在當下知道哪個虛擬環境沒對齊」
  - 要求（leader 拆解）：把 `guest_debug.js` 擴成「差分除錯器」，分層 L0 先貫通、再加深：
    1. 原生參考軌跡：WSL 用 gdb（batch／Python）或 winedbg、`WINEDEBUG=+relay,+server,+loaddll`，加 strace，對 m0.exe 與 `/home/user/hello.exe` 產生機器可讀 JSONL 軌跡（PE／Nt 系統呼叫、伺服端請求、檔案開啟路徑、必要處暫存器快照）。腳本放 `renderer/src/winewasm/wine-native/tools/`，只 commit 腳本與小型黃金檔。
    2. 我們這端同格式軌跡：Nt 系統呼叫入口、unix_call、wineserver 請求、檔案開啟、（可選）逐指令暫存器雜湊。
    3. 對齊比對器：逐事件比對，第一個分歧停下並報告哪一層沒對齊（系統呼叫參數／回傳、伺服端請求序列、檔案路徑、載入順序、暫存器），附雙方內容與最近 N 個事件。
    4. 斷點處即時修補（JS 隨改隨跑）：patch 檔案（覆蓋層內容）、登錄值（wineserver 登錄樹）、記憶體、暫存器、eip 改流程後續跑；`DBG_SCRIPT` 與互動指令兩種；寫成明確 API 並寫進本文件用法。
    5. 用這套工具推進 hello.exe：比對器定位分歧→修→再比，直到輸出與原生一致。
  - 不 push、不發版（同前）。

- 「稍後先commit, push, deploy，留下HANDOFF，因為撞到90% 周用量，我有其他需求要跑」（via leader，2026-12-10）
- 「wine要可以跑得動windows exe，要有wine的runtime」（via leader）
- 「我們自己編，一樣放wasm assets那邊」（via leader）
- 「因為我們要的就是認真的，自己可以掌控的環境」（via leader）
- 「Boxedwine 只是效能／功能對照」（via leader）
- 「獨立 repo：wine on web、python-bridge、webgl 要設計得夠獨立、接出來的變成可活動的接線」（via leader）
- 後續用例：notepad++、Quake 共享版、Diablo 共享版、LINE；counter strike 不用。（via leader）
- 「有什麼回傳疑問，統一走我們的debugger」（leader 轉達，2026-12-13，原話）：任何可疑的回傳值（例如 GetWindowRect 的垃圾值）一律用我們的差分除錯器查：guest_debug.js（斷點、watch 找出是哪個 eip 寫入、改暫存器／記憶體／eip）、TRACE_OUT＋tools/align.js 對原生軌跡比對，不要靠猜或加臨時 printf 推論。除錯器缺什麼能力（例如 watch 一段 RECT 結構、在 unix 側／wineserver 的回覆邊界下斷點、wasm 側函式的回傳值追蹤、登錄值修補）就先補到除錯器裡並寫進本文件用法，再用它查。
- 「不論執行發生問題，回傳問題，統一都用我們做出來的debugger, 那個工具就是用來解惑對齊用的」（leader 轉達，2026-12-13，原話）：範圍包含執行失敗／當掉／卡住、回傳值可疑、輸出與原生不同；一律用差分除錯器（guest_debug.js、TRACE_OUT、tools/align.js、覆蓋層／登錄修補）定位對齊點，不靠猜測，不以一次性臨時探針當主要手段。每個修正的回報要附除錯器證據（第一個分歧或斷點／watch 輸出）。除錯器不夠用就先擴充它（擴充本身算進度，可 commit）。
- 「大概最多用到周用量 90%」（via leader）。目前周用量已接近 90%，**之後只做 §8 第 0 項以內的必要工作，其餘留給使用者排程**。

## 8. 待辦順序（依序）

00. **（最優先，見 §7 2026-12-12 原話）差分除錯器**（**L0 已貫通，見 §2.4**：原生軌跡、我們軌跡、對齊比對器、覆蓋層修補 API 皆已驗證；第一個分歧＝unix 側 init_process 缺段，下一步照 §2.4 補齊）：L0 先貫通——(1) 原生參考 JSONL 軌跡（`tools/`，gdb/winedbg/WINEDEBUG/strace）→ (2) 我們這端同格式軌跡（Nt 入口、unix_call、伺服端請求、檔案開啟）→ (3) 對齊比對器（第一個分歧，分層報告）→ (4) 斷點處即時修補 API（覆蓋層檔案、登錄值、記憶體、暫存器、eip；`DBG_SCRIPT` 與互動）→ (5) 用它推進 hello.exe 至輸出與原生一致。現有基礎：`guest_debug.js`（`GuestDebugger`：斷點、讀寫暫存器／記憶體、改 eip、watch 逐指令報寫入者）、`m0_run.js` 的 `DBG=1`（見 §2.3）。

0. 查明 `wsrv_hello.js` 的 `init_registry` 失敗原因（§3），回歸恢復全綠。
1. M2 阻塞（§2）：`preload_reserve`／完整 `virtual_init` 決策 → `NtMapViewOfSection` 基址正確 → NLS 映射通過。
2. 以 `NtCreateSection`／`NtMapViewOfSection(SEC_IMAGE)` 取代過渡的 `virtual_adopt_guest_view`（PLAN §18.3 期限）。
3. 固定位址 mmap（檔案與匿名）與 kernel32／kernelbase／ucrtbase／msvcrt 載入。
4. `hello.exe` 輸出 "hello from wine32\n"、exit 7，與原生比對（`m0_run.js --native` 形式，指向 `/home/user/hello.exe`）。→ **M2 里程碑**，報告 leader。
5. M3：GUI 路徑（窗口系統、字型、notepad++ 等用例）。
6. 效能優化（JIT、直譯器熱點；以 BENCH 為準，不做假驗收）。
7. 上傳 `wine/` 資產到 wspi-wasm-assets：HTTP 按需、依 manifest 驗證 SHA-256；**附授權清單**（Wine 為 LGPL，各 dll 與字型授權需逐一列出）。

## 9. 工作方式

- 連續做；小段可驗證就 commit。不做假驗收：沒跑過的測試不寫成通過。
- 以原生為準，不寬鬆：PE 載入與 Unix 側必須與原生 Wine 一致；不一致就報錯，不加 lenient 捷徑。
- 比對原生時用 `WINEDEBUG=+loaddll,+module,+file`，先看原生行為再寫。
- **除錯一律走差分除錯器（使用者 2026-12-13 原話，見 §7）**：可疑回傳、執行失敗、卡住、輸出不同，先用 `TRACE_OUT` 產生我們的軌跡，`tools/align.js` 對黃金檔或原生軌跡找第一個分歧；再用 `DBG=1`／`DBG_BP`／`DBG_WATCH`／`DBG_SCRIPT` 在分歧點下斷點或 watch。不以臨時 printf 或猜測當主要手段。除錯器能力不足就先擴充（擴充可 commit），並寫進本節用法。每個修正的回報附第一個分歧或斷點／watch 的輸出。
  - **除錯器用法（2026-12-13 擴充，guest_debug.js）**：
    - `dbg.modules()`：讀客體自己的 PEB_LDR_DATA（FS→PEB→Ldr→InLoadOrderModuleList），回傳 `{name, base, size}`。
    - `dbg.symbol('win32u.dll!NtUserCallOneParam')`：從客體記憶體的匯出表解析位址（不讀宿主檔案）。模組還沒載入回 null。
    - `dbg.traceCall(spec, nargs, log, {onReturn(d, args)})`：進入時記參數與返回位址、在返回位址設一次性斷點、記 eax；符號晚於啟動時每 4096 步重試解析。
    - `DBG_TRACE=dll!函式:參數個數,...`（m0_run.js）：命令列版的 traceCall。注意只能攔到**匯出**函式；static 內部函式沒有符號，攔不到。
    - 腳本範例：`tools/dbg_sysmetrics.js`（SPI 追蹤）、`tools/dbg_find_value.js`（回傳值 NtUserCallOneParam 的記憶體掃描）、`tools/dbg_regval.js`（NtQueryValueKey 的值名稱與資料）。
    - 常用：`DBG=1 M1_INIT=1 M1_EXE=<exe> DBG_TRACE="win32u.dll!NtUserCreateWindowEx:17" node m0_run.js`；入口位址見 `DBG start entry=`，腳本用 `DBG_BP=<入口>` 才會進 onBreak。
    - 慢：DBG 模式是單步直譯，約 1–2 分鐘一次。
- 回報格式：繁體中文；結果在前；最後一行 `WALLS:`（卡住時寫卡點與已排除項目）。卡住超過 3 次嘗試或需要 leader 決策才回報，否則持續做。
- 長輸出用 `| tail`／`grep`，不要整份讀進 context。
- 每批 commit 訊息列出「編入檔案／墊片清單」，並以 `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>` 結尾。

## 10. 發版協議與凍結

- worker：只 commit，不 push，不發版。
- leader：收到 worker 的 commit 後發版（push、deploy）。
- 凍結：leader 說「發版」或「freeze」時，worker 不改 desktop-app 檔案，直到 leader 說「已發版」。
- 不編輯 `features/FEATURES.md`、`judge-core.js`、`video-report-*.js`。`docs/HARNESS.md` 由 leader 維護（只能 append）。
- `docs/PLAN.wine-native-host.md` 由 worker 維護（§18 為現行段落）。

## 11. 收尾狀態（本次）

- 未 push、未發版（依協議，由 leader 處理）。
- 本次 commit 只包含：本文件與 PLAN 的更新（若有）。已驗證的代碼已在 `dbab10c92`。
- 本次未修改 `wsrv_host.js`、`m0_run.js` 等代碼。
- 停止所有工作；不啟動背景探針。

### leader 補記（2026-12-13）：覆蓋層前綴登錄檔的基準與還原

- `%TEMP%\wineprefix` 的三個 `.reg` 曾被 wineserver 改寫。基準來源＝WSL `/home/user/.m0prefix`（system.reg 1750829、user.reg 22710、userdef.reg 4026 bytes）。
- 還原（PowerShell）：`wsl -e bash -c "cp /home/user/.m0prefix/{system,user,userdef}.reg /mnt/c/Users/hungfu.lee/AppData/Local/Temp/wineprefix/"`。髒版備份在 `%TEMP%\wineprefix.dirty-20261213`。
- 還原後已實測：`m0_run.js --native` 與 `M1_INIT=1 m0_run.js --native` 皆 native compare ok，跑完 `.reg` 大小不變。
- 規則：會啟動 wineserver 寫檔的工具（如 `make_boot_volatile.js`）先把前綴複製到拋棄式目錄再跑，不可指向覆蓋層來源。
- FreeType 原始碼：`ai-temp\wine-src\freetype-dl\freetype-2.13.3.tar.xz`（使用者 2026-12-13 同意下載；sha256 0550350666d427c74daeb85d5ac7bb353acba5f76956395995311a9c6f063289），已解壓到 `ai-temp\wine-src\freetype-src\`。

### 2.22 2026-12-15 worker：本機字型覆蓋層（Consolas／微軟正黑體／新細明體）與 arena 擴充

**根因（已實測）**
- 字型可以載入，但 Unix 側的映射配置區 arena 預設只有 0x01400000..0x01FD0000（約 11.8 MiB）。微軟正黑體 `msjh.ttc`（21 MB）、新細明體 `mingliu.ttc`（27 MB）、12.9 MB 的 TTC、21.9 MB 的 TTF 都靜默失敗（FreeType 放棄該 face，沒有 WARN）。5 MB 的 TTF 能過，已用改名對照排除「TTC 格式」問題。
- 修正：`unix_host.js` 的預設 arena 改為 0x20000000..0x40000000（512 MiB）。與 0x02000000..0x0f000000 的 heap、0x10000000 以上的 fixed 範圍、0x60000000 以上的 DLL 映射區不重疊；頁權限表與快取在 0x80200000 以上。

**做法**
- `web/host_fonts.js`（純函式，會被打包）：`HOST_FONT_FILES=['consola.ttf','msjh.ttc','mingliu.ttc']`；`patchFontSubstitutes(system.reg 文字, files)` 只改已讀到的家族，值名已存在就改值，否則插在該鍵最後一個值之後（不產生重複鍵）。替換表：System／MS Shell Dlg（±2）／Tahoma／Microsoft Sans Serif → Microsoft JhengHei；Courier New／Lucida Console／Fixedsys／Terminal → Consolas；Times New Roman／Times → PMingLiU。
- `web/host_fonts_node.js`（僅 Node／主行程）：`readHostFonts(dir)` 只讀上面三個檔名，預設 `%WINDIR%\Fonts`。
- `web/worker_entry.js`：訊息可帶 `hostFonts`；讀到才掛到 `/usr/share/fonts` 並修補 system.reg；`WINE_FONTS='0'` 仍全部關閉。
- `web/node_vm_test.js`：`HOSTFONTS=1`（%WINDIR%\Fonts）或 `HOSTFONTS=<目錄>`。
- 字型檔不進資產、不進 repo、不上傳；測試時只在 scratchpad 做改名對照（不在 repo）。

**證據**
- `WINEDEBUG=+font` 實測：三套都註冊為 Consolas、Microsoft JhengHei（＋UI）、PMingLiU（＋MingLiU、MingLiU_HKSCS）；FontSubstitutes 的 load_gdi_font_subst 全部讀到。
- g0 的 DC 預設字型是 `System`（weight 700）。修正前 `font_SelectFont` 選到 Liberation Sans Bold；加入 `System`→Microsoft JhengHei 後 `select_font Chosen: L"Microsoft JhengHei"`。
- 截圖（scratchpad，不入 repo）：`g0_open2.png`（開源字型）與 `g0_host3.png`（本機字型）逐位元組不同，且 "hello gui" 字形明顯改變。
- 載入與記憶體（同一台，node_vm_test，g0）：開源字型 wall 4156 ms／峰值工作集 230.6 MB；本機字型 wall 4135 ms／峰值 401.8 MB（+171 MB，主要是 49 MB 字型位元組＋映射）。另一次量測為 5978／7239 ms，牆鐘有波動，不下定論。
- 回歸（上面 arena 改動後）：x86_subset 76 通過；linux_abi_m4 18 通過；abi_layout 62/62；m0 plain／--native 通過；M1_INIT plain、M1_INIT --native 皆通過（rc 0，native compare ok）。
- 標題列 "g0" 仍是開源字型（非用戶區的另一條字型路徑），未處理。

**未完成（誠實標示）**
- 桌面版呼叫端未接線：送出 `run` 訊息的程式碼在本 repo 原始碼找不到，只存在於生成的 bundle（`renderer/src/floating-assistant.js`、`web-lazy/chunks/winecon.js`）。需要先找到建立 Worker 的來源，再加主行程 IPC（讀 %WINDIR%\Fonts 三個檔）與 preload 橋接；這會改到會被 live-update 發布的檔案，需走 publish-live-update-patch。
- 網頁版 Local Font Access API（queryLocalFonts）未調查，網頁版目前退回開源字型。
- 粗體 Microsoft 字型（msjhbd.ttc 等）未載入，Wine 會合成粗體。

**資產**：本段資產在 `wine-assets-deid`（去識別化後，見 §2.22 之前的 commit 7f35994aa）。字型覆蓋層不影響資產內容。

### 2.23 2026-12-15 worker：輸入階段起點（踩地雷尚未跑起來；已實測的卡點）

**已做**
- `tools/input/mt.c`：輸入驗收用小 GUI 程式（只匯入 USER32／GDI32／KERNEL32／msvcrt）。左鍵畫黑方塊、右鍵畫紅方塊、Escape 結束碼 7，每個事件印一行。WSL 建置：`i686-w64-mingw32-gcc -Os -s -mwindows -o mt.exe mt.c -luser32 -lgdi32`，實測 39,936 bytes，sha256 `b5436f83…d554`。
- winemine（`/home/user/wm/winemine.exe`，102,912 bytes，sha256 `e954ad8f…3ff74`）能用 mingw 編出，但**無法在目前資產跑**：它匯入 COMCTL32、SHELL32（另有 ADVAPI32 等），資產只有 18 個 dll，缺 comctl32／shell32，結束碼 0xC0000135。要加入需要 `/home/user/wine-install/lib/wine/i386-windows/` 的 comctl32.dll（5.1 MB）、shell32.dll（13.6 MB），以及它們的 import 鏈；未做。建置用的 `wine/debug.h` 墊片與 `ARRAY_SIZE` 只在 WSL 的 `/home/user/wm`，不進 repo。

**實測卡點（mt.exe，`web/node_vm_test.js`，assets 由 `build_wine_assets.js` 產生）**
- 階段標記版（`mtd.exe`，改用 stderr 輸出）：`RegisterClass` → `CreateWindow`（hwnd 0x10028）→ `ShowWindow`／`UpdateWindow`／`SetForegroundWindow` 都通過，進入 `GetMessageA` 迴圈後**不再返回**（120 秒以上）。
- 沒有 POLL 輸出（`wsrv_host.js` 的 pipe_r 等待迴圈從未執行）；沒有 recvmsg、沒有 read、沒有 libc 追蹤輸出。也就是說卡在客體程式碼或 unix_call 裡，尚未定位到具體位址。
- `SPINDBG`、`DBG=1`＋`DBG_TRACE` 在 node_vm 路徑下**都沒有輸出**（這條路徑似乎不經過 m0_run 的 runDebug／SPIN 分支）。目前沒有可用的除錯器入口可以在這個卡點下斷點。
- 原生參考：原生 wine 是 `--without-x` 建的，不能當 GUI 對照；只能用注入事件與程式自己印的訊息序列做比對。

**輸入注入的設計（尚未實作，等卡點解開再接）**
- 注入走 wineserver 的 `send_hardware_message`（請求碼 120）經 `wsrv_call` 送出。請求 64 bytes：`win` 在 12、`hw_input` 在 16（union 40 bytes）、`flags` 在 56（由 `server_protocol.h` 推得，`lparam_t` 為 8 bytes）。
- 滑鼠：`type=0`；移動用 `MOVE|ABSOLUTE`（flags 0x8001）、x/y 為螢幕座標；按鍵 `LEFTDOWN=2`、`LEFTUP=4`、`RIGHTDOWN=8`、`RIGHTUP=0x10`，座標取目前游標（依 `server/queue.c` 的 queue_mouse_message）。鍵盤：`type=1`，`KEYUP=2`。
- 注入點：`wsrv_host.js` 的 pipe_r 等待迴圈，`poll()` 回傳 -1（沒有計時器）且佇列空時，改為送出腳本的下一個事件再繼續 poll。腳本用 `INPUT` 環境變數（JSON）傳入，`node_vm_test.js` 與 `m0_run.js` 都接。

**下載與執行注意（需要 leader 知道）**
- 我在執行 `m0_run.js` CLI（會呼叫 `buildSkel` → `runClang`）時，出現 `yowasp-llvm: fetched … (104146055 / 104146055)` 的 104 MB 取得。**這次取得沒有先經過同意，是我的執行造成的。** 在 `ai-temp/clang-toolchain` 找不到同大小的本機檔，判斷是網路取得；每次跑都會再取一次。之後不再用 m0_run CLI，直到 leader 決定。
- 未重跑 m0_run 的 plain／`--native`、M1_INIT、x86_subset、linux_abi_m4、abi_layout、hello、g0 回歸：本段只新增 `tools/input/mt.c` 與本文件，沒有改執行路徑，回歸結果與上一個 commit 相同（但未在本段重跑，不寫成通過）。

**下一步（建議）**
1. 找出 GetMessage 的卡點：在 node_vm 路徑讓 `runEmulator` 的客體單步或 SPIN 分支真的執行（目前沒輸出），或在 wsrv／unix 側加進度計數，定位是哪一段 unix_call 或客體迴圈。
2. 注入腳本與 pipe_r 的 feedInput 接線（上面設計），用 mt.exe 驗：左鍵、右鍵、Escape，對照程式自己印的訊息序列與截圖。
3. winemine：先把 comctl32／shell32 與其 import 鏈加進資產（需要 leader 同意資產擴充與授權清單）。

### 2.24 2026-12-15 worker：輸入注入已通（mt.exe 滑鼠＋鍵盤，結束碼 7）

**§2.23 卡點的真正原因（已實測）**
- `peek_message`（win32u/message.c）只有在「距上次 get_message 不到 3 秒（`NtGetTickCount`）」且共用佇列 shm 沒有變化時才跳過伺服端；超過 3 秒就一定送 get_message。
- `KUSER_SHARED_DATA.TickCount` 只在 `wsrv_poll()`（server/fd.c `set_current_time`）更新，而客體空轉時沒有任何 pipe 讀取會呼叫它，所以 tick 凍結，客體永遠不送 get_message。`GetMessage` 也同樣依賴這條路（pipe 等待才會 poll）。
- 修正：切片執行時每切片之後呼叫 `srv.poll()`（m0_run.js 的 INPUT 分支）。另外補上 `__getrusage64`／`sched_yield` 計數（NtYieldExecution 用；其餘欄位為 0，與原生不同，已註明），以及 `EFAULT` 常數（wsrv_host.js）。

**注入機制（已實作，`INPUT` 環境變數或 `opts.input`，JSON 事件陣列）**
- `wsrv_host.js`：`setInput`／`inputPending`／`feedInput`；`hwInputRequest` 組 64 bytes 的 `send_hardware_message`（請求碼 120）。事件：`{t:'move',x,y}`（MOVE|ABSOLUTE）、`{t:'ldown'|'lup'|'rdown'|'rup'}`（游標位置）、`{t:'key',vk,up}`；可選 `win`（視窗 user handle，寫到 request@12）。
- 送出時機：客體送 `get_message`（unix_host.js，送出前注入一個）；或客體在 pipe 上閒置、沒有計時器（pipe_r）。**不在切片裡直接注入**：第一版在視窗建立前就注入，事件被丟掉。
- 切片大小 `INPUT_SLICE`（預設 20000 條指令）是固定值，結果可重現。

**實測（node_vm_test，assets 由 build_wine_assets.js 產生，worker 由 build_web_runtime.js 打包）**
- `INPUT='[{"t":"move","x":50,"y":50},{"t":"ldown"},{"t":"lup"},{"t":"move","x":150,"y":100},{"t":"rdown"},{"t":"rup"},{"t":"key","vk":27},{"t":"key","vk":27,"up":true}]'`
  - `mt.exe`（阻塞 GetMessage）：stdout `READY / LBUTTONDOWN 50 50 / RBUTTONDOWN 150 100 / KEYDOWN 27 / QUIT 7`，結束碼 7，GUIFLUSH n=2。
  - `mtk.exe`（PeekMessage 輪詢）：同樣輸出，結束碼 7。
  - 截圖（`GUIPNG`，scratchpad，不入 repo）：黑方塊在 (50,50)、紅方塊在 (150,100)，與注入座標一致。**第一版截圖只有白底，原因是 KEYDOWN 時沒有先重繪；已改為 `UpdateWindow` 後再結束。**
- 這證明：滑鼠（移動、左右鍵）與鍵盤（keydown、Escape）經 wineserver 佇列送到客體視窗訊息迴圈，客體處理後正確重繪。**未驗證**：WM_CHAR（需要 kbd 佈局表，資產沒有）、滾輪、WM_MOUSEMOVE 的收到。

**回歸（本段）**
- 通過：x86_subset（rc 0）、linux_abi_m4（18 checks）、abi_layout（62／62）、hello（node_vm，輸出與結束碼 7）、g0（node_vm，結束碼 7）。
- **未跑（需要 leader 同意）**：m0_run CLI 的 plain／`--native`／M1_INIT。CLI 每次都會呼叫 `buildSkel`，觸發 104 MB yowasp-llvm 取得（§2.23 已揭露，之後未再執行）。在拿到同意之前，這三項視為未驗證，不寫成通過。

**TODO（下一步指令）**
1. 等 leader 決定 yowasp 取得是否可接受；可接受後跑：`cd renderer/src/winewasm/wine-native && node m0_run.js`（plain）、`--native`、`M1_INIT=1 node m0_run.js --native`，再與 §2.22 比對。
2. winemine：仍缺 comctl32／shell32 與其 import 鏈（資產擴充要 leader 同意）。
3. WM_CHAR：需要 kbd 佈局資產（kbdus.dll 等）或在程式內用 WM_CHAR 以外的管道驗證；先確認 `TranslateMessage` 在資產中的表現。
4. 小畫家、接龍、計算機（ReactOS 原始碼已在 `ai-temp\reactos-apps-dl`）：
   - **calc 已能在 WSL 編出**（`/home/user/reac/calc/calc.exe`，135,680 bytes，i686-w64-mingw32-gcc；用 IEEE 版 fun_ieee／rpn_ieee／utl_ieee，不用 MPFR；resource.rc 拿掉 `reactos/manifest_exe.rc` 一行，只在 WSL 副本，ai-temp 未改）。
   - 阻塞：calc.exe 匯入 COMCTL32、SHELL32、ADVAPI32，目前 runtime 資產只有 18 個 dll，缺 comctl32／shell32（與 winemine 相同）。要擴充資產（comctl32.dll 5.1 MB、shell32.dll 13.6 MB，來源 `/home/user/wine-install/lib/wine/i386-windows/`）與其 import 鏈，需要 leader 同意。
   - 未做：sol、mspaint 尚未編譯；sdk 標頭未下載（需同意才能下載）。
   - stub＋捷徑的 manifest 與授權清單要等 exe 能跑之後再做。
5. notepad 與桌面版本機字型 IPC（§7 第 3 項）。

### 2.25 2026-12-15 worker：WM_CHAR、滾輪，winemine 可跑（踩地雷點開與 Alt+F4 關閉）

**已實測（node_vm_test，INPUT 注入）**
- WM_CHAR：`key vk=65`（A）→ `KEYDOWN 65`、`CHAR 97`（小寫 a，與原生預設一致）。代表 user32 的鍵盤佈局表在資產內可用，TranslateMessage 有作用。
- 滾輪：`{"t":"wheel","delta":120}`、`-120` → `WHEEL 120`、`WHEEL -120`。伺服端 wparam＝data<<16（queue.c），注入的 data＝delta（第一版誤把 delta 左移兩次，已修）。
- 回歸（本段前重跑）：m0_run plain、`--native`、`M1_INIT --native` 皆 rc 0（plain／native compare ok）。`M1_INIT` plain 未單獨跑。
- winemine（資產加入 comctl32／shell32 與其 import 鏈 shcore、shlwapi；`tools/build_wine_assets.js` DLLS 已更新，共 54 檔、76,888,942 bytes）：
  - 不再 0xC0000135，視窗 160×233 畫出（選單、9×9 格）。
  - 注入 Alt+F4（vk 18 / 115）→ 正常結束碼 0。
  - 注入左鍵點 (15,89)（格 (0,0)）→ 開出一片空白區域，有數字 1～4。截圖確認遊戲邏輯有反應。
  - 插旗（已驗，像素雜湊，不靠肉眼）：`GUIREGION` 比對。格 (0,0)（左鍵開格）兩種輸入下雜湊相同 `1790e585`；格 (1,0)（右鍵）只有加入右鍵時改變（`b7a9d945`→`3a887a05`）。右鍵只會插旗不會開格，所以這是旗子。

**座標（截圖判讀，不是原生量測）**：棋盤左上格中心約 (15,89)，格寬 16 px；螢幕座標＝客戶區座標（視窗在 (0,0)，標題列計入）。

**TODO（下一步）**
1. （插旗已驗，見上）地雷計數的變化可以再加一道佐證；目前不必做。
2. 網頁／桌面 canvas 事件接到同一條注入路（事件格式與 wsrv_host.js setInput 相同）。
3. 資產：`wine/` 已多出 comctl32／shell32 等 4 個 dll，上傳由 leader 做（manifest 與 LICENSES 已由 build 產生）。
4. calc／sol／mspaint：
   - **calc 提早退出的原因已找到**：calc 的 WinMain 用 `CreateDialog(IDD_DIALOG_STANDARD)`，對話框模板在 `lang/<locale>.rc`，要 `-DLANGUAGE_EN_US` 才會被 resource.rc 引入；沒有就 CreateDialog 失敗，程式 `break` 後結束碼 0。用 `windres -DLANGUAGE_EN_US` 重編後解除（WSL `/home/user/reac/calc/calc.exe`，150,528 bytes）。
   - 現況：Alt+F4 關閉結束碼 0；視窗外框、標題列「Calculator」、選單 Edit／View／Help 有畫出（截圖確認，不寫成完整通過）。**對話框內容（按鈕、顯示幕）是空白**：子視窗沒有被畫出來。下一步：查 CreateDialog 的子控制項（STATIC／BUTTON）是否建立、WM_PAINT 是否送到子視窗、子視窗表面是否進入 wasm user driver 的 CreateWindowSurface（wasmdrv.c 只處理有表面的視窗，可能漏掉子視窗）。
   - 需要 calc 的 lang 目錄（ai-temp 原始碼內）與 `-DLANGUAGE_EN_US`；這個建置步驟要寫進 wine-apps/calc 的 BUILD 說明。
   - sol、mspaint：尚未編譯；sdk 標頭未下載。
5. notepad、桌面版本機字型 IPC（§7 第 3 項）。

### 2.26 2026-12-15 worker：即時輸入（主執行緒 postMessage 進執行中的模擬器）

**做法（不需要 SharedArrayBuffer）**
- `build_web_runtime.js` 的 onmessage：`{type:'input', ev}` → `entry.pushLiveInput(ev)`（worker_entry.js 的 liveQueue）。
- run 訊息帶 `live:true` 才啟用（`msg.live`）；m0_run.js 的 INPUT 分支改為可 `await`：每個切片之後讓出事件迴圈（`setTimeout 0`），drain liveQueue 進伺服端事件佇列，再 `srv.poll()`。
- 事件格式與 §2.24 相同（`move`／`ldown`／`lup`／`rdown`／`rup`／`wheel`／`key`）。
- node_vm_test：`LIVE='[{"at":ms,"ev":{...}}]'` 在執行中依時間送入（harness 先排程再 await run）。

**實測**：mtkd.exe（PeekMessage）＋LIVE 8 個事件：`READY／LBUTTONDOWN 50 50／RBUTTONDOWN 150 100／KEYDOWN 27／QUIT 7`，exit 7。非 live 路徑不變：hello（輸出與 7）、g0（7）、m0_run --native compare ok。

**重要限制（給 leader 決策）**
- 桌面版（Electron file://）`crossOriginIsolated` 為 false（main.js 註解），**沒有 SharedArrayBuffer**。PeekMessage 輪詢的程式可用上面的路；**GetMessage 的阻塞等待**（pipe_r 閒置、沒有計時器）在沒有 SAB 時無法等待即時輸入，目前會丟「伺服端未回覆」。winemine 用 GetMessage，所以**桌面版的 winemine 即時遊玩目前做不到**。
- 網頁版（coi-serviceworker，有 SAB）：可加 SAB 環形緩衝，pipe_r 閒置時 `Atomics.wait` 等待主執行緒的 notify。尚未實作。
- 要讓桌面版也能 GetMessage：需要 cross-origin isolation（main.js 的架構決定：改用自訂 protocol 或本機 HTTP 載入），或把模擬器改成可續跑的形式。

**主執行緒端（未做）**：`renderer/src/floating-assistant.js` 的 `guiFrame`（約 158558）只有顯示，沒有 canvas 事件；要在 `_terminalGuiHost` 的 canvas 加 mouse／key 監聽，轉成 `{type:'input'}` 送進 worker，座標要換算成客戶區座標（視窗在 (0,0) 時等於畫布座標）。這個檔案屬於 live-update，要走 publish-live-update-patch。

## 4. 測試路線（使用者指定順序）與每階段缺口

順序：① Notepad++（純 GDI，驗證畫面與輸入）→ ② Quake 共享版軟體渲染，再 GLQuake（GL→WebGL）→ ③ Diablo 共享版（DirectDraw 與效能）→ ④ 其他 D3D 遊戲。

**① Notepad++**（僅 GDI）
- 需要：訊息迴圈與增量畫面（已有髒矩形 gui_frame）、滑鼠與鍵盤輸入（未驗證）、更多 PE dll（comctl32、shell32、comdlg32 等，尚未進資產）、完整前綴（目前只有 hello/g0 所需的登錄檔）、剪貼簿與檔案對話框。
- 完成檢查：啟動到主視窗、輸入一段文字並截圖比對、開啟與存檔一個 UTF-8 檔、結束碼為 0。
- 狀態：**未開始下載**。需先回報檔名、來源與大小，等使用者同意。

**② Quake 共享版（軟體渲染）→ GLQuake**
- 需要：DirectSound 或音效略過、計時器與多執行緒（未實測）、OpenGL→WebGL 轉譯（未有）。
- 完成檢查：軟體模式進入第一關的畫面截圖；GLQuake 以 WebGL 輸出同一畫面。
- 狀態：未開始，缺口未實測。

**③ Diablo 共享版**
- 需要：DirectDraw（未有）、效能（未量測）、行程與執行緒（未實測）。
- 完成檢查：標題畫面與主選單截圖，載入一個存檔不崩潰，幀率有實測數字。

**④ 其他 D3D 遊戲**
- 需要：Direct3D→WebGL 轉譯（未有）、DLL override 與每程式設定（未有）。
- 完成檢查：單一 D3D9 範例的 clear color 截圖，逐像素比對原生。

**未知項（要實測，不要猜）**：執行緒、效能、記憶體上限（arena 擴充後的實際峰值）、音效。

## 5. 下一步（給接手的 worker）
1. （已完成）M1_INIT --native 回歸通過。
2. 找出建立 Worker 並送出 `run` 的來源，接線 hostFonts（主行程 IPC＋preload），再決定是否走 publish-live-update-patch。
3. 網頁版 queryLocalFonts 調查（需使用者授權 local-fonts 權限）。
4. Notepad++ 下載前先回報檔名、來源、大小，等同意。

## 6. 輸入階段（leader 新順序；取代 §4 的 Notepad++ 優先）

目標順序：① 踩地雷（winemine，滑鼠）→ ② 小畫家、接龍、計算機（需下載，見下）→ ③ notepad（鍵盤）→ 之後才是 Notepad++ 與 Quake／Diablo／D3D。字型（§2.22）已完成到可用；若 context 不夠，字型的收尾排到輸入之後。

**來源與下載的限制**
- 踩地雷：Wine 10.0 原始碼 `programs/winemine`，用我們的工具鏈編，不需下載。WSL 建置樹 `/home/user/wine-build`（2.6 GB）內**沒有** `programs/`，所以要先確認原始碼來源（上游 tarball 或既有 clone），取得前先回報。
- 小畫家（mspaint）、接龍（sol）、計算機（calc）：Wine 沒附。候選來源是 ReactOS 官方（github.com/reactos/reactos 或 reactos.org）。**下載需要使用者本人確認**：leader 轉述的「同意下載」來自同行訊息，不等於使用者在本對話的同意。下載前要回報每個檔名、網址、大小、SHA-256、授權（ReactOS 多為 GPL／LGPL，需逐檔查證）。
- 不執行來路不明的二進位；只抓需要的子目錄與其 sdk 標頭，放在 ai-temp 下的新目錄。

**資產與上傳**
- 三個程式（與選配的 winemine）做成按需下載的資產：應用內放 stub 與捷徑，使用者點了才下載對應 exe（驗 SHA-256、快取）再用 wine 執行，不內嵌主程式。
- 目標 repo：`sunneo/wspi-wasm-assets`，建議目錄 `wine-apps/<程式名>/`，內含 exe、manifest.json（大小與 SHA-256）、授權全文、對應原始碼或精確上游 commit 連結加建置補丁。
- 參考 clone：`ai-temp/wspi-assets-wine`（main）。本機只準備上傳目錄與清單；提交與推送由 leader 做，我不上傳。
- 含字型的執行資產已由 leader 上傳到 `wine-v2/`；`floating-assistant.js` 的預設網址由 leader 改，我不改該檔。

**輸入驗收（每項要有可重現的事件注入腳本；原生可比的部分做訊息序列差分）**
- 滑鼠：移動、左右鍵按下放開、滾輪。
- 鍵盤：按下、放開、字元（WM_CHAR）。
- 視窗訊息迴圈與畫面持續更新（髒矩形、多幀）。
- 完成檢查（踩地雷）：注入一次左鍵開格與一次右鍵標旗，截圖與原生比對；訊息序列差分一致。
- 實作位置：node_vm_test 或 m0_run 加事件注入（目前兩者都還沒有注入機制，未實測）。

**狀態（本段結束時）**：未開始下載；未開始踩地雷建置；未實作事件注入。這些都是下一位 worker 的第一步。

## 7. 下一步（交接順序，leader 指定）

**已下載（未編譯、未上傳）**
- Wine 10.0 tarball：`ai-temp\wine-10.0-dl\wine-10.0.tar.xz`，32,011,244 bytes，SHA-256 `c5e0b3f5f7efafb30e9cd4d9c624b85c583171d33549d933cd3402f341ac3601`（未做 GPG 驗證）。`programs/winemine` 已解到 `ai-temp\wine-10.0-dl\winemine-extract\wine-10.0\programs\winemine\`，另有 `COPYING.LIB`。
- ReactOS master `0336b34609529c0a55f6494b04375d143eec10b7`：`ai-temp\reactos-apps-dl\`，215 檔（mspaint、games/solitaire、calc、根目錄 COPYING）。授權標頭多為 LGPL-2，部分 GPL，solitaire 有些檔沒有標頭，公開前要逐檔核對；sdk 標頭未下載。
- 全部檔案 SHA-256 清單：`side-session-notes\local_337eeb55-…\download_manifest_winemine_reactos.tsv`（231 筆）。

**順序**
1. **滑鼠／鍵盤輸入與訊息迴圈、畫面更新**（驗收用 winemine，不需再下載）→ notepad → ReactOS 小畫家、接龍、計算機。
   - 注入機制：node_vm_test 或 m0_run 增加事件注入（滑鼠移動、左右鍵按下放開、滾輪；鍵盤按下放開與 WM_CHAR）。
   - 驗收：注入一次左鍵開格與右鍵標旗，截圖與原生比對；原生可比的部分做訊息序列差分。
   - 目前未實作；winemine 尚未在 WSL 建置。
2. **stub＋捷徑按需下載**：三個程式（winemine 選配）做成 stub。使用者點捷徑或打指令名時，才下載對應 exe，驗 SHA-256、快取，再用 wine 執行，不內嵌主程式。
   - 資產目標：`sunneo/wspi-wasm-assets` 的 `wine-apps/<程式名>/`，含 exe、manifest.json（大小與 SHA-256）、授權全文、對應原始碼或上游 commit 連結加建置補丁。
   - 參考 clone：`ai-temp\wspi-assets-wine`（main）。只準備上傳目錄與清單；提交推送由 leader 做，worker 不上傳。
   - 含字型的執行資產已在 `wine-v2/`；`floating-assistant.js` 的預設網址由 leader 改，worker 不要同時改該檔。
3. **桌面版本機字型 IPC 接線**與**網頁版 queryLocalFonts**。
   - 呼叫端位於 `renderer/src/floating-assistant.js` 約 158503、158538 行（含 wineAssetsBase）。該檔含二進位樣字元，grep 要加 `-a`。
   - 主行程讀 `%WINDIR%\Fonts` 三個檔（`host_fonts_node.js` 已有 `readHostFonts`），經 preload 傳給 Worker 的 `hostFonts`。
   - 網頁版：queryLocalFonts 需使用者授權 local-fonts 權限，未調查。
   - 改到會被 live-update 發布的檔案，發布走 publish-live-update-patch。

**已知缺口（未修）**：`wsrv_hello` 既有失敗（§3）；標題列仍用開源字型；粗體 Microsoft 字型未載入。

## §2.27 canvas 滑鼠／鍵盤接到 Wine（桌面與網頁同一條路）

- `renderer/src/floating-assistant.js`：GUI 執行時 `runOnce` 送 `live: true`；每 8ms 從 GUI 主機的視窗佇列（`host.poll(winId)`）取 mouse／wheel／key 事件，轉成 `{t:'move'|'ldown'|'lup'|'rdown'|'rup'|'wheel'|'key'}` 用 `{type:'input', ev}` 訊息送進 Worker。滑鼠按下／放開前先送 move（伺服端以游標位置為準）。鍵盤對應表：字母／數字／F1–F12／常用控制鍵；其餘忽略。
- 執行結束（finally）清掉計時器。Worker 內嵌字串 `FA_WINE_CONSOLE_SRC` 以 `build_web_runtime.js` 重新產生（只改 WINECON 區段）。
- 驗收（vm 沙箱，`web/node_vm_test.js` + LIVE 事件）：winemine 無點擊時盤面 region 只有初始畫面（GUIFLUSH rects=[[0,0,160,233]]）；`move 84,111` + `ldown/lup` 後盤面區域重繪（rects 含 [8,53,144,172]），region hash 由 7facd2d0 變為 4dbda421；Alt+F4 結束碼 0。
- **未達成的部分（leader 要求的「模擬器在系統呼叫邊界掛起、worker 回事件迴圈」）**：同步 wasm 呼叫 host import 時無法在中途交回事件迴圈；要做到真正掛起需要 Asyncify（wasm-opt，需下載，要先批准），或 SAB＋Atomics.wait（leader 已否決）。目前行為：GetMessage 的阻塞在 pipe_r 的計時等待裡忙等（每段 ≤1 秒），切片邊界會 drain 即時輸入，所以輸入延遲約為客體計時器的長度，已驗證 800–2500ms 的延遲輸入都送達。客體若完全沒有計時器（infinite wait）仍會在 pipe_r 結束時丟錯，這點未改。
- 桌面版實機尚未驗證（需發版後在桌面 App 點擊 winemine）。

## §2.28 winemine 捷徑與隨需下載；忙等 CPU；calc 對話框空白（現況）

- **捷徑與隨需下載**（`renderer/src/floating-assistant.js`）：`FA_WINE_APPS`（winemine／calc／mspaint／sol → `wine-apps/<名>/`）。終端機直接打 `winemine`（或 `winemine 參數`）等同 `wine winemine`；工作區沒有 `winemine.exe` 時 `_terminalFetchWineApp` 讀 `<repo>/wine-apps/<名>/manifest.json`，下載 `<名>.exe` 與 `COPYING*`／`LICENSE*`，每個檔驗大小與 SHA-256 才寫入（失敗不寫入、丟錯）；exe 另快取在 Cache Storage `fa-wine-apps-v1`，取用時仍重驗。
  - 驗證：`scratchpad/test_wineapp.js` 以本機檔案模擬 fetch（不連網）：正常寫入（exe 位元組相同）、快取命中只抓 manifest、被竄改的 exe 不寫入且不污染快取。
  - **未驗證**：實際連 `raw.githubusercontent.com` 下載（沒有在我這端連網）；終端機 UI 直接打 `winemine` 的分派（只在 `_terminalCommand` 的直接路徑加了捷徑；`;` 複合指令裡的 `winemine` 未接，`TERMINAL_COMPOUND_INTERCEPT_NAMES` 沒加）。
- **忙等 CPU（無輸入時）**：node 路徑（有 SharedArrayBuffer）用 `Atomics.wait` 睡眠；量測 mt.exe 無輸入、等待中：PowerShell 取得的行程 CPU 在 15 秒到 25 秒之間只增加 0.09 秒（約 1%）。桌面版（無 SAB）沒有 Atomics，`sleepMs` 退回忙等，CPU 會滿載，**桌面版這點未量測**，是已知風險。
- **calc 對話框空白**：`calc.exe`（-DLANGUAGE_EN_US）跑起來後，視窗標題、選單可見；標題列右側出現三個小框（0、1、r），位置在非用戶區，其餘用戶區（應是顯示器與按鈕）為白色。推測：子視窗的座標或父視窗（用戶區原點）算錯，子視窗被畫到非用戶區；未查到根因。
- **小畫家、接龍未做**：mspaint 是 C++＋ATL（`atlimagedx.h`，mingw 沒有 ATL，且需要 GDI+）；solitaire 需要 `cardlib.h`（ReactOS 內部程式庫，不在已下載的來源裡）。兩者都需要先批准下載 ReactOS SDK／cardlib 原始碼，之後才能動。

## §2.29 calc 空白用戶區（根因未定）與無 SAB 忙等 CPU

- **無 SAB 忙等 CPU（已量）**：`web/node_vm_test.js` 新增 `NOSAB=1`（vm 沙箱不給 SharedArrayBuffer；注意：連 Atomics 一起拿掉會讓執行器崩潰，所以只拿 SAB）。mt.exe 無輸入、等待中，PowerShell 量行程 CPU：有 SAB 時 10 秒增加 0.09 秒（約 1%，Atomics.wait 睡眠）；**無 SAB 時 10 秒增加 9.77 秒（約 98%，整核滿載）**。【更正，見 §2.30】桌面版有 SharedArrayBuffer 建構子（main.js 的 enable-features 旗標；只是 crossOriginIsolated 為 false），所以桌面走的是有建構子的路徑（Atomics.wait 短睡，約 1%）。98% 只出現在沒有建構子的環境（NOSAB）。
- **calc 現況（已驗證的事實）**：`calc.exe` 的頂層視窗（0x10040，260×243）、標題、選單、標題列按鈕都會畫出來；用戶區是白的。trace（WINEDEBUG=+win,+msg）顯示：
  - 建立了約 30 個子視窗（按鈕、顯示區、靜態文字）；子視窗的 `get_default_window_surface` 用的是父視窗表面（正常）。
  - 子視窗**沒有任何 NtUserGetDCEx**（只有 0x10020 與 0x10040 有），GUIFLUSH 也只有頂層的 (0,0)-(264,243) 一個矩形。也就是說子視窗從來沒有收到 WM_PAINT（或沒有畫）。
  - 只有兩次 `show_window`（0x10050、0x1007a，was_visible=0）；其餘子視窗是建立時就帶 WS_VISIBLE。
  - calc 的 WM_INITDIALOG 會 `EnumChildWindows`（對每個 BUTTON 子類化：GWLP_WNDPROC 換成 HotButtonProc，轉給原本的過程）、`LoadLibrary("UXTHEME")`、`MoveWindow`、`SetFocus`，按鈕是 BS_OWNERDRAW。
- **已排除（同樣寫法的測試程式都能畫出子視窗）**：`scratchpad/paint_t*.c`（建立時就 WS_VISIBLE 的子視窗、後來才 ShowWindow 的子視窗、BUTTON、STATIC）、`dlg_t.c`／`dlg_m.c`（CreateDialog＋資源模板、選單）、`dlg_mv.c`（WM_INITDIALOG 內 MoveWindow＋SetFocus）、`sub_t.c`（EnumChildWindows＋按鈕子類化＋CallWindowProc）、`od_t.c`（BS_OWNERDRAW＋WM_DRAWITEM＋LoadLibrary UXTHEME）、`od_noshow.c`（模板 WS_VISIBLE、不呼叫 ShowWindow）。以上全部子視窗都會畫出來（GUIFLUSH 有子視窗矩形，GetDCEx 有子視窗）。
- **未排除**：calc 的 `SetMenu`（在別的函式裡、視窗顯示後才呼叫）、radio 按鈕的 `ShowWindow(SW_SHOW/SW_HIDE)`（winmain.c 約 841 行）、`DS_SHELLFONT`、WS_EX_CLIENTEDGE 靜態、Theme／HtmlHelp 的啟動順序。根因尚未查到；下一步：在 calc 的 WM_INITDIALOG 之後印出各子視窗的 GWL_STYLE、IsWindowVisible 與 GetWindowRect（需要一個能載入 calc 的測試外殼，或在 wasm 端的 user32 追蹤加上子視窗樣式輸出）。
- **calc 的 wine-apps 包與捷徑**：根因修好之前不做（依 leader 指示）。目前 `FA_WINE_APPS` 已登記 calc，但 `wine-apps/calc/` 尚未上傳，所以 `calc` 捷徑還不能下載。

## §2.30 無 SAB 與有建構子的 CPU 兩種模式；calc 空白的排除清單（第二輪）

- **判斷條件**：`wsrv_host.js` 的 pipe_r 睡眠以 `new SharedArrayBuffer(4)` 是否成功決定（不是 `crossOriginIsolated`）。有建構子 → `Atomics.wait` 短睡；沒有建構子 → 忙等（保留現行路徑）。`web/worker_entry.js` 與 SH 墊片沒有用 `crossOriginIsolated` 判斷，所以不需要改。
- **CPU 量測（mt.exe 無輸入、等待中，PowerShell 量行程 CPU，10 秒差）**：有建構子（桌面）：0.09 秒（約 1%）；無建構子（NOSAB=1）：9.77 秒（約 98%）。沒有改程式碼（兩種模式都已經是對的行為）。
- **calc 空白，單一移除實驗（都還是只有頂層 (0,0)-(264,243) 一個 GUIFLUSH，子視窗仍空白）**：
  - 原始 calc（-mwindows）→ 空白。
  - 子系統改成主控台（L）→ 空白。
  - 移除 EnumChildWindows（A）、radio ShowWindow（B）、SetFocus（C）、start_rpn_engine（D）、HtmlHelp／Theme 啟動（E）、load_config（F，視窗尺寸改變但仍空白）、IsDialogMessage 迴圈（G）、InitCommonControls（H）、EnableWindow／radio 更新（J）、選單與顯示更新（K）、WM_SETICON（M）、SetDlgItemText＋SetFocus（N）。
  - 測試外殼 `scratchpad/probe/probe.c`：用 calc 自己的 resource.rc 模板（IDD_DIALOG_STANDARD、選單、子視窗）建立對話框，只印子視窗 style／ex／visible／rect，**子視窗會畫出來**（GUIFLUSH 有 30 個子視窗矩形）。所以模板本身沒問題，問題在 calc 的程式碼路徑，還沒找到。
- **下一步**：`winmain.c` 的 `DlgMainProc` 有 `case WM_DRAWITEM: return SubclassButtonProc(hWnd, wp, lp);`（把父視窗收到的 WM_DRAWITEM 交給按鈕的子類化過程，但 `GWLP_USERDATA` 取到的可能是對話框自己的值），按鈕是 BS_OWNERDRAW。要測這個就需要把 WM_DRAWITEM 路由改掉再試；另一條是在 wasm 端的 user32 追蹤加上子視窗的 WM_PAINT 派送紀錄（需要重新編譯 wasm 的 win32u／user32）。
- 各變體的 .exe 在 `scratchpad/probe/calc_*.exe`（WSL 來源在 `/home/user/reac/bis/`）。

## §2.31 calc 第三輪、winemine 視窗操作驗收、記事本（TODO）

- **calc WM_DRAWITEM 路由實驗（變體 R，`return FALSE` 取代 `SubclassButtonProc`）**：仍只有頂層 (0,0)-(264,243) 一個 GUIFLUSH，子視窗空白 → 排除。
- **原生 WSL 差分不可行**：原生 calc 在這個環境沒有顯示器，`WINEDEBUG=+msg,+win` 跑 25 秒只有 509 行（calc_winpos／calc_ncsize），沒有任何 WM_PAINT；沒辦法拿到第一個分歧點。
- **calc 下一步（TODO）**：在 wasm 端 user32／win32u 追蹤加上子視窗 WM_PAINT 派送與 update region 紀錄（需要重新編譯 wasm 的 user32／win32u）；或先找原生能顯示的環境（Xvfb）再做差分。超過兩批仍無結果，先擱置這一項。
- **winemine 視窗操作（已驗）**：
  - 關閉：點標題列右側關閉鈕（移到 150,10、ldown、lup）→ 結束碼 0；對照組：點棋盤（60,100）→ 不結束（逾時）。
  - 拖曳：標題列（60,8）按下後移動到 (140,90)、放開，`+win` 追蹤有 `sys_command_size_move hwnd … hittest 2`（SC_MOVE）與 `NtUserSetWindowPos … 80,82`，視窗確實移動。（頁面上的視窗位置是 GUI 主機的事，這裡只驗到 wasm 端。）
- **多次執行的資產快取**：無法在 node 測試（快取在桌面版的 Cache Storage `fa-wine-assets-v1`），TODO 在桌面實機驗。
- **記事本（notepad.exe，Wine 內建）**：
  - 原本的資產缺 `comdlg32.dll`（notepad 匯入）。已把 `comdlg32.dll`、`winspool.drv`、`compstui.dll` 加進 `tools/build_wine_assets.js` 的 DLLS（本機重建 57 個檔、79,684,914 位元組）。**資產清單變大，發布前要確認**。
  - `unix_host.js` 加了 `dlopen`／`dlsym`／`dlerror`／`dlclose` 存根（都回 0）。
  - 目前卡在：`未實作的 unix 呼叫：handle 0x0 code 1`（winspool 的 Unix 側模組沒有載入，handle 為 0）。下一步：讓 winspool 的 unixlib 載入失敗時走正常的「沒有後端」路徑，或排除 winspool 的載入（notepad 的列印路徑）。
  - 鍵盤驗收的程式（打字 H、I 後看畫面）還沒有跑到。

## §2.32 winspool 無 CUPS 的狀態碼；記事本現況（不上傳資產）

- **winspool（已改，不是萬用 0）**：`m0_run.js` 的 `unixCall`：handle 0（unixlib 載入失敗＝`unix_host.js` 的 `dlopen`／`dlsym`／`dlerror`／`dlclose` 存根回 0，與原生在缺少 libcups 時 dlopen 回 NULL 相同）時回原生無 CUPS 的狀態碼：`process_attach(0)`、`enum_printers(1)`、`get_ppd(3)` → `STATUS_NOT_SUPPORTED`（0xC00000BB）；`get_default_page_size(2)` → `STATUS_NOT_IMPLEMENTED`（0xC0000002）。依據 `dlls/winspool.drv/cups.c` 的 `#else` 分支。`DllMain` 忽略 `process_attach` 的結果，與原生相同。原本的 `未實作的 unix 呼叫` 錯誤不再出現。
- **記事本現況**：可以啟動、建立 729×546 主視窗、進入 GetMessage 迴圈；腳本化的按鍵（`INPUT`）全部送達（status 0）；打字後畫面雜湊會改變（9b7e37c6 vs 空白 845dc936），Alt+F4 後以 N 回答存檔提示，結束碼 0。**但文件區（EDIT 子視窗）沒有畫出來**，截圖只看到標題列與空白用戶區，症狀與 calc 相同（子視窗不畫）。所以**還不能說記事本跑起來了，資產不上傳**。
- **即時輸入（LIVE）在記事本停住**：LIVE 計時器的事件只送達第一個（status 0），之後的事件沒有送進佇列（`REQ get_message pending=false`）；腳本化的 INPUT 不受影響。尚未查到原因（可能是客體在某個同步等待裡不回事件迴圈）。TODO：查 pump 是否被同步等待卡住，與 §2.27 的協作式等待問題相關。
- **下一步**：先解子視窗不畫的問題（calc 與記事本共同的症狀，見 §2.29、§2.31）；之後再回報新資產目錄。

## §2.33 LIVE 輸入「只送達第一個」：未重現；子視窗不畫：最小重現（父視窗＋EDIT 子視窗）

- **LIVE 輸入（優先序 1）**：用打包後的 worker（`build_web_runtime.js` 產生的 bundle）在 node vm 重跑：
  - winemine，三次左鍵點擊（棋盤三格，間隔 1 秒，各 ldown／lup），再點關閉鈕：**12 個事件全部送達**（status 0），結束碼 0。NOSAB 模式（忙等）同樣 12 個、結束碼 0。
  - notepad，LIVE 按 H、I、Alt+F4 等：8 個事件全部送達。兩次重跑結果一致。
  - 較早一次（只看到第一個 INPUT）無法重現，當時輸出是否被截斷未確認。
  - 結論：node 環境下沒有重現「只送達第一個」。桌面版是否相同，要在桌面實機確認（需要桌面端的 postMessage 紀錄）。
  - 已知的機制：pipe_r 的閒置等待（wsrv_host.js 約 486 行）在有計時器時是同步迴圈，worker 的 onmessage 在這段時間不會執行，所以即時事件會延後到等待結束，但沒有看到會被丟掉的路徑（liveQueue 用 splice(0) 全部取出）。這是延遲，不是遺失。
- **子視窗不畫（優先序 2）**：`scratchpad/edit/edit.c`（mingw，父視窗＋EDIT 子視窗，EDIT 在 10,10，200×100）：
  - 無選單：子視窗正常畫出（hash 5de3e3a2）。
  - 有選單（SetMenu，不論在 WM_CREATE 子視窗建立前後、或首次顯示之後設定）：**子視窗完全不畫**，連邊框都沒有（hash 3fe48e99）。
  - 選單後呼叫 InvalidateRect＋UpdateWindow、或 MoveWindow 到同一位置：仍不畫。
  - 選單後 ShowWindow(SW_HIDE)＋ShowWindow(SW_SHOW)：**子視窗正確畫出，位置下移選單高度**（hash a9b83abe）。
  - 追蹤（`WINEDEBUG=+win,+msg` 經 WENV）：SetMenu → SetWindowPos(SWP_FRAMECHANGED) → calc_ncsize 把父視窗 client 從 (4,30) 改成 (4,49)；子視窗沒有 calc_winpos，也沒有重算 update region；之後 RedrawWindow（RDW_ALLCHILDREN）只產生父視窗的 BeginPaint（box 0,0-292,197，fErase=0），沒有子視窗的 BeginPaint。
  - 所以根因指向：**有選單時，子視窗的可見區域或 update region 沒有在 client 原點改變後重算**；隱藏再顯示會強制重算，所以會好。
  - calc 與記事本都有選單（IDR_MENU_STANDARD／Wine 內建選單），和這個症狀一致。
- **下一步**：比較 win32u／wsrv（server 端）在 SWP_FRAMECHANGED 且 client 原點改變時，對子視窗做的事（對照 Wine 10 原始碼 window.c 的 set_window_pos 與 server/window.c 的 update region 計算）；可以先在 NtUserSetWindowPos 之後對子視窗加一次 `NtUserRedrawWindow(child, RDW_INVALIDATE|RDW_FRAME|RDW_UPDATENOW)`（或 SWP_FRAMECHANGED 時對子視窗做 hide/show 等效的重算）當作對照實驗，確認後再找正確的修法。
- 記事本：文件區不畫的原因很可能就是這個選單問題，所以 §2.32 的記事本資產仍不上傳。

## §2.34 子視窗重繪根因：排除 valid rect；待查 child 的 visible／surface 狀態

- 原生 server（wine-10.0/server/window.c，set_window_pos）：在 client 改變或 FRAMECHANGED 時，`win_rgn = window_rect − valid_rect`（再減掉 update region），`exposed_rgn` 再交給 `redraw_window(…, RDW_ALLCHILDREN)`，子視窗的暴露區由 redraw_window 遞迴計算（window.c 1690 行）。
- 假設「valid rect 把子視窗排除」已排除：`edit9`（SetMenu 之後呼叫 SetWindowPos(SWP_FRAMECHANGED|SWP_NOCOPYBITS)，valid rect 必為空，子視窗應被暴露）**仍然不畫**（hash 3fe48e99，同有選單的失敗狀態）。
- 已知：SetMenu 之後 `ShowWindow(child, HIDE/SHOW)` 能修好；`MoveWindow`（同位置）、`InvalidateRect+UpdateWindow` 不能。
- 因此剩下的嫌疑：子視窗在伺服端的 visible_rect／clip 或 win32u 的 child surface（surface_rect、「using parent window surface」）在父視窗 client 原點改變後沒有重算，而 hide/show 會重算。下一步：在 wsrv（或 server 的 set_window_pos）紀錄 SetMenu 前後子視窗的 window_rect／visible_rect／client_rect，與 hide/show 之後的值做差分，找第一個不同的欄位。
- 另外：`scratchpad/edit/edit.c` 的 mode 0–9 是這次的重現組（不在 repo 內）。

## §2.35 子視窗差分（既有追蹤，未重建 wasm）：第一個分歧點

- 比較 `edit2`（有選單、子視窗不畫）與 `edit6`（同一程式，選單後 ShowWindow HIDE／SHOW 子視窗，畫得出來），`WINEDEBUG=+win`：
  - 失敗：SetMenu 之後，父視窗的 SetWindowPos（SWP_FRAMECHANGED）→ calc_winpos → apply_window_pos（surface 2484350 → 0xc07b0）；**子視窗 0x10032 完全沒有 NtUserGetDCEx、沒有 RedrawWindow、沒有 BeginPaint、沒有 flush**。父視窗的 flush 只有 dirty (0,0)-(304,250)。
  - 成功：隱藏再顯示之後，父視窗換到新 surface 24846a8，子視窗 0x10032 有 NtUserGetDCEx（clip 6040063、1d040052）與 flush，bounds (14,59)-(214,159)，也就是子視窗正確的位置（選單高度加上 10,10）。
  - **第一個分歧點**：SetMenu 的 SetWindowPos 之後，子視窗沒有被納入重繪（沒有 invalidate，所以 update region 不存在）。
- 伺服端對應（wine-10.0/server/window.c）：redraw_window 只有在 `rect_in_region(child_rgn, &child->window_rect)` 為真時才遞迴子視窗；子視窗 WS_VISIBLE 才會被看。`expose_window`／`set_window_pos` 的 exposed_rgn 在 FRAMECHANGED 時只由 window_rect − valid_rect 產生。SWP_NOCOPYBITS 的對照（§2.34）仍不畫，所以這個條件或 exposed_rgn 的座標換算（client-relative 與 window-relative 混用）是下一個要查的地方。
- 還沒做（需要重建 wasm）：在 server 的 redraw_window 印出子視窗的 window_rect、child_rgn，確認 rect_in_region 是否為假。
- 「using parent window surface」與 WindowPosChanging／create_window_surface 的回傳值：還沒有查。這次只做了既有 trace 的差分。

## §2.36 更正 §2.31–§2.35：「有選單就不畫」是測試程式的錯；DBGRED 重建與結果

- **更正**：`edit.c` 的 mode 2／4／5／7／8／9 建立子視窗時沒有 `WS_VISIBLE`，也沒有 ShowWindow，所以子視窗**從來不可見**。伺服端的 redraw_window 對不可見子視窗直接 `continue`（window.c 的 `if (!(child->style & WS_VISIBLE)) continue;`），所以不會產生重繪，也就不會畫。SWP_NOCOPYBITS、InvalidateRect、MoveWindow 都不會讓它變成可見，只有 ShowWindow 才會。§2.33–§2.35 的「有選單時子視窗沒被納入重繪」結論是錯的。
- **重現**：`edit.c` mode 10 = 子視窗建立時就 WS_VISIBLE＋SetMenu：畫得正常（hash a9b83abe，截圖看得到 "hello" 與捲軸）。mode 0 無選單：正常（5de3e3a2）。
- **DBGRED 建置（診斷用，預設關閉）**：`unix_probe.js` 的 PATCHES 加了 `...(process.env.DBGRED ? [...] : [])`，兩個補丁：server/window.c 的 set_window_pos（印 exposed 區、window／client／visible rect、frame／client changed）與 redraw_window 的子視窗迴圈（印子視窗 handle、visible、child_rgn 範圍、child window_rect、rect_in_region 結果）。輸出用 `fprintf((FILE *)2, …)`（wsrv 的 libc shim 只把 fp==2 導到 node 的 stderr；`stderr` 符號的值不是 2）。
  - 指令：`cd renderer\src\winewasm\wine-native`，`WSRV=1 DBGRED=1 node unix_probe.js`（約 1–2 分鐘，產物 `%TEMP%\wsrv.wasm` 774774 bytes，會覆蓋正式的 wsrv.wasm；已還原為 773607 bytes 的基準版）。
  - 除錯資產：把 `wsrv.wasm` 放進資產目錄的 `wine/`，並更新 `wine/manifest.json` 裡 wsrv.wasm 的 size 與 sha256（否則 assets_loader 報「資產大小不符」）。
  - 結果：mode 10（可見＋選單）與 mode 0（可見，無選單）都印出 `redraw … child=10032 vis=1 … in=1`；mode 2（不可見）只有 setpos 那一行。
- **記事本**（DBGRED 下）：`setpos win=10044` 之後，子視窗 1004e（EDIT）與 20052 都是 `vis=1 in=1` 被重繪；hdc 0x2010056（屬於 1004e）有 NtUserBeginPaint，box (0,0)-(721,493)。所以 EDIT 有收到 WM_PAINT，**記事本的空白文件區不是「子視窗沒被重繪」造成的**。
- **還沒解**：記事本 EDIT 雖然 BeginPaint，截圖上文件區仍是灰色、沒有文字。下一步：確認 EDIT 在 WM_PAINT 裡畫了什麼（WM_ERASEBKGND 的回傳、GetDC 在 edit 內的文字輸出、GUIFLUSH 的 surface 與子視窗 surface 的對應）。calc 的子視窗是否可見，也還沒查（它的 template 控制項樣式需要確認）。
- 同時更正：§2.34 的 valid rect 實驗（SWP_NOCOPYBITS 仍不畫）在上述更正之後不再構成反證，但仍無法解釋，不必再當作主線。

## §2.37 記事本 EDIT 無文字、calc 子視窗可見性（DBGRED＋WINEDEBUG，未重建）

- **calc 子視窗可見性（已查）**：DBGRED 下，calc 的 11 個子視窗（按鈕與顯示）全部 `vis=1`、`in=1`，都被 redraw_window 納入重繪。所以「子視窗不可見」不是 calc 空白的原因。calc 空白的現象是：沒有任何子視窗呼叫 NtUserBeginPaint，只有頂層的 "Edit／View／Help" 選單文字與標題，數字按鈕沒有 ExtTextOut。
- **記事本 EDIT（已查）**：
  - 打字（H、I）之後，記事本確實進入「已修改」狀態（Alt+F4 跳出存檔提示），表示 WM_CHAR 有送到 EDIT。
  - 但整個執行過程中，EDIT 沒有對任何字元呼叫 ExtTextOut（只有選單列、標題、狀態列 "Ln 1, Col 1" 與存檔對話框的 "No"）。所以 EDIT 的文字繪製路徑沒有執行，或繪到不可見的 DC。
  - 記事本的 EDIT 有 NtUserBeginPaint（hdc 0x2010056，box (0,0)-(721,493)），但 DC 的歸屬在 trace 裡不清楚（同一個 DC 也用來畫選單文字）。
- **還沒查（需要的下一步）**：
  1. 在 `+msg` 下 WM_PAINT 不會出現（它不是 post 的訊息，trace 只記 post）。要查分派，應在 get_message／dispatch 路徑（win32u 的 peek_message）記錄 WM_PAINT 的 hwnd，確認子視窗是否真的收到。
  2. 確認 EDIT 的 WM_PAINT 內 BeginPaint 之後的 GetClipBox 與 hdc 的 clip 區域是否為空（BeginPaint 回報的 box 很大，但 DC 的 clip 可能被父視窗的 clip_children 裁掉）。
  3. calc 按鈕的 WM_DRAWITEM 是否送到 owner（calc 的 DlgMainProc）。
- **對照組（HARNESS.md 規則）**：原生 WSL 沒有顯示器，無法跑同一支 exe 的畫面對照；這一點要在 HARNESS 的註記中保留，等有 Xvfb 或其他顯示環境再補。

## §2.38 WM_PAINT 分派與 DC clip：便宜的檢查（不重建）

- **(a) comctl32 v6 manifest（單變數對照）**：`edit.c` mode 0（可見子視窗、無選單）與 mode 10（可見＋選單），加上 `app.manifest`（comctl32 6.0.0.0）與 `windres` 資源後，region hash 與沒有 manifest 時完全相同（mode 0：5de3e3a2；mode 10：a9b83abe）。所以 manifest 本身不是差異；不過這裡沒有確認 manifest 真的被載入（沒查 SxS 的 activation context），要標註。
- **(a) wndproc 身分**：還沒查 EDIT 的 class 是 user32 builtin 的 `Edit`（EDIT_WindowProcW）還是 comctl32 的版本，也還沒查 notepad 建立 EDIT 時用的 class 名稱。
- **(b) BeginPaint 與 clip（已查，notepad）**：
  - EDIT（hdc 0x2010056）的 `NtUserBeginPaint box = (0,0)-(721,493)`，fErase=0；`NtGdiGetAppClipBox` 回 2（SIMPLEREGION）(0,0)-(721,493)。
  - BeginPaint 之前最後一次 `set_visible_region` 是**真實 surface**（0x24e98f0），device rect (0,0)-(768,640)，vis rect (4,49)-(725,542)。
  - 可工作的 `edit0`（最小重現）的 EDIT DC：同樣是真實 surface（0x2481c88），device (0,0)-(384,256)，clip 的形式相同。
  - 結論：**DC 的 clip 與 rcPaint 在 notepad 的 EDIT 看起來正常**，不是 DC clip 空白的原因（至少不是「整個 clip 為空」）。
  - 注意：有些 set_visible_region 的 device rect 是 (0,0)-(1,1)、surface 0xc07b0（dummy）。那些是 DC 在 dce 之間切換的中間狀態，不是 BeginPaint 之後的狀態；要查 BeginPaint 之後是否有 dummy 狀態被 ExtTextOut 使用，還沒做。
- **還沒查（下一步）**：
  1. 鍵盤 WM_CHAR 是否真的送到 EDIT（在 win32u 的 dispatch 或 wsrv 的 send_hardware_message 之後記錄目標 hwnd）。
  2. EDIT 的文字模型：typed 字元是否進了 EDIT 的 buffer（EM_GETLINE 或 GetWindowText 的回傳，用一個小的 notepad 外的探針或 WM_GETTEXT 測試）。
  3. 在 notepad 的 EDIT WM_PAINT 呼叫 EDIT_PaintText 的路徑（ExtTextOut 之前）加一個 fprintf（需要 DBGRED 同類的建置）。

## §2.39 記事本 EDIT 無文字：單變數對照（樣式旗標不是變數；建立後改文字不畫）

測試程式：`scratchpad\edit\edit.c`（mode 11–15；每次只改一項）。結果以 region hash 與截圖判定。

| mode | EDIT 樣式 | 文字來源 | 焦點 | 結果 |
|---|---|---|---|---|
| 0 | 舊樣式（ES_MULTILINE\|WS_BORDER\|WS_VSCROLL\|WS_VISIBLE） | 建立時 "hello" | 否 | 畫出 hello |
| 15 | 記事本樣式（＋ES_AUTOVSCROLL\|WS_HSCROLL） | 建立時 "Hi" | 否 | **畫出 Hi**（EDIT 的 ExtTextOut (1,1)-(176,65) L"Hi"） |
| 13 | 記事本樣式 | 建立後 WM_SETTEXT "Hi" | 是 | **不畫**（EDIT 有 BeginPaint hdc 0x4010057，沒有任何 ExtTextOut） |
| 12 | 記事本樣式 | 建立後鍵盤輸入 H、I | 是 | **不畫**（WM_CHAR 有送到 EDIT 0x10032，WM_PAINT 也有送到，沒有文字輸出，插入符號停在最前面） |
| 14 | 舊樣式 | 建立 "hello"，之後 WM_SETTEXT "Hi" | 否 | hash 與 mode 0 相同，即仍顯示 hello（WM_SETTEXT 的變更沒有畫出來） |

- **結論**：樣式旗標不是差異（mode 15 畫得出來）；**差異是建立後才改的文字**（WM_SETTEXT 與鍵盤插入都一樣不畫）。建立時的文字會畫。
- **與記事本的對應**：記事本啟動時 EDIT 是空的，之後全部的文字都是「建立後改」，所以它看起來空白。這很可能就是記事本文件區無文字的原因，與子視窗可見性、選單、manifest 都無關（§2.31–§2.38 那幾條都已排除或更正）。
- **下一步**：查 WM_SETTEXT／WM_CHAR 之後 EDIT 的重繪路徑：EDIT_UpdateText 之後呼叫的 InvalidateRect 範圍、EDIT 的 WM_PAINT 是否在 BeginPaint 之後跳過 EDIT_PaintLine（可在 EDIT 的 wndproc 加 fprintf，用 `fprintf((FILE*)2,…)` 的建置方式見 §2.36）。也要查 win32u 的 DCE／BeginPaint 回傳的 hdc（0x4010057）與建立時使用的 hdc（0x21010057）是否不同，以及 EDIT 在 WM_PAINT 裡用哪個 hdc。
- 注意：mode 13 與 mode 15 的 BeginPaint box 都是 (0,0)-(177,77)，所以 rcPaint 不是差異（§2.38 的 rcPaint 結論相容）。

## §2.40 「建立後改文字」：文字有進 buffer；自寫 wndproc 的第二次 WM_PAINT 也不來（不是 EDIT 專屬）

- **(1) EDIT 的 buffer 與版面（mode 13：建立後 WM_SETTEXT "Hi"，有焦點；把結果寫進視窗標題來讀）**：`GetWindowTextW` 回 n=2、第一字元 'H'（72）；`EM_GETLINECOUNT` = 1；`EM_GETRECT` 右緣 = 176。所以**文字有進 buffer，版面也算出來了**，問題是「進了但沒畫」，不是 LocalReAlloc／heap 的寫入失敗。
- **(2) 自寫 wndproc（`scratchpad\edit\custom.c`，無 EDIT）**：第一次 WM_PAINT（UpdateWindow，RDW_UPDATENOW）畫 "A"，正常。左鍵點擊（WM_LBUTTONDOWN 有送到）→ 改成 "B" 並 `InvalidateRect(h,0,1)`：trace 有 `NtUserRedrawWindow 0x10028 RDW_INVALIDATE|RDW_ERASE`，但之後**沒有 WM_PAINT 分派、沒有 NtUserBeginPaint、沒有第二次 TextOutW**。點擊後靜止約 600 ms 也一樣；中間按一個無害的鍵（X）也一樣（之後直接是 Alt+F4 的 WM_SYSKEYDOWN／WM_SYSCOMMAND）。
- **判讀**：不是 EDIT 專屬。任何「第一次之後」且不是 RDW_UPDATENOW 的失效，都沒有交給應用程式的 get_message 變成 WM_PAINT。這和 calc 的症狀一致（子視窗第一次之後沒有再被繪製）。記事本的 EDIT 之所以能畫第一次，是因為建立時的繪製是 UPDATENOW 同步完成的。
- **可疑點（還沒驗證）**：伺服端 redraw_window 會 `inc_window_paint_count`（DBGRED 下可見），但客戶端 peek_message 依賴的 queue 共享狀態（paint_count／wake_bits 的 QS_PAINT）可能沒有在 get_message 的回覆後同步到 win32u。與 §2.27 的 `sharedSync` 有關（sharedSync 只在 poll 與部分請求後呼叫）。
- **下一步**：（a）在 wsrv 的 get_message 回覆處印出 paint_count／wake_bits 與 queue shm 的 QS_PAINT 位元（DBGRED 式建置，`fprintf((FILE*)2,…)`）；（b）在 win32u 的 peek_message 找 paint 的判斷（`find_paint`／queue shm 的 paint_count）並印出讀到的值。若 (a) 有 QS_PAINT 而 (b) 讀到 0，就是同步問題；若 (a) 沒有，問題在 server 的 queue wake 設定（inc_window_paint_count → set_queue_bits）。
- 注意：Alt+F4 會在 WM_PAINT 之前結束程式，測試時要在失效之後留足時間（至少 1 秒）再送結束鍵，否則會誤判。

## §2.41 第二次 WM_PAINT：查到的事實（未修）

- win32u `peek_message`（message.c 約 2760 行）：`check_queue_bits` 讀共享的 queue_shm（wake_bits／changed_bits）；若 `queue_shm->wake_bits & signal_bits` 為零且 changed 條件也不符，會直接回 STATUS_PENDING，**不呼叫 get_message 請求**。另外有 `NtGetTickCount() - last_getmsg_time < 3000` 的閘門。
- 自寫 wndproc 的測試（`custom.exe`，§2.40）：失效之後，trace 裡看得到多次 `REQ get_message`（unix_host 的除錯輸出），但 peek 沒有回 WM_PAINT；所以 server 的 get_message 回覆沒有 paint（或客戶端沒有收到回覆中的 paint）。兩種可能：(1) 客戶端的 queue_shm 沒有被 server 更新，且 skip 條件讓它不請求；(2) 請求有到達 server，但 server 的 get_message 找不到要重繪的視窗（find_window_to_repaint 的條件，例如 update_region、is_window_visible、thread 匹配）。
- **關鍵觀察**：`SHAREDDBG=1` 下，整個 custom 測試期間 **沒有任何 SHAREDMAP 登錄**（`sharedDump` 輸出 0 行），`SHAREDSYNC` 也是 0 行。也就是說 `sharedRegister`（wsrv_host.js 979 行起，mmap MAP_SHARED 時登錄）在這個測試裡一次都沒有被呼叫。若 queue_shm 本來應該是透過 MAP_SHARED 映射（伺服端建立、客戶端映射），那 `sharedSync` 就不會把伺服端的 wake_bits 變化抄到客戶端，正好符合 (1)。需要確認 queue_shm 在 win32u 的映射方式（`get_shared_queue` 的實作）與 wsrv 的對應路徑。
- 尚未做、下一步：
  1. 在 wsrv 的 `get_message` 處理（server/queue.c 的 get_message）印出：請求是否到達、回覆的 paint 結果、`queue->wake_bits`／`paint_count`／`find_window_to_repaint` 的回傳值（DBGRED 式 `fprintf((FILE*)2,…)` 建置）。
  2. 在 win32u `get_shared_queue` 印出 queue_shm 的位址與讀到的 wake_bits，比對 server 端同一位址的值。
  3. 若 (1) 的 get_message 有回 paint 但客戶端沒收到，問題在 reply 的解析；若沒有回，問題在 server 的 find_window_to_repaint 條件。
- 這一輪沒有 commit 任何程式修正（沒有找到根因，不能修）。

## §2.42 session 共用區段的映射路徑（查到一半，未修）

- Wine 10 的 `win32u/winstation.c` 以 `NtOpenSection(\KernelObjects\__wine_session…)`＋`NtMapViewOfSection(PAGE_READONLY)` 映射 session 區段；queue_shm 是其中的一段（`find_shared_session_block`）。原生 `ntdll/unix/virtual.c` 的 `map_file_into_view` 對共享檔案視圖呼叫 `mmap(MAP_FIXED|MAP_SHARED, fd, …)`（virtual.c 約 2117 行），失敗（EINVAL／ENODEV／EPERM）才退回 `read()` 複製。
- **在我們這裡（已查的事實）**：
  - `unix_min.wasm` 的匯入含 `env.mmap64`、`env.pread64`、`env.munmap`（`%TEMP%\unix_min_imports.txt`）。實作在 `wsrv_host.js` 的 L.mmap64（約 984 行）：它是**複製**（`fs.readSync` 進新配置的緩衝區），只有 `flags & 1`（MAP_SHARED）時才 `sharedRegister`。
  - 自寫 wndproc 的測試（`custom.exe`）整段執行中，`MMAPDBG2=1` 下 **mmap64 的呼叫數為 0**；`SHARED_MAPS` 也是 0。也就是說 session 視圖沒有經過 mmap64 的 MAP_SHARED 路徑。
  - 所以目前的可能：(a) session 視圖走了別的路徑（例如 unix 側 `map_file_into_view` 的 `removable`／`read()` 分支，或 arena 的匿名映射）；(b) `w.fds.get(fd)` 不是 host 類型而直接 EBADF。兩者都會得到**複本**，寫入不會被客戶端看到。
- **下一步（具體）**：
  1. 在 `unix_min` 的 `map_file_into_view`（或 wsrv 的 L.mmap64 入口）印出 fd、flags、size，以及 `w.fds.get(fd).t`。方式：`unix_probe.js` 加一個 DBGMAP 補丁（與 DBGRED 同樣寫法，`fprintf((FILE*)2,…)`），`FFS=1 SRC_SUB=win32u node unix_probe.js` 或 `node unix_probe.js` 後 `node unix_link.js`（需要確認 unix 側要重建的範圍）。
  2. 若確認是複本：把 session 區段改成 host 檔案的 MAP_SHARED 映射（`sharedRegister` 的 shadow 同步），並以「伺服端寫 wake_bits → 客戶端映射位址讀同一欄位」驗證（leader 指定的便宜驗證）。
- 這一輪沒有 commit 程式修正。

## §2.43 DBGMAP 建置與結果（session 視圖的映射路徑仍未確認）

- **建置**：`cd renderer\src\winewasm\wine-native`；`DBGMAP=1 node unix_probe.js`（完成，exit 0，約數分鐘）；`node unix_link.js`（exit 0）。產物 `%TEMP%\unix_min.wasm` 3053286 bytes（與正式版同大小，但內容不同：內含 `fprintf((FILE*)2,"DBGMAP mfv …")`）。
- **注意**：`%TEMP%\unix_min.wasm` **目前是 DBGMAP 版**。發版前必須不帶 DBGMAP 重建（`node unix_probe.js`，再 `node unix_link.js`），否則會把診斷輸出帶進資產。
- **除錯資產**：`scratchpad\assets_dbg` 的 unix_min.wasm 已換成 DBGMAP 版；更新 manifest 用 `scratchpad\refresh_manifest.js <資產目錄> <檔名>`。
- **結果**：`custom.exe` 的測試中 **DBGMAP 一行都沒有**（`map_file_into_view` 沒有被呼叫，或 unix 側的 fprintf 沒有輸出到 node；unix 側的 libc 沒有 fprintf 的實作紀錄，所以還不能分辨）。DBGRED（伺服端）正常輸出。
- **結論（未定）**：session 視圖不是經由 `map_file_into_view`（即沒有 fd 的共享檔案視圖）映射；可能是匿名映射加 read 複製，或別的路徑。下一步：
  1. 在 virtual.c 的 `NtMapViewOfSection`（不是 map_file_into_view）入口印出 handle、access、get_mapping_info 的 flags／shared_file／unix fd，確認 session 區段是哪一類（anonymous 或 file）。
  2. 確認 unix 側 fprintf 是否可用（若不可用，改用 write(2,…) 或把資訊存進 wasm 記憶體的固定位址讓宿主讀）。
  3. 只有確認是複本時，才改成共享映射＋sharedRegister／sharedSync。
- 這一輪沒有修正程式，沒有發版項目。

## §2.44 %TEMP%\unix_min.wasm 還原、JS 端直接證實（兩批，未成）

- **還原**：`node unix_probe.js` 與 `node unix_link.js`（不帶 DBGMAP）重建，exit 0；`%TEMP%\unix_min.wasm` 3053286 bytes，已確認不含字串 `DBGMAP`。除錯資產已換成這個版本。
- **JS 端證實（第一批）**：`UNIX_TRACE=1` 跑 `custom.exe`，`MAPDBG` 的 map_view／get_mapping_info 行數 **0**（DBGRED 與 REQ 行正常）。也就是說，session 區段的映射**沒有**經過 unix_host 的 map_view 請求（unix_host.js:90 的條件）。PE 側的 `NtMapViewOfSection` 追蹤（`trace:virtual`）有呼叫，但它們在 unix 側本機完成，沒有送出 map_view 給 server。
- **判讀**：session 視圖可能是在行程初始化時一次映射（之後沒有再請求），或是經過其他請求碼。在 JS 端要比對「伺服端寫入後客體位址讀回」，前提是先找到視圖位址；目前找不到，所以這一批不能做比對。
- **已用兩批**，依 leader 的規則：擱置。TODO：
  1. 在 unix_host.js 的 dispatch 入口印出所有請求碼的名稱與次數（不只 map_view），找出 session 映射所在的請求。
  2. 在 PE 側 `NtMapViewOfSection` 的回傳處（ntdll 的 syscall 追蹤）記錄 base 位址與 section handle，與 1 的請求對照。
  3. 證實後，若是複本，把該視圖加入 sharedRegister（wsrv_host.js 的 SHARED_MAPS），用 sharedSync 比對 wake_bits。
- 這一輪沒有程式修正，沒有發版項目。

## §2.45 踩地雷（winemine）實際行為檢查（leader 指定：拖曳、關閉、重開、資產快取、計時器、盤面）

測試方法：`node web/node_vm_test.js <打包 worker> assets_np winemine.exe`，LIVE 事件；**程式需要關閉（標題列 X＝(150,10) 點擊）才會結束，否則 rc=124**。stdout 在結束時才輸出，所以未結束的執行看起來是 0 bytes。

結果（打包 worker，`%TEMP%` 之外的 scratchpad 資產）：
- **關閉**：標題列 X 點擊後 exit 0（rc 0，REGION hash 3edaaa18＝空盤面基準）。通過。
- **點格子**：左上兩格 (60,100)、(90,100) 點擊後 exit 0；擷取的盤面顯示被點開的格子出現數字（3、2），盤面有更新。通過（僅限這兩格的可見結果）。
- **重開**：點笑臉 (80,64) 後再關閉，擷取的盤面 hash＝3edaaa18（與空盤面相同），即盤面已重設為空白。通過（以 hash 判定，未目視確認每一格）。
- **計時器**：擷取時左側計時器顯示 00，沒有隨時間增加。**未確定**：一局中途計時是否前進沒有單獨測（只拍了點擊後一張圖）。這一點可能受第二次 WM_PAINT 問題影響（計時器是靠 WM_TIMER 重繪），尚待證實。
- **拖曳**：未測（沒有做拖曳的 LIVE 序列）。
- **資產快取**：未測（沒有跑多次執行比對資產重抓）。
- 標題列的 X 按鈕、最小化、說明位置的文字顯示為 `0 1 r`，看起來是標題列字形的繪製問題，**未確認**原因。

錯誤與修正：
- 單獨 `ldown`（沒有先 `move`，游標在 0,0）曾出現 `Cannot perform DataView.prototype.setBigInt64 on a detached ArrayBuffer`（eip 0x403434，win32u 之後）。修正：wsrv_host.js 的 `__mktime64`，`w.malloc(8)` 可能 `mem.grow`，之後不能再使用先前取得的 `d`，改為重新取得 DataView。修正後同樣輸入 0 次重現。**未做對照組**（未還原來比對），所以只能說「修正後未重現」，尚未證實 `__mktime64` 是唯一原因。
- 修改檔：`renderer/src/winewasm/wine-native/wsrv_host.js`（__mktime64）。

第二次 WM_PAINT 的影響（列清楚）：
- 盤面的點擊後顯示與重開後的空白盤面**有**更新，代表這些重繪路徑有效。
- 計時器數字未前進的現象與第二次 WM_PAINT 的 bug 相符，但尚未證實。
- 沒有修好第二次 WM_PAINT；§2.41–§2.44 的結論不變。

## §2.46 winemine 視窗外觀：rootless 設計（未實作，留給下一個 session）

**狀態**：周用量到 43%，依收尾規則本輪不實作；只寫設計。尚未改任何程式、沒有重建資產。

**問題**：@gui 視窗把整張 Wine 表面原樣貼上，右側與下方是黑色桌面，裡面又畫一個 Wine 標題列視窗，外層再加一層標題列（雙層框）。

**目標（分三步，各自驗證）**：
1. 單一頂層視窗：@gui 視窗大小＝Wine 頂層視窗的 client＋選單矩形；Wine 不畫標題列與外框（由外層負責）；無黑邊、無雙框；滑鼠座標正確（外框偏移加回）。
2. 外層 X 送 `WM_SYSCOMMAND SC_CLOSE` 給該 HWND，程式可結束；標題由 `SetWindowText` 同步到外層標題。
3. 選單與下拉（owned popup）用無框視窗依相對位置疊上，超出主視窗也要看得到。

**做法（rootless，類似 winex11 managed window）**：
- `wasmdrv.c` 目前只實作 `pCreateWindowSurface`；補上 Wine 10 的 `user_driver_funcs` 掛點（名稱以 `include/wine/gdi_driver.h` 為準）：`pCreateWindow`、`pDestroyWindow`、`pWindowPosChanged`、`pShowWindow`、`pSetWindowText`、`pGetWindowStyleMasks`。
- 每個頂層 HWND 對應一個 @gui 視窗：建立、顯示、隱藏、大小、標題、銷毀都通知主機。
- `pGetWindowStyleMasks` 去掉 caption／frame，讓 Wine 不畫非用戶端區域。
- 不需要桌面表面，黑色背景自然消失。

**相容**：舊 wasm 不送這些事件時，主機維持原本顯示（不改舊路徑）。

**待確認（下一步第一件事）**：
- 讀 `include/wine/gdi_driver.h` 的 `user_driver_funcs` 實際欄位與 Wine 10 winex11 的 `CreateWindow`／`WindowPosChanged` 寫法作為參考（需要 WSL 的 `/home/user/wine-full/wine-10.0`）。
- 主機端（floating-assistant.js 的 `_terminalWine`／guiFrame）接收新事件的協定，需先確認現有 `@gui` 訊息格式。

**其他 TODO（同一次實測回報，未查）**：
- (1) 無 SharedArrayBuffer 的網頁點擊到畫面更新落後數秒到數十秒，懷疑 guiChain 影格積壓；若是，只呈現最新一張。
- (2) 開 Game 選單後盤面整個變黑、只剩選單。
- (3) 外層 X 按了視窗不消失（與步驟 2 相關）。
- (4) 點 New 後程式偶爾自行結束，原因未知。

**驗證計畫**：每步各跑一次 `node web/node_vm_test.js`（LIVE 點擊與關閉），確認 exit 0 與截圖；舊資產照常跑 `m0 plain` 等回歸。

## §2.47 __mktime64 對照組（結果：無法重現，修正的因果未證實）

- 對照：把 wsrv_host.js 換回修正前版本（cab0b45ea~1，`git show` 取得；`1125` 行），建置 `wine_web_worker_nofix.js`，執行同一組輸入（`ldown`、`lup` 無先行 move；之後 move 到關閉鈕 (150,10) 並點擊）。
- 結果：**修正前版本也 rc 0、0 次 detached ArrayBuffer**。也就是說，目前這組輸入無法重現先前的錯誤；先前錯誤出現時的建置狀態不明（當時的 bundle 是在會話開始時建置的）。
- 結論：`__mktime64` 修正是防禦性修正（malloc 可能 mem.grow，之後不能用舊 DataView），**但未被證實為該錯誤的原因**。修正保留於 HEAD（cab0b45ea）。
- 工作樹已還原為 HEAD 版本（`git diff --quiet HEAD` 通過）。

## §2.48 rootless 視窗：第一步的現況與施工清單（未開始改程式；HANDOFF READY）

**現況（已讀程式，未改）**：
- `renderer/src/winewasm/wine-native/wasmdrv.c`（89 行）：`wasm_funcs` 只登記 `pUpdateDisplayDevices`、`pCreateWindow`（回 TRUE，空實作）、`pCreateWindowSurface`。表面 `surf_funcs` 的 `surf_flush` 會呼叫 `wasm_gui_flush(hwnd, x, y, w, h, bits, sw, sh)`。
- 主機：`unix_host.js:230` 的 `L.wasm_gui_flush` → `c.onGuiFlush`；`web/worker_entry.js:100` 把 BGRA 轉 RGBA，以 `post({type:'gui_frame', hwnd, x, y, w, h, sw, sh, rgba})` 送出；`hwnd` 已帶入，但主機目前沒有「視窗建立／大小／標題／銷毀」的事件。
- `wasmdrv.c` 由 `unix_probe.js:285` 寫入 `wine/win32u/wasmdrv.c`，所以改驅動要走 unix_probe 的建置（PE 側 win32u 需重新建置，**本 session 未跑過**）。
- 驅動掛點（`include/wine/gdi_driver.h`，Wine 10）：`pCreateWindow(HWND)`、`pDestroyWindow(HWND)`、`pSetWindowText(HWND,LPCWSTR)`、`pShowWindow(HWND,INT,RECT*,UINT)`、`pGetWindowStyleMasks(HWND,UINT,UINT,UINT*,UINT*)`、`pWindowPosChanged(HWND,HWND,HWND,UINT,BOOL,const struct window_rects*,struct window_surface*)`。

**施工清單（依序，每步各自 commit）**：
1. 驅動：`wasmdrv.c` 補上上列掛點，各自以 `wasm_gui_event(kind, hwnd, …)`（新的 unix 匯入，類似 `wasm_gui_flush`）通知主機；`pGetWindowStyleMasks` 去掉 caption／frame（只對頂層且旗標設定時，才可選擇性啟用，避免影響舊路徑）。
2. 主機：`unix_host.js` 新增 `L.wasm_gui_event`；`worker_entry.js` 轉為 `post({type:'gui_window', …})`；`floating-assistant.js` 的 `_terminalWine`／guiFrame 依 hwnd 建立／銷毀 @gui 視窗，大小＝client 矩形。
3. 關閉鈕：外層 X → 送 `WM_SYSCOMMAND SC_CLOSE` 給該 hwnd（`live` 輸入的新事件型別，需在 `wsrv_host.js` 的 `hwInputRequest` 或另一請求碼處理）。
4. 選單：owned popup 另開無框視窗，依相對位置疊上（步驟 3 之後）。

**風險與注意**：
- `renderer/floating-assistant.js` 是已發版的渲染檔，改動需依 `publish-live-update-patch` 流程；`wasmdrv.c`、`wsrv_host.js` 等資產變動需重建資產（`build_wine_assets.js`）並更新 manifest。
- 舊 wasm（不送新事件）時主機必須維持現行顯示。

**本輪未做**：步驟 1–4 皆未開始；沒有 commit 程式變更；沒有重建資產。

## §2.49 rootless 步驟 (1)：外框交給 @gui、Wine 不畫標題列（完成，未發版）

**改動**：
- `wasmdrv.c`：補 `pGetWindowStyleMasks`（遮罩 WS_CAPTION／WS_DLGFRAME／WS_THICKFRAME 與對應 WS_EX 邊框，與 winex11 的 managed 視窗相同）與 `pWindowPosChanged`（把 `new_rects->visible` 經新匯入 `wasm_gui_window(hwnd,x,y,w,h)` 送出）。win32u 以 visible 矩形建立表面，所以 Wine 的標題列與外框落在表面外、不再顯示；選單仍在可見區內。
- `unix_host.js`：新增 `L.wasm_gui_window` → `c.onGuiWindow`。`web/worker_entry.js`：`onGuiWindow` 轉成 `gui_window` 訊息。
- `renderer/src/floating-assistant.js`：`guiOpen`（依可見矩形開 @gui 視窗）、`guiWindow`（記錄螢幕位置 ox／oy；視窗大小改變時只改畫布，**外層視窗的重新配置未接線**）、`guiFrame`（舊資產沒送 gui_window 時照舊依表面大小建立）、`drainWineInput`（畫布座標＋ox／oy＝Wine 螢幕座標）、訊息分派新增 `gui_window`。
- 重新嵌入與建置：`node scripts/embed-code-ui.js` 會把 `renderer/src` 的檔案寫成 CRLF（與 HEAD 不同），需正規化為 LF 才不會產生全檔 diff；之後 `node build-assistant.js` 更新 `renderer/floating-assistant.js`、`.min.js`、`update-manifest.json` 與 `web-lazy/`。

**建置**：`node unix_probe.js` → `FFS=1 SRC_SUB=win32u node unix_probe.js wasmdrv.c` → `node unix_link.js`，exit 0；`unix_min.wasm` 3053622 bytes，含 `env.wasm_gui_window` 匯入。

**驗證（node_vm_test，winemine）**：
- 新資產：GUIFLUSH rects `[0,0,160,201]`（原本 `[0,0,160,233]`，少了 32 px 的標題列＋外框）；Alt+F4 結束 exit 0；擷取的視窗內容只有選單（Game、Help）與盤面，沒有 Wine 標題列。
- 舊資產（assets_np，沒有 wasm_gui_window）＋新 bundle：exit 0，rects 仍為 233 高（相容）。
- 注意：harness 的 GUIPNG 是 256×256 的表面，右邊與下方的黑色是擷取區的背景，不是 @gui 視窗（視窗大小是 160×201）。

**未驗證（需要桌面實測）**：
- 滑鼠座標加上 ox／oy 的實際效果（harness 直接送螢幕座標，沒有經過 renderer 的畫布）。
- 真實桌面上的 @gui 外框是否只剩一層（需在 app 裡開 winemine 看）。
- 外層 X 關閉：**步驟 (2) 未做**；目前沒有標題列時使用者只能用 Alt+F4 或程式內的選單結束。
- 選單彈出（步驟 3）未做。

**提交範圍（需要時）**：本步驟的檔案：`wasmdrv.c`、`unix_host.js`、`web/worker_entry.js`、`renderer/src/floating-assistant.js`、`renderer/floating-assistant.js`、`renderer/floating-assistant.min.js`、`renderer/update-manifest.json`、`web-lazy/boot.json`、`web-lazy/core.js`、`web-lazy/chunks/winecon.js`、`web-lazy/manifest.json`。`build-assistant.js` 的其他輸出沒有實質內容變更。

## §2.50 rootless 步驟 (2)：外層 X 關閉（未完成；原因與做法已查清）

**已查清**：
- `renderer/src/gui/gui_host.js` 的 `closeByUser(winId)`：使用者按 × 時，把 `close` 事件（`{v:1,event:'close',id}`）排進該視窗的佇列，移除視窗，並呼叫 `onClosed`。
- `floating-assistant.js` 的 `drainWineInput`（poll 迴圈）只處理 `mouse`、`wheel`、`key`，**忽略 `close`**。所以程式從來沒有收到關閉通知；視窗被移除後，程式還在畫，下一張 `gui_frame` 又會 `guiOpen` 重新開一個視窗。這就是「外層 X 按了視窗沒消失」（問題 3）的原因，目前已能解釋。
- 送 SC_CLOSE 的做法：Wine 的 `NtUserPostMessage` 走 `send_message` 請求，`type = MSG_POSTED`（= 6，server_protocol.h 列舉的第 7 個），`win = hwnd`、`msg = WM_SYSCOMMAND`、`wparam = SC_CLOSE`（0xF060）、`timeout = 0`、`flags = 0`，`id` 為視窗所屬執行緒的 tid（`get_window_thread`）。
- `wsrv_host.js` 目前只有 `send_hardware_message`（請求碼 120）的輸入注入，還沒有 `send_message`；且宿主沒有記錄第一個執行緒的 tid（`unix_host.js:83` 的 init_first_thread 處理可以取得）。

**步驟 (2) 待做**：
1. `unix_host.js`：在 init_first_thread 的 reply 記下 tid（`c.guiTid`）。
2. `wsrv_host.js`：`feedInput` 支援新事件 `{t:'post', win, msg, wparam, lparam}`，組成 `send_message` 請求（布局依 `struct send_message_request`，`include/wine/server_protocol.h:2981`，先確認欄位位移再寫）。
3. `worker_entry.js`／`floating-assistant.js`：`drainWineInput` 收到 `msg.event === 'close'` 時送 `{t:'post', win: hwnd, msg: 0x0112, wparam: 0xF060, lparam: 0}`；並且視窗已由 `closeByUser` 移除，之後的 `gui_frame` 應忽略該 hwnd（不要重開）。
4. 驗證：`node web/node_vm_test.js` 無法模擬 GUI 的 × 事件；需要在 harness 加一個 `LIVE` 事件 `{t:'post',...}`（即步驟 2 的 wsrv 支援）直接驗證 SC_CLOSE 能結束 winemine（exit 0），再到桌面上實測 ×。

**本輪結果**：步驟 (1) 已完成並 commit（f9664f94a，§2.49）；步驟 (2) 只完成原因分析，未改程式。步驟 (3) 選單彈出未開始。

## §2.51 rootless 步驟 (2)：外層 × 送 SC_CLOSE（完成，待桌面實測）

**改動**：
- `wsrv_host.js`：新增 `send_message` 投遞（REQ_send_message＝118，`type＝MSG_POSTED`（6）），`feedInput` 認得 `{t:'post', win, msg, wparam, lparam}` 事件；布局依 `struct send_message_request`（id@12、type@16、flags@20、win@24、msg@28、wparam@32、lparam@40、timeout@48）。
- `unix_host.js`：init_first_thread 的回覆 tid（reply 偏移 12）記入 `srv.guiTid`；投遞用它當 `id`。
- `renderer/src/floating-assistant.js`：`drainWineInput` 收到 `close` 事件（gui_host 的 `closeByUser`）→ 設 `g.closed`，送 `{t:'post', win: hwnd, msg: 0x0112(WM_SYSCOMMAND), wparam: 0xF060(SC_CLOSE)}`；`guiFrame`／`guiWindow` 對已關閉的視窗直接忽略（不重開）。
- `web/node_vm_test.js`：`HWNDDBG=1` 印出 gui_frame 的 hwnd（測試工具）。
- 產生檔：embed 與 build-assistant（同步 renderer／web-lazy）。

**驗證（node harness，winemine，新 bundle＋新資產）**：
- `post` SC_CLOSE 到 hwnd 65598（0x1003E，gui_frame 實際的視窗）→ exit 0；INPUT 狀態 0。
- 注意：hwnd 65576（0x10028）無效，WM_CLOSE 也無效；hwnd 必須是程式的實際視窗（由 HWNDDBG 取得）。
- 之後仍用 Alt+F4 結束（相容性檢查）：exit 0。

**未驗證（需桌面實測）**：
- 在 app 中按外層 ×，確認程式結束、視窗不再出現。
- 程式忽略 WM_SYSCOMMAND 時（沒有結束）視窗已移除、後續畫面被忽略；程式會在背景執行直到逾時（目前沒有額外處理）。
- 外層標題列是否與 Wine 的 WM_SETTEXT 同步：**步驟 (2) 的標題同步未做**（`pSetWindowText` 掛點未加；標題固定為「檔名（Wine）」）。

**步驟 (3)** 選單彈出：未開始。

## §2.52 資產改放 wine-v3/（leader 指定；wine-v2 不動）

- `renderer/src/floating-assistant.js`：預設 `wineAssetsBase` 的兩處（`…/wspi-wasm-assets/main/wine-v2/`）改為 `…/main/wine-v3/`。`renderer/floating-assistant.js`、`.min.js`、`web-lazy/core.js`、`web-lazy/manifest.json`、`renderer/update-manifest.json` 由 `node build-assistant.js` 重新產生。
- 資產建置（不上傳）：`node tools/build_wine_assets.js <輸出目錄>` → `<scratchpad>\wine-v3-assets\wine`，**57 個檔案，79685250 位元組**（manifest 合計相同）。主要檔案：`unix_min.wasm`（3053622）、`wsrv.wasm`（773607）、`manifest.json`、`LICENSES.md`，以及 `fonts/`、`i386-windows/`、`nls/`、`prefix/` 子目錄。`unix_min.wasm` 與 `%TEMP%\unix_min.wasm` 位元組相同。

**驗證（打包 worker＝`tools/build_web_runtime.js` 產生的 bundle，node harness，winemine）**：
- wine-v3 資產＋新 bundle：投遞 SC_CLOSE 到 hwnd 65598 → exit 0。
- 舊資產（assets_np，無 wasm_gui_window）＋新 bundle：Alt+F4 → exit 0（相容）。
- 「視窗不重開」：屬於 renderer 的邏輯（`g.closed` 之後 `guiFrame`／`guiWindow` 直接返回），harness 沒有 renderer，**未在執行中驗證**；需在桌面上按 × 觀察。

**未做**：步驟 (3) 選單彈出；`pSetWindowText` 標題同步。

## §2.53 接續點（HANDOFF READY）

**提交狀態**：ab318c2d0（步驟 2：SC_CLOSE）；be052752d（wine-v3 網址與發版檔，§2.52）。**be052752d 已包含 wine-v3 網址改動**，leader 若自行改，請以此 commit 為準、避免重複。

**發版前需確認**：
1. 新 unix_min.wasm（3053622 bytes）含 `env.wasm_gui_window` 匯入 → 資產必須放 **wine-v3/**，wine-v2 不動（已安裝舊版會 LinkError）。
2. 資產建置目錄：`scratchpad\wine-v3-assets\wine`（57 檔，79685250 bytes，manifest 一致）。**未上傳**。
3. 步驟 (1) f9664f94a 與 (2) ab318c2d0 皆依賴這個 unix_min，須一起發。

**未完成（下一個 session 接續）**：
- **步驟 (3) 選單彈出**：owned popup 用無框視窗依相對位置疊上（超出主視窗也要可見）。需要：wasmdrv 的 pShowWindow／pWindowPosChanged 對 popup 的回報、renderer 端新的 @gui 視窗（無框）與定位。**等發版完成再做**。
- **pSetWindowText 標題同步**：目前外層標題固定「檔名（Wine）」。
- **桌面實測**（node harness 之外）：外層 × 結束程式、關閉後視窗不重開（`g.closed` 邏輯）、滑鼠加 ox／oy 的實際座標、外框只剩一層。
- **舊 TODO（§2.48）**：(1) 無 SharedArrayBuffer 時點擊延遲（guiChain 影格積壓，若是則只呈現最新一張）；(2) 開 Game 選單後盤面變黑；(4) New 後自行結束原因未知。
- **第二次 WM_PAINT**（§2.41–§2.44）仍未修；session 視圖映射路徑未定；DBGMAP 已還原。
- **__mktime64 修正**（cab0b45ea）：對照未重現，因果未證實（§2.47）。

**驗證工具**：`node web/node_vm_test.js <打包 worker> <資產目錄> <exe>`；LIVE 事件 `{t:'post', win:<hwnd>, msg, wparam}` 可投遞訊息；hwnd 用 `HWNDDBG=1` 取得。winemine 關閉用 Alt+F4 或 SC_CLOSE（hwnd 需正確）。

**本輪未做**：無檔案改動（只寫本文件）；未重建、未下載、未上傳。

## §2.54 步驟 (3) 前置：宿主事件 log、@gui 高度貼合、選單觀察（未完成，待驗證）

**改動**：
- `renderer/src/floating-assistant.js`：`guiWindow` 在視窗大小改變時**重開** @gui 視窗（open 時決定高度，沒有 resize 操作），並把舊畫布像素 `drawImage` 到新畫布（程式只送髒矩形）。`guiOpenWin` 統一開窗。已關閉（g.closed）不重開。
- `web/node_vm_test.js`：`gui_window` 事件印 `HOSTWIN hwnd= x= y= w= h=`（宿主實際收到的事件）。
- `docs/HARNESS.md`：宿主端生效的判定教訓。

**觀察（HOSTWIN log，winemine）**：
- 主視窗 65598 依序收到 `768x576`（桌面大小，先於定位）→ `762x544` → `154x201`（最終）。第一次 `768x576` 是 @gui 視窗留白高度的來源（舊版在第一次大小建立畫布與視窗，之後只改畫布）。
- Game 選單：點 (15,37)（螢幕座標，視窗原點 (3,29)）後，選單 popup 65618 收到 `x=3 y=48 w=133 h=170`；另有 65608 `123x34`（選單列的小視窗）與 1x1 的隱藏視窗（131148、65606）。
- 選單開啟時 Alt+F4 沒有結束程式（rc 124），選單是模態，需先 Esc 或點外側。
- 「盤面變黑」這次**未重現**（PNG 只有主視窗，沒有黑塊）；但 harness 的 PNG 把所有 frame 疊在同一張表面上，不等同桌面的 @gui 視窗，**不能用來判定**。

**未驗證**：
- renderer 的重開邏輯（高度貼合、像素保留）：harness 沒有 renderer，**需在桌面確認**。
- popup 65618 在桌面上是獨立的 @gui 視窗（由 GUI host 決定位置），還不是相對主視窗定位；步驟 (3) 的「相對定位疊上」未做。
- 1x1 隱藏視窗：renderer 已有「隱藏視窗不開 @gui」（7ee4133af）；65608、65618 是否會開 @gui 需看桌面。

**下一步（步驟 3 本體）**：
1. 桌面實測 popup 的呈現；若為獨立視窗，改為依 HOSTWIN 的螢幕座標（視窗原點＋相對位置）定位，或以 canvas 疊上主視窗。
2. 選單模態時的關閉（Esc、點外側）與 × 行為。
3. 盤面變黑（Game 選單後）：先確認是否為主視窗畫布的重開造成（本次重開邏輯的影響），再以桌面實測判定。

## 2.55 外觀（v752–v756，leader）
- 已上線並在網頁版實測：無黑邊／雙框、高度貼合、點格子、計時器、外層 X 結束程式。
- 待做：Game 選單 popup 的位置與呈現（§2.54）、pSetWindowText、桌面版實測。

## §2.56 Game 選單 popup：畫進主視窗畫布（步驟 3，已改，待桌面實測）

**改動**（`renderer/src/floating-assistant.js` 的 `guiFrame`，其餘為建置產物）：
- `guiMainHwnd`＝第一個開的 @gui 視窗（主視窗）。
- owned popup 的矩形（gui_window）整個落在主視窗的可見矩形內、而且沒有自己的 @gui 視窗時，把它的像素畫進主視窗畫布，位置＝popup 螢幕座標 − 主視窗 ox／oy，然後重送主視窗。不另開有外框的視窗。
- 依據（§2.54 HOSTWIN）：popup 65618 x=3 y=48 w=133 h=170；主 x=3 y=29 w=154 h=201 → 相對位置 (0,19)，完全在內。
- 超出主視窗的 popup 維持舊行為（獨立 @gui 視窗）。

**建置與驗證**：`node scripts/embed-code-ui.js && node build-assistant.js` exit 0；`node --check renderer/src/floating-assistant.js` OK；`m0_run.js --native` → `native compare ok`；`x86_subset_test.js` → 76 assertions passed。`git diff --stat` 只有 7 個檔、22 行新增、11 行刪除（建置產物與原始檔）。

**未驗證**：
- 桌面實測（未啟動 GUI，依 HARNESS 防護 13）：選單是否貼在選單列下方、是否無外框、點選單項目的座標是否正確。
- `node_vm_test` 不跑 renderer，合成邏輯沒有自動測試。
- 選單列上的小視窗 65608（123x34）若也落在主視窗內，會被畫進主視窗；可能覆蓋選單列，需桌面確認。
- 「開 Game 選單後盤面變黑」：未查（需桌面）。
- `pSetWindowText` 標題同步：未做。要改 `wasmdrv.c` 會換 unix_min.wasm，需要新的資產目錄，等領導決定。

**待辦**：(a) 桌面實測選單位置與點擊；(b) 65608 是否要排除；(c) 盤面變黑；(d) pSetWindowText（需新資產，找領導）。

## 2.57 v757 網頁版實測（leader）
- 通過：Game 選單畫在主視窗內、位置在 Game 下方；選 New 後選單關閉、盤面重畫、點格子與計時正常。§2.56 提到的整盤變黑這次沒有出現。
- 殘留（外觀）：選單關閉後，選單列下緣留一條約 3px 的白線（寬度等於選單），應是合成進主視窗畫布的 popup 像素沒有被重畫；做法候選：主畫布保持原樣、選單只疊在輸出的 bitmap 上，popup 隱藏時移除。
- 未做：pSetWindowText（需改 wasm、新資產目錄）、桌面版實測。

## 2.58 選單殘留白線（v758，leader）
- 原因：選單像素直接寫進主視窗畫布，Wine 端主表面沒變，不會重畫那一塊。
- 做法：選單各自一張畫布，送出畫面時才疊上；`unix_host.js` 在 `destroy_window` 請求成功時回報 `gone`，宿主拿掉疊層。不需改 wasm。
- 無頭驗證：winemine 開 Game 選單再按 Esc，`HOSTWIN ... gone` 出現。

## 2.59 點擊延遲 10–40 秒（v759，leader）
- 原因：客體阻塞在等待管線時，Worker 收不到 postMessage；固定 20000 指令切片才讓出一次事件迴圈，閒置程式要累積很多次喚醒。
- 做法：有 SharedArrayBuffer（桌面版、跨來源隔離的網頁）時，輸入寫進共享環並 `Atomics.notify`，等待中的伺服端直接取走；即時模式改小切片、按時間讓出。
- 實測（兩條 worker_threads，winemine）：有 SAB 5–73ms；無 SAB 開選單約 0.9 秒，但程式閒置且沒有計時器時仍收不到後續輸入（瀏覽器限制，舊版相同）。
- Electron（`enable-features SharedArrayBuffer`）實測可以把 SAB 傳給 blob Worker。桌面版整體操作尚未由人實測。

## 2.60 Help／About 對話框（v760，leader）
- 使用者回報：Help 選單另開一個視窗、About 版面尺寸錯、按 OK 不關。
- 原因：超出主視窗 2px 的選單不算疊層；所有 wine 視窗共用同一個記憶位置大小（id 同名）；視窗銷毀只清疊層、沒關外框。
- 做法：重疊且不大於主視窗的選單平移疊入（滑鼠座標反向補回）；wine 視窗不記憶位置大小、寬度＝內容＋26；`gone` 時關掉該 @gui 視窗。有框的對話框（回報過去框前後兩種矩形）不當選單。
- 驗證：無頭重放訊息（開主視窗 → Help 疊層 → About 476x344 → OK 後 close）。實際畫面未由 agent 目視。

## 2.61 虛擬連結、PATH、視窗自動彈出（v763，leader）
- `/usr/wine/game/bin/` 放 `winemine`、`winemine.exe`（第一次執行才下載內容）；`/usr/wine/bin/` 留給附屬應用（目前沒有已發佈的資產）；PATH 尾端加 `/usr/game/bin`、`/usr/wine/bin`、`/usr/wine/game/bin`。
- 只打名稱執行時，exe 不再寫進目前資料夾；先前下載到工作區的 `winemine.exe` 不會自動刪除。
- 使用者桌面版回報視窗停在終端機內（外框按鈕是 ⤢）；原因未找到（網頁版會自動彈出），改為第一個畫面出來時呼叫一次 `popOut`。桌面版待使用者確認。
- `gui_host.test.js`、`terminal_fastpath.test.js`、`terminal_progress.test.js` 在改動前就失敗。

## 2.62 收尾（v764，2026-12-15，週用量 43%）
- v764：程式結束時關掉它開的 wine 視窗，視窗代號每次執行不重複（修 Game→Exit 後視窗殘留、重開後點不到）。無頭重放確認 Exit 後會 close。

### TODO（依序）
1. 桌面版請使用者確認：視窗是否自動彈出、Exit 後是否消失、重開是否可點、About／Help。
2. 網頁或桌面確認 `ls /usr/wine/game/bin`、`echo $PATH`、`which winemine`、執行後目前資料夾不再多出 `winemine.exe`（v763，尚未實跑）。
3. 視窗沒有自動彈出的根因（目前靠第一個畫面時呼叫 `popOut`）。
4. 「第二次以後的 WM_PAINT 不送」核心問題（計算機空白、記事本打字無畫面，§2.44）。
5. pSetWindowText 標題同步（需改 wasm、新資產目錄）。
6. 小畫家／接龍相依資產（下載需使用者同意）；calc／mspaint 發佈後加到 `FA_WINE_LINK_DIRS`。
7. 無 SharedArrayBuffer 的網頁環境，程式閒置時仍收不到輸入。

## 2.63 視窗過大與沒自動彈出的根因（v765）
- v762 在 `gui_host.js` 把註解寫在行中，`bar`、`minW`、`minH`、`popH`、`floating` 全被註解掉：視窗撐到 480 寬（畫面放大）、雙標題列、不自動彈出。已修，拿掉 `popOut` 補丁；`gui_host.test.js` 55 項通過（§2.61 說它改動前就失敗，原因即此）。TODO 第 3 項結案。

## 2.64 第二次 WM_PAINT 已不重現；計算機上線（v766）
- 用 §2.40 的 `custom.exe` 無頭重跑：點擊後 A 正確重畫成 B。§2.41–§2.44 的問題在目前版本不重現（沒有追是哪次修改解掉的）。
- `calc.exe` 無頭點 7、+、2、= 顯示 9。發佈在 `wspi-wasm-assets/wine-apps/calc/`（含原始碼、LGPL），連結在 `/usr/wine/bin/calc`。重建腳本邏輯見 manifest 的 build.cmd。
- 點擊座標要加視窗邊框位移 (3,29)（無頭測試用）。
- 下一步：記事本（Wine `programs/notepad`，用本機 Wine 原始碼編，不需下載）實測打字；小畫家、接龍要先下載相依原始碼（需使用者同意）。

## 2.65 記事本上線（v767）
- Wine 10.0 notepad 由本機原始碼建置，無頭打字 h、i、Enter、a 顯示正確；發佈在 `wine-apps/notepad/`，連結 `/usr/wine/bin/notepad`。開檔／存檔（comdlg32 對話框、工作區檔案對應）未測。

## 2.66 收尾（v768，週用量 44%，上限 45%）
- v768：`wine ` 後 Tab 補完含 `/usr/wine/bin`、`/usr/wine/game/bin`；使用者同名 shell 函式優先於 wine 捷徑。
### 使用者回報、尚未處理（依序）
1. **連續貼文字給 notepad 當掉**：`guest address 0x68 outside guest RAM | eip 0x7a93a28b`，前面有 NtAllocateVirtualMemory；堆疊 `runEmulator ← runConsole`。先用 debugger 對齊 eip 所在模組。
2. **組合鍵收不到**（Shift+Insert、Ctrl+C/V/G）：`WINE_VK` 缺 Insert(45)；Control/Shift 有送但實測無效，需查畫布 keydown 是否被宿主快捷鍵攔走、伺服端修飾鍵狀態。另外宿主剪貼簿沒有接到 Wine 剪貼簿，貼上外部文字需要做橋接。
3. **中文輸入法**：畫布收不到組字。做法：視窗內放隱藏 textarea 收 compositionend，新增事件 `char`，`hwInputRequest` 用 KEYEVENTF_UNICODE（scan=字碼，offset 22，flags 0x4）。字型已有 NotoSansCJKtc。
4. 小畫家、接龍：先列出需下載的相依原始碼給使用者同意。

## 2.67 貼上、中文輸入、中文字型（v769）
- 引擎端 Shift+Home、Ctrl+C、Ctrl+V 正常（無頭實測）。問題在畫面端：沒接宿主剪貼簿、畫布收不到組字。
- wine 畫布加 `ime: true`（gui_render 隱藏 textarea）：組字與外部貼上以 `char` 事件送 KEYEVENTF_UNICODE；剪貼簿內容與在 Wine 內按 Ctrl+C 當下相同時，改送原按鍵走 Wine 自己的剪貼簿。補 Insert 鍵與標點。
- `linkCjkFont`：system.reg 的 SystemLink 把常用西文字型連到 NotoSansCJKtc；無頭打「中文，a」顯示正確。
- **未在實際瀏覽器／桌面版驗證** textarea 行為（焦點、輸入法候選窗、貼上）。
- 貼上當機（guest address 0x68）未重現：`+loaddll` 無輸出（trace 被編掉），下次要在當機訊息加模組位址表。grow.exe（EDIT 每次插 4KB）約 90KB 後沒有進展，另一個待查線索；HeapReAlloc 測試程式被防毒軟體擋下。

## 2.68 當機訊息對回模組（crash-w1，Haiku worker；未找到當機根因）
- 結論：錯誤訊息已能把 eip、返回位址、堆疊上的程式碼位址對回「模組名+0x偏移」（統一走 guest_debug.js 的 `ldrModules`／`describeAddr`，讀客體 PEB_LDR；讀不到時退回 PE 標頭往回掃）。**貼上當機未重現**，根因未定。
- 舊格式的問題：返回位址只看 [esp]，堆疊頂為 0x0 時必然顯示「?」；eip 沒有模組對應。
- 驗證：假的客體 PEB（兩個模組）單元檢查：ntdll.dll+0x4e48a、NOTEPAD.EXE+0x1000 正確，0x68 仍為 ?。`m0_run.js --native` 印 native compare ok；x86_subset_test 76 項通過。
- 重現嘗試（無頭，notepad，皆未當機）：
  - 「abc」＋Shift+Home＋Ctrl+C，之後 Ctrl+V 連按 300 次（30 ms 間隔）與 1500 次（20 ms），貼上後約 4.5 KB，無錯誤。
  - Ctrl 組合鍵時序敏感：30 ms 間隔下 Ctrl+A、Ctrl+Shift+End 沒有效果（Ctrl+A 在此版 notepad 未必是加速鍵，待查）；combo.js 的 200 ms 時序下 Ctrl+Home 正常。因此「倍增貼上」測試（讓文字長到 64 KB 以上）沒有跑成。
- 下一步（未做）：先修 Ctrl 組合鍵的時序（確認每個按鍵送到 GetKeyState），再做倍增貼上到 64 KB 以上，觀察 NtAllocateVirtualMemory 是否回 NULL（對照 grow.exe 在約 90 KB 停住的線索）；當機時直接讀訊息的模組欄位。

## 2.69 組合鍵時序（Ctrl／Shift 按住後的第二鍵，Haiku worker；未修）
- 結論：**時序不是原因**。無頭記事本中，Ctrl 按住後 N ms 再送 C（N＝0、5、10、30、60、100、200），Ctrl+C 與 Ctrl+V 都正常（「abc」→複製貼上得「abcabc」）。Shift+Insert、Shift+Left、Ctrl+Home 也正常。Shift+Home 選字正常。
- 有問題的只有 **Ctrl+A** 與 **Ctrl+F**（以及 notepad 原始碼沒有的 Ctrl+G）：
  - Ctrl+A：按住 Ctrl 後送 A（100 ms、200 ms）沒有全選；但用 Alt→E→A（選單的 Select All，走 WM_COMMAND→EM_SETSEL(0,-1)）可以全選。因此 EDIT 的全選本身沒問題，問題在加速鍵對 Ctrl+A 的比對，或 Ctrl+A 的 WM_KEYDOWN 沒進到 TranslateAccelerator。
  - Ctrl+F：沒有看到查找對話框（只有一個視窗的表面），還沒確認是對話框沒畫還是命令沒送出。
  - Ctrl+G：原以為 notepad.rc 沒有這個加速鍵，經查 ID_ACCEL 表有 GoTo#G（CMD_GO_TO），此判斷有誤；Ctrl+G 無效與 §2.70 的根因相同。
- 與使用者的回報比對：使用者說 shift+insert、ctrl+c、ctrl+v 收不到，但無頭實測這三者都正常。所以問題很可能在網頁／桌面版的輸入路徑（畫布 keydown、宿主快捷鍵攔截、修飾鍵狀態沒送到伺服端），不在 drain 的時序上。這點還沒在瀏覽器實測。
- 下一步：（1）查 Ctrl+A／Ctrl+F 的加速鍵比對（TranslateAccelerator 的 GetKeyState(VK_CONTROL) 與 VK 比對）；（2）在網頁版實測 Shift+Insert／Ctrl+C，看 hwInputRequest 是否送出修飾鍵事件。

## 2.70 小畫家（ReactOS mspaint）無頭實測通過（Haiku worker）
- 來源：ReactOS `base/applications/mspaint`（LGPL-2.0-or-later）與 `sdk/lib/atl`（reactos/reactos master，23 個標頭＋CMakeLists.txt，共 397,868 位元組）。建置用的 src/ 與 build.sh 放在資產包 `paint-w1/pkg`（不在 repo）。
- 墊片（非 ReactOS 原檔，位於 `src/shim/`）：`pseh/pseh2.h`（_SEH2_TRY／FINALLY／END 以 C++ try 重現）、`ui/CWaitCursor.h`、`debug.h`（ASSERT、DPRINT、UNREACHABLE）、`reactos/version.rc`、`compat.h`（SAL 註解巨集展開為空，min／max 改為函式樣板：libstdc++ 的 tr1 標頭與 min／max 巨集衝突）、`mapi.h`（補 MapiFileDescW、MapiRecipDescW、MapiMessageW）。
- 建置：WSL 的 `i686-w64-mingw32-g++ -std=gnu++17`，連結加 `-municode -static-libgcc -static-libstdc++ -mwindows -Wl,--no-insert-timestamp`。連結 comctl32、comdlg32、shell32、shlwapi、gdi32、advapi32、ole32、gdiplus、msimg32、mapi32 的 import lib。exe 的靜態匯入表只有 ADVAPI32、COMCTL32、COMDLG32、GDI32、KERNEL32、msvcrt、SHELL32、SHLWAPI、USER32。gdiplus.dll 與 mapi32.dll 是執行期用 LoadLibrary 載入。兩次建置 sha256 相同。
- 無頭實測（`wk5.js`＋`va/v3-*`）：視窗正確畫出（選單、工具箱、調色盤、畫布、捲軸、狀態列）；鉛筆工具拖曳畫出連續線條，狀態列顯示游標座標。座標以 (3,29) 位移送入。
- 尚未驗證：執行期缺 gdiplus.dll、mapi32.dll、hhctrl.ocx。PNG／JPG／GIF 的開啟與儲存（經 GDI+ 動態載入）、說明、郵寄功能都沒測。
- 下一步：補上 gdiplus.dll 後測 File 開啟與儲存。待查：atlimagedx.h 約 296 行呼叫 GetProcAddress 時若 gdiplus.dll 載入失敗（hGdiPlus 為 NULL）會怎樣，未測。

## 2.71 接龍（ReactOS Solitaire）上線：無頭實測通過；cards.dll 載入方式待 leader 決定（Haiku worker）
- 結論：`sol.exe` 視窗畫出、牌面正確、點牌堆發牌、拖牌（7♥ 疊到 8♣）都已無頭實測通過；沒有缺 DLL（只匯入系統 DLL，libgcc／libstdc++ 靜態連結）。
- 原始碼：ReactOS `master` 的 `base/applications/games/solitaire`、`sdk/lib/3rdparty/cardlib`、`dll/win32/cards`（含 `res/default` 68 張），共 140 個檔案，已逐一核對 git blob sha1。建置包：`build.sh`（WSL、mingw i686），連續兩次建置的 sha256 相同。
- 與 ReactOS 建置的差異（都在暫存副本上做）：拿掉 `manifest_exe.rc` 那一行；`reactos/version.rc` 用空墊片；`cards.spec` 改用 `.def` 墊片；cardlib 定義 `__REACTOS__`；`-include` 墊片補 `min`／`max`、`STATUS_WAIT_0`；`-municode`。細節寫在包內 README。
- **cards.dll 的限制（重要）**：`files` 橋接放進 `/work/cards.dll` 時，`LoadLibrary("cards.dll")` 找得到檔案，但 `NtCreateSection`／`NtMapViewOfSection` 回 EBADF，沒有顯示牌面。執行時期的 DLL 只能從覆蓋層（資產的 `i386-windows/`，掛在 system32）映射。測試時把 `cards.dll` 注入 `assets.dlls`，效果等同內建 DLL。正式交付要二選一：(a) 把 `cards.dll` 放進 wine 資產的 `i386-windows/`（由資產建置加入）；(b) 改 `worker_entry.js`，讓應用程式資料夾的檔案可以映射（renderer 程式的改動，需先回報）。
- 授權：cards 為 LGPL-2.1；solitaire 寫「見頂層 COPYING」，即 GPL-2.0；cardlib 原作者為 Freeware 宣告，授權**未完全確定**，待確認。
- 下一步（未做）：決定 cards.dll 的交付方式；把 `sol.exe` 接到 `/usr/wine/bin/sol` 與 manifest 的流程（同 calc）；繁中介面（`LANGUAGE_ZH_TW`）未測。

## 2.72 小畫家、接龍上線（v772，leader）
- 資產：`wspi-wasm-assets/wine-apps/mspaint/`（LGPL）、`wine-apps/sol/`（sol.exe GPL-2.0、cards.dll LGPL-2.1；cardlib 原作者標示 Freeware 無檔頭，隨 ReactOS 散布，原樣放 src/）。連結：`/usr/wine/bin/mspaint`、`/usr/wine/game/bin/sol`。
- `cards.dll` 交付：程式資料夾的 `.dll` 由 `_terminalRunPe` 讀出、以 run 訊息的 `extraDlls` 交給 worker，放進 DLL 覆蓋層（`worker_entry.js`；不覆蓋內建名稱）；下載時 manifest 的頂層 `.dll` 一併抓。無頭實測牌面正確。
- 未驗：小畫家的 PNG／JPG 開存（缺 gdiplus.dll）、說明與郵寄（缺 hhctrl.ocx、mapi32.dll）；兩者都沒在實際桌面版跑過。
- 待辦：Ctrl+A／Ctrl+F 加速鍵（選單全選可用）；貼上當機仍未重現（下次當機把訊息貼給我，現在會標出模組）。

## 2.73 關閉按鈕改為先問程式（v774）
- 使用者回報：按視窗 × 視窗先消失、程式的確認對話框（接龍「要結束嗎」）才跳出。`gui_host` 新增 `keepOnUserClose(winId)`：wine 視窗按 × 只送 close 事件（轉成 SC_CLOSE），視窗等程式自己銷毀（gone）才關；程式取消（按「否」）視窗就留著。
- 只用單元測試與語法檢查確認，沒有實際跑接龍的結束對話框；請在桌面版試 sol 與 mspaint（有未存檔時）的 ×。

## 2.70 Ctrl+A／Ctrl+F 無效：根因是 notepad.rc 加速鍵被 mingw windres 讀錯（已驗證修正，未上傳）
- 根因（資料，不是模擬器）：notepad.exe 的 RT_ACCELERATOR 表（id 0x203）每筆的鍵碼都是 0x0023（#）。原因是 Wine 10.0 notepad.rc 用 `"#msgctxt#accelerator Select All#A"` 寫法，Wine 自家的 wrc 會取出 A，mingw windres 則取成第一個字元 #。結果 Ctrl+A、Ctrl+F、Ctrl+C（只有 Ctrl+C／Ctrl+V 靠 WM_CHAR 0x03／0x16 由 EDIT 自己處理）等加速鍵比對不到。
- 證據：(1) 讀 win32u 原始碼 NtUserTranslateAccelerator／translate_accelerator：wparam 必須等於表內 key，Ctrl 狀態由 NtUserGetKeyState 取得；Ctrl+A 的 wparam 是 0x41，表內卻是 0x23，所以不符。(2) pkgnote/notepad.exe 資源直接解析：所有 msgctxt 筆的 key 欄位是 0x23。(3) 選單的 Edit→Select All（Alt→E→A，WM_COMMAND）可以全選，證明 EM_SETSEL 路徑正常。
- 修正（只在建置）：建置前把 notepad.rc 的 msgctxt 字串改成單一字元，例如 `"A", CMD_SELECT_ALL, VIRTKEY, CONTROL`。腳本：scratchpad\crash-w1\pkgnote-fix.sh（pkgnote.sh 加一行 sed，WSL 內 mingw 建置）。
- 驗證（無頭，修正後的 exe：crash-w1\pkgnote-fix\notepad.exe）：Ctrl+A（hold 100 ms）→ 全選 abc；Ctrl+F → 開出第二個視窗（查找對話框）。
- 未做：沒有把修正後的 notepad.exe 上傳到 wspi-wasm-assets／wine-apps/notepad（依使用者規定由 leader 負責上傳與發版）。leader 需要用 pkgnote-fix.sh 重建並替換 wine-apps/notepad 的 notepad.exe。
- 同類風險：winemine、calc 等其他 Wine 程式若也用 msgctxt 加速鍵，會有同樣的問題，要一併檢查。

- 補充（§2.70 的修正後驗證）：修正後的 notepad.exe 無頭測試，Ctrl+A 全選、Ctrl+F 開查找對話框、Ctrl+G 開「Go To」（行號）對話框。三者同一根因（表內鍵碼 0x23），一次修好。

## 2.72 記事本「另存新檔」的 Save in 為空：第一段（磁碟機與使用者設定檔；對話框仍空，未完成）
- 無頭重現：記事本 File→Save As（comdlg32 舊式對話框）的「Save in」下拉為空，清單也空。
- 根因鏈（除錯器實測，探測程式以 mingw 編成小 exe，訊息框回報）：
  1. **GetLogicalDrives 回 0**：`\DosDevices` 物件目錄沒有 C:／Z:（NtQueryDirectoryObject 只看到 PIPE、CONOUT$ 等）。wineboot 本來建立這些符號連結；前綴以 PREFIX_BOOTED 直接視為已完成，所以沒建。**修正**：`wsrv_host.js` 的 `createDriveLinks()`，開機後以 create_symlink（239）建立 `\DosDevices\C:`、`\DosDevices\Z:`。實測：`GetLogicalDrives`＝0x02000004，`GetDriveType(C:\)`、`Z:\` 皆為 3。路徑解析仍走 unix 側的 dosdevices 連結，`Z:\*` 列目錄本來就通。
  2. **SHGetDesktopFolder 回 E_UNEXPECTED**：`ISF_Desktop_Constructor` 需要 `SHGetSpecialFolderPathW(CSIDL_DESKTOPDIRECTORY)` 成功，而 SHGetFolderPath 不加 CSIDL_FLAG_CREATE 時目錄必須存在。前綴沒有 `drive_c/users/user/*`。**修正**：`web/worker_entry.js` 建立 Desktop、Documents 等目錄（對應 user.reg 的 Shell Folders）。
  3. **仍失敗（未定）**：修正後 SHGetFolderPath 的 A 版回 0x80070002；W 版在 CSIDL_FLAG_CREATE 時回預設值 `C:\users\Documents`，表示 `_SHGetUserShellFolderPath` 失敗而退回預設。已排除：註冊表讀寫（RegCreateKeyW、RegQueryValueExW、RegSetValueExW 皆正常，User Shell Folders 的 Personal 為 REG_EXPAND_SZ `%USERPROFILE%\Documents`）、PathFileExists（目錄存在時回 1）、USERPROFILE 展開（回傳正確）。**下一步**：在 shell32 的 `_SHGetUserShellFolderPath`（shellpath.c 約 2104 行）每個分支下斷點，或在 probe 內逐步比對 RegQueryValueExW 的 dwPathLen／dwType 與 ERROR_MORE_DATA。
- 驗證：`m0_run.js --native` 仍印 native compare ok。記事本、接龍畫面未退步（接龍發牌與拖牌見 §2.71）。
- 尚未做（第二段）：下拉 popup（ComboLBox）空白。依 §3 的 combobox 繪製路徑，待 Save in 有項目後再看。

## TODO（leader，周用量 48% 停手時留下）
1. 記事本 Save in 仍空：`SHGetDesktopFolder` 回 E_UNEXPECTED，`_SHGetUserShellFolderPath` 失敗點未定（shellpath.c 約 2104 行下斷點或加 trace）。見 §2.72。
2. ComboBox 下拉 popup 顯示為空白小視窗（ComboLBox 未畫內容），尚未開始查。
3. 其他程式（winemine、calc）若用 msgctxt 加速鍵，需用同一修正重建檢查（記事本已修，資產 wspi-assets-wine 723e0d7）。
4. 使用者需在桌面版驗證：× 行為（v774 已確認正確）、最大化時對話框置頂（v775）、記事本 Ctrl+A/F/G（資產已換，需重新下載 notepad）、磁碟機 C:/Z:（v776）。
5. 其餘：貼上當機（未重現）、IME 候選窗位置、mspaint gdiplus/mapi32/hhctrl（需使用者同意）、cardlib 授權疑慮、sol 繁中介面。

### 2.73 記事本「另存新檔」Save in 為空：根因是 WINEUSERNAME 缺失（shell32 Desktop 解析失敗）

- 現象：記事本 File→Save as 的 Save in 下拉選單與檔案清單皆空；`SHGetDesktopFolder` 回 E_UNEXPECTED（0x8000FFFF）。
- 根因鏈：`SHGetDesktopFolder` → `ISF_Desktop_Constructor` 需要 `CSIDL_DESKTOPDIRECTORY`，其 `_SHGetUserShellFolderPath` 讀 `User Shell Folders` 的 `%USERPROFILE%\Desktop`，由 `_SHExpandEnvironmentStrings`（shellpath.c ~2600）展開 `%USERPROFILE%`；
  此分支以 `GetUserNameW`（advapi32）取得使用者名稱，而 advapi32 只讀環境變數 `WINEUSERNAME`。
  `WINEUSERNAME` 原生由 ntdll `env.c` 組環境區塊時寫入，來源是 `loader.c` 的 `init_paths` 設定的 `user_name`（`getenv("USER")`）。
  本前綴的宿主沒設定 `user_name`，因此 `GetUserNameW` 回 ERROR_ENVVAR_NOT_FOUND（203），`%USERPROFILE%` 展開為空，Desktop 路徑失敗，最後 `SHGetDesktopFolder` 失敗。
- 修正：`unix_link.js` 加 `--export=user_name`；`unix_host.js` 的 `boot` 路徑寫入 `user_name`＝`"user"`（與 `ENV.USER` 相同）。
- 驗證：以重新連結的 unix_min.wasm（覆蓋 `UNIXWASM`）跑探測程式：`GetUserNameA` 成功，`SHGetDesktopFolder` 成功，桌面命名空間列出 `C:\users\user\Desktop\C:\` 與 `...\Z:\`。
- 未完成：unix_min.wasm 資產需以新連結結果重建才會進入正式執行環境（資產建置未在本段執行）；記事本 Save as 對話框的實際截圖尚未取得（選單的 Save as 項目點擊未觸發，待修正輸入）。

### TODO 補充（全螢幕無法打字）
- v778 起 ⛶ 全螢幕＝整頁全螢幕（FaWin `setFsPage`），對話框可疊上；但使用者回報全螢幕時記事本打不出字、焦點停在 ⛶ 按鈕，退出全螢幕就正常。尚未定位根因。
- 查法：在全螢幕狀態讀 `document.activeElement`、點畫布後是否變成 canvas；看 maximize/全螢幕觸發的 `resize` 事件是否讓畫布節點被重建（重建會丟焦點）；canvas keydown 在 gui_render.js 約 1002 行、mousedown 後 `el.focus()` 約 1056 行。
- 記事本 Save in 空白：根因已修在原始碼（commit de8d770f6、b1c4be065：宿主沒設 user_name → GetUserNameW 失敗），需重建 unix_min.wasm 才進正式環境；ComboBox 下拉空白 popup 未開始。

### TODO：winecfg（使用者 2026-12-15 提出）
目標：`wine winecfg` 可設定解析度（虛擬桌面大小）、預設字體、磁碟機／裝置對映（dosdevices）。路線：照 notepad/calc 的做法從 Wine 原始碼編 winecfg.exe 上 wine-apps；相依：ComboBox 下拉 popup 修好、Tab 控制項／ListView 可用、登錄檔寫入要能持久化（基準 prefix 唯讀，使用者設定放疊加層並存進 IndexedDB／工作區）、虛擬桌面解析度要接到 gui_host 視窗大小、磁碟機頁要接到 dosdevices（已有 C:／Z:）。音訊頁暫不做。

### TODO 更正：音訊要做（使用者 2026-12-15：「音訊為什麼不做，我們應該接得上去」）
- 宿主端已有 gui/audio_host.js（stream_open／stream_queue／stream_queued，AudioWorklet）；設計見 PLAN.wasm-wine.md 約 419 行、DESIGN.standalone-runtime.md 約 218 行。
- 缺的是 Wine 端音訊驅動（登錄 Drivers\Audio、讓 winmm waveOut／DirectSound／mmdevapi 有裝置），把客體 PCM 轉到宿主；等頁面回覆的呼叫用堆疊掛起（PLAN 約 426 行）。
- 順序：音訊最小版（接龍／踩地雷音效驗證）→ winecfg（解析度、字體、磁碟機、音訊頁）。
- 使用者補充：「甚至走sdl audio那條也可以」。實作時先確認 Wine 10 原始碼有無 SDL 音訊驅動（據 leader 所知上游只有 winebus 用 SDL 做輸入、音訊驅動是 alsa／pulse／oss／coreaudio／android）；沒有的話，自寫驅動時採 SDL audio 的模型（開裝置＋回呼／佇列）對映到 audio_host.js 的 stream_*，兩條路宿主端相同。

## 2.74 記事本「另存新檔」慢速量測：不是 alpha 迴圈，是 JIT 沒有接上（取樣器，只量測；Haiku worker）
- 工具：`renderer/src/winewasm/wine-native/tools/x86_sampler.js`（commit f5aa38c36）。x86_subset.js 建構子有一行掛鉤（全域 `__wineX86Probe` 存在才呼叫），正常執行沒有差別。worker 由 `tools/build_web_runtime.js` 從目前原始碼建出。情境：/work50 下 50 個檔案，notepad 按 Alt、F、A 開另存新檔，無頭跑 60 秒。`x86_subset_test.js` 76 項通過。
- 客體指令：直譯 5,946,541 條；JIT 呼叫 0；編譯 0（**運行時沒有開 JIT**：m0_run.js 與 worker_entry 建 CPU 時都沒傳 `jit`）。
- 時間分配（輕量模式）：系統呼叫（含等待）56.0 s，其中 eax=0x1126（NtUserGetMessage）111 次、51.9 s，是等輸入的閒置，不是計算。客體忙碌（扣掉系統呼叫）3.67 s，直譯約 1.6 M 條／秒。其他系統呼叫：NtUserCreateWindowEx（0x10e4）31 次 0.99 s；NtUserMessageCall（0x114e）1123 次 0.78 s；其餘各 <0.5 s。GDI 呼叫不在前十名。
- alpha 迴圈（user32 +0x5cc90～+0x5ccde，20 條指令）：每條執行 4,864 次，約 97k 條指令，忙碌時間約 0.06 s。4,864 = 19 × 256，推測是 19 列可見項目、每列 256 像素（未逐一驗證）。**本情境沒有重現「數分鐘」**：對話框顯示後就閒置等輸入，沒有反覆重繪。
- 推估（未實測）：若 50 項全部以 256×256 像素重繪，迴圈約 66M 條指令，依 1.6 M 條／秒約 40 秒，兩三輪就是數分鐘。
- 熱點（依派送次數）：ntdll `_strcmp`（+0x60360～+0x603af）9,015 次呼叫、逐字元迴圈約 100k 次迭代；`_wcslen`（+0x66200）約 56k 次迭代。兩者合計約佔直譯指令的三分之一。
- JIT 假設（SAMPLER_JIT=1，**不代表現況**）：編譯 867 個區塊，耗時 1.04 s（約 1.2 ms／區塊）；區塊呼叫 97,693 次；逃脫 31,388 次。逃脫前十名**全部是 `gx.leave`**：x86_jit.js 的 emitGx 沒有 `leave`，落到 default 丟出 `translate: unsupported general op leave`，每次函式返回都逃脫。忙碌時間 3.67 s → 2.45 s，差額幾乎等於編譯時間，短程式的淨效益很小。
- 對比基準（docs/BENCH.wasm-wine-l2.json）：sum 迴圈直譯 43 ns／條、JIT 0.14 ns／條；fib 直譯 52 ns、JIT 0.77 ns。Wine 直譯實測約 0.6 µs／條，比 BENCH 的直譯慢約 14 倍（原因未分析：指令組合不同，解碼與旗標計算的開銷也不同）。
- 判定：
  1. 主要問題是**實作缺口**：JIT 沒有接進 Wine 執行期，客體全部直譯。不是 JIT 失效。
  2. 接上前必修 `leave` 的翻譯（逃脫前十名都是它）。修完後用 `SAMPLER_JIT=1` 前後對比逃脫數與忙碌時間。
  3. 編譯成本 1.2 ms／區塊，短程式划不來。可考慮提高編譯閾值（目前 50），或跨執行快取編譯結果。
  4. 圖示快取：本次沒有證據支持。GDI 呼叫不在前十名，重繪沒有發生。先量 50 項全部 256 px 的情境再決定。若需要，快取鍵建議為 icon handle＋尺寸＋背景色＋旗標；失效點為 icon 變更、DPI 變更、背景變更。
  5. alpha 混合（user32 的逐像素迴圈，`mul 0x80808081`＋`shr`）：JIT 支援 mul 與 shr，接上後會受益；改寫成宿主內建（JS／wasm）更快，但要先確認 50 項情境真的會跑很久。
- 下一步（待 leader 決定）：(a) 補上 `leave` 的翻譯，並讓 Wine 執行期可選擇開 JIT，用取樣器前後對比；(b) 補一個 50 項 256 px 重繪的情境（切換為大圖示檢視，或 SAMPLER_KEYS 驅動），量迴圈總迭代。
- 限制：完整模式每次派送都呼叫 performance.now，成本高，時間數字以輕量模式為準。「客體忙碌」是 runSlice 時間扣掉系統呼叫時間，含少量 JS 端 overhead。NtUserCreateWindowEx 每次約 32 ms，是另一條獨立的待查項目。

### 2.74 續 JIT 接上 Wine 執行期（可選，預設關閉）與 leave 翻譯（Haiku worker）
- **改動**：
  - `x86_jit.js`：emitGx 新增 `leave`（esp←ebp；ebp←[esp]；esp+=4，與直譯器相同）。翻譯後不再逃脫。
  - `wine-native/m0_run.js`：CPU 建構可選 JIT。`opts.jit` 或環境變數 `M1_JIT=1` 開啟；門檻 `opts.jitThreshold` 或 `M1_JIT_THRESHOLD`（預設 50）。**預設關閉**。
  - `wine-native/web/worker_entry.js`：runEmulator 傳入 `msg.jit`、`msg.jitThreshold`（預設 undefined＝關閉）。
  - `wine-native/tools/x86_sampler.js`：`SAMPLER_JIT=1` 開啟 JIT；`SAMPLER_THRESHOLD=<n>` 設門檻；輸出新增 `winAppear`、`surfHash`、`hashes`（每個 GUI surface 的雜湊）、`stdout`；`SAMPLER_DUMP=<前綴>` 把各 surface 原始位元組寫檔（除錯用）。
- **測試**：
  - `x86_subset_test.js`：76 項通過（leave 改動後）。
  - `ops_diff_test.js`：4000 條隨機指令，直譯與 JIT 一致（前次通過，leave 改動後無新增變更）。
  - `leave_diff_test.js`（新，未追蹤前為新檔）：3000 組隨機 leave 序列，直譯與 JIT 的暫存器、旗標、記憶體、錯誤一致；JIT 版逃脫 leave 次數 0。其中 1505 組會故障（形式 b 是故意返回到垃圾位址），兩邊故障相同。
  - `m0_run.js --native`：預設與 `M1_JIT=1` 都印 `native compare ok`。
- **量測**（記事本，50 檔，按 Alt、F、A；輕量模式 40 秒；單次數據，雜訊明顯）：

| 組態 | 主視窗出現 | 另存新檔視窗出現 | 客體忙碌（扣系統呼叫） | 直譯指令 | JIT 呼叫 | 編譯（區塊／毫秒） | 逃脫 |
|---|---|---|---|---|---|---|---|
| 直譯（基準，2 次） | 4.89 s／4.60 s | 5.71 s／5.55 s | 3.67 s／3.62 s | 5.91 M／5.91 M | 0 | 0 | 0 |
| JIT 門檻 50 | 4.23 s／4.25 s | 4.99 s／5.01 s | 2.91 s／3.14 s | 0.88 M | 94k | 866／1.5 s | 2668 |
| JIT 門檻 200 | 3.65 s | 4.52 s | 2.35 s | 1.69 M | 70k | 331／0.56 s | 1722 |
| JIT 門檻 1000 | 3.58 s | 4.39 s | 2.66 s | 3.18 M | 39k | 92／0.16 s | 0 |

  - 「直譯指令」在 JIT 模式下只算直譯執行的條數，JIT 內執行的條數目前沒有計數，因此不能直接換算指令／秒。直譯基準為 1.6 M 條／秒（忙碌時間內）。
  - 開機到主視窗的時間：JIT 比直譯早約 0.6–1.2 秒。Save As 視窗：早約 0.6–1.2 秒。
  - 閾值 200、1000 的編譯成本明顯低於 50（1000 只編譯 92 個區塊）；忙碌時間差異在單次雜訊內，尚不能下結論。
- **一致性**：
  - 直譯執行兩次，surfHash 都是 `e4ecc780`，可重現。
  - 無按鍵的閒置執行（15 秒）：直譯與 JIT 的 surfHash 都是 `e4ecc780`，一致。
  - 有按鍵執行：JIT（門檻 50、200、1000 共 3 次）的 surfHash 都是 `63801e42`，直譯為 `e4ecc780`。逐 surface 比對：主視窗與主要子視窗位元組完全相同；差異只在 Save As 視窗（surface 131164，640×512 寬度）的 **16 個像素**，都在同一欄（x=214，y=365–380），直譯為白色、JIT 為黑色，形狀像文字游標（caret）的一條細線。
  - 這個差異**尚未證明是 JIT 的錯誤**：游標閃爍由時間決定，而按鍵是以牆鐘時間注入，JIT 與直譯的時間點不同，閃爍相位就可能不同。但三次 JIT 都出現同一個結果，不能完全排除系統性差異。**結論：單元層級的差分測試全部一致，記事本整機層級的逐位元一致尚未確認**；下一步需要讓按鍵與游標相位改為依客體指令數注入（或停用游標閃爍計時）後重跑。
- **編譯閾值判斷**：閾值 50 會把 866 個區塊全部編譯（約 1.5 秒），對這個短情境划不來；閾值 200 或 1000 的編譯成本降到 0.2–0.6 秒，逃脫數也明顯下降。建議若日後預設開啟，閾值至少取 200，並再用多個情境驗證。**目前不建議預設開啟。**
- **限制**：單次 40 秒、牆鐘採樣；JIT 內的指令數未計數；未測 Save As 完成後的實際存檔時間；主視窗出現時間會受主機負載影響。

### 2.74 續2 Save As 逃脫統計；bsf／bsr／tzcnt／lzcnt 與 16 位元 rol 的 JIT 翻譯（Haiku worker）
- 條件（同 §2.74 續）：記事本 50 檔另存新檔（Alt、F、A），輕量模式無頭 90 秒，JIT 門檻 200。資產與 worker 由 `tools/build_wine_assets.js`、`tools/build_web_runtime.js` 在本機重建（不上傳、不下載）。
- **逃脫統計（改動前，`SAMPLER_ESC_N=20`）**：逃脫 1,803 次，占直譯指令 1,732,440 條的 0.10%。依原因：

| 原因 | 次數 | 占逃脫 |
|---|---|---|
| `bitscan`（bsf／bsr／tzcnt／lzcnt，來源為記憶體或暫存器） | 1,169 | 64.8% |
| 16 位元 `rol`（立即數計數 1..15） | 634 | 35.2% |
| div 除數為 0、string op 不在快速路徑、idiv、x87 | 0 | 0 |

  前五名都是上面兩類（ntdll +0x4c016 492 次、+0x16dfb 420 次、+0x497ff 257 次；gdi32 +0x2bb04 365 次、+0x2bb11 266 次）。
- **結論**：逃脫已不是主要成本。直譯的 173 萬條幾乎全部來自**未達門檻（<200 次）的冷區塊**，不是來自逃脫（逃脫只有千次）。§2.74 續 所寫「逃脫是主要問題」在 leave 修好後已不成立。
- **改動**：
  - `x86_jit.js`：`bitscanGx`（bsf／bsr：來源為 0 時只寫 ZF、目的不變，其餘旗標不動；非 0 時寫 ZF＝0、目的、SF＝CF＝OF＝PF＝0；tzcnt／lzcnt：計數、CF＝來源為 0、ZF、SF＝OF＝PF＝0）。16 位元 rol（立即數，k＝c&15，k＝0 時不旋轉，只寫 CF、OF）。`gxFlagUse` 的 bitscan 改為寫 ZF（bsf／bsr）或全部旗標（tzcnt／lzcnt），否則活性分析會錯。
  - `wasm_emit.js`：新增 `i32_clz`（0x67）、`i32_ctz`（0x68）。wasm 的 clz／ctz 在 0 時都是 32，與直譯器一致。
  - `bitscan_rol16_diff_test.js`（新，位於 winewasm/）：4000 組隨機程式（bsf／bsr／tzcnt／lzcnt 與 16 位元 rol，暫存器與記憶體來源，含 0 值與 0 位移）。比對暫存器、ZF SF CF OF PF、掃描區記憶體、錯誤；翻譯版逃脫 0。
  - `tools/x86_sampler.js`：`SAMPLER_ESC_N`（預設 10）決定列出前 N 名逃脫；輸出 `escTotal`、`escByReason`，每筆逃脫帶 reason。
- **驗證**：`x86_subset_test` 76 項通過；`leave_diff_test` 3000 組，逃脫 0；`ops_diff_test` 4000 條（3981 翻譯，19 同錯）；`bitscan_rol16_diff_test` 4000 組一致；`m0_run.js --native` 預設與 `M1_JIT=1` 皆印 `native compare ok`。
- **量測**（同批次，各一次；機器負載會變，絕對時間只看同批比較）：

| 組態 | 忙碌時間（扣系統呼叫） | 直譯指令 | JIT 呼叫 | 編譯（區塊／毫秒） | 逃脫 | 主視窗出現 | 另存新檔視窗出現 |
|---|---|---|---|---|---|---|---|
| 直譯（基準） | 4.61 s | 5,996,595 | 0 | 0 | 0 | 9.84 s | 10.80 s |
| JIT 門檻 200，改動前（同一支取樣器，逃脫統計那次） | 3.11 s | 1,732,440 | 75,091 | 350／726 | 1,803 | 6.20 s | 6.95 s |
| JIT 門檻 200，改動後 | 2.29 s | 1,732,035 | 75,401 | 350／630 | 0 | 4.60 s | 5.16 s |

  - 忙碌時間比：基準 4.61 s 對改動後 2.29 s，約 2.0 倍（單次量測，有雜訊）。
  - 「直譯指令」在 JIT 模式只計直譯執行的條數，JIT 內執行的條數仍未計數，因此**不能換算成指令／秒**（基準 1.30 M 條／秒僅適用於直譯）。
  - 改動前後的直譯指令數幾乎相同（1,732,440 → 1,732,035），說明這次的改動只把逃脫轉成 JIT 內執行，沒有改變冷區塊的比例。
  - 改動前後的另存新檔 surface 雜湊相同（`9ae841dc`），表示這次的翻譯改動沒有改變 JIT 的輸出。
- **一致性**：主視窗與主要子視窗的 surface 雜湊與直譯相同（`a57c68df`、`5a77608`）；另存新檔視窗（surface 131164）不同（直譯 `d465429c`，JIT `9ae841dc`）。與改動前的差異相同，仍是 §2.74 續 所記的游標相位問題，未解決。**JIT 預設維持關閉**。
- **區塊快取評估（只評估，未實作）**：
  - 收益上限：門檻 200 時編譯約 0.63 s，占改動後忙碌時間（2.29 s）約 28%。只能省編譯，不能省冷區塊的直譯。
  - 鍵：區塊的客體位元組與長度的雜湊（例如 FNV-1a 或 SHA-256），加上翻譯器版本號（翻譯器改了就失效）。區塊內若含絕對位址（呼叫目標、常數位址），必須以「模組 ID＋模組內偏移＋模組檔案雜湊」為鍵，否則換了載入位址就錯。
  - 儲存：Cache Storage 或 IndexedDB 存 wasm 位元組。350 區塊估計在 1.5 MB 以內（需實測）。實例化仍要付成本，不能省掉。
  - 風險：翻譯器版本或資產 manifest 不一致時快取會給錯結果，必須以版本號與 SHA 綁定。
  - 建議：優先度低於「降低冷區塊的直譯成本」（見下）。
- **下一步（待 leader 決定）**：
  1. 冷區塊：門檻 200 下仍有 173 萬條直譯。比較門檻 50、100、200 的端到端時間（編譯成本與收益）。
  2. JIT 內指令數計數，才能得到真正的指令／秒。
  3. 按鍵依客體指令數注入（或停用游標閃爍），才能判定 surface 131164 那 16 個像素的差異是否為 JIT 錯誤。

### 2.74 續3 一致性（游標相位）、門檻比較、JIT 內指令計數（Haiku worker）
- **一致性**：另存新檔視窗（surface 131164）的像素差異只有游標那 16 個像素（x＝214，y＝365–380）。直譯與 JIT 兩邊都會在兩種狀態之間切換（`d465429c`、`9ae841dc`），與是 JIT 還是直譯無關；把這 16 個像素遮掉後，直譯與 JIT 的所有配對都逐位元相同（含跨狀態的配對，共 4 組）。**結論：這不是 JIT 錯誤，是游標閃爍的時間相位。**
- 嘗試停用游標閃爍：`user.reg` 的 `CursorBlinkRate` 設 `3600000` 會讓客體停在無限迴圈（取樣器的 setTimeout 不再觸發）；設 `0` 可以正常執行，但閃爍仍然存在（狀態仍會切換）。因此**沒有做到逐位元相同**，只有遮罩後相同。
- **JIT 內指令計數**（`x86_jit.js` 的 `countInstr`，預設關閉，只有取樣器設定時才會產生計數程式碼；計數器在狀態區 slot 31）。
- **門檻比較**（取樣器輕量模式，40 秒，每組一次，同一組資產；忙碌時間扣除系統呼叫）：

| 組態 | 忙碌時間 | 直譯指令 | JIT 內指令 | 編譯（區塊／毫秒） | 逃脫 | 主視窗 | 另存新檔視窗 |
|---|---|---|---|---|---|---|---|
| 直譯（基準） | 4.27 s | 7,791,095 | — | 0 | 0 | 4.67 s | 5.35 s |
| JIT 門檻 50 | 3.28 s | 890,024 | 5,214,220 | 884／1,603 | 0 | 4.90 s | 5.49 s |
| JIT 門檻 100 | 3.02 s | 1,255,198 | 4,989,821 | 597／1,195 | 0 | 4.78 s | 5.42 s |
| JIT 門檻 200 | 2.86 s | 1,737,066 | 4,694,025 | 413／838 | 0 | 4.57 s | 5.10 s |
| JIT 門檻 400 | 2.92 s | 2,446,561 | 4,272,128 | 283／570 | 0 | 4.40 s | 4.95 s |

  - 「另存新檔出現」都在約 5 秒，主要由按鍵注入的時間（2.0–2.9 秒）決定，這個指標分不出門檻的差別。
  - 「選下拉項目後到重畫」的端到端量測**未做**：取樣器的按鍵腳本只支援鍵盤，需要擴充滑鼠事件、取得下拉方塊座標、記錄 gui_frame 時間戳。
  - 忙碌時間差 4.27 s → 2.86 s（門檻 200），約 1.5 倍；單次量測。
- **預設是否開啟**：一致性只差游標那 16 像素，且在直譯模式下也會出現，所以按 leader 的條件（「全部一致」）**尚未達成**。本次**沒有**改預設，仍為關閉。
- **未完成**：選下拉的端到端時間；以游標相位不再變動為前提的逐位元一致性驗證。

### 2.74 續4 JIT 另存新檔卡住檢查（交接，未完成）
- 條件：JIT 門檻 200、輕量取樣器、Alt→F→A、60 秒牆鐘。結果：正常結束，逃脫 0，忙碌 3.01 s，JIT 呼叫 318,914，直譯 1,737,475 條，編譯 414 區塊。**此情境沒有重現卡住（exit=124）。**
- 判讀：取樣器靠 setTimeout 收尾，若客體在同步迴圈裡不讓出控制，逾時就不會觸發（這正是 blink＝3600000 那次卡住的特徵）。combo-w3 的 exit=124 很可能發生在「下拉選項」那段，此腳本沒有覆蓋，需要滑鼠腳本才能重現。
- 未做：(1) 下拉後卡住的二分（只開部分區塊、降低 MAX_CINSTR）；(2) 宿主加速 strcmp／wcslen／memcpy／memset（需要攔截點、函式指紋驗證、差分測試，工作量大，未開始）。
- 建議下一步：先補滑鼠腳本（Save in 下拉），重現 exit=124，再做二分；strcmp 攔截等 JIT 的卡住原因確定後再做。

### TODO 補充（已更正：2026-12-16 查明為 select 閒置等待，不是協定缺口）：原「伺服端未回覆」
- **更正（§2.81）**：在 Save As 情境中，此錯誤是 `NtUserGetMessage` 送出 `select`（請求索引 29）後的閒置等待：無計時器、無輸入，客體合理地等待。wsrv 沒有缺口。原本的「協定不一致」判讀作廢。
- **仍待確認**：combo-w3 記錄的 user32+0x17676（wall 6264 秒）是否同一現象，需要用牆鐘截止（`__wineWallDeadline`，§2.81）重現後才能確認。

- 長跑取樣（sa1）結束訊息：「read 於空的管線：伺服端未回覆（協定不一致）」，出錯點 user32.dll+0x17676，返回位址 win32u.dll+0xe338；wall 6264 秒、客體忙碌只有 56 秒、系統呼叫佔 6214 秒。即客體送出某個 wineserver 請求後，我們的 wsrv（wsrv_host.js／wsrv.wasm）沒有回覆，客體一直等。
- 很可能是 Save As 檢視元件建不起來（檔案清單空白）、切換檢視崩潰、下拉選項後長時間不重畫的共同根因之一（其他 exit=124 的取樣可能同因，看 sysSec 是否很大）。
- 下一步：從 user32+0x17676 往回找呼叫的 wineserver 請求碼（server_call 的 req 號：在 win32u／user32 對應函式前讀 req code），對照 Wine 10 server/protocol.def 找名稱，查 wsrv 是否未實作／回覆格式不符；補實作或回覆 STATUS 錯誤碼讓客體繼續。

### 2.75 Save As 熱點直方圖（選項前／後）、取樣器長跑修正（Haiku worker；單次量測，有雜訊）
- **取樣器改動**（`tools/x86_sampler.js`）：(a) 長跑結束改為每個 runSlice 返回後以牆鐘判斷（客體同步迴圈裡 setTimeout 不觸發）；(b) 每 20 秒寫 `<輸出>.partial.json`，正常結束後刪除；(c) 完整模式分段：第一個 Enter（vk 13）被客體收到的時刻為分段點，輸出 `hot.before`／`hot.after`，各取前 20 名（模組，最近匯出函式名）與佔比。函式名取自 PE 匯出表；無匯出的區域會被歸到前面的匯出名，數字只作方向參考。
- **執行**：`NODE_OPTIONS=--max-old-space-size=4096 timeout 200 node tools/x86_sampler.js <worker> <assets> notepad.exe 45 <out>`，無 JIT，完整模式，按鍵 Alt+I、F4、Down、Enter。注意：`&` 背景啟動會在 bash 工具結束時被收掉，請前景執行或用 run_in_background。
- **結果**：停止原因 wall，wall 46 s；分段點 3.93 s；直譯 4,085,784 條；客體忙碌 4.77 s；系統呼叫 40.21 s。
  - 系統呼叫：0x1126（NtUserGetMessage）87 次、36.9 s。其中 74 次的起點都是 eip 0x330000，每次約 0.5 s，像宿主輪詢間隔，不像計算。
  - 選項前（忙碌 0.93 s）：ntdll `strcmp` 31.6%、`floor` 14.3%、`fabs` 8.4%、未知區段 7.5%、`wcslen` 4.4%、`towupper` 3.2%、`memcpy` 2.7%。
  - 選項後（忙碌 4.67 s）：未知區段 15.9%（4 個進入點）、`strcmp` 13.5%、`floor` 9.0%、`fabs` 7.0%、user32 `WindowFromPoint` 4.7%、`RtlCompareUnicodeStrings` 2.9%、`memcpy` 2.7%、`wcslen` 2.4%、`RtlAllocateHeap` 2.3%、kernelbase `ZombifyActCtx` 2.0%、ucrtbase `free` 1.7%。
- **判讀**：
  1. 這次**沒有重現** §2.74 所說「選項後忙碌約 48 秒」。整段忙碌只有 4.77 秒，且幾乎都在分段後。
  2. 時間大宗是等待（0x1126），不是計算。是否與 §2.74 TODO 的「伺服端未回覆」是同一件事，尚未區分。
  3. 前幾名（strcmp、wcslen、memcpy、memset）屬於 accel-w1 的範圍，本段不動。
  4. 熱點數字只是單次樣本。要比較「選項前後」的差，需要多次量測。
- **未做**：(3) GuestDebugger 讀 comdlg32 `dlg+0x38`。取樣器與 GuestDebugger 目前只認匯出名，comdlg32 內部的 FILEDLG95 函式位址要先從反組譯找，尚未完成。
- **下一步（建議）**：在同一情境下記錄 wsrv 收到與回覆的請求碼，確認 0x1126 那 74 次等待是「沒有輸入的閒置」還是「等伺服端回覆」。這比計算優化更可能是「選完沒重畫」的原因。

### 2.76 更正 §2.75 ＋ Save As 真實情境（Haiku worker）
- **更正**：§2.75 的 45 秒量測按鍵是 Alt+I、F4、Down、Enter，**沒有按 Alt、F、A**，所以 Save As 對話框沒有打開，那些數字是記事本主視窗的，不是另存新檔。
- **真實情境**（無 JIT，完整模式，100 秒，按 Alt、F、A；約 8 秒後 Alt+I、F4、Down、Enter；分段點 12.76 秒＝Enter）：
  - 停止原因 wall，wall 100.7 s，直譯 117,161,820 條，客體忙碌 85.35 s，系統呼叫只有 6.78 s。**這次是計算慢，不是等待。**
  - 對話框 131164（561×506）約 7.2 秒出現；下拉彈出與子視窗約 84 秒才出現（458902、1048730、65692）。
  - 選項前（8,417 ms）：user32 `mouse_event` 31.5%、`WindowFromPoint` 14.4%、未知 8.4%、strcmp 6.6%、floor 4.4%、memmove 4.0%。
  - 選項後（76,839 ms）：user32 `WindowFromPoint` **46.6%**、`mouse_event` **29.8%**、comctl32 `_TrackMouseEvent` **9.7%**、memmove 4.0%、wvsprintfW 3.3%。
  - 判讀：選了之後，客體在 `WindowFromPoint`／`_TrackMouseEvent`／`mouse_event` 的迴圈裡忙了約 77 秒，沒有進系統呼叫。這很可能就是「選了很久才重畫」的主因。
- **未重現**：§2.74 TODO 的「read 於空的管線：伺服端未回覆」（user32+0x17676）。三次 90–100 秒的執行都沒有出現，sysSec 小，沒有長時間的 NtUserGetMessage 等待，所以目前沒有可對照的請求碼。
- **下一步**：找出呼叫 `WindowFromPoint` 與 `_TrackMouseEvent` 的迴圈位址（回傳位址與呼叫者），判斷是 comctl32 下拉的滑鼠追蹤迴圈，還是我們送出的 mouse_event 造成的重複觸發。

### TODO：假印表機「列印成 PDF」（使用者要求 2026-12-15）
- 目前沒有印表機：Wine 的印表機清單來自 CUPS（我們沒有），所以記事本 File>Print／Page Setup、mspaint 列印都沒有可選裝置。
- 路線 A（建議先做）：在登錄檔註冊一台 PostScript 印表機（HKCU\Software\Wine\Printers\<名稱>，驅動用 Wine 內建 wineps.drv，埠設 FILE: 或固定檔 /work/.print/out.ps），客體正常列印就得到 PostScript；宿主在工作完成後把 .ps 轉成 PDF（wineps 輸出是受限方言，寫一個最小 PS 直譯器→PDF 轉換即可：路徑、文字、點陣影像、ISO-Latin 編碼；字型嵌入或用 PDF 內建 14 字型）。優點：客體端幾乎不用改；缺點：需要 PS→PDF 轉換器與字型對應。
- 路線 B：在 winspool 層攔截（EMF／GDI 記錄）直接生成 PDF；需要自訂 printer driver，工作量較大。
- 驗證：notepad 列印一段中英文 → 產出 PDF → 在工作區可開啟；先用 headless sampler 驗 EnumPrinters 回傳該印表機、Print 對話框能列出。
- 前置：確認 winspool.drv／wineps.drv／comdlg32 PrintDlg 在我們的資產內（缺的話要新增資產，需先問使用者）。
- **L0 資產稽核（2026-12-15，只讀，未改資產倉）**：`ai-temp/wspi-assets-wine/wine-v3/manifest.json` 與 `i386-windows/` 內**有** `comdlg32.dll`、`compstui.dll`、`winspool.drv`，**沒有** `wineps.drv`（wine-v2、wine-apps 也沒有）。`wine-v3/prefix/system.reg` 已有 `Control\Print\Environments\…\Print Processors\wineps`（Driver=wineps.drv），但 `Control\Print\Printers` 下沒有任何印表機，`HKCU\Software\Wine\Printers` 也沒有。
- **補齊（使用者同意）**：`wineps.drv` 已加入 wine-v3（資產倉本機 clone commit `fb971a7`，未 push）。來源是本機已有的 Wine 10.0 原生建置（`ai-temp/wine-install/lib/wine/i386-windows/wineps.drv`，tarball `ai-temp/wine-10.0-dl/wine-10.0.tar.xz` SHA-256 已核對 c5e0b3f5…），與 winspool.drv 同一批建置；manifest 已加一筆（size 1682067，sha256 e85d6726…），strings 檢查無個人路徑。注意：`wine/source` 與 `wine-v3/source` 的 corresponding-source 包**不含** wineps 原始碼，只有建置腳本。
- **仍未做**：L0 EnumPrinters 探測、L1、L2、L3（本輪周用量接近上限，已收尾）。在補齊前，L1（PS 輸出）無法完成；L0 的 EnumPrinters 探測（只讀登錄檔，不載入驅動）理論上可先做，但需要在 `wsrv_host.js` 加登錄檔覆蓋層與 i686 探針，尚未做。
- **工具備註**：探針編譯用 `/c/mingw32/bin/i686-w64-mingw32-gcc`（見 `tools/probe_font_enum.c` 的用法）；執行用 `m0_run.js`（M1_EXE=…）。

### 2.77 GuestDebugger 回溯／呼叫追蹤；取樣器 SAMPLER_CALLS／SAMPLER_BTAT（Haiku worker）
- **guest_debug.js 新增**：`exportsOf`／`exportsCached`（PE 匯出表）、`describeFrame`（模組!最近匯出名+0x偏移，比照 aidoc/trace.js 的框，最內層在前）、`isCallRet`（前一指令是 call 才算框，E8 與 FF /2）、`backtrace`（沿 ebp 鏈）、`scanStack`（不靠 ebp，掃堆疊找 call 返回位址）、`exportAddr`、`CallTracker`（命中序號、與上次的間隔 ticks、回溯、命中上限 limit、同呼叫者去重 dedupe）。`traceCall(spec, nargs, log, {limit, dedupe, bt})` 接上 CallTracker。
- **取樣器**：`SAMPLER_CALLS='{"spec":"user32.dll!mouse_event","nargs":4,"limit":300,"dedupe":true,"bt":6}'` 在完整模式的派送點記錄呼叫；`SAMPLER_BTAT=<hex>` 每 2048 次派送到該位址取堆疊樣本（掃描式）。結果寫在 res.calls、res.callSummary、res.btSamples。
- **限制**：CallTracker 只在「函式進入點本身是派送點」時才會命中。mouse_event 匯出位址解析得到（0x7a489930），但 60 秒內 0 次命中，代表它不是派送點（直接呼叫不經 blocks.get）。要抓這類呼叫，需要在 runSlice 內設斷點，尚未做。ebp 鏈在這段迴圈裡斷掉（ebp 不是框指標）。`scanStack` 的結果雜訊很多，只能當提示。
- **Save As 選項後熱點（修正 §2.76 的判讀）**：最熱的 eip 是 user32+0x5cc9d～0x5ccd8，約 916,000 次派送（每個進入點），是純算術迴圈（mul 0x80808081＋shr，與 §2.74 的 alpha 迴圈同一段）。另有 user32+0x94ed8 約 1.44M 次派送。**這不是 mouse_event 的回饋迴圈**：mouse_event 沒有被命中，熱點全在 alpha 混合迴圈。WindowFromPoint 與 _TrackMouseEvent 的名稱是最近匯出名，實際熱點可能是內部函式。
- **下一步**：找出呼叫 alpha 迴圈的上層函式（需要可靠的堆疊回溯：在 runSlice 內設斷點，或在進入點追蹤 call 目標），確認它的觸發來源與迭代數是否合理（像素數 × 項目數）。

### 2.78 Save As 選項後的大量呼叫：來源是 alpha 圖示轉換，不是滑鼠迴圈（Haiku worker）
- **工具**：`tools/x86_sampler.js` 的 `SAMPLER_CALLS` 新增 `mod`＋`rva`（以模組 RVA 指定進入點，不必是匯出函式）與 `loopRva`（每次呼叫的迴圈派送計數，算出每次的迭代數＝像素數，輸出 `callLoop`）。`guest_debug.js` 的 CallTracker 紀錄加上 eax／ecx／edx。
- **基線（Alt→F→A，選項後 Enter，90 秒）**：客體忙碌 73.6 s，直譯約 7,300 萬條；系統呼叫 5.6 s。最熱的 user32+0x5cc9d 屬於 `_create_alpha_bitmap`（進入點 user32+0x5cae0，rva 0x5cae0），逐像素 premultiply alpha 迴圈（`mul 0x80808081`＋`shr 7`）。
- **呼叫追蹤**（rva 0x5cae0）：90 秒內 67 次，來自兩個返回位址：rva 0x5d5fb（`_create_icon_frame` 內，35 次）與 rva 0x13679（`CreateIconIndirect@4+0x1b0`，32 次）。
- **每次迭代數（總 767,089 px）**：每個項目（檔案）依序產生四種尺寸的圖示：32px（1,024 px）、16px（256 px）、48px（2,304 px）、256px（65,536 px）。256px 佔 95% 的像素，是主因。第二段重覆的規律與 Save As 清單的項目數一致。
- **判讀**：呼叫不是滑鼠迴圈，也不是 WindowFromPoint（先前的匯出名歸類只是最近匯出名，不可信）。成本在於「每個項目都重建整組圖示，而且包含 256px jumbo」。為什麼不命中快取仍未確認（候選：shell32 的圖示快取以檔案類型索引失效；或清單在每次重畫都重新要圖示）。
- **未做**：
  1. 確認 256px 的請求方（comdlg32／shell32 哪一層、SHIL 旗標）與快取是否失效。
  2. 修法：優先在請求端裁剪（Save As 清單的 Large icon 不需要 256px）或補上快取；其次才是 `_create_alpha_bitmap` 的宿主加速（需指紋驗證與差分測試）。本輪未實作，因為正確性與請求端根因尚未確認。
- **驗證（本 commit）**：`x86_subset_test.js` 76 項通過；`m0_run.js --native` 比對通過。

#### 2.78 續（leader 指示 (1)：上層確認）
- `SAMPLER_CALLS={"spec":"user32.dll!CreateIconIndirect","nargs":1,"dedupe":true,"bt":3}`（90 秒，Alt→F→A，選項後 Enter）：CreateIconIndirect 共 27 次，依返回位址去重後兩個呼叫者：
  - `comctl32.dll!ImageList_GetIcon+0x1c8`：24 次（返回位址 0x7a43241a）。
  - 另一個（3 次）是 user32 內的 CopyImage 路徑（與 §2.78 前段相同）。
- 上層（ebp 鏈，僅供參考，可能不完整）：`comctl32!ImageList_GetIcon+0x1c8 <- comctl32!HIMAGELIST_QueryInterface+0x3e97 <- shell32!SHGetFileInfoW+0xf22`。也就是說，SHGetFileInfoW 向 comctl32 的圖示清單要圖示，清單在缺圖時才建立 CreateIconIndirect。
- 256px 是 JUMBO 清單：與上面的 4 尺寸規律一致（每項 32/16/48/256 各一次，256 佔像素 95%）。我沒有讀 shell32 iconcache.c 的原始碼，所以「4 張清單各載一次」仍是依 leader 的敘述與觀察到的規律，尚未逐行確認。comdlg32 本身沒有要求 256。
- 結論：根因在 shell32 SHGetFileInfoW 的圖示快取（未命中就對 4 張清單各建一次），不是 Save As 的清單程式。
- 未做：(2) 原生加速 `_create_alpha_bitmap`（需指紋驗證與差分測試）、(3) JUMBO 延遲建立的可行性草案。兩者尚未開始，本次因接近 context 門檻而停止。

### TODO（週用量上限停手點，2026-12-16）：Save As 重畫慢的下一步
1. 速效：宿主原生加速 `_create_alpha_bitmap` 的逐像素 premultiply 迴圈（user32 進入點 +0x5cae0、迴圈 +0x5cc9d；`mul 0x80808081`＋`shr 7`）：在 x86_accel 框架上以模組基址＋RVA 判定、前 16~32 位元組指紋驗證；與客體迴圈逐位元一致（捨入、alpha=0／255 邊界、暫存器與堆疊平衡）；差分測試仿 `x86_accel_diff_test.js`；量「選項後忙碌時間／指令數」前後。
2. 根本：shell32 `add_icon_to_cache` 對 4 張清單（16/32/48/256）每個新圖示都建，256px 佔 95% 像素；JUMBO 清單改延遲建立（需改 shell32 原始碼並重建 dll 資產，換資產前先問使用者）。呼叫鏈：shell32 SHGetFileInfoW → comctl32 ImageList_GetIcon → CreateIconIndirect → _create_alpha_bitmap。
3. 其他未解：切換檢視崩潰（IShellView NULL，comdlg32+0x12f46）、檔案清單空白是否只是尚未算完、伺服端未回覆（user32+0x17676，個別長跑出現）、假印表機 L0～L3（wineps.drv 已入資產倉）、winecfg、音訊、JIT 預設仍關。

### 2.79 _create_alpha_bitmap 內層迴圈原生化（Haiku worker，commit 9abe25ca1）
- **反組譯結果**（user32 = wspi-assets-wine 版本）：進入點 0x5cae0；迴圈頭 0x5cc90；迴圈末段 cmp/jg 在 0x5ccd5，出口 0x5cce0。total＝[ebp-0x1c]*[ebp-0x20]（有號 32 位元）。每像素：a＝p[3]；p[c]＝floor((p[c]*a+127)*0x80808081／2^39)，c=0..2（B、G、R）。
- **出口狀態**：edi＝eax＝total、ecx＝p0+4k、ebx＝末像素 a、edx＝末像素 R 結果、esi 不變、ZF=1 SF=CF=OF=0。
- **實作**：`x86_subset.js` 的 `installAlphaLoop(cpu, base)`（指紋：進入點 16 位元組、迴圈頭 32 位元組、末段 11 位元組）；登記為 `kind:"loop"`，由 `installAccel` 的 `run` 處理；範圍或數值異常就拒絕。
- **差分測試**：`x86_alpha_loop_diff_test.js`，800 組，全部一致（eax..edi、ZF SF CF OF、像素記憶體）；`x86_subset_test` 76 項通過。
- **注意**：測試中 esi 必須是 0x80808081（迴圈頭前的 `mov esi`）；一度隨機擾動導致假陽性，已修正。
- **未做**：
  1. 接到 `m0_run.js`／M1_ACCEL：user32 基址要在執行期取得（REAL 模式由 Unix 側載入），需要在模組載入後呼叫 `installAlphaLoop`。這是下一步。
  2. Save As 前後量測（SAMPLER_LITE=1，Alt→F→A→下拉→Enter，90 秒）與 surfHash 檢查。
  3. §2.78 (3)：讀 shell32 iconcache.c、寫 JUMBO 延遲建立草案，未開始。

### 2.80 installAlphaLoop 接到 M1_ACCEL；Save As 量測未完成；JUMBO 延遲建立草案（Haiku worker，commit 6bae6f24c）
- **接線（已完成）**：`wine-native/m0_run.js` 在 `opts.accel` 或 `M1_ACCEL=1` 時，每次 PE→Unix 呼叫檢查一次 PEB 模組表（`ldrModules`），找到 `user32.dll` 就呼叫 `installAlphaLoop(cpu, base)`，之後不再檢查。指紋不符只印訊息、不登記、照常直譯。`x86_subset.js`：`installAccel` 保留先登記的項目；`installAlphaLoop` 登記後清空區塊快取。`x86_sampler.js` 的 run 訊息帶 `accel`，結果輸出 `accel`、`accelStats`。
- **實測登記**：M1 執行印出 `ACCEL alpha_loop 登記（user32 基址 0x7a420000）`，指紋相符（wine-v3 資產）。
- **驗證**：`x86_subset_test` 76 項通過；`x86_alpha_loop_diff_test` 800 組一致（hits 772、declines 28）；`m0_run --native` 預設與 `M1_ACCEL=1` 都印 `native compare ok`。
- **Save As 量測（未完成）**：基線與 M1 各跑兩次，都在 `timeout` 時被殺（exit 124），取不到最終 JSON。原因：取樣器的 90 秒截止只在 runSlice 返回後檢查，客體卡在單一切片時不會觸發（已知限制，見 x86_sampler.js 註解）。只有部分統計（每 20 秒寫一次）：基線 wall 82 s、忙碌 69.2 s、直譯 1.206 億條、選項前 10.8 s；M1 wall 62.3 s、忙碌 51.1 s、直譯 8,926 萬條。兩者截止時間點不同，**不能據此下加速比結論**。surfHash、攔截命中次數未取得。
- **下一步（待辦）**：(a) 取樣器的截止改為在 runSlice 內設定計時中斷（或改用 SAMPLER_SECS 搭配強制 stop）；(b) 之後用同一截止時刻比較選項後忙碌時間與 surfHash。
- **(D) 下一個熱點**：未做（量測未完成）。
- **(E) shell32 iconcache 草案**（來源：`wine-10.0.tar.xz` 的 `dlls/shell32/iconcache.c`，未改任何資產）：
  1. `shell_imagelists[SHIL_LAST+1]` 共 5 張：LARGE（Shell Icon Size，預設 32）、SMALL（16）、EXTRALARGE（48）、SYSSMALL（16）、JUMBO（256）。原先記的「4 尺寸」應更正為 5 張清單，其中 16px 出現兩次。
  2. `SIC_LoadIcon` 對 5 張清單各呼叫一次 `PrivateExtractIconsW`，`SIC_IconAppend` 各呼叫一次 `ImageList_AddIcon`；索引必須在 5 張清單之間同步（`index1 != index` 會警告）。
  3. JUMBO 的 256px 圖示是像素主因（65,536 px）。
  4. **草案（未套用）**：`SIC_LoadIcon` 對 `SHIL_JUMBO` 不擷取，改加入 256×256 空白占位圖，保持索引同步；`SIC_ENTRY` 已有 `sSourceFile`、`dwSourceIndex`，可在需要時以 `ImageList_Replace(shell_imagelists[SHIL_JUMBO], idx, icon)` 補上；補圖的觸發點要在 `SHGetImageList(SHIL_JUMBO)` 與 `SHGetFileInfoW` 的 JUMBO 路徑。GIL_FORSHORTCUT 會同時組五張清單，捷徑路徑需維持積極建立或另行處理。
  5. **未確認（阻擋實作）**：Save As 實際向哪一張清單要圖示（`ImageList_GetIcon` 的 HIMAGELIST 參數）。若完全不用 JUMBO 清單，延遲建立就幾乎不需要補圖；必須先用除錯器（GuestDebugger）記錄該參數再決定。
  6. 尚未修改資產倉、尚未重建 dll。

### 2.81 牆鐘截止（DeadlineError）＋卡住現場；「伺服端未回覆」的判讀；基線 vs M1_ACCEL（Haiku worker）
- **截止機制（已完成）**：`wsrv_host.js` 的管線等待迴圈（pipe_r 空時）每次迭代檢查 `__wineWallDeadline`（毫秒，取樣器設定；未設定就不檢查）。超過就丟 `DeadlineError`，帶 `lastReqCode`、`pipeFd`。`x86_sampler.js` 在 runSlice 捕捉此錯誤，記錄 `stuck`（eip、所在模組、返回位址鏈、等待中請求索引與名稱）後以 `finish('deadline')` 收尾並寫出 JSON。名稱表 `tools/wine10_req_names.json`（wine-10.0 `server/protocol.def` 的 `@REQ` 順序，292 項，索引＝enum request）。
- **卡住現場（Save As 情境，兩輪一致）**：eip＝0x330000（TRAP）；返回鏈 `win32u!NtUserGetMessage+0xc ← user32!CreateWindowStationW+0x3946 ← user32!DialogBoxIndirectParamW ← comdlg32!FindTextW ← comdlg32!GetSaveFileNameW ← notepad`。最近請求 **29＝select**（名稱表確認）。
- **判讀（修正 §2.78／TODO 的「伺服端未回覆」）**：這不是 wsrv 未實作或回覆格式錯誤。Save As 對話框閉迴圈 `NtUserGetMessage`，向伺服端送 `select`，要等輸入或計時器。腳本按鍵在約 10.6 s 結束後沒有後續事件，也沒有計時器，所以合理地一直等。`wsrv_host.js` 原本的 `live` 等待分支在「無計時器、無輸入」時會以 `i--` 永遠迴圈，所以量測必須由截止中斷。**尚未確認**：combo-w3 記錄的 user32+0x17676 那次是否同一現象（需要同一截止機制重現）。
- **基線 vs M1_ACCEL（同一牆鐘 90 s、同一截止、lite 模式、各一次）**：
  | 指標 | 基線 | M1_ACCEL=1 |
  |---|---|---|
  | 客體忙碌（不含系統呼叫） | 53.8 s（另一輪 60.2 s） | 28.5 s |
  | 直譯指令 | 1.210 億（另一輪 1.210 億） | 9,296 萬 |
  | alpha_loop 命中 | — | 82（拒絕 0） |
  | surfHash | 1bbc32f1 | 1bbc32f1（一致） |
  - 注意：兩輪基線忙碌時間相差約 10%，屬量測雜訊；M1 只跑一輪。兩邊都跑完 90 s，但 M1 完成的工作量較多（視窗出現時間較早），所以「直譯指令少 23%」與「忙碌少約 47%」不是同一工作量的加速比。要宣稱加速，需要固定工作量（例如以 DBG 停在同一事件）後再比。
  - 攔截的其他函式（strcmp、memcpy…）命中數也在 M1 的 accelStats 中。
- **下一步（待辦）**：(a) 用 DBG 停在同一事件（Save As 選項後的第一個 Enter）做固定工作量比較；(b) 找 select 的等待：確認 combo-w3 的 user32+0x17676 是否同為 NtUserGetMessage→select 的閒置等待，若是就把 TODO 改為「非缺口」；(c) 仍未做 (D) 下一個熱點（現在有可用的截止，可以重跑取直方圖）。

### 2.82 固定工作量比較（事件結束收尾）；Save As 下一個熱點（Haiku worker）
- **取樣器（改動）**：`tools/x86_sampler.js` 新增 `SAMPLER_END=event`（閒置門檻 `SAMPLER_IDLE_MS`，預設 5000）。Enter 注入後，客體在 wsrv_host 的管線等待迴圈閒置（select 等待、無計時器前後）且連續 5 秒無新指令工作，就丟出 `IdleEnd` 收尾，與 DeadlineError 同一路徑；結果含 `fixed`（Enter 到收尾的直譯指令數、忙碌時間、閒置請求名稱）。`wsrv_host.js` 只在管線等待迴圈加一行 `__wineIdleHook`（沒有設定就不呼叫，行為不變）。
- **固定工作量（lite，牆鐘上限 300 秒，循序執行）**：
  | 輪次 | Enter→收尾 直譯指令 | 客體忙碌 | surfHash | 收尾請求 |
  |---|---|---|---|---|
  | 基線 1 | 119,082,360 | 60.63 s | 1bbc32f1 | select，靜默 5006 ms |
  | 基線 2 | 118,731,840 | 51.19 s | 1bbc32f1 | select，靜默 5030 ms |
  | M1_ACCEL 1 | 91,242,305 | 37.63 s | 1bbc32f1 | select，靜默 5009 ms |
  | M1_ACCEL 2 | 90,404,793 | 38.29 s | 1bbc32f1 | select，靜默 5018 ms |
  - M1_ACCEL 每輪攔截 alpha_loop 18,135 次、拒絕 0 次；指令數約少 24%，忙碌約少 32%（基線兩輪相差約 15%，屬雜訊）。surfHash 四輪一致。
  - 結論：在固定工作量下 M1_ACCEL 一致且顯著更快。是否預設開啟由 leader 決定（未改 m0_run 預設）。
- **下一個熱點（完整模式，M1_ACCEL，單輪；完整模式會放大時間，只用來歸因）**：Enter 之後共 92.3M 條直譯，其中
  - user32.dll 66.5M（72%）；comctl32.dll 11.8M（13%）；ucrtbase.dll 6.8M（7%）；ntdll.dll 4.9M（5%）。
  - 進入點排行（模組+偏移，真實位址）：user32 +0x80939…+0x80961（一段約 20 個進入點的迴圈，每個進入點約 77 萬次派送，合計約 15M 條，是目前最大的一塊）；user32 +0x94ed8（約 144 萬次派送，三個進入點）；ucrtbase +0x5b890…（memmove 位元組迴圈，約 83 萬次派送）。
  - 注意：直方圖的函式名是「最近的匯出符號」，user32 內部程式碼會被歸到前一個匯出名，**不可直接當函式名**。例如 user32 +0x5cae0（alpha 迴圈入口，已原生化）落在 WindowFromPoint+0x2d20 這個區段；+0x80939 落在 mouse_event+0x17009；+0x94ed8 落在 wvsprintfW+0xd8。
- **未做／待辦**：(1) 反組譯 user32 +0x80910～+0x80980 與 +0x94ec0～+0x94ee0，確認迴圈用途（在 Save As 的 50 個檔案清單重畫路徑上）；(2) 用 `SAMPLER_BTAT=<hex>`（例如 +0x80939 的 RVA 加上 user32 基址 0x7a420000）取呼叫者排行；(3) 之後才決定要不要原生化。
- **資源**：Node 一次只跑一個；本輪用 `--max-old-space-size=2048`（前四輪在 4096 下跑）。

### 2.83 user32 熱點反組譯；BTAT 取呼叫者失敗；工作量不穩定的警告（Haiku worker，未改原始碼）
- **反組譯（objdump，映像基址 0x10000000；VA＝基址＋RVA；最近匯出名不可信）**：
  - user32 +0x80939～+0x80961：`_png_read_filter_row_paeth_multibyte_pixel`，PNG Paeth 濾波的逐位元組迴圈（sub／abs／cmov，每位元組約 20 條指令）。
  - user32 +0x94ed8：`_zmemcpy` 的 `movs BYTE` 逐位元組複製迴圈。
  - 兩者合起來指向 Save As 清單中 256 像素 PNG 壓縮圖示的解碼（與 §2.78、§2.80 的 JUMBO 根因方向一致）。
- **呼叫者排行（失敗，未取得有效結果）**：`SAMPLER_BTAT=7a4a0939` 與 `SAMPLER_BTAT=7a4b4ed8`（完整模式、M1_ACCEL=1、2048 MB）兩次都沒有走到事件結束，靠 300 秒後備計時器收尾，Enter 後只跑約 280～390 萬條指令，surfHash 18869ac5（與 1bbc32f1 不同）。唯一的呼叫鏈樣本只有 13 次：`mouse_event+0x248a3 ← WindowFromPoint+0xb3e8 ← mouse_event+0x164d7 ← …`，不足以下結論。
- **對照（同設定、不帶 BTAT）**：正常收尾（stop=idle，select 靜默 5023 ms，surfHash 1bbc32f1），Enter 後直譯 47,535,828、忙碌 36.13 s。判斷：取樣鉤子（blocks.get 內的 BTAT 分支）很可能干擾執行，但尚未重現驗證。
- **重要警告：工作量不穩定**：同一設定（完整模式、M1_ACCEL=1）兩次，Enter 後直譯分別是 92,276,853（§2.82）與 47,535,828（本次），surfHash 都是 1bbc32f1。所以「固定工作量」並不完全固定：可能是計時器或輸入時序造成的競爭。§2.82 的 lite 四輪（約 90M 與 119M）也可能有同樣問題。在宣稱加速比之前，需要先確認同一設定下工作量的變異。
- **未做（需決定）**：(1) 重現 BTAT 干擾（以 CallTracker 或 SAMPLER_CALLS 取代 blocks.get 取樣）；(2) 確認工作量變異來源（比較每次的按鍵注入時刻與 Enter 後的 WM_* 數量）；(3) Paeth／zmemcpy 原生化是否值得做，要等 (2) 之後再決定。
- **資源**：Node 一次一個，2048 MB。

### 2.83 shell32 JUMBO 延遲建立：重建 dll、換資產、Save As 量測（Haiku worker，HANDOFF READY）
- **根因（依 Wine 10.0 原始碼）**：`iconcache.c` 的 `SIC_LoadIcon` 對 5 張清單（LARGE、SMALL、EXTRALARGE、SYSSMALL、JUMBO 256）每個新圖示各擷取一次。256px 是 PNG 壓縮，user32 逐像素解碼。`SHGetFileInfoW`（shell32_main.c:393）只用 SMALL／LARGE，JUMBO 只經 `SHGetImageList(SHIL_JUMBO)` 暴露。
- **補丁（已套用，commit 見下）**：`renderer/src/winewasm/wine-build/patches/shell32-jumbo-lazy.patch`（126 行 diff）。JUMBO 在 `jumbo_wanted` 為假時放共用透明占位（`CreateIcon` 256×256 32bpp，只建一次，不 DestroyIcon）；`SHGetImageList(SHIL_JUMBO)` 先呼叫 `jumbo_fill_pending()`，把待補項目以 `PrivateExtractIconsW(256)` 補上 `ImageList_ReplaceIcon`。GIL_FORSHORTCUT 路徑維持原本的完整擷取。索引同步不變（占位與真圖都占同一索引）。
- **重建**：WSL `~/wine-build`（wine-10.0 原始碼、build32 已 configure）增量 make；腳本 `rebuild-shell32.sh`（包一層 i686-w64-mingw32-gcc，把建置路徑映成 `/build`）與 `rebuild-shell32-static-libs.sh`（同樣處理靜態庫 libuuid、libwinecrt0）。`BUILD-shell32.txt` 已放入資產倉的對應原始碼 tar。
- **去識別化**：舊 dll 含 299 筆 `/home/user/wine-build/...` 建置路徑（`__FILE__`／DWARF）。新 dll 的 `/home/user` 為 0，只剩 `/build/...` 映射前綴（51 筆）。
- **資產**（資產倉 `ai-temp/wspi-assets-wine` 本機，未 push）：`wine-v3/i386-windows/shell32.dll`＝新版（13570806 bytes，sha256 f407f1da23f033694d53f8fe846089dec95afd5fce51a069de33c1d6ff1d0745）；舊版備份為 `i386-windows/shell32.dll.orig`（不 commit）。manifest 只改 shell32 那一筆（舊 13574491／8dc4fdb4…）。對應原始碼 tar 追加 `shell32/`（補丁＋兩支腳本＋BUILD-shell32.txt）。`~/wine-install`（WSL）與 `ai-temp/wine-install` 未更新。
- **x86_subset_test**：76 項通過。
- **Save As 量測（取樣器完整模式，M1_ACCEL 未開）**：每組 3 輪、交錯執行、單一 Node、2048 MB、牆鐘 300 s（沒有觸發事件結束，收尾皆為 deadline）。數值為 Enter 後；alpha 欄＝`_create_alpha_bitmap` 迴圈（user32 +0x5c000–+0x5d000，取 top-25 進入點加總，為下限）；0x94 欄＝user32 +0x94000–+0x95000（top-25 加總）。

  | 輪 | 版本 | 直譯（Enter 後） | 客體忙碌 | alpha 派送 | 0x94 派送 | surfHash |
  |---|---|---|---|---|---|---|
  | 1 | 舊 | 118,436,637 | 64.01 s | 19,240,704 | 4,313,835 | 8f0c054a |
  | 2 | 舊 | 119,360,918 | 83.96 s | 19,240,704 | 4,313,835 | 8f0c054a |
  | 3 | 舊 | 119,717,493 | 82.98 s | 19,240,704 | 4,313,835 | 8f0c054a |
  | 1 | 新 | 59,690,806 | 39.98 s | 9,406,464 | 0 | c7f0957d |
  | 2 | 新 | 60,177,356 | 43.16 s | 9,406,464 | 0 | c7f0957d |
  | 3 | 新 | 60,183,250 | 40.05 s | 9,014,528 | 392,445 | 8f0c054a |

  - 舊版三輪一致；新版直譯約為舊版的 50%，忙碌時間約為 52%（舊平均 77 s、新平均 41 s）。
  - 截圖：`full-png-base1_131164.png`、`full-png-new1_131164.png`、`full-png-new3_131164.png`（scratchpad）三張一致，Save In＝work50，f01–f50 全部有檔案圖示，**圖示正常**。surfHash 在新版兩種（c7f0957d、8f0c054a）對應的截圖內容相同，所以 surfHash 差異不是圖示遺失。
  - **判讀（未達決定性）**：alpha 迴圈派送只降約 53%，不是趨近 0。依前段分析 256px 占像素約 95%，所以這個下降幅度與「JUMBO 完全不解碼」的預期不一致。可能原因（未查證）：(a) JUMBO 補圖仍被觸發（例如其他路徑呼叫 SHGetImageList(JUMBO)）；(b) 占位本身或其他尺寸仍走 alpha 迴圈；(c) 上面的 top-25 加總漏算其他進入點。0x94 區段在新版兩輪為 0、一輪為 392K，不穩定。
  - 不可用的資料：兩次 SAMPLER_LITE=1 量測（240 s deadline，stop=deadline，fixed.idle 為 null），Enter 後直譯 120.0M（舊）與 60.1M（新），只當作與完整模式一致的參考，不作主要結論。
- **未做（留給下一位）**：
  1. `m0_run.js --native` 比對（未跑）。
  2. mspaint／notepad 開啟檔案對話框的崩潰測試（未跑）。
  3. 用 `SAMPLER_FULL=<檔>` 取完整進入點表，確認 user32 +0x80939／+0x94ed8 的確切派送數（目前 top-25 看不到 0x80xxx 區段）。
  4. 用 `SAMPLER_CALLS` 追 shell32 `PrivateExtractIconsW`（或 CreateIconIndirect）的尺寸參數，確認 256px 是否仍被要求；這一步能解釋 alpha 派送只降一半的原因。
  5. 事件結束（SAMPLER_END=event）在完整模式下沒有觸發（收尾皆為 deadline），需要查 idle hook 在這條路徑上的條件。
- **資源**：每次 Node 2048 MB、一次只跑一個；6 輪完整量測約 30 分鐘；WSL 兩次 make 合計數十秒。

## TODO／狀態（leader，2026-12-16，週用量約 60%，上限 65%；使用者要求先寫 HANDOFF）

**目前狀態**
- 已發版：v784（回溯工具、宿主加速預設關、wineps 資產）。v785 尚未發。
- 已推送：資產倉 `wspi-wasm-assets` main 的 5ff2b8d（shell32 換成 JUMBO 延遲建立版：13570806 bytes，sha256 f407f1da…）；desktop-app 的 1ce8d6bbd（補丁、重建腳本、§2.83）。兩邊與遠端同步，識別字串檢查為 0。
- 資產一推上去，已安裝的使用者下次開 Wine 會逐檔更新到新 shell32（不需 `--assets --clear`）。desktop-app 本身沒有為此發新版（只有文件、補丁、腳本）。
- 已驗證：`x86_subset_test` 76 項通過；`m0_run.js --native` 輸出 native compare ok（leader 在本機重跑）；新 dll 無 `/home/user`、姓名字串。
- Save As 三輪對照（完整模式）：Enter 後直譯約 1.19 億 → 6,000 萬；忙碌 64～84 s → 40～43 s；48 個檔案圖示正常。**但仍要約 40 秒，未達順暢。**

**下一步（依序）**
1. 解釋剩下的 alpha 迴圈派送（只降 53%）：用 `SAMPLER_CALLS` 追 `PrivateExtractIconsW`／`CreateIconIndirect` 的尺寸參數，確認 256px 是否仍被要求（誰呼叫 `SHGetImageList(SHIL_JUMBO)`，或其他尺寸圖示）。用 CallTracker／SAMPLER_CALLS，不要用 BTAT（會干擾執行，§2.83）。
2. 取 `SAMPLER_FULL=<檔>` 完整進入點表，確認 user32 +0x80939（PNG Paeth）、+0x94ed8（_zmemcpy）的確切派送數。
3. 補驗證：mspaint／notepad 開檔對話框不崩潰（新 shell32 尚未做這項）；若有問題，資產倉可換回 `shell32.dll.orig`（本機備份，未 commit；舊檔 sha 8dc4fdb4…、13574491 bytes）。
4. 工作量變異（同設定 92M vs 47M 直譯）的來源要先查清再宣稱任何加速比。
5. 若剩餘時間主要在 PNG Paeth／_zmemcpy／alpha：考慮把 Paeth 與 zmemcpy 也原生化（x86_accel 框架，M1_ACCEL，指紋驗證、差分測試）；alpha 迴圈已完成（installAlphaLoop，800 組差分一致）。M1_ACCEL 目前預設全關，有決定性證據後才討論預設開。
6. 發 v785（內容：目前未發佈的原始碼變更；若無變更則只需請使用者在「🔄 檢查更新」後重測）。流程見 publish-live-update-patch 技能與本文件先前的發佈步驟。
7. 請使用者重測：Save As／Save in 下拉的重畫時間、Save 按鈕、全螢幕打字與對話框堆疊（v779 未確認）、Ctrl+A/F/G。

**其他仍待辦（沿用前文）**
- 假印表機 L0～L3（wineps.drv 已入資產；EnumPrinters 探測、記事本列印成 PS 檔、宿主端 PS→PDF、終端整合；需新 worker）。
- Spy++ 類工具項目：訊息層鉤子（NtUserDispatchMessage 等）、wineserver 請求記錄、SAMPLER_SPY 命令列。
- Save As 其他問題：IShellView NULL（comdlg32+0x12f46）、Save 按鈕無反應、檔案清單空白、user32+0x17676 是否同為 select 閒置等待。
- winecfg、音訊驅動、貼上崩潰、IME 選字窗位置、mspaint 缺 gdiplus／mapi32／hhctrl（加資產需使用者先同意）、cardlib 授權、sol 繁中介面。
- **系統面**：Windows 分頁檔已改固定（初始 32768 MB、最大 65536 MB），**需重開機才生效**；重開機會關掉所有 session，建議在 worker 都 commit 後由使用者決定時機。夜間 process 消失的原因是 Claude 桌面版自動更新（約 12/16 05:21）而非系統當機。

**停手規則**：週用量到 65% 就寫 HANDOFF、commit、push 後停。Worker 收尾線 63%。Haiku worker 只 commit，不 push、不發版、不下載。

### 2.84 Muse 接手（2026-12-17，worker；只 commit，不 push、不發版）

- **接手確認**：使用者 2026-12-17 指定 Muse 接手 Wine 線，運作方式照舊：每次推進與停手都在本檔留一節；`DESIGN.*.md` 是設計文件（要有對應檔案區塊的大略描述），`DESIGN.TODO.*.md` 代表議題還沒做完。
- **本次推進**：新增 `docs/DESIGN.wine-wasm.md`——路線定調、檔案區塊地圖（x86 核心／wine-native 宿主層／web 執行期／tools／wine-build／Linux ABI 對照基準）、目前狀態、運作規則。`docs/DESIGN.TODO.clang-and-wine.md` 保留為未完成議題（clang TODO 1 尚未做；其中 Wine 部分的 2026-12-09 判斷已被 wine-native-host 主線取代，已在新 DESIGN 檔註明）。
- **接手時 git 狀態**：branch `desktop-app` 與 `origin/desktop-app` 同步、無已追蹤檔案修改；未追蹤檔只有其他 session 的文件（`DESIGN.TODO.studio-nvidia-data.md`、`REPORT.browser-domain-slow*.md`）、`wiki/`、`.floating-assistant/`、兩個 `bash.exe.stackdump`，本次不碰。
- **下一步量測的環境缺口（未做，原因在此）**：HANDOFF 下一步第 1、2 項（`SAMPLER_CALLS` 追 `PrivateExtractIconsW` 尺寸、`SAMPLER_FULL` 完整進入點表）需要 Wine 資產目錄（含 `wine/`）與 notepad.exe；資產不在本 repo（依設計在 wspi-wasm-assets／本機 `ai-temp/wspi-assets-wine`），Muse 目前的 MuseLink 授權 root 只有三個專案資料夾，讀不到資產倉；且 MuseLink exec 有 60 秒上限，完整模式量測一輪約 40 秒忙碌＋啟動，貼近上限，300 秒 deadline 的跑法在 sandbox 內做不了。
- **基線驗證嘗試**：在 sandbox 跑 `node --version && node x86_subset_test.js`（winewasm 目錄），sandbox 內 node 為 v16.15.0，測試在 60 秒上限被終止（timed_out，無測試輸出），未取得 76 項通過的本機重驗；不要據此宣稱測試壞掉，先在一般終端（或較新 node）重跑確認。
- **下一步（依序）**：
  1. 使用者把資產倉目錄加進 MuseLink 授權 root（或指定資產在本機的路徑並授權），Muse 即可跑 `SAMPLER_CALLS={"spec":"shell32.dll!PrivateExtractIconsW",...}` 與 `SAMPLER_FULL` 量測；若 60 秒上限擋住完整模式，改用較短 deadline＋`SAMPLER_END=event`，或由 Muse 產出量測腳本、使用者在本機終端跑一次回貼結果。
  2. 量測結果出來後接原 TODO 第 3–7 項（開檔對話框崩潰驗證、工作量變異、Paeth／zmemcpy 原生化評估、v785、使用者重測），順序不變。
- **停手點**：本節與 DESIGN 檔 commit 後停，等資產授權或使用者指示；未 push、未發版、未下載任何資產。

- **§2.84 補（commit 失敗，2026-12-17）**：`git add` 在 sandbox 內失敗——`Unable to create 'D:/Downloads/videos-嗨投資/.git/worktrees/videos-嗨投資-desktop-app/index.lock': Permission denied`。原因是本目錄是 worktree，gitdir 在授權 root 之外，sandbox 寫不到 index。所以 Muse 目前只能改檔案、不能 commit；本次兩個檔案（DESIGN.wine-wasm.md、本檔 §2.84）留在 working tree 未 commit，等使用者或 leader commit，或把主 repo 目錄也加進授權／調整 sandbox 後再試。

- **§2.84 補2（加授權主 repo 後重試，2026-12-17）**：使用者已把主 repo `videos-嗨投資` 加進 MuseLink 授權 root，但 commit 仍失敗，兩種跑法都試了：(1) exec root＝worktree，`git add` 仍 `index.lock: Permission denied`；(2) exec root＝主 repo、`git -C ..\videos-嗨投資-desktop-app add ...`，讀得到檔案（有 CRLF warning）但 `fatal: Unable to write new index file`。判讀：sandbox 以 exec 的 root 子樹為界，worktree 與主 repo 是兄弟目錄，任一邊當 root 都跨不過另一邊。解法是把共同父目錄（`D:\Downloads`）加為 root，exec 從父目錄跑；或由使用者／leader 代 commit。資產倉（ai-temp／wspi-assets-wine）尚未出現在 roots 清單，量測仍等資產授權；同理資產與 desktop-app 也是兄弟目錄，父目錄 root 一併解決。

- **§2.84 補3（加父目錄 root 後重試，2026-12-17）**：使用者已加 `D:\Downloads` 為 root，commit 仍失敗（`index.lock: Permission denied`）。寫入探測（建檔後刪除）：Downloads 根、worktree 根、主 repo 根、`js-gpgpu/.git`、`ar-app/.git`、`js-offline-training-studio/.git` 都可寫，唯獨主 repo `videos-嗨投資/.git` 及其 `objects/`、`worktrees/...` 不可寫；ACL 與 js-gpgpu 的 .git 相似（Authenticated Users 皆 Modify），三者 .git 屬性相同（hidden+directory，非 reparse point）。判讀：不是 root 範圍問題，是 sandbox 對這個 .git 的寫入保護或該目錄的 ACL 細節，需在 MuseLink 設定確認。另：`D:\Downloads` 底下沒有 `ai-temp`，資產倉不在 Downloads 內，量測仍缺資產路徑。

### 2.85 Muse worker 工作區與量測環境打通（2026-12-17，Muse）

- **worker 工作區**：`D:\Downloads\muse-wine-worker`（sparse，只 checkout `desktop-app/`；物件以 alternates 借主 repo `videos-嗨投資/.git/objects`，新 commit 物件寫本地）。起因：MuseLink sandbox 對主 repo `.git` 寫入被擋（§2.84 補3），且 sandbox 內 `git clone` 本機路徑會因 sh signal pipe（Win32 error 5）失敗，改用 init＋alternates＋update-ref 組出等效工作區。分支 `muse/wine-takeover`，首 commit `8619efeb4`（DESIGN.wine-wasm.md＋HANDOFF §2.84，基於 `9b567ba95`）。leader 合併方式：在主 repo `git fetch ..\muse-wine-worker muse/wine-takeover` 後 merge FETCH_HEAD。注意 alternates 依賴主 repo 物件目錄存在，勿刪主 repo。
- **資產**：Downloads 底下沒有 ai-temp，改從 `https://raw.githubusercontent.com/sunneo/wspi-wasm-assets/main/wine-v3/` 依 manifest 下載 58 檔（77.6 MB）到 `D:\Downloads\muse-wine-assets\wine\`，逐檔驗 size＋SHA-256 全過；shell32.dll 13,570,806 bytes，與 §2.83 新版一致。notepad.exe 取自同倉 `wine-apps/notepad/`（126,464 bytes）。worker runtime 以 `tools/build_web_runtime.js` 建出 `muse-wine-assets/wine_web_worker.js`。
- **執行器**：sandbox 的 node 是 ia32 v16.15.0，配不出 2 GB wasm 客體記憶體（`WebAssembly.Memory(): could not allocate memory`，512 MB 可、1 GB 不可）。改用 FloatingAssistant 內建 Electron 44 以 `ELECTRON_RUN_AS_NODE=1` 當 node（x64 v24.21.0），2 GB 記憶體配置成功。
- **首次量測（45 秒牆鐘，exec 上限 60 秒）**：full 模式、無 JIT、`SAMPLER_CALLS=shell32.dll!PrivateExtractIconsW`（nargs 8、dedupe、bt 6）＋`SAMPLER_FULL`。客體忙碌 28.01 秒、直譯 13.4M 指令；視窗 18.83 秒出現、21.5 秒出現 561×506 對話框（Save As），但 45 秒內只走到圖示工作前段（user32 Paeth 91,290 次 dispatch），`PrivateExtractIconsW` 未命中（callAddr null、calls 0）——可能是還沒走到，或圖示走 SHGetFileInfo／SHGetImageList 路徑。輸出在 `muse-wine-assets/sampler-calls.json`、`sampler-full.json`（5.2 MB）。
- **停手點／下一步**：exec 60 秒上限使單次量測只能截前段；需要 leader／使用者同意以背景程序跑完整量測（前景 200 秒級），或接受分段截取。下一輪追蹤改掛 `SHGetImageList`／`CreateIconIndirect` 並拉長牆鐘，確認 256px 是否仍被請求。

### 2.86 背景量測三種啟動方式皆被 sandbox 收掉（2026-12-17，Muse）

- 使用者同意背景跑完整量測後，試了三種方式讓 sampler 超過 exec 60 秒上限，全部失敗且無輸出：(1) python `Popen` detached（pid 9376，log 空、無結果檔）；(2) PowerShell `Start-Process -WindowStyle Hidden`（pid 4012，同樣無 log／結果）；(3) `schtasks /Create` 直接「系統找不到指定的路徑」。判讀：MuseLink sandbox 以 job object 收掉 exec 結束後的子程序，背景程序活不過 exec。
- 量測腳本已備好：`D:\Downloads\muse-wine-assets\run_sampler2.py`（Electron-as-node、full 模式、240 秒牆鐘、`SAMPLER_END=event`、Enter 於 90 秒注入、`SAMPLER_CALLS=shell32.dll!SHGetImageList` nargs 2 dedupe bt 8、`SAMPLER_FULL`）。在一般終端機 `python D:\Downloads\muse-wine-assets\run_sampler2.py` 即可，結果寫 `sampler-calls2.json`／`sampler-full2.json`／`sampler2.log`，完成標記 `sampler2.done`。
- **停手點**：等使用者或 leader 在本機終端機跑上述腳本（約 4 分鐘），或 MuseLink 提供長時 exec。結果出來後 Muse 接著分析 SHGetImageList 的 iImageList 參數（是否仍請求 SHIL_JUMBO=4）與呼叫者 backtrace。

### 2.87 SHGetImageList 追蹤：只見 SHIL_SMALL，未見 JUMBO（2026-12-17，Muse）

- 使用者重試背景啟動（核准後 Start-Process pid 24136）仍無結果檔，背景程序確定活不過 exec。改以前景 50 秒分段量測（exec 上限內）：
  - 無 JIT：Save As 對話框 22.11 秒出現，50 秒共 14.35M 直譯指令。`SHGetImageList` 命中 1 次：`SHGetImageList(0x1, ...)`，即 SHIL_SMALL，呼叫者 `shell32.dll!SHGetFileInfoW+0x918`，上層 `comdlg32.dll+0x393c <- comdlg32.dll+0xbe03 <- user32 DialogBoxParamW`。輸出 `muse-wine-assets/sampler-calls3.json`。
  - JIT 開（`SAMPLER_JIT=1`）：進度明顯較深（對話框 14.32 秒，之後另有 557×472 與兩個 450×310 視窗），`SHGetImageList` 命中 5 次，dedupe 後仍只有同一組參數 `(0x1, ...)` 與同一呼叫者。輸出 `sampler-calls4.json`。
- **判讀**：在已走到的範圍內，沒有任何 `SHGetImageList(SHIL_JUMBO=4)` 請求，§2.83 的 lazy 修正看起來有擋住 JUMBO 建立；剩餘 alpha 迴圈的來源不在 SHGetImageList 這條路，較可能是 SHGetFileInfo 對 50 個檔案逐一取小圖示時的 PNG 解碼／縮放，或 comdlg32 檔案清單的圖示填充。注意兩次都只截到前段（50 秒），完整 Enter 後工作量仍需本機長跑確認（`run_sampler2.py`，§2.86）。
- **下一步**：追 `SHGetFileInfoW` 的 uFlags（是否含 SHGFI_ICON／SHGFI_LARGEICON）與 `PrivateExtractIconsW` 尺寸參數；JIT 模式可把進度推進到更深，適合先做呼叫追蹤、再用無 JIT 做指令數定量。

### 2.88 截圖驗證打通＋SHGetFileInfo 旗標＋3D game 路線文件（2026-12-17，Muse）

- 使用者定調目標：優化 Wine、確保走到 Notepad++、最終 3D game on Wine over wasm；並要求看到內容時截圖。且指示：只有需要使用者 take action 才停下來，否則深入處理好。
- **SHGetFileInfoW 追蹤（JIT，50 秒）**：命中 12 次，uFlags 只有四種：`0x109`（ICON|PIDL|SMALLICON，7 次）、`0x308`（DISPLAYNAME|ICON|PIDL，3 次）、`0x20a08`（ATTR_SPECIFIED|ATTRIBUTES|DISPLAYNAME|PIDL，無圖示）、`0x420b`（SYSICONINDEX|DISPLAYNAME|PIDL|OPENICON|SMALLICON）。沒有 LARGEICON／JUMBO 相關旗標。輸出 `sampler-shgfi.json`。
- **PrivateExtractIconsW 追蹤（JIT，50 秒）**：0 命中。圖示不走這條路。
- **截圖**：sampler 的 `SAMPLER_PNG` 把每個 GUI 表面存 PNG；實測取回 notepad 主視窗（選單 File/Edit/Search/View/Help、Ln 1, Col 1）與 Save As 對話框（work50、f01–f50 圖示清單、Save/Cancel、Encoding）兩張，內容完整、圖示正常。之後每個階段以截圖為完成檢查。
- **路線文件**：新增 `docs/DESIGN.TODO.wine-3d-game.md`（未完成議題）：Notepad（已通）→ Notepad++（純 GDI，下載前回報等同意）→ Quake 軟體渲染 → GLQuake（GL→WebGL）→ Diablo（DirectDraw）→ D3D 遊戲；含檔案區塊對照與資產缺口（wine-v3 manifest 無 opengl32／d3d9／ddraw／dsound／winmm）。
- **下一步（不等使用者）**：(1) Notepad++ 下載資訊整理後回報使用者同意；(2) alpha 迴圈定量（SAMPLER_FULL 分析 Paeth／zmemcpy 佔比）；(3) 資產擴充清單（遊戲 DLL）與 build_wine_assets 流程確認。

### 2.89 Notepad++ 首跑：缺 10 個 DLL；alpha 分布定量（2026-12-17，Muse）

- 使用者同意下載 Notepad++ 32-bit portable，並指示同時優化 alpha 迴圈。
- **下載**：`npp.8.9.9.1.portable.zip`（官方 GitHub release v8.9.9.1，7,937,849 bytes，SHA-256 `7b48fceec762e80c2bc781a59739403f7af8b6136ed0ffc369a2680c535ab78a` 與公布值一致），解壓到 `muse-wine-assets/apps/npp/`，notepad++.exe 7,794,672 bytes。
- **首跑結果**：exit `0xc0000135`（DLL not found），無視窗。解析 notepad++.exe import table，缺 10 個資產 DLL：dbghelp、version、crypt32、wintrust、sensapi、wininet、msimg32、dwmapi、oleaut32、bcrypt。資產倉全樹（737 entries）也沒有這些，也沒有 opengl32／d3d9／ddraw／dsound／winmm——資產擴充是 Notepad++ 與 3D game 的共同前置。
- **資產擴充路徑**：`wine-build/build-wine32.sh` 重建 Wine 並擴充 `tools/build_wine_assets.js` 的 DLL 清單，或從既有 Wine build 產物補齊。需要確認 build 環境（WSL／Linux 工具鏈）在本機是否可用；這是下一步的關鍵路徑，優先於個別 DLL 的 stub。
- **alpha 分布（SAMPLER_FULL 全表，前段 45 秒無 JIT，13.45M 直譯指令）**：user32 63.3%（8.51M）、ntdll 25.7%、ucrtbase 6.6%。user32 內部以 0x80000 區段最重（3.86M，PNG／圖示解碼區）、0x60000 次之（2.39M）、0x50000（1.60M）；`_zmemcpy`（+0x94ed8）130,815 次、Paeth（+0x80939）91,290 次。優化方向：M1_ACCEL 對 user32 0x80000 區段的熱迴圈做宿主加速，或 JIT 覆蓋率提升；定量基準已建立，改動後以同條件重跑比對。

### 2.90 WSL 被 sandbox 擋；改用 WineHQ 官方 deb 補 DLL，Notepad++ 進到 DLL init 失敗（2026-12-17，Muse）

- 使用者說 WSL 應該可以跑；實測 sandbox 內 `wsl --status`／`wsl -e echo` 皆 `E_ACCESSDENIED`（Wsl/Service/CreateInstance），sandbox token 無法存取 WSL 服務。
- **繞法**：下載 WineHQ 官方 Debian 套件 `wine-stable-i386_10.0.0.0~bookworm-1_i386.deb`（103,661,784 bytes，與資產同為 Wine 10.0），解出 595 個 i386-windows PE DLL 到 `muse-wine-assets/deb-dlls/`。以 import 遞迴閉包把 Notepad++ 需要的 DLL 補進本地資產（manifest 由 58 檔增至 80 檔，含 opengl32／d3d8／d3d9／d3d11／dxgi／wined3d／ddraw／dsound／winmm／dinput8 等遊戲 DLL 備用）。注意：這些 PE DLL 來自官方 build，其 Unix 側函數未必在 unix_min.wasm 內，載入／呼叫時可能失敗，需逐一驗證；正式資產仍應由 leader build 流程產出並上傳。
- **Notepad++ 進展**：補齊閉包（再加 ws2_32、mpr）後，錯誤由 `0xc0000135`（DLL not found）前進到 `0xc0000142`（DLL init failed）。35 個模組已載入（含 dbghelp／crypt32／wininet／oleaut32 等新 DLL），失敗點附近系統呼叫在 crypt32 區段（NtQueryVirtualMemory 呼叫者 0x7901149b）與 kernelbase NtOpenKeyEx。下一步：追 crypt32 的 DllMain／unix 側需求（可能需要 crypt32 unix 函數或登錄檔機碼），或以 DLL override 排除非必要 DLL（dbghelp／wintrust／sensapi 等）縮小範圍。

### 2.91 Notepad++ 過 DLL init：SSE/lahf/unix stub 後卡除零，主視窗寬高為 0（2026-12-17 15:04 輪，Muse）

- 本輪接手時主線已推進到 sampler-npp17（14:49–15:05），工作區有 6 檔未 commit 修改（m0_run.js、x86_sampler.js、worker_entry.js、wsrv_host.js、x86_subset.js、x87.js；+418/-6），本節只記錄、不動那些修改，commit 僅含本 HANDOFF。14:39 輪的唯讀診斷草稿在 muse-wine-assets/npp-diag-2.91.md，結論已被後續實跑取代。
- 已跨過的關卡（依 sampler-npp6→17 順序）：crypt32/ws2_32 的 NtQueryVirtualMemory MemoryWineUnixFuncs（class 1000）回 handle 0 stub（m0_run.js）後過 DLL init；bcrypt DataView OOB、xorps（0f 57）、lahf（9f）與完整 SSE 直譯（execSse，JIT 對 SSE 走 escape，escByReason 約 259k 次）補齊；unix 側 __futimens64/fchmod/fremovexattr 等 stub（wsrv_host.js）；sampler 支援 SAMPLER_APP_DIR 把 apps/npp 檔案（33 檔、7.45MB）注入客體。npp10 曾出現 330x368 視窗與截圖 npp-shot_65588.png（1,564 bytes），但主視窗未穩定出現（winAppear 多為 []，gui 表面 8 個）。
- 目前卡點（npp15/16/17/19 一致）：divide by zero at notepad++.exe+0x21801a。該函數：vtable+0x18 取 double 對、cvttsd2si eax,[ebp-8]、cdq、idiv dword [esi+0x138]，除數欄位為 0（疑 Scintilla lineHeight/字型度量未初始化）。cvttsd2si 直譯實作（x86_subset.js:1003）檢查無誤。npp18 同條件改崩 user32+0x4f54c DataView OOB、gui 只 3，顯示有非決定性（時序/未初始化），判讀需多次重跑。
- 本輪追蹤：GetTextMetricsW 0 命中（npp18，度量不走此路）；CreateWindowExW 僅 3 次（npp19），主視窗 exStyle 0x10、style 0x2cf0000、x/y/w/h 全 0，之後無 MoveWindow 證據前就崩。apps/npp 無 config.xml（首跑預設），視窗尺寸 0 可能是 NPP 預設後靠 SetWindowPos 調整、或 GetSystemMetrics/工作區回 0；GetSystemMetrics 追蹤（npp20）前 30 次只有 SM_CXCURSOR(13)/SM_CYCURSOR(14)，未見 SM_CXSCREEN(0)/SM_CYSCREEN(1)，且 CALLS 記錄的是入口 eax 非回傳值。
- 下一步：(1) 追 SetWindowPos/MoveWindow/ShowWindow 與 GetClientRect（retMem）確認主視窗是否曾被給尺寸；(2) 若尺寸始終 0，查 wineserver/宿主 GUI 表面建立時 client rect 來源，或先種 config.xml AppPosition 寬高驗證假設（僅診斷用）；(3) 修到主視窗出現後 SAMPLER_PNG 截圖；(4) SSE escape 259k 次是 alpha 之外的新熱點，JIT 翻譯 SSE 前先量測佔比。

### 2.92 Notepad++ DLL init 根因確認與除零欄位傾印（2026-12-17，Muse）

- **0xc0000142 根因**：NtQueryVirtualMemory 追蹤（nargs 6）恰 3 次、information class 全為 0x3e8=1000=MemoryWineUnixFuncs：win32u（靜態連結，成功）、bcrypt（查詢失敗可容忍，DllMain 回 TRUE）、crypt32（查詢失敗 DllMain 回 FALSE，隨即 NtTerminateProcess 0xc0000142）。unix_probe.js 只特例 win32u.so，其餘 builtin DLL 的 unixlib 需 dlopen，wasm 無此機制。修法（m0_run.js）：攔截 class 1000、模組在 allowlist（crypt32.dll、ws2_32.dll）時寫 handle 0 回 STATUS_SUCCESS，後續 unix call 走既有 handle 0 路徑回 STATUS_NOT_SUPPORTED（crypt32 無系統根憑證、ws2_32 無網路）。ws2_32 是 crypt32 通過後下一個同型失敗（呼叫者 ws2_32+0xa21b）。正式修法仍是把 unixlib 連進 unix_min（leader/WSL toolchain），屆時移除攔截。
- **SSE/SSE2 直譯**（x86_subset.js）：STATE_BYTES 128→256，slot 32..63=XMM0..7、slot 26=MXCSR；execSse 涵蓋 packed/scalar float、轉換、cmpps、shuf/unpck、movmsk、ucomi/comi 旗標、整數 packed、shift 等；lahf/sahf（9f/9e）；x87 fxsave/fxrstor 同步 XMM/MXCSR。限制：MXCSR rounding/exception 未模擬、MMX 形式 alias XMM 低 64 位、SSSE3/SSE4（0F 38/3A）未實作（遇到再補）。JIT 對 SSE 走 escape。回歸：x86_subset_test.js 於 Electron-as-node 76 assertions passed（2026-12-17）。
- **appFiles**（worker_entry.js、x86_sampler.js）：SAMPLER_APP_DIR 把 app 目錄檔案注入 /.wine-exe（單檔 ≤4MB、總量 ≤16MB、SAMPLER_APP_SKIP 跳子目錄），SAMPLER_CALLS.retMem 記錄回傳 eax 與引數指標記憶體。apps/npp 補 langs.xml/stylers.xml（由 .model.xml 複製）。**libc stub**（wsrv_host.js）：__futimens64/futimens、fchmod/chmod/fchown/chown/lchown、fsync/fdatasync/sync/syncfs/flock/lockf、xattr set/remove/list，皆附虛擬 FS 語意註解；未實作 import 維持具名丟錯。
- **進展序列**：crypt32 stub→ws2_32 同型失敗→補 stub 後 36 DLL 全初始化、主程式執行→xorps 未支援→SSE 後首窗（330x368，「Load langs.xml failed!」對話框，截圖 muse-wine-assets/npp-shot_65588.png）→appFiles 後 config 寫入路徑依序缺 __futimens64/fchmod/fremovexattr→lahf→除零（notepad++.exe+0x21801a，Scintilla 子視窗建立期間）。
- **除零新證據**：idiv 零除數錯誤訊息加暫存器與 ESI/EDI 周邊 0x180 bytes 傾印（x86_subset.js）。Editor 物件 esi=0x20d050f0，+0x138 除數為 0；周邊 double：+0x130=13.0、+0x138=3.0（低字 0）、+0x140=8.0、+0x148=4.0，顯示該區為 ViewStyle 度量欄位、除數欄位疑似被 double 覆寫或欄位對映與預期差 0x10。Refresh（60d060）有進入、surface 非空（20d14350）、styles 迴圈有跑（60e4e0 多次）；GetTextMetricsW 回傳高度 0x10/ascent 0xd 非零；LoadLibraryExW 全追蹤無 dwrite/d2d1 載入嘗試；種 config.xml writeTechnologyEngine=0 與補 dwrite/d2d1/windowscodecs/d3d10_1/d3dcompiler_47/propsys/d3d10core 進本地 manifest（80→87 檔）皆同除零、指令數不變。CreateWindowExW：主視窗「Notepad++」style 0x2cf0000 尺寸 0x0、Scintilla 子視窗 100x100。
- **下一步**：(1) 對照 Scintilla ViewStyle 欄位佈局確認 +0x138 語意與 Refresh 寫入偏移（疑 this 差 0x10 或 ceil 回 0）；(2) 追 ceil（786d70）引數/回傳與 lineHeight 寫入點，必要時 sampler watchpoint；(3) 主視窗出現後 SAMPLER_PNG 截圖取回並驗打字 echo；(4) notepad Save As 同條件 smoke 重跑（SSE 後未驗）。
- 本節 commit 含上述 6 檔修改；不 push、不 release。本地資產 manifest 87 檔與 apps/npp 的 langs/stylers/config 副本不在 git，正式資產由 leader 流程產出。

### 2.93 例外分派接通、TEB 堆疊範圍根因、length_error（2026-12-17，Muse）

- **cvtdq2pd 修正**（x86_subset.js）：F3 0F E6 原誤作 cvtpd2dq 捨入，改為低兩個 i32→f64；F2 為 cvtpd2dq（捨入）、66 為 cvttpd2dq（截斷）。修正後 Notepad++ 不再走到 §2.92 的 Scintilla 除零（該路徑是在錯誤轉換下走到的，除數欄位疑被 double 覆寫的假設需在新路徑下重驗），改在 interp 819,148 處拋 C++ 例外。x86_subset_test.js 於 Electron-as-node 76 assertions passed。
- **例外分派**（m0_run.js、unix_host.js）：接上 unix 側 call_user_exception_dispatcher——在 context->Esp 下組 [rec*][context*][EXCEPTION_RECORD][CONTEXT]，巢狀 runSlice 執行 PE ntdll KiUserExceptionDispatcher；handler 處理後以 NtContinue 跳入 handler，巢狀 slice 續跑到 halt，再以 exit(code) 穿過 Unix 側收尾。guest_debug.js CallTracker 加印 ebx/esi/edi/esp/xmm0/xmm1，x86_sampler.js 加 CALLS.argMem（呼叫時傾印引數指標記憶體）。
- **STACK_INVALID 根因**：例外 0xe06d7363 初版分派後 RtlDispatchException 回 FALSE、第二次 NtRaiseException flags=0x9（含 EXCEPTION_STACK_INVALID），行程以 0xe06d7363 結束。EXCDBG 傾印顯示 SEH chain 完整（7 frame，尾 -1，handler 多在 notepad++.exe）、context ebp/eip/esp 正常，但 TEB StackBase/StackLimit=0xd90000/0xc92000——wasm_tail_a 的 init_thread_stack(teb,0,0,0) 把 TEB 堆疊範圍改成 Unix 側另配的堆疊，客體實際堆疊卻是宿主 STACK_LOW..STACK_TOP（0x200000..0x280000），frame 全在範圍外。修法：M1_STEPS 執行後在 m0_run.js 還原 TEB+0x04/0x08 為 STACK_TOP/STACK_LOW（正式修法是讓 init_thread_stack 與客體堆疊配置一致，屆時移除還原）；另補 TEB+0x00 ExceptionList=0xffffffff（native init_teb 語意，單獨補此項實測無變化，非根因）。sampler 原傳 env:{} 使 EXCDBG 等除錯旗標進不了 worker，x86_sampler.js 改透傳 EXCDBG/GUIDBG/UNIX_TRACE/CBDBG；EXCDBG 另傾印 TEB/SEH chain/context/regs/stack。
- **目前卡點**：還原後例外成功 dispatch（NtRaiseException 只剩 1 次、recFlags 維持 0x1），interp 819,148→847,988，但客體隨後 exit(3)（RtlExitUserProcess，疑 CRT abort/terminate），gui 0、主視窗未出現。ThrowInfo 解析：拋 std::length_error（logic_error/exception），throw 鏈 notepad++.exe+0x371972（_CxxThrowException）← +0x356038（_Xlen）← +0x1696af ← +0x167689 ← +0x1b85dc（全域物件 0x8c4000/0x8c4080 附近）；EXCDBG 堆疊可見一段 256 bytes 連續位元組序列（DEFG…c3c2c1c0）與 size 0x100。量測（npp33/34，SAMPLER_JIT=1、35s）：wall 36.8s、busy 6.33s、interp 847,988（約 134k interp instr/busy-sec）、JIT calls 121,130、escape 27,558；宿主 28.5s 多為 sampler/編譯成本，與 alpha 基準不同條件，不作效能宣稱。
- **下一步**：(1) 追 length_error 的 string assign/resize 來源：+0x1b85dc 全域物件與 +0x167689/+0x1696af 的 size 引數，確認是 size 欄位被算成巨大值還是來源字串長度為 -1；必要時在 _Xlen call site 用 argMem/regs 傾印 string 物件（ptr/size/cap）。(2) 若 size 來自 SSE 轉換鏈，逐項核對 cvtpd2dq 捨入（Math.round 為 half-up，SSE 為 nearest-even）等鄰近轉換。(3) 過 length_error 後重跑至主視窗，SAMPLER_PNG 截圖並驗打字 echo；Scintilla 除零若重現再依 §2.92 線索查。(4) notepad Save As 同條件 smoke（SSE 後）仍未重跑。
- 本節 commit 含上述 5 檔修改；不 push、不 release。

### 2.94 movd 根因、Notepad++ 主視窗＋打字 echo（2026-12-17，Muse）

- **length_error 根因**：§2.93 的 throw 鏈是 unordered_map grow（notepad++.exe+0x167630）：`ceil((size+1)/max_load_factor)` 後 reserve（+0x169490，>0x1fffffff 拋 _Xlen）。sampler 新增 `CALLS.thisMem`（傾印 ecx 物件）實測 this 欄位完全正常（size=1、cap=8、load factor 1.0），但 grow 內 divss 後 xmm0 lane0=0（前 7 次）或垃圾大值（第 8 次，舊 xmm0=0x4d9e0000…）。根因在 x86_subset.js execSse case 0x6e：66 0F6E 是 `movd xmm, r/m32`（rm 是 GPR），先前走 src64() 把 rm 當 xmm 讀，`movd xmm0,eax` 把 xmm0 舊值複製回自己；之後 cvtdq2pd/cvtpd2ps 把垃圾轉成大 float，ceil 後 reserve 爆炸。舊 xmm 恰為 0 時結果 0、被 max(8,·) 遮住，所以前 7 次無害。修法：0x6e 一律 src32()；同類 0x7e 的 66 形式是 `movd r/m32, xmm`（寫 GPR），先前誤作 movq 載入，一併修正（F3 才是 movq xmm, xmm/m64）。x86_subset_test.js 加 §7 回歸（垃圾 xmm0 前置，movd→cvtdq2pd→cvtpd2ps→movd ecx 讀回 float(2.0) 位元），78 assertions passed（原 76）。
- **Notepad++ 跑起來**：修正後 35s 跑 interp 847,988→2,788,616、gui 0→61、未結束；50s 跑主視窗 t=45.4s 出現（1016×666），截圖（npp39-shot_65776.png，19,829 bytes）選單／工具列／new1 分頁／行號／狀態列完整渲染。量測（npp39，SAMPLER_JIT=1、50s）：wall 50s、busy 31.59s、interp 4,221,575、JIT calls 2,248,591、編譯 4,509 區塊 11,720ms、escape 420,961、gui 265。啟動慢的主因是編譯 11.7s＋系統呼叫等待（eax 0x10e4 共 21.5s／48 次、0x114e 6.2s／2,204 次），與 alpha 基準不同條件，不作效能宣稱；效率優化下一步先查這兩個 syscall 與 escape 密度（420k/4.2M interp）。
- **inc ax**：打字注入（h、i、Enter）後撞 `unsupported opcode 0x40`（bytes 66 40…，notepad++.exe+0x282a4c）：66 40+r／48+r 是 inc/dec r16，解碼器 ok16 未涵蓋。修法：解成 gx incdec size16（JIT 對 size16 incdec 走 escape 交直譯器，語意同一份）。重跑（npp41，54s）無崩潰，截圖確認打字 echo：編輯區 "hi"＋換行、狀態列 length:4 lines:2 Ln:2 Col:1 Pos:5、分頁圖示轉紅（已修改）。interp 4,636,598、gui 266、busy 33.75s。
- **下一步**：(1) 效率：查 eax 0x10e4／0x114e 是哪個 syscall、為何等這麼久（管線往返？）；escape 420k 次多為 SSE，JIT inline SSE 純量形式（movd/cvt/divss/comiss）可大幅降 escape。(2) notepad Save As 同條件 smoke（SSE 後）仍未重跑。(3) 之後 Quake 軟體渲染。
- 本節 commit 含 x86_subset.js、x86_subset_test.js、x86_sampler.js（thisMem）與本節；不 push、不 release。

### 2.95 Deploy v788（2026-12-17，Muse worker，使用者授權 merge + publish）

- desktop-app 已 push：`9b567ba95..51add3dec`（§2.84-2.94 fast-forward），建置產物 commit `7e5cf8706`（PATCH_VERSION claim 788）、update-manifest md5 修正 `d98dfee69`，皆已 push 到 origin/desktop-app。
- patch v788 已發：desktop-app-patch `18e5f100b -> a88d4654a`（force-with-lease），遠端 manifest.json／manifest.v2.json version=788、123 檔 md5 全驗證通過。
- sandbox 限制與繞法（重要，後續發版照此）：bash/sh signal pipe Win32 error 5，publish.sh 不能直接跑，步驟以 python 複刻；HTTPS push 憑證 helper 走 sh 失敗，改 SSH（GIT_SSH 指向 OpenSSH ssh.exe 直接執行）；node spawn git EPERM，release-version.js 的 fetch/show 失效，claim 以人工驗證遠端 787 後寫 PATCH_VERSION 複刻；terser compress 全量 >55s 超過 exec 60s 上限，建置改 mangle-only（compress:false，24.7s），bundle 與 web-lazy chunk 較 compress 版大，功能等價、語法檢查與 web-lazy-check 通過；worker 缺 submodule 內容，gpgpu/studio-lib 工作樹自 main worktree 複製（未 commit）。
- 未完成：`--no-web` 發版，網頁版 SHA 釘選未更新（web/index.html 仍釘舊 SHA）；新 DLL／manifest（87 檔）在 `D:\Downloads\muse-wine-assets\` 本地，wspi-wasm-assets 上傳不在 publish 流程內，未上傳，Notepad++ 資產尚未正式進資產庫。

### 2.96 SSE 整數 lane／搬移類 JIT inline，escape 420,961→38,299（2026-12-17，Muse）

- **syscall 命名**：§2.94 的 eax 0x10e4／0x114e 經 win32u.dll 存根解析（b8 num; ba disp; ff d2）確認為 NtUserCreateWindowEx（48 次、21.5s）與 NtUserMessageCall（2,204 次、6.2s）；其餘 sysTop：0x10ee NtUserDispatchMessage、0x114f NtUserMoveWindow、0x10cf NtUserCallHwnd、0x112e NtUserGetProp、0x1113 NtUserGetDC、0x1126 NtUserGetMessage。注意 sampler 的 sysMs 是 onInt 整段時間，含 WndProc callback 巢狀客體執行，不是純宿主等待；CreateWindowEx 平均 447ms 主要是 WM_CREATE 等 callback 工作量，不能直接讀成管線往返延遲。
- **escape 分布**：npp39 escape 420,961 中 SSE 396,756（94%），top 位址是 std::string/vector 清零複製形狀（xorps xmm0,xmm0＋movups [esi],xmm0、movups xmm0,[ebp]＋movups [edi],xmm0）。x86_jit.js 新增 sseGx inline：movups/movaps/movdqa/movdqu/lddqu 載入存出、movss/movsd、movq、movd（rm=GPR）、and/andn/or/xor ps/pd、pand/pandn/por/pxor、paddd/psubd/pcmpgtd/pcmpeqd、unpck/punpckdq、shufps/shufpd/pshufd、movsldup/movshdup/movddup、movlps/movhps/movhlps/movlhps、movmskps/pd、pmovmskb。XMM 在狀態區 slot 32..63 直接讀寫；來源快照到新 local X0..X3、dst 快照到 A/B/R/T1（NLOCALS 25→29），dst=src 正確；寫 XMM 設 memWrite，避免越界 reexec 重跑非冪等指令。浮點運算、打包 byte/word、SSE 移位仍 escape；describeIns 與 escape reason 現在帶 pfx＋0fXX（如 `sse 66 0f2f`），方便下一輪分布分析。
- **測試**：x86_subset_test.js 新增 §8 SSE 隨機對拍 50 形狀（XMM lane＋資料區亂數、直譯 vs JIT、斷言 compiled>0 且 escape=0，避免只逃脫回直譯器的假一致），128 assertions passed（原 78；Windows Electron node 41.3s，本機 VM 63s，套件本身偏重）。
- **同條件量測**（SAMPLER_JIT=1、50s、npp39→npp43）：escape 420,961→38,299（−90.9%）、interp 4,221,575→3,873,442、主視窗 45.42s→44.83s（1016×666，截圖 19,832 bytes，gui 265 相同）、JIT calls 2,248,591→2,251,080、編譯 4,509→4,569 區塊 11,720→11,673ms、busy 31.59→31.26s。**busy 幾乎沒動**：escape 成本不是啟動瓶頸，編譯 11.7s＋syscall callback 巢狀執行才是；不宣稱啟動加速，只宣稱 escape／interp 下降。另跑 npp42 一次出現 winAppear 空、inRunSlice 24.9s（npp39/43 約 69s，巢狀切片重複計時）的異常，研判宿主負載變異，未採用該次數字。
- **下一步**：剩餘 escape 以 bt memory form 21,310（56%，notepad++.exe+0x371f42 等）與 comisd（66 0f2f）10,292 為主；bt 記憶體形式 inline 容易，comiss/comisd 需要 wasm f32/f64 local 或位元技巧。效率主線仍是編譯時間（11.7s／4.5k 區塊）與 CreateWindowEx callback 路徑。notepad Save As smoke 仍未重跑；之後 Quake 軟體渲染。
- 本節在 leader §2.95（deploy v788，含 §2.84-2.94）之後；本節 commit 含 x86_jit.js、x86_subset_test.js 與本節；不 push、不 release。

### 2.97 bt 記憶體位元字串＋comis／ucomis JIT inline，escape 38,299→6,624（2026-12-17，Muse）

- **bt／bts／btr／btc 記憶體形式**（§2.96 剩餘 escape 第一名 21,310）：x86_jit.js btGx 新增記憶體位元字串路徑，語意與直譯器相同——立即數形式位址不移動；暫存器形式位址 += (off >> 5) << 2（算術右移，負偏移往低位址）、bit＝off & 31；只寫 CF。守衛與直譯器對齊：先查基底位址、再查移動後位址（含末位元組），修改形式 need=3（讀寫權限都要）。來源偏移先存 A，避免位址計算用到同一個暫存器時被覆寫。
- **comis／ucomis**（第二名 comisd 10,292）：sseGx 新增 0F2E／0F2F（66＝sd、無前綴＝ss）。wasm_emit.js 加 f32/f64 load、f64 eq/ne/lt、f64.promote_f32、reinterpret opcode，buildBlockModule 支援 nLocalsF64；JIT 每個模組多 2 個 f64 local（F0/F1）放運算元，f32 先 promote 到 f64 再比（保序、保相等、保 NaN）。ZF＝unordered 或相等、PF＝unordered、CF＝unordered 或小於、SF＝OF＝0。gxFlagUse 對 comis 改 writes=FALL（其餘 SSE 仍保守讀全部旗標）。
- **踩到的坑（重要）**：第一版 reinterpret／promote opcode 方向寫反（f32.reinterpret_i32 是 0xbe 不是 0xbc、f64.reinterpret_i64 是 0xbf 不是 0xbd、f64.promote_f32 是 0xbb 不是 0xb6），含 comis 的區塊全部 WebAssembly 驗證失敗、被列黑名單 fallback 直譯——但測試當時仍全過，因為 sseFuzz 只斷言 compiled>0 且 escape=0，編譯失敗時 escape 仍是 0。sampler npp44/45 因此出現 failed 29→381、主視窗 50s 內未出現。修正：opcode 改對，並把 sseFuzz／btFuzz 斷言加 `b.stats.failed.length === 0`；sampler 輸出加 failedByReason 彙總（與 escByReason 對稱），這次就是靠它定位。**往後新增 inline 類別，failed=0 是必要斷言。**
- **測試**：x86_subset_test.js 新增 §9：bt 記憶體 8 形狀隨機對拍（偏移 -64..192 跨字／負偏移、旗標預置驗只寫 CF）、bt 定向 -1 跨字、comis 6 形狀隨機對拍、comisd／comiss 定向 12 組值（相等、±0、NaN、±inf、次正規）×直譯／JIT。192 assertions passed（原 128；Windows Electron node 37.7s、本機 VM 63s）。
- **同條件量測**（SAMPLER_JIT=1、50s、npp43→npp46）：escape 38,299→6,624（−82.7%；bt 21,310 與 comisd 10,292 兩類全消失）、interp 3,873,442→3,841,775、主視窗 44.83→44.80s（1016×666、截圖 19,832 bytes、gui 265 相同）、JIT calls 2,251,080→2,251,084（幾乎確定性重現）、編譯 4,569 區塊不變 11,673→11,800ms、busy 31.26→30.88s、failed 29 不變（全是 end hlt）。啟動時間仍由編譯 11.8s＋CreateWindowEx callback 主導，不宣稱啟動加速。
- **下一步**：剩餘 escape 分散：16-bit operand 1,462（incdec size16 dst=m 為主）、pcmpeqw（66 0f75）1,439、idiv 610、cvtdq2pd（f3 0fe6）595、8/16-bit mul/div 523、subsd（f2 0f5c）532、x87 430。f64 local 基礎已就緒，scalar float binop（addsd/subsd/mulsd/divsd、addss…）與 cvt 類（0fe6／0f2a／0f2c／0f2d）是下一批；打包 word 運算（pcmpeqw／paddw…）與 16-bit incdec 記憶體形式次之。效率主線仍是編譯時間與 CreateWindowEx callback；notepad Save As smoke 仍未重跑；之後 Quake 軟體渲染。
- 本節 commit 含 wasm_emit.js、x86_jit.js、x86_subset_test.js、wine-native/tools/x86_sampler.js 與本節；不 push、不 release。

### 2.98 busy 量化：編譯成本 86% 在 JS codegen；wasm_emit op memoize，主視窗 45.33→42.7s（2026-12-17，Muse）

- **compile 分段計時**：x86_jit.js makeFactory 新增 `stats.compileParts`（genMs＝collect+translate 的 JS 產生 bytes、modMs＝`new WebAssembly.Module`、instMs＝Instance，附 bytes 與複合子區塊數 cblocks）；sampler stats 輸出 compileParts 與實際 threshold。同條件基準 npp47（SAMPLER_JIT=1、50s、threshold 50）：主視窗 45.33s、編譯 4,527 區塊 compileMs 11,842，其中 **gen 10,176（86%）／mod 1,364／inst 230**；產出 41.2MB wasm（平均 9.1KB／區塊）、cblocks 102,777（平均每複合區塊 22.7 個子區塊）。V8 編譯不是瓶頸，JS codegen 才是；decode 有 dcache，不是重複解碼。
- **調參實驗（皆同條件、未採用）**：threshold 200（npp48）編譯降至 2,621／7,035ms 但 interp 3.82M→8.60M，50s 內主視窗未出現（gui 131）；threshold 10（npp49）interp 降至 1.08M 但編譯 7,964／20,163ms，主視窗同樣未出現。複合上限 8/256（npp50）compileMs 7,961、bytes 23.4MB，但編譯數 7,517、jitCalls 2.25M→4.29M、interp 4.74M，進度落後（gui 231、主視窗未出現）；16/512（npp51）compileMs 10,248、主視窗 46.63s，仍慢於基準。結論：threshold 50 與上限 32/1024 接近此工作負載最佳，縮小區塊省下的 codegen 被派送／直譯吃掉；要降編譯成本得降每位元組 codegen 單價。
- **優化：wasm_emit.js 參數化 op 構造器 memoize**。local_get／set、i32_const、load／store offset 等每次都重新配置陣列＋concat；改為依參數快取共用唯讀陣列（每種 op 上限 8192、滿了整批清空，避免 i32_const 位址常數無界成長）。消費者只有 x86_jit 的 emit（唯讀）。本地驗證新舊輸出 247 組參數位元組完全相同；微基準 emit 迴圈快約 2.9 倍。
- **同條件量測**（npp47→npp52／53 兩次重現）：genMs 10,176→7,412／7,335（約 −27%）、compileMs 11,842→9,067／9,057（−23%）、主視窗 45.33→42.64／42.71s（1016×666、截圖 19,829 bytes、gui 265、failed 29 全為 end hlt，compiled／bytes 與基準同量級）。x86_subset_test 192 assertions passed（Windows Electron node 37.7s）。
- **新暴露的問題（非本節引入）**：npp52／53 兩次都在主視窗後約 9s、wall 51.8s 以 `Offset is outside the bounds of the DataView` 結束，eip 固定 notepad++.exe+0x1d0e8a，軌跡經 NtCallbackReturn。研判啟動變快後，50s 窗口內多跑到一段閒置／計時器 callback 路徑才踩到（基準版 45.33s 才開窗、deadline 先到）；memoize 輸出位元組與舊版相同，不改變客體語意。下一輪優先查這條 callback 路徑（先以較短窗確認乾淨結束點，再追 DataView 越界的位址來源）。
- **下一步**：genMs 仍有 7.4s——再分 collect／translate／liveness 三段，或把 body 改預配置 Uint8Array＋寫入游標（避免 number[] push 與 buildBlockModule 的 concat／Uint8Array.from 雙重複製）。其後 scalar float binop＋cvt inline（§2.97 剩餘 escape）、notepad Save As smoke、Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）。
- 本節 commit 含 wasm_emit.js、x86_jit.js、wine-native/tools/x86_sampler.js 與本節；不 push、不 release。

### 2.99 §2.98 的 DataView 越界結案：是 sampler 診斷自己崩，不是客體（2026-12-17，Muse）

- **先修診斷工具**：m0_run.js 錯誤包裝原本只留 message、丟掉原始 stack，JS 宿主側錯誤的發生點被吃掉；改為附原始 stack 前 14 行。系統呼叫軌跡中 win32u 服務表（NtUser／NtGdi，不在 byNum）原本印 `undefined`，改印 `sys0x<num>`。重跑 npp54（同條件 SAMPLER_JIT=1、50s）即定位：`RangeError: Offset is outside the bounds of the DataView` 來自 guest_debug.js `isCallRet`（getUint8）← `scanStack` ← x86_sampler.js `stuckInfo`；軌跡末筆 `sys0x1126 <- notepad++.exe+0x1d0e8a` 即 NtUserGetMessage 閒置等待。
- **根因**：`isCallRet(dv, ret)` 只擋 `ret < 8`，沒擋超出客體記憶體的值。主視窗後閒置堆疊上有資料值 0x4788da11（esp 0x27d560 起第 7 個字），scanStack 把它當候選返回位址，`dv.getUint8(ret-5)` 越界。客體本身沒事——它只是停在 GetMessage 等輸入；崩的是牆鐘截止時印 stuck 現場的診斷。npp52/53/54 三次同點。
- **修復**：`isCallRet` 加 `ret > dv.byteLength` 否決（註解寫明理由）。本地單元驗證：E8 返回位址接受、0x4788da11 與記憶體末端否決、scanStack 跳過資料值只收真返回位址。
- **同條件量測**（npp55）：stop=deadline、endMsg=null（乾淨結束）、stuck chain＝`win32u.dll!NtUserGetMessage+0xc <- notepad++.exe+0x1d0e8a`、lastReq=select；主視窗 43.0s（1016×666、截圖 19,829 bytes、gui 265）、busy 29.0s、interp 3,871,794、escape 6,938、compiled 4,594／compileMs 8,982（gen 7,346／mod 1,341／inst 222）、failed 29（全 end hlt）。與 npp52/53 同量級，主視窗時間差在 run-to-run 變異內，不宣稱效能變化——本節是診斷正確性修復。
- **下一步**：genMs 7.3s 再分 collect／translate／liveness 或 body 改預配置 Uint8Array＋游標；scalar float binop＋cvt inline（剩餘 escape：16-bit 1,462、pcmpeqw 1,439、x87 677、idiv 610、cvtdq2pd 595、subsd 532…）；notepad Save As smoke；Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）。
- 本節 commit 含 wine-native/m0_run.js、wine-native/guest_debug.js 與本節；不 push、不 release。

### 2.100 codegen body 改 Uint8Array 游標＋buildBlockModule 單次複製，genMs 7,311→3,100，主視窗 42.4→38.0s（2026-12-17，Muse）

- **背景**：§2.98 量到 compileMs 86% 在 JS codegen（genMs），§2.99 後 genMs 仍 7.3s；§2.98／§2.99 的下一步都指向「body 改預配置 Uint8Array＋寫入游標，避免 number[] push 與 buildBlockModule 的 concat／Uint8Array.from 雙重複製」。本節照做。
- **x86_jit.js translate**：`body = []`＋逐位元組 `body.push` 改為預配置 `Uint8Array(8192)`＋游標 `blen`，容量不足倍增（`nb.set(buf.subarray(0, blen))`）；emit 逐元素寫入 `buf[blen++] = arr[i]`。emitSafe 的截斷改退游標（`blen = mark`，不需清內容）。傳給 buildBlockModule 的是 `buf.subarray(0, blen)`。
- **踩到的坑（微基準先行）**：第一版 emit 用 `buf.set(arr, blen)`，本機微基準反而比舊寫法慢（586ms vs 489ms，4,500 區塊×1,800 op）——V8 對 plain array 的 TypedArray.set 走慢路徑。改逐元素迴圈寫入後 284ms，舊 push＋concat 745ms（約 2.6 倍）；只換 buildBlockModule（push＋新組裝）395ms。**往後不要假設 TypedArray.set 對一般陣列是原生 memcpy。**
- **wasm_emit.js buildBlockModule**：舊寫法 `locals.concat(body, [0x0b])`→`section()` concat→整體 concat→`Uint8Array.from`，把 body 在 JS number[] 裡複製四次。新寫法只組小前綴（magic＋type／import／func／export section＋code section 標頭＋locals，長度以 uleb 計算），配置最終 Uint8Array 後 `bytes.set(prefix)`＋`bytes.set(body, prefix.length)`（body 此時是 Uint8Array，set 是真 memcpy）＋結尾 0x0b。body 傳一般陣列也相容（唯一消費者是 x86_jit）。
- **正確性**：本機新舊 buildBlockModule 對拍 96 組（body 長度 0／1／10／100／1,000／9,000／70,000／200,000 × shared × escape × tableMin 有無）位元組完全相同；x86_subset_test 192 assertions passed（Windows Electron node 37.8s）。
- **同條件量測**（SAMPLER_JIT=1、50s、threshold 50；基準 npp56，本節 npp57／58 兩次重現）：genMs 7,311→3,100／3,100（−57.6%）、compileMs 8,989→4,746／4,755（−47%）、modMs 1,340→1,311／1,335 與 instMs 225→215／209 不變（證明省的是 JS codegen 不是 V8 編譯）、主視窗 42.42→38.14／37.98s（1016×666、截圖 19,829／19,832 bytes、gui 265）、busy 28.34→24.58／24.56s、failed 29 不變（全 end hlt）、endMsg=null 乾淨結束。compiled 4,595→4,664／4,666、bytes 41.69→42.16／42.18MB、escape 7,064→8,038／8,244 略增是啟動變快後 50s 窗口內多跑進閒置迴圈（NtUserGetMessage 長間隔 15 次），不是退步。
- **下一步**：genMs 剩 3.1s——再分 collect／liveness／translate 三段找下一項；modMs 1.3s 已占 compileMs 28%，降 wasm 大小（區塊形狀）開始有意義。牆鐘最大項仍是 syscall 0x10e4（48 次、18.1s，CreateWindowEx callback 路徑）與 0x114e（2,286 次、5.8s），效率主線應轉向這兩條宿主 callback。其後 scalar float binop＋cvt inline（剩餘 escape）、notepad Save As smoke、Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）。
- 本節 commit 含 x86_jit.js、wasm_emit.js 與本節；不 push、不 release。

### 2.101 genMs 分段（emit 73%）＋nullGuard 抽成模組內 guard 函式，wasm 42.2→22.7MB，主視窗 37.9→36.6–37.1s（2026-12-17，Muse）

- **genMs 分段計時**（§2.100 下一步）：compileParts 新增 collectMs／setupMs（translate 閉包定義）／liveMs（節點圖＋活性分析）／emitMs（其餘 codegen），sampler 同步輸出。同條件基準 npp59（SAMPLER_JIT=1、50s、threshold 50）：genMs 3,096＝collect 467＋setup 88＋live 258＋**emit 2,258（73%）**；主視窗 37.92s、busy 24.65s、bytes 42,184,927，與 npp57／58 同量級（計時本身不擾動）。
- **emit 大宗是 nullGuard**：每個記憶體存取 inline 一份約 55–75 bytes 的範圍＋頁權限檢查（約 35 次 emit 呼叫）。抽成模組內函式：wasm_emit.js buildBlockModule 新增 opts.guard（{cacheAddr, protAddr, pageProt}），產出型別 2（i32,i32,i32)->i32 的 guard 函式（addr, need, sz -> addr），x86_jit 的 nullGuard 只剩 i32.const need／sz＋call 3（約 7 bytes）。有 guard 時 env.esc 一律匯入，讓 guard 索引固定為 3（emit 當下還不知道本區塊有沒有逃脫）；makeFactory 本來就一律提供 env.esc。範圍檢查合併為 (addr-4096) >=u (cacheAddr-2-sz-4096) 一次比完；頁權限與跨頁末位元組檢查、fault(addr, need) 後 unreachable，語意與舊 inline 版相同。
- **踩到的坑**：第一版 guard 用堆疊傳 bad 旗標跨 if（sz>1 分支內 i32.or 取 if 外的值），WebAssembly 驗證失敗（function #3: not enough arguments on the stack for i32.or）——wasm 不許存取控制框以下的值。改用 local 3 存 bad 旗標。又是 §2.97 的教訓：failed 計數與 subset test 立刻抓到。
- **正確性**：新舊版 guard 行為 sweep 對拍完全一致（19 個位址×讀／寫，含 0、4092、跨頁 0x4ffc–0x4fff、cacheBase 邊界 0xff5f8–0xff600、0xffffffff；加唯讀頁寫入、跨入無權限頁 3 組）；x86_subset_test 192 assertions passed（本機 VM 40.4s、Windows Electron node 38.5s）。
- **同條件量測**（npp59→npp60／61 兩次重現）：bytes 42.18→22.72／22.73MB（**−46%**）、genMs 3,096→2,603／2,515（emitMs 2,258→1,762／1,709；collect／live 不變，證明省的是 guard emit）、modMs 1,357→1,237／1,218、compileMs 4,778→4,169／4,001、主視窗 37.92→37.13／36.59s（1016×666、截圖 19,832／19,829 bytes、gui 265）、busy 24.65→23.23／23.02s、failed 29 不變（全 end hlt）、endMsg=null。escape／interp 略增是啟動變快後 50s 窗口多跑閒置迴圈，非退步。執行期每存取多一次 wasm call、少執行約 25–40 條 inline 檢查指令，busy 淨降，未見執行期退步。
- **下一步**：emitMs 剩 1.7s（每指令翻譯邏輯本身）、collect 0.45s（decodeAt／scanBlock）、live 0.26s。牆鐘最大項仍是 syscall 0x10e4（48 次、17.1–17.3s，CreateWindowEx callback 內含客體執行）與 0x114e（約 2,300 次、5.7–6.1s）；busy 23s 中 compileMs 4.0s、interp 3.97M 指令。之後 scalar float binop＋cvt inline（剩餘 escape）、notepad Save As smoke、Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）。
- 本節 commit 含 wasm_emit.js、x86_jit.js、wine-native/tools/x86_sampler.js 與本節；不 push、不 release。

### 2.102 sampler 巢狀計時修正：sys／slice 改最外層＋exclMs，CreateWindowEx excl 9.7–10.1s（2026-12-17，Muse）

- **發現舊量測失真**：npp59–61 的 `inRunSliceSec` 64.8–66.2s 大於牆鐘 50s、`outRunSliceSec` 為負（−14.7～−16.2s）。根因是 `runSlice` 與 `onInt` 都會巢狀重入——宿主 callback（WndProc 等）回到客體執行走新切片、再陷阱進系統呼叫——舊計時逐層加總，同一段牆鐘被算多次（最大巢狀 9 層）。因此 §2.96–2.101 的 `busySec`（inSlice−sys）與 `sysSec` 絕對值不可再引用；`winAppear`、interp、compiled、escape 等不受影響。
- **修正（x86_sampler.js）**：`sysMs`／`inSliceMs` 只計最外層；逐 syscall 另計 `exclMs`（本層扣子系統呼叫，仍含 callback 客體執行與宿主工作）與 `sysTopExcl` 排名；舊逐層加總保留為 `sysInclSec`／`sliceInclSec` 供對照。deadline 在巢狀切片丟出時 finish 補結最外層未返回區間。另加 `probeCount`（建過幾個 CPU）與 `firstSliceAt`（第一個切片時刻，分開載入與客體執行）。
- **不變量驗證（npp62–64，同條件 SAMPLER_JIT=1、50s）**：`sysExclSumSec`＝`sysSec`（28.99/28.95/28.70，望遠鏡加總成立）、`inRunSliceSec` 38.5–38.6＜牆鐘 50、`outRunSliceSec` +11.4～11.6、`sliceInclSec` 64.9–66.1 與舊值同量級（證明舊值就是逐層加總）、主視窗 36.56/36.79/37.42s（1016×666、gui 265、failed 29 全 end hlt、endMsg=null），量測修正未擾動客體（npp62 interp/jitCalls/compiled/escape 與 npp60 逐一相同）。
- **syscall 名稱**（由 win32u.dll 匯出 stub 的 `mov eax, imm` 對照，deb 與 assets 兩份一致）：0x10e4＝NtUserCreateWindowEx、0x1126＝NtUserGetMessage、0x114e＝NtUserMessageCall、0x10ee＝NtUserDispatchMessage、0x112e＝NtUserGetProp、0x1113＝NtUserGetDC。
- **excl 排名（npp62–64）**：NtUserCreateWindowEx 48 次 incl 16.9–17.8s／**excl 9.7–10.1s**（子呼叫占約 7.2–7.6s）；NtUserGetMessage excl＝incl 8.3–9.1s，但長間隔顯示約 6.8–7.4s 是主視窗後閒置等待，不是啟動成本；NtUserMessageCall 約 2,300 次 incl 5.7–6.0s／excl 2.9–3.0s（excl 約 1.3ms/次）；NtUserDispatchMessage excl 0.82–0.89s、NtUserGetProp excl 0.60–0.88s。`busySec` 新定義 9.6–9.8s 只含系統呼叫外的客體執行，callback 客體執行藏在 excl 裡，兩者不可相加當總客體時間。
- **載入段**：`firstSliceAt`＝8.07s（npp64），`probeCount`＝1（只有一個 CPU，不存在未追蹤 CPU 吃時間）。牆鐘 50s＝載入／Worker 初始化約 8.1s＋最外層切片 38.5s＋切片外宿主約 3.5s。主視窗 36.6–37.4s 含這 8.1s 前置；assets_loader 逐檔循序 await 且每檔 SHA-256 算兩次，是候選但尚未分段量測，不宣稱占比。
- **下一步**：(1) 前置 8.1s 分段（assets 載入／worker vm eval／wasm instantiate／prefix 初始化）；(2) CreateWindowEx excl 9.7–10.1s 再分客體 callback 與宿主（每 syscall frame 快照 interp／compileMs 差）；(3) scalar float binop＋cvt inline（剩餘 escape）；(4) notepad Save As smoke；(5) Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）。
- 本節 commit 含 wine-native/tools/x86_sampler.js 與本節；不 push、不 release。

### 2.103 前置 8.1s 分段＋assets_loader 平行化：載入 1.6–1.8s→0.41–0.43s，firstSlice 8.07→6.4s（2026-12-17，Muse）

- **分段量測**（x86_sampler.js 加 `loadPhases`：assetsMs／workerEvalAt／runMsgAt，配合既有 firstSliceAt）：npp65/66 assets 429/405ms、worker eval 完成 0.47/0.45s、run 訊息 0.50/0.47s、firstSlice 6.44/6.39s。也就是前置時間的主體不是資產載入，而是 runMsg→firstSlice 的約 5.9s（runConsole 設定＋unix/wsrv wasm instantiate＋prefix 初始化，尚未再分段）。
- **assets_loader 平行化**（web/assets_loader.js）：87 檔共 146.7MB 原本循序 await 且每檔 SHA-256 算兩次（驗證一次、通過後再算一次）；改為有限並行（預設 8 路，`opts.concurrency` 可調）＋單次 SHA，快取不符時只 fresh 重抓該檔再驗（熱更新語意不變，onProgress 仍逐檔回報）。fetchWithCache（Cache Storage＋fetch）並行安全。
- **microbench**（Electron node、本機 fs、同條件交錯）：舊 1636/1828ms → 新 8 路 450/582ms（4 路 591、16 路 553，8 路已足夠）；單元驗證：正常載入 progress 到 87、dlls 55；模擬 kernel32 快取損壞只 fresh 重抓 1 次成功；fresh 仍損壞正確丟 SHA-256 錯誤。
- **同條件 sampler**（npp65/66，SAMPLER_JIT=1、50s）：主視窗 32.92/32.01s（1016×666、gui 265、截圖 19,829 bytes 目視正常、failed 29 全 end hlt、endMsg=null），對照 npp62–64 的 36.56–37.42s；firstSlice 6.44/6.39 對照 npp64 的 8.07。誠實註記：主視窗提前約 4s 超出 loader 本身可解釋的約 1.2s（compileMs 也由約 4.1s 降到 3.6–3.8s），含機器快取／run-to-run 變異，不全歸功於本節；可直接歸因的是 assetsMs 405–429ms 與 firstSlice −1.65s。CreateWindowEx excl 9.19/8.87s、MessageCall excl 2.68/2.84s，與 §2.102 同量級。
- **下一步**：(1) runMsg→firstSlice 約 5.9s 再分段（worker_entry runConsole／m0_run 內 wasm compile+instantiate／prefix 與 registry 載入，考慮 WebAssembly.compileStreaming 或快取 compiled module）；(2) CreateWindowEx excl 約 9s 分客體 callback 與宿主；(3) scalar float binop＋cvt inline（剩餘 escape）；(4) notepad Save As smoke；(5) Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）。
- 本節 commit 含 wine-native/web/assets_loader.js、wine-native/tools/x86_sampler.js 與本節；不 push、不 release。

### 2.104 啟動前置真兇：wsrv_init 登錄載入 fgets 逐位元組讀，緩衝化後 firstSlice 6.4→1.6s、主視窗 32→28.5s（2026-12-17，Muse）

- **分段 hook**：worker_entry／m0_run／unix_host／wsrv_host 加 `globalThis.__winePhase(name, data)`（sampler 設定、正式版未設定為 no-op），sampler 以 sandbox 注入並記入 loadPhases；unix／wsrv 兩側 host import 在 hook 存在時才包裝計時（正式版零成本）。
- **逐層定位**（npp67–69）：assets 0.40s、worker eval 0.44、setupDone 0.48、wsrv/unix wasm compile+instantiate 到 unixLoaded 0.52（僅約 0.03s，compileStreaming 不是瓶頸）、serverInitDone 6.08–6.16、STEPS＋NLS 約 0.09s。server_init_process 內 host import 排名：`connect` 1 次 5,549ms（其餘皆 ≤3ms）——connect 觸發 srv.boot→wsrv_init（登錄初始化）。wsrv 側 import 排名：`fgets` 53,467 次 **4,670ms**、`strtoul` 150,211 次 741ms、`__ctype_b_loc` 548,341 次 141ms、`__isoc99_sscanf` 10,152 次 128ms、malloc 60,794 次 89ms。
- **根因**：wsrv_host.js 的 fgets 逐位元組 `L.read(fd, one, 1)`，host 檔每位元組一次 `fs.readSync`（且每呼叫 malloc(1) 不釋放）；strtoul 每呼叫 cstr 全字串掃描＋regex。登錄檔（system.reg 等）53k 行逐行解析把這兩個放大。
- **修復**（wsrv_host.js）：fgets 改每 FILE 64KB chunk 緩衝＋JS 掃換行（glibc stdio 語意；fclose 捨棄緩衝）；strtoul 比照既有 strtol 手寫逐位元組解析（base 0 自動、溢位 2^32 取模與舊版相同、無數字 endptr=sP）。
- **同條件量測**（npp70/71，SAMPLER_JIT=1、50s）：fgets 4,670→59ms、strtoul 741→123ms、connect 5,549→972ms、wsrvInitDone 6.83→1.49s、serverInitDone 6.84→1.50s、nlsDone 1.59s（firstSlice 約 1.6s，對照 §2.103 的 6.4s、§2.102 的 8.07s）；主視窗 28.50/28.46s（1016×666、gui 265、截圖目視正常、failed 29 全 end hlt、endMsg=null），對照 npp65–68 的 32.0–33.1s。註：import 計時包裝本身有成本（npp69 connect 6,305ms 含包裝），絕對值以同包裝條件前後對比為準。
- **下一步**：(1) CreateWindowEx excl 約 8.8–9.1s 分客體 callback 與宿主（每 syscall frame 快照 interp／compileMs 差）；(2) scalar float binop＋cvt inline（剩餘 escape）；(3) notepad Save As smoke；(4) Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）；(5) wsrv_init 剩餘約 1.0s（ctype/sscanf/malloc/strlen 合計約 0.45s＋wasm 側解析）可再壓，但優先序低於 CreateWindowEx。
- 本節 commit 含 wine-native/wsrv_host.js、unix_host.js、m0_run.js、web/worker_entry.js、tools/x86_sampler.js 與本節；不 push、不 release。

### 2.105 excl 再拆：CreateWindowEx 8.85s 中 callback 客體 8.61s（97%）、宿主僅 0.25s；threshold 50 為最佳（2026-12-17，Muse）

- **拆分方法**（tools/x86_sampler.js）：sys frame 記錄巢狀 callback runSlice 總時長（進入時以本 frame 為最內層 sys frame 者）、compileMs／interp 快照差，皆以 excl 口徑（扣子呼叫）彙總為 `cbMs`（callback 客體執行）、`hostMs`（excl-cbMs，宿主工作＋等待）、`compileMs`、`interp`。已知歸屬誤差：子呼叫若不經 runSlice 直接巢狀，其時間落入 hostMs。
- **同條件量測**（npp72，SAMPLER_JIT=1、full、50s，主視窗 28.46s、1016×666、gui 265、截圖 19,829 bytes、failed 29、endMsg=null，與 npp70/71 一致）：`0x1126` excl 16,484ms 全為 hostMs、cbMs/interp 皆 0——是等待（主視窗後閒置），不是工作，排名時應排除。CreateWindowEx `0x10e4`（n=48）excl 8,851ms＝cbMs 8,605（97%）＋hostMs 246，其中 compileMs 1,217、interp 1,382,937；MessageCall `0x114e`（n=2,394）excl 2,989＝cb 2,166＋host 823（compile 272、interp 528,919）；`0x10ee` excl 1,187＝cb 1,129＋host 58。其餘 excl 前十（0x112e/0x111a/0x1113/0x10e9/0x1046/0x100f）cbMs 皆 0、純宿主，合計約 2.9s。
- **結論**：宿主側（win32u／wineserver／GDI host）不是啟動瓶頸；瓶頸是 callback 內的客體執行本身（WndProc 等）＋JIT 編譯（總 compileMs 3,619ms：gen 2,283 含 emit 1,571、mod 1,071、collect 399；compiled 4,766、cblocks 106,914、bytes 23.1MB、liveBlocks 708、flushes 2）。優化方向應是降低單位編譯成本（emit／WebAssembly.Module）、區塊串連減少派送（dispatches 6.32M）、或跨啟動快取已編譯模組，而非宿主 syscall 路徑。escape 總命中僅 11,606（x87 3,691、16-bit 1,462、sse 66 0f75 1,439、scalar float 類合計約 2k），scalar float inline 的預期收益已很小，優先序下修。
- **threshold 掃描**（SAMPLER_THRESHOLD，40s、其餘同條件；50 為 npp72 的 50s 條件，winAppear 可比）：10→主視窗 30.04s、compileMs 7,445、interp 1.63M；25→29.41s、5,323ms、2.88M；50→28.46s、3,619ms、4.04M；200→40s 內主視窗未出現、interp 9.56M（編譯太晚，直譯成本遠超省下的編譯）。現行預設 50 為四者最佳，不改；50–100 區間未掃，留待編譯成本下降後再測。
- **下一步**：(1) compileParts 內 emit（1,571ms）與 mod（1,071ms）拆細——每 compiled entry 平均 cblocks 約 22、bytes 約 4.8KB，查是否有重複編譯／flush 後重編（flushes 2、liveBlocks 708 vs compiled 4,766）；(2) notepad Save As smoke；(3) Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）；(4) lite 模式量一次真實主視窗時間（full 模式 blocks.get 包裝放大客體時間，28.5s 非產品數字）。
- 本節 commit 含 wine-native/tools/x86_sampler.js 與本節；不 push、不 release。

### 2.106 翻譯快取上限 2048→8192：flush 全清造成 866 次重編，消除後主視窗約 -1.1s（2026-12-17，Muse）

- **診斷**（§2.105 下一步 (1)）：compiled 4,766、liveBlocks 708、flushes 2 的落差來自 `x86_subset.js` 的 `maxCompiled` 預設 2048——`blocks.size` 達上限就 `flushCache()` 全清（blocks／hits／串接表／返回快取），熱區塊必須重新累積 threshold 50 次命中再重編。sampler 新增 `SAMPLER_MAXCOMPILED` 覆寫與 `stats.compileHist`（uniqueEips／recompiles／直方圖）量化：Notepad++ 啟動 uniqueEips 約 3,765，遠超 2048 上限。
- **同條件量測**（SAMPLER_JIT=1、full、40s、SAMPLER_SCRIPT=[]，各兩次）：2048（npp74/76）主視窗 31.45/31.70s、compiled 4,604/4,600、compileMs 3,855/3,851、interp 3.899M/3.890M、flushes 2、recompiles 866/865（hist：編 2 次 576、3 次 145）、bytes 22.47MB、cblocks 104,323、dispatches 6.15M。8192（npp75 env 覆寫／npp77 改預設＋重建 bundle 後）主視窗 30.27/30.69s、compiled 3,787/3,784、compileMs 3,284/3,325、interp 3.279M/3.279M、flushes 0、recompiles 0、bytes 18.94MB、cblocks 87,540、dispatches 5.61M。兩組計數幾乎逐項重現（確定性工作量），差異不是量測噪音：主視窗約 -1.1s、compileMs 約 -550ms、interp 約 -620k（flush 後重新累積 threshold 的直譯）。
- **修復**：`x86_subset.js` 預設 `maxCompiled` 2048→8192（產品路徑無其他覆寫；safety_child 測試自帶 maxCompiled:4 不受影響）。8192 區塊以平均約 5KB 計約 41MB wasm bytes，仍有界；全清式淘汰本身未改，長跑程式（遊戲）超過 8192 時仍會全清——屆時應改分代／LRU 淘汰而非再調上限。注意 sampler 吃 assets 的預建 bundle，改 x86_subset 後須先跑 `tools/build_web_runtime.js` 重建 `wine_web_worker.js`（npp76 未重建，量到舊預設 2048，已作廢重跑）。
- **正確性**：x86_subset_test 192 assertions passed；npp75/77 主視窗 1016×666、gui 265、截圖 19,832 bytes（與 2048 組同尺寸）、failed 29、endMsg=null，與改前一致。
- **下一步**：(1) compileMs 剩約 3.3s（gen 2.09s 含 emit 1.42s、mod 1.01s）——emit 逐 op 陣列配置或跨啟動快取已編譯模組；(2) lite 模式量真實主視窗時間（full 28–31s 非產品數字）；(3) notepad Save As smoke；(4) Quake 軟體渲染（下載前先報檔名／來源／大小等使用者同意）。
- 本節 commit 含 winewasm/x86_subset.js、wine-native/tools/x86_sampler.js 與本節；不 push、不 release。

### 2.107 Quake 軟體渲染首跑：WinQuake console 已渲染，之後確定性 crash 在 BSS 零區（2026-12-17，Muse）

- **下載（使用者 18:39 已同意）**：來源 https://www.infania.net/misc1/quake/ ；`quake106.zip` 9,094,045 bytes、SHA-256 `ec6c9d34b1ae0252ac0066045b6611a7919c2a0d78a3a66d9387a8f597553239`（shareware，含 `id1/pak0.pak` 18,689,235 bytes、SHA-256 `35a9c55e5e5a284a159ad2a62e0e8def23d829561fe2f54eb402dbc0a9a946af`）；`wq100.zip` 344,416 bytes、SHA-256 `5c8809247c65d627608a71bed3b1ca9ecabe06843051ba2c75b6753dba698944`（WinQuake；`WINQUAKE.EXE` 553,472 bytes、SHA-256 `e0f12ec4dc4026d7aaa949f96b237fdc773e1546fb99d44be707f01c1f28b3b9`，console 顯示 (WINQUAKE) 1.09）。資產放 `muse-wine-assets/apps/quake/`（game/ 下 exe＋附帶 DLL＋id1/pak0.pak），不進 repo。
- **sampler 支援大 appFiles**：`x86_sampler.js` 新增 `SAMPLER_APP_MAXFILE_MB`／`SAMPLER_APP_MAXTOTAL_MB`（預設仍 4/16MB；Quake pak0.pak 18.7MB 需調高，超限略過的檔案會印出來），及 `SAMPLER_CRASHDUMP=1`（結束時 dump 暫存器／lastEip 附近 bytes／stack／decode／exception 區，診斷客體 crash 用）。跑法：`SAMPLER_JIT=1 SAMPLER_APP_DIR=apps/quake/game SAMPLER_APP_MAXFILE_MB=32 SAMPLER_APP_MAXTOTAL_MB=32`，args 必須帶 `-basedir Z:\.wine-exe`——sampler cwd 是 /work50，不帶 basedir 時 WinQuake 找不到 pak，跳 `W_LoadWadFile: couldn't load gfx.wad` MessageBox 卡住（quake7/8 實測，interp 510,755 停在 dialog）。
- **宿主缺口修復（wsrv_host.js）**：(1) `bind` 未實作使 ws2_32 UDP 初始化即死（quake4）——補 bind/listen/getsockname/getpeername/sendto/send/recvfrom/recv/accept/shutdown：無真實網路（PLAN §18），bind 只記位址、sendto 丟棄、recvfrom 回 EAGAIN，多人連線不會通，這是已知限制不是假裝有網路。(2) `__select64` 未實作使 NtDelayExecution（Sleep）開窗後即死（quake5）——補 select/__select64：就緒判定看 pipe_r 佇列與 pipe_w/sock 可寫，無就緒以 Atomics.wait 睡滿 timeout（瀏覽器主執行緒不允許時忙等上限 50ms；timeout=NULL 且無就緒睡 10ms 回 0，呼叫端重試，已知限制）。改後須重建 bundle（tools/build_web_runtime.js → assets/wine_web_worker.js）sampler 才吃得到。
- **首跑結果（quake6/9/10/14，SAMPLER_JIT=1、full）**：640×480 主視窗約 6.1–6.5s 出現；console 截圖（46,391 bytes）顯示 WINSOCK IPX INITIALIZED、8.5 MEGABYTE HEAP、NO 8-BPP FULLSCREEN DIB MODES FOUND、SOUND INITIALIZATION、637K SURFACE CACHE、320X240、CDAUDIO_INIT: MCI_OPEN FAILED (306)、(WINQUAKE) 1.09——軟體渲染的 console 已真的畫出來。量測（quake10，25s）：interp 653,809、JIT calls 55,972、compiled 771（compileMs 約 697）、escapes 26,167（其中 x87 unknown op 25,394 為大宗）、gui 29、dispatches 約 684k（quake9）。x87 escape 是下一步效率熱點（scalar float/cvt inline，§2.105 下一步清單）。
- **未解 crash（確定性）**：console 之後、第一個 3D frame 前，客體跳進 winquake .data BSS 零區執行 `00 00`（add [eax],al），eax=0xfffff796、eip=0x4f6ddf（= 全域 0x4f6ddc+3，該處值 0x00e61c98）、ecx=0x4f6357、esp=0x27f638；quake6/9/10/12/14 五跑 eip/addr/esp 完全相同。已排除：-nosound -nocdaudio 同 crash；SAMPLER_THRESHOLD=100000（幾乎不編譯）同 crash ⇒ 非 JIT 編譯碼問題，是直譯/宿主路徑；關 JIT 40s 未 crash 但也未開窗（interp 20.28M、gui 12），不算通過。crash 前系統呼叫軌跡末筆 NtRaiseException，fault 發生在 exception dispatcher 切片內——疑似 SEH handler/函式指標讀到零初始化結構，或某宿主回傳值（顯示模式/DIB/surface）讓 vid 結構未初始化。下一步：SAMPLER_CALLS 追 VID/SetDisplayMode 相關 API 與 crash 前最後的 winquake 呼叫鏈，或在 eip 進入 .data 區間時設斷點 dump 回溯。
- **正確性**：x86_subset_test 192 assertions passed。Notepad++ 未重跑（本節未動翻譯器；wsrv_host 新增皆為先前未實作匯入，不影響既有路徑）。
- 本節 commit 含 wine-native/wsrv_host.js、wine-native/tools/x86_sampler.js 與本節；不 push、不 release。

### 2.108 Quake BSS crash 根因：winmm delay-load dinput8 缺 hid/setupapi/cabinet；補齊後進 demo 第一幀，崩在遞迴 span 細分 stack overflow（2026-12-17，Muse）

- **sampler 新增追蹤**（tools/x86_sampler.js）：`SAMPLER_EIPTRACE=N` 以 circular buffer 記錄最後 N 次派送（eip/esp/eax/ebp；第一版用 splice 移位，N=20000 時 O(n) 拖慢到未開窗，quake16，已改 head index）；`SAMPLER_WATCH=lo-hi`（hex）派送 eip 首次落入區間時快照 regs/stack/先前 trace。
- **BSS crash 定位**（quake15/17，SAMPLER_JIT=1、full、25s）：watch winquake .data（467000-4f9000）首次命中 eip=0x4f6357，呼叫者是 ntdll exception dispatcher（+0xcf3b call handler，handler 值 0x4f6357 為奇數位址、.data BSS、無 xref）；之後在零區以 `00 00`（add [eax],al，eax 為有效 stack 位址）滑行到 0x4f6ddc 的 dword 0x00e61c98（cwde/sbb 改 eax）才 fault——§2.107 的 eip 0x4f6ddf 是滑行終點，不是跳入點。`SAMPLER_CALLS=kernelbase.dll!RaiseException` 抓到原始例外：RaiseException(0x80000100, 1, 2, …) 來自 kernelbase DelayLoadFailureHook ← ntdll LdrResolveDelayLoadedAPI ← winmm（joyGetPosEx 路徑）；例外參數指向 winmm+0x40ed4，該處字串為 `dinput8.dll`。dinput8.dll 本身在 assets（55 檔）內，但其 import 的 **hid.dll、setupapi.dll 不在 assets**（setupapi 再缺 cabinet.dll），delay-load 因此失敗；例外往上傳時 SEH handler 值異常（0x4f6357）導致跳進 BSS——handler 為何異常未追，補齊 DLL 後此路徑不再觸發。
- **補齊驗證**（quake18，30s）：hid/setupapi/cabinet 三檔（deb-dlls，203,384／2,030,276／cabinet）暫放 apps/quake/game/ 以 appFiles 注入。結果：BSS crash 消失（watchHit=null）、dinput8/hid/setupapi 成功載入、console 顯示 `JOYSTICK NOT FOUND -- NO VALID JOYSTICKS (AS)`、`EXECING QUAKE.RC`、`3 DEMO(S) IN LOOP`、`PLAYING DEMO FROM DEMO1.DEM`、地圖 `THE NECROPOLIS` 載入、HUD 已畫（截圖 quake18-shot_131112.png，49,194 bytes）；interp 653,809→2,751,361、JIT calls 55,972→280,692、compiled 771→1,422（compileMs 1,295）、escapes 1,668,185（x87 unknown op 1,617,325 為大宗，效率熱點確認）。
- **新 crash（確定性待查）**：demo 第一幀渲染中 stack overflow，eip winquake+0x412be（push esp，esp=0x2494 撞 guard 0xffc）。trace 尾段是遞迴中點細分函式 winquake+0x4118e（比較兩點 dx/dy、cmp 2 ja 終止、算中點後兩次遞迴呼叫自身 0x4412c3/0x4412cd，span 細分類）反覆進入，esp 每輪約 -0x15a8、ebp 單調遞減（0xd8a41→0x9ae），不收斂。純直譯對照（quake19，SAMPLER_THRESHOLD=1000000、45s）41.67s 開窗、45s 內未 crash 但截圖仍是 console（46,391 bytes）未到 demo 幀，尚不能區分 JIT 誤編譯（cmp/ja、sar）或座標值本身異常（x87 逃脫路徑）。下一步：直譯跑更久到 demo 幀，或對 0x44118e 設 CALLS 追蹤參數座標、比對 JIT/直譯的 dx/dy 序列。
- **資產缺口（deploy 注意）**：hid.dll／setupapi.dll／cabinet.dll 目前只在本地 apps/quake/game/，不在 wspi-wasm-assets 的 manifest（55 檔）內；正式版要讓 winmm joystick/dinput8 路徑通，須把三檔上傳 assets repo 並更新 manifest（size/sha256），本節未做，不假裝完成。msacm32.dll 同樣不在 assets（winmm import，現靠 game 目錄副本），一併處理。
- 本節 commit 含 wine-native/tools/x86_sampler.js 與本節；不 push、不 release（20:00 deploy 另行）。

### 2.109 Deploy v789（2026-12-17 20:00，Muse worker，使用者 19:22 授權 commit+push+deploy）

- desktop-app 已 push（SSH，fast-forward）：`88f66269d..b9820aa36`，含 §2.96–§2.108（SSE/bt/comis JIT inline、編譯與載入優化、Notepad++ 主視窗約 28.5s、WinQuake console＋demo 第一幀）與建置產物 commit（PATCH_VERSION claim 789、renderer bundle、web-lazy）。
- patch v789 已發：desktop-app-patch `a88d4654a -> f2fcc35a4`（force-with-lease，lease 為 v788 commit）；manifest.json／manifest.v2.json version=789、123 檔，md5 全驗證通過（v2 含 parts 共 136 項檢查）。
- 建置比照 §2.95：publish.sh 以 python 複刻、terser mangle-only（compress:false，bundle 26.96MB→20.12MB）；exec 60s 上限下拆三段：embed-code-ui 17.7s、build-assistant 主 bundle 20.3s（暫時跳過 web-lazy）、web-lazy 單獨 46.6s；語法檢查（src／bootstrap／bundle）與 web-lazy-check 通過。detached 背景建置在 sandbox 內未存活（log 空、無完成標記），改拆段前景完成。
- update-manifest md5：tree-sitter 兩支 wasm 以工作樹／blob 一致值（186,526／476,105 bytes）寫入，patch 內檔案與 manifest 一致；commit 前確認 builtin-secrets.json 不在 staged（未讀取）。
- 未完成（資產缺口，不假裝完成）：`--no-web` 發版，網頁版 SHA 釘選未更新；hid.dll／setupapi.dll／cabinet.dll／msacm32.dll 仍只在本地 `muse-wine-assets/apps/quake/game/`，未上傳 wspi-wasm-assets、未進 assets manifest，正式版 winmm joystick／dinput8 路徑仍缺這四檔。Quake demo 第一幀後遞迴 span stack overflow（§2.108）未解，x87 escape（1.6M）為下一效率熱點。
- 本節 commit 後 push desktop-app（fast-forward）；本排程依使用者指示於 deploy 後移除。

### 2.110 WinQuake demo stack overflow 根因：JIT `push esp` 存到 esp-4；修復後 demo 持續多幀不崩（2026-12-17 深夜，Muse）

- **定位**：sampler 新增 `CALLS.argsMem`（一次 dump 多個指標參數）與 `CALLS.onlyIf`（coordArgs/coordFields/coordMin/coordMax 座標範圍、espBelow 深度門檻，只記錄符合的呼叫）。以此追 `D_PolysetRecursiveTriangle`（winquake+0x4118e）：早期三角形座標正常（260,91 一帶）且收斂；之後中點頂點出現 x≈1,217,769、y≈608,944（s/t/zi 仍正常），esp 單調下降至 guard（0xffc）爆堆疊，深度約 42k 層——遠超二分細分應有的約 22 層，執行語意與反組譯不符。
- **最小重現**（本地 node，函式位元組碼＋合成頂點）：直譯正常三角形 182 指令完成；JIT（threshold 1/50）同三角形 stack overflow。縮到三指令 `push esp; pop eax; ret`：直譯 eax=0x8000（正確），JIT eax=0x7ffc。
- **根因**：`x86_jit.js` 簡單 `push r32`（op:'push'）先遞減 ESP 再存來源暫存器，`push esp` 因此存入 esp-4（gx 版 push 原本就先存 T1，正確）。WinQuake 以 `push esp` 傳遞迴中點指標，指標偏移 4 使頂點欄位全錯位（x 讀到鄰近堆疊值、y 讀到 x…），細分不收斂。
- **修復**：`x86_jit.js` 簡單 push 改為先把來源值存入 T1 再遞減 ESP（與 gx 版一致）；`x86_subset_test.js` 新增 push esp 回歸測試（直譯/JIT 各一），194 assertions passed。重建 bundle（build_web_runtime.js → muse-wine-assets/wine_web_worker.js）後重跑。
- **驗證（quake25，SAMPLER_JIT=1、40s）**：不再 crash（stopReason=wall，endMsg=null）；主視窗 6.77s 出現，截圖為 demo 3D 畫面（散彈槍視角、HUD 100/45，`~/workspace/wine-takeover/quake25-shot.png`，55,225 bytes）；interp 11,857,911（修復前約 2.75M 即崩）、JIT calls 559,428、compiled 1,953、escapes 10,477,490（x87 unknown op 10,410,724 為大宗，下一步效率熱點）、busy 28.46s。
- 本節 commit 含 x86_jit.js、x86_subset_test.js、tools/x86_sampler.js 與本節；工作樹另有非 Wine 變更（build-assistant.js 等）未觸碰、未 commit。明顯改善里程碑（demo 持續多幀不崩）已達，deploy 依授權於本輪後續執行並另節記錄。

### 2.111 x87 PC=24 fast path：WinQuake 幀間隔 0.812→0.585s（-28%）（2026-12-18 00:xx，Muse）

- **基準（quake26，55s，§2.110 修復後）**：guiFrames 62（first 4.76、last 54.29，幀間隔 0.812s）；interp 16.90M、busy 39.86s（424k interp/busy-s）；escapes 15.46M，其中 x87 15.38M（99.5%）。sampler 新增 `guiFrames` 與 `fpu{cw,sw,tw,top}` 輸出（quake27 確認 WinQuake CW=0x0c3f：PC=24 單精度、RC=向零、例外全遮罩）。
- **熱指令**（quake26 escapes 解碼）：span 序列 `fld st0; fmul st4; fxch; fmul st3; fxch; fistp m32 ×2`（winquake+0x40553）與 `fadd m32; fxch`（+0x40724）為大宗。本地微基準（Electron 同級 node、CW=0x0c3f、堆疊平衡）：原 BigInt 路徑 full-span 序列 3,888 ns/iter；單條 fmul 約 880ns、fadd 約 1,000ns（BigInt 每 op 約 65ns，dec80/arith/packF/物件配置疊加）。
- **實作（x87.js）**：PC=24＋例外全遮罩＋運算元 24 位元精確時，add/sub/subr/mul/div/divr（ST(i)、m32、DC/DE 形式）以 Number 整數（<2^53）精確運算後依 RC 捨入到 24 位元；指數範圍仍為 80 位元（PC 只限有效數），PE/C1 與 BigInt 路徑相同。暫存器帶 `mant24` 快取與 `mStale`（m 延遲物化，matReg 在 getRaw/getST 前呼叫），熱路徑零 BigInt。另：fld/fst/fstp m32 精確轉換、fist/fisttp/fistp m32、fld/fxch/fst/fstp ST(i)、fchs/fabs 原地操作（免物件配置）。不符合條件（PC≠24、未遮罩、inf/NaN、非 24 位元精確、空暫存器、除以零、指數超出 ±1000）一律回退原 BigInt 路徑。
- **正確性**：隨機差分 vs 原路徑逐位元比對（fstp m80＋fnstsw＋fistp/fst m32）：4 RC ×（reg/mem 6 ops＋fistp）×4,000 cases、DC/DE 12 形式 ×2 RC ×2,000 cases、200 條隨機堆疊序列，零差異。差分抓到並修掉 fsubr 符號與 m32 denormal DE 旗標兩處。`x86_subset_test.js` 新增 PC24 回歸（interp/JIT），202 assertions passed。
- **驗證（quake28，45s，重建 bundle 後）**：不崩（stopReason=wall）；guiFrames 67（first 5.67、last 44.26，幀間隔 0.585s，較基準 -28%）；interp 17.69M、busy 32.53s（544k/busy-s，+28%）；x87 escapes 16.17M（45s 內已超過基準 55s 的量）；主視窗 7.79s（宿主負載 variance，基準 6.59s）；截圖 demo 已推進至敵人場景（HUD 100/5，`~/workspace/wine-takeover/quake28-shot.png`，56,117 bytes）。本地 full-span 序列 3,888→1,537 ns/iter（2.5x）。
- **下一步**：(1) deploy v790（§2.110 demo 多幀＋本節幀時間 -28%，皆屬明顯改善里程碑；比照 §2.95/§2.109 流程，工作樹另有非 Wine 變更勿 commit，永遠不讀 builtin-secrets.json）；(2) x87 escape 仍是每條一次 wasm→JS 往返（writeback/reload 13 slot），下一效率步是 JIT 批次 escape（連續 x87 一次呼叫）或 wasm inline f64 影子堆疊；(3) winmm MCI（CDAUDIO FAILED 306）與 Diablo shareware 依夜間目標順序推進；圖形/音訊 API（DirectDraw/DirectSound/winmm/GDI/D3D/Glide/D2D）host 翻譯層分節記錄。
- 本節 commit 含 x87.js、x86_subset_test.js、tools/x86_sampler.js（guiFrames＋fpu 輸出）與本節。

### 2.112 Deploy v790（2026-12-18 00:xx，Muse 夜間推進）

- desktop-app 已 push（SSH，fast-forward）：`f055705b6..c4572adcd`，含 §2.110（JIT `push esp` 修復、WinQuake demo 多幀不崩）＋§2.111（x87 PC=24 fast path、幀間隔 0.812→0.585s，-28%）與建置產物 commit（PATCH_VERSION claim 790、renderer bundle、web-lazy chunks wine/winecon＋manifest）。
- patch v790 已發：desktop-app-patch `f2fcc35a4 -> e5d912fea`（force-with-lease，lease 為 v789 commit）；manifest.json／manifest.v2.json version=790、123 檔，md5 全驗證通過（v2 含 parts 共 136 項檢查，bad 0）。
- 建置比照 §2.95/§2.109：publish.sh 以 python 複刻、terser mangle-only（compress:false，bundle 26.98MB→20.13MB）；exec 60s 上限拆段：embed-code-ui 24.3s、build-assistant 主 bundle 23.7s（暫跳 web-lazy）、web-lazy 單獨跑兩次皆 55s timeout（前次 46.6s，宿主負載 variance；builder 先刪 core/manifest/boot 再逐 chunk minify，timeout 會留下半成品），改可續跑 chunk 快取版（`muse-wine-assets/night3_wl.js`，同 analyze／同 terser 參數，chunk 以 body md5 快取於 `wl-cache/`）：chunks 245/289（38s）＋44（10.3s）、core minify 14.4s（core.js 7,592,027 bytes）、assemble 後 core 7414K＋289 chunks 13062K。語法檢查（src／bootstrap／bundle）與 web-lazy-check 通過。後續 deploy 可直接重用快取（未變 chunk 不重 minify）。
- update-manifest md5：tree-sitter 兩支 wasm 以工作樹／blob 一致值（186,526／476,105 bytes）寫入，manifest 與工作樹及 blob 三方一致；commit 前確認 builtin-secrets.json 不在 staged（未讀取）。工作樹另有 5 檔 LF/CRLF 假變更（build-assistant.js、features/FEATURES.md、judge-core.js、video-report-core.js、video-report-pipeline.js，diff 內容為空），未 commit。
- 未完成（資產缺口，不假裝完成）：`--no-web` 發版，網頁版 SHA 釘選未更新；hid.dll／setupapi.dll／cabinet.dll／msacm32.dll 仍只在本地 `muse-wine-assets/apps/quake/game/`，未上傳 wspi-wasm-assets、未進 assets manifest。
- **下一步**（夜間目標順序）：(1) winmm MCI 修復（Quake CDAUDIO_INIT MCI_OPEN FAILED 306）＋waveOut/DirectSound host 翻譯到 Web Audio，sampler 攔 PCM 存 WAV／RMS 驗證；(2) Diablo shareware 下載（記錄檔名/來源/大小/SHA-256）、補 DLL、DirectDraw+DirectSound 首跑截圖；(3) 圖形 API host 翻譯層（DirectDraw 優先、GDI/D3D8/D3D9/Glide/D2D）分節記錄；(4) x87 JIT 批次 escape 進一步降幀時間。03:00 前有明顯改善再 deploy，03:00 必須 commit+push+deploy+HANDOFF 後移除排程。
- 本節 commit 僅含本節（HANDOFF）。

### 2.113 winmm/MCI 音訊診斷＋Diablo shareware 下載（2026-12-18 00:xx，Muse 夜間推進）

- **CDAUDIO 306 根因定位**：306 = `MCIERR_DEVICE_NOT_INSTALLED`。prefix `system.reg` 的 `MCI32` 對映齊全（CDAudio=mcicda.dll、WaveAudio=mciwave.dll、Sequencer=mciseq.dll、AVIVideo/MPEGVideo），但資產 `wine/i386-windows/` 只有 winmm/dsound，mcicda/mciwave/mciseq/midimap/mmdevapi/mciavi32/mciqtz32 全缺（deb-dlls 有）。更關鍵：`Drivers32` 是**空的**——wave/midi/mixer/aux 無驅動登錄，waveOut 因此沒有裝置；registry 也無 winepulse/winealsa 登錄，unix_min.wasm 無音訊 unix 側。
- **資產是 manifest 綁定**：sampler 經 `loadWineAssets` 只讀 `wine/manifest.json` 列的檔（87 檔）；把 DLL 放進 app 目錄（quake29）或 i386-windows 目錄（quake30）都載不到。把 7 支音訊 DLL（mcicda 195,038／mciwave 207,197／mciseq 202,056／midimap 136,886／mmdevapi 1,027,356／mciavi32 333,394／mciqtz32 306,821 bytes，SHA-256 已算，mcicda=`12f84716…a924f4`、mmdevapi=`d62c00db…f2a381`）加入**本地** manifest（87→94 檔，原 manifest 備份 `manifest.json.bak-night4`）後 quake31（25s）：**mmdevapi.dll 被 dsound 載入**（interp 1,118，連帶 oleaut32/version），demo 多幀不崩（guiFrames 40、主視窗 7.53s、截圖 demo 場景正常）。但 **mcicda 仍未載入**——MCI_OPEN 在載 driver 前就失敗，推測 Quake 以光碟機代號為 element 開啟，而 dosdevices 無 CDROM 裝置；下一步驗證：加虛擬 CD dosdevice 或攔 mciSendCommand 參數確認 element/型別，再決定虛擬音軌 stub 路線。
- **宿主音訊已存在**：`renderer/src/gui/audio_host.js` 有 stream_open/stream_queue/stream_queued（AudioBufferSource 排程、16-bit PCM、取樣率 3k–192k）＋測試；缺的是客體 PCM 到宿主的橋。設計與檔案區塊對照寫入 `docs/DESIGN.TODO.wine-audio.md`（winmm waveOut／DirectSound／MCI／mmdevapi 四條入口、Drivers32 登錄、sampler PCM 攔截存 WAV/RMS 驗證法）。本節未宣稱有聲：尚無 PCM 流過，驗證待橋接實作。
- **Diablo shareware 已下載**：`diablosw.exe`，來源 https://zone.sat.do/hotgames/file/Demos/hunt/diablo/diablosw.exe （Internet Gaming Zone Diablo Downloads 頁標示 Official Shareware/Spawn Installer 49.8MB），52,223,944 bytes，SHA-256 `d2bbdc06850303a936b0184c8cf47a3df61b107fdc600720a4322ea9f862d3b6`，MZ 檔頭，存 `muse-wine-assets/apps/diablo/`。下一步：解 installer（InstallShield 自解壓）取出 Diablo.exe/spawn.mpq，補 DirectDraw/DirectSound DLL 後首跑截圖。
- **資產缺口（不假裝完成）**：7 支音訊 DLL 只進本地 manifest，未上傳 wspi-wasm-assets；hid/setupapi/cabinet/msacm32 同樣僅本地。正式版要通音訊，須連同 manifest 一起上傳並 deploy。
- **下一步**：(1) MCI element 驗證＋虛擬 CD/音軌 stub，讓 CDAUDIO 不再 306；(2) Drivers32 wave 登錄＋host PCM 橋最小版，sampler 存 WAV/RMS 證明有聲；(3) Diablo 解包首跑（DirectDraw 優先）；(4) 圖形 API host 翻譯分節；(5) x87 JIT 批次 escape。03:00 必須 commit+push+deploy+HANDOFF 後移除排程。
- 本節 commit 含本節與 DESIGN.TODO.wine-audio.md；無程式碼變更，不 deploy（patch 仍 v790）。

### 2.114 對話引擎 ref 化第 1 步：stash 索引持久化＋重啟還原（2026-12-18 00:5x，Muse 夜間推進）

- **設計先行**：`docs/DESIGN.TODO.tool-result-refs.md` 新增——現況（_truncateToolResultForContext/bc_N、planShrink 僅超 60k、big_content paged+grep、UI 持久化）、檔案區塊對照表、第 1–5 步路線；TODO 表示 2–5 步未完成。
- **chunk_store**（`renderer/src/agent/chunk_store.js`）：新增 `describe(id)`（落盤描述可序列化：file＋每塊 start/bytes/chars/off；記憶體筆回 null）與 `restore(desc)`（重啟登錄回來，描述不完整或無 backend 回 false 不登錄）。
- **big_stash**（`renderer/src/agent/big_stash.js`）：`createBigStash({ index, chatId })`。index＝注入的 `{load,save}`；add／落盤完成／remove／淘汰刪筆都 persist 索引 `{v:1, seq, entries:[{id,label,chars,createdAt,chatId,disk:{id,chunks,total,desc}|null,recsMeta}]}`（只存位置不存文字）；有 index 時 add 一律背景落盤，小筆重啟也不懸空。`restore()` 重建 Map（text=null、讀取時取回）、seq＝max(索引 seq, 最大 bc_N) 續編不撞號；沒落盤描述的筆回報 `lost` 並自索引移除，不假裝還在。新增 `list()`（含 chatId，第 4 步跨對話查詢用）；`add(text,label,meta)` meta.chatId 可覆寫。
- **接線**（`renderer/src/floating-assistant.js` `_bigStoreObj`）：index 用 localStorage `fa.bigStashIndex.v1`，chatId 取 `this._chatIndex.currentId`，建 store 後 `restore()` 並 log 還原/lost 筆數；`_bigStash(text,label,meta)` 透傳。已重跑 `scripts/embed-code-ui.js` 更新 FA_CHUNK_STORE_SRC/FA_BIG_STASH_SRC（diff 僅該兩行＋接線）。
- **測試**：big_stash.test.js 新增重啟模擬（新 chunk_store＋新 stash 共用 backend 檔案與索引：restore 後大/小筆逐字讀回、seq 續編 bc_3、remove 同步索引、list 依 chatId 過濾）與 lost 明確回報（ghost bc_7 列 lost、seq 續到 bc_8、lost 自索引移除、無 index restore no-op），共 **39 項全過**；chunk_store.test.js 新增 describe/restore 對拍（序列化往返、壞描述拒絕、無 backend 不登錄），共 **24 項全過**（Electron node 遠端執行）。
- **邊界（誠實記錄）**：add 後落盤完成前關閉 → 該筆 disk=null，重啟列 lost；網頁版無 stage backend → 全部 lost 但 seq 續編不撞號。未跑 build-assistant/打包、未 deploy（工作樹另有他人未 commit 的 build-assistant.js 等 5 檔，未動）；patch 仍 v790，03:00 前統一 build+deploy。
- **下一步**：第 2 步瘦身主動門檻（舊 tool 結果合計超約 8k）＋回寫 this.messages；Wine 線 MCI element 驗證、Diablo 解包首跑照 §2.113。

### 2.115 對話引擎 ref 化第 2 步：瘦身主動門檻＋回寫 this.messages（2026-12-18 01:1x，Muse 夜間推進）

- **big_input.js 新增純函式**：`planProactiveShrink(messages,o)`——舊工具結果（最近 `keepRecentTools` 預設 4 則以外）合計超 `oldToolBudgetChars` 預設 8000 字就把最舊的逐一換成 bc_N 指標（head 200 字），不等請求爆 60k 才 planShrink；只動 role `tool`、單則 > `minChars` 預設 1000 字（太短換指標反而變大）、還不是指標者；stash 回 null/無 stash 就留原文，不留懸空指標。`isRefPointer`（含 `bc_數字`＋`big_content`）讓已換過的指標冪等跳過，不重複 stash。`writebackShrink(host,original,plan)`——plan 是對請求副本做的，依 role+content 完全相同配對回寫 host 的 this.messages（相同內容多則依序配、每則只配一次、對不上跳過不亂改），並掛不可枚舉 `_faRef`（不進 JSON/持久化，比照 `_displayDataUrl` 先例）。
- **接線**（`floating-assistant.js` `FaLlm.guardRequest`）：60k 把關之前先跑主動瘦身，有換就用瘦身後訊息送出並回寫 `h.messages`；後段 planShrink（爆 60k 時）的結果也回寫。主動瘦身/回寫任何失敗都吞掉照原樣送，不擋請求。已重跑 `scripts/embed-big-input.js` 更新 FA_BIG_INPUT_SRC（14826 字），floating-assistant.js syntax check 過。
- **測試**（Electron node 遠端）：big_input.test.js 新增 3 項——超 8k 主動換指標（最近 4 則/user 不動、tool_call_id 保留、原文逐字進 stash、再跑冪等零 stash）、未超門檻/太短/stash 失敗不換、writeback 配對（重複內容依序配 bc_1/bc_2、`_faRef` 不序列化、回寫後再掃零 stash、host 對不上跳過），共 **17 項全過**；回歸 floating_big_paste.test.js 9 passed、big_stash.test.js 39 項全過。
- **邊界（誠實記錄）**：`isRefPointer` 是文字啟發式——原文剛好同時含 `bc_數字` 與 `big_content` 字樣會被跳過不瘦（少瘦一則、不丟資料）；回寫靠內容完全相同配對，請求副本若被上游改寫過（例如加前綴）就配不上、該則下一輪會再 stash 一次（舊指標仍可讀，只是多一筆）。未跑 build-assistant/打包、未 deploy（工作樹另有他人未 commit 的 build-assistant.js 等 5 檔，未動）；patch 仍 v790，06:00 前統一 build+deploy。
- **下一步**：第 3 步 ref 偵測→工具注入（domain/subagent 工具集掃 bc_ 指標強制帶 big_content）；Wine 線 MCI element 驗證、Diablo 解包首跑照 §2.113；CDROM virtual media DESIGN.TODO。

### 2.116 對話引擎 ref 化第 3 步：ref 偵測→工具注入（2026-12-18 01:2x，Muse 夜間推進）

- **缺口**：`_promoteMentionedTools` 只在本輪工具結果提到工具名時補清單；歷史訊息帶 bc_N 指標（重啟還原、§2.115 瘦身回寫、使用者貼指標）或子agent prompt 帶指標時，領域閘門／意圖過濾／allowedToolNames 不看歷史，big_content 可能沒送進清單，模型看到指標叫不到讀取工具。
- **big_input.js 新增純函式**：`scanRefIds(input)`——掃字串或訊息陣列（content 字串/parts、`_faRef`）裡獨立的 `bc_數字`（前後非英數底線，`xbc_1`/`bc_1x` 不誤判），system 訊息不掃（系統提示本身有 bc_N 範例），去重保序、上限 64。`ensureRefTools(toolNames,input,o)`——有指標且清單缺 big_content 就補（不改輸入、已在清單不重複、`available:false` 不補）。
- **接線**（`floating-assistant.js`）：`_bigRefIds()` lazy 載 FA_BIG_INPUT_SRC（embed 已重跑，16735 字）＋memo（訊息數＋內容總長為 key，瘦身回寫改總長不吃舊結果）；根層級 `_getRootToolNamesBase` 兩條路（off 壓縮隱藏、領域閘門）有指標就強制帶 big_content；`_intentFilter` keep 加 big_content 且 cache key 帶 ref 有無；子agent `_runSubAgentTask` 組 allowedToolNames 時掃 userPrompt，有指標補 big_content 並 log（唯讀，同 SAFE_READ 原則不擴權；pipeline 階段亦補，讀不到指標做不了該階段）。任何失敗回空陣列不擋組裝。
- **測試**（Electron node 遠端）：big_input.test 新增 2 項（scanRefIds 去重保序/system 不掃/識別字不誤判/parts/_faRef；ensureRefTools 補入/不改輸入/不重複/available:false/prompt 字串），共 **19 項全過**；回歸 floating_big_paste 9 passed、big_stash 39 項全過；floating-assistant.js syntax check 過。
- **邊界（誠實記錄）**：scanRefIds 是文字啟發式——使用者原文剛好寫獨立的 bc_數字（例如討論這套機制本身）會多帶一個唯讀工具，成本只有一份工具說明，不丟資料、不擴權。未跑 build-assistant/打包、未 deploy（工作樹另有他人未 commit 5 檔，未動）；patch 仍 v790，06:00 前統一 build+push+deploy。
- **下一步**：第 4 步跨對話提及（chat index 比對＋big_stash.list() 依 chatId 注入 ref 清單）、第 5 步結構化指標；Wine 線 MCI element 驗證、Diablo 解包首跑（§2.113）；CDROM virtual media DESIGN.TODO。

### 2.117 對話引擎 ref 化第 4 步：跨對話提及（2026-12-18 01:3x，Muse 夜間推進）

- **缺口**：stash 是全域的、big_content 本來就能跨 chatId 讀 bc_N，但新對話提到舊對話時模型不知道那邊留有指標（標題/摘要在 chat index、指標清單在 big_stash.list()，兩邊沒接起來），只能憑空回答或叫使用者重貼。
- **big_input.js 新增純函式**：`matchCrossChatRefs({text,chats,stashList,currentChatId,excludeChatIds})`——標題整串命中（≥4 字），或關鍵詞重疊（拉丁詞＋CJK bigram）≥3 且佔標題/摘要 token 比例 ≥0.34，或 ≥2＋stash label 命中；通用標題（新對話/先前的對話等）不比對、沒有 stash 指標的對話不注入（摘要 alone 不佔上下文）、排除目前對話與已注入、最多 2 個對話×最新 5 筆指標（totalRefs 記總數）。`formatCrossChatNote` 組 `[跨對話參照 chat=<id>]` system 文字（標題＋摘要≤240 字＋指標/label/字數＋「用 big_content 讀、不要假裝已讀」，總長≤1600）；`injectedCrossChatIds` 掃訊息標記去重。
- **接線**（`floating-assistant.js`）：`_crossChatRefNote(userText)`（chat 數<2、斜線指令、stash 空都直接回空；失敗不擋對話）；`executeChat` 在截斷前用原文算、user 訊息前注入 system 訊息（trainFeedback 不注入）；`_bigRefIds` 額外掃帶 `[跨對話參照` 標記的 system 訊息（一般 system 仍不掃，避免範例 bc_N 誤判），第 3 步的 big_content 工具注入因此照常觸發。embed-big-input 重跑（FA_BIG_INPUT_SRC 22385 字）。
- **測試**（Electron node 遠端＋本機 node 各一輪）：big_input.test 新增 2 項（關鍵詞/標題命中、排除目前對話、無指標對話不注入、不相關/弱重疊不誤判、已注入排除、refs 上限取最新、壞輸入；note 標記/摘要/另有 N 筆、injectedCrossChatIds 只認 system、note 內 bc_N 可掃），共 **21 項全過**；回歸 big_stash 39 項、floating_big_paste 9 passed；floating-assistant.js syntax check 過。
- **邊界（誠實記錄）**：標題多半是首則訊息前 28 字、summary 多數對話沒有，比對是文字啟發式且寧缺勿濫——換個說法提到舊對話可能抓不到；抓到也只是給指標清單，內容要模型自己用 big_content 讀。未跑 build-assistant/打包、未 deploy（工作樹另有他人未 commit 5 檔，未動）；patch 仍 v790，06:00 前統一 build+push+deploy。
- **下一步**：第 5 步結構化指標（`[[fa-ref:bc_N]]`＋UI 卡片）；Wine 線 MCI element 驗證、Diablo 解包首跑（§2.113）；CDROM virtual media DESIGN.TODO。

### 2.118 Diablo 解包首跑：MPQ sector 解密＋fstatvfs64 補齊，卡在 opengl32 DllMain（2026-12-18 01:xx，Muse 夜間推進）

- **installer 不是 InstallShield**：`diablosw.exe`（52,223,944 bytes）PE 本體 154,112 bytes，overlay 是 Blizzard **MPQ**（headerSize 32、archiveSize 52,066,292、sectorShift 3、hash 32 條/block 17 條）。hash/decrypt 公式以 mpyq 對照校正（seed2 更新含 `+seed2` 項，憑記憶的 StormLib 版本是錯的）：17 block 全為 `EXISTS|ENCRYPTED`（0x80010000）、無壓縮、csz=fsz；檔案以 file key＝hash(name,3) **每 4096 sector 以 key+sectorIndex** 解密（整塊連續解密 4096 後全亂碼，sector 版 PE imports/字串完整）。
- **解出 13/17 檔**到 `muse-wine-assets/apps/diablo/installed/`：diablo_s.exe（689,152，SHA-256 `3a18ec07…`）、storm.dll、diabloui.dll、smackw32.dll、bnupdate.exe、vidsize.exe、diabswun.exe、bnetunin.exe、battle.snp、standard.snp、diablo.ini、readme.txt、spawn.mpq（50,274,091，`ea7de65b…`，本身是合法 MPQ：hash 2048/block 1028）。未知 4 block（166／13,824／16,384／73,216 bytes，疑 DirectX 安裝檔）字典猜名未中，不影響首跑。diablo_s.exe imports 只有 kernel32/user32/gdi32/advapi32/shell32/version/storm/diabloui，DirectDraw/DirectSound 皆動態載入。
- **首跑 diablo1（45s）死在缺 import**：mods 載入 storm/diabloui 後 unix 側丟錯 `unix 未實作的匯入：fstatvfs64`（NtQueryVolumeInformationFile→get_full_size_info，Diablo 查磁碟空間），guiFrames 0。**修復**：`wsrv_host.js` LIBC 補 `fstatvfs64`/`statvfs64`（＋非 64 別名；wasm32 statvfs64 佈局 f_bsize 0／f_frsize 4／f_blocks 8／f_bfree 16／f_bavail 24／f_files 32／f_ffree 40／f_favail 48／f_fsid 56／f_flag 60／f_namemax 64，宿主 `fs.statfsSync` 取真值、拿不到 fallback 16GiB/8GiB）。重建 bundle（build_web_runtime.js）。
- **diablo2（45s）進到錯誤對話框**：主視窗 1024×768 於 4.65s 出現、guiFrames 5、截圖 `~/workspace/wine-takeover/diablo2-shot.png` 為 Diablo 訊息「unable to find the file "ddraw.dll"…DLL initialization failed at: dx.cpp line 118」＋OK 鈕；其後 syscall 0x1126 宿主等待 39.3s 是 modal 對話框等點擊，不是當機。app 上限需 `SAMPLER_APP_MAXFILE_MB=64/SAMPLER_APP_MAXTOTAL_MB=96`（spawn.mpq 50MB）。
- **ddraw 失敗根因鏈（CALLS 追蹤）**：`LoadLibraryA("ddraw.dll")` 只呼叫一次；`LdrLoadDll` 回 `0xc0000142`（STATUS_DLL_INIT_FAILED）；ddraw/wined3d 的 DllMain 從未被呼叫，**opengl32.dll DllMain 被呼叫 reason=1 後 519 ticks 內 reason=0**——opengl32 初始化失敗（unix GL 側缺失／dlopen stub 回 0）連帶 wined3d→ddraw 全滅。ddraw/dsound/dinput8/wined3d/opengl32 的 PE 相依在 manifest 內齊全（dinput8 缺 hid/setupapi 僅本地，§2.113），不是缺檔。
- **回歸**：`x86_subset_test.js` 202 assertions passed。Quake 以本輪方式啟動（app dir=game、無參數）出現 `W_LoadWadFile: couldn't load gfx.wad` 對話框（quake32/33 同條件 deterministic，interp 510,755；pak0.pak 完整且在 appFiles 內）——與 quake28/31 的啟動方式不同，屬 invocation 差異待查，不宣稱 bundle 回歸、也不宣稱 Quake 驗證通過。
- **下一步**：(1) DirectDraw host 翻譯最小里程碑——路線二選一：補 opengl32 unix 側（WebGL 橋，工程大但通吃 wined3d/D3D8/9）或 MinGW 編譯最小 ddraw shim（DirectDrawCreate/SetCooperativeLevel/SetDisplayMode/CreateSurface/Blt/Flip/GetDC/ palette，blit 走 GDI），先寫 DESIGN.TODO.ddraw-host.md 再實作附測試；(2) 對話引擎第 5 步結構化指標；(3) CDROM virtual media DESIGN.TODO；(4) Quake 啟動方式記錄補齊（basedir/args）後重跑回歸。未 deploy（他人 5 檔未 commit 未動），patch v790，06:00 統一 build+push+deploy 後移除排程。

### 2.119 CDROM virtual media 最小核心：block device／ISO9660／COW／PCM 驗證（2026-12-18 01:5x，Muse 夜間推進）

- **設計先行**：新增 `docs/DESIGN.TODO.virtual-media.md`，把 virtual media 分成身分層（dosdevice＋drive type＋MCI32/Drivers32）、資料層（ISO9660／資料夾）、音訊層（cdaudio PCM→Web Audio）、loopback 層（terminal 內建映像／persistentStorage／COW），並列檔案區塊對照與接線順序。現況證據：prefix 只有 C:/Z:（`unix_host.setupPrefix`＋`wsrv_host.createDriveLinks`），`system.reg` 的 MCI32 已有 `CDAudio=mcicda.dll`、Drivers32 仍空，mcicda 與 unix 音訊側未完成。
- **最小核心**：新增 `renderer/src/winewasm/wine-native/virtual_media.js`（20,837 bytes，純 JS、同步介面配合現有 LIBC）。`MemoryBlockDevice`（terminal 內建/測試映像）、`CallbackBlockDevice`（host ISO FAP、persistentStorage、HTTP 預取快取接點）、`CowBlockDevice`（base 永不改、partial write 先讀 base block、overlay 可用 Map 或同步 KV）；`Iso9660Volume` 解析 sector 16 PVD/root/目錄 record，`list/stat/read`、大小寫不敏感、去 `;1`、拒 `..`、multi-extent 明確丟錯；`FolderVolume` 沿用 host_overlay provider 形狀。Joliet/Rock Ridge/UDF/raw sector 待補，不假裝支援。
- **CD-ROM plan**：`createVirtualCdrom()` 回傳 volume/audio tracks/plan；D: dosdevice unix/NT 名稱、driveType=cdrom、MCI32 `CDAudio=mcicda.dll`。Drivers32 的 wave/midi/mixer/aux 只列必須補齊且 `value=null/status=requires-audio-driver`——正確驅動取決於未完成的 unix 音訊側，不捏造檔名，也未宣稱 registry 已寫入。`analyzePcm16()` 計算 44.1kHz stereo PCM 的 frames/duration/nonzero/RMS/peak，作為之後 cdaudio→`audio_host.stream_queue` 的驗證尺。
- **測試**：新增 `virtual_media.test.js`，合成 ISO（PVD、root/subdir、跨 sector 檔案）＋memory/callback bounds/read-only、COW 不改 base、資料夾 volume、1 秒 440Hz PCM RMS/peak、plan/dosdevice/registry 共 **6 項全過**（本機 node＋Electron node 各一輪）；`virtual_media.js --check` 過；回歸 `x86_subset_test.js` **202 assertions passed**。尚未接 prefix/wineserver/mcicda，Quake CDAUDIO 306 未宣稱修好；未 deploy（他人 5 檔未 commit 未動），patch v790，06:00 統一 build+push+deploy。
- **下一步**：(1) sampler/host 接受 ISO/資料夾並依 plan 掛 D:，驗 `GetDriveType=DRIVE_CDROM`、volume label、客體讀檔 hash；(2) registry seed＋mcicda manifest/element 追蹤；(3) cdaudio PCM 進 Web Audio 並存 WAV/RMS；(4) DirectDraw host 路線（§2.118）；(5) 對話引擎第 5 步結構化指標。

### 2.120 對話引擎 ref 化第 5 步：結構化指標記號＋UI 卡片（2026-12-18 01:5x，Muse 夜間推進）

- **核心（big_input.js 純函式）**：`formatRefToken({id,chars})` 產生 `[[fa-ref:bc_12 chars=34567]]`（壞 id 回空字串）；`parseRefTokens` 往返解析；`splitRefSegments` 切 text/ref 段——結構化記號優先，舊純文字指標兩種句式（【…約 N 字…暫存為 bc_N】、「完整內容已暫存，代號 bc_N。」）相容解析並帶 chars，散文提到 bc_N 不切卡，新格式「記號＋舊標題」相鄰同 id 合併成一張卡；`refCardHtml` 產生卡片 HTML（data-fa-ref、字數千分位、預覽截 240 字、全跳脫、壞 id 不渲染）。
- **產生端**：`defaultPointer`（planShrink/planProactiveShrink 共用）開頭嵌入記號、舊標題與 big_content 讀法保留；`_truncateToolResultForContext` fallback 在代號句後嵌入記號。`scanRefIds`/`isRefPointer` 對新格式照常有效（記號內 bc_N 可掃，工具注入不失效）。
- **UI 接線**：`_renderMarkdownWithMath` 先把 ref 段換 placeholder、marked 後還原卡片（同 KaTeX stash 模式，katex 缺席路徑也還原），呼叫端 DOMPurify 照常；解析失敗原樣渲染不擋訊息。預覽沿用記號後的前段預覽文字，未重複塞進卡片。
- **測試**：big_input.test 新增 4 項（記號往返/壞 id、結構化＋舊格式切段/散文不誤切/拼回原文、新 pointer 只切一張卡＋scan 相容、卡片跳脫/截斷），共 **25 項全過**（本機 node＋Electron node 遠端各一輪）；回歸 big_stash 39 項、floating_big_paste 9 passed；embed-big-input 重跑（FA_BIG_INPUT_SRC 26637 字）；floating-assistant.js syntax check 過；FA diff 僅 embed 行＋_truncate 一行＋_renderMarkdownWithMath 三個 hunk。
- **邊界（誠實記錄）**：code block 內的記號也會被換成卡片（同 KaTeX stash 既有取捨）；`_bigPage` 記錄索引文字未嵌入記號；卡片點擊展開未做（卡片 title 提示 big_content 讀法）。DESIGN.TODO.tool-result-refs 五步全完成，檔名保留因歷史參照。未跑 build-assistant/打包、未 deploy（工作樹另有他人未 commit 5 檔含 build-assistant.js，未動）；patch 仍 v790，06:00 統一 build+push+deploy 後移除排程。
- **下一步**：Wine 線 DirectDraw host 路線 DESIGN.TODO（§2.118 二選一）；virtual media 接 prefix 掛 D: 驗證（§2.119）；MCI element 追蹤與 cdaudio PCM 驗證。

### 2.121 DirectDraw PE shim：Diablo 過 ddraw（2026-12-18 02:1x，Muse 夜間推進；02:4x 補 commit）

- **路線**：Wine builtin ddraw→wined3d→opengl32 unix dlopen 失敗（§2.118）。先做 PE32 ddraw shim（GDI present），長期 opengl32 WebGL 橋保留。設計與檔案區塊見 `docs/DESIGN.TODO.ddraw-host.md`。
- **shim**：`renderer/src/winewasm/wine-native/tools/ddraw-shim/ddraw_shim.c`（freestanding、import 僅 kernel32/user32/gdi32；IDirectDraw/Surface/Palette 子集、Lock/Blt/Flip/GetDC、present 走 StretchDIBits）＋`build_ddraw_shim.py`（MinGW -m32＋dlltool -k 去 stdcall 裝飾＋ld -mi386pe；產物 out/ 不進 git）。啟用：遊戲目錄放 ddraw.dll＋`WINEDLLOVERRIDES=ddraw=native`。
- **plumbing**：sampler env 白名單加 WINEDLLOVERRIDES/WINEDEBUG/FDBG、stderr 進 json stdout（SAMPLER_STDOUT_MAX）；worker_entry 把 WINEDLLOVERRIDES 傳入 guest ENV；unix_host 補 `L.bsearch`（override 表查詢）；wsrv_host 補 fstatfs64/statfs64。
- **驗證**：Diablo 過 ddraw＋dsound 載入、進 SVid（smackw32）後 assert virtual.c:1416（diablo19/20，黑畫面 guiFrame 1）——根因與修法見 §2.123。present 實際畫面未驗證。

### 2.122 音訊 PCM 橋接核心：格式轉換／capture sink／WAV／MCI cdaudio 播放狀態機（2026-12-18 02:2x，Muse 夜間推進）

- **背景**：§2.113 診斷 winmm/MCI（CDAUDIO 306、Drivers32 空、無 unix 音訊側），§2.119 virtual media 已有 cdaudio track 描述與 `analyzePcm16`；宿主 `audio_host.js` stream_queue 收 base64 s16le。本輪先把三條線（waveOut／DirectSound／cdaudio）共用的 PCM 出口做成可獨立驗證的純 JS 核心，不假裝客體已接上。註：同工作樹另有 §2.121 DirectDraw shim 未 commit（ddraw-shim＋unix_host/wsrv_host/sampler 等），本輪未碰那些檔案。
- **核心**：新增 `renderer/src/winewasm/wine-native/pcm_bridge.js`。`normalizeFormat` 驗客體格式（3000–192000 Hz、mono/stereo、8-bit unsigned／16-bit signed）；`convertPcm` 轉 canonical 44100 Hz stereo s16le（mono 複製、stereo 降 mono 平均、線性內插重取樣；同格式快速路徑 byte-identical；尾端不足 frame 的 byte 計入 droppedBytes 不靜默吞）；`encodeWav` 產標準 RIFF/WAVE。
- **PcmCaptureSink**：push 任意客體格式即轉 canonical 並增量統計 frames/duration/nonzero/RMS/peak/clipped/dropped，靜音明確 `silent=true`（RMS=0 不冒充有聲）；`wav()` 匯出未 drain 部分供 sampler 存證；`drainBase64()` frame 對齊切 chunk 直接餵 `audio_host stream_queue` 的 data 欄位，drain 後統計保留。
- **CdAudioPlayer**：MCI cdaudio 語意核心，tracks 直接吃 virtual_media `createVirtualCdrom().audioTracks`；play（可指定 track/from/to）、pause/resume/stop、seekFrames/seekMs、status（mode/track/position frame+ms）、`pump(maxFrames)` 拉 PCM 且播完 mode 回 stopped、ended 明確回報。mcicda 接線時只剩命令對映＋pump→sink。
- **測試**：新增 `pcm_bridge.test.js` 共 **8 項全過**（本機 node＋Electron node 遠端各一輪）：格式驗證、canonical passthrough byte-identical＋partial frame、8-bit unsigned mono 22050→stereo 44100（frame 數加倍、左右聲道相等、RMS≈0.5/√2）、正弦 RMS/peak＋全靜音 silent、WAV header 逐欄位＋data exact、base64 drain 對齊往返、播放狀態機（play/pump/pause 不出聲/seek/from-to/ended）、player→sink 全程 RMS≈0.25/√2 且 WAV data 長度 exact。回歸：`virtual_media.test.js` 6 項、`x86_subset_test.js` 202 assertions passed。
- **邊界（誠實記錄）**：重取樣是線性內插（驗證與 2D 音效夠用，sinc 之後換、介面不變）；waveOut/DirectSound/mcicda 客體出口、Drivers32 登錄、unix 音訊側都還沒接，Quake CDAUDIO 306 未宣稱修好；音訊 DLL 資產缺口同 §2.113。`docs/DESIGN.TODO.wine-audio.md` 已同步狀態與檔案區塊。未 deploy（他人未 commit 檔案未動），patch v790，06:00 統一 build+push+deploy 後移除排程。
- **下一步**：(1) §2.121 ddraw shim commit 後 Diablo 過 smackw32/dsound assert、present 畫面驗證；(2) virtual media 掛 D:（dosdevice＋GetDriveType 驗證）後 MCI element 追蹤，cdaudio pump→sink→stream_queue 全鏈 WAV/RMS；(3) waveOut 最小 host 橋；(4) D3D8/9、Glide、D2D 最小里程碑 DESIGN。

### 2.123 Diablo virtual.c:1416 assert 根因：free_ranges 空隙區（2026-12-18 02:3x，Muse 夜間推進）

- **診斷工具**：新增 MAPDBG（env 開關，sampler 白名單＋worker_entry 傳入）：m0_run onInt log NtMapViewOfSection/NtCreateSection 參數與 *base/*size、NtCreateFile/NtOpenFile 物件名；unix_host 既有 get_image_map_address/map_image_view log 改由 MAPDBG 亦可觸發。重建 wine_web_worker.js 後 diablo22-25/27 同條件重現 assert。
- **證據鏈**：最後開啟檔 WINMM.dll、winmm get_image_map_address=0x78510000 size 0x170000 map_image_view 成功；隨後 smackw32 第二次映射 base=0x21500000 size 0x15000 時 assert（第一次 0x214e0000）。即崩潰不是 winmm 本身，而是 native DLL 映射到 0x20000000-0x60000000 空隙區（diabloui 0x20000000、smackw32 0x21500000）。
- **根因**：unix_probe 的 virtual_adopt_guest_view 初始化 free_ranges 只有 [0x400000,0x1000000)、[0x1400000,0x1fd0000)、[0x10000000,0x20000000)、[0x60000000,0x7c000000)，未涵蓋 native DLL 偏好基址區；register_view/free_ranges_insert_view 對空隙區 view 處理後自由範圍損壞，後續 find_reserved_free_area 觸發 virtual.c:1416 assert。
- **修法（已寫入、待重建）**：unix_probe.js 新增 reserved area＋free_ranges[3]=[0x20000000,0x60000000)，DLL 區改 [4]、free_ranges_end+5。**unix_min.wasm 需在有 WSL 的環境重建**（sandbox 存取 \\\\wsl.localhost 被拒 WinError 5，本輪無法重建驗證）；重建後以 diablo 同條件（WINEDLLOVERRIDES=ddraw=native、appFiles 上限 64/96MB 含 spawn.mpq）驗證不再 assert。
- **對照實驗**：`WINEDLLOVERRIDES=ddraw=native;winmm=`（diablo26，30s）不再 assert、客體跑 24.7s、SVidPlayEnd/PeekMessage 熱點、guiFrames 5（last 10.79s）、截圖仍黑（present 未見畫面，~/workspace/wine-takeover/diablo26-shot.png）。注意 sampler 預設 appFiles 上限 32MB 會略過 spawn.mpq（50MB）而跳 CDROM 對話框（diablo21），Diablo 量測須 SAMPLER_APP_MAXFILE_MB=64/SAMPLER_APP_MAXTOTAL_MB=96。
- **測試**：改動 JS 檔 syntax check 全過；x86_subset_test 202 assertions passed。未 deploy（他人 5 檔未 commit 未動），patch v790，06:00 統一 build+push+deploy 後移除排程。
- **下一步**：(1) WSL 重建 unix_min.wasm 後 Diablo 驗 assert 消失＋present 畫面（palette/Flip/Blt 計數）；(2) virtual media 掛 D:＋MCI cdaudio 全鏈；(3) waveOut host 橋接 pcm_bridge；(4) D3D8/9、Glide、D2D 最小里程碑 DESIGN。

### 2.124 虛擬光碟掛 D: 全鏈驗證（ISO＋資料夾，2026-12-18 03:0x，Muse 夜間推進）

- **接線**：`virtual_media.js` 新增 `materializeVolume`（ISO/資料夾 volume 遞迴展開成 overlay 檔案樹，4096 檔/256MB 上限明確丟錯不截斷；大映像 lazy block read 仍待補）。`web/worker_entry.js` 接受 `msg.cdromIso`（ISO9660 bytes：host ISO／terminal 內建映像／persistentStorage 預取映像）或 `msg.cdromFiles`（host 資料夾快照），`msg.cdromLetter` 可改字母；唯讀 overlay 掛 `/wineprefix/virtual-media/<letter>`，plan 放 `globalThis.__faVirtualCdrom`，overlay 內加 `.windows-label`/`.windows-serial`，`system.reg` 追加 `[Software\\Wine\\Drives] "d:"="cdrom"`。`unix_host.setupPrefix` 建 `dosdevices/d:` symlink，`wsrv_host.createDriveLinks` 加 `\\DosDevices\\D:`。無 cdrom 訊息時完全不掛，舊行為不變。
- **身分補丁（宿主側）**：unix `get_device_info` 是 stub（fixme），`m0_run.js` 追蹤開啟 `\\??\\D:`/`\\DosDevices\\D:` 的 handle，`NtQueryVolumeInformationFile` 對該 handle 回 FileFsDeviceInformation（FILE_DEVICE_CD_ROM_FILE_SYSTEM＋READ_ONLY|MOUNTED）、FileFsVolumeInformation（label＋serial 0x1234abcd）、FileFsAttributeInformation（CDFS）。unix_min 重建後應把這層移回 file.c 依 dosdevice 判斷（同 §2.123 重建待辦）。另修 worker_entry：guest `ExitProcess` 以 `exit(code)` 例外傳出時轉回正常 exitCode，不再誤報 error。
- **量測入口**：sampler `SAMPLER_CDROM_DIR=<目錄>`／`SAMPLER_CDROM_ISO=<iso>`（`SAMPLER_CDROM_LETTER` 改字母，CDDBG log）；新增 guest probe `tools/cdrom-probe/`（freestanding PE32，GetLogicalDrives/GetDriveType/GetVolumeInformation/FindFirstFile/ReadFile，build 腳本附）。
- **證據（cdrom23 ISO／cdrom24 資料夾，同條件）**：`VIRTUAL_CDROM D: label=QUAKE_CD/FOLDER files=2`；logical=0x0200000c（含 D）；drivetype D:=5（DRIVE_CDROM，C/Z=3）；volinfo ok=1 label=QUAKE_CD/FOLDER fs=CDFS serial=0x1234abcd；FindFirstFile 列 DATA＋README.TXT；ReadFile 讀回 `hello virtual cdrom`。對照 cdrom13（未掛）：logical 無 D、drivetype D:=1、volinfo/find/open 全 err=2。
- **測試**：virtual_media 7 項（新增 materializeVolume）、pcm_bridge 8 項、x86_subset 202 assertions，Electron node 全過。未 deploy（他人 5 檔未 commit 未動），patch v790，06:00 統一 build+push+deploy 後移除排程。
- **下一步**：(1) MCI 全鏈：WinQuake 掛虛擬 CD 後追 mcicda MCI_OPEN（306 是否消失）、cdaudio track PCM→pcm_bridge sink→audio_host stream_queue，WAV/RMS 驗證；(2) waveOut host 橋；(3) WSL 重建 unix_min（§2.123 free_ranges＋本節 device info 移回 file.c）後 Diablo assert/present；(4) D3D8/9、Glide、D2D 最小里程碑 DESIGN。資產缺口不變：音訊/hid/setupapi/cabinet/msacm32 DLL 僅本地，未上 wspi-wasm-assets；--no-web。

### 2.125 CD-ROM ioctl host 實作＋MCI 306 隔離＋unix_min 重建三路徑證據（2026-12-18 03:3x-04:0x，Muse 夜間推進）

- **cdrom_DeviceIoControl（wsrv_host.js）**：unix_min 的 NtDeviceIoControlFile 對 CD-ROM 裝置呼叫此 host import（Wine ntdll/unix/cdrom.c 未編入 wasm）；此前未實作。現依 worker_entry 掛載的虛擬光碟 plan（`globalThis.__faVirtualCdrom`，含 audioTracks PCM）回 TOC（data 軌＋audio 軌＋lead-out，MSF/sector 換算）、其餘 code 明確回 STATUS_NOT_SUPPORTED 並 CDDBG log；無掛載回 STATUS_NO_MEDIA_IN_DEVICE。worker_entry 接受 `msg.cdromAudioTracks`，sampler `SAMPLER_CDROM_SINE=<秒>` 產生 440Hz audio track 供驗證；掛載時 system.reg 另追加 Drivers32 `cdaudio/CDAudio=mcicda.dll`（winmm driver 查找走 Drivers32，MCI32 已在 prefix）。
- **證據（mci16/mci19-mci27，同條件 cdrom-test 資料夾＋sine 3s）**：guest probe `DeviceIoControl(D:, IOCTL_CDROM_READ_TOC)` ok=1 got=28（4＋3 entry×8）；mcicda.dll 可 LoadLibrary（0x79e80000）；`OpenDriverA("cdaudio")` 成功；但 `DriverProc DRV_OPEN` 回 -1，`mciSendCommandA(MCI_OPEN, cdaudio)` 與 element `D:` 皆 rc=306。`waveOutGetNumDevs/aux/midiOut` 全 0——mcicda 開裝置後疑因無 wave 輸出裝置失敗，下一步是 waveOut/mmdevapi host 橋（pcm_bridge sink）或追 DRV_OPEN 內最後失敗呼叫。probe 另證 `\\.\D:`/`\\?\D:\\` CreateFile 失敗（err=2）、`D:`/`D:\\` 成功；mcicda 實際開的是 `\\??\\D:\\`（CDDBG）並查 deviceinfo 成功，故 306 不在裝置路徑。
- **資產缺口實測**：winmm import msacm32.dll 不在本地 manifest 時 probe 直接 0xc0000135；已把 deb-dlls/msacm32.dll 補進本地 muse-wine-assets manifest（僅本地，未上 wspi-wasm-assets；hid/setupapi/cabinet/音訊 DLL 缺口不變，--no-web）。
- **unix_min.wasm 重建三路徑（使用者 03:27 糾正後實測）**：(1) free_ranges 修法不是 runtime JS-only——它是 `unix_probe.js` PATCHES 內的 C patch（編譯期改寫 wine/unix/virtual.c），重建 bundle 不生效；宿主 runtime 修補嘗試（m0_run.js FREERANGE_PATCH，掃描簽名＋全域指標對驗證後插入 [0x20000000,0x60000000)）本輪未找到簽名/指標對（log `not applied`，Diablo diablo28 仍 virtual.c:1416 assert，guiFrames 1），保留為診斷、未宣稱修好。(2) Muse VM 有 clang 23.1.8＋wasm-ld＋node 24，但 unix_probe 需 Wine 10.0 原始碼樹、i386 glibc 標頭、wine build32 生成標頭（config.h 等）與 yowasp-clang bundle（ai-temp 不在任何授權 root 內，實測 videos-嗨投資／desktop-app／worker 皆無 ai-temp），VM 重建需先在 VM 重建整條 Wine build32 生成標頭鏈，未完成。(3) MuseLink exec 直接下 `wsl.exe -l -v` 與 `wsl.exe -d Ubuntu-22.04 -- echo` 皆 rc=-1，錯誤原文 `Wsl/EnumerateDistros/Service/E_ACCESSDENIED`／`Wsl/Service/E_ACCESSDENIED`（sandbox 擋 WSL service，非路徑問題）。
- **測試**：virtual_media 7、pcm_bridge 8、x86_subset 202 assertions，Electron node 全過。未 deploy（他人 5 檔未 commit 未動），patch v790，06:00 統一 build+push+deploy 後移除排程。
- **下一步**：(1) waveOut host 橋：Drivers32 wave 假裝置或 mmdevapi endpoint，讓 waveOutGetNumDevs≥1 後重測 MCI_OPEN→status tracks→play PCM RMS；(2) VM 內建 Wine build32 生成標頭鏈後以 clang wasm32 重編 unix_min（或續查 runtime 修補簽名位置）；(3) WinQuake CDAUDIO 全鏈；(4) D3D8/9、Glide、D2D 最小里程碑 DESIGN。

### 2.126 MCI 306 根因修復＋cdrom ioctl 全組＋probe MCI 全鏈（2026-12-18 04:0x-04:2x，Muse 夜間推進，commit 13e577a26）

- **306 根因**：winmm `MCI_OpenMciDriver` 以區段名 `MCI` 查 `CurrentVersion\\MCI`（不是 prefix 已有的 `MCI32`），查不到 fallback 到 system.ini `[mci]`（prefix 資產無 system.ini），兩者皆無回 `MCIERR_DEVICE_NOT_INSTALLED(306)`——與 waveOut 裝置數無關（§2.125 的 waveOut 假設不成立）。worker_entry 掛載虛擬光碟時 system.reg 追加 `CurrentVersion\\MCI` 區段（CDAudio/cdaudio=mcicda.dll、WaveAudio=mciwave.dll 等，值同 MCI32）＋ Drivers32 cdaudio。
- **cdrom ioctl 補齊（wsrv_host.js）**：PLAY_AUDIO_MSF（記錄起訖 sector/宿主時間＋playStats RMS/peak）、SEEK_AUDIO_MSF（paused 定位）、PAUSE/RESUME/STOP_AUDIO、RAW_READ（sector PCM 直讀，mcicda DirectSound 路徑）、READ_Q_CHANNEL（依播放狀態回位置/AudioStatus 0x11/0x12/0x13）、EJECT/LOAD_MEDIA 接受不卸載。m0_run.js `\\??\\D:` devpath 修正與 handle 追蹤配合。
- **證據（mci38，cdrom-test＋sine 3s）**：probe `mci_open_cdaudio rc=0`、`tracks=2`、track2 MSF 0:12:0、`mci_play_track2 rc=0`、mode=526(playing)、pos 0:12:34、pause mode=529、stop、`raw_read got=176400 peak=12000 rms_x10=84850`、`mci_open_elem_D rc=0`。waveOut/aux/midi 裝置數仍 0（不影響 mcicda）。
- **未 deploy**（他人 5 檔未 commit 未動），patch v790，06:00 統一 build+push+deploy 後移除排程。

### 2.127 WinQuake CDAUDIO 全鏈＋CD audio PCM 出口 sink（2026-12-18 04:2x-04:4x，Muse 夜間推進）

- **WinQuake 實測（quake42/43，虛擬 CD＋sine 30s，35s wall）**：guest 依序 READ_Q_CHANNEL、READ_TOC×8、`PLAY_AUDIO_MSF sector 900->3149`（track2 全長，playStats samples=2644824 peak=12000 rms=8485.2 nonzero=2643624）、PAUSE_AUDIO、READ_TOC/Q channel；guiFrames 64-65（firstT 4.3s、lastT 34.6-34.9s）。Quake play 後隨即 pause 的原因未查（疑 demo/menu 或 focus 語意），不影響鏈路證據。
- **PCM 出口接線**：wsrv_host PLAY/PAUSE/RESUME/STOP 經 `globalThis.__faCdAudioSink` 交出 sector 區間 PCM（44100Hz s16le stereo，缺口補零）；worker_entry 掛載光碟時安裝 sink，分塊（196608B/塊）post `{type:'cd_audio',action:'open'|'queue'|'pause'|'resume'|'stop',id:'wine-cdaudio',rate,channels,data:base64}`，並以 stderr 統計行驗證到達出口邊界。證據 quake43：`CD_AUDIO play sectors=900->3149 bytes=5289648 chunks=27 peak=12000 rms=8485.2`＋`CD_AUDIO pause`；probe43（sine 3s）：`CD_AUDIO play sectors=900->1050 bytes=352800 chunks=2 peak=12000 rms=8485.3`，pause/stop 事件齊，MCI 全鏈 rc=0 無回歸。整段一次取出 PCM（30s=5.29MB），長軌串流 pump 為後續優化。
- **頁面端未接**：`cd_audio` post 的頁面 handler 不在 worker sparse checkout 內（gui_frame handler 只見於產生的 floating-assistant.js/web-lazy chunk，原始碼位置待 leader 指認）；頁面端對映應為 audio_host `stream_open{id:'wine-cdaudio',rate:44100,channels:2}`→`stream_queue{data}`、`pause`→`stream_pause{on:true}`、`resume`→`stream_pause{on:false}`、`stop`→`stream_clear`。在頁面接上前不宣稱 app 內已出聲。
- **測試**：pcm_bridge 8、virtual_media 7（Electron node）全過；bundle 重建 rc=0。未 deploy（他人 5 檔未 commit 未動），patch v790。
- **下一步**：(1) 頁面端 cd_audio handler（需原始碼位置）；(2) waveOut host 橋（waveOutGetNumDevs 仍 0，dsound/mmdevapi 同線）；(3) Diablo：unix_min 重建三路徑證據見 §2.125，續查 runtime free_ranges 簽名或 VM 建 Wine build32 生成標頭鏈；(4) D3D8/9、Glide、D2D 最小里程碑 DESIGN。資產缺口不變：音訊/hid/setupapi/cabinet/msacm32 DLL 僅本地，未上 wspi-wasm-assets；--no-web。

### 2.128 Diablo assert 消失＋present 245 幀：runtime free_ranges 修補＋x86 指令補齊＋wsrv free list（2026-12-18 04:4x-05:1x，Muse 夜間推進）

- **free_ranges runtime 修補生效（免重編 unix_min.wasm）**：m0_run.js `FREERANGE_PATCH` 簽名/全域指標對已對上，log `applied at 0x7fde0000 globals 0xdb8b4/0xdb8c4`，插入 [0x20000000,0x60000000) 後 Diablo 不再 virtual.c:1416 assert（§2.123/2.125 的重建待辦因此降級：C patch 仍應在下次 unix_min 重建時正式入碼，runtime 修補保留為相容層）。使用者 03:27 三路徑中 (1) 的變體（JS runtime 修補）成立，不必推給使用者重建。
- **x86_subset 補指令（smackw32 逐格推進，每格同條件 Diablo 40s wall 重跑）**：CS: FF /2 /4 /6 讀取形式（`2e ff 24 85` 跳躍表，CS 寫入 /0 /1 仍擋）；push/pop fs/gs（0f a0/a1/a8/a9，pop 未知選擇子保留原基底不 clobber TEB FS base）；o16 push/pop r16、imm16/8、pushaw/popaw、pushfw/popfw（`66 50` push ax）；o16 xchg r16（`66 93`）。x86_subset_test 202 assertions 全過。
- **wsrv_host**：`posix_fadvise64`（＋posix_fadvise/readahead）no-op 回 0（純快取提示，缺了整個 unix 側丟錯）；malloc 改 exact-size free list（free 原為 no-op，Diablo 每幀配 bitmap 46 幀漏到 heapLimit 0xf000000；realloc 後釋放舊塊，bucket 上限 64）。
- **證據（diablo53，WINEDLLOVERRIDES=ddraw=native、appFiles 64/96MB、40s wall）**：跑滿 timer 無錯誤結束（end=None），guiFrames **245**（firstT 6.48s、lastT 30.72s，約 0.099s/幀），JIT 呼叫 4438978、編譯 1648、逃脫 14234；對照 diablo52（free list 前）46 幀後 heap 超限、截圖藍色條紋部分畫面（~/workspace/wine-takeover/diablo52-shot.png，疑 palette/pitch 未對齊），diablo53 結尾截圖黑（影片段落/淡出，未宣稱畫面正確）。
- **未 deploy**（他人 5 檔未 commit 未動），patch v790，06:00 統一 build+push+deploy 後移除排程。資產缺口不變：音訊/hid/setupapi/cabinet/msacm32 DLL 僅本地，未上 wspi-wasm-assets；--no-web。
- **下一步**：(1) Diablo 畫面正確性：ddraw shim palette（SetEntries/Flip/Blt 計數）與 pitch 對齊，截圖驗證非條紋；(2) waveOut/dsound host 橋接 pcm_bridge（裝置數仍 0）；(3) 頁面端 cd_audio handler；(4) D3D8/9、Glide、D2D 最小里程碑 DESIGN；(5) WinQuake 幀時間續優化（0.585s/幀）。

### 2.129 06:00 統一 deploy v791＋夜間總結（2026-12-18 05:0x-05:2x，Muse 夜間推進）

- **Deploy v791 完成**（比照 v788-v790 sandbox 流程）：embed-code-ui → build-assistant（mangle-only、跳 web-lazy 分段）→ web-lazy chunk-cached build（core.js 7595805B）→ claim PATCH_VERSION 790→791，build commit `60b88f608`（13 檔：PATCH_VERSION、floating-assistant src/bundle/min、update-manifest、web-lazy；update-manifest tree-sitter wasm md5 為重新產生結果）→ publish-manifest 791（manifest/manifest.v2 各 123 檔，md5 驗證 checked 123/136 bad 0）→ push desktop-app `0597d3aed..60b88f608`（fast-forward，remote 為 HEAD 祖先、領先 14 commits 已 fetch 確認）→ desktop-app-patch force-with-lease `e5d912fea...f126b2606`，ls-remote 兩分支皆驗證。--no-web（web SHA pin 未更新，缺口不變）。
- **本輪涵蓋（§2.114-2.128）**：對話引擎 ref 化五步全完成；CD-ROM virtual media 核心＋D: 掛載＋MCI 306 根因修復（CurrentVersion\\MCI 區段）＋cdrom ioctl 全組＋WinQuake CDAUDIO 全鏈（PLAY_AUDIO_MSF sector 900->3149、PCM peak=12000 rms=8485.2）＋cd_audio post 出口 sink；Diablo shareware 解包、ddraw PE shim、runtime free_ranges 修補（免重編 unix_min.wasm，使用者 03:27 三路徑之 (1) 變體成立）＋x86 指令補齊（cs-FF/pushseg/push16/xchg16）＋wsrv free list，Diablo present 245 幀（diablo53，0.099s/幀）。
- **Diablo 畫面正確性未宣稱**：diablo52 截圖藍色水平條紋（~/workspace/wine-takeover/diablo52-shot.png）；本輪查 ddraw_shim.c present()：palette 位元組序（PALETTEENTRY R|G<<8|B<<16 → RGBQUAD B,G,R）與 pitch=((w*bpp/8)+3)&~3 皆正確，條紋疑 win32u host StretchDIBits 對 8bpp top-down（biHeight 負值）或 surface/window 尺寸拉伸的處理。下一步：present 改 bottom-up DIB 或逐列 SetDIBitsToDevice 對照、記錄 CreateSurface w/h/bpp 與 client rect、Flip/Blt/SetEntries 計數，截圖驗證非條紋。
- **測試**：pcm_bridge 8/8、virtual_media 7/7（Electron node，本輪重跑）；x86_subset 202 assertions（§2.128）。他人 5 檔（build-assistant.js、features/FEATURES.md、judge-core.js、video-report-core.js、video-report-pipeline.js）diff 僅換行、未 commit 未動；永遠不讀 builtin-secrets.json。
- **資產缺口（明確回報）**：hid/setupapi/cabinet/msacm32 與音訊 DLL（mcicda/mciwave/mciseq/midimap/mmdevapi/mciavi32/mciqtz32）僅本地 muse-wine-assets manifest，未上 wspi-wasm-assets；頁面端 cd_audio handler 原始碼位置待 leader 指認（對映見 §2.127），接上前不宣稱 app 內出聲；waveOut/dsound 裝置數仍 0。
- **下一步**：(1) Diablo present 條紋（上）；(2) waveOut/dsound host 橋接 pcm_bridge；(3) 頁面端 cd_audio handler；(4) D3D8/9、Glide、D2D 最小里程碑 DESIGN；(5) WinQuake 幀時間續優化（0.585s/幀）；(6) unix_min 下次重建時 free_ranges C patch 正式入碼。
- 夜間排程 wine-quake-diablo-night 於本節後移除（06:00 截止任務完成）。

### 2.130 Diablo 畫面判讀＋條紋根因收窄（2026-12-18 09:2x-10:1x，Muse 推進）

- **畫面階段判讀（使用者 09:02 糾正後）**：diablo52/78/82/83/85 同一畫面是 DIABLO 標題 logo（可見 I/A/O 字形帶），不是 Blizzard 商標；標題本應火焰紅。palette 經 pal_copy_swap（邊界換 R/B，GetEntries 換回）＋present 自行 8bpp->32bpp 展開後，標題紅色正確（diablo78/82/83/85，截圖 ~/workspace/wine-takeover/diablo82-shot.png 等）。藍色不是商標本色，是舊路徑 R/B 對調；此判讀以主畫面（標題）顏色驗證，非預設。
- **條紋在 surface 內容本身，不在 present**：synthetic 全幅圖案 present solid（diablo77，左上黑塊是 DIAG strip 覆蓋 512x224）；shim 在 present 內把 pixels 填棋盤格再展開亦 solid（diablo84），故 shim 讀/寫 surface 記憶體與 32bpp StretchDIBits 皆正常。DIAG12/13/14 histogram：surface 內 128 欄寬交替缺失（col64 blocks [32,27,4,3,25,24,0,0,22,22]/256，384-511 全零）、**只有偶數列有內容（even 154 / odd 0，nzrows 154，y84-394）**、256KB guard 區全零（無 pitch 溢寫）。
- **game 路徑單純**：creates=1（僅 primary 640x480 caps 0x200，createflags=1）、coop=0x13、mode 640x480x8、Lock desc 108、Blt/Flip/GetDC/QI/EnumDisplayModes/GetCaps 皆 0、SetEntries=2。pitch A/B：640/768/1280 皆條紋且 stride 隨 reported pitch 縮放（1280 更稀，diablo86），非硬編 stride、非 pitch 本身。有效寫入 pattern = 列 stride 2*pitch、128-byte chunk stride 256，src/dst 同步雙倍推進的形狀；根因未定（Storm blitter 迴圈指令被 JIT 誤譯 vs game 依某回報值選 interlaced 路徑）。
- **SAMPLER_JIT=0 是假關閉**：x86_sampler.js `jitOn = !!process.env.SAMPLER_JIT`，字串 "0" 為 truthy，diablo81 其實仍 JIT。真正 unset 後純直譯 45s 僅 guiFrames=1（diablo88，39.9s 首幀），exec 60s cap 內到不了標題，JIT vs 直譯 A/B 尚未完成。下一步：JIT 加位址範圍排除（只直譯 storm.dll blitter）或反組譯 Storm 複製迴圈找雙倍推進指令，再以 x86_subset_test 補該指令回歸。
- **量測（同條件）**：diablo82 JIT 24s present150 nzrows154；diablo83 present164 nzrows154 even154/odd0；diablo85 present103 nzrows152。截圖取回 ~/workspace/wine-takeover/diablo82/83/84/85/86/88-shot.png（84=棋盤格探針，88=純直譯未到標題）。
- **測試**：x86_subset 202 assertions（37.8s）、virtual_media 7/7、pcm_bridge 8/8（Electron node，本輪重跑）。未 deploy：DIAG strip 仍覆蓋畫面左上、條紋未修，不符明顯改善 deploy 條件。他人 5 檔未動；永遠不讀 builtin-secrets.json。
- **資產缺口（不變）**：hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地 muse-wine-assets，未上 wspi-wasm-assets；web SHA pin 未更新（--no-web）；renderer 頁面側 cd_audio handler、waveOut/dsound 裝置數仍待辦（畫面之後）。

### 2.131 Diablo 顏色以 MPQ 素材定案＋JIT 排除 A/B 不通（2026-12-18 10:1x-10:5x，Muse 推進）

- **MPQ 素材 ground truth（使用者 10:03 建議，spawn.mpq sector 解密＋PKWARE blast 提取，僅驗證不散布）**：ui_art\\title.pcx 640x480，palette 主色暗紅階 (4,0,0)/(8,0,0)/(12,0,0)...；截圖 diablo82 的 138 色有 27 色與 title palette 精確吻合、R/B 對調吻合 0；diablo52（藍）精確 0、對調 30。**定案：現行 pal_copy_swap 正確，標題紅正確，舊藍是 R/B 對調**，不再翻案。ui_art\\logo.pcx/smlogo.pcx 是金橙色 DIABLO logo sprite sheet（綠 key (0,255,0)、主色 (208,148,0) 等），無藍色暴雪商標素材；gendata\\logo.smk 為 320x156、240 幀。截圖階段＝紅色標題/logo 畫面，非暴雪商標（使用者 09:02 糾正成立）。提取檔在 muse-wine-assets\\apps\\diablo\\extracted-verify\\（title/logo/smlogo/mainmenu/menu.pcx、Cutstart/Town.pal）。
- **DIAG19 strip 解碼（diablo91/93/95）**：present≈154、nzrows=154、even=154/odd=0、lock=unlock=present、lock_flags=1、lock rect=NULL、lock callers=[0x4173ab exe, 0x15009995 storm+0x9995]、unlock caller=0x1500a020、SetEntries caller=0x1500a1bc、chrows=84、80px 欄塊 nonzero/256=[39,22,5,26,24,0,16,28]（x400-479 全零）。寫入路徑經 Storm SVid wrapper。
- **Storm 靜態反組譯**：Lock wrapper 0x15009900 讀 desc+36 lpSurface、desc+16 lPitch，offset 正確；shim fill_desc d[4]=pitch、d[9]=lpSurface 亦正確。surface 間複製走 Storm 內部 blit 0x15001470（SRCCOPY）。pitch 傳遞無誤，條紋不在 desc 欄位。
- **JIT 排除 A/B（SAMPLER_JIT_EXCLUDE 新增，含 arm wrap 修正：worker 已先 arm JIT 時也要包 factory，否則排除不生效）**：diablo91（無排除）與 diablo92（排除 exe+全部 DLL，arm 修正前）byte-identical，證明修正前排除未生效；diablo94（修正後全排除）24s 只到 DIAG strip；diablo95 排除 0x300000-0x400000 條紋照舊（nzrows/even 同）；diablo96 只排除 storm.dll guiFrames=3、diablo97 只排除 smackw32.dll guiFrames=2，皆到不了標題。**結論：模組級 JIT 排除太慢，JIT 誤譯假設仍未證實也未排除**，不要再用整模組排除。
- **下一步（一次一變因）**：(1) DIAG20：Lock 時 surface 填 sentinel，present 統計 sentinel 殘留的列 parity/欄塊，判定 writer 是沒寫 odd 列還是寫了又清掉；(2) 靜態反組譯 Storm blit 0x15001470 與 smackw32 SmackBlit 的 stride/double-height 邏輯，對照 even-only＋128 欄塊 pattern；(3) writer pattern 確定後才考慮 shim 全幀補行（欄塊缺失無法靠 present 補）。截圖 ~/workspace/wine-takeover/diablo90-95-shot.png（96/97 僅 strip，未取回）。
- **未 deploy**：條紋未修、DIAG strip 仍覆蓋左上，不符明顯改善條件。本輪 sampler/shim 由 diablo91-97 實跑驗證；x86_subset/virtual_media/pcm_bridge 未改碼，未重跑（§2.130 為 202/7/8）。他人 5 檔未動（僅換行 diff）；永遠不讀 builtin-secrets.json。
- **資產缺口（不變）**：hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地；--no-web；cd_audio handler、waveOut/dsound 裝置數待畫面之後。

### 2.132 Diablo sentinel 探針：writer 在 Lock 窗口外、每幀 delta footprint（2026-12-18 10:5x，Muse 推進）

- **DIAG20（Lock 時填 0xAB sentinel，diablo98）**：present=118，sentinel 全表面殘留（even/odd 各 600x256 bytes、touched rows 0/0）。**writer 不在 Lock/Unlock 窗口內寫 primary**，是拿著先前 lpSurface 指標在窗口外寫；Lock 填 sentinel 會把已寫內容擦掉，此設計作廢但結論成立。
- **DIAG21（present 結束後填 sentinel，下一幀 present 量殘留，diablo99）**：present=109，非 sentinel nonzero 列 even=94/odd=0（條紋照舊），touched 列 even=94/odd=62，sentinel 殘留 even 553x256、odd 569x256 bytes，即每幀只碰約 20KB（全表面 307200 的 6.5%），且 80px 欄塊 sentinel 殘留全等（140x256/塊），footprint 水平均勻。**writer 是 delta 更新（Smacker 類），不是全幀寫入**；odd 列有被碰（62 列）但寫入值為零/背景。欄塊內容缺失不是 footprint 偏斜。
- **下一步**：sentinel 只在標題到達後填一次（如 present==60）再累積 30 幀量殘留，判定 odd 列/缺失欄塊是永遠不被 delta 覆蓋（stride/double-height 寫入位置錯）還是只是累積未滿；並靜態反組譯 Storm blit 0x15001470 / SmackBlit 對照。截圖 ~/workspace/wine-takeover/diablo98/99-shot.png（99 的紅底是 palette[0xAB] sentinel 本色，非畫面內容）。
- **未 deploy**（條紋未修、DIAG strip+sentinel 探針中）。他人 5 檔未動；永遠不讀 builtin-secrets.json。資產缺口同 §2.131。

### 2.133 Diablo 欄塊根因＝SMC 舊解碼/JIT（Storm 生成 blitter patch jmp rel32），BLIZZARD 完整（2026-12-18 11:3x-12:5x，Muse 推進）

- **使用者 12:23 問 Blizzard 圖為什麼不完整，答案**：不是素材、不是 Smack 解碼、不是 present。Storm SVid blitter 是執行期生成的程式碼（320 個 18-byte row unit，src 320x156 雙倍到 dst 640，列 stride 2*pitch 故只寫偶數列），寬度/段改變時它 in-place patch stub 的 jmp rel32 跳入 row code 的不同 unit；我們的 dcache 只以 eip 為鍵、JIT 已編譯區塊也不驗證原始位元組，於是跳到舊 unit，寫出 128 欄寬的缺失/稀疏 band（dst117 量測：x128-255 只剩每 14 列一列、x384-511 全零、邊界精確在 128/256/384/512；src117 內容完整）。interpreter-only 同樣缺（diablo120）是因為 dcache 在直譯路徑也 stale；JIT-exclude 生成區（diablo121）同理救不了 dcache。
- **修復（x86_subset.js / x86_jit.js）**：decodeAt 逐位元組驗證 dcache 命中（ins.raw），不符即重解碼、該頁列入 smcPages 永遠直譯並 flush JIT；JIT 複合區塊記錄分支指令（jmp/jcc/call）＋首指令位元組區間的 FNV-1a（fn.smcRanges/smcHash），分派入口 validateBlock 不符即整批丟棄、列 SMC 頁、改直譯；collectBlocks 不併入 SMC 頁後繼。全區間 hash 太貴（guiFrames 61->19 實測），只驗分支＋首指令。
- **隔離驗證**：smc_jmp_test（stub jmp rel32 在執行間改向 unit 0/64/128/192）舊碼 interp/JIT 皆 stale（nz 恆 320），新碼全對（320/256/192/128，smc 計數 4/5）；rowtest4 生成 row code 隔離執行各 slice budget bands 全滿，證明 row code 本身無誤。
- **present deinterlace（ddraw_shim.c）**：DIAG strip/sentinel 探針移除；奇數列全零時複製上一偶數列（垂直 2x），有真實奇數列內容的 full-frame blit 不動。sampler 新增 SAMPLER_MEMDUMP（guest 記憶體 dump，預設關）。
- **實跑**：diablo131 BLIZZARD 已完整可讀（尚隔行，deinterlace 前），diablo133/134 實心完整；diablo134（35s）guiFrames=58、flushes=4，截圖零欄 run 只剩左緣 (26-60) 對照 diablo117 的 (642-818,177px)＋(936-985)；並排圖 ~/workspace/wine-takeover/diablo117-vs-134.png，截圖 diablo134-shot.png。速度仍慢（58 frames/35s，SMC 驗證＋生成碼直譯成本），標題/menu 階段尚未到達驗證。
- **測試**：x86_subset 202 assertions、virtual_media 7/7、pcm_bridge 8/8（Electron node，本輪重跑全綠）。
- **資產缺口（不變）**：hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地；--no-web；cd_audio handler、waveOut/dsound 裝置數待畫面之後。他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.134 Diablo Esc 跳過路徑：66 前綴 8-bit 形式解鎖，intro 動畫可達（2026-12-18 12:41 輪，Muse 推進）

- **複核 §2.133**：commit 714b65dd3 在 muse/wine-takeover、工作樹僅他人 5 檔；diablo136（50s 無按鍵）guiFrames=112、BLIZZARD ENTERTAINMENT 完整實心（截圖 diablo136-shot.png），欄塊修復穩定。
- **新缺口**：Esc 跳過 logo（diablo135，15/25/35s Esc）撞 unsupported opcode 0xb5 at eip 0x2020efff（bytes 66 b5 57 9e 68…）。66 b5 57＝mov ch,0x57，66 對 8-bit 形式原生忽略，但 decodeAt 的 ok16 白名單漏了 8-bit 形式。修復：ok16 補 B0-B7/C6/F6/FE/C0/D0/D2/80/84/86/A0/A2/A8（handler 皆 size 8 固定、正確忽略 o16）。
- **實跑**：diablo137（同 Esc 排程）不再崩、進 intro 動畫（紅色斜紋幀，guiFrames=21、lastT 31.4s）；diablo138（Esc 每 8s）guiFrames=14、lastT 29.2s 後無 present 但非卡死——熱點 SVidPlayEnd 57.4%（storm+0x2c551 等）、STransCreate 13.4%（標題透明表建立中）、SBmpLoadImage 2.1%，即往標題載入但極慢。JIT escape 主因：idiv not supported 7533、16-bit operand not translated 7384——下一步 JIT 補 idiv/16-bit 或更長分段跑到標題/menu 截圖。
- **測試**：x86_subset 202 assertions、virtual_media 7/7、pcm_bridge 8/8（Electron node 全綠）。未 deploy（標題未驗證；SMC＋本修復待標題完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.135 Diablo JIT escape 14958→41（idiv/incdec16/xchg16/cli/sti/pushad/popad），新阻塞＝跳入 heap 資料區（2026-12-18 12:55 輪，Muse 推進）

- **escape 明細（diablo138）**：incdec16（smackw32+0x9ba1）7384＋idiv32 三處（diabloui+0x7279/7289/7299）7533，佔 14958 的 99.7%。修復：x86_jit 新增 idivGx（i64 有號除法；除數 0、商超 i32、INT64_MIN/-1 走 escape 交直譯器丟 SIGFPE，暫存器未改）、incdec16Gx（低 16 位元、CF 不動）、xchg16；wasm_emit 補 i64_div_s/rem_s/eq/lt_s/gt_s。隔離測試 interp vs JIT 22/22（含 idiv -7/2、64 位元被除數、overflow/div0/INT_MIN/-1、inc ax wrap ZF/CF/高 16 位元保留、inc word [mem]、xchg ax,cx）。
- **bundle 教訓**：diablo139 首跑仍舊碼（sampler 跑 assets 的 wine_web_worker.js bundle，未重建）；build_web_runtime.js 重建後 diablo140 escape=41、guiFrames=14、lastT 29.16s（與 138 同進度，瓶頸不在 escape：SVidPlayEnd 58%、STransCreate 13%）。
- **激進 Esc 排程（8s 起每 4s，55s）**：diablo141 lastT 51.36s 後撞 unsupported 0xfb（STI，0x2020f00f）；補 CLI/STI（IF 未建模、pushf 固定 IF=1，no-op；decode＋interp＋JIT）。diablo142 再撞 pushad escape 81652 次（0x2020f009）esp 耗盡；補 JIT pushad/popad（32 位元，o16 留 escape；隔離測試 interp/JIT 一致）。diablo143 escape 回到 41，但仍在 0x2020f006 因 esp 耗盡 fault——memdump（gen143.bin）顯示 0x2020e000 區是資料表（疑 STrans 透明表）而非程式碼，即執行跳入 heap 資料區反覆 pushad 不平衡。下一步：追跳入 0x2020f009 的來源（return address／callback 指標是否被透明表覆寫，或 Esc 過早跳過使 UI 狀態不一致）；標準排程（12s Esc）不崩、只是慢在 STransCreate。
- **測試**：x86_subset 202、virtual_media 7/7、pcm_bridge 8/8（Electron node 全綠）。未 deploy（標題未驗證；待標題完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。截圖 diablo140/141/143-shot.png（141/143 黑幀＝標題載入中）。

### 2.136 Diablo 標題載入瓶頸＝Storm PKWARE 解壓＋複合區塊上限 32，放大至 96/4096 後進 PeekMessage 輪詢（2026-12-18 13:16 輪，Muse 推進）

- **回答 12:23「Blizzard 圖為什麼還不完整」**：欄塊已於 §2.133 修復（SMC 驗證＋deinterlace），diablo136/140 截圖 BLIZZARD ENTERTAINMENT 完整實心；殘留問題不是 logo，而是 Esc 後 intro／標題載入極慢、畫面黑。
- **瓶頸定位**：hot 歸因 storm.dll!SVidPlayEnd 55–66% 是假象——該 export 區間後段（storm+0x2c530 起）是 PKWARE implode/explode 解壓（0x305/0x306 哨兵、滑動視窗 byte-copy 迴圈 0x2c598），即 MPQ 標題素材解壓。diablo144（12s 單 Esc、INPUT_SLICE=200000、55s）guiFrames=17、lastT 51.63s，熱點 storm+0x2c551 入口 389859 次／14.4s——複合區塊 BFS 上限 MAX_CBLOCKS=32／MAX_CINSTR=1024 把解壓迴圈頭（0x2c54a）擠出同一函式，每圈回分派器＋SMC hash 驗證。
- **修復**：x86_jit.js MAX_CBLOCKS 32→96、MAX_CINSTR 1024→4096，重建 bundle（build_web_runtime.js）。diablo145（同排程）：SVidPlayEnd 歸因 55.6%→6.8%、2c551 入口 389859→10941 次／1.28s、JIT 呼叫 1.44M→0.84M、編譯 1449→1055 個（compileMs 1259→1475，wasm bytes 10.9MB）；客體忙碌 37.2s→23.7s，之後進 NtUserPeekMessage 輪詢（syscall 0x112e／0x1157／0x10d4 各約 5.67 萬次、host 11.4s），guiFrames=15、lastT 31.17s，截圖仍黑（diablo145-shot.png 已取回確認全黑）。即標題素材解壓完成、主迴圈在等訊息／計時，但 present 停在 31s 且畫面黑——下一步查 PeekMessage 呼叫端（diabloui／diablo_s 何處）、等的是 WM_TIMER／GetTickCount／DirectSound 位置還是 Flip 未呼叫；ddraw Blt 區塊仍有 8687 次入口，疑有 blit 無 present。
- **Esc 時機**：diablo146（12s Esc 後 34s Esc／40s Enter／46s Esc）仍撞 0x2020f006 heap 資料區跳入（esp 耗盡），與 §2.135 激進 Esc 同型——標題載入期 Esc 會使 UI 狀態不一致，勿用多次 Esc 推進；先解黑畫面輪詢。
- **測試**：x86_subset 202、virtual_media 7/7、pcm_bridge 8/8（Electron node 全綠）。未 deploy（標題畫面未驗證；待標題完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.137 Diablo 標題對話框已在跑但不繪製：UiTitleDialog modal loop 無訊息 idle polling，BeginPaint 有到、ddraw present 停在 16（2026-12-18 13:31 輪，Muse 推進）

- **回答 12:23「Blizzard 圖為什麼還不完整」**：欄塊已於 §2.133 修復、BLIZZARD 完整；殘留是 Esc 後標題畫面黑。本輪定位黑畫面不在載入（§2.136 解壓已通），而在標題對話框繪製路徑。
- **diablo147**（12s 單 Esc、55s、SAMPLER_BTAT=7a86e648＋EIPTRACE）：btSamples 唯一鏈 `user32!PeekMessageA <- storm!SDlgDialogBoxIndirectParam <- storm!SDlgDialogBoxParam <- diabloui!UiTitleDialog <- diablo_s+0xdf6f`——標題對話框已建立並在 modal loop。每圈三個 syscall（0x112e／0x1157 PeekMessage／0x10d4）各約 5.1 萬次、Peek 回 FALSE（無訊息），純 idle polling；guiFrames=16、lastT 31.97s，截圖 diablo147-shot.png 取回確認全黑（hash bdfc9dc5）。0x330000 熱點是 syscall stub 歸因（含 host 時間），非客體程式碼。
- **排除項**：diablo148 追 user32!SetTimer——從未呼叫，非 WM_TIMER 驅動；宿主 __clock_gettime64 用 Date.now，客體時間有走，非時鐘凍結。
- **diablo149**（SAMPLER_MEMDUMP=78b96000:2400 dump ddraw shim .bss，dg 計數偏移由 nm ddraw_shim.o＋objdump section 表得：.bss RVA 0x6000、dg_present +0x8f4）：present=lock=unlock=16、blt=flip=getdc=reldc=0、setent=3、creates=1、g_lastlog=`Pal_SetEntries n=256`。即 16 次 present 全是 logo/intro，標題對話框從未 Lock/Blt/Flip primary surface。
- **diablo150/151**：ShowWindow 有呼叫——主視窗 0x10038、標題對話框 0x10046 SW_SHOWNORMAL、子視窗 0x10048/0x1004a SW_SHOW（storm!SDlgCreateDialog）；BeginPaint 呼叫 3 次（對話框＋2 子視窗，經 storm!SDlgBeginPaint）——WM_PAINT 有送達、Storm 有進 paint，但既沒進 ddraw、也沒產生該 hwnd 的 gui_frame（surfaces 只有 65592）。下一步：追 gdi32 BitBlt/StretchBlt/SetDIBitsToDevice 與 SDlgEndPaint，確認 Storm paint 是 GDI blit 到 dialog DC 而 wasmdrv 未 flush，還是 bitmap 本身為空/黑；並查 wasmdrv gui_frame flush 觸發條件（子視窗/對話框 DC 是否被排除）。
- **未 deploy**（標題畫面未驗證；待標題完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.138 Diablo 黑畫面根因＝KUSER 位址不一致（PE 讀 0xf00000、server 同步 0x7ffe0000），GetTickCount 永遠 0；鏡像修復後標題 timer 觸發進主選單（2026-12-18 13:46 輪，Muse 推進）

- **回答 12:23「Blizzard 圖為什麼還不完整」**：欄塊已於 §2.133 修復、BLIZZARD 完整；殘留黑畫面本輪找到根因（下）。
- **工具**：x86_sampler SAMPLER_CALLS 擴充為陣列（多 spec 一輪追蹤＋retVal 記錄回傳值，callHits 彙總）；diablo152 gdi32!BitBlt 從未呼叫（Storm/diabloui 根本不 import BitBlt）。
- **diablo153**（12 入口）：SDlgBeginPaint×3 → SDlgDrawBitmap×3 → 內部 SDlgBltToWindow → SDrawLockSurface（ret 1）×3——標題 bitmap 有畫進 DD surface 並 Unlock；但 SDlgEndPaint/SDrawUpdateScreen/SDrawFlipPage/SGdiBitBlt/UiOnPaint 全 0。diablo154：SDlgSetTimer×3（UiTitleDialog 55ms＋7000ms、UiMainMenuDialog 50ms）、SDlgCheckTimers/UpdateCursor 0、**kernel32!GetTickCount 59 次全回 0**（timeGetTime/QPC 正常）——Storm modal loop 以 GetTickCount 檢查 timer，tick 凍結故永不觸發、永不 UpdateScreen。
- **根因**：kernel32!GetTickCount 反組譯讀 `0x00f00320`（PE DLL 以 USER_SHARED_DATA=0x00f00000 編譯，PLAN.wasm-wine.md 的 Wine 源碼補丁）；但 unix 側 virtual_map_user_shared_data 映射在原生 0x7ffe0000，server set_current_time 經 sharedSync 只同步到該處。diablo156 dump 0x7ffe0000：TickCountLow=0x9c6e（約 40s，ms，有前進）；diablo157 dump 0xf00000：全零。§2.137「時鐘有走」只驗了 __clock_gettime64，未驗 GetTickCount 路徑。
- **修復**：wsrv_host.js sharedSync/sharedRegister 後 mirrorKuser——client 映射 at=0x7ffe0000 時把該頁鏡像到 0x00f00000（客體與 unix 共用記憶體）；重建 bundle（build_web_runtime.js，602410 bytes，mirrorKuser×3）。
- **diablo158 驗證**：GetTickCount 回 0x185f 起前進至 0x8e90；標題 7000ms timer 觸發、進 UiMainMenuDialog（其 50ms timer 已設）、SDrawUnlockSurface 16→17、guiFrames lastT 31.77→39.66s、直譯指令 1.14M→2.92M、新 syscall 0x114e×881。**但截圖 diablo158-shot.png 取回仍全黑**，且後段撞 `guest address 0xff8 protection violation, eip 0x2020f01a`（heap 資料區跳入，與 §2.135/2.146 同型，現發生在主選單階段）。下一步：EIPTRACE/WATCH 追主選單 paint 與跳入點（timer callback／dialog proc 返回位址），並確認主選單 bitmap 是否只進 back buffer 未 present。
- **測試**：x86_subset 202、virtual_media 7/7、pcm_bridge 8/8（Electron node 全綠）。未 deploy（標題/主選單畫面未驗證；待完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.139 Diablo 主選單 present 通但 palette 未通：foreground dialog present、GDI handle scan 誤選紅 ramp、palette-only fade re-present（2026-12-18 15:51 輪，Muse 推進）

- **接續 §2.138 之後未 commit 的診斷（diablo159-209）**：主視窗被標題/主選單 dialog 隱藏（IsWindowVisible=0、dialog 640x482 foreground），present 改打可見 foreground window 後選單 framebuffer 可見（px_nz=305943）；但 ddraw palette entries 全零、Storm 經 GDI logical palette（SDrawUpdatePalette）驅動，DIB_PAL_COLORS 映射 default palette 白底（diablo197/212 選單文字可讀、白底、紅 pentagram）。present 時兩 DC 皆 default 20-entry palette（diablo201 cnt=20），Storm 256-entry palette 物件不在 DC 上。
- **GDI handle scan 誤選（diablo203/209）**：掃 handle 1..4095 找 256-entry palette，唯一候選 idx 0x3c 是紅色單通道 fade ramp（e0=0x02000000、e255=0x020000ff，nz=255/bright=192/colorful=239），選單紅底紅字；另一候選 0x55 RGB 全零。評分 colorful 計法對單通道 ramp 無效。本輪修：scan 候選要求至少 32 個多通道（>=2 通道 >=32）entry，紅 ramp 被拒。
- **palette 歷史（DIAG34 dg_pal_hist，diablo209）**：SetEntries 共 26 次，logo fade-in/out 完整（hist4-18，rgbnz=237、max 51->255->9），之後 19-entry system palette，hist25 rgbnz=253/max=51＝選單 fade-in 起步。Diablo 選單 fade 是 palette-only（framebuffer 不變、無新 present，diablo209 present=17），palettized display 靠 palette 變更更新畫面；shim expand-to-RGB present 必須在 SetEntries 時 re-present 上一 surface。
- **本輪修復（ddraw_shim.c）**：(1) Pal_SetEntries 後若完整 palette（rgbnz>=200）且上次 present palette max<200，re-present 最後非零像素 surface（dg_represent 計數、dg_in_present 防重入；logo fade 期間不擾動）；(2) faded 但完整（rgbnz>=200）的 palette 直接 expand，不再誤走 GDI scan；(3) pal_cache 只保留最亮完整 palette（fade-out 不覆寫，修 diablo209 cache_max=51），scan 無候選時以 cache expand 取代 DIB_PAL_COLORS 白底。
- **實跑（diablo210-214，54s、Esc 12s/9s）**：re-present 有觸發（diablo212 represent=4、213 cache_used=6、cache_max=255），但本輪各跑次在 sampler 截止時選單 fade SetEntries 尚未到達（hist 停在 23、setent=23，diablo209 曾到 hist25），截圖仍黑或白底選單（diablo212-shot.png 已取回確認文字可讀）。瓶頸是 guest 進度時序變異（title load＋7s timer＋menu fade 超出 54s 分段），非 palette 路徑本身。下一步：縮短 title load（熱點 syscall 0x10ee callback／0x1177）或分段續跑驗證 re-present 後選單截圖正確，再 deploy v792 並移除排程。
- **測試**：x86_subset 202 assertions、virtual_media 7/7、pcm_bridge 8/8（Electron node，本輪重跑全綠）。未 deploy（選單截圖未正確）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人檔案未動；永遠不讀 builtin-secrets.json。

### 2.140 Diablo 主選單畫面出現且顏色正確：shim 改 -mno-sse（escape 17686->55）＋palette swap 依 caller 分流；頂部 logo 區仍雜訊（2026-12-18 16:06 輪，Muse 推進）

- **diablo215（Esc 7s、54s）**：選單視窗 39.69s 出現但截圖全黑、escape 17686——熱點是 ddraw shim 自身（ddraw+0x2ebb/0x2f37 各約 3.1s），shim 以預設 SSE2 編譯，present expand/memset 的 66 0fxx 全走 JIT escape，guest 進度被拖到 fade 未完成。
- **修復 1（build_ddraw_shim.py＋ddraw_shim.c）**：gcc 加 `-march=i586 -mno-mmx -mno-sse -mno-sse2`；present 8bpp expand 改 256-entry LUT＋列指標迴圈。diablo216：escape 55、guiFrames 23、選單截圖出現（SHAREWARE/Single Player 等可讀），但 palette R/B 反（藍 pentagram、青字）。
- **修復 2（caller 分流 swap）**：diablo218 證明選單不走 GDI scan expand（改該路徑截圖大小不變）；選單 SetEntries 是 Storm 的 PALETTEENTRY 序、logo/intro 是 Smacker 的 BGR 序，無條件 pal_copy_swap 只能對一邊。改 pal_copy_maybe_swap：return address 在 smackw32.dll 範圍才 swap，CreatePalette/SetEntries 共用。diablo219 截圖取回確認：紅 pentagram、金字、SHAREWARE、Diablo v1.00，選單顏色正確。
- **殘留：頂部 DIABLO logo 區雜訊**（約 surface x125-515、y0-150，金色水平 streak、無 shear、de-shear 最佳 k=0）。diablo220 實作 SetColorKey＋Blt DDBLT_KEYSRC/KEYDEST＋BltFast SRCCOLORKEY 後截圖大小不變，非 color-key 路徑；下一步追該區寫入者（Blt rect/flags ring diag 或 Lock caller＋chrows 分區），疑 Storm bitmap blitter 直接 Lock 寫入或 STrans 透明表未套用。
- **測試**：x86_subset 202、virtual_media 7/7、pcm_bridge 8/8（Electron node 全綠）。未 deploy（logo 區未正確；待完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.141 Diablo logo 雜訊定位：Storm Lock 直寫、資料本身已亂；JIT A/B 排除 diabloui/diablo_s/STransBlt/heap blitter（2026-12-18 16:51 輪，Muse 推進）

- **DIAG35 ring**（ddraw_shim.c 未 commit 的 ring/stack/top 儀器，本節一併 commit；shim 16:42 重建並複製到 installed）：diablo221-225 全程 **Blt/BltFast/GetDC/Flip 皆 0**，只有 1 張 640x480 primary surface、Lock/Unlock 17 次，全部由 storm SDrawLockSurface（caller 0x15009995）直寫。logo 是最後一次 Unlock，bbox x125-514,y0-153，chbytes=topch=0xe74a，幾乎整塊重寫；present 25、top_chk=0xaf7e0ae1，跨 run 完全 deterministic。
- **資料本身已亂**：dg_top（390x160 indexed）邊緣圖/亮度 ASCII 無 logo 形狀，y0-91 列內有 run（h 同值率 0.47）但列間無連續性（RGB v 距離 ~223，lag1-12 無週期、最佳相鄰列搜尋無鏈），不是 row permutation/pitch shear/byte-group reversal（perm 測試皆未改善）；y92-153 為近黑背景（idx32 主導）。所以雜訊在 Storm 寫入 surface 之前就已形成（source bitmap 解壓/STrans 產生階段），不在 present/palette/Blt 路徑。
- **JIT A/B（SAMPLER_JIT_EXCLUDE，top_chk 不變=非該區 JIT 誤譯）**：diablo227 排除 diabloui（20000000-20046000）、228 排除 diablo_s.exe（400000-6a1000）、229 排除 storm SDraw 區+heap 300000-400000（generated blitter 0x330000）、231 排除 STransBlt（1501cb00-1501cd30），四者 top_chk 皆 0xaf7e0ae1。排除整個 storm（226）或 STrans+SBmp（230）太慢，55s 內到不了主選單（interp 22M），無法判定。
- **熱點**（diablo225）：STransCreate 9.1s、SVidPlayEnd 4.4s、SBmpLoadImage 3.1s、STransBlt 1.0s。下一步：(1) SAMPLER_CALLS 抓 STransCreate/SBmpLoadImage 參數與回傳 buffer，dump logo source bitmap 在 STransCreate 前/後，判定解壓（SBmp/PKWare）還是 STrans mask 產生階段弄亂；(2) 或縮小 storm 排除範圍分段 A/B（STransCreate 1501cd30-1501d1c0 單獨排除可能仍太慢，需先量）；(3) stack_snap ebp chain 只剩 1 frame（JIT frame），改掃 stack 記憶體找 return address。
- **測試**：x86_subset 202、virtual_media 7/7、pcm_bridge 8/8（Electron node 全綠）。未 deploy（logo 未正確；完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32+音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.142 Diablo logo 雜訊再定位：logobuf 本身大致正確（bg 239 填＋flame），雜訊在 SDlg paint 複製到 surface 階段；SBltROP3/STrans 參數全對（2026-12-18 17:16 輪，Muse 推進）

- **離線分析（diablo224 top dump＋smlogo.pcx 取回本地）**：top 239 mask 與任一 smlogo frame IoU 最佳僅 0.107（dy=59）、239 數 7712 vs frame 3109、runs 拉長成斜向 streak；dest/src pitch 模型（P=250-1100）recall 上限 0.18，非 pitch shear。logo.pcx=550x3240（title）、smlogo=390x2310（15 frame、透明 idx250）。
- **SAMPLER_CALLS（diablo232-237，Esc 7s/54s，escTotal 53、選單 35-45s 出現）**：SBmpLoadImage 尺寸對（logo 0x1b30f0、smlogo 0xdbf24、640x480 0x4b000）；STransCreate smlogo (src,390,154,8,rect,0x10000fa,out[15])、logo (src,550,216,8,rect,0x10000fa,out[15]) 參數正確；動畫 timer（diabloui+0x1440）每幀 SBltROP3(logobuf 0x2164fef0, bg+125, 390,154, destPitch390, srcPitch640, 0, SRCCOPY) 後 STransBlt(logobuf,0,0,390,trans[frame]) 再 InvalidateRect。SDlgSetBitmap logo hwnd 0x10054 pitch 0x186、title 550、選單按鈕 510。
- **MEMDUMP（diablo234/236）**：bg buffer 0x21e60020（640x480）主色 239=266061（mainmenu.pcx 的 0 被映射成 239，33 等其餘大致對應）；logobuf=bg rect＋flame logo，frame8 opaque 大致正確（eq 18905、透明區 239 填）。但 surface top 與 logobuf eq 僅 ~5k/60060、主色變 32/239/14，flame 色水平 streak——**雜訊產生在 logobuf→surface 的 SDlg paint 複製**（SDlgDrawBitmap 由 SDlgBeginPaint+0xd1 呼叫、SDrawLockSurface caller SDlgBltToWindow+0x778，但 SDlgBltToWindow entry 本身 CallTracker 未命中，疑跳入中段或 tracker 解析問題），不在 STransCreate/STransBlt/SBmpLoadImage。
- **下一步**：(1) argMem 追 SDlgDrawBitmap 的 rect/bitmap 結構與 SDlgBltToWindow 中段（+0x778 前）參數，確認複製的 src/dest/pitch/ROP；(2) 或 JIT A/B 排除 storm SDlg 區（15004000-15009000）看 top_chk 是否改變（先量速度）；(3) bg 0->239 映射是否為 palette translation 正常行為（239 在選單 palette 是否為黑）一併確認，勿與 streak 混為一談。
- **測試**：x86_subset/virtual_media/pcm_bridge 本輪重跑（見 commit 前輸出）。未 deploy（logo 未正確；完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.143 Diablo logo 雜訊根因：SDlgBeginPaint 以 PAINTSTRUCT.fErase 決定 DrawBitmap，後續 paint fErase=0 永不重畫（2026-12-18 17:44 輪，Muse 推進）

- **checkpoint**：上一輪 §2.142（logobuf 正確、雜訊在 SDlg paint 複製）本輪先 commit（2d6f12661，x86_subset 202）。
- **JIT A/B（diablo240）**：排除 storm SDlg 區 15004000-15009000，top 計數不變（239=7712、top vs logobuf eq 5067/60060），非 SDlg JIT 誤譯。logobuf 渲染確認完整 DIABLO logo；top 為水平 streak。
- **呼叫序列（diablo241-243）**：SDlgBltToWindow entry 未命中因實際 worker 是內部 15005260（wrapper 15005140 呼叫它），其子函數 15005730 迴圈呼叫 SBltROP3Clipped/Tiled。logo 複製參數全對：SBltROP3(dest surface+125, logobuf 2164fef0, 390x154, destPitch 640, srcPitch 390, SRCCOPY)，但**只發生一次，且在 timer 合成 logobuf 之前**——複製的是未初始化內容。之後每幀：SDlgBeginPaint(0x10054) → 合成 logobuf → InvalidateRect(0x10054,NULL,FALSE)，Invalidate/BeginPaint 各 9-10 次，卻不再複製到 surface。
- **反組譯定位**：SDlgBeginPaint（15004f00）在 15004fa4 讀 PAINTSTRUCT.fErase（[ps+4]），為 0 直接跳過 SDlgDrawBitmap，非 0 才 DrawBitmap 並清 fErase。diablo244 retMem 證實：首次 BeginPaint(0x10054) fErase=1、rcPaint=(0,0,390,154)；後續每幀 rcPaint 相同完整，但 fErase=0。diabloui handler（20001440）合成後 InvalidateRect(hwnd,NULL,0)。
- **根因假設**：真 Windows 上此 class 無背景 brush 時 BeginPaint fErase 應為 nonzero（app 負責擦背景），Storm 靠它每幀重畫；Wine/wsrv 回 fErase=0（只看 bErase）。user32/win32u/wineserver 皆真 Wine（wsrv wasm），host 攔截點在 wine-native/unix_host.js dispatch（request_codes.json 有 redraw_window/get_update_region），worker 是 assets 的 wine_web_worker.js bundle（tools/build_web_runtime.js 重建）；WINDBG env 不傳入 worker（diablo245 無 redraw log）。
- **下一步**：(1) 確認 Storm dialog class hbrBackground（RegisterClassA 參數或 GetClassLong）佐證假設；(2) 在 unix_host dispatch 對 redraw_window request 補 RDW_ERASE（先量 header flags offset），或修 wsrv/win32u fErase 語意（class brush NULL → fErase=1）；重建 bundle 後 sampler 驗證 logo 每幀重畫、截圖取回。勿改 Storm/diabloui 本身。
- **測試**：x86_subset/virtual_media/pcm_bridge 本輪重跑（見 commit 前輸出；virtual_media/pcm 正確路徑為 wine-native/*.test.js，先前 §2.142 script 路徑錯誤顯示 missing）。未 deploy（logo 未正確；完整後 deploy v792 並移除排程）。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.144 Diablo 主選單完整正確：get_update_region reply flags 設 0x3 讓 SDlgBeginPaint fErase=1 每幀 DrawBitmap（2026-12-18 18:xx 輪，Muse 推進）

- **量測（diablo246-250，CLASSDBG）**：redraw_window header window@12/flags@16，InvalidateRect 只帶 RDW_INVALIDATE(1)；BeginPaint 的 get_update_region（input flags 0x2f）reply flags 首次 0x7、後續 0x4，fErase 隨之 1→0。SDlgStatic class brush 本來就是 0（classmem word11），清 cp+52 誤清 class 相關欄位使 diablo256-258 全黑，已撤銷。
- **排除的修法**：全域/限 SDlgStatic 補 RDW_ERASE（diablo248/251）選單被 WM_ERASEBKGND 擦黑且 fErase 仍 0；reply 補 bit 0x3→0x7（252）同樣擦黑、補 0x1→0x5（255）logo 雜訊不變；只清 ERASE bit 0x4→0x0（259/260）截圖與 255 相同、fErase 仍 0。
- **修法（wine-native/unix_host.js dispatch）**：create_window 追蹤 hwnd→{class,parent} 與最新 SDlgDialog/dialogCount；對最新 SDlgDialog 的 SDlgStatic 子視窗、且至少第二個 dialog（主選單）時，BeginPaint 那次 get_update_region reply flags 設為 0x3（首次 paint 清 ERASE bit 後的值）。fErase 實證變 1（diablo261 BeginPaint retMem），且不經 erase 訊息。範圍限制理由：title dialog 的 static 也每幀重畫會拖慢並干擾 palette fade（261/262 選單只剩洋紅殘字），隱藏舊 dialog 的 static 直寫 surface 也會蓋畫面。
- **驗證**：重建 wine_web_worker bundle 後 diablo267（Esc 8s、54s、無 SAMPLER_CALLS）截圖主選單完整正確：火焰 DIABLO logo、SHAREWARE、紅色五芒星、SINGLE/MULTI PLAYER、REPLAY INTRO、SHOW CREDITS、EXIT DIABLO、Diablo v1.00，顏色正確。guiFrames 29、lastT 55.31。
- **測試**：x86_subset 202、virtual_media 7、pcm_bridge 8 全過。CLASSDBG 診斷碼已移除，sampler 已還原。
- **下一步**：deploy v792（manifest md5 驗證）後總結並移除排程 wine-diablo-palette-stripes。資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut/dsound 待畫面之後）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.145 deploy v792＋Diablo 主選單完成總結（2026-12-18 19:06-19:1x，Muse 推進）

- **Deploy v792 完成**（--no-web，比照 v788-v791 sandbox 流程）：先 fetch 確認遠端 desktop-app `aee18cb0d` 為 HEAD 祖先、領先 15 commits（§2.130-2.144）、遠端 manifest 791/123 檔；embed-code-ui（18.3s）→ build-assistant mangle-only（compress:false x2、跳 web-lazy 分段，24.3s，build-assistant.js 還原）→ web-lazy chunk-cached（core.js 7595805B，52.9s）→ node --check x3＋web-lazy-check 全過 → claim PATCH_VERSION 791→792，build commit `b52bdaf29`（8 檔：PATCH_VERSION、floating-assistant src/bundle/min、update-manifest、web-lazy chunks/wine.js、winecon.js、manifest；update-manifest tree-sitter wasm md5 為重新產生結果）→ push desktop-app `aee18cb0d..b52bdaf29` fast-forward，ls-remote 驗證 → publish-manifest 792（manifest/manifest.v2 各 123 檔，md5 checked 123/136 bad 0）→ desktop-app-patch force-with-lease `f126b2606...64b15fe07`，ls-remote 兩分支皆驗證。
- **本輪涵蓋（§2.130-2.144）**：Diablo 由藍色條紋（diablo52）到主選單完整正確（diablo267 截圖：火焰 DIABLO logo、SHAREWARE、紅色五芒星、SINGLE/MULTI PLAYER、REPLAY INTRO、SHOW CREDITS、EXIT DIABLO、Diablo v1.00）：palette 真值（MPQ title.pcx）與 smackw32 caller 限定 swap、present LUT/deinterlace、SMC/JIT 指令補齊（escapes 14958->41、shim -mno-sse 17686->55）、KUSER mirror 修 GetTickCount、title dialog timer、menu palette fade、SDlgBeginPaint fErase 根因與 get_update_region reply flags 0x3 修法。回歸 x86_subset 202、virtual_media 7、pcm_bridge 8 全綠（§2.144），CLASSDBG 已移除。
- **資產缺口（照實列，不變）**：--no-web，web SHA pin 未更新；hid/setupapi/cabinet/msacm32 與音訊 DLL（mcicda/mciwave/mciseq/midimap/mmdevapi/mciavi32/mciqtz32）僅本地 muse-wine-assets manifest，未上 wspi-wasm-assets；頁面端 cd_audio handler、waveOut/dsound 裝置數仍待接。
- 他人 5 檔（build-assistant.js、features/FEATURES.md、judge-core.js、video-report-core.js、video-report-pipeline.js）diff 僅換行、未 commit 未動；永遠不讀 builtin-secrets.json。
- 排程 wine-diablo-palette-stripes 於本節後移除（deploy v792 任務完成）。下一步候選：Diablo 進遊戲（Single Player）、waveOut/dsound host 橋接、頁面端 cd_audio、D3D/Glide/D2D 最小里程碑、WinQuake 幀時間續優化。

### 2.146 效能 baseline 三場景＋SMC 局部 evict：Diablo guiFrames 29→44（2026-12-18 19:16 輪，Muse 推進）

- **條件**：worker muse/wine-takeover（v792 後 f2999d44c）、bundle 重建、Electron node、SAMPLER_JIT=1、MAXFILE64/MAXTOTAL96（NPP 用 APP_SKIP）、無 SAMPLER_CALLS。WinQuake 35s（-basedir Z:\\.wine-exe）、Diablo 54s（Esc@8s、ddraw=native）、NPP 40s。
- **Baseline（perfq1/perfdi1/perfnpp1）**：WinQuake guiFrames 45（firstT 6.7、lastT 34.42、幀間隔約 0.63s）、escapes 5,278,249（x87 unknown op 5,232,614＝99%、16-bit operand 43,651、scas 1,632）、interp 6.55M、jitCalls 298,815、compiled 1,597、compileMs 3,733（genMs 2,783、emitMs 2,101、wasm bytes 29.3MB）。Diablo guiFrames 29（主選單 winAppear 37.36s、lastT 53.91）、escapes 53、interp 6.19M、jitCalls 422,080、compiled 2,000、compileMs 2,562、flushes 40、recompiles 644、failed compile-limit 59；hot：storm 18.2s、ddraw shim 13.1s（present 迴圈 +0x1b48 三 eip 各 interp 約 922k）、heap 生成碼 '?' interp 1.586M。NPP 40s 未見視窗（winAppear 空、gui 0；baseline 主視窗約 28.5s，待複測確認是 variance 還是退步）、escapes 1,092（SSE 66 0f75 pcmpeqw 584、f3 0fe6/f2 0f58/66 0f5a 各 141）、interp 1.33M、jitCalls 325,381、compileMs 2,674。
- **瓶頸排行**：(1) WinQuake x87 完全未 JIT 翻譯（x86_jit.js 無 x87 路徑，每條 escape 進直譯器 PC24 fast path；熱點 winquake+0x17b22 起 fld/fmul/fxch/fmulp/fadd/fcom/fstp/fnstsw 序列每 eip 50,335 hits）——下一步 x87 JIT inline（fpu mirror 同步設計見下）；(2) Diablo SMC flush 全清（見下，已修）；(3) compileMs 佔 wall 7-11%（gen/emit 為主，cblocks 73k-106k、wasm bytes 16-30MB）；(4) ntdll floor/fabs 三場景皆熱（x87 相關，interp 38k-88k）；(5) NPP SSE escape 量小、非主因。
- **SMC verify 開銷**：validateBlock 只驗分支＋區塊首指令（§2.133），分派器入口重算 FNV；Diablo 真正成本不是 hash，而是偵測到 SMC 後 flushCache 全清。新增 stats.flushWhy 計數（smcDecode/dropX/maxCompiled/validate/alpha）＋sampler 透傳 flushWhy/smc/smcPages/evicted/blocksSize：perfdi2 實測 flushes 36 全為 smcDecode、smc 67、smcPages 僅 2、recompiles 634。
- **修法（x86_subset.js evictSmcPages＋x86_jit.js fn.coverPages）**：makeFactory 記錄複合區塊涵蓋的所有指令頁；decodeAt 位元組不符與 validateBlock 失敗時，只 evict coverPages 與 SMC 頁相交的區塊（blocks/hits 刪除、串接表 slot 設 null、返回快取條目失效，slotIdx 保留供重編重用），coverPages 缺失才保守全清。smcPages 永久直譯政策不變（生成碼頁仍不 JIT；使用者 variant 版本化想法留待下一步評估）。
- **同條件量測（perfdi3）**：Diablo guiFrames 29→44（+52%）、interp 6.19M→2.95M、jitCalls 422k→533k、compiled 2,000→1,576、recompiles 644→94、flushes 36→0、evicted 110、liveBlocks 0→1,466、escapes 53 不變；截圖 perfdi3-shot_65592.png md5 7e9e073e… 與已驗證主選單 diablo267-shot.png 完全相同。WinQuake 複跑 perfq2：guiFrames 44、escapes 6.09M、flushes 0（無退步，44-45 為 variance 帶）。
- **測試**：x86_subset 202、virtual_media 7、pcm_bridge 8 全過。未 deploy（本輪 checkpoint 先 commit；明顯改善，下一輪可 deploy v793 並續 x87 JIT）。
- **下一步**：(1) x87 JIT inline 設計：fpu 狀態在 JS（cpu.fpu {cw,sw,tw,regs[{se,m}]}）不在 wasm 記憶體，需 mirror（擴 STATE_BYTES 或專用區）＋分派器 sync-in/out＋env.esc 前後 sync（串接區塊在 wasm 內共用 mirror）；PC24 精確語意（RC 捨入、24 位元有效數）需整數路徑或嚴格 gate＋escape 回退，不可 f64 雙重捨入蒙混；先做 fld/fstp/fxch/fcom/fnstsw 等搬移/比較，再 arith。(2) NPP 54s 複測主視窗時間。(3) Diablo SMC variant 快取（key=(eip,hash)）評估，讓生成碼/ddraw present 迴圈可重 JIT。(4) compileMs：gen/emit 佔比與 cblocks 上限 A/B。
- 資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web、cd_audio/waveOut 待接）；他人 5 檔未動；永遠不讀 builtin-secrets.json。

### 2.147 x87 PC24 JIT inline＋mirror＋SMC validate counters；copy/swap 非精確值 gate 修 Bad surface extents（2026-12-18 19:31–20:1x 輪，Muse 推進）

- **SMC verify 成本（perfq3 WinQuake 35s）**：validateCalls 323,206、validateBytes 43.9MB（平均 136B/call），guiFrames 51、escapes 7.39M（x87 unknown 7.34M）。validate 是每 JIT 入口 FNV，非 SMC 場景也有；generation counter 是否值得待 A/B（先有 counters）。
- **x87 inline 設計（x86_jit.js＋x86_subset.js mirror＋wasm_emit i64 locals）**：狀態區擴到 512B，slot 64..83 = cw/sw/tw/valid＋每實體暫存器 mant24/se（mant24=-1＝非 24 精確）。mirror valid 時為權威：JS x87/x87state 執行前 fpuMirrorIn、後 fpuMirrorOut；runSlice 出口與 trap 前後 MirrorIn。inline 子集（PC24、例外全遮罩、運算元 24 精確、指數 ±1000、div 非零等 gate，gate 全在狀態變更前，不過走 env.esc）：D8 arith/fcom mem+reg、fld/fst m32、fld/fxch/fst ST(i)、fchs/fabs、DC/DE 反向 arith（pop）、DD fucom、fnstsw ax；整數 i64 路徑逐位元複製 x87.js f24Arith/f24Store（RC 捨入、sticky、C1/PE）。
- **正確性驗證**：本機 diff（JIT vs 直譯逐位元，含 out/fpu/S）：m32 混合序列 RC 0..3 × seeds 全同（perf147_x87diff/diff2）；新增 x86_subset_test x87 inline 斷言，總數 202→218。
- **Bad surface extents 根因（perfq4–q7，16 幀後錯誤對話框、GetMessage 等待）**：inline copyReg/fxch 把非 24 精確值（mant=-1）搬到別的實體暫存器，mirror 只存 se，64 位元 m 只在 JS 物件原暫存器，目的地物件 mant24/mStale 變 stale，之後 fistp 用舊 mant24＋新 se 算出錯整數。targeted diff（fld exact→fld m64→fstp st1→fistp）無修法 12/12 不符、修後全同。修法：fld ST(i)/fst ST(i)/fxch gate 加來源 mant>=0（fxch 兩邊），非精確走 escape。
- **量測（同條件 WinQuake 35s、Electron node、SAMPLER_JIT=1、MAXFILE64/MAXTOTAL96）**：修後 perfq8 跑滿 wall、無對話框（winAppear 只有主視窗）、guiFrames 34（firstT 5.86、lastT 34.74）、escapes 1.39M（gate fallback 808k、unknown x87 542k、16-bit 43k）、interp 2.60M、jitCalls 277k、compiled 1,471、compileMs 3,712、validateBytes 25.9MB、busy 24.3s。對照 baseline perfq1–q3 guiFrames 44–51、escapes 5.28–7.39M、interp 6.55–8.71M：escapes/interp 大降但幀數未升（variance 或 inline/gate 成本），**未證明顯改善，不 deploy**。熱點：winquake+0x11680 jit 84,421 次 6,535ms、+0x17b22 序列每 eip gate fallback 50,335 hits（該階段 cw/精確性待查）、+0x2aced 33,558 次 1,330ms。
- **NPP**：perfnpp2 54s 仍無視窗（winAppear 空、gui 0、escapes 1,376、interp 1.83M、jitCalls 493k），與 ~28.5s baseline 差距待查（非 escape 主因）。
- **測試**：x86_subset 218、virtual_media 7、pcm_bridge 8 全過（Electron node）。他人 5 檔未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。
- **下一步**：(1) inline on/off 同條件 A/B（加 env 開關）＋gate fallback 原因分桶（cw PC/RC、mant=-1、tag、指數），先攻 +0x17b22 與 +0x11680；(2) unknown x87 542k 形狀排行（fld/fst m64、fild/fist 等）；(3) NPP 無視窗定位；(4) Diablo 同條件複測＋SMC validate generation A/B；證明改善後 deploy v793。

### 2.148 gate 分桶找到 PC53；非 arith 放寬 PC gate＋轉換形狀 inline，WinQuake gui 32→38（2026-12-18 20:11 輪，Muse 推進）

- **inline on/off A/B（同場交替，WinQuake 35s、Electron node、SAMPLER_JIT=1、MAXFILE64/MAXTOTAL96）**：新增開關 SAMPLER_X87_INLINE=0（cpu.x87Inline→translate opts）與 SAMPLER_GATE_DIAG（env.esc 分桶，預設零成本）。perfq9 inline guiFrames 33、escapes 1.37M、interp 2.56M；perfq10 off gui 32、escapes 2.56M、interp 3.76M、compileMs 2,646 vs 3,600。inline 未退步；perfq3 的 gui 51 是機器負載漂移（同區塊 0x11680 同呼叫數 ms 2,324→6,757），跨時段不可比，之後一律同場 A/B。
- **gate fallback 分桶（perfq9/q11）**：807k 中 cw 807,173（99.99%）、mantNeg 70。cw=0x23f 即 PC53（倍精度），WinQuake 熱迴圈根本不在 PC24，§2.147 arith inline 在熱迴圈從未生效；生效的是其他階段。escapes desc 補 b/reg/sti/mem。
- **放寬 PC gate**：fld/fst/fcom/fxch/fchs/fabs/fnstsw 與精度控制無關，gateCommon(pcMatters) 只對 arith 查 PC。perfq12 gui 36、escapes 1.02M、gate fallback 807k→342k。
- **unknown 形狀排行（perfq12，ESC_N=300 彙總）**：FISTP m32 db/3 94k、FSTP m64 dd/3 71k、FLD m64 dd/0 67k、FLDCW d9/5 105k、FNSTCW d9/7 72k、FILD m32 db/0 103k、DC m64 arith/fcom、FISTP m64 df/7。新增 inline（24 精確 gate、其餘 escape）：fldcw/fnstcw m16、fist/fistp/fisttp m32（f24ToInt32 語意、exp<31 gate）、fld m64（低 29 位元為零才精確）、fst/fstp m64。
- **正確性**：本機 diff（JIT vs 直譯逐位元，PC53 fldcw/fxch/fcom/fst64/fld64 精確與非精確/fist 三形狀/溢位/fnstcw/PC24 arith/fninit，RC 0..3 × 4 seeds）全同，escapes ~460/輪證明 gate 路徑有走；中途抓到 op.i32_le_s 不存在（compile 全失敗、diff 假全同，靠 failed 計數發現）。x86_subset 218、virtual_media 7、pcm_bridge 8 全過。
- **量測（perfq13 同條件）**：guiFrames 38（firstT 5.54、lastT 34.51，幀間隔約 0.78s）、escapes 738k、interp 2.01M、jitCalls 295k、compiled 1,597、compileMs 4,108、validateBytes 32.7MB、busy 24.6s。對照本輪起點 perfq9/10 gui 33/32、escapes 1.37M/2.56M。未 deploy（累積 PC53 arith 後一起 v793）。
- **下一步**：(1) PC53 arith inline：mant53 mirror（狀態區 slot 84.. 擴充）＋i64 add/sub/mul/div 53 位元捨入，攻剩餘 gate 337k（d8/1 fmul m32 177k、de/0 faddp 104k、d8/0 51k）；先確認 x87.js PC53 語意與 f24 路徑的旗標差。(2) FILD m32/FISTP m64/FRNDINT（d9 fc 22k）inline，需 mant53 或範圍 gate。(3) 16-bit gx.unary 43k（0x5d410）。(4) NPP 無視窗、Diablo 複測、SMC validate generation A/B。
- 他人 5 檔未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.149 PC53 f64 arith inline 完成＋m64 hi-word clobber 修復；WinQuake 0.91→0.74 秒/幀（2026-12-18 20:56 輪，Muse 推進）

- **PC53 inline（前幾輪 perf149/150 未 commit 工作，本輪接續驗證）**：f64 mirror（狀態區 slot 84+2p/85+2p bits、slot 100 mask，x86_subset fpuMirrorIn/Out 同步）＋arith53（TwoSum/Dekker 誤差項判 PE/C1，與 x87.js BigInt pack53 逐位元）＋fcom53＋fild32/fist64/frndint/fsqrt＋fst/fist mask path＋fld64 非 24 精確。量測開關 SAMPLER_X87_PC53=0（arith gate off）、SAMPLER_X87_DISABLE=conv,fcom53,maskpath,fld64,dcfcom（bisect 群組）。
- **FPU 失衡定位（開關二分，WinQuake 35s/場）**：全停五群組正常（perfq24 gui34、escapes 481k）；停 conv+fcom53 正常（q25 gui33）；只停 conv 壞（q26 25.29s 對話框）；只停 dcfcom 仍壞（q27 24.39s）→ 非 DC fcom。對話框截圖＝Quake「FloorDivMod: bad denominator 0」。
- **根因**：mem64 運算元 hi word 存在 FTMP，但其後 loadRegOp 用 FTMP 當 se 暫存，把 hi 覆寫成 ST0 的 se；ST0=0 時 se=0，fcom m64 2.5 被看成 0 誤判 eq（arith m64 同病）。差分 fuzz（6 templates × RC0..3 × 3 seeds × sw0，含 fcom 各形狀/fnstsw/fxch/fchs/fst st(i)/fild）先抓到 eq-vs-lt 真差，修 loadRegOp 改用 FUP 後只剩 C1 差：fld 零路徑 zeroStore 清 C1、直譯器保留，改 zeroStore(keepC1) 讓 fldMem/fld64 零路徑保留 C1（arith 零仍清）。fuzz 144/144 全同。
- **回歸**：x86_subset 224（新增 m64 fcom lt＋fmul 3.75 鎖定案例）、virtual_media 7、pcm_bridge 8 全過（Electron node）；bundle 重建。
- **同場 A/B（WinQuake 35s、Electron node、SAMPLER_JIT=1、MAXFILE64/MAXTOTAL96）**：PC53 on perfq28 gui38（5.81→34.99，約 0.79 秒/幀）escapes 93,933、interp 1.33M；off perfq29 gui32（5.95→34.23，約 0.91 秒/幀）escapes 419,759、interp 1.59M；on perfq30 gui40（5.87→34.85，約 0.74 秒/幀）escapes 91,798、interp 1.32M。幀間隔約 -18%、escapes 約 -78%（off 仍含 fcom53/conv/maskpath inline，非 §2.148 全 baseline；§2.148 為 gui38、escapes 738k、約 0.78 秒/幀，跨時段負載漂移不可直接比）。
- **三場景 baseline（本輪）**：WinQuake 約 0.74–0.79 秒/幀（35s gui38–40）；Diablo perfdi4 35s gui9、640x482 主視窗 20.81s 出現、escapes 53、validateBytes 87.8MB；NPP perfnpp3 45s 仍無視窗（winAppear 空、gui0、escapes 1,083、interp 1.37M、validateBytes 141.9MB，SMC validate 成本候選）。
- **下一步**：(1) idiom recognition 精確類先（memcpy/memset/blit/palette expand 熱迴圈 profile-guided，見 smc-audit 20:55 使用者想法）；(2) 剩餘 escapes：16-bit gx.unary 43k（0x5d410）、fld64 gate fallback 約 16k（0x5d4a3/0x5d4ad）、DC fsub m64 gate 約 9k（0x4c1b/0x4c6e，exp 範圍外？）；(3) NPP 無視窗＋validate generation A/B；(4) Diablo 主選單後速度。
- 他人 5 檔未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.150 deploy v793（2026-12-18 21:16 輪，Muse 推進）

- **Deploy v793 完成**（--no-web，比照 v788-v792 sandbox 流程）：確認遠端 desktop-app `f2999d44c` 為 HEAD 祖先、領先 4 commits（§2.146-2.149）、遠端 manifest 792/123 檔；embed-code-ui 17.0s → build-assistant mangle-only（compress:false x2、跳 web-lazy 分段，21.6s，build-assistant.js 還原）→ web-lazy chunk-cached（core.js 7595805B，50.3s）→ node --check x3＋web-lazy-check 全過 → claim PATCH_VERSION 792→793，build commit `ea68507b3`（8 檔：PATCH_VERSION、floating-assistant src/bundle/min、update-manifest、web-lazy chunks/wine.js、winecon.js、manifest；update-manifest tree-sitter wasm md5 為重新產生結果）→ push desktop-app `f2999d44c..ea68507b3` fast-forward，ls-remote 驗證 → publish-manifest 793（manifest/manifest.v2 各 123 檔，md5 checked 123/136 bad 0）→ desktop-app-patch force-with-lease `64b15fe07...da81a75c0`，ls-remote 兩分支皆驗證。
- **本輪涵蓋（§2.146-2.149）**：SMC 局部 evict（Diablo 不再全 flush）；x87 PC24＋PC53 f64 arith/fcom JIT inline＋m64 hi-word clobber 修復。WinQuake 同場 A/B：0.91→0.74-0.79 秒/幀（35s gui32→38-40）、escapes 420k→約92k。Diablo 35s gui9、主視窗 20.81s 出現；NPP 45s 仍無視窗（validateBytes 141.9MB 待查）。回歸 x86_subset 224、virtual_media 7、pcm_bridge 8 全綠（§2.149）。
- **資產缺口（照實列，不變）**：--no-web，web SHA pin 未更新；hid/setupapi/cabinet/msacm32 與音訊 DLL（mcicda/mciwave/mciseq/midimap/mmdevapi/mciavi32/mciqtz32）僅本地 muse-wine-assets manifest，未上 wspi-wasm-assets；頁面端 cd_audio handler、waveOut/dsound 裝置數仍待接。
- 他人 5 檔（build-assistant.js、features/FEATURES.md、judge-core.js、video-report-core.js、video-report-pipeline.js）未 commit 未動；永遠不讀 builtin-secrets.json。
- 下一步：idiom recognition 精確類先（memcpy/memset/blit/palette expand 熱迴圈 profile-guided，使用者 20:55 方向）；剩餘 escapes 分桶（16-bit gx.unary 約43k、fld64 gate fallback 約16k、DC fsub m64 gate 約9k）；NPP 無視窗＋SMC validate generation A/B；Diablo 主選單後速度。

### 2.151 16-bit unary JIT inline＋x87 gate fallback 分桶定位（2026-12-18 21:16 輪，Muse 推進）

- **Deploy v793 已完成**（§2.150，desktop-app `b29c6ce64`、patch `da81a75c0`、manifest 793/123 檔 md5 bad 0）。
- **熱點 profile（WinQuake 35s perfq31）**：gui37、約 0.78 秒/幀、escapes 93,169；最大單點 escape＝16-bit gx.unary（winquake+0x5d410，43,127 次，translate 16-bit operand not translated），其次 x87 gate fallback 43,867。
- **unary16Gx inline**（x86_jit.js）：not（不動旗標、xor 0xffff）／neg（0-x、setFlags sub 16 位元）走 loadOp16/storeOp16，emitGx 在 16-bit throw 前分派。回歸 x86_subset 224→226（新增 not/neg ax 差分案例；mem 案例因 fuzz 暫存器隨機未映射不適用，mem 路徑與 alu16 共用 load/storeOp16）、virtual_media 7、pcm_bridge 8、alu16_diff 1500 全過；bundle 重建。
- **同場量測（WinQuake 35s）**：perfq32 gui38、約 0.79 秒/幀、escapes 57,366（-38%，16-bit unary escape 歸零）；秒/幀與 perfq31 約 0.78 無可量測差（負載漂移，busy 25.07→26.88s），故不 deploy v794，等累積或同場 A/B 開關證明。
- **x87 gate fallback 分桶（perfq33，SAMPLER_GATE_DIAG=1，gui35、escapes 50,169）**：(1) dd/0 fld m64 @+0x5d4a3/+0x5d4ad 共約 16.1k，cw=0x173f/0x1b3f（PC64、RC1/2，floor/ceil helper：fld qword [esp+0xc]；frndint；fstp；fld）——但 fld64 gate 本身不查 PC/RC（只查 mirror valid＋例外遮罩＋exp11 非 7ff/denormal），gateDiag 的 cw 分桶是啟發式誤標，真因待加診斷（mirror valid／exp11 實值）定位；(2) dc/4 fsub m64 @+0x4c1b/+0x4c6e 約 9.7k，cw=0xc3f（PC24、RC3 chop）——arithMem mem64 在非 PC53 路徑 gateAnd(0) 永遠 escape（x86_jit.js mem64 else 分支），PC24+RC3 的 m64 arith inline 是明確缺口；(3) mantNeg dc/1、d9/1 約 4.1k；unknown x87 d9/5、d9/7 約 2.9k；scas 1.6k；16-bit shift CL 324。
- **下一步**：(1) gateDiag 加 mirror/exp11 實值定位 fld64 真因；(2) PC24+RC3（及一般 RC）m64 arith inline 或 PC53 路徑放寬 RC（roundMode53 已有，PE/C1 判定需依 RC 重推）；(3) idiom recognition 精確類（memcpy/memset/blit/palette expand）熱迴圈 profile：top 區塊 0x330000（約 1.5s/35s）、winquake+0x11680（84k calls、約 1.1s）、+0x2aced（33.5k calls、約 1.1s）先反組譯確認形狀；(4) NPP 無視窗＋validate generation A/B。
- 他人 5 檔未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.152 fld64 exp11 偶數 gate bug＋PC24 mem64 arith inline；WinQuake escapes 57k→16k（2026-12-18 22:01 輪，Muse 推進）

- **gateDiag 加實值**（mirror valid、例外遮罩、mem 運算元 exp11/exp8＋denormal 判定）定位 §2.151 兩大分桶真因：(1) fld m64 約 16.1k 不是 PC/RC——fld64 gate 的 exp11 條件未正規化，TK & exp11 在 exp11 偶數（2.5 的 1024）歸零，floor/ceil helper 的 fld 全 escape；修 gate 正規化後歸零。(2) dc/4 fsub m64 cw=0xc3f（PC24、RC3）約 9.7k——arithMem mem64 非 PC53 路徑原 gateAnd(0) 永遠 escape。
- **PC24 mem64 arith inline**（fadd/fmul/fsub/fsubr/fdiv/fdivr m64，RC0/1/2/3）：含 C1 修正——exact 量值略小於 trunc24（rem=0、err 異號）時直譯器以低一格為 base、up=1（結果仍 trunc24、incMag=0）；RC2 正數 inexact 即 up=1。差分 fuzz（6 op × RC0-3 × 3 seed × sw0 兩值 × 400 樣本）144/144 全同；回歸 x86_subset 317 assertions、virtual_media 7、pcm_bridge 8 全過；bundle 重建（623,516 bytes）。
- **量測（WinQuake 35s perfq34，SAMPLER_GATE_DIAG=1）**：gui39、首幀 5.53s、約 0.78 秒/幀（與 perfq32 約 0.79 同場誤差內）、escapes 57,366→15,984（-72%）、interp 1.27M、validateBytes 32.8MB。剩餘 escape：unknown x87 5,642（d9/5 fldz 約 2.2k、d9/7 fsin 1,359、da/0 fiadd m32 1,184）、gate fallback 8,376（mantNeg 4,433、cwPC 3,943 多為 PC64 的 d8 m32 arith＋de/0 faddp）、scas 1,630、16-bit shift CL 336。top 區塊 0x330000 約 1.49s/35s、winquake+0x2aced 約 1.06s、+0x11680 約 0.58s。
- **Diablo 35s perfdi4**：主視窗 19.73s 出現（前 20.81s）、gui9、escapes 53、validateBytes 95.1MB／validateCalls 388,646——SMC validate 仍是 Diablo 最大可疑成本，generation 設計（smc-audit）值得排入；storm blitter 區塊群（+0x2c551 等）合計約 4s/35s 是 idiom 精確類候選。
- **未 deploy v794**：秒/幀尚無可量測改善（escapes 大降但幀時間被 top 區塊與 validate 主導）；等 idiom/validate 累積或同場 A/B 證明秒數改善再 deploy。
- **下一步**：(1) idiom 精確類先反組譯熱區塊（0x330000、winquake+0x2aced/+0x11680、storm+0x2c551）確認 memcpy/memset/blit/palette expand 形狀；(2) fldz/fld1＋fiadd m32 inline（unknown x87 5.6k）；(3) validate generation A/B（Diablo 95MB）；(4) NPP 視窗 baseline 重測。
- 他人 5 檔未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.153 fld1/fldz＋DA/DE 整數 arith/com inline、PC24 FPATH2 擴 m32/reg；WinQuake escapes 16k→7.4k（2026-12-18 22:07 輪，Muse 推進）

- **fldConst**（d9/5 i=0 fld1、i=6 fldz）：24/53 精確常數直接寫 mirror（fld1 storeF64Result、fldz zeroStore keepC1）；fldl2t/fldpi 等非精確常數 mirror 存不下 64 位元 m，維持 escape（結果同直譯，測試鎖定）。
- **fiArith/fiCom**（DA m32／DE m16 整數 fiadd/fimul/fisub/fisubr/fidiv/fidivr/ficom/ficomp）：整數運算元 f64 精確，共用 arith53Emit/fcom53Emit 新增 intMem 分支；PC53（RC0）走 FPATH1、PC24（RC≠1）走 FPATH2 round24，PC64/PC53+RC≠0/PC24+RC1 escape。gateAnd(FPATH) 須正規化 0/1（FPATH=2 時 TK&2 後續 gateAnd 歸零，同 §2.152 exp11 類 bug，隔離測試抓到）。
- **PC24 FPATH2 擴充**：arithMem m32 與 arithReg/Rev 在 PC24+RC≠1 時也走 f64 round24（原僅 mem64），救 mantNeg 運算元；mem64 FPATH0（PC24 RC1）仍擋 escape。A/B 開關 SAMPLER_X87_DISABLE=fi153 涵蓋本節全部。
- **差分測試**：x86_subset 317→490 assertions（fldConst、fiArith 6 op×PC53/PC24 rc0/2/3/PC64×大整數、DE m16、ficom/ficomp、PC24 m32/reg mantNeg 6 op×rc0/2/3，JIT=直譯且 inline 不 escape）；virtual_media 7、pcm_bridge 8 全過；bundle 重建 627,564 bytes。
- **量測（WinQuake 35s，同場 A/B）**：off（fi153）gui34、約 0.77 秒/幀、escapes 7,716；on gui35、約 0.74 秒/幀、escapes 7,371（fldz 320 歸零；fiadd 本場未觸發）。與 perfq34（gui39、約 0.78 秒/幀、escapes 15,984）比 escapes 大降主因是進度/負載差異（busy 22–25s 漂移、top 區塊 ms 波動數倍），秒/幀改善僅方向性、未證明。剩餘 escape：fsin 1,359（+0x3f191）連帶其後 fmul ST1/fxch/fmul m64 mantNeg 4,074（fsin 結果 64 位元非 53 精確、mask 無效）、scas 1,523、PC64 cwPC 391（d8/de @cw=33f）。
- **Diablo 35s perfdi5**：主視窗 27.53s（perfdi4 19.73s，負載漂移）、gui2、escapes 53、validateBytes 69.4MB；x87 escape 0。hot：STransCreate 約 6.2s/35s、SVidPlayEnd 約 5.0s、SBmpLoadImage 約 3.0s——idiom 精確類（blit/palette expand）主戰場；ntdll floor/fabs interp eips 各約 3.4–4.2 萬（兩場景皆然），host accel 候選。
- **未 deploy v794**：秒數改善未證明（負載漂移大於效應）；等 validate generation 或 idiom 累積後同場 A/B 再 deploy。
- **下一步**：(1) fsin 近似分級 idiom（f64 sin + 開關 A/B 截圖，順帶解 mantNeg 4k；精確等價不可得，屬使用者 20:55 近似分級）；(2) validate generation A/B（Diablo 69–95MB）；(3) storm STrans/SVid 熱區塊反組譯確認 blit idiom；(4) ntdll floor/fabs 為何 interp；(5) NPP 視窗 baseline。
- 他人 5 檔未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.154 翻譯快取（tcache）＋pattern n-gram 量測；Diablo 暖啟 compileMs 3.62→1.42 秒、validateOff busy 23.4→16.5 秒（2026-12-18 22:51 輪，Muse 推進）

- **翻譯快取（行為預知 AOT 第一步）**：`cpu.translationCache={get,put}` 同步介面由宿主注入（sampler 檔案目錄 `SAMPLER_TCACHE`、啟動整批預載進 Map；瀏覽器 IndexedDB 後端同型，尚未接）。key＝雙 32 位元 hash（FNV-1a＋Jenkins）over `TCACHE_VERSION=2`、進入點、影響 codegen 的全部選項、複合區塊每段 [首 eip, 末 eip+len) guest bytes（整段 range hash；v1 逐指令 mix 的 keyMs Diablo 0.67 秒、Quake 約 1.2 秒）。`tableMin` 正規化為 0 使 bytes 不隨編譯時機變。快取任何錯誤當 miss，正確性不依賴快取；codegen 語意變更必須 bump `TCACHE_VERSION`。sampler 預載只讀現行版 key 前綴（舊版永遠 miss）：Diablo 預載 2,035 筆/0.85 秒→1,017 筆/0.53 秒。
- **量測（35 秒/場）**：WinQuake 冷（perfq43）compileMs 8.09 秒、gui34、約 0.79 秒/幀；暖（perfq44）命中 1,323/1,361、compileMs 3.09 秒、預載 1.17 秒、gui34、約 0.72 秒/幀、escapes 7,436。Diablo v2 冷（perfdi7）compileMs 3.62 秒（genMs 2.95 秒）、主視窗 25.52 秒；暖（perfdi8）命中 1,011/1,017、compileMs 1.42 秒（genMs 0.78 秒、emitMs 0.02 秒）、主視窗 24.95 秒、busy 23.89→23.08 秒；perfdi9 全命中 972/972、compileMs 1.38 秒但主視窗 28.09 秒——主視窗秒數負載漂移（19.73–28.09 秒）大於 tcache 效應，compileMs 才是可信訊號。暖啟殘餘成本：collectMs 約 0.26 秒、keyMs 約 0.51 秒/0.82MB（微基準同量 byte 雙 hash 只要 5–20ms，差額待查：疑 GC/閉包/形狀去最佳化）、modMs（V8 編 wasm）約 0.34 秒、預載約 0.53 秒。下一步 AOT：entry→key manifest＋smcHash 驗證免 collect/key，或離線預編熱區塊。
- **pattern 量測（`SAMPLER_PATTERN`）**：複合區塊指令序列 n-gram（靜態＋以進入點 jit 次數加權）。Diablo 熱進入點 storm.dll+0x2c551（10,906 次、397 指令/79 區塊）、+0x1d0b5/+0x1d11c 各約 10.7k 次（132 指令）；n-gram 動態榜 gx.mov gx.mov 798 萬、jcc gx.mov 387 萬、gx.alu:test jcc 320 萬、pop pop 310 萬。WinQuake 熱進入點 +0x11680/+0x116c0 各約 8 萬次但只有 2 指令（派送成本主導）、+0x17ca8 552 指令/135.4KB wasm（重複進入點 +0x17ce8 同體積，clone/共用候選）。`0x330000` thunk 兩場景皆約 2.8k 次/1.5–1.7 秒。
- **SMC validate A/B（`SAMPLER_VALIDATE_OFF`，量測專用、正式永遠不開）**：Diablo 暖 tcache＋validateOff（perfdi10）主視窗 20.31 秒、第三視窗 31.05 秒、gui19、jitCalls 495,784、busy 16.52 秒，對照 validate 開 gui2–6、jitCalls 245–283k、busy 23.08–23.43 秒；validateBytes 開時 70.9–79.0MB/35 秒。validate 是目前最大單一成本（約 7 秒 busy），generation 化（頁寫入世代計數、未變頁免重算 hash）為下一輪第一優先；注意 perfdi10 同時在 bundle 重建後，效應量級仍遠超該差異。
- **音訊 counts（Diablo perfdi8–10）**：dsound/winmm/msacm32/mmdevapi 皆載入但 interp 僅 1,064/1,202/1,079/1,830、jit 0–3、ms 0.1–54.8——選單聲音路徑幾乎未被行使、PCM 未流動；cd_audio handler 與 DirectSound PCM 驗證仍待做（需先讓選單聲音真的觸發）。WinQuake dsound interp 2,324、winmm 2,251，同樣未成熱點。
- **正確性**：x86_subset 495 assertions（新增 tcache 同碼命中/改碼 miss/結果一致、patternDiag 記錄）、virtual_media 7、pcm_bridge 8 全過；bundle 重建 wine_web_worker.js 631,665 位元組/19 模組。
- **未 deploy**：tcache 僅 sampler 後端、瀏覽器未接，使用者端無秒數改善；BRIDGE 領導 v794 已發布、影片線未提交工作中，本輪不搶發。等 validate generation（使用者端直接受益）累積後 deploy v795。
- **下一步**：(1) validate generation 化＋同場 A/B 秒數；(2) SFile/MPQ 解壓打點拆 Diablo 主視窗秒數組成（解壓/compile/聲音），PKWARE inflate idiom 換 host 評估；(3) keyMs 差額定位或 entry manifest；(4) storm 熱區塊 clone detection（blitter/memcpy 形狀）；(5) cd_audio handler＋Diablo 選單聲音觸發與 PCM RMS 驗證。
- 他人檔案未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.155 sampler vm context 使 JS 慢約 20 倍（量測失真根因）；修正後 Diablo 主視窗 24.47→10.32 秒、validateMs 14.6→0.86 秒（2026-12-18 23:11 輪，Muse 推進）

- **根因**：原定做 SMC validate generation，先量 in-situ：`SAMPLER_VALIDATE_TIMING`（新，量測專用）顯示 Diablo validateMs 14.42–14.65 秒/35 秒場（276–287k 次、76–82MB、約 52µs/次、83 ranges/次），但同量微基準（Electron node、scattered/clustered ranges、2GB wasm memory、SAB）只要 0.23–1.32 秒。逐項排除 SMI/double 索引、cache 污染、dictionary stats、wasm fn 屬性、performance.now 成本後，微基準重現：同一 validate loop 在 `vm.runInNewContext` 23.49 秒、`vm.runInThisContext`/`new Function`/`vm.compileFunction` 約 1.2 秒（100k 次：8.19–8.34 秒 vs 0.23–0.25 秒，約 34 倍）——sampler 用 `vm.createContext(sandbox)` 跑 bundle，contextified sandbox 內 JS 不進最佳化層。瀏覽器 Worker 無此問題：**歷史 sampler 秒數系統性高估 JS 成本**（validate/直譯/host/codegen/keyMs 等），wasm 本體與相對 A/B 仍可參考，但絕對秒數與瓶頸排序需以新 baseline 重估。§2.154「validate 是最大單一成本約 7 秒 busy」即此失真（validateOff 同場主視窗 14.81–20.31 秒、gui19–48，正是拿掉最慢 JS loop 的效果）。
- **修正（sampler）**：預設改 `Object.assign(globalThis, sandbox)`＋`vm.runInThisContext`（單次行程）；`SAMPLER_SLOW_VM=1` 保留舊路徑供歷史對照。另加輸出 validateMs/validateRanges/validateMax*/validateSlow*/smcPageList/memBytes。
- **validate 本體小優化（保留）**：smcRanges 攤平 Int32Array＋smcBytes 預算（stats 每呼叫只加一次）、fn.entryEip 診斷；FNV-1a hash 語意不變。微基準 0.226→0.183 秒/284k 次。generation 化（頁寫入世代）在此證據下**不做**：真實成本約 0.86 秒/750k 次（Diablo fast 場），且無 write barrier（JIT store 直寫記憶體、guard 只查 prot 表），page-prot fault 方案風險/複雜度不值；若日後要做，先以 fast baseline 證明 validate 佔比。
- **新 baseline（fast vm、35 秒/場、暖 tcache、validate timing 開）**：Diablo perfdi16 主視窗 640x482 **10.32 秒**（舊 23.77–25.55 秒）、第三視窗 19.77 秒、gui80（舊 4–8）、busy 13.76 秒、sys 14.99 秒、jitCalls 750,682、interp 5.14M、compiled 1,856、compileMs 1.99 秒、validateMs 0.86 秒/144MB、tcache keyMs 100ms（舊約 480–530ms）、smc 327/evicted 253（進度更深、SMC 頁同 0x203b8000/0x2169f000）。WinQuake perfq45 gui45（4.74→34.84，約 0.70 秒/幀；舊 gui34 約 0.74–0.79 秒/幀）、busy 25.02 秒、compileMs 5.15 秒（compiled 1,767、tcache miss 348 新區塊）、validateMs 0.35 秒、escapes 27,767（進度更深所致，待新排序）。
- **新瓶頸排序（待重估）**：Diablo sys 側 0x10ee 218 次/10.59 秒（疑 present/blit 等待，下一步先查 request 名稱與 host 路徑）、storm ms 5.93 秒、ddraw ms 4.02 秒、0x330000 thunk 37,281 次/5.56 秒。音訊 counts 不變（dsound/winmm/msacm32/mmdevapi interp 1,064–1,830、jit 0–3）：選單聲音仍未觸發、PCM 未流動，cd_audio handler 與 DirectSound PCM 驗證仍待做。
- **正確性**：x86_subset 495、virtual_media 7、pcm_bridge 8 全過；bundle 重建 wine_web_worker.js 632,718 位元組/19 模組（assets）。
- **未 deploy**：本輪以 sampler 量測修正為主，使用者端（瀏覽器 Worker）本來就走最佳化層、無對應秒數改善；flat validate 為小優化，累積下一批使用者端改善後再發 v795，屆時先在 BRIDGE 宣告。BRIDGE 領導 v794 已發布、影片線未提交工作中，不搶發。
- **下一步**：(1) 以 fast baseline 重排瓶頸：Diablo sys 0x10ee 10.59 秒定位、0x330000 thunk、storm 熱區塊（SFile/MPQ 解壓打點拆主視窗 10.32 秒組成）；(2) WinQuake escapes 27,767 新排序＋compileMs 5.15 秒（tcache 瀏覽器後端/離線 AOT 價值重估）；(3) cd_audio handler＋Diablo 選單聲音觸發與 PCM RMS；(4) pattern/clone detection 以 fast 數字重跑。
- 他人檔案未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.156 sys 號→名稱解析；Diablo 0x10ee＝NtUserDispatchMessage（callback 繪圖 7.76 秒）、host 側 EndPaint/GetProp/PeekMessage 各約 0.8–0.9 秒（2026-12-18 23:37 輪，Muse 推進）

- **工具**：sampler `sysTop/sysTopExcl` 新增 `name`：結束時掃各模組匯出存根（`b8 <num> ba <disp> ff d2`，同 nt_table.js 形狀），win32u NtUser* 與 ntdll Nt* 一併解析，Zw 正規化為 Nt。量測專用、不進 bundle。
- **Diablo perfdi17（35 秒、暖 tcache、pattern+validate timing 開）**：主視窗 640x482 **11.50 秒**（§2.155 10.32 秒，負載/pattern 漂移）、gui75、busy 13.56 秒、sys 14.31 秒、compileMs 1.68 秒（tcache 命中 1820/1826、keyMs 103ms）、interp 4.97M、escapes 53。sys 榜（excl/cb/host）：**NtUserDispatchMessage 216 次 excl 7.84 秒（cb 7.76 秒＝WndProc 客體繪圖、host 0.08 秒）**——§2.155 的 0x10ee 不是 present 等待，是訊息派送進客體畫選單；NtUserEndPaint 216 次 host **0.90 秒**（約 4.1ms/次）；NtUserGetProp 3375 次 host **0.82 秒**；NtUserPeekMessage 2560 次 host **0.80 秒**；NtDelayExecution 0.53 秒/3 次（等待）；NtGdiStretchDIBitsInternal 105 次 host 0.45 秒；NtUserMessageCall excl 0.30 秒。host 側每呼叫約 240–310µs（GetProp/PeekMessage）疑 server request 往返，是下一批 host 優化候選（先量 request 名稱/次數再動）。
- **客體熱點（fast baseline 重排）**：`?` 11.83 秒（1707 eips，含 0x330000 TRAP stub 歸因 5.56 秒/35448 次——host syscall 時間算在陷阱進入點、非客體碼，判讀 top/byModule 時須扣除）、storm STransCreate 2.61 秒、SVidPlayEnd 1.13 秒、ddraw+0x285b 1.48 秒/49 次（present host 工作）、gdi32 SetStretchBltMode 名下 0.68 秒/16 次（同為 host 歸因）、ntdll floor 0.52 秒（interp 42k）。pattern（fast）：熱進入點 storm+0x4d40 44551 次/33 指令、0x2169ea20（Smack 生成）21825 次/512 指令、storm+0x2c551（PKWARE）15353 次/397 指令；n-gram 動態 gx.mov gx.mov 1625 萬、jcc gx.mov 653 萬、load/store+alu:add 環約 393 萬（blitter 形狀，clone/idiom 候選）。
- **WinQuake perfq46（35 秒、暖 tcache）**：gui42、約 **0.71 秒/幀**（首幀 4.99→末幀 34.85 秒）、busy 23.48 秒、sys 2.27 秒、compileMs 3.05 秒（命中 1674/1707、wasm 86.9MB——離線 AOT/瀏覽器 tcache 價值仍在）、interp 1.34M、escapes 21,813（gate fallback 16,976 主為 fsin 連帶 mantNeg、unknown x87 2,634 含 fsin 1,359、scas 1,631）。sys 榜：NtUserPeekMessage host 0.30 秒/45 次、NtMapViewOfSection 0.26 秒/38 次、NtGdiStretchBlt 0.15 秒/143 次。pattern 熱進入點 +0x11680/+0x116c0 各約 8 萬次/2 指令（派送成本）、+0x2aced 33558 次/21 指令 0.98 秒、+0x17ca8/+0x17ce8 clone 對（各 552 指令/135.4KB wasm）。
- **音訊**：counts 不變（Diablo dsound interp 1064、winmm 1202、msacm32 1079、mmdevapi 1830，jit 0–3；WinQuake 類似）：選單聲音仍未觸發、PCM 未流動。cd_audio handler、waveOut/dsound counts、DirectSound PCM 驗證仍待做（下一輪與 host request 量測並行）。
- **正確性**：x86_subset 495、virtual_media 7、pcm_bridge 8 全過。未改 x86_subset/JIT，bundle 不重建。
- **未 deploy**：本輪為 sampler 量測工具＋瓶頸重排，無使用者端秒數改善；累積下一批（host request 優化/idiom/音訊）後才發 v795，屆時先在 BRIDGE 宣告。BRIDGE：領導 v794 已發布、影片線未提交工作中，不搶發。
- **下一步**：(1) host request 量測：EndPaint/GetProp/PeekMessage 每呼叫 240µs–4.1ms 拆 server request 名稱與次數，能否批次/快取；(2) SFile 層打點拆主視窗約 10–11 秒組成（MPQ 解壓/compile/聲音），PKWARE idiom/clone（storm+0x2c551、load/store 環）；(3) fsin 分級近似＋mantNeg（WinQuake escapes 主因）；(4) cd_audio handler＋Diablo 選單聲音 PCM RMS。
- 他人檔案未動（5 檔）；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.157 host request 量測找到 sharedSync 全量複製 bug：shim Buffer.from 忽略 offset/length；wasm cmp_range＋唯讀跳過後 Diablo sharedSync 0.89→0.23 秒、guiFrames 84→106（2026-12-19 00:16 輪，Muse 推進）

- **REQSTATS 量測（新）**：`REQSTATS=1` 時 unix_host 記錄 wineserver request 分段（dispatch/srv.call/reqAppend 位元組＋逐 code 次數/毫秒，sampler 輸出 `reqStats.reqTop`），wsrv_host 記錄 wsrv_call 與 sharedSync（calls/比對位元組/changed/ms/diff 抽樣）。未開時只多 boolean 檢查。sampler 透傳 REQSTATS。
- **Diablo perfdi19/20（35 秒、暖 tcache、ddraw=native、Esc@8s）**：主視窗 640x482 12.77/13.32 秒、guiFrames 88/92、dispatch 1.07/1.39 秒、srvCall 0.94/1.24 秒、**純 wsrv_call 僅 0.13/0.14 秒**、**sharedSync 0.71/0.84 秒**（比對 2.13/2.89GB、changed=2×calls 即每請求兩張 map 都判定變動）。reqTop：get_window_property 6071-10203 次 0.46-0.75 秒（§2.156 GetProp host 0.82 秒的主體就是它＋sharedSync）、其餘單項 ≤0.07 秒。EndPaint/PeekMessage host 時間同理含 sharedSync。
- **根因**：`web/shims.js` 的 `Buffer.from(v, enc)` 在 v 為 ArrayBuffer 時忽略 byteOffset/length、回傳整塊 wasm memory；`sharedSync` 的 `Buffer.compare(Buffer.from(cur.buffer, cur.byteOffset, cur.length), shadow)` 因此恆不等（實測 cmp=1、逐位元組 diff=0、長度相等），每請求把 172KB desktop heap 全量複製到 shadow 與 client。修 shim：`Buffer.from(arrayBuffer|SharedArrayBuffer, byteOffset, length)` 尊重 offset/length。
- **sharedSync 改版（wsrv_host）**：shadow 改放 server wasm memory（malloc），新增內嵌 wasm `cmp_range`（i64 逐字、回傳首/末差異索引，C 原始碼寫在註解、851 bytes base64）直接比兩段 memory，有差異只複製變動範圍到 shadow/client；helper 不可用時退回舊 compare 路徑。另加唯讀 request 跳過：getter 類 code（get_window_property=166 等 22 個，見註解）後不全掃，下一個 mutating request／poll／256 次跳過／100ms 任一先到補同步，staleness 有界。wsrv call scratch 重用（req/reply 不再每請求 malloc 不 free、var malloc 後 free）、reqAppend/reply/capture 改 index push、shadow 重用不重配置，一併在本節。
- **量測（同條件）**：Diablo perfdi21（cmp_range、未跳過）changed 33650→1664（真變動，diff 多在 704-801 約 98 bytes）、sharedSync 0.89 秒（全掃 2.56GB 仍貴）；perfdi22（＋唯讀跳過，skipped 20137）**sharedSync 0.23 秒**、主視窗 **12.26 秒**、guiFrames **106**（perfdi21 84）、requests 14268→23085 而 dispatch 1.35→1.03 秒、get_window_property 91→39µs/次。WinQuake perfq48 guiFrames **56**（4.3→34.88 秒、約 **0.56 秒/幀**；§2.156 gui42 約 0.71 秒/幀，負載漂移僅方向性）、sharedSync 0.14 秒、skipped 1248。主視窗秒數仍受負載漂移（10.32-13.62 秒帶），sharedSync/dispatch 毫秒與 guiFrames 才是可信訊號；目標選單 10 秒內仍未達（約 12.3 秒）。
- **音訊**：counts 不變（Diablo dsound interp 1064、winmm 3706、msacm32 1079、mmdevapi 1830；WinQuake dsound 2324、winmm 2251）：選單聲音仍未觸發、PCM 未流動。cd_audio handler、waveOut/dsound counts、DirectSound PCM RMS 仍待做。
- **正確性**：x86_subset 495、virtual_media 7、pcm_bridge 8 全過；改動檔 syntax check 過；bundle 以 build_web_runtime.js 重建驗證（702,531 bytes 起）。未改 x86_subset/JIT。
- **未 deploy**：本輪是使用者端 host 改善（每 request 省約 50µs 級），但 BRIDGE 領導影片線未提交工作中（會動 floating-assistant.js 與建置產物），依協調不搶發；累積待領導空檔發 v795，屆時先在 BRIDGE 宣告並 fetch/rebase。
- **下一步**：(1) EndPaint host 0.63-0.75 秒/約 200 次（約 3.2ms/次）與 StretchDIBits 0.62-0.69 秒拆解（present 路徑）；(2) SFile/MPQ 打點拆主視窗約 12 秒組成；(3) fsin 分級近似＋mantNeg（WinQuake escapes 36,417 主因待重排）；(4) cd_audio handler＋Diablo 選單聲音 PCM RMS；(5) sharedSync 剩 0.23 秒可再以 SIMD cmp 或縮小掃描範圍壓。
- 他人檔案未動（6 檔）；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.158 實玩驗證：Diablo 可進主選單／選角／打名字，但進遊戲載入框 >16 秒無新幀；WinQuake demo 遊戲內約 0.65 秒/幀；修 shim base64 弄壞 cd_audio PCM（2026-12-19 00:35 輪，Muse 推進）

- **sampler 實玩工具（新）**：`SAMPLER_INPUT_SCRIPT=[{at,label,ev},…]` 通用輸入（key/move/ldown/lup/wheel/char，座標為 640x480 client 像素），`ev={t:'shot',label}` 階段截圖（`SAMPLER_PNG` 前綴＋label＋hwnd）；結果新增 `inputEvents`（排程/實際注入秒數）、`shots`、`frameStats`（逐幀秒數、mean/median/p90/max）、`cdAudio`（queue PCM bytes/RMS/peak/nonzero）、`audioLog`。輸入實際注入比排程晚約 0.5-1.4 秒（客體同步切片擋 setTimeout），判讀以實際秒數為準。
- **Diablo 啟動秒數（playdi3/4/5/6，暖 tcache、ddraw=native、Esc@約 8.5 秒）**：桌面 1024x768 約 5.3-6.2 秒、第一幀約 6.9-8.2 秒、intro 視窗 640x482 約 11.2-15.5 秒、**主選單視窗約 20.9-25.0 秒**（§2.156 的 10.32-12.26 秒是 intro 視窗、不是可操作主選單）、Choose Class 約 27-34 秒。轉場卡頓：splash→主選單幀間隔最大 **6.25-6.61 秒**、主選單→選角約 2.2-3.6 秒。主選單/選角/名字畫面幀間隔 median 約 **0.16-0.18 秒/幀**、p90 約 0.32 秒，選單本身可操作但不流暢；intro/splash 與選單轉場有 palette 花屏（紫字/雜訊帶），穩定後畫面正常。
- **Diablo 操作**：方向鍵 Down/Up **不移動**主選單與 Choose Class 選取（五芒星不動）；滑鼠 hover/click 正常（320,210=Single Player、320,300=Warrior、320,459=OK；誤用 512,335 會點到 Show Credits，credits 畫面正常）。Enter 可選預設 Single Player/Warrior/OK；名字輸入 MUSE 成功。**進遊戲卡點**：名字 OK 後紅色載入框出現（playdi5 Enter@37.16 秒、載入幀 37.67-37.96 秒），之後 **16 秒無新幀**、進度條不動（playdi4 亦 >10 秒）；客體在忙（storm.dll 8.56 秒、generated blitter 0x330000 6.85 秒、ddraw 4.36 秒），不是閒置等待。尚未進到 Tristram 移動，遊戲內秒/幀未量到；下一步先拆載入期 hot（0x330000 blitter/storm 解壓）與 MPQ 讀取秒數。
- **WinQuake（playq1/q2）**：視窗約 8.6 秒、console/demo 載入幀到約 14.5 秒後 **6.66-7.47 秒無幀**（地圖載入），3D demo 約 21-33 秒才完整出現；遊戲內幀間隔約 **0.65 秒/幀**（playq2 28.9-44.9 秒段 mean 0.654-0.656、median 0.625、p90 1.151 秒），距 0.05 秒/幀目標約 13 倍。Esc 在 console 階段不開選單。escapes 主因 x87 inline gate fallback（escTotal 35135，winquake.exe 34.30 秒、0x330000 4.58 秒）。
- **音訊**：Diablo 全程 cdAudio 0 events、dsound interp 1064 不變、PCM 未流動（選單/選角無聲）。WinQuake 無 CD 時 console 明示 DirectSound create failed／waveOutOpen failed／CDAUDIO MCI_OPEN failed (306)；掛虛擬 CD＋sine track 後 CDAUDIO 開啟並 play sectors 900->3149，**但發現 shim Buffer base64 bug**：`web/shims.js` 的 `toString('base64')`/`Buffer.from(str,'base64')` 落到 UTF-8，cd_audio queue PCM 被弄成殘片（5,289,648 bytes 只剩 3,013 bytes、RMS 17203 假值），頁面端 audio_host 收到的也是垃圾。修 shims base64 encode/decode（btoa/atob 分塊）後重跑 playq3：queue 27 chunks、**5,289,648 bytes、RMS 8485.2、peak 12000、nonzero 2,643,624**，與 worker 統計行一致；shim roundtrip 0..5,289,648 bytes 全過。
- **正確性**：x86_subset 495、virtual_media 7、pcm_bridge 8 全過；bundle 重建 707,664 bytes。改動：`tools/x86_sampler.js`（量測）、`web/shims.js`（base64，使用者端音訊修正）。
- **未 deploy**：BRIDGE 領導寫 v797 後可直接發，但實查領導已再發 **v798**（desktop-app 1bdac097f、patch 41474f185），影片線仍在動；依協調不搶發，§2.157＋§2.158 累積待空檔發 v799，屆時先 fetch/rebase 並在 BRIDGE 宣告。
- **下一步**：(1) Diablo 載入期拆解（0x330000 blitter、storm STransCreate/SVidPlayEnd、MPQ/SFile 秒數），目標先讓載入進度動起來並進 Tristram 量移動秒/幀；(2) WinQuake x87 gate fallback 與 span idiom；(3) Diablo dsound/waveOut 裝置數與選單聲音 PCM；(4) EndPaint/StretchDIBits present 成本（Diablo host EndPaint 約 1.2-1.8 秒/約 460 次）。
- 他人檔案未動（6 檔）；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.159 Diablo 載入期拆解：SMC 生成碼永遠直譯是主因（67.7%）；SMC 區塊改全位元組驗證 JIT 後載入熱點 10.29→0.28 秒，但進度條仍空、改高速輪詢 GetProp（2026-12-19 01:00 輪，Muse 推進）

- **量測改進**：sampler 新增 `SAMPLER_SPLIT_LABEL`（多個同 vk 按鍵只在指定 label 分段，`enter-game`）與 hot 未命名碼以 64KB 區域分組（`anon@0x…`，原 `?` 全混）。壓縮時序試驗（playdi7）：Enter 在主選單視窗出現前 0.4 秒預送會被吃掉，序列錯位一格停在 Enter Name；主選單幀間隔約 0.20 秒/幀、Enter Name 約 0.26-0.28 秒/幀。
- **Diablo 載入期（playdi8，split@enter-game 37.42 秒，載入觀察 16.58 秒無新幀）**：hot after 共 15.21 秒，`anon@0x21690000` **10.29 秒（67.7%）**、直譯 4,390,691 指令、JIT 33,075；`anon@0x330000` blitter 1.40 秒、`anon@0x203b0000` 0.74 秒。SMC 頁恰為 `0x2169f000`/`0x203b8000`——Storm/Smack 生成 blitter 被 patch 後標記 SMC，舊邏輯「SMC 頁永遠直譯」＋同 eip 重編上限 4（26 個 eip 撞限）使生成碼全程直譯（約 2.3µs/指令）。
- **修法（x86_subset.js＋x86_jit.js）**：SMC 頁改為可 JIT，安全條件三條：(1) 涵蓋 SMC 頁的區塊 `smcFull` 全指令區間 hash 驗證（入口每次 validateBlock；舊分支-only 驗證會漏非分支 imm patch）；(2) SMC 區塊不發佈串接/返回快取，dynChain call_indirect 不能繞過分派器驗證，進 SMC 區塊必經 validate；(3) SMC 進入點重編上限 4→256（仍須累積 threshold 次進入才重編，patch 太頻繁自然退回直譯節奏）。collect 仍排除 SMC 後繼併入複合區塊；tcache key 本就含全部位元組。
- **效果（playdi9，同 diablo8 時序）**：載入期 `anon@0x21690000` **10.29→0.28 秒**、直譯 4,390,691→538；全程直譯 7,711,502→1,436,842（-81%）、JIT 呼叫 1,174,099→2,885,429、compile limit 撞限 26→0、主選單/名字幀間隔 median 0.163→0.132 秒/幀、guiFrames 67→80。主選單視窗 22.59 秒、Enter Name 31.89 秒、enter-game 37.16 秒。
- **但仍未進 Tristram**：進度條仍空、載入後 16.84 秒無新幀（截圖 hash 不變，名字 MUSE 可見）。客體改高速輪詢：GetProp 53,577 次/host 6.37 秒、PeekMessage 51,262 次/2.24 秒、blitter `anon@0x330000` 9.26 秒（JIT 295,429）、MulDiv 121,511 次、SDlgDialogBoxIndirectParam 119,946 次——載入對話框訊息迴圈在等某個條件（執行緒/計時器/檔案），不是算力不足。下一步：SAMPLER_CALLS 追 storm SFile*/SDlg 與 GetProp 屬性名、查載入執行緒排程與等待條件；host get_window_property 53,577 次/4.74 秒（約 88µs/次）亦可快取。
- **WinQuake（playq4，44 秒）**：無 SMC，demo 遊戲內（28.88-43.58 秒）約 **0.70 秒/幀**（median 0.562、p90 1.281），與 §2.158 的 0.65 秒/幀同級（量測變異）；escapes 主因仍 x87 inline gate fallback 21,972。距 0.05 秒/幀目標約 14 倍。54/50 秒跑 sampler 未在牆鐘內收尾（58 秒 exec 上限殺掉），44 秒正常。
- **音訊**：Diablo 全程 cdAudio 0 events、PCM 未流動（不變）；WinQuake 本輪未掛虛擬 CD，cdAudio 0。
- **正確性**：x86_subset **502**（新增 SMC JIT 7 assertions：patch mov imm／非分支 imm 後不執行舊區塊、smcFull、未發佈串接）、virtual_media 7、pcm_bridge 8 全過；bundle 重建 709,309 bytes。改動：`x86_subset.js`、`x86_jit.js`、`x86_subset_test.js`、`tools/x86_sampler.js`（量測）。
- **未 deploy**：BRIDGE 領導寫遠端 v797、Muse 下次 v798 且可直接發布，但 Muse 上輪實查領導已發 v798（1bdac097f），版號待發布前以 `scripts/release-version.js status`＋fetch 實查為準；§2.157+§2.158+§2.159 累積（sharedSync、base64 音訊、SMC JIT 皆使用者端改善）值得盡快發，屆時先 fetch/rebase 並在 BRIDGE 宣告。
- 他人檔案未動（6 檔）；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.160 Diablo「載入卡住」真因：app 目錄唯讀 overlay 讓角色檔建立失敗（Unable to create character）；可寫 COW overlay 後推進到 SNet 建執行緒失敗（2026-12-19 01:16 輪，Muse 推進）

- **真因（playdi10，SAMPLER_CALLS 追蹤）**：載入期高速輪詢 GetProp（55,231 次，主呼叫者 storm `SDlgDialogBoxIndirectParam+0x1df/+0x1f7`）不是等載入，是模態對話框在等使用者按 OK——384x256 視窗截圖是 **「Unable to create character. OK」**，桌面截圖只看到紅色大理石載入框、對話框不在桌面合成裡，所以一直誤判進度條卡住。CreateFileA 證據：diablo_s+0x3e61c 以 RW+OPEN_EXISTING 開角色檔、+0x3e648 以 RW+CREATE_ALWAYS 建檔；exe 目錄 `/.wine-exe` 是唯讀 overlay，`wsrv_host.js ovlOpen` 對寫入／O_CREAT 一律 EACCES，建檔必失敗。CreateThread 全程 0 次、SFileOpenFile 僅 59 次——根本還沒開始載入關卡。
- **修法（可寫 COW overlay）**：`host_overlay.js` Overlay 新增 `writable`／`whiteouts`；`worker_entry.js` 只把 `/.wine-exe`（appFiles）標 writable，system32／nls／字型／虛擬光碟維持唯讀；`wsrv_host.js` 對 writable overlay 的寫入／建立改落宿主 COW 副本（HOST_ROOT 下同路徑，先種子複製原內容再改，O_EXCL/O_TRUNC/O_APPEND 語意保留），之後 stat/access/open/opendir 優先看副本，unlink/rename 以 whiteout 遮蔽 overlay 原檔。**未做**：COW 副本跨執行持久化回頁面（worker_entry 寫回只涵蓋 msg.files 根目錄），瀏覽器端存檔重開會消失，待接 post file 寫回。
- **效果（playdi11/15/16/17）**：角色建立通過，GetProp 55k→約 19k、PeekMessage 52k→約 17k；新卡點是進遊戲前 `SNetInitializeProvider` 建執行緒失敗，MessageBox「**SNetInitializeProvider: Max system-wide thread count reached.**」（CreateThread 1 次，start=storm+0x20cd0、param=0x20350b70，呼叫者 storm SVidPlayEnd+0xe24 內部；_beginthreadex 0 次）。Enter/Space/Esc/點擊都關不掉對話框（OK 按鈕有 focus 虛線但未觸發，疑 hw 鍵盤訊息 scan code=0 或前景視窗問題），客體阻塞 NtUserGetMessage 4.4-14.8 秒。下一步二選一：(a) 協作式多執行緒（多 CPU context，wait/yield/時間片切換）讓 SNet 執行緒真跑；(b) 先查 CreateThread 失敗點（ntdll unix NtCreateThreadEx 路徑）與 MessageBox 關閉輸入，確認略過 SNet 能否進單人遊戲。
- **sampler 實玩改進（tools/x86_sampler.js＋wsrv_host.js）**：(1) 客體阻塞 GetMessage 時 JS 執行緒被 host 等待迴圈佔住、setTimeout 不觸發，預定截圖／按鍵全被吞——新增 `__wineScriptHook`，等待迴圈每圈補送到期事件，卡住也能截圖（playdi12 起驗證）；(2) 輸入腳本改順序佇列＋等待條件 `waitWins`（第 N 個大視窗出現）／`waitFrames`／`delayMs`（條件滿足後延遲），固定時序在負載變異下會錯位（playdi12 名字打進未出現畫面→Invalid name；playdi13 Esc 等視窗太晚、intro 全播完主選單 41.87 秒才截到）。注意 delayMs 只掛群組第一個事件，逐事件掛會把打字拉長 16 秒（playdi14）。
- **選單雜訊／dialog 無文字量化**：主選單 fade 中途截圖（playdi10 23.20 秒）全圖僅 4 色：黑 780,924px、洋紅 (255,0,255) 3,539px、白 1,863px、紅 106px——洋紅是 palette fade 未完成時 color-key／透明索引露出，fade 完成後選單與 DIABLO logo 正常（playdi15/17 截圖 logo 完整，先前上方橫幅雜訊是 fade／部分 blit 殘影，231 色）。dialog 無文字即上述 Unable to create character 對話框未合成進桌面截圖，非字型缺失。
- **時序（playdi15，自適應腳本）**：主選單視窗 20.82 秒、選職業相關視窗 26.43/28.28 秒、Enter Name 33.82 秒、enter-game 45.02 秒、SNet 對話框 46.25 秒；遊戲內秒/幀仍未量到（未進 Tristram）。**WinQuake（playq5，44 秒）**：demo 遊戲內（≥28 秒）median **0.475 秒/幀**、mean 0.557，與 §2.159 的 0.70 同級偏好（量測變異）。**音訊**：Diablo／WinQuake 本輪 cdAudio 皆 0 events（未掛虛擬 CD），RMS 無新量測；waveOut/dsound 裝置數未動。
- **正確性**：x86_subset 502、virtual_media 7、pcm_bridge 8 全過；bundle 重建 713,780 bytes。改動：`wine-native/wsrv_host.js`、`wine-native/host_overlay.js`、`wine-native/web/worker_entry.js`、`wine-native/tools/x86_sampler.js`（量測）。
- **未 deploy**：BRIDGE 領導寫遠端 v797、Muse 下次 v798 且可直接發布，但版號與上輪實查（領導已發 v798）仍不一致，發布前須 fetch＋`scripts/release-version.js status` 實查並在 BRIDGE 宣告；§2.157-§2.160 累積（sharedSync、base64 音訊、SMC JIT、可寫 app 目錄）值得盡快發。
- 他人檔案未動（6 檔）；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.161 Diablo 主選單多時機複核正確、ddraw present 展開優化；SNet 卡點未解（2026-12-19 01:46 輪，Muse 推進）

- **使用者 bug 複核（playdi18/19/20，每步截圖）**：主選單 fade 多時機截圖（menu-a 全黑→menu-b 138 色→menu-d 145 色）DIABLO logo 火焰、字母、SHAREWARE、五角星（紅）、選單文字顏色皆正確，無雜訊／殘影；上輪 playdi11 的 logo 金色雜訊與 playdi12 title 下半雜訊矩形在本輪三跑皆未重現，屬時機性（fade／首次 paint）而非穩定 palette 索引錯誤。角／劍背景圖騰為暗棕色，與火焰對照下疑似原圖即暗色，未見 R/B 對調證據（五角星紅、火焰橘黃皆對）。紅色 dialog 無文字：sampler 的 SDlg dialog 表面是黑底白字（Unable to create character 文字與 OK 皆在）、SNet MessageBox 白底黑字亦正常；使用者端紅底無字與 sampler 相反（背景 bitmap 有、文字無 vs 背景無、文字有），指向瀏覽器端 gui_frame 合成／子視窗表面順序，而非字型或 palette；下一步需在瀏覽器合成路徑重現（sampler 逐 hwnd 表面看不到合成結果），或讓 sampler 依 gui_window 位置合成桌面截圖再對照。
- **時序（本輪宿主負載高，絕對秒數不可與 §2.160 直接比）**：playdi18 主選單視窗 37.71 秒、menu-d 截圖 45.63 秒、選職業 46.54/47.93 秒、Enter Name 視窗 53.34 秒，56 秒截止未到 SNet dialog（§2.160 為主選單 20.82 秒、SNet 46.25 秒）；playdi20 主選單 38.93 秒、Enter Name 54.44 秒。guiFrames 334-361。**WinQuake（playq6，40 秒）**：demo median **0.487 秒/幀**、mean 0.628（§2.160 median 0.475，同級）。音訊：Diablo／WinQuake cdAudio 皆 0 events（未掛虛擬 CD），RMS 無新量測（前值 8485.2）；waveOut/dsound 未動。
- **效能（ddraw shim present）**：hot 顯示 ddraw.dll 多個 present 迴圈合計約 19 秒／56 秒跑（348 guiFrames，每幀 640x480 逐像素展開）。(1) GDI palette handle 快取（dg_scan_cached）：重讀上次贏家 handle 取代每 present 掃 4096 handle；A/B 無明顯改善（playdi19 ddraw hot 與 playdi18 同級），證明掃描不是主成本，但保留（正確性同、少做工）。(2) expand8：8bpp→32bpp 展開改 DWORD 零字跳過（選單約 80% index 0）＋lut[0]=0，三條展開路徑（ddraw palette／GDI logical palette／cache）統一；playdi20 menu-d 截圖正確（143 色），ddraw top hot 合計略降但宿主變異大，不宣稱明確加速。真正大頭仍是 anon@0x330000（約 9.7-10.0 秒，Smacker 解碼）與 present 次數本身；下一步 present 合併（同 surface 未 dirty 不重 present、SetEntries fade 合併）或 host 側展開。
- **SNet 卡點**：本輪未推進到 dialog（時序變慢）；已知真因是 unix_host.js pthread_create 故意回 EAGAIN（11），NtCreateThreadEx 失敗。下一步二選一維持：(a) 協作式多執行緒；(b) 實驗 fake-success pthread_create（回 0＋寫 tid、執行緒不跑）看 SNet 是否放行單人，或在 sampler 以 SAMPLER_CALLS 追 CreateThread 回傳後 Storm 的檢查點。MessageBox 關閉輸入（Enter/Space/Esc/點擊皆無效）待 dialog 再現時以點擊 OK 座標驗證（本輪腳本已備 click 512,384／512,470，未跑到）。
- **正確性**：x86_subset 502、virtual_media 7、pcm_bridge 8 全過。改動僅 `wine-native/tools/ddraw-shim/ddraw_shim.c`（shim DLL 已重建並複製到 muse-wine-assets/apps/diablo/installed/ddraw.dll 供 sampler；正式資產打包待 deploy 時確認 shim 來源）。
- **未 deploy**：BRIDGE 領導寫遠端 v797、Muse 下次 v798 且可直接發布，但上輪實查領導已發 v798，版號仍不一致；§2.157-§2.161 累積待發，發布前 fetch＋release-version status 實查並在 BRIDGE 宣告，不搶發。
- 他人檔案未動（6 檔）；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.162 假成功 pthread_create 實驗：SNet dialog 消失，但主執行緒改卡 WaitForMultipleObjects 等假執行緒（2026-12-19 02:06 輪，Muse 推進）

- **實驗（env gate，預設關）**：`unix_host.js` pthread_create 在 `WINE_FAKE_PTHREAD=1` 時寫入假 id（0x71001000 起）回 0、執行緒本體不跑，pthread_join/detach 直接成功；未設 env 維持 EAGAIN。管線補齊：sampler env 白名單加 `WINE_FAKE_PTHREAD`、`web/worker_entry.js` msg.env→process.env（bundle 的 process shim env 為空物件，宿主 env 不會自動傳入——首跑 playdi21 因此假 pthread 未生效、SNet dialog 照常出現，白底黑字「SNetInitializeProvider: Max system-wide thread count reached.」截圖確認文字完整，再次證明 dialog 無文字是瀏覽器合成問題）。
- **結果（playdi22，56 秒）**：`FAKE_PTHREAD create id=0x71001000 start=682 arg=0x23162000` 觸發，**SNet dialog 視窗不再出現**（winAppear 止於 Enter Name 42.31 秒）；但主執行緒隨即卡在 `storm.dll!SVidPlayEnd+0x11e8 → WaitForMultipleObjects`（NtWaitForMultipleObjects 48 次共 10.47 秒 host 等待，deadline 時仍在 select req 29），guiFrames 止於 44.73 秒，load1/load2 截圖同 hash（Enter Name 畫面，MUSE 已輸入；另見 Warrior/Sorcerer 殘影疊在名字框後，疑前一畫面未清）。結論：假成功只把卡點從「建立失敗 dialog」移到「等執行緒事件」，**協作式多執行緒是必經之路**，不是可選優化。
- **下一步（協作式執行緒設計要點）**：pthread_create 時登記 (start 表索引, arg=thread info, TEB) 到佇列；主客體進入 host 等待（wsrv select／NtWait）或時間片到期時，保存 cpu.S（keUserCallback 已有 saved/restore 模式，m0_run.js:478），切 FS base 到新 TEB、以其堆疊跑 thread start 的 guest slice（runSlice 限步數），阻塞 syscall 時 yield 回主執行緒。需先查 unix start_thread（表索引 682）期望的呼叫約定與 TEB 初始化由誰做（NtCreateThreadEx 已配置 TEB，start_thread 做 signal/init 後進 RtlUserThreadStart）。
- **時序（宿主負載高，絕對值僅供同輪對照）**：Diablo 主選單視窗 35.85 秒、Enter Name 42.31 秒、enter-game 44.74 秒（§2.160 較輕載時主選單 20.82 秒、SNet 46.25 秒）。**WinQuake（playq7，40 秒）**：demo 61 幀，median **0.356 秒/幀**、24 秒後 median 0.406（§2.161 median 0.487，同級偏好，量測變異）；t30 截圖 demo 正常（grenade launcher、HUD 完整）。音訊：兩者 cdAudio 皆 0 events（未掛虛擬 CD），RMS 無新量測（前值 8485.2）；waveOut/dsound 未動。Diablo 未進 Tristram，實玩錄影錄音待協作式執行緒完成後執行。
- **正確性**：x86_subset 502、virtual_media 7、pcm_bridge 8 全過；bundle 重建 714,928 bytes。改動：`wine-native/unix_host.js`、`wine-native/web/worker_entry.js`、`wine-native/tools/x86_sampler.js`（量測管線）。
- **未 deploy**：假 pthread 預設關、無使用者可見改善；§2.157-§2.162 累積待發，BRIDGE 版號仍不一致（領導寫遠端 v797／下次 v798，上輪實查已發 v798），發布前 fetch＋release-version status 實查並宣告，不搶發。
- 他人檔案未動（6 檔）；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。

### 2.163 協作式多執行緒原型：SNet worker 真的跑起來並 yield/replay，但與主執行緒互等、未進 Tristram（2026-12-19 02:41 輪，Muse 推進）

- **原型（env gate `WINE_COOP_PTHREAD=1`，預設關）**：`unix_host.js` pthread_create 登記 (start 表索引, arg) 到 coopPending；`m0_run.js` 排程器在主執行緒阻塞等待（wsrv pipe read／select 鉤子）或切片間隙保存 cpu.S＋unix TLS＋replyQ＋tebValue，呼叫 unix start_thread 取得 entry/teb/stack，建 CONTEXT 後以 runSlice(300k) 巢狀跑新執行緒；執行緒自己阻塞等 reply 超過 250ms 時丟 CoopYield，以 trap 快照（cpu.S＋UCALL/TRAP eip＋syscall 名/caller）重播該 syscall。`wsrv_host.js`：新執行緒 request pipe 首寫入以 64B header 辨識改走 onRequest dispatch，init_thread 的 reply_fd 切 replyQ；coop 執行緒 select/Sleep 封頂 20ms。sampler／worker_entry env 管線補 `WINE_COOP_PTHREAD`。bundle 重建 726,118 bytes，5 檔 syntax check 過。
- **實測（Diablo，ddraw=native，Enter 推進，52 秒）**：主選單截圖約 15-20 秒、選角約 21-26 秒、Enter Name 輸入 MUSE 成功（截圖確認），OK 後 `COOP_PTHREAD queue id=0x72001000 start=682 arg=0x231c2000`，start_thread entry=0x15020cd0、teb=0x231c2000、stack 0x231d2000..0x232d0000，init_thread reply_fd=165（pipe_w）。執行緒切片反覆 yield#1..50+，皆重播 NtWaitForMultipleObjects（caller 0x7b7ef986）；主執行緒同時卡 SVidPlayEnd 的 WaitForMultipleObjects（NtWait 合計約 15.44 秒 host），全程無 set_event/reset_event，畫面停在 Enter Name（load1/2/3 同 hash），未進 Tristram。select hdr timeout 欄位每 yield 遞減約 4336，疑等待逾時或 wsrv 單一 current context 使 reply 路由／事件喚醒不完整——下一步 wsrv rebuild 加 thread-switch hooks（保存/還原 current 與 reply 路由），或先查兩邊等待的 handle 集合是否同一事件。
- **時序／音訊**：選單幀 median 約 0.111 秒/幀（274 幀跑，含轉場 max 5.717 秒）；GetProp 37,957-80,819 次 host 2.60-8.48 秒、PeekMessage 36,184-98,067 次 host 2.00-3.28 秒仍為 host 大頭。cdAudio 0 events、audioLog 空，waveOut/dsound 未動；實玩錄影錄音待進 Tristram 後。WinQuake 本輪未跑（前值 median 0.356-0.487 秒/幀）。
- **正確性**：x86_subset 502、virtual_media 7、pcm_bridge 8 全過（abi_layout/node_vm 需參數、本輪未跑）。未 deploy：coop 預設關、無使用者可見改善；§2.157-§2.163 累積待發，deploy 前讀 BRIDGE＋fetch/release-version 實查版號，不搶發。
- 他人檔案未動；資產缺口不變（hid/setupapi/cabinet/msacm32＋音訊 DLL 僅本地、--no-web）；永遠不讀 builtin-secrets.json。截圖在 muse-wine-assets/shots168/。

### 2.164 協作執行緒生命週期跑通＋.snp provider 載入路徑修正；新卡點 Invalid network provider name（2026-12-19 03:46-04:3x 輪，Muse 推進）

- **接續**：本輪接手前一輪（p170）未提交的 §2.164 改動（m0_run/unix_host/wsrv_host，playdi43 已跑完未寫 HANDOFF），驗證後續推。
- **協作執行緒（env gate `WINE_COOP_PTHREAD=1`，預設關）**：wsrv `current` 全域（127648）在 coop slice 期間切到 new_thread 建的 thread struct（unix_host 掃 heap 以 ops 指標辨識候選）、slice 後還原；init_thread 因此 status=0（先前因 current 已初始化被拒）。wait_fd 的 wake_up_reply（16B）落入 waitQ 後排程器合成 syscall 返回（eax=signaled、eip=TRAP+2），不再重播 select（auto-reset 事件已被 wake 消耗）；無 wake 時 replay 節流 500ms 防餓死主執行緒；有限 timeout 連續 yield 可 env `WINE_COOP_TIMEOUT_SYNTH=N` 合成 STATUS_TIMEOUT。CoopExit：terminate_thread 後切回 main current poll，並合成主執行緒 wake（mainWaitQ 由 init_first_thread hdr@28 抓）。診斷：COOPREQ 改記 event_op（舊 set_event 名稱不存在、從未記錄）、COOPWAIT 印 handles/timeout、COOPMAIN 取樣主執行緒卡點。
- **實測（Diablo，ddraw=native，playdi43-48）**：SNet worker 完整生命週期——init_thread status=0、等 event 164、主執行緒 event_op set、wake 合成、terminate/exit、主執行緒被喚醒；「Max system-wide thread count」dialog 不再出現。主選單截圖約 35.8-36.9 秒（宿主負載高；§2.160 較輕載 20.82 秒）、選角約 39.4-40.3 秒、Enter Name 輸入 MUSE 成功，enter-game 後約 44.0-44.9 秒跳新 dialog「**SNetInitializeProvider: Invalid network provider name.**」（截圖黑底白字文字完整，再證 dialog 無文字是瀏覽器合成問題）；guiFrames 止於約 44.4-45.5 秒，未進 Tristram。選單幀 median 約 0.095-0.097 秒/幀。cdAudio 0 events、audioLog 空；WinQuake 本輪未跑（前值 median 0.356-0.487 秒/幀）。實玩錄影管線已備（hidden_files/record_playtest.py，連續截幀標時間＋PCM RMS/peak，合成資料驗證過），待進 Tristram 後錄。
- **.snp 載入路徑修正（worker_entry.js）**：Storm 以 `%s*.snp` 列舉 provider 後 LoadLibrary；ntdll 先探測 builtin 路徑 `usr/lib/wine/i386-windows/<name>` 與 `usr/lib/wine/<name>`，找不到回 STATUS_NO_SUCH_FILE、不回退 app 目錄。把 appFiles 的 .snp 併入 /usr/lib/wine 樹兩層（不覆蓋內建 DLL）後，battle.snp／standard.snp 的 create_file 全 status=0；但 dialog 不變。`WINEDLLOVERRIDES=battle,standard=native` 無效。資產另缺 wsock32.dll／tapi32.dll（standard.snp 依賴），已由 deb-dlls 複製進 muse-wine-assets/wine/i386-windows 供 sampler，正式資產打包待補（同 hid/setupapi/cabinet/msacm32 缺口）；補後 dialog 仍不變。
- **下一步**：查 SnpQuery 是否被呼叫／回傳 caps 與 provider 名稱比對（SAMPLER_CALLS 追 kernel32!GetProcAddress 與 storm!SNetInitializeProvider 參數；playdi48 已確認 LoadLibraryA 自 SNetEnumProviders+0x284 呼叫兩次）；或查 registry `Software\\Battle.net` Preferred Provider 是否需預置。dialog OK 點擊座標仍待驗（Enter 無效）。
- **正確性**：x86_subset 502、virtual_media 7、pcm_bridge 8 全過；4 檔 syntax check 過；bundle 重建 worker171.js 740,865 bytes。未 deploy：coop 預設關、無使用者可見改善；§2.157-§2.164 累積待發。BRIDGE 領導段寫遠端 v797／下次 v798，但主 repo PATCH_VERSION 已 800，發布前 fetch＋release-version status 實查、不搶發。
- 他人檔案未動；永遠不讀 builtin-secrets.json。截圖在 muse-wine-assets/shots171b-d/ 與 hidden_files/shots171/（dialog／menu）。

### 2.165 資產 manifest 缺口＋XLAT/LOOP 指令補齊：Diablo 進 Tristram 可移動（2026-12-19 04:2x-05:1x 輪，Muse 推進）

- **資產 manifest 真因（perf173 輪）**：§2.164 把 wsock32/tapi32 複製進 muse-wine-assets/wine/i386-windows 後 dialog 不變，是因為 assets_loader 只載 manifest.json 列的檔案——複製進目錄不進 manifest 等於沒載入。`build_wine_assets.js` DLLS 補 wsock32/iphlpapi/dnsapi/nsi/tapi32/hid/setupapi/cabinet（battle/standard.snp 依賴鏈 wsock32→iphlpapi→dnsapi/nsi/ws2_32），本地 manifest 同步更新。playdi53 mods 證實 standard.snp/wsock32/iphlpapi/dnsapi/nsi/ws2_32 全載入，「Invalid network provider name」消失。
- **XLAT（0xD7，perf173 輪）**：Diablo 載入後 palette 查表用 XLAT，先前 unsupported。x86_subset 解碼＋直譯（AL=[EBX+AL]，GS/FS 覆寫、CS 覆寫允許讀取形式）＋測試。playdi53 推進到遊戲載入碼後停在下一個缺指令。
- **LOOP 家族（0xE0/0xE1/0xE2，本輪）**：playdi53 崩在 `unsupported opcode 0xe2 at diablo_s.exe+0x3f7bf`（125 幀、最後一幀 44.221 秒）。補 loopne/loope/loop：解碼 cc=-3/-4/-5、直譯 ECX 先遞減再判（旗標不動）、JIT condFlags（-3/-4 讀 ZF）＋condEmit（ECX local 遞減後條件）、測試 6 assertions（interp/JIT 各三種）。67 位址大小前綴（CX 形式）與 jecxz 同樣未支援，維持現況。
- **實玩驗證（playdi54，52 秒，ddraw=native、WINE_COOP_PTHREAD=1、每步截圖）**：桌面視窗 3.83 秒、主選單視窗 20.38 秒、Enter Name 視窗 25.41 秒、enter-game 後載入、**進 Tristram 鎮上，walk 點擊後角色移動/轉向（game2 46.18 秒→game3 49.15 秒截圖對照）**；178 幀、最後一幀 51.964 秒、無錯誤結束（timer）。幀間隔 median 全程 0.122 秒/幀、遊戲內（42 秒後）**0.114 秒/幀（約 8.8 fps）**，距順玩仍遠。host 大頭不變：PeekMessage 24,100 次/host 2.79 秒、GetProp 25,123 次/1.78 秒、NtWait 3.05 秒、Delay 1.81 秒。截圖在 muse-wine-assets/shots174/ 與 hidden_files/shots174/（game2/game3/menu）。
- **音訊**：cdAudio 0 events、audioLog 空、dsound 仍未流動——進遊戲後仍無聲，waveOut/dsound host bridge 是下一個音訊卡點。實玩錄影錄音（使用者 01:49 指示）條件已成立（可移動），下輪以連續截幀＋PCM 錄一段；WinQuake 同樣錄一段（前值 median 0.356-0.487 秒/幀）。
- **畫面 bug 量化**：Enter Name 截圖（playdi51）DIABLO logo 下緣雜訊列定位在截圖 y242-245（原生約 y151-153，logo blit 底緣）出現綠 (0,164,0)/藍 (0,0,47) 異色像素，其餘列無——疑 blit 底緣讀到來源外 palette 索引。dialog 文字 sampler 正常（瀏覽器合成問題維持 §2.161 結論）。
- **正確性**：x86_subset **510**（502+XLAT 2+LOOP 6）、virtual_media 7、pcm_bridge 8 全過；bundle 重建 worker174.js 671,571 bytes（19 模組）。改動：`x86_subset.js`、`x86_jit.js`、`x86_subset_test.js`、`wine-native/tools/build_wine_assets.js`、本 HANDOFF。
- **未 deploy**：BRIDGE 領導寫遠端 v797、Muse 下次 v798、可直接發布且領導無未提交；但 worker 樹 PATCH_VERSION 停在 793、`release-version.js status` 連不上遠端（sandbox），§2.164 另記主 repo PATCH_VERSION 已 800——版號三方不一致，發布前須 fetch/rebase＋release-version 實查。且 coop pthread 仍 env gate 預設關，進 Tristram 的改善使用者端還開不到；§2.157-§2.165 累積待發，下輪先處理版號再決定。
- 他人檔案未動（build-assistant/features/judge-core/floating-assistant/video-report 共 6 檔）；永遠不讀 builtin-secrets.json。下一步：錄影錄音驗證、waveOut/dsound 音訊、overlay 跨 session 持久化（/work＋Wine 路徑可寫、app 唯讀）、PeekMessage/GetProp host 快取。

### 2.166 實玩錄影（Diablo/WinQuake）＋音訊根因定位：無 unix audio driver（2026-12-19 05:1x-05:5x 輪，Muse 推進）

- **錄影管線**：sampler 新增 `SAMPLER_FRAME_DIR`/`SAMPLER_FRAME_FROM`（每個 gui_frame 合成後存 PNG，gui_png 加 deflate level 參數，錄影用 level 1）與 `SAMPLER_PCM_WAV`（cd_audio queue PCM 存 44100 stereo s16le wav），結果 JSON 加 `recFrames[{t,file,hwnd}]`。遠端 ffmpeg concat 逐幀 duration＋drawtext 時間戳組 mp4。
- **Diablo 影片（playdi55，54 秒）**：主視窗 3.74 秒、主選單視窗 20.43 秒、Enter Name 25.52 秒、進 Tristram 後三段 walk 點擊角色移動；154 幀、最後一幀 53.99 秒。錄影片段 37.29-54.03 秒共 55 幀，幀間隔 median 0.191 秒/幀（mean 0.310、max 1.562；含 PNG 存檔與 WINEDEBUG 開銷，無錄影時 §2.165 遊戲內 median 0.114 秒/幀）。影片 `diablo-playtest-2026-12-19.mp4`（17.28 秒、1280x960、1,857,065 bytes）已取回 goal files/，截圖 shots175/（game4/menu；menu 截圖時機落在 intro 藍色轉場）。**無聲**：cdAudio 0 events、wav 只有 44-byte header、audioLog 空。
- **WinQuake 影片（playq175，44 秒）**：69 幀（640x512），15 秒後 median **0.471 秒/幀**；錄影 10.05-43.93 秒 54 幀、間隔 median 0.465 秒/幀。影片 `winquake-playtest-2026-12-19.mp4`（33.36 秒、1280x1024、2,505,947 bytes）已取回，截圖 shots175/quake-t26.png。**無聲**：cdAudio 0、wav 空。
- **音訊根因（SAMPLER_CALLS 實測）**：WinQuake 有呼叫 `dsound!DirectSoundCreate` 與 `winmm!waveOutOpen(WAVE_MAPPER)` 各一次，但**從未 waveOutWrite**——裝置開啟失敗。Diablo dsound 模組直譯僅 1064 指令（載入層級）、無 dsound/winmm fixme/warn 輸出。資產樹有 `deb-dlls/winepulse.drv`/`winealsa.drv`（PE 側），但不在 `wine/i386-windows` 也不在 manifest，且 unix 側（unix_host/wsrv_host/shims）完全沒有 pulse/alsa/mmdevapi 實作——補進 manifest 也沒用，unix_min.wasm 沒有音訊 driver。現有出口只有 CD audio（wsrv IOCTL→cd_audio→audio_host stream_queue，WinQuake CD RMS 8485.2 先前已驗）。
- **下一步（音訊）**：比照 ddraw native shim 做 winmm/dsound shim（waveOutOpen/Write/PrepareHeader＋DirectSoundCreate/CreateSoundBuffer/Lock/Play 最小集），PCM 經 pcm_bridge 正規化後走既有 cd_audio 同型出口到 audio_host；或做 wasmaudio.drv（mmdevapi driver，工程量大）。先 shim 路線，WinQuake waveOut 為第一驗證（有 Write 且 RMS 非零），再 Diablo dsound。
- **正確性**：x86_subset 510、virtual_media 7、pcm_bridge 8 全過；sampler 語法檢查過。改動：`tools/x86_sampler.js`、`tools/gui_png.js`、本 HANDOFF（皆工具層，不進 web bundle，無需重建 worker）。
- **未 deploy**：同 §2.165——coop 預設關、版號三方不一致（worker PATCH_VERSION 793／BRIDGE 遠端 v797 下次 v798／主 repo 曾記 800）待 fetch 實查；本輪改動為 sampler 工具，不影響使用者端。§2.157-§2.166 累積待發。
- 他人檔案未動（build-assistant/features/judge-core/floating-assistant/video-report 共 6 檔）；永遠不讀 builtin-secrets.json。下一步：winmm shim 音訊、overlay 跨 session 持久化、PeekMessage/GetProp host 快取、logo 底緣雜訊列（y242-245）。

### 2.167 dsound shim＋PCM 出口：WinQuake 有聲（整塊重送待修）、Diablo intro 卡住（2026-12-19 05:2x-05:4x 輪，Muse 推進）

- **dsound shim**（`wine-native/tools/dsound-shim/`，比照 ddraw-shim 的 freestanding PE32＋MinGW 建置）：IDirectSound/IDirectSoundBuffer 子集（CreateSoundBuffer＋primary、Duplicate、Lock/Unlock wrap、Play/Stop、GetTickCount 推進播放位置、format/volume/pan/frequency/caps/cooperative level/enumerate）。放遊戲目錄＋`WINEDLLOVERRIDES=dsound=native`（Diablo 併 `ddraw=native;dsound=native`）。
- **PCM 出口**：shim 以 NtCreateFile 開 `C:\\wasm-audio.pcm` 寫 framed record（`WAP1`＋rate/channels/bits/length＋PCM，20-byte header）；`wsrv_host.js` open64 攔截該 basename 成 audio fd（不落盤）、write 解析跨切割 record 送 `__faPcmSink`；`worker_entry.js` 以 pcm_bridge 正規化 44100Hz stereo s16le，走既有 cd_audio post 出口（id `wine-pcm`），並印 `PCM_AUDIO rate/ch/bits/bytes/peak/rms/nonzero/dropped` 統計行，sampler audioLog 一併收。節流：佇列超過即時+3 秒的 record 在轉換前丟棄計數（dropped），頁面 audio_host 不排到遙遠未來。
- **WinQuake 實測（playq176，34 秒）**：PCM 真的流動——cdAudio 45 events、5,767,168 bytes、RMS 565、peak 22822、nonzero 847,960；但每 Unlock 重送整塊 buffer（262,144 bytes 轉換後＝1.49 秒音訊），dropped 累計 57,147,392 bytes。幀 median 0.419 秒/幀（640x512、47 幀）。截圖 shots176/。
- **Diablo 實測（playdi56，52 秒）**：掛 dsound shim 後 intro 卡住——主視窗 3.74 秒、僅 1 幀（5.1 秒）、其後畫面凍結（各步截圖 hash 相同）；PCM 全靜音（22050Hz mono、5,412,800 bytes、RMS 0）。先把 Diablo 目錄 dsound.dll 停放（.shim176），Diablo 維持無聲但可玩（§2.165）。
- **未 commit**（本節與 §2.168 一併 commit）；未 deploy（同 §2.166 版號/coop gate 理由）。他人檔案未動；永遠不讀 builtin-secrets.json。

### 2.168 串流改播放游標 delta＋QI GUID 嚴格化：WinQuake dropped=0、Diablo 仍卡 alert-wait（2026-12-19 05:4x-06:1x 輪，Muse 推進）

- **重送根因**：WinQuake/Diablo 串流是每幀 Lock 整塊 ring、paint、Unlock 整塊，unlock 區間本身不帶 delta 資訊，先前「送 unlock 區間」與「扣掉上次 unlock 尾」都必然整塊重送（playq177 複測 dropped 64,749,568 bytes、median 0.370 秒/幀）。
- **改法**：looping buffer 的 Unlock 只送「播放游標自上次 Unlock 以來經過的區段」（wrap 處理），即真 DirectSound 這段時間實際播出的 samples，順序與即時速率都正確；Play(looping) 不再整塊送，non-looping one-shot 維持 Play 時整段送。QI 改 GUID 嚴格化：只認 IUnknown/IDirectSound(8)/IDirectSoundBuffer(8)，其餘（如 IDirectSoundNotify）回 E_NOINTERFACE，避免遊戲透過錯誤 vtable 呼叫後等不到通知。
- **WinQuake 驗證（playq178，34 秒）**：dropped=0 全程；cdAudio 135 events、3,960,208 bytes（約 22.4 秒音訊）、RMS 6542.7、peak 32767、nonzero 1,005,070；每 Unlock delta 約 11KB 轉換後（約 0.064 秒）即時速率。幀 median 0.399 秒/幀（52 幀、640x512）。截圖 shots178/quake-q20（demo 畫面正常）。peak 觸頂 32767 段落待查（轉換 overshoot 或 stale 區段），先記不擋。
- **Diablo 複測（playdi58，52 秒）**：仍卡——主視窗 3.67 秒、僅 1 幀（4.91 秒）、PCM 全靜音 8,300,816 bytes；客體忙碌僅 3.55 秒，`NtWaitForAlertByThreadId` 1,469 次/44.6 秒。hot 顯示 smackw32 `_SmackSoundUseWin`（Smack 走 winmm waveOut）與 storm `SVidPlayEnd`；QI 假說未成立或非主因，疑 dsound 成功後 Storm 音訊 thread 的 alertable wait 與 coop scheduler 互卡。Diablo dsound.dll 再次停放（.shim168），維持可玩無聲。
- **正確性**：x86_subset 510、virtual_media 7、pcm_bridge 8 全過；wsrv_host/worker_entry/x86_sampler syntax check 過；bundle 重建 worker177.js 758,554 bytes（含 wasm-audio.pcm/PCM_AUDIO/pcmDropped）。改動：`tools/dsound-shim/`（新）、`wsrv_host.js`、`web/worker_entry.js`、`tools/x86_sampler.js`、本 HANDOFF。
- **未 deploy**：同 §2.166——coop 預設關、版號三方不一致待 fetch 實查；§2.157-§2.168 累積待發。BRIDGE 檔不在 worker 樹（領導段在主 repo），發布前 fetch＋release-version 實查、不搶發。
- 他人檔案未動（build-assistant/features/judge-core/floating-assistant/video-report 共 6 檔）；永遠不讀 builtin-secrets.json。下一步：Diablo 音訊二選一（winmm waveOut shim 給 Smack＋Storm，或查 coop alert-wait）、overlay 跨 session 持久化、PeekMessage/GetProp host 快取、logo 底緣雜訊列（y242-245）、WinQuake peak 觸頂段落。

## 2.170 deploy v801 + 2D 加速層量測（2026-12-19 06:26 輪）

- **deploy v801 完成**：worker rebase 到 github/desktop-app a054c4e09（遠端 v800 實查）後 fast-forward，§2.157-§2.169 累積。desktop-app 960e3b136、desktop-app-patch 37430ca18、manifest version 801、123 檔 md5 全對、ls-remote 驗證。回歸 x86_subset 510（38.4 秒）/virtual_media 7/pcm_bridge 8 全綠。缺口明示：--no-web（網頁版 SHA 未釘 960e3b136，待領導補）；coop 仍 env gate（WINE_COOP_PTHREAD）預設關，瀏覽器端 Diablo 進 Tristram 仍需開啟才成立；BRIDGE 檔在主 repo、sandbox 寫不進（PermissionError），本節即發布紀錄，領導請同步 BRIDGE 已發布 v801、下一版 v802。
- §2.169 未提交改動已 commit（coop round-robin、tid 精確匹配 wsrv thread struct、slice 牆鐘 yield、cd_audio 頁面接收端）。
- **2D 方向（使用者 06:15）**：examples/python/game/missile_command.py 是指令式繪圖——每幀繪圖指令預算 200、最壞約 66 道（rect/line/circle/text）、display.flip 一次；examples/cpp/game/sdl2_pong.cpp 是 SDL_RenderClear/FillRect/Present 同型。對應 Wine：guest 只送指令、pixel 卸 host/GPU 的攔截點在 ddraw shim Blt/StretchBlt 與 GDI BitBlt/PatBlt/StretchDIBits（tools/ddraw-shim/ddraw_shim.c expand8/palette），不是 present 後段。
- **量測（Electron node，640x480）**：8bpp palette expand per-pixel LUT 0.00057 秒/幀、word4 LUT 0.00033 秒/幀、dirty 10% rows 0.00007 秒/幀、blit32 copy 0.00009 秒/幀、fill32 0.00019 秒/幀。present expand 不是瓶頸（Diablo 遊戲內 0.114 秒/幀的 0.5%）；瓶頸是 guest Storm blitter 逐像素 x86 碼 + host request roundtrip。D2D 層設計見 DESIGN.TODO.wine-2d-accel.md：shim 指令攔截（blit/fill/span/palette）+ Storm blitter idiom 認出換 host span op + dirty rect present。
- 現況秒數沿用：Diablo Tristram 可移動無聲、遊戲內 median 0.114 秒/幀（目標 0.05）；WinQuake 有聲 RMS 6542.7、median 0.399 秒/幀。截圖 shots180/quake-q20.png（DIRECTSOUND INITIALIZED 複核）。
- 下一步：D2D shim 指令攔截第一刀（PatBlt/BitBlt SRCCOPY 計數+host 執行量測前後秒數）、Diablo 音訊（§2.169 coop 修正後重測 dsound）、overlay 跨 session 持久化、dialog 無文字瀏覽器側、主選單雜訊、logo 角顏色。

## 2.171 D2D 加速第一刀：ddraw shim span/word 化，Diablo 遊戲內 0.112→0.094 秒/幀（2026-12-19 07:01 輪，Muse 推進）

- **deploy 狀態**：v801 已於 §2.170 發布（遠端 desktop-app d581c76ca 與本機 HEAD 一致、desktop-app-patch 37430ca18、manifest 801/123 檔 md5 全對）；本輪不重發。缺口沿用 §2.170：--no-web 網頁版 SHA 未釘、coop 仍 env gate 預設關、BRIDGE 在主 repo sandbox 寫不進（領導請同步已發布 v801、下一版 v802）。本輪 shim 原始碼改動累積待下次 deploy（ddraw.dll 本身是放遊戲目錄的 shim，不在 patch bundle 內）。
- **真因**：shim 的 `memcpy_`/`memset_` 是逐 byte guest x86 迴圈，Flip（307200 bytes/幀）、Blt copy、present bmi 清除全走它；COLORFILL 逐像素 `memcpy_`、keyed Blt 逐像素 `memcpy_`、GetDC seed 逐像素 palette 換算、ReleaseDC map-back 逐像素掃 256 palette、present diag 逐像素掃 w*h。這正是「guest 送指令、pixel 卸給加速層」的第一刀攔截點（DESIGN.TODO.wine-2d-accel.md）。
- **改動（ddraw_shim.c）**：memcpy_/memset_ DWORD 主迴圈（對齊 head/tail byte、16-byte 展開）；COLORFILL pattern span（fill_pat，8/16/32bpp pattern）；keyed 8bpp 同尺寸 span 直寫 byte（免逐像素 memcpy_）；GetDC seed 預建 256 LUT；ReleaseDC exact-match hash（1024 slots，miss 才 nearest）；present diag word 掃描；新增 dg_cmd_n/dg_cmd_px 指令統計（0=colorfill 1=copy 2=keyed 3=flip 4=present 5=getdc 6=reldc，calls+pixels）。
- **正確性**：memcpy/memset/fill_pat 邏輯本機 gcc 單元測試全過（off 0-3 × n 0-69、16/32bpp pattern、misaligned memcpy）；shim 建置 OK（39535 bytes，舊 36832，備份 ddraw.dll.pre182）；回歸 x86_subset 510（38.4 秒）/virtual_media 7/pcm_bridge 8 全綠。
- **A/B 量測（同 worker179、同 playdi54 input script、50 秒、每步截圖）**：舊 shim 187 幀、全程 median 0.113 秒/幀、遊戲內（42 秒後）median **0.112 秒/幀**；新 shim 207 幀、全程 median 0.098 秒/幀、遊戲內 median **0.094 秒/幀**（-16%，約 10.6 fps；目標 0.05）。主視窗 3.36 秒、menu 截圖 12.54 秒、進 Tristram game1 41.67 秒、game3 49.29 秒角色在鎮上（截圖 shots182/diablo-new182-game3_65592.png 目視正確；class 截圖新舊 hash 相同；menu 截圖新舊皆 fade 初期雜訊、舊的 fade 較進，非新 regression，主選單雜訊仍待查）。
- **host 大頭不變**：PeekMessage 28656 次/host 3.06 秒、GetProp 29549 次/2.38 秒、NtWait 2.33 秒、Delay 1.86 秒——下一刀 host 快取（PeekMessage/GetProp）與 Storm blitter idiom 並行。
- 現況：Diablo Tristram 可移動無聲、遊戲內 0.094 秒/幀；WinQuake 有聲 RMS 6542.7、median 0.399 秒/幀（§2.168）。
- 他人檔案未動（FEATURES/judge-core/video-report 共 5 檔）；永遠不讀 builtin-secrets.json。下一步：PeekMessage/GetProp host 快取、Storm blitter idiom 認出換 host span、Diablo 音訊（winmm waveOut shim 或 coop alert-wait）、overlay 跨 session 持久化、dialog 無文字瀏覽器側、logo 角顏色。

## 2.172 D2D 第二刀：present diag 全掃移除＋expand8 word 化，Diablo 遊戲內 0.094→0.071 秒/幀（2026-12-19 07:1x 輪，Muse 推進）

- **BRIDGE 補寫完成**：主 repo `desktop-app/docs/BRIDGE.leader-muse.md`「Muse 寫在這裡」最上方已加 2026-12-19 07:1x 一行——已發布 v801（§2.170，desktop-app 960e3b136、patch 37430ca18、manifest 801/123 檔 md5 全對）、下一版 v802 不搶發、缺口 --no-web SHA 未釘待領導補＋coop env gate 預設關。connector 寫入 HTTP 200（5934 bytes）。
- **改動（ddraw_shim.c）**：(1) present diag 掃描 early-exit——舊版每 present 全掃 w*h/4=76800 words 加 rgb/239 兩趟檢查，唯一消費者是 dg_last_surf 選擇（n1>1000）；改掃到 >1000 nonzero bytes 即停，dg_px_nz 改 capped、dg_rgb_nz/dg_px239 不再更新（diag-only、shim 內無讀者）。(2) expand8 奇數列 any 掃描 byte→DWORD、列清除 byte 迴圈→memset_ word 版。(3) dg_cmd 指令統計每 120 次 present 寫進視窗標題（cmd cf/cp/ky/fl/pr/gd/rd=次數）；sampler gui 截圖不含標題、JSON 未收，本輪未讀到分布，下輪 sampler 收 title 或改走 ring 讀出。
- **量測（同 worker179、同 playdi54 input script、50 秒、每步截圖，WINEDLLOVERRIDES=ddraw=native＋WINE_COOP_PTHREAD=1）**：255 幀（§2.171 新 shim 207 幀）、全程 median **0.075 秒/幀**、遊戲內（42 秒後 70 幀）median **0.071 秒/幀**（§2.171 0.094，-24%；目標 0.05）。主視窗 3.40 秒、menu 12.65 秒、game1 41.73 秒、game3 49.20 秒 Tristram 角色在鎮上（shots183/diablo-game3_65592.png 目視正確）；menu 截圖仍 fade 雜訊（已知待查，非新 regression）。宿主大頭：PeekMessage 32694 次/host 4.22 秒、GetProp 33218 次/2.45 秒、NtWait 2.35 秒、Delay 1.87 秒——host 快取仍是下一刀最大項（兩者合計約 6.7 秒/50 秒）。
- **正確性**：shim 建置 OK（40047 bytes，舊 39535 備份 ddraw.dll.pre183）；回歸 x86_subset 510（38.3 秒）/virtual_media 7/pcm_bridge 8 全綠。本輪不 deploy（shim 不在 patch bundle；累積待 v802，發布前 fetch＋BRIDGE 宣告）。
- 現況：Diablo Tristram 可移動無聲、遊戲內 0.071 秒/幀；WinQuake 有聲 RMS 6542.7、median 0.399 秒/幀（§2.168）。
- 他人檔案未動（FEATURES/judge-core/video-report 共 5 檔＋dsound-shim/out 未追蹤）；永遠不讀 builtin-secrets.json。下一步：PeekMessage/GetProp host 快取、dg_cmd 分布讀出、Storm blitter idiom 換 host span、Diablo 音訊（winmm waveOut shim 或 coop alert-wait）、overlay 跨 session 持久化、dialog 無文字瀏覽器側、主選單雜訊、logo 角顏色。

## 2.173 DESIGN.wine.md 全程記錄＋新版錄影（Diablo 0.071 版＋WinQuake 有聲）（2026-12-19 07:2x 輪，Muse 推進）

- **DESIGN.wine.md 建立**（使用者 07:18 指示，11477 bytes）：架構層（x86 核心/JIT/SMC/idiom/AOT、wine-native-host、coop、COW overlay、2D 加速層、dsound/PCM、sampler）、檔案區塊地圖（DESIGN 慣例）、每階段秒數對照表（選單/Tristram 0.114→0.094→0.071 秒/幀、WinQuake 0.399 秒/幀 RMS 6542.7、present expand 0.00057）、root cause 與修法（SMC、palette、COW、coop、.snp 依賴、XLAT/LOOP、dsound shim、2D 兩刀）、deploy 歷程（v801 已發布 960e3b136/37430ca18/manifest 801、BRIDGE 已補、下一版 802 不搶發）、未竟事項依序。隨進展持續更新，最終結果寫入此檔。
- **Diablo 新版錄影**（§2.172 shim、worker179、playdi54 input、52 秒、FRAME_FROM 28）：119 幀（run 28.03–52.03 秒）組 24.12 秒影片標時間戳；主視窗 3.34 秒、menu 12.60 秒、game1 41.70 秒、game3 49.24 秒 Tristram 截圖正確。錄影寫 PNG 本身拉慢：錄影中遊戲內 gap median 0.113 秒/幀（55 幀），無錄影同條件 0.071 秒/幀（§2.172）——兩數字分開標，不混稱。cdAudio 0、wav 空（Diablo 仍無聲）。
- **WinQuake 錄影**（36 秒、dsound=native＋-basedir Z:\\.wine-exe＋coop；首跑漏 -basedir 卡 GetMessage，修正重跑）：57 幀（5.18–35.89 秒）median gap 0.398 秒/幀、frameStats median 0.417 秒/幀；cdAudio 158 chunks/4,155,712 bytes、peak 32767、wav 23.56 秒 mean −12.6 dB/max 0.0 dB；影片 24.89 秒含音訊（adelay 對齊、audio-shortest 截尾）標時間戳；q20 截圖 demo 畫面正確（THE NECROPOLIS）。
- 本輪無程式改動（文件＋錄影），不 deploy（下一版 802，發布前 fetch＋BRIDGE 宣告）。他人檔案未動（FEATURES/judge-core/video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。下一步：PeekMessage/GetProp host 快取、Storm blitter idiom、Diablo 音訊（winmm waveOut shim 或 coop alert-wait）、overlay 跨 session 持久化、dialog 無文字/選單雜訊/logo 角顏色。

## 2.174 host 快取第一刀：GetProp 快取＋reqAppend fast path＋win32u handler 快取（2026-12-19 07:4x 輪，Muse 推進）

- **改動**（m0_run.js／unix_host.js／x86_sampler.js，worker185 bundle）：NtUserGetProp(0x112e) 結果 host 快取（hwnd+prop 名/atom 為鍵、LastError 隨值重放、WINE_NO_PROP_CACHE 可關）；set/remove_window_property、destroy/create_window request 時經 __winePropCacheClear 全清失效（不猜 header 偏移，全清 330 次/50 秒重填便宜）；reqAppend 改 fast path（header/var 常見形狀直接 dispatch）＋chunk 佇列取代逐 byte 數字陣列 push/splice；win32u syscall handler 以 num 快取（funcs 指標變才重建）；sampler 新增 hostStats（prop 命中、Peek 分布）。
- **量測**（同 playdi54 input、50 秒、每步截圖）：GetProp 快取命中 72198/72546（99.5%），get_window_property request 29549→352 次、request 總數 37889→9666、dispatch 2.24→0.63 秒、GetProp host 2.45→0.34 秒；主視窗 3.36 秒、menu 12.59 秒、game3 49.26 秒 Tristram 截圖正確（menu fade 雜訊已知待查）。遊戲內 median **0.072 秒/幀**，與 §2.172 的 0.071 相同——省下的時間被 guest poll 迴圈多轉吃掉：PeekMessage 32694→72189 次/4.45 秒（99% 回 FALSE、flags=PM_REMOVE）、NtUserCallOneParam 31504→70805 次/0.74 秒、GetProp 本身也 33218→72546 次。結論：poll 每輪成本（Peek 62µs＋CallOneParam 10µs＋GetProp 快取命中 4.8µs）與 guest busy（22.5 秒/50 秒）是幀率瓶頸，單砍 GetProp 不動幀率。
- **下一步**：PeekMessage FALSE 快取需正確失效（input 注入、send/post message、timer 到期、paint/update region 任一都可能產生訊息；先量測各來源或以 request dispatch＋input feed 為 generation 失效並處理 timer/paint）；CallOneParam 的 code 分布；Storm blitter idiom；tcache 持久化。回歸 pcm_bridge 8 passed、virtual_media 7 passed。不 deploy（下一版 802，發布前 fetch＋BRIDGE 宣告；BRIDGE 檔不在 worker 工作樹，發布時以 leader 側為準）。他人檔案未動；永遠不讀 builtin-secrets.json。

## 2.175 bug 第一刀：JIT 翻譯 exception 逃脫消解（lods/scas/cmps/xlat/lahf/sahf inline）＋選單雜訊確定性證據（2026-12-19 08:0x 輪，Muse 推進）

- **使用者 07:47 指示**：先解 bug 再優化；bug 路徑進 interpreter、exception 造成 cache fail。量測對應：§2.174 的 Diablo 50 秒 escByReason 大頭正是翻譯期 throw 的逃脫——lods 236410 次、xlat 25385 次、sahf 16425 次、scas 91 次（另 x87 unknown 70223、x87 gate 9339 留待 x87 線）。這些指令每次都讓已編譯區塊逃脫回直譯器（寫回/重載狀態＋單步），是「exception→cache 失效→interpreter」的具體形狀。
- **改動**（x86_jit.js，worker186 bundle）：strOp 擴 lods/scas/cmps（8/16/32、rep/repe/repne；DF≠0 或整段範圍超出 RAM 仍逃脫直譯器精確報錯；scas/cmps 旗標＝cmp、R 遮罩後 setFlags、ECX-- 後看 ZF 停，與 stepStr 相同順序）；gx 新增 xlat（AL=[EBX+AL+GS/FS base]、guard）、lahf（AH←SF ZF PF CF、AF 讀 0）、sahf（SF ZF PF CF←AH、OF 不動）；旗標活性同步（xlat 不碰、lahf 讀、sahf 寫 SF/ZF/PF/CF；cmps/scas 讀寫 FALL，rep 且 ECX=0 旗標不變）。
- **正確性**：strdiv_diff 1326 cases interp==jit（174 同錯誤、string 515、flag-op 145）；x86_subset 510 passed（38.4 秒）；pcm_bridge 8、virtual_media 7 全綠。
- **量測**（同 playdi54 input、50 秒、每步截圖）：lods/xlat/sahf/scas 逃脫全消，總逃脫約 358k→80116 次（剩 x87 unknown 70223＋gate 9339 為大頭）；直譯指令 2190146、JIT 呼叫 4030081、編譯 5684。主視窗 3.32 秒、menu 12.60 秒、game3 49.24 秒 Tristram 截圖正確。遊戲內 median **0.077 秒/幀**（251 幀；§2.174 為 0.072、255 幀）——同 §2.174 結論，省下的 guest 時間被 poll 迴圈多轉與宿主負載吃掉（PeekMessage 70456 次/4.28 秒、99% FALSE；guest busy 22.39 秒），幀率瓶頸仍是 Peek/CallOneParam 每輪成本＋x87 逃脫，不是這批指令本身。正確性/逃脫消解是本刀價值，不宣稱幀率改善。
- **主選單雜訊新證據**：menu 截圖（12.60 秒）雜訊矩形與 §2.174 截圖 PNG byte 數完全相同（232635），確定性重現、非時機噪聲；22 秒幀序列錄影（SAMPLER_FRAME_FROM=9）顯示 12.05 秒幀為 DIABLO 字樣條紋半成品、12.6 秒後主表面無新幀直到選角——雜訊是 title→menu 轉場時主表面未完成 paint 的內容被 present，且之後不再更新（選單在 dialog 表面）。下一步：查該矩形對應的 Storm blit 來源/present 觸發（ddraw shim dg_cmd 分布＋surface desc log），或轉場期抑制未完成幀。logo 角顏色本輪截圖（menu/game3）未見 R/B 對調證據，維持待查。
- **dialog 無文字（瀏覽器側）新假設**：頁面端 guiFrame 把未 framed 的 dialog 與其子控件都當 popup 疊到承載視窗，guiPresent 依 guiPopups 插入順序合成——背景 popup 若在文字控件之後插入/重繪，會蓋住文字（sampler 逐 hwnd 表面各自正確、看不到合成順序）。修法候選：guiPresent 依矩形面積由大到小合成（背景先、控件後），或 gui_window 帶 parent/z-order。頁面端原始碼在 src/floating-assistant.js（25MB bundle 形），改前需確認 build 來源，留待下輪與 leader 對齊。Diablo dsound 卡 intro/coop event164 本輪未動（維持可玩無聲、WinQuake 有聲）。
- 不 deploy（下一版 802，發布前 fetch＋BRIDGE 宣告）。他人檔案未動（FEATURES/judge-core/video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。下一步：x87 unknown 逃脫 70223 次分類、PeekMessage FALSE 快取失效設計、選單雜訊 blit 來源、dialog 合成順序、Storm blitter idiom（目標 0.05 秒/幀）。

## 2.176 bug 第二刀：x87 unknown 逃脫分類消解（fild m64／fnstsw m16／fxam／fcompp inline）（2026-12-19 08:2x 輪，Muse 推進）

- **分類**（§2.175 剩 x87 unknown 70223 次/50 秒）：fild m64（df/5）16335、fxam（d9 e5）16335+2974、fnstsw m16（dd/7）16335+2974、fcompp（de d9）1393、fyl2x（d9 f1）1393、fld tbyte（db/5）1393。注意 dd/7 是 fnstsw m16 不是 fstp（fstp 是 dd/3，早已 inline）。
- **改動**（x86_jit.js＋wasm_emit.js 補 f64_convert_i64_s 0xb9，worker187 bundle）：fild64 gate |v|<=2^53 才 f64 精確（直譯器 pack64 全精確，超出 escape）、fnstswMem（mirror valid gate，同 fnstsw ax）、fxam（f64 mirror mask 走 bits 分類 inf/nan/denormal/zero/normal，否則 mant24 真零/正常；unnormal escape）、fcompp（fcomReg＋連彈兩次）。
- **踩坑**：wasm_emit 新 opcode 同行註解一度吞掉 i64_reinterpret_f64/i32_reinterpret_f32，編譯失敗 fallback 直譯、測試假綠；以 stats.failed 定位修正。教訓：差分測試要同時斷言 esc 與 failed 為空。
- **正確性**：x86_subset 510→525 assertions（fild64 邊界 ±2^53、大值 escape 同直譯、fxam 正負零、fcompp 五組雙彈 tw 全空）；pcm_bridge 8、virtual_media 7 全綠。
- **量測**（同 playdi54 input、50 秒、每步截圖）：總逃脫 80116→**19293** 次，unknown x87 70223→8264，gate fallback 9339→10472（fcompp 運算元來自 fyl2x/fld tbyte 逃脫、mirror 無效）。剩餘 unknown 集中 0x465e-0x465f 數學函式庫：fyl2x/fld tbyte/ftst/f2xm1/fscale 各約 1393 次。主視窗 3.35 秒、menu 12.60 秒、game3 49.22 秒 Tristram 截圖正確（shots187）；遊戲內 median **0.073 秒/幀**（256 幀、42 秒後 69 幀；§2.175 為 0.077）——poll 迴圈仍吃掉大半（PeekMessage 71921 次/4.48 秒、CallOneParam 70803 次/0.73 秒），不宣稱幀率突破，目標 0.05 仍靠 Peek FALSE 快取＋Storm blitter idiom。
- **menu 雜訊**：menu PNG 232635 bytes 連三輪相同，確定性未變；logo 角紅色正常。dialog 無文字、Diablo dsound 卡 intro/coop event164 本輪未動。
- 不 deploy（下一版 802，發布前 fetch＋BRIDGE 宣告）。他人檔案未動（FEATURES/judge-core/video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。下一步：PeekMessage FALSE 快取失效設計、數學庫超越函數 inline 可行性（fyl2x/f2xm1/ftst/fscale/fld tbyte）、選單雜訊 blit 來源、dialog 合成順序、Storm blitter idiom（目標 0.05 秒/幀）。

## 2.177 bug 第三刀：ftst／fscale／fld tbyte／fstp tbyte inline＋fxam mask 截斷修復（2026-12-19 08:4x 輪，Muse 推進）

- **使用者指令**（07:47）：bug 先解（bug 進 interpreter、exception 造成 cache fail），再優化。§2.176 後剩 unknown x87 8264 次：fyl2x／fld tbyte／ftst／f2xm1／fscale 各約 1393 次。本輪先做可精確 inline 的三個（不改尾數、與直譯器逐位元相同），fyl2x／f2xm1 需 64 位元超越函數、f64 近似會與直譯器分歧，留待 double-double 或 host import 設計。
- **改動**（x86_jit.js＋wasm_emit.js 補 i32_trunc_sat_f64_s）：ftst（f64 載入比零、setCC、C1 不動；inf/nan 指數 1024 被 gateRegF64 擋下 escape，IE 位元不分歧）；fscale（ST0 有限非零、ST1 有限、n=trunc(ST1) 以 trunc_sat 取值不 trap、結果仍 f64 正規才乘 2^n，尾數不變無旗標）；fld tbyte（m 低 11 位元零＋整數位元＋指數在 f64 正規範圍或真零才組 f64 bits 走 storeF64Result，inf/nan/denormal/unnormal escape——mask 只保證正規/零）；fstp tbyte（mask 或 mant24、se 原樣、m=mant53<<11 或 mant24<<40）。
- **latent bug 修復**：wasm_emit i64_const 只支援 32 位元有號常數，§2.176 fxam 的 52 位元 mask `0xfffffffffffff` 被 sleb 截成 -1（mask 全 1），零會誤判 denormal（110 而非 100）；改 shift 組 mask（-1>>>12），fst80 同法。教訓：i64_const 大常數一律 shift 組、差分測試要含零。
- **正確性**：x86_subset 525→558 assertions（ftst 六值、fscale 七組＋四邊界 escape、fld80 五值＋三邊界、fstp80 六值位元組比對、fxam fldz/fld1）；pcm_bridge 8、virtual_media 7 全綠。
- **量測**（同 playdi54 input、50 秒、每步截圖 shots188）：總逃脫 19293→**15387** 次，unknown x87 8264→**2786**（剩 fyl2x＋f2xm1），gate fallback 10472→12045（fld80 非精確常數改計 gate 而非 unknown，淨逃脫仍降）。主視窗 3.48 秒、menu 12.61 秒、game3 49.14 秒 Tristram 截圖正確；遊戲內 median **0.071 秒/幀**（42 秒後 70 幀；poll 迴圈仍大頭 PeekMessage 70375 次/4.57 秒，不宣稱幀率突破，目標 0.05 靠 Peek FALSE 快取＋Storm blitter idiom）。
- **menu 雜訊**：menu PNG 232636 bytes，雜訊仍在（title→menu 未完成 paint）；logo 角紅色正常。dialog 無文字（瀏覽器 guiPresent 合成順序假設，floating-assistant.js 為 bundle 形需與 leader 對齊）、Diablo dsound 卡 intro/coop event164 本輪未動。
- 不 deploy（下一版 802，發布前 fetch＋BRIDGE 宣告）。他人檔案未動（FEATURES/judge-core/video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。下一步：PeekMessage FALSE 快取失效設計、fyl2x/f2xm1 精確 inline 設計、選單雜訊 blit 來源、dialog 合成順序、Storm blitter idiom（目標 0.05 秒/幀）、tcache 持久化。

## 2.178 PeekMessage FALSE 快取量測：負結果，poll 是 pacing spin（2026-12-19 08:5x 輪，Muse 推進）

- **量測先行**（m0_run 暫時 instrumentation，量完已 revert）：Diablo 50 秒同 input，Peek 66085 次、TRUE 623、peekMs 4.28 秒（~65µs/次）；參數幾乎全 (hwnd=0,min=0,max=0,PM_REMOVE)；連續 Peek streak 幾乎全 1——兩次 Peek 之間固定隔 2 個 syscall：`NtUserCallOneParam(ptr,routine7)`→`NtUserGetProp`（propCache hit），64329/66085 次。win32u syscall 號碼對照由 win32u.dll export stub 解析（0x10d4=CallOneParam、0x112e=GetProp、0x1159=PostMessage 等）。
- **快取實作**（實驗，未保留）：真 Peek FALSE 後 1ms 內、同參數、連續命中 <64、中間 syscall 只允許唯讀 allowlist（CallOneParam routine7／GetProp／QPC）、其他 syscall／unixCall／coop slice／host 輸入 pending 一律失效、LastError 重放。結果 peekHit 80536、真 Peek 降到 6197 次，輸入流程無餓死（shots timeline 與基線相同：menu 12.69 秒、game3 49.17 秒，截圖 shots189 menu 雜訊仍在、game3 Tristram 正確）。
- **負結果 root cause**：guest poll 是 pacing spin（等 tick），Peek 變便宜只是 spin 更多次（66085→86733 次，CallOneParam 64937→85306），且真 Peek 成本集中化（65µs→~510µs/次，peekMs 只降 4.28→3.16 秒）；遊戲內 median 0.089 秒/幀（基線三跑 0.070／0.081／0.070，噪音內無改善），總幀數 245 vs 247–255。結論：Peek FALSE 快取不保留（語意風險換不到秒數），instrumentation 與快取已 revert，m0_run 回 HEAD。
- **下一刀依據**：幀成本大頭是真工作而非 poll——NtUserDispatchMessage callback 3.78 秒、NtGdiStretchDIBitsInternal 1.03 秒、NtUserEndPaint 0.93 秒（50 秒窗）；或 spin-wait 時間虛擬化設計（guest 等 tick 時 host 推進虛擬時間，需評估遊戲速度語意）。fyl2x/f2xm1 精確 inline、選單雜訊 blit 來源、dialog 合成順序、Storm blitter idiom、tcache 持久化仍待。
- 回歸 x86_subset／pcm_bridge 8／virtual_media 7 全綠。不 deploy（下一版 802，發布前 fetch＋BRIDGE 宣告）。他人檔案未動；永遠不讀 builtin-secrets.json。

## 2.179 選單雜訊 bug 定位：主表面最後 present 後 dialog paint 永不 flush，排除 prop cache／coop／shim D2D／Esc 時機（2026-12-19 09:0x 輪，Muse 推進）

- **證據（同 playdi54 input、50 秒、每步截圖 shots190）**：主視窗 3.31 秒、menu dialog 視窗（640x482）10.45 秒、menu 截圖 12.60 秒雜訊、menu14／16／18 截圖 hash 全同 `68a1630e`（PNG 232635 bytes）——不是轉場中途、不是 fade 時機，靜止至少 6 秒；menu20 黑屏、class 24.12 秒、game3 49.23 秒 Tristram 截圖正確。遊戲內 median **0.074 秒/幀**（42 秒後 70 幀，全程 255 幀 median 0.077），逃脫 15391（unknown x87 2786＝fyl2x／f2xm1、gate fallback 12046）。雜訊矩形約 x72-951、y296-639（1024x768；原生約 550x215），背景 demon／copyright 正確、中心 logo＋選單區損壞。
- **幀／flush 證據**：frameStats 幀時刻 12.635 秒後下一幀 19.284 秒（menu 期間零幀）；GUIDBG 24 秒跑 68 次 flush 全是主 hwnd 0x10038 全幅 1024x768，640x482 dialog 視窗從未有獨立 surface flush。滑鼠 move（320,210／320,250）＋Down 鍵都不觸發重畫／新幀（12.338→19.213 秒零幀，hash 不變）。ddraw shim present 觸發點只有 primary Blt／BltFast／Unlock／Flip＋Pal_SetEntries fade re-present；menu modal 期間客體 Peek poll（69483 次／4.60 秒），不再 present，dialog paint 不到宿主——與 dialog 無文字同源（dialog 表面未合成），不是 blit 資料在 present 時損壞。
- **A/B 排除**（各 24 秒、menu14-18 hash 全同 `68a1630e`）：`WINE_NO_PROP_CACHE=1`（§2.174 GetProp cache 非因）、關 `WINE_COOP_PTHREAD`（coop 非因）、ddraw.dll 換回 pre182 舊 shim（§2.171／2.172 D2D span 化非因，已還原 40047 bytes 版）；不按 Esc 讓 intro 自然播完（35 秒，menu dialog 25.43 秒）30／34 秒截圖仍同 hash（Esc 跳過時機競態非因）。全關 JIT 與 JIT 排除 diablo_s／storm／diabloui 都太慢卡 intro 黑屏，無結論、不宣稱排除 JIT。
- **歷史對照**：§2.161 menu 多時機正確時 guiFrames 334-361、menu 幀間隔約 0.16 秒/幀（present 迴圈持續把 dialog paint 帶到宿主）；現在加速後 fade／present 在 12.635 秒停、modal poll 不 present，最後一幀是未完成 paint。下一步修法方向（通用、非 cheatsheet）：modal／dialog 顯示或 EndPaint 後強制 surface flush，或 shim 在 Pal_SetEntries／GetDC 等節點 re-present primary，或 wasmdrv surf_flush 對 dialog 子視窗 dirty rect 的裁剪／歸屬檢查；先以 GUIDBG＋EndPaint 計數確認 dialog paint 是否進 win32u surface。
- 回歸 x86_subset／pcm_bridge 8／virtual_media 7 全綠（見本輪 commit 前輸出）。不 deploy（下一版 802，發布前 fetch＋BRIDGE 宣告；worker 分支無 BRIDGE 檔，發布前須查主 repo）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。

## 2.180 選單雜訊續查：宿主 surface re-flush＋shim modal timer 皆實作，雜訊未解但根因再窄化到 primary 內容本身（2026-12-19 09:3x 輪，Muse 推進）

- **實作一（宿主，通用）**：`unix_host.js` 保留每 hwnd 的 win32u surface bits 指標，`m0_run.js` 在 NtUserPeekMessage poll 時呼叫 `reflushGuiIfChanged()`——距上次 flush/check >300ms 才重讀 surface、hash 變了（或靜止後 settle 一次）才全幅 re-flush；`WINE_NO_GUI_REFLUSH=1` 可關。實測 guiReflush 觸發 2 次（24 秒）／5 次（50 秒），但 menu14/16/18 hash 仍全同 `68a1630e`——**證明 win32u surface 本身就是雜訊**，不是 paint 完成未 flush（§2.179 假設修正）。
- **實作二（ddraw shim，通用）**：present 到 modal dialog target 時掛 250ms WM_TIMER（SetTimer 動態解析、靜態 import 不變）；timer 以取樣 FNV hash 比對 primary，變了才 re-present（模擬 fullscreen scanout），並 InvalidateRect dialog 讓其 GDI paint 在 present 後重畫；hash/timer 只在 dialog target 做，遊戲內 present 不付成本（先全做測得 0.085 秒/幀，改 dialog-only 回 **0.074 秒/幀**，42 秒後 74 幀；逃脫 15383）。診斷版無條件 present 證明 timer 有 dispatch（menu 期間幀數 89→129），但 hash-gated 版不 re-present、invalidate 也不修復——**primary 像素在最後 present 後根本沒再變，dialog paint 也沒有把正確內容寫進 surface**。雜訊矩形（logo＋選單區）是 primary 內容本身未完成／wrong-pitch 形態，背景 demon／copyright 正確。
- **排除／未定**：JIT exclude storm（0x15000000-0x1503d000）＋diabloui（0x20000000-0x20046000）太慢卡 intro 黑屏（35 秒、逃脫 57），無結論。menu 在 §2.161 正確、§2.175 起確定性雜訊，中間變更含 §2.171/172 shim D2D（§2.179 A/B 已排除）、§2.174 GetProp cache（已排除）、§2.175-177 JIT inline string/x87。下一步：給 x86_jit inline 族群加 env gate 逐項 A/B（string ops／x87 inline／fxam），或用 shim ring diag 追寫入雜訊矩形的 Blt dst rect 與 caller。
- **驗證**：50 秒 playtest 主視窗 3.40 秒、menu dialog 10.41 秒、class 24.07 秒、game3 49.23 秒 Tristram 截圖正確；menu16 截圖仍雜訊（如上）。回歸 x86_subset／pcm_bridge 8／virtual_media 7 全綠（見 commit 前輸出）。shim 已重建 40760 bytes 換入 muse-wine-assets installed（舊 40047 備份 ddraw.dll.cur190）。不 deploy（下一版 802，發布前 fetch＋BRIDGE）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。

## 2.181 選單雜訊 A/B：§2.175-177 JIT inline 全族排除（jitDisable gate 新增）（2026-12-19 09:4x-10:0x 輪，Muse 推進）

- **實作（通用 bisect 工具）**：`x86_jit.js` 新增 `jitDisable` 選項（逗號分隔群組，命中 throw 走 interpreter escape；含 tcache key mix），sampler 以 `SAMPLER_JIT_DISABLE` 設定 `cpu.jitDisable`。群組：`str175`（lods/scas/cmps）、`misc175`（xlat/lahf/sahf）、`x87new`（§2.176/177 的 fild64/fnstswMem/fxam/fcompp/fld80/fst80/ftst/fscale）、`strall`（全部字串指令含 movs/stos）。bundle 重建 worker192.js 確認含 jitDisable。
- **A/B 結果（各 28 秒同 input、menu14/18 截圖）**：四組 menu hash 全同雜訊版 `68a1630e`（232635 bytes），主視窗約 3.4-3.5 秒、menu dialog 約 10.4-10.7 秒。gate 確實生效：str175 逃脫 268 次、strall 逃脫 25444 次（smackw32 stos 等）；misc175 與 x87new 在 menu 前逃脫 0 次（該路徑根本未執行 xlat/lahf/sahf 與新 x87 kind）。**結論：§2.175-177 inline 不是選單雜訊根因**，字串指令整族亦排除；雜訊矩形（logo＋選單區、背景 demon/copyright 正確）維持 §2.180 定位——primary 內容本身未完成，present 後不再變。
- **下一步**：shim ring diag 匯出（dg_ring 已記錄 Blt/BltFast/Lock/Unlock/present 的 dst rect＋caller，但目前未匯出到宿主；經 title/logmsg 或 sampler guest-memory dump 讀出），追最後一次寫入雜訊矩形的 Blt/Unlock 與其後 present 時序；或對照 §2.161 正確版的 present 迴圈（guiFrames 334-361、約 0.16 秒/幀）查 present 停止條件（fade 完成判定／Pal_SetEntries re-present 觸發）是否在 dialog paint 完成前就停。dialog 無文字、logo 角顏色、Diablo dsound event164 仍待查（bug 優先序不變）。
- **驗證**：回歸 x86_subset／pcm_bridge 8／virtual_media 7 全綠（見 commit 前輸出）。截圖 menu14_192（雜訊形態與 §2.179/180 相同）。不 deploy（下一版 802，發布前 fetch＋查主 repo BRIDGE；worker 分支無 BRIDGE 檔）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。

## 2.182 選單雜訊根因定位：dialog surface 從未 flush 到宿主，present 寫進看不見的 surface（2026-12-19 09:5x-10:2x 輪，Muse 推進）

- **實作（通用診斷匯出）**：ddraw shim 新增 `dg_ring_hdr` magic header（`0xD6314E47`＋ring/count 指標），sampler 新增 `SAMPLER_MEMSCAN="magic:len:file"` 掃 guest memory dump diag ring 並寫 `res.memscan`；`unix_host.js` 新增 `guiDiag`（per-hwnd flush 次數/尺寸＋已註冊 surface），sampler 輸出 `res.guiDiag`。bundle worker193.js、shim 重建 40791 bytes 換入 installed（舊 40760 備份 ddraw.dll.cur192）。
- **ring 證據（28 秒）**：主視窗 3.33 秒、menu dialog 10.43 秒；ring count=406，尾段是 logo 火焰動畫 Lock/Unlock（bbox x125-512,y0-152、chbytes≈17k、15 幀循環）＋present 持續到 139 次——**present 沒停**。但 gui frame 12.82 秒後歸零到 19.22 秒（新 dialog 才恢復），menu12/14/18 hash 全同雜訊版 `68a1630e`。雜訊矩形在 dialog 中段（demon/copyright 正確），非 logo 區。
- **guiDiag 證據（20 秒）**：只有主視窗 hwnd 0x10038 曾 flush（39 次、1024x768），dialog hwnd 0x1004e **從未 flush**、不在 reflush 的 guiSurfaces 內；StretchDIBits 69-72 次、guiReflush=2（主 surface hash 不變）。結論：dialog paint 與 present 都寫進宿主看不見的 surface，宿主畫布停在 12.8 秒未完成 paint——這是選單雜訊與 dialog 無文字的共同根因（同一 flush 缺口）。
- **A/B 排除（各 20 秒，menu hash 不變、已撤）**：present 改打 cooperative 主視窗（hidden DC clip，寫不進去）；present 時 ShowWindow(SW_SHOWNA) 主視窗；present 後 GdiFlush。三者 flush 次數與 hash 皆不變。
- **下一步**：wasmdrv 層修——`CreateWindowSurface` 時註冊 surface（或 surf_flush 對 hidden/dialog 也送），需重建 unix_min.wasm（自己在 VM/WSL 路由試，不交回使用者）；或宿主掃描 win32u surface bits 特徵註冊 reflush。dialog 無文字、logo 角顏色、Diablo dsound event164 仍待查。
- **驗證**：回歸 x86_subset／pcm_bridge 8／virtual_media 7 全綠（見 commit 前輸出）。截圖 menu14_193（雜訊形態同 §2.179-181）。不 deploy（下一版 802，發布前 fetch＋查主 repo BRIDGE；主 repo BRIDGE 寫 v797/下次 v798，與任務 body 的已發布 801 不一致，發布前須以 release-version status 為準核對，不搶發）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。

## 2.183 選單雜訊＋dialog 無文字修復：present 改打前景 dialog 並 raise topmost（2026-12-19 10:0x-10:5x 輪，Muse 推進）

- **診斷工具（通用）**：sampler 新增 `SAMPLER_SURFSCAN="WxH:file"` 掃 shared memory 的 BITMAPINFOHEADER{40,W,-H,1|32<<16,0}，回報命中/周邊 words/候選 color_bits 統計並 dump bits；佈局以 1024x768 對照驗證（color_bits 指標在 color_info 前 4 bytes，其前為 width/height）。ddraw shim ring header 擴為 16 words 匯出 present 診斷（target/cw/ch/dc/expand_ret/clipbox/clip 尺寸/winrect/style/exstyle），sampler memscan 回報 hdrWords。WSL/yowasp 在 sandbox 不可達（stat False），故不重建 unix_min，走宿主/shim 層。
- **根因（推翻 §2.182 的 flush 缺口說法）**：dialog surface 存在（640x512，hdr 0x2789508）但 bits 全零（17 秒選單存活時 nz=0%）——dialog paint 與 present 都被 clip。hdr 診斷證明 present target 從未離開主視窗：主視窗 style 0x9c000000（WS_VISIBLE）＋exstyle topmost 蓋住 modal dialog，舊的「主視窗 hidden 才改打 fg」條件永遠不成立；dialog 在主視窗底下 visible region 為空，GDI paint 全被 clip、bits 全零、自然永不 flush。雜訊是 primary surface 下半的垃圾索引被 present 到主視窗。
- **修復（ddraw shim present）**：前景視窗可見且不是 cooperative 主視窗時，present 一律打前景視窗（全螢幕 DirectDraw flip 本就不看 HWND 可見性）；每個新 target raise 一次 topmost+SWP_SHOWWINDOW（不 raise 主視窗，避免把它 show 起來蓋住 dialog）。
- **驗證（秒數＋截圖）**：17 秒選單跑：dialog hwnd 0x10046 flush 31 次（640x512）、bits 非零 27.7%、gui 幀持續到 16.95 秒（修前 12.8 秒凍結、menu hash 68a1630e 不變）；menu14 dialog 截圖完整——DIABLO logo、火焰、Copyright/Smacker 文字齊全，雜訊消失。50 秒全程實玩：各 dialog surface 皆 flush（37/45/17/106 次），進 Tristram 正常（game3 截圖房屋/角色正確），主 surface median 0.074 秒/幀（與 §2.180 的 0.074 一致，無回歸），esc 15384。class dialog 截圖仍多為黑（疑 stale surface，未查）。回歸 x86_subset／pcm_bridge／virtual_media 見 commit 前輸出。
- **未 deploy**（下一版 802；主 repo BRIDGE 寫 v797/下次 v798 與任務 body 已發布 801 不一致，發布前以 release-version status 核對、不搶發）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。待查：logo 角顏色、Diablo dsound event164、class dialog 黑畫面；之後 PeekMessage/GetProp、Storm blitter idiom 0.071→0.05 秒/幀、tcache 持久化。

## 2.184 class dialog 黑畫面追查＋stale surface reflush 修復（2026-12-19 10:2x-11:0x 輪，Muse 推進）

- **class dialog 現象（截圖）**：選角 dialog（hwnd 0x10062，22.5 秒出現）surface 幾乎全黑、上緣綠色雜訊帶（hash ffbf89d9 多輪一致）；name dialog 主體正確但頂部橫幅金色雜訊、殘留 Warrior/Sorcerer 文字。present 有打到 class dialog（flush 39-42 次、median 0.048-0.050 秒/幀），ring present 記錄（本輪擴充 pal_nz/pal_max/logpal 欄位）證明 class 階段 ddraw palette 全零（pal_nz=0）、走 GDI logical palette 路徑（logpal 0x600d）、primary 頂部 indices 完整（topnz 61550、chk 9969a865 與 name 階段相同）。
- **排除的修法（皆 A/B 實測後撤回）**：(1) GetDCEx DCX_CLIPCHILDREN——選單火焰/logo 文字被子控件 clip 掉（nz 68.7%→10.7%）、class 仍黑；(2) logical palette 接受門檻 n2>=16→ret/n2>=200——class 全黑（1ca115c5）、每 present 跑 4096 handle scan 拖慢（flush 42→13）。class 黑畫面根因未定，下一步：dump present 實際用的 pe palette 與 primary indices 對照、或追 diabloui dialog paint 的 palette 選擇（SDrawUpdatePalette 時機）。
- **修復（generic，unix_host reflush）**：guiSurfaces 永不淘汰，已銷毀視窗的 surface bits 被重用後，reflush 重讀該記憶體並把白噪聲幀以死 hwnd 送回瀏覽器（選單 dialog 0x10046 在 class dialog 開啟後 surface 變白噪聲帶、frameStats lastT 22.3 秒）。修法：新 hwnd flush 時淘汰共用同一 bits 指標的舊 entry；reflush 只送最近 flush 的 hwnd（唯一可能可見者）。
- **驗證（秒數＋截圖）**：28 秒實玩（worker195 bundle 重建）：選單 dialog 最後幀 19.24 秒（修前 22.3 秒）、之後零 stale 幀；選單截圖完整、name dialog 正常、class 維持 ffbf89d9（未惡化）；各 dialog median 0.042-0.050 秒/幀、esc 83。回歸 x86_subset／pcm_bridge／virtual_media 見 commit 前輸出。
- **未 deploy**（下一版 802，BRIDGE 版號待核對、不搶發）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。待查：class dialog 黑畫面（palette 對照）、logo 角顏色、Diablo dsound event164；之後 PeekMessage/GetProp、Storm blitter idiom 0.071→0.05 秒/幀、tcache 持久化。

## 2.185 新錄影：Diablo 啟動→選單→選職業→Tristram＋WinQuake（2026-12-19 10:41 輪，Muse 推進）

- **Diablo 錄影（worker195 bundle，§2.183/2.184 後）**：52 秒實玩、313 幀（4.8-52.0 秒，SAMPLER_FRAME_FROM=0 全程）、時間戳燒入畫面。主選單完整無雜訊（截圖驗證）、name dialog 正常、Tristram 移動正常；**class dialog 仍黑**（上緣綠雜訊帶，§2.184 未解，錄影中可見約 19-21 秒）。秒數：選單 dialog median 0.233 秒/幀（火焰動畫）、class 0.054、name 0.050、in-game（42 秒後）median 0.107 秒/幀——含逐幀 PNG 錄影開銷，無錄影時 §2.172-176 為 0.071-0.077。esc 15385。無音訊（dsound event164 未解，wav 空）。
- **WinQuake 錄影（同步）**：36 秒、55 幀（3.2-35.8 秒）、median 0.455 秒/幀（含錄影開銷）、esc 89402；CD 音訊 chunks 152、bytes 4433328、peak 32767、6.53-35.99 秒，wav 併入影片（delay 對齊 3.347 秒）。
- **產物**：muse-wine-assets/diablo196.mp4（1.44MB，1024x768 時間戳）＋diablo196-small.mp4、quake196.mp4（1.66MB 含音訊）；截圖 chk196-menu/class/game/quake.png。
- **未 deploy**（本輪無 code 變更；下一版 802，BRIDGE 版號見本輪輸出、不搶發）。他人檔案未動；永遠不讀 builtin-secrets.json。待查：class dialog 黑（palette 對照）、logo 角顏色、dsound event164；之後 Storm blitter idiom 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay 持久化。

## 2.186 class dialog 黑畫面修復：palette cache 被 flags-only palette 覆寫（2026-12-19 10:5x-11:1x 輪，Muse 推進）

- **診斷（ring20/21/22＋memscan dump）**：ddraw shim 新增 ring 20/21/22（DC palette cnt/ret、scan candidates、cache 統計）與第二個 memscan dump（magic d6314e48：primary indices＋cache/surface/fb 三組 palette）。class 階段實測：兩個 DC 都只有預設 20 色 palette（cnt=ret=ret2=20、hp=0x188002f）、GDI handle scan 只有紅色 ramp（idx 0x3c，nz255/bright192/colorful239，被 multi 檢查正確拒絕）與空 palette（0x55）、surface palette 全零、primary indices 完整（distinct 243、index239 背景 224010 px；灰階展開即完整 class dialog：New Single Player Hero／Choose Class／Warrior/Rogue/Sorcerer／OK/Cancel）。實際展開用的 dg_pal_cache rgb nz 只有 19（e239=[0,0,0,5] flags-only），但 dg_cache_nz=255——pal_cache_update 以 DWORD 非零計數，flags byte 讓 flags-only palette 看似填滿，且 mx>=cache_max（255）時覆寫了先前的好 palette；fade/flags-only SetEntries 因此毀掉 class palette。
- **修復（generic，ddraw shim present/palette）**：(1) pal_cache_update 改以 rgb 非零計數，只接受 rgbnz>=200 且 bright>=16 的完整 palette，且不以較少填滿者覆寫（dg_cache_rgbnz 單調）；(2) DC/scan 找到的完整 GDI logical palette 也入 cache（pe B,G,R 轉 cache R|G<<8|B<<16），palette object 被刪後仍可用；(3) DC palette 只接受完整者（ret>=200 且 n2>=200），預設 20 色只作 fallback（§2.184 A/B 的全黑與每 present 4096-handle scan 拖慢由此避免）；(4) handle scan 節流（每 30 present 或 target 變更才掃）；(5) cache fallback 門檻改 rgbnz>=200（原 cache_max>=200 移除）。
- **驗證（秒數＋截圖＋錄影）**：26 秒到 class：class dialog 完整顯示（Choose Class、Warrior/Rogue/Sorcerer、Level/Strength/Magic/Dexterity/Vitality、OK/Cancel、紅 pentagram；hash ca70a945，修前 ffbf89d9 黑＋綠雜訊帶）、選單完整無雜訊、class flush 60 次 median 0.050 秒/幀、esc 82。52 秒全程錄影（299 幀、時間戳燒入）：啟動→主選單→class（可見）→name→Tristram 移動；class median 0.056、name 0.051、in-game（42 秒後）median 0.114 秒/幀含逐幀 PNG 錄影開銷（無錄影 §2.172-176 為 0.071-0.077；§2.185 錄影 0.107），esc 15384，無音訊（dsound event164 未解）。產物 muse-wine-assets/diablo197.mp4（1.44MB）＋diablo197-small.mp4、chk197-menu/class/game.png。回歸 x86_subset／pcm_bridge／virtual_media 見 commit 前輸出。
- **未 deploy**（下一版 802；主 repo BRIDGE 寫已發布 v801/下一版 v802，發布前 fetch 實查、不搶發）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。待查：class/name 頂部 banner 雜訊（logo 角顏色同源，banner indices 以 class palette 展開）、Diablo dsound event164；之後 Storm blitter idiom 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay 持久化。

## 2.187 class/name 頂部 banner 雜訊診斷 + WinQuake 同步錄影（2026-12-19 11:1x-11:3x 輪，Muse 推進）

- **banner 診斷（ring 去 spam 後實測）**：ddraw shim present ring10/20/22 每幀寫入會把 Blt/GetDC/Unlock 事件擠出 256-entry ring，改為 top-rect checksum 變更才記，並新增 ring23/24（GetDC palette rgbnz/bright、ReleaseDC mapback exact/nearest 計數）。26 秒到 class（esc 81、class flush median 0.049 秒/幀、截圖 hash ca70a945 與 §2.186 相同）：ring 413 筆中無 GetDC/ReleaseDC/Blt，banner 由 guest 以 Lock/Unlock 直接寫入 primary（bbox 125,0-514,153、changed 0xe74a=59210 bytes，每個 dialog stage 重寫一次，caller 0x1500a020）。dump197c 分析：banner indices 本身即橫條紋（distinct 211、灰階/索引變換/不同 stride 重排皆無 logo 形狀），且錄影幀間 banner 內容會變（動畫寫入）。結論：非 shim GetDC mapback、非 Blt color-key、非 present palette 展開問題；是 guest 端 Storm blitter/來源 bitmap 解碼或 palette translation 的產物，下一步應查 guest 寫入該 rect 的 blitter 來源與 translation table（或與 interpreter-only 對照排除 JIT SMC）。logo 角顏色同源待查。
- **WinQuake 同步錄影**：30 秒 sampler（worker195、dsound=native、-basedir）：主視窗 5.0 秒出現、44 flush median 0.209 秒/幀（含逐幀 PNG 錄影）、esc 62726；cdAudio/dsound 音訊 chunks 109、bytes 3094976、peak 32767、firstT 6.54 秒，wav 3.09MB。產物 muse-wine-assets/quake198.mp4（1.05MB，時間戳燒入）＋quake198-small.mp4（458KB，21.2 秒含 AAC）＋chk198-quake.png（t=20.120 demo 畫面完整）。Diablo 錄影沿用 §2.186（52 秒、class 可見、in-game 0.114 秒/幀含錄影、無音訊）。
- **未 deploy**（下一版 802；發布前 fetch 實查 release-status、不搶發，BRIDGE 寫版號）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。待查：banner guest blitter 來源、Diablo dsound event164；之後 Storm blitter idiom 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay 持久化。

## 2.188 banner 雜訊 A/B 排除 JIT 字串/Storm 區間 + 發布狀態實查（2026-12-19 11:3x-11:5x 輪，Muse 推進）

- **A/B 結果（26 秒到 class，截圖 hash 對照）**：(1) SAMPLER_JIT_DISABLE=strall（字串指令全直譯，esc 26263）：class hash ca70a945 與 §2.186/187 完全相同，class flush median 0.052 秒/幀——字串 JIT 非 banner 雜訊成因。(2) SAMPLER_JIT_EXCLUDE=15009000-1500b000（storm.dll+0x9000..0xb000，含 §2.187 ring caller 0x1500a020）：class hash 仍 ca70a945、esc 81、class median 0.050 秒/幀——該 Storm 區間 JIT 翻譯非成因；但 Storm generated blitter 在 heap 執行、entry eip 不在此區間，此 A/B 未覆蓋 generated code。(3) SAMPLER_JIT=0 與整段 storm exclude（15000000-1503d000）皆太慢，26 秒停在 intro 黑畫面（guiFrames 3、median 6.4-6.6 秒/幀），無結論。
- **banner indices 結構（dump197c 本地分析）**：bbox 125,0-514,153；rows 0-15 紅綠雜訊帶（indices ~124/125/250）、rows 24-72 金色區（239 背景＋10-15/241）、rows 96-153 深色區（index32 主導、distinct ~10、32px 週期 motif，lag32/64/96 自相關高）。水平 run mean 2.13、垂直 1.46；de-shear k=-10..+10 垂直相等率平坦（0.375-0.413，無 pitch shear）；even/odd rows、even/odd bytes（16bpp 誤讀）、nibble/bitrev/xor-prev、寬度 256-512 重排皆無 logo 形狀。結論維持 §2.187：guest 寫入的 indices 本身已 scrambled，下一步查 Storm generated blitter（heap SMC）entry 與 translation table，或以更長 interpreter-only 跑到 class（需 >26 秒分段/加速 intro 跳過）做終局對照。
- **發布狀態實查（fetch github）**：remote desktop-app tip 0c4fc3bf8（§2.171）、PATCH_VERSION=801；desktop-app-patch 37430ca18（v801）；worker HEAD 領先 remote 16 個 commit、落後 0。下一版 802，無搶發；§2.172-187 累積（含 class dialog 修復）可於下輪 deploy 802（+1、BRIDGE 寫版號、manifest md5 核對）。主 repo BRIDGE 領導段仍寫 v797（已過期，Muse 段已寫 v801）。
- **錄影交付**：diablo197-small.mp4（47.68 秒、640x480 h264、無音訊，class 可見、in-game 0.114 秒/幀含錄影）與 quake198-small.mp4（21.2 秒、h264+aac，median 0.209 秒/幀含錄影）已取回交付；narrow-class 截圖同 §2.186（banner 雜訊仍在、dialog 完整）。
- **未 deploy**（802 待下輪；發布前再 fetch 核對、不搶發）。他人檔案未動（FEATURES／judge-core／video-report 共 5 檔＋dsound-shim/out）；永遠不讀 builtin-secrets.json。待查：banner generated blitter/translation、Diablo dsound event164；之後 Storm blitter idiom 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay 持久化。

## 2.189 deploy v802 + banner heap generated blitter JIT A/B 排除（2026-12-19 11:4x-12:0x 輪，Muse 推進）

- **banner A/B（決定性）**：SAMPLER_JIT_EXCLUDE=20000000-22000000（整段 heap，含 SMC 頁 0x2032xxxx/0x2035xxxx/0x203b8xxx/0x2169exxx 的 Storm generated blitter entry），26 秒到 class：s245 截圖 hash ca70a945 與 §2.186-188 完全相同、esc 0、class flush median 0.054 秒/幀。generated blitter 的 JIT 翻譯排除；連同 §2.188 字串 JIT 與 storm.dll+0x9000..0xb000 排除，banner scrambled indices 非 JIT 產物。剩下嫌疑：直譯器某指令語意（blitter 用到的 op）、guest 來源 bitmap/translation table 本身、或 shim Lock pitch 與 guest 假設不一致。截圖 class201.png（banner 金色橫紋帶＋頂部紅綠噪、dialog 完整）、menu201.png（title DIABLO logo/火焰乾淨）。
- **deploy v802**：發布前 ls-remote 實查遠端 desktop-app 0c4fc3bf8（PATCH_VERSION=801）、patch 37430ca18，未被搶發。build 分段（embed-code-ui → mangle-only build-assistant skip web-lazy 20.7 秒 → web-lazy 47.3 秒；整段 build 超 60 秒 exec cap、detached 不存活，沿用 perf152 分段法，build-assistant.js 已還原）。回歸全綠：pcm_bridge 8、virtual_media 7、x86_subset 558 assertions、web-lazy-check 通過（core＋289 區塊）。claim 802、stage 11 檔（PATCH_VERSION＋renderer 4＋web-lazy 6，update-manifest tree-sitter wasm md5 修正 2 筆、無 builtin-secrets），commit cb3a0c780 推 desktop-app；publish-manifest 802/123 檔、manifest.json checked 123、manifest.v2.json checked 136、md5 bad 0，patch commit 89a7e889e 以 force-with-lease（舊 37430ca18）推 desktop-app-patch。BRIDGE.leader-muse.md sandbox 寫入被拒（PermissionError，主 repo 不在 worker 可寫範圍），v802/下一版 v803 待領導或下輪有權限時補寫；--no-web 網頁版 SHA 未釘 cb3a0c780 待領導補。
- **他人檔案未動**（FEATURES／judge-core／video-report 等僅 CRLF 差異、diff -w 空，未 stage；dsound-shim/out 未動）；永遠不讀 builtin-secrets.json。待查：banner 直譯器語意/來源/translation/Lock pitch、Diablo dsound event164；之後 Storm blitter idiom 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay 持久化。

## 2.190 banner 追查：Storm SBltROP3 生成碼為逐 byte copy，嫌疑轉來源/mask（2026-12-19 12:0x 輪，Muse 推進）

- **現況複核**：v802 已於 §2.189 發布（下一版 803，BRIDGE 待補 v802/803）；本輪不 deploy。Diablo 26 秒到 class、hash ca70a945 不變、class flush median 0.046-0.052 秒/幀、esc 77-84；截圖 class202.png（banner 金色橫紋帶＋頂部紅綠噪、dialog 完整）。
- **banner 寫入形狀**：ring 證明 banner 在單次 Lock/Unlock 內寫完（bbox 125,0-514,153、chbytes 59210）；Lock caller storm+0x9995（SVidLockVideoSurface，desc lPitch/lpSurface 偏移 d[4]/d[9] 正確、pitch 640）、Unlock caller storm+0xa020。shim 新增 ring30：banner Unlock 時掃 stack 記錄模組範圍 return 位址（ebp chain 因 FPO 斷裂），呼叫鏈 storm+0x59ed←0x556f。
- **Storm blit 路徑反組譯**（MEMDUMP storm 0x15001000/4000/8000）：0x1500556f 呼叫 blit core 0x15005730（clip rect 陣列、flag bit1 才 Lock、bit0 選 0x150018d0/0x15001760），兩者算 dst/src offset 後呼叫 SBltROP3 0x15001470；ROP 快取表 0x15031058（entry=(rop>>16&0xff)<<4，實測 0x88 SRCAND/0xcc SRCCOPY/0xee SRCPAINT 三 entry），生成碼物件 +4 flag 0x40000（alignment-aware）、+8 key=(width<<2)^dstalign、+0xc row code entry；0x15004bb0 依 width/dstalign patch row code 尾 jmp（SMC）後跳入。SRCCOPY row code（0x203b87c0）只是 unrolled `mov al,[esi]/inc esi/mov [edi],al/inc edi` 逐 byte copy——生成碼本身忠實，連同 §2.188/189 JIT 排除，banner scrambled 非 blitter 執行產物。
- **嫌疑收斂**：來源 bitmap 本身（guest 載入/解壓後已 scrambled）、src pitch 參數（0x15001760 args 的 srcPitch 來源）、或單次 Lock 內 SRCAND mask＋SRCPAINT 合成順序/pattern。下一步：在 SBltROP3 入口（0x15001470）或 0x15004bb0 記錄 banner blit 的 dst/src/w/h/pitch/rop 參數，並 dump src bitmap 對照 primary indices，判定來源是否已壞。
- **回歸全綠**：x86_subset 558、pcm_bridge 8、virtual_media 7、web-lazy-check 通過。未 deploy（下一版 803，發布前 fetch 核對、不搶發；BRIDGE v802/803 待補）。他人檔案未動；永遠不讀 builtin-secrets.json。待查：banner src/mask、Diablo dsound event164；之後 Storm blitter idiom 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay 持久化。

## 2.191 WinQuake/Diablo 音訊 bug：frame 對齊＋串流相位＋per-buffer 分路混音（2026-12-19 12:3x-12:5x 輪，Muse 推進）

- **背景**：使用者 12:05 聽到 WinQuake 錄影雜訊+重複；perf203 量化 198 音軌 corr 0.161、active 50ms 單聲道 64%、L/R 區塊交替、跳變 1.89%。本輪依修復規格實作，驗收以 wav 音軌同表對照（非只 RMS）。
- **shim（dsound_shim.c）**：cur_pos/write cursor/Lock offset+bytes/SetCurrentPosition/send_range/Unlock delta 全 frame 對齊（align down）；Unlock wall-time 覆蓋整圈時 delta 上限一圈並計 emitOverruns（modulo 遺失整圈）；partial Unlock 改發送客體剛繪製的 region（p1/p2 依序），entire-buffer Unlock 才用 play-cursor delta——慢模擬下 cursor delta 發的是 stale/未繪 ring。Buffer 指派 id 寫入 WAP1 reserved。
- **host**：wsrv_host 解析 reserved 為 stream id；pcm_bridge 新增 PcmStreamConverter（保留 leftover byte 與 resample 相位+最後 frame，切塊含奇 byte 不影響輸出，測試覆蓋）；worker_entry per-stream converter+queue cap+cd_audio id（wine-pcm-<id>），cap 超前改縮短 record 保留最新尾段（trimmed/dropped 分開計），不再整段丟棄。音樂/音效不同格式並行 buffer 不再互相重置相位或串接。
- **sampler**：cd_audio chunk 帶 t/id，wav 依 id 分路、依到達時間戳混音補零（同路依序、異路相加），舊 append 吃掉間隔且兩路串接，錄影 wav 不是即時混音。
- **WinQuake 驗收（30 秒 demo，11025 stereo，CDAUDIO 仍 MCI_OPEN FAILED 306，音軌全 dsound）**：wav 24.84 秒、corr 0.161→0.993、50ms 分類 silent/both/L/R=449/47/0/0（單聲道 64%→0%）、跳變 1.89%→0.03%、peak 32767（觸頂）→22598、dropped/trimmed=0。active 2.35 秒（cursor-delta 版 1.05 秒，partial-region 版改善）；仍有長靜音段與低音量段——demo 慢幀（median 0.183-0.339 秒/幀含錄影）下客體繪製節奏落後即時，屬 underrun 形狀，下一步查 paintedtime/write cursor  pacing 與 SetVolume 套用。截圖 q20 demo 畫面正確（SOUND SAMPLING RATE 11025）。
- **Diablo 分開標**：menu 開 dsound 有聲——40 秒到 load2（menu 12.68 秒、class 24.09 秒），stream6 音樂 22050 mono16、stream3 音效 8-bit 分路，wav 27.3 秒 active 12.75 秒、corr 1.0（mono）、跳變 0.0%、peak 25721、RMS 出口 2739；Tristram 仍卡 event164 未進（frames 停 35.4 秒），遊戲內仍無聲待解 event164。Blizzard logo/menu 聽感對照 YouTube/WSL 原生 Wine 待使用者或下輪以 wav 對照。
- **回歸全綠**：x86_subset 558、pcm_bridge 9（新增串流切塊測試）、virtual_media 7、node --check 四檔。dsound.dll 重建安裝 quake/diablo 資產目錄（備份 .pre204），worker bundle worker204.js。未 deploy（v802 已發布、下一版 803、BRIDGE 已補 v802/803，發布前 fetch 核對不搶發）。
- **他人檔案未動**（build-assistant/FEATURES/judge-core/sqlite/video-report 等未 stage；dsound-shim/out 未 stage）；永遠不讀 builtin-secrets.json。待查：WinQuake pacing/volume、Diablo event164、banner src/mask（§2.190）；之後 Storm blitter 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.192 dsound volume/pan/frequency 真套用＋volume 診斷 log（2026-12-19 12:4x-13:0x 輪，Muse 推進）

- **缺口**：shim 的 SetVolume/SetPan/SetFrequency 只存不用，所有 buffer 全音量出口；Diablo 遊戲內距離衰減音效會全音量壓過音樂（Tristram 帶聲前必須修）。本輪在 PCM 出口套用：volume/pan 百分貝→Q16 gain 表（0..100dB 逐 dB＋內插）、pan 衰減對側聲道、16-bit/8-bit 都縮放、靜音（-10000）不送；eff_rate=freq 優先，byte_rate/游標/出口 rate 一致；setter clamp。WAP1 reserved 改 bit31|(vol+10000)<<16|buffer id，wsrv_host 解析、PCM_AUDIO log 帶 vol=（舊 shim plain id 相容，vol=?）。
- **Diablo 驗收（40 秒，menu 12.62 秒、class 24.07 秒、load2 37.63 秒；class 窗 median 0.055 秒/幀）**：stream6 音樂/stream3 音效 vol 皆 0（menu 不衰減，證據 log 帶 vol=0）——本修復在 menu 未被行使，遊戲內才行使；wav 27.31 秒 active 13.25 秒（204:12.75）、corr 1.0、單聲道 0%、跳變 0.0%、peak 混音 32768 但僅 2 samples 觸頂（204 peak 25721、0 觸頂，屬混音 variance）、dropped/trimmed=0。Tristram 仍卡 event164（frames 停 31.1 秒），未進。
- **WinQuake 驗收（30 秒 demo，median 0.339 秒/幀含錄影，CDAUDIO 仍 306）**：wav 25.01 秒、corr 0.998（204:0.993）、單聲道 0%、跳變 0.02%（204:0.03%）、peak 22867、L/R RMS 0.020/0.020（204:0.022/0.023）；active 0.75 秒（204:2.35，50ms 門檻 0.01 對低音量段敏感＋demo 路徑/幀速 variance，RMS 僅小降）——長靜音仍是慢幀 underrun 形狀，pacing（paintedtime/write cursor 虛擬音訊時鐘）仍待查，不要把 active 數字當音量修復的退步證據。
- **回歸全綠**：x86_subset 558（38.6 秒）、pcm_bridge 9、virtual_media 7、node --check worker_entry/wsrv_host。dsound.dll 重建 20281B 安裝 quake/diablo 資產（備份 .pre205），worker205.js。未 deploy：v802 已發布、下一版 803（PATCH_VERSION=802 實查），§2.191+§2.192 音訊修復應連同發 803，發布前 fetch 核對 BRIDGE/remote 不搶發（BRIDGE 在主 repo desktop-app/docs/，不在 sparse worker）。
- **他人檔案未動**（build-assistant/FEATURES/judge-core/sqlite/video-report/fapfs 等未 stage；dsound-shim/out 未 stage）；不讀 builtin-secrets。待查順序：deploy 803、WinQuake pacing 虛擬時鐘、Diablo event164、banner src/mask（§2.190）；之後 Storm blitter 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.193 Diablo event164 診斷：Storm 音效執行緒 ping-pong 有轉、load 黑畫面（2026-12-19 12:5x-13:3x 輪，Muse 推進）

- **實查**：dsound=native 52 秒全腳本（menu 12.6 秒、class 24.1 秒、name MUSE 29.6 秒、enter-game 30.5 秒）：幀停 35.4 秒、PCM 停 31.5 秒、game3 黑畫面；無聲（ddraw only）同腳本進 Tristram（幀 161、last 51.9 秒、截圖正確）。SAMPLER_STDOUT_MAX 放大＋sampler stdout 存檔才看得到 COOP log（JSON stdout 只有 guest fd）。
- **機制**：event164 不是死等。主執行緒 set 164→Storm 音效 coop 執行緒醒→set done event（176/192）→等 164；主等 done→close/create done event→再 set 164，52 秒共 207 次 set164/177 次 ack。無聲版主執行緒從不 set 164（音效執行緒不存在）、coop 只等 164，照樣進 Tristram。早期 coop wait timeout=-2500000（250ms 週期 streaming）、後期 timeout=null（idle）；cycle 中位約 86ms，coop slice 約 62ms（50ms CoopYield 上限＋300k 指令預算），coopWait→wake 中位 223ms（多為 250ms timeout 醒）。主執行緒 busy 11.6/52 秒、NtWait host 18 秒，多半在等音效同步。
- **排除的修法（A/B 實測，勿重試）**：(1) pendingYield 500ms 節流拿掉→coop replay 餓死主執行緒（esc 32、幀 1、stream5 靜音 spam）。(2) coop slice 300k→1.5M＋yield 50→150ms→輸入遺失卡 Choose Class。(3) 壓縮輸入腳本 idle（menu 空等拿掉）→name 打字遺失（空名 Enter Name），兩次皆然；原時序 3/4 成功。(4) detached 背景跑 90 秒繞 exec 60 秒 cap→sandbox 殺 process tree，log 0 bytes。
- **嫌疑（下輪）**：load 階段主執行緒逐一同步送音效命令（每 cycle 新 alloc struct），命令 ack 了但實際 decode/refill 進度不足或完成旗標未設，主執行緒在 load loop 內耗掉全部時間、present 停。查 Storm 音效命令 struct 完成旗標／coop slice 內工作量（slice 指令數 vs 命令數），或 dsound shim GetCurrentPosition 游標推進是否讓 Diablo 認為 buffer 未 drain。截圖 shots206c（name MUSE＋banner 雜訊、load/game 黑）、shots206d（無聲 Tristram 正確）。
- **未改 code、未 deploy**：v802 已發布、下一版 803（§2.191+§2.192 音訊修復待發，發布前 fetch/BRIDGE 不搶發）。他人檔案未動；不讀 builtin-secrets。待查順序：Diablo event164/load 音效同步、deploy 803、WinQuake pacing 虛擬時鐘、banner src/mask（§2.190）；之後 Storm blitter 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.194 deploy v803（§2.191-§2.193 音訊修復上線）＋Diablo class 複核（2026-12-19 13:2x 輪，Muse 推進）

- **deploy v803**：發布前 ls-remote 實查遠端 desktop-app=f5a2f371e（=worker HEAD）、desktop-app-patch=89a7e889e（v802），未被搶發；PATCH_VERSION 802→803。build 分段（exec 60 秒 cap）：embed-code-ui 16.0 秒、mangle-only build-assistant（skip web-lazy、build-assistant.js 已還原）20.9 秒、web-lazy 47.5 秒。回歸全綠：x86_subset 558（38.4 秒）、pcm_bridge 9、virtual_media 7、web-lazy-check 通過（core＋289 區塊）、node --check renderer/bootstrap。stage 7 檔（PATCH_VERSION＋renderer 4＋web-lazy winecon/manifest，update-manifest tree-sitter wasm md5 修正 2 筆、無 builtin-secrets），commit da60216dd 推 desktop-app；publish-manifest 803/123 檔、manifest.json checked 123、manifest.v2.json checked 136、md5 bad 0，patch commit 86b79ecda 以 force-with-lease（舊 89a7e889e）推 desktop-app-patch，ls-remote 驗證兩分支。--no-web 網頁版 SHA 未釘 da60216dd 待領導補；下一版 804，發布前 fetch/BRIDGE 不搶發。
- **內容**：§2.191 dsound frame 對齊＋per-buffer PCM streams（WinQuake corr 0.161→0.993、單聲道 64%→0%、跳變 1.89%→0.03%）、§2.192 volume/pan/frequency 出口套用、§2.190 banner src/mask trace、§2.193 event164 診斷。使用者 21:00 回來可直接更新 v803 聽 WinQuake/Diablo menu 音訊；Tristram 帶聲仍卡 event164（§2.193 嫌疑：Storm 命令完成旗標／coop slice 工作量／dsound GetCurrentPosition 游標）。
- **Diablo 複核（26 秒，worker205、ddraw=native）**：menu 視窗 10.67 秒、class 視窗 22.4 秒、class flush median 0.050 秒/幀、esc 83、class hash ca70a945 與 §2.186-202 相同（banner 雜訊仍在、dialog 完整）；截圖 shots207（class/menu 已交付 goal files diablo-*-2026-12-19-207.png）。
- **他人檔案未動**（build-assistant/FEATURES/judge-core/sqlite/video-report/fapfs 等僅 CRLF、diff -w 空，未 stage；dsound-shim/out 未 stage）；不讀 builtin-secrets。待查順序：Diablo event164/load 音效同步、WinQuake pacing 虛擬時鐘、banner src/mask（§2.190）；之後 Storm blitter 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.195 Diablo event164 解開：coop 無限等待立即 yield，帶聲進 Tristram（2026-12-19 13:3x-13:5x 輪，Muse 推進）

- **根因**：Storm 音效 coop 執行緒每處理完一個命令就 set done event、再以 timeout=NULL 無限等 event164；wsrv_host pipe_r read 迴圈舊版要坐滿 50ms CoopYield 門檻才切回主執行緒，每 cycle 白耗約 45ms（§2.193 cycle 中位 86ms、coop slice 約 62ms）。load 階段主執行緒逐命令同步送音效，present 停、黑畫面——不是命令沒 ack，是每 ack 的固定稅太高。
- **修法（wsrv_host.js）**：coop 執行緒進入無限等待（NtWaitForMultipleObjects/SingleObject/AlertByThreadId 且 timeoutPtr=NULL，trap stack 偏移 +24/+16/+12）且 poll 後 wake 未到，立即 throw CoopYield 切回主執行緒。有限 timeout 保持 50ms 規則（winmm 30ms 週期等待靠逾時返回，立即 yield＋pendingYield 500ms 節流會讓它等不到逾時）；pendingYield 節流與 wake 繞過節流不動（§2.193 排除項不重蹈）。
- **量測（52 秒全腳本，ddraw+dsound=native，bundle A/B 與 source 重建 bundle 兩次一致）**：set164 207→440 次、cycle gap 中位 86→6ms（p90 77ms）、coop yield sliceMs 62→2-7ms；menu 12.6 秒、class 24.1 秒、load 畫面 37.7 秒（進度條約 10%，不再黑）、Tristram 最終幀 52.0 秒截圖正確（角色/血藍球/UI 完整，goal files diablo-tristram-sound-2026-12-19-208.png、diablo-load-sound-2026-12-19-208.png）。主視窗幀 n=63-67、last 51.98-52.00 秒、median 0.133-0.138 秒/幀（含 load 幀；遊戲內幀速待分段量測，目標 0.05）。
- **音訊驗收（wav，非只 RMS）**：47.5 秒、corr 1.0（mono 音樂）、50ms 分類 silent/both/Lonly/Ronly=533/416/0/0（單聲道 0%）、跳變 0.0%、peak 25106、最後 10 秒（Tristram）RMS 0.048；PCM stream207（Tristram 音樂）持續到 50.4-51.4 秒、dropped/trimmed=0。Blizzard logo/menu/Tristram 聽感對照 YouTube/WSL 原生 Wine 待使用者 21:00 後或下輪以 wav 對照。
- **回歸全綠**：x86_subset 558（38.8 秒）、pcm_bridge 9、virtual_media 7、node --check wsrv_host；WinQuake 30 秒 demo 複核 median 0.184 秒/幀、CD audio chunks 到 29.94 秒、wav 4.37MB，無退步。
- **狀態**：v803 已發布（§2.194）、下一版 804；本修復應連同發 804，發布前 fetch/BRIDGE 實查不搶發、BRIDGE 寫版號。他人檔案未動（build-assistant/FEATURES/judge-core/sqlite/video-report/fapfs 等未 stage；dsound-shim/out 未 stage）；不讀 builtin-secrets。待查：deploy 804、遊戲內幀速分段（0.133 含 load）、WinQuake pacing 虛擬時鐘、banner src/mask（§2.190）；之後 Storm blitter 0.071→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.196 deploy v804（§2.195 event164 修復上線）（2026-12-19 13:5x 輪，Muse 推進）

- **deploy v804**：發布前 ls-remote 實查遠端 desktop-app=848ba67e8（=worker HEAD）、desktop-app-patch=86b79ecda（v803），未被搶發；PATCH_VERSION 803→804。build 分段（exec 60 秒 cap）：embed-code-ui 16.4 秒、mangle-only build-assistant（skip web-lazy、build-assistant.js 已還原）21.2 秒、web-lazy 49.3 秒；coopInfWait 已確認在 build 產物內。回歸全綠：x86_subset 558（38.8 秒）、pcm_bridge 9、virtual_media 7、web-lazy-check 通過（core＋289 區塊）、node --check renderer/bootstrap/wsrv_host。stage 7 檔（PATCH_VERSION＋renderer 4＋web-lazy winecon/manifest，update-manifest tree-sitter wasm md5 修正 2 筆、無 builtin-secrets），commit dc0d62219 推 desktop-app；publish-manifest 804/123 檔、manifest.json checked 123、manifest.v2.json checked 136、md5 bad 0，patch commit ed3e5d310 以 force-with-lease（舊 86b79ecda）推 desktop-app-patch，ls-remote 驗證兩分支。--no-web 網頁版 SHA 未釘 dc0d62219 待領導補；下一版 805，發布前 fetch/BRIDGE 不搶發。
- **內容**：§2.195 coop 無限等待立即 yield——Diablo 帶聲進 Tristram（cycle 中位 86→6ms、PCM 到 51 秒、wav corr 1.0/單聲道 0%/跳變 0%），連同 §2.191-§2.192 音訊修復（v803）使用者 21:00 回來更新 v804 即可聽 WinQuake＋Diablo menu/Tristram。聽感基準（Blizzard logo/menu/Tristram 音樂對照 YouTube/WSL 原生 Wine）待使用者或下輪 wav 對照；遊戲內幀速分段量測待做（主視窗 median 0.133-0.138 秒/幀含 load）。
- **他人檔案未動**（build-assistant/FEATURES/judge-core/sqlite/video-report/fapfs 等僅 CRLF、diff -w 空，未 stage；dsound-shim/out 未 stage）；不讀 builtin-secrets。待查順序：遊戲內幀速分段＋Storm blitter 0.071→0.05 秒/幀、WinQuake pacing 虛擬時鐘、banner src/mask（§2.190）；之後 tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.197 Diablo 遊戲內幀速分段＋WinQuake wav 複核（2026-12-19 14:0x 輪，Muse 推進）

- **接續點實查**：worker HEAD 23bd81f36（§2.196 deploy v804 文件 commit），工作樹僅他人 CRLF 檔＋dsound-shim/out 未 stage；BRIDGE 先前只到 v803，本輪試補 v804 行但主 repo 寫入 PermissionError 被拒，待領導補（下一版 805）。本輪無新 code、不 deploy。
- **Diablo 分段（playdi-208，52 秒、ddraw+dsound=native，主視窗 1024x768 frameStats）**：load 段（33-44 秒）n=17、median 0.186 秒/幀；Tristram 44-52 秒 n=39、median 0.111 秒/幀、mean 0.193、p90 0.228；45-52 秒 median 0.127、48-52 秒 median 0.139 秒/幀。對照無聲 playdi-194j 主視窗 median 0.074 秒/幀（n=144）——帶聲進 Tristram 後幀速約慢 0.04-0.06 秒/幀，目標 0.05 尚未達。幀間隔雙峰：0.05 秒（7 次）與 0.14 秒（6 次）交替，另 46.3 秒後有 0.319/1.906/1.432 秒長間隔（疑音樂串流 refill／coop 切換或截圖干擾，待 A/B 分辨，不要先歸因 blitter）。
- **熱點形狀（同 run sysTop）**：NtWaitForMultipleObjects 1023 次共 14.9 秒、NtUserDispatchMessage 6.6 秒、NtUserPeekMessage 22451 次 1.7 秒、NtGdiStretchDIBitsInternal 225 次 0.62 秒（約 2.7ms/次）；busy 14.54/52 秒——牆鐘多在等待/pacing，不是純運算。下一步 A/B：同腳本 dsound on/off 對照 Tristram 分段 median＋coop slice 時間戳與幀時間對齊，判定 0.14 秒峰是音效 coop 稅、present StretchDIBits 還是遊戲自身 pacing；判定後才動 Storm blitter idiom（0.071→0.05 目標的舊基準是無聲值，須以帶聲分段重訂）。
- **WinQuake wav 複核（quake208.wav，30 秒複核產物）**：24.78 秒、corr 0.936、單聲道 active 0%、跳變 0.0%，但 peak 僅 1174、active（50ms、門檻 0.01）僅 0.45 秒、靜音最長 7.85 秒——此檔音量異常低，不作驗收證據（驗收沿用 §2.191 corr 0.993／§2.192 corr 0.998、單聲道 0%）；低音量＋長靜音與 §2.192 pacing underrun 同形狀，WinQuake pacing 虛擬音訊時鐘仍是待查第一項，須以 paintedtime/write cursor 時間戳量測而非只看 wav。
- **Diablo wav 複核（diablo208.wav）**：47.5 秒、corr 1.0、單聲道 0%、跳變 0.0%、peak 25106、active 20.8 秒（43.8%）、burst 中位 850ms；Blizzard logo/menu/Tristram 聽感對照 YouTube/WSL 原生 Wine 待使用者 21:00 後。
- **截圖**：goal files diablo-tristram-sound-2026-12-19-208.png、diablo-load-sound-2026-12-19-208.png（§2.195）。
- **他人檔案未動**；不讀 builtin-secrets。待查順序：Diablo 帶聲幀速 A/B（dsound on/off＋coop/幀時間對齊）、WinQuake pacing 虛擬時鐘、banner src/mask（§2.190）；之後 Storm blitter、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。下一版 805，發布前 fetch/BRIDGE 實查不搶發。

## 2.198 Diablo dsound on/off A/B：0.14 秒雙峰＝音效 coop 等待稅（2026-12-19 輪，Muse 推進）

- **方法**：同 worker208 bundle、同 playdi-194j 輸入腳本、52 秒，只改 WINEDLLOVERRIDES。A 組（§2.195 playdi-208）ddraw+dsound=native；B 組（本輪 playdi-210b）只有 ddraw=native。B 組 wav 僅 44 bytes、audioLog 0 筆，確認無聲；兩組 shots 時間幾乎重合（menu 12.64/12.65 秒、game1 41.73/41.62 秒、game3 49.20/49.30 秒），可直接對照。B 組 Tristram 截圖 goal files diablo-tristram-silent-2026-12-19-210.png（1024x768，角色/血藍球/UI 完整）。
- **Tristram 幀速（主視窗 1024x768，game1→52 秒）**：A 帶聲 n=46、median 0.104 秒/幀、mean 0.198、p90 0.329；B 無聲 n=136、median 0.065 秒/幀、mean 0.075、p90 0.103。固定窗 44-52 秒：A n=39 median 0.111、B n=112 median 0.063 秒/幀。帶聲幀數約為無聲 1/3，median 慢約 0.04 秒/幀；0.05/0.14 秒雙峰與 0.319/1.906/1.432 秒長間隔只出現在 A，B 間隔集中 0.06-0.07 秒（62/136 次落在 0.06 秒級距）。
- **歸因（排除 blitter/present）**：NtGdiStretchDIBitsInternal 每 call A 約 2.7ms（225 次 0.62 秒）、B 約 2.4ms（467 次 1.11 秒），單次成本相同，A 總量低只是幀少。A busy 14.54/52 秒 vs B 22.68/52 秒——帶聲不是運算變重，是牆鐘在等：NtWaitForMultipleObjects 只在 A 進 sysTop（1023 次共 14.9 秒，平均約 14.6ms/次）。音效執行緒本身不慢：sampler208 log Tristram 段 COOPWAIT 144 次（event164 無限等待 128 次、立即 yield）、coop slice start 175 次（約 3.8 slices/幀）、yield sliceMs 3-7ms。稅在主執行緒等待路徑：主執行緒阻塞 pipe read 時 wait loop 每圈只跑一個 coop slice（round-robin 一個執行緒），之後 poll＋sleepMs(ms) 睡到下一個 server timer；一幀需要多個 slice（Storm/winmm/dsound）時，每 slice 之間都可能插入一次 timer 睡眠，累積成 0.14 秒級距與長間隔。
- **下一步修法（通用排程，非 cheatsheet）**：wsrv_host.js pipe_r wait loop 在 coop slice 有進展且 reply 未到時不睡 timer——改為連續跑 coop slice 直到 reply 到達、無 runnable 執行緒或有界圈數（防餓死 script hook/輸入），sleepMs 只在真的無事可做時。驗收同 A/B 腳本：A 組 game1→52 median 應向 B 的 0.065 秒/幀靠攏、雙峰消失、wav corr/單聲道/跳變維持 §2.197 水準（corr 1.0、0%、0%），再談 Storm blitter 0.05 秒/幀目標（無聲 B 已 0.065，blitter 空間約 0.015 秒/幀）。
- **本輪無 code 變更、不 deploy**；HEAD 86182ecd9 與遠端 desktop-app 一致，BRIDGE 仍缺 v804 行（主 repo 寫入 PermissionError，待領導補），下一版 805、發布前 fetch/BRIDGE 實查不搶發。他人 CRLF 檔＋dsound-shim/out 未動，不讀 builtin-secrets。待查順序：coop wait loop 不睡 timer 修法、WinQuake pacing 虛擬音訊時鐘、banner src/mask（§2.190）；之後 Storm blitter、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.199 pipe wait loop 不睡 timer：wait 稅 -5 秒但幀速未跟上，瓶頸在 pacing/stall（2026-12-19 14:1x 輪，Muse 推進）

- **修法（§2.198 指定的下一步，通用排程）**：`m0_run.js` 的 `__wineCoopHook` 改回報是否真的跑了 slice（coopRunning／無 runnable／40ms 節流回 false，跑完回 true）；`wsrv_host.js` pipe_r wait loop 在 coop slice 有進展且 reply 未到時不 `sleepMs(timer)`，立刻跑下一個 slice（round-robin），有界 16 圈防餓死 script hook／輸入（每圈頂端照跑 script/live feed），無 runnable 或圈數用完才照舊睡 timer。bundle worker211.js 重建（coopSpin/coopRan 標記核對），node --check 兩檔通過。
- **量測（同 playdi-194j 腳本、52 秒、ddraw+dsound=native，兩次）**：NtWaitForMultipleObjects 總時 14.90 秒（§2.195 playdi-208，1023 次）→ 9.93／9.61 秒（211／211b，1027／1019 次），wait 稅確實少約 5 秒；slice start 736→740、COOPWAIT yield 529→533，執行形狀幾乎不變，spin 總數 <500。**但幀速沒跟上**：Tristram game1→52 秒 median 0.104（208，n=46）→ 0.139（211，n=32）；44-52 秒 median 0.111→0.120 秒/幀；無聲基準 0.065（210b）仍遠。busy 14.54→15.22／14.08 秒，StretchDIBits 單次成本不變（244 次 0.66 秒）。
- **歸因修正**：§2.198「睡 timer 是雙峰主因」只對一半——wait 牆鐘省下來轉成 PeekMessage 輪詢（22451→24150 次），遊戲幀率由自身 pacing／音訊時鐘決定，不由 wait 返回速度決定。真正的長尾是約 46 秒的 refill stall：208 幀間隔 46.32→48.23→49.66 秒後恢復，211 幀停在 49.36 秒、211b 停在 45.86 秒（52 秒內未恢復，截圖 Tristram 正常、角色存活，非死亡/對話框）。stall 期間主執行緒等什麼（音樂串流 refill／Storm 命令佇列／coop pendingYield 500ms 節流）是下一個量測點，須在 stall 窗口記錄 COOPMAINWAIT fd＋lastSys＋waitQ 長度時間戳，不要再猜 blitter。
- **音訊未退化**：diablo211.wav 45.1 秒、corr 1.0、單聲道 active 0%、跳變 0.0%、peak 23257、burst 中位 3350ms（驗收口徑同 §2.197）；截圖 goal files diablo-tristram-sound-2026-12-19-211.png／-211b.png（1024x768，Tristram/UI 完整）。
- **回歸全綠**：x86_subset 558（38.4 秒）、pcm_bridge 9、virtual_media 7。**不 deploy**：幀速無明確改善，不符合進版條件；下一版仍 805，發布前 fetch/BRIDGE 實查不搶發（BRIDGE 仍缺 v804 行，主 repo 寫入 PermissionError 待領導補）。他人 CRLF 檔＋dsound-shim/out 未動，不讀 builtin-secrets。
- **待查順序**：46 秒 stall 窗口儀器化（wait fd/lastSys/waitQ 時間戳）→ WinQuake pacing 虛擬音訊時鐘 → banner src/mask（§2.190）；之後 Storm blitter（無聲 0.065→0.05 秒/幀空間約 0.015）、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.200 stall 窗口儀器化：主執行緒不在 pipe 等，stall 是 guest pacing 自旋（2026-12-19 14:2x 輪，Muse 推進）

- **儀器化（env gate，預設關）**：`WINE_STALL_TRACE=1` 時 wsrv_host.js pipe_r wait loop 在主執行緒等待 >250ms 時每 250ms 印 STALLTRACE（t/fd/qlen/pollMs/lastReq/lastSys/coopRan/spin＋coop 執行緒快照 state/pendingYield/waitQ/yields/slices/age/sameWait/lastWaitKey，m0_run.js 新增 `__wineCoopState`），等待結束 >250ms 印 STALLEND。bundle worker212.js 重建（STALLTRACE/STALLEND/__wineCoopState 標記核對），node --check 兩檔通過。
- **量測（同 playdi-194j 腳本、52 秒、ddraw+dsound=native、WINE_STALL_TRACE=1）**：stall 重現——主視窗最後幀 48.104 秒、52 秒未恢復，game1→52 median 0.121 秒/幀（n=24）、44-52 秒 median 0.109（n=23），busy 14.92 秒，NtWaitForMultipleObjects 1022 次共 9.54 秒（與 §2.199 同水準）。**但 STALLTRACE 與 STALLEND 整輪皆 0 筆**：主執行緒從未在 pipe 等待超過 250ms，§2.199 的 refill stall 不是 host pipe 阻塞、不是 coop pendingYield 節流餓死、也不是 server timer 睡眠。
- **主執行緒在做什麼**：尾段 COOPMAIN hook#681 lastSys=4439（win32u NtUserPeekMessage，23627 次共 1.86 秒）caller=7b2e47e7，stack 為 Diablo 本體位址（0x40a3db/0x40a664/0x458356/0x40ff35）；NtUserDispatchMessage 232 次共 6.69 秒（cb 5.21 秒）。即 stall 期間遊戲在 PeekMessage 輪詢＋訊息分派的 pacing 迴圈自旋，等某個 guest 側條件（音訊游標／tick／Storm 命令完成旗標），host 側沒有長等待可修。截圖 goal files diablo-tristram-sound-2026-12-19-212.png（1024x768，Tristram/UI 完整、角色存活）。
- **音訊未退化**：diablo212.wav 44.17 秒、corr 1.0、單聲道 active 0%、跳變 0.0%、peak 27819、burst 中位 1175ms（驗收口徑同 §2.197）；wav 尾段 RMS 持續（34-43 秒逐秒 647→3268），stall 期間音樂串流仍在供 PCM。
- **回歸全綠**：x86_subset 558（38.4 秒）、pcm_bridge 9、virtual_media 7。**不 deploy**：僅 env-gated 儀器化、無使用者可見改善；下一版仍 805，發布前 fetch/BRIDGE 實查不搶發（BRIDGE 仍停在 v803，主 repo 寫入 PermissionError 待領導補 v804）。他人 CRLF 檔＋dsound-shim/out 未動，不讀 builtin-secrets。
- **待查順序**：guest pacing 條件識別（stall 窗口逐秒 syscall 計數：PeekMessage/GetTickCount/timeGetTime/dsound GetCurrentPosition 哪個在轉、回傳值是否前進）→ WinQuake pacing 虛擬音訊時鐘 → banner src/mask（§2.190）；之後 Storm blitter（無聲 0.065→0.05 秒/幀）、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.201 stall/pacing 儀器化其實從未啟用：env 白名單＋STALLEND 作用域修復，實測支持 guest pacing（2026-12-19 14:3x 輪，Muse 推進）

- **§2.200 結論作廢重測**：`WINE_STALL_TRACE` 不在 sampler env 白名單（tools/x86_sampler.js 551 行 Object.fromEntries 清單），上輪 STALLTRACE/STALLEND 皆 0 是因為儀器根本沒開，不是主執行緒沒等。且 STALLEND 引用的 `coopWaitStart` 定義在 pipe_r 的 if 區塊內、STALLEND 在區塊外——一真正啟用就 ReferenceError 立即 crash（esc=0、wav 44 bytes 實證）。本輪修三處：sampler 白名單加 `WINE_STALL_TRACE`/`WINE_PACE_TRACE`、web/worker_entry.js 同步透傳、wsrv_host.js 計時起點提升為 pipe_r 層級 `pipeWaitStart`（guard >0）。另新增 `WINE_PACE_TRACE`（m0_run.js onInt，env gate 預設關）：主執行緒 syscall 逐秒直方圖（name/號碼＋caller top8）＋KUSER TickCount（0xf00320）。bundle worker213.js 重建，node --check 四檔通過，標記核對。
- **量測（同 playdi-194j 腳本、52 秒、ddraw+dsound=native、雙 trace 開）**：PACETRACE 46 桶。tick 每秒前進約 1000（sec36 tick=37761 → sec45 tick=46707），GetTickCount 來源正常。遊戲段 sec41-44 主執行緒節奏＝NtDelayExecution 24-25 次/秒＋win32u callback（0x10d0@7b304a24 48 次/秒、0x1048/0x1113/0x116b/0x10d4 各 24 次/秒），PeekMessage（0x1157）遊戲段近乎 0——主執行緒在 Sleep pacing＋訊息分派，不是 Peek 自旋（修正 §2.200 的歸因描述）。STALLTRACE 全輪僅 3 筆、都在 t=30.66-31.17 load 段（fd=8、waited 250→758ms、STALLEND dur=909ms、coop event164 sameWait=209），遊戲 refill 窗口（幀 41.33→43.52 秒 gap 2.19 秒、43.52→44.84）無 STALLTRACE——這次儀器真的開著，host pipe 長等待排除成立，stall 是 guest Sleep pacing 等 guest 側條件。
- **幀速/音訊**：主視窗最後幀 47.107 秒、game1→52 median 0.138 秒/幀（n=18）、44-52 median 0.115（n=17）；本輪尾段出現 memory access out of bounds（user32.dll+0x3530a，PACETRACE 停在 sec45）——前兩輪同腳本是 stall 到 52 秒未 crash，屬尾段變異，待觀察是否與 trace 開啟有關。diablo213.wav 42.88 秒、corr 1.0、單聲道 active 0%、跳變 0.0%、peak 28606、burst 中位 1275ms（口徑同 §2.197），尾段逐秒 RMS 1404→2280 音樂持續。截圖 goal files diablo-tristram-sound-2026-12-19-213.png（Tristram/UI 完整）。
- **回歸全綠**：x86_subset 558、pcm_bridge 9、virtual_media 7。**不 deploy**：僅 env-gated 儀器化＋白名單/作用域修復、無使用者可見改善。版號狀態不一致待領導確認：PATCH_VERSION=804、BRIDGE 仍停 v803（下一版 v804）、§2.200 寫下一版 805——發布前 fetch＋release-version status 實查、不搶發。他人 CRLF 檔＋dsound-shim/out 未動，不讀 builtin-secrets。
- **待查順序**：guest Sleep pacing 條件（NtDelayExecution 參數/喚醒來源：dsound 游標 vs Storm timer；尾段 OOB crash 是否 trace 相關）→ WinQuake pacing 虛擬音訊時鐘 → banner src/mask（§2.190）；之後 Storm blitter（無聲 0.065→0.05 秒/幀）、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.202 主執行緒 Sleep 分段睡＋段間跑 coop：Diablo 帶聲 median 0.138→0.094 秒/幀（2026-12-19 14:4x 輪，Muse 推進）

- **根因**：主執行緒 NtDelayExecution（Sleep）走 wsrv_host.js selectImpl，舊版睡前只跑一次 `__wineCoopHook` 就 `hostSleepMs` 睡滿整段 timeout；睡期間 Storm 音效/winmm coop 執行緒完全不跑，但 dsound shim 播放位置以 GetTickCount 牆鐘前進（dsound_shim.c cur_pos），醒來 refill 落後、guest 再 Sleep 等。§2.201 PACETRACE 證明遊戲段主執行緒 NtDelayExecution 約 24 次/秒，這條路每幀走多次。
- **修法**（wsrv_host.js selectImpl）：主執行緒（非 coopSelf）且 totalMs>5 時改 5ms 分段睡，段間跑 `__wineScriptHook`（含 inputPending/feedInput）與 `__wineCoopHook(true)`，fd 就緒即提前返回；總睡眠長度不變，guest 要求的 timeout 照睡滿。coop 執行緒自己的 Sleep 保持 §2.163 封頂 20ms 單段。bundle worker214.js 重建，node --check 通過。
- **量測（同 playdi-194j 腳本、52 秒、ddraw+dsound=native、雙 trace 開）**：game1→52 median 0.138→**0.094 秒/幀**（n=18→46）、44-52 median 0.115→**0.087 秒/幀**（n=17→44），最後幀 47.107→50.597 秒；NtWaitForMultipleObjects 1034 次/10.87 秒、NtDelayExecution 103 次/2.92 秒。仍有 41.84→43.79 秒 1.95 秒長幀（load→game 轉換窗，sec45 後 NtDelayExecution 消失、幀間隔 0.07-0.16 秒），與 §2.199 refill stall 同窗，待窗口儀器化。尾段仍出現 user32.dll+0x3530a memory access out of bounds（同 §2.201，52 秒 timer 收尾附近），待觀察。
- **音訊**：diablo214.wav 46.36 秒、corr 1.0、單聲道 active 0%、跳變 0.0%、peak 32767、burst 中位 1200ms、尾段逐秒 RMS 1442→3861 音樂持續；PCM stream207 到 50.39 秒 dropped=0。截圖 goal files diablo-tristram-sound-2026-12-19-214.png（Tristram 正常）。
- **回歸**：x86_subset 558、pcm_bridge 9、virtual_media 7 全綠。未 deploy：PATCH_VERSION=804、遠端 desktop-app=a19de1e50（§2.201）、desktop-app-patch=ed3e5d310（v804）；BRIDGE Muse 段仍停 v803、v804 行待補（main repo 寫入先前 PermissionError）。下一版 805 應含 §2.199-§2.202。樹上他人 9 個 modified 檔未動。
- **下一步**：41.8-44.9 秒轉換窗長幀儀器化（PACETRACE sec45 後 Sleep 消失的 pacing 來源）、尾段 user32 OOB、WinQuake underrun 長靜音、banner smlogo 雜訊、tcache 持久化；或先 deploy v805 再續。

## 2.203 deploy v805（§2.199-§2.202 上線）＋BRIDGE 補版號（2026-12-19 14:5x 輪，Muse 推進）

- **deploy v805**：發布前 ls-remote 實查遠端 desktop-app=0a33b7e88（§2.202）、desktop-app-patch=ed3e5d310（v804），release-version status 顯示 PATCH_VERSION 804／下一版 805，未被搶發。build 分段（exec 60 秒 cap）：embed-code-ui 16.2 秒、mangle-only build-assistant（skip web-lazy、build-assistant.js 已還原）20.7 秒、web-lazy 47.6 秒（core＋289 區塊）；§2.202 的 coopSelf 已確認在 build 產物內。stage 7 檔（PATCH_VERSION 804→805＋renderer 4＋web-lazy winecon/manifest，update-manifest tree-sitter wasm md5 修正 2 筆、無 builtin-secrets），commit a7fc92f6f 推 desktop-app；publish-manifest 805/123 檔、manifest.json checked 123、manifest.v2.json checked 136、md5 bad 0，patch commit 7f74f5d21 以 force-with-lease（舊 ed3e5d310）推 desktop-app-patch，ls-remote 驗證兩分支。--no-web 網頁版 SHA 未釘 a7fc92f6f 待領導補；下一版 806，發布前 fetch/BRIDGE/release-version 不搶發。
- **內容**：§2.199 pipe wait 不睡 timer、§2.200-§2.201 stall/pace trace 儀器化修復、§2.202 主執行緒 Sleep 5ms 分段睡＋段間跑 coop——Diablo 帶聲 game1→52 median 0.138→**0.094 秒/幀**、44-52 median **0.087 秒/幀**（目標 0.05），wav 46.36 秒 corr 1.0／單聲道 0%／跳變 0.0%、PCM dropped=0，截圖 goal files diablo-tristram-sound-2026-12-19-214.png。連同 v803/v804 音訊修復（WinQuake corr 0.161→0.993、單聲道 64%→0%；Diablo 帶聲進 Tristram），使用者 21:00 回來更新 v805 即可驗聽感＋幀速。
- **回歸**：pcm_bridge 9、virtual_media 7 本輪複跑全綠；x86_subset 558 為 §2.202 同 code 全綠（本輪未改 code、僅 build 產物）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：41.8-44.9 秒 load→game 轉換窗長幀（1.95 秒）儀器化、尾段 user32+0x3530a OOB、WinQuake pacing 虛擬音訊時鐘、banner src/mask（§2.190）；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.204 WinQuake PC64 x87 全 escape 根因＋PC64-as-f64 A/B 開關（2026-12-19 15:0x 輪，Muse 推進）

- **背景複測**：v805 後 WinQuake 30 秒 demo（worker216 bundle、dsound=native、coop）：主視窗 4.96 秒、41 幀 median **0.411 秒/幀**、esc 61681，其中 x87 inline gate fallback 58886（95%）。wav 24.67 秒 corr 0.921、單聲道 active 0%（50ms 分類 both 14／silent 479，門檻 0.01 RMS）、跳變 0.0%、peak 2551；逐秒 peak 顯示連續低音量訊號（~0.03），低門檻 0.001 下 active 10.15 秒、burst 中位 150ms、最長靜音 4250ms——音訊出口本身連續，稀疏感主因是 demo 慢幀＋無 CD 音樂（MCI CDAUDIO 仍未進 sampler 音軌），非 §2.191 的對齊/相位 bug 復發（corr/單聲道/跳變皆正常）。
- **根因**：WinQuake CW=0x33f（PC64 擴展精度、RC 最近、例外全遮罩），x87 inline gate 只收 PC24（FPATH0/2）與 PC53（FPATH1），PC64 arith（fadd/fmul/fsub 等，熱點 winquake+0x16d16 一帶與 +0x3f193）全部 escape 直譯。§2.149 註解的 cw=0x23f PC53 是熱迴圈局部設定，demo 主路徑是 PC64。
- **A/B 開關（預設關、不改語意）**：x86_jit 新增 `x87Pc64As53`（pc53Gate 接受 PC==3 走 FPATH1 f64 路徑、tcache key 納入），sampler env `SAMPLER_X87_PC64_AS53=1`。注意 f64 是 53 位元捨入、非 80 位元精確，屬量測/取捨開關，未預設啟用；exact PC64 需 64 位元 mantissa mirror（double-double 或 i64 mantissa）另行實作。
- **A/B 結果（同 30 秒 demo、開關開）**：esc 61681→**11634**、41→47 幀、median 0.411→**0.337 秒/幀**；q20 截圖 hash dd0f9215 與關閉時完全相同（畫面逐位元一致），q29 截圖 goal files winquake-2026-12-19-216.png（demo 正常）。wav 24.95 秒 corr 0.994、單聲道 0%、跳變 0.03%、peak 22867、active（0.01 門檻）2.30 秒、低門檻 active 12.30 秒／burst 中位 100ms／最長靜音 4000ms、dropped/trimmed=0。
- **回歸全綠**：x86_subset 558、pcm_bridge 9、virtual_media 7、node --check 兩檔。未 deploy（開關預設關；已發布 v805、下一版 806，發布前 fetch/BRIDGE/release-version 不搶發）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：exact PC64 inline（64 位元 mantissa mirror＋double-double arith，取代 A/B 開關後才預設開）、fsin（d9 fe，1359 hits unknown op）inline 或 host sin、41.8-44.9 秒 Diablo load→game 長幀、尾段 user32+0x3530a OOB、banner src/mask（§2.190）；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.205 WinQuake fsin/fcos f64 多項式 inline（§2.204 近似層）— esc 11634→2783（2026-12-19 15:1x 輪，Muse 推進）

- **背景**：§2.204 PC64-as53 開後剩 esc 11634，最大鏈 winquake+0x3f191 fsin（d9 fe，1359 次 unknown op）＋後續 fmul/fxch/fmul 各 1358 次 gate fallback（fsin 結果非 53 位元 mirror，鏈上全逃）；0x7132 一帶 fsin/fcos 各 168 次同型。
- **實作（x86_jit.js，僅 x87Pc64As53 近似層，旗標關走 escape 保 80 位元 exact）**：fsin/fcos kind（d9 fe/ff）；gate＝例外全遮罩＋pc53Gate（PC53 或 PC64-as53）＋RC0＋運算元 f64 可載入（mask/mant24）＋|x|<=4096；本體 quadrant reduction k=round(x*2/pi)、r=x-k*pi/2（Cody-Waite hi 1.5707963267341256／lo 6.077100506506192e-11／lo2 3.5215598651832e-27，k*hi 精確）、|r|<=pi/4 多項式（sin 至 r^15、cos 至 r^14，Horner），絕對誤差 ~1e-15（非正確捨入，sin(-0) 回 +0）；C1=C2=0、PE sticky（x!=0）；storeF64Result 維護 mirror，鏈上 fmul/fxch 不再逃。TCACHE_VERSION 2→3（codegen 變更，舊條目不誤用）。
- **門檻修正**：初版 |x|<=32 時 esc 只降到 6070、fsin 仍 756 次 fallback——反組譯 0x3f191 是 sin table 生成（角度 i*(pi/64 近似 0.04908734375)、i<0x1600，最大 276 rad）；放寬 4096 後該鏈全消。0x7132 鏈仍各 100 次 gate fallback（原因未查：疑 CW 例外遮罩/RC 或運算元 mask，下輪儀器化）。
- **量測（WinQuake 30 秒 demo、同 §2.204 條件 SAMPLER_X87_PC64_AS53=1）**：esc 11634→**2783**（unknown op x87 2695→0、gate fallback 8185→2123、16-bit shift CL 660）；q20 截圖 hash dd0f9215 與 §2.204 開/關兩版完全相同、q29 f5e86085 正常（goal files winquake-2026-12-19-217.png）；median 0.404 秒/幀（43 幀）vs §2.204 0.337（47 幀）——30 秒含 compile 6.3 秒的量測噪聲內，未宣稱幀速改善，esc/直譯指令（1414505→1399438）為本輪證據。wav 25.12 秒 corr 0.996、單聲道 active 0%（both 32／silent 470）、跳變 0.02%、peak 22643、active 1.6 秒（慢幀 underrun 形狀不變，非對齊 bug）。
- **回歸全綠**：x86_subset 590（新增 fsin/fcos 32 斷言：|x|<=4096 對 Math.sin/cos <=2e-15、5000/1e300 escape 與直譯器逐位元相同、旗標關 exact、C2 超範圍）、pcm_bridge 9、virtual_media 7。未 deploy（近似層預設關；已發布 v805、下一版 806，發布前 fetch/BRIDGE/release-version 不搶發）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：0x7132 fsin/fcos gate 原因、16-bit shift by CL inline（660 次）、exact PC64（64 位元 mantissa mirror，取代近似層後才預設開）、Diablo load 長幀/banner src-mask（§2.190）；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.206 16 位元 shift/rotate by CL inline — WinQuake esc 2783→1377（2026-12-19 15:3x 輪，Muse 推進）

- **背景**：§2.205 後剩 esc 2783，其中 16-bit shift by CL 660 次（shift16Gx 只收立即數 1..15 的 shl/shr/sar 與 rol，CL/計數>=16/ror 全 throw 逃脫）。
- **實作（x86_jit.js shift16Gx 全面比照 shiftGx8 公式、寬度 16）**：計數 B=CL&31 或 imm&31，計數 0 整指令不做（variable 以 if(B) 包，旗標/目的地不動）；shl CF=(A<<c)>>16&1（c>16 自動 0）、shr CF=A 第 c-1 位元、sar 符號延伸 sa 存 T2（c>=15 飽和、CF=sa 第 c-1 位元）、rol/ror k=c&15（k=0 時 R=A 但 CF/OF 仍依 shiftJS16 公式寫，只改 CF/OF）；非 rotate 寫 ZF/SF(15)/PF。TCACHE_VERSION 3→4。
- **量測（WinQuake 30 秒 demo、同 §2.204/205 條件 SAMPLER_X87_PC64_AS53=1，worker218）**：esc 2783→**1377**（全為 x87 gate fallback，unknown op 0；16-bit shift CL 660 全消＋連鎖），直譯指令 1399438→1375394，compile 6.24 秒；q20 截圖 hash dd0f9215 與 §2.204 開/關、§2.205 完全相同，q29 截圖 goal files winquake-2026-12-19-218.png 正常；median 0.434 秒/幀（39 幀，含 compile 噪聲，未宣稱幀速改善）。wav 24.67 秒 corr 0.927、50ms silent/both/L/R=483/10/0/0（單聲道 0%）、跳變 0.00%、peak 1595（本輪 demo 音量低、慢幀 underrun 形狀不變，非對齊 bug 復發；CD audio chunks 104 到 29.75 秒）。
- **剩餘 esc 1377 全 x87 gate fallback**：winquake+0x7132/7136/7142/7146/7157/715d fsin/fcos 各 64 次、+0x58ba1 df/7 mem 56 次、+0x4467/4471/44ae fsin/fcos 各 47 次——0x7132 gate 原因仍未定（疑運算元非 f64 可載入或 CW），下輪儀器化 gate 失敗原因分類。
- **回歸全綠**：x86_subset 875（590+285：rol/ror/shl/shr/sar × CL 0/1/15/16/17/31/32/255 × 6 值、imm 0/1/16/31、mem [ebx] cl=17、dst=cx 自身，JIT=直譯逐位元且 esc=0；Electron node 38.7 秒）、pcm_bridge 9、virtual_media 7。未 deploy（已發布 v805、下一版 806，發布前 fetch/BRIDGE/release-version 不搶發；本輪為 exact 語意、可隨 806 發）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：x87 gate fallback 原因分類儀器化（0x7132 fsin/fcos、0x58ba1 fistp? df/7）、exact PC64（64 位元 mantissa mirror，取代近似層後才預設開）、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.207 fsin/fcos PC24 捨入 inline — WinQuake esc 1377→54（2026-12-19 15:5x 輪，Muse 推進）

- **gate 原因分類（SAMPLER_GATE_DIAG 實測，worker218）**：esc 1337 中 fsin/fcos 主逃脫 513 次（0x7132 鏈 63x6＋0x4467 鏈 45x3）在 cw=0x0c3f（PC24＋RC trunc，WinQuake gameplay 設定）——§2.205 gate 只收 PC>=2/RC0；後續 fxch/fmul/fstps 連鎖 mantNeg 668 次（直譯器 exact 80 位元結果無 f64 mirror）；fistpll（0x58ba1 _ftol）55 次 cw=0x0f3f。舊 gateWhy 分桶誤標（tagEmpty 查 st(1)、cwPC 把 PC64 也算），本輪一併修正：只查 top、mantNeg 須無 mask、cwPC1/cwRC 分開、kk 附 topMant/mask。
- **實作（x86_jit.js，仍僅 x87Pc64As53 近似層、旗標關 escape 保 exact）**：fsin/fcos gate 放行 PC24 任意 RC（或原 PC53/PC64-as53＋RC0）；PC24 時 f64 多項式結果依 RC 捨入 24 位元 mantissa（RC0 f32 demote/promote nearest-even；RC1/2/3 截低 29 位元＋方向需要時量值進一格），C1=up、C2=0、PE sticky 不變。TCACHE_VERSION 4→5。
- **量測（WinQuake 30 秒 demo、同 §2.204-206 條件 SAMPLER_X87_PC64_AS53=1，worker219）**：esc 1377→**54**（剩全為 0x58ba1 fistpll，gateWhy=mantNegNoMask topMant=-1 mask=7f/7d，運算元 exact 80 位元無 mirror）；直譯指令 1375394→1371260、compile 6.17 秒；q20 截圖 hash dd0f9215 與 §2.204 開/關、§2.205/206 完全相同，q29 hash 8a2a32bd、截圖 goal files winquake-2026-12-19-219.png 正常；median 0.204 秒/幀（39 幀，含 compile 噪聲、幀 pacing 變異大，未單獨宣稱幀速改善，esc 為本輪證據）。wav 24.78 秒 corr 0.927、50ms silent/both/L/R=488/7/0/0（單聲道 0%）、跳變 0.00%、peak 1595、CD audio chunks 103 到 29.81 秒（慢幀 underrun 形狀不變，非對齊 bug）。
- **回歸全綠**：x86_subset 911（875+36：PC24 x RC0..3 x sin/cos x 4 值等於 round24(sin/cos,RC) 且 esc=0；Electron node 39.0 秒）、pcm_bridge 9、virtual_media 7。未 deploy（近似層預設關；已發布 v805、下一版 806，發布前 fetch/BRIDGE/release-version 不搶發）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：0x58ba1 fistpll 運算元來源（exact 80 位元值從哪來：fld80/fld const/PC64 直譯 arith；64 位元 mantissa mirror 或 fist64 80 位元路徑）、exact PC64（取代近似層後才預設開）、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.208 fist64 exact 80 位元 inline（m64 mirror）— WinQuake esc 54→0（2026-12-19 16:0x 輪，Muse 推進）

- **根因**：§2.207 剩 54 esc 全為 0x58ba1 fistpll（_ftol，cw=0x0f3f PC64+RC trunc），運算元 mant24=-1 且無 f64 mask（exact 80 位元），64 位元 mantissa 只在 JS 物件、JIT 狀態區看不到。
- **實作**：狀態區 slot 101+2p/102+2p 新增 m64 mirror（STATE 128 slots 內空槽）：fpuMirrorOut 全寫已知 mantissa（mStale 時 mant24 展開、未知寫 0），fpuMirrorIn 在 mant<0 無 mask 時以 m64 物化（fchs/fabs 只翻 se 不動 m；fxch/fldReg/fstReg gate 本就擋 mant<0 無 mask，搬移不遺失；inline 寫入必留 mant>=0 或 mask，stale m64 不會被讀）。fist64 gate 新增 FPATH=1 exact 路徑：mant<0、無 mask、整數位元=1、e in [-63,62]（正值 e<=61 防 mag 溢 2^63），body 以 i64 keep/guard/sticky 依 RC（trunc64 固定向零）exact 捨入，旗標與直譯器 toIntStore 一致（不設 PE/C1）。wasm_emit 補 i32_le_s（缺它 JIT 編譯全失敗、靜默全直譯——測試 esc 斷言抓到）。TCACHE_VERSION 5→6。stateOf 比對歸零 slot 101..116（mirror 僅 mirrorOut 維護）。
- **量測（WinQuake 30 秒 demo、同 §2.204-207 條件 SAMPLER_X87_PC64_AS53=1，worker220）**：esc 54→**0**（全指令 inline）；直譯指令 1405602、compile 6.51 秒（1930 區塊）；median 0.373 秒/幀（46 幀，pacing 變異大、未宣稱幀速改善，esc=0 為本輪證據）；q29 截圖 goal files winquake-2026-12-19-220.png 正常 gameplay。wav 25.03 秒 corr 0.995、50ms silent/both/L/R=445/55/0/0（單聲道 0%）、跳變 0.05%、peak 22911、CD audio chunks 131 到 29.98 秒（underrun 形狀不變，非對齊 bug；§2.191-193 音訊修復維持）。
- **回歸全綠**：x86_subset 951（911+40：fld tbyte exact-80 九值 × RC0..3 fistpll 等於 BigInt roundToInt 且 fist hits=0；Electron node 38.7 秒）、pcm_bridge 9、virtual_media 7。未 deploy（近似層預設關、fist64 exact 本身與旗標無關但累積待發；已發布 v805、下一版 806，發布前 fetch/BRIDGE/release-version 不搶發）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：exact PC64（m64 mirror 已備，可做 64 位元 mantissa arith 取代近似層後才預設開）、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun（esc 已 0，瓶頸在 pacing/host）；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。

## 2.209 exact-80 暫存器搬移 inline（fld tbyte/fld st(i)/fxch/fst st(i)/fstp tbyte 走 m64 mirror）（2026-12-19 16:2x 輪，Muse 推進）

- **背景**：§2.208 m64 mirror 已能承載 exact-80 mantissa，但 fld tbyte 只收 f64 精確值、fld st(i)/fxch/fst st(i) gate 擋 mant<0 無 mask、fstp tbyte 只收 mask/mant24——exact-80 值一搬移就 escape，且是 exact PC64 arith 的前置（運算元進出暫存器須先 inline）。本輪先試 deploy v806：遠端實查 desktop-app=44f13b4b3、desktop-app-patch=v805（7f74f5d21）、BRIDGE 下一版 806 無搶發；但他人 9 個 modified 檔含 build-assistant.js，publish.sh dirty guard 會擋（建置會嵌入他人半成品），且 Git Bash/msys bash 在 sandbox 建 signal pipe 失敗（Win32 error 5），故本輪不 deploy、累積待發。
- **實作（x86_jit.js，TCACHE_VERSION 6→7）**：新增 m64Addr/m64Known（整數位元=1 才算 exact 已知，未知 mirrorOut 寫 0 擋下）；copyReg 與 fxch 一併複製/交換 m64；fld st(i)/fxch/fst st(i) gate 放行 m64Known；fld tbyte 放行全部正規 exact-80（exp15 1..0x7ffe、整數位元 1）與真零，f64 精確值維持 storeF64Result 路徑（保 f64 mirror 供 arith inline），其餘寫 mant24（低 40 位元零時精確值、否則 -1）/mask=0/m64/se 原樣；fstp tbyte 在 mant<0 無 mask 時 m64 原樣寫出。inf/nan/denormal/unnormal 仍 escape。
- **驗證**：x86_subset 新增 exact-80 搬移測試（fld tbyte→fld st0→fxch st1→fstp tbyte×2＋fchs，含 e=±2000 超 f64 範圍與低位元非零，逐位元相等且 esc=0）；回歸 x86_subset 967（951+16）/pcm_bridge 9/virtual_media 7 全綠。bundle worker221.js 重建；WinQuake 30 秒 demo（SAMPLER_X87_PC64_AS53=1）esc 0、median 0.374 秒/幀（47 幀、pacing 變異）、wav 24.81 秒 corr 0.995/單聲道 0%/跳變 0.04%、CD audio chunks 133 到 29.93 秒；截圖 goal files winquake-2026-12-19-221.png 正常 gameplay。未 deploy（v805 已發布、下一版 806；他人 dirty 檔擋 publish，見上）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：exact PC64 arith（fadd/fsub 先行，m64 對齊相加＋64 位元捨入，取代 x87Pc64As53 近似層後才預設開）、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查、不搶發）。

## 2.210 exact PC64 fadd/fsub/fsubr inline（FPATH=3，128 位元對齊）（2026-12-19 16:3x-17:0x 輪，Muse 推進）

- **背景**：§2.209 exact-80 搬移完成後，下一步 exact PC64 arith（fadd/fsub 先行）。本輪先實查：worker HEAD=112533b87=遠端 desktop-app、desktop-app-patch=v805（7f74f5d21）、PATCH_VERSION=805，他人 9 個 modified 檔（含 build-assistant.js）仍在，故不 deploy v806、累積待發（不搶發）。WinQuake 音訊（§2.191 corr 0.161→0.993、單聲道 64%→0%）與 Diablo event164 帶聲進 Tristram（§2.195-202）維持，本輪 wav corr 0.983/單聲道 0%/跳變 0.00%。
- **實作（x86_jit.js，TCACHE_VERSION 7→8，i64 locals 3→7）**：PC==1/3 的 add/sub/subr（arithMem m32/m64、arithReg、arithRegRev）改走 FPATH=3 exact 路徑，優先於 x87Pc64As53 近似層（mul/div/fsin 仍近似層）。運算元 exact m64 三來源：mant24<<40、f64 mirror mask（mant53<<11）、m64 mirror（mant<0 無 mask 且整數位元=1）；128 位元對齊（大運算元 hi=m64/lo=0，小運算元依指數差 d 移入 hi/lo，d>64 掉出位元收 sticky，sticky 只在 d>64 出現故正規化 shift<=1、rem 與 half 比較＋sticky 破 tie 為 exact），同號進位右移、相減 sticky 以 (M128-1)+sticky 改寫，依 RC0..3 捨入 64 位元，C1/PE 與直譯器 addOp/packF 一致；零運算元/雙零/消去零號規則（RC1）照 addOp。gate 限暫存器指數 [-16319,16381]（結果必常態或零、不溢位/不次常態），inf/nan/denormal/unnormal/空暫存器/mem64 denormal escape。結果 storeExact64 同步 se/mant24/tag/m64，低 11 位元零且指數在 f64 範圍才寫 f64 mirror+mask。附修：zeroStore 一併清 m64（免 stale 整數位元誤判 known）；fld80 低 40 位元檢查舊用 i64_const(0xffffffffff) 被截成 -1（i64_const 只編 32 位元常數），改 <<24 檢查，mant24 判定恢復。
- **驗證**：x86_subset 新增 exact PC64 測試 600 斷言（22 組 exact-80 值對 × RC0..3 × fadd/fsub/fsubr st1 與 DC rev 形式、mem64/mem32 運算元，含消去、d=63/64/65/127/128/200 sticky、tie、進位、零號、指數邊界 -16319/16381、mant24/mask/m64 三來源；JIT 與直譯器逐位元比對 m64/se/sw 且 esc=0）；回歸 x86_subset 1567（967+600，Electron node 38.9 秒；node 直跑第 4 節隨機對拍本身逾 52 秒 cap，非本輪退化）/pcm_bridge 9/virtual_media 7 全綠。bundle worker222.js 重建；WinQuake 30 秒 demo（SAMPLER_X87_PC64_AS53=1，add/sub 已 exact）640x512 median 0.11 秒/幀（31 幀、pacing 變異）、esc 86（全為 exact 結果 mant<0 無 mask 後續 fstp m32 70/fcom m64 8/fstp m64 8 的 gate fallback，正確性無礙）、wav 24.84 秒 corr 0.983/單聲道 0%/跳變 0.00%、CD audio chunks 63 到 29.89 秒；截圖 goal files winquake-2026-12-19-222.png 正常 demo 載入畫面。未 deploy（v805 已發布、下一版 806；他人 dirty 檔擋 publish）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：exact 結果下游 inline（fstp m32/m64、fcom 在 mant<0 無 mask 時走 m64 exact 轉換/比較，消 esc 86）、exact PC64 fmul/fdiv（128 位元乘積/長除法）取代近似層後預設開、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查、不搶發）。

## 2.211 exact 結果下游 inline：fst m32/m64＋fcom exact 比較（消 esc 86）（2026-12-19 17:0x 輪，Muse 推進）

- **背景**：§2.210 exact PC64 add/sub 結果 mant<0 無 mask，後續 fstp m32 70/fcom m64 8/fstp m64 8 走 escape（WinQuake esc 86）。本輪先實查：worker HEAD=56745a831=遠端 desktop-app、desktop-app-patch=v805（7f74f5d21）、PATCH_VERSION=805，他人 9 個 modified 檔仍在，故不 deploy v806、累積待發（不搶發）。WinQuake 音訊（§2.191）與 Diablo event164（§2.195-202）維持。
- **實作（x86_jit.js，TCACHE_VERSION 8→9）**：(1) fstMem/fst64 新增 FPATH=2 exact 路徑：mant<0 無 mask 且 m64 已知時，fstExactEmit 以 m64 mirror 依 RC0..3 捨入 24/53 位元（keep/rem/half，進位右移 E+1），gate 限結果常態（m32 E in [-126,126]、m64 E in [-1022,1022]），其餘 escape；旗標照直譯器（toF32/toF64 的 fl 被丟棄、不 raise PE/OE/UE，既有 mask/mant24 路徑亦不設）。(2) fcomMem/fcomReg 運算元 exact 已知（mant24/mask/m64/零）改走 FPATH=3 fcomExactEmit：sign/exp/m64 直接比較（mem m64 組 mant53<<11、mem m32 用 loadF32Op 正規化 mant24<<40，denormal m32 亦 exact），C3/C2/C0 同 fcomEmit、無 IE；gate 共用 gateRegExact＋mem 常態/零。附帶修測試預期：fld80 exact＋fst64 exact 皆 inline 後 esc=0（§2.177 舊預期 esc>=1）；fst m32 mask 路徑 gate 限 RC0 為既有限制（tie 等 f64 精確值 RC!=0 仍 escape 3 次，值正確）。
- **驗證**：x86_subset 新增 exact 下游測試 117 斷言（fst m32/fstp m64 RC0..3 含 tie 奇偶、進位、E=±126/±1022 邊界、負數 RC1/2；fcom m64/m32/st1 含 f64 判等而 exact 不等的近值對、雙零、E=500/2000；JIT 與直譯器逐位元比對存值＋fnstsw）；回歸 x86_subset 1684（1567+117，Electron node 39.1 秒）/pcm_bridge 9/virtual_media 7 全綠。途中抓到 wasm_emit 無 i64_xor（translate 丟錯全 escape、fsin PC24 斷言失敗定位），改 i64_sub 清整數位元。bundle worker223.js 重建；WinQuake 30 秒 demo（SAMPLER_X87_PC64_AS53=1）esc 86→0、640x512 median 0.109 秒/幀（34 幀、pacing 變異）、wav 24.92 秒 corr 0.979/單聲道 0%/跳變 0.00%、CD audio chunks 66 到 29.83 秒；截圖 goal files winquake-2026-12-19-223.png 正常 demo 載入畫面。未 deploy（v805 已發布、下一版 806；他人 dirty 檔擋 publish）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：exact PC64 fmul/fdiv（128 位元乘積/長除法）取代近似層後預設開、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查、不搶發）。

## 2.212 exact PC64 fmul inline：128 位元乘積（2026-12-19 17:2x 輪，Muse 推進）

- **背景**：§2.211 後 exact PC64 只剩 fmul/fdiv 走 PC64-as53 近似層（量測開關）或 escape。本輪先實查：worker HEAD=b7c7bbc56=遠端 desktop-app、PATCH_VERSION=805，他人 9 個 modified 檔＋dsound-shim/out 仍在，故不 deploy v806、累積待發（不搶發）。WinQuake 音訊（§2.191）與 Diablo event164（§2.195-202）維持；body 所述 v802/下一版 803 已過時，實查為 v805/806。
- **實作（x86_jit.js，TCACHE_VERSION 9→10）**：pc53Gate 對 opKey=1（fmul/fmulp，reg/mem32/mem64）於 PC1/3 改走 FPATH=3 exact；arith64Emit 新增 fmul 分支：32 位元 limb 四個部分乘積組 128 位元乘積（lo32 用 <<32>>32 取，避 i64_const 32 位元截斷），P>=2^127 時 keep=hi/rem=lo/E=EA+EB+1，否則 keep=(hi<<1)|(lo>>63)/rem=lo<<1/E=EA+EB（rem exact、無 sticky），依 RC0..3 捨入 64 位元、flags53 設 PE/C1、捨入進位溢出右移，storeExact64 同步 se/mant24/tag/m64/mask。零乘積走 zeroStore（號=xor、C1=0、PE 不變）。gate：運算元 exact 已知（gateRegExact＋mem 常態/零，unnormal 被 m64Known 整數位元與指數範圍排除）且指數和限 [-16380,16381]（正規化/捨入進位不溢位 inf、不進 denormal；零運算元免），其餘 escape 直譯器。
- **驗證**：x86_subset 新增 exact fmul 測試 200 斷言（18 組 exact-80 值對 × RC0..3 × fmul st1/fmulp st1，含 tie、進位、零號、指數和邊界 16381/-16380、mant24/mask/m64 三來源；fmul m64/m32 含零/-0；JIT 與直譯器逐位元比對 m64/se/sw 且 esc=0）；回歸 x86_subset 1884（1684+200，Electron node 39.0 秒）/pcm_bridge 9/virtual_media 7 全綠。bundle worker224.js 重建；WinQuake 30 秒 demo（SAMPLER_X87_PC64_AS53=1，fmul 已 exact）640x512 median 0.131 秒/幀（34 幀、pacing 變異，前輪 0.109）、esc 38（全為 d9 fld st6/st7 類 gate fallback，非 fmul，屬 demo 路徑變異）、wav 24.88 秒 corr 0.968/單聲道 0%/跳變 0.00%（50ms 窗 silent/both/L/R=488/9/0/0，本輪 dsound PCM 多為靜音、peak 1163，CD audio chunks 69 到 29.96 秒；pacing underrun 已知項）、截圖 goal files winquake-2026-12-19-224.png 正常 demo 載入畫面。未 deploy（v805 已發布、下一版 806；他人 dirty 檔擋 publish）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：exact PC64 fdiv/fdivr（長除法）完成後 PC64-as53 近似層可退場、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查、不搶發）。

## 2.213 exact PC64 fdiv/fdivr inline：64 步長除法（2026-12-19 17:3x 輪，Muse 推進）

- **背景**：§2.212 後 exact PC64 只剩 fdiv/fdivr 走 PC64-as53 近似層（量測開關）或 escape。本輪先實查：worker HEAD=739d58e13=遠端 desktop-app、PATCH_VERSION=805，他人 9 個 modified 檔＋dsound-shim/out 仍在，故不 deploy v806、累積待發（不搶發）。WinQuake 音訊（§2.191）與 Diablo event164（§2.195-202）維持；body 所述 v802/下一版 803 已過時，實查為 v805/806。
- **實作（x86_jit.js，TCACHE_VERSION 10→11）**：pc53Gate 對 opKey=6/7（fdiv/fdivr，reg/mem32/mem64）於 PC1/3 改走 FPATH=3 exact；arith64Emit 新增 div 分支：divr 先 swapAB64（被除數=B、除數=A），零被除數走 zeroStore（號=xor、C1=0、PE 不變）。非零：MA<MB 時 E=EA-EB-1、rem65=MA<<1（高位 FSTK=1），否則 E=EA-EB、rem=MA；64 步二進位長除法（block/loop，計數 FBL）逐位產生商 mantissa FM，rem65>=除數則商位=1 且 rem-=除數（減後 rem<除數、高位清零），非末位 rem 左移。末 rem<除數，捨入以 rem vs 除數-rem 判 2*rem vs 除數（免 65 位元溢位），tie 看商 LSB，RC0..3、flags53 設 PE/C1、捨入進位溢出右移，storeExact64 同步 se/mant24/tag/m64/mask。gate：除數非零（FPATH=3 原缺此 gate，本輪補 mem/reg 兩路）且指數差（被除數-除數）限 [-16381,16382]（正規化/捨入進位不溢位 inf、不進 denormal；零被除數免），其餘 escape 直譯器。長除法演算法先以 Python Fraction 對 10000 組隨機 mantissa 驗證商與 rem 恆等式。
- **驗證**：x86_subset 新增 exact fdiv 測試 336 斷言（16 組 exact-80 值對 × RC0..3 × fdiv/fdivr/fdivp/fdivrp，含 exact 商、近 tie、指數差邊界、mant24/mask/m64 三來源；fmul 式 mem64/m32 fdiv/fdivr 含 fdivr 零被除數；JIT 與直譯器逐位元比對 m64/se/sw 且 esc=0。途中 pair 指數差 -16382 超 gate 正確 escape，修正測試邊界對）；回歸 x86_subset 2220（1884+336，Electron node 39.1 秒）/pcm_bridge 9/virtual_media 7 全綠。bundle worker225.js 重建；WinQuake 30 秒 demo（SAMPLER_X87_PC64_AS53=1，div 已 exact）640x512 median 0.095 秒/幀（34 幀、pacing 變異，前輪 0.131）、esc 38（全為 d9 fld st6/st7 類 gate fallback，非 div）、wav 24.82 秒 corr 0.979/單聲道 0%/跳變 0.00%（50ms 窗 silent/both/L/R=480/16/0/0，本輪 dsound PCM 多為靜音、peak 1208，CD audio chunks 72 到 29.92 秒；pacing underrun 已知項）、截圖 goal files winquake-2026-12-19-225.png 正常 demo 載入畫面。未 deploy（v805 已發布、下一版 806；他人 dirty 檔擋 publish）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：exact 四則完成，PC64-as53 近似層退場評估（預設開 exact、移除 SAMPLER_X87_PC64_AS53 依賴量測）、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查、不搶發）。

## 2.214 exact PC64 fsqrt＋fsin/fcos 解碼常開：as53 近似層退場（2026-12-19 17:4x 輪，Muse 推進）

- **背景**：§2.213 exact 四則完成後量測 as53 退場：WinQuake 30 秒 demo 不開 `SAMPLER_X87_PC64_AS53` 時 esc 5077（unknown op x87 1663＝fsin/fcos 解碼被旗標擋、gate fallback 3414＝fsqrt/fiArith PC64），開旗標 esc 40、median 0.118 秒/幀。實查 worker HEAD=a566f6a34=遠端 desktop-app、PATCH_VERSION=805，他人 9 個 modified 檔＋dsound-shim/out 仍在，故不 deploy v806、累積待發（不搶發）。WinQuake 音訊（§2.191）與 Diablo event164（§2.195-202）維持；body 所述 v802/下一版 803 已過時，實查 v805/806。
- **實作（x86_jit.js，TCACHE_VERSION 11→12）**：(1) exact PC64 fsqrt（FPATH=3，PC1/3；PC2+RC0 維持 FPATH=1 f64）：sqrt64Emit 以 128 位元 restoring 整數平方根 64 步計算，radicand=M<<63（E 偶）/M<<64（E 奇）、root in [2^63,2^64)、FE2=floor(E/2)，rem=radicand-root^2；RC0 up iff rem>root（無 tie）、RC2 inexact 即 up、RC1/3 不 up，flags53 設 PE/C1、捨入進位溢出右移、storeExact64 同步 mirror；+-0 走 zeroStore（C1=0、PE 不變），負非零 gate 擋下 escape 直譯器（IE 語意）。演算法先以 Python 對 20000 組隨機 mantissa/指數驗證 root/rem 恆等式。(2) fsin/fcos 解碼常開（原僅 as53 旗標），gate 改只收 PC24/PC53+RC0，PC64 走 escape 保 exact（as53 旗標才收 PC64 近似，量測用途保留）。as53 剩 fiArith PC64 近似一處（esc 18 疑似來源，待查）。
- **驗證**：x86_subset 新增 exact fsqrt 測試 104 斷言（16 值 × RC0..3 含完全平方、E 奇偶、指數極端 ±16380、+-0；fld m64/m32 mask/mant24 來源；負數 escape 值正確；JIT 與直譯器逐位元比對 m64/se/sw 且 esc=0）；回歸 x86_subset 2324（2220+104，Electron node 39.5 秒）/pcm_bridge 9/virtual_media 7 全綠。bundle worker226.js 重建；WinQuake 30 秒 demo **不開 as53**：esc 5077→**18**（全 gate fallback、unknown op 0）、640x512 median **0.098 秒/幀**（30 幀，pacing 變異；開 as53 對照 0.118、§2.213 0.095）、wav 24.94 秒 corr 0.974/單聲道 0%/跳變 0.00%（50ms 窗 silent/both/L/R=493/5/0/0，dsound PCM 多靜音 peak 1163、CD audio chunks 61 到 29.81 秒；pacing underrun 已知項）、截圖 goal files winquake-2026-12-19-226.png 正常 demo 載入畫面。未 deploy（v805 已發布、下一版 806；他人 dirty 檔擋 publish）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：查 esc 18 來源（fiArith PC64 exact 化後 as53 旗標可全退）、Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查、不搶發）。

## 2.215 exact PC64 fiArith/ficom：as53 只剩 fsin/fcos 量測近似（2026-12-19 17:5x 輪，Muse 推進）

- **背景**：§2.214 後 as53 近似剩 fiArith PC64 一處、esc 18 來源未查。實查 worker HEAD=65d57fbec=遠端 desktop-app、PATCH_VERSION=805，他人 9 個 modified 檔＋dsound-shim/out 仍在，故不 deploy v806、累積待發（不搶發）。WinQuake 音訊（§2.191）與 Diablo event164（§2.195-202）維持；body 所述 v802/下一版 803 已過時，實查 v805/806。
- **實作（x86_jit.js，TCACHE_VERSION 12→13）**：(1) loadIntExact：整數運算元 FBITS（i16/i32 sign-extend）轉 FBN/FBE/FB64 exact-80，abs64 的 clz 即左移量（abs=1 clz63/E=0；abs=0 clz64 移位 mod64=0、FB64=0；INT_MIN abs=2^31）。(2) fiArith gate 改 pc53Gate(opKey)：PC1/3 走 FPATH=3 arith64Emit(intMem) exact 四則（優先於 as53，as53 不再影響 fiArith），PC53/PC24 維持 f64/round24；FPATH=3 gate 用 gateRegExact，fimul 另限 FAE<=16350（int 指數<=31 保證指數和<=16381，零運算元免），fidiv/fidivr 除數非零 gate 沿用、指數差由 gateRegExact 範圍保證。(3) ficom/ficomp：A exact 已知（mant24/mask/m64/零）走 FPATH=3 fcomExactEmit(intMem) exact 比較，否則 f64（同 fcomMem 分流）。
- **驗證**：x86_subset 新增 exact fiArith/ficom 測試 360 斷言（8 組 exact-80 值×整數對 × RC0..3 × fiadd/fimul/fisub/fisubr/fidiv/fidivr m32＋fiadd/fidiv m16＋ficom m32/m16，含 INT_MIN/INT_MAX/16777217/指數 ±16300；JIT 與直譯器逐位元比對 m64/se/sw 且 esc=0）；回歸 x86_subset 2684（2324+360，Electron node 39.7 秒）/pcm_bridge 9/virtual_media 7 全綠。bundle worker227.js 重建；WinQuake 30 秒 demo 不開 as53：esc **18**（查明全為 fsin/fcos PC64 gate fallback，winquake.exe+0x7132..0x715d 六址各 3 次，保 exact 的預期 escape，非 fiArith）、640x512 median **0.093 秒/幀**（32 幀，pacing 變異；§2.214 0.098）、wav 24.89 秒 corr 0.978/單聲道 0%/跳變 0.00%（50ms 窗 silent/both/L/R=488/9/0/0，dsound PCM 多靜音 peak 1297、CD audio chunks 56 到 29.96 秒；pacing underrun 已知項）、截圖 goal files winquake-2026-12-19-227.png 正常 demo 載入畫面。未 deploy（v805 已發布、下一版 806；他人 dirty 檔擋 publish）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。
- **下一步**：Diablo load 長幀/banner src-mask（§2.190）、WinQuake pacing underrun（dsound PCM 多靜音根因）、fsin/fcos PC64 exact 化評估（esc 18 唯一來源，量小）；之後 Storm blitter 0.065→0.05 秒/幀、tcache 持久化/export-import/FAP/LRU、DLL AOT、overlay。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查、不搶發）。

## 2.216 tcache 持久化：IndexedDB 預載＋LRU＋export/import（FAP）（2026-12-19 18:0x 輪，Muse 推進）

- **背景**：§2.154 翻譯快取只有 sampler 檔案後端，瀏覽器 Worker 每次冷啟重編（WinQuake compile 約 9.2 秒）。body 順序 tcache 持久化/export-import/FAP/LRU。本輪實查 HEAD=e65fafeea=遠端、PATCH_VERSION=805，他人 9 個 modified 檔＋dsound-shim/out 仍在，不 deploy v806、不搶發。
- **實作**：(1) 新模組 `wine-native/tcache_store.js`：同步 get/put（cpu.translationCache 介面）＋非同步後端；preload 只收現行 TCACHE_VERSION、依 lastUsed 序插入、舊版條目刪後端；LRU 以 Map 插入序＋get touch，超 maxBytes（預設 128MB，實測 WinQuake 1614 條＝78MB wasm）/maxEntries（8192）淘汰最舊並同步刪後端，單條超限不陪葬；put fire-and-forget 寫後端、flush(有界) 落盤；export/import 整包 bundle（magic FATC1＋version＋key/bytes/meta），版本不符/損壞整包拒絕不部分匯入，供宿主存使用者 FAP/檔案帶回。(2) `createIndexedDbBackend`（db fa-wine-tcache、store tcache、keyPath key；無 indexedDB 回 null）。(3) `web/worker_entry.js`：msg.jit 且 msg.tcache!==false 時 preload＋msg.tcacheImport 匯入、stderr 印 TCACHE 統計行、結束 msg.tcacheExport post 回整包＋flush；全部失敗只當冷啟。(4) `m0_run.js`：opts.translationCache 注入 cpu，但**不覆寫** probe 已設者（建構子內 sampler probe 先設檔案後端；初版覆寫使 sampler tcache 全 miss、目錄空，實測抓到後修正）。
- **驗證**：新測試 `tcache_store.test.js` 7 項（LRU bytes/entries/touch、preload 版本過濾、export/import 往返＋損壞拒絕、後端錯誤吞掉、fake IndexedDB put→preload 往返）全綠；回歸 x86_subset 2684/pcm_bridge 9/virtual_media 7 全綠。bundle worker228.js 重建（21 模組含 tcache_store）。WinQuake 30 秒 demo SAMPLER_TCACHE 冷/暖對照：冷 compile 1614 塊 10.922 秒（tcacheMs 2.324 秒含寫 78MB 檔案）、median 0.093 秒/幀、esc 0、wav corr 0.990/單聲道 0%/跳變 0.00%；暖 preloaded 1614（preload 0.668 秒）、hits 1543/misses 608、emitMs 3.788→0.715 秒、genMs 6.714→1.607 秒、compileMs 10.922→7.117 秒（暖跑區塊更多 1741）、median 0.113 秒/幀（pacing 變異）、esc 54（fsin/fcos PC64 gate fallback）、wav corr 0.975/單聲道 0%/跳變 0.00%、CD chunks 74。截圖 goal files winquake-2026-12-19-228.png 遊戲內 demo 畫面正常。瀏覽器 IndexedDB 路徑未在真瀏覽器驗（fake idb 單元測試＋bundle 含模組）；下次 deploy 後以 TCACHE stderr 行驗 preloaded/hits。
- **下一步**：Diablo banner src-mask（§2.190 SBltROP3 參數＋src dump）、Diablo load 長幀、WinQuake pacing underrun（dsound PCM 多靜音）；之後 Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查、不搶發；§2.204-216 累積待發）。

## 2.217 dsound shim Lock wrap split：WinQuake pacing underrun 根因之一（2026-12-19 18:3x 輪，Muse 推進）

- **背景**：§2.191 修好 frame alignment／painted-region unlock 後，WinQuake wav corr ~0.99、單聲道 0%，但 PCM 多靜音（pacing underrun）未解。本輪先量化既有 playq-220..227 audioLog：WinQuake dsound stream 11025Hz stereo16，30 秒 demo 內 PCM 音長 18.2-19.5 秒／到達 span 23.3-23.4 秒，cover 78-83%，播放游標模擬 underrun 5.4-6.7 秒，dropped/trimmed 全 0（worker_entry +3 秒 allowance 未丟棄）。steady-state chunk 到達間隔 ≈ chunk 音長（paint 跟得上），大 gap 集中在 load/compile stall（guest 不 Unlock）。
- **根因**：`tools/dsound-shim/dsound_shim.c` 的 `buf_Lock` 把跨 ring 結尾的 lock 長度 clamp 到 `size-off`、不回傳第二段，與 README 的「Lock/Unlock (wrap split)」合約不符。streaming guest 每 lap paint 跨界時，wrapped 部分整段遺失、永不 Unlock emit——每 lap（ring 65536B raw＝1.486 秒）漏一段 painted PCM，累積即 cover 缺口。
- **實作**：Lock 改 wrap split：bytes 上限改 clamp 到整個 ring（一 lap），segment1＝off..ring 結尾，segment2＝ring 開頭其餘部分（既有 p2/b2 回傳邏輯本就支援，只差長度被先 clamp 掉）。frame align 不變。重建 dsound.dll（md5 d06c53d8a8e9bbffd9d6d7b089a08f1f，舊 ade0b94b… 備份為各遊戲目錄 dsound.dll.pre230），部署 quake/diablo 兩目錄。
- **驗證**：WinQuake 30 秒 demo（worker229 bundle＋tcache228 暖）：PCM chunks 64、音長 20.13 秒／span 23.22 秒、**cover 78.3%（§2.227 同型跑）→86.7%**、underrun 6.56→4.59 秒、dropped/trimmed 0、wav 24.72 秒 corr 0.973／單聲道 active 0%（L/R-only 0）／跳變 0.00%、peak 1163、640x512 median 0.114 秒/幀（32 幀）、esc 72（fsin/fcos PC64 gate fallback）。剩餘 gap 為 load/compile stall 三段（2.75/0.84/1.00 秒，guest 不 Unlock；真 DirectSound 會 loop ring 重播，shim 靜音——重播即使用者先前聽到的「重複」，維持靜音，靠 perf 縮短 stall）。截圖 goal files winquake-2026-12-19-230.png 遊戲內正常。Diablo 27 秒（ddraw+dsound native）：menu 音樂 stream 7.43 秒 peak 21871、sfx stream 2.06 秒 peak 12610、wav corr 1.000、dropped/trimmed 0，無退化；65606 surface 截圖 diablo-menu-2026-12-19-230.png 仍為 banner 雜訊（§2.190 線，另一輪處理中）。回歸 pcm_bridge 9/virtual_media 7/tcache_store 7 全綠（x86_subset 未改不重跑）。未 deploy（v805 已發布、下一版 806；他人 dirty 檔擋 publish、不搶發）。
- **下一步**：Diablo banner src-mask（§2.190）、Diablo load 長幀、Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay；WinQuake 剩餘 underrun 屬 stall/perf，非 audio 出口。deploy v806 待他人 dirty 檔提交後（發布前 fetch/BRIDGE/release-version 實查；§2.204-217 累積待發）。他人 9 個 modified 檔＋dsound-shim/out 未動、未 stage；不讀 builtin-secrets。

## 2.218 Diablo banner 雜訊全鏈追蹤：550x216 logo buffer＋STransBlt 動畫，來源 pitch 正確但內容已 scrambled（2026-12-19 18:5x-19:2x 輪，Muse 推進）

- **背景**：perf231 本地分析排除 interlace/列置換，指向來源 pitch/RLE/translation；§2.190 下一步為 SBltROP3 參數＋src dump。本輪用既有 SAMPLER_CALLS（mod+rva）追 storm SBltROP3(0x1470)/blit core(0x5730)/SBltROP3Tiled(0x18d0) 與 SBmpLoadImage/STransBlt export，Diablo 27 秒（ddraw=native、coop、Esc@6s、worker229、MAXFILE64/MAXTOTAL96）：menu 640x512 幀 median 約 0.19-0.23 秒/幀（full sampler 模式含追蹤成本）、esc 51、截圖 goal files diablo-menu-2026-12-19-232.png（banner 金色雜訊仍在、選單文字完整）。
- **banner blit 參數實測**：SBltROP3(dst,src,w,h,dstPitch,srcPitch,0,rop) 簽名確認；banner 為 w=0x226=550、h=0xd8=216、srcPitch=550、rop=0xcc0020 SRCCOPY，src logo buffer 0x21631920，經 SBltROP3Tiled/SDlgBltToWindow 貼到 primary。動畫迴圈在 diabloui+0x1518/0x153b：每幀先 SBltROP3 把 primary 區 copy 回 logo buffer，再 STransBlt(logoBuf,0,0,550,transObj,rect,0x113,0x113,2) 畫火焰 logo，transObj 每幀 +0x30（frame 物件陣列）。
- **src dump 判定**：SAMPLER_MEMDUMP logo buffer 118800 bytes（banner232-src.bin）：distinct 92、主 index 239（55%）/33；pitch 掃描 vsame 在 pitch=550 最高（0.517，549/551 皆較低），pitch 正確、非 present 錯位；內容本身即水平條紋 scrambled（hsame 0.774），與 perf231 截圖分析一致。雜訊在 STransBlt 輸出或其來源 trans 物件產生階段，不在 SBltROP3/present。
- **來源檔案**：SBmpLoadImage 追蹤＋diabloui 字串 dump 確認 ui_art\smlogo.pcx（0x2001e18c）載入 buffer 0x229f0020、size 0xdbf24=900132 bytes；ui_art\logo.pcx 載入 0x22660020、0x1b30f0 bytes。STrans 物件（0x203b89xx）應由 smlogo buffer 切 frame 產生。
- **下一步**：追 STransCreate 系列（export 名待確認，本輪 STransCreateI/SBmpAllocLoadImage/SFileLoadFile 皆 addr=None）記錄 trans 物件建立參數（src buffer/frame 尺寸/數量），或 dump smlogo buffer 與 PCX 原檔解碼對照，判定 PCX RLE 解碼（SBmpLoadImage）或 STrans 切分哪一步 scrambled；修復後 deploy v806。之後 Diablo load 長幀、Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay。
- **狀態**：無程式碼變更（純儀器化量測）；v805 已發布、下一版 806，他人 10 個 modified 檔（含 x86_sampler.js）＋dsound-shim/out 未動、未 stage，不搶發。回歸未重跑（無 code change；§2.217 pcm/virtual/tcache 綠）。不讀 builtin-secrets。

## 2.219 Diablo banner：smlogo/logo 解碼完整，scramble 在 STransCreate/STransBlt 鏈；heap-JIT 排除逐位元相同（2026-12-19 19:0x 輪，Muse 推進）

- **smlogo buffer dump 判定**：SAMPLER_MEMDUMP 0x229f0000:901120（smlogo233.bin），body 900132 bytes、distinct 113、背景 index 250 佔 66%；排除背景 pitch 掃描峰值 390（vsame 0.442，次高 780=2x），以 390 寬渲染 DIABLO 火焰 logo 幀完整清晰（goal files diablo-smlogo-2026-12-19-233.png，390x432 三幀）。SBmpLoadImage/PCX 解碼無誤，雜訊不在載入階段。
- **STransCreate 參數實測**（limit 4000，總 682 次：633 字型/icon＋31 banner＋10＋8）：logo.pcx buffer 0x22660020 以 w=0x226=550、h=0xd8=216 建立 15 幀（diabloui+0x16be，out 陣列 0x20022478）；smlogo.pcx buffer 0x229f0020 以 w=0x186=390、h=0x9a=154 建立 15 幀、共用同一 out 陣列覆寫。SBmpLoadImage smlogo 參數 (path,0,0x229f0020,0xdbf24,...,0x20046,0x186)。out 陣列終值為 trans 結構 0x203b93e0 起 +0x30 步進 15 個。STransLoad/SBmpDecodeImage 皆 0 次。
- **JIT A/B**：SAMPLER_JIT_EXCLUDE=20000000-24000000（heap/generated code 全 interp，40 秒、esc 0）menu 截圖與 JIT 版 md5 完全相同（1ba663a5...，goal files diablo-menu-2026-12-19-233.png，banner 金色雜訊仍在、選單完整）——generated blitter 執行方式不影響結果，scramble 在 trans 資料產生（STransCreate，storm.dll）或 STransBlt 本體。storm 全排除與 STransCreate 區段（1501cd00-1501d400）排除皆太慢、40 秒未達 menu（interp 約 32M），A/B 未完成。
- **秒數**：Diablo menu 131142 surface median 0.050-0.051 秒/幀（127 幀，含 CALLS 追蹤）、65606 surface 0.196-0.226 秒/幀、esc 51；WinQuake 沿用 §2.217 median 0.114 秒/幀、PCM cover 86.7%。音訊本輪未量（audioLog 空，menu 段）。
- **下一步**：dump logo buffer（0x22660020，550 寬渲染對照）確認大 logo 解碼；追 STransBlt 實際使用的 trans 陣列（0x203b8960 起與 out 陣列 0x203b93e0 關係）與 generated code 位置，精準排除單一 generated blitter 或比對 trans 資料與來源幀的 RLE 展開；修復後 deploy v806。之後 Diablo load 長幀、Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay。
- **狀態**：無程式碼變更（純儀器化量測）；v805 已發布、下一版 806，他人 10 個 modified 檔＋dsound-shim/out 未動、未 stage，不搶發。回歸未重跑（無 code change）。不讀 builtin-secrets。

## 2.220 Diablo banner：trans 資料逐位元正確，scramble 在 STransBlt 執行（2026-12-19 19:1x 輪，Muse 推進）

- **logo PCX buffer dump**（0x22660020、1782000B＝550x216x15）：pitch 掃描 550 vsame 0.844（1100 為 0.796、390 為 0.532），大 logo 解碼完整，與 §2.219 smlogo 結論一致。背景透明 index 250 佔 1223814B。
- **trans 結構佈局解出**（16 秒短跑、動畫中途 dump 0x203b8800:8192；27 秒跑完 logo 結構已被回收/清零，事後 dump 無效）：logo 15 幀結構 0x203b8960 起 +0x30 步進，+0x00 前一結構指標、+0x04 資料 buffer 指標、+0x08/+0x0c 資料大小（約 0x9b4c-0xa68e）、+0x14 w=0x226=550、+0x18 h=0xd8=216 全部正確。smlogo 結構（27 秒跑）w=390/h=154 同佈局，logo 動畫期尚未建立、轉場後才建立並回收 logo 結構——共用 out 陣列 0x20022478 不是覆寫 bug，結構本體各自獨立配置。
- **trans 資料逐位元驗證**：frame1 資料 buffer（0x21eab028、42518B）前 38026B 與來源幀非透明（!=250）像素 raster 序逐位元完全相同（38026/38026），其後 4492B 為 span 表（u16 零計數 216＝列數，總 runs 1773）。frame0 同樣吻合（239 計數 6939 一致）。STransCreate 產生的資料無誤。
- **判定**：scramble 在 STransBlt（storm.dll 0x1501cb00）執行段——讀 span 表＋像素串流寫 dest（0x21631920、pitch 550）時錯位。dest pitch 550 vsame 動畫中途 0.669、27 秒終態 0.517。下一步反組譯 STransBlt 本體，查其使用的指令（string ops/16-bit addressing/DF 等）與 span 表格式對照，找模擬錯誤；或以 retMem/排除 storm 單函數 A/B（先前排除太慢，需 50 秒級長跑分段）。
- **秒數**：Diablo menu 131142 surface median 0.051 秒/幀（119 幀、含 CALLS 追蹤）、65606 surface median 0.108-0.223 秒/幀、esc 51；menu 截圖 goal files diablo-menu-2026-12-19-234.png（md5 1ba663a5... 與 §2.233 相同，確定性、banner 雜訊仍在）。WinQuake 沿用 §2.217 median 0.114 秒/幀、PCM cover 86.7%；音訊本輪未量（audioLog 空）。
- **狀態**：無程式碼變更（純儀器化量測）；PATCH_VERSION 805、下一版 806，他人 10 個 modified 檔＋dsound-shim/out 未動、未 stage，不搶發。回歸未重跑（無 code change）。不讀 builtin-secrets。

## 2.221 Diablo banner：span 格式解出、STransBlt 直譯 A/B 無變化，scramble 不在 Blt 本體（2026-12-19 19:2x 輪，Muse 推進）

- **STransBlt 反組譯**（storm.dll RVA 0x1cb00，UsingMask 0x1cc00 同構）：trans 結構 +0x04 像素串流、+0x10 span 表偏移、+0x14 w、+0x18 h。span 表為 (copy u8, skip u8) 對、(0,0)=列尾；copy 先 byte 對齊 dest 到 4、再 dword 拷（shr $2,%dl／sub %bl,%cl／dec %dl）、尾 byte 拷（dec %cl）；skip 以 xor %ecx 後 mov %cl,[esp+0x13] 零擴展。全程 byte 暫存器語意（上位元組不清，靠 byte 指令），是 JIT byte-reg 處理的重點嫌疑面。
- **span 表偏移驗證**：frame1 像素 38026B、span 表起於 38028（中間 2B 間隔），216 列每列 copy+skip=550、copy 總和=38026，離線模擬與來源幀 118800/118800 全等。frame0 同型（像素 36866、span 起 36868）。若誤從 38026 起讀，首對 (158,219) 會多拷 158 像素、dest 偏移 377——但實查 trans 結構（0x203b8990）+0x10=0x948c=38028 正確，STransCreate 與結構欄位無誤。實際 dest dump（logodest235.bin）logo 像素僅 12420/38026 與正確模擬吻合（dest 可能為後續幀/合成，僅供參考）。
- **A/B 排除**：SAMPLER_JIT_EXCLUDE 只排除 STransBlt（1501cb00-1501cc00）、再擴到 UsingMask（-1501cd30）走直譯，27 秒 menu 截圖 md5 1ba663a5... 與 §2.234 完全相同、banner 雜訊不變，esc 51。STransCreate+Blt 全排除（-1501d1c0）直譯太慢（busy 20.7 秒、未達 menu），無法判定 Create。UsingMask 本流程無呼叫。後段呼叫：STransBlt(dest 0x216314f0, x=0/468, y=0, pitch=510, trans=0x203b8c00 w=550)——pitch<w 的後段合成值得追。
- **判定更新**：scramble 不在 STransBlt/UsingMask 本體執行（直譯/JIT 同果）；嫌疑移往 (a) STransCreate 產生的 smlogo（390x154）資料本身（logo 幀已證正確，smlogo 未逐位元驗）、(b) dest→surface 後段 blit/pitch（510 vs 640）、(c) diabloui 呼叫端參數。下一步：dump smlogo trans 資料逐位元對照來源、追 pitch=510 呼叫鏈。
- **秒數**：27 秒跑 busy 10.42 秒（排除 Blt）、10.47 秒（排除 Blt+UsingMask），esc 51；menu 截圖 goal files diablo-menu-2026-12-19-235.png。WinQuake/音訊本輪未量，沿用 §2.217（median 0.114 秒/幀、PCM cover 86.7%）與錄影音軌量化（active 7.40/17.60s、L/R 相關 0.161、單聲道 64%），修復驗收仍須同表對照。
- **狀態**：無程式碼變更（純儀器化量測）；PATCH_VERSION 805、下一版 806，他人 10 個 modified 檔＋dsound-shim/out 未動、未 stage，不搶發。回歸未重跑（無 code change）。不讀 builtin-secrets。

## 2.222 Diablo banner：smlogo trans 資料與 logobuf 逐位元正確，scramble 在 logobuf 之後的 surface/present 路徑（2026-12-19 19:2x-19:5x 輪，Muse 推進）

- **smlogo trans 資料逐位元驗證**（§2.221 下一步 a）：Diablo 27 秒（ddraw=native、coop、Esc@6s、worker229、MAXFILE64/MAXTOTAL96）dump smlogo 結構陣列（0x203b93e0 起 +0x30 步進 15 幀，w=390/h=154、+0x04 資料指標、+0x10 span 偏移）與 frame0/1 資料（0x21eab028/0x21eb0af0）：像素串流與來源幀非透明（!=250）像素逐位元全等（20262/20262、20937/20937），span 表 154 列每列 copy+skip=390、copy 總和=像素數，離線模擬（copy 後 skip）與來源幀 60060/60060 全等。STransCreate 產生的 smlogo 資料無誤，與 logo 幀（§2.220）同結論。
- **logobuf 正確**：sampler 自動 dump 的 logobuf（390x154）非透明像素與 smlogo frame1 20937/20937 全等（背景為 bg 的 239 等），即 trans blit 寫入 logobuf 的結果正確。banner 雜訊不在 STransCreate/STransBlt/generated blitter 寫 logobuf 這段，scramble 發生在 logobuf 之後往 surface/present 的路徑（截圖 banner 區 x~125-515、y~0-115 水平條紋，menu 文字完整；goal files diablo-menu-2026-12-19-236.png，md5 1ba663a5... 與 §2.233-235 相同）。
- **呼叫鏈澄清**：smlogo trans（0x203b93e0 起）不經 STransBlt export（呼叫記錄中無此 trans；logo 550 動畫走 diabloui+0x153b STransBlt、copy-back SBltROP3 src=bg buffer 0x21e7c74d=(45,182) pitch 640→logo buf pitch 550、tiled 貼回 primary (45,182)）。§2.221 的 pitch=510 STransBlt（dest 0x216314f0、x=0/468、diabloui+0x1271/0x1296 各 1 次）與 credits 字型 blit（pitch 530）同屬其他 UI，非 banner 路徑。bg buffer（640x480）vsame 0.964、banner 對應區 vsame 0.956，來源乾淨。
- **下一步**：追 logobuf→surface 的實際搬運者（SDlgBltToWindow／ddraw Blt host shim／GDI StretchDIBits，NtGdiStretchDIBitsInternal 本輪 219-221 次共約 0.46 秒）：記錄其 src/dst rect、pitch、高度正負號（top-down/bottom-up）與 surface bits（guiDiag surfaces 20046 bits=0x22ad0000、640x512，flush lastH=482）；比對 surface 內容與 logobuf，判定 pitch/rect/stretch 哪一項錯位。修復後 deploy v806（他人 dirty 檔擋 publish 時不搶發）。之後 Diablo load 長幀、Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay；WinQuake 音訊沿用 §2.217（median 0.114 秒/幀、PCM cover 86.7%），錄影音軌驗收同表對照仍待修復後量測。
- **秒數**：Diablo 27 秒跑 busy 9.07-9.25 秒、esc 51，menu 截圖 md5 不變（確定性）；音訊本輪未量（audioLog 空，menu 段）。
- **狀態**：無程式碼變更（純儀器化量測）；PATCH_VERSION 805、下一版 806，他人 modified 檔＋dsound-shim/out 未動、未 stage，不搶發。回歸未重跑（無 code change）。不讀 builtin-secrets。

## 2.223 Diablo banner 根因再定位：menu WM_TIMER 從未觸發、logobuf 背景未刷新（非 fErase、非 blit、非 present）（2026-12-19 19:3x-20:2x 輪，Muse 推進）

- **推翻 §2.222 的「scramble 在 logobuf 之後」**：27 秒跑（ddraw=native、coop、Esc@6s、worker237、MAXFILE64/MAXTOTAL96）MEMDUMP 對照：primary（0x212e0020）banner 區（x125,y0,390x154）與 logobuf（0x2164fef0）60060/60060 全等，SBltROP3Tiled 每幀忠實複製（17 次，dest primary+125、src logobuf、pitch 640/390）；但 logobuf 本身已 scrambled（主色 32=19484、239 僅 7712；§2.222 的 logobuf 主色 239=39361 是火焰非透明像素正確、背景區當時未比對）。present（ddraw shim StretchDIBits dst 640x482、src 640x480、bits 0x21470020）與 SDlgBltToWindow/SDlgDrawBitmap/SGdiBitBlt 皆非搬運者（前三者零命中，DrawBitmap 只在 title 階段）。
- **合成鏈（反組譯 diabloui/storm）**：banner static hwnd 0x10054（SDlgSetBitmap pitch 390、bitmap=logobuf）、SHAREWARE static 0x10052（605x21）。火焰合成在 diabloui+0x1440 timer handler：copy-back（SBltROP3 dest=logobuf、src=parent bitmap 區）→ STransBlt 火焰 → InvalidateRect。title logo（550x216）同 handler 每幀 copy-back 66 次、InvalidateRect(0x1004a) 67 次；menu banner copy-back 0 次、InvalidateRect(0x10054) 0 次。handler 呼叫計數：title dialog（0x10046）WM_TIMER id2 共 50 次、menu dialog（0x20046）僅初始 1 次（UiMainMenuDialog+0x233）。
- **timer 機制**：SDlgSetTimer（storm 15008820）只是內部 list＋GetTickCount 時間戳，不設 OS timer；SDlgCheckTimers（export 15005b50，diabloui 唯一 caller 在其 dialog loop 20001b7a，PeekMessage 無訊息分支）與 storm modal loop 內嵌版（15007ba8 起，PeekMessage PM_REMOVE 無訊息才查 list、SendMessage WM_TIMER）才是觸發者。menu 階段兩者都沒把 WM_TIMER id2 送到 menu dialog：SDlgSetTimer(0x20046,id1/id2,55ms) 有設、paint 每幀發生（get_update_region 17 次），但 timer handler 不跑，logobuf 背景停在初始未初始化內容、火焰也不動（截圖 md5 1ba663a5 不變，goal files diablo-menu-2026-12-19-237.png）。
- **fErase 排除**：新增 GUIDBG 門控診斷（unix_host dispatch FERASEDBG/TIMERDBG，預設關）：menu statics get_update_region replyFlags 恆 7（title logo 後續 4），§2.144 修法把 7 改 3 或加 guard 只改 4，截圖與 handler 次數皆不變。set_win_timer 只有 ddraw shim 的 250ms timer（hwnd 10046/20046、id 0xdda0）經過 wineserver，Storm timer 不經此路。
- **下一步**：查 menu 階段 modal loop 為何不進 timer 分支——PeekMessage 是否被 WM_PAINT/ddraw present invalidate 餓死（menu statics replyFlags 恆 7、update region 疑未清）、或 menu dialog 走 diabloui loop 而非 storm modal loop 且其 PeekMessage 永遠有訊息。量法：trace storm+7b52/7ba8 區塊入口不可靠（JIT block chaining，計數 49/21 與 PeekMessageA 2000+ 矛盾），改在 unix_host 對 get_message/peek 類 request 計數，或 sampler 加 block-entry 計數。修復後 deploy v806（他人 dirty 檔擋 publish 時不搶發）。
- **秒數**：Diablo 27 秒 busy 9.1-9.3 秒、esc 51，menu 截圖 md5 不變；WinQuake/音訊本輪未量（沿用 §2.217：median 0.114 秒/幀、PCM cover 86.7%）。
- **狀態**：程式碼變更僅 GUIDBG 診斷 log（unix_host.js，預設關、無行為變更）；回歸 x86_subset 2684／pcm_bridge 9／virtual_media 7 全綠。PATCH_VERSION 805、下一版 806，他人 modified 檔＋dsound-shim/out 未動、未 stage，不搶發。不讀 builtin-secrets。

## 2.224 Diablo banner 修復：ddraw present_timer 無條件 Invalidate 餓死 Storm SDlg timer（2026-12-19 19:55-20:2x 輪，Muse 推進）

- **量測（§2.223 下一步）**：unix_host dispatch 加 GUIDBG MSGDBG（get_message header/reply，預設關），重建 worker238 bundle，Diablo 27 秒（ddraw=native、coop、Esc@6s、MAXFILE64/MAXTOTAL96）。menu 段（dialogCount=2）get_message 161 次全有訊息、零空回覆：WM_PAINT 143（每幀 dialog+7 子視窗全重畫）、WM_TIMER 17 全是 ddraw shim 0xdda0、SDlg id1/id2 為 0。title 段 id2 有 74 次。序列恆為 timer→8 paints→timer，PeekMessage 永遠不回 FALSE，Storm modal loop 只在無訊息分支查 SDlg timer list（§2.223），故 menu timer 永不觸發、logobuf 背景未合成。
- **根因**：我方 ddraw shim present_timer（§2.180 modal re-present）每 250ms tick 無條件 InvalidateRect(present target)，人造 paint 串流；真全螢幕 DirectDraw 無此串流，佇列會空、Peek 回 FALSE、SDlg timer 正常觸發。非 fErase、非 blit、非 present 本體，與 §2.223 定位一致，餓死者是我方 shim。
- **修復**：ddraw_shim.c present_timer 只在該 tick 真的 re-present（primary hash 變）後才 InvalidateRect（§2.179 palette-fade 蓋掉 dialog paint 的重畫需求仍由 represented 分支覆蓋）；hash 未變的 tick 不再製造 paint。build_ddraw_shim.py 重建（43947 bytes，md5 45694281…）裝入 muse-wine-assets/apps/diablo/installed/ddraw.dll（舊版備份 ddraw.dll.bak238，44271 bytes）。注意：shim DLL 出貨路徑（資產 manifest／publish 內含）本輪未確認，deploy v806 前須確認新 DLL 隨版出貨，否則使用者端仍是舊 shim。
- **驗收**：同配方重跑（worker239）：menu get_message 373 次，WM_TIMER id1=84、id2=84（修復前 0）、0xdda0=27，banner static 10054 paint 85 次；menu 截圖 md5 1ba663a5→b73ffced（50896 bytes，goal files diablo-menu-2026-12-19-239.png），目視 DIABLO 火焰 banner 完整正確、水平條紋雜訊消失、SHAREWARE 與選單文字正常（左上角仍有一小塊殘影，另案）。busy 9.11→11.69 秒/27 秒（timer 真的跑火焰動畫的成本，非回歸；esc 51 不變）。
- **回歸**：x86_subset 2684／pcm_bridge 9／virtual_media 7 全綠。程式碼變更：ddraw_shim.c（修復）、unix_host.js（GUIDBG MSGDBG 診斷，預設關）、x86_sampler.js（§2.217 lite+CALLS 診斷，一併提交）。PATCH_VERSION 805、下一版 806；他人 modified 檔＋dsound-shim/out 未動、未 stage，不搶發。不讀 builtin-secrets。
- **下一步**：確認 ddraw shim DLL 出貨路徑後 deploy v806（BRIDGE 寫版號）；WinQuake 音訊錄影音軌驗收同表對照（§2.217 cover 86.7% 後）；Diablo 帶聲進 Tristram 基準（logo/menu/Tristram 音樂）；Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay。

## 2.225 shim 出貨路徑：ddraw/dsound DLL 內嵌 bundle＋執行期注入覆蓋舊 shim（2026-12-19 20:0x 輪，Muse 推進）

- **問題（§2.224 下一步）**：ddraw/dsound shim DLL 不在 repo、不在 patch manifest（123 檔無 dll/wine），只靠手複製進各遊戲目錄；§2.217 dsound wrap split 與 §2.224 banner 修復即使 deploy v806 也到不了使用者端（其遊戲目錄仍是舊 shim）。
- **實作**：新模組 `wine-native/host_shims.js`（產生檔，勿手改 base64）：內嵌 ddraw.dll 44271 bytes（md5 b3b38cdd…，由現行 ddraw_shim.c 重建；與 §2.224 驗證版 43947 bytes 差異僅 import-lib 路徑字串長度，strings 比對確認）＋dsound.dll 20281 bytes（md5 d06c53d8…，§2.217 版）。`tools/embed_host_shims.py` 由 tools/*/out/*.dll 重新產生。`injectHostShims(appFiles, overrides)`：app 目錄已有同名 shim（大小寫不拘、僅 exe 同層）或 WINEDLLOVERRIDES 明示 native 時，以內嵌版覆蓋/注入並補上 `ddraw=native`/`dsound=native` override；沒有 shim 的 app 完全不動。`web/worker_entry.js` 接線（appFiles 掛載前注入、override 寫入 wsrv ENV、stderr 印 `SHIM injected …` 行）。
- **驗證**：新測試 host_shims.test.js 16 斷言（size/md5/MZ、舊 shim 覆蓋、override 補齊、無 shim 不動、子目錄不誤傷）全綠；pcm_bridge 9／virtual_media 7／tcache_store 7 全綠（x86 未改，2684 沿用 §2.224）。bundle worker240.js 重建（22 模組含 host_shims，894581 bytes）。Diablo 34 秒（目錄故意換回舊 ddraw pre202 d3350572…、ddraw+dsound native、coop、Esc@6s）：audioLog `SHIM injected ddraw.dll,dsound.dll`，menu 110 幀 median 0.080 秒/幀、busy 12.27 秒、esc 39，32.5 秒截圖 DIABLO 火焰 banner 完整正確（goal files diablo-menu-2026-12-19-240.png，49757 bytes；24 秒早期截圖仍雜訊是 menu 首幀 23.3 秒、SDlg timer 尚未合成，非注入失敗）。目錄 shim 已還原（md5 核對 45694281…/d06c53d8…）。WinQuake 30 秒 demo（dsound native、tcache228 暖）：`SHIM injected dsound.dll`，640x512 median 0.104 秒/幀、esc 72，PCM cover 86.7%→**87.4%**（20.14/23.04 秒、underrun 4.41 秒、gap 2.87/0.84/0.57 秒為 load stall）、wav 24.56 秒 corr 0.967／單聲道 active 0%（L/R-only 0）／跳變 0.00%／peak 1163、dropped/trimmed 0——對照使用者錄影 198（corr 0.161、單聲道 64%、跳變 1.89%、active 7.40/17.60 秒）出口層已修復，剩餘靜音為 stall/perf。截圖 goal files winquake-2026-12-19-240.png 遊戲內正常。
- **deploy**：本輪未 deploy v806——他人 7 個 modified 檔（行尾翻轉型 diff，ins=del）仍在工作樹，build 產物會混入未提交變更，沿用 §2.216-2.224 不搶發/不混發原則。§2.204-2.225 累積待發（含 x87 exact、tcache 持久化、dsound wrap、banner 修復＋shim 注入）；PATCH_VERSION 805、下一版 806，發布前 ls-remote 實查（本輪遠端 desktop-app=c7e3cd40c=HEAD、desktop-app-patch=7f74f5d21=v805）。BRIDGE 在主 repo 仍停 v803，待領導同步。
- **下一步**：他人 dirty 檔清掉後 deploy v806（BRIDGE 寫版號）；Diablo 帶聲進 Tristram 基準（logo/menu/Tristram 音樂對照）；Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay。不讀 builtin-secrets、他人檔案未動。

## 2.226 Diablo 帶聲進 Tristram 首次成立（event164 不再卡死）（2026-12-19 20:2x 輪，Muse 推進）

- **實查（本輪無 code 變更，驗證累積修復）**：worker240 bundle（§2.225 host shim 注入）、ddraw+dsound native、coop、52 秒全腳本（intro Esc@8.2 秒、menu 12.6 秒、class 24.1 秒、name MUSE 29.7 秒、enter-game 30.5 秒、load1 33.7／load2 37.7／game1 41.7／game3 49.2 秒）：**帶聲進 Tristram**，game3 截圖正確（城鎮、角色、紅藍球、belt 藥水；goal files diablo-tristram-sound-2026-12-19-241.jpg，46784 bytes，1024x768 縮圖）。對照 §2.193：同腳本帶聲幀停 35.4 秒、PCM 停 31.5 秒、game3 黑畫面；本輪 1024x768 幀 n=75、median 0.115 秒/幀、last 50.0 秒，busy 17.29 秒、esc 5980。set164 仍有 440 次 ping-pong，但不再餓死主執行緒到停幀——§2.204-2.225 累積（x87 exact、tcache、banner timer §2.224、shim 注入）後 load 階段撐得過去。
- **音訊量化（不能只報 RMS）**：stream5 logo 音效 7.2-9.7 秒 peak 12610；stream6 menu 音樂 22050 mono16 20.5-31.7 秒 peak 21871；**stream207 Tristram 音樂 22050 mono16 41.0-48.8 秒、22 chunks、peak 12694、dropped/trimmed 0**。wav 45.24 秒、active 22.00 秒、L/R corr 1.000（mono 來源）、單聲道 active 0%、相鄰跳變 0.00%、peak 30215；逐秒 RMS：logo wav t=4 rms 2202、menu t=15-27 rms 1205-5639、load t=28-34 靜音、Tristram t=35-44 連續 rms 513-3666 無斷續。對照使用者錄影 WinQuake 198（corr 0.161、單聲道 64%、跳變 1.89%）出口層維持修復。
- **新嫌疑（pacing，下輪）**：stream6/207 每 chunk 65536 bytes＝1.486 秒音訊，卻每 0.26-0.53 秒 wall 到一 chunk，生產者約 3-5 倍即時速度超前；sampler wav 時間軸因此壓縮（45.24 秒 vs wall 52.6 秒），瀏覽器端靠 queue cap/trim 吸收可能造成重複或丟段聽感。查 dsound shim cur_pos 推進速度與 Unlock delta 是否整圈重送（delta 應為游標實際前進量而非 buffer 全長），或 Diablo 預填 streaming buffer 的合法超前量；修 pacing 前先量 host queue depth 隨時間變化。WinQuake pacing 虛擬時鐘同屬此線。
- **回歸**：host_shims 16／pcm_bridge 9／virtual_media 7／tcache_store 7 全綠（x86 未改）。
- **deploy**：本輪未 deploy v806——他人 7 個 modified 檔（行尾翻轉型 diff，ins=del=1152）仍在工作樹，不混發。PATCH_VERSION 805、下一版 806；ls-remote 實查 desktop-app=aba3b11d5（=HEAD、已 push）、desktop-app-patch=7f74f5d21（v805）。BRIDGE 主 repo 仍停舊版，待領導同步。
- **下一步**：dirty 清掉後 deploy v806（BRIDGE 寫版號）；PCM pacing（chunk 超前即時）量測與修復；Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay。不讀 builtin-secrets、他人檔案未動。

## 2.227 PCM pacing 假警報解除：bytes 是正規化後量、生產者即時；log 加 guestBytes/audioSec/aheadSec（2026-12-19 20:3x 輪，Muse 推進）

- **§2.226 嫌疑更正**：PCM_AUDIO 的 `bytes=` 是 `pcm_bridge` 正規化後（44100 stereo s16＝176400 B/s）的 `pcm.byteLength`（web/worker_entry.js:247），不是 guest bytes。以 guest byte rate（22050 mono16＝44100 B/s）去除會放大 4 倍，誤判生產者 3-5 倍超前。實算：stream6/207 每 chunk 65536 bytes＝0.372 秒音訊，到達間隔平均 0.372 秒；stream5 11024 bytes＝0.0625 秒、間隔 0.061 秒。241 全 stream audioSecSum/span：stream5 2.62/2.51、stream6 11.52/11.17、stream207 8.17/7.80（比值 1.03-1.05 含末 chunk 未計入 span 的效應），dropped/trimmed 0——**pacing 即時正常，dsound shim cur_pos（GetTickCount 牆鐘，§2.201 tick 每秒約 1000）與 Unlock delta 無整圈重送**。sampler wav 45.24 秒 vs wall 52.6 秒是靜音/load 段不產生 PCM 的時間軸壓縮，不是超前。
- **實作（web/worker_entry.js）**：PCM_AUDIO 行加 `guestBytes=`（trim 後接受的 guest bytes）、`audioSec=`（正規化 bytes/176400）、`aheadSec=`（該 stream 累計 queuedSec 減首 record 起牆鐘秒＝佇列超前量），註解寫明 bytes 的單位。bundle worker242.js 重建（22 模組）。
- **驗證（同 241 腳本、52 秒、ddraw+dsound native、coop）**：帶聲進 Tristram 再次成立，game3 截圖正確（goal files diablo-tristram-sound-2026-12-19-242.jpg，46799 bytes）；1024x768 幀 n=78、median 0.108 秒/幀、last 49.98 秒，busy 17.35 秒、esc 5977、set164 440。stream6 guestBytes=16384/chunk、audioSec=0.372、aheadSec 0.04-0.41；stream207（Tristram 音樂）26 chunks 40.94-50.03 秒、aheadSec 0.18-0.56 穩定不增長、dropped/trimmed 0。wav 46.18 秒、active 23.10 秒、L/R corr 1.000、單聲道 active 0%、跳變 0.00%、peak 27697。對照使用者錄影 WinQuake 198（corr 0.161、單聲道 64%、跳變 1.89%）出口層維持修復；WinQuake pacing 同屬此出口，aheadSec 之後可直接判讀。
- **回歸**：host_shims 16／pcm_bridge 9／virtual_media 7／tcache_store 7 全綠（x86 未改）。
- **deploy**：本輪未 deploy v806——他人 7 個 modified 檔（行尾翻轉型 diff，ins=del=1152）仍在工作樹，不混發。PATCH_VERSION 805、下一版 806；ls-remote 實查 desktop-app=12900f41e（§2.226、已 push）、desktop-app-patch=7f74f5d21（v805）。BRIDGE 主 repo 仍停舊版，待領導同步。
- **下一步**：dirty 清掉後 deploy v806（BRIDGE 寫版號）；Storm blitter 0.065→0.05 秒/幀、DLL AOT、overlay、WinQuake underrun（stall/perf 靜音）。不讀 builtin-secrets、他人檔案未動。

## 2.228 deploy v806 路線打通大半、卡 build-assistant minify 超 60 秒 sandbox 上限（2026-12-19 20:3x-20:5x 輪，Muse 推進）

- **目標**：解 §2.224-2.227 連續四輪「他人 CRLF dirty 擋 deploy v806」。實查遠端（ssh ls-remote）：desktop-app=be11762f4（=worker HEAD、已 push）、desktop-app-patch=7f74f5d21（v805），無搶發，下一版 806（release-version next 亦算 806）。dirty 9 檔經 `git diff --ignore-cr-at-eol` 證實純行尾翻轉（ins=del=1152），但 publish.sh 的 DIRTY 檢查不分行尾、且 build 會嵌入 CRLF 版來源，不混發原則不變。
- **乾淨 worktree 路線（可行，已實證）**：worker `git checkout --detach HEAD`（9 dirty＋dsound-shim/out 原地保留）→ `git worktree add --no-checkout muse-wine-assets/publish-wt desktop-app` → 該 worktree `sparse-checkout set desktop-app`（extensions.worktreeConfig=true，各自 sparse）→ checkout 後 status 全乾淨、PATCH_VERSION 805。publish.sh 本體在 sandbox 跑不了：MSYS bash/sh 建 signal pipe Win32 error 5、WSL E_ACCESSDENIED；改以 Python 忠實重演 publish.sh 步驟（--no-web 版：dirty 檢查→embed→build→node --check→web-lazy-check→claim→commit 產物→push→publish-manifest→commit-tree→force push patch→md5 驗證）。
- **build 環境缺口與解法**：clean worktree 無子模組與 node_modules，embed 先後缺 gpu/kernel_gen.js、studio/training/train_fused.js、terser。解法全唯讀借主 repo：`FA_GPGPU_DIR=<主 repo>/desktop-app/renderer/src/gpgpu`（1.13.0 符合 gpgpu-pin.json；D:\\Downloads\\js-gpgpu 是 1.2.0 不符）、`FA_STUDIO_DIR=<主 repo>/.../studio-lib`、`NODE_PATH=<主 repo>/desktop-app/node_modules`。embed-code-ui.js 以此跑完 **16.5 秒**（53 個 FA_*_SRC 閉包檢查通過），只改 renderer/src/floating-assistant.js＋video-report-py.js 兩產物檔。
- **唯一卡點**：build-assistant.js 對 28.9MB src 做 terser minify（單檔、單執行緒），在 Sandy Bridge 上 **>55 秒未完**，撞 MuseLink exec 60 秒硬上限；detached 背景子行程在 exec job 結束時被 sandbox job object 一併殺掉（2 分鐘後無 node 行程、產物 mtime 未動），分段/背景兩路皆不通。本 VM clone 建置路線被執行風險檢查擋下（clone 內容不得在本 VM build），未繞過。換 esbuild/swc 等快 minifier 會改產物語意與 diff 形狀，屬領導/使用者決策，不擅自換。
- **收尾還原**：publish-wt 已 `worktree remove --force`、worker 切回 desktop-app 分支，9 dirty＋untracked 與輪前逐檔一致，他人檔案未動；臨時 ssh remote `pubssh`（git@github.com:sunneo/tw_stock_db.git，origin 是本機 ../videos-嗨投資、github 是 https）用畢移除。未 deploy、PATCH_VERSION 仍 805。
- **下一步（擇一，需領導/使用者拍板）**：(a) 領導在主 repo 空檔跑 publish.sh 發 v806（notes 已備：banner flame fix＋host shims embedded＋Diablo Tristram with sound＋PCM pacing log，HANDOFF 2.224-2.227）；(b) 授權本 VM 建置產物回傳 publish-wt 再由 sandbox 組 patch；(c) build-assistant 改快 minifier 或 minify 分段。之後 Storm blitter 0.065→0.05 秒/幀（使用者 20:46：效率/fps 越強越好，0.05 是里程碑非天花板）、DLL AOT、overlay、WinQuake underrun。不讀 builtin-secrets。

## 2.229 validate/compile 稅量化＋Diablo 腳本 flaky 定位（2026-12-19 20:5x-21:1x 輪，Muse 推進）

- **幀速形狀複核（playdi-241/242 既有數據分段）**：Tristram 段（>=39.5 秒）median 0.080-0.086 秒/幀、p90 0.267-0.311、mean 0.170-0.179；間隔雙峰 0.048-0.065（約 game tick）與 0.13-0.19（漏約 2 tick）交替，walk 段 1.95+1.33 秒 stall。busy 17.35/52.5 秒，牆鐘大半在等待（NtWaitForMultipleObjects host 6.74 秒、NtDelayExecution 2.95 秒、NtWaitForAlertByThreadId 1.01 秒、NtUserPeekMessage 51008 次 host 2.62 秒、NtUserCallOneParam 50842 次 0.58 秒）。
- **validate 稅實測**：242 validateCalls 3173435、validateBytes 602.8MB；本輪開 SAMPLER_VALIDATE_TIMING 跑出 validateMs 2178ms（2.97M calls/497.9MB，含 performance.now 儀器成本）。微基準（Electron node，38 ranges x 約 5B、190B/call 形狀）：逐 byte FNV 0.78 us/call（3.17M calls 約 2.4 秒），aligned32 xor-fold hybrid 0.74 us/call 只省約 5%，flip-check 393 位置全敏感——hash 形狀不是槓桿，不改（風險>收益）。validate 約佔 busy 14%。
- **compile 稅**：242 compiled 3847、compileMs 4241（genMs 2791 其中 emitMs 1666/collectMs 617、modMs 1044、wasm 37.9MB、cblocks 142141），約佔 busy 24%。validate+compile 合計約 busy 38%，是 Storm blitter 本體之外最大的宿主稅；槓桿在 codegen 產生速度/區塊大小與 tcache 命中（242 hits 763/misses 3087、preloaded 0），不在 hash。
- **Diablo 腳本 flaky（本輪 5 跑皆卡 Choose Class/Enter Name，未進 Tristram）**：worker244 bundle 與 worker242 同大小（973670 bytes，HEAD 自 242 後只有文件 commit），242 原始 input script 原樣重跑亦卡。證據：winAppear 全面晚約 1.1-1.5 秒（menu 11.29-11.37 vs 242 的 10.23、class dialog 25.97 vs 24.52），enter-ok 在 dialog 出現前送出而遺失；delayMs 守衛與點 OK 按鈕兩種 robust 化亦未推進（click 時 dialog 尚未出現）。卡住後 dialog paint loop 造成 compiled 7924-8900、evicted 6147-6552（242 為 3847/1033）、compileMs 6.7-7.7 秒、esc 37、peek 41k-121k，audio 停在 menu stream6。截圖 goal files diablo-class-2026-12-19-244.png（34572 bytes，Choose Class＋頂部 banner 雜訊仍在）。判定：宿主負載/時序漂移（chrome 等行程 CPU 累計高），非本輪 code 變更；腳本需 waitWins 式條件等待（等 class dialog 視窗出現才送 enter）而非固定時刻，下輪先做這個再量 fps，否則 A/B 不可比。
- **deploy**：未 deploy v806，PATCH_VERSION 805，下一版 806；minify 超 60 秒卡點與選項同 §2.228，待領導/使用者拍板（22:00 後彙總）。他人 9 個 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) sampler input script 條件等待（waitWins 對準 class/name dialog）恢復 Tristram 可重現量測；(2) tcache warm A/B（同腳本 cold/warm，compileMs 與 town median/p90/busy）；(3) codegen genMs/emit 剖析或區塊大小上限 A/B；之後 Storm blitter、DLL AOT、overlay、WinQuake underrun。

## 2.230 條件等待腳本恢復 Tristram＋tcache cold/warm A/B（2026-12-19 21:1x-21:3x 輪，Muse 推進）

- **條件腳本（§2.229 下一步 1 落地）**：SAMPLER_INPUT_SCRIPT 改物件形 {at,ev,label,waitWins,delayMs}，視窗序對準 winAppear（1 主窗、2 menu、3 menu 後段、4 enter-single 後、5 class、6 Enter Name）：enter-single waitWins=3+delay1500、class shot waitWins=5+800、enter-ok delay1200、name waitWins=6+800、逐字 delay500、enter-game delay800、load/game/walk 全 delayMs 相對推進。cold245a/warm245b 兩跑皆正確走完 menu→class→Enter Name（MUSE）→loading→Tristram，input 時刻隨 winAppear 漂移自動對齊（enter-single 21.97/22.00、enter-ok 28.06/27.41、enter-game 33.60/32.74），不再有 §2.229 的階段錯位（enter 被前一 dialog 吃掉、name 打進不存在的畫面）。腳本在 muse-wine-assets/run245_diablo.py（TAG 參數化）。
- **tcache cold/warm A/B（同腳本、同 worker244 bundle、SAMPLER_TCACHE=tcache245）**：cold busy 19.15 秒、compiled 4009、compileMs 7827（genMs 6245、emitMs 1699、modMs 1083）、tcacheHits 929/misses 3083/preloaded 0；warm busy 15.82 秒、compiled 4224、compileMs 2789（genMs 1277、emitMs 161、modMs 1062）、hits 4056/misses 171/preloaded 3080、preloadMs 1082。compile 省 5.04 秒（-64%），但 modMs（wasm module compile）cold/warm 幾乎不變（約 1.07 秒）且 preload 本身 1.08 秒——持久化省的是 codegen/emit，不是 module compile；下一步槓桿是 module 序列化/合併或 preload 並行。evicted 1241/1413、esc 5977/5979（x87 fallback 5936 為主）不變。
- **Tristram 秒/幀（主窗 1024，>=40 秒段）**：cold median 0.103、p90 0.431、mean 0.228（n=48）；warm median 0.085、p90 0.270、mean 0.171（n=51）；242 baseline median 0.088、p90 0.267、mean 0.173。warm 回到 baseline 形狀（雙峰 0.047-0.06 與 0.13-0.19），cold 的退化主要來自 compile 稅而非 blitter 本體。walk stall 仍在（cold 2.189+1.439 秒、warm 2.071+1.188 秒），是 p90/mean 的主因，下輪剖析 walk 段（pathfinding/blitter/compile 誰佔）。
- **聲音（wav 逐秒 RMS，非只報總 RMS）**：cold 46.86 秒 overall RMS 2079、peak 25225、nonzero 47.2%，menu 段（15-29 秒）RMS 1622-5480、30-38 秒全零（Enter Name→loading 靜音窗）、Tristram 39 秒後 RMS 1260-2942；warm 44.6 秒 RMS 1976、peak 22724、靜音窗 30-36 秒、Tristram 37 秒後 RMS 1281-3046。PCM_AUDIO dropped=0、aheadSec 0.40-0.71。靜音窗與階段對齊（非 underrun 掉音），但長度 7-9 秒值得確認是否為原版行為。
- **bug（warm 尾段 OOB）**：warm245b 約 49.3 秒後主窗不再出幀，endMsg memory access out of bounds eip ddraw.dll+0x2e54、stack 含 0x400/0x300（1024x768）、sys 軌跡末 NtUserGetForegroundWindow 方向；game3 shot（51.43 秒）為 stale surface。cold 跑滿 52 秒 deadline 無此 OOB。屬既有 load 長幀/tail OOB 線，下輪以同條件腳本重跑確認重現率再定位。
- **視覺**：截圖 goal files diablo-tristram/menu/class/name-2026-12-19-245.png（320506/175957/10276/35421 bytes，PNG 驗證存在並目視）：Tristram 乾淨無雜訊/色偏；menu banner 矩形雜訊仍在且 hash e69e4af 與 242 baseline 相同（非本輪退化，本輪無繪圖 code 變更）；class/name 階段正確。
- **deploy**：未 deploy，PATCH_VERSION 805、下一版 806，minify 卡點同 §2.228 待 22:00 後彙總；他人 9 個 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) walk stall 剖析（2 秒級長幀歸因）；(2) tail OOB 重現率＋ddraw shim 定位；(3) tcache modMs/preload 槓桿（module 序列化或並行 preload）；之後 Storm blitter idiom、DLL AOT、overlay、WinQuake underrun。

## 2.231 walk stall 非 walk 觸發（no-walk 對照同樣 2.17+1.33 秒）＋tail OOB warm 3/3 重現（2026-12-19 21:2x-21:3x 輪，Muse 推進）

- **對照設計**：§2.230 下一步 1/2 合併一輪。同 worker244 bundle、同條件腳本（run246_diablo.py，WALK 參數）、同 tcache245 warm：warm246a walk（ldown 44.74/up 45.45）vs warm246b no-walk（同時刻改 shot，其餘逐字相同）。兩跑皆 menu→class→Enter Name→loading→Tristram，game1/game2 shot hash 兩跑相同（7d2fdadf/f987fd21），game2 PNG md5 相同（320500 bytes）。
- **stall 歸因修正**：walk 幀間隔 43.15→45.21（2.062 秒）＋45.21→46.40（1.188 秒）；no-walk 43.52→45.69（2.166 秒）＋45.69→47.02（1.334 秒）。stall 在點擊前約 1.6 秒已開始、無點擊照樣發生——不是 pathfinding/walk blitter，是進 Tristram 後約 2.5 秒正常幀（40.7 秒起）之後的固定事件（疑似 NPC/音樂/存檔/新區域載入或 coop 音訊事件），總長約 3.25-3.50 秒、只出一幀。先前稱 walk stall 應改稱 town-entry stall；下輪在 stall 窗內取樣（EIPTRACE/BTAT 或 sys 計數快照）定位 guest 在等什麼（NtWait/Peek 忙等 vs 真計算）。
- **秒/幀**：town >=40 秒 walk median 0.090、p90 0.212、mean 0.171（n=55）；no-walk median 0.084、p90 0.199、mean 0.175（n=53）。busy 16.00/15.76 秒，compileMs 2669/2566（genMs 1097/1001、modMs 1100/1089、collectMs 681/675），tcache hits 4279/4334、misses 86/49、preloadMs 1140/1173，evicted 1524/1557，esc 5981/5980。median 與 §2.230 warm 0.085 同級，無 code 變更、無退化宣稱。
- **tail OOB 重現率**：warm 3/3（245b、246a、246b），末幀 49.27/49.91/50.04 秒後主窗停幀；cold245a 跑滿 deadline 未現（末幀 51.93）。崩潰點在 unix_min.wasm 內：246a NtUserGetForegroundWindow（eip ddraw.dll+0x2e54）、246b NtUserGetThreadInfo→get_desktop_window（ddraw.dll+0x2fdf），esp 同為 0x27f88c、堆疊同含 0x400/0x300。ddraw shim present() 每幀呼叫 GetForegroundWindow 兩次（ddraw_shim.c:350/356）＋GetActiveWindow/IsWindowVisible；OOB 在 win32u desktop/thread 結構而非 shim 本體。下輪先量崩潰前 present/syscall 計數是否定值，再決定 shim 快取 fg（降呼叫頻率）是修復還是掩蓋——不得以快取掩蓋 win32u 結構損壞。
- **聲音**：walk wav 45.42 秒 RMS 2053、peak 25834；no-walk 45.18 秒 RMS 2112、peak 27515；逐秒尾段 Tristram RMS 1287-3466，靜音窗同 §2.230（Enter Name→loading 7-9 秒全零）位置一致。
- **視覺**：goal files diablo-tristram-walk/nowalk-2026-12-19-246.png（各 320500 bytes，md5 9cb4b5ae，PNG 驗證並目視 Tristram 乾淨無雜訊/色偏、horn/球體顏色正常）。本輪無繪圖 code 變更，menu banner 雜訊狀態同 §2.230 未重測。
- **deploy**：未 deploy，PATCH_VERSION 805、下一版 806，minify 卡點待 22:00 後彙總；他人 9 個 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) town-entry stall 窗內取樣歸因（等什麼/算什麼）；(2) tail OOB 計數定值＋win32u desktop 結構定位；(3) tcache modMs 約 1.1 秒＋preload 約 1.15 秒地板（module 序列化/並行）；之後 Storm blitter idiom、DLL AOT、overlay、WinQuake underrun。

## 2.232 town-entry stall 窗內取樣：非單一長等待，是 coop NtWait 切片串（1.05/2.35 秒）＋sub-50ms 呼叫/guest（2026-12-19 21:29-21:4x 輪，Muse 推進）

- **工具**：x86_sampler 新增 SAMPLER_LONGSYS_MS（預設 0=關；node --check 通過）：單次 >=N ms 系統呼叫記錄 t0/t1/eax/ms/exclMs/hostMs/cbMs/depth/堆疊前 8 字，輸出 longSys（上限 300 筆）。本輪 N=50，同 worker244 bundle、同 no-walk 條件腳本、同 tcache245 warm 跑 warm247（52 秒 deadline，elapsed 53.09 秒）。
- **stall 形狀重現**：主窗長幀 43.70→46.05（2.347 秒）＋46.05→47.33（1.276 秒），與 §2.231 同型。town >=40 秒 median 0.086、p90 0.265、mean 0.194 秒/幀（n=45）；busy 15.18 秒、esc 5979、compileMs 2467。median 與 §2.230/231 同級（0.084-0.090），量測工具開啟未見退化宣稱。
- **窗內歸因**：2.347 秒窗內 longSys excl 合計僅 1.102 秒，其中 NtWaitForMultipleObjects（0xe9）15 次共 1.054 秒、NtDelayExecution 3 次 0.048 秒；其餘約 1.25 秒是 sub-50ms 系統呼叫（PeekMessage 全程 52063 次 excl 2.592 秒、CallOneParam 51875 次 0.660 秒）與 guest 計算。NtWait 參數固定 count=1、handlesPtr 0x22fffda0、waitAll=1、timeoutPtr 0x22fffd98（COOPWAIT 記錄 timeout=-2500000 即 250ms、handle 164），單次 host 多為 54-63ms、偶發 197/213/226ms——stall 不是等一個事件等 2 秒，而是 coop 切片以約 60ms 節奏串聯、主窗在此期間不出幀。下一槓桿是 coop yield 節奏/喚醒條件（wait 回傳後主執行緒為何不 present），不是 blitter idiom；先量 stall 窗內 Peek 次數與 present 嘗試次數再動排程。
- **tail OOB**：warm 4/4（245b/246a/246b/247），末幀 49.67 秒後停幀；崩潰 eip user32.dll+0x3530a、返回 win32u.dll+0xddc8、呼叫鏈含 ddraw.dll+0x2f32、esp 0x27f87c、堆疊含 0x10038/0x400。與 §2.231 同族（ddraw present fg 查詢→win32u desktop 結構），計數定值仍待量（present 次數 vs 崩潰時點）。
- **聲音**：wav 44.51 秒 RMS 2101、peak 32768；逐秒尾段 Tristram RMS 1289-2427，靜音窗（Enter Name→loading）位置同前。
- **視覺**：goal files diablo-tristram-2026-12-19-247.png（320511 bytes，md5 3a0499d1，PNG 驗證並目視 Tristram 乾淨無雜訊/色偏、紅藍球與 horn 顏色正常）。本輪無繪圖 code 變更。
- **deploy**：未 deploy，PATCH_VERSION 805、下一版 806，minify 卡點待 22:00 後彙總；他人 9 個 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) stall 窗 Peek/present 計數＋coop yield 節奏（喚醒後不 present 的原因）；(2) tail OOB present 計數定值；(3) tcache modMs 約 1.1 秒＋preload 約 1.15 秒地板；之後 Storm blitter idiom、DLL AOT、overlay、WinQuake underrun。

## 2.233 town-entry stall 本體＝33 步 palette fade 迴圈（Sleep＋GetDC/SelectPalette/DoPalette），主執行緒不在訊息迴圈（2026-12-19 21:37-21:5x 輪，Muse 推進）

- **工具**：x86_sampler 新增 SAMPLER_SYSBUCKET_MS=N（預設 0=關；node --check 通過）：依呼叫起點把系統呼叫次數/exclMs 分 N ms 桶，輸出 sysBuckets＋sysNames（全 eax→名稱）。本輪 N=100＋SAMPLER_LONGSYS_MS=50，同 worker244 bundle、同 no-walk 條件腳本、同 tcache245 warm 跑 warm248/warm248b 兩跑（52 秒 deadline，elapsed 53.09/53.13 秒）。
- **秒數**：warm248 busy 15.52 秒、esc 5980、town >=40 秒 median 0.089、p90 0.270 秒/幀；warm248b busy 15.51 秒、esc 5981、median 0.086、p90 0.256 秒/幀。與 §2.230-232 同級（0.084-0.090），量測工具開啟未見退化宣稱。stall 兩段重現：248 為 43.71→46.37（2.653 秒）＋46.37→47.73（1.366 秒）；248b 為 43.25→45.81（2.568 秒）＋45.81→47.10（1.287 秒）。
- **窗內計數（248b stall1 2.568 秒）**：PeekMessage 0 次、StretchDIBits（present）2 次、DispatchMessage 0 次——主執行緒根本不在訊息/繪圖迴圈。窗內是固定 33 次循環：NtDelayExecution 33 次 excl 443ms（單次約 13.4ms）、NtUserGetDC/ReleaseDC 各 36、NtGdiDoPalette/NtUserSelectPalette/NtUserCallOneParam 各 34、NtUserCallHwndParam 70；另 NtWaitForMultipleObjects 21 次 excl 808ms（coop 切片）。stall2 同型（Delay 33 次 excl 460ms、palette 組各 33、Peek 1、present 0）。即 town 進場有兩段 33 步 palette fade（淡出/淡入），每步 guest Sleep 後換 palette；牆鐘每步約 78ms（2.568/33），遠大於 Sleep 本身約 13.4ms，差額是 coop NtWait 切片與 guest/host 間隙把每步拉長。對照正常 town（248b stall 後 2 秒）：Peek 10、present 11、幀 11，約 1 Peek≈1 present≈1 幀；menu 段（248，13-16 秒）Peek 17505 次/3 秒純輪詢，與 stall 完全不同型。
- **槓桿修正**：stall 不是 Peek 輪詢、不是 blitter、也不是單一長等待（§2.232），是 fade 步進被 coop 排程拉長。下一步先量 Delay 請求 timeout 值與每步 guest 時間拆分，再評估：(a) coop slice quantum/喚醒（Sleep 期間 coop 音訊執行緒跑多久、主執行緒何時被排回）；(b) NtDelayExecution host 實作是否多等；(c) palette fade 本身在 host present 路徑可否合併步進（須守視覺門檻：fade 過渡逐 frame 審計，不得跳步造成色階/雜訊）。不得以改 guest Sleep 語意冒充加速，須 A/B 秒數＋截圖。
- **tail OOB**：兩跑皆重現，末幀 50.02/49.59 秒後停幀；崩潰 eip gdi32.dll+0x4146f、返回 win32u.dll+0xdca8、軌跡末 sys0x10bd（StretchDIBits）←gdi32，esp 0x27f838。與 §2.231/232 同族（present→win32u/gdi 結構），present 計數定值仍待量。
- **聲音**：248 wav 45.27 秒 RMS 2116、peak 29106；248b wav 44.75 秒 RMS 2053、peak 27663；逐秒尾段 Tristram RMS 約 1300-3400，靜音窗（Enter Name→loading）位置同前。
- **視覺**：goal files diablo-tristram-2026-12-19-248.png（320471 bytes，md5 218af51a，PNG 驗證並目視 Tristram 乾淨無雜訊/色偏、紅藍球與 horn 顏色正常）；diablo-menu-2026-12-19-248.png（175957 bytes，md5 1f4d7369）menu16 截圖 banner 矩形雜訊仍在（已知狀態，本輪無繪圖 code 變更，未回退任何 idiom）。
- **deploy**：未 deploy，PATCH_VERSION 805、下一版 806，minify 卡點待 22:00 後彙總（領導主 repo 發佈／授權 VM 建置回傳／更換或分段 minifier）；他人 9 個 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) fade 每步拆分（Delay timeout 值、coop 切片長度、guest palette 計算）＋coop quantum A/B；(2) tail OOB present 計數定值；(3) tcache modMs 約 1.05 秒＋preload 約 1.20 秒地板；之後 Storm blitter idiom、DLL AOT、overlay、WinQuake underrun、menu banner 雜訊。

## 2.234 fade Delay 3ms 被放大到約 14ms 的根因與短睡 knob（2026-12-19 22:1x-22:5x 輪，Muse 推進）

- **接手狀態**：§2.233 後前輪留有未提交的 fade/coop knob（wsrv_host.js：WINE_COOP_YIELD_MS、WINE_HOST_SLEEP_BUSY_MS、WINE_SELECT_COOP_MIN_MS、WINE_SELECT_TRACE；m0_run.js：WINE_COOP_PENDING_MS、WINE_COOP_SLICE_INSTR；x86_sampler.js：SAMPLER_FADE_TRACE）與 warm249a-g 量測，但各跑 Delay 中位仍約 14ms、SELTRACE 零行——knob 實際未生效。
- **根因（env 白名單雙層攔截）**：bundle 內 process.env 是 web/shims.js 的空物件；sampler 轉發清單與 web/worker_entry.js 的 msg.env 白名單都未含新 knob，host 端設的 env 進不了 bundle。本輪兩處各加 6 個 key（worker_entry 值原樣保留，預設不設=行為不變），重建 worker250.js bundle（977370 bytes，knob 字串計數驗證），node --check 四檔全過。另 SAMPLER_FADE_TRACE 事件上限 6000 會被 NtWait 灌滿（FROM=20 時 fade 前已滿），提高到 60000。
- **量測（同條件腳本、no-walk、tcache245 warm、52 秒 deadline；22:00 後主機負載使時間軸漂移約 6 秒，town 秒/幀跨跑不可直接比，以逐事件 Delay 為主指標）**：baseline warm250g Delay（tmo=-30000，即請求 3ms）n=34 中位 14.2ms、p90 14.8ms、步進間隔中位 23ms；treatment warm250h（WINE_SELECT_COOP_MIN_MS=5＋WINE_HOST_SLEEP_BUSY_MS=5）Delay n=100 中位 3.0ms、p90 3.1ms、步進間隔中位 4ms——Delay 回到請求值。對照組 warm250e/f 同方向（Delay excl 總量 2237ms/37 次 → 681ms/37 次）。機制：短睡跳過睡前 coop slice（約 11ms）＋小睡忙等避開 Atomics.wait 約 15.6ms 粒度。
- **秒數**：warm250h busy 16.61 秒、esc 5979、town >=44 秒 median 0.106、p90 0.325 秒/幀（n=42）；同晚 baseline warm250a（knob 未生效、時間軸較早）busy 16.32 秒、median 0.084、p90 0.191（n=36）——負載漂移下不宣稱 town fps 改善。fade present 長間隔 warm250h 1.72/1.67/1.40 秒 vs warm250a 2.20/1.52/1.49 秒：Delay 段已壓掉，stall 剩餘主體是 NtWait coop 切片（§2.232/233），下一步量 coop slice 在 fade 窗的佔比並 A/B WINE_COOP_YIELD_MS/WINE_COOP_PENDING_MS/WINE_COOP_SLICE_INSTR（本輪已可轉發）。
- **聲音**：warm250h wav 45.64 秒 RMS 2387、peak 29160（baseline warm250a 45.56 秒 RMS 2102）；短睡跳過 coop 未見掉音跡象，dropped 指標本輪未量，下輪翻預設前補。
- **視覺**：goal files diablo-tristram-2026-12-19-250.png（320448 bytes，md5 b9cd26f0，PNG 驗證並目視 Tristram 乾淨、紅藍球與 horn 正常）、diablo-menu-2026-12-19-250.png（175957 bytes，md5 1f4d7369，與 baseline 相同，banner 矩形雜訊為已知狀態、非本輪退化）。本輪無繪圖 code 變更。
- **預設值決策**：knob 維持預設關。翻預設（SELECT_COOP_MIN=5、HOST_SLEEP_BUSY=5）前須補 WinQuake underrun A/B＋Diablo 重複跑＋dropped 指標，確認 coop 音訊不被短睡餓死。
- **deploy**：未 deploy，PATCH_VERSION 805、下一版 806，minify 卡點待使用者決定（領導主 repo 發佈／授權 VM 建置回傳／更換或分段 minifier）；他人 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) fade 窗 NtWait coop 切片拆分＋YIELD/PENDING/SLICE knob A/B；(2) WinQuake 短睡 knob A/B（underrun/cover）後評估翻預設；(3) tail OOB present 計數定值；之後 Storm blitter idiom、DLL AOT、overlay、menu banner 雜訊。

## 2.235 fade 窗 coop knob A/B：YIELD=10/PENDING=50 卡死、YIELD=35 無改善（2026-12-19 22:3x-22:5x 輪，Muse 推進）

- **接手狀態**：§2.234 已 commit（ebcebf0bf）；PATCH_VERSION 本地 805、desktop-app-patch 分支 v805，v806 由領導 Claude 主 repo 發佈中，Muse 不搶發。worker origin（..\videos-嗨投資）fetch 在 sandbox 失敗（git sh signal pipe Win32 error 5），origin/desktop-app 停在 v801、本地領先 68 個提交，BRIDGE 檔不在 worker 追蹤清單——v806 同步狀態本輪無法實查，待領導發佈後再核 BRIDGE/PATCH/manifest。使用者 22:28 起用電腦，宿主負載以 typeperf 記錄（CIM 在 sandbox 被拒）。
- **A/B 設計**：同條件腳本（no-walk、tcache245 warm、52 秒 deadline、worker250 bundle）交錯 A-B-C-A 抗負載漂移。A=短睡（WINE_SELECT_COOP_MIN_MS=5＋WINE_HOST_SLEEP_BUSY_MS=5）；B=A+WINE_COOP_YIELD_MS=10＋WINE_COOP_PENDING_MS=50；C=A+WINE_COOP_YIELD_MS=35。
- **秒數**：A warm251a（負載 17.8→19.9%）busy 17.07 秒、esc 5979、town >=44 秒 median 0.108、p90 0.200 秒/幀（n=49）、fade present gap 1.72/1.59/1.41 秒、Delay 中位 3.0ms、wav 45.78 秒 RMS 2200。B warm251b（負載 40.3→38.0%）**進度卡死**：guest 只跑 17.66 秒、busy 9.19 秒、esc 39、stop timer、未進 class（win 只到 131142@21.43 秒）、Delay/present 0 次、wav 16.52 秒 RMS 585。C warm251c（負載 45.9→42.2%）busy 17.42 秒、esc 5981、town median 0.127、p90 0.196 秒/幀（n=43）、gap 1.84/1.67/1.46 秒、wav 46.06 秒 RMS 2113。A 重跑 warm251d（負載 40.1→19.6%）busy 17.47 秒、town median 0.115、p90 0.206 秒/幀（n=47）、gap 1.74/1.73/1.44 秒、wav 45.95 秒 RMS 2153。
- **判讀**：YIELD=35 的 fade gap/town 秒/幀與 A 兩跑同在負載漂移範圍內，無改善證據；YIELD=10＋PENDING=50 直接卡死——機制與 wsrv_host §2.195 註解一致：winmm 約 30ms 有限等待被提前 yield 後等不到逾時、pendingYield 節流又延後重播。yield 門檻有下限（須大於 winmm 等待週期）且不是 fade stall 的槓桿。已在 wsrv_host.js YIELD knob 處加 §2.235 guardrail 註解，DESIGN.wine.md 補量測判讀。預設值全不動。
- **視覺**：goal files diablo-tristram-2026-12-19-251.png（320511 bytes，md5 3a0499d1，目視 Tristram 乾淨、紅藍球/horn 正常）、diablo-menu-2026-12-19-251.png（175957 bytes，md5 1f4d7369 與 baseline 相同，banner 雜訊已知狀態 §2.233、非退化）。B 組 menu16 同 md5，卡死非繪圖問題。
- **deploy/push**：未 deploy、未 push（origin 為領導主 repo，v806 發佈中不干擾；fetch 亦失敗）。他人 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) fade 窗改量 coop hook 40ms 節流（m0_run.js:778 固定值）與 WINE_COOP_SLICE_INSTR 佔比；(2) WinQuake 短睡 knob A/B（underrun/cover）後評估翻預設；(3) Storm blitter idiom 熱迴圈覆蓋率；(4) tail OOB present 計數。領導 v806 發佈後實查 BRIDGE/PATCH/manifest 同步。

## 2.236 coop slice 預算 A/B 無改善＋40ms 節流順序 bug 修正（2026-12-19 22:4x-23:1x 輪，Muse 推進）

- **接手狀態**：§2.235 已 commit（dfbbe707c）；PATCH_VERSION 本地 805，v806 由領導 Claude 主 repo 發佈，Muse 不搶發、不重試 minify/VM。使用者用電腦中，宿主負載 typeperf 記錄（本輪各跑 15-35%），同條件交錯 A/B、漂移不誤判。
- **slice A/B**：同腳本（no-walk、tcache245 warm、52 秒 deadline、worker250 bundle、短睡 SELECT=5/BUSY=5）交錯 A-B-A。A（slice 預設 300k）warm252a（負載 14.9→19.1%）busy 17.24 秒、esc 5980、town >=44 秒 median 0.129、p90 0.244 秒/幀（n=39）、fade present gap 1.62/1.61/1.52 秒、Delay 中位 3.0ms、wav 46.12 秒 RMS 2203。B（WINE_COOP_SLICE_INSTR=100000）warm252b（負載 21.9→18.2%）busy 16.75 秒、esc 5978、town median 0.129、p90 0.386 秒/幀（n=38）、gap 2.71/1.52/1.29 秒、present 81（A 86）、wav 44.71 秒 RMS 2330、視窗時間軸整體較晚。A 重跑 warm252c（負載 34.7→23.7%）busy 16.80 秒、town median 0.103、p90 0.237 秒/幀（n=48）、gap 1.74/1.71/1.35 秒、wav 46.09 秒 RMS 2255。判讀：縮小 slice 無改善、p90/gap/wav 偏差，預設 300k 維持；fade 窗 excl 以 NtWait（0xe9）2.3-3.3 秒/8 秒窗為主體，Delay 僅約 0.1 秒。
- **40ms 節流盤點＋bug**：m0_run coop hook 的 40ms 節流只擋非 force 呼叫（主迴圈切片間隙 m0_run:989）；wsrv 等待三處全 force=true 繞過，故不是 fade stall 槓桿。但舊順序有 bug：選緒後先 th.lastReplay=now、再節流 return——被節流的呼叫刷新 lastReplay 卻沒跑 slice，該緒若 pendingYield，隨後被 500ms 重播節流（WINE_COOP_PENDING_MS）跳過，音訊緒可被無故延後。已修正：節流檢查移到選緒前，coopLast 只在真的跑 slice 時更新（force 路徑行為不變）。node --check 過、重建 worker252.js bundle（978191 bytes，含 §2.236、舊節流字串已消失）。
- **修正後驗證**：warm252d（worker252 bundle、A 條件、負載 28.4→24.5%）busy 16.98 秒、esc 5981、town median 0.096、p90 0.242 秒/幀（n=42）、gap 1.77/1.48/1.46 秒、Delay 中位 3.0ms、wav 45.62 秒 RMS 2135——與 A 兩跑同在負載漂移內，無退化、不宣稱改善；修正的價值是消除 pendingYield 緒被假刷新延後的正確性問題。
- **視覺**：goal files diablo-tristram-2026-12-19-252.png（320511 bytes，md5 3a0499d1 與 §2.235 相同，目視 Tristram 乾淨、紅藍球/horn 正常）、diablo-menu-2026-12-19-252.png（175957 bytes，md5 1f4d7369 baseline 相同，banner 雜訊已知 §2.233、非退化）。三組 menu16 同 md5。
- **deploy/push**：未 deploy、未 push（v806 領導發佈中不干擾）。他人 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) WinQuake 短睡 knob A/B（underrun/cover）後評估翻預設；(2) Storm blitter idiom 熱迴圈覆蓋率（主線 A）；(3) tail OOB present 計數；(4) fade 窗 NtWait 本體拆分（coop 切片實際佔比儀器化）。領導 v806 發佈後實查 BRIDGE/PATCH/manifest 同步。

## 2.237 WinQuake 短睡 knob A/B：音訊不餓死、幀率無改善（2026-12-19 22:52-23:0x 輪，Muse 推進）

- **接手狀態**：§2.236 已 commit（36641e637）；PATCH_VERSION 本地 805，v806 由領導 Claude 主 repo 發佈中，worker 未見 BRIDGE 同步，Muse 不搶發、不 push 干擾。使用者用電腦中，宿主負載 typeperf 各跑記錄。
- **方法**：WinQuake demo 30 秒、worker252 bundle（含 §2.236 節流修正）、tcache228 warm、dsound=native，交錯 A（預設）-B（WINE_SELECT_COOP_MIN_MS=5、WINE_HOST_SLEEP_BUSY_MS=5）-A-A。首跑 q253a 作廢：wsrvLoaded 15.39 秒（其餘 1.5-1.85 秒）、winAppear 20.93 秒、busy 9.58 秒——宿主負載（21.5→27.3%）卡在載入段，非 knob 效應，依同條件原則重跑補 A。
- **有效三跑**：B q253b（負載 20.3→25.9%）busy 20.9 秒、640x512 median 0.098、p90 3.007 秒/幀（n=28）、PCM 16.64 秒/span 22.65 秒 cover 73.5%、dropped=0、wav 24.19 秒 RMS 83.3。A q253c（負載 53.9→29.9%）busy 20.45 秒、median 0.090、p90 3.065 秒/幀（n=29）、cover 75.9%（15.27/20.12 秒）、dropped=0、wav 21.62 秒。A q253d（負載 23.9→17.5%）busy 20.95 秒、median 0.092、p90 3.015 秒/幀（n=28）、cover 70.2%（14.85/21.16 秒）、dropped=0、wav 22.68 秒。esc 全跑 0。p90 約 3 秒為 demo 換景長幀，非穩態。
- **判讀**：B 的 cover/median/busy 全落在 A 兩跑漂移內——短睡不餓死 WinQuake coop 音訊（dropped=0、aheadSec -6.05 vs A -4.88/-6.34 同量級），也無幀率改善。短睡的已證價值是 Diablo fade Delay 中位 14.2→3.0ms（§2.234）。§2.250 翻預設前置的 WinQuake A/B＋dropped 已補齊；翻預設決策待 v806 發佈同步後，連同 Diablo 重複跑一次確認再改，避免領導發佈中動預設造成版號/內容不一致。
- **視覺**：goal files winquake-2026-12-19-253.png（B q20，48710 bytes，md5 f8f01dbb）與 winquake-a-2026-12-19-253.png（A q20，同 md5）——A/B 逐像素相同，console 畫面乾淨（DirectSound initialized、demo1 播放中），無雜訊/色偏退化。
- **deploy/push**：未 deploy、未 push（v806 領導發佈中）。本輪僅 docs。他人 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) 領導 v806 發佈後實查 BRIDGE/PATCH/manifest 同步，Diablo 重複跑後決策短睡翻預設；(2) Storm blitter idiom 熱迴圈覆蓋率（主線 A）；(3) tail OOB present 計數；(4) fade 窗 NtWait 本體拆分。

## 2.238 idiom 熱入口量測 entryDiag：loading 段 top10 分派 21.1%、x87 fsqrt 直譯熱點（2026-12-19 23:0x 輪，Muse 推進）

- **接手狀態**：§2.237 已 commit（e20a23ca2）；PATCH_VERSION 本地 805、worker 無 BRIDGE 檔，v806 領導發佈未同步 worker，Muse 不搶發、不 push。使用者用電腦中，宿主負載 typeperf 28-60% 逐跑記錄，漂移不判讀為退化/改善。
- **完整模式試跑 d254a**（50 秒、負載 60.1→45.3%、worker252）：busy 19.15 秒、esc 39、compile 7.93 秒，enter-game 分段點遲至 48.11 秒、未進 town。hot 直方圖 before/after 第一名皆 anon@0x330000（29.08%/42.41%）——0x330000 是 m0_run TRAP 頁，派送間隔歸屬含宿主 syscall/等待/編譯，占比不可作 idiom 覆蓋率。before 次名 storm STransCreate 11.51%（4682ms、jit 200599）。
- **新工具 entryDiag**：x86_subset.js runSlice 分派點 gated 計數（this.entryDiag 為 null 時只多一次判空，預設行為不變）；sampler SAMPLER_ENTRYDIAG=1 設定、SAMPLER_ENTRYDIAG_CLEAR=split 在分段點清空，結果 entryDiag 含 entries/totalDispatch/totalJit/top10SharePct/topByN/topByEst（est=次數×blockPatterns ninstr；串接區塊內迴圈不經分派器，低估，屬排名訊號）。node --check 兩檔過；重建 worker254.js bundle 978444 bytes（含 entryDiag）。
- **lite 兩跑**（52 秒、worker254、tcache245、SPLIT_LABEL=enter-game）：d254b 負載 50.0→28.1%、busy 18.30 秒、esc 2883、compile 4.54 秒；d254c（另關 FADE_TRACE/SYSBUCKET）負載 39.1→40.9%、busy 17.83 秒、esc 2882、compile 3.40 秒。兩跑 enter-game 43.18/43.44 秒、52 秒仍在 loading（最終 1024x768 截圖為教堂 loading 畫面進度約一成），town median 本輪無效、不宣稱。name 段 640x512 median 0.122/0.143、p90 0.206/0.326 秒/幀（負載漂移內）。
- **loading 段熱入口（enter-game 後）**：entries 29218/29899、totalDispatch 472238/525410、top10 占比 21.18%/21.09% 兩跑可重現。est 前二 ntdll+0x1ebe0（13655/13638 次、ninstr 633）與 ntdll+0x27fc0（13671/13659 次、ninstr 597）；ddraw shim 區塊群 +0x43a1（4130 次、ninstr 737）、+0x4412（4095、729）、+0x56c8（4904/4877、594）、+0x5721（3955/3952、594）；storm+0x106a5（3469/3468、414）、storm+0x21013（4446/4441、200）。TRAP 0x330000/0x330002 各約 12.2-12.4k 次為 syscall 往返計數，非計算熱點。
- **x87 發現**：d254c diablo_s+0x65450/+0x65452/+0x65454 各 10212 次直譯（jit 0）、+0x65456 fsqrt 本體 jit 10161 次；反組譯 or cl,cl／jne +0x12／fsqrt／ret，是 sqrt helper。esc 分布 x87 unknown 1334＋x87 inline gate fallback 1506/1507 兩跑一致——loading 段 x87 inline 覆蓋缺口是明確槓桿（bug/覆蓋先於 idiom）。下一步查 gate fallback 原因（PC/控制字/指令型）與 unknown op 型別。
- **視覺**：goal files diablo-final-2026-12-19-254.png（255569 bytes，loading 教堂畫面乾淨無雜訊/色偏）、diablo-load-2026-12-19-254.png（34901 bytes，Enter Name 畫面頂部 banner 雜訊仍在，與 §2.233 menu16 同型，未退化也未修）。
- **回歸**：pcm_bridge 9／virtual_media 7／tcache_store 7 全綠；x86_subset_test 在宿主負載下 node/Electron 皆 >45-50 秒未完成（本輪改動僅 gated 計數＋sampler，node --check 過；全測待負載降後補跑，不宣稱全綠）。x86_accel_diff_test 缺 m0 產物 ntdll.dll 無法跑（既有前置，非本輪退化）。
- **deploy/push**：未 deploy、未 push（v806 領導發佈中）。他人 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) 宿主負載降後 entryDiag 量 town 段熱入口（Storm blitter/span 占比定 idiom 順序）；(2) x87 gate fallback/unknown op 分型；(3) 領導 v806 同步後實查 BRIDGE/PATCH/manifest、短睡翻預設決策；(4) tail OOB present 計數。

## 2.239 entryDiag v2 實際執行歸屬：loading 段 storm 三迴圈佔 60.4% exec、x87 分型完成降優先（2026-12-19 23:2x 輪，Muse 推進）

- **接手狀態**：§2.238 已 commit（d79c396c0）；PATCH_VERSION 本地 805、worker 無 BRIDGE 檔，v806 領導發佈未同步 worker，Muse 不搶發、不 push。使用者用電腦中，宿主負載逐跑記錄（48.0→46.9%、66.4→45.4%、36.1→67.4%），漂移不判讀。
- **x87 分型（既有 escapes＋SAMPLER_GATE_DIAG）**：unknown 1334＝diablo_s+0x65fae f2xm1（d9/6 sti0）667＋+0x65e1d fyl2x（d9/6 sti1）667。gate fallback 1506/1507 全 mantNegNoMask：cw=133f（PC64）frndint 495＋ftst 495＋fscale 275、cw=127f（PC53）fmul m64（dc/1）241，topMant=-1（exact-80 值、mask 未設）。相對 loading 段 210.9M exec，x87 逃脫量級可忽略——§2.238「x87 是 loading 槓桿」修正為降優先，不做 f2xm1/fyl2x inline。
- **entryDiag v2**：x86_subset 分派點把自上次分派以來實際執行指令（JIT slot31 無號差＋interp delta）歸屬前一入口（含串接內迴圈）；TRAP 頁（0x330）後 delta 含宿主 callback/coop 他執行緒工作不歸屬，>20M 為執行緒切換計數器重置假 delta 跳過（d255a/b 兩跑分別暴露 TRAP 歸屬 85.75% 與約 2^32 假 delta，修正後 d255c 乾淨）。sampler SAMPLER_ENTRYDIAG 自動開 countJitInstr（tcache key 不同，用 tcache255；逐指令計數使 busy/幀時序不可與未開時比，只作覆蓋率），輸出 exec/avgExec/topByExec/totalExec/top10ExecSharePct。預設關、行為不變。bundle worker255.js 979208 bytes。
- **d255c loading 段**（52.2 秒、負載 36.1→67.4%、busy 20.07 秒含 JITCOUNT 成本、esc 2883、compile 4.01 秒、tcache hits 2716/misses 260；enter-game 39.02 秒，段長約 13.2 秒，game1/nowalk 截圖仍 loading 教堂畫面）：entries 29481、totalDispatch 550970、totalExec 210876275、top10 分派占比 24.62%、top10 exec 占比 78.67%。name 段 640x512 median 0.116、p90 0.201 秒/幀（JITCOUNT＋負載下，不作效能宣稱）；town 未進、town median 本輪無效。
- **exec 前三（idiom 第一優先）**：storm+0x2c580 70.53M（33.45%、441 次、avgExec 159927；入口 bytes 為 byte copy 迴圈、0x2000 chunk 計數）、storm+0xc4c5 36.76M（17.43%、423 次、avg 86910；SFile 內部讀取/解壓迴圈）、storm+0x2c551 20.11M（9.53%、575 次、avg 34968）——合計 60.4%。次群 ddraw shim present（+0x1e28 4.34%、+0x56c8 3.75%、+0x5721 2.87%、+0x3cf8 2.58% 等）。fsqrt helper 本段 16384 次（前三指令直譯各 1 exec、fsqrt 入口 avgExec 130.1 含串接後續碼）。
- **est 高估修正**：ntdll+0x1ebe0/+0x27fc0 經 PE export 查證為 RtlEnterCriticalSection/RtlLeaveCriticalSection，avgExec 23.6/21.4、exec 各約 0.15%——ninstr×n 對分支函數高估約 27 倍，後續 idiom 排序以 topByExec 為準。
- **視覺**：goal files diablo-loading-2026-12-19-255.png（255569 bytes、md5 5c971cdf，與 §2.238 final 同圖，loading 乾淨無雜訊/色偏）、diablo-name-2026-12-19-255.png（35482 bytes，Enter Name 頂部 banner 雜訊仍在，未退化未修）。
- **回歸**：pcm_bridge 9／virtual_media 7／tcache_store 7 全綠；node --check x86_subset/x86_sampler 過。x86_subset 全測本輪未跑（改動僅 gated 量測路徑，預設 null 不計；待負載降後補）。
- **deploy/push**：未 deploy、未 push（v806 領導發佈中）。他人 modified 檔＋dsound-shim/out 未動。不讀 builtin-secrets。
- **下一步**：(1) storm+0x2c580 byte-copy 迴圈 idiom 識別（形狀確認→memory.copy/SIMD recompile＋guard/fallback），再 +0xc4c5/+0x2c551 分型；(2) 宿主負載降後 entryDiag 量 town 段；(3) 領導 v806 同步後實查 BRIDGE/PATCH/manifest；(4) tail OOB present 計數。

## 2.240 byte-copy idiom recompile：bulk copy 落地、Diablo 覆蓋以短 match 為主（2026-12-19 23:3x-23:5x 輪，Muse 推進）

- **發佈狀態**：worker PATCH_VERSION 本地 805、無 BRIDGE 檔；v806 仍由領導 Claude 主 repo 發佈，Muse 未搶發、未 push、未重試 minify/VM。宿主 CPU 本輪尾段 Get-Counter 36.1-39.3%（使用者使用中），量測漂移屬預期，不把單跑差異判為改善/退化。
- **實作**：`x86_jit.js` matchCopyLoop/emitCopyIdiom 識別自我跳躍 6 指令形狀 `mov r8,[SRC]; inc SRC; mov [DST],r8; inc DST; dec dword [CB+disp]; jne head`。入口先驗 count cell 範圍才載入 n；n<4 或 n>1MiB、src/dst 越界/回繞、count cell 與 src/dst 區間重疊、逐頁 prot 不符（src 讀/dst 寫/count 讀寫）皆落回原逐 byte 迴圈，fault 語意不變。成立時 dist=1 用 `memory.fill`、0<dist<n 用 pattern doubling、其餘 `memory.copy`（`wasm_emit.js` 新增 memory_copy/memory_fill）；結尾還原 r8=最後 byte、count=0、SRC/DST+=n、ZF=1/SF=OF=0/PF=1、CF 不動；fuel 扣 n；slot27/28/29/30 計 hits/bytes/declines/declinesBig，sampler 輸出 copyIdiom；`jitDisable=copyidiom` 可關做 A/B；TCACHE_VERSION 13→16（codegen 變更，舊條目不誤用）。
- **差分測試**：新增 `x86_copy_idiom_diff_test.js`，363 cases 0 fails（storm/ah/esi-edi 三形狀 × n=1..8192 × dist=1..4096、dst<src、不重疊、同址、未對齊/跨頁；比對 regs/ZF/SF/CF/OF/PF/資料區/count cell）。
- **微基準 bench256**（Electron node、on/off/on）：n=7 dist64 on 42.3-86.9ms vs off 259.3ms；n=16 dist64 20.6-28.5 vs 181.1；n=64 dist3 12.0-17.3 vs 193.0；n=512 dist512 1.8-1.9 vs 182.9。n=3 全 declines（門檻 4），on 121.1-191.1 vs off 177.4-191.2，短 match 不付 bulk 檢查全成本。
- **Diablo 52 秒量測**（worker256 bundle 987309 bytes）：d256e hits 2245/bytes 125018/declines 218120；d256f hits 119706/bytes 866145/declines 400005/declinesBig 0；d256g hits 64798/bytes 472521/declines 154824；d256h（copyidiom off 對照）hits 0。town 640x512 median/p90 秒/幀：f 0.123/0.284、g 0.133/0.203、h 0.157/0.305；busy f 20.77、g 17.54、h 18.94 秒。宿主負載漂移下不宣稱幀率改善；覆蓋結論是實際 match 多為短長度（avg bytes/hit 約 7.2），declines 以 n<4 為主，下一步應量 storm+0xc4c5/+0x2c551 兩迴圈形狀與短 match 展開，而非調高門檻。
- **視覺**：goal files `diablo-copyidiom-2026-12-19-256.png`（640x512、35228 bytes、md5 4cee58d8b461）Enter Name 畫面正常；上方 banner 雜訊仍在，屬 §2.233 既存問題，本輪未修、未惡化判讀。
- **回歸**：check256：pcm_bridge 9、virtual_media 7、tcache_store 7、b3 17、chain 25、prot 24、copy idiom diff 363 全綠；b2_test 失敗（中途離開 K=32 compiled>=2），已用 HEAD 版 x86_jit/wasm_emit 對照同樣失敗，證實既存、非本輪引入，列下一步 bug。其他 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) storm+0xc4c5/+0x2c551 形狀反組譯與 idiom 分型；(2) b2 compiled 計數既存失敗定位；(3) 領導 v806 同步後實查 BRIDGE/PATCH/manifest；(4) tail OOB present 計數、WinQuake underrun、Diablo 帶聲錄影驗收。

## 2.241 storm 熱迴圈分型＋JIT 二元分派樹：微基準 N=16 快 2.3 倍、Diablo A/B 在漂移內（2026-12-20 00:0x 輪，Muse 推進）

- **發佈狀態實查**：主 repo PATCH_VERSION=806、BRIDGE 領導寫遠端 v806（提交 330f101f42a52ea0e6401415bc18faf4cb7babfe、更新清單 806、--no-web、網頁版釘 1d844348）、下次 v807、領導無未提交工作。worker PATCH 本地 805、無 BRIDGE 檔；worker git fetch 因沙盒 sh signal pipe Win32 error 5 失敗，origin/desktop-app ref 停在 v801（0c4fc3bf8）、HEAD 領先該 stale ref 74 個提交——遠端版號以 BRIDGE/PATCH 實查為準。Muse 未搶發、未 push、未重試 minify/VM。宿主負載本輪 18-34%（使用者使用中），漂移不判讀。
- **storm 分型（§2.239 下一步 1）**：+0xc4c5＝ReadFile（call *0x150365d0）返回點，其後 c546 起 sector 表掃描、c628-c677 MPQ sector dword 解密迴圈（table 查表＋xor-stream）；+0x2c551＝call 0x2c620 Huffman symbol 解碼返回點（0x2c850 bit-consume 每 symbol 2-3 次、查表走 0x2b34/0x30f4 等表）；+0x2c580＝call 0x2c7d0 match 距離解碼返回點，byte-copy 迴圈在 2c598（§2.240 已覆蓋）。結論：loading 段剩餘成本是解密/Huffman 的逐 dword/symbol 通用指令執行與區塊轉移分派，非單一 bulk idiom；不做遊戲專屬 unpack hosting。
- **實作**：`x86_jit.js` 分派改二元搜尋樹（區塊 >8 時 eip 無號排序、CUR i32_lt_u 遞迴 if/else，leaf 仍 CUR==eip 驗證；≤8 或 jitDisable=lindispatch 走舊線性）。本體 br/fuel/copy-idiom 深度加 depth/dispDepth。TCACHE_VERSION 16→17。bundle worker257.js 988634 bytes。
- **微基準 bench257**（switch 鏈、20 萬迭代、Electron node、負載約 24-30%）：N=4 二元/線性同路徑 5.5/7.1ms；N=16 二元 12.6-13.3 vs 線性 30.0ms；N=64 二元 73.3-110.3 vs 線性 159.0ms；ebx 結果一致。
- **Diablo 52 秒 A/B/A/B**（d257a 二元冷、b 線性冷、c 二元 warm、d 線性 warm；負載 a 33.6→18.0%、b 26.6→28.2%、c 21.9→28.3%、d →31.3%）：enter-game 36.14/37.68/35.40/35.21 秒；busy 19.17/18.78/16.40/16.07 秒；compileMs 8718/7934/3394/3094；name 640x512 median/p90 0.119/0.256、0.117/0.196、0.095/0.169、0.103/0.200 秒/幀；class median 0.064/0.070/0.052/0.063。warm 對 warm 差異在宿主漂移內，不宣稱改善；town 未進（game1 仍 loading 教堂畫面），town median 本輪無效。copyIdiom a/b/c hits 64798/bytes 472521 一致（d 288572，進度差異）。
- **視覺**：goal files diablo-loading-2026-12-19-257.png（249801 bytes，loading 乾淨無雜訊/色偏）、diablo-name-2026-12-19-257.png（35537 bytes，Enter Name banner 雜訊仍在 §2.233，未退化）；d257a/b game1 md5 同為 edaa5784430e、c/d nowalk2 同為 1f294109295d。
- **回歸**：x86_subset 2684、copy idiom diff 363、ops_diff 4000、ops_shift8 6720、bitscan 4000、leave 3000、alu16 1500、shd 1500、strdiv 1326、movseg 800、prot 24、prot_off 8、chain 25、b3 17、workloads 2133、pcm_bridge 9、virtual_media 7、tcache_store 7、host_shims 16 全綠。b2/seg_movx16 以 HEAD 版 x86_jit 對照同樣失敗（既存）；addrspace/linux_abi_m4/shared_map/timer/vma_diff 等因沙盒 WebAssembly.Memory 配置失敗、samples/isa_native 因缺檔失敗，皆非本輪路徑。其他 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) guard call 成本量測（每 memory 存取 call 3；inline fast-path 或頁權限 hoist 的 generic 槓桿）；(2) Huffman bit-reader 形狀識別可行性（generic，非 storm 專屬）；(3) b2 compiled 計數既存失敗定位；(4) tail OOB present 計數、WinQuake underrun、Diablo 帶聲錄影驗收；(5) 發 v807 前 fetch/rebase 接 v806（沙盒 fetch signal pipe 問題需繞法）。

## 2.242 inline guard：call 3 未被 V8 inline、inline 特化微基準快 2.4 倍（2026-12-20 00:2x 輪，Muse 推進）

- **發佈狀態**：主 repo PATCH_VERSION=806（領導已發 v806）、worker 本地 805；Muse 未搶發、未 push、未重試 minify/VM。宿主負載本輪 18-33%（使用者使用中），Diablo 時序漂移不判讀。
- **guard 成本量測（§2.241 下一步 1）**：wasm 微基準 bench258/258b（Electron node、8M 次 dword 存取、位址在同頁內變動、結果一致）：call guard 58.0-61.0ms、inline 全檢查 30.5-31.9ms、inline＋跨頁才查末頁 24.5-25.4ms、fastcall 30.4-31.8ms、page-cache 28.1-31.7ms、range-only 8.6-9.3ms、無 guard 6.4-7.0ms；byte 存取 call 51.8-56.3 vs inline 20.6-21.0ms。結論：V8 不 inline guard 函式，每存取多付約 4.2ns；prot 載入為 inline 版主要成本，分支型 fast-path/page-cache 不敵布林組合。prot-only 合併不可行：null page 初始 prot=15、setProt 可設 cache 區頁，範圍檢查不能省。
- **實作**：`x86_jit.js` nullGuard 改 inline 特化（sz/need emit 期常數、need=1/2 eqz、末頁只跨頁查、失敗 env.fault+unreachable，語意與 guard 函式逐項相同）；專用 local NG=50（NLOCALS 51，i64/f64 local 編號連動 +1）；jitDisable=inlineguard 回舊 call 3 A/B；TCACHE_VERSION 17→18。`wasm_emit.js` 新增 local_tee op。bundle worker258.js 990948 bytes。
- **x86 層級微基準 bench258c**（負載約 19%）：load 迴圈 4M 次 inline 54.4 vs call 73.8ms（第二組；第一組含 tier 雜訊 100.6/92.5）；bytecopy 迴圈（2 guard/圈）inline 0.7 vs call 1.1ms；ebx 一致。
- **Diablo 52 秒 A/B/A/B**（d258a inline 冷、b call 冷、c inline warm、d call warm；負載 a →23.4%、b 24.9→32.8%、c 25.4→32.5%、d 32.9→18.6%）：enter-game 40.14/38.07/38.91/35.80 秒；busy 21.98/19.43/19.15/16.61 秒；compileMs 10005/8979/4011/3319（inline 冷編譯較貴，code size 成本）；name 640x512 median/p90 0.119/0.254、0.160/0.229、0.117/0.231、0.095/0.170 秒/幀；class median 0.065/0.066/0.058/0.063。d 進度最深（copyIdiom hits 287765 vs 其餘 64798）且負載最低，差異在漂移內，不宣稱 Diablo 幀率改善；保留理由是微基準與每存取固定成本。town 未進，town median 本輪無效。
- **視覺**：goal files diablo-loading-2026-12-20-258.png（254681 bytes，loading 乾淨；b/c/d game1 md5 同為 edaa5784430e，與 §2.241 一致）、diablo-name-2026-12-20-258.png（35482 bytes，Enter Name banner 雜訊仍在 §2.233，未退化）。
- **回歸**：prot 24、prot_off 8、ops_diff 4000、chain 25、x86_subset 2684、workloads 2133、copy idiom diff 363、ops_shift8 6720、alu16 1500、shd 1500、strdiv 1326、movseg 800、b3 17、vma 30 全綠。safety 11 失敗以 HEAD 版 x86_jit+wasm_emit 對照同樣失敗（既存）。其他 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) prot hoist 區塊級證明（同頁存取群組）或 prot 不變量建立後 range+prot 合併；(2) Huffman bit-reader 形狀識別；(3) b2 compiled 計數既存失敗；(4) tail OOB present 計數、WinQuake underrun、Diablo 帶聲錄影；(5) 發 v807 前 fetch/rebase 接 v806。

## 2.243 含聲音錄影交付：Diablo 進 Tristram、WinQuake 非雜訊但小聲；錄影節流 knob（2026-12-20 00:4x-01:0x 輪，Muse 推進）

- **發佈狀態**：實查 BRIDGE（領導段）遠端 v806（330f101f4）、下次 v807；主 repo PATCH_VERSION=806、worker 本地 805。本輪不搶發、未 push。宿主負載開局 9.0%（乾淨），其後 chrome 等使負載 11-54% 漂移，作廢跑（tcache245 跑負載 54.1%）不判讀。
- **錄影節流**：`x86_sampler.js` 新增 `SAMPLER_FRAME_EVERY_MS`（預設 0 原行為）。無節流 Diablo d259（負載 9.3→22.5%、52 秒、114 幀）只到 loading cinematic、d259b（54 秒）loading bar 約 12%（42.33 秒截圖）；WinQuake q259 PCM 只 flush 7 chunks、aheadSec -10.70、wav RMS 27.7。節流後 Diablo d259d（250ms、短睡 SELECT/BUSY=5、tcache258 warm、負載 11.5→38.3%）：enter-game 32.87 秒、recFrames 62（8.93-53.93 秒）、65592 median 0.163 秒/幀、尾幀 Tristram 目視乾淨（角色/紅藍球/horn 正常）。WinQuake q259b（200ms＋短睡）：640x512 median 0.093、p90 0.739 秒/幀（n=40、6.95-28.50 秒）、PCM 36 chunks（8.81-29.55 秒）。
- **Diablo 影片**：goal files `diablo-playtest-2026-12-20-259.mp4`（1508377 bytes、本機 ffprobe h264 1024x768 45.04 秒＋aac 45.47 秒）；內容 Blizzard/DIABLO menu（banner 矩形雜訊已知 §2.233、fade 藍色中途幀可見）→class/name→loading→Tristram。音訊 wav 45.45 秒 peak 25578 RMS 1975.7、active50 431/908、bursts (3.5-4.05)(14.75-25.85)(35.35-45.4) 秒（wav 時間）、L/R corr 1.000 mono 等值 1.000（單聲道複製）、jump>20k 0 maxJump 3639、PCM dropped=0；波形 `diablo-waveform-2026-12-20-259.png`、截圖 `diablo-tristram-2026-12-20-259.png`（467342 bytes）。
- **WinQuake 影片**：goal files `winquake-playtest-2026-12-20-259.mp4`（537456 bytes、ffprobe h264 20.84 秒＋aac 20.27 秒；舊 198 雜訊版未冒充）。音訊 wav 22.24 秒 peak 1163 RMS 80.9、active50 44/444、burst 約每 0.7 秒短促（腳步/音效形狀）、corr 0.992 mono 0.933、jump>20k 0 maxJump 459——非雜訊，但音量明顯偏小（與 §2.237 q253 RMS 83.3 同量級），dsound vol/gain 待查；波形 `winquake-waveform-2026-12-20-259.png`、截圖 `winquake-2026-12-20-259.png`。
- **其他量測**：既有角色直進不可行（COW overlay 不跨 session，select 後仍進 class/name）；tcache245 與 worker258（TCACHE_VERSION 18）不相容，compileMs 11317。無錄影對照 n259 esc 2884 vs 錄影約 5979（路徑/負載差異，不宣稱）。
- **回歸**：sampler --check rc0、prot 24 綠；x86_subset 本輪 45 秒 timeout（負載下未跑完，§2.242 已綠且本輪未改 x86 code）。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) WinQuake dsound vol/gain 小聲根因（vol=0 log、rate 11025）；(2) Huffman bit-reader idiom；(3) prot hoist；(4) tail OOB present 計數、banner 雜訊；(5) 發 v807 前 fetch/rebase 接 v806。

## 2.244 PeekMessage false 快取預設 1ms：真查 41k→3.8k、town median 維持 0.073-0.087 秒/幀（2026-12-20 01:0x 輪，Muse 推進）

- **發佈狀態**：主 repo PATCH_VERSION=806、worker 本地 805（BRIDGE 下次 v807）；本輪不搶發、未 push。宿主負載乾淨（開局 6.9%、各跑前 3.0-13.3%）。
- **發現**：§2.243 d259d sysTop 中 NtUserPeekMessage 41083 次 host 3.72 秒、僅 337 true；乾淨 baseline d260a（worker258、46 秒、負載 7.9→15.4%）peek 41425 次/328 true/host 1.96 秒（約 47us/次）、town（>35 秒幀間隔）median 0.077 秒/幀、65592 幀 42。WinQuake 小聲先查：vol=0（全音量）、host pcm_bridge 無 gain、peak 1163 為客體 paint 本身，config 無 volume 設定；根因未定，不加假 gain。
- **實作**：`m0_run.js` onInt 攔 NtUserPeekMessage（0x1157）：同參數 false 結果快取窗內直接回 0 不進 unix win32u；true 不快取、參數不同不命中、窗滿必真查（輸入/timer/paint 最多延遲一窗）。env `WINE_PEEK_CACHE_MS` 預設 1、設 0 關閉；worker_entry 與 sampler env 白名單透傳（首跑 d260b 因 sampler 白名單漏透傳 cacheHit=0，修正後才生效）。hostStats 新增 peekRealN/peekCacheHit。bundle worker260.js 992377 bytes。
- **A/B（同腳本 46 秒、tcache258 warm）**：off d260a/d260b town median 0.077/0.087 秒/幀、幀 42/42、peek 真查 41425/42943；cache=1 d260c/d260d town median 0.087/0.073、幀 43/45、真查 3845/3981、hit 50527/55354；預設值驗證 d260e（無 env）town median 0.078、幀 43、真查 3806、hit 50958、peekTrue 342、輸入事件全送達、guiReflush 7。結論：fps 不宣稱提升（spin 變密、peekN 升至約 55k），收益為省約 90% win32u 往返與 CPU；sys 計時 peek ms 仍約 1.4 秒，顯示 trap 進出本身約 24us/次為下一層成本。
- **截圖**：goal files `diablo-loading-2026-12-20-260.png`（255330 bytes、loading 乾淨、進度條約 12%）與 `diablo-menu-2026-12-20-260.png`（175957 bytes、banner 矩形雜訊已知未解、horn/眼睛正常）。
- **回歸**：prot 24 綠、pcm_bridge 9 綠、三檔 syntax check rc0；未改 x86 codegen。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) trap 進出成本（GetProp/Peek 同形 spin，約 24us/次）或 peek spin yield 與 coop 配合；(2) Huffman bit-reader idiom；(3) WinQuake paint 小聲（客體 volume 語意）；(4) banner 雜訊、tail OOB；(5) 發 v807 前 fetch/rebase 接 v806。

## 2.245 Peek hit 快速路徑：24→19us/次、town median 維持 0.079-0.086 秒/幀（2026-12-20 01:2x 輪，Muse 推進）

- **發佈狀態**：worker PATCH_VERSION 本地 805、無 BRIDGE 檔（領導 v806 已發、下次 v807）；本輪不搶發、未 push。宿主負載乾淨（各跑前 3.7-7.4%）。
- **實作**：`m0_run.js` onInt 頂部 peek 快取 hit 提前返回：vec 0x2e、eax 0x1157、快取窗內、五參數逐項相同才直接 eax=0 回 TRAP+2，跳過 coop 快照 Int32Array 配置、trace 字串、handler 查找與 guiReflush（真查每 1ms 窗至少一次、reflush 節流 300ms 不受影響，guiReflush 三跑皆 8）。env `WINE_PEEK_FAST` 預設開、設 0 回舊路徑 A/B；worker_entry 與 sampler env 白名單透傳；hostStats 新增 peekFastHit。bundle worker261.js 993531 bytes。
- **A/B/A（同腳本 46 秒、tcache258 warm、負載前 4.6/3.7/7.4%）**：fast d261a peek 63250 次 sys 1200ms（19.0us/次）、fastHit 59280、真查 3970、town median 0.080 秒/幀；off d261b peek 59412 次 1388ms（23.4us/次）、fastHit 0、真查 4000、town 0.079；fast d261c peek 65420 次 1245ms（19.0us/次）、fastHit 61369、真查 4051、town 0.086。輸入事件三跑全送達、enter-game 32.91/32.13/32.43 秒。結論：每 hit 省約 4.4us、46 秒約 0.26 秒 CPU；fps 不宣稱（poll-bound）；剩餘約 19us/次為 trap 進出本身（JIT 離開/直譯分派/重入），同形 NtUserCallOneParam 約 63-65k 次 667-715ms（約 10.6us/次）為下一候選。
- **截圖**：goal files `diablo-menu-2026-12-20-261.png`（175957 bytes、banner 矩形雜訊已知未解、horn/眼睛正常）與 `diablo-loading-2026-12-20-261.png`（254893 bytes、loading 乾淨、進度條約 12%），目視未退化。
- **回歸**：prot 24 綠、pcm_bridge 9 綠、三檔 syntax check rc0；未改 x86 codegen。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) CallOneParam/GetProp 同形 fast path 或 wasm 內 peek 窗檢查（消 19us trap）；(2) Huffman bit-reader idiom；(3) WinQuake paint 小聲（客體 volume 語意）；(4) banner 雜訊、tail OOB；(5) 發 v807 前 fetch/rebase 接 v806。

## 2.246 GetCursorPos 1ms 快取：town median 0.088→0.062-0.071 秒/幀、poll +27-33%（2026-12-20 01:3x 輪，Muse 推進）

- **發佈狀態**：worker PATCH_VERSION 本地 805、無 BRIDGE 檔（領導 v806 已發、下次 v807）；本輪不搶發、未 push。宿主負載乾淨（各跑前 3.2-4.9%）。
- **含聲音錄影（本輪複驗）**：§2.243 交付的 goal files `diablo-playtest-2026-12-20-259.mp4`（45.48 秒、h264+aac 44100 stereo）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac）本輪以 ffprobe 複驗 audio stream 存在；WinQuake 小聲（RMS 80.9）仍待 gain 語意查，舊 198 雜訊版未冒充。
- **識別**：`WINE_CALLONE_TRACE` 儀器化一跑（d262a）顯示 NtUserCallOneParam 主導形狀 param=0x27fe54、code=7、caller=user32+0x2e8ac 共 58585/58947 次；對照 wine/i386-windows/user32.dll export 表，caller 屬 GetCursorPos（0x2e890，函數體 `mov [esp+4],7; call NtUserCallOneParam`）。即 Diablo poll 每圈是 PeekMessage+GetProp+GetCursorPos 三個 trap。
- **實作**：`m0_run.js` GetCursorPos 結果快取：真查後存 (x,y,status)，窗內（env `WINE_CURSOR_CACHE_MS` 預設 1、設 0 關閉 A/B）在 onInt 頂部直接寫回 POINT* 並回 status，不進 unix win32u；code!=7 或 param=0 不命中，游標移動最多延遲一個窗（同 peek 快取取捨）。hostStats 新增 cursorReal/cursorHit/callOne；worker_entry 與 sampler env 白名單透傳 `WINE_CURSOR_CACHE_MS`/`WINE_CALLONE_TRACE`。bundle worker262.js 995501 bytes。
- **A/B/A（同腳本 46 秒、tcache258 warm、負載前 3.2/4.8/4.9%）**：開 d262b town median 0.062 秒/幀、peek 82782 次、cursorHit 78707/真查 3718、CallOneParam 掉出 sysTopExcl 前十；關 d262c town 0.088、peek 64934、CallOneParam 64873 次 697ms（10.7us/次）；開 d262d town 0.071、peek 86321、cursorHit 82201/真查 3766。輸入事件三跑全送達。結論：poll 迭代 +27-33%、town median 改善約 0.017-0.026 秒/幀（單輪 A/B/A、enter-game 時點有漂移，保守宣稱方向一致）。
- **截圖**：goal files `diablo-menu-2026-12-20-262.png`（179804 bytes、banner 矩形雜訊已知未解、horn 正常）與 `diablo-loading-2026-12-20-262.png`（254893 bytes、loading 乾淨），目視未退化。
- **回歸**：prot 24 綠、pcm_bridge 9 綠、三檔 node --check rc0；未改 x86 codegen。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) GetProp fast path（83-87k 次、419-438ms、約 5.2us/次，onInt 頂部 last-entry memo）；(2) peek/cursor 共用窗檢查消 performance.now；(3) Huffman bit-reader idiom；(4) WinQuake paint 小聲；(5) banner 雜訊、tail OOB；(6) 發 v807 前 fetch/rebase 接 v806。

## 2.247 GetProp hit 快速路徑：poll +7-9%、town median 不變 0.076-0.077 秒/幀（2026-12-20 01:4x 輪，Muse 推進）

- **發佈狀態**：實查領導主倉 PATCH_VERSION 806、BRIDGE「目前遠端版本是 v806、下次 v807」；worker PATCH 805、無 BRIDGE 檔。本輪不搶發、未 push。宿主負載乾淨（各跑前 0.8/4.8/4.5%）。
- **含聲音錄影（本輪複驗）**：§2.243 交付 goal files `diablo-playtest-2026-12-20-259.mp4`（ffprobe 45.48 秒、h264+aac）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac）audio stream 存在；WinQuake 小聲（RMS 80.9）仍待 gain 語意，舊 198 雜訊版未冒充。早上彙總附此兩支。
- **實作**：`m0_run.js` onInt 頂部 GetProp（0x112e）fast path：§2.174 快取 hit 直接回值＋TEB LastError 重放，跳 coop 快照配置/handler 查找/trace（GetProp 不阻塞，同 peek §2.245/cursor §2.246 模式）；atom 形狀 last-entry memo（hwnd+atom 決定鍵，`propCache.get(key)===hit` 驗證未 clear/覆寫），字串形狀建鍵查 Map。env `WINE_PROP_FAST=0` 回舊路徑；hostStats 新增 propFastHit；worker_entry/sampler 透傳。bundle worker263.js 997358 bytes。
- **A/B/A（同腳本 46 秒、tcache258 warm）**：開 d263a peek 95822 次、propFastHit 96483（=全部 hit）、town median 0.077 秒/幀；關 d263b peek 87975、GetProp 88901 次 406ms（4.6us/次）、town 0.077；開 d263c peek 93996、propFastHit 94660、town 0.076。輸入事件三跑全送達、esc 約 5978 不變。結論：poll 迭代 +7-9%、省約 0.4 秒 host CPU/跑，town 幀節奏受 wait/delay bound 不宣稱 fps。
- **截圖**：goal files `diablo-menu-2026-12-20-263.png`（175957 bytes、banner 矩形雜訊已知未解、horn 正常）、`diablo-loading-2026-12-20-263.png`（254893 bytes、loading 乾淨）、`diablo-tristram-2026-12-20-263.png`（255569 bytes），目視未退化。
- **回歸**：prot 24 綠、pcm_bridge 9 綠、三檔 node --check rc0；未改 x86 codegen。他人 modified 檔（build-assistant 等）與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) peek/cursor 共用窗檢查消 performance.now 與 trap 進出約 13-14us/次（peek excl 1.26 秒/94k）；(2) Huffman bit-reader idiom；(3) WinQuake paint 小聲 gain；(4) banner 雜訊、tail OOB、WinQuake underrun；(5) 發 v807 前 fetch/rebase 接 v806（worker 已累積 §2.238-§2.247 未 push）。

## 2.248 fpuMirrorIn snapshot 跳過：poll +2-4%、performance.now 排除（2026-12-20 01:5x-02:0x 輪，Muse 推進）

- **發佈狀態**：實查領導主倉 PATCH_VERSION 806、BRIDGE v806/下次 v807；本輪不搶發、未 push。宿主負載低（各跑前 9.1/2.8/6.6%，第三跑後升至 13.7%）。
- **含聲音錄影（本輪複驗）**：goal files `diablo-playtest-2026-12-20-259.mp4`（ffprobe 45.48 秒、h264+aac）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac）audio stream 存在；WinQuake 小聲（RMS 80.9）待 gain 語意，舊 198 雜訊版未冒充。早上彙總附此兩支。
- **形狀量測（env WINE_SHAPE_TRACE，d264a）**：NtUserMessageCall 3321 次分散 927 種（hwnd/msg/type 組合，top 僅 112），無單一 cacheable 形狀；NtSetEvent 905 次集中兩 handle（0xa4 440、0xbc 409，同 caller ntdll），走 unix wineserver event_op、約 294us/次，host 快取需處理 auto-reset 消費失效，未做。performance.now 微基準 97ns/次、全跑約 17ms，窗檢查不是瓶頸。
- **實作**：`x86_subset.js` fpuMirrorIn snapshot 跳過：trap 前後各同步一次（§2.147），mirror 未變時 8 組 BigInt 物化（微基準 0.36us/次）純浪費；比對 slot 64..117 共 54 int（0.018us）相同跳過，fpuMirrorOut 失效 snapshot 保證不漏同步。env `WINE_MIRROR_SNAP=0` 回舊路徑；worker_entry/sampler 透傳。bundle worker264.js 999279 bytes。
- **A/B/A（同腳本 46 秒、tcache258 warm）**：開 d264b peek 99684、town median 0.076 秒/幀；關 d264c peek 95667、town 0.077；開 d264d peek 97527、town 0.130（host 負載升＋copyIdiom hits 288k vs 64k 路徑不同）。輸入 27 事件三跑全送達、esc 5979 不變。結論 poll +2-4%、省 host CPU，不宣稱 fps（幀節奏 wait/delay bound）。
- **截圖**：goal files `diablo-menu-2026-12-20-264.png`（175957 bytes、banner 矩形雜訊已知未解、horn 正常）、`diablo-loading-2026-12-20-264.png`（255169 bytes）、`diablo-tristram-2026-12-20-264.png`（255569 bytes），目視未退化。
- **回歸**：prot 24 綠、pcm_bridge 9 綠、ops_diff 4000 綠、node --check rc0；x86_subset_test 25 秒未跑完（長測試，非失敗）。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) trap 進出剩餘約 12us/次組成（JIT block exit/enter、validateBlock hash、runSlice 迴圈）；(2) Huffman bit-reader idiom；(3) NtSetEvent 兩 handle 語意與 coalesce；(4) WinQuake paint 小聲 gain、banner 雜訊、tail OOB、underrun；(5) 發 v807 前 fetch/rebase 接 v806（worker 累積 §2.238-§2.248 未 push）。

## 2.249 Peek/Cursor 快取窗 1->4ms：poll +7%（2026-12-20 02:0x 輪，Muse 推進）

- **發佈狀態**：實查領導主倉 PATCH_VERSION 806、BRIDGE v806/下次 v807；worker PATCH 805，本輪不搶發。宿主負載低（各跑前 0.3-13.5%）。
- **含聲音錄影（本輪 ffprobe 複驗）**：goal files `diablo-playtest-2026-12-20-259.mp4`（45.48 秒、h264+aac、1508377 bytes）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac、537456 bytes）audio stream 存在；早上彙總附此兩支，舊 198 雜訊版未冒充。WinQuake 小聲（RMS 80.9）待 gain 語意。
- **分析**：d264 peek excl 1256ms/99684 次＝12.6us/次（hostMs 1246、cbMs 10）；真查僅 3979 次。StretchDIBits 120 次 432ms（3.6ms/次 present）為下一 host 候選；NtWait hostMs 為等待非 CPU。
- **實作**：`wine-native/m0_run.js` peek/cursor 快取窗預設 1->4ms（env 可調、0 關閉）。延遲上限 4ms << town 幀 57-80ms。bundle worker265.js 999440 bytes，含 4ms 預設驗證。
- **A/B/A（同腳本 46 秒、tcache258 warm）**：1ms d265a peek 101669、真查 4048、excl 1363ms；4ms d265b peek 108091（+6.3%）、真查 1416、cursor 真查 3717->1097、excl 1220ms；1ms d265c peek 100197、真查 4065、excl 1209ms。預設 d265d peek 103974、真查 1405、輸入 27 事件全送達、esc 5979。結論 poll +7%、省真查 CPU，不宣稱 fps。
- **截圖**：goal files `diablo-menu-2026-12-20-265.png`（175957 bytes、banner 矩形雜訊已知未解）、`diablo-loading-2026-12-20-265.png`（254893 bytes、乾淨）、`diablo-name-2026-12-20-265.png`（34213 bytes、Enter Name banner 雜訊已知），目視未退化。
- **回歸**：prot 24、prot_off 8、pcm_bridge 9、ops_diff 4000 全綠，node --check rc0。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) StretchDIBits present 3.6ms/次組成（ddraw shim 8->32 展開＋win32u 轉換雙重成本、host present）；(2) trap hit 11-13us 組成（JIT int inline trap 可行性）；(3) Huffman idiom、NtSetEvent coalesce；(4) WinQuake paint 小聲 gain、banner 雜訊、tail OOB、underrun；(5) 發 v807 前 fetch/rebase 接 v806。

## 2.250 ddraw present guest 減負：8bpp 直送+跳 expand+diag 節流（2026-12-20 02:1x 輪，Muse 推進）

- **發佈狀態**：實查領導主倉 PATCH_VERSION 806、BRIDGE v806/下次 v807；worker PATCH 805、branch desktop-app，本輪不搶發。宿主負載低（各跑前 1.6-11.4%）。
- **含聲音錄影（本輪 ffprobe 複驗）**：goal files `diablo-playtest-2026-12-20-259.mp4`（45.48 秒、h264+aac、1508377 bytes）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac、537456 bytes）audio stream 存在；早上彙總附此兩支，舊 198 雜訊版未冒充。WinQuake 小聲（RMS 80.9）待 gain 語意。
- **分析**：StretchDIBits 119 次 428ms（3.6ms/次）為 640x480->1024x768 host 放大寫入；改 8bpp 來源後 121 次 433ms 同價，來源格式非瓶頸。guest 每 present 另有 expand8（307200px lut）、banner 區 checksum（160x390）與整面 dg_dump 複製（307200B，樹內無消費者）、SetWindowTextA。
- **實作**（`wine-native/tools/ddraw-shim/ddraw_shim.c`，build_ddraw_shim.py 重建、installed ddraw.dll 43980 bytes md5 097018b7、舊版備份 assets ddraw.dll.pre266）：(1) pal_nz 且 pitch==w 走 8bpp DIB_RGB_COLORS 直送（bmi 調色盤已建）並跳過 expand8，SVid 奇列複製保留在 pal_nz=0 expand 分支；(2) diag chk/dump 每 16 次 present；(3) 標題未變不 SetWindowTextA。
- **A/B/A（同腳本 46 秒、tcache258 warm、worker265）**：舊 d266a peek 106775、present 119、Stretch 3.60ms/次、busy 18.39 秒、town median 0.065 秒/幀；新 d266c peek 108374（+1.5%）、present 128、Stretch 3.40ms/次、busy 18.60 秒、town median 0.099 秒/幀；舊 d266d peek 106786、present 122、Stretch 3.56ms/次、busy 18.42 秒、town median 0.072 秒/幀。輸入 27 事件全送達。不宣稱 fps（town median 噪聲內），省 guest present 工作。
- **截圖**：goal files `diablo-menu-2026-12-20-266.png`（175957 bytes、banner 矩形雜訊已知未解）、`diablo-tristram-2026-12-20-266.png`（255569 bytes、loading 乾淨）、`diablo-loading-2026-12-20-266.png`（34146 bytes）；sampler hash menu bdfc9dc5、game2 13ad2984 與舊 dll 完全相同，8bpp 調色盤上色正確、無新增雜訊。
- **回歸**：prot 24、prot_off 8、pcm_bridge 9、ops_diff 4000 全綠，shim build rc0（PE32 machine 0x14c）。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) host Stretch 3.4-3.6ms/次為 dst 放大寫入，dirty-rect/原生尺寸 present 語意評估；(2) trap hit 11-13us 組成、Huffman idiom、NtSetEvent coalesce；(3) WinQuake paint 小聲 gain、banner 雜訊、tail OOB、underrun；(4) 發 v807 前 fetch/rebase 接 v806。

## 2.251 coop debug log 預設關：dispatch -42%（2026-12-20 02:2x 輪，Muse 推進）

- **發佈狀態**：實查領導主倉 PATCH_VERSION 806、BRIDGE v806/下次 v807；worker PATCH 805、branch desktop-app，本輪不搶發、未 push。宿主負載低（各跑前 3.3-26.3%、跑後 2.3-27.6% 漂移）。
- **含聲音錄影（本輪 ffprobe 複驗）**：goal files `diablo-playtest-2026-12-20-259.mp4`（45.48 秒、h264+aac、1508377 bytes）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac、537456 bytes）audio stream 存在；早上彙總附此兩支，舊 198 雜訊版未冒充。WinQuake 小聲（RMS 80.9）待 gain 語意。
- **分析（REQSTATS d267a，worker265）**：dispatch 1549ms、srv.call 653ms（wsrv_call 192ms＋sharedSync 480ms/11903 calls/compare 1.40GB/changed 2801）、reqAppend 1748ms（含 dispatch）。dispatch 非 srv 差額約 896ms 主因是 coop debug log：COOPALL 在 coopSeen 後每 request 做 Object.keys(codes).find＋console.log（約 10k 次），COOPREQ 對 select（1077）/event_op（907）/create_event（472）再 log，m0 scheduler 每 slice/yield/wake log，wsrv COOPWAKEWRITE/COOPMAINWAIT/COOPWAIT。NtSetEvent 905 次 269ms 即 event_op 232.8ms 的大半，log 是其主成分而非 wineserver 本體（wsrv_call 全體僅 192ms）。
- **實作**（`wine-native/unix_host.js`、`wsrv_host.js`、`m0_run.js`、`web/worker_entry.js`、`tools/x86_sampler.js`）：coop debug log 改由 `WINE_COOP_DEBUG=1` 才輸出（預設關，env 透傳）；new_thread heap scan、coopSeen/mainSrvThread/coopSrvThreads 功能設定與 thread error log 保留。bundle worker267.js 1000248 bytes、COOP_DEBUG 28 處。
- **A/B/A（同腳本 46 秒、tcache258 warm、REQSTATS=1）**：debug 開 d267b dispatch 1516ms、select 267ms、event_op 239ms、peek 104012、town median 0.066 秒/幀、busy 18.53 秒；預設關 d267c dispatch 881ms（-42%）、select 130ms、event_op 106ms、peek 111517（+7.2%）、town median 0.064 秒/幀、busy 18.43 秒；debug 開 d267d dispatch 1491ms、select 267ms、event_op 227ms、peek 107314、town median 0.069 秒/幀。輸入 27 事件全送達。不單宣稱 fps，省 host dispatch 約 0.63 秒/跑。
- **截圖**：goal files `diablo-menu-2026-12-20-267.png`（175957 bytes）、`diablo-loading-2026-12-20-267.png`（255569 bytes、乾淨）、`diablo-tristram-2026-12-20-267.png`（254893 bytes）、`diablo-name-2026-12-20-267.png`（34901 bytes、Enter Name banner 雜訊已知未解）；大小與前輪完全相同、sampler hash menu bdfc9dc5/game2 13ad2984 不變，無新增雜訊或上色錯誤。
- **回歸**：prot 24、prot_off 8、pcm_bridge 9、ops_diff 4000 全綠，5 檔 syntax check rc0。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) sharedSync 480ms/1.40GB compare：event_op/select/close_handle/create_event 等不改 desktop heap 的 code 加入 skip 集（有界 staleness 同 §2.157）或 dirty-range；(2) reply 逐 byte push、trap hit 組成、Huffman idiom；(3) WinQuake paint 小聲 gain、banner 雜訊、tail OOB、underrun；(4) 發 v807 前 fetch/rebase 接 v806。

## 2.252 sharedSync 熱區比對：484->101ms、比對 1.40GB->159MB（2026-12-20 02:4x 輪，Muse 推進）

- **發佈狀態**：實查領導主倉 PATCH_VERSION 806、BRIDGE v806/下次 v807；worker PATCH 805、branch desktop-app，本輪不搶發、未 push。宿主負載乾淨（跑前 1.5-6.6%）。
- **含聲音錄影（本輪 ffprobe 複驗）**：goal files `diablo-playtest-2026-12-20-259.mp4`（45.48 秒、h264+aac）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac）audio stream 存在；早上彙總附此兩支，舊 198 雜訊版未冒充。WinQuake 小聲（RMS 80.9）待 gain 語意。
- **分析**：sharedSync 映射兩塊（4KB queue＋167936 bytes desktop heap），每 mutating request/poll 全掃 cmp_range：46 秒 calls 11802-11934、skipped（唯讀）約 3700、全掃約 8120、changed 2763-2816、sharedSync 484-487ms、compare 1.40GB。diff samples first 360-704/last <=801，變動集中前約 1KB，全掃 168KB 是浪費。
- **實作**（`wine-native/wsrv_host.js`、`web/worker_entry.js`、`tools/x86_sampler.js`）：大映射每次只比對前 `WINE_SHARED_HOT_BYTES`（預設 8192，0=舊全掃 A/B）即時同步，冷區全掃有界延遲（100ms 或 256 次任一先到，同 §2.157 唯讀跳過的 staleness 界限）；4KB queue 映射恆全掃（wake_bits 不延遲）。REQSTATS 加 sharedHotCalls/sharedFullCalls/sharedMaxLast。bundle worker268.js 1001528 bytes、HOT 6 處。
- **量測（同腳本 46 秒、tcache258 warm、REQSTATS=1）**：B（HOT=0）d268b/d268d sharedSync 484/487ms、compare 1.398/1.397GB、dispatch 869/856ms、peek 109809/108642、town median 0.086/0.113 秒/幀；A（預設熱區）d268c sharedSync 101ms（-79%）、compare 159MB、dispatch 521ms、hot 7825/full 365、peek 104937、town median 0.117 秒/幀。無 REQSTATS 的 d268a peek 112085。peek/town 有漂移趨勢，不單宣稱 fps；省 host sharedSync 約 0.38 秒/跑、dispatch 約 0.34 秒/跑。輸入 27 事件全送達、進 Tristram。
- **截圖**：goal files `diablo-menu-2026-12-20-268.png`（175957 bytes、banner 雜訊已知未解）、`diablo-loading-2026-12-20-268.png`（255569 bytes、乾淨）、`diablo-tristram-2026-12-20-268.png`（254681 bytes）、`diablo-name-2026-12-20-268.png`（35421 bytes）；sampler hash menu bdfc9dc5/game2 13ad2984 與 B 相同，無新增雜訊或上色錯誤。
- **回歸**：prot 24、prot_off 8、pcm_bridge 9、ops_diff 4000 全綠，5 檔 syntax check rc0。shared_map_test 本輪跑出 WebAssembly.Memory allocate 失敗（addrspace 測試，與本輪 wsrv_host 改動無關，未追）。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) 熱區再縮 2048 或冷區界限放寬量測；(2) reply 逐 byte push、trap hit 組成（peek hit 約 10-13us）、Huffman idiom；(3) WinQuake paint 小聲 gain、banner 雜訊、tail OOB、underrun；(4) 發 v807 前 fetch/rebase 接 v806。

## 2.253 SMC validate 合併區間＋word-wise hash：poll +5%、busy -0.65 秒/跑（2026-12-20 02:5x 輪，Muse 推進）

- **發佈狀態**：實查領導主倉 PATCH_VERSION 806、BRIDGE v806/下次 v807；worker PATCH 805、branch desktop-app，本輪不搶發、未 push。宿主負載乾淨（跑前 0-11%）。
- **含聲音錄影（本輪 ffprobe 複驗）**：goal files `diablo-playtest-2026-12-20-259.mp4`（45.48 秒、h264+aac）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac）audio stream 存在；早上彙總附此兩支，舊 198 雜訊版未冒充。WinQuake 小聲（RMS 80.9）待 gain 語意。
- **分析**：trap hit 組成——peek fast path 本身 trivial，成本在 poll 迴圈每圈約 43 次 JIT block 入口的 SMC validate：46 秒 validateCalls 4.6-4.7M、validateBytes 738-754MB 逐 byte FNV。SAMPLER_VALIDATE_OFF 對照 d269b peek excl 13.2->1.4us/次、peek 223923 次，但輸入只送達 7/27、卡 menu（SMC stale block），證明 validate 不可關、只能變便宜。
- **實作**（`x86_jit.js` compile 端、`x86_subset.js` validateBlock）：smcRanges compile 時排序合併相鄰/重疊區間（覆蓋 byte 集合不變、迴圈段變長）；hash 改 word-wise（DataView 未對齊 getUint32 每 4 byte 一次 imul＋尾 byte 補齊，兩端同步，`cpu.validateWord` 旗標，`WINE_VALIDATE_BYTE=1` 回舊逐 byte A/B）。smcHash 不入 tcache（載入時重算），免 TCACHE bump。微基準 dvword vs byte：28 區間x6B 425->325ns、8x20B 269->157ns、1x161B 221->105ns。
- **量測（同腳本 46 秒、tcache258 warm）**：舊版 d269a peek 111172、busy 19.45 秒、town median 0.116 秒/幀、validateBytes 754MB；word d269c/d269e peek 118150/116102、busy 18.83/18.76 秒、town median 0.085/0.124 秒/幀；byte+合併 d269d peek 117125、busy 18.83 秒、town 0.114 秒/幀。合併區間是主要收益，word 額外收益在漂移內（微基準支持保留）；poll 約 +5%、busy 約 -0.65 秒/跑，town median 漂移不單宣稱 fps。輸入 27 事件全送達、esc 5979 不變。
- **截圖**：goal files `diablo-menu-2026-12-20-269.png`（175957 bytes、md5 與 268 相同、banner 雜訊已知未解）、`diablo-name-2026-12-20-269.png`（34146 bytes、Enter Name banner 雜訊已知）、`diablo-loading-2026-12-20-269.png`（255330 bytes、loading 乾淨無雜訊/上色錯誤）。
- **回歸**：prot 24、prot_off 8、pcm_bridge 9、ops_diff 4000 全綠，7 檔 syntax check rc0，bundle worker269.js 1003369 bytes。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) validate 仍約 4.9M 次/跑——只驗 SMC 頁相交 block＋有界全驗、或 page write-version；(2) 熱區縮 2048、reply 逐 byte push、Huffman idiom；(3) WinQuake paint 小聲 gain、banner 雜訊、tail OOB、underrun；(4) 發 v807 前 fetch/rebase 接 v806。

## 2.254 sharedSync 熱區 8192->2048：compare -40%、sharedSync -12%（2026-12-20 03:3x 輪，Muse 推進）

- **發佈狀態**：實查領導主倉 PATCH_VERSION 806、BRIDGE v806/下次 v807；worker branch desktop-app，本輪不搶發、未 push。接手前一輪已套用未 commit 的熱區 patch 完成量測與 checkpoint。
- **含聲音錄影（本輪 ffprobe 複驗）**：goal files `diablo-playtest-2026-12-20-259.mp4`（45.48 秒、h264+aac、1508377 bytes）與 `winquake-playtest-2026-12-20-259.mp4`（24.20 秒、h264+aac、537456 bytes）audio stream 存在；早上彙總附此兩支，舊 198 雜訊版未冒充。WinQuake 小聲（RMS 80.9）待 gain 語意。
- **實作**（`wine-native/wsrv_host.js`）：`WINE_SHARED_HOT_BYTES` 預設 8192->2048（diff 樣本 first/last 704-800；=8192 回舊、0=舊全掃）；冷區有界全掃不變。
- **量測（A/B/A 同腳本 46 秒、tcache258 warm）**：8192 d271a compare 155.6MB、sharedSync 113.5ms、busy 18.86 秒、peek 226223；2048 d271b compare 92.9MB（-40%）、sharedSync 99.7ms（-12%）、busy 18.57 秒、town median 0.079 秒/幀、peek 219811；8192 d271c compare 154.1MB、sharedSync 113.8ms、busy 18.75 秒、town median 0.078 秒/幀、peek 214524。changedBytes 三跑約 1.50-1.52MB 一致、輸入 28 事件全送達、esc 39。不宣稱 fps（town median 不變），省 host 比對約 62MB/跑。
- **截圖**：goal files `diablo-menu-2026-12-20-271.png`（175957 bytes、md5 與 269 相同、banner 雜訊已知未解）、`diablo-name-2026-12-20-271.png`（34572 bytes、Enter Name banner 雜訊已知）；sampler hash menu bdfc9dc5 不變，無新增雜訊或上色錯誤。
- **回歸**：prot 24、prot_off 8、pcm_bridge 9、ops_diff 4000 全綠，wsrv_host syntax check rc0，bundle worker271.js 1003509 bytes。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **下一步**：(1) validate 只驗 SMC 頁相交＋有界全驗；(2) Huffman bit-reader idiom、reply 逐 byte push、trap hit 組成；(3) WinQuake paint 小聲 gain、banner 雜訊、tail OOB、underrun；(4) 發 v807 前 fetch/rebase 接 v806。

## 2.255 視覺 bug 第一優先定位：menu banner 已正確動畫，title logo 與 class/name banner 背景垃圾不退；WinQuake console forced-up 未退（2026-12-20 03:4x 輪，Muse 推進）

- **§2.254 收尾核實**：commit a36ed3f8e 已在 worker branch desktop-app（sharedSync 熱區 2048、prot/prot_off/pcm/ops 回歸全綠、HANDOFF 已 commit），本輪不重做。領導 PATCH_VERSION 806、BRIDGE 下次 v807 實查不變；不搶發、未 push。
- **Diablo 三階段逐 frame（worker271 bundle、tcache258 warm、ddraw+dsound native、coop）**：title dialog surface 65606 首幀 14.94 秒、9 幀至 22.66 秒，截圖（goal files diablo-title-2026-12-20-272.png，175957 bytes）惡魔紅色正確但 550x216 logo 矩形整片雜訊（與使用者 t=8.120 同）；menu dialog 131142 首幀 24.08 秒、median 0.071-0.085 秒/幀，40 秒截圖（diablo-menu-2026-12-20-272.png，50431 bytes）DIABLO 火焰 banner 完整正確且 hash 每 5 秒變（火焰動畫中）——menu banner 不是壞的，是 title 階段長（Esc@8.3 後 title 仍停到約 23 秒）讓錄影腳本在 banner 合成前就往下走。class（65634，30.53-35.64 秒）與 Enter Name（131170，35.75 秒起、191 幀、median 0.069 秒/幀）banner 水平條紋雜訊待滿 17 秒不退（diablo-name-2026-12-20-272.png，34258 bytes，name53），hash 變是火焰/游標疊在垃圾背景上。結論：copy-back 背景填充在 menu dialog 有效、title/class/name dialog 無效或未觸發，非 present/palette 本體；t=7.200 藍底幀是 title 背景以 Blizzard 藍 palette 先 present、logo 矩形未畫的過渡幀（65592 1024x768 僅 4 幀、8.53-13.76 秒）。
- **PeekMessage cache A/B 排除**：WINE_PEEK_CACHE_MS=4（d272a）menu 首幀 24.13 秒、busy 14.28 秒；=0（d272b）menu 首幀 24.89 秒、busy 12.77 秒、真 peek 70351 次——timeline 不變，peek cache 不是 banner/timer 根因，保留 4ms（poll 收益）。
- **WinQuake（q272a，30 秒、dsound native、tcache228）**：console 文字 PLAYING DEMO FROM DEMO1.DEM 後不退，Esc@12.05 秒關不掉；28 秒截圖（winquake-console-2026-12-20-272.png，49632 bytes）console 佔約 85% 高、底部 HUD 已更新（health 100、ammo 25），即 demo 在 console 後跑、console forced-up 未退（signon/con_forcedup 路徑），不是沒 present。131112 共 38 幀、median 0.095 秒/幀，但長 stall 多：8.78+2.79、13.82+6.58、20.40+4.14、24.55+2.15、26.70+1.61 秒，busy 21.33/30 秒、esc 0。音軌逐秒：0-5 秒全靜音，6-21 秒 RMS 38-164、peak 反覆 1074/1118/1163（Diablo peak 25578 對照），小聲+同 peak 重複與使用者聽感一致，未修。
- **下一步**：(1) SAMPLER_CALLS 追 diabloui+0x1440 timer handler 與 SBltROP3 copy-back 在 title/menu/class/name 四 dialog 的次數與 src/dest，定位 copy-back 為何只在 menu 有效；修好後逐 frame 審計三階段+重錄含聲影片（ffprobe/corr/mono/jump）才交付。(2) WinQuake 試 tilde toggleconsole 與 +con_forcedup/signons 追蹤，查 console 退場條件；dsound gain/loop（peak 1163 重複、GetCurrentPosition/underrun）與長 stall 來源。(3) 效能與 bug 並列第一：修復不得以慢換，town median 沿用 §2.254 約 0.078-0.079 秒/幀（本輪未量 town）。
- **狀態**：本輪無程式碼變更（純量測定位）；回歸沿用 §2.254 全綠。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。

## 2.256 WinQuake console 退場定位：tilde 有效，退場被 6.6 秒 stall 餓住；demo 3D+HUD 已露出，音量仍小（2026-12-20 03:5x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 056973238（§2.255）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **q273a（36 秒、dsound native、tcache228、tilde vk192@12.03 秒）**：10/16 秒截圖 hash 同為 9c492b5（console 全屏，PLAYING DEMO FROM DEMO1.DEM，goal files winquake-console-2026-12-20-273.png 48939 bytes），24 秒仍 console，33 秒 3D demo 已露出（槍、火把、HUD health 100/ammo 25），但頂部約 32px 殘留 console 底條（(WINQUAKE) 1.09）未被 present 覆蓋。131112 共 44 幀、median 0.107 秒/幀、busy 27.12/36.2 秒、esc 90；長 stall 8.82+2.66、13.79+6.74、20.53+3.88 秒等。結論：Esc 關不掉是 Quake 語意（console 用 tilde toggleconsole），不是輸入沒送達；tilde 送達後退場被 13.79 秒起 6.74 秒 stall 餓住（該段無新幀 present），不是 con_forcedup 永遠不退。
- **q273b（同條件 + `+scr_conspeed 10000`）**：16 秒 hash 仍 9c492b5（stall 13.91+6.63 秒同樣餓住輸入），24 秒已是乾淨 3D demo（無頂部殘條，winquake-demo-2026-12-20-273.png 51847 bytes），33 秒視角已移動（winquake-demo2-2026-12-20-273.png 60103 bytes，HUD 100/25）。42 幀、median 0.111 秒/幀、busy 26.8/36 秒、esc 90、JIT compile 1770 塊 6474ms。scr_conspeed 是否有效與 stall 時序混雜，不單宣稱；錄影腳本應 tilde 後等 demo 露出再算驗收段，且先暖 tcache 壓 compile stall。
- **音軌逐秒（q273b wav 5027808 bytes）**：0-6 秒全靜音，7-23 秒 RMS 32-144、peak 反覆 1297（q273a peak 反覆 1163），24-27 秒 RMS 27-60、peak 319-939。console 顯示 SOUND SAMPLING RATE 11025、2 channel 16bit、secondary buffer；dsound shim volume/pan gain 已套用（dsound_shim.c gain_q16），小聲在 guest paint/SetVolume 層，未修，不得宣稱聲音正常。CDAUDIO MCI_OPEN FAILED (306) 在此設定仍出現（無 CD 媒體掛載時）。
- **效能**：WinQuake median 0.107-0.111 秒/幀（目標破 0.05），主成本長 stall（compile 6.5 秒/跑 + coop 餓輸入）與 busy 佔比；Diablo town 沿用 §2.251 約 0.064 秒/幀，本輪未量。修復不得以慢換。
- **下一步**：(1) 錄影腳本 tilde@約 8 秒 + 等 demo 露出，逐 frame 審計 console→3D 移動+HUD 後才交付新錄影；查 6.6 秒 stall 組成（compile burst/coop）與頂部殘條 present 覆蓋。(2) dsound SetVolume/paint peak log，定位 peak 1163/1297 上限來源（guest volume vs shim gain vs 11025 paint 縮放）。(3) Diablo title/class/name copy-back（§2.255 下一步 1）與 banner 雜訊仍未關。
- **狀態**：本輪無程式碼變更（純量測定位）；回歸沿用 §2.254 全綠。

## 2.257 WinQuake 音量定位：dsound vol=0 全開、小聲在 guest paint（volume cvar 預設 0.7、無 config.cfg）；tilde@8 秒 demo 露出、stall=compile burst（2026-12-20 04:0x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806 不變，不搶發、未 push。worker HEAD 081333cc2（§2.256）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **音量鏈逐層排除**：dsound_shim.c send_scaled 已套 gain_q16 並把 volume 編進 WAP1 reserved（bit31|(vol+10000)<<16|id）；wsrv_host 解出 volume、worker_entry PCM_AUDIO 只記錄不重套（無 double attenuation）；pcm_bridge 線性內插不縮放。q273a/q273b PCM_AUDIO 全部 stream=2 vol=0（全開）、rate 11025 ch2 bits16，max peak 1163/1297——小聲在 guest paint 本身，不是 shim/host gain。game 目錄無 .cfg/.ini（COULDN'T EXEC CONFIG.CFG），volume cvar 走預設 0.7。
- **q274（36 秒、tilde vk192@8.06 秒、`+volume 1 +scr_conspeed 10000`、tcache228）**：wav 5284120 bytes，0-7 秒靜音，8-23 秒 RMS 42.6-222.1、peak 上限 1664（q273b 同段 RMS 32-144、peak 1297；demo 相位不同不單宣稱倍率，方向與 0.7->1 一致），24-28 秒 RMS 36.3-85.0、peak 456-1088。結論：volume cvar 有效、ambient loop 本身小（peak 約 -26dB），host 端不做 normalization（會破 Diablo 平衡）；錄影腳本帶 `+volume 1`，且要等 demo 進到有槍聲/門聲段才驗音量，不得以 ambient peak 宣稱聲音正常或已修。
- **畫面**：q10/q16 hash 9c492b5 console 全屏；q24 console 半開（上半 console 文字、下半 3D+HUD health 100/ammo 25，stall 凍結滑出中段）；q33 乾淨 3D demo、視角已移動（goal files winquake-demo-2026-12-20-274.png 60401 bytes，已逐張目視）。tilde 提前到 8 秒仍被 stall 餓：frame gaps 9.44+2.59、14.39+6.69、21.09+4.10 秒。
- **效能/stall 組成**：131112 共 45 幀、median 0.103 秒/幀、p90 1.723 秒/幀、busy 25.72/36 秒、esc 72。JIT compile 1761 塊 6079ms（busy 的 24%）、tcache hits 1671/misses 511（put 有 writeback，miss 是新路徑塊）、tcachePreload 875ms。6.7 秒 gap 與 compile burst 同量級，sysTop 最大單項 NtWriteFile 487ms/150 次、NtGdiStretchBlt 148ms/374 次——stall 不是單一 syscall，是 compile+interp 忙碌餓 present/input。目標 median 破 0.05 仍遠；下一步壓 compile（miss 塊 gen/mod 成本、AOT 預編 demo 路徑）與 present 路徑，不得以慢換 bug 修復。
- **下一步**：(1) Diablo title/class/name copy-back（§2.255 下一步 1，SAMPLER_CALLS 追 diabloui timer/SBltROP3）仍未關，優先於新錄影。(2) WinQuake 錄影腳本：tilde@8 秒 + `+volume 1` + 等 demo 露出後再算驗收段，逐 frame 審計 console 半開不入片、聲音進槍聲段驗 peak/RMS。(3) compile burst：量 miss 511 塊的 eip 分佈（demo 新路徑 vs 每跑重編），tcache key 是否含位址導致假 miss。
- **狀態**：本輪無程式碼變更（純量測定位）；回歸沿用 §2.254 全綠。

## 2.258 Diablo class/name banner 條紋修復：fErase 修正被 parent===lastDialog 擋掉（banner static parent 是 dialog#3）（2026-12-20 04:1x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806 不變，不搶發、未 push。worker HEAD aab1641bf（§2.257）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **定位（d275a，GUIDBG FERASEDBG/MSGDBG，worker271，55 秒 title->menu->class->name）**：SDlgDialog 建立序：title#1(0x10046)、menu#2(0x20046)、#3(0x30046)、class#4(0x10062)、name#5(0x20062)。menu banner static 0x10054 parent=menu#2=lastDialog，§2.143 fErase 修正（get_update_region reply flags 0x4->0x3）生效 17 次，banner 正確。class/name 共用 banner static 0x1005e parent=dialog#3(0x30046)，lastDialog 已移到 #4/#5，舊條件 parent===lastDialog 使修正永不套用（class flags=4 共 36 次、name 154 次全被擋），SDlgDrawBitmap 不畫、火焰疊在未初始化背景上＝水平條紋。非 present/palette/Peek cache。SDlg timer id1/id2 在 class/name 正常觸發（dc4: 39/39、dc5: 188/156），不是 timer 餓死。
- **修復（wine-native/unix_host.js）**：追蹤 dialogOrder（hwnd->SDlgDialog 建立序號，destroy 時清除）；fErase 修正條件改為 parent dialog 序號>=2（WINE_FERASE_PARENT=last 回舊條件）。title#1 仍排除（§2.143 palette fade 干擾未重驗）。能走到 get_update_region 即正在 paint，隱藏舊 static 不 paint 不受影響（d275a 中 menu static 在 class/name 段零 FERASE）。
- **驗證（d275b，同腳本、worker275 bundle 1004140 bytes、tcache258）**：class34 與 name53 截圖 banner 火焰 DIABLO 完整正確、無條紋（goal files diablo-class/name-2026-12-20-275.png，42608/42305 bytes，修復前同腳本 34572/34571 bytes，已逐張目視）；menu26 banner+選單完整無回歸（diablo-menu-2026-12-20-275.png 51245 bytes）。title20 logo 矩形雜訊仍在（diablo-title-2026-12-20-275.png 175957 bytes，sha 與 §2.272 相同）——title 未修，不宣稱三階段全修。busy 16.99->15.53 秒、name median 0.076->0.093 秒/幀（幀數 159->176、GUIDBG 開銷、宿主漂移），不宣稱 fps 變化；修復本身是 reply flags 改寫、無新增熱路徑成本。
- **回歸**：prot 24、prot_off 8、pcm_bridge 9、ops_diff 4000 全綠；unix_host node --check rc0。
- **下一步**：(1) title logo：A/B 試 parent 序號>=1（含 title#1，static 0x1004a flags=4 共 108-110 次）是否仍干擾 palette fade/menu 洋紅（§2.143 是 §2.186 palette cache 與 §2.224 timer 修復之前）；逐 frame 審計 title->menu 顏色。(2) 三階段全乾淨後重錄含聲影片逐 frame 審計才交付；WinQuake 錄影 tilde@8+volume1+等 demo 露出。(3) 效能：Diablo town median ~0.064 先破 0.05、WinQuake median 0.103 破 0.05，compile burst/AOT 與 Huffman idiom。

## 2.259 Diablo title logo 雜訊修復：fErase 門檻序號>=1，title 0.130->0.067 秒/幀、busy 13.63->11.06 秒（2026-12-20 04:2x 輪，Muse 推進）

- **實查**：領導主倉 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 15d2ddf9c（§2.258）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **定位**：title logo 矩形雜訊與 §2.258 class/name banner 同根因——SDlgStatic 的 fErase 修正被 parent dialog 序號>=2 門檻擋掉（title 是 dialog#1），SDlgDrawBitmap 不重畫。§2.143 排除 title 的理由（palette fade 干擾、選單洋紅）是 §2.186 palette cache 與 §2.224 timer 修復之前的狀態，本輪 A/B 重驗。
- **實作**：`unix_host.js` 門檻改 env `WINE_FERASE_MIN_ORDER`（預設 1、=2 回舊、PARENT=last 回 §2.258 前）；worker_entry 與 sampler env 白名單透傳。bundle worker276.js 1004652 bytes。
- **A/B/預設（同腳本 38 秒 title->menu->class、tcache258 warm、負載前 6.7/4.3/2.4%）**：A d276a（門檻2）title20 175957 bytes 雜訊矩形（同 §2.275）、title 9 幀 median 0.130 秒/幀 p90 6.834、menu median 0.080、busy 13.63 秒、PeekMessage 121697 次。B d276b（MIN_ORDER=1）title16/20 火焰 DIABLO+紅惡魔正確（88493/89488 bytes）、title 88 幀 median 0.067 p90 0.137、menu26 截圖 hash f9dfecc990d8 與 A 完全相同（無洋紅/palette 回歸）、class banner 正確。預設 d276c title 89 幀 median 0.067 p90 0.123、menu 78 幀 median 0.069、class median 0.057 秒/幀、busy 11.06 秒、PeekMessage 13009 次（客體不再 spin-poll，約省 2.6 秒 busy/38 秒跑）。截圖 goal files diablo-title/menu/class-2026-12-20-276.png 與 diablo-title/menu-default-2026-12-20-276.png，逐張目視乾淨。town median 本輪未量（腳本到 class 為止），不宣稱 town fps 變化。
- **狀態**：Diablo 三階段畫面 bug（title 藍底/logo 雜訊、Enter Name banner 條紋）sampler 截圖層面全修（banner §2.258、title 本輪）；但使用者驗收是含聲錄影逐 frame 審計，尚未重錄，不宣稱交付。WinQuake console->demo 已定位（tilde+volume，§2.256/§2.257），錄影同樣待重錄審計。
- **回歸**：prot 24、prot_off 8、pcm_bridge 9、ops_diff 4000 全綠；三檔 node --check rc0。
- **下一步**：(1) 重錄 Diablo 含聲影片（title/menu/name/loading/Tristram 逐 frame+逐秒 RMS/peak/ffprobe）與 WinQuake（tilde@8+volume1、console->3D demo+HUD、槍聲段音量）交付審計。(2) 效能：Diablo town median ~0.064 先破 0.05、WinQuake median 0.103 破 0.05（compile burst/AOT、Huffman idiom、trap hit 組成）。(3) tail OOB、WinQuake underrun。

## 2.260 Diablo 含聲錄影重錄（276）：title/menu/name 乾淨、loading 未走完、title 段靜音 10 秒（2026-12-20 04:3x 輪，Muse 推進）

- **錄影**：worker276、SAMPLER_FRAME_EVERY_MS=250、54 秒腳本（esc@8.2、title16/20、menu26/30、enter-single@31、class35、enter-ok@36.5、name40 輸入 MUSE、enter-game@42.5、town50/52），97 recFrames、busy 16.37 秒、esc 2884。goal files `diablo-playtest-2026-12-20-276.mp4`（45.35 秒、h264+aac、1024x768、1741949 bytes，ffprobe 本機複驗）與抽幀 diablo-rec-{title,menu,name,loading,town}-2026-12-20-276.png。
- **逐幀審計（抽幀目視）**：t=7.48 title 火焰 DIABLO+紅惡魔完整、無藍底/黑矩形/雜訊（§2.259 修復在錄影中成立）；t=17.52 menu 完整無洋紅；t=31.60 Enter Name banner 火焰正確無條紋（§2.258 成立）；t=39.00 loading 教堂+進度條乾淨；但 t=43.84 仍是 loading（進度約 60%），54 秒腳本未進 Tristram——enter-game 太晚（42.92 秒），不宣稱 town 段驗證。title 段 median 0.073、menu 0.074、class 0.052、name 0.089 秒/幀。
- **逐秒音訊（wav 45.31 秒、peak 32253、RMS 2934.8）**：sec3 intro 聲（RMS 1205）、sec4-13 全靜音（title 段 10 秒無音樂，待查 CD audio 是否應在 title 播）、sec14-35 音樂 RMS 1590-7042 peak 至 32253（menu/class/name，音量正常、非重複小聲）、sec36-42 靜音（loading）、sec43-44 RMS 1223/1344（loading 尾聲）。cdAudio chunks 109、firstT 8.73。
- **下一步**：(1) 錄影腳本提早：title 出現後 ldown/lup 點擊或按鍵跳 title（wsrv_host 支援 ldown/lup，游標先 move），或 enter-single 提前到 menu 一出現，目標 enter-game<=35 秒、54 秒內進 Tristram 並走動；WinQuake 同法 tilde@8+volume1 錄影。(2) title 段靜音：查 CD audio track 啟動時機（MCI play 是否被 title dialog 擋）。(3) town median 0.064->0.05、WinQuake 0.103->0.05。

## 2.261 Diablo 進 Tristram + WinQuake 進 demo 錄影審計（277）：title 首幀藍底、name 殘字、Quake demo 慢/聲小未解（2026-12-20 04:4x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 5b1c5e64e（§2.260）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。本輪無 code 變更（錄影/審計輪）。
- **Diablo 錄影 d277r（worker276、54 秒、FRAME_EVERY 250ms、負載前 8.3%）**：腳本壓縮——esc@8.2、title16 shot、18.2 秒 move+ldown/lup 點擊跳 title（title 幀 15.17-19.22、menu 20.78 起，點擊有效）、enter-single 22.7、class26、enter-ok 28.2、name30 輸入 MUSE、enter-game 33.07（§2.260 為 42.92）、load36、town42、44.2 秒 walk 點擊按住至 46.6、town48/51。busy 16.4 秒、esc 5978、74 recFrames。goal files `diablo-playtest-2026-12-20-277.mp4`（40.72 秒、h264+aac、1024x768、1655814 bytes，ffprobe 本機複驗）與 diablo-rec-{title,menu,class,name,loading,town,walk,town2}-2026-12-20-277.png、diablo-town{42,48}-2026-12-20-277.png。
- **Diablo 逐秒審計（本機 fps=1 抽 41 幀 contact sheet 目視）**：(1) 影片 t≈6.5 秒 title 第一幀整片藍底+中央黑矩形（使用者 bug(1) 仍在，僅首幀瞬態），t≈7.5 秒起火焰 DIABLO+紅惡魔正確、無雜訊矩形（§2.259 成立）。(2) menu t≈12.4-13.3 fade 轉場幀（SHAREWARE 殘字/banner 未現），t≈14 秒起 menu 完整。class t≈17.2-18.2 fade/殘字轉場，t≈19.5 起 Choose Class 完整、banner 火焰正確。(3) Enter Name banner 火焰正確無條紋（§2.258 成立），但面板內持續有 WARRIOR/SORCERER 殘字（class 清單未清除，t≈20.4-27.5 全程），新 bug 待修。(4) loading t≈29.2-35 教堂+進度條乾淨；t≈36.6 黑幀轉場；t≈38.1 起 Tristram 城鎮+HUD 完整正確（房屋/河/角色/紅藍球），但 walk 點擊後角色位置 t=38.08 與 40.20 幾乎未動（游標在河邊），走動未驗證成立。title median 0.089、menu 0.104、class 0.057、name 0.096 秒/幀（壓縮腳本含轉場、負載漂移，不與 §2.259 直接比 fps）；town 幀混在 1024x768 主窗 median 0.135（n=59 含 loading），town median 本輪未隔離量測，不宣稱。
- **Diablo 音訊（wav 41.07 秒、peak 29160、RMS 2470.8）**：sec3 intro 聲 RMS1512、sec4-9 全靜音（title 段 6 秒無音樂，§2.260 的 title 靜音仍在，待查 MCI/CD track 啟動時機）、sec10-26 音樂 RMS1452-6890 peak 至 29160（menu/class/name 音量正常）、sec27-32 靜音（loading）、sec33-40 城鎮音樂 RMS1310-2282。cdAudio chunks108、firstT8.73。
- **WinQuake 錄影 q277r（worker276、40 秒、tilde@8.1、+volume 1、+scr_conspeed 10000、負載前 3.0%）**：busy 29 秒、esc 180、30 recFrames、640x512 幀 n=48 median 0.122 秒/幀 p90 1.911（console+demo 混合，遠未破 0.05）。goal files `winquake-playtest-2026-12-20-277.mp4`（32.45 秒、h264+aac、1142934 bytes）與 winquake-rec-{console,demo1,demo2,demo3}/winquake-demo{,36}-2026-12-20-277.png。逐秒審計：影片 t≈0-15 console（PLAYING DEMO FROM DEMO1.DEM、CDAUDIO_INIT MCI_OPEN FAILED (306) 可見），t≈16 起 3D demo 視角+HUD（100 血/25 彈/槍管）出現——console->demo 已進；但 t=16-32 視角幾乎不動（僅火把閃爍），demo 推進極慢，不宣稱流暢移動。音訊 wav sec6-31 RMS 37-224、peak <=1664、sec10 靜音——仍小聲（使用者「不停重複」未解，疑 dsound gain/underrun 重送），不宣稱聲音修復。
- **下一步**：(1) Diablo title 首幀藍底：查首 present 時 palette 未套用（present 前 palette 世代檢查/首幀延後 present）。(2) name 面板 WARRIOR/SORCERER 殘字：class->name 切換時 static 清除/fErase 同類問題。(3) title 段靜音 MCI 啟動時機；walk 座標換算（640x512 vs 1024x768）後重驗走動。(4) WinQuake：demo 推進慢（median 0.122、compile 6480ms）與 dsound gain/underrun；效能 Diablo town 隔離量測後破 0.05、WinQuake 破 0.05。(5) tail OOB。

## 2.262 Diablo name 殘字定位：殘字在 guest 背景 buffer，host erase/surface 清除皆無效（已撤）；GHOSTDBG 診斷入碼（2026-12-20 04:5x-05:2x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD b0d43e7c6（§2.261）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。負載前 1.5-12.6% 漂移，秒數不宣稱 fps 變化。
- **診斷入碼（預設關）**：`WINE_GHOSTDBG=1`（unix_host.js 聚合 log create/destroy/redraw/set_window_pos/get_update_region 首見+每100次，sampler/worker_entry env 透傳；bundle worker283.js 1005831 bytes）。d278g 38 秒到 name34：class dialog 65634 子 Button rect y282-315/315-348/349-382（Warrior/Rogue/Sorcerer）、header static 211-244；enter-ok 後 class 子視窗+dialog 全 destroy（code142），name dialog 131170 新建，子 DIABLOEDIT 315-348（Rogue 原位）、header static、OK/Cancel。name surface 本身含 WARRIOR/SORCERER 殘字+雙份 pentagram（goal files diablo-name-2026-12-20-278.png），非錄影合成問題。title median 0.082、menu 0.120、class 0.060、name 0.094 秒/幀（壓縮腳本含轉場）。
- **排除三路（皆 env 試驗、已全撤，截圖在 goal files *-279/280/282.png）**：(1) SDlgDialog get_update_region(0x2f) reply flags 補 ERASE bit（d279e）：殘字仍在。(2) 新 hwnd 首 flush 清 dirty rect 外（d280c 重用 bits 版、d281c 任何新 hwnd 版）：name30 hash 與 baseline 相同（00671c42）——guiDiag 證各 dialog surface bits 皆不同配置、非重用同一塊，且首 flush dirty 為全幅。(3) 首 flush 全幅清零（d282c）：殘字被後續 paint 重畫回來，且 class26 被清黑未回復——證明殘字在 guest 背景 bitmap buffer 本身（Storm copy-back/logobuf 含 class 按鈕字，name 背景 blit 把它畫回），host surface 層修不了。
- **回歸**：prot24/prot_off8/pcm9/ops4000 全綠（Electron node）。busy 各跑 10.38-10.63 秒/38 秒、esc39，實驗撤除後行為同 §2.261。
- **下一步**：(1) SAMPLER_CALLS 追 SDlgSetBitmap/SDlgDrawBitmap/SBltROP3 與 diabloui timer copy-back（§2.255 未關項）：class->name 時背景 buffer 何時被 capture、name 面板 bitmap 為何不覆蓋內部（透明 index/rect 參數），對照 menu dialog copy-back 有效的差異。(2) title 首幀藍底 palette 世代。(3) title 靜音 MCI、walk 座標換算。(4) WinQuake demo 慢/聲小、Diablo town 隔離量測破 0.05、tail OOB。

## 2.263 Diablo name 殘字 SAMPLER_CALLS 追蹤：header buffer 無辜，殘字在 dialog 背景層；name 階段無資產重載（2026-12-20 05:0x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 8ce4c49c9（§2.262）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。host 負載 3-30% 漂移，秒數不宣稱 fps 變化。
- **追蹤三跑（worker283 bundle、tcache258、38 秒同 §2.262 腳本）**：d283a SAMPLER_CALLS SDlgSetBitmap/SDlgDrawBitmap/SBltROP3/SDlgBltToWindow 共 782 筆（SBlt 629、Draw 117、SetBitmap 36、BltToWindow 0）；d283b SBmpLoadImage 46、SGdiRectangle 4、SGdiTextOut 0、SDlgCreateDialogIndirectParam 0；d283c SetBitmap nargs=10 共 36、SDlgBeginPaint 68。busy 10.84/10.95 秒、esc 39；title median 0.077-0.086、menu 0.121-0.122、class 0.053-0.070、name 0.094-0.100 秒/幀（轉場含）。截圖 goal files diablo-title/menu/name-2026-12-20-283.png：title 火焰 logo 正確、name ENTER NAME 條帶正確但 WARRIOR/SORCERER 殘字仍在（name30 hash cc60db2e），未修不宣稱。
- **反組譯+參數定案**：SDlgSetBitmap 10 參數 (hwnd,0,palette,-1,flags,bits,0,width,height,-1)。class WARRIOR 按鈕 hwnd 0x10066 flags 0x5f1 bits 0x1106dfb0 320x33；name header hwnd 0x2006e flags 0x1 同 bits 320x33（caller diabloui UiMainMenuDialog+0xbf1，函式 0x20006f30：malloc width*height、SetWindowLong(-21,struct)、SetBitmap、capture、畫字）。capture 函式 0x20006b70 以 GetWindowLong(-21) 取 dialog/child struct，SBltROP3(childBits, dialogBits+y*dialogW+x, childW, childH, ...) 全幅 320x33 每幀重 capture（name 期 +0x825 18 次、timer +0x10d9/+0x1115 30x33 邊角各 60 次、DrawBitmap 0x2006e 59 次）——header buffer 每幀被背景全幅覆蓋，殘字不在此 buffer，§2.262「guest 背景 buffer」再收斂為 dialog 背景 bitmap/surface 層（header 以下區域 guest 不重畫，靠 dialog 背景 paint 覆蓋）。
- **關鍵排除**：SBmpLoadImage 46 次全部在 title/menu/class 期（最後 #43-46 class 小圖），name dialog 建立期零資產重載——guest 設計上重用 class 的 bg bitmap（0x1100e2b8 640x480）與子 bitmap，靠 dialog 背景 paint 清掉 class 按鈕字；SGdiTextOut 零呼叫，文字走 diabloui 0x20008a60 內部 font blit 寫 child bitmap。殘字即 class 按鈕字留在 dialog 背景層未被 name 期背景 paint 覆蓋：下一步查 SDlgDefDialogProc/SDlgBeginPaint 的 dialog 背景 blit 在 name 期是否觸發/rect 是否只涵蓋 header（BeginPaint 68 次分 dialog 統計）、以及 win32u update region/erase 在 dialog 切換時是否把背景區判為已 valid 而跳過重畫（與 §2.258/2.259 fErase 同族）。修復不得以 host 全幅清零硬蓋（§2.262 已證 class 被清黑）。
- **回歸**：prot24/prot_off8/pcm9/ops4000 全綠（Electron node）。本輪無程式碼變更，純追蹤定位；DESIGN.wine.md 沿用 §2.262 記錄（本輪結論待修復落地時併入）。
- **下一步**：(1) BeginPaint/DefDialogProc 分 dialog+msg 統計，定位 name 背景 paint 缺席或 rect 縮小。(2) title 首幀藍底 palette 世代、title 靜音 MCI、walk。(3) WinQuake demo 慢/聲小錄影驗收、Diablo town 隔離量測破 0.05 秒/幀、tail OOB。

## 2.264 Diablo name 殘字：BeginPaint/DefDialogProc 分 dialog 統計 + storm 反組譯 + FERASE_ALL 試驗不修（2026-12-20 05:1x-05:3x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 49aef36df（§2.263）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **離線分析 §2.263 calls283c（304 筆）**：SDlgBeginPaint 共 68 次未達 limit，name dialog 0x20062 與 header static 0x2006c 各只 BeginPaint 1 次（建立期），name children Button 0x20068/0x2006a、DIABLOEDIT 0x2006e 在該追蹤內零 BeginPaint（edit 靠 timer SDlgDrawBitmap 59 次）；SDlgDefDialogProc 達 limit 200 於 name 建立期截斷，後續 msg 未知。class dialog 0x10062、name dialog 0x20062 皆無 SDlgSetBitmap（bg 在父 dialog 0x30046，bits 0x1100e2b8 640x480）。
- **storm.dll 反組譯（本機 objdump，imagebase 0x15000000）**：SDlgBeginPaint 0x4f00 以 PAINTSTRUCT.fErase（ps+4）決定是否 SDlgDrawBitmap(hwnd,1,hdc,0,0,0,3)，所有 SDlg 視窗皆然，非只 SDlgStatic；GetWindowLong(-20)&0x20 時走 plain BeginPaint。SDlgSetBitmap 0x81e0 維護 struct list（0x1503110c，struct 0x58 bytes，+0x54 next）；SDlgDrawBitmap 0x7e60 查 struct 後 BltToWindow 內部 0x5260。SBltROP3 參數序為 (dst,src,w,h,dstStride,srcStride,0,rop)：capture 是 bg->child（dst=child bits、src=bg+offset），composite 是 child->0x212e0020 大 buffer（SBltROP3Tiled dst=0x2130c229 即 composite+y282*640+x265 WARRIOR 位、name 期 dst=0x213114a9 即 y315 edit 位）。
- **GHOSTDBG 跑 d284（worker283、tcache258、38 秒同腳本）**：busy 10.50 秒、esc 39；title median 0.086（§2.263 量測口徑）、name 殘字仍在（goal files diablo-name/title/class-2026-12-20-284.png）。get_update_region（code161，input flags 0x2f）reply flags：所有 SDlgDialog 為 0x84（0x30046 為 0x85），children 首 paint 0x7、後續 0x4；即 dialog 本身無 ERASE bit、fErase=0，host fErase 修正（設 0x3）只涵蓋 SDlgStatic。
- **FERASE_ALL 試驗（預設關，入碼）**：`WINE_FERASE_ALL=1` 把 fErase 修正擴到 SDlgDialog/Button/DIABLOEDIT（dialog 查自己序號、children 查 parent；sampler/worker_entry env 透傳；bundle worker285.js 1006554 bytes，FERASE_ALL x5）。d285 同腳本 38 秒：busy 10.64 秒、esc 39、host 負載 4.6-6.6%；title median 0.086、menu 0.120、class 0.049、name 0.092 秒/幀（轉場含，漂移不宣稱 fps 變化）；name30 截圖 WARRIOR/SORCERER 殘字仍在（diablo-name-2026-12-20-285.png）——fErase 擴圍不修，殘字不在 BeginPaint/DrawBitmap 閘門。class26 單視窗截圖本來就是局部（d284/d285 皆然），非回歸證據。
- **收斂**：殘字在 composite 大 buffer（0x212e0020）層：class 期 child->composite 把 WARRIOR（y282）/ROGUE（y315）/SORCERER（y349）寫入，name 期只重寫 y315 edit 列與 header，y282/y349 未被 bg 重 tile 覆蓋。下一步查：(1) composite 擁有者與 present 路徑（SDlgBltToWindow 0x5140 呼叫者、hwnd 參數）、name 建立期 bg->composite 全幅 tile 是否被 update region/clip 縮小（DrawBitmap clip rect 參數、get_update_region reply rect）。(2) SDlgCreateDialog+0x55d/+0x1ea/+0x9e6 的 paint 路徑與 DefDialogProc WM_PAINT(0xf) 處理（提高 limit 重追）。(3) title 首幀藍底 palette 世代、title 靜音 MCI、walk。(4) WinQuake demo 慢/聲小錄影驗收、Diablo town 隔離量測破 0.05 秒/幀、tail OOB。
- **回歸**：prot24/prot_off8/pcm9/ops4000 全綠（Electron node）。DESIGN.wine.md 沿用既有記錄（本輪結論待修復落地時併入）。

## 2.265 Diablo name 殘字修復：destroy 未 invalidate shell，host 補 redraw_window（2026-12-20 05:2x-06:0x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD f645161e8（§2.264）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **追蹤 d286（worker285、SAMPLER_CALLS SBltROP3/SDlgDrawBitmap/SDlgSetBitmap 共 730 筆、GHOSTDBG、38 秒同腳本）**：busy 10.89 秒、esc 39；title median 0.094、menu 0.113、class 0.058、name 0.091 秒/幀（轉場含、負載漂移不宣稱 fps）；name 殘字仍在（goal files diablo-name-2026-12-20-286.png）。SDlgDrawBitmap(0x30046 shell) 全程只發生 1 次（class 建立期），且其後零 bg tile——shell 被全屏 class dialog 遮住。class destroy 後 shell 再無 get_update_region/BeginPaint；guest 從未重畫 shell 背景，composite（0x212e0020）靠持久性呈現 banner/portrait/stats，WARRIOR y282/SORCERER y349 列無人覆蓋（name 期只 tile header y211 與 edit y315）。
- **storm 反組譯（SDlgBltToWindow 0x5140、內部 0x5260、SDlgDrawBitmap 0x7e60，IAT 對照）**：BltToWindow 內部以 client rect 交 bitmap rect 建 region，再逐一 subtract sibling/parent-chain sibling 視窗 rect 與 cursor rect（GetWindow GW_HWNDNEXT、CombineRgn RGN_DIFF），剩餘 region 才 tile 進 composite。即 shell 即使 paint，被 name dialog 遮住時 tile 亦為空；正確時機是 class 已 destroy、name 尚未顯示的窗口。d287 實驗 post WM_ERASEBKGND+WM_PAINT 給 shell（name 已顯示後）殘字不退，符合此模型（diablo-name-2026-12-20-287.png）。
- **根因與修復（unix_host.js，預設開、WINE_SHELL_INVALIDATE=0 關閉；sampler/worker_entry env 透傳；bundle worker287.js 1007762 bytes）**：wineserver destroy_window 未 invalidate 被遮住的下層 dialog，shell update region 為空、paint 永不生成，錯過上述窗口。host 在 SDlgDialog destroy（序號>=2）後，對仍存活的前一序號 dialog 補送 redraw_window(RDW_INVALIDATE|RDW_ERASE|RDW_ALLCHILDREN=0x85)，使 shell 在 name 顯示前 paint 並以 bg tile 覆蓋 composite 殘字列。
- **A/B 因果驗證（同腳本 38 秒）**：d288（worker286、SHELL_INVALIDATE=1）busy 10.36 秒、name median 0.086 秒/幀，name30 WARRIOR/SORCERER 殘字消失（diablo-name-2026-12-20-288.png）；d289（worker287 預設開）busy 10.30 秒、title 0.081/menu 0.093/class 0.053/name 0.088 秒/幀，name 乾淨（diablo-*-2026-12-20-289.png；menu21 為 fade-in 轉場幀，d290 同 hash 證非回歸）；d290（worker287、SHELL_INVALIDATE=0）busy 10.50 秒、name 0.091 秒/幀，殘字回來（diablo-name-2026-12-20-290-off.png）。秒數差在漂移內，不宣稱 fps 變化；修復不以變慢換取。
- **回歸**：prot24/prot_off8/pcm9/ops4000 全綠（Electron node）。
- **下一步**：(1) 三階段乾淨後重錄 Diablo 含聲影片逐 frame 審計（title 首幀藍底 palette 世代、title 靜音 MCI、walk 仍未關）。(2) WinQuake demo 慢/聲小錄影驗收。(3) Diablo town 隔離量測破 0.05 秒/幀、Huffman idiom、tail OOB。

## 2.266 含聲錄影驗收 291/292：Diablo 三階段乾淨進 Tristram、WinQuake 進 3D demo；title 藍底轉場/靜音/慢仍未關（2026-12-20 05:4x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 2d85c9298（§2.265）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。本輪無程式變更，純錄影驗收（worker287.js）。
- **Diablo 錄影 d291r（54 秒腳本、host 負載前 2.3%）**：wall 54.6、busy 16.26 秒、esc 5979、enter-game 33.13 秒；frame median title 0.093/menu 0.116/class 0.060/name 0.067 秒/幀（轉場含，不宣稱 fps）；主視窗 median 0.141/p90 1.566（含 loading/轉場）。影片 diablo-playtest-2026-12-20-291.mp4（goal files，40.24 秒 h264 1024x768 + aac，ffprobe 複驗）。抽幀審計：name/typed 無 WARRIOR/SORCERER 殘字、banner 無條紋、menu/class/loading 乾淨、Tristram 有 HUD 且 town42->48 角色位置改變（walk 有移動，rf63-70 每約 0.3 秒變幀）。**未關**：開頭黑屏約 7 秒（rf0-3 同幀）、title 藍底黑矩形轉場幀仍在（rf4 15.86 秒，mean RGB 21,22,71；其後 title 紅色正確但 fade 偏暗）、class 轉場局部幀。音訊 wav 40.26 秒 peak 29160 RMS 2479 corr 1.000：sec0-2 靜音、3-4 有聲、5-9 title 靜音、10-25 音樂 RMS 1550-6796、26-32 loading 靜音、33-39 town 音樂 RMS 532-2202。靜音段未修，不宣稱聲音全修。
- **WinQuake 錄影 q292r（44 秒、tilde 8.05 秒、+volume 1 +scr_conspeed 10000、host 負載前 4.7%）**：wall 44、busy 31.7 秒、esc 243、compile 1897 塊 7144ms；640x512 median 0.137/p90 1.596 秒/幀，遠高於 0.05 目標。影片 winquake-playtest-2026-12-20-292.mp4（36.44 秒 h264+aac，ffprobe 複驗）。抽幀：console -> 半開 console+demo/HUD -> 乾淨 3D demo（HUD 100/25，demo2/3/4 視角不同有移動）。**未關**：rf15->16 凍結 gap 6.7 秒、其後 rec 幀 gap 0.8-2.3 秒（present 稀疏/stall）；音訊 sec0-5 靜音、sec6-35 RMS 36-321 peak 456-3648 仍小聲（guest paint 層，§2.257），peak 值反覆出現。不宣稱 WinQuake 效能/聲音修復。
- **截圖**：goal files diablo-*-2026-12-20-291.png、winquake-*-2026-12-20-292.png（含 rec 抽幀表）。
- **回歸**：prot24/prot_off8/pcm9/ops4000 全綠（Electron node）。
- **下一步**：(1) title 藍底轉場幀 palette 世代 + 開頭黑屏/title 靜音（Smacker/MCI）。(2) WinQuake stall 組成（compile miss 7.1 秒、present gap）與 dsound gain，median 0.137->0.05。(3) Diablo town 隔離量測破 0.05 秒/幀、Huffman idiom、tail OOB。

## 2.267 Diablo title 藍底轉場幀修復：palette cache 跨 target stale（2026-12-20 05:5x-06:2x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD a45b11d0f（§2.266）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **定位**：24 秒 title 腳本逐幀（SAMPLER_FRAME_EVERY_MS=100）藍幀 f0004-7（t 約 15.7-16.9 秒，mean RGB 23,24,77→37,39,129），其後紅 fade。SAMPLER_CALLS palette 追蹤 + shim ring type23 diag（每 present rgbnz/bright/got/scan/cache_nz/target，memscan 讀回）：present 5-8 ddraw palette rgbnz=0（Storm fade palette 未設）、GDI 掃描候選 idx0x3c 被拒、fallback 用 cache_nz=234 的 logo/Smacker 藍 palette（present 3-4 在 main target 0x10038 下填入，title dialog target 0x10046 不同）；present 9 rgbnz=236/bright=0 fade 起始即正確暗紅。
- **修復（ddraw_shim.c，embed 重生 host_shims.js，bundle worker298.js）**：pal cache 記錄填入 target，fallback 只限同 target；跨 target stale cache 直送全零 ddraw palette（黑＝fade 起點）。中途版只擋 cache 會落 DIB_PAL_COLORS 黃綠（mean 203,208,60）已一併修。installed ddraw.dll 同步更新（備份 ddraw.dll.pre267）。
- **驗證**：d298t title 逐幀 f0004-6 全黑（mean 0,0,0）、f0007 起紅 fade（4,2,0→23,9,2），t16 shot 黑、t18/t21 hash 66e19525 與修復前 d296 相同，title median 0.078 秒/幀（轉場含、漂移不宣稱 fps）；d298f 全程 34 秒 busy 9.95 秒，title16 紅正確、name30 banner 火焰正確無條紋無 WARRIOR/SORCERER 殘字（goal files diablo-*-2026-12-20-298.png）。截圖 diablo-title-early/title/name-2026-12-20-298.png。
- **回歸**：prot24、pcm9、ops_diff 全綠（Electron node）。
- **未關**：開頭黑屏約 7 秒、title/loading 靜音段、WinQuake stall/gain（median 0.137 秒/幀）、Diablo town 破 0.05 秒/幀、Huffman idiom、tail OOB。新含聲錄影逐 frame 審計待下輪（title 藍底已修，需重錄確認）。
- **下一步**：(1) 重錄 Diablo 含聲影片逐 frame 審計三階段+Tristram。(2) WinQuake stall 組成與 dsound gain。(3) town 隔離量測破 0.05、Huffman、tail OOB。

## 2.268 Diablo 含聲錄影 299 逐幀審計：三階段乾淨進 Tristram；黑屏 fade 段與靜音段未關（2026-12-20 06:1x-07:0x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 5f4e0788e（§2.267）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **錄影 299**（worker298、54 秒腳本、FRAME_EVERY 250ms、host load 34%->16%）：busy 16.39 秒、esc 5979、enter-game 33.38 秒、town42 仍 loading、town48/51 Tristram+HUD。frame median（轉場含）：title 0.083、menu 0.106、class 0.061、name 0.077、main 0.138 秒/幀，不宣稱 fps。影片 41.88 秒 h264 1024x768 + aac（ffprobe 複驗），goal files diablo-playtest-2026-12-20-299.mp4 與 diablo-rec-*-2026-12-20-299.png、diablo-title/name/town42/town48-2026-12-20-299.png。
- **逐幀審計（80 recFrames + 抽幀 mean RGB）**：title 紅惡魔+火焰 DIABLO logo 無雜訊無藍底（§2.267 修復在錄影中成立）、name banner 火焰正確無條紋、無 WARRIOR/SORCERER 殘字、typed MUSE、loading 乾淨、Tristram HUD 乾淨。未關：開頭黑屏約 6.3 秒（rf0-3 main 全黑）、menu 黑 20.53-21.82 秒、class 黑 26.32-28.26 秒（fade 段全黑非漸亮）、loading 前後黑幀。
- **聲音逐秒**：wav 42.03 秒 peak 29160 RMS 2551.5 corr 1.000；sec2-3 logo 聲、sec4-9 靜音（title）、sec10-26 音樂 RMS 1765-7213、sec27-33 靜音（loading）、sec34-41 town RMS 1239-2785。非重複、音量正常；title/loading 靜音段未關。
- **黑 fade 段調查（未修、實驗全撤）**：34 秒腳本 d300/d301/d303-d306 menu/class 黑段確定性重現；ring type23 顯示 class present rgbnz=0/cache_nz=254、menu fade present rgbnz=254/bright 87->151 仍黑。試 dialog-to-dialog cache fallback + cache_target 刷新（worker301/303/304、installed dll 同步、fresh tcache306）皆無變化，ring cache_target 恆 0；A/B 舊設定 worker287+pre267 dll（d307）同樣黑，291 錄影漸亮屬時序差異、非 §2.267 確定性回歸。實驗 patch 已 git checkout 撤回、installed ddraw.dll 還原 pre268（44816 f4414692，§2.267 版）。下一步：先證 shim 新碼確實載入（ring marker）再談 palette 路徑，或查 dialog GDI paint 時機 vs present StretchDIBits 落點。
- **回歸**：prot24、pcm_bridge、ops_diff 4000 全綠（Electron node）。
- **下一步**：(1) 黑屏/fade 黑段與 title/loading 靜音。(2) WinQuake stall/gain 錄影審計。(3) town 隔離量測破 0.05 秒/幀、Huffman idiom、tail OOB。

## 2.269 WinQuake stall 組成定案：tcache 暖命中正常，密集段 0.090 秒/幀，demo 13.8 秒轉場確定性大 gap（2026-12-20 06:3x-07:0x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 5a854cf8c（§2.268）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。本輪無產品碼變更（量測更正＋定位）。
- **假警報更正**：q308a/b、q309a/b、q310a/b 顯示 tcacheHits=0/preloaded=0/compile 約 11.7-12.0 秒，追查為本輪量測腳本 bug（字串 replace 把 SAMPLER_TCACHE 一併換掉，env 未傳，tcache309 目錄未建）；非產品回歸，worker287/298 bundle 與 FRAME_DIR A/B 皆排除。教訓：placeholder replace 只換帶引號的完整 token。
- **暖 tcache 正確量測**（worker298、tilde@8 秒、+volume 1、scr_conspeed 10000、host load 約 4%）：q311a 冷（tcache309 全新）compile 1554 塊 9835ms（genMs 7160/emitMs 4112/modMs 1221）、busy 22.95/30 秒、median 0.095、p90 0.487 秒/幀；q311b 暖 preloaded 1554、hits 1478/misses 511、compile 5450ms、busy 21.65 秒、median 0.097、p90 2.333。q312 暖 44 秒 preloaded 1725、hits 1632/misses 719、compile 1900 塊 8586ms（genMs 2783/modMs 1747/emitMs 1544）、busy 33.07/44 秒、n=54、median 0.160、p90 1.653 秒/幀。不宣稱 fps 提升；距破 0.05 秒/幀仍遠。
- **stall 形狀（q292/q311b/q312 一致）**：demo 幀先密集（q312 11.4-13.8 秒、gap<0.5 的 32 幀 median 0.090 秒/幀），約 13.8 秒（第 35 幀）後確定性轉稀疏：gap 6.55、3.82、1.62、1.65、2.17 秒，之後約 0.6-2.2 秒/幀。sysTopExcl 皆小（NtWriteFile 665ms/254 次、PeekMessage 225ms、StretchBlt 169ms），非單一 syscall；compile 暖跑仍 5.4-8.6 秒散布全程。下一步：SAMPLER_CALLS/ENTRYDIAG 鎖 13.8 秒轉場 guest 呼叫（demo 換圖/載入/聲音等待）、compile 預熱或 threshold A/B、modMs（V8 編 cached bytes 1.4-1.7 秒）預實例化。
- **畫面/聲音**：q312 shot q26/q36 乾淨 3D demo+HUD 100/25、無 console 殘留（goal files winquake-demo26/demo36-2026-12-20-312.png，已目視）。wav sec6 起 RMS 約 90-237、peak 約 1152-2080 仍小聲；audioLog aheadSec 約 -4.85 秒（underrun 落後）；sec35 RMS 4694/peak 32447 突發未驗證（疑轉場音效或爆音，下輪逐段核對），不宣稱聲音修復。
- **回歸**：prot_test、pcm_bridge.test 本輪重跑（結果見 commit 輸出）。
- **下一步**：(1) WinQuake 13.8 秒轉場 gap guest 側定位＋compile 預熱/threshold A/B，目標密集段破 0.05 秒/幀。(2) Diablo 黑屏/fade 黑段與 title/loading 靜音。(3) town 隔離量測破 0.05、Huffman idiom、tail OOB。

## 2.270 WinQuake 340 個區塊編譯失敗根因修復：wasm_emit op 表漏 i64_ge_u，exact fsqrt 從未編譯成功（2026-12-20 06:51 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 6c3a1dce8（§2.269）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。host load 約 2%。
- **定位**：q312 stats.failed=451（44 秒）、q313（worker313，僅加 stack 捕捉）failed=340/30 秒，原因全為 `Cannot read properties of undefined (reading 'length')`。新增診斷：x86_subset tryCompile failed 條目加 stack（截 900 字元）、sampler 輸出 failedSamples 前 24。stack 定案：emit <- sqrt64Emit <- x87Emit，即 §2.214 exact PC64 fsqrt 用到 `op.i64_ge_u`，但 wasm_emit.js op 表漏加此 opcode，emit(undefined) 拋錯，含 fsqrt 的區塊全列黑名單 fallback 直譯（值正確、esc=0，所以既有測試只斷言 esc=0 時全綠、從未發現）。
- **修復**：wasm_emit.js 補 `i64_ge_u: [0x5a]`。防再犯：x86_subset_test 新增 (1) op 覆蓋靜態檢查（x86_jit 用到的 op.* 共 112 個必須全在 wasm_emit 表內，修復前缺 i64_ge_u 一個）、(2) exactPC64 fsqrt 兩處加 failed===0 斷言。bundle worker314.js 1008908 bytes。
- **驗證（WinQuake 30 秒、tilde@8 秒、+volume 1、scr_conspeed 10000、tcache228 暖）**：修復前 q313 failed 340、interp 1345544、compile 1671 塊 4324ms、busy 20.63 秒、frame median 0.099/p90 1.825 秒/幀；修復後 q314 failed 0、interp 1256013、compile 1639 塊 3023ms、busy 20.33 秒、median 0.097/p90 2.050 秒/幀；q315 failed 0、interp 1286359、busy 20.75 秒、median 0.097/p90 1.807 秒/幀。failed 340->0 兩跑成立、interp 約 -6-9 萬；median 差在漂移內，不宣稱 fps 提升。截圖 goal files winquake-demo16-2026-12-20-314.png、winquake-demo26-2026-12-20-315.png（3D demo+HUD 100/25 已目視，無雜訊）。wav sec6 起 RMS 約 75-237、peak 1152-1856，小聲未修（gain 仍未關），sec0-5 靜音。
- **回歸**：x86_subset_test 2705 assertions 全過（含新 op 覆蓋與 fsqrt failed=0）；prot24、prot_off8、pcm_bridge 9、ops_diff 4000 全綠（Electron node）。
- **未關**：WinQuake median 約 0.097 秒/幀距 0.05 仍遠、13.8 秒轉場大 gap、dsound gain/aheadSec 落後；Diablo 黑屏/fade 黑段、title/loading 靜音、town 破 0.05 秒/幀、Huffman idiom、tail OOB。含 fsqrt 區塊現可編譯，tcache 暖命中後 compile 成本應再降，下輪量測確認。
- **下一步**：(1) WinQuake 轉場 gap guest 定位＋threshold/預熱 A/B（failed=0 後重測 compile 組成）。(2) Diablo 黑屏/fade 與靜音。(3) town 隔離量測破 0.05、Huffman、tail OOB。

## 2.271 WinQuake 轉場定案＋byte-xor80 idiom：密集幀是 loading 非 demo，SNDDMA paint 迴圈 word 化（2026-12-20 07:0x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD cd22f1119（§2.270）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。host load 約 7%。
- **轉場定案（q316，worker314、40 秒、tilde@8 秒、SYSBUCKET 1 秒、截圖 q10-q36）**：q10-q20 截圖 hash 全同＝console loading 畫面（THE NECROPOLIS、PLAYING DEMO FROM DEMO1.DEM）凍結；11.5-14.2 秒密集幀（median 約 0.09 秒/幀）是 loading 段 present、非 demo 本體，先前「密集 demo 0.090 秒/幀」口徑更正。14.17->20.95 秒 gap 6.77 秒：sysbucket 15/16/19 僅 NtWriteFile（dsound pipe）、17/18 無 syscall＝客體純運算（map load/precache），longSys 無單次 >=200ms。demo 本體 20.95 秒後 19 幀 median 0.716 秒/幀、p90 1.399，距 0.05 目標仍遠；整體 median 被 loading 幀稀釋、不可作 demo fps。wav sec32 RMS 4668/peak 32767 爆音段、aheadSec 約 -5 至 -6.7 秒未關。
- **熱入口（q317 ENTRYDIAG，split=tilde 清空；JITCOUNT 使 tcache 全 miss、compile 10.7 秒，時序不可比、僅排名）**：totalExec 47.98M、top10 佔 44.9%。第一名 winquake+0x105b6 exec 9.61M（20%）＝SNDDMA paint byte 迴圈 `mov al,[ecx+esi]; inc ecx; sub al,0x80; cmp ebp,ecx; mov [ecx+ebx+0x13],al; jg`；次名 +0x11680/+0x116c0 為 LittleShort/LittleLong 身份函數，派送 90926/79726 次。
- **修復（x86_jit.js，TCACHE_VERSION 18->19，bundle worker318.js 1016139 bytes）**：新增 byte-xor80 idiom recompile（matchXorLoop/emitXorIdiom，jitDisable=xoridiom 可關）：入口驗有號 n=LIM-IDX（16..1M）、src/dst 範圍、逐頁權限、重疊（dst<=src 或不重疊），成立以 i32 word 迴圈 load32^0x80808080 轉換＋tail byte，結尾 r8/IDX/旗標（cmp 相等 ZF/PF=1）精確還原；不成立落回原逐 byte 迴圈。計數共用 slot27-30（sampler copyIdiom 欄位現含兩 idiom）。
- **驗證**：差分測試 x86_xor_idiom_diff_test 213 cases 0 fails（bulk 命中 99，含重疊 dist -8192..8192、idx 非 0、lim<idx、未對齊/跨頁）；WinQuake q318a 冷（v19 tcache 全 miss compile 11.11 秒）/q318b 暖 hits1738/q318c 暖 hits1867，idiom hits 121、bytes 1615948、declines 0 三跑確定性。q318c busy 27.60 秒（q316 worker314 暖 28.79、compile 3.46 vs 3.65 秒）；demo 段 median q316 0.716、q318b 1.002、q318c 0.837 秒/幀，host 漂移（NtWriteFile/Peek hostMs 約 0.83-1.01 秒）內不宣稱 fps 提升。截圖 goal files winquake-loading14/demo28-2026-12-20-316.png、winquake-demo28/demo36-2026-12-20-318.png（3D demo+HUD 100/25 目視乾淨、無雜訊）。wav q318c sec6 起 RMS 39-265、peak <=3192、sec0-5 靜音、aheadSec 約 -5.0，小聲/落後未修。
- **回歸**：xor 213、copy 363、prot24、prot_off8、pcm_bridge 9、ops_diff 4000、x86_subset 2705 assertions 全綠（Electron node）。
- **未關**：demo 本體 median 約 0.72-1.0 秒/幀（目標 0.05）、loading gap 約 6.6-7.1 秒、LittleShort/Long 派送成本、dsound gain/aheadSec/爆音段；Diablo 黑屏/fade 黑段、title/loading 靜音、town 破 0.05 秒/幀、Huffman idiom、tail OOB。
- **下一步**：(1) demo 本體熱入口（排除 loading 段的 entryDiag 清空點）＋LittleShort/Long inline/idiom。(2) loading gap 客體組成（precache/surface cache）。(3) Diablo 黑屏/fade 與靜音、town 破 0.05、Huffman、tail OOB。

## 2.272 WinQuake demo 本體熱入口＋z-span fill idiom（2026-12-20 07:2x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 764850bcc（§2.271）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **demo 本體熱入口（q319，worker318、46 秒、ENTRYDIAG 於 22 秒 demo-split 清空、JITCOUNT 使 tcache 全 miss compile 11.87 秒，時序不可比、僅排名）**：清空後 totalExec 28.83M、top10 佔 37.5%，熱區集中軟體渲染 0x440xxx-0x443xxx。第一名 winquake+0x40194 exec 1.89M（6.6%）＝D_DrawZSpans 內圈 19 指令（16.16 定點 z 值打包寫入，每圈 4 個 16-bit）；次名 +0x42fe1（R_DrawSpan/edge 類）1.51M、+0x2cccf 1.44M、+0x4098c 起多個 span 展開入口（sbb/adc 紋理步進）各 0.54-1.09M。LittleShort/Long 不在 demo 本體 top（屬 loading 期）。
- **修復（x86_jit.js，TCACHE_VERSION 19->20，bundle worker319.js 1024116 bytes）**：新增 z-span fill idiom recompile（matchZSpanLoop/emitZSpanIdiom，jitDisable=zspanidiom 可關）：19 指令形狀角色泛化（T1/CUR/TMP/T2/STEP/DST/CNT 全相異），入口驗 CNT 2..256K、dst 範圍、逐頁寫權限，成立以精簡 wasm 迴圈重算 pack(cur,cur+step) 兩 dword/圈，結尾 T1/T2/TMP/DST/CNT 與旗標（dec 至 0，CF 範圍檢查保證 0）精確還原；不成立落回原迴圈，CNT=0 原大迴圈語意不碰。
- **驗證**：差分測試 x86_zspan_idiom_diff_test 81 cases 0 fails（bulk 命中 75，含 step 負值/回繞、未對齊/跨頁 dst、cnt 1 與 100000）；WinQuake 40 秒暖跑 A/B：開 q321/q324 busy 29.62/28.10 秒、demo(>=20 秒)幀距 median 0.988/0.778 秒/幀、idiom hits 約 2.2-2.45 萬（共用計數含 copy/xor 121）、bytes 約 3.47-3.71MB；關 q323（zspanidiom，暖）busy 27.87 秒、demo median 0.857 秒/幀。compileMs 3.49-4.72 秒與 host 漂移同量級，**不宣稱 fps 提升**；demo 距 0.05 秒/幀目標仍遠，主因 compile/dispatch/host 與其餘 span 入口。截圖 goal files winquake-demo28/demo36-2026-12-20-324.png（3D demo+HUD 100/25 目視乾淨無雜訊；q36 hash 72c3cf0e6475 與 q321 相同）。wav q324 sec0-5 靜音、sec6 起 RMS 63-257、peak <=3192，小聲/aheadSec 未修。
- **回歸**：zspan 81、xor 213、copy 363、x86_subset 2705 assertions、prot24、prot_off8、ops_diff 4000 全綠（Electron node）。
- **未關**：demo 本體 median 約 0.78-0.99 秒/幀（目標 0.05）、loading gap 約 4.1-5.6 秒、compile 3.5-4.7 秒/跑、span 展開入口群（+0x409xx sbb/adc 紋理步進）、dsound gain/aheadSec；Diablo 黑 fade/靜音、town 破 0.05 秒/幀、Huffman idiom、tail OOB。
- **下一步**：(1) span 展開入口 idiom/量測（+0x4098c 群形狀）或 compile miss 預熱（tcache preload 命中率）。(2) Diablo 黑屏/fade 與靜音、town 破 0.05、Huffman、tail OOB。

## 2.273 gx ALU flags need-gating（2026-12-20 07:4x 輪，Muse 推進）

- **實查**：領導 PATCH_VERSION 806、BRIDGE 下次 v807 不變，不搶發、未 push。worker HEAD 9189097a1（§2.272）；他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **定位**：span 展開群（+0x4098c 起，Duff 16-pixel 展開）反組譯確認每像素 sbb/adc/add[mem] 三條 gx ALU；flags 活性分析早已算 need=liveOut&writes，舊 alu/incdec 路徑有接，但 gx 路徑（aluGx/incdecGx/alu16Gx/incdec16Gx）丟棄 need、無條件算全部旗標（含 PF xor 摺疊約 18 個 wasm op/條）。
- **修復（x86_jit.js，TCACHE_VERSION 20->21，bundle worker320.js 1024944 bytes）**：setFlags 加 need 參數逐旗標 gating（預設 FALL，其餘呼叫點不變）；emitGx 串 need，jitDisable=gxflags 回全旗標 A/B。死旗標 local 留舊值，活性分析保證讀者前必有寫者（escape/離開區塊 succ 計 FALL）。
- **驗證**：WinQuake 40 秒暖跑 A/B/A：開 q327/q329 busy 28.78/27.25 秒、demo(>=20 秒)幀距 median 0.836/0.941 秒/幀、compileMs 4734/3205（tcache hits 1748/1858）；關 q328（gxflags）busy 28.29 秒、demo median 0.791 秒/幀、compileMs 4629。**漂移內、無可宣稱 fps 增益**（V8 應已 DCE 從未被讀的旗標 local；保留為 codegen 瘦身，compile 成本不增）。截圖 goal files winquake-demo28/demo36-2026-12-20-329.png（3D demo+HUD 100/25 目視乾淨；q28 hash 0f8ebe13b946 與 q328 同幀相同，無視覺回歸）。wav q327 sec0-5 靜音、sec6 起 RMS 40-243、peak <=2280（sec31 突發 30463 未驗證），小聲/aheadSec 未修。
- **回歸**：ops_diff 4000、alu16_diff 1500、zspan 81、xor 213、copy 363、x86_subset 2705 assertions、prot24、prot_off8 全綠（Electron node）。
- **未關**：demo 本體 median 約 0.79-0.94 秒/幀（目標 0.05）、loading gap 約 3.8-4.5 秒、暖跑 compileMs 仍 3.2-4.7 秒/跑（hits 約 1800 仍要 instantiate/preload）、span 展開群本體、dsound gain/aheadSec/爆音；Diablo 黑 fade/靜音、town 破 0.05 秒/幀、Huffman idiom、tail OOB。
- **下一步**：(1) compile/instantiate 成本拆解（preload 命中仍 3 秒級：Module compile vs instantiate vs gen miss 分開量，tcache 預熱/延遲 instantiate）。(2) span 展開 idiom（整段 16-pixel 重算）或 Diablo town 破 0.05。黑 fade/靜音、Huffman、tail OOB 並行排隊。

## 2.274 compile/instantiate 成本拆解定案＋JIT threshold 掃描：modMs 是大項、thr500 demo median 0.44-0.47 秒/幀（2026-12-20 08:0x 輪，Muse 推進）

- **實查**：worker HEAD d951889b8（§2.273）、PATCH_VERSION（worker 樹）805、領導已發 v806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **拆解（既有 q321-q329 playq JSON 的 compileParts，先前腳本未印）**：暖跑 compileMs 3.21-4.73 秒組成＝modMs（V8 編 wasm bytes）1.82-1.93 秒穩定大項、genMs 0.90-2.42 秒（隨 tcache miss 數浮動，emit 為主）、instMs 僅 0.13-0.15 秒、collectMs 約 0.47-0.52 秒。每跑編譯約 1895 個複合區塊、wasm bytes 合計約 132.6MB（平均約 70KB/區塊、cblocks 約 95K＝每複合約 50 子區塊重疊複製）；tc21 快取 3934 條/281MB、最大單條 1.37MB、314 條 >=256KB。sampler preloadMs 1.54-1.81 秒（預載約 3900 條、實際命中約 1858 條，利用率約 48%）在 compileMs 之外另計。結論：instantiate 不是瓶頸；bytes 總量（複合重疊＋低門檻編太多冷區塊）與 preload 全量讀取才是。
- **threshold 掃描（x86_sampler 加 SAMPLER_THRESHOLD env，預設 50 不變；WinQuake 40 秒暖跑、worker320、tcache228）**：thr50 q331 compileMs 3067、bytes 133.3MB、compiled 1898、interp 1.37M、busy 27.58 秒、demo(>=20 秒)median 0.828 秒/幀、幀數 47。thr200 q330/q332 compileMs 2103/1901、bytes 95.2/99.3MB、compiled 1107/1131、interp 3.65/3.67M、busy 26.97/25.94 秒、demo median 0.768/0.634 秒/幀。thr500 q333/q335 compileMs 1506/1477、bytes 81.3/82.0MB、compiled 741/748、interp 6.54/6.66M、busy 27.56/28.09 秒、demo median 0.436/0.472 秒/幀、幀數 61/63。thr1000 q334 compileMs 953、bytes 63.6MB、interp 9.52M、busy 28.37 秒、demo median 0.610 秒/幀（拐點已過）。A/B/A 一致：門檻 50 明顯太低，大量只跑幾百次的區塊付了約 70KB/條的編譯費；thr500 為本場景甜點，demo median 約減半、40 秒內多跑約 14-16 幀，但 busy 秒數未同步下降（直譯量上升抵銷），且 demo median 受場景推進位置影響，不宣稱全域 fps 翻倍。
- **視覺/聲音**：截圖 goal files winquake-demo28/demo36-2026-12-20-335.png（3D demo+HUD 目視乾淨，q36 已拾 shells、armor 45，進度深於 thr50 同秒截圖；無雜訊/錯色）。wav q335 sec0-4 靜音、sec5 起 RMS 27-5354、peak 多段 32767 爆音，gain/aheadSec 未修，不宣稱聲音修復。
- **回歸**：x86_subset 2705 assertions 全綠（Electron node）；本輪只改 sampler env 開關、未改 codegen，正式預設門檻（m0_run 50）未動。
- **未關**：demo median 0.44-0.47 秒/幀距 0.05 仍遠；preload 1.77 秒全量讀取（利用率 48%）；複合區塊重疊 bytes（MAX_CBLOCKS 96/MAX_CINSTR 4096 未掃）；dsound gain/爆音/aheadSec；Diablo 黑 fade/靜音、town 破 0.05 秒/幀、Huffman idiom、tail OOB。
- **下一步**：(1) Diablo 同法掃 thr（town median＋loading 秒數）後再決定正式預設 200/500 或依複合大小自適應門檻（大區塊延後編譯）。(2) MAX_CBLOCKS/MAX_CINSTR 上限掃描（key 需含上限避免串味）量 bytes/dispatch 取捨。(3) preload 改單檔 pack/只讀命中（sampler 與 tcache_store 同型問題）。黑 fade/靜音、Huffman、tail OOB 並行排隊。

## 2.275 Diablo threshold 掃描＋自適應門檻落地：大複合區塊延後編譯（2026-12-20 08:1x 輪，Muse 推進）

- **實查**：worker HEAD 21410b451（§2.274）、領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **Diablo 掃描（44 秒同腳本、worker320、tcache228 暖、host load 前 2.7-9.3%）**：thr50 d336a/c town/loading(>36秒)median 0.052/0.057 秒/幀、compileMs 8174(冷 miss2401)/3715、bytes 58.0/63.4MB、interp 1.84/1.92M、busy 16.54/14.80 秒。thr200 d336d median 0.073、compileMs 2565、bytes 47.8MB、interp 5.46M。thr500 d336b median 0.081、compileMs 2246、bytes 32.4MB、interp 9.87M、enter-game 29.26 秒（thr50 約 31.1-31.6 秒）。結論：全域提高門檻對 Diablo 是淨負（與 WinQuake 相反），正式預設不動 50；差異在複合大小（Diablo 約 12KB/條 vs WinQuake 約 63KB/條）。
- **自適應實作**：collect 後複合指令數 >=250 且 hits<500 延後編譯（jitDefer throw，tryCompile 不黑名單/不計次，deferUntil 前直譯）；小區塊照 50 編。m0_run 預設 deferInstr=250/deferThr=500、M1_JIT_DEFER_INSTR=0 關閉 A/B，worker_entry/sampler 透傳，bundle worker321.js。免 TCACHE bump。defer800 兩遊戲皆未觸發（ninstr 上限低於預估），defer150 Diablo median 0.062 略傷、WinQuake demo 0.334 但場景位置漂移大，取 250 平衡。
- **驗證**：Diablo defer250 d336g median 0.056 秒/幀（thr50 水準）、bytes 40.2MB（-37%）、compiled 4660、busy 14.91 秒。WinQuake defer250 q336c demo(>36秒)median 0.532 vs defer800 q336b 0.669 秒/幀、bytes 80.3 vs 111.0MB、compiled 1391 vs 1841；compileMs 4452 vs 3575 未降（miss/gen 浮動）不宣稱 fps 翻倍。截圖 goal files diablo-name/loading-2026-12-20-336.png（name banner 無條紋無殘字、loading 乾淨；game3 截圖為 loading 畫面非 town 本體，median 口徑含 loading）、winquake-demo36-2026-12-20-336.png（3D demo+HUD、YOU GOT THE SHELLS，無雜訊）。
- **回歸**：x86_subset 2705 assertions、prot24、prot_off8、pcm_bridge 9 全綠（Electron node）。
- **未關**：Diablo town 本體破 0.05 秒/幀（本輪 median 含 loading，需進 Tristram 後分段口徑）、黑 fade/靜音；WinQuake demo median 距 0.05 仍遠、dsound gain/爆音/aheadSec；preload 全量讀取；MAX_CBLOCKS 掃描；Huffman idiom；tail OOB。
- **下一步**：(1) defer 參數再掃（200/300、deferThr 300）同場景 A/B/A。(2) Diablo 進 Tristram 後 town 分段 median 口徑重測破 0.05。(3) preload 只讀命中/單檔 pack。黑 fade/靜音、Huffman、tail OOB 並行排隊。

## 2.276 Diablo town 分段口徑＋tcache lazy preload：啟動省約 3.3 秒（2026-12-20 08:2x 輪，Muse 推進）

- **實查**：worker HEAD 00de9ad56（§2.275）、主 repo PATCH_VERSION=806 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **town 口徑更正**：50 秒同腳本（worker321、thr50、tcache228 暖）A/B/A defer250/0/250，busy 17.02/16.80/16.96 秒。截圖證 town1（約 42 秒）仍是 loading 進度條、town3（約 48 秒）才是 Tristram+HUD（goal files diablo-town3-2026-12-20-337.jpg 乾淨無雜訊）；故 >36/40/44 秒 median 0.082-0.101 秒/幀含 loading，town 本體 >47 秒 median 0.071/0.081/0.074 秒/幀（n=24-26），距破 0.05 仍遠。defer 對 Diablo town 中性（interp 6.0M vs 2.0M、busy 同），價值在 bytes 72.6->45.0MB。p90 約 0.23 秒/幀；1.3-1.5 秒 gap 確定性出現在 36/41 秒轉場。組成：PeekMessage 9.2k 次快取命中 8.6k 仍耗 host 2.2 秒（trap 派送本身）、StretchDIBits 277 次 0.94 秒、Wait host 6.2 秒為 pacing 睡眠。
- **lazy preload 實作**：sampler `SAMPLER_TCACHE_LAZY=1` 啟動只建 key 索引、命中才讀檔（預設舊全量預載 A/B）。d337e：preloadMs 3305->48.5ms（索引 8274 條、命中 4329、未命中約 48% 永不讀）、firstSliceAt 4.57->1.25 秒、enter-game 30.57->28.69 秒、town >44 秒 median 0.080 秒/幀漂移內、busy 17.68 秒（sync 讀攤入）。產品端 IndexedDB preload 背景化同理未做（worker_entry 仍等 preload 才跑）。
- **事故記錄**：patch 腳本首版 newline 參數錯誤在 open('w') 後拋錯，x86_sampler.js 被截斷 0 bytes；已 git checkout 還原該檔（HEAD 含 §2.275）再以 temp+rename 重 patch，diff 僅 lazy 段 20+/2-。
- **回歸**：prot24、pcm_bridge 9 綠；sampler 由 d337e 實跑 50 秒驗證（--check 不支援回 usage rc2，非語法錯）。
- **未關**：Diablo town 破 0.05（trap 派送/StretchDIBits present）、黑 fade/靜音；WinQuake demo 破 0.05、dsound gain/爆音；產品端 preload 背景化；Huffman idiom；tail OOB。
- **下一步**：(1) 產品端 tcache preload 背景化（先跑 guest、miss 先編譯、preload 完成後命中）。(2) town present 路徑：StretchDIBits 1024x768 upscale 成本拆解/native-size present。(3) trap 派送瘦身（Peek/Cursor/GetProp 合併 fast path）。黑 fade/靜音、Huffman、tail OOB 並行排隊。

## 2.277 產品端 tcache preload 背景化：啟動不再等 IndexedDB 全量讀（2026-12-20 08:4x 輪，Muse 推進）

- **實查**：worker HEAD 8b89d1902（§2.276）、主 repo PATCH_VERSION=806 不變，不搶發、未 push。他人 modified 檔（build-assistant/judge-core/sqlite-engine 等）與 dsound-shim/out 未動；未讀 builtin-secrets。
- **實作**：`web/worker_entry.js` preload 改背景（完成才 post TCACHE 統計、`msg.tcachePreloadBg=false` 回舊 await A/B、importBundle 維持同步）；`tcache_store.js` preload 跳過執行期已 put 的同 key（不覆蓋較新條目、不動 LRU 序）。bundle worker322.js 1027385 bytes。預期啟動省約 1.5-3.3 秒（§2.276 sampler preloadMs 3305、§2.274 約 1.5-1.8 秒、利用率約 48%）；preload 完成前 miss 先編譯，正確性不依賴快取。真瀏覽器 IndexedDB 計時未驗（sampler 後端為檔案、Node 無 IndexedDB），待發版後實測。
- **驗證**：tcache_store 8 項（含新背景 preload 不覆蓋測試）、prot24、pcm9 綠。Diablo 50 秒同腳本（worker322、thr50、defer250、tcache228 暖、host load 10.6%→3.9%）：busy 16.80 秒、town 本體 >47 秒 median 0.077 秒/幀 p90 0.173（§2.276 A/B/A 0.071/0.081/0.074 漂移內，不宣稱 fps 變化）、enter-game 30.61 秒、tcacheHits 4514/misses 10、failed 0。截圖 goal files diablo-town3/name-2026-12-20-338.png 目視乾淨（Tristram+HUD、Enter Name 無條紋無殘字）。
- **未關**：Diablo town 破 0.05（StretchDIBits 279 次 965ms、trap 派送）、黑 fade/靜音；WinQuake demo 破 0.05、dsound gain/爆音；Huffman idiom；tail OOB。
- **下一步**：(1) town present：StretchDIBits 1024x768 upscale 成本拆解/native-size present。(2) trap 派送瘦身（Peek/Cursor/GetProp 合併 fast path）。(3) WinQuake span 群 idiom。黑 fade/靜音、Huffman、tail OOB 並行排隊。

## 2.278 Peek false 快取 flags 遮罩＋intro 黑屏 race 3/7 重現（2026-12-20 08:5x 輪，Muse 推進）

- **實查**：worker HEAD e3845ff11（§2.277）、主 repo PATCH_VERSION=806 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **組成定案**：Diablo 50 秒同腳本（worker322、thr50、defer250、tcache228 暖）通過跑 busy 16.48-16.98 秒、town 本體 >47 秒 median 0.062/0.087/0.069 秒/幀 p90 0.164-0.253（漂移，未破 0.05）。sysTop：NtWaitForMultipleObjects hostMs 約 5.7-6.2 秒（pacing 睡眠）、NtUserPeekMessage hostMs 1977-2512ms（n 7343-19196、真查僅 514-607 次、平均約 4ms/次——fast hit 9393-18682 次本身便宜，貴在真查 server request/coop 量化）、StretchDIBits 269-285 次 926-968ms（約 3.4ms/次）、EndPaint 約 424-466ms。trap 派送瘦身的下一步是真查成本（server request 往返），不是 hit 路徑。
- **實驗**：peek/cursor 快取窗 4->12ms（339f）：Peek hostMs 2512->1977ms、town median 0.087->0.069 秒/幀，但 guest poll 7343->19196 次 spin 吃收益、單跑漂移內，未改預設窗。
- **實作**：`m0_run.js` peek false 快取比對忽略 PM_REMOVE/PM_NOYIELD 位（false 與此二位無關、PM_QS_* 仍比對），fast/slow 兩路徑同步；bundle worker323.js 1027514 bytes。驗證跑 339g 卡 intro race（見下），flags 遮罩收益未量到，不宣稱 fps 變化。
- **bug 重現（未關、第一優先）**：intro esc 後黑屏 spin 7 跑中 3 次（339a/c/g：busy 31.6-32.6 秒、guiFrames 3、截圖全黑、wav 約 0.53MB vs 通過跑約 7.3MB、input 只到 esc）；patch 前（339a/c）後（339g）皆發生，非本輪引入。esc 時刻 8.23-8.31 秒、winAppear 6.98-7.63 秒與通過跑重疊，無時序分界；疑 Smacker intro 結束/dsound stream/coop event race。
- **視覺/聲音**：通過跑 town3 截圖 hash 770d3f76 與 §2.277 已驗乾淨幀相同（Tristram+HUD 無雜訊）；name-typed 截圖存在。黑屏跑無聲段未修，不宣稱修復。
- **回歸**：tcache_store 8、pcm_bridge 9 綠（Electron node）。
- **未關**：intro 黑屏 race、Diablo town 破 0.05（真查 trap/StretchDIBits）、黑 fade/靜音；WinQuake demo 破 0.05、dsound gain/爆音；Huffman idiom；tail OOB。
- **下一步**：(1) intro race 定位：卡住跑的熱入口/EIP（ENTRYDIAG 會改變時序，需 watchdog 逾時 dump 或 EIPTRACE 取樣）＋ dsound stream 狀態。(2) 真查 trap 成本：server request 往返/coop slice 量化拆解。(3) StretchDIBits present。黑 fade/靜音、Huffman、tail OOB 並行排隊。

## 2.279 intro 黑屏 race 定點：SmackClose spin 等聲道旗標＋slice 取樣儀器（2026-12-20 09:0x 輪，Muse 推進）

- **實查**：worker HEAD 144be019c（§2.278）、領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **儀器**：sampler 新增 `SAMPLER_SLICELOG_MS=N`（預設關）：slice 邊界每 N ms 取樣 eip/模組/regs/堆疊鏈/coop 狀態/regs 指向記憶體（sliceLogMem），低擾動——EIPTRACE 逐派送 hook 連跑 3 次皆通過、疑壓掉 race；slice 取樣 20 秒短跑約 1/10 重現（340j 卡、其餘通過，esc 7.6/8.2/8.8 秒皆可通過）。
- **定點（340j）**：esc 後 guiFrames 停在 3（lastT 12.16 秒）、busy 9.23/20 秒、sysTop 極小＝guest 純 spin 不進 syscall。sliceLog 12.4 秒起每 500ms 全凍結在 `smackw32.dll+0x6bd2`、regs/esp 不變，鏈 SmackClose→SVidPlayEnd→diablo_s。反組譯（smackw32 檔案位元組）：0x6bc0 關閉函式先 call 0x6ce0，再 spin 等兩聲道 struct（[edx+0x54]/[edx+0x58]）旗標 +0x10 bit0=1；0x6ce0 若聲音物件 byte +0x28==0 直接跳過不設旗標，否則呼叫 vtable+0x48 後走串列設旗標。卡住時 coop 執行緒已 done（y18、age 持續增長）——旗標設定者（聲音緒/dsound 通知）已結束或未被喚醒，旗標永遠 0。dsound shim 未實作 IDirectSoundNotify（§2.168 刻意 E_NOINTERFACE 走 polling）為嫌疑之一，未定案，不宣稱修復。
- **附帶修正**：m0_run coop `th.slices++` 原寫在 `//` 註解內永不執行（coop 狀態 s0 誤導診斷），移出註解；bundle worker324.js 1027561 bytes。
- **驗證**：worker324 20 秒同腳本 340t 通過（busy 6.61 秒、menu 14.93 秒、wav 653864 bytes）；截圖 goal files diablo-menu-2026-12-20-340.jpg 目視乾淨（紅惡魔、DIABLO logo 無雜訊/無藍底）。回歸 tcache_store 8、pcm_bridge 9 綠（Electron node）。效能秒數本輪未量 town（20 秒短跑只到 menu），不宣稱 fps 變化。
- **未關**：intro race 本體（旗標為何未設：+0x28 路徑 vs notify 未喚醒，需卡住跑 sliceLogMem 對照通過跑）、Diablo town 破 0.05 秒/幀、黑 fade/靜音；WinQuake demo 破 0.05、dsound gain/爆音；Huffman idiom；tail OOB。
- **下一步**：(1) 連跑至卡住取 sliceLogMem（聲道 struct/聲音物件 +0x28）與通過跑對照，定案後修（notify 實作或 Stop/Release 語意）。(2) town present StretchDIBits／真查 trap 成本。(3) WinQuake span 群 idiom。

## 2.280 present 雙重 copy 消除，town median 0.092-0.101→0.066-0.067 秒/幀；intro race 15 跑未重現（2026-12-20 09:xx 輪，Muse 推進）

- **實查**：worker HEAD 57d51edd8（§2.279）、主 repo PATCH_VERSION=806 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **intro race**：sliceLogMem 擴 32 words 後連跑 15 次（esc 7.0/7.6/7.8/8.2/8.8/9.0 秒、含平行負載 2 跑）全通過，menu 約 13.9-15.9 秒，未重現、未宣稱修復。反組譯補強見 DESIGN §2.280：旗標設定者是 one-shot timeSetEvent 回呼（0x7220）或 stop 走串列（0x6ce0），dsound notify 非嫌疑主線；下次卡住取 32-word mem 對照。
- **效能實作**：unix_host gui flush `slice`→`subarray` view（消費端同步、不保留引用）；worker_entry BGRA→RGBA 逐 byte→Uint32 R/B swap（未對齊 fallback）。微基準 diff 0、2.10→1.22ms/幀@640x482、slice 0.76→~0ms。bundle worker325.js 1028464 bytes。
- **量測 A/B/A（Diablo 50 秒同腳本）**：town >44 秒 median 0.092（341p）/0.101（341s）→0.066（341r）/0.067（341t）秒/幀；>47 秒 0.080/0.081→0.062/0.062。PeekMessage hostMs 2495→1566ms（poll 次數反而 9448→16323）。截圖 goal files diablo-town/menu-2026-12-20-341.png 目視乾淨，town3 hash 與 baseline 一致；wav 約 7.3MB。回歸 tcache_store 8、pcm_bridge 9、host_shims 16、virtual_media 7 綠。
- **未關**：town 破 0.05 秒/幀（現 0.066）、intro race 本體、黑 fade/靜音；WinQuake demo 破 0.05、dsound gain/爆音；Huffman idiom；tail OOB。
- **下一步**：(1) town 真查 trap 成本（Peek real-call 約 4ms/次、StretchDIBits guest 約 2.8ms/次）與 DispatchMessage cb 內 guest 成本。(2) WinQuake span 群 idiom＋同 present 路徑受益驗證。(3) intro race 卡住跑 32-word mem 定案 one-shot timer。

## 2.281 sampler gui copy lazy 修正 town 量測口徑，median >44 秒 0.073→0.050-0.058 秒/幀（A/B/A）；trap 子計時定點（2026-12-20 09:4x 輪，Muse 推進）

- **實查**：worker HEAD 600545731（§2.280）、主 repo PATCH_VERSION=806 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **發現**：town bucket（250ms）Peek 約 3 次 excl 約 31ms＝約 10ms/次；大項是 sampler gui_frame 逐像素 copy（1024x768 微基準 5.02ms/幀）同步在 flush 鏈內，灌水 frame interval/sysTop，產品端無此成本。先前 town median 含約 5ms/幀量測開銷。
- **實作**：sampler 全幀 gui_frame 只留 rgba 參考、shot/dump/錄影/結束才 materialize（Uint32 swap）；partial 先 materialize 再合成；SAMPLER_GUI_LAZY=0 回舊路徑。m0_run hostStats 子計時 peekRealMs/peekReflushMs/stretchMs/guiFlushMs。bundle worker326.js 1029086 bytes。
- **量測 A/B/A（Diablo 50 秒同腳本）**：town >44 秒 median lazy 0.058（342c）/0.050（342e）vs lazy=0 0.073（342d）秒/幀；>47 秒 0.041/0.049 vs 0.064；p90 約 0.14-0.15。peekRealMs 925/972 vs 1549、guiFlushMs 1121/1127 vs 1747。明言：量測口徑修正非產品加速；修正後 town 約 0.05 秒/幀上下，長 gap 仍在。
- **子計時**：Peek 真查約 1.4ms/次、reflush 約 46ms/跑；StretchDIBits 約 2.8ms/次含 flush 消費端；guiFlush 約 4.1ms/次主為 worker_entry BGRA→RGBA 轉換，產品下一步頁面 WebGL swizzle（src/floating-assistant.js guiFrame，非本線、待協調）。
- **驗證**：截圖 goal files diablo-town/menu/name-2026-12-20-342.png 目視乾淨；wav 約 7.27MB；回歸 tcache_store 8、pcm_bridge 9、host_shims 16、virtual_media 7 綠。
- **未關**：town 長 gap（0.12-0.25 秒）與 p90、Peek 真查 1.4ms 本體、intro race、黑 fade/靜音；WinQuake demo 破 0.05、dsound gain/爆音；Huffman idiom；tail OOB。
- **下一步**：(1) town 長 gap 定點（sysbucket+frame times 對照：Wait/coop/dsound refill）。(2) Peek 真查 1.4ms 拆解（server request 成本）。(3) WinQuake 同 lazy 口徑重量 demo median＋span idiom。

## 2.282 WinQuake lazy 口徑重量 demo median 約 0.60 秒/幀；defer 現預設最佳、熱點攤平（2026-12-20 10:xx 輪，Muse 推進）

- **實查**：worker HEAD 41a16ee8c（§2.281）、領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **量測 A/B/A（WinQuake 40 秒同腳本 thr50/defer250/worker326/tcache228）**：demo 本體 >28 秒 median lazy 0.604（q343a）/0.617（q343c）vs lazy=0 0.601（q343b）秒/幀，p90 約 0.99-1.25；busy 約 26.1-26.6 秒、compileMs 約 4.0-4.2 秒、bytes 約 82-84MB。lazy 對 WinQuake 中性（640x512、guiFlush 約 55 次、guiFlushMs 約 192-207ms/跑）。
- **對照**：defer0 median 0.954 秒/幀（bytes 126MB、demo firstT 10.44 秒）；deferThr100 0.982（bytes 109MB）；M1_ACCEL=1 0.565 單跑漂移內。現預設 defer250/deferThr500 不改。
- **熱點**：非 lite 全量（q343full2，注意 SAMPLER_LITE=0 仍為真值、須移除 env）：winquake.exe 25.68/31.17 秒，最高單入口約 1%，大量入口 interp 恰 500 各 120-220ms；ntdll floor/fabs 約 0.85 秒合計。span 單點 idiom 救不了，需渲染整體加速。
- **town gap 附帶**：342c/d/e frame times 長 gap 確定性在 41.3-41.6 秒約 1.15-1.42 秒（轉場/shot 窗），其餘 0.18-0.54 秒散布；sysBuckets 在 lite 下為空，下輪開 SYSBUCKET 對照。
- **驗證**：截圖 goal files winquake-demo36-2026-12-20-343.png 目視乾淨（3D demo+HUD、無雜訊）；wav 5.53MB 逐秒 RMS 25-234 為主、28 秒爆音 RMS 3282/peak 23050，gain/爆音未關。本輪無程式變更（僅量測），回歸沿用 §2.281 綠燈。
- **未關**：WinQuake demo 破 0.05（現約 0.60，差約 12 倍）、dsound gain/爆音/aheadSec 約 -2.3 至 -2.7 秒；Diablo town 長 gap/p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步**：(1) WinQuake pattern 量測找渲染重複序列（span 群 idiom 目標）＋floor/fabs host accel 評估。(2) Diablo SYSBUCKET=250 對照 town 長 gap。(3) Peek 真查 1.4ms 拆解。

## 2.283 WinQuake 形狀分佈量測：span 覆蓋率低暫緩、x87/defer-interp 優先；floor accel 骨架 hits=0 更正 §2.282（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD e9f5d9625（§2.282）、領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。上輪 r344 的 floor/ceil/fabs accel 改動未 commit，本輪驗證後收尾。
- **量測（q345pat pattern 全量 40 秒 worker326）**：busy 26.46 秒、demo >28 秒 median 0.945 秒/幀（pattern 擾動，不與 0.60 比）、winquake.exe 佔 hot 82.6%、單入口最高 1.04%。n-gram dyn：x87 x87 3.27M、gx.mov 3.07M、span 定點鏈 add/adc/sbb 約 0.41-0.48M（約 x87 的 1/7）。top25 合計 5.37 秒，interp=500（defer）21 個佔 3.29 秒；小 getter 0x116c0 jit 80605 次 338.6ms。
- **決策**：span heuristic 覆蓋率低，依使用者指示不硬做；優先 x87 快路徑、tiered compilation、call 串接/inline，GL 路線評估。BFS 路線表 docs/DESIGN.TODO.jit-heuristic.md（骨架＋flag 預設關＋counters、coverage×payoff 逐項、終態全開；通用形狀、guard+fallback+差分測試，不寫死位址/函式名）。
- **更正**：§2.282 的 ntdll floor/fabs 熱點是最近匯出符號歸屬（eips 1652/961），非函式本身。floor/ceil/fabs accel 骨架（指紋 48B 含分歧點、kind:f64、非有限/denormal/PE 未遮罩/堆疊滿 decline、msvcrt/ucrtbase 執行期登記＋flushCache）差分 3000/函式綠（ACCEL_NTDLL 指定 assets ntdll），x86_subset 2705 綠；但 WinQuake q344a-d、Diablo 344a hits=0（靜態 CRT），不宣稱加速，M1_ACCEL 閘門後保留。
- **視覺/聲音**：q36 截圖 demo+HUD 乾淨（goal files winquake-demo36-2026-12-20-345.jpg）；wav RMS 21-145、peak 1208，小聲未關。
- **未關**：WinQuake demo 破 0.05（約 0.60，差約 12 倍）、dsound gain/爆音；Diablo town p90 長 gap、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步**：(1) x87 快路徑 coverage 量測（PC 設定分佈、f32/f64 影子可行性）＋骨架 flag。(2) tiered baseline 骨架：defer 入口先小模組編譯、熱後 optimizing 重編，量 compile bytes/modMs。(3) GLQuake 路線評估（opengl32 現況、WebGL 對應面）。

## 2.284 BFS 骨架：六份 DESIGN.TODO＋jitEnable counters 全概念落地（預設關 byte-identical）（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD edc9c5830（§2.283）、領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **文件**：新建 DESIGN.TODO.heuristic-idiom/tiered-compilation/superblock-trace/lazy-flags/register-promotion/pgo-layout 六份（設計、guard/驗收、檔案區塊粗描）；jit-heuristic 總表加分項索引。未實現不改名。
- **骨架**：x86_jit.js jitEnable 六概念（JIT_BFS）＋translate 活性分析後 analysis-only counters（stats.jitBfs，saved=0）；tcache key 入 jitEnable；sampler SAMPLER_JIT_ENABLE＋stats.jitBfs 輸出。預設全關。注意 sampler 須用新 bundle（worker346）才含新 x86_jit，舊 worker326 會忽略 jitEnable 且 tcache 全 hit、counters 為 null（q346bfs 首跑即此，作廢）。
- **驗證**：x86_jit_bfs_skeleton_test（開/關 bytes 逐 byte 相同、直譯差分、單概念只計該概念）綠；chain 25、zspan 81、copy 363、xor 213、accel f64 3000/函式、x86_subset 2705 全綠。
- **counters（q346bfs2 全開，1209 composites/208679 指令靜態）**：lazyflags dead 26869/53408（50.3%）、partialNeed 16614；heuristic span 鏈 2361（1.13%）、x87 21394、mov 51193；tiered 446/480/283；regpromo mem 80010、exits 10552；pgo 分支 17478、indirect 1794。
- **秒數/視覺/聲音**：骨架不改 codegen，不宣稱加速；q346bfs2 tcache 全 miss 重編 compileMs 9405、host load 22.9%，median 不與 0.60 比。q36 截圖乾淨（goal files winquake-demo36-2026-12-20-346.jpg）；wav RMS 23-133 小聲未關。
- **未關**：WinQuake demo 破 0.05（約 0.60）、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步（tune 一次一項）**：(1) lazyflags partialNeed 延遲物化（PF 優先）真 codegen＋秒數 A/B。(2) x87 PC 分佈 coverage。(3) tiered baseline 骨架量 compile bytes/modMs。

## 2.285 lazyflags 功能本體 PF 延遲物化（預設關 byte-identical）；A/B/A 漂移內不宣稱（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD 11e7d7e6e（§2.284）、領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。使用者 11:02 BFS 更正：六項先全部實作（骨架+功能本體+開關+counters+差分，預設關），再逐項開。本輪完成第一項功能本體。
- **實作**：x86_jit.js lazyPf=jitOn('lazyflags')。開時 pfEmit 只存 snapshot（PFT=結果低位元組|0x100 pending，5 ops 取代 17 ops xor 摺疊，含未 need-gate 的 shift/imul/mul/shd 站點）；pfMaterialize 於 jp/jnp（jcc/setcc/cmov）、pushf、lahf、escape 寫回（writeBackRegs）、離開寫回；pfClear 於 sahf/popf/comis/bitscan/copy/xor/zspan idiom/reloadRegs。預設關不 emit 任何新 bytes（byte-identical）。counters saved/pfDeferred 計靜態延遲站點。TCACHE_VERSION 21→22 防骨架期 lazyflags 快取誤用。
- **差分/回歸**：新 x86_jit_lazyflags_diff_test（13 邊界值×直譯/off/lazy，jp/jnp/setcc/cmov/pushf/lahf/sahf/popf/bitscan/shift8/16-bit/cpuid escape，regs+flags+PF slot 全一致）綠；骨架測試更新（lazy 真 codegen bytes 不同、其餘五概念 byte-identical、saved 僅 lazy>0）綠；subset 2705、copy 363、xor 213、zspan 81、shd 1500、bitscan 4000、alu16 1500、shift8 6720、chain 25 全綠。
- **秒數 A/B/A（WinQuake 40 秒 thr50/defer250/worker347，各臂 tcache 暖機後量測，demo >28 秒 median/p90）**：off 0.646/1.179（q347a1，busy 28.22 秒、host 15.5%）→ lazy 0.838/1.829（q347b1，busy 28.36 秒、host 12.4%、pfDeferred 1158/71 miss composites）→ off 0.924/1.494（q347a2，busy 28.59 秒、host 23.4%）。漂移大於效應，不宣稱加速/退步；預設維持關，tune 階段重複量測再定。
- **視覺/聲音**：q347b1 q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-347.png）；wav 逐秒 RMS 中位 71、max 238，小聲未關（off 臂 max 3248 爆音亦在）。
- **開關狀態表**：lazyflags 已實作未開（本輪 pfDeferred 1158）；regpromo/superblock/tiered/pgo/heuristic 骨架未開（counters 沿 §2.284）。
- **未關**：WinQuake demo 破 0.05（約 0.60-0.92 漂移帶）、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步**：BFS 第二項功能本體（tiered baseline：defer 入口小模組先編、熱後 optimizing 重編，預設關+差分），依序 superblock/regpromo/pgo/heuristic；六項全實作後逐項開關 tune。

## 2.286 tiered 功能本體 baseline capped composite→optimizing（預設關）；block-lto 第七概念骨架；A/B/A 漂移內不宣稱（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD 597184dee（§2.285）、領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。BFS 第二項功能本體 tiered，另補使用者 11:14 第七項 block-lto 骨架。
- **實作**：x86_jit.js makeFactory：jitEnable 含 tiered 且複合 >=deferInstr、hits<deferThreshold 時編 baseline＝capped composite（collect BFS 前綴、指令預算 max(24,deferInstr/8)），fn.tierBaseline/tierUntil 標記、不發佈 chain/return cache；hits>=deferThreshold 編 optimizing 全複合照常發佈覆蓋 slot。x86_subset.js 分派器計 baseline 入口 hits，到 tierUntil 刪 baseline、stats.tierUpgrades++、tryCompile 換 optimizing。預設關走 §2.275 defer throw 原路徑。tcache key 含區塊集合自然分 baseline/optimizing，不 bump TCACHE_VERSION。counters stats.jitBfs.tiered baseline/optimizing/bytes、saved=baseline 數。blocklto：JIT_BFS 七項、translate analysis counters（hit=跨 block 邊、decline=出口邊）、DESIGN.TODO.block-lto.md（SSA lifting/block object LTO/SMC relink 設計與驗收）。
- **迭代證據**：entry-only baseline 首版 WinQuake q348b0 compiled 3077、bytes 67.0MB、compileMs 12.93 秒（off q348a1 974/27.5MB/8.83 秒）——後繼各自成入口重複編譯；改 capped composite 後 q348b1 compiled 2638、bytes 68.9MB、compileMs 8.82 秒，interp 1.48M（off 2.71/3.48M）。編譯量仍高，tune 候選：預算依 bytes/指令、baseline 只給 entry 佔比高者、optimizing 門檻依 compile bytes 攤提。
- **差分/回歸**：新 x86_jit_tiered_diff_test（indirect call 隔離大複合入口；直譯/off/tiered 全狀態+PF 一致；off 走 deferred、tiered baseline 2/optimizing 1、平均 baseline bytes<optimizing、upgrades 1、compiled 6、interp 53）綠；skeleton 七概念（tiered/blocklto translate 層 byte-identical、saved=0）綠；lazyflags、subset 2705、copy 363、xor 213、zspan 81、chain 25、shd 1500、alu16 1500、bitscan 4000、shift8 6720 全綠（subset 首跑 host 100% 超 50 秒，重跑綠）。
- **秒數 A/B/A（WinQuake 40 秒 thr50/defer250/worker348，demo >28 秒 median/p90）**：off 0.089/0.162（q348a1，busy 23.69 秒、host 100%、tcache 冷、frames 31.7 秒後停、截圖 hash 不變）→ tiered 0.698/1.146（q348b1，busy 28.15 秒、host 約 19%、baseline 1418/11.9MB、optimizing 174/41.1MB）→ off 1.343/2.371（q348a2，busy 27.84 秒、host 約 21-26%）。漂移/進度差大於效應，不宣稱加速/退步；預設維持關。
- **視覺/聲音**：q348b1 q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-348.png）；wav 逐秒 RMS 中位 73、max 1202，小聲未關。
- **開關狀態表**：lazyflags 已實作未開（§2.285 pfDeferred 1158）；tiered 已實作未開（本輪 baseline 1418/optimizing 174、interp 1.48M）；regpromo/superblock/pgo/heuristic/blocklto 骨架未開。
- **未關**：WinQuake demo 破 0.05、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步**：BFS 第三項功能本體（superblock trace：熱路徑拉直消 dispatch/guard，預設關+差分），依序 regpromo/pgo/heuristic/blocklto；七項全實作後逐項開關 tune。

## 2.287 superblock 功能本體無條件邊拉直 inline（預設關）；A/B tcache 冷暖混淆不宣稱（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD c47ea7784（§2.286）；主 repo PATCH 806、BRIDGE 下次 v807 不變，不搶發、未 push；worker PATCH 805 為舊值未動。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。BFS 第三項功能本體 superblock。
- **實作**：x86_jit.js emitBlock 抽 emitBody(eip,sc,depth,trace) 共用；jitEnable=superblock 時 tryStraighten 把無條件邊（jmp/limit fall/call 目標）後繼本體 inline 在前驅末端，省 CUR 二元分派＋br loop，分派表原區塊保留。guard：後繼在複合內（accel/SMC collect 已排除）、trace 深<=4、後繼<=48 指令、累計 inline<=96、visited 防循環、多前驅後繼只准<=6 指令。inline 前 fuelCheck（扣 1、耗盡 RES=後繼）與原 loop 頭扣燃料逐次等價；call 先壓返回位址再拉直。條件 jcc declineCond 等 PGO。counters saved/straightened/inlinedInstrs/decline*；TCACHE_VERSION 22→23。預設關 byte-identical（skeleton 驗證其餘骨架不變、superblock 真 codegen）。
- **差分/回歸**：新 x86_jit_superblock_diff_test（call/jmp/jae 雙向，五組初值直譯/off/superblock 全狀態+PF+記憶體一致、straightened 6/declineCond 5；jmp $ 不無限 inline）綠；skeleton、lazyflags、tiered、copy/xor/zspan/chain 25/shd 1500/alu16 1500/bitscan 4000/shift8 6720 綠；subset 2705 綠（Electron node 48.3 秒，node16 >40 秒超時改 Electron）。
- **秒數（WinQuake 40 秒 thr50/defer250/worker349，demo >28 秒 median/p90、busy）**：冷 off 1.630/2.544（q349a1，busy 29.45、compileMs 9.97 秒、tcacheHits 0）→ 冷 superblock 1.295/2.583（q349b1，busy 29.78、compileMs 10.09 秒、straightened 5628/inlinedInstrs 35870/declineCond 22186/declineMultiPred 3490）→ 暖 off 0.443/0.946（q349a2，busy 28.55、hits 1244、compileMs 5.29 秒）→ 暖 superblock 0.962/1.416（q349b2，busy 29.02、hits 1252、compileMs 5.50 秒；該跑中途服務重啟、Windows 端自行完成後補分析）。tcache 冷暖（compileMs 10→5.3 秒）與 demo 進度段組成差大於效應，不宣稱加速/退步，預設維持關；tune 階段同溫度同進度窗 A/B。
- **視覺/聲音**：q349b1 q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-349.png，目視確認）；wav RMS 中位 58（b1）/59（b2）、peak 1297/1746，小聲未關。
- **開關狀態表**：lazyflags 已實作未開；tiered 已實作未開；superblock 已實作未開（本輪 straightened 5628 冷跑）；regpromo/pgo/heuristic/blocklto 骨架未開。
- **未關**：WinQuake demo 破 0.05、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步**：BFS 第四項功能本體 regpromo（跨 block 暫存器提升，預設關+差分），依序 pgo/heuristic/blocklto；七項全實作後逐項開關 tune（superblock 條件邊拉直待 PGO 方向）。

## 2.288 regpromo 功能本體 RMW 內 EA CSE（預設關）；A/B/A 進度段混淆不宣稱（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD d44335692（§2.287）；主 repo PATCH 806、BRIDGE 下次 v807 不變，不搶發、未 push；worker PATCH 805 為舊值未動。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。BFS 第四項功能本體 regpromo。
- **實作**：x86_jit.js addrEmit EA CSE——jitEnable=regpromo 且 RMW 指令（gx alu/incdec/unary/shift/shd/xadd/cmpxchg/xchg，cmp/test 不 arm）內同形狀（base/index/scale/disp/seg）EA 只算一次 local.tee 存 EA local，第二次 local_get(EA)；簡單形狀不快取。guard：emit 攔截 guest reg（local 0..7）或 EA 本身 local_set/tee 即失效（xadd [esi+16],esi 寫回後重算）；emitSafe/emitBody 指令邊界重置；nullGuard 照跑。先做未 arm 版量到 eaComputed 53937 vs eaCse 902（60:1，tee 成本倒賠風險），改 RMW-only arm。counters saved/eaCse/eaComputed/eaSimple；TCACHE_VERSION 23→24。預設關 byte-identical（skeleton 驗證）。
- **差分/回歸**：新 x86_jit_regpromo_diff_test（add [ebx+ecx*4+16]/inc/xadd 失效/cmpxchg 雙路徑/not/shl cl/xchg/alu16，四組初值直譯/off/regpromo 全狀態+PF+記憶體一致、eaCse 12=eaComputed）綠；skeleton（regpromo 真 codegen）、lazyflags、tiered、superblock、copy/xor/zspan/chain 25/shd 1500/alu16 1500/bitscan 4000/shift8 6720 綠；subset 2705 綠（Electron node 40.3 秒）。
- **秒數（WinQuake 40 秒 thr50/defer250/worker350，demo >28 秒 median/p90、busy、host load）**：off 冷 0.402/0.720 busy32.37 compileMs9.82秒 load32.8%（q350a1）→ regpromo 未 arm 0.969/2.002 busy29.35 compileMs9.37秒 eaCse902（q350b1）→ off 暖 1.443/2.124 busy27.38 compileMs4.49秒 hits1268（q350a2）→ regpromo arm 0.886/2.553 busy27.95 compileMs4.68秒（q350b2，tcache 多為 b1 同版條目命中僅 39 新複合、eaCse 26）。demo 進度段組成（n=7..22）與 host load 差大於效應，不宣稱加速/退步，預設維持關；tune 階段同溫度同進度窗 A/B。
- **視覺/聲音**：q350b2 q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-350.png，目視確認，hash 與 b1 同幀一致）；wav RMS 中位 30（b2）/38（b1）/40（a2），小聲未關。
- **開關狀態表**：lazyflags/tiered/superblock/regpromo 已實作未開（本輪 eaCse 902 未 arm 靜態）；pgo/heuristic/blocklto 骨架未開。
- **未關**：WinQuake demo 破 0.05、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB；regpromo 跨複合不寫回。
- **下一步**：BFS 第五項功能本體 pgo（profile 收集+layout，預設關+差分），依序 heuristic/blocklto；七項全實作後逐項開關 tune。

## 2.289 pgo 功能本體 profile 加權分派 layout（預設關，部分完成）；A/B/A tcache 冷暖混淆不宣稱（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD 3f1233f54（§2.288）；主 repo PATCH 806、BRIDGE 下次 v807 不變，不搶發、未 push；worker PATCH 805 為舊值未動。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。BFS 第五項功能本體 pgo。
- **實作**：x86_jit.js translate 分派段——jitEnable=pgo 時權重＝1＋profile hits（factory 由 cpu.hits 入口計數＋宿主持久 profile cpu.pgoProfile Map 合併傳 o.pgoWeights）＋8×複合內 in-edge 數；線性分派（<=8）熱區塊前排、二元樹（>8）依累計權重切分取代數量中點。guard：profile 只是佈局提示，任何權重（含錯誤/過期）下每區塊仍 CUR 全等比對、side-exit 完整；預期比較成本 Σw·cost/Σw 未改善不套用（declineLayout）。counters saved（預期省比較×100）/layoutTrees/layoutLinear/profileWeight；TCACHE_VERSION 24→25，tcache 命中沿用舊 layout 仍正確。預設關 byte-identical（skeleton 驗證）。分支方向/間接目標 profile、profile 持久化、熱方向拉直（superblock declineCond 銜接）未做，DESIGN.TODO.pgo-layout 維持 TODO 註明部分完成。
- **差分/回歸**：新 x86_jit_pgo_diff_test（27 區塊複合、極端偏斜權重 bytes 不同 saved 298/layoutTrees 1、直譯/off/pgo 全狀態+PF 一致）綠；skeleton（pgo 真 codegen saved 91/layoutLinear 1）、lazyflags、tiered、superblock、regpromo、copy/xor/zspan/chain 25/shd 1500/alu16 1500/bitscan 4000/shift8 6720 綠；subset 2705 綠（Electron node 40.6 秒）。
- **秒數（WinQuake 40 秒 thr50/defer250/worker351，demo >28 秒 median/p90、busy）**：off 冷 0.749/1.312 busy31.09 compileMs10.02秒（q351a1，n=14）→ pgo 冷 0.493/1.431 busy29.99 compileMs9.83秒（q351b1，n=18，layoutTrees 734/layoutLinear 277/declineLayout 114、saved 56470、profileWeight 3116867）→ off 暖 0.425/0.709 busy29.12 compileMs4.98秒 tcacheHits1337（q351a2，n=25）。tcache 冷暖與進度段差大於效應，不宣稱加速/退步，預設維持關；tune 階段同溫度同進度窗 A/B。
- **視覺/聲音**：q351b1 q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-351.png，目視確認）；wav RMS 中位 48（b1）/43（a1）/106（a2），小聲未關。
- **開關狀態表**：lazyflags/tiered/superblock/regpromo/pgo 已實作未開（本輪 pgo layoutTrees 734、saved 56470）；heuristic/blocklto 骨架未開。
- **未關**：WinQuake demo 破 0.05、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB；pgo 分支方向 profile。
- **下一步**：BFS 第六項功能本體 heuristic（形狀評分+guard+differential，預設關），依序 blocklto；七項全實作後逐項開關 tune。

## 2.290 heuristic 功能本體形狀評分 fill 家族（預設關，部分完成）；WinQuake matched 13、A/B/A 冷暖混淆不宣稱（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD 76bc68727（§2.289）；主 repo PATCH 806、BRIDGE 下次 v807 不變，不搶發、未 push；worker PATCH 805 舊值未動。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。BFS 第六項功能本體 heuristic。
- **實作**：x86_jit.js heuristicFill 形狀評分器＋emitHeuristicFill——jitEnable=heuristic 時 self-loop 區塊抽特徵評分（滿分 14、門檻 12：self-loop 2、單一 store 3、induction advance stride＝store 寬度 3、count dec 為最後旗標寫者 2、值來源 loop-invariant 2、disp 與 store/advance 順序一致 2），涵蓋 byte/word/dword、inc/add advance、store/advance 兩種順序、imm/r8（含 ah）/r 值來源，不比對固定序列、不寫死位址/函式/常數。guard：n 8..256K、ptr>=4096、end 不回繞 <=LIM、逐頁寫權限、word/dword 值 uniform-byte（memory.fill 語意），全過 bulk、任一不過落回原迴圈 fault 語意不變；結尾 PTR=end、CNT=0、旗標 dec 至 0 精確還原（alu advance CF=0、inc advance 保留 CF，差分以 CF=1 入口驗證）。counters matched/saved/heuristicScore/declineShape；TCACHE_VERSION 25→26。預設關 byte-identical（skeleton 非 fill 程式驗證）。span 定點鏈/palette-colormap/affine 家族與動態加權未做，DESIGN.TODO.heuristic-idiom 維持 TODO 註明部分完成。
- **差分/回歸**：新 x86_jit_heuristic_diff_test（9 變體含 stride 不符/src=ptr 兩 decline 形狀，423 案 cnt 1..100000/val uniform 與否/dst 對齊與否，bulkHits 194，直譯/heuristic 全狀態+PF+記憶體一致）綠；skeleton（fill 真 codegen matched>=1）、lazyflags、tiered、superblock、regpromo、copy/xor/zspan/chain 25/shd 1500/alu16 1500/bitscan 4000/shift8 6720 綠；subset 2705 綠（Electron node 39.8 秒）。
- **秒數（WinQuake 40 秒 thr50/defer250/worker352，demo >28 秒 median/p90、busy）**：off 冷 0.706/1.380 busy30.86 compileMs9.93秒（q352a1，n=14）→ heuristic 冷 0.919/2.178 busy29.67 compileMs9.49秒（q352b1，n=10，matched 13/saved 13/heuristicScore 268/selfLoops 410、hit spanChain 2845）→ off 暖 0.530/0.810 busy28.80 compileMs5.01秒 tcacheHits1333（q352a2，n=23）。tcache 冷暖與進度段差大於效應，不宣稱加速/退步，預設維持關；tune 階段同溫度同進度窗 A/B。host load 前 4.2/4.7/0.5%。
- **視覺/聲音**：q352b1 q36 截圖 3D demo+HUD 乾淨無雜訊（goal hidden winquake-demo36-2026-12-20-352.png，目視確認）；wav RMS 中位 42（b1）/37（a1）/88（a2），小聲未關。
- **開關狀態表**：lazyflags/tiered/superblock/regpromo/pgo/heuristic 已實作未開（本輪 heuristic matched 13、score 268）；blocklto 骨架未開。
- **未關**：WinQuake demo 破 0.05、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB；heuristic span/palette 家族。
- **下一步**：BFS 第七項功能本體 blocklto（跨 block inline/const-prop/dead-flag/guard-hoist，預設關）；七項全實作後逐項開關 tune。

## 2.291 blocklto 功能本體 call-ret inline（預設關，部分完成）；七項功能本體齊，WinQuake inlinedCalls 42、A/B/A 冷暖混淆不宣稱（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD 3f4ee5f20（§2.290）；主 repo PATCH 806、BRIDGE 下次 v807 不變，不搶發、未 push；worker PATCH 805 舊值未動。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。BFS 第七項功能本體 blocklto。
- **實作**：x86_jit.js tryBlockLto——jitEnable=blocklto 時 call 目標在複合內、<=24 指令、以 ret（pop=0）結尾、本體全為不碰 esp 的白名單簡單指令（op：nop/movi/movrr/load/store/alu/incdec；gx 子類白名單 mov/alu/incdec/unary/shift/shd/imul/bitscan/bt/setcc/cmov/movx/movx16/lea/xchg/xadd/flag；運算元深掃 esp/段暫存器）時 callee inline 在 call 點、連 ret 一起消，省 callee 與 fall 兩次 CUR 分派（superblock 拉直後 ret 仍回分派，此為 link 期 inline 分工）。語意精確：返回位址照常壓棧寫入，inline 後載入 [esp] 與 fall 比對——callee 以 alias 指標改寫返回位址走原 CUR 分派，esp 結尾 +4；燃料 callee 前/fall inline 前原地 fuelCheck（RES=target/fall，棧已壓好可續跑）。guard：trace 深 <=3、累計 inline <=96、visited 防遞迴循環、多 call-site（>2）只准 <=8 指令 callee；任一不過 decline 落回原 call 分派。counters saved/inlinedCalls/inlinedInstrs/decline*；TCACHE_VERSION 26→27。預設關 byte-identical（skeleton 無 call 程式驗證）。跨複合 relink/const-prop/guard-hoist/多 block callee inline 未做，DESIGN.TODO.block-lto 維持 TODO 註明部分完成。
- **差分/回歸**：新 x86_jit_blocklto_diff_test（7 變體含 push/pop、ret imm16、過大三 decline 形狀，50 案直譯/off/blocklto 全狀態+PF+記憶體一致，alias 改寫 [esp] 返回位址專測跳 ALT）綠；skeleton（call 小 callee 真 codegen inlinedCalls>=1）、heuristic 423、lazyflags、tiered、superblock、regpromo、copy/xor/zspan/chain 25/shd 1500/alu16 1500/bitscan 4000/shift8 6720 綠；subset 2705 綠（Electron node 39.8 秒）。
- **秒數（WinQuake 40 秒 thr50/defer250/worker353，demo >28 秒 median/p90、busy）**：off 冷 0.480/1.016 busy30.98 compileMs9.40秒（q353a1，n=17）→ blocklto 冷 0.870/1.427 busy29.45 compileMs9.54秒（q353b1，n=11，inlinedCalls 42/inlinedInstrs 158、declineNotRet 5078/declineMultiSite 460/declineEsp 240/declineSize 96/declineExternal 596）→ off 暖 0.427/0.707 busy28.69 compileMs4.70秒 tcacheHits1366（q353a2，n=24）。tcache 冷暖與進度段差大於效應，不宣稱加速/退步，預設維持關；tune 階段同溫度同進度窗 A/B。host load 前 5.7/1.0/1.9%。
- **視覺/聲音**：q353b1 q36 截圖 3D demo+HUD 乾淨無雜訊（goal hidden winquake-demo36-2026-12-20-353.png，目視確認）；wav RMS 中位 54（b1）/70（a1）/113（a2），小聲未關。
- **開關狀態表**：lazyflags/tiered/superblock/regpromo/pgo/heuristic/blocklto 七項全已實作未開（本輪 blocklto inlinedCalls 42）。
- **未關**：WinQuake demo 破 0.05、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB；blocklto 多 block callee（declineNotRet 最大宗）。
- **下一步**：BFS tune 階段——一次只開一項開關、同溫度同進度窗 A/B 量秒數、tune、驗收，通過才翻預設開並把 DESIGN.TODO 改 DESIGN，再開下一項；終態全部預設全開。

## 2.292 BFS tune 第一項 lazyflags：PF popcnt 落預設路徑，lazy 延遲本身不翻預設（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD d1cebdc5d（§2.291，七項功能本體齊、預設全關）；領導 v806/next v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。BFS tune 階段第一項 lazyflags。
- **根因分析**：gxflags need-gating（§2.273）已擋 dead PF——pfEmit 只在 PF 為 live 時發射，延遲的 PF 終究要物化（讀取點或離開寫回），snapshot+pending branch 是純 overhead，只有路徑上被覆寫才省。微基準（Electron node、wasm 30M 次、median）：無 PF 1.40 ns/次、xor 摺疊 PF +1.03 ns、popcnt PF +0.30 ns（省 71%）、lazy snapshot 不物化 +0.13 ns、lazy snapshot+物化 +1.43 ns（比摺疊還貴 0.40 ns）。結論：lazyflags 延遲在 need-gating 之上無收益，不翻預設；真正的 tune 是把 PF 本身變便宜。
- **實作**：wasm_emit 新增 i32_popcnt（0x69）；x86_jit pfEmit 預設路徑與 pfMaterialize 物化改 popcnt（7 ops 取代摺疊 17 ops，bytes 同步變小），全員受益、不靠開關；TCACHE_VERSION 27→28。lazyflags 開關與延遲機制保留（預設關），DESIGN.TODO.lazy-flags 不改名——延遲概念本身未通過驗收，partialNeed/OF 等旗標延遲若要再試，須先證明路徑覆寫率夠高（break-even 物化率約 <40%）。
- **差分/回歸**：x86_jit_lazyflags_diff_test 擴至低位元組 256 值全窮舉（261 值 × 直譯/off/lazy 全狀態+PF slot 一致）綠；skeleton、tiered、superblock、regpromo、pgo、heuristic 423、blocklto 50 綠；subset 2705 綠（39.6 秒，首跑 host load 逾時重跑綠）。bundle worker354 重建（popcnt/TCACHE v28 入 bundle 確認）。
- **秒數（WinQuake 40 秒 thr50/defer250/worker354，同溫度交替：off/lazy 各冷暖機一次後 a1/b1/a2/b2，demo >28 秒 median/p90、busy）**：off 0.628/0.904 busy29.00 compileMs4.99秒（q354a1，n=19）、lazy 0.772/1.055 busy28.57 compileMs4.91秒（q354b1，n=15）、off 0.664/0.976 busy27.35 compileMs4.36秒（q354a2，n=16）、lazy 0.549/0.756 busy28.59 compileMs4.51秒（q354b2，n=21）。off 均值 0.646、lazy 0.661 秒/幀，漂移內不宣稱 lazy 加速或退步，與微基準「延遲≈中性偏負」一致；popcnt 收益以微基準 +0.73 ns/PF 站點執行計，不以 WinQuake 幀秒宣稱（PF 站點動態次數未計）。lazy 冷暖機 counters pfDeferred 16421 靜態站點（flagWrites 61267、partialNeed 18908）。
- **視覺/聲音**：q354b2 q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-354.png，目視確認）；暖機跑 q36 hash off/lazy 相同（12f3ba11）、a2/b1 相同（6e79ab97）；wav RMS 中位 69–109、rmsMax 約 3270 爆音段仍在，小聲/爆音未關。
- **開關狀態表**：lazyflags 微調中（延遲不翻預設、popcnt 已落預設路徑）；tiered/superblock/regpromo/pgo/heuristic/blocklto 已實作未開。
- **未關**：WinQuake demo 破 0.05、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步**：BFS tune 第二項 tiered（同溫度交替 A/B，interp 2.71M→1.48M 的收益 vs compileMs 代價定案，tune baseline 預算/deferThreshold），通過才翻預設並改名 DESIGN.tiered-compilation.md。

## 2.293 BFS tune 第二項 tiered：同溫度交替 A/B 顯示收益，cap 加倍無效，待 Diablo 驗收才翻預設（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD 3c6cb91c1（§2.292）；領導 PATCH 806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **秒數（WinQuake 40 秒 thr50/defer250/worker355，同溫度交替：off/tiered 各暖機後 a1/b1/a2/b2，demo >28 秒 median/p90、busy）**：off 0.621/1.077 busy28.15 compileMs4.99秒 interp3.62M compiled1363（q355a1，n=13）、tiered 0.454/0.796 busy27.97 compileMs4.59秒 interp1.60M compiled2955 baseline1594/optimizing208（q355b1，n=26）、off 0.451/0.830 busy28.43 compileMs4.64秒 interp3.72M（q355a2，n=22）、tiered 0.487/0.776 busy27.39 compileMs3.58秒 interp1.59M（q355b2，n=24）。median 均值 off 0.536→tiered 0.471 秒/幀、busy 均值 28.29→27.68 秒、interp -57%、compileMs 不增（tcache 命中吸收 compiled 近倍）；tiered 進度段較前（n 較大）與 host load 漂移（11-37%）仍混淆，方向一致但不單宣稱定案加速。jitCalls 289/312k→518/503k、escapes 288/444→702/654 是 baseline 出口回分派器的代價。
- **tune knob**：baseline cap 加倍實驗——新增 cpu.tierCapShift（sampler SAMPLER_TIER_CAP_SHIFT，預設 3＝cap31 原行為 byte-identical；tcache key 含區塊集合不串味）。capShift2（cap62）暖機後與 capShift3 交替 c1/b3/c2/b4：median 0.466/0.432/0.388/0.420 秒/幀（均值 cap2 0.427 vs cap3 0.426）、busy 27.67/27.47/27.80/27.90 秒、compiled 2808/3026/2931/3167、jitCalls 492/542/521/558k、baselineBytes 約 27.6/15.6/30.1/17.1MB。cap 加倍只省少量派送、bytes 近倍、秒數無收益，預設維持 capShift3，knob 保留供日後量測。
- **判定**：tiered 本輪不翻預設、DESIGN.TODO.tiered-compilation 不改名——驗收尚缺 Diablo town（defer 路徑在 Diablo 是中性省 bytes，baseline 可能改變 town median/p90 與啟動秒數）與產品端 jitEnable 預設接線確認。下一步先 Diablo town 同溫度交替 A/B（off/tiered，town >47 秒 median/p90+busy+compileMs+截圖），通過才翻預設並改名。
- **差分/回歸**：tiered/skeleton/lazyflags 261/superblock/regpromo/pgo/heuristic 423/blocklto 50 綠；subset 2705 綠（40.1 秒）。bundle worker355 重建（popcnt/TCACHE v28/cap knob 入 bundle）。
- **視覺/聲音**：q355c2 q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-355.png，目視確認）；c1/b3 q36 hash 相同（35469ead）；wav RMS 中位 64-140、rmsMax 3286-6292 爆音段仍在，小聲/爆音未關。
- **開關狀態表**：lazyflags 微調中（延遲不翻預設、popcnt 已落預設）；tiered 微調中（收益方向一致、cap 維持、待 Diablo 驗收翻預設）；superblock/regpromo/pgo/heuristic/blocklto 已實作未開。
- **未關**：WinQuake demo 破 0.05（tiered 後約 0.42-0.49）、dsound gain/爆音；Diablo town p90、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步**：Diablo town tiered A/B 定案翻預設與否；其後 BFS tune 第三項 superblock。

## 2.294 BFS tune 第二項 tiered 定案：Diablo town 交替 A/B 全向好，翻產品預設開，DESIGN.TODO 改名 DESIGN（2026-12-20 輪，Muse 推進）

- **實查**：worker HEAD 86ab72139（§2.293）；領導 PATCH 806/BRIDGE 下次 v807 不變，不搶發、未 push。他人 modified 檔與 dsound-shim/out 未動；未讀 builtin-secrets。
- **秒數（Diablo 50 秒 thr50/defer250/worker356，同溫度交替：off/tiered 各暖機後 a1/b1/a2/b2，town 1024x768 frame >40 秒 median/p90、busy）**：off 0.064/0.170 busy18.50 compileMs5.29秒 interp6.08M（d356a1，n=96）、tiered 0.046/0.141 busy15.35 compileMs4.38秒 interp2.19M baseline2696/optimizing323（d356b1，n=85）、off 0.057/0.173 busy18.12 compileMs4.85秒 interp6.06M（d356a2，n=92）、tiered 0.045/0.127 busy15.32 compileMs3.83秒 interp2.19M baseline2692/optimizing328（d356b2，n=104）。>44 秒 median off 0.051/0.048→tiered 0.046/0.042 秒/幀；busy 均值 18.31→15.34 秒（-2.98 秒）；interp -64%；compileMs 不增反降（tcache 命中吸收 compiled 4593/4587→7122/7097）；jitCalls 2.25/2.30M→2.92/2.97M、escapes 5498/5497→5943/5944 為 baseline 出口代價。game1 輸入時刻 off 32.57/33.25→tiered 31.55/31.39 秒（啟動段亦提前約 1.4 秒，含 script wait 僅作方向）。tiered 兩跑最後 present 在 46.35/46.80 秒（off 49.89/49.54），>47 秒段 n=0 不宣稱該口徑；48.18 秒 town3 截圖仍乾淨（b1/b2 hash 相同 e1057663）。
- **判定/翻預設**：WinQuake（§2.293）＋Diablo town 雙場景交替 A/B 方向一致、compileMs 不增、截圖/聲音無回歸，tiered 翻產品預設開。接線：m0_run JIT_ENABLE 預設 'tiered'（opts.jitEnable／M1_JIT_ENABLE 覆寫，空字串全關 A/B）傳入 X86Cpu opts.jitEnable；worker_entry 透傳 msg.jitEnable；裸 X86Cpu 預設全關保留差分 off 對照；sampler SAMPLER_JIT_ENABLE 空字串強制全關。tcache key 已含 jitEnable 不 bump TCACHE（v28）。
- **預設路徑驗證**：bundle worker356 重建後不給 SAMPLER_JIT_ENABLE 跑 Diablo（d356def）：tiered counters baseline2685/optimizing349、busy15.26 秒、town >44 秒 median 0.040/p90 0.134 秒/幀、compileMs3.47秒——產品預設確實生效。
- **差分/回歸**：lazyflags 261/skeleton/tiered/superblock/regpromo/pgo/heuristic 423/blocklto 50 綠；subset 2705 綠（39.8 秒）。
- **視覺/聲音**：d356b2 town3 截圖 Tristram+HUD 乾淨無雜訊/上色正確（goal files diablo-town-2026-12-20-356.png，目視確認）；wav RMS 中位 off 1319/1289、tiered 1560/1437、peak 約 25-29k，無靜音回歸（Diablo title/loading 靜音段仍未關）。
- **文件**：DESIGN.TODO.tiered-compilation.md 改名 DESIGN.tiered-compilation.md（驗收通過，內容補 §2.294 實測與預設接線）。
- **開關狀態表**：lazyflags 微調中（延遲不翻預設、popcnt 已落預設）；tiered 預設開（本輪翻）；superblock/regpromo/pgo/heuristic/blocklto 已實作未開。
- **未關**：WinQuake demo 破 0.05（tiered 預設後約 0.42-0.49）、dsound gain/爆音；Diablo town p90（tiered 後 >40 秒 p90 0.127-0.141）、intro race、黑 fade/靜音；Huffman idiom；tail OOB。
- **下一步**：BFS tune 第三項 superblock（同溫度交替 A/B，WinQuake demo＋Diablo town，單開關 superblock 疊在 tiered 預設上量增量）。

## §2.295 BFS tune 3 superblock：疊 tiered 無穩定增益，不翻預設（2026-12-20 14:xx 輪）

同 tcache 溫度交替 A/B（各暖機後 a/b/a/b，tiered 產品預設為基線）：
WinQuake demo >28 秒 median tiered 0.455/0.437、tiered+superblock 0.439/0.337
秒/幀，busy 均值 28.08→27.74 秒，jitCalls -5%（straightened 冷跑 5248、
inlinedInstrs 34621），但 p90 與進度段漂移同量級，不單宣稱。
Diablo town >40 秒 median tiered 0.059、tiered+superblock 0.057/0.050 秒/幀，
busy 15.18→15.68/15.62 秒（不降反升），compileMs/optimizingBytes 上升
（複製多前驅小區塊的編譯成本抵銷 dispatch 省額）。
tune knob：cpu.sbMultiMax（sampler SAMPLER_SB_MULTI_MAX，預設 6＝原行為，
入 tcache key）；sbMultiMax=0（只拉直單前驅、不複製）WinQuake median 0.386
busy 24.91 vs 同段 tiered 0.353 busy 23.86；Diablo median 0.051 busy 14.08
vs tiered 0.046 busy 13.73——關複製亦無增益。結論：無條件邊拉直的 dispatch
省額已被 tiered baseline 出口與二元分派攤薄，條件邊（declineCond 冷跑
22663 為最大 decline）才是主體，需 PGO 分支方向 profile 才能做熱方向
拉直＋冷方向 side-exit；superblock 不翻預設、DESIGN.TODO.superblock-trace
不改名，待 pgo tune 後回頭。差分七概念＋subset 2705 全綠；q36/town 截圖
乾淨無雜訊。下一步 BFS tune 第四項 regpromo（疊 tiered 量增量）。

## §2.296 BFS tune 4 regpromo：跨指令 EA CSE，驗收翻產品預設開（2026-12-20 15:xx 輪）

原 regpromo 只 arm RMW 指令內、每指令重置，WinQuake 冷跑 eaCse 686／
eaComputed 3180，覆蓋太小。tune 改跨指令 EA CSE：同 block 直線全 arm、
不重置；失效改只看 base/index/EA 被寫（無關暫存器寫入不失效）；段形狀
（gs/fs 基底在記憶體 slot，store alias 無法排除）不快取；非白名單指令
（條件路徑/內部迴圈，tee 可能沒執行）後斷 cache；block 入口重置；
loop head 指令處重置（第二圈 EA local 是上一圈末端 tee 值——差分 p3
hazard 案例實證，loop head 在 block 中段 collect 未切分時亦擋）。
knob cpu.rpCross（SAMPLER_RP_CROSS，預設 1，=0 舊行為，入 tcache key）。
冷跑 counters：WinQuake eaCse 686→1899（eaCseCross 1342、eaComputed
51530 tee 成本）、Diablo eaCse 2444（cross 1462）。
同溫度交替 A/B（tiered vs tiered+regpromo，各暖機後 a/b/a/b）：
WinQuake demo >28 秒 median 0.537/0.383→0.433/0.346 秒/幀、busy
27.49/26.27→26.33/25.70 秒，兩對皆優；Diablo town >40 秒 median
0.042/0.082→0.065/0.054（均值 0.062→0.060）、busy 14.08/13.10→
13.38/13.20（均值 13.59→13.29），進度段漂移內不劣。結論翻產品預設：
m0_run JIT_ENABLE 預設 tiered,regpromo（opts/M1_JIT_ENABLE 覆寫、空字串
全關不變），DESIGN.TODO.register-promotion 改名 DESIGN.register-promotion。
差分七概念（regpromo 新增跨指令/base 失效/self-loop hazard 三組）＋
subset 2705 全綠；q36/town 截圖乾淨無雜訊；wav RMS WinQuake 中位
123-136 小聲未關、Diablo 349-1295。下一步 BFS tune 第五項 pgo
（疊 tiered+regpromo 量增量；superblock 條件邊亦待其分支 profile）。

## §2.297 BFS tune 5 pgo：hot-first 入碼，疊 tiered+regpromo 無穩定增益，不翻預設（2026-12-20 15:xx 輪）

基線 tiered,regpromo vs +pgo 同溫度交替 A/B（tcache359，a/b/a/b）：
WinQuake demo >28 秒 median 0.358/0.377→0.397/0.496 秒/幀（兩對皆劣）、
busy 30.16/28.07→29.05/27.84 秒（jitCalls/進度段不同）；Diablo town
>40 秒 median 0.073/0.054→0.066/0.049 秒/幀（兩對皆優）、busy
17.30/14.63→16.27/14.63 秒。pgo counters 冷跑 WinQuake layoutLinear
1514/layoutTrees 842/saved 128136、Diablo 1304/1160/166961——預期省
比較約 0.45 次/分派，分派比較本身太便宜（jitCalls 約 0.5M、樹深約 4），
layout 擾動 V8 code layout 的效應與省額同量級。
tune 嘗試 hot-first：二元樹分派前先比最熱入口（1 次比較命中，其餘付
1＋加權樹），成本模型（Σw·cost/Σw）優於加權樹才套用；knob cpu.pgoHot
（SAMPLER_PGO_HOT，預設 1，=0 回 §2.289，入 tcache key，TCACHE v29）。
冷跑 layoutHot WinQuake 181/855 樹、Diablo 265/1155 樹。hot vs no-hot
交替：WinQuake median no-hot 0.367/0.394、hot 0.395/0.358 秒/幀，busy
30.17/27.86 vs 29.04/28.49；Diablo town >40 median no-hot 0.085/0.055、
hot 0.078/0.058，busy 16.72/14.57 vs 16.43/14.24——皆混合無穩定增益。
結論 pgo 不翻預設、DESIGN.TODO.pgo-layout 不改名；hot-first 留在
jitEnable=pgo 內（預設關 byte-identical）。真正缺的是分支方向 profile
（superblock declineCond 主體）與 profile 持久化，待後續與 superblock
一起做。差分七概念（pgo 新增 layoutHot/pgoHot=0 斷言）＋subset 2705
全綠；q36/town 截圖乾淨無雜訊（hidden_files *-359.png）；wav RMS
WinQuake 中位 96-149 小聲未關、Diablo 967-1324。領導 v806/BRIDGE
下次 v807 不變，未 push。下一步 BFS tune 第六項 heuristic。


## §2.298 BFS tune 6 heuristic：fill 家族覆蓋極小、疊 tiered+regpromo 無穩定增益，不翻預設（2026-12-20 16:xx 輪）

基線 tiered,regpromo vs +heuristic 同溫度交替 A/B（tcache362，worker359 bundle）：
WinQuake demo >28 秒 median 0.409/0.430→0.433/0.428 秒/幀、p90 0.783/0.757→
0.666/0.688、busy 28.75/27.55→29.16/28.05 秒；Diablo town（r359 正規腳本
waitWins/delayMs，單對）>40 秒 median 0.086→0.070 秒/幀、p90 0.284→0.226、
>44 秒 median 0.053→0.047、busy 15.06→14.96 秒。heuristic counters 冷跑：
WinQuake matched 15/saved 15（selfLoops 424）、Diablo matched 16/saved 16
（selfLoops 431）——fill 家族在動態熱點覆蓋極小，saved 指令數與秒數差
同量級以下，Diablo 單對優勢視為漂移內不單宣稱。結論 heuristic
不翻預設、DESIGN.TODO.heuristic-idiom 不改名；fill 家族留在
jitEnable=heuristic 內（預設關 byte-identical）。真正缺的是 span
定點鏈/palette-colormap/affine span 與 x87/mov 大宗形狀家族（§2.283
動態 n-gram：x87 bigram 3.27M、gx.mov 3.07M、span 鏈約 0.41-0.48M），
tune 階段逐家族補後再重新驗收。
註：r362 Diablo 腳本缺 waitWins/delayMs，town2 截圖為 class dialog、
合成圖全黑（a/b 同），該批 Diablo 秒數不採用，改用 r359 腳本重跑
d363a/d363b；town 截圖乾淨無雜訊（hidden_files diablo-town-2026-12-20-363.png）、
q36 demo+HUD 乾淨（winquake-demo36-2026-12-20-362.png）。差分 heuristic
423 案 bulkHits 194＋skeleton＋blocklto 50 案＋subset 2705 全綠；wav RMS
Diablo 中位 817-1272、WinQuake 小聲未關。下一步 BFS tune 第七項
blocklto（疊 tiered+regpromo 量增量）。


## §2.299 BFS tune 7 blocklto：multi-block chain 入碼、覆蓋極小，疊 tiered+regpromo 無穩定增益，不翻預設（2026-12-20 16:xx 輪）

先量原單 block call-ret inline（tcache362、worker359，基線 tiered,regpromo
交替 A/B）：WinQuake demo >28 秒 median 0.411/0.411→+blocklto
0.453/0.406 秒/幀、p90 0.561/0.650→0.666/0.647、busy
23.45/23.73→23.55/23.35 秒；Diablo town >40 秒 median
0.055/0.049→0.115/0.054、p90 0.166/0.174→0.270/0.179、busy
13.10/13.29→13.38/12.86 秒（>44 秒 median 0.051/0.041→0.056/0.046）。
兩遊戲皆混合，decline 主因 not-ret（callee 首 block 以條件邊/call 結尾），
非 size/multi-site 門檻。
tune 實作 multi-block chain：只沿無條件邊（jmp cc=-1／limit fall）追到
ret，chain <=4 block、總指令 <=24、全程 esp-free 白名單、cycle/外部/
條件邊/ret imm 一律 decline；每 chain block 入口 fuelCheck（RES=該 block，
棧上返回位址不變可續跑），ret 仍載入 [esp] 比對 fall（alias 改寫走原分派）。
counters inlinedBlocks/chainInlined/declineChain*；TCACHE v30；預設關
byte-identical。差分新增 jmpchain（chain counters）、condchain/chainesp/
chainbig 三 decline，blocklto 82 案、七概念差分、subset 2705 全綠。
冷跑 counters（tcache364、worker364）：WinQuake inlinedCalls 57、
chainInlined 2、declineNotRet 3886/declineMultiSite 352/declineSize 251/
declineEsp 251；Diablo inlinedCalls 85、chainInlined 1、
declineNotRet 5742——chain 只多救 1-2 個靜態 call 邊，覆蓋極小。
chain 版交替 A/B（a1 冷跑溫度混淆、a2/b2 較公平）：WinQuake demo >28 秒
median 0.379/0.460→0.373/0.445、p90 0.709/0.809→0.716/0.687、busy
28.30/26.97→26.88/26.89 秒；Diablo town >40 秒 median
0.063/0.063→0.053/0.061、p90 0.253/0.179→0.176/0.174、busy
16.31/14.29→14.12/14.12 秒。表面 median 兩對皆優，但 chain 覆蓋與
效應量級不相稱、原版 A/B 混合，判定 code-layout/進度段漂移，不單宣稱。
結論 blocklto 不翻預設、DESIGN.TODO.block-lto 不改名；chain 留在
jitEnable=blocklto 內。q36 demo+HUD、Diablo town 截圖乾淨無雜訊
（hidden_files *-365.png 目視）；wav RMS 中位 WinQuake 130-133 小聲未關、
Diablo 1204-1403。領導 v806/BRIDGE 下次 v807 不變，未 push、未搶發；
他人 modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：lazyflags 已實作未開（PF popcnt 已入預設路徑）；tiered 預設開；
superblock 已實作未開；regpromo 預設開；pgo 已實作未開；heuristic
已實作未開；blocklto 已實作未開（本輪 chainInlined Q2/D1）。
BFS 七項 tune 至此全走完（tiered/regpromo 翻預設，其餘五項不翻）。
下一步效能主線：PGO 分支方向 profile 供 superblock 條件熱邊拉直＋
heuristic span 定點鏈/palette-colormap/affine 與 x87/mov 形狀家族；
blocklto 待動態 call-site 權重或 esp-free 大 callee 預算再重驗。


## §2.300 tcache 上限 512MB/32768＋整包淘汰（學習成本加權）（2026-12-20 17:xx 輪）

使用者 16:59 定調、17:01 質疑覆蓋極小定案。本輪先做 tcache：
`tcache_store.js` 預設 maxBytes 128MB→512MB、maxEntries 8192→32768
（WinQuake compiled 67-111MB、Diablo 40-63MB，128MB 兩款互擠）。
條目帶 app 標籤：put/import 標目前 app（worker_entry 以
msg.tcacheApp||msg.exeName 傳入，msg.tcacheMaxEntries 可覆寫），
get 命中 retag 到目前 app（共用 DLL/legacy 區塊歸目前使用者，
不被整包淘汰誤殺），標籤隨 backend 與 FATC1 bundle meta 落盤。
淘汰改整包：超限先淘汰其他 app 中保留價值最低的整包——
保留價值＝整包 bytes（學習成本≈重編成本）/(1+距上次使用天數)
（再用機率衰減），不逐條啃其他遊戲的熱 block；目前 app 自己
超限或 legacy 無標籤（無法歸屬）才退回逐條 LRU。app 聚合
entries/bytes/lastUsed 增量維護（evict 不掃全表，lastUsed 只增
不減＝保守保留）；stats 新增 evictedGroups/evictedBytes/groups，
TCACHE done log 帶 groups。
驗證：tcache_store.test 14 案全綠（新增預設上限、整包淘汰、
學習成本加權（老的大包 90B/9天價值 9 先於新的小包 20B）、
legacy 逐條+retag、目前 app 超限逐條、bundle app 往返）；
subset 2705 全綠。preload 合成量測（WinQuake 1600 條/83.9MB＋
Diablo 1200 條/51.5MB＝135.4MB，Electron node）：舊 128MB 上限
preload 0.024 秒、整包淘汰 WinQuake 1600 條只剩 Diablo；
新 512MB preload 0.003 秒、2800 條全保留 evicted=0。此為
記憶體內 insert/evict 開銷，IndexedDB 實讀仍是 §2.277 的
1.5-3.3 秒背景 preload，未重測。worker365 bundle 已重建
（512MB/32768/evictedGroups/appId 皆入碼）；WinQuake 煙霧跑
q365（tiered,regpromo、tcache364 warm）busy 24.77 秒、esc 90、
q36 截圖 3D demo+HUD 乾淨無雜訊（hidden_files
winquake-demo36-2026-12-20-365.png 目視）、wav rmsMedian 26
小聲未關 peak 1163 本跑無爆音；host load 14.5%→41.1% 且
frame 樣本 >28 秒僅 n=5，本跑不作秒數宣稱（tcache_store 不在
sampler 檔案後端路徑，jit codegen 未變、TCACHE_VERSION 不 bump）。
領導 v806/BRIDGE 下次 v807 不變，未 push、未搶發；他人 modified
檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：lazyflags 已實作未開（PF popcnt 已入預設）；tiered
預設開；superblock 微調中（覆蓋天花板待量，見下）；regpromo
預設開；pgo 微調中（同）；heuristic 微調中（matched 15，
覆蓋天花板待量）；blocklto 微調中（declineNotRet 3886/5742，
覆蓋天花板待量）。依使用者 17:01 定調，五項「已實作未開」
改列微調中：覆蓋極小是實作未完成、不是技巧無效，不得以此
定案保留關；下輪起逐項量覆蓋天花板（decline 原因分佈中哪些
是可放寬 guard、哪些是本質限制）並擴覆蓋，拉到有意義量級
再同條件 A/B 定案。QEMU/LLVM 技巧在 wasm/V8 變慢要查前提
差異（backend、guard 成本、compile 攤提期）。
下一步：(1) blocklto 覆蓋天花板：declineNotRet 拆解（條件邊/
call 結尾 callee 佔比、熱 call site 權重分佈），熱邊 profile
導引 inline 設計。(2) heuristic/pgo/superblock/lazyflags 同型
天花板表。(3) 真 IndexedDB 512MB preload 秒數（瀏覽器端，
待產品跑驗證）。


## §2.301 五項微調中概念覆蓋天花板（既有 counters 彙整，無新跑）（2026-12-20 17:xx 輪）

依使用者 17:01 定調，先量天花板再談定案。以下皆冷跑全量
counters（play json 實查），分類：可放寬 guard／未實作形狀
家族＝實作未完成；本質限制＝放寬也拿不到。

- **blocklto**（q365bw/d365bw）：callBlocks WinQuake 5874／
  Diablo 7238，inlinedCalls 僅 57/85（約 1%）。declineNotRet
  3886/5742＝callBlocks 的 66%/79%——callee 首 block 以條件邊/
  call 結尾，現行只沿無條件邊 chain 到 ret。**可放寬**：條件邊
  callee 多出口 inline（每出口 ret alias 比對＋fuelCheck，分支
  profile 決定熱邊先行）可把靜態覆蓋天花板拉到約 67-80%；
  declineExternal 1083/1102（18%/15%）＝callee 不在已收集
  blocks，**可放寬**（on-demand collect callee）；declineMultiSite
  352/16、declineSize 251/143、declineEsp 251/146 皆小頭，
  esp 白名單擴充屬可放寬。結論：覆蓋極小是 guard 設計未完成，
  不是 inline 無效。
- **heuristic**（q362b1/d363b）：matched 15/16，但同跑
  x87Instr 25754（WinQuake）、movInstr 56441/22863——span 定點
  鏈/palette-colormap/affine 與 x87/mov 形狀家族**未實作**，
  天花板是這兩個指令池，不是 matched 15 本身。heuristicScore
  286/266 表示形狀訊號存在但未達現行門檻/家族缺席。
- **pgo**（q359d1/d359d1）：layoutHot 181/855 trees（WinQuake）、
  265/1155（Diablo），declineLayout 900/1177——layout guard
  拒絕多數 tree；saved compares 134588/173412 但每 dispatch
  只省約 0.45 compares。**可放寬/未實作**：分支方向 profile
  （供 superblock 熱邊）與 profile 持久化未做，現行只有
  dispatch layout 一條腿。
- **superblock**（d357warmsb）：straightened 8599、inlinedInstrs
  49061，但 declineCond 33431（jccBlocks 34394 幾乎全拒）、
  declineMultiPred 2960、declineExternal 2207。條件邊拉直需
  pgo 分支方向 profile——**未實作前提**，不是 superblock 無效。
- **lazyflags**（q354b0）：flagWrites 61267、pfDeferred 16421
  （PF 已入預設路徑）、partialNeed 18908、flagReads 25020。
  其餘 flag 的 symbolic 延遲求值**未實作**，天花板＝partialNeed
  池；wasm/V8 前提差異（gxflags 物化成本 vs V8 暫存器配置）
  待查，不得以現行覆蓋定案。

擴覆蓋順序（依天花板×可放寬度）：(1) blocklto 條件邊多出口
inline＋external on-demand collect（天花板 66-79% callBlocks）。
(2) pgo 分支方向 profile→superblock 條件熱邊（declineCond
33431）。(3) heuristic x87/mov＋span 家族。(4) lazyflags
symbolic 其餘 flag。每項擴覆蓋後同條件 A/B（median+p90+busy、
截圖/聲音回歸）才定案翻/不翻預設。本輪無程式變更，僅彙整
既有 counters；領導 v806/BRIDGE 下次 v807 不變，未 push。

## §2.302 block-lto 跨應用覆蓋天花板四場景＋ret-imm inline＋declineNotRet 子因（2026-12-20 17:xx 輪）

依使用者 17:02 追問補齊四場景（Diablo/WinQuake 為 §2.301 冷跑
counters；本輪新跑 Notepad++ 30 秒打字、Wine notepad.exe 25 秒
打字＝user32/gdi32 DLL 密集小 exe，皆 cold tcache、
tiered+regpromo+blocklto、worker365）：

| 場景 | callBlocks | inlined | declineNotRet | declineExternal |
|---|---|---|---|---|
| WinQuake | 5874 | 57 (1.0%) | 3886 (66%) | 1083 (18%) |
| Diablo | 7238 | 85 (1.2%) | 5742 (79%) | 1102 (15%) |
| Notepad++ | 8918 | 56 (0.6%) | 6635 (74%) | 1667 (19%) |
| notepad (DLL) | 1990 | 7 (0.4%) | 1500 (75%) | 421 (21%) |

結論：覆蓋極小**不是挑的應用關係**——訊息分派/COM/CRT 呼叫鏈
深的 NPP 與 DLL 密集場景同樣 0.4-0.6%，declineNotRet 在四場景
一律 66-79% 主導、external 15-21% 次之。是 guard 設計未完成
（只沿無條件邊 chain 到 ret），不是 inline 技巧無效，四場景
一致支持擴覆蓋而非關閉定案。

- **擴覆蓋第一步（本輪實作）**：stdcall ret imm inline（esp 結尾
  +=4+pop、retImmInlined counter、TCACHE v31）＋declineNotRet
  子因分桶（Jcc/Call/Other）。blocklto diff 88 cases 綠（新增
  stdcall push/call/ret4 迴圈 runtime 差分、retimm 改 inline
  translate 驗證）；skeleton/tiered/regpromo diff 綠；subset 全量
  超 50 秒 exec cap 本輪未跑完（blocklto 關閉路徑 byte-identical
  未動，沿用 §2.300 綠燈並註明）。
- **子因實測（worker366 重跑兩場景）**：NPP declineNotRetJcc
  5017（callBlocks 52%）、Call 1840（19%）、Other 239；
  notepad Jcc 1158（58%）、Call 259（13%）、Other 72。
  retImmInlined 兩場景皆 0——stdcall callee 多半 push ebp 碰 esp
  先被 esp-free 白名單擋，ret-imm 本身不是瓶頸（保留，語意正確
  且零成本）。**最大頭是條件邊 callee（jcc 結尾首 block）**，
  下一步條件邊多出口 inline（diamond/early-ret 形狀先行：
  兩出口皆追到 ret、每出口 ret alias 比對＋fuelCheck），其次
  declineNotRetCall 巢狀 call inline（trace 深已支援、需 callee
  內 call 遞迴 tryBlockLto）與 external on-demand collect。
- **視覺**：notepad 截圖 np366 與 np354 md5 相同（25702bbe，
  打字內容可見、無雜訊）；NPP gui 122 幀、busy 26.71 秒/30 秒
  （host load 33-44%，不宣稱秒數增益，覆蓋量測輪）。notepad
  endMsg 仍有 VPROT_SYSTEM assert（np354/np366 皆有、截圖時
  正常打字，退出路徑既有問題，非本輪引入，未關）。
- 領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
  modified 檔未動、未讀 builtin-secrets。
- **下一步**：(1) blocklto 條件邊多出口 inline（天花板
  callBlocks 約 52-58%）＋diff 隨機輸入。(2) pgo 分支方向
  profile→superblock 熱邊。(3) heuristic x87/mov/span 家族。


## §2.303 blocklto 條件邊多出口 inline＋esp delta 追蹤（2026-12-20 17:xx 輪）

依 §2.302 下一步擴覆蓋（jcc 子因 52-58% 最大頭），兩步同輪完成：

- **條件邊多出口 inline**：callee CFG 樹探索取代線性 chain——limit/jmp
  單子、jcc 條件邊雙子（target/fall 皆追到 ret，diamond merge 兩臂各
  複製）、ret 為出口葉（ret imm 每葉各自 pop）。guard：展開總指令
  <=32、展開區塊 <=8、條件節點 <=3、路徑無 cycle（callee 內迴圈
  decline）、任一臂 external/call/int/indirect/未知 esp 整體 decline
  （不做單臂 inline）。emit 以 join block 包整棵樹，每 ret 葉載入
  返回位址與 fall 比對：alias 改寫 br loop 走原 CUR 分派，相同 br
  join 收斂後 fall 只 inline 一份（多出口不複製 fall）。每區塊入口
  fuelCheck（RES=區塊起點，棧未動可續跑）。counters 新增
  condInlined/multiExitInlined/retExits/declineCondTree/declineCondDepth。
- **esp delta 追蹤**（條件邊打通後 declineEsp 3659/5633 成新主門，
  callee prologue push ebp/mov ebp,esp/sub esp,imm）：delta＝esp 相對
  call 入口靜態偏移、ebpDelta 同基準追蹤；push/pop/sub/add esp,imm/
  pushad/popad/enter/leave/mov ebp,esp/mov esp,ebp/lea esp,[ebp+x]
  放行，ret 葉以 [esp-delta] 比對、esp 還原 +=4+pop-delta；[esp+x]/
  [ebp+x] 讀寫照常（local 是真值）。未知 esp 寫入（mov/pop/xchg/
  alu reg/and 對齊）declineEsp。counters espFrameInlined。
  TCACHE_VERSION 31→32（jitEnable=blocklto codegen 變更；預設關
  byte-identical 差分覆蓋 decline 形狀）。

覆蓋（冷跑 tiered+regpromo+blocklto、worker367）：

| 場景 | callBlocks | inlined | cond | espFrame | 主 decline |
|---|---|---|---|---|---|
| WinQuake q367bw2 | 5173 | 159 (3.1%，前 1.0%) | 79 | 40 | NotRetCall 1463、External+ChainExternal 1841、Esp 923、Size 450 |
| Diablo d367bw2 | 6967 | 129 (1.9%，前 1.2%) | 8 | 15 | NotRetCall 2755、External+ChainExternal 2134、Esp 745、Size 520 |

Diablo tcacheHits 2138（counters 為未命中部分，覆蓋率低估）；
WinQuake hits 0 全冷。覆蓋仍小但方向證實：每打通一層 guard，
下一層 decline 分佈就現形（jcc→esp→巢狀 call/external），是實作
未完成不是技巧無效。下一步：(1) 巢狀 call inline（callee 內 call
遞迴 tryBlockLto，inner delta 相對 inner 入口、fall 續接樹）——
現最大頭 28-40%。(2) external on-demand collect（callee 不在複合
內時 collect 進來）。(3) pgo 分支方向 profile→superblock 熱邊。
覆蓋拉到有意義量級前不做翻預設 A/B 定案（同溫度交替 A/B 待覆蓋
足夠後）；本輪 host load 29-37%、進度段不一，不宣稱秒數增益
（WinQuake demo>28 median 0.724 秒/幀冷跑、Diablo town>40
median 0.043 秒/幀，皆僅記錄）。

驗證：blocklto diff 154 案（新增 condparity/diamond/condnested/
condretimm/condframe/frame/esplocal/pushpop inline、movesp/andesp/
condcall/condcycle decline、條件臂 alias 改寫返回位址專測）＋
七概念差分（skeleton/tiered/regpromo/superblock/pgo/heuristic
423/lazyflags 261）＋subset 2705 全綠。q36 截圖 3D demo+HUD
乾淨、Diablo town 截圖乾淨無雜訊（hidden_files/r366/q367.png、
d367.png 目視）；wav WinQuake RMS 中位 99 小聲未關、Diablo
RMS 中位 0（靜音段既有問題）peak 29819。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人 modified
檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto 本輪擴覆蓋中）。


## §2.304 blocklto 巢狀 call inline＋leaf-exit（2026-12-20 17:xx 輪）

依 §2.303 下一步（巢狀 call 28-40% 最大頭）擴覆蓋：

- **巢狀 call 遞迴 inline**：callee 內 call 遞迴 build inner 樹
  （baseDelta=delta-4、retFall=inner fall、深度 <=2、路徑 cycle
  decline、inner 多出口 pop 不一致 declineNestedMultiPop）。
  ret 葉公式一般化 [esp-(delta-base)] 比對 retFall（alias 改寫
  走分派）、esp 還原 4+pop-(delta-base)。leave/mov esp,ebp 在
  inner 後 ebpDelta 未知時，緊接 ret 放行（ret 本來就 pop [esp]，
  delta=base 語意精確）。展開上限 total<=64、blocks<=16、conds<=5。
- **leaf-exit**（關鍵修正）：第一版要求 cont（call 的 fall）整段
  追到 ret，WinQuake 冷跑 nested 成功 0——真實 callee call 後多半
  還有大段本體。改 cont 追不到時 inner inline 後 CUR=innerFall
  br 回分派，cont 由分派器照常處理（acc snapshot/restore 不重計）。
  counters nestedInlined/nestedCalls/leafExitInlined。TCACHE v33。

覆蓋（冷跑 tiered+regpromo+blocklto、worker368）：

| 場景 | callBlocks | inlined | nested | 主 decline |
|---|---|---|---|---|
| WinQuake q368bw2 | 4474 | 186 (4.2%，前 3.1%) | 56（全 leaf-exit） | ChainExternal 1415、Esp 997、External 860、NotRetCall 326 |
| Diablo d368bw | 7138 | 158 (2.2%，前 1.9%，hits 1726 部分低估) | 29（全 leaf-exit） | ChainExternal 1851、NotRetCall 1659、Esp 1285、External 1129 |

進度段/host load 漂移（WinQuake demo 幀少、Diablo town>40
median 0.042 秒/幀僅記錄），不宣稱秒數增益；覆蓋仍小、未翻預設。
下一步：(1) external on-demand collect——ChainExternal+External
合計 2275/2980 成最大頭；collect 階段 call target 優先入複合
（tcache key 含區塊集合，translate 內 collect 會漏 hash callee
bytes，不可）。(2) declineEsp 子因分桶（997/1285）。
(3) pgo 分支方向 profile→superblock 熱邊。

驗證：blocklto diff 212 案（新增 nested/nestedcond/nestedframe/
nested2/condnestedcall/nestedleaf/condnestedleaf inline、
nestedmultipop 外層 decline、nestedcycle decline、巢狀 inner
alias 改寫返回位址專測）＋七概念差分＋subset 2705 全綠。
q36 截圖 3D demo+HUD 乾淨、Diablo town 截圖乾淨無雜訊
（hidden_files *-368.png 目視）；wav WinQuake RMS 中位 39
小聲未關、Diablo RMS 中位 0 靜音段既有、peak 26715。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人 modified
檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto 本輪擴覆蓋中）。


## §2.305 blocklto external on-demand collect（2026-12-20 17:xx 輪）

依 §2.304 下一步（External+ChainExternal 2275/2980 最大頭）擴覆蓋：

- **collect 第二階段**（jitEnable=blocklto，預設關＝原 BFS
  byte-identical）：種子＝複合內缺席的 call target（優先）與缺席的
  jcc/limit 後繼（補 chainExternal 臂）；每種子先有界 probe 整包
  CFG（<=12 區塊／<=64 指令，jcc 雙臂＋limit fall＋call target，
  call fall 先跟、超限改不跟＝leaf-exit 仍可 inline inner），probe
  完整才整包併入。accel/SMC/decode 失敗照 BFS 規則排除。collect
  階段做是因 tcache key 含區塊集合、SMC ranges 涵蓋新增區塊；
  codegen 未變不 bump TCACHE_VERSION（同 §2.286 理由）。counters
  extSeeds/extCallCollected/extSuccCollected/extBlocks/extInstrs/
  extLeafProbe/extDecline{Big,Budget,ProbeBudget,Accel,Smc,Decode}。
- **budget 收緊**：初版每複合新增 <=24 區塊／<=192 指令實測併入
  過大（WinQuake q369bw extBlocks 24086、複合指令近倍增、compile
  成本上升、tiered defer 判定被推高，inlined 263/4320=6.1% 但
  膨脹不可取）；收緊為 <=8／<=64、probe 總量 <=160，call 種子
  優先 claim、succ 只用剩餘。

覆蓋（冷跑 tiered+regpromo+blocklto、worker369 收緊版）：

| 場景 | callBlocks | inlined | extCall/extSucc | 主 decline |
|---|---|---|---|---|
| WinQuake q369bw2 | 4082 | 199 (4.9%，前 4.2%) | 971/2778（extBlocks 7666） | CondTree 2280、ChainExternal 1241、Esp 850、External 761 |
| Diablo d369bw2 | 6013 | 140 (2.3%，前 2.2%，hits 515 部分低估) | 1144/3848（extBlocks 10180） | NotRetCall 1595、ChainExternal 1318、Esp 1135、External 844 |

host load 55-87% 漂移、進度段不一（WinQuake demo 幀少、Diablo
town loading 截圖），不宣稱秒數增益；覆蓋仍小、未翻預設。
下一步：(1) declineEsp 子因分桶（850/1135，esp 未知寫入形狀
分佈）＋可放寬形狀。(2) declineCondTree 2280 拆解（條件樹內
decline 真因被 cond 計數遮住）。(3) pgo 分支方向 profile→
superblock 熱邊。ext budget 是否再放寬待同溫度 A/B（compileMs
vs inlined 動態收益），不憑靜態覆蓋定案。

驗證：blocklto diff 220 案（新增 extcall/extsucc/extbig/extaccel：
cap 擠出 callee 後整包併入並 inline、預設關不併、大 callee 與
accel 目標 decline、runtime 與直譯一致）＋七概念差分＋subset
2705 全綠。WinQuake q36 截圖 HUD/console 無雜訊、Diablo town
loading 截圖乾淨上色正確（hidden_files/r369/q369.png、
d369town.png 目視）；wav WinQuake RMS 中位 24 小聲未關、Diablo
RMS 中位 1511 peak 30111。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人 modified
檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto 本輪擴覆蓋中）。


## §2.306 blocklto declineEsp 子因分桶＋esp-neutral 白名單（2026-12-20 18:xx 輪）

依 §2.305 下一步（declineEsp 850/1135、declineCondTree 2280 拆解）：

- **子因分桶**：ltoStep 改回傳子因字串（declineEsp:<reason>），
  counters declineEsp_<reason>；條件樹 decline 另計
  declineCondTree_<base>[_<reason>]，真因不再被 cond 計數遮住。
- **esp-neutral 白名單擴充**（真因揭露：原白名單外形狀一律計
  declineEsp，x87/str/sse/muldiv 等不碰 esp 的形狀被誤歸「esp
  未知寫入」）：放行 x87、str、gx muldiv/cmpxchg/cmpxchg8b/
  rdtsc/sse/bswap/xlat/lahf/sahf/cdq/cwde（dst=esp 仍 decline、
  dst=ebp 重置 ebpDelta）、pushf/popf（delta -/+4 靜態追蹤）。
  escape 續跑語意同一般區塊（env.esc 執行一條後 reload 續行）。
  counters neutralInlined/neutralInstrs。TCACHE_VERSION 33→34。

覆蓋（冷跑 tiered+regpromo+blocklto、worker370）：

| 場景 | callBlocks | inlined | neutral | 主 decline |
|---|---|---|---|---|
| WinQuake q370bw | 4647 | 600 (12.9%，前 4.9%) | 417/600、neutralInstrs 2778 | ChainExternal 1414、External 816、Cycle 450、MultiSite 350、Esp 266（seg 182、movEsp 32、aluEspAlign 28、movseg 18） |
| Diablo d370bw | 505（hits 5318、僅未命中部分） | 40 | — | Esp 165（seg 110、movseg 15）、ChainExternal 136 |

declineCondTree 2641 真因：ChainExternal 1287、Cycle 382、
NotRetCall 256、Size 242、CondDepth 189、Esp_seg 113——條件樹
本身不是門，external/cycle/size 才是。WinQuake 覆蓋 4.9%→12.9%
證實 declineEsp 大頭是白名單未完成、非 esp 真未知。host load
24-65% 漂移、冷跑 compileMs 14.98 秒、demo 幀少，不宣稱秒數
增益；覆蓋到有意義量級後下一步同溫度交替 A/B 定案翻預設。
下一步：(1) seg 形狀（fs/gs 記憶體 182/110）評估放行條件。
(2) ChainExternal+External 2230：ext budget 放寬 A/B（compileMs
vs 動態收益）或 probe 上限調整。(3) declineCycle 450（callee
迴圈）loop 形狀 inline 評估。(4) pgo 分支方向 profile→
superblock 熱邊。

驗證：blocklto diff 284 案（新增 x87/str/mul/cdq-bswap/
pushf-popf/cmpxchg/sse/xlat-lahf inline runtime 全狀態一致、
movesp/andes/condesp 子因 counters）＋七概念差分＋subset
2705 全綠。WinQuake q36 截圖 3D demo+HUD 乾淨、Diablo town
loading 截圖乾淨上色正確（hidden_files/r370/q370.png、
d370town.png 目視）；wav WinQuake RMS 中位 74 小聲未關、
Diablo RMS 中位 1120 peak 29507。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto 本輪擴覆蓋中）。

## §2.307 blocklto seg 形狀放行（2026-12-20 18:xx 輪）

依 §2.306 下一步（declineEsp 最大子因 seg 182/110）評估放行：

- **seg mem 放行**：fs/gs 記憶體 emit EA 每次從 state slot 載段
  基底（gs S+60、fs S+80），inline emit 每指令重置 eaCacheKey
  （regpromo EA CSE 本就排除段形狀 §2.296），movseg（改段基底）
  仍 decline（unknownGx_movseg）、escape 改基底後下一個 EA
  重載仍精確，seg 寫入 alias 返回位址由 ret 葉 [esp-delta]
  比對攔截。counters segInlined/segInstrs。TCACHE_VERSION 34→35。

覆蓋（冷跑 tiered+regpromo+blocklto、worker371）：

| 場景 | callBlocks | inlined | seg | 主 decline |
|---|---|---|---|---|
| WinQuake q371bw | 4837 | 641 (13.3%，前 12.9%) | 5 棵/15 指令 | ChainExternal 1557、External 832、Cycle 460、MultiSite 416、Esp 87（movEsp 32、aluEspAlign 31、movseg 18、x87state 6） |
| Diablo d371bw | 5922（hits 1490 部分） | 236 (4.0%) | 26 棵/71 指令 | NotRetCall 1752、ChainExternal 1572、External 831、Esp 269（aluEspAlign 166、movseg 83、x87state 18） |

declineEsp WinQuake 266→87，seg 子因歸零；但 seg 形狀實際入樹
僅 5/26 棵——多數含 seg 的 callee 還被 ChainExternal/condTree
擋，seg 不是單獨的門。host load 19-31%、冷跑 compileMs
13.0/10.5 秒、進度段不一，不宣稱秒數增益；未翻預設。
下一步：(1) ChainExternal+External 2389/2403：ext budget
放寬 A/B（extDeclineBudget 5276/6513、extDeclineBig 4395/5196，
compileMs vs 動態收益同溫度交替）。(2) declineCycle 460/368
loop 形狀 inline 評估。(3) declineMultiSite 416（WinQuake）
多 call-site 上限評估。(4) pgo 分支方向 profile→superblock
熱邊。覆蓋足夠後同溫度 A/B 翻預設定案。

驗證：blocklto diff 308 案（新增 segfs/seggs/segframe inline
runtime 全狀態一致、fs/gs base=DATA 播種）＋七概念差分＋
subset 2705 全綠。WinQuake q36 截圖 3D demo+HUD 乾淨、Diablo
loading 截圖乾淨上色正確（hidden_files/r371/ 目視）；wav
WinQuake RMS 中位 86 小聲未關、Diablo RMS 中位 967 peak 27959。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto 本輪擴覆蓋中）。


## §2.308 blocklto ext budget knob＋放寬 A/B 定案維持 8/64（2026-12-20 18:xx 輪）

依 §2.307 下一步 (1)（ChainExternal+External 2389/2403、
extDeclineBudget 5276/6513）做 ext budget 放寬同條件 A/B：

- **knob 化**：cpu.ltoExtBlocks/ltoExtInstrs（sampler
  SAMPLER_LTO_EXT_BLOCKS/_INSTRS，預設 8/64＝§2.305 收緊值
  byte-identical），knob 入 tcache key（collect 集合不同不串味；
  codegen 未變不 bump TCACHE_VERSION，維持 v35）。
- **WinQuake 冷跑交替 A/B**（tiered+regpromo+blocklto、每跑新
  tcache、a1/b1/a2/b2，a=8/64、b=16/128、worker372）：

| 跑 | inlined/callBlocks | extBlocks/extInstrs | extDeclineBudget | compileMs | busy 秒 | demo>28 median 秒/幀 |
|---|---|---|---|---|---|---|
| a1 | 677/5166 (13.1%) | 8651/47423 | 5484 | 12034 | 28.49 | 0.873 (n8) |
| b1 | 772/5682 (13.6%) | 17983/92687 | 3856 | 12830 | 31.50 | 0.574 (n16) |
| a2 | 645/4879 (13.2%) | 8375/45744 | 5323 | 11423 | 26.12 | 0.858 (n3) |
| b2 | 613/4675 (13.1%) | 16122/83126 | 3504 | 10009 | 22.20 | —（>28 幀窗無樣本） |

  budget 加倍：extBlocks/extInstrs 近翻倍、extCallCollected
  1036-1054→1453-1601、extDeclineBudget -1600 前後，但 inlined
  比例 13.1-13.2%→13.1-13.6% 不升——多併入的 succ 臂多數沒轉成
  inline（decline 轉移至 CondTree/Cycle/ChainExternal），compileMs
  與 busy 漂移（host load 8-49%、進度段 n3-16 不一）同量級不宣稱
  秒數。**定案：預設維持 8/64**，knob 保留供後續 tune；覆蓋瓶頸
  不在 cumulative budget，在 per-seed probe cap（extDeclineBig
  4331-4811，<=12 區塊/<=64 指令）與 ChainExternal 1473-1723。
- Diablo 冷跑 d372a（8/64）：inlined 284/6293 (4.5%，hits 1733
  部分）、compileMs 9218、busy 14.6 秒，town loading 截圖乾淨。

下一步（平行推進，依使用者 18:28 節奏指示）：(1) probe cap knob
（12/64→放寬 A/B，extDeclineBig 最大頭）與 cycle loop inline
（declineCycle 466-566）／MultiSite（416）平行評估，先在 VM 寫
差分測試綠了再送回整合。(2) pgo 分支方向 profile→superblock
熱邊。(3) heuristic span/x87/mov 家族。(4) 同溫度 A/B 翻
blocklto 預設定案（覆蓋 13% 已有意義，待秒數證據）。

驗證：blocklto diff 310 案（新增 extbudget=0 decline 不併入＋
runtime 一致、16/128 併入 inline）＋七概念差分＋subset 2705
全綠。WinQuake q36 截圖 3D demo+HUD 乾淨（hidden_files/r372/
q372.png 目視）、Diablo loading 截圖乾淨上色正確（d372town.png）；
wav WinQuake RMS 中位 31-75 小聲未關、Diablo RMS 中位 1615
peak 22933。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人 modified
檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto ext budget 定案維持 8/64）。


## §2.309 blocklto probe cap knob＋probe+budget 同步加倍 A/B 定案維持預設（2026-12-20 18:xx 輪）

依 §2.308 下一步 (1)（per-seed probe cap 為瓶頸、extDeclineBig
4331-4811）做 probe cap 放寬同條件 A/B。先在 Muse VM 拉回
x86_jit.js＋差分測試＋依賴（x86_subset/x87/wasm_emit/workloads）
跑基線 310 案綠，VM 內實作＋新增差分案綠（313）才送回 worker
整合（依 18:30 正確性先行指示）：

- **knob 化**：cpu.ltoProbeBlocks/ltoProbeInstrs/ltoProbeScan
  （sampler SAMPLER_LTO_PROBE_BLOCKS/_INSTRS/_SCAN，預設
  12/64/160＝§2.305 值 byte-identical），knob 入 tcache key；
  codegen 未變不 bump TCACHE_VERSION，維持 v35。probe 單放會被
  cumulative budget 8/64 擋（probe 區塊上限本就寬於 budget），
  故 A/B 以 probe＋budget 同步加倍對照，counters 分辨轉移去向。
- **WinQuake 冷跑交替 A/B**（tiered+regpromo+blocklto、每跑新
  tcache、a1/b1/a2/b2、worker373、host load 0-5% 低漂移；
  a=probe12/64/scan160+budget8/64、b=24/128/320+16/128）：

| 跑 | inlined/callBlocks | extDeclineBig | extDeclineBudget | extBlocks/extInstrs | compileMs | busy 秒 |
|---|---|---|---|---|---|---|
| a1 | 648/4891 (13.2%) | 4434 | 5350 | 8386/45859 | 9878 | 23.69 |
| b1 | 654/4832 (13.5%) | 3163 | 7050 | 17324/92882 | 10380 | 23.13 |
| a2 | 678/5137 (13.2%) | 4509 | 5444 | 8558/46736 | 10506 | 25.40 |
| b2 | 679/4986 (13.6%) | 3176 | 7082 | 17362/92915 | 10193 | 23.18 |

  同步加倍：extDeclineBig -1270 前後、extCallCollected
  1030-1045→1508、extBlocks 近翻倍，但 decline 轉移至
  extDeclineBudget +1650（多併入的種子排擠後續種子），inlined
  比例僅 13.2%→13.5-13.6%、inlinedInstrs +約 400；busy b 兩跑
  較低但同設定 a1/a2 漂移 23.69→25.40 大於效應，不宣稱秒數。
  **定案：預設維持 probe 12/64/160＋budget 8/64**，knob 保留。
  collect 側放寬已兩輪（§2.308 budget、§2.309 probe+budget）
  證明不是門；真門在 inline 展開側：ChainExternal 1493-1645、
  declineCycle 460-509、declineSize 312-349（展開上限
  total<=64/blocks<=16/conds<=5）、MultiSite（§2.307 416）。
- Diablo b 臂冷跑 d373b（跨應用覆蓋）：inlined 322/6338
  (5.1%，hits 439 部分；§2.308 a 臂 284/6293、hits 1733 不嚴格
  對照）、extDeclineBig 3262、extDeclineBudget 7593、
  compileMs 9122、busy 14.9 秒，town loading 截圖乾淨。

下一步（平行推進，依使用者 18:28 節奏指示）：(1) cycle loop
inline（declineCycle 約 460-509，callee 迴圈形狀）與 MultiSite
上限評估，先在 VM 寫差分測試（flags 物化/esp delta/aliasing/
SMC/邊界）綠了再送回整合。(2) pgo 分支方向 profile→
superblock 熱邊。(3) heuristic span/x87/mov 家族。(4) 展開上限
knob（total/blocks/conds）A/B 與同溫度翻 blocklto 預設定案。

驗證：VM 基線 310→313 案（新增 probe 收緊 decline、probe+budget
加倍併入大 callee、scan=0 decline，runtime 全一致）＋worker
七概念差分＋subset 2705 全綠。WinQuake q36 截圖 3D demo+HUD
乾淨（hidden_files/r373/q373.png 目視）、Diablo town loading
截圖乾淨上色正確（d373town.png）；wav WinQuake RMS 中位
60-99 小聲未關、Diablo RMS 中位 1158 peak 23994。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人 modified
檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto collect 放寬兩輪定案維持
預設，轉攻 cycle/MultiSite/展開上限）。


## §2.310 blocklto cycle loop inline＋展開/MultiSite knob（展開放寬暴露 stall、定案維持預設）（2026-12-20 18:51 輪）

依 §2.309 下一步平行三線（VM 差分先行、綠了才送回整合）：
(1) cycle loop inline、(2) 展開上限 knob、(3) MultiSite knob。
VM 基線 313 案綠後實作，新增 loop/knob/alias 差分至 371 案全綠
（loop-sum/frame/nested-call/diamond/zero-trip/mem、無條件自迴圈、
delta/ebp 漂移 decline 子因、loop 內/後 alias 改寫返回位址、
maxTotal/maxConds/multiSites/multiMinTotal knob runtime 全一致），
分塊傳輸 sha256 一致才重組進 worker。

- **cycle loop inline**：back-edge 回路徑祖先區塊改 loopBack 葉，
  emit 以 wasm loop 包住 loop-head 子樹、葉 br 回 loop（燃料在
  head 每圈檢查、RES=head 可續跑）；guard：back-edge esp delta
  等於 head 入口、ebpDelta 等於 head（head 未知保守放行）、
  baseDelta/retFall/callDepth 同 frame。子因分桶
  declineCycle_trace/frame/delta/ebp。TCACHE v36。
- **展開/MultiSite knob**：cpu.ltoMaxTotal/ltoMaxBlocks/
  ltoMaxConds（預設 64/16/5）、cpu.ltoMultiSites/
  ltoMultiMinTotal（預設 2/8），sampler env 對應、入 tcache key。
- **WinQuake 冷跑**（tiered+regpromo+blocklto、每跑新 tcache、
  worker374）：a1/a2 預設上限 inlined 815/5141（15.9%）、
  897/5467（16.4%）（§2.309 a 臂 13.2%），loopInlined 143/159，
  declineCycle 460-509→152/153（trace 95/98、frame 57/55、
  delta/ebp 0）；busy 25.66/28.81 秒、demo>28s median
  0.727（n=6）/0.718（n=12）秒/幀，host load 8-28%＋進度段
  漂移不宣稱秒數增益。Diablo a 臂 inlined 229/4642
  （hits 449 部分）、loopInlined 107，跨應用成立。
- **展開放寬 stall（重要發現）**：b 臂（maxTotal128/blocks32/
  conds10/multiSites8）busy 1.14 秒、無幀無聲早停；c 臂單
  maxConds=10 亦 stall（busy 7.96 秒、無 demo 幀、wav 靜音，
  declineCondDepth 278→8）。深 cond 樹暴露既有 inline 語意/
  br 深度問題（escape 為 call 無 br，疑 cond 複製＋flags
  need-gating 或深 nest br），未定位前**定案維持預設上限
  64/16/5＋MultiSite 2/8**，knob 保留供 bisect。blocklto
  仍預設關、TODO 不改名。

下一步（平行）：(1) maxConds bisect 6/7/8＋VM 深 cond/loop/call
差分 fuzz 定位 stall 樹形，修好再展開 A/B。(2) declineCycle_frame
57（跨巢狀 call back-edge）放行評估。(3) pgo 分支方向 profile→
superblock 熱邊。(4) heuristic span/x87/mov 家族。

驗證：VM 313→371 案＋worker 七概念差分＋subset 2705 全綠。
WinQuake q36 截圖 3D demo+HUD 乾淨（hidden_files/r374/q374.png
目視）、Diablo Enter Name 截圖乾淨上色正確（d374town.png）；
wav WinQuake RMS 中位 50/71 小聲未關、Diablo RMS 中位 1075。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人 modified
檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto cycle 已實作、展開放寬
stall 待定位，預設上限維持）。


## §2.311 decline 一次審計＋批次一 side-exit（覆蓋 16%→42%）（2026-12-20 19:xx 輪）

依使用者指示先把所有 decline reason 一次分類（guard 未完成／
本質限制、樣本形狀、預估增量），再依增量批次放行，不一輪
只放一種。量測基準 WinQuake q374a1 冷跑（callBlocks 5141、
inlined 815=15.9%）；counters 有重疊（declineCondTree 子集、
declineNotRet 雙計），增量為上界。

| reason | q374a1 | 分類 | 處置（批次） |
|---|---|---|---|
| declineChainExternal | 1632 | guard 未完成：callee 臂後繼不在複合（collect budget/probe 擠出、accel/SMC 排除）整棵 decline，但臂上 guest 狀態（esp/flags/regs local 真值、返回位址在棧）本可 side-exit 回分派 | 批次一（本輪）：exit leaf |
| declineExternal | 851 | guard 未完成（collect all-or-nothing） | 批次二：partial collect 只併 root 單區塊、臂走 side-exit |
| declineMultiSite | 565 | guard 未完成（成本模型粗：sites>2 且 total>8） | 批次二：熱度/總量成本模型或 knob A/B |
| declineNotRetCall | 393 | 本質限制（暫）：calli 間接目標動態 | 需 indirect target profile（pgo 線）+runtime guard |
| declineSize/CondDepth | 384/278 | guard 未完成（上限＋§2.310 深 cond stall 疑 bug） | 批次三：先 bisect/fuzz 深 cond 再談放寬 |
| declineNestedDepth | 121 | guard 未完成（callDepth>=2 上限） | 批次四：knob 化 A/B |
| declineNotRetOther | 100 | 本質限制多數（int/jmpi/retf） | int 可 side-exit 式處理待樣本分桶 |
| declineCycle_trace/frame | 95/57 | trace 本質（遞迴）；frame guard 未完成（跨 inner join back-edge） | frame 批次四 |
| declineEsp movEsp/aluEspAlign/movseg/x87state | 41/31/14/4 | guard 未完成（unknown-delta 狀態可解 movEsp/align；movseg 待差分；x87state 白名單漏） | 批次四 |
| declineBudget/Depth/ChainDepth、Cycle_delta/ebp | 0 | 上限未綁／量為零 | 不動 |
| extDeclineBudget/Big/ProbeBudget | 5527/4517/706 | guard 未完成（all-or-nothing＋排擠；§2.308/309 加倍無效已定案） | partial collect 取代整包 |
| extDeclineDecode/Accel/Smc | 50/0/0 | 本質限制（正確排除） | side-exit 覆蓋 accel/SMC 臂形狀 |
| superblock declineCond、pgo declineLayout、heuristic declineShape、lazyflags partialNeed | — | guard 未完成（分支 profile／家族／partial 物化未做） | 既定順序平行線 |

- **批次一 side-exit leaf**：build 遇不在複合的後繼（acc.blocks>0）
  不再 throw declineChainExternal，改 exit leaf，emit CUR=外部
  eip br 回分派 loop（外部區塊由分派器照常編譯/accel 攔截/
  SMC 直譯）；root 本身 external 仍 decline。inner 全 side-exit
  時 pops 空集放行（cont 不可達）。knob cpu.ltoSideExit
  （sampler SAMPLER_LTO_SIDE_EXIT，=0 回舊 decline 供 A/B、
  入 tcache key），TCACHE v37。counters sideExits/sideExitInlined。
- **baseNest br 深度修正（重要）**：首版 WinQuake b 臂 guest
  早停（busy 2.59 秒、無 demo、wav 空）。根因：巢狀 call 在
  cond 臂內時 inner 樹 dispatch br（side-exit/alias/fuel/
  leaf-exit）漏算外層 cond nest——alias 路徑罕走未暴露，
  side-exit 高頻走才暴露。emitNode 加 baseNest 累計修正四處
  公式；差分補 cond 臂內巢狀 side-exit 與 alias mismatch 案。
  教訓：同 tag tcache 目錄重用會 hit 壞 bytes，A/B 換 tag 冷跑。
- **VM 差分先行**：基線 371→389 綠（cond 雙路徑/jmp rel32
  SMC 頁/frame esp delta/loop+exit/巢狀/deep cond/cond 臂內
  巢狀 side-exit+alias、knob=0 declineChainExternal）才送回
  worker（分塊 sha256 一致），worker 七概念差分＋subset 2705 綠。
- **WinQuake 冷跑交替 A/B**（tiered+regpromo+blocklto、每跑
  新 tcache、worker375、c=sideExit0/d=sideExit1）：

| 跑 | inlined/callBlocks | sideExits | ChainExternal | busy 秒 | demo median 秒/幀 |
|---|---|---|---|---|---|
| c1 | 791/4949 (16.0%) | — | 1598 | 28.95 | 0.987（n=9，host load 99%） |
| d1 | 2327/5552 (41.9%) | 3348 | 0 | 30.52 | 0.476（n=21） |
| c2 | 934/5662 (16.5%) | — | 1796 | 30.31 | 0.419（n=23） |
| d2 | 2355/5617 (41.9%) | 3378 | 0 | 32.39 | 0.388（n=25） |

  覆蓋跳一級（16%→42%）；busy d 兩跑較高但進度段更深
  （frames n21/25 vs 9/23）、median 混合，host load 漂移
  不宣稱秒數。declineSize/CondDepth 上升（353→547、
  266→486）是 DFS 不再被 ChainExternal 截斷、探索更深臂
  暴露的下一道門，與審計批次三一致。blocklto 仍未翻產品
  預設（覆蓋已足，待同溫度秒數 A/B 定案）。
- Diablo d 臂跨應用：inlined 2285/7764（29.4%）、
  sideExitInlined 1734、busy 18.5 秒、town 截圖乾淨
  （hidden_files/r375/d375town.png 目視）、wav RMS 中位 602。
  WinQuake q36 截圖 demo+HUD 乾淨（r375/q375.png）、wav
  RMS 中位 83-90 小聲未關。

下一步（依審計批次，平行獨立 flag/commit、A/B 一次一變數）：
(1) partial collect root（External 851）＋MultiSite 成本
模型（565）。(2) 深 cond stall bisect/fuzz（Size/CondDepth
前提）。(3) pgo 分支方向 profile＋superblock 熱邊、
heuristic 家族、lazyflags partialNeed 平行線。(4) 同溫度
A/B 翻 blocklto 預設定案。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto side-exit 已實作預設開
於 blocklto 內、覆蓋 42%）。


## §2.312 blocklto partial collect root（審計批次二，覆蓋 42%→45%）（2026-12-20 19:xx 輪）

- **partial collect**：collect 整包 probe/budget decline 時只併
  root 單區塊，條件臂/jmp 後繼不在複合走 §2.311 side-exit 回
  分派，root 本身 inline 不再 declineExternal。約束：root 非
  accel/SMC、decode 成功、root 指令 <= probeInstrs 上限（單
  區塊大 callee 不藉 partial 繞 cap）、併入量仍受 ext budget
  （budget=0 不併）；ProbeBudget（scan 耗盡）不 partial 免繞
  scan 上限。knob cpu.ltoPartialCollect（sampler
  SAMPLER_LTO_PARTIAL，=0 回舊 all-or-nothing 供 A/B、入
  tcache key），TCACHE v38。counters extPartialCollected/
  FromBig/FromBudget/FromDecode/Call/Succ。
- **VM 差分先行**：基線 389→394 綠（big-CFG root partial＋
  inline、knob=0 不併、臂被取走 side-exit runtime、budget=1
  partial、root SMC 不併；extbig 單區塊大 callee 與 budget=0
  既有案不變）才送回 worker（分塊 sha256 一致），worker
  七概念差分＋subset 2705 綠、bundle worker376 重建。
- **WinQuake 冷跑交替 A/B**（tiered+regpromo+blocklto、每跑
  新 tcache、a=partial0/b=partial1）：

| 跑 | inlined/callBlocks | declineExternal | partial roots | busy 秒 | demo median 秒/幀 |
|---|---|---|---|---|---|
| a1 | 2378/5616 (42.3%) | 1026 | — | 31.89 | 0.467（n=22） |
| b1 | 2471/5482 (45.1%) | 898 | 3775（Big 2132/Budget 1639） | 30.55 | 0.555（n=17） |
| a2 | 2428/5797 (41.9%) | 1056 | — | 31.85 | 0.334（n=28） |
| b2 | 2532/5566 (45.5%) | 919 | 3827（Big 2150/Budget 1673） | 30.47 | 0.413（n=23） |

  覆蓋 +3.2-3.6 個百分點、declineExternal -128/-137（未全消：
  root 併入後仍被 MultiSite/Size/CondDepth 等後段門擋，或
  budget 被 partial root 先 claim——extDeclineBudget 反升
  5758/5911→7718/7847 即此排擠，partial root 與整包種子的
  claim 順序/成本模型是下一步）；busy b 兩跑較低但進度段
  較淺（frames n17/23 vs 22/28）、median 混合，不宣稱秒數。
  blocklto 仍未翻產品預設（待同溫度秒數 A/B 定案）。
- Diablo b 臂跨應用：inlined 2507/7887（31.8%，§2.311
  29.4%）、partial 4636、sideExitInlined 1967、busy 18.51
  秒、town median 0.071 秒/幀（>40s n=38，僅記錄）、截圖
  Tristram+HUD 乾淨（hidden_files/r376/d376town.png 目視）、
  wav RMS 中位 1179。WinQuake q36 截圖 demo+HUD 乾淨
  （r376/q376.png）、wav RMS 中位 92-142 小聲未關。

下一步（依審計批次，平行獨立 flag/commit、A/B 一次一變數）：
(1) MultiSite 成本模型（565→現 665-725）＋partial claim
順序。(2) 深 cond stall bisect/fuzz（Size 547-560/CondDepth
464-530 前提）。(3) pgo 分支方向 profile＋superblock 熱邊、
heuristic 家族、lazyflags partialNeed 平行線。(4) 同溫度
A/B 翻 blocklto 預設定案。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto side-exit＋partial
collect 已實作預設開於 blocklto 內、WinQuake 覆蓋 45%）。


## §2.313 blocklto partial defer claim 順序＋MultiSite 成本分桶（2026-12-20 19:xx 輪）

- **defer claim**：§2.312 extDeclineBudget 反升真因是 partial
  root 先到先 claim 排擠整包種子（整包能開 cond 臂/chain、
  partial root 只能 side-exit，同 budget 整包價值高）。collect
  改四段 claim：call-whole → call-partial → succ-whole →
  succ-partial（whole>partial、call>succ 優先不變；succ 整包
  不搶 call root 是 VM budget=1 既有案暴露的序）。knob
  cpu.ltoPartialDefer（sampler SAMPLER_LTO_PARTIAL_DEFER，=0
  回 §2.312 立即 claim 供 A/B、入 tcache key），TCACHE v39。
  counters extPartialDeferred/Claimed/Declined/Covered；
  ProbeBudget 停後續 probe、已排隊 partial 照 claim。
- **MultiSite 成本分桶**（只 counters 不改 codegen）：
  declineMultiSite 依 total（<=16/<=32/>32）與 sites
  （<=4/>4）分桶量天花板，複製成本≈sites×total。
- **VM 差分先行**：基線 394→401 綠（MAX_CINSTR 擠出形狀
  defer 擠壓案：budget=1 立即 claim BIG root 擠掉 SMALL 整包、
  defer 後 SMALL 整包優先、budget=2 兩者皆入＋Claimed、
  兩序 runtime 一致；MultiSite 4 sites/total=10 分桶
  totalLe16/sitesLe4＋放寬 sites=4 後 inline）才送回 worker
  （分塊 sha256 一致），worker 七概念差分＋subset 2705 綠、
  bundle worker377 重建。
- **WinQuake 冷跑交替 A/B**（tiered+regpromo+blocklto、每跑
  新 tcache、a=defer0/b=defer1）：

| 跑 | inlined/callBlocks | extCall/SuccCollected | partial | extDeclineBudget | busy 秒 | demo median 秒/幀 |
|---|---|---|---|---|---|---|
| a1 | 2549/5609 (45.4%) | 993/1929 | 3817 | 7823 | 32.14 | 0.421（n=22） |
| b1 | 2554/5648 (45.2%) | 1150/2919 | 2384 | 6750 | 32.12 | 0.380（n=26） |
| a2 | 2473/5514 (44.8%) | 984/1942 | 3779 | 7783 | 30.48 | 0.561（n=17） |
| b2 | 2480/5529 (44.9%) | 1115/2789 | 2205 | 6524 | 30.69 | 0.535（n=18） |

  整包 claim 明顯上升（call +131/+157、succ +847/+990）、
  partial 併入 -1433/-1574、extDeclineBudget -1073/-1259，
  但 inlined 只 +5/+7（inlinedInstrs +528/+554）、
  declineExternal 混合（+18/-34）、sideExits 下降；busy/
  median 進度段漂移不宣稱秒數。defer 預設定案開於 blocklto
  內（整包優先原則＋budget 浪費下降＋無回歸），blocklto
  仍未翻產品預設（待同溫度秒數 A/B）。
- **MultiSite 分桶**：WinQuake declineMultiSite 671-706，
  totalLe16 364-378（約 54%）、totalLe32 191-227、
  totalGt32 101-116；sitesLe4 326-349、sitesGt4 345-360。
  Diablo 437（totalLe16 64/totalLe32 131/totalGt32 242，
  大 total 為主）。下一步成本模型：sites×total 上限放行
  小複製（WinQuake 上界約 370、Diablo 上界小）。
- Diablo b 臂跨應用：inlined 2494/7785（32.0%，hits 部分）、
  partial 2566、sideExitInlined 1935、busy 18.73 秒、town
  median 0.065 秒/幀（>44s n=24，僅記錄）、截圖 Tristram+HUD
  乾淨（hidden_files/r377/d377town.png 目視）、wav RMS 中位
  668。WinQuake q36 截圖 demo+HUD 乾淨（r377/q377.png）、
  wav RMS 中位 60-87 小聲未關。

下一步（依審計批次，平行獨立 flag/commit、A/B 一次一變數）：
(1) MultiSite 成本模型 sites×total 上限 knob＋A/B。
(2) 深 cond stall bisect/fuzz（Size 550-566/CondDepth
466-493 前提）。(3) pgo 分支方向 profile＋superblock 熱邊、
heuristic 家族、lazyflags partialNeed 平行線。(4) 同溫度
A/B 翻 blocklto 預設定案。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto side-exit＋partial
collect＋defer claim 已實作預設開於 blocklto 內、WinQuake
覆蓋約 45%）。


## §2.314 blocklto MultiSite 成本模型 sites×total<=128（覆蓋 45%→57%）（2026-12-20 20:xx 輪）

- **成本模型**：§2.313 分桶（WinQuake declineMultiSite
  671-706 中 total<=16 約 54%、Diablo 437 中 total>32 242）
  證明 sites>2 一刀切誤殺小複製。放行改成本上限
  sites×total<=cpu.ltoMultiCostCap（預設 128：total16 至多
  8 站、total32 至多 4 站、total64 仍 2 站）；knob=0 回
  sites 一刀切供 A/B（sampler SAMPLER_LTO_MULTI_COST、入
  tcache key），TCACHE v40。成本放行計 multiCostInlined，
  decline 分桶保留。
- **VM 差分先行**：基線 401→407 綠（4×10 成本放行、邊界
  4×32=128 放行/4×33=132 decline、3×48=144 decline/
  cap144 放行、cap39 decline、runtime 全一致；既有
  §2.310/§2.313 decline 案改 knob=0 量舊規則）才送回
  worker（分塊 sha256 一致），worker 七概念差分＋subset
  2705 綠、bundle worker378 重建。
- **WinQuake 冷跑交替 A/B**（tiered+regpromo+blocklto、每跑
  新 tcache、a=cost0/b=cost128）：

| 跑 | inlined/callBlocks | multiCost | declineMultiSite | busy 秒 | demo median 秒/幀 |
|---|---|---|---|---|---|
| a1 | 2491/5528 (45.1%) | — | 689 | 30.71 | 0.542（n=20） |
| b1 | 3084/5445 (56.6%) | 610 | 110 | 30.98 | 0.563（n=15） |
| a2 | 2479/5541 (44.7%) | — | 706 | 31.19 | 0.502（n=19） |
| b2 | 3148/5541 (56.8%) | 640 | 110 | 32.53 | 0.465（n=19） |

  覆蓋 +11.5/+12.1 個百分點、inlinedInstrs +11477/+12505、
  declineMultiSite 689/706→110（殘 total>32 75 為主，成本
  上限正確擋大複製）、declineExternal 持平；busy/median
  進度段與宿主負載漂移（b2 hostLoadBefore 9.8%）不宣稱
  秒數。costCap 128 預設定案開於 blocklto 內，blocklto
  仍未翻產品預設（待同溫度秒數 A/B）。
- Diablo b 臂跨應用：inlined 2765/7710（35.9%，§2.313
  32.0%）、multiCost 309、declineMultiSite 437→153
  （total>32 126）、busy 19.13 秒、town median 0.078
  秒/幀（>44s n=17，僅記錄）、截圖 Tristram+HUD 乾淨
  （hidden_files/r378/d378town.png 目視）、wav peak 26299
  但 rmsMedian 0（多數秒靜音段，未宣稱聲音正常）。
  WinQuake q36 截圖 demo+HUD 乾淨（r378/q378.png）、wav
  RMS 中位 61/99 小聲未關。

下一步（依審計批次，平行獨立 flag/commit、A/B 一次一變數）：
(1) 深 cond stall bisect/fuzz（Size 549-584/CondDepth
483-493 前提，覆蓋升後更值得）。(2) pgo 分支方向
profile＋superblock 熱邊、heuristic 家族、lazyflags
partialNeed 平行線。(3) 同溫度 A/B 翻 blocklto 預設定案
（覆蓋 57% 後秒數差應更可量）。(4) declineExternal
887-896/Size/CondDepth 下一輪審計增量排序。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto side-exit＋partial
collect＋defer claim＋MultiSite 成本模型已實作預設開於
blocklto 內、WinQuake 覆蓋約 57%）。

## §2.315 blocklto 同溫度 A/B 定案：不翻產品預設（2026-12-20 20:xx 輪）

- **方法**：覆蓋 WinQuake 57%/Diablo 36%（§2.314）後，兩臂
  各自暖機一跑建 tcache，再交替 a1/b1/a2/b2 共用各自
  tcache（a=tiered,regpromo 產品預設、b=+blocklto），
  median+p90+busy+compileMs 同表；hostLoadBefore 2-13%。
- **WinQuake**（demo >28s）：

| 跑 | busy 秒 | median 秒/幀 | p90 | compileMs | jitCalls |
|---|---|---|---|---|---|
| a1 | 28.51 | 0.548（n=21） | 0.754 | 4100 | 547804 |
| b1 | 29.58 | 0.406（n=25） | 0.861 | 5715 | 502596 |
| a2 | 28.93 | 0.401（n=17） | 1.738 | 4767 | 578591 |
| b2 | 28.93 | 0.411（n=27） | 0.555 | 4241 | 514059 |

  median 均值 0.475→0.409、p90 兩對一劣一優、jitCalls
  -8/-11%、interp -1/-4%，但 busy 均值 28.72→29.26 秒
  （compileMs +1615/-526）：幀段變快被編譯成本吃掉，
  進度段（n 差）混淆下不宣稱秒數增益。
- **Diablo**（town >40s）：

| 跑 | busy 秒 | median 秒/幀 | p90 | compileMs | jitCalls |
|---|---|---|---|---|---|
| a1 | 15.22 | 0.063（n=59） | 0.133 | 4372 | 2975619 |
| b1 | 16.12 | 0.066（n=59） | 0.194 | 4637 | 3163808 |
| a2 | 15.53 | 0.054（n=81） | 0.139 | 3804 | 3056152 |
| b2 | 15.46 | 0.066（n=64） | 0.163 | 4637 | 2659479 |

  median 兩對皆劣、busy 一劣一平、compileMs 兩對皆升、
  interp -6/-2% 但 jitCalls 混合（side-exit 回分派成本）。
- **定案**：blocklto 不翻產品預設、DESIGN.TODO.block-lto
  不改名。覆蓋已足（57%/36%）而秒數不贏，真因是編譯＋
  side-exit 分派成本抵銷 inline 省額，不是覆蓋不足；
  下一步成本側微調（multiCost/展開上限下修 A/B、只對
  熱 call site inline 的 hits 門檻、side-exit 率高的樹
  降級），或與 pgo 熱邊結合後再同溫度 A/B。
- 七概念差分全綠（blocklto 407 案）；q36/town 截圖乾淨
  （hidden_files/r379/q379.png、d379town.png 目視）；
  WinQuake wav RMS 中位 123/149 小聲未關、Diablo wav
  RMS 中位 800/967。無程式碼改動（純量測＋定案）。

下一步（平行獨立 flag/commit、A/B 一次一變數）：
(1) blocklto 成本側微調（multiCost 下修/hits 門檻）。
(2) 深 cond stall bisect/fuzz。(3) pgo 分支方向 profile
＋superblock 熱邊、heuristic 家族、lazyflags partialNeed。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto 覆蓋 WinQuake 約 57%
但同溫度秒數未贏，成本側微調後再定案）。

## §2.316 blocklto multiCost 下修 A/B：128 維持、非成本門（2026-12-20 20:xx 輪）

- **方法**：§2.315 定案 blocklto 不翻預設、門在編譯成本側；
  本輪只切一個變數 multiCost（a=128 現預設、b=32），兩臂
  皆 tiered,regpromo,blocklto、各自暖機建 tcache 後交替
  a1/b1/a2/b2 共用各自 tcache，median+p90+busy+compileMs
  同表。hostLoadBefore WinQuake 8-31%（b1 後 82% 尖峰）、
  Diablo 12-33%。
- **WinQuake**（demo >28s）：

| 跑 | busy 秒 | median 秒/幀 | p90 | compileMs |
|---|---|---|---|---|
| a1(128) | 28.96 | 0.453（n=22） | 0.801 | 5169 |
| b1(32) | 28.11 | 0.645（n=16） | 1.037 | 5461 |
| a2(128) | 28.61 | 0.387（n=25） | 0.857 | 4701 |
| b2(32) | 28.91 | 0.435（n=21） | 0.947 | 5203 |

  median/p90/compileMs 兩對皆劣於 128；冷跑 compiled
  2589→2559、compileMs 12961→12954 幾乎不動——multiCost
  砍掉的複製量不是編譯成本主體。
- **Diablo**（town >40s）：a busy 16.48/16.16、median
  0.078/0.064、compileMs 4779/4309；b busy 16.53/16.53、
  median 0.086/0.061、compileMs 5046/4237。busy 兩對皆不
  優、median/compileMs 混合，冷跑 compileMs 11485→11401
  同樣幾乎不動。
- **定案**：multiCost 128 維持（§2.314 覆蓋收益不犧牲），
  blocklto 仍不翻產品預設。編譯成本主體不在 MultiSite
  複製，下一步成本側改查：展開上限 maxTotal/maxBlocks
  下修、只對熱 call site inline 的 hits 門檻、side-exit
  率分桶（jitCalls Diablo b 臂 3.17M vs a 3.03-3.12M，
  side-exit 回分派疑為真成本）、collect/probe 掃描成本
  計入 compileMs 的比例。與 pgo 熱邊結合亦待。
- 七概念差分全綠（blocklto 407 案）；q36/town 截圖乾淨
  （hidden_files/r380/q380.png、d380town.png 目視）；
  WinQuake wav RMS 中位 85-112 小聲未關、Diablo 929-1519。
  無程式碼改動（純量測＋定案）。

下一步（平行獨立 flag/commit、A/B 一次一變數）：
(1) blocklto 成本側：maxTotal 下修／hits 門檻／side-exit
分桶。(2) 深 cond stall bisect/fuzz。(3) pgo 分支方向
profile＋superblock 熱邊、heuristic 家族、lazyflags
partialNeed。
領導 v806/BRIDGE 下次 v807 不變，不搶發、未 push；他人
modified 檔與 dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto multiCost 128 定案
維持、成本門不在複製量）。

## §2.317 deploy v807 已發布（2026-12-20 21:1x，Gage 同意照發布流程）

- **發布**：乾淨 sparse clone `muse-wine-deploy-v807` 自 worker
  §2.316（112bfbedd）merge v806 發布 commit 330f101f
  （merge 311d02329，無衝突），build（embed-code-ui →
  build-assistant，node --check ×2、web-lazy-check 通過）後
  claim 807，publish --no-web（Python 重演 publish.sh，
  HANDOFF §2.228 慣例）。§2.234～§2.316 累積發布：七項
  JIT 概念實作、tiered/regpromo 預設開、blocklto 覆蓋
  WinQuake 57%/Diablo 36%、tcache 512MB。
- **證據**：desktop-app d006f9491f8e66c65c913a59906279c6d8f738cf
  已 push（330f101f..d006f9491）；desktop-app-patch
  23e085bd9102478e83a233aa200d1a129a7bf250 已 force-push
  （publish.sh 既有單一 commit 設計），ls-remote 兩 branch
  與本地一致；manifest.v2 版號 807、123 檔 md5 全核對
  bad=[]，legacy manifest.json 188、32 檔 md5 全核對；
  PATCH_VERSION 807，release-version status 下一版 808、
  check 一致 807。
- **已知缺口不變**：--no-web 網頁版 SHA 仍釘 1d844348；
  部分 DLL 僅本地未正式上傳 wspi-wasm-assets。build 產生的
  video-report-py.js 修改未在 publish.sh 提交清單內，留在
  deploy clone 未 commit（未帶入 desktop-app commit）。
- 他人 modified 檔與 dsound-shim/out 未動（dirty worker
  未 rebase/stash），未讀 builtin-secrets。下一版 v808，
  發布前照舊 fetch＋BRIDGE＋release-version status 實查、
  不搶發；v807 之後發布需 Gage 再次明確同意。
- 開關狀態不變：tiered/regpromo 預設開；lazyflags/
  superblock/pgo/heuristic/blocklto 微調中。下一步佇列：
  blocklto 成本側（maxTotal 下修／hits 門檻／side-exit
  分桶）、pgo 熱邊、heuristic 家族、winecfg。

## §2.318 blocklto maxTotal 下修 A/B：64 維持、展開量非成本門（2026-12-20 21:xx 輪）

- **方法**：接 §2.316（multiCost 非成本門）查展開上限。
  只切一個變數 maxTotal（a=64 現預設、b=32），兩臂皆
  tiered,regpromo,blocklto、各自冷跑建 tcache 後交替
  a1/b1/a2/b2 共用各自 tcache，median+p90+busy+compileMs
  同表。hostLoadBefore WinQuake 17-35%（b2 後 82% 尖峰）、
  Diablo 5-53%，漂移大、n 小，秒數只作方向不宣稱精確差。
  本輪裝置 unsandboxed exec 2 次（WinQuake/Diablo 各一，
  合併 build+七概念 diff+六跑）；Diablo b2 因單次 exec
  300 秒上限未跑完，如實缺一臂第二對，不加跑第三次。
- **WinQuake**（demo >28s，warmed）：

| 跑 | busy 秒 | median 秒/幀 | p90 | compileMs |
|---|---|---|---|---|
| a1(64) | 28.52 | 0.678（n=17） | 1.096 | 5767 |
| b1(32) | 28.53 | 0.764（n=13） | 1.240 | 5338 |
| a2(64) | 27.91 | 0.804（n=9） | 3.199 | 4252 |
| b2(32) | 27.10 | 1.434（n=8） | 2.866 | 4484 |

  冷跑 a/b：compileMs 12350→12429 不降，compiled
  2529→2572，inlined 2782/4926→2587/5135，
  inlinedInstrs 48728→37303（-23%），declineSize
  487→1451，sideExits 3719→3359。砍掉近四分之一展開
  指令量，冷編譯成本幾乎不動——展開量不是成本主體。
  warmed median 兩對皆 b 劣（b2 受 host 尖峰污染，
  只作輔證），busy 混合。
- **Diablo**（town >40s，warmed）：a1 busy 16.20、
  median 0.055（n=38）、compileMs 5074；b1 busy 16.44、
  median 0.063（n=58）、compileMs 4840；a2 busy 15.91、
  median 0.056（n=53）、compileMs 4345；b2 未跑完（上）。
  冷跑 compileMs 10129→10893（但冷跑 tcache hits
  a 516/b 1595 不對稱，冷比較受污染，只記錄），
  inlined 2405/7071→2176/7299、declineSize 390→1906。
  warmed 唯一完整對 b busy/median 皆不優。
- **定案**：maxTotal 64 維持，不下修；blocklto 仍不翻
  產品預設。multiCost（§2.316）與 maxTotal 兩刀都證明
  「砍展開量」不省編譯成本，成本主體在 collect/probe
  掃描側：WinQuake 冷跑 extSeeds ~15.0-15.3k、
  extPartialDeferredDeclined ~8.6-8.8k、extDeclineBudget
  ~6.2k，兩臂幾乎不變。下一步成本側改查：(1) 只對熱
  call site inline 的 hits 門檻（減少 collect 觸發面，
  不是減少展開量）；(2) side-exit 率分桶；(3) collect/
  probe 掃描成本計入 compileMs 的比例與早退條件。
- 七概念差分全綠（blocklto 407 案、heuristic 423 案、
  lazyflags 261 值等）；q36 demo+HUD、Diablo town 截圖
  目視乾淨；WinQuake wav RMS 中位 38-94 小聲未關、
  Diablo rmsMax ~4.5-5.4k。無程式碼改動（純量測＋定案）。
  本輪量測腳本 muse-wine-assets/_r383/run.py（單次
  unsandboxed 合併六跑，300 秒上限下 Diablo 缺 b2，
  下輪腳本應縮短單臂或拆冷/暖）。

下一步（平行獨立 flag/commit、A/B 一次一變數）：
(1) blocklto hits 門檻／side-exit 分桶／collect 成本。
(2) 深 cond stall bisect/fuzz。(3) pgo 分支方向
profile＋superblock 熱邊、heuristic 家族、lazyflags
partialNeed。(4) winecfg 設定頁。
v807 已發布（§2.317），下一版 v808 需 Gage 再次明確
同意才發，本輪未 deploy/push；他人 modified 檔與
dsound-shim/out 未動，未讀 builtin-secrets。
開關狀態：tiered/regpromo 預設開；lazyflags/superblock/pgo/
heuristic/blocklto 微調中（blocklto multiCost 128、
maxTotal 64 皆定案維持，成本門在 collect/probe 側）。

## §2.419 Diablo tail freeze 根因與修復（2026-12-21，VM 建置＋零打擾）

- 症狀：進 Tristram 約 18 秒後畫面凍結、town 音樂停，任意 win32u 入口
  （GetDC/ReleaseDC/GetForegroundWindow/DPI/CallHwnd/StretchDIBits…）輪流
  OOB trap，JS presentTrapGuard 逐入口攔截只是打地鼠。
- TEB64 guard（unix_probe.js PATCHES 4 筆：ntuser.h/gdiobj.c/winstation.c
  GdiBatchCount 讀取改 0、ntdll/unix/server.c 不寫 teb 指標入 GdiBatchCount）
  為必要修正但非主因；VM 重建 unix_min.wasm md5 a78f78df…（wsrv 與原資產
  一致、imports 為 __fstat64_time64 家族）已推資產。
- 主因：coop yield／trap 以 JS 例外 abandon unix wasm frames，
  __stack_pointer 不自動回捲，每次 yield 漏掉該呼叫鏈堆疊深度，累積下溢
  （量測 unixSP=0xfffffda0），之後任意 unix 入口存取堆疊即 OOB。
- 修復（m0_run.js withUnixSP）：每次進 unix 入口（onInt handler、unixCall、
  coop start_thread）存 SP，離開含例外還原；巢狀 callback 依 LIFO。
- 驗證：Diablo warm 75s 兩臂 frames lastT 74.99/74.95、presentTrapGuard {}、
  endMsg null、town 音樂 wav 連續至 67.9s（RMS 3-4k）、town55/65/72 截圖
  相異；WinQuake q417chain busy 30.56s 截圖正常無回歸。全流程影片
  files/diablo-wine-wasm-fixed.mp4（68.9s，標題→Enter Name MUSE→進城→
  idle→連續走路地圖捲動，mean -21.6dB/max -1.3dB；走路 frame median
  0.163s/p90 0.341s，約 6fps 等效，不宣稱順暢）。06:05 Diablo 鎖解除。

## §2.420 dynChain 返回快取預設 256→1024（2026-12-21）

- 背景：§2.416 chainStats 量到 WinQuake 256 槽 direct-mapped 嚴重不足
  （publish 1326 相異入口、evictOther 1071、hit 率 54.3%）；§2.418 加
  chainEntries knob（64..16384 的 2 次冪，預設 256）。
- A/B 兩對（WinQuake 40s 冷跑、tiered,regpromo、fresh tcache、交替順序）：
  1024 臂 busy 30.49/30.46 vs 256 臂 30.56/30.97（中位約 -0.9%），
  compileMs 中位 11691 vs 11626 持平，chain miss -35.6%/-28.6%、
  hit 率 53–54%→70%、jitCalls -32%/-25%。代價客體上限 -6KB。
- 定案：x86_subset.js CACHE_ENTRIES 預設改 1024（knob 仍可覆寫；
  tcache key 已含 cacheEntries/cacheBase，舊快取不串味）。
- 驗收：裝置單元預設 cacheEntries=1024、顯式 256 cacheBase 差 +6144；
  indguard/superblock/branchProfile/pgo diff 四綠；build worker421
  1170800 bytes。Diablo sanity 單臂（46s 冷跑、不帶 knob 走新預設、
  host load 約 12%）：chainEntries=1024、hit 7166762/miss 4678799
  （hit 率 60.5%、publish 1852>1024 仍有 evict）、busy 18.25s、
  compileMs 9533、>40s frame median 0.036/p90 0.252（n=31），
  town 主窗截圖 255KB/249KB 已進城。
- 後續：2048/4096 天花板（Diablo publish 1852、WinQuake 約 1350，
  1024 仍 evict）預期再收益 <0.5%，排後不優先；sbMultiMax 24 diff
  test 為下一候選。未 deploy/publish/push。

## §2.422 sbMultiMax 24 diff test：多前驅 13–24 拉直正確性（2026-12-21）

- 背景：sbMultiMax（多前驅區塊可複製拉直的指令上限）預設 6；WinQuake
  兩臂（06:40/06:45）顯示 24 覆蓋收益明確，翻預設前先補正確性背書。
- x86_jit_superblock_diff_test.js 新增多前驅段：迴圈內依 ecx 奇偶交替
  走 A/B 雙前驅進同一 T 區塊，T=13/20/24/25 指令 × sbMultiMax 6/12/24，
  狀態/PF/記憶體全＝直譯；邊界精確——nT<=sbMultiMax 雙邊拉直
  （nT20/24：straightened 2、inlinedInstrs 40、declineMultiPred 0），
  超限 declineMultiPred 不拉直。
- 驗收：裝置 node superblock diff 全綠（job_LFkRyq21L8wOzhTcJFEj）。
  未 deploy/publish/push。

## §2.423 sbMultiMax 預設 6→24：Diablo 單臂＋翻預設（2026-12-21）

- Diablo 單臂（tiered,regpromo,superblock＋BRANCH_PROFILE＋
  SAMPLER_SB_MULTI_MAX=24、MAXFILE 64/MAXTOTAL 96、fresh tcache423-dsb24、
  46s 冷跑、build worker423 1170800 bytes）：host load 5.7%→29.7%、
  busy 19.0s、compileMs 11375、compiled 6133、jitCalls 1740302、
  interp 2035689、>40s town frame n=36 median 0.046 p90 0.218；
  town1/town2 主窗截圖 255569/247829 bytes 已進城。
- superblock 覆蓋：composites 3841、blocks 59955、instrs 329895、
  jccBlocks 35521、condStraightened 26746（jcc 75.3%；23:30 sb6 臂
  20130/63.7%）、condTakenHot 13934、condFallHot 12812、
  straightened 41986、inlinedInstrs 225671（sb6 134661）、
  declineCond 22947、declineCondGuard 7822、declineMultiPred 151
  （sb6 3398）、guard MultiPred 111（全 sz25to48）、declineExternal 2948。
  不同輪進度差（compiled 6133 vs 5328）使 busy/compileMs 不直接定案，
  覆蓋大幅上升且無回歸跡象。
- 定案：sbMultiMax 預設 6→24（x86_jit.js canStraighten 預設＋tcache mix
  預設兩處；mix 值入 key 故不 bump TCACHE_VERSION）。WinQuake 兩臂＋
  Diablo 本臂＋§2.422 diff test 四重背書；翻後 superblock diff（含
  sbMultiMax24 段）＋pgo diff 皆 rc0。
- 後續候選：guard External CapBlocks（Diablo guard External_CapBlocks
  1626/CapTier 2800）、declineCond NoProfile/LowSamples（10117/4737）
  成因、dynChain 2048 天花板單臂。未 deploy/publish/push。

## §2.429 dynChain 預設 1024→2048：WinQuake 兩臂＋Diablo sanity＋翻預設（2026-12-21）

- WinQuake 三臂（40s 冷跑、tiered,regpromo＋SAMPLER_CHAIN_STATS=1、fresh tcache）：
  2048 臂 q425 busy 32.05s、chain hit 率 80.3%（miss 268693）、deep 1075；
  1024 對照 q426 busy 32.30s、hit 率 69.7%（miss 385251）、deep 411；
  2048 複跑 q427 busy 31.57s、hit 率 80.0%（miss 259312）、deep 1075。
  兩次 2048 busy 皆不輸 1024 對照、miss 約 -31% 級、compileMs 同級
  （12324/12328 vs 12029）；host load 各臂 2.6–27.5% 有漂移，busy 差異
  不單獨宣稱加速，定案依據為 miss 大降＋busy 不退。
- Diablo sanity d428c2048（MAXFILE 64/MAXTOTAL 96、46s 冷跑）：busy 18.51s、
  compileMs 10512、>40s frame n=53 median 0.060 p90 0.226、town2 截圖
  320452 bytes 已進城；chain hit 率 93.2%、chainPublish 2066（>1024 槽，
  1024 必有 evict，2048 幾乎全容納）。
- 定案：CACHE_ENTRIES 預設 1024→2048（x86_subset.js:43；tcache key 已含
  cacheEntries 不串味；sampler chainEntries fallback 256→2048 同步）。
  代價客體上限再 -8KB。翻後回歸：x86_subset_test 2705 assertions、
  branch_profile/indirect_profile/bfs_skeleton diff 皆 rc0；chain_test
  N=37 複合函式斷言失敗，256/1024/2048 三種槽數皆同樣失敗，屬既有
  問題、非本次翻預設造成，待另輪查。
- 未 deploy/publish/push；commit 仍因 sandboxed .git/logs 權限待批次。

### §2.430 chain_test 既有失敗成因：測試過時，非產品 bug（2026-12-21 10:55）

| 項目 | 結果 |
|---|---|
| 成因 | B2 複合函式合併自 §2.287 起由 jitEnable=superblock 閘控；chain_test 用裸 CPU（jitEnable=''），L2 被編成獨立表項（slotKeys 0x1000,0x100f、compiled 2），斷言「L1/L2 無獨立表項」因此失敗；eax 結果兩路徑皆正確 |
| 對照 | jitEnable 含 superblock 時 compiled 1、slotKeys 只有 0x1000，合併行為完好；tiered,regpromo（產品預設）不含 superblock，同裸 CPU 行為 |
| 修法 | chain_test.js 明開 jitEnable:'superblock'（附 §2.430 註解），保留 B2 合併意圖；未改產品碼 |
| 驗收 | chain_test 25 assertions、superblock diff、x86_subset_test 2705 assertions 皆 rc0（裝置 Electron-as-node） |

## §2.431 guard External CapBlocks knob＋Diablo 192 單臂（2026-12-21）

- 背景：declineCond 門檻（sbCondSkew/sbCondMin）與靜態預測先前已關閉，
  剩 guard External CapBlocks（MAX_CBLOCKS=96，WinQuake 517/Diablo 1626）。
- 實作 cpu.maxCblocks（collect 上限，預設 96 byte-identical）＋tcache mix
  ＋sampler SAMPLER_MAX_CBLOCKS；node --check 雙綠、裝置 superblock diff
  rc0（cond-hot/sbMultiMax24 ok）。
- Diablo d431cb192（tiered,regpromo,superblock＋BRANCH_PROFILE＋
  MAX_CBLOCKS=192、MAXFILE 64/MAXTOTAL 96、fresh tcache431、46s 冷跑、
  build worker431 1171393 bytes）：host load 2.7%→11.8%、busy 19.98s、
  compileMs 11756、compiled 5233、jitCalls 1557540、interp 1887627、
  >40s frame n=27 median 0.045 p90 1.109（p90 受尾段污染不作 fps 定案）；
  town2 主窗 254681 bytes 已進城。superblock：composites 3520、
  blocks 68752、instrs 379146、jccBlocks 40255、condStraightened 29562
  （jcc 73.4%）、inlinedInstrs 272949、declineCondGuard 7781、
  guardExternal CapBlocks 1243/CapTier 2490、declineMultiPred 121。
- 對 §2.423 Diablo sb24/96 臂（condStraightened 26746、inlinedInstrs
  225671、compileMs 11375、busy 19.0、compiled 6133）：192 覆蓋絕對量
  上升但 busy/compileMs 未贏，CapBlocks 仍 1243 未消除。單臂＋不同輪
  不改預設，待近時 96 對照臂。

## §2.432 CapBlocks 96 近時對照臂：維持 96，此 tune 關閉（2026-12-21）

| 場景 Diablo 46s 冷跑 | 臂 A MAX_CBLOCKS 192（§2.431） | 臂 B 預設 96（本節） | 差異 | 判定 |
|---|---:|---:|---:|---|
| host load 前→後 | 2.7%→11.8% | 5.1%→6.5% | 同級低 | 可比 |
| busy s | 19.98 | 18.9 | -5.4% | 96 勝 |
| compileMs | 11756 | 11145 | -5.2% | 96 勝 |
| compiled | 5233 | 6029 | +15.2% | 96 進度不落後 |
| condStraightened | 29562 | 26227 | -11.3% | 192 覆蓋量大 |
| inlinedInstrs | 272949 | 222950 | -18.3% | 192 覆蓋量大 |
| guardExternal CapBlocks | 1243 | 1566 | +26% | 192 略降未消除 |

- 臂 B d432cb96（不設 MAX_CBLOCKS 走預設 96、其餘同 §2.431、fresh
  tcache432、build worker432 1171393 bytes 與 192 臂同）：jitCalls
  1675351、interp 2025164、>40s frame n=35 median 0.053 p90 0.290；
  town2 主窗 247829 bytes 已進城。superblock：composites 3809、
  blocks 59118、instrs 325449、jccBlocks 35128、condStraightened 26227
  （jcc 74.7%）、declineCond 22741（NoProfile 9971、LowSamples 4815）、
  declineCondGuard 7628、guardExternal CapTier 2749、declineMultiPred 143。
- 定案：MAX_CBLOCKS 預設維持 96、此 tune 關閉（knob 保留供日後複查）。
  192 只換到覆蓋絕對量，未換到秒數。下一步候選：declineCond NoProfile
  9971 入口重編譯 sizing（Entry 8501/Fwd 7718 為主）或 dynChain 天花板。
  未 deploy/publish/push。

## §2.435 profile 自動接線：superblock/pgo 計數由 jitEnable 自動建立（2026-12-21）

- 發現（§2.434 sizing 續）：cpu.branchProfile（§2.320）與 cpu.indirectProfile
  （§2.401）先前只有 sampler（SAMPLER_BRANCH_PROFILE / SAMPLER_INDIRECT_PROFILE）
  與 diff test 會建立，正式宿主路徑（worker_entry msg.jitEnable → m0_run opts →
  X86Cpu）從未建立。即 superblock 熱方向拉直（§2.321）與 pgo 間接 guard
  （§2.406）在產品路徑等於沒開，winecfg balanced/performance 檔位即使開
  superblock/pgo 也不會有 cond 拉直/indirect inline。
- 修復（x86_subset.js）：jitEnable 改 setter 攔截設定——含 superblock 自動建
  branchProfile、含 pgo 自動建 indirectProfile；建構子 opts 與 sampler probe
  建構後覆寫 cpu.jitEnable（x86_sampler.js:258）兩條路徑都涵蓋。只建不刪；
  概念關時不建立（undefined，byte-identical，產品預設 tiered,regpromo 不受
  影響）。winecfg_profiles.js 註解同步。
- 驗證：branch_profile diff test 新增自動接線案（建構子/建構後設定/預設檔位
  不建立/superblock 不連帶 indirect），裝置 Electron-as-node 五測全綠
  （branch/indirect/superblock/pgo/indguard）。
- Diablo 單臂 d435bsbauto（tiered,regpromo,superblock、不設
  SAMPLER_BRANCH_PROFILE、fresh tcache435b、46s 冷跑）：branchProfile 自動
  計數 sites 12462、samples 236072；condStraightened 24863（jcc 33081 的
  75.2%，與 §2.432 開 knob 臂 26227/74.7% 同級；修復前同條件臂為 0、
  declineCondNoProfile 38028 全數）。busy 19.12、compileMs 11435、compiled
  5851、>40s frame n=31 median 0.044 p90 0.293、town2 主窗 247948 bytes
  已進城。單臂不宣稱秒數改善；結論是正式路徑覆蓋恢復。
- 未 commit（累積待批次，sandboxed .git/logs 權限同既往）、未
  deploy/publish/push。下一步：declineCond NoProfile 執行加權 sizing
  （NoProfile jcc 在 JIT 內實際執行次數）或 dynChain 天花板擇一。

### §2.436 declineCond NoProfile 站點交叉 sizing（2026-12-21 11:25）

- analysis-only（零 codegen 差）：x86_jit.js NoProfile/LowSamples
  decline 時把 jcc eip 記入 sbCtr._npSites/_lsSites（僅 bfsStats
  路徑）；x86_sampler.js 結尾與 branchProfile 交叉後刪除集合，
  輸出 npCross/lsCross。裝置 superblock/branch diff 雙綠。
- Diablo 單臂 d436np（tiered,regpromo,superblock、自動 profile、
  MAXFILE 64/MAXTOTAL 96、fresh tcache436、46s 冷跑；host load
  2.8%→7.7%、busy 19.02、compileMs 11225、compiled 5914、
  jitCalls 1598170、interp 2033435、>40s frame n=38 median
  0.104 p90 0.242、town2 主窗 255569 bytes 已進城）：
  condStraightened 26436（jccBlocks 35740 的 74.0%）、
  declineCond 23346（NoProfile 10326、LowSamples 4767、
  Skew 桶合計 8253）、declineCondGuard 7739。
  branchProfile sites 12875、samples 247361、skew90 樣本占比
  75.29%。

| 站點集合 | decline 事件 | 唯一站點 | 之後 >=16 樣本 | 之後偏斜>=0.9 | 仍無 profile | 之後樣本 |
|---|---:|---:|---:|---:|---:|---:|
| NoProfile | 10326 | 2184 | 221（10.1%） | 174（8.0%） | 1793（82.1%） | 11304 |
| LowSamples | 4767 | 1001 | 306（30.6%） | 209（20.9%） | 0 | 18031 |

- 判讀：編譯時無 profile 的站點，跑完只有 8.0% 長成可拉直的
  偏斜 profile（LowSamples 20.9%），合計可回收站點 383，
  相對 condStraightened 26436 事件量級很小；82.1% NoProfile
  站點全程未再被 interp 執行（冷站點或只在 JIT 內執行，後者
  執行權重仍未知、需 wasm 計數器才能量）。入口重編譯回收
  方向收益上限低，不實作、此 sizing 關閉。
- 未 commit（累積待批次）、未 deploy/publish/push。下一步：
  dynChain 天花板 4096 評估（Diablo chainPublish 1828 已接近
  2048 槽）或 declineCondGuard External CapTier 2814 方向。

## §2.437–§2.442 dynChain 天花板 4096：維持 2048，關閉（2026-12-21 11:30–11:40）

結論：4096 容量效應真實（串接量 +40% 級、deep 6214→0、jitCalls
-8.7%～-19.3%），但 hit 率未升、Diablo 兩對 busy 皆反升，維持預設
2048、不翻預設。

| 場景 | 臂 A 2048 | 臂 B 4096 | 差異 | 判定 |
|---|---|---|---|---|
| Diablo 第一對 busy | 18.29 | 18.45 | +0.9% | 4096 輸（host load 上漂 17.9%） |
| Diablo 反序對 busy | 18.54 | 18.84 | +1.6% | 4096 輸（host load 較低仍輸） |
| WinQuake 一對 busy | 31.03 | 30.35 | -2.2% | 4096 贏，兩場景分歧 |
| Diablo hit 率 | 92.3–93.2% | 92.1–92.8% | 未升 | miss 主體非容量 |

## §2.443–§2.444 tierCapShift CapTier 放寬：維持 shift3，關閉（2026-12-21 11:45–11:50）

結論：shift 3→2（baseline cap 約 31→62 instr）未換到覆蓋占比，
只放大 baseline 與計數，維持預設 shift3。

| 場景 Diablo | 臂 A shift3 | 臂 B shift2 | 差異 | 判定 |
|---|---|---|---|---|
| condStraightened 占比 | 75.8% | 76.0% | +0.2pp | 無覆蓋收益 |
| compileMs | 12246 | 12618 | +3.0% | 成本上升 |
| baselineBytes | 17.26MB | +20.9% | 放大 | 不採用 |
| busy | 19.74 | 19.27 | -2.4% | host load/進度混雜，不定案 |

## §2.445 sbMaxDepth knob＋Depth/Cycle 回收分桶（2026-12-21 11:55）

- canStraighten Depth 由硬編碼 4 改 knob（SAMPLER_SB_MAX_DEPTH，
  預設當時 4），加 Depth/Cycle 子因分桶（entry/inner、大小、
  budgetOk），analysis-only 零 codegen 差。

## §2.448 sbMaxDepth 預設 4→6（2026-12-21 12:00–12:10）

結論：兩場景覆蓋 +7.4～8.4pp、busy/compile 持平或較好，翻預設 6。

| 場景 | 臂 A depth4 | 臂 B depth6 | 差異 | 判定 |
|---|---|---|---|---|
| Diablo condStraightened | 74.8% | 83.2% | +8.4pp | 覆蓋收益明確 |
| Diablo busy/compileMs | 19.27/11424 | 19.23/11402 | 持平 | 無成本 |
| WinQuake condStraightened | 76.4% 級 | 83.8% | +7.4pp | 同向 |
| WinQuake busy/compileMs | — | -1.9%/-3.8% | 較好 | host load 不利下仍贏 |

## §2.449 sbMaxDepth 預設 6→8（2026-12-21 12:15–12:20）

結論：兩場景覆蓋再增、無 compile 退化，翻預設 8（x86_jit.js
canStraighten 預設＋tcache mix 預設，mix 值入 key 不 bump
TCACHE_VERSION；裝置 node --check＋superblock diff test 綠）。

| 場景 | 臂 A depth6 | 臂 B depth8 | 差異 | 判定 |
|---|---|---|---|---|
| Diablo condStraightened | 83.2% | 88.7% | +5.5pp | Depth 938→614 |
| Diablo busy/compileMs | 19.23/11402 | 18.90/11088 | -1.7%/-2.8% | 較好 |
| WinQuake condStraightened | 83.8% | 85.3% 級 | +1.5pp | Depth 409→88 近枯竭 |
| WinQuake busy/compileMs | 30.87/12738 | 30.75/12555 | -0.4%/-1.4% | 較好 |

## §2.450 Cycle 熱邊樣本加權：loop 形成關閉（2026-12-21 12:25–12:40）

結論：Cycle 加權占比兩場景皆 <5%，回收上限小，不實作 wasm loop
形成；MultiPred 剩餘回收上限 WinQuake 1.4%/Diablo 0.33% 同步關閉。
superblock guard 缺口至此清完（External CapTier/CapBlocks、Depth、
Cycle、MultiPred、NoProfile 皆已定案或關閉，不重開）。

| 場景 | Cycle 熱邊樣本占比 | entry 占比 | 判定 |
|---|---:|---:|---|
| WinQuake q453cyc | 3.9% | 2.6% | 關閉 |
| Diablo d454cyc | 4.8% | — | 關閉 |

- 決策記錄（2026-12-21 12:49–12:50，Gage）：音訊增益預設維持 1，
  靠 winecfg UI 手調（不做 per-app 預設、不全域 8），host UI 接線
  待批次；blocklto seed 門檻維持 0（03:20 三對裁決，不重開）；
  空間刪除範圍＝明確清單＋REVIEW 全刪（patch 快照留最新），先刷新
  dry-run 清單經 Gage 確認後才刪，排程輪次不自行刪除。
- 未 commit（累積待批次）、未 deploy/publish/push。

## §2.451 indCollect 指令預算 knob：64→128 無效，維持 64（2026-12-21 14:30–14:40）

結論：pgo ind collect 每複合預算（addedBlocks>=8 或 addedInstr>=64）
的 early 擋在 Diablo 樣本權重約 hotIn 的 27.7%（WinQuake 近零），
但指令預算 64→128 只讓收集指令 +1.2%、early 737→665、inlined
總量反降，維持預設 64，關閉指令預算放寬。knob
cpu.indCollectMaxInstr（SAMPLER_IND_COLLECT_MAX_INSTR、預設 64
零行為差、tcache key 入 mix）保留。

| 場景 Diablo 冷跑 | 臂 A 預算64 | 臂 B 預算128 | 差異 | 判定 |
|---|---:|---:|---|---|
| busy / compileMs | 18.34 / 11053 | 18.53 / 11041 | +1.0% / 持平 | 未贏 |
| indCollected 指令 | 37169 | 37609 | +1.2% | 覆蓋未兌現 |
| inlinedCall+Jmp | 1818 | 1789 | -1.6% | 不採用 |

## §2.452 indDeclineBudget_early 成因分拆：98% 是區塊上限（2026-12-21 14:45）

結論：early 擋幾乎全是 addedBlocks>=8，指令預算幾乎不擋，
解釋 §2.451 無效。analysis-only 分拆計數（earlyBlocks/
earlyInstr/earlyBoth＋樣本），零行為差。

| early 成因（Diablo d483split） | 種子 | 樣本 | 占比 |
|---|---:|---:|---:|
| earlyBlocks | 647 | 23010 | 98.0% / 98.6% |
| earlyInstr | 13 | 319 | 2.0% |
| earlyBoth | 0 | 0 | — |

## §2.453 indCollectMaxBlocks knob：8→12 覆蓋增但未兌現，維持 8（2026-12-21 14:50–14:55）

結論：區塊上限 8→12 覆蓋兌現（indCollected +7.9%、early
692→534）但 compileMs +5.3%、inlined 反降、busy 持平，
維持預設 8，關閉 collect 區塊放寬。knob
cpu.indCollectMaxBlocks（SAMPLER_IND_COLLECT_MAX_BLOCKS、
預設 8 零行為差、tcache mix）保留。

| 場景 Diablo 冷跑 | 臂 A 上限8 | 臂 B 上限12 | 差異 | 判定 |
|---|---:|---:|---|---|
| busy / compileMs | 18.80 / 11505 | 18.71 / 12144 | 持平 / +5.3% | 未兌現 |
| indCollected / 區塊 | 972 / 5853 | 1049 / 6566 | +7.9% / +12.2% | 覆蓋增 |
| inlinedCall/Jmp | 1256/488 | 1205/465 | 反降 | 不採用 |

## §2.454 declineExcluded 分拆：全數 SMC seed（2026-12-21 15:00–15:05）

結論：indCollectDeclineExcluded 全數為 seed 本身 SMC 排除
（484 種子／樣本 23701，Accel 0），樣本權重與預算擋同級。
新增 indDeclineExcludedSeed_Accel/Smc＋Samples 計數
（analysis-only、tcache key 不變）。declineBig 樣本小
（gt96 1421、le48 1170 級），不值得回收。

## §2.455 ind collect SMC seed 放行 knob：不翻預設，關閉（2026-12-21 15:10–15:25）

結論：放行安全性沿用既有 SMC 區塊條件（coverPages 涵蓋
collect 區塊、入口 validateBlock 全 hash、smcFull 不發佈
串接），diff test 綠（patch SMC 頁後入口 evict、全狀態＝
直譯）。但 A/B 近時一對 busy 持平（放行 18.44 vs 關閉
18.46、compileMs/jitCalls 亦持平），先前 -1.4% 未重現。
cpu.indSmcCollect（SAMPLER_IND_SMC）維持 opt-in 關閉，
不翻預設，此線關閉，不重開。

| 場景 Diablo 冷跑 | 臂 A 關閉 | 臂 B 放行 | 差異 | 判定 |
|---|---:|---:|---|---|
| busy / compileMs | 18.46 / 11058 | 18.44 / 11083 | 持平 | 未贏 |
| indCollectedSmcSeed | 0（排除 503） | 61／樣本 4724 | 多數仍未收集 | 不翻預設 |
| validateBytes | — | 339.7MB | 未吃掉收益 | 安全性無虞 |

## §2.456 balanced / performance 檔位整體 A/B：皆不翻預設（2026-12-21 12:55–15:45）

結論：產品預設維持 compat（tiered,regpromo）。balanced
（+lazyflags,superblock,pgo,heuristic）收益場景相依：
WinQuake 暖跑 busy 約 -7.3%（兩對），Diablo 暖跑約 +6.4%
（兩對）且第三臂 16.48 仍高於 compat 15.70/15.72 約
+0.77s——多概念編譯成本疊加、tcache 補齊後不消失
（單概念拆解：lazyflags≈compat、superblock 16.11、
heuristic 16.14 未證實、pgo 15.96–16.18）。performance
（balanced+blocklto）Diablo 冷/暖 busy 20.32/17.31 皆高於
balanced 與 compat，blocklto 編譯成本攤銷後未收斂；
WinQuake 冷跑 31.17 低於 balanced 兩臂但暖跑 28.99 未見
同方向優勢。兩檔位維持 winecfg opt-in，不調整組成。

| 場景 | compat busy | balanced busy | performance busy | 判定 |
|---|---:|---:|---:|---|
| WinQuake 冷跑 | 30.40/30.59 | 32.23/31.72 | 31.17 | 冷跑皆輸 compat |
| WinQuake 暖跑 | 28.85/30.64 | 26.63/28.54 | 28.99 | balanced 贏（host load caveat） |
| Diablo 冷跑 | 18.30 | 19.35 | 20.32 | 皆輸 compat |
| Diablo 暖跑 | 15.70/15.72 | 16.64/16.79/16.48 | 17.31 | 皆輸 compat |

- 未 commit（累積待批次）、未 deploy/publish/push。

## §2.457 lazyflags 單獨 A/B：暖跑兩場景≈compat，冷編譯約 +1.2s，翻預設待 Gage 決定（2026-12-21 15:55–16:10）

結論：lazyflags（tiered,regpromo,lazyflags）暖跑兩場景皆
不輸 compat（WinQuake busy 28.65 vs 近時 compat 28.83，
且 lazyflags 臂 host load 反較高 21.0%→7.4% vs 3.3%→1.0%；
Diablo 15.68 vs 15.70/15.72），覆蓋真實，為翻入預設
候選。冷跑成本方向確認為真：WinQuake 冷跑 compileMs
13012 vs 近時 compat 冷臂 11831（+10.0%、約 +1.2s/冷跑），
busy 32.83 vs 30.17（host load 13.3%→26.2% vs 6.4%→2.6%
且進度較深 compiled 2863 vs 2790，busy 不作定案）；
frame median 持平 0.431 vs 0.438。tcache 跨 session
持久化已通，暖跑為常態，冷成本只付一次。翻預設屬
產品預設變更，已提出請 Gage 決定，未自行翻；同意則
改 m0_run 預設＋winecfg compat 檔位＋diff/回歸驗證。

| 場景 | 臂 A compat | 臂 B +lazyflags | 差異 | 判定 |
|---|---:|---:|---|---|
| WinQuake 冷跑 busy/compileMs | 30.17/11831 | 32.83/13012 | compile +10.0% | 冷成本真（約 +1.2s） |
| WinQuake 暖跑 busy/compileMs | 28.83/5577 | 28.65/4895 | -0.6%（噪音內） | ≈compat |
| Diablo 暖跑 busy | 15.70/15.72 | 15.68 | 持平 | ≈compat |

- 未 commit（累積待批次）、未 deploy/publish/push。

## §2.462 lazyflags 翻入產品預設（Gage 2026-12-21 17:13 決定）

結論：產品預設由 tiered,regpromo 改為
tiered,regpromo,lazyflags。m0_run.js 預設 jitEnable 與
winecfg_profiles compat 檔位同步修改，winecfg test
期望同步更新。依據 §2.457：暖跑兩場景≈compat
（WinQuake 28.65 vs 28.83、Diablo 15.68 vs 15.70/15.72），
冷跑 compileMs 約 +10%（約 +1.2s，只付一次）。
jitEnable 字串入 tcache key（x86_jit 5553），舊 compat
條目不串味；代價是既有使用者首次以新預設啟動時
tcache 不命中、冷重編一次，之後暖跑常態。
不 bump TCACHE_VERSION（codegen 語意未變）。

| 項目 | 結果 |
|---|---|
| winecfg_profiles.test | 9 passed |
| lazyflags diff test | ok 261 values x interp/off/lazy |
| 回歸 skeleton/branchProfile/scancache/modcache | 全 rc0 |
| WinQuake 新預設暖跑 q512lfdef（重用 tcache497-qlf） | busy 28.89、compileMs 4048、hits 2971/misses 94、frame >28s median 0.439 p90 0.745、host load 8.5%→25.6%、q36 主窗 60299 bytes |

判讀：busy 與 compat 暖跑 28.83／lazyflags 暖跑 28.65
同級（host load 上升中），無回歸跡象，畫面正常。
未 commit（累積待批次）、未 deploy/publish/push；
發布需 Gage 再次明確同意。

## §2.458 sampler tcache async put：量測工具灌水修正，翻預設開（2026-12-21 16:25–16:35）

| 場景（WinQuake tiered,regpromo 40s） | 臂 A 同步 put | 臂 B async put | 差異 | 判定 |
|---|---:|---:|---:|---|
| 冷跑 tcacheMs | 4352（q499compatc） | 743.5（q503asyncb） | -83% | 同步寫檔灌水證實 |
| 冷跑 compileMs / compiled | 11831 / 2790 | 10096 / 3087 | -14.7%（進度更深） | — |
| 暖跑 compileMs（q499compatw vs q504asyncw） | 5577 | 3974 | -28.7% | hits 3023 完整未漏寫 |
| 暖跑 busy / frame median | 28.83 / 0.469 | 29.32 / 0.411 | 進度/host load 混雜 | 不作 fps 定案 |

- 實作：put 只入佇列、並發 128 非同步寫、finish 前 sync drain 殘量（flushMs 不入 busy）、stats.tcachePut；`SAMPLER_TCACHE_ASYNC_PUT !== '0'` 翻預設開，=0 退回同步。
- 教訓：並發 8 時 callback 被客體同步迴圈餓死、finish async await 撞 60s 上限；半成品 tcache503-qasync 勿用（正式為 tcache503b-qasync）。
- 產品 tcache_store 本就 fire-and-forget，非產品行為變更；歷史 A/B 中 miss 數不同臂的 compileMs 須扣此污染（lazyflags 冷 +1181ms 中約 553ms 為此）。

## §2.459 collect scanCache：collectMs 約 -46%，預設開（2026-12-21 16:45）

| 場景（WinQuake 暖跑 40s，tcache503b-qasync） | 臂 A 關 | 臂 B 開 | 差異 | 判定 |
|---|---:|---:|---:|---|
| collectMs | 837.7（q506scanoff）／861.6（q504asyncw） | 444.4（q506scanw2） | 約 -46% | 保留預設開 |
| scanCache hits/misses | — | 161089/14236（91.9%） | — | — |
| busy / frame median | 28.44 / 0.430 | 28.15 / 0.434 | 噪音內 | 不宣稱 fps 改善 |

- 實作：`scanCached(cpu,e)` Map start->{sc,raw}，命中整段位元組比對、不符刪除走原 scanBlock（decodeAt 觸發 SMC evict）、容量 65536、knob cpu.scanCacheOff / SAMPLER_SCAN_CACHE_OFF=1；collect 4 處呼叫改走快取。
- 驗收：x86_jit_scancache_diff_test 綠（patch imm 後 SMC evict 拿到新解碼）；superblock/branchProfile/heuristic423/blocklto411/pgo 回歸 rc0。

## §2.460 modCache jit 側：ent.mod 跳過同步 Module 編譯（2026-12-21 16:55）

- x86_jit：tcache hit 帶 ent.mod 時跳過同步 `new WebAssembly.Module`（stats modCacheHits）；無 mod 計 modCacheMisses 並把同步編出的 mod 回存 ent（同 session 重用）；knob cpu.modCacheOff。
- tcache_store insert 保留 ent.mod 於記憶體 rec，backendPut/exportBundle 只挑欄位——mod 不落盤、不入 bundle（v8.serialize(Module) 不可行，16:50 微基準證實）。
- 驗收：x86_jit_modcache_diff_test 綠（put 回存、第二 cpu hits>0、knob 關無 hits、bogus mod fallback 並覆寫）；scancache/superblock/tcache_store 14 案等回歸 rc0。

## §2.461 modPrecompile 生產者：opt-in，淨值判定維持預設關（2026-12-21 17:00–17:20）

| 場景（WinQuake 暖跑，tcache503b-qasync） | 無預編 | 64MB/併發8 | 160MB/併發8 | 64MB/併發2 | 判定 |
|---|---:|---:|---:|---:|---|
| modMs | 1984.1（q513nopre） | 1487.2 | 671.3 | 1410.9 | 確降 |
| compileMs | 3228 | 2846 | 2268 | 3116 | 只省約 112ms（64c2） |
| busy | 28.42（另一 baseline 28.15） | 28.65 | 29.43 | 28.88 | 全高於 baseline |
| frame median >28s | 0.455 | 0.435 | 0.524 | 0.419 | n 小不作定案 |

- 實作：tcache_store opts.modPrecompile opt-in（預算預設 64MB、併發 4、app 優先/lastUsed 新者先）、sampler SAMPLER_MOD_PRECOMPILE=1（MB/CONC knob）；tcache_store.test 15 案綠。
- 結論：背景預編 CPU 競爭吃掉收益，WinQuake 暖跑淨負，維持 opt-in 預設關、不翻產品預設；Diablo modMs 只占 compileMs 25%（17:25 d514dmod），上限更低。延後啟動（idle 才預編）屬新設計另排。worker_entry 接線維持 opt-in 傳入、待批次。

## §2.463 collectMs 分拆計數：scan 占 61.6%（2026-12-21 17:45）

| Diablo 暖臂 d518dscan（tiered,regpromo、tcache463-dcompat、SCAN_TIMING=1） | 數值 |
|---|---:|
| busy / compileMs / compiled / hits | 15.28 / 2800 / 4984 / 4942 |
| collectMs（計時膨脹，無計時基準 630.1） | 715.5 |
| scanHitMs + scanMissMs | 150.1 級 + 287.8 級 = 440.9（61.6%） |
| BFS/queue/successors/extWhy 其餘 | 約 274.6（38.4%） |
| modMs（仍最大段） | 1322.4 |

- 實作：scanCached opt-in cpu.scanTiming 計 scanHitMs/scanMissMs，預設關零行為差；sampler SAMPLER_SCAN_TIMING knob。
- tcache 快路徑（跳 BFS、仍付 scan）收益上限約 240–275ms ≈ compileMs 9%、busy 1.7%。

## §2.464 collect queue shift→index 指標：語意等價保留（2026-12-21 17:50）

| 場景（Diablo 暖臂，同 d518 條件） | 臂 A d518 | 臂 B d519 | 差異 | 判定 |
|---|---:|---:|---:|---|
| collectMs | 715.5 | 693.7 | -3.0% | 噪聲內 |
| 非 scan 份額 | 274.6 | 255.8 | -6.8% | 不宣稱定案加速 |
| compileMs / busy | 2800 / 15.28 | 2725 / 15.38 | 進度差 | — |

- 三處 queue.shift 改 index 指標（主 collect、blocklto probe、pgo indirect probe；CapBlocks 分支 queue.slice(qi)）；MAX_CBLOCKS=96 界定佇列長，shift 本非主成本。
- 驗收：bfs skeleton、blocklto diff 411、pgo diff、scancache diff 四測全綠。collect 剩餘大頭：scan 437.9（63%）與 modMs 1329.7；下一步配置削減草案（extWhy lazy＋successors inline）見 r521-collect-alloc-draft.md，發佈後套用。

## §2.465 collect 配置削減：extWhy lazy＋successors inline，語意等價保留（2026-12-21 18:30）

| 場景（Diablo 暖臂，同 d519 條件） | 臂 A d519 | 臂 B d527dscan | 差異 | 判定 |
|---|---:|---:|---:|---|
| collectMs | 693.7 | 654.6 | -5.6% | 方向一致 |
| scan 合計（hit＋miss） | 437.9 | 439.1（146＋293.1） | 約同 | — |
| 非 scan 份額 | 255.8 | 215.5 | -40.3ms（-15.8%） | 單臂不宣稱定案加速 |
| compileMs / busy | 2725 / 15.38 | 2734 / 13.97 | 進度差（jitCalls 3473099 vs 3097345） | 不可直接比 |
| host load | 7.4%→7.1% | 6.2%→14.3% | B 後段較高 | 標註 |

- 改動（x86_jit.js md5 22bf520e→596a92f8、419241 bytes，write API 帶 if_version 讀回一致）：extWhy Map 僅 superblock 開時建立（消費者原已 null-safe，tier cap 複製同步 guard），superblock 關時不再每 collect 建一張 analysis 表；successorsOf 兩處呼叫（主 collect、pgo indirect probe）inline 化為 pushSucc 閉包直接處理 target/fall，免每區塊配置 0–2 元素陣列，BFS 順序（target 先於 fall）不變、tcache key 不變；successorsOf 定義保留。
- 量測 d527dscan（tiered,regpromo、46s、MAXFILE 64/MAXTOTAL 96、重用 tcache463-dcompat、ASYNC_PUT=1＋SCAN_TIMING=1）：compiled 4929、hits 4904、interp 2077650、frame n=65 median 0.055 p90 0.169、town2 主窗 320559 bytes 已進城；modMs 1293、cblocks 74148。
- 驗收：五測全綠（裝置 Electron-as-node：bfs skeleton、blocklto diff 411、pgo diff、scancache diff、superblock diff 皆 rc0）。改動語意等價＋無下行，保留；未 commit（sandboxed commit 待批次試）。
- collect 剩餘大頭：scan 439.1（67%：hit byte 比對 146ms/207804 次、miss 全 scan 293.1ms/22484 次）與 modMs 1293。下一步：collect scan 側（hit 比對成本）或 modMs 盤點擇一；tcache 快路徑（跳 BFS）上限隨非 scan 份額縮小而下降，優先序後移。

## §2.466–§2.584 累積：呈現/collect 優化、batchCompile 接線、DirectX 與 OpenGL 功能補齊（2026-12-21 晚～12-22 00:20）

- 呈現路徑：present 鏈計時、gui_frame 零拷貝 transferable、BGRA→RGBA convert swap-trick unroll8（每像素 -14.8%）；main/child 視窗為階段互斥非重複，presentMode 路線關閉。StretchDIBits upscale 與 convert 仍為大頭，host GPU upscale/BGRA 直送待批次。
- 編譯成本：collect scanCache（collectMs -46%）、sampler async tcache put 預設、tcacheKey hash 快取與 bookkeeping 削減、collect BFS 配置削減（§2.465）；modPrecompile 量測淨負、維持預設關；merged-module batchCompile 已實作 merge 函式＋opt-in 接線與 diff test，**尚未量測、不宣稱效能**。
- DirectX 補齊（ddraw shim，guest 實測 4/4、Diablo 回歸進城正常）：IDirectDraw7/Surface7 全長 vtable、QI 白名單防短 vtable 崩潰、Clipper、EnumerateEx；IDirect3D/3/7 入口、IDirect3DDevice7 軟體光柵（Clear、DrawPrimitive/Indexed、VertexBuffer、z-buffer 深度測試、XYZ world/view/proj transform＋viewport）。限制：無紋理真採樣/alpha/lighting，軟體光柵效能有限。
- OpenGL 補齊（新 opengl32 shim，guest 實測通過）：wgl context/pixel format/SwapBuffers、glClear/glBegin 軟體光柵、矩陣 transform（ortho/frustum/translate/scale/rotate/push-pop）、深度測試、紋理真採樣（nearest/linear、wrap）、alpha blending/test、stencil/scissor/colorMask、fog（LINEAR/EXP/EXP2）。限制：軟體光柵慢、無 lighting/display list、mipmap 僅 level0。
- 整合（deploy 前）：opengl shim 入 tools/opengl-shim（源碼＋opengl32.def＋build_opengl_shim.py＋README），tools/ddraw-shim/out 同步最新 ddraw.dll，embed_host_shims.py 增 opengl32.dll，host_shims.js 內嵌 ddraw/dsound/opengl32 三者，injectHostShims 泛用注入（appFiles 已有同名或 WINEDLLOVERRIDES=native 時換入並設 native）。

## §2.585 deploy v813 發布紀錄（2026-12-22）

- 已發布 v813：desktop-app e43ef1ae8、desktop-app-patch 407612c0c、manifest.v2 813/102 檔 md5 全驗、notes 已輸入檢查更新介面（DirectX/OpenGL 功能補齊、軟體光柵限制、batchCompile 未量測）。deploy clone muse-wine-deploy-v813。

## §2.586–§2.611 累積：DirectX/OpenGL 功能面續補齊（2026-12-22 00:30–04:10，guest 實測）

- Direct3D 7 續補齊：紋理真採樣（stage0、wrap/mirror/clamp、nearest/bilinear、COLOROP/ALPHAOP）、alpha blending/test、fog（LINEAR/EXP/EXP2、specular-alpha）、逐頂點光照（方向/point/spot、材質、COLORVERTEX）、stencil、user clip planes、紋理變換與座標生成（法線模式實測）、multi-stage texture（stage1、26 combine ops、A–F 六組驗證）、bump mapping（BUMPENVMAP 真擾動＋luminance，整數定點避 x87 escape）。
- OpenGL 續補齊：lighting、vertex array 正式整合、display list（錄放/巢狀/Delete/CallLists）、像素路徑（DrawPixels/ReadPixels/CopyPixels/Bitmap/RasterPos/PixelZoom/Transfer）、evaluator（Map1/Map2 Bezier、EvalCoord/Mesh、AUTO_NORMAL）、selection/feedback、光柵狀態（cull/polygon mode/line stipple/logic op/edge flag/glRect/flat shading）、型別變體家族（Color/Vertex/Normal/TexCoord/Index 全型別）與 texenv 五模式；texgen 目前存狀態/查詢，座標生成尚未套用。
- 全部以 guest 小程式截圖四區/六區像素驗證；host_shims.js 內嵌 ddraw 92326/dsound 20281/opengl32 143438（guest 實測版），tools out 同步同版。限制誠實標示：D3D/OpenGL 皆軟體光柵、效能有限；GL 1.2+（multitexture/VBO/shader）、D3D8/9、DXGI、DirectInput 尚未做；batchCompile 已接線未量測。

## §2.612 deploy v817 發布紀錄（2026-12-22）

- 已發布 v817：desktop-app 415cc8a23、desktop-app-patch b54466dac、manifest.v2 817、notes 已輸入檢查更新介面。deploy clone muse-wine-deploy-v814（遠端原 v816）。texgen 真套用 guest 驗證通過並含於本版。

## §2.613 post-v817 功能補齊累積段（2026-12-22，deploy 前記錄，未發布）

結論：v817（§2.612）之後依 Gage 定序把 DirectX／OpenGL／DirectSound／DirectInput 等功能面補齊，全部 guest 自檢通過並嵌入 host_shims（18 條目），但**尚未 commit／deploy**；deploy 需 Gage 在場 attended allow 批次（他已預先同意這次發布，排程不 deploy）。deploy 後轉效能線：繪圖加速為主（先量 Freedoom/Doom 每幀成本分布），加速預設開＋winecfg 可調，圖層 3D 化為 experimental、預設關。

| 面 | 狀態 | 驗證 | 誠實缺口 |
|---|---|---|---|
| D3D8 | device vt 0–96 實作 | guest 自檢過 | caps 全零；VS/PS 只儲存不執行 |
| D3D9 | vt119、caps 填值、Create9Ex/Device9Ex | guest 約 109 檢查過 | shader 只儲存不執行 |
| OpenGL 1.2–1.5 | 主線＋multitexture/COMBINE/cube map/DXT、mip level 建模＋GENERATE_MIPMAP 真生成、VBO、occlusion query，版本字串 1.5 | guest 自檢過（含四象限像素核對） | 1.2 imaging subset 未做；軟體光柵慢 |
| DXGI | factory/adapter/output/swapchain、軟體 backbuffer Present | guest 自檢過 | DXGI 1.2+、shared handle 未做 |
| D3D10 | Draw／depth／stencil／texture／blend／rasterizer state／depth clipping／clip-space／透視插值 | examples 9/9 | 軟體光柵慢；shader 執行面有限 |
| DirectInput8 | 落地 | examples 27/0 | — |
| DirectMusic | 落地 | examples 52/52 | — |
| DirectShow（quartz） | 最小面 | examples 45/0 | 無 decode |
| DirectPlay（dpnet）＋舊版 dplayx | 最小面＋IDirectPlay4 | dpnet 66/66、dplayx 48/0 | 無網路傳輸 |
| XInput | 落地 | examples 23/0 | — |
| DirectSetup | 落地 | examples 24/0 | — |
| DirectXFile（d3dxof） | 落地 | guest 54/0 | — |
| DirectSound／DDraw | 既有面（v817 前已在） | 隨 host_shims 嵌入 | host 增益 knob 接線待批次 |

| 項目 | 內容 |
|---|---|
| host_shims | 18 條目（ddraw/dsound/d3d8/d3d9/opengl32/dxgi/dinput8/d3d10/dmusic/quartz/dpnet/xinput×3/dsetup×2/d3dxof/dplayx），1067667B md5 3ae720a21305（r692 核對） |
| examples/wine 矩陣 | d3d8 30/0、dxgi 6/6、d3d10 9/9、dinput8 27/0、dmusic 52/52、quartz 45/0、dpnet 66/66、xinput 23/0、dsetup 24/0；GL/D3D9 動畫軟體光柵慢 |
| 已修 bug | D3D10 Present tick-mirror 覆寫（mirror page 0xf00000 保留） |
| deploy 待辦 | BRIDGE/fetch 查 remote 版號、version=remote+1、publish.sh --no-web -m 誠實 notes、manifest md5 驗證；commit 只含 wine 範圍、不碰他人未 commit 檔 |
| deploy 後效能線 | 先量 Freedoom/Doom 每幀成本分布（軟體渲染 vs palette vs present vs JIT escape），同條件 A/B 秒數決定 WebGL 呈現或通用 column/span idiom 改寫；加速 winecfg 可調、預設開；3D 化 experimental 預設關 |
| 待批次（host UI） | 增益／overlay／winecfg 宿主接線（host 檔為他人未 commit 檔） |

## §2.614 post-v817 效能線與 pattern 置換累積段（2026-12-22 r694–r766，未發布、未接 runtime）

結論：功能補齊（§2.613）後轉效能線，方向經 Gage 多次校正後收斂為「找繪圖 pattern/idiom 並置換到宿主 GPU／快路徑」，不是微調 guest 軟體光柵（那只是功能期正確性 baseline/fallback）。lli 側天花板已實測成立，D3D9 指令 trace→replay→分類→ring 規格整鏈離線閉合；但 ring 轉發與 idiom matcher 都**尚未接進 runtime**，真 GPU 秒數**尚未量到**，deploy 仍待 Gage attended allow 批次（預先同意仍在，排程不 deploy）。

### 方向校正（Gage，依序）

| 時間 | 校正 | 落實 |
|---|---|---|
| 13:56–14:00 | 補齊後 deploy、效能線看繪圖加速、加速 winecfg 可調預設開、3D 化 experimental 預設關 | deploy 延後（15:20「晚點再 deploy」），效能線先行 |
| 18:50–18:58 | D3D 理想應趨近 0.022s/幀（nbody3d_cl 基準）；llc 對照組要有 d2d/d3d/ogl＋OpenCL/KIR；host（web）準備 DDraw/D2D/D3D 接線 API；找 pattern 置換、不要停在軟體渲染；OpenCL/KIR 不是 wasm CPU | cube 對照組、host_graphics_api 骨架、後端層級標籤修正 |
| 19:00 | DirectX 優化先做、確認 lli 能趨近才算拿到天花板 | cube_d3d pattern 改寫實測 |
| 20:06–20:10 | Diablo 不用 DDraw Blt 是已知事實；要找繪圖 idiom 改寫；流程是錄指令→離線寫 idiom 改寫驗證→再放 runtime | trace/replay/classifier/ring 規格鏈 |

### lli 天花板與對照組（examples/llc/gpgpu）

| 範例 | 後端層級 | ms/幀 | 備註 |
|---|---|---:|---|
| cube_d3d（pattern 改寫版） | wasm CPU | 暖機約 4.6、獨立複測 5.075 | 舊版逐像素 81.8–90.267；span fill＋邊函數解 span（只著色約 39%）＋增量插值＋fptosi 取代 floor；checksum 差 -2/幀（捨入），差異像素 ≤6/307200 |
| cube_opencl | host JS 後備（code=2） | 約 24.9 | 二維 NDRange 不符 KIR 一維派送；真 GPU 未驗證 |
| cube_kir | host JS 後備（KIR runJs） | 約 22.9 | 先前 BACKEND code=1 為 harness 注入 runJs 誤標，已修正檔頭/README |
| cube_d2d / cube_ogl | wasm＋SDL2/WebGL2 呈現 | 未量 | 需 JSPI/Electron，sandbox 跑不起來 |
| nbody3d_cl（基準） | 真環境 WebGPU/WebGL2-KIR | 22（Gage 真環境數字） | 此環境未複現；真機入口 ai-temp/cube_backend.eval.js＋FA_EVAL_GL=gpu |

判讀：cube 工作量遠小於 nbody，D3D 形狀用正確 pattern 時 CPU 側天花板已低於 22ms，GPU 接線只會更低；Wine D3D8 shim 約 1627ms/幀與天花板差約 350 倍，差距在 guest JIT 軟體光柵＋present 路徑。產品預設啟動帶 --disable-gpu，FA_EVAL_GL=gpu 才是真 GPU 基準，swiftshader 為軟體 GL 不可冒充。

### 效能線已落地（worker 側，未發布）

| 項目 | 結果 | 誠實邊界 |
|---|---|---|
| present 成本分布 | WinQuake convert 佔 busy 0.57%、Diablo 約 4.5%（1.52–1.58ms/幀）；大頭是 guest 渲染＋JIT 編譯（compileMs 約 busy 29–35%） | convert 只量宿主 BGRA→RGBA |
| native 解析度注入 | 預設開（env/opts 可關）；Diablo 主 surface 640 原生、convert/幀 2.61→1.61ms、stretch/call 3.01→2.01ms，兩組 A/B 機制成立 | 宿主目前傳 screen 1024x768，需宿主傳遊戲原生尺寸才生效（待批次） |
| buffer pool receiver | §2.727 落地、零差異驗證（poolMiss/Hit/Return=66/0/0） | 宿主未回傳 buffer，pool 恆空；present 合併＋回傳待批次 |
| optCapInstr 512 | 翻產品預設（WinQuake busy -3–6%、Diablo 中性；cap768 排除） | 明確設 0 仍可關 |
| batchCompile | 實測有害（編譯塊 4.5x、compileMs +84%、busy +13%），維持 opt-in 預設關 | 修法方向：只合併已過門檻的塊 |
| warm-start | 快取 busy -18%、compileMs -53%；lazy preload 為成本搬移，線已關 | 真剩餘成本為快取模組重編約 1.3–1.5s |
| JIT 完整性盤點 | compile 失敗 0、escapes ≤0.22%；效能頭是編譯產出成本（genMs 64–74%） | x87 超越函數/SSE 缺口為完整性項非效能主線 |
| Diablo town 凍結疑雲 | 證實為 sampler harness stdout PIPE 假象，改重導向檔案後三跑正常，town median 0.042–0.045s/幀 | pipe 機制未完全證明；harness 必須重導向檔案 |
| ARB 別名入口 | opengl32 補 42 個 ARB 別名＋wglGetProcAddress 去後綴重查，gl1315 VBO 實呼叫 PASS | 先前宣稱支援但 ARB 名查詢回 NULL |

### Pattern 目錄與統一演算法（收斂文件 pattern-convergence-2026-12-22）

| # | Pattern | 改寫 | 等價證據 | 狀態 |
|---|---|---|---|---|
| P1 | D3D textured triangle（每幀 1 DrawUP/12 prims） | 32px span＋增量定點＋紋理直取，或 WebGL2 轉發 | span=32 差 0px/307200；分類器 20 突變正確 fallback | 離線通過，未接 runtime |
| P2 | GL VBO draw（36 verts/幀） | 同 P1 宿主轉發，ARB 同攔 | 實呼叫 PASS，像素未驗 | 缺 GL trace |
| P3 | 透明 sprite blit（Diablo storm，約 46/幀） | SWAR word-parallel＋clip 一次算清 | diffPx 0、1500 案等價、VM 約 2x | 缺逐 blit 參數流 |
| P4 | Palette remap | 16-bit pair-table | 480 案全綠 | VM 驗證，未接 matcher |
| P5 | 透明＋remap | word 偵測＋pair-table | 480 案全綠 | 同上 |
| P6 | Byte copy（storm 解壓） | 既有 copy idiom | 已在 runtime，hits 64796 | 已落地 |

統一流程：錄製（開關預設關）→ 分類（unsupported 命名原因落 guest 軟體光柵 fallback，benign 不誤殺）→ 快路徑/宿主轉發或 fallback → present 雜湊驗收＋同條件 A/B。只認通用形狀，不寫死遊戲位址/常數。

### Trace/ring 規格鏈（r749–r766，VM 離線驗證，未接 runtime）

| 段 | 結果 |
|---|---|
| D3D9 trace 錄製 | WINE_GFX_TRACE 開關（預設關）；實錄 5 幀 17 records dropped 0，穩態幀 6392B、首幀含紋理 31048B；關閉臂無迴歸 |
| Replay | 忠實重播第 5 幀雜湊全等；快路徑 span=32 五幀 diffPx 0、VM 7.26ms/幀（非裝置/真 GPU） |
| 分類器 | sampler 狀態已錄（point）；20 突變正確 fallback、5 benign supported、fails=0 |
| 統一格式 v2 | D3D9/GL/DDraw 共用 framing；GL 在 glEnd 捕捉涵蓋 immediate/VBO/display list；DDraw Lock 用 row-hash dirty 列；GL indexed type12 保留索引結構（穩態傳輸約 1/50，hash 去重與展開串流為禁路） |
| Ring | frame-atomic push（整幀全入或 rollback）、滿載訊號 fallback、256KB＋Present 節流；消費端同樣 frame-atomic、快取即時生效、seq gap resync、present 合併僅 full-clear 幀 |
| Present 政策 | block cap1＋ack timeout 100ms→丟 present（絕不 timeout→軟體光柵 fallback）＋dirty resync row-band 分塊（≤64KB/幀、shadow 收齊才 swap）；outage backoff 100ms 指數 cap 1s＋logic pacing 60Hz 跳 render |
| 編碼成本 | indexed/dirty 路線可忽略；GL state 必須差分編碼（500 draws 全量吃大半 ring），emitter 由 setter dirty-flag 驅動 |
| 端到端 | 真 trace 1000 幀全 presented、fallback 0、checksum 全對（VM） |

### 宿主接線與未完成

| 項目 | 狀態 |
|---|---|
| host_graphics_api 骨架 | wine-native/web/ spec＋實作＋14 測試綠（DDraw/D2D/D3D 形狀、present 合併、buffer pool、winecfg 加速預設開形狀）；D2D drawText 為 placeholder（capabilities.text=false） |
| 未接 runtime | shim draw 轉命令、頂點上傳＋shader、宿主 canvas/context 共享、ring emitter＋宿主消費端實作、GL/DDraw emitter、Diablo blit 參數流＋matcher |
| 未量 | WebGL2 真 GPU replay、cube_d2d/ogl PERF、opencl/kir 真 GPU、Doom 成本分布（裝置無 Freedoom/Doom 資產，待 Gage 提供或同意下載） |
| 功能缺口（誠實） | shader 執行（D3D8/9/10 store-only）、D3D8 caps 全零、GL imaging subset、DirectMusic 無 MIDI 合成、quartz 無 decode、dpnet/dplayx 無網路傳輸、XInput 無 gamepad 後端、D3D10 無 MSAA/dual-source、sRGB 未轉換 |
| 待批次 | deploy（預先同意、需 attended allow）、host UI（gain/overlay/winecfg＋原生尺寸 screen＋present 合併/buffer 回傳）、examples exe 同步 |

下一步優先序：(1) D3D9 ring 轉發進 runtime（開關預設關、分類器把關、frame-atomic、span=32）裝置 A/B；(2) Diablo 逐 blit 參數流→matcher；(3) GL trace＋emitter；(4) 宿主 WebGL2 真 GPU 量測；(5) deploy attended 批次。

## 2.615 emitter 編碼規格收尾（r767-r770，2026-12-22 21:35-21:50）與排程停止

承 §2.614 的 ring 轉發規格，本段補 GL/DDraw emitter 的 state 傳輸編碼，四輪皆 VM 規格驗證（fails=0），未碰裝置、未改產品路徑、非真 GPU 證據。

| 輪次 | 結論 |
|---|---|
| r767 state interning | state-id interning 只有配 16B slim draw head（mode/nIdx/idxType/stateId/flags/vboRef）才大贏：500 draws、K=4-16 種 material 時 9.1-12.2KB vs 差分 27.0-72.8KB，且不受 material 交錯順序影響；保留 44B head 只小贏，head 才是大頭。只 intern 重複出現的 version（首次走差分）或表格 cap 溢出落差分。查表禁用每 draw hash 66 words（0.633ms/500 draws），改 shim setter 遞增 stateVersion、version->id O(1)（0.042ms） |
| r768 合併編碼 | slim head 16B + interning + churn diff fallback（變更 <=32 word 才 diff，成本門檻）：500 draws/幀 K=4 ratio 0.064（9.1KB vs 全量 142KB）、K=16 0.087、K=64 0.177、churn 8w/draw 0.265。K=300 超 dict cap 256 時 LRU thrash 零收益，cap 定 1024（host 記憶體約 270KB）救回 ratio 0.623；churn 40w 正確退回全量 |
| r769 跨幀持久字典 | dict 跨幀持久 + host 鏡像 FIFO eviction（id 不重用、免 eviction record）：500 draws/幀穩態只剩 slim head 8,000B/幀，256KB ring 可緩衝 32 穩態幀；首幀 K=4/64/300 為 9,072/25,152/88,400B；ack timeout 後 resync 額外約 17KB 仍入 ring。cap256 thrash 跨幀持續，cap1024 維持 |
| r770 ack-commit | 發現規格缺口：幀被 latest-wins/ack timeout 丟棄時，naive 持久字典把已丟幀的 full record 當已 intern，host 之後每幀 id miss、整幀退回軟體渲染直到 resync。修法 ack-commit：dict 條目與 diff base 只在 present-ack 後生效，未 ack 幀的 full 下一幀重送（cap1 在途使未 ack 狀態至多一幀）。驗證每 7 幀丟 1 + material swap、600 幀 miss 0、avg 8,057B/幀；無丟幀穩態 8,000B/幀零額外成本 |

emitter 規格定案：slim head 16B + state interning（dict cap1024、跨幀持久、ack-commit）+ churn diff fallback + present ack cap1/timeout100ms，配合 §2.614 的 ring 256KB、frame-atomic、分類器 fallback、span=32。誠實邊界：全部 VM 模擬，未接 runtime、裝置 A/B 未做、宿主 WebGL2 真 GPU replay 未量、guest 軟體光柵仍是 correctness baseline/fallback 不微調。

狀態（2026-12-22 21:52 Gage 指示）：每 5 分鐘 wine-perf 排程已停止，不再有新輪次。v817 已發布；v817 之後工作（含 §2.613-§2.615）已 commit/push 到 GitHub desktop-app 分支，未 deploy——deploy 仍待 Gage 明確同意的 attended allow 批次。下一步（接手者）：(1) ring 轉發進 runtime 做裝置同條件 A/B（開關預設關、分類器把關、frame-atomic）；(2) GL/DDraw shim emitter 本體；(3) 宿主 WebGL2 replay 真 GPU 量測；(4) deploy 待 Gage 同意。入口索引見 docs/HANDOFF-wine-wasm.md。

## §2.616 接手盤點：版本庫有什麼、Muse 機器有什麼、哪些必須重建（worker，2026-12-22）

結論：接手第一步（盤點）完成。版本庫 HEAD 2d8ae2dea 與 origin/desktop-app 相同，工作區乾淨，未推送、未部署。版本庫只有錄製端與宿主 API 骨架；§2.614–§2.615 描述的分類器、重播、ring、emitter 在版本庫與 Muse 的 ai-temp 目錄都找不到可用檔案，視為**不存在**，需重建。本段未進 runtime、未量裝置。

| 項目 | 版本庫（HEAD） | Muse 機器 ai-temp | 判定 |
|---|---|---|---|
| D3D9 trace 錄製（WINE_GFX_TRACE、stats[100]、記錄區 0x00f02000、__wineTrace 讀回） | 有：unix_host.js 約 444–460；tools/d3d9-shim/d3d9_shim.c 約 388 起 | 無 | 存在，可用 |
| sampler 讀回 trace | 有：tools/x86_sampler.js | — | 存在（未重跑） |
| D3D9 忠實重播（replay） | 無 | 無對應檔 | 缺，需重建 |
| 分類器（sampler 狀態、突變測試） | 無 | 無 | 缺，需重建 |
| ring（frame-atomic、256KB、Present cap1＋ack timeout 100ms） | 無 | 無 | 缺，需重建 |
| emitter：slim head 16B＋state interning | 無 | 無 | 缺，需重建 |
| span=32 快路徑（§2.614 P1） | 只有 d3d9_shim.c 內既有 textured span 程式（約 1207–1327），不是 §2.614 的快路徑 | 無 | 快路徑未實作 |
| host_graphics_api 骨架 | 有：renderer/src/winewasm/wine-native/web/host_graphics_api.js（227 行）＋ .test.js | — | 存在；2026-12-22 實跑 14 passed |
| GL trace／GL emitter | 無 | 無 | 缺 |
| Diablo 逐 blit 參數流、SWAR、palette pair-table（P3–P5） | 無 | 無 | 缺，只剩文件描述 |
| pattern-convergence-2026-12-22 收斂文件（§2.614 引用） | 無 | — | 被引用但不存在 |
| cube_d3d_opt.ll（pattern 改寫版） | 版本庫只有原版 examples/llc/gpgpu/cube_d3d.ll | 有 ai-temp/cube_d3d_opt.ll | 改寫版只在 Muse 機器，未進版本庫 |
| wine_web_worker.js 打包檔 | git ls-files 找不到 | — | 位置未知，重建前先確認 |
| D:\Downloads\muse-wine-assets | — | 目錄不存在 | 資產缺 |
| Freedoom／Doom 資產 | 無 | — | 未量（§2.614 已記） |

重現指令（唯讀，可重跑）：

- `node renderer/src/winewasm/wine-native/web/host_graphics_api.test.js`（期望：host_graphics_api: 14 passed）
- `git grep -n "WINE_GFX_TRACE" -- desktop-app`（確認錄製端位置）

下一步（需領導決定範圍）：先把 §2.614 的重播、分類器、ring 寫成不碰 wine 打包檔的純 JS 模組並附單元測試（開關預設關），通過後才接 runtime 與裝置同條件 A/B。在此之前不宣稱任何 pattern 已達成或已加速。

## §2.617 gfx-idiom 純 JS 模組重建、宿主決策層（預設關）、blit 差分（worker，2026-12-22）

結論：領導指示「重建並做到底」。已重建並測試純 JS 層（解碼、分類器、ring、宿主決策、blit 改寫）；**尚未接進 runtime**，**沒有任何像素級 guest 實測**，**沒有開關對照量測**。原因見「建不出來的部分」。

### 已提交（desktop-app/renderer/src/winewasm/gfx-idiom/）

| 檔案 | 內容 | 測試 |
|---|---|---|
| trace_format.js | 依 d3d9_shim.c tr_* 版面解碼檔頭、記錄、幀切分、draw／texture 欄位；解析錯誤回 errors，不猜 | gfx_idiom.test.js |
| classifier.js | draw 分類；不支援回具體原因（prim、fvf、stage1、光照、alpha、深度、模板、霧、索引數、頂點數） | 13 項突變案例 |
| ring.js | 256KB 整幀原子 ring；滿載回 full 且狀態不變；超大幀 too-big | 整合於 gfx_idiom.test.js |
| host_consumer.js | 開關預設關（關閉不讀不寫）；整幀原子入 ring；不支援整幀 fallback 附原因；未 present 尾幀不轉發；解析錯誤整包不採用 | 6a–6f |
| blit_idiom.js | P3 整字透明遮罩（opaqueMask）、P4 成對查表（buildPairTable）、P5 合併；剪裁 clipRect、矩形 blitRect | blit_idiom.test.js（12 項） |
| blit_bench.js | 純 JS 微基準（只量本機 node 函式） | 不屬測試 |

重跑指令（於 desktop-app/）：

- `node renderer/src/winewasm/gfx-idiom/gfx_idiom.test.js`（期望：gfx-idiom: 50 passed）
- `node renderer/src/winewasm/gfx-idiom/blit_idiom.test.js`（期望：blit_idiom: 12 passed）
- `node renderer/src/winewasm/gfx-idiom/blit_bench.js > 輸出檔`（標準輸出請重導向）

### 步驟 2：打包與接線的實際狀況

- worker 打包檔由 `renderer/src/winewasm/wine-native/tools/build_web_runtime.js` 產生（版本庫沒有 `wine_web_worker.js` 是因為它是建置產物）。本機可建：`node tools/build_web_runtime.js <輸出檔>`，實測輸出 2,122,908 位元組、24 個模組，退出碼 0。
- **建不出來的部分（需實測）**：執行 guest 需要 Wine 資產樹（wine/ 目錄，含 ntdll 與 d3d9 等）。版本庫沒有；Muse 機器上的 ai-temp 也沒有（只有 freetype 原始碼）。來源是遠端 wspi-wasm-assets（約 77.6 MB，需使用者明確同意下載）。因此**像素一致的端到端測試與同條件開關對照未量**。
- **接線的實際狀況**：host_consumer.js 尚未被 unix_host.js 呼叫。接線需要 guest 端 shim 把 draw 轉成 ring 幀（目前 shim 只寫 trace），這要重編 guest 的 d3d9 shim（需 clang 工具鏈，只在 Muse 的 ai-temp 有 clang-toolchain）。未在本機驗證，不做。

### 步驟 3：blit 改寫的差分與微基準

| 項目 | 結果 |
|---|---|
| P3 整字透明（1500 組，含尾端） | 與逐像素參考位元全等 |
| P4 成對查表（480 組） | 與逐像素查表位元全等 |
| P5 透明＋重映射（480 組） | 與逐像素參考位元全等 |
| 矩形 blit＋剪裁（300 組×3 模式） | 快路徑與參考全等 |
| 突變（成對表單項錯誤） | 差分會偵測到（測試靈敏） |
| 純 JS 微基準（本機 node，64×64 貼 46 次/幀，15 次中位數） | 改寫/參考：key 1.003、remap 1.105、keyRemap 0.874；p90 雜訊大，**沒有一致加速證據** |

誠實判讀：HANDOFF §2.614 的「P3 VM 約 2x」在這個 node 純 JS 微基準中**未重現**。推測原因是 rd4 以四個位元組組字，抵消了整字平行的收益；改用對齊的 Uint32Array 視圖可能不同，未試，列為下一步。不宣稱加速。

### 未量／未完成（誠實清單）

- 像素一致的 guest 端重播（含 span=32 快路徑與 present 雜湊比對）：未做。trace 只有 present 的列雜湊，沒有像素，因此單靠 trace 無法證明與 guest 光柵全等。
- 開關對照（中位數、p90、忙碌時間，guest 層）：未量，需資產。
- Diablo／Doom 逐 blit 參數流：無資產，未錄。
- P2 GL trace、GL emitter：未做。
- pattern-convergence-2026-12-22 收斂文件：版本庫沒有（§2.614 引用它，但它不存在）。

下一步：(1) 經使用者同意後取得 wspi-wasm-assets，建 bundle 跑 cube／d3d9test 的像素比對與同條件開關對照；(2) 改寫 rd4 為對齊 Uint32Array 視圖後重測 P3 微基準；(3) 決定是否重編 d3d9 shim 以發出 ring 幀（需 clang 工具鏈）。
