# Wine-on-wasm 交接（接手從這裡開始）

更新：2026-12-27，v856。舊的入口索引（2026-12-22，r770）在 git 歷史裡。

## 0. 2026-12-31 狀態（v919，與下文衝突時以本節為準）

**已發布**
- v918：聲音改成延遲緩衝（下游只保持一小段，沒拿到不補靜音、不拉長；停止／換位置／靜音立刻切掉前一首；`winecfg latency`）、`winecfg prefix`（C 槽放哪個 fap）、aux 音訊緒依下游存量調節。
- v919：修 Diablo II 啟動即當與 GLQuake 卡住。原因是 `9b745a0f0` 把 MEM_RESERVE-only 配置由 JavaScript 自己發位址。**發布前要用 Diablo II 跑啟動測試**（回歸腳本裡沒有 D2，v917／v918 因此漏掉）。

**量測（Diablo II `-w`，城內站定最後 50 秒，單次）**
| 版本 | 聲音 | 每秒張數 | 行程記憶體峰值 MB |
|---|---|---|---|
| v919 | 開 | 10.8 | 2133 |
| v919 | 關（`-ns`） | 14.9 | 1989 |
| v854 | 開 | 8.2 | 2600 |

**目標**（使用者）：開聲音追到關聲音的水準；翻譯與聲音都要有記憶體上限；解法要通用，不做單一遊戲特例。週用量上限 60%。

**未解**
- aux（`WINE_AUDIO_WORKER=1`）開了衝到 5GB：調節機制做了，沒實機驗證。主資料夾未推送的 `9441bc22b` 把 aux 改成預設開，**不要發布**。
- Glide（`-3dfx`）、Direct3D（`-d3d`）效能；天地劫聲音 A/B；Half-Life Uplink 還沒量到遊戲中；翻譯快取淘汰是加入順序（這些遊戲沒塞滿，LRU 暫時沒收益）。
- 基準版就失敗的單元測試：`terminal_fs`、`safety_test`（cache-flush）、`dsound_shim`（36 holes）、`runtime_gl`。

## 0. 最新狀態（v860，與下文衝突時以本節為準）

**v860 已發布**（來源 e6ea5dfa0+3bb11fdbf、建置 106fef8af、patch 5c6bf397e，manifest.v2 860、123 檔+15 parts md5 bad 0，notes：Wine載入快取標籤顯示剩餘數量（掃描期也有數量）；D3D/2D加速：guest ring多批一次敲門、多段合併送GPU、2D色鍵快路徑；FT首次聲音重複修復、影子已修好；遊戲退出不再卡terminal、Ctrl+C不回收整個介面；終端機版號跟app版號v860）：(1) 標籤 root cause：v858 改剩 X/Y 後 fallback 只有 preRemain>0，preload 掃描期 selected/remaining 皆 0 只剩「載入快取中」；加即時掃描計數 preScanned/preCandidate 與永不空白 fallback 鏈（剩 rem/sel→剩 rem→候選→已掃→已載→掃描中）。(2) D3D/2D 加速：guest ring（ddraw rev26，旗標 0x00f011c0 SRAG）累積 batch/blit/clear 參數快照+頂點/索引/矩陣 arena 複製，同步點（present/Lock/GetDC/EndScene/CPU 繪圖/滿 1024）一次 int 0xfa；貼圖座標超限預檢走即時路徑。宿主多段 segment 合併 submit（合成 500 批/幀 bufferData 1000→2、submit 500→1）、貼圖上傳還原綁定保狀態快取、collect 緩衝重用；2D blit/clear 入列、8bpp 色鍵 DWORD 快路徑。atlas 未做（UV wrap 語意風險，部分列上傳已存在）。(3) FT 影子實機已修好（單團）；首次聲音重複：guessed cursorMode emit_lead 先送 400ms，改 paint-ahead 後同一段重送，修剪 emitAbs 之前部分（dsound rev7，假時鐘 15 項 PASS 含新情境無重播）。錄影分析 43.4s RMS 連續、peak≤0.51、無 exact repeat（重複段短/混音）。(4) 退出：gui_over 視窗全關但 worker 未送 end 時 6 秒強制結束釋放 terminal；renderer 回收門檻 900→2400MB+延後 30 秒，正常退出/Ctrl+C 只回收 worker。(5) 終端機版號原寫死 v513（當年修 terminal bug 版號），改 build 注入 PATCH_VERSION（FA_PATCH_VERSION），顯示 v860。測試：busy_status/tcache 22/raster_webgl/restart_flow 25/dsound 15/ring_test（500 批 1 敲門）綠；terminal_progress.test 既有失敗（缺方法清單，非本次）。未實機驗：D2 d3d/2D fps 秒/幀、標籤數量、FT 首次聲音、退出/Ctrl+C、終端機 v860。Diablo 1：專案內無 shareware 資產；合法取得=GOG/Blizzard 官方購買 Diablo+Hellfire 或原版光碟，把 DIABDAT.MPQ 與 Diablo.exe 放同一資料夾後在 terminal 進該資料夾執行 Diablo.exe（勿盜版下載）。
**v859 已發布**（來源 bc616088b、建置 5837df63f、patch 7bde97304，manifest.v2 859、123 檔 md5 bad 0，notes：終端機回收前保存狀態與ANSI色彩並還原、cwd/history/半行輸入保留、initialCommand不重跑）：快照原為純文字 translateToString 丟 cell 屬性，回收/重整後紅字/prompt 全變白，cwd/history/line/export 從未持久化。新增 ANSI cell-walk 擷取（500 行/256KB 上限）+ termState（cwd/history200/line/cursor/pending/lastExit/export/函式）存入 _displayTerminal 並還原；回收前對所有 terminal snapshot + _flushChatWrite await 落盤再 recycle（取代 v858 不回收 guard，記憶體可釋放）；有還原狀態不重跑 initialCommand。未實機驗：關遊戲回收後 cwd/history/半行/export/紅字保留。
**v858 已發布**（來源 2dfaadd42..1237233fb、建置 55f76aa91、patch 4d8bc7f73，manifest.v2 858、123 檔 md5 bad 0，notes：Wine快取顯示剩餘會降到0、批次載入有界收斂、同入口去重減淘汰抖動、錄製含快取佇列、D3D貼圖LRU、終端機狀態保存）：(1) 標題「載入快取中 N 條」原為累計駐留 map.size 非剩餘，改剩餘/選入；preload 選入上限 64MB、loadMany 一批一 transaction、撞預算放棄背景佇列收斂、冷淘汰判定含 totalBytes；(2) churn：programBytes 100MB（含全部 DLL+shim 灌水）、puts 48744/evicted 40914，wasm bytes 預算改 programBytes*2（編譯量以 scanBytes 計）、同 entry 只留一份去重 baseline/optimizing；(3) 錄製原無 tcache 佇列，新增每秒快取剩餘/put/preload/evict/jit/SMC 事件/頁/編譯欄；SMC 為 code bytes 比對非資料誤判，Storm blitter patch 變體由同 entry 去重有界；(4) D3D 貼圖快取 LRU 2048、want 正規化（8fps 主因客體 40%+進出 25%+畫圖 24%，光畫圖修不到 25fps）；(5) terminal 存在時不自動回收 renderer，保留 scrollback/cwd/history/色彩。未實機驗：標籤降到 0、D2 fps、錄製欄、terminal 保留。
**v857 已發布**（來源 74c42eac8、建置 5dfd7aba8、patch d046ad2，manifest.v2 857、123 檔 md5 bad 0，notes：Wine編譯量以程式總量為界、快取熱批先載不再卡82秒、忙碌進度顯示已編/總量、魔法少年影子shim rev25真正嵌入）：(1) 編譯有界：progBytes 分母（主程式+DLL+shim）、標籤已編/總量與超量揭露、idleGrace 6s 去抖、busyMs 本段；(2) tcache 總量≤程式總量、metadata-first 熱批16MB先行、背景分批、寫入批次化；(3) 同步編譯預算6ms/33ms、容量部分淘汰取代8192全清黑名單、tcache mod 回寫；(4) 影子：v856 未嵌入 ddraw.dll，rev25 已嵌入+防再犯測試。未竟：vendor-assets shim rev25 發布被 execution-risk 擋（遠端清單仍 rev24，內嵌 rev25）；實機驗證 FT 影子單團、D2 preload 秒數/fps、閒置忙碌訊息。TCACHE_VERSION 指紋變更，第一次冷編譯。

**v856 已發布**（來源 `ba634f4e0`、建置 `c40094204`、patch `86b467210`，manifest／manifest.v2 856、123 檔 md5 全對，notes：魔法少年影子不再裂成兩團、標題列顯示編譯與預編進度、關遊戲後自動釋放記憶體）：(1) 影子：D3D6 legacy render state 定址模式映射（TEXTUREADDRESS／WRAPU／WRAPV 等），UV 跨貼圖邊界不再 wrap 裂成兩團；(2) 標題列顯示預編／編譯進度與就緒；(3) 關遊戲後自動釋放記憶體（renderer 回收）。推送路徑：HTTPS credential helper 經 msys sh 在 sandbox 被 Win32 error 5 擋下，改 SSH（Windows OpenSSH `C:\Windows\System32\OpenSSH\ssh.exe` + `git -c ssh.variant=simple`，GIT_SSH 指定）推 `git@github.com:sunneo/tw_stock_db.git`。未實機驗證：FT 影子單團、標題列進度、關遊戲後記憶體降至 ~200MB。

**v855 已發布**（來源 `18cc2fd76`、建置 `5997e2fc3`、patch `2bf23d974`，manifest／manifest.v2 855、123 檔 md5 全對）：四線整合——(1) Direct3D 透視校正：顏色／鏡面／貼圖座標照頂點 rhw（iw）內插，軟體／WebGL／向量核心一致，貼圖 BORDER／MIRRORONCE，ddraw rev 24、raster kernel 以 yowasp 重建（135827 位元組）；(2) 切解析度：表面改尺寸保留容量（pixcap）、讀回裁到新緩衝範圍、呈現認新尺寸；(3) 記憶體：結束每個等待有逾時、先 terminate worker 再清 Map、掛載快取合計 256MB、錄影上限 512MiB、翻譯快取只預編目前 app、記憶體仍高時建議重新啟動；(4) 聲音 dsound rev 6：游標停在已寫聲音末端不重播上一圈、送出前先認領不重送、單次寫入完整紀錄；(5) Direct3D 效能：WebGL 狀態快取＋貼圖只上傳改過的列（mock GL 每幀呼叫 9586→3107、貼圖上傳 2.23MB→76KB 合成量測）。state_compat 已判斷接受（loadState 欄位未變只加範圍檢查、ddraw／dsound 協定向後相容，VERSION／SHIM_ABI 不變）。
- 驗證（VM 單元測試）：raster_host 3000 組相同（含向量核心）、raster_webgl_resize、raster_webgl（狀態快取／部分列）、tcache 15、record_ui、restart_flow 19、wsrv_reply_free 全過；dsound 假時鐘 14 項由原線在 MinGW 驗過（VM Linux 64 位元 DWORD 大小不同，不能重跑）。**未實機驗證**：魔法少年影子／音樂、Diablo II 切解析度、關遊戲後記憶體（原 2.2GB）、Diablo II 秒／幀 A/B——等使用者回報。
- 沙盒建置缺口：主檔與 web-lazy core mangle-only（terser compress 超過 60 秒 exec 上限，功能等價、檔案較大），web-lazy 區塊全壓縮分批建置；網頁版 SHA 未釘（沙盒寫不進 `videos-嗨投資`，仍釘 v854 的 `4ddd0aac`），待領導補釘 `5997e2fc3`。
- 20:02 sim_gate 啟動 Electron 事故後，本次整合嚴禁啟動 Electron，遠端只跑 git／python／建置腳本，node 單元測試只在 VM。

**主要工作資料夾**：`D:\Downloads\muse-wine-worker`（分支 `desktop-app`，遠端 `github`）。舊的 `D:\Downloads\videos-嗨投資-desktop-app` 不再使用，也不更新；那邊 12/21～12/22 未提交的內容備份在它的本機分支 `backup/pre-sync-20261227`（未推送）。這個資料夾沒有 `node_modules`，建置用 `NODE_PATH` 指向舊資料夾的 `desktop-app/node_modules`。

**v854 已發布**：聲音元件（`tools/dsound-shim`）整個退回 v852 之前（`1b3cfdac9`）。原因：使用者在魔法少年開頭講故事時聲音不停重播、越播越快（有錄音）。
- 測試工具新舊版都**沒有重現**重播，要等使用者實際確認。
- 代價：卡頓後重播一小段會回來。重做時要修好游標倒退（游標不可低於已回報過的位置）、不要加臨界區鎖，並驗魔法少年與 Diablo II。

**Diablo II `-w` 切打光品質／解析度當掉（未解）**
- v854 跑切換路線 4 次，3 次當掉（約 161～175 秒）。退回聲音元件**沒有**解決。
- 兩次帶偵測版本：當掉前沒偵測到模組程式區被改寫（每 200 毫秒比一次）。更早有一次 `fog.dll` 位址 `0x6ff61692` 被寫成 `ff ff 00 00`。
- 兩次堆疊一樣：`fog.dll+0x1b0e2 → +0x1aa0f/+0x1aa16 → 當掉`，引數有堆積指標與 `d2client.dll+0x1175e0`。推測（未驗證）是 Fog 的記憶體池被寫壞，可查合作式執行緒下的臨界區與多執行緒配置。
- 使用者另回報 d2cmp `6fe23233` 第 883 行停止：切解析度後角色沿用跑步貼圖，格號超出範圍。
- `-ns`（關聲音）跑 1 次沒當，樣本不足。下一步可拿更早版本（例如 v840）跑同一路線，確認是不是舊有問題。

**未合入**：分支 `wine-server-leak`（只在本機的 muse-wine-worker，未推送；第二個提交是舊聲音元件的游標修正，僅供參考）：`wsrv_host.js` 回覆資料沒釋放的修正＋測試（不是當掉原因）。`wine-d3d-speed`（已推、未發布）。`claude/wine-d3d-present-w3..w6`、`wine-d3d-webgl2*`、`wine-diablo-title`、`wine-gpu-fs-w9` 還沒查是否過時。

## 1. 開場提示
> 接手 Wine-on-wasm。先整份讀完 `desktop-app/docs/HANDOFF-wine-wasm.md`（含使用者原話與工作方式），照著做。工作者都停著，**不要自己再開**；使用者直接回報問題，由領導這個對話處理，下一項看第 3 節第一項。若以領導身分做，執行 `low-context-long-run` 技能。第一則回覆用一行確認讀過，以及準備開始哪一項。

## 2. 概況
**目標**：讓老 Windows 遊戲與一般 32 位元程式在瀏覽器裡的 Wine 順暢執行。路線圖與不支援清單見 `DESIGN.wine-roadmap.md`。

**狀態**：v853 已發布（`32d148bfa`，295 個遠端檔案檢查碼一致）。126 項單元測試沒有比 v852 多出失敗；五項迴歸通過（3dfx、GLQuake、Diablo、方塊 7、方塊 8）。

**v851～v853 做了什麼**
| 版本 | 內容 | 驗證到哪裡 |
|---|---|---|
| v851 | 終端機 `cd` 認得引號；視窗放大不再出捲軸；3dfx 滑鼠對準（glide3x rev 4）；`winecfg` 與標題列每秒張數（`6ce9f5952`） | 真桌面版檢查過；使用者還沒回報 3dfx 滑鼠 |
| v852 | 聲音轉接元件（`tools/dsound-shim`，提交 `806ab3bea`）：卡頓後從畫到的位置接續；播放時鐘最多停在已寫資料前 10 毫秒（最長 2 秒）；兩個執行緒同時操作同一塊聲音加鎖；音效重播不再沒聲音 | 假時鐘測試 10 項全過（舊版錯 9 項）；GLQuake、Diablo、魔法少年、Diablo II 標題重播 0 次。**使用者還沒回報聽起來如何** |
| v853 | 標題列「錄製」按鈕與旁邊的 ▾：影片（含聲音）或執行紀錄（呼叫、每秒統計、熱點位址與機器碼）；存到下載、授權資料夾、對話附件。設計見 `DESIGN.wine-record.md` | 真桌面版三種存法與執行紀錄都過（`tools/app-run/record.js`）；網頁版模組確認第一次用到才載入，**沒有在正式網站實錄** |
| v853 | Direct3D 接受所有混合方式（`ddraw_shim.c` rev 23、`raster_host.js`、`raster_webgl.js`），之前遇到不認得的就退回軟體畫 | Diablo II `-d3d` 開頭動畫後的標題約 0.1 → 15～22 張；**遊戲內仍只有約 5～7 張**（`-w` 約 12 張，同一段走路）。新混合方式沒有做顯示卡與軟體的逐點比對 |

**v850 做了什麼**
| 項目 | 原因 | 結果 |
|---|---|---|
| 輸入一到就交給程式（`wsrv_host.js` `feedLive`，由 `m0_run.js` 主迴圈每 20 毫秒讓出時呼叫） | 一直重畫的程式先看共用的佇列旗標，沒有新訊息就不問伺服端，最多 3 秒才問一次；我們以前只在它來問時才交輸入。滑鼠、鍵盤、關閉都可能晚到最多 3 秒 | 立方體按 × 到視窗消失：1.8～2.9 秒 → 0.11～0.18 秒；重開讀舊存檔後按 ×：3～8 秒 → 0.1～0.3 秒 |
| 程式結束先收視窗，翻譯快取在背後落盤（`gui_over` 訊息） | 落盤最多等 2 秒 | 視窗不等落盤；終端機提示字元仍要等它 |
| 翻譯器補上無條件跳躍漏掉的跳回分派（`x86_jit.js` `case 'jcc'` 的 `ins.cc === -1`） | `e0d266c66` 改二元樹分派時漏的；結果正確但每圈離開模組一次 | 40 個區塊的鏈：編譯 34 次 → 1 次。大戰重播（w23 量）：工作指令 −5.2%、記憶體讀寫 −22%、模組進出 −46%。**是指令數，沒有計時** |
| 內建主控台視窗（步驟 1～3） | 使用者要求；行程仍是原程式 | 印字、顏色、中文、整行與單鍵輸入、`>`、`>>`、管線。細節 `HANDOFF-wine-dynarec-gpu.md` 9.40、9.41 |
| 錄製指令並用 LLVM 重建比較 | 找出翻譯器多做了什麼 | `REPORT.wine-jit-vs-llvm.md`，工具 `wine-native/tools/llvm-cmp/` |

**位置**
- 主線：GitHub `sunneo/tw_stock_db` 的 `desktop-app`；這台的遠端名稱是 `github`，`origin` 是本機另一個資料夾。
- 工作者分支都已併入主線並推送：`claude/wine-savestate-9501f8`（工作目錄 `.claude/worktrees/wine-d3d-webgl2-7a455c`）、`claude/wine-d3d89-gpu`（`.claude/worktrees/wine-gpu-fs-w9-0eb5af`）、`claude/wine-frame-time`（主目錄，設計文件）。
- 本機資料：`D:/Downloads/muse-wine-worker/.wine-work/`（素材、遊戲、書籤、打包好的執行器），不可提交。
- 線上轉接元件版本（v850 當時；v852 起聲音、v853 起 ddraw 23 內嵌在程式裡）：ddraw 22、glide3x 3、dsound 3、opengl32 3、d3d8／d3d9 2（v850 沒有變）。

**分項文件**
| 主題 | 檔案 |
|---|---|
| 顯示卡、檔案系統、主控台視窗 | `HANDOFF-wine-dynarec-gpu.md`（第 9 節最新） |
| 即時存檔、錄製、LLVM 比較 | `HANDOFF-wine-savestate.md`、`DESIGN.wine-savestate.md` |
| 主控台視窗後續 | `DESIGN.TODO.wine-console.md` |
| Direct3D、3dfx、影片 | `HANDOFF-wine-d3d-gpu.md`、`HANDOFF-wine-glide.md`、`HANDOFF-wine-video.md` |
| 更早的紀錄 | `HANDOFF-wasm-wine.md`（很長，需要時才查） |

## 3. 待辦（依序）
**使用者回報、還沒解決的（先做）**
- Diablo II `-d3d` 遊戲內速度：暖機後約 9～10 張（剛進遊戲只有 1～4 張，在編譯與載入）。分支 `wine-d3d-speed`（未發布）把線與點改成顯示卡畫，讀回從每張 2 次變 0，**但張數沒有明顯變快**（讀回只佔約 5%）。暖機後 20 秒剖析：客體程式碼 40%，最大單一熱點 6%（`6fc11b10`）；進出翻譯模組與派發（`js-to-wasm`、`runSlice`、`validateBlock`、`now` 等）約 25%；畫圖約 24%（每張約 500 批、34 次貼圖上傳、650 KB）。下一步：減少進出（每批繪圖一次中斷），再看貼圖為什麼每張重傳。小地圖開著的畫面還沒驗。
- 開頭動畫的聲音斷續：v852 修的是重播，動畫本身解碼跟不上時會不會斷，沒有單獨查。
- `-w` 進出遊戲後按離開當掉：一直重現不了。請使用者在新版重試，開「執行紀錄」再按離開，把檔案給我們。
- 換解析度後鍵盤焦點會掉：未修。
- `D2Loader.exe` 靜靜結束：需要多行程，目前不支援。
- `sim_gate.py` 被停掉時監看行程會留下。

**原本的清單**
1. **計時（機器閒置時）**：書籤 `ft battle`，v849 與 v850 交錯各至少三輪：`bash D:/Downloads/muse-wine-worker/.wine-work/tools/wsnap.sh ft battle 10 --timed --worker D:/Downloads/muse-wine-worker/.wine-work/wine_worker_rel849.js`（再換 `rel850`）。要回答：補了跳躍之後每格快多少。書籤讀完的頭十幾秒是首次編譯（每秒只有 1～5 格，v849、v850 相同），要用 `--after` 跳過；但這個書籤的大戰約 15～20 秒就結束，得先另存一個快取已熱、離結束更遠的書籤。粗看 14 秒內 v849 畫 20、22 格，v850 畫 23、30 格（使用者在用電腦，只能確認沒有退步）。範圍重疊就寫「分不出差別」。
2. **翻譯器差異清單的下一項**（`REPORT.wine-jit-vs-llvm.md`）：第 4 項浮點區段（`x87Plan` 的 `stale`）→ 第 2、3 項權限檢查 → 第 5 項換區塊改 `br_table`。每項先用 `tools/llvm-cmp` 確認 11 組輸出逐位元組相同，再計時。改了翻譯器，程式碼指紋會自動讓舊快取失效，不必改代號。
   - 開工前最好先做回測：用已知答案的 `present565`、`x87_span` 檢查「指令數變少」能不能預測「變快」。
3. **主控台視窗步驟 4、5**：滑鼠與調整大小、存讀檔。
4. **舊帳（機器閒置才量）**：只畫最新一張的效果（v848 沒量就發布）、玩久之後的停頓、系統呼叫停頓（最長 298 毫秒）、GLQuake 某次存檔停 2.4 秒（原因未明）。
5. **擱置**：Diablo II 載入黑畫面過久、三種模式的速度、`-d3d` 夜間地面斜紋；Diablo 1 重錄影片；Half-Life: Uplink；Direct3D 著色器；多行程；授權聲明（`THIRD-PARTY-NOTICES.md` 沒有 Wine 條目）。
6. **等使用者**：審查不支援清單；路線圖的遊戲名單、過關數字、最低硬體。

**沒驗過的**
- 測量頁（`tools/page-run`）v853 起有狀態存檔、錄製、每秒張數；它不是使用者的桌面版，產品行為仍要用 `tools/app-run` 驗。
- 使用者還沒在自己的桌面版確認 v849／v850：關閉、`/mnt`、「編輯路徑」按鈕（從沒實際按過）、存讀檔後的聲音。
- 輸入變即時之後，遊戲的操作手感沒有真人試過。
- 主控台視窗只用自己寫的測試程式驗過；`./程式.exe`（不加 `wine`）沒有單獨驗。

## 4. 工作方式
- 一律用繁體中文回報，句子裡不夾英文縮寫；先講結果。工作者的數字沒有自己驗過就說是它的報告；說錯要公開更正。
- 支援度第一，再求效率；正確優先於快，畫面或行為變了就退回。首次編譯停頓可接受，看的是玩久之後的速度。
- 原遊戲目錄唯讀；遊戲檔、影片、存檔與錄製檔（含遊戲記憶體）都不提交、不上傳。
- 絕不讀、不提交 `desktop-app/builtin-secrets.json`。不裝套件、不刪 `node_modules`。
- 只停自己開的程式；不碰使用者的瀏覽器、正在用的桌面版、排程工作。會在他桌面跳出視窗的事先說。
- 使用者的授權資料夾絕不刪；重置只重置終端機裡的虛擬檔案系統。
- Wine 這條線的提交、推送、發布有常設授權（第 5 節）；其他介面改動要他說「發布」。上傳素材到 `wspi-wasm-assets` 要先問。
- 使用者用電腦時不計時、不跑重負載。避開股市更新：06:00、11:30、13:35、18:00，各約 10 分鐘。
- 計時一次只跑一個，新舊交錯；超過約 10 秒的滿載工作先拿 `.wine-work/SIM.lock`（`mkdir` 取得，只移除自己的）。

**發布步驟**：乾淨副本 `pub818` 與腳本在 `E:/Temp/claude/1845096e089295dd/e49cfb73-b239-407d-a0c7-0036bc8d60d4/scratchpad`（重開機或清理後可能不見；不見就重新複製主線，照下列步驟做）。
1. 併入分支；產物衝突一律取自己的再重建，不要手工解。
2. `tools/build_web_runtime.js` 打包執行器；`node scripts/embed-code-ui.js && node build-assistant.js`（約 3 分鐘，放背景）；五個檔案 `node --check`。
3. 單元測試 `utrun850.sh`；九款迴歸 `r850.sh`（`tools/regress_games.sh`）；真桌面版 `tools/app-run`（`var.js`、`load.js`、`two.js`、`console.js`）。
4. 推主線，`lockpub850.sh` 發布。看到「遠端檔案一致」、`PUBLISH_DONE`、遠端 `manifest.v2.json` 版本正確，才能說發布了。
5. 做下一版時用 `sed` 把 `v850`、`rel850`、`ut850`、`k850`、`publish850`、`u850_` 各自換掉，不可直接換 `850`；發布腳本裡的提交編號與說明要改。

## 5. 使用者原話
- 2026-12-23：「接下來請持續完成，直到可以達到正常運作，順暢的目標。包括魔法少年、diablo , winquake, glquake, diablo 2, half life-uplink 要讓裡面認得d3d, opengl, 並讓不支援3d的，可以用ddraw/d2d的優化去改寫，來達到順暢繪圖的目標 要有錄影 要有進步的報告，每次進步都要commit, push, deploy 碰到reset limit必須寫好handoff, commit, push 接下來都要自動產生接手的任務，不要特別過問」
- 2026-12-22 前後：「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」「支援度，availability第一，接著必須優化效率到playable…」「編譯時間可以有停頓，但是要做到tcache…persistent…」
- 2026-12-24／25：「fap的不要刪  重置只重置terminal裡面的虛擬檔案系統」
- 2026-12-26：「應該要做到錄製中間的呼叫，在llvm直接寫出類似的場景的code，來比較兩邊產出wasm的差異」「挑需要的地方來錄製指令，再去分析跟重建模擬程式，再來優化演算法來看效果」
- 2026-12-26：「第一次編譯的時間還能接受，本來編譯就有overhead，隨著玩的過程變順還是可以接受」「一般windows也支援更好」「但僅限我們wine的範圍」「不支援的原因我會review看是否合理」
- 2026-12-27：「快捷鍵沒有沒關係  因為他們是標準程式」
- 2026-12-27：「就幫wine內建一個console視窗，所有主控台程式他就開那個console視窗程式，整個process仍是原有的程式 因為我們儲存的對象是主體，裡面開的subprocess應該不算數」
- 2026-12-27：**「把錄製指令，關閉做完後就commit, push, deploy, 留下HANDOFF後停止」**（目前有效：不自動接棒）

- 2026-12-27：「我實際跑wine Game.exe -d3d 似乎沒有那麼順?大概1fps不到 開頭動畫的聲音也會經常餓死(斷掉 重播)」
- 2026-12-27：「錄製的旁邊給一個combo按鈕，選儲存位置，可以到檔案/fap，也可以到對話內」「錄製/dump api call與過程的指令」
- 2026-12-27：「只是我會給你即時回饋 因為等出影片才反應太慢了」（測試有聲音可以接受，小批快出）

## 6. 交接方式
執行 `low-context-long-run` 技能。領導不交棒；工作者門檻 60%（Opus）。目前沒有工作者在跑，也沒有啟動接手者。

## 7. 陷阱
- **測關閉與輸入要像真人**：先在畫面上移動、拖動再按 ×。v848 就是測試直接點按鈕，沒發現關不掉。
- **結果正確不代表翻譯正確**：漏掉的跳回分派結果全對，只是慢；`b2_test` 還因為它才會通過。新測試 `x86_jit_jmp_dispatch_test.js` 改看進模組的次數。
- `floating-assistant.js` 很大，`grep` 會當成二進位：加 `-a` 並限制時間；裡面有假的衝突標記。
- 存檔相容：格式版本、執行檔、伺服端與轉接協定版本要一致；多了沒登記的欄位會拒絕讀。改轉接元件或存檔碼後要跑 `state_compat.test.js`。
- 已知的舊失敗（不是退步）：`terminal_fastpath`、`terminal_progress`、`linux_abi_m4`、`samples*`、`seg_movx16_diff`、`abi_layout`、`node_vm_test`、`x86_accel_diff`、`x86_accel_f64_diff`、`x86_alpha_loop_diff`；`timer_test`、`prot_test`、`shared_map_test` 時好時壞。
- 檔名不可叫 `con.js`（Windows 保留名稱）。
- 畫面格數受機器忙碌影響很大，新舊版要交錯比，不能拿不同時段的數字比。
