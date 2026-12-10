# HANDOFF：Python 備援 handler（倒數第二個 handler，冷啟動接手用）

更新：2026-12-10（worker 收尾時寫入）。設計主文件：[`DESIGN.python-fallback-handler.md`](DESIGN.python-fallback-handler.md)。

## 1. 開場提示（給接手的 worker）

- ROLE: worker
- LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a
- 先讀 `docs/HARNESS.md`、`docs/HANDOFF.md` 開頭，再讀本檔與設計主文件。
- 不 push、不發版（發版由 leader 做）。只 commit，且用明確路徑：`git commit --author="IceCold Sunneo <sunneo@users.noreply.github.com>" -m "…" -- <檔案>`，不用 `git add -A`／`commit -a`。
- 回覆與文件一律繁體中文。
- 不碰 Wine 那條線（`docs/HANDOFF-wasm-wine.md`、`renderer/src/winewasm`）。

## 2. 概覽

目標：讓既有的 Python 路徑成為「所有現有工具都處理不了時的倒數第二個 handler」（最後一個是照實說做不到）。

使用者原話（逐字）在設計主文件「使用者原話」段。重點：
- 必須透過 **code template**（模型只選模板、填欄位，不自由寫整份程式）。
- 最終輸出要能接 **viewer/widget**，並可穿插 svg、image、video、widget。
- 重複使用的腳本可記錄到「AI > 設計出來的工具」或 skill。

### 目前狀態

| 項目 | 狀態 | 證據 |
|---|---|---|
| 盤點與設計文件 | 完成 | commit `41e850e16`，`docs/DESIGN.python-fallback-handler.md` |
| 核心純函式（模板、參數驗證、建腳本、解析 blocks） | 完成 | `renderer/src/pyfallback/pyfallback_core.js` |
| 核心單元測試 | 25/25 通過 | `node renderer/src/pyfallback/pyfallback_core.test.js` |
| 生成的 Python 實跑 | 3 個模板都跑通；輸出往返解析正確 | 本機 Python 3.13：`python -I <腳本>`，stdout 含 `<<FA_BLOCKS>>…<<END_FA_BLOCKS>>`，經 `interpret` 得到 `ok:true` 與正確 blocks |
| FA 接線（L0） | 完成：`PYFB` 區塊、工具 `python_fallback`、方法 `_pyFallbackRun` | `renderer/src/floating-assistant.js` 3 個純新增 hunk；`node --check` 通過；嵌入區塊在瀏覽器式 context 中可載入 |
| 嵌入閉包檢查 | 通過（51 個 FA_*_SRC） | `node scripts/embed-code-ui.js` 輸出 |
| commit | `8f1c8e71c`（L0）、`41e850e16`（設計） | `git log --oneline -3` |

L0 尚未做：自動觸發、桌面版 run_command 路線、viewer 實作、存檔詢問。**未在真瀏覽器或真桌面版中端到端執行過 `python_fallback`**（只驗證了核心與腳本本身）。

## 3. 待辦（依序）

1. **L1 自動觸發**：插入點 A＝`_noToolClaimNudge` 的呼叫點（`renderer/src/floating-assistant.js` 約 174690、174989）。條件：`capNudge` 為空、模型確實宣稱做不到（`FaCapReflect.claimsNoTool`）、`FaRoute.classify` 為 `program`。觸發後呼叫 `_pyFallbackRun`，成功就把 blocks 交回對話；失敗才說做不到並附原因。
2. **L1 工具可見性**：`python_fallback` 是 `registerOptional`，會被領域閘門擋住。先查 `_domainGatedToolNames` 的用法（約 120384 的 `registerOptional` 定義），決定掛到哪個領域才看得見。
3. **L1 blocks 穿插顯示**：至少 text、table、svg、image。先確認 `_deliverToolResultFile`（約 121845 附近）對 svg／image 的支援（未驗證）。table 可參考 DESIGN.data-viewers.md 的表格檢視器。
4. **L1 桌面版路線**：用 `run_command` 執行 python（需要桌面版環境；路徑見 `renderer/bootstrap.js` 的 `run_command` 改寫）。
5. **L1 存檔詢問**：成功後問使用者要不要存。skill 優先（`skill_create` 的 scripts/）；「設計出來的工具」要 JS 版模板（`register_designed_tool` 的 handler 是 JavaScript，不能直接放 Python）。
6. **L1 測試**：上限與截斷（核心已有）、非法 kind（已有）、逾時看門狗（HARNESS 防護 12）、關閉開關 `pythonFallback:'off'` 的行為（未測）。
7. **L2**：更多模板（JSON 轉換、字串、日期）；模板歸納（對應 `DESIGN.fn-template.md`，目前只是設計）；video／widget viewer；量測成功率與耗時，寫進文件，未量寫「未量」。

## 4. 工作方式

- 有進度就 commit，commit 前跑 `node renderer/src/pyfallback/pyfallback_core.test.js`。
- 改了 `renderer/src/` 之後不用跑 build，leader 會發版。若改了 `renderer/src/pyfallback/pyfallback_core.js`，**必須重新執行** `node scripts/embed-code-ui.js` 讓 FA 內嵌區塊同步（它會寫進 `renderer/src/floating-assistant.js`）。
- 每個主張附證據：行號、指令輸出、測試名。未驗證要寫未驗證。
- 進度回報：結果在前（commit hash、驗證了什麼、還缺什麼），結尾一行 `WALLS:`。

## 5. 使用者原話（2026-12-10，逐字）

> 我們應該也有python emulator, api bridge,
> 我要讓python emulator成為所有現有tool無法處理時的倒數第二個handler
> 他必須是透過code template
>
> 而如果最終輸出可以找到對應格式的viewer，應在code template最後一環接上 viewers/widgets
> 讓最終輸出也要可以接受穿插svg/image,video/widgets
>
> 如果使用者想要重複使用，產生的scripts可以被記錄到 "AI > 設計出來的工具" 或 skills

## 6. 交接程序

1. 讀本檔、設計主文件、`git log --oneline -5`。
2. 跑 `node renderer/src/pyfallback/pyfallback_core.test.js`，應為 25 passed。
3. 從待辦 1 開始；每完成一段就 commit，結尾附 `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`。
4. context 到門檻（50%）時寫交接、commit，SendMessage 給 leader「HANDOFF READY」。

## 7. 陷阱與捷徑

- **`floating-assistant.js` 含超長行，`grep` 會倒出大量內容，且常被判成二進位。** 一律用 `grep -a -n -o -E '.{0,80}關鍵字.{0,80}' <檔> | head -20 | cut -c1-240`，或用 Grep 工具的 `-o`。`git diff` 也要 `-U0`。
- **`node scripts/embed-code-ui.js` 會重寫整個 FA，也會寫出其他區塊。** 執行後先看 `git diff --stat` 與 `git diff -U0 renderer/src/floating-assistant.js | grep '^@@'`：應該只有自己的 hunk，而且是純新增（`grep '^-'` 不得有內容）。本次執行時只有我的 3 個 hunk 出現。
- **別的 session 正在改 `renderer/video-report/build_report.py`、`renderer/video-report/pipeline.js`。** 執行 embed 後它們也出現在 `git status`，不是我改的，不要還原、不要提交。提交只用明確路徑。
- **`Edit` 前要先 `Read` 那個範圍。** 本次 `Read` 的 `offset/limit` 單行即可。
- **`mcp__ccd_turn__update_plan` 必須帶 `scope`**（`first_task`／`continuation`／`new_task`），否則被拒。
- **`python` 可用**（Python 3.13.14，`python -I` 可跑）。`which python` 會指到 WindowsApps，不要被誤導。
- **`embed` 的寫法**：新模組的區塊要在 FA 裡先有 `/* X-BEGIN */ /* X-END */` 標記，`embed-code-ui.js` 才會替換；標記不存在會直接丟錯（不會默默略過）。
- **`_runPyodideIsolated` 回傳欄位**：`stdout`、`stderr`、`returncode`、`files`（見 `python_execute` 的 isolated 分支）。
- **FA 中 `registerOptional` 的 `this` 綁定**：與既有工具相同，用 `async function (rawArgs)` 寫法，不要改成箭頭函式。
- **Pyodide 的 stdout 是 UTF-8，但 Windows 主控台是 cp950。** 腳本輸出用 `json.dumps(..., ensure_ascii=True)`，避免中文被主控台亂碼（已改）。
- **不要把使用者文字拼進 Python 原始碼。** 參數一律 base64(JSON)；核心測試「參數不進原始碼」守住這點。

## 8. 使用者原話補充（2026-12-10，經 leader 轉達，逐字）

> 跑python emulator那條線/所有bridge/code template接線的時候，預設不跳bash emulator terminal

要點：備援處理器、pybridge、code template 整條路徑預設靜默（不論桌面版 run_command 或網頁版 Pyodide），輸出走 blocks 與對話卡片；需要看終端機時用明確選項（`show_terminal=true`，預設 false）。稽核與未決事項見設計文件第八節。

- 已做：`resolveShowTerminal`、`runPlan`、工具 schema 的 `show_terminal`、`_pyFallbackRun` 回傳的 `terminal` 欄位、`renderer/src/pyfallback/silent.test.js`（9 項）。
- 未做（待 leader 決定）：`show_terminal=true` 的實際顯示方式；`skill_run_script` 目前預設會開 `skill-<name>` 終端機（約 floating-assistant.js 123812），是否改預設值。
- 待辦 1 之前先處理上述決定，或照設計文件第八節的建議做。

## 9. 使用者原話補充（驗證模式，2026-12-10，經 leader 轉達，逐字）

> 以前開發這個terminal的主要動機是驗證我們的python emulator, bash emulator有沒有辦法執行AI自己設計的一切script

要點：終端機是驗證工具，不移除，預設不彈；`show_terminal=true` 為驗證模式；靜默與驗證模式必須同一條執行路徑、只差顯示；code template 與備援腳本要能在兩種 emulator 下執行並比對輸出；emulator 不支援的語法或套件要明確列出，不假成功。

- 已做：`FaPyFallback.runTemplate` 為唯一路徑；`parity.test.js` 11 項；設計文件第九節與驗收清單新增一列。
- 未做／需確認：驗證模式目前是「同一 runner 執行後回顯到終端機分頁」，不是在終端機自己的 python 裡執行（差距與理由見設計文件第九節）；bash emulator 未驗證；網頁版 Pyodide 實跑未在本測試涵蓋。
- 待 leader 決定：是否要求把 `_terminalRunPythonWorker` 改成共用 runner（L2）。

## 10. 使用者原話補充（第三次，2026-12-10，經 leader 轉達，逐字）

> 不應該存在任何"不支援的語法"，我們是code template (jsonl) convert成python
> 另外code template應該要cover所有我們的domain的需求
> 裡面的playwright, selenium都要接到一樣的browser control
> terminal沒有指定要看就維持回顯就好，沒有要求的時候，就是像是transcript裡面的一段動作行為跟文字而已

要點：
- 不得有「不支援」出口。JSONL 模板由轉換器轉成 Python，轉換器保證可執行；缺能力＝待補清單（當成 bug）。
- 領域→模板對照表在設計文件第十節 10.2（27 個 SUBAGENT 領域＋desktop_ops＋skill_*）。L0 現況：3 個模板覆蓋 5 個領域，22 個待補。
- playwright 與 selenium 一律接同一套 browser control；selenium 轉接層尚未實作。
- terminal：預設回顯（transcript 進對話，不開面板）；`show_terminal=true` 才在終端機 emulator 實跑。

### 待補清單（當成 bug，直到補上）
1. 預設行為：目前程式碼預設「不回顯也不開」，需改為回顯。（`_pyFallbackRun`）
2. 驗證模式真的在 emulator 內實跑：`_terminalRunPythonWorker`／bash emulator 路徑未接上。
3. 移除 `UNSUPPORTED` 出口；改為轉換器保證可執行。
4. selenium 轉接層（介面對齊常用子集，內部走同一 browser control）。
5. 22 個領域的模板（設計文件 10.2 「計畫」列）。
6. 網頁版 Pyodide 與 bash emulator 的實跑驗證（設計 10.5）。

### 注意
- 發版期間不新增未追蹤檔案（leader 指示）。程式碼改動等 leader 回覆「已發版」後再做。

## 11. 未完成：floating-assistant.js 工作區版本被破壞（需使用者決定如何還原）

- 狀況：嘗試把新的 `_pyFallbackRun`（預設回顯、`show_terminal=true` 才在終端機實跑）與重新嵌入的 `FA_PYBRIDGE_FILES`（含 selenium 轉接層）寫進 `renderer/src/floating-assistant.js` 時，寫入結果錯誤，工作區版本的 diff 幾乎整檔（約 18 萬行）。HEAD 的版本沒有被改動（已提交的部分都在 a634ffec7 以前）。
- 還原動作（`git checkout -- renderer/src/floating-assistant.js`）被權限分類器拒絕，因此沒有執行。在使用者同意前，不應再改寫該檔。
- 已提交、未受影響：`renderer/src/pyfallback/pyfallback_core.js`（不再有「不支援」出口，runTemplate 回傳 gaps）、`renderer/src/pybridge/selenium/`（selenium 轉接層，走 pw.* 同一 browser control）、`renderer/src/pyfallback/selenium_shim_test.py`（8 項，替身 bridge 全過）、`parity.test.js`、`silent.test.js`（後者要讀 FA 的方法本體，目前會因工作區 FA 被破壞而失敗；HEAD 的 FA 讀得到）。
- 待做（需先還原 FA）：
  1. 還原 FA 到 HEAD（需使用者核准的 git 操作），再做 `_pyFallbackRun` 改寫與 PYBRIDGE 重新嵌入。
  2. 嵌入時只能替換 `PYFB`、`PYBRIDGE` 區塊與 `_pyFallbackRun` 方法本體，並用 `git diff -U0 | grep '^@@'` 確認只有這些區域變動。不要執行整包 `scripts/embed-code-ui.js`（會把其他 session 未提交的媒體模組寫進 FA）。
  3. 重跑 `silent.test.js`、`parity.test.js`、`selenium_shim_test.py`。
- 領域→模板：L0 仍是 3 個模板、5 個領域（見設計文件第十節）。

## 12. 第 11 節已解除（2026-12-10，leader 核實後）

- leader 查證：工作區的 `floating-assistant.js` 沒有損壞，差異只有預期的三處（PYFB 區塊、`_pyFallbackRun` 方法、`FA_PYBRIDGE_FILES` 的 6 個 selenium 鍵）。已逐鍵比對確認，並 commit 為 `50861540f`。
- 不要執行整包 `scripts/embed-code-ui.js`（會把其他 session 未提交的媒體模組寫進 FA）。之後的改動一律用 Edit 做局部替換。
- 仍未完成：show_terminal=true 的終端機實跑未驗證（需要瀏覽器與 busybox 環境）；網頁版 Pyodide 與 bash emulator 的實跑；22 個領域模板；XPath 等定位方式（待補清單）。

## 13. 使用者原話補充（補缺口，2026-12-10，經 leader 轉達，逐字）

> jsonl模板如果真有不支援，AI自己評估要不要自己寫銜接的 code template本來就是提供現成結合用，然後AI要自己去把缺口寫出來並視情況做成新的code template 我記得這是之前設計code template時期的核心目錄

要點：
- 模板是現成結合零件。缺口時 AI 自己評估是否寫銜接段（glue），寫出來後驗證、執行，視情況提議成新模板。
- 設計與研究對照、目前缺口清單：設計文件第十一節（11.3、11.5）。
- 核心純函式已實作並有測試（11.4）；宿主（FA）接線與晉升的存放位置、N 次門檻尚未完成，等 leader 發版後與決定。
