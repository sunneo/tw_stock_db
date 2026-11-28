# 設計：cudaweb 訓練步矩陣乘（matmul_vec4／_ta／_tb）優化

狀態：**進行中，尚無計時數字，尚無產品程式變更，未提交。**

## 一、已確認的事實（讀程式得出，非量測）

核心位置：
- `renderer/src/gpu/nn_ops.js:1038`　`MM_VEC4_CODE = core.mmTileWgslVec4({ marker: 'matmul_vec4' })`（不轉置、K、N 為 4 的倍數）
- `renderer/src/gpu/nn_ops.js:1041`　`MM_VEC4T_CODE`，由 `mm_geom.js` 的 `mmVec4TWgsl` 產生，旗標 1＝transA（`matmul_vec4_ta`）、2＝transB（`matmul_vec4_tb`）、3＝兩者（`matmul_vec4_tt`）。只在 M、K、N 都是 4 的倍數時用（`MMG.mmVec4TOk`），否則退回純量平鋪 `MM_TILED_CODE`。
- 選核邏輯：`nn_ops.js:1132-1135`（`v4`、`v4t`、退回平鋪）。
- `gpu_core.js:137`　`mmTileVec4Ok` 只允許不轉置（`flags == 0`）；`gpu_core.js:221` 的 `mmR8Ok` 為另一個分支。

## 二、訓練步實際用到的矩陣乘形狀（符號化，維度待 S／M／L／XL 配置代入）

記號：`matmul(A, B, M, K, N, flags)`，A 為 M×K（transA 時為 K×M），B 為 K×N（transB 時為 N×K）。T＝序列長度，d＝隱藏維度，F＝FFN 寬，V＝詞表，rr＝LoRA 秩。

LoRA 路徑（`train_step_device.js`）：
| 行 | 形狀 | 旗標 | 說明 |
|---|---|---|---|
| 357 | (T, din, rr) | 無 | xA |
| 358 | (T, din, dout) | 無 | 基底（可能 f16） |
| 359 | (T, rr, dout) | 無 | 低秩分支 |
| 364 | (rr, T, dout) | transA | dB（transA） |
| 365 | (T, dout, rr) | transB | dxA（transB） |
| 366 | (din, T, rr) | transA | dA（transA） |
| 367 | (T, dout, din) | transB | dx（transB） |
| 368 | (T, rr, din) | transB | dx2（transB） |

全參數路徑（`full_param_step_device.js`）另有：
- 前向：(T,d,d)×3 QKV、(T,d,d) Wo、(T,d,F)×2 gate/up、(T,F,d) down
- 反向：transA 的權重梯度 (d,T,d)、(d,T,F)、(F,T,d)；transB 的輸入梯度 (T,d,F)、(T,F,d)、(T,d,d)
- 輸出頭：(T,d,V) transB 前向；(T,V,d) 反向；transA (V,T,d)（`emb` 梯度）

每步呼叫次數：每個 Transformer 區塊重複一次（層數 = 配置的 layers），頭部各一次。**確切次數與 L、XL 的 T、d、F、V 數值尚未從配置檔代入，待實測前補上。**

## 三、已知限制（阻擋計時）

1. 計時必須在真 WebGPU 環境執行（Chrome 或 Electron 頁面）。Node 環境沒有真 WebGPU 介面卡，只有假裝置（`gpu_fakes.js`），不能產生效能數字。
2. 量測前要取量測鎖（`E:/Temp/fa-measure.lock`），目前沒有人持有。本次尚未取鎖，也尚未執行任何計時。
3. 既有評估頁（`scripts/eval/cudaweb_train_browser.js`、`mm_correct.eval.js` 等）需由 HTTP 服務載入，本 session 尚未確認能否啟動。
4. 這台 GT 720（Kepler）過去出現過驅動逾時與裝置遺失（見 CHECKLIST.cudaweb-optimize.md 的 O1／O2 紀錄），計時前後必須先確認裝置可用。

## 四、下一步（尚未做）

1. 取量測鎖，用 `cudaweb_train_browser.js` 或等價頁面，逐形狀量 matmul 耗時（時間戳或派發前後計時，標明方法），換算 GFLOPS，對照 2048³ 天花板 100.0 GFLOPS。
2. 找出差距最大的形狀，依序驗證假設（瓦片、暫存器分塊、bank 衝突、K 展開、邊界、工作組數）。每個假設先寫預測再實測。
3. 通過對拍（dense／gqa × fp64／f32，梯度範數相對誤差 ≤1e-5，續訓逐位相同）與四規模交錯 A/B（A B A B，十步中位數）才進產品檔；沒通過的只留在評估檔。
4. 提交只用明確檔案路徑，不發布、不推送、不合併。

## 五、不得外推的紀錄

本檔目前沒有任何效能數字。管理者提供的 L 規模 30.8 ms／步、XL 294.6 ms／步、天花板 100.0 GFLOPS、XL 等效 79.3 GFLOPS 為上游紀錄（HEAD b3c40758d），本 session 尚未在目前版本重新量測確認。

## 六、整步時間基線（2026-11-29，HEAD cf36ee32e，真 Electron WebGPU，GPU 鎖）

量測：`scripts/eval/gen_step_bench_eval.js` 產生的評估檔，`scratchpad/mm/run_step_bench.js` 啟動（不加 --disable-gpu），12 步，前 5 步暖機，取其後中位數（每步時間為 fullParamStepDevice 回傳的 ms）。裝置：NVIDIA Kepler（GT 720），timestamp-query 與 subgroups 功能可用。

| 規模 | 中位數 ms／步 | 最小 | 最大 |
|---|---|---|---|
| S | 13.9 | 13.8 | 15.0 |
| M | 26.9 | 25.9 | 28.1 |
| L | 93.7 | 93.1 | 95.2 |
| XL | 未量 | | |

注意：這是整步時間，不是矩陣乘單獨時間。逐形狀時間戳量測與 XL 基線尚未做（XL 可能觸發裝置遺失，待單獨取鎖執行）。上游紀錄的 L 矩陣乘合計 30.8 ms 仍未在本版重測。

## 七、共用記憶體位元組數與驗證錯誤（2026-11-29，依 attn 通知）

依程式碼宣告計算（f32 為 4 位元組）：
| 變體 | 位置 | As | Bs | 合計位元組 | 是否超過預設 16384 |
|---|---|---|---|---|---|
| matmul（平鋪，mmTileWgsl） | gpu_core.js:69–70 | 64×16 | 16×64 | 8192 | 否 |
| matmul_vec4（mmTileWgslVec4） | gpu_core.js:153–154 | 64×16 | 16×64 | 8192 | 否 |
| matmul_vec4_ta／_tb／_tt（mmVec4TWgsl） | mm_geom.js:147–148 | 1024 | 1024 | 8192 | 否 |
| mmPipeWgsl（休眠，未接產品） | mm_geom.js:206–207 | 1152 | 1024 | 8704 | 否 |

結論：產品用的三個變體在預設 16384 位元組的裝置上都能跑；`mmGeomWgsl` 的大小由參數決定，目前未接產品，不列入。

待辦：
- 評估與對拍要用 `pushErrorScope('validation')` 包住派發，對任何錯誤判失敗。`scripts/eval/gen_step_bench_eval.js` 目前沒有這個包裝，上面 S／M／L 的基線因此不能排除派發被拒絕的可能，需要重跑並補上檢查後才能作為正式基線。
- 矩陣乘核心的 limits 選擇（依 `device.limits` 在執行時選變體）等 attn 通知 nn_ops.js 那幾行的改動，我同意後再動。

## 八、訓練步矩陣乘形狀（假裝置派發紀錄，2026-11-29）

來源：`scratchpad/mm/record_shapes.js`，假裝置（CPU 參考）跑一步全參數步（readLoss＝true），記錄每次 matmul 派發的 M、K、N、轉置旗標，並依 nn_ops.js 的選核規則標出變體。每步次數＝該形狀在一步內的派發次數（含各層）。FLOPs＝2·M·K·N·次數。

### S（每步 63 次矩陣乘，合計 2.22 MFLOP）

| M | K | N | 轉置 | 變體 | 每步次數 | 每步 FLOP（百萬） |
|---|---|---|---|---|---|---|
| 12 | 258 | 32 | 無 | matmul | 2 | 0.396 |
| 12 | 32 | 258 | transB | matmul | 1 | 0.198 |
| 258 | 12 | 32 | transA | matmul | 1 | 0.198 |
| 12 | 32 | 64 | 無 | matmul_vec4 | 4 | 0.197 |
| 32 | 12 | 64 | transA | matmul_vec4_ta | 4 | 0.197 |
| 12 | 64 | 32 | transB | matmul_vec4_tb | 4 | 0.197 |
| 12 | 32 | 32 | 無 | matmul_vec4 | 4 | 0.098 |
| 12 | 64 | 32 | 無 | matmul_vec4 | 2 | 0.098 |
| 12 | 32 | 64 | transB | matmul_vec4_tb | 2 | 0.098 |
| 64 | 12 | 32 | transA | matmul_vec4_ta | 2 | 0.098 |
| 32 | 12 | 32 | transA | matmul_vec4_ta | 4 | 0.098 |
| 12 | 32 | 32 | transB | matmul_vec4_tb | 4 | 0.098 |
| 12 | 32 | 16 | 無 | matmul_vec4 | 4 | 0.049 |
| 12 | 16 | 32 | 無 | matmul_vec4 | 4 | 0.049 |
| 12 | 32 | 16 | transB | matmul_vec4_tb | 4 | 0.049 |
| 32 | 12 | 16 | transA | matmul_vec4_ta | 4 | 0.049 |
| 12 | 16 | 32 | transB | matmul_vec4_tb | 4 | 0.049 |
| 1 | 12 | 32 | 無 | matmul_vec4 | 5 | 0.004 |
| 1 | 48 | 8 | 無 | matmul_vec4 | 2 | 0.002 |
| 1 | 24 | 8 | 無 | matmul_vec4 | 2 | 0.001 |

### M（每步 121 次矩陣乘，合計 277.07 MFLOP）

| M | K | N | 轉置 | 變體 | 每步次數 | 每步 FLOP（百萬） |
|---|---|---|---|---|---|---|
| 64 | 128 | 256 | 無 | matmul_vec4 | 8 | 33.554 |
| 128 | 64 | 256 | transA | matmul_vec4_ta | 8 | 33.554 |
| 64 | 256 | 128 | transB | matmul_vec4_tb | 8 | 33.554 |
| 64 | 128 | 128 | 無 | matmul_vec4 | 8 | 16.777 |
| 64 | 256 | 128 | 無 | matmul_vec4 | 4 | 16.777 |
| 64 | 512 | 128 | 無 | matmul_vec4 | 2 | 16.777 |
| 64 | 128 | 256 | transB | matmul_vec4_tb | 4 | 16.777 |
| 256 | 64 | 128 | transA | matmul_vec4_ta | 4 | 16.777 |
| 128 | 64 | 128 | transA | matmul_vec4_ta | 8 | 16.777 |
| 64 | 128 | 128 | transB | matmul_vec4_tb | 8 | 16.777 |
| 64 | 128 | 64 | 無 | matmul_vec4 | 8 | 8.389 |
| 64 | 64 | 128 | 無 | matmul_vec4 | 8 | 8.389 |
| 64 | 128 | 512 | transB | matmul_vec4_tb | 1 | 8.389 |
| 512 | 64 | 128 | transA | matmul_vec4_ta | 1 | 8.389 |
| 64 | 128 | 64 | transB | matmul_vec4_tb | 8 | 8.389 |
| 128 | 64 | 64 | transA | matmul_vec4_ta | 8 | 8.389 |
| 64 | 64 | 128 | transB | matmul_vec4_tb | 8 | 8.389 |
| 1 | 64 | 128 | 無 | matmul_vec4 | 9 | 0.147 |
| 1 | 512 | 16 | 無 | matmul_vec4 | 4 | 0.066 |
| 1 | 256 | 16 | 無 | matmul_vec4 | 4 | 0.033 |

### L（每步 121 次矩陣乘，合計 2484.01 MFLOP）

| M | K | N | 轉置 | 變體 | 每步次數 | 每步 FLOP（百萬） |
|---|---|---|---|---|---|---|
| 128 | 256 | 512 | 無 | matmul_vec4 | 8 | 268.435 |
| 128 | 2048 | 256 | 無 | matmul_vec4 | 2 | 268.435 |
| 256 | 128 | 512 | transA | matmul_vec4_ta | 8 | 268.435 |
| 128 | 512 | 256 | transB | matmul_vec4_tb | 8 | 268.435 |
| 128 | 256 | 256 | 無 | matmul_vec4 | 8 | 134.218 |
| 128 | 512 | 256 | 無 | matmul_vec4 | 4 | 134.218 |
| 128 | 256 | 2048 | transB | matmul_vec4_tb | 1 | 134.218 |
| 2048 | 128 | 256 | transA | matmul_vec4_ta | 1 | 134.218 |
| 128 | 256 | 512 | transB | matmul_vec4_tb | 4 | 134.218 |
| 512 | 128 | 256 | transA | matmul_vec4_ta | 4 | 134.218 |
| 256 | 128 | 256 | transA | matmul_vec4_ta | 8 | 134.218 |
| 128 | 256 | 256 | transB | matmul_vec4_tb | 8 | 134.218 |
| 128 | 256 | 128 | 無 | matmul_vec4 | 8 | 67.109 |
| 128 | 128 | 256 | 無 | matmul_vec4 | 8 | 67.109 |
| 128 | 256 | 128 | transB | matmul_vec4_tb | 8 | 67.109 |
| 256 | 128 | 128 | transA | matmul_vec4_ta | 8 | 67.109 |
| 128 | 128 | 256 | transB | matmul_vec4_tb | 8 | 67.109 |
| 1 | 128 | 256 | 無 | matmul_vec4 | 9 | 0.590 |
| 1 | 1024 | 32 | 無 | matmul_vec4 | 4 | 0.262 |
| 1 | 512 | 32 | 無 | matmul_vec4 | 4 | 0.131 |

### XL（每步 179 次矩陣乘，合計 25507.14 MFLOP）

| M | K | N | 轉置 | 變體 | 每步次數 | 每步 FLOP（百萬） |
|---|---|---|---|---|---|---|
| 256 | 512 | 1024 | 無 | matmul_vec4 | 12 | 3221.225 |
| 512 | 256 | 1024 | transA | matmul_vec4_ta | 12 | 3221.225 |
| 256 | 1024 | 512 | transB | matmul_vec4_tb | 12 | 3221.225 |
| 256 | 512 | 512 | 無 | matmul_vec4 | 12 | 1610.613 |
| 256 | 1024 | 512 | 無 | matmul_vec4 | 6 | 1610.613 |
| 256 | 512 | 1024 | transB | matmul_vec4_tb | 6 | 1610.613 |
| 1024 | 256 | 512 | transA | matmul_vec4_ta | 6 | 1610.613 |
| 512 | 256 | 512 | transA | matmul_vec4_ta | 12 | 1610.613 |
| 256 | 512 | 512 | transB | matmul_vec4_tb | 12 | 1610.613 |
| 256 | 2048 | 512 | 無 | matmul_vec4 | 2 | 1073.742 |
| 256 | 512 | 256 | 無 | matmul_vec4 | 12 | 805.306 |
| 256 | 256 | 512 | 無 | matmul_vec4 | 12 | 805.306 |
| 256 | 512 | 256 | transB | matmul_vec4_tb | 12 | 805.306 |
| 512 | 256 | 256 | transA | matmul_vec4_ta | 12 | 805.306 |
| 256 | 256 | 512 | transB | matmul_vec4_tb | 12 | 805.306 |
| 256 | 512 | 2048 | transB | matmul_vec4_tb | 1 | 536.871 |
| 2048 | 256 | 512 | transA | matmul_vec4_ta | 1 | 536.871 |
| 1 | 256 | 512 | 無 | matmul_vec4 | 13 | 3.408 |
| 1 | 2048 | 64 | 無 | matmul_vec4 | 6 | 1.573 |
| 1 | 1024 | 64 | 無 | matmul_vec4 | 6 | 0.786 |

## 九、矩陣乘形狀與變體（實際派發紀錄，取代第八節的推算變體欄）

來源：`scratchpad/mm/record_shapes2.js`，假裝置 queue.submit 時讀取每個 matmul 派發的管線核心名稱（pipe.kernel，來自 WGSL 的 @kernel 標記）與 uniform（M、K、N、flags）。每格來源：核心名稱＝實際派發；轉置＝uniform 的 flags；次數＝一步內派發次數。

### S（每步 63 次矩陣乘，合計 2.22 MFLOP）

| M | K | N | 轉置 | 實際核心 | 每步次數 | 每步 FLOP（百萬） |
|---|---|---|---|---|---|---|
| 12 | 258 | 32 | 無 | matmul | 2 | 0.396 |
| 12 | 32 | 258 | transB | matmul | 1 | 0.198 |
| 258 | 12 | 32 | transA | matmul | 1 | 0.198 |
| 12 | 32 | 64 | 無 | matmul_vec4 | 4 | 0.197 |
| 32 | 12 | 64 | transA | matmul_vec4_ta | 4 | 0.197 |
| 12 | 64 | 32 | transB | matmul_vec4_tb | 4 | 0.197 |
| 12 | 32 | 32 | 無 | matmul_vec4 | 4 | 0.098 |
| 12 | 64 | 32 | 無 | matmul_vec4 | 2 | 0.098 |
| 12 | 32 | 64 | transB | matmul_vec4_tb | 2 | 0.098 |
| 64 | 12 | 32 | transA | matmul_vec4_ta | 2 | 0.098 |
| 32 | 12 | 32 | transA | matmul_vec4_ta | 4 | 0.098 |
| 12 | 32 | 32 | transB | matmul_vec4_tb | 4 | 0.098 |
| 12 | 32 | 16 | 無 | matmul_vec4 | 4 | 0.049 |
| 12 | 16 | 32 | 無 | matmul_vec4 | 4 | 0.049 |
| 12 | 32 | 16 | transB | matmul_vec4_tb | 4 | 0.049 |
| 32 | 12 | 16 | transA | matmul_vec4_ta | 4 | 0.049 |
| 12 | 16 | 32 | transB | matmul_vec4_tb | 4 | 0.049 |
| 1 | 12 | 32 | 無 | matmul_vec4 | 5 | 0.004 |
| 1 | 48 | 8 | 無 | matmul_vec4 | 2 | 0.002 |
| 1 | 24 | 8 | 無 | matmul_vec4 | 2 | 0.001 |

### M（每步 121 次矩陣乘，合計 277.07 MFLOP）

| M | K | N | 轉置 | 實際核心 | 每步次數 | 每步 FLOP（百萬） |
|---|---|---|---|---|---|---|
| 64 | 128 | 256 | 無 | matmul_vec4 | 8 | 33.554 |
| 128 | 64 | 256 | transA | matmul_vec4_ta | 8 | 33.554 |
| 64 | 256 | 128 | transB | matmul_vec4_tb | 8 | 33.554 |
| 64 | 128 | 128 | 無 | matmul_vec4 | 8 | 16.777 |
| 64 | 256 | 128 | 無 | matmul_vec4 | 4 | 16.777 |
| 64 | 512 | 128 | 無 | matmul_vec4 | 2 | 16.777 |
| 64 | 128 | 256 | transB | matmul_vec4_tb | 4 | 16.777 |
| 256 | 64 | 128 | transA | matmul_vec4_ta | 4 | 16.777 |
| 128 | 64 | 128 | transA | matmul_vec4_ta | 8 | 16.777 |
| 64 | 128 | 128 | transB | matmul_vec4_tb | 8 | 16.777 |
| 64 | 128 | 64 | 無 | matmul_vec4 | 8 | 8.389 |
| 64 | 64 | 128 | 無 | matmul_vec4 | 8 | 8.389 |
| 64 | 128 | 512 | transB | matmul_vec4_tb | 1 | 8.389 |
| 512 | 64 | 128 | transA | matmul_vec4_ta | 1 | 8.389 |
| 64 | 128 | 64 | transB | matmul_vec4_tb | 8 | 8.389 |
| 128 | 64 | 64 | transA | matmul_vec4_ta | 8 | 8.389 |
| 64 | 64 | 128 | transB | matmul_vec4_tb | 8 | 8.389 |
| 1 | 64 | 128 | 無 | matmul_vec4 | 9 | 0.147 |
| 1 | 512 | 16 | 無 | matmul_vec4 | 4 | 0.066 |
| 1 | 256 | 16 | 無 | matmul_vec4 | 4 | 0.033 |

### L（每步 121 次矩陣乘，合計 2484.01 MFLOP）

| M | K | N | 轉置 | 實際核心 | 每步次數 | 每步 FLOP（百萬） |
|---|---|---|---|---|---|---|
| 128 | 256 | 512 | 無 | matmul_vec4 | 8 | 268.435 |
| 128 | 2048 | 256 | 無 | matmul_vec4 | 2 | 268.435 |
| 256 | 128 | 512 | transA | matmul_vec4_ta | 8 | 268.435 |
| 128 | 512 | 256 | transB | matmul_vec4_tb | 8 | 268.435 |
| 128 | 256 | 256 | 無 | matmul_vec4 | 8 | 134.218 |
| 128 | 512 | 256 | 無 | matmul_vec4 | 4 | 134.218 |
| 128 | 256 | 2048 | transB | matmul_vec4_tb | 1 | 134.218 |
| 2048 | 128 | 256 | transA | matmul_vec4_ta | 1 | 134.218 |
| 128 | 256 | 512 | transB | matmul_vec4_tb | 4 | 134.218 |
| 512 | 128 | 256 | transA | matmul_vec4_ta | 4 | 134.218 |
| 256 | 128 | 256 | transA | matmul_vec4_ta | 8 | 134.218 |
| 128 | 256 | 256 | transB | matmul_vec4_tb | 8 | 134.218 |
| 128 | 256 | 128 | 無 | matmul_vec4 | 8 | 67.109 |
| 128 | 128 | 256 | 無 | matmul_vec4 | 8 | 67.109 |
| 128 | 256 | 128 | transB | matmul_vec4_tb | 8 | 67.109 |
| 256 | 128 | 128 | transA | matmul_vec4_ta | 8 | 67.109 |
| 128 | 128 | 256 | transB | matmul_vec4_tb | 8 | 67.109 |
| 1 | 128 | 256 | 無 | matmul_vec4 | 9 | 0.590 |
| 1 | 1024 | 32 | 無 | matmul_vec4 | 4 | 0.262 |
| 1 | 512 | 32 | 無 | matmul_vec4 | 4 | 0.131 |

### XL（每步 179 次矩陣乘，合計 25507.14 MFLOP）

| M | K | N | 轉置 | 實際核心 | 每步次數 | 每步 FLOP（百萬） |
|---|---|---|---|---|---|---|
| 256 | 512 | 1024 | 無 | matmul_vec4 | 12 | 3221.225 |
| 512 | 256 | 1024 | transA | matmul_vec4_ta | 12 | 3221.225 |
| 256 | 1024 | 512 | transB | matmul_vec4_tb | 12 | 3221.225 |
| 256 | 512 | 512 | 無 | matmul_vec4 | 12 | 1610.613 |
| 256 | 1024 | 512 | 無 | matmul_vec4 | 6 | 1610.613 |
| 256 | 512 | 1024 | transB | matmul_vec4_tb | 6 | 1610.613 |
| 1024 | 256 | 512 | transA | matmul_vec4_ta | 6 | 1610.613 |
| 512 | 256 | 512 | transA | matmul_vec4_ta | 12 | 1610.613 |
| 256 | 512 | 512 | transB | matmul_vec4_tb | 12 | 1610.613 |
| 256 | 2048 | 512 | 無 | matmul_vec4 | 2 | 1073.742 |
| 256 | 512 | 256 | 無 | matmul_vec4 | 12 | 805.306 |
| 256 | 256 | 512 | 無 | matmul_vec4 | 12 | 805.306 |
| 256 | 512 | 256 | transB | matmul_vec4_tb | 12 | 805.306 |
| 512 | 256 | 256 | transA | matmul_vec4_ta | 12 | 805.306 |
| 256 | 256 | 512 | transB | matmul_vec4_tb | 12 | 805.306 |
| 256 | 512 | 2048 | transB | matmul_vec4_tb | 1 | 536.871 |
| 2048 | 256 | 512 | transA | matmul_vec4_ta | 1 | 536.871 |
| 1 | 256 | 512 | 無 | matmul_vec4 | 13 | 3.408 |
| 1 | 2048 | 64 | 無 | matmul_vec4 | 6 | 1.573 |
| 1 | 1024 | 64 | 無 | matmul_vec4 | 6 | 0.786 |

## 十、XL 逐形狀 GPU 時間基線（時間戳，2026-11-29，HEAD 0f281d0d5）

量測：`scratchpad/mm/matmul_shape_bench.eval.js`，自開帶 timestamp-query 的裝置，每形狀暖機 1 次後量 10 次取中位數（核心時間，不含上傳與讀回）；每次包驗證錯誤範圍（0 個錯誤）；與 CPU 參考相對誤差全為 0。

- 2048³ 方陣實測天花板：**107.97 GFLOPS**（159.12 ms）。
- XL 矩陣乘形狀加總（每步）：**424.09 ms**（與文件既有 XL 約 295 ms 不一致，待查：本基線是每形狀獨立派發的核心時間，整步的派發組合與快取可能不同）。
- 「若每形狀都到天花板 90%」的理論省量：約 161.6 ms／步。**注意**：M=1 的形狀（GEMV 級）每次只有 0.26 MFLOP，耗時約 0.2–1 ms，主要是派發固定成本，不可能達到 90%，它們的省量數字不具意義，應排除。

| M | K | N | 轉置 | 核心 | 每步次數 | 中位數 ms | GFLOPS | 每步合計 ms |
|---|---|---|---|---|---|---|---|---|
| 512 | 256 | 1024 | transA | matmul_vec4_ta | 12 | 4.129 | 65.02 | 49.55 |
| 512 | 256 | 512 | transA | matmul_vec4_ta | 12 | 4.129 | 32.51 | 49.55 |
| 256 | 512 | 512 | transB | matmul_vec4_tb | 12 | 3.342 | 40.16 | 40.10 |
| 256 | 1024 | 512 | transB | matmul_vec4_tb | 12 | 3.277 | 81.92 | 39.32 |
| 256 | 512 | 1024 | 無 | matmul_vec4 | 12 | 3.146 | 85.33 | 37.75 |
| 1024 | 256 | 512 | transA | matmul_vec4_ta | 6 | 4.194 | 64 | 25.16 |
| 512 | 256 | 256 | transA | matmul_vec4_ta | 12 | 2.097 | 32 | 25.16 |
| 256 | 256 | 512 | transB | matmul_vec4_tb | 12 | 1.769 | 37.93 | 21.23 |
| 256 | 512 | 256 | transB | matmul_vec4_tb | 12 | 1.704 | 39.38 | 20.45 |
| 256 | 512 | 1024 | transB | matmul_vec4_tb | 6 | 3.342 | 80.31 | 20.05 |
| 256 | 512 | 512 | 無 | matmul_vec4 | 12 | 1.573 | 85.33 | 18.88 |
| 256 | 1024 | 512 | 無 | matmul_vec4 | 6 | 3.08 | 87.15 | 18.48 |
| 256 | 2048 | 512 | 無 | matmul_vec4 | 2 | 6.095 | 88.09 | 12.19 |
| 256 | 256 | 512 | 無 | matmul_vec4 | 12 | 0.852 | 78.77 | 10.22 |
| 256 | 512 | 256 | 無 | matmul_vec4 | 12 | 0.786 | 85.33 | 9.43 |
| 2048 | 256 | 512 | transA | matmul_vec4_ta | 1 | 8.258 | 65.02 | 8.26 |
| 256 | 512 | 2048 | transB | matmul_vec4_tb | 1 | 6.685 | 80.31 | 6.68 |
| 1 | 2048 | 64 | 無 | matmul_vec4 | 6 | 1.049 | 0.25 | 6.29 |
| 1 | 1024 | 64 | 無 | matmul_vec4 | 6 | 0.459 | 0.29 | 2.75 |
| 1 | 256 | 512 | 無 | matmul_vec4 | 13 | 0.197 | 1.33 | 2.56 |

## 十一、量測漂移：同一形狀在同一輪內耗時倍增（2026-11-29，HEAD 7db808890）

重複量測（`scratchpad/mm/shapes_repeat.json`，同一輪內每組各 3 次）：

| 輪次 | 原形狀 256×512×2048 tb | 序列切分 M/2 | N 切分 1024 | M/4 |
|---|---|---|---|---|
| 第 0 輪 | 5.374 ms | 2.687 | 3.342 | 1.704 |
| 第 1 輪 | 10.748 ms | 5.374 | 5.439 | 3.342 |
| 第 2 輪 | 13.238 ms | 6.685 | 6.619 | 3.342 |

結論：
1. **耗時隨時間倍增，而且所有形狀同步變慢**（原形狀 5.4→13.2 ms，約 2.5 倍），與形狀無關，判定為裝置層級的漂移（時脈或溫度降頻、或其他程序佔用 GPU）。
2. 同一輪內，原形狀與切分形狀的比例穩定（原形狀 ≈ 2 × 半寬形狀），所以**切分並沒有改善效率**。先前 6.7 ms 與 18.4 ms 的差異是漂移，不是形狀效應。
3. 因此，**先前所有整輪量測的絕對 GFLOPS 都受漂移影響**，包括 2048³ 天花板 108 GFLOPS 與 XL 逐形狀表（十、）與切分表（十一、之前的表）。這些絕對數字不可作為結論依據。
4. 之後的比較必須用交錯 A/B（同一輪內 A、B 輪流量，各多次），只比同輪的相對比值，並在每輪前後各量一次參考形狀（2048³）記錄漂移。

待辦：查漂移來源（同一台機器上其他 GPU 程序、溫度、電源狀態），在真正的量測前確認裝置穩定。

## 十二、總結（收束，2026-11-29）：證據與未驗證假設分開

### A. 已量到的證據（都標明 HEAD 與量測方法）

1. **整步時間（牆鐘，HEAD cf36ee32e，12 步中位數）**：S 13.9、M 26.9、L 93.7 ms。XL 未量整步。
2. **逐形狀 GPU 時間（時間戳，HEAD 0f281d0d5，每形狀 10 次中位數，驗證錯誤 0，相對誤差 0）**：
   - 2048³ 方陣：159.12 ms，約 108 GFLOPS（**此數字受漂移影響，見 B**）。
   - XL 矩陣乘形狀加總約 424 ms／步，與先前文件記錄的 295 ms 不一致，未查清。
   - 小形狀（M=1 的 GEMV）每次只有 0.2–1 ms，主要是派發固定成本，不應期待接近天花板。
3. **切分形狀（HEAD 7db808890，73 個）**：多數落在 85–110 GFLOPS（相對於同輪的參考，見 B）；標示「切分後退步」的形狀（256×512×2048 transB）在同一輪內前後不一致，**不能作為切分有效或無效的證據**。
4. **共用記憶體與變體（程式碼宣告，不是量測）**：平鋪、vec4、轉置版皆 64×64 瓦片、16×16 執行緒、4×4 暫存器、共用記憶體 8192 位元組；管線版 8704 位元組。全部低於預設 16384 上限。

### B. 漂移（已量到，原因未明）

- 同一形狀 256×512×2048 transB 在同一輪（約 81 個形狀、整輪單批）內由 5.37 ms 升到 13.24 ms；切分形狀同步變慢，判定為裝置層級漂移，與形狀無關（第十一節）。
- attn 在 6 輪交錯的短批次量測中未觀察到漂移（它的 XL 相對結論：最佳 2 頭、L 持平）。
- **因此**：整輪的絕對 GFLOPS 都不可靠；比較只能用同一輪內的相對比值，並在每輪前後量參考形狀。

### C. 未驗證的假設（不是結論）

- 漂移來源：可能是溫度／時脈降頻、同一台機器的其他 GPU 程序，或整輪持續負載。**未查證**。
- 「整步 XL 矩陣乘 424 ms 與文件 295 ms 的差異」：可能是逐形狀獨立派發與整步派發組合不同，也可能是漂移。**未查證**。
- 「切分能提升小形狀效率」：目前沒有可靠證據。**未驗證**。
- 瓦片與工作組大小對小形狀的影響：只有程式碼推算，**未用實驗量過**。

### D. 目前狀態

- 矩陣乘產品檔沒有改動；所有提交都只在設計檔與評估檔範圍內。
- 沒有可發布點。
- 後續若主線需要小形狀矩陣乘資料，會透過訊息再開工；在那之前不再主動做實驗。
