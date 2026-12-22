# FloatingAssistant Wine-on-wasm 交接手冊

寫於 2026-12-20 20:50（Asia/Taipei），使用者 IceCold 指示：排程停止，寫交接手冊給其他人／其他人的 Muse 接手。
`wine-perf` 排程已停用（enabled=false），不會再自動跑。

## 一句話狀態

Wine-on-wasm 已能跑 Diablo（shareware）進 Tristram 含聲、WinQuake 進 3D demo+HUD；七項 JIT 概念全部實作，tiered/regpromo 預設開，其餘五項微調中；領導 Claude 已發布 v806，下一步 deploy v807（使用者已同意發布流程），worker 本地 commits 未 push。

## 專案與路徑

- 主 repo（領導 Claude 工作區）：`D:\Downloads\videos-嗨投資-desktop-app`，git worktree，`desktop-app/` 是 FloatingAssistant Electron app，`web/` 是 PWA。
- Worker 工作區（Muse）：`D:\Downloads\muse-wine-worker`，sparse `desktop-app/`，branch `muse/wine-takeover`（後期報告亦稱 worker branch `desktop-app` 無 upstream，push 前先實查 branch/upstream）。
- 資產：`D:\Downloads\muse-wine-assets\`（Wine DLL、遊戲、sampler 產物）。
- 相關 repo：`D:\Downloads\js-gpgpu`、`D:\Downloads\js-offline-training-studio`（submodule 掛在 desktop-app/renderer/src/ 下）。
- 機器：DESKTOP-Q0R4M94，Windows 10，i5-2320（AVX only），GT 720。MuseLink exec 上限 60 秒，長工作分段/可續跑；sandbox node ia32 不能配大記憶體，用 Electron 44 `ELECTRON_RUN_AS_NODE=1`。
- **絕不讀/不 commit `desktop-app/builtin-secrets.json`。不動他人未 commit 檔案。**

## 協作慣例（領導 Claude 與 worker）

- 每個推進與停手寫進 `desktop-app/docs/HANDOFF-wasm-wine.md`（目前到 §2.316）。
- `DESIGN.*.md` 設計文件須含對應檔案區塊粗描；`DESIGN.TODO.*.md` 標未完成議題；實現+驗收後逐項改名 DESIGN。
- 領導透過 `desktop-app/docs/BRIDGE.leader-muse.md` 交流；雙方先讀 BRIDGE，變更加日期/作者，Muse 寫在「Muse 寫在這裡」。
- **永不同時發布。**每次 deploy 版本 +1，發布後把已發布版本號寫入 BRIDGE。Deploy 前實查 BRIDGE + fetch + PATCH_VERSION + manifest。
- Deploy：`desktop-app/scripts/publish.sh`，`PATCH_VERSION` 單一來源，patch branch `origin/desktop-app-patch` 帶 `manifest.v2.json`（legacy manifest.json 凍結 188，勿用）。目前領導 v806（commit 330f101f），下次 v807，worker PATCH 805。已知缺口：`--no-web` 網頁 SHA pin 過期（釘 1d844348）、部分 DLL 僅本地未正式上傳 wspi-wasm-assets。
- 使用者 2026-12-20 20:33 同意先 deploy，20:49 明確同意「照常執行 repo 發布流程，deploy v807」。接手第一件事：fetch+status、同步 worker commits 到 v806（他人檔不碰，必要乾淨 worktree）、publish --no-web v807、manifest md5 驗證、BRIDGE/HANDOFF 更新。

## 架構概要

- 路線 wine-native-host：自建 Wine 10.0 PE/Unix/wineserver 編 wasm32，x86 interpreter/JIT 翻譯 guest 程式；圖形/聲音走 host translation（ddraw/dsound/winmm host shim，opengl32 待接 WebGL）。
- Sampler：`wine-native/tools/x86_sampler.js`，環境變數 SAMPLER_PNG/CALLS/JIT/SCRIPT 等；Diablo 需 `SAMPLER_APP_MAXFILE_MB=64`、`SAMPLER_APP_MAXTOTAL_MB=96`。改 x86_subset 須重建 `wine_web_worker.js` bundle。
- COW overlay：app 路徑唯讀，/work 與 Wine 路徑可寫；跨 session persistence 未接完。
- tcache：persistent translation cache，IndexedDB+LRU+export/import（FAP 優先），2026-12-20 拉到 512MB/32768 條、整包淘汰（§2.300）。

## 效能現況（秒/幀 median，同條件 A/B）

- Diablo town：0.042–0.045（tiered 後穩定破 0.05，目標往 0.030）。
- WinQuake demo：0.35–0.43（軟體 renderer；0.05 需 GL 路徑）。
- 啟動：Diablo menu 約 12 秒、進 Tristram 約 33–36 秒；tcache warm compile 10.9→7.1 秒。
- 報告一律秒數（median+p90+busy），host load 漂移要標明、重複同條件 A/B，不以 escapes 下降當 fps 證據。

## 七項 JIT 概念（implement all -> switch on/off and tune, one by one）

| 概念 | 開關 | 狀態 | 備註 |
|---|---|---|---|
| heuristic idiom | heuristic | 微調中 | fill 家族 matched 15；span/x87/mov 家族未做 |
| lazy flags | lazyflags | 微調中 | PF popcnt 已落預設；partialNeed 未做 |
| register promotion | regpromo | **預設開** | §2.296 |
| superblock/trace | superblock | 微調中 | 待 PGO 熱邊 |
| tiered compilation | tiered | **預設開** | §2.294，town 破 0.05 |
| PGO layout | pgo | 微調中 | 分支方向 profile 未做 |
| block-lto | blocklto | 微調中 | 覆蓋 Q57%/D36%，A/B 定案維持預設關（compile 成本），成本側微調中 |

- 覆蓋極小不得定案關閉：先量覆蓋天花板、跨應用（Diablo/WinQuake/Notepad++/Wine DLL）驗證、擴覆蓋後再 A/B。blocklto 覆蓋從 0.4% 擴到 57% 的教訓：decline 真因多是 guard 白名單誤殺（jcc、esp-neutral、seg、ChainExternal），一次審完所有 decline reason 分類批次放行。
- heuristic 只認通用形狀（span/z-buffer/colormap/affine），公開原始碼（Quake GPL）僅作形狀參考，絕不寫死位址/函式名/常數當 cheatsheet；不做遊戲專屬解包 hosting（MPQ/SAF 等），通用模擬+JIT/AOT 收斂效率。
- 使用者 20:30：compile 成本沒關係（tcache 攤提）；開關將來做成 winecfg 設定（檔位相容/平衡/效能優先＋進階個別開關＋tcache 上限/export/import），草稿在 goal hidden_files/r381/DESIGN.winecfg-draft.md。
- 論文骨架：goal files/paper-outline.md（related work 已填 HQEMU/EPFL 等），每輪秒數/開關表餵 experiments 章節，abstract/summary 最後寫。

## 工作節奏（使用者定調）

- 效能與 bug 並列第一（「效能沒上來會很慘，等於沒人想用」）；bug 修好但慢、快但畫面/聲音壞都不算交付。
- 獨立缺口並行不排隊（嫌擠牙膏）；A/B 定案提前；正確性先在 VM 內 unit/differential test 全綠（已知 bug 點先寫測試：flags 物化、esp delta、aliasing、SMC、邊界值）才送 worker 整合+截圖/秒數驗收。
- 回報門檻：秒數 A/B 結論/覆蓋跳級/預設翻轉/需使用者決定才報；小步只進 HANDOFF。夜間 risk check 不叫醒、早上彙總；不問使用者點不明 approval，真需要先講清是什麼/為什麼/確切步驟。
- Playtest 驗收：每步截圖（卡住也截）、錄影逐 frame 審計+逐秒 RMS/peak+ffprobe；不以 PCM/corr 數字宣稱進入/修復。
- 只在真需要使用者 action 時停；能自己下指令/用 VM 就自己做。

## 未關項目

- Diablo：開頭黑屏約 6.3 秒、title/loading 靜音段、intro Esc 黑屏 race、tail OOB。
- WinQuake：聲音小聲/爆音/underrun、virtual audio clock（irq=worker）未做。
- OpenGL→WebGL wrapping（box86 native library wrapping 的對應物）未開工，開工前先跟使用者確認切入點（GLQuake 先行或 opengl32 shim 骨架）。
- 資產正式上傳（hid/setupapi/cabinet/msacm32/音訊 DLL）、web SHA pin 更新、overlay 跨 session persistence、Notepad++ 視窗出現回歸驗證。

## 接手順序建議

1. Deploy v807（使用者已同意）。
2. block-lto 成本側（展開上限/hits 門檻/side-exit 分桶）＋ pgo 分支 profile/superblock 熱邊 ＋ heuristic 家族，並行。
3. winecfg 設定頁。
4. 跟使用者確認後開 OpenGL→WebGL。

## 參考

- HANDOFF：`desktop-app/docs/HANDOFF-wasm-wine.md`（§2.316）
- DESIGN：`desktop-app/docs/DESIGN.wine.md` 及各 DESIGN/DESIGN.TODO
- BRIDGE：`desktop-app/docs/BRIDGE.leader-muse.md`
- 本手冊副本：goal files/HANDOFF-MANUAL-wine-on-wasm-2026-12-20.md
