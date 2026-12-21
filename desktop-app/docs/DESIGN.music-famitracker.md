# DESIGN.music-famitracker — FamiTracker / NSF 匯出

檔案區塊：
- `renderer/src/music/famitracker.js`（FaFamiTracker，純函式 UMD）：song→module 映射、.txt/.ftm/.nsf 寫出與 parse round-trip。
- `renderer/src/music/midi_editor_ui.js`：匯出選單加 FamiTracker .txt/.ftm、NSF。
- `renderer/src/music/midi_ui.js`：播放卡片加 FamiTracker/NSF 按鈕（Shift=.txt、Alt=.nsf）。
- `scripts/embed-code-ui.js`：embed 清單加 famitracker（MUSICFAMI/FaFamiTracker），在 midi_ui 之前。
- `renderer/src/examples/llc/gui/famitracker.ll`：內建 tracker 範例（SDL2 pattern 編輯＋即時合成）。
- `scripts/music-tests/famitracker.test.js`：映射/切分/round-trip/NSF 6502 模擬執行測試。

## 映射
FaMidi song 量化到 row 網格（預設 4 rows/beat、64 rows/pattern、speed 6、tempo=BPM）。
旋律軌依序 Pulse1/Pulse2/Triangle，多出的併入 Pulse2（同 row 取高音，Triangle 取低音）；鼓軌→Noise（音高粗映射 period index）。DPCM 無取樣占位（NSF 只寫 delta counter）。
每聲道 pattern 去重，frames 為 order 表。音符結束 row 寫 cut，避免拖音。

## 格式規格來源
- .ftm：vanilla FamiTracker 0.4.6（FILE_VER 0x0440），block 順序 PARAMS v6 / INFO v1 / HEADER v3 / INSTRUMENTS v6 / SEQUENCES v6 / FRAMES v3 / PATTERNS v5 / DPCM SAMPLES v1 / COMMENTS v1 / END。參考 SampleToNES docs/formats/famitracker.md 與 Dn-FamiTracker wiki module format（DPCM assignment 96 notes × sample/pitch/delta）。
- .txt：FamiTracker 0.4.2 text export（TITLE/AUTHOR/MACRO/INST2A03/TRACK/COLUMNS/ORDER/PATTERN/ROW）。
- .nsf：NESdev Wiki NSF header（NESM\x1a、load/init/play、NTSC 16639us、PAL 19997us、無 bankswitch/expansion）；6502 play routine 以 60Hz tick＋分數累加器推進 row，直接寫 APU $4000-$4015（pulse duty/period、triangle、noise period、DPCM delta）。

## 驗證
node scripts/music-tests/famitracker.test.js：聲道映射、pattern 切分/去重、txt/ftm round-trip、ftm block 結構、NSF header，並以迷你 6502 模擬器實際執行 init/play 驗 APU 寫入與 period 值。
未用 FamiTracker 本體開檔實測（機器上無 FamiTracker）；格式依公開規格，開檔相容性待實測。
