# 交接：擴散與 AI 輔助引導訓練（給接手的人，不需要看過先前對話）

更新：2026-11-30 夜。這份文件自己就夠用；工作階段與派工機制的細節在 `HANDOFF.manager-training-studio.md`（只在需要時看）。

## 1. 你要接手的兩件事

**A. 擴散（先做）**：讓訓練工作室能用文字生成圖片（文字到圖），之後能以文字改圖。要求：用成熟、穩定的做法，不自己從頭造輪子；做得對要有外部的證明；要能持續訓練（存檔、續訓）；要能用顯示卡加速。沒有達成之前不能對外宣稱有擴散。

**B. AI 輔助引導訓練（之後做）**：在訓練工作室的引導入口加一個對話框，使用者說「我有這份資料，想拿來訓練」，系統側寫資料、推斷用途、填好表單並請使用者確認。之後再做「一句話訓練」。設計與原則見 `docs/PLAN.cudaweb-training-phases.md` 的「AI 輔助引導」與「一句話訓練」兩節。

## 2. 倉庫與位置

| 項目 | 位置 | 備註 |
|---|---|---|
| 桌面版（FA） | `D:\Downloads\videos-嗨投資-desktop-app`，分支 `desktop-app`，程式在 `desktop-app/` | 計畫文件：`desktop-app/docs/PLAN.cudaweb-training-phases.md`（唯一事實來源） |
| 訓練工作室 | `D:\Downloads\js-offline-training-studio` | 以子模組嵌入 FA：`desktop-app/renderer/src/studio-lib` |
| GPU 套件 | `D:\Downloads\js-gpgpu` | 以子模組嵌入 FA：`desktop-app/renderer/src/gpgpu`；版本 1.2.0，標籤只有 v1.0.0 |
| diffusers 隔離環境 | `E:\Temp\fa-diffusers-env`（venv，diffusers 0.35.2，沿用全域 torch 2.14.1 cpu 版） | 全域 python 沒動 |
| 產物與檢查點 | `E:\Temp\fa-ckpt\diffusion\`（內有 README.txt） | 若不存在，原件在先前工作階段的暫存資料夾，可能已被清 |

**推送狀態（2026-11-30 夜）：三個倉庫都已推送到 GitHub**（js-gpgpu `main` 到 `c9cb215`；工作室 `main` 到 `4f01b40`；FA 分支 `desktop-app` 到本文件所在的提交之前）。**FA 的子模組指標還沒更新到這些最終提交**，之後重新嵌入時再更新。後續推送與發布由專案負責人做（見第 7 節）。

## 3. 擴散：目前狀態（全部是「這台」GT 720、處理器端的實測）

### 已完成並驗證
- **續訓與檢查點（處理器端）**：工作室提交 `d868775`。500 步加 500 步與一次 1000 步結果相同（權重、損失差 0）；中斷後從最後完整檢查點接續；設定或資料不符時拒絕續訓；可追加資料。顯示卡端存讀 `70c4255`。**伺服器對 cudaweb 的續訓與存檔仍回 409**（缺渲染行程寫檔接線）。
- **訓練資料走 jsonl 分頁**（每行 `{img, cap}`），工作檔只放路徑。
- **移植 diffusers 的對拍**（js-gpgpu 提交 `7cb3d2a`、`b0045f8`、`886a0c0`、`ae74b1d`、`25e054e`、`c9cb215`）：新增運算（無仿射 LayerNorm、GELU tanh、非因果多頭注意力、偏置加法、正弦時間步嵌入）逐元素對 PyTorch 通過；`DiTTransformer2DModel` 前向逐層、損失、DDIM 取樣、整區塊梯度對 PyTorch 自動微分通過（最大誤差 1e-6 級）；四個 WGSL 核心在 Chrome 實機通過（WebGPU 在這台可用）。
- **A 層解析解測試**（`js-offline-training-studio/tests/python/diffusion_layerA_test.py`，可用 `--impl` 指定被測實作）：排程與有限差分梯度通過；單一資料點、高斯、混合分布三項需要訓練，**還沒跑**。
- **授權**（用 GitHub 授權介面查過）：diffusers Apache-2.0（可原樣引入並保留授權檔與出處）、denoising-diffusion-pytorch MIT；**DiT 官方是非商用授權、zhubert/text-to-image 沒有授權檔，不得複製其程式**。我們的產品是 MIT。

### 關鍵實測結果
1. **舊實作（自己寫的小 DiT）**：單張圖 x0 預測 25000 步取樣誤差 0.0010，ε 預測 0.0066（還在降）；**批次大小是最大因素**：階段 A（左右兩位置 36 組）整句 16/144（批次 1）→ 140/144（批次 8）。批次 1 時代的結論都不代表方法本身。
2. **diffusers 原封不動的基準（種子 1，ε 預測、線性 β、lr 1e-4、批次 16、25000 次、42 類別標籤、DDIM 50 步無引導）**：整句 38/168、顏色 153、形狀 52、位置 143。接線沒問題（訓練圖經同一流程往返 42/42）；模型擬合訓練圖，差在「從純雜訊決定形狀」。**結論：標準配方在 16×16、小模型區間不夠好**；這是單一種子的現象。同一個模型加無分類器引導 3：整句 46/168；DDIM 取樣改 250 步：整句 38/168（與 50 步相同），所以取樣步數不是瓶頸。檔案在 `E:\Temp\fa-ckpt\diffusion\`（`judge*.json`、`seed1_target_vs_sample.png`）。種子 2 跑到第 10300 步被中斷，沒有權重與判定，不可用。另有擴散端自己的交接文件 `desktop-app/docs/HANDOFF.diffusion-port.md`，內有更細的待辦。
3. 留出組（沒見過的組合）用批次 8 與 diffusers 都**還沒量**，這才是「組合能力」的證據。

### 擴散待辦（依序）
1. **diffusers 選項單項對照**（原樣功能，不是自造）：`prediction_type=sample`（x0）、`v_prediction`、`beta_schedule=squaredcos_cap_v2`；每項 1 個種子、約 47 分鐘、一次一項；存原始權重與 EMA 權重；無分類器引導 3 與不引導各判一次；贏的那項再補 2 個種子。同時補 DDIM 250 步對照與種子 1 加引導的結果。
2. **文字條件**：階段二把條件換成交叉注意力（diffusers 的 `BasicTransformerBlock` 帶 `cross_attention_dim`，或 PixArt 轉換器；原樣、Apache），才算「文字到圖」；然後量調參留出組（沒見過的組合），最終留出 6 組（holdout=final）**這輪不碰**。
3. **三層證明**全部通過才能說做對：A 層（解析解）T1~T3 要跑；B 層對拍補完（WebGPU 反向等）；C 層用參照實作自己的配方在我們資料上對得上。
4. **顯示卡加速**：線性層接 js-gpgpu 的矩陣乘、WebGPU 版反向、正弦嵌入的 GPU 版；對拍測試維持；缺的運算加在 js-gpgpu（版本與 CHANGELOG 要真實）。
5. **產品接線**：檢查點、續訓、jsonl 分頁、頁面入口接到新實作；頁面入口要在真桌面版（Electron 評估檔，寫法照 `desktop-app/scripts/eval/studio_draw_flow.eval.js`）驗證；cudaweb 的 409 接線。
6. **以文字改圖**：先 SDEdit 式（對原圖加噪到中間時間步再依文字去噪，量未編輯區保留度與屬性達成度），再指令式（條件含原圖，需合成三元組資料）。
7. 擴散有可信結果之後才發布（見第 7 節）。

## 4. AI 輔助引導訓練：目前狀態與待辦

- **第一階段已完成並提交**（工作室 `7306b51`，未推送、未嵌入 FA）：`core/data_profile.js`（程式端側寫，不靠 AI）、`core/guided_assistant.js`（候選、字母選擇題、AI 重試、降級到規則、送出預覽）、`viewer/studio-viewer.template.html` 的「AI 助理」對話框（只填表單、不開始訓練，入口 `FaGuidedApply`／`FaGuidedCaps`）、3 個新測試檔皆通過。**真桌面版與真 AI 呼叫尚未驗證。**
- 設計原則：資料側寫由程式做；AI 只回答封閉的字母選擇題；程式用能力旗標驗證；失敗用全新嘗試重試；最後退回規則；送出前預覽要送給線上 AI 的內容（隱私）；注入點 `FaGuideAskAI`。
- **第二階段（接手後完成，見 PLAN 檔末「實作結果」）**：工作室子模組指向 `eaba398`（**尚未推送**）；`embed-code-ui.js` 內聯側寫與助理核心，加上注入點 `renderer/src/studio-glue/guide_ask_glue.js`；FA 主行程 `_guideAsk` 接在 `POST /api/guided/ask`，線上（有勾同意）先試、失敗改離線（只用已安裝模型，不跳下載）、都失敗退回規則。真桌面版評估（`scripts/eval/studio_assistant_dialog.eval.js`）：文字分類、問答、圖加描述三種資料、確認只填表單、線上未勾同意、無資料、空白送出都如預期；離線模型未安裝時退回規則正確。**未驗證**：離線模型真的回答、線上成功路徑、線上送出內容的逐字預覽（目前只預覽側寫與樣本）。
- **第二輪（2026-12-01）**：離線路徑已在真桌面版驗證：快取的 Qwen3 0.6B 真的回答（評估用的資料目錄複製了快取，沒寫回真實資料），提議與只填表單都正常。線上路徑只驗證到接線（本機假伺服器 `scripts/eval/fake-openai-local.js`，不是真線上）；線上失敗退回離線已驗證。受影響測試 101 個：85 個結束碼 0；16 個非零中 15 個在 f812e1e20 乾淨樹上一模一樣失敗（既有，非退步），`uml/domain_ds` 是批次逾時，單獨重跑 86/86 通過。細節見 PLAN 檔末「補完結果」。
- **第三輪（2026-12-01，已完成）**：(a) 引導入口加「文字分類」能力（格式 `classify`，走基礎語言模型路由，不另加分類頭）；側寫把 text＋label 認成文字分類；助理的規則與字母題加入「文字分類（語言模型）」。分類資料不再被提議成一般對話。(b) 量測鎖改由環境變數 `FA_MEASURE_LOCK` 或系統暫存資料夾決定，不再寫死 `E:/Temp`。(c) 線上提示的逐字預覽：`outboundFor` 回傳的字串就是實際送出的字串，送出時逐次比對，不同就取消；FA 主行程不再加 system 訊息。真桌面版：分類檔提議正確；假伺服器收到的 user 內容與預覽逐字相同。詳見 PLAN 檔末「三項補完」。
- **第四輪（2026-12-01，主線：資料側寫與 AI 引導）**：側寫報告 `core/profile_report.js`（程式計算）支援多檔混合、壞行行號、重複、個資計數、標籤不平衡、圖加說明配對、音檔配對、大檔抽樣與粗估時間；測資 `tests/fixtures/profile`；真桌面版 `scripts/eval/studio_profile_flow.eval.js`（測資 `scripts/eval/profile_fixture_data.js` 產生）驗證通過，並修正三個發現的問題。對話框讀取上限 2 MB，報告顯示在面板。**未完成**：貼資料路徑（需要主行程掃描路由）；好用性（進度與預估剩餘時間、中斷後一鍵續訓、完成後的「怎麼用」指引、錯誤訊息改寫）。詳見 PLAN 檔末「主線：資料側寫與 AI 引導」。
- **第五輪（2026-12-01，好用性）**：貼資料夾路徑（主行程 `_guideScan` 只讀已授權的資料夾，上限 300 檔／40 MB；真桌面版驗證）；人話錯誤訊息（離線模型沒下載→下一步；路徑未授權／不存在；三次同樣失敗只說一次；真桌面版驗證）；預估剩餘時間（程式完成，**未在真訓練中驗證**）。**未完成**：引導入口的一鍵續訓（進階面板已有既有的續訓按鈕，沒改）；訓練完成後的「怎麼用」指引。詳見 PLAN 檔末「好用性」。
- **仍未完成**：線上真服務的成功路徑未測；文字分類尚無分類專用的評量；studio 提交 `fc51d35`（以及先前的 `a45ef1e`、`444ba47`、`76c87ef`、`eaba398`）尚未推送，FA 子模組指向 `fc51d35`，推送前別人 clone 會抓不到。
- **第一步（已完成）**：一句話訓練的橋樑規格與執行器 `renderer/src/training-bridge/bridge_core.js`，三個範例 `examples.js`（echoGuess 文字、gridWalk 畫面、roomCommand 命令列 `real:true`），一致性測試 `scripts/training-bridge.test.js`（16 項）。**沒有接任何真實遊戲或模擬器。**
- **之後：一句話訓練**：使用者只說「我希望輸入……就做到……」，不用寫 json／jsonl。要預先準備：有沒有資料的分岔（沒資料就由 AI 示範）、輸入輸出橋樑規格（重置、觀察、動作、逐影格推進、結束與分數、可選存讀檔；觀察與動作型態：文字、畫面、聲音、按鍵、命令列）、2~3 個可執行的範例轉接、一致性測試（重置後可重現、同輸入同結果、欄位正確）。**不替每種遊戲或模擬器預先寫轉接**；轉接由使用者或 AI 依規格與範例接，接完要過一致性測試，使用者審閱後才執行，控制真實程式要明確同意與緊急停止。

## 5. 環境與跑法

- 重 CPU／GPU 工作只在量測鎖下跑：鎖是目錄 `E:/Temp/fa-measure.lock`（內有 `owner.txt`）；開跑前取鎖，結束釋放；結束後用 Win32_Process 確認沒有殘留 node／python／electron。這台機器效能弱（GT 720），**這台的慢不能當作取捨或「不可能」的依據**，效能數字一律標機器。
- 啟動真 Electron 驗證：獨立 `--user-data-dir`、換埠 `FA_BROWSER_CONTROL_PORT=18777`（**不可用 17923**，那是使用者擴充功能的埠）、`FA_DISABLE_MAIN_OVERLAY=1`、`FA_DEBUG_EVAL_FILE`；輸出的 `[eval-file] result:` 行是結果。評估前要先嵌入再建置（建置約 2.5 分鐘；建置產物驗證完用 `git checkout --` 還原，不要提交）。
- 測試：工作室 `tests/python/diffusion_ckpt_test.py`、`diffusion_layerA_test.py`、`tests/host/diffusion_*`；js-gpgpu `ops/nn_extra_test.js`、`ops/nn_bwd_test.js`、`ops/dit_layerB_test.js`、`ops/dit_bwd_test.js`（可用 node 直接跑）。整套核心測試很慢，一天只跑一次。
- 評估判定：`judgeShapeImage`／`judgeWithTargets`（整句、顏色、形狀、位置）。形狀組：見過 42 組、調參留出 6 組、最終留出 6 組（不碰）。

## 6. 做事方式（請遵守）

- 結果先寫數字再下結論；**單一種子只能叫「現象」，結論要 3 個種子與變異範圍**；每個數字附機器與設定；沒量到寫「未量」，不外推。
- 不猜：因果結論要單項對照（其他固定、只改一項）；失敗先逐類看圖再提假設；**能原樣用成熟實作就不要重寫**。
- 長時間工作（超過 10 分鐘或 5000 步）開跑前先寫清楚資料格式（要走 jsonl 分頁）、檢查點與續訓設定。持續訓練是產品需求，不是實驗手段。
- 用明確路徑提交，不用 `git add -A`／`commit -a`；提交訊息說清楚做了什麼與驗證了什麼。工作樹裡有別人未提交的修改（見下）不要連帶提交。
- 回報用繁體中文，句子裡不夾英文縮寫（程式識別字可以）。

## 7. 推送與發布（由專案負責人做）

- 推送：工作室、js-gpgpu 兩個倉庫的新提交要推到各自 GitHub（`sunneo/js-offline-training-studio`、`sunneo/js-gpgpu`）；推送後更新 FA 的子模組指標。
- 發布：`scripts/publish.sh -m "..."`（需要乾淨工作樹、發布前用真 Electron 做煙霧測試、發布說明要誠實，不宣稱沒驗證的事）。**擴散有可信結果（三層證明通過、留出組有真實正確率）之前不發布。**
- 目前 FA 工作樹有未提交的修改（嵌入與建置產物：`renderer/floating-assistant*.js`、`update-manifest.json`、`renderer/src/studio-lib`、`scripts/embed-code-ui.js`、`scripts/publish.sh`、計畫文件），發布前要整理；建置產物要還原。

## 8. 已知陷阱

- 時間估計容易拿錯基準：批次 32、批次 8、批次 1 每步時間差很多，估計時寫明是哪個模型設定量的。目前實測：diffusers 小 DiT 批次 16 約 0.11 秒/步；舊小 DiT 批次 1 約 0.03 秒/步、批次 8 約 0.11 秒/步（不同模型）。
- Windows 主控台輸出中文會亂碼；讀結果檔用 python 讀 json。
- 搜尋只看到摘要時不要下授權結論，授權用 GitHub 授權介面或授權檔原文。
- 判定矛盾曾發生（階段 A 位置 31%、完整組 96%），原因是階段 A 的組成是 6 色×3 形×左右共 36 組，不是只有紅色圓形，不是判定錯。
- 舊實作的 `_abar_lin` 預設 T=100，只有 `run()` 會設定；舊實作已不再投入，只記錄。
- 頁面在非桌面版環境需要主行程注入幾段程式，不能手拼假頁面當驗證，要用真桌面版。
- 檢查點在暫存資料夾的產物會被清，重要的複製到 `E:\Temp\fa-ckpt\diffusion\` 並寫 README。
