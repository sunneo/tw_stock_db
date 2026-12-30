# Windows（wine）範例

32 位元 Windows 程式，在終端機（/run-terminal）用 `wine` 執行（Wine 10 的 wasm 移植；第一次執行會下載資產）。

```sh
cd /work/examples/wine
wine hello.exe          # 印出 hello from wine32，結束碼 7
echo hello > in.txt
wine fio.exe            # 讀 in.txt、寫 out.txt（檔案系統接終端機的虛擬檔案系統）
wine g0.exe             # 視窗程式（GUI 還在開發中，目前不能執行）
```

這些 `.exe` 是用 MinGW 編的（Linux 上）：

```sh
i686-w64-mingw32-gcc -Os -s hello.c -o hello.exe
i686-w64-mingw32-gcc -Os -s fio.c -o fio.exe
i686-w64-mingw32-gcc -Os -s -mwindows g0.c -o g0.exe
```

終端機裡的 clang 目前還不能直接產生 Windows 程式。

## 旋轉材質立方體（像早期 dxdiag 的測試畫面）

```sh
wine cube_d3d7.exe   # DirectDraw＋Direct3D 7，全螢幕翻頁
wine cube_d3d8.exe
wine cube_d3d9.exe
wine cube_gl.exe     # OpenGL 1.1
```

持續旋轉到按 ESC；左上角顯示每秒張數與圖形介面自己回報的裝置（不代表真的跑在顯示卡上，目前轉接層是軟體光柵）。
每秒在標準輸出印一行。建置：`python build_cubes.py`（同時重建 d3d8test／d3d9test）。

## DirectX / OpenGL 世代驗收範例

功能補齊順序（2026-12-22 定）：D3D8 → D3D9 → GL 1.2 → GL 1.3–1.5 → DXGI → D3D10。
每支都是對應世代的驗收測試：功能未落地時誠實印 FAIL/SKIP，落地後同一支要印 PASS
並畫出可截圖判讀的畫面。全部動態 `LoadLibrary`/`GetProcAddress` 探測入口，
不靜態連結未實作的 dll，所以缺 dll 時不會載入即死。

```sh
wine d3d8test.exe
wine d3d9test.exe
wine gl12test.exe
wine gl1315test.exe
wine dxgitest.exe
wine d3d10test.exe
```

| 程式 | 主畫面 | 子檢查矩陣 |
|---|---|---|
| d3d8test / d3d9test | 旋轉中的立方體：棋盤紋理＋bump env map 凹凸、透視投影、深度測試（640x480，目標 120 幀） | caps、格式列舉（CheckDeviceFormat）、CreateDevice（HWVP→SWVP fallback）、Reset、紋理建立/Lock（含 V8U8 bump 格式）、頂點/索引緩衝、render state 設定與回讀（alpha/fog/lighting/stencil/alpha test）、viewport 設定與回讀、錯誤路徑（壞格式/零尺寸紋理應回錯誤碼不 crash） |
| gl12test | 旋轉紋理方塊；multitexture 可用時第二紋理單位放 bump 漸層 | GL_VERSION/EXTENSIONS 列舉、glActiveTextureARB/glMultiTexCoord2fARB、MAX_TEXTURE_UNITS、glTexImage3D、BGRA、glDrawRangeElements |
| gl1315test | 旋轉紋理方塊（VBO 可用時走 VBO 路徑，否則 immediate 並印 SKIP） | cube map 面上傳、compressed texture、VBO 三入口、occlusion query、point parameters |
| dxgitest | 無畫面（列舉型） | CreateDXGIFactory、EnumAdapters、adapter GetDesc（名稱/vendor/device）、錯誤路徑 EnumAdapters(999) |
| d3d10test | swapchain 可用時 clear 色彩循環＋Present | D3D10CreateDeviceAndSwapChain / D3D10CreateDevice 入口、GetBuffer、CreateRenderTargetView |

### 輸出怎麼讀

每項檢查一行，格式 `<tag>: <check> PASS|FAIL|SKIP ...`，最後兩行：

```
PERF d3d8 frames=120 ms=... fps=... ms_per_frame=... res=640x480
RESULT d3d8 pass=N fail=M skip=K
```

- `PERF` 是效能量測：固定 640x480、目標 120 幀（tick 正常時上限約 12 秒），
  印實際幀數、耗時、fps、每幀 ms。軟體光柵慢會如實反映在 fps 上，不縮減工作量。
  注意 Wine-on-wasm 的 guest 時鐘可能跳躍，ms/fps 以同條件相對比較為準。
- `RESULT` 的 fail 數就是結束碼（上限 125）；skip 是「上游缺功能導致本項無法測」，
  不算 fail，但會列出原因（例如 multitexture 缺失時第二紋理單位 SKIP）。
- 輸出同時寫到 stdout 與工作目錄的 `wine-example-result.txt`。
- 裝置建立成功但紋理/bump 不支援時，D3D 兩支退化成純色旋轉方塊，
  並印明哪一項缺（checker texture / bump texture FAIL 或 SKIP）。

### 目前預期輸出（2026-12-22，v817 之後）

- d3d8test：Wine 內建 d3d8.dll 可載入，但 CreateDevice 在 wined3d 內 crash
  （guest address 0x0，返回位址 wined3d.dll+0xa033）——這是待修的實作缺口，
  範例會先印到 `CreateDevice probe` 行。D3D8 shim 落地後應整支 PASS。
- d3d9test：同上世代未做，預期在 CreateDevice 前後 FAIL（未實跑驗證）。
- gl12test：實跑驗證 `RESULT gl12 pass=13 fail=5 skip=1`——GL 1.1 底座 PASS，
  multitexture/3D texture FAIL（GL 1.2 未做），單紋理方塊可畫但軟體光柵很慢。
- gl1315test / dxgitest / d3d10test：世代未做，預期入口或裝置建立 FAIL/SKIP
  （未實跑驗證）。

### 編譯

每支 `.c` 自包含（不依賴 DirectX/GL header，COM vtable slot 已查證後寫死在源碼註解）：

```sh
i686-w64-mingw32-gcc -Os -s d3d8test.c -o d3d8test.exe
i686-w64-mingw32-gcc -Os -s d3d9test.c -o d3d9test.exe
i686-w64-mingw32-gcc -Os -s gl12test.c -o gl12test.exe
i686-w64-mingw32-gcc -Os -s gl1315test.c -o gl1315test.exe
i686-w64-mingw32-gcc -Os -s dxgitest.c -o dxgitest.exe
i686-w64-mingw32-gcc -Os -s d3d10test.c -o d3d10test.exe
```

裝置（DESKTOP-Q0R4M94）上沒有 32 位元 mingw runtime，現行 `.exe` 是用
freestanding 配方建的：`gcc -m32 -ffreestanding -fno-builtin -DWINE_EXAMPLE_FREESTANDING -c`
＋ `ld -mi386pe --kill-at -e __start --subsystem console`，import lib 以 dlltool
從 kernel32/user32/gdi32 的 def 產生。

## 成對範例（Wine 端對 LLVM IR 端）

`3d/cube_3d.exe [格數=120] [notext] [raw] [cpu=50]`（原始碼 `3d/cube_3d.c`，Direct3D 7）對照 `examples/llc/gpgpu/cube_cl.ll`。
角度依格號、不限速、跑完離開。`notext` 關畫面文字；`raw` 開樣板狀態讓轉接層走客體逐像素光柵（翻譯器的測試對象）。
頂點轉換由程式在客體做（雙精度）再送 XYZRHW 給裝置；兩邊 `RESULT` 的 `checksum` 必須一致。時間取 `QueryPerformanceCounter`，前 10 格算暖機。
建置：`python build_cubes.py <暫存目錄> 3d/cube_3d`。

`patterns/particles.exe [格數=60] [n=600] [cpu=20]`（原始碼 `patterns/particles.c`，共用部分 `patterns/pair_common.h`）對照 `examples/llc/patterns/particles.ll`：
粒子更新＋加法混合小四邊形；預設每格 1200 個三角形（魔法少年純特效段實測約 600–1950）。

一個指令跑全部對照（版本庫根目錄；Wine 端要先建出 worker，路徑用環境變數 `WINE_ELECTRON`、`WINE_WORKER`、`WINE_ASSETS`）：

```sh
node desktop-app/renderer/src/winewasm/wine-native/tools/pair_bench.js
```

`patterns/glide_like.exe [格數=60] [cpu=500]`（類 Glide：逐三角形 `grDrawTriangle`、頻繁切狀態；宿主端要 WebGL2，離線用 `winewasm/gfx-idiom/gl-run` 跑）與 `patterns/d3d_like.exe [格數=60] [cpu=500]`（類 Direct3D 7：逐物件矩陣、材質、混合、深度測試），對照 `examples/llc/patterns/` 同名 `.ll`，`checksum` 為頂點座標。

## 矩陣與家族覆蓋表（corpus/matrix）

```sh
# 矩陣覆蓋（.c/.exe 配對、缺 exe 清單）＋ Pattern 家族命中/近失聚合
node desktop-app/renderer/src/winewasm/wine-native/tools/matrix_coverage.js [run_log錄製檔|counters.json ...]
node desktop-app/renderer/src/winewasm/wine-native/tools/matrix_coverage.js --corpus-dir=<錄製檔目錄>
# synthetic seed（diff-test 形狀變體真跑 counters，非遊戲 corpus）
node desktop-app/renderer/src/winewasm/wine-native/tools/matrix_seed_corpus.js > seed.json
node desktop-app/renderer/src/winewasm/wine-native/tools/matrix_coverage.js seed.json
```

缺 exe 時結束碼 2（表照印）。家族 counters 吃 run_log 的「Pattern 家族命中／近失」
TSV 段或 heuristic counters JSON；無 corpus 證據的家族標「無證據」，不假裝 0%。
