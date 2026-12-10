# wasm 版類 Wine：位址空間與 VMA 計畫（PLAN）

狀態：計畫草稿。尚未實作 VMA 簿記；本文件記錄現況、量測、兩案比較與分階段步驟。

## 1. 現況（為什麼 ntdll 載入失敗）

- 客體 RAM 是單一 `memBytes`（預設 256 MB）的 wasm Memory，客體位址 = 記憶體偏移。
- linux_abi 的 mmap 區段是固定的 `[MMAP_BASE, MMAP_BASE + MMAP_CAP)`（靜態 4 MiB～6 MiB，動態程式 `DYN_MMAP_CAP`），以 `mmapUsed` 位元圖記帳。
- 結果：`MAP_FIXED_NOREPLACE` 的探測範圍落在 RAM 之內，全部回 `EEXIST`（260,861 次），連 wine preloader 的保留探測也失敗；`mmap` 沒有 4 GB 的使用者位址空間。
- 原生：32 位元 wine 的使用者位址空間約 3～4 GB，保留探測從 `0x82000000`（長 `0x7DC00000`）開始並成功。Wine 的 ntdll 依此在高位址保留約 2 GB 的 PROT_NONE 區域，再把 PE 映像放進去。
- 所以 `c0000017`（STATUS_NO_MEMORY）是「客體沒有可保留的高位址」，不是 wineserver 或 fstat 的問題。

## 2. 量測：WebAssembly.Memory 的保留成本（Node）

實驗腳本：`scratchpad/wasm_mem_exp.js`（不在 repo）。`new WebAssembly.Memory({initial: N, maximum: N})`：

| 大小 | 結果 | 新增 rss | 新增 heapUsed |
|---|---|---|---|
| 4 GiB（65536 頁） | 成功，`buffer.byteLength` = 4294967296 | ~1.1 MB | ~0 |
| 2 GiB（32768 頁） | 成功 | ~2.0 MB | ~0 |
| 1 GiB（16384 頁） | 成功 | ~2.0 MB | ~0 |

結論（Node）：4 GiB 線性記憶體可以建立，未觸碰的頁不佔實體記憶體（rss 只增加幾 MB，與大小無關）。
內建瀏覽器（Chrome 156，`https://example.com` 頁面的 javascript_tool）：`new WebAssembly.Memory({initial: 65536, maximum: 65536})` 成功，`buffer.byteLength` = 4294967296；`Uint8Array` 寫入第 0 位元組、第 3 GiB、最後一個位元組都成功讀回。16384／32768 頁也成功。頁面無法讀取 rss，所以「實體記憶體增量」在瀏覽器內未直接量測（Node 的量測只能作為參考）。

未量測：Electron renderer（桌面 App 的實際執行環境，與上面的 Chrome 版本不同）、實際填入大量資料後的 rss、以及 OS 記憶體壓力下的行為。**在把 A 設為預設前，必須在 Electron renderer 的實際頁面量測。**

## 3. 方案比較

### 方案 A：4 GiB 線性記憶體、不換出（提交上限記帳）

- 客體 RAM = 一個 `maximum = 4 GiB` 的 wasm Memory（或 `initial` 為提交上限、`maximum` 為 4 GiB；wasm `memory.grow` 可按需增長）。
- 位址空間 = 4 GiB 的 VMA 簿記（見第 4 節）；PROT_NONE 保留只是簿記，不碰頁。
- `memBytes` 語意變更：從「位址空間大小」改為「提交上限（實際可用的實體頁上限）」；位址空間固定為 4 GiB（或 `TASK_SIZE`）。
- 優點：改動最小；JIT 與直譯器的記憶體存取不變（線性偏移），零額外指令。
- 缺點：超過實體記憶體時整個分頁會崩潰（無換出）；瀏覽器實際上限（32 位元 wasm 可達 4 GiB，但各瀏覽器實作與系統可用記憶體可能更低）。

### 方案 B：軟體 MMU（頁框池 + 軟體頁表 + IndexedDB 換出）

- 頁框池：例如 256 MB 的 wasm Memory（即現在 `--mem` 的語意）。
- 軟體頁表：客體虛擬頁 → 頁框；冷頁換出到 IndexedDB（以頁號為 key，必要時壓縮），缺頁時換入。
- 代價（估計，需量測）：
  - 每次記憶體存取多一次 TLB 比對（JIT 內聯：`tlb[addr>>12]` 命中才直接用 base+offset，約多 3～4 條指令；直譯器同理）。
  - IndexedDB 是非同步 API。同步 syscall 與換入必須在 Worker 內以 `Atomics.wait` 等待輔助 Worker，或在缺頁時暫停客體、以可重入的方式回到排程器（JIT 區塊需要可中斷的出口）。
  - 每次換入的延遲為 IndexedDB 讀取（毫秒級），對 wine 啟動（大量頁面觸碰）會非常慢。
- 優點：實體記憶體上限固定；可支援超過 RAM 的工作集。
- 缺點：實作量大、效能成本高、與 JIT 的內聯存取有交互作用。

### 混合（建議的後續方向）

- A 為主：預設 4 GiB 位址空間 + wasm Memory 按需增長。
- 超過提交上限時才換出：把最冷的頁移到 IndexedDB，並只在那時走 B 的軟體頁表慢路徑。
- 只有 A 在目標環境實際撞到記憶體上限、且 B 的換入延遲可接受時才啟用。

## 4. VMA 簿記（A、B 共用，先做）

- 區間表：排序陣列 `{start, end, prot, flags, kind: 'anon'|'file', path?}`，以 start 排序，二分搜尋。
- mmap：
  - `MAP_FIXED_NOREPLACE`：只有與既有區間**真的重疊**才回 `EEXIST`。
  - `MAP_FIXED`：覆蓋舊區間（切割被覆蓋的區間）。
  - 非 FIXED：Linux 風格 top-down，從 `mmap_base`（棧下方）往下找空洞；超過上限回 `ENOMEM`。
- munmap：依區間切割。
- mprotect：切割並可能與相鄰同屬性區間合併。
- mremap、madvise：先做最小語意（MREMAP_MAYMOVE 與 MADV_DONTNEED 的記帳）。
- 位址空間上限：先以 `0xc0000000`（3 GiB，與 i386 Linux 的預設使用者上限接近）為 `TASK_SIZE`，可改為 `0xffffe000`。

## 5. 語意變更（必須明示）

- `memBytes`／`--mem`／終端機設定目前的 256 MB 是「RAM 與位址空間共用」的上限。
- 改後：`memBytes` 表示**提交上限（實體頁）**；位址空間由 `TASK_SIZE` 決定（與 `memBytes` 無關）。
- 在改變預設值前，需先確認 `memory` 的 top-of-memory 狀態區（`stateBase`、`cacheBase`）的位置如何隨新語意移動，因為目前 `checkAddr` 與 JIT 的界線都依 `memBytes` 計算。

## 6. 分階段步驟

1. **VMA 簿記（A、B 共用）**：在 linux_abi 內以區間表取代 `mmapUsed` 位元圖；單元測試涵蓋：NOREPLACE 重疊／不重疊、FIXED 覆蓋與切割、munmap 切割、mprotect 切割與合併、top-down 選址、超出上限回 ENOMEM。
2. **與原生差異測試**：同一組 mmap 序列在 WSL 原生執行，比對回傳位址與 errno。
   - **狀態：語意層完成**（`renderer/src/winewasm/vma_diff_test.js`）。16 個操作（NOREPLACE 重疊／相接、FIXED 覆蓋與切割、munmap 切割、拆除後重放、未映射 munmap）的結果類別（OK／EEXIST）與 WSL 原生 gcc 編譯的 `vma_seq.c` 相同，interp 與 jit 皆相同。
   - **未比對**：位址本身（原生與客體位址空間不同，改比對類別；top-down 位址由 `vma_test.js` 單元測試固定）。
3. **位址空間擴充（A）**：`TASK_SIZE` 提升到 3 GiB；客體 Memory 改為 `maximum=4 GiB`、`initial` 為提交上限；在 Electron renderer 量測 rss。
4. **讓 hello 通過 ntdll 映像載入**（c0000017 消失）。
5. 再依測量決定是否做 B（或 A+B 混合）。

## 7. 目前未決

- 瀏覽器內 4 GiB Memory 的實際上限與 rss（未量測）。
- IndexedDB 換入延遲（未量測），決定 B 的可行性。
- 與 `memBytes` 相依的 JIT 界線（`nullGuard`、`checkAddr`）在新語意下的正確性，需以 `strdiv_diff_test` 等既有差異測試回歸。

## 步驟 A 實作記錄（4 GiB 位址空間）

**語意變更（必須明示）**

- 客體位址空間 = 線性記憶體 = 4 GiB（`runElf` 預設 `addrSpace`）。mmap 區段上限 `TASK_SIZE` = 0xC0000000（同 Linux i386 的 3 GiB）；匿名 mmap 由高往低（top-down）配置，第一頁落在 0xBFFFF000。
- `memBytes`（預設 8 MiB，動態程式 32 MiB）改為**提交上限**：可寫入（prot≠0）的映射總量超過它，`mmap` 回 `ENOMEM`；PROT_NONE 保留（例如 Wine 的 preloader 保留）不計入。檢查在 `MAP_FIXED` 切割之前做。
- **未映射但位於位址空間內的存取不再 SIGSEGV。** 記憶體檢查只看範圍（不看映射），JIT 的每次存取檢查映射成本太高。因此 `gdyn-sig-fault`（0x40000000）與 `gdyn-sig-jitfault`（0xfffff3d4）在 `samples/cases_glibc_dyn.json` 標記 `knownDivergence`，由 `samples_glibc_dyn_test.js` 略過並列出原因。`gdyn-sig-null`（前 4 KiB）仍 SIGSEGV。
- `mprotect` 仍不改變權限（只做範圍與對齊檢查）。

**已驗證**

- `addrspace_test.js`：0x90000000 讀寫、interp 與 jit 相同。
- `vma_diff_test.js`：20 個 mmap2／munmap／mprotect 操作的結果類別與 WSL 原生相同。
- 其餘 winewasm 回歸（見各測試檔）通過。

**未完成**

- 終端機設定說明（`memBytes` 語意）尚未寫入。
- `c0000017`（ntdll 載入失敗）是否消失尚未重測（需要 hello 的 rootfs 執行）。
- 映射級的未映射存取檢查（若要恢復 SIGSEGV 語意）未實作。

## 步驟 A 補充：頁權限表（取代範圍檢查；恢復 SIGSEGV 語意）

**設計**

- 頁權限表：客體記憶體頂端一段，每 4 KiB 一個位元組。bit0 讀、bit1 寫、bit2 執行（與 PROT_READ／WRITE／EXEC 同值），bit3 ＝「已映射」。0 ＝未映射。長度 = memBytes/4096（4 GiB 時 1 MiB）。
- 直譯器 `checkAddr(a, need)`：空指標頁與快取區之外仍不可存取；其餘查 `prot[a>>>12] & need`。多位元組存取用 `checkSpan(a, n, need)` 同時檢查首末位元組（跨頁時兩頁都要有權限）。
- 指令取得（`step`）檢查執行權限（bit2）。
- JIT：守衛 `nullGuard(sz, need)` 改為範圍＋頁權限位元組載入（首頁；多位元組另查末頁）。失敗時呼叫 `env.fault(addr, need)` 記下精確位址與需求，再 `unreachable`；`mapError` 依 `jitFault` 產生 SIGSEGV（SEGV_MAPERR 若未映射，SEGV_ACCERR 若映射了但權限不符）。區塊內的串接（chain）不逐一檢查：翻譯時只翻可執行頁；取消執行權限時清空區塊快取（`setProt`）。
- 維護：ELF 段（RWX，未依 p_flags 細分）、初始堆疊 `[stackFloor, cacheBase)` 讀寫、mmap/munmap（`mmapAlloc`／`mmapFree`）、mprotect（設定權限）、brk（成長給讀寫、縮小取消映射）、exec（新 CPU 先全部未映射再載入）、fork（`forkFrom` 同時複製權限表）。
- 模組介面：`wasm_emit` 的函式匯入改為 `env.fault`（索引 0，必有）與 `env.esc`（索引 1，有逃脫時），`blk` 的索引隨之移動。

**語意（回到 Linux 的行為）**

- 未映射的存取 → SIGSEGV（SEGV_MAPERR）；PROT_NONE 或權限不符 → SIGSEGV（SEGV_ACCERR）；si_addr 為出錯的位址（跨頁時為末位元組所在頁內的位址）。
- `gdyn-sig-fault`、`gdyn-sig-jitfault` 的期望恢復原樣（不再略過）。
- 已知限制：ELF 段是 RWX（未依 p_flags）；mprotect 只改權限，不做 VMA 分割的權限合併；JIT 的精確位址在守衛失敗時由 `env.fault` 提供（與直譯器相同）。

**測試**

- `prot_test.js`（24 次執行，interp 與 jit 信號、si_code、si_addr 相同）：未映射讀／寫（MAPERR）；PROT_NONE 讀／寫／執行（ACCERR）；唯讀頁寫（ACCERR）；mprotect 後可存取；munmap 後 MAPERR；跨頁讀（末頁未映射）；RW 頁取指令（ACCERR）；保護頁（堆疊旁）push（ACCERR）；escape 路徑（DF＝1 的 rep stosb 交給直譯器，PROT_NONE 頁 ACCERR）。
- `addrspace_test.js`：先以 mmap2 映射 0x90000000，讀寫 interp 與 jit 相同；未映射位址 SIGSEGV。
- 其餘回歸（vma、vma_diff、guest_fs、linux_abi、m4、samples fs／glibc／glibc_dyn 64 runs／pie、chain、x86_subset、workloads、ops／alu16／strdiv／shd／ops_shift8 差異測試）全過。seg_movx16_diff_test 在 ITER=2000 會停住（HEAD 也一樣；隨機 ESP 讓直譯器走過大量垃圾位元組、沒有步數上限），以 ITER=300 通過；此為既有測試問題，未在本次修改。

**速度（prot_bench.js，2M 次迴圈，每次 3 次 32 位元記憶體存取；同一機器、交錯量測三次）**

| 版本 | 直譯 | JIT |
|---|---|---|
| 範圍檢查（HEAD） | 437／447／456 ms | 16／16／14 ms |
| 頁權限表 | 466／473／497 ms | 21／20／23 ms |

- 直譯：約 +5%（在雜訊範圍內）。JIT：約 +40%（超過 15% 的門檻）。
- 成本來源：每次存取多一次位元組載入與比較；32 位元存取一律檢查末頁。優化方向（不降語意）：區塊進入時批次驗證（同一基底、同一頁的連續存取合併）、或一頁快取（TLB 式：記住上次通過的頁號與需求）。尚未實作，待討論。

**未完成**

- 終端機設定說明（`memBytes` 語意）尚未寫入。
- `c0000017`（ntdll 載入失敗）是否消失尚未重測。

## pageProt 可選（預設開；關閉可加速）

**做法**

- `X86Cpu` 選項 `pageProt`（預設 true）；`runElf` 選項 `pageProt` 經 `cpuOpts` 傳給根行程、exec、fork 的 CPU。
- 開：每次存取查頁權限表（Wine 必須開）。關：只做位址範圍檢查（空指標頁與快取區之上仍 SIGSEGV；未映射／PROT_NONE 存取不 SIGSEGV，即 04ef1a3ed 的語意）。取指令的執行權限檢查與翻譯時的執行權限檢查同樣只在開啟時進行。
- JIT：守衛在翻譯時決定（`PP = o.pageProt !== false`），關閉時只發射範圍比較，執行期沒有判斷。
- 終端機：`lli --no-pageprot`（或 `--pageprot=off`）單次關閉；`--pageprot` 或 `--pageprot=on` 單次開啟；全域設定 `advancedSettings.terminal.elfPageProt`（預設 true），設定頁在「32 位元 Linux 程式的客體記憶體」下方（與 `--mem` 同一區），說明文字：「關閉可加速，但未映射／PROT_NONE 存取不會 SIGSEGV，Wine 與依賴保護頁的程式需要開啟」。
- 注意：終端機的 worker 執行的是 `floating-assistant.js` 內嵌的 `FA_WINE_SRC` 副本（由 `scripts/embed-code-ui.js` 產生，再由 `build-assistant.js` 重建壓縮版）。**在重新產生之前，終端機不會看到這次的 linux_abi／JIT 變更（包括 pageProt 選項本身）。** 這一步屬於發版流程，尚未執行。

**測試**

- `prot_test.js` 24 runs（預設開）通過；`prot_off_test.js`（新）8 runs：關閉時未映射讀寫往返、PROT_NONE 存取不 SIGSEGV；空指標頁與 0xfffff000 仍 SIGSEGV；interp 與 jit 相同。
- `samples_glibc_dyn_test.js`：開啟 64 runs 通過（gdyn-sig-fault、gdyn-sig-jitfault 必須通過，knownDivergence 已不存在）；`PAGEPROT=0` 時 60 runs 通過，兩個 sig-fault 案例標示為預期差異（跳過）。
- 其餘 `samples_glibc_test`、`samples_pie_test`、`workloads_test` 支援 `PAGEPROT=0`；兩種模式都通過。
- 預設模式完整回歸全過（prot、prot_off、addrspace、vma、vma_diff、guest_fs、linux_abi、m4、samples fs／glibc／pie、chain、x86_subset、workloads、ops_diff、alu16、strdiv、shd、ops_shift8）。

**速度（同一機器；pageProt 開 → 關）**

| 項目 | 開 | 關 | 差 |
|---|---|---|---|
| prot_bench 直譯（2M 迴圈，三次） | 474／486／495 ms | 484／473／475 ms | 雜訊內 |
| prot_bench JIT（三次） | 20／21／20 ms | 18／18／17 ms | 約 −15% |
| samples_glibc_dyn（整組） | 16.6 s（64 runs） | 13.9 s（60 runs，跳過 4 個預期差異 run） | 約 −16% |
| samples_glibc（整組） | 1.91 s | 1.77 s | 約 −7% |
| samples_pie（整組） | 0.54 s | 0.47 s | 約 −13% |
| workloads_test | 0.139 s | 0.120 s | 太短，只供參考 |

**待辦（每項都要量測前後數字與正確性測試：interp／jit／escape 一致、與 WSL 原生信號行為一致）**

- (0) 信號與開銷量測：部分完成。SIGSEGV 計數（以 `segvSignal` 包裝）：glibc-dyn 整組 10 次，全部 SEGV_MAPERR，位址前幾名 0x123（4 次）、0x40000000（2）、0x0（2）、0xfffff3d4（2）——都來自 gdyn-sig-fault／jitfault 的預期案例。Wine 探針（hello.exe）0 次，因為停在 wineserver 啟動，還沒進入故障路徑。**尚未量測**：SIGFPE、SIGILL、各 fault 的平均耗時、Wine 真正跑到 ntdll 之後的信號次數。
- (1a) 固定絕對位址的存取在翻譯時驗證一次，並以保護版本號（epoch）保護；mprotect／munmap／mremap 影響到該頁就讓依賴的區塊失效（沿用自修改碼失效機制）。
- (1b) 區塊內合併：同基底暫存器、相鄰位移的存取只檢查一次範圍；esp 相關存取（push／pop／call／ret）在區塊進入時驗一次堆疊範圍。
- (1c) rep movs／stos／cmps 整段只檢查一次（目前是每次迭代檢查）。
- (1d) 每個存取點的一頁快取（TLB 式）。
- (2a) 精確例外不重跑整個區塊：每個可能故障的存取點記側表（客體 eip 與暫存器還原方式），故障時直接還原。
- (2b) MAP_GROWSDOWN 堆疊往下成長由主機端直接處理，不上拋信號（Linux 核心也是如此）。
- (2c) 信號框預先配置、sigreturn 快路徑。
- (2) 依 (0) 的結果：SIGSEGV 次數目前很低，(2a)–(2c) **暫緩**，等 (0) 完成並顯示次數高時再做。
- (3) 客體線性記憶體只長到最高映射位址，超出的位址由 wasm 越界陷阱處理。需先實測 Wine 的高位址保留區是否讓這個策略失效；未做。

**未完成**

- 終端機內嵌 `FA_WINE_SRC` 尚未重新產生（見上方注意事項）。
- ntdll `c0000017` 仍未重測（wineserver 啟動問題，HEAD 同樣）。

## 堆疊：移除固定下限，改為 RLIMIT_STACK ＋ guard（修 HEAD 的 guest stack overflow）

**原因**：`push` 與 JIT 的 `stackCheck` 用固定下限（步驟 A 之後＝0xC0000000，mmap 視窗的頂端）判斷溢位。Wine 會把 ESP 切到自己在 mmap 區段配置的執行緒堆疊（位於下限之下），被誤判為「堆疊溢位」（esp＝0x89fd74，eip 0x41bc90 在 ntdll 映像內）。

**改法（Linux 語意）**：
- 移除解釋器 `push32` 與 JIT `stackCheck` 的下限判斷。
- 主堆疊上限＝ RLIMIT_STACK（`runElf` 的 `stackRlimit`，預設 8 MiB）：堆疊區 ＝ `[cacheBase−stackRlimit, cacheBase)`，讀寫。其下方未映射，就是 guard。
- 溢位＝存取落在未映射（或 PROT_NONE）頁 → SIGSEGV（頁權限表，SEGV_MAPERR）。無窮遞迴因此得到 SIGSEGV（信號結束，exit 128+11＝139），不再是 GuestFault。
- `cpu.stackFloor` 保留作記錄；`S[19]` 不再用於判斷。

**測試**：`samples_test` 無窮遞迴改為期望 SIGSEGV（exit 139）；`safety_child` 改為期望 GuestSignal sig 11。以上全部與回歸（x86_subset、chain、prot、prot_off、addrspace、vma、vma_diff、guest_fs、linux_abi、m4、samples fs／glibc／glibc_dyn 64 runs／pie、workloads、差異測試）通過。

**正式探針（HEAD）**：不再出現 stack overflow；走到 `wineboot`（c0000017 已通過）。2e9 單位上限（約 330 秒）內停住，stderr 目前為：`run_wineboot boot event wait timed out`、`load_apiset_dll failed to load apiset: c000000f`。下一個擋點屬於 wineboot／wineserver 的事件等待（fork／wait4 假說待驗證）。

**KUSD 位址與 top-down 的相容性（記錄，不退回 first-fit）**：
- 我們的 loader 補丁把 KUSER_SHARED_DATA 移到 0x00f00000（Wine 的 virtual_alloc_first_teb 會嘗試在 0x7ffe0000 之類的位址映射，失敗時回 c0000018）。
- 3ff9983ae 之前 mmap 視窗只有 2 MB，top-down 把配置擠到視窗頂端，與固定位址的 KUSD／保留區衝突（c0000018）。這是「小視窗＋固定位址衝突」造成的，不是 top-down 本身的語意錯誤。
- 步驟 A 後視窗為 3 GiB（TASK_SIZE 0xC0000000），top-down 的配置落在 0xBFFFF000 附近；Linux 也是 top-down，所以保留 top-down。
- 固定位址的 KUSD 與保留區的相容性（例如 KUSD 位址應納入保留區 VMA，或由 loader 指定的位址應先於 top-down 配置）仍待處理，屬於 wineboot 之後的工作。

## 效能基準套件（samples/bench）

**內容**：`bench.c`（單一 C 檔，八個計算基準）、`build.sh`（靜態 `bench_static`、動態 `bench_dyn`；i686、無 SSE、`-Ttext-segment=0x10000`）、`record_wsl.sh`（WSL 原生記錄 `expected/*.out`）、`bench_run.js`（矩陣：interp／jit（pageProt 開）／jit-nopp（pageProt 關））。二進位與計時檔不進 repo（見 `.gitignore`）。校驗和以 `expected/*.out` 逐位元組比對，計時只供參考。

**基準**：reduce（64 MiB int32 的和／最大最小，步長 1、2、16）、memops（memset／memcpy／memmove 1–64 MiB，含重疊）、image（1920×1080 RGBA 的 3×3 模糊與銳化、灰階、直方圖、雙線性縮放、alpha 混合；`-d N` 只縮減列數）、fixmm（256×256 整數矩陣乘＋定點多項式）、crypto（CRC32、Adler-32、SHA-256 壓縮）、sort（qsort 1M＋篩質數 10M）、strings（strlen／strcmp／memchr 大量呼叫）、hash（開放定址雜湊表插入查詢）。

**x87 缺口（重要）**：目前直譯器與 JIT **完全不支援 x87 浮點**（也沒有 SSE）。原本的 fp 基準在 `fild`（0xdb）處即報 unsupported，所以改為整數定點的 fixmm。浮點基準待 x87 實作後加回。這是 glibc printf／strtod／libm 與 Wine（ntdll 的 fnstenv 等）的硬缺口，列為最優先待辦。

**快速規模（-d 16）結果**：static 與 dyn 各 interp／jit／jit-nopp 共 6 組，校驗和全部與 WSL 原生相同。jit 相對 interp 的加速：reduce 約 45×、image 約 38×、fixmm 約 96×、crypto 約 55×、sort 約 18×、strings 約 22×、hash 約 9×、memops 約 2×。interp 整組約 37–49 秒，jit 約 1.5–2.6 秒。

**限制（待辦）**：(1) 完整規模（-d 1）尚未跑；(2) 無指令計數器，只能報牆鐘，不能報指令／秒；(3) strings 的 strcmp 相等次數全為 0，檢查力偏弱，要改成有相等也有不等的分布；(4) 與 WSL 原生比值需在完整規模下記錄。

## x87 超越函數：限制與選項（2026-12-10）

- **預設 `fpuTrans: 'accurate'`**：fsin、fcos、fsincos、fptan、fpatan、f2xm1、fyl2x、fyl2xp1 以 400 位元定點 BigInt 計算，單次捨入到 64 位元有效數，數學上較準確。
- **與 WSL 原生比對**（`samples/x87/trans_diff.c`，9944 行）：多數結果相同；其餘為末位元差異與 C1／PE 狀態差異。硬體的超越函數不是正確捨入，末位依 CPU 型號而異，因此沒有單一「原生」可完全對齊。
- **選項 `fpuTrans: 'intel'`（低優先，以後做）**：模擬硬體的截斷 π 範圍縮減（大輸入的 fsin 等），目標是逼近特定 CPU 的輸出。尚未實作。
- **影響範圍**（i686 glibc／libm，objdump 掃描）：
  - 不受影響：`sin`、`cos`、`tan`、`sincos`（libm 內沒有 fsin／fcos／fptan／fsincos 指令）。
  - 會受影響：`exp`（`__ieee754_exp` 經 f2xm1）、`log`（`__ieee754_log` 經 fyl2x）、`atan`（經 fpatan），以及 `pow`、`exp2`、`log2`、`log10`、`log1p`、`expm1`、`asinh`、`acosh`、`atanh` 的 finite 變體。
  - 因此程式呼叫這些函數時，末位可能與原生 CPU 不同。這是已知限制，不是 bug。

## BCD（fbld／fbstp）

- 已實作，與原生逐位元組相同（`samples/x87/bcd_diff.c`，73 行，直譯與 JIT）。
- 涵蓋：正負與負零的 fbld；四種 RC 的 fbstp；超出 18 位數與不定值的 IE；PE 與 C1 旗標。
