# 影片教材擷取：工作報告（第二輪）

## 開頭摘要

- 提交（依順序）：
  - `761acd963` 第一輪：純 JS 向量 PDF 寫入器、版面與頁面描述檢查（已被第 4 項取代，見下）。
  - `2e6226840`、`7dc0c169c` 報告。
  - `71d7e00c6` 第 2 項：`/media-video-material` 指令與 `video_material` 工具接線。
  - `209fd2ecc` 第 4 項：`FaDocOffice` 新增向量頁面輸出（pptx／pdf／docx）。
  - `f76b2a3f6` 第 1 項：看圖流程（描述 JSON、欄位檢查重問、自我比對、附錄）。
  - `a95c50188` 第 3 項（部分）與第 5 項：墨跡分頁與同頁中位數去手。
- 驗了什麼：
  - 新增與既有的 node 測試全過：`video_material_core`（13）、`video_material_pages`（10）、`video_material_run`（13）、`docgen_vector`（12）、`docgen_office`（29）、`docgen_office_images`（21）、`docgen_office_slides`（17）、`docgen`（47）、`video-report-command`（10）、`video_report_inapp_render`（9）。
  - 內嵌區塊與來源一致（`embed-video-report.js --check`；DOCVEC、DOCOFFICE 區塊以 `scratch` 腳本更新，見「已知缺口」）。
  - 前一輪重畫的 pdf 使用者實測第 3 頁正常。
- 沒驗什麼：看圖模型真的讀圖（需要使用者的金鑰）、真 pdfmake／PptxGenJS 渲染（本機沒有這些套件）、桌面版真機、網頁版、離線看圖模型試跑（未試，見第 1 項）、`CVC0.mp4`、CVC.mp4 的 8 頁驗收（未達成）。

WALLS: 看圖模型真跑需要使用者的金鑰；CVC.mp4 分頁真實影格切成 11 段（目標 8 段）；本機沒有 pdfmake／PptxGenJS 與 terser，建置與真實函式庫輸出都沒驗；`renderer/src/gpu/kernel_gen.js` 在這個工作樹不存在，完整的 `embed-code-ui.js` 跑不過。

## 各項狀態（領導指定順序 2 → 4 → 1 → 3 → 5）

### 2. 指令與工具接線：完成（未在桌面版實跑）

- 斜線指令 `/media-video-material` 與工具 `video_material`，接在 `/media-transcribe-videos` 旁邊，共用 `FaVideoReportBatch.parseNatural`、`_videoReportResolveInputs`、`_videoReportChooseOutput`、`FaVideoReportFap.prepare`（輸入、輸出位置、續跑）。
- 背景進度走通知卡片（`nt.start`／`setItem`／`finish`），結果在對話說明。
- 看圖模型未設定時：不擋，會試離線；每頁失敗原因寫進結果（不貼截圖）。
- 未實跑：需要桌面版與看圖模型。

### 4. FaDocOffice 向量頁面：完成（真函式庫未驗）

- `input.vector === true` 才走新路徑，既有的文件與投影片行為不改。
- 座標與版面由 `renderer/src/docgen/docgen_vector.js` 算（A4 直向、pt、36 pt 留白），三種格式共用。
- 元素：`text`（中文用 eastAsia 字型）、`rect`（圓角）、`circle`、`line`、`arrow`（三角箭頭）、`image`（JPEG／PNG）。
- pptx：`defineLayout` 自訂 A4，`addShape`／`addText`／`addImage`。
- pdf：pdfmake canvas（rect、ellipse、line、polyline 三角）＋ `absolutePosition`；中文字型由 host 註冊的 NotoSansTC 提供。
- docx：Word 沒有可靠的向量繪圖路徑，所以每頁由 `opts.rasterPage` 轉成 PNG，走既有的 `{t:'img'}`（這是光柵，不是向量，已知限制）。
- 未驗：真實 pdfmake、PptxGenJS 的輸出（本機沒有這些套件），只驗了假函式庫的呼叫與參數。

### 1. 看圖流程：完成（真模型未驗）

- 看圖入口：`_interpretImageWithVisionModel`（既有：線上視覺模型優先、失敗退離線）。結構化描述的 JSON 取 `answer`，沒有才取 `description`。
- 提示詞要求只回 JSON，欄位規格與 `video_material_core.validatePageDesc` 一致；不合格把錯誤列給模型重問，最多 3 次。
- 自我比對：重畫頁轉 PNG，與原影格一起交給看圖模型列出缺漏；有缺漏就補一次描述（最多一輪）。沒有重畫影像就註明未比對。
- 附錄：每頁的原始影格與秒數。
- 測試用假看圖模型驗證：解析、重問、三次失敗、自我比對補一次、看圖失敗不重試、中位數影像取代單格。
- 離線看圖模型試跑：沒有試。原因：離線模型（Florence-2／SmolVLM）需要下載約 200–340 MB、在瀏覽器 Worker 裡跑，本次沒有取得下載權限，也沒有可用的瀏覽器執行環境可以驗證。已在指令說明與聊天訊息中寫明「離線模型要先下載」。
- 真模型品質：留給使用者實測。

### 3. 分頁：未達成（部分完成）

- 做法（`renderer/src/media/video_material_pages.js`，純函式）：
  - 紙張：亮度 ≥160 的最大連通區塊；上緣兩角用極值（x+y 最小、x−y 最大）；下緣往下推（aspect 1.45）。原因：實測下緣常在畫面外或被字幕蓋住，極值會跳動。
  - 字幕帶：自動偵測下半部大片純黑的連續列（不寫死位置），連同上下各 2 列排除。
  - 拉正：雙線性內插到 120×170。
  - 墨跡遮罩：<120 為墨跡，≥160 為紙（可見），中間為手或陰影（不可見）。
  - 比對：只比兩邊都可見的區域，墨跡膨脹 1 像素，在 ±3 像素內平移找最小值（容忍紙角抖動）。
  - 分頁：連續 2 格與參考格不同（不一致度 >0.35）才開新頁；可見比例 <55% 的格（翻頁、手擋多）不算數。
- 合成測試通過：拉正、字幕偵測、找不到紙、手擋、中位數去手、翻頁不切頁、相機抖動不切頁、一秒的頁不漏。
- CVC.mp4 真實影格（185 格，2 fps）：切成 11 段，起點 0、5.5、6.5、19、20.5、21.5、50.5、52、78.5、81、91.5 秒。
  - 正確的段：封面 0–5、Blending 6.5–18.5、match 81–91、封面 Short i 91.5–92。
  - 錯誤的段：`pet` 與 `bet`（21.5–50）合併；`leg` 與 `me` 字組（52–78）合併；有幾個短的過渡段（翻頁時的碎片）。
  - 原因：同一頁內，手的位置改變了可見的墨跡，不一致度在同頁也有 0.2–0.37；不同頁之間的差距（例如 `pet` 與 `bet`，只差首字母）太小，沒有一個門檻能分開。
- 備用路線（未驗證）：`groupByLabels`（依看圖模型對每格回傳的頁面標籤分段，短於 2 格的雜訊併入前段，看不清的格不切段）已實作並有合成測試；接上真模型前不啟用。
- 因此 8 頁驗收沒有達成。下一步需要：用看圖模型對抽樣格標頁（需要使用者的金鑰），或改用比較頁面文字區域的特徵。

### 5. 同頁多格去手：完成（純程式，有合成測試）

- `medianOf`：同一頁的各格拉正後，逐像素取中位數，只取兩邊都可見的像素（被手擋住的地方不會進入）。每格都擋住的地方標為未知（known=0）。
- 看圖用的是中位數影像（`pageImage` → PNG），沒有才退回挑出的單格。附錄仍用原影格。
- 合成測試：五格各擋不同處，中位數後 knownFrac >0.9，墨跡保留。
- 未在真實影片上量化去手效果（真實分頁結果不好，同頁的格可能被分錯）。

## 已知缺口與限制

- 建置（第三輪已更新）：`node build-assistant.js` 已用正式指令成功（退出碼 0）。`terser` 從另一個工作樹的 `node_modules` 經 `NODE_PATH` 取用，沒有安裝任何東西。建置產物未提交。
- 嵌入（第三輪已更新）：子模組 `renderer/src/gpgpu` 與 `renderer/src/studio-lib` 已在本工作樹初始化（只初始化，沒改內容）。正式 `scripts/embed-code-ui.js` 執行成功。它會改寫 `FA_STUDIO_LORA_DATA` 與 `FA_STUDIO_HOST_FILES` 兩行，那是子模組狀態造成的，不屬於這項工作，已還原為 HEAD，沒有提交。
- docx 的向量頁是光柵（PNG），不是可編輯的向量。
- pdf 與 pptx 的中文字型依賴 host 的 NotoSansTC 與 Microsoft JhengHei；本機沒有驗證實際字型。
- `window.FaDocOffice`：`video_report` 既有的內嵌區塊讀的是 `window.FaDocOffice`，這個全域是由 VIDEO 區塊設定的，我沒有改動它。
- 桌面版真機、網頁版、`CVC0.mp4`：未驗證。

## 第三輪：建置、標籤路線、真桌面版（進度）

- 已完成並驗證：正式建置成功；子模組初始化；正式嵌入腳本成功；標籤路線源碼提交（b1606fcc3）；節點測試全過（core 13、run 14、pages 10、docgen_vector 12）。
- 未完成：真桌面版端到端（`/media-video-material --labels` 對 `CVC.mp4`，假看圖模型用人工抄寫的描述）。原因：量測鎖 `E:/Temp/fa-measure.lock` 於 17:20:37 由別的工作階段建立、沒有擁有者檔案、仍被持有；依規定不刪除別人的鎖，等領導回覆。
- C（不需要鎖，在 node 內完成）：
  - 標籤路線：用 `vm-e2e.eval.js` 裡的假標籤（每 0.5 秒一格，共 185 格）跑 `groupByLabels`，得到 8 頁：CVC Words｜Short e、Blending｜pen、CVC e｜pet、CVC e｜bet、CVC e｜leg、blend and slide three words｜me n、Match the pair｜pet、CVC Words｜Short i。這只證明分段邏輯，標籤本身是我抄的假資料，不是真模型。
  - 像素路線（退路）：CVC.mp4 仍是 11 段（第 11 節）。CVC0.mp4（135 格，1 秒一格，180×320 灰階，ffmpeg 抽出）跑像素路線得到 60 段，其中很多段只有 2 格，翻頁與手的遮擋仍然讓像素分段不穩定。CVC0 沒有標籤真值，所以沒有頁數驗收。
- 未驗證：pdfmake／PptxGenJS 真實輸出、中文字型、真模型標籤、真桌面版端到端。
- 真桌面版：等待量測鎖釋放的背景程序已啟動（每 60 秒檢查一次，最多 8 小時）。拿到鎖後只跑一次 `run_e2e.js`（執行器自己建鎖與擁有者檔案，結束時只刪自己的鎖），結果寫在 `scratchpad/e2e-run1.log`。
- 待使用者實測：真模型品質（看圖模型的頁面描述與標籤是否正確）。
- 使用者實測步驟：1）在桌面版設定好看圖模型（線上金鑰或離線模型）。2）把影片放進一個已加入的資料夾。3）在對話框輸入 `/media-video-material --labels fap:<資料夾名>/CVC.mp4 --out fap:<資料夾名>/out`。4）完成後打開 `out` 裡的 pdf、pptx、docx，逐頁對照影片，數頁數與中文字是否正確。5）若頁數不對，回報頁數與影片檔名。

## 第三輪：真桌面版兩次執行結果（都失敗，沒有產出檔案）

- 第一次（run1，17:42）：`fap:roots:addByPath` 失敗，輸出資料夾 `E:/Temp/video-material/e2e` 尚未建立。已建立資料夾。
- 第二次（run2，17:49，最後一次）：應用程式啟動、功能模組與 `--labels` 旗標都載入（`loaded` 全部 true），但指令的輸入參照被解析成 `fap:cvc`（沒有檔名），錯誤為「這個操作需要指定檔案路徑」。結果：沒有呼叫看圖、沒有產出 pdf／pptx／docx。
- 可能原因（未用執行確認）：`_videoReportResolveInputs`（`renderer/src/floating-assistant.js` 約第 174279 行）在 `inputRefs` 為空、只有 `accessName` 時，回傳 `'fap:' + p.accessName`，會丟掉路徑。`--labels fap:cvc/CVC.mp4` 可能走了這條路。
- 評估的 `finished` 為 false，是因為評估檔只在 runBatch 完成時才設為完成，這次從未到達，等了約 25 分鐘後才逾時。
- 因此：沒有取得頁數、中文字與版面的真機結果；pdf、pptx、docx 的版面檢查未做。
- 量測鎖已由執行器自己釋放（owner.txt 與鎖目錄都已刪除）。

## 第三輪：真桌面版第三次（run3，成功產出，修完解析器後）

- 修正：解析器在有存取點清單時丟掉 `fap:名稱/路徑` 的路徑（`takeFapToken`）。修正在提交 `81d172fe3`，嵌入區塊同步在 `0c73a7ae4`；批次核心測試 81 項通過。
- 建置：正式 `node build-assistant.js` 成功，bundle 含修正。
- 真桌面版：一次執行，量測鎖由執行器建立與釋放（擁有者檔案 `worker-videomaterial`）。結果：`finished: true`，成功 1 支、失敗 0；輸出 `CVC.pdf`、`CVC.pptx`、`CVC.docx` 到 `E:/Temp/video-material/e2e/cvc_labels/`。
- 看圖用的是假模型：標籤與每頁描述都是我抄寫的假資料，不是真模型。標籤路線共 186 格。
- 頁數：pdf 9 頁（8 頁內容＋1 頁附錄原始影格），pptx 9 張投影片，docx 9 張圖（光柵）。
- pdf 逐頁檢查（LibreOffice 轉 PNG，每頁單獨渲染）：
  - 第 1 頁（封面）：版面正常，中文字型已嵌入（NotoSansTC 子集）。
  - 第 2、3、6、7 頁：字與圖形有重疊、字跑到框外（第 3 到 5 頁圓圈是空的、字母疊到右邊黃框；第 6 頁方框空白、字母畫到隔壁欄；封面與「Learn to decode」偏右）。
    - 原因（已修，見下方「第四輪」）：向量頁的文字用 `absolutePosition` 加 `alignment: center`，pdfmake 是在「到頁面右緣的剩餘寬度」裡置中，不是在元素框裡。這不是假描述座標的問題。
  - 第 9 頁（附錄）：中文標題與 8 張原始影格正常。
  - 第 4、5、8 頁：本輪未逐一看圖。
- pptx、docx：只確認了張數，版面未逐張看圖。
- 結論：流程端到端跑通、輸出三種格式都有、中文字型有嵌入；向量頁文字錯位已在第四輪修正並驗證（見下方），真模型的座標與文字仍待實測。

## 第四輪：向量頁文字錯位（修正與驗證）

- 修正（提交 `339ec46d9`）：
  - 文字改用固定寬度、無框線、不換行的單格表格，對齊在元素框寬度內算。
  - 置中文字落在小方框或圓內時，整組（同框多行）垂直置中到形狀中心；視覺中線 = 行框頂端 + 0.47 倍字級。
  - 基線統一為行框頂端 + 0.8 倍字級（與畫布轉圖相同）；pdfmake 的基線實測為 +1.16 倍字級，所以 PDF 端往上補 0.36 倍字級。
- 驗證（不開 Electron）：
  - 同一版 pdfmake 0.2.9、同一組 vfs 字型與 NotoSansTC 註冊方式，在 Node 內產生 CVC 八頁向量 pdf。
  - 文字位置檢查（`scripts/docgen-tests/pdf_position_check.py`，比對輸出 pdf 的實際座標與版面框，依字型實測字寬，不比對輸入描述）：132 個文字執行段，問題數 0。同一檢查套在 run3 的 pdf 上抓到 441 個問題。
  - 八頁逐頁看圖：內建 pdf 檢視器（Chromium 系）看第 3 頁正確；LibreOffice 逐頁 PNG 看第 1、2、3、5、6、7、8 頁正確。LibreOffice 對 pdf 裡粉紅色的 `e` 有已知位移（使用者先前在真實檢視器確認過同樣的情況），不是版面問題。
  - pptx：八張投影片由 PptxGenJS 3.12.0 產生，LibreOffice 逐張看圖，字在圈內、框內置中。
  - docx：每頁畫布轉圖與應用程式的畫法相同（與 `_videoMaterialRaster` 同一段程式），在內建瀏覽器逐頁看圖，八頁正確。
- 已知殘留：
  - 假描述的座標由我抄寫；已修兩處（第 7 頁「GET FREE」兩行的 y，讓它們落在圓內）。這是測試輸入，不是程式。
  - 封面大字的粗體字寬已在檢查中採用粗體字型；殘留誤差在 0.3% 以內。
- 未驗證：真模型的座標與文字；真桌面版尚未重跑（等待領導批准）。

## 第五輪：真桌面版第四次（run4，使用者批准的一次）

- 前置：已把 `desktop-app` 分支（含領導挑進主線的解析修正）合進本分支，衝突以主線為準（合併提交 `26b64a4f8`）；嵌入區塊一致；官方建置成功。
- 執行：量測鎖由執行器建立（擁有者 `worker-videomaterial pid=5724`），只跑一次，跑完已刪鎖。結果 `finished: true`，成功 1 支、失敗 0，輸出 `CVC.pdf`、`CVC.pptx`、`CVC.docx`（`E:/Temp/video-material/e2e/cvc_labels/`）。
- 注意：評估檔的描述是修正貼紙座標前產生的（`cvc_descs.before_sticker_fix.json` 的內容），第 7 頁「GET」「FREE」仍在圓的邊緣附近，檢查以同一份描述計算版面。
- pdf 座標檢查（`scripts/docgen-tests/pdf_position_check.py`）：132 個文字段，問題數 0。
- 逐頁看圖：
  - pdf 九頁（八頁內容加附錄）全部正確；附錄的八張原始影格與秒數正確。
  - pptx 九張投影片（八頁加附錄）全部正確，字在圈內、框內置中；LibreOffice 對第 3 到 5 頁 row 2 的粉紅色 `e` 有已知位移，檔案中的文字方框與 pdf 座標一致（置中），不是版面錯誤。
  - docx 九頁全部正確；每頁開頭的「CVC」是 docx 的標題段落，不是頁面影像的一部分。
- 注意：這一輪中間我曾把 pptx 與 docx 的轉換輸出寫到同一個 pdf 檔，導致一度把 docx 頁當成 pptx 頁檢查；已改為分開轉換後重看，以上結果是分開後的結果。

## 清理紀錄

- 沒有刪除任何已提交的檔案。草稿與中間檔仍在 `E:/Temp/claude/s/162946506035/scratchpad/`（含 `cvc_g180.raw`、`seg_pages_real.js`、`dbg*.js`）。
- 有一條清理指令被安全檢查擋下，沒有執行，也沒有重試。
