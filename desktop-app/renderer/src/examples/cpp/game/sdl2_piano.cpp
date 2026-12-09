// SDL2 小鋼琴（C++ 版，對應 llc/game/sdl2_piano.ll）：8 鍵（A S D F G H J K＝C4 到 C5），方波 PCM 經 SDL_QueueAudio 佇列模式送出。
// 按住鍵發音、放開停止；Esc 離開。命令列第一個參數＝自動彈奏並跑幾幀後離開（測試用）。
// 只用佇列模式（callback 給 NULL）。音訊裝置一開始是暫停的，SDL_PauseAudioDevice(dev, 0) 才開始播。
#include <cstdio>
#include <cstdlib>
#include "../common/sdl2_min.h"

static const int kRate = 44100;
static const int kChunk = kRate / 60;            // 每幀約 1/60 秒的樣本
static const float kFreq[8] = {261.63f, 293.66f, 329.63f, 349.23f, 392.00f, 440.00f, 493.88f, 523.25f};
static const int kScan[8] = {4, 22, 7, 9, 10, 11, 13, 14};   // A S D F G H J K 的 scancode

struct AudioSpecLayout {          // SDL_AudioSpec 的前 16 位元組（欄位偏移與 SDL 2.0 一致）
    int32_t freq;                  // +0
    uint16_t format;               // +4
    uint8_t channels;              // +6
    uint8_t silence;               // +7
    uint16_t samples;              // +8
    uint16_t padding;              // +10
    uint32_t size;                 // +12
    void* callback;                // +16
    void* userdata;                // +24
};

static void queueTone(uint32_t dev, float freq, int phaseOffset, int* phase) {
    static int16_t buf[kChunk];
    int period = (int)(kRate / freq);
    if (period < 2) period = 2;
    for (int i = 0; i < kChunk; i++) {
        int p = (*phase + i) % period;
        buf[i] = (int16_t)(p < period / 2 ? 3000 : -3000);
    }
    *phase = (*phase + kChunk) % period;
    (void)phaseOffset;
    SDL_QueueAudio(dev, buf, sizeof(buf));
}

int main(int argc, char** argv) {
    long limit = argc >= 2 ? std::strtol(argv[1], nullptr, 10) : 0;
    bool autoplay = limit > 0;
    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    void* win = SDL_CreateWindow("C++ piano SDL", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, 480, 160, SDL_WINDOW_SHOWN);
    void* ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED);

    AudioSpecLayout want{}, have{};
    want.freq = kRate;
    want.format = AUDIO_S16LSB;
    want.channels = 1;
    want.samples = 512;
    want.callback = nullptr;
    uint32_t dev = SDL_OpenAudioDevice(nullptr, 0, &want, &have, 0);
    if (dev == 0) { std::printf("音訊裝置開啟失敗\n"); return 1; }
    SDL_PauseAudioDevice(dev, 0);

    bool held[8] = {false, false, false, false, false, false, false, false};
    int phase = 0;
    long frames = 0;
    bool running = true;
    while (running) {
        SDL_Event e;
        while (SDL_PollEvent(&e)) {
            if (e.type == SDL_QUIT) { running = false; break; }
            if (e.type == SDL_KEYDOWN || e.type == SDL_KEYUP) {
                int32_t sc = sdl_event_scancode(&e);
                if (e.type == SDL_KEYDOWN && sc == SDL_SCANCODE_ESCAPE) { running = false; break; }
                for (int k = 0; k < 8; k++) if (sc == kScan[k]) held[k] = (e.type == SDL_KEYDOWN);
            }
        }
        if (!running) break;
        if (autoplay) {                       // 自動彈奏：每 30 幀換一個音（C 大調音階）
            for (int k = 0; k < 8; k++) held[k] = (((frames / 30) % 8) == k);
        }
        // 保持佇列不要太長：只有在佇列快空時才補一幀的樣本
        if (SDL_GetQueuedAudioSize(dev) < (uint32_t)(kChunk * 2)) {
            int k = -1;
            for (int i = 0; i < 8; i++) if (held[i]) { k = i; break; }
            if (k >= 0) queueTone(dev, kFreq[k], 0, &phase);
            else {
                static int16_t silence[kChunk];
                SDL_QueueAudio(dev, silence, sizeof(silence));
            }
        }
        SDL_RenderPresent(ren);
        SDL_Delay(16);
        frames++;
        if (autoplay && frames >= limit) break;
    }
    SDL_ClearQueuedAudio(dev);
    SDL_CloseAudioDevice(dev);
    std::printf("frames=%ld\n", frames);
    SDL_DestroyRenderer(ren);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
