# DESIGN.gpgpu.move-plan：gpgpu 搬移計畫

狀態：計畫（2026-11-29）。本輪**不搬移**。所有路徑與行號都已用 grep 或讀檔確認；沒確認的寫「未驗證」。
前提與分層見 [DESIGN.gpgpu.md](DESIGN.gpgpu.md)。

---

## 1. 目標目錄結構（提案）

提案採用 **A 方案**：分層後搬移，模型留在 gpu 外。

```
renderer/src/gpgpu/
  core/      基礎層（25 檔，§2.1 of DESIGN.gpgpu.md；違規清完後才搬 kir_host_hooks、gpu_fakes）
  ops/       運算層（29 檔）
  opencl/    OpenCL 前端（14 檔）＋ 相依的 uml/llvm_cl_icd.js 仍留在 renderer/src/uml/（本計畫不搬）
  cudaweb/   cudaweb 前端（2 檔）
  tools/     bench 與 runner（6 檔）
renderer/src/models/   客戶層（29 檔：qwen_*、whisper_*、moss_*、midi_*、llm_*、onnx_*、train_*、full_param_*、各 skeleton）
```

測試檔（116 個）跟著自己的模組移動，檔名不變，放在同一子資料夾。

**理由**：
- 套件邊界是「資料夾」。把客戶留在 gpgpu 外，套件才能單獨強化、單獨測。
- 目前 `renderer/src/gpu/` 只有 gpu 套件與客戶混在一起，改名比移動更有風險（每個 require 都要改）。
- `renderer/src/gpgpu/` 與現有 `renderer/src/gpu/` 名稱不同，避免搬一半時兩邊同名造成混淆。

**替代（B 方案，不推薦）**：不搬檔，只在 `scripts/` 加一份分層清單與棘輪測試。風險最低，但「單獨強化」做不到，只能當過渡（即 S1）。

---

## 2. 分步驟

每一步都是一個獨立 commit，都能單獨通過閘門，都能 `git revert` 回退。步驟之間有順序，但同一步內的檔案可以一起搬。

| 步 | 內容 | 會不會搬檔 | 回退 |
|---|---|---|---|
| S0 | 文件與只讀分析（本輪） | 否 | 刪三個檔 |
| S1 | 棘輪測試：分層清單寫進 `scripts/gpgpu-layers.json`，測試要求「每檔都有分層」與「違規清單不得增加」 | 否 | 刪檔 |
| S2a | 切斷 `cudaweb_runtime` → `train_fused`（把 `pickForwardPrecision` 移到基礎層） | 否 | revert |
| S2b | 切斷 `kir_host_hooks` → `cl_front`（UMD 全域改為注入） | 否 | revert |
| S2c | 切斷 `graph_session`、`head_service`、`infer_poc_core` → `onnx_lite`（讓 onnx 部分走注入或移到客戶） | 否 | revert |
| S2d | 切斷 `gpu_fakes` → 運算與客戶（測試替身拆出，或移到測試資料夾） | 否 | revert |
| S3 | 客戶層搬到 `renderer/src/models/` | 是（29 檔＋測試） | revert |
| S4 | OpenCL 前端搬到 `renderer/src/gpgpu/opencl/` | 是 | revert |
| S5 | cudaweb 前端搬到 `renderer/src/gpgpu/cudaweb/`，`tools/` 同步 | 是 | revert |
| S6 | 基礎與運算搬到 `renderer/src/gpgpu/core/`、`ops/` | 是 | revert |
| S7 | 清理舊資料夾（剩下的 `renderer/src/gpu/` 空殼）、更新 `docs/`、`scripts/eval/` 路徑 | 是（路徑字串） | revert |

共 **8 步**（S0–S7），S2 內含 4 小步，所以實際 commit 約 11 個。

**為什麼 S2 放在搬移之前**：違規不清掉，搬進 `core/` 會讓 `core/` 直接依賴 `models/`，搬完目錄結構就錯了，而且之後很難再發現。S2 是產品程式變更，每小步有自己的測試，不混在搬移裡。

**為什麼 S3 先搬客戶**：客戶是最上層，搬走之後下層的 require 只會少，不會多；搬客戶不會讓任何下層需要改路徑之外的東西。

---

## 3. 每步要同步修改的地方（已查實）

以下清單是 grep 與讀檔確認的。搬移時每一項都要改或確認。

### 3.1 `scripts/embed-code-ui.js`（14 處 `gpu/`，硬編碼清單）

| 行 | 內容 | 搬移時要改 |
|---|---|---|
| 75 | `embed('renderer/src/gpu/gpu_core.js', …, 'renderer/src/gpu/kernel_gen.js')` | core 路徑 |
| 77 | `embed('renderer/src/gpu/gpu_preload.js', …)` | core 路徑 |
| 88 | `closureOf` 內 `path.join(root, 'renderer/src/' + dir + '/' + n + '.js')` | 只接受單一 dir；跨資料夾時要改成接受完整路徑 |
| 92 | `closureOf` 的 `require` 正則 `require\(['"]\.\/([^'"]+)\.js['"]\)` | 只追同資料夾；搬到不同子資料夾後會漏邊，必須改成能解析 `../` |
| 100 | `closureOf('gpu', ['gpu_pool', 'nn_ops', 'train_fused', 'train_step_device', 'full_param_step_device'])` | dir 與入口要改；入口的 `train_fused`、`train_step_device`、`full_param_step_device` 會搬到 `models/` |
| 111 | MODS 清單 `['gpu_pool', 'nn_ops', 'infer_ops', 'onnx_lite', 'head_service']` | 每個 `'renderer/src/gpu/' + n` |
| 124 | MODS 清單（約 50 項，含 gpu 與客戶） | 同上，且要分兩個 dir |
| 260 | MOSS 清單 `['nn_ops', 'onnx_lite', 'moss_decoder', 'moss_gpu', 'moss_local', 'moss_sampling']` | 同上 |
| 274 | MIDI 清單 | 同上 |
| 411–417 | `FA_KIR_SRC` 的 `code` 陣列：`kir.js`、`kir_gen.js`、`kir_webgl2.js`、`kir_webgpu.js`、`cl_front.js`、`kir_host_hooks.js`、`cl_cache.js`、`cl_icd.js`、`clc_js.js`、`spv_tables.js`、`spv_js.js`、`clc_spv.js`、`spv_wasm.js`、`spv_kir.js`、`cl_host_ops.js`、`cl_host_page.js`，最後接 `renderer/src/uml/llvm_cl_icd.js` | **順序有依賴**（註解第 411 行：kir 在前、kir_gen 與 kir_webgl2 依序、cl_front 最後）；搬移時順序不能變 |
| 759–760 | `rdK('renderer/src/gpu/kernel_select.js')`、`rdK('renderer/src/gpu/kernel_race.js')`，內含 `self.FaKernelSelect = module.exports` | 路徑；`FaKernelSelect` 全域名稱不能改 |

### 3.2 `web-lazy`

- `scripts/build-web-lazy.js`（86 行）、`scripts/web-lazy-check.js`（53 行）：讀取後確認**沒有** `gpu` 路徑字串（grep 無結果）。
- 它切的是 `renderer/src/floating-assistant.js` 的區塊（`build-web-lazy.js` 第 81 行讀該檔）。嵌入內容變化會改變切分邊界，**每一步都要跑 `web-lazy-check.js`**（未驗證：本輪未執行）。

### 3.3 `build-assistant.js`

- 讀取確認：它把 `renderer/src/recipe/judge_core.js` 複製成 `judge-core.js`，**不涉及 gpu**。
- 本計畫不需要改它。（`build-assistant.js` 內嵌了大量生成的字串常數，不要手改；以 `embed-code-ui.js` 為準。）

### 3.4 `package.json`

- `files`：`renderer/**/*` 包含整個 renderer，`!renderer/src/**` 排除原始碼，只加 `renderer/src/recipe/judge_core.js`（已讀）。
- 結論：**搬移不需要改 `files`**。搬完要確認 `renderer/src/gpgpu/` 與 `renderer/src/models/` 也沒有被 `!renderer/src/**` 以外的規則誤排除（未驗證，S7 時檢查 `npm pack --dry-run` 的清單，未執行）。

### 3.5 `scripts/run-core-tests.js`（32 行含 `renderer/src/gpu/`）

- 列出的是測試檔路徑，搬移時每行要改。
- 未驗證：是否還有以資料夾通配（`renderer/src/gpu/*`）的規則；本輪只看到逐行列舉。

### 3.6 `scripts/eval/`（130 個檔引用 `renderer/src/gpu`）

- 多數是 `html` 的 `<script src>`，少數 `.js`。**搬移時 130 個檔要一起改**，否則評估頁會靜默失敗（頁面載入失敗不會報錯到 node 測試）。
- 建議 S7 寫一支一次性改寫腳本，並用 `git grep` 驗證結果為零（只在 `renderer/`、`scripts/`、`docs/` 三個範圍內搜尋，避免大範圍遞迴搜尋拖慢機器）。

### 3.7 `renderer/src/floating-assistant.js`（11 行引用 `renderer/src/gpu`）

- 其中多數是嵌入後的字串內容與註解（例如第 123048、123364、123517、144164、146711 行附近）。
- 這個檔是**嵌入產物**：`embed-code-ui.js` 會重寫它。不要手改這個檔，改 `embed-code-ui.js` 的清單後重新產生（未驗證：產生是否只改嵌入區塊）。
- **注意**：`renderer/src/floating-assistant.js` 是產品原始碼，`renderer/floating-assistant.js`（沒有 `src/`）與 `renderer/floating-assistant.min.js` 也含同樣內容（grep 結果）。這兩個是產物，依現有發布流程產生，本計畫不碰發布。

### 3.8 文件（`docs/`、根目錄）

- `docs/HANDOFF.cudaweb-inference.md`（19 行）、`docs/CHECKLIST.cudaweb-optimize.md`（19 行）、`docs/PLAN.cudaweb-training-phases.md`（9 行）、`docs/HANDOFF.cudaweb-optimize.md`（6 行）、`DESIGN.webgpu-cuda.md`（41 行）等。
- 這些是文字引用。S7 更新路徑；歷史交接文件不要改寫內容，只改路徑（需要時在檔尾加一行「路徑已於 S7 更新」）。
- 全 repo 引用 `renderer/src/gpu` 的檔共 **183 個**（實測，排除 node_modules 與 gpu 自身）。上面列的是主要的；其餘 **未逐一列出**，S7 必須重新 grep 確認為零。

### 3.9 `renderer/src/studio/` 與 `studio` 內的 require

- `full_param_step_device.js` 第 352 行 `require('../studio/llm_full_data.js')` 是**跨資料夾正式依賴**。搬到 `models/` 後，這條變成 `models/` 內部依賴，但 `studio/llm_full_data.js` 仍在 studio；路徑要改。
- `gpu_core.test.js` 第 628 行 `require('../studio/backend_core.js')`、`layer_batch_test.js`、`nn_ops_test.js`、`train_*_test.js` 也引用 studio（測試檔，實測）。
- studio 自己引用 gpu 的檔（`renderer/src/studio/studio_host.js` 等，實測列在 `cudaweb_runtime` 的 grep 結果）：**未逐一列出**，S3 前要重新 grep。

### 3.10 `nr_gen_params.js` 的跨根目錄 require

- `require('../../../nr-gen-params.js')`（實測）指向 `desktop-app/nr-gen-params.js`。搬到 `gpgpu/core/` 後層級會變，路徑要改；這個檔是 node 轉接，註解說明「不嵌入」，S6 時要確認嵌入腳本沒有依賴它（未驗證）。

---

## 4. 風險（每步最高的點）

| 步 | 最高風險 | 為什麼 | 怎麼擋 |
|---|---|---|---|
| S1 | 清單寫錯，誤把違規當合法 | 清單是人寫的 | 測試直接用 `analyze()` 的結果比對，不手寫 |
| S2a | `pickForwardPrecision` 搬走後，`train_fused` 其他呼叫端仍用舊路徑 | 函式有兩份入口 | grep 所有 `pickForwardPrecision` 呼叫；`cudaweb_runtime_test.js` 全過 |
| S2b | **UMD 全域改注入後，瀏覽器執行時 `FaClFront` 不存在，但 node 測試仍然過** | node 測試透過 `require` 走，不經過全域；這是測試盲點 | 必須有瀏覽器實跑（桌面版實機驗證，見 §5）；S2b 的閘門不只有 node 測試 |
| S2c | 把 onnx 部分移到客戶後，`graph_session` 的使用者（studio、eval）拿不到介面 | 依賴方向改了，呼叫端未清單化 | 先 grep `graph_session` 使用者（未做，S2c 時做） |
| S2d | `gpu_fakes` 被正式程式引用（不只是測試） | 本輪只看 gpu 資料夾內的引用 | 搬前 grep 全 `desktop-app/`（範圍限 `renderer/`、`scripts/`） |
| S3 | `closureOf` 只追同資料夾 `require`，客戶搬到 `models/` 後嵌入清單會少模組 | 見 §3.1 第 92 行 | S3 前改 `closureOf` 能解析 `../`；用嵌入前後的模組清單比對 |
| S3 | `full_param_step_device.js` 的 `../studio/` 路徑錯 | 相對路徑變了 | 測試 `full_param_readloss_test.js` 通過 |
| S4 | KIR 嵌入順序被改，`cl_front` 在 `kir_host_hooks` 之前執行 | 順序有依賴（§3.1 第 411 行） | 比對 `FA_KIR_SRC` 的 `code` 陣列前後相同 |
| S5 | `cudaweb_py_test.py`、`pybridge/cudaweb.py` 的路徑 | Python 側不在 node 測試內 | 未驗證：本輪未讀 `pybridge/`，S5 前先讀 |
| S6 | 運算層搬移時，`variant_race`、`kernel_select` 的 `FaKernelSelect` 全域名稱斷掉 | 名稱與嵌入順序綁定（DESIGN.gpgpu.md §3.4） | 全域名稱不改；`embed-code-ui.js` 第 759 行路徑改了但 `FaKernelSelect` 保留 |
| S7 | `scripts/eval/` 130 個頁面路徑漏改 | 靜默失敗 | `git grep` 驗證為零；抽樣在桌面版實跑 |
| 全程 | 有人在同一時間改 gpu 資料夾（見 §5） | 搬移會和他們的修改衝突 | §5 的凍結協議 |
| 全程 | `.floating-assistant/` 在 `renderer/src/gpu/` 下（`readdir` 看到；`git status` 未顯示於該路徑） | 來源未知，不知道是否依賴 gpu 路徑 | 搬移前先讀它的來源；不搬它，不刪它 |

---

## 5. 驗證閘門（每步）

每步都要過以下閘門。閘門失敗就回退該步，不往下做。

**通用**
1. `node scripts/gpgpu-deps.test.js` 通過（S1 起，含棘輪）。
2. 該步相關的 node 測試通過。測試清單來自 `scripts/run-core-tests.js` 中該步的測試（未驗證：`run-core-tests.js` 是否能在本機執行、耗時多久；執行前先確認）。
3. `git status` 只包含該步的檔案（用明確路徑提交，不用 `git add -A`）。

**嵌入與建置**
4. 執行 `node scripts/embed-code-ui.js` 後，檢查嵌入常數數量與名稱不變（以 `FA_` 開頭的 `const` 名單比對前後）。**注意**：這會改寫 `renderer/src/floating-assistant.js`；在把結果提交前，先確認 diff 只有字串內容與路徑變化。
5. `node scripts/web-lazy-check.js` 通過（未驗證：未執行過）。

**桌面版（實機）**
6. 用真 Electron 啟動評估（參考 `real_electron.run.js` 的複本作法，獨立 `--user-data-dir`、換埠，見 `3eab21f44`；未驗證：本輪未執行）。每項評估最多跑兩次就定案（使用者規則）。
7. S2b 必跑：確認 `FaClFront` 在瀏覽器執行時可讀取。

**網頁版**
8. `scripts/eval/` 抽樣 10 個 html 在本機 server 下載入，無 404（未驗證：未執行）。
9. S7 必跑：`git grep -n "renderer/src/gpu"` 在 `renderer/`、`scripts/`、`docs/` 三個範圍內結果為零（歷史文件除外，見 §3.8）。

---

## 6. 凍結協議（其他人修改這個資料夾時怎麼搬）

**目前的寫入者（依使用者與管理者說明，未在本輪驗證其即時狀態）**
- attn 子層：正在改 `renderer/src/gpu/train_step_device.js`、`full_param_step_device.js`、studio 與 `llm_full_*`。
- P2 子層：正在改 studio 的資料模組。

**本輪觀察（開工時點）**：`git status -- renderer/src/gpu` 無結果，即 gpu 資料夾沒有未提交修改；studio 與 `scripts/eval/` 未查。

**約定**
1. **S0、S1 不需要凍結**：只新增文件與測試檔，不碰產品原始檔。
2. **S2–S7 需要凍結**。凍結條件：
   - `git status -- renderer/src/gpu renderer/src/studio scripts/eval scripts/embed-code-ui.js` 無未提交變更；
   - 管理者在共享 notes 資料夾寫入一個凍結標記檔（建議檔名 `GPGPU-FREEZE.md`，內容包含開始時間、範圍、預計結束條件）；
   - 管理者確認 attn 子層與 P2 子層已停在提交點，並回報已提交的 SHA。
3. **凍結期間**：其他子層若有修改，要先提交並在共享 notes 回報，不要留在工作目錄。搬移者不 stash、不 reset、不切分支（遵守共享 stash 規則）。
4. **解凍**：每一步完成後解凍，其他子層重新讀取檔案（不要靠記憶）。若對方的修改檔案在搬移範圍內，對方要 rebase 到新路徑；搬移者不替對方解衝突。
5. **搬移窗口**：每步獨立窗口，窗口之間其他子層可以工作。窗口時長以單步閘門完成為止，不設固定時長。

未決：窗口是否由管理者統一排程，或每步由搬移者宣告。**本文件的決定**：由管理者代決，搬移者每步在 notes 寫明「開始／結束」與 commit SHA。

---

## 7. 提交與分支規則

- 每步一個 commit，訊息以繁體中文寫明步驟編號（例如「gpgpu S2a：…」）。不 squash，方便 revert。
- 提交只用明確路徑。
- 本計畫**不推送、不合併、不發布**。發布與熱更新由管理者負責；每一步完成後由管理者決定是否發布（參考 `DESIGN-liveupdate.md`，未讀）。

---

## 8. 未驗證清單（本輪未確認）

- `run-core-tests.js` 是否涵蓋 gpu 全部測試，以及執行時間。
- `embed-code-ui.js` 執行後的 diff 是否只限字串內容。
- `web-lazy-check.js` 的實際行為。
- `scripts/eval/` 130 個檔的引用形式（script 標籤還是 require）。
- `pybridge/cudaweb.py` 與 Python 測試的依賴。
- `studio/` 內引用 gpu 的完整清單（只看到代表性的幾個）。
- `renderer/src/floating-assistant.js` 的 11 行引用逐行內容。
- `.floating-assistant/` 的來源與用途。
- `nr-gen-params.js` 是否被嵌入腳本依賴。
- 桌面版與網頁版的實機驗證（本輪完全未執行）。

---

## 9. 兩個產品的目錄結構（補充，不改前面的 A 方案）

本章把 §1 的目錄提案擴成兩個產品。前提見 [DESIGN.gpgpu.md](DESIGN.gpgpu.md) §10–§12。

### 9.1 目標目錄（草案）

```
gpgpu/                                  底層套件（第一個產品）
  package.json                          name、version、exports、files（見 §9.3）
  index.js                              公開入口（只 re-export 公開 API，DESIGN.gpgpu.md §10.1）
  README.md、CHANGELOG.md、LICENSE、THIRD-PARTY.md
  core/        基礎層（gpu_core、gpu_pool、gpu_mem、gpu_async_queue、device_pick、kernel_*、variant_*、mm_geom、kir*、graph_session、mp_core）
  ops/         運算層（nn_ops、mm_*、conv_*、attn_*、fused_ops、infer_ops、matmulnbits_*、cpu_*、hetero_*、q8mm_splitk、o1m_*）
  opencl/      OpenCL 前端（cl_*、clc_*、spv_*；uml/llvm_cl_icd.js 仍在 renderer/src/uml/）
  cudaweb/     cudaweb 前端（cudaweb_runtime、cudnn_subset）
  platform/    平台轉接（navigator.gpu、process.stdin 等；cl_host_stdio、cl_host_page、cpu_gemm_rows 的平台段）
  tools/       bench 與 runner（bench_core、bench_run、cpu_gemm_bench、cpu_gemm_multi_bench、cpu_gemm_race_run、node_eval）
  examples/    範例（見 §9.2）
  tests/       測試（與 gpgpu 的核心一起移動；見 §9.4）

offline-training-studio/                應用產品（第二個產品）
  package.json                          dependencies: { "gpgpu": "^<宣告的範圍>" }
  index.js                              studio 公開入口（給宿主）
  core/        純核心（UMD）：asset_core、backend_core、checkpoint_core、eval_core、pipeline_*、lora_*、teacher_core、clean_core、ingest_core、…
  host/        桌面版主行程端（studio_host.js、backend_cpu_py.js、a2n_train_core.js、…；由宿主注入 fs、cp、os）
  web/         網頁版（webtrain_worker_core、swap_store、lora_web_core、onnx_patch_core、…）
  viewer/      studio-viewer.template.html、layout 核心
  training/    訓練步（由 gpu 移入：train_fused、train_step_device、full_param_fused、full_param_step_device、llm_full_*；§9.5，需 §13 第 5 項決定）
  python/      *.py（lora-train、llm_full_cpu.py、llm_scratch.py、a2n_train.py、music_train.py、hetero_ref.py、hetero_cpu_grad.py）
  fixtures/、tests/
```

目前的位置（實測）：studio 全部在 `renderer/src/studio/`（173 個 `.js`，其中測試 91 個、正式 82 個，另有 `.py` 與 `fixtures/`）。

### 9.2 examples 與 bench 的歸位（實測清單）

| 現況 | 歸位（草案） | 依據 |
|---|---|---|
| `renderer/src/gpu/examples/`：`async_overlap.py`、`cudaweb_demo.py`、`cupy_basic.py`、`custom_kernel_cudaweb.py`、`custom_kernel_templates.js`、`numba_float64.py`、`numba_matmul_hist.py`、`numba_vector_add.py`、`torch_mlp_train.py`（另有 `__pycache__/`） | `gpgpu/examples/`（Python 範例放 `gpgpu/examples/python/`） | 實測檔名；Python 範例依賴 CUDA、CuPy、Numba、Torch，本機未驗證 |
| `bench_core.js`、`bench_run.js`、`cpu_gemm_bench.js`、`cpu_gemm_multi_bench.js`、`cpu_gemm_race_run.js` | `gpgpu/tools/bench/` | 檔名與 §2.6；**注意**：`bench_core` 也在 studio 的宿主清單中（`embed-code-ui.js` 第 739 行 `HOST` 含 `bench_core`），即 studio 依賴 gpgpu 的 bench 核心，它必須成為公開 API 的一部分（或 studio 改用自己的基準） |
| `async_overlap_fake_bench.py`（gpu 根目錄） | `gpgpu/tools/bench/` | 檔名 |

### 9.3 gpgpu/package.json 草案

```json
{
  "name": "gpgpu",
  "version": "0.1.0",
  "description": "（草案）瀏覽器與桌面端的 GPU 通用運算層：WebGPU、WebGL2、OpenCL（經 KIR）、cudaweb、CPU 分流",
  "license": "MIT",
  "main": "index.js",
  "exports": {
    ".": "./index.js",
    "./ops": "./ops/index.js",
    "./cudaweb": "./cudaweb/index.js"
  },
  "files": ["index.js", "core/", "ops/", "opencl/", "cudaweb/", "platform/", "README.md", "CHANGELOG.md", "LICENSE", "THIRD-PARTY.md"],
  "engines": { "node": ">=18" }
}
```

注意：`name`、`version`、`engines` 是草案；`exports` 的子路徑（`./ops`、`./cudaweb`）只是提案，子入口檔未建立。`license` 欄位已依使用者決定設為 MIT（DESIGN.gpgpu.md §9）。**發布名稱與是否發布到公開 registry 需要使用者決定**（DESIGN.gpgpu.md §13 第 1、3 項）。

`engines.node` 的 `>=18` 是草案，**未驗證**（目前 `node -v` 在本機是 v16.15.0，既有測試在 v16 可跑與否未查）。

### 9.4 測試入口（不靠宿主）

- `gpgpu/tests/run.js`（草案）：只跑 gpgpu 的測試，不 require `renderer/src/studio`、`floating-assistant.js`、`main-ext.js`。
- 測試依賴的替身（`gpu_fakes`）搬到 `gpgpu/tests/support/`，不再放在核心資料夾。
- 測試依賴的 studio 檔（§DESIGN.gpgpu.md §10.3-D 的 6 個測試）：移到 `offline-training-studio/tests/` 或改用替身。
- 宿主依賴的測試（`floating-assistant` 字樣的 5 個）：移到 studio 或宿主整合測試，不屬於 gpgpu。
- 測試檔名保持不變，避免 `run-core-tests.js` 的 32 行逐一改名。

### 9.5 studio 與 gpgpu 的切分步驟（插入 §2 的 S3 之後）

原 §2 的 S3 只搬客戶層到 `renderer/src/models/`。兩產品版本把客戶層改為：
- `train_fused`、`train_step_device`、`full_param_fused`、`full_param_step_device`、`llm_*`（客戶）→ `offline-training-studio/training/`（需 §13 第 5 項決定；若不移，則留在 gpgpu 的 `ops/` 外的 `models/` 並標為「不公開」）。
- `qwen_*`、`whisper_*`、`moss_*`、`midi_*`、`onnx_*`、`llava_*`、`vit_*`、`smolvlm_*`：這些是**模型**，不是 studio，也不是 gpgpu。草案：留在 `renderer/src/models/`（獨立於兩個產品，由宿主決定如何嵌入）。

這一點**改變了 §1 的 A 方案**：客戶層不再全進一個 `models/`，而是分成「studio 的訓練」與「獨立模型」兩處。

### 9.6 嵌入與 web-lazy 的同時保留（草案）

- `scripts/embed-code-ui.js` 的 14 處 gpu 硬編碼（§3.1）要改成兩次：gpgpu 一份 bundle（`FaGpgpu`），studio 一份 payload（只接收句柄）。順序與測試見 DESIGN.gpgpu.md §12.3。
- 現況的重複嵌入（`nn_ops` 出現在 5 個 MODS 清單、`gpu_pool` 在 3 個，§11.3-C）在 S7 之前要消除，否則 gpgpu 強化後各 payload 版本不一致。
- `scripts/build-web-lazy.js` 依 `floating-assistant.js` 區塊標記切分；gpgpu 與 studio 的新 payload 會改變切分，**需要在每一步後重跑 `web-lazy-check.js`（未驗證：未執行過）**。
- 熱更新（`publish.sh`）仍只送 `floating-assistant.js` 等宿主檔；gpgpu 與 studio 的程式跟著嵌入產物送達。若採方案 B 或 C（§12.4），熱更新流程要另外設計。

### 9.7 搬移窗口與現在正在改檔的子層（實測快照＋管理者通知）

**管理者通知的現況**（本輪未能即時驗證其狀態）：
- attn 子層（session `local_e6c233cf-4afe-44d6-9fa1-4eb150067588`）正在改 `renderer/src/gpu/train_step_device.js`、`full_param_step_device.js`、studio 與 `llm_full_*`。
- P2 子層（session `local_14935e05-3d8e-47ec-b688-f84ff0669fc6`）正在改 studio 的資料模組。**具體檔名未由管理者指定**；studio 裡 P2 命名的檔有 `p2_pretrain_data.js`、`p2_m1_tokenizer_test.js`，但哪些是他們正在改的，未驗證。

**實測快照（本輪開工與寫文件時）**：
- `git status -- renderer/src/gpu renderer/src/studio scripts/embed-code-ui.js`：**無未提交變更**。
- 近期提交（`git log -- renderer/src/studio`）有 P2 的提交（`b55f12621` 範圍讀取改走 `studio_read_range`、`c8b947637` 打包真值），與一筆 studio 每步損失顯示（`143a313f9`）。作者子層未在本輪查證。

**影響（事實）**：
1. S2 與 S3 之後的步驟會改 `train_step_device.js`、`full_param_step_device.js`、`llm_full_*`。管理者指出 attn 子層正在改前三者（`llm_full_*` 的範圍是「等同」而非逐檔指定），所以搬移會與他們直接衝突。P2 子層改的 studio 檔是否與搬移範圍重疊，未驗證。
2. 9.5 的「訓練步移到 studio」會讓 attn 子層的修改路徑失效；必須在他們提交並停止修改後，才能搬。
3. 窗口的規則沿用 §6（凍結協議）：S0 與 S1 不需要凍結；S2 起需要。凍結前先請兩個子層各自提交並回報 SHA。
4. **不由搬移者替他們解衝突**。若他們的未提交修改在搬移範圍內，搬移者停止並回報管理者。
5. 本輪**沒有**停止或通知他們（這是管理者的權限）。文件只記錄現況。

### 9.8 本節未驗證的事

- 兩個子層目前是否仍在改這些檔（本輪只看到快照與提交紀錄）。
- `llm_*` 與 `qwen_*` 的歸屬邊界是否清楚（部分檔名同時像模型與訓練，例如 `llm_full_run.js`）。
- `gpgpu/package.json` 的 `exports` 與 `engines`（草案，未在 node 下驗證）。

---

## 10. 最終決定版：兩個獨立 repo（2026-11-29，取代 §9.1 的「同 repo 子目錄」）

決定來源：DESIGN.gpgpu.md §13。本章取代 §1、§9.1 的目錄位置；§9.2 的 examples／bench 歸位、§9.4 的測試入口、§9.5 的訓練歸屬仍有效（訓練歸屬已決定為 studio）。

### 10.1 兩個 repo 的位置與遠端

| 產品 | 本機路徑 | 遠端（只設定，未推送） | 初始版本 | 授權 |
|---|---|---|---|---|
| js-gpgpu | `D:\Downloads\js-gpgpu` | `https://github.com/sunneo/js-gpgpu` | 1.0.0 | MIT，著作權人 sunneo，2026 |
| js-offline-training-studio | `D:\Downloads\js-offline-training-studio` | `https://github.com/sunneo/js-offline-training-studio` | 1.0.0 | MIT，著作權人 sunneo，2026 |

骨架已於 2026-11-29 建立，各為一個本機提交：js-gpgpu 為 `3d7a424ecb28042073b4fc01a1544c7709d5bb47`，js-offline-training-studio 為 `883bfc8937cb9fa9a6000b139c4cd8032ad794e5`。**沒有在 GitHub 建立任何東西，也沒有推送。**

### 10.2 目錄結構（實際建立的骨架）

```
D:\Downloads\js-gpgpu\
  package.json        name js-gpgpu，version 1.0.0，license MIT，exports ".", engines node>=18
  index.js            公開入口（目前 module.exports = {}）
  LICENSE             MIT，sunneo，2026
  README.md、CHANGELOG.md、THIRD-PARTY-NOTICES.md、.gitignore
  core/ ops/ opencl/ cudaweb/ platform/   （每個目錄以 .gitkeep 佔位）
  tools/bench/        bench 與 runner
  examples/python/    Python 範例
  tests/support/      測試替身（gpu_fakes 搬到這裡）
  extensions/qwen3/   延伸環境（授權未查證）
  extensions/busybox/ 延伸環境（GPL-2.0，見 THIRD-PARTY）

D:\Downloads\js-offline-training-studio\
  package.json        name js-offline-training-studio，version 1.0.0，license MIT
                      dependencies: { "js-gpgpu": "^1.0.0" }
  index.js            公開入口（目前 module.exports = {}）
  LICENSE、README.md、CHANGELOG.md、THIRD-PARTY-NOTICES.md、.gitignore
  core/ host/ web/ viewer/ training/ python/ fixtures/ tests/   （每個目錄以 .gitkeep 佔位）
```

說明：骨架裡的 `index.js` 是空的公開入口，**不是**公開 API；公開 API 要在搬移窗口內依 DESIGN.gpgpu.md §10.1 填入。

### 10.3 延伸環境的位置（使用者決定）

- `extensions/qwen3/`：Qwen3。**授權未查證**，THIRD-PARTY 寫「未查證，待補」。搬入前要先查證，不得填入未驗證的授權。
- `extensions/busybox/`：busybox（wasm 版）。FloatingAssistant 的 THIRD-PARTY-NOTICES 整理時的了解是 GPL-2.0；**本 repo 未核對原始來源**。
- 延伸環境不進核心、不進 studio；之後要切出時整個資料夾搬走即可（獨立資料夾的理由）。
- 現況（事實）：busybox 與 Qwen3 的檔案**不在** FloatingAssistant 的 `renderer/src/gpu/`（FA 的 THIRD-PARTY 把 busybox 列為網路載入，不在 repo 內）。所以「搬進延伸環境」的實際動作是：把 FA 內實際存在的相關檔（若有）複製進來；若沒有，延伸環境只放說明檔。**本輪未查 FA 內 busybox／Qwen3 相關檔是否存在於 repo 內，列為第一窗口的步驟 W-2。**

### 10.4 FloatingAssistant 改為「消費兩個 repo」

**現況（事實）**：FA 的 `renderer/src/gpu/` 與 `renderer/src/studio/` 是 FA repo 內的原始碼；`scripts/embed-code-ui.js` 直接讀這些路徑（§3.1、§11.3-C）。

**目標**：FA 不再擁有 gpgpu 與 studio 的原始碼，改為依版本消費兩個 repo。

建議的消費方式（草案，需第一窗口驗證）：
1. FA 的 `package.json` 以 **git tag 的 github 依賴**宣告兩個 repo，並鎖定版本：
   - `"js-gpgpu": "github:sunneo/js-gpgpu#v1.0.0"`
   - `"js-offline-training-studio": "github:sunneo/js-offline-training-studio#v1.0.0"`
   （理由：不需要 npm 發布；缺點：需要網路與 GitHub 存取；**npm 發布與否未決定**，本輪不做。）
2. `scripts/embed-code-ui.js` 的路徑改為 `node_modules/js-gpgpu/...` 與 `node_modules/js-offline-training-studio/...`，並在嵌入前檢查 `node_modules/<pkg>/package.json` 的 `version` 與 FA 宣告的版本一致，不一致即失敗。
3. **嵌入清單的順序**（§3.1 第 411 行的 KIR 順序、§12.3 的 gpgpu 先於 studio）改為寫在 js-gpgpu 的一份清單檔（例如 `embed-order.json`），由 FA 的嵌入腳本讀取；清單檔的版本跟著 js-gpgpu 走。
4. `build-web-lazy.js` 與 `web-lazy-check.js` 仍讀 `floating-assistant.js` 的區塊標記，不直接綁 gpgpu 路徑（§3.2）；只需確認標記不變。
5. `scripts/run-core-tests.js` 的 32 行 gpu 測試：搬到兩個 repo 後，FA 只保留**整合測試**（嵌入產物的核對），gpgpu 與 studio 的測試由各自 repo 執行。
6. `scripts/eval/` 的 130 個頁面：引用路徑改為 `node_modules/js-gpgpu/...` 或改由 FA 的 `renderer/` 提供嵌入後的副本；**選擇未決**，第一窗口要做的就是決定（見 §12 的步驟 W-9）。

**風險（事實）**：
- `node_modules/` 在 FA 的 `.gitignore` 中（未驗證，需看 FA 的 .gitignore）；嵌入腳本若依賴 node_modules，乾淨檢出的 FA 必須先 `npm ci`。
- FA 的熱更新（`publish.sh` 只送 `floating-assistant.js` 等宿主檔，§9.3）**不送** gpgpu 或 studio 的原始碼；嵌入產物才是送達途徑。gpgpu 或 studio 的改動要靠 FA 重新嵌入與發布，節奏要重新設計（決定 §13 第 3 項「有更新就發布」與 FA 熱更新的關係未決，列入 §12 第 10 步的交接）。

### 10.5 studio 網頁版的保留方式（使用者決定：保留）

- studio 的 `web/` 目錄收瀏覽器端的 worker、IndexedDB 交換空間、網頁版 LoRA（既有 DESIGN.offline-training-studio.md §2 的「頁內宿主」）。
- 獨立 studio 的網頁版**入口**：`viewer/` 的 UI 加上 `web/` 的宿主實作（IndexedDB 作為 FileStore，§11.4），用一個 `web/standalone.html` 提供獨立執行（**草案，未建立，未驗證**）。
- 網頁版與桌面版共用 `core/`（純 UMD 核心，已有此設計，既有文件 §2）；差異只在宿主注入。
- 網頁版可用的功能範圍沿用既有文件 §4.5 的降級路徑（沒有子行程 Python 時退回瀏覽器後端）。

---

## 11. 搬移窗口的前置條件（寫在窗口開始前）

窗口前由管理者確認，搬移者不自行開始：
- 凍結標記檔（建議 `GPGPU-FREEZE.md`）寫入共享 notes，列出範圍與開始時間。
- attn（`local_e6c233cf-4afe-44d6-9fa1-4eb150067588`）與 P2（`local_14935e05-3d8e-47ec-b688-f84ff0669fc6`）各自提交並回報 SHA，且 `git status -- desktop-app/renderer/src/gpu desktop-app/renderer/src/studio desktop-app/scripts/embed-code-ui.js` 無未提交變更。
- 窗口開始時的 FA HEAD SHA 記錄在凍結檔中（回退時用）。

---

## 12. 第一個搬移窗口：可直接執行的步驟清單

每一步：**動作 → 驗證閘門 → 回退**。任一閘門失敗就停在該步，回退該步（不往下）。路徑都相對於 FA repo 的 `desktop-app/` 除非另註。

**不 stash、不 reset --hard、不切分支**（共享 stash 規則）。回退用 `git revert <步驟的 SHA>`（FA repo）或 `git revert`（新 repo，本機）。

| 步 | 動作 | 驗證閘門 | 回退 |
|---|---|---|---|
| **W-0** 前置 | 確認 §11 的前置條件；寫凍結檔；記錄基線：FA HEAD SHA、`node scripts/gpgpu-deps.js` 的違規數（**應為 13**）、`node scripts/gpgpu-deps.test.js` 輸出（**應為 OK**） | 三項輸出與預期一致；不一致就停止並回報 | 刪凍結檔 |
| **W-1** 切斷 cudaweb_runtime → train_fused | 把 `pickForwardPrecision` 移到 `renderer/src/gpu/kernel_select.js` 或 `device_pick.js`（選一個，寫進 commit）；`cudaweb_runtime.js` 改讀新位置 | `node renderer/src/gpu/cudaweb_runtime_test.js`（或 run-core 的對應行）通過；`node scripts/gpgpu-deps.js` 違規數 **12**；`grep pickForwardPrecision` 所有呼叫點都改過 | `git revert` 該 commit |
| **W-2** 延伸環境盤點 | 查 FA repo 內 busybox、Qwen3 相關檔是否存在（`git ls-files` 搜尋，限 `renderer/`、`scripts/`、`docs/`）；只列清單，不搬 | 清單寫入 move-plan §10.3（不搬移，無回退） | 無 |
| **W-3** 切斷 kir_host_hooks → cl_front | UMD 全域 `FaClFront` 改為注入（由呼叫端傳入 `cl_front` 句柄） | `kir_host_hooks_test.js`、`kir_conformance_test.js` 通過；**瀏覽器實跑**：確認 `kir_host_hooks` 的 OpenCL 路徑在真瀏覽器可用（**這一步的 node 測試不足以驗證，見 §4 S2b**）；違規數 **11** | `git revert` |
| **W-4** 切斷 graph_session、head_service、infer_poc_core → onnx_lite | 三檔的 onnx 依賴改注入（或把依賴的那段移到客戶層並由 studio 注入） | `graph_session_test.js`、`head_service_test.js` 通過；`grep onnx_lite` 在 gpu 基礎層與運算層為零；違規數 **6** | `git revert` |
| **W-5** 切斷 gpu_fakes → 客戶層 | `gpu_fakes.js` 移到 `tests/support/`（即 js-gpgpu 的測試替身）；其 6 條依賴的客戶與運算模組改由測試注入；所有引用 `gpu_fakes` 的測試路徑更新（`grep -rn gpu_fakes renderer/ scripts/`） | 所有引用 gpu_fakes 的測試通過；違規數 **0**（13 條全部消除） | `git revert` |
| **W-6** 訓練歸 studio | 前置：（a）attn 停手並回報 SHA，且 `git status -- renderer/src/gpu renderer/src/studio` 無未提交變更（凍結檔記錄）；（b）W-5 已完成（gpu_fakes 留在 FA，見 §13）。動作：`git mv` 四檔 `train_fused.js`、`train_step_device.js`、`full_param_fused.js`、`full_param_step_device.js` 從 `renderer/src/gpu/` 到 `renderer/src/studio/training/`（本窗口只在 FA；獨立 repo 在 W-10）；`full_param_step_device.js` 的 `require('../studio/llm_full_data.js')` 改為 `require('../llm_full_data.js')`（移動後的相對路徑，以 `git ls-files` 確認）；`backend_cudaweb.js` 的 `require('./nn_ops.js')`、`require('./train_step_device.js')` 改為由宿主注入（analyzeStudio 量到的直接注入點 NN、TS，共 2 處）。驗收：（1）`node renderer/src/gpu/full_param_readloss_test.js`、`renderer/src/gpu/train_step_test.js`、`renderer/src/gpu/train_head_test.js`、`renderer/src/gpu/layer_batch_test.js` 通過（實測位置在 `renderer/src/gpu/`，`check-w10` 已確認；這四支測試留在 gpu/，只改其 require 指向 studio/training/）；（2）`node scripts/gpgpu-deps.test.js` 通過（studio→gpu 的 14 條 require 中，`train_step_device` 那條改為注入後應消失）；（3）`node scripts/embed-closure-check.test.js` 通過（以上執行都需先取量測鎖）。 | `git revert` 本窗口的 W-6 提交 |
| **W-7** 準備 js-gpgpu 的 flat 複本（不改 FA） | 在 `D:\Downloads\js-gpgpu` 放入 gpgpu 核心檔（core、ops、opencl、cudaweb、platform 的對應檔）。**保留 flat 相對路徑**（不做子目錄），`require('./x.js')` 不必改；提交到本機 | 在 js-gpgpu 內以一個小測試執行器（W-7 中寫入 `tests/run.js`，只 require 核心檔、不 require 宿主）跑 gpgpu 測試，全過 | 在 js-gpgpu 本機 `git reset --soft` 前一提交（僅限本機新 repo，未推送） |
| **W-8** 子目錄化（js-gpgpu） | 把 flat 檔依 §10.2 分到 `core/`、`ops/`、`opencl/`、`cudaweb/`、`platform/`、`tools/bench/`、`tests/`；重寫 `require` 相對路徑；寫 `index.js` 公開入口 | `node tests/run.js` 全過（與 W-7 相同的測試集合）；`node -e "require('./index.js')"` 不丟錯 | 本機 revert 該提交 |
| **W-9** FA 改為消費 js-gpgpu（嵌入路徑） | 決定 §10.4 的消費方式（建議：github 依賴＋版本檢查；**此處需管理者確認**）；`scripts/embed-code-ui.js` 的 14 處 gpu 路徑、`closureOf`（第 88 與 92 行）、MODS 清單（第 100、111、124、260、274 行）、KIR 清單（第 414 行）、`rdK`（第 759–760 行）改為消費路徑；`scripts/run-core-tests.js` 的 32 行與 `scripts/eval/` 130 個檔的路徑改為消費路徑（或留到 W-11 統一改） | 嵌入腳本執行後：`FA_*_SRC` 常數名單與 W-0 相同（數量與名稱一致）；diff 只限路徑與嵌入字串；`node scripts/web-lazy-check.js` 通過（**未驗證：本輪未執行過**）；`run-core-tests` 的 FA 整合子集通過 | `git revert`（FA 端） |
| **W-10** studio 獨立到 js-offline-training-studio | 依 §15 的步驟與驗收執行（非單一指令）。前置：W-6 完成；attn 停手；量測鎖；js-offline-training-studio 本地 repo（skeleton，commit 883bfc8）存在。範圍：`renderer/src/studio/` 的 182 個 JS（含 98 個測試檔）、9 個 Python 腳本（根目錄）、`fixtures/`（12 檔）、`studio-viewer.template.html`；`__pycache__/` 不搬。 | 見 §15.5（驗收數字） | 本機 revert，不影響 FA |
| **W-11** FA 刪除舊檔 | 從 FA repo 用明確路徑 `git rm` 已搬走的 gpu 與 studio 檔（**不**動 `.floating-assistant/`、不動 `renderer/src/floating-assistant.js` 以外的宿主檔）；`scripts/eval/` 與 `docs/` 的路徑引用更新（`git grep -n "renderer/src/gpu"` 在 `renderer/`、`scripts/`、`docs/` 為零，歷史文件除外） | `git grep` 零結果；`scripts/embed-code-ui.js` 仍可執行；桌面版真 Electron 實跑（**2 次上限**，參考 `real_electron.run.js` 作法，`3eab21f44`） | `git revert` |
| **W-12** 驗收與解凍 | 網頁版抽樣 10 個 `scripts/eval/*_check.html` 載入無 404；桌面版實跑 studio 一次；寫結果到凍結檔；解凍 | 以上全數通過才解凍；任一失敗就回退到最近的通過步並保持凍結 | 見各步 |

**步驟數**：W-0 到 W-12 共 **13 步**（含前置 W-0 與驗收 W-12）。實際會改動 FA 的是 W-1、W-3、W-4、W-5、W-6、W-9、W-11（共 7 步）。

**不在本窗口範圍（明確排除）**：
- 推送到 GitHub、建立遠端（§13 第 1 項的遠端只是設定，推送需要另行的確認）。
- npm 發布（未決定）。
- 熱更新發布（`publish.sh`）；FA 的熱更新由管理者另外安排。
- 歷史保留（見下表的「未決」）。

### 12.1 本窗口的未決事項（需要管理者確認）

1. **歷史保留**：搬移用「複製＋新提交」（不保留 FA 的 git 歷史，較簡單）或用 `git filter-repo`／`subtree split` 保留歷史（需要先確認工具可用，**未驗證**）。預設：複製＋新提交。
2. **FA 消費方式**（§10.4）：github 依賴＋版本檢查（預設）、或 npm 發布（未決）、或 vendor 複本（不推薦，會有版本漂移）。
3. **W-6 的訓練檔移動落點**：本窗口先在 FA 的 `renderer/src/studio/training/` 落地，W-10 再搬到獨立 repo（預設）；或直接搬到獨立 repo（需要獨立 repo 的測試先能跑）。

### 12.2 每步的 commit 與訊息規則

- FA repo：每步一個提交，訊息寫步驟編號（例如「搬移 W-1：切斷 cudaweb_runtime → train_fused」），附 `Co-Authored-By` 行。用明確路徑 `git add -- <files>`，不 `git add -A`。
- js-gpgpu、js-offline-training-studio：本機提交即可，**不 push**。

### 12.3 本節未驗證

- 所有測試命令在窗口內才會實跑；本輪只寫了命令與預期結果。
- W-3、W-9 的瀏覽器實跑與 W-12 的桌面版實跑，本輪未執行。
- `node_modules/` 在 FA `.gitignore` 的狀態未驗證。
- `tests/run.js`（W-7、W-10 建立）尚未寫，它是窗口內的產物，不是本輪的產物。

---

## 13. 執行進度（2026-11-29，第一窗口實際執行）

每一步的提交 SHA 與閘門結果。未列為「完成」的步驟都寫明阻礙。

| 步 | 狀態 | FA repo 提交 | js-gpgpu 提交 | 閘門結果 | 阻礙／未做 |
|---|---|---|---|---|---|
| W-0 基線 | 完成 | — | — | 違規 13 條（分析器舊版）；`gpgpu-deps.test.js` OK | — |
| W-1 cudaweb_runtime → train_fused | 完成 | `14d8c7d12` | — | `device_pick_test`、`train_fused_test`（8/8）、`cudaweb_runtime_test` 通過；違規 13→12 | 把 `pickForwardPrecision` 移到 `device_pick.js`，train_fused 保留再匯出 |
| W-3 kir_host_hooks → cl_front | 完成（無需改產品碼） | `73a115e92`（分析器修正） | — | `kir_host_hooks_test` 16/16、`kir_conformance_test` 137/137、`cl_host_page_test` 2/2；違規 12→11 | **更正文件**：`kir_host_hooks.js` 本來就用 `mods.FaClFront`（注入），違規是分析器把 `mods.FaX` 當全域。分析器改為只認 `root/self/globalThis/g/win` 前綴 |
| W-4 onnx 三檔 | 完成（分層決定，非切斷） | `fec357b08` | — | `graph_session_test` 5、`head_service_test` 5、`onnx_lite_shape_test` 10、`onnx_ops_more_test` 12 全過；違規 11→6 | 採分層決定：`onnx_lite` 是通用 ONNX 讀寫器（無模型專屬邏輯）歸**基礎**；`graph_session`、`onnx_interp`、`onnx_ops_more` 歸**運算**。與計畫「改注入」不同，記為決定（抽查註解有模型名，程式無模型分支，未逐行核對） |
| W-2 延伸環境盤點 | 完成（只盤點） | — | — | `git ls-files` 結果：repo 內**沒有** busybox 原始碼或 wasm（只有 `scripts/gen-busybox-applets.js` 產生器）；Qwen3 相關為 `gpu/qwen_*`、`studio/qwen3_*`、`scripts/eval/*qwen*`、`scripts/qwen3-*.js`，**沒有模型權重** | `extensions/busybox/` 只放說明；`extensions/qwen3/` 只放說明，Qwen3 授權未查證 |
| W-5 gpu_fakes → tests/support | **阻礙，未做** | — | — | 違規剩 6 條全部來自 `gpu_fakes.js` | 見下方「W-5 阻礙」 |
| W-7 flat 複本 | 完成 | — | `3627bef0d` | `tests/run.js`：**73/74 通過**；唯一失敗 `clc_js_test`（差分 long 算術）在 FA 來源也失敗（既有） | 排除宿主整合測試 6 支（`bench_wiring`、`device_lost_chunk`、`qwen_gpu_gate`、`qwen_gpu_lifecycle`、`gpu_preload`、`embed_real_path`）與 `gpu_fakes`、`nr_gen_params`。`profile_priors.json` 一併複製（測試需要）。154 支 gpgpu 檔與 86 支測試／工具 |
| W-8 子目錄化 | **未做** | — | — | — | 需要：(a) embed 解析器把「名稱→子目錄」對映（目前只認 `renderer/src/gpu/<name>`）；(b) 重寫約 70 支模組的 `require` 相對路徑與約 80 支測試；(c) `tests/run.js` 改成遞迴。沒有這三項就做，會讓 W-9 的位元組比對失效。下一窗口第一件事 |
| W-9 FA 消費 js-gpgpu | 完成（嵌入端）；**依賴宣告未做** | `2278d40a7`（embed-code-ui.js、gpgpu-pin.json） | — | **沙盒驗證**：從 js-gpgpu 讀取的嵌入產物與舊嵌入逐位元相同（`cmp`）；無 js-gpgpu 時退回 `renderer/src/gpu/`，產物也相同 | 未加 `package.json` 依賴：沒有 GitHub 標籤可取（遠端未建立，依使用者規定不推送）；改用 `FA_GPGPU_DIR`（預設 repo 旁的 js-gpgpu）加版本 pin。**未在 FA repo 重新嵌入 `floating-assistant.js`**：W-1 與 W-4 的原始碼改動使產品嵌入已過期，依規矩由總指揮重產 |
| W-6 訓練檔到 studio | **阻礙，未做** | — | — | — | attn 子層正在改 `train_step_device.js`、`full_param_step_device.js`、`llm_full_*`（管理者通知）；本輪工作樹這些檔沒有未提交修改（`git status` 空），但不得在 attn 停手前動它們 |
| W-10 studio 獨立 | **阻礙** | — | — | — | 依賴 W-6 |
| W-11 FA 刪舊檔 | **阻礙** | — | — | — | 依賴 W-5、W-6、W-8 |
| W-12 驗收與解凍 | **未做** | — | — | — | 需要真 Electron 實跑與網頁版 eval 抽樣，本輪沒有執行 |

### W-5 阻礙（具體）

`gpu_fakes.js` 的 6 條違規來自下列位置（行號為目前版本）：

- 頂層 `require('./nn_ops.js')`（第 6 行），用於 `NN.rmsnormRef`、`NN.softmaxRef`、`NN.siluRef`、`NN.ropeRef`、`NN.crossEntropyRef`、`NN.adamwCore`（第 152–247 行）。這些是 **運算層的參考實作**，被基礎層的假核心呼叫。
- `FO()` 延遲 `require('./fused_ops.js')`（第 8 行），用於 `qdyn`、`rmsq_fused`、`fused_silu_mul`、`rope_qkv_fused`、`softmax_online`（第 291–321 行）。
- 核心分支內的 `require`：`train_fused.js`（第 108、252、261 行）、`train_step_device.js`（第 172–214 行）、`matmulnbits_ref.js`（第 275 行）、`attn_gpu.js`（第 282 行）、`nn_ops.js`（第 219、231 行）。

**消費者**：`gpu_fakes` 被 19 支檔案直接引用（`gpu` 資料夾 14 支、`studio` 4 支、`scripts/eval/cudaweb_qwen_poc.js` 1 支，另 `scripts/gpgpu-deps.test.js` 用它的名稱做分析）。

**要做的事（下一窗口）**：
1. 把 `NN.*` 的參考實作搬到 `gpu_core`（基礎）或保留為注入參數；這會改動 `nn_ops` 的匯出，需要逐一確認呼叫端。
2. 把訓練、注意力、融合、matmulnbits 的核心分支改成 `opts.kernelExtensions`（由呼叫端注入），預設只有通用核心。
3. 19 支消費者檔案與 `cudaweb_qwen_poc.js` 逐一決定：通用測試留在 js-gpgpu，需要訓練核心的測試移到 studio。
4. 閘門：`gpgpu-deps.js` 違規 **0**；js-gpgpu `tests/run.js` 全過（除既有的 `clc_js_test`）。

**本輪沒做的原因**：需要改 `gpu_fakes` 的 API 並同步 19 支檔案，而且 W-5 的 NN 參考實作搬移會改動 `nn_ops` 的匯出。這些不是單純的路徑改寫，需要逐一讀測試才能判斷，時間不足以在本輪完成且可驗證。

### 本輪的 FA 提交

- `14d8c7d12`：W-1（`device_pick.js`、`train_fused.js`、`cudaweb_runtime.js`）
- `73a115e92`：分析器修正（W-3）
- `fec357b08`：分析器 W-4 分層
- `2278d40a7`：W-9 嵌入端與 `gpgpu-pin.json`

### 本輪的 js-gpgpu 提交

- `3627bef0d`：W-7 flat 複本與 `tests/run.js`（73/74）。

### 既有的失敗（不是本輪造成）

- `renderer/src/gpu/embed_real_path_test.js`：在 HEAD 就失敗（`模組不在嵌入清單：mm_geom`，已在沙盒的 HEAD 版嵌入腳本驗證）。
- `clc_js_test.js`：在 FA 與 js-gpgpu 都失敗（差分 long 算術）。

## 14. 操作規則（2026-11-29 起，之後搬移一律照做）

- **量測鎖**：任何 CPU 或 GPU 重的工作（build、embed 全量、Electron 真機評估、完整核心測試、npm install）一律先取量測鎖，沒有例外。取鎖：`mkdir E:/Temp/fa-measure.lock`（成功才算取得），寫 `owner.txt`（工作階段名與時間），做完刪除整個鎖目錄，腳本用 trap 確保釋放。取不到就等，不要硬跑。
- 輕量的單檔測試與讀檔不需要取鎖。
- 背景跑的長工作要記下起止時間（精確到分），以便和量測格子對帳。
- 例外不存在；若被外部鎖擋住，回報等待而不是跳過鎖。

### §14.1 失敗分類（完整核心測試，2026-11-29，搬移前基準 33e5b5a37 與 HEAD 0f1cfb6b8 單檔實跑比對）

| 測試檔 | 基準 33e5b5a37 | HEAD 0f1cfb6b8 | 結論 |
|---|---|---|---|
| `scripts/self-correct/tool_request_wiring.test.js` | exit 1 | exit 1 | 先前就有 |
| `scripts/self-correct/domain_tools_scan.js` | exit 0 | exit 0 | 先前就有（與搬移無關）。根因（證據）：測試結束碼 0、結尾行是「沒有缺漏」，不含執行器的通過字樣（`passed／全部通過／0 失敗…`），執行器第 493 行判為 FAIL。與隔離、順序、共用狀態無關 |
| `renderer/src/recipe/plan_core.test.js` | exit 1 | exit 1 | 先前就有 |
| `renderer/src/uml/py_lessons.test.js` | exit 1 | exit 1 | 先前就有。根因：`runRef` 用 `python3` 取參考答案，失敗回 null，題目 tests 為空，判題器報「tests 要是陣列且至少一筆」。改用 `python` 的副本 17/17 通過 |
| `renderer/src/uml/py_paradigms.test.js` | exit 1 | exit 1 | 先前就有。根因：同上，多處 `spawnSync('python3')`，參考解取不到，程式讀不出配方。改用 `python` 的副本 89/89 通過 |
| `renderer/src/uml/py_blocks_bits.test.js` | exit 1（0/35） | exit 1（0/35） | 先前就有。根因（證據）：測試以 `spawnSync('python3')` 呼叫 Python，這台 Windows 上 `python3` 是 Store 別名（exit 9009，找不到）；把測試副本的 `python3` 改為 `python`（3.10.4）後 35/35 通過。與搬移無關，是測試寫死 python3 的可攜性問題 |

- 沒有任何一個失敗是搬移造成的：6 個檔在基準與 HEAD 的結果相同（除 `domain_tools_scan` 的整套行為外）。
- 整套核心測試共 448 個套件（不是約 70 個）。逐套件在基準與 HEAD 各跑一次、每次取鎖、跑完釋放，結果見執行紀錄；未完成前，其餘套件不算驗證。

## 15. W-10：studio 搬到 js-offline-training-studio（可執行步驟與驗收，等 attn 停手即開）

本節只寫步驟與驗收，不搬。開工前由管理者解凍（§11 的凍結檔）。

### 15.1 前置條件（全部要成立才開工）

- attn（`local_e6c233cf`）停手並回報 SHA；`git status -- desktop-app/renderer/src/studio desktop-app/renderer/src/gpu` 無未提交變更。
- W-6 完成（訓練四檔已在 `renderer/src/studio/training/`，FA 測試通過）。
- js-gpgpu 固定版本：`package.json` 的 `1.0.0`，FA 子模組指向 `0e992c3`（遠端 `main` 一致）。2026-11-29 更新：js-gpgpu `main` 已是 `57bcbbb`（busybox 與 qwen3 的 extensions 已移到 FA，`extensions/` 不存在）；studio 獨立 repo 依賴的版本以 `57bcbbb` 或之後的 `main` 為準，FA 子模組指標由管理者更新。
- 獨立 repo `D:\Downloads\js-offline-training-studio` 存在、無未提交變更（目前 skeleton 883bfc8，目錄 core／host／web／viewer／training／python／tests／fixtures 已建）。
- 量測鎖規則（§14）：所有 CPU 重的步驟先取 `E:/Temp/fa-measure.lock`。

### 15.2 盤點（2026-11-29 實測，搬移前以此為準）

| 項目 | 數量 | 來源 |
|---|---|---|
| `renderer/src/studio/*.js` | 182（測試 98＝`*.test.js` 89＋`*_test.js` 9；非測試 84） | `ls`＋`check-w10` 實測 |
| studio 根目錄 Python（`.py`） | 10（其中 `llm_full_nomask_test.py` 是測試） | `ls *.py` |
| 其他（`.sh`、`.txt`、`.jsonl`、`.template.html`） | 4 | `ls` |
| `fixtures/` | 12 檔（另有隱藏目錄 `.floating-assistant/`，是執行期的 localStorage，不搬） | `ls -A` |
| `__pycache__/`、`.floating-assistant/`（studio 根與 fixtures 各一份） | 不搬（執行期產物／狀態） | `ls -A` |
| studio→gpu 的 `require` | 14 條，分布在 5 個檔（`backend_cudaweb.js` 2 條、`backend_cudaweb_devicestep_test.js`、`backend_cudaweb_test.js`、`lora_ref_train_async_test.js`、`rope_convention_test.js`） | `analyzeStudio` |
| studio 的注入點（直接） | 2（`backend_cudaweb.js`：NN、TS；W-6 後 TS 仍要注入） | `analyzeStudio` |
| 直接用 Node 內建 `fs` 或 `child_process` 的檔 | 10：非測試 5（`a2n_train_core.js`、`backend_cpu_py.js`、`hetero_cpu_py.js`、`llm_scratch_core.js`、`music_train_core.js`）＋測試 5（`*_test.js`） | `check-w10` 實測 |
| 嵌入的引用（`scripts/embed-code-ui.js`） | 11 處 | `grep` |
| 其他腳本引用 `renderer/src/studio` | 22 檔 | `grep` |

### 15.2a 定位（2026-11-29 使用者定義，取代「只搬訓練」的範圍）

獨立 repo `js-offline-training-studio` 的定位：讓拿到的人**用自己的訓練資料，從頭開始打造自己的模型**，並附「參考用、支援 cudaweb／js-gpgpu、且能用」的訓練程式與推理程式。因此範圍包含：

- **訓練程式**：§15.2 的 studio 訓練檔（`training/`、`core/` 的訓練流程）。
- **推理參考程式**：studio 內的推理／匯出相關檔，清單如下（實測：`qwen3_graph.js`、`qwen3_layered_engine.js`、`llm_export_core.js`、`onnx_grad_core.js`、`onnx_patch_core.js`、`lora_merge_core.js`、`lora_web_core.js`、`backend_wasm_web.js`；`llm_scratch*` 為從零訓練路徑）。

依賴分類（以 `grep require` 實測）：

| 類別 | 檔案 | 處置 |
|---|---|---|
| 推理／訓練，只依賴 studio 自身檔 | `qwen3_graph.js`、`qwen3_layered_engine.js`、`onnx_grad_core.js`、`onnx_patch_core.js`、`lora_merge_core.js`、`lora_web_core.js`、`llm_export_core.js` | 隨 studio 搬（無 gpu 直接依賴） |
| 直接 `require('../gpu/…')` | `backend_cudaweb.js`、`backend_cudaweb_devicestep_test.js`、`backend_cudaweb_test.js`、`lora_ref_train_async_test.js`、`rope_convention_test.js` | 改為依賴 js-gpgpu（`nn_ops`、`mm_ops`、`cudaweb_runtime`、`gpu_core`、`train_step_device`）；測試替身見 §15.4 步驟 3 |
| 依賴 FA 資產 | Qwen3-0.6B 權重（指標 `desktop-app/docs/POINTER.qwen3-onnx.md`，aefc9af8d）；`backend_wasm_web.js` 若涉及 busybox wasm（指標 `desktop-app/docs/POINTER.busybox-wasm.md`，ce4af55fe） | **不隨 studio 搬**：studio 的 README 寫明使用者依指標自行取得權重；busybox 不進 studio 與 examples（按使用者指示，terminal 相關內容一律不帶入） |

待覆核：`backend_wasm_web.js` 的 busybox 依賴實測前不下結論（覆核未通過則列入阻礙）。

### 15.2b README 骨架必備（「從零訓練你的模型」路徑）

README 要有一節「從零訓練你的模型」，依序說明：(a) 資料格式（輸入欄位、切分、範例檔）；(b) 訓練指令（cpu 與 cudaweb 兩條）；(c) 檢查點格式與存放位置；(d) 推理指令（用 (c) 的檢查點）。範例資料與指令必須能在驗收 A8 中實際跑通。

### 15.3 目錄對應（以 skeleton 為準，不再用扁平搬移）

- `core/`：純核心（資產、評量、老師迴圈、流程、LoRA 管理、資料匯入清洗）。
- `host/`：需要 fs、process、子行程的宿主端（`studio_host.js`、`studio_server_core.js` 等）；由宿主注入 fs／process／child_process。
- `web/`：瀏覽器 worker、IndexedDB 交換、網頁版 LoRA（保留）。
- `viewer/`：工作室 UI（含 `studio-viewer.template.html`）。
- `training/`：`train_fused`、`train_step_device`、`full_param_*`、`llm_full_*`（W-6 已在 FA 的 `studio/training/` 落地）。
- `python/`：研究用子行程腳本（`a2n_train.py`、`full_param_cpu_py_check.py`、`full_param_ref_torch.py`、`hetero_cpu_grad.py`、`hetero_ref.py`、`llm_full_cpu.py`、`llm_scratch.py`、`music_train.py`、`sr_train.py`）。
- `tests/`：98 個 JS 測試（`*.test.js` 89＋`*_test.js` 9）與 `llm_full_nomask_test.py`，依被測模組的目錄放到 `tests/<目錄>/`。
- `fixtures/`：12 檔原樣搬入。

分類規則（以檔名與 `analyzeStudio`／`grep` 的結果為準，不是猜測）：每個檔在搬移清單中標一個目錄；清單由腳本產生（`scratchpad/studio-map.csv`，欄位：來源、目標、類別、理由），人工覆核後才執行。覆核未通過的檔不搬，列入阻礙。

### 15.4 步驟

1. **清單**：腳本列出 §15.2 的全部檔案，計算每個檔的 sha256，寫入 `js-offline-training-studio/MANIFEST.tsv`（來源、來源 sha256）。產出 `studio-map.csv`。
2. **搬移**：依 `studio-map.csv` 用 `cp` 複製（不 `git mv`，FA 端不動，W-11 才刪）。
3. **require 改寫**：
   - 同目錄與跨類別的相對 `require` 由腳本改寫為新位置（相對路徑）；改寫前後以 `analyzeStudio` 重算，應相同的邊數相同。
   - 14 條 studio→gpu 的 `require`：不再直接 `require('../gpu/...')`。改為宿主注入（`createStudio({ nn, mm, gpuCore, trainStepDevice, cudaweb })`），生產程式只保留注入點。測試端由 `tests/support/gpgpu.js` 解析 js-gpgpu（路徑由環境變數 `FA_GPGPU_DIR` 或 `require.resolve('js-gpgpu')` 決定，不寫死）。
   - `gpu_fakes.js`（FA 測試替身，W-5 決定留在 FA）：studio 的 4 個測試需要它，改為複製一份到 `tests/support/gpu_fakes.js` 並在清單註明來源與 sha256；不從 FA 相對路徑引用。
   - 5 個直接用 Node 內建 `fs`／`child_process` 的檔：改為注入，`core/` 裡的檔案必須為零。
4. **測試執行器**：`tests/run.js`（目前不存在）：依序執行 `tests/**/*.test.js`，結束碼 0 即通過；輸出每檔 PASS／FAIL 與總數。判定規則與 FA 的 `scripts/run-core-tests.js` 第 493 行相同，避免兩邊判準不同。
5. **FA 端不動**：W-10 期間 FA 仍使用 `renderer/src/studio/`，直到 W-12 驗收。

### 15.5 驗收（全部通過才算完成；數字要實測）

| 編號 | 檢查 | 通過條件 |
|---|---|---|
| A1 | 搬移完整性 | `MANIFEST.tsv` 的每個來源檔都有對應目標檔；目標檔數 = 盤點數（182 JS＋10 Python＋4 其他＋12 fixtures；不含 `__pycache__` 與 `.floating-assistant/`） |
| A2 | 內容一致（除改寫行） | 除 require 改寫與注入改寫的行外，每個檔的內容與來源相同（逐行 diff，列出改寫行數） |
| A3 | 無 gpu 直接引用 | `grep -rn "require('../gpu" core host web viewer training` 為零 |
| A4 | 無 Node 內建於 core | `grep -rln "require('fs')\|require('child_process')\|require('path')" core` 為零 |
| A5 | 測試數字與 FA 一致 | `node tests/run.js` 的每個檔結果與 FA 基準（33e5b5a37 或 HEAD）同一檔的結果相同；差異逐項列出 |
| A6 | 依賴宣告 | `package.json` 依賴 `js-gpgpu` 的版本與 FA 子模組 `0e992c3` 一致（`1.0.0`） |
| A7 | 不推送 | 只做本地 commit；回報 SHA；不 push |
| A8 | 端到端（從乾淨 clone） | 從乾淨目錄 clone `js-offline-training-studio`，依 README 安裝 js-gpgpu 依賴（指定版本），跑一個**從頭訓練**的最小例子（使用者資料格式的小樣本），用產出的**檢查點**跑**推理**。cpu 與 cudaweb 兩條各一次，附實測數字（訓練 loss 起訖、推理輸出、耗時、環境 GPU）；cudaweb 無法在本機跑的要明說（例如 GT 720 限制） |
| A9 | README 骨架 | §15.2b 四段（資料格式、訓練、檢查點、推理）都存在，且 A8 的指令與 README 完全一致 |

A5 的基準數字要在 W-10 開工前由 §14.2 的執行紀錄補齊（目前完整套件仍在跑）。

### 15.6 回退

- 任一 A 項失敗：在獨立 repo 的本地分支修正或 `git reset` 到骨架 883bfc8（只限獨立 repo，FA 不動）。
- FA 端在 W-12 之前都能用，回退不影響 FA。

### 15.7 未決（需要管理者決定）

- `tests/` 的分類方式（依被測目錄 vs 扁平）：本節預設依被測目錄；若管理者要求扁平，步驟 3 的路徑改寫要重算。
- `gpu_fakes.js` 在 studio 的副本由誰維護：本節預設「複製＋來源 sha256 記錄」；若要單一來源，需要 js-gpgpu 收編 `gpu_fakes`，這會改變 W-5 的決定。

## 16. 執行紀錄（2026-11-29，W-6 與 W-10）

| 步驟 | 提交 | 驗收指令與結果 | 回退點 |
|---|---|---|---|
| W-6 訓練四檔 gpu→studio/training（FA） | `435554ed2`（改名，他人提交順帶收入）＋`bae3618f5`（require 修正） | `node renderer/src/gpu/train_fused_test.js`（8/8）、`train_step_test.js`（3/3）、`layer_batch_test.js`（11/11）、`wgsl_bindings_test.js`（15/15）、`studio/backend_cudaweb_test.js`（8/8）、`backend_cudaweb_devicestep_test.js`（5/5）、`scripts/gpgpu-deps.test.js` OK；`full_param_readloss_test.js` 3 項失敗，與搬移前基準（db597d15b）同樣，屬已知失敗（假裝置不認得 `rms_bwd_par`，本步未造成） | `git revert bae3618f5`（改名見 435554ed2） |
| embed 閘門（FA，HEAD） | 不提交 | `node scripts/embed-code-ui.js` → 「嵌入閉包檢查通過：43 個 FA_*_SRC 字串」；產物還原（`git checkout`） | — |
| W-10 studio 搬入（獨立 repo） | `9874b96`（studio repo） | MANIFEST.tsv 212 列；機械改寫 require 329 處（`__dirname` 字面量 30 處左右）；`node tests/run.js <目錄>`：core 46/46、web 10/10、viewer 1/1、host 25/26；A5 逐檔對照 FA 基準：搬入的 83 檔結果全部相同 | `git revert 9874b96`（獨立 repo，FA 不動） |
| js-gpgpu 範例與 exports | `1b77996`、`7fb2b0e` | 四個範例於 Electron 44 實跑通過（見 README「實測」）；`./*` exports 供深層 require | `git revert` |

未完成：W-11（FA 刪舊檔）、W-12（驗收與解凍）、整套測試一次對照、A8 乾淨 clone 端到端。
W-11 的阻礙：`scripts/embed-code-ui.js` 仍直接讀取 `renderer/src/studio` 與 `renderer/src/gpu` 的原始檔（UMD 清單、HOST、closureOf），刪除後 embed 閘門會失敗、桌面版無法重建；W-9（FA 改為消費 js-gpgpu 與 studio）尚未完成，因此 W-11 目前不能安全執行。

## 17. A2：測試檔逐行改動清單（2026-11-29）

基準：搬移前 FA 提交 `db597d15b` 的 `renderer/src/studio/*.test.js`，比對對象：`renderer/src/studio-lib` 子模組（`d7550e2` 起）的 `tests/`。盤點腳本：`scratchpad/a2-hand.js`（先套用機械式 require 改寫，剩下的才是手改行）。

結論：共 15 個測試檔有手改行（合計 76 行）。其中 13 個只改路徑字串（16 行，全部是路徑），另 2 個有非路徑改動（共 60 行）。**所有基準中的斷言行（`check(...)`）逐字相同，沒有刪改任何斷言或預期值。** 唯一新增的是 `hetero_sched.test.js` 的 3 個 T9 斷言（見下）。

### 17.1 路徑字串改動（16 行，全部只換路徑）

| 測試檔（tests/…） | 行 | 原文 → 新文 | 為什麼跟著搬移動 |
|---|---|---|---|
| web/full_param_cudaweb_adapter.test.js | 10 | `__dirname, 'fixtures'` → `__dirname, '../../fixtures'` | fixtures 集中到 studio-lib 根目錄 |
| host/full_param_train.test.js | 12 | 同上 | 同上 |
| host/hetero_parity.test.js | 19 | `HERE = __dirname` → `path.join(__dirname, '..', '..')` | 測試檔下沉一層，要回到根目錄找 python |
| host/hetero_parity.test.js | 48 | `HERE, 'hetero_ref.py'` → `HERE, 'python', 'hetero_ref.py'` | Python 參考實作搬到 python/ |
| host/llm_coop_host_cpu.test.js | 18 | `here = __dirname` → `path.join(__dirname, '..', '..', 'python')` | 同上 |
| host/llm_full_cpu.test.js | 13 | `HERE = __dirname` → `path.join(__dirname, '..', '..')` | 同 hetero_parity |
| host/llm_full_cpu.test.js | 33 | `HERE, 'llm_full_cpu.py'` → `HERE, 'python', 'llm_full_cpu.py'` | 同上 |
| host/llm_panel_coop.test.js | 10 | `__dirname, 'studio-viewer.template.html'` → `__dirname, '../../viewer/studio-viewer.template.html'` | 檢視器範本搬到 viewer/ |
| host/llm_panel_records.test.js | 9 | 同上 | 同上 |
| host/p2_m1_tokenizer_test.js | 13 | `__dirname, 'fixtures'` → `__dirname, '../../fixtures'` | fixtures 集中 |
| host/p2_pretrain_data_test.js | 12 | 同上 | 同上 |
| host/rope_convention_test.js | 25 | `__dirname, 'backend_cudaweb.js'` → `__dirname, '../../host/backend_cudaweb.js'` | 原始碼依類別分到 host/ |
| host/studio_backend_menu_test.js | 10 | 檢視器範本路徑 → `../../viewer/…` | 檢視器範本搬到 viewer/ |
| viewer/studio_viewer_tabs.test.js | 4 | 檢視器範本路徑 → `../../viewer/…` | 同上 |
| viewer/studio_viewer_tabs.test.js | 13 | `__dirname, 'studio_layout_core.js'` → `__dirname, '../../core/studio_layout_core.js'` | 原始碼依類別分到 core/ |
| host/train_types_visible.test.js | 13 | 檢視器範本路徑 → `../../viewer/…` | 同上 |

### 17.2 非路徑改動（2 個檔，60 行）

**`core/hetero_sched.test.js`（21 行）**：收尾三行（`console.log` 統計、`if (bad) process.exit(1)`、`})().catch(...)`）位置後移，中間插入 T9 區塊（呼叫端把未設定的選項以 `undefined` 傳入時，截止不應變成 NaN，探測保留預設）。新增 3 個斷言：「T9 B 的截止事件存在」「T9 B 的截止值是有限正數（不是 NaN）」「T9 B 慢所以逾時，A 不逾時」。**這不是搬移造成的**：T9 是搬移後才加進 studio-lib 的回歸測試，原有的 23 個斷言行逐字未動。

**`host/studio_host_load_test.js`（39 行）**：載入器改寫。原本是寫死的扁平 `HOST` 清單（對應 `scripts/embed-code-ui.js` 的扁平打包），改為 `srcOf(n)`：依 `core/host/web/viewer/training` 五個子目錄尋找檔名，找不到就丟錯。新增 `REPO` 常數。5 個斷言逐字相同，只有讀取來源的方式變了。

### 17.3 驗證

- 斷言比對：以基準的 `check(...)` 行逐字比對，`hetero_sched` 基準 23 行全數保留、現有 0 行被刪；`studio_host_load_test` 基準 5 行全數保留。
- 路徑比對：16 行全部只換路徑字串，沒有動到比較的值或預期值。
- 限制：只比對了文字行，沒有逐一確認每個 `check` 的運算元在搬移後仍指向同一資料來源；這點由整套核心測試的實跑（§17 之後的步驟）補強。

## 18. 收尾三項的結果（2026-11-29，部分完成）

### 18.1 整套核心測試：差異表（只列已經跑出來的結果）

- 套件總數 448；基準 `db597d15b` 跑到第 60 套件（sync2 之後）卡在 `domain_linuxfmt.test.js`，50 分鐘上限到，exit 124（既有 hang，原因待查，不歸環境）。
- HEAD `9ec14b0a4` 跑到第 50 套件，人為停止（依要求停掉）。結束碼 127 是停止時寫入的，不是測試結果。
- 兩邊都有結果：41 套件（36 結果相同、5 不同）。只有基準有結果：11 套件（未比對，HEAD 沒跑到）。兩邊都沒跑到：396 套件（未比對＝未驗證，不是通過）。

| 套件 | 基準 | HEAD | 判定 |
|---|---|---|---|
| 離線訓練工作室：後端介面／登錄表／規劃中後端阻礙／cpu-js／Configure 核心數設定 | 38 passed | `Cannot find module …\renderer\src\studio\backend_core.test.js` | 回歸：HEAD 的測試清單還指向已搬走的檔案 |
| 離線訓練工作室：規範化 float32 檢查點、PCG32、相容性負向、跨後端 loss 比對、暫停續訓前 20 步 | 35 passed | `Cannot find module …checkpoint_core.test.js` | 回歸（同上） |
| 離線訓練工作室：基準測試（暖機／中斷 3 秒內／60 秒上限）、一致性四項、快取、自動選擇 | 46 passed | `Cannot find module …bench_core.test.js` | 回歸（同上） |
| 離線訓練工作室：cpu-py 後端（有／無 Python 的 probe、進度解析、暫停續訓、基準中斷） | 76 passed | `Cannot find module …backend_cpu_py.test.js` | 回歸（同上） |
| 領域包 os（作業系統模擬） | 66 passed | 結束碼 4294967295，沒有輸出原因 | 回歸候選：原因待查（不是換行造成的證據；未重跑） |

- 「Cannot find module」的 4 項：HEAD 的 `scripts/run-core-tests.js` 仍有 42 處指向 `renderer/src/studio/` 的測試檔，其中這幾個已搬到 studio-lib 或改名。這是搬移後測試清單沒有更新，是真的壞掉，需要在搬移範圍內修，不是環境問題。
- 只有基準逾時、HEAD 通過，或相反的情況才算差異；目前沒有這種情況。
- 143 的項目：`領域包 sync2` 在基準結束碼 143，沒有輸出原因（被終止，不算失敗也不算通過）。HEAD 沒跑到它，所以未比對。
- 未比對清單：`領域包 ds`、`linuxtext`、`sync`、`graph2`、`twofile`、`fs`、`linuxsem`、`graph3`、`par`、`sync2`（基準有、HEAD 未跑到）；以及其餘 396 個套件（兩邊都沒跑到）。

### 18.2 第 3 項：網頁版 llm_full（未完成）

- 本機以唯讀靜態伺服器提供 `D:\Downloads\videos-嗨投資\web`（HEAD f1191dc2，未改、未提交），`/aiweb/` 回 200。
- 頁面載入 `web-lazy/core.js` 與 `boot.json`、若干 `chunks/matrix*.js`（都是 jsDelivr 釘 f1191dc2）。Chrome 的 `navigator.gpu` 存在。
- 頁面載入時沒有 `llmfullgpu` 的資源載入記錄。尚未在 studio 面板觸發 llm_full，所以未驗步數。
- 阻礙：需要在 studio 面板實際觸發 llm_full 的 cudaweb 後端；本輪時間上限已到，未做。
- 瀏覽器分頁已關閉，伺服器已停止。

### 18.3 換行盤點（部分）

- 第一輪搜尋（`indexOf` 含 `\n` 的測試）：7 檔，`scripts/deck-tests/deck_tools.test.js`、`scripts/fetch-web-page-dedup.test.js`、`scripts/offline-gate-open.test.js`、`renderer/src/dataview/data_core.test.js`、`renderer/src/ir/ir_blocks.test.js`、`renderer/src/studio-lib/tests/core/gated_dataset_core.test.js`、`renderer/src/vlm/vlm_core.test.js`。
- 第二輪搜尋（讀取 `floating-assistant` 的測試）範圍太寬，結果很多，未完成分類。
- 未做：`tool_request_wiring.test.js` 的根因證據（`\r\n` 重跑）、`sync2` 143 的原因查證、基準與 HEAD 的換行條件比對。
- 未改任何測試檔。

### 18.4 後續更新（2026-11-29）

- 測試清單修正（提交 `89cf577d0`）：`scripts/run-core-tests.js` 有 42 條 `renderer/src/studio/` 路徑。33 條已搬到 studio-lib，依檔名唯一對應，改指 `renderer/src/studio-lib/tests/…`。9 條仍在 FA 原位。沒有任何一條確實已刪除。清單 446 條路徑全部以 `fs.existsSync` 確認存在。
- 四個 studio 套件單獨跑（鎖下，各 120 秒內）：backend_core 38 passed、checkpoint_core 35 passed、bench_core 46 passed、backend_cpu_py 76 passed，與基準一致，結束碼皆 0。
- 領域包 os 單獨重跑（鎖下，120 秒）：逾時，結束碼 124，沒有輸出。歸類為「逾時」，不算通過也不算失敗；與基準 66 passed 無法比對，不標回歸，也不標重跑通過。
- 換行證據（tool_request_wiring）：原檔跑出 SyntaxError，結束碼 1。暫存副本只把來源讀入改為 CRLF 轉 LF，其餘一字不改，跑出 25 passed，結束碼 0。暫存副本已刪除。證據支持換行造成。
- 第 3 項（網頁版 studio 面板觸發 llm_full cudaweb）：本輪未做，時間上限已到。目前狀態見 18.2。

## 19. 收尾與待查（2026-11-29，管理者）

搬移收尾。已完成：js-gpgpu（v1.0.0，`50fbd51`）、js-offline-training-studio（v1.0.0，`168610c`，依賴 `github:sunneo/js-gpgpu#v1.0.0`，乾淨資料夾 `npm install` 與 `require` 已驗）；FA 以子模組消費；v617 已發布（`f1191dc22`，真 Electron 冒煙全過）；測試清單修正 `89cf577d0`（尚未發布，隨下次發布帶出）。

**待查（沒有結論，不算通過）：**
1. 網頁版 llm_full：線上 v617 的 studio 面板載入已驗（studio.js、studioview.js 皆 f1191dc2，面板出現）；llmfullgpu 區塊未在網頁實際觸發、步數未驗。桌面版真 Electron 的 llm_full S cudaweb 4 步已驗。
2. 領域包 os：HEAD 單獨重跑 120 秒逾時（exit 124，無輸出）；基準整套中為 66 passed。逾時原因不明，不標回歸。
3. 整套核心測試：448 套件中只有 41 套件兩邊有結果（36 相同、5 不同，其中 4 個是測試清單遺漏、已修）；基準卡在 `domain_linuxfmt.test.js`（exit 124，既有 hang，原因待查）；`sync2` 基準 exit 143（被終止）；其餘 396 套件兩邊都沒跑到＝未驗證。
4. 換行脆弱：工作目錄 CRLF（autocrlf）使「以 `\n` 字串切片原始碼」的測試失敗（`tool_request_wiring.test.js` 已證：CRLF→LF 後 25 passed）。盤點到 7 檔未修；方案 A（共用讀檔函式）可做，方案 B（`.gitattributes` 固定 LF）待使用者決定。
5. studio 4 項桌面評估失敗、網頁版一頁引用 `_tmp_before_gpu_core.js`：搬移前就有。
