/* 565 → X8R8G8B8 整面展開（與 ddraw_shim.c present() 的客體迴圈逐位元相同：高位元複製到低位元）。
 * 一次 8 像素（兩個 v128），尾端逐像素。位址就是客體位址（記憶體為匯入）。 */
typedef unsigned short u16;
typedef unsigned int u32;
typedef __attribute__((vector_size(16), aligned(2))) u16 v8h;
typedef __attribute__((vector_size(16), aligned(4))) u32 v4u;
typedef __attribute__((vector_size(8))) u16 v4h;

#define EXPAND(v) ((((v) & 0xF800u) << 8) | (((v) & 0xE000u) << 3) | (((v) & 0x07E0u) << 5) | \
                   (((v) & 0x0600u) >> 1) | (((v) & 0x001Fu) << 3) | (((v) & 0x001Cu) >> 2))

__attribute__((export_name("conv565")))
void conv565(u32 src, u32 spitch, u32 dst, u32 w, u32 h) {
  for (u32 y = 0; y < h; y++) {
    const u16 *s = (const u16 *)(__SIZE_TYPE__)(src + y * spitch);
    u32 *d = (u32 *)(__SIZE_TYPE__)(dst + y * w * 4);
    u32 x = 0;
    for (; x + 8 <= w; x += 8) {
      v8h p = *(const v8h *)(s + x);
      v4u a = __builtin_convertvector(__builtin_shufflevector(p, p, 0, 1, 2, 3), v4u);
      v4u b = __builtin_convertvector(__builtin_shufflevector(p, p, 4, 5, 6, 7), v4u);
      *(v4u *)(d + x) = EXPAND(a);
      *(v4u *)(d + x + 4) = EXPAND(b);
    }
    for (; x < w; x++) { u32 v = s[x]; d[x] = EXPAND(v); }
  }
}
