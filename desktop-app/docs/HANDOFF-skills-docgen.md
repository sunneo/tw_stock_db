# 交接：技能 pptx／docx／pdf 接線到內建產生器

分支：`claude/skills-builtin-docgen-cc1cb6`（工作樹 `musiclib-export-big-859ca3`）。盤點見 `desktop-app/docs/REPORT.skills-docgen-wiring.md`。

## 已完成

1. 盤點（REPORT）：內建產生器、外部相依（Word／LibreOffice／Python）、影片報告線、技能、說明文字，全部附 file:line。
2. 統一入口 `desktop-app/renderer/src/docgen/docgen_office.js`（UMD）。
   - `render(kind, input, opts) → Promise<Uint8Array>`
   - `kind='docx'`：純內建（`FaDocRender.toDocxParts` ＋ 內建 STORE zip 寫入器），不需要任何函式庫或外部程式。
   - `kind='pdf'`：`FaDocRender.toPdfmake` ＋ 注入的 `opts.libs.pdfmake`（需已註冊字型）。
   - `kind='pptx'`：`input = { title, slides:[{ title, lines:[字串], notes? }] }` ＋ 注入的 `opts.libs.PptxGenJS`。
   - `opts.fonts = { latin, eastAsia, mono }`，預設皆 `Microsoft JhengHei`；`opts.lang` 預設 `zh-TW`。
   - 缺注入的函式庫時明確回錯，不改走外部程式。
   - `zipStore(files) → Uint8Array`、`crc32(bytes)` 也對外匯出。
3. 測試 `desktop-app/scripts/docgen-tests/docgen_office.test.js`：29 項通過（`node scripts/docgen-tests/docgen_office.test.js`）。既有 `docgen.test.js` 47 項仍通過。
4. 真實產出（測試用，放 `E:\Temp\skills-docgen\`，不進 repo）：
   - `built-in-test.docx`（純內建，`unzip -t` 通過）
   - `built-in-test.pdf`（pdfmake 0.2.9 ＋ 微軟正黑體 TTF，由 `msjh.ttc` 第 0 字型拆出）
   - `built-in-test.pptx`（PptxGenJS 3.12.0 ＋ jszip 3.10.1；`unzip -t` 通過；slide XML 的字型為 Microsoft JhengHei，9 處）
   - 產生腳本：`make_docx.js`、`make_pdf.js`、`make_pptx.js`；測試用字型與套件也在 `E:\Temp\skills-docgen\`。

## 影片報告介面（給 video-report-inapp-2，本次未接，請領導轉交）

影片報告線不動，統一入口已可直接用：

```js
const FaDocOffice = require('./renderer/src/docgen/docgen_office.js');   // 或 window.FaDocOffice（瀏覽器）
await FaDocOffice.render('pptx', { title, slides: [{ title, lines, notes }] }, { libs: { PptxGenJS }, fonts: { latin: 'Microsoft JhengHei', eastAsia: 'Microsoft JhengHei', mono: 'Microsoft JhengHei' }, lang: 'zh-TW' }); // → Uint8Array
await FaDocOffice.render('docx', docModel, { fonts, lang });                    // 不需要任何 libs
await FaDocOffice.render('pdf', docModel, { libs: { pdfmake }, fonts, lang });  // pdfmake 需已註冊字型
```

注意：瀏覽器版 `docgen_office.js` 依賴 `window.FaDocRender`（`docgen_render.js` 先載入）。影片報告若要在 Python 之外產出 pptx，目前只支援投影片規格的文字與備註；圖片、表格、版面還沒有內建對應，這些需要之後補。

## 未完成

1. **B1／B2（合併成 PDF 的 Office 路徑）未改**。`renderer/src/floating-assistant.js:168763-168848` 仍是 Word → LibreOffice → 簡化版的順序，`merge_pdfs` 的說明（`:118833-118854`）也沒同步。這需要改來源區段並重新建置嵌入產物，本次未做。
2. **真機視覺驗證未做**。pdf、pptx 的「中文有沒有疊字」需要光柵化，這台沒有 poppler、沒有 LibreOffice，瀏覽器窗格也不能開本機 PDF。目前只驗證了結構（字型名稱、zip 完整性），沒有看過圖。需要用真實 Electron（見記憶「桌面版實機驗證做法」）或有光柵化工具的機器補做。
3. 影片報告（`renderer/video-report/build_report.py`、`scripts/video-report*`、`main-ext.js:328`）依指示不動。
4. 外部技能（`anthropic-skills:pptx／docx／pdf`、`video-to-report`）是應用程式外的 SKILL.md，不在本 repo。

## 注意

- 測試用的 `msjh.ttf`（由 TTC 拆出）與 pdfmake、pptxgenjs、jszip 僅存在 `E:\Temp\skills-docgen\`，不進 repo，不可再散布。
- pdf 與 pptx 路徑需要 CDN 函式庫，除非 host 用 `FloatingAssistant.setAssetUrls` 覆寫成自家 vendor 路徑。

## 第二段交接：Python API 橋接（尚未開始實作）

領導追加的主軸：技能或工具的 Python 程式呼叫 python-pptx／python-docx／reportlab 時，橋接到內建 FaDocOffice，不需要裝這些套件、不需要 LibreOffice。

### 已查到的既有機制（要重用，不另起爐灶）
- `renderer/src/pybridge/fa_bridge.py`：Python 端通道。桌面版用檔案信箱（`FA_BRIDGE_RPC` 資料夾，`req-<id>.json`／`res-<id>.json`）；網頁版（Pyodide）用 `_fa_pybridge` JS 模組。入口 `fa_bridge.call(op, args)`。
- 墊片套件：`renderer/src/pybridge/{playwright,numba,cupy,torch,openai,anthropic}/…`，由 `FA_PYBRIDGE_FILES`（`renderer/src/floating-assistant.js:4642` 起，嵌入產物）載入；墊片把公開 API 轉成 `fa_bridge.call`。
- 主機端 op 分派：`renderer/src/floating-assistant.js:129261` 起（`if (op === 'pw.goto')`）。新增 op（例如 `docgen.render`）加在這裡。
- 腳本需不需要墊片：`renderer/src/pybridge/fa_gpu.py:448-455`（`script_needs_shim`，正則），`fa_run.py:74-79` 依此決定是否插入墊片路徑。新增 pptx／docx／reportlab 要同樣規則（同一個正則風格）。

### 設計（建議）
1. 墊片目錄 `renderer/src/pybridge/pptx/`、`docx/`、`reportlab/`（fpdf 同理）：提供 `Presentation`、`slides`、`shapes`、`text_frame`、`paragraphs`、`runs`、`font`、`add_picture`、`add_table`、`notes_slide`、`save`（檔案與位元組）等面；內部把投影片或文件收成模型，呼叫 `fa_bridge.call('docgen.render', {kind, model})`。
2. 主機端 op `docgen.render`：呼叫 `FaDocOffice.render(kind, model, opts)`（renderer/src/docgen/docgen_office.js）。pdf／pptx 需要的 pdfmake／PptxGenJS 由主機注入，已有 `FloatingAssistant.setAssetUrls` 管 CDN 位置。
3. 不支援的呼叫一律丟 `NotImplementedError("尚未支援：完整名稱")`，不得靜默忽略；缺口清單寫進報告。
4. 影片報告的 `python` 後端與這條橋接分開：影片報告內建後端直接用 JS 產生器（同一個 FaDocOffice 入口）。

### 尚未完成
- 盤點技能實際用到的 API 面（以 repo 內技能與範本程式碼為準）：目前 repo 內 `skills/` 沒有 pptx／docx 用法，需從 `renderer/src/` 的範本與 `scripts/` 找 `from pptx`、`import docx`、`reportlab` 的實際呼叫。上面的 grep 只找到 `renderer/video-report/build_report.py`（影片報告線，不動）與 `scripts/video-report/*`（不動）。
- 墊片與 op 尚未寫。
- 桌面版與網頁版的真實驗證尚未做（網頁版要用 Pyodide 路徑）。
- B1／B2（合併成 PDF 的 Office 路徑）尚未改。
