# 交接：影片報告內建後端（L1）

最新提交：c804fcdcc（分支 claude/video-report-inapp-073b57，未 push、未發布）。前面依序：
- 461f908f1／954355143／57b9f3754：cherry-pick 通知中心三個提交（9450df57a、17cd9e69b、2a9b70d1f），未改內容。
- c804fcdcc：runOne 單支流程（renderer/src/media/video_report_inapp_run.js）＋10 項假依賴單元測試，全綠。

## 第二輪（2026-12-06，worker）已完成
- runOne(job, deps)：探長度→上限檢查→Whisper（deps.transcribe）→固定 10 秒網格當候選，沿用 video_report_core.buildPlan（注意：buildPlan 只讀第一個參數 sceneTimes，不認其他選項）→逐張 deps.captureFrame→C.expandSlides→deps.render[pptx|docx|pdf] 同一份資料→deps.writeLocal。失敗一律丟錯；onStage 每階段回報。
- 尚未接線：floating-assistant.js 的 `_videoReportFapDeps()`（約 169455 行）`runPipeline: (job) => vr.run(job)` 仍只走 Python。下一步要在這裡依 resolveBackend 分流到 inapp。
- 本輪發現：工作樹 floating-assistant.js 有整檔 CRLF 差異（內容相同），已還原；之後 cherry-pick／編輯後若再出現，先用 `git diff --ignore-cr-at-eol --stat` 確認只是行尾。

## 下一步（接在這裡，順序不變）
1. 接真依賴（都在 floating-assistant.js，改來源模組後再嵌入，見 feedback_embedded_source_modules）：
   - probe：video 元素讀 duration（或 ffprobe 不可用時的瀏覽器讀法）。
   - transcribe：沿用 _decodeAudioForWhisper＋_getWhisperTranscriber＋_runWhisperWindowed（整檔解碼是記憶體瓶頸，分段解碼未做）。回傳 {segments:[{start,end,text}]}，需要確認 _runWhisperWindowed 回傳的時間戳格式。
   - captureFrame：video＋canvas 在 seek 後畫 jpg。
   - render.pptx：PptxGenJS（CDN，見 REPORT §2），字體微軟正黑體。
   - render.docx：docgen_render.js toDocxParts（未接）。
   - render.pdf：pdfmake＋Noto Sans TC（CDN，見 REPORT §3）。每張投影片一頁，同一份 model。
   - writeLocal：deps.stageFile(path, base64)（已在 _videoReportFapDeps 內）。
2. 把 runPipeline 分流：resolveBackend(explicit, setting) 為 inapp 時呼叫 runOne；python 才走 vr.run。
3. 進度：每支影片 setItem＋update(progress)，用 makeRunNotifier（video_report_inapp_core.js）。**注意**：execute() 內逐檔進度由 video-report-1（分支 claude/video-report-51f7bc）負責，不要改它的解析器；只在 runPipeline 的 onStage 接 stage 回報即可，與該分支協調。
4. 嵌入：新模組 video_report_inapp_run.js 要加入 scripts/embed-video-report.js 的 SRC_FILES，`--check` 通過後才會出現在嵌入區塊。
5. 實測（未量，不寫數字）：取 E:/Temp/fa-measure.lock，最短影片量耗時與記憶體；真桌面版實跑，輸出到 E:\Temp\video-report-inapp\，pdf 頁數＝pptx 投影片數。
6. 說明文字、斜線指令說明、README（預設不需要 Python／LibreOffice）。

## 待決定（需要領導或使用者）
- SAMPLE_STEP_SEC=10 是暫定，實測後決定；長影片上限尚未設。
- pptx／pdf 依賴 CDN；離線需 vendor，未決定。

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
