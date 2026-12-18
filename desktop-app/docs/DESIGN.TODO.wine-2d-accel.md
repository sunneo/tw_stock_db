# DESIGN.TODO.wine-2d-accel — 模擬 D2D 加速顯卡（未完成）

對應檔案區塊：
- `renderer/src/examples/python/game/missile_command.py`：指令式繪圖基準（每幀 <=200 道指令、flip 一次）。
- `renderer/src/examples/cpp/game/sdl2_pong.cpp`：SDL RenderClear/FillRect/Present 同型基準。
- `renderer/src/winewasm/wine-native/tools/ddraw-shim/ddraw_shim.c`：expand8/palette/StretchDIBits，present 與 Blt 攔截點。
- `renderer/src/winewasm/wine-native/tools/x86_sampler.js`：gui_frame 出口、frameStats 量測。
- `renderer/src/winewasm/wine-native/worker_entry.js`：gui_frame/cd_audio 訊息出口。

設計：guest 只送指令（blit/fill/span/palette 查表），host/GPU 做 pixel。
1. shim 指令攔截：ddraw Blt/StretchBlt、GDI BitBlt/PatBlt/StretchDIBits 先計數與參數統計，再 host 執行（wasm SIMD span / shader palette LUT），量前後秒/幀。
2. Storm 生成 blitter idiom 認出（clone/pattern）換 host span op——guest 逐像素迴圈整段消失，這是 Diablo 0.114→0.05 秒/幀主路徑；present expand 僅 0.00057 秒/幀不是瓶頸（§2.170 量測）。
3. dirty rect present：只送變動列（10% rows expand 0.00007 秒/幀），gui_frame 帶 rect 清單。
未完成：全部。第一刀 = shim 計數統計跑 Diablo/WinQuake 各一輪拿指令分布。

進度（§2.171）：第一刀已落地——shim memcpy_/memset_ DWORD 化、COLORFILL pattern span、keyed 8bpp span、GetDC LUT、ReleaseDC exact hash、present diag word 掃描、dg_cmd_n/dg_cmd_px 指令統計。Diablo 遊戲內 0.112→0.094 秒/幀（A/B 同條件）。未完成：Storm blitter idiom 換 host span、dirty rect present、shader palette LUT、GDI BitBlt/PatBlt 攔截。

進度（§2.172）：第二刀——present diag 全掃 early-exit、expand8 word 化、dg_cmd 統計寫視窗標題。Diablo 遊戲內 0.094→0.071 秒/幀（255 幀/50 秒）。BRIDGE 已補 v801 發布紀錄。未完成：PeekMessage/GetProp host 快取（合計約 6.7 秒/50 秒）、dg_cmd 分布讀出、Storm blitter idiom、dirty rect present、shader palette LUT、GDI 攔截。
