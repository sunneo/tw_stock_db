# Doom（doomgeneric）在 lli 裡跑

    cd examples/llc/doom
    lli doom.ll                   # 第一次會下載（約 16 MB）、用 wasm clang 連結、執行；之後用快取

本資料夾只有**啟動檔** `doom.ll`（自寫，不含 Doom 的程式碼）。它開頭的註解是標記：

    ; fa-llc: clang                              ← lli 改走 clang 路線（小編譯器不支援 phi 等，吃不下 Doom）
    ; fa-llc-assets: https://raw.githubusercontent.com/sunneo/wspi-wasm-assets/main/doom/
    ; fa-llc-args: -iwad game/freedoom1.wad      ← 程式參數（以本資料夾為基準）
    ; fa-llc-out: doom.wasm

## 這樣做的流程

1. 從 `fa-llc-assets` 下載清單 `manifest.json`，逐片下載（每片驗 sha256、片存快取可續傳），合併、核對，寫進本資料夾：
   - `src/*.ll`：doomgeneric 用 `clang --target=wasm32-wasip1 -S -emit-llvm` 逐檔產生的 IR（81 個檔）。
   - `game/freedoom1.wad`：Freedoom 0.13.0 的遊戲資料（不附原版 WAD）。
2. 用 wasm clang 把 `src/*.ll` 連結成 `build/doom.wasm`（第二次起用快取，資產變了會重編）。
3. 用 `runHost` 執行；畫面每幀送到 GUI 視窗，鍵盤經 GUI 事件送進遊戲（方向鍵、Enter、Esc、Ctrl＝開火、空白＝開門、Shift＝跑）。

聲音沒有做。存檔與設定寫進**執行 lli 時的目前目錄**（`.default.cfg`、`.savegame/`）。

## 授權（GPL-2.0）

- Doom 的原始碼 doomgeneric（GPL-2.0）、我們的平台層、由它們產生的 `.ll` 與 `.wasm` 都是 GPL-2.0。它們**不在本 repo 裡**，只放在資產網址（見上）。
- 資產資料夾的 `source/` 含對應原始碼（doomgeneric 快照、平台層、產生 `.ll` 的工具）與 `BUILD.txt`；`licenses/` 含 GPL-2.0 全文與 Freedoom 的授權檔。
- Freedoom（WAD）的授權見 `licenses/freedoom-COPYING.txt`。

## 限制與狀態

- 沒有實際在 app GUI 裡跑過（只在 Node 用同一段程式驗證到標題畫面）。
- 第一次執行需要 clang 套件（約 27 MB，見 `renderer/src/floating-assistant.js` 的 `_clangBase`）加上 Doom 資產（約 16 MB）。
- 資產網址目前指向 `wspi-wasm-assets` 的 `main` 分支，該 repo 尚未上傳（見回報）。
- 執行的速度與幀率未在瀏覽器量測。
