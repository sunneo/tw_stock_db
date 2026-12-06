結論（第一段，唯讀盤點，未下載、未執行模型、未改程式）：
1. 現況：影片逐字稿目前只走 Whisper base（`onnx-community/whisper-base`，transformers.js）。桌面版已有 WebGPU 編碼器的手寫實作（`renderer/src/gpu/whisper_enc.js`、`whisper_gpu.js`），解碼器仍是 transformers.js。
2. 候選：公開可查、能在桌面版（Electron＋transformers.js WebGPU／WASM）落地的有三類：Whisper small（量化）、Whisper large-v3-turbo（q4f16，約 564 MB）、SenseVoiceSmall（支援中文，但授權受限，且瀏覽器路徑未驗證）。
3. 最值得量的三個：(a) Whisper small 量化版（同一條路徑、改一個模型 ID，最低風險）；(b) Whisper large-v3-turbo q4f16（準確度上限，但本機 GPU 緩衝上限 256 MB 可能載不進，要先量）；(c) SenseVoiceSmall 經 sherpa-onnx WASM（中文與中英夾雜可能較好，但授權要使用者裁定）。下載前先請使用者決定。

---

## 一、盤點：本機與桌面版已有的語音辨識能力

### 1. 桌面版內建 Whisper（影片端）
| 項目 | 證據（檔案：行號） |
|---|---|
| 逐字稿入口：整支或從播放位置起 2 秒 | `renderer/src/video/video_host.js:38-58`（辨識區塊）；`video_host.js:16`、`:29` 的說明文字 |
| 模型：`onnx-community/whisper-base`，登錄大小標 80 MB | `renderer/src/vlm/vlm_core.js:78`（id `whisper-base`，`managedOnly: true`，`verified: true`） |
| 模型大小不一致（80 MB vs 77 MB）的原因 | 實測於 Hugging Face 檔案列表：`encoder_model_quantized.onnx` 23.2 MB + `decoder_model_merged_quantized.onnx` 53.7 MB ≈ 77 MB，即登錄值 80 MB 偏大（`docs/DESIGN.native-all-models.md:64` 已記錄兩來源不一致） |
| q8 量化 | 模型檔名 `*_quantized.onnx`；`renderer/src/gpu/whisper_enc.js:2` 註明「q8 動態量化版，encoder_model_quantized.onnx」 |
| 裝置：WebGPU 優先，失敗退 WASM（CPU） | `video_host.js:49`：`wantWebGpu ? ['webgpu','wasm'] : ['wasm']`；`video_host.js:48` 使用者可選 CPU（`whisperDevicePreference` / `offlineDevicePreference` = `cpu`） |
| 分段方式 | `video_host.js:54` 呼叫 `_runWhisperWindowed`（分段，逐段辨識）；`DESIGN.native-all-models.md:120` 說明每段一次編碼器呼叫 |
| WebGPU 編碼器（手寫） | `renderer/src/gpu/whisper_enc.js`（編碼器參考實作，註明逐層對拍）；`renderer/src/gpu/whisper_gpu.js:1-3`（WebGPU 運算：卷積、整數矩陣乘、注意力、LayerNorm、GELU，失敗退 CPU 參考） |
| 語言設定 | `video_host.js:54` 把 `o.language || null` 傳入；未指定時為 null（自動偵測，未查證 transformers.js 的預設行為） |
| 逐字稿輸出格式 | 段落含 start/end/text（`video_host.js:57` resolve `{segments, language, device}`） |

### 2. 原生通道（主行程 native runner、onnxruntime 原生）
- `docs/DESIGN.native-all-models.md`：Whisper base 是「測了再說（先量編碼器）」（表格列 146）；階段 4 計畫是「編碼器原生、解碼器仍在網頁版（混合路徑）」（行 304-326）。**實作狀態未查證**（本次未讀程式確認是否已接線）。
- 文件明確寫「不准把 Whisper 的解碼器搬進原生」（行 326）。
- 文件也寫該機 Whisper base 編碼器「未量：本機沒有檔案，未下載」（行 415、436）。
- 結論：原生通道目前**沒有完整的 Whisper 辨識路徑**；要換成更大模型，走 transformers.js（網頁版 WebGPU／WASM）比走原生快。

### 3. 本機其他辨識工具與模型
| 項目 | 結果 | 證據 |
|---|---|---|
| HuggingFace 快取 | 有 `Systran/faster-whisper-base`（142 MB，CTranslate2 格式，需 faster-whisper／CTranslate2 執行，**不能**直接在瀏覽器用） | `C:\Users\sunneo\.cache\huggingface\hub\models--Systran--faster-whisper-base\`（snapshot `ebe41f70…`，含 model.bin、config.json、tokenizer.json） |
| 同快取有 `Qwen/Qwen3-0.6B` | 非語音模型，略過 | 同上資料夾 |
| lora-train 的 Python 環境 | 有 torch 2.15.0+cpu、transformers 5.22.2；**沒有** faster_whisper、openai-whisper、sherpa-onnx、onnxruntime 套件（以 site-packages 名稱篩選） | `desktop-app\lora-train\.venv\Lib\site-packages`（僅看資料夾名稱，未執行 Python） |
| whisper.cpp、sherpa-onnx 執行檔 | 未找到 | 未在 PATH 中找到（`which whisper` 等無結果）；未全盤搜尋 |
| ffmpeg／ffprobe | 有 | `J:\Downloads\softwares\ffmpeg-x86\bin\ffmpeg.exe`、`ffprobe.exe`（用來抽影格與量長度） |

### 4. 現有逐字稿是哪個工具產生的（未查證）
資料夾：`D:\Downloads\videos\蒙特梭利\StepIntoEnglish蒙式美語概論線上課程\transcripts\`
- 檔案型態：`0-1.jsonl`、`0-2.jsonl`、`1-1.jsonl` … `1-4.jsonl`（共 6 組）；每組有 `.done`（內容 `done`）與 `.offset`（已處理到的影片秒數，例如 `0-1.offset` = 1903.5）；`durations.json` 記錄每段秒數；`_ALL_DONE` 標記全部完成（時間 2026-09-06 00:40）。
- 每行格式：`{"start": 5.14, "end": 6.34, "text": "嗨 大家好"}`。
- 寫入腳本：**在 repo（`desktop-app/scripts`、`desktop-app/renderer/src`）中搜尋 `_ALL_DONE`、`durations.json` 皆無結果**。寫入程式不在 repo 內，**來源未查證**。
- 錯字樣例（使用者提供）可在 `0-1.jsonl` 第 3 行看到：「Stab into English」、「公式美語」、「那各位百萬萬」。這些錯誤符合小模型（base 級）的典型表現，但**單憑文字不能證明用的是 base**，要重跑量測才能比。
- 影片總數：資料夾內 mp4 共 68 支（資料夾共 77 個項目，含 transcripts 子資料夾與其他檔）。

### 5. 本機硬體（實查）
| 項目 | 值 | 來源 |
|---|---|---|
| CPU | Intel Core i5-2320 @ 3.00 GHz，4 核 4 執行緒（Sandy Bridge，無 AVX2） | `wmic cpu get Name,NumberOfCores,NumberOfLogicalProcessors` |
| 記憶體 | 17,141,977,088 位元組 ≈ 15.96 GiB（約 16 GB） | `wmic computersystem get TotalPhysicalMemory` |
| 顯示卡 | NVIDIA GeForce GT 720（Kepler 世代） | `wmic path win32_VideoController` |
| 顯示卡驅動 | 30.0.14.7514 | 同上 |
| 顯示記憶體 | wmic 回報 2,147,483,648 位元組（2 GB），但該欄位為 32 位元，數值可能溢位，**實際顯示記憶體未確定** | 同上 |
| 網頁 GPU 實測 | 2026-11-28 機器量測：matmul 104.6 GFLOPS、copy 16.2 GB/s、**maxBufferSize 256 MB**、`f16: false`、browser electron | `docs/BENCH.machine-profile.i5-2320-gt720.json` |
| 注意 | `docs/HARNESS.md` 的硬體段（Core Ultra 7 155U、NPU、Xe-LPG）**不是這台機器**，本報告不採用 | HARNESS.md 行 64-75；wmic 結果與 `BENCH.machine-profile.i5-2320-gt720.json` 一致 |

WebGPU 在本機桌面版（Electron）有實測裝置資料，代表 WebGPU 可用；但 **maxBufferSize 只有 256 MB**，大模型的單一權重檔（例如 large-v3-turbo 的 encoder 約 370 MB）很可能超過單一緩衝上限，需要實測切分或改 WASM。這一點是量測的首要檢查項目。

---

## 二、候選清單（每項附來源與讀取狀態）

讀取方式：以 web-fetch 子代理讀取原頁面（HTTP 200）；搜尋摘要不計入事實。

| # | 模型 | 來源網址（已讀） | 授權 | 檔案大小（MB 為 HF 顯示值） | 語言（中文與中英夾雜） | 可落地路徑 | 狀態 |
|---|---|---|---|---|---|---|---|
| A | Whisper base（q8，**現行**） | https://huggingface.co/onnx-community/whisper-base/tree/main/onnx | Apache-2.0（頁面標示） | encoder_quantized 23.2；decoder_merged_quantized 53.7 | 多語（Whisper 系列）；中文品質未在本次量測 | transformers.js，WebGPU／WASM（已接） | 已讀 |
| B | Whisper small（量化） | https://huggingface.co/onnx-community/whisper-small（頁面無授權標籤）；檔案列表 https://huggingface.co/onnx-community/whisper-small/tree/main/onnx | **未查證**（頁面未顯示授權標籤） | encoder_quantized 92.3；decoder_merged_quantized 157（合計約 249） | 多語；中文未量 | transformers.js 同 A，只換 model id＋檔案；WebGPU 與 WASM | 已讀 |
| C | Whisper large-v3-turbo（onnx-community，q4f16） | https://huggingface.co/onnx-community/whisper-large-v3-turbo（頁面無授權標籤）；檔案列表 …/tree/main/onnx | **未查證**（onnx 轉檔頁未標；原始模型 openai/whisper-large-v3-turbo 標 MIT，已讀） | encoder_model_q4f16 370；decoder_model_merged_q4f16 194（合計約 564）；另有 fp16 encoder 1.27 GB、q4 encoder 425 + decoder 334 | 語言清單**未查證**（頁面未列） | transformers.js `pipeline('automatic-speech-recognition', …)`，頁面只給無 device／dtype 的範例；WebGPU 相容**未查證**（搜尋只找到相關 Space 的 demo，未驗證） | 已讀（頁面）；執行未驗證 |
| D | SenseVoiceSmall（FunAudioLLM，原版） | https://huggingface.co/FunAudioLLM/SenseVoiceSmall | 標籤 `model-license`，即 FunASR Model Open Source License v1.1（**非 Apache／非 OSI 開源**，頁面未貼全文） | 參數量**頁面未標** | 中文（普通話）、粵語、英文、日文、韓文（頁面 What's New 寫五語；頁首寫 6 languages，矛盾；未量） | 原版是 PyTorch（無瀏覽器路徑）；ONNX 見 E；**頁面無瀏覽器／WASM 字樣** | 已讀 |
| E | SenseVoiceSmall ONNX（OpenVoiceOS 轉檔） | https://huggingface.co/OpenVoiceOS/sensevoice-small-onnx（tree：https://huggingface.co/OpenVoiceOS/sensevoice-small-onnx/tree/main） | 標籤 `funasr-model-license`；卡片寫「weights are not Apache-2.0 and not an OSI-approved open-source license」；卡片內容提到原作者可隨時修訂條款、以及貶損條款 | model.onnx 4.59 ＋ model.onnx_data 936（fp32，合計約 941）；model_int8.onnx 241 | 同 D（五語） | 需要 onnx 執行環境；瀏覽器路徑見 F | 已讀 |
| F | sherpa-onnx（執行框架，非模型） | https://github.com/k2-fsa/sherpa-onnx | Apache-2.0（**未在本次讀取中確認授權原文**，標未查證） | 框架大小**未查證** | 框架本身不限語言 | README 寫「It also supports WebAssembly」，列 NodeJS、WebAssembly；有 SenseVoice 與 Paraformer 的 WASM demo（頁面摘要，**表格細節只來自自動摘要，未逐字核對**）；Electron 官方支援**未查證**（第三方專案宣稱有用） | 已讀（部分） |
| G | paraformer-zh（sherpa-onnx 版，sherpa-onnx-paraformer-zh-2024-03-09） | 經 F 頁面摘要提及；**未直接讀模型頁** | **未查證** | **未查證** | 中文為主（名稱定義） | 經 sherpa-onnx WASM（頁面有 demo 提及） | 未查證（只憑摘要） |
| H | Systran faster-whisper-large-v3（CTranslate2） | https://huggingface.co/Systran/faster-whisper-large-v3 | MIT（已讀） | model.bin **未查到**（頁面未顯示） | 多語（未在頁面列出） | CTranslate2 格式，**瀏覽器不能直接用**；桌面版原生需另裝套件（**不在本機**） | 已讀（部分）；不建議作瀏覽器候選 |
| I | openai/whisper-large-v3-turbo（原始權重） | https://huggingface.co/openai/whisper-large-v3-turbo | MIT（已讀） | 參數 809M（頁面）；權重檔大小未取 | 多語（未在本次頁面列出） | 需先轉檔（即 C）；本身不能直接在瀏覽器跑 | 已讀（部分） |

### 關於速度與準確數字
- SenseVoice 的官方頁面宣稱「70 ms 處理 10 秒音訊，比 Whisper-Large 快 15 倍」，但**未指定資料集與硬體**。這是廠商說法，本報告**不採用、不當數字**。
- Whisper 系列在本機的實時倍率、字錯誤率：**未量**。
- 本機目前 Whisper base 的 WebGPU 編碼器是否比 WASM 快：**未量**（`DESIGN.native-all-models.md:415` 也寫未量）。

### 已排除的候選
- `Systran/faster-whisper-base`（本機快取）：格式不符合瀏覽器路徑，只作為原生對照時再考慮（需另裝 faster-whisper，本機沒有）。
- 英文專用模型（如 distil-whisper）：使用者需要中文，不列入。

---

## 三、量測計畫（只寫計畫，本次未執行）

### 1. 測試片段（需領導確認）
- 資料夾內最短的 6 支 mp4 長度只有 35.7 至 42.8 秒（`3-4` 37.2 s、`3-5` 37.7 s、`3-2` 37.7 s、`3-3` 38.0 s、`3-6` 42.8 s、`4-2` 35.7 s），**達不到 2 至 3 分鐘**。
- 自行決定：改選 3 支長度 ≥ 3 分鐘的影片（需先用 ffprobe 量長度，只讀 header，不解碼），各從中段截 2 至 3 分鐘，共約 6 至 9 分鐘。若使用者要「最短的」，則改用 3 支最短片段合併成約 2 分鐘，並在報告標註。
- 截取指令範例（**未執行**）：`ffmpeg -ss <起點> -t 150 -i <影片> -vn -ac 1 -ar 16000 <輸出.wav>`，輸出放 `ai-temp\asr-bench\`。

### 2. 參考答案（ground truth）
- 影片畫面燒錄的字幕是最可靠的對照。抽影格：`ffmpeg -ss <秒> -i <影片> -frames:v 1 <out.png>`，每 5 秒抽 1 張；人工讀圖轉成文字，**只核對少量句子**（每支影片約 30 句），不做全文。
- 現有逐字稿（`transcripts\*.jsonl`）**不能**當參考答案，只能當對照基準（它本身有錯）。

### 3. 指標
| 指標 | 定義 | 量法 |
|---|---|---|
| 字錯誤率（中文） | 替換＋刪除＋插入字數 ÷ 參考字數 | 對照 ~30 句 |
| 詞錯誤率（英文） | 同上，以英文詞計 | 對照 ~30 句 |
| 實時倍率 RTF | 處理秒數 ÷ 音訊秒數 | 計時包住「模型載入後」的辨識段；首次載入另記 |
| 記憶體 | 峰值工作集（Electron 行程，Task Manager 或 `Get-Process` 讀 `PeakWorkingSet64`） | 每個候選跑完讀一次 |
| 首次下載大小 | HF 檔案大小加總 | 見第 4 節 |

### 4. 每個候選的步驟與檔案

| 候選 | 需下載（HF 顯示大小） | 步驟 |
|---|---|---|
| A Whisper base（基準） | 已在快取（約 77 MB，本機瀏覽器快取是否有該模型未查證） | 原樣跑 |
| B Whisper small（量化） | encoder_model_quantized.onnx 92.3 MB；decoder_model_merged_quantized.onnx 157 MB；合計約 249 MB；另需 config／tokenizer 小檔（未查到大小） | 同一腳本換 model id，先 WebGPU，失敗才 WASM，記錄 device |
| C Whisper large-v3-turbo（q4f16） | encoder_model_q4f16.onnx 370 MB；decoder_model_merged_q4f16.onnx 194 MB；合計約 564 MB；另需小檔（未查到大小） | 先做 WebGPU 單一緩衝上限檢查（maxBufferSize 256 MB），若載入失敗記錄錯誤後改 WASM；WASM 下跑 |
| D／E SenseVoice（sherpa-onnx WASM） | 需先確認 sherpa-onnx WASM 套件與模型檔（未查到 WASM 套件大小）；ONNX int8 241 MB（E 的 mirror，**授權要使用者裁定才下載**） | 先讀 sherpa-onnx WASM 範例，建一個最小 session 驗證，再跑同一批片段 |
| G paraformer-zh | **未查證大小與檔案** | 只有在 F 的頁面確認檔案後才列入 |

- 每個候選的 `.onnx` 下載前必須校驗 sha256，並記入 `ai-temp\asr-bench\MANIFEST.tsv`。
- 結果寫入 `ai-temp\asr-bench\summary.tsv`（一列一個候選），附 log 完整路徑（依 HARNESS 規定）。

---

## 四、需要下載的檔案清單（交給領導，由使用者決定；本次未下載）

| 優先序 | 檔案 | 來源 | 大小（HF 顯示） | 授權 | 備註 |
|---|---|---|---|---|---|
| 1 | Whisper small 量化：encoder_model_quantized.onnx、decoder_model_merged_quantized.onnx、config.json、tokenizer.json、preprocessor_config.json 等 | onnx-community/whisper-small | 92.3 MB ＋ 157 MB（小檔未查） | **未查證** | 授權要先確認 |
| 2 | Whisper large-v3-turbo q4f16：encoder_model_q4f16.onnx、decoder_model_merged_q4f16.onnx ＋小檔 | onnx-community/whisper-large-v3-turbo | 370 MB ＋ 194 MB | **未查證**（原始權重 MIT） | 先確認 WebGPU 緩衝限制 |
| 3 | SenseVoiceSmall ONNX int8：model_int8.onnx ＋ tokens 與 vocab 小檔（OpenVoiceOS mirror） | OpenVoiceOS/sensevoice-small-onnx | 241 MB ＋ 約 0.7 MB 小檔 | **受限**（FunASR Model License v1.1，非 Apache） | **需使用者明確同意才能下載與使用** |
| 4 | sherpa-onnx WASM 執行套件 | k2-fsa/sherpa-onnx | **未查證** | Apache-2.0（**未查證原文**） | 大小與取得方式未查 |

不建議下載：Systran faster-whisper-large-v3（CTranslate2，瀏覽器不能用，本機也沒有執行環境）。

---

## 五、未查證與缺口（誠實記錄）
- 現有逐字稿的寫入腳本：repo 內找不到，來源未查證。
- Whisper small 與 large-v3-turbo（onnx-community）的授權標籤：頁面未顯示，未查證。
- large-v3-turbo 中文能力與 WebGPU 相容：未查證、未量。
- sherpa-onnx 的 WASM 套件大小與 Electron 支援：未查證（只讀到 README 摘要）。
- paraformer-zh 檔案與授權：未查證（只憑摘要）。
- 本機 GPU 顯示記憶體：2 GB 數字可能溢位，未確定。
- 所有候選的準確率與速度：**未量**。
- `docs/DESIGN.native-all-models.md` 的 Whisper 編碼器原生包裝是否已實作：未查證（本次只讀設計文件）。
- 以上未查證項目不用於「更快、更準」的主張，直到量測完成。

## 六、對使用者問題的直接回答
- 目前用的是 Whisper base（q8，WebGPU 優先）。
- 桌面版內已有可接的更大候選：Whisper small（量化，約 249 MB）與 Whisper large-v3-turbo（q4f16，約 564 MB）。兩者都是同一條 transformers.js 路徑，改模型 ID 即可測。
- 中文夾雜的候選有 SenseVoiceSmall（授權受限），但瀏覽器路徑只有 sherpa-onnx 的 WASM 途徑，尚未驗證。
- 「更快」沒有依據：目前沒有任何實測數字。最可能更快的是 Whisper small 量化版，但需量測。
- 「更準」也沒有依據：需要用 3 支約 2 至 3 分鐘片段與燒錄字幕對照才能比。

## 七、需要領導決定的事（使用者決定）
1. 測試片段：最短 6 支只有約 36 至 43 秒，是否改為 ≥ 3 分鐘的 3 支（本報告的自行決定）。
2. 是否下載 B、C 兩個 Whisper 候選（約 249 MB 與 564 MB）。
3. 是否同意下載與使用 SenseVoice（受限授權，需使用者明確同意）。

## 八、補充：多媒體語音辨識加「模型選擇」（使用者 2026-12-06：「有的話就幫我把多媒體的辨識語音的configure多一個選model的，但預設值還是whisper」）

本節仍是唯讀調查；預設值維持 Whisper base，不改任何程式。

### 8.1 現有設定畫面（只有一處）
- 設定畫面在 AI 助理設定的「進階」窗格（`renderer/src/floating-assistant.js`）：
  - 運算裝置下拉「離線模型與 Whisper 用什麼算」：`src/floating-assistant.js:127384-127394`（寫入 `offlineDevicePreference`，並同步 `whisperDevicePreference`）。
  - Whisper 編碼器 WebGPU 勾選（實驗，預設關）：`src/floating-assistant.js:127526-127538`（寫入 `whisperGpu`）。
  - 狀態文字 `#ai-whisper-device-status`：`src/floating-assistant.js:142944-142947`；HTML 在 `:172754`。
  - CPU 核心上限 `#ai-whisper-threads`：HTML `:172755-172756`，讀寫 `whisperWasmThreads`（`:115000` 附近與 `:116483` 附近的正規化）。
  - 快取大小與清除 `#ai-whisper-cache-size`、`#ai-whisper-cache-refresh`、`#ai-whisper-cache-clear`：HTML `:172759-172761`，大小顯示讀取 `:133195`。
  - 「影音處理子Agent（transcribe_media／extract_audio）」標題：`:172747`。
- **index.html：沒有語音辨識的設定（`grep -c whisper` 為 0）。** 所以只有 floating-assistant 內部面板這一份 UI，不需要兩邊同步。
- **多媒體領域的 Configure ⚙ 按鈕：未查證。** 本次沒有在 `renderer/src/media/`、`renderer/src/video/` 找到語音辨識的 Configure 彈窗；語音設定目前全部在 AI 助理設定的進階窗格。
- `/edit-video` 的設定：沒有獨立的語音設定，直接共用上面的全域設定。

### 8.2 現有設定鍵、預設值、存放與讀取點
| 鍵 | 預設 | 正規化（讀入時） | 讀取點 |
|---|---|---|---|
| `whisperDevicePreference` | `'auto'`（`:115005`） | `:116473`：只接受 `'cpu'`，其餘為 `'auto'` | `renderer/src/video/video_host.js:48`；`src/floating-assistant.js:76104`、`:110919`、`:134750`、`:166233`、`:166606`、`:166230`（即時語音） |
| `offlineDevicePreference` | `'gpu'`（`:115007`） | `:116474`：若舊設定只有 Whisper 偏好，沿用 | `:142946`、`:161692`（視覺模型共用） |
| `offlineMaxCpuCores` | `0`（`:115008`） | `:116475` 附近 | `:161692` |
| `whisperWasmThreads` | `WHISPER_WASM_THREADS`（＝4，`:79912`） | 1 至 16（`:116469` 附近） | `:115000` |
| `whisperGpu` | `'off'`（`:116428`） | 只接受 `'on'` | `:127529`、`whisper_attach.js`（編碼器換 GPU 版） |
| 模型 ID 與 dtype | **寫死**：`WHISPER_MODEL_ID = 'onnx-community/whisper-base'`（`:79906`），`WHISPER_DTYPE = 'q8'`（`:79907`） | 無（不是設定） | `src/floating-assistant.js` 內 transcribe_media 與 `/edit-video` 共用的載入函式（定義位置未查證，見 8.5） |

- 存放：`localStorage`，鍵名 `this.ADVANCED_SETTINGS_KEY`（`:116669` 讀、`:116679` 寫，JSON）。**沒有**工作目錄設定檔。
- 讀取時會經過 `_normalizeAdvancedSettings`（`:116425-116476` 附近），缺的鍵會被補預設值，所以舊使用者沒有新鍵也不會壞。
- 切換裝置時會清掉已載入的辨識器：`src/floating-assistant.js:127390-127394`（`this._whisperTranscriber = null`）。模型 ID 變了也要同樣清掉。

### 8.3 模型登錄表與下載管理
- 登錄表有兩份：`renderer/src/vlm/vlm_core.js:78`（`id:'whisper-base'`，`task:'asr'`，`managedOnly:true`，`verified:true`）與 `src/floating-assistant.js:18406`（同一條，內嵌在 vlm 清單）。**哪一份是實際來源未查證**；要改就兩份都改，或先確認其中一份是否由另一份產生。
- 下載與管理走的是現有通道：
  - 載入：transformers.js 的 `pipeline('automatic-speech-recognition', …)`，快取在瀏覽器 Cache（`env.useBrowserCache`）。
  - 清除與大小：`#ai-whisper-cache-*`（8.1 所列）。
  - 退路（HuggingFace 抓不到時）：`WHISPER_MODEL_BACKUP_FILES` 與 `whisperModelBackupBase`（`:79929`、`:82487`），指向自家 repo 的 `whisper-model-backup/whisper-base-q8/`。**這份退路只對 whisper-base 有效**；換模型後要嘛沒有退路，要嘛另建備份。
  - 切換模型時：`:162205` 有 `if (id === 'whisper-base')` 會清辨識器，要改成依 id 通用清除。
- 雙路徑版本：WebGPU 用 transformers.js 4.2.0，CPU WASM 用 3.7.5（`:82446-82490`，註解記錄了 2026-09-11 實測的兩條路徑差異）。**新模型必須重新實測兩條路徑，不能假設通用。**

### 8.4 同一個選擇要管的三個入口
1. **`transcribe_media` 工具**：`src/floating-assistant.js:120304`（`registerOptional`）、`:120362`（語言固定 zh，不做自動偵測）；工具說明字串在 `:1754-1796`（寫死「Whisper base」與「約77MB」，換模型要同步改）；`:22009` 的流程登錄。
2. **`/edit-video` 逐字稿**：`renderer/src/video/video_host.js:38-58`（呼叫 `_getWhisperTranscriber` 與 `_runWhisperWindowed`，與工具共用同一個函式）。
3. **即時語音輸入（麥克風）**：`src/floating-assistant.js:166230-166235`（`_liveVoiceTranscribe`），同樣讀裝置偏好；是否也跟著換模型，需要使用者決定（見 8.6）。

另外，「影片轉報告」功能（分支 `claude/video-report-51f7bc`，唯讀查看）：
- `renderer/src/media/video_report_core.js:59-85`（`assignSegments`、`transcriptLines`、`buildPlan`）只吃 `{start,end,text}` 段落，**本身不選模型**；它的段落來源是前面的轉錄，接到哪條轉錄路徑未查證（該分支的 `video_report_fap_core.js`、`video_report_batch_core.js` 內沒找到直接呼叫 transcribe 的字樣）。
- `renderer/src/media/transcode_fallback_core.js:87` 的 `decodeForWhisper` 只負責解碼成 16 kHz 單聲道；與模型無關，不需改。
- 結論：只要三個入口都讀同一個設定鍵，影片轉報告會自動跟著變；但它接到哪個函式要在合併前核對。

### 8.5 未查證的關鍵位置（施工前要先補）
- `_getWhisperTranscriber`、`_runWhisperWindowed` 在 `renderer/src` 內只找到呼叫點（`video_host.js:53-54`），**定義未找到**（可能是以 `M._xxx = function` 的指派形式寫在其他檔案）。施工前要先定位，因為它們決定實際用哪個 `WHISPER_MODEL_ID`。
- `whisper_enc.js` 的 GPU 編碼器是**寫死 whisper-base 的形狀**（6 層、d=512、輸出 `[1,1500,512]`，見 `renderer/src/gpu/whisper_enc.js:2-6`、`whisper_attach.js:21`）。換成 small、large-v3-turbo 時，`whisperGpu` 開關必須自動停用，否則會算錯。

### 8.6 施工清單（只列，本次不做）
| 步驟 | 檔案與位置 | 內容 |
|---|---|---|
| 1 | `renderer/src/vlm/vlm_core.js:78` ＋ `src/floating-assistant.js:18406` | 登錄表每個模型一筆：`id`、`repo`、`dtype`、大小（編碼器＋解碼器）、`license`、`languages`、`webgpuVerified:false`、`backup:null`。**`whisper-base` 保留，預設值不變。** |
| 2 | `src/floating-assistant.js:79906-79907` | `WHISPER_MODEL_ID`、`WHISPER_DTYPE` 改為由設定查出（預設 `whisper-base`）；常數保留作為預設。 |
| 3 | `src/floating-assistant.js:115001-115008`（預設值） | 新增 `speechModel: 'whisper-base'`。 |
| 4 | `src/floating-assistant.js:116425-116476`（正規化） | `speechModel`：不在登錄表內一律回 `'whisper-base'`，這就是舊使用者的退路。 |
| 5 | `src/floating-assistant.js:127384-127394` 附近（進階窗格） | 新增一個下拉「語音辨識模型」，選項來自登錄表，附大小與授權一行；變更時清辨識器（同 127390-127394）。 |
| 6 | `src/floating-assistant.js:172747-172761` | 快取大小與清除改為依目前模型計算；舊的 `ai-whisper-cache-*` 沿用。 |
| 7 | `src/floating-assistant.js:162205` | 清辨識器的判斷由 `=== 'whisper-base'` 改為「是否為目前設定的模型」。 |
| 8 | `src/floating-assistant.js:1754-1796`、`:120304`、`:120362` | `transcribe_media` 說明與參數說明改為「依設定，預設 Whisper base」；若要讓模型可由參數指定，另加一個可選參數（預設不傳即用設定值）。 |
| 9 | `renderer/src/video/video_host.js:38-58` | 讀同一個設定鍵，不另存。 |
| 10 | `src/floating-assistant.js:127526-127538`、`renderer/src/gpu/whisper_attach.js` | `whisperGpu` 只在 whisper-base 時可用，其他模型時停用並顯示原因。 |
| 11 | `src/floating-assistant.js:166230-166235`（即時語音） | 施工時決定：跟著換，或固定 whisper-base（需使用者決定）。 |
| 12 | `renderer/src/gpu/gpu_preload_test.js:147-148`（UI 字串斷言） | 若改了窗格字串要同步更新測試。 |
| 13 | `renderer/index.html` | **無需改**（沒有語音設定）。 |
| 14 | 下載 | 沿用現有 transformers.js 快取與 `#ai-whisper-cache-*`；選了新模型才下載，不在設定時自動下載。備份退路只保留給 whisper-base。 |

### 8.7 資料形狀（建議）
```
advancedSettings.speechModel: 'whisper-base' | 'whisper-small' | 'whisper-large-v3-turbo' | ...  // 預設 'whisper-base'
registry[id] = { id, label, repo, dtype, bytes: {encoder, decoder}, license, languages, webgpuVerified: false, cpuVerified: false, gpuEncoderSupported: id === 'whisper-base', backup: id === 'whisper-base' ? WHISPER_MODEL_BACKUP_FILES : null }
```
- 舊使用者沒有 `speechModel` → 正規化為 `'whisper-base'`，行為與現在完全相同。
- 段落格式 `{start,end,text}` 不變，下游（報告、字幕、逐字稿編輯器）不用改。
- 新模型的 `verified*` 要等 8.8 的量測通過才能設為 true；未通過不得出現在預設或推薦位置。

### 8.8 施工前的量測（新模型上線前必做）
- 與第一段量測計畫相同：字錯誤率、RTF、記憶體，WebGPU 與 WASM 兩條路徑各跑一次。
- 先驗 `maxBufferSize`（本機 256 MB）：large-v3-turbo 的 encoder 約 370 MB，可能無法在 WebGPU 載入，要先確認。

### 8.9 未查證與待決定
- `_getWhisperTranscriber` 定義位置（8.5）。
- 登錄表兩份中哪份為準（8.3）。
- 即時語音是否跟著換模型（8.6 第 11 項，需使用者決定）。
- 影片轉報告在合併前接哪條轉錄路徑（8.4）。
- 「多媒體 Configure ⚙」是否存在：未查證，已確認目前沒有獨立的語音設定彈窗。

## 九、升級路徑：現有 faster-whisper（影片轉報告）與遠端主機情境

### 9.1 現有路徑的實際樣貌（修正前一版的說法）
- 影片轉報告的轉錄不是瀏覽器 transformers.js，而是 Python faster-whisper。檔案：**`desktop-app/scripts/video-report/transcribe.py`**（在分支 `claude/video-report-51f7bc`，唯讀，`git show` 讀取；工作目錄的 main／desktop-app 分支沒有這個檔）。
- 參數（逐行證據）：`WhisperModel(model_name, device="cpu", compute_type="int8")`；`model.transcribe(src, language=language, beam_size=5, vad_filter=True)`；預設模型 `base`、語言 `zh`；輸出 `{"language","durationSec","segments":[{start,end,text}]}`。
- 模型名稱是字串（`base`），faster-whisper 會從 Hugging Face 下載 `Systran/faster-whisper-<名稱>`，存在 HF 快取。所以換模型只要換參數，不用改程式。
- 關聯 `pipeline.js`（同分支）：ffprobe 長度 → ffmpeg 場景變化 → faster-whisper 逐字稿 → 關鍵影格 → `build_report.py`。
- **注意**：`transcripts\*.jsonl` 的格式（`{"start","end","text"}`）與這支腳本的 `segments` 欄位相同，但 `.done`／`.offset`／`durations.json` 這些分段檔在腳本中找不到。**寫入 transcripts 的程式仍未找到**；此腳本是高度可能的來源，未證明。

### 9.2 本機 Python 與 faster-whisper／ctranslate2（唯讀查看，未安裝）
| 項目 | 結果 | 證據 |
|---|---|---|
| 系統 Python | 3.13（`C:\Users\sunneo\AppData\Local\Programs\Python\Python313`）與 3.10（`C:\Python310`），py launcher 預設 3.13 | `py -0p` |
| faster-whisper | **3.10 有：1.2.1**（沒有 3.13 的安裝）；位置 `C:\Users\sunneo\AppData\Roaming\Python\Python310\site-packages` | `python -m pip show faster-whisper` |
| ctranslate2 | **4.8.3**（3.10） | 同上 |
| ctranslate2 CPU 計算型別 | `float32, int16, int8, int8_float32` | `get_supported_compute_types('cpu')` |
| ctranslate2 CUDA | **偵測到 0 個 CUDA 裝置**，無法列出 CUDA 型別 | `get_cuda_device_count()` 回 0 |
| cuBLAS／cuDNN（系統層） | 在 `site-packages` 與 `System32` 中未找到 nvidia／cudnn／cublas 套件或 DLL（以檔名篩選） | 檔案列表（未全盤搜尋） |
| 顯示卡與驅動 | **NVIDIA GeForce GT 720，驅動 475.14，顯示記憶體 2048 MiB** | `nvidia-smi --query-gpu=name,driver_version,memory.total` |
| 前一版的 wmic 驅動號 | `30.0.14.7514` 是 Windows 驅動格式；NVIDIA 驅動版本以 `nvidia-smi` 為準（475.14） | 9.5 節 |

結論：faster-whisper 1.2.1 可以在這台用 CPU 跑（現在的 `int8` 設定）；**CUDA 目前不能用**（ctranslate2 偵測不到 GPU，且驅動 475 與 CUDA 12 的要求不符，見 9.4）。

### 9.3 本機快取的 Whisper 模型
- HF 快取（`C:\Users\sunneo\.cache\huggingface\hub\`）只有：
  - `models--Systran--faster-whisper-base`：`model.bin` 約 145 MB（HF 顯示；快取資料夾總計約 148 MB）。
  - `models--Qwen--Qwen3-0.6B`：非語音，略過。
- 沒有 small、medium、large-v3、turbo。
- `C:\Users\sunneo\.cache\` 下另有 `claude/`、`fa-ts/`、`tooling/`、`youtube-dl/`、`yt-dlp/`，未檢查內容是否含 Whisper（未查證）。

### 9.4 文件讀到的事實（web-fetch 讀取，HTTP 200）
- **faster-whisper**（github.com/SYSTRAN/faster-whisper）：需要 Python 3.9 以上；GPU 執行需要 NVIDIA 的 **cuBLAS for CUDA 12** 與 **cuDNN 9 for CUDA 12**；「The latest versions of ctranslate2 only support CUDA 12 and cuDNN 9」；CUDA 11 要降到 ctranslate2 3.24.0，CUDA 12 配 cuDNN 8 要降到 4.4.0。不需要 FFmpeg（用 PyAV）。大型 v2 的 VRAM：fp16 約 4525 MB，int8 約 2926 MB，batch 8 的 fp16 約 6090 MB（頁面表）。
- **CTranslate2**（github.com/OpenNMT/CTranslate2）：README 沒有 GPU 需求段；未找到 CUDA 版本、cuDNN 版本、最低 compute capability 的文字（**未查證**）。
- **openai/whisper**（README 表，近似值）：tiny 39M／~1 GB；base 74M／~1 GB；small 244M／~2 GB；medium 769M／~5 GB；large 1550M／~10 GB；turbo 809M／~6 GB（相對速度以 A100 量測的英文）。
- **NVIDIA CUDA 最低 compute capability**：CUDA 程式指南與 13.5 release notes 讀到的部分**沒有**寫 Kepler／sm_35 的最低支援；release notes 的摘要提到 CUDA 13.0 的 cuFFT、cuSPARSE 移除 Maxwell 以前的架構，但那是摘要、非逐字，**未查證**。CUDA 12.x 的 release notes 未讀。
- **GT 720 的 compute capability = 3.5**（NVIDIA legacy 頁面，逐字「GeForce GT 720」列於 3.5 列）。

### 9.5 驅動與 CUDA 的關係（未查證，需要實測或官方表）
- 本機驅動 475.14 通常只支援到 CUDA 11.x 的執行環境；ctranslate2 最新版需要 CUDA 12 與 cuDNN 9，所以**這台 GPU 路徑大概率不可用**。這一點是依版本推論，**未以官方相容表核對**，要在實機（或在遠端主機）用 `ctranslate2.get_cuda_device_count()` 驗證。
- GT 720 是 2 GB 顯示記憶體、compute 3.5；即使驅動與 CUDA 對得上，small 以上的 fp16 模型也很可能放不下（small ~2 GB、medium ~5 GB），**這台 GPU 不是升級路徑的主力**。

### 9.6 升級候選（現有 faster-whisper 路徑）與遠端情境
每個候選列：模型大小（HF model.bin，授權 MIT，已讀）、本機 CPU 可行性、遠端主機所需顯示記憶體（文件值）、相依。

| 候選 | model.bin（HF 顯示） | 本機 CPU int8（本機無 CUDA） | 遠端 GPU 需要顯示記憶體（文件） | 相依套件 |
|---|---|---|---|---|
| base（現況） | 145 MB | 可跑（現在就是這樣） | ~1 GB（openai 表） | faster-whisper 1.2.1、ctranslate2 4.8.3；GPU 另要 CUDA 12 cuBLAS、cuDNN 9 |
| small | 484 MB | 可跑（速度未量） | ~2 GB（openai 表）；本機 2 GB 剛好、餘裕不足 | 同上 |
| medium | 1.53 GB | 可跑但慢（未量） | ~5 GB（openai 表） | 同上 |
| large-v3 | 3.09 GB | 可跑但很慢，記憶體未量 | ~10 GB（openai 表）；faster-whisper int8 的 large-v2 量測約 2.9 GB 為另一組數字，不混用 | 同上 |
| large-v3-turbo（deepdml/faster-whisper-large-v3-turbo-ct2） | 1.62 GB | 可跑（未量） | ~6 GB（openai 表） | 同上；模型來源是第三方轉檔（deepdml），需確認其可信度 |

- 遠端主機情境：上表的「遠端 GPU 需要顯示記憶體」是讀到的文件值，不是實測。需要的主機條件：NVIDIA GPU（compute 高於 3.5）、驅動與 CUDA 12 相容、cuDNN 9、ctranslate2 的 CUDA 版（以 `get_cuda_device_count()` 驗證）。
- 「用 CUDA 把 faster-whisper 換成 float16」是最直接的速度升級；但速度倍率沒有本機實測，只有 faster-whisper README 的 RTX 3070 Ti 數字（未對照我們的音訊，不採用）。

### 9.7 量測計畫補充（只寫計畫，不執行）
- 在本機先量 CPU 的 base／small（int8），記錄 RTF、字錯誤率、峰值記憶體（對照第三節）。
- 遠端情境：另加一列「遠端 GPU」，每個模型記錄 `nvidia-smi` 的顯示記憶體峰值（不靠文件值）。**使用者 2026-12-06 決定：不強求 CUDA 支援；GPU 不支援時退回 CPU，或改用 WebGPU 即可。** 因此本機沒有 CUDA 不構成阻礙，CUDA 路徑列為選配，不是必要條件。
- **全專案規範（使用者 2026-12-06）：所有加速都必須有向下退路，全專案一致。** 退路鏈以 WebGPU 或 CUDA 為最前，依序退到 WASM／CPU；每一步失敗要記一行原因再往下退，不得讓功能直接壞掉。本候選清單的每一列都必須附退路（例如 faster-whisper：CUDA float16 → CPU int8；transformers.js：WebGPU → WASM）。
- 下載清單（使用者 2026-12-06 同意下載）：已下載 small（484 MB）、medium（1.53 GB）、large-v3（3.09 GB）、large-v3-turbo（1.62 GB，deepdml 轉檔）；都是 MIT。以 base 為對照先跑。
- **下載結果（2026-12-06）**：存於 `D:\Downloads\asr-models\`（專案外）。每個 `model.bin` 的位元組數與 sha256 都與 HF 的 LFS 雜湊（x-linked-etag）相符，清單在 `D:\Downloads\asr-models\MANIFEST.tsv`。SenseVoice、onnx-community 的 whisper-small／turbo 未下載（見 9.8 與第四節）。

### 9.8 未查證
- CTranslate2 的 CUDA 版本與 compute capability 最低要求（README 沒有）。
- CUDA 12.x 是否支援 Kepler sm_35（未找到官方文字，見 9.4）。
- 驅動 475 與 CUDA 12 的相容（未以官方表核對）。
- transcripts 的寫入程式（仍未找到；transcribe.py 高度可能但未證明）。
- 第三方轉檔 deepdml/…turbo-ct2 的可信度。

## 十、實測（2026-12-06 改為遠端量測）

使用者決定：之後都在遠端做，不用本機處理器（2026-12-06）。本機不再跑任何佔 CPU 的辨識。

### 10.1 本機已量到什麼
- 機器：Intel Core i5-2320（4 核）、16 GB、GeForce GT 720（驅動 475.14；`nvidia-smi` 顯示 CUDA Version 11.4，即本機驅動只到 CUDA 11.4，不支援 faster-whisper／ctranslate2 4.x 需要的 CUDA 12）。
- **沒有任何完成的辨識量測。** 本機 base（CPU int8）於 21:21:36 啟動，21:22:30 被停止（未跑完），沒有寫入 `results.json`。small、medium、large-v3、large-v3-turbo 本機都未量。
- 測資（已完成）：三段 150 秒音檔，來自有燒錄逐句字幕的影片（`2-20`、`1-4`、`1-3`）。之前抽查的 `2-12`、`2-14`、`2-15` 與 `4-1`、`3-1` 等沒有燒錄逐句字幕（只有標題或單字字卡），不能當參考。
- 參考答案（已完成）：人工讀圖（每 4 秒一格，燒錄字幕），101 句、1,219 個中文字、149 個英文詞。可能有讀錯，見套件 README。
- 評分腳本：以參考文字當假說自測，中文與英文錯誤率皆為 0（確認對齊與計數邏輯正確）。
- 本機環境檢查：faster-whisper 1.2.1、ctranslate2 4.8.3（Python 3.10）；`cuda_devices` = 0；CPU 計算型別 float32、int16、int8、int8_float32。

### 10.2 遠端要量什麼
套件：`E:\Temp\asr-bench-kit\`（不進 repo）。內容見該資料夾的 `README.md`。

| 項目 | 內容 |
|---|---|
| 候選 | base、small、medium、large-v3、large-v3-turbo（deepdml 的 ct2）；small 另做設定對照（zh/auto、vad 開/關、初始提示） |
| 設定 | 基準 `zh`、`vad=1`、`beam_size=5`；GPU 建議 `float16`，CPU 對照 `int8` |
| 指標 | 中文字錯誤率、英文詞錯誤率（中英分開；以 `cer_*_items_only` 與 `*_with_insertions` 兩種列出）、RTF、模型載入秒數、RAM 峰值（Windows）、GPU 顯示記憶體取樣峰值、GPU 型號與總顯示記憶體 |
| 檔案 | `out\results.json`（耗時與資源）、`out\score.json`（錯誤率）、`out\*.json`（逐段輸出） |

### 10.3 遠端預期差異（只寫有文件依據的）
- 顯示記憶體需求（openai/whisper README，近似值）：base ~1 GB、small ~2 GB、medium ~5 GB、large ~10 GB、turbo ~6 GB。
- 相對速度（openai/whisper README，英文語音在 A100 上量測）：base ~7x、small ~4x、medium ~2x、large ~1x、turbo ~8x。這是 A100 的相對值，不是我們的中文音訊。
- faster-whisper README：與 openai/whisper 相比，同準確率下「最多快 4 倍、記憶體較少」（文件宣稱，未對我們的測資驗證）。
- 準確率與實際速度：**未量**，等遠端結果。

### 10.4 本機已做、遠端要做
- 本機：參考答案、測資切出的音檔、套件、評分腳本自測（完成）。
- 遠端：環境檢查、下載模型、跑全部候選、算錯誤率、回傳 `results.json` 與 `score.json`（未做）。

WALLS: 本機量測已停止（沒有完成的結果）；參考答案與遠端套件已完成；所有速度與準確率都待遠端量測。缺口：CTranslate2 的 CUDA 最低需求與驅動相容表（未查證）、transcripts 寫入程式來源、`_getWhisperTranscriber` 定義位置、兩份登錄表的權威來源。
