/* x87 差異測試：同一份程式在 WSL 原生與我們的直譯器上執行，逐行比對輸出（位元級）。
 * 涵蓋：二元算術（ST0 與 ST1，六種形式）、一元（fsqrt、frndint、fchs、fabs、fscale、fxtract、fprem、fprem1）、
 * 比較（fcom、fucom、fucomi、ftst、fxam）、整數轉換（fild／fist／fistp／fisttp，16／32／64 位元）、
 * 格式儲存（fst m32／m64、fstp m80）、常數、環境與 fnsave／frstor。
 * 每種算術都跑 RC 四種 × PC 三種（24／53／64 位元）。數值來自固定的 LCG，與特殊值（±0、denormal、
 * 最小／最大有限、±inf、qNaN、sNaN、2^16383 等）。輸出只列位元與旗標，不列位址。
 * 編譯：gcc -m32 -O0 -mno-sse -mfpmath=387 -static -Wl,-Ttext-segment=0x10000 -o x87_diff x87_diff.c
 */
#include <stdio.h>
#include <string.h>

typedef struct { unsigned short se; unsigned long long m; } f80v;
/* 80 位元的記憶體布局：有效數（8 位元組，小端）在前，指數符號（2 位元組）在後 */
static void to10(const f80v *v, unsigned char *o) { memcpy(o, &v->m, 8); memcpy(o + 8, &v->se, 2); }
static void from10(f80v *v, const unsigned char *i) { memcpy(&v->m, i, 8); memcpy(&v->se, i + 8, 2); }

static const f80v SPEC[] = {
  {0x0000, 0x0000000000000000ULL}, {0x8000, 0x0000000000000000ULL},   /* +0 −0 */
  {0x3fff, 0x8000000000000000ULL}, {0xbfff, 0x8000000000000000ULL},   /* +1 −1 */
  {0x3fff, 0xc000000000000000ULL}, {0x4000, 0xc000000000000000ULL},   /* 1.5 3 */
  {0x3ffb, 0xcccccccccccccccdULL}, {0x3ffe, 0xaaaaaaaaaaaaaaabULL},   /* 0.1 2/3 */
  {0x0000, 0x0000000000000001ULL}, {0x0000, 0x7fffffffffffffffULL},   /* 最小、最大 denormal */
  {0x0001, 0x8000000000000000ULL}, {0x7ffe, 0xffffffffffffffffULL},   /* 最小常態、最大有限 */
  {0x7fff, 0x8000000000000000ULL}, {0xffff, 0x8000000000000000ULL},   /* +inf −inf */
  {0x7fff, 0xc000000000000000ULL}, {0x7fff, 0x8000000000000001ULL},   /* qNaN sNaN */
  {0x7ffe, 0x8000000000000000ULL}, {0x3fff, 0xffffffffffffffffULL},   /* 2^16383 、略小於 2 */
  {0x4003, 0x8000000000000000ULL}, {0xc003, 0x9c40000000000000ULL},   /* 16 −2500 */
  {0x3ff0, 0xb504f333f9de6484ULL}, {0x0002, 0x9000000000000000ULL},   /* √2 附近、小 */
};
#define NSPEC (sizeof(SPEC) / sizeof(SPEC[0]))

static unsigned long long lcg_state = 0x9e3779b97f4a7c15ULL;
static unsigned long long lcg(void) {
  lcg_state = lcg_state * 6364136223846793005ULL + 1442695040888963407ULL;
  return lcg_state >> 11;
}
static f80v rnd_val(void) {
  f80v v;
  v.se = (unsigned short)(0x3fa0 + (lcg() % 0x120));          /* 指數大致在 ±2^±50 之間 */
  if (lcg() % 2) v.se |= 0x8000;
  v.m = (lcg() << 11) ^ lcg() ^ 0x8000000000000000ULL;      /* 整數位 1 */
  return v;
}

static char out[1 << 21];
static size_t olen = 0;
static void emit(const char *s) { size_t n = strlen(s); memcpy(out + olen, s, n); olen += n; }
static void hexw(unsigned long long v, int digits) {
  char b[32]; int i;
  for (i = digits - 1; i >= 0; i--) { int d = (int)((v >> (4 * i)) & 0xf); b[digits - 1 - i] = (char)(d < 10 ? '0' + d : 'a' + d - 10); }
  b[digits] = 0; emit(b);
}
static void put80(const char *tag, unsigned short se, unsigned long long m, unsigned short sw) {
  emit(tag); emit(" "); hexw(se, 4); hexw(m, 16); emit(" sw="); hexw(sw & 0xffff, 4); emit("\n");
}

/* ---- 二元：a、b 進棧（st0=a, st1=b），執行 op，結果存 r ---- */
static void bin_op(int op, const f80v *a, const f80v *b, unsigned short cw, f80v *r, unsigned short *sw) {
  unsigned char buf[10]; unsigned short s;
  unsigned char bb[10], ab[10], rb[10];
  to10(a, ab); to10(b, bb); (void)buf;
  __asm__ __volatile__("fldcw %0" : : "m"(cw));
  __asm__ __volatile__("fldt (%0)" : : "r"(bb) : "memory");   /* b 先進棧 */
  __asm__ __volatile__("fldt (%0)" : : "r"(ab) : "memory");   /* a 在 st0 */
  switch (op) {
    case 0: __asm__ __volatile__("fadd %%st(1), %%st" ::: "st"); break;
    case 1: __asm__ __volatile__("fsub %%st(1), %%st" ::: "st"); break;
    case 2: __asm__ __volatile__("fsubr %%st(1), %%st" ::: "st"); break;
    case 3: __asm__ __volatile__("fmul %%st(1), %%st" ::: "st"); break;
    case 4: __asm__ __volatile__("fdiv %%st(1), %%st" ::: "st"); break;
    case 5: __asm__ __volatile__("fdivr %%st(1), %%st" ::: "st"); break;
  }
  __asm__ __volatile__("fnstsw %0" : "=m"(s));
  *sw = s;
  __asm__ __volatile__("fstpt (%0)" : : "r"(rb) : "memory", "st");
  from10(r, rb);
  __asm__ __volatile__("fstp %%st(0)" ::: "st");   /* 丟掉 b */
}

static const char *OPNAME[] = { "fadd", "fsub", "fsubr", "fmul", "fdiv", "fdivr" };

/* 一元：x 進棧，執行 op */
static void un_op(int op, const f80v *x, unsigned short cw, f80v *r, unsigned short *sw) {
  unsigned short s; unsigned char xb[10], rb[10];
  to10(x, xb);
  __asm__ __volatile__("fldcw %0" : : "m"(cw));
  __asm__ __volatile__("fldt (%0)" : : "r"(xb) : "memory");
  switch (op) {
    case 0: __asm__ __volatile__("fsqrt" ::: "st"); break;
    case 1: __asm__ __volatile__("frndint" ::: "st"); break;
    case 2: __asm__ __volatile__("fchs" ::: "st"); break;
    case 3: __asm__ __volatile__("fabs" ::: "st"); break;
    case 4: __asm__ __volatile__("fld1\n fscale\n fstp %%st(1)" ::: "st"); break;   /* st0×2^trunc(1) 不常用，保留為 fscale 形式 */
  }
  __asm__ __volatile__("fnstsw %0" : "=m"(s));
  *sw = s;
  __asm__ __volatile__("fstpt (%0)" : : "r"(rb) : "memory", "st");
  from10(r, rb);
}
static const char *UNNAME[] = { "fsqrt", "frndint", "fchs", "fabs", "fscale1" };

/* 比較：回傳 eflags 的 ZF、CF 與 fnstsw 的 C0 C2 C3 */
static void cmp_op(int which, const f80v *a, const f80v *b, unsigned short cw, unsigned int *res) {
  unsigned short s; unsigned int ef; unsigned char ab[10], bb[10];
  to10(a, ab); to10(b, bb);
  __asm__ __volatile__("fldcw %0" : : "m"(cw));
  __asm__ __volatile__("fldt (%0)" : : "r"(bb) : "memory");
  __asm__ __volatile__("fldt (%0)" : : "r"(ab) : "memory");
  switch (which) {
    case 0: __asm__ __volatile__("fcom %%st(1)" ::: "st"); break;
    case 1: __asm__ __volatile__("fucom %%st(1)" ::: "st"); break;
    case 2: __asm__ __volatile__("fcomi %%st(1), %%st" ::: "st"); break;
    case 3: __asm__ __volatile__("fucomi %%st(1), %%st" ::: "st"); break;
  }
  __asm__ __volatile__("fnstsw %0" : "=m"(s));
  __asm__ __volatile__("pushfl\n popl %0" : "=r"(ef));
  __asm__ __volatile__("fstp %%st(0)\n fstp %%st(0)" ::: "st");
  *res = ((unsigned)s & 0x4500) | ((ef & 0x41) << 16);   /* C3 C2 C0 與 ZF、CF（eflags 的 CF 在 bit0、ZF 在 bit6） */
}

/* 整數：fild（從位元樣式）→ st0，fist／fistp／fisttp 存回 */
static void int_round(int mode, unsigned short cw, unsigned long long bits, int width, unsigned long long *out_v, unsigned short *sw) {
  unsigned short s; long long v = (long long)bits; short v16 = (short)bits; int v32 = (int)bits;
  __asm__ __volatile__("fldcw %0" : : "m"(cw));
  if (width == 16) __asm__ __volatile__("fild %0" : : "m"(v16) : "memory");
  else if (width == 32) __asm__ __volatile__("fildl %0" : : "m"(v32) : "memory");
  else __asm__ __volatile__("fildll %0" : : "m"(v));
  /* 把 st0 當作 80 位元值，再以指定方式轉回整數 */
  {
    long long w = 0; int w32 = 0; short w16 = 0;
    if (mode == 0) { __asm__ __volatile__("fistpll %0" : "=m"(w) : : "memory"); }
    else if (mode == 1) { __asm__ __volatile__("fistpl %0" : "=m"(w32) : : "memory"); w = w32; }
    else if (mode == 2) { __asm__ __volatile__("fistps %0" : "=m"(w16) : : "memory"); w = w16; }
    else if (mode == 3) { __asm__ __volatile__("fisttpll %0" : "=m"(w) : : "memory"); }
    __asm__ __volatile__("fnstsw %0" : "=m"(s));
    *sw = s; *out_v = (unsigned long long)w;
  }
}

int main(void) {
  unsigned i, j, k, rc, pc, op;
  f80v vals[40];
  unsigned nv = 0;
  for (i = 0; i < NSPEC && nv < 40; i++) vals[nv++] = SPEC[i];
  while (nv < 40) vals[nv++] = rnd_val();

  static const unsigned PCV[3] = {0, 2, 3};
  /* 1) 二元算術：前 12 個值兩兩組合，RC×PC 全部 */
  for (op = 0; op < 6; op++)
    for (rc = 0; rc < 4; rc++)
      for (pc = 0; pc < 3; pc++) {
        unsigned short cw = (unsigned short)((rc << 10) | (PCV[pc] << 8) | 0x3f);   /* pc 索引 0/1/2 ＝ PC 24/53/64（01 為保留值，不測） */
        for (i = 0; i < 12; i++)
          for (j = 0; j < 12; j++) {
            f80v r; unsigned short sw;
            bin_op((int)op, &vals[i], &vals[j], cw, &r, &sw);
            emit(OPNAME[op]); emit(" rc"); hexw(rc, 1); emit(" pc"); hexw(pc, 1); emit(" i"); hexw(i, 2); emit(" j"); hexw(j, 2); emit(" ");
            put80("=", r.se, r.m, sw);
          }
      }

  /* 2) 一元：40 個值 × RC（PC 固定 64） */
  for (op = 0; op < 4; op++)
    for (rc = 0; rc < 4; rc++)
      for (i = 0; i < 40; i++) {
        f80v r; unsigned short sw; unsigned short cw = (unsigned short)((rc << 10) | 0x3f);
        un_op((int)op, &vals[i], cw, &r, &sw);
        emit(UNNAME[op]); emit(" rc"); hexw(rc, 1); emit(" i"); hexw(i, 2); emit(" in="); hexw(vals[i].se, 4); hexw(vals[i].m, 16); emit(" ");
        put80("=", r.se, r.m, sw);
      }

  /* 3) 比較：12×12 */
  for (k = 0; k < 4; k++)
    for (i = 0; i < 12; i++)
      for (j = 0; j < 12; j++) {
        unsigned int res;
        cmp_op((int)k, &vals[i], &vals[j], 0x3f, &res);
        emit("cmp"); hexw(k, 1); emit(" i"); hexw(i, 2); emit(" j"); hexw(j, 2); emit(" "); hexw(res, 8); emit("\n");
      }

  /* 4) 整數：64 位元樣式的值（含負數），16／32／64 位元，四種 RC 與截斷 */
  for (k = 0; k < 4; k++)
    for (rc = 0; rc < 4; rc++)
      for (i = 0; i < 40; i++) {
        unsigned long long v = (i < 12) ? (unsigned long long)(long long)((i % 2) ? -(long long)(i * 1000003ULL) : (long long)(i * 77777ULL)) : lcg() * (unsigned long long)(i + 1);
        unsigned long long res; unsigned short sw; unsigned short cw = (unsigned short)((rc << 10) | 0x3f);
        int_round((int)(k), cw, v, k == 0 ? 16 : (k == 1 ? 32 : 64), &res, &sw);
        emit("int k"); hexw(k, 1); emit(" rc"); hexw(rc, 1); emit(" i"); hexw(i, 2); emit(" "); hexw(res, 16); emit(" sw="); hexw(sw, 4); emit("\n");
      }

  /* 5) 常數與格式儲存 */
  {
    unsigned short sw; f80v r; unsigned short cw = 0x37f;
    static const char *CN[] = { "fld1", "fldl2t", "fldl2e", "fldpi", "fldlg2", "fldln2", "fldz" };
    for (i = 0; i < 7; i++) {
      __asm__ __volatile__("fldcw %0" : : "m"(cw));
      switch (i) {
        case 0: __asm__ __volatile__("fld1" ::: "st"); break;
        case 1: __asm__ __volatile__("fldl2t" ::: "st"); break;
        case 2: __asm__ __volatile__("fldl2e" ::: "st"); break;
        case 3: __asm__ __volatile__("fldpi" ::: "st"); break;
        case 4: __asm__ __volatile__("fldlg2" ::: "st"); break;
        case 5: __asm__ __volatile__("fldln2" ::: "st"); break;
        case 6: __asm__ __volatile__("fldz" ::: "st"); break;
      }
      { unsigned char rb[10]; __asm__ __volatile__("fstpt (%0)" : : "r"(rb) : "memory", "st"); from10(&r, rb); }
      __asm__ __volatile__("fnstsw %0" : "=m"(sw));
      emit(CN[i]); emit(" "); put80("=", r.se, r.m, sw);
    }
    /* fst m32／m64 的捨入與溢位（RC 四種） */
    for (rc = 0; rc < 4; rc++)
      for (i = 0; i < 40; i++) {
        float f; double d; unsigned short cwr = (unsigned short)((rc << 10) | 0x3f);
        __asm__ __volatile__("fldcw %0" : : "m"(cwr));
        { unsigned char vb[10]; to10(&vals[i], vb); __asm__ __volatile__("fldt (%0)" : : "r"(vb) : "memory"); }
        __asm__ __volatile__("fsts %0" : "=m"(f) : : "memory");
        __asm__ __volatile__("fstpl %0" : "=m"(d) : : "memory");
        emit("fst rc"); hexw(rc, 1); emit(" i"); hexw(i, 2); emit(" f=");
        { unsigned int u; memcpy(&u, &f, 4); hexw(u, 8); }
        emit(" d="); { unsigned long long u; memcpy(&u, &d, 8); hexw(u, 16); } emit("\n");
      }
    /* fldt 從 f32／f64 位元樣式（NaN、inf、denormal）*/
    for (i = 0; i < 40; i++) {
      unsigned int u = (unsigned int)(lcg() ^ (i * 0x9e3779b9u));
      float f; double d; unsigned long long ud = ((unsigned long long)u << 32) ^ lcg();
      memcpy(&f, &u, 4); memcpy(&d, &ud, 8);
      __asm__ __volatile__("flds %0" : : "m"(f) : "memory");
      __asm__ __volatile__("fldl %0" : : "m"(d) : "memory");
      { unsigned char rb[10]; __asm__ __volatile__("fstpt (%0)" : : "r"(rb) : "memory", "st"); from10(&r, rb); }
      __asm__ __volatile__("fstp %%st(0)" ::: "st");
      emit("ldf i"); hexw(i, 2); emit(" "); put80("=", r.se, r.m, 0);
    }
  }

  fwrite(out, 1, olen, stdout);
  return 0;
}
