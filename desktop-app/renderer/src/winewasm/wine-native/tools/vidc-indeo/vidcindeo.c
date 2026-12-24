/* Indeo 3／5 影像解碼驅動（PE32，獨立、不用 CRT）。msvfw32 以 Drivers32 的 vidc.iv31／iv32／iv50 載入。
 * 只處理驅動訊息與格式檢查，壓縮資料以 int 0xfa 交給宿主（../../indeo_host.js）解碼並寫回 RGB。
 * 不支援壓縮、縮放與 8 位元輸出：回 ICERR_BADFORMAT，讓呼叫端改用別的格式或自己縮放。 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mmsystem.h>
#include <vfw.h>

#define MAGIC 0x44495646u                                /* 'FVID' */
#define HOSTFLAG (*(volatile DWORD *)0x00f011a4)         /* 宿主支援時寫入 MAGIC */
enum { OP_OPEN = 1, OP_CLOSE, OP_DECODE };
typedef struct { DWORD type, fcc, stream, w, h; } INST;

static DWORD host(DWORD *p) { DWORD r; __asm__ volatile("int $0xfa" : "=a"(r) : "a"(MAGIC), "b"(p) : "memory", "cc"); return r; }
static DWORD lower(DWORD f) { DWORD r = 0, i; for (i = 0; i < 32; i += 8) { DWORD c = f >> i & 255; if (c >= 'A' && c <= 'Z') c += 32; r |= c << i; } return r; }
static BOOL ours(DWORD f) { f = lower(f); return f == mmioFOURCC('i','v','3','1') || f == mmioFOURCC('i','v','3','2') || f == mmioFOURCC('i','v','5','0'); }
static LONG absl(LONG v) { return v < 0 ? -v : v; }

static void closeStream(INST *s) { if (s->stream) { DWORD p[2]; p[0] = OP_CLOSE; p[1] = s->stream; host(p); s->stream = 0; } }
/* 影片格式確定時才向宿主開解碼器（第一次會下載）；失敗就回報不支援，呼叫端會照「沒有解碼器」處理 */
static BOOL openStream(INST *s, const BITMAPINFOHEADER *in) {
  DWORD p[4], f = lower(in->biCompression), w = in->biWidth, h = absl(in->biHeight);
  if (s->stream && s->fcc == f && s->w == w && s->h == h) return TRUE;
  closeStream(s);
  if (HOSTFLAG != MAGIC) return FALSE;
  p[0] = OP_OPEN; p[1] = f; p[2] = w; p[3] = h;
  s->fcc = f; s->w = w; s->h = h; s->stream = host(p);
  return s->stream != 0;
}
/* 輸出格式 → 宿主的位元數代號；0＝不支援 */
static DWORD outBits(const BITMAPINFOHEADER *o) {
  if (o->biCompression == BI_RGB) return o->biBitCount == 16 ? 15 : o->biBitCount == 24 || o->biBitCount == 32 ? o->biBitCount : 0;
  if (o->biCompression == BI_BITFIELDS) {
    const DWORD *m = (const DWORD *)(o + 1);
    if (o->biBitCount == 16) return m[0] == 0xF800 && m[1] == 0x7E0 && m[2] == 0x1F ? 16 : m[0] == 0x7C00 && m[1] == 0x3E0 && m[2] == 0x1F ? 15 : 0;
    if (o->biBitCount == 32) return m[0] == 0xFF0000 && m[1] == 0xFF00 && m[2] == 0xFF ? 32 : 0;
  }
  return 0;
}
static DWORD imageSize(DWORD w, DWORD h, DWORD bits) { return ((w * (bits == 15 ? 16 : bits) + 31) >> 5) * 4 * h; }

static LRESULT query(INST *s, const BITMAPINFOHEADER *in, const BITMAPINFOHEADER *out) {
  if (!in || !ours(in->biCompression) || in->biWidth <= 0 || !in->biHeight) return ICERR_BADFORMAT;
  if (out && (!outBits(out) || out->biWidth != in->biWidth || absl(out->biHeight) != absl(in->biHeight))) return ICERR_BADFORMAT;
  return openStream(s, in) ? ICERR_OK : ICERR_BADFORMAT;
}
static LRESULT getFormat(const BITMAPINFOHEADER *in, BITMAPINFOHEADER *o) {
  if (!in || !ours(in->biCompression)) return ICERR_BADFORMAT;
  if (!o) return sizeof *o;
  o->biSize = sizeof *o; o->biWidth = in->biWidth; o->biHeight = absl(in->biHeight); o->biPlanes = 1; o->biBitCount = 24;
  o->biCompression = BI_RGB; o->biSizeImage = imageSize(o->biWidth, o->biHeight, 24);
  o->biXPelsPerMeter = o->biYPelsPerMeter = 0; o->biClrUsed = o->biClrImportant = 0;
  return ICERR_OK;
}
static LRESULT decompress(INST *s, const BITMAPINFOHEADER *in, void *data, const BITMAPINFOHEADER *out, void *bits) {
  DWORD p[8]; LRESULT r = query(s, in, out);
  if (r != ICERR_OK || !out) return r ? r : ICERR_BADFORMAT;
  if (!in->biSizeImage || !data || !bits) return ICERR_OK;      /* 空的畫格：維持上一格 */
  p[0] = OP_DECODE; p[1] = s->stream; p[2] = (DWORD)data; p[3] = in->biSizeImage;
  p[4] = (DWORD)bits; p[5] = outBits(out); p[6] = out->biHeight > 0; p[7] = imageSize(s->w, s->h, p[5]);
  return host(p) ? ICERR_INTERNAL : ICERR_OK;
}
static LRESULT getInfo(INST *s, ICINFO *i, DWORD n) {
  static const WCHAR nm[] = L"Indeo", ds[] = L"Indeo 3/5 decoder (host)"; DWORD k;
  if (!i || n < sizeof *i) return i ? 0 : sizeof *i;
  for (k = 0; k < sizeof *i; k++) ((volatile BYTE *)i)[k] = 0;
  i->dwSize = sizeof *i; i->fccType = ICTYPE_VIDEO; i->fccHandler = s ? s->type : mmioFOURCC('i','v','5','0'); i->dwVersion = 1; i->dwVersionICM = ICVERSION;
  for (k = 0; k < sizeof nm / 2; k++) i->szName[k] = nm[k];
  for (k = 0; k < sizeof ds / 2; k++) i->szDescription[k] = ds[k];
  return sizeof *i;
}

LRESULT WINAPI DriverProc(DWORD_PTR id, HDRVR drv, UINT msg, LPARAM a, LPARAM b) {
  INST *s = id > 1 ? (INST *)id : NULL;
  switch (msg) {
  case DRV_LOAD: case DRV_ENABLE: case DRV_DISABLE: case DRV_FREE: return 1;
  case DRV_OPEN: {
    ICOPEN *o = (ICOPEN *)b;
    if (!o) return 1;
    if (lower(o->fccType) != ICTYPE_VIDEO || !ours(o->fccHandler) || o->dwFlags == ICMODE_COMPRESS || o->dwFlags == ICMODE_FASTCOMPRESS) { o->dwError = (DWORD)ICERR_UNSUPPORTED; return 0; }
    if (!(s = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof *s))) { o->dwError = (DWORD)ICERR_MEMORY; return 0; }
    s->type = o->fccHandler; o->dwError = ICERR_OK;
    return (LRESULT)s;
  }
  case DRV_CLOSE: if (s) { closeStream(s); HeapFree(GetProcessHeap(), 0, s); } return 1;
  case DRV_QUERYCONFIGURE: case DRV_CONFIGURE: return 0;
  case ICM_GETINFO: return getInfo(s, (ICINFO *)a, (DWORD)b);
  case ICM_GETSTATE: case ICM_SETSTATE: return 0;
  }
  if (!s) return ICERR_UNSUPPORTED;
  switch (msg) {
  case ICM_DECOMPRESS_QUERY: return query(s, (BITMAPINFOHEADER *)a, (BITMAPINFOHEADER *)b);
  case ICM_DECOMPRESS_GET_FORMAT: return getFormat((BITMAPINFOHEADER *)a, (BITMAPINFOHEADER *)b);
  case ICM_DECOMPRESS_BEGIN: return query(s, (BITMAPINFOHEADER *)a, (BITMAPINFOHEADER *)b);
  case ICM_DECOMPRESS: { ICDECOMPRESS *d = (ICDECOMPRESS *)a; return decompress(s, d->lpbiInput, d->lpInput, d->lpbiOutput, d->lpOutput); }
  case ICM_DECOMPRESS_END: case ICM_DECOMPRESSEX_END: return ICERR_OK;
  case ICM_DECOMPRESSEX_QUERY: case ICM_DECOMPRESSEX_BEGIN: case ICM_DECOMPRESSEX: {
    ICDECOMPRESSEX *d = (ICDECOMPRESSEX *)a; LRESULT r;
    if (!d->lpbiSrc || !d->lpbiDst) return ICERR_BADFORMAT;
    if (d->xSrc || d->ySrc || d->xDst || d->yDst || d->dxSrc != d->lpbiSrc->biWidth || absl(d->dySrc) != absl(d->lpbiSrc->biHeight) || d->dxDst != d->dxSrc || absl(d->dyDst) != absl(d->dySrc)) return ICERR_BADFORMAT;
    if ((r = query(s, d->lpbiSrc, d->lpbiDst)) != ICERR_OK || msg != ICM_DECOMPRESSEX) return r;
    return decompress(s, d->lpbiSrc, d->lpSrc, d->lpbiDst, d->lpDst);
  }
  }
  return ICERR_UNSUPPORTED;
}
BOOL WINAPI DllMain(HINSTANCE h, DWORD r, LPVOID p) { return TRUE; }
