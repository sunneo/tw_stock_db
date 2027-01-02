# 瀏覽器裡的 Linux（QEMU）與編譯好的 CUDA 程式

桌面版的 `/run-qemu-*`。程式照抄 Redmine AI Chat 外掛（以下稱「外掛」），這裡只寫接頭；功能與修正都先在外掛做，再同步過來。

## 狀態（2027-01-03，收尾）

系統檔、授權文件、對應原始碼都已公開，網址已填進 `qemu-assets-list.js`；外掛 `14bf32f11` 已同步。剩下的：

1. **發佈後的確認。** 在沒有 WebServices 原始碼的電腦上更新，從下載系統檔開始試一次。
2. **`gpgpu` 子模組**：工作目錄比紀錄的舊，見「子模組比紀錄的舊」。更新前不要重跑 `embed-code-ui.js`。
3. **還沒試過的環境**：見「還沒試過」。最先該試的是 Windows 加真的顯示卡，CPU 與 GPU 的分工門檻是估的，從沒量過。
4. **一次沒查出原因的中止**：OpenCL 整輪檢查有一次 WebGPU 執行超過 85 秒被中止，沒有輸出；之後連跑兩次都通過。再遇到時先留紀錄。

## CUDA 還不支援的

2027-01-03 補上了 mipmap、sRGB、texture view、driver API 的紋理、`sust.p`、`redux.sync`、`bar.red`、透過指標呼叫函式、16 位元的 `atomicCAS`。細節在外掛的 `docs/HANDOFF-qemu-gpu.md`。剩下的：

| 類別 | 缺的 | 現在的結果 |
|---|---|---|
| 裝置程式 | 只有機器碼、沒有 PTX 的執行檔（`-gencode …,code=sm_..`） | 不能用，編譯時要留 PTX |
| 紋理 | multisample、真正的 sparse array、壓縮格式（BC） | 不能用 |
| 紋理 | 各向異性過濾 | 可以用，但只取一個樣本 |
| kernel | `malloc`、遞迴 | 不能用 |
| 只能用 CPU 算 | `double`、裝置端 `printf`、會用到結果的 64 位元原子運算（只加、不用結果的可以用 GPU） | 可以用，比較慢 |
| CPU 這條路 | 多執行緒 | 只用一條執行緒 |

## 指令

| 指令 | 作用 |
|---|---|
| `/run-qemu-terminal-x86 [swap=4G\|off]` | Debian 12 終端機 |
| `/run-qemu-desktop` | 同上，有 XFCE 桌面 |
| `…-restore-from-hibernate` | 從休眠影像接著跑 |
| `/run-qemu-conf` | swap、系統變更放哪裡、開機掛載 |
| `/run-qemu-mount`、`/run-qemu-umount` | 把授權的資料夾掛進去 |

客體裡的 OpenCL、`import torch`／`cupy`／`numba` 一類的 CUDA Python 層、nvcc 編出來的程式，都由視窗的 WebGPU 算，沒有 WebGPU 就用 CPU（WebAssembly）。

## 結構

- `qemu-guest.js`（主行程）：在 `127.0.0.1:47921` 開本機伺服器，用獨立視窗載入。主視窗是 `file://`，沒有跨來源隔離，所以不能直接跑在裡面。
  - 埠要固定：虛擬磁碟、休眠影像、資料夾授權都跟著網址走。埠被占用時改用下一個，那時看不到原本的資料，視窗會提示。
  - 每次啟動用新的金鑰換 cookie，並檢查 Host；`/relay`（客體的 HTTP）只收自己頁面的請求，拒絕內網與本機位址，不走系統代理伺服器。
- `qemu-program.js`（產生的，不手改）：視窗的全部程式。主行程的 `.js` 才會自動打包並進熱更新清單，所以做成模組。
- `qemu-assets-list.js`（產生的）：系統檔的分片、大小、sha256、下載網址。
- `renderer/src/qemu/`：`ported/` 是照抄的，`host.js`、`page.html` 是這裡的接頭。
- `renderer/src/gpu/`：`clc_wgsl`、`wgsl_drv`、`ptx*`、`cuda_*`、`zstd`（和 `*_ported.test.js`）由同步腳本產生，不手改。子模組 js-gpgpu 沒有這幾個。
- `renderer/src/gpgpu-patches/`：`cl_icd`、`kir_host_hooks`、`cl_host_page` 是三方合併的結果，基準是子模組的 `c012f39`。

## 跟上外掛

```
node scripts/qemu-sync.js [外掛資料夾] [--work]   # 預設抄最後一次 commit；--work 抄工作目錄
node scripts/build-qemu-program.js                # --check 只檢查是不是最新
node scripts/qemu-guest.test.js
node build-assistant.js
```

- 目前抄的是外掛 commit `14bf32f11`（2027-01-03，未 push）。
- 外掛有人在改時不要用 `--work`：先確定 `node test/ai_chat_gpu_cuda.test.js` 在外掛那邊通過，或等它 commit。
- 外掛改了子模組裡也有的檔（上面三個補丁）時，同步腳本不會處理，要自己合併補丁。
- 外掛換了系統檔時，要重跑 `qemu-assets-build.js`（下一節）。

## 系統檔放哪裡

約 329 MB，不在 git，也不在安裝包。找的順序：環境變數 `FA_QEMU_ASSETS` → `<userData>/qemu/assets` → 隔壁的 WebServices 原始碼 → 下載。

放在 [wspi-wasm-assets](https://github.com/sunneo/wspi-wasm-assets) 的 `qemu/46b54af3ac20b490/`（跟 wine 同一個 repo，每版一個資料夾，每片 ≤20 MB），內容：

- 32 片系統檔。
- `README.md`：每個檔是什麼、授權、原始碼在哪裡。`licenses/`：授權全文，含 364 個 Debian 套件的版權文件與清單。
- `source/`：QEMU（含修改、建置腳本）、核心與 Alpine 各套件的原始碼；Debian 的 242 個原始碼套件（約 900 MB）只放清單、校驗碼與下載程式 `fetch.py`，檔案在 Debian 的永久封存站。
- 已知的不確定：`c2w-net-proxy.wasm` 裡記著「編譯時原始碼有改過」，是拿來時就這樣，改了什麼不知道；它是 Apache-2.0，README 已註明。

系統檔換版時：

1. `node scripts/qemu-assets-build.js <外掛>/assets/qemu <輸出資料夾> <新版資料夾的網址>`，切片並更新清單。
2. 比照舊版補 `README.md`、`licenses/`、`source/`。映像檔裡的版本從 `/var/lib/dpkg/status` 看；Alpine 的版本用程式內的建置日期對 aports 的 commit。
3. 解壓後掃描公司與內網字樣再上傳。Debian 的硬體廠商表（`hwdb`、`enterprise-numbers.txt`、`libfreeipmi`）本來就有公司名稱，是公開資料，用套件的校驗碼確認是原檔就好。
4. 重跑 `node build-assistant.js`，發佈。舊版資料夾要留著，還沒更新的電腦會用到。

終端機約要下載 158 MB，桌面另計；下載可續傳，每片核對 sha256。

## 子模組比紀錄的舊

`renderer/src/gpgpu` 的工作目錄停在 `c012f39`，repo 紀錄的是 `559d6b4`。在這個狀態跑 `scripts/embed-code-ui.js`，會把 `FA_HEAD_SRC`、`FA_LLMFULL_GPU_SRC`、`FA_QWEN_SRC`、`FA_MOSS_GPU_SRC`、`FA_MIDI_GPU_SRC` 換回舊版（少了 WebGL context 的修正）。這次只收了 `FA_KIR_SRC`，其他五段保留原樣。

子模組更新到 `559d6b4` 後，三個補丁的基準 sha256 可能不符，`gpgpu-patch.js` 會直接報錯；那時要重新合併。

## 測試

- `node scripts/qemu-guest.test.js`：下載、續傳、核對、伺服器、代抓規則。
- `node renderer/src/gpu/cuda_ported.test.js`、`zstd_ported.test.js`：PTX、檢查碼快取、zstd。
- `scripts/qemu-guest.e2e.js`：在 Electron 真的開機（檔頭有用法）。OpenCL 測試程式的建法，在外掛的 `tools/qemu/gpu`：`./build.sh OUT/libOpenCL.so.1 && gcc -O2 -w -o clt test.c OUT/libOpenCL.so.1 -lm -lpthread`；CUDA 的在 `tools/qemu/gpu/cuda`（要 nvcc）。

  ```
  xvfb-run -a node_modules/electron/dist/electron --no-sandbox scripts/qemu-guest.e2e.js --gpu=swiftshader --clt=clt --py=test_cuda.py --cudac=cutest,mix --mount --disk --hib
  ```

  沒有顯示卡的機器不要加 `enable-features=Vulkan`：`requestAdapter` 會卡住。

## 還沒試過

- 真的顯示卡（只用 SwiftShader 模擬）、Windows 與 macOS、安裝包、熱更新。
- 按「選資料夾」的視窗與重開後的重新授權（測試用的是瀏覽器私有儲存空間裡的資料夾）。
- 長時間使用、大量記憶體。

## 限制

- 只有桌面版；網頁版的指令會回答要用桌面版。
- 資料夾授權跟主視窗分開，要在 QEMU 視窗（`/run-qemu-conf` 的「開機掛載」）再加一次。
- 關窗時若系統變更放在記憶體，會先問；放虛擬磁碟則自動存好。
