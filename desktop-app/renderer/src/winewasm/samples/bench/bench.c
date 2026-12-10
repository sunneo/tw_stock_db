/* 效能基準套件（計算類）。用法：bench [名稱 ...] [-d 除數]
 *   名稱：reduce memops image fixmm crypto sort strings hash（不給＝全部）
 *   -d N：所有大小除以 N（快速回歸用；預設 1＝完整大小）
 * 每個基準輸出一行到 stdout：「<名稱> <校驗和（十六進位）>」。校驗和必須與 WSL 原生一致。
 * 計時（僅供參考，不比對）輸出到 stderr：「<名稱> wall=<毫秒>」，用 clock_gettime(CLOCK_MONOTONIC)。
 * 全部是確定性計算：只用整數（浮點只用固定的運算順序，校驗和取整數化結果）。 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <stdint.h>

static unsigned g_div = 1;
static unsigned long long g_ms_start;

static unsigned long long now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (unsigned long long)ts.tv_sec * 1000ULL + (unsigned long long)ts.tv_nsec / 1000000ULL;
}
static void begin(void) { g_ms_start = now_ms(); }
static void end(const char *name) {
  fprintf(stderr, "%s wall=%llu\n", name, now_ms() - g_ms_start);
}
static size_t scaled(size_t n) { size_t m = n / g_div; return m ? m : 1; }

/* ---------- 1. reduce：int32 求和／最大值／最小值；步長 1、2、16 ---------- */
static void bench_reduce(void) {
  size_t n = scaled(16u * 1024 * 1024);   /* 64 MiB（int32） */
  int32_t *a = malloc(n * sizeof(int32_t));
  size_t i;
  uint32_t sum = 0, s2 = 0, s16 = 0;
  int32_t mx, mn;
  unsigned st;
  for (i = 0; i < n; i++) a[i] = (int32_t)((uint32_t)i * 2654435761u ^ (uint32_t)(i >> 7));
  begin();
  for (i = 0; i < n; i++) sum += (uint32_t)a[i];
  mx = a[0]; mn = a[0];
  for (i = 1; i < n; i++) { if (a[i] > mx) mx = a[i]; if (a[i] < mn) mn = a[i]; }
  for (i = 0; i < n; i += 2) s2 += (uint32_t)a[i];
  for (i = 1; i < n; i += 2) s2 += (uint32_t)a[i] * 3u;
  for (st = 0; st < 16; st++)                         /* 步長 16：十六條跳躍 */
    for (i = st; i < n; i += 16) s16 += (uint32_t)a[i] ^ st;
  end("reduce");
  printf("reduce %08x %08x %08x %08x %08x\n", sum, (uint32_t)mx, (uint32_t)mn, s2, s16);
  free(a);
}

/* ---------- 2. memset／memcpy／memmove 1–64 MiB ---------- */
static void bench_memops(void) {
  size_t sizes[7] = { 1u << 20, 2u << 20, 4u << 20, 8u << 20, 16u << 20, 32u << 20, 64u << 20 };
  unsigned k;
  uint32_t acc = 0;
  char *a = malloc(scaled(64u << 20) + 64);
  char *b = malloc(scaled(64u << 20) + 64);
  size_t i;
  begin();
  for (k = 0; k < 7; k++) {
    size_t n = scaled(sizes[k]);
    memset(a, (int)(k + 1), n);
    memcpy(b, a, n);
    memmove(a + 1, a, n - 1);          /* 重疊，向後搬 */
    memmove(b, b + 3, n - 3);          /* 重疊，向前搬 */
    for (i = 0; i < n; i += 4093) acc = acc * 31u + (unsigned char)b[i] + (unsigned char)a[i];
  }
  end("memops");
  printf("memops %08x\n", acc);
  free(a); free(b);
}

/* ---------- 3. 影像處理 1920×1080 RGBA ---------- */
#define IW 1920
#define IH 1080   /* 完整高度；-d N 時只用前 IH/N 列（由 g_h 決定） */
static int g_h = IH;
static unsigned char *g_img, *g_tmp;
static void image_conv(const unsigned char *src, unsigned char *dst, const int k[9], int div, int bias) {
  int x, y, c;
  for (y = 0; y < g_h; y++)
    for (x = 0; x < IW; x++)
      for (c = 0; c < 3; c++) {
        int acc = 0, j, i;
        for (j = -1; j <= 1; j++)
          for (i = -1; i <= 1; i++) {
            int xx = x + i, yy = y + j;
            if (xx < 0) xx = 0; if (xx >= IW) xx = IW - 1;
            if (yy < 0) yy = 0; if (yy >= g_h) yy = g_h - 1;
            acc += k[(j + 1) * 3 + (i + 1)] * src[(yy * IW + xx) * 4 + c];
          }
        acc = acc / div + bias;
        if (acc < 0) acc = 0; if (acc > 255) acc = 255;
        dst[(y * IW + x) * 4 + c] = (unsigned char)acc;
      }
  for (y = 0; y < g_h; y++) for (x = 0; x < IW; x++) dst[(y * IW + x) * 4 + 3] = src[(y * IW + x) * 4 + 3];
}
static void bench_image(void) {
  static unsigned char hist[256];
  static const int blur[9] = { 1, 2, 1, 2, 4, 2, 1, 2, 1 };
  static const int sharp[9] = { 0, -1, 0, -1, 5, -1, 0, -1, 0 };
  size_t N;
  size_t i;
  uint32_t acc = 0, bil = 0, blend = 0;
  int x, y;
  g_h = (int)scaled(IH); if (g_h < 8) g_h = 8;
  N = (size_t)IW * g_h * 4;
  g_img = malloc(N); g_tmp = malloc(N);
  for (i = 0; i < N; i += 4) {
    unsigned p = (unsigned)(i / 4);
    g_img[i] = (unsigned char)(p * 7u); g_img[i + 1] = (unsigned char)(p * 13u + 5u);
    g_img[i + 2] = (unsigned char)((p >> 3) * 11u); g_img[i + 3] = (unsigned char)(p * 3u + 17u);
  }
  begin();
  image_conv(g_img, g_tmp, blur, 16, 0);
  image_conv(g_tmp, g_img, sharp, 1, 0);
  for (i = 0; i < N; i += 4) {                           /* 灰階＋直方圖 */
    unsigned g = (g_img[i] * 77u + g_img[i + 1] * 150u + g_img[i + 2] * 29u) >> 8;
    g_tmp[i] = g_tmp[i + 1] = g_tmp[i + 2] = (unsigned char)g;
    hist[g]++;
  }
  for (y = 0; y < g_h / 2; y++)                           /* 雙線性縮放到 960×540（定點數） */
    for (x = 0; x < IW / 2; x++) {
      unsigned sx = (unsigned)x * 2 * 256, sy = (unsigned)y * 2 * 256;
      unsigned x0 = sx >> 8, y0 = sy >> 8, fx = sx & 255, fy = sy & 255;
      unsigned x1 = x0 + 1 < IW ? x0 + 1 : IW - 1, y1 = y0 + 1 < g_h ? y0 + 1 : g_h - 1;
      unsigned c;
      for (c = 0; c < 3; c++) {
        unsigned p00 = g_tmp[(y0 * IW + x0) * 4 + c], p10 = g_tmp[(y0 * IW + x1) * 4 + c];
        unsigned p01 = g_tmp[(y1 * IW + x0) * 4 + c], p11 = g_tmp[(y1 * IW + x1) * 4 + c];
        unsigned top = p00 * (256 - fx) + p10 * fx, bot = p01 * (256 - fx) + p11 * fx;
        unsigned v = (top * (256 - fy) + bot * fy) >> 16;
        bil = bil * 131u + v;
      }
    }
  for (i = 0; i < N; i += 4) {                           /* alpha 混合（a＝像素的 alpha） */
    unsigned a = g_img[i + 3];
    unsigned v = (g_img[i] * a + g_tmp[i] * (255u - a)) / 255u;
    blend = blend * 33u + v;
  }
  end("image");
  for (i = 0; i < 256; i++) acc = acc * 7u + hist[i];
  printf("image %08x %08x %08x\n", acc, bil, blend);
  free(g_img); free(g_tmp);
}

/* ---------- 4. 定點數計算：256×256 矩陣乘（32 位元，無號回繞）與 Horner 多項式（定點）。
 * 注意：x87／SSE 浮點目前解碼器不支援（fild 等，見 PLAN）；浮點基準待實作後再加入。 */
static void bench_fixmm(void) {
  enum { M = 256 };
  static uint32_t A[M * M], B[M * M], C[M * M];
  size_t i; int r, c, k;
  uint32_t chkm = 0, chkp = 0;
  size_t reps = scaled(4);
  for (i = 0; i < M * M; i++) {
    A[i] = (uint32_t)(i % 17u) * 256u + 3u;
    B[i] = (uint32_t)(i % 13u) * 512u + 5u;
  }
  begin();
  for (i = 0; i < reps; i++) {
    for (r = 0; r < M; r++) for (c = 0; c < M; c++) {
      uint32_t s = 0;
      for (k = 0; k < M; k++) s += A[r * M + k] * B[k * M + c];
      C[r * M + c] = s;
    }
  }
  for (i = 0; i < M * M; i++) chkm = chkm * 31u + C[i];
  {   /* 定點多項式（Q8）：x＝(i%1000)，值＝((((a x + b) x + c) x + d) x + e) 於 uint32 回繞 */
    size_t n = scaled(1000000u);
    uint32_t acc = 0, x;
    for (i = 0; i < n; i++) {
      x = (uint32_t)(i % 1000u);
      acc += ((((128u * x + 3000u) * x + 77u) * x + 4096u) * x + 9u);
    }
    chkp = acc;
  }
  end("fixmm");
  printf("fixmm %08x %08x\n", chkm, chkp);
}

/* ---------- 5. 演算法：CRC32、Adler-32、SHA-256、qsort、篩質數 ---------- */
static uint32_t crc_tab[256];
static void crc_init(void) {
  uint32_t i, j, c;
  for (i = 0; i < 256; i++) { c = i; for (j = 0; j < 8; j++) c = (c & 1) ? 0xEDB88320u ^ (c >> 1) : c >> 1; crc_tab[i] = c; }
}
static uint32_t rotr(uint32_t x, int n) { return (x >> n) | (x << (32 - n)); }
static const uint32_t K256[64] = {
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2 };
static void sha256_block(uint32_t h[8], const unsigned char *p) {
  uint32_t w[64], a, b, c, d, e, f, g, hh, t1, t2;
  int i;
  for (i = 0; i < 16; i++) w[i] = ((uint32_t)p[4*i] << 24) | ((uint32_t)p[4*i+1] << 16) | ((uint32_t)p[4*i+2] << 8) | p[4*i+3];
  for (i = 16; i < 64; i++) {
    uint32_t s0 = rotr(w[i-15], 7) ^ rotr(w[i-15], 18) ^ (w[i-15] >> 3);
    uint32_t s1 = rotr(w[i-2], 17) ^ rotr(w[i-2], 19) ^ (w[i-2] >> 10);
    w[i] = w[i-16] + s0 + w[i-7] + s1;
  }
  a = h[0]; b = h[1]; c = h[2]; d = h[3]; e = h[4]; f = h[5]; g = h[6]; hh = h[7];
  for (i = 0; i < 64; i++) {
    t1 = hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i];
    t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
    hh = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
  }
  h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
}
static void bench_crypto(void) {
  size_t n = scaled(16u << 20), sn = scaled(4u << 20), i;
  unsigned char *buf = malloc(n), *sb = malloc(sn);
  uint32_t crc = 0xFFFFFFFFu, adl_a = 1, adl_b = 0, h[8] = { 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19 };
  size_t blocks;
  for (i = 0; i < n; i++) buf[i] = (unsigned char)(i * 131u + (i >> 9));
  for (i = 0; i < sn; i++) sb[i] = (unsigned char)(i * 37u + 11u);
  crc_init();
  begin();
  for (i = 0; i < n; i++) crc = crc_tab[(crc ^ buf[i]) & 0xFF] ^ (crc >> 8);
  for (i = 0; i < n; i++) { adl_a = (adl_a + buf[i]) % 65521u; adl_b = (adl_b + adl_a) % 65521u; }
  for (blocks = 0; blocks + 64 <= sn; blocks += 64) sha256_block(h, sb + blocks);
  end("crypto");
  printf("crypto %08x %08x %08x%08x\n", crc ^ 0xFFFFFFFFu, (adl_b << 16) | adl_a, h[0], h[7]);
  free(buf); free(sb);
}
static int cmp_u32(const void *a, const void *b) {
  uint32_t x = *(const uint32_t *)a, y = *(const uint32_t *)b;
  return x < y ? -1 : x > y;
}
static void bench_sort(void) {
  size_t n = scaled(1000000u), lim = scaled(10000000u), i, cnt = 0;
  uint32_t *a = malloc(n * sizeof(uint32_t));
  unsigned char *sieve = malloc(lim + 1);
  uint32_t chk = 0, x = 12345u;
  for (i = 0; i < n; i++) { x = x * 1103515245u + 12345u; a[i] = x >> 1; }
  begin();
  qsort(a, n, sizeof(uint32_t), cmp_u32);
  for (i = 0; i < n; i++) chk = chk * 31u + a[i] + (uint32_t)i;
  memset(sieve, 1, lim + 1);
  sieve[0] = sieve[1] = 0;
  for (i = 2; i * i <= lim; i++)
    if (sieve[i]) for (size_t j = i * i; j <= lim; j += i) sieve[j] = 0;
  for (i = 2; i <= lim; i++) cnt += sieve[i];
  end("sort");
  printf("sort %08x primes=%llu\n", chk, (unsigned long long)cnt);
  free(a); free(sieve);
}

/* ---------- 6. 字串與雜湊表：大量 strlen／strcmp／memchr，以及開放定址雜湊表 ---------- */
#define HSIZE (1u << 20)
static void bench_strings(void) {
  size_t nstr = scaled(100000u), i;
  char **s = malloc(nstr * sizeof(char *));
  size_t total = 0, eq = 0, found = 0;
  unsigned round;
  for (i = 0; i < nstr; i++) {
    size_t len = 16 + (i * 7u) % 240u;
    s[i] = malloc(len + 1);
    memset(s[i], 'a' + (int)(i % 26), len);
    s[i][len] = 0;
    s[i][len / 2] = 'Z';
  }
  begin();
  for (round = 0; round < 4; round++)
    for (i = 0; i < nstr; i++) {
      total += strlen(s[i]);
      if (strcmp(s[i], s[(i + round + 1) % nstr]) == 0) eq++;
      if (memchr(s[i], 'Z', strlen(s[i]))) found++;
    }
  end("strings");
  printf("strings %zu %zu %zu\n", total, eq, found);
  for (i = 0; i < nstr; i++) free(s[i]);
  free(s);
}
static void bench_hash(void) {
  uint32_t *keys = malloc(HSIZE * sizeof(uint32_t)), *vals = malloc(HSIZE * sizeof(uint32_t));
  unsigned char *used = calloc(HSIZE, 1);
  size_t n = scaled(500000u), i, hits = 0;
  uint32_t chk = 0, x = 1;
  begin();
  for (i = 0; i < n; i++) {
    uint32_t k, h;
    x = x * 2654435761u + 1u; k = x | 1u;
    h = (k * 0x9E3779B1u) >> 12;
    while (used[h & (HSIZE - 1)] && keys[h & (HSIZE - 1)] != k) h++;
    used[h & (HSIZE - 1)] = 1; keys[h & (HSIZE - 1)] = k; vals[h & (HSIZE - 1)] = (uint32_t)i;
  }
  x = 1;
  for (i = 0; i < n; i++) {
    uint32_t k, h;
    x = x * 2654435761u + 1u; k = x | 1u;
    h = (k * 0x9E3779B1u) >> 12;
    while (used[h & (HSIZE - 1)] && keys[h & (HSIZE - 1)] != k) h++;
    if (used[h & (HSIZE - 1)]) { hits++; chk = chk * 17u + vals[h & (HSIZE - 1)]; }
  }
  end("hash");
  printf("hash %zu %08x\n", hits, chk);
  free(keys); free(vals); free(used);
}

typedef void (*bfn)(void);
static const struct { const char *name; bfn fn; } TABLE[] = {
  { "reduce", bench_reduce }, { "memops", bench_memops }, { "image", bench_image }, { "fixmm", bench_fixmm },
  { "crypto", bench_crypto }, { "sort", bench_sort }, { "strings", bench_strings }, { "hash", bench_hash },
};

int main(int argc, char **argv) {
  unsigned i, j, ran = 0;
  int a = 1;
  if (a + 1 < argc && strcmp(argv[a], "-d") == 0) { g_div = (unsigned)strtoul(argv[a + 1], 0, 10); if (!g_div) g_div = 1; a += 2; }
  if (a >= argc) {
    for (i = 0; i < sizeof(TABLE) / sizeof(TABLE[0]); i++) TABLE[i].fn();
    return 0;
  }
  for (; a < argc; a++) {
    int hit = 0;
    for (j = 0; j < sizeof(TABLE) / sizeof(TABLE[0]); j++)
      if (strcmp(argv[a], TABLE[j].name) == 0) { TABLE[j].fn(); hit = 1; ran++; }
    if (!hit) { fprintf(stderr, "unknown bench: %s\n", argv[a]); return 2; }
  }
  return ran ? 0 : 1;
}
