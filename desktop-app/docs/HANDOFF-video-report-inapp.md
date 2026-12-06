# 交接：影片報告內建後端（L1）

提交：b495a6495（分支 claude/video-report-inapp-073b57，未 push、未發布）

## 已完成
- docs/REPORT.video-report-inapp.md：Whisper、pptx、docx／pdf、取影格、現有結構的查證（含檔案與行號）。
- renderer/src/media/video_report_inapp_core.js（純函式）：後端選擇（預設 inapp）、字級與續頁（移植 build_report.py）、expandSlides（pptx 與 pdf 共用資料）、summarizeBatch、progressMessage、checkDurationLimit（上限由呼叫端傳入）、makeNotifier（fa.notify 不存在時退回 log）。
- 測試：renderer/src/media/video_report_inapp_core.test.js，11 項通過。
- scripts/embed-video-report.js 已納入新模組，--check 通過。

## 未完成（順序）
1. runOne(videoSource, plan) 的 inapp 流程（尚未寫）：
   a. Whisper：沿用 floating-assistant.js 的 _decodeAudioForWhisper＋_getWhisperTranscriber＋_runWhisperWindowed。注意整檔解碼是記憶體瓶頸，需改分段解碼（未做）。模型讀設定鍵，預設 whisper-base。
   b. 取影格：瀏覽器 video＋canvas（未做；場景偵測在瀏覽器內沒有等價物，先用固定取樣＋逐字稿段落起點）。
   c. pptx：PptxGenJS（CDN 載入，見 REPORT §2）；字體微軟正黑體；pptx 投影片資料用 expandSlides。
   d. docx：docgen_render.js toDocxParts（未接）。
   e. pdf：pdfmake（CDN，中文字型 CDN，見 REPORT §3），每張投影片一頁，同一份資料。
2. 進度每支一次、結果用 summarizeBatch 結構，接 makeNotifier。
3. 實測：取 E:/Temp/fa-measure.lock，用最短影片量耗時與記憶體（未量，不寫數字）。
4. 真桌面版與網頁版實跑（一次一支短影片，輸出只到 E:\Temp\video-report-inapp\），pdf 頁數＝pptx 投影片數。
5. 說明文字、斜線指令說明、README（預設不需要 Python／LibreOffice）。

## 待決定
- 長影片上限的數字：實測後決定（目前未設）。
- pptx／pdf 依賴 CDN：若要離線需 vendor（未決定，需使用者確認）。

## 注意
- 另一工作者 video-report-1（分支 claude/video-report-51f7bc）在修指令解析與假成功訊息，不要動那些部分。
- 不 push、不發布；改 renderer 內容仍走熱更新規則（DESIGN-liveupdate.md）。
