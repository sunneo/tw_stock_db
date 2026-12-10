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

## 4. 量測結果

量測條件：hello 探針（wineboot 查找已修好前後分開說明）、預算 2e8 單位。

**發現一：先前的 1e10 探針全部是直譯器模式。** `wine_probe_w2.js` 的 JIT 旗標預設關（第三個參數要 `1` 才開）。`stats1.log`（1e10，修好前）：interp=11,843,634 步、jitCalls=0、compiled=0。之前所有「2e9 指令約 190 秒」的數據都是直譯器。

**發現二：JIT 開啟的覆蓋率很低。** 2e8 單位、JIT 開啟（`q_jit1.log`）：

| 指標 | 數值 |
|---|---|
| interp 步數 | 3,906,582 |
| JIT 區塊呼叫 jitCalls | 395,255 |
| 成功編譯 compiled | 568 |
| 編譯失敗 failedN | 6,196 |
| 編譯耗時 compileMs | 1,349 ms |
| 牆鐘時間（JIT 開） | 32.1 秒 |
| 牆鐘時間（JIT 關，同預算） | 約 20 秒（先前 quick run） |

**發現三：JIT 開啟反而較慢**（32 秒 vs 20 秒，同預算）。原因：編譯 568 個區塊只成功一半，失敗的 6,196 次編譯（每個失敗的 eip 都會再試）耗時，且 jitCalls 多、區塊實際執行的收益不足。

**編譯失敗原因（依次數）：**

| 次數 | 原因 |
|---|---|
| 2,415 | GS/FS 段覆寫的運算元未翻譯（TLS 存取） |
| 1,613 | 未支援的一般運算 movx16 |
| 921 | 16 位元運算元未翻譯 |
| 326 | 未支援的一般運算 flag |
| 309 | 未知的字串指令 str |
| 212 | div 未支援 |
| 181 | cmpxchg 未支援 |
| 72 | bt 未支援 |
| 66 | shd 未支援 |
| 60 | rdtsc 未支援 |
| 18 | xadd 未支援 |
| 3 | cmpxchg8b 未支援 |

**未完成：**
- 時間比例（直譯器／JIT／syscall 的牆鐘拆分）：尚未插樁量測。目前只有總時間與計數。
- eip 取樣前 10 名：尚未做。
- 每秒指令數：無精確指令計數，無法算。
- 失敗原因未附模組（ld.so／libc／ntdll.so／wineserver）：`failed` 只記 eip，需要對照符號表。

**排序（依此數據）：** 最大的瓶頸是編譯失敗：GS/FS 段覆寫（2,415）和 movx16（1,613）、16 位元運算元（921）佔大多數。優先補這三類的翻譯，其次才是 A（JIT 產生的碼）與 B（syscall 路徑）的優化。在覆蓋率提高前，A 的效益無法量出。

## 5. 黑名單檢討（固定流程）

**黑名單的定義：** 翻譯器無法 inline 的指令，會在區塊內以「直譯器逃脫」（`env.esc`）執行同一份直譯語意。每個被逃脫的指令（eip）就是一筆黑名單，記錄：

- `eip`、`hex`：位址。
- `desc`：指令的描述（opcode、子種類、運算元大小、16 位元前綴、各運算元形式與段覆寫）。
- `reason`：翻譯器丟出的原因（對應 `x86_jit.js` 的 `translate:` 錯誤）。
- `hits`：執行時的命中次數（`env.esc` 每次累加）。

另有 `failed`：整個區塊編譯失敗的進入點（目前應為 0）。

**取得報告：** 探針以環境變數 `JIT_REPORT=<路徑>` 寫出 JSON（`x86_jit.report(cpu)`，依命中次數排序）。例：`JIT_REPORT=rep.json node probe_stats4.js <wine> 1`。

**收斂時的檢討流程**（每個階段收斂時做：探針跑完、覆蓋率趨穩）：

1. 取得報告；記錄黑名單筆數、逃脫總命中數、失敗進入點數。
2. 依 `hits` 由多到少，逐筆檢討：
   - 能補翻譯 → 補上，跑該類的差分測試，通過後從黑名單移除（下次報告中不再出現）。
   - 補不了（或不划算）→ 寫明原因與替代方案，例如「esc 逃脫已足夠（熱度低）」或「需要 helper 整體改寫」。
3. 熱的 esc 指令（命中數高）排進 inline 化清單，依命中數排序。
4. 記錄本次檢討結果：黑名單筆數、前五名原因（以 reason 分組的命中數）、本次清除筆數。

**目標狀態：** 黑名單最終只剩「已確認需 esc 逃脫、且熱度很低」的項目。

### 第一次檢討（hello 探針，JIT 開，2e8 單位，`rep_quick4.json`）

- 黑名單：111 筆；逃脫總命中：914；失敗進入點：0。
- 前五名原因（命中數）：

| 命中 | 筆數 | 原因 |
|---|---|---|
| 324 | 3 | `div not supported`（gx.muldiv div，src=m） |
| 253 | 16 | `unknown op str`（str size8 movs） |
| 119 | 11 | `unsupported general op flag`（pushf／popf／sahf／lahf／cld／std 等） |
| 112 | 11 | `unknown op str`（str size32 movs） |
| 44 | 10 | `unknown op str`（str size32 stos） |

- 本次清除（已補翻譯）：`shd`（shld／shrd，原本 97,905 命中，最熱）、16 位元 ALU／mov／立即數移位（原本約 12,800 命中）。
- 本次檢討的處置：
  - `div` 與字串指令（movs／stos）熱度中等，是下一輪 inline 化的候選（字串可用 bulk memory）。
  - `flag` 類（pushf／popf 等）尚未補；屬於直譯器狀態區的讀寫，下一輪補。
  - `cmpxchg`（18 命中）熱度低，維持逃脫。

### 已知的限制

- 報告的 `hits` 只統計根行程（fork 出的子行程各有自己的 CPU，其 esc 計數不在這份報告裡）。
- 模組／符號名稱尚未附上：需要 loader 公開各映像的基底位址，才能把 eip 對到 ld.so、libc、ntdll.so、wineserver 或各 dll 的函式。目前只能用 `addr2line`／`objdump` 離線對照。

## 6. 第二輪量測（div／字串／旗標翻譯後）

### 6.1 逃脫熱度（JIT 開啟，2e8 單位，`quick5`）

- 總命中 48 次、100 個進入點（上一輪 `quick4` 是 914 次、111 個）。
- 剩餘熱點（前 5）：`movs` 16 位元（19 次，`66 a5`）、`cmpxchg`（18 次）、`bt`（7 次）、`rdtsc`（2 次）、`cmpxchg8b`（1 次）。`xadd` 另有 0 次命中的進入點。
- 本輪已直接翻譯：無號 `div`（32 位元）、`movs`／`stos`（8／32 位元，含 rep）、`clc`／`stc`／`cmc`／`cld`／`std`、`pushf`／`popf`。
  - `div`：除數 0 與商溢位仍逃脫（直譯器丟 SIGFPE）。
  - `movs`／`stos`：快速路徑要求 DF＝0、來源與目的整段在客體 RAM 內（結束位址 ≤ cacheBase−4），否則逃脫。
  - 旗標活性修正：未列出的通用指令保守地讀全部旗標；逃脫的 `pushf` 原本會讀到過期的 PF。
- 差分測試：`strdiv_diff_test`（1257 例 interp==jit，含 pushf／popf 序列）。

### 6.2 時間分布（JIT 開啟，全量 hello，`--cpu-prof`，含探查開銷，總計 48.9 秒）

| 區段 | 占比 | 說明 |
|---|---|---|
| JIT 產生的 wasm 區塊 | 45% | 1073 個已編譯區塊 |
| 直譯器（x86_subset.js，含分派迴圈） | 20% | 分派迴圈的自身時間也算在這裡，不是純直譯 |
| syscall 與主迴圈（linux_abi.js） | 13% | `runProgram`（10.8%） |
| 逃脫（env.esc 內的直譯器） | 4% | |
| 翻譯與編譯（x86_jit／wasm_emit） | 3.5% | |
| wasm↔JS 邊界 | 5% | |
| 主機檔案系統（stat／open／read） | 5% | |

### 6.3 eip 熱點（直譯器單獨執行，1e9 單位，`step` 計數，精確）

- 前 10 名都落在同一段 10 條指令迴圈內，每個 eip 約 5.92M 次：`0x6fa38`、`0x6fa3c`、`0x6fa40`、`0x6fa46`、`0x6fa4a`、`0x6fa50`、`0x6fa54`、`0x6fa8a`、`0x6fa8c`、`0x6fa8f`。
- 這段在客體位址 0x6fa38，所屬模組的基底位址尚未取得，因此還不能對到檔案與函式。
- 直譯器在 2e9 單位內停在 eip 0x41bc90（錯誤訊息的位置），之後沒有新的 syscall。

### 6.4 全量 hello（JIT 開啟）

- 結果：`wine: failed to load start.exe: c0000135`，exit 53，24.5 秒，共 98,800 次 syscall。這是既有的 start.exe 問題，尚未解決。
- 同一探針的直譯器版本：在 2e9 單位內沒有結束，前 98,502 次 syscall 與 JIT 完全相同（逐行比對），之後停在 6.3 的迴圈裡。
- 目前無法判斷：直譯器是因為單位預算不夠、還是 JIT 在 6.3 的迴圈後走了不同的路徑。下一步是取得模組基底、看 0x6fa38 是哪個函式，並比較兩邊離開迴圈時的暫存器與旗標。

### 6.5 尚未做

- 16 位元 `movs`／`stos`、`cmpxchg`、`bt`、`rdtsc`、`cmpxchg8b`、`xadd` 仍逃脫（上面的剩餘熱點）。
- 模組基底與符號對應（6.3、6.4 的下一步）。
