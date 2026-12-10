# HANDOFF：/media-transcribe-videos 滿版 pptx（冷啟動接手用）

## 0. 一句話
/media-transcribe-videos 產的逐字稿 pptx 新增「滿版」版面：每張投影片的關鍵影格整張填滿畫面（full-bleed），逐字稿疊在畫面的空白區域（找不到就放下方），文字框淡灰半透明底、亮色字＋亮色外框＋暗色陰影。預設版面不變。

## 1. 開頭提示（給接手的 worker）
- 先讀本檔 §2 現況與 §4 檔案地圖；再讀 `docs/HARNESS.md`。
- 只 add 自己改的檔案；commit 訊息結尾附 `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`。不 push、不發版（領導負責）。
- `renderer/video-report/*` 是來源；根目錄 `video-report-pipeline.js`、`video-report-core.js` 是建置時產生的扁平副本，**不要手改**。
- `renderer/src/floating-assistant.js` 與 py-fallback-w1 共用：只做局部最小修改，commit 前 `git status` 確認。

## 2. 目前進度
（每次進度提交同步更新本節。）
- [x] 現況調查（見 §3）。
- [x] L0：python 路徑（build_report.py）滿版貫通（`plan.layout` → `expand_slides` → `build_pptx`）；`parseLayout` 與 fap／main-ext／工具描述接線。
- [x] L1：空白區域偵測（`choose_caption_band`，Python 與 `renderer/src/media/video_report_layout_core.js` 共用 `scripts/video-report/fullbleed_golden.json`）；文字效果（淡灰 alpha 底、a:ln 亮外框、a:outerShdw 暗陰影）；自動縮字與續頁（`split_pages` 參數化文字框尺寸）。
- [x] L2（pdf）：LibreOffice 不呈現文字外框與陰影（已實測，見 §6）→ 滿版 pdf 改由「燒字版」（`bake_fullbleed_image`，PIL 把底色、陰影、外框、文字畫進影格）轉出。
- [x] L2（瀏覽器內建後端，2026-12-10 第二輪）：`video_report_inapp_run.js` 接 `layout`，偵測空白帶（灰階由 `grayGridFromBytes` 在瀏覽器取得，測試注入假的）；`video_report_inapp_render.js` 的 `renderPptxFullbleed`（PptxGenJS 原生：影格 sizing cover／contain、文字框淡灰半透明＋亮字＋亮外框＋暗陰影）與 `renderPdfFullbleed`（canvas 燒字 `bakeFullbleedDataUrl` 後經 pdfmake 整頁放入）。pptx 已用假 PptxGenJS 驗證幾何；pdf 的 canvas 燒字與 PptxGenJS 真實輸出**尚未在瀏覽器實機驗證**。
- [x] 測試與產檔驗證（見 §6）；斜線指令說明（`features/ai-features.yaml` 與生成的 FEATURES.md）、工具描述、`scripts/video-report/README.md`。

## 3. 現況（2026-12-10 調查）
兩條 pptx 產生路徑都存在：
1. **Python 路徑（桌面版主流程）**：`renderer/video-report/build_report.py`（python-pptx 1.0.2、Pillow 11.3）。流程：`renderer/video-report/pipeline.js`（ffprobe → ffmpeg 場景 → faster-whisper → 關鍵影格 → 寫 `plan.json` → 呼叫 build_report.py）。`main-ext.js:348` 的 IPC `fa:video…` 呼叫 `processVideo(video, outDir, base, {python, soffice, work, deliver, build, pptxKept, pyDir, plan})`。
   - 版面（`build_pptx`）：13.333×7.5 吋；左側影格寬 8.4 吋（高度依比例，不裁切，即 contain 慣例）；右側文字框 4.0×6.7 吋；字級 MAX 18／MIN 12 自動縮；超過分頁（`expand_slides`，續頁沿用同一張影格，標題帶「（續 i/n）」）。
   - 字體：微軟正黑體（無則退 PingFang TC／Noto Sans CJK TC）。
   - pdf：`pptx_to_pdf` 用 LibreOffice（`C:\Program Files\LibreOffice\program\soffice.exe`，不在 PATH，桌面版以設定值傳入）。
2. **瀏覽器內建後端**：`renderer/src/media/video_report_inapp_run.js`（流程）＋`video_report_inapp_render.js`（pptx 經統一入口 `FaDocOffice.render('pptx', spec)`，底層 PptxGenJS）。spec：`{title, slides:[{title, transcript, image:{data}}]}`。字級縮放與續頁由 FaDocOffice 處理。

參數／prompt 傳遞：
- 斜線指令：`renderer/src/media/video_report_batch_core.js` 的 `parseSlashArgs`（`--chat`、`--out fap:…`、`fap:…` 輸入，其餘字詞成 prompt）。
- 格式判讀：同檔 `parseFormats(prompt)`，關鍵字規則 `FORMAT_RULES`（pptx／docx／pdf），沒有關鍵字就全產。
- 自然語言：同檔 `parseNatural(text)`。
- 批次：`renderer/src/media/video_report_fap_core.js` `prepare()` 算 `plan = planOutputs(parseFormats(prompt))`，`execute()` 逐檔呼叫 `deps.runPipeline({… build, pptxKept …})`。
- 工具描述：`renderer/src/floating-assistant.js` 內 `registerOptional('video_report', …)` 與「- video_report：…」說明（長行，搜尋用 `grep -o -E '.{0,60}關鍵字.{0,60}'`）。
- 語音別名：`cap_reflect.js`（待確認是否需要改）。

## 4. 檔案地圖（本任務會動到的）
- `renderer/video-report/build_report.py`：版面與 XML（滿版路徑、純函式、XML 工具）。
- `renderer/video-report/pipeline.js`：`processVideo` 收 `o.layout`，寫入 `plan.layout`。
- `renderer/src/media/video_report_batch_core.js`：`parseLayout(prompt)`（新）＋匯出。
- `renderer/src/media/video_report_fap_core.js`：`prepare` 算 layout，`execute` 傳給 runPipeline。
- `main-ext.js`：IPC 把 `job.layout` 傳進 `processVideo`（一行）。
- `renderer/src/floating-assistant.js`：runPipeline 的 job 組裝處加 `layout`，工具描述加參數說明（局部最小修改）。
- 測試：`scripts/video-report/test_fullbleed.py`（Python）、`renderer/src/media/video_report_batch_core.test.js`（parseLayout）、`renderer/src/media/video_report_layout_core.test.js`（若新增 JS 版偵測）。

## 5. 工具鏈
- Python：`python -X utf8`（已有 python-pptx、Pillow）；ffmpeg／ffprobe 在 `C:\Program Files (x86)\ffmpeg\bin`（PATH 上）。
- LibreOffice：`C:\Program Files\LibreOffice\program\soffice.exe`。
- Node：`node --check`；跑相關測試檔，不跑整套。

## 6. 已驗證與未驗證
已驗證（2026-12-10，本機）：
- `python -X utf8 scripts/video-report/test_fullbleed.py` → 15 項 OK（黃金測資、區域偵測、cover/contain 幾何、文字框在投影片內、續頁不溢出、alpha／外框／陰影 XML、燒字版、預設版面不變）。
- `python -X utf8 scripts/video-report/test_fit.py` → 9 項 OK（既有行為不變）。
- `node renderer/src/media/video_report_batch_core.test.js`（73 項）、`video_report_layout_core.test.js`（4 項）、`video_report_fap_core.test.js`（19）、`video_report_handler_flow.test.js`（9）、`scripts/video-report-command.test.js`（10）、`scripts/video-report-tool-shape.test.js`、`scripts/media-tests/burn_subtitles_hint.test.js`（20）、`scripts/video-report/kit-manifest.test.js`（7）、`renderer/video-report/pipeline.test.js`（4）、`renderer/src/media/video_report_inapp_run.test.js`（10）全部通過。
- `node scripts/embed-video-report.js --check` 一致（已重新嵌入；HEAD 的嵌入區塊原本落後於來源 `runBatch(shouldStop)`，這次一併同步）。
- 真實產檔：ffmpeg 從測試影片抽 3 張關鍵影格 → `build_report.py` 產滿版 pptx（投影片 13.333×7.5 吋、影格填滿、文字框 y=4.32 吋起、alpha／外框／陰影存在）；LibreOffice 轉 PDF 後以 pymupdf 目視：底色與文字正確。
- LibreOffice 直接轉 pdf：半透明底保留，**文字外框與陰影不呈現**（字是純白實心）→ 改用燒字版，燒字版目視：白字＋暗陰影＋白外框（PIL stroke）＋淡灰底，換行正確。

未驗證／已知限制：
- `video_report_core.test.js` 失敗（「逐句的每一頁都要是恰好一個逐字稿段落」），與本次改動無關（未改 `video_report_core.js`，屬既有失敗）。
- 「空白區域」閾值 `CAPTION_EDGE_MAX=12` 只用合成影格與測試影片（testsrc，busy 度 7–12）校正；真實課程影格尚未校正，需實際素材看看。
- 沒有跑完整 `processVideo`（whisper 未在本機驗證），只用同格式的 plan.json 跑 build_report 這一段。
- 根目錄扁平副本（`video-report-pipeline.js` 等）未重新產生；桌面版載入的是根目錄副本，要靠 `npm run build:assistant`（發布流程）才會帶入 `layout`。
- 瀏覽器內建後端不支援滿版（見 §2）。
- 滿版時 docx 不變（仍是舊的文件版面）。

## 7. 使用者原話（2026-12-10，逐字）
「media-transcribes-video的pptx也要可以用參數/prompt做成滿版deck/pptx，滿版的方式就是整張圖填滿畫面，而裡面的逐字稿，則是用當下畫面的空白區域或下方，用淡灰透明背景，跟具有亮色前景, 亮色outline, 暗色shadow的字體」

## 8. 待辦順序（依序）
（第二輪：瀏覽器後端已接；剩下實機驗證，見 §6。）
1. L0：`build_report.py` 加 `layout` 分支（`fullbleed`：cover 裁切、文字框固定放下方），用 `plan.layout` 觸發；預設路徑不動。`pipeline.js` 寫入 `plan.layout`。以既有 `plan.json` 產一份滿版 pptx 並用 python-pptx 讀回檢查。
2. L0：`parseLayout` 與 fap／main-ext／floating-assistant 最小接線。
3. L1：空白區域偵測（網格邊緣密度，候選優先序：下方、上方、其他；閾值常數）；黃金測資同時給 Python 與 JS 測試。文字效果（alpha 底、a:ln、a:outerShdw）；自動縮字與續頁沿用既有 `split_pages`（參數化文字框尺寸）。
4. L2：soffice 轉 pdf 的透明度與外框呈現檢查（有截圖就附路徑）；不支援就記限制並提供備援（把文字燒進影格）。
5. L2：瀏覽器內建後端（FaDocOffice spec 擴充或記錄未做）。
6. 測試、真實產檔、斜線指令說明、工具描述、FEATURES 條目（用該目錄產生指令，不手改產生檔）。

## 9. 工作方式
- 有進度就 commit；每次 commit 同步更新 §2、§6。
- 回報：提交雜湊、驗證了什麼（測試名與通過數）、還缺什麼，結尾一行 `WALLS:`。

## 10. 發版協議與凍結
- 不發版、不 push。根目錄扁平副本不手改。

## 0b. 使用者原話（第二輪，2026-12-10，經領導轉達，逐字）
「瀏覽器內建後端不支援滿版什麼意思  我們本來瀏覽器就可以產生pptx, 也可以放圖，把圖放滿版面很難嗎? 甚至我們本來的media-presentation也可以做到滿版 也可以從那個deck/yaml轉成具有滿版的pptx」
- 現成的瀏覽器 pptx 產生器：`renderer/src/deck/deck_export.js` 的 `exportPptx`（media-presentation，PptxGenJS，經 `AiChatMarkdown.pptxKit`）。deck 的 visual 已有 `fit: contain|cover` 與 `fullscreen`（collage）；未另造 deck schema。
- 瀏覽器影片報告的 pptx：`video_report_inapp_render.js`（統一入口 FaDocOffice 的標準版面；滿版另走 `renderPptxFullbleed`，同一個注入的 PptxGenJS）。

## 11. 收尾狀態
- 本次提交：見 git log（分支 desktop-app）。未 push、未發版。
- 發版前領導要做：`node build-assistant.js`（或 `npm run build:assistant`）重新產生根目錄扁平副本，讓 `video-report-pipeline.js` 帶入 `layout`；發布前工作目錄要乾淨（目前有別人的未提交檔：judge-core.js、video-report-core.js、video-report-pipeline.js、video-report-py.js）。
- 下一步（若要做）：瀏覽器內建後端的滿版（FaDocOffice 擴充與實機驗證）；真實課程影格的閾值校正。
