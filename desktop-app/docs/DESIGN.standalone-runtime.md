# 獨立 runtime 設計：wine-on-web、python-bridge、WebGL／WebGPU

狀態：**盤點與設計文件**。本文件不動程式、不建 repo、不 push。repo 名稱與公開與否**未決定**（見 §4.6）。

依據：本次用 grep、讀檔實測的結果，檔案與行號都是寫檔當下的 `desktop-app` 分支狀態。凡是沒有實測的，文中明講「未查證」（見 §5）。

---

## 0. 結論摘要

1. **最乾淨、最先搬的是 winewasm 核心**（`wasm_emit.js`、`x86_subset.js`、`x86_jit.js`、`linux_abi.js`）。它只 `require` 自己的檔案（`linux_abi.js:32`、`x86_jit.js:32`），沒有 DOM 或 app 全域依賴；檔案系統、時鐘、stdout 已經是注入的（`linux_abi.js` 的 `createInt80` 接受 `fs`、`clock`、`sink`）。
2. **已經有獨立的先例：`renderer/src/gpgpu/`**。它自己有 `package.json`（`js-gpgpu` 1.13.0，MIT）、`LICENSE`、`index.js`、`layout.json`，而且模組裡**沒有任何往外的相對路徑引用**（實測 0 筆）。app 端用 `scripts/gpgpu-pin.json` 鎖版、`scripts/embed-code-ui.js` 的 `resolveSrc` 對應、`scripts/gpgpu-patch.js` 疊加補丁來取用。拆 repo 應以這個做法為模板。
3. **最大的耦合不在模組裡，而在 app 本體**：`renderer/src/floating-assistant.js`（約 17 萬行，內含大量嵌入字串）直接用 `window.desktopAPI`（184 次）、把模組原始碼嵌入成 `FA_*_SRC` 字串再 `new Function` 執行、自己建 Worker、自己管終端機沙盒檔案與輸出。**接線點必須搬出來，變成 host 介面。**
4. `gui/` 的模組之間**不是用 `require` 連結，而是用全域名稱**（`root.AiChatGuiBridge` 等），由 app 用 `new Function` 組起來（`floating-assistant.js:152888–152891`）。`js_program.js` 是 app 專屬（它註冊 `window.swap`／`window.audio`／`window.gui`）。
5. **授權缺口**：根目錄 `LICENSE` 是 MIT；`THIRD-PARTY-NOTICES.md` **沒有 Pyodide 與 Wine 的條目**（grep 實測 0 筆）；`renderer/src/gpgpu/THIRD-PARTY-NOTICES.md` 首行寫著「（骨架）」。分拆前必須補。

---

## 1. 邊界盤點

### 1.1 檔案與分類

| 區域 | 檔案 | 角色 | 依賴（實測） | 分類 |
|---|---|---|---|---|
| winewasm | `wasm_emit.js` | x86→wasm 的 wasm 二進位編碼器 | 無 | **核心** |
| winewasm | `x86_subset.js` | 直譯器與狀態區（`S`，Int32Array） | 無 | **核心** |
| winewasm | `x86_jit.js` | 區塊翻譯器 | `require('./wasm_emit.js')`、`./x86_subset.js`（`:32`） | **核心** |
| winewasm | `linux_abi.js` | Linux i386 系統呼叫層（UMD；`:32` require x86_subset，`:810` 取 x86_jit） | 只有自己的檔案 | **核心（ABI）** |
| winewasm | `workloads.js` | 測試用負載 | `root.WineWorkloads` | 測試 |
| winewasm | `*_test.js`、`bench_*.js`、`safety_child.js` | 測試與基準 | Node：`child_process`（`bench_l2.js:9`）、`worker_threads`（`safety_child.js:134`） | **測試**，不隨核心發佈 |
| winewasm | `samples/` | 客體樣本（ELF；expected 由 WSL 原生產生） | — | 測試資料 |
| winewasm | `wine-build/` | 自編 Wine／glibc 的 bash 腳本（WSL） | 不隨核心 | 建置 |
| gui | `gui_bridge.js` | 協定核心（`root.AiChatGuiBridge`，`:22`） | 無 DOM、無全域 | **核心協定** |
| gui | `zenity.js` | zenity 相容對話框（`root.AiChatZenity`，`:11`） | 無 DOM、無全域 | **核心** |
| gui | `py_async.js` | 判斷 Python 程式要不要開視窗（`root.AiChatPyAsync`，`:5`） | 無 | **核心** |
| gui | `gui_host.js` | 視窗主機（`root.AiChatGuiHost`，`:6`）；畫面用注入的 `views`；`AudioContext` 經 `view.AudioContext`（`:260`）；量測鉤子 `globalThis.FA_GUI_AFTER_GLFRAME`（`:168`） | 注入的 DOM | **DOM 介面（可注入）** |
| gui | `gui_render.js` | 把快照畫成 DOM（`root.AiChatGuiRender`，`:5`）；`doc` 注入（`:311`）；WebGL2 canvas（`:48`）；指標鎖定（`:1001`、`:1026`） | 注入的 `doc` | **DOM 介面（可注入）** |
| gui | `audio_host.js` | Web Audio 主機（`root.AiChatAudioHost`，`:19`）；`opts.AudioContext` 可注入，沒有才讀全域（`:33`） | 全域（有預設） | **可注入** |
| gui | `py_worker.js` | Python 在 module Worker 裡跑（`root.AiChatPyWorker`，`:6`）；`base`（Pyodide 網址）是參數（`:12`）；Worker 內用 `self.navigator.gpu`、`OffscreenCanvas`（`:57–58`） | 瀏覽器 Worker | **瀏覽器 Worker（可注入）** |
| gui | `js_program.js` | JS 程式（`root.AiChatJsProgram`，`:6`）；註冊 `window.swap`（`:204`）、`window.audio`（`:217`）、`window.gui`（`:228`）；`window` message（`:20`）；iframe（`:255–291`） | window、document | **app 專屬** |
| gpgpu | `renderer/src/gpgpu/`（`js-gpgpu` 1.13.0） | GPU 計算層：`core/`（UMD `root.FaGpuCore`，`gpu_core.js:10`）、`core/kir_*.js`、`ops/`、`platform/`、`cudaweb/`、`opencl/`、`tests/` | **對外 require：0 筆**（實測） | **核心（已自成一包）** |
| gpu | `renderer/src/gpu/`（88 個 JS） | app 側的介面層；多數是 gpgpu 的包裝或 studio-lib 的呼叫端（`gpu/*.js` 有 6 處 `../studio-lib/training/train_step_device.js`、3 處 `train_fused.js`） | 指向 studio-lib 與 gpgpu | **app 接線層** |
| pybridge | `fa_bridge.py` | 通訊層：`IN_BROWSER = sys.platform == "emscripten"`（`:23`）；網頁版 `import _fa_pybridge`（`:52`、`:64`）；桌面版檔案信箱 `req-*.json`／`res-*.json`（`:73–74`） | Pyodide 或檔案系統 | **核心（傳輸層）** |
| pybridge | 其餘 `fa_*.py`、`gui.py`、`guitpl*.py`、`cudaweb.py` 等 26 個 `.py` 之中的 11 個 | 各種能力（http、sqlite、gpu、pygame、opengl…） | 11 個檔案有 `import js`／`pyodide`（實測） | 依 `fa_bridge` 的傳輸層 |

### 1.2 依賴方向（實測）

- **winewasm 核心**：只依賴自己（`wasm_emit` ← `x86_jit`；`x86_subset` ← `linux_abi`、`x86_jit`）。
- **gui**：模組之間沒有 `require`（grep 實測；唯一的 `import()` 是 `py_worker.js:23` 的 Pyodide 動態載入）。連結靠全域名稱：`root.AiChat*`。app 用 `_faGuiModule`（`floating-assistant.js:152888–152891`）以 `new Function('module', src)` 組起來。
- **gpgpu**：對外 0 筆。
- **gpu（app 接線層）**：依賴 `../studio-lib/` 與 `../gpgpu/`。這是 app 內的耦合，不是獨立包的一部分。
- **pybridge**：`fa_bridge.py` 是傳輸層，其餘 `fa_*.py` 透過它呼叫。

### 1.3 WebGL 與 WebGPU 的位置（實測）

- **WebGPU**：`gpgpu/core/gpu_core.js:251–259`（`navigator.gpu.requestAdapter`）；`gpgpu/core/device_pick.js:18`、`:62–63`；`gpgpu/core/kir_webgpu.js:353–354`（`OffscreenCanvas` 與 `getContext('webgpu')`）；`gui/py_worker.js:57–58`（Worker 內的 `self.navigator.gpu`）。
- **WebGL2**：`gpgpu/core/gpu_core.js:955–962`（`opts.webgl2` 注入，沒有才 `document.createElement('canvas')` 再 `getContext('webgl2')`）；`gpgpu/core/kir_webgl2.js`；`gui/gui_render.js:48`。
- 結論：WebGL／WebGPU 的入口**已經有部分注入點**（`opts.webgl2`、`kir_webgpu.js` 的 `makeCanvas`），但 `navigator.gpu` 是直接讀全域。

---

## 2. 接出去的點（完整表）

「接出去」指：模組直接碰 app 或瀏覽器的全域、DOM、儲存、網路、Worker、檔案系統。

| # | 類別 | 位置（檔案:行） | 現在做什麼 | 建議的注入點（§3） |
|---|---|---|---|---|
| 1 | Electron 橋接 | `renderer/src/floating-assistant.js` 內 184 次 `window.desktopAPI`；`preload.js:8`（`contextBridge.exposeInMainWorld("desktopAPI", …)`） | 檔案、程序、設定 | `host.fs`、`host.settings` |
| 2 | 嵌入字串＋`new Function` | `floating-assistant.js:4649`（`FA_GPU_CORE_SRC`）、`:4655`（`FA_WINE_SRC`）、`:4960–4975`（`FA_GUI_*`）、`:152888–152891`（`_faGuiModule`）；產生器 `scripts/embed-code-ui.js:62–265` | 把模組原始碼嵌入 app 字串，執行時 `new Function` | 改為 build 時 bundle（或 package import）；不再手工同步字串 |
| 3 | Worker 工廠 | wine：`floating-assistant.js:153498–153507`（Blob URL＋`new Worker(url)`）；`:127947`、`:135855`；gui：`gui/py_worker.js`（`workerSource`，約 `:79464` 的 Blob）；gpgpu：`ops/cpu_gemm_rows.js:120`、`:149`（`new Worker(src,{eval:true})`）、`ops/cpu_share.js:97` | 各自建立 Worker | `host.workers.create(source)` |
| 4 | 沙盒檔案系統 | `floating-assistant.js:153480–153530`（`_terminalRunElf`：`_terminalSandboxFileBytes`、`_writeBytesToTerminalFs`）；另見 `:123520`、`:124369`、`:124395`。單檔上限 8 MB、合計 32 MB（`:153490` 一帶） | 把終端機沙盒接成 wine 的 `fsio` | `host.fs` |
| 5 | 終端機輸出與中止 | `floating-assistant.js:153507–153510`（`session.term.write`、`_terminalRegisterAbort`）；zenity 等待 120 秒（`:124268`） | 直接寫終端機、註冊中止 | `host.terminal`（write、abort） |
| 6 | GUI 視窗 DOM | `gui/gui_host.js:122–157`、`:210`、`:276–277`、`:329–330`（`querySelector`，`views` 注入）；`gui/gui_render.js:311`（`doc` 注入）、`:48`（WebGL2） | 視窗、canvas、節點 | `host.window`、`host.gpu.makeCanvas` |
| 7 | 全域名稱（註冊） | `gui/js_program.js:204`、`:217`、`:228`（`window.swap`、`window.audio`、`window.gui`）、`:20`（message）；`gui/gui_host.js:168`（`globalThis.FA_GUI_AFTER_GLFRAME`）；UMD root：`WineLinuxAbi`、`WineX86Jit`、`WineWasmEmit`、`WineWorkloads`、`AiChat*`、`FaGpuCore`（`gpgpu/core/gpu_core.js:10`） | 把模組掛到全域 | 核心只 `export`；全域註冊交給 host 的薄 shim |
| 8 | AudioContext | `gui/audio_host.js:33`（沒有 `opts.AudioContext` 才讀全域）；`gui/gui_host.js:260`（經 `view.AudioContext`） | 瀏覽器音訊 | `host.audio.createContext` |
| 9 | WebGPU 全域 | `gpgpu/core/gpu_core.js:251–259`；`gpgpu/core/device_pick.js:18`、`:62–63`；`gpgpu/core/kir_webgpu.js:353–354`；`gui/py_worker.js:57–58` | `navigator.gpu`、`OffscreenCanvas` | `host.gpu.nav`、`host.gpu.makeCanvas` |
| 10 | WebGL2 | `gpgpu/core/gpu_core.js:955–962`；`gpgpu/core/kir_webgl2.js`；`gui/gui_render.js:48` | `canvas.getContext('webgl2')` | `host.gpu.makeCanvas`（已有 `opts.webgl2`） |
| 11 | 本機儲存 | `gpgpu/ops/mm_ops.js:206`（`localStorage 'fa_gpu_profile'`）；`gpgpu/examples/pixart_gpu_continuity/index.html:120`（`indexedDB 'pixart_cont'`，示範頁） | 效能設定快取 | `host.storage` |
| 12 | 寫死的網址 | `gpu/qwen_models.js:45`（`https://huggingface.co/…`）；`gpgpu/platform/cl_host_page.js:94`（`https://pypi.org/pypi/pyopencl/…`，`fetchFn` 已注入但 URL 寫死）。`gpu/qwen_models.js:76` 的 `deps.fetch` 已注入 | 下載模型、套件中繼資料 | `host.net.fetch`、`host.assets.base(name)` |
| 13 | Pyodide 網址 | `gui/py_worker.js:12`、`:23–24`（`base` 參數）；`floating-assistant.js:84286`（`FA_ASSET_URLS.pyodideJsBase = 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/'`） | CDN | `host.assets.base('pyodide')` |
| 14 | wine 資產 | rootfs 由呼叫端傳入（`floating-assistant.js:153498` 的 `fsio`）；資產 repo 是 `wspi-wasm-assets`（見 `docs/PLAN.wasm-wine.md` §0F）。程式碼裡**沒有**寫死 wspi 網址（grep 實測） | 資產由 app 放進沙盒 | `host.assets.base('wine')`（未來由 host 取檔） |
| 15 | Python 通道 | `pybridge/fa_bridge.py:23`（`IN_BROWSER`）、`:52`／`:64`（`_fa_pybridge`）、`:73–74`（檔案信箱）；`floating-assistant.js:131626`（信箱目錄 `.floating-assistant/pybridge/rpc`）、`:131643`（`rawfs.mkdir`）、`:131924`（`registerJsModule('_fa_pybridge', …)`） | 兩種通道：信箱或 JS 模組 | `host.pyBridge`（transport：`mailbox` 或 `jsModule`） |
| 16 | 時鐘 | `linux_abi.js`：`createInt80` 的 `opts.clock`（預設 `Date.now`）；`runProgram` 把 `opts.clock` 傳進去 | 已注入 | `host.clock`（保留） |
| 17 | 中止 | `linux_abi.js`：`runProgram` 的 `opts.shouldStop`；Worker 內用 `Atomics`（`x86_subset.js` 的 `FUEL_SLOT`） | 已可注入 | `host.abort`（AbortSignal 或 `shouldStop`） |
| 18 | 剪貼簿 | **現有模組沒有**（grep 實測） | — | 新增項目，不是搬遷 |

---

## 3. 建議的 host 介面（注入式接線）

原則：**核心只 `export` 純函式與類別；所有 I/O 都經過一個 `host` 物件進來；沒有傳 `host` 時用預設實作，行為與現在相同。** 每個介面給最小簽名，並標註現有程式哪裡要改。

```text
createRuntime({ host, modules })   // modules：要載入哪些核心（winewasm、gui、gpgpu、pybridge）
host = {
  fs:       { read(path) -> Uint8Array | null,
              write(path, bytes),
              exists(path) -> bool,
              isDir(path) -> bool,          // 新增（目前 getdents64 回 NOTDIR）
              list(dir) -> string[] },       // 新增
  window:   { create(spec) -> handle,        // spec：{ title, w, h, ... }
              post(handle, msg),
              close(handle),
              onEvent(handle, cb) },          // 事件：點擊、鍵盤、指標
  pointer:  { lock(handle) -> Promise<bool>, unlock() },   // 目前只在 gui_render.js:1001/:1026
  clipboard:{ readText() -> Promise<string>, writeText(s) }, // 新增：現有模組沒有
  audio:    { createContext(opts) -> AudioContext-like },
  net:      { fetch(url, init) -> Promise<Response> },
  assets:   { base(name) -> string },        // 'pyodide' | 'wine' | 'gpu-models' ...
  workers:  { create(source, opts) -> WorkerLike },   // source：字串或 URL
  gpu:      { nav: navigator-like | null,    // WebGPU 入口
              makeCanvas(w, h) -> canvas | OffscreenCanvas,
              webgl2(opts) -> WebGL2RenderingContext | null },
  storage:  { get(key) -> string | null, set(key, value) },
  terminal: { write(bytesOrString, style), onAbort(cb) -> unregister },
  pyBridge: { transport: 'mailbox' | 'jsModule', ... },
  log:      { info(m), warn(m), error(m), progress({ label, done, total }) },
  clock:    () => number,                    // 毫秒
  abort:    AbortSignal | { shouldStop() -> bool }
}
```

### 3.1 每一項的現況與要改的地方

| 介面 | 現況（已有的注入） | 要改的地方 |
|---|---|---|
| `fs` | `linux_abi.js` 的 `runProgram` 已接受 `opts.fs`（`read`／`write`／`exists`） | `floating-assistant.js:153498` 的 `fsio` 改成從 `host.fs` 取；`isDir`／`list` 是新增（目前 `getdents64` 直接回 `-ENOTDIR`，`linux_abi.js`） |
| `window` | `gui_host.js` 的 `views` 注入（畫面由 app 給） | `js_program.js` 的 `window.*` 全域（`:204`、`:217`、`:228`）改成 host 提供的物件；`gui_host.js:168` 的 `globalThis` 量測鉤子改成 `host.log` 或注入式回呼 |
| `pointer` | `gui_render.js:1001`、`:1026` 直接用 `doc.pointerLockElement` 與 `el.requestPointerLock` | 改成 `host.pointer.lock(handle)`；`doc` 參數保留給 DOM 渲染 |
| `clipboard` | 無 | 新增；預設實作用 `navigator.clipboard` |
| `audio` | `audio_host.js:33` 已接受 `opts.AudioContext` | `gui_host.js:260` 改成 `host.audio.createContext`；`audio_host.js` 的全域預設留給 web host |
| `net` | `gpu/qwen_models.js:76` 的 `deps.fetch`；`cl_host_page.js` 的 `fetchFn` 已注入 | `cl_host_page.js:94` 的 pypi 網址與 `qwen_models.js:45` 的 huggingface 網址改成 `host.assets.base` 或參數 |
| `assets` | `py_worker.js` 的 `base` 參數；`floating-assistant.js:84286` 的 `pyodideJsBase` | 統一由 host 給；`FA_ASSET_URLS` 留在 app，不進核心 |
| `workers` | 多處各自 Blob URL＋`new Worker`（§2 第 3 項） | 統一改成 `host.workers.create`；`cpu_gemm_rows.js` 的 `{eval:true}` 由 host 決定 |
| `gpu` | `kir_webgpu.js:353` 已有 `makeCanvas` 注入；`gpu_core.js:955–962` 已有 `opts.webgl2` | `gpu_core.js:251–259` 的 `navigator.gpu` 改成 `host.gpu.nav`；`device_pick.js:62` 同理 |
| `storage` | 無（直接 `localStorage`） | `mm_ops.js:206` 改成 `host.storage` |
| `terminal` | 無（`session.term.write` 直接呼叫） | `floating-assistant.js:153507–153510` 改成 `host.terminal` |
| `pyBridge` | `fa_bridge.py` 已用 `IN_BROWSER` 分岔 | `floating-assistant.js:131626–131924` 的信箱與 `registerJsModule` 改成由 host 選 transport |
| `log` | 各處 `console.*`；`linux_abi.js` 的 `state.log` 只是陣列 | 保留 `console` 為預設實作；核心不直接寫 `console` |
| `clock` | 已注入（`linux_abi.js` 的 `opts.clock`） | 保留 |
| `abort` | 已可注入（`opts.shouldStop`） | 保留；Worker 內的 `Atomics` 機制不變 |

---

## 4. 分階段搬遷計畫

每一階段都**不改行為**（除非明講），而且有可獨立執行的驗證。

| 階段 | 內容 | 不破壞什麼 | 驗證 |
|---|---|---|---|
| **P0** | 本文件 | — | 文件審閱 |
| **P1** 邊界守門 | 加一個檢查腳本，列出「核心目錄」裡禁用的全域名稱（`window.`、`document.`、`localStorage`、`indexedDB`、`navigator.`、`desktopAPI`、`floating-assistant`）。核心目錄先只含 `winewasm/` 與 `gpgpu/core/` | 不改行為 | 對 `winewasm/` 應該通過；對 `gpgpu/core/` 應列出 `navigator.`、`localStorage` 等已知項目，列成「待注入清單」 |
| **P2** 注入式改造（不搬檔） | 依 §3.1 逐項把全域讀取改成 `host` 參數；每個都有預設實作＝現行行為 | 行為逐位元組不變 | 全部既有測試（見 §4.4）；`build-assistant.js` 與 `scripts/embed-code-ui.js` 仍能建置；app 行為不變 |
| **P3** 搬 winewasm 核心 | 先放在本 repo 的 `packages/wine-core/`（`git subtree` 保留歷史），再獨立成 repo | app 改用 package 或維持嵌入路徑（見 §4.5） | 核心測試能在獨立 repo 用 `node` 單獨執行；樣本測試需要 rootfs，改由環境變數指定路徑 |
| **P4** GUI 協定核心 | `gui_bridge.js`、`zenity.js`、`py_async.js` 先搬；`gui_host.js`、`gui_render.js` 改用 `host.window`；`js_program.js` **留在 app** | 視窗行為不變 | `gui/*.test.js` 在獨立環境能跑；視窗 smoke test 在 app 內跑 |
| **P5** GPU | `js-gpgpu` 已是獨立包：沿用 `gpgpu-pin.json`；`renderer/src/gpu/` 留在 app（它是接線層） | 既有 pin 與 patch 機制不變 | `gpgpu` 測試在包內獨立執行 |
| **P6** pybridge | `fa_bridge.py` 的傳輸層抽成 `host.pyBridge`；`fa_*.py` 不動 | 桌面版信箱與網頁版 `_fa_pybridge` 都保留 | pybridge 的既有測試（`renderer/src/pybridge/` 下的 `*_test.py`） |
| **P7** 宿主實作 | `hosts/electron/`（包 `desktopAPI`）與 `hosts/web/`（瀏覽器 API） | — | 桌面版與網頁版各跑一次 smoke test |

### 4.1 建議的 repo 結構（草案）

```text
<repo>/
  packages/
    wine-core/     wasm_emit.js x86_subset.js x86_jit.js linux_abi.js（+ 測試與 samples）
    gui/           gui_bridge.js zenity.js py_async.js gui_host.js gui_render.js audio_host.js py_worker.js
    gpgpu/         （= js-gpgpu，現有的 renderer/src/gpgpu/ 原樣搬）
    pybridge/      fa_bridge.py 與 fa_*.py
  hosts/
    electron/      包 window.desktopAPI
    web/           瀏覽器 API（含 web-lazy 的載入）
  scripts/         邊界守門、建置、pin 檢查
  docs/            設計文件（本檔）
  LICENSE  THIRD-PARTY-NOTICES.md
```

`wine-build/`（自編 Wine、glibc 的 WSL 腳本）與 `wspi-wasm-assets`（產物）**不進核心 repo**：前者可以放 `tools/`，後者保持獨立。

### 4.2 授權（需補齊；本文件未核對上游檔案）

| 元件 | 本專案的現況 | 需要做的事 |
|---|---|---|
| 本專案原始碼 | `LICENSE`：MIT（`Copyright (c) 2026 IceCold Sunneo`） | 無 |
| js-gpgpu | `renderer/src/gpgpu/package.json`：`"license": "MIT"`；`LICENSE`、`THIRD-PARTY-NOTICES.md`（首行「骨架」） | 補完第三方清單 |
| Wine（自編來源 `wine-10.0.tar.xz`） | `THIRD-PARTY-NOTICES.md` **無條目**（grep 0 筆）；`PLAN.wasm-wine.md` 提到 LGPL | **對照 wine 10.0 上游 LICENSE 檔**，確認授權；若產物（wasm）隨套件散佈，LGPL 義務會發生，需確認 |
| glibc 2.35（自編） | 無條目 | 對照上游（LGPL 系列）；確認散佈形式 |
| Pyodide（`cdn.jsdelivr.net/pyodide/v314.0.7/`） | `THIRD-PARTY-NOTICES.md` **無條目**（grep 0 筆） | 對照上游 LICENSE（需確認是否為 MPL-2.0 或其他） |
| 其他第三方 | `THIRD-PARTY-NOTICES.md` 已列出 Electron、pptxgenjs、xterm.js、three.js 等 | 拆分後逐一重列在各 package |

### 4.3 測試如何獨立執行（目標）

- **wine-core**：`node linux_abi_test.js`、`node x86_subset_test.js`、`node ops_diff_test.js`、`node ops_shift8_test.js` 等，都是 Node 直接跑。**樣本測試**（`samples_glibc*_test.js`）需要 rootfs：改成環境變數 `WINE_ROOTFS` 指定路徑；沒有就跳過並明確報告，不是假裝通過。
- **gpgpu**：包內既有測試，以 `node` 執行。
- **gui**：`gui/*.test.js`。這些測試目前是否依賴 app 的全域，**未查證**，要在 P4 前實測。
- 所有測試都不能依賴桌面版（Electron）；桌面版與網頁版只做 smoke test。

### 4.4 現有測試（基準，本次不改）

`renderer/src/winewasm/` 的 13 個測試檔（`x86_subset_test`、`linux_abi_test`、`b2_test`、`b3_test`、`chain_test`、`workloads_test`、`safety_test`、`samples_test`、`samples_fs_test`、`samples_glibc_test`、`samples_glibc_dyn_test`、`ops_diff_test`、`ops_shift8_test`）在 commit `d61e35c` 全部 exit 0。搬遷的每一階段都要重跑。

### 4.5 桌面版與網頁版如何引用

三種選項，**本文件不做最後決定**：

| 選項 | 做法 | 優點 | 缺點 |
|---|---|---|---|
| **A. npm 套件** | 發佈 `@scope/wine-core` 等，`scripts/embed-code-ui.js` 改讀 `node_modules` 的 build 產物；版本仍用 pin 檔（像 `gpgpu-pin.json`） | 版本明確、可獨立發佈 | `build-assistant.js` 的 live-update 清單（只認 `renderer/` 與根目錄的檔案）要重新評估；需要 npm 發佈流程 |
| **B. git submodule** | 沿用 `renderer/src/gpgpu/` 的模式（它就是子模組式目錄，`GPGPU_DIR` 指過去） | 改動最小，已有先例 | clone 時需要初始化子模組 |
| **C. 單一 repo 的 `packages/`** | 先留在本 repo，用 workspace 分包 | 最少摩擦 | 不算真正「獨立」，但可作為 P1–P2 的過渡 |

**建議順序**：先 C（P1–P2），再 B（P3–P5，沿用 gpgpu 的做法），最後評估 A（P7 之後，需要對外發佈時）。

### 4.6 repo 名稱與公開（未決定）

- 名稱選項：(1) 單一 umbrella repo（例如 `js-wine-runtime`，內含 `packages/`）；(2) 每個 package 各自 repo（`js-gpgpu` 已是這種形式）；(3) 網頁版專用 monorepo。
- 公開選項：私有，或公開（需先確認 `wspi-wasm-assets` 與 Wine 相關產物的公開狀態與授權，見 §4.2）。
- **以上都由使用者決定**，本文件不選。

---

## 5. 未查證與風險

1. **gui 模組之間的全域依賴**：只確認沒有 `require`，`root.AiChat*` 全域的完整依賴圖**未逐一量測**。P4 前要做。
2. **授權**：Wine、glibc、Pyodide 的上游授權條款**未對照上游檔案**（§4.2），不可直接當定論。
3. **網頁版載入流程**：`web-lazy/core.js` 與 `web-lazy/manifest.json` 只確認存在；`web-lazy/chunks/wine.js` 重複嵌入了同一份 `FA_WINE_SRC`（實測）。**載入機制未細讀**。
4. **live update**：`build-assistant.js` 的檔案清單與熱更新規則（`renderer/` 與根目錄）會因拆包而改變；依 `DESIGN-liveupdate.md` 重新檢查，風險中等。
5. **嵌入同步是最高風險**：`floating-assistant.js` 約 17 萬行，`FA_*_SRC` 字串由 `scripts/embed-code-ui.js` 產生。拆包後，這個同步機制要改寫。`embed-code-ui.js` 的 `resolveSrc`（約 `:40–55`）會把 `renderer/src/gpu/*` 導向 gpgpu 子模組，並套用 `scripts/gpgpu-patch.js` 疊加層；這個隱性規則必須在搬遷前列成文件。
6. **`gpu/gpu_core.js` 是 3 行的轉接檔**（`module.exports = require('../gpgpu/core/gpu_core.js')`，實測）。嵌入時 `resolveSrc` 會把它改指向 gpgpu；若 `GPGPU_VERSION` 為空（`embed-code-ui.js:14–22`，找不到 `js-gpgpu` 時），嵌入的會是這個轉接檔本身。**未驗證**這條路徑在沒有 gpgpu 時是否會壞掉；P5 前要確認。
7. **剪貼簿**沒有現成實作；要新增，不是搬遷。
8. **gpgpu 的 UMD 名稱**：`root.FaGpuCore` 與 `embed-code-ui.js` 的 `FA_GPU_CORE_SRC` 是同一個核心的兩種載入方式，拆包時要保持單一來源，避免兩份並存。

---

## 附錄：本次實測的指令類型

- 檔案清單：`ls`、`find`（`renderer/src/winewasm`、`gui`、`gpu`、`gpgpu`、`pybridge`）。
- 依賴：`grep -rn "require(\|import(" <dir>`、`grep -rlE "\.\./\.\./\.\./"`（gpgpu 外連 0 筆）。
- 全域與 DOM：`grep -rnE "window\.|document\.|localStorage|indexedDB|fetch\(|new Worker|navigator\.|AudioContext|desktopAPI|floating-assistant"`（各目錄逐檔計數、再逐行列出）。
- 全域註冊：`grep -rhoE "(window|self|globalThis)\.[A-Z]…"`、`root\.[A-Z]…\s*=`。
- 應用端引用：`grep -a` 搜尋 `floating-assistant.js`（檔案含二進位字元，需 `-a`）。
- 建置：讀 `build-assistant.js`、`scripts/embed-code-ui.js`（`embed(…)` 呼叫、`resolveSrc`、`gpgpuVersionCheck`）。
