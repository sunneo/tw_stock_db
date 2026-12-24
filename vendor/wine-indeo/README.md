# wine-indeo：Indeo 3／5 解碼器（wasm）

這個資料夾裡的 `indeo-<檢查碼>.wasm` 是 FFmpeg 的 `indeo3`、`indeo5` 兩個影像解碼器編成的獨立程式庫，供 Wine 執行器播放舊遊戲的影片。
執行器用到時才下載，不內嵌在執行器裡。

- **授權**：GNU LGPL 2.1 或更新版本（全文在 `COPYING.LGPLv2.1`）。沒有使用 FFmpeg 的 GPL 或 nonfree 部分。
- **來源**：FFmpeg 8.0 官方原始碼 `ffmpeg-8.0.tar.xz`（https://ffmpeg.org/releases/ ，
  SHA-256 `b2751fccb6cc4c77708113cd78b561059b6fa904b24162fa0be2d60273d27b8e`），同一資料夾附一份。
- **修改**：FFmpeg 的檔案一行未改。另加本專案自寫的 `indeo_glue.c`（記憶體、畫格緩衝、色彩轉換與對外介面；同樣以 LGPL 2.1 或更新版本提供）。
- **用到的 FFmpeg 檔案**：`libavcodec/{indeo3,indeo5,ivi,ivi_dsp,vlc,hpeldsp,mathtables}.c`、`libavutil/reverse.c` 與它們引用的標頭。
- **建置**：解開原始碼後執行 `node build.js <ffmpeg-8.0 資料夾> <輸出資料夾> [ffmpeg-8.0.tar.xz]`。
  編譯器是 `@yowasp/clang` 22.0.0-git20695-13（環境變數 `YOWASP_BUNDLE` 指向它的 `gen/bundle.js`；要用 Node 20 以上）。不需要執行 FFmpeg 的 `configure`，設定寫在 `build.js`。
- **換成自己修改的版本**：把編好的 wasm 放到能下載的網址，在終端機執行 `export WINE_INDEO_URL=<網址>` 再啟動程式即可（介面見 `indeo_glue.c` 的匯出函式）。

This software uses code of [FFmpeg](https://ffmpeg.org) licensed under the
[LGPLv2.1](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html); its source is included in this folder.
