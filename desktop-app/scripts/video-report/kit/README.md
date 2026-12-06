# 影片報告：遠端執行套件

這個資料夾只包含跑「影片 → 逐字稿＋關鍵影格 → .pptx／.docx／.pdf」需要的檔案。把它整個複製到遠端主機即可，不需要整個桌面版程式碼。

每支影片會在輸出資料夾產生三個同名檔（pdf 由 pptx 經 LibreOffice 轉出，頁數＝投影片數）。

## 資料夾內容

```
README.md                              本說明
KIT-FILES.txt                          檔案清單與大小
run-batch.ps1                          批次啟動腳本（兩階段，可續跑）
scripts/video-report.js                命令列入口
scripts/video-report/doctor.js         --doctor 檢查
scripts/video-report/requirements.txt  Python 套件需求
renderer/video-report/pipeline.js      單支影片流程
renderer/video-report/transcribe.py    逐字稿（faster-whisper）
renderer/video-report/build_report.py  投影片／文件／pdf
renderer/video-report/video_report_core.js
renderer/src/media/video_report_batch_core.js
```

## 1. 需要安裝的東西

- **Node.js**（16 以上）
- **Python**（3.10 以上）
- **ffmpeg 與 ffprobe**（要在 PATH 上，或在 doctor 裡確認找得到）
- **LibreOffice**：Windows 預設路徑 `C:/Program Files/LibreOffice/program/soffice.exe`；Linux 用 `soffice`；不在 PATH 時用 `--soffice <路徑>` 指定
- **中文字體**：首選「微軟正黑體」；沒有時退到 PingFang TC（macOS）或 Noto Sans CJK TC（Linux）

## 2. 安裝 Python 套件

在套件資料夾裡執行：

```powershell
python -m pip install -r scripts/video-report/requirements.txt
```

## 3. 檢查環境（先跑這一步）

```powershell
node scripts/video-report.js --doctor
```

doctor 會列出每一項的狀態。缺的項目會附安裝指令，但**不會自動安裝**。CUDA 那一列寫「沒有」只代表目前會用 cpu，不是錯誤。

## 4. 模型下載

第一次轉錄時，faster-whisper 會自動下載模型。想先下載好（例如遠端機器沒有外網時要先在別處下載再搬過去）：

```powershell
python -c "from faster_whisper.utils import download_model; print(download_model('base'))"
```

模型名稱可以是 `tiny`、`base`、`small`、`medium`、`large-v3`。越大越準、越慢、越吃記憶體。

## 5. GPU 檢查

```powershell
python -c "import ctranslate2; print(ctranslate2.get_cuda_device_count())"
```

結果大於 0 才表示 CUDA 可用。`--device cuda` 失敗時會自動退回 cpu，並在輸出裡寫明原因（不會整批失敗）。

## 6. 跑批次

```powershell
powershell -ExecutionPolicy Bypass -File .\run-batch.ps1 -VideoDir "D:\影片" -Out "D:\輸出" -Model large-v3 -Device cuda
```

- 第一階段：`--only "2-*"`（只跑檔名以 2- 開頭的）
- 第二階段：`--skip "0-*,1-*,2-*"`（跑其餘的）
- 兩階段的記錄都寫進 `輸出資料夾\run-batch.log`
- 想先看會執行什麼、不實際跑：加 `-DryRun`
- 要改範圍：用 `-Only` 與 `-RestSkip` 參數

在 Linux 上用 PowerShell 7（`pwsh`）執行同一份腳本：

```bash
pwsh ./run-batch.ps1 -VideoDir "/data/videos" -Out "/data/out" -Model large-v3 -Device cuda
```

單一檔案或直接用命令列：

```powershell
node scripts/video-report.js "D:\影片\4-2 課程.mp4" --out "D:\輸出" --model base --device auto
```

## 7. 續跑與失敗

- 每支影片的三個輸出都在且大於 0 就會跳過；中斷後重新執行即可接著跑。
- `--force` 會把已存在的輸出重做。
- 一支影片失敗不影響其他影片；摘要會列出成功、失敗、跳過的清單。

## 8. 常見問題

- **doctor 說找不到 ffmpeg／ffprobe**：安裝後確認在 PATH 上（`ffmpeg -version`）。
- **doctor 說找不到中文字體**：投影片中文可能顯示異常。安裝微軟正黑體，或在 Linux 安裝 Noto Sans CJK TC（`apt install fonts-noto-cjk`）。
- **語言混雜（中英）**：預設 `--language auto` 會對每一段偵測語言。若一整支都是中文，可用 `--language zh` 強制指定；強制指定在英文段落上會出現亂碼，所以預設不強制。
- **沒有 GPU**：用 `--device cpu` 或 `auto`，速度會慢，但結果相同。
