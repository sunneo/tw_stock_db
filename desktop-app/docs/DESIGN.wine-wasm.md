# DESIGN：Wine on wasm（wine-native-host）

狀態：進行中（未完成議題另見 `docs/DESIGN.TODO.clang-and-wine.md`，該檔是 2026-12-09 的初步評估，
其中「尚未開工／Boxedwine」等判斷已被本設計取代；即時進度與停手點以 `docs/HANDOFF-wasm-wine.md` 為準，
主設計推導見 `docs/PLAN.wine-native-host.md`）。

## 目標與路線

- ABI 層的類 Wine 環境，單一 wasm 後端（網頁與桌面共用），把 wasm 做到盡量接近原生，
  用「相對原生的倍數」逐版量測；不做桌面原生後端（使用者 2026-12-09 定調）。
- 主線是 Cygwin 式 wine-native-host：自編 Wine 10.0，PE 側（ntdll／kernel32／user32／shell32 等）、
  Unix 側與 wineserver 全部編成 wasm32；Windows `.exe` 的 x86 機器碼由自研 x86 直譯器／JIT 執行。
- 舊 Linux ABI 路線（`linux_abi.js`）只作對照基準，不是主線。
- Wine 資產（dll、wasm、nls、prefix）不進本 repo：放在 wspi-wasm-assets，
  用到才下載，逐檔驗大小與 SHA-256（GPL/LGPL 元件獨立存放，附授權與對應原始碼）。

## 檔案區塊地圖

實作根目錄：`desktop-app/renderer/src/winewasm/`。

### x86 執行核心（作業系統無關）

- `x86_subset.js`：32 位元 x86 解碼＋直譯器＋基本區塊掃描；中斷只經 `onInt` 掛鉤交給外面。
  含宿主加速（M1_ACCEL，預設關）的派送點與 `__wineX86Probe` 量測掛鉤。
- `x86_jit.js`：複合區塊 → WebAssembly 函式（dynarec）；旗標活性分析、返回快取串接。
  Wine 執行期目前未預設開 JIT，開關只供量測「開了會怎樣」。
- `x87.js`：x87 浮點指令實作。
- `vma.js`：客體位址空間的 VMA 區間簿記（只管佔用，不管實體記憶體）。
- `guest_fs.js`：客體記憶體內檔案系統（主要供 Linux ABI 基準路線）。

### Wine 宿主層（`wine-native/`）

- `m0_run.js`：執行器主體。PE 載入、Nt 系統呼叫分派（存根號碼 → int 0x2e 陷阱 → 查表呼叫
  wasm32 Unix 側）、客體與 Unix 側共用同一塊線性記憶體；`runEmulator` 供 Worker 入口共用。
- `unix_host.js`：真 Wine Unix 側（unix_min.wasm）的宿主；request fd 傳輸、伺服端握手
  （protocol 855）、TLS/TEB 墊片；未實作匯入具名丟錯，不靜默。
- `wsrv_host.js`：wineserver（wsrv.wasm）與 Unix 側共用的 libc 墊片與 fd 表；
  伺服端有自己的線性記憶體，路徑對映到宿主暫存目錄之下。
- `host_overlay.js`：system32／nls／字型的唯讀按需覆蓋層；開發期讀 WSL 安裝樹，
  上線期換 wspi-wasm-assets 的 HTTP provider，介面相同。
- `host_env.js`：WSL 與本機 Linux 的路徑／環境抽象。
- `guest_debug.js`：類 gdb 客體除錯器（單步、斷點、watch）、PEB 模組表讀取、
  `CallTracker`（API 呼叫追蹤，SAMPLER_CALLS 的實作）。
- `nt_table.js`／`nt_syscalls.json`／`request_codes.json`：Nt 系統呼叫與 wineserver 請求碼對照表。
- `pe_load.js`：PE 載入輔助。`trace.js`：原生對齊追蹤。
- `wasmdrv.c`／`wsrv_entry.c`／`unix_skel.c`／`m0_console.c`：編進 wasm／客體的 C 側入口與骨架。

### 網頁／桌面執行期（`wine-native/web/`）

- `worker_entry.js`：Worker 入口與訊息協定（run／stdout／stderr／end）；
  資產下載走 Cache Storage，驗證失敗清快取重下載一次。
- `assets_loader.js`：依 manifest 下載 Wine 資產並驗大小與 SHA-256（瀏覽器／Worker／Node 共用）。
- `shims.js`：給打包後 Worker 的 fs／path／os 等 Node 內建模組墊片。
- `host_fonts.js`／`host_fonts_node.js`：宿主字型樹與字型替代修補。

### 工具（`wine-native/tools/`）

- `x86_sampler.js`：量測取樣器。在 vm 沙箱跑打包後的 Worker（與網頁版同一份），
  量直譯指令數、逐進入點派送、熱點直方圖（Enter 前後分段）、JIT 逃脫；
  `SAMPLER_CALLS` 追 API 呼叫參數、`SAMPLER_FULL` 存完整進入點表、`SAMPLER_END=event` 事件結束。
  注意：BTAT 回溯會干擾執行（HANDOFF §2.83），追呼叫用 CallTracker／SAMPLER_CALLS。
- `build_web_runtime.js`：把宿主程式打包成單一 Worker 腳本。
- `build_wine_assets.js`：產出 Wine 執行資產目錄與 manifest（上傳資產倉是另一步）。
- `align.js`／`capture_native.js`：與原生 Wine 的事件對齊與黃金追蹤擷取。
- `gui_png.js`：GUI 表面存 PNG 供肉眼檢查。

### 建置（`wine-build/`）

- `build-wine32.sh`／`build-glibc32.sh`／`relink-wine-glibc.sh`／`link-wineserver-static.sh`：
  Wine 10.0 與 glibc32 的 wasm32 建置與連結。
- `patches/`：對 Wine 原始碼的補丁（如 shell32 JUMBO 圖示延遲建立）；
  `rebuild-shell32.sh` 等是增量重建腳本，建置路徑去識別化（映成 `/build`）。

### 對照基準（非主線）

- `linux_abi.js`：靜態 ELF32 載入器＋int 0x80 系統呼叫；`samples/` 是其範例與探測程式。

## 目前狀態（2026-12-16，詳見 HANDOFF 最新 TODO）

- GUI 真程式已上線：計算機、記事本、ReactOS 小畫家、接龍；patch v784 已發，v785 未發。
- 主戰場是記事本「另存新檔」重畫慢：shell32 JUMBO 延遲建立後約 60M 直譯指令／40–43 秒，
  仍未順暢；剩餘 alpha 迴圈派送只降 53%，原因未明。
- 宿主加速（M1_ACCEL，含 alpha 迴圈原生化）預設全關，有決定性證據才討論預設開。

## 運作規則（與 Claude 協作）

- 每一次推進、每一次停手，都在 `docs/HANDOFF-wasm-wine.md` 留一節：
  做了什麼、量測數字與其限制、未做什麼、下一步依序是什麼。
- 設計決策寫進本檔（DESIGN.*）；未完成議題保留在 DESIGN.TODO.*，完成後移出 TODO。
- Worker 只 commit，不 push、不發版、不下載資產；push 與發版由 leader／使用者決定。
- 量測紀律：同一設定工作量變異未查清前，不宣稱加速比；取樣器本身會放大時間，
  數字要註明模式（完整／輕量）與收尾方式（deadline／event）。
