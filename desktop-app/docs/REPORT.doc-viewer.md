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

## 9. 做了什麼（2026-12-14）

模組都在 `renderer/src/docview/`，原始碼嵌入 `floating-assistant.js` 的 DOCVIEW 標記區塊（`node scripts/embed-docview.js` 產生，`--check` 驗證同步）。

| 檔案 | 作用 |
| --- | --- |
| `docview_xml.js` | 最小 XML 解析器（瀏覽器與 node 都能跑，不用 DOMParser） |
| `docview_core.js` | 單位換算、文字排版（斷行、對齊、段距、垂直錨點）、一頁 → SVG、文字座標 probe、表格 → 項目 |
| `docview_pptx.js` | pptx 讀取：投影片順序與大小、形狀、圖片（含裁切）、連接線、群組、表格；佔位符與背景從版面、母片繼承 |
| `docview_docx.js` | docx 讀取：樣式鏈、段落流排版與自動換頁、`pageBreakBefore`、`w:br` 分頁、分節、錨定圖形（依 relativeFrom）、文字方塊、行內圖、表格（列不切開） |
| `docview_host.js` | 瀏覽器轉接：`window.FaDocView`，檢視視窗（唯讀，上下頁、縮放、存成 PNG） |
| `docview_zip_node.js` | node 測試用的 zip 讀取（zlib），不嵌入 |
| `docview_core.test.js` | node 測試：52 項（單元 + 樣本三格式比對） |

使用者入口（都是唯讀，不改檔案）：
- 檔案卡片：`.pptx`、`.docx` 多一顆「🔍 檢視」按鈕（`buildDownloadFileCard`）。
- 附件 chip：`.pptx`、`.docx` 點了進檢視器（上傳附件列）。
- 斜線指令：`/view-docx`、`/view-pptx`（跳出選檔視窗，沿用 `/media-open-presentation` 的做法）。
- 功能清冊：`features/ai-features.yaml` 新增 `office-viewer`（`node scripts/ai-features.js check` 通過，85 項）。

程式介面（驗證入口，取代本機 LibreOffice）：
- `FaDocView.readPages(blob, name, JSZip)` → `{ kind, pages, warnings }`
- `FaDocView.pageTexts(page)` → 每段文字的實際座標（pt，原點左上）：`text, x, y（行頂）, w, h, base（基線）, size, font, color, b, i`
- `FaDocView.pagePng(page, scale)` → Promise<Blob>（PNG，預設 2 倍）
- `FaDocView.pageSvg(page)` → SVG 字串

## 10. 驗證結果

用教材重建的 `E:/Temp/video-material/node-e2e/cvc.{pptx,docx,pdf}`（11 頁，只讀）：

| 比對 | 結果 |
| --- | --- |
| 三種檔案每頁文字行數 | 全部相同（4、13、27、27、27、21、9、4、35、9、9，共 185 行） |
| pptx 與 docx 的文字內容 | 185 行全部相同 |
| pptx 與 docx 的 x、基線、字級（0.5pt 內） | 185 行全部一致 |
| pdf 的字級 | 185 行全部一致 |
| pdf 的基線 | 185 行全部一致（0.00pt） |
| 含中文的行，pdf 與檢視器的 x | 53 行全部一致（0.00pt） |
| 拉丁字的 x，pdf 與檢視器 | 132 行中 58 行相差超過 0.5pt，最大 12.6pt（見第 11 節） |

單元測試：`node renderer/src/docview/docview_core.test.js` → 全部通過 52 項。
建置：`node build-assistant.js`（NODE_PATH 指向另一個 checkout 的 node_modules，未安裝、未做目錄連結）。

## 11. 已知限制與差異

1. **拉丁字寬不完全忠實。** pdf 產生器用嵌入的 Noto Sans TC（字身實際寬度）排拉丁字；pptx／docx 是交給 Office 在看的時候排，檢視器沒有字型檔，只能用估計寬度（採 Helvetica AFM 表，與 PDF 產生器的 ASCII 寬度一致）。結果：置中的拉丁字 x 可能差幾 pt（最大 12.6pt，在 90pt 粗體 "CVC" 上）。中文字寬是 1 em，與 pdf 完全一致。
2. **基線採專案約定：行框頂端 + 0.8 倍字級。** 這與 `docgen_vector.js` 的版面約定相同；一開始檢視器用 0.92，與 pdf 相差 3.6pt，已修正為 0.8（檢視器的錯）。
3. **沒有的功能（會進 warnings，不會默默漏掉）：** 頁首頁尾、清單編號（numbering.xml）、圖形群組（wpg）、圖表（chart）、VML（w:pict）、漸層與圖案填滿（漸層取第一色）、自訂幾何（custGeom 以矩形代替）、EMF／WMF 圖片、多欄、段落內的分頁位置（只在段落結束後換頁）、表格跨頁切列（整列移到下一頁）、母片的文字樣式（字級與字型只看 run 本身與主題字型）。
4. **docx 排版是近似的。** Word 的真實換頁與行距由 Word 決定；檢視器依同樣的規則估算（行高 = 字級 × 1.2，單行距）。對 docgen 產生的版面（每頁用錨定圖形與文字方塊、`pageBreakBefore` 換頁）結果與 pptx 一致；一般文件的換頁位置可能與 Word 不同。
5. **pdf 沿用既有檢視器**（pdf.js，`_openPdfViewer`），需要網路載入 pdf.js；本次沒有改它。
6. **未在桌面版實機確認。** 卡片按鈕、附件 chip、斜線指令與 `openViewer` 視窗只做了語法檢查與讀碼，沒有在桌面版裡按過。瀏覽器實測見下一段（只用 `FaDocView` 的 `readPages`、`pageSvg`、`pagePng` 與 `pageTexts`，不含桌面版的視窗接線）。

### 瀏覽器實測（本機 harness，不在 repo 內）

用 `renderer/src/docview/` 的原始碼（經本機靜態伺服器載入）＋ JSZip 3.10.1 ＋ pdf.js 3.11.174，把 cvc 的 pptx、docx、pdf 第 1 頁與第 4 頁並排：
- 第 1 頁：pptx 與 docx 的檢視器畫面一致（膠囊、置中大字、黃色圓角方塊）；pdf.js 的版面位置與兩者一致。
- 第 4 頁（有圖片裁切與箭頭）：pptx 與 docx 一致；docx 檢視器與 pdf.js 一致（圖片疊在黃色方塊上的位置相同）。
- `pagePng` 兩頁都產生了 PNG（約 100KB 與 250KB，2 倍）。
- 實測中發現並修正兩個檢視器的錯：(a) 空的 `<a:ln/>`（沒有顏色）被畫成黑色框線，pptx 與 docx 都改為沒有框線；(b) 每個中文字被切成一段文字，改為同一 run 的相鄰字併成一段。

## 12. 給領導：產生器的問題（不是檢視器的）

- `renderer/src/media/video_material_pdf.js` 只支援 Latin-1（`checkText` 遇到 > 255 的字元就丟錯，「中文需內嵌字型，尚未實作」）。但 e2e 的 pdf 是另一條路徑（pdfmake／docgen_office，嵌入 Noto Sans TC），所以中文教材在這個 pdf 寫入器下會失敗。需要確認 `/media-video-material` 的 pdf 輸出走的是哪一條。
- 產生器的 pdf 排拉丁字用嵌入字型的實際寬度，而 pptx／docx 交給 Office 排。同一段拉丁字置中時，pdf 與 pptx 的 x 會差幾 pt。若要三者完全一致，pptx／docx 要改成固定座標（不靠 Office 的置中）或 pdf 要改用同一套估計寬度。

## 13. 用目前產生器重新產生的 cvc 樣本（2026-12-14，領導要求）

來源：`E:/Temp/video-material/pdfcheck/spec.json`（cvc 的向量版面規格，8 頁，只含內容頁，沒有附錄頁）。
- pptx、pdf：`FaDocOffice.render` 在瀏覽器（pdfmake 0.2.9＋NotoSansTC、PptxGenJS 3.12.0，與 app 的 video-material render 相同參數）產生，輸出在 `E:/Temp/claude/s/111063567127/scratchpad/regen/cvc-new.{pptx,pdf}`。與 Dec 13 的 pdfcheck 檔案大小相同（內容有差，應是時間戳）。
- docx：`scripts/docgen-tests/docx_layout_dump.js` 產生，輸出在 `regen/docx/out.docx`。
- 因為 spec 只含 8 頁，這組與 node-e2e 的 11 頁（含附錄）不一樣。附錄頁要重跑完整的影片教材流程才有，這次沒有重跑。

比對結果（132 行）：
| 比對 | 結果 |
| --- | --- |
| 頁數、每頁行數（pptx、docx、pdf） | 全部相同（8 頁，132 行） |
| pptx 與 docx 的文字內容 | 全部相同 |
| pdf 基線與 pptx 檢視器基線 | 全部相同（0.00pt） |
| pdf 字級 | 全部相同 |
| 含中文的行，pdf 與檢視器的 x | 全部相同 |
| 拉丁字的 x，pdf 與檢視器 | 76 行超過 0.5pt（已知，見第 11 節第 1 點） |
| **docx 與 pptx 的垂直位置** | **132 行全部不同，基線差恆為 −0.32 倍字級** |

docx 垂直位置的差（第 13 節的主要發現）：
- 新產生器的文字框是 2.2 倍字級高、`anchor=ctr`、中心上移 0.37 倍字級（`docgen_office.js:434–437`）。
- 檔內註解寫明「0.37 是實測擬合值，不是字型規格；換字型要重測（pdf_position_check.py）」。這個擬合是對 LibreOffice 的排版結果做的，不是 Word 或 PowerPoint 的規格。
- 檢視器照 OOXML 的 ctr 規則排：行框 = 字級 × 1.2，置中於文字框，基線 = 行框頂端 + 0.8 倍字級。結果 docx 的基線比 pdf 與 pptx 高 0.32 倍字級（22pt 字差 7.0pt，90pt 字差 28.8pt）。
- 這個差是常數比例，所以是產生器的擬合值與檢視器的行框模型合起來的結果。檢視器的行框模型不是 JhengHei 的實際字型度量，即使換成 1.33 倍的行框，也只能補回約 1.4pt（22pt 字）與 5.9pt（90pt 字），補不完。要解決要由產生器改方案，例如改用頂端對齊（anchor=t）、或重新擬合。
- 同一個現象也出現在 `node-e2e/final-node/cvc.docx`（同樣的 ctr 版面，185 行全部不同），所以不是這次新產生才有的。

e2e 樣本逐一看過（`E:/Temp/video-material/e2e/` 與 `node-e2e/` 底下所有有 pptx／docx／pdf 的資料夾）：
- `node-e2e/cvc`、`node-e2e/dbg-docx/cvc`：11 頁，docx 與 pptx 的文字與座標 185 行全部一致（0 差異）。這兩組的 docx 版面是舊版（ctr 擬合之前）。
- `e2e/cvc6/CVC`：6 頁，99 行全部一致。
- `node-e2e/multi/cvc0`：pptx 124 頁、pdf 125 頁，docx 與 pptx 436 行一致；pdf 頁數差 1 頁，未追查。
- `e2e/cvc_labels/CVC`、`cvc_labels_run3/CVC`：9 頁。舊版的流程式 docx，每頁只有一張內嵌圖（沒有文字框），所以 docx 的文字項目比 pptx 少。這是檔案內容本身，不是檢視器的錯；檢視器有把圖畫出來（每頁 1 張）。
- `node-e2e/final-node/cvc`：ctr 擬合版，見上。
- `e2e/check*`、`check4/*`、`cvc6-render/*`：單頁或中途的除錯檔，只做了能不能開啟的檢查（pdf 單頁檔可以開；`check4/dx` 的部分 docx 檔沒有 pptx 可比）。

## 14. Latin-1 PDF 寫入器（`video_material_pdf.js`）的呼叫點

- `buildPdf`、`drawPage`、`layoutIssues`：只在模組本身與測試檔（`video_material_core.test.js`）裡出現，**線上流程沒有呼叫者**。
- `measure`（Helvetica 字寬）：只被 `layoutIssues`（版面檢查）用，所以也沒有線上呼叫。
- 影片教材的 pdf 輸出實際走 `FaDocOffice.render('pdf', …)`（pdfmake＋NotoSansTC，`floating-assistant.js` 的 video-material 依賴注入 `render.pdf`，約 177905 行）。所以中文教材的 pdf 不會丟「只支援 Latin-1」的錯。
- 結論：Latin-1 限制不影響線上功能。沒有人用，只留著當測試用的參考實作；本次不刪，要刪的話由領導決定。

## 15. 網頁版內建瀏覽器實測（領導要求第 3 點）：未完成，阻礙如下

- 網頁版 `web/index.html` 載入後，頁面先跑「初始化資料庫」，要抓 manifest，本機沒有這個伺服器（404），整頁被模態框擋住。
- AI 分頁預設關閉（設定裡「啟用AI助理分頁」未勾，且在隱藏的設定面板裡）。只能用腳本把勾選打開，這不是使用者的操作路徑。
- `/view-docx`、`/view-pptx` 要跳出系統選檔視窗，內建瀏覽器無法替我選檔案。
- 卡片的「🔍 檢視」按鈕要有一則助理訊息帶 `_downloadFile`，需要模型產生；附件 chip 要透過附件上傳，同樣要選檔。
- 已做到：頁面與助理類別、`window.FaDocView` 都有載入（JavaScript 檢查）。未做到：實際按下任何一個按鈕或斜線指令。
- 建議：在桌面版或真的網頁版上手動按一次，或給我一個能選檔的測試入口。

## 16. docx 文字框改為可由規範算出位置（領導決定，取代 §13 的 2.2 倍框高與 −0.37 字級位移）

改動（`renderer/src/docgen/docgen_office.js`，文字框的 `vecShapeXml`）：
- `bodyPr`：`anchor="ctr"` 改為 `anchor="t"`，內距維持 0；框頂端 = 版面的行框頂端 `y`（與 pdf、pptx 同一個 y）。
- 行距：`w:line="auto"` 改為固定行距 `w:lineRule="exact"`，值 = 1.0 倍字級（`w:line = 字級 × 20`）。
- 框高 = max(版面的 h, 1.2 倍字級)，不再是 2.2 倍。
- 拿掉 0.37 倍字級的中心位移與 2.2 倍框高（不再有實測常數）。

基線的推導，以及規範沒有定義、要靠假設的地方：
1. **規範可算的部分**：固定行距時，基線位置 = 行頂 + 行距 − 下行高（descent）。行距 = 1.0 倍字級，所以基線 = 行頂 + 1.0 倍字級 − 下行高。
2. **假設（規範沒有定義）**：下行高 = 0.2 倍字級。多數拉丁與 CJK 字型的 descent 大約在這個值附近，但這不是任何一個字型的實際規格。於是基線 = 行頂 + 0.8 倍字級，與版面約定（docgen_vector.js：基線 = 行框頂端 + 0.8 倍字級）一致。
3. **檢視器對應的規則**（`docview_core.js` 的 `baseOffset`）：固定行距時基線 = 行頂 + L − 0.2 倍字級；其他行距（單倍、百分比）基線 = 行頂 + 0.8 倍字級。pptx 的文字框仍是百分比行距，所以沒有改變。
4. **未驗證的風險**：Word 與 PowerPoint 在固定行距下，若字型的上行高大於行距，字頭可能被裁切；`wrap="none"` 的文字框裡置中，規範沒有明確寫是否相對於框寬。這些都沒有在 Word 或 PowerPoint 裡實測（本機沒有這些程式，也不准用）。
5. **pdf、pptx 的基線也是同一個 0.8 倍字級的約定**，在真正的 PowerPoint 裡是否吻合沒有實測，只能和版面約定比對。

測試（`scripts/docgen-tests/docgen_vector.test.js`）：
- 舊的兩個檢查（≥2.2 倍框高、anchor=ctr）換成新的：`anchor="t"`、內距 0、`w:line="1440" w:lineRule="exact"`（72pt 字級）、文字框頂端 = `V.layoutPage` 算出的 y（誤差 0.05pt 內）。
- 結果：docgen_vector 16/16 通過；`docview_core.test.js` 52/52 通過。

嵌入區塊：`scripts/embed-docview.js` 與 `scripts/embed-video-report.js` 都已重跑，`--check` 都一致（VIDEO-REPORT 的 docgen_office.js 也在它的來源清單裡）。

驗收（cvc 8 頁，`E:/Temp/video-material/pdfcheck/spec.json` 重新產生的 docx、pptx、pdf；比對用 `pageTexts` 與 pdf 內的 Tm 座標）：
- 文字內容、行數、字級：全部相同，132 行。
- **基線差（docx 對 pdf）最大 0.005pt**；docx 對 pptx 最大 0.000pt；pptx 對 pdf 最大 0.005pt。全部在 1pt 內。
- 層序：文字的 relativeHeight 在同頁所有形狀之上（測試 `docx：文字的上下層在同頁所有形狀之上`，通過）。
- `pagePng` 逐頁看過（8 頁，pptx／docx／pdf.js 並排）：文字都在色塊上面，位置與 pdf 一致，沒有被蓋住。

沒做到的：
- **附錄頁（9–11）沒有驗收。** 這組規格只有 8 個內容頁。完整的 11 頁附錄需要重跑影片教材的完整流程，這次沒有重跑（沒有規格檔，也沒有看圖模型的輸出）。所以「全部頁面（含附錄）」沒有達成，只有 8 個內容頁。
- pdf、pptx 的 8 頁產物是這次新產生的，但它們的產生器程式碼沒有改；它們與舊的 pdfcheck 產物大小相同，內容的時間戳不同。
- §13 的結果（docx 垂直位置差 0.32 em）是改動前的數字，已被本節取代。
