# 計畫：Wine 原生宿主（Cygwin 式）——PE 側照抄，Unix 側換成我們的宿主

狀態：設計（M0 之前）。來源：Wine 10.0 原始碼（`ai-temp/wine-src/wine-10.0.tar.xz`，SHA-256 同 `wine-build/build-wine32.sh` 釘死的值；WSL 內解開於 `/home/user/wine-full/wine-10.0`）。
所有數字都是在該原始碼樹上量到的（行數＝`wc -l`，呼叫次數＝`grep`）；未驗證的項目在對應段落標註「待驗證」。

## 0. 結論

- 採用 Cygwin 式分層：**PE 側**（ntdll.dll、kernelbase、kernel32、user32、gdi32、win32u 等 Windows DLL，i686 PE，用 mingw 編）原樣使用，由我們的 x86 JIT／直譯器執行；**Unix 側**（`dlls/ntdll/unix/*.c` 與 `win32u` 的 unix 呼叫）以我們的 wasm 宿主實作；**wineserver** 編成同一個 wasm 模組內的函式庫，保留 292 個請求的結構與 handler，只替換傳輸層。
- Unix 側與 wineserver 用 **選項 A：clang 編成 wasm32，與 x86 JIT 共用同一個線性記憶體**（理由見 §3）。
- 「現有模擬 Linux ABI 跑原生 Wine ELF」保留為對照基準（oracle）與回退；本計畫不再為它新增機制（依使用者方向）。
- 改動原則：**PE 側零修改**；Unix 側只替換少數檔（約 8 個，約 1 萬行；其餘 Unix 檔照編，靠 libc 墊片）；wineserver 只換 socket 傳輸（`server.c` 與 `request.c` 的傳輸片段），其餘 47k 行不動。
- 里程碑：M1 ntdll 最小 PE；M2 hello.exe（kernel32 console）；M3 notepad（user32／win32u＋canvas 驅動）。每一步以原生 Wine（WSL）為對照。

## 1. 接縫（seams）

### 1.1 PE 側 → Unix 側的兩條路

1. **NT 系統呼叫**：`__wine_syscall_dispatcher`。i386 上的實作是 **call＋框架**，不是 `int 0x2e`（`int $0x2e` 只出現在 arm64ec 檔）。它在 `dlls/ntdll/unix/signal_i386.c:2599`（組語），先把系統呼叫框架存入 TEB（`movl %fs:0x1f8,%ecx`，即 `x86_thread_data()->syscall_frame`），然後轉到 Unix 側的處理函式。系統呼叫編號表：`dlls/ntdll/ntsyscalls.h`（488 筆）。
   - 注意：這段組語**位於 Unix 側的 `signal_i386.c`**。所以替換 Unix 側必然要替換這個檔（它本來就是 Unix 側）。PE 側看不到差異。
2. **Unix 呼叫（unixlib）**：`__wine_unix_call_dispatcher(handle, code, args)`，PE 側的全域指標由 Unix 側的 `loader.c` 在初始化時填入（`unix/loader.c:1577`）。Unix 側的分派表是 `unix_call_funcs[]`（`unix/loader.c:1009`，16 筆：`load_so_dll`、`unwind_builtin_dll`、`unixcall_wine_dbg_write`、`unixcall_wine_server_call`、`unixcall_wine_server_fd_to_handle`、`handle_to_fd`、`spawnvp`、`system_time_precise` 等）。win32u 有自己的表 `__wine_unix_call_funcs`（`dlls/win32u/syscall.c:76`）。

### 1.2 伺服器路徑

- `dlls/ntdll/unix/server.c`（1970 行）：`send_request`、`wait_reply`、`read_reply_data`；傳輸是 `socketpair` 加 `SCM_RIGHTS`（`server.c` 第 915、961 行附近）。
- `server/request.c` 有 4 處 `SCM_RIGHTS`（fd 傳遞）。

### 1.3 Unix 側檔案清單（`dlls/ntdll/unix/`，21 個 .c 檔，51,871 行；另有 `unix_private.h` 577、`dwarf.h` 1,140）

| 檔案 | 行數 | 職責 | 處置（M＝自實作接線、R＝照編靠墊片、O＝省略） |
|---|---:|---|---|
| virtual.c | 6,505 | 虛擬記憶體、映像／檔案映射、NtAllocateVirtualMemory | R＋M：改接我們的 VMA（`vma.js`）與 pageProt |
| file.c | 7,363 | NtCreateFile／NtReadFile／NtWriteFile 等 | R：後端換成 `guest_fs`，路徑表以固定磁碟對照 |
| system.c | 4,407 | NtQuerySystemInformation 等 | R＋M（時間改虛擬時鐘） |
| env.c | 2,473 | 環境、驅動器對照 | R |
| signal_i386.c | 2,847 | 例外、信號、系統呼叫組語 | **M（替換）**：改為我們的陷阱模型（§4.2） |
| signal_x86_64.c、signal_arm*.c | 3,110＋1,312＋1,739 | 其他架構 | O（只需 i386） |
| thread.c | 2,628 | 執行緒建立（pthread_create、TEB） | **M（替換）**：改為排程器的執行緒 |
| process.c | 1,974 | 行程建立、執行 | **M（替換）**：NT 行程在同一宿主內建立 |
| loader.c | 2,189 | 載入器初始化、unixlib 載入、dlopen | **M（替換）**：不做 dlopen，直接登錄 unixlib 表 |
| sync.c | 2,815 | NT 事件、互斥、信號量 | **M（替換）**：排程器上的等待物件 |
| server.c | 1,970 | 伺服器傳輸 | **M（只換傳輸）**：保留 request／reply 結構 |
| socket.c | 2,601 | AFD／socket | R（之後；M3 以前不需要） |
| security.c | 1,036 | 權杖、SID | R（先簡化） |
| registry.c | 879 | 登錄（經由伺服器） | R |
| debug.c | 394 | OutputDebugString | R |
| loadorder.c | 437 | 載入順序設定 | R |
| cdrom.c、serial.c、tape.c | 3,119＋1,487＋586 | 光碟、序列埠、磁帶 | O |
| dwarf.h | 1,140 | 除錯資訊讀取 | O |

PE 側（不修改）：`dlls/ntdll/*.c` 49,246 行；kernelbase 41,256；kernel32 12,657；user32 42,501；gdi32 16,088；win32u 41 檔 73,720 行；winex11.drv 23 檔 29,847 行（它是 win32u 驅動的參考實作）；`dlls/` 下共 710 個目錄。

### 1.4 Unix 側對宿主的全部相依（`dlls/ntdll/unix` 內的呼叫次數）

| 類別 | 呼叫（次數） | 處置 |
|---|---|---|
| 檔案 | open 21、stat／fstat／lstat 67、read／write／pread／pwrite 41、mkdir 3、ioctl 136 | 必須（經 `guest_fs` 墊片）；ioctl 只留 FS 與終端必需的 |
| 記憶體 | mmap 15、munmap 11、mprotect 4、madvise 2 | 必須（VMA＋pageProt） |
| 信號／例外 | sigaction 41、pthread_sigmask 18、sigaltstack 1 | **自實作**（陷阱模型取代） |
| 執行緒 | pthread_* 約 15、sched_yield 1 | **自實作**（排程器執行緒） |
| 行程 | fork 6、waitpid 4、prctl 2、setrlimit 5 | 省略（NT 行程改在宿主內建立；fork 不需要） |
| 通訊 | sendmsg／recvmsg 7、socket／socketpair／poll 4 | 伺服器傳輸改 in-process 佇列；AFD 之後再說 |
| 時間 | clock_gettime 4、gettimeofday 3 | **可直接用**：虛擬時鐘（已提交於 `18757067c`） |
| 動態載入 | dlopen／dlsym 6 | 省略（unixlib 直接登錄） |
| 其他 | uname、sysinfo、sigaltstack | 可直接用／小墊片 |

**必須自實作**（我們沒有、Wine 原本靠 pthread／信號）：NT 物件表（現在只有 fd 表）、NT 同步物件（事件／互斥／信號量，接排程器）、執行緒與 TEB 的建立、例外派送。
**可直接用我們已有的**：VMA（`vma.js`）與 pageProt、`guest_fs`、排程器（執行緒、futex、I/O 等待與 deadline）、虛擬時鐘、stdout／stderr 接收器、陷阱（`onInt`／`onSignal`）與 FS 基底槽位（`SLOT_FSBASE`）、TLS 表（`set_thread_area`）。
**可省略**：fork／vfork、preloader、ELF exec、SCM_RIGHTS、dlopen、cdrom／serial／tape、x86_64／ARM 的信號程式、WoW64、ptrace／dwarf、inotify（M1–M2 不需要）。

## 2. wineserver

- 規模：`server/*.c` 42 檔、47,223 行；`server/*.h` 8,351 行；`protocol.def` 4,081 行，定義 **292 個請求**。
- Unix 相依（`server/*.c` 內呼叫次數）：setsockopt 22、fstat 19、fcntl 16、poll 14、sigaction 10、getsockopt 8、dup 8、kill 7、inotify 約 15（5 檔）、mmap 4、pipe 3、epoll_ctl 2、clock_gettime 2、socketpair／sendmsg／recvmsg 各 1、`SCM_RIGHTS` 4（`request.c`）。epoll 在 `fd.c`。
- 做法（不重寫 handler）：
  1. **傳輸墊片**：以 in-process 訊息佇列實作 `socketpair`／`sendmsg`／`recvmsg`／`poll`，保留 `protocol.def` 產生的 request／reply 結構與 292 個 handler。
  2. **fd 傳遞**：`SCM_RIGHTS` 變成「物件交接」——同一位址空間內直接傳遞物件參考，不需要 fd 轉移。
  3. **主迴圈**：`fd.c` 的 poll 迴圈改為由排程器驅動（沒有可讀時阻塞為 `blockFor`，deadline 用虛擬時鐘）。
  4. **inotify／kill／signal**：M1–M2 用不到，先以「不支援」回傳；kill 只需在同一行程內處理。
  5. **mmap（`mapping.c`）**：tmpmap 與共享映射在 wineserver 內就是同一個線性記憶體區段，這正好是我們 MAP_SHARED 缺口（見 `shared_map_test`）的正式解法。
- 預估：傳輸墊片約 600–900 行 C；其餘不動。這是「保留 handler、只換傳輸」的唯一可行做法——重寫 47k 行不現實。

## 3. 執行模型：選項 A（clang→wasm，共用線性記憶體）

- **PE 側**：x86 機器碼，由我們的 JIT（wasm）或直譯器（JS）執行，客體記憶體是一塊 `WebAssembly.Memory`。
- **Unix 側與 wineserver**：C 程式以 clang 的 `wasm32` 目標編譯，匯入同一塊 `WebAssembly.Memory`。客體位址 `g` 對映到宿主指標 `base + g`，與 Wine 自己的「客體指標」模型一致。
- 選 A 的理由：
  1. **保留 Wine 的 C 程式碼**（使用者的方向：照抄、只補接線）。B 要以 JS 重寫 ~5 萬行 Unix 側 C 加上 47k 行 wineserver，不可行。
  2. **wineserver 沒有 JS 版的現實選項**：它是 47k 行 C，只能編譯。
  3. **資料路徑不繞道**：NtReadFile、請求封送都在同一記憶體內操作，不需要逐位元組的 JS↔客體複製。
  4. 與 JIT 相容：JIT 產生的 wasm 模組已匯入同一記憶體（`x86_jit.js`）；Unix 側模組同樣匯入即可。
- 選 B（JS）只用於：排程器、虛擬時鐘、stdin／stdout 與 VMA 等**已經是 JS 的**部分（現有 `linux_abi.js` 的主體）。
- 代價與風險：需要一個 libc 墊片（或 wasi-libc 的子集），覆蓋 Unix 側實際用到的函式；**待驗證**：WSL 是否已安裝 clang 與 wasm 目標（`clang --target=wasm32`），以及 wasi-libc 是否存在。

## 4. 執行緒、信號與例外、記憶體、檔案、時間、I/O 與圖形

### 4.1 執行緒
- NT 執行緒 → 我們排程器的執行緒（`state.threads`）。Unix 側不再呼叫 `pthread_create`。
- 排程是協作式（以指令片為單位切換）：一個系統呼叫處理函式執行期間不會被搶佔，因此 Unix 側的 C 程式**不需要鎖**。阻塞以「回傳 block 結果」交給排程器（與 `epoll_wait` 相同機制，見 `timer_test`）。
- 等待物件（`NtWaitForSingleObject` 等）：事件、互斥、信號量以排程器的等待者清單實作；超時走虛擬 deadline。

### 4.2 信號與例外（SEH）
- 不使用 Unix 信號。例外由我們的陷阱模型捕捉（CPU 的 `GuestFault`／`GuestSignal`，已有 SIGSEGV／SIGILL 等）。
- 派送方式與 `signal_i386.c` 相同：建立 CONTEXT 記錄，把 eip 改為 PE 側的 `KiUserExceptionDispatcher`，由 PE 程式碼完成 SEH 鏈走訪。這些 PE 程式碼不需修改。
- 非同步事件（APC、計時器）同理，改由排程器在指令片邊界投遞。

### 4.3 段暫存器與 TEB
- `fs` 指向 TEB：我們已有 FS 基底槽位（`SLOT_FSBASE`，20）與 TLS 表（`set_thread_area`）。每個執行緒有自己的 TEB 與 `syscall_frame`（`fs:0x1f8`）。
- 系統呼叫框架由 PE 側的 `__wine_syscall_dispatcher`（我們替換的 `signal_i386.c` 版本）寫入。

### 4.4 虛擬記憶體
- `NtAllocateVirtualMemory`、`NtFreeVirtualMemory`、`NtProtectVirtualMemory`、`NtMapViewOfSection`（映像與檔案映射）由 `virtual.c` 的邏輯接到我們的 VMA（`vma.js`）與 pageProt。
- PE 映像的重定位與匯入解析在 PE 側的 `loader.c` 中進行，它只需要映像映射（`NtMapViewOfSection`）。

### 4.5 檔案
- `guest_fs` 作為後端。NT 路徑 → 客體路徑由固定對照表（例如 `C:\` → `/home/user/...`，不需要 Wine 的 dosdevices 符號連結機制）。
- 讀寫、stat、目錄列舉都已存在於 `linux_abi.js`（`guest_fs` 與 `flushFile` 等）。

### 4.6 時間
- `NtQuerySystemTime`、`NtQueryPerformanceCounter`、`clock_gettime` 皆用虛擬時鐘（`now()`，1 單位＝1 ns）。決定性、可與原生比對。

### 4.7 輸入輸出與圖形
- 控制台：`NtWriteFile` 到控制台 handle 接到 stdout 接收器（已存在）；stdin 同理。
- 圖形：win32u 的 `user_driver_funcs`（`include/wine/gdi_driver.h`、`dlls/win32u/win32u_private.h`）是驅動介面；我們寫 **winewasm.drv**，實作該表中視窗管理與呈現（present／blit）的部分，對接 canvas（JS）。
- win32u 內建軟體繪圖（`dlls/win32u/dibdrv`）：可直接用，不必 X11 或 WebGL 起步。
- 輸入：DOM 事件 → wineserver 的 input 佇列（`server/queue.c`，4,186 行，維持不動）。
- 字型：win32u 的 freetype 路徑需要另外編譯（待評估）；M3 前可先用內建點陣字型。

## 5. 建置

- **PE 側**：`i686-w64-mingw32-gcc` 已安裝於 WSL（`/usr/bin/i686-w64-mingw32-gcc`，已驗證）。Wine 10 的 configure 可以用 mingw 交叉編譯 PE 模組（`MODULE`）；我們只需要 PE 模組，不需要 Unix 側的 `.so`（`UNIXLIB`）。**待驗證**：configure 在只有 mingw 時是否可以完整跑過。
- **Unix 側**：以 clang（`wasm32`）編譯 `dlls/ntdll/unix/*.c` 中照編的檔案與替換檔，連結到墊片。**待驗證**：clang 是否可用。
- **wineserver**：`server/*.c` 以 clang（`wasm32`）編譯，加上傳輸墊片。
- **修改清單**（PE 側零修改）：
  - Unix 側替換：`signal_i386.c`（2,847）、`thread.c`（2,628）、`process.c`（1,974）、`loader.c`（2,189）、`sync.c`（2,815）——合計約 1.2 萬行重寫或裁剪（估計實際新寫 ~5–6k 行，其餘為裁剪）。
  - Unix 側小改：`server.c`（傳輸，約 300–500 行）、`virtual.c`（接 VMA，估計 ~800 行）、`file.c`（路徑與後端，估計 ~500 行）、`system.c`（時間，估計 ~100 行）。
  - wineserver：傳輸墊片新增 ~600–900 行；`request.c` 的 SCM_RIGHTS 段改寫（~100 行）；`fd.c` 主迴圈改寫（~300 行）。
  - 新檔：libc 墊片、winewasm.drv（~2–4k 行）、JS 宿主膠水。
- 原則的達成程度：PE 側完全不改；Unix 側不是「單一目標檔」，因為信號、執行緒、載入器三者是互相依賴的一組，只能成組替換。這是需要明說的偏離。

## 6. 里程碑與原生對照

| 里程碑 | 目標 | 必要的 Unix 側與伺服器 | 驗收（與原生 Wine 比對） |
|---|---|---|---|
| M0 | 工具鏈：clang→wasm32、libc 墊片、PE ntdll.dll 以 mingw 編出且不修改 | 無 | ntdll.dll 可被 PE 載入器解析（匯入表、重定位） |
| M1 | 最小 PE（只用 ntdll）：NtWriteFile 到控制台、NtTerminateProcess、RtlGetVersion | 系統呼叫分派（約 10 個）、NtMapViewOfSection（映像）、NtAllocateVirtualMemory、伺服器初始化握手（init_process 等，需要 wineserver 的最小子集） | 輸出與結束碼與原生相同；比對伺服器請求序列（`WINEDEBUG=+server`） |
| M2 | hello.exe（kernel32 console） | kernelbase／kernel32 需要的系統呼叫與伺服器請求（約數十個）、控制台 I/O、GetCommandLine、ExitProcess | 輸出 `hello from wine32` 與原生相同；伺服器請求序列與原生比對 |
| M3 | notepad（GUI） | user32／win32u、wineserver 的視窗與佇列（`window.c` 3,174、`queue.c` 4,186）、winewasm.drv（canvas）、輸入 | 畫面（截圖）與操作序列、伺服器請求序列與原生比對 |

- 對照方法：同一個 exe 在 WSL 原生 Wine（`/home/user/wine-install`，已建置）與我們的宿主各跑一次，比對 (a) stdout 與結束碼；(b) 伺服器請求序列——原生以 `WINEDEBUG=+server` 取得（`server/request.c` 內有 20 處除錯輸出），我們的宿主以同一格式記錄；(c) 對 M3 再比對畫面截圖。
- 注意：Wine 10 沒有專門的 NT 系統呼叫追蹤頻道（`ntdll` 內搜不到 `TRACE_(syscall)`，待驗證）。因此「NT 系統呼叫序列」以伺服器請求序列代替；若需要 NT 層級，於 M1 時在我們的 Unix 側記錄，並與原生的 `strace`（Unix 層）交叉比對。
- 現有 Linux ABI 路線（`linux_abi.js`＋原生 Wine ELF）在此計畫中是 **oracle**：它跑的是原生 Wine 的 Unix 側，可以用來檢查 M1–M2 的行為是否與原生一致。

## 7. 風險與未知

1. **工具鏈**：clang→wasm32 與 libc 墊片是否現成可用（待驗證）；墊片的大小決定 M0 的工期。
2. **wineserver 的 wasm 化**：47k 行 C、大量 `poll`／`epoll`；傳輸墊片能否在不改 handler 的前提下跑完 M1（待 M1 實測）。
3. **x86 覆蓋**：PE 側的 x86 指令必須全數可執行（使用者方向：直譯器一定要跑得動）。ISA 靜態掃描進行中（含 PE dll），結果會決定 M1 前需要補的指令。
4. **效能**：每個系統呼叫是 JS↔wasm 的邊界（若 Unix 側在 wasm 內、JIT 也在 wasm 內則幾乎為零）；M2 的 kernel32 啟動會有數百個請求，需要量測。
5. **執行緒語意**：協作排程下，Wine 內假設「另一執行緒會並行推進」的等待（例如忙等旗標）會在我們這裡要靠指令片切換才會前進；需要確認 Wine 的 PE 側沒有這類忙等（待 M1 觀察）。
6. **圖形與字型**：win32u 的 freetype 字型路徑與 dibdrv 的效能（待 M3 量測）。
7. **授權**：Wine 為 LGPL-2.1+。我們修改的 Unix 側與伺服器檔案屬於衍生作品，需保留授權聲明並標示修改處。
8. **除錯**：客體沒有 gdb；以我們的探針（`samples/wine/probe.js`）與伺服器請求記錄為主。

## 8. 下一步（M0 起點）

1. 確認 clang（wasm32）與 wasi-libc 是否可用（WSL）；不可用則先決定墊片方案。
2. 以 mingw 編出不修改的 PE `ntdll.dll`，確認它的匯入表與我們的載入器相容。
3. 寫 `unix_call` 登錄與 `__wine_syscall_dispatcher` 的替換版本（僅 10 個系統呼叫），跑 M1 的最小 PE。

## 9. M0 狀態（2026-12-10）

已完成（都在 WSL 與 Node 實測）：

- **PE ntdll.dll 照抄編成**：`configure --enable-win32 --with-mingw=i686-w64-mingw32 --without-x --without-freetype` 跑完（rc=0，PE_ARCHS=i386）；`make dlls/ntdll/i386-windows/ntdll.dll` 成功，3,315,648 位元組（WSL `/home/user/wine-mingw-cfg`，不在 repo）。
- **wasm32 工具鏈**：WSL 沒有 clang／wasi-libc（未安裝，也沒有用 sudo 安裝）。改用 repo 內的 `ai-temp/clang-toolchain/yowasp-clang`（`@yowasp/clang` 套件，clang＋wasm-ld 以 Node 執行）。freestanding 的 `clang --target=wasm32 -nostdlib -ffreestanding -c` ＋ `wasm-ld --no-entry` 已驗證（約 0.6 秒，不需要 sysroot）。Unix 側用自備最小 libc（目前只有骨架，沒有 mem*／str*／printf）。
- **M0 程式**（`renderer/src/winewasm/wine-native/`）：
  - `m0_console.c`：只靠 ntdll 的 PE console 程式（mingw i686，`-nostdlib`）。stdout 的 handle 從 PEB→ProcessParameters→StandardOutput 取得（與原生 Wine 同一路徑）。
  - `unix_skel.c`：wasm32 Unix 側骨架，只有 `nt_write_file`（stdout）與 `nt_terminate_process`。
  - `pe_load.js`：PE32 載入器（節映射、HIGHLOW 基底重定位、匯出表、名稱匯入；stdcall 的 `name@N` 對到匯出的裸名）。
  - `m0_run.js`：執行。ntdll 映射在 0x01000000、程式在 0x00400000、TEB 0x00300000、PEB 0x00310000；ntdll 的 `___wine_syscall`（RVA 0xcd50，`jmp *slot`）的 slot 指向 `int 0x2e; ret` 陷阱；陷阱交給 JS 的 `onInt`，依 eax 分派，參數從 `esp+8` 讀取，再呼叫 wasm 骨架。
  - 結果：`M0 ok`——stdout 為 `M0: hello from PE ntdll via the wasm unix side\n`，結束碼 0。

M0 的簡化（之後要改）：

1. 資料是「複製進出」wasm 記憶體（`wbuf`），不是共用線性記憶體（選項 A 的目標）。
2. 系統呼叫存根的 slot RVA（0xcd50）是硬寫，之後改為匯出查詢或由 PE 結構推得。
3. 沒有執行 ntdll 的初始化（`LdrInitializeThunk`），TEB／PEB 只放 M0 用到的欄位。
4. 陷阱是 `int 0x2e`，不是 Wine 的 `__wine_syscall_dispatcher` 框架；參數語意只到 M0 的兩個呼叫。

未完成：

- **與 WSL 原生 Wine 的比對：受阻。** WSL 的 `/home/user/wine-install/bin/wine` 能跑 `hello.exe`（輸出 `hello from wine32`），但跑 `m0.exe` 時在 `0x004569B0` 出現 execute 缺頁（每個執行緒一次）。m0.exe 的入口在 `0x401000`，節表正常，所以原因不在 exe 本身；尚未查明是原生 Wine 的 stdout handle、執行緒或 wine-install 本身的問題。在查明之前，M0 的比對只對照期望字串。
- 下一步：共用記憶體（取代 wbuf 複製）、ntdll 初始化路徑、再進 M1（`NtCreateFile`、`NtQueryInformationProcess` 等）。

## 10. M1 狀態（2026-12-10）

已完成（實測：模擬器與 WSL 原生 Wine 的 stdout 相同）：

- **共用線性記憶體**：PE 側（x86 客體）與 wasm32 Unix 側匯入同一個 `WebAssembly.Memory`；`wbuf` 複製已移除，客體指標直接給 `nt_write_file`。
- **系統呼叫號碼與分派點從 ntdll 推出**（`wine-native/nt_table.js`）：掃描 `Nt*`／`Zw*` 匯出的存根（`b8 num; ba disp; ff d2`），從存根推出分派點，再從分派點的 `ff 25 slot` 推出 slot。不再硬寫 RVA。推出 244 個 Nt 存根。
- **依號碼分派**：`onInt` 以號碼查表（`byNum`）找到 `Nt` 名稱，再呼叫 `HANDLERS` 內的實作；未實作的號碼會明確丟錯（列出名稱與號碼）。
- **原生比對已通過**：`import 庫用 dlltool -k`（匯入名不帶 @N），WSL 原生 Wine 輸出與模擬器相同（`node m0_run.js --native`）。
- TEB 補上 StackBase、StackLimit、Self、ClientId。

未完成（M1 剩下的部分，誠實標示）：

1. **ntdll 初始化沒有執行**：`LdrInitializeThunk`、`RtlUserThreadStart`、PEB 的 Ldr 資料、載入器的模組清單都沒有建立；我們直接呼叫 exe 的入口。
2. **只有兩個系統呼叫實作**（NtWriteFile、NtTerminateProcess）；其餘 242 個 Nt 存根只能推出號碼，還沒有實作。
3. `pe_load.js` 仍然剝除 `@N`（與原生不同）。匯入名已改為不帶 @N，所以目前不影響結果；之後要改為與原生一致。
4. Unix 側仍是骨架，沒有 libc 墊片與 wine 的 unix 檔案（`dlls/ntdll/unix`）。

## 11. 原則：以原生 Wine 為準，不做寬鬆

- 我們的 PE 載入器與 Unix 側的行為，以 WSL 原生 Wine 為準。寬鬆（剝 `@N`、默默略過缺項、猜測位址）會掩蓋錯誤；M0 的 0x4569B0 缺頁就是例子：我們剝掉 `@N` 而綁定成功，原生卻綁錯。
- `pe_load.js` 的匯入名必須完全相同，對不到就丟錯。與原生比對（`m0_run.js --native`）通過才算過。
- 同步記錄於 `docs/HARNESS.md` 末尾。

## 12. M1 批次 2：ntdll 初始化路徑（進行中）

已做（`node m0_run.js`，環境變數 `M1_INIT=1`）：

- 以執行緒啟動路徑啟動：`LdrInitializeThunk(CONTEXT*)`（stdcall，ntdll 匯出），CONTEXT 的 Eip＝exe 入口、Esp＝exe 堆疊；`PEB->Ldr`（空的 PEB_LDR_DATA 循環串列）與 `ImageBaseAddress` 已填。
- `NtContinue`：從 CONTEXT 裝回暫存器（i386 偏移 Edi 9c、Esi a0、Ebx a4、Edx a8、Ecx ac、Eax b0、Ebp b4、Eip b8、Esp c4）並跳到 Eip。
- `NtAllocateVirtualMemory`：從 `ALLOC_BASE`（0x01400000）以 bump 配置器配置，向上取整到頁，寫回 `*BaseAddress`、`*RegionSize`。**限制：Protect 尚未強制**（客體記憶體是平坦的，沒有保護位元）；**限制：沒有回收**。
- `NtFreeVirtualMemory`：只回報成功（沒有回收，見上）。
- 錯誤回報：失敗時附上系統呼叫軌跡末 5 筆（名稱與呼叫者位址）。

目前的卡點（實測）：

- `LdrInitializeThunk` 跑過 `NtAllocateVirtualMemory`、`NtFreeVirtualMemory` 後，進入 `_init_user_process_params`（ntdll loader.c:4365 之前的 `init_user_process_params`），呼叫 `RtlSetCurrentDirectory_U` 時讀 `PEB->ProcessParameters` 的欄位為 0，觸發客體位址 0x0 的缺頁。
- 原因：我們只填了 PEB 與 `ProcessParameters` 的 StandardOutput（+0x1c），沒有 CurrentDirectory（+0x24）、DllPath、ImagePathName、CommandLine、Environment。真實 Wine 的 unix 側會先建立這個結構。
- 下一步：建立完整的 RTL_USER_PROCESS_PARAMETERS（字串放在客體記憶體），之後的卡點依軌跡逐一處理。
- 錯誤回報的 eip 為 0（`lastEip` 在這條路徑上沒有記到）；要改為從客體 eip 取得，才能直接指出出錯的指令。已列為待修。

注意：`M1_INIT` 模式尚未通過；預設模式（M0）仍通過，且與原生 Wine 相同。

### 12.1 批次 A 更新（ProcessParameters）

- 已填 RTL_USER_PROCESS_PARAMETERS 的 CurrentDirectory、DllPath、ImagePathName、CommandLine（UNICODE_STRING，字串在 PARAMS+0x200 起）；Environment 仍為 0（環境區塊待補）。
- 卡點前移：`RtlSetCurrentDirectory_U` 要求 `NtOpenFile`（開目錄）。這需要真實的檔案層（對應 Wine 的 server create_file／file.c），不能用假的成功回應掩蓋；這一項屬於 §12 步驟 C／B。
- 錯誤回報的 eip 目前顯示為 TRAP 位址（0x330000），不是出錯的客體指令；仍待修。

## 13. B 的依賴清單（真實 dlls/ntdll/unix，wasm32 語法檢查）

量測工具：`renderer/src/winewasm/wine-native/unix_probe.js`（只做 `clang -fsyntax-only`，不連結）。來源為 WSL 內 Wine 10.0 原始碼樹（`\\wsl.localhost` 直接讀取）；標頭遇到缺的就放空的探測標頭（`shim/`）後重跑，所以下列是「第一層」清單，不是最終清單。

### 13.1 wasm32 的 ABI 性質（請記入 PLAN）

- wasm32 與 i386 PE 側都是 **32 位元指標、long=4、size_t=4、小端**，因此 Wine 的結構（UNICODE_STRING、LIST_ENTRY、CONTEXT、TEB／PEB）對齊與 i386 PE 側一致，不必翻譯欄位。這是選 wasm32 的主要理由之一。
- 探測時以 `-D__i386__` 讓 Wine 標頭選 i386 的 CONTEXT 與 TEB 佈局（wasm32 本身沒有 CPU 巨集，不定義會報「You need to define a CONTEXT for your CPU」）。
- 生成的 `config.h`（探測用）：SIZEOF_LONG 4、SIZEOF_VOID_P 4、WORDS_BIGENDIAN 0；功能旗標（HAVE_*）尚未開，由下一批依缺口補。

### 13.2 檔案狀態（14 個檔，跳過 5 個硬體／架構專屬：signal_arm*、signal_i386、signal_x86_64、tape、serial、cdrom）

每個檔的錯誤數（第一層，含探測標頭造成的雜訊）：debug 68、env 167、file 588、loader 159、loadorder 80、process 176、registry 61、security 55、server 263、socket 1179、sync 103、system 202、thread 110、virtual 534。**沒有任何檔能通過語法檢查**，所以目前沒有「能直接編」的檔。

### 13.3 缺的標頭（需要墊片或 wasm32 版）

- libc／POSIX：assert.h、fcntl.h、stdio.h、stdlib.h、string.h、ctype.h、errno.h、locale.h、langinfo.h、time.h、signal.h、pthread.h、unistd.h、sys/types.h、sys/stat.h、sys/ioctl.h、sys/socket.h、sys/time.h、sys/mman.h、sys/wait.h、dirent.h、poll.h、spawn.h、dlfcn.h。
- COM／OLE（Wine 由 widl 從 .idl 產生，需要 build 目錄的產物）：wtypes.h、objidl(base).h、unknwn.h、urlmon.h、propidl.h、oaidl.h、oleidl.h。**這些不是墊片問題，是 Wine 建置產物**，要從 WSL 的 build 目錄取得。

### 13.4 libc／POSIX 函式（未宣告，依 shim 墊片範圍排序）

- 記憶體與字串：malloc、calloc、realloc、free、memcpy、memmove、memset、memcmp、strlen、strcmp、strncmp、strcpy、strcat、strchr、strrchr、strpbrk、strcspn、strdup、strerror、strtol、strtok、atoi、snprintf、vsnprintf、asprintf、printf、fprintf、vfprintf、perror、setbuf、qsort、bsearch、abort、exit、_exit、getenv、putenv、unsetenv、setlocale、nl_langinfo、isatty、isprint、strcasecmp。
- 宽字元（部分來自 Wine 自身 ntdll 的 wcs 函式，不是 libc）：wcslen、wcscpy、wcscat、wcscmp、wcsncmp、wcschr、wcsrchr、wcsspn、wcscspn、wcsnicmp、wcsicmp、ntdll_umbstowcs、ntdll_wcstoumbs（後兩者為 Wine 內部）。
- 檔案與 I/O：open、close、read、write、pread、pwrite、lseek、fstat、stat、lstat、fstatat、fstatvfs、fstatfs、fchmod、fchdir、chdir、getcwd、realpath、mkdir、symlink、umask、opendir、readdir、closedir、dup、dup2、pipe、poll、fcntl、fsync、ioctl、writev、realpath。
- 行程與執行：fork、execv、execve、execvp、posix_spawn、waitpid、setsid、socketpair、getpid、getuid、getpwuid、getrlimit、setrlimit、sysconf、times、usleep、select、gettimeofday、mktime、localtime、time。
- 訊號與執行緒：signal、sigaction、sigaltstack、sigemptyset、sigaddset、pthread_sigmask、pthread_mutex_lock／unlock、pthread_setspecific。
- 動態載入：dlopen、dlsym、dlclose、dlerror、dladdr。
- Socket：socket、connect、send、sendmsg、recvmsg、getsockopt、setsockopt、getsockname、getpeername、htons、CMSG_*。
- 記憶體映射：mmap、munmap（實際 mmap 語意需對照 Wine 的 virtual.c 用法，見 §13.6）。
- Wine 自身（不是 libc，應由 Wine 原始碼提供）：TRACE、WARN、ERR、FIXME、MESSAGE、TRACE_ON、debugstr_*、ARRAY_SIZE、assert（assert 為 libc）。這些因探測標頭缺失，Wine 的 debug.h 無法展開，屬於第一層雜訊；下一批以正確的 include 順序重測。

### 13.5 asm 限制

- 有 14 處「invalid input constraint in asm」（x86 內嵌組合語言），需確認來源檔；wasm32 不能編譯 x86 內嵌組合語言，這些必須改由墊片或由 PE 側（x86）實作。

### 13.6 墊片的設計原則（照 leader 指示）

- 墊片集中在一個檔，每個符號列出「語意來源」（對照 glibc 行為與 Wine 的用法）；不做寬鬆（與原生不同的地方要記錄，見 §11）。
- 真實 mmap 語意：Wine 的 virtual.c 依賴對 4GB 位址空間的保留與 MAP_FIXED 等行為；在平坦的線性記憶體中以我們的配置器取代，這部分要逐一列出，不能默默簡化。

### 13.7 下一批（B2）

1. 生成完整的 wasm32 `config.h`（HAVE_* 依 wasm32 實際能力）與正確的 include 順序（Wine 的 build 產物）。
2. 建 `shim/` 目錄（libc 標頭與墊片），每個符號一行註解（語意來源）。
3. 重跑探測，目標：先讓 env.c、debug.c、thread.c（最少依賴）通過語法檢查，再擴大。

## 14. B2：真實 unix 檔案編入 wasm32（已編 14 個 .o，尚未可載入）

### 14.1 已編入（真實 Wine 10.0 原始碼，clang wasm32 → .o）

debug.c、env.c、file.c、loader.c、loadorder.c、process.c、registry.c、security.c、server.c、socket.c、sync.c、system.c、thread.c、virtual.c（14 個，全部 `OK`）。跳過 5 個硬體／架構專屬：signal_arm.c、signal_arm64.c、signal_i386.c、signal_x86_64.c、tape.c、serial.c、cdrom.c（cdrom／serial／tape 屬硬體，signal_* 屬 x86 信號框，由 wasm 陷阱層取代）。

### 14.2 sysroot 與旗標（與原生一致的來源）

- libc 標頭：WSL 的 i386 glibc 2.35 `glibc32-build/install/usr/include`（`-isystem`）。與原生編譯時的 libc 宣告相同。
- 核心標頭：`linux/`（主機 /usr/include/linux）、`asm/`（主機 x86_64 版，**不是 i386 版**，只用於 socket／termios 等少數結構，需於下一批核對）、`asm-generic/`。
- 建置目錄：`wine-mingw-cfg/include`（含 config.h）。注意：這份 config.h 是 PE（mingw）建置的產物；Unix 側原生建置應該用 Linux i386 的 config.h，這一點待辦（見 14.5）。
- 旗標：與 WSL 內 `compile_commands.json` 的 `dlls/ntdll/unix/*.c` 一致（`-D__WINESRC__ -D_NTSYSTEM_ -D_ACRTIMP= -DWINBASEAPI= -DWINE_UNIX_LIB -fvisibility=hidden -fno-strict-aliasing`）。
- **旗標差異（三項，皆記錄）**：
  1. `-D__i386__`：gcc `-m32` 會隱含定義，wasm32 不會；Wine 標頭需要它選 i386 佈局。
  2. `-D__GNUC_MINOR__=7`：clang 自報 GCC 4.2，winnt.h 在 4.7 以下改走 i386 內嵌組合語言（xchgl）；clang 支援 __atomic 內建，改報 4.7 走內建路徑。
  3. `-DBINDIR/LIBDIR/DATADIR/SYSTEMDLLPATH`：compile_commands 中是未展開的 `${bindir}`；取 WSL 原生安裝 prefix（`/home/user/wine-install`），只是字串。

### 14.3 內嵌組合語言（14 處的分類與替代）

每一處替代都由 `unix_probe.js` 的 PATCHES 在放進虛擬 FS 時套用（磁碟上的 Wine 原始檔不動），報告的 `_patches` 列出每一筆與理由：

| 位置 | 內容 | 分類 | 替代 |
|---|---|---|---|
| system.c have_sse_daz_mode | `fxsave`（MxCsr_Mask） | CPU 特性 | 緩衝區已清零的替代（不支援 DAZ，保守） |
| system.c do_cpuid／do_xgetbv／have_cpuid（328–393 行） | cpuid、xgetbv 組合語言 | CPU 特性 | 「無特性」C 版（have_cpuid=0，走早退路徑） |
| winnt.h __fastfail | `int $0x29` | 陷阱 | `__builtin_trap()`（行程終止，對應不返回） |
| pthreadtypes-arch.h（glibc） | `__regparm__` 屬性 | x86 呼叫慣例 | 空定義（清理函式的寄存器傳參，wasm 無此概念） |

其餘 `__asm__("" ...)`（glibc 符號改名）與 `__asm__ __volatile__("" ::: "memory")`、`rep; nop`（pause）是無害或可移植的，保留。

### 14.4 尚未可載入：193 個函式 import（wasm-ld --allow-undefined 連結 14 個 .o）

完整清單在 `unix_probe` 的連結輸出（`$TMPDIR/unix_imports.txt`，本機暫存，不進 git）。依來源分類：

- **libc／POSIX（墊片實作，語意對照 glibc）**：strcmp、getenv、strlen、snprintf、vsnprintf、asprintf、open64、read、write、close、lseek64、pread64、pwrite64、fstat/stat/lstat 的 `*_time64` 變體、fchdir、chdir、getcwd、umask、fchmod、fsync、poll、readdir64、opendir、closedir、dup、dup2、pipe、pipe2、fork、execv、execve、execvp、posix_spawn、waitpid、_exit、realpath、getrlimit64、setrlimit64、sysconf、times、usleep、select、gettimeofday、clock_gettime、mktime、localtime、gmtime、ctime、asctime、strftime、uname、getrandom、sysinfo、mmap64、munmap、mprotect、madvise、mlock、munlock、msync、sigaction、sigaltstack、sigemptyset、sigaddset、pthread_* 系列（create、join、mutex、key、attr、self、setspecific、sigmask）、dlopen／dlsym／dlclose／dlerror／dladdr、getauxval、sscanf（`__isoc99_sscanf`）、strtol、strtok、qsort、bsearch 等。
- **Wine 內部（由 signal_i386.c 或其他未編入的 unix 檔提供）**：signal_init_process、signal_alloc_thread、signal_start_thread、signal_init_threading、signal_free_thread、signal_set_full_context、call_user_apc_dispatcher、call_user_exception_dispatcher、call_raise_user_exception_dispatcher、NtCallbackReturn、NtGetContextThread、NtSetContextThread、NtSetLdtEntries、get_native_context、get_wow_context、get_thread_ldt_entry、get_thread_wow64_context、set_thread_wow64_context、unwind_builtin_dll、set_process_instrumentation_callback。
- **硬體（跳過的 unix 檔，需替代）**：cdrom_DeviceIoControl、serial_DeviceIoControl、tape_DeviceIoControl、serial_FlushBuffersFile（替代為「不支援」狀態）。
- **PE／Unix 橋（我們的 C 層，與 PE 側共用記憶體）**：`__wine_syscall_dispatcher`、`__wine_unix_call_dispatcher`。

### 14.5 下一批（B3）與未做的事

1. Unix 側 config.h：從 WSL 的 Linux i386 建置取得（目前用的是 mingw 建置的 config.h，已知不對）。
2. `asm/` 核對：主機 x86_64 版 asm 標頭換成 i386 版（需 WSL 的 i386 核心標頭，目前沒有）。
3. 墊片檔 `shim/`（每個符號一行，附語意來源）：先做 libc／POSIX 的 193 個中的前幾十個，目標是讓 `env.o`、`debug.o`、`thread.o` 在 wasm-ld 連結時的未定義符號縮減到「Wine 內部」一類。
4. 橋接：`__wine_unix_call_dispatcher` 與 PE 側 `__wine_unix_call` 對接（M1 的 unix_call 路徑）。
5. 之後才能產生第一個「可載入」的 Unix 側模組：必須 193 個 import 全部有實作（或明確的「未實作」回傳）。
6. 在 14.4 的條件之前，M0 仍用 `unix_skel.c`（骨架），不是真 Unix 側。

## 15. 三項待辦完成：config.h／asm 來源、server 編入、合併衝突（B3 前置）

### 15.1 config.h 改用 Linux i386 建置（已做）

- 來源：WSL `wine-build/build32/include`（`configure` 以 `CC=gcc -m32` 建置，`dlls/ntdll/unix/*.o` 已在該樹中）。舊的 `wine-mingw-cfg/include/config.h` 是 PE（mingw）建置的產物，不再用於 Unix 側。
- 注意：`wine-build/build32/config.log` 在核對時被 `make -n` 觸發的 configure 重寫（時間戳 2026-12-10 19:14）；`config.h`、`config.status`、`Makefile` 未變（時間戳 12-09）。`config.log` 只是日誌。

### 15.2 asm 標頭：改 i386 變體（已做，來源混合，見註）

- `asm/`：Linux 6.18.18 原始碼樹的 `arch/x86/include/uapi/asm`（`__i386__` 選 i386 變體）；缺的 `asm/X.h` 依核心 generic-y 規則包裝到 `asm-generic/X.h`；`asm/unistd_32.h` 由 `arch/x86/entry/syscalls/syscall_32.tbl` 產生（i386 與 common 的列）。
- `asm-generic/`：同一原始碼樹。
- `linux/`：**主機的 `/usr/include/linux`**（與本機原生編譯所用的同一組）。原因：6.18 的 uapi `filter.h` 引入 `linux/compiler.h`，主機版沒有；本機原生編譯用主機版。
- 註：`asm/` 與 `linux/` 來自不同版本（核心 6.18 vs 主機 linux-libc-dev），都是 uapi（向後相容）。若日後要完全一致，需要與 WSL 原生 build 對應的核心標頭。

### 15.3 server/*.c 編入 wasm32（42 個，全部 OK）

- `SRC_SUB=server node unix_probe.js`：同 sysroot 與旗標，另加 `-Iwine/server`。42 個 .c 全部產生 .o（serial.c 在 unix 側的跳過清單中，已修正為只對 unix 目錄生效）。
- 內嵌組合語言：server/*.c 無內嵌組合語言（grep 確認）。
- 連結（`--no-gc-sections`，否則 lld 會丟棄未匯出的程式碼與其未定義引用）：
  - server 單獨：42 個 .o → **129 個函式 import**
  - unix 單獨：14 個 .o → **194 個 import**
  - unix＋server 合併：**連結失敗，重複符號**：`user_shared_data`、`supported_machines`、`supported_machines_count`、`native_machine`、`server_start_time` 等（兩邊各自定義同名全域）。

### 15.4 設計結論（需要領導決定）

- 原生 Wine 中 wineserver 是獨立行程，它的全域（機器列表、啟動時間、user_shared_data）與 ntdll unix 側各自獨立。**「in-process」若要把兩者放進同一個 wasm 模組，必須先處理全域衝突**：
  - 方案 A：server 編成獨立 wasm 模組（自己的線性記憶體與狀態），以 `server_call` 跨模組呼叫（傳輸層）。最貼近原生（兩個行程），衝突自然消失。建議採用。
  - 方案 B：同一模組，但把 server 的全域以前綴重新命名（改寫符號）。會改動真實原始碼的符號，不建議。
- 我建議採用方案 A，等領導確認再做 (3)。

### 15.5 第 (3) 項（尚未開始）

- 最小集合：NtOpenFile、NtCreateFile、NtWriteFile、NtClose 與 init 流程（LdrInitializeThunk 路徑）。
- 依 15.4 的決定，先在獨立模組實作 server 端的 create_file、write、init_first_thread 等請求；unix 側墊片以 PLAN §14.4 的 194 個 import 為清單。
- 要連結成「可載入模組」，unix 側的 194 個 import 中需要實作（或明確回傳未實作）的部分，才能載入；本批尚未達成。

## 16. wineserver 獨立模組（option A，B3）：結構與第一批

決定（領導 2026-12-10）：server 是獨立 wasm 模組，自己的線性記憶體與全域狀態；Wine 原始碼符號不改。

### 16.1 已完成（第一批）

- **進入點**：`renderer/src/winewasm/wine-native/wsrv_entry.c`。unity build：直接 `#include "request.c"`（取得 static 的 `req_handlers`），不修改 Wine 原始碼；`request.o` 不另外連結。匯出 `wsrv_call(req_code, reqbuf, replybuf)`。
- **建置**：`WSRV=1 node unix_probe.js`。編入 42 個物件（server/*.c 去掉 request.c，加上 wsrv_entry.c）；連結 `--export=wsrv_call --export=memory --allow-undefined`（**gc 開啟**，所以匯入清單是從 wsrv_call 可達的真實集合）。
- **輸出**：`wsrv.wasm`（暫存，不進 git）與 `wsrv_imports.txt`。
- **宿主載入**：`wsrv_host.js`（`load()`）。所有函式匯入都是**具名的未實作存根**（呼叫即丟出「wsrv 未實作的匯入：名稱」，不靜默）。實測：模組可實例化，匯出 `memory` 與 `wsrv_call`。

### 16.2 可達匯入清單（86 個函式）

- **標準 C（墊片，語意對照 glibc）**：fprintf、vfprintf、fputs、fputc、fwrite、fgets、fclose、fdopen、fdopendir、snprintf、sprintf、strcmp、strncmp、strcasecmp、strlen、strcpy、strcat、strrchr、strdup、memcmp、tolower、strtoul、__isoc99_sscanf、__ctype_b_loc、strerror、perror、exit、__assert_fail、malloc、free、realloc、__errno_location。
- **Unix 檔案與行程（宿主墊片，以宿主持有的 fd 表實作）**：open64、close、read、write、writev、pread64、pwrite64、dup、pipe、fchmod、fchdir、chdir?（未列）、mkdir、rmdir、unlink、link、rename、readlink、realpath、ftruncate64、posix_fadvise64、fstat/stat/lstat 的 `*_time64`、readdir64、closedir、getuid、getpid、kill、waitpid、alarm、sigemptyset、sigaddset、sigprocmask、tcgetattr、tcsetattr。
- **非同步與事件（宿主排程，同一 Worker、無執行緒）**：poll、epoll_create、epoll_ctl、inotify_init、inotify_add_watch、inotify_rm_watch、ptrace。
- **記憶體與時間**：mmap64、munmap、__clock_gettime64。
- **Socket**：bind、getsockname、__getsockopt64、__sendmsg64、__recvmsg64、__cmsg_nxthdr。
- **其他**：sched_getaffinity、sched_setaffinity、inet_ntop、readdir64、sprintf。

### 16.3 下一批（第二批，hello 路徑）

1. 宿主 fd 表（JS 持有；兩模組只拿代號）。
2. 傳輸墊片 `server_call`：把 request 複製進 wsrv 的記憶體、呼叫 `wsrv_call`、把 reply（與變長資料）複製回來；先做通用正確版本。
3. `current` 執行緒結構：init_first_thread 之前需要的最小 thread／process 物件（由 wsrv 的 request 處理建立）。
4. 先實作 hello 路徑會用到的墊片：open64／write／close／fstat／getpid／malloc（已由模組內的 libc 提供，需確認）等，其餘保持具名存根。
5. 請求：init_first_thread、init_process_done、create_file、write、close、terminate_process。

### 16.4 未做與風險

- 尚未有任何請求被實際處理；`wsrv_call` 目前只能在 `current` 已設定時呼叫，否則 handler 會解參考空指標（第二批處理）。
- 86 個匯入中多數是 Unix 設施（epoll、inotify、ptrace、socket）；hello 路徑不需要，保持具名存根以免靜默。
- M0 仍是骨架；unix 側 194 個 import 與本批的 86 個是兩組，都尚未實作。

## 17. 第二批：傳輸墊片、宿主 fd 層、hello 路徑墊片（進行中）

### 17.1 重要發現：wasm32 與 i386 的結構對齊不一致（修正 §13.1 的說法）

§13.1 寫「wasm32 與 i386 都是 32 位元指標，結構對齊與 Wine 的 ABI 一致」——**這只對指標與 long 成立，對 64 位元欄位不成立**：

- clang wasm32：`long long` 的對齊為 **8**（`__alignof__(long long) == 8`）。
- gcc -m32 於 **Linux** 的 i386 SysV：結構內 `long long` 的對齊為 **4**（glibc 結構的來源）。
- i686-w64-mingw32-gcc（**PE 側**）：採 MSVC 相容的 **8** 位元組對齊，與 wasm32 一致（守衛實測，見 §17.4）。

更正：本節原先的標題把 PE 與 wasm32 併為「不一致」，**不對**。實際的不一致是 **Linux i386（glibc 結構）與 wasm32**；PE 與 wasm32 在 64 位元欄位上一致。

實測 `struct stat64`（`OFFS=1 node unix_probe.js`，wasm32 版）：大小 **112**；st_dev 0、st_ino 8、st_mode 16、st_nlink 20、st_uid 24、st_gid 28、st_rdev 32、st_size 40、st_blksize 48、st_blocks 56、st_atim 64、st_mtim 80、st_ctim 96。
i386 gcc（WSL 量測）：大小 108，st_blocks 52、st_atim 60（時間為 4 位元組對齊）。

**影響與規則**：
1. 伺服端與 Unix 側都是 wasm32（clang）編的，它們之間的結構以 **wasm32 佈局**為準；宿主寫入 libc 結構時必須用 wasm32 佈局（已按 OFFS 量測寫入 `wsrv_host.js`），不能用 i386 gcc 的佈局。
2. Wine 協定結構與 NT 公開結構：PE 側（mingw）與 Unix 側（clang wasm32）以 `abi_layout_test.js` 逐項比對（62 項，全數一致，§17.4）。
3. 含 64 位元欄位的 libc 結構（stat64、itimerspec 等）與協定以外的共用結構，需逐一以 OFFS 量測，不可假設與 i386 相同。

### 17.2 第二批的設計（已寫入程式）

- **傳輸墊片**（`wsrv_host.js` 的 `Wsrv.call`）：請求結構（固定大小）與變長資料複製進 wsrv 的記憶體；`wsrv_call(req, reqbuf, vardata, replybuf)` 內部與 Wine 的 `call_req_handler` 相同步驟（把請求複製到 `current->req`、設定 `req_data`、清錯誤、呼叫 handler），只省略寫回 fd；回覆與 `reply_data` 由宿主讀回。
- **fd 層**：檔案用宿主（Node）真實的 fd；回覆用「捕捉 fd」（`newCapture`，寫入即收進宿主陣列）。兩個模組只拿代號。
- **libc 墊片（已實作）**：malloc、free（不回收）、realloc、strlen、strcmp、strncmp、strcasecmp、memcmp、strcpy、strcat、strdup、strrchr、tolower、getpid（固定 1000）、__errno_location、open64、close、write、writev、read、pread64、pwrite64、__fstat64_time64、__stat64_time64、__lstat64_time64、sigemptyset、sigaddset、sigprocmask（無訊號，回 0）、__clock_gettime64。
- **仍是具名存根**：printf 族（變長參數，需先確定 wasm32 變長呼叫的參數傳遞）、strerror、perror、fputs、fwrite、exit、__assert_fail、ctype 表（__ctype_b_loc）、以及其餘 Unix 設施。
- **引導**：`wsrv_boot(process_fd, thread_fd)` 呼叫 `create_process` 與 `create_thread`，設定 `current`。

### 17.3 實測結果（`node wsrv_hello.js`，真 wineserver 模組，經傳輸墊片）

| 請求 | 狀態 | 備註 |
|---|---|---|
| init_first_thread | 0x0 通過 | pid/tid 由 reply 讀回；reply／wait fd 經 inflight 表登記，不經 recvmsg |
| init_process_done | 0x0 通過 | |
| create_file | 0x0 通過 | 回 handle；Unix 名以 '/' 起頭，宿主對映到暫存目錄 |
| write | 0xC0000024 | **設計上如此**：regular file 的 fd_ops.write 是 no_fd_write；Wine 的 client 對 regular file 先以 get_handle_fd 取得 unix fd，再自行 write，伺服端 write 請求只用於 pipe／裝置 |
| close_handle | 0x0 通過 | |
| terminate_process | 0x0 通過 | |

**待辦（下一批）**：`get_handle_fd` 回傳 fd 的路徑：伺服端以 sendmsg（SCM_RIGHTS）把 fd 送回 client，宿主須以 sendmsg 墊片把 fd 代號記入捕捉表（對應 PLAN §16 的 fd 物件交接）。`write` 的驗收改為：取 get_handle_fd 的 fd 後由 unix 側寫入。

### 17.3a 更新：get_handle_fd 的 fd 交接已通過

`sendmsg`（SCM_RIGHTS）墊片（`wsrv_host.js` L.sendmsg／`__sendmsg64`）把伺服端交出的 fd 記入 `w.delivered`；`wsrv_hello.js` 取得 fd 後由宿主寫入並讀回，內容相符。cmsg 長度 16 = CMSG_LEN(4) 於 wasm32 的值。

**尚未達成**：M1_INIT 改走真 Unix 側＋真 wineserver（M0／M1_INIT 仍用舊 unix_skel.c 的捷徑）；unix 側 194 個匯入中 hello 路徑的實作尚未連結；NtOpenFile 驗收未做。

### 17.4 ABI 佈局守衛（abi_layout_test.js）

- 以同一份 `abi_layout_check.c` 分別由 **PE 側**（i686-w64-mingw32-gcc，組合語言中的 `.long`）與 **Unix 側**（clang wasm32，LLVM IR 常數）輸出 60 個 NT 公開結構與協定結構的 sizeof／offsetof，逐項比對；協定標頭以 `ntuser.h` 的 `struct hid_input` 取代內部 include（只替換這一處）。
- 結果：**62 項全數一致**（含 probe）。
- 自我測試（守衛不失效的證明）：probe `int`＋`long long`：PE=8、wasm32=8（一致，MSVC 相容對齊）；**Linux i386（gcc -m32）=4**（不同，被偵測）。這正是 §17.1 更正的重點：不一致的是 glibc 的 Linux i386 佈局，不是 PE。
- 守衛不一致時的處置：以 PE 側為準；Unix 側以 `__attribute__((aligned(4)))` 或欄位複製轉換，不改 Wine 原始碼。目前無不一致項，無需轉換。
- 執行：`node abi_layout_test.js`（需 WSL Ubuntu-22.04 的 mingw 與 Wine 原始碼；退出碼 0 為通過）。

**尚未守衛**：unix_call 參數結構（`dlls/ntdll/unixlib.h`）、TEB 全結構、glibc `struct stat64`（其來源是 Linux i386 佈局，屬 §17.1 的例外，改以 OFFS 量測守護）。

## 18. M1_INIT 走真 Unix 側：可達集合量測（進行中）

### 18.1 量測方法與結果（`FFS=1 node unix_probe.js` → `node unix_link.js`）

- 以 `-ffunction-sections -fdata-sections` 重編 14 個 unix 物件（未加此旗標時 wasm-ld 只能以整個 .o 為單位 gc，結果不可用）。
- 入口（`unix_link.js` 的預設）：NtOpenFile、NtCreateFile、NtWriteFile、NtReadFile、NtClose、NtAllocateVirtualMemory、NtTerminateProcess、server_init_process。
- 各入口單獨可達的匯入數：NtClose 36、NtTerminateProcess 13、NtOpenFile 51、server_init_process 60、NtAllocateVirtualMemory 79、NtWriteFile 96。
- 八個入口合併的可達匯入：**122**（`unix_min_imports.txt`）。gc 確實生效（單入口結果彼此不同），但 NtWriteFile 與 NtAllocateVirtualMemory 會經由伺服端請求與 virtual 子系統牽涉大量 libc。
- 連結結果：`--import-memory` 可行；資料段＋堆疊 1024..149792 位元組（堆疊 64 KB），低於客體映像區 0x00200000，與 m0_run.js 的版面不衝突。

### 18.2 尚未完成（下一批的阻礙，依序）

1. **TEB／%fs**：unix 側 `ntdll_get_thread_data()` 讀 `NtCurrentTeb()->GdiTebBatch`（unix_private.h:119）。wasm 沒有 %fs；需由宿主提供 TEB 指標（客體 TEB 位於 0x00300000，見 m0_run.js）。尚未確認 NtCurrentTeb 在 wasm 建置中的實際定義（未在可達匯入清單中看到）。
2. **傳輸墊片**：unix 側 `send_request` 以 `write(request_fd)` 送出固定結構與變長資料（server.c:182）、`read_reply_data` 以 `read(reply_fd)` 取回（server.c:220）。宿主以這兩個 fd 攔截、轉交 wsrv（需補上 reply header 的 error 欄位，wsrv_call 目前只回傳 status）。
3. **122 個匯入**：多數屬未走到的子系統（pthread、signal、socket、dl、ioctl）。依 hello 路徑實際執行時命中者逐一實作，其餘保持具名存根。

**狀態**：可達集合已量測；unix 模組可以以共用記憶體連結。**尚未**執行任何 unix 入口，故 NtOpenFile／M1_INIT 尚未通過。

### 18.3 已執行的 Unix 側路徑與過渡機制（M1_INIT）

- **已通過**：`server_init_process` 與 wineserver 初始化（真 registry：WSL 原生 prefix 的 `system.reg`／`user.reg`／`userdef.reg`，來源 `~/.wine`，sha256 記於提交訊息）；`NtOpenFile`、`NtQueryVolumeInformationFile`、`NtOpenKey`、`NtCreateKey`、`NtQueryValueKey`、`NtClose`、`NtQueryInformationToken`、`NtQuerySystemInformation`、`NtQueryInformationProcess`、`NtQueryVirtualMemory` 經 Unix 側（`m0_run.js` 的 `UNIX_SYSCALLS` 表）執行。
- **TEB 欄位（對齊 native `unix/virtual.c` 的 init_teb）**：`WOW32Reserved`（0xc0）＝系統呼叫分派器（i386 ntdll 的 `call *%fs:0xc0`）；`ActivationContextStackPointer`（0x1a8）指向內嵌的 `ActivationContextStack`（0x184），`FrameListCache` 自我連結。
- **PE→Unix 呼叫**：`___wine_unix_call_dispatcher`（以 COFF 符號表定位，非寫死）指向 `int 0x2f; ret 12` 陷阱；code 對應 `unixlib.h` 的 `ntdll_unix_funcs`，目前連結 `unixcall_wine_dbg_write`、`unixcall_wine_server_call`。
- **過渡 1（PLAN 期限：M2 前必須改掉）**：模擬器把 ntdll、exe、堆疊、TEB／PEB／PARAMS／TRAP／CTX／LDR 直接放在共用記憶體中，M1 啟動時以 `virtual_adopt_guest_view`（`unix_probe.js` 對 `virtual.c` 的補丁，與 `create_view` 相同的 view 樹操作，略過映射、不清零）登錄為 view，使 `NtQueryVirtualMemory` 的 `AllocationBase` 正確。**正途**：PE 映像改由 `NtCreateSection`＋`NtMapViewOfSection(SEC_IMAGE)` 載入（與原生相同，之後 LoadLibrary 的 dll 也走同一條）。
- **過渡 2（同上期限）**：`virtual.c` 的 `views_tree` 由 `virtual_init` 初始化；模擬器沒有呼叫 `virtual_init`，補丁在首次使用時以相同的 `wine_rb_init(&views_tree, compare_view)` 初始化。
- **堆疊保護**：平坦記憶體，`VPROT_RWX|COMMITTED`，未強制保護（見 §12）。

**更正（取代上一版的阻礙敘述）**：上一版把 unix 呼叫 code 0 當成 load_so_dll，是誤讀。__wine_unix_call_dispatcher 的第 1 個參數 handle 是 UINT64（unixlib_handle_t，占 8 位元組），code 在 esp+12、args 在 esp+16，stdcall 以 ret 16 清理；實際呼叫是 code 2＝unixcall_wine_dbg_write（ntdll 的 __wine_dbg_output），已通過。

**原生對照（WSL，WINEDEBUG=+loaddll,+module,+file，hello.exe）**：原生對 kernel32、kernelbase、ucrtbase、msvcrt、sechost、advapi32、rpcrt4、ws2_32 等內建 dll 全部走 load_native_dll→build_module（"builtin"），**沒有任何 load_so_dll 呼叫**（無 "trying … as so lib" 紀錄）。loader.c 只在檔案不是 PE（STATUS_INVALID_IMAGE_NOT_MZ）時才呼叫 load_so_dll。因此 kernel32 hello 路徑不需要把內建 dll 做成 .so；有 unix 端的 .so 模組（M3 的 win32u 等）才需要 load_so_dll。

**目前阻礙**：virtual FS 的 prefix 沒有 windows\system32 的 PE 檔，loader 回 STATUS_DLL_NOT_FOUND（c0000135，"could not load kernel32.dll"）。下一步：把原生 prefix 的內建 PE（kernel32、kernelbase、ucrtbase、msvcrt、ntdll，來源 ~/.m0prefix/drive_c/windows/system32，附 sha256）放入虛擬 FS，並實作 NtCreateSection（SEC_IMAGE）＋NtMapViewOfSection（經 Unix 側 virtual.c 與 map_image_into_view 路徑）。

### 18.4 宿主檔案覆蓋層與 M2 的 PE 映像載入（進行中）

- **覆蓋層（已實作，`wine-native/host_overlay.js`）**：唯讀、按需讀取，不把 system32 的 PE 複製進 repo。
  介面為 provider（`stat`、`read(rel, off, len)`、`list`）；Node 版 `TreeProvider` 讀 WSL 安裝樹
  `wine-install/lib/wine/i386-windows`，瀏覽器版之後只換 provider（wspi-wasm-assets 的 wine/ 資產，HTTP 按需並依 manifest 驗證 SHA-256）。
  `Overlay.manifestJSON()` 記錄每個實際讀取過的檔案（大小與 SHA-256）。
  掛載點：`/wineprefix/drive_c/windows/system32`（`makeSystem32Overlay`）與 `/usr/share/wine/nls`（`makeNlsOverlay`，locale.nls 與 c_*.nls）。
- **wsrv 掛接**：`wsrv_host.js` 的 stat／open／access／read／pread64／fstat／mmap64 對覆蓋層路徑走 provider；寫入或建立一律 EACCES。`unix_host.js` 把同一組覆蓋層同時設給 wineserver 與 Unix 側實例。
- **環境區塊（已實作，`m0_run.js`）**：與原生 `unix/env.c` 相同的 `WINESYSTEMDLLPATH=\??\C:\windows\system32`、`SystemRoot`、`SystemDrive`；`DllPath` 清零（原生為 NULL，即 `in (null)`）。
- **新增轉發（已實作）**：`NtFsControlFile`（10 參數）、`NtInitializeNlsFiles`（3）、`NtCreateSection`（7）、`NtMapViewOfSection`（10）、`NtProtectVirtualMemory`（5）；libc `mprotect` 以成功回報（平坦記憶體，見 §12）；匯出並設定 `data_dir`（`/usr/share/wine`）。
- **已驗證**：LdrLoadDll 的 `\??\C:\windows\system32\kernel32.dll` 經覆蓋層開啟成功；映像檢查 ioctl 成功；`NtInitializeNlsFiles` 進入 `NtCreateSection`／映射。普通 M0（`node m0_run.js`）仍輸出 `M1 ok`。

**目前阻塞**：`NtInitializeNlsFiles` 的 `NtMapViewOfSection` 以 NULL 基址請求（`map_section` 先令 `*ptr = NULL`），但搜尋選到 `0x260000`（與已 adopt 的堆疊 `0x200000..0x280000` 重疊），在 `virtual.c:1611` 斷言 `view->protect & VPROT_SYSTEM`。

- 根因：模擬器不呼叫 `virtual_init`，`virtual_map_section` 所依賴的自由範圍、保留區、位址上下限（`address_space_start`、`user_space_limit`、`host_addr_space_limit`）都未初始化。
- 已加 patch（`unix_probe.js`）：在 adopt 的一次性初始化中建立自由範圍（配置區 `0x01400000..0x02000000`）、登記保留區，並設定位址上下限。搜尋仍不受其限制，因此這些設定尚不足以。
- 未查明：`find_reserved_free_area_outside_preloader` 的 `preload_reserve_start/end` 初值，以及為何候選落在配置區外。
- 下一步：先查明上述初值；若無法限定在配置區，改為呼叫完整 `virtual_init`（需處理 `alloc_virtual_heap` 與 reserve_area 的探測 mmap，而目前 mmap 忽略位址提示）。

**過渡期限（沿用 §18.3）**：M2 之前必須以正式的 `NtCreateSection`／`NtMapViewOfSection(SEC_IMAGE)` 取代 `virtual_adopt_guest_view`。
其餘未完成：固定位址 mmap（檔案與匿名）、syswow64 覆蓋層、kernel32／kernelbase／ucrtbase／msvcrt 載入、`kernel32 hello.exe` 輸出與原生比對（"hello from wine32\n"，exit 7）。
