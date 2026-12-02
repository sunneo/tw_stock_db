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
