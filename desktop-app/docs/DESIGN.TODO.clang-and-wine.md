# TODO：內建 C/C++ 編譯器（clang）與類 Wine 環境

寫於 2026-12-09。狀態：**只記錄與初步評估，尚未開工**。下面的外部資料只看過搜尋摘要，沒有實測。

## 使用者原話（逐字，2026-12-09）

> TODO: 我們有機會在裡面提供一個c/c++編譯器嗎?例如clang/clang++，在裡面放stub，放到vendor assets branch，用到才下載，用壓縮檔, 20MB切片的方式在github，提供可以build出examples/llc的相關程式，包括 gui, opencl, gpgpu的範圍。甚至可以build出

> TODO: 我們有機會在裡面支援類似wine的環境嗎?類似wine.wasm(wspi)，然後gui/audio/process/thread/socket等都接到我們現有的橋接 api，就像在raspberry pi可以用box86+wine執行windows上安裝的遊戲一樣

使用者補完第一段最後一句（2026-12-09，逐字）：

> 甚至可以build出open source的幾套遊戲，例如doom in llc/lli

## TODO 1：clang／clang++

**判斷：可行。**

- 現成基礎：clang＋lld 已有編成 WebAssembly、輸出也是 WebAssembly 的套件（[@yowasp/clang](https://socket.dev/npm/package/@yowasp/clang)）。搜尋到的大小是某次非瀏覽器執行下載約 102 MB（未查證）。
- 建議做法：clang 直接輸出 wasm，把 SDL2／OpenGL／GTK3／OpenCL 的函式留成 `env` 匯入，接現有的 `uml/llvm_host.js`。不要走「clang 產生 .ll 再給現有的 IR 編譯器」：現有編譯器不支援 `phi`、wasm 內間接呼叫等，clang 的輸出會用到。
- 要做的部分：stub 標頭檔（只宣告主機端有實作的函式）、C／C++ 標準函式庫的 sysroot、斜線指令或終端機指令 `clang`／`clang++`。
- 散佈：照使用者指定，vendor assets 分支、壓縮、20 MB 切片、用到才下載，逐片驗雜湊（沿用原生執行包的做法）。
- 風險：現有主機端只實作 API 的子集，編得過不代表跑得動，缺的函式要在連結時就講清楚；`pthread` 需要跨來源隔離。

分步：C0 hello world 編譯並在 run terminal 執行 → C1 編出 `examples/llc` 對應的 C 版（gui、game）→ C2 OpenCL／GPGPU → C3 C++ 標準函式庫與多檔專案 → C4 開源遊戲。

C4：能用 clang 建置開源遊戲並在 run terminal 執行（使用者舉例 Doom）。建議從 doomgeneric 這類只需少數平台函式（畫面、按鍵、計時）的移植版開始，接 SDL2 橋接。程式是 GPL，遊戲資料另外有授權：預設用開源的 Freedoom，不附原版 WAD。聲音另需橋接的串流音訊。尚未查證 doomgeneric 在現有橋接上缺哪些函式。

## TODO 2：類 Wine 環境

**判斷：小型、舊的 32 位元程式有機會；「像 Pi 上 box86＋Wine 那樣跑安裝的遊戲」目前不要期待。**

- box86 的做法搬不過來：它把 x86 動態翻成 ARM 原生指令，並直接呼叫主機的原生函式庫。在 wasm 裡兩者都要另做。
- 只把 Wine 編成 wasm 也不夠：Windows 的 `.exe` 是 x86 機器碼，還需要一個 x86 模擬器。
- 現成方案：[Boxedwine](https://www.xda-developers.com/boxedwine-emulate-windows-applications-web-browsers/)（x86 模擬＋Wine，可編成 wasm，GPL-2.0）。搜尋摘要提到速度偏慢、網頁版發行版不支援 Direct3D 與 64 位元程式（未查證）。
- 橋接：畫面、聲音、輸入可以接現有橋接；process／thread／socket 要在模擬器的系統呼叫層接，工作量大得多。瀏覽器沒有原始 socket，只能經代理。
- 授權：GPL，只能當另外下載的獨立元件，不併進主程式。
- Windows 桌面版本來就能直接執行 `.exe`，這功能主要對網頁版與非 Windows 有價值。

分步：W0 拿 Boxedwine 原樣在 app 裡跑一個自寫的小程式並量速度 → 依結果決定要不要接橋接。

## GPL 元件的存放（使用者 2026-12-09，逐字）

> 我會考慮把這類gpl的放到https://github.com/sunneo/wspi-wasm-assets

狀態：考慮中，尚未放任何東西。放的時候每個元件要附：授權全文、對應版本的完整原始碼（或固定到確切提交的取得方式）、修改過的部分與建置腳本。主程式只在使用者要用時下載，不併入主程式的檔案。Freedoom 等遊戲資料附它自己的授權。

## TODO 2 目標修正（使用者 2026-12-09，逐字）

> 我不要只對windows桌面版，而是就是一個abi-level的wine，但是要做到類似box86, 跑的過程中，把程式進行dynarec，這樣速度就會隨著執行起來後趨近原生

本節取代上面「主要對網頁版與非 Windows 有價值」「先期待舊小程式」的定位：目標是各平台共用的 ABI 層相容環境，加執行期動態重編譯。尚未開工，以下是設計判斷，數字都未實測。

- **wasm 裡做得到 dynarec**：熱的 x86 區塊翻成 wasm 模組，執行期 `WebAssembly.compile`，再由瀏覽器編成原生碼。冷碼先直譯，熱了才翻，翻好的區塊直接串接。
- **趨近原生在 wasm 做不到**：x86→wasm→原生是兩層翻譯，另有旗標模擬、記憶體邊界檢查、間接跳躍查表。預估純運算熱迴圈仍慢數倍（估計，要量）。
- **整體速度的主要手段是函式庫轉接**（box86 也是這樣）：圖形、聲音、輸入、socket、檔案的 DLL 呼叫不模擬，直接接到橋接 API 在外面原生執行。重運算在 GPU 上的遊戲，受模擬拖累的比例小很多。
- **兩個後端共用同一套 ABI 轉接層**：
  - 網頁：x86→wasm dynarec。
  - 桌面原生：x86 主機的 Linux／macOS 不需要翻譯指令，直接跑 Wine；ARM 主機用 box64 類原生 dynarec。要接近原生只能靠這個後端。
- 要處理：自我修改碼使翻譯失效、執行緒的記憶體順序、例外處理（SEH）、大量小模組的編譯成本。

分步：W0 量現成方案的基準（直譯與 wasm JIT 各多慢）→ W1 最小 x86 直譯器＋區塊翻譯，跑自寫的運算程式並對原生量倍數 → W2 DLL 轉接（畫面、聲音、輸入）→ W3 執行緒、socket、行程。
W0／W1 的倍數決定要不要自建模擬器，還是在現成的上面加轉接層。

## TODO 2 再次修正（使用者 2026-12-09，逐字）

> 我沒有要讓原生變成真的原生，即使是桌面板，因為如果跑原生，我就會直接原生環境跑起來，而是把wasm做到無限接近原生

取消上一節的「桌面原生後端」。只有 wasm 一個後端（網頁與桌面共用），目標是把它做到盡量接近原生，用「相對原生的倍數」逐版量。以下手段都未實測。

- **天花板**：直接從原始碼編的 wasm 本來就比原生慢（2019 年的研究 "Not So Fast" 量到平均約慢 1.5 倍，未重新查證）。x86 翻 wasm 的目標是逼近這條線，不是 1.0。
- 分層翻譯：直譯 → 基本區塊 → 熱區域整段重編，讓瀏覽器的最佳化器拿到大函式。
- 還原 x86 函式與迴圈成 wasm 的結構化控制流；暫存器放 wasm 區域變數。
- 旗標只在有人讀時才算（活性分析）。
- 訪客 32 位元位址直接對到線性記憶體；SSE 對 SIMD128；執行緒用共享記憶體；間接跳躍用函式表與尾呼叫。
- 載入時整個 exe 先靜態預翻，翻不到的才留給執行期。
- 翻譯結果存起來（IndexedDB／磁碟），第二次啟動直接是熱的。
- DLL 轉接到橋接 API（圖形走 WebGL／WebGPU）。

W0 加量一項基準：同一支 C 程式的「原生」「clang 直接編 wasm」「現成 x86 模擬跑它的 exe」三者倍數。
