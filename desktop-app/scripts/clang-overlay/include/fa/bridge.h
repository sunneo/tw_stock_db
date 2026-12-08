/* fa/bridge.h — 模擬器（floating-assistant 終端機）與 wasm 程式之間的橋接介面（本專案自寫）。
 * 這些函式由主機在 wasm 模組的 "env" 匯入中提供；程式用 extern 宣告即可，連結時加 -Wl,--allow-undefined。
 * 目前有實作的只有下列這組（doomgeneric 試跑用）；其他 SDL／GL／CL 函式不在這裡宣告。
 */
#ifndef FA_BRIDGE_H
#define FA_BRIDGE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* 送出一幀畫面：px 是 w*h 個 0xAARRGGBB 像素（與 doomgeneric 的 DG_ScreenBuffer 相同格式）。 */
void fa_dg_present(const uint32_t *px, int w, int h);

/* 取一個按鍵事件：沒有事件回 -1；有就回 (pressed << 8) | doomkey。 */
int fa_dg_next_key(void);

/* 讓主機等待 ms 毫秒（無頭版可以不等）。 */
void fa_dg_sleep_ms(uint32_t ms);

#ifdef __cplusplus
}
#endif

#endif /* FA_BRIDGE_H */
