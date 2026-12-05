# WebNN 可行性調查（L0）

> **WebNN 已停用（設計保留）**：使用者決定（2026-12-06）WebNN 不成熟，只保留設計、程式與測試，不在 GUI 與功能中啟用。
> 總開關：`renderer/src/offline/webnn_device.js` 的 `WEBNN_ENABLED = false`（studio-lib 的 `core/train_processor_core.js` 另有同名開關；桌面版 `main-ext.js` 的 `WEBNN_ENABLED` 不讀設定、不加 `--enable-features` 旗標）。要重新啟用：三處改成 `true`，並還原 GUI 選項。


日期：2026-12-01。機器：Windows 11 Pro 10.0.26300，Intel Core Ultra 7 155U，Intel AI Boost（NPU，裝置管理員 ComputeAccelerator 狀態 OK），Intel Xe-LPG 核顯（Intel(R) Graphics，顯示卡）。沒有 D:\、E:\ 槽。

## 1. 桌面版（Electron）

- Electron 版本：`desktop-app/node_modules/electron` 為 **44.4.0**，內含 Chromium **152.0.7977.78**（`process.versions.chrome`，實測）。
- WebNN 預設：**沒有**。預設 `navigator.ml === undefined`（實測，`http://127.0.0.1` 安全語境下）。
- 開關：`--enable-features=WebMachineLearningNeuralNetwork`（實測有效：開了之後 `navigator.ml` 變成物件）。
- 開了之後 `navigator.ml.createContext({deviceType})`（實測，探針 `scripts/webnn-probe/capability-probe.js`）：
  - `cpu`：ok
  - `gpu`：ok
  - `npu`：ok（createContext 成功，**但 createContext 成功不等於真的在 NPU 上算**，見下）
- 這台的 NPU（Intel AI Boost）是否真的執行：**未確定**。從 JS 看不到實際裝置；Chromium 的 log（`--enable-logging=stderr --v=0`）沒有可用的 WebNN／NPU 行。唯一的間接證據：npu 的運算結果與 cpu 的在第四位有效數字不同（見下表），顯示 npu 走的是不同的數值路徑（常見為 fp16），不像單純退回 cpu。

### MatMul+ReLU 512×512×512 數值與速度（探針 `scripts/webnn-probe/ops-bench.js`，Electron 44.4.0，預設 GPU 旗標，無 --disable-gpu）

| 裝置 | createContext | 結果 checksum | 每次 dispatch＋讀回（ms，兩次執行） |
|---|---|---|---|
| cpu | ok | 1529.6048 | 2.167、2.407 |
| gpu | ok | 1529.6047 | 1.443、1.317 |
| npu | ok | 1529.5779（與 cpu 差 0.027，約 1.8e-5 相對） | 2.730、2.397 |

- 樣本：2 次執行、單一輸入、30 次迭代取平均。**這不是效能結論**：512 的矩陣太小，時間多半是 dispatch 與讀回的固定開銷。要做效能結論需要更大的工作量與更多次重複（未量）。
- 注意：本次量測時 `ai-temp\fa-measure.lock` 被 A 層擴散 session（owner: session 2e6e89d4）持有，本探針是小量 GPU／NPU 運算，沒有大量 CPU 工作。

### 桌面版啟動開關（main.js／main-ext.js）

- `main.js:29` 在模組載入時已經 `app.commandLine.appendSwitch("enable-features", "SharedArrayBuffer")`。
- `main-ext.js` 的 `register()` 是在 `main.js:639` 同步呼叫（模組頂層，早於 `app.whenReady`），所以 main-ext 的 `appendSwitch` 在 ready 之前執行，**來得及**（與 main-ext.js:760 既有的 `disable-renderer-backgrounding` 同一個時機）。
- 注意：`enable-features` 是「同名覆寫」。main-ext 要加 WebNN 必須**讀出現有值再合併**（同 main-ext.js:761 對 `disable-features` 的做法），否則會蓋掉 `SharedArrayBuffer`。
- main-ext.js 走 live-patch 覆寫（白名單內），所以這個開關的改動**下次啟動生效、不用重新安裝**。main.js 本身不能熱更新，這裡不需要改 main.js。
- 開關值：沒有 `desktop-settings.json` 或沒有該欄位時預設關閉（不改預設值）。讀取要同步（`fs.readFileSync`），因為 ready 前不能用 async 的 getDesktopSettings。

## 2. 真 Chrome（claude-in-chrome，Chrome 158.0.0.0，Windows）

- 預設 `navigator.ml === "undefined"`（實測）。`navigator.gpu` 存在（WebGPU 可用）。頁面位於 `http://127.0.0.1:18780/index.html`（探針頁：`ai-temp\` 外的 scratchpad 暫存，沒進 repo）。
- `chrome://flags/#web-machine-learning-neural-network`：**未量**。工具的導向被擋（只能在 `chrome://` 之外的頁面操作），沒有讀到旗標的預設值與名稱是否完全相同。使用者要在 chrome://flags 搜尋該名稱、選 Enabled、重新啟動瀏覽器後，再按「重新偵測」。（重新啟動後的 createContext 結果：未量。）
- 我沒有去改使用者的 Chrome 旗標（那是使用者的瀏覽器設定，不是我該動的）。

## 3. ONNX Runtime Web／transformers.js 的 WebNN 支援

- 專案目前版本（實測於 `renderer/src/floating-assistant.js`）：
  - 離線模型：`@huggingface/transformers@3.7.5`（`FA_ASSET_URLS.transformersJs`，行 81383；WebGPU 版為 `transformersJsWebGpu`）。
  - ORT：`onnxruntime-web@1.22.0`（行 66049 與其他地方）。
- 版本檢查（直接抓 jsDelivr 上的套件內容，只讀字串，沒有保留檔案）：
  - transformers.js 3.7.5 的 `+esm` 含 `webnn`、`webnn-cpu`、`webnn-gpu`、`webnn-npu` 字串 → **有 WebNN 裝置選項，不需要升級**。
  - onnxruntime-web 1.22.0 的 `ort.webgpu.min.mjs` 含 WebNN 執行提供者（`webnnCreateMLContext`、`webnnRegisterMLTensor` 等）。
- **未量**：用專案的模型（MoveNet、Depth Anything small、e5、Qwen3-0.6B 子圖）實測算子是否被 WebNN 支援、能否跑通、與 CPU 結果差、速度。原因：
  1. 本機 `ai-temp\` 已有可用的 ONNX（slimsam、vlm-weights 的 florence2／llava／smolvlm、llama32-1b），但 `fa-measure.lock` 被擴散 session 持有，ORT 推論是大量 CPU，依規矩要等鎖釋放才能跑。
  2. 其餘模型不在本機（需要下載；依 HARNESS 由領導下載，本 worker 不自行下載）。

## 4. 結論（目前）

- WebNN 在桌面版（Chromium 152）可以用 `enable-features` 開啟，cpu／gpu／npu 的 createContext 與基本矩陣運算都能跑，數值與 cpu 相符（npu 有小誤差，較像 fp16）。**這是可行的。**
- 桌面版啟動開關可以由 main-ext.js 加（需合併既有 `enable-features` 值），不需要重新安裝。
- 網頁版（真 Chrome 158）預設沒有 WebNN；需要使用者手動開旗標並重啟，這個提示要顯示給使用者（L1c）。
- transformers.js 3.7.5 與 ORT 1.22 已有 WebNN 裝置選項，不需要升級。**實際模型的算子支援與速度尚未量**（見 §3）。
- 未量／未確定清單：NPU 是否真的執行；`chrome://flags` 的預設與真 Chrome 重啟後的 createContext；模型算子覆蓋率與速度；大模型的效能。

## 探針與重現

- `desktop-app/scripts/webnn-probe/`（`README.md` 有指令）。
- 數字來源：上述兩次 `ops-bench.js` 執行（PROBE2 行）與 `capability-probe.js`（PROBE 行）。

## 5. L1 接線：做了什麼、驗證到哪裡

已做（預設全部關閉，沒有改任何既有預設值）：
- `main-ext.js` `installWebnn()`：啟動時同步讀 `desktop-settings.json` 的 `webnn` 欄（"on" 才加）；有加時把 `WebMachineLearningNeuralNetwork` 合併進既有 `enable-features`（保留 SharedArrayBuffer）。IPC：`fa:webnn:get`（回傳 setting、activeThisRun、Electron／Chromium 版本）、`fa:webnn:set`（寫 desktop-settings，下次啟動生效）。main-ext 走 live-patch，不用重新安裝。
- `preload.js`：`window.desktopAPI.webnn = { get, set }`。
- `renderer/src/floating-assistant.js`：`/* WEBNN-BEGIN */`…`/* WEBNN-END */` 純函式 `faWebnnProbe`、`faWebnnSummaryLines`，說明文字 `FA_WEBNN_HINT_LINES`；gpu-compat 窗格裡的 `_webnnControls()`（不加進 GPUVIEW 區塊清單）。桌面版：開關＋重新偵測；網頁版：說明、開啟步驟、「複製網址」按鈕（不導向 chrome://）、重新偵測。偵測結果記在 localStorage（try/catch）。

驗證（實測）：
- `node scripts/webnn_detect.test.js`：18 項通過（假的 navigator.ml：不存在、null、無 createContext、全部失敗、只有 cpu、全部可用、重複偵測一致、尚未偵測）。
- `node scripts/gpu_compat_view.test.js`：21 項通過（既有測試，未回歸）。
- 真桌面版（Electron 44.4.0，`--disable-gpu` 與 GPU 兩種）：
  - 開關 off（預設）：`get` → setting "off"、activeThisRun false、`navigator.ml` undefined、設定窗格有 `#ai-webnn-block` 與勾選框。
  - 開關 on（desktop-settings 預先寫 webnn:"on"、GPU 開）：`get` → activeThisRun true，`navigator.ml` 為物件，`createContext` cpu／gpu／npu 皆 ok。
- 真 Chrome 158：把建置後的 WEBNN 區塊載入探針頁，`faWebnnProbe(navigator.ml)` → present:false，摘要「這個瀏覽器目前沒有 WebNN」。
- 還沒驗證：網頁版「設定窗格」的實際畫面（只在桌面版的窗格實際看過；網頁版窗格只有程式碼檢查）；`chrome://flags` 開啟後重啟的 createContext（未量）；SharedArrayBuffer 在合併後的實際狀態（只看程式碼，沒有單獨量）。

未做：
- **(a) 離線模型載入的裝置選項（device: 'webnn'）沒有接上。** 原因：算子覆蓋與 CPU 結果差、速度還沒量（§3）；模型推論是大量 CPU，`ai-temp\fa-measure.lock` 仍被 A 層擴散 session 持有，依規矩不能在鎖外跑；其餘模型要下載，依 HARNESS 由領導處理。現在接上會是未驗證的預設路徑，所以不接。
- 桌面版發布（publish.sh）與 push：未做（依任務規定）。

## 6. 真 Chrome 對照（獨立使用者資料夾，不動使用者的瀏覽器設定）

Chrome 158.0.8127.38（`C:\Program Files\Google\Chrome\Application\chrome.exe`），兩個獨立資料夾（`ai-temp\webnn-ud-default`、`ai-temp\webnn-ud-flag`），頁面 `http://127.0.0.1:18780/block-probe.html`（本機靜態伺服器，安全語境）。結果由頁面 POST 到本機收集器寫入（測完已關閉行程）。

| 條件 | navigator.ml | createContext cpu／gpu／npu |
|---|---|---|
| 預設（無旗標，獨立資料夾） | undefined | 不適用（沒有 navigator.ml） |
| `--enable-features=WebMachineLearningNeuralNetwork` | object（[object ML]） | ok／ok／ok |

- 使用者的 chrome://flags「Enable WebNN API」目前是 Default：領導回報 Default 時 navigator.ml 為 undefined，本 worker 的預設條件量測結果相同。旗標 Default 在這台等於沒開。
- 使用者要做的步驟（已寫進網頁版提示）：在 chrome://flags 找「Enable WebNN API」，改為 Enabled，重新啟動 Chrome（所有視窗關掉再開），回到頁面按「重新偵測」。
- 未量：旗標改成 Enabled 後，在使用者真正的設定檔裡的結果（只做了獨立資料夾的命令列旗標對照）；在獨立資料夾的 Chrome 上跑 WebNN 算子（MatMul）未量。

## 7. 可發現性：獨立分頁與摘要（使用者回報「看不到 GUI 設定」）

- AI 助理設定的 AI 分組新增獨立分頁「WebNN／NPU 硬體加速（實驗）」（`registerAdvancedSettingsTab('ai','webnn-accel',…)`），分頁頂部是 WebNN 區塊：目前狀態一行（設定：預設關閉／已開啟；本次執行：已生效／未生效）、開關、說明、需要重新啟動時的「重新啟動桌面版」按鈕（呼叫既有的 `window.desktopAPI.update.relaunch()`，按前會確認）、重新偵測。
- GPU 相容層窗格頂部加一行摘要與「前往 WebNN 設定 →」按鈕（切到 webnn-accel 分頁；開關切換後摘要同步更新）。
- 桌面版設定頁不放入口：那頁只放 API 金鑰、程式執行權限、工作區資料夾，與 GPU 相容層無關；WebNN 屬於 AI 分組的硬體加速，只放這一處（原本註解「桌面版設定頁共用 _gpuCompatControls」已過時，目前只有 GPU 窗格呼叫它）。
- 設定搜尋索引：程式裡沒有進階設定的搜尋索引（只有音樂搜尋），所以沒有可登記的關鍵字；分頁清單的名稱含「WebNN」「NPU」「硬體加速」。
- 真桌面版驗證（Electron 44.4.0，評估檔 `scripts/webnn-probe` 同類寫法，暫存使用者資料夾）：
  - 分頁清單（AI 分組）含 `webnn-accel = WebNN／NPU 硬體加速（實驗）`，點進去 pane 可見，區塊內容正確。
  - 開關打開 → `window.desktopAPI.webnn.get()` 回傳 setting "on"（即 desktop-settings.json 的 webnn 欄已寫入）、重新啟動列顯示、GPU 摘要更新為「設定為已開啟，本次執行未生效」；關閉後回到 "off"。
  - 截圖：`ai-temp\webnn-tab-on.png`（不進 git）；評估輸出：`ai-temp\webnn-tab-eval.log`。
- 未驗證：「重新啟動桌面版」按鈕本身（會真的重啟程式，驗證時沒按）；網頁版的分頁畫面（只在桌面版看過）。

## 8. 重新啟動（設定頁按鈕＋「需要重啟才生效」共用橫幅）

- 主行程（main-ext.js `installAppRestart`，白名單內，下次啟動生效）：`fa:app:relaunch({landing})` 先把重啟後要回到的分頁寫到 `userData/restart-landing.json`，再 `app.relaunch()`＋`app.exit(0)`；`fa:app:takeLanding` 取出並刪除（超過 5 分鐘視為過期）。`app.relaunch()` 沿用 argv 與 cwd；Linux AppImage 由既有的 installAppImageRelaunch 改寫。
- preload：`window.desktopAPI.app.{relaunch, takeLanding}`。
- 渲染端（floating-assistant.js RESTART 區段）：純函式 `faRestartPlan`、`faRestartConfirmText`、`faRestartRun`（node 測）；`faNeedRestartBanner(reason,{lead,landing})` 是共用橫幅（醒目底色、「重新啟動」按鈕、說明「會關閉並重新開啟桌面版，未儲存的內容可能遺失（設定已自動儲存）」）；網頁版或沒有 relaunch 時只顯示手動步驟。`window.__faRelaunchOverride` 只給評估注入假 relaunch，正式版不設定。
- 使用位置：桌面版設定分頁（bootstrap.js，頂部橫幅，重啟後回到 desktop-app 分頁）；WebNN 分頁（切換開關後立刻出現橫幅，重啟後回到 webnn-accel 分頁並顯示本次是否生效）。
- 設定本身即時寫入（WebNN 開關寫 desktop-settings.json、介面偏好寫 localStorage），重啟前不需另外存檔。
- 驗證：
  - `node scripts/restart_flow.test.js`：15 項通過（網頁版、舊版主程式、有 API、取消不呼叫、確定帶 landing、relaunch 丟錯、回傳 ok:false、注入 relaunchFn 等）。
  - 真桌面版（Electron 44.4.0）假 relaunch 評估（`ai-temp\restart-stub-eval.log`）：桌面版分頁按鈕存在；確認取消 → 0 次；確定 → landing=desktop-app；WebNN 開關開啟後橫幅出現，取消 → 0 次，確定 → landing=webnn-accel；關閉開關後橫幅消失。
  - 真重新啟動（`ai-temp\restart-real-run1.log`、`restart-real-run2.log`）：第一個行程按「重新啟動」→ 真的重新啟動；重啟後的行程：設定頁開啟、分頁 webnn-accel、`setting:"on"`、`activeThisRun:true`、狀態列「本次執行：已生效」、橫幅不再顯示、landing 已取出（null）。結果由重啟後的行程寫入 localStorage，第三次執行讀出（第二行程的 stdout 不會回到執行器）。
- 限制：Linux AppImage 的重啟與 Windows 安裝版（非 dev 模式）未實測；只測了 dev 模式（electron .）的真重啟。

## 9. WebNN 訓練計畫（未開工，排在 cudaweb 完工之後）

本節只是計畫，沒有做任何實驗，也沒有任何「能訓練」的結論。

**可行性假設（待證）**
- WebNN（MLGraph）是推論 API：沒有自動微分、沒有優化器、沒有可寫回的參數狀態。
- 假設：前向與反向都由我們自己組成 MLGraph（反向公式用 js-gpgpu 既有的 `ops/nn_bwd.js`、`ops/dit_bwd.js` 的公式，GPU 版對照 `ops/nn_bwd_gpu.js`）。
- 假設：AdamW 更新在主機端（CPU，JS）做，或用一個只含逐元素運算的小圖；參數每步從主機讀寫。
- 假設：參數與梯度用 MLTensor 常駐，只在需要時讀回（讀回的成本要量）。

**需要的算子清單與已知缺口**
- 前向：matmul、add、gelu（或 relu 替代，需確認）、layerNormalization、softmax、reshape／transpose、attention 組合（matmul＋softmax＋matmul）。
- 反向：matmul 的轉置版本、softmax 反向、layerNorm 反向、gelu 反向；WebNN 沒有現成的 backward op，全部要用前向算子拼出來。
- 已知缺口（待驗）：WebNN 對 softmax 的軸、layerNorm 的 epsilon／axes 組合在各 deviceType 的支援度不一；NPU 的數值精度可能是 fp16（本機 MatMul 實測的 npu 結果與 cpu 有小差，見 §1）。
- 沒有：卷積反向與 gather／scatter（若 PixArt 最小設定用不到就不管）。

**驗證方法（計畫）**
- 對 CPU 移植版（同權重、同輸入、同批次順序）逐步對拍：每步比梯度（逐元素最大相對誤差）與 3 步的 loss。
- 通過標準要先寫清楚（例如相對誤差門檻），不是事後決定。
- 同機量各 deviceType（cpu／gpu／npu）每步時間，多次重複取中位數，標機器與設定；與 WebGPU 版比較。

**風險與先決條件**
- 先決：cudaweb 完工（使用者指示）；量測鎖可用（ai-temp\fa-measure.lock 目前被 A 層擴散實驗佔用）。
- 風險：反向拼接後的數值誤差累積；NPU 精度不足時可能整條路不通；每步讀寫參數的傳輸成本可能抵消 NPU 的優勢。
- 風險：WebNN 規格與 Chromium 版本變動快，今天能跑的圖在別的版本可能失敗（要記錄 Chromium 版本）。

**預估工作量（粗估，未驗證）**
- 單層 MLP 的前向＋反向＋主機端 AdamW 對拍：約 1–2 天（含 node 與真 Chrome／Electron 驗證）。
- D16、2 區塊、批次 2 的 PixArt 最小設定：約 1–2 週（含算子覆蓋與數值問題）。

**排程**
- 排在 cudaweb 完工之後。推論接線（L2）不受影響，照常進行。

## 10. 訓練處理器（訓練 worker，2026-12-04）

做了什麼（studio-lib 子模組，commits 見下）：
- `renderer/src/studio-lib/core/train_processor_core.js`：處理器選擇純函式。預設 `wasm`（與原本相同）；`webnn-npu`／`webnn-gpu`／`webnn-cpu` 可選。WebNN 不可用、該裝置未通過 createContext、或 ORT 建立 session 失敗，一律退回 wasm 並記一行原因。
- `core/qwen3_layered_engine.js`：逐層的 ONNX 梯度圖（前向＋反向）改由 ORT 的 webnn 執行提供者跑；建立失敗時整個引擎改回 wasm（`stats.fallback` 記原因）。`graphOptimizationLevel` 沿用 wasm 的 `disabled`。
- `web/webtrain_worker_core.js`：`probe()` 回傳 `processors`（每個 WebNN 裝置的 createContext 探測結果）；`start` 依 `cfg.processor` 選處理器，回傳 `processor`／`processorReason`。
- `host/studio_server_core.js`：後端清單多三個 `webnn-*` 項（不可用時列原因）；網頁版開始訓練時明確選 WebNN 才帶 `cfg.processor`。

重要的限制：WebNN 沒有自動微分。這裡**沒有**用 MLGraphBuilder 另寫反向；只是把既有的 ONNX 梯度圖交給 WebNN 執行。能不能跑，取決於 WebNN 對這些算子的覆蓋與數值，還沒量。

| 項目 | 結果 | 證據／備註 |
|---|---|---|
| 三個 WebNN 選項接上（後端清單＋開始訓練） | **接上，預設不選** | commits `8a5fc79`、`9a0d8f6`（studio-lib）；`tests/core/train_processor_core.test.js` 13 項全過 |
| 不可用時退回 wasm 並說明原因 | **接上，退回** | 測試：無 navigator.ml、裝置未通過、session 建立失敗（mock ORT）三種情況；引擎 webnnOff 與 stats.fallback 已測 |
| 預設行為不變（wasm） | **已確認（程式與測試）** | 引擎預設路徑 `executionProviders:[this.ep]` 等同原本；`webtrain_worker_core.test.js` 全過；`studio_server_core.test.js` 165 項全過；`backend_wasm_web.test.js`、`studio_backend_menu_test.js` 全過 |
| WebNN 上跑逐層反向圖（真模型） | **未量** | 需要 Qwen3-0.6B 的 ONNX q8（約 617MB，onnx-community）。本機沒有：`~/.cache/huggingface` 只有 PyTorch 版 `Qwen--Qwen3-0.6B`，不是 q8 ONNX。依 HARNESS 不自行下載，需領導批准 |
| loss 曲線 vs CPU／wasm 參考（N 步、容許誤差） | **未量** | 同上；也需要量測鎖（`ai-temp\fa-measure.lock`）。通過標準尚未定，要先寫進來再量 |
| 實際 NPU 是否執行 | **未確定** | 同 §1：createContext npu ok，實際裝置未確定 |
| ORT-web（onnxruntime-web 1.22.0）訓練 API 是否支援 webnn 執行提供者 | **未查到** | 本次沒有上網核對 ORT 文件；本實作不依賴 ORT 的訓練 API，只用推論式 session 跑梯度圖 |
| 語音克隆（tts 用自己聲音訓練）的訓練部分 | **沒有可接的訓練路徑，未接** | `renderer/src/tts/voice_sample.js` 是 Kokoro 語音向量的加權混合（不是梯度訓練）；studio-lib 內沒有語音克隆的訓練模組。要先決定：是要新建語音訓練（大工程，另案），還是只接 WebNN 到未來的訓練模組 |
| studio_server_core 其他測試 | 1 項既有失敗、與本次無關 | `tests/legacy/diffusion_sample.legacy.js` 呼叫 Python（execFileSync）失敗；本次未改動該檔 |

未做、需要領導決定：
1. 批准下載（或指定本機路徑）Qwen3-0.6B 的 ONNX q8（onnx-community 來源，617MB）→ 才能做 L1 對拍。
2. 語音克隆訓練：目前沒有訓練程式可接，需另案設計。
3. 網頁版 UI 要顯示 WebNN 選項（`floating-assistant.js` 不歸本 worker；需要的補丁說明已在上面：列出 `processors` 的 `available`／`reason` 並讓使用者選 `webnn-*`，送出時 backend 欄位就是該 id）。

### 10.1 L1 判定標準（實跑前寫定，不事後改）

- 同一份模型（`ai-temp\qwen3-onnx\model_quantized.onnx`，617,687,575 bytes，onnx-community/Qwen3-0.6B-ONNX 的 onnx/model_quantized.onnx）、同一個 seed、同一批資料、同一個 cfg（seqLen 64、rank 8、lr 0.001、swap 關閉、10 步）。
- 比較對象：`wasm`（參考）對 `webnn-cpu`、`webnn-gpu`、`webnn-npu` 各一次。
- 通過條件：每一步 `|loss_webnn − loss_wasm| / loss_wasm ≤ 2%`，且 10 步全部通過。任一步超過即判為不通過（不是「大致一樣」）。
- 必須附：機器、Electron 或 Chrome 版本、`--enable-features` 設定、實際使用的 ORT-web 版本與來源（CDN URL）、每一步 loss 數字、是否有算子退回（附算子名稱）、以及 session 建立失敗的退回原因。
- 單步計時只當參考，不列入判定。
- ORT-web 來源：應用程式既有引用的 CDN 版本（`onnxruntime-web@1.22.0`），由頁面執行時載入（領導確認，不另外安裝）。

### 10.2 L1 結果（2026-12-04，10 步，同 seed 7、同合成資料、同 cfg；參考＝wasm）

機器：Intel Core Ultra 7 155U（AI Boost NPU＋Intel Xe-LPG 核顯），Windows 11 26300；Electron 44.4.0（Chromium 152.0.7977.78）；`--enable-features=WebMachineLearningNeuralNetwork`；ORT-web 1.22.0 從 jsDelivr CDN 載入（wasm 用 `ort.wasm.min.mjs`，webnn／webgpu 用 `ort.webgpu.min.mjs`）；模型 `ai-temp\qwen3-onnx\model_quantized.onnx`（617,687,575 bytes）。

| 處理器 | 落在哪一步（`stats.step`） | fallback 原因（逐字） | 最大單步相對誤差（對 wasm） | 判定 2% | 總秒數 |
|---|---|---|---|---|---|
| wasm（參考） | wasm | — | — | 參考 | 160 |
| webnn-cpu | **webnn-cpu**（不退回） | 無 | 0.0091%（第 9 步） | **通過** | 367 |
| webnn-gpu | **webnn-gpu**（不退回） | 無 | 0.0168%（第 9 步） | **通過** | 461 |
| webnn-npu | **landed on NPU（webnn-npu），數值失敗**（不退回） | 無 | 54.37%（第 10 步；第 2 步起偏離） | **不通過** | 1135 |

逐步 loss（wasm／webnn-cpu／webnn-gpu／webnn-npu）：
- 1：12.973982／12.973983／12.973983／12.970070
- 2：12.387398／12.387400／12.387409／13.030880
- 5：12.151733／12.151772／12.151771／14.126824
- 6：19.748600／19.749161／19.749704／14.895340（wasm 與 cpu／gpu 的第 6 步尖峰，npu 沒有）
- 10：10.576790／10.576450／10.576148／16.327829

npu 從第 2 步起偏離，第 4 步起差距超過 10%，並非單步雜訊。

**Chrome 錯誤（只出現在 webnn-npu 的執行 log）**：`gpu\ipc\client\command_buffer_proxy_impl.cc:490] GPU state invalid after WaitForGetOffsetInRange.`（GPU 行程狀態失效；可能與 NPU 路徑或 GPU 行程有關，未查明原因）。

**先前失敗的紀錄（同一天，不是 WebNN 證據）**：`ai-temp\l1-out\webnn-cpu.json` 第一次實跑時落在 **wasm**，兩筆原因逐字為 `webnn-cpu 建立 session 失敗：no available backend found. ERR: [webnn] backend not found.；改試下一步`、`webgpu 建立 session 失敗：no available backend found. ERR: [webgpu] backend not found.；改試下一步`。原因是訓練 Worker 載入 wasm-only 版 ORT，已在 studio-lib `f2106c2` 修正（webnn-*／webgpu 改載 `ort.webgpu.min.mjs`）。修正後重跑的結果即上表。

**NPU 是否真的執行（sampler：`ai-temp\l1-out2\gpu-npu-by-luid.csv`，每 5 秒取樣 `\GPU Engine(*)\Utilization Percentage`，依 adapter LUID 加總）**：
- NPU LUID＝`0x00000000_0x0001161A`（唯一的引擎型別是 `engtype_Neural`）；GPU LUID＝`0x00000000_0x00011156`（3D／Copy／Video／Compute）；另有 `0x00000000_0x000115C3`（只有 3D，未歸屬）。
- 交叉確認：`Get-PnpDevice -Class ComputeAccelerator` 列出 `Intel(R) AI Boost`（OK）；顯示卡只有 `Intel(R) Graphics`。
- **NPU Neural 使用率只有 23:34–23:36 這段**（最後約 2 分鐘）：12 筆取樣、6 筆非零、最大 1.4%、平均 0.56%。整段 npu 執行（23:17–23:36）沒有取樣，所以「整段有沒有在 NPU 上算」**未量**；非零只說明那 2 分鐘有 NPU 活動，不足以作為整段證據。
- webnn-gpu 的執行窗口（約 23:08–23:17）沒有取樣（sampler 第一次在 23:08:48 之後就停了）：GPU 忙碌**未量**。

**每步時間拆分（session 建立 vs 執行）**：**未量。** 逐步時間只印在 Electron renderer console（`L1log step … t=…s`），沒有寫進檔案；結果 JSON 只有總秒數。所以無法比較 webnn-npu 與 webnn-gpu 的 session 建立時間。引擎為每次 L1 建立 570 個 session（`engStats.created: 570`）；若要驗證「NPU 每個 session 編譯很慢」的假設，需要把逐步計時寫入檔案（後續的 L3 工作，不在本次範圍）。

**判定**：
- webnn-cpu、webnn-gpu：在 10 步內與 wasm 的差距皆小於 0.02%，通過 2% 判定；確實落在 WebNN 步驟，沒有退回。
- webnn-npu：**landed on NPU（webnn-npu），數值失敗**：沒有退回，但 10 步內最大單步差 54.37%（第 10 步），第 2 步起就偏離（第 2 步 13.03 對 wasm 12.39）。Chrome 在這次執行的 log 有：`gpuipcclientcommand_buffer_proxy_impl.cc:490] GPU state invalid after WaitForGetOffsetInRange.`（只在 npu 執行出現）。**假設（未驗證，僅供後續查證）**：NPU 上的 fp16 累加造成數值漂移（cpu／gpu 的最大差 < 0.02%，npu 的偏離從第 2 步就開始）。UI：後端清單 webnn-npu 旁標「NPU：實驗，數值與 CPU 不符（2026-12-04 實測）」；預設不變、選項保留。**NPU 使用率覆蓋缺口**：sampler 只在 23:34–23:36 有取樣（最後約 2 分鐘），整段 npu 執行未量。
- 本次**不做**：多種子、更長步數、其他模型；npu 的數值問題需要另案查明後才能再量。

## 11. 離線推論接上 WebNN（L0 接線＋L1 驗證表，2026-12-04）

**做了什麼（預設全部關閉，既有預設沒改）**
- 共用純函式 `renderer/src/offline/webnn_device.js`（UMD，node 測 12 項；`scripts/webnn_device.test.js`）。設定鍵 `webnnInfer`，值 `off`（預設）／`npu`／`gpu`／`cpu`，存在 advancedSettings（localStorage，與其他離線設定同一處）。
- 設定：AI 分組「WebNN／NPU 硬體加速（實驗）」分頁新增「離線模型推論裝置」下拉選單（預設「關閉」）。
- 接線（`renderer/src/floating-assistant.js`，embed 區塊 `WEBNNDEV-BEGIN/END`，`scripts/embed-code-ui.js` 已加一行）：
  - VLM／深度／分割／姿態（transformers.js，`_vlmEnsureLoaded`）：選了就把 `webnn-<裝置>` 排在候選第一位，失敗照原本順序（WebGPU／WASM）重試。有 LoRA 時不加（LoRA 只能 CPU）。
  - SDXS 擴散（ORT session，`faOrtCreateSessionWebnn`）：`executionProviders:[{name:'webnn',deviceType}, ep]`，失敗用 `[ep]` 重建。
  - 離線 LLM 的 ONNX 路徑（`LlmWeb.loadSession`）：同上，失敗退回 `['wasm']`。
  - Kokoro TTS（worker）：先試 `webnn-*`，失敗發一則進度訊息並退回 WASM；worker 會快取引擎，切換設定後要重新載入才生效。
- 每次退回都記一行原因（`window.__faWebnnLastReason`，設定頁說明文字會顯示）。

**未接（誠實說明）**
- 離線 LLM 的原生執行器／WebGPU 整段解碼（Qwen 系列）：不走 transformers.js／ORT，沒有接。
- MIDI 生成（`music/audio_runtime.js` 的 `createSession`，Basic Pitch、midigen）：函式本體在單行字串裡，這一輪沒改，未接。
- 克隆聲音的 MOSS TTS 推論（`tts/moss_worker.js`、`moss_core.js`）：未接。
- 訓練工作室的 `studio-lib/web/llm_web_core.js`：沒有改（接線在 floating-assistant 的呼叫端完成，不需要改子模組）。

**L1 驗證表**

| 項目 | 結果 |
|---|---|
| WebNN 模組（真 Electron 44.4.0／Chromium 152.0.7977.78，`scripts/webnn-probe/device-module-probe.js`，PROBE_SW 開啟） | 載入 ok；`navigator.ml` object；createContext cpu／gpu／npu 經 `tryWithFallback` 都走 webnn（device "webnn"，無退回） |
| 同上，人為丟「不支援算子」例外 | 退回 fallback，原因一行：`WebNN(npu)失敗，改用原路徑：Unsupported operator …` |
| 同上，WebNN 關閉（沒有 navigator.ml） | 全部退回 fallback，原因：`WebNN(x)不可用（瀏覽器沒有 navigator.ml）…`；預設選擇 off |
| 模型推論（VLM、SDXS、Kokoro、LLM ONNX、深度／分割／姿態） | **未量**：本機 `desktop-app\ai-temp` 只剩 `pose-test\person.jpg`，沒有模型檔；依 HARNESS 不自行下載，需要領導給下載許可（見下） |
| 「接上且真跑通（裝置、時間、與 CPU 結果是否一致）」 | 0 項（沒有模型可跑） |
| 「接上但退回（附原因）」 | 只有上述模組層級的人為失敗案例，沒有真實模型的退回 |
| 設定頁下拉選單的實際畫面（真桌面版） | **未量**：整個 app 的 embed 建置目前被閉包檢查擋住（見下），只在程式碼層檢查 `node --check` 通過 |

**建置狀態**
- `node scripts/embed-code-ui.js` 失敗：`FA_WEBTRAIN_WORKER_SRC`：`require('./train_processor_core.js')` 不在區塊內（閉包檢查 2 項）。這是訓練工作室那條線的未完成改動（studio-lib 有未提交變更），不是 WebNN 造成。本次 WebNN 區塊用一次性的嵌入（同一種 JSON 字面值寫法）寫進 floating-assistant.js，diff 只含 WebNN 相關改動。
- `floating-assistant.min.js` 沒有重建（發布 patch 時由 publish-live-update-patch 流程處理）。

**需要領導決定／提供**
- 要量模型，需要下載（依 HARNESS 由領導處理）：VLM（`smolvlm`／`florence2`，repo 名見 floating-assistant.js 的 VLM 模型清單）、SDXS 512（`skillsafeai/sdxs-512-dreamshaper-onnx-webgpu`，CPU 版 `lequangky/tipsy-sdxs-512-int8`）、Kokoro（kokoro-js 的 dtype 檔）、Qwen3 0.6B 的 ONNX 子圖、深度（Depth Anything small，fp32 約 25MB）、MoveNet（約 9MB）。大小與確切 URL 請領導從 `FaVlm` 與 `FA_ASSET_URLS` 清單核對後下載，這個 worker 不下載。

### 11.1 批次二：本機模型實測（真 Electron 44.4.0 / Chromium 152.0.7977.78，`scripts/webnn-probe/infer-local-probe.js`）

模型來自 `tw_stock_db\ai-temp\`（不下載）。ORT 從 app 既有的 CDN（onnxruntime-web 1.22.0）載入。量測鎖以 `mkdir ai-temp\fa-measure.lock` 取得，用完刪除（owner.txt 為本 worker）。每次 session 建立與執行都是新 session；`maxAbsDiffVsWasm` 是前 2048 個輸出值與 wasm 的最大差。

| 模型 | ep | session 建立 | 執行 | 結果 |
|---|---|---|---|---|
| Qwen3-0.6B q8 ONNX（一步前向，4 個 token，空 KV） | wasm | 2761 ms | 1273 ms | ok（基準） |
| 同上 | webnn-cpu／gpu／npu | 失敗 | — | `dequantizeLinear` 的 scale rank 不符（embed_tokens 反量化），三者同錯；應用程式會退回 wasm |
| SlimSAM 影像編碼器（q8，1024×1024） | wasm | 1596 ms | 7220 ms | ok（基準） |
| 同上 | webnn-cpu | 3681 ms | 6893 ms | ok，與 wasm 差 **0**（像是整張圖都退回 wasm，無法證明 WebNN 真的算） |
| 同上 | webnn-gpu | 4869 ms | 7728 ms | ok，最大差 0.012（有差，走了不同數值路徑；無加速） |
| 同上 | webnn-npu | 11184 ms | 6781 ms | ok，數值差較大（npu 疑似 fp16 路徑；未算最大差的完整數字，見 log） |
| SmolVLM embed_tokens（q8，4 token） | wasm／webnn-cpu／gpu／npu | 441／795／60／29 ms | 11／1／0／0 ms | 四者輸出完全相同（差 0）；太小，且與 wasm 一致，像是退回 wasm，不能當成 WebNN 有執行 |

**沒有量到（誠實說明）**
- SmolVLM 完整 VLM（vision_encoder 與 decoder_model_merged）：只量了 embed_tokens，完整流程未量。
- Florence-2：本機有資料夾，這一輪未量。
- 單獨的 pose（MoveNet）：`ai-temp\pose-test` 只有 person.jpg，沒有模型檔，未量。
- SDXS、Kokoro、Depth Anything：本機無模型，未量。
- 「實際裝置」：JS 看不到 NPU 或 GPU 是否真的執行；只能從數值與耗時推斷。

**結論**
- 應用程式的退回鏈（webnn → wasm）在 session 建立失敗時會生效（Qwen3 的情形）。
- 數值與耗時都沒有顯示 WebNN 的加速；SlimSAM 的 WebNN-GPU 與 NPU 的數值與 wasm 有差。
- 網頁版與桌面版的預設都仍是 off，本批次沒有改任何預設值。

### 11.2 本批次接線（2026-12-04，第二批）

- MIDI 生成與 Basic Pitch（`renderer/src/music/audio_runtime.js` 的 `createSession`）：`opts.webnn` 或 `window.__faWebnnInferChoice` 為 npu／gpu／cpu 時，排在候選最前面試 `{name:'webnn',deviceType}`，失敗記原因並照原順序（wasm／webgpu）重試。
- 克隆聲音的 MOSS TTS 推論（`renderer/src/tts/moss_worker.js` 的 `getSession`，`init` 帶入 `webnn`）：編碼器與 decode、prefill 的 ORT session 先試 `[webnn, wasm]`，失敗退回 wasm。GPU 的 moss_gpu_runners 路徑沒有改，維持原樣。
- **未接：原生／WebGPU 的 Qwen 引擎（`_qwenModule`、整段解碼）**：這條路徑不經 transformers.js 或 ORT session，而是自己的 WebGPU 核心，不是 WebNN 的 op 集合，接上需要另外改寫，本批次不做。
- **image-to-3d（`renderer/src/media/image3d_core.js`，入口 `/image-to-3d`）**：本身不建 session，深度、分割、姿態都透過 `_vlmEnsureLoaded`，所以已經套用到第一批的 VLM 接線（候選裝置排最前）。未單獨量。
- 嵌入：`scripts/embed-code-ui.js` 完整執行失敗：`renderer/src/studio/train_processor_core.js` 不存在（ENOENT）。這是訓練子模組的未完成改動，不是本批次造成。本批次用一次性嵌入更新了 MUSICRT（audio_runtime）與 MOSSWORKER 兩個區塊，之後完整嵌入要重跑。
- 訓練工作室的網頁版 UI（`probe().processors` 清單與 `cfg.processor`）：`renderer/src/floating-assistant.js` 工作區裡已有訓練 worker 尚未提交的同一檔案改動（`wantWeb`、`processors`、`cfg.processor`）。為了不覆蓋它們，本 worker 沒有提交 floating-assistant.js，也沒有另外再寫一份 UI。

### 11.3 退回鏈（webnn → webgpu → wasm）與各模型落點

使用者追加指示（2026-12-04）：「這個要走幾個路徑 webnn->webgpu(cudaweb) -> wasm 一路fallback」。原文收在 `docs/HANDOFF.webnn-infer.md`。

- `tryWithFallback(steps, opt)` 改為有順序的鏈；`buildChain(choice, baseEps, opt)` 產生步驟名稱；node 測試 20 項，涵蓋：webnn 成功、webnn 失敗→webgpu、webnn 不可用→webgpu、webnn 與 webgpu 失敗→wasm、全部不可用／失敗→丟錯並帶三行原因、空鏈、WebNN 關閉時從 webgpu 開始（與舊行為相同）。
- 各路徑的鏈見 `docs/HANDOFF.webnn-infer.md` 表格。SDXS 無跨檔案的 webgpu→wasm 步驟（fp16 與 int8 是不同檔）。

**各模型落點（暫定，依 §11.1 的舊探針，當時 webnn 步驟是 `[webnn, wasm]`，ORT 內部可能把個別算子分到 wasm，所以「webnn」落點不等於整張圖在 WebNN 上執行）**

| 模型 | 落點（暫定） | 依據 |
|---|---|---|
| Qwen3-0.6B q8（LLM ONNX） | wasm（webnn 三種裝置都在 session 建立失敗） | §11.1 |
| SlimSAM 影像編碼器 | webnn-cpu（建立成功，數值與 wasm 相同）；webnn-gpu、webnn-npu 也建立成功（數值不同） | §11.1 |
| SmolVLM embed_tokens | webnn（三種都建立成功，數值相同） | §11.1 |
| 其他（VLM 完整、Florence-2、pose、SDXS、Kokoro、Depth Anything） | 未量 | 本機無模型或未跑 |

**待辦**：用新的鏈探針重跑（`scripts/webnn-probe/infer-local-probe.js` 已改為嚴格的 webnn、加入 webgpu 步驟，並輸出 `chainLanding`）。量測鎖 `ai-temp\fa-measure.lock` 本批次結束時仍被訓練 worker 持有（owner: webnn-train worker），依 HARNESS 守則 2 未搶用；鎖釋放後重跑，結果補在這裡。

### 11.4 image-to-3d 接線（使用者點名）與 SDXS 的 webgpu 檔

**image-to-3d 的模組與路徑**
- 入口與流程模組：`renderer/src/media/image3d_core.js`。這個檔案沒有 ORT session、沒有 device 字串，不需要接線。
- 實際推論只走三個模型，都經由 `_vlmEnsureLoaded`（已接鏈 webnn→webgpu→wasm）：
  - 深度 Depth Anything V2 Small：`renderer/src/floating-assistant.js:161601` `_depthEstimate`，呼叫 `_vlmEnsureLoaded` 於 161623。
  - 分割 SlimSAM：`_segmentObjects` 於 161692，呼叫於 161710。
  - 姿態 MoveNet：`_poseEstimate` 於 161731，呼叫於 161749。
- 這一段的深度與分割都是「已接線」：`_vlmEnsureLoaded` 會把 `webnn-<裝置>` 排在 `order` 最前面，其餘 webgpu→wasm 不動（floating-assistant.js 的 `_vlmEnsureLoaded` 內）。
- 本批次另加一處：`_depthNative`（floating-assistant.js:161636）原本在「選 CPU 或 auto 沒有 WebGPU」時會先走原生 CPU 執行器，會繞過 WebNN。現在選了 WebNN 時直接跳過原生執行器，讓鏈接手。原生執行器不在鏈上，這是刻意的。
- 未量：image-to-3d 整條流程沒有單獨量測（需要深度與分割模型實跑；深度與分割的 WebNN 落點見 §11.3 的 SlimSAM 結果，深度模型本機無檔，未量）。

**SDXS（擴散）的鏈**
- 現況（`faOrtCreateSessionWebnn`，floating-assistant.js，已提交於 e430ba232 以前的 batch）：`webnn → 模型自己的 ep`。選 WebGPU 變體（fp16）時，鏈是 `webnn → webgpu`；選 CPU 變體（int8）時是 `webnn → wasm`。
- 使用者要求的完整鏈 `webnn → webgpu（fp16 檔）→ wasm（int8 檔，只有已下載才試）` **尚未實作**，列為後續工作：需要在 `_localSdSession` 取得另一個變體的快取檔，並為兩個變體的 session 分別準備 bytes。目前只有一個變體的 bytes 會被讀進記憶體。

### 11.5 ORT 組建稽核（"[webnn] backend not found" 的原因）

**原因**：`ort.wasm.min.mjs` 只註冊 wasm 執行提供者。鏈要求 webnn／webgpu 時，這個組建會回報 `backend not found`，與算子或裝置無關。`ort.webgpu.min.mjs`（1.22.0，同一 CDN）含 webgpu 與 webnn 執行提供者。

**逐路徑稽核（網址與組建）**

| 路徑 | 載入的組建 | 鏈 | 處理 |
|---|---|---|---|
| 離線 LLM（`llmWeb.loadOrt`，floating-assistant.js `loadOrt:` 約 126876） | 原為 wasm → 現為依選擇：off 仍 wasm，選 WebNN 改 webgpu | webnn→webgpu→wasm | 已切換（f48de031e） |
| MOSS TTS（`mossOrtUrl()`，floating-assistant.js，worker `init` 的 `ortUrl`） | 同上 | webnn→webgpu→wasm | 已切換 |
| SDXS 擴散（`_localSdSession` 約 136852、136990） | webgpu 組建（原本） | webnn→模型 ep | 不需改，已含 webnn |
| MIDI（`music/audio_runtime.js` `ORT_URL`） | webgpu 組建（原本） | webnn→webgpu→eps | 不需改 |
| 實驗性 `_gpuBenchOrt`（約 163425）、語音指紋 `_vpEnsureSession`（約 165060） | wasm（原本） | 不在鏈上 | 維持原樣 |
| 訓練處理器（`studio-lib/web/webtrain_worker_core.js:20`，`ORT_URL`） | wasm 組建 | 訓練，不在本批推論範圍 | **需要訓練 worker 修改**（studio-lib，不是本批次的檔案）；本次未動 |
| transformers.js（VLM、深度、分割、姿態、Kokoro） | transformers.js 3.7.5 內建的 onnxruntime，它的 `+esm` 含 webnn 字串（§3），應用程式不指定組建 | webnn-*→webgpu→wasm | 未改；transformers 內部決定，未另外驗證 |

**原本的 Qwen3 WebNN 失敗不是組建問題**：§11.1 的探針 `infer-local-probe.js` 本來就載入 `ort.webgpu.min.mjs`，失敗訊息是 `dequantizeLinear` 的 rank 錯誤，屬於真實的模型／算子失敗，不是 "backend not found"。

**可以區分的原因字串**：探針把每個錯誤標成 `errorKind`：含 `backend not found` 的是 `bundle: 此組建沒有該執行提供者`，其他是 `model/op/device: 實際的算子或裝置失敗`。鏈上每一步的原因也保留了 ORT 原文（`oneLine(err)`）。

**測試**：`scripts/webnn_device.test.js` 新增 4 項（24 項通過）：鏈含 webnn／webgpu → webgpu 組建；只有 wasm → wasm 組建（預設不變）；off → wasm、npu／gpu／cpu → webgpu；常數與 CDN 檔名一致。

**待辦**
- 重跑探針（等量測鎖）：結果補在 §11 的最終落點表，並填入 errorKind。
- 訓練 worker（`webtrain_worker_core.js` 的 ORT_URL）若要 WebNN，需要它自己依 processor 換成 webgpu 組建。

**聲音擬合（voice fitting）L1：未量。** 原因：ai-temp 內沒有 ECAPA 或 Kokoro-82M 的模型檔；本機沒有找到錄音樣本的 IndexedDB 存放位置（`FloatingAssistantVoiceSamples`）。核心與宿主已有 node 測試（voice_fit_core 8 項、voice_fit_host 8 項），實跑需要：Kokoro 模型、ECAPA ONNX、使用者錄音，三者都要使用者或領導決定是否下載。

### 11.6 第二部分：Qwen 落點重跑與 NPU 利用率（2026-12-04，持鎖執行，已釋放）

- 量測：`scripts/webnn-probe/infer-local-probe.js`（真 Electron 44.4.0，`enable-features=WebMachineLearningNeuralNetwork`），本機 ai-temp 模型，各 EP 與 wasm 比較。
- NPU 利用率取樣：`ai-temp\webnn-gui\sample-luid.ps1`（每 2 秒，依 LUID 分組：NPU＝全部 engtype 都是 `engtype_Neural` 的 LUID，本機為 `0x00000000_0x0001161a`；iGPU＝`0x00000000_0x00011156`）。取樣期間 18 筆，NPU Neural 最大 1.3%、平均 0.07%；iGPU 3D 最大 45.4%。
- **結論：NPU 在這次量測中幾乎沒有利用率；只看到「能跑」，不能說有用到 NPU。**

| 模型 | wasm | webgpu | webnn-cpu | webnn-gpu | webnn-npu | 備註 |
|---|---|---|---|---|---|---|
| Qwen3-0.6B q8（embed→logits） | 正常（l2 85.2） | **輸出錯誤**（數值約 1e9，與 wasm 差 3.4e9） | 失敗：`dequantizeLinear` rank of scale 不符 | 同左 | 同左 | 探針的 `chainLanding` 寫 `webgpu`，只看「有跑完」；實際輸出不合理，**不能當成正確落點** |
| SlimSAM 影像編碼器 | 基準 | maxAbsDiff 0.0127 | 與 wasm 完全相同 | maxAbsDiff 0.0120 | maxAbsDiff 0.0200（l2 2.48 vs 2.36） | 三者數值接近，webnn-npu 偏差最大但仍小 |
| SmolVLM embed_tokens | 基準 | **輸出錯誤**（數值約 6e7） | 與 wasm 完全相同 | 與 wasm 完全相同 | 與 wasm 完全相同 | 同上：webgpu 結果不可用 |

**本部分沒有做到的：** 真 GUI（實際開啟 app、選 npu/gpu/cpu/off、Qwen 對話、VLM 看圖、分割與姿態、截圖）未執行。需要先經 computer-use 授權 Electron 視窗，本次未申請。Qwen 的 GUI 落點與 VLM caption 因此沒有實機結果；上表是 probe 層級（真 Electron＋真 ORT）的結果。

**對 app 的影響：** Qwen 的 WebGPU 路徑在這台上的 probe 數值錯誤；app 的 Qwen 對話目前走 transformers.js（不是這個探針的路徑），所以這個結果不直接證明 app 會錯，但代表「webgpu 有跑完」不能當成正確。應在 landing 判定加入輸出合理性檢查（與 wasm 比較）後再下結論。

### 11.7 真 GUI 實跑（可見視窗，`electron .`，FA_DEBUG_EVAL_FILE 評估，2026-12-04）

- 設定：獨立 `--user-data-dir`（ai-temp\webnn-gui\app-ud，desktop-settings `webnn:"on"`），埠 17932，`advancedSettings.webnnInfer` 由評估檔設定並經 `_saveAdvancedSettings` 存檔。
- 對話：`fa._llmGenerate(FaVlm.byId('qwen3-0.6b'), …)`（與聊天同一條 `_llmGenerateInner` 路徑）。問題「用一句話介紹台北。」，48 詞元，deterministic。
- 修正前發現的 bug（已修）：`_normalizeAdvancedSettings` 沒有 `webnnInfer` 欄位，選擇存不住（983b7a32e）。另修：webnn 失敗後不重複載入 webnn（571dc316d）。

| 選擇 | 落點 | 實際記錄 | 輸出（sane?） | 耗時（已快取） |
|---|---|---|---|---|
| npu | webgpu（transformers.js） | WebNN 載入：`dequantizeLinear` rank 不符 → 原因一行 → 改 WebGPU | 是（同一句） | 11.6 秒 |
| gpu | webgpu | 同上（webnn-gpu 同樣失敗） | 是 | 10.5 秒 |
| cpu | webgpu | 同上（webnn-cpu 同樣失敗） | 是 | 12.5 秒 |
| off | webgpu | 無 WebNN 嘗試 | 是 | 5.5 秒 |

- 四次的輸出字串完全相同：「台北是一座融合了历史与现代的城市，是台灣的重要城市之一。」
- 驗證守門在這次沒有觸發（webgpu 輸出是正常文字）。
- **結論：WebNN 三個裝置在 Qwen3 上都無法落點（模型的 dequantizeLinear 形狀問題，與 §11.1 相同）；app 實際只用到 WebGPU。WebNN 的 NPU 利用率沒有證據。**
- NPU Neural：取樣 43 筆有效列（含四次執行期間），`engtype_Neural` 全部是 0%（最大 0、平均 0）。見 `ai-temp\webnn-gui\gpu-npu-gui.csv`。取樣器偶爾回報「效能計數器樣本無效」（見該檔的 err 列），已跳過。

**截圖：** 每個裝置只有 1 張（`ai-temp\webnn-gui\gui-{npu,gpu,cpu,off}-001.png`），因為生成只有約 10 秒。改用 PowerShell 螢幕擷取，沒有用 `webContents.capturePage()`。

**沒有做到：** VLM 看圖 caption（未追到 app 的圖片輸入路徑）；segmentation／pose 的 GUI 實跑；`webContents.capturePage()`；WebNN 的 VLM／SDXS／MOSS／MIDI／Kokoro 的 logits 驗證接線。

## NPU 根因（2026-12-05，worker webnn-npu-root-cause；進行中）

### A. 實驗 1：算子二分（`scripts/webnn-probe/npu-op-bisect.js`，真 Electron 44.4.0／Chromium 152，每裝置一行程）
- 參考：float64 JS；輸入先量化成該 dtype；誤差＝relRms（‖got−ref‖／‖ref‖）。
- 2048 case 用 K=2048（64×2048×64）；K4096 用 16×4096×16。
- 機器：Intel Core Ultra 7 155U；NPU＝AI Boost（LUID 0x0001161a）；iGPU＝Xe-LPG（LUID 0x00011156）。

| 算子（dtype） | CPU | GPU | NPU |
|---|---|---|---|
| matmul 64 fp32 | 1.4e-7 | 8.6e-8 | 3.2e-4 |
| matmul 512 fp32 | 4.0e-7 | 1.3e-7 | 3.3e-4 |
| matmul K2048 fp32 | 5.8e-7 | 2.2e-7 | 3.4e-4 |
| matmul K4096 fp32 | 5.7e-7 | 2.9e-7 | 3.3e-4 |
| matmul 512 fp16 | 2.1e-4 | 1.1e-3 | 2.1e-4 |
| add / mul fp32 | 2.7e-8／2.5e-8 | 2.7e-8／2.5e-8 | 1.9e-4／3.3e-4 |
| softmax fp32 | 7.9e-8 | 7.5e-8 | 5.8e-4 |
| layerNorm fp32 | 5.7e-8 | 5.7e-8 | 3.7e-4 |
| gelu fp32 | 7.9e-8 | 3.9e-8 | 4.4e-4 |
| reduceMean fp32 | 1.5e-7 | 4.1e-7 | 3.3e-4 |
| conv2d 3×3 fp32 | 2.1e-7 | 2.1e-7 | 2.8e-4 |
| chain24（matmul+LN ×24）fp32 | 2.1e-6 | 6.8e-7 | **2.2e-3** |
| chain24 fp16 | 2.1e-4 | 5.3e-3 | 1.8e-3 |

- **NPU 的 fp32 誤差與 fp16 誤差同一數量級（~3e-4）**：NPU 對 fp32 圖很可能先降成 fp16 計算（推論，見 B）。GPU fp32 幾乎精確，CPU fp32 精確。
- 單一算子沒有「錯到不能用」的程度；24 層累積後到 2.2e-3，比 GPU fp32 大約 3000 倍，但比訓練 L1 的 54% 小得多。所以「單算子就錯」不是訓練發散的充分解釋（未明）。
- `opSupportLimits()`：NPU 的 topKeys 列出 `dequantizeLinear`、`gelu`、`gemm`、`conv2d` 等（完整清單見 exp1 輸出的 opSupportLimits 行）。

### B. 時間拆分（使用者 2026-12-05 轉述：NPU 首次編譯 10–60 秒）
- 量測：`npu-op-bisect.js` 新版，每個 case 分 `buildMs`（首次 build＝編譯）、`buildMs2`（同圖第二次 build）、`runMsWarm`（暖機後 10 次 dispatch＋readTensor）。
- 結果（exp1b，NPU）：單算子 build 13–22 ms（首次與第二次相近，無明顯快取效果）；chain24 build 1.2–2.0 秒；warm 單算子 1.0–4.2 ms；chain24 warm 4–12 ms。
- **在這些小圖上沒有觀察到 10–60 秒編譯**；10–60 秒可能只出現在整個 LLM 子圖（尚未量，列為未明）。
- NPU Neural %：exp1 的 NPU 執行窗口（00:54:38–00:54:56）只抓到 2 筆有效取樣（0%、0.2%）。取樣器（`ai-temp\webnn-gui\sample-luid.ps1`，Get-Counter 每筆數秒）對 ms 級 dispatch 解析度不足 → **NPU 使用率未量（覆蓋不足）**，不能據以判斷 NPU 閒置。

### C. Exp3a：Qwen3-0.6B INT4 對稱 g128 QDQ（已產出，載入未測）
- 工具：onnxruntime 1.32.0 `MatMulNBitsQuantizer(bits=4, block_size=128, is_symmetric=True, quant_format=QDQ)`，隔離 venv `ai-temp\openvino-env`（onnx 1.23.2、onnx_ir 已裝）。腳本 `ai-temp\npu-root\3a\quant_int4_qdq.py`。
- 輸出 `ai-temp\qwen3-onnx\model_int4_sym_g128_qdq.onnx`（549,176,220 bytes）；opset 21、IR 10；196 個 `DequantizeLinear`，`block_size=128`、`axis=0`；範例 scale `[8, 2048]` FLOAT16 對應 weight `[1024, 2048]` INT4（**scale rank＝weight rank＝2**，對應 q8 失敗的 rank mismatch 檢查，已過）。
- 殘留 contrib 運算：`SimplifiedLayerNormalization`、`SkipSimplifiedLayerNormalization`、`RotaryEmbedding`、`GroupQueryAttention`（domain com.microsoft）——WebNN 可能拒絕，**載入結果未測**。

### D. 尚未完成（待辦，見 HANDOFF.webnn-npu.md）
- 3a 瀏覽器載入（webnn npu／gpu／cpu，strict 單一 EP）與 logits 對 wasm；NPU Neural % 需要更密的取樣。
- 3b：optimum-cli INT4 g128 匯出、openvino_genai LLMPipeline（NPU／GPU／CPU）、OpenVINO CACHE_DIR 冷熱啟動。
- Exp2：OpenVINO 跑 SlimSAM／Qwen 子圖比對輸出（判斷瀏覽器層或驅動）。

### E. 確定／推論／未明（目前狀態）
- **確定**：單算子在 NPU 上相對誤差約 3e-4，且 fp32 與 fp16 無差別（NPU 的 fp32 精度沒有被保留）。GPU fp32 與 CPU fp32 精確到 1e-7 級。
- **推論**：NPU 對 fp32 圖以 fp16 計算（降精度），誤差在深層累積。WebNN 層本身沒有造成單算子錯誤（因為 GPU 與 CPU 在同一 API 下是精確的）。
- **未明**：訓練 L1 的 54% 發散是否由 fp16 累積造成（需要對應 Exp2 與完整 LLM 子圖比對）；NPU 真實利用率（取樣覆蓋不足）；10–60 秒編譯在完整模型上的數字；WebNN 能否載入 INT4 QDQ（3a 待測）。
- WebNN 不成熟／API 標準化／NPU 驅動：**未明**，待 Exp2 與 3a 結果。
