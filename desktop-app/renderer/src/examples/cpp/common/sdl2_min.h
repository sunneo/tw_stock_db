// 最小的 SDL2 宣告（不需要 SDL 標頭）。只包含 llvm_host.js 實作的函式與結構偏移。
// SDL_Event 是 56 位元組的 union；鍵盤 scancode 在 +16；滑鼠 x 在 +20、y 在 +24（與 SDL 2.0 結構一致）。
#ifndef FA_SDL2_MIN_H
#define FA_SDL2_MIN_H
#include <cstdint>

struct SDL_Rect { int32_t x, y, w, h; };
union SDL_Event { uint32_t type; unsigned char bytes[56]; };

#define SDL_INIT_VIDEO 0x20u
#define SDL_WINDOWPOS_UNDEFINED 0x1FFF0000
#define SDL_WINDOW_SHOWN 0x4u
#define SDL_RENDERER_ACCELERATED 0x2
#define SDL_RENDERER_PRESENTVSYNC 0x4

#define SDL_QUIT 0x100
#define SDL_KEYDOWN 0x300
#define SDL_KEYUP 0x301
#define SDL_MOUSEMOTION 0x400
#define SDL_MOUSEBUTTONDOWN 0x401
#define SDL_MOUSEBUTTONUP 0x402
#define SDL_MOUSEWHEEL 0x403

#define AUDIO_S16LSB 0x8010

#define SDL_SCANCODE_ESCAPE 41
#define SDL_SCANCODE_S 22
#define SDL_SCANCODE_W 26
#define SDL_SCANCODE_DOWN 81
#define SDL_SCANCODE_UP 82

static inline int32_t sdl_event_scancode(const SDL_Event* e) {
    return (int32_t)(e->bytes[16] | (e->bytes[17] << 8) | (e->bytes[18] << 16) | (e->bytes[19] << 24));
}
static inline int32_t sdl_event_i32(const SDL_Event* e, int off) {
    return (int32_t)(e->bytes[off] | (e->bytes[off + 1] << 8) | (e->bytes[off + 2] << 16) | (e->bytes[off + 3] << 24));
}

extern "C" {
int SDL_Init(uint32_t flags);
void SDL_Quit(void);
void* SDL_CreateWindow(const char* title, int x, int y, int w, int h, uint32_t flags);
void SDL_DestroyWindow(void* win);
void SDL_SetWindowTitle(void* win, const char* title);
void* SDL_CreateRenderer(void* win, int index, uint32_t flags);
void SDL_DestroyRenderer(void* r);
int SDL_SetRenderDrawColor(void* r, uint8_t R, uint8_t G, uint8_t B, uint8_t A);
int SDL_RenderClear(void* r);
int SDL_RenderFillRect(void* r, const SDL_Rect* rect);
int SDL_RenderDrawRect(void* r, const SDL_Rect* rect);
int SDL_RenderDrawLine(void* r, int x1, int y1, int x2, int y2);
int SDL_RenderDrawPoint(void* r, int x, int y);
void SDL_RenderPresent(void* r);
int SDL_PollEvent(SDL_Event* e);
void SDL_Delay(uint32_t ms);
uint32_t SDL_OpenAudioDevice(const char* dev, int iscapture, const void* want, void* have, int allowed);
int SDL_QueueAudio(uint32_t dev, const void* data, uint32_t len);
uint32_t SDL_GetQueuedAudioSize(uint32_t dev);
void SDL_ClearQueuedAudio(uint32_t dev);
void SDL_PauseAudioDevice(uint32_t dev, int pause_on);
void SDL_CloseAudioDevice(uint32_t dev);
uint32_t SDL_GetTicks(void);
}
#endif
