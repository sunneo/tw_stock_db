# Doom（doomgeneric）在 lli 裡跑

    cd examples/llc/doom
    lli doom.ll                   # 第一次會下載（約 16 MB）、用 wasm clang 連結、執行；之後用快取

本資料夾只有**啟動檔** `doom.ll`（自寫，不含 Doom 的程式碼）。它開頭的註解是標記：

    ; fa-llc: clang                              ← lli 改走 clang 路線（小編譯器不支援 phi 等，吃不下 Doom）
    ; fa-llc-assets: https://raw.githubusercontent.com/sunneo/wspi-wasm-assets/main/doom-2/
    ; fa-llc-args: -iwad game/freedoom1.wad      ← 程式參數（以本資料夾為基準）
    ; fa-llc-out: doom.wasm

## 這樣做的流程

1. 從 `fa-llc-assets` 下載清單 `manifest.json`，逐片下載（每片驗 sha256、片存快取可續傳），合併、核對，寫進本資料夾：
   - `src/*.ll`：doomgeneric 用 `clang --target=wasm32-wasip1 -S -emit-llvm` 逐檔產生的 IR（83 個檔）。
   - `game/freedoom1.wad`：Freedoom 0.13.0 的遊戲資料（不附原版 WAD）。
2. 用 wasm clang 把 `src/*.ll` 連結成 `build/doom.wasm`（第二次起用快取，資產變了會重編）。
3. 用 `runHost` 執行；畫面每幀送到 GUI 視窗，鍵盤經 GUI 事件送進遊戲（方向鍵、Enter、Esc、Ctrl＝開火、空白＝開門、Shift＝跑）。先點一下畫面讓鍵盤進遊戲（Tab＝地圖）；滑鼠：點畫面鎖定，左右＝轉向、左鍵＝開火、右鍵＝橫移、中鍵＝前進，按右 Ctrl 釋放（瀏覽器的 Esc 也會釋放）。

聲音：
- **音效**：自寫的音效模組（不用 SDL_mixer）把 WAD 的 DS 音效混成 22050 Hz 立體聲，經音訊串流（`stream_open`／`stream_queue`）播出。
- **音樂**：預設把歌曲（MIDI；Freedoom 的音樂都是 MIDI，原版 Doom 的 MUS 會先轉成 MIDI）交給 app 的 MIDI 合成器（與編輯器試聽同一個合成器與音色庫，載入一次後快取）串流播放：事件前瞻排程、邊播邊合成，樂器就緒就出聲，不再整首離線渲染完才播。
- **OPL2 模式**：程式參數加 `-fa-opl`（改 `fa-llc-args` 或啟動時加上），改用 OPL2 模擬器播放，音色表 GENMIDI 從 WAD 讀取。限制：9 個旋律聲道；雙聲部音色只用第一聲部。
- 音效與音樂的聽感**尚未在真機上驗證**（只驗證了數值：PCM 非靜音、MIDI 解析正確、OPL 音高誤差 < 0.3%）。

存檔與設定寫進**執行 lli 時的目前目錄**（`.default.cfg`、`.savegame/`）。

## 授權（GPL-2.0）

- Doom 的原始碼 doomgeneric（GPL-2.0）、我們的平台層、由它們產生的 `.ll` 與 `.wasm` 都是 GPL-2.0。它們**不在本 repo 裡**，只放在資產網址（見上）。
- 資產資料夾的 `source/` 含對應原始碼（doomgeneric 快照、平台層、產生 `.ll` 的工具）與 `BUILD.txt`；`licenses/` 含 GPL-2.0 全文與 Freedoom 的授權檔。
- Freedoom（WAD）的授權見 `licenses/freedoom-COPYING.txt`。

## 限制與狀態

- 沒有實際在 app GUI 裡跑過（只在 Node 用同一段程式驗證到標題畫面）。
- 第一次執行需要 clang 套件（約 27 MB，見 `renderer/src/floating-assistant.js` 的 `_clangBase`）加上 Doom 資產（約 16 MB）。
- 資產在 `wspi-wasm-assets` 的 `main` 分支 `doom-2/`（含滑鼠支援），內容與 `ai-temp/doom-assets/upload/doom` 相同。舊的 `doom/` 保留給還沒更新的版本。
- 執行的速度與幀率未在瀏覽器量測。
