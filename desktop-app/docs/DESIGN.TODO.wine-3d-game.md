# DESIGN.TODO.wine-3d-game — Wine-on-wasm 走到 3D game 的路線（未完成）

目標（使用者 2026-12-17 定調）：優化 Wine-on-wasm，確保能走到 Notepad++，最終把 3D game 在 Wine over wasm 跑起來。每個階段以截圖驗證內容（見下），每推進／停手在 HANDOFF-wasm-wine.md 留一節。

## 階段與完成檢查

1. **Notepad（已通）**：Wine 內建 notepad.exe 視窗、選單、Save As 對話框（50 檔圖示清單）截圖正常（§2.88）。剩下：Save As 完整工作量長跑定量、alpha 迴圈來源（SHGetFileInfo 小圖示路徑，§2.87）。
2. **Notepad++（純 GDI）**：驗證畫面與輸入。需要：下載 Notepad++ 32-bit 可攜版（下載前回報檔名／來源／大小等使用者同意，HANDOFF 既有規則）、Scintilla 控件、字型、檔案對話框。完成檢查：主視窗＋開啟檔案後內容截圖、打字回顯。
3. **Quake 共享版軟體渲染**：驗證計時器、多執行緒、DirectSound 略過或音效驅動、鍵鼠輸入、GDI blit 效能。完成檢查：demo 畫面截圖與幀率量測。
4. **GLQuake（OpenGL→WebGL）**：需要 opengl32.dll 資產（目前 wine-v3 manifest 無 opengl32／wined3d／d3d9，見下）與 GL→WebGL 轉譯層（宿主側攔截 wgl／GL 呼叫轉 WebGL，或 Wine wined3d→宿主 GL）。完成檢查：clear color＋三角形截圖逐像素比對、再 demo 畫面。
5. **Diablo 共享版（DirectDraw）**：DirectDraw 表面／blit／palette。完成檢查：主選單截圖。
6. **其他 D3D 遊戲**：Direct3D→WebGL 轉譯、DLL override 與每程式設定。完成檢查：單一 D3D9 範例 clear color 截圖逐像素比對原生。

## 對應檔案區塊（現況）

- `renderer/src/winewasm/x86_subset.js`、`x86_jit.js`、`wasm_emit.js`：x86 直譯／JIT 核心，效能主戰場（M1_ACCEL 預設關）。
- `wine-native/m0_run.js`：客體記憶體（2 GB，KUSER_SHARED_DATA 固定位址）、PE 載入、GUI 表面 flush。
- `wine-native/unix_host.js`、`wsrv_host.js`：Unix 側與 wineserver 宿主、閒置鉤子。
- `wine-native/web/`：worker 入口、assets_loader（manifest＋SHA-256）、shims。
- `wine-native/tools/x86_sampler.js`：量測（SAMPLER_CALLS／FULL／PNG 截圖／END=event）；`tools/gui_png.js`：表面存 PNG；`tools/build_wine_assets.js`：資產打包；`wine-build/`：Wine 本體 patch 與重建腳本（shell32 等）。
- 資產倉 wspi-wasm-assets `wine-v3/`：目前只有 GUI 基礎 DLL（user32／gdi32／shell32／comdlg32 等 25 個），**缺** opengl32、d3d9、ddraw、dsound、winmm 等遊戲相關 DLL，階段 3 起需擴充資產清單並重建。

## 截圖驗證方法（已驗證）

sampler 以 `SAMPLER_PNG=<前綴>` 把每個 GUI 表面存成 `<前綴>_<hwnd>.png`（§2.88 實測：notepad 主視窗與 Save As 對話框皆可讀）。Muse 經 MuseLink 分段取回 PNG 後直接看圖判讀；每個階段的完成檢查都附截圖，不只看 log。

## 效能現況（2026-12-17）

i5-2320 宿主、Electron-as-node、JIT 開：notepad 啟動到 Save As 對話框約 14 秒牆鐘；無 JIT 直譯約 445k 指令／忙碌秒。3D game 需要 JIT 覆蓋率與宿主加速（M1_ACCEL）進一步推進，定量以 SAMPLER_FULL 進入點表為準。
