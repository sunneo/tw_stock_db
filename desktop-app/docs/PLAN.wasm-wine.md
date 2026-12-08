# PLAN：wasm 版類 Wine（ABI 層＋x86→wasm 動態重編譯）

寫於 2026-12-09。範圍依 `docs/DESIGN.TODO.clang-and-wine.md` 的「再次修正」節（以那節為準）：
**只做 wasm 後端，網頁版與桌面版共用；不做原生後端。** 目標是用「相對原生的倍數」逐版量，越接近 1.0 越好。

狀態：W0 之前的基準全部未開始下載；L0 原型已完成（見 §7），數字是子集原型的，不是 Wine 的。

---

## 0. 結論（先看這裡）

1. **主路線：自建「x86 子集翻譯器＋ABI 轉接層」**，以 box86 的做法（熱區塊翻譯＋庫函式轉接）為設計參考，後端只有 wasm。
2. **現成方案只當對照基準，不急著選定。** Boxedwine 是整個 Linux 核心＋Wine 的模擬，很難在它底下插入我們的橋接層；v86 是整台 PC 的模擬，沒有 ABI 層。兩者都得先用 W0 量了再決定（判準見 §3）。
3. **L0 原型已驗證的事**（子集、node、未量原生）：翻成 wasm 的熱迴圈與等價 JS 差不多快（約 1.7–2.3 倍 JS，兩次量測），直譯器慢約 300–540 倍。翻譯、狀態同步、旗標都與直譯器一致（隨機對拍通過）。
4. **需要使用者決定的事**見 §6；下載清單見 §5，**這一批沒有下載任何東西**。

---

## 1. 每一步（W0–W3）

每步都寫「做什麼」「完成標準」「怎麼量」。倍數一律是 **相對原生**：同一段程式、同一台機器、原生以 `-O2` 編成 x86 可執行檔，wasm 版的時間除以原生時間。原生對照還沒建好（見 §5），所以下列目標值都是**目標，未量**。

### W0：基準與現成方案對照（需要下載，等使用者同意）
- 做什麼：
  1. 原生對照：三支小程式（整數求和迴圈、int 矩陣乘、排序）以 `-O2` 編成原生 x86，記錄時間與機器規格。
  2. clang 直接編成 wasm（`--target=wasm32`，不經 x86）：同三支，量 wasm 本身的天花板。
  3. 現成 x86 模擬：Boxedwine 跑同樣的 32 位元 exe（需要下載，見 §5）。
  4. 把 L0 的子集原型量同樣的求和迴圈（已完成：見 §7）。
- 完成標準：上面四列的表填完，每格附機器與設定；沒量到寫「未量」。
- 量法：`docs/BENCH.*.json` 格式；量測前取 `ai-temp\fa-measure.lock`（原子 mkdir，只刪自己建立的鎖）。
- 決定點：Boxedwine 的 wasm 版對求和迴圈的倍數若 **不高於 5 倍** 且它能掛上我們的系統呼叫橋接，就改走「在 Boxedwine 上改」；否則走自建（見 §3）。

### W1：最小 x86（32 位元整數子集）直譯＋熱區塊翻 wasm
- 做什麼（相對 L0 的擴充）：
  1. 指令集擴到 gcc `-O2 -m32` 小程式會用到的：ALU 全套（adc/sbb/imul/mul/div/idiv、移位、旋轉、test、neg、not）、lea、push/pop、call/ret（相對、間接）、所有 jcc、setcc、movzx/movsx、cdq、各種 ModRM＋SIB＋disp。
  2. 區塊鏈結：區塊末端跳到已編譯區塊時直接呼叫，不回分派器。
  3. 旗標活性分析：只寫被後續讀到的旗標。
  4. 非同步編譯：瀏覽器主執行緒的同步 `WebAssembly.Module` 有大小限制，正式版改用 `WebAssembly.compile`。
  5. 自我修改碼：寫進已翻譯範圍時失效該區塊（頁面層級的寫保護或寫入檢查）。
- 完成標準：
  - 上述三支 `-O2 -m32` 程式，直譯與翻譯的輸出位元組一致（逐位元組對拍，每支至少 3 組輸入）。
  - 量測：**熱迴圈翻譯後 ≤ 3 倍原生**（目標，未量）；直譯 ≤ 100 倍（目標，未量）。
- 怎麼量：同一段程式、三組輸入，取中位數；附 `threshold`、編譯耗時、wasm 位元組數。

### W2：DLL 轉接到現有橋接 API（圖形、聲音、輸入、檔案）
- 做什麼：見 §2 對照表。模擬器不模擬 `user32.dll`／`gdi32.dll`／`winmm.dll` 等的內部，而是把 DLL 的匯出函式直接實作成 JS 函式（轉接），內容轉成現有橋接的協定訊息。
- 完成標準：
  - 一支 Win32 小程式（建視窗、畫矩形、收鍵盤、播一段 PCM）在 app 內跑起來，畫面與聲音真的出現；附截圖與音訊 log。
  - 每幀 API 呼叫數與每幀成本量出來（毫秒／幀）。
- 驗證：依 HARNESS「真 Chrome 驗證」規矩，不靠 headless 假裝。

### W3：執行緒、socket、行程
- 做什麼：見 §4。
- 完成標準：
  - 兩個執行緒對共享計數器用 `lock xadd` 加總，結果等於理論值（對拍一百次）。
  - socket 連一個回聲伺服器（經代理），收送位元組一致。
  - 行程：`CreateProcess` 啟動第二個客體程式，能交換一個管道的位元組。
- 量：執行緒數 1/2/4 的加速比（相對原生的同樣程式）。

---

## 2. DLL 轉接到現有橋接 API（對照表）

已用 Grep 讀過的協定（路徑都在 `renderer/src/` 下）：

| 客體 API（Win32） | 現有橋接 | 協定與要點 |
|---|---|---|
| `CreateWindowEx`、訊息迴圈（`GetMessage`／`DispatchMessage`） | `gui/gui_bridge.js` | 程式以 `@gui {...}` 一行一則 JSON 送 `open`／`add`／`set`／`remove`／`close`；頁面回 `click`／`input`／`close` 等事件。視窗最多 4 個（協定上限）。訊息迴圈的「取得下一則」就是等 `gui_host.js` 的事件佇列。 |
| `BitBlt`、GDI 繪圖、`StretchDIBits` | `gui/gui_bridge.js` 的 `draw` 與 `image` | `draw` 每次送整幀 `ops`（`clear`、`rect`…），`image` 註冊圖片名稱再以 `["image",name,x,y,w,h]` 畫。整幀重送，要量每幀位元組數。 |
| `opengl32.dll`（WGL／gl*） | `gui/gui_bridge.js` 的 `glframe` 操作（`cmds` 列表，有 `extern` 指令） | 客體 GL 呼叫要先在 JS 側累積成 `cmds`，再整幀送出。**GL 轉接成本高，要先細讀 `glFrame()` 才能估；這一點未量。** |
| `waveOutOpen`／`waveOutWrite`／`DirectSound` | `gui/audio_host.js` 的 `stream_open`／`stream_queue`／`stream_queued`（16 位元 PCM） | 客體的 PCM 緩衝直接轉 `stream_queue`；`stream_queued` 回報排隊秒數，用來做客體的「等待播放」。 |
| `PlaySound`、短音效 | `audio_host.js` 的 `load`／`play`／`stop` | 整段載入後用聲道播放。 |
| `ReadFile`／`WriteFile`／`CreateFile` | `terminal/fapfs_core.js`（即時 FAP 檔案系統，頁面快取＋寫回） | 客體的路徑映射到 `/mnt/<label>`；沒有即時 mmap，要寫明。 |
| 鍵盤、滑鼠輸入 | `gui_host.js` 的事件佇列（`key`、`frame`、`mouse move` 合併） | 客體的 `GetAsyncKeyState` 要自己維護狀態表。 |
| 計時（`GetTickCount`、`QueryPerformanceCounter`） | `performance.now()` | 注意：瀏覽器計時精度會被降級，遊戲的固定時間步要自己算。 |

**JSPI 的用法**（讀過 `gpgpu/core/kir_host_hooks.js`、`gui/py_worker.js`）：
- 客體呼叫的 host 函式若要「等頁面回覆才回來」（例如 `GetMessage` 等事件、`waveOut` 等待），就必須讓 wasm 堆疊掛起。做法：host import 用 `new WebAssembly.Suspending(fn)` 包起來，客體入口用 `WebAssembly.promising(exportFn)` 呼叫。
- 現有程式已經依賴 JSPI（WebGPU 讀回、Python worker 的 `run_sync`），所以目標瀏覽器已經有要求；但 **Electron 版本是否內建 JSPI 未查到**，W2 開始前要確認。
- 代價：每次掛起都有成本；高頻呼叫（每幀上千次）不能每次都掛起，要批次（`draw` 整幀送出就是為此）。
- 執行位置：客體跑在 Worker 裡（同 `py_worker.js`），因為 Worker 才能用 JSPI 同步等待；頁面負責 DOM 與音訊。

---

## 3. 自建 vs 在現成方案上改

| 項目 | 自建（x86 子集翻譯器＋ABI 層） | Boxedwine（現成，GPL） | v86（現成，BSD-2 主碼） | box86／box64（參考設計） |
|---|---|---|---|---|
| 是什麼 | 只翻 x86 指令，庫函式在 JS 側轉接 | 完整模擬 Linux 核心＋未修改的 32 位元 Wine，x86 也是模擬 | 完整 x86 PC 模擬（BIOS、裝置、磁碟） | 把 x86 動態翻成 ARM 原生，直接呼叫主機原生函式庫 |
| wasm 後端 | 是，本來就是目標 | 有：用 Emscripten 編成瀏覽器版（來源：XDA 摘要、專案 wiki） | 有：GitHub 描述為 x86→wasm JIT（搜尋摘要，未核對原始碼） | **無**（只有 ARM／RISC-V／LoongArch 原生 dynarec） |
| JIT | 有（本計畫要做） | **未查到**是否有 JIT 或只是直譯 | 有（x86→wasm 區塊，搜尋摘要） | 有（但目標是原生） |
| 授權 | 自有 | Boxedwine：GitHub 與 ecosystem 標 GPL-2.0，SourceForge 鏡像標 GPL-3（**互相矛盾，未核對 LICENSE 檔**）；內含 Wine 為 LGPL-2.1+（Wikipedia） | 主碼 BSD-2-Clause；另有 LICENSE.MIT 檔標為 unknown，**第三方元件授權未查** | MIT（搜尋摘要多處標示，**未核對 LICENSE 檔**） |
| ABI 轉接層怎麼接 | 我們控制：DLL 匯出直接是 JS 函式 | 要改 Linux 系統呼叫層（Boxedwine 的 syscall 實作），綁死在它的 Wine 版本上 | 沒有 ABI 層：一切都是 PC 裝置，要在客體 OS 裡接 | 不適用（原生庫） |
| 支援範圍 | 只有我們實作的 API 與 32 位元整數子集 | 整個 Win32 用戶端模擬，但 64 位元與 Direct3D 在網頁版受限（XDA 摘要，未查證） | 任何能在 PC 上跑的 OS，代價是最慢 | 32 位元程式、Linux 主機函式庫 |
| 速度（相對原生） | W1 目標 ≤ 3 倍（未量） | **未量**（W0） | **未量** | 不適用 |
| 主要風險 | 工作量大；子集越大越慢 | GPL 元件只能獨立下載；版本綁定；橋接改不動 | 太重；沒有 ABI 層 | 不能在 wasm 跑 |

**判斷（目前）**：要的是「ABI 層＋熱區塊翻譯＋可替換的 DLL 轉接」，所以主路線自建翻譯器；Boxedwine 只當 **W0 的效能對照與功能對照**，不急著當底座。v86 的 JIT 設計可以參考，但它是整機模擬，不作依賴。

**W0 之後的決定規則**（先寫死，免得事後選）：
- Boxedwine 的 wasm 版在求和迴圈上 ≤ 5 倍原生，**而且**能在它的系統呼叫層掛上我們的橋接 → 評估在 Boxedwine 上改（授權與 GPL 元件存放另議）。
- 否則自建，Boxedwine 只留作功能對照。
- 任何一種都不改變「只有 wasm 後端」的前提。

---

## 4. process／thread／socket 的做法與限制

**執行緒**
- 做法：每個客體執行緒一個 Web Worker，共用同一塊 `WebAssembly.Memory({shared: true})`（需要 `SharedArrayBuffer` 與 cross-origin isolation，COOP／COEP；`py_worker.js` 與 `music/audio_runtime.js` 已有 `crossOriginIsolated` 的判斷可以參考）。
- x86 的 `LOCK` 前綴指令翻成 `i32.atomic.rmw.*`／`cmpxchg`。
- 限制：x86 是 TSO，wasm 的一般讀寫可以重排；只有 LOCK 指令與 XCHG 保證順序，其餘要靠我們在翻譯時對 store 做保守處理（先當成 atomic store 量代價）。
- 限制：不能 `fork`；每個執行緒的堆疊要預先分配在共享記憶體內。

**行程（`CreateProcess`）**
- 做法：不是真行程。啟動新的 Worker＋新的客體記憶體，用 ABI 層的管道（匿名管道用 `MessagePort` 或共享環形緩衝）交換位元組。
- 限制：沒有 `fork`、沒有 `ptrace`、沒有共享的檔案描述符表；子行程看不到父行程的記憶體。這是瀏覽器的硬限制，不是實作問題，要寫進使用者文件。

**socket**
- 做法：瀏覽器沒有原始 TCP／UDP socket，只能經代理。網頁版：WebSocket 代理（客體的 `connect`／`send`／`recv` 轉成 WebSocket 訊息）；桌面版：Electron 主行程（Node）可以開真的 TCP，但要走 IPC，要另外設計。
- 現況：在 `terminal/`、`gui/`、`pybridge/` 找不到現有的 socket 橋接（grep 過，無結果），所以 socket 要從零設計。
- 限制：UDP 廣播、原始 socket、`getaddrinfo` 的 DNS 解析都要由代理代做；代理只能連使用者同意的主機（安全政策，寫進設計）。

---

## 5. 下載清單（這一批**不下載任何東西**，需要使用者同意，由 leader 去問）

| 檔名／項目 | 來源 | 大小 | 授權 | 用途 | 狀態 |
|---|---|---|---|---|---|
| Boxedwine 原始碼與 wasm 建置（或預編版） | github.com/danoon2/Boxedwine | 未查 | GPL-2.0（GitHub）／GPL-3（SourceForge 鏡像），**矛盾，未核對** | W0 功能與效能對照 | 待同意 |
| Boxedwine 內附的 32 位元 Wine 建置 | 隨 Boxedwine 發行 | 未查 | Wine：LGPL-2.1+ | 同上 | 待同意（若 Boxedwine 決定要用） |
| v86 原始碼（參考用，不作依賴） | github.com/copy/v86 | 未查 | BSD-2-Clause；LICENSE.MIT 未核對 | 只讀 JIT 設計，**不下載** | 不需要 |
| box86／box64 原始碼（參考用） | github.com/ptitSeb/box86、box64 | 未查 | MIT（搜尋摘要，未核對 LICENSE） | 只讀 DLL 轉接設計，**不下載** | 不需要 |
| 原生對照的 C 工具鏈 | 本機（未確認是否已安裝 gcc／clang） | — | — | W0 原生基準 | 先確認本機，不需下載 |
| clang 的 wasm32 sysroot | 另一個工人（`docs/PLAN.clang-doom.md`）負責 | 約 100 MB 等級（未查） | LLVM（一般知識，未查：Apache-2.0 with LLVM exceptions） | W0 clang→wasm 基準 | 不在本計畫下載；共用結果 |

規則（照 `DESIGN.TODO` 的 GPL 節）：GPL 元件若要放 `github.com/sunneo/wspi-wasm-assets`，每個元件要附授權全文、對應版本的完整原始碼（或固定提交）、修改部分與建置腳本。**目前不動那個 repo。**

---

## 6. 需要使用者決定的事

1. **是否同意下載 Boxedwine（＋內附 Wine）做 W0 對照？** 大小與 GPL 版本未查到，同意後先查大小與授權檔再下載。
2. **Boxedwine 的授權說法矛盾（GPL-2 vs GPL-3）**：要不要在 W0 之前核對它的 LICENSE 檔（我可以用網頁讀取，不下載）？
3. **瀏覽器與 Electron 的 JSPI 支援**：目標最低版本是什麼？Electron 版本是否內建 JSPI 未查到。
4. **是否接受 socket 只走代理（網頁版）**：這會改變「同一套程式在網頁與桌面行為一致」的程度。

---

## 7. L0 原型（已完成，不需下載）

位置：`renderer/src/winewasm/`

- `wasm_emit.js`：最小 wasm 二進位編碼器（LEB128、區段、匯入記憶體、一個 `() -> i32` 函式）。
- `x86_subset.js`：x86 子集解碼＋直譯器＋基本區塊掃描（指令集見檔頭）。
- `x86_jit.js`：熱區塊翻成 wasm；區塊自迴圈留在 wasm 內（`br_if`）；末端以 `select` 選跳躍目標；旗標 ZF SF CF OF 每次區塊結束全寫回（沒有活性分析）。
- `x86_subset_test.js`：39 個斷言，全部通過。內容：旗標真值表（已知值）、求和迴圈（直譯＝JIT＝JS 參考，狀態與記憶體都一致）、寫記憶體的迴圈、15 種 ALU／mov／分支組合的隨機對拍（每組 200–300 次，並確認確實有編成 wasm）、不支援指令要丟出。
- `bench_l0.js`：量測，結果寫到 `docs/BENCH.wasm-wine-l0.json`。

**量測（同一台機器，求和迴圈，每圈 4 條客體指令）**

| 後端 | 兩次量測的 ns／客體指令 | 相對等價 JS |
|---|---|---|
| 等價 JS（`refSum`，V8） | 0.08 | 1.0× |
| 直譯器（子集） | 24.8／43.2 | 約 300–540× |
| wasm 翻譯（熱迴圈在 wasm 內） | 0.19／0.14 | 約 1.7–2.3× |

- 編譯：1 ms，wasm 位元組 441，失敗 0。
- 正確性：三者結束狀態一致（`correct: true`）。
- **沒有量原生 x86**：這台沒有編好的原生對照，所以上表只能比「等價 JS」。W0 補上原生後，才能寫出真正的「相對原生倍數」。
- 直譯器兩次差很大（約 1.7 倍），寫進報告；JSON 檔是第二次（持鎖）的結果。

**L0 的限制（照實寫）**
- 只有 32 位元整數子集，沒有 SIB、沒有 call／push／pop、沒有乘除、沒有 setcc。
- 旗標全寫回、沒有活性分析；自我修改碼不處理；客體越界在直譯器會丟錯，在 wasm 會 trap，兩者行為不完全相同（L0 不測越界）。
- 同步編譯在瀏覽器主執行緒受限（§1 W1 已列）。
- 量到的是「子集＋手寫迴圈」，**不能推論到完整 Wine 或遊戲**。

---

## 8. 與其他工作的界線

- `renderer/src/clang/`、`docs/PLAN.clang-doom.md`：clang／Doom 工人負責，本計畫不碰。
- `renderer/src/group_train/`：群組訓練工人負責，本計畫不碰。
- `floating-assistant.js`、`main.js`、`preload.js`：本計畫不改。
- 沒有 push、沒有發版、沒有啟動 app GUI。
