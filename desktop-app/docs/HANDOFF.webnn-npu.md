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
- [x] `ai-temp\openvino-env` 建立，裝 openvino 2026.5.0，`available_devices` = CPU、GPU、NPU（Python 3.13.14）
- [x] 提交 8f00d919b：探針腳本＋本交接檔（腳本未執行）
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

## 進度更新（2026-12-05 01:00）
- [x] Exp1 算子二分（npu／gpu／cpu）。結果表見 `docs/INVESTIGATE.webnn.md`「NPU 根因」A 節。摘要：NPU fp32 誤差 ≈ fp16（~3e-4 relRms）；GPU／CPU fp32 精確到 1e-7；24 層累積 NPU 2.2e-3。
- [x] 計時拆分（build／第二次 build／warm dispatch）：單算子 build 13–22 ms；chain24 build 1.2–2.0 s；未觀察到 10–60 秒（僅小圖；完整 LLM 未量）。
- [ ] NPU Neural %：取樣覆蓋不足（exp1b 只有 1 筆，exp1 的 NPU 窗口只有 2 筆有效），**未量**。
- [x] 3a 量化：`ai-temp\qwen3-onnx\model_int4_sym_g128_qdq.onnx`（196 DQ，block 128，scale rank＝weight rank＝2）。
- [ ] 3a 瀏覽器載入（npu／gpu／cpu）與 logits 對 wasm：**未做**。殘留 contrib 運算（GroupQueryAttention 等）可能讓 WebNN 拒絕。
- [ ] 3b optimum-cli INT4 g128 匯出、openvino_genai（NPU／GPU／CPU）、CACHE_DIR 冷熱啟動：未做。
- [ ] Exp2 OpenVINO 子圖比對（SlimSAM／Qwen）：未做。
- 量鎖：已取得（ai-temp\fa-measure.lock，owner=webnn-npu-root-cause）；Exp1 結束後尚未釋放，釋放前確認 owner 為本 worker。

## 使用者原話（逐字，轉述自領導）
- 2026-12-05：「要不要考慮對qwen找一個可行的，我查到的是intel NPU是要用int4, group size 128」
- 2026-12-05：「intel ultra聽說載入npu需要編譯，需要10-60秒進行model compilation」

## 陷阱（新增）
- **NPU 首次編譯 10–60 秒；量效率要排除編譯。** 量法：build（編譯）與 warm dispatch 分開計時；取樣器只在編譯完成後的 dispatch 窗口取樣。
- 取樣器（Get-Counter）一次數秒，抓不到 ms 級 dispatch；要量 NPU 使用率需要把 dispatch 重複到數秒以上。
- Exp1 舊版（exp1/）的取樣與編譯混在一起，不能用來判斷 NPU 利用率；準確數字以 exp1b 的 build／runMsWarm 欄位為準。
- `scripts/webnn-probe/npu-op-bisect.js` 每裝置一行程（GPU state invalid 會拖累同行程）。
- ORT 1.32.0 的 `MatMul4BitsQuantizer` 不存在；用 `MatMulNBitsQuantizer`（`quant_format=QuantFormat.QDQ`）。

## 新優先順序（領導轉述使用者 2026-12-05 逐字：「我偏好先把推理qwen 0.6b , 1.7b 跑起來」）
- Exp1 與 Exp2 **暫停**（Exp1 已完成；Exp2 未開始）。
- 3b 先（最快證明 NPU 能跑）：OpenVINO int4 sym g128 匯出 `Qwen/Qwen3-0.6B` 與 `Qwen/Qwen3-1.7B`，CACHE_DIR 開啟；在 NPU／GPU／CPU 生成。記錄：編譯時間（首次 vs 快取）、首 token 延遲、tokens/s、輸出文字、NPU Neural %（編譯完成後取樣）。
- 再 3a：0.6B 由本機 `ai-temp\qwen3-onnx\model_fp16.onnx` 產 INT4 sym g128 QDQ；1.7B 由 HF 原始權重產。載入 WebNN npu／gpu／cpu（strict 單一 EP），記錄是否載入（逐字錯誤）與 logits 對 wasm 的差。
- 1.7B 下載已由使用者在上述訊息中授權（經領導轉述）。
- 回報：每個模型／路線完成後給領導 5 行摘要，並附可用模型的檔案路徑。每次提交都更新本檔。
- **不碰** `renderer/src/floating-assistant.js`（推理 worker 正在做 0.6B fp16 的 GUI 實跑）。
- 量鎖：目前已釋放；取得前用 mkdir（HARNESS 防護 2），只刪自己的 owner.txt。
- 本 worker 的 context 接近交接門檻：下一位接手者從本段開始。

## 範圍更新（領導轉述使用者 2026-12-05 逐字：「先不動訓練」「我們先把推理接起來」）
- 只做推理（Qwen3 0.6B／1.7B，Exp3）。Exp2 不做訓練子圖比對；若做，只用推理子圖。
- 訓練 worker 暫停；量測鎖只與推理 worker 共用。

## 進度更新（worker webnn-npu-root-cause，2026-12-05 續）
- 3a 現況：`ai-temp\qwen3-onnx\model_int4_sym_g128_qdq.onnx` 內含 com.microsoft 融合運算：GroupQueryAttention 28、RotaryEmbedding 56、SkipSimplifiedLayerNormalization 56；另有 `SimplifiedLayerNormalization` 57（非標準 ai.onnx 運算）。預期 WebNN EP 會拒絕；待實測確認。
- 3a 載入測試已排隊（背景 runner：`C:\Users\hungfu.lee\AppData\Local\Temp\claude\s\421370561806\scratchpad\run-3a.ps1`）：等量測鎖 mkdir 取得後，跑 `scripts/webnn-probe/infer-local-probe.js qwen3-int4`（新增模型代號；strict 單一 EP：webnn-cpu／gpu／npu，另有 wasm 對照）。輸出 `scratchpad\probe-3a-int4.out`。跑完釋放鎖（只刪自己的 owner.txt）。
- 3b 準備：`ai-temp\openvino-env` 背景安裝 openvino-genai 2026.5.0、optimum-intel、transformers<5、torch（僅 pip 進此 venv）。HF 可連（307）。
- 3a 後備（若 contrib 運算擋住）：不用 ORT 融合的 `optimum-cli export onnx`（Qwen3，標準運算）→ MatMulNBitsQuantizer QDQ int4 sym g128 重新量化。
- 陷阱：ORT 1.22 WebNN 不支援 com.microsoft 的 GroupQueryAttention 等（待實測證實）；WebNN 需固定形狀，必要時 freeDimensionOverrides。

## 驗證門檻（領導轉述使用者 2026-12-05 逐字：「還沒調查好的，還沒確認的，都維持原樣的webgpu, wasm的路線 不接webnn」）
- 在驗證通過前，應用程式維持 webgpu／wasm，不接 WebNN。
- 每個可用檔案必須回報：裝置、真實提示詞的正確性檢查（文字輸出與 logits 對 wasm 的差）、檔案路徑、sha256。
- 只有通過上述檢查的 model+device 組合才可由推理 worker 接上 WebNN。

## 進度更新（2026-12-05，無鎖準備）
- [x] `ai-temp\openvino-env` 安裝完成：openvino-genai 2026.5.0.0、optimum 2.3.1、optimum-intel 2.3.0、transformers 4.57.6、torch 2.15.0（exit 0）。
- [~] OpenVINO int4 sym g128 匯出，背景執行：`ai-temp\qwen3-ov\Qwen3-0.6B-int4-sym-g128`、`ai-temp\qwen3-ov\Qwen3-1.7B-int4-sym-g128`；日誌 `scratchpad\export-ov.log`；腳本 `scratchpad\export-ov.ps1`。
- [ ] 3a 運算表預測：ORT 1.22 WebNN 運算表無法取得（GitHub blob 404，web-fetch 未取得資料）。待找到來源再比對。
- [ ] 無 optimum 的標準 ONNX 匯出＋int4 QDQ：待 OV 匯出完成後做（同一 venv）。
- 3a 載入與 3b 計時仍等量測鎖（目前 webnn-offline-inference 持有）。

## 範圍（領導 2026-12-05 轉述）：Qwen-on-WebNN 驗證全歸本 worker
- 本 worker 負責所有 Qwen 的 WebNN 驗證：`ai-temp\qwen3-onnx\model_fp16.onnx`（0.6B）與 int4 QDQ 檔（0.6B），以及 1.7B。
- 推理 worker 不再跑 Qwen WebNN 測試，只做應用層閘門與接線；驗證通過的檔案交給領導後，由推理 worker 跑一次 GUI 確認。
- 3a 載入測試清單：int4 QDQ（0.6B）與 fp16（0.6B）。runner：`scratchpad\run-3a.ps1`（int4）、`scratchpad\run-3a-fp16.ps1`（fp16），各自等鎖；輸出 `scratchpad\probe-3a-int4.out`、`probe-3a-fp16.out`。模型代號：`qwen3-int4`、`qwen3-fp16`（infer-local-probe.js）。

## 優先順序（領導轉述使用者 2026-12-05 逐字：「我要讓我們有限的額度就集中在處理qwen就好」）
- 1. 3a：0.6B，fp16 與 int4 QDQ，webnn-npu／gpu／cpu 載入測試，並對 wasm 做真實提示詞檢查（逐元素 logits 差）。
- 2. 3a 通過後同樣做 1.7B，只用 0.6B 能跑的那個變體。
- 3. 3b（OpenVINO 原生）只在 3a 於 NPU 失敗時做，只做到能判斷 NPU 能否跑 Qwen；1.7B 匯出只在 3a 失敗時做。
- 暫停（列為 paused）：Exp1 算子二分的殘留項目、Exp2 SlimSAM 子圖比對（`docs/INVESTIGATE.webnn.md` §11）。
- 已停止：背景 OpenVINO int4 匯出（0.6B 尚在 trace 中，1.7B 未開始）。下次需要 3b 時再以 `scratchpad\export-ov.ps1` 重跑。

## 結構調整（領導 2026-12-05：「逾時仍要有資料」）
- 探針：`scripts/webnn-probe/qwen-decode-bench.js`，每行程一個 EP（`BENCH_EP`），紀錄檔 `BENCH_LOG` 逐行加時間戳：session 建立開始／結束、首 token、每個 token。
- 順序：int4 QDQ 先（0.6B）：webnn-gpu（15 分鐘）→ webnn-cpu（15 分鐘）→ webnn-npu（30 分鐘）；之後 fp16。wasm 參考（`BENCH_REF_OUT`）於 NPU 之後做。
- 若 webnn-gpu 15 分鐘內無法建立 session：停止，把紀錄檔最後幾行回報領導。
- Runner：`scratchpad\run-bench.sh <ep> <model> <timeout-sec> <log> [ref-out] [ref-in]`（取量測鎖、逾時、釋放鎖）。
- 已修：`infer-local-probe.js` 的 fp16 KV 用 Float16Array（commit d6e9ac1fa）；fp16 NPU 首次錯誤是此探針的型別錯誤，不是模型錯誤。
- 尚未有結果。

## 結果與重排（領導 2026-12-05）
- int4 QDQ（0.6B）webnn-gpu：session 建立 #1 10.1 s、#2 9.2 s；首 token 1520 ms；解碼 0.8 tok/s；**輸出錯誤**（"the capital of the capital of…"，提示詞 "The capital of Taiwan is"）。紀錄檔 `scratchpad\bench-int4-webnn-gpu.log`。效率數字在正確性確認前不採用。
- 重排（先分因果，再碰 NPU）：
  1. 同一 int4 檔在 wasm 上跑相同提示詞與解碼迴圈（進行中；參考輸出 `ai-temp\qwen3-bench\ref-int4-wasm.json`）。wasm 也錯 → 量化或解碼迴圈問題；wasm 對 → WebNN-GPU 問題。
  2. fp16 在 wasm 上作第二參考（onnx-community fp16 已知正確於 transformers.js，列為對照）。
  3. 解碼迴圈檢查：past_key_values 逐步回饋（已確認，`present.*` 輸出餵回）；position_ids 與 attention_mask 逐步前進（已確認，pastLen 累加）；取最後位置 logits 做 argmax（已確認）；session 建立兩次是為了量「第二次啟動」時間，解碼期間不重建 session。提示詞為無 chat template 的純文字（Qwen 無 BOS）；chat template 待做。
- webnn-cpu／webnn-npu 排在 1–3 之後。
- 量測鎖：webnn-cpu 的 bash 腳本被停止，其 electron 行程仍在執行；`scratchpad\release-after-cpu.sh` 會在它結束後，只在鎖為本 worker 所有時移除鎖。

## 正確性判定（領導 2026-12-05）
- wasm int4（raw 提示詞）：與 webnn-gpu／webnn-cpu 的 64 個 token 完全相同（"the capital of the capital of…"）。WebNN 非原因。紀錄 `scratchpad\bench-int4-wasm.log`，參考 `ai-temp\qwen3-bench\ref-int4-wasm.json`。
- 判定依據改為：(a) raw 提示詞；(b) Qwen3 chat 模板（思考關閉）`ai-temp\qwen3-bench\prompt-0.6b-chat.json`，正確答案應為「台北」一類的句子；fp16 與 int4 前 32 個 token 是否一致。
- 排程（鎖）：fp16 raw（wasm，進行中）→ fp16 chat（wasm）→ int4 chat（wasm）。int4(b) 合理 → int4+WebNN 在 cpu／gpu 已驗證，再跑 webnn-npu。
- 追加（領導）：chat 提示詞的 wasm 兩次之後，fp16 chat 在 webnn-gpu（15 分）與 webnn-npu（30 分）各跑一次；每個記錄 create、首 token、tok/s、正確性。
- 觀察：fp16 wasm 解碼 1.35 tok/s，快於 int4 QDQ 的 webnn-gpu（0.8）與 wasm（0.31）。推測 QDQ 圖每個 token 重跑約 196 個 DequantizeLinear；待檢查 ORT 是否折疊。
- fp16 raw（wasm）：也循環（"the capital of the capital of China…"）；raw 提示詞不作正確性依據。

## 判定（chat 提示詞，wasm，2026-12-05）
- int4 QDQ（wasm）：「台灣的首都是台北市。」→ 正確。
- fp16（wasm）：「台灣的首都是台北市。」→ 正確。
- 前 32 個 token：fp16 與 int4 在第 10 個 token 開始分歧（前 10 個相同，含答案），32 個中 10 個相同。
- 數據：fp16 wasm chat create 3.1/4.1 s、首 token 1548 ms、1.34 tok/s；int4 wasm chat create 1.6/1.5 s、首 token 4074 ms、0.31 tok/s。
- 結論：raw 提示詞循環不是正確性依據；int4 在 chat 提示詞上正確。WebNN 的 int4 cpu／gpu 尚未在 chat 提示詞上驗證，已排入佇列：int4 chat → webnn-gpu、webnn-cpu、webnn-npu（`scratchpad\chain-int4-chat-webnn.sh`），在 fp16 chat 的 gpu/npu 之後。

## 排程（領導 2026-12-05：「go on」）
- 先前的佇列未執行（完成標記寫到工具輸出而非檔案，檢查腳本永不匹配）。已改為單一腳本 `scratchpad\run-chat-all.sh`：一次取得量測鎖，依序執行：int4 webnn-gpu → int4 webnn-cpu → fp16 webnn-gpu → fp16 webnn-npu（30 分）→ int4 webnn-npu（30 分），chat 提示詞；結束後寫 `ai-temp\qwen3-bench\summary.tsv` 並釋放鎖。
- 正確性判定：解碼文字含「台北」；fp16 相同 token 數（前 32 個，對照 `ref-fp16-wasm-chat.json`）。
- 結果待補。

## 結果：chat 提示詞（0.6B，`ai-temp\qwen3-bench\summary.tsv`）
| file | EP | create ms (#1) | first token ms | tok/s | answer | correct | fp16 相同（前 32） |
|---|---|---|---|---|---|---|---|
| int4 QDQ | webnn-gpu | 11728 | 2013 | 0.79 | 台北 | yes | 10/32 |
| int4 QDQ | webnn-cpu | 9412 | 1964 | 0.92 | 台北 | yes | 10/32 |
| fp16 | webnn-gpu | 3748 | 1925 | 0.96 | 台北 | yes | 32/32 |
| fp16 | webnn-npu | 2578 | 1714 | 1.32 | 台北 | yes | 32/32 |
| int4 QDQ | webnn-npu | 10032 | 1976 | 0.94 | 台北 | yes | 10/32 |

- WEBNN_VERIFIED 候選（回答正確）：fp16 0.6B 於 webnn-gpu、webnn-npu；int4 QDQ 0.6B 於 webnn-gpu、webnn-cpu、webnn-npu。
- sha256：`ai-temp\qwen3-onnx\model_fp16.onnx` = 0f22b563c630f056c69a244a3850870f942f11547fa71661c12b1525557053bb；`ai-temp\qwen3-onnx\model_int4_sym_g128_qdq.onnx` = b02e9c4413ecb345a1938421657d627d041cb370f85960362cea1daaf21b3c46。
- 未量：NPU Neural %、iGPU %（解碼期間取樣），峰值記憶體（僅 Chrome 堆積），cudaweb `_qwenGpuChat`。
- 1.7B 未做。

## 1.7B 與 NPU/iGPU 取樣（領導 2026-12-05：只做 Qwen）
- 1.7B fp16 下載完成：`ai-temp\qwen3-1.7b-onnx\model_fp16.onnx`（275,553 B，sha256 4962fda65ca44ce1a47eb4af5c2af6b1e643417640819c298df12ea9b6eea955）、`model_fp16.onnx_data`（3,451,621,376 B，sha256 84101d8acb313750e0d68a745fa134511945116d126f76d85b62ef9124d72aac）。
- 單一鎖排程（`scratchpad\run-17-all.sh`，2026-12-05 02:50 起）：(1) fp16 0.6B webnn-npu、webnn-gpu，LUID 取樣 1 秒（只計解碼時間窗）；(2) 1.7B fp16 chat：wasm（參考）→ webnn-npu → webnn-gpu。
- 記錄：create、首 token、tok/s、與 wasm 的一致性；若 1.7B 因記憶體失敗，記錄逐字錯誤，不另嘗試其他檔案。
- 結果待補。

## 第一批結果與更正（2026-12-05 03:18）
- 排程腳本重複執行兩次，兩組 0.6B 結果都寫入同一紀錄檔（`scratchpad\bench17-*.log`，附加寫入）。0.6B fp16 chat：
  - webnn-npu：第一組 create 3457／10842 ms、首 token 2188 ms、1.03 tok/s；第二組 create 2834／2380 ms、首 token 1766 ms、1.30 tok/s。
  - webnn-gpu：第一組 create 4462／4418 ms、首 token 2053 ms、0.95 tok/s；第二組 3879／2412 ms、2257 ms、0.96 tok/s。
  - wasm（fp16 chat，本批）：見 `bench17-fp16-wasm.log`。
- **1.7B fp16 wasm：session 建立失敗，逐字錯誤 `11394672`**（create 25.3 s、24.8 s）。推測為 3.4 GB 外部權重超出 wasm 記憶體，未確認；無 wasm 參考。
- 1.7B webnn-npu／webnn-gpu：第一批因缺少參考檔（wasm 失敗）而未執行（`nf` 404）。已在修正批次中不帶參考檔重跑。
- NPU/iGPU 取樣器第一批沒有資料（傳入 /c/ 路徑）。修正批次改用 Windows 路徑（`scratchpad\samp2-npu06.csv`）。
- 排程：`scratchpad\run-17b.sh`（取鎖一次）：0.6B fp16 webnn-npu（含取樣）→ 1.7B fp16 webnn-npu → 1.7B fp16 webnn-gpu。
- 未做：1.7B 的 q4f16（領導指示：不自行嘗試其他檔案）。

## 1.7B 無 wasm 地板（領導 2026-12-05）
- **Qwen3-1.7B fp16 在 wasm 建立 session 失敗，逐字錯誤 `11394672`**（create #1 25275 ms、#2 25836 ms；第二組 24802／26702 ms）。因此本機 1.7B **沒有 wasm 下限**，回退鏈（WebNN → WebGPU → WASM）對 1.7B 的最後一步不可用，需於接線時明列。
- 1.7B 正確性判定：(1) chat 答案正確（台北）；第二題「日本的首都是哪裡？」（`ai-temp\qwen3-bench\prompt-0.6b-chat2.json`，正確答案東京）；(2) webnn-npu 與 webnn-gpu 前 32 個 token 相互一致；(3) 無亂碼、空白或重複循環。
- 每個裝置報告：create、首 token、tok/s（3 次中位數）。
- 排程：`run-17b.sh`（進行中）→ `run-17c.sh`（等待 17B_DONE 後，1.7B npu／gpu 第二題）。

## 修正批次結果（2026-12-05 03:25）
- **0.6B fp16 webnn-npu（chat）**：create #1 3007 ms、#2 6519 ms；首 token 1839 ms；1.22 tok/s（3 次中位數）；答案「台北」（與第一批一致）。
- **NPU/iGPU 取樣（解碼時間窗 03:20:01–03:22:42 本地時間）**：22 列；NPU Neural % 平均 0.0、最大 0.3；iGPU 3D 平均約 0、最大 0.3。**取樣間隔實際約 8 秒（非 1 秒）**，Get-Counter 本身較慢。結論：本次量測中 NPU 利用率接近 0，但取樣覆蓋不足，**未能證明 NPU 真的在算**。紀錄 `scratchpad\samp2-npu06.csv`。
- **iGPU 對照（webnn-gpu）**：本批未取樣（前一批取樣器失效）。
- **1.7B fp16 webnn-npu**：session #1 建立 32213 ms、#2 25566 ms；首次推論失敗，逐字錯誤 `10888152`。
- **1.7B fp16 webnn-gpu**：session #1 建立 25303 ms、#2 23239 ms；首次推論失敗，逐字錯誤 `10888152`。
- 1.7B wasm：session 建立失敗，逐字錯誤 `11394672`（見上）。
- 結論：1.7B（fp16，3.4 GB 外部權重）在本機 NPU 與 GPU 都是「建立成功、首次推論失敗」，同一錯誤碼；**無 wasm 下限**。未嘗試其他檔案（依領導指示）。
- 第二題（日本）的 1.7B 執行已排入佇列（`run-17c.sh`），預期同樣失敗。

## 決定：1.7B fp16 放棄；改 1.7B int4 sym g128 QDQ（領導 2026-12-05；使用者建議：「要不要考慮對qwen找一個可行的，我查到的是intel NPU是要用int4, group size 128」）
- 已取消：1.7B fp16 第二題排程（`run-17c.sh`，於 03:24:54 開始的 webnn-npu 行程已由本 worker 終止；鎖已釋放）。另終止了本 worker 00:xx 起遺留的一個 `infer-local-probe qwen3-fp16` 行程樹（已逾時的 3a 探針）。
- 1.7B int4 QDQ 量化：`ai-temp\qwen3-1.7b-onnx\model_int4_sym_g128_qdq.onnx`，**1,360,039,092 B（1.36 GB；領導預估約 1.2 GB）**，sha256 `0b2b48768a9cdaa38a9e25c4702b210e05c71e40250e66862d49b653892732bd`。配方同 0.6B（MatMulNBitsQuantizer，bits=4，block 128，對稱，QDQ）；腳本 `ai-temp\qwen3-1.7b-onnx\quant_int4_qdq_17b.py`。運算表與 0.6B 相同（含 GroupQueryAttention 等 com.microsoft 運算）。
- 單一鎖排程（`scratchpad\run-int4-17b.sh`）：
  1. 1.7B int4 chat：wasm（參考）→ webnn-npu → webnn-gpu。
  2. 1.7B int4 第二題（日本）：同上。
  3. NPU 證明：0.6B fp16 webnn-npu 解碼 128 token，1 秒取樣（`Get-Counter -SampleInterval 1`，時間戳 ms）；接著 webnn-gpu 相同對照。
- 記錄：create、首 token、tok/s（3 次中位數）、答案、與 wasm 前 32 token 的一致性。
- 結果待補。

## 結果（領導 2026-12-05 07:05 回報後更正；實際排程於 03:26–03:47 本地時間已執行完成）
- **更正**：領導回報「排程未執行」有誤。`run-int4-17b.sh` 於 03:26–03:47 完成（紀錄 `scratchpad\run-int4-17b.out`）。07:01 另行重啟一次，屬重複執行，已於 07:02 終止，鎖已釋放；重複寫入的紀錄列以 23:0x UTC 標示。
- **1.7B int4 QDQ（1,360,039,092 B，sha256 0b2b48…2bd）**：
  - wasm（chat 與第二題）：create 時逐字錯誤 `Aborted(). Build with -sASSERTIONS for more info.`（約 3 秒，PREFLIGHT OK 之後）。
  - webnn-npu、webnn-gpu（無參考檔重跑，07:02–07:03）：同樣 `Aborted().`，皆在 create 階段，約 3 秒。
  - 結論：1.7B int4 與 1.7B fp16 一樣，本機 wasm／NPU／GPU 都無法建立 session；**無法取得答案、tok/s 與一致性**。
  - （重跑前一次的 NPU／GPU 因參考檔缺失回報 `nf`，屬排程錯誤，已更正。）
- **0.6B fp16 128 token 解碼（chat 提示詞，1 秒取樣，`Get-Counter -SampleInterval 1`）**：
  - webnn-npu：create 2713／2295 ms，首 token 1642 ms，**1.31 tok/s**；解碼窗內 NPU Neural avg 0.00 / max 0.00（290 列）；iGPU 3D avg 0.02 / max 0.93。
  - webnn-gpu：create 3074／2755 ms，首 token 1965 ms，**0.97 tok/s**；解碼窗內 NPU Neural avg 0.00 / max 0.00（389 列）；iGPU 3D avg 0.01 / max 0.23。
  - wasm fp16（chat，前一批）：1.34 tok/s。
  - 解讀：webnn-npu 速度與 wasm 相當，但 NPU 計數器接近 0。依領導的判準，**「webnn-npu 可能實際在 CPU 上執行」**。但 GPU 路徑的 iGPU 計數器也幾乎為 0，取樣器可能沒有偵測到 WebNN 的工作，故**此結論尚未確立**；需以其他方式驗證（例如 Windows 工作管理員或 ETW 的 NPU 用量，或改用已知會用 NPU 的小型模型做對照）。

## 假說：ORT 在 session 建立時折疊 DequantizeLinear（2026-12-05 07:06，領導指示）
- 假說：int4 QDQ 的權重在建立時被展開為 fp32（1.7B 約 6.8 GB），超出 wasm32 堆積（可解釋 `Aborted()`），也可解釋 0.6B int4 比 fp16 慢。
- 測試（不啟動原生 OpenVINO；等待使用者決定）：
  1. 1.7B int4 wasm，`graphOptimizationLevel='disabled'`；若失敗改 `basic`。成功才跑 webnn-npu、webnn-gpu（chat 提示詞，以 wasm 為參考）。
  2. 0.6B int4 wasm `disabled`，與先前 0.31 tok/s 比較。
  3. 取樣器健全性：0.6B fp16 以 plain `webgpu` EP 解碼 64 token，1 秒取樣。iGPU 3D 明顯上升 → 取樣器有效；若仍約 0 → 取樣器有誤，修正後重跑 webnn-npu 64 token。
- 排程：`scratchpad\run-gol.sh`（一次取鎖，07:06 起）。探針新增 `BENCH_GOL`（已提交）。
- 結果寫入 `ai-temp\qwen3-bench\summary.tsv`（以 `append_rows.py` 追加，不覆寫）。
- **07:06–07:10 部分結果（領導指示「先做 3b」後中止，鎖已釋放）**：
  - 1.7B int4 wasm `disabled`：session create 2011／5472 ms，首次推論回傳 `ERROR 2734161504`（疑為記憶體不足）。
  - 1.7B int4 wasm `basic`：create 即 `Aborted()`。
  - 0.6B int4 wasm `disabled`：create 624／506 ms，建立成功；暖機解碼約 3.2 秒／token（約 0.31 tok/s），整輪 4 次 × 128 token 預計約 25 分鐘，依領導指示中止，**未取得 QBENCH 結果**。
  - 0.6B int4 的 `disabled` 已能建立 session，證實 `graphOptimizationLevel` 會影響建立是否成功，但 1.7B 的推論仍失敗；假說「DequantizeLinear 被折疊」仍未確立。
  - 取樣器健全性（0.6B fp16 webgpu 1 秒取樣）未執行。
- **3b 原生 OpenVINO GenAI（開始 07:10）**：openvino 2026.5.0、openvino-genai 2026.5.0.0（`ai-temp\openvino-env`）。0.6B int4 sym g128 已匯出（`ai-temp\qwen3-ov\Qwen3-0.6B-int4-sym-g128`）。量測腳本 `scripts/webnn-probe/ov-genai-bench.py`；原始紀錄 `ai-temp\qwen3-ov\results-06b.jsonl`。
  - **0.6B int4 OpenVINO（128 token，3 次中位數）**：
    - NPU：cold 12,864 ms／warm 1,129 ms；首 token 約 2.6 秒；**1.206 tok/s**。NPU Neural 取樣 全程 0（同 ORT webnn-npu 的現象，尚未解釋）。chat2 答「東京」。
    - GPU：cold 35,001 ms／warm 1,646 ms；首 token 68.5 ms；**56.922 tok/s**。chat2 答「東京」。
    - CPU：cold 2,603 ms／warm 2,946 ms；首 token 103.1 ms；**46.534 tok/s**。chat2 答「東京」。
  - **1.7B int4 OpenVINO**（匯出於 `ai-temp\qwen3-ov\Qwen3-1.7B-int4-sym-g128`；紀錄 `results-17b.jsonl`）：
    - NPU：cold 21,521 ms／warm 1,641 ms 建立成功；**第一次 generate 即失敗**：`ZE_RESULT_ERROR_DEVICE_LOST`（code 0x70000001，裝置 hung／reset／移除）。Windows System 紀錄同時段有 Service Control Manager 7040 事件（07:29:58、07:30:28，內容未深究）。**無 tok/s、無答案**；裝置狀態是否已恢復未確認。
    - GPU：cold 45,774 ms／warm 2,222 ms；首 token 132.9 ms；**22.515 tok/s**；chat2 答「东京」。
    - CPU：cold 5,325 ms／warm 6,030 ms；首 token 201.5 ms；**23.772 tok/s**；chat2 答「东京」。
  - **裝置遺失時間**：1.7B NPU 於 07:24:28（warm create 完成）之後、07:29:00（行程結束）之間的第一次 generate。
  - **Windows System 紀錄檢查（07:20–07:36，唯讀，2026-12-05）**：無 Display、nvlddmkm、igfx、Kernel-Power、LiveKernelEvent、TDR 或 NPU 驅動重設事件。僅見：IsolationSession 服務啟動類型 07:29:58 與 07:30:28 各變更一次（自動↔指定）；07:28:54–07:28:56 約 40 筆 Configuration-Change-Monitor 事件；07:20:40、07:23:34 群組原則事件（07:23:34 另有 MDM 原則套用失敗 1085）。
  - 結論：在紀錄中找不到與 NPU 裝置遺失對應的驅動重設或顯示器重置記錄，無法確認是否影響其他應用程式；未檢查 Application 紀錄與 Intel NPU 驅動的專屬紀錄。
  - 0.6B 與 1.7B 的 OV 列已追加到 `ai-temp\qwen3-bench\summary.tsv`（既有列未改）。
  - 待辦：(1) 重試 1.7B NPU 並確認裝置是否仍可用；(2) NPU 取樣為 0 的原因；(3) 1.7B 台北（chat1）答案尚未從紀錄確認。
