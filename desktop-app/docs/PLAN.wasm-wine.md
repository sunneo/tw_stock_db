# PLAN：wasm 版類 Wine（ABI 層＋x86→wasm 動態重編譯）

寫於 2026-12-09。範圍依 `docs/DESIGN.TODO.clang-and-wine.md` 的「再次修正」節（以那節為準）：
**只做 wasm 後端，網頁版與桌面版共用；不做原生後端。** 目標是用「相對原生的倍數」逐版量，越接近 1.0 越好。

狀態：W0 之前的基準全部未開始下載；L0 原型已完成（見 §7），數字是子集原型的，不是 Wine 的。

---

## 0A. 定案順序與三層架構（2026-12-09，使用者定案）

使用者原話（leader 轉述）：「好，linux abi dynarec wasm先，然後是windows abi wine wasm 的dynarec」。順序：**先 Linux ABI＋wasm dynarec，之後才是 Windows ABI／Wine 的 wasm dynarec。** 本節以下的 Linux 步驟是現在要做的；Windows 的 W0–W3（§1 起）排在後段，仍保留計畫。

**三層：**

1. **與作業系統無關的 x86 → wasm dynarec 核心**（之後 x86-64 也在這層）。解碼、直譯、熱區塊翻譯、旗標、CPU 狀態區。核心只知道三件事：客體記憶體、狀態區、中斷（x86 的 `int n`，x86-64 的 `syscall`）要交給外面。**核心不含任何 Windows 或 Linux 的假設。** L0 已實作：`renderer/src/winewasm/x86_subset.js`、`x86_jit.js`（掛鉤是 `onInt(vec, cpu)`）。
2. **ABI 層**，兩個 OS 各一個，都只把系統呼叫或 DLL 呼叫翻成橋接 API：
   - **Linux**（先做）：ELF 載入（PT_LOAD；動態連結、TLS 不做）、初始堆疊（argc／argv／envp／auxv）、系統呼叫（i386 用 `int 0x80`，x86-64 用 `syscall`）。檔案 → fapfs；行程 → 新 Worker（無 fork）；執行緒與 futex → Worker＋共享記憶體＋`Atomics.wait／notify`；mmap → 預先配置的 wasm 記憶體區段；signal → 同步 trap 轉 SIGSEGV／SIGILL；socket → 代理。
   - **Windows**（後段）：PE 載入、IAT、DLL 轉接（見 §0B）。
3. **現有橋接 API**：`gui/gui_bridge.js`（視窗、繪圖、事件）、`gui/audio_host.js`（PCM 串流）、`terminal/fapfs_core.js`（檔案）、`gui/gui_host.js`（事件佇列）。Linux 的 write 到 fd 1／2 目前是 JS sink，之後接終端機輸出。

## 0B. Windows 的兩條路（後段才做，這裡先比較）

| 項目 | 路 A：未改的 Wine 跑在 Linux ABI 上（Boxedwine 做法） | 路 B：直接做 DLL 轉接（box86 的庫轉接思路） |
|---|---|---|
| 做法 | Linux ABI 能跑 Wine 後，Wine 自己的 ntdll／kernel32 在模擬裡執行 | PE 載入，匯入表指向 JS 實作的 DLL 函式，不模擬 DLL 內部 |
| 工作量 | Linux ABI 要先很完整（mmap 大量、futex、信號、socket 全要）；Wine 本身是大程式，相容性追不完 | DLL 函式一個一個做；範圍由使用者的程式決定 |
| 速度 | 慢：Wine 的程式碼也被翻譯，且 Wine 的 SEH、APC、同步原語走信號與 futex 路徑 | 快：圖形、聲音、輸入直接接橋接，不翻 DLL 內部 |
| 相容性 | 高（Wine 的 API 覆蓋廣） | 低，只有實作過的 API 能跑；缺的 API 要在載入時報清楚 |
| 依賴 | Wine 的 GPL/LGPL 元件（授權與存放另議） | 無 Wine 程式碼 |
| 風險 | 效能與除錯成本都大，且 Wine 版本綁死 | DLL 介面細節多（呼叫慣例、結構體佈局） |

**建議：Windows 以路 B 為主，路 A 只當 W0 的對照基準。** 理由：路 B 比較快，符合「趨近原生」的目標；路 A 把 Wine 這個大程式也放進 dynarec，效能天花板會被拉低。但路 A 要的 Linux ABI 與路 B 要的檔案、執行緒、信號 ABI 大部分重疊，所以 **先做 Linux ABI 不浪費**。

**為什麼 Linux 先做（你沒有查到理由不該如此，我照這個順序）：**
- 靜態連結的 ELF 沒有載入器與動態連結的複雜度，能單獨驗證「dynarec＋系統呼叫邊界」，出錯時好查。
- Linux 的 ABI 小而規格清楚（號碼、暫存器慣例、errno），測試可以只用位元組組出來，不需要工具鏈。
- 之後的 Windows 路 B 也要處理檔案與執行緒，那些 ABI 層的實作可以先在 Linux 上驗證。

## 0D. OpenGL／Direct3D 是目標，Boxedwine 只拿來比效率（2026-12-09 使用者定案）

使用者原話：「opengl, d3d是我們要攻破的，這邊我們只用來比較效率」。

- **OpenGL（opengl32、gl*）與 Direct3D（d3d8／d9／11 等）要支援。** 這是本計畫的目標，不是「不做」的範圍。Boxedwine 網頁版不支援它們（readme 寫明：不能轉成 WebGL），那是 Boxedwine 的限制，不是我們的。
- **轉接路線**：OpenGL 呼叫累積成 `gui/gui_bridge.js` 的 `glframe` 命令列表（有 `extern` 指令），整幀送出；Direct3D 要先決定轉到 WebGL2 或 WebGPU（`gpu/` 目錄已有 WebGPU 與 WebGL2 的路線，見 `renderer/src/gpgpu/core/kir_host_hooks.js` 的退路順序）。這一層（D3D→WebGPU 的著色器轉換）工作量大，要在 W2 之後另外規劃，目前只列為目標。
- **Boxedwine 的角色**：只做效率與功能對照。對照時只能用它「能跑」的工作負載（整數迴圈、不含 GL／D3D 的 Win32 程式）；對需要 GL／D3D 的工作負載，Boxedwine 的結果寫「不適用（它不支援）」，不寫成 0 或失敗。
- **圖形後端的選擇（使用者 2026-12-09 定案）：哪個快就哪個優先，並採用 cudaweb 的逐層退路。**
  - 優先順序：WebGPU（若環境支援且通過探針）→ WebGL2 → 純 JS 墊片（與 `kir_host_hooks.js` 的退路一致）。哪一層快由實測決定，不預設 WebGPU 一定快；量測要在真 Chrome 做（HARNESS：內建瀏覽器沒有 WebGPU）。
  - 每一層失敗都記一行原因再往下退，不得直接跳到最後一層；選定的後端與退路原因寫進執行日誌。
  - 探針：第一次使用某後端時跑一個小的固定測試（固定輸入，與參考結果比對），不合格就算該層失敗往下退（同 HARNESS 的「探針要夠強」規矩）。
  - 完成標準：WebGPU、WebGL2 各跑同一組 OpenGL 呼叫序列，量每幀時間，寫入 `docs/BENCH.*.json`；未量的層寫「未量」。
- **W0 的決定規則不變**（§3）；但比較的基準只來自不含 GL／D3D 的程式，因為那是唯一可以兩邊都跑的。


## 0E. dynarec 的快取單位（2026-12-09 使用者指示）

使用者原話（leader 轉述）：「dynarec應該是用function, basic block, compound block等跳躍點單位作為一個快取單元」。

**快取鍵一律是「跳躍點」的客體位址**（jcc／jmp 的目標、call 的目標、call 之後的返回點、int 之後的位址）。三種快取單元，由小到大：

1. **基本區塊（basic block）**：從跳躍點開始，到下一個控制轉移（jcc、jmp、call、ret、int）為止。**已實作**（L-M2）：每個基本區塊一個 wasm 函式，由分派器呼叫。
2. **複合區塊（compound block）**：從一個跳躍點出發，沿著**靜態**跳躍（直接的 jcc／jmp 目標、fall-through）可達的所有基本區塊，合成**一個** wasm 函式；函式內用 `loop` ＋ `br_table` 依目標分派，只有到了**動態**目標（ret、間接跳躍）或區域外才離開。熱迴圈與小型條件分支因此整段留在 wasm 裡。**未實作。**
3. **函式（function）**：從 call 目標出發，靜態呼叫圖（call 的直接目標）與各自的複合區塊；call 之後的返回點也是跳躍點，屬於同一函式。**未實作。**

**串接（chaining）**：區塊結束時如果目標是靜態的，直接呼叫目標單元（同一 wasm 模組內用 `br`／直接 `call`，跨模組用 table），不回 JS 分派器。這是 fib 58× 的主因：目前每次 call 與 ret 都回分派器（一次 Map 查詢＋一次 JS→wasm 呼叫）。

**動態目標（ret、間接 jmp／call）**：用一張「跳躍點位址 → wasm table 索引」的表；命中就 `call_indirect`，未命中才回分派器翻譯。ret 的返回位址是動態的，所以 ret 快路徑靠這張表；遞迴（fib）每次 ret 都走這裡。

**失效**：自我修改碼寫進已翻譯範圍時，失效該頁面涵蓋的所有單元（頁面粒度）；失效後重新翻譯，不沿用舊的串接。

**持久化（之後）**：快取鍵＋客體程式的雜湊＋翻譯器版本，存在 IndexedDB；版本不符就丟棄。

**分步（L-M2b，接在目前的 L-M2 之後）：**
- **B1 串接（已完成，2026-12-09）**：靜態跳躍（jmp／jcc 目標、fall-through）與 call rel32 經由共用 funcref table 直接呼叫目標區塊，不回分派器；ret 與 int 仍回分派器（ret 目標是動態的）。遞迴深度上限 200，超過才回分派器。測試：`chain_test.js`（25 斷言，互相跳躍的兩個區塊，直譯＝JIT，兩區塊都已發佈到 table；另有 chain:false 對照）；既有 2133＋39＋11 斷言全部通過。量測見下方 B1 前後表。
- **B2 複合區塊（已完成，2026-12-09）**：一個進入點 = 一個 wasm 函式，沿靜態可達的區塊（jcc／jmp 目標與 fall-through、call 的目標與返回點）合成，最多 32 個區塊（超過的視為區域外）。暫存器與旗標留在 wasm 區域變數；函式內以 `CUR`（目前 eip）＋ `loop` 分派，區塊內的跳躍只改 CUR 再回 loop，不寫回狀態、不做 wasm 呼叫（實作用 if 鏈，未用 `br_table`）。**只在離開時寫回**：區域外目標、系統呼叫（int 直接回分派器）；離開後走 B3 返回快取（`dynChain`）。
  - **返回與 B3 的搭配**：call／ret 的返回點若也在本函式內，就直接在 loop 裡接續，所以 fib 整段遞迴不離開 wasm 函式；返回點不在本函式內才離開、交給 B3 返回表。間接 call 同樣先在 loop 裡比對。
  - **旗標活性分析**：在指令圖上做反向資料流（離開點與不確定的目標視為「所有旗標都活」），每個算術指令只算之後會被讀到的旗標。
  - **自我跳躍**：區塊跳回自己的起點時，在本區塊的 if 裡包一層 loop，`br 0` 重跑本體，不經過分派。這一項是必要的：沒有它，sum 從 0.14 退到 0.25 ns。
  - 測試 `b2_test.js`（60 斷言）：40 區塊的程式在第 32 區塊離開，旗標跨過離開點（K=32 與 K=33 兩種）；系統呼叫在複合區塊中途，handler 看到寫回後的 eax、旗標保留；間接 call 的目標在內部；200 個隨機多區塊程式的差分模糊測試（直譯＝翻譯，暫存器與旗標）。
  - 突變檢查：把所有旗標計算拿掉、或把離開點視為「不讀旗標」，`b2_test.js` 都會失敗。
  - 完成標準：sum、mem ≤ 3 倍原生，fib ≤ 5 倍原生，**三項都達成**（見下方四欄表）。
- **B3 返回表（部分完成，2026-12-09）**：`ret` 與間接 `call`（FF /2）改查返回快取（直接映射，256 項，放在狀態區之下，項目是 {eip, 表索引}），命中才 `call_indirect`；未命中、位址被客體改寫、或深度超過 200 都回分派器。測試 `b3_test.js`（17 斷言）：返回位址被改寫、3000 層深遞迴、互遞迴、間接 call，直譯＝翻譯。**未做**：函式層級（B2 複合區塊）翻譯。完成標準「fib ≤ 5 倍原生」**未達成**，見下方三欄表。
- **B4 失效與持久化**：完成：自我修改碼測試通過；第二次啟動快取命中（未量）。

**目前實測的差距（L-M2 量測，見 §0C）**：JIT sum 3.6×、mem 6×、fib 58× 原生 asm。sum 與 mem 的差距主要來自 wasm 本身與 flag 寫回（B2、活性分析）；fib 的差距來自分派器（B1、B3）。

**B1 前後量測（`bench_l2.js`，同一組三負載；ns／客體指令，中位數［最小–最大］，倍數＝JIT／原生 asm，同一次執行內的基準）：**

| 負載 | 原生 asm（前／後） | JIT（前） | JIT（後） | 倍數（前 → 後） |
|---|---|---|---|---|
| sum | 0.088 → 0.060 | 0.318 [0.291–0.328] | 0.153 [0.143–0.200] | 3.63× → 2.55× |
| mem | 0.066 → 0.092 | 0.392 [0.385–0.411] | 0.241 [0.238–0.306] | 5.98× → 2.62× |
| fib | 0.149 → 0.153 | 8.606 [8.215–9.022] | 4.823 [4.439–5.364] | 57.6× → 31.5× |

- 量測條件：負載前後 CPU 佔用 16.9% 與 38.1%（前次 30.2%／33.2%），原生基準本身有明顯漂移（mem 0.066→0.092），所以**比較以倍數為準，絕對數字只看趨勢**。鎖 `ai-temp/fa-measure.lock` 由腳本取得與釋放，結束後已不存在。
- 結論（照實寫）：
  - sum、mem 的 JIT 絕對時間都下降，倍數落在 2.5–2.6×，**達到 L-M2 的目標（≤ 3×）**；但這是在負載漂移的條件下量的，應在更安靜的機器上再確認。
  - fib 從 58× 降到 31×，**沒有達到 B3 的目標（≤ 5×）**，這是預期中的結果。原因：B1 只串接靜態的 call；每次 ret 的目標是動態的，仍然回到分派器（一次 Map 查詢＋一次 JS→wasm 呼叫），而 fib 的熱路徑幾乎全是 call／ret。因此 B3（返回位址表＋call_indirect）是 fib 的下一步，本次**未擴大做 B2、B3**。

**L2／B1／B3 三欄對照（`bench_l2.js`；JIT 絕對時間，ns／客體指令，中位數［最小–最大］；倍數＝JIT／原生 asm，同一次執行內）：**

| 負載 | L2（cfbed5c16） | B1（455b608d8） | B3（3 次量測中位數） |
|---|---|---|---|
| sum | 0.318 [0.291–0.328]，原生 0.088，3.63× | 0.153 [0.143–0.200]，原生 0.060，2.55× | 0.142 [0.137–0.148]，原生 0.056，2.5×（3 次倍數 2.48–2.51） |
| mem | 0.392 [0.385–0.411]，原生 0.066，5.98× | 0.241 [0.238–0.306]，原生 0.092，2.61× | 0.223 [0.215–0.240]，原生 0.053，≈4.2×（3 次 4.09–4.32） |
| fib | 8.606 [8.215–9.022]，原生 0.149，57.6× | 4.823 [4.439–5.364]，原生 0.153，31.5× | 4.361 [4.192–4.888]，原生 0.132，≈33×（3 次 33.1–33.4） |

- 量測條件：每次都用 `ai-temp/fa-measure.lock`（mkdir），量完即釋放；量前沒有發版或建置在跑（檢查過行程：只有 dev server）。v665 發版的狀態無法從共享筆記確認，只能以「沒有建置行程」判斷。
- 結論（照實寫）：
  - **sum 仍在 2.5× 內**，與 B1 相同，沒有再改善（B1 已經吃到串接的好處）。
  - **mem 的絕對時間幾乎不動**（0.241 → 0.223，約 7%）；倍數從 2.6× 變成 4.2×，主因是**原生基準本身變快**（0.092 → 0.053），不是翻譯變慢。以倍數看，mem 不再達到 ≤3×。
  - **fib 沒有達到 ≤5×**：絕對時間 4.82 → 4.36，只快約 10%。量測：整個 fib 執行只進分派器 908 次（指令數 458,506），所以**分派器不是瓶頸**；返回快取也確實命中。真正的成本是**每個區塊進出都要把 12 個暫存器槽與旗標整批讀寫**（區塊很小，約 5 條指令），這要靠 B2 的活性分析或跨區塊保留暫存器在 wasm 內才能降下來。這是推論，尚未用逐項剖析證實。
  - 因此 B3 的返回表是必要的，但**單靠它到不了 ≤5×**；下一步應先做 B2（跨區塊不回寫暫存器）再回來量 fib。

**L2／B1／B3／B2 四欄對照（`bench_l2.js`；JIT 絕對時間，ns／客體指令；倍數＝JIT／原生 asm，同一次執行內；B3、B2 為 3 次量測）：**

| 負載 | L2（cfbed5c16） | B1（455b608d8） | B3（e7c49ad43） | B2（本次，3 次） |
|---|---|---|---|---|
| sum | 0.318，原生 0.088，3.63× | 0.153，原生 0.060，2.55× | 0.139–0.148，原生 0.056，≈2.5× | 0.130–0.136，原生 0.058–0.069，≈2.2× |
| mem | 0.392，原生 0.066，5.98× | 0.241，原生 0.092，2.61× | 0.220–0.230，原生 0.051–0.054，≈4.2× | 0.107–0.140，原生 0.054–0.062，≈2.0× |
| fib | 8.606，原生 0.149，57.6× | 4.823，原生 0.153，31.5× | 4.32–4.39，原生 0.130–0.133，≈33× | 0.505–0.578，原生 0.136–0.147，≈3.8× |

- **B2 的完成標準全部達成**：sum、mem ≤ 3×，fib ≤ 5×。
- **原生基準的漂移**：各欄的原生 asm 數字不同（mem 在 B1 與 B3 之間從 0.092 變到 0.053），所以倍數跨欄比較時要看絕對時間。B2 的 JIT 絕對時間在三項都是最低。
- 量測條件：每次都用 `ai-temp/fa-measure.lock`（mkdir），量完即釋放；量測前沒有建置在跑。
- 過程中的一個反例（照實寫）：第一版 B2 沒有自我跳躍的 loop，sum 從 0.14 退到 0.25 ns（倍數 4.2×）；fib 反而從 4.4 降到 0.53。加上自我跳躍後 sum 回到 0.13 ns。

**安全性：不卡死（2026-12-09，使用者指示「dynarec 也是要避免有卡死的可能性」）**

- **燃料**：狀態區 slot 14。每次外層分派迴圈、自我跳躍的迴圈頭、直譯的每條指令扣 1；扣完時把「還沒開始的下一個區塊」寫進 RES，帶著完整暫存器／旗標寫回狀態區後離開。`runSlice(eip, budget)` 回傳 `{eip, reason}`，reason 為 `halt`／`budget`（額度用完，可續跑）／`stopped`（外部要求停止）。`run()` 保留原語意（跑到 HALT；被停止就丟 GuestFault）。非共享記憶體時 JIT 把燃料放在區域變數、離開時才寫回（見下方「燃料的成本」）。
- **停止**：`requestStop()` 寫入停止值。`shared: true`（SharedArrayBuffer，需要跨來源隔離）時，wasm 用原子的 `rmw.sub` 扣燃料，停止值不會被覆蓋；Worker 執行緒寫入後，下一個迴圈回邊就停下（測試用 150 ms 的 Worker，約 200 ms 內停）。沒有共享記憶體的環境靠燃料切片：呼叫端每切片讓出事件迴圈。
  - **app 端最後防線（應用層，本次未接線）**：執行應該放在 Worker 裡，外部 Ctrl+C 優先用共享旗標，不行就 `Worker.terminate()`。
- **堆疊**：客體 ESP 下限 `stackFloor`（預設 0x8000）。直譯 push 超過下限丟 GuestFault（"guest stack overflow …"）；JIT 在 push／call 前檢查，超過就 trap，trap 轉成同樣的 GuestFault。無限遞迴因此有明確錯誤，3000 層的深遞迴仍在下限內正常完成。
- **上限**：翻譯快取 `maxCompiled`（2048），超過就清空重來（`flushCache()`）；同一進入點最多 `maxCompilesPerEip`（4）次真正翻譯，之後永遠交給直譯；單一複合區塊最多 32 個基本區塊、1024 條指令；解碼快取上限 65536；eip 必須在客體 RAM 之內，否則 GuestFault（"outside guest RAM"）。無效指令在進入點報錯，在中間的區塊則排除，執行到才報 unsupported。
- **已知限制（照實寫）**：沒有自我修改碼偵測，改寫過的程式碼不會失效，結果可能不一致；但上限保證它不會無限重翻或卡死。
- **測試** `safety_test.js`（父）＋ `safety_child.js`（子行程，每個案例 20 秒逾時，卡死就算失敗）：11 個案例——無限迴圈、條件自我迴圈、互跳、無限遞迴、中間與進入點的無效指令、越界跳躍、Worker 外部停止、快取清空、翻譯次數上限、2000 條指令的超大區塊。
- **燃料的成本（同一次量測，JIT 中位數，ns／客體指令；原生基準在旁）**：

| 負載 | B2（committed） | 燃料 v1（記憶體） | 燃料 v2（本次，區域變數） |
|---|---|---|---|
| sum | 0.136（原生 0.062，≈2.2×） | 0.170（原生 0.062，≈2.7×） | 0.137（原生 0.060，≈2.3×） |
| mem | 0.110（原生 0.057，≈1.9×） | 0.227（原生 0.069，≈3.3×） | 0.148（原生 0.059，≈2.5×） |
| fib | 0.598（原生 0.147，≈4.1×） | 0.817（原生 0.161，≈5.1×） | 0.684（原生 0.168，≈4.1×） |

- 結論（照實寫）：v2 的燃料檢查讓 sum 幾乎沒有成本、fib 約 +14%、mem 約 +35%（mem 的迴圈頭最密集）。三項的倍數仍在 2.5× 以內、fib 4.1×，都在既有目標內；但 mem 的絕對時間明顯變慢。**下一步**：mem 的成本來自每個分派頭的比較鏈；可以把區塊分派改成 br_table，或把燃料檢查只放在真正的回邊（而不是每次分派）。這兩項還沒做。

## 0C. Linux ABI 分步（現在做）

每步：做什麼、完成標準、怎麼量。倍數相對原生＝同一程式用 `gcc -m32 -static -O2` 編成原生在同一台機器跑。目標值都是**未量**。

- **L-M1：靜態 ELF、write／exit（已完成，L0）。** 測試用位元組組出 ELF（`linux_abi_test.js`，11 斷言）：write(1)、壞 fd 回 -EBADF、未知號碼回 -ENOSYS、exit(7)。完成標準：輸出、結束碼、系統呼叫序列，直譯與 wasm 翻譯完全一致（已通過）。
- **L-M2：指令集擴充到 nolibc 小程式。** 做 ALU 全套（adc／sbb／imul／mul／div／idiv、移位旋轉）、SIB 與各種 disp、call／ret／push／pop、所有 jcc、setcc、movzx／movsx、cdq、lea。完成：三支小程式（整數計算、字串處理、排序）直譯＝翻譯的輸出位元組一致，每支三組輸入。量：熱迴圈翻譯 ≤ 3 倍原生（目標，未量）。
- **L-M2 狀態（2026-12-09）：程式、測試與量測都已完成。** 目標（JIT ≤ 3 倍原生）未達成，見下表。 已實作：全部 jcc（14 種條件，去掉 PF 相關）、call rel32、push／pop；三種負載 `sum`（整數迴圈）、`mem`（K 輪記憶體讀寫）、`fib`（遞迴 call／ret）。測試 `workloads_test.js` 2133 斷言通過（直譯＝JIT＝JS 參考）。原生：`i686-w64-mingw32 gcc 15.2 -m32 -O2`；`asm` 模式執行同一份機器碼，`c` 模式是等價 C。量測腳本 `bench_l2.js` 已執行（鎖釋放後，2026-12-09 約 02:15）。結果見下表與 `docs/BENCH.wasm-wine-l2.json`。
  - 倍數表（ns／客體指令的中位數，範圍為 5 次試驗的最小～最大；倍數＝該後端／原生 asm）：

| 負載 | 動態指令數 | 原生 asm（基準） | 原生 C -O2 | wasm 翻譯 | 直譯器 | JS 參考 |
|---|---|---|---|---|---|---|
| sum（整數迴圈） | 8,000,007 | 0.088 [0.081–0.090] ／ 1.00× | 0.073 [0.070–0.074] ／ 0.84× | 0.318 [0.291–0.328] ／ 3.63× | 43.370 [36.427–46.617] ／ 494.83× | 1.095 [0.091–1.331] ／ 12.50× |
| mem（記憶體讀寫） | 1,843,507 | 0.066 [0.062–0.068] ／ 1.00× | 0.061 [0.059–0.064] ／ 0.92× | 0.392 [0.385–0.411] ／ 5.98× | 45.106 [39.108–47.373] ／ 687.30× | 0.332 [0.203–0.387] ／ 5.06× |
| fib（遞迴 call／ret） | 458,506 | 0.149 [0.146–0.153] ／ 1.00× | 0.089 [0.087–0.094] ／ 0.59× | 8.606 [8.215–9.022] ／ 57.63× | 39.517 [37.694–40.651] ／ 264.62× | 0.474 [0.454–0.507] ／ 3.17× |

  - 量測條件：Intel Core Ultra 7 155U（14 邏輯處理器）；量測前後總 CPU 佔用 30.2% 與 33.2%，其他行程單一都在 4% 以下；`ai-temp/fa-measure.lock` 由腳本取得與釋放；每個後端 5 次試驗、每次至少約 200 ms，中位數與範圍（最小–最大）。
  - 結論（照實寫）：
    - **目標未達成。** L-M2 的目標是 JIT 熱迴圈 ≤ 3 倍原生；實測 sum 3.63×、mem 5.98×，fib 57.6×。
    - **fib 慢的原因**：每次 call 與 ret 都回到 JS 分派器（一次 Map 查詢＋一次 wasm 呼叫）；區塊之間沒有直接串接。這是 L-M2 之後要解的第一個問題（區塊串接與 call／ret 的直接跳躍）。
    - **直譯器**：sum 約 494×、mem 約 687×、fib 約 265× 原生 asm。
    - **原生 C**：sum 與 fib 用 gcc -O2 時一開始會把純函式呼叫提到迴圈外（得到 0.000 ns），已改成用 volatile 讀取參數，之後才是真實執行時間（見 `native_runner.c`）。
    - **JS 參考 sum 的離散很大**：5 次試驗為 0.091、0.254、1.095、1.163、1.331 ns。前一次量測（N=1e8 的同一迴圈）是 0.08 ns，兩者差一個數量級。原因未查明（可能是 V8 的最佳化時機，與 N 的大小有關）；表中的 JS 數字不能當可靠基準，需要另外查。
    - 同一份機器碼在原生 asm 的離散很小（sum 0.081–0.090，mem 0.062–0.068，fib 0.146–0.153），所以相對倍數是可信的；JS 那一列的離散則不可信。
  - 量測時要記錄：本機其他行程的 CPU 佔用（腳本前後各取一次）、原生執行器與 gcc 版本、機器（Intel Core Ultra 7 155U，14 邏輯處理器）。
  - 原生 C 不是同一份指令流，只是同樣工作的參考；原生 asm 才是「同一份指令流」的基準。
- **L1：真的 32 位元 Linux 小程式在直譯與翻譯上執行（2026-12-09，已完成，見下段）。**
- **L-M3：一般系統呼叫（2026-12-09，已完成，見下段；接 fapfs 與終端機接線未做）。** read／open／close／fstat／lseek／getcwd（接 fapfs）、brk／mmap／munmap（固定上限的區段）、getpid、gettimeofday／clock_gettime、nanosleep。完成：小程式讀寫 `/mnt/<label>` 下的檔案，內容一致。
- **L-M4：執行緒與 futex。** clone（含 CLONE_VM）→ Worker＋共享記憶體；futex WAIT／WAKE → `Atomics.wait／notify`；x86 的 LOCK 前綴 → `i32.atomic.rmw.*`。完成：兩執行緒對共享計數器 lock xadd 加總，結果等於理論值，連續 100 次。
- **L-M5：信號。** rt_sigaction；同步 trap（越界、非法指令）投遞 SIGSEGV／SIGILL 給客體 handler；kill 自己。完成：客體 handler 收到 SIGSEGV 並能用 longjmp 離開。非同步信號只支援自己送給自己的情況（瀏覽器沒有真的信號）。
- **L-M6：socket。** i386 的 socketcall（102）與 socket 系統呼叫 → 代理（網頁版 WebSocket；桌面版 Electron 主行程另議）。完成：回聲伺服器收送位元組一致。
- **L-M7：x86-64 後端。** REX 前綴、64 位元暫存器（wasm i64）、`syscall` 指令；ABI 層換暫存器慣例。完成：L-M2 三支程式的 x86-64 版一致。
- **之後：** Windows 後段（§1 的 W0–W3，以及 §0B 的路 B）。

**L1 狀態（2026-12-09）：** 程式在 `renderer/src/winewasm/samples/`，原始碼與 WSL 編出的 ELF 都在裡面。

- 編譯：WSL（Ubuntu-22.04，gcc 11.4）`gcc -m32 -static -nostdlib -ffreestanding -O2 -fno-pic -march=i686 -mno-sse -mno-mmx`，入口與 `int 0x80` 包裝在 `nolibc.h`（`build.sh`）。連結位址 0x10000（預設的 0x08048000 超過 1 MiB 客體記憶體）。
- 三支：`intcalc`（argv[1]：乘、除、模、移位、旋轉、變動位移次數）、`strproc`（stdin：大小寫轉換、wc 式統計、逐行反向）、`sort`（stdin：以 brk 配置陣列、遞迴快速排序）。
- 基準：`record_wsl.js` 在 WSL 原生執行 `cases.json` 的九個案例（每支三組輸入），把 stdout 與結束碼存進 `expected/`。
- 指令清單（`objdump -d` 的助記詞，三支合計）：mov（含 movb、movl、moffs）、lea、xor、sub、add、and、cmp、test、inc、dec、incl、push、pop、call、ret、jmp、jcc（jne je ja jbe jg jle jl jge jns）、imul、mul、neg、shl、shr、sar、ror、setbe、sbb、cmovs、cmovle、movzbl、movsbl、xchg、nop、int、hlt。ALU 全套（含 or、adc）也已解碼。清單內的都有直譯與翻譯，只有 hlt 例外：翻譯會退回直譯，直譯執行時丟錯（程式不會執行到它）。
- 系統呼叫：1 exit、252 exit_group、3 read（只支援 fd 0）、4 write（fd 1、2）、45 brk；其他回 -ENOSYS。初始堆疊依 i386 慣例放 argc、argv、NULL、envp、NULL、AT_NULL。
- 入口：`runElf(bytes, {args, argv0, stdin, onStdout, onStderr, shouldStop, maxInstructions, jit, threshold, memBytes})` → `{exitCode, error, stdout, stderr, log, stats}`。`error` 是字串（不支援的指令含位址與前 8 個位元組；不能卡死：燃料切片＋`maxInstructions`＋`shouldStop`）。舊的 `runElf(cpuOpts, bytes)` 保留給 linux_abi_test。
- 測試：
  - `samples_test.js`：九個案例各跑直譯與翻譯，stdout 與結束碼必須與 WSL 原生逐位元組一致（18 次）；另外四個失敗路徑（不支援的 pushf、`jmp $` 無窮迴圈、無窮遞迴的堆疊溢位、外部要求停止），各跑直譯與翻譯（8 次）。
  - `ops_diff_test.js`：隨機 4000 條單一指令（ALU 全套、移位、乘除、條件、ModRM／SIB、8 位元運算元），直譯與翻譯的暫存器、旗標、記憶體必須一致。3866 條由翻譯執行，49 條是翻譯不了的（8 位元移位，留給直譯）、85 條兩邊都同樣丟錯（除以零或商溢位）。這是「直譯＝翻譯」的一致性測試，不是與真實 CPU 比對。
  - 既有 7 個測試仍全過。`x86_subset_test.js` 原本用 `nop`（0x90）當「不支援」的例子，nop 現在支援，改用 `pushf`（0x9c）。
- 已知限制（照實寫）：
  - 8 位元的移位與 8 位元 mul 不支援（直譯丟明確錯誤）；div／idiv 只有直譯，翻譯會退回直譯。
  - 只有 `samples/` 的指令經過與真實 CPU 的比對（WSL）。其他指令的旗標（例如 adc／sbb 的 CF、rol／ror 的 OF、mul 的 ZF／SF）只有直譯＝翻譯的一致性，沒有與原生比對。未定義的旗標依 `x86_subset.js` 開頭的約定。
  - 當時還沒有檔案系統（L-M3 已補，見下段）；stdin 是一次給定的 Uint8Array，不是串流。
  - 自我修改碼沒有偵測（與 B2 相同）。
  - `runElf` 的停止是切片式的：翻譯後的程式在一個切片內（20 萬燃料單位）不會看到 `shouldStop`，延遲最多一個切片。
  - 還沒有接到終端機（接線由領導做）。

**L-M3 狀態（2026-12-09）：** 一般系統呼叫完成。檔案系統是注入的介面（形狀與終端機的 `llFs` 相同），接 fapfs（`/mnt/<label>`）與終端機的接線由領導做，這一輪沒有碰。

- 系統呼叫（int 0x80；`linux_abi.js` 檔頭有完整表）：
  - 行程：exit、exit_group（結束時把未關閉的可寫檔案交給 `fs.write`）、getpid（固定 4242）。
  - 檔案：open、openat（只接受 AT_FDCWD 或絕對路徑）、close、read（fd 0 與檔案）、write（fd 1、2 與檔案）、lseek、stat、stat64、fstat、fstat64、getcwd。
  - 記憶體：brk、mmap（舊式結構）、mmap2、munmap。mmap 只支援匿名、非固定位址，區段是固定的 2 MiB（4 MiB 起、以頁為單位配置）；munmap 只接受 mmap 給過的範圍。
  - 時間：gettimeofday、clock_gettime、nanosleep（只記錄時間、虛擬時鐘前進，不真的睡）。
  - 其他：uname（固定值）、ioctl（fd 0–2 回 -ENOTTY，其他回 -EBADF）。
  - 其餘回 -ENOSYS。
- 檔案系統介面：`runElf(bytes, { fs, cwd, … })`，`fs` 是 `{ read(path) → Uint8Array|null, write(path, Uint8Array), exists(path) }`。路徑先用 `cwd` 解析、消去 `.` 與 `..`。沒有注入 `fs` 時讀不到任何檔案，寫入回 -EROFS。寫入的檔案在 close 或 exit 時整個交給 `fs.write` 一次；客體出錯而沒有 close 的檔案不會寫出。`fs.read` 不應丟錯（呼叫端沒有 try），丟錯會讓整個執行以錯誤結束。
- 記憶體決定：新的 `runElf` 預設客體記憶體由 1 MiB 改為 **8 MiB**（`MEM_DEFAULT`）。理由：mmap 區段（2 MiB）與堆疊都需要空間。堆疊底線設在 mmap 區段之上，堆疊不會長進 mmap。`memBytes` 可設定，必須是 64 KiB 的倍數，且至少 6.25 MiB。舊的 `runElfCpu` 路徑與 linux_abi_test 仍是 1 MiB。gcc 預設的 0x08048000 連結位址在 8 MiB 內仍放不下，樣本繼續用 `-Ttext-segment=0x10000`。
- 樣本（`samples/`，同一份 `build.sh` 旗標）：
  - `filecat`：argv[1] 的檔案原樣印到 stdout；先 lseek 量大小，讀完核對位元組數；找不到回 1（訊息到 stderr）。
  - `filecopy`：argv[1] 複製到 argv[2]，64 KiB 分塊，處理部分寫入；stdout 印 `copied N`；來源打不開回 1 且不建立目的檔。
  - `mmapfill`：argv[1]＝大小、argv[2]＝種子。mmap2 一段匿名記憶體，先檢查初始全為 0，再用 LCG 填入，算加權總和，munmap；結束碼＝總和的低 7 位元。
  - 輸入：`samples/fixtures.js`（小檔 `files/hello.txt`、`files/empty.txt`、`files/bin.dat` 進 git；1.2 MB 的 `files/big.bin` 由程式產生，`files/.gitignore` 排除）。`record_wsl.js` 會先把它們寫到 `files/` 給 WSL 讀。
  - 案例（`cases_fs.json`）：filecat 四組、filecopy 四組（含 1.2 MB 的 big.bin，與來源不存在）、mmapfill 三組（4 KiB、1 MiB、2 MiB）。
- 基準：`expected/` 的 `.out`／`.code` 是 WSL 原生的 stdout 與結束碼；寫出的檔案記為 `.file`（「大小 sha256」，來源不存在時為 `absent`，表示沒有建立）。
- 測試：
  - `samples_fs_test.js`：11 個案例各跑直譯與翻譯（22 次），stdout、結束碼與寫出的檔案（大小與 sha256）都與 WSL 原生一致。另外用位元組直接組出 int 0x80 序列（`mov` 暫存器＋`int 0x80`），逐一核對 21 個系統呼叫的回傳值，直譯與翻譯各跑一次；這涵蓋樣本沒用到的呼叫（stat、getcwd、uname、ioctl、nanosleep、mmap2／munmap、getpid、gettimeofday、未支援號碼的 -ENOSYS）。
  - 既有的 `samples_test.js`（18＋8 次）、`ops_diff_test.js` 與既有 7 個測試仍全過。
- 未做或限制（照實寫）：
  - 沒有接 fapfs，也沒有接終端機；`fs` 目前只能由呼叫端注入。
  - 沒有目錄（`getdents`）、沒有 `dup`、`pipe`、`fcntl`；`openat` 的 dirfd 不支援（非絕對、非 AT_FDCWD 的路徑回 -ENOSYS）；ioctl 除了 fd 0–2 之外一律 -EBADF。
  - mmap 不支援檔案對應與 MAP_FIXED；區段超過 2 MiB 回 -ENOMEM；munmap 不切割區段。
  - 時間是虛擬的：nanosleep 不睡，clock 讀宿主的 `Date.now` 加上虛擬睡眠時間。
  - 檔案大小上限 64 MiB（超過回 -EFBIG）。fd 的位置是每個 fd 各自的；沒有共享的 fd 表（行程還只有一個）。
  - 客體 RAM 8 MiB 下，0x08048000 連結位址的程式載不進來（與 L1 相同）。
  - 寫出檔案的位元組與 WSL 原生一致，但寫入的時機（close 或 exit 才整個寫）與原生不同：原生是逐次寫入。

**瀏覽器的硬限制（寫進使用者文件）：** 無 fork、無 ptrace、無真信號；Atomics.wait 不能在頁面主執行緒用（客體要跑在 Worker）；wasm 記憶體的成長有上限，mmap 只能在預配置範圍內。

---

## 0F. Wine 執行路線（2026-12-09 使用者選定路線 A：在我們的 x86→wasm 與 Linux ABI 上跑真正的 Wine）

路線 A 的意思：不改寫成 DLL 轉接（那是 W2），而是讓 Wine 本體（ntdll／kernel32 等）在我們的 x86 直譯＋翻譯與 Linux ABI 上執行。每一關都有可執行的完成條件；做不到的寫「未查到」或「未做」，不猜。

### 原則：所有進到執行環境的東西都要能從原始碼自己重建（2026-12-09 使用者定案）

- **因為我們要的就是認真的、自己可以掌控的環境。** Wine、glibc 的使用者空間、翻譯器，都必須能從原始碼重建。
- 版本釘死；來源網址與 **SHA-256** 寫進 repo；建置腳本放進 repo；建置要可重現（同一份來源、同一套 WSL 環境，產物位元組一致）。
- **不引入黑盒的預編二進位。** Boxedwine 只當效能與功能對照，不當依賴。
- 沒有釘死 SHA-256 的來源，建置腳本一律拒絕執行（見下面 G4 的腳本）。

### 關卡

- **G1：glibc 靜態 i386 程式。** 完成條件：WSL（Ubuntu-22.04）用 `gcc -m32 -static -O2 -fno-pic -march=i686 -mno-sse -mno-mmx -Wl,-Ttext-segment=0x10000` 編出的程式（hello、malloc／qsort／字串、檔案讀寫），直譯與 JIT 的 stdout、結束碼、寫出的檔案，都與 WSL 原生一致，每支至少 3 組輸入。**狀態：完成**（`samples_glibc_test.js`：10 案例 × 直譯／JIT ＝ 20 次全部一致）。
- **G2：動態連結的 i386 ELF。** 完成條件：（a）動態連結的 hello、mem_sort、fileio，以及用 dlopen 載入自編 .so 的小程式，直譯與 JIT 的 stdout、結束碼、寫出的檔案與 WSL 原生逐位元組一致；（b）既有測試全過；（c）新增指令有 ops_diff 式對拍。 **狀態：達成。** 使用者空間是自編的 glibc 2.35（i386，`renderer/src/winewasm/wine-build/build-glibc32.sh`，源碼以 SHA-256 釘死；在 WSL 原生檔案系統 ext4 上編，不在 /mnt/c 上編，約 2.5 分鐘），rootfs 由 install/lib 組成。期望輸出仍取自 WSL 的系統 glibc 2.35 原生執行（比對對象是 Ubuntu 套件，不是同一份自編的 rootfs）。**前次失敗原因**：在 /mnt/c（drvfs）上編時 ld.so 連結缺 __lll_lock_wait_private；搬到 ext4 後同一份源碼與 CFLAGS 編過。**重跑**：`WORKDIR` 預設 `$HOME/glibc32-build`（必須是 WSL 原生檔案系統，腳本拒絕 /mnt/*），`sh build-glibc32.sh`。**G2 新增的 CPU 與系統呼叫**（見下方表）：rdtsc（確定性計數器）、jecxz、8 位元移位與旋轉（直譯與 JIT）、16 位元 test 立即數、ret imm16、pread64（180）、mmap2 的檔案對應／MAP_FIXED、inode 依路徑配號（修正 ld.so 誤判「已載入」）。
- **G3：執行緒、信號、socket／pipe、行程。** 完成條件：clone（共享記憶體）＋futex 的程式輸出正確；SIGSEGV 等信號能送達客體處理函式；unix socket 與 pipe 收發正確；fork／exec 的替代方案（wineserver 當獨立行程，以 unix socket＋fd 傳遞）能跑。**狀態：G3 第 1 批（執行緒）完成。** clone（CLONE_VM＋CLONE_THREAD）、futex（WAIT／WAKE／WAIT_BITSET／REQUEUE／CMP_REQUEUE，定時等待以虛擬時間展開）、set_tid_address、gettid、tkill／tgkill（只檢查目標與 sig 0）、執行緒結束時清 CLONE_CHILD_CLEARTID 並叫醒 join。排程：單一 Worker 內的協作式輪轉（阻塞時與時間片結束時切換，狀態存在 slot 0–11、15–19）。**堆疊下限移到狀態區 slot 19**（JIT 執行時讀取；0 ＝ 預設值），子執行緒下限是 mmap 區段底，沒有每執行緒的保護頁。修正：`mov r32, sreg` 補 0 高位元（glibc 的 TLS_GET_GS 依賴它）。測試：`gdyn-thr-basic`（3 執行緒、mutex、condvar、join），直譯與 JIT 的輸出都與 WSL 原生相同。**尚未做**：信號（G3 第 2 批）、pipe／socket／poll（第 3 批）、fork／exec（第 4 批）。Boxedwine 如何處理 fork／exec：**未查到**（本次沒有查證，不寫推測）。
  - **G3 第 2 批（信號）：狀態完成。** 實作 rt_sigaction、rt_sigprocmask、rt_sigpending、rt_sigsuspend、pause、sigaltstack、kill、tkill／tgkill（含指定執行緒投遞，被阻塞時待處理到解除阻塞）、alarm、setitimer／getitimer（ITIMER_REAL，虛擬時間）、sigreturn 與 rt_sigreturn。框架仿 Linux i386：有 SA_SIGINFO 用 rt_sigframe（ucontext＋siginfo，restorer＝__restore_rt），沒有就用舊式 sigframe（sigcontext，restorer＝__restore，要配 sigreturn 119；glibc 的 signal() 與無 SA_SIGINFO 的 sigaction 走這條）。替代堆疊執行時把堆疊下限暫時改成替代堆疊的底，sigreturn 還原。同步錯誤：無效記憶體存取→SIGSEGV（si_addr＝位址，直譯路徑精確）、整數除以零→SIGFPE（idiv／div 溢位）、無法解碼的運算碼→SIGILL；沒有處理器時照舊丟出給主機（訊息不變）。致命的非同步信號（kill、alarm 等，預設動作）以 128+sig 結束。新增指令 enter（巢狀層級 0；層級 > 0 明確報錯）。**測試：** 七個 glibc 動態樣本（basic、mask、fault、ill、altstack、alarm、thread），輸出對 WSL 原生逐位元組一致，直譯與 JIT 都過（samples_glibc_dyn 38／38）；13 套 winewasm 測試全數 exit 0。**限制：** (1) JIT 編譯後的程式出錯時，eip 是區塊起點、si_addr 不知道（-1）；精確值只在直譯路徑。(2) 位址 0 起的低頁沒有保護，空指標不會 SIGSEGV（只有超出客體 RAM 的位址會）。(3) 浮點／SSE 狀態不存進框架。(4) SA_RESTART 被忽略（一律 EINTR）。(5) 所有無法解碼的運算碼都變成 SIGILL，所以有處理器時模擬器的缺口會被當成 SIGILL 遞給客體。(6) 沒有任何執行緒可跑、又沒有計時器時 pause 會變成死結錯誤（與 futex 相同）。(7) sched_yield、rt_sigtimedwait、sigqueue 未做。
  - **G3 第 3 批（I/O）：部分完成。** 已做：pipe／pipe2（環狀緩衝 64 KiB，讀空、寫滿都會阻塞讓出執行緒，寫入或讀取後喚醒對方；全部執行緒阻塞且有 timeout 時以虛擬時間推進）、socketpair（AF_UNIX＋SOCK_STREAM）、socketcall 的 send／recv／sendto／recvfrom（忽略位址）、MSG_DONTWAIT、dup／dup2／dup3、fcntl／fcntl64（F_GETFD／SETFD、F_GETFL／SETFL、F_DUPFD、F_DUPFD_CLOEXEC；O_NONBLOCK 在開啟的描述上，dup 共用）、ioctl FIONREAD／FIONBIO、poll 與 ppoll（timeout 用虛擬時間，revents 正確）、sched_yield。阻塞以「重跑系統呼叫」實作：等待中 eip 指回 int 0x80，醒來時整個呼叫重新執行；被信號打斷則回 -EINTR。**測試：** 四個新 glibc 樣本（io-pipe、io-nonblock、io-socketpair、io-poll），對 WSL 原生逐位元組一致，直譯與 JIT 都過（samples_glibc_dyn 46／46）；13 套 winewasm 測試全數 exit 0。**未做（本批留下）：** AF_UNIX 的 socket／bind／listen／accept／connect／getsockname／getpeername／shutdown、SCM_RIGHTS、AF_UNIX dgram、setsockopt／getsockopt、select／pselect6、epoll_create1／ctl／wait、eventfd2、rt_sigtimedwait；寫入是部分寫（blocking 寫不保證全部寫完，glibc 的 stdio 會迴圈補完）；SIGPIPE 沒有投遞（寫入已關閉的讀端只回 EPIPE）；fd 0–2 不能 dup。**第 2 批兩項限制仍未修：** (a) 空指標保護頁，(b) JIT 精確 eip／si_addr（需要改 JIT 發射或退回直譯器重跑區塊）。
  - **G3 第 3b 批：狀態完成（第 3 批的剩餘項目）。** AF_UNIX（socketcall socket／bind／listen／accept／accept4／connect／getsockname／getpeername／shutdown，名稱登錄表含抽象名稱）、SOCK_DGRAM socketpair（保留訊息邊界、截斷）、SCM_RIGHTS（sendmsg／recvmsg，傳送時參照計數加一）、setsockopt／getsockopt 基本項、select／pselect6、epoll_create1／ctl／wait／pwait（水平觸發）、eventfd2、rt_sigtimedwait（不受遮罩限制，被信號喚醒不算 EINTR）、SIGPIPE 投遞（預設致命；忽略或有處理器時回 EPIPE）、dup／dup2 作用在 fd 0–2。**（a）空指標：** 位址 < 4096 在直譯器（checkAddr）與 JIT（nullGuard，以必定越界的位址讓 wasm 報越界）都回 SIGSEGV。**（b）JIT 精確回報：** 區塊沒有非堆疊的記憶體寫入時，越界後在直譯器從區塊起點單步重跑，取得精確的 eip 與 si_addr；有寫入或越界發生在串接後繼區塊時維持 si_addr=-1。**注意：** 這條重跑路徑目前沒有被任何測試實際走到（測試的熱迴圈區塊翻譯失敗，見 end hlt），只驗證了結果與 WSL 一致；需要一個可被 JIT 編譯的樣本才能確認。測試：gdyn-io-events、gdyn-io-unix、gdyn-sig-null、gdyn-sig-jitfault 對 WSL 原生逐位元組一致（直譯與 JIT 都過）；13 套測試全數通過。
  - **G3 第 4 批（fork／exec）：已實作（一個 Worker 內多個客體行程，見下）。** 目標：glibc 的 fork＋pipe＋wait、fork＋execve 另一個 ELF、子行程 exit code、SIGCHLD handler。兩個方案：（1）同一個 Worker 內多個客體行程，每個行程有自己的 X86Cpu 與記憶體，行程層級的驅動迴圈輪流執行各行程的 runSlice；pipe、socket 等描述物件在同一個 JS 世界內共用，各行程有自己的 fd 表與 linux_abi 狀態。（2）每個客體行程一個 Worker，行程間用 SharedArrayBuffer 與訊息傳遞。建議（1）：所有行程在同一個排程器裡，阻塞與喚醒能直接接到第 1、3 批的 io／futex 等待機制，不需要跨 Worker 的同步；代價是驅動迴圈要改成多 CPU。fork 的實作是把記憶體與暫存器整份複製到新的 CPU，exec 是丟掉舊記憶體後重新載入 ELF。執行順序：先 fork／wait4／exit（一個 commit），再 execve（一個 commit）。已做：fork／vfork／clone（無 CLONE_VM）、wait4、getppid、SIGCHLD、exit、execve（測試 gdyn-fork-pipe／-status／-sigchld／-exec，WSL 逐位元組一致，直譯與 JIT 都過）。未做：跨行程的信號（kill 到子行程）、vfork 暫停父行程的語意（目前與 fork 相同）、exec 後 mmap 區段大小沿用原行程的設定。
- **G4：Wine 本體。** 完成條件：Wine 的 ntdll 與 wineserver 在 G2、G3 之上啟動並印出版本字串。**狀態：未做，需要使用者同意下載。** 來源、檔名、大小：**未查到**（本次沒有查證）。在取得使用者同意前不下載。
- **G5：GUI 程式。** 完成條件：一支 Win32 視窗程式的繪製經 gui_bridge 顯示，聲音經 audio_host 播放。**狀態：未做。** 目前 gui_bridge／audio_host 的介面細節：**未查到**（本次沒有讀）。

### G4 細節：自己編 Wine（2026-12-09 使用者定案：「我們自己編，一樣放 wasm assets 那邊」）

**(a) 版本與來源。** 候選：Wine 10.0 stable，官方網址 `https://dl.winehq.org/wine/source/10.0/wine-10.0.tar.xz`（網址取自 Wine 10.0 公告的搜尋結果，**本次沒有實際取得檔案**）。檔名與網址：已查到候選，但未以 HTTP 確認；**大小：32011244 位元組**；**SHA-256：c5e0b3f5f7efafb30e9cd4d9c624b85c583171d33549d933cd3402f341ac3601**（2026-12-09 使用者同意下載，取得於 ai-temp/wine-src，大小與 sha256 已核對；**未與官方簽章比對**）。Wine 10.x 的後續點版本放在 `10.x/` 資料夾；版本定案前不寫死。

**(b) WSL 的建置依賴（2026-12-09 唯讀檢查結果）。**

| 套件 | WSL 狀態 | 用途 |
|---|---|---|
| gcc-multilib | 已安裝 | `gcc -m32` |
| libc6-dev-i386 | 已安裝 | i386 的 libc 標頭與 libc.a |
| libglib2.0-dev、libasound2-dev | 已安裝 | 選用（音訊、部分 Wine 組件） |
| bison、flex | **未安裝** | Wine 的 parser 產生器，configure 需要 |
| gcc-mingw-w64-i686（與 x86_64 版） | **未安裝** | 建 PE 的 builtin DLL（Wine 的 ntdll 等）；是否可以略過，**未查到**，需在 WSL 實測 configure |
| libfreetype-dev:i386、libgnutls28-dev、libx11-dev:i386 | **未安裝** | 選用；最小化建置可用 `--without-*` 省略 |
| 多架構（dpkg --add-architecture i386） | **未設定** | 只有在要連結 i386 的選用函式庫時需要 |

需要使用者同意才安裝（尚未同意，本輪沒有安裝）：bison、flex、m4、gcc-mingw-w64（若 configure 要求）、i386 多架構與對應 -dev（需要 sudo）。

**建置步驟（草案，未實測）。** 腳本：`renderer/src/winewasm/wine-build/build-wine32.sh`。它不下載，只在 tarball 存在、且 SHA-256 與腳本內釘死的值相同時才繼續；值未填時拒絕執行。流程：校驗 → 解開 → `CC="gcc -m32" ../wine-10.0/configure --enable-win32 --without-x --without-alsa --without-pulse --without-gnutls --without-freetype` → `make -j` → 產出 32 位元的 `wine`、`wineserver` 與 builtin DLL。

**(c) 使用者空間與授權。** Wine 的 ntdll 等會呼叫 glibc；我們的 Linux 層要的 ld-linux.so 與 libc.so 同樣從原始碼重建，不用 WSL 內現成的 `.so` 當依賴（WSL 的 glibc 版本是 2.35，屬於 Ubuntu 的套件，不是我們釘死的版本）。候選：glibc 2.35 原始碼（網址與 SHA-256：**未查到**）。授權：Wine 與 glibc 都是 LGPL 系列（Wine 為 LGPL-2.1-or-later、glibc 為 LGPL-2.1-or-later；**依各自 COPYING 文件，尚未逐檔對照**）。隨附方式：與 Doom 相同，`licenses/` 放授權全文，`source/` 放對應原始碼的 tar（含建置腳本與來源 SHA-256）。

**(d) 產物切片（沿用 `scripts/slice-pack.js`，即 doom-assets/build.mjs 的做法）。** 每個檔案 gzip 後切成每片 ≤20 MB，寫出 `manifest.json`（格式 fa-toolchain-slices v1，含每片 SHA-256）；`UPLOAD.txt` 列出大小與 SHA-256。目標：`sunneo/wspi-wasm-assets` 的新資料夾 `wine/`（舊資料夾不動）。

**(e) 精簡策略（估大小：未查到，建置後實測）。** 只留跑 console 與簡單 GUI exe 需要的：ntdll、kernel32、user32、gdi32、msvcrt 等 builtin DLL，加上 wine、wineserver 與 ld-linux、libc。其餘（wow64、d3d、各種 driver、字型與語系資料）先不放。

**需要使用者同意的下載與安裝清單（本輪沒有執行任何下載或安裝）：**

| 名稱 | 來源 | 預估大小 | 用途 |
|---|---|---|---|
| wine-10.0.tar.xz | https://dl.winehq.org/wine/source/10.0/wine-10.0.tar.xz | 32011244 位元組，sha256=c5e0b3f5f7efafb30e9cd4d9c624b85c583171d33549d933cd3402f341ac3601（已取得；未與官方簽章比對） | Wine 原始碼（G4） |
| glibc-2.35.tar.xz | https://ftp.gnu.org/gnu/glibc/glibc-2.35.tar.xz | 18165952 位元組，sha256=5123732f6b67ccd319305efd399971d58592122bcc2a6518a1bd2510dd0cf52e（已取得；未與官方簽章比對） | 使用者空間 ld-linux／libc（G2、G4） |
| bison、flex | WSL apt | 未查到 | Wine configure 需要 |
| gcc-mingw-w64（若實測需要） | WSL apt | 未查到 | 建 PE builtin DLL |

### G4 進度（2026-12-09）：自編 Wine 10.0

- **選擇：純 32 位元（不含 wow64）。** 理由：目標是 PE32 程式與我們的 glibc 2.35（32 位元）rootfs；純 i386 時 `wine`、`wineserver`、`ntdll.so` 都是 ELF32，與 linux_abi 的 i386 ABI 一致。wow64 需要 64 位元的 wine 與 wine64 的分工，範圍大，留到之後。做法：`CC="gcc -m32"` 讓 configure 只產生 32 位元目標（`--enable-win32` 不是 Wine 10 的選項，configure 會警告，已移除）。
- **建置位置：** WSL ext4 `$HOME/wine-build`（腳本拒絕 `/mnt/*`）；安裝樹 `$HOME/wine-install`，副本 `ai-temp/wine-install`（`ai-temp/` 已被 git 排除，不進 repo）。
- **configure：** 成功。缺的選用套件（只影響對應功能，不影響核心）：wayland、opencl、pcap、dbus、sane、usb、v4l2、gphoto2、ffmpeg、gstreamer、oss、freetype、gnutls、x11（皆以 `--without-*` 或未安裝停用）；`msgfmt`（gettext）未裝，只影響翻譯。**沒有需要立刻裝的必要套件**（bison、flex、m4、gcc-mingw-w64-i686 已在 WSL）。
- **產物：** `wine` 為 ELF32（dynamic，interpreter `/lib/ld-linux.so.2`），安裝樹 **731 MB**。
- **建置時間：** 未精確計時。make 在 WSL 呼叫結束時會收到 SIGHUP，中斷後須續跑（增量建置，多段完成）；WSL 的 detached 背景工作在呼叫結束時會被終止，所以長建置一律前景分段（每段 < 10 分鐘）。
- **第一個驗證（WSL 原生）：** `i686-w64-mingw32-gcc` 編出的 PE32 `hello.exe` 經自編 `wine hello.exe` 印出字串，**成功**。
- **待查：退出碼沒有傳遞。** hello.exe 的 main 回 7，`wine` 回 0；`wine cmd /c "exit 5"` 也回 0。已查到的：`WINEDEBUG=+relay` 顯示 `msvcrt.exit(7)` → `KERNEL32.ExitProcess(7)` 確實呼叫到，但之後沒有對應的 `NtTerminateProcess` 帶 7；Unix 側最後的 `exit_group(0)` 來自執行 hello 的行程（strace）。ntdll 的 `abort_process`／`exit_process` 會保留非零值（`get_unix_exit_code`），所以值是在 ExitProcess→RtlExitUserProcess→NtTerminateProcess 這段內部丟失，尚未定位。

### G4 步驟 2：連結到我們的 glibc 2.35（2026-12-09）

- **直接用 rootfs 的 ld-linux 執行 wine：不可行。** 以 `ld-linux.so.2 --library-path` 啟動會出現 `could not exec the wine loader`（wine 會 re-exec 自己，路徑對不上），而且 ntdll.so 的搜尋路徑寫死在二進位裡（`WINEDLLDIR0`、`WINEDLLPATH` 都沒有生效）。
- **改採：重新連結 ELF。** `wine-build/relink-wine-glibc.sh` 以 `LDFLAGS=-Wl,--dynamic-linker=...ld-linux.so.2 -Wl,-rpath,...` 只重連 `loader/wine`、`loader/wine-preloader`、`server/wineserver`，runtime 複製到 WSL ext4 `$HOME/g2-glibc/lib`（不在 /mnt）。
- **結果：成功。** `ldd` 顯示 `libc.so.6 => /home/user/g2-glibc/lib/libc.so.6`，PE32 hello 印出 `hello from wine32`。**未改善**：退出碼仍為 0（見上）。
- 不需要 patchelf；沒有安裝任何套件。

### 里程碑 3／4（2026-12-09 worker）

- **【暫時偏離】wine 源碼補丁（commit `04ee50518`）**：`dlls/ntdll/unix/loader.c` 的 posix_spawn 改為 fork＋execve；KUSER_SHARED_DATA 位址 0x7ffe0000 → 0x00f00000。使用者定案的優先順序是「先在 linux_abi 做 vfork 語意、不改 wine」。這裡暫時改 wine 只為讓里程碑 4 往前走。之後要評估是否改回 linux_abi 做法（已在 linux_abi 做了 vfork 語意，見下），再決定 loader.c 補丁去留。
- 里程碑 3 達成（`e4887bd3c`）：wineserver 在 linux_abi 上接受連線。
- 里程碑 4 的 vfork 語意（`4e1ddf1bb`，在 linux_abi 做、不改 wine）：clone(CLONE_VM|CLONE_VFORK) 與 vfork 的子行程仍是記憶體複製，父行程暫停到子行程 exec 或結束；結束或 exec 時把父行程堆疊窗口 [espLo, 堆疊頂) 寫回父行程，讓 glibc posix_spawn 經由 args.err 收到 exec 失敗的 errno。**限制：** 子行程在堆疊窗口之外寫入的記憶體不會回寫（Linux 的 vfork 會共享）；每次 fork／vfork 都要複製整個客體記憶體（256 MiB 時約 256 MiB 的複製）。
- 里程碑 4 的 TLS 表：每執行緒配置最小空閒 6..8，用完回 -ESRCH；clone、fork 複製，exec 清空。cmpxchg8b（0F C7 /1）已支援。fork 會繼承工作目錄（之前 fork 後 exec 的 wineserver 會 bind 到錯的路徑）。
- 記憶體（待做）：終端機預設傳 `memBytes`＝256 MiB 給 runElf（設定 → 終端機，`lli --mem` 可覆蓋）；linux_abi 的 DYN_MEM 與 DYN_MMAP_CAP 待改為 256 MiB／236 MiB，並沿用 memBytes 參數。
- 里程碑 4 進行中。已修：ET_DYN 主程式基底（`aac165454`，`samples/pie`）、readlink `/proc/self/exe`（`6c13e21a7`）、解譯器 66 3D（`009787105`）。wine 現在載入 ntdll.so 並進入 `__wine_main`。
- 停在：wine 的地址空間探測（mmap 非固定 hint 被忽略，客體 RAM 只有 32 MiB）→ exit 1。下一步見 `docs/HANDOFF-wasm-wine.md` §3 第 3 項。

### CPU 需求（Wine 與 glibc 會用到的）

| 項目 | 狀態 | 備註 |
|---|---|---|
| 32 位元整數 ALU、mov、移位、乘除 | 已做 | 直譯＋JIT |
| 16 位元運算元（66 前綴） | 已做（直譯） | 通用形式、string ops、`mov r16,imm16`；JIT 暫不翻，整個區塊退回直譯 |
| 8 位元 mul／div | 未做 | 直譯與 JIT 都丟出 unsupported |
| 奇偶旗標 PF、jp／jnp | 已做（G1） | 存在狀態區 slot 18；JIT 用 xor 摺疊算，與直譯比對一致 |
| cmov、bt／bts／btr／btc、bsf／bsr、bswap、xadd、cmpxchg、shld／shrd | 已做（直譯） | JIT 未翻的指令退回直譯 |
| rep movs／stos／lods／cmps／scas、DF | 已做（直譯） | |
| pushf／popf、leave、flag 指令（cld、std 等） | 已做（直譯） | |
| 段前綴 GS（TLS） | 已做 | GS 基底在狀態區 slot 15；含 moffs 形式（`mov %gs:0x14,%eax`，glibc 的 stack canary 用這個） |
| 其他段（FS、ES、DS、SS 等） | 扁平，寫入忽略 | 與 Linux i386 的 glibc 一致 |
| cpuid | 部分 | 只回報最大葉 0、全部為 0，讓 glibc 選 i686 路徑；詳細葉未做 |
| rdtsc（0F 31） | 已做（G2） | 確定性計數器（每次讀取遞增），不是真的時脈 |
| jecxz、ret imm16、8 位元移位與旋轉 | 已做（G2） | jecxz 與 ret imm16 直譯＋JIT；8 位元移位只直譯（JIT 退回直譯） |
| 16 位元 test 立即數（66 F7 /0） | 已做（G2） | |
| x87（D8–DF） | 未做 | 測試以 `D9 C0` 驗證會丟出 unsupported |
| SSE／SSE2／MMX | 未做 | cpuid 不回報，glibc 不會用 |
| int 0x80 | 已做 | |
| sysenter／syscall（0F 34／0F 05） | 未做 | |
| lock 前綴 | 忽略 | 目前只有一個執行緒 |

### Linux 系統呼叫需求

- **已做**（`linux_abi.js`）：exit 1、read 3、write 4、open 5、close 6、lseek 19、getpid 20、ioctl 54、brk 45、stat／fstat 系列、mmap2 192、munmap 91、uname 122、writev 146、rt_sigaction 174、rt_sigprocmask 175、getrlimit 76、prlimit64 340、set_thread_area 243、set_tid_address 258、set_robust_list 311、_llseek 140（G1 新增）、access 33、time 13、readlink 85（-ENOENT）、mprotect 125（回 0，不真的改權限）、madvise 219、sigaltstack 186、getdents64 220（-ENOTDIR）、gettid 224、uid／gid 系列、fstatat64 300、clock_gettime64 403。
- **G2 新增**：pread64 180、mmap2 的檔案對應（頁對齊的位移，內容複製，MAP_PRIVATE 語意）、MAP_FIXED（區段內）、mprotect 只回 0（不強制權限）、munmap 切割、fstat 的 inode 依路徑配號。MAP_SHARED 的寫入不會回寫檔案。
- **未做**：clone 120、futex 240、execve 11、socket 系列、pipe 42／331、真正的信號投遞。

### 已知限制（目前）

- JIT 不翻 16 位元運算元與 8 位元 mul／div，這些區塊退回直譯；速度較慢，結果一致。
- 沒有 vDSO：glibc 的 gs:0x10 指向 `_dl_sysinfo_int80`（靜態 glibc 內建的 `int $0x80; ret`），由 glibc 自己寫入。
- 結束碼的驗證：WSL 的 `wsl … ./x; echo $?` 在這台機器上會遺失結束碼（連 `sh -c "exit 5"` 也回 0）；樣本的結束碼改用 `run_case.sh` 印出的 `EXIT=` 取得（與 L-M3 相同的基準）。

---

## 0. 結論（先看這裡）

1. **主路線：自建「x86 子集翻譯器＋ABI 轉接層」**，以 box86 的做法（熱區塊翻譯＋庫函式轉接）為設計參考，後端只有 wasm。
2. **現成方案只當對照基準，不急著選定。** Boxedwine 是整個 Linux 核心＋Wine 的模擬，很難在它底下插入我們的橋接層；v86 是整台 PC 的模擬，沒有 ABI 層。兩者都得先用 W0 量了再決定（判準見 §3）。
3. **L0 原型已驗證的事**（子集、node、未量原生）：翻成 wasm 的熱迴圈與等價 JS 差不多快（約 1.7–2.3 倍 JS，兩次量測），直譯器慢約 260–540 倍。翻譯、狀態同步、旗標都與直譯器一致（隨機對拍通過）。
4. **需要使用者決定的事**見 §6；下載清單見 §5，**這一批沒有下載任何東西**。

---

## 1. Windows 後段：每一步（W0–W3）

（排在 Linux ABI 之後。W0 的原生與 clang 基準是通用的，可以提早量。）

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
| 支援範圍 | 只有我們實作的 API 與 32 位元整數子集；GL／D3D 是目標（§0D） | 整個 Win32 用戶端模擬，但 64 位元與 Direct3D 在網頁版受限（XDA 摘要，未查證） | 任何能在 PC 上跑的 OS，代價是最慢 | 32 位元程式、Linux 主機函式庫 |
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

## 5. 下載清單（使用者 2026-12-09 同意下載 Boxedwine 網頁版；其餘未下載）

| 檔名／項目 | 來源 | 大小 | 授權 | 用途 | 狀態 |
|---|---|---|---|---|---|
| `Boxedwine26R1Web.zip`（release 26R1.0 的網頁版：SingleThreaded／MultiThreaded 兩組 `boxedwine.js`＋`boxedwine.wasm`（約 2.3 MB），附 Wine 6.0 精簡檔案系統；另含 Wine11 資料夾） | github.com/danoon2/Boxedwine/releases/download/26R1.0/ | 122,244,710 位元組（122 MB） | GitHub API 回報 GPL-2.0；**zip 內沒有 LICENSE 檔，未核對原始碼授權全文** | W0 效能與功能對照（求和迴圈、Win32 小程式） | 已下載（ai-temp/boxedwine-dl/）；sha256 `ebc634e921f7c65980a7094f3efad84873cede8011eb7dd204446ff1de982945`；未執行 |
| Boxedwine 原始碼（repo `danoon2/Boxedwine`，預設分支 `master`） | github.com/danoon2/Boxedwine | 約 237 MB（GitHub API 的 size_kb，未下載） | GPL-2.0（GitHub API） | 之後若要核對授權全文或 wasm 的 JIT 有無，才需要 | 未下載，待需要時再問 |
| v86 原始碼（參考用，不作依賴） | github.com/copy/v86 | 未查 | BSD-2-Clause；LICENSE.MIT 未核對 | 只讀 JIT 設計，**不下載** | 不需要 |
| box86／box64 原始碼（參考用） | github.com/ptitSeb/box86、box64 | 未查 | MIT（搜尋摘要，未核對 LICENSE） | 只讀 DLL 轉接設計，**不下載** | 不需要 |
| 原生對照的 C 工具鏈 | 本機（未確認是否已安裝 gcc／clang） | — | — | W0 原生基準 | 先確認本機，不需下載 |
| clang 的 wasm32 sysroot | 另一個工人（`docs/PLAN.clang-doom.md`）負責 | 約 100 MB 等級（未查） | LLVM（一般知識，未查：Apache-2.0 with LLVM exceptions） | W0 clang→wasm 基準 | 不在本計畫下載；共用結果 |

規則（照 `DESIGN.TODO` 的 GPL 節）：GPL 元件若要放 `github.com/sunneo/wspi-wasm-assets`，每個元件要附授權全文、對應版本的完整原始碼（或固定提交）、修改部分與建置腳本。**目前不動那個 repo。**

---

## 6. 需要使用者決定的事

1. ~~是否同意下載 Boxedwine 做 W0 對照？~~ 使用者已同意（2026-12-09）。已下載網頁版 zip，見 §5。
2. **Boxedwine 的授權**：GitHub API 回報 GPL-2.0；SourceForge 鏡像先前標 GPL-3。下載的 zip 內沒有 LICENSE 檔，所以授權全文仍未核對。要不要現在去讀 repo 的 LICENSE 檔（網頁讀取，不下載）？
3. **瀏覽器與 Electron 的 JSPI 支援**：目標最低版本是什麼？Electron 版本是否內建 JSPI 未查到。
4. **是否接受 socket 只走代理（網頁版）**：這會改變「同一套程式在網頁與桌面行為一致」的程度。

---

## 7. L0 原型（已完成，不需下載）

位置：`renderer/src/winewasm/`

- `wasm_emit.js`：最小 wasm 二進位編碼器（LEB128、區段、匯入記憶體、一個 `() -> i32` 函式）。
- `x86_subset.js`：x86 子集解碼＋直譯器＋基本區塊掃描（指令集見檔頭）。
- `x86_jit.js`：熱區塊翻成 wasm；區塊自迴圈留在 wasm 內（`br_if`）；末端以 `select` 選跳躍目標；旗標 ZF SF CF OF 每次區塊結束全寫回（沒有活性分析）。
- `linux_abi.js`：最小靜態 ELF32 載入器（只載 PT_LOAD，i386 EM_386，ET_EXEC）＋ `int 0x80` 的 write／exit（其餘回 -ENOSYS）。核心仍不知道作業系統，只經 `onInt` 掛鉤接上。
- `linux_abi_test.js`：用位元組組出 ELF，跑 write(1)、壞 fd、未知號碼、exit(7)，直譯與翻譯結果一致，11 個斷言全部通過。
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
- 直譯器量測差很大（三次：43、25、25 ns；兩次之間約 1.7 倍），寫進報告；JSON 檔是加入 int 分支之後、持鎖的那次（0.10／24.8／0.17 ns，約 258× 與 1.8× JS）。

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
