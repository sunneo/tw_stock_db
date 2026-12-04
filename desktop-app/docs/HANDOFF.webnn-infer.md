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
