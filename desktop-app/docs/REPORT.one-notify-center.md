# 訊息中心與通知中心合併：只留一個入口（REPORT.one-notify-center）

## 一、現況查證（以程式碼為準）

使用者回報（2026-12-07 原話）：「訊息中心跟通知中心是兩個一樣的，但我卻在畫面上看到兩個，請保留一個就好。」

畫面上確實有兩顆鈴鐺、兩個面板，各自來源如下：

| | 通知中心（保留） | 訊息中心（併入後移除入口） |
|---|---|---|
| 來源程式 | `renderer/src/notify/`（`notify_core.js`、`notify_ui.js`、`notify_host.js`），嵌在 `floating-assistant.js` 的 `NOTIFY` 區塊 | `renderer/src/training-bridge/feedback_core.js` 的 `createMessageCenter`／`createMessageDialog`，接線在 `floating-assistant.js` 的 `TRAINFB-WIRE` 區塊 |
| 鈴鐺 | `FaNotifyMount` 掛到 `#topbar-update-btn` 後面（`data-fa-notify="1"`） | `mountUi` 另掛一顆（`fa-msg-bell`，緊接在鈴鐺之後） |
| 面板 | 卡片式：進行中置頂、進度條、子項、動作按鈕、全部標已讀、清除已完成 | 兩區：「訊息」（虛擬列表＋詳情分頁）、「背景工作」（進度、失敗原因、取消） |
| 誰往裡寫 | 影片報告（`video_report_inapp_core.js` 的 `makeRunNotifier`）；`fa.notify.start/update/setItem/finish/fail` | 訓練回饋器（`FaTrainingFeedback.push`，訓練事件 → 訊息庫）；背景工作由 `createTaskSource` 輪詢訓練服務 |
| 儲存 | `localStorage` `fa_notify_v1`（上限 100 筆） | `localStorage` `fa.trainingMessages.v1`（訊息庫，分頁存放，上限 200） |
| 桌面通知 | 有：視窗不在前景時送系統通知（`desktop.notify`） | 無 |
| 已讀 | 面板開啟時全部標已讀 | 訊息逐則或全部標已讀 |

### 功能差異（逐項）

| 功能 | 通知中心 | 訊息中心 | 處置 |
|---|---|---|---|
| 未讀數角標 | 有 | 有 | 保留通知中心的 |
| 背景工作進度與取消 | 有（卡片＋動作按鈕） | 有（列表） | 背景工作改寫成通知卡片，取消改為卡片動作 |
| 失敗原因 | 有 | 有 | 沿用 `fail(id, reason)` |
| 系統（桌面）通知 | 有 | 無 | 保留（訊息中心的新訊息會因此也會跳系統通知） |
| 完整內容分頁閱讀（每頁 1500 字，`read_training_page` 與 AI 共用） | 無 | 有 | **併入**：卡片「查看完整內容」開「全部訊息」對話框（沿用 `createMessageDialog`） |
| 訊息列表的虛擬捲動、搜尋篩選 | 無 | 有 | 留在「全部訊息」對話框（不另做） |
| 卡片卻沒有的：訊息來源分類（訓練服務／AI／使用者／系統） | 無 | 有 | 留在「全部訊息」對話框（資料仍在訊息庫） |

## 二、做了什麼

1. **保留通知中心為唯一鈴鐺與面板。** 訊息中心不再建鈴鐺、不再建面板（`mountUi` 只留「全部訊息」對話框）。
2. **訓練回報 → 通知卡片。** 訊息庫每一則訊息鏡射成 `id = train-msg-<msgId>`、來源「訓練回報」、已完成狀態的卡片；動作「查看完整內容」開全部訊息對話框。
3. **背景工作 → 通知卡片。** 每 2 秒輪詢訓練服務（只在有背景服務時）；`id = train-task-<jobId>`，進行中可取消（動作「取消」送到服務的 cancel），完成、失敗（附原因）、取消各自對應卡片狀態。上次中斷（重新載入後變「已中斷」）的卡片，遇到仍在跑的工作會重建。
4. **已讀雙向同步。** 通知卡片標已讀 → 訓練回報已讀（聊天區那一行的未讀數同步降）。
5. **儲存不動。** 訊息庫（`fa.trainingMessages.v1`）與 AI 的 `read_training_page` 完全不改；舊版使用者的歷史訊息仍在，只是改由通知卡片顯示入口（卡片是新寫進 `fa_notify_v1` 的）。
6. **舊 API 轉接。** `window.FaTrainingFeedback.openMessageCenter()` 與 `messageCenter()` 保留，都轉到通知中心面板（`messageCenter()` 回傳 `{open, close, isOpen, dialog}`）。`window.faNotifyUi` 新增，給轉接用。
7. **聊天區那一行**（「訓練回報：N 則新訊息」）不變，點擊仍開面板（現在開的是通知中心）。
8. 「訊息中心」字樣在使用者看得到的 aria-label 與對話框標題都改掉（`feedback_core.js`）。

### 檔案

| 檔案 | 變更 |
|---|---|
| `renderer/src/floating-assistant.js` | TRAINFB-WIRE 區塊：移除鈴鐺與面板、新增 `linkMirror`／`mirrorMessages`／`mirrorTasks`／`syncReadBack`／`startTaskLoop`；舊名稱轉接 |
| `renderer/src/training-bridge/feedback_core.js` | 使用者看得到的字樣改成通知中心／訓練回報（嵌入到 `FA_TRAIN_FB_SRC`） |
| `renderer/src/notify/notify_host.js` | 暴露 `window.faNotifyUi`、`host.notifyUi`（嵌入到 `NOTIFY` 區塊） |
| `renderer/src/training-bridge/feedback_wire.test.js` | R6 改為「不再有第二顆鈴鐺」；新增 N1（鏡射＋已讀同步＋舊名稱）、N2（背景工作取消／完成／重建） |
| `renderer/src/training-bridge/feedback_ui.test.js` | L2、U3 改為驗證新行為（沒有訊息中心鈴鐺、接線區塊沒有內嵌顏色） |

## 三、驗證結果

### 單元測試（node，實測）

- `notify/notify_core.test.js` 11/11、`notify/notify_ui.test.js` 6/6
- `training-bridge/feedback_core` 18/18、`feedback_dialog` 14/14、`feedback_service` 7/7、`feedback_store` 51/51、`feedback_ui` 10/10、`feedback_wire` 19/19（含新增 N1、N2）
- `scripts/embed-closure-check.test.js`（50 個嵌入區塊全部通過）、`scripts/offline-gate-embed.test.js` 9/9

### 建置

- `node build-assistant.js` exit 0；產物 `renderer/floating-assistant.js`、`.min.js`、`update-manifest.json`、`web-lazy/*` 已更新。

### 網頁版端到端（Claude in Chrome，本機最小測試頁，不用台股站）

測試頁放在 `E:\Temp\fa-notify-merge-test\`（不在 repo），只載入建置後的 `floating-assistant.js`，用 `FaNotifyMount` 與 `FaTrainingFeedback.attach` 掛上，與 bootstrap 同順序。

- 標題列：`#topbar` 內只有 **1 個鈴鐺**（`通知`／通知中心）；訊息中心的鈴鐺數 = 0。
- 注入一則訓練評量事件 → 通知面板出現卡片「訓練回報／評量 A組：0.912（通過）／完成」，並有「查看完整內容」按鈕。
- 另外用 `fa.notify.start` 建一張進行中的測試卡片 → 同一個面板出現。
- 開啟面板後：兩張卡片皆標已讀；訓練回報未讀數由 1 降為 0（已讀雙向同步）。
- 舊名稱 `openMessageCenter()` 開的是同一個通知面板（`isOpen()` = true）。
- 截圖：面板與唯一鈴鐺可見（截圖由工具存於 Claude 的對話附件，未放進 repo）。

### 沒驗到的

- 真桌面版（Electron）未驗證，依指示不跑桌面版。
- 「查看完整內容」的對話框開啟只由單元測試（N1 呼叫 `run()` 不丟錯）覆蓋，沒在 Chrome 裡點一次。

## 四、未完成與已知缺口

- **舊的訊息中心鈴鐺 CSS 保留**（`index.html` 與 `MSG_CSS` 內的 `.fa-msg-bell`）：樣式表仍有，但不再有元素使用；刪除要連同 `feedback_ui.test.js` 的 L2 與 CSS 測試一起改，本次不動（避免擴大範圍）。
- （已補）「查看完整內容」現在開到該則：`createMessageDialog` 新增 `openAt(id)`，找不到時只開啟並回傳 false。
- （已補）通知面板標頭固定有「全部訊息」按鈕（每次重畫都有，空通知時也有），開同一個對話框；訊息庫為空時對話框顯示「目前沒有訊息」。網頁版測試頁（port 8766，Chrome）實測：按鈕存在、點了開對話框、空庫顯示空狀態、卡片「查看完整內容」選到指定那則（截圖存於對話附件）。
- **舊的背景工作進度改由 2 秒輪詢更新**（原訊息中心面板為 1 秒）。取消的延遲與原本相同（等服務回覆）。
- **真桌面版未驗證。** 本次只在網頁版最小測試頁驗證；桌面版的鈴鐺位置與系統通知未實測（依使用者指示不跑桌面版）。
- **`scripts/embed-code-ui.js` 在這個 worktree 無法整支執行**：缺 `renderer/src/gpu/kernel_gen.js`（該檔沒有被 git 追蹤）。本次改用只重嵌 `FA_TRAIN_FB_SRC` 的一次性腳本（已驗證現有字面值＝HEAD 版本後才覆寫）。這是既有的問題，與本次改動無關。

## 五、提交

- 來源變更：commit `e2423fa52`（訊息中心併入通知中心）。
- 建置產物（`renderer/floating-assistant.js`、`renderer/floating-assistant.min.js`、`renderer/update-manifest.json` 等）：見最後一則提交。
- 未 push、未發布。
