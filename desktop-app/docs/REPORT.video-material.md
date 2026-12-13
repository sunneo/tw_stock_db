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

## 第六輪：領導清單 1–5 的進度與兩次真桌面版（本輪）

### 提交（依順序）

- `03cffafeb`、`9ac2f5655` 第 3 項：附錄列出推斷內容（頁碼、內容、依據）、自我比對補上的項目、讀不成的段落。
- `2f700458b` 第 4 項：docx 向量頁改為可編輯（錨定文字方塊＋DrawingML 形狀；舊的整頁圖片路線保留為 `docxMode: 'raster'`）。
- `e54062dd7` 第 1、2 項（部分）：插圖從原影格裁下；標籤路線預設（只在確定看得到圖的線上模型時）；像素換頁候選；讀不成的頁附去手影像。
- `dbfe7467a` 第 5 項：通知卡片接上進度；子項鍵值與影片名一致（先前永遠對不上）。
- `8fb78c651`：標籤路線只在 `abilityTags.vision === true` 時啟用；單格標頁失敗不中斷整支。
- `2922d6614`：沒有可用的看圖模型時，不送任何看圖請求，每頁直接附去手影像並寫明原因。

### 各項狀態

1. **插圖：程式完成、單元測試通過；真模型的位置框未驗（需要金鑰）。** 描述可給 `image` 元素（位置框，0–1000），從原影格以四角對應裁圖後嵌進 pptx、pdf、docx。裁圖只在桌面版執行；node 內只驗了分支與錯誤路徑。
2. **分頁：未達成。**
   - 沒有看圖模型：像素路線仍不正確。CVC 切 11 段（應為 8），CVC0 切 60 段。證據見下方「分頁實驗」。
   - 有看圖模型：預設改為標籤路線，每 4 格一問，只在候選換頁點與相鄰不同標籤處二分細問（40 格的單元測試少於 20 次問）。真模型的標籤品質未驗。
3. **附錄推斷內容：完成（單元測試）。**
4. **docx 可編輯：完成（LibreOffice 轉圖逐頁看）。** 版面與 pdf 座標一致，文字在圖形之上。Word 本身未驗。
   - 發現：同一段落裡「文字在前、方框在後」會把後面的文字蓋住（LibreOffice 實測），所以每個元素各一段錨定段落，且圖形先畫、文字後畫。
5. **驗證：未完成。**
   - 網頁版：未跑。
   - CVC0 整支、一次多支：兩次真桌面版都沒有跑完（見下）。
   - 通知進度與失敗訊息：程式已接上（單元測試），真桌面版沒有取得實測。
   - pptx 用 PowerPoint 開：這台沒有 PowerPoint（`Office14` 資料夾內沒有 `POWERPNT.EXE`）。只用 LibreOffice 逐張看過。

### 兩次真桌面版（都沒有跑完；沒有金鑰；CVC.mp4＋CVC0.mp4）

- **第一次**：標籤路線被誤判（未測過的內建 row 被當成看圖模型，見 `8fb78c651`）。擷取影格到 `186/186` 後沒有進度，逾時 2403 秒。原因是逐頁標頁呼叫卡住，沒有逾時與進度回報。已修。
- **第二次**（已在 `2922d6614` 之前跑）：路線改為像素，但每一頁仍跑離線看圖模型（OCR＋描述，有重試）。約 30 分鐘單一核心滿載、沒有輸出。工作者於 00:40 量到 electron 仍滿載，之後由工作者結束行程（主行程 PID 2996、執行器 PID 16100）並釋放量測鎖。
  - 這一輪命令列帶有 `--disable-gpu`，所以耗時不代表使用者環境。之後的執行不再帶此旗標。
  - 停在哪一段：無法直接取得。app 日誌只有啟動一行；對話紀錄沒有進度行；執行器只在結束時寫日誌，被強制結束後沒有寫出。依程式路徑推斷，是每頁的離線看圖呼叫（`_visionDescribe` → `_visionOffline`，沒有已下載的離線模型也會嘗試）。這是推斷，沒有日誌證實。
  - 修正：`2922d6614`。沒有已確認的線上模型、也沒有已下載的離線模型時，`noVision` 旗標讓每頁直接附去手影像，不送看圖請求。
- **按規定不再開第三輪真桌面版。**

### node 分階段計時（同一組影格，本工作樹）

| 階段 | CVC（185 格，2 fps） | CVC0（135 格，1 fps） |
|---|---|---|
| analyzeFrame 逐格 | 788 ms | 1696 ms |
| segmentFrames（像素分頁） | 3951 ms | 3378 ms |
| candidateCuts | 652 ms | 459 ms |
| medianOf 逐段（合計） | 534 ms | 433 ms |
| toVectorSpec | 5 ms | 1 ms |

三種輸出（CVC、11 段、無影像，`render_timing.js`）：pdf 523 ms、pptx 127 ms、docx 11 ms。整條 node 管線約 4 秒。慢的是逐頁的看圖呼叫，不是分頁或輸出。

### 分頁實驗（node，CVC 真實影格；真值為 8 頁，邊界約 6/21/40/53/73/81/90.5 秒）

- A：相鄰格的兩兩不一致度（±1 px）：同頁中位數 0.254，異頁中位數 0.434。不可分。
- B：4×4 區塊平均（只比兩邊都看得到的區塊）：T=40 時，同頁中位數 0.231，異頁中位數 0.344。不可分。
- C：相鄰格差的時間序列：翻頁與手的遮擋都會出現尖峰，無法區分。
- D：前後各 4 格的區塊中位數圖比較：真實邊界多數有峰，但與非邊界的尖峰重疊，無一致門檻。
- E：換頁候選（局部峰值）＋最短 3 秒合併：PEAK=0.35 時得 8 段，但邊界只有 6、21、53 三處對得上，數量是巧合，不採信。

### 尚未處理與限制

- 沒有看圖模型時，分頁仍不可靠；附錄已列為「分頁邊界（像素推斷，未經確認）」。
- 離線看圖模型（未試，未下載，需要使用者同意）：`onnx-community/Florence-2-base-ft`（Florence-2 base）與 `HuggingFaceTB/SmolVLM-256M-Instruct`（SmolVLM 256M）。大小依使用者估計約 200–340 MB，未實測。
- 去手後的頁面影像只有 120×170，因為分頁用的是 180 像素寬的灰階影格。印刷品質需要更高解析度的分頁影格，會增加擷取成本，未做。

## 第七輪：桌面版最終驗證（CVC.mp4，標籤路線，假看圖模型）

- 結果：完成（finished）、耗時 97 秒、輸出 3 份檔案（CVC.pdf 6 頁、CVC.pptx、CVC.docx）、失敗 0 支。
- 進度：通知卡片依序顯示「擷取影格 10/186」到「180/186」，最後為 done，項目 `CVC:ok(讀第 4/4 頁)`；對話結果訊息正確。
- 問題（未解決）：內容只有 4 頁（附錄 2 頁，共 6 頁）。node 標籤路線同一支影片得 8 段。假標籤檔有 8 筆，但是依呼叫順序消耗，標籤呼叫共 82 次（node 為 88 次）。日誌無法解釋差異，本輪不重跑（核准只有一次）。
- 第 4 頁：PDF 內嵌一張 167×193 的裁切圖，確認裁切流程有執行。
- 未在本輪檢視：pptx 與 docx 的逐頁渲染沒有重做；PowerPoint 未安裝，未以 PowerPoint 檢查。
- 已修：附錄超過 8 格時分頁（先前第三列說明會超出版面、整份被拒）；docx 圖片排在文字之後。
- 網頁版：未執行。阻礙：`web/index.html` 載入的 `floating-assistant.js?v=…` 不在 `web/` 內；發布需要釘住完整 commit SHA；外部抓取 raw.githubusercontent（sql.js）。
- 項目 2 已試的五種無看圖模型分頁法：A 相鄰兩兩不一致度、B 4×4 區塊平均、C 相鄰差時間序列、D 前後區塊中位數比較、E 換頁候選峰值。皆未能穩定得到 8 頁，不再嘗試。
- 離線看圖模型：未下載。桌面鎖 `E:/Temp/fa-measure.lock` 已釋放。

## 第八輪：4 頁落差的原因、docx 版面缺陷（更正先前的 docx 驗證）

### 4 頁落差：假模型的問題，產品正確
- 桌面評估的假標籤依「呼叫次數 × 0.5 秒」給（`vm_eval_cvc6.js` 的 `labelK++`）。標籤路線是跳著問（格點、候選、二分），所以標籤貼錯格。
- 同一組影格（`cvc_g180.raw`），node 假模型依影格時間回答：8 段、標頁 88 次、3 份輸出、PDF 11 頁（8 頁內容＋附錄）。輸出在 `E:/Temp/video-material/node-e2e/rerun-labels/`。
- 同一組影格，node 重現呼叫次數假模型（`LABEL_STUB=order`）：4 段、標頁 79 次、PDF 6 頁，與桌面版結果同型。桌面版是 82 次，差 3 次未追查。
- 結論：產品的標籤路線正確，4 頁是桌面評估的假模型造成的。桌面評估腳本未修、未重跑（依指示不再跑桌面版）。
- 新測試：「標籤路線：結果只看每格的標籤，與回答的先後（回應延遲亂序）無關」，`video_material_run.test.js` 22/22 通過。

### 桌面版產物逐頁檢視（CVC.pptx、CVC.docx，經 LibreOffice 轉 PDF 再逐頁轉 PNG，在 `E:/Temp/video-material/e2e/cvc6-render/`）
- pptx 六頁：第 1–4 頁的文字、圓圈、箭頭、方框位置正確；第 5 頁附錄（推斷清單）可讀；第 6 頁附錄（原始影格 4 張，各有秒數與頁碼）正確。
- pptx 第 4 頁的裁圖在假框座標（x640 y220 w300 h240）位置，與假描述的 bet 方框右側重疊。這是假資料的版面位置，不是程式錯誤。
- docx 六頁：**版面有缺陷，不通過**。文字被方框與圓圈蓋住或落在方框下方（第 1 頁 Short e 在黃框下緣外；第 2–4 頁的字母與單字大多被蓋住；第 4 頁只有最後一列 beg 完整可見）。附錄頁與原始影格頁正確。
- docx 缺陷的 XML 檢查：第 4 頁形狀 z 150–178、文字 z 179–205，順序與設計相符，所以不是 z 值的問題。原因未知，未修。
- 更正：先前 REPORT 寫「docx 可編輯、版面與 LibreOffice 相符」的說法不成立。node 版的 docx 與桌面版相同，也有這個缺陷。在修好之前，docx 不能當作已完成的輸出。

### 未做
- docx 版面缺陷的修正（需要找出 LibreOffice 把文字放在方框下方的原因，並再次逐頁比對）。
- 網頁版、PowerPoint 檢查（未安裝）、離線看圖模型（未下載）。

## 第九輪：docx 版面修正（字在框內、置中、不被色塊蓋住）

### 找出的原因（逐項實測，node 同一份 spec，LibreOffice 轉 pdf 後用 `pdf_position_check.py` 量）

| 檢查項 | 結果 |
|---|---|
| 文字方塊內距 lIns／tIns／rIns／bIns | 已是 0，不是原因 |
| 段落段前距／段後距、行距 | 已是 0、行高固定 240（單行），不是原因 |
| 自動調整大小 | 已是 `noAutofit`，不是原因 |
| `allowOverlap`、`behindDoc` | 已是 `allowOverlap=1`、`behindDoc=0`，不是原因 |
| 垂直置中用 `anchor="ctr"` | 單獨改沒有效果（框比行矮，行會溢出，置中無空間）|
| **文字方塊高度（1.3 倍字級）小於微軟正黑體的行高** | **主因之一**：行溢出框底，基線落在框下方（偏 9–20 pt，隨字級變大）|
| **文字的 relativeHeight 只是序號（約 3–300）** | **主因之二**：文字被色塊蓋住。把文字改成 1000000+序號後全部在上面（實測有效）|

原因的未解部分：文字的序號 z 本來就比同頁形狀的 z 大，照理應在上面，但 LibreOffice 仍把字畫在下面。我沒有查出它內部的排序規則，只確定「大數值」有效。Word 的行為未驗證（見下）。

### 修正（`renderer/src/docgen/docgen_office.js`，文字與圖片錨點）
- 文字方塊：框高 = max(原高, 2.2 倍字級)；框中心往上移 0.37 倍字級；`anchor="ctr"`。0.37 是實測擬合值（字級 22–90 pt 都對得上基線約定），不是字型規格。
- 文字 `relativeHeight = 1000000+序號`；圖片 `relativeHeight = 2000000+序號`；形狀維持 `n+1`。

### 量測結果（同一份 CVC spec，11 頁）
- 位置檢查：478 個問題 → 12 個（文字執行段 185 個）。
- 剩下 12 個，都是檢查程式的量寬誤差，不是版面錯誤，已看圖確認：
  - 「CVC」「Words」（第 1、8 頁）中心偏 7.8 pt：檢查用 NotoSansTC 量拉丁字寬，文件實際用的拉丁字型寬度不同；圖上看是置中的。
  - 附錄說明列的「·」與「第」（第 11 頁 8 處）：同樣是量寬誤差；圖上沒有重疊。

### 驗收：逐頁看圖（`E:/Temp/video-material/dbgdocx/final1/pages/p1.png` 至 `p11.png`）
- 第 1–8 頁：文字在框內、圈內置中，沒有被色塊蓋住。第 4 頁與 pptx 一致（b e t 等字在黃框與圈內）。
- 第 4 頁的插圖（裁圖）蓋住 bet、jet 方框右側：假資料的插圖位置（x640 y220）放在假描述的方框上，是假資料的版面位置問題，不是程式。
- 第 9–10 頁（附錄推斷清單）：完整可讀。第 11 頁（原始影格與秒數）：8 張影格、秒數與頁碼正確，影像位元組已還原。

### 程式檢查（能抓出這種錯）
- `scripts/docgen-tests/docgen_vector.test.js` 新增 2 項：
  - 文字錨點的 relativeHeight 大於同頁所有形狀，且 ≥ 1000000。舊版的 z 序號會失敗（已驗證：暫時改回舊值，測試失敗）。
  - 文字方塊高 ≥ 2.2 倍字級，且 `anchor="ctr"`。
- `scripts/docgen-tests/docx_layout_dump.js`（新）：spec → docx 與 layout.json。之後以 `soffice` 轉 pdf，再跑 `pdf_position_check.py`（見下方指令）。

### 其他檢查與結果
- **Word：這台沒有安裝。** 找不到 `WINWORD.EXE`（兩個 Program Files 路徑都沒有），也沒有 Office 登錄。所以 docx 沒有在 Word 中開過。
- pptx、pdf 沒有退步：同一份 spec 的 node 輸出，pdf 385067 位元組、pptx 676536 位元組，與修改前完全相同。這兩條路徑的程式碼沒有改。
- 測試：docgen 47、docgen_office 29、docgen_office_images 21、docgen_office_slides 17、docgen_vector 16（含 2 項新測試）、video_material_run 22、video_material_pages 12、video_material_core 13 全部通過。
- 嵌入：`renderer/src/floating-assistant.js` 的 DOCOFFICE 區塊已用 `embed_docgen_blocks.js` 同步（`--check` 一致）。**`renderer/floating-assistant.min.js` 等建置產物沒有重新建置**，桌面版要重新建置後才會帶上這次修正。

### 事故（須說明）
- 在驗證 z 順序測試時，我執行了 `git checkout -- renderer/src/docgen/docgen_office.js`，把這一輪尚未提交的 docgen_office.js 修改（字方塊與圖片錨點）全部丟掉了。已逐項重新套用（內容與上面一致），重新產生的 docx 與修正前的量測結果相同（12 個殘餘問題）。已提交的版本沒有受影響。

### 指令（可重現）
```
node scripts/docgen-tests/docx_layout_dump.js <spec.json> <輸出資料夾>
soffice --headless --convert-to pdf <輸出資料夾>/out.docx
python -I scripts/docgen-tests/pdf_position_check.py <輸出資料夾>/out.pdf <輸出資料夾>/layout.json <字型.ttf> <粗體字型.ttf>
```

### 未做 / 未驗證
- Word 中的版面（沒有安裝）。0.37 倍字級的偏移只對 LibreOffice 加上微軟正黑體量過，Word 可能不同。
- 網頁版、PowerPoint、離線看圖模型（同前）。
- 桌面版的 docx（需要重新建置；依指示不開桌面版）。
