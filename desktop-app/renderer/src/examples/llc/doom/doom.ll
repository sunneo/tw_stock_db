; fa-llc: clang
; fa-llc-assets: https://raw.githubusercontent.com/sunneo/wspi-wasm-assets/main/doom-2/
; fa-llc-args: -iwad game/freedoom1.wad
; fa-llc-out: doom.wasm
; Doom（doomgeneric，GPL-2.0）的啟動檔：本檔不含 Doom 的程式碼，只有上面的標記。
; 第一次執行 lli 時，會從 fa-llc-assets 下載 .ll（src/）與 Freedoom 的 WAD（game/），用 wasm clang 連結後執行。
; 說明與授權見同資料夾的 README.md。
