# DESIGN.gpgpu：gpgpu 套件總設計

狀態：設計與分析文件（2026-11-29）。本輪**沒有搬移、沒有改名、沒有改任何產品原始檔**。唯一新增的程式檔是只讀分析腳本 `scripts/gpgpu-deps.js` 與其測試 `scripts/gpgpu-deps.test.js`。
搬移步驟與驗證閘門見 [DESIGN.gpgpu.move-plan.md](DESIGN.gpgpu.move-plan.md)。

本文所有數字來自 `node scripts/gpgpu-deps.js`（只讀掃描 `renderer/src/gpu/` 頂層 `.js`）或實際 grep／讀檔；沒有實測或讀到的寫成「未驗證」。

---

## 0. 範圍與目的

`renderer/src/gpu/` 現在混了四種東西：GPU 基礎層、運算層、OpenCL 與 cudaweb 的前端、以及模型與訓練程式（客戶）。測試與評估檔也散在同一資料夾。目標是把 GPU 運算拆成一個可以單獨強化的套件，模型與訓練留在外面當客戶。

非目標（本文不做）：不改 cudaweb 或 OpenCL 的演算法；不改熱更新與發布流程（由管理者負責）。

---

## 1. 現況盤點（實測數字）

| 項目 | 數字 | 來源 |
|---|---|---|
| 頂層 `.js` 檔（不含子資料夾） | 221 | `analyze()` 的 `files` |
| 其中測試（`_test.js`、`.test.js`） | 116 | 檔名規則 |
| 其中工具（bench、runner、node_eval） | 6 | 檔名規則 |
| 非測試非工具（分層的主體） | 99（基礎 25、運算 29、OpenCL 14、cudaweb 2、客戶 29） | 同上 |
| 未分類 | 0 | 同上 |
| 非 js 檔 | `.py` 4 個（`async_overlap_fake_bench.py`、`cudaweb_py_test.py`、`fa_gpu_py_test.py`、`mp_shim_py_test.py`）、`profile_priors.json`；子資料夾 `examples/`（未遞迴掃描）；另有一個隱藏資料夾 `.floating-assistant/`（見 §5 第 8 點） | `readdir` |

註：使用者描述的「105 個非測試 js」＝ 99 個分層檔 + 6 個工具檔。

**require 邊**：363 條（同資料夾）。**UMD 全域邊**：52 條。**正式程式的注入接線**：0 條可靜態追蹤（見 §3.3）。
**跨資料夾 require**：9 個檔（全是測試，加上 `full_param_step_device.js` → `studio/llm_full_data.js`、`nr_gen_params.js` → `../../../nr-gen-params.js`）。

---

## 2. 分層

分層規則（rank 越小越下層）：基礎 0；運算、OpenCL 前端、cudaweb 前端 為 1；客戶 2。**合法方向是高 rank 依賴低 rank**。違規＝下層依賴上層。測試與工具不參與判定。

> 分層是本文的決定（見 §5），不是既有程式的分層。現在有 13 條違規（§3.2），搬移前要先清掉。

### 2.1 基礎層（base，25 檔）

檔案：`gpu_core`、`kernel_gen`、`kernel_templates`、`kernel_select`、`kernel_race`、`gpu_pool`、`gpu_mem`、`gpu_async_queue`、`gpu_preload`、`gpu_race_device`、`device_pick`、`variant_race`、`variant_table`、`mm_geom`、`kir`、`kir_gen`、`kir_webgl2`、`kir_webgpu`、`kir_host_hooks`、`kir_conformance_cases`、`graph_session`、`profile_priors`、`nr_gen_params`、`mp_core`、`gpu_fakes`。

- **職責**：WebGPU 與 WebGL2 的裝置、管線與緩衝區池；核心 WGSL 與 KIR 產生；核函式選擇與競速；裝置能力探測；非同步佇列。
- **對外介面（已讀 `module.exports` 確認）**：
  - `gpu_pool`：`createPool, poolFor, pipelineFor, bucketOf, DEFAULT_CAP_BYTES`
  - `gpu_async_queue`：`createGpuQueue, QueueFullError`
  - `device_pick`：`decide, cpuBench, gpuBench, probe, FEATURES, MIN_GFLOPS, CPU_FACTOR`
  - `kernel_select`：`DEFAULT_CAPS, probeCaps, tierOf, pickVariant, VARIANTS, meets, capsHash, shapeBucket, cacheKey, pickWithCache, medianOf, chooseWinner, raceVariants, createWinnerCache, defaultStorage, WINNER_KEY`
  - `mm_geom`：`mmGeomWgsl, mmGeomDims, mmVec4TWgsl, mmVec4TOk, mmPipeWgsl`
  - `gpu_core`、`gpu_mem`、`kernel_gen`、`kir*`、`gpu_preload` 的匯出是 UMD 工廠（`factory(...)`），未逐一列出。
- **細節在哪**：`DESIGN.webgpu-cuda.md`（根目錄）、`DESIGN.core-ir.md`（根目錄）、`TARGET.cudaweb-cublas.md`（docs）。
- **狀態**：嵌入到 `floating-assistant.js` 的部分見 `scripts/embed-code-ui.js`（GPU 核心、GPU 相容層、KIR 串接）。
- **測試入口**：`gpu_core.test.js`、`gpu_mem.test.js`、`gpu_pool_test.js`、`gpu_async_queue_test.js`、`device_pick_test.js`、`kernel_select_test.js`、`kir_test.js`、`kir_webgpu_test.js`、`kir_conformance_test.js`（由 `scripts/run-core-tests.js` 列名執行）。
- **未驗證**：這些測試是否都在 `run-core-tests.js` 內（只確認其中列出 32 行含 `renderer/src/gpu/`，未逐一對照）。

### 2.2 運算層（ops，29 檔）

檔案：`nn_ops`、`mm_ops`、`mm_splitk`、`mm_subgroup`、`mm_tile_wg`、`conv_ops`、`conv_im2col`、`attn_ops`、`attn_gpu`、`attn_splitkv`、`fused_ops`、`infer_ops`、`infer_poc_core`、`head_service`、`matmulnbits_ref`、`matmulnbits_gpu`、`matmulnbits_splitk`、`q8mm_splitk`、`o1m_uniform`、`o1m_tex`、`cpu_gemm`、`cpu_gemm_rows`、`cpu_gemm_wasm`、`cpu_gemm_offload`、`cpu_gemm_race`、`cpu_share`、`hetero_split`、`hetero_rates`、`hetero_rates_idb`。

- **職責**：矩陣乘、卷積、注意力、融合運算、推論用運算；CPU 與 GPU 分流（cpu_share、hetero_*）。
- **對外介面（已讀確認）**：
  - `nn_ops`：`rmsnorm, softmax, silu, rope, adamw, createBatch, runWgsl, getDevice, getGl, glSupport, glRun, tryLayers, nnBackendInfo, withMeasureLock, requestExclusiveGpu, registerIdleGpuHolder, NN_OPS, WGSL_*`
  - `mm_ops`：`matmul, matmulRef, matmulInt, plan, pickMatmulKernel, setMatmulCaps, raceMatmul, initMatmulTuning, setOffloadCrossover, rerunMatmul, WGSL_MM_*`
  - `conv_ops`：`conv1d, conv2d, convT2d, convInt1d, norm1, norm2, normT, WGSL_CONV*`
  - `cpu_share`：`createCpuShare, cpuRowsRef, workerSource, getShared, cpuPathFor, MIN_FLOPS, MIN_ROWS, MAX_CPU_RATIO`
- **依賴（`analyze()` 實測的 require 邊）**：`nn_ops` → `gpu_core`、`gpu_pool`、`mm_geom`；`mm_ops` → `nn_ops`、`gpu_core`、`kernel_select`、`mm_subgroup`、`mm_splitk`、`cpu_share`、`cpu_gemm_offload`、`variant_race`、`profile_priors`。全部是運算層到基礎層，方向正確；`mm_ops` ↔ `nn_ops` 是運算層內部依賴。
- **細節在哪**：`DESIGN.webgpu-cuda.md`（根目錄）、`docs/DESIGN.cudaweb-matmul.md`、`docs/DESIGN.cudaweb-hetero*.md`、`docs/DESIGN.cudaweb-dispatch-fusion.md`。
- **狀態**：cudaweb 的 matmul、hetero、dispatch 融合各有設計文件（內容未逐篇讀，只確認存在）。
- **測試入口**：`nn_ops_test.js`、`mm_ops_test.js`、`conv_ops_test.js`、`attn_ops_test.js`、`fused_ops_test.js`、`cpu_share_test.js`、`hetero_split_test.js` 等。
- **未驗證**：運算層與基礎層之間是否有循環（只看到單向的 ops → base 邊，未跑循環檢查）。

### 2.3 前端：OpenCL（frontend-opencl，14 檔）

檔案：`cl_front`、`cl_host_ops`、`cl_host_page`、`cl_host_stdio`、`cl_icd`、`cl_cache`、`clc_js`、`clc_spv`、`spv_asm`、`spv_fixtures`、`spv_js`、`spv_kir`、`spv_tables`、`spv_wasm`。
另有 `renderer/src/uml/llvm_cl_icd.js`（不在 gpu 資料夾，嵌入時接在 KIR 之後，見 `scripts/embed-code-ui.js` 第 414 行）。

- **職責**：把 OpenCL C 與 LLVM IR 經 SPIR-V 轉成 KIR，最後由 KIR 後端執行；提供 OpenCL ICD 介面。
- **對外介面（已讀確認）**：`clc_js` 與 `clc_spv` 是 UMD 工廠；`spv_kir` 的工廠參數為 `spv_tables`、`spv_js`；`cl_icd` 掛 `FaClIcd`；`cl_front` 掛 `FaClFront`。
- **依賴（實測 UMD 邊）**：`cl_icd` 讀取 `FaSpvWasm`、`FaSpv`、`FaClc`、`FaClFront`、`FaKir`、`FaSpvKir`、`FaClc2Spv`，全部由 OpenCL 前端或基礎層（`kir`）提供，方向正確。`cl_front` 本身沒有依賴邊。
- **細節在哪**：`DESIGN.pyopencl.md`（根目錄）、`HANDOFF.llc-opencl.md`（根目錄）、`DESIGN.core-ir.md`（根目錄）。
- **狀態**：未逐篇讀這三份文件的最新狀態。
- **測試入口**：`cl_*_test.js`、`clc_*_test.js`、`spv_*_test.js`、`cl_real_layer.test.js`、`cl_backend_py.test.js`、`cudaweb_py_test.py`（Python 測試，不歸本套件的 node 測試）。
- **未驗證**：OpenCL 前端與 cudaweb 前端是否共用 KIR 的全部路徑（只確認 KIR 嵌入順序）。

### 2.4 前端：cudaweb（frontend-cudaweb，2 檔）

檔案：`cudaweb_runtime.js`、`cudnn_subset.js`。另有 `renderer/src/gpu/cudaweb_py_test.py`（測試）與 `pybridge/cudaweb.py`（根目錄 `pybridge/`，未驗證是否在本套件內；本輪未讀）。

- **職責**：提供 cudaweb 的運行環境（`createRuntime`）、matmul 與 matmulMany；cudnn 子集（UMD）。
- **對外介面**：`cudaweb_runtime` 的 `createRuntime(o)`，`o` 為注入物件（`o.nn`、`o.mm`、`o.navigator`、`o.device`）；`rt.matmul(A,B,m,k,n,fl)`、`rt.matmulMany(items)`。
- **依賴**：`cudaweb_runtime` 依賴 `train_fused`（客戶層）— **違規**，見 §3.2。
- **細節在哪**：`docs/DESIGN.cudaweb-hetero-data-parallel.md`、`docs/DESIGN.cudaweb-hetero.md`、`docs/DESIGN.cudaweb-matmul.md`、`docs/TARGET.cudaweb-cublas.md`、`docs/INVENTORY.cudaweb-entries.md`、`docs/INVENTORY.cudaweb-training.md`、`docs/PLAN.cudaweb-training-phases.md`、`docs/HANDOFF.cudaweb-*.md`。
- **測試入口**：`cudaweb_runtime_test.js`、`cudnn_subset_test.js`、`cudaweb_py_test.py`。

### 2.5 客戶：模型與訓練（client，29 檔）

檔案：`qwen_*`（chat、decode、decode_q4、gpu、models）、`whisper_*`（attach、enc、gpu）、`moss_*`（decoder、gpu、local、sampling）、`midi_*`（decoder、gpu、session）、`llm_*`（arch、skeleton、skeleton_gpu、q8_onnx）、`llava_skeleton`、`smolvlm_skeleton`、`vit_skeleton`、`onnx_interp`、`onnx_lite`、`onnx_ops_more`、`train_fused`、`train_step_device`、`full_param_fused`、`full_param_step_device`。

- **職責**：用基礎層與運算層做模型推論與訓練。不應被下層引用。
- **違規來源**：`graph_session`（基礎）與 `head_service`、`infer_poc_core`（運算）依賴 `onnx_lite`；`cudaweb_runtime` 依賴 `train_fused`；`gpu_fakes`（基礎）依賴 `train_fused`、`train_step_device`、以及若干運算模組。
- **細節在哪**：`docs/PLAN.cudaweb-training-phases.md`、`docs/CHECKLIST.cudaweb-optimize.md`、`DESIGN.webgpu-cuda.md`（各模型章節）。

### 2.6 工具與測試（不分層）

- 工具：`bench_core`、`bench_run`、`cpu_gemm_bench`、`cpu_gemm_multi_bench`、`cpu_gemm_race_run`、`node_eval`。`node_eval.js` 檔頭寫明給 `scripts/eval/` 的逐節點對拍用（被引用的檔案未逐一核對，未驗證）。
- 測試：116 檔，不分層，可以依賴任何層。

---

## 3. 依賴分析

### 3.1 方法（`scripts/gpgpu-deps.js`）

- 只讀：`fs.readFileSync`、`readdirSync`，不寫檔。
- 三種邊：
  1. `require('./x.js')`：同資料夾。`require('../…')` 另列為跨資料夾。
  2. UMD 全域：`.FaXxx = …` 為提供方，`.FaXxx` 讀取為使用方。提供方只看 gpu 資料夾內的賦值；嵌入腳本替模組掛的全域（`self.FaKernelSelect = module.exports` 等）另外記錄，不算提供方。
  3. 依賴注入：`const V = require('./x.js')` 之後在 `key: V` 出現，而且 `key` 在被注入方讀取清單（`o.key.fn(…)`）中，且呼叫端不是測試或工具。
- 註解行（`//`、`*`、`/*` 開頭）略過；字串內的 `require` 文字仍會被計入（已知限制）。
- 分層規則見 §2。測試與工具不判定違規。
- 測試：`node scripts/gpgpu-deps.test.js`（假資料夾測三種邊與違規、真實資料夾測已知違規與跨資料夾 require）。已通過。

### 3.2 反向依賴違規（13 條，實測）

| 來源（層） | 目標（層） | 型態 | 位置與性質 |
|---|---|---|---|
| `gpu_fakes.js`（基礎） | `nn_ops.js`（運算） | require | 測試替身依賴運算 |
| `gpu_fakes.js`（基礎） | `fused_ops.js`（運算） | require | 同上 |
| `gpu_fakes.js`（基礎） | `matmulnbits_ref.js`（運算） | require | 同上 |
| `gpu_fakes.js`（基礎） | `attn_gpu.js`（運算） | require | 同上 |
| `gpu_fakes.js`（基礎） | `train_fused.js`（客戶） | require | 同上（模型） |
| `gpu_fakes.js`（基礎） | `train_step_device.js`（客戶） | require | 同上（模型） |
| `graph_session.js`（基礎） | `onnx_lite.js`（客戶） | require | 基礎層接模型格式 |
| `graph_session.js`（基礎） | `onnx_interp.js`（客戶） | require | 同上 |
| `head_service.js`（運算） | `onnx_lite.js`（客戶） | require | 運算接模型格式 |
| `head_service.js`（運算） | `onnx_lite.js`（客戶） | UMD `FaOnnxLite` | 同上（經全域） |
| `infer_poc_core.js`（運算） | `onnx_lite.js`（客戶） | require | 同上 |
| `cudaweb_runtime.js`（前端） | `train_fused.js`（客戶） | require | 只為了 `pickForwardPrecision`（函式應移到基礎層） |
| `kir_host_hooks.js`（基礎） | `cl_front.js`（前端 OpenCL） | UMD `FaClFront` | 基礎層依賴 OpenCL 前端 |

注意：`gpu_fakes.js` 是測試替身，但它位在基礎層的資料夾，我把它歸為基礎（§5）。若日後移到 `tests/`，這 6 條違規會消失，但要先確認沒有正式程式依賴它（**未驗證**：本輪只看到 gpu 資料夾內的引用，沒搜 renderer 其他資料夾）。

### 3.3 依賴注入

- 正式程式（非測試）中，**靜態追蹤不到的注入點**：`full_param_step_device.js` 第 356 行 `fullParamStepDevice({ nn: nn, … })` 的 `nn` 來源不在本檔的 `require` 綁定裡（未驗證其來源；可能在函式參數）。
- 被注入方讀取的 key（`o.key.fn(…)`）：`nn` 6 處、`mm` 1 處、其他 `v`、`colors`、`mvp`、`offset`、`store`、`WE` 為非模組資料，與注入無關。
- 結論：`o.nn`、`o.mm` 是實際的注入點；它們的呼叫端大多在測試檔（`train_head_test.js`、`layer_batch_test.js`、`train_step_test.js`）與 `full_param_step_device.js`。注入的實際接線（studio、floating-assistant）**未在本輪追蹤**（見 §6）。

### 3.4 UMD 未解析的全域

分析器在 gpu 資料夾內找不到提供方的全域：

| 讀取者 | 全域 | 由誰提供（已 grep 確認） |
|---|---|---|
| `attn_gpu.js` | `FaNnOps` | 沒有 gpu 內的提供方（`nn_ops.js` 只有 `module.exports`）；嵌入腳本是否提供，未驗證（grep 只確認了 `FaKernelSelect`） |
| `head_service.js` | `FaInferOps` | 未驗證 |
| `kernel_race.js` | `FaKernelSelect` | `scripts/embed-code-ui.js` 第 759 行 `self.FaKernelSelect = module.exports` |
| `variant_race.js` | `FaKernelSelect` | 同上 |
| `matmulnbits_splitk.js` | `FaMatmulNBitsRef` | 未驗證 |
| `qwen_chat.js` | `FaNrGenParams` | 未驗證（`nr_gen_params.js` 的 UMD 名稱未確認） |
| `qwen_decode.js` | `FaInferOps` | 未驗證 |

這些全域在 node 測試中靠 `require`，在瀏覽器靠嵌入腳本的順序。**這是搬移時最容易出錯的地方**：全域名稱與嵌入順序綁在一起，改路徑不會報錯，只會在瀏覽器執行時才爆。

### 3.5 跨資料夾依賴（gpu 以外）

- `full_param_step_device.js` → `renderer/src/studio/llm_full_data.js`（實際執行路徑，非測試）。
- `nr_gen_params.js` → `desktop-app/nr-gen-params.js`（根目錄，node 測試轉接；註解說明不嵌入）。
- 反向：`renderer/src/studio/` 與 `scripts/eval/` 大量引用 gpu（見 §4）。

---

## 4. 外部引用（gpu 路徑被誰用）

實測（grep，範圍 `desktop-app/`，排除 `node_modules` 與 gpu 資料夾本身）：引用 `renderer/src/gpu` 的檔共 **183 個**。主要來源：

- `scripts/embed-code-ui.js`：14 行，硬編碼 gpu 檔名清單（見搬移計畫 §2）。
- `scripts/run-core-tests.js`：32 行，列出測試路徑。
- `scripts/eval/*.html`、`*.js`：130 個檔（評估頁以路徑引用）。
- `renderer/src/floating-assistant.js`：11 行（多數是嵌入後的字串內容與註解，未逐行核對，**未驗證**）。
- `renderer/src/studio/`、`renderer/src/gpu/`（自身）、`docs/`（HANDOFF、CHECKLIST、PLAN、DESIGN 系列，全部是文字引用）。

`package.json` 的 `files`：`renderer/**/*` 已包含整個 renderer，`!renderer/src/**` 排除原始碼，只加入 `renderer/src/recipe/judge_core.js`。所以 gpu 資料夾**不需要**改 `files`（已讀 package.json 確認）。

`scripts/build-web-lazy.js`、`scripts/web-lazy-check.js`、`build-assistant.js`：本輪讀取，三檔內**沒有** `gpu` 路徑字串（grep 無結果）。`build-web-lazy.js` 依 `floating-assistant.js` 的區塊標記切分（未逐行核對）。因此 web-lazy 本身不直接綁 gpu 路徑，但它切的是 `floating-assistant.js`，嵌入內容改變會影響切分。

---

## 5. 本文的決定（歧義自決，管理者可代決）

1. **分層以 rank 判定**：基礎 0、運算與兩個前端 1、客戶 2。運算與前端同層，互相可以依賴。理由：cudaweb 與 OpenCL 前端都要用運算層（例如 `cudaweb_runtime` 用 `nn_ops`）。
2. **`gpu_fakes` 歸基礎層**（測試替身）。理由：它在基礎資料夾且由測試使用。它的 6 條違規一起列出。
3. **`mp_core` 歸基礎層**：檔頭寫明是純排程邏輯、不碰 Worker／Pyodide。
4. **`node_eval` 歸工具**：檔頭寫明是 `scripts/eval/` 逐節點對拍用。
5. **`bench_*`、`cpu_gemm_bench`、`cpu_gemm_multi_bench`、`cpu_gemm_race_run` 歸工具**：檔名判定，未逐一讀內容。
6. **`cpu_gemm*`、`hetero_*`、`cpu_share` 歸運算層**（不歸基礎）。理由：依賴 `cpu_gemm_wasm` 與 worker，但沒有依賴客戶。未驗證是否應歸基礎。
7. **`examples/` 子資料夾不納入分層**（未遞迴掃描）。
8. **`.floating-assistant/`**：在 `renderer/src/gpu/` 的 `readdir` 結果中出現過（一個隱藏資料夾，內容未讀）。它不在 `git status -- renderer/src/gpu` 中。**未驗證來源**，搬移前要先弄清楚，不要搬。

---

## 6. 未驗證與未做

- 未驗證：`run-core-tests.js` 是否涵蓋 gpu 的全部測試（只確認有 32 行引用 gpu 測試）。
- 未驗證：`FaNnOps`、`FaInferOps`、`FaMatmulNBitsRef`、`FaNrGenParams` 在嵌入腳本中的提供方（§3.4）。
- 未驗證：注入點 `nn:` 在 studio 與 floating-assistant 的實際接線（§3.3）。
- 未驗證：`renderer/src/floating-assistant.js` 的 11 行引用逐行內容（§4）。
- 未驗證：`pybridge/cudaweb.py` 與 Python 測試的依賴（未讀）。
- 未做：未跑 `scripts/run-core-tests.js`、未跑 `embed-code-ui.js`、未跑 `web-lazy-check.js`（本輪只產出文件與分析，不驗證產品程式）。
- 未做：OpenCL 與 cudaweb 三份 `HANDOFF`／`DESIGN` 文件只確認存在，未讀最新內容。

---

## 7. 章節索引（現有分散文件，全部確認存在）

| 文件 | 位置 | 與本套件的關係 |
|---|---|---|
| `DESIGN.webgpu-cuda.md` | 根目錄 | 基礎層與運算層的總設計（注意：**不在 docs/**，原任務列為 docs/，已更正） |
| `DESIGN.pyopencl.md` | 根目錄 | OpenCL 前端 |
| `DESIGN.core-ir.md` | 根目錄 | KIR（核心中間表示） |
| `HANDOFF.llc-opencl.md` | 根目錄 | OpenCL／llc 交接 |
| `docs/DESIGN.cudaweb-dispatch-fusion.md` | docs | 運算層的派發融合 |
| `docs/DESIGN.cudaweb-hetero.md`、`docs/DESIGN.cudaweb-hetero-data-parallel.md` | docs | 運算層的 CPU／GPU 分流 |
| `docs/DESIGN.cudaweb-matmul.md` | docs | 運算層 matmul |
| `docs/TARGET.cudaweb-cublas.md` | docs | 基礎層 kernel_gen 的目標 |
| `docs/INVENTORY.cudaweb-entries.md`、`docs/INVENTORY.cudaweb-training.md` | docs | 客戶層清單 |
| `docs/PLAN.cudaweb-training-phases.md` | docs | 客戶層（訓練）分階段計畫 |
| `docs/HANDOFF.cudaweb-*.md`、`docs/CHECKLIST.cudaweb-*.md` | docs | 各子層交接（引用 gpu 路徑很多） |

---

## 8. 後續

- 搬移依 [DESIGN.gpgpu.move-plan.md](DESIGN.gpgpu.move-plan.md) 分步進行。第一步（只加清單與檢查，不搬檔）可以獨立做。
- 違規清理（§3.2）是產品程式變更，應各自成為一步，有自己的測試。
- 本文不做發布、推送或合併。
