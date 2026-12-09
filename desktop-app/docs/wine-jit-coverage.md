# wine hello.exe：JIT 覆蓋與優化路線

狀態：**量測尚未完成**。下列「量測結果」欄留空，排序以量測為準，尚未定案。
量測腳本：`scratchpad/probe_stats.js`（hello 探針＋統計輸出，寫入 `scratchpad/stats1.log`）；執行中，未取得數據。

## 0. 必須先量出的三件事

1. **時間比例**：直譯器步數 vs JIT 區塊執行 vs syscall（JS 端）各佔多少牆鐘時間。
2. **JIT 覆蓋率**：JIT 執行的指令佔比；failedCompiles 依原因（不支援的 opcode）排序，附所在模組（ld.so／libc／ntdll.so／wineserver／各 dll）。
3. **eip 取樣前 10 名**：用 addr2line 對照，找熱點函式。

目前已知：hello 探針約 190 秒跑 2e9 指令（約 1 千萬指令／秒），比預期的 JIT 慢一到兩個數量級，懷疑大部分時間在直譯器。

## 1. 優化路線（A：JIT 產生的碼；B：syscall 路徑；C：呼叫慣例）

每項註明預期收益、風險、正確性測試。量測結果出來後再排序。

### A) JIT 產生更有效率的碼

| 項目 | 預期收益 | 風險 | 正確性測試 |
|---|---|---|---|
| A1 惰性旗標：只在被消費前才算 EFLAGS；區塊內做死旗標消除 | 中（每條 ALU 指令省 5–10 個 wasm 運算） | 中：旗標消費點漏算會錯 | 逐位元組對照：同一段程式，JIT 與直譯器的暫存器與旗標比對 |
| A2 暫存器快取：區塊內客體暫存器放 wasm 區域變數，出口與可能出錯的存取前才寫回 | 高（減少記憶體 load／store） | 中高：寫回時機錯會讓例外時狀態錯（見 C 節保護） | 差異追蹤＋例外注入測試 |
| A3 更大的編譯單位：超級區塊（跟隨無條件跳躍與高機率分支）、函式級編譯（call／ret 直接呼叫＋影子堆疊預測 ret）、迴圈用 wasm loop | 高（減少分派次數） | 中：ret 預測失準要退回 | 函式級與區塊級結果比對；ret 誤預測的測試 |
| A4 記憶體存取：評估移除每次自訂邊界檢查，改靠 wasm 記憶體邊界與保護頁 | 中 | 高：保護頁與 SIGSEGV 精確回報要求，必須保留 | 客體 fault 位址與 signal 測試 |
| A5 rep movs／stos／cmps → memory.copy／memory.fill（bulk memory） | 高（字串與記憶體複製） | 低 | 對直譯器逐位元組比對，含方向旗標與重疊 |
| A6 常見慣用語：xor reg,reg、lea 算術、test/jcc 融合、cmov | 低到中 | 低 | 每種慣用語各一個逐位元組比對 |
| A7 間接跳躍的區塊查表與快取 | 中（switch、虛擬表） | 低 | 間接跳躍目標表的覆蓋測試 |
| A8 x87 對應 f64 | 中（浮點） | 高：80 位元精度不同，結果會有差異；需確認 glibc／wine 是否依賴精度 | 與直譯器（x87 實作）比對，並明文記錄差異取捨 |
| A9 AOT 預先整體翻譯（ld.so、libc、ntdll.so、wineserver） | 高（省啟動時 JIT 編譯成本） | 中：產物大小與載入時間；自修改程式碼要保留回退 | 啟動時間量測＋與 JIT 結果比對 |

### B) syscall 路徑（JS 實作，跨 wasm→JS 邊界）

syscall 是 JS 實作，不是真的核心。要先量單次跨界成本，再決定哪些做快速路徑：

- 熱門候選（依 strace 次數）：`rt_sigprocmask`（51,892）、`read`（59,088）、`write`（24,932）、`epoll_wait`（17,370）、`writev`（14,804）、`statx`（7,573）、`readlink`（4,557）、`gettid`／`getpid`、`clock_gettime`、`futex` 無競爭情況。
- 快速路徑：`rt_sigprocmask` 只改一個 64 位元遮罩，可直接在 wasm 區塊處理而不離開 wasm；`epoll_wait` 維持就緒清單；`statx`／`readlink` 快取。
- 風險：快取失效錯誤（檔案變更、符號連結改變）；`rt_sigprocmask` 的遮罩與信號交付的時機要一致。
- 正確性測試：每個快速路徑與慢速路徑比對回傳值與副作用。

#### B 的特化、inline、剪枝、函式攔截

- **B1 翻譯時特化**：看到 `mov eax,N` 接 `int 0x80`／`sysenter`／`__kernel_vsyscall` 時，若號碼為常數，直接綁定該處理函式（省分派）。參數為常數時（fcntl cmd、futex op、rt_sigprocmask how、ioctl 請求碼、mmap 旗標）改用專用版本。我們自己提供 vdso／`__kernel_vsyscall` 存根，可直接掛鉤。
  - 預期收益：中（分派成本）。風險：號碼推導錯誤（跨區塊的 `eax` 來源）；需保守：只在同一區塊內可證明為常數時特化。
  - 測試：每個特化版本與通用分派逐位元組比對回傳值與客體狀態。
- **B2 inline**：最簡單的 syscall 直接以 wasm 碼嵌進區塊：`gettid`、`getpid`、`rt_sigprocmask`、無競爭 `futex`、`clock_gettime`。
  - 預期收益：高（不跨界）。風險：`clock_gettime` 的時間來源與可觀察性；無競爭 `futex` 的條件判斷要與 JS 實作一致。
  - 測試：每個 inline 版本與 JS 版本對跑比對。
- **B3 剪枝**：特化後去掉不可能走到的分支；結果沒被使用且無副作用的呼叫整個移除。
  - 預期收益：低到中。風險：副作用判斷不完整會漏掉必要的狀態更新。要保守：只剪枝能證明無副作用的呼叫（例如回傳值被立即覆寫且無記憶體寫入）。
  - 測試：剪枝前後逐位元組比對客體記憶體與暫存器。
- **B4 libc／wine 函式攔截（熱點 wasm 原生實作）**：在函式層級掛鉤 `memcpy`、`memmove`、`memset`、`memcmp`、`strlen`、`strchr`、`strcmp`、`strtol`、`strtoul`、`sscanf` 等。我們的 glibc 與 wine 都是自編、有符號表，可以精確掛鉤。
  - 先決條件：eip 取樣找出登錄檔讀取的真正熱點。若熱點不在這些函式，本項不做。
  - 預期收益：高（若熱點命中）。風險：語意必須與原函式完全一致（錯誤路徑、errno、邊界、部分重疊）。
  - 保護：每個攔截與原版對跑逐位元組差異測試；提供一鍵關閉旗標（環境變數或選項），關閉時退回原實作。

### C) 呼叫慣例最佳化

- **C1 客體函式之間（函式級編譯）**：辨識 cdecl／stdcall／fastcall／thiscall，編譯出的 wasm 函式以 wasm 參數與區域變數傳遞與回傳，省掉堆疊寫入再讀出。預期收益高（每次呼叫省數次記憶體操作）。
- **C2 客體→JS 的 syscall／主機呼叫**：參數直接作為 wasm import 的 i32 參數，回傳直接 i32，不經狀態區。預期收益中（每次 syscall 省一次狀態區讀寫）。
- **C3 風險與保護**：
  - Wine 的 SEH、DWARF 回溯、除錯回溯會直接讀客體堆疊。出錯點與可被觀察的點必須能「補寫真實堆疊框架」（延遲具體化或去最佳化）。
  - 位址被取走的參數、va_list、setjmp／longjmp、無法辨識的尾端呼叫，一律退回堆疊傳遞。
- **C4 驗證**：逐位元組對照測試＋差異追蹤；加入例外與回溯情境測試（SEH 展開、longjmp、堆疊回溯）。

## 2. 其他已知缺口（來自 syscall 輪廓）

見 `docs/wine-syscall-profile.md`。完全缺的 syscall：`arch_prctl`、`prctl`、`newfstatat`、`rseq`、`sysinfo`、`symlink`、`getxattr`、`fgetxattr`、`clone3`、`clock_getres_time64`；socket 子命令未逐一確認。

## 3. 編譯器指令集限制（待評估）

- glibc 重編：`build-glibc32.sh` 目前 CFLAGS=`-O2 -g -fno-stack-protector -fcf-protection=none -U_FORTIFY_SOURCE`，未限制指令集。
- 候選旗標：`-march=i586 -mno-sse -mno-mmx -mno-sse2 -mfpmath=387`；需要 cpuid 回報無 SSE，glibc 的 ifunc 才會選純整數版本。
- bison 已安裝（WSL），glibc 與 wine 的重編在技術上可行。工作量尚未估計。

## 4. 量測結果（待填）

- 時間比例（直譯器／JIT／syscall）：待量測
- JIT 覆蓋率與 failedCompiles 排序：待量測
- eip 取樣前 10 名：待量測
- 每秒指令數：待量測
