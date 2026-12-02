# 設計：訓練結果回饋進 AI 對話（AI 引導訓練，L0→L1）

日期：2026-12-02。範圍：只動 `desktop-app`。工作室（`js-offline-training-studio`）由另一個 worker 處理，本文不碰。

## 1. 現況（讀程式得到，不是憑記憶）

```
[工作室訓練頁]  studio-lib viewer（LogView 日誌、摘要列、損失圖）
      │  （目前沒有任何事件發到 FA 對話；訓練狀態只留在頁面上）
      ✕
[FA 對話]  floating-assistant.js
   _submitChatInput(inputText, suggestBar)   ~L163147  送出入口（斜線指令、@子對話、附件、一般訊息）
      │  inputText 只要有 .value 與 dispatchEvent 就能被程式呼叫（~L163440 已有先例）
   this.isResponding                          ~L113099 忙碌旗標；_setRespondingState ~L155557 切換
   this.messages / role:'system' + _mentionHint  隱藏的系統提示只活一輪（@子對話用）
   playbook_state add_todo                    既有的「steering」：把新要求插進任務清單（提示詞規則）

[引導訓練助理]  studio-lib/core/guided_assistant.js (327 行) + data_profile.js + profile_report.js
   程式先做資料側寫（不靠 AI），AI 只回答封閉的字母選擇題；線上/離線 AI 經 FA 主行程 _guideAsk（POST /api/guided/ask）
   注入點 window.FaGuideAskAI（studio-glue/guide_ask_glue.js）。這條路是「資料 → AI」，不是「訓練結果 → AI」。

[remote_inbox.js]  子對話的遠端收件（與訓練無關，不沿用）
```

## 2. 缺口

1. **沒有訓練事件發到對話**：訓練的開始、每 N 步損失、評量、完成、失敗，沒有任何通道進 FA 對話。
2. **沒有「AI 忙碌時的佇列」**：`_submitChatInput` 沒有排隊；使用者送出時若 AI 還在回應，目前由 UI 狀態擋住按鈕，不是佇列。訓練事件不能靠這個，必須自己排隊。
3. **沒有大小與節流防護**：訓練日誌可能 10 MB；事件可能每秒上百筆。沒有任何地方限制進對話的長度或頻率。
4. **沒有中途工具回應的區隔**：處理中（partial）的輸出目前沒有標記，無法在進對話前丟棄。

## 3. 方案

### 3.1 純函式核心 `renderer/src/training-bridge/feedback_core.js`（UMD，node 可測）

- `summarize(events)`：只讀白名單欄位（step／total／loss／baseline／evalName／score／passed／message／logPath）。日誌內容、`raw`、`stdout`、`toolOutput` 等一律不讀。輸出硬上限 `MAX_CHARS = 1500`，超過就整行略過並寫「…還有 N 項（略）」。日誌只給路徑。
- `buildMessage(summary)`：加上標頭與封閉的下一步選項 `A 繼續訓練｜B 調參後重訓｜C 停止並評量`，整體仍 ≤ 1500。
- `redact(text)`：遮罩金鑰（`sk-…`）、Bearer、`token=`／`password=` 等、信箱、`C:\Users\<名字>` 家目錄。所有自由文字進對話前都過這裡。
- `createFeedback({send, isBusy, maxPerMinute, coalesceMs, …})`：
  - `push(ev)`：`partial:true` 直接丟棄並計數；相同事件去重（LRU 200）；佇列上限 500，超過丟最舊。
  - 合併：推入後只排一個計時器（預設 1 秒），同一段時間內的事件合成一則。
  - 忙碌：`isBusy()` 為真時只排隊，**不呼叫任何取消或中斷**，回合結束後由 `onIdle()` 送出。
  - 節流：滑動 60 秒窗口，最多 `maxPerMinute`（預設 6）則；超過就等窗口滑過再送。
  - 例外：`send`、`isBusy`、事件的 getter 任何一處丟例外，都被攔下，改呼叫 `onError` 一行「內部錯誤（已攔下）」，且只取例外訊息的第一行（堆疊不進對話）。

### 3.2 接線（`floating-assistant.js`，最小改動）

- 嵌入區塊 `TRAINFB-BEGIN/END`：由 `scripts/embed-code-ui.js` 的 `embed()` 產生（與 `REMOTEINBOX` 同格式），內容是 `feedback_core.js` 的 JSON 字串，用 `new Function` 載入。
- 手寫接線區塊 `TRAINFB-WIRE-BEGIN/END`（不會被嵌入腳本覆蓋）：
  - `window.FaTrainingFeedback.push(事件)`：訓練端呼叫。
  - `window.FaTrainingFeedback.attach(FA實例)`：宿主在建立實例後呼叫；接著包住 `_setRespondingState`，回合結束時呼叫 `onIdle()`。
  - 閒置送出：`FA實例._submitChatInput({value: 訊息, dispatchEvent(){}}, null)`，與使用者輸入走同一條路。
  - 忙碌判斷：`FA實例.isResponding`。

### 3.3 尚未完成（誠實列出）

- **宿主的 `attach()` 呼叫點還沒接**：目前不知道 FA 實例在哪裡被建立（`window.FloatingAssistant` 是類別，實例由宿主建立）。需要在建立實例的地方加一行呼叫。
- **訓練端還沒呼叫 `push()`**：工作室的訓練頁在另一個 repo，由另一個 worker 接。
- **回饋訊息目前會以使用者氣泡出現**（經 `_submitChatInput`），不是隱藏的系統訊息。要做成隱藏系統訊息，需要另外一條「只寫入 messages 並觸發一回合」的路，還沒找到安全的入口。
- **`_setRespondingState` 包裝只包在實例上**：若回合的 runner 不經過實例，回合結束不會觸發 `onIdle()`；此時排隊的事件要等下一次 `push()` 或手動 `flush()`。
- **未 build、未在真桌面版驗證**：`scripts/embed-code-ui.js` 沒有重新執行（它會連帶寫入其他未提交的區塊），所以嵌入區塊是手動以同一格式插入的。

## 4. 低級錯誤清單對照表

| 低級錯誤 | 防護（程式位置） | 測試（檔案 ／ 案例名） |
|---|---|---|
| 訊息爆掉 | `summarize` 硬上限 1500、`fit` 略行寫「還有 N 項」、`buildMessage` 整體上限、日誌只給路徑 | feedback_core.test.js ／ 「大日誌 10MB：摘要仍 ≤1500 且不含日誌內容」「大量事件（5000 筆評量）…」「單行超長的失敗訊息…」「buildMessage：整體 ≤1500…」 |
| 訊息爆掉（頻率） | 合併計時器、滑動窗口節流 `maxPerMinute`、佇列上限 | feedback_core.test.js ／ 「100 個事件 1 秒內湧入：合併成一則」「節流：每分鐘最多 N 則…」「佇列上限…」 |
| 自己中斷 | 忙碌只排隊（`isBusy`），核心與接線都不呼叫取消；回合結束才 `onIdle` | feedback_core.test.js ／ 「AI 忙碌：事件只入佇列，不送、不呼叫任何取消」；feedback_wire.test.js ／ 「忙碌：只排隊，不送、不改 isResponding」「回合結束後排隊的事件才送出」 |
| 中途工具回應外洩 | `partial:true` 丟棄；`summarize` 只讀白名單（不讀 toolOutput／raw／stdout）；自由文字先 `redact` 再截短 | feedback_core.test.js ／ 「處理中的工具回應（partial）不進對話」「摘要只讀白名單欄位…」「遮罩：金鑰、Bearer、密碼、信箱、家目錄」 |
| 例外外洩或中斷回合 | `push`、`pump`、`internalError` 都 try／catch；錯誤只取第一行；接線的 `_submitChatInput` 也包 Promise | feedback_core.test.js ／ 「send 丟例外…」「事件物件的 getter 丟例外…」「isBusy 丟例外…」；feedback_wire.test.js ／ 「_submitChatInput 丟例外…」 |
| 重送 | 去重（LRU 200） | feedback_core.test.js ／ 「同一事件重送：去重只送一次」；feedback_wire.test.js ／ 「同一事件重複 push：只送一次」 |

## 5. 驗證結果

- `node renderer/src/training-bridge/feedback_core.test.js`：**18 / 18 通過**。
- `node renderer/src/training-bridge/feedback_wire.test.js`：**7 / 7 通過**（從真的 `floating-assistant.js` 取出 TRAINFB 區塊執行）。
- `node --check renderer/src/floating-assistant.js`：語法通過。
- **未驗證**：真桌面版（Electron）中的實際送出與回合；宿主 `attach()`；訓練端 `push()`；嵌入區塊是否與 `embed-code-ui.js` 的產出逐字相同（只確認格式一致）；線上 AI 的實際回應。

## 6. 第二輪（2026-12-02，領導要求補完）

已完成（各自有測試）：

1. **不以使用者氣泡出現**：閒置時寫入隱藏的 `role:'system'` 訊息（`_trainFeedback:true`，給模型），再以 `executeChat('', {trainFeedback:true})` 開回合；`executeChat` 對這個選項不推使用者訊息、不做子對話分流、不做反思學習，忙碌時直接拒絕（不混進使用者插話）。畫面只畫一行折疊的「訓練回報（N 項）」（`renderNode`，`<details>` 預設收合，點開才看摘要）。
2. **訓練端 push**：接在 FA 自己的 cudaweb 訓練迴圈 `FaLlmFullRun.runCudaweb`（`instrumentRun` 包住，只觀察不改動）。事件：開始（總步數、學習率）、每 N 步損失（預設 100，`window.FaTrainingFeedback.everySteps` 在 attach 前設定）、完成、失敗（原本的錯誤照常丟出）、損失非有限數值（異常）。校準試跑（`saveCheckpoint:false`）不回報。損失摘要只留第一筆、最低、最後一筆與總筆數。
3. **host attach()**：`renderer/bootstrap.js` 建立 `new FloatingAssistant` 後呼叫 `window.FaTrainingFeedback.attach(fa)`。attach 時包住 `_setRespondingState`（回合結束 → onIdle）、包住 `runCudaweb`。忙碌或尚未 attach 時事件留在佇列，不遺失。
4. **測試**：見測試檔與下方結果。

**未完成／未驗證（誠實列出）：**

- **擴散訓練**：`core/diffusion_port_core.js` 的步驟狀態在內部，沒有單一可包住的步回呼，尚未接。
- **LoRA**：`web/lora_web_core.js` 的 onProgress 是權重轉換進度，不是訓練，不接。
- **評量事件（eval）**：cudaweb 迴圈本身不做評量，所以目前沒有 eval 事件來源；核心已支援 kind `eval`，等有評量結果的呼叫點再接。
- **真 Electron 與真模型回合未驗證**：沒有重新 build（嵌入腳本會連帶寫入其他未提交的區塊，且 gpgpu pin 有已知不符），沒有線上或已安裝模型可跑一個真回合。所以「忙碌入佇列、閒置送入並促使下一步」只在 node 以真 FA 區塊驗證，沒有在真桌面版看過。
- **studio-lib 是子模組（js-offline-training-studio）**：本次沒有改它；接線全部在 desktop-app 內（FA 原始碼與 bootstrap）。
- `executeChat('')` 的空文字：已逐一檢查 `userText` 的使用處；`_localTopicCheck`（預設關閉）在話題檢查開啟時會收到空字串，尚未單獨驗證。

## 7. 第三輪（2026-12-02）：分頁讀取、訊息中心、背景工作

### 7.1 入口與資料流（先畫，再實作）

```
訓練迴圈 runCudaweb（instrumentRun 只觀察）
   │ 事件：開始／每 N 步損失／完成／失敗／非有限損失
   ▼
feedback 佇列（忙碌只排隊；1 秒合併；每分鐘節流；去重）
   │ 一批事件
   ▼
訊息庫 createStore.addReport(批)
   ├─ 完整內容：分頁（每頁 ≤1500 字元，頁首寫「第 p/N 頁；還有 M 頁未讀」）
   │     └─ 存放：記憶體（預設）或 io 介面（磁碟；桌面版的綁定尚未接）
   ├─ 摘要：≤1500 字元，明講「完整內容代號＋共 N 頁＋每頁 M 項＋還有 N 頁未讀」
   └─ 訊息一則：id、時間、類型、狀態、已讀、摘要、分頁代號（保留最近 200 則）
   │
   ├──▶ 給模型：隱藏的 system 訊息（摘要），再以 executeChat(空, trainFeedback) 開回合，不產生使用者氣泡
   │        └─ 模型要看內容：呼叫 read_training_page(代號, 頁碼) → 同一個 readPage
   │
   ├──▶ 聊天區：一行按鈕「訓練回報：N 則新訊息」，點了開訊息中心（不放摘要內文）
   │
   └──▶ 小鈴鐺（右上角，未讀數＋紅圈；99 以上顯示 99+；aria-label 含未讀數）
            │ 點開
            ▼
        訊息中心面板
          ├─ 訊息：虛擬列表（只建立可視範圍的列），點一則→標已讀，詳情用 readPage 分頁（與 AI 共用）
          │        「全部已讀」
          └─ 背景工作：轉接層 createTaskSource(window.FaTrainingService)
                        進度條、狀態一行、失敗原因一行、取消（送出中不重複）
```

### 7.2 分頁讀取（第 5 項）

- 摘要永遠是第一則，≤1500 字元，並明講共幾頁、還有幾頁未讀。完整資料（損失、逐筆評量、驗證器全部問題）留在訊息庫。
- 每頁正文 ≤1440 字元，頁首 ≤60 字元，整頁 ≤1500。超過一頁的單一事件切段（段與段直接相接，無換行，還原時完全一致）。
- readPage(代號, 頁碼) 永遠回傳結構化結果：ok、text、unreadPages；錯誤碼 UNKNOWN_REPORT、BAD_PAGE、PAGE_OUT_OF_RANGE、INTERNAL，不拋出。
- 「還有 N 頁未讀」：依代號記錄哪些頁讀過（AI 與訊息中心共用），讀完一頁就減少；全部讀完後頁首寫「已全部讀過」。

### 7.3 訊息庫與保留（第 6 項）

- 上限 200 則。超過時先丟最舊的「已讀」，沒有已讀才丟最舊的，並計入 dropped；被丟的訊息對應的完整內容一併刪除（記憶體或 io）。
- 未讀數 = 未讀訊息則數；小鈴鐺與面板都由同一份資料算出，變動時只更新徽章文字，不重建標題列。
- 面板重繪節流：每秒至多一次；列表節點依索引原地重用。

### 7.4 背景工作（轉接層，尚未與 w3 真實服務對接）

- 服務介面：list()、status(id)、cancel(id)。轉接層的欄位與 w3 的 view() 對齊：id、state（queued／running／done／failed／cancelled／lost）、step、totalSteps、lastLoss、startedAt、updatedAt，以及失敗原因（w3 叫 error，轉接層兩個名字都收）。
- 沒有 window.FaTrainingService 時，面板顯示「背景服務未連線」。本次沒有改 w3 的任何檔案。

### 7.5 未驗證（誠實列出）

- 真 Electron 上的小鈴鐺位置、樣式、深淺色主題、面板的實際捲動與點擊：未驗證（需要 build，且 FA 依賴桌面橋接）。目前節點掛在右上角固定位置，不是標題列內。
- read_training_page 註冊到真的 FA 工具清單、模型實際呼叫它：未驗證（沒有可跑的模型回合）。
- 磁碟持久化：store 有 io 介面並以假磁碟測試；桌面版的非同步 rawfs 沒有接成同步介面，所以目前完整內容在記憶體。
- 背景工作：w3 尚未完成，只驗證了轉接層與假服務。

### 7.6 低級錯誤對照表（第 5、6 項新增）

| 低級錯誤 | 防護 | 測試 |
|---|---|---|
| 摘要截掉資訊（以為看完了） | 完整內容分頁；摘要明講「還有 N 頁未讀」；頁首每頁寫還有幾頁未讀 | feedback_store.test.js P1、P2、P6 |
| 10 MB 內容還原錯、重複或遺漏 | 逐頁讀完比對完整內容；項目序號與順序檢查 | P2（10 MB，10 萬筆） |
| 單一超長事件被切壞 | cont 段直接相接，還原一致；超過 4000 字標註已截 | P3 |
| 頁碼越界、格式錯誤拋出例外 | readPage 永遠回傳結構化錯誤，不拋出 | P4、R3（工具端） |
| 任何一頁超過上限 | 打包時以 1440 為正文上限，頁首預留 60，逐頁檢查 | P1、P5 |
| 讀取工具的參數壞掉 | JSON 解析失敗回傳 BAD_ARGS | R3 |
| 訊息庫爆量 | 上限 200；先丟已讀；計數 dropped；被丟的完整內容一併刪除 | M1、M3、P7（磁碟刪除） |
| 未讀數錯、標已讀後不降 | 未讀數由訊息庫單一來源算出；標已讀與全部已讀都會通知 | M2、M6、B2、B3、PN2、PN3 |
| 列表 500 則把畫面擠開 | 虛擬列表，只建立可視範圍的列，同位置重用節點 | L1、L2、PN1 |
| 小鈴鐺數字與訊息庫不同步、標題列被重建 | 只更新徽章文字與 aria-label；99 以上顯示 99+ | B1、B2、B3 |
| 進度更新太頻繁、重繪風暴 | 節流：每秒至多一次前緣加一次尾端；面板列表與任務列同樣節流 | T1、PN7 |
| 取消按鈕重複送出 | 送出中旗標；服務端只呼叫一次；失敗可再試 | K3、K4、PN5 |
| 失敗原因多行或堆疊進了畫面 | 失敗原因只取一行、遮罩後截短 | K2、K7、PN6 |
| 服務掛掉或回傳壞資料拋出 | 轉接層回傳安全的 unknown 狀態與一行原因 | K5、K6 |
| 使用者與 AI 看到不同內容 | 訊息中心與 AI 讀同一個 readPage；摘要與訊息一致 | M4、R2、PN4 |
| 原始摘要出現在聊天區 | 聊天區只畫一行按鈕；摘要只給模型與訊息中心 | W5（wire） |
| 工具中途資料外洩 | 沿用第 4 輪：partial 丟棄、白名單、遮罩 | core partial 測試、W5 |

## 8. 第四輪（2026-12-02）：接真實訓練服務，真 Electron 驗證

**接線**（契約：DESIGN.training-service.md §2.1）：

- 背景工作轉接層改接 `desktopAPI.trainingService`：`status(id)`→`{ok,job}`、`list()`→`{ok,jobs}`、`cancel(id)`→`{ok,...}`；錯誤一律 `{ok:false,code,message}`，轉成一行原因（代號在前），不當成成功。`lost` 狀態有獨立標籤「程序遺失」。
- 訓練事件：`desktopAPI.trainingService.onEvent` 進回饋器（同一工作進度至多 1 則/秒由主行程節流）。去重鍵含工作代號，兩個工作的同一步不會互相吃掉。
- 持久化：訊息庫快照存進 `localStorage['fa.trainingMessages.v1']`（與 FA 聊天紀錄相同做法）；變動後 500 毫秒節流存檔，關窗時補存。超過容量時退成只存訊息（完整內容留在記憶體，重開後讀分頁會得到 UNKNOWN_REPORT，列表仍在）。
- 面板列表依服務回傳順序（最新在前）排列；空白提示是獨立節點（真瀏覽器的 `textContent = ''` 會連列一起清掉，這是第一次真 app 驗證時抓到的）。

**真 Electron 驗證**（同一 user-data-dir 開三次，`FA_DEBUG_EVAL_FILE` 逐次執行；建置三次；日誌在 scratchpad）：

1. 20 步擴散煙霧（run1）：面板列「進行中｜步 0/20（0%）｜已跑 0 秒」→ 完成；小鈴鐺出現 `1`、aria-label「訊息中心，未讀 1 則」；點開列表一則，詳情顯示「[第 1/1 頁；已全部讀過]」與摘要，分頁標籤「第 1 / 1 頁」，未讀歸零。
2. 200 步（run3）：中途面板列「進行中｜步 100/200（50%）｜損失 0.5608｜已跑 10 秒」，進度條 `50%`；完成後鈴鐺 `6`。
3. AI 忙碌時入佇列（run1）：把 `fa.isResponding` 設為 true（只改旗標，不取消任何回合），第二個 20 步工作的 4 則事件：pushed +4、sent +0、訊息庫 +0、對話的回饋訊息 +0。回合結束呼叫 `_setRespondingState(false)` 後：sent +1、訊息庫 +1、對話 +1，並真的開始一個 AI 回合（模型回應完成）。
4. 重開（run2、run3，同一 profile）：訊息 3→6 則、未讀 2→5（鈴鐺同步顯示），分頁內容 `readPage` 讀得到。
5. 模型實際呼叫工具（run3）：使用者請模型讀 `rpt_4_kgh1` 第 1 頁。模型的工具呼叫為 `read_training_page`，工具回傳 `{"ok":true,...,"text":"[第 1/1 頁；已全部讀過]…"}`，模型回答第一行內容。

**未驗證 / 已知限制（誠實列出）**：

- 截圖：未擷取。記錄的是 DOM 文字與數值（面板列、進度條寬度、鈴鐺文字與 aria-label）。紅色圓圈的實際顏色、深淺色主題、版面位置未以 computed style 檢查。
- 超過 localStorage 容量的退路：未在真 app 觸發（單元測試 D2 驗證的是 withPages=false 的還原）。
- 訊息數：一個工作的每一批事件各成一則（20 步工作產生 2–4 則），還沒有依工作合併。列表會長，不過仍有 200 則上限。
- 狀態：訊息是批次快照，工作完成後舊的「進行中」訊息不會改成「完成」（完成的批次會有自己的「完成」訊息）。
- 每個完成的工作都會觸發一個真實的 AI 回合（促使下一步），每次都會呼叫模型。是否要每次都開回合，需要使用者決定。
- 分頁的多頁情境只在單元測試驗證（真 app 的工作產生的內容都只有 1 頁）。
- 本次不改 training-service（w3）的任何檔案。

**低級錯誤對照表（第四輪新增）**：

| 低級錯誤 | 防護 | 測試 |
|---|---|---|
| 服務回傳錯誤卻當成功（以為有資料） | status／list／cancel 先檢查 `ok`，錯誤轉成一行原因 | C1、C2、C3 |
| 取消結果不明（NOT_FOUND 當成功） | cancel 回傳 `ok:false`＋代號，不混成功 | C3 |
| 冪等取消重複報錯 | `alreadyFinished:true` 視為成功 | C4 |
| 服務的 lost 狀態或 error 欄位沒顯示 | normalizeTask 認得 lost、同時收 reason 與 error | C5、K7 |
| 真瀏覽器清空容器時把列一起刪掉 | 空白提示獨立節點；假 DOM 模擬清空 | PN8、真 app run3（列出 3 列） |
| 列表順序亂（最新不在前） | 依服務順序重排（appendChild 移到最後） | PN9、真 app run3 |
| 兩個工作的同一步互相吃掉 | 去重鍵含工作代號 | 真 app run1／run3 兩個工作各自有事件（未另寫單元測試） |
| 重開後訊息與未讀遺失 | 快照存 localStorage；還原時驗格式；超量退路 | D1–D5；真 app run2、run3 |
| AI 忙碌時完成事件打斷回合 | 忙碌只排隊；回合結束才送 | W3、W4（node）；真 app run1（sent +0） |
| 模型拿不到工具結果或不會用工具 | 工具回 JSON（ok／錯誤結構化） | R2、R3（node）；真 app run3（模型實際呼叫並回答） |

## 9. 第五輪（2026-12-02）：來源、回應關係、查看所有訊息

- 訊息結構新增 `source`：`{kind:'training-service'|'ai'|'user'|'system', name, jobId?}`。訓練訊息的來源由事件的工作代號推出（服務名稱：工作代號）；AI 的決定為 `{kind:'ai', name:'AI'}`。
- 新增 `replyTo`（被回應的訊息代號）。AI 針對訓練回報的下一步，在回合結束後記成一則 `source=ai`、`type=decision` 的訊息，`replyTo` 指向那則回報。只記 AI 最後的文字（摘要與決定）；工具呼叫與工具回應（`role:'tool'`）一律不記；單則上限同摘要。
- 面板只留最近 20 則，底部固定「查看所有訊息」（sticky）。完整視圖：時間（本地時區，日期＋時分秒）、來源、類型、狀態、摘要一行；篩選：來源、類型（含「決定」）、狀態、已讀、搜尋摘要；虛擬捲動、時間倒序。
- 點開訊息：顯示時間、來源、類型、已有幾則回應；有 `replyTo` 時顯示「↩ 回應的是：…」，點了跳到那則（清掉篩選、捲到它、打開它）；原訊息已丟棄時一行說明。
- 已讀狀態與面板共用同一份訊息庫，變動時兩處一起重讀。

**測試**：feedback_core 18/18；feedback_store 54/54（含 S1–S4 來源、回應、篩選、時間；V1–V5 完整視圖：500 則只渲染可視範圍、捲到最舊一則、篩選、已讀同步、跳轉、丟棄）；feedback_wire 16/16（含 R5：AI 的下一步記成 source=ai、replyTo 指向回報、工具原始回應不外洩）。

**真 Electron（run4）**：20 步訓練完成後，自動 AI 回合產生兩則 `source=ai` 的決定，`replyTo` 分別指向「開始」與「完成」的訓練訊息；AI 的決定內容不含工具原始回應（`aiReplyHasToolRaw:false`）。查看所有訊息：按鈕文字「查看所有訊息」、樣式 sticky；完整列表 12 則，時間格式符合 `YYYY-MM-DD HH:MM:SS`；來源篩選 `ai` 只剩 AI 的兩則；點 AI 的決定顯示「↩ 回應的是：msg_11」，跳轉後打開訓練訊息並顯示「已有 1 則回應」。

**未驗證／限制**：

- 截圖與版面（按鈕位置、列表的實際捲動、深淺色）未檢查；只檢查 DOM 文字與樣式字串。
- AI 的名稱固定為「AI」，還沒有取得實際模型名稱。
- 只記錄因訓練回報而觸發的 AI 回合；使用者自己發問的回覆沒有記成 source=ai 的訊息。
- 「AI 開啟的新工作」這一段因果鏈尚未實作（目前沒有讓 AI 啟動訓練的工具）。
- 每批事件仍各成一則訊息，還沒有依工作合併（同第四輪）。

**低級錯誤對照表（第五輪新增）**：

| 低級錯誤 | 防護 | 測試 |
|---|---|---|
| AI 的訊息混入工具原始回應（洩漏、爆量） | recordAiReply 只取 assistant 的文字，略過 tool 角色與 tool_calls；單則上限同摘要 | R5、S2；真 app run4 aiReplyHasToolRaw:false |
| 訊息沒有來源（不知道是誰說的） | 來源必填，缺省為系統；訓練訊息由工作代號推出 | S1、S4 |
| 因果鏈斷掉（不知道 AI 回應哪一則） | replyTo；跳到被回應的那則；原訊息丟棄時一行說明 | S1、V4、V5；真 app run4 跳轉 |
| 時間沒有秒、時區不明 | formatLocalTime：本地時區，日期＋時分秒 | S4；真 app localTimeOk |
| 500 則把面板擠開 | 面板只留最近 20 則；完整視圖虛擬捲動；只渲染可視範圍 | V1 |
| 篩選結果錯、組合條件互相干擾 | filterMessages 集中處理；來源、類型、狀態、已讀、搜尋全部在同一處 | V2、S3 |
| 已讀狀態兩處不一致 | 面板與完整視圖共用同一份訊息庫；變動時兩處一起重讀 | V3 |
| 底部連結隨列表捲走 | 按鈕 sticky 固定在面板底部 | 真 app run4 sticky:true（樣式字串檢查） |

## 10. 第六輪（2026-12-02）：小鈴鐺移到標題列

- 小鈴鐺改放在標題列「🔁 檢查更新」的右邊（`#topbar` 內，緊接 `#topbar-update-btn`），沿用 `#topbar button` 的樣式（同尺寸、同間距）。紅圈數字相對鈴鐺右上角定位（`z-index:2`），不被相鄰按鈕遮住。鈴鐺 `white-space:nowrap`、`flex:0 0 auto`，視窗變窄時不換行、不擠掉其他按鈕。
- 找不到 `#topbar-update-btn` 時退回舊的浮動位置（右上角固定）。
- 面板改為貼在鈴鐺下方、靠右對齊鈴鐺開啟。
- 「試跑的方式」理解為：目前這顆鈴鐺（訊息中心的入口，先前是浮在右上角的試驗位置）。訓練頁的「試跑」按鈕不在本次範圍內，沒有改。

**真 Electron 驗證**（最大化後的桌面 1920×1200 實體像素，125% 縮放；截圖與量測由 `e2e_title.ps1` 與 `e2e_title.js` 產生）：

- 寬：標題列順序為 `深色`（主題）、…、`🔁 發現新版本`（檢查更新，藍色＋小紅點）、`🔔` 鈴鐺（紅圈「9」在右上角）、`本地proxy：127.0.0.1:56643`。鈴鐺與更新按鈕 top 相同（y=6）、高 24px，`elementFromPoint` 在鈴鐺座標命中 `fa-msg-bell`。
- 窄：把標題列壓到自然寬度的 78%，鈴鐺仍一行（高度與更新按鈕相同），更新按鈕寬度未被壓縮（101px），標題列高度不變（37.2px），其他按鈕完整可見。
- 截圖：`titlebar-wide.png`、`titlebar-narrow.png`（在 scratchpad，不進 git）。

**未驗證**：面板從標題列開啟後的實際位置（未截圖）；深色與淺色主題下紅圈的對比（目前只驗證深色主題）；窗寬更小於 1200 px 時的版面（只測到 78%）。

## 11. 第七輪（2026-12-02）：主題、標題列固定版面、查看所有訊息的對話框

- **主題**：訊息中心的顏色全部來自 CSS 自訂屬性 `var(--fa-msg-*)`，由 FA 的調色盤（`_getThemePalette`）映射到 `<html>`；`MutationObserver` 監看 `data-theme`，切換時只改屬性，面板與對話框不重建。紅圈用警示色變數（深色 `#f85149`、淺色 `#cf222e`，與 FA 的 worksheet 紅同一色票）。按鈕與晶片沿用聊天的建議晶片樣式（同樣的底色、邊框、999px 圓角、12px 字級）。
- **標題列**：`#topbar > * {flex-shrink:0}`；更新按鈕固定最小寬 112px；代理標籤固定寬 186px、超出省略；鈴鐺固定寬 38px。位置量測見下表。
- **查看所有訊息**：編輯器式的模態對話框（掛在 body）。標題列（標題、關閉）、工具列（搜尋、來源／類型／狀態／已讀篩選、全部標已讀）、左側列表（虛擬捲動、未讀粗體）、分隔線（拖曳，寬度記憶）、右側詳情（唯讀、等寬、行號、分頁虛擬渲染、上一頁／下一頁／跳到第 N 頁、來源與 replyTo、跳到被回應的那則）、底部狀態列。鍵盤：↑↓、Enter、Esc、Ctrl+F、Home／End、PageUp／PageDown、Alt+←→。
- **大段內容**：`addText` 不截行，10 MB 單則內容分成 7282 頁，只讀頁。
- **修正**：列節點改為絕對定位（之前以一般流排列，捲動後位置會錯）；列表與背景工作列在內容未變時不重寫節點；背景工作的進度條有軌道與填色；`beforeunload` 與 `_setRespondingState` 包裝只註冊一次。

**標題列座標（真 Electron，1522 px 視窗，50 分鐘內以 60 秒取樣）**：

| 時刻 | 修正前：更新按鈕 x／寬 | 修正前：鈴鐺 x | 修正後：更新按鈕 x／寬 | 修正後：鈴鐺 x |
|---|---|---|---|---|
| 0 s（檢查更新） | 1192／89 | 1295 | 1146／112 | 1272 |
| 61 s（發現新版本） | 1180／101 | 1295 | 1146／112 | 1272 |
| 241 s（視窗縮到 85%） | 975／101 | 1091 | 918／112 | 1044 |
| 600 s（恢復） | 1192／89 | 1295 | 1146／112 | 1272 |

修正後，更新按鈕標籤在「檢查更新」與「發現新版本」之間切換時，所有座標不動；視窗寬度改變時所有元件整體位移（右側對齊的正常行為）。背景工作、事件與未讀數在 11 分鐘內持續變動，鈴鐺與面板的位置與展開狀態沒有跑掉。

**查看所有訊息（真 Electron）**：開啟 360 ms（含動畫）；列表捲到底 0.4 ms；換頁平均 2.3 ms、最長 4 ms（10 MB 單則，7282 頁）；列表與內容同時只渲染 24 列與 19 行；對話框開著時 20 秒內的訓練事件（100 步工作）湧入，選取、捲動位置與搜尋字串全部保留；Esc 關閉後焦點回到鈴鐺；切換主題不重建對話框。

**未驗證**：分隔線與標題列的真實滑鼠拖曳（只測到 `setListWidth`、`dragBy` 的邏輯與寬度記憶）；對話框的 CSS resize 手勢；500 則：真 app 的 store 上限是 200（保留策略），500 則的虛擬渲染只在 node 測試驗證；選取列的樣式在截圖時沒有量到（查詢不到 `.sel`）；焦點陷阱（Tab 會跑出對話框，未實作）。

## 12. 第八輪：背景服務失敗的畫面處理（2026-12-02）

- 事件：已發布的 v629 顯示「未知｜步 0/0｜Error invoking remote method fa:trainsvc:list: Error: No handler registered…」。服務端根因由 w3 修；這裡修畫面端。
- **呼叫包裝**：`createTaskSource` 對 list／status／cancel／start／readEvents 統一包一層：例外與 `{ok:false}` 都轉成一行人話（`NO_PYTHON`→尚未設定執行環境、`SCRIPT_MISSING`→元件不完整、其他→尚未就緒或暫時無法使用）。代號留在 code 欄位給程式判斷。
- **原始錯誤去向**：只進主控台與一則 `source=system`、`name=診斷` 的訊息（summary 是人話，技術細節在內文）。同一錯誤只記一則，之後只計數（`window.FaTrainingFeedback.diagnostics()`）。
- **畫面**：服務不可用時，背景工作區只顯示「背景服務未載入（…）」一行與重試鈕；任務列隱藏，不顯示假資料。
- **輪詢退避**：失敗時間隔 = 固定間隔 × 2^失敗次數，上限 60 秒；成功或按重試後立即重設。
- **恢復**：服務回來後下一次輪詢自動顯示任務，狀態行隱藏，間隔回到固定值。
- **服務替換點**：畫面拿到的是轉接器，`window.FaTrainingFeedback.__setService／__clearService` 只給測試與真 app 檢查用。

**測試**：feedback_service 7/7（V1 原始錯誤不進畫面；V2 status／start／cancel 人話；V3 各代號；V4 退避遞增到上限；V5 恢復；V6 重試；V7 診斷去重與計數）。

**真 Electron**：以 `__setService` 讓服務丟出 `No handler registered`：面板只顯示「背景服務未載入（尚未就緒，重新啟動 app 後再試）」與重試鈕；使用者可見的面板文字不含 `Error invoking`／`No handler`／`fa:trainsvc`；假任務列 0 列可見；診斷訊息 1 則（同一錯誤計數 1 起）；60 秒內列表呼叫 3 次（固定間隔會約 60 次）；還原服務並按重試後顯示 19 列真實任務，狀態行隱藏。

**未驗證**：v629 的實際發布版本（w3 修好服務端之後才能看到正常列表）；診斷訊息在對話框內容頁會顯示技術細節（依規格，只在訊息中心的內文，不在面板或聊天）；w3 的 service 尚未恢復時的長時間行為（只做 60 秒觀察）。

## 13. 網頁版連線限制：不預先擋，失敗時說人話（2026-12-02）

範圍：網頁版（https 頁面）連到 `http://` 非本機位址或私有／內網位址（10.x、172.16–31.x、192.168.x、*.local）的模型端點。這不是訓練回饋的功能，但同一個 `floating-assistant.js` 的模型連線入口，所以記在這裡。

**現況與原因**
- 瀏覽器有兩道牆，前端繞不過：混合內容（https 頁面送 http 請求會被擋）與私有網路存取（需伺服器回 `Access-Control-Allow-Private-Network: true`）。
- 使用者可以在 Chrome 網站設定自行把「不安全的內容」與「區域網路存取」設為允許，所以前端**不能**預先拒絕請求（否則堵死這條路）。

**設計**
1. `faIsRestrictedTarget(url)`：只判斷「可能會被瀏覽器限制」的目標（https 頁面＋http 非本機、或私有／內網位址）。桌面版（有 `desktopAPI`）與 localhost 永遠不算受限。
2. `FaLlm.fetch` 照常送出請求，不再提前拒絕。
3. 只有請求失敗（TypeError／Failed to fetch／逾時）時，`faNetworkFailure` 才把原始錯誤換成一句人話，列三條出路：①在 Chrome 網站設定允許「不安全的內容」與「區域網路存取」；②伺服器開 HTTPS 並回 `Access-Control-Allow-Private-Network: true`；③改用桌面版。
4. 原始錯誤不進使用者可見文字，只進診斷訊息（同一錯誤去重，並印到主控台）。
5. 每個主機的受限失敗次數記在 `faRestrictedFails`。模型列測試（benchmark）照常送探測；若期間該主機受限失敗，列標「連線失敗（瀏覽器限制，見上方出路）」，不計為「不支援」，也不寫進工具支援快取。其他模型照測。
6. 桌面版與 localhost 的行為與之前完全相同。

**取捨**
- 前端不做任何「預判」，因為使用者的網站設定只有瀏覽器知道。代價是失敗時才會看到訊息，多一次失敗請求。
- benchmark 每個受限模型會送兩個探測（工具與讀圖）各一次，失敗即止，不重試。

**驗證**
- `scripts/mixed-content-guard.test.js`：13 項。以假 window／假 fetch 驗證：受限請求確實送出一次（呼叫次數＝1）；失敗訊息含三條出路且不含原始字樣；成功回 200 時原樣回傳；桌面版與 localhost 原樣拋出原始錯誤；benchmark 對受限模型照送探測並標「連線失敗」，同批其他模型照測拿到真結果。
- 尚未在真實 https 網頁上驗證（需使用者的 Chrome 網站設定與內網伺服器）。
