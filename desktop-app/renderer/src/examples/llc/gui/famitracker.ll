; FamiTracker 範例（SDL2 pattern 編輯＋即時合成）：NES 2A03 五聲道（Pulse1/Pulse2/Triangle/Noise/DPCM 占位），64 row pattern。
; 方向鍵移動游標；Z 鍵盤列/Q 鍵盤列輸入音符（tracker 慣例）；Backspace/Delete 清除；空白播放/暫停；+/- 速度；Esc 離開。
; 第一個參數＝跑幾幀後離開（測試用）。匯出 .txt/.ftm/.nsf 走 musiclib 的 FaFamiTracker（renderer/src/music/famitracker.js）。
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
  %phn = fadd double %ph, 12345.678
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
  store i32 1, ptr %playing
  store i32 0, ptr %playrow
  store i32 0, ptr %currow
  store i32 0, ptr %curch
  store i32 150, ptr %bpm
  store i32 0, ptr %tick
  store i32 0, ptr %samples
  %hasarg = icmp sgt i32 %argc, 1
  br i1 %hasarg, label %arg, label %init
arg:
  %avp = getelementptr ptr, ptr %argv, i32 1
  %av = load ptr, ptr %avp
  %mf = call i32 @atoi(ptr %av)
  store i32 %mf, ptr %maxframes
  br label %init
init:
  %ci = alloca i32
  store i32 0, ptr %ci
  br label %copyloop
copyloop:
  %civ = load i32, ptr %ci
  %cdone2 = icmp eq i32 %civ, 320
  br i1 %cdone2, label %sdl, label %copybody
copybody:
  %src = getelementptr [320 x i32], ptr @pat_init, i32 0, i32 %civ
  %dst = getelementptr [320 x i32], ptr @pat, i32 0, i32 %civ
  %val = load i32, ptr %src
  store i32 %val, ptr %dst
  %ci1 = add i32 %civ, 1
  store i32 %ci1, ptr %ci
  br label %copyloop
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
