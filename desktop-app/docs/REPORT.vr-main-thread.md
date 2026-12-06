# 影片報告（逐字稿）咬住主執行緒：現況查證與量測

分支：claude/vr-main-thread-514317（worktree nodomain-tool-frame-761515）
狀態：**已修（Worker 版 Whisper 推論），修後量測見第 6 節**。第一輪只量測；onnxruntime wasm proxy 嘗試實測卡住、已還原（第 3.1 節）。

## 1. 現況查證（以程式碼為準）

所有檔案路徑都在 `desktop-app/renderer/src/floating-assistant.js`（下稱 FA），行號為目前分支版本。

| 階段 | 位置 | 執行緒 | 同步重計算？ |
|---|---|---|---|
| 探長度（video 元素 metadata） | FA:171215 | 主執行緒，但幾乎不耗時 | 否（量測 18–22 ms） |
| 音訊解碼（decodeAudioData） | FA:125174 `_decodeAudioBuffer` | Web Audio，解碼本身在瀏覽器背景 | 否（量測 245 ms） |
| 重採樣到 16 kHz（OfflineAudioContext） | FA:125190 `_decodeAudioForWhisper` | 渲染在音訊執行緒，`getChannelData` 為同步複製 | 小（同上一列，只量到一起） |
| 載入 Whisper 模型（transformers.js） | FA:124081 `_ensureTransformersJsLoaded`、124995 `_getWhisperTranscriber` | 主執行緒發起；模型檔下載為非同步 | 否（快取命中量測 73 ms） |
| **Whisper 推論** | FA:137876 `_runWhisperWindowedRaw` → 呼叫 transformers.js pipeline | **主執行緒** | **是，本次主要阻塞源** |
| 取影格（seek＋canvas drawImage＋toBlob） | FA:171206 `seekTo`、171239 `captureFrame` | seek 由媒體執行緒；drawImage 在主執行緒；toBlob 編碼在背景 | 小（量測 frames 階段無長任務） |
| pptx 產生（PptxGenJS，經 FaDocOffice） | FA:171262；產生器在 `renderer/src/media/video_report_inapp_render.js` | 主執行緒 | 小（量測 pptx 長任務 0 次，約 530 ms） |
| docx 產生 | FA:171267 | 主執行緒 | 小（2 ms） |
| pdf 產生（pdfmake） | FA:171263；產生器 `video_report_inapp_render.js` | pdfmake 在主執行緒 | 小（約 1.3 s，量測無長任務） |
| 寫檔 base64 轉換 | FA:171253 `writeLocal`，用 0x8000 分塊的 `String.fromCharCode` 再 `btoa` | 主執行緒 | 桌面版才會走；網頁版直接 return null，**未量** |

### 推論的內部細節（與 Linux 相關）

- `WHISPER_WASM_THREADS = 4`（FA:80951）；`_ensureTransformersJsLoaded` 把 `env.backends.onnx.wasm.numThreads` 設成 `canThread ? 4 : 1`（FA:124098）。`canThread` 由 `_omThreadSupport()` 判斷，**不要求 crossOriginIsolated，但要求 SharedArrayBuffer 可用**。
- transformers.js 的 onnxruntime-web 預設 `env.backends.onnx.wasm.proxy = false`，所以 ORT 的 session 在**主執行緒同步執行**。這是量測到長任務的直接原因（見第 2 節）。
- 沒有任何 Web Worker 承接 Whisper 推論。搜尋 `new Worker` 與 `wasm.proxy` 之後，影片報告流程路徑內只有 FA:67533 那段（`loadOrt`，另一個 ORT 實例，給音訊模型用，與逐字稿無關）。
- 網頁版（無主行程）與桌面版共用同一份 FA，所以桌面版也會有同樣的阻塞；這次沒有在桌面版量測。
- Linux 差異：Chrome on Linux 在沒有 COOP/COEP 時 `crossOriginIsolated` 為 false，SharedArrayBuffer 不可用時 `canThread` 為 false → `numThreads = 1`，推論只能單執行緒，時間會比本次量測更長。**本次量測環境的 `crossOriginIsolated` 回報為 true**（原因未查明；server 沒有設標頭），所以本次數字是「多執行緒可用」的情況，**不是 Linux 的單執行緒情況，Linux 實測未做**。

### 階段以外的同步計算（沒有量到，只看程式）

- transformers.js 內部的 log-mel 特徵抽取（JS 實作）在主執行緒跑，每窗 30 秒一次。量測中無法與 ORT 推論分開，歸在 transcribe 階段裡，**未單獨量**。
- `_runWhisperWindowedRaw` 的窗與窗之間沒有讓出事件迴圈（只有 await 一個已經同步算完的 promise），所以即使多窗也會連續長任務。

## 2. 量測（修前基準）

量測頁：`E:\Temp\vr-measure\index.html`（不在 repo），只載入 FA 的複本 `fa.js`，以 `Object.create(FloatingAssistant.prototype)` 取得 `_videoReportInappDeps` 與 `runOne` 的真依賴，**強制 cpu**（`whisperDevicePreference: 'cpu'`，避開 WebGPU 分支）。影片：`3-4 My Sound Book no.3.mp4` 副本（約 37 秒，7.8 MB）。環境：本機 Chrome（Windows），`python -m http.server` 127.0.0.1:8765，沒有 Linux。

量測方式：`PerformanceObserver({type:'longtask'})` 收長任務；`setInterval(50ms)` 計事件迴圈延遲；以 onStage 與包裝的三個 FA 方法的切換時間為界，把任務歸到階段。

**注意**：`transcribe` 階段包含整個 Whisper 推論，因為推論時 `_runWhisperWindowed` 的 log 回呼會把階段切回 `transcribe`（包裝記號只有 `_decodeAudioForWhisper` 與 `_getWhisperTranscriber` 是獨立的）。`frames` 階段的 `maxLagMs` 是 transcribe 阻塞結束後才觸發的同一個計時器，屬於假象，以 longtask 為主要依據。

修前（第二次執行，模型已在快取；第一次執行含模型下載，transcribe 為 29.1 s，阻塞 25.2 s，未作為基準）：

| 階段 | 牆鐘 ms | 長任務數 | 總阻塞 ms | 最大單次長任務 ms |
|---|---:|---:|---:|---:|
| 探長度 probe | 18.3 | 0 | 0 | 0 |
| 音訊解碼 `_decodeAudioForWhisper` | 245 | 0 | 0 | 0 |
| 載入模型 `_getWhisperTranscriber` | 73.5 | 0 | 0 | 0 |
| **Whisper 推論（transcribe）** | **21 013** | **8** | **20 338** | **15 215** |
| 取影格 frames | 58.1 | 0 | 0 | 0 |
| pptx | 533.7 | 0 | 0 | 0 |
| docx | 2.2 | 0 | 0 | 0 |
| pdf | （截斷，未取完整） | — | — | — |

整體（第二次執行）：長任務 8 次以上，總阻塞約 20.3 s 以上，最大單次 15.2 s。

結論：**阻塞幾乎全部來自 Whisper 推論**（ORT wasm 在主執行緒）。影格、pptx、docx、pdf 階段在這支影片上都沒有超過 50 ms 的長任務。

### 本次量測的限制

- 只量了一支 37 秒影片、一次 CPU 路徑、一次有快取的執行；沒有重複次數，沒有統計變異。
- Linux 單執行緒情況**未量**。
- 桌面版**未量**（依任務規定不取桌面版鎖、不跑桌面版）。
- pdf 階段的完整數字因為輸出被截斷**未取全**（量測頁有 `pdf` 階段，但這次只取到前段）。
- WebGPU 路徑**未量**。
- 長影片（> 37 秒）的阻塞與記憶體**未量**。

## 3. 修正嘗試

### 3.1 onnxruntime wasm `proxy = true`（已還原）

做法：在 `_ensureTransformersJsLoaded` 裡，非 WebGPU 時設 `env.backends.onnx.wasm.proxy = true`，讓 ORT session 跑在它自己的 Worker。

結果：**實測卡住**。第一次執行（修前）約 21–29 秒完成，這次同一支影片在超過數分鐘後仍未完成（`done` 旗標一直為 false），主控台沒有錯誤輸出。無法區分「卡死」與「極慢」，但不論哪一種都比修前差，依規定**還原**。還原後 `git diff --stat` 為空。

未查明的點：proxy worker 在這個環境為何沒完成。可能原因（未驗證）：transformers.js 的 proxy 在 Chrome 的 module worker 或 WASM 串流載入上的相容問題；或 proxy 每一步來回傳 tensor 的成本。

### 3.2 下一步（未做）：整段推論搬進 Web Worker

這是本次判定的正解，但規模大，這一輪沒有完成：

1. 新增一個 worker 模組，在 worker 內 `import` transformers.js（同一個 CDN URL，`FA_ASSET_URLS.transformersJs`），載入 `whisper-base` q8 pipeline，接收 Float32 PCM 窗，回傳 chunks。
2. FA 端以 `_getWhisperTranscriber` 的同一個介面包一層，讓 `_runWhisperWindowedRaw` 不用改。
3. 需要先確認：worker 的 URL 在網頁版（同源或 CDN）與桌面版（`file://` 或 `fa-local://`）各是什麼，能不能用 `new Worker(url, {type:'module'})`。**桌面版未驗**。
4. 模型快取（Cache API）在 worker 內是否共用，需要確認。
5. 替代做法：在 `_runWhisperWindowedRaw` 窗與窗之間 `await new Promise(r => setTimeout(r, 0))` 讓出，能改善「連續長任務」的體感，但**不能縮短單窗的 15 秒長任務**，所以不是主要修正，**這次沒有做**。

## 4. 分支與提交

- 本次沒有程式變更提交（修正嘗試已還原）。提交內容只有這份報告。
- 未 push、未發布、未 build。
- 嵌入：本次沒有改任何來源模組，所以不需要重跑 `scripts/embed-video-report.js`。

## 5. 未量、未驗清單

- Linux 單執行緒（numThreads=1）的實際阻塞時間：未量。
- 桌面版：未量、未驗。
- WebGPU 路徑：未量。
- 多次重複的變異：未量。
- 長影片：未量。
- pdf 完整階段時間：未取全。
- transformers.js 內部 log-mel 的單獨耗時：未量（歸在 transcribe 內）。

## 6. 修後：Whisper 推論搬進 Web Worker

### 6.1 做法

- 來源：`renderer/src/floating-assistant.js`。
- `WHISPER_WORKER_SRC`（常數，緊接 `WHISPER_SAMPLE_RATE`）：一段 module worker 原始碼，worker 內 `import()` 與主執行緒同一個 transformers.js CDN 網址（`FA_ASSET_URLS.transformersJs`，相對網址在主執行緒先轉成絕對網址），自己 `pipeline('automatic-speech-recognition', WHISPER_MODEL_ID, {device, dtype: WHISPER_DTYPE})`。模型快取沿用 transformers.js 的 `useBrowserCache`（Cache API），與主執行緒版同一份。進度（下載百分比、檔案就緒）經 postMessage 送回主執行緒。
- `_getWhisperTranscriber(device, onProgress)`：先試 Worker 版；成功就回傳一個與主執行緒版**同介面**的 `transcriber(pcm, opts)`（回傳 `{text, chunks}`）。三個呼叫端共用這一個入口：影片報告內建後端（`_videoReportInappDeps.transcribe`）、`/media-transcribe`（`_transcribeMedia` 路徑，FA:137849 附近）、音樂庫歌詞轉錄（`fa._getWhisperTranscriber`），因此三者都自動走 Worker。
- 主執行緒每次呼叫只做 `pcm.slice()` 複本、以 Transferable 傳給 worker，不搬走呼叫端的 PCM。
- 退路（日誌講明）：
  - Worker 建不起來（例如 `new Worker` 丟錯、CSP 擋）或 worker 內載入失敗：`_whisperWorkerFailed = true`，`_whisperWorkerNote` 寫「Whisper Worker 版建立失敗，退回主執行緒版：<原因>」，同時 `console.warn` 並經 onProgress 送出；之後整個 session 不再重試 Worker，直接走原本的主執行緒版（含 repo 備份分支的模型退路）。
  - 瀏覽器沒有 Worker：日誌「瀏覽器沒有 Worker，Whisper 推論用主執行緒版」。
  - 推論中途失敗：關掉 worker（下次重新建立）並把錯誤丟給呼叫端（呼叫端原本的裝置順序重試不變）。
- 不適用 Worker 的情況（照舊走主執行緒版）：
  - 原生編碼器路徑（`_whisperNativeAttach` 會換 `transcriber.model.sessions.model.run`）啟用時。
  - GPU 編碼器路徑（`_whisperGpuOn()`）啟用時，且裝置不是 WebGPU。
  - 判斷在 `_whisperWorkerEligible(device)`。
- 沒有使用 onnxruntime wasm proxy（第 3.1 節的嘗試已移除）。

### 6.2 量測（同一支 37 秒影片、同一套 longtask 與事件迴圈延遲量測、同一台機器、cpu 路徑）

以下為整次 runOne 的階段數字。「推論」欄是 transcribe 階段（含 Whisper 推論；修後推論在 worker，主執行緒只剩等待）。

| 版本 | 推論牆鐘 ms | 推論長任務數 | 推論總阻塞 ms | 推論最大單次阻塞 ms | 全流程長任務數 | 全流程總阻塞 ms | 全流程牆鐘 ms | 逐字稿 SHA-256（前 16 碼） | pptx／docx／pdf 位元組 | 頁數 |
|---|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| 修前 A（HEAD，第 2 節的基準，較早一次） | 21 013 | 8 | 20 338 | 15 215 | — | — | — | 未記 | — | — |
| 修前 B（HEAD，同一個量測頁） | 34 018 | 12 | 28 393 | 23 414 | 15 | 28 661 | 42 871 | 7b649667def7327c | 52802／13931／13819 | pdf 1 頁，投影片 1 張 |
| **修後 C（Worker，第一次）** | **21 361** | **0** | **0** | **0** | 4 | 640 | 23 903 | 7b649667def7327c | 52802／13931／13819 | pdf 1 頁 |
| **修後 D（Worker，第二次）** | **19 387** | **0** | **0** | **0** | 4 | 571 | 21 599 | 7b649667def7327c | 52802／13931／13819 | pdf 1 頁 |
| 退路 E（Worker 建立被擋，`?badworker=1`） | 31 079 | 7 | 27 672 | 26 947 | 12 | 28 771 | 34 159 | 7b649667def7327c | 52802／13931／13819 | pdf 1 頁 |

退路 E 的日誌：`Whisper Worker 版建立失敗，退回主執行緒版：測試：Worker 建立被擋`；它的阻塞與修前 B 同級，確認退路沒有壞掉。

結論（有限）：
- Whisper 階段的長任務從 8–12 次、最大 15–23 秒，降到 0 次（兩次都是）；全流程總阻塞從 20–29 秒降到 0.6 秒左右（剩下的是 pptx／pdf 產生的小段，最大 249–334 ms，與修前同樣未切片）。
- 逐字稿指紋與三個檔案的位元組數在修前、修後、退路三者完全相同，產出的頁數相同。
- 牆鐘沒有變慢：修後 C／D 的推論牆鐘 21.4 s／19.4 s，修前 A／B 為 21.0 s／34.0 s（B 較慢，原因未查）。

### 6.3 限制與未驗

- **只有一支影片，只有兩段逐字稿、一張投影片**。pptx／docx／pdf 的頁數一致只在這個極小樣本成立，較長影片的頁數比對**未做**。
- 修後 C、D 各只跑一次，修前 A、B 是不同時間的兩次，數字有明顯變異（推論牆鐘 19–34 s）。
- **Linux 未測**。Chrome Linux 的 Blob module worker 與 CDN import 應與本次量測一樣，但沒有實測；Linux 單執行緒（`numThreads = 1`）情況也未量。
- **桌面版未測**。Electron 的 CSP 可能擋 Blob worker，此時會退回主執行緒版並在日誌講明；桌面版真機是否會建立 worker，未驗。
- **WebGPU 路徑未測**。程式上 WebGPU 也會走 Worker（`device === 'webgpu'` 時用 `FA_ASSET_URLS.transformersJsWebGpu`），未實跑。
- 原生編碼器與 GPU 編碼器路徑（不走 Worker）**未量、未改**。
- 量測頁只驗證 cpu 路徑；`crossOriginIsolated` 在本量測環境回報為 true，與 Linux 使用者不同（第 1 節已寫）。
- `renderer/floating-assistant.js` 與 `.min.js` 的重建：見第 6.4 節。

### 6.4 建置產物

- `renderer/src/floating-assistant.js` 是來源。`build-assistant.js` 會重新產生 `renderer/floating-assistant.js` 與 `.min.js`（兩個都要一起 commit）。
- 見下方提交紀錄與建置結果（若建置失敗會寫在這裡）。
