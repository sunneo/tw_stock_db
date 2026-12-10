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
