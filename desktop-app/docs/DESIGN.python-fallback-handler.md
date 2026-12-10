# 設計：Python 備援 handler（倒數第二個 handler，code template 版）

- 狀態：**設計＋L0 骨架**（2026-12-10）。L0 只做貫通路徑，未接上自動觸發；見第七節。
- 使用者原話（2026-12-10，逐字）：
  > 我們應該也有python emulator, api bridge,
  > 我要讓python emulator成為所有現有tool無法處理時的倒數第二個handler
  > 他必須是透過code template
  >
  > 而如果最終輸出可以找到對應格式的viewer，應在code template最後一環接上 viewers/widgets
  > 讓最終輸出也要可以接受穿插svg/image,video/widgets
  >
  > 如果使用者想要重複使用，產生的scripts可以被記錄到 "AI > 設計出來的工具" 或 skills
- 「最後一個 handler」＝照實說做不到（不編造）。本文件只負責倒數第二個。
- 行號指向 `renderer/src/floating-assistant.js`（以下簡稱 FA）。FA 含超長行，查詢一律用 `grep -a -o -E '.{0,N}關鍵字.{0,N}'`。

## 一、盤點（每一條附行號，Grep 查證）

### 1. 「工具都處理不了」時現在怎麼走

| 階段 | 位置 | 現況 |
|---|---|---|
| 找不到工具名稱 | FA 19597 附近 | 工具名不存在 → 回傳「沒有名為 X 的工具。可用工具：…」給模型 |
| 工具路由（領域） | FA 7370 `routeTurn`、7387 `routeDomains`；`delegate_to_subagent` 多處 | 依領域委派；工具分散在各領域，最上層看不到全部 |
| 缺口統計 | FA 165072 `_unitCatalogDiscover`（plan.reflect → 47749 附近 `FaCapReflect` 的反思） | 沒對上的需求列為 `unresolved`（43699）；剩下的 `left` 在 165101 標上 `FaRoute.classify` 的 kind |
| 路線規劃（已存在） | FA 44589–44745 `FaRoute`（ROUTE-BEGIN）：`classify / plan / gate`；對外工具 `plan_route`（122317）呼叫 `_routePlan`（167100） | kind＝external_action／model／program／design。**program 路線已有「寫程式」並列出語言（`pickLanguages`）**，但只做規劃，不執行 |
| 「我沒有這個工具」反思 | FA 162308 `_noToolClaimNudge`；呼叫點 174690、174989（最終回覆前）；`FaCapReflect`（CAPR，約 47749） | 模型說沒有工具時，先搜尋所有領域；真的都沒有才放行「沒有」，並說明查過哪些 |
| 「做不到」的最終回覆 | 由 `_noToolClaimNudge` 放行後輸出 | 這就是最後一個 handler（照實說） |

**候選插入點**
- **A（建議）：`_noToolClaimNudge` 的呼叫點（174690、174989）**。位置正好是「所有工具、所有領域、反思都查過、模型仍要說做不到」之後、最終回覆之前，即倒數第二的位置。條件：`capNudge` 為空，且模型確實宣稱做不到（`FaCapReflect.claimsNoTool`）。
- **B：`plan_route` 的 program 路線（FA 約 44709、`_routePlan` 167100）**。只在「規劃」層把 program 路線的執行步驟接到備援；取捨是能早一點執行，但會搶走未來 `FaRoute` 其他 kind 的路，且目前 plan 只是建議、不一定會被執行。
- 取捨：選 A 可以確定「前面全部失敗」才觸發，避免誤觸；B 可以讓使用者在計畫中看到，但不保證執行。L1 採用 A，B 只當作計畫說明的文字。

### 2. Python 執行路徑與套件

| 路徑 | 位置 | 說明 | 限制 |
|---|---|---|---|
| 網頁版 Pyodide：`python_execute` | FA 123317（工具註冊）；`isolated:true` 走 `_runPyodideIsolated`（156351，獨立 Worker，回傳 `stdout / stderr / returncode / files`） | CPython 編譯成 wasm，標準函式庫齊全；額外套件用 `micropip.install` | 沒有轉接層（無 subprocess、無網路、無檔案存取點）；套件需為純 Python 或 Pyodide 內建 |
| 桌面版：`run_command` 執行 python | 工具描述見 FA 約 361–415（desktop_ops 領域）；啟動改寫在 `renderer/bootstrap.js` | 真的 Python 行程 | 需桌面版；L0 未接 |
| pybridge（技能包 Python 轉接） | `renderer/src/pybridge/fa_bridge.py`（`call`、`tool(name,**args)`、`domain(key,task)`）；`fa_run.py` 啟動器；DESIGN.python-api-bridge.md | 只在執行技能包期間把 playwright 等 API 接到助理自己的工具（`_pyBridgeEnabled`，FA 131960，設定 `pythonApiBridge`） | 只轉接 playwright 子集、GPU 墊片；不是通用 handler |
| 模擬器（GUI） | DESIGN.TODO.python-emulator-no-limits.md（2026-11-19） | 圖片、畫布、節點等上限已放寬；**自帶 IndexedDB 交換空間尚未做** | 這是 GUI 模擬，不是一般計算路徑 |

結論：**網頁版 `python_execute(isolated:true)` 是最適合 L0 的執行點**（不碰桌面、可以直接拿 stdout）。桌面版 run_command 留給 L1。

### 3. 輸出：viewer／widget／卡片

- 資料檢視器：DESIGN.data-viewers.md（JSON／YAML／TOML／CSV／XLSX／SQLite，嵌在對話裡）。
- 互動卡片：DESIGN.interactive-cards.md（表單、wizard；卡片不是 user 訊息）。
- `render_interactive_viewer`（FA 1444、1671）只吃**純宣告式 YAML**，不接受可執行 JavaScript——所以不能拿它當任意 widget 的出口。
- 工具結果的檔案交付：`_deliverToolResultFile`（FA 121845 附近，多處呼叫）。L0 未逐段確認其對 svg／image 的支援，**標記為未驗證**。
- 混合內容：DESIGN.mixed-content.md 負責「辨識」與高亮，不負責輸出穿插。
- 結論：**現在沒有統一的「blocks 清單」輸出契約**；每種 viewer 是各自的入口。這正是本設計要補的最後一環。

### 4. 「設計出來的工具」與技能包

- `register_designed_tool`：FA 122326 註冊；實作 `_designedRegister`（162359）；同步到工具表 `_syncDesignedTools`（162339，呼叫點 119187）。參數：`name`（英數底線）、`description`、`parameters`（JSON Schema）、`handler`（JavaScript 本體，參數在 `args`）。
- UI 位置：Advance Settings「設計出來的工具」（FA 約 117996 的領域 label「設計出來的工具（runtime…）」）。
- 技能包：`skill_create`（121416）、`skill_list`（121428）、`skill_read`（121493）、`skill_compile`（122345）；`_skillCreate`；DESIGN.skill-recipes.md。
- **注意**：`register_designed_tool` 的 handler 是 JavaScript，不是 Python。要存 Python 腳本，只能走 skill（`skill_create` 的 scripts/ 檔案），或另外加一種「Python 腳本型」設計工具（L2 才決定）。

### 5. code template／食譜是否可重用

- `renderer/src/recipe/`（recipe_core、plan_core、skill_compile_core）：技能→食譜，CoLU 的「選擇題＋程式填欄位」。**可重用：「模型只選模板、填欄位」的做法**。
- `renderer/src/catalog/`（catalog_core、discover_core、extract_py.py）：工具目錄與搜尋。
- `DESIGN.fn-template.md`「意圖→函式範本庫」：**設計，尚未實作**。它的想法（範本＋意圖對照）正是本設計需要的；本設計先做它的一個小子集，不另外發明。
- `renderer/src/yamlkind/`：YAML 種類判斷，與本需求無直接關係。

## 二、設計

### (a) 觸發條件
- 進入備援：候選插入點 A 已確認「沒有任何現有工具能做、反思也查過、模型仍要說做不到」，且需求屬於 `FaRoute.classify` 的 `program` kind（計算、轉換、解析、畫圖、表格整理）。
- 排除：`external_action`（寄信、付款，有副作用，不交給 Python）；`design`（大系統，走 UML design）；純提問（可直接回答，不需程式）。
- 開關：`advancedSettings.pythonFallback`，預設 **開**（`'on'`，未設定時也視為開；`'off'` 關閉）。預設值由使用者決定，此處只是提供開關。

### (b) code template 結構
- 模型只做封閉式選擇：`template`（從固定清單選一個）與 `params`（依 schema 填欄位）。**不自由寫整份程式**。
- 每個模板分四段，順序固定：
  1. **準備資料**（prepare）：解析輸入（csv、列表）。
  2. **計算／處理**（compute）。
  3. **輸出整形**（shape）：把結果變成 blocks，限制大小。
  4. **viewer 接線**（emit）：`emit(kind, …)`，只允許固定的 kind。
- 參數以 base64 的 JSON 傳入腳本（`json.loads(base64…)`），**不把使用者文字直接拼進 Python 原始碼**，避免注入。
- L0 模板：
  - `table_from_data`：csv 文字 → 排序 → `table` block。
  - `svg_chart`：labels／values → 長條圖 SVG（純 Python 字串，不依賴 matplotlib）→ `svg` block。
  - `text_calc`：算式（AST 白名單：只允許數字與 + − × ÷ ** % //）→ `text` block。
- L1 再加：JSON 轉換、字串處理、日期計算、Pyodide 可用的純 Python 套件（micropip，先問使用者）。

### (c) 輸出契約（blocks）
- 腳本 stdout 以標記包起來：`<<FA_BLOCKS>>[…JSON…]<<END_FA_BLOCKS>>`。
- 合法 kind：`text`、`table`（columns、rows）、`svg`（svg 字串）、`image`（src 須為 `data:image/`）、`video`（src 須為 `data:video/` 或 https）、`chart`（L1）、`widget`（kind＋payload，L1）。
- 上限（擋失控）：blocks ≤ 50；text ≤ 20000 字元；svg ≤ 500000 字元；table ≤ 500 列、50 欄。超過就截斷並加 warning。
- 主程式依 kind 找 viewer，**依序穿插**顯示；找不到 viewer 的 kind 退回 text 或檔案卡片。
- viewer 對照（L0 只定義，L1 接上）：text→文字；table→表格檢視器；svg→內嵌 SVG；image→內嵌圖；video→內嵌影片；widget→widget 註冊表。

### (d) 安全
- 沙箱：網頁版走 Pyodide Worker（`isolated:true`，無轉接層、無網路、無檔案存取點）。
- 逾時：沿用 `_runPyodideIsolated` 的既有行為；L1 再加絕對看門狗（對應 HARNESS 防護 12）。
- 不碰密碼與金鑰：模板參數與 stdout 都不得含 API key；handler 不讀設定裡的金鑰。
- 網路與檔案：L0 不開放；需要時走 pybridge（L1），由主程式代為執行，每次都經過既有工具。
- 腳本內容由模板固定產生，模型不能改模板本體。

### (e) 儲存（重複使用）
- 成功執行後，回傳 `ask_save: true` 與參數化後的腳本（模板 id＋params，不含一次性資料）。
- 問使用者：要存成「設計出來的工具」或 skill？
  - 「設計出來的工具」：handler 是 JavaScript，所以 L1 要做一個 **JS 版模板** 才能登記（或由 `register_designed_tool` 登記一個呼叫 `python_fallback` 的薄包裝）。
  - skill：用 `skill_create`，把參數化的 Python 放進 `scripts/`。
- 未經使用者同意不存。

### (f) 驗收清單

| 級別 | 內容 | 驗收方式 |
|---|---|---|
| **L0 骨架** | 純函式模組＋3 個模板＋blocks 解析＋工具 `python_fallback` 手動呼叫（不自動觸發） | `node renderer/src/pyfallback/pyfallback_core.test.js` 全綠；生成的 Python 用本機 python 執行、輸出標記正確；`node --check` 通過 |
| **L1 正確** | 自動觸發（插入點 A）；blocks 穿插顯示（text／table／svg／image）；桌面版 run_command 路線；錯誤與逾時的誠實回報；存檔詢問；上限與截斷的測試 | 真的在桌面版輸入三類需求（計算、表格、畫圖），各跑通一次；失敗時說做不到並附原因；單元測試覆蓋上限與非法 kind |
| **L1 驗證模式一致性**（2026-12-10 補充） | 同一份模板腳本，靜默與 `show_terminal=true` 都走 `FaPyFallback.runTemplate` 唯一路徑，結果物件完全相同；驗證模式只多一次 transcript 顯示到終端機分頁。emulator 不支援的 import（subprocess、socket、numpy 未載入…）明確列出、不執行、不假成功。 | `node renderer/src/pyfallback/parity.test.js`（11 項；替身 runner 為本機 `python -I`，網頁版 Pyodide 實跑須另行驗證）；`silent.test.js`（10 項） |
| **L2 效率** | 更多模板；模板自動歸納（從成功案例長出新模板，對應 DESIGN.fn-template.md）；video／widget 的實際 viewer；Python 腳本型「設計出來的工具」 | 以真實任務的成功率與耗時量測，寫進文件；未量測寫「未量」 |

## 三、L0 實作範圍（本次）
- `renderer/src/pyfallback/pyfallback_core.js`：UMD 純函式（模板、參數驗證、建立腳本、解析 blocks）。
- `renderer/src/pyfallback/pyfallback_core.test.js`：node 直接跑。
- FA：嵌入 `PYFB-BEGIN／PYFB-END`（`const FaPyFallback`，寫法同 `FaRoute`）；註冊工具 `python_fallback`（緊鄰 `python_execute` 之前）；宿主方法 `_pyFallbackRun`（緊鄰 `_pyBridgeEnabled`）。接線處都有註解。
- 不做：自動觸發、桌面版路線、viewer 實作、存檔流程。

## 四、既有可重用的零件（不重寫）
- `FaRoute.classify`（分類 kind）。
- `_runPyodideIsolated`（隔離執行）。
- `register_designed_tool`、`skill_create`（存檔去處）。
- `FaCapReflect`（反思）與 `_noToolClaimNudge`（插入點）。
- DESIGN.fn-template.md 的範本概念。

## 五、已知缺口與待查
- `_deliverToolResultFile` 對 svg／image 的支援：未驗證（L1 前要查）。
- `python_fallback` 是 `registerOptional`，會被「領域閘門」擋住；它應掛在哪個領域才會被看見，L0 未確定（L1 要查 `_domainGatedToolNames` 的用法）。
- 桌面版 python 路徑未接（L1）。
- 沒有真實模型在這台機器上量過成功率。

## 六、交接
- 交接文件：`docs/HANDOFF-python-fallback.md`。
- 建置：`scripts/embed-code-ui.js` 以 `/* X-BEGIN */ … /* X-END */` 標記嵌入；改模組後執行 `node scripts/embed-code-ui.js`，再 `node build-assistant.js`（由 leader 發版）。

## 七、L0 之後的待辦（依序）
1. L1：自動觸發（插入點 A），加上執行與回報。
2. L1：blocks 穿插顯示（至少 text、table、svg、image）。
3. L1：桌面版 run_command 路線。
4. L1：存檔詢問（skill 優先，JS 版模板之後再說）。
5. L2：量測、模板擴充、video／widget viewer。

## 八、靜默執行：預設不開 bash 模擬終端機（2026-12-10 使用者要求）

使用者原話（經 leader 轉達，逐字）：「跑python emulator那條線/所有bridge/code template接線的時候，預設不跳bash emulator terminal」

### 要求
備援處理器、pybridge、code template 這整條路徑，**預設不彈出 bash 模擬終端機視窗或分頁**（不論桌面版 run_command 或網頁版 Pyodide）。用靜默／背景執行，輸出走 blocks 與對話卡片。需要看終端機時才用明確選項開啟，預設 `show_terminal=false`。

### 稽核：哪些路徑會開終端機（Grep 查證）

| 路徑 | 位置（floating-assistant.js） | 會不會開 bash 模擬終端機 | 處理 |
|---|---|---|---|
| `python_fallback`（備援，L0） | 工具註冊約 123589；`_pyFallbackRun` 約 132246 | **不會**：只呼叫 `_runPyodideIsolated`（獨立 Worker，沒有 UI）；方法本體不含任何 `_createTerminalForAI`／`_runTerminalCommand` | 已靜默；`show_terminal` 預設 false，靜態測試守住（`silent.test.js`） |
| `python_execute`（網頁版 Pyodide） | 約 123317 起 | **不會**：`isolated:true` 走 Worker；非 isolated 走主執行緒 Pyodide，兩者都不建立終端機分頁 | 不改（既有路徑，無 terminal UI） |
| `run_command`（桌面版真 shell） | `renderer/bootstrap.js` 約 817–870，呼叫 `window.desktopAPI.exec.run` | **不會**：主行程以 `spawn/execFile` 且 `windowsHide:true`（`main-ext.js` 459、492；`main.js` 1084、1278），輸出由程式收回，沒有終端機面板 | 不改。pybridge 的改寫（`fa._pyBridgeWrap`）也只改指令，不開終端機 |
| `terminal_create` 工具 | 約 124536；呼叫 `_createTerminalForAI`（148951） | **會**：推一張可見的終端機卡片到對話並掛載 WASM bash session（使用者看得到） | 這是 AI 明確要求建終端機的工具，語意本來就是開終端機；不改 |
| `skill_run_script`（技能包腳本，pybridge 路徑之一） | 約 123812–123830：`_createTerminalForAI({name:'skill-'+safe})`，再 `_runTerminalCommand(session,'python3 …')` | **會**：每次執行都建立可見的 `skill-<name>` 終端機並在 bash WASM 裡跑 `python3` 啟動檔 | **未改，列為 L1 待決定**（見下） |
| 終端機面板（`/run-terminal`） | `_terminal*` 系列（例如 `_terminalRunPythonWorker` 約 118753） | 使用者自己開的終端機；在裡面跑 python 當然顯示在終端機 | 不屬於這條路徑 |

參考 `docs/HANDOFF.run-terminal-python.md`：終端機內的 python 路徑（Pyodide、`fa_swap` 注入）仍是終端機裡的執行；備援與 pybridge 不走那條。

### 已做（L0）
- `resolveShowTerminal(a)`：只有布林 `true` 才要求開終端機；字串 `"true"`、數字 `1` 一律視為 false（不猜）。
- `runPlan(a)`：回傳 `{path:'pyodide_worker', showTerminal, opensTerminal:false}`；`opensTerminal` 目前恆為 false。
- 工具 schema 新增 `show_terminal`（boolean，選填，預設 false）。
- `_pyFallbackRun` 每個回傳值都附 `terminal:{requested, opened:false, note}`，誠實標示「沒有開」。
- 測試：`renderer/src/pyfallback/silent.test.js`（9 項：核心預設與嚴格布林；靜態檢查註冊區塊與方法本體不含 `_createTerminalForAI`、`_runTerminalCommand`、`_ensureBashWasmLoaded`、`_resolveTerminalSession`、`_getMountedTerminalSessions`、`_ensureTerminalFsStore`、`terminal_create`）。

### 未做（需要決定）
1. **`show_terminal=true` 的實作**：L0 只標示「未實作」，結果仍以 blocks 回傳。要真的顯示，L1 需要在可見的終端機分頁裡跑同一個腳本（或顯示輸出卡片）。這是實作選擇，請 leader 確認要哪一種。
2. **`skill_run_script` 預設會開終端機**（約 123812）。它是既有行為，改預設值會改變使用者已經習慣的技能包執行方式，依 HARNESS 防護 5 不擅自改。建議 L1 做法：加 `show_terminal` 參數（預設 false），預設改走 Worker 靜默執行（沿用 `_runPyodideIsolated` 或 pybridge 的 rpc），`true` 才走現有終端機路徑。**請 leader 決定是否改預設。**
3. 桌面版 `run_command` 的 pybridge 路徑（`_pyBridgeServe`）已確認不開終端機，但沒有端到端執行過。

## 九、驗證模式（2026-12-10 補充，覆寫第八節的「show_terminal 未實作」說明）

使用者補充背景（經 leader 轉達，逐字）：「以前開發這個terminal的主要動機是驗證我們的python emulator, bash emulator有沒有辦法執行AI自己設計的一切script」

### 定位
- 終端機是**驗證工具，不移除**。預設靜默；`show_terminal=true`（驗證模式）時，同一份腳本的執行過程與輸出可見地留在終端機分頁，方便檢查 emulator 能否跑 AI 自己設計的 script。
- **靜默與驗證模式必須是同一條執行路徑**，只差顯示。不做兩套實作。

### 實作（目前）
- 唯一執行路徑：`FaPyFallback.runTemplate(id, params, {runner, visible, sink})`。
  - 先組腳本、再過支援性檢查（`supportReport`），不支援的 import 直接回 `ok:false` 並列出模組與理由，**不執行**。
  - 再呼叫 `runner(script)`（宿主傳入 `_runPyodideIsolated`，網頁版 Pyodide 隔離 Worker）。
  - `interpret` 產生結果物件。結果與 `visible` 無關。
  - 只有 `visible` 為真時，才把 `transcript(…)` 交給 `sink`。
- 宿主 `_pyFallbackRun` 的 `sink` 呼叫 `_pyFallbackShow`，建立終端機分頁並寫入 transcript；回傳的 `terminal.opened` 只在真的寫入後才為 true。

### 與使用者要求的差距（需 leader 確認）
- 使用者要求的是「**在 python emulator 的 terminal 裡可見地執行**」。目前驗證模式是**執行一次（同一 runner），再把 transcript 回顯到終端機分頁**，不是在終端機自己的 python 裡跑。原因：終端機內既有的 python 路徑 `_terminalRunPythonWorker`（約 floating-assistant.js 154315）自成一套 Worker 與 GUI／檔案系統處理，與 `_runPyodideIsolated` 不同；強行讓兩者共用需要重構它，風險高，本次未做。
- 真正「在終端機 python 裡執行」的版本，需要把 `_terminalRunPythonWorker` 改成接受同一個 runner 與 output 回呼（L2 項目）。
- **bash emulator（busybox ash）** 本身沒有 Python 直譯器；Python 只透過終端機的 python 指令路徑（上述 `_terminalTryPythonAsync`）。本次未驗證 bash emulator 能否執行模板腳本。

### 支援性（不假成功）
- 明確不支援（附理由）：subprocess、socket、ctypes、multiprocessing、threading、tkinter、urllib／requests／http（沒有網路，需透過 pybridge）、ftplib、smtplib；numpy、pandas、matplotlib（需 loadPackage，目前未載入）、PIL（需 micropip）。
- 未在已驗證清單內的模組：列為「未確認」，不猜。
- 內建三個模板只用標準函式庫（csv、io、json、base64、html、ast、operator、sys），全部在清單內（測試：模板無不支援 import）。

### 測試
- `renderer/src/pyfallback/parity.test.js`（11 項）：支援性檢查、模板無不支援 import、靜默與驗證模式結果 deepEqual（三個模板各一）、失敗與參數不合格兩種模式一致、參數不合格時不執行 runner。替身 runner 是本機 `python -I`；找不到 python 時印出 SKIP。
- `renderer/src/pyfallback/silent.test.js`（10 項）：預設靜默、嚴格布林、靜態檢查只有 `_pyFallbackShow` 碰終端機，且 sink 只在 visible 時呼叫。
- 未涵蓋：網頁版 Pyodide 實跑（需要瀏覽器或 Node 的 Pyodide）；桌面版；bash emulator。

## 十、第三次修訂（2026-12-10，覆寫第八、九節中「不支援就列出」與「預設不回顯」的說法）

使用者原話（經 leader 轉達，逐字）：
> 不應該存在任何"不支援的語法"，我們是code template (jsonl) convert成python
> 另外code template應該要cover所有我們的domain的需求
> 裡面的playwright, selenium都要接到一樣的browser control
> terminal沒有指定要看就維持回顯就好，沒有要求的時候，就是像是transcript裡面的一段動作行為跟文字而已

### 10.1 不再有「不支援」出口
- 模板是 **JSONL**（每列一個步驟：`op`＋參數），由**轉換器（convert）** 產生 Python。使用者與模型不直接寫 Python。
- 轉換器保證產出的 Python 在 emulator 一定跑得動。模板需要的能力若現在缺，就由轉換器接到 **bridge／既有工具**實作；**缺什麼就補**。
- 「缺能力」是 **bug，不是正常結果**：列進 HANDOFF 的待補清單，直到補上。不得以「不支援」之類的訊息結束一次執行。
- 因此移除 `UNSUPPORTED` 明細表、`supportReport` 的「列為不支援並不執行」出口。第九節的 `parity.test.js` 中「不支援 import 明確列出」相關測試要改為：**轉換後的腳本一定通過 emulator 實跑**（見 10.5）。

### 10.2 領域→模板對照（照 floating-assistant.js 的領域清單逐一盤點）
來源：`SUBAGENT_DOMAIN_REGISTRY`（floating-assistant.js 1485–1835，27 個 key）＋`desktop_ops`（`renderer/bootstrap.js` 817 起）＋動態的 `skill_*`（技能包）。`FA_PROGRAMMING_PLAYBOOKS`（1861）是程式設計的流程，不是領域，另外處理。
「L0 狀態」欄：**有**＝目前已有可跑的模板；**計畫**＝只寫在這裡，尚未實作（目標：下一步補上，至少每個領域一個）。

| 領域 key（行號） | 內容（摘要） | 模板 id（計畫） | L0 狀態 | 能力接線 |
|---|---|---|---|---|
| knowledge（1487） | 使用者的知識庫查詢 | `knowledge_query` | 計畫 | 既有 knowledge_* 工具 |
| webedit（1494） | 網頁編輯器 | `web_page_scaffold` | 計畫 | webedit_open |
| editors（1501） | SVG／圖片／3D 編輯器 | `svg_edit` | 計畫 | 既有編輯器工具 |
| computer_use（1508） | 電腦操作（桌面限定） | `desktop_window_list` | 計畫 | browser_control（桌面面向） |
| music（1515） | MIDI 與音樂知識 | `midi_render` | 計畫 | 既有音樂工具 |
| worksheet（1522） | 學習單、練習卷 | `worksheet_html` | 計畫 | docgen |
| translate（1529） | 中英互譯 | `translate_text` | 計畫 | fa_llm bridge |
| mcp（1537） | MCP 外部工具包 | `mcp_call` | 計畫 | MCP 工具 |
| file_analysis（1543） | 上傳檔案解讀 | `table_from_data` | **有** | 既有檔案工具；csv 解析 |
| file_access_points（1570） | 檔案存取點 | `fap_read_write` | 計畫 | fap_* 工具 |
| git_operations（1576） | git 操作 | `git_status_report` | 計畫 | run_command（桌面）；網頁版待補 |
| feature_guide（1586） | 功能說明 | `feature_text_card` | 計畫 | 純文字 |
| coding（1596） | 程式設計 | `code_run` | 計畫 | 同 code_execution 的 runner |
| skills（1612，預設關） | 建立 Skill | `skill_scaffold` | 計畫 | skill_create |
| browser_control（1619） | 控制 Chrome 分頁 | `browser_scrape` | 計畫 | **統一 browser control**（見 10.3） |
| research（1636） | 唯讀研究與分析 | `table_from_data` | **有**（同模板，唯讀流程） | — |
| docgen（1642） | 文件撰寫 | `doc_outline` | 計畫 | docgen |
| image（1649） | 圖像生成 | `svg_chart` | **有**（畫圖） | SVG；擴散模型另接 |
| drawing（1656） | 向量圖、流程圖、圖片處理 | `svg_chart` | **有**（共用） | SVG |
| scene_3d（1663） | 3D 場景 | `scene3d_spec` | 計畫 | 既有 3D 工具 |
| interactive_component（1669） | 互動元件 | `widget_card` | 計畫 | 互動卡片 |
| animation_2d（1675） | 2D 多邊形動畫 | `svg_animation` | 計畫 | SVG |
| ai_functions（1686） | AI 自製函式 | `ai_function_run` | 計畫 | 既有自製函式 |
| browser_search（1727，預設關） | 網路搜尋 | `web_search_table` | 計畫 | fetch_web_page（經 browser control） |
| unit_catalog（1760） | 函式庫單元目錄 | `unit_lookup` | 計畫 | 既有 catalog |
| big_content（1772） | 大型內容分段 | `json_paged_query` | 計畫 | 分段讀取 |
| media_av（1781） | 影音處理 | `media_plan` | 計畫 | 既有影音工具 |
| video_editing（1804） | 影片編修 | `video_cut_plan` | 計畫 | 既有影片工具 |
| code_execution（1821） | 程式執行環境 | `text_calc` | **有**（算式） | runner |
| desktop_ops（bootstrap 817，桌面） | 真 shell、檔案 | `run_command_bridge` | 計畫 | run_command |
| skill_*（動態） | 技能包腳本 | `skill_script_run` | 計畫 | pybridge（playwright／selenium 轉接） |

L0 現況：**三個模板覆蓋 5 個領域**（file_analysis、research、image、drawing、code_execution）。其餘 **22 個領域＝待補清單**，每個領域都要有至少一個模板才算完成（驗收見 10.6）。

### 10.3 browser control 統一
- playwright 與 selenium 都是模板裡的**同一種操作**：`browser.open／goto／click／fill／text／screenshot／close`。
- 轉換器把這些 op 接到**同一套 browser control**：`renderer/src/pybridge/fa_bridge.py` 的 `tool(...)` → 助理的 `tab_create／tab_navigate／get_page_text／tab_eval／screenshot／tab_close`（既有）。
- playwright 轉接層已存在（pybridge，技能包執行時接；見 DESIGN.python-api-bridge.md）。
- **selenium 轉接層尚未有**：要新增 `selenium.webdriver` 的常用子集（`webdriver.Chrome()`、`get`、`find_element(By.…)`、`.click()`、`.send_keys()`、`.text`、`get_screenshot_as_png()`、`quit()`），內部走同一個 browser control，不另外開瀏覽器。
- 禁止：任一腳本自己啟動瀏覽器行程。

### 10.4 terminal 行為（修正）
- **預設（沒指定）＝回顯**：不開終端機面板。把這次執行當成一段「動作＋文字」顯示在對話裡（同一份 transcript，`$ python … / 輸出 / [exit N]`）。
- **`show_terminal=true`**：才在終端機分頁裡**實跑**（同一份腳本、同一條 runner，只是跑在終端機自己的 emulator 內：python 走 `_terminalRunPythonWorker`，bash 走 busybox ash）。
- 兩種模式的**結果物件**仍必須相同（沿用 10.5 的一致性測試）。
- 目前程式碼（commit 7a4ef9bcc）預設是「不回顯也不開」，與本節不符，**待修正**（見 10.7）。

### 10.5 驗收（新增一列，加入第六節驗收清單）
| 項目 | 內容 | 驗收方式 |
|---|---|---|
| **轉換器保證可執行** | 每個模板 JSONL 轉成的 Python，在 **Pyodide（網頁版 python emulator）與 busybox bash emulator 所用的 python 路徑**都實跑通過；結果與靜默模式一致；缺能力以待補清單記錄，不以「不支援」結束 | 實跑 log（stdout、exit code）；缺能力清單為空或有 HANDOFF 追蹤項 |

### 10.6 領域覆蓋驗收
- 完成條件：第 10.2 表的每一列「L0 狀態」都是「有」，且各模板通過 10.5。
- 目前：5 個領域有；22 個待補；每補一個領域就把表格那一列改為「有」並附測試名。

### 10.7 待修正（依序，等發版完成後做）
1. `_pyFallbackRun`：預設改為回顯（transcript 進對話），不建立終端機分頁；`show_terminal=true` 才真的在終端機 emulator 實跑。
2. 驗證模式實跑：`_terminalRunPythonWorker`（約 floating-assistant.js 154315）與 `_runPyodideIsolated` 共用同一 runner 介面。bash emulator 路徑實跑。
3. 移除 `UNSUPPORTED` 出口，改為「缺能力 → 待補清單」。
4. selenium 轉接層（10.3）。
5. 領域模板補齊（10.2 的 22 個計畫項）。

## 十一、補缺口（gap-fill）設計核心（2026-12-10，使用者原話見 HANDOFF 第 13 節）

### 11.1 核心原則
- 模板是**現成的結合零件**（JSONL）。模板不夠時，不是「不支援」，也不是靜默忽略，而是 AI 只補**缺口那一段**（glue），驗證後執行，之後才考慮晉升為新模板。
- AI 寫的是銜接段，不是整支腳本；模板本體與參數固定。
- 沒有任何一步可以跳過驗證；晉升成新模板必須由使用者同意。

### 11.2 封閉流程（gap-fill loop）
1. **找缺口**：`runTemplate` 以 `supportReport` 找出模組缺口（gaps）。
2. **計畫**：`planGapFill(gaps)` 把每個缺口對到既有路線（`GAP_ROUTES`：urllib／requests／http → browser_control；numpy／pandas／matplotlib → pyodide_package；PIL → micropip），沒有路線的標 `ai_evaluate`。
3. **AI 寫 glue**：`buildGluePrompt` 組提示（模板與參數固定，AI 只回 JSON：`resolves`、`route`、`packages`、`code`）；AI 判定接不起來時回 `route:"none"`，不硬寫。宿主用既有 AI 呼叫路徑（`_umlModel()` → `M.gen`，見 `_routePlan` 附近）送出。
4. **驗證**：`parseGlueReply` → `validateGlue`：不得空、≤60 行、禁用呼叫（exec／eval／compile／__import__／globals／locals／breakpoint／input／os.system／os.popen／subprocess／絕對路徑 open）、import 只能來自計畫路線與標準函式庫、套件只能來自計畫、`resolves` 只能是計畫中的缺口。
5. **執行**：`runTemplate(..., {glue})`；只有 `glue.resolves` 列出的模組會從 gaps 移除。執行路徑與靜默／驗證模式相同（同一 runner）。
6. **晉升（提議）**：`makeProposal(baseId, glue)` → `{requires_user_consent:true, jsonl}`；`toJsonl`／`fromJsonl` 是模板庫格式（header／base／glue 三行）。**實際存檔要使用者同意**，由宿主做。

### 11.3 與既有設計的對照（先前設計文件，本次研究）
| 既有設計 | 對應到這裡的做法 | 差異／目前狀態 |
|---|---|---|
| DESIGN.fn-template.md 第二階段（範本有槽位、黏合範本、晉升門檻：同一範本在不同問題上通過 N 次才晉升）| glue＝黏合範本；`makeProposal` 產生候選 | **未實作晉升門檻**（N 次）與候選統計；目前只提議、需使用者同意 |
| DESIGN.fn-template.md「判題器作為證據」 | 驗收＝`interpret` 的 ok／blocks 格式檢查 | 只有格式檢查，沒有判題器 |
| DESIGN.skill-recipes.md §四「缺口 → UML 設計 → 設計出來的工具」（skill_compile design → 草稿 disabled → 使用者啟用）| 晉升產物＝JSONL 候選，對應「設計出來的工具」草稿 | **存放位置未定**（模板庫 vs 設計出來的工具 vs skill）；未接 skill_compile |
| DESIGN.unit-catalog.md §二十五 缺口驅動的探索迴圈（discover_core.js）| 缺口→計畫→提議 的形狀相同 | 未共用 discover_core.js；待決定要不要合併 |
| DESIGN.matrix-fallback.md 後備鏈（out of scope → fallback）| python_fallback 是倒數第二個 handler | 尚未在 FA 內自動觸發（候選插入點：`_noToolClaimNudge` 附近，約 174690／174989）|
| DESIGN.colu.md 固定路線＋工具反思 | runTemplate 是固定路線；glue 不能改路線 | 一致 |

### 11.4 本次完成（核心，純函式，可單元測試）
- `renderer/src/pyfallback/pyfallback_core.js`：`planGapFill`、`buildGluePrompt`、`validateGlue`、`parseGlueReply`、`makeProposal`、`toJsonl`、`fromJsonl`；`buildScript(templateId, params, glue)`；`runTemplate` 的 `glue` 選項。
- 修正（同次）：`validateGlue` 沒有計畫時（makeProposal／fromJsonl）原本只允許標準函式庫，會拒絕合格的 numpy glue；已改為允許所有既有路線。
- 測試：`pyfallback_core.test.js` 32 項全過（新增 7 項補缺口測試）；`parity.test.js` 11、`silent.test.js` 10、`selenium_shim_test.py` 全過。

### 11.5 目前缺口（待補清單，當成 bug）
1. **宿主沒有接線**：`floating-assistant.js` 尚未在 `runTemplate` 回傳 gaps 後呼叫 AI 寫 glue，也沒有 gap-fill 的使用者同意介面。（等 leader 發版完成後，以 Edit 接線。）
2. **pyodide_package 路線未實跑**：glue 宣告的 `packages` 目前沒有被 runner 事先載入（需要 `pyodide.loadPackage`）；numpy 的 glue 目前只會在純 Python 測試替身中跑過。
3. **browser_control 路線未實跑**：`fa_bridge.tool(...)` 在 glue 內的呼叫路徑沒有端到端驗證（需要 pybridge 與 host 環境）。
4. **晉升機制未定**：存放位置（模板庫／設計出來的工具／skill）與 N 次通過門檻都未決定，需要使用者或 leader 決定。
5. **`ai_evaluate` 沒有實際路線**：沒有既有路線的缺口，目前只能由 AI 回 `route:"none"`；能力邊界要靠之後補模板或補路線。
6. 既有 22 個領域模板（10.2 計畫項）仍未做，與 gap-fill 並行。

### 11.6 宿主接線、晉升與實跑（2026-12-10 第二輪，v710 發版後）
- **觸發**（L0 限定）：`_pyFallbackRun` 讀 `need` 文字，提到 UNSUPPORTED 或有既有路線的模組（numpy／requests／PIL…）時，走 `_pyFallbackFillGlue`：`planGapFill` → `buildGluePrompt` → `_umlModel().gen` → `parseGlueReply`。驗證通過才以 `runTemplate({glue})` 執行；失敗就照舊執行，結果附 `glue_note` 與缺口。`fill_gaps:false` 可關閉。
- **注意**：模板本身目前沒有缺口（基底模板只用標準函式庫）。所以觸發來源是「需求提到的模組」，而不是模板內部。模板有缺口的情況要等模板庫擴充後才會出現。
- **晉升**：同一模板＋同一段銜接（以 prop.id＋程式碼雜湊區分）每成功一次計數（`advancedSettings.pyfbGlueStats`）。成功 **N=3** 次才 `makeProposal` → 存入 `advancedSettings.pyfbTemplates`，並用既有的 `_designedRegister` 登記成「設計出來的工具」**草稿**（`draft:true, enabled:false, fromSkill:'python_fallback'`）。使用者在面板啟用＝同意；未啟用前 `python_fallback` 拒絕執行該模板。
- **晉升模板的執行入口**：設計出來的工具的處理程式只能呼叫 `helpers.pyfallback`（`_executeCustomTool` 的 helpers 新增的唯一入口；其他工具不開放）。執行時依 `pyfbTemplates` 還原「基底模板＋已驗證的銜接段」（`fromJsonl` 再驗一次）。
- **驗證（實跑）**：
  - pyodide_package 路線：在 Pyodide v0.26.4（CDN，瀏覽器內）實跑 numpy 銜接腳本，輸出 `numpy sum=3`、`2+3 = 5` 的 blocks；`loadPackagesFromImports` 單獨跑也能自動載入 numpy（FA 的隔離 Worker 在 floating-assistant.js 約 157580 行就是這樣做的）。
  - browser_control 路線：**未實跑**（需要 pybridge 與 host 的瀏覽器控制）。只有 selenium_shim_test.py 的替身 bridge 測試（8 項）覆蓋 fa_bridge.tool 路由。
- **測試**：core 32、parity 11、silent 16（新增 6 項靜態接線檢查）、selenium shim OK。`node --check` 通過。

### 11.7 更新後的缺口清單
1. 晉升模板的「啟用」只能在「設計出來的工具」面板做；沒有 python_fallback 的 schema 列舉（`template` enum 不含晉升 id，只有設計出來的工具的 handler 能用）。
2. browser_control 路線沒有端到端驗證（見 11.6）。
3. `ai_evaluate` 缺口沒有實際路線：只能由 AI 回 `route:"none"`。
4. 觸發只看需求文字，還沒有「模板本身有缺口」的來源（需要模板庫擴充）。
5. N=3 與存放位置是本輪的預設值，尚未經使用者確認；沒有可以刪除晉升模板的 UI。
