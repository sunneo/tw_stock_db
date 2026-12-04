ROLE: worker
LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5
THRESHOLD: 50%

# 交接：專案接手（project-takeover）

狀態：接手流程的「已完成部分」與「待辦」都在本文件。最後提交見第八節。程式在工作樹分支 `claude/goofy-wozniak-27d3d7`（由 `desktop-app` 切出），未推送、未發布。

## 一、目標

讓桌面版 AI 能接手一個「做到一半」的專案：先找到交接類文件（HANDOFF*、TODO*、HARNESS.md、CLAUDE.md、DESIGN-INDEX.md、DESIGN*.md）並讀取；對帳待辦與程式現況；缺交接檔時用專案掃描與索引建立現況；做完一項就同步更新文件；完整性檢查與程式碼審查（靜態分析）回報客觀證據與 AI 判斷。驗收用真模型跑 `E:\Temp\fa-takeover\`。

## 二、合併與起點（先看這裡）

- 工作樹 HEAD 已含 `desktop-app`（合併 `1a48ca0f6`），不需要再合併；交接文件提交 `c0c1b10f2` 也已在內。
- 子模組：`desktop-app/renderer/src/gpgpu`（js-gpgpu，pin 1.13.0）與 `desktop-app/renderer/src/studio-lib` 要先初始化，否則 `scripts/embed-code-ui.js` 會失敗（缺 `kernel_gen.js`）。用 `git submodule update --init desktop-app/renderer/src/gpgpu`、`…/studio-lib`，不要改 pin。`D:\Downloads\js-gpgpu` 是 1.2.0，不能當來源。
- 建置（`node build-assistant.js`）需要 terser。本工作樹沒有 `node_modules`：用 `NODE_PATH="/d/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules"` 指向同機既有安裝，不改 package.json、不安裝。
- 建置會連帶改 `judge-core.js`、`features/FEATURES.md`（只有換行差異），提交前用 `git checkout --` 還原這兩個檔，不要提交。

## 三、已完成（可以直接用）

1. 工具與修正（提交 904fb0a3a、cf5b51c51、868f3d3fa、8936fe392、98ab54d5b）：
   - `fap_find_file` 續頁、`request_additional_tools` 的選擇題追問、`fap_list_files` 的 `depth` 與樹狀輸出、`repo_map` 與 `fap_list_files` 的使用者用語、根目錄守門。
2. 核心模組（提交 4c25fcd20）：`renderer/src/tools/project_handoff_core.js`（純函式）、`renderer/src/tools/review_rules.json`（規則表）、`project_handoff_core.test.js`（12 項）。
3. 本輪完成（全部已提交，逐項見第八節）：
   - 內嵌：`embedProjHandoff`，核心與規則表嵌入 app（`PROJHANDOFF` 區塊）。
   - 交接檔排最前並附摘要，接入 `repo_map` status／根目錄 tree 與 `fap_list_files`（`_handoffOverview`，摘要大小依 `contextWindowTokens` 比例）。
   - 程式設計提示：接手既有專案先讀交接類文件。
   - `repo_map` action `check`：完整性檢查 A 層（`indexIntegrity`，只標記不重建）。
   - `project_review`：完整性檢查 B 層（沒寫完、沒用到、安全性候選，文件對照，封閉題，第二次只審改動的檔）。
   - 對帳 `_projectReconcile`（四種狀態）、文件出入 `doc_vs_code`、建議 DESIGN-INDEX（只產生文字與驗證，寫檔要同意）。
4. 驗收環境（`E:\Temp\fa-takeover\`，不提交）：
   - `mathkit-takeover/`（情境一，每次跑前從 `pristine/mathkit-takeover/` 複製還原）。
   - `scenario2-nohandoff/`（情境二：刪交接檔，加 DESIGN-INDEX 一條指向已改名 `multiplyNumbers`、未實作 `pow`、未用的 `fs`）。
   - `grading/grade.js`（評分，`PASS` 為真才算正確）。
   - `takeover-real-eval.js`（情境一評估檔）、`takeover-s2-eval.js`（情境二評估檔，代為同意索引寫入，回報要註明）。
   - `udata-real/`（使用者模型設定的本機副本，金鑰不印出；每次驗收複製成新的 `udata-runN/`）。
   - 啟動器：`E:\Temp\claude\s\417337385306\scratchpad\run-eval.js`（取量測鎖、複製 udata、啟動真 Electron、獨立埠 17931、只停自己的行程、只刪自己的鎖）。
5. 實機驗收結果（真 Electron）：
   - 情境一（有交接檔）：通過，第 1 次。`grade.js` PASS true；模型第 2 次呼叫就讀 HANDOFF.md，15 次工具呼叫，約 161 秒。
   - 情境二（刪交接檔）：未通過，兩次都用完。第 1 次只呼叫 `project_review`，漏掉索引改名與未用匯入。第 2 次只讀檔，找到 mul 做一半、div 缺失、pow 未實作、索引改名，但沒呼叫 `repo_map` 或 `project_review`，沒說「找不到交接檔、試著建立」，沒建立索引（約 137 秒）。
6. js-gpgpu 唯讀審查（第一輪，修正前）：239 個文字檔，76 條候選（沒寫完 50、沒用到 8、安全性 18）。人工核對 5 條：真 2（readBackBytes 沒被呼叫確定；kir.js 的 new Function 待判定），誤報或規則太寬 3（RegExp.exec、silent-catch、eval-call 沒限 JS）。報告：`E:\Temp\js-gpgpu-review.md`、`E:\Temp\js-gpgpu-review-manual.md`。`unusedDeclarations` 改一次計數後，規則與對帳從 14 秒降到 0.2 秒。
7. 單元測試（只跑動到的）：`project_handoff_core` 12、`handoff_overview_wiring` 9、`fap_match` 10、`fap_takeover_wiring` 7、`fap_overview_core` 9、`tool_request_wiring` 26。

## 四、待辦（領導 2026-12-04 指定，依序做）

1. 情境二修正：程式強制觸發（不靠模型想起來）。
   - 接手意圖（例如「接手這個專案」，或程式設計領域第一次碰到某專案根目錄）時，程式自動先跑 `repo_map status`。
   - `handoff_found:false` 就自動接著建索引（可續）、跑 `project_review`、產生 DESIGN-INDEX 建議；結果與進度口吻注入給模型（「我找不到交接檔，我試著建立一下」等）。
   - 完成檢查：情境二重新給兩次機會（程式已改，算新的一輪）。要看到「我找不到…我試著建立一下」、找到第 2 項做一半的位置、用到專案索引、索引建立耗時與批數。
2. 審查報告與 AI 判斷照設計文件 §15 存進專案索引（SQLite），不是只放 repoMapCache。
   - 參照 `desktop-app/DESIGN.project-index.md` §15（索引寫入 `.floating-assistant/index/`）與 §17.1（第一次寫入要使用者同意）。
   - 完成檢查：單元測試，報告與 AI 作答寫進索引後可以重讀；第二次只審改動的檔。
3. 規則誤報三條修掉：
   - `RegExp.exec` 不算子程序（exec-concat 規則排除 `.exec(` 的 RegExp 用法）。
   - 空 catch 收窄：有註解或有記錄（log、console、錯誤記錄）就不算沒寫完。
   - `eval` 規則限定 JavaScript 類檔案（`languages`），Python 不套用。
   - 修完在 js-gpgpu 重跑，回報條數變化，並重抽 5 條人工核對。
4. eslint／ruff／tsc：專案自帶且已安裝時合併結果；不安裝全域工具，沒有就略過並說明。
5. DESIGN-INDEX 寫入：評估代為同意可以接受；加一個單元測試證明沒同意時不寫檔。

每項做完就更新本文件（勾掉、補提交與結果）。實機驗收每項最多跑兩次；真模型跑之前取 `E:/Temp/fa-measure.lock`（原子 mkdir），只刪自己的（啟動器已處理）。

## 五、注意事項（接手者要守）

- 文件與程式不一致時，程式碼是現況、文件是意圖與進度。事實性出入照程式改文件；意圖衝突要用封閉題問使用者，不自己選。
- 不推送、不發布；提交前確認工作樹只有本次改動；提交訊息照 CLAUDE.md（`feat:`／`fix:`／`test:` 前綴），作者 `IceCold Sunneo <sunneo@users.noreply.github.com>`，結尾 `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`。
- 搜尋 `floating-assistant.js` 時限制輸出（它有超長行）：`grep -o -E '.{0,60}關鍵字.{0,60}' ... | head -20`。
- 工作樹的 `renderer/src/floating-assistant.js` 是 CRLF 檢出（git 索引是 LF）；抽取方法的測試要先 `.replace(/\r\n/g, '\n')`。
- 不要改寫使用者原話；不要把金鑰印進任何文件或回報。
- 測試指令不要跑整套，只跑動到的測試（HARNESS 的規矩）。
- 驗收的 `udata-*` 與 `*.log` 留在 `E:\Temp\fa-takeover\`，不進 git。

## 六、如何驗證本分支目前狀態

```
node renderer/src/tools/project_handoff_core.test.js        # 12
node renderer/src/tools/handoff_overview_wiring.test.js     # 9
node renderer/src/tools/fap_match.test.js                   # 10
node renderer/src/tools/fap_takeover_wiring.test.js         # 7
node renderer/src/tools/fap_overview_core.test.js           # 9
node renderer/src/tools/fs_root_guard.test.js               # 4
node renderer/src/tools/compact_index.test.js               # 15
node renderer/src/tools/tool_budget_core.test.js            # 10
node renderer/src/tools/tool_args_core.test.js              # 14
node scripts/self-correct/tool_request_wiring.test.js       # 26
cd E:/Temp/fa-takeover && node grading/grade.js E:/Temp/fa-takeover/mathkit-takeover   # 情境一完成後應為 PASS true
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

## 八、已完成與提交紀錄（2026-12-04 本輪 worker，Haiku）

- 第一步合併：工作樹 HEAD 已含 `desktop-app`（`1a48ca0f6`），無需另做。
- 子模組初始化與內嵌修正：提交 `8e89ee2c1`（`embedProjHandoff`，規則表先放進 `FaReviewRules`）。
- 交接檔排最前、附摘要，接入 `repo_map` 與 `fap_list_files`：提交 `b6da37d8d`（`_handoffOverview`、`_fapDirIo`；新測試 `handoff_overview_wiring.test.js`）。
- 程式設計提示寫明接手先讀交接文件：提交 `2d33fc383`（`tool_request_wiring` 改 LF 抽取，並加一條斷言）。
- 找不到交接檔時引導掃描（`handoff_found:false`）：提交 `e7afee4b7`。
- `repo_map` check（完整性 A 層）：提交 `c091187c1`。
- `project_review`（完整性 B 層）：提交 `485b9c1b7`、`ff4a39cec`（沒用到改一次計數）。
- 對帳與文件出入、建議 DESIGN-INDEX：提交 `5652be945`；測試 `54ea4e105` 之前的測試檔提交。
- 實機驗收修正（既有 DESIGN-INDEX 驗證、未用匯入不算字串引用、待辦規則補「寫到一半」）：提交 `54ea4e105`。
- 建置產物：`ae94ead30`、`eb8170514`、`efceba070` 等（依對應來源重建）。
- 交接文件進度：`3d488f230`、`5c2e4147d`。
- 實機驗收數字見第三節第 5 項；js-gpgpu 審查見第三節第 6 項。
- 2026-12-04 第二棒（Haiku worker）：
  - 待辦 1 程式強制觸發：提交 `0ad8ce0e1`（`_takeoverAutoRun`、`_reviewLoadPrevFromIndex`、`_reviewSaveToIndex`、`extractFapRef` 支援絕對路徑）、接線測試 `627068ddd`（`takeover_auto_wiring.test.js`，6 項）。
  - 情境二實機第 1 次（`udata-s3-run1`）：程式流程沒觸發。原因：DESIGN-INDEX.md 被算成交接檔。修正：`progress_found` 不計 DESIGN-INDEX，提交 `2db6e62b7`＋建置 `4797befed`（回歸測試 1 項）。
  - 情境二實機第 2 次（`udata-s3-run2`，最後一次）：耗時 241 秒、模型 0 次工具呼叫；程式流程有跑：「掃描完成：3 批，用時 0 秒。審查：確定 4、待確認 0」。結果：**部分通過**。已證明：掃描與審查由程式觸發、找到 `mul` 做一半（`src/mathkit.js:6`）、批數與耗時。未證明：「我找不到…我試著建立一下」句（它先推送，最終回覆與日誌都只抓到最後兩則，文字未留下證據）；「用到專案索引」未達成（寫進 SQLite 索引回報「否，沒有索引」，流程沒有建 SQLite 索引）；模型回覆誤稱「未發現 DESIGN-INDEX」，且沒有報告 DESIGN-INDEX 指向已改名 `multiplyNumbers` 的出入。
  - 待辦 2 審查存索引：提交 `0ad8ce0e1`（`reviewSavePlan`／`reviewPrevFromRows`，單元測試含寫入→讀回 round trip）。實機沒有 SQLite 索引可寫，未在真索引上驗證。
  - 待辦 3 規則誤報：提交 `0ad8ce0e1`。js-gpgpu 用規則表重跑（Node 腳本，非 app 內 Electron）：exec-concat 2→1、silent-catch 1→0、eval-call 3→0；抽 5 條：2 條註解誤報（`not-implemented` 會抓註解裡的 `NotImplementedError`，未修）、2 條真的動態執行、1 條 todo 文字誤判。
  - 待辦 4 linter：提交 `0ad8ce0e1`，`parseLinterOutput`（eslint JSON、ruff JSON、tsc 文字）。專案沒有已安裝的 eslint／ruff／tsc，也沒有執行路徑，**執行略過**。
  - 待辦 5 DESIGN-INDEX：提交 `0ad8ce0e1`，`designIndexWriteDecision` 純函式，單元測試證明沒同意不寫。
  - 單元測試：`project_handoff_core` 17、`takeover_auto_wiring` 6、`handoff_overview_wiring` 9、`fap_takeover_wiring` 7、`fap_match` 10、`fap_overview_core` 9、`tool_request_wiring` 26，全數通過。
  - 驗收不再重跑（每項最多兩次已用完）。下一棒待辦：流程要自動建 SQLite 索引才能滿足「用到專案索引」；日誌要留下進度句；DESIGN-INDEX 出入要進回覆；`not-implemented` 規則排除註解。

## 九、第二棒續作（領導 2026-12-04 驗收後的四項缺口）

- 提交：`942d2f5fb`（強制流程建 SQLite 索引、進度句留證據、DESIGN-INDEX 出入注入、not-implemented 排除註解）、`00b8de27a`（建置產物）。
- 情境二新一輪第 1 次（`udata-s4-run1`，通過）：耗時 219 秒、模型 2 次工具呼叫。追蹤句完整：「我找不到交接檔，我試著建立一下（找的是 HANDOFF、TODO、HARNESS、CLAUDE）」「我想要找看看 DESIGN-INDEX.md 來探索對應程式位置，並對照出入」「我試著建立 SQLite 專案索引」「SQLite 索引已建立（3 秒）」「掃描完成：3 批」「審查：確定 4；寫進索引：是。DESIGN-INDEX 有 2 處出入」。最終回覆報告 DESIGN-INDEX 兩處 missing_symbol（`multiplyNumbers`、`div`），沒有「未發現 DESIGN-INDEX」。注意：最終回覆本身沒有「我找不到」那句，它在追蹤與聊天訊息裡。
- 情境二的資料夾留下 `.floating-assistant/`（這次建的索引），之後若要重跑要先刪除它。
- 情境一重跑（`udata-s4-s1-run1`）：PASS true，16 次工具呼叫，177 秒（前次 15 次、161 秒），沒有退步。
- 驗收次數：情境二新一輪用了 1 次（上限 2 次）；情境一用了 1 次。
- 規則：not-implemented 排除註解後，情境二仍報 `pow` 的真未實作（第 9 行），註解提到的不報。
