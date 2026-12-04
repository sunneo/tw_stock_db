# HANDOFF：WebNN NPU 數值錯誤與閒置的根因（worker，2026-12-05）

## 任務（使用者原話，2026-12-05，逐字）
- 「有找出原因嗎? 是因為WebNN不成熟或算法有問題?還是api還沒完全標準?或者NPU有問題?」
- 「我偏好現在排，有任何進度跟待辦更新都要寫HANDOFF好可以日後繼續」

## 目標
找出 WebNN-NPU 在這台（Intel Core Ultra 7 155U、AI Boost NPU、Xe-LPG、Electron 44.4.0／Chromium 152）上數值錯誤、NPU 利用率接近 0 的原因。結論寫入 `docs/INVESTIGATE.webnn.md` 新段「NPU 根因」，四個答案各標「確定／推論／未明」：WebNN 不成熟、我們的演算法、API 標準化、NPU／驅動。

## 已知事實（來源）
- 訓練 L1：webnn-npu 跑 10 步，第 2 步起偏離，最大 54.37%；cpu／gpu 皆 < 0.02%。Chrome log：`GPU state invalid after WaitForGetOffsetInRange`（docs/INVESTIGATE.webnn.md §10.2）。
- SlimSAM npu 真圖輸出錯（分數 0.205、面積 0，wasm 1.0157、13465）；NPU Neural ≈ 0%（§11、HARNESS 2026-12-05 條）。
- 同機 Qwen3 的 WebNN 三裝置都在 `dequantizeLinear` 落點失敗（§11.7）。
- 量鎖：`ai-temp\fa-measure.lock`（mkdir 原子鎖；只刪自己的 owner.txt）。NPU 利用率取樣器：`ai-temp\webnn-gui\sample-luid.ps1`（每 2 秒，依 LUID）。

## 實驗計畫
1. **Exp1 算子二分（瀏覽器內）**：`scripts/webnn-probe/npu-op-bisect.js`。每次行程一個裝置（`BISECT_DEVICE=npu|gpu|cpu`），每個算子 fp32／fp16 各一次，對 float64 參考。算子：matmul（64、512、K2048、K4096）、add、mul、softmax、layerNormalization、gelu、reduceMean、conv2d 3×3、chain24（matmul+layerNorm×24）。另印 `opSupportLimits()`。
   - 偏離：2048 用 K=2048（64×2048×64），不做 2048³（JS 參考太慢）。
2. **Exp2 繞過瀏覽器**：`ai-temp\openvino-env`（隔離 venv，pip 只進這裡）裝 `openvino`；跑 SlimSAM encoder（`ai-temp\slimsam\onnx`）或 Qwen3 子圖在 NPU／GPU／CPU，比對輸出。正確 → 問題在瀏覽器／WebNN 層；錯 → NPU 驅動／編譯器。記錄 NPU 驅動版本（`Get-PnpDevice -Class ComputeAccelerator`、`Get-CimInstance Win32_PnPSignedDriver`）。
3. 寫結論到 `docs/INVESTIGATE.webnn.md` 「NPU 根因」。

## 進度
- [ ] 取得量測鎖（目前由 webnn-offline-inference 持有，owner.txt：`slim-npu-v2 … 00:28:50`；本 worker 在等）
- [x] 讀 HARNESS、INVESTIGATE §10.2／§11
- [x] `scripts/webnn-probe/npu-op-bisect.js` 撰寫（尚未執行）
- [x] `ai-temp\openvino-env` 建立，背景安裝 openvino（結果見下）
- [ ] Exp1 執行（npu／gpu／cpu 各一次）
- [ ] Exp2 執行
- [ ] 根因段落

## 待辦
- 等鎖釋放後跑 Exp1；每個裝置期間開 sampler（`sample-luid.ps1`，停止檔 `STOP-…`）。
- Exp1 後提交，更新本檔。

## 陷阱
- 一個 GPU 行程若失效（GPU state invalid），同行程的其他裝置結果不可信 → 每裝置一行程。
- WebNN 需要 127.0.0.1 安全語境（data: URL 不行），埠 18780。
- 不要用 `git add -A`；提交用明確 pathspec，作者 IceCold Sunneo（HARNESS）。
- 不 push、不發布（領導做）。
