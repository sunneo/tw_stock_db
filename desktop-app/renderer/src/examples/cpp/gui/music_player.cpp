// 音樂盒（C++ 版，對應 llc/gui/music_player.ll）：內建〈歡樂頌〉即時合成（方波／三角／正弦），琴鍵與進度列。
// 操作：空白暫停、↑↓ 調速、1 2 3 換波形、R 從頭、Esc 離開。命令列第一個參數＝跑幾幀後離開（測試用）。
// 音訊用 SDL 佇列模式（SDL_QueueAudio），裝置一開始暫停，SDL_PauseAudioDevice(dev, 0) 才開始播。
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include "../common/sdl2_min.h"

static const int kRate = 44100;
static const float kPi = 3.14159265f;

// 歡樂頌（C 大調）：音高以 C4＝0 為基準的半音數；-1＝休止
static const int kMelody[] = {4, 4, 5, 7, 7, 5, 4, 2, 0, 0, 2, 4, 4, 2, 2,
                              4, 4, 5, 7, 7, 5, 4, 2, 0, 0, 2, 4, 2, 0, 0};
static const int kNotes = (int)(sizeof(kMelody) / sizeof(kMelody[0]));

static float midiFreq(int semis) { return 261.63f * std::pow(2.0f, semis / 12.0f); }

static float wave(int kind, float ph) {          // ph 在 [0,1)
    switch (kind) {
    case 1: return ph < 0.5f ? 1.0f : -1.0f;                         // 方波
    case 2: return ph < 0.5f ? 4.0f * ph - 1.0f : 3.0f - 4.0f * ph;  // 三角
    default: return std::sin(2.0f * kPi * ph);                       // 正弦
    }
}

int main(int argc, char** argv) {
    long limit = argc >= 2 ? std::strtol(argv[1], nullptr, 10) : 0;
    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    void* win = SDL_CreateWindow("C++ music box", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, 480, 200, SDL_WINDOW_SHOWN);
    void* ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED);

    struct { int32_t freq; uint16_t format; uint8_t channels, silence; uint16_t samples, pad; uint32_t size; void* cb; void* ud; } want{}, have{};
    want.freq = kRate; want.format = AUDIO_S16LSB; want.channels = 1; want.samples = 512;
    uint32_t dev = SDL_OpenAudioDevice(nullptr, 0, &want, &have, 0);
    if (dev == 0) { std::printf("音訊裝置開啟失敗\n"); return 1; }
    SDL_PauseAudioDevice(dev, 0);

    bool paused = false;
    int wave_kind = 0;
    float tempo = 1.0f;          // 速度倍率
    int note = 0;                // 目前音符索引
    float noteT = 0.0f;          // 目前音符已播秒數
    float phase = 0.0f;
    long frames = 0;
    bool running = true;
    const float kNoteSec = 0.5f;

    while (running) {
        SDL_Event e;
        while (SDL_PollEvent(&e)) {
            if (e.type == SDL_QUIT) { running = false; break; }
            if (e.type != SDL_KEYDOWN) continue;
            int32_t sc = sdl_event_scancode(&e);
            if (sc == SDL_SCANCODE_ESCAPE) { running = false; break; }
            if (sc == 44) paused = !paused;                              // 空白
            else if (sc == SDL_SCANCODE_UP) tempo *= 1.25f;
            else if (sc == SDL_SCANCODE_DOWN) tempo /= 1.25f;
            else if (sc == 30) wave_kind = 0;                            // 1
            else if (sc == 31) wave_kind = 1;                            // 2
            else if (sc == 32) wave_kind = 2;                            // 3
            else if (sc == 21) { note = 0; noteT = 0.0f; }               // R
        }
        if (!running) break;

        // 每幀補約 1/60 秒的樣本（佇列快空時才補，避免無限堆積）
        if (SDL_GetQueuedAudioSize(dev) < (uint32_t)(kRate / 30 * 2)) {
            const int n = kRate / 60;
            static int16_t buf[kRate / 60];
            for (int i = 0; i < n; i++) {
                float v = 0.0f;
                if (!paused) {
                    int semis = kMelody[note];
                    if (semis >= 0) {
                        float f = midiFreq(semis);
                        v = 0.3f * wave(wave_kind, phase);
                        phase += f / kRate;
                        if (phase >= 1.0f) phase -= 1.0f;
                    }
                    noteT += 1.0f / kRate;
                    if (noteT >= kNoteSec / tempo) {
                        noteT = 0.0f;
                        note = (note + 1) % kNotes;
                    }
                }
                buf[i] = (int16_t)(v * 8000.0f);
            }
            SDL_QueueAudio(dev, buf, (uint32_t)(n * sizeof(int16_t)));
        }

        SDL_RenderPresent(ren);
        SDL_Delay(16);
        frames++;
        if (limit > 0 && frames >= limit) break;
    }
    std::printf("music frames=%ld note=%d wave=%d\n", frames, note, wave_kind);
    SDL_ClearQueuedAudio(dev);
    SDL_CloseAudioDevice(dev);
    SDL_DestroyRenderer(ren);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
