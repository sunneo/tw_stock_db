# 計畫：內建 clang／clang++（C0–C4）與 Doom

寫於 2026-12-09。依據：`docs/DESIGN.TODO.clang-and-wine.md`（使用者原話在該檔）、`docs/HARNESS.md`。
狀態：**計畫＋L0（不下載）已做；C0 之後等使用者決定下載來源與授權後才開工。** 下面所有大小、授權，凡寫「未查到」就是沒查到，不是 0。

## 0. 已讀到的現況（對照程式碼，不是猜）

| 項目 | 位置 | 現況 |
|---|---|---|
| LLVM IR 主機函式庫（SDL2／OpenGL／GTK3／OpenCL 的 JS 實作） | `renderer/src/uml/llvm_host.js` | `SIGS` 表（簽名）＋`impls`（實作）；`async: true` 的函式用 JSPI 暫停 wasm（`SDL_Delay`、`SDL_PollEvent`、`SDL_RenderPresent`、`gtk_main`） |
| 編譯器與 wasm 執行 | `renderer/src/uml/llvm_core.js` | `HOST` 表、`runHost(bytes, io, impls, abort, declares)`；內建最小 libc 以 IR 寫成（`LIBC_IR`／`LIBC_DEPS`，連結時才加入） |
| 範例 | `renderer/src/examples/llc/`（`game/`、`gui/`、`gpgpu/`、`conformance/`） | `.ll` 手寫 IR；README 說明用法 |
| 終端機指令登錄 | `renderer/src/floating-assistant.js`：指令表 `{ kind: 'llvm' }` 約第 82700 行；虛擬指令集合 `TERMINAL_VIRTUAL_SCRIPT_COMMANDS` 約第 85829 行；派送 `_runLlvmBuiltin` 約第 155600 行；`lli` 的分派約第 149772、150165 行 | 新增 `clang`／`clang++` 要改這三處。**本次不改 floating-assistant.js**（任務禁止），需由擁有者在 C0 做 |
| 原生執行包「分片下載＋雜湊」 | `main-ext.js` 的 `fetchBuiltin`（約第 1050–1145 行，內建 LoRA）：清單→逐片 `get`→逐片 sha256 與大小→整體 sha256→`.partial` 再改名；有 timeout、重試、清單快取退回 | **可直接重用的模式**：clang 下載器照這個寫，不要另發明 |
| 原生執行包的釘住來源核對 | `scripts/check-native-parts.js`（`--base` 或 `--git <commit>`，逐段 md5、合併後 sha256、manifest 與內嵌清單比對） | 重用其思路：發布前核對「釘住的 commit 與清單一致」 |
| 熱更新 | `main-ext.js` 的 `installChunkedUpdater`（md5）；技能 `publish-live-update-patch` | 新的根目錄 `.js` 要能被 require 才會熱更新；`main.js`、`package.json` 不能熱更新 |
| 本次新增 L0 | `scripts/clang-slice.js`、`scripts/clang-slice.test.js` | 見第 4 節 |

## 1. 依賴順序

```
L0（已完成：切片／驗證工具，假資料測試）
  └─ C0 hello world（需要使用者同意下載 clang 與 sysroot）
       ├─ C1 examples/llc 的 C 版（gui、game）
       │    └─ C2 OpenCL／GPGPU
       │         └─ C3 C++ 標準函式庫與多檔專案
       └─ D1 doomgeneric 平台層（不依賴 C1–C3 的 GPU 部分，但依賴 C0 的編譯）
            └─ C4 = D1–D3：Doom 在 run terminal 跑
```

Doom 的第一版只需要畫面、按鍵、計時，所以 D1 可以與 C1 並行（兩個 session，同一組工具鏈）；C2、C3 不擋 Doom。

## 2. C0–C4 每步

### L0　（已完成，不需下載）
- **做了什麼：** `scripts/clang-slice.js`：`pack`（gzip→每 20 MB 一片→寫 `<id>.gz.NNN` 與 `<id>.manifest.json`）、`verify`（逐片大小與 sha256）、`merge`（逐片核對→合併→整體 sha256→gunzip→解壓後 sha256→`.partial` 再改名）。
- **測試：** `node scripts/clang-slice.test.js`，用 45 MB 隨機假資料，11 項通過（切片 20/20/5、損毀指出哪一片、缺片、截斷、解壓 sha 錯、CLI 端到端、格式錯誤退出碼 2）。
- **完成標準（已達）：** 上列測試全部通過；`verify` 損毀時退出碼 1 並印出片名。
- **不做：** 不連網、不改 floating-assistant.js、不改 main.js／preload.js。

### C0　hello world 在 run terminal 執行
- **工作：**
  1. 取得 wasm 版 clang／lld 與 wasi sysroot（見第 3 節，等使用者同意）。
  2. 用 `clang-slice.js pack` 切片，放 vendor assets 分支（**需使用者同意＋另行決定分支**）。
  3. 新檔 `renderer/src/clang/toolchain.js`：清單解析、用到才下載（沿用 `fetchBuiltin` 的模式）、`IndexedDB`／`userData` 快取、合併後驗證。
  4. `floating-assistant.js`（擁有者改）：指令表加 `clang: {kind:'clang'}`、`clang++`；`TERMINAL_VIRTUAL_SCRIPT_COMMANDS` 加入；`_runClangBuiltin` 呼叫 toolchain，取得 wasm 後把輸出交給 `llvm_core` 的 `lli`，或直接 `clang` 輸出 `.wasm` 匯入 `env`。
  5. 主機函式 stub：只宣告 `llvm_host.js` 已實作的函式（不多宣告），缺的在連結時報「沒有實作：函式名」。
- **完成標準（可執行）：**
  - `node scripts/clang-slice.test.js` 通過。
  - 真 Electron 驗證（照記憶的做法：獨立 `--user-data-dir`、不佔 17923 埠、`FA_DEBUG_EVAL_FILE`）：run terminal 執行 `clang -o hello.wasm hello.c && lli hello.wasm`，輸出含 `hello`，退出碼 0；第二次執行不重新下載（看快取日誌）。
  - 切片下載中途斷線後重跑：已完成的片不重下，最後 sha256 通過。
- **風險：** wasm 版 clang 的輸出會用到 `phi`、wasm 內間接呼叫，現有 `llvm_core` 不支援（見 `examples/llc/README.md`）。**所以 C0 的 `clang` 應直接輸出 wasm，不走 IR→現有編譯器**（與 DESIGN 一致）。這一點要在 C0 的第一個測試就驗證。

### C1　`examples/llc` 的 C 版（gui、game）
- **工作：** 把 `renderer/src/examples/llc/game/sdl2_pong.ll`、`gui/sdl2_gl_triangle.ll`、`gui/gtk3_widgets.ll` 各寫一份 C 版（放 `renderer/src/examples/clang/`，**新目錄**）。用 `clang` 編，行為與 `.ll` 版對照。
- **完成標準：** 每支 C 版的 `clang` 產物在 run terminal 執行，畫面與 `.ll` 版對照（截圖的像素或事件計數一致；寫明量法）；`lli` 版不改。
- **風險：** SDL 的 `SDL_Event` 結構偏移與 `.ll` 版要一致（`llvm_host.js` 已依 SDL 2.0 結構寫）；`SDL_CreateWindow` 等旗標值要查 SDL 標頭。

### C2　OpenCL／GPGPU
- **工作：** `gpgpu/*.ll`（`nbody3d_cl.ll`、`fluid3d_cl.ll`、`interop_cl_gl.ll`、`opencl_vecadd.ll`）對應 C 版；OpenCL 主機函式 `clCreate*`／`clEnqueue*` 已在 `llvm_host.js`（`fa_cl_*` 為擴充）。
- **完成標準：** 與 `.ll` 版比對輸出（`scripts/eval/llc_consistency.build.js` 已有比對框架，重用）。
- **風險：** `clCreateFromGLBuffer` 等互通功能依賴 WebGL；只在能用 WebGL2 的環境驗證，其餘寫「未量」。

### C3　C++ 標準函式庫與多檔專案
- **工作：** clang++ 與 libc++（wasi 版）的 sysroot；多檔專案用 `llink`（現有）或 clang 的 `-c`／連結。
- **完成標準：** 一個 `std::vector`＋`std::string` 的小程式在 run terminal 跑出正確輸出；多檔專案（3 個 .cpp）編譯連結通過。
- **風險：** C++ 例外需要 wasm EH，現有 `llvm_core` 不支援例外（`-fno-exceptions` 先行）；sysroot 體積未查到。

### C4（＝Doom）　doomgeneric 在 run terminal 跑
分成 D1–D3，因為 Doom 的瓶頸是 libc 缺口與平台層，不是編譯器。

- **D1 平台層（新檔 `renderer/src/examples/doom/doomgeneric_fa.c`）：** 實作 doomgeneric 要求的六個函式（見第 5 節），透過一組新的主機匯入 `fa_dg_*` 與 GUI 橋接溝通（畫面 640×400、按鍵佇列、毫秒計時）。`DG_SleepMs` 要 `async`（JSPI）。
- **D2 libc 缺口補齊：** 見第 5 節清單。優先用 `llvm_core` 的 `LIBC_IR` 機制（IR 寫）補缺的 `string.h`／`ctype.h`，`rand`／`time`／`qsort` 也一樣；需要 `vsnprintf`、`fprintf`、`sscanf` 時在 `llvm_host.js` 加（JS 實作，同 printf）。
- **D3 Freedoom 資料與執行：** 用 Freedoom 的 `freedoom1.wad`（只在使用者同意下載後，放 vendor 分支、切片）。`doom -iwad freedoom1.wad` 在 run terminal 出現標題畫面，能開新局、按鍵移動。
- **完成標準（可執行）：**
  - 標題畫面：與 Freedoom 官方預覽截圖比對，前三張 `DG_DrawFrame` 的畫面 hash 固定（同一種子、同一輸入序列）。
  - 按鍵：送出「向前」「開火」，遊戲內玩家位置或子彈數改變（用 `-timedemo` 或固定輸入腳本驗證，不靠肉眼）。
  - 效能：寫明 fps 與機器規格；不寫「順」之類字眼。
- **聲音：** doomgeneric 預設無聲音。音效另案（SDL 佇列模式可以，見 `llvm_host.js` 的 `SDL_QueueAudio`），不在 C4 完成標準內。
- **風險：**
  - doomgeneric 的 `DG_ScreenBuffer` 是 `uint32_t`（ARGB 或 RGBA？標頭未寫，**未查到**，要讀 `doomgeneric_sdl.c` 確認）。
  - 現有 `SDL_*` 實作沒有 `SDL_CreateTexture`／`SDL_UpdateTexture`，所以不能直接用 `doomgeneric_sdl.c`；走自己的平台層。
  - GPL-2.0：doomgeneric 是 GPL，**不能併進主程式**；要放獨立資產（見第 3 節與使用者的 wspi-wasm-assets 考慮）。平台層 `doomgeneric_fa.c` 的授權要跟著決定。

## 3. 下載清單（**這一批沒有下載任何東西**，需要使用者同意，由 leader 去問）

| 項目 | 檔名／來源 | 大小 | 授權 | 用途 | 狀態 |
|---|---|---|---|---|---|
| clang／clang++／lld（wasm） | npm `@yowasp/clang`（https://www.npmjs.com/package/@yowasp/clang） | 未查到（頁面 403，無法讀；舊筆記提過 ~102 MB 未查證） | 未查到（頁面 403） | C0–C4 編譯器本體 | 待決定：用這個，或自己從 LLVM 原始碼編成 wasm |
| WASI sysroot（libc／libc++ 標頭與程式庫） | wasi-sdk-34 release（https://github.com/WebAssembly/wasi-sdk/releases）：`wasi-sdk-34.0-x86_64-linux.tar.gz` | 183 MB（整包；sysroot 是否能單獨取出未查到） | 未查到（LICENSE 未讀） | C0 起的標準函式庫 | 待決定：整包或只取 sysroot 部分 |
| compiler-rt builtins（wasm） | wasi-sdk-34 release：`libclang_rt-34.0.tar.gz` | 756 KB | 未查到 | 編譯器執行期支援 | 待決定 |
| doomgeneric 原始碼 | https://github.com/ozkl/doomgeneric | 未查到 | GPL-2.0（GitHub 側欄顯示；LICENSE 檔未讀） | D1 Doom 原始碼 | 待決定；GPL 元件的存放方式見 DESIGN 的 wspi-wasm-assets 段，**目前不動那個 repo** |
| Freedoom 遊戲資料 | https://github.com/freedoom/freedoom/releases（0.13.0，Latest）：`freedoom1.wad`、`freedoom2.wad` | 未查到（資產列表有 7 個，未展開） | 未查到（COPYING／README 未讀） | D3 遊戲資料（預設用它，不附原版 WAD） | 待決定 |

下載前需要的確認（給 leader 問使用者）：
1. 同意下載上表哪幾項，以及 clang 要用 `@yowasp/clang` 還是自己編。
2. wasi-sdk 183 MB 整包是否可接受（會切成約 10 片；sysroot 只取一部分會更小，但未查到能否單取）。
3. Freedoom 的 WAD 要下載哪一個（`freedoom1` 或 `freedoom2`）。

## 4. L0 的實際檔案

- `scripts/clang-slice.js`：切片與驗證工具（pure 函式＋CLI；`pack`／`verify`／`merge`）。
- `scripts/clang-slice.test.js`：11 項測試，假資料，不連網。
- 清單格式（`format: "fa-toolchain-slices"`、`version: 1`）：`items[]` 每項含 `archive`（gz，合併後核對）、`decompressed`（真正要用的檔，解壓後核對）、`parts[]`（每片 file／size／sha256）、`slice_bytes`。
- 片檔名：`<id>.gz.000` 起。切片上限預設 20 MB（`--slice-mb` 可改，測試用）。

## 5. Doom 平台函式與 libc 缺口（盤點）

**doomgeneric 要求平台實作（來源：`doomgeneric/doomgeneric.h`，2026-12-09 讀取）：**
- `DG_Init()`、`DG_DrawFrame()`、`DG_SleepMs(uint32_t)`、`DG_GetTicksMs()`、`DG_GetKey(int*, unsigned char*)`；`DG_SetWindowTitle` 為可選。
- 全域 `DG_ScreenBuffer`（`pixel_t`＝`uint32_t`，除非定義 CMAP256）；預設 640×400（`DOOMGENERIC_RESX`／`RESY` 可改）。像素通道順序：**未查到**。

**主機端現況對照（`llvm_host.js` 的 `SIGS`／`impls`）：**

| 需要 | 現況 | 缺口 |
|---|---|---|
| 畫面（每幀 640×400 像素） | 有 `SDL_RenderDrawPoint`／`RenderFillRect`／`RenderPresent`、GL 批次 | **沒有** 整張影像上傳（`SDL_CreateTexture`／`SDL_UpdateTexture`／`SDL_RenderCopy`）。D1 要新增 `fa_dg_present(ptr,w,h)` 直接收像素 |
| 按鍵 | `SDL_PollEvent` 有、事件結構對 SDL 2.0 | `DG_GetKey` 要的是 doomgeneric 自己的鍵碼映射；由 `fa_dg_get_key` 從 GUI 事件轉，**新增** |
| 計時 | `SDL_GetTicks`、`SDL_Delay`（async） | 可直接用，`DG_SleepMs` 包 `SDL_Delay` |
| 視窗標題 | `SDL_SetWindowTitle` | 有 |
| 聲音 | `SDL_QueueAudio` 等佇列模式 | Doom 本身不需要；另案 |
| libc：字串 | 內建 IR libc：`strlen`、`memcpy`、`memset`、`memcmp`、`strcmp` | **缺** `strncmp`、`strcpy`、`strncpy`、`strcat`、`strchr`、`strrchr`、`strstr`、`strdup`、`memmove`、`strtol`、`strtod` |
| libc：ctype | 無 | **缺** `toupper`、`tolower`、`isspace`、`isalpha` 等（doom 會用） |
| libc：格式化 | `printf`、`snprintf`、`sprintf`（JS 實作，可變參數） | **缺** `vsnprintf`、`fprintf`、`vfprintf`、`sscanf`；`stdout`／`stderr` 全域 |
| libc：檔案 | `fopen`、`fclose`、`fread`、`fwrite`、`fgets`、`fputs`、`fseek`、`ftell`、`feof`、`remove`、`rename`、`access` | 有；`fprintf` 缺 |
| libc：記憶體 | 內建 `malloc`、`calloc`、`free`、`realloc` | 有 |
| libc：時間與亂數 | 無 | **缺** `time`、`gettimeofday`、`clock`、`rand`、`srand`（doom 的 `I_GetTime` 可走 `DG_GetTicksMs`，`rand` 可走 IR） |
| libc：其他 | 內建 `exit`；`abort` 未確認（`llvm_core.js` 有 7 處提到，未確認是否為 libc 符號） | **缺** `getenv`（回 NULL 即可）、`qsort`、`usleep`、`__assert_fail`、`errno`；`abort` 待確認 |
| libm | `sin`、`cos`、`sqrt`、`floor`、`pow`… 完整 | 有 |

**結論：** 主機端的 SDL／GL 夠用來做 D1 的平台層，但**畫面上傳**與**鍵碼映射**要新增；libc 大約缺 30 個左右的函式，多數可以用 IR 寫進 `LIBC_IR`（比 JS 便宜），`vsnprintf`／`fprintf`／`sscanf` 在 JS 實作較省事。

## 6. 風險（總表）

1. **clang 輸出的 IR 特性**：`phi`、間接呼叫、例外。C0 直接出 wasm 可避開現有編譯器的限制，但 `llvm_core` 的 `lli` 路徑仍不支援。
2. **下載體積與授權**：clang 與 sysroot 合計約 200 MB 以上（clang 未查到）；GPL 元件不能併進主程式。
3. **終端機指令登錄**：`clang` 要進斜線選單才能告訴使用者（HARNESS 規則：未登錄的指令不要跟使用者說）。
4. **C0 之前的 libc**：`printf` 的格式字串只支援 JS 版有的格式，`%s` 大小寫、`%lld` 要實測。
5. **效能**：Doom 每幀 64 萬像素經 JS 上傳，必須量 fps；未量前不寫數字。
6. **熱更新**：`main-ext.js` 等根目錄 `.js` 改動要走 `publish-live-update-patch`；新的 `renderer/src/clang/*` 會隨 renderer 更新。

## 7. 本計畫不做的事

- 不下載任何東西（第 3 節全部待使用者同意）。
- 不改 `renderer/src/floating-assistant.js`、`main.js`、`preload.js`。
- 不碰 `renderer/src/group_train/`、`docs/PLAN.wasm-wine.md`、wspi-wasm-assets 倉庫。
- 不發版、不 push。

## 8. 補充（使用者 2026-12-09）：模擬器內的 /usr 要有對應的 include 與 lib

- **要求：** clang／clang++ 在模擬器（終端機沙盒）裡執行時，沙盒的 `/usr` 必須有與 clang 預期相同的 `include/`、`lib/`（含 `share/`），否則 `#include <stdio.h>` 與連結 libc 會失敗。
- **依據（已核對）：** `@yowasp/clang` 的 `llvm-resources.tar` 內路徑以安裝前綴為根：`include/`（C 標頭與 `include/c++/v1`）、`lib/wasm32-wasip1/`（`libc.a`、`libc++.a`、`crt1*.o`）、`share/libc++/v1`。目標三元組必須是 `wasm32-wasip1`（`wasm32-wasi` 找不到標頭）。
- **實作要點（C0 要做）：** 安裝工具鏈時把這個 tar 的 `include/`、`lib/`、`share/` 解到沙盒的 `/usr` 下，之後 clang 的預設搜尋路徑直接命中。切片下載後驗證 sha256，再解壓。
- **驗收：** 沙盒內執行 `clang -print-search-dirs`、`echo '#include <stdio.h>' | clang -E -`、`clang hello.c -o hello && ./hello` 都成功，且 `/usr/include/c++/v1/iostream` 可以 `clang++` 編過。
- **目前狀態：** 只在 Node 驗證（`ai-temp\clang-toolchain\hello`）。沙盒 `/usr` 尚未實作。
