# 清單：cudaweb 推論與訓練核心優化（適應各級 GPU）

使用者 2026-11-17：「我希望推論、訓練的cudaweb是經過高度優化的，必須可以適應各種等級的gpu」。
起因：設定頁 GPU 基準（`bench_run.js`）顯示 cudaweb 矩陣乘比 ort-webgpu、ort-wasm 慢一個數量級（這台 Kepler 14 W：64x1024x1024 cudaweb 178 ms、ort-webgpu 21.9 ms、ort-wasm 9.4 ms）。查原因：`mm_ops.js` 是一個執行緒算一格、每格迴圈 K 次讀全域記憶體。已修（提交 `b8d681672`，平鋪核心，真 Chrome 同機 69.8→16.4 ms、398→33 ms、1192→78 ms，驗證頁自己的計時）。

**規則：一輪只在每一項都是 [x] 或 BLOCKED（附原因）時結束。** 做完一項就提交、勾掉；每項都要有「驗收」。回報只在全部做完時一次。語言：繁體中文，不夾英文縮寫。

## 現況盤點（2026-11-17，讀程式確認；「核心」＝WGSL 著色器）
| 核心 | 檔案 | 現況 |
|---|---|---|
| f32 矩陣乘（ONNX MatMul、基準的 cudaweb） | `mm_ops.js` | 已改平鋪（64×64、暫存器 4×4）。還沒有 f16／向量載入／依 GPU 分級的變體 |
| 矩陣乘（numba／cupy／torch 相容層、訓練步） | `gpu_core.js` `WGSL.matmul` | 16×16 平鋪、一個執行緒一格；還沒用暫存器分塊 |
| q8 反量化矩陣乘（Qwen 解碼的主力） | `infer_ops.js` `q8mm` | 一個執行緒一格，內層每個元素都在位元組裡取值、沒有平鋪、沒有 4 位元組點積 |
| q8 詞表頭 | `infer_ops.js` `q8lm` | 一個工作群組一列、逐 u32 讀 4 位元組、樹狀歸約，尚可 |
| 4 位元（MatMulNBits） | `matmulnbits_gpu.js` | 一個執行緒一格，內層每個元素都做除法、取模、取位元組；最慢的一種 |
| 注意力＋KV | `attn_gpu.js` | 一個執行緒算一個（詞元, 頭）：分數算三遍、解碼（S=1）只有 H 個執行緒（約 16）在工作，GPU 幾乎閒著 |
| 卷積 | `conv_ops.js` | 一個執行緒一個輸出元素 |
| 正規化、softmax、silu、rope、AdamW | `nn_ops.js` | 一個執行緒一個元素或一列（記憶體受限的運算，影響較小，但沒有融合） |
| 執行模型 | `nn_ops.js` `runWgsl` | 每個運算各自上傳、各自 submit、各自 mapAsync 讀回；沒有指令批次、沒有緩衝區池（只有 pipeline 快取與權重 WeakMap 常駐） |

## 分級的定義（不看廠牌名，看能力；每級都要能跑，高級只是更快）
探測來源：`adapter.limits`（`maxComputeWorkgroupStorageSize`、`maxComputeInvocationsPerWorkgroup`、`maxStorageBufferBindingSize`、`maxComputeWorkgroupSizeX`）、`adapter.features`（`shader-f16`、`subgroups`、`timestamp-query`）、`wgslLanguageFeatures`（`packed_4x8_integer_dot_product` 等）、adapter.info（只用來記錄與快取鍵，不用來做決定）。
- **低階**（像這台 Kepler 14 W）：沒有 f16、沒有 subgroups、共用記憶體 16 KiB、每群組 ≤256 執行緒。要求：平鋪＋小暫存器分塊（4×4 以內）、f32、不用 subgroup。這是「必須比 ORT 好或相當」的基準線。
- **中階**：有 `shader-f16` 或點積語言功能；共用記憶體 ≥32 KiB。多一個 f16 儲存／計算變體、較大平鋪（64×128）、向量（vec4）載入。
- **高階**：有 `subgroups`（或將來的矩陣指令）、共用記憶體 ≥48 KiB。多一個子群組歸約變體與 8×8 暫存器分塊、雙緩衝。
- **最低階／軟體 adapter**：維持現有「簡單核心」（逐格），確保一定能跑。
選擇器要純函式（輸入能力表、形狀、運算 → 變體編號），node 可測；結果與基準勝負寫進快取（鍵＝adapter 描述＋形狀區間），使用者可在設定頁看到並可強制指定變體。

## 記憶體空間的選擇（使用者 2026-11-17：「早期的 nvidia 的 gpu 要優化過，要自己選擇把記憶體放到 constant memory 或 texture」）
早期 NVIDIA（Kepler 這一代）的快取結構和新卡不同：唯讀資料走專用的唯讀／貼圖快取、所有執行緒讀同一個位址時走常數快取（廣播），一般全域讀取反而不一定快。WebGPU 沒有直接的「constant memory」或 `__ldg`，最接近的對應：
- **uniform 緩衝區**（`var<uniform>`，預設上限 `maxUniformBufferBindingSize` 64 KiB，要 16 位元組對齊，用 `array<vec4<f32>>`）：所有執行緒讀同一個值的小資料（解碼時的輸入向量 x、縮放值、偏置、rope 表、LoRA 小矩陣），驅動程式可以放進常數快取做廣播。超過上限就分段綁定。
- **取樣貼圖**（`texture_2d<f32>` ＋ `textureLoad`，`r32float` 或 `rgba32float`，不需要過濾功能；每邊上限 `maxTextureDimension2D`，超過就切成多張）：唯讀的權重矩陣、有二維局部性的存取（卷積的輸入、矩陣乘的 B），走貼圖快取；`rgba32float` 一次讀 4 個值等於向量載入。
- **唯讀 storage 緩衝區**（`var<storage, read>`，現況）與**共用記憶體**（工作群組內重用，現況的平鋪就是）。
這些都是「變體」，由 O1 的選擇器與 O9 的自動調校依「能力＋實測」決定，不是寫死：新卡的統一快取讓它們差不多，舊 NVIDIA 才可能有明顯差別；沒有量到好處的運算就不要換（保持簡單）。每個用到的變體都要有能力檢查（貼圖尺寸、uniform 上限不夠就不選）與退回路徑。

## 共用記憶體（工作群組記憶體）一律要用（使用者 2026-11-17：「gpu kernel 還要用 shared memory 快取跟加速運算」）
凡是「同一份資料被工作群組內多個執行緒重複讀」的核心，都要把那份資料先成塊搬進 `var<workgroup>`，再從共用記憶體讀，而不是每個執行緒各自讀全域記憶體。逐個核心的做法（不是只有矩陣乘）：
- **矩陣乘／q8mm／MatMulNBits**：A、B 平鋪塊進共用記憶體（矩陣乘已做）；解碼用的 GEMV：輸入向量 x 整段（或分段）搬進共用記憶體，所有執行緒共用；反量化的縮放值每區塊讀一次放共用記憶體。
- **注意力**：K、V 以「鍵的平鋪塊」搬進共用記憶體，群組內所有查詢（或同一個 KV 頭的多個查詢頭，GQA）共用同一塊；分數與線上 softmax 的暫存值放共用記憶體做歸約。
- **卷積**：輸入的二維平鋪塊（含邊界）搬進共用記憶體，濾波器權重也搬一份。
- **rmsnorm／softmax／歸約**：一列資料搬進共用記憶體後用樹狀歸約（不是每個執行緒各掃全列）。
- **訓練的矩陣乘（含轉置版）**：同上；轉置的存取用「共用記憶體裡轉置」避免全域記憶體非連續讀。
- 實作規則：搬入時相鄰執行緒讀相鄰位址（合併存取）；共用記憶體陣列的列寬補 1（避免 bank 衝突）並用實測確認有沒有好處；低階卡的共用記憶體預算是 16 KiB（`maxComputeWorkgroupStorageSize`），平鋪大小要由 O1 的選擇器依這個上限算；高階卡才用雙緩衝（搬下一塊的同時算這一塊）。
- 每個核心的變體說明裡要寫「用了多少共用記憶體」，選擇器依能力表檢查，超過上限不選。

## 項目
- [x] **O1m. 記憶體空間變體**（2026-11-17 進度：(a) x 放 uniform 已量：`scripts/eval/mem_space_check.html`，真 Chrome 純核心 K1024N3072 storage 0.465 ms 對 uniform 3.89 ms、K2048 0.87 對 8.34、K1024N1024 0.295 對 1.305 ⇒ **沒有好處，不採用**，結果一致（相對誤差 ≤3e-7）；(b) B 放 rgba32float 貼圖、(c) rope 表與偏置放 uniform 尚未做。｜原規格：在 `kernel_select.js` 的變體裡加「資料放哪裡」這個維度（storage／uniform／貼圖／共用記憶體暫存），並先做三個具體的：(a) 解碼用 q8mm／MatMulNBits／lm_head 的輸入向量 x 與縮放值放 uniform（分段綁定，x 是 K 個值，Qwen3-0.6B 的 K=1024 約 4 KiB，放得下）；(b) 矩陣乘的 B（權重）放 `rgba32float` 貼圖（平鋪核心用 `textureLoad` 讀 4 個值）；(c) rope 表、偏置放 uniform。每個變體：能力不足不選、node 假裝置測試、真 Chrome 對拍、同機計時（標硬體）。驗收：真 Chrome 同一張卡上每個變體逐元素一致；計時結果寫進 `cudaweb_optimize.result.json`，並寫明這台（Kepler 14 W）上哪個放法勝出、勝多少（沒有勝出就如實寫「沒有好處」，不要硬選）。
  - **O1m 結案（2026-11-18，intel xe-lpg，結果檔 `O1m_b_texture_B`、`O1m_c_uniform`、`mem_space_check`）**：(a) x 放 uniform：沒有好處；(b) B 放 rgba32float 貼圖：與 storage 逐位相同，M=1 simple 快 19–39%，但輸給已接的 split-K 與子群組，未接規則表；(c) rope 表與偏置放 uniform：逐位相同，沒有好處。三項都有對拍與同機計時；kernel_select 沒有加「資料放哪裡」的維度，因為沒有勝出者。
- [x] **O1. 能力探測與變體選擇器**（2026-11-17 完成：`renderer/src/gpu/kernel_select.js` 與 `kernel_select_test.js` 9 項通過；驗收為 node 測試，已滿足。目前變體表只列已實作的 matmul、q8mm；O4、O3、O5 加核心時要同步加進表。infer_ops 的 `q8mmVariant` 仍是獨立判斷，測試確認與選擇器一致，尚未改為呼叫選擇器。）：`renderer/src/gpu/kernel_select.js`（新）：`probeCaps(adapter, device)` → 能力表（上面列的 limits／features／語言功能，探不到的給保守預設）；`pickVariant(op, shape, caps, overrides)` → `{ id, tile, regBlock, useF16, useSubgroup, ... }`；覆蓋表可強制變體（測試與使用者用）。所有核心變體必須宣告「需要的能力」，能力不足的變體不會被選到。驗收：node 測試涵蓋三種假能力表（低／中／高）與強制覆蓋；低階一定回傳簡單或平鋪 f32 變體。
- [x] **O2. q8mm 優化（Qwen 解碼主力）**（2026-11-17 完成：`q8mm_dec`（M 任意、256 執行緒、共用記憶體 5 KiB）與 `q8mm_pf`（64×64 平鋪＋4×4 暫存器，共用記憶體 5 KiB）；`q8mmVariant` 選擇：N%4≠0 → simple，M<64 → dec，M≥64 → pf；真 Chrome（Kepler 14 W，`scripts/eval/q8mm_check.html`）12 個形狀全部與 q8mmRef 逐位相同（maxAbsDiff 0）；純核心時間每次派發：M=8 simple 5.7 ms／dec 0.8 ms；M=64 simple 44.3 ms／dec 5.8 ms／pf 4.1 ms；M=1 K1024 N1024 simple 0.78／dec 0.15 ms。pf 在 M=1、8 比 dec 慢，所以門檻設 64；（2026-11-17 補量：M=32 dec 2.985 ms 對 pf 4.13 ms，dec 仍快；M=64 起 pf 勝出，門檻 64 正確。）**未完成的部分**：端到端含上傳讀回約 12 ms（overhead 主導，要靠 O6 批次才看得出差別）；裝置後來因 simple 在 M=256 的 20 次派發超過 Windows GPU 逾時而丟失，之後 Chrome 的 WebGPU 介面卡回傳空值，M=256 與 pf 的覆蓋量測已於 2026-11-17 GPU 恢復後補做，見 `scripts/eval/cudaweb_optimize.result.json`。）：兩個變體：(a) 解碼用（M ≤ 8）：一個工作群組負責一小段輸出欄、沿 K 切給多個執行緒、一次讀整個 u32（4 個權重）、有 `packed_4x8_integer_dot_product` 時用 `dot4I8Packed`／`dot4U8Packed`、否則手動展開；工作群組內歸約。(b) 預填用（M 大）：平鋪＋暫存器分塊。驗收：真 Chrome 對現有 `q8mmRef` 逐元素一致（整數累加，必須逐位相同）；同機計時 8 個詞元解碼的 q8mm 部分，標硬體；低階路徑不需要點積功能也能跑。
- [x] **O3. MatMulNBits 優化**（2026-11-17 完成：解碼 `matmulnbits_dec`（M≤8）與預填 `matmulnbits_pf`（M>8，16×16 塊、128 k 分塊，共用 9.25 KiB）；真 Chrome 三個變體所有形狀 T1、相對誤差 ≤1.3e-6；端到端計時 M=8 dec 17.2 ms 對 pf 19.3 ms，M=16 起 pf 勝（17.9 對 20.2），門檻與實測一致；結果寫在 result.json。純核心計時尚未量，端到端被上傳蓋過一部分。｜早先的紀錄：真 Chrome 已驗證解碼變體：6 個形狀全部 T1、相對誤差 ≤3.2e-7；M1 K1024 N3072 dec 15.4 ms 對逐格版 23.6 ms（牆鐘，只標這台）。仍未完成：預填平鋪變體。｜以下為原始說明：解碼變體 `matmulnbits_dec` 寫好（256 執行緒、16 欄×16 條 lane、A 的 256 個 k 搬進共用記憶體、縮放值每字一次、歸約經共用記憶體，共用 2 KiB）；M≤8 走它。node：索引數學的 JS 模擬與參考版相對誤差 ≤1e-5（五個形狀），假裝置走 T1，`matmulnbits_dec_test.js` 9 項通過。**未完成**：①預填（M 大）平鋪變體，目前 M>8 仍走逐格版；②真 Chrome 驗證待介面卡恢復，驗證頁 `scripts/eval/matmulnbits_dec_check.html`（讀 `window.__out`，cases 的 `pass` 全 true）；③計時「比現況快」尚未量。）：反量化搬到區塊層級（每 32 個權重一個縮放值，讀一次）、一個工作群組處理多個輸出欄、每個執行緒一次處理 8 個 nibble（一個 u32）；解碼（M 小）與預填（M 大）兩個變體。驗收：真 Chrome 對 `matmulnbits_ref` 相對誤差 ≤1e-5（f32 累加）；同機計時比現況快（標硬體）。
- [x] **O4. 注意力優化**（2026-11-17 真 Chrome 已驗證：`attn_flash_check.html` 6 個形狀全部 T1、相對誤差 ≤1.1e-6；解碼 S=1 past512 H16 Hkv8 hd128 flash 20.3 ms 對 attn 158.5 ms；預填 S=16 flash 12.8 ms 對 attn 18.0 ms（牆鐘含讀回，只標這台）。結果在 `scripts/eval/cudaweb_optimize.result.json`。｜以下為原始說明：2026-11-17：`attn_gpu.js` 新增 `attn_flash`（分塊線上 softmax，64 執行緒、共用記憶體 sc 1 KiB，預填與解碼共用；hd 須為 64 的倍數且 ≤512，否則保底 `attn`）；`flashRef` 的 JS 版與 `attnCore` 在五個形狀（含 GQA、past>0、跨 256 邊界、hd 128/256）相對誤差 ≤1e-5；假裝置走 T1。`attn_flash_test.js` 9 項通過。**真機驗證待做**：desktop-app 資料夾 `python -m http.server <埠>`，Chrome 開 `scripts/eval/attn_flash_check.html`，讀 `window.__out`，判準 cases 的 `pass` 全為 true 且 `time` 標硬體。）：解碼（S=1）：一個工作群組負責一個（頭），群組內執行緒分攤「鍵」維度做線上 softmax（一遍：最大值與分母一起更新）、再分攤 hd 做加權和，工作群組歸約；預填（S 大）：每個（詞元, 頭）一個群組、鍵維度平鋪、線上 softmax。分數只算一遍。驗收：真 Chrome 對 `attn_ops` 參考相對誤差 ≤1e-5，涵蓋 GQA（Hkv<H）、past>0、S=1 與 S>1；同機計時（標硬體）。
- [x] **O5. 矩陣乘再優化＋共用**（2026-11-18 完成；f16 為 BLOCKED：本機介面卡無 shader-f16，核心已寫、標待驗證。進度：①共用核心完成：`gpu_core.js` 的 `mmTileWgsl` 同時供 `WGSL.matmul` 與 `mm_ops` 平鋪版，未另開模組（gpu_core 是 UMD 嵌入，不能 require）；②轉置（AᵀB、ABᵀ、AᵀBᵀ）用 p0 旗標，真 Chrome `scripts/eval/mm_tile_check.html` 23 項逐位相同、負對照相對誤差 1.50；③f16 核心已寫，本機無 shader-f16，標「待驗證」；④vec4 變體完成：不轉置、K 與 N 為 4 的倍數時 wgMatmul 自動選用；真 Chrome 逐位相同，同機計時 512×1024×3072 約 78–87 ms 對純量平鋪 110–129 ms（快約 25–30%），512×1024×1024 約 32 ms 對 41–54 ms，64×1024×1024 兩者持平約 16 ms；⑤f16 BLOCKED（無 shader-f16，待有此功能的機器驗證）。數字與 result.json 的 matmul_tiled_* 一致。）：`gpu_core.js` 的 `WGSL.matmul``gpu_core.js` 的 `WGSL.matmul`（numba／cupy／torch 相容層與訓練步用）改用 `mm_ops` 的平鋪核心（抽成共用模組，兩邊 import 同一份）；加 f16 變體（需要 `shader-f16`，儲存 f16、累加 f32）與 vec4 載入變體；依 O1 的選擇器選。轉置版（訓練的反向：`AᵀB`、`ABᵀ`）用同一份核心的索引參數，不另寫一份。驗收：真 Chrome 各形狀（含非平鋪倍數、批次、窄、轉置）對 CPU 參考相對誤差 ≤1e-6（f32）／≤1e-3（f16）；強制每個變體都跑一遍（同一張卡上用覆蓋表模擬各級）。
- **O6 最後一步（第十一段，假裝置計次）**：`renderer/src/gpu/qwen_gpu_submit_count.test.js` 用記錄型假裝置跑真的 `createGpuEngine().step()`：一步 submit＝L+1（L=1、3），兩步＝2×(L+1)，3 項通過。**未用真模型驗證**（真 Qwen3-0.6B 權重載入太重，如實標示）。原先的 BLOCKED 改為此項。
- BLOCKED **O6 的最後一步**（2026-11-18 第九段，程式證據）：`qwen_gpu.stepOnce` 本來就是「每層一次 submit」（每步 L+1 次：28 層各一個 command encoder＋lm_head／argmax 那一段；每 4 層等一次完成，註解寫明是為了舊顯卡不被判定卡死），**不是**每運算一次。所以真 Qwen 的「每層一次」計次不需要改程式；BLOCKED 的原因是「用真 Qwen3-0.6B 權重在 Chrome 量 submit 次數」需要載入模型，本輪沒做。
- [ ] **O6. 執行模型：指令批次與緩衝區池**（2026-11-18 第九段補充：批次新增 `quantizeDyn`（動態量化整段在 GPU：兩個工作群組核心求 min／max、算 scale／zp，第二段逐元素量化成 i32）。真 Chrome `scripts/eval/o6_quant_check.html` 5 個案例全部通過：整批 1 次 submit，xq 逐元素與參考版相同（0 個不一致），scale 相對誤差 ≤1e-6（GPU 的 f32 除法比參考版 f64 再 fround 相差 1 ulp）。之後又加 `q8mmBatched`（infer_ops，dec／pf／simple 三個核心的批次版，scale 從 GPU 讀）：真 Chrome `scripts/eval/o6_q8_batch_check.html` 四個形狀全過，整批 1 次 submit，相對誤差 0～1.3e-7。再加 `attnCoreBatched`（attn_gpu，flash 與保底兩個核心）：真 Chrome `scripts/eval/o6_attn_batch_check.html` 三個形狀全過，每案 1 次 submit，相對誤差 1e-7～1e-6。再加 `matmulNBitsBatched`（matmulnbits_gpu，dec／pf／simple）：真 Chrome `scripts/eval/o6_nbits_batch_check.html` 四個案例全過，每案 1 次 submit，相對誤差 1e-7～5e-7。**O6 還沒完成的部分**：真 Qwen 區塊還沒用批次版串成一層（q8mm、注意力、MatMulNBits 與 rmsnorm、rope、silu 放在同一個 submit），所以「每層一次 submit」還沒對真模型量；這一步要在 qwen_gpu 的層迴圈接線後才能量。）（2026-11-18 進度：批次新增 matmul（K、N 為 4 倍數走 vec4 版，否則純量，與 gpu_core 共用核心）；真 Chrome `scripts/eval/batch_layer_check.html`：rmsnorm→matmul→rope→matmul→silu→matmul 這串「層形」運算，批次 1 次 submit 對逐運算 6 次，兩個形狀（d=64 與 d=50）皆與逐運算逐位相同，牆鐘中位數 4.0 ms 對 24.5 ms（只標這台）。**未完成**：真的 Qwen 區塊（注意力、q8mm、MatMulNBits 等）還沒接進 createBatch，所以「每層一次 submit」還沒對真模型量。以下為 2026-11-17 進度：node 部分完成，`renderer/src/gpu/gpu_pool.js`（池＋管線快取）接進 `nn_ops.createBatch`；讀回用池的暫存緩衝區；`gpu_pool_test.js` 7 項、`nn_ops_test.js` 36 項通過。**未完成**：真 Chrome 跑一層 Qwen 區塊的 submit 計次與逐位比對（待 WebGPU 介面卡恢復，驗證指令見 O10）；`createBatch` 目前只涵蓋 rmsnorm、softmax、silu、rope，matmul 還沒進批次。）：`nn_ops.runWgsl` 之上加「一個 submit 跑一串運算」的批次介面（一層 Transformer 的運算編進同一個 command encoder，中間結果留在 GPU，最後才讀回）；暫存緩衝區池（依大小分桶、用完歸還，不每次 createBuffer／destroy）；讀回改用環狀暫存（不每次建立 MAP_READ 緩衝區）；`Float32Array.from` 不必要的複製全部去掉。驗收：node 假裝置測試涵蓋批次與池（歸還、重用、上限）；真 Chrome 跑一層 Qwen 區塊，submit 次數從每運算一次降到每層一次（計次證據），結果與原本逐位相同。
  - O6 進度（2026-11-18 第十三段，程式證據）：`qwen_gpu.stepOnce` 本來就是每層一次 submit（L+1 次／步），`qwen_gpu_submit_count.test.js` 3 項與既有 `qwen_gpu_*.test.js`（gate 12、lifecycle 26、plan 18）全部通過。因此「批次層」若只是換成 `nn_ops.createBatch` 串同一層，submit 次數不會再減少（仍是 1 次／層），本段沒有新增重複的程式路徑。真正還能減的是每步 L+1 → 1，但 `stepOnce` 的註解指出那是為了舊顯卡不被 Windows 判定卡死（DXGI_ERROR_DEVICE_HUNG），需要真 GPU 量測才能決定，node 假裝置無法驗證。**仍未完成**：真 Chrome 與真 Qwen3-0.6B 權重下的 submit 計次與耗時；本項維持未勾。
- [~] **O7 進度（2026-11-18 第九段）**：①程式證據：生產引擎已有 `qk`（RoPE＋QK 正規化＋寫 KV，融合）、`silu`（gate×up 融合）、`add`（殘差）；`rms`、`quant` 仍是獨立派發。②新增 `rmsQuantFused`（nn_ops，單列 RMSNorm＋動態量化一次派發）。**拆開量（第十一段）**：rmsnorm 並行化 0.780 → 0.220 ms／鏈（約 3.5 倍）；融合（3 派發 → 1 派發，兩者都並行）0.220 → 0.109 ms（約 2.0 倍）；總計 7.1 倍。結果在結果檔 `fusion_O7_split_2026_11_18`。真 Chrome `scripts/eval/o7_rmsq_check.html`：正確性通過（q 不一致 0、y 相對誤差 7e-8、1 次 submit）；計時（64 次重複、同一批次、牆鐘含讀回，只標這台）：串列 rmsnorm＋quantizeDyn 每鏈 0.82 ms（3 次派發）、融合 0.13 ms（1 次派發）。**注意**：基準的 rmsnorm 是每列一個執行緒串列掃描（很慢），所以這個 6 倍混了「並行化 rmsnorm」與「融合」兩個效果，還沒分開量。③**未做**：把融合核心接進生產引擎（要在真 Qwen 上驗證，本輪沒做）；卷積融合與 softmax 線上版未做。
- [~] **O7 進度（2026-11-18 第十二段，node 部分）**：新檔 `renderer/src/gpu/fused_ops.js`（WGSL＋CPU 參考版＋批次介面）與 `fused_ops_test.js`（11 項通過）。四組融合，各與同批次內的未融合組合比對（假裝置、相對誤差 ≤1e-6、一次 submit）：①silu×up（`fused_silu_mul`，1 次派發，對 silu＋乘法 2 次）；②RMSNorm＋動態量化單列（`rmsq_fused`，即 nn_ops 既有 `WGSL_RMSQ_FUSED`，這次補上 `@kernel` 標記與參考版，1 次，對 rmsnorm＋qdyn_stats＋qdyn 3 次；q 精確相等，與既有 `infer_ops.quantizeDynamicRef` 規則一致）；③RoPE 併進 QKV（`rope_qkv_fused`，1 次，對 rope(q)＋rope(k)＋copy(v) 3 次）；④線上 softmax（`softmax_online`，單趟求最大值與分母，對既有 softmax；含 ±300 極端值）。`gpu_fakes.js` 新增上述核心的假裝置分派；`nn_ops.js` 只加 `@kernel` 標記與匯出 `WGSL_RMSQ_FUSED`。既有測試未退步（nn_ops 37、gpu_pool 7、infer_ops 8、attn_flash 9、matmulnbits_dec 13）。**未完成（不要當成已完成）**：①WGSL 在真 GPU 上未驗證，這台沒有 CUDA，也沒有真 Chrome 跑過這四個核心；②沒有接進生產引擎（`qwen_gpu.js` 已有融合的 `qk`（RoPE＋QK 正規化）與 `silu`（gate×up）；本段新增的 rope_qkv 與 rmsq 還沒接線）；③**沒有任何計時**，融合「比較快」的說法不成立，只有派發數的差異（數字是程式計數，不是量測）；④RoPE 在真 GPU 上用 f32 算角度 `t·10000^(−2i/hd)`，位置大時角度誤差可能讓相對誤差超過 1e-6（與既有 `WGSL_ROPE` 相同的風險，生產 `qk` 用查表避開）；⑤RoPE 融合版沒有位置偏移（與參考版 `ropeRef` 一致，從 0 起算），要用在解碼 KV 快取時需加 `past`；⑥卷積融合未做。
- [~] **O7 進度（2026-11-18 第十三段，接線與計次，node）**：qwen_gpu 的 RMSNorm＋動態量化融合（`rmsq1`）本來就接在層迴圈、預設開（`fuseRmsQuant !== false`，只在解碼 M=1）；本段新增 `qwen_gpu_fuse_count.test.js` 4 項通過：解碼每步派發數開啟比關閉少 2L（L=1、3 各驗），預填 M=3 兩者相同，預設＝明確開啟。既有 `qwen_gpu_gate` 12、`lifecycle` 26、`plan` 18、`submit_count` 3、`fused_ops_test` 11 全部通過。**rope_qkv_fused 不接**：qwen_gpu 的 `qk` 核心已在一次派發內做完 q／k 的 qk-norm、RoPE、寫 KV，v 直接複製，等同 rope_qkv_fused 的範圍，再接只會重複；rope 精度：cos／sin 表在主機端以 f64 算好再存 f32，核心內不累積 f32 角度，大位置沒有額外精度風險；位置偏移用 `st.past`，qk 與 attn 同一個來源，一致。**未驗證**：node 無 WGSL 執行環境，位元相同只在真 Chrome 合成模型驗過（commit 46578908a 的紀錄），未用真 Qwen3 模型；真 GPU 計時未做。O7 維持未勾。
- [ ] **O7. 融合與其他核心**：rmsnorm＋後續矩陣乘的輸入縮放、silu×乘法（gate×up）、rope 併進 QKV 後處理；卷積改「im2col＋平鋪矩陣乘」或直接平鋪卷積（依 O1 選）；softmax 線上版。驗收：每個融合核心對未融合版本逐元素一致（相對誤差 ≤1e-6）；真 Chrome 同機計時（標硬體）。
- [~] **O8 進度（2026-11-18，node 部分）**：新檔 `renderer/src/gpu/train_fused.js`：①融合核心 `adamw_accum`，一次派發完成 K 個微批次梯度的平均（累加再乘 1/K）與 AdamW 更新；②`adamStepFused`：一步所有 LoRA 矩陣攤平，一次派發、一次回讀（原本逐矩陣、每個核心各自回讀）；③`pickForwardPrecision`：有 shader-f16 選 f16、否則 f32，永不回 cpu。數值界線：以 f64 為真值、f32 逐運算模擬（與 WGSL 同序），|Δp_f32−Δp_f64| ≤ (K+10)·2⁻²⁴·(|p|+|Δ|+lr)，測試確認在界線內。踩到的坑：1−b2 若在 f32 內算有約 3e-5 相對誤差，已改由主機以 f64 算好傳入 omb1／omb2。測試 `train_fused_test.js` 8 項通過（假裝置；含一步只派發一次、無 GPU 降級到 cpu-js）；20 步 loss 假裝置最差相對差 1.4e-8（只換 AdamW 路徑，前向仍是 CPU f64）。**未完成、故不勾**：①真 Chrome 20 步與每步時間未量（這台沒有 CUDA，Intel iGPU 上的真 Chrome 也還沒跑）；②前向與反向仍逐 matmul 回讀，訓練步內不逐運算讀回只做到優化器這一段；③交叉熵仍在 CPU；④LoRA 矩陣乘尚未確認走 O5 的轉置核心；⑤f16 前向核心沒有接進訓練，只有能力分支。
- [ ] **O8. 訓練路徑**：LoRA／AdamW／交叉熵等用 O5 的平鋪與轉置核心；AdamW 與梯度累加融合成一次派發；前向可用 f16（有 `shader-f16` 時）、主權重與累加維持 f32；訓練步內不做逐運算讀回。驗收：真 Chrome 20 步訓練 loss 對 CPU f64 最差相對差不比現在（見 `docs` 內 I 項結果）差；同機每步時間（標硬體）。
- [x] **O9. 自動調校與快取**（進度 2026-11-18：node 部分完成。`kernel_select.js` 的 `cacheKey`／`capsHash`／`pickWithCache`／`chooseWinner`，`kernel_select_test.js` 14 項通過。新增 `renderer/src/gpu/kernel_race.js`：`race()`（每個停止點先讓出執行緒、2 秒預算、一次量測若會超時就不開始、可取消、每變體 3 次取中位數、驗證先於計時）與 `createKernelRace()`（localStorage 包裝，全部 try/catch，讀寫失敗退回記憶體；能力雜湊變了就刪掉同 adapter 的舊結果；強制覆蓋、重跑、恢復預設、`describe` 給設定頁用），`kernel_race_test.js` 24 項通過（假時鐘、假裝置、假儲存）。**未完成**：瀏覽器端接上真 GPU 計時（裝置的 `run` 實作）、設定頁兩處的 UI（本次未動 floating-assistant.js 與設定頁）、真 Chrome 跑一次的結果（未做）。本項維持未勾。注意：與 G4 的 `variant_race.js` 有重疊的競賽迴圈與快取，接線時要決定保留哪一套。）；2026-12-01 狀態（L0-3／L1-5）：驗收頁已改讀 gpgpu 子模組（renderer/src/gpgpu，經 layout.json 解析），node 載入測試通過；真 Chrome 競賽未執行（本機靜態伺服器未能啟動，待驗證，指令見 D 項）；cudaweb_optimize.result.json 未寫入（沒有實測結果，不寫假資料）。驗收未達成，本項不勾。；2026-12-01 更新：真 Chrome 已跑一次（Intel Xe-LPG，64×1024×1024，單一頁面載入，驗證全過，勝者 mm_vec4_f32 中位數 0.486 ms；mm_tiled_f32 2.15 ms、mm_simple_f32 3.68 ms；結果見 scripts/eval/cudaweb_optimize.result.json 的 o9_race_check_2026_12_01）。驗收第三條「結果顯示在設定頁」未達成：窗格以 adapter floating-assistant 與預設能力表建快取，查不到 mm_ops 的勝者（C 項），所以本項不勾。；2026-12-01（窗格對接）：窗格與 mm_ops 改用同一組快取鍵來源（mm_ops.getMatmulTuneContext：adapter＋能力表；快取鍵函式同為 kernel_select.cacheKey），每次重畫重讀快取，重跑接 mm_ops.rerunMatmul；node 測試 kernel_tune_ui 26 項（含鍵一致、勝者顯示）通過。真 Chrome：評估頁 o9_pane_check.html 跑完競賽後，窗格資料路徑顯示勝者 mm_vec4_f32 與中位數（result JSON 的 o9_pane_check_2026_12_01，截圖 ai-tempo9_pane_check_chrome_2026-12-01.jpg）。驗收未全達成，本項不勾：真 FA 設定頁的按鈕（強制、恢復預設、重跑點擊）未在 Chrome 執行。；2026-12-01（真應用按鈕）：真桌面版 Electron 點過重跑（勝者出現、派發改用勝者）、強制指定（來源顯示「強制指定」）、恢復預設（回到規則、派發回規則）：13/13 斷言通過，截圖 ai-temp/o9-shots/，結果見 result JSON 的 o9_app_buttons_2026_12_01。缺口：強制指定只影響窗格顯示與快取覆蓋，派發端仍用勝者（mm_ops 派發未讀強制覆蓋，需改 js-gpgpu 子模組）。驗收未全達成，本項不勾。；**2026-12-01 驗收達成，勾選**。證據：①node：kernel_race 25、kernel_select 16、kernel_tune_ui 26、gpu_race_device 8、mm_rerun 7；js-gpgpu ops/mm_force_test 11（強制優先、取消、不適用、無對應核心、壞儲存）。②真 Chrome：競賽一次（84925c3e7，勝者 mm_vec4_f32）；窗格資料路徑顯示勝者與中位數（73deaa70d，ai-temp/o9_pane_check_chrome_2026-12-01.jpg）。③真桌面版 o9_kernel_tune_buttons：16/16；重跑後實際派發＝勝者、強制後實際派發＝被強制變體（mm_ops.matmul lastKernel）、恢復後＝規則；截圖 ai-temp/o9-shots/，結果 result JSON 的 o9_force_dispatch_2026_12_01。子模組 js-gpgpu 1.12.0 b4ee1d2（62a1c36 1.13.0 含之）。
  - **整合進度（2026-11-18，node）**：①競賽引擎單一來源：`kernel_select.raceVariants`（commit dd1f76d79），`kernel_race.race` 與 `variant_race.race` 都只做轉接，兩邊測試維持通過（kernel_race 25、variant_race 9）。行為差異：引擎加了「下一次量測若會超預算就不開始」的預測（比舊版嚴格）。②瀏覽器端計時裝置：`renderer/src/gpu/gpu_race_device.js`（commit 6b9d4a84e），`createRaceDevice`（run＝暖機後計時、verify＝對 CPU 參考的相對誤差）、`createTimer`／`browserTimer`（performance.now＋queue.onSubmittedWorkDone，可注入），node 8 項通過（假 GPU）。③設定頁資料介面：`kernel_race.snapshot(shapesByOp)`（commit 6fd03558b），純資料、可 JSON 序列化；describe／force／unforce／rerun／reset 不變。
  - **設定頁接線（2026-11-18，node）**：`floating-assistant.js` 的 `_kernelTuneControls()`，掛在 AI 助理設定的 `ai` 分組窗格「運算變體（自動調校）」（`kernel-tune`）。每個運算列出目前變體、來源（規則／強制／快取）、快取中位數、可強制指定（下拉，「自動（規則）」即取消）、恢復預設。「重跑」按鈕停用（沒有真 GPU 裝置，屬 B 項）。嵌入 `FA_KERNEL_TUNE_SRC`（kernel_select＋kernel_race，由 `scripts/embed-code-ui.js` 的 KTUNE 區塊產生，`web-lazy/chunks/ktune.js` 同步）。`scripts/kernel_tune_ui.test.js` 17 項通過；kernel_race 25、kernel_select 16、vlm_core 178、desktop-only 20 項通過。
    - **未做，須決定**：桌面版設定頁（`bootstrap.js` 的 `desktop` 分組）沒有掛這個窗格，也沒有 poseGpu 開關。該處註解記載 GPU 相容層刻意只放一處（重複掛載曾讓使用者分不清），所以這次沒有重複；若要兩處都有，需要先決定要改掉那個註解的決定。
    - **未驗證**：網頁版（web-lazy）未實際載入 ktune 區塊；`FA_KERNEL_TUNE_SRC` 若尚未載入，窗格會顯示「不可用」而不會出錯。真 Chrome 也未跑過。
  - **未完成（本項仍不勾）**：A. 快取合一已完成（commit 96b5573a6）：唯一持久化層是 `kernel_select.createWinnerCache`（單一 localStorage 鍵 `cudaweb.kernel_race.v1`，kernel_race 與 variant_race 共用）。舊的 IndexedDB 勝者不再讀寫，依規則忽略（缺了會重新競賽）。真瀏覽器上的 localStorage 行為尚未驗證。
  - B. 變體計時已接進 mm_ops：`raceMatmul` 對每個真矩陣乘變體用 coreJob 計時、驗證對 CPU 參考，勝者寫入快取；派發第一次用規則，之後用勝者（O14b 測試通過）。它沒有改走 `gpu_race_device`：後者的簡單計時會取代 mm_ops 已校正的核心時間，刻意不換，所以 `gpu_race_device` 仍未被呼叫。重跑：`mm_ops.rerunMatmul`（617d85a04）先清舊勝者再重競賽；`mm_ops.getMatmulTuneContext()` 給窗格建快取用的 adapter 與 caps。
C. 設定頁窗格已存在（2b362e05f、7f0112d0e，AI 助理設定 ai 分組），窗格檔不在 gpu 範圍，尚未改，待窗格端修正：①窗格用 adapter `floating-assistant` 與預設能力表建快取，查不到 mm_ops 的勝者，應改用 `getMatmulTuneContext()`；②`faKernelTuneRows` 寫死 `canRerun: false`，應改讀 snapshot 的 canRerun／rerunHint，並在有 GPU 時傳 rerunnable、重跑呼叫 `rerunMatmul`；③嵌入清單（scripts/embed-code-ui.js）目前只有 kernel_select、kernel_race，窗格要用的 mm_ops 接線需重新產生嵌入包。
D. 真 Chrome 驗收：頁面已寫（`scripts/eval/o9_race_check.html`，b9742d9e1；一次一個形狀，走產品路徑 `mm_ops.startMatmulRace`），**尚未在 Chrome 執行，標為待驗證**。原因：本機預覽伺服器的開啟被自動模式拒絕，無法在這個 session 起 HTTP 服務（頁面必須經 HTTP 才能 fetch 原始檔）。執行方式（在儲存庫根目錄）：

```bash
python -m http.server 8792
```

然後在 Chrome 開 `http://localhost:8792/desktop-app/scripts/eval/o9_race_check.html?M=64&K=1024&N=1024`，結果在 `window.__out`（含 adapter 資訊、各變體中位數、勝者、略過與驗證失敗、之後派發會用哪個）。換形狀改 M／K／N，每次只跑一個。

E. 桌面版設定頁：結案，不另掛。刻意只放一處（AI 助理設定的 `kernel-tune` 窗格）；`renderer/bootstrap.js` 的註解已說明 GPU 相容層不在桌面版設定重複掛載，同一政策套用於運算變體窗格。E. 既有失敗已修（commit 8f2a8f9d3）：q8mm 選擇表補齊 infer_ops 的自動規則變體（decr8、decr4f、decr2f、pf8x4 等），M×N×K 共 525 組合與 infer_ops.q8mmVariant 一致；kernel_select_test 全過（16 項，exit 0）。原本的失敗在目前樹上可重現（exit 1），不是環境差異。各 *_test.js 的 runner 在有失敗時仍印出「N 項通過」，因此「14 項通過」不代表全過，要看 exit code。：`bench_core.js` 已有基準；加「變體競賽」：第一次遇到（adapter、運算、形狀區間）時，在合理時間內（≤2 秒、背景、可取消）各變體各跑 3 次取中位數，勝者寫進快取（localStorage，鍵含 adapter 描述與能力表雜湊，能力變了就失效）；使用者可在設定頁（兩處：AI 助理設定與桌面版設定頁，同步）看到每個運算目前用哪個變體、可強制指定、可重跑、可恢復預設。預設只用選擇器的規則；調校預設開但絕不擋住第一次使用（先用規則的變體，調校完下次才換）。驗收：node 測試涵蓋快取鍵、失效、強制覆蓋；真 Chrome 在這台上跑一次，結果顯示在設定頁。
- [x] **O10. 各級模擬驗證**（2026-11-18 完成「結果列」：`scripts/eval/cudaweb_optimize.result.json` 的 `o10.rows` 共 15 列，每列狀態只有「通過（有證據檔案）」或「待驗證（原因）」：覆蓋表 6 個變體（mm_simple／tiled／vec4、q8mm simple／dec／pf）全部通過並附頁面；infer_ops 實際在用、但不在覆蓋表的 q8 變體 6 個，4 個通過、2 個（decr4f、decr2f）待驗證；mm_ops 整數矩陣乘、f16、子群組共 3 個待驗證。時間與誤差只取自已入庫頁面或清單已記錄條目，不重新編造，硬體都標 Kepler GT 720。另加 node 假裝置 `scripts/eval/cudaweb_o10_fake_check.js`：6 個覆蓋表變體 × 4 組假能力表，強制指定 24／24、自動選擇 8／8 正常（只驗選擇邏輯，無時間無誤差）。**如實的缺口**：（1）覆蓋表與 infer_ops 不同步，`kernel_select_test.js` 的一致性測試在 HEAD 即失敗（O9 的 E 項，未處理）；（2）f16、子群組的實機驗證頁尚未寫（mm_tile_check.html 第 4 段只記錄狀態）；（3）本輪在 Intel iGPU 機器沒有 GPU 量測，所有真機數字來自清單既有記錄。）驗收：結果檔每個變體有「通過」或「待驗證（原因）」。因為只有一張真卡（低階），用 O1 的覆蓋表在同一張卡上強制每個變體（含需要 f16 或 subgroups 的，若這張卡不支援就用軟體 adapter 或標「待有該能力的機器驗證」並寫好驗證頁與指令），每個變體都要過各自的對拍；結果寫進 `scripts/eval/cudaweb_optimize.result.json`（含硬體、能力表、每個變體的誤差與時間）。驗收：結果檔每個變體有「通過」或「待驗證（原因）」。
- [ ] **O11. 建置與整合**：`node scripts/embed-code-ui.js`、`node build-assistant.js`、`node scripts/build-web-lazy.js`、動到的 node 測試全過；設定頁基準（`bench_run.js`）顯示優化後的 cudaweb 數字；`git status` 沒有未提交來源（web-lazy 的 CRLF 差異不算）。不發布，管理者核對後發布。
  - **O11 再重跑（2026-11-18，R5 之後）**：`embed-code-ui`、`build-assistant`、`build-web-lazy` 全部 exit 0；`renderer/src/gpu` 與 `renderer/src/vlm` 的 node 測試 75 個檔案中 74 個通過。兩個既有失敗都不是這一輪造成：`gpu/infer_ops_test.js` 的「onnx_lite：讀自製的最小 protobuf」（onnx_lite 的 parseModel 已回傳 `{graph}`，測試仍讀 `m.inits`，來自另一個 session 的 commit ffbd0462d，未修）；`scripts/gpu-mem-settings.test.js` 的 1 項文字檢查。**仍未勾**：`bench_run.js` 的設定頁基準未在真 Chrome 設定頁驗證。

## 怎麼做才不浪費
- 先讀 `docs/HANDOFF.cudaweb-inference.md` §8 的程式地圖，用 Grep 定位，不要整檔讀 `floating-assistant.js`。
- 每個核心的做法：CPU 參考（已有）→ node 假裝置測試（核心名稱辨識）→ 真 Chrome 驗證頁（照 `scripts/eval/mm_tiled_check.html`：起 `python -m http.server <埠>`、用 Claude in Chrome 開、讀 `window.__out`）。**用完一定關掉伺服器與分頁，用 PowerShell 查 `Win32_Process` 確認沒有殘留**（使用者的機器老舊，殘留行程會吃 CPU 與磁碟）。
- 不要對 AppData 或整個家目錄做遞迴搜尋。
- 速度數字都標硬體（這台：Kepler 14 W、舊 CPU）；驗證頁自己的計時與設定頁基準的數字不同（基準含轉換與讀回），不要混著比。
- 一個提交只做一件事；提交訊息寫做了什麼＋怎麼驗證。改程式用 Edit／Write 工具，不用 shell 內嵌 heredoc 寫含反斜線的程式；中文內容的 Python 腳本要用 Write 工具寫成檔再用 `python -X utf8` 執行。
- context 到 60% 才交接（Haiku 子工作階段）。

## 新目標（2026-11-18 管理者轉達使用者：「要讓 webgpu 趨近官方的 cublas 一樣效能」）
完整說明與規則：`docs/TARGET.cudaweb-cublas.md`。這台沒有可用的 cuBLAS，用屋頂模型：峰值 ＝ WebGPU 實測；大矩陣乘目標 ≥60%（第一階段 40%）、記憶體受限運算 ≥80% 頻寬。優先於 O6 以後的項目（O5 已完成，這是 O5 之後的矩陣乘效能線）。
- [x] **R0. 屋頂**（2026-11-18）：`scripts/eval/roofline_check.html`。peakFlops ≈ 127–128 GFLOP/s（純 FMA 8 條鏈；16 條鏈反而 80），peakBW ≈ 11.4 GB/s（vec4 複製 64 MiB）。結果在 result.json 的 `roofline_2026_11_18`。
- **R1 結論（2026-11-18 第三段，kernel-only 實測，見 result.json 的 `kernel_only_2026_11_18`）：8×8 與 8×4 暫存器分塊核心在 512×1024×1024 達 47–50% 峰值、512×1024×3072 達 49%，都比現有 v4（4×4 暫存器、64×64 塊、vec4 載入）慢（v4：78%、65%）。沒有好處，不採用為預設；保留程式（`mmR8Wgsl`）供後續分析。v4 目前最好：1024³ 67%、512×1024×3072 65%，已達第一階段 50%，逼近 60%。**
- [x] **R1 原規格（保留）**：`gpu_core.js` 的 `mmR8Wgsl`（16×16 執行緒、128×128 輸出塊、64 個 fma 累加器、K 每次 8 層、A 與 B 以 vec4 搬進 8 KiB 共用記憶體、計算迴圈全展開）。條件：不轉置、K%8==0、N%4==0。**狀態：程式已寫、node 測試通過（fake 路徑）；真 Chrome 單次派發正確（r8_probe.html：128×64×128、130×24×132、512×1024×1024 全部正確）；計時尚未完成**——`mm_r8_check.html` 整頁多次讓 Chrome 分頁凍結、WebGPU 一度無回應，已停手；之後請用 `r8_time.html`（一次一個形狀）逐一量，再回填下表。
  - **R1 在 intel xe-lpg 的計時（2026-11-18，結果檔 `R1_register_tiling_r8`，`r8_check.html`）**：正確性 2.9e-7～4.3e-7（判準 1e-6）。純核心每次派發（r8 對 v4）：512×1024×1024 1.725 對 2.08 ms（快 17%）；1024³ 3.36 對 3.48（雜訊內）；128×1024×1024 0.63 對 0.525（慢）；512×1024×3072 5.715 對 4.87（慢）。只在一個形狀勝出，幅度 17%，不採用。
  - 目前的比較基準（同機，含讀回，見 result.json）：512×1024×1024 vec4 約 32 ms ≈ 33 GFLOP/s ≈ 26% of 127；512×1024×3072 vec4 約 78–87 ms ≈ 37–41 GFLOP/s ≈ 30–32%。
- [x] R2. 向量載入與合併存取（已用於 vec4 版與 R1）、明確 fma（R1 已用）、軟體預取（待做）
  - **R2 結案（2026-11-18，intel xe-lpg，結果檔 `R2_prefetch`，`mm_prefetch_check.html`）**：軟體預取（`mm_tile_wg.wgslPrefetch`，雙緩衝，下一塊的全域讀取放進暫存器）與不預取逐位相同；同機時間不一致：64×4096×1024 快 28%（5.03 → 3.63 ms），512×1024×1024 慢 25%（4.29 → 5.38），512×1024×3072 慢 32%。**沒有淨好處，不採用**，程式保留。
- [x] R3. split-K（解碼與 LoRA 的小 M、N 大 K 形狀）
  - **R3 結案（2026-11-18）**：解碼（M=1）與 LoRA-A 形狀（K 大、N 小，例 8×4096×16 split-K 0.195 ms 對 vec4 0.725）已量並接進規則（`kernel_select.js`、`mm_splitk.js`）。LoRA-B（K＝秩，K 小）對 split-K 不適用（切片太短），不列入。訓練轉置的 M=1 也已接進 `mm_ops`（見 R5）。
- [ ] R4. 工作群組大小搜尋（128／192／256 執行緒）與自動調校（併入 O9）；2026-12-01：併入 O9，O9 驗收未達成，本項不勾。；2026-12-01：O9 驗收未全達成，本項不勾（證據同 O9）。；2026-12-01：證據同 O9；O9 驗收未全達成，本項不勾。；2026-12-01：證據同 O9；O9 驗收未全達成，本項不勾。
  - **R4 結論（2026-11-18）**：128／192／256 的搜尋已在 split-K 與平鋪塊上量完，256 最好或持平，沒有勝出。**本項未勾**：自動調校併入 O9，O9 未完成。
- [x] R5. 套用到 q8mm、MatMulNBits、注意力、卷積、訓練轉置版（各自量前後）
  - **R5 結案（2026-11-18，intel xe-lpg，結果檔 `R5_status_final` 等）**：q8mm split-K：純核心快 21–25%，端到端沒有好處，只在強制時用。MatMulNBits split-K：沒有好處，不採用。注意力 split-KV：S=1、past≥256 採用，端到端快 15–29%。卷積 im2col＋GEMM：groups=1、N=1 採用，純核心快 2.7–5.3 倍，端到端 −5%～+12%。訓練轉置 split-K：M=1、K≥1024 採用，純核心快 22–60%。f16 矩陣乘套用到這些核心不適用（整數累加或訓練要求 f32）。
- 每個變體：GFLOP/s、峰值百分比、優化前後、真 Chrome 對拍（相對誤差 ≤1e-6）。沒好處的如實記「沒有好處」。

### 變體階梯（G1–G5，依管理者 2026-11-18 排序：G1 → G2 → G4 → G3 → G5；編譯慢不淘汰變體，只留約 30 秒的防卡死上限；快取存 IndexedDB，存「勝者參數」）
- [~] **G1. 產生器** `renderer/src/gpu/kernel_gen.js`（2026-11-18 第四段）：`describe`、`enumerate(caps)`、`generate(spec)`、`dispatchFor`。內層 k 用迴圈、只展開 TM·TN 的 fma。node 測試 `kernel_gen_test.js` 8 項通過（含 JS 索引模擬 scalar 與 vec4 對 CPU 參考）。**2026-11-18 第六段收尾（管理者核對前的進度）**：①嵌入：`scripts/embed-code-ui.js` 的 `embed()` 新增可選參數 `prependFile`，`FA_GPU_CORE_SRC` 先放 kernel_gen 再放 gpu_core（kernel_gen 掛在 `self.FaKernelGen`，gpu_core 的 `kg()` 取用；node 用 require）。方案 A。②`mmR8Wgsl` 已改成 kernel_gen 實例（WG16 TM8 TN8 BK8 vec4，8 KiB 共用）。③`mmTileWgslVec4` **還原手寫版**：kernel_gen 的同幾何實例（WG16 TM4 TN4 BK16 vec4）真 Chrome 實測 44–59 ms／次，手寫版 10.4 ms（80.5% 峰值），慢約 5 倍，production（nn_ops）不能換。kernel_gen v4 的差距原因未查（疑似 As 的列主序寫入造成共用記憶體 bank 衝突，或 k 迴圈未展開），列為 G1 後續。④真 Chrome 驗證頁 `scripts/eval/g1_gen_check.html`（一頁一形狀，`?M&K&N&kernel=r8|v4&before=1`）：512×1024×1024 kernel_gen R8 相對誤差 3.0e-7、17.97 ms／次、46.6% 峰值（R1 記錄 47–50%，持平）；kernel_gen v4 相對誤差 3.0e-7、51.6 ms、16.2%；HEAD 手寫 v4 相對誤差 0、10.4 ms、80.5%。⑤node：gpu_core 41、kernel_gen 8、nn_ops 37、mm_ops、gpu_kernel 4 項全過。**未完成**：q8mm、MatMulNBits 的內層還沒接上 kernel_gen（G1 的「三種運算共用外層」）。（2026-11-18 第八段：kernel_gen v4 慢的原因已查明＝`a*b+c` 沒用 `fma()`，改用 fma 後與手寫版持平，見 `scripts/eval/kgen_vec4_fma_2026_11_18.json`；不換 production。）
- [x] **G2. 階梯與編譯預算**（2026-11-18 完成：`kernel_gen.ladder()` 產生 18 個變體（5 個塊 × BK 8／16 × 純量／vec4；2×2 塊不能 vec4 故少 2 個）。真 Chrome `scripts/eval/g2_ladder_compile.html` 只編譯、不派發（無逾時風險）：全部 18 個編譯成功、無裝置遺失；編譯毫秒 85（32×32 BK8 純量）到 400（128×128 BK16 vec4）；共用記憶體最大 16 KiB（128×128 BK16）。不因慢淘汰。split-K 未由產生器支援，列為 G2 後續。）：約 8–12 個代表階梯（32x32/t2x2、64x64/t4x4、64x128/t4x8、128x64/t8x4、128x128/t8x8，各加 vec4 與 split-K），逐一 `createComputePipelineAsync` 並記錄編譯毫秒；**編譯慢不淘汰**，只留約 30 秒防卡死上限。
- [~] **G4. 選擇與驗證**（2026-11-18 進度：`renderer/src/gpu/variant_race.js` 完成：`race()`（驗證先於計時、驗證不過標壞退下一名、K 上限 3、時間預算 2 秒、可取消、3 次取中位數）、`makeKey()`（adapter＋驅動／瀏覽器版本＋能力簽名＋運算＋形狀，任一變即失效）、`createStore()`（IndexedDB，失敗或不存在退記憶體）。`variant_race_test.js` 9 項通過（node，無 indexedDB，只驗記憶體退路與 IndexedDB 開啟失敗的退路）。**未完成**：①IndexedDB 真機讀寫（Chrome 上未跑）；②接進 nn_ops／infer_ops 的實際派發（目前只是模組，尚無呼叫端）；③「真 Chrome 在這台跑一次」的競賽（需要 G5 的頁面或測試頁）。）：首次使用前小形狀對 CPU 參考驗證，不過就標壞退下一名；priors 第一名先用；背景對前 3 名實測（≤2 秒、可取消）；勝者參數存 IndexedDB（失敗退記憶體），鍵含 adapter 描述、驅動／瀏覽器版本、能力簽名；變了就重跑完整 benchmark。
- [x] **G3. priors**（2026-11-18 完成：`renderer/src/gpu/profile_priors.js`（`capSig`、`tierOf`、`lookup`、`validate`、`exportPriors`、`importPriors`）與 `profile_priors.json`（一筆 measured＝GT 720 簽名 `wg16384-inv256-f160-sg1`，三筆 heuristic 低／中／高）；`profile_priors_test.js` 9 項通過（含匯出入往返、heuristic 不可匯入、JSON 與內建同步）。sg 欄位的真實值待 G5 頁確認。）：能力簽名 × 運算 × 形狀區間 → 候選順序；`measured`（目前只有這張 GT 720）與 `heuristic`（屋頂模型估算，明確標示，不當成已量測）分開；匯出／匯入 JSON。
- [x] **G5. 設定頁「變體競賽」表**（2026-11-18 第十段：真 Electron 實機驗證通過，`scripts/eval/g5_variant_panel.eval.js`，獨立使用者資料夾與埠 18641，表 10 列、六個按鈕、各按鈕狀態文字正確。**發現**：這台的能力簽名算成 `sg0`，priors 的實測項是 `sg1`，所以實測剖析在這台沒命中，sg 真值要確認。兩處同步：index.html 沒有 GPU 基準區塊，未加第二處，待管理者決定。以下為第九段的原始進度記錄：`renderer/src/gpu/variant_table.js`（純函式：GFLOP/s、占峰值、來源、勝者、摘要）與 `variant_table_test.js` 7 項 node 通過；`floating-assistant.js` 的 `_gpuVariantPanel()` 接在 GPU 基準面板下方，按鈕：套用最佳（重新套用儲存的勝者）、重跑變體競賽（只量 AUTO_SHAPES 64×1024×1024，可取消）、匯出剖析、匯入剖析（heuristic 不接受）、恢復預設；`profile_priors`、`variant_table` 已加進嵌入清單與 `FA_QWEN_SRC`。**未做**：①真桌面版／真 Chrome 讀 DOM（尚未開頁，所以畫面與按鈕行為沒有實機證據）；②「兩處同步」：`renderer/index.html` 的 AI 助理設定沒有 GPU 基準區塊（grep「gpu／GPU」零結果），所以目前只有 floating-assistant 內部面板一處，是否要在 index.html 加一份待管理者決定；③編譯毫秒欄目前一律「未記錄」（競賽沒有量編譯時間）；④預先剖析的 local 項目是依能力簽名查表、不分形狀，排序只當參考。）：形狀 × 變體，GFLOP/s、峰值百分比、編譯毫秒、正確性、來源（measured／heuristic／本機實測）、勝者標示；按鈕：套用最佳、重跑、匯出、匯入、恢復預設。AI 助理設定與桌面版設定兩處同步。

## 持續優化迴圈（2026-11-17 管理者轉達使用者：「讓他持續優化下去」）
O1m 到 O11 做完後不結束，進入迴圈。完整規則與交接見 `docs/HANDOFF.cudaweb-optimize.md`。每一輪在這裡追加一筆：

| 輪次 | 量到的瓶頸（同機、標硬體） | 這輪改什麼 | 改後數字（對照 ort-webgpu） | 提交 |
|---|---|---|---|---|
| 第 1 輪（2026-11-18，第十一段） | 結果檔找出最遠離屋頂的可量運算：小形狀 64×256×256，v4 13.8% 峰值（0.47 ms／派發，只派發 4 個工作群組，這台 1 個 SMX） | 試 kernel_gen R8 1×4 塊（16×64，16 個群組） | 0.43 ms、15.2% 峰值（+9%，在雜訊內）；正確性 2.1e-7。**沒有明顯好處，不換 production**。這個差距主要是每次派發的延遲，不是核心本身；真正的改善已經是 O6 的批次（同一提交多個派發）。 | 本段無程式提交（只有量測；量測頁沿用 g1_gen_check.html） |

每輪的計時形狀：設定頁基準 64×1024×1024、512×1024×1024、512×1024×3072；Qwen 解碼單步；注意力；4 位元矩陣乘代表形狀。沒有好處的方向如實記「沒有好處」。

## O12. Llama 系列通用解碼骨架（使用者 2026-11-18：「把 Llama 系列的通用解碼骨架排進去，qwen_gpu 優化則是一種 override」）
背景：`renderer/src/gpu/qwen_gpu.js` 把 Qwen3 的結構寫死（qk-norm＋RoPE、GQA、SiLU×up、q8、大嵌入表），其他 LLM 吃不到 cudaweb 的優化。要拆成「通用骨架＋結構描述＋可覆寫的優化」。
- [x] **O12a 結構描述（架構描述表）**：每個模型族一份純資料描述：層數、隱藏維度、頭數與 KV 頭數（GQA／MHA）、頭維度、前饋維度；歸一化種類（RMSNorm／LayerNorm）與 epsilon、是否 qk-norm；位置編碼（RoPE 基底、是否縮放、旋轉方式 half／interleaved）；前饋啟動（SiLU×up／GELU 等）；是否有偏置；是否共用嵌入與 lm_head；量化格式（q8／q4／f16／f32）；詞表與特殊詞元。先涵蓋 Llama 系列（Llama 3.x、TinyLlama、SmolLM 這類 RMSNorm＋RoPE＋GQA＋SiLU），Qwen3 以描述表表示（qk-norm 開）。Gemma／Phi 只先寫描述欄位與待驗證標記，不宣稱支援。
- [ ] **O12b 通用解碼骨架** `llm_gpu.js`（名字可調）：依描述表組出每層的運算序列（RMSNorm → 動態量化 → 投影 → [qk-norm] → RoPE → KV 快取 → 注意力 → 輸出投影 → 殘差 → RMSNorm → 前饋 → 殘差 → 最後歸一化 → lm_head → argmax），全部用現有的通用核心（變體競賽選出的矩陣乘、`q8mm`、`MatMulNBits`、`attn_flash`、批次送出）。不寫死任何模型的維度。CPU 參考引擎（`qwen_decode.js` 的做法）同樣參數化，逐位對拍。
- [ ] **O12c 覆寫機制**：骨架的每個運算位置是可覆寫的「槽」；預設用通用核心；模型族可註冊覆寫（例如 Qwen3 的融合 RMSNorm＋動態量化、qk-norm＋RoPE 合併核心、`qwen_gpu` 現有的手調路徑）。`qwen_gpu.js` 改成「Qwen3 的覆寫集合＋描述表」，行為與現有結果逐位相同（`qwen_gpu_*.test.js` 全部維持通過，不得退步）。覆寫要可關掉，用來量「覆寫有沒有真的比通用快」，沒有好處就如實記並移除。
- [ ] **O12d 模型表與載入**：`qwen_models.js` 的模型表泛化成模型族＋模型清單（Qwen3 兩個照舊，加 Llama 系列一到兩個小模型的 repo、大小、sha256 待下載後核對）；`isFamily` 改為依描述表判斷；沒有 WebGPU 或不支援的結構一律退回既有 ONNX 路徑，不得悄悄算錯。
- 驗收：node 測試涵蓋描述表驗證（缺欄位、不合法組合要報錯）、通用骨架對 CPU 參考逐位相同（用小型假權重的 Llama 形狀與 Qwen 形狀各一）、覆寫開關前後結果相同、現有 qwen 測試全過。真 Chrome：Qwen3 0.6B 走新骨架結果與舊引擎逐詞元相同；Llama 系列有真權重才驗，沒有就標「未用真模型驗證」。每小步提交。
  - **O12 進度（2026-11-18，node）**：
    - O12a **達成**：描述表涵蓋 Llama 3.2 1B、TinyLlama、SmolLM2 135M、Qwen3 0.6B、Qwen2 0.5B；數字已對照公開 config.json（`verified: true`，`verifiedFrom` 寫出 repo）；修正 Qwen2-0.5B（先前 hidden／heads／kvHeads／ffn／vocab 與 config 不符）與 Qwen3 的 bos；Llama 3.2 的 llama3 RoPE 縮放已寫入描述。Gemma／Phi 只標 pending。測試：`llm_arch_test.js` 14 項、`llm_route_test.js` 16 項（含 config 逐項比對）。提交 `562248409`、`3727de5b7`。
    - O12b **部分**：`llm_skeleton.js`（CPU 參考，含 llama3 縮放的 `invFreq`）與 `llm_skeleton_gpu.js`（以 CPU 替身的 matvec）逐位相同：兩層、未共用 lm_head、多詞元、qk-norm、共用嵌入、llama3 縮放（`llm_skeleton_gpu_test.js` 6 項、`llm_route_test.js` 的 GPU 替身對拍）。**未完成**：真 GPU 的對拍；`llm_gpu.js` 這個檔名沒有建立（骨架在 `llm_skeleton*.js`）。
    - O12c **部分**：骨架的槽（rmsnorm、matvec、rope）與 `registerOverride`、`useOverrides:false` 開關（`llm_skeleton_test.js`）。`qwen_gpu.js` 新增 Qwen3 覆寫登錄表 `OVERRIDES`（目前只有 `rmsq1`＝O7 融合，`opt: fuseRmsQuant`）、`overrideOn`（`opts.useOverrides:false` 一次全關，個別 `opts[opt]:false` 可關）、`archMatches`（描述表與權重尺寸比對；`opts.arch` 不符時開頭丟錯）。預設路徑的派發數與位元不變：`qwen_gpu_override_test.js` 8 項（預設＝融合開、useOverrides:false＝派發數與 fuseRmsQuant:false 相同且少 2L）、既有 `qwen_gpu_fuse_count` 4、`submit_count` 3、`gate` 12、`lifecycle` 26、`plan` 18 全部通過。**未完成**：覆寫集合只有一項（rope_qkv 等融合沒有接）；「覆寫比通用快」**未量**：node 沒有 WGSL 執行環境，瀏覽器量測需要載入 Qwen3 0.6B 權重（617 MB）與真 WebGPU 裝置，這一輪沒有做。
    - O12d **部分**：`qwen_models.js` 有模型族＋清單（`FAMILY_MODELS`、`EXTRA_MODELS`、`modelOf`、`familyModels`）；Llama 3.2 1B 的大小（1236653951）與 sha256 取自 Hugging Face 的 LFS 標頭，**尚未下載核對**（`verifiedSha: false`）；`isFamily` 依描述表（`familyFor`）判斷，找不到描述時退回舊規則；`llm_arch.routeFor` 決定 `qwen_gpu`／`generic`／`onnx`，不支援的結構（pending、無 WebGPU、未知縮放或啟動）退回 ONNX。**未完成**：app（`floating-assistant.js`）尚未呼叫 `routeFor`；`floating-assistant.js` 內嵌的 `qwen_models.js` 副本已過期，需 `scripts/embed-code-ui.js` 重新產生（本次不碰該檔）。
    - 未勾的原因：O12b（真 GPU 對拍）、O12c（覆寫的速度量測、覆寫集合只有一項）、O12d（sha 核對、app 接線）都還沒完成。
    - O12 進度（2026-11-18 第十四段，真 Chrome，Intel xe-lpg）：`llm_skeleton_gpu.createGpuDecoder`：整個解碼步驟在 GPU 上（RMSNorm→投影→[qk-norm]→RoPE（llama3 表由 `invFreq` 算）→KV→注意力→輸出投影→殘差→RMSNorm→gate／up→SiLU×up→down→殘差→最後 RMSNorm→lm_head），一步一個 command encoder、一次 submit。`scripts/eval/o12b_skeleton_gpu_check.html` 對 CPU 參考（`llm_skeleton.step`）：三個小隨機形狀（llama3 縮放、qwen3 qk-norm、tied 嵌入）各 8 步，最大相對誤差 ≤5e-7，每步 argmax 全部相同（界內，不是逐位：GPU 加總是 f32）。**O12b 仍未完成**：矩陣乘用自己的 mv 核心，沒有用「變體競賽選出的矩陣乘」、`q8mm`、`MatMulNBits`、`attn_flash`；參考權重是 f32，所以沒有動態量化（只有 q8 權重才有）；`llm_gpu.js` 檔名沒有建立；只驗小形狀，沒有真模型。O12c 量測（`scripts/eval/o12c_qwen_override_check.html`，同機、隨機 q8、Qwen3 寬度、4 層）：rmsq1 融合開 34.1 ms、關 34.75 ms（中位數，兩輪重疊，約 2%，在雜訊內）。依規則「沒好處就如實記並移除」：**本段只記錄、未移除**，因為 rmsq1 是 O7 已預設開的路徑，移除會牽動 `qwen_gpu_override_test`、`fuse_count` 等測試；建議由領導決定是否移除（移除後預期位元不變，因為融合與未融合已在真 Chrome 逐位相同）。O12d 本段未動（app 接線與 sha 核對仍未做）。O12b、O12c、O12d 全部維持未勾。
    - O12d 進度（2026-11-18 第十五段）：`isFamily` 已依描述表（`familyFor`）判斷，模型表與描述表一致，本段不用改。Llama 3.2 1B 的表項（repo `onnx-community/Llama-3.2-1B-Instruct-ONNX`、`onnx/model_quantized.onnx` 1236653951 bytes、tokenizer 11574638 bytes）只讀 HF 標頭核對：大小與 sha256（LFS ETag）全部一致；**位元組未下載**，`verifiedSha` 仍為 false。SmolLM2 的 ONNX 版（`onnx-community/SmolLM2-135M-Instruct`）HEAD 回 401，未確認可用；`HuggingFaceTB/SmolLM2-135M-Instruct` 的 safetensors 269060552 bytes（sha 5af571…）存在，但那是 bf16 transformers 格式，不是 ORT 的 ONNX，不能直接拿來與 ORT 對拍。**未做（需要使用者明確同意）**：下載 model_quantized.onnx（約 1.24 GB）與 tokenizer.json（約 11.6 MB）到 `ai-temp`，才能在真 Chrome 用 `createGpuDecoder` 跑真權重並與 ORT 對拍、量同機時間。依規則，下載檔案需要使用者明確授權，本段沒有下載。**通用骨架接成 qwen_gpu 備援的評估（未實作）**：(1) 真的 Llama 3.2 1B 是 q8 ONNX；骨架目前只吃 f32 權重，反量化成 f32 約需 4.8 GB，不可行，所以要先讓骨架吃 q8 權重（接 `q8mm`），這是接真模型的前置條件；(2) 備援的「不支援結構退回 ONNX」已由 `llm_arch.routeFor` 提供，但 app（`floating-assistant.js`）尚未呼叫它；這一步交給 app 接線的那一段（清單 O12d 的 app 接線項），本段不碰該檔；(3) 預設關、可關的開關尚未加入（要等 q8 路徑接好再加，否則開了也跑不了真模型）。O12d 維持未勾。
    - O12e 進度（2026-11-18 第十六段，真權重，真 Chrome）：本機檔 `ai-temp/llama32-1b/model_quantized.onnx` 的 sha256 以 `sha256sum` 算出 `ad53ed44994c27ab60e8024e83fcd83ce38db4d4ad3a28549b432480eb84d180`，與 HF LFS 值相符，大小 1236653951 bytes 相符（使用者協調的下載，本段只讀本機檔）。ORT 參考（`scripts/eval/o12e_llama_ort_ref.html`，onnxruntime-web 1.20.1、WASM、單執行緒、同一台 Intel xe-lpg 機器）：session 建立約 11962 ms；輸入 4 個詞元（prefill，past 為空）三次執行 1512／891／896 ms；輸出 logits 形狀 [1,4,128256]，最後位置 argmax＝539（logit 15.003）。這只是 ORT 的參考與時間，不是骨架的時間。**骨架對這個模型尚未能跑，差距如下（如實）**：這個 ONNX 是標準 ONNX（沒有 com.microsoft 網域、沒有 MatMulNBits）：`DynamicQuantizeLinear` 出現 64 次、`MatMulInteger` 112 次、`QuantizeLinear` 128 次，即 int8 權重＋每次動態量化的 uint8 激活；骨架目前只吃 f32 權重，**沒有 int8 權重路徑、沒有 ONNX 解析**。反量化成 f32 約需 4.8 GB（1B 參數），在瀏覽器不可行，所以不能直接拿 `createGpuDecoder`（f32）對 ORT。下一步（依序）：(1) 寫最小 ONNX protobuf 讀取（initializer 與圖的節點），本機目前沒有 onnx 套件；(2) 骨架加 q8 權重路徑：激活用與 ORT `DynamicQuantizeLinear` 相同的公式（qwen_gpu 的 `quant` 核心已是同一公式）、整數累加（`q8mm` 已有）；(3) 逐層對拍：先一個投影，再一層，再全模型；(4) lm_head、嵌入的量化格式另查。**這一段沒有完成真權重的骨架對拍與同機骨架時間**。O12b、O12d 維持未勾。
    - O12f 進度（2026-11-18 第十七段，真權重 Llama 3.2 1B q8 ONNX）：**盤點完成**（`onnx_lite.js` 讀圖，節點 1978、initializer 1424）：16 層；每層 4 個 `DynamicQuantizeLinear`（整個張量一組 scale，uint8）、7 個 `MatMulInteger`（int8 權重 [K][N]、權重 zero point 0、per-tensor scale）、2 個 `MatMul`（注意力）；嵌入與 lm_head 是同一個 uint8 矩陣（zero point 128、per-tensor scale，tied）；RMSNorm eps 1e-5；RoPE inv_freq 與骨架 llama3 `invFreq` 相對誤差 ~2e-7；注意力縮放 1/√64 分成 q、k 各 0.3536。骨架實作：`llm_q8_onnx.js`（載入 q8 權重、CPU 逐詞元參考 `stepQ8`）；GPU 用 `qwen_gpu` 的通用引擎（新增 `W.qkNorm===false` 旗標跳過 qk-norm，預設路徑位元不變，既有 qwen 測試全數通過）。**對拍結果（未通過）**：步 0：CPU 與 ORT 相同（6.1976，最大差 1e-5），GPU 與 CPU 相同（差 0）；**步 1 起不一致**：CPU 對 ORT 的最大絕對差約 0.9～1.1（相對約 5%），步 1 的 argmax 不同（CPU 0、ORT 323）；GPU 對 CPU 也有約 1.0 的差（argmax 多數步相同）。已排除：RoPE 配對與位置（第 0 層 K、V 在步 1 與 ORT 的 present 逐位相同）；GQA 對應（步 0 已驗）；注意力縮放（圖中常數確認）；f32 與 f64 的動態量化舍入（f32 版反而更遠離 ORT）；動態量化粒度（一次 prefill 的 pos0 在兩種粒度下差 ~4 個 logit，所以粒度很敏感，但步 1 的 float 參考與 q8 參考幾乎相同，不是量化造成的）。**未查明**：注意力在 T≥2 時的分數、softmax、值加權，以及第 0 層步 1 的查詢（q）與 o_proj 前的注意力輸出。ORT-web 不能抓中間張量（只接受宣告的輸出），需要用 Python onnxruntime 或改圖加輸出才能逐層比。同機時間（單次，僅此機器）：ORT（WASM 單執行緒）每詞元約 0.49～0.57 s；骨架 CPU q8（JS 單執行緒）每詞元約 2.1～3.6 s；GPU 通用引擎（含 logits 讀回）每詞元約 0.37～0.50 s。算子覆蓋：圖中 Shape／Gather／Unsqueeze／Concat／Reshape／Transpose／Expand／Where／Equal／Range／Trilu／ScatterND／ConstantOfShape／Cast 只負責形狀與遮罩，骨架以明確的程式取代（因果遮罩、GQA 對應）；DequantizeLinear／QuantizeLinear 以明確的量化與反量化取代；沒有遺漏的計算算子。**O12f 未通過驗收**，O12b、O12d 維持未勾。下一步：(1) 用 Python onnxruntime（或改圖加輸出）取第 0 層步 1 的 q、注意力輸出、o_proj 輸入，逐項對到骨架；(2) 修正後重跑 `o12f_q8_compare.html` 與 `o12f_gpu_compare.html`；(3) 再量同機時間。

## O13. VLM（看圖模型）接進 cudaweb（使用者 2026-11-18：「排成 O13，VLM 也要，我們應該也有用 llava 那個」）
現況（查證 2026-11-18）：看圖模型有 Florence-2、SmolVLM 256M、LLaVA-Interleave Qwen 0.5B（模型表在 `renderer/src/vlm/vlm_core.js`，`arch` 為 `florence`／`vision2seq`／`llava`），全部走 transformers.js（Worker、onnxruntime-web），**沒有走 cudaweb 的核心**（`docs/INVESTIGATE.cudaweb-models.md` §2.2；`docs/CHECKLIST.cudaweb-wire.md` 的接線只到 Qwen3 聊天、Whisper 編碼器、YAMNet／Demucs、SDXS、Kokoro、Basic Pitch、MOSS）。且 `gpuNeedsF16` 的模型在無 f16 的卡上（這台 GT 720）直接退 CPU，LLaVA 在 CPU 上要 140 到 150 秒。
- [ ] **O13a LLaVA-Interleave Qwen 0.5B**：語言模型部分是 Qwen2 結構（用 O12 的描述表表示，通用骨架加 Qwen 覆寫）；視覺部分是 SigLIP 類的 ViT 編碼器加投影層，另寫「視覺編碼器骨架」（patch 嵌入、LayerNorm、多頭注意力、MLP、投影，全用現有通用核心：變體競賽的矩陣乘、`attn_flash`）。圖像特徵以嵌入形式插進文字嵌入序列（影像詞元位置）後送進解碼骨架。**無 f16 的卡要用 f32 或 q8 路徑**，不能再因 `gpuNeedsF16` 退 CPU（這正是這台最大的收益）。
  - 進度（2026-11-18，子工作階段，**只做到 CPU 參考骨架，未勾選**）：`renderer/src/gpu/llava_skeleton.js` ＋ `llava_skeleton_test.js`（10 項 node 通過）。前置提交 `05c46dcc5`（`llm_arch.js` 新增 `qwen2-0.5b` 描述表；`llm_skeleton.js` 支援 q／k／v 偏置，`bias=false` 行為不變；`llm_skeleton_gpu.js` 遇偏置明確丟錯；`vit_skeleton.js` 的 `encode` 新增可省的 `opts`）；骨架提交 `4f3b3786b`。
  - 數字來源：`ai-temp/llava-config/llava-hf.config.json`（只下載了 config.json，sha 未核對；`luisresende13` 的 config 文字與視覺區段相同）。查證到的結構：文字 Qwen2 24 層、hidden 1024、16 頭＝16 kv（**沒有 GQA**）、ffn 2816、vocab 152000、rope θ 1e6、tied、**q／k／v 有偏置**；視覺 SigLIP 26 層（不是 27）、hidden 1152、16 頭、ffn 4304、patch 14、gelu_pytorch_tanh；`vision_feature_layer=-1`（取最後一層、不過後 LayerNorm）、`select=full`（不去 CLS）；384 不是 14 的倍數，卷積取左上 27×27＝729 個 patch（骨架照做）；影像佔位詞元 151646；投影為 linear → 精確 GELU → linear（1152→1024→1024）。
  - 驗證層級：**隨機小權重**，視覺編碼器、投影、整段前向都與獨立手寫的 CPU 參考（不呼叫骨架函式，erf 用冪級數）逐元素比對；變異檢查（把投影改成 tanh GELU）會被抓到。**沒有用真權重驗證**，沒有任何 logits 或影像描述的對拍。
  - 未做（所以本項不勾）：(1) 真權重：沒有下載 LLaVA 的 ONNX 或 safetensors，sha256 未核對；(2) `rms_norm_eps` 用 Qwen2 預設 1e-6，config 沒寫，待對 modeling 程式；(3) patch 嵌入權重的排列：骨架用 (py, px, c)，HF 的 conv 權重是 [out][c][py][px]，轉換時要重排；(4) 影像前處理（SigLIP 的正規化）由呼叫端負責，未實作；(5) GPU 版（視覺與 LM 的 matvec 走 cudaweb）未做，這台沒有 NVIDIA 也沒有真 GPU 量測；(6) **未接進 `vlm_core.js`**：`llava-interleave-qwen-0.5b` 仍是 `gpuNeedsF16: true`，無 f16 的卡仍會退 CPU，本次沒有改任何行為；(7) `llm_skeleton.js` 的 `checkWeights` 仍要求每層都有偏置權重，沒有偏置的 Qwen 變體要另外處理。
  - **O13a 進度（2026-11-18，CPU fp32，真權重；範圍只到 patch 嵌入與 rms_norm_eps）**：下載（授權範圍內，sha256 核對相符）：`ai-temp/vlm-weights/llava/` 的 `config.json`、`vision_encoder.onnx`（1,600,491,890 B，`d42cfdb5…04`，fp32，單檔 <3GB）、`decoder_model_merged_q4.onnx`（307,924,600 B，`21a8dcf9…72`，只讀 RMSNorm 常數用）。
    - **patch 嵌入的權重排列轉換**（`scripts/eval/llava_patch_embed_check.js`）：HF conv 權重 `[1152][3][14][14]` 轉成骨架的 `(py, px, c)` 順序後，用 `vit_skeleton` 的 `patchify`＋`linear` 算出的 patch 嵌入，與 ORT 的 conv 輸出相對 RMS 1.8e-7。**對照（不做排列轉換）相對 RMS 0.28，所以排列轉換是必要的，而且做對了**。384 不是 14 的倍數，骨架裁成左上角 378×378，與 `llava_skeleton.cropToPatch` 相同，27×27 格。
    - **位置嵌入**：ORT 的 `embeddings/Add` 輸出＝patch＋位置嵌入（常數 `[1][729][1152]`），骨架結果相對 RMS 1.4e-7。**通過**。
    - **rms_norm_eps**：從 `decoder_model_merged_q4.onnx` 的 48 個 RMSNorm 常數讀出，全部是 1e-6（9.99999997e-7）。與 `llava_skeleton` 使用的 1e-6 **一致**。config 本身沒有寫這個值，所以這是從圖讀出的，不是從 config。
    - **第二段（2026-11-18，真權重，CPU fp32）**：
      - **SigLIP 逐層**（`scripts/eval/llava_siglip_check.js`，第 0、13、25 層；每層用 ORT 給的該層輸入獨立計算，層內是 LN1→16 頭注意力（head 維 72，縮放 1/√72，無遮罩，有偏置）→殘差→LN2→fc1→GELU（tanh）→fc2→殘差）：相對 RMS 分別為 2.5e-7、1.4e-7、3.1e-7。**通過**。LN eps 1e-6 讀自 initializer；縮放 0.11785 讀自 `Constant_8`。**沒做的**：第 1 到 12、14 到 24 層（結構相同，未逐一實測）。
      - **投影層**（linear_1 1152→1024、精確 GELU、linear_2 1024→1024，兩個都有偏置）：相對 RMS 2.8e-7，**通過**。
      - **語言模型整體 logits**（`scripts/eval/llava_lm_check.js`，Qwen2 24 層、q／k／v 偏置、tied 嵌入，描述表依 config 的 text_config，eps 1e-6）：ORT 跑 fp32 `decoder_model_merged.onnx`（LFS sha256 `2cabb6ab…`，1,873,661,100 B，核對相符），嵌入表來自 `embed_tokens.onnx`（622,592,239 B，`460a64e8…`，核對相符）。序列 39 個詞元，其中 **32 個影像位置**用 ORT 視覺輸出的前 32 個影像嵌入（不是全部 729 個，為了讓 JS 的計算量可控；這是語言模型的對拍，不是完整的看圖對拍）。每個位置 logits：最大絕對差 2.5e-5，最大相對誤差 3.1e-6，top-5 與 argmax 在 39 個位置全部相同。**通過**。
      - **語言模型逐層：未完成**。原因：fp32 合併解碼器（`decoder_model_merged.onnx`）的運算在 If 子圖裡，ORT 不能取出子圖的中間結果，只能對整體 logits 比對；`decoder_model_merged_q4.onnx` 是量化版，逐層對 fp32 數值沒有意義。要做逐層就要把 If 子圖抽成獨立模型，這次沒有做。
      - **沒做的**：SigLIP 其餘層的逐層對拍、影像嵌入的 729 個全部、語言模型逐層、量化組合（q4、fp16）、GPU 版、桌面版實際執行。`llava_skeleton*.js` 沒有改動。
- [ ] **O13b SmolVLM 256M**：同上（語言模型是 SmolLM 類 Llama 結構，視覺是 SigLIP）。
  - 進度（2026-11-18）：程式與假權重測試完成。`renderer/src/gpu/smolvlm_skeleton.js` 加上 `smolvlm_skeleton_test.js`（11 項）：pixel shuffle、連接器、影像佔位詞元插入、`llm_skeleton.stepVec` 與 `step` 逐位一致、整段前向對獨立算的結果。`llm_skeleton.js` 為此新增 `stepVec`（原本的 `step` 行為不變，16 項與 GPU 版 5 項仍通過）。
  - **2026-11-18 真權重進度（使用者本人同意下載）**：位置 `ai-temp/vlm-weights/smolvlm/`（不進 git）。從 HuggingFace 官方 `HuggingFaceTB/SmolVLM-256M-Instruct` 的 `onnx/` 下載並核對 LFS sha256 相符：`vision_encoder.onnx`（374,316,497 B，`e27ad810…18`，fp32 參考）、`vision_encoder_quantized.onnx`（94,247,969 B，`f82adc84…95`，cpu 組合）、`vision_encoder_q4.onnx`（63,784,987 B，`95814e66…88`，gpu 組合）、`embed_tokens.onnx`（113,541,419 B，`a68ea405…0a`，fp32 參考）、`embed_tokens_quantized.onnx`（28,385,824 B，`4b919b82…ef`）、`embed_tokens_fp16.onnx`（56,770,946 B，`019af590…91`）、`decoder_model_merged_q4.onnx`（86,562,901 B，`e3fd8113…5f`，原本就有、核對相符）。全部寫進 `renderer/src/vlm/vlm_core.js` 的 `files` 欄（commit `fa309c1c9`，`vlm_core.test.js` 165 項通過）。
  - **真實形狀（ORT CPU 實跑，`onnxruntime-node` 1.22.0）**：`vision_encoder` 輸入 `pixel_values`＋`pixel_attention_mask`、輸出 `image_features`；512×512 影像 → `[1, 64, 576]`（64 個影像詞元、LM 隱藏維度 576）。`embed_tokens` 輸入 `input_ids`、輸出 `inputs_embeds`，形狀 `[1, 3, 576]`。`decoder_model_merged_q4` 有 30 層 KV（`past_key_values.0..29`）。
  - **真權重對拍（視覺路徑，CPU，fp32 原檔）：通過**。`scripts/eval/smolvlm_vision_real_check.js`（需要 `SMOLVLM_DIR`，可選 `ORT_NODE_DIR`）：從 `vision_encoder.onnx` 的 initializer 與節點（最小 protobuf 讀取，`smolvlm_onnx_initializers.js`）抽出 12 層 ViT、patch 嵌入、位置嵌入、後 LayerNorm、連接器權重，用 `smolvlm_skeleton.js` 的 `pixelShuffle`＋`connector` 跑同一張 512×512 合成影像，與 ORT 的 `image_features` 比。**順序 A（骨架現行：dy、dx、c）**：最大絕對差 5.3e-5，相對 RMS 1.46e-6 → 通過（relRms 門檻 1e-4）。**順序 B（c、dy、dx）**：相對 RMS 1.05 → 不符，確認骨架的順序是對的。連接器輸入 12288 = 768×4×4，所以 **r = 4 已由真權重證實**。
  - **pixel shuffle 展開順序：已核對（順序 A）**，方法見上。
  - **語言解碼器真權重對拍（CPU，fp32）：通過**。`scripts/eval/smolvlm_lm_real_check.js`：權重從 `decoder_model_merged.onnx`（fp32 原檔，sha256 `5ae6a66f…89`，540,640,302 B，LFS 核對相符）與 `embed_tokens.onnx` 抽出，描述表欄位與 `config.json` 的 `text_config` 對照（30 層、隱藏 576、9 個 query head、3 個 kv head、head 維 64、FFN 1536、RoPE θ 100000 half 風格、eps 1e-5、嵌入與 lm_head 不共用）。序列 73 個詞元，其中 64 個是影像佔位（id 49190＝`image_token_id`），影像嵌入來自視覺路徑的 ORT 輸出，依序取代佔位位置。結果：每個位置的 logits 最大絕對差 8.2e-5，最大相對誤差 4.5e-6，top-5 與 argmax 在 73 個位置全部相同。
  - **視覺嵌入接進文字序列的位置：沒有發現問題**。規則是「影像佔位 id 的位置，依序換成影像嵌入」，與 HuggingFace 的 inputs_merger 相同（`smolvlm_skeleton.assemble`）。沒有需要修正的地方。這個結論依賴 `config.json` 的 `image_token_id`；沒有下載 tokenizer，所以「提示詞模板會展開成 64 個 `<image>`」沒有查證。
  - **沒做的**：(1) 量化的解碼器（`decoder_model_merged_q4`，清單裡 CPU 與 GPU 組合實際用的檔）沒有對拍，這次只用 fp32 原檔；(2) 逐層中間輸出的對拍（ORT 只給最終輸出）；(3) GPU 版（這台沒有 CUDA）；(4) 桌面版實際執行（沒有在 app 裡跑一次看圖問答）；(5) 提示詞模板與 tokenizer（詞元 id 是任意的，只要在詞表內就能對拍數值）。
  - **CPU 參考耗時**：視覺路徑約 150 到 210 秒，語言解碼器 73 個詞元約 16 秒（純 JS，未優化）。
  - **`verified:false` 維持不變**：視覺路徑對真權重通過，但整個 SmolVLM（含 LM）還沒有端到端的對拍，所以模型表不能標 verified。
  - **GPU 版：未做**。這台沒有 CUDA，也沒有真 GPU 量測；`vlm_core.js` 的 gpu 組合檔案只確認 sha256，沒有執行。
  - **下一步**：(a) 量化解碼器（`decoder_model_merged_q4`，CPU 組合實際用的檔）解量化後對拍，確認量化本身的誤差範圍；(b) 用提示詞模板與 tokenizer 跑一次完整的看圖問答，對拍真實的 `<image>` 展開；(c) 在桌面版實際執行一次（獨立使用者資料目錄，不搶使用者正在用的埠），才可以把模型表 `verified` 改為 true；(d) GPU 版需要真 GPU，這台沒有 CUDA，不跑。
- [ ] **O13c Florence-2**：編碼器—解碼器結構（DaViT 視覺編碼器加語言編碼器與帶交叉注意力的解碼器），較複雜，排在 a、b 之後；只做到能對拍的子圖就如實標範圍。
  - 進度（2026-11-18，CPU fp32，真權重，範圍只做到能對拍的部分）。下載（授權範圍內，sha256 核對相符）：`ai-temp/vlm-weights/florence2/` 的 `config.json`（5,432 B）、`vision_encoder.onnx`（366,549,825 B，`d67258cd…51`）、`encoder_model.onnx`（173,380,723 B，`cb0bccc2…fc`）。另有已在本機的 `decoder_model_int8.onnx`（非本次範圍）。
  - **算子盤點（ORT 讀圖，`scripts/eval/onnx_nodes.js`）**：視覺編碼器 2,861 個節點：Conv 52、MatMul 145、Softmax 24、Erf 24、ReduceMean 108、Pow 54、Sqrt 53、Div 101、Mul 141、Add 324、Sub 89、Reshape 252、Transpose 225、Gather 239、Unsqueeze 314、Concat 219、Slice 180、Shape 143、Squeeze 95、Pad 12、Mod 48、Tile 3、Range 2、ConstantOfShape 12、Identity 2。語言編碼器 431 個節點：MatMul 48、Softmax 6、Erf 6、ReduceMean 26、Pow 13、Sqrt 25、Div 25、Mul 39、Add 88、Sub 14、Reshape 24、Transpose 24、Where 3、Cast 8、Expand 2、Equal 2、Range 1、Slice 6、Gather 18、Concat 20、Unsqueeze 17、Shape 14、ConstantOfShape 2。
  - **cudaweb 既有算子對照（grep `renderer/src/gpu`）**：Conv 2D（含 groups，`conv_ops.js` 的 `conv2d`，有假裝置測試）✓；MatMul（`mm_ops`、`gpu_core`）✓；Softmax（`cudnn_subset.js`、`fused_ops.js`）✓（CPU 參考）；精確 GELU（`llava_skeleton.js` 的 `geluExact` 用 erf，CPU）✓（GPU 版未確認）；LayerNorm 目前在圖上是分解成 ReduceMean／Sub／Pow／Sqrt／Div，cudaweb 的 `vit_skeleton`／`llm_skeleton` 用 CPU 參考自己算，GPU 版未確認；**形狀運算（Shape、Gather、Slice、Unsqueeze、Concat、Range、ConstantOfShape、Mod、Tile、Expand、Where、Cast、Equal）：cudaweb 沒有對應的 GPU 核心**，要在 JS 端用骨架直接算（這是預期的設計，不是缺陷）。**Erf 的 GPU 版：未確認**。
  - **已完成的對拍（真權重，ORT 逐中間結果）**：
    1. **DaViT patch 嵌入**（`scripts/eval/florence2_patch_embed_check.js`）：Conv 7×7、stride 4、pad 3（128 個輸出通道）→ 排列成 token（36,864 個，每個 128 維）→ LayerNorm（eps 1e-5 讀自 initializer）。相對 RMS：卷積 1.2e-7，排列 1.2e-7，LayerNorm 8e-8。**通過**。
    2. **語言編碼器第 0 層**（`scripts/eval/florence2_encoder_layer_check.js`）：12 頭、head 維 64、縮放 1/√64、遮罩全零（由 ORT 確認）、out_proj＋殘差、LayerNorm、fc1＋GELU（精確版）、fc2＋殘差、final_layer_norm。注意力殘差輸出的相對 RMS 6.5e-8，層輸出 1.7e-7。**通過**（只到第 0 層；其餘 5 層未對拍，結構相同，但未實測）。
  - **未完成（原因如下，不宣稱支援）**：(a) DaViT 第一個 stage（blocks：spatial 深度卷積、window attention、channel attention、FFN；節點多，還沒拆成參考實作）；(b) 解碼器的交叉注意力（需要 `decoder_model_merged.onnx` fp32，388MB，本次沒有下載；清單裡的 `decoder_model_int8.onnx` 是量化版，不能直接對拍 fp32 數值）；(c) 量化權重的對拍（清單的 CPU、GPU 組合用的是 q4／int8 檔）；(d) GPU 版（這台沒有 CUDA，不跑）；(e) 桌面版實際執行看圖（Florence-2 的 `verified` 標示沿用既有的 CPU 實測，這次的對拍沒有改它）。
  - **第二段（2026-11-18，真權重，CPU fp32）**：下載 `decoder_model.onnx`（388,077,195 B，`16b40ea7…06`，無 If 分支的解碼器，中間結果在頂層圖，可以取出；`decoder_model_merged.onnx` 的運算在 If 子圖裡，ORT 不能取出子圖的中間值，所以沒用它）。
    - **解碼器第 0 層交叉注意力**（`scripts/eval/florence2_decoder_cross_attn_check.js`）：q 來自 self_attn_layer_norm；k、v 來自 encoder_hidden_states；12 頭、head 維 64、縮放 1/√64、交叉遮罩（ORT 確認全零）、out_proj＋殘差、encoder_attn_layer_norm（eps 1e-5 讀自 initializer）。殘差輸出相對 RMS 4.5e-8，LayerNorm 輸出 7.9e-8。**通過**。權重與偏置是從節點追出來的（MatMul 的第二輸入、後面接的 Add 的偏置），沒有用名稱猜。
    - **DaViT stage 1（blocks.0）：未完成**。原因：這個 stage 的節點很多（spatial 深度卷積、窗口注意力含 Pad 與 window 重排、channel 注意力、FFN），還沒有拆成參考實作；這次的工作量用在 O13a 的 SigLIP、投影層與語言模型對拍，DaViT stage 1 沒有做，不宣稱通過。
    - **交叉注意力的「逐位」**：對拍是數值相近（相對 RMS 約 1e-7），不是位元完全相同；清單的用詞以數值為準。
    - **沒做的**：DaViT stage 1 與其他 stage、解碼器的 FFN 與後續層、量化權重、GPU 版、桌面版實際執行。
  - **下一步**：拆 DaViT blocks.0 的 spatial block（一個子塊一個對拍：深度卷積殘差 → 窗口注意力 → 通道注意力 → FFN），每一塊都與 ORT 的頂層中間結果比對。
- [ ] 共通：先用既有的「逐節點對拍」做法（`scripts/eval/cudaweb_node_*`）把這些 ONNX 圖在 cudaweb 上逐節點對 ORT 驗證，再決定整圖接線或骨架重寫；預設關、行為不變、失敗永久退回原路徑；兩處設定介面（AI 助理設定、桌面版設定頁）同步開關；速度數字標硬體（Kepler 14 W）。沒有真權重或載入太重就標「未用真模型驗證」。每小步提交。

- O13 GPU 進度（2026-11-18，本機真 Chrome，WebGPU，Intel Xe-LPG；`scripts/eval/gpu_lm_check.html`，結果見 `scripts/eval/smolvlm_lm_gpu.result.json`）：
  - **語言解碼器 GPU 版：通過（f32，純文字 4 個詞元）**。`llm_skeleton_gpu.stepGpu` 的投影經 cudaweb `gemv`（WebGPU 原生核心，844 次呼叫全部是 T1，沒有退回 CPU）。對 ORT：最大相對誤差 3.8e-6，top-5 與 argmax 全部相同；對 CPU 參考：最大相對誤差 8.8e-7。
  - **時間（同一台機器）**：CPU 1,080 ms、GPU 7,546 ms。GPU 較慢，原因是每次 gemv 都上傳整個權重矩陣（沒有常駐權重緩衝），這是目前 API 的成本，不代表核心本身的速度。
  - **有 f16 時走 f16 或 q8**：沒有做。目前只跑 f32（保底），沒有因 gpuNeedsF16 退 CPU。
  - **視覺編碼器（vit_skeleton）GPU 版：未完成**。原因：vit_skeleton 的 GPU 路徑還沒有寫（需要把 729 個 token 的線性層改成批次矩陣乘、再加注意力），這次沒有做。
  - **未完成的其他項目**：有影像位置的 GPU 對拍、常駐權重、f16 路徑、LLaVA 的 GPU 版。
  - **vlm_core 的 verified**：維持 false。語言解碼器的 GPU 對拍通過，但整個 SmolVLM 還沒有在 GPU 上端到端跑過，所以不改模型表。預設仍關閉。

- O13 GPU 第二段（2026-11-18，本機真 Chrome，WebGPU；執行器 `scripts/eval/vlm_gpu_resident.js`，頁面 `scripts/eval/vlm_gpu_check.html?mode=f32|f16|q8`，結果 `scripts/eval/smolvlm_gpu_vlm.result.json`）：
  - **權重常駐 GPU**：權重上傳一次，跨分派重用（不再每次上傳整個權重）。語言解碼的 68 個詞元一次預填：GPU 約 0.95 秒（f32）對 CPU 約 18 秒（同頁面、同輸入）。**GPU 不慢於 CPU（語言部分）**。單一詞元的解碼時間還沒有另外量。
  - **視覺編碼器 GPU 版：通過（f32、f16）**。1024 個 patch、12 層，對 ORT 的 `image_features`（64×576）：f32 相對 RMS 3.2e-6，f16 相對 RMS 3.2e-6。GPU 約 24 秒（f32）、38 秒（f16）；node 上的 CPU 參考（vit_skeleton）同一台機器約 150 至 210 秒。GPU 是樸素核心，時間不代表核心最佳化後的結果。
  - **影像位置的 GPU 對拍（視覺 GPU 輸出接進語言模型）：通過（f32、f16）**。68 個詞元中 64 個是影像位置，對 ORT 的 logits：top-5 與 argmax 68/68 全同，最大相對誤差 6.3e-5（f32）、6.5e-5（f16）；對同頁面 CPU 參考：6.6e-5、6.7e-5。
  - **f16 路徑**：權重以 f16 位元打包、著色器用 unpack2x16float（乘加為 f32），**沒有依賴 shader-f16 功能**（這張卡有 shader-f16，但這條路徑不需要）。沒有因 gpuNeedsF16 退到 CPU。
  - **q8 路徑：未通過**。視覺相對 RMS 2.8%，語言 top-5 只有 18/68（argmax 仍是 68/68）。不宣稱通過。
  - **時間（同機）**：上傳權重 f32 0.8 秒、f16 4.3 秒（CPU 打包）、q8 5.4 秒。f16 的視覺比 f32 慢（解包成本）；語言預填 f16 0.68 秒、f32 0.95 秒。
  - **已知限制**：像素重排在 CPU 上做（讀回視覺輸出再上傳）；GELU 的 tanh 引數夾在 ±15（WGSL 的 tanh 大引數會給 NaN，這是實測到的問題，已修）；測試只用合成影像與 68 個詞元；沒有桌面版實際執行。
  - **vlm_core**：新增 `gpuVerified`（f32、f16 為 true，q8 為 false，範圍寫在 scope）。頂層 `verified` 維持 false，因為桌面版沒有跑過；這是保守的選擇。

## O14. 使用者寫的 CUDA（Python／JavaScript）也吃到優化（使用者 2026-11-18：「我要這個 cudaweb 獲得完整核心優化的結果，可以將來 python/js 寫 cuda 的時候，都可以獲得好處」）
原則：優化放在 cudaweb 的**函式庫層**（`mm_ops`、`infer_ops`、`kernel_gen`、`kernel_select`、`variant_race`、`gpu_pool`），所有入口（內部模型引擎、`cudaweb.py`、`cublas`／`cudnn` 相容層、torch／cupy／numba／pycuda 墊片、使用者自己寫的 JS）都走同一組，不各自留一份舊核心。
- [ ] **O14a 入口盤點**：列出使用者可碰到的全部入口與它們現在用哪個核心（`pybridge/cudaweb.py` 的 matmul／sgemm／gemv／dot／axpy、`pybridge/torch`、`cupy`、`numba`、`pycuda`；JS 端 `gpu_core.js` 的 `WGSL.*`、`cudnn_subset.js`、`nn_ops`）。逐一標：已走優化核心／仍走舊樸素核心／純 JS。寫進 `scripts/eval/cudaweb_optimize.result.json` 或獨立表。
  - **O14a 盤點（2026-11-18，唯讀，行號為本次查證）**：
    | 入口 | 位置 | 現在用哪個核心 | 狀態 |
    |---|---|---|---|
    | `pybridge/cudaweb.py` `sgemm` | `cudaweb.py` 132 | 送 `matmul` 並帶 transA／transB；小運算元有轉置旗標 | 轉置已通；alpha、beta 是否補齊未核對 |
    | `pybridge/cudaweb.py` `sgemm_batched` | 176 | `matmul_many` → gpu_core `matmulMany`（e11be05c7：一次 submit） | 批次已有；尚未內嵌進桌面版（需重新產生 floating-assistant 內嵌） |
    | `saxpy`／`sscal`／`sdot`／`sgemv` | 223–243 | `axpy`／`scal`／`dot`／`gemv` | 已接 gpu_core |
    | 模組層 `vector_add`、`matmul`、`sum`、`axpy`、`scal`、`dot`、`nrm2`、`gemv` | 58–119 | 對應的 runtime 操作 | 已接 |
    | gpu_core runtime 操作 | `gpu_core.js` 1170–1346 | `vectorAdd`、`matmulOne`、`matmul`（超過上限分塊）、`matmulMany`、`sum`（樹狀歸約）、`sumDd`、`scatterAdd`、`axpy`、`scal`、`dot`、`nrm2`、`scan`、`transpose`、`gemv`、`backendInfo` | 全部有 WGSL→WebGL2→CPU 三層 |
    | 矩陣乘的核心選擇 | `gpu_core.js` `matmulKernelChooser`（預設 null）、`wgMatmul` | 預設走樸素 `matmul`，K、N 為 4 的倍數且不轉置時走 `matmul_vec4` | **缺口**：變體競賽的勝者（平鋪版 `WGSL_MM_F32_TILED`）只在 `mm_ops` 路徑；預設的 runtime 沒有接上勝者 |
    | 桌面橋接 `_cudawebCall` | `floating-assistant.js` 96635–96676 | matmul（M=1 走 gemv）、matmul_many、gemv、backend_info；其他操作丟「沒有這個操作」 | 小 M gemv 已接；其餘操作不經此橋 |
    | torch 墊片 `matmul` | `pybridge/torch/__init__.py` 348 | cuda 裝置上的二維 matmul 走 GPU 橋接，失敗退 numpy | 已接（只有二維前向） |
    | cupy 墊片 `matmul`、`dot`、一維 `sum` | `pybridge/cupy/__init__.py` 65、80、92 | 同上橋接 | 已接（熱點三個） |
    | numba、pycuda | `pybridge/numba/`、`pybridge/pycuda/` | numba 的 `wgsl.py` 有 3 處相關字樣（未逐一核對）；pycuda 沒有 cudaweb 字樣 | **未接或未核對**（使用者自寫核心的路徑屬 O14c） |
    | `nn_ops.js`、`cudnn_subset.js` | `renderer/src/gpu/` | 經由 gpu_core 的 runtime；`mm_ops` 的競賽也在這裡 | 內部模組，未逐一核對 |
  - 這次沒做的：逐一真機量測、alpha／beta、numba／pycuda 的內容核對。
- [ ] **O14b 全部改走優化路徑**：舊樸素核心的入口改成呼叫 `mm_ops`（含變體競賽勝者）等；轉置版 `AᵀB`／`ABᵀ`、`alpha`／`beta`（`sgemm` 目前只支援 N、N、alpha=1、beta=0，補齊並用同一份核心）、批次 gemm、`gemv`（走 q8／解碼式的 M 小路徑）、`dot`／`nrm2`／`sum`（分層歸約，不是單執行緒）。每個入口對 CPU 參考逐元素對拍，並量優化前後。
  - **O14b 進度（2026-11-18，子工作階段，提交 e0f82b77d 起）**：① 選核接線已完成：`gpu_core.js` 加全域選核政策（`setMatmulForce`：`auto`／`off`／`mm_vec4_f32`／`mm_tiled_f32`，強制優先於勝者；`setMatmulWinnerSource`），`mm_ops.js` 載入時把競賽勝者接上（只有 `pickWithCache` 的 `source` 為 `tuned` 才換；`mm_simple_f32` 在 gpu_core 沒有對應核心，視為無勝者）。無勝者時行為與接線前相同（規則預設）。GPU 相容層設定頁新增「矩陣乘核心」下拉（`cudaMatmulKernel`，預設 `auto`），啟動時套用。驗證：`mm_winner_wiring_test.js` 6 項（無勝者＝舊核心、有勝者用勝者、強制覆蓋勝者、關閉＝舊核心、simple 勝者退回預設、非法強制值報錯），全部是假裝置（`gpu_fakes.js`）只驗主機端流程與選到的核心名。② `sgemm` 的 alpha、beta、轉置早已補齊：轉置旗標走同一份平鋪核心的 `p0`（小運算元）；alpha、beta 在 Python 端後處理（O(mn)），**沒有**進 WGSL；`cudaweb_py_test.py` 15 項通過。③ **未驗證／未完成**：WGSL 在真 GPU 上**未驗證**（本機沒有 NVIDIA）；設定頁「強制」已接；winner 來源是否與網頁 `FaGpuCore` 同一實例，我沒查；`gemv`、`dot`、`nrm2`、`sum` 的逐元素對拍與分層歸約、優化前後的量測，本段沒有重做，仍待辦，所以本項維持未勾。
- [~] **O14c 使用者自寫核心的路徑**（2026-11-18，子工作階段 O14c／O14d：**部分完成，驗證層級＝node 通過、WGSL 待真 GPU 驗證**。盤點：gpu_core 已有 `sum`（分層：每執行緒跨步＋共用記憶體樹狀歸約）、`scan_block`＋`add_offsets`（區塊 Hillis–Steele ＋遞迴）、`transpose`（16×16 分塊、列寬 17）；這些是固定大小的核心，沒有能力參數，也沒有獨立的 CPU 索引模擬。本段新增 `renderer/src/gpu/kernel_templates.js`：`pickParams(caps)` 依能力選工作群組與分塊；`reduceWgsl`（sum／max／min）、`transposeWgsl`、`scanWgsl` 產生參數化的 WGSL；`reduceRef`、`transposeRef`、`scanRef` 為 CPU 參考；`simReduce`、`simTranspose`、`simScan` 照 WGSL 的階段順序在 JS 模擬。`kernel_templates_test.js` 16 項 node 通過（`dbfa8566d`）。**驗證範圍**：只驗主機端的索引與階段邏輯，**不驗 WGSL**。**WGSL 逐項真 GPU 驗證：未完成，待有 NVIDIA 或其他真卡的機器**（這台只有 Intel 內顯，沒有跑真 GPU 量測）。**未做**：①樣板沒有接進 gpu_core 的派發（既有固定核心不動）；②numba／pycuda 的自寫核心還沒呼叫這些樣板（`pybridge/numba/` 只到 WGSL 產生）；③Python 入口 `cudaweb.py` 沒有 `transpose` 與 `scan`；④「歸約分層而非單執行緒」：`sum` 已分層，`max`／`min` 只在樣板裡，gpu_core 沒有對應的 max／min 核心；⑤fake 裝置（`gpu_fakes.js`）沒有認得新的 `@kernel` 名稱，所以新樣板沒有經過假裝置的派發流程，只驗了索引模擬。）原始規格：使用者用 numba／pycuda／cupy 風格寫自訂核心時，編出來的 WGSL 要有基本的好處：自動工作群組大小（依能力表）、需要時自動用共用記憶體分塊的樣板（常見的 reduce、scan、矩陣轉置、逐元素）、管線快取與批次送出（`gpu_pool`）。先做可驗證的：reduce、transpose、scan 三個樣板。
- [~] **O14d 文件與範例**（2026-11-18，子工作階段 O14c／O14d：**部分完成**。已完成：`DESIGN.webgpu-cuda.md` 新增「11.1 哪些入口享有哪些優化」（對照 O14a 入口表與 O14b 的選核規則、強制與關閉開關，各列驗證層級）與「11.2 使用者自寫核心的範例」；範例：JS `renderer/src/gpu/examples/custom_kernel_templates.js`（`node` 直接跑，已跑通，只做 CPU 模擬）、Python `renderer/src/gpu/examples/custom_kernel_cudaweb.py`（用 `cudaweb.sum`、`dot`、`matmul`，未在 Python 模擬器或真 GPU 執行）。**未完成**：「量優化前後」——範例沒有量時間，這台沒有 NVIDIA，所以沒有可引用的數字；要在真 GPU 上量、標硬體後才能寫進文件。）原始規格：`DESIGN.webgpu-cuda.md` 加一節「哪些入口享有哪些優化」與使用者可用的開關（強制變體、恢復預設、匯出剖析）；給一個 Python 範例與一個 JS 範例，量優化前後。

## O15. 全部離線模型在 WebGPU 上都要獲得好處（使用者 2026-11-18：「離線模型也是全都要在使用 webgpu 時獲得好處」「除了 vlm、midigen、image to 3d、切割或物件偵測呢」）
現況（`docs/INVESTIGATE.cudaweb-models.md` 與 `docs/CHECKLIST.cudaweb-wire.md` 查證；調查表是接線前的狀態，會過時，**先逐項重新驗證再動手**）：已接 cudaweb：Qwen3 q8 聊天、midigen 整個解碼器（桌面是否也走要查）、MOSS、Whisper 編碼器、YAMNet／Demucs／Basic Pitch、SDXS、Kokoro（部分）。未接：VLM（O13）、其他 LLM（O12）、深度（Depth Anything V2 Small）、分割（SlimSAM 77）、姿態（MoveNet Thunder）、聲紋 ECAPA、文字嵌入 e5、image-to-3d（先查它用哪個模型與執行環境）、物件偵測（先查有沒有；調查表寫「人臉沒查到」，物件偵測要另查）。
- [~] **O15a 全模型清單與覆蓋表**（2026-11-18：覆蓋表已完成，見 `docs/COVERAGE.cudaweb-models.md`；**未勾**的部分：真機量測、各模型的算子清單，以及下列未查的項目）：一張表列出每個離線模型：執行環境（transformers.js／ORT-web／原生 ORT）、現在跑在哪（WebGPU／wasm／CPU）、是否經過 cudaweb 優化核心、這台（無 f16）能否走 GPU、缺哪些算子。附證據（檔案行號、真機量測）。含 midigen（網頁與桌面兩邊）、image-to-3d、分割、物件偵測。
  - **O15a 第一步（唯讀覆蓋表，2026-11-18 查證；仍未完成：沒有真機量測，也沒有逐一核對 Whisper 與 MOSS 的行號）**：
    | 模型／功能 | 執行環境 | 現在跑在哪 | 是否經過 cudaweb | 證據（檔案與行號） | 缺口 |
    |---|---|---|---|---|---|
    | midigenai v5 作曲（桌面） | onnxruntime-web；WebGPU 版為 q4 檔 | 原路徑 onnxruntime-web；cudaweb 解碼只在開關 midiGpu 打開時用 | 部分：只有 12 層投影（MatMulNBits）走 GPU，注意力與 RoPE 仍在 CPU | `renderer/src/floating-assistant.js` 96506–96513、103909–103941；預設值 86048 為 `midiGpu:'off'` | 預設關；注意力與 RoPE 未上 GPU |
    | midigenai v5 作曲（網頁） | 同上 | 網頁版 chunk | 是（chunk 內有 cudaweb 引用） | `web-lazy/chunks/midigpu.js`（字串計數 8 處；未逐行核對） | 同上；網頁與桌面兩邊的開關要同步 |
    | image-to-3d 深度（Depth Anything V2 Small） | transformers.js（網頁）；原生 ORT 路徑 `_nrDepthSess` | 原生路徑有但僅在非 WebGPU 時；網頁版 transformers.js | 否（這段路徑沒有 cudaweb 呼叫） | 註冊表 `floating-assistant.js` 14216；原生路徑約 129000–129031 | 未接；註冊表標 `gpuNeedsF16: true`，無 f16 的卡不能因此退到 CPU |
    | image-to-3d 分割（SlimSAM 77） | transformers.js（Worker）；原生 ORT 編碼器 `_samNativeEnc` | 編碼器可走原生 ORT（非 WebGPU 時），解碼器在 Worker | 否 | 註冊表 14218–14219；`_samNativeReady`／`_samNativeEnc` 129034–129057；`_segmentObjects` 129059 | 未接；`gpuNeedsF16: true`；編碼器是 ViT 類，可參考 O13a 骨架但要先核對 SAM 結構 |
    | image-to-3d 姿態（MoveNet Thunder，找手臂） | transformers.js | 網頁版 | 否（未找到 cudaweb 呼叫） | 註冊表 14224 | 未接；執行路徑未查到，待查 |
    | 物件偵測 | 未知 | 未知 | 未知 | 桌面註冊表未找到 DETR／YOLO／OWL 類模型；`/image-to-3d` 的物件分割是用 SlimSAM 代替 | 「有沒有物件偵測模型」本次未定案；`renderer/src/vlm/vlm_core.js` 有偵測相關字樣，尚未核實 |
    | 音訊 YAMNet／Demucs／Basic Pitch | cudaweb 圖形 session（WebGPU） | 預設關（`audioGpu`） | 是（開關打開時） | `floating-assistant.js` 131348–131378；預設 86050 | 預設關 |
    | SDXS 生圖（CPU int8 版） | cudaweb 圖形 session | 預設關（`sdxsGpu`） | 是（開關打開時） | 105476–105495；預設 86051 | 預設關 |
    | Kokoro TTS | cudaweb 圖形 session | 預設關（`kokoroGpu`） | 是（開關打開時） | 90801–90820；預設 86052 | 預設關 |
    - 結論（第一步）：已接 cudaweb 的只有 midigen（部分）、音訊三個、SDXS、Kokoro，且全部預設關；深度、分割、姿態、物件偵測都沒有接。物件偵測的模型還沒定案。
    - **O15a 完成範圍（2026-11-18 第二步，唯讀）**：`docs/COVERAGE.cudaweb-models.md` 涵蓋 21 列：VLM 三個（Florence-2、SmolVLM、LLaVA）、Qwen3 網頁與桌面、studio LLM、深度、分割、姿態、物件偵測（查無模型）、midigen 桌面與網頁、Whisper、Kokoro、SDXS、音訊三個、MOSS、e5 嵌入、離線翻譯、ECAPA、原生 NRT。每列有執行環境、預設裝置、cudaweb 狀態、這台能否走 GPU、證據行號。第一步表中的 Whisper 與 MOSS 行號已在第二步核對。
    - **O15a 未完成（不要當成已完成）**：① 沒有任何真機量測（這台沒有 CUDA，WebGPU fp32 路徑也沒量過）；② 「缺哪些算子」只能給已知項（depth int8 在 WASM 缺 `ConvInteger`），完整清單要讀每個 ONNX 的節點，需要下載或讀瀏覽器快取，本次不做；③ 未完整追蹤的預設裝置：Whisper 的 `order`、SDXS 的 `pick.ep`、layered 引擎的 `ep`；④ `web-lazy/chunks/midigpu.js` 的 cudaweb 引用只有字串計數，沒有逐行核對；⑤ 桌面 Qwen 原生路徑只追到 lm_head；⑥ 物件偵測只搜了 `renderer/src`、`main-ext.js`、`nr-*.js`、`native-slot-model.js`，沒搜 `renderer/vendor` 與 `web-lazy`。
- [ ] **O15b 逐一補齊**，依「使用頻率 × 在這台的收益」排序；每個模型走既有做法：逐節點對 ORT 驗證 → 接線（預設關、失敗永久退回原路徑、兩處設定開關同步）→ 量前後（標硬體）。**無 f16 的卡不得因 f16 要求而退 CPU**，改用 f32／q8 路徑。
  - **進度（2026-11-18，node，仍不勾）**：
    - ①MoveNet（姿態）：`poseGpu` 設定（預設關），`FaVlm.poseDevicePlan`；只有 fp32、無 f16 閘門的權重才試 WebGPU，失敗永久退回 CPU（commit 39dd8fe42）。設定開關在 AI 助理設定的 gpu-compat 窗格。
    - ②Depth Anything V2 Small（深度）：`f32Gpu` 設定（預設關），`FaVlm.f32GpuVariant`：只有 CPU 權重是 fp32（已在 CPU 實測）、任務在白名單（depth-estimation）、有 WebGPU 時，才放行 GPU 的 fp32 版（回傳模型副本，原模型不動）；失敗永久退回 CPU。`vlm_core.test.js` 192 項通過（含 f32 閘門 14 項）。
    - **未驗證**：這台沒有真 GPU，兩條 WebGPU 路徑都沒有量測，也沒有對拍 WebGPU 與 CPU 的輸出；預設關。
    - **沒選 SlimSAM**：它的 CPU 權重是 q8，沒有 fp32 證據，所以不放行。
    - **桌面版設定頁**：`bootstrap.js` 的 `desktop` 分組沒有掛這兩個開關。該處註解記載 GPU 相容層刻意只放一處，所以只接在 AI 助理設定，這點與 O9 一致。
    - **未完成**：web-lazy 與 renderer bundle 還沒用 `build-assistant.js` 重建（另一個 session 正在重寫 web-lazy 產物，本次未碰）；發布前要先建置。
    - **SlimSAM 端到端（2026-11-18，真 Chrome，app 的 `_segmentObjects`，新 bundle）**：CPU（預設）16 個候選、20.8 秒；`samGpuLib` 開＋`device: gpu`（先前跑過 CPU）：device 為 gpu，沒有退回 CPU，第一次 23.6 秒（含 3.7.5 WebGPU 模型載入），第二次 14.0 秒；最佳候選遮罩 IoU 0.968（CPU 分數 0.975、GPU 分數 0.980）。結果：`scripts/eval/o15b_sam_e2e.result.json`。
      - **發現並修正的 bug（影響所有 GPU 偏好的離線模型）**：先跑過 CPU 後，GPU 偏好會被靜默退回 CPU。根因：`_vlmEnsureLoaded` 的快取檢查迴圈掃整個裝置順序，已載入的 CPU 模型先命中，於是從不嘗試 WebGPU。修正：快取檢查只看偏好的第一個裝置。
      - 已改為預設開（2026-11-18，使用者確認）：設定鍵改名為 `samGpuLib2`（舊鍵 `samGpuLib` 在這個 origin 的已儲存設定裡存著預設 'off'，會蓋掉新預設，所以改名；同 `gpuAccel` 的做法）。驗證：全新載入的頁面 `samGpuLib2` 預設 'on'；`device: gpu` 不設定任何開關也拿到 gpu、沒有退回 CPU（第二次 11.6 秒）。速度注意：端到端含 16 次解碼，加速約 1.5 倍；單點的 encoder＋decoder 測試是 2.4 倍。
- [ ] 範圍外要如實標：沒有真權重、載入太重、或遇到 cudaweb 缺的算子（例如特殊卷積、非常規操作）的，記「未完成：原因」，不要宣稱全部完成。

## 剩餘項目（2026-11-18 重讀整份清單後列出；每項的原因）

未勾的項目與仍未完成的部分（依清單順序）：

- **O6 執行模型（批次與緩衝區池）**：真 Qwen 區塊還沒接進批次（q8mm、注意力、MatMulNBits 與 norm／rope／silu 在同一個 submit 內）；「每層一次 submit」沒有對真模型量；stepOnce 每步 L+1 次 submit 的減少需要真 GPU 量測（舊顯卡有 TDR 風險）。
- **O7 融合與其他核心**：rope＋QK 融合（rope_qkv_fused）未接；融合前後在真模型上的時間未量（只量了合成小模型與 O6 的層形序列）。
- **O8 訓練路徑**：反向的批次化與 AdamW 融合未完成；主行程的訓練器沒有 GPU 執行期（需要主行程與渲染行程之間的橋接，要管理者決定方案）；f16 訓練未跑。
- **O9 自動調校與快取**：設定頁 UI（兩處）與 floating-assistant.js 的接線未做；瀏覽器端接真 GPU 計時未完成；兩套快取（kernel_race 的 localStorage 與 variant_race 的 IndexedDB）未統一。R4 的「自動調校」併入這一項，所以 R4 也未勾。
- **O11 建置與整合**：三件套與 gpu／vlm 的 node 測試已重跑；設定頁的 `bench_run.js` 基準（真 Chrome 設定頁）未驗。另兩個既有失敗（onnx_lite 測試與 gpu-mem-settings 的文字檢查）未修，見 O11 條目。
- **O12b 通用解碼骨架**：真 GPU 對拍未做（llm_skeleton_gpu 只以 CPU 替身驗證）；沒有 `llm_gpu.js` 這個檔名（骨架在 llm_skeleton*.js）。
- **O12c 覆寫機制**：qwen_gpu 還沒有改成「Qwen3 覆寫集合＋描述表」，目前只有 rmsq1 一項覆寫（登錄表與總開關已做）；「覆寫比通用快」未量（需要真 Chrome 載入 Qwen3 0.6B 權重）。
- **O12d 模型表與載入**：Llama 3.2 1B 的 sha256 來自 HF 的 LFS 標頭，尚未下載核對；app（floating-assistant.js）尚未呼叫 routeFor。
- **O13a LLaVA-Interleave Qwen 0.5B／O13b SmolVLM 256M／O13c Florence-2**：尚未完成真權重載入與 sha256 核對，VLM 接進 cudaweb 的完整路徑未做（視覺骨架只有 CPU 參考）。
- **O14a 入口盤點**：未完成。**O14b 全部改走優化路徑**：未完成（舊樸素核心的入口尚未改呼叫 mm_ops）。**O14c 使用者自寫核心的路徑**：部分完成，WGSL 的真卡驗證需要 NVIDIA 或其他真卡。**O14d 文件與範例**：部分完成。
- **O15a 全模型清單與覆蓋表**：覆蓋表已完成；真機量測與「這台上每個模型能否在 GPU 跑」的實測未勾。**O15b 逐一補齊**：未完成（依使用頻率與收益逐一做）。
- **R4 工作群組大小搜尋與自動調校**：搜尋已量（沒有勝出）；自動調校併入 O9，未完成。
- **G1 產生器、G4 選擇與驗證**：G1 部分完成（kernel_gen 的 describe／enumerate 等）；G4 的 variant_race 尚未與 mm_ops 全部接線（見 O9 的 A、B 項）。
- **範圍外（如實標）**：沒有真權重、載入太重、或 cudaweb 缺的算子（特殊卷積、非常規操作）的項目，依清單規則記「未完成：原因」。
- **既有的 node 失敗（2026-12-01 已處理）**：`scripts/gpu-mem-settings.test.js` 的 q4 文字檢查過期，已改為同時接受 `_qwenGpuChat` 與 `_qwenGpuChatBusy`（19 通過）；`gpu/full_param_readloss_test.js` 改用 studio-lib 子模組的假裝置（需要 js-gpgpu 解析，見完工計畫 L0-1）；`gpu/infer_ops_test.js` 已搬到子模組，原位置不存在。

## 完工盤點與完工計畫（2026-12-01，第二版：依提交重新核對）

**核對方法**：每項以 `git log` 的提交與提交內文為準；提交內文寫「仍未完成」的，照寫，不以舊的清單文字為準。第一版的錯誤已更正：O8、O9、O11、O13a／b／c、O12d（sha256）、O15b 原本被誤標為「未做」或「缺什麼」，已依提交改寫。

**分類**（只留真正的缺口）

| 項目 | 狀態 | 證據（提交） | 真正的缺口 |
|---|---|---|---|
| O6 執行模型 | 部分 | aeaecb47d 真 Chrome 層形批次 1 次 submit 對逐運算 6 次，逐位相同；b3dcc9758 qwen_gpu 已是每層一次 submit（node） | 真 Qwen3 區塊的 submit 計次與逐位比對（b3dcc9758 明寫仍未做） |
| O7 融合 | 部分 | 46578908a 融合 rmsq1 接進正式引擎（預設開）；aeaecb47d、o7_engine 真 Chrome 同機：合成模型逐位相同，解碼派發 35 對 39 | 真 Qwen3 模型上的逐位相同與計時。rope_qkv 不另接：qk 核心已涵蓋，不是缺口 |
| O8 訓練路徑 | 完成（驗收） | 89df73c43 真 Chrome 同機對照：舊路徑每步 84 次 submit、832.6 ms；整步 f32 每步 1 次 submit、29.6 ms；f16 30.1 ms；20 步 loss 最差相對差 1.85e-6（CPU f64）；a3d2202d0 交叉熵上裝置 | 產品訓練器的預設（未改，屬於決定，不是技術缺口） |
| O9 自動調校與快取 | 完成 | 96b5573a6 單一快取合一（createWinnerCache）；2b362e05f 設定頁窗格；46049932d 窗格移進 GPU 相容層；競賽已接 mm_ops（raceMatmul） | 無功能缺口。驗收頁 `scripts/eval/o9_race_check.html` 因子模組搬移而壞（見 L0-3），是驗收工具的問題 |
| O11 建置與整合 | 完成 | e42a785db、9b5db001e 等多次建置三件套重跑；本輪 L1-4 完成設定頁基準（見下） | 無 |
| O12a 結構描述 | 完成 | 既有勾選 | 無 |
| O12b 通用解碼骨架 | 部分 | 09822e385 `llm_skeleton_gpu` 整步 GPU 解碼，真 Chrome 對 CPU 參考最大相對誤差 ≤5e-7（三個小形狀各 8 步）；提交內文自述仍未完成 | 自製 mv 核心；沒有 q8、MatMulNBits、flash 進骨架；未在真模型上跑 |
| O12c 覆寫機制 | 部分 | 09822e385 覆寫開／關計時：rmsq1 34.1 ms 對 34.75 ms，在雜訊內，只記錄、未移除 | 只有 rmsq1 一項覆寫；Qwen3「覆寫集合＋描述表」未做 |
| O12d 模型表與載入 | 部分 | a9de8017e 本機 Llama 3.2 1B 的 sha256 與 LFS 值相符（ad53ed44…），檔案在 ai-temp\llama32-1b；llm_arch.js 的 routeFor 與其測試存在 | app 是否實際呼叫 routeFor 未查證（只在嵌入模組字串中找到）；`qwen_models.js` 泛化未確認 |
| O12e Llama 參考 | 完成 | a9de8017e ORT（WASM）參考與時間（prefill 4 詞元 891～1512 ms） | 無 |
| O12f Llama q8 | 部分 | ffbd0462d ONNX 讀取、q8 骨架 CPU／GPU 路徑載入，與真權重對拍 | 步 1 之後與 ORT 不一致，根因未定（提交內文：步 1 起未通過） |
| O13a LLaVA-Interleave | 部分 | 1ec073fa1 SigLIP 第 0／13／25 層、投影層與 Qwen2 整體 logits 真權重 CPU fp32 對拍通過；a3456499c patch 嵌入 | 真權重的 GPU（f16、q8）路徑對拍未見提交；視覺骨架的 GPU 版未見 |
| O13b SmolVLM 256M | 部分 | 85c75b1e1 語言解碼器真權重 CPU 對拍；8141e2c67 語言解碼器經 cudaweb gemv 真 Chrome 對拍（f32）；dc38fbb55 視覺＋影像位置＋語言解碼真 Chrome 對 ORT 通過（f32、f16） | q8 未過 |
| O13c Florence-2 | 部分 | 99bf131af DaViT patch 嵌入與語言編碼器第 0 層；a3456499c 解碼器交叉注意力（真權重，CPU fp32） | 完整視覺編碼器與完整語言編碼器、解碼器；GPU 路徑未見 |
| O14a 入口盤點 | 未做 | | 全部入口盤點 |
| O14b 全部改走優化路徑 | 部分 | 選核接線與 alpha／beta、轉置已完成（提交 e0f82b77d 起，見清單 O14b 段） | `gemv`、`dot`、`nrm2`、`sum` 的逐元素對拍與前後量測；WGSL 真卡驗證 |
| O14c 使用者自寫核心 | 部分 | `kernel_templates.js` node 16 項（只驗索引與階段邏輯，dbfa8566d） | reduce、transpose、scan 的 WGSL 真 GPU 驗證。這台的 Intel xe-lpg 是真 GPU，可以做（先前寫「需要 NVIDIA」是錯的，已更正） |
| O14d 文件與範例 | 部分 | DESIGN 11.1、11.2 與範例（JS 已 node 跑通，Python 未執行） | 前後量測的數字（需真 GPU 量） |
| O15a 全模型覆蓋表 | 部分 | `docs/COVERAGE.cudaweb-models.md` 21 列 | 物件偵測模型未定案；覆蓋表沒有真機量測 |
| O15b 逐一補齊 | 完成（驗收） | 397ac1f6c MoveNet 有人照片 WebGPU 對 CPU 一致（17 個關鍵點，座標差 6e-8）；同提交 Depth fp32 max\|Δ\| 5e-5、fp16 相對 L2 0.57%；ef53c87a3、b40502c96 SlimSAM 真 Chrome 端到端（3.7.5 WebGPU） | 預設開關的決定（poseGpu 等）需要使用者確認，屬於決定 |
| R4 工作群組搜尋 | 未做（併入 O9 的結果） | 搜尋已量，沒有勝出 | 無 |
| G1 產生器 | 部分 | kernel_gen describe／enumerate | 其餘未做 |
| G4 選擇與驗證 | 部分 | 競賽已接 mm_ops（見 O9） | variant_race 與 kernel_race 的合併（見 O9 的 96b5573a6） |

**本輪新完成：L1-4（O11 設定頁基準，真 Chrome）**
- 方法：真 Chrome 158、Intel xe-lpg，開本機 renderer/index.html，執行設定頁「GPU 運算後端基準」的同一支流程 `_gpuBenchRun`（設定預設三個形狀），ORT 由 jsdelivr 載入 onnxruntime-web@1.22.0。
- 結果：`scripts/eval/l1_4_bench_run.result.json`。
- 中位數（ms）：64×1024×1024：cudaweb 21.1（無效，cv 0.61）、ort-webgpu 8.0、ort-wasm 7.0；512×1024×1024：cudaweb 34.6（無效，cv 0.45）、ort-webgpu 22.6、ort-wasm 51.1；512×1024×3072：cudaweb 63.6（有效）、ort-webgpu 147.7、ort-wasm 157.1。
- 觀察：兩個形狀的 cudaweb 量測雜訊過大（cv ≥0.30），設定頁依規則判為無效，不建議它；需要重跑或加長量測才能下結論。512×1024×3072 的 cudaweb 有效且最快，但只代表這台。

**完工計畫（第二版；順序 L0→L3）**

**L0 — 環境與測試相依（不需 GPU）**
- L0-1 studio-lib 的 GPU 測試（`train_fused`、`train_step`、`wgsl_bindings`、`layer_batch`）解析 `js-gpgpu` 失敗。驗收：`node renderer/src/gpu/layer_batch_test.js` 結束碼 0（目前為 1）。檔案：`renderer/src/studio-lib/**`、`package.json`。
- L0-2 子模組 `js-gpgpu` 的 `opencl/clc_js_test.js` 長整數錯誤。驗收：`node renderer/src/gpgpu/opencl/clc_js_test.js` 全部通過。在子模組倉庫內處理。
- L0-3 `scripts/eval/o9_race_check.html` 路徑更新到子模組。驗收：真 Chrome 開頁，kernel_select 載入、無 error。

**L1 — 這台 Intel xe-lpg 上可驗證**
- L1-1 O14c 樣板 WGSL 真 GPU 驗證（reduce、transpose、scan）。驗收：新評估頁對 CPU 參考逐元素相同，輸出「全部通過」。新增 `scripts/eval/kernel_templates_gpu_check.html`。
- L1-2 O14b 的 `gemv`、`dot`、`nrm2`、`sum` 對拍與前後量測。驗收：各入口與參考的最大誤差 ≤ 容忍值，附前後毫秒數。
- L1-3 O12f Llama q8 步 1 不一致的根因。驗收：步 1 logits 與 ORT 參考差距在容忍值內，附結果 JSON。
- L1-4 已完成（見上）。L1-4 的後續：cudaweb 兩個形狀需加長量測，讓 cv 降到 0.30 以下，才有有效結論。驗收：重跑後 cudaweb 列 valid 為 true 的形狀數增加。

**L2 — 真模型量測（需 Intel；權重已在 ai-temp 的部分不用再下載）**
- L2-1 O6 真 Qwen3 區塊的 submit 計次與逐位比對。驗收：每層 submit 次數附計數，結果與逐運算版逐位相同。
- L2-2 O7 真 Qwen3 模型上融合前後逐位相同與計時。驗收：同機計時附硬體，逐位相同。
- L2-3 O13b SmolVLM 的 q8 路徑（目前唯一未過的）。驗收：與 ORT 對拍的誤差在容忍值內，或記錄根因。
- L2-4 O13a、O13c 的 GPU（f16／q8）路徑與真權重對拍。驗收：與 CPU 參考逐元素對拍。
- L2-5 O12b 骨架加入 q8、MatMulNBits、flash，並在真模型上跑。驗收：與 CPU 參考在容忍值內。
- L2-6 `web-lazy` 與 renderer bundle 用 `build-assistant.js` 重建（先與另一個 session 協調）。驗收：建置成功，三件套測試通過。

**L3 — 需要使用者決定，或範圍外**
- L3-1 O8 產品訓練器的預設（改為整步一次提交的決定）。
- L3-2 O15b 的 poseGpu、深度等預設開關（需使用者確認，見 397ac1f6c 的建議）。
- L3-3 O12d 確認 app 是否呼叫 routeFor；若沒有，決定要不要接。
- L3-4 O15a 物件偵測模型是否要做（目前未定案）。
- L3-5 任何 NVIDIA／CUDA 的量測：範圍外，這台沒有。

**可並行的獨立小任務**（檔案互不重疊；清單只由整合者改）
- A：L0-1（`renderer/src/studio-lib/**`、`package.json`）
- B：L0-3（`scripts/eval/o9_race_check.html`）
- C：L1-1（新增 `scripts/eval/kernel_templates_gpu_check.html`）
- D：L1-3（`renderer/src/gpu/llm_skeleton*.js` 與新評估頁）
- E：L2-3（`renderer/src/vlm/**` 與 SmolVLM 評估頁）
- L0-2 在子模組內，獨立於以上。

**不碰的檔案**：`renderer/src/floating-assistant.js`（WebNN worker 正在改它）。
