# 影片報告（命令列）：影片 → 逐字稿＋關鍵影格 → .pptx／.docx／.pdf

每支影片產出三個同名檔（pdf 與 pptx 的頁數＝投影片數）。

**後端（2026-12-06 起）**：桌面版與網頁版的斜線指令預設用**應用程式內建後端**（`backend: inapp`）——內建 Whisper 轉逐字稿、瀏覽器取影格、內建 pptxgenjs／docgen／pdfmake 產檔。**不需要 Python，也不需要 LibreOffice**。下面以 Python 與 LibreOffice 為主的流程（本節以後的內容，以及命令列 `scripts/video-report.js`）是進階選項，只有明確指定 `backend: python` 才會用。內建後端目前的限制見 `docs/REPORT.video-report-inapp.md`（長影片上限與分段解碼尚未定案）。
入口是 `scripts/video-report.js`；單檔流程的原始碼在 `renderer/video-report/pipeline.js`。建置時 `build-assistant.js` 會把它產生成根目錄的扁平副本 `video-report-pipeline.js`（連同 `video-report-core.js`、`video-report-py.js`），桌面版主行程用的是這些根目錄檔（子資料夾的 .js 不會熱更新，所以要扁平）。不要手改根目錄副本。

## 0a. 桌面版斜線指令 `/media-transcribe-videos`

桌面版對話框輸入 `/media-transcribe-videos`（輸入 `/` 會列出），跟命令列走同一條流程（`video_report` 工具）：

- 沒有參數：跳選擇卡片，選一個存取點，會轉它底下的影片（資料夾預設只掃第一層）。
- 有參數：`/media-transcribe-videos fap:課程/第一單元 只要 pptx 和 pdf`。`fap:名稱/路徑` 可以多個；路徑有空白就用引號包起來（`fap:"課程 A/第 1 單元"`）。其餘字詞是格式話，從話裡判讀（pptx／簡報、docx／文件、pdf；沒說就三個都產，pdf 一定由 pptx 轉出）。
- **自然語言**（2026-12-06 起）：直接打一段話就好，指令會自己抽出：存取點名稱（`fap "名稱"`、`fap 名稱`、`存取點「名稱」`，單引號、全形引號都可；`fap:名稱/路徑` 也行）、完整路徑（`C:\…`、`\\主機\分享`，用引號或括號包住最穩；括號內的路徑是輔助資訊）、輸出位置（「輸出到／放到／存到／全部一起輸出到 X」）、格式關鍵字，其餘當說明。只有真的找不到輸入時才擋，訊息只說缺什麼。
- 完整路徑不在任何存取點底下：跳卡片問要不要加成存取點（預設只讀取；存取點目前一律可讀寫，「只讀取」只是提醒）。路徑在存取點底下就直接轉成相對路徑。
- 本機絕對路徑（沒有引號時遇到空格會在空格處截斷，有空格請用引號）。
- **輸出位置**（可以同時選兩種）：
  - 放到對話：說「放到對話」「貼到對話」「給我檔案」，或加 `--chat`。產出的 pptx／docx／pdf 交付到目前對話，可直接下載；每支影片一組，列出清單。檔案超過對話容量上限（檔案庫的一半）就不硬塞，列出來並說明原因，檔案留在暫存資料夾。
  - 放到資料夾：說「放到 X 資料夾」，或加 `--out fap:X`。
  - 兩者都要：兩種都說。
  - **都沒說就跳卡片問**（放到對話／放到資料夾／兩者都要／取消）。不會自己預設。選資料夾時卡片預填輸入資料夾底下的「逐字稿投影片報告」，也列出所有存取點。取消＝整個不執行。
  - 工具 `video_report` 也一樣：沒有 `output`、也沒有 `chat` 時，工具會跳同一張卡片，不會自己決定。
- 背景批次，逐檔進度與最後清單顯示在對話日誌；已完成的檔案在資料夾輸出時下次自動跳過（續跑）。
- 目前卡片一次只能選一個存取點；要選單一檔案或多個，直接在指令後面寫 `fap:…`。
- 判讀邏輯（純函式 `decideOutput`）在 `renderer/src/media/video_report_batch_core.js`，單元測試在 `video_report_batch_core.test.js`。
- 參數解析（`parseSlashArgs`）在 `renderer/src/media/video_report_batch_core.js`，有單元測試。清冊在 `features/ai-features.yaml`（id `media-transcribe-videos`）。

## 0. 遠端套件（一鍵產生）

```
node scripts/video-report/make-remote-kit.js --out <資料夾> [--force]
```

會把下面第 1 節的檔案（保持相對位置）加上 `README.md`（遠端用，來源在 `kit/README.md`）、`run-batch.ps1`（兩階段批次，可續跑）與 `KIT-FILES.txt` 複製到該資料夾。清單與 require 檢查在 `kit-manifest.js`，測試是 `kit-manifest.test.js`。

## 1. 要複製到遠端主機的檔案

整個 `desktop-app/` 不用複製。只要下面這些（保持相對位置）：

```
scripts/video-report.js                     （命令列入口）
scripts/video-report/doctor.js              （--doctor）
scripts/video-report/requirements.txt
renderer/video-report/pipeline.js           （單支流程）
renderer/video-report/transcribe.py
renderer/video-report/build_report.py
renderer/video-report/video_report_core.js
renderer/src/media/video_report_batch_core.js
```

`video_report_core.js` 與 `video_report_batch_core.js` 是純 JavaScript，不依賴其他檔案。`renderer/video-report/` 的 .py 與 pipeline.js 是遠端需要的執行檔；桌面版熱更新送的是建置產生的根目錄扁平檔（見上段），不是這個資料夾。

## 2. 相依套件

- **Node.js**（16 以上；本機測試用 v16.15.0）
- **Python**（3.10 以上）加 `pip install -r scripts/video-report/requirements.txt`
  - `faster-whisper`（逐字稿；第一次執行會下載模型到快取）
  - `python-pptx`、`python-docx`（投影片與文件）
  - `ctranslate2`（faster-whisper 的底層；用來偵測 CUDA）
- **ffmpeg 與 ffprobe**（需要在 PATH 上）
- **LibreOffice**（把 pptx 轉成 pdf；用 `--soffice` 指定路徑，Windows 預設會試 `C:/Program Files/LibreOffice/program/soffice.exe`）
- **中文字體**：微軟正黑體（退路 PingFang TC、Noto Sans CJK TC）

先跑環境檢查，它只列出缺的項目與安裝指令，不會自動安裝：

```powershell
node scripts/video-report.js --doctor --python python --soffice soffice
```

## 3. 跑一支

```powershell
node scripts/video-report.js "D:\影片\第1課.mp4" --out "D:\輸出" --python python --soffice soffice
```

## 3a. 投影片怎麼切（逐字稿優先，2026-12-07 起）

投影片的邊界**由逐字稿決定**，命令列與內建後端共用同一個純函式 `buildTranscriptPlan`（`renderer/video-report/video_report_core.js`）：

- 一段逐字稿（whisper 段）**絕不拆到兩張投影片**；換頁只發生在段落邊界。
- 一張投影片＝一或多個完整段落；字數未超過 160 字就併入下一段，超過才換頁（不在句中切）。
- 太短的段落（不到 8 字，例如只有「嗯」）**不單獨成頁**，併入目前這頁。所以不會有只剩一兩個字的頁。
- 投影片的影格時間＝該頁第一段的起點（聲音開始的那一刻的畫面）。
- 場景偵測（ffmpeg）只當補充：無聲超過 30 秒的間隔會補無字影格（每 30 秒一張），補的時間點可改用 ±15 秒內的場景變化。無聲超過 30 秒也視為段落邊界換頁。
- 命令列流程順序：探測 → 場景（補充用）→ 轉錄 → 依逐字稿規劃 → 取影格。

舊版是「場景變化先決定切分、再把逐字稿塞進去」，會把同一句切到兩頁、留下一字頁；這個規則已取代它。

## 3b. 逐字稿的精細度（三檔，可選）

投影片的細緻程度由「精細度」決定。命令列與內建後端（斜線指令、桌面版、網頁版）共用同一組規則，都在 `buildTranscriptPlan`（`renderer/video-report/video_report_core.js`）。

| 檔位 | 旗標 | 說法（自然語言） | 行為 |
|---|---|---|---|
| 逐句 | `--detail sentence` | 逐句、最細、詳細、每一句、細一點 | 每個逐字稿段落各一頁，不併短段，最細，頁數最多 |
| 標準（預設） | `--detail normal`，或不寫 | 標準、一般、預設（或什麼都不說） | 字數超過 160 才在段落邊界換頁，少於 8 字的段落併入相鄰 |
| 概要 | `--detail summary` | 概要、簡短、粗一點、精簡、大意 | 段落併大，每頁上限 400 字，頁數最少 |

另外可以直接給數字（會覆寫檔位）：

- `--max-chars N`：每頁最多幾個字（說法：「每頁大約200個字」）。
- `--max-sec N`：每頁最多幾秒，超過就在段落邊界換頁（說法：「每30秒一頁」）。

優先順序：旗標 > 說法 > 預設（標準）。不認得的 `--detail` 值會直接報錯，列出三個可用的值。

每頁的秒數上限預設：逐句 30 秒、標準 60 秒、概要 120 秒（`--max-sec` 覆寫）。頁的時間範圍＝該頁實際段落的起點到終點。

不論哪一檔，**一般的逐字稿段落都不會被切到兩頁**，無聲超過 30 秒仍會補無字影格。例外：一段超過兩倍字數上限（或超過秒數上限）的超長段落，會先按句、再按詞切開（時間依字數比例分配），避免整支影片塞成一頁；單句本身超過上限時，投影片會自動縮字級並續頁（「（續 i/n）」）。

實測（真實樣本 12 段、35.67 秒，每頁字數）：逐句 12 頁（最小 2、中位 3、最大 33）；標準與概要都是 1 頁（69 字）。這份樣本太短，看不出標準與概要的差別；合成的長稿（真實段落重複 40 次）：逐句 484 頁、標準 24 頁、概要 11 頁。測試內容見 `renderer/video-report/video_report_core.test.js`。

命令列範例：

```
node scripts/video-report.js "D:\影片\課程" --detail summary
node scripts/video-report.js "D:\影片\課程" --detail sentence --max-sec 20
```

## 4. 跑一批（資料夾）

```powershell
node scripts/video-report.js "D:\影片資料夾" --python python --soffice soffice
```

- 預設輸出到輸入資料夾底下的「逐字稿投影片報告」（它自己不會被當成輸入）。
- 預設只掃第一層；`--recursive` 才遞迴。副檔名 mp4、mkv、mov、webm、avi。
- 名稱範圍：`--only "2-*"` 只跑符合的；`--skip "0-*,1-*"` 略過符合的。比對的是不含副檔名的檔名，`*` 與 `?` 萬用，大小寫不分，多個樣式用逗號。被略過的會列在結尾的跳過清單，寫明原因。
- 格式：`--prompt "要 pptx 和 pdf"`。關鍵字判讀：pptx／ppt／簡報／投影片；docx／word／文件；pdf。都沒提就三個都產；只要 pdf 會先產 pptx 並保留（`--drop-pptx` 改成刪掉中間檔）。

## 5. 逐字稿的模型、裝置、語言

| 參數 | 預設 | 說明 |
|---|---|---|
| `--model` | `base` | `base`（快）、`small`、`medium`、`large-v3`（最準、最吃資源）。第一次會下載。 |
| `--device` | `auto` | `auto` 有 CUDA 就用 cuda，沒有就用 cpu。`cuda` 不可用時退回 cpu，原因印在輸出與 json 的 `fallbackReason`。 |
| `--compute` | `auto` | cuda 用 float16、cpu 用 int8（faster-whisper 的 compute_type）。 |
| `--language` | `auto` | `auto` 時每一段各自偵測語言（`multilingual=True`），適合中英夾雜。指定 `zh` 或 `en` 就整支用同一種語言。 |
| `--no-multilingual` | 關 | 只在 `auto` 時有效：整支只偵測一種語言。 |

**語言的依據**：這些行為來自安裝的 faster-whisper 1.2.1 原始碼 `faster_whisper/transcribe.py`。`language=None` 時只用前 30 秒偵測「整支影片的一種語言」；`multilingual=True` 時「對每一段做語言偵測」（原始碼註解：Perform language detection on every segment）。

**實測（只有一支、定性，不是統計）**：同一支 `4-2 My Sound Book no.1.mp4`（35.7 秒，有英文拼讀）：
- 強制 `--language zh`：英文被亂轉，例如 `H-A-A-N-T`、`R-U-L-I-N`、`M-M-M-M-M-N`。
- 預設 `auto`＋多語言：英文正確，例如 `Step into English, my sound book, one.`、`Ah, ah, and fork.`。

未量：品質的統計數字、大量影片的準確率、large-v3 的速度與品質差異。

**GPU**：這台測試機 ctranslate2 偵測到的 CUDA 裝置是 0，所以 cuda 路徑沒有實際跑過（只驗證了偵測與退回 cpu 的邏輯）。遠端有 GPU 的主機要先用 `--doctor` 看 CUDA 是否「有」，再跑一支確認。

## 6. 輸出在哪、怎麼續跑

- 每支影片在輸出資料夾產生同名的 `.pptx`、`.docx`、`.pdf`。
- 中間檔放在輸出資料夾底下的 `.<檔名>-work/`，一支跑完會自動清掉（`--keep-work` 保留）。
- **續跑**：要交付的檔案都存在且大於 0 就跳過（清單裡寫「已完成（續跑）」）。`--force` 全部重做。
- 單支失敗不影響其他支；最後列出成功、失敗（附原因）、跳過清單。有失敗時退出碼是 1。

## 7. 遠端主機跑整批的建議流程

1. 把第 1 節的檔案複製到遠端（例如 `D:\video-report\`）。
2. 在遠端安裝第 2 節的相依套件，跑 `--doctor`，缺的依列出的指令自己安裝。
3. 影片資料夾可以用網路磁碟或先複製過去。
4. 跑 `node scripts/video-report.js <影片資料夾> --only "2-*" --python python --soffice soffice`。

**目前沒有「把任務派給遠端主機跑命令列」的機制**（見 §8），所以遠端跑是手動的。

## 8. 桌面版的遠端派工（delegate_to_machine）：能不能用、缺什麼

- 桌面版有 `list_remote_machines`、`delegate_to_machine`（`renderer/src/remote/rg_dispatch.js`；群組用房間代號與密碼加入，走 Supabase 即時通道，內容經 rg_core 加密）。
- 它派的是「子任務」：遠端那台的**應用程式與其模型**接手，用它自己的工具完成，結果是**文字**回來。
- 影片報告要的三個輸出（pptx、docx、pdf）**不能用它回傳**：`_rgPullRefs` 只會取回圖片（6MB 內、最多 8 張）與文字（200KB 內），其他種類只列名稱（`skipped`）。
- 遠端那台若是桌面版，影片報告的工具只在有存取點的情況下才可用（見 `video_report` 的說明），而且它的模型要決定去呼叫。
- `DESIGN.remote-group.md` 的狀態寫「還沒有實作」，但程式碼裡已有 rg_dispatch.js；以程式碼為準，設計文件的狀態行過時。

**缺什麼（要做的話）**：一個遠端任務執行器（接收命令列任務、在遠端跑 `video-report.js`、回報進度），以及大型輸出的傳輸（目前只能傳圖片與小文字）。這個 README 不做這件事。

## 9. 常見問題

- `--doctor` 顯示 CUDA「沒有」：正常，會用 cpu。
- LibreOffice 找不到：用 `--soffice "C:\Program Files\LibreOffice\program\soffice.exe"`。
- 投影片中文疊字：確認 `--doctor` 的中文字體是「有」；字體正確的版本已用舊檔第 171 張對照驗證過（只換字體名就正常）。
- 逐字稿太長：投影片文字會自動縮字級（最小 12 pt），還放不下就分續頁（「（續 1/2）」）。

## 滿版版面（pptx 整張圖填滿＋逐字稿疊在畫面上）

- 觸發：prompt 說「滿版」「全版」「整張圖填滿」「字幕疊在畫面上」，或直接寫參數 `layout=fullbleed`。預設版面不變（左圖右字）。
- 參數：`fit=cover|contain`（預設 cover＝等比填滿後中央裁切；contain＝完整放進、四周黑邊）、`caption=auto|bottom`（auto＝找空白區域，下方優先、上方次之、再中間；找不到就放下方）。
- 文字效果：淡灰半透明底、亮色字、亮色外框、暗色陰影；文字太長自動縮字，還放不下就續頁（同一張影格）。
- pdf：LibreOffice 不呈現文字外框與陰影，所以滿版的 pdf 改由「燒字版」轉出（文字與底色預先畫進影格圖）；找不到 CJK 字型時退回直接轉出並在結果註明。
- 瀏覽器內建後端也支援滿版（PptxGenJS 原生 pptx；pdf 由 canvas 燒字後整頁放入）。實機驗證尚未做。
- 測試：`python -X utf8 scripts/video-report/test_fullbleed.py`（與 `renderer/src/media/video_report_layout_core.test.js` 共用 `fullbleed_golden.json`）。
