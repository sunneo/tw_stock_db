# LLVM IR（llc）範例

這些是手寫的 LLVM IR（`.ll`，不透明指標寫法，LLVM 15 以上），呼叫 **SDL2、OpenGL、GTK3、OpenCL** 的 C API。**同一份 `.ll` 兩邊都能跑**：

## ① 在 run terminal（或 job_run）裡直接跑

    cd examples/llc
    lli game/sdl2_pong.ll          # 乒乓球（SDL2）：w/s、方向鍵、滑鼠；第一個參數＝跑幾幀後離開
    lli gui/gtk3_widgets.ll        # GTK3 widget；參數 3＝自己按 3 次按鈕後離開
    lli gui/sdl2_gl_triangle.ll    # SDL2＋OpenGL 三角形：滑鼠左鍵拖曳旋轉、滾輪縮放
    lli doom/doom.ll               # Doom（doomgeneric，GPL-2.0）：啟動檔；第一次下載資產（clang 路線），說明見 doom/README.md

IR 裡 `declare` 了 SDL2／OpenGL／GTK3／printf 的函式、又沒有自己定義，編譯器就把它們編成 wasm 匯入（模組 `env`），由 `uml/llvm_host.js` 用 JS 實作：
視窗、畫布、鍵盤、滑鼠經 GUI 橋接（跟 python 的 `gui`／`pygame`／`gl3d`、node 的 `gui` 同一套協定）；OpenGL 固定管線收成頂點批次，在 WebGL2 畫布上用 `flat` 程式畫；
會等事件的函式（`SDL_Delay`、`SDL_PollEvent`、`SDL_RenderPresent`、`gtk_main`）用 JSPI 暫停 wasm，不會卡住頁面（需要 Chrome／Edge 137 以上或桌面版）。
程式結束或 Ctrl+C 會收掉它開的視窗。

編譯器為此新增：`i16`（wasm 無 i16，映射 i32 暫存器＋`load16_u`／`store16`，S16 音訊樣本用）、`float`（f32）、`fpext`／`fptrunc`、可變參數呼叫（`call i32 (ptr, ...) @printf(...)`，額外引數放進 8 位元組對齊的緩衝區）、函式指標當值（只能傳給主機函式當回呼，不能在 wasm 裡間接呼叫）、`main(argc, argv)`。
**仍然不支援**：`phi`（用 alloca／load／store）、定義可變參數函式、wasm 內的間接呼叫。全域陣列的初始值支援整數與浮點的一維陣列（`[i32 1, i32 2]`）。
**音訊**：SDL 的音訊裝置對應頁面端的一個串流（`gui.audio` 的 `stream_*`，見 `DESIGN.pygame-opengl-standard.md`「音訊」）；裝置一開始是暫停的（SDL 的規則）、`SDL_PauseAudioDevice(dev, 0)` 才開始播；暫停時新資料先留著、繼續才排程（暫停中已排程的不會倒回）。callback 模式需要主機在 wasm 記憶體配置緩衝區，目前辦不到。簽名要跟 C 原型一致（`SDL_SetRenderDrawColor` 的 `Uint8` 是 `i8`；`snprintf` 的 `size_t` 可以是 `i32` 或 `i64`；GTK 的 `g_signal_connect_data` 回傳值宣告成 `i32`）；宣告了沒實作的函式，檢查階段會明確說「沒有實作」。

| 檔案 | 表現方式 | 實作範圍 |
|---|---|---|
| `game/sdl2_piano.ll` | SDL2 音訊＋影像＋鍵盤：8 鍵小鋼琴（A S D F G H J K），方波 PCM 經 `SDL_QueueAudio` | `SDL_OpenAudioDevice／QueueAudio／GetQueuedAudioSize／ClearQueuedAudio／PauseAudioDevice／CloseAudioDevice`、`SDL_OpenAudio／PauseAudio／CloseAudio`；**只支援佇列模式**（`SDL_AudioSpec` 的 callback 要是 NULL，否則回 0 並說明）；格式 U8、S8、U16LSB、S16LSB、S32LSB、F32LSB，1 或 2 聲道；第一個參數＝自動彈奏並跑幾幀 |
| `game/sdl2_pong.ll` | SDL2：視窗、渲染器、填色矩形、鍵盤、滑鼠、計時 | `SDL_Init／CreateWindow／CreateRenderer／SetRenderDrawColor／RenderClear／RenderFillRect／RenderDrawRect／RenderDrawLine／RenderDrawPoint／RenderPresent／PollEvent（QUIT、KEYDOWN／UP、MOUSEMOTION、MOUSEBUTTONDOWN／UP、MOUSEWHEEL）／Delay／GetTicks`；一幀最多 200 道繪圖指令（橋接上限） |
| `gui/gtk3_widgets.ll` | GTK3 widget：視窗、盒子、標籤、輸入框、勾選框、按鈕、進度條、訊號、計時器 | `gtk_init／window／box／label／entry／button／check_button／progress_bar／container_add／widget_show_all／main／main_quit／g_signal_connect_data（clicked、changed、toggled、destroy、delete-event）／g_timeout_add` |
| `gui/sdl2_gl_triangle.ll` | SDL2＋OpenGL 固定管線 | `SDL_GL_CreateContext／SwapWindow`、`glBegin／End／Vertex2f／3f／Color3f／4f`、矩陣（`glMatrixMode／LoadIdentity／Push／Pop／Translatef／Rotatef／Scalef／Ortho／Frustum／gluPerspective`）、`glClearColor／Clear／Enable(DEPTH_TEST)`；沒有光照、紋理、著色器 |
| `gpgpu/nbody3d.ll` | 照 Python 版（sdlmm/exams/nbody3d.c）：`lli nbody3d.ll [N=3072] [LOOP] [frames]`；O(N²) 引力、加法混色發光點精靈、HUD 點陣字（7×13）、滑桿；拖曳旋轉、滾輪縮放、空白暫停、R 重置、C 追蹤 | `glBlendFunc`、`glPointParameterfv`、`gluLookAt`、`gluPerspective`；**計算在 wasm 的 CPU 上**（GPU 按鈕要等 OpenCL 墊片）。**推薦改跑 `gpgpu/nbody3d_cl.ll`**（OpenCL 版，預設 GPU；GPU 不可用時自動退回 CPU 並在狀態行說明）。|
| `gpgpu/nbody3d_cl.ll` | **推薦**：nbody3d 的 OpenCL 版（由 `_gen/_gen_nbody3d_cl.py` 產生，與 CPU 版同一份物理與畫面）。預設在 GPU（OpenCL 核心，WebGL2 後端）；按 CPU／GPU 按鈕切換計算來源；GPU 不可用時自動退回 CPU，狀態行會寫出原因。整個物理步留在裝置上（速度不回傳主機）。 |
| `gpgpu/fluid3d.ll` | 照 Python 版（fluid3d.py）：1000 顆 SPH（H=0.1、ρ0=1000、K=200、μ=3、dt=0.003、反射牆），依速度上色的球形點精靈＋外框＋資訊列；拖曳旋轉、滾輪縮放、空白＝晃一下、P 暫停、R 重置 | `glPointSize`、`gluPerspective`、`glOrtho`；**計算在 wasm 的 CPU 上**（GPU 要等 OpenCL 墊片） |
| `gpgpu/fluid3d_cl.ll` | fluid3d 的 OpenCL 版（由 `_gen/_gen_fluid3d_cl.py` 產生）：密度與力用 OpenCL 核心（float32），預設 GPU；底部 CPU／GPU 按鈕切換（選中是綠色）；GPU 不可用時自動退回 CPU，狀態行寫出原因。`fluid3d.ll` 維持純 CPU 版。 |
| `gpgpu/interop_cl_gl.ll` | **OpenCL 與 OpenGL 的標準互通**（`cl_khr_gl_sharing`）：OpenCL 核心每幀把 N 個點的位置寫進與 OpenGL 共享的頂點緩衝區，`glDrawArrays(GL_POINTS)` 直接畫；`lli interop_cl_gl.ll [點數=4096] [幀數]`，結束時印 `interop OK frames=… n=… checksum=…`。**完全是標準呼叫**（`glGenBuffers／BindBuffer／BufferData／VertexPointer／DrawArrays`、`clCreateFromGLBuffer／clEnqueueAcquireGLObjects／clEnqueueReleaseGLObjects`），給你抄用與驗證；加速不用你改寫——框架在執行期看到「共享緩衝區由 WebGPU 核心寫入、再 `glDrawArrays(GL_POINTS)` 加法混合畫出」就跳過讀回直接畫，條件不吻合（光照、紋理、其他屬性、非 WebGPU 後端）退回「Release 時把內容交給 GL」的標準語意，像素相同。 |
| `gui/music_player.ll` | 音樂盒：內建〈歡樂頌〉即時合成（方波／三角／正弦），兩個八度的琴鍵與進度；空白暫停、↑↓速度、1 2 3 波形、R 從頭 | `SDL_QueueAudio` 佇列模式；`pow／floor／sin`；合成的音高用 FFT 驗證（E4 量到 330.8 Hz） |
| `gui/midi_player.ll` | MIDI 播放器：在 IR 裡解析標準 MIDI（SMF 0／1、變長時間、running status、tempo 表），12 聲部正弦合成，捲動的 piano roll | **檔案**：`lli gui/midi_player.ll gui/demo.mid`（用 `fopen／fread` 讀終端機沙盒，`/mnt/<名稱>` 也行）；參數 `-` 或不給＝內嵌示範曲；第二個參數＝跑幾幀後離開 |
| `gui/famitracker.ll` | 內建 FamiTracker：NES 2A03 五聲道（Pulse1/Pulse2/Triangle/Noise/DPCM 占位）64 row pattern 編輯，方向鍵移動、Z/Q 鍵盤列輸入音符、空白播放/暫停、+/- 速度。**啟動不自動播放**（畫面標 `SONG:` 曲名＋PAUSED，按空白才播）；`lli gui/famitracker.ll [song.txt] [幀數]` 開 FamiTracker .txt 文字格式（只取第一個 PATTERN，TITLE 顯示為曲名，沒 TITLE 用檔名），沒給檔案是內建 demo（C 大調琶音）；純數字參數＝跑幾幀（測試慣例） | SDL2 佇列音訊即時合成方波（duty 0.5/0.25）/三角波/noise；匯出 .txt/.ftm/.nsf 走 musiclib `FaFamiTracker` |
| `gpgpu/opencl_vecadd.ll` | OpenCL：執行時編譯核心字串、buffer、NDRange、讀回驗證 | **CPU 後備**（`llvm_host.js` 的 OpenCL 墊片）：run terminal／job 內可跑，`lli opencl_vecadd.ll [N]` 印 `vadd OK`；真機器有驅動時同一份 IR 也能跑。限制見 `DESIGN.run-terminal.md` §21 |
| `gpgpu/opencl_icd_reduce.ll` | OpenCL：`__local`＋`barrier` 的樹狀歸約（4 個工作群各 64 個 float）。第一行註解 `; fa-opencl: icd` 讓 cl* 呼叫改走 ICD 載入器（完整 OpenCL C；預設墊片不支援 `__local`） | **ICD 模式**（`llvm_cl_icd.js`；見 DESIGN.pyopencl.md §12）：run terminal 內可跑；真機器照常連結 libOpenCL |
| `gpgpu/opencl_spirv_reduce.ll` | OpenCL：同一個歸約核心，但核心是 **SPIR-V**（`clCreateProgramWithIL`），不經 OpenCL C 前端。SPIR-V 位元組內嵌（`scripts/gen-spv-ll.js` 產生） | **ICD 模式**（`; fa-opencl: icd`）；真機器要支援 OpenCL 2.1+ 的驅動 |
| `gpgpu/cube_d2d.ll` | 對照組 D2D：640x480 旋轉棋盤貼圖+凹凸光照方塊面，SDL2 renderer 16x12 磚填色（192 rect/幀），`lli cube_d2d.ll [frames=120]` 印 `PERF/RESULT` | llc host 無 Direct2D API，用 SDL2 renderer 2D 路徑等價對照；目標 0.022s/幀（22ms），實測以 PERF 行為準 |
| `gpgpu/cube_d3d.ll` | 對照組 D3D 等價：頂點旋轉/投影+棋盤貼圖+凹凸光照寫入 640x480 render target，`lli cube_d3d.ll [frames=120]`；pattern 置換版（背景列常數 i64 span fill、邊函數解 span 只著色面內約 39% 像素、u/v/light 增量插值、fptosi 取代 floor()） | **不是真 D3D API**（llc host 無 Direct3D 入口）；離屏 Present=讀回 checksum。node host 實跑約 4.6–7.8ms/幀（舊逐像素版約 82–90ms/幀），低於 nbody3d_cl 約 22ms/幀基準；checksum 與舊版差 -240/120 幀（增量插值捨入，抽樣像素差 ≤6/307200、通道差 ≤1，邊界像素偶有翻轉） |
| `gpgpu/cube_ogl.ll` | 對照組 OpenGL：SDL2+OpenGL 固定管線真方塊（6 面 4x4 細分、192 三角形、頂點色棋盤+凹凸），`lli cube_ogl.ll [frames=120]` | host 無紋理 API（無 glTexCoord），故頂點色而非紋理取樣；WebGL2 批次呈現 |
| `gpgpu/cube_opencl.ll` | OpenCL 版：標準 OpenCL C 二維 NDRange 逐像素著色、uchar RGB 輸出，`lli cube_opencl.ll [frames=120]` | 刻意不在 KIR 子集內；核心非 wasm CPU，框架內二維 NDRange 走 host JS 墊片（backend=2），真 GPU 需原生 libOpenCL/ICD（未驗證）；離屏 buffer、最後讀回 checksum |
| `gpgpu/cube_kir.ll` | KIR 對等版：同一核心寫在 KIR 子集（一維、float 只寫 buffer、無 __local/barrier），經 OpenCL 前端→KIR→WebGPU/WebGL2 派送，印 `BACKEND` 實際後端 | KIR 無獨立 llc API，入口就是 OpenCL 前端翻譯；核心非 wasm CPU，Electron 走 WebGPU(3)/WebGL2(1)/JS 墊片(2)，node 無掛鉤為 JS 墊片(2)、注入 runJs 的 code=1 為 harness 誤標；`fa_cl_backend()` 為框架專屬查詢，真機器 libOpenCL 無此函式 |
| `gpgpu/cube_cl.ll` | `wine/3d/cube_3d.exe` 的**對照組**（由 `_gen/_gen_cube_cl.py` 產生）：640x480 565、36 頂點（雙精度，運算順序與 Wine 端逐位元相同，`checksum` 必須一致）、64x64 材質、HUD。`lli cube_cl.ll [格數=120] [notext] [wasm] [cpu=50] [dump]`：預設用 OpenCL 核心光柵，`wasm` 改用 IR 直接寫的光柵（OpenCL 不可用時自動退回並印原因）；印 `PERF`（`raster=`、`backend=` 為實際後端）與 `RESULT` | 主機函式庫沒有整張畫面送出的介面，畫面只留在記憶體（OpenCL 路含每格讀回）；KIR 快路徑不收此核心，走 JS 墊片（backend=2） |
| `patterns/scene3d_overlay2d.ll` | `wine/patterns/scene3d_overlay2d.exe` 的對照組（`_gen/_gen_scene.py` 產生）：100 個旋轉貼圖四邊形後疊半透明面板與色鍵圖塊；`noread` 不讀回 | 光柵是 IR 直接寫 |
| `patterns/glide_like.ll` | `wine/patterns/glide_like.exe` 的對照組（`_gen/_gen_like.py` 產生）：300 個旋轉四邊形（600 三角形），每 2 個四邊形切一次狀態（頂點色／貼圖乘頂點色／半透明） | 等價而非真的 Glide；光柵是 IR 直接寫，Wine 端走顯示卡，整格倍數不能當翻譯器倍數 |
| `patterns/d3d_like.ll` | `wine/patterns/d3d_like.exe` 的對照組（`_gen/_gen_like.py` 產生）：200 個物件各自乘 4x4 矩陣、切材質與混合、深度測試 | 等價而非真的 Direct3D；光柵是 IR 直接寫 |
| `patterns/scan_fill.ll` | 替換核心範例（匯入記憶體、具名匯出）：搜尋與填色 | 沒有進入點，用 `uml/llvm_kernel.test.js` 跑 |
| `patterns/particles.ll` | `wine/patterns/particles.exe` 的對照組（由 `_gen/_gen_particles.py` 產生）：粒子更新（雙精度，`checksum` 與 Wine 端一致）＋16x16 貼圖四邊形加法混合。`lli particles.ll [格數=60] [n=600] [cpu=20]` | 光柵是 IR 直接寫（沒有 OpenCL 版）；畫面只留在記憶體 |

## ② 在真機器上編成原生執行檔

    llc -filetype=obj -relocation-model=pic game/sdl2_pong.ll -o pong.o
    clang pong.o -o pong $(sdl2-config --libs)            # 或 gcc；GTK 用 pkg-config --libs gtk+-3.0；GL 加 -lGL；OpenCL 加 -lOpenCL

驗證現況：原生（llvmlite 編成物件檔、gcc 連結）pong、GTK3、GL 在 Xvfb 實跑通過（SDL2 在無頭環境要設 `SDL_IM_MODULE=none`，否則初始化輸入法就段錯誤，純 C 也一樣）；
wasm 版在真 Electron 驗證（`scripts/eval/llc_host.eval.js`）：pong 開視窗、注入鍵盤與滑鼠、截圖、跑完 150 幀；GTK3 的輸入／勾選／點擊讓標籤更新、關視窗後程式結束；GL 視窗與滑鼠事件、跑完 400 幀。
**沒驗證**：OpenGL 的畫面內容在 wasm 版（只確認沒有 trap 與 glerror）、真 GPU、網頁版、影片（沒有範例）、實際聽到聲音（驗證環境沒有音訊輸出裝置，只驗證到頁面的串流與排程）。

## 檔案系統（stdio）

`lli` 跑的程式可以用 `fopen／fclose／fread／fwrite／fgets／fputs／fgetc／fputc／fseek／ftell／rewind／feof／fflush／remove／rename／access`，接到**這個終端機的沙盒檔案系統**（相對路徑從目前目錄起算；`/mnt/<名稱>` 是即時的 File Access Point 檔案系統，程式結束時寫回）。
開啟時整個檔案讀進記憶體；寫入在 `fclose／fflush`／程式結束時才寫回。`size_t`、`long` 在 x86_64 的 IR 宣告成 `i64`、wasm32 宣告成 `i32`，兩種都收。
注意：`/mnt/<名稱>` 要先被指令提到過才會掛載（例如先 `ls /mnt/<名稱>`）；程式內自己組出的 `/mnt` 路徑不會觸發掛載。

## 範例的產生器

`_gen/_irb.py` 是一個極小的 IR 產生器（運算子重載的 `V`、變數、迴圈、if；不是編譯器），`_gen/_gen_*.py` 用它寫出上面的 `.ll`（輸出是普通的 `.ll`，原生與 wasm 都能用）。改範例請改產生器再重新產生。
（教訓：產生器曾在 `+=` 時多算了一個除法，原生編譯器最佳化掉了，但我們的 wasm 編譯器照單全收，除數是 0 就 trap——原生通過不代表 wasm 沒問題，所以每個範例兩邊都要驗。）
