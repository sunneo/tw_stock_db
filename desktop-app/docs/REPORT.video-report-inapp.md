# 影片報告改用應用程式內建能力：現況查證（REPORT）

日期：2026-12-06。所有數字與路徑以本工作樹實際讀到的程式為準（分支 claude/video-report-inapp-073b57）。

## 1. 內建 Whisper 轉錄（/media-transcribe、/edit-video 同一路徑）

| 項目 | 結果 | 位置 |
|---|---|---|
| 模型 | `onnx-community/whisper-base`，dtype `q8`，transformers.js | renderer/src/floating-assistant.js:79907-79908 |
| 取樣率 | 16 kHz 單聲道 | floating-assistant.js:79920（WHISPER_SAMPLE_RATE） |
| 分段（窗口） | 30 秒窗口（WHISPER_CHUNK_LENGTH_S），有重疊 stride；尾段不足 0.2 秒略過 | floating-assistant.js:79916、_runWhisperWindowedRaw 約 135444-135470 |
| 語言參數 | `opts.language` 沒給就不傳（自動偵測）；`task: 'transcribe'`，`return_timestamps: true` | floating-assistant.js:135453-135454 |
| 裝置 | `_getWhisperTranscriber(device)`，WebGPU 失敗退回 CPU | floating-assistant.js:122577 起 |
| 模型來源 | 先 HuggingFace；失敗改抓自家 repo 的 whisper-model-backup 分支，只試一次 | floating-assistant.js:122577 起（catch 區塊） |
| 解碼 | `_decodeAudioForWhisper(blob)`：`_decodeAudioBuffer` 整檔解碼，再用 OfflineAudioContext 重採樣到 16 kHz，**整檔一次進記憶體** | floating-assistant.js:122772-122790 |
| 解不了的格式 | `_decodeAudioForWhisperWithFallback`：ffmpeg.wasm 轉檔（需使用者同意卡片） | floating-assistant.js 約 122797 起 |
| 進度回呼 | `log(msg)`：「共 N 段要轉」「轉錄中… 第 i/N 段」 | floating-assistant.js:135446-135465 |
| 長影片 | 整支音訊要同時佔：原始解碼 buffer（立體聲 48 kHz 約每小時 1.4 GB）＋16 kHz 重採樣 buffer（約每小時 230 MB Float32）。沒有串流解碼。**這就是長影片的記憶體瓶頸，未量，需實測。** | 同上 |

## 2. 內建 pptx 產生器

- 函式庫：**PptxGenJS 3.12.0**，從 CDN 動態載入（`https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js`），不是內嵌。位置：floating-assistant.js:82386、`_deckPptxKit()` 約 87589 起。
- `pptxKit` 掛在 `window.AiChatMarkdown.pptxKit`（floating-assistant.js:87500、renderer/src/deck/deck_host.js:79）。
- 字體：`kit.font` 取 `AiChatDeckTemplate.pptxFont`，預設 `Microsoft JhengHei`（正黑體）。
- 能放圖片與文字：`pres.addSlide()`、`addText`，圖片用 PptxGenJS 的 `addImage`（deck_export.js 已有使用）。
- 純函式層：`deck_export.js` 的 `exportPptx(session, P)`（deck_export.js:184）依賴 `window.AiChatMarkdown` 與 DOM，**不能在無 DOM 環境直接呼叫**。影片報告的投影片資料模型要自己做成純函式，再交給 pptxKit 畫。
- 未確認：pptxKit 是否直接支援 zh-TW 語言標記與 charset 設定（要在實作時讀 `_deckPptxKit` 全文再判斷；本輪未讀完）。

## 3. 內建 docx 與 pdf 產生器

- docgen_core.js 的 `FORMATS = ['md','mediawiki','html','pdf','docx']`（docgen_core.js:20）。
- docgen_render.js：`toPdfmake(doc)`（:101）回傳 pdfmake 的 docDefinition；`toDocxParts(...)`（:183 匯出）產 docx 內容部件。
- **pdfmake 也是 CDN 載入**：`https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.9/pdfmake.min.js` 與 `vfs_fonts.js`（floating-assistant.js:82387-82388）。
- **中文字型也是 CDN**：Noto Sans TC 子集（jsDelivr fontsource 的 TTF，regular 與 bold，floating-assistant.js:82392-82393）。pdfmake 內建 Roboto 沒有中文字圖，不載入會變豆腐字。
- 結論：pptx、pdf 目前都需要網路（第一次）才能產生；這與「離線」無關，但代表 pdf 路徑不是純離線。需使用者確認是否可接受（見最後一節）。

## 4. 瀏覽器內取關鍵影格

- 現有做法（Python 版）：ffmpeg 場景變化 + `-ss` 逐張截圖（renderer/video-report/pipeline.js:56-74）。
- 瀏覽器內：可用 `<video>` 元素設定 `currentTime` 後在 `<canvas>` 畫出（/edit-video 截圖與 deck 影片匯出是既有的同類做法，本輪尚未逐行確認位置）。
- 場景變化偵測在瀏覽器內沒有現成 ffmpeg 等價物；本輪規劃為：以固定取樣（每 N 秒）+ 逐字稿段落起點取影格，像素差異門檻作為後續項目，未量前不宣稱等價。
- 桌面版有無原生取影格通道：未查證（需 grep main-ext.js 與 fa:videoReport 相關 IPC）。

## 5. 目前影片報告的結構（要重用的部分）

| 檔案 | 內容 | 可重用？ |
|---|---|---|
| renderer/video-report/video_report_core.js | `parseSceneTimes`、`chooseKeyframes`（MIN_GAP 5s、MAX_GAP 30s、MAX_SLIDES 300）、`assignSegments`、`fmtTime`、`transcriptLines`、`buildPlan` | 是（純函式，無 I/O，node 可測） |
| renderer/video-report/pipeline.js | ffprobe 長度、ffmpeg 場景、transcribe.py、逐張截圖、呼叫 build_report.py、soffice 轉 pdf | 否（Python／ffmpeg／soffice 依賴）；流程順序可參考 |
| renderer/video-report/build_report.py | 字級 MAX 18、MIN 12；`text_units`（CJK 1.0、拉丁 0.55）；`block_height_pt`；`fit_size`；`split_pages`（續頁）；`expand_slides`；pptx／docx 產檔；`pick_font`（微軟正黑體 → 退路） | 規則可移植成 JS 純函式（本輪已移植，見 renderer/src/media/video_report_inapp_core.js） |
| renderer/src/media/video_report_batch_core.js | 批次規劃 | 是（查證後沿用） |
| renderer/src/media/video_report_fap_core.js | 存取點上的批次執行（依賴注入） | 是 |
| renderer/src/media/video_report_fap_core.test.js、video_report_batch_core.test.js | 既有單元測試 | 不動 |

## 6. 指令與工具接線

- 斜線指令 `/media-transcribe-videos`（登錄於 floating-assistant.js，測試 scripts/video-report-command.test.js）呼叫 `this.tools.video_report`（floating-assistant.js 的 `registerOptional('video_report', …)`，測試 scripts/video-report-tool-shape.test.js）。
- 桌面版 IPC：`fa:videoReport:run`、`fa:videoReport:tempRoot`（main-ext.js:316、:319）。
- 命令列：scripts/video-report.js 直接 require batch_core，仍走 Python。

## 7. 本輪已做、未做

已做（本提交）：
- 本報告。
- renderer/src/media/video_report_inapp_core.js：純函式——後端選擇（預設 inapp）、字級與續頁（移植 build_report.py 規則）、投影片展開、結構化批次結果、進度訊息、fa.notify 轉接層（退回訊息輸出）、長影片上限檢查（上限由呼叫端傳入，不寫死）。
- 單元測試 renderer/src/media/video_report_inapp_core.test.js。

未做（需要後續）：
- runOne 整條流程（Whisper 串流解碼、瀏覽器取影格、pptxgenjs／docgen_render／pdfmake 實際產檔）——需要真桌面版／網頁版環境，本輪不能在 node 驗。
- 記憶體與耗時實測（須先取 E:/Temp/fa-measure.lock 並用最短影片量）。未量前不寫任何數字。
- 真桌面版與網頁版實跑與 pdf 頁數比對。
- 說明文字與 README 更新。
- 嵌入機制：新模組需加入 scripts/embed-video-report.js 的 SRC_FILES 才會被嵌入（見後續）。

## 8. 需要決定的事（已自行決定，寫明）

- 預設後端：inapp。python 只有明確指定或設定時才用。
- 字級規則、續頁規則：照 build_report.py 移植，不另創。
- 字體：微軟正黑體（與 pptxKit 既有預設相同）。
- 長影片上限：不寫死數字，由實測後決定；未量前以參數傳入。
- 風險：pptx／pdf 依賴 CDN（pptxgenjs、pdfmake、CJK 字型）。若要完全離線，需把這些檔放進 vendor 目錄，此為已知缺口，未處理。

## 9. 進度回報（通知卡片）與其他長工作的現況

- 影片報告的進度與結果一律走 fa.notify（通知卡片），不寫狀態列、不只印對話日誌。使用者硬性要求（2026-12-06）。
- 本分支的轉接層：renderer/src/media/video_report_inapp_core.js 的 `makeRunNotifier(fa, opts)`。依 claude/notify-center-6bece5 的介面（docs/REPORT.notify-center.md 第二節）呼叫 `start`、`update`（每支一次：第幾支／總數／階段）、`setItem`、`finish`（附成功／失敗／跳過與檔案清單）、`fail`（附原因）。
- **依賴**：claude/notify-center-6bece5 尚未合併到本分支。沒有 fa.notify 時丟錯，不退回舊輸出。單元測試用假的 fa.notify 驗證呼叫順序與內容，未對真實通知中心驗證。
- 其他長工作目前的進度出口（摘自 claude/notify-center-6bece5 的 docs/REPORT.notify-center.md 第一節，未重新查證）：燒字幕、合成影片、語音輸入、批次分析、離線模型下載、離線訓練器整理，都是狀態列 `_log`；下載並測試用右下角單一卡片；訊息中心只綁訓練事件；/edit-video 有佇列但不是全域出口；音樂庫有自己的進度。統一方式由領導決定。

## 10. 端到端狀態（未完成）

- 指令→後端→通知卡片→輸出位置 的端到端實跑**尚未完成**：後端 runOne 的 inapp 流程還沒寫（見 docs/HANDOFF-video-report-inapp.md）。
- 真桌面版與網頁版實跑：未做。`E:/Temp/fa-measure.lock` 由另一個 session（owner=local_49f6c57d…，video-report-nl）持有，依規定不刪鎖，本次沒有啟動真桌面版，也沒有量測。

## 11. 第三輪（2026-12-06，worker）實作與現況

提交：892b30577（三種產生器＋單元測試）、b1fbcb4d5（接真依賴、runPipeline 分流、通知接線、嵌入）。

已接上（程式已寫，單元測試通過；**未在真桌面版或網頁版實跑**）：
- Whisper：`_videoReportInappDeps().transcribe` 走 `_decodeAudioForWhisper` → `_getWhisperTranscriber` → `_runWhisperWindowed`（與 /media-transcribe 同一條路徑，WebGPU 失敗退 CPU）。
- 影格：`captureFrame` 用 video＋canvas，seek 後畫 jpg（寬上限 1280，品質 0.85）。
- 關鍵影格候選＝每一段有聲音的段落起點（`minGap 0.5 秒`、`maxSlides 不限`）；段落間超過 30 秒沒有候選時，`chooseKeyframes` 補固定間隔影格。**每個聲音段落都有一張**（候選全進來，只去掉 0.5 秒內的重複）。
- pptx：PptxGenJS（LAYOUT_WIDE，字體 Microsoft JhengHei，`lang: zh-TW`）；影格左、文字右，字級用核心的字級規則。
- docx：`FaDocRender.toDocxParts`（docgen 同一套 XML）＋ 影格以 drawing 段落插入（docgen 模型本身不支援圖片，這是後處理，不動 docgen 檔）。
- pdf：pdfMake，橫向 960×540 pt，每張一頁；中文字型沿用 `_faEnsureCjkFontRegistered`（Noto Sans TC）。
- 後端分流：`fap` 執行器傳入 `backend`；預設 `inapp`，只有 `backend: 'python'` 才走舊流程。內建時不落地本機、位元組直接交付（網頁版可跑）。
- 通知：入口 `deps.onVideoStage` → `nt.setItem(running)`、`nt.update(stage/progress)`；結束沿用既有的 `setItem ok/failed`＋`finish`。

**未完成／未驗證（照實寫）**：
1. **長影片分段解碼：未做。** 目前仍整檔 `decodeAudioData`（與 /media-transcribe 相同）。記憶體數字未量。這是使用者要求的項目，尚未達成。
2. **長影片上限：未設**（`limitSec: null`），需實測後決定。
3. **未量耗時與記憶體。** 數字一個都沒有。
4. **未真實跑：** 真桌面版與網頁版都沒跑。原因：`E:/Temp/fa-measure.lock` 由 `video-report-nl`（owner 為領導 local_49f6c57d…）於 22:42:27 取得，owner.txt 還在，且該鎖對應的 Electron 行程仍在跑（PID 1267 等，2026-12-06 22:51 啟動）。依規則不刪別人的鎖，所以本輪沒有取得鎖、沒有啟動真實應用程式。
5. pptx 中文字型：依賴 `Microsoft JhengHei` 的使用者機器字型；頁面轉圖看不疊字**尚未驗證**。
6. CDN 依賴（pptxgenjs、pdfmake、JSZip、Noto Sans TC）仍需網路；離線 vendor 未決定。
7. 嵌入：`scripts/embed-video-report.js` 的 SRC_FILES 已加入 video_report_core、inapp_run、inapp_render；`--check` 通過。

單元測試（本輪）：inapp_run 10 項、inapp_render 5 項、fap_core 16 項、batch_core 32 項、inapp_core 12 項、video-report-command 6 項、tool-shape 通過。

## 12. 改用統一入口 FaDocOffice（2026-12-06，第四輪）

- 已 cherry-pick（分支 claude/skills-builtin-docgen-cc1cb6）：`a400357d4`、`42cdec731` → 本分支 `7b54714df` 起的提交（統一入口 `renderer/src/docgen/docgen_office.js`）。未改入口作者的檔案。
- 三種格式一律經 `FaDocOffice.render`：pptx（PptxGenJS）、pdf（pdfmake，每張一頁，座標與 pptx 相同）、docx（純內建，影格為 `{t:'img'}` 區塊）。不再接 deck_export，也不再自己做 drawing 後處理。
- 嵌入：`video_report_docgen_host.js` 一行（把頁面 const 的 `FaDocRender` 掛到 self，入口工廠才拿得到）＋ `docgen_office.js` 嵌入 VIDEO-REPORT 區塊。`--check` 通過。
- 單元測試：inapp_render 4 項（經真實 FaDocOffice，假 PptxGenJS／pdfMake）、docgen_office 29 項、docgen_office_images 21 項、inapp_run 10 項全綠。

**入口缺的面（回報領導，由入口作者補；本分支不改它的檔）**：
1. 投影片字級：固定 20pt，沒有依核心 `size` 自動縮；長文字會溢出版面。
2. 續頁：核心 `expandSlides` 已先切頁（標題帶「續 n/m」），入口本身不會自動續頁。
3. 影格位置：固定框內等比置中，沒有依影格比例或文字量調整。
4. 逐字稿欄：投影片模型沒有逐字稿欄；逐字稿只放在 docx 末段。
5. pdf 頁寬是 13.333 吋（約 959.98 pt），不是精確 960 pt。

**未驗證**：真實檔的視覺（中文不疊字、影格在位）尚未以真機確認；瀏覽器內載入的 `FaDocOffice` 只靠 `video_report_docgen_host.js` 這一行橋接，尚未在真頁面跑過。真機實跑仍被 `E:/Temp/fa-measure.lock` 擋住（見 §11）。

## 13. 桌面版整條指令實跑：放棄（2026-12-07）

- 依領導轉達的使用者指示，桌面版整條指令實跑不再是發布前的關卡，本輪停止追查。
- 已取到的證據：`/media-transcribe-videos` 的解析器拒絕了測試腳本傳入的路徑寫法（反斜線／磁碟機代號 token 被當成非存取點路徑），因此指令沒有進到工具；結果檔記錄的錯誤為「這些不是存取點路徑」。
- 另有早先一次執行留下三個輸出檔（pptx／docx／pdf，00:32），但那次執行的結束記錄沒有寫入完成，兩次的紀錄彼此對不上，根因未找到。
- 未記錄時間與記憶體的成功數字；未查明的部分不做推測。
- 測試用 Electron 與輔助伺服器已全部關閉，測試用的 `floating-assistant.js` 已還原（工作目錄與 HEAD 一致）。
