/* FFmpeg 的 indeo3／indeo5 解碼器與宿主之間的膠合層（本專案自寫；FFmpeg 原始碼不改、不放在本專案）。
 * SPDX-License-Identifier: LGPL-2.1-or-later（與連結的 FFmpeg 相同）
 * 只實作兩個解碼器實際呼叫到的 libavutil／libavcodec 函式，其餘不連結。
 * 匯出：iv_open／iv_close／iv_input／iv_decode／iv_plane／iv_stride／iv_convert／iv_output。 */
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include "libavutil/frame.h"
#include "libavutil/mem.h"
#include "libavutil/error.h"
#include "libavutil/imgutils.h"
#include "libavcodec/avcodec.h"
#include "libavcodec/codec_internal.h"
#include "libavcodec/packet.h"

#define EXPORT(n) __attribute__((export_name(#n)))
extern const FFCodec ff_indeo3_decoder, ff_indeo5_decoder;

/* ---- libavutil ---- */
void *av_malloc(size_t n) { void *p = NULL; return posix_memalign(&p, 32, n ? n : 1) ? NULL : p; }
void *av_mallocz(size_t n) { void *p = av_malloc(n); if (p) memset(p, 0, n); return p; }
void *av_calloc(size_t a, size_t b) { return b && a > (size_t)0x7fffffff / b ? NULL : av_mallocz(a * b); }
void *av_malloc_array(size_t a, size_t b) { return b && a > (size_t)0x7fffffff / b ? NULL : av_malloc(a * b); }
void *av_realloc_f(void *p, size_t a, size_t b) { void *r = b && a > (size_t)0x7fffffff / b ? NULL : realloc(p, a * b); if (!r) free(p); return r; }
void av_free(void *p) { free(p); }
void av_freep(void *p) { void *v; memcpy(&v, p, sizeof v); memset(p, 0, sizeof v); free(v); }
void av_log(void *c, int l, const char *f, ...) { }
void avpriv_request_sample(void *c, const char *f, ...) { }
void avpriv_report_missing_feature(void *c, const char *f, ...) { }
int av_image_check_size(unsigned w, unsigned h, int o, void *c) { return w && h && w <= 4096 && h <= 4096 ? 0 : AVERROR_INVALIDDATA; }
int av_image_check_size2(unsigned w, unsigned h, int64_t m, enum AVPixelFormat f, int o, void *c) { return av_image_check_size(w, h, o, c); }
void av_image_copy_plane(uint8_t *d, int ds, const uint8_t *s, int ss, int n, int h) { for (; h > 0; h--, d += ds, s += ss) memcpy(d, s, n); }

/* 畫格：一塊記憶體放三個平面，指標存在 opaque */
AVFrame *av_frame_alloc(void) { return av_mallocz(sizeof(AVFrame)); }
void av_frame_unref(AVFrame *f) { if (f) { free(f->opaque); memset(f, 0, sizeof *f); } }
void av_frame_free(AVFrame **f) { if (*f) { av_frame_unref(*f); free(*f); *f = NULL; } }
void av_frame_move_ref(AVFrame *d, AVFrame *s) { *d = *s; memset(s, 0, sizeof *s); }

/* ---- libavcodec ---- */
int ff_set_dimensions(AVCodecContext *c, int w, int h) {
  if (av_image_check_size(w, h, 0, c)) return AVERROR_INVALIDDATA;
  c->width = c->coded_width = w; c->height = c->coded_height = h; return 0;
}
int ff_get_buffer(AVCodecContext *c, AVFrame *f, int flags) {   /* YUV 4:1:0 */
  int ys = FFALIGN(c->width, 32) + 32, cs = FFALIGN(ys / 4, 32), ch = AV_CEIL_RSHIFT(c->height, 2);
  int yh = FFALIGN(c->height, 32) + 16, cah = FFALIGN(ch, 32) + 16;
  uint8_t *b = av_mallocz(ys * yh + 2 * cs * cah);
  if (!b) return AVERROR(ENOMEM);
  av_frame_unref(f);
  f->opaque = b; f->width = c->width; f->height = c->height; f->format = c->pix_fmt;
  f->data[0] = b; f->data[1] = b + ys * yh; f->data[2] = f->data[1] + cs * cah;
  f->linesize[0] = ys; f->linesize[1] = f->linesize[2] = cs;
  return 0;
}

/* ---- 對宿主的介面 ---- */
typedef struct { AVCodecContext c; const FFCodec *k; AVFrame *f; uint8_t *in, *out, *line; size_t incap, outcap, linecap; int have; } Dec;

static int need(uint8_t **p, size_t *cap, size_t n) {
  if (n <= *cap) return 1;
  free(*p); *p = av_malloc(n); *cap = *p ? n : 0; return *p != NULL;
}
EXPORT(iv_close) void iv_close(Dec *d) {
  if (!d) return;
  if (d->k && d->c.priv_data && d->k->close) d->k->close(&d->c);
  av_frame_free(&d->f); free(d->c.priv_data); free(d->in); free(d->out); free(d->line); free(d);
}
/* codec：3 或 5 */
EXPORT(iv_open) Dec *iv_open(int codec, int w, int h) {
  Dec *d;
  if (av_image_check_size(w, h, 0, NULL) || !(d = av_mallocz(sizeof *d))) return NULL;
  d->k = codec == 3 ? &ff_indeo3_decoder : &ff_indeo5_decoder;
  d->c.codec = &d->k->p; d->c.codec_id = d->k->p.id; d->c.width = d->c.coded_width = w; d->c.height = d->c.coded_height = h;
  d->c.priv_data = av_mallocz(d->k->priv_data_size); d->f = av_frame_alloc();
  if (!d->c.priv_data || !d->f || d->k->init(&d->c) < 0) { iv_close(d); return NULL; }
  return d;
}
EXPORT(iv_input) uint8_t *iv_input(Dec *d, int n) {
  if (n < 0 || !need(&d->in, &d->incap, (size_t)n + AV_INPUT_BUFFER_PADDING_SIZE)) return NULL;
  memset(d->in + n, 0, AV_INPUT_BUFFER_PADDING_SIZE); return d->in;
}
/* 回傳 1＝有新畫格，0＝沒有新畫格（沿用上一格），負值＝錯誤 */
EXPORT(iv_decode) int iv_decode(Dec *d, int n) {
  AVPacket p; AVFrame *f = av_frame_alloc(); int got = 0, r;
  if (!f) return AVERROR(ENOMEM);
  memset(&p, 0, sizeof p); p.data = d->in; p.size = n;
  r = d->k->cb.decode(&d->c, f, &got, &p);
  if (r < 0 || !got) { av_frame_free(&f); return r < 0 ? r : 0; }
  av_frame_free(&d->f); d->f = f; d->have = 1; return 1;
}
EXPORT(iv_plane) uint8_t *iv_plane(Dec *d, int i) { return d->have ? d->f->data[i] : NULL; }
EXPORT(iv_stride) int iv_stride(Dec *d, int i) { return d->f->linesize[i]; }
EXPORT(iv_width) int iv_width(Dec *d) { return d->f->width; }
EXPORT(iv_height) int iv_height(Dec *d) { return d->f->height; }

static inline int c8(int v) { return v < 0 ? 0 : v > 255 ? 255 : v; }
/* 目前畫格 → RGB（BT.601 有限範圍；色度以取樣點置中的雙線性放大）。
 * bpp：24／32＝BGR(X)，15＝555，16＝565；flip＝由下往上。列寬對齊 4 位元組。回傳緩衝區位址。 */
EXPORT(iv_convert) uint8_t *iv_convert(Dec *d, int bpp, int flip) {
  static const uint8_t W[4] = { 3, 1, 7, 5 };   /* 左（上）鄰的權重 /8 */
  int w, h, cw, ch, x, y, k, st, bytes = bpp == 32 ? 4 : bpp == 24 ? 3 : 2; int16_t *u, *v;
  if (!d->have) return NULL;
  w = d->f->width; h = d->f->height; cw = (w + 3) >> 2; ch = (h + 3) >> 2; st = (w * bytes + 3) & ~3;
  if (!need(&d->out, &d->outcap, (size_t)st * h) || !need(&d->line, &d->linecap, (size_t)(w + 4) * 4)) return NULL;
  u = (int16_t *)d->line; v = u + w + 4;
  for (y = 0; y < h; y++) {
    int cy = y >> 2, y0 = (y & 3) < 2 ? cy - 1 : cy, wy = W[y & 3], y1 = y0 + 1;
    const uint8_t *Y = d->f->data[0] + y * d->f->linesize[0]; uint8_t *o = d->out + (flip ? h - 1 - y : y) * st;
    if (y0 < 0) y0 = 0; if (y1 >= ch) y1 = ch - 1;
    for (k = 0; k < 2; k++) {
      const uint8_t *a = d->f->data[1 + k] + y0 * d->f->linesize[1 + k], *b = d->f->data[1 + k] + y1 * d->f->linesize[1 + k];
      int16_t *t = k ? v : u; int l = 0, r = a[0] * wy + b[0] * (8 - wy);
      l = r;
      for (x = 0; x < w; x += 4) {   /* l＝左鄰、m＝本格、r＝右鄰 */
        int m = r, i = (x >> 2) + 1; if (i >= cw) i = cw - 1;
        r = a[i] * wy + b[i] * (8 - wy);
        t[x] = l * 3 + m * 5; t[x + 1] = l + m * 7; t[x + 2] = m * 7 + r; t[x + 3] = m * 5 + r * 3; l = m;
      }
    }
    for (x = 0; x < w; x++) {   /* 色度為 64 倍；係數 16.16 */
      int c = (Y[x] - 16) * 76309 + 32768, U = u[x] - 8192, V = v[x] - 8192;
      int R = c8((c + ((V * 104597) >> 6)) >> 16), G = c8((c - ((U * 25675 + V * 53279) >> 6)) >> 16), B = c8((c + ((U * 132201) >> 6)) >> 16);
      if (bytes == 4) ((uint32_t *)o)[x] = B | G << 8 | R << 16;
      else if (bytes == 3) { o[3 * x] = B; o[3 * x + 1] = G; o[3 * x + 2] = R; }
      else ((uint16_t *)o)[x] = bpp == 15 ? (R >> 3) << 10 | (G >> 3) << 5 | B >> 3 : (R >> 3) << 11 | (G >> 2) << 5 | B >> 3;
    }
  }
  return d->out;
}
