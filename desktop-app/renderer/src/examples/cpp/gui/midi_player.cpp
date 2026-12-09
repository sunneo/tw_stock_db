// MIDI 播放器（C++ 版，對應 llc/gui/midi_player.ll）：解析標準 MIDI 檔（SMF 0／1、變長時間、running status、tempo 表），
// 12 聲部正弦合成，捲動的 piano roll。
// 空白＝暫停、R＝從頭、Esc 離開。
// 用法：midi_player [檔.mid|-] [跑幾幀後離開]。沒給檔或給 "-" 就用內嵌示範曲。
// 檔案用 fopen／fread 讀（wasm 的 wasi-libc 呼叫 llvm_host 的 stdio；run terminal 裡是終端機沙盒的檔案）。
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "../common/sdl2_text.h"

static const int kRate = 44100;
static const int kMaxNotes = 4096;
static const int kVoices = 12;
static const int kChunk = 512;                   // 一次合成的樣本數（約 12 毫秒）
static const uint32_t kTargetBytes = kRate / 12 * 2;   // 佇列保持約 80 毫秒：一幀比 16 毫秒長也不會斷音

struct Note { uint32_t start, end; uint8_t pitch, vel; };     // tick（不是秒）
static Note gNotes[kMaxNotes];
static int gNoteCount = 0;
static uint32_t gTicksPerQuarter = 480;
static uint32_t gTempo = 500000;                                 // 微秒／四分音符（預設 120 BPM）
static uint32_t gEndTick = 0;

// 內嵌示範曲：C 大調音階與和弦（tick；每拍 480）
static void loadDemo() {
    const int pitches[] = {60, 62, 64, 65, 67, 69, 71, 72};
    uint32_t t = 0;
    for (int i = 0; i < 8; i++) { gNotes[gNoteCount++] = Note{t, t + 480, (uint8_t)pitches[i], 90}; t += 480; }
    gNotes[gNoteCount++] = Note{t, t + 1440, 60, 80};
    gNotes[gNoteCount++] = Note{t, t + 1440, 64, 80};
    gNotes[gNoteCount++] = Note{t, t + 1440, 67, 80};
    gEndTick = t + 1440;
}

static bool readAll(const char* path, unsigned char** out, long* len) {
    FILE* f = std::fopen(path, "rb");
    if (!f) return false;
    std::fseek(f, 0, SEEK_END);
    long n = std::ftell(f);
    std::rewind(f);
    unsigned char* buf = (unsigned char*)std::malloc(n > 0 ? (size_t)n : 1);
    long got = (long)std::fread(buf, 1, (size_t)(n > 0 ? n : 0), f);
    std::fclose(f);
    *out = buf;
    *len = got;
    return true;
}

static uint32_t be32(const unsigned char* p) { return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3]; }
static uint16_t be16(const unsigned char* p) { return (uint16_t)((p[0] << 8) | p[1]); }

// 解析一個 MTrk；回傳讀到的位元組數（失敗回 -1）
static long parseTrack(const unsigned char* p, long len) {
    long i = 0;
    uint32_t tick = 0;
    unsigned char status = 0;
    // 目前按住的音：每個 (channel,pitch) 的開始 tick；簡化：以 pitch 為鍵（同音重疊少見）
    static uint32_t onAt[16][128];
    static bool isOn[16][128];
    while (i < len) {
        // 變長時間
        uint32_t delta = 0; int k = 0; unsigned char b;
        do { if (i >= len) return -1; b = p[i++]; delta = (delta << 7) | (b & 0x7F); k++; } while ((b & 0x80) && k < 4);
        tick += delta;
        if (i >= len) return -1;
        unsigned char s = p[i];
        if (s & 0x80) { status = s; i++; }           // 否則沿用 running status
        if (status == 0xFF) {                        // meta
            unsigned char type = p[i++];
            uint32_t mlen = 0; do { b = p[i++]; mlen = (mlen << 7) | (b & 0x7F); } while (b & 0x80);
            if (type == 0x51 && mlen == 3) gTempo = ((uint32_t)p[i] << 16) | ((uint32_t)p[i + 1] << 8) | p[i + 2];
            i += mlen;
        } else if (status == 0xF0 || status == 0xF7) {   // sysex
            uint32_t slen = 0; do { b = p[i++]; slen = (slen << 7) | (b & 0x7F); } while (b & 0x80);
            i += slen;
        } else {
            unsigned char kind = status & 0xF0, ch = status & 0x0F;
            int nData = (kind == 0xC0 || kind == 0xD0) ? 1 : 2;
            if (i + nData > len) return -1;
            unsigned char d1 = p[i], d2 = nData == 2 ? p[i + 1] : 0;
            i += nData;
            if (kind == 0x90 && d2 > 0) {            // note on
                if (isOn[ch][d1 & 127] && gNoteCount < kMaxNotes) { }
                onAt[ch][d1 & 127] = tick; isOn[ch][d1 & 127] = true;
            } else if (kind == 0x80 || (kind == 0x90 && d2 == 0)) {   // note off
                if (isOn[ch][d1 & 127] && gNoteCount < kMaxNotes) {
                    gNotes[gNoteCount++] = Note{onAt[ch][d1 & 127], tick, (uint8_t)(d1 & 127), 90};
                }
                isOn[ch][d1 & 127] = false;
            }
        }
        if (tick > gEndTick) gEndTick = tick;
    }
    return i;
}

static bool loadMidi(const char* path) {
    unsigned char* buf = nullptr; long len = 0;
    if (!readAll(path, &buf, &len) || len < 14) return false;
    if (std::memcmp(buf, "MThd", 4) != 0) { std::free(buf); return false; }
    uint32_t hl = be32(buf + 4);
    gTicksPerQuarter = be16(buf + 12);
    long p = 8 + (long)hl;
    while (p + 8 <= len) {
        uint32_t cl = be32(buf + p + 4);
        if (std::memcmp(buf + p, "MTrk", 4) == 0) parseTrack(buf + p + 8, (long)cl < len - p - 8 ? (long)cl : len - p - 8);
        p += 8 + (long)cl;
    }
    std::free(buf);
    return gNoteCount > 0;
}

static float midiHz(int pitch) { return 440.0f * std::pow(2.0f, (pitch - 69) / 12.0f); }

// 合成 kChunk 個樣本（從第 pos 個樣本開始）；音的頭尾漸進漸出，不會有爆音
static void synth(int16_t* buf, double pos, float* phase) {
    const double ticksPerSec = gTicksPerQuarter * 1e6 / gTempo;
    const double t0 = pos / kRate * ticksPerSec, t1 = (pos + kChunk) / kRate * ticksPerSec;
    static int active[64];
    int count = 0;
    for (int k = 0; k < gNoteCount && count < 64; k++)
        if (gNotes[k].start < t1 && gNotes[k].end > t0) active[count++] = k;
    for (int i = 0; i < kChunk; i++) {
        double tick = (pos + i) / kRate * ticksPerSec;
        float mix = 0.0f;
        int sounding = 0;
        for (int j = 0; j < count && sounding < kVoices; j++) {
            const Note& n = gNotes[active[j]];
            if (tick < n.start || tick >= n.end) continue;
            float in = (float)((tick - n.start) / ticksPerSec) / 0.005f;
            float out = (float)((n.end - tick) / ticksPerSec) / 0.02f;
            float env = in < out ? in : out;
            if (env > 1.0f) env = 1.0f;
            float& ph = phase[n.pitch & 127];                    // 相位跟著音高走，別的音結束時不會跳
            mix += 0.08f * env * (n.vel / 127.0f) * std::sin(2.0f * 3.14159265f * ph);
            ph += midiHz(n.pitch) / kRate;
            if (ph >= 1.0f) ph -= 1.0f;
            sounding++;
        }
        buf[i] = (int16_t)(mix * 16000.0f);
    }
}

static void box(void* ren, int x, int y, int w, int h, uint8_t r, uint8_t g, uint8_t b) {
    SDL_Rect rc{x, y, w, h};
    SDL_SetRenderDrawColor(ren, r, g, b, 255);
    SDL_RenderFillRect(ren, &rc);
}

// 畫面與 llc 版相同：由右往左捲動的 piano roll（白線＝現在，亮色＝正在響的音）、進度列、說明
static void draw(void* ren, double nowSec, double songSec, bool paused, bool fromFile) {
    SDL_SetRenderDrawColor(ren, 16, 18, 26, 255);
    SDL_RenderClear(ren);
    const double secPerTick = gTempo / 1e6 / gTicksPerQuarter;
    int drawn = 0;
    for (int k = 0; k < gNoteCount && drawn < 190; k++) {
        double s = gNotes[k].start * secPerTick, e = gNotes[k].end * secPerTick;
        int x0 = 100 + (int)((s - nowSec) * 60), x1 = 100 + (int)((e - nowSec) * 60);
        if (x1 <= 0 || x0 >= 640) continue;
        bool on = s <= nowSec && e > nowSec;
        box(ren, x0, (96 - gNotes[k].pitch) * 4 + 6, x1 - x0 > 2 ? x1 - x0 : 2, 3, on ? 255 : 80, on ? 210 : 170, on ? 80 : 230);
        drawn++;
    }
    box(ren, 100, 0, 1, 250, 255, 255, 255);
    box(ren, 0, 246, (int)(640 * (nowSec < songSec ? nowSec / songSec : 1.0)), 4, 90, 200, 120);
    if (paused) { box(ren, 590, 10, 8, 20, 255, 180, 60); box(ren, 606, 10, 8, 20, 255, 180, 60); }
    char line[48];
    std::snprintf(line, sizeof line, "%s  NOTES %d", paused ? "PAUSED " : "PLAYING", gNoteCount);
    sdlText(ren, 8, 262, line, 255, 210, 90);
    sdlText(ren, 8, 280, "SPACE PAUSE  R RESTART  ESC QUIT", 220, 220, 220);
    sdlText(ren, 8, 298, fromFile ? "SOURCE: FILE" : "SOURCE: DEMO", 220, 220, 220);
    SDL_RenderPresent(ren);
}

int main(int argc, char** argv) {
    const char* file = argc >= 2 ? argv[1] : "-";
    long limit = argc >= 3 ? std::strtol(argv[2], nullptr, 10) : 0;
    bool fromFile = std::strcmp(file, "-") != 0 && loadMidi(file);
    if (!fromFile) {
        if (std::strcmp(file, "-") != 0) std::printf("讀不到 MIDI，改用內嵌示範曲\n");
        gNoteCount = 0; gEndTick = 0; loadDemo();
    }
    std::printf("midi notes=%d ticks=%u tempo=%u\n", gNoteCount, (unsigned)gEndTick, (unsigned)gTempo);

    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    void* win = SDL_CreateWindow("C++ MIDI player", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, 640, 320, SDL_WINDOW_SHOWN);
    void* ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED);
    struct { int32_t freq; uint16_t format; uint8_t channels, silence; uint16_t samples, pad; uint32_t size; void* cb; void* ud; } want{}, have{};
    want.freq = kRate; want.format = AUDIO_S16LSB; want.channels = 1; want.samples = 512;
    uint32_t dev = SDL_OpenAudioDevice(nullptr, 0, &want, &have, 0);
    if (dev == 0) { std::printf("音訊裝置開啟失敗\n"); return 1; }
    SDL_PauseAudioDevice(dev, 0);

    double songSec = (double)gEndTick * gTempo / 1e6 / gTicksPerQuarter;
    double tSamples = 0.0;                    // 已合成的樣本數
    long frames = 0;
    bool running = true;
    static float phase[128];
    bool paused = false;

    while (running) {
        SDL_Event e;
        while (SDL_PollEvent(&e)) {
            if (e.type == SDL_QUIT) { running = false; break; }
            if (e.type != SDL_KEYDOWN) continue;
            int32_t sc = sdl_event_scancode(&e);
            if (sc == SDL_SCANCODE_ESCAPE) { running = false; break; }
            if (sc == 44) { paused = !paused; if (paused) { tSamples -= SDL_GetQueuedAudioSize(dev) / 2; SDL_ClearQueuedAudio(dev); } }   // 空白
            else if (sc == 21) { tSamples = 0.0; SDL_ClearQueuedAudio(dev); }   // R
        }
        if (!running) break;
        while (!paused && SDL_GetQueuedAudioSize(dev) < kTargetBytes) {
            static int16_t buf[kChunk];
            synth(buf, tSamples, phase);
            SDL_QueueAudio(dev, buf, (uint32_t)sizeof(buf));
            tSamples += kChunk;
        }
        double heard = (tSamples - SDL_GetQueuedAudioSize(dev) / 2) / kRate;   // 扣掉還在佇列裡的
        draw(ren, heard > 0 ? heard : 0, songSec, paused, fromFile);
        SDL_Delay(16);
        frames++;
        if (limit > 0 && frames >= limit) break;
        if (tSamples / kRate > songSec + 1.0) break;   // 播完就結束
    }
    std::printf("midi frames=%ld seconds=%.2f\n", frames, tSamples / kRate);
    SDL_ClearQueuedAudio(dev);
    SDL_CloseAudioDevice(dev);
    SDL_DestroyRenderer(ren);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
