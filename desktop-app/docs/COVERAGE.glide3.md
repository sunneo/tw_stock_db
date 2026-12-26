# Glide 3 介面涵蓋表

由 `glide3x_shim.c` 的匯出產生。「已驗」＝`glide_test.exe` 呼叫到且 27 項像素檢查全過；函式清單依公開 Glide 3 SDK，本機沒有官方 `glide.h` 可核對。
合計 92 個：部分 11、已驗 35、空實作 20、已實作、未驗 26。


| 函式 | Diablo II 匯入 | 狀態 | 說明 |
|---|---|---|---|
| `grAADrawTriangle` |  | 部分 | 畫成一般三角形（無抗鋸齒） |
| `grAlphaBlendFunction` | 是 | 已驗 |  |
| `grAlphaCombine` | 是 | 已驗 |  |
| `grAlphaControlsITRGBLighting` |  | 空實作 | 忽略 |
| `grAlphaTestFunction` |  | 已驗 |  |
| `grAlphaTestReferenceValue` |  | 已驗 |  |
| `grBufferClear` | 是 | 已驗 |  |
| `grBufferSwap` | 是 | 已驗 |  |
| `grChromakeyMode` | 是 | 已驗 |  |
| `grChromakeyValue` | 是 | 已驗 |  |
| `grClipWindow` |  | 已驗 |  |
| `grColorCombine` | 是 | 已驗 |  |
| `grColorMask` | 是 | 已實作、未驗 |  |
| `grConstantColorValue` | 是 | 已驗 |  |
| `grCoordinateSpace` | 是 | 部分 | 視窗座標已驗；裁切座標未實測 |
| `grCullMode` |  | 已實作、未驗 |  |
| `grDepthBiasLevel` |  | 已實作、未驗 |  |
| `grDepthBufferFunction` |  | 已驗 |  |
| `grDepthBufferMode` |  | 已驗 |  |
| `grDepthMask` | 是 | 已驗 |  |
| `grDepthRange` |  | 空實作 | 忽略 |
| `grDisable` |  | 空實作 | 忽略 |
| `grDisableAllEffects` |  | 已實作、未驗 |  |
| `grDitherMode` | 是 | 空實作 | 忽略（32 位元畫面不需抖色） |
| `grDrawLine` | 是 | 已實作、未驗 |  |
| `grDrawPoint` | 是 | 已實作、未驗 |  |
| `grDrawTriangle` |  | 已驗 |  |
| `grDrawVertexArray` | 是 | 已實作、未驗 |  |
| `grDrawVertexArrayContiguous` | 是 | 已驗 |  |
| `grEnable` |  | 空實作 | 忽略（抗鋸齒等模式未實作） |
| `grErrorSetCallback` |  | 空實作 | 記下，不會回呼 |
| `grFinish` | 是 | 已實作、未驗 |  |
| `grFlush` |  | 已實作、未驗 |  |
| `grFogColorValue` |  | 部分 | 未實測 |
| `grFogMode` |  | 部分 | 表格霧與頂點 alpha 霧，未實測 |
| `grFogTable` |  | 部分 | 未實測 |
| `grGet` | 是 | 已驗 |  |
| `grGetProcAddress` |  | 已驗 |  |
| `grGetString` |  | 已驗 |  |
| `grGlideGetState` |  | 已驗 |  |
| `grGlideGetVertexLayout` |  | 已實作、未驗 |  |
| `grGlideInit` | 是 | 空實作 | 無事可做 |
| `grGlideSetState` |  | 已驗 |  |
| `grGlideSetVertexLayout` |  | 已實作、未驗 |  |
| `grGlideShutdown` | 是 | 已驗 |  |
| `grLfbConstantAlpha` |  | 空實作 | 忽略 |
| `grLfbConstantDepth` |  | 空實作 | 忽略 |
| `grLfbLock` | 是 | 部分 | 顏色緩衝可讀寫；深度緩衝讀回全零、寫入丟棄；pixelPipeline 參數忽略 |
| `grLfbReadRegion` |  | 已驗 |  |
| `grLfbUnlock` | 是 | 已驗 |  |
| `grLfbWriteColorFormat` |  | 空實作 | 忽略 |
| `grLfbWriteColorSwizzle` |  | 空實作 | 忽略 |
| `grLfbWriteRegion` |  | 已驗 |  |
| `grLoadGammaTable` | 是 | 已實作、未驗 |  |
| `grQueryResolutions` |  | 已實作、未驗 |  |
| `grRenderBuffer` |  | 已實作、未驗 |  |
| `grReset` |  | 空實作 | 忽略 |
| `grSelectContext` |  | 空實作 | 只有一個環境 |
| `grSplash` |  | 空實作 | 不畫 3dfx 片頭 |
| `grSstOrigin` |  | 已實作、未驗 |  |
| `grSstSelect` | 是 | 空實作 | 只有一張卡 |
| `grSstWinClose` | 是 | 已驗 |  |
| `grSstWinOpen` | 是 | 已驗 |  |
| `grStipplePattern` |  | 空實作 | 忽略 |
| `grTexCalcMemRequired` |  | 已實作、未驗 |  |
| `grTexClampMode` |  | 已驗 |  |
| `grTexCombine` | 是 | 已驗 |  |
| `grTexDetailControl` |  | 空實作 | 忽略 |
| `grTexDownloadMipMap` | 是 | 已驗 |  |
| `grTexDownloadMipMapLevel` |  | 已實作、未驗 |  |
| `grTexDownloadMipMapLevelPartial` |  | 已實作、未驗 |  |
| `grTexDownloadTable` | 是 | 已驗 |  |
| `grTexDownloadTablePartial` |  | 已實作、未驗 |  |
| `grTexFilterMode` | 是 | 已驗 |  |
| `grTexLodBiasValue` |  | 空實作 | 忽略 |
| `grTexMaxAddress` | 是 | 已實作、未驗 |  |
| `grTexMinAddress` | 是 | 已實作、未驗 |  |
| `grTexMipMapMode` |  | 部分 | 多層貼圖未實測 |
| `grTexMultibase` |  | 空實作 | 忽略 |
| `grTexMultibaseAddress` |  | 空實作 | 忽略 |
| `grTexNCCTable` |  | 部分 | NCC 貼圖未實測 |
| `grTexSource` | 是 | 已驗 |  |
| `grTexTextureMemRequired` |  | 已驗 |  |
| `grVertexLayout` | 是 | 已驗 |  |
| `grViewport` |  | 部分 | 只在裁切座標生效，未實測 |
| `gu3dfGetInfo` |  | 部分 | 未實測 |
| `gu3dfLoad` |  | 部分 | 未實測 |
| `guFogGenerateExp` |  | 已實作、未驗 |  |
| `guFogGenerateExp2` |  | 已實作、未驗 |  |
| `guFogGenerateLinear` |  | 已實作、未驗 |  |
| `guFogTableIndexToW` |  | 已實作、未驗 |  |
| `guGammaCorrectionRGB` | 是 | 已實作、未驗 |  |
