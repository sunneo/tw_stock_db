// SDL2 小鋼琴（C++ 版，對應 llc/game/sdl2_piano.ll）：8 鍵（A S D F G H J K＝C4 到 C5），PCM 經 SDL_QueueAudio 佇列模式送出。
// 按住鍵發音、放開停止；Esc 離開。命令列第一個參數＝自動彈奏並跑幾幀後離開（測試用）。
// 只用佇列模式（callback 給 NULL）。音訊裝置一開始是暫停的，SDL_PauseAudioDevice(dev, 0) 才開始播。
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include "../common/sdl2_text.h"

static const int kRate = 44100;
static const int kChunk = 512;                   // 一次送出的樣本數（約 12 毫秒）
static const uint32_t kTargetBytes = kRate / 12 * 2;   // 佇列保持約 80 毫秒：一幀比 16 毫秒長也不會斷音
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

// 一段樣本：基音加兩個泛音，音量漸進漸出（開始、放開、換音時不會有爆音）
struct Voice { float phase = 0, gain = 0, freq = 0; };

static void queueChunk(uint32_t dev, Voice& v, float want) {
    static int16_t buf[kChunk];
    for (int i = 0; i < kChunk; i++) {
        bool change = want > 0 && v.freq != want;
        if (change && v.gain <= 0) { v.freq = want; v.phase = 0; change = false; }
        float target = (want > 0 && !change) ? 1.0f : 0.0f;
        v.gain += target > v.gain ? 1.0f / 256 : (target < v.gain ? -1.0f / 512 : 0.0f);
        if (v.gain < 0) v.gain = 0;
        float a = v.phase * 6.2831853f;
        float s = std::sin(a) + 0.35f * std::sin(2 * a) + 0.15f * std::sin(3 * a);
        buf[i] = (int16_t)(s * v.gain * 5000.0f);
        v.phase += v.freq / kRate;
        if (v.phase >= 1.0f) v.phase -= 1.0f;
    }
    SDL_QueueAudio(dev, buf, sizeof(buf));
}

// 畫面與 llc 版相同：8 個琴鍵（按下的變亮）加操作說明
static void draw(void* ren, const bool* held, long notes) {
    SDL_SetRenderDrawColor(ren, 20, 22, 30, 255);
    SDL_RenderClear(ren);
    for (int k = 0; k < 8; k++) {
        SDL_Rect rc{k * 80 + 4, 10, 72, 180};
        SDL_SetRenderDrawColor(ren, held[k] ? 255 : 70, held[k] ? 200 : 74, (uint8_t)(k * 28 + 40), 255);
        SDL_RenderFillRect(ren, &rc);
    }
    char line[48];
    sdlText(ren, 8, 200, "A S D F G H J K = C4 TO C5", 235, 235, 235);
    std::snprintf(line, sizeof line, "ESC QUIT  NOTES PLAYED %ld", notes);
    sdlText(ren, 8, 218, line, 235, 235, 235);
    SDL_RenderPresent(ren);
}

int main(int argc, char** argv) {
    long limit = argc >= 2 ? std::strtol(argv[1], nullptr, 10) : 0;
    bool autoplay = limit > 0;
    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    void* win = SDL_CreateWindow("C++ piano SDL", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, 640, 250, SDL_WINDOW_SHOWN);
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
    Voice voice;
    long notes = 0;
    int playing = -1;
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
        int k = -1;
        for (int i = 0; i < 8; i++) if (held[i]) { k = i; break; }
        if (k != playing) { if (k >= 0) notes++; playing = k; }
        while (SDL_GetQueuedAudioSize(dev) < kTargetBytes) queueChunk(dev, voice, k >= 0 ? kFreq[k] : 0.0f);
        draw(ren, held, notes);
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
