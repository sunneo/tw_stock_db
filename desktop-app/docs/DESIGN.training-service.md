# 設計：訓練背景服務（training-service）

狀態：L1 完成（服務核心＋事件日誌＋IPC 薄包裝＋測試＋20 步真擴散煙霧測試）。最後更新：2026-12-02。
範圍：只動 `desktop-app/training-service/`（新）與 `main-ext.js` 一行接線；不動 `floating-assistant.js`、`training-bridge/feedback_core.js`、`preload.js`。

## 0. 現況（讀程式得到的事實）

- **擴散訓練腳本**：`renderer/src/studio-lib/python/diffusion_port.py`。CLI：`--run-dir --data --steps --seed --pred --beta --lr --batch --T --ckpt-every`。
  - stdout 每 100 步印 JSON 行 `{"event":"step","step":N,"loss":L}`，續訓時印 `{"event":"resume",...}`；沒有 done 事件（正常結束即 exit 0）。
  - 自動續訓：run-dir 內有 `step########` 就從最新的接續；設定指紋不符時 `load_ckpt` 丟 `ValueError`（拒絕續訓，行程非零退出）。
  - 檢查點保留最近 2 份（`prune`）。
- **行程管理**：主行程的 `main-ext.js` 沒有擴散訓練的行程管理（grep 無 `diffusion`）。LoRA 與原生推論已有各自的 spawn（`main-ext.js` 內的 `spawn`、`taskkill /pid … /T /F`，見 main-ext.js 約 383–411 行）。擴散訓練目前由渲染端（studio-lib）啟動，這裡沒有逐一追蹤。
- **訓練回饋（不改）**：`renderer/src/training-bridge/feedback_core.js` 的 `summarize(events)` 接受 `{kind, step, total, loss, evalName, score, passed, message, logPath, partial}`，與本服務的事件格式對齊（見第 3 節；煙霧測試的事件直接餵入已驗證）。

**缺口**
1. 訓練沒有與畫面／對話解耦：關掉頁面，行程與進度就沒有人接。
2. 沒有佇列、沒有「一次一個」、沒有去重；同一個 run-dir 可能被兩次啟動互相覆寫檢查點。
3. 沒有心跳與狀態檔；app 重啟後不知道哪些工作還在跑。
4. 子行程輸出沒有上限；事件流（給訊息中心與 AI）沒有分頁讀取格式。
5. 續訓的設定不符檢查只在 python 端（行程啟動後才失敗）。

## 1. 方案

```
renderer / 訊息中心 / AI
        │  fa:trainsvc:*（ipc.js 薄包裝，主行程）
        ▼
   service.js  ── 佇列（maxRunning=1，maxQueue=20）、狀態（state.json，原子寫）、心跳、逾時、取消、重啟後找回
        │  spawn(python, args)；stdout → jobs/<id>/stdout.log（檔案，不是管線）
        ▼
   python diffusion_port.py（或測試用 fake-train.js）
        │  服務以有上限的分段讀取 stdout.log → 逐行過濾（只收白名單 JSON 事件）
        ▼
   event-log.js  ── jobs/<id>/events/events.jsonl（append-only，單行上限，單檔輪替，事件數上限）
```

**為什麼 stdout 寫檔而不是管線**：app 重啟後子行程若還活著，仍能從檔案尾端接續讀（重新接上），管線會斷。代價是子行程可以寫很大的檔；所以服務對原始位元組有硬上限（預設 64 MB，超過就殺行程、標失敗）。

**取消與逾時**：Windows 用 `taskkill /pid X /T /F` 整棵殺掉，之後 `pidAlive` 確認；其他平台 `SIGKILL`。結束狀態與事件在殺完之後才寫，冪等（`finished` 旗標）。

**續訓守門**（在服務端先擋，不等 python）：
- `runDir` 有檢查點且沒設 `resume:true` → 拒絕（`CHECKPOINT_EXISTS`），避免 python 自動接續造成的誤會。
- 設 `resume:true` 且 `runDir/service-config.json` 的設定雜湊與新工作不符 → 拒絕（`CONFIG_MISMATCH`）。雜湊不含 `steps`／`timeoutMs`／`resume`（續訓可以加步數）。
- python 端的指紋檢查仍是第二道防線。

**重啟後找回**（`recover`）：掃 `jobs/*/state.json`。
- 狀態 `queued` → 重新排隊。
- 狀態 `running` 且 pid 還活著 → 重新接上（從 stdout.log 目前的尾端開始讀；重啟前沒讀到的輸出不補）。
- pid 已不在 → 步數達到總數就標 `done`，否則標 `lost`（「退出碼未知」；`lost` 不是 `failed`，見 §2.1）。

## 2. 介面

| 函式 | 回傳 | 備註 |
|---|---|---|
| `start(job)` | `{ok,id,state,duplicate?}` 或 `{ok:false,code,message}` | job 欄位白名單，型別與範圍全檢查；id 省略時由設定雜湊推導（同規格＝同 id，去重） |
| `cancel(id)` | `{ok,id,state,processLeft?,alreadyFinished?}` | **冪等**：重複呼叫不出錯；排隊中直接移除；執行中殺整棵行程並確認；已結束的回 `alreadyFinished:true` |
| `status(id)` | `{ok,job:{id,state,step,totalSteps,lastLoss,startedAt,updatedAt,error}}` | 固定七欄位，見 §2.1 |
| `list()` | `{ok,jobs[≤100 個 job 物件],total,truncated}` | 每個 job 的欄位同 `status`；依 updatedAt 新到舊 |
| `readEvents(id, fromSeq, limit)` | `{ok,events,nextSeq,firstSeq,lastSeq,truncatedFrom,more,degraded,path,logDir}` | limit 1–200，回傳位元組 ≤32 KB；`truncatedFrom` 表示更早的事件已輪替掉 |
| `dispose()` | `{ok}` | 停止輪詢；不殺行程（重啟後會接回） |

所有回傳都不拋例外；內部錯誤變成 `{ok:false, code:'INTERNAL'}` 並送 `onError` 一行說明。

IPC（`training-service/ipc.js`，由 `main-ext.js` 以 `loadWithHeal` 載入）：`fa:trainsvc:start|cancel|status|list|readEvents`。沒有 `ctx.trainPython` → `NO_PYTHON`；打包版找不到腳本 → `SCRIPT_MISSING`。

### 2.1 訊息中心對接契約（給 w2：讀背景進度用）

`status(id).job` 與 `list().jobs[i]` 是**同一個物件形狀**，只有這七個欄位（多一個都不會有，順序固定）：

| 欄位 | 型別 | 上限／說明 |
|---|---|---|
| `id` | string | 1–64 字元，`[A-Za-z0-9_-]` |
| `state` | enum | `queued｜running｜done｜failed｜cancelled｜lost` |
| `step` | integer | 目前步數（0 起算） |
| `totalSteps` | integer \| null | 目標步數 |
| `lastLoss` | number \| null | 最近一筆損失（有限數字）；沒有就 null |
| `startedAt` | number \| null | 開始時間（毫秒，Unix epoch） |
| `updatedAt` | number \| null | 最後寫狀態檔的時間（毫秒） |
| `error` | string \| null | ≤200 字元、已遮罩（金鑰、家目錄、信箱）；沒有錯誤就 null |

- `list()` 最多 100 筆，另外回 `total`（真實數量）與 `truncated`。
- `state` 的語意：`queued` 排隊中；`running` 執行中；`done` 完成；`failed` 行程失敗（崩潰、逾時、輸出超限、spawn 失敗）；`cancelled` 被取消；**`lost`** 應用程式重啟後發現行程已不在、且沒有到達目標步數（退出碼未知，不是失敗也不是完成，請讓使用者看見「未知」）。
- `cancel` 冪等：第一次取消正在跑的工作時會等行程殺掉才回應（`processLeft:false`）；之後重複呼叫回 `{ok:true, alreadyFinished:true, state:'cancelled'}`。對不存在的 id 回 `{ok:false, code:'NOT_FOUND'}`（這不是重複呼叫的錯誤）。
- 所有呼叫都不丟例外；錯誤一律 `{ok:false, code, message}`，`message` ≤200 字元。
- 進度要看細節（每一步的事件）請用 `readEvents`（§3），不要從 `status` 推。

**示範呼叫輸出**（`scratchpad` 腳本，假訓練行程，2026-12-02 實測）：

```
start(ok)    => {"ok":true,"id":"demo-ok","state":"running"}
status(ok)   => {"ok":true,"job":{"id":"demo-ok","state":"done","step":5,"totalSteps":5,"lastLoss":0.2,"startedAt":1796177934234,"updatedAt":1796177934330,"error":null}}
start(hang)  => {"ok":true,"id":"demo-hang","state":"running"}
cancel #1    => {"ok":true,"id":"demo-hang","state":"cancelled","processLeft":false}
cancel #2    => {"ok":true,"id":"demo-hang","state":"cancelled","alreadyFinished":true}
list()       => {"ok":true,"jobs":[
  {"id":"demo-hang","state":"cancelled","step":1,"totalSteps":5,"lastLoss":0.9,"startedAt":1796177934365,"updatedAt":1796177934765,"error":null},
  {"id":"demo-ok","state":"done","step":5,"totalSteps":5,"lastLoss":0.2,"startedAt":1796177934234,"updatedAt":1796177934330,"error":null}],
  "total":2,"truncated":false}
```

對應的測試：「對外欄位固定：status 與 list 只有七個欄位，error ≤200 字元」「cancel 冪等：重複取消不出錯，已完成的工作取消也回 ok」。

## 3. 事件格式（與 feedback_core.js 對齊）

每行一個 JSON，欄位都經過白名單與截斷：

```json
{"seq":2,"ts":"2026-12-02T02:16:40.721Z","job":"smoke20","kind":"step","step":20,"total":20}
```

- `seq`：從 1 起、單調遞增，跨輪替與重啟不回頭。
- `kind`：`start | step | loss | eval | done | error | anomaly`（與 feedback_core 的 KINDS 相同）。
- 其他欄位：`step total loss lr evalName score passed message logPath`（字串一律 `redact` 後截到 200 字元）。
- 服務不寫 `partial` 事件（處理中的內容不進事件檔），feedback_core 的 partial 丟棄規則仍然保留作為第二道防線。
- 單行上限 2048 位元組，超過改寫成 `{seq,ts,job,kind,message:'（事件過長，已截斷）',truncated:true}`。
- 事件檔：`jobs/<id>/events/events.jsonl`，超過 1 MB 輪替為 `events.1.jsonl …`，保留 4 檔（約 4 MB）。
- 單一工作事件總數上限 20000（跨重啟累計），超過只留一筆「事件數已達上限」，之後丟棄。

**分頁讀取格式（給訊息中心與 AI 共用）**：`readEvents(id, fromSeq, limit)` 回傳 `nextSeq`；下一頁傳 `nextSeq`。`path`／`logDir` 給訊息中心顯示「完整日誌（不進對話）」的路徑。

## 4. 防護對照（使用者 2026-12-02 的低級錯誤清單）

| 低級錯誤 | 本服務的防護 | 驗證 |
|---|---|---|
| 訊息爆掉（未截斷的輸出進對話） | 事件單行 ≤2 KB；`readEvents` 回傳 ≤32 KB、≤200 筆；lastError ≤200 字元；子行程原始輸出不進事件，只計數 | 「超長單行」「錯誤訊息遮罩與截斷」測試 |
| 子行程輸出洪水（100 MB 垃圾） | 原始位元組上限 64 MB（測試用 4 MB），超過殺行程；分段讀取，每 tick 讀取量有限；事件數上限 | 「輸出 100 MB 垃圾」「事件洪水」測試 |
| 自己中斷（一個工作打斷另一個） | 一次只跑一個；同 runDir 不能同時跑兩個（`RUNDIR_BUSY`）；取消只針對指定 id | 「排隊中的工作可取消；一次只跑一個」「同一 runDir」測試 |
| 中途處理的內容外洩給使用者 | 服務只寫完成的事件；stdout 只收白名單 JSON 事件；非白名單行一律丟棄計數 | 假行程的非 JSON 行、未知事件型別在 `handleLine` 丟棄（煙霧測試事件檔只有 4 筆，無原始行） |
| 重複啟動 | 同 id 或同規格 → `duplicate:true`，不啟第二個 | 「重複 start 去重」測試 |
| 續訓設定不符 | 服務端 `CONFIG_MISMATCH`；有檢查點卻沒要求續訓 → `CHECKPOINT_EXISTS` | 「檢查點」「續訓設定相同就接受」測試 |
| 服務自己的例外讓 app 崩潰 | 公開函式全部包在 `safe()`；輪詢的每個工作各自 try；EventLog 寫入失敗降級 | 「非法輸入一律回結構化錯誤」測試 |
| 磁碟寫失敗循環 | 第一次寫失敗降級、只記錄一次、之後只計數（`LOG_DEGRADED`）；狀態檔寫失敗同樣只記一次 | 「磁碟寫失敗」測試 |
| 祕密進事件 | `redact`：sk-金鑰、token=、Bearer、家目錄、信箱 | 「錯誤訊息遮罩與截斷」測試 |
| 卡住沒人知道 | 心跳遺失（無輸出超過 staleMs）記一次 anomaly；逾時（timeoutMs）殺行程並標失敗 | 「心跳遺失」「逾時」測試 |

## 5. 測試

`node --test training-service/service.test.js`：**21 個測試，21 通過，0 失敗**（含 §2.1 的欄位與冪等測試）（Node v25.8.0，Windows 11）。測試名稱見檔案；假訓練腳本 `training-service/fake-train.js` 依資料路徑檔名（`mode-ok`、`mode-hang`、`mode-garbage` …）決定輸出，不啟動真訓練。

## 6. 煙霧測試（20 步真擴散，CPU）

經由服務（`pythonPath` = `ai-temp\diffusers-env\Scripts\python.exe`，`scriptPath` = `diffusion_port.py`，資料 `ai-temp\diffusion\shapes.json`，`steps:20, ckptEvery:10, seed:1, pred:epsilon, lr:1e-4, batch:16, T:1000`）：

```
START {"ok":true,"id":"smoke20","status":"running"}
STATUS {"id":"smoke20","status":"done","step":20,"total":20,...} secs 5.034
EVENTS 4 lastSeq 4
{"seq":1,"ts":"2026-12-02T02:16:36.875Z","job":"smoke20","kind":"start","step":0,"total":20,"lr":0.0001,"message":"開始"}
{"seq":2,"ts":"2026-12-02T02:16:40.721Z","job":"smoke20","kind":"step","step":20,"total":20}
{"seq":3,"ts":"2026-12-02T02:16:40.722Z","job":"smoke20","kind":"loss","step":20,"total":20,"loss":1.0086}
{"seq":4,"ts":"2026-12-02T02:16:41.489Z","job":"smoke20","kind":"done","step":20}
CKPT step00000010,step00000020
```

這份事件餵入 `feedback_core.js` 的 `summarize` 得到：`進度：第 20/20 步`／`損失：第 20 步 1.0086（基準 未量）`／`開始訓練：共 20 步（學習率 0.0001）`／`訓練完成（20 步）`，共 4 筆、丟棄 0。

注意：20 步只寫 step 20 的事件（子行程每 100 步才印一次）；進度細節要用更長的訓練或 `--steps` 較大才看得到。煙霧執行的輸出在 `ai-temp\training-service\smoke-2026-12-02T02-16-36-846Z\`（不進 git）。

## 7. 風險與未做的事

1. **熱更新送達**：`training-service/` 是子目錄，依 HARNESS／main-ext 的說明，舊安裝的熱更新清單不含新檔案；`loadWithHeal` 會嘗試自動補回，但要真正可用需要重新安裝（或把新檔加入 live-patch 清單，這不在本任務範圍）。
2. **打包**：`package.json` 的 `files` 排除 `renderer/src/**`，所以打包版找不到 `diffusion_port.py`（`SCRIPT_MISSING`）。需要決定腳本放哪（例如 `training-service/` 旁或 extraResources）。
3. **python 來源未定**：`ctx.trainPython` 目前沒有任何地方設定，所以 IPC 會回 `NO_PYTHON`。要由產品決定（使用者設定的 python 或隔離環境）。
4. **pid 重用**：重啟後用 pid 判斷存活，若該 pid 被別的行程拿去用，會誤判為「還活著」。尚未比對行程建立時間。
5. **preload 未接**：渲染端還不能呼叫 `fa:trainsvc:*`（需要 preload 曝露，本任務不動 preload）。訊息中心與 AI 的讀取依 `readEvents` 格式接上即可。
6. **沒有寫檢查點的失敗路徑**：子行程崩潰時，服務只標 failed；是否從最近檢查點續訓由使用者（或上層）決定，服務不自動重試。
7. **重啟前的輸出**：重新接上行程時從檔案尾端開始，重啟前沒讀到的輸出不補（事件檔裡已寫的不受影響）。

## 8. 偏離與取捨

- 沒有改 `feedback_core.js`；事件格式以它的輸入為準。
- 沒有新增相依套件（純 node）。
- 「心跳」以輸出時間與狀態檔寫入時間實作，沒有獨立的心跳檔。
- 逾時、取消與崩潰都走同一個收尾函式（`finishRun`），狀態與事件只寫一次。

## 9. 整合（2026-12-02，主行程＋渲染端）

**接線**
- `main-ext.js`：既有一行 `loadWithHeal("training service", () => require("./training-service/ipc.js").register(ipcMain, ctx))`（7019855ea 已加，本次未改）。`register` 在呼叫時就建立服務，所以 app 啟動時會找回進行中的工作（`recover`）。
- `preload.js`：`desktopAPI.trainingService = { start(job), cancel(id), status(id), list(), readEvents(id, fromSeq, limit), onEvent(cb) }`。`onEvent` 回傳取消訂閱的函式。
- python 來源：`ctx.trainPython`，或環境變數 `FA_TRAIN_PYTHON`；都沒有 → `start` 回 `NO_PYTHON`（目前主程式沒有設定它，見 §9.4）。

**推播（主行程 → 渲染端，頻道 `fa:trainsvc:event`，payload 就是事件檔的那一行）**
- 進度（`step`、`loss`）：同一工作每秒至多 1 則；視窗內其餘的進度只留最新一則，視窗結束時補送。事件檔仍每一筆都寫，渲染端漏掉的可用 `readEvents` 補。
- 其他（`start`、`eval`、`done`、`error`、`anomaly`）立即送，送之前先補送該工作積壓的進度（順序不亂）。
- 推播失敗、視窗已關、payload 壞掉都只計數不拋例外。

**呼叫結果**：全部 `{ok,...}`；錯誤為 `{ok:false, code, message}`（message ≤200 字元）；`readEvents` 回傳 ≤200 筆、≤32 KB；`status`／`list` 為 §2.1 的固定欄位。

**修正（本次）**：`readEvents(id, 0, …)` 的 `truncatedFrom` 原本會誤回報 1；現在 fromSeq=0 視為「從最舊開始」，不算截斷。

### 9.1 驗證

- **單元／契約測試**：`node --test training-service/service.test.js training-service/ipc.test.js` → **25/25 通過**（服務 21；IPC 節流與順序 4，包含「100 筆 step 爆量立即只推 1 則、1.15 秒後補送最後一則」「done 前先補送積壓的 step」）。
- **真 Electron 整合**（scratch 主行程 `e2e-main.js`，載入真的 `training-service/ipc.js` 與 `preload.js`，`contextIsolation:true`，`sandbox:false`）：頁面經 `window.desktopAPI.trainingService.start` 啟動 `id:e2e20`（20 步、`ai-temp\diffusion\shapes.json`、studio 的 `renderer/src/studio-lib/python/diffusion_port.py`、CPU）。結果：
  - 推播事件依序：`start` → `step`(20) → `loss`(20, 1.0086) → `done`(20)，共 4 則，耗時約 6.1 秒。
  - 之後 `status` → `state:"done"`, `step:20`, `totalSteps:20`, `lastLoss:1.0086`, `error:null`；`list` 一筆同上；`readEvents(e2e20,0,50)` 回 4 筆、`truncatedFrom:null`、`more:false`。
  - 重複 `cancel` → `{ok:true, state:"done", alreadyFinished:true}`；`status("../x")` → `BAD_ID`（結構化）。
  - 結果檔：`scratchpad\e2e-result.json`（不進 repo）。

### 9.2 未驗證（誠實列出）

- **完整 app 未啟動**：沒有跑 `main.js`／`main-ext.js` 的整個啟動流程（需要整個主程式的 ctx）。只驗證了 `main-ext.js` 的語法與 `ipc.js` 的 `register` 在真 Electron 內可用。`loadWithHeal` 的實際執行未驗證。
- **app 重啟後找回，未在 Electron 內驗證**：找回邏輯由服務層測試覆蓋（「重啟後找回」測試：行程還活著→重新接上；已不在→`lost`）。在真 app 啟動流程中實際找回未跑。
- **渲染端 UI 未驗證**：沒有 floating-assistant 或訊息中心的畫面；e2e 用的是測試頁面。
- **沙箱模式**：e2e 用 `sandbox:false`；主程式實際的 `webPreferences` 未核對，可能是 `sandbox:true`，preload 在沙箱下的行為未驗證。
- **進度節流的真實頻率**：假行程與真擴散的 `step` 事件每 100 步才印一次（20 步只有最後一筆），所以真訓練中的節流只由單元測試驗證，未在真 Electron 中量到「每秒 1 則」。

### 9.3 打包與熱更新（沿用 §7 的風險）

- `renderer/src/**` 不在打包內；打包版會回 `SCRIPT_MISSING`。
- `training-service/` 是新子目錄，舊安裝的熱更新清單不含新檔案（需重新安裝）。

### 9.4 還缺的決定

- python 來源：目前只有 `ctx.trainPython` 與 `FA_TRAIN_PYTHON`；產品要決定預設值（例如使用者設定或隔離環境路徑）。
- 腳本位置（打包版）。
