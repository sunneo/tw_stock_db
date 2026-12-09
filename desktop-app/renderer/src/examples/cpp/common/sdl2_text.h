// 在 SDL_Renderer 上用 7×13 點陣字畫英數字（同一列相連的點併成一個矩形，呼叫次數少很多）。
#ifndef FA_SDL2_TEXT_H
#define FA_SDL2_TEXT_H
#include "sdl2_min.h"
#include "font7x13.h"

static void sdlText(void* ren, int x, int y, const char* s, uint8_t r, uint8_t g, uint8_t b) {
    SDL_SetRenderDrawColor(ren, r, g, b, 255);
    for (int k = 0; s[k]; k++) {
        int ch = (unsigned char)s[k];
        if (ch < 32 || ch > 126) continue;
        const uint32_t* glyph = &kFont[(ch - 32) * kFontH];
        for (int row = 0; row < kFontH; row++) {
            int start = -1;
            for (int col = 0; col <= kFontW; col++) {
                bool lit = col < kFontW && (glyph[row] >> (kFontW - 1 - col) & 1u);
                if (lit && start < 0) start = col;
                if (!lit && start >= 0) {
                    SDL_Rect rc{x + k * kFontW + start, y + row, col - start, 1};
                    SDL_RenderFillRect(ren, &rc);
                    start = -1;
                }
            }
        }
    }
}
#endif
