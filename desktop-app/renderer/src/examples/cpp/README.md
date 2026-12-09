# C／C++ 範例

在終端機（/run-terminal）直接用 clang 編譯、執行。第一次用 clang 會下載工具鏈（約 27 MB）。

```sh
cd /work/examples/cpp/game
clang++ -O2 sdl2_pong.cpp -o pong && ./pong
```

其他範例照同樣寫法換檔名即可。

每個資料夾都有 Makefile：

```sh
make            # 全部編譯
make clean      # 刪掉編出來的程式（改了原始碼要先做這步）
```

| 資料夾 | 範例 |
|---|---|
| game | sdl2_pong、sdl2_piano |
| gui | gtk3_widgets、sdl2_gl_triangle、music_player、midi_player |
| gpgpu | opencl_vecadd、opencl_icd_reduce、opencl_spirv_reduce、nbody3d、nbody3d_cl、fluid3d、fluid3d_cl、interop_cl_gl |

midi_player 讀 MIDI 檔：`./midi_player /work/examples/llc/gui/demo.mid`
