// SDL2 乒乓球（C++ 版，對應 llc/game/sdl2_pong.ll）。
// 操作：W／S 或 ↑／↓ 或滑鼠上下控制左邊球拍，右邊是電腦；Esc 離開。
// 命令列第一個參數＝跑幾幀後自動結束（測試用）；沒給就一直跑。
// 結束時印出 "frames=%d best=%d"；每次漏接印 "missed! rally = %d"。
#include <cstdio>
#include <cstdlib>
#include "../common/sdl2_text.h"

static const int W = 640, H = 440, FIELD_H = 400;      // 下方 40 像素放說明文字
static const int PADDLE_X = 20, AI_X = 610, PADDLE_W = 10, PADDLE_H = 70;
static const float AI_SPEED = 3.0f;
static const int BALL = 10;

struct Game {
    float paddleY;   // 左邊球拍中心 y
    float aiY;       // 電腦球拍中心 y
    float bx, by, vx, vy;
    int rally, best;
    uint32_t seed;
    bool up, down;
};

static uint32_t rnd(Game& g) {
    g.seed = g.seed * 1103515245u + 12345u;
    return (g.seed >> 16) & 0x7fff;
}

static void serve(Game& g, int dir) {
    g.bx = W / 2.0f;
    g.by = FIELD_H / 2.0f;
    float ang = ((float)(rnd(g) % 61) - 30.0f) * 0.0174533f;   // ±30 度
    float speed = 5.0f + (float)(g.rally < 10 ? g.rally : 10) * 0.2f;
    g.vx = (float)dir * speed * (float)__builtin_cos(ang);
    g.vy = speed * (float)__builtin_sin(ang);
}

static void clampPaddle(float& y) {
    float lo = PADDLE_H / 2.0f, hi = FIELD_H - PADDLE_H / 2.0f;
    if (y < lo) y = lo;
    if (y > hi) y = hi;
}

static bool touches(float ballY, float paddleY) {
    return ballY + BALL >= paddleY - PADDLE_H / 2.0f && ballY <= paddleY + PADDLE_H / 2.0f;
}

// 回傳 false＝要結束（Esc 或視窗關閉）
static bool pump(Game& g, void* win) {
    (void)win;
    SDL_Event e;
    while (SDL_PollEvent(&e)) {
        if (e.type == SDL_QUIT) return false;
        if (e.type == SDL_KEYDOWN || e.type == SDL_KEYUP) {
            bool down = e.type == SDL_KEYDOWN;
            int32_t sc = sdl_event_scancode(&e);
            if (down && sc == SDL_SCANCODE_ESCAPE) return false;
            if (sc == SDL_SCANCODE_W || sc == SDL_SCANCODE_UP) g.up = down;
            if (sc == SDL_SCANCODE_S || sc == SDL_SCANCODE_DOWN) g.down = down;
        } else if (e.type == SDL_MOUSEMOTION) {
            g.paddleY = (float)sdl_event_i32(&e, 24);   // y
        }
    }
    return true;
}

static void step(Game& g) {
    if (g.up) g.paddleY -= 7.0f;
    if (g.down) g.paddleY += 7.0f;
    clampPaddle(g.paddleY);
    // 電腦：追著球走，速度有上限，球夠快、角度夠斜就接不到
    float diff = g.by + BALL / 2.0f - g.aiY;
    g.aiY += diff > AI_SPEED ? AI_SPEED : (diff < -AI_SPEED ? -AI_SPEED : diff);
    clampPaddle(g.aiY);

    g.bx += g.vx;
    g.by += g.vy;
    if (g.by < 0) { g.by = -g.by; g.vy = -g.vy; }
    if (g.by > FIELD_H - BALL) { g.by = 2 * (FIELD_H - BALL) - g.by; g.vy = -g.vy; }

    // 左邊球拍
    if (g.vx < 0 && g.bx <= PADDLE_X + PADDLE_W && g.bx + BALL >= PADDLE_X && touches(g.by, g.paddleY)) {
        g.bx = PADDLE_X + PADDLE_W;
        g.vx = -g.vx;
        g.rally++;
        if (g.rally > g.best) g.best = g.rally;
    }
    // 電腦球拍
    if (g.vx > 0 && g.bx + BALL >= AI_X && g.bx <= AI_X + PADDLE_W && touches(g.by, g.aiY)) {
        g.bx = AI_X - BALL;
        g.vx = -g.vx;
    }
    // 漏接（任一邊）
    if (g.bx + BALL < 0 || g.bx > W) {
        bool playerMissed = g.bx < 0;
        if (playerMissed) {
            std::printf("missed! rally = %d\n", g.rally);
            g.rally = 0;
        }
        serve(g, playerMissed ? 1 : -1);
    }
}

static void fillRect(void* r, int x, int y, int w, int h) {
    SDL_Rect rc{x, y, w, h};
    SDL_RenderFillRect(r, &rc);
}

static void draw(void* r, const Game& g) {
    SDL_SetRenderDrawColor(r, 10, 10, 20, 255);
    SDL_RenderClear(r);
    // 中線
    SDL_SetRenderDrawColor(r, 60, 60, 80, 255);
    for (int y = 0; y < FIELD_H; y += 24) fillRect(r, W / 2 - 2, y, 4, 12);
    // 球拍與球
    SDL_SetRenderDrawColor(r, 230, 230, 240, 255);
    fillRect(r, PADDLE_X, (int)(g.paddleY - PADDLE_H / 2.0f), PADDLE_W, PADDLE_H);
    fillRect(r, AI_X, (int)(g.aiY - PADDLE_H / 2.0f), PADDLE_W, PADDLE_H);
    fillRect(r, (int)g.bx, (int)g.by, BALL, BALL);
    char line[48];
    sdlText(r, 8, 412, "W/S OR UP DOWN: MOVE", 235, 235, 235);
    std::snprintf(line, sizeof line, "RALLY %d  BEST %d  ESC QUIT", g.rally, g.best);
    sdlText(r, 8, 424, line, 235, 235, 235);
    SDL_RenderPresent(r);
}

int main(int argc, char** argv) {
    long limit = argc >= 2 ? std::strtol(argv[1], nullptr, 10) : 0;
    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    void* win = SDL_CreateWindow("C++ pong SDL", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, W, H, SDL_WINDOW_SHOWN);
    void* ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC);

    Game g{};
    g.paddleY = g.aiY = FIELD_H / 2.0f;
    g.seed = 20261209u;
    serve(g, 1);

    long frames = 0;
    bool running = true;
    while (running) {
        running = pump(g, win);
        if (!running) break;
        step(g);
        draw(ren, g);
        SDL_Delay(16);
        frames++;
        if (limit > 0 && frames >= limit) break;
    }
    std::printf("frames=%ld best=%d\n", frames, g.best);
    SDL_DestroyRenderer(ren);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
