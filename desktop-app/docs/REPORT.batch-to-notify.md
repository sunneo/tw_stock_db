# 批次工作改接通知卡片：盤點與處置（REPORT.batch-to-notify）

使用者原話（2026-12-07）：「我建議所有批次的都要這樣做」。「這樣做」＝影片報告批次的做法：一張通知卡片，顯示第幾支／總數、目前階段，逐項狀態（成功、失敗附原因、跳過、進行中、排隊），結束給成功／失敗／跳過清單與輸出位置，可取消；不用狀態列、不只印在對話日誌。

## 一、盤點（程式碼為準；以下行號以本次 commit 前的 `renderer/src/floating-assistant.js` 為準）

「批次」定義：一次處理多個檔案或多筆項目的指令與工具。

| # | 名稱 | 入口 | 現在用什麼回報進度 | 是否已用 fa.notify | 處置 |
|---|---|---|---|---|---|
| 1 | 影片報告（多檔、資料夾） | `/media-transcribe-videos`；工具 `video_report`（`floating-assistant.js` 的 `registerOptional('video_report')`）；批次核心 `renderer/src/media/video_report_batch_core.js` 的 `runBatch` | 卡片（前次已接）：開始→逐檔 running＋階段文字；結束→逐檔 ok／failed／skipped | **是** | 本次補：卡片加「取消」（不再開始新的一支，未開始的列跳過「已取消，未執行」，卡片狀態 canceled）。`runBatch` 新增第 4 參數 `shouldStop`。**已改接** |
| 2 | 批次分析（`runBatchSubAgents`，給 `batch_process_items`、`analyze_large_file` 用） | `floating-assistant.js` `runBatchSubAgents`（約 175588） | 狀態列 `_log`（`↻ 批次分析進度 n/N`）＋對話日誌 | 否 | 改用 `FaNotifyBatch.run`（`renderer/src/notify/notify_batch.js`）。狀態列不再顯示進度；卡片可取消（同停止語意）。**已改接** |
| 3 | 音樂庫辨識（歌詞轉錄、擷取）佇列 | `renderer/src/musiclib/musiclib_core.js`（佇列 `q`、`emit()`，約 412–610）；畫面 `musiclib_ui.js` | 音樂庫自己的佇列面板（暫停、續跑、重試、進度） | 否 | **未改接**。原因：它已有自成一套的佇列（暫停／續跑／重試語意與 fa.notify 不同），且畫面在音樂庫面板內；要改需先決定「面板保留、卡片鏡射」還是「整個搬到卡片」，會改變音樂庫既有操作，超出本次「只改回報方式」的範圍。待領導決定。 |
| 4 | /edit-video 工作佇列 | `renderer/src/video/video_jobs.js`（純狀態機，54 行）；接線 `floating-assistant.js` 約 75801、`video_edit_ui.js:772` | 專案內任務清單（`TwVideoJobs`） | 否 | **未改接**。原因：是任務清單而非批次回報出口；並未顯示逐項進度文字。待領導決定是否鏡射到卡片。 |
| 5 | 訓練工作背景輪詢（訊息中心併入後） | `floating-assistant.js` TRAINFB-WIRE 區塊 `startTaskLoop` | 通知卡片（`train-task-<jobId>`） | 是 | 已在 `REPORT.one-notify-center.md` 完成，不重做。 |
| 6 | 燒字幕 `burn_subtitles` | 工具（`floating-assistant.js` 約 1788 行說明）；進度在狀態列 `_log` 百分比（REPORT.notify-center 記為約 121402） | 狀態列 | 否 | **不是批次**（一次一支影片）→ 未改接。屬單項長工作；待領導決定是否也走卡片（單項卡片）。 |
| 7 | 合成影片 `compose_video` | 工具；進度在狀態列（每 30 幀，REPORT 記為約 121767） | 狀態列 | 否 | **不是批次**（一次一支）→ 未改接。同上。 |
| 8 | 離線模型分片下載（`.fatrain` 分片逐一核對 sha256） | `floating-assistant.js` 約 7363 行註解、`fetchBuiltin`；狀態列 `_log` | 狀態列一行（REPORT 記為約 162744） | 否 | **未改接**。原因：是「一個模型的多個分片」而非多項目批次；且分片數由模型決定。待領導決定。 |
| 9 | 下載並測試 | `#fa-dl-card`（`_dlCardRender` 約 165199、`_dlPaint` 約 165235） | 右下角專用卡片（只能一個任務） | 否（自成卡片） | **未改接**。單任務，不屬批次；卡片樣式與 fa.notify 不同。待領導決定是否併入通知中心。 |
| 10 | 離線訓練器背景整理 | 狀態列 `_log`（REPORT 記為約 126606） | 狀態列 | 否 | **未改接**。未重新查證行號與是否為批次；列為待查。 |
| 11 | 語音輸入辨識 | 狀態列錯誤文字（REPORT 記為約 167659） | 狀態列 | 否 | 不是批次（短任務）→ 未改接。 |

### 未盤點（本次沒有時間逐一查證，明確列出）

- `/media-*` 其他批次指令（例如 `/media-compose-midi` 之外的媒體批次）：只看到 `video_report` 這一支；其餘未逐一查。
- 文件批次（`docgen`）、訓練評量批次（`eval/`）、程式碼批次修改（`coding_patch_tool` 的 dry_run／apply 是單一腳本，不是逐項進度）：未查證進度出口。
- 模型批次下載（多個模型一次下載）：未查到對應入口。

## 二、共用小工具

- `renderer/src/notify/notify_batch.js`（UMD，純函式，無 DOM）：`FaNotifyBatch.run({notify, id, source, title, items, run, skip?, describe?, concurrency?, isStopped?, actionId?})` → `Promise<{ok, failed, skipped, cancelled, id}>`。
  - 內部用 `notify.start／setItem／update／finish／fail／cancel`。
  - 單項失敗只記錄，不影響其他項。
  - 取消：卡片「取消」按鈕或 `isStopped()` → 不再認領新項目；已在跑的自然結束；未跑的標為跳過（「已取消，未執行」）；卡片狀態 canceled。
  - 全部失敗 → `fail`（附第一個原因）；否則 `finish`（成功／失敗／跳過統計）。
  - 沒有 `notify` 或缺方法就丟錯（不退回狀態列，符合使用者規則）。
- 嵌入：`scripts/embed-notify.js` 多嵌一段 `FaNotifyBatch`（`NOTIFY` 標記區塊內）。
- 測試：`renderer/src/notify/notify_batch.test.js`（8 項：成功／失敗附原因／跳過統計、失敗不影響其他、全部失敗、取消、外部停止、並行度上限、缺 notify 丟錯、物件項目）。
- 影片報告的取消：`video_report_batch_core.test.js` 新增 1 項（shouldStop 之後的檔案列跳過）。

## 三、改接的內容

| 批次 | 改動 | 檔案 |
|---|---|---|
| 批次分析 | 改用 `FaNotifyBatch.run`；`results` 格式不變（`{item, verdict}`，未執行補「[已停止，尚未執行]」）；`_log` 進度移除 | `renderer/src/floating-assistant.js`（`runBatchSubAgents`） |
| 影片報告 | 卡片加「取消」；取消時結束為 canceled；`runBatch` 支援 `shouldStop` | `renderer/src/floating-assistant.js`（`/media-transcribe-videos` 分支）、`renderer/src/media/video_report_batch_core.js`（`runBatch`） |

## 四、驗證

（見本次回報；數字以實測為準，下面由 commit 後補上。）

## 五、未完成與待決定

1. 音樂庫辨識佇列、/edit-video 工作佇列：未改接（見第一節原因），需領導決定方向。
2. 燒字幕、合成影片、離線模型分片下載、下載並測試卡片、離線訓練器背景整理：不是批次或未確認是批次，未改接；若要求「單項長工作也走卡片」需另外決定。
3. 未盤點的批次（第一節「未盤點」）。
4. 建置產物（`renderer/floating-assistant.js`、`.min.js`、`update-manifest.json` 等）：本次重建，未發布、未 push。
