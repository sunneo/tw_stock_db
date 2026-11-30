# 交接：管理者工作階段（訓練工作室、擴散、AI 輔助引導）— 2026-11-30 夜

## 1. 開場提示（接手者收到的原文）

請從這份交接文件接手：`desktop-app/docs/HANDOFF.manager-training-studio.md`（repo 根目錄 `D:\Downloads\videos-嗨投資-desktop-app`，分支 `desktop-app`，工作目錄 `desktop-app/`）。完整讀完，包含「使用者原話」與「做事方式」，並照做。你是管理者：不寫程式碼、派工、核對、回報；子工作階段只寫程式與測試，不發布不推送，由管理者發布與推送。第一則訊息用一行確認你讀了文件、要從哪個待辦開始。使用者目前最在意的一件事：**擴散要用成熟的穩定做法（移植 diffusers），不是自己從頭造；結論一律要有外部的尺（解析解、對 PyTorch 逐層對拍、公開配方）。**

## 2. 概況

- 專案：FloatingAssistant 桌面版；訓練工作室在 `D:\Downloads\js-offline-training-studio`（子模組嵌入 FA 的 `desktop-app/renderer/src/studio-lib`），GPU 套件在 `D:\Downloads\js-gpgpu`（FA 內是 `desktop-app/renderer/src/gpgpu` 子模組）。兩個 repo 的 GitHub 遠端由管理者推送，子層不推。
- 已發布：v619（畫圖節點）、v620（文字條件擴散）、v621（步數訊息修正）。之後沒有發布；**擴散還沒有可信結果，不發布**。
- 子工作階段（都已收尾或閒置）：
  - 擴散形狀組根因調查 `local_4c6f0dd7-5eaa-4e36-8aa1-43f11af21ca8`：目前做 diffusers 移植與對拍；管理者要它收尾並寫它自己的交接文件 `desktop-app/docs/HANDOFF.diffusion-port.md`（若不存在代表它還沒做完，用 `list_events` 看它最後的狀態）。
  - AI 輔助引導 `local_fd6080da-b178-45c7-9648-c9e8be89cd95`：第一階段已提交於工作室倉庫 `7306b51`（未推送、未嵌入 FA、真桌面版與真 AI 未驗證）；第二階段等擴散那條線不再動嵌入後才開始。
- 擴散的重要事實（全部是這台 GT 720 的實測，單一種子處要標「現象」）：
  - 舊實作（自己寫的小 DiT）單張圖：x0 預測 25000 步取樣誤差 0.0010；ε 預測 6000 步 0.0217、25000 步 0.0066（仍在降）；**批次 1 → 批次 8 是最大因素**：階段 A（左右兩位置、36 組）整句 16/144 → 140/144。批次 1 時代的所有結論已在計畫文件標註「不代表方法」。
  - 完整形狀組舊實作批次 1：整句 56/168、形狀 58/168；留出組 0/24 或 8/24（舊結果，數字見計畫文件）。**留出組（沒見過的組合）用批次 8 從未量過**。
  - 檢查點與續訓（處理器端）已做完並測過：工作室提交 `d868775`（500+500 等於 1000、中斷接續、拒絕不符設定、追加資料、存檔不影響訓練，全過）；顯示卡端存讀在 `70c4255`；伺服器對 cudaweb 續訓仍回 409（缺渲染行程寫檔接線）。
  - diffusers 移植（Apache-2.0，裝在隔離環境 `E:\Temp\fa-diffusers-env`，diffusers 0.35.2）：A 層解析解測試（工作室 `tests/python/diffusion_layerA_test.py`，T4 排程、T5 梯度通過；T1~T3 要訓練，未跑）；B 層逐層前向、損失、DDIM 取樣、整區塊梯度對 PyTorch 全過（js-gpgpu 提交 `7cb3d2a`、`b0045f8`、`886a0c0`、`ae74b1d`、`25e054e`、版本 1.2.0 的 `c9cb215`，含四個 WGSL 核心在使用者的 Chrome 實機通過，WebGPU 在這台可用，適配器 nvidia、架構 kepler，GT 720 只是推定）。**js-gpgpu 這些提交都在本機、尚未推送。**
  - **diffusers 原封不動的基準（種子 1，ε 預測、線性 β、lr 1e-4、批次 16、25000 次、42 類別標籤、DDIM 50 步無引導）**：整句 38/168、顏色 153、形狀 52、位置 143。接線已證明沒問題（訓練圖往返 42/42）。模型擬合訓練圖，差在高噪聲區決定形狀。結論（有量測支持）：標準配方在 16×16 小模型區間不夠好；diffusers 的 prediction_type=sample、v_prediction、squaredcos_cap_v2 是原樣功能，是下一步單項對照。
- 判定函式是 `judgeShapeImage`／`judgeWithTargets`（整句、顏色、形狀、位置）；形狀組定義：見過 42 組、調參留出 6 組（holdout=tune）、最終留出 6 組（holdout=final，**不碰**）。
- 計畫文件（唯一事實來源）：`desktop-app/docs/PLAN.cudaweb-training-phases.md`，並有 `docs/REPORT.diffusers-port-files.md`（diffusers 原樣檔案清單與依賴樹）。
- 記憶：`C:\Users\sunneo\.claude\projects\D--Downloads-videos----\memory\`，重點 `project_diffusion_goals.md`、`feedback_resumable_training_is_the_requirement.md`、`feedback_bfs_weak_machine_not_the_target.md`。
- 檢查點與結果的持久位置：`E:\Temp\fa-ckpt\diffusion\`（由擴散子層複製；若不存在，原件在子層的暫存資料夾，可能被清）。

## 3. 待辦（依序）

1. 確認擴散子層已收尾（看它最後一則回報與提交；它被指示：停掉所有重 CPU 行程、提交、複製產物、寫 `HANDOFF.diffusion-port.md`）。用 Win32_Process 確認沒有殘留 node／python／electron，量測鎖 `E:/Temp/fa-measure.lock` 已釋放。
2. 使用者用完電腦後，才叫擴散子層（或新子層）接續：**diffusers 選項單項對照**，每項 1 個種子、約 47 分鐘、一次一項：`prediction_type=sample`、`v_prediction`、`beta_schedule=squaredcos_cap_v2`，每項存原始權重與 EMA 權重，用無分類器引導 3 與不引導各判一次（整句、顏色、形狀、位置）；贏的那項再補 2 個種子。同時補「DDIM 250 步」對照與種子 1 加引導的結果（若子層沒做完）。
3. 留出組評估：diffusers 版需要文字或可組合的條件才能評留出組；階段二把條件換成交叉注意力（BasicTransformerBlock 帶 cross_attention_dim 或 PixArt 轉換器，原樣、Apache），才算「文字到圖」。
4. js-gpgpu：線性層接 js-gpgpu 的 matmul、WebGPU 版反向、正弦嵌入 GPU 版；對拍測試維持。完成一段就由管理者推送 js-gpgpu（遠端在 GitHub，版本 1.1.0 起，標籤 v1.0.0 已存在；CHANGELOG 已改成真實內容）。
5. 把檢查點、續訓、jsonl 分頁、頁面入口接到新實作；頁面入口要用真桌面版（真 Electron 評估檔）驗證；cudaweb 的 409 接線。
6. 擴散有可信結果（A 層、B 層、C 層三層證明通過，留出組有真實正確率）之後，才重新嵌入 FA、乾淨工作樹、發布前真 Electron 煙霧測試、`scripts/publish.sh`。
7. 之後的線：AI 輔助引導第二階段（FA 嵌入、真桌面版、真 AI 呼叫）→ 一句話訓練（環境橋樑規格＋2~3 個範例轉接＋一致性測試，轉接由使用者或 AI 依規格接）→ 以文字改圖（先 SDEdit 式再指令式）。
8. 其他舊待辦：P8（多機資料平行，已停）、P9 只列清單、網頁版 llm_full 真實跑、cudaweb MoE 完整路徑、換行方案 A/B、整套測試（396 套件）一天一次、`scripts/run-core-tests.js` 登記新測試。

## 4. 做事方式

- 回覆用純繁體中文，句子裡不夾英文縮寫（程式識別字可以）。結果先寫數字，再下結論；單一種子只能叫「現象」；每個數字附機器（「這台」，GT 720）與設定。沒量到就寫「未量」，不外推、不用這台的慢當取捨依據、不說「不可能」。
- 管理者不寫程式碼：派工、核對（自己重跑測試、讀結果檔、看圖）、回報。子層只寫程式與測試，不發布不推送；管理者推送兩個 repo 並用 `scripts/publish.sh -m "..."` 發布。子層用明確路徑提交，不 `git add -A`。子層不准回問，歧義自決、總指揮代決；不准縮小範圍、不准自己改題目。
- 重 CPU／GPU 工作一律取 `E:/Temp/fa-measure.lock`；開跑前（超過 10 分鐘或 5000 步）要先報資料格式、分頁大小、檢查點設定，管理者核可才取鎖。訓練資料一律走 jsonl 分頁；檢查點與續訓是產品功能。
- 授權：我們的產品是 MIT；能原樣引入的只有授權相容者（diffusers Apache-2.0、denoising-diffusion-pytorch MIT）。DiT 官方是非商用、zhubert/text-to-image 沒有授權檔，**不得複製**。
- 驗證三層：A 層解析解數學測試（容差先寫死）、B 層對成熟實作逐層對拍、C 層端到端與公開配方；通過前不說「做對了」。
- 擴散目標：文字到圖、以文字改圖都要有；沒達成不算有擴散（見記憶）。
- 發布：擴散相關每個完成都發布這條線的授權限於「擴散線完成後」；發布前乾淨工作樹、真 Electron 煙霧測試、發布說明要誠實；不要把子層未提交或不是自己的檔案帶進去（`desktop-app/scripts/publish.sh` 的修改、`bash.exe.stackdump`、`wiki/` 不是管理者的）。
- 配額門檻：週用量 60% 停開新題、75% 只留完成線、85% 只做提交推送發布交接；上次看到週 62%、5 小時 78%，使用者已明確指示現行題目。
- 管理者工作階段不封存。弱機器不是決策依據；BFS（先求有，再求好）。
- 派子層：領導 Sonnet 5.5 → 子層 Haiku high；開完用 `get_session` 確認模型與強度。長跑用 low-context-long-run 技能（門檻 30%）。
- 這個工作階段的額外目錄 `D:\Downloads\SRC\redmine_ai_chat` 與 `D:\Downloads\SRC\piano-web` 是誤掛的，與本工作無關，使用者要求清除；不要讀它們。

## 5. 使用者原話（逐字，含日期）

- 2026-11-30：「text-to-image, image-to-image edit with text 很重要」
- 2026-11-30：「務必修正  沒達成不能算是有diffusion」
- 2026-11-30：「務必追查出訓練形狀失效的原因  0正確性 … 那市面上其他open source的訓練模型怎辦到? … 不是硬體問題」
- 2026-11-30：「ai輔助引導先做  這個比較小，封閉」
- 2026-11-30：「我的意思是他可以預先準備io介面的橋樑，怎麼接則是放一個sample/example，可以讓使用者去接，使用者也可以請ai指名幫接」
- 2026-11-30：「不能有不可能的」
- 2026-11-30：「llm的input資料格式不是也是jsonl? 為什麼請他用jsonl, pagination他就不follow, 要白白浪費?!」
- 2026-11-30：「我們要的就是可以持續訓練!」
- 2026-11-30：「怎感覺又在猜  已經猜了整整一天了」
- 2026-11-30：「listen, 我們有沒有參照組，別人已經做過的數據」
- 2026-11-30：「shit, 你不能先*佐證* ? 1. 採用完全相同參數，我們的跟別人的結論有沒有對齊，有就表示我們實作完全沒問題」
- 2026-11-30：「我要的，是一套穩定的diffusion，你可以移植就好，移植到符合我們的環境, framework, gpu加速」
- 2026-11-30：「不是從頭到尾自己打造一台車」
- 2026-11-30：「你這樣全部自己打造  我怎知道你做的對或不對  怎麼證明? 你完全沒有任何一個足夠穩定的理論在你底下」
- 2026-11-30：「fuck it! 麻煩去找成熟的diffusion訓練方式!」「AND JUST FUCKING PORTING IT!」
- 2026-11-30：「已經讓你在這邊磨蹭兩三天了! 沒長進!」
- 2026-11-30：「我要用電腦  把現在任務交接並commit」（本份交接的起因：使用者要用電腦，重 CPU 工作須停）

## 6. 交接程序（自我遞迴）

執行 low-context-long-run 技能（門檻 30%）。管理者在每個批次邊界檢查脈絡用量；到門檻就重寫本文件（章節順序不變）、用明確路徑提交（訊息註明是交接）、用 `mcp__ccd_session__start_session`（initiation「user_asked」、context「fresh」、同一目錄）啟動接手者，標題含交接次數，提示逐字引用使用者原話；接手者確認後，前一個才可退場。**但管理者工作階段不封存：只標記完成與說明，不呼叫封存。** 待辦清空且驗證完成就不再交接，回報完成。

## 7. 陷阱

- 子層估計時間常拿錯基準（批次 32 的每步時間套到批次 8、批次 1），所有估計都要寫「是哪個模型設定量的」，沒量寫「未量」。
- 單一種子的結果不能下結論；位置判定「完整組 162/168 對階段 A 45/144」那次矛盾是因為階段 A 資料組成與我原先的描述不同（6 色×3 形×左右 36 組），不是判定錯。
- 舊實作的 `_abar_lin` 預設 T=100（只有 `run()` 會設定），潛在缺陷已記錄，不修。
- 子層回報可能與我較新的指示錯開（訊息在佇列裡）；每次先看它是不是已讀到，必要時重申。
- Windows 主控台輸出中文會亂碼（console 編碼），結果檔用 python 讀 json 才可靠。
- 搜尋工具只看摘要，授權用 GitHub 授權介面（`api.github.com/repos/<owner>/<repo>/license`）查，不用印象。
- FA 工作樹目前有子層嵌入與建置產物的未提交修改（`renderer/floating-assistant*.js`、`update-manifest.json`、`src/studio-lib`、`embed-code-ui.js`、`publish.sh`、計畫文件），**不是管理者的，不要連帶提交**；發布前要還原建置產物。
- 工作室與 js-gpgpu 的提交都只在本機，沒有推送；子模組指標也尚未更新到最終提交。
