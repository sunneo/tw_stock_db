; FamiTracker 範例（SDL2 pattern 編輯＋即時合成）：NES 2A03 五聲道（Pulse1/Pulse2/Triangle/Noise/DPCM 占位），64 row pattern。
; 方向鍵移動游標；Z 鍵盤列/Q 鍵盤列輸入音符（tracker 慣例）；Backspace/Delete 清除；空白播放/暫停；+/- 速度；Esc 離開。
; 用法：lli famitracker.ll [song.txt] [跑幾幀]——第一個參數是 FamiTracker .txt 文字格式檔（fopen 讀沙盒或 /mnt/<名稱>，只取第一個 PATTERN 的 64 row）；純數字則當跑幾幀（舊測試慣例）。沒給檔案＝內建 demo（C 大調琶音）。
; 啟動不自動播放（畫面標 SONG: 曲名與 PAUSED），按空白才播，開檔後也一樣。匯出 .txt/.ftm/.nsf 走 musiclib 的 FaFamiTracker（renderer/src/music/famitracker.js）。
target triple = "x86_64-pc-linux-gnu"

declare i32 @SDL_SetRenderDrawColor(ptr, i8, i8, i8, i8)
declare i32 @SDL_RenderFillRect(ptr, ptr)
declare i32 @SDL_Init(i32)
declare void @SDL_Quit()
declare ptr @SDL_CreateWindow(ptr, i32, i32, i32, i32, i32)
declare ptr @SDL_CreateRenderer(ptr, i32, i32)
declare i32 @SDL_PollEvent(ptr)
declare i32 @SDL_RenderClear(ptr)
declare void @SDL_RenderPresent(ptr)
declare void @SDL_Delay(i32)
declare void @SDL_DestroyRenderer(ptr)
declare void @SDL_DestroyWindow(ptr)
declare i32 @SDL_OpenAudioDevice(ptr, i32, ptr, ptr, i32)
declare void @SDL_PauseAudioDevice(i32, i32)
declare i32 @SDL_QueueAudio(i32, ptr, i32)
declare i32 @SDL_GetQueuedAudioSize(i32)
declare void @SDL_CloseAudioDevice(i32)
declare double @pow(double, double)
declare i32 @atoi(ptr)
declare ptr @fopen(ptr, ptr)
declare i64 @fread(ptr, i64, i64, ptr)
declare i32 @fclose(ptr)
declare i32 @printf(ptr, ...)

@.title = private constant [22 x i8] c"FAMITRACKER 2A03\00\00\00\00\00\00"
@.help = private constant [47 x i8] c"SPACE PLAY  ARROWS MOVE  Z/Q ROW NOTE  DEL CLR\00"
@.ch0 = private constant [7 x i8] c"PULSE1\00"
@.ch1 = private constant [7 x i8] c"PULSE2\00"
@.ch2 = private constant [9 x i8] c"TRIANGLE\00"
@.ch3 = private constant [6 x i8] c"NOISE\00"
@.ch4 = private constant [5 x i8] c"DPCM\00"
@.names = private constant [36 x i8] c"C-C#D-D#E-F-F#G-G#A-A#B-\00\00\00\00\00\00\00\00\00\00\00\00"
@.fmt = private constant [34 x i8] c"frames=%d samples=%d bpm=%d ok\0A\00\00\00"
@hud_font = private constant [1235 x i32] [i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 20, i32 20, i32 20, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 10, i32 20, i32 63, i32 20, i32 20, i32 126, i32 40, i32 40, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 28, i32 40, i32 40, i32 28, i32 10, i32 10, i32 60, i32 8, i32 8, i32 0, i32 0, i32 0, i32 48, i32 72, i32 50, i32 4, i32 24, i32 46, i32 10, i32 14, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 32, i32 32, i32 48, i32 74, i32 70, i32 98, i32 62, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 8, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 8, i32 8, i32 16, i32 16, i32 16, i32 16, i32 8, i32 8, i32 8, i32 0, i32 0, i32 0, i32 16, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 16, i32 0, i32 0, i32 0, i32 0, i32 8, i32 42, i32 28, i32 28, i32 42, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 8, i32 126, i32 8, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 8, i32 16, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 2, i32 4, i32 4, i32 8, i32 8, i32 16, i32 16, i32 32, i32 32, i32 0, i32 0, i32 0, i32 0, i32 28, i32 38, i32 34, i32 34, i32 42, i32 34, i32 38, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 56, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 62, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 38, i32 2, i32 4, i32 8, i32 16, i32 32, i32 62, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 38, i32 6, i32 24, i32 6, i32 2, i32 38, i32 60, i32 0, i32 0, i32 0, i32 0, i32 0, i32 12, i32 12, i32 20, i32 36, i32 36, i32 62, i32 4, i32 4, i32 0, i32 0, i32 0, i32 0, i32 0, i32 60, i32 32, i32 32, i32 60, i32 6, i32 2, i32 6, i32 60, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 48, i32 32, i32 60, i32 34, i32 34, i32 34, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 62, i32 4, i32 4, i32 4, i32 8, i32 8, i32 16, i32 16, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 34, i32 34, i32 28, i32 38, i32 34, i32 34, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 38, i32 34, i32 38, i32 58, i32 2, i32 4, i32 60, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 8, i32 0, i32 0, i32 8, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 8, i32 0, i32 0, i32 8, i32 8, i32 16, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 2, i32 28, i32 96, i32 24, i32 6, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 126, i32 0, i32 126, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 96, i32 28, i32 2, i32 28, i32 96, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 60, i32 6, i32 4, i32 8, i32 8, i32 8, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 34, i32 66, i32 78, i32 82, i32 82, i32 78, i32 32, i32 32, i32 30, i32 0, i32 0, i32 0, i32 8, i32 24, i32 20, i32 20, i32 36, i32 62, i32 34, i32 66, i32 0, i32 0, i32 0, i32 0, i32 0, i32 60, i32 34, i32 34, i32 60, i32 34, i32 34, i32 34, i32 60, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 50, i32 32, i32 32, i32 32, i32 32, i32 50, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 56, i32 36, i32 34, i32 34, i32 34, i32 34, i32 36, i32 60, i32 0, i32 0, i32 0, i32 0, i32 0, i32 62, i32 32, i32 32, i32 62, i32 32, i32 32, i32 32, i32 62, i32 0, i32 0, i32 0, i32 0, i32 0, i32 62, i32 32, i32 32, i32 62, i32 32, i32 32, i32 32, i32 32, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 34, i32 32, i32 32, i32 38, i32 34, i32 34, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 34, i32 34, i32 62, i32 34, i32 34, i32 34, i32 34, i32 0, i32 0, i32 0, i32 0, i32 0, i32 62, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 62, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 4, i32 4, i32 4, i32 4, i32 4, i32 36, i32 56, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 36, i32 40, i32 56, i32 40, i32 36, i32 38, i32 34, i32 0, i32 0, i32 0, i32 0, i32 0, i32 32, i32 32, i32 32, i32 32, i32 32, i32 32, i32 32, i32 62, i32 0, i32 0, i32 0, i32 0, i32 0, i32 98, i32 102, i32 86, i32 90, i32 74, i32 66, i32 66, i32 66, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 50, i32 50, i32 42, i32 42, i32 42, i32 38, i32 38, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 38, i32 34, i32 34, i32 34, i32 34, i32 38, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 60, i32 34, i32 34, i32 34, i32 60, i32 32, i32 32, i32 32, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 38, i32 34, i32 34, i32 34, i32 34, i32 38, i32 28, i32 4, i32 0, i32 0, i32 0, i32 0, i32 60, i32 38, i32 34, i32 38, i32 56, i32 36, i32 34, i32 34, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 36, i32 32, i32 48, i32 12, i32 2, i32 34, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 126, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 34, i32 34, i32 34, i32 34, i32 34, i32 34, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 98, i32 34, i32 34, i32 36, i32 20, i32 20, i32 24, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 65, i32 66, i32 74, i32 90, i32 58, i32 54, i32 54, i32 36, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 52, i32 20, i32 8, i32 24, i32 20, i32 34, i32 98, i32 0, i32 0, i32 0, i32 0, i32 0, i32 98, i32 38, i32 20, i32 24, i32 8, i32 8, i32 8, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 62, i32 2, i32 4, i32 8, i32 8, i32 16, i32 32, i32 62, i32 0, i32 0, i32 0, i32 0, i32 28, i32 16, i32 16, i32 16, i32 16, i32 16, i32 16, i32 16, i32 16, i32 28, i32 0, i32 0, i32 0, i32 0, i32 32, i32 32, i32 16, i32 16, i32 8, i32 8, i32 4, i32 4, i32 2, i32 0, i32 0, i32 0, i32 24, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 24, i32 0, i32 0, i32 0, i32 0, i32 24, i32 20, i32 34, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 16, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 60, i32 2, i32 62, i32 34, i32 38, i32 58, i32 0, i32 0, i32 0, i32 0, i32 32, i32 32, i32 32, i32 60, i32 34, i32 34, i32 34, i32 34, i32 60, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 30, i32 48, i32 32, i32 32, i32 48, i32 30, i32 0, i32 0, i32 0, i32 0, i32 2, i32 2, i32 2, i32 26, i32 38, i32 34, i32 34, i32 38, i32 26, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 34, i32 62, i32 32, i32 32, i32 30, i32 0, i32 0, i32 0, i32 0, i32 14, i32 8, i32 8, i32 62, i32 8, i32 8, i32 8, i32 8, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 26, i32 38, i32 34, i32 34, i32 38, i32 26, i32 4, i32 60, i32 0, i32 0, i32 32, i32 32, i32 32, i32 60, i32 38, i32 34, i32 34, i32 34, i32 34, i32 0, i32 0, i32 0, i32 0, i32 8, i32 0, i32 0, i32 56, i32 8, i32 8, i32 8, i32 8, i32 62, i32 0, i32 0, i32 0, i32 0, i32 8, i32 0, i32 0, i32 24, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 56, i32 0, i32 0, i32 32, i32 32, i32 32, i32 38, i32 44, i32 56, i32 44, i32 36, i32 34, i32 0, i32 0, i32 0, i32 0, i32 48, i32 16, i32 16, i32 16, i32 16, i32 16, i32 16, i32 8, i32 14, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 54, i32 42, i32 42, i32 42, i32 42, i32 42, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 60, i32 38, i32 34, i32 34, i32 34, i32 34, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 38, i32 34, i32 34, i32 38, i32 28, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 60, i32 34, i32 34, i32 34, i32 34, i32 60, i32 32, i32 32, i32 0, i32 0, i32 0, i32 0, i32 0, i32 26, i32 38, i32 34, i32 34, i32 38, i32 26, i32 2, i32 2, i32 0, i32 0, i32 0, i32 0, i32 0, i32 30, i32 16, i32 16, i32 16, i32 16, i32 16, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 28, i32 32, i32 48, i32 12, i32 6, i32 60, i32 0, i32 0, i32 0, i32 0, i32 0, i32 16, i32 16, i32 62, i32 16, i32 16, i32 16, i32 16, i32 14, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 34, i32 34, i32 34, i32 38, i32 26, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 34, i32 36, i32 20, i32 24, i32 24, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 65, i32 66, i32 42, i32 58, i32 58, i32 52, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 20, i32 24, i32 24, i32 20, i32 34, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 34, i32 34, i32 20, i32 20, i32 24, i32 8, i32 24, i32 48, i32 0, i32 0, i32 0, i32 0, i32 0, i32 62, i32 4, i32 8, i32 16, i32 16, i32 62, i32 0, i32 0, i32 0, i32 0, i32 12, i32 8, i32 8, i32 8, i32 48, i32 8, i32 8, i32 8, i32 8, i32 12, i32 0, i32 0, i32 0, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 8, i32 0, i32 0, i32 48, i32 8, i32 8, i32 8, i32 4, i32 8, i32 8, i32 8, i32 8, i32 48, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 48, i32 78, i32 0, i32 0, i32 0, i32 0]
@pat_init = private constant [320 x i32] [i32 72, i32 64, i32 48, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 79, i32 67, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 81, i32 69, i32 45, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 79, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 67, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 74, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 72, i32 64, i32 41, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 79, i32 67, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 84, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 79, i32 72, i32 43, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 74, i32 71, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 72, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 72, i32 64, i32 48, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 79, i32 67, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 81, i32 69, i32 45, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 79, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 67, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 74, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 72, i32 64, i32 41, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 79, i32 67, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 84, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 79, i32 72, i32 43, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 76, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 74, i32 71, i32 0, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 72, i32 0, i32 0, i32 13, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0]
@pat = global [320 x i32] zeroinitializer
@phase = global [5 x double] zeroinitializer
@active = global [5 x i32] zeroinitializer
@filebuf = global [65536 x i8] zeroinitializer
@songtitle = global [64 x i8] c"DEMO C-MAJOR ARP\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00"
@songlen = global i32 16
@.songlbl = private constant [7 x i8] c"SONG: \00"
@.paused = private constant [7 x i8] c"PAUSED\00"
@.playing = private constant [8 x i8] c"PLAYING\00"
@.rb = private constant [3 x i8] c"rb\00"
@.openerr = private constant [16 x i8] c"cannot open %s\0A\00"
@.parseerr = private constant [30 x i8] c"not a FamiTracker .txt: %s\0A\00"
@.kwtitle = private constant [6 x i8] c"TITLE\00"
@.kwpat = private constant [8 x i8] c"PATTERN\00"
@.kwrow = private constant [4 x i8] c"ROW\00"

define void @hud_text(ptr %ren, i32 %x, i32 %y, ptr %s, i32 %n, i8 %r, i8 %g, i8 %b) {
entry:
  %rc = alloca [4 x i32], align 4
  %row = alloca i32
  %xi = alloca i32
  %st = alloca i32
  %w = mul i32 %n, 7
  %cr = call i32 @SDL_SetRenderDrawColor(ptr %ren, i8 %r, i8 %g, i8 %b, i8 -1)
  store i32 0, ptr %row
  br label %rowloop
rowloop:
  %rv = load i32, ptr %row
  %rdone = icmp eq i32 %rv, 13
  br i1 %rdone, label %exit, label %rowbody
rowbody:
  store i32 0, ptr %xi
  store i32 -1, ptr %st
  br label %col
col:
  %xv = load i32, ptr %xi
  %inside = icmp slt i32 %xv, %w
  %ci0 = udiv i32 %xv, 7
  %ci = select i1 %inside, i32 %ci0, i32 0
  %cm = urem i32 %xv, 7
  %cp = getelementptr i8, ptr %s, i32 %ci
  %cb = load i8, ptr %cp
  %cv = zext i8 %cb to i32
  %lo = icmp slt i32 %cv, 32
  %hi = icmp sgt i32 %cv, 126
  %bad = or i1 %lo, %hi
  %cv2 = select i1 %bad, i32 32, i32 %cv
  %gi = sub i32 %cv2, 32
  %gb = mul i32 %gi, 13
  %gidx = add i32 %gb, %rv
  %gp = getelementptr [1235 x i32], ptr @hud_font, i32 0, i32 %gidx
  %gv = load i32, ptr %gp
  %sh = sub i32 6, %cm
  %shv = lshr i32 %gv, %sh
  %bit = and i32 %shv, 1
  %bitb = icmp ne i32 %bit, 0
  %lit = and i1 %bitb, %inside
  %stv = load i32, ptr %st
  %sn = icmp slt i32 %stv, 0
  %begin = and i1 %lit, %sn
  %newst = select i1 %begin, i32 %xv, i32 %stv
  %nlit = xor i1 %lit, 1
  %nsn = xor i1 %sn, 1
  %endrun = and i1 %nlit, %nsn
  %stfin = select i1 %endrun, i32 -1, i32 %newst
  store i32 %stfin, ptr %st
  br i1 %endrun, label %draw, label %cont
draw:
  %dx = add i32 %x, %stv
  %dy = add i32 %y, %rv
  %dl = sub i32 %xv, %stv
  %p0 = getelementptr [4 x i32], ptr %rc, i32 0, i32 0
  %p1 = getelementptr [4 x i32], ptr %rc, i32 0, i32 1
  %p2 = getelementptr [4 x i32], ptr %rc, i32 0, i32 2
  %p3 = getelementptr [4 x i32], ptr %rc, i32 0, i32 3
  store i32 %dx, ptr %p0
  store i32 %dy, ptr %p1
  store i32 %dl, ptr %p2
  store i32 1, ptr %p3
  %fr = call i32 @SDL_RenderFillRect(ptr %ren, ptr %rc)
  br label %cont
cont:
  %x1 = add i32 %xv, 1
  store i32 %x1, ptr %xi
  %more = icmp slt i32 %xv, %w
  br i1 %more, label %col, label %rowend
rowend:
  %r1 = add i32 %rv, 1
  store i32 %r1, ptr %row
  br label %rowloop
exit:
  ret void
}

define void @rect(ptr %ren, i32 %x, i32 %y, i32 %w, i32 %h, i8 %r, i8 %g, i8 %b) {
entry:
  %rc = alloca [4 x i32], align 4
  %c = call i32 @SDL_SetRenderDrawColor(ptr %ren, i8 %r, i8 %g, i8 %b, i8 -1)
  %p0 = getelementptr [4 x i32], ptr %rc, i32 0, i32 0
  %p1 = getelementptr [4 x i32], ptr %rc, i32 0, i32 1
  %p2 = getelementptr [4 x i32], ptr %rc, i32 0, i32 2
  %p3 = getelementptr [4 x i32], ptr %rc, i32 0, i32 3
  store i32 %x, ptr %p0
  store i32 %y, ptr %p1
  store i32 %w, ptr %p2
  store i32 %h, ptr %p3
  %f = call i32 @SDL_RenderFillRect(ptr %ren, ptr %rc)
  ret void
}


; ---- .txt 開檔解析 ----
define i32 @byte_at(ptr %buf, i32 %pos) {
entry:
  %p = getelementptr i8, ptr %buf, i32 %pos
  %b = load i8, ptr %p
  %v = zext i8 %b to i32
  ret i32 %v
}
define i32 @hexval(i32 %c) {
entry:
  %isd = icmp sge i32 %c, 48
  %isd2 = icmp sle i32 %c, 57
  %dig = and i1 %isd, %isd2
  br i1 %dig, label %digit, label %upper
digit:
  %dv = sub i32 %c, 48
  ret i32 %dv
upper:
  %isu = icmp sge i32 %c, 65
  %isu2 = icmp sle i32 %c, 70
  %up = and i1 %isu, %isu2
  br i1 %up, label %upv, label %lower
upv:
  %uv = sub i32 %c, 55
  ret i32 %uv
lower:
  %isl = icmp sge i32 %c, 97
  %isl2 = icmp sle i32 %c, 102
  %lo = and i1 %isl, %isl2
  br i1 %lo, label %lov, label %bad
lov:
  %lv = sub i32 %c, 87
  ret i32 %lv
bad:
  ret i32 -1
}
define i32 @starts(ptr %buf, i32 %pos, i32 %len, ptr %kw, i32 %n) {
entry:
  %i = alloca i32
  %end = add i32 %pos, %n
  %over = icmp sgt i32 %end, %len
  br i1 %over, label %no, label %init
init:
  store i32 0, ptr %i
  br label %loop
loop:
  %iv = load i32, ptr %i
  %done = icmp eq i32 %iv, %n
  br i1 %done, label %yes, label %body
body:
  %bp = add i32 %pos, %iv
  %bc = call i32 @byte_at(ptr %buf, i32 %bp)
  %kp = getelementptr i8, ptr %kw, i32 %iv
  %kb = load i8, ptr %kp
  %kc = zext i8 %kb to i32
  %eq = icmp eq i32 %bc, %kc
  br i1 %eq, label %next, label %no
next:
  %i1 = add i32 %iv, 1
  store i32 %i1, ptr %i
  br label %loop
yes:
  ret i32 1
no:
  ret i32 0
}
; 解析 .txt：TITLE 進 @songtitle；第一個 PATTERN 的 ROW 進 @pat（64 row x 5 聲道）；回傳音符數
define i32 @parse_txt(ptr %buf, i32 %len) {
entry:
  %pos = alloca i32
  %notes = alloca i32
  %patseen = alloca i32
  %row = alloca i32
  %ch = alloca i32
  %i = alloca i32
  %cellnote = alloca i32
  store i32 0, ptr %pos
  store i32 0, ptr %notes
  store i32 0, ptr %patseen
  br label %lineloop
lineloop:
  %pv = load i32, ptr %pos
  %eof = icmp sge i32 %pv, %len
  br i1 %eof, label %done, label %chkpat
chkpat:
  %ispat = call i32 @starts(ptr %buf, i32 %pv, i32 %len, ptr @.kwpat, i32 7)
  %patb = icmp ne i32 %ispat, 0
  br i1 %patb, label %dopat, label %chktitle
dopat:
  %ps = load i32, ptr %patseen
  %ps1 = add i32 %ps, 1
  store i32 %ps1, ptr %patseen
  %second = icmp sgt i32 %ps1, 1
  br i1 %second, label %done, label %nextline
chktitle:
  %ist = call i32 @starts(ptr %buf, i32 %pv, i32 %len, ptr @.kwtitle, i32 5)
  %tb = icmp ne i32 %ist, 0
  br i1 %tb, label %dotitle, label %chkrow
dotitle:
  %q0 = add i32 %pv, 5
  store i32 %q0, ptr %i
  br label %findq
findq:
  %iv = load i32, ptr %i
  %qover = icmp sge i32 %iv, %len
  br i1 %qover, label %nextline, label %qbody
qbody:
  %qc = call i32 @byte_at(ptr %buf, i32 %iv)
  %isq = icmp eq i32 %qc, 34
  %isnl = icmp eq i32 %qc, 10
  br i1 %isq, label %copytitle, label %qnext
qnext:
  br i1 %isnl, label %nextline, label %qadv
qadv:
  %iv1 = add i32 %iv, 1
  store i32 %iv1, ptr %i
  br label %findq
copytitle:
  %src0 = add i32 %iv, 1
  store i32 %src0, ptr %i
  store i32 0, ptr %ch
  br label %tloop
tloop:
  %tv = load i32, ptr %i
  %tn = load i32, ptr %ch
  %tfull = icmp sge i32 %tn, 48
  %tover = icmp sge i32 %tv, %len
  %tstop = or i1 %tfull, %tover
  br i1 %tstop, label %tfin, label %tbody
tbody:
  %tc = call i32 @byte_at(ptr %buf, i32 %tv)
  %tend = icmp eq i32 %tc, 34
  %tnl = icmp eq i32 %tc, 10
  %tbrk = or i1 %tend, %tnl
  br i1 %tbrk, label %tfin, label %tstore
tstore:
  %tp = getelementptr [64 x i8], ptr @songtitle, i32 0, i32 %tn
  %tb8 = trunc i32 %tc to i8
  store i8 %tb8, ptr %tp
  %tv1 = add i32 %tv, 1
  store i32 %tv1, ptr %i
  %tn1 = add i32 %tn, 1
  store i32 %tn1, ptr %ch
  br label %tloop
tfin:
  %fn = load i32, ptr %ch
  %has = icmp sgt i32 %fn, 0
  br i1 %has, label %tset, label %nextline
tset:
  store i32 %fn, ptr @songlen
  br label %nextline
chkrow:
  %psv = load i32, ptr %patseen
  %inpat = icmp eq i32 %psv, 1
  %isrow = call i32 @starts(ptr %buf, i32 %pv, i32 %len, ptr @.kwrow, i32 3)
  %rowb0 = icmp ne i32 %isrow, 0
  %rowb = and i1 %inpat, %rowb0
  br i1 %rowb, label %dorow, label %nextline
dorow:
  %r0 = add i32 %pv, 3
  store i32 %r0, ptr %i
  store i32 0, ptr %row
  br label %skipsp1
skipsp1:
  %sv = load i32, ptr %i
  %sc = call i32 @byte_at(ptr %buf, i32 %sv)
  %issp = icmp eq i32 %sc, 32
  br i1 %issp, label %spadv1, label %rowhex
spadv1:
  %sv1 = add i32 %sv, 1
  store i32 %sv1, ptr %i
  br label %skipsp1
rowhex:
  %hv0 = load i32, ptr %i
  %hc = call i32 @byte_at(ptr %buf, i32 %hv0)
  %hvv = call i32 @hexval(i32 %hc)
  %ishex = icmp sge i32 %hvv, 0
  br i1 %ishex, label %hexacc, label %findcolon
hexacc:
  %rv0 = load i32, ptr %row
  %rv16 = mul i32 %rv0, 16
  %rvn = add i32 %rv16, %hvv
  store i32 %rvn, ptr %row
  %hv1 = add i32 %hv0, 1
  store i32 %hv1, ptr %i
  br label %rowhex
findcolon:
  %fv = load i32, ptr %i
  %fover = icmp sge i32 %fv, %len
  br i1 %fover, label %done, label %fbody
fbody:
  %fc = call i32 @byte_at(ptr %buf, i32 %fv)
  %iscolon = icmp eq i32 %fc, 58
  %isnl2 = icmp eq i32 %fc, 10
  br i1 %iscolon, label %cellsinit, label %fnext
fnext:
  br i1 %isnl2, label %nextline, label %fadv
fadv:
  %fv1 = add i32 %fv, 1
  store i32 %fv1, ptr %i
  br label %findcolon
cellsinit:
  %ci0 = load i32, ptr %i
  %ci1 = add i32 %ci0, 1
  store i32 %ci1, ptr %i
  store i32 0, ptr %ch
  br label %cellloop
cellloop:
  %chv = load i32, ptr %ch
  %chdone = icmp eq i32 %chv, 5
  br i1 %chdone, label %nextline, label %cellsp
cellsp:
  %cv0 = load i32, ptr %i
  %cover = icmp sge i32 %cv0, %len
  br i1 %cover, label %done, label %cspbody
cspbody:
  %cc0 = call i32 @byte_at(ptr %buf, i32 %cv0)
  %cissp = icmp eq i32 %cc0, 32
  br i1 %cissp, label %cspadv, label %cellnote
cspadv:
  %cv1 = add i32 %cv0, 1
  store i32 %cv1, ptr %i
  br label %cellsp
cellnote:
  %np0 = load i32, ptr %i
  %c0 = call i32 @byte_at(ptr %buf, i32 %np0)
  %np1 = add i32 %np0, 1
  %c1 = call i32 @byte_at(ptr %buf, i32 %np1)
  %np2 = add i32 %np0, 2
  %c2 = call i32 @byte_at(ptr %buf, i32 %np2)
  %isdot = icmp eq i32 %c0, 46
  %isdash = icmp eq i32 %c0, 45
  %empty = or i1 %isdot, %isdash
  br i1 %empty, label %cellskip, label %cellval
cellval:
  %isnoise = icmp eq i32 %chv, 3
  br i1 %isnoise, label %noiseval, label %toneval
noiseval:
  %nvv = call i32 @hexval(i32 %c0)
  %nvok = icmp sge i32 %nvv, 0
  %nvfin = select i1 %nvok, i32 %nvv, i32 0
  store i32 %nvfin, ptr %cellnote
  br label %storeit
toneval:
  %base = call i32 @notebase(i32 %c0)
  %sharp = icmp eq i32 %c1, 35
  %shv = select i1 %sharp, i32 1, i32 0
  %oct = sub i32 %c2, 48
  %octok0 = icmp sge i32 %oct, 0
  %octok1 = icmp sle i32 %oct, 9
  %octok = and i1 %octok0, %octok1
  %octv = select i1 %octok, i32 %oct, i32 4
  %oct12 = add i32 %octv, 1
  %octm = mul i32 %oct12, 12
  %note0 = add i32 %octm, %base
  %nvfin2 = add i32 %note0, %shv
  store i32 %nvfin2, ptr %cellnote
  br label %storeit
storeit:
  %fin = load i32, ptr %cellnote
  %rowv = load i32, ptr %row
  %rowok = icmp ult i32 %rowv, 64
  %finok = icmp sgt i32 %fin, 0
  %canstore = and i1 %rowok, %finok
  br i1 %canstore, label %dostore, label %cellskip
dostore:
  %sidx0 = mul i32 %rowv, 5
  %chv2 = load i32, ptr %ch
  %sidx = add i32 %sidx0, %chv2
  %sp = getelementptr [320 x i32], ptr @pat, i32 0, i32 %sidx
  store i32 %fin, ptr %sp
  %nn0 = load i32, ptr %notes
  %nn1 = add i32 %nn0, 1
  store i32 %nn1, ptr %notes
  br label %cellskip
cellskip:
  br label %celladv
celladv:
  %av = load i32, ptr %i
  br label %advloop
advloop:
  %avv = load i32, ptr %i
  %aover = icmp sge i32 %avv, %len
  br i1 %aover, label %done, label %abody
abody:
  %ac = call i32 @byte_at(ptr %buf, i32 %avv)
  %aiscolon = icmp eq i32 %ac, 58
  %aisnl = icmp eq i32 %ac, 10
  br i1 %aiscolon, label %cellnext, label %anext
anext:
  br i1 %aisnl, label %nextline, label %aadv
aadv:
  %av1 = add i32 %avv, 1
  store i32 %av1, ptr %i
  br label %advloop
cellnext:
  %cn0 = load i32, ptr %i
  %cn1 = add i32 %cn0, 1
  store i32 %cn1, ptr %i
  %ch1 = load i32, ptr %ch
  %ch2 = add i32 %ch1, 1
  store i32 %ch2, ptr %ch
  br label %cellloop
nextline:
  %nv0 = load i32, ptr %pos
  store i32 %nv0, ptr %i
  br label %nlscan
nlscan:
  %nlv = load i32, ptr %i
  %nlover = icmp sge i32 %nlv, %len
  br i1 %nlover, label %done, label %nlbody
nlbody:
  %nlc = call i32 @byte_at(ptr %buf, i32 %nlv)
  %isnl3 = icmp eq i32 %nlc, 10
  br i1 %isnl3, label %nlfin, label %nladv
nladv:
  %nl1 = add i32 %nlv, 1
  store i32 %nl1, ptr %i
  br label %nlscan
nlfin:
  %nl2 = load i32, ptr %i
  %nl3 = add i32 %nl2, 1
  store i32 %nl3, ptr %pos
  br label %lineloop
done:
  %nv9 = load i32, ptr %notes
  ret i32 %nv9
}
define i32 @notebase(i32 %c) {
entry:
  %isC = icmp eq i32 %c, 67
  br i1 %isC, label %rc, label %chkd
rc:
  ret i32 0
chkd:
  %isD = icmp eq i32 %c, 68
  br i1 %isD, label %rd, label %chke
rd:
  ret i32 2
chke:
  %isE = icmp eq i32 %c, 69
  br i1 %isE, label %re, label %chkf
re:
  ret i32 4
chkf:
  %isF = icmp eq i32 %c, 70
  br i1 %isF, label %rf, label %chkg
rf:
  ret i32 5
chkg:
  %isG = icmp eq i32 %c, 71
  br i1 %isG, label %rg, label %chka
rg:
  ret i32 7
chka:
  %isA = icmp eq i32 %c, 65
  br i1 %isA, label %ra, label %chkb
ra:
  ret i32 9
chkb:
  ret i32 11
}

; 合成一個 row 的 PCM（2205 samples @22050Hz = 150bpm 十六分音符，bpm 變了就縮放 sample 數）
define i32 @synth_row(ptr %buf, i32 %row, i32 %bpm) {
entry:
  %i = alloca i32
  %ch = alloca i32
  %ns = alloca i32
  %num = mul i32 22050, 60
  %den = mul i32 %bpm, 4
  %n0 = udiv i32 %num, %den
  store i32 %n0, ptr %ns
  ; 更新 active 音符
  store i32 0, ptr %ch
  br label %chloop
chloop:
  %cv = load i32, ptr %ch
  %cdone = icmp eq i32 %cv, 5
  br i1 %cdone, label %samples, label %chbody
chbody:
  %idx0 = mul i32 %row, 5
  %idx = add i32 %idx0, %cv
  %pp = getelementptr [320 x i32], ptr @pat, i32 0, i32 %idx
  %note = load i32, ptr %pp
  %has = icmp ne i32 %note, 0
  br i1 %has, label %setact, label %chnext
setact:
  %ap = getelementptr [5 x i32], ptr @active, i32 0, i32 %cv
  store i32 %note, ptr %ap
  br label %chnext
chnext:
  %c1 = add i32 %cv, 1
  store i32 %c1, ptr %ch
  br label %chloop
samples:
  store i32 0, ptr %i
  br label %sloop
sloop:
  %iv = load i32, ptr %i
  %nv = load i32, ptr %ns
  %sdone = icmp sge i32 %iv, %nv
  br i1 %sdone, label %exit, label %sbody
sbody:
  %acc = alloca double
  store double 0.0, ptr %acc
  store i32 0, ptr %ch
  br label %aloop
aloop:
  %av = load i32, ptr %ch
  %adone = icmp eq i32 %av, 5
  br i1 %adone, label %write, label %abody
abody:
  %ap2 = getelementptr [5 x i32], ptr @active, i32 0, i32 %av
  %an = load i32, ptr %ap2
  %aon = icmp ne i32 %an, 0
  br i1 %aon, label %wave, label %anext
wave:
  %php = getelementptr [5 x double], ptr @phase, i32 0, i32 %av
  %ph = load double, ptr %php
  %isnoise = icmp eq i32 %av, 3
  br i1 %isnoise, label %noise, label %tone
noise:
  ; LFSR-ish: phase 當種子，取位元
  %seed = fptosi double %ph to i32
  %sh = shl i32 %seed, 7
  %xr = xor i32 %seed, %sh
  %sh2 = lshr i32 %xr, 9
  %xr2 = xor i32 %xr, %sh2
  %bit = and i32 %xr2, 1
  %bitf = sitofp i32 %bit to double
  %nv2 = fmul double %bitf, 0.18
  %nv3 = fsub double %nv2, 0.09
  %accv = load double, ptr %acc
  %accn = fadd double %accv, %nv3
  store double %accn, ptr %acc
  %phn0 = fadd double %ph, 12345.678
  %phbig = fcmp oge double %phn0, 1000000.0
  %phsub = fsub double %phn0, 1000000.0
  %phn = select i1 %phbig, double %phsub, double %phn0
  %phw = fptosi double %phn to i32
  %phf = sitofp i32 %phw to double
  store double %phf, ptr %php
  br label %anext
tone:
  %semi = sub i32 %an, 69
  %semif = sitofp i32 %semi to double
  %expo = fdiv double %semif, 12.0
  %ratio = call double @pow(double 2.0, double %expo)
  %freq = fmul double 440.0, %ratio
  %inc = fdiv double %freq, 22050.0
  %ph2 = fadd double %ph, %inc
  %phi = fptosi double %ph2 to i32
  %phfrac0 = sitofp i32 %phi to double
  %frac = fsub double %ph2, %phfrac0
  store double %frac, ptr %php
  %istri = icmp eq i32 %av, 2
  br i1 %istri, label %tri, label %pulse
pulse:
  %av2 = icmp eq i32 %av, 1
  %duty = select i1 %av2, double 0.25, double 0.5
  br label %pulse2
pulse2:
  %hi = fcmp olt double %frac, %duty
  %pv = select i1 %hi, double 0.16, double -0.16
  %accv2 = load double, ptr %acc
  %accn2 = fadd double %accv2, %pv
  store double %accn2, ptr %acc
  br label %anext
tri:
  %t1 = fmul double %frac, 4.0
  %t2 = fsub double %t1, 1.0
  %tneg = fcmp olt double %t2, 0.0
  %tabs = select i1 %tneg, double 0.0, double %t2
  %t3 = fsub double 2.0, %t1
  %t4 = fsub double %t3, 1.0
  %thi = fcmp ogt double %frac, 0.5
  %tv0 = select i1 %thi, double %t4, double %tabs
  %tv = fmul double %tv0, 0.22
  %accv3 = load double, ptr %acc
  %accn3 = fadd double %accv3, %tv
  store double %accn3, ptr %acc
  br label %anext
anext:
  %a1 = add i32 %av, 1
  store i32 %a1, ptr %ch
  br label %aloop
write:
  %fv = load double, ptr %acc
  %scaled = fmul double %fv, 12000.0
  %si = fptosi double %scaled to i32
  %bp = getelementptr i16, ptr %buf, i32 %iv
  %s16 = trunc i32 %si to i16
  store i16 %s16, ptr %bp
  %i1 = add i32 %iv, 1
  store i32 %i1, ptr %i
  br label %sloop
exit:
  %ret = load i32, ptr %ns
  ret i32 %ret
}

define i32 @main(i32 %argc, ptr %argv) {
entry:
  %ev = alloca [56 x i8]
  %spec = alloca [32 x i8]
  %obtained = alloca [32 x i8]
  %pcm = alloca [8192 x i8]
  %run = alloca i32
  %frames = alloca i32
  %maxframes = alloca i32
  %playing = alloca i32
  %playrow = alloca i32
  %currow = alloca i32
  %curch = alloca i32
  %bpm = alloca i32
  %tick = alloca i32
  %samples = alloca i32
  %newnote = alloca i32
  store i32 1, ptr %run
  store i32 0, ptr %frames
  store i32 0, ptr %maxframes
  store i32 0, ptr %playing
  store i32 0, ptr %playrow
  store i32 0, ptr %currow
  store i32 0, ptr %curch
  store i32 150, ptr %bpm
  store i32 0, ptr %tick
  store i32 0, ptr %samples
  %filepath = alloca ptr
  store ptr null, ptr %filepath
  %hasarg = icmp sgt i32 %argc, 1
  br i1 %hasarg, label %arg, label %init
arg:
  %avp = getelementptr ptr, ptr %argv, i32 1
  %av = load ptr, ptr %avp
  %a0 = call i32 @byte_at(ptr %av, i32 0)
  %isdig0 = icmp sge i32 %a0, 48
  %isdig1 = icmp sle i32 %a0, 57
  %isdig = and i1 %isdig0, %isdig1
  br i1 %isdig, label %argframes, label %argfile
argframes:
  %mf = call i32 @atoi(ptr %av)
  store i32 %mf, ptr %maxframes
  br label %init
argfile:
  store ptr %av, ptr %filepath
  %hasarg2 = icmp sgt i32 %argc, 2
  br i1 %hasarg2, label %arg2, label %init
arg2:
  %avp2 = getelementptr ptr, ptr %argv, i32 2
  %av2 = load ptr, ptr %avp2
  %mf2 = call i32 @atoi(ptr %av2)
  store i32 %mf2, ptr %maxframes
  br label %init
init:
  %ci = alloca i32
  store i32 0, ptr %ci
  br label %copyloop
copyloop:
  %civ = load i32, ptr %ci
  %cdone2 = icmp eq i32 %civ, 320
  br i1 %cdone2, label %loadchk, label %copybody
copybody:
  %src = getelementptr [320 x i32], ptr @pat_init, i32 0, i32 %civ
  %dst = getelementptr [320 x i32], ptr @pat, i32 0, i32 %civ
  %val = load i32, ptr %src
  store i32 %val, ptr %dst
  %ci1 = add i32 %civ, 1
  store i32 %ci1, ptr %ci
  br label %copyloop
loadchk:
  %fpv = load ptr, ptr %filepath
  %hasfile = icmp ne ptr %fpv, null
  br i1 %hasfile, label %loadfile, label %sdl
loadfile:
  %fh = call ptr @fopen(ptr %fpv, ptr @.rb)
  %fhok = icmp ne ptr %fh, null
  br i1 %fhok, label %readfile, label %openfail
openfail:
  %oe = call i32 (ptr, ...) @printf(ptr @.openerr, ptr %fpv)
  ret i32 1
readfile:
  %nread = call i64 @fread(ptr @filebuf, i64 1, i64 65535, ptr %fh)
  %fc = call i32 @fclose(ptr %fh)
  %nread32 = trunc i64 %nread to i32
  ; 曲名預設用檔名（TITLE 行會覆寫）：複製最後一個 / 之後、最多 48 字
  %bi = alloca i32
  %bn = alloca i32
  store i32 0, ptr %bi
  store i32 0, ptr %bn
  br label %bnscan
bnscan:
  %biv = load i32, ptr %bi
  %bc0 = call i32 @byte_at(ptr %fpv, i32 %biv)
  %bzero = icmp eq i32 %bc0, 0
  br i1 %bzero, label %bnfin, label %bnbody
bnbody:
  %isslash = icmp eq i32 %bc0, 47
  %isbs = icmp eq i32 %bc0, 92
  %issep = or i1 %isslash, %isbs
  br i1 %issep, label %bnreset, label %bncopy
bnreset:
  store i32 0, ptr %bn
  br label %bnadv
bncopy:
  %bnv = load i32, ptr %bn
  %bnfull = icmp sge i32 %bnv, 48
  br i1 %bnfull, label %bnadv, label %bnstore
bnstore:
  %bnp = getelementptr [64 x i8], ptr @songtitle, i32 0, i32 %bnv
  %bc8 = trunc i32 %bc0 to i8
  store i8 %bc8, ptr %bnp
  %bn1 = add i32 %bnv, 1
  store i32 %bn1, ptr %bn
  br label %bnadv
bnadv:
  %bi1 = add i32 %biv, 1
  store i32 %bi1, ptr %bi
  br label %bnscan
bnfin:
  %bnfinv = load i32, ptr %bn
  %bnhas = icmp sgt i32 %bnfinv, 0
  br i1 %bnhas, label %bnset, label %clearpat
bnset:
  store i32 %bnfinv, ptr @songlen
  br label %clearpat
clearpat:
  store i32 0, ptr %ci
  br label %clearloop
clearloop:
  %clv = load i32, ptr %ci
  %cldone = icmp eq i32 %clv, 320
  br i1 %cldone, label %doparse, label %clearbody
clearbody:
  %clp = getelementptr [320 x i32], ptr @pat, i32 0, i32 %clv
  store i32 0, ptr %clp
  %cl1 = add i32 %clv, 1
  store i32 %cl1, ptr %ci
  br label %clearloop
doparse:
  %nnotes = call i32 @parse_txt(ptr @filebuf, i32 %nread32)
  %parseok = icmp sgt i32 %nnotes, 0
  br i1 %parseok, label %sdl, label %parsefail
parsefail:
  %pe = call i32 (ptr, ...) @printf(ptr @.parseerr, ptr %fpv)
  ret i32 1
sdl:
  %initrc = call i32 @SDL_Init(i32 48)
  %win = call ptr @SDL_CreateWindow(ptr @.title, i32 805240832, i32 805240832, i32 880, i32 600, i32 0)
  %ren = call ptr @SDL_CreateRenderer(ptr %win, i32 -1, i32 1)
  %z0 = getelementptr i8, ptr %spec, i32 0
  store i64 0, ptr %z0
  %z1 = getelementptr i8, ptr %spec, i32 8
  store i64 0, ptr %z1
  %z2 = getelementptr i8, ptr %spec, i32 16
  store i64 0, ptr %z2
  %z3 = getelementptr i8, ptr %spec, i32 24
  store i64 0, ptr %z3
  store i32 22050, ptr %spec
  %f1 = getelementptr i8, ptr %spec, i32 4
  store i8 16, ptr %f1
  %f2 = getelementptr i8, ptr %spec, i32 5
  store i8 -128, ptr %f2
  %f3 = getelementptr i8, ptr %spec, i32 6
  store i8 1, ptr %f3
  %f4 = getelementptr i8, ptr %spec, i32 9
  store i8 2, ptr %f4
  %dev = call i32 @SDL_OpenAudioDevice(ptr null, i32 0, ptr %spec, ptr %obtained, i32 0)
  %devok = icmp ne i32 %dev, 0
  br i1 %devok, label %unpause, label %loop
unpause:
  call void @SDL_PauseAudioDevice(i32 %dev, i32 0)
  br label %loop
loop:
  %rv = load i32, ptr %run
  %alive = icmp ne i32 %rv, 0
  br i1 %alive, label %body, label %exit
body:
  br label %evloop
evloop:
  %has = call i32 @SDL_PollEvent(ptr %ev)
  %hasb = icmp ne i32 %has, 0
  br i1 %hasb, label %evbody, label %tickstep
evbody:
  %etype = load i32, ptr %ev
  %quit = icmp eq i32 %etype, 256
  br i1 %quit, label %doquit, label %keychk
doquit:
  store i32 0, ptr %run
  br label %evloop
keychk:
  %keydown = icmp eq i32 %etype, 768
  br i1 %keydown, label %key, label %evloop
key:
  %scanp = getelementptr i8, ptr %ev, i32 16
  %scan = load i32, ptr %scanp
  %esc = icmp eq i32 %scan, 41
  br i1 %esc, label %doquit, label %space
space:
  %sp = icmp eq i32 %scan, 44
  br i1 %sp, label %toggle, label %up
toggle:
  %pv2 = load i32, ptr %playing
  %np = sub i32 1, %pv2
  store i32 %np, ptr %playing
  br label %evloop
up:
  %upk = icmp eq i32 %scan, 82
  br i1 %upk, label %doup, label %down
doup:
  %cr = load i32, ptr %currow
  %cr1 = add i32 %cr, 63
  %crm = urem i32 %cr1, 64
  store i32 %crm, ptr %currow
  br label %evloop
down:
  %dnk = icmp eq i32 %scan, 81
  br i1 %dnk, label %dodown, label %left
dodown:
  %cr2 = load i32, ptr %currow
  %cr3 = add i32 %cr2, 1
  %crm2 = urem i32 %cr3, 64
  store i32 %crm2, ptr %currow
  br label %evloop
left:
  %lfk = icmp eq i32 %scan, 80
  br i1 %lfk, label %doleft, label %right
doleft:
  %cc = load i32, ptr %curch
  %cc1 = add i32 %cc, 4
  %ccm = urem i32 %cc1, 5
  store i32 %ccm, ptr %curch
  br label %evloop
right:
  %rtk = icmp eq i32 %scan, 79
  br i1 %rtk, label %doright, label %del
doright:
  %cc2 = load i32, ptr %curch
  %cc3 = add i32 %cc2, 1
  %ccm2 = urem i32 %cc3, 5
  store i32 %ccm2, ptr %curch
  br label %evloop
del:
  %delk = icmp eq i32 %scan, 76
  %bsk = icmp eq i32 %scan, 42
  %anydel = or i1 %delk, %bsk
  br i1 %anydel, label %dodel, label %plus
dodel:
  store i32 0, ptr %newnote
  br label %setnote
plus:
  %plk = icmp eq i32 %scan, 46
  br i1 %plk, label %doplus, label %minus
doplus:
  %b1 = load i32, ptr %bpm
  %b2 = add i32 %b1, 5
  store i32 %b2, ptr %bpm
  br label %evloop
minus:
  %mik = icmp eq i32 %scan, 45
  br i1 %mik, label %dominus, label %notes
dominus:
  %b3 = load i32, ptr %bpm
  %b4 = sub i32 %b3, 5
  store i32 %b4, ptr %bpm
  br label %evloop
notes:
  %k29 = icmp eq i32 %scan, 29
  br i1 %k29, label %note29, label %kn29
note29:
  store i32 60, ptr %newnote
  br label %setnote
kn29:
  %k22 = icmp eq i32 %scan, 22
  br i1 %k22, label %note22, label %kn22
note22:
  store i32 61, ptr %newnote
  br label %setnote
kn22:
  %k27 = icmp eq i32 %scan, 27
  br i1 %k27, label %note27, label %kn27
note27:
  store i32 62, ptr %newnote
  br label %setnote
kn27:
  %k7 = icmp eq i32 %scan, 7
  br i1 %k7, label %note7, label %kn7
note7:
  store i32 63, ptr %newnote
  br label %setnote
kn7:
  %k6 = icmp eq i32 %scan, 6
  br i1 %k6, label %note6, label %kn6
note6:
  store i32 64, ptr %newnote
  br label %setnote
kn6:
  %k25 = icmp eq i32 %scan, 25
  br i1 %k25, label %note25, label %kn25
note25:
  store i32 65, ptr %newnote
  br label %setnote
kn25:
  %k10 = icmp eq i32 %scan, 10
  br i1 %k10, label %note10, label %kn10
note10:
  store i32 66, ptr %newnote
  br label %setnote
kn10:
  %k5 = icmp eq i32 %scan, 5
  br i1 %k5, label %note5, label %kn5
note5:
  store i32 67, ptr %newnote
  br label %setnote
kn5:
  %k11 = icmp eq i32 %scan, 11
  br i1 %k11, label %note11, label %kn11
note11:
  store i32 68, ptr %newnote
  br label %setnote
kn11:
  %k17 = icmp eq i32 %scan, 17
  br i1 %k17, label %note17, label %kn17
note17:
  store i32 69, ptr %newnote
  br label %setnote
kn17:
  %k13 = icmp eq i32 %scan, 13
  br i1 %k13, label %note13, label %kn13
note13:
  store i32 70, ptr %newnote
  br label %setnote
kn13:
  %k16 = icmp eq i32 %scan, 16
  br i1 %k16, label %note16, label %kn16
note16:
  store i32 71, ptr %newnote
  br label %setnote
kn16:
  %k54 = icmp eq i32 %scan, 54
  br i1 %k54, label %note54, label %kn54
note54:
  store i32 72, ptr %newnote
  br label %setnote
kn54:
  %k20 = icmp eq i32 %scan, 20
  br i1 %k20, label %note20, label %kn20
note20:
  store i32 72, ptr %newnote
  br label %setnote
kn20:
  %k31 = icmp eq i32 %scan, 31
  br i1 %k31, label %note31, label %kn31
note31:
  store i32 73, ptr %newnote
  br label %setnote
kn31:
  %k26 = icmp eq i32 %scan, 26
  br i1 %k26, label %note26, label %kn26
note26:
  store i32 74, ptr %newnote
  br label %setnote
kn26:
  %k32 = icmp eq i32 %scan, 32
  br i1 %k32, label %note32, label %kn32
note32:
  store i32 75, ptr %newnote
  br label %setnote
kn32:
  %k8 = icmp eq i32 %scan, 8
  br i1 %k8, label %note8, label %kn8
note8:
  store i32 76, ptr %newnote
  br label %setnote
kn8:
  %k21 = icmp eq i32 %scan, 21
  br i1 %k21, label %note21, label %kn21
note21:
  store i32 77, ptr %newnote
  br label %setnote
kn21:
  %k34 = icmp eq i32 %scan, 34
  br i1 %k34, label %note34, label %kn34
note34:
  store i32 78, ptr %newnote
  br label %setnote
kn34:
  %k23 = icmp eq i32 %scan, 23
  br i1 %k23, label %note23, label %kn23
note23:
  store i32 79, ptr %newnote
  br label %setnote
kn23:
  %k35 = icmp eq i32 %scan, 35
  br i1 %k35, label %note35, label %kn35
note35:
  store i32 80, ptr %newnote
  br label %setnote
kn35:
  %k28 = icmp eq i32 %scan, 28
  br i1 %k28, label %note28, label %kn28
note28:
  store i32 81, ptr %newnote
  br label %setnote
kn28:
  %k36 = icmp eq i32 %scan, 36
  br i1 %k36, label %note36, label %kn36
note36:
  store i32 82, ptr %newnote
  br label %setnote
kn36:
  %k24 = icmp eq i32 %scan, 24
  br i1 %k24, label %note24, label %kn24
note24:
  store i32 83, ptr %newnote
  br label %setnote
kn24:
  br label %evloop
setnote:
  %sr = load i32, ptr %currow
  %sc2 = load i32, ptr %curch
  %sidx0 = mul i32 %sr, 5
  %sidx = add i32 %sidx0, %sc2
  %sp2 = getelementptr [320 x i32], ptr @pat, i32 0, i32 %sidx
  %nn = load i32, ptr %newnote
  %isnoisech = icmp eq i32 %sc2, 3
  %noiseval = urem i32 %nn, 16
  %finalnote = select i1 %isnoisech, i32 %noiseval, i32 %nn
  %isdel = icmp eq i32 %nn, 0
  %final2 = select i1 %isdel, i32 0, i32 %finalnote
  store i32 %final2, ptr %sp2
  %sr1 = add i32 %sr, 1
  %srm = urem i32 %sr1, 64
  store i32 %srm, ptr %currow
  br label %evloop
tickstep:
  %pl = load i32, ptr %playing
  %plb = icmp ne i32 %pl, 0
  br i1 %plb, label %playstep, label %draw
playstep:
  %tk = load i32, ptr %tick
  %tk1 = add i32 %tk, 1
  store i32 %tk1, ptr %tick
  %rowdue = icmp sge i32 %tk1, 6
  br i1 %rowdue, label %advrow, label %draw
advrow:
  store i32 0, ptr %tick
  %pr = load i32, ptr %playrow
  %bpmv = load i32, ptr %bpm
  %nsamp = call i32 @synth_row(ptr %pcm, i32 %pr, i32 %bpmv)
  %nbytes = mul i32 %nsamp, 2
  %q = call i32 @SDL_QueueAudio(i32 %dev, ptr %pcm, i32 %nbytes)
  %sv = load i32, ptr %samples
  %sv1 = add i32 %sv, %nsamp
  store i32 %sv1, ptr %samples
  %pr1 = add i32 %pr, 1
  %prm = urem i32 %pr1, 64
  store i32 %prm, ptr %playrow
  br label %draw
draw:
  %bgc = call i32 @SDL_SetRenderDrawColor(ptr %ren, i8 16, i8 16, i8 32, i8 -1)
  %clr = call i32 @SDL_RenderClear(ptr %ren)
  call void @hud_text(ptr %ren, i32 16, i32 10, ptr @.title, i32 16, i8 120, i8 220, i8 255)
  call void @hud_text(ptr %ren, i32 180, i32 10, ptr @.songlbl, i32 6, i8 180, i8 180, i8 180)
  %slen = load i32, ptr @songlen
  call void @hud_text(ptr %ren, i32 222, i32 10, ptr @songtitle, i32 %slen, i8 255, i8 220, i8 120)
  %plv = load i32, ptr %playing
  %plon = icmp ne i32 %plv, 0
  br i1 %plon, label %drawplaying, label %drawpaused
drawplaying:
  call void @hud_text(ptr %ren, i32 790, i32 10, ptr @.playing, i32 7, i8 120, i8 255, i8 160)
  br label %drawhelp
drawpaused:
  call void @hud_text(ptr %ren, i32 790, i32 10, ptr @.paused, i32 6, i8 255, i8 140, i8 140)
  br label %drawhelp
drawhelp:
  call void @hud_text(ptr %ren, i32 16, i32 570, ptr @.help, i32 45, i8 180, i8 180, i8 180)
  call void @hud_text(ptr %ren, i32 80, i32 36, ptr @.ch0, i32 6, i8 255, i8 200, i8 80)
  call void @hud_text(ptr %ren, i32 240, i32 36, ptr @.ch1, i32 6, i8 120, i8 255, i8 160)
  call void @hud_text(ptr %ren, i32 400, i32 36, ptr @.ch2, i32 8, i8 120, i8 180, i8 255)
  call void @hud_text(ptr %ren, i32 560, i32 36, ptr @.ch3, i32 5, i8 255, i8 140, i8 140)
  call void @hud_text(ptr %ren, i32 720, i32 36, ptr @.ch4, i32 4, i8 200, i8 200, i8 200)
  %dr = alloca i32
  %dc = alloca i32
  store i32 0, ptr %dr
  br label %drowloop
drowloop:
  %drv = load i32, ptr %dr
  %ddone = icmp eq i32 %drv, 32
  br i1 %ddone, label %present, label %drow
drow:
  %prv = load i32, ptr %playrow
  %grow0 = add i32 %prv, %drv
  %grow = urem i32 %grow0, 64
  %y0 = mul i32 %drv, 16
  %y = add i32 %y0, 56
  %isplay = icmp eq i32 %drv, 0
  br i1 %isplay, label %hl, label %cells
hl:
  call void @rect(ptr %ren, i32 8, i32 %y, i32 864, i32 15, i8 48, i8 48, i8 80)
  br label %cells
cells:
  store i32 0, ptr %dc
  br label %dcolloop
dcolloop:
  %dcv = load i32, ptr %dc
  %dcdone = icmp eq i32 %dcv, 5
  br i1 %dcdone, label %drownext, label %dcell
dcell:
  %didx0 = mul i32 %grow, 5
  %didx = add i32 %didx0, %dcv
  %dp = getelementptr [320 x i32], ptr @pat, i32 0, i32 %didx
  %dnote = load i32, ptr %dp
  %x0 = mul i32 %dcv, 160
  %x = add i32 %x0, 80
  %hasnote = icmp ne i32 %dnote, 0
  br i1 %hasnote, label %drawnote, label %cursorchk
drawnote:
  %nw0 = urem i32 %dnote, 12
  %nw = mul i32 %nw0, 8
  %nwid = add i32 %nw, 24
  call void @rect(ptr %ren, i32 %x, i32 %y, i32 %nwid, i32 13, i8 240, i8 220, i8 120)
  br label %cursorchk
cursorchk:
  %crv = load i32, ptr %currow
  %ccv = load i32, ptr %curch
  %iscurrow = icmp eq i32 %grow, %crv
  %iscurch = icmp eq i32 %dcv, %ccv
  %iscur = and i1 %iscurrow, %iscurch
  br i1 %iscur, label %drawcursor, label %dcolnext
drawcursor:
  %cx = sub i32 %x, 3
  call void @rect(ptr %ren, i32 %cx, i32 %y, i32 4, i32 15, i8 255, i8 80, i8 80)
  br label %dcolnext
dcolnext:
  %dc1 = add i32 %dcv, 1
  store i32 %dc1, ptr %dc
  br label %dcolloop
drownext:
  %dr1 = add i32 %drv, 1
  store i32 %dr1, ptr %dr
  br label %drowloop
present:
  call void @SDL_RenderPresent(ptr %ren)
  call void @SDL_Delay(i32 16)
  %fv = load i32, ptr %frames
  %fv1 = add i32 %fv, 1
  store i32 %fv1, ptr %frames
  %mfv = load i32, ptr %maxframes
  %hasmax = icmp sgt i32 %mfv, 0
  %reached = icmp sge i32 %fv1, %mfv
  %stop = and i1 %hasmax, %reached
  br i1 %stop, label %exit, label %loop
exit:
  %ff = load i32, ptr %frames
  %ss = load i32, ptr %samples
  %bb = load i32, ptr %bpm
  %pr2 = call i32 (ptr, ...) @printf(ptr @.fmt, i32 %ff, i32 %ss, i32 %bb)
  call void @SDL_CloseAudioDevice(i32 %dev)
  call void @SDL_DestroyRenderer(ptr %ren)
  call void @SDL_DestroyWindow(ptr %win)
  call void @SDL_Quit()
  ret i32 0
}
