# 交接：Glide 3（glide3x.dll）→ WebGL2

ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。
分支 `claude/wine-glide-webgl2-4328c5`（推 `github`），工作樹 `D:\Downloads\muse-wine-worker\.claude\worktrees\wine-glide-webgl2-4328c5`。
合併到 `desktop-app` 與發布由領導做。

## 使用者原話（2026-12-23）
- 「開一個session專門來讓glide  3dfx可以用  把它做齊  轉寫成webgl/webgl2」
- 「那glide3x.dll可以做齊嗎」「glide3x是我忘了列  但如果我們可以對他翻譯改寫成webgl2會更好」「跟directx一樣  我請leader開一個分支去全部做齊」
- 「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」
- 「支援度，availability第一，接著必須優化效率到playable，要趨近天花板速度」
- 「要有錄影 要有進步的報告，每次進步都要commit, push, deploy」
- 「我們整個wine的優化跟移植+d3d, opengl, dynarec的overall solution 我希望整個可以盡可能的是一個群體，也就是將來具備可移植性跟持續維護性」
- 「glide3x一共有多少呢?」（答：D2 用 35、第三方包裝器 45、本實作 92）
- 「那個顏色不太對  可能R,B對調了」（影片路徑，已修）

限制：不讀不提交 `desktop-app/builtin-secrets.json`；遊戲檔與影片不提交；不載入遊戲資料夾裡第三方 `glide3x.dll`；只停自己開的行程；不強制推送。

## 結構
- 客體：`wine-native/tools/glide3x-shim/`（薄：呼叫序列化成指令串，`int 0xfa` 敲門）。建置 `python build_glide3x_shim.py <暫存目錄>`，再 `python ../embed_one_shim.py <暫存目錄>/glide3x.dll`。
- 宿主：`gfx-idiom/glide_forward.js`（所有 Glide 語意；WebGL2）。旗標位址 `0x00f01198`。指令代號兩邊各一份，要同步。
- 量測：`gfx-idiom/gl-run/`（取樣器跑在專用 Worker；主執行緒不准 `Atomics.wait`）。`FA_GLIDE=0` 關、`FA_GLIDE_TRACE=1` 印指令、`FA_GLIDE_DUMP=<目錄>` 倒 LFB 原始位元組。
- 驗收：`examples/wine/glide_test.c`（`build_glide_test.py`），24 項像素比對全過。

## 現況（2026-12-23）
- 已完成：92 個匯出（涵蓋表 `docs/COVERAGE.glide3.md`）、端到端 24 項像素驗收（量測與產品路徑都過）、接進產品 Worker、Diablo II `-3dfx -w` 片頭影片畫面與顏色正確（對過從 `d2video.mpq` 切出的原片）、含聲音錄影。
- Diablo II 進標題前中止（讀 `sky\pal.dat`）：根因是排程器的假喚醒，見下節。
- 因此沒有遊戲內畫面與速度前後對照（軟體路徑不播片頭影片，沒有同場景可比）。

## 轉接層 DLL 從 vendor-assets 拿（2026-12-23）
- 使用者原話（領導轉達）：「編出來的版本希望可以盡vendor assets的branch」「讓實際runtime可以拿到」
- `wine-native/shim_remote.js`：Worker 啟動時抓 `vendor/wine-shims/manifest.json`（逾時 3 秒），只有遠端 `rev` 大於內嵌 `rev`、或內嵌沒有該檔時下載；驗大小與 SHA-256，放 Cache Storage；任何失敗退回內嵌。`WINE_SHIM_REMOTE=0` 關。
- `host_shims.js` 內嵌 base64 **保留**：離線第一次執行要能用。代價是包大小不減。
- 清單本身沒有簽章，信任等同 GitHub 的 HTTPS（和其他素材一樣）。
- 改轉接層的流程：`embed_one_shim.py`（內容變了版次自動加一）→ `tools/publish_shims.py <vendor-assets 工作樹>/vendor/wine-shims` → 提交、一般推送。版次相同但內容不同時腳本會停下。
- 轉接層與宿主端指令格式改得不相容時，要把該檔的 `abi` 加一（清單與 `shim_remote.js` 的 `HOST_ABI`）。
- `glide3x.dll` 已發到 `vendor-assets`（提交 7dde633）。
- 取 vendor-assets 用**獨立的暫存複本**；不要在共用版本庫做 `--filter` 抓取（會把 `github` 遠端改成部分抓取，影響原工作目錄）。

## 效能目標（之後要優化；2026-12-23 量測）
使用者原話：「片頭影片很頓  聲音也卡卡的」「這是後面效能要優化的目標」。
- D2 `-3dfx` 片頭（取樣器，gl-run）：畫面中位數 0.46 s 一幀（約 2 fps）、p90 0.98 s；聲音 112 s 中 82 s 靜音斷點。影片照模擬實際時間合成，頓的是模擬本身。
- 熱點：binkw32.dll 像素轉換（最近匯出名 `_YUV_blit_UYVY_mask`）約 39%，內部幾個大 JIT 區塊（+0x26420、+0x260ba、+0x257e0、+0x254b4）每次呼叫數毫秒；`_ExpandPlane` 約 4.5%。
- 量測時機器只有 4 核心，量效能前先確認沒有別的模擬在跑。

## 進標題前中止（`sky\pal.dat`）——根因與修法（2026-12-23）
- 根因不在 Glide：協作執行緒結束時，`m0_run.js` 不分對象替主執行緒合成 wake_up_reply；假回覆留在 wait 管線，下一個無關的等待立刻「成功」。Storm 非同步讀檔的完成事件就這樣被提早喚醒，讀到 0 位元組，D2Win 中止。宿主端完全沒有那次讀檔。
- 修法：`unix_host.js` 記住主執行緒正在等哪些 handle，只有其中有已結束執行緒的 thread handle 時才合成喚醒（`coop_wake.test.js`）。
- 查法：`SAMPLER_WATCH=<lo-hi> SAMPLER_EIPTRACE=N` 取失敗前的派送軌跡；`SAMPLER_CALLS` 追得到協作執行緒的呼叫。改過執行時程式要重跑 `tools/build_web_runtime.js <量測用 bundle>`，量測吃的是打包檔。

### 遊戲內結果與速度（2026-12-23，取樣器 gl-run，4 核心單獨跑）
- `-3dfx` 已走到主選單→建角→第一幕營地，畫面正確。影片（含聲音）不進版本庫。
- 視窗在 1024×768 桌面置中：800×600 畫面的點擊座標要加 (112,84)。無存檔，腳本要建角；主選單點擊偶爾不生效，多點一次。
- 軟體模式（不帶 `-3dfx`）不放片頭，腳本**不可**送 Esc（會在主選單直接離開遊戲）。

| fps（330 s 一輪，有聲、不存畫面） | Glide | 軟體 |
|---|---|---|
| 角色選擇畫面（90–120 s 窗） | 8.5–10.5 | 17–22 |
| 第一幕營地（270–320 s） | 約 2.5 | 約 3.0 |

- Glide 目前比軟體模式慢。每幀 `readPixels` 回讀約 22 ms（影格要交還客體 `StretchDIBits`）；選單上占比大，遊戲內一幀約 400 ms、主要是客體 CPU 模擬。
- 下一步效能：Glide 畫面直接上 OffscreenCanvas、不回讀；遊戲內看 JIT 熱點。

## D2 跑法（量測）
環境：`SAMPLER_APP_LAZY_MB=4 SAMPLER_APP_MAXFILE_MB=8 SAMPLER_APP_MAXTOTAL_MB=64 WINE_COOP_PTHREAD=1 WINE_COOP_SLEEP_YIELD=1 SAMPLER_ARGS='["-3dfx","-w"]'`；
素材 `D:\Downloads\muse-wine-worker\.wine-work\{assets,games/d2}`（唯讀）；執行環境成品用 `tools/build_web_runtime.js <輸出>` 自己建。
呼叫 `electron.exe <gl-run 絕對路徑> <worker.js> <assets> <exe> <秒> <json>`，`FA_GL_LOG`、`SAMPLER_FRAME_DIR` 指到暫存目錄。

## 陷阱
- 沒開 `WINE_COOP_SLEEP_YIELD=1`：D2 只生到第二條協作執行緒就空睡，不開視窗。
- `gl-run` 路徑要絕對：找不到時 Electron 會在使用者桌面彈錯誤框。
- Bash 的工作目錄會跳回工作樹根目錄，指令先 `cd` 絕對路徑。
- Python 改檔用 `newline=''`，否則整檔變 CRLF。
- D2Glide 影片：8888 鎖定但寫 24 位元（`BinkCopyToBuffer` 旗標 2＝R G B）；Bink 只寫有變化的區塊。
- D2 開窗色彩格式是 RGBA（2）。
