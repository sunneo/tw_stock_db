ROLE: worker
LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5
THRESHOLD: 50%

# 交接：專案接手（project-takeover）

狀態：接手流程的「已完成部分」與「待辦」都在本文件。最後提交見文末。程式只在工作樹分支 `claude/project-takeover-survey-6e219e`，未推送、未發布。

## 一、目標

讓桌面版 AI 能接手一個「做到一半」的專案：先找到交接類文件（HANDOFF*、TODO*、HARNESS.md、CLAUDE.md、DESIGN-INDEX.md、DESIGN*.md）並讀取；對帳待辦與程式現況；缺交接檔時用專案索引建立現況；做完一項就同步更新文件；完整性檢查與程式碼審查（靜態分析）回報客觀證據與 AI 判斷。驗收用真模型跑 `E:\Temp\fa-takeover\`。

## 二、合併與起點（先看這裡）

- `desktop-app` 分支已合併本分支到 98ab54d5b 為止的提交與另一分支（路由修正、預設領域轉交、工具框），合併提交 f3a51664c（領導回報）。
- 接手者第一步：`git merge refs/heads/desktop-app` 進自己的分支，確認工作樹乾淨，再開始。
- 本分支目前最後提交見第七節「最後狀態」。

## 三、已完成（可以直接用）

1. 工具與修正（提交 904fb0a3a、cf5b51c51、868f3d3fa、8936fe392、98ab54d5b）：
   - `fap_find_file` 續頁（`continue` 轉給 `big_content` 的 page，不重跑搜尋）。
   - `request_additional_tools` 只帶 `choice` 的追問（伺服器端記住待答題）。
   - `fap_list_files` 的 `depth` 與樹狀輸出（預設略過 `.git`、`node_modules`、`.claude/worktrees`、建置輸出）。
   - `repo_map`、`fap_list_files` 描述補上使用者用語；索引先收【】裡的詞（修正「看專案有什麼」比對不到的問題）。
   - `fs_list_files` 傳根目錄（`/`、`C:\` 等）回說明並附存取點名稱（`renderer/bootstrap.js`）。
   - `renderer/floating-assistant.js` 與 web-lazy 產物已依最新原始碼重建（98ab54d5b）。
2. 核心模組（提交 4c25fcd20）：
   - `renderer/src/tools/project_handoff_core.js`：純函式，交接檔探索與排序、摘要、待辦解析、對帳四種狀態分類、設計索引解析／驗證／產生、索引完整性比對、靜態分析候選、審查報告排序。
   - `renderer/src/tools/review_rules.json`：靜態分析規則表與排除規則（可擴充）。
   - `renderer/src/tools/project_handoff_core.test.js`：12 項通過。
   - 測試指令：`node renderer/src/tools/project_handoff_core.test.js`。
3. 其他測試（全部可單獨執行，都在 `renderer/src/tools/`）：`fap_match.test.js`（10）、`fap_takeover_wiring.test.js`（7）、`fap_overview_core.test.js`（9）、`fs_root_guard.test.js`（4）。既有 `compact_index.test.js`（15）、`tool_budget_core.test.js`（10）、`tool_args_core.test.js`（14）、`scripts/self-correct/tool_request_wiring.test.js`（25）也要保持通過。
4. 接手驗收環境（`E:\Temp\fa-takeover\`，不提交）：
   - `mathkit-takeover/`：工作情境。`pristine/mathkit-takeover/` 是乾淨基準（每次跑前從這裡複製還原）。
   - `grading/grade.js`：評分腳本（`node grading/grade.js <情境資料夾>`，`PASS` 為真才算完整正確）。`grading/expected.md`：預期答案，不給模型看。
   - `takeover-real-eval.js`：真模型驗收的評估檔（`FA_DEBUG_EVAL_FILE`）。已修正量測：工具名稱與參數從 `tool_calls` 配對取得。**尚未用修正版重跑**。
   - `udata-real/`：使用者設定的本機副本（模型主機與模型名稱已讀取；金鑰只留在本機，不印出）。`browser-control-token.txt` 已刪除。每次驗收前複製成新的 `udata-runN/` 再啟動。
5. 基準結果（未合併分支，修正量測前後各一次）：
   - 第 1 次：通過，約 181 秒；工具呼叫數量測失敗（讀錯來源）。
   - 第 2 次：通過，16 次呼叫，約 171 秒；第 2 次呼叫就讀到 HANDOFF.md。工具名稱欄位在那次是空的（表上全是「?」），已在評估檔修正。
   - 兩次都做完了：`mul` 修正、`div` 加上 `RangeError` 與測試，5 項測試通過，兩個提交前綴正確。
   - 每項最多跑兩次的規則：基準已用完兩次。修正後的量測重跑要算新的一項或由領導決定。

## 四、待辦（依相依排序；做完一項就更新本文件）

每項列出：要改的檔案、要接的現有函式、完成檢查指令。

1. 把核心模組嵌入 app（建置前置條件）。
   - 檔案：`renderer/src/floating-assistant.js`（加 `PROJHANDOFF-BEGIN`／`PROJHANDOFF-END` 標記，仿 `FAPOVERVIEW` 的做法）；`scripts/embed-code-ui.js`（在 `embedLrCfgl` 的清單加一條）；`review_rules.json` 內嵌（瀏覽器端沒有 `require`，要用 `root.FaReviewRules`）。
   - 注意：`scripts/embed-code-ui.js` 在本工作樹會因為缺 `renderer/src/gpu/kernel_gen.js` 失敗，所以目前只能用一次性的內嵌腳本（做法見 `E:\Temp\claude\s\280145146417\scratchpad\embed-fap-overview.js` 的模式，但要寫到 LF、不要 CRLF）。要先解決這個缺檔，或在領導那邊跑。
   - 完成檢查：`node --check renderer/src/floating-assistant.js`；`node renderer/src/tools/project_handoff_core.test.js` 仍 12 項通過。
2. 交接檔優先排序接入 `repo_map` 概要與 `fap_list_files` 樹狀輸出。
   - 檔案：`renderer/src/floating-assistant.js` 的 `_fapListFiles`（depth 分支）與 `repo_map` 的 outline 組裝（搜尋 `registerOptional('repo_map'`，outline 在同一區段）。
   - 接的函式：`FaProjectHandoff.findHandoffDocs`、`excerptDoc`。摘要大小依 `_getGenerationSettings().contextWindowTokens` 比例決定，不寫死。
   - 完成檢查：新增測試（在 `fap_match.test.js` 旁或新檔）驗證 HANDOFF／TODO／HARNESS／CLAUDE／DESIGN-INDEX 在最前面、有摘要。
3. 程式設計領域提示寫明「接手時先讀交接類文件」。
   - 檔案：`renderer/src/floating-assistant.js` 內程式設計領域的提示字串（搜尋 `coding` 領域的 system prompt）。
   - 完成檢查：`node scripts/self-correct/tool_request_wiring.test.js` 仍通過（25 項）。
4. 找不到交接檔時觸發專案索引。
   - 要接的既有東西：`renderer/src/sql/index_core.js`、`renderer/src/explain/code_explain.js`、工具 `repo_map` / `repo_ask` / `repo_sql` / `repo_read_doc` / `repo_wiki`；設計文件 `desktop-app/DESIGN.project-index.md`（§15 索引寫入 `.floating-assistant/index/`，§17.1 第一次寫入要使用者同意）。
   - 不要重寫掃描或快取。第一次寫進專案資料夾要走 §17.1 同意；驗收的獨立使用者資料夾由評估腳本代為同意並在回報註明。
   - 完成檢查：在 `E:\Temp\fa-takeover\` 的無交接檔情境中，確認有同意流程且索引建立。
5. 完整性檢查接上索引與磁碟（A 層）。
   - 接：`indexIntegrity`（核心）＋專案索引既有的過期偵測（先查 `index_core.js`）。
   - 做成 `repo_map` 的 `action:'check'`（或既有索引的指令，選較順的）。接手流程在讀完交接檔或建好索引後自動跑一次。
   - 完成檢查：單元測試（改一個檔、刪一個檔、加一個檔，只補建受影響批次）。
6. 完整性檢查 B 層：程式碼審查＋靜態分析。
   - 沒寫完：`scanRules` 已有規則；加上「交接或待辦文件提到但程式裡不存在的函式或檔案」。
   - 沒用到：目前 `unusedDeclarations` 用文字計數，要改用專案索引既有的符號與引用表（`index_core.js`／`code_explain.js`，先查有沒有），排除規則寫在 `review_rules.json`。
   - 安全性：規則已有；要加 AI 封閉題判斷（是／否／不確定＋一句理由），AI 沒證據不得標「確定」（`reviewReport` 已實作規則）。
   - 專案已有 eslint／ruff／tsc 且已安裝時合併其結果（不安裝全域工具）。
   - 報告存進專案索引，可續、可重看（第二次只審有改動的檔），可單獨叫用（工具名建議 `project_review`）。
   - 完成檢查：範例專案（三類各兩個真問題、一個假陽性）命中與誤報數；`D:\Downloads\js-gpgpu`（唯讀，報告放 `E:\Temp\`）真實審查耗時、條數分佈，並抽 5 條人工核對。
7. 文件與程式出入偵測與處理。
   - 偵測四種：文件說已完成但測試失敗或程式不存在；文件說未做但程式已有；文件提到的檔案、函式、指令已改名或刪除；文件做法與程式不同。
   - 事實性出入（改名、路徑、已完成卻標未完成）：照程式現況修正文件，回報列出行號。意圖衝突：停下，用封閉題問使用者（A 照文件改程式、B 照程式改文件、C 先不動），附兩邊證據，不自己選。
   - 每做完一項待辦，同步更新 HANDOFF／TODO（勾掉、補提交與結果）。「專案現況」摘要加一節「文件與程式的出入」。
   - 依賴：1、2、5。
8. 對帳步驟（reconcile）。
   - 流程：列出待辦 → 找對應程式位置（先查 DESIGN-INDEX.md 與 DESIGN*.md，查不到才用 `repo_map` find／`repo_ask`）→ 判定四種狀態（`classifyTodo`，證據由程式取得）→ 產生對帳表 → 挑下一項動手。
   - 進度口吻（逐步、短句）：「我發現 X 已經做完了（證據）→ 我看一下還有沒有待辦 → 還有這些：…… → 我找這些對應的程式位置：……」。找到設計索引時說「從 DESIGN-INDEX.md 找到 X 對應在 檔案:行號」，沒有時說「沒有 DESIGN-INDEX.md，改用專案索引找」。
   - 對帳結果存進專案索引，改完一項只重對受影響的項目。
   - 依賴：1、6。
9. 設計索引自動建立與驗證。
   - 找不到 `DESIGN-INDEX.md`（含變體）時，說「我找不到 DESIGN-INDEX.md，我試著建立一下」，用專案索引既有的匯出與 wiki（`DESIGN.project-index.md` §7、`repo_wiki`）產生，格式用 `buildDesignIndexMd`，附產生時間與人工未確認標記；交接文件提到的項目優先收錄。
   - 寫檔照 §17.1 同意；不同意就只存在專案索引。之後的程式改動用完整性檢查標出過期條目，只更新那些條目。
   - 驗證：每條用 `validateDesignEntries` 驗檔案與符號。
   - 依賴：4、5。
10. 驗收與量測。
    - 第一情境：用 `E:\Temp\fa-takeover\mathkit-takeover\` 的修正版 `takeover-real-eval.js` 重跑（需要使用者同意的模型設定與 `udata-real`）。期望：工具名稱與順序正確，幾步內讀到交接檔，評分 `grade.js` 的 PASS 為真。
    - 第二情境：刪掉所有交接檔的 mathkit 半成品（另複製一份），並加入 `DESIGN-INDEX.md`（其中一條指向已改名的函式）、一個沒寫完的函式、一個沒用到的匯入。期望：講出「我找不到…我試著建立一下」、找到第 2 項做一半的位置、用到專案索引、索引建立耗時與批數。
    - 每項實機驗收最多跑兩次。真模型跑之前要先取 `E:/Temp/fa-measure.lock`（原子 mkdir），只刪自己的。

## 五、注意事項（接手者要守）

- 文件與程式不一致時，程式碼是現況、文件是意圖與進度。事實性出入照程式改文件；意圖衝突要用封閉題問使用者，不自己選。
- 不推送、不發布；提交前確認工作樹只有本次改動；提交訊息照 CLAUDE.md（`feat:`／`fix:`／`test:` 前綴）。
- 搜尋 `floating-assistant.js` 時限制輸出（它有超長行）：`grep -o -E '.{0,60}關鍵字.{0,60}' ... | head -20`。
- 不要改寫使用者原話；不要把金鑰印進任何文件或回報。
- 測試指令不要跑整套，只跑動到的測試（HARNESS 的規矩）。
- 驗收的 `udata-*` 與 `*.log` 留在 `E:\Temp\fa-takeover\`，不進 git。

## 六、如何驗證本分支目前狀態

```
node renderer/src/tools/project_handoff_core.test.js        # 12
node renderer/src/tools/fap_match.test.js                   # 10
node renderer/src/tools/fap_takeover_wiring.test.js         # 7
node renderer/src/tools/fap_overview_core.test.js           # 9
node renderer/src/tools/fs_root_guard.test.js               # 4
node renderer/src/tools/compact_index.test.js               # 15
node renderer/src/tools/tool_budget_core.test.js            # 10
node renderer/src/tools/tool_args_core.test.js              # 14
node scripts/self-correct/tool_request_wiring.test.js       # 25
cd E:/Temp/fa-takeover && node grading/grade.js E:/Temp/fa-takeover/pristine/mathkit-takeover   # 應為 PASS false（基準半成品）
```

## 七、逐字使用者原話（接手者要用這些原文對照需求，不要改寫）

以下依時間順序，都是 2026-12-04 使用者說的，從領導轉來的訊息「使用者原話」段逐字收集。

1. 「另外是我請ai分析我的資料夾看這專案有什麼，他做了老半天做不完，本來是想要讓他試試看接手現有的專案，然後試著按照需求修改」
2. 「沒有工具嗎?沒有fap列樹狀結構的工具喔?那應該是漏做了」
3. 「建好專案概要  我就能請他接手任務了嗎?例如claude做到一半的」
4. 「加接手驗收」
5. 「例如讓他找HANDOFF*.md, TODO*.md, HARNESS.md」
6. 「如果都找不到，做的就是進行專案掃描，然後分析原始碼，看專案現況」
7. 「跟project_index行為類似吧」
8. 「我記得project-index本身就有寫好這種工具」
9. 「然後我們可以在裡面加上完整性檢查」
10. 「例如"有沒有code沒寫完，有沒有東西宣告沒用到，是不是有安全性沒處理好"」
11. 「我覺得走過一場codereview/static code analysis，就也可以從客觀角度知道哪裡沒弄好」
12. 「如果改code過程中，發現已經跟TODO, HANDOFF有出入呢」
13. 「這時就要 "我發現有地方做完了，我看一下還有沒有待辦，我發現待辦還有這些，我找看看這些程式對應位置"」
14. 「我想要找看看DESIGN-INDEX.md來探索對應程式位置」
15. 「我找不到，我試著建立一下」

## 八、最後狀態

### 進度紀錄（2026-12-04 本輪 worker，Haiku）

- 第一步合併：工作樹 HEAD 已是 `1a48ca0f6`（含 desktop-app），無需另做。
- 子模組：`renderer/src/gpgpu`（js-gpgpu 1.13.0）與 `renderer/src/studio-lib` 未初始化會讓 `embed-code-ui.js` 失敗（缺 `kernel_gen.js`），已用 `git submodule update --init desktop-app/renderer/src/gpgpu`、`…/studio-lib` 依 pin 檢出，不要改 pin。`D:\Downloads\js-gpgpu` 是 1.2.0，不能當來源。
- 第 1 項 完成：提交 `8e89ee2c1`（`embedProjHandoff`，規則表先放進 `FaReviewRules`；核心 12 項通過；內嵌區塊可獨立執行）。
- 第 2 項 完成：提交 `b6da37d8d`（`_handoffOverview`、`_fapDirIo`；`repo_map` status／根目錄 tree 與 `fap_list_files` 附 `handoff`；新測試 `handoff_overview_wiring.test.js` 6 項）。
- 第 3 項 完成：提交 `2d33fc383`（程式設計提示步驟 1 加「接手既有專案先讀交接類文件」；`tool_request_wiring` 改 LF 抽取，26 項）。
- 第 4 項（部分）：提交 `e7afee4b7`（status 找不到交接檔時引導 `build` 掃描，`handoff_found:false`）。實機觸發與同意流程待第 10 項驗收。
- 第 5 項 完成：提交 `c091187c1`（`repo_map` action `check`，接 `indexIntegrity`，只標記不重建；單元層為靜態接線測試，行為待實機）。
- 第 6 項 完成（程式）：`project_review` 工具（`_projectReviewRun`）。收集文字檔、`scanRules`、`unusedDeclarations`（已改一次計數，js-gpgpu 上從 14 秒降到 0.2 秒）、文件對照、封閉題（是／否／不確定）、報告存進 repoMapCache（第二次只審改動的檔）。提交：`485b9c1b7`、`ff4a39cec`。
  - 尚未做：eslint／ruff／tsc 合併（沒有列入這次範圍，專案沒裝就不裝）。
- 第 7 項 完成（程式）：`doc_vs_code`（文件提到但程式沒有、對帳判定對不上）與 `doc_policy`（事實性照程式改文件，意圖衝突用封閉題）。修正動作交給 AI 依 policy 做，程式不自動改文件。
- 第 8 項 完成（程式）：對帳 `_projectReconcile`，四種狀態（`classifyTodo`），證據由程式取得。提交：`5652be945`。
- 第 9 項 部分完成：沒有 DESIGN-INDEX 時，對帳找到的位置產生建議內容（`buildDesignIndexMd`）並用 `validateDesignEntries` 驗證；`save_design_index:true` 經使用者同意（`requestUserForm`，選項「建立」）才寫入專案根目錄，不覆蓋既有檔案。實機還沒跑。
- js-gpgpu 唯讀審查：76 條候選（沒寫完 50、沒用到 8、安全性 18）；人工核對 5 條（真 2、誤報或規則太寬 3）。報告：`E:\Temp\js-gpgpu-review.md`、`E:\Temp\js-gpgpu-review-manual.md`。已知誤報：`RegExp.exec` 被當成 `exec` 子程序；`silent-catch` 過寬；`eval-call` 沒限 JS。
- 情境二資料：`E:\Temp\fa-takeover\scenario2-nohandoff\`（已刪交接檔，加 DESIGN-INDEX 一條指向已改名的 `multiplyNumbers`、未實作的 `pow`、沒用到的 `fs`）；評估檔 `E:\Temp\fa-takeover\takeover-s2-eval.js`（代為同意索引寫入，回報要註明）。
- 實機驗收（真 Electron，獨立資料夾，埠 17931，代為同意索引寫入）：
  - 情境一（有交接檔）：通過（第 1 次）。`grade.js` PASS true；模型第 2 次呼叫就讀 HANDOFF.md，共 15 次工具呼叫，約 161 秒。
  - 情境二（刪交接檔）：未通過（兩次都用完）。第 1 次：模型只呼叫 `project_review`，漏掉索引改名與未用匯入。第 2 次：模型只讀檔，找到 mul 做一半、div 缺失、pow 未實作、索引改名，但沒有呼叫 `repo_map` 或 `project_review`，沒說「找不到交接檔、試著建立」，沒建立索引（約 137 秒）。
  - 因此實機證明的部分：交接檔讀取與修正流程（情境一）。未證明的部分：找不到交接檔時自動觸發專案索引、用索引對帳（情境二）。
  - 修正（已提交）：`project_review` 會驗證既有 DESIGN-INDEX、未用匯入不再被字串誤算為引用、待辦規則補「寫到一半」。
- 待領導決定：情境二的缺口要不要再開一項（例如在 coding 提示裡強制「交接檔找不到就呼叫 repo_map status」，或改成程式強制觸發），目前不再重跑。

## 八之一、原狀態（保留）

- 本文件提交前的程式最後提交：`4c25fcd20`（接手核心）。
- 本文件的提交雜湊：見領導收到的 `HANDOFF READY` 訊息（提交後才知道）。
- 下一個待辦：第 1 項（把核心模組嵌入 app；先處理 `embed-code-ui.js` 缺 `kernel_gen.js` 的問題）。
