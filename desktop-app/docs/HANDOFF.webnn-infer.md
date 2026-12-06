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

## 現況與待辦（最新，交接給下一位）

### 提交範圍
- 本段 commit：`ee55a24de`（輸出驗證）、`983b7a32e`（normalizer 修正）、`571dc316d`（不重複載入 webnn）、`772bd2511`／`5df026653`（§11.7 GUI 表）、`00cbb7942`（Qwen dtype 選擇，暫定 fp16）、`d4e9fddde`（§11.6）、`53731caae`（第二段交接）。

### Todo（依序，每步一個 commit）
- **Step A（VLM）**：驗證放進 `_vlmEnsureLoaded`，非 wasm 的 `ld.device` 載入後跑一次探針：32×32 灰色 RGBA（程式內產生，不讀檔）；caption／embed 用 `embedding`，pose 與 slimsam 用 `keypoints`／`mask`。
- **Step B（Kokoro／MOSS）**：探針合成「你好」；kind `audio`（有限、|x|≤1.5、RMS>1e-4、與 wasm 參考比最大相對誤差）。
- **Step C（SDXS）**：64×64 一步；不行就只跑 latent decoder（零輸入）；kind `image`。
- **Step D（MIDI）**：1 秒 440 Hz 正弦；kind `notes`／`logits`。
- **Step E（GUI）**：VLM caption、SlimSAM、pose，沿用 `ai-temp\webnn-gui\eval-qwen-*.js` 換方法呼叫；截圖優先 `webContents.capturePage()`，不通則寫一行原因。
- 每步 node 測試（`scripts/webnn_device.test.js`，目前 50 項通過）。
- Qwen fp16：只有使用者同意下載（1.2 GB）後才接到載入點。

### 使用者原話（逐字）
- 2026-12-04：「1. 要讓離線model支援webNN
2. 包括推理: LLM, VLM, diffusion, image-to-3d的相關models, midigenai, tts離線, tts用自己聲音訓練
3. 離線訓練工作室使用的訓練的處理器」
- 2026-12-04（追加）：「這個要走幾個路徑 webnn->webgpu(cudaweb) -> wasm 一路fallback」
- 2026-12-04（GUI 授權）：「我們這台有NPU，也有intel gpu, 可以跑一個gui實驗」

### Traps（踩過的坑）
- **normalizer bug**：`_normalizeAdvancedSettings` 回傳的是固定欄位的物件，沒列出的欄位在每次存檔時被丟掉。WebNN 選擇因此永遠是 off，直到 983b7a32e 補上。新增設定欄位時要同時加進 normalizer。
- **dequantizeLinear**：Qwen3 q8 在 WebNN 載入時失敗（scale rank 與 input 不符）。這是圖的問題，換 device 不會好。fp16 是暫定解法，未實測。
- **webgpu probe 輸出是垃圾**（~1e9，§11.6）；但 app 的 transformers.js 路徑輸出正常（§11.7）。兩者不是同一條路，不能用 probe 的數值判斷 app 的 WebGPU 是否正確。
- **grep 限制**：`renderer/src/floating-assistant.js` 有很長的行，直接 `grep -n` 會吐出幾萬字。要用 `grep -o -E ".{0,80}關鍵字.{0,80}" ... | head -20`，或 Read 指定行號範圍。
- **CRLF 混用**：這個檔案 CRLF 與 LF 混用；多行錨點會失敗。用單行錨點，或 `\r\n` 容錯的替換。
- **不要 `git add -A`**：`web-lazy/chunks/studio.js` 與 `features/FEATURES.md`、`judge-core.js` 是別人的改動，不要放進 commit。
- **量測鎖**：`ai-temp\fa-measure.lock` 與訓練 worker 共用。開始前原子 `mkdir` 取鎖；用完只刪自己的鎖。

### 鎖與工具
- 取樣器：`ai-temp\webnn-gui\sample-luid.ps1`；確認 ≥3 列再開 app。NPU LUID＝全部 engtype 都是 `engtype_Neural`（本機 0x0001161a）；iGPU 0x00011156。
- GUI 評估：`FA_DEBUG_EVAL_FILE=<絕對路徑> FA_DISABLE_MAIN_OVERLAY=1 FA_BROWSER_CONTROL_PORT=17932 node_modules/electron/dist/electron.exe . --no-sandbox --user-data-dir=ai-temp\webnn-gui\app-ud`；結果在 `[eval-file] result:`。`app-ud\desktop-settings.json` 要有 `{"webnn":"on"}`。
- 每次改 app 後：`node scripts/embed-code-ui.js`、`npm run build:assistant`，再測試與提交。

## 交接（第三段，2026-12-04，接近 50%）

### 已提交（desktop-app，依時間）
- `8af18a086` VLM 落點（webnn-*）載入後跑一次輸出探針（32×32 灰色；文字模型檢查非空；姿態 keypoints、分割 mask、深度 embedding）。53 項 node 測試通過。
- `aea7a5e1b` 探針 causal-lm 改用 chat（修正：原本走 run 得到空陣列）＋ Qwen 的 webnn-* 載入改 fp16（`qwenDtypeForStep`）。**GUI 未通過，未實測。**

### 實測（GUI，本段）
- **SlimSAM**（`slimsam-77-uniform`，slimsam-ud，grid 2，256×256 漸層＋白方塊）：
  - webnn-cpu：與 wasm 完全相同（scores 1.0157／1.0102／1.016，area 13465／15696／13515）。
  - webnn-gpu：接近但不相同（1.0145／1.0076／1.0068，area 13743／13585／13719）。
  - webnn-npu：**探針通過但整體錯誤**（scores 0.205，area 0）。NPU Neural 平均 0.64%、最高 4.5%。
  - off：webgpu 落點（1.0137／1.0049／1.001），與 wasm 不同。
- **Qwen3 fp16 on WebNN**（3 次重跑）：全部「WebNN 輸出驗證（webnn-*）：未通過：輸出是空的」，之後退回 webgpu，文字正常。第 2、3 次顯示「（快取）」，因為失敗的 verdict 被重用。NPU Neural 0%。
- 診斷：`arch` 為 `causal-lm`；chat 在 wasm 落點回傳 29 字（正常）；localStorage 沒有 `faWebnnVerdict:` 鍵。

### Traps（新增）
- **探針太弱**：單一灰色 32×32 會把錯誤藏起來（SlimSAM npu 通過但輸出是錯的）。探針要用固定種子的圖案，並與 wasm 參考比較。
- **verdict 快取**：快取鍵沒有探針版本，舊的（有 bug 的）失敗結果會被永久重用。清除 localStorage 的 eval 也沒有生效（第 3 次重跑仍顯示「（快取）」），原因未明。
- **空輸出探針 bug**：causal-lm 原本走 `run`，回傳空陣列，被判「輸出是空的」（已在 aea7a5e1b 修正）。但修正後 WebNN 落點仍回報「輸出是空的」，原因未查明：探針內的 chat 在 webnn 槽回傳什麼，尚未記錄。
- **Kokoro 不是 WALL**：Kokoro worker 在 `renderer/src/floating-assistant.js` 約 121064 行（`kokoroJs`、`webnnDevice`）。之前搜尋只用小寫 "kokoro" 所以漏掉。
- `studio.js`（訓練 worker）未提交，不要放進 commit。

### Todo（依序，每步一個 commit）
1. **探針版本**：verdict 快取鍵加入 `probeVersion`（`webnn_device.js` 的 `verdictKey`），舊版本的 verdict 不再被讀取。先確認探針在 wasm 上讀到非空輸出（chat 或 run 的 raw），再進行下一步。
2. **探針輸入改成種子圖案**：固定種子的棋盤格＋漸層（SlimSAM 另加中心點 prompt）；與 wasm 參考比較（mask／score 容差）。預期：SlimSAM npu 探針失敗並退到 webgpu。結果寫進 `docs/INVESTIGATE.webnn.md` §11。
3. **Kokoro 與 smolvlm**：Kokoro 模型在 `ai-temp\voicefit\kokoro-zh\`（onnx/model_quantized.onnx＋voices），探針「你好」kind audio。smolvlm 在 `ai-temp\vlm-weights\smolvlm`，用跟 slimsam 相同的方式指向本機（slimsam 用 slimsam-ud 的既有 cache）。SDXS／MIDI 維持 WALL（無模型，已接受）。
4. 之後才能再跑 Qwen fp16 的 GUI（1 次，前提是 1–2 已完成，verdict 不再重用舊版本）。

### 鎖與工具
- 量測鎖 `ai-temp\fa-measure.lock`：目前已釋放（每次執行後都會刪除）。
- GUI 腳本：`ai-temp\webnn-gui\run-slim.sh`（SlimSAM）、`run-qwen.sh`（Qwen），會取鎖、啟動取樣器與截圖迴圈。`eval-slim-*.js`、`eval-qwen-*.js`、`eval-dbg.js`。

### 使用者原話（逐字，同前段）
- 2026-12-04：「1. 要讓離線model支援webNN
2. 包括推理: LLM, VLM, diffusion, image-to-3d的相關models, midigenai, tts離線, tts用自己聲音訓練
3. 離線訓練工作室使用的訓練的處理器」
- 2026-12-04（追加）：「這個要走幾個路徑 webnn->webgpu(cudaweb) -> wasm 一路fallback」
- 2026-12-04（GUI 授權）：「我們這台有NPU，也有intel gpu, 可以跑一個gui實驗」
- 領導轉達（fp16 Qwen 下載）：使用者答「Yes, both」；檔案 `ai-temp\qwen3-onnx\model_fp16.onnx`，1,202,829,402 B，sha256 `0f22b563c630f056c69a244a3850870f942f11547fa71661c12b1525557053bb`。

## 交接（第四段，2026-12-05，context 接近 50%，worker: webnn-offline-inference）

### 已提交
- `6aba9cc74` 裁定快取鍵加入 `probeVersion`（`PROBE_VERSION = 2`，`verdictKey` 前綴 `faWebnnVerdict:p2:`），+1 node 測試（54 項通過）。
- 第二個 commit（探針改固定種子非均勻圖 64×64＋非文字模型先在 wasm 取參考輸出；`_vlmWebnnRef` 在 WebNN 載入前執行，用 `_webnnSkipOnce` 避免遞迴）。**探針仍不夠強，見下。**

### 實測（GUI，本段）
- Todo 1 前置：wasm 上 Qwen3 chat 回傳 27 字，非空（`run-dbg2.log`）。✅
- Todo 2：SlimSAM npu（256×256 漸層＋白方塊，eval-slim-npu.js）：**結果仍錯**（score 0.205、area 0 vs wasm 1.0157／13465），但探針 64×64 seeded 圖**通過**（maxDiff 1、rel 1.6%，`eval-slimprobe.js`）。⇒ 探針圖仍抓不到 npu 的錯，SlimSAM npu 還沒有被擋下；需要用真實尺寸的圖或更強的圖（例如 256×256、帶白方塊）做探針。下一步就做這個。
- 第一次 slim-npu-v2 run 因遞迴 hang（已修），run-one.sh 已加入 lock／取樣器流程。

### Todo（依序，每步一個 commit）
1. **探針改用 256×256 gradient＋白方塊（與 eval 相同的結構），種子化**：改 `_vlmProbeBlob`（`renderer/src/floating-assistant.js`，PROBE_VERSION 升為 3），重跑 eval-slim-npu.js。預期 SlimSAM npu 探針失敗→webgpu。結果寫 §11。
2. **Qwen fp16 GUI（1 次）**：run-one.sh 跑 eval-qwen-npu.js（或 cpu/gpu/off），取樣器與截圖；fp16 路徑 `ai-temp\qwen3-onnx\model_fp16.onnx`，sha256 0f22b563…。先確認 verdict 不是快取的舊裁定。
3. **Kokoro probe**：worker 約 `renderer/src/floating-assistant.js` 80655 行起（`_ttsEngine`），目前 webnn 失敗直接到 wasm（沒有 webgpu 步驟）；探針「你好」kind audio（有限、|x|≤1.5、RMS>1e-4、與 wasm 參考比）。模型 `ai-temp\voicefit\kokoro-zh\`。
4. **smolvlm GUI**：`ai-temp\vlm-weights\smolvlm`（有 vision_encoder.onnx、decoder 檔）。
5. **【新，使用者 2026-12-05 經領導轉達】效率比較（推理）**：「看起來npu剛剛有起來一下下 但不確定推理跟訓練的效率跟gpu比起來怎麼樣」。寫 `scripts/webnn-probe/infer-bench.js`（headless Electron 可，webnn:"on"；取量測鎖；每 1 秒的 per-LUID 取樣器）。模型：SlimSAM encoder、SmolVLM image embed，加上合成大算子（MatMul 2048×2048 fp32／fp16、conv3×3 64→64 於 256×256，用 MLGraphBuilder）。裝置：webnn-npu、webnn-gpu、webnn-cpu、ORT webgpu、wasm。每個：session 建立時間；首次執行；warm 20 次（先 3 次預熱）的中位數與 p90；與 wasm 的最大差；warm 迴圈期間 NPU Neural % 與 iGPU % 平均；電源狀態（powercfg／插電與否，能讀就寫）。表放 §11「效率比較（推理）」，commit，回報領導 5 行摘要。

### 工具與鎖
- 量測鎖 `ai-temp\fa-measure.lock`（與 voicefit-l1、訓練共用）。run-one.sh（scratchpad: `C:\Users\hungfu.lee\AppData\Local\Temp\claude\s\941155640641\scratchpad\run-one.sh`）：`bash run-one.sh <eval 檔名（在 ai-temp\webnn-gui）> <tag> <npu|gpu|cpu|off>`，會等鎖、起取樣器、截圖、跑 electron（逾時 1500 s），結果在 `ai-temp\webnn-gui\run-<tag>.log` 的 `[eval-file] result:`。
- 診斷 eval 範例：`ai-temp\webnn-gui\eval-slimprobe.js`（先 `_webnnSkipOnce=true` 再載 wasm 取參考）。
- 注意：`_vlmSlotOf` 把所有 WebNN 與 wasm 都對到 `cpu` 槽；參考輸出必須在 WebNN 載入之前取得。
- `_vlmEnsureLoaded` 會把已選的 WebNN 裝置排到最前面；要載非 WebNN 必須設 `_webnnSkipOnce`。

### 不要做
- 不要 `git add -A`；`web-lazy/chunks/studio.js` 與 `features/FEATURES.md`、`judge-core.js` 不要進 commit。
- 不要自動下載新模型。

## 交接（第五段，2026-12-05，webnn-offline-inference；範圍已縮小）

### 使用者原話（逐字，領導轉達；依時間）
- 2026-12-05：「我偏好現在排，有任何進度跟待辦更新都要寫HANDOFF好可以日後繼續」
- 2026-12-05：「intel ultra聽說載入npu需要編譯，需要10-60秒進行model compilation」
- 2026-12-05：「看起來npu剛剛有起來一下下  但不確定推理跟訓練的效率跟gpu比起來怎麼樣」
- 2026-12-05：「我偏好先把推理qwen 0.6b , 1.7b 跑起來」
- 2026-12-05：「先不動訓練」「我們先把推理接起來」
- 2026-12-05：「還沒調查好的，還沒確認的，都維持原樣的webgpu, wasm的路線  不接webnn」
- 2026-12-05：「或讓webnn直接當沒有實作去fallback到webgpu/cudaweb」
- 2026-12-05：「我要讓我們有限的額度就集中在處理qwen就好」

### 目前範圍（最新，取代第四段的 Todo）
1. **WEBNN_VERIFIED 閘門（已完成，本 commit）**：`renderer/src/offline/webnn_device.js`。`WEBNN_VERIFIED = { 'slimsam-77-uniform': ['cpu','gpu'] }`。`buildChain(choice, base, {modelId})`、`transformersDevice(choice, modelId)`、`ortExecutionProviders(choice, base, modelId)`、`qwenStepOrder(choice, modelId)` 只有模型＋裝置在清單內才加 webnn；其他一律原本路線。沒有 modelId＝沒有 webnn。
   - 偏離：沒有做「webnn 步驟當 stub 失敗並印原因」，而是步驟整個不加入（同樣零成本、不載入、不建 session；結果與 stub 失敗後往下走相同）。VLM 載入處在未驗證時印「此模型尚未驗證 WebNN，使用原本路線」。
   - SlimSAM gpu 列入是依領導指示（§11 為接近但不完全相同，最大差約 1%）；npu 不列入（真圖輸出錯）。
   - Kokoro（`'kokoro'`）、SDXS（`'sdxs'`）、Qwen（`qwen3-*`）都不在清單內。
2. **Qwen 檔案依模型選（已完成，本 commit）**：`QWEN_FILES` 改為 `{ 'qwen3-0.6b': {q8,fp16,q4f16}, 'qwen3-1.7b': {q8:null,fp16:null,int4qdq:null} }`；`qwenFileForStep(modelId, step, opt)`，`opt.dtype` 可指定 `'int4qdq'`；未列出的模型 → null；檔案為 null＝還沒有經驗證的檔。
3. **等待（不做事）**：webnn-npu-2 擁有所有 Qwen-on-WebNN 驗證（fp16、int4 QDQ、1.7B 檔案與真實提示正確性）。領導會傳「已驗證」的 Qwen 檔案路徑；收到後把它填入 `QWEN_FILES` 並把該模型＋裝置加入 `WEBNN_VERIFIED`，再做一次 GUI 確認。**規則：新增 WEBNN_VERIFIED 需附 §11 實測。**

### 暫停（移到這裡，不做）
- SlimSAM 探針（真圖 256×256 仍會通過錯誤輸出；npu 不列入，所以目前不影響使用者）。
- Kokoro 探針（worker 約 `renderer/src/floating-assistant.js` 80655 行起）。
- SmolVLM GUI（`ai-temp\vlm-weights\smolvlm`）。
- 推理效率比較（NPU vs GPU；`scripts/webnn-probe/infer-bench.js` 規格見第四段 Todo 5；含 NPU 編譯 10–60 s，NPU Neural 取樣只在編譯完成後開始）。
- 訓練（使用者說先不動）。
- 說明文字：領導要求 WebNN 設定說明加「首次載入 NPU 需編譯 10–60 秒」與「只套用在已驗證的模型（列出）」。本 commit 未改說明文字；待下一步做（不新增 UI，預設不變）。

### 已完成的前置實測（保留，不要重做）
- 探針修正：causal-lm 改 chat；VLM 非文字模型在 WebNN 載入前先用 wasm 取參考（`_vlmWebnnRef`，用 `_webnnSkipOnce` 避免遞迴）。
- Qwen3-0.6B on wasm：chat 回傳 27 字，非空（`run-dbg2.log`）。
- SlimSAM npu：64×64 seeded 探針通過（rel 1.6%），256×256 真圖仍錯（score 0.205、area 0 vs wasm 1.0157、13465）。⇒ 64px 探針不夠強，下次若重啟 SlimSAM 探針要用 256×256 與白方塊。

### Traps（新增）
- `_vlmEnsureLoaded` 會把已選的 WebNN 裝置排到最前；載非 WebNN 時必須設 `_webnnSkipOnce`，否則遞迴。
- `_vlmSlotOf` 把所有 WebNN 與 wasm 都對到 `cpu` 槽；參考輸出要在 WebNN 載入前取得。
- `ortBundleForChoice(choice)` 沒有 modelId → wasm 組建（與 off 相同）；這是刻意的。

### 工具與鎖
- 量測鎖 `ai-temp\fa-measure.lock`，與 webnn-npu-2、voicefit-l1 共用。用完立刻刪除自己的鎖（run-one.sh 有 trap）。
- `scripts/webnn_device.test.js`：57 項通過。

### 不要做
- 不要 `git add -A`；`web-lazy/chunks/studio.js`（訓練改動）、`features/FEATURES.md`、`judge-core.js`、`scripts/webnn-probe/qwen-decode-bench.js`（他人檔案）不要進 commit。

## 交接（第六段，2026-12-05，webnn-offline-inference）

### 已驗證的 Qwen（領導轉達，webnn-npu-2 的實測）
- Qwen3-0.6B fp16：`ai-temp\qwen3-onnx\model_fp16.onnx`，sha256 `0f22b563c630f056c69a244a3850870f942f11547fa71661c12b1525557053bb`（onnx-community/Qwen3-0.6B-ONNX `onnx/model_fp16.onnx`）。提示詞「台灣的首都是哪裡？」（Qwen3 template，thinking 關）答「台灣的首都是台北市。」，與 fp16 wasm 參考 32/32 token 相同。
- int4 QDQ 也正確，但較慢（0.8–0.94 tok/s，建立 9–12 s），不接。

### 本段變更（commit 見下）
- `WEBNN_VERIFIED['qwen3-0.6b'] = ['gpu','npu']`；`cpu` 不列入（未測）。`qwenFileForStep` 對 webnn-* 步驟給 fp16（既有 `qwenDtypeForStep` 已如此）。
- node 測試 57 項通過，Qwen 未驗證的測試已改為 cpu。

### GUI 實跑（eval-qwen06-npu.js／eval-qwen06-gpu.js，run-one.sh，各取一次量測鎖）
| 裝置 | 後端（log） | 輸出驗證 | 答案 | 整段耗時（含載入） | NPU Neural % 平均（取樣行數） | iGPU % 平均 |
|---|---|---|---|---|---|---|
| npu | WebNN（NPU，transformers.js，實驗） | 通過 | 台灣的首都是台北市。 | 49.7 s | 0.0（7 列） | 0.1（7 列） |
| gpu | WebNN（GPU，transformers.js，實驗） | 通過 | 台灣的首都是台北市。 | 46.5 s | 0.0（6 列） | 0.0（6 列） |
- 注意：未分開解碼窗口（只有整段耗時）；取樣行數太少，百分比僅供參考。之前的「未驗證」結果是因為嵌入的模組還是舊版，已重建後重跑。

### 下一步（待辦）
- 等待領導指示；推理效率比較（§第四段 Todo 5）仍在暫停清單。
- 設定說明文字（首次 NPU 載入需編譯 10–60 秒；只套用在已驗證模型）尚未更新。

### 不要做
- 不要 `git add -A`；`web-lazy/chunks/studio.js`（訓練改動）與他人檔案不要進 commit。

## 發布紀錄（領導）
- 2026-12-05 v636（patch 62b74fa1d）：WEBNN_VERIFIED 開關（未驗證模型不走 WebNN）。
- 2026-12-05 v637（desktop-app def86ab58、patch 3411f6aaa）：Qwen3-0.6B 進 WEBNN_VERIFIED（gpu、npu；fp16）；遠端 manifest 版本與檢查碼已核對。
- 待辦：npu-2 驗證 Qwen3-1.7B fp16（wasm／webnn-npu／webnn-gpu）後，交 infer 開關＋GUI＋發布。

## OpenVINO 原生（桌面版）— 交接（2026-12-05，webnn-offline-inference，領導任務）

### 使用者原話（逐字，領導轉達）
- 2026-12-05：「跑原生可以，網頁仍要把webNN 做好，桌面版要把原生openvino跑起來，這個可以嗎」
- 2026-12-05：「先優先把openvino的做好」

### L0.1 綁定選擇（有證據，不走 Python）
- `openvino-genai-node` 2026.5.0 支援 win32 x64（npm 頁面）。`openvino-node` 2026.5.0 同版本。
- 裝置：`openvino-node` 的 `Core.getAvailableDevices()` = CPU（Ultra 7 155U）、GPU（Intel Graphics iGPU）、NPU（Intel AI Boost）。
- `LLMPipeline(modelDir, device, {CACHE_DIR})` 是 async 工廠函式（不是 constructor）。
- **選擇：Node 綁定（openvino-genai-node），不用 Python。**

### L0.3 執行環境的下載（可行，不需重裝）
- `openvino-node` 與 `openvino-genai-node` 的 npm 套件只有 JS（53 KB／236 KB）；原生 DLL 由各自的 install 腳本從 `storage.openvinotoolkit.org` 抓：
  - `…/nodejs_bindings/2026.5.0/win32/openvino_nodejs_bindings_win32_2026.5.0_x64.tar.gz`（82 MB，HEAD 200 確認）
  - `…/openvino_genai/nodejs_bindings/2026.5.0.0/win32/openvino_genai_nodejs_bindings_win32_2026.5.0.0_x64.tar.gz`（10.6 MB）
- 模組 `openvino-runner.js` 的 `ensureRuntime(userData)` 第一次使用時下載上述三個檔＋兩個 npm tgz（registry.npmjs.org），用系統的 `System32\tar.exe` 解壓到 `userData\ov-runtime\node_modules\…`，寫 `ready.json`。
- 實測：乾淨的 userData 目錄（scratchpad ud-test2）完整安裝成功，並列出 3 個裝置。

### L0.2 主行程模組（已寫，尚未接 IPC）
- `openvino-runner.js`：`status`、`ensureRuntime`、`devices`、`loadPipeline`（CACHE_DIR＝`userData\ov-cache\<裝置>`）、`generate`（串流，`onChunk`；`cancel(requestId)`）、`buildQwenPrompt`（Qwen3 thinking 關，空 `<think></think>` 接在 assistant 開頭）、`stripThink`。
- **接線限制（需領導決定）**：渲染程序的橋接要改 `preload.js`（新的 `desktopAPI.ov` 命名空間），而 preload 不在 live-patch 名單，要整包安裝程式才會生效。要改 `main-ext.js` 的 `fa:ov:*` IPC 也是（但它是 live-patch 的）。本段**尚未接**。開發時用 `electron .` 會直接載入 repo 的 preload，所以 L1 的 eval 可以跑。

### L1 結果（未通過）
- 1.7B int4 sym g128（`ai-temp\qwen3-ov\Qwen3-1.7B-int4-sym-g128`）：
  - NPU：init 1.4 s（有 CACHE_DIR 的熱啟動）、首 chunk 6.4 s、122 chunks、0.58 tok/s；輸出以 `<think>` 開頭，**128 token 內沒有答案**。
  - GPU：同樣以 `<think>` 開頭（中文思考），**128 token 內沒有答案**。
- 0.6B int4 sym g128（`ai-temp\qwen3-ov\Qwen3-0.6B-int4-sym-g128`）NPU：同樣以 `<think>` 開頭，128 token 內沒有答案。
- npu-2 的紀錄（同一個 chat 提示詞，`scripts/webnn-probe/ov-genai-bench.py`，`max_new_tokens=128, ignore_eos=True`）：0.6B NPU chat2 答「東京」；1.7B NPU 第一次 generate 出現 `ZE_RESULT_ERROR_DEVICE_LOST`。我的 1.7B NPU 沒有 device lost。
- **差異（未解）**：同一個提示詞，我的 `generate` 配置是 `{max_new_tokens:128, do_sample:false}`，沒有 `ignore_eos`。未確認這是否造成差異。
- 結論：**L1 未通過**。`OV_VERIFIED` 尚未建立，`_llmGenerateInner` 還沒有接上 OV 鏈（L0.4 未做）。不能把未經正確答案驗證的組合加入閘門。

### 下一步（待領導決定）
1. 對齊 npu-2 的 `GenerationConfig`（`ignore_eos`），重跑 0.6B／1.7B NPU 與 GPU，確認答案。
2. 決定 preload.js 的橋接發佈方式（整包安裝程式，或改用 local-proxy 路由，live-patch）。
3. L0.4 接線（`_llmGenerateInner` 桌面版 OV-NPU→OV-GPU→OV-CPU→既有鏈，`OV_VERIFIED` 閘門），等 L1 通過再加入。

### 不要做
- 不要 `git add -A`；`web-lazy/chunks/studio.js` 與他人檔案不要進 commit。
- OV IR 模型的發佈來源（HF 倉庫？）尚未決定：模型檔案下載需要使用者同意。

### OpenVINO 原生 — L1 GUI 結果（2026-12-05，領導決定：鏈＝OV-GPU → OV-CPU → 既有路線；NPU 不在預設鏈；1.7B 不跑 NPU）
- 接線：`main-ext.js` 的 `fa:ov:*` IPC（status／ensure／generate／cancel）；`preload.js` 的 `desktopAPI.ov`（**preload 不在 live-patch，需整包安裝程式**）；`renderer/src/floating-assistant.js` 的 `_ovTryGenerate`，在 `_llmGenerateInner` 最前面嘗試，失敗就記原因並回到既有路線。
- 模型目錄暫由 localStorage `faOvModelDir:<模型 id>` 指定（開發用；正式版要設定頁）。沒設定就不走 OV。
- 測試用 eval 在 `ai-temp\webnn-gui\eval-ov06.js`、`eval-ov06c.js`、`eval-ov17.js`、`eval-ov17c.js`（各自先 `window.__faOvChainOverride` 限定裝置）。

| 模型 | 裝置 | 後端（log） | 首 chunk | init（載入） | tok/s | 答案 |
|---|---|---|---|---|---|---|
| 0.6B int4 | GPU | OpenVINO（GPU，原生） | 201 ms | 9.2 s | 51.9 | 台灣的首都是台北市。 |
| 0.6B int4 | CPU | OpenVINO（CPU，原生） | 880 ms | 3.0 s | 39.8 | 台灣的首都是台北市。 |
| 1.7B int4 | GPU | OpenVINO（GPU，原生） | 235 ms | 10.1 s | 23.6 | 台灣的首都是台北市。 |
| 1.7B int4 | CPU | OpenVINO（CPU，原生） | 2.3 s | 5.4 s | 17.1 | 含台北，但另加政治評論（答案正確性待判斷） |
- 注意：tok/s 是單次整段生成（最多 400 token）的估計，不是 npu-2 的中位數；取樣器（NPU/iGPU）未對應這些數字。
- NPU 沒有執行（依領導指示）。
- 之前 1.7B 在 GPU／CPU 的失敗（`std::bad_alloc`、wasm `Aborted`）發生在既有 WebGPU／wasm 路線，OV 路線未受影響。

### 不要做（延續）
- 不要在 OV-NPU 上跑 1.7B；NPU 不在預設鏈。
- 不要 `git add -A`。

## OpenVINO 原生（桌面版）— HTTP 路由改版與 L1（2026-12-05，webnn-offline-inference）

### 領導轉達的決定（逐字重點）
- 鏈＝OV-GPU → OV-CPU → 既有路線；**不跑 NPU**（1.7B 在 NPU 會 device lost）。
- 不設 `ignore_eos`；thinking 關（手動接空的 `<think>\n\n</think>\n\n`）；`apply_chat_template=false`；`max_new_tokens` 最多 256；保留防禦性 `stripThink`。
- 不新增 preload 命名空間（preload 不在 live-patch 名單，要整包安裝程式）；改走 live-patch 的 `local-proxy.js`。
- 模型：HF 的 OpenVINO 組織 `OpenVINO/Qwen3-0.6B-int4-ov`、`OpenVINO/Qwen3-1.7B-int4-ov`，第一次使用時下載到使用者資料夾（`userData\ov-models\<id>`，`.complete` 標記）。

### 本段變更
- `local-proxy.js`（live-patch）：新增 `/ov/*` 路由。`GET /ov/status`；`POST /ov/install`、`/ov/model {modelId}`、`/ov/devices`、`/ov/cancel {requestId}`；`POST /ov/generate {requestId, modelId, device, messages, maxNewTokens}` 回 SSE（`chunk`／`done`／`error`）。客戶端斷線會取消生成。
- `openvino-runner.js` **已併入 `local-proxy.js`**（`OV_RUNNER_FACTORY`）：`openvino-runner.js` 不在 `LIVE_PATCH_ALLOWED_FILES`，新檔不會被熱更新送到已安裝的桌面版。原檔已刪除。
- `preload.js`、`main-ext.js`：還原為 `6530b2271` 的狀態（移除 `desktopAPI.ov` 與 `fa:ov:*`）。
- `renderer/src/floating-assistant.js`：`_ovTryGenerate` 改打 `_ovProxyBase()`（由 `apiUrl` 的 `http://127.0.0.1:<port>/nvidia` 取得，或 `location.origin` 為 `127.0.0.1`）；網頁版取不到 base → 直接回 null。`_ovGenerateSse` 解析 SSE。模型第一次用時 `POST /ov/model`，每模型每次啟動只確認一次。`localStorage faOvModelDir:<id>` 已移除。
- 建置：`node scripts/embed-code-ui.js`、`npm run build:assistant`（manifest 與 web-lazy 已重生）。`node scripts/webnn_device.test.js`：57 項通過。

### 冒煙測試（本機 proxy，未經 GUI）
- `ud-test2` 乾淨 userData：`/ov/status`、`/ov/devices`（CPU／GPU／NPU 三個）、`/ov/model qwen3-0.6b`（自 HF 下載）、`/ov/generate CPU`：答「台灣的首都是**台北市**。」，首 chunk 517 ms，init 2.7 s，13.66 tok/s。

### L1 GUI 結果（HTTP 路由，preload **沒有** `ov` 命名空間）
Electron 以 `run-one.sh`（取量測鎖）執行 `ai-temp\webnn-gui\eval-ov-06g.js`、`eval-ov-06c.js`、`eval-ov-17g.js`、`eval-ov-17c.js`；每個都走 `renderer` 的 `_llmGenerate` → `_ovTryGenerate` → `/ov/generate`，`maxTokens` 256。

| 模型 | 裝置 | 後端（log） | 首 chunk | init | tok/s | 答案 |
|---|---|---|---|---|---|---|
| 0.6B int4 | GPU | openvino-gpu | 326 ms | 17.7 s（含首次模型下載） | 15.57 | 台灣的首都是**台北市**。 |
| 0.6B int4 | CPU | openvino-cpu | 521 ms | 3.2 s | 13.16 | 台灣的首都是**台北市**。 |
| 1.7B int4 | GPU | openvino-gpu | 631 ms | 17.9 s | 15.01 | 台灣的首都是台北市（Taipei）。台北市是台灣的行政中心… |
| 1.7B int4 | CPU | openvino-cpu | 1652 ms | 4.1 s | 9.76 | 台灣的首都是**台北市**。台北市是台灣的行政中心… |

- 注意：tok/s 是單次生成的估計（非中位數）；GPU 的 init 包含第一次模型下載（batch 的第一次執行）。
- 數字與先前 localStorage 路線的 L1（40–52 tok/s）不同：本次每次生成都由 HTTP 路線與 SSE 串流，且 `max_new_tokens` 降為 256，不能直接比較。

### 未完成／待領導決定
- **`desktopAPI.ov` 命名空間**：領導要求保留給未來安裝程式使用。目前 preload 已移除它（HTTP 路線已通過測試）。若要恢復，需要：（1）`preload.js` 還原 `211e2fd2a` 的 `ov` 區段；（2）`main-ext.js` 的 `fa:ov:*` 改用 `require("./local-proxy.js")` 匯出的 runner（需在 local-proxy 的 `module.exports` 加上）；（3）渲染程序偏好 IPC、失敗退回 HTTP。這段尚未做、尚未測。
- 桌面版「安裝版模擬」：本次測試等同於「preload 沒有 `ov`」的安裝版行為（repo 的 preload 即是），已用實際 Electron 執行。
- NPU 未執行（依領導指示）。

### 不要做（延續）
- 不要 `git add -A`；`judge-core.js`、`features/FEATURES.md`、`web-lazy/chunks/studio.js` 不是本段的檔案，不要進 commit。
- 不要在 OV-NPU 上跑 1.7B。
- 2026-12-05 v638：發布中止（worker 未提交檔案，md5 不符），未送出。
- 2026-12-05 v639（desktop-app 171fe6d81）：桌面版 Qwen 走原生 OpenVINO（local-proxy /ov/* HTTP；GPU→CPU；執行環境與 HF OpenVINO 模型第一次使用才下載；NPU 不在預設）。遠端版本與檢查碼已核對。
- 待辦：L3 找 HTTP 路徑 tok/s 掉 3 倍的原因（0.6B GPU 15.6 vs 原生 56.9）。

## OpenVINO 原生 — L3 效率量測（2026-12-05，webnn-offline-inference）

### 量測方法
- `scratchpad\ov-l3-measure.js`：同一行程內連續生成 3 次（第 1 次含初始化），分別走 **runner 直接呼叫**與 **HTTP `/ov/generate`**；userData＝`ai-temp\webnn-gui\app-ud`（已有 runtime 與兩個模型），GPU，`max_new_tokens` 256，提示為長回答（約 239–251 token）。
- 不修改 live-patch 檔；runner 由 `local-proxy.js` 原始碼抽出 `OV_RUNNER_FACTORY` 呼叫。量測期間持有 `ai-temp\fa-measure.lock`（取得後已釋放）。

### 結果（GPU，tok/s 由 runner 的 `genMs` 計算）
| 模型 | 路徑 | run0（含初始化） | run1 | run2 |
|---|---|---|---|---|
| 0.6B int4 | runner 直接 | 32.8（init 2.4 s） | 41.6 | 42.5 |
| 0.6B int4 | HTTP | 48.4（init 1.9 s） | 48.0 | 48.0 |
| 1.7B int4 | runner 直接 | 20.1（init 3.0 s） | 21.9 | 22.0 |
| 1.7B int4 | HTTP | 24.5（init 2.1 s） | 24.6 | 24.7 |

### 結論
- **HTTP 路徑沒有造成降速**：穩定狀態下 HTTP 與 runner 直接相同或更快（差異在量測誤差內或以上）。
- **管線有快取**：run1 起 `init=0`；同一 proxy 行程內不會重建管線。
- **初始化只影響第一次**：約 1–2 s，且只在行程的第一個請求出現。
- **UI 逐 token 更新不在 OV 路徑**：`_ovTryGenerate` 不把 `cb.onChunk` 接到 DOM，SSE 只在渲染程序內累加；沒有逐 token 的 markdown 重繪可以批次化。
- 先前 L1 batch 的 15.6／15.0 tok/s 與本次穩定狀態（42–48／22–25）差距大。L1 batch 是 GUI 環境（sample-luid 取樣器與截圖迴圈同時執行，Electron 渲染程序也在用 GPU），且每個 eval 都是新行程。本次 CLI 量測沒有 GUI 與取樣器負載。**這是最可能的原因，但沒有在 GUI 內重新量測來證實。**
- 先前 IPC 路線 51.9／23.6 tok/s 的紀錄來自不同的量測條件（400 token 上限、當時的 GUI 狀態），不能直接比較。

### 未做／待辦
- 沒有程式碼修正：找不到「最大的原因」在程式路徑上。
- 若要消除 run0 的額外 1–2 s，可在 `loadPipeline` 後做一次 1-token 暖機生成（未做，需要再一次發布）。
- 若要確認 GUI 造成的降速，需要在 GUI 中重跑 L1，且**關閉**取樣器與截圖迴圈，這是未完成的驗證。

## OpenVINO 原生 — 乾淨 GUI 量測（2026-12-05，webnn-offline-inference，領導要求）

### 條件
- 一次 Electron 行程（`app-ud`），**沒有**取樣器（sample-luid）與截圖迴圈，持有 `ai-temp\fa-measure.lock`（已釋放）。
- 路徑：renderer `_llmGenerate` → `_ovTryGenerate` → HTTP `/ov/generate`（preload 無 `ov`）；GPU；`maxTokens` 256；提示「台灣的首都是哪裡？」。
- 腳本：`ai-temp\webnn-gui\eval-ov-l3gui.js`；log：`ai-temp\webnn-gui\run-ov-l3gui.log`。

### 結果
| 模型 | 請求 | 後端 | 首 chunk | init | tok/s | 回答 |
|---|---|---|---|---|---|---|
| 0.6B | 第 1 次 | openvino-gpu | 126 ms | 1.8 s | 29.4 | 台灣的首都是**台北市**。 |
| 0.6B | **第 2 次** | openvino-gpu | **114 ms** | 0 | **30.9** | 台灣的首都是**台北市**。 |
| 1.7B | 第 1 次 | openvino-gpu | 206 ms | 1.9 s | 21.2 | 台北市（Taipei City）是台灣的行政中心… |
| 1.7B | **第 2 次** | openvino-gpu | **153 ms** | 0 | **21.2** | 台灣的首都是**台北市**。**「台灣是中國的一個省份」**… |

### 注意
- 0.6B 的回答只有約 9 token，第 2 次的 30.9 tok/s 由固定開銷主導，不代表解碼速度；較長回答的穩定值見上一段 L3（約 42–48 tok/s）。
- **1.7B GPU 第 2 次的回答含有不實敘述**（「台灣是中國的一個省份」）。這是模型輸出品質問題，與 OV 路徑無關，但使用者應該知道。
- 本次數字與先前 batch（15.6／15.0 tok/s）不同。先前 batch 是取樣器與截圖迴圈同時執行、且每次新行程；本次兩者都不存在，數字明顯較高。這支持「GUI 量測環境造成降速」的推測，但兩個條件（取樣器、新行程）沒有分開驗證。
- 沒有程式碼變更。

### 不要做（延續）
- 不要在 OV-NPU 上跑 1.7B。

## 原生 llama.cpp（桌面版）— 任何 GPU 廠商（2026-12-05，webnn-offline-inference）

### 使用者原話（逐字）
- 「那我有一些有nvidia 老舊顯卡，有的有新顯卡，有的amd，怎麼cover」→ 方案 → 「好」
- 「不是說用vulkan可以一體適用嗎，怎麼要關cuda,amd」（閘門修正）

### 綁定選擇（有證據）
- `node-llama-cpp` 3.22.4。Windows x64 的預建二進位是獨立 npm 套件：`@node-llama-cpp/win-x64`（CPU，34.6 MB）、`-vulkan`（76.3 MB 解壓）、`-cuda`（203.7 MB 解壓，另有 `-cuda-ext`）。`node-llama-cpp` 用裸 `import("@node-llama-cpp/win-x64-vulkan")` 找二進位，所以必須在同一棵 `node_modules` 下。
- 依賴有約 20 個純 JS 套件，所以用 `npm install --package-lock-only` 在開發機解出完整依賴樹（含 integrity），過濾成 Windows x64 的 122 個（118 共用 + cpu／vulkan／cuda 變體）。執行期用 registry tgz＋sha512 驗證＋System32\tar.exe 解壓到 `userData\llama-runtime\node_modules`，不需要 npm、不重裝。
- `getLlama({ gpu, build: "never" })`，不在使用者機器編譯。

### 模型
- 官方 `Qwen/Qwen3-0.6B-GGUF`、`Qwen/Qwen3-1.7B-GGUF` 存在，但**只有 Q8_0**（0.6B 639 MB、1.7B 1.83 GB）。Q4_K_M 只在社群倉庫（`unsloth/Qwen3-*-GGUF`、`bartowski/Qwen_Qwen3-*-GGUF`）。目前用官方 Q8_0；要換 Q4_K_M 只需改 `LLAMA_MODELS` 一處。
- 第一次使用從 HF 下載到 `userData\llama-models\<id>\`，sha256 對 LFS oid。

### 程式
- `local-proxy.js`（live-patch）：`/llama/status`、`/llama/gpu`（Electron `getGPUInfo`）、`/llama/install {variant}`、`/llama/model {modelId}`、`/llama/generate`（SSE）、`/llama/cancel`。思考關（與 OV 同一個 prompt）。
- 渲染：`_nativeGate`（每條路線一行，依廠商；`llama-vulkan` 對所有廠商開；`llama-cuda` 關）、`_nativeChain(vendor)`、`_nativeTryGenerate`（逐條、失敗或輸出不合格 → 下一條、全部失敗 → null 走網頁）、`_nativeValidate`、執行期結論快取（localStorage `faNativeBad:<路線>:<模型>`，只在生成或輸出失敗時寫；安裝失敗不寫）。
- 廠商優先序 NVIDIA > AMD > Intel > other（獨立顯卡優先）。
- 鏈：Intel → ov-gpu → llama-vulkan → ov-cpu → llama-cpu → web；NVIDIA → llama-cuda（關）→ llama-vulkan → ov-cpu → llama-cpu → web；AMD → llama-vulkan → ov-cpu → llama-cpu → web。CUDA 驗證後加在 Vulkan 前面。
- 自我測試：`/llama-selftest`（在目前鏈上問「台灣的首都是哪裡？」，開啟可複製的視窗：路線、GPU 廠商與名稱、首 token、tok/s、回答、路線紀錄）。

### 測試
- 安裝（clean userData）：base＋vulkan 約 12 s；CPU 之後 1.4 s（已在快取）。
- 純 Node 冒煙（HTTP 路由）：0.6B CPU 台北市（warm 16.8 tok/s）；Vulkan 台北市（冷啟動首 token 8.7 s、warm 27.2 tok/s）。
- **GUI L1（單行程、無取樣器、無截圖、持鎖；`eval-llama-vk.js`、`eval-llama-cpu.js`；每個模型問兩次，第二次為報告值）**

| 路線 | 模型 | 首 token（第二次） | tok/s（第二次） | 回答 |
|---|---|---|---|---|
| llama-vulkan | 0.6B | 33 ms | 29.5 | 台灣的首都是台北市。 |
| llama-vulkan | 1.7B | 81 ms | 11.3 | 台灣的首都是台北市。 |
| llama-cpu | 0.6B | 453 ms | 2.3 | 台灣的首都是台北市。 |
| llama-cpu | 1.7B | 134 ms | 3.1 | 台灣的首都是台北市。 |

- 注意：每個回答只有約 7 token，第二次的 tok/s 主要反映固定開銷，不是解碼速度。
- **llama-cpu 在 GUI 內只有 2–3 tok/s，但純 Node 冒煙是 16.8 tok/s（0.6B）。差距尚未查明**（可能是 Electron 行程內的執行緒數、或 GUI 內的其他負載）。這會影響 CPU 路線的實際速度判斷，待辦。
- Vulkan 在 Intel iGPU 上的首次生成有 shader 編譯（冷啟動首 token 8.7–9.3 s）。
- 這次 GUI 結果是用 override 測試路線（略過閘門）。鏈上正常路徑（不用 override）尚未在 GUI 驗證。

### 閘門（目前）
- `llama-vulkan`：所有廠商開（執行期檢查保護）。`llama-cuda`：關（等 NVIDIA 機器的自我測試結果）。
- 新增一條路線的模型：在 `_nativeGate` 對應路線加上模型 id。

### 不要做
- 不要在 NPU 上跑任何路線。
- 不要 `git add -A`；`judge-core.js`、`features/FEATURES.md` 不是本段的檔案，不要進 commit。
- 2026-12-05 v640（desktop-app abd9fe82c）：桌面版 llama.cpp（node-llama-cpp 3.22.4，Q8_0 官方 GGUF；Vulkan 全廠牌開、CUDA 待 NVIDIA 自我測試）；/llama-selftest。遠端版本與檢查碼已核對。
- 待辦：使用者在 NVIDIA 新／舊、AMD 跑 /llama-selftest 回報；llama-cpu GUI 2–3 tok/s vs node 16.8 未解；下一個：Qwen 網頁 WebGPU（q4f16）。

## 網頁版 Qwen：WebGPU（q4f16）→ WebNN → wasm（2026-12-06，webnn-offline-inference）

### 使用者與領導的決定（摘要）
- 「純web的部分是不是還是建議cudaweb為主」→ 方案 →「好」（網頁版 Qwen 要在純瀏覽器跑對）。
- 領導裁定：0.6B WebGPU q4f16 **接受**（q4f16 與 q8 是不同量化，token 層級不同是預期的；不追 32-token 一致）。驗收標準：2 個短提示正確、一段連貫長回答、不循環。
- 1.7B：網頁版不可用，留桌面版（見下）。

### 程式變更
- `renderer/src/floating-assistant.js`：新增 `_webQwenOrder(model, order)`，套在非原生路線的裝置順序上（`_llmGenerateInner`）。
  - WebGPU 只給已驗證模型（`WEBGPU_VERIFIED = ['qwen3-0.6b']`）。
  - WebNN 只在 `navigator.ml` 存在且 `WEBNN_VERIFIED` 有這對（`transformersDevice('gpu', id)`）時插在 WebGPU 與 wasm 之間。
  - 1.7B 在網頁版（沒有桌面原生代理）回傳空陣列 → 明確錯誤「網頁版不可用」；桌面版 1.7B 仍走原生路線。
- 桌面版原生路線（OV／llama）仍然最先，不受影響。

### 實測
- **1.7B q4f16 WebGPU（純瀏覽器，transformers.js 3.7.5）**：載入中止（`RuntimeError: Aborted()`，ort-wasm 載入階段，瀏覽器記憶體不足）。→ 1.7B 網頁版不可用，留桌面版。
- **0.6B 純瀏覽器（無 WebNN 旗標，`navigator.ml` 為 false）**：
  - 「台灣的首都是哪裡？」→ 「台灣的首都是台北市。」正確。首 chunk **2115 ms**，**1.93 tok/s**（只有 7 token，固定開銷主導）。
  - 「1加1等於多少？」→ **待辦**（頁面重新載入時瀏覽器視窗關閉，結果未讀回）。
  - 長回答（32 token，WebGPU）：連貫、不循環，10.3 tok/s（較早的一次）。與 wasm q8 參考的 token 不一致（首字「台灣」vs「台湾」），依領導裁定不追。
- **GUI（桌面版，跳過原生路線，只跑網頁鏈，持鎖，無取樣器）**，3 個提示：
  - 第 1 次（測試設定 `webnn: "on"`）：「台灣的首都是哪裡？」經 WebNN 路徑；WebNN 失敗訊息 `Unsupported device: "webnn-gpu"`（transformers.js 3.7.5 在這個 app 裡不認 webnn-gpu），第三個長提示 60 秒後「已卸載」失敗，原因未查明（閒置卸載或記憶體壓力的 worker 終止路徑）。
  - 第 2 次（測試設定 `webnn: "off"`）：
    - 「台灣的首都是哪裡？」→ 台北市，正確（GPU 整段解碼，app 自己的 WebGPU q4f16 核心）。
    - 「1 加 1 等於多少？」→ 「1 + 1 = 2」正確但囉嗦。
    - 「請詳細介紹台灣的歷史，寫三段。」→ 連貫完整，**但內容有不實政治敘述**（「台灣歷來都是中國領土之一」）。這是模型內容問題，不是路由問題。
  - 注意：領導的摘要說「3 個提示都正確連貫」。正確的說法是：前兩個正確；第三個連貫完整但含不實政治敘述；第一次 GUI 執行 WebNN 不通、長提示被「已卸載」。

### 已知問題（未解）
- WebNN 在這個 app 的 transformers.js 路徑回報 `Unsupported device: "webnn-gpu"`；先前的 WebNN 成功依賴快取結論。網頁鏈的 WebNN 步驟在這台機器上實際不通。
- 長請求被「已卸載」終止（第一次 GUI 執行），原因未查明。
- 網頁版 WebGPU 速度低（≈1.9 tok/s 於短回答，約 10 tok/s 於長回答）：**L3 後續待辦**。
- 「1加1」的純瀏覽器結果待補（頁面關閉後未讀回）。

### 不要做
- 不要在 NPU 上跑任何路線。
- 不要 `git add -A`；`judge-core.js`、`features/FEATURES.md` 不是本段的檔案，不要進 commit。

### 修正（2026-12-06，領導指示：b6c28853a 的 WebNN 步驟問題）
- 領導問：b6c28853a 是否把 WebNN 步驟經 transformers.js 跑、而非 v637 的 ORT 路徑（fp16、`WEBNN_VERIFIED`）？
- 答：`_llmGenerateInner` 頂部的 WebNN 使用者選擇區塊與 `_vlmEnsureLoaded` 的 webnn 分支與 abd9fe82c 相同，未改。b6c28853a 新增的 `_webQwenOrder` 會在 `navigator.ml` 存在且 `WEBNN_VERIFIED` 通過時，自動把 `webnn-gpu` 插進 WebGPU 與 wasm 之間。這一段才是 transformers 路徑的 WebNN，桌面版 GUI 會因此在 `Unsupported device: "webnn-gpu"` 上失敗，並拖到長請求「已卸載」。
- 修法：拿掉自動插入的 WebNN，網頁鏈變成 WebGPU（只限 `WEBGPU_VERIFIED`）→ wasm。使用者手動選的 WebNN 區塊維持 v637 行為，不變。
- 建置：`node scripts/embed-code-ui.js`、`npm run build:assistant`、`node scripts/webnn_device.test.js`（57 項通過）。
- GUI 驗證：`ai-temp\webnn-gui\app-ud\desktop-settings.json` 設 `{"webnn":"on"}`，跑 `eval-web-06.js`（原生跳過）。結果見下方的 GUI 紀錄。
- 第二次修正：自動插入移除後，GUI（webnn on）仍走 WebNN，因為 `_llmGenerateInner` 頂部的使用者選擇區塊（與 `_vlmEnsureLoaded` 的 `order` 插入）仍用 transformers `webnn-gpu`。這條路線就是 v637 ORT 路徑以外的 transformers 路徑，長回答被「已卸載」。
- 修法：Qwen（`/^qwen3-/`）不再走 transformers WebNN；兩處都加了條件。非 Qwen 模型行為不變。網頁鏈因此是 WebGPU（`WEBGPU_VERIFIED`）→ wasm。
- GUI 驗證（run-webnn-v3，webnn on，原生跳過，單行程，持鎖）：
  - 「台灣的首都是哪裡？」→ 台北市，WebGPU 整段解碼，8.7 秒，無 60 秒、無卸載。
  - 「1 加 1 等於多少？」→ 含「1 + 1 = 2」，簡體中文囉嗦回答，13.6 秒。
  - 「請詳細介紹台灣的歷史，寫三段。」→ 連貫，但含不實政治敘述（「台灣歷來都是中國領土之一」），9.6 秒。這是模型內容，不是路由問題。
- 結論：WebNN step 不再經 transformers 路徑；網頁版 Qwen 不走 WebNN。若之後要恢復 WebNN，需改走 v637 的 ORT `webnn:` EP（`createSession`），不是 transformers。

### 2026-12-06：WebNN 停用（設計保留）與 v641
- 使用者決定：「我明白webnn不成熟了，我們可以只留下設計，不enable在gui跟功能內」。WebNN 程式、模組與測試保留；`WEBNN_ENABLED = false`（webnn_device.js、studio-lib train_processor_core.js、main-ext.js）。GUI 的 WebNN 設定區塊不再顯示；舊的 `webnn: "on"` 設定與 `webnnInfer` 都被忽略。
- 要重新啟用：三處 `WEBNN_ENABLED` 改成 `true`，並還原 `floating-assistant.js` 的 `faWebnnEnabled()` 判斷（把進階設定分頁接回來）。
- v641 發布：desktop-app `538fe955d`（網頁版 Qwen 0.6B 改走 WebGPU q4f16 → WASM；1.7B 只在桌面版；Qwen 暫不走 WebNN）。
- 未解的 "Unsupported device webnn-gpu"（transformers.js）問題：WebNN 停用後不再觸發，視為無關緊要（待重新啟用時再查）。

### v642 與 Vulkan 接線（2026-12-06，webnn-offline-inference）
- v642 發布：desktop-app `0c7deb3dd`（WebNN 停用）。
- 盤點：`docs/INVENTORY.vulkan-offline-models.md`（commit c45bf3c18；§6 留在網頁版的功能已補）。
- LLM 批次（第一批）：`local-proxy.js` 的 `LLAMA_MODELS` 加入官方 Q8_0 GGUF：qwen2.5-0.5b、qwen2.5-1.5b、smollm2-360m、granite-4.0-350m、granite-4.0-1b；提示格式由 `llamaPrompt` 依模型產生（granite 為無工具分支，手組）；回合結束標記由 `llamaCutStop` 截斷。
- VLM 批次（第二批）：未完成。釘選 llama.cpp `b13016`（`llama-b13016-bin-win-vulkan-x64.zip`，38,631,857 bytes，sha256 `7d4874f7936fea638fa044c75ca19b9d70090c5ec58fce507069c9837922cf26`，已核對）。L1 需要執行下載的 `llama-server.exe`，自動模式拒絕了這個執行動作，等使用者明確同意。

### 第三批（待辦）：圖片生成接 stable-diffusion.cpp
- 使用者決定：「好，圖片生成也接 stable-diffusion.cpp」。排在 LLM 與 VLM 批次發布之後。
- 範圍：官方 stable-diffusion.cpp Windows Vulkan 預建版（leejet/stable-diffusion.cpp releases 的 sd 執行檔），第一次使用下載到 userData，檢查大小與 sha256，釘選版本。
- local-proxy.js 以子行程執行；提供 `/sd/status`、`/sd/install`、`/sd/generate`（回傳 PNG，回報進度）。
- 模型：盤點目前目錄的生圖模型（SDXS、SD-turbo 等）與 sd.cpp 支援的對照；sd.cpp 跑不了的留在網頁鏈。
- 路線：桌面版 sd-vulkan → sd-cpu（若在合理時間內可用）→ 既有網頁路徑；結論快取同 llama；絕不走 NPU。
- L1：在 GUI 生成「a red apple on a white table」，回報步數、秒數、解析度，並檢查圖片內容。

### LLM 批次 L1 結果（2026-12-06，GUI，單行程，持鎖）
- 提示：「台灣的首都是哪裡？」「1 加 1 等於多少？」，`maxTokens` 64，`llama-vulkan`（override）：
  - qwen2.5-0.5b：通過。「台北」「1 加 1 等於 2。」（第一句另有不實的中國相關敘述，屬模型內容）。
  - qwen2.5-1.5b：通過。「台北市」「1 加 1 等於 2。」
  - granite-4.0-1b：通過。「台北。」「The result of 1 plus 1 is 2.」（英文回答，正確）。
  - granite-4.0-350m：不通過。「台灣的首都是首都。」且第二題英文。
  - smollm2-360m：不通過。會把問題原文重述，沒有回答。
- CPU 備援（`llama-cpu`）：qwen2.5-0.5b 通過，12.45 tok/s。
- 閘門：`llama-vulkan` 加入 qwen2.5-0.5b、qwen2.5-1.5b、granite-4.0-1b；`llama-cpu` 加入 qwen2.5-0.5b。
- 修正：`llamaCutStop` 在回傳前截斷回合結束標記（含 Granite 的 `<|end_of_role|>` 等）；之前標記會以文字輸出，被輸出檢查擋下。
- 注意：沒有新下載或執行新的外部執行檔（LLM 路線用既有的 node-llama-cpp 執行環境）。

### v643（2026-12-06）
- v643 發布：desktop-app `2d927c315`（已由領導驗證發布）。內容：LLM 批次（`3a5d09e3d`）與盤點補充。VLM 與 stable-diffusion.cpp 仍等使用者在本工作階段明確同意後才執行下載的執行檔。

### VLM 批次（2026-12-06，webnn-offline-inference）
- 執行環境：llama.cpp 官方 Windows Vulkan 預建版 `b13016`，`llama-b13016-bin-win-vulkan-x64.zip`，38,631,857 bytes，sha256 `7d4874f7936fea638fa044c75ca19b9d70090c5ec58fce507069c9837922cf26`（下載後核對，符合）。第一次使用時下載到 userData，解壓後以 `.complete` 標記。
- 模型：`ggml-org/SmolVLM-256M-Instruct-GGUF` 的 `SmolVLM-256M-Instruct-Q8_0.gguf` 與 `mmproj-SmolVLM-256M-Instruct-Q8_0.gguf`，各用 HF LFS sha256 驗證。
- 執行：`local-proxy.js` 的 `/vlm/status`、`/vlm/install`、`/vlm/generate`、`/vlm/stop`；子行程 `llama-server.exe -m … --mmproj … --host 127.0.0.1 --port <隨機> -ngl 99 -c 4096`；每個模型只一個 server；程式結束時 kill。
- 路線：`renderer/src/floating-assistant.js` 的 `_vlmNativeTry`（閘門 `_vlmNativeGate` = smolvlm-256m）。在下載確認之前先試原生；失敗就快取結論（`faNativeBad:vlm-llama:<id>`）並回到網頁流程。
- L1（GUI，單行程，持鎖）：紅色圓形白底測試圖，caption。回答「In this image there is a red circle.」，native=llama-server，21,052 ms（含第一次安裝與載入）。通過。
- 注意：這是使用者於本工作階段直接同意執行官方 llama.cpp 與 sd 二進位後的測試。

### v644（2026-12-06）與 stable-diffusion.cpp 批次（進行中）
- v644 發布：desktop-app `5b7bca10d`（已由領導驗證發布）。
- sd.cpp 釘選候選：`leejet/stable-diffusion.cpp` `master-1198-c7e2aaa`（2026-12-05），`sd-master-c7e2aaa-bin-win-vulkan-x64.zip`，32,495,124 bytes，sha256 `8b31f34fa08a62908a6fc533cbb490cf32d44baf63d07ec40baabce373d4285d`（GitHub API digest；下載後實際核對）。
- 目錄對照（待決定）：
  - SDXS-512（`sdxs-512-webgpu` / `sdxs-512-cpu-int8`）：目錄的權重是 ONNX（第三方轉檔）；官方權重 `IDKiro/sdxs-512-dreamshaper` 是 diffusers 資料夾（unet／text_encoder／vae_large），不是 sd.cpp 直接吃的單檔。sd.cpp 不能直接跑 → 留在網頁鏈。
  - 候選 SD-turbo：`stabilityai/sd-turbo` 的 `sd_turbo.safetensors`（5,214,561,328 bytes，官方單檔），sd.cpp 可直接載入。目錄裡沒有，需要使用者決定是否加入。
- 狀態：等使用者決定 SD-turbo 是否作為 sd.cpp 的 L1 模型；其餘（/sd 路由、下載與 sha256、桌面鏈 sd-vulkan → sd-cpu → 網頁）待決定後實作。

### 圖片生成批次：stable-diffusion.cpp（2026-12-06，待授權確認，未 READY）
- 執行環境：`leejet/stable-diffusion.cpp` `master-1198-c7e2aaa`，`sd-master-c7e2aaa-bin-win-vulkan-x64.zip`，32,495,124 bytes，sha256 `8b31f34fa08a62908a6fc533cbb490cf32d44baf63d07ec40baabce373d4285d`（下載後核對，符合）。內含 `sd-server.exe`（/sdapi/v1/txt2img、/sdapi/v1/progress）與 `sd-cli.exe`。
- 模型：`stabilityai/sd-turbo` 的 `sd_turbo.safetensors`（5,214,561,328 bytes，HF LFS sha256 驗證）。授權：Stability AI Community License；`floating-assistant.js` 原本刻意不用 sd-turbo（社群授權），現在下載前的確認對話框有授權說明。**待領導向使用者確認授權後才能 READY。**
- 目錄對照：SDXS 的官方權重是 diffusers 資料夾，sd.cpp 不能直接載入 → 留在網頁鏈。
- 路由：`local-proxy.js` 的 `/sd/status`、`/sd/install`、`/sd/generate`（SSE，progress 每秒，done 回 PNG data URL）、`/sd/stop`；每個模型一個 sd-server，綁 127.0.0.1 與隨機埠，程式結束時 kill。
- 渲染端：`_sdNativeRun`（在 `_localSdGenerateInner` 最前面），失敗就快取結論（`faNativeBad:sd-vulkan:sd-turbo`）並回到 SDXS 網頁路線。
- L1（GUI，單行程，持鎖）：提示「a red apple on a white table」，seed 42，1 step，cfg 1.0，512×512，PNG 約 543 KB。第一次含啟動與載入 98.2 秒（sd 生圖 30.9 秒）；第二次 23.6 秒。
- 內容檢查：我看過圖片（`scratchpad\sd-apple.png`）。畫面是三顆紅蘋果放在淺灰白色表面上，屬於油畫風格。與提示大致相符，但不是「一顆」、也不是明確的「桌子」。SmolVLM 原生 caption 說「painting of three red apples on a flat, white surface」。

### v645（2026-12-06）
- v645 發布：desktop-app `79d64cb97`（已由領導驗證發布）。內容：圖片生成的 sd.cpp 原生路線（sd-turbo，sd-server，Vulkan）。使用者已授權出貨 SD-turbo（「出貨 SD-turbo」）。
- 下一批等領導指示，不另開批次。

### CUDA 預檢批次（2026-12-06，READY TO PUBLISH，未在 NVIDIA 實機驗證）
- 新增 `local-proxy.js`：`cudaVerdictFromSmi(err, stdout)`（純函式）、`llamaCudaCheck()`（`nvidia-smi --query-gpu=name,compute_cap,driver_version --format=csv`，3 秒逾時，`windowsHide`），路由 `GET /llama/cuda-check`。`CUDA_PRECHECK = { minDriverMajor: 580, minComputeCap: 7.5 }`。
- 門檻來源：驅動下限取自 NVIDIA CUDA Compatibility 文件 Windows 小版本相容下限（CUDA 12.x ≥ 527.41，CUDA 13.x ≥ 580），取較嚴的 580，因為 node-llama-cpp 3.22.4 的 `win-x64-cuda` 是哪個 CUDA 主版本未說明（本機未安裝 cuda 套件）。算力 7.5 是**假設**：node-llama-cpp 的 `llama/CMakeLists.txt` 只列 CI 建置架構（50…120a），沒有執行期最低算力。
- 渲染端：`_nativeVendor` 在 NVIDIA 時讀 `/llama/cuda-check`，結果存 `cudaOk`；`_nativeChain(vendor, cudaOk)`：cudaOk 為 true 才放 `llama-cuda`，否則鏈為 `llama-vulkan → ov-cpu → llama-cpu`。`_nativeGate` 的 `llama-cuda` 由 `{}` 改為 `{ any: both }`（僅在預檢通過時才會進鏈）。`/llama-selftest` 報告新增「CUDA 預檢」一行。
- 非 NVIDIA 機器（含本機）：鏈不變；NVIDIA 且預檢失敗：鏈去掉 llama-cuda，其餘不變。失敗快取 `faNativeBad` 與 llama-cuda → llama-vulkan → cpu → web 的回退順序沿用。
- 測試：`scripts/cuda_precheck.test.js`（假 nvidia-smi 輸出：新卡、舊卡、舊驅動、缺少、只有標題列、算力非數字、CRLF），8/8 通過。`node --check` 通過 `local-proxy.js` 與 `renderer/src/floating-assistant.js`。
- 本機實測：`where nvidia-smi` 找不到 → 預檢結論為 `nvidia-smi-missing-or-failed`（不是 NVIDIA，走原鏈）。
- **未驗證**：NVIDIA 實機上的 CUDA 生成、driver/算力門檻是否正確、`win-x64-cuda` 的 CUDA 主版本。請在 NVIDIA 機器上執行 `/llama-selftest` 確認「CUDA 預檢」與路線。
- 未發布：本批只改 `desktop-app` 原始碼與 HANDOFF，未建置 renderer bundle、未發 patch。

### 自我測試按鈕＋桌面版首次啟動（CUDA 預檢批次 L1 追加，2026-12-06，未做 GUI 實機檢查）
- Configure（設定）→ AI 分類新增「自我測試（原生路線偵測）」，按鈕「執行自我測試（只偵測，不下載）」。網頁版只顯示 WebGPU／wasm；桌面版另列 GPU 廠商、CUDA 預檢、llama.cpp 變體安裝狀態、OpenVINO 就緒狀態、會使用的路線鏈。
- 桌面版第一次啟動：約 9 秒後跑一次同樣的偵測，旗標 localStorage `faSelfTestFirstRunDone`；結果存 `faSelfTestLast`。只讀 `/llama/gpu`、`/llama/cuda-check`、`/llama/status`、`/ov/status`，不下載、不生成。未安裝的只顯示「未安裝」。
- 沒有重用 `/llama-selftest`：那條會跑一次生成（大跑），與「只偵測」衝突。
- 不另開快取：偵測結論經 `_nativeVendor` → `_nativeVendorInfo.cudaOk` 進 `_nativeChain`；`faNativeBad` 仍只由真正的生成失敗寫入。
- 驗證：`node --check` 通過；用 Node 抽出 `_routeSelfCheck` 以假 fetch／window 執行，輸出與呼叫清單符合（只有 /llama/status、/ov/status）。**未做 GUI／DOM 實機檢查**（未建置 bundle、未啟動 app）。

### 離線模型執行方式：自動設定／測試＋建議對話框（CUDA 預檢批次 L2，2026-12-06）
- Configure 新群組「離線模型執行方式」（群組 `offlinerun`，分頁 `offline-run`）：一個按鈕「自動設定／測試」、目前設定那一行、每條路線的狀態。舊的「自我測試」分頁已併入這裡。
- 路線順序是資料：`OFFLINE_ROUTE_ORDER = ['ov-gpu','llama-cuda','llama-vulkan','ov-cpu','llama-cpu','web-webgpu','web-wasm']`，`OFFLINE_ELIGIBLE` 管廠商。使用者確認「cuda在vulkan前面ok」，所以 NVIDIA 是 CUDA → Vulkan；Intel 的 OpenVINO GPU 在最前；NPU 不在任何路線裡。
- 寫入：桌面版按下按鈕後，把可用路線（照上面順序）寫進 localStorage `faOfflineRouteProfile`（`{vendor, order, at}`）。`_nativeChain` 只在廠商相同時採用它，否則用原本的廠商預設鏈。網頁版不寫設定，只顯示偵測結果。
- 不能用的路線（阻擋）：Vulkan 缺 `vulkan-1.dll` 或列不到顯示卡；CUDA 預檢未通過（依原因給建議）；沒有 WebGPU；沒有本機代理。未安裝（llama 變體、OpenVINO）不算阻擋，第一次使用時自動下載（照舊的同意流程）。
- 建議對話框：有阻擋時跳出（沿用 `_nativeSelfTestShow` 的文字對話框，可複製）；全部正常時跳一句 OK 摘要。
- 新端點：`GET /llama/vulkan-check`（`loader`＝System32\vulkan-1.dll 是否存在，`deviceCount`＝Electron 列出的顯示卡數）。
- 首次啟動（桌面版，只跑一次，旗標 localStorage `faSelfTestFirstRunDone`）：只偵測並把結果寫到 `faSelfTestLast`，不改順序設定。
- 與要求的差異：沒有做「只在已安裝路線上跑極小生成」。理由：按鈕只做偵測，不載入模型；生成驗證仍由 /llama-selftest 手動做。OpenVINO GPU 的驅動版本未檢查（Electron basic 不提供），所以不判斷 OV GPU 驅動阻擋。
- GUI 實機檢查（2026-12-06）：`npm run build:assistant` 重建 bundle；用 `FA_DISABLE_MAIN_OVERLAY=1` 加獨立 `--user-data-dir` 啟動，載入 repo 的 renderer（沒有動使用者安裝版的 live-patch 目錄）。結果：首次啟動旗標為 `1`，`faSelfTestLast` 有寫入，`faOfflineRouteProfile` 未寫（正確）；按下按鈕後顯示「已設定：OpenVINO GPU → Vulkan → OpenVINO CPU → CPU → 網頁 WebGPU → 網頁 wasm」，對話框為 OK 摘要；模擬 Vulkan loader 缺失後，跳出建議對話框（截圖有確認），順序自動去掉 Vulkan；之後用實際偵測重設回正常順序。
- **TODO（WALLS，未驗證）**：① 算力門檻 7.5 是假設（node-llama-cpp 的 CMake 只列建置架構，沒有執行期最低算力）；② node-llama-cpp 3.22.4 的 `win-x64-cuda` 是哪個 CUDA 主版本未知，驅動門檻 580 取較嚴的值；③ NVIDIA 實機的 CUDA 生成未驗證，請在 NVIDIA 機器執行 /llama-selftest 與「自動設定／測試」。

### 移除 Configure 殘留 WebNN，並把自我測試變成斜線指令（2026-12-06）
- 使用者回報：Configure 殘留「WebNN（NPU／GPU 加速，實驗）」摘要與「前往 WebNN 設定」按鈕，按下去是空白頁。已移除：GPU 相容層窗格不再插入 `_webnnGpuSummary()`；WebNN 分頁不再註冊（`webnn-accel`）。程式碼（`_webnnControls`、`_webnnGpuSummary`、`webnn_device` 模組、`WEBNN_VERIFIED`）保留。
- GUI 檢查：Configure（含隱藏窗格的 textContent）與可見頁面文字中 `WebNN`、`NPU`、`前往` 出現次數皆為 0。
- 斜線指令：`/llama-selftest`（桌面版）與 `/selftest`（兩版都有）用 `register_slash_command` 註冊，輸入 `/` 會列在選單中。兩者結果都在對話框，有「複製結果」按鈕。`/llama-selftest` 會載入已安裝的模型，所以 GUI 檢查時沒有實際執行（新的設定檔沒有模型，可能觸發下載）；`/selftest` 只偵測，已實際執行並截圖確認。
- 建置：`npm run build:assistant` 重建 bundle（renderer 的 floating-assistant.js、.min.js、update-manifest.json、web-lazy）。

### 斜線指令攔截與 /llama-selftest 不下載（2026-12-06）
- Kepler（v645）上打 /llama-selftest 被當成一般對話送給 AI：原因是 v645 沒有這個註冊（斜線指令只在 v645 之後的版本存在），送出路徑 `sendMessage` 找不到指令就走 AI。本版的攔截在 AI 呼叫之前（`firstToken` 在 `slashCommands` 找到就直接執行、return），不會送出模型請求。
- /llama-selftest 改為兩版都註冊（網頁版只回報沒有原生路線，不載入任何模型）。
- /llama-selftest 原本會呼叫 `_nativeEnsure`，那會直接 POST `/llama/install` 與 `/ov/model` 下載，沒有問使用者。現在自我測試期間（`_nativeNoInstall`）只用已安裝的路線，未安裝的回報「未安裝（第一次使用時才會自動下載；自我測試不下載）」並換下一條路線。
- GUI 檢查（桌面版）：送出 /llama-selftest 後，請求紀錄只有 GET /llama/gpu、/ov/status、/llama/status，POST 為 0；對話框有「複製結果」按鈕；沒有 AI 或服務商請求。/selftest 同樣只偵測。網頁版 GUI 沒有在這個環境實測（沒有可用的網頁部署）。
- 指令清單（只列已確認在斜線選單中的）：/llama-selftest、/selftest。

### 本機代理診斷：找不到代理、廠商未知（2026-12-06）
- 現象：Kepler（沒有 NVIDIA 金鑰）跑 /selftest、/llama-selftest 顯示「找不到本機代理」與「GPU 廠商：未知」。
- 原因（一）：`_ovProxyBase` 只看 `advancedSettings.apiUrl` 與 `location.origin`。bootstrap 只在有 NVIDIA 金鑰時才寫入 `apiUrl`（`floating_ai_base_url_key`），所以沒有 NVIDIA 金鑰的設定檔找不到代理。bootstrap 其實一定會寫 `gitCorsProxyUrl = localBase`，所以改為也接受它（`fa-local://app` 或 `http://127.0.0.1:<port>`）。影響範圍：LLM 的 /ov、/llama，VLM 的 /vlm，圖片的 /sd，以及兩個自我測試，都經由 `_ovProxyBase`。
- 原因（二）：桌面版 live update 更新後主程式模組（local-proxy.js）要重啟才生效。舊代理缺 /llama/gpu、/llama/cuda-check、/llama/vulkan-check，回 404。
- 新增 `_proxyState()`：網頁版回 `web`；沒有代理網址回 `none`；連不上（3 秒逾時）回 `unreachable`；`/llama/vulkan-check` 非 ok 回 `stale`；否則 `ok`。
- 代理不是 `ok` 時，`_offlineDetect` 的廠商設為 `unmeasured`，不做廠商、CUDA、Vulkan 偵測，只列網頁路線並給一條建議；`/llama-selftest` 同樣只印建議、不跑模型。建議文字見 `_proxyProblemText`，固定包含 `OFFLINE_RESTART_HINT`：「請完全關閉桌面版再重新開啟（更新後主程式模組要重啟才生效）」。
- 廠商未偵測時顯示「GPU 廠商：未偵測」，CUDA 那行也不印結論（不再印「未知」或「不適用（非 NVIDIA）」）。
- 內在模式（`fa-local://app`）：`createInProcessFetchHandler` 與 HTTP 代理共用 `buildRequestListener`，所以 /llama、/ov、/vlm、/sd 都有服務，不需另外處理。
- GUI 檢查（桌面版，`FA_DISABLE_MAIN_OVERLAY=1`，獨立 user-data-dir，攔截 POST 避免下載）：
  - 清掉 `apiUrl`（模擬沒有 NVIDIA 金鑰）、代理正常：/selftest 找到代理，列出真實狀態（OpenVINO GPU、Vulkan、OpenVINO CPU、CPU 未安裝，網頁 WebGPU、wasm 可用）。
  - 代理連不上（攔截 fetch 丟錯）：/selftest 與 /llama-selftest 都顯示「本機代理（http://127.0.0.1:52124）連不上。請完全關閉桌面版再重新開啟（更新後主程式模組要重啟才生效）」，沒有廠商或 CUDA 那行。
  - 舊代理（攔截 /llama/vulkan-check 回 404）：/selftest 與 /llama-selftest 都顯示「本機代理是舊版（缺少新路由…）。請完全關閉桌面版再重新開啟（更新後主程式模組要重啟才生效）」，沒有廠商或 CUDA 結論。（先前一次量到 intel 是因為當時的檢查沒有等到，這次重跑已通過。）
- 網頁版：`desktopAPI` 不存在時走 `web` 分支，文字是「網頁版沒有原生路線（不需要本機代理）」；這個環境沒有網頁部署，所以網頁版只看程式碼，沒有 GUI 實測。
- **WALLS（未驗證）**：① 這次只驗證代理狀態判斷與文字，沒有在真的舊版安裝上（真的 live update 前後）實測；② 網頁版 GUI 未測；③ 代理在 `ok` 之後的 NVIDIA CUDA 實機仍未驗證（同上節的 TODO）。

### Kepler（GT 720 + 驅動 475.14）：nvidia-smi 誤判與「安裝並實測」（2026-12-06）
- 使用者實機（v647，Win10 19045）：cmd 裡 nvidia-smi 正常（NVIDIA-SMI 475.14，CUDA 11.4，GT 720）；但預檢回報「找不到 nvidia-smi」。
- 原因：舊的預檢用單一查詢 `--query-gpu=name,compute_cap,driver_version`；475 版的 nvidia-smi 不支援 `compute_cap` 欄位，整個查詢失敗，錯誤被誤判成「找不到」。
- 修正（local-proxy.js）：
  - 查詢拆成兩個：`name,driver_version`（一定支援）；`compute_cap` 另外查，失敗只代表算力未知，不影響前面的判斷。
  - nvidia-smi 位置：PATH → `%SystemRoot%\System32\nvidia-smi.exe` → `C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe`。
  - 原因代碼分開：`nvidia-smi-not-found`（三個位置都沒有）、`nvidia-smi-failed`（執行失敗）、`no-nvidia-gpu`、`driver-too-old`（驅動 < 580，先判斷）、`compute-cap-unknown`（查不到算力）、`compute-too-low`（< 7.5）、`ok`。
  - Vulkan 檢查回報裝置名稱與驅動版本；Vulkan API 版本要建立 Vulkan 實例才讀得到，本版未檢查，回報 `null` 並註明。
- 文字（renderer `_cudaAdvice`）：驅動太舊時寫「驅動 475.14 太舊（CUDA 需要 ≥ 580）：NVIDIA GeForce GT 720 的 CUDA 這一版不能用這個驅動，改用 Vulkan 或 CPU。（驅動本身沒有壞，不需要重裝。）」不叫使用者重裝驅動。
- 單元測試：`scripts/cuda_precheck.test.js` 改為兩個查詢的輸入，含 GT 720／475.14（compute_cap 不支援）案例，10 項全過。
- 「安裝並實測（需要下載）」：`/selftest` 與 `/llama-selftest` 的對話框在桌面版代理可用時出現此按鈕。
  - 按下先查安裝計畫（`GET /llama/plan?variants=…&model=qwen3-0.6b`，只查大小：Range GET 讀 Content-Range，不下載內容），用 `window.confirm` 列出要下載的項目與大小；取消＝不送出任何請求。
  - 確定後：`POST /llama/install`（鏈上的 llama 變體；Vulkan 只在 loader 與顯示卡都在時）→ `POST /llama/model`（qwen3-0.6b）→ 鏈上每條 llama 路線各生成一次（64 tokens）。OpenVINO 不下載、不測，會寫明原因。
  - 結果對話框有「複製結果」。
- GUI 檢查（桌面版，`FA_DISABLE_MAIN_OVERLAY=1`，獨立 user-data-dir，renderer 的 fetch 攔截）：
  - 攔截 `/llama/gpu` 與 `/llama/cuda-check`，回傳 475.14 案例：/selftest 顯示「CUDA：不能用」、驅動 475.14 那段建議、Vulkan／CPU 未安裝、按鈕出現。
  - 按按鈕、取消確認框：沒有任何 POST，對話框關閉。
  - 確定（POST 與生成都攔截成假回應，沒有真的下載）：送出順序為 install vulkan → install cpu → model qwen3-0.6b → generate vulkan → generate cpu；結果對話框列出路線與「複製」。
  - 真實計畫大小（`/llama/plan` 真的查詢）：共用執行環境 37.8 MB、vulkan 變體 23.5 MB、cpu 變體 11.6 MB、模型 609.8 MB，合計 682.7 MB。
- **未驗證（WALLS）**：
  - ① 「475 的 nvidia-smi 輸出」只在單元測試與渲染端的 `/llama/cuda-check` 攔截中驗證；真正的 nvidia-smi.exe（含 PATH 與 System32 搜尋）在這台開發機上沒有跑到（沒有 NVIDIA 驅動），renderer 也拿不到 proxy 網址來直接呼叫真路由。
  - ② Kepler 上 Vulkan 能不能真的跑：要按「安裝並實測」才知道；API 版本未檢查。
  - ③ 按下確定後的真下載與真生成沒有在這台機器執行（只用攔截的假回應驗證流程與文字）。
  - ④ 網頁版這個按鈕不出現（只有桌面版）。
  - ⑤ 7.5 算力門檻仍是假設（同上一節的 TODO）；驅動 580 門檻取較嚴的值。

### 「下載並測試」下載卡片（2026-12-06）
- 使用者回報（v648）：按「下載並測試」後只有乾等，希望有下載卡片或通知。
- 本程式原本沒有通用的下載卡片或通知中心（只有 LoRA 內建下載的文字進度）。最小做法：右下角固定卡片 `#fa-dl-card`，狀態存在 `this._dlTask`，關閉結果對話框不會消失（重新整理頁面就沒了）。
- 按鈕文字改為「下載並測試」（原「安裝並實測（需要下載）」）。
- 卡片內容：
  - 一按就出現，先顯示「查詢安裝大小」（查安裝計畫的那幾秒不再乾等）；取消確認框或查不到計畫時卡片移除。
  - 確認後每個步驟列出名稱與狀態（○ 等待、◐ 進行中、✓ 完成、✗ 失敗、– 略過）：Vulkan 執行環境、CPU 執行環境、模型 qwen3-0.6b、實測各路線。
  - 下載中顯示目前的套件或模型檔、已下載位元組 / 總位元組、百分比與進度條。
  - 完成或失敗後出現「複製結果」「關閉卡片」；結果也會開對話框（同樣有複製）。
  - 「停止後續步驟」：畫面端中止串流，之後的步驟不做。**注意**：proxy 端仍會把目前這個檔案下載完（不會留下半個檔案），所以之後再按一次會直接用已完成的檔案；下載中再按會回 409（「上一個下載還在進行」），避免同一資料夾被兩邊同時寫。
- proxy：`/llama/install`、`/llama/model` 帶 `stream:true` 時改用 SSE（`event: progress`／`done`／`error`），進度來自既有的 `llamaEnsureRuntime`、`llamaEnsureModel` 的 onProgress。不帶 stream 的呼叫維持原樣（舊路徑不受影響）。
- 測試設定：`FA_UPDATE_BASE=http://127.0.0.1:9/none` 讓 live-update 檢查失敗而不套用遠端版本（測試時若沒有這個設定，啟動會把遠端 648 的 renderer 套進測試用的使用者資料夾，蓋掉測試版）。
- GUI 檢查（桌面版，獨立 user-data-dir，fetch 攔截：慢速 SSE，每 400 ms 一筆進度，共 10 筆）：
  - 卡片一按就出現（「查詢安裝大小」）；確認後依序：install vulkan → install cpu → model → generate vulkan → generate cpu；進行中顯示「第 1 ／ 2 個套件（pkg-…）　684 KB / 977 KB　70%」與「模型檔　11.4 MB / 57.2 MB　20%」。
  - 完成：卡片顯示 ✓ 各步驟與「複製結果」「關閉卡片」，結果對話框出現，頁面沒有錯誤。
  - 停止：卡片變為「已停止」，後續步驟為 –，只出現一次停止訊息。
  - 取消確認框：卡片移除，沒有任何 POST（前一版已驗證，這版仍沿用同一段程式）。
- **未驗證（WALLS）**：
  - ① 「複製結果」在 CDP 測試時 `execCommand('copy')` 回傳 false（沒有使用者手勢），顯示「請手動複製」；真實點擊應該可以，沒有在 GUI 驗證。
  - ② 忙碌旗標（409）只看程式，沒有實際跑兩次真下載。
  - ③ 所有 SSE 都是攔截的假回應，沒有真的下載或生成。
  - ④ 卡片不跨頁面重新整理保留。
- **TODO**：首次使用的原生下載（SD-turbo 約 5.2 GB、VLM 的 llama-server、LLM 模型）仍是各自的進度文字，還沒有接到這張卡片（改寫範圍較大，沒有做）。

### 離線模型執行方式：位置、實測方法、對話框（2026-12-06）
- 位置：離線模型執行方式不再是獨立群組，改為 `ai` 群組裡緊接在「離線模型管理」後面（沒有多一層標題）。注意：「離線模型管理」本身是工程模式才顯示的分頁，所以一般模式下「離線模型執行方式」單獨出現在 skills 之後（它不在工程分類集合內，沒有改動原本的可見性）。工程模式下兩者相鄰（已截圖確認）。
- 「下載並測試」實測方法（每條路線）：暖機一次（4 tokens，不計分：載入模型、編譯 shader），之後三次 32 tokens 計時，取**中位數**，並列出範圍（min–max）與首 token 中位數。
- 每次測量前先呼叫 `POST /llama/touch` 循序讀完模型檔（讓檔案快取是熱的）；`GET /llama/busy` 若有生成或安裝進行中，直接拒絕測量並說明。
- 冷啟動標記：暖機的首 token 比計時的首 token 慢 3 倍以上 → 顯示「冷啟動（剛下載完，可能被防毒掃描）」。注意：這個標記只反映「暖機比較慢」，不能直接證明是防毒；模型第一次在程序裡載入也會觸發（本次實測 Vulkan、CPU 都有標記）。
- 記錄環境：電源（navigator.getBattery：插電／電池）、CPU 邏輯核心數、測量時間、GPU 名稱與驅動版本（指紋）。
- 設定（`faOfflineRouteProfile`）：依中位數 tok/s 由快到慢排序；沒測到的路線依原本順序放後面；失敗的丟掉；網頁路線放最後。GPU 名稱或驅動版本變了 → `_profFresh` 判定過期，`_nativeChain` 不採用。沒有指紋的舊格式視為有效。
- 「這次和上次差很多」提示：新一次中位數與儲存的上次中位數相差超過 2 倍時，報告中會提示可重測（程式已寫；本次只跑了一次，沒有觸發這個提示，未實際驗證）。
- 對話框：取代原本的 `window.confirm`（下載並測試的確認）。`_uiModal` 是 DOM 覆蓋層，按鈕固定在底部、內容可捲動、開啟時在最上面。沒有東西要下載時顯示「不需要下載，全部已安裝。要開始實測嗎？」，按鈕「開始實測」（不再出現「合計」或「將下載」）。結果對話框（`_nativeSelfTestShow`）內容最多約 60% 視窗高，按鈕固定在底部。
- 純 Node 與應用程式內 CPU 比較（同一模型 qwen3-0.6b Q8_0、同一提示、同樣的計數方式：onToken 次數 ÷ 生成毫秒）：
  - 純 Node（node-llama-cpp 3.22.4，CPU，LlamaCompletion，暖機 4 + 三次 32）：中位數 **12.72 tok/s**（範圍 12.67–13.29），首 token 約 68 ms。
  - 應用程式內（`_measureRoute` 經 proxy `/llama/generate`，只跑 CPU 路線）：中位數 **13.23 tok/s**（範圍 11.76–13.99），首 token 約 73 ms。
  - 應用程式內完整流程（先跑 Vulkan 再跑 CPU，同一次「下載並測試」）：CPU 中位數 **4.36 tok/s**（範圍 3.42–7.53）。這個數字明顯低於單獨跑 CPU 的 13 tok/s，原因尚未查明（懷疑是同一個 proxy 程序裡先載入 Vulkan 執行環境後，CPU 路線的執行緒或記憶體競爭；未驗證）。因此「完整流程」的結果不能單獨當作 CPU 的真實速度。
- 完整流程的一次實測（Intel、插電、測試用使用者資料夾）：Vulkan 中位數 20.35 tok/s（20.29–20.47），CPU 中位數 4.36 tok/s；已寫入設定 Vulkan → CPU → …。

**WALLS（未驗證）**
- ① 只跑了一次完整流程，沒有驗證「與上次差 2 倍」提示。
- ② 完整流程的 CPU 數字（4.36）與單獨 CPU（13.23）差 3 倍，原因未查明。
- ③ 「複製結果」在 CDP 下 `execCommand('copy')` 沒有使用者手勢，未在真實點擊驗證。
- ④ 一般模式下「離線模型執行方式」的可見性與原本相同；「離線模型管理」本身仍是工程模式才顯示。
- ⑤ Qwen 網頁版的 q8 下載（`confirm` 於 renderer/src/floating-assistant.js，約 127291 行）與 LoRA、語音等其他流程的 `window.confirm` 沒有改，不在這次範圍。

**TODO（不在這次範圍）**：首次使用的原生下載（SD-turbo 約 5.2 GB、VLM 的 llama-server、LLM 模型）仍是各自的進度文字，尚未接到下載卡片。

**補充（同批次）**
- `/sd/install`、`/vlm/install` 先驗證模型 id（串流與非串流都是）：未知 id 直接回錯，不會先下載 sd.cpp／llama-server 執行檔（之前會先下載約 32／38 MB）。
- 換路線時 proxy 先卸載其他路線的 model／context（`llamaUnloadOthers`），再載入新路線。純 Node 同順序（Vulkan → CPU，卸載）：CPU 中位數 11.2 與 9.09（單獨 CPU 12.72）。
- 畫面端：CPU 中位數比上次儲存值低 30% 以上時註記「同一流程內量測，可能偏低」。
- **WALLS（未驗證）**：「in-app full-flow CPU number after llamaUnloadOthers: unverified」——應用程式內完整流程（Vulkan → CPU）在卸載修正後的 CPU 數字沒有實測；下一次在 Intel／Kepler 實機跑「下載並測試」時再確認。
