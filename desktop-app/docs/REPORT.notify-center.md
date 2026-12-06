# 通知中心：現況查證與介面（REPORT.notify-center）

分支：`claude/notify-center-6bece5`（工作樹內的 desktop-app 資料夾）。這份文件是查證結果（每項附檔案與行號，行號以 2026-12-06 當天的 `renderer/src/floating-assistant.js` 為準）。

## 一、現況查證（先看，不猜）

### 1. 長工作目前怎麼回報進度（要統一的對象）

| 功能 | 進度出口 | 位置 | 備註 |
|---|---|---|---|
| 影片報告（`/media-transcribe-videos`、`transcribe` 批次） | 狀態列 `_log`＋結果 `formatSummary` 文字 | `floating-assistant.js` 約 119802（開始）、批次 adapter `renderer/src/media/video_report_batch_core.js:79` `runBatch(items, run, onProgress)` | 已改（見第三節）：進度與結果改走 fa.notify；`runBatch` 的 `onProgress` 呼叫端原本沒傳，逐檔進度原本就沒有顯示出來 |
| 燒字幕 | 狀態列 `_log` 百分比 | `floating-assistant.js:121402` | 未改 |
| 合成影片 | 狀態列 `_log` 百分比（每 30 幀） | `floating-assistant.js:121767` | 未改 |
| 語音輸入辨識 | 狀態列 `_log` 錯誤文字 | `floating-assistant.js:167659`、`:167666` | 未改（短任務） |
| 批次分析進度 | 狀態列 `_log`（`↻ 批次分析進度 n/N`） | `floating-assistant.js:173358` | 未改 |
| 離線模型靜默下載 | 狀態列 `_log` 一行 | `floating-assistant.js:162744` | 未改 |
| 下載並測試 | 右下角卡片 `#fa-dl-card`（只能一個任務） | `_dlCardRender` `floating-assistant.js:165199`、`_dlPaint` `:165235` | 沒有通用化；`docs/HANDOFF.webnn-infer.md:656` 寫的最小做法就是這張卡 |
| 離線訓練器背景整理 | 狀態列 `_log` | `floating-assistant.js:126606` | 未改 |
| 訓練結果回饋（訓練工作） | 既有「訊息中心」：右上角鈴鐺＋面板（訊息＋背景工作，每秒輪詢） | `floating-assistant.js` 5021–5274（TRAINFB-WIRE 區塊）；鈴鐺掛在 `#topbar-update-btn` 後面（約 5204） | 這是已存在的通知面板，只綁訓練事件，影片報告沒有接上 |
| /edit-video 工作佇列 | 專案內的任務清單（`TwVideoJobs`） | `renderer/src/video/video_jobs.js`（54 行，純狀態機）；接線 `floating-assistant.js:75801`、`renderer/src/video/video_edit_ui.js:772` | 有佇列與狀態，但不是全域通知出口 |
| 音樂庫辨識（歌詞轉錄、擷取） | 音樂庫自己的佇列與進度（`st.progress`、`emit()`） | `renderer/src/musiclib/musiclib_core.js:412`、`:432`、`:498`、`:546`；畫面 `musiclib_ui.js` | 自成一套，未接全域 |

### 2. 其他既有類似物

- **狀態列**：`FloatingAssistant._log(msg)`，`floating-assistant.js:173744`，寫進 `#ai-status-log`（`:173515`），只在目前對話可見時才寫。是短文字，不適合長工作。
- **桌面版系統通知**：查無。`renderer/`、`main-ext.js`、`preload.js` 內搜 `Notification` 為 0 筆。
- **勿擾／靜音設定**：`main-ext.js`、`preload.js`、`renderer/bootstrap.js` 內搜 `勿擾`、`靜音`、`dnd`、`mute` 為 0 筆，所以目前沒有可以尊重的既有設定；本次只新增「系統通知」開關（localStorage，預設開）。
- **熱更新規則**：主行程模組只能放頂層 `*.js`，`preload.js` 走「下次啟動」；`main.js` 不動（`desktop-app/DESIGN-liveupdate.md` 第 20–21 行）。
- **嵌入機制**：`renderer/src/floating-assistant.js` 是原始碼，`build-assistant.js` 壓縮成 `renderer/floating-assistant.js`（與 `.min.js`）。嵌入腳本用標記區塊（`scripts/embed-code-ui.js` 的 `embed(...)`、`scripts/embed-news-digest.js` 的 NEWSDIGEST 做法）。

### 3. 本次已做

- 影片報告的 `/media-transcribe-videos` 開始處（`floating-assistant.js` 約 119802 行）：開始、完成、失敗都改用 `this.notify`（fa.notify）；完成時把逐檔結果（成功、略過、失敗附原因）寫進通知的子項清單；沒有通知中心時才退回 `_log`。
- 影片報告的解析器與 `execute()` 內部沒有動（另一位工作者在改解析器，`execute` 在嵌入的影片報告區塊內）。逐檔進度（`progress.current`、`setItem` 開始）要由影片報告分支在 `execute` 的每一檔接上去，介面已經齊了。

## 二、設計與檔案

| 檔案 | 內容 |
|---|---|
| `renderer/src/notify/notify_core.js` | 純函式核心（UMD，無 DOM）：`create({now, store, max})`，介面見下節 |
| `renderer/src/notify/notify_ui.js` | 畫面：鈴鐺（進行中顯示進度角標，否則顯示未讀數）、面板（進行中置頂、進度條、第幾個、預估剩餘、完成與失敗、細項展開、動作按鈕、全部標已讀、清除已完成）；畫面更新節流 250 毫秒；子項一次只建 50 筆，按「載入更多」才加；系統通知只在視窗不在前景時送 |
| `renderer/src/notify/notify_demo.js` | 工程用示範來源：10 個子項（7 成功、2 失敗附原因、1 略過），只在工程用入口出現（`localStorage.fa_notify_dev='1'` 或網址加 `?notifydemo=1`） |
| `renderer/src/notify/notify_host.js` | 宿主接線：`window.FaNotifyMount(fa)` 建立核心（存 localStorage `fa_notify_v1`，上限 100 筆）、掛鈴鐺到 `#topbar-update-btn` 後面、設 `fa.notify` 與 `window.faNotify` |
| `renderer/src/notify/*.test.js` | 單元測試（核心 11 項、畫面接線 6 項，假 DOM） |
| `scripts/embed-notify.js` | 把上面四個檔嵌進 `renderer/src/floating-assistant.js` 的 `NOTIFY-BEGIN/END` 標記之間（只改這一段，可重複執行） |
| `renderer/bootstrap.js` | `window.fa = fa` 後一行呼叫 `FaNotifyMount(fa)` |
| `main-ext.js` | IPC `fa:notify:show`：`Notification` 送出，點擊時把視窗拉到前景並送 `fa:notify:click` |
| `preload.js` | `desktopAPI.notify({title, body, tag})`、`desktopAPI.onNotifyClick(cb)` |

### fa.notify 介面（給各功能共用）

```
fa.notify.start({ id, source, title, stage?, progress?:{current,total}, items?:[{key,label}], message?, actions?:[{id,label,run}] }) -> id
fa.notify.update(id, { stage?, message?, progress?, items? })
fa.notify.setItem(id, key, { status: 'queued'|'running'|'ok'|'failed'|'skipped', detail? })
fa.notify.finish(id, { message? })   fa.notify.fail(id, reason)   fa.notify.cancel(id, message?)
fa.notify.list()  fa.notify.get(id)  fa.notify.summary(id)  fa.notify.percent(id)
fa.notify.estimateRemainingMs(id)    fa.notify.invokeAction(id, actionId)
fa.notify.markRead(id?)  fa.notify.remove(id)  fa.notify.clear({finishedOnly})  fa.notify.subscribe(fn)
```

- 同一個 `id` 重複 `start` 或 `update` 只更新同一筆（不會新增）。
- 狀態：queued → running → done／failed／canceled；重新載入時仍在跑的變成 `interrupted`（不續跑）。
- 保留上限 100 筆，超過時丟最舊的已結束項目（進行中的不丟）。
- 預估剩餘時間：只用已結束子項的實際耗時平均，樣本少於 3 筆就不顯示（畫面寫「樣本不足，暫不顯示」）。
- 動作的回呼只存在記憶體；重新載入後 `invokeAction` 回 `{ok:false, error}`，畫面會顯示原因。

## 三、驗證結果

| 項目 | 結果 |
|---|---|
| `notify_core.test.js` | 通過 11 項（同一筆更新、狀態轉移、子項統計、保留上限、存檔與中斷、未讀數、預估剩餘樣本門檻、動作與重載、訂閱、清除） |
| `notify_ui.test.js`（假 DOM） | 通過 6 項（鈴鐺角標、面板內容、850 項分頁只建 50 項、系統通知只在不在前景時送且可關閉、200 次更新只排一次重畫、示範 10 項跑完計數 7/2/1） |
| 嵌入區塊載入（`vm` 沙箱） | `FaNotifyCore`、`FaNotifyUi`、`FaNotifyDemo`、`FaNotifyMount` 都是函式 |
| 語法檢查 | `floating-assistant.js`（`new Function`）、`main-ext.js`、`preload.js`、`renderer/bootstrap.js`（`node --check`）通過 |
| **真桌面版（Electron、獨立 user-data-dir、換埠）** | **未驗證**：`E:/Temp/fa-measure.lock` 存在、他人持有，依規定不刪鎖，本次沒有啟動真桌面版 |
| **系統通知實際出現在桌面** | **未驗證** |
| **網頁版（Chrome）面板** | **未驗證**：沒有起本機伺服器 |
| 重新載入後記錄還在 | 以單元測試驗證（存檔與重載），真頁面未驗證 |

## 四、未完成與已知缺口

1. **兩個鈴鐺**：右上角既有「訊息中心」（訓練回饋，`floating-assistant.js` 5021–5274）與本次新增的通知中心各一個鈴鐺。合併需要把訓練回饋的背景工作改接到 fa.notify，風險高，本次沒做，留給領導決定。
2. **影片報告逐檔進度**：`execute()` 內沒有呼叫 `setItem`／`update(progress)`；屬於影片報告分支（解析器那支）的範圍，介面已齊。
3. **其他長工作**（燒字幕、合成、離線模型下載、批次分析、音樂庫、下載並測試卡片）尚未改接，見第一節表格。
4. **網頁版載入路徑**：`web/` 的 index 不在本工作樹的 desktop-app 內，網頁版是否會載入 `bootstrap.js` 與嵌入區塊未查證；網頁版的系統通知走瀏覽器 Notification 退路，且只在使用者已授權時才用。
5. **建置產物**：`renderer/floating-assistant.js` 與 `.min.js` 還沒用 `build-assistant.js` 重產；發布前要重跑。`update-manifest.json` 的雜湊也需要由發布流程更新（本次不發布）。
6. **實機驗證**：見第三節，全部未驗證。

## 五、提交

- `9450df57a` 通知中心核心、畫面、示範、宿主接線、桌面版 IPC。
- `17cd9e69b` 階段文字（stage）；影片報告入口改用 fa.notify。
