# 影片教材擷取：工作報告

## 開頭摘要

- 程式提交：`761acd963`（新增三個純 JS 模組與測試）。本文件所在的提交排在它之後。
- 驗了什麼：
  - 測試 13 項全過（`node renderer/src/media/video_material_core.test.js`）。
  - 三個新檔案語法檢查通過。
  - 重畫出來的 pdf 用 pypdf 解析成功，共 9 頁（8 頁教材加 1 頁附錄）。
  - 重畫 pdf 用 LibreOffice 轉圖逐頁看過一次。
  - 真實影格（`CVC.mp4`，2 fps 灰階）跑過分群函式，有數字（見下）。
- 沒驗什麼（一項一項列在後面的「未完成」）：app 內的看圖模型流程、斜線指令、通知卡片、floating-assistant 接線、網頁版、桌面版真機、`CVC0.mp4`、pptx／docx 輸出、中文字重畫。
- 重畫 pdf 的描述是工作者（我）自己看影格抄寫的，**不是 app 內模型產生的**。
- 輸出位置：`E:/Temp/video-material/CVC_Short_e_redraw_worker.pdf`。

WALLS: app 內看圖模型與接線未做，真模型跑通需要使用者的金鑰與資料夾，待使用者實測；字型只支援 Latin-1，中文重畫被擋；重畫 pdf 有一項未解的母音位置問題（見下）。

## 影片事實（與使用者說法不同之處）

| 檔案 | 實際長度 | 使用者原話 |
|---|---|---|
| `D:/Downloads/videos/CVC.mp4` | 92.7 秒，720×1280 直向 | 約 135 秒 |
| `D:/Downloads/videos/CVC0.mp4` | 135.0 秒 | 約 93 秒 |

兩者和使用者說的長度對調了。本報告以 ffprobe 讀到的為準。`CVC0.mp4` 這次沒有分析。

## 參考成品頁數

- Muse `CVC_Words_Short_e.pdf`：8 頁，A4（595.44×842.04）。
- Muse `My_First_Blend_Book_Phase1.pdf`：23 頁（這次沒有重畫對照）。
- Claude 舊版 `[Claude] CVC Words Short e.pdf`：7 頁。

## 我們偵測到的頁面（CVC.mp4，人工比對）

| 頁 | 約略秒數 | 內容 |
|---|---|---|
| 1 | 0–5 | 封面 CVC Words Short e |
| 2 | 6–20 | Blending（p h m t b 接 en，pen hen men ten ben） |
| 3 | 21–38 | CVC e blend the three words（pet men ten bed red fed） |
| 4 | 40–52 | CVC e（bet get jet let met beg） |
| 5 | 53–72 | CVC e（leg red med keg bed fed） |
| 6 | 73–80 | blend and slide three words（me n、pe n、be g…） |
| 7 | 81–89 | Match the pair（pet net get met set + 圖） |
| 8 | 90–92 | 封面 CVC Words Short i |

這是 1 fps 縮圖加上幾個全尺寸影格（3、14、24、44、56、66、74、84 秒）人工判斷的，秒數是約略值，不是邊界偵測的精確結果。

## 分群函式的真實結果

`segmentPages` 用「相鄰兩格的像素差取中位數」切頁（手移動時中位數不會被拉高）。拿 `CVC.mp4` 的 2 fps 灰階影格（185 格）實測：

- 閾值 4、最短段 4 格：9 段，起點 0、8、22.5、38、50、54、66.5、79.5、83 秒。
- 閾值 6、最短段 4 格：6 段，起點 0、6、21.5、50、79.5、82.5 秒。
- 閾值 14、最短段 4 格：3 段。

結論：這個做法能抓到大的換頁（封面→Blending、pet、bet、match），但**沒有穩定對上 8 頁**；小的換頁會漏。這不是已完成的分頁。下一步要換成「每格的頁面身分特徵」（例如只比對字框區域，或用看圖模型標頁序），並用 8 頁當驗收標準。

## 重畫器與 pdf

- 模組：`desktop-app/renderer/src/media/video_material_pdf.js`（PDF 寫入器，只用標準 14 字型，支援矩形、圓角矩形、圓、直線、箭頭、文字、JPEG 附錄影像）。
- 模組：`desktop-app/renderer/src/media/video_material_core.js`（分群、頁面描述欄位檢查、版面檢查、重畫）。
- 測試：`desktop-app/renderer/src/media/video_material_core.test.js`（13 項）。
- 工作者的頁面描述與產生腳本：`E:/Temp/video-material/gen_cvc_worker.js`（只給這份 CVC 用，不是 app 的一部分；app 不寫死這兩支影片的版式）。
- 驗收結果：9 頁，欄位錯誤 0 頁，版面檢查（超出頁面、文字重疊）已修到 0 項。

### 已知缺陷（未解）

- 在 LibreOffice 轉出的圖上，第二列起「m e」這類組合的粉紅母音 e 會偏到字圈左邊。位置在 PDF 內容串流裡是正確的（每列的 e 都在同一個 x，同樣的運算子），改用 Tm 矩陣也一樣。目前判斷是 LibreOffice 的 PDF 匯入問題，但沒有第二個渲染器能確認。**使用者實測回報：第 3 頁在真正的 PDF 閱讀器裡看起來正常，母音在圈中。因此偏移判斷為 LibreOffice 轉圖的問題。第 4、5 頁尚未由使用者確認。**
- 第 6 頁的第 5 列左欄幾乎被手遮住，沒有畫（報告這樣寫，不假裝有）。
- 第 7 頁的右欄圖示是簡化的形狀（紅色方塊、紅色貼紙圓、兩個圓、一個框），都在描述裡標成推斷。
- 第 3～5 頁的第 6 列是推斷的（字幕遮住），每一項都有 note。
- 附錄的標題與秒數標示只用英文（Latin-1 字型限制）。

### 頁面描述的標示規則

- 每個元素有 `src`：`seen`（看得到）或 `inferred`（推斷，必須有 `note` 說明依據）。
- 本次推斷的元素（生成腳本統計）：pet 頁 11 個、bet 頁 11 個、leg 頁 11 個、me 頁 2 個、match 頁 7 個，合計 42 個；封面與 Blending 頁沒有推斷元素。每個都寫在描述裡。

## 未完成（逐項回報）

1. 看圖模型流程：未實作。今天沒有做「把每頁讀成結構化描述」的程式，頁面描述是工作者手抄。
2. 假看圖模型的 node 測試：未寫。
3. 斜線指令、批次通知卡片（`notify_batch.js`）、`floating-assistant.js` 接線：未做，所以**桌面版沒有影片教材功能可用**。
4. 網頁版：未做。
5. pptx／docx 輸出（`FaDocOffice`）：未做，這次只做了 pdf。
6. `CVC0.mp4`：未分析。
7. 中文字重畫：需要內嵌字型，未做；遇到非 Latin-1 字元會丟錯，不會默默變成亂碼。
8. 真桌面版驗證：未做。沒有取 `E:/Temp/fa-measure.lock`，沒有啟動任何行程，因此沒有需要關掉的程式。
9. app 內真模型跑通：需要使用者的金鑰或資料夾，本次不碰，待使用者實測。

## 清理紀錄

- 過程中有一條清理指令（`rm` 草稿影像）被安全檢查擋下，沒有執行，也沒有重試。草稿影像仍在 `E:/Temp/claude/s/162946506035/scratchpad/render/`，之後可以由使用者決定是否刪除。
- 只有 `renderer/src/media/` 下的三個新檔案與本報告進入版本庫，沒有動 `renderer/floating-assistant.js`，沒有建置產物。
