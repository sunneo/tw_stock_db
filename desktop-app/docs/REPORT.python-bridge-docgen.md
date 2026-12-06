# 報告：Python API 橋接到內建 FaDocOffice（pptx／docx／reportlab）

分支 `claude/skills-builtin-docgen-cc1cb6`。接續 `HANDOFF-skills-docgen.md`「第二段交接」。

## 1. 實際用到的 API 面（以程式碼為準）

| 套件 | 來源（file:line） | 用到的呼叫 |
|---|---|---|
| python-pptx | `renderer/video-report/build_report.py:11-13`、`:164-178`、`:121-158` | `Presentation()`、`prs.slide_width／slide_height`、`prs.slide_layouts[6]`、`prs.slides.add_slide`、`slide.shapes.add_picture(path, L, T, width=)`、`shapes.add_textbox(L,T,W,H)`、`tf.word_wrap`、`tf.vertical_anchor=MSO_ANCHOR.TOP`、`tf.paragraphs[0]`、`tf.add_paragraph()`、`p.line_spacing`、`p.add_run()`、`run.text`、`run.font.size／bold`、`run._r.get_or_add_rPr()`（a:latin／a:ea／a:cs 的 typeface、lang）、`p._p.get_or_add_endParaRPr()`、`prs.save`；`pptx.util.Inches／Pt`、`pptx.enum.text.MSO_ANCHOR`、`pptx.oxml.ns.qn` |
| python-docx | `build_report.py:15-16`、`:200-225` | `Document()`、`doc.styles["Normal"／"Heading n"].element.get_or_add_rPr()`、`paragraph_format.line_spacing`、`add_heading(text, level)`、`add_paragraph(text)`、`add_picture(path, width=)`、`doc.paragraphs[].runs[]._r.get_or_add_rPr()`、`doc.save`；`docx.shared.Inches／Pt`；`docx.oxml.ns.qn`（build_report 本身沒用，但 `set_docx_run_font` 用的 `w:rFonts` 形式與之一致） |
| LibreOffice（外部程式，要攔） | `build_report.py:260-272` | `subprocess.run([soffice, -env:UserInstallation=…, --headless, --convert-to, pdf, --outdir, …, pptx])`；`:229-258` 另用 PowerShell CIM 找行程（攔下後不會有 LibreOffice 行程，查詢仍會跑一次，成本可忽略） |
| reportlab（技能與範本的常見寫法，repo 內沒有實際呼叫） | 依慣用 platypus 寫法 | `SimpleDocTemplate(path).build(story)`、`Paragraph(text, style)`、`getSampleStyleSheet()`、`Spacer`、`PageBreak`、`Table(data)`、`Image(path, width=)`；`pdfgen.canvas.Canvas`（絕對座標）不支援，見 §4 |

repo 內真正 `import pptx／docx` 的只有 `build_report.py`（影片報告線）。技能目錄 `desktop-app/skills/` 沒有 pptx／docx／pdf 呼叫。外部技能 `anthropic-skills:pptx／docx／pdf` 的 SKILL.md 不在本 repo，未檢視。

## 2. 設計

```
Python 腳本（原樣）
  └─ import pptx／docx／reportlab  →  墊片（renderer/src/pybridge/{pptx,docx,reportlab}，fa_run 與網頁版都會把 pybridge 放在 sys.path 最前）
       └─ 呼叫累積成文件模型（投影片：{title, transcript, image, table, notes}；文件：{blocks:[h|p|img|table|pb]}）
            └─ save()／build()  →  fa_docgen.render  →  fa_bridge.call("docgen.render")
                 └─ 宿主 _pyBridgeDocgen（floating-assistant.js，桌面版與網頁版共用 _pyBridgeDispatch）
                      └─ FaDocOffice.render(kind, model, {libs, fonts, lang})  →  位元組（base64 回傳）
soffice --convert-to pdf（LibreOffice）：fa_docgen.install_soffice_redirect() 攔下，改用同一份投影片模型經 FaDocOffice pdf 產生
```

- 墊片 `Shim` 基底：讀不認得的屬性、設定不認得的屬性都丟 `NotImplementedError("尚未支援：完整名稱")`，不靜默忽略。
- `El`：極簡 XML 元素，給 `get_or_add_rPr`、`find(qn(...))`、`makeelement`、`insert`、`remove` 用，讓 build_report 的字體設定程式照原樣跑，存檔時讀出 typeface 當作 `opts.fonts`。
- 投影片對應：文字框第一段若粗體 → 投影片標題；其餘段落 → 逐段文字（不加項目符號）；圖片 → 影格（PNG／JPEG）；表格第一列 → 表頭。
- docx 對應：標題 → `{t:'h'}`，段落 → `{t:'p'}`，圖片 → `{t:'img'}`（寬度英吋），表格 → `{t:'table'}`，分頁 → `{t:'pb'}`。
- reportlab 對應：Title／Heading1-3 → 標題，其餘 → 段落（`<b>`、`<i>` 轉 `**`、`*`），Table、Image、PageBreak 直接對應，Spacer 忽略（版面決定）。
- 在墊片路徑最前：fa_run 的 gpu_only 模式原本只為 numba／cupy／torch／pycuda 插入墊片，已擴充 `fa_docgen.script_needs_docgen_shim`（pptx／docx／reportlab）。

## 3. 決定（歧義自決）

1. **版面由內建決定**：位置、字級、行距、垂直對齊（只支援頂端）、投影片尺寸（固定 16:9）不照搬腳本的值；第一次遇到時 stderr 印一行「版面參數由內建版面決定，已忽略 …」。理由：本次要比對的是「內建後端直接產出」，版面以 FaDocOffice 為準。
2. **pdf 字型用宿主註冊名 `NotoSansTC`**：腳本傳來的 `微軟正黑體` 在宿主沒有字圖，會整段缺字。pptx／docx 仍保留腳本的字名（使用者在 Office 裡看得到微軟正黑體）。
3. **攔截 soffice 只針對橋接產生的 pptx**：其他 soffice 呼叫丟「尚未支援：LibreOffice 轉檔（不是橋接產生的 pptx）」。
4. **宿主載入 JSZip**：PptxGenJS 瀏覽器版需要全域 `JSZip`，`_pyBridgeDocgen` 先載入 `FA_ASSET_URLS.jszip`。
5. **FaDocOffice 嵌入修正**：`docgen_office.js` 的 UMD 在嵌入時 `self` 是 holder，`FaDocRender` 讀不到；改成取外層 const（獨立載入時仍走全域）。embed 區塊 `DOCOFFICE-BEGIN/END` 加入 `scripts/embed-code-ui.js`。

## 4. 未支援清單（尚未補完，誠實列出）

這份清單目前**不是空的**。剩下的都會丟「尚未支援：完整名稱」，不會靜默錯誤：

| 缺口 | 原因 | 要補的東西 |
|---|---|---|
| `reportlab.pdfgen.canvas.Canvas`（drawString、line、drawImage、絕對座標） | 內建 pdf 只有流式文件模型，沒有頁面座標模型 | FaDocOffice 新增「頁面座標」模型（pdfmake absolutePosition）與對應墊片 |
| `pptx` 圖表、形狀（add_chart、add_shape）、同一張投影片多張圖或多個表格 | FaDocOffice 投影片模型一張影格、一張表 | 投影片模型擴充 |
| `pptx` 垂直對齊 MIDDLE／BOTTOM | 內建版面固定頂端 | 版面參數（若要）|
| `docx` 清單樣式（style='List Bullet'）、既有檔案開啟（Document(path)）、`Presentation(path)` | 文件模型只有 h／p／img／table／pb | 模型擴充或讀取既有 Office 檔（非內建） |
| `reportlab.platypus` 的 Frame、KeepTogether、TableStyle、Table(style=) | 未實作 | 逐項補 |
| 中文以外的 pdf 字型（mono 等） | 宿主只註冊 NotoSansTC | 註冊更多字型 |

## 5. 驗證

- `scripts/docgen-tests/pybridge_docgen_test.py`：**20 項全部通過**（Python 3.10，無 python-pptx、無 python-docx、無 LibreOffice；bridge 的 docgen.render 由 `scripts/docgen-tests/docgen_host_cli.js` 處理，與宿主 `_pyBridgeDocgen` 同一套 FaDocOffice）。
  - `build_report.py` 原封不動跑完，產出 pptx（6 張，含續頁「（續 i/n）」）、docx、pdf（6 頁＝6 張投影片）。輸出在 `E:\Temp\skills-docgen\bridge2\out\`。
  - 墊片送出的模型與直接產出的投影片 XML **逐位元組相同**（同一份模型）。
  - reportlab platypus story → 區塊順序正確；未涵蓋的 API 丟「尚未支援」。
- 既有 node 測試：`docgen_office` 29、`docgen_office_images` 21、`docgen_office_slides` 17、`docgen` 47，全部通過。
- **尚未驗證**：
  - 網頁版真實 Pyodide 路徑（墊片在 `/fa_pybridge`、`_fa_pybridge.call` → `_pyBridgeDispatch`）。
  - 桌面版真實 Electron（檔案信箱路徑）。
  - **Pyodide 與桌面版真機未驗**（2026-12-07 領導指示不再等鎖，直接結案；橋接提交已在分支）。
  - 範圍已由領導縮小（2026-12-07）：只做網頁版 Pyodide 與桌面版把 build_report.py 原封不動跑通、產出檔存在、頁數對。中文視覺檢查不做，語言標記補 zh-TW 也不做，兩項都不記待辦。
  - 取得 `E:/Temp/fa-measure.lock` 的時機：截至本報告，鎖由 `video-report-inapp-desktop` 持有，按規則每 5 分鐘檢查一次，不搶。

## 6. 建置與嵌入注意

- `scripts/embed-code-ui.js` 在本工作樹會中止：缺未追蹤的 `renderer/src/gpu/kernel_gen.js`（既有問題，與本次無關）。因此 `DOCOFFICE` 區塊與 `FA_PYBRIDGE_FILES` 的新增檔是以一次性腳本照同一個樣板嵌入（`E:\Temp\claude\s\724719874317\scratchpad\embed-docoffice.js`、`embed-pybridge-new.js`），既有條目原樣保留。
- `node build-assistant.js` 需要 terser 5.51.2（`npm install --no-save --no-package-lock terser@5.51.2`，未改 lockfile）。build 順帶改寫了 `judge-core.js`、`video-report-*.js`、`features/FEATURES.md`，與本次無關，已還原、未提交。
- `web-lazy/chunks/docoffice.js` 是新增的 lazy 區塊；`web-lazy/chunks/pybridge.js` 內含新墊片檔。
