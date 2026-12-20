# 排程器（DESIGN.schedule）

使用者原話（2026-12-20）：排程執行的結果用一個獨立的對話維護、要標記是排程器執行的；要有地方看得到排程；排程用對話新增、修改、取消；同一任務前一次還在跑時到點，可以選擇 skip 並留 log；可以是沒有結束時間的重複排程；排程畫面看得到下一次觸發時間與上一次觸發時間。

## 分層

- `renderer/src/schedule/schedule_core.js`：純函式核心（UMD，不碰 DOM）。時間規則、下一次觸發計算、重疊策略、結束條件、任務與紀錄的存檔格式。
  - 測試：`renderer/src/schedule/schedule_core.test.js`（node 直接跑，已加入 `scripts/run-core-tests.js`）。
- `renderer/src/floating-assistant.js` 的排程接線（方法在 `_schedEngine` 到 `_schedRefreshPanel` 一段）：
  - `_schedTick`：每 30 秒檢查一次到點（`_schedStart`）。
  - `_schedRunJob`：到點開一個獨立對話（`_schedCreateChat`，標題前綴「⏰」、chat entry 帶 `scheduled: {jobId, scheduledFor}`，開頭訊息說明是排程器執行），用 `_chatRunner(ctx).executeChat` 在背景送出 prompt（開頭加「【排程器執行】」）。跑完呼叫 `finish` 記下成功或失敗。
  - 對話工具（直接用 `register_openai_tool`，根層級可見，不掛在領域下）：`schedule_add`、`schedule_list`、`schedule_update`（含暫停／恢復 `enabled`）、`schedule_cancel`、`schedule_open_panel`。
  - 排程畫面：`_schedOpenPanel` 的浮層，列出每個排程的狀態、上一次觸發、下一次觸發、次數、重疊策略，可暫停、恢復、取消，下面是最近紀錄（含「跳過」）。
- 存檔：`localStorage` 鍵 `fa_schedule_v1`。
- 嵌入：`scripts/embed-code-ui.js` 的 `SCHEDULECORE-BEGIN/END` 區塊 → `FA_SCHEDULE_CORE_SRC`。改核心要跑 `node scripts/embed-code-ui.js`，再 `node build-assistant.js`。

## 遠端來源（2026-12-20 追加）

- 使用者原話：如果是遠端來的任務要求排程，產生的對話也要被分享出來。
- 判斷：`schedule_add` 執行時，看正在執行的對話。對話本身是遠端來的（`entry.remote`），或它是來自遠端的排程的執行對話，就把來源（`origin: {fromId, fromName}`）記在排程上。純函式在 `schedule_core.js`：`originFromEntry`、`shouldShareRun`，測試在 `schedule_core.test.js`。
- 分享：來源是遠端的排程，每次執行開的對話設 `shared: true` 並呼叫 `_rgPushChats()`，沿用既有的對話分享機制（群組成員都能看到、接著對話）。本機建立的排程 `shared` 為 false，行為不變。
- 沒有群組時 `_rgPushChats` 不做事；旗標還在，群組連上後清單會帶出去。

## 語意

- 時間用本機時間；spec 種類：`once`、`interval`（每 n 分鐘，從 startAt 起）、`daily`、`weekly`（0＝週日）。
- 沒有 `endAt`、`maxRuns` ＝ 無限重複。
- `overlap`：`skip`（預設）前一次還在跑就跳過，並寫入紀錄；`parallel` 照跑。
- 錯過的時間不補跑：到點檢查只觸發一次，下一次從現在算起。
- 執行中被重新載入（App 關掉）的任務標為 `interrupted`，不自動續跑。

## 平台限制（照實說）

- 桌面版與網頁版都是靠頁面的計時器觸發，所以 App 或分頁要開著才會跑；關掉就不跑、不補跑。
- 網頁版分頁在背景時，瀏覽器可能節流計時器，觸發時間可能晚於設定（分鐘等級）。
- 排程沒有接系統的工作排程器，沒有開機自動喚起。

- 沒開對話清單（`chatList`）的宿主頁面不提供排程工具也不啟動計時器，例如台股網頁。

## 尚未做

- 排程對話目前沒有連回排程的「上次執行對話」連結（只能從對話清單的「⏰」標題找）。
- 面板與到點觸發已在本機 Chrome 用建置出的引擎驗過；桌面版實機與分享推送尚未驗。
