# 影片報告內建後端：真機實跑檢查清單

適用：分支 claude/video-report-inapp-073b57。前提：**不需要 Python、不需要 LibreOffice**。
測試影片（唯讀，不修改來源）：`D:\Downloads\videos\蒙特梭利\StepIntoEnglish蒙式美語概論線上課程\3-4 My Sound Book no.3.mp4`（7,769,338 位元組，目前資料夾內最小的 mp4）。
輸出只放 `E:\Temp\video-report-inapp\`。

## 0. 取鎖（重工作，必先做）

- 鎖：`E:\Temp\fa-measure.lock`（資料夾）。原子取鎖：`mkdir`，失敗就表示別人持有，**不要刪別人的鎖**。
- 取到後寫 `owner.txt`：`owner=<本 session id> video-report-inapp <時間>`。
- 用完：只刪**自己寫的**鎖，確認沒有殘留行程後才刪。

```powershell
$lock = 'E:\Temp\fa-measure.lock'
if (Test-Path $lock) { 'LOCKED' ; Get-Content "$lock\owner.txt" } else { New-Item -ItemType Directory -Path $lock | Out-Null; 'ACQUIRED' }
```

## 1. 啟動真桌面版（換埠、獨立 user-data-dir，不用 17923）

- 測試用桌面版設 `FA_BROWSER_CONTROL_PORT`（換埠），避免搶走使用者擴充功能的連線。
- `--user-data-dir` 指向 `E:\Temp\video-report-inapp\userdata`（獨立）。
- 啟動後以行程清單確認只有自己的 electron 行程；結束時關閉並確認沒有殘留。

## 2. 執行

1. 在對話輸入 `/media-transcribe-videos fap:<測試資料夾> --out fap:<輸出資料夾>`（或工具 `video_report` 同等參數），**不帶 `backend`**（預設 inapp）。
2. 確認卡片：每支影片 `setItem(running)` → 階段文字（讀取長度／轉錄／取影格／產 pptx／產 docx／產 pdf）→ 完成 `ok`；結束 `finish`。**不得出現狀態列當進度。**
3. 記錄：總耗時（秒）、峰值記憶體（工作管理員或 `Get-Process electron` 的 WorkingSet）、Whisper 段數、關鍵影格數。**沒量到就寫「未量」，不寫估計。**

## 3. 產出檢查（單元層工具，不需要真機）

```powershell
node scripts/video-report-verify-outputs.js 'E:\Temp\video-report-inapp' '3-4 My Sound Book no.3' --keyframes <關鍵影格數>
```

- 必須 `ok: true`：pdf 頁數 = pptx 投影片數（領導決定：兩者同一份投影片資料，續頁在兩邊同樣發生）。
- 報告要列兩個數字：**關鍵影格數**（`--keyframes`）與**總頁數**（pptx 投影片數，續頁後）。
- docx 內嵌圖片數應等於關鍵影格數（`docxImages`）。

## 4. 視覺檢查（真機轉圖，需人工看）

- pptx 與 pdf 各轉成圖片（每頁一張），逐頁檢查：
  - 中文**不疊字**、不被裁切；溢出時有「（續 i/n）」且續頁正確。
  - 影格在位（比例正確、左側置中，文字欄在右側）。
  - 逐字稿段落對得上該影格時間區間（對照 `transcript` 與影片）。
- 字寬是粗估（CJK 1em、其他 0.55em），**疊字靠這一步確認**；看到疊字就回報領導，不要自己改入口檔（`docgen_office.js` 屬 skills-builtin-docgen）。

## 5. 網頁版（同一支影片）

- 本機伺服器＋Claude in Chrome：不需要 rawfs；輸出是位元組交付，檢查同一組產出數。
- 記錄：是否能跑完、與桌面版產出數是否一致。

## 6. 報告要寫的數字（全部實測，沒量就寫「未量」）

| 項目 | 數字 |
|---|---|
| 影片長度（秒） | |
| Whisper 段數 | |
| 關鍵影格數 | |
| 總頁數（pptx 投影片數＝pdf 頁數） | |
| docx 內嵌圖片數 | |
| 總耗時（秒） | |
| 峰值記憶體（MB） | |
| pdf／pptx 視覺檢查結果 | |

## 7. 收尾

- 關閉測試用桌面版，確認沒有殘留 electron 行程（只清自己的）。
- 刪除自己寫的鎖：`E:\Temp\fa-measure.lock`（確認 owner.txt 是自己）。
- 把結果寫進 `docs/REPORT.video-report-inapp.md` 新一節，並提交。
