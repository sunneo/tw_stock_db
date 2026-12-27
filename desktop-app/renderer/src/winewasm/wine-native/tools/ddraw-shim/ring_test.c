/* guest ring 單元測試（v860）：500 批入列只敲門 1 次、頂點/矩陣快照不受原緩衝改寫影響、
 * 貼圖座標超限走即時路徑、blit/clear 入列順序、flush 點。
 *   gcc -O2 -o ring_test.exe ring_test.c -lgdi32 -luser32 && ./ring_test.exe */
static unsigned long g_flag, g_ringflag, g_batchflag;
#define RASTER_HOSTFLAG g_flag
#define WHY_HOSTFLAG 0ul
#define GPU_HOSTFLAG 0ul
#define BATCH_HOSTFLAG g_batchflag
#define RING_HOSTFLAG g_ringflag
static unsigned long mock_host(unsigned long op, void *p);
#define HOST_CALL(op, p) mock_host(op, p)
static unsigned long dump_call(unsigned long *p);
#define RASTER_CALL(p) dump_call(p)
#include "ddraw_shim.c"
int printf(const char *, ...);
static int knocks_ring, knocks_batch, knocks_other, last_count;
static DWORD last_kinds[8];
static unsigned long mock_host(unsigned long op, void *p) {
  if (op == RING_MAGIC) {
    DWORD *h = p, i;
    knocks_ring++; last_count = h[0];
    for (i = 0; i < h[0] && i < 8; i++) last_kinds[i] = h[4 + i * RING_ENTRY_WORDS];
    return 123;
  }
  if (op == BATCH_MAGIC) { knocks_batch++; return 7; }
  knocks_other++; return 1;
}
static unsigned long dump_call(unsigned long *p) { (void)p; return 0; }
static int fails;
#define CHECK(c, m) do { if (!(c)) { printf("FAIL %s\n", m); fails++; } } while (0)
int main(void) {
  static Dev d; static Surface s, t;
  static BYTE fb[800 * 600 * 2], tex[128 * 128 * 2];
  static float zbuf[800 * 600];
  static float mats[8][16];
  /* TL 頂點：x y z rhw color specular u v（stride 32，toff 24，coff 16，soff 20） */
  static float verts[4][8];
  static WORD idx[6] = {0, 1, 2, 0, 2, 3};
  int i, k;
  for (i = 0; i < 4; i++) {
    verts[i][0] = (i == 1 || i == 2) ? 64.0f : 0.0f;
    verts[i][1] = i >= 2 ? 64.0f : 0.0f;
    verts[i][2] = 0.5f; verts[i][3] = 1.0f;
    *(DWORD *)&verts[i][4] = 0xFFFFFFFFu; *(DWORD *)&verts[i][5] = 0;
    verts[i][6] = (i == 1 || i == 2) ? 1.0f : 0.0f;
    verts[i][7] = i >= 2 ? 1.0f : 0.0f;
  }
  s.w = 800; s.h = 600; s.bpp = 16; s.pitch = 1600; s.pixels = fb; s.caps = 0x2000;
  t.w = 128; t.h = 128; t.bpp = 16; t.pitch = 256; t.pixels = tex;
  d.surf = &s; d.zbuf = zbuf; d.zw = 800; d.zh = 600; d.tex[0] = &t;
  d.rs[7] = 1; d.rs[23] = 4; d.rs[4] = 1;
  d.tss[0][1] = 4; d.tss[0][2] = 2; d.tss[0][3] = 0; d.tss[0][4] = 4; d.tss[0][5] = 2; d.tss[0][6] = 0;
  d.tss[0][12] = 1; d.tss[0][16] = 1; d.tss[0][17] = 1;
  (void)mats;
  for (k = 0; k < 16; k++) { float v = (k % 5 == 0) ? 1.0f : 0.0f; *(float *)&d.mats[2][k] = v; *(float *)&d.mats[3][k] = v; *(float *)&d.mats[4][k] = v; }
  g_flag = RASTER_MAGIC; g_batchflag = BATCH_MAGIC; g_ringflag = RING_MAGIC; d.curFvf = 0x1C4;

  /* 500 批入列，flush 前不敲門 */
  for (i = 0; i < 500; i++)
    CHECK(dev_batch(&d, &s, 4, 1, (BYTE *)verts, 32, 16, 24, 20, -1, 4, idx, 6) == 1, "batch enqueue");
  CHECK(knocks_ring == 0 && knocks_batch == 0, "no knock before flush");
  CHECK(g_ring_n == 500, "500 entries queued");
  /* 快照：改原頂點/矩陣，arena 內第一批不受影響 */
  verts[0][0] = 999.0f; *(float *)&d.mats[4][0] = 999.0f;
  CHECK(*(float *)g_ring_arena == 0.0f, "vertex snapshot");
  ring_flush();
  CHECK(knocks_ring == 1 && last_count == 500, "500 batches one knock");
  CHECK(last_kinds[0] == 1 && last_kinds[7] == 1, "entry kind batch");
  verts[0][0] = 0.0f; *(float *)&d.mats[4][0] = 1.0f;

  /* 貼圖座標超限：先 flush 舊批，再即時敲門（宿主可回 FFFFFFFF 走通用路徑） */
  dev_batch(&d, &s, 4, 1, (BYTE *)verts, 32, 16, 24, 20, -1, 4, idx, 6);
  verts[1][6] = 100000.0f;
  CHECK(dev_batch(&d, &s, 4, 1, (BYTE *)verts, 32, 16, 24, 20, -1, 4, idx, 6) == 1, "bad uv immediate");
  CHECK(knocks_ring == 2 && last_count == 1 && knocks_batch == 1, "bad uv flush then immediate");
  verts[1][6] = 1.0f;

  /* 2D blit + clear + batch 順序入列（gpu 旗標開） */
  {
    static Surface spr; static BYTE sprpx[64 * 64 * 2];
    spr.w = 64; spr.h = 64; spr.bpp = 16; spr.pitch = 128; spr.pixels = sprpx;
    spr.has_key_src = 1; spr.key_src = 0xF81F;
    /* gpu_on 需要 GPU_HOSTFLAG 魔數；本測試 GPU 關，ring_blit 應拒絕走原路 */
    CHECK(ring_blit(&spr, &s, 0, 0, 64, 64, 10, 10, 64, 64, 1) == 0, "blit no gpu no ring");
    CHECK(ring_clear(1, fb, 800, 600, 1600, 16, 0, 0, 0, 800, 600) == 0, "clear no gpu no ring");
    /* 直接驗 entry 佈局（繞過 gpu 檢查） */
    { DWORD *e = ring_entry(2, 0); e[0] = 111; e = ring_entry(3, 0); e[0] = 222;
      dev_batch(&d, &s, 4, 1, (BYTE *)verts, 32, 16, 24, 20, -1, 4, idx, 6);
      ring_flush();
      CHECK(last_count == 3 && last_kinds[0] == 2 && last_kinds[1] == 3 && last_kinds[2] == 1, "blit/clear/batch order"); }
  }
  /* texver：entry 參數 72/73 帶貼圖序號+魔數；Unlock 後序號換新；tl 不複製矩陣（arena 每批 144） */
  { DWORD v0;
    dev_batch(&d, &s, 4, 1, (BYTE *)verts, 32, 16, 24, 20, -1, 4, idx, 6);
    CHECK(g_ring[4 + 73] == t.texver && g_ring[4 + 74] == 0x56524554u, "texver in ring entry");
    CHECK(g_ring[4 + 70] == 0 && g_ring[4 + 71] == 0 && g_ring[4 + 72] == 0, "tl mats zero");
    CHECK(g_ring_arena_used == 144, "tl arena no mats");
    v0 = t.texver; Surf_Unlock(&t, NULL);
    CHECK(t.texver != v0, "unlock bumps texver");
    ring_flush();
    dev_batch(&d, &s, 4, 1, (BYTE *)verts, 32, 16, 24, 20, -1, 4, idx, 6);
    CHECK(g_ring[4 + 73] == t.texver, "new texver in entry");
    ring_flush();
  }
  /* ring 滿自動 flush */
  knocks_ring = 0;
  for (i = 0; i < RING_ENTRIES + 5; i++) ring_entry(3, 0);
  CHECK(knocks_ring == 1, "full ring auto flush");
  ring_flush();
  CHECK(knocks_ring == 2 && last_count == 5, "tail flush");
  printf("ring_test fails=%d\n", fails);
  return fails ? 1 : 0;
}
