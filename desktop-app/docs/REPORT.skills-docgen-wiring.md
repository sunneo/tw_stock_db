# 盤點：需要 pptx／docx／pdf 的地方與目前用什麼產生

範圍：以程式碼為準（2026-12-06，分支 `claude/skills-builtin-docgen-cc1cb6`，起點 7b0b48077）。
判定欄位：**內建**＝應用程式本身的 JS 產生器；**外部**＝Python、LibreOffice、Word／Excel COM、pandoc 等本機程式。

## A. 應用程式內建產生器（已存在）

| 能力 | 位置 | 相依 | 備註 |
|---|---|---|---|
| 文件模型 → Markdown／MediaWiki／HTML | `desktop-app/renderer/src/docgen/docgen_render.js:34,54,76` | 無 | 純函式 |
| 文件模型 → pdfmake docDefinition | `docgen_render.js:101`（`toPdfmake`） | pdfmake 與 CJK 字型由呼叫端注入 | 不產生 PDF 位元組 |
| 文件模型 → docx 各部件 XML | `docgen_render.js:150`（`toDocxParts`） | 打包由呼叫端用 JSZip | 字型寫死 Calibri／Microsoft JhengHei |
| 投影片 → pptx | `desktop-app/renderer/src/deck/deck_export.js:185,237,305-306`（`exportPptx`） | pptxgenjs（CDN） | 用 `AiChatMarkdown.pptxKit` |
| 投影片封包 zip | `deck_export.js:330,355`、`deck_pack.js:78,87` | JSZip（CDN） | |
| 文件 → PDF（docx／xlsx 簡化版） | `desktop-app/renderer/src/docmerge/docmerge_core.js:1-2` | 無 | 簡化版：文字、標題、表格；版面與字型不保真 |
| 教育學習單 → SVG／HTML／pdfmake | `desktop-app/renderer/src/floating-assistant.js:47107-47137` | pdfmake（CDN） | 來源是嵌入區塊，見注意事項 |

外部函式庫（pptxgenjs、pdfmake、CJK 字型、JSZip…）全部是「動態注入的 CDN」，網址集中在 `desktop-app/renderer/src/floating-assistant.js:82375-82400`（`FA_ASSET_URLS`，host 可用 `FloatingAssistant.setAssetUrls` 覆寫成自家路徑）。也就是說這些內建路徑**不需要 Python、LibreOffice**，但需要能取得那些 JS 函式庫（線上或已 vendor）。

## B. 繞去外部相依的地方（需要接線）

| # | 位置 | 現在用什麼 | 問題 | 本次處理 |
|---|---|---|---|---|
| B1 | `desktop-app/renderer/src/floating-assistant.js:168763-168848`（合併成 PDF 的 Office 路徑） | 先 Windows Word／Excel／PowerPoint COM（PowerShell），再 LibreOffice `soffice --headless --convert-to pdf`（`:168790-168794`）；都失敗才退簡化版（`:168845`） | 沒有 Word／LibreOffice 的機器上 pptx／doc／xls 直接報錯（`:168848`） | 統一入口已可供接線；**順序本身本次未改**（見未完成） |
| B2 | `desktop-app/renderer/src/floating-assistant.js:118833-118854`（`merge_pdfs` 工具描述與 `office_engine` enum） | 同 B1 | 工具說明寫死要 Word／LibreOffice | 同 B1 |
| B3 | `desktop-app/renderer/src/floating-assistant.js:80367`（`merge_pdfs` 的 note） | 文字 | 同上 | 同上 |
| B4 | `desktop-app/scripts/eval/merge-docs.eval.js:23-25` | 測試用 `office_engine:'libreoffice'` | 測試依賴 LibreOffice | 保留為可選測試 |
| B5 | `desktop-app/main-ext.js:328`（`soffice` 參數） | 影片報告的 LibreOffice 路徑 | 影片報告線 | **不動**，只報告 |

## C. 影片報告（由 video-report-inapp-2 負責，本次不改）

| 位置 | 相依 |
|---|---|
| `desktop-app/renderer/video-report/build_report.py`（python-pptx） | Python |
| `desktop-app/renderer/video-report/pipeline.js`、`desktop-app/renderer/src/media/video_report_fap_core.js`、`video_report_batch_core.js` | 呼叫上列 Python；pptx 轉 pdf 用 LibreOffice |
| `desktop-app/scripts/video-report.js`、`desktop-app/scripts/video-report/{doctor.js,requirements.txt,test_fit.py,README.md,kit/README.md}` | python-pptx、python-docx、LibreOffice |
| `desktop-app/video-report-py.js`（工作樹有他人未提交修改，不碰） | Python |

## D. 技能（skills）

- repo 內 `desktop-app/skills/`：只有 `image-decompose-redraw`（純 Python 幾何＋Vision）與 `weak-model-harness`（Python 工具橋）。**沒有任何技能產出 pptx／docx／pdf**。
- repo 內沒有 `.claude/skills/`。
- 使用者環境的外部技能 `anthropic-skills:pptx`、`anthropic-skills:docx`、`anthropic-skills:pdf`、`video-to-report` 是應用程式外的 SKILL.md（不在本 repo）。它們的內容指示用 python-pptx、python-docx、LibreOffice；不在本次可改範圍，列為外部。

## E. 文字裡教 AI 用外部工具的地方

| 位置 | 內容 |
|---|---|
| `desktop-app/renderer/bootstrap.js:1877` | 把「另寫一支 python-pptx 腳本重做」當成錯誤做法的案例 |
| `desktop-app/renderer/bootstrap.js:2026` | 指示：資料夾已有現成報告腳本就直接跑（影片報告線，不改） |
| `desktop-app/scripts/eval/rag-reflection.eval.js:9` | 測試資料：記憶內容示範 python-pptx（測試資料，不改） |
| `desktop-app/DESIGN.images-to-pdf.md:43-46` | 文件：docx／xlsx 轉換順序 Word → LibreOffice → 簡化版 |

## 注意事項

- `desktop-app/renderer/src/floating-assistant.js` 內含多個來源模組的嵌入複本（例如 `:55850` 的 docmerge_core、`:47107` 的學習單 toPdfmake）。來源模組改了之後要重新建置，直接改嵌入區塊會被蓋掉。
- `desktop-app/renderer/floating-assistant.js` 是建置產物；本次不重建。

## 本次接線範圍（決定）

1. 新增統一入口 `desktop-app/renderer/src/docgen/docgen_office.js`（UMD，純函式）：`render(kind, doc, opts)`。
   - `docx`：內建 `toDocxParts` ＋ **內建 STORE 型 zip 寫入器**（無 JSZip、無 Python、無 LibreOffice），離線可用。
   - `pdf`：`toPdfmake` ＋ 注入的 pdfmake（`opts.libs.pdfmake`）。
   - `pptx`：投影片規格 → 注入的 PptxGenJS（`opts.libs.PptxGenJS`）。
   - 字體三個欄位（`latin`、`eastAsia`、`mono`），預設皆為「Microsoft JhengHei」；語言預設 `zh-TW`。
2. 測試 `desktop-app/scripts/docgen-tests/docgen_office.test.js`（Node）。
3. 介面報告：`desktop-app/docs/HANDOFF-skills-docgen.md`。

## 未完成（誠實列出）

- B1／B2：`_docMergeConvertOffice` 的順序（Word／LibreOffice 優先）**本次未改**；統一入口可接上，但需改 `floating-assistant.js` 的來源區段並重新建置。
- pdf／pptx 真實產出需要 pdfmake／PptxGenJS 與 CJK 字型檔；本機沒有這些套件與 `node_modules`。
- 影片報告（C 節）依指示不接。
