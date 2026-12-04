# WebNN 推論接線：交接

## 使用者原話（逐字）

- 2026-12-04：「1. 要讓離線model支援webNN
2. 包括推理: LLM, VLM, diffusion, image-to-3d的相關models, midigenai, tts離線, tts用自己聲音訓練
3. 離線訓練工作室使用的訓練的處理器」
- 2026-12-04（追加）：「這個要走幾個路徑 webnn->webgpu(cudaweb) -> wasm 一路fallback」

## 退回鏈（每條離線推論路徑）

`webnn（使用者選的 npu／gpu／cpu，嚴格只用這個 EP）` → `webgpu` → `wasm`。每一步失敗或不可用就往下一步，每步記一行原因。
- 使用者選「關閉」（預設）：鏈不含 webnn，每條路徑維持原本的行為（`webgpu` 或 `wasm`，依路徑而定），預設行為不變。
- 實作：`renderer/src/offline/webnn_device.js` 的 `buildChain`（產生步驟名稱）與 `tryWithFallback(steps, opt)`（依序執行，回傳 `{value, step, reasons}`）。測試：`node scripts/webnn_device.test.js`（20 項，涵蓋鏈的每個位置與關閉時的鏈）。

## 各路徑的鏈（目前狀態）

| 路徑 | 鏈 | 備註 |
|---|---|---|
| VLM／深度／分割／姿態（transformers.js，`_vlmEnsureLoaded`） | `webnn-x` → `webgpu` → `wasm` | 原本的 order 已是 webgpu→wasm，只在前面加 webnn；每步原因記在 tried |
| SDXS 擴散（ORT，`faOrtCreateSessionWebnn`） | `webnn` → 模型自己的 ep | SDXS 的 WebGPU 與 WASM 是不同檔案（fp16 與 int8），bytes 固定，所以沒有跨檔的 webgpu→wasm 步驟；要改要換檔案選擇，未做 |
| 離線 LLM ONNX（`LlmWeb.loadSession`） | `webnn` → `webgpu` → `wasm` | 單一檔案 |
| Kokoro TTS（worker） | `webnn` → `webgpu` → `wasm` | 只有選了 WebNN 時才多試 webgpu；off 仍只有 wasm |
| 克隆聲音 MOSS TTS（`tts/moss_worker.js` `getSession`） | `webnn` → `webgpu` → `wasm` | GPU runner（moss_gpu_runners）是另一層，沒有改 |
| MIDI／Basic Pitch（`music/audio_runtime.js` `createSession`） | `webnn` → `webgpu` → 原本的 eps | webnn 開啟時補上 webgpu |
| 原生／WebGPU 的 Qwen 引擎 | 不接 WebNN | 不經過 ORT 或 transformers.js，自己的 WebGPU 核心；本批次沒改 |
| image-to-3d（`media/image3d_core.js`） | 同 VLM（深度、分割、姿態經 `_vlmEnsureLoaded`） | 本身不建 session |

## 狀態

- floating-assistant.js 的改動與訓練子模組的改動仍未提交（同一檔案有訓練 worker 的未提交改動）。
- L1 real-model 的鏈落點重跑：`scripts/webnn-probe/infer-local-probe.js`（每個模型 `chainLanding` 欄位）。量測鎖 `ai-temp\fa-measure.lock` 當時被訓練 worker 持有，尚未重跑。結果填在 `docs/INVESTIGATE.webnn.md` §11。

## 使用者原話追加（逐字）

- 2026-12-04（GUI 實驗授權）：「我們這台有NPU，也有intel gpu, 可以跑一個gui實驗」

## 交接（第二段，2026-12-04，context 51%）

### 已提交（desktop-app，依時間）
- `ee55a24de` 輸出驗證（validateOutput／probeOnce／validatedStep）＋Qwen 退化輸出改 WASM 重跑（WebNN 開才強制；關只記錄）
- `983b7a32e` **修 bug**：`_normalizeAdvancedSettings` 沒有 webnnInfer，選擇存不住（永遠 off）
- `571dc316d` webnn 載入失敗後不重複載入 webnn
- `772bd2511`、`5df026653` §11.7 真 GUI 實跑表（Qwen，npu／gpu／cpu／off）
- `00cbb7942` Qwen dtype 選擇（webnn-* → fp16，暫定；其他 q8；未接載入點，fp16 下載待使用者同意）
- `d4e9fddde` §11.6 Qwen 落點重跑與 NPU 利用率（probe 層級）

### 目前結論（實測）
- Qwen3 q8 與 q4／fp16 在 WebNN：q8 失敗（dequantizeLinear scale rank，§11.1）；GUI 四個裝置都落到 WebGPU，輸出一致（§11.7）。
- Qwen WebGPU probe 輸出數值錯（~1e9，§11.6），app 的 transformers.js 路徑輸出正常，兩者不同路徑。
- SlimSAM webnn-npu 與 wasm maxdiff 0.020；webnn-cpu 完全相同；SmolVLM embed webnn-* 完全相同、webgpu 錯。
- NPU Neural：所有取樣 0%（§11.6、§11.7）。NPU LUID 辨識方法：全部 engtype 都是 engtype_Neural 的 LUID（本機 0x0001161a），iGPU 0x00011156。

### 未完成（下一段）
- **Step A（VLM）**：驗證放進 `_vlmEnsureLoaded`，非 wasm 的 ld.device 載入後跑一次探針（32×32 灰 RGBA，kind embedding／mask／keypoints）。呼叫點搜尋用 `grep -o -E ".{0,80}_vlmEnsureLoaded\(.{0,80}" renderer/src/floating-assistant.js | head -20`（不要對這檔直接 grep -n）。
- **Step B（Kokoro／MOSS）**：探針「你好」，kind audio（有限、|x|≤1.5、RMS>1e-4、與 wasm 比最大相對誤差）。
- **Step C（SDXS）**：64×64 一步，或只跑 latent decoder（零輸入），kind image。
- **Step D（MIDI）**：1 秒 440 Hz 正弦，kind notes／logits。
- **Step E（GUI）**：VLM caption、SlimSAM 分割、姿態，沿用 `ai-temp\webnn-gui\eval-qwen-*.js` 換方法呼叫；截圖優先 `webContents.capturePage()`，不通則寫一行原因。

### 量測與鎖
- 量測鎖 `ai-temp\fa-measure.lock`：目前已釋放（本段最後一次釋放於 §11.7）。開始前 `mkdir` 原子取鎖，寫 owner.txt；結束後刪除自己的鎖。
- 取樣器：`ai-temp\webnn-gui\sample-luid.ps1`（每 2 秒，NPU＝all-Neural LUID），啟動後先確認 ≥3 列再開 app。
- 視窗截圖（PowerShell 螢幕擷取）：`ai-temp\webnn-gui\shot-loop.ps1`，僅作備援。

### 不要做
- 不要自動下載 fp16（1.2 GB）；需使用者同意。
- 不要把 `web-lazy/chunks/studio.js`（訓練 worker 的改動）放進 commit。
- 不要用 `git add -A`；只提交明確列出的檔案。

### 工具
- 真 Electron GUI 評估：`FA_DEBUG_EVAL_FILE=<絕對路徑> FA_DISABLE_MAIN_OVERLAY=1 FA_BROWSER_CONTROL_PORT=17932 node_modules/electron/dist/electron.exe . --no-sandbox --user-data-dir=ai-temp\webnn-gui\app-ud`；結果在 `[eval-file] result:`。
- 設定檔：`app-ud\desktop-settings.json` 要有 `{"webnn":"on"}`。
