# 現有文件檢視能力調查（pptx／docx／pdf）

調查對象：`desktop-app/renderer/src/floating-assistant.js`（原始碼，行號以此檔為準）與相關模組。日期 2026-12-14。

## 1. pdf：已有檢視器

- `_ensurePdfJsLoaded()`（floating-assistant.js:150047）：第一次用到時才載入 pdf.js 3.11.174（網址在 `FA_ASSET_URLS.pdfJs`，約 :85393），沒有網路時走 CDN 後備。
- `_openPdfViewer(blob, filename)`（:150400）：跳出浮動視窗，上一頁／下一頁、縮放，密碼保護 PDF 會跳密碼框。
- 入口：下載卡片的按鈕（:182426）、附件 chip（:183071）。
- 結論：**沿用，不改**。

## 2. HTML／SVG：已有檢視器（作為同類做法的參考）

- `_openSvgViewerModal(blob, filename)`（:168861）、`_openHtmlViewer(title, html, key)`（:169807）。
- 入口：卡片按鈕（:182436、:182447）。
- 這兩個是「跳出視窗」的範式，新的 pptx／docx 檢視器沿用同樣的做法。

## 3. pptx：沒有忠實的唯讀頁面檢視

| 入口 | 位置 | 實際做什麼 | 夠不夠 |
|---|---|---|---|
| `/media-open-presentation` | deck_tools.js:1206；floating-assistant.js:91911 | 只開 `.deckpack`（簡報封包），不讀 pptx | 不適用 |
| `open_existing_presentation` 工具 | floating-assistant.js:91793 | 把 pptx 轉成簡報模型（deck），用簡報播放器播 | 不忠實：版面會重排，不是 pptx 原樣 |
| `_pptxToDeck(record, opts)` | floating-assistant.js:91615 | 讀 pptx 結構（頁文字、表格、圖、講者備忘稿、主題色）產生 deck YAML 草稿，給模型用 | 是「理解」用的摘要，不是畫面 |
| 檔案種類表 | floating-assistant.js:80289（kind `deck`，viewer 寫「簡報播放器／簡報編輯器」） | 卡片與附件按了就進簡報編輯器 | 會改寫內容，不能當唯讀檢視 |

- 結論：**缺**。需要新做「pptx 唯讀頁面檢視」，逐頁忠實呈現（位置、字型、色彩、圖片、層序）。

## 4. docx：沒有唯讀檢視，只有區塊式編輯器

| 入口 | 位置 | 實際做什麼 |
|---|---|---|
| `/edit-docx` | floating-assistant.js:72604；`renderer/src/edit/docx_host.js:50` | Word 文件編輯器（區塊式）。能改、能存，沒有唯讀模式 |
| 檔案綁定 | `renderer/src/edit/file_host.js:64` | 副檔名 `.docx` 走 `edit-docx` |
| 讀取 | `renderer/src/edit/docx_core.js`（`C.read`） | 只抽出編輯需要的區塊，不還原絕對定位的文字方塊與圖形 |

- 結論：**缺**。編輯器不顯示頁面版面，也不能用來驗版面。需要新做「docx 唯讀頁面檢視」。

## 5. 產生器（被檢視的對象）

- pptx：`renderer/src/docgen/docgen_office.js:234`（`pptxBytes`，PptxGenJS 注入）。
- docx：同檔 docx 路徑，OOXML 寫出（`docgen_render.js:195` `toDocxParts`）。
- pdf：`docgen_office.js:264`（pdfmake 版）與 `media/video_material_pdf.js`（純 JS 寫入器）。
- 三者共用 `docgen_vector.js` 的版面（`docgen_office.js:112` 的投影片座標，SLIDE_W 13.333 英吋）。

## 6. 建置與嵌入機制

- 原始碼只有 `renderer/src/floating-assistant.js` 一個，`build-assistant.js` 把它壓縮成 `renderer/floating-assistant.js` 與 `.min.js`。
- 純函式模組不會自動被載入，要由 `scripts/embed-video-report.js` 把來源原樣嵌進 `floating-assistant.js` 的標記區塊（`VIDEO-REPORT-BEGIN/END`，插在 `class FloatingAssistant` 之前）。
- 新模組用同一套方式：新增 `scripts/embed-docview.js`，標記區塊 `DOCVIEW-BEGIN/END`。

## 7. 缺口摘要

1. pptx 唯讀頁面檢視：缺（第 3 節）。
2. docx 唯讀頁面檢視：缺（第 4 節）。
3. 卡片／附件「檢視」按鈕與斜線指令：pptx、docx 都沒有。
4. 程式介面：把任一頁轉 PNG 並回傳每段文字的座標：沒有（驗版面目前靠本機 LibreOffice）。
5. pdf：有，沿用。

## 8. 調查時的限制

- 沒有執行桌面版，行號與結論來自讀原始碼。
- pdf.js 需要網路（CDN）。離線時 pdf 檢視會失敗，這是既有行為，未改。
