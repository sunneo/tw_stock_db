# 交接：擴散模型移植與 diffusers 基準（2026-11-30 收尾）

## 開場提示

接手者先讀這份文件，再讀 `docs/PLAN.cudaweb-training-phases.md` 的「P7」段落。不要重讀整個程式碼。
檢查點、結果與腳本都在 `E:\Temp\fa-ckpt\diffusion\`（見該資料夾的 README.txt）。工作階段暫存資料夾 `E:\Temp\claude\...\scratchpad` 會被清，不要只依賴它。

## 概況

- 目標：形狀影像擴散（16×16×3，42 組見過的形狀），先用 Hugging Face diffusers（Apache-2.0）當穩定參考，在 CPU 跑通，再把運算移植到 js-gpgpu 的 WebGPU。
- 三層驗收：A 層（解析與數值測試）、B 層（逐層對 diffusers）、C 層（端到端，用 `judgeShapeImage` 判定）。
- 目前最好的 diffusers 基準（種子 1，25000 次更新，不引導，EMA 權重，DDIM 50 步）：整句 38/168、顏色 153、形狀 52、位置 143。
- 引導 w=3（同一組權重）：整句 46/168、顏色 160、形狀 64、位置 150。
- DDIM 250 步（不引導）：整句 38/168，與 50 步相同，取樣步數不是瓶頸。
- 種子 2：訓練在第 10300 步中斷，行程已不在，沒有權重與判定結果。種子 3 未跑。
- 未完成：單項對照（prediction_type=sample、v_prediction，beta_schedule=squaredcos_cap_v2）全部未跑；改版後的 `diffusers_train.py` 只做過 2 步冒煙測試，未完整驗證。
- 「引導 w=3、DDIM 250」這組的檔案沒有產生（check8 完成但只寫出 50 步那份），待重跑。

### 提交雜湊（只含本輪收尾時提交的檔案，不推送）

- `js-offline-training-studio` `4f01b401962ea1b77639f6ac07f8469bcd97fdd8`：`tests/python/diffusion_layerA_test.py`
- `desktop-app`（分支 desktop-app）`80133af5578d93c4ba8d4aea4223b15efd57d3b6`：`docs/PLAN.cudaweb-training-phases.md`（P7 段落）
- 本文件的提交見 git log（`docs/HANDOFF.diffusion-port.md`）。
- 之前的提交：js-gpgpu 的 nn_extra、nn_bwd、dit_cpu、dit_bwd、nn_extra_gpu（v1.2.0）見該 repo 的 git log；`desktop-app` 的 `2b56d2807` 是檔案清單與依賴樹。

## 本機重跑狀態（2026-12-01，GT 720 之外的另一台機器）

- 環境：`ai-temp\diffusers-env`（diffusers 0.35.2；全域 Python 未裝）。腳本在 `js-offline-training-studio	ests\python\diffusers_shape_{data.js,judge.js,train.py}`（尚未提交）。資料與判定沿用 core/guided_entry.js 的 drawShapePairs 與 judgeShapeImage。
- 已跑完（種子 1 不引導 整句）：ε 線性 87/168（原始）、102/168（EMA）；x0 168/168；v 162/168（原始）；ε squaredcos 116/168。無法重現舊機器的 38/168。
- 引導 3：全部都下降（x0 原始 44，EMA 35）。DDIM 250 步（EMA、引導 3）6/168。
- 種子 2、3（x0、線性）：不引導 168/168，引導 3 為 76／52（原始）。
- **注意**：x0 與 v 的取樣幾乎是訓練圖的記憶（最近訓練圖距離 0.31–1.13，ε 為 2.9）。這個判定只能看訓練組，不能當泛化證據。留出組未量。
- 詳細數字與設定：`desktop-app/docs/PLAN.cudaweb-training-phases.md` 的「P7 diffusers 基準與單項對照」；原始檔在 `ai-temp\diffusion\`（README.txt、summary.json）。
- 鎖：`ai-tempa-measure.lock` 已釋放。

## 文字條件與留出組（2026-12-01 後半）

- 類別條件模型無法取樣留出組，所以改做文字條件（交叉注意力用 diffusers 的 PixArt 類別；13 詞的條件詞元表是本機自設計，非 diffusers／PixArt 的一部分）：`js-offline-training-studio	ests\python\diffusers_shape_text.py`。
- 留出調參 6 組（不引導，EMA，3 種子，通過數／24）：x0 24/24/24，v 24/24/23（原始 24/24/24），ε 線性 0/1/2，ε squaredcos 2/3/6。留出取樣到最近訓練圖約 4，訓練提示約 0.3–1.0。x0 與 v 的留出結果不是複製訓練圖。
- 引導 w＝3 把留出結果降到 1–12／24。最終留出 6 組未取樣。
- 詳細數字：PLAN P7「P7 文字條件與留出組」段；檔案在 `ai-temp\diffusion\`（`text_summary.json`）。

## 正式訓練：移植版（2026-12-01）

- 六個正式訓練（x0 與 v，種子 1–3，25000 步，每 500 步存檔，EMA）已完成。配方與步數寫在 PLAN P7「P7 正式訓練：移植版」，最終留出 6 組在配方寫定後只取樣一次。
- 續訓測試 `tests/python/diffusion_port_resume_test.py` 通過（2026-12-01 重跑）。
- 結果（整句通過數，EMA）：x0 三個種子的訓練組、調參組、最終留出組皆 168/168、24/24、24/24。v 為 163、24、24（種子 3）；種子 1 為 158／21／20；種子 2 為 167／24／24。v 種子 1 的低分在同一檢查點換取樣種子後落在 21–24 之間，不能據此判斷種子好壞。
- 權重包：`ai-temp\diffusion\final\package\`（不進 git）。
- 未做：SDEdit 量測、oracle fixtures、P7 驗收三層的全部項目。

## 待辦（依序）

1. 用 diffusers 選項單項對照：`prediction_type=sample`、`v_prediction`、`beta_schedule=squaredcos_cap_v2`，每項 1 個種子（種子 1），每項引導 w=3 與不引導各判一次，存原始權重（raw.pt）與 EMA 權重。每項約 47 分鐘，一次一項，取量測鎖 `E:/Temp/fa-measure.lock`。
2. 依第 1 項結果，贏的那項補 2 個種子確認。
3. 重跑「種子 1、EMA、引導 w=3、DDIM 250 步」，產生 `guid_s250_w3.json` 並判定（目前缺）。
4. 種子 2 若要補，從頭重跑（沒有檢查點可續）。
5. 把單項對照的結果寫進 `docs/PLAN.cudaweb-training-phases.md` 的 P7 段落，附 diffusers 選項來源（DDPMScheduler 的 prediction_type、beta_schedule、rescale_zero_terminal_snr）與本機量測。
6. 之後的移植：A 層 T1–T3 在 diffusers 轉接器上補跑（目前只有 T4、T5 通過）；WebGPU 的線性層經 js-gpgpu matmul；WebGPU 反傳；檢查點、續訓、jsonl 分頁、頁面入口接到新實作。

## 做事方式

- 每完成一項就回報，提交用明確路徑，不推送（推送由管理者做）。
- 沒驗證的東西不提交，不寫成已完成。
- 長時間 CPU 工作一定要取量測鎖；不在鎖內跑重 CPU 工作要先說明。
- 不把 diffusers 以外的 Python 套件裝到全域，只用隔離環境 `E:\Temp\fa-diffusers-env`。
- 不複製 DiT（CC-BY-NC）或 zhubert/text-to-image（無授權）的程式碼；denoising-diffusion-pytorch（MIT）可以參考。
- 判斷與數字要附來源（機器、步數、種子、權重種類、是否引導）。效能數字只寫實測值，沒量到就寫「未量」。
- 回覆用中文，少夾英文縮寫。

## 使用者原話（逐字，含日期）

以下是 2026-11-30 管理者經跨工作階段訊息轉來的指示，逐字摘錄自該訊息：

- 「(1) 先做零成本檢查：同一個種子 1 模型加無分類器引導取樣（引導係數 3，需要空類別；…）。DDIM 250 步的對照照跑完。」
- 「(2) 種子 2 若已過半就讓它跑完，種子 3 取消；改用該機時間跑單項對照（每項 1 個種子，各約 47 分鐘，一次一項）：(a) prediction_type=sample（x0），其餘與種子 1 相同；(b) v_prediction；(c) beta_schedule=squaredcos_cap_v2，其餘與種子 1 相同；每項都存原始權重與 EMA 權重（不要只存 EMA）。」
- 「(3) 每項報整句、顏色、形狀、位置，用引導 3 與不引導各一次。結果一出就回報，贏的那項再補 2 個種子確認。」
- 「(4) 另外把這個對照寫進計畫文件」
- 2026-11-30 收尾指示：「使用者現在要用電腦，請立刻收尾，優先於一切」（含停止行程、提交、複製到 `E:\Temp\fa-ckpt\diffusion\`、寫本交接文件、不再啟動任何排程）。

（註：工作階段中使用者本人的原話未逐字保存於這裡，上面只有管理者轉來的指示。）

## 交接程序

1. 先讀本文件與 `E:\Temp\fa-ckpt\diffusion\README.txt`。
2. 確認沒有殘留行程（`Get-CimInstance Win32_Process`，篩 `diffusers_train`、`check8`、`node`、`python`、`electron`），並確認 `E:/Temp/fa-measure.lock` 不存在，再開工。
3. 確認 `git status` 只剩他人的未提交檔案，不要動它們。
4. 依「待辦」第 1 項開始，一次一項。

## 陷阱

- `diffusers_train.py` 改版後只做過 2 步冒煙測試；第一次正式跑前先用 2 步完整跑通（含 raw.pt、四份 samples 檔）。
- 冒煙測試時 Bash 工具曾經沒有輸出（python 行程疑似沒有真正執行）；改用 Write 寫腳本、結果寫到檔案再讀，比較可靠。
- 種子 2 跑到一半被中斷，沒有檢查點，只能從頭重跑。
- check8 的「250 步、引導」兩份檔案沒有寫出，不要以為它們已經存在。
- 判定腳本 `diffusers_judge.js` 用的是 `judgeWithTargets`，見過 42 組；它不會檢查權重種類，檔名要自己標清楚。
- 背景行程用 `run_in_background` 啟動，不要在命令尾加 `&`，否則包裝器結束時會被殺掉。
- 殺行程時用行程樹（`taskkill /T`），否則會留下占用鎖的子行程。
- 量測鎖目錄 `E:/Temp/fa-measure.lock` 由跑重任務的人建立、結束後要刪；忘了刪會卡住別人的排程。
