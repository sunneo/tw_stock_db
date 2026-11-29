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
