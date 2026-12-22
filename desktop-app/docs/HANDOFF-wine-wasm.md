# Wine-on-wasm 接手入口索引（HANDOFF-wine-wasm）

給接手 Claude 的入口：先讀本檔，再依下表順序讀。最後更新 2026-12-22（r770，排程已停止）。

## 現況一句話

DirectX/OpenGL 功能面已補齊（guest-tested，軟體光柵為 correctness baseline/fallback），v817 已發布；v817 之後效能線與 pattern 置換規格已 commit/push 到 GitHub `sunneo/tw_stock_db` 的 `desktop-app` 分支、未 deploy，每 5 分鐘 wine-perf 排程已於 2026-12-22 21:52 停止。

## 閱讀順序

| 順序 | 檔案 | 看什麼 |
|---|---|---|
| 1 | `desktop-app/docs/HANDOFF-wasm-wine.md` §2.613-§2.615 | 最新累積紀錄：§2.613 功能補齊與 deploy 就緒、§2.614 效能線/lli 天花板/pattern 目錄 P1-P6/trace-ring 規格（r694-r766）、§2.615 emitter 編碼規格（r767-r770）與排程停止狀態。更早章節是 JIT 調校與 bug 史，需要時再查 |
| 2 | `desktop-app/docs/HANDOFF-MANUAL-wine-on-wasm-2026-12-20.md` | 操作手冊：裝置/路徑、sampler 跑法、驗收標準、deploy 流程。注意此檔目前未 commit（本機 untracked），不在 GitHub 上 |
| 3 | `desktop-app/renderer/src/winewasm/wine-native/web/HOST-GRAPHICS-API.md` | 宿主（web）D3D/DDraw/D2D 接線 API 骨架規格（host_graphics_api.js 同目錄），尚未接 shim/host canvas |
| 4 | `desktop-app/renderer/src/examples/wine/README.md` | Wine 驗收 examples 矩陣（d3d8/d3d9/gl/dxgi/d3d10/dinput8/dmusic/quartz/dpnet/xinput/dsetup/d3dxof/dplayx），各 generation 子檢查 PASS/FAIL/SKIP + PERF |
| 5 | `desktop-app/renderer/src/examples/llc/gpgpu/`（cube_d3d/cube_ogl/cube_d2d/cube_opencl/cube_kir .ll） | lli 對照組：同 640x480 旋轉貼圖 bump cube，天花板量測與 pattern 改寫證明；注意標 backend 層（wasm CPU / host JS fallback / 真 GPU） |

## 下一步

| 項目 | 說明 |
|---|---|
| ring 轉發進 runtime 裝置 A/B | 規格已齊（§2.614-§2.615）：ring 256KB、frame-atomic、分類器把關 fallback、Present cap1 + 100ms ack timeout、resync row-band 分塊、outage backoff、span=32、slim head 16B + interning cap1024 跨幀持久 + ack-commit + diff fallback。開關預設關，同條件 A/B 秒數判定 |
| GL/DDraw shim emitter 本體 | 依 trace v2 格式實作 emitter（dirty-flag/version 驅動，禁每幀全 surface hash、禁展開串流） |
| 宿主 WebGL2 replay 真 GPU 量測 | Electron `FA_EVAL_GL=gpu` 入口；sandbox 量不到真 GPU，勿以 fallback 數字宣稱達天花板 |
| deploy | 待 Gage 明確同意的 attended allow 批次；未同意前不 deploy/publish/push 發布 |

## 硬邊界

- 絕不讀/不 commit `builtin-secrets.json`；不動他人未 commit 檔案（來路不明一律不碰）。
- deploy/publish 需 Gage 每次明確同意；排程已停止，不要自行重啟。
- pattern/idiom 只認通用形狀，不寫死遊戲位址/函式名/常數，不做遊戲專屬解包或場景重建宣稱。
- guest 軟體光柵 shim 只是功能期 correctness baseline/fallback，不微調它當效能線；效能主線是錄製繪圖指令 -> 通用 idiom 改寫 -> 宿主 GPU 執行。
- 效能宣稱要同條件 A/B 秒數（median+p90+busy），標 backend 層；覆蓋率/escapes 不是 fps 證據；不以部分證據下結論。

## 關鍵數字

| 數字 | 意義 |
|---|---|
| cube_d3d warm 4.6-5.1 ms/幀 | lli pattern 改寫後 wasm CPU 天花板參考（改寫前約 90ms）；Gage 的 nbody3d_cl 約 0.022 s/幀是真 GPU 環境基準，cube 工作量小得多 |
| ring 256KB + Present cap1/timeout100ms | 轉發緩衝與節流定案；不節流浪費約 56% guest CPU，timeout 只能丟 present 絕不轉軟體光柵 |
| intern dict cap1024、穩態 8,000B/幀 | 500 draws/幀 slim head only；cap256 會 thrash |
| span=32 | D3D9 快路徑重播唯一 diff 0px 的 span（VM 7.26-7.35ms/幀），其他 span 為近似已拒絕 |
| Diablo town median 約 0.042-0.043 s/幀 | 現行產品路徑量級；present convert 僅約 1.5ms/幀，不是瓶頸頭 |
