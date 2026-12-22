# HOST-GRAPHICS-API：宿主（web）DDraw / D2D / D3D 接線規格

> Gage 2026-12-22 指示：「怎麼可能 d3d 也慢，理想上這個應該要優化到 0.022 吧」
> 「Host 也就是 web，應該準備好 d3d 的接線 api」「Ddraw，d2d 也是」。
> 本文件是規格 + 最小骨架（`host_graphics_api.js`），**不是已接通的加速**：
> guest shim 尚未改下指令、宿主畫布尚未接線，待批次步驟見 §7。

## 1. 問題與目標

| 場景 | 現在 | 目標 | 差距來源 |
|---|---:|---:|---|
| D3D8 旋轉貼圖凹凸方塊 640×480 | 1627 ms/幀 | 約 22 ms/幀 | guest 軟體光柵經 JIT 逐像素 |
| D3D9 同場景 | 約 3100 ms/幀 | 約 22 ms/幀 | 同上 |
| DDraw blit/present（Diablo） | convert 約 1.6 ms/幀（原生 640）+ stretch | 宿主合成近乎零拷貝 | BGRA→RGBA swizzle + 新配 buffer |
| D2D/2D 繪圖 | guest 逐像素 | 宿主 canvas/GPU 合成 | 同上 |

原則：guest shim 只下指令（狀態 + 頂點/紋理/矩形），宿主 GPU 做光柵與合成。
軟體光柵保留為退回路徑，永遠可關加速回到現行行為。

## 2. 既有宿主路徑盤點（2026-12-22 只讀確認）

| 路徑 | 現況 | 可重用 | 缺 |
|---|---|---|---|
| worker `web/worker_entry.js` onGuiFlush | BGRA→RGBA convert 後 `post({type:'gui_frame',…},[rgba.buffer])` transfer；§2.727 buffer pool 接收端已備（`gui_frame_return`，exact-size、每尺寸 4 塊/8 種尺寸）；nativeScreen 預設開（§2.721） | pool 協定、原生解析度開關 | 宿主未回傳 buffer；只送像素幀，不送繪圖指令 |
| 宿主 present（floating-assistant，r726 盤點） | `guiChain` 逐幀 await 不合併；髒矩形 `putImageData` 進 OffscreenCanvas；每幀 `createImageBitmap(全畫布)` + `host.present`；screen 固定傳 `[1024,768]` | 髒矩形貼圖近最小成本 | present 合併未做；未傳遊戲原生尺寸；未回傳 buffer |
| `renderer/src/gui/gui_render.js` paintGl | WebGL2 canvas（antialias、preserveDrawingBuffer）、glbufs/glprogs/glframe 批次、clear/blend/紋理上傳/drawArrays | **WebGL2 後端與批次形狀的現成範本** | 只服務 gui 橋的 GL 批次，未接 Wine D3D/DDraw |
| `renderer/src/uml/llvm_host.js` | OpenGL 固定管線收成頂點批次經 WebGL2 flat 程式；OpenCL 1.2 最小子集 host 實作；SDL2 renderer 形狀 | GL/OpenCL host 形狀、簽名表模式 | 只服務 lli 範例，未接 Wine guest |
| `gpgpu/core/kir_webgl2.js` | KIR→GLSL render-to-texture，`supportsWebGL2`（需 EXT_color_buffer_float）、`createDevice(gl)` 常駐裝置層、context-lost 退回 | OpenCL/KIR 計算後備、能力探測模式 | 計算核心用，非 D3D 光柵 |
| `gpgpu/core/kir_webgpu.js` | KIR→WGSL storage buffer、`createDevice(gdev)`、點精靈直畫 OffscreenCanvas 不讀回 | WebGPU 後備、免讀回呈現範本 | 同上；裝置 WebGPU adapter 可用性未驗 |
| `wine-native/winecfg_profiles.js` | JIT profile + audioGain knob（normalize 模式） | winecfg 開關的正規化/解析模式 | 繪圖加速開關未加（待批次，勿在本輪改） |
| `wine-native/web/` | worker_entry、shims、assets_loader、host_fonts | 本骨架放此目錄，與 worker 同層 | — |

結論：宿主已有 WebGL2 批次、KIR 雙後端、buffer pool 接收端、髒矩形貼圖；
缺的是「Wine guest 指令 → 宿主」的統一接線層，本規格補這一層。

## 3. 統一接線 API 形狀

訊息形狀沿用既有 gui 橋協定（worker↔host postMessage，buffer 用 transfer）：

```js
{ type: 'host_gfx', face: 'ddraw'|'d2d'|'d3d', op: '<op>', args: {...} }
{ type: 'host_gfx_present', face, surface }        // 幀邊界，可合併
{ type: 'gui_frame_return', buffer }                // 既有 §2.727，不變
```

宿主端入口（骨架 `host_graphics_api.js`，UMD、無相依、gl 注入）：

```js
const h = FaHostGraphics.createHostGraphics({ gl, webgpu, kir, accel, onPresent });
h.ddraw.* / h.d2d.* / h.d3d.*   // 便利 API，皆轉 submit(face, op, args) 保序排隊
h.flush()                        // 執行佇列；多個 present 只呈現最新（合併）
h.capabilities()                 // {accel, webgl2, webgpu, kir, backend, faces, text}
h.returnBuffer(buf) / h.takeBuffer(n)
h.setAccel(on)                   // winecfg 開關即時切換
```

後端選擇：`accel` 開且有 gl → `webgl2`（優先，GT720/Electron 可用）；
否則有 webgpu/kir → `webgpu`；否則或加速關 → `software`（退回現行 guest 軟體光柵，
指令仍記錄、計數 `fallbacks`，行為不破）。

## 4. 三個面

### 4.1 DDraw
| op | args | 宿主語意 |
|---|---|---|
| createSurface | id,w,h,format | 建宿主紋理/FBO（骨架：登記） |
| lock/unlock | id[,buffer] | lock 回傳 pool buffer + pitch；unlock 回傳 pool |
| blit | dst,src,dstRect,srcRect,flags{stretch,colorKey,alpha} | GPU quad 合成；髒矩形記入 present |
| flip / present | surface | 幀邊界，合併 |
| setPalette / setClipper | palette / rects | 狀態；palette 進 shader 查表（待接線） |

### 4.2 D2D
| op | args | 宿主語意 |
|---|---|---|
| beginDraw/endDraw | surface | 合成批次邊界 |
| fillRect / drawLine | 幾何 + color | GPU/canvas 2D |
| drawBitmap | src,dstRect,srcRect,alpha | 紋理 quad |
| drawText | text,x,y,color | **佔位**：宿主字型未接，記錄 + warning，capabilities.text=false，不假裝畫了 |
| present | surface | 髒矩形合成呈現 |

### 4.3 D3D（D3D7/8/9/10 共用形狀，差異在 guest shim 翻譯）
| op | args | WebGL2 對應 |
|---|---|---|
| createDevice | w,h | context/viewport 初始化 |
| clear | color,depth,stencil | clearColor/clearDepth/clear |
| createVertexBuffer/createIndexBuffer | id,bytes | ARRAY_BUFFER/ELEMENT_ARRAY_BUFFER（上傳待接線） |
| createTexture/uploadTexture | id,w,h[,data] | createTexture/texImage2D（骨架已接注入 gl） |
| setTexture | stage,id | activeTexture/bindTexture（待接線） |
| setRenderState | key,value（blend/depthTest/stencil/cull…） | enable/disable（骨架已接） |
| setTransform | which,matrix | uniform MVP（待接線） |
| setViewport | x,y,w,h | viewport（骨架已接） |
| drawPrimitive/drawIndexed | prim,start,count | drawArrays/drawElements（骨架已接） |
| present | surface | 合併呈現 |

## 5. 橫切語意

| 項目 | 規格 |
|---|---|
| buffer 所有權 | transfer 進宿主、宿主用完經 `gui_frame_return` 回傳；pool exact-size、每尺寸 ≤4、≤8 種尺寸（同 §2.727）；缺貨照舊 alloc，零行為差 |
| present 合併 | flush 前多個 present/flip 只呈現最新幀，`coalesced` 計數；髒矩形照收（銜接 r726 規格，宿主約 10 行待批次） |
| 原生解析度 | 宿主應傳遊戲原生尺寸（如 640×480）而非固定 1024×768；worker nativeScreen 預設開已備（§2.721） |
| winecfg 開關 | 繪圖加速預設開、filter 種類/強度可調、關閉退回原呈現（Gage 2026-12-22 14:00）；3D 化 experimental 預設關，不擋加速 |
| 能力探測/退回 | capabilities() 明示後端；context lost / 無 WebGL2 / 加速關 → software 退回並計數，不靜默錯畫（比照 kir_webgl2 模式） |
| 順序 | submit 保序（seq），flush 依序執行；未知面拒收回 error |

## 6. 驗收：與 examples/llc/gpgpu 對照組的關係

對照組（另一支工作進行中）：同場景旋轉貼圖凹凸方塊，640×480、固定幀數印 PERF，
五支：`cube_d2d.ll`、`cube_d3d.ll`、`cube_ogl.ll`、OpenCL 版、KIR 版。
本 API 的驗收就是同場景經宿主接線的 PERF 朝 **22 ms/幀** 收斂：

| 階段 | 量法 | 通過線 |
|---|---|---|
| 對照組基線 | 五支 PERF ms/幀 | 記錄各路徑現況（ogl/opencl/kir 應接近 GPU 速度） |
| D3D 接線後 | d3d8test/d3d9test 同場景 PERF | 由 1627/3100 ms/幀 降至 ≤ 約 22 ms/幀 量級 |
| DDraw 接線後 | Diablo town median + convert/stretch 計數 | convert 近零、town median 不回歸 |
| D2D 接線後 | cube_d2d 同場景 PERF | ≤ 約 22 ms/幀 量級 |
| 退回 | 加速關 / 無 WebGL2 各跑一臂 | 畫面正確、秒數回到軟體基線 |

## 7. 待批次（有序，每步驗收；本輪不硬接）

| # | 步驟 | 驗收 |
|---|---|---|
| 1 | 宿主 present 合併 + buffer 回傳 + 傳原生尺寸（floating-assistant，r726 規格） | poolHit>0、coalesced 計數、Diablo convert/幀下降 |
| 2 | 宿主建立/共用 WebGL2 canvas context，注入 createHostGraphics；winecfg 繪圖加速開關接線（預設開） | capabilities().backend='webgl2'，關閉退回 software 畫面不破 |
| 3 | guest d3d8/d3d9 shim 改下指令（頂點/索引/紋理上傳、狀態、draw）取代軟體光柵，軟體路徑保留退回 | d3d8test/d3d9test 畫面正確 + PERF 朝 22ms/幀 |
| 4 | DDraw shim blit/flip/palette 改下指令；lock 走 pool buffer | Diablo 全流程畫面/聲音不回歸、town median |
| 5 | D2D 面接宿主 2D 合成；drawText 接宿主字型後才把 capabilities.text 改 true | cube_d2d PERF + 文字截圖 |
| 6 | OpenGL shim 同法接宿主（gl 批次已有範本）；WebGPU/KIR 後備在 adapter 可用時啟用 | gl1315test PERF、退回臂正確 |
| 7 | filter（winecfg 可調）與 3D 化 experimental（預設關） | 開關 A/B、預設行為不變 |

## 8. 骨架現況（誠實標明）

`host_graphics_api.js` 已實作：三面指令佇列/保序、狀態機、能力探測與退回、
present 合併、buffer pool、注入 gl 的 clear/viewport/render-state/紋理上傳/draw 呼叫。
未實作：guest shim 下指令、宿主畫布/context 共用、頂點資料上傳與 shader、
palette 查表、D2D 文字、filter。骨架不是已接通的 D3D 加速。
