'use strict';
/* blit_idiom 差分測試：改寫（整字平行／成對表）必須與逐像素參考位元全等。
 * 執行：node blit_idiom.test.js（無相依）。 */
const assert = require('assert');
const B = require('./blit_idiom.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('ok -', m); };

// 確定性亂數（LCG），避免測試每次不同
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
function randBuf(r, len) { const a = new Uint8Array(len); for (let i = 0; i < len; i++) a[i] = Math.floor(r() * 256); return a; }
function eq(a, b) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }

// 1. opaqueMask：逐位元組對照（含進位陷阱案例：0x01、0x80、0xFF、全零）
{
  let bad = 0;
  const r = rng(1);
  for (let t = 0; t < 20000; t++) {
    const bytes = [0, 0, 0, 0].map(() => (r() < 0.3 ? 0 : Math.floor(r() * 256)));
    const key = r() < 0.5 ? 0 : Math.floor(r() * 256);
    const w = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
    const m = B.opaqueMask(w, key);
    for (let k = 0; k < 4; k++) {
      const want = bytes[k] !== key ? 0xff : 0;
      if (((m >>> (8 * k)) & 255) !== want) bad++;
    }
  }
  ok(bad === 0, 'opaqueMask 與逐位元組參考一致（20000 組，含零與進位邊界）');
  ok(B.opaqueMask(0x01800ff0, 0x00) === 0xffffffff, 'opaqueMask 全不透明（每位元組皆非鍵）得 0xFFFFFFFF');
  ok(B.opaqueMask(0x00000000, 0x00) === 0, 'opaqueMask 全等於鍵（0）得 0');
  ok(B.opaqueMask(0xabcdef01, 0xab) === 0x00ffffff, 'opaqueMask 只有最高位元組等於鍵，得 0x00FFFFFF');
}

// 2. P3 透明 sprite：整字平行 == 逐像素，隨機長度與鍵
{
  const r = rng(2); let fails = 0;
  for (let t = 0; t < 1500; t++) {
    const len = Math.floor(r() * 67);
    const key = r() < 0.4 ? 0 : (r() < 0.5 ? 255 : Math.floor(r() * 256));
    const src = randBuf(r, len + 3);
    // 讓部分像素等於 key，模擬透明區
    for (let i = 0; i < len; i++) if (r() < 0.35) src[i] = key;
    const d0 = randBuf(r, len + 3);
    const a = Uint8Array.from(d0), b = Uint8Array.from(d0);
    B.blitKeyRef(a, 0, src, 0, len, key);
    B.blitKeySwar(b, 0, src, 0, len, key);
    if (!eq(a, b)) fails++;
  }
  ok(fails === 0, 'P3 blitKeySwar 與逐像素參考位元全等（1500 組，含尾端與透明鍵）');
}

// 3. P4 調色盤重映射：成對表 == 逐像素查表
{
  const r = rng(3); let fails = 0;
  for (let t = 0; t < 480; t++) {
    const R = new Uint8Array(256); for (let i = 0; i < 256; i++) R[i] = Math.floor(r() * 256);
    const T = B.buildPairTable(R);
    const len = Math.floor(r() * 67);
    const src = randBuf(r, len);
    const a = new Uint8Array(len), b = new Uint8Array(len);
    B.remapRef(a, 0, src, 0, len, R);
    B.remapPair(b, 0, src, 0, len, T);
    if (!eq(a, b)) fails++;
  }
  ok(fails === 0, 'P4 remapPair 與逐像素查表位元全等（480 組）');
}

// 4. P5 透明＋重映射
{
  const r = rng(4); let fails = 0;
  for (let t = 0; t < 480; t++) {
    const R = new Uint8Array(256); for (let i = 0; i < 256; i++) R[i] = Math.floor(r() * 256);
    const T = B.buildPairTable(R);
    const key = Math.floor(r() * 256);
    const len = Math.floor(r() * 67);
    const src = randBuf(r, len); for (let i = 0; i < len; i++) if (r() < 0.3) src[i] = key;
    const d0 = randBuf(r, len);
    const a = Uint8Array.from(d0), b = Uint8Array.from(d0);
    B.transRemapRef(a, 0, src, 0, len, key, R);
    B.transRemapPair(b, 0, src, 0, len, key, T, R);
    if (!eq(a, b)) fails++;
  }
  ok(fails === 0, 'P5 transRemapPair 與逐像素參考位元全等（480 組）');
}

// 5. 矩形 blit（含剪裁）：快路徑 == 參考，三種模式
{
  const r = rng(5); let fails = 0, cases = 0;
  for (let t = 0; t < 300; t++) {
    const W = 1 + Math.floor(r() * 40), H = 1 + Math.floor(r() * 30);
    const sw = 1 + Math.floor(r() * 30), sh = 1 + Math.floor(r() * 20);
    const stride = W, sstride = sw + 1;
    const R = new Uint8Array(256); for (let i = 0; i < 256; i++) R[i] = Math.floor(r() * 256);
    const key = Math.floor(r() * 256);
    const src = randBuf(r, sstride * sh);
    for (const mode of ['key', 'remap', 'keyRemap']) {
      const d0 = randBuf(r, stride * H);
      const a = Uint8Array.from(d0), b = Uint8Array.from(d0);
      // 剪裁：目的座標可能落到表面外
      const x = Math.floor(r() * (W + 20)) - 10, y = Math.floor(r() * (H + 20)) - 10;
      const base = { W, H, x, y, w: sw, h: sh, strideDst: stride, strideSrc: sstride, src, key, R, mode, sx: 0, sy: 0 };
      B.blitRect(Object.assign({ dst: a, fast: false }, base));
      B.blitRect(Object.assign({ dst: b, fast: true }, base));
      cases++;
      if (!eq(a, b)) fails++;
    }
  }
  ok(fails === 0, '矩形 blit（含剪裁、三模式）快路徑與參考全等（' + cases + ' 組）');
}

// 6. 剪裁：完全在外回 null，部分相交正確
{
  ok(B.clipRect(10, 10, 20, 0, 5, 5, 0, 0) === null, '完全在表面外：剪裁為 null');
  const c = B.clipRect(10, 10, -3, 2, 6, 4, 1, 1);
  ok(c.dx === 0 && c.dy === 2 && c.sx === 4 && c.sy === 1 && c.w === 3 && c.h === 4, '左側出界：來源座標同步位移');
}

// 7. 突變：成對表被改一項，差分必須偵測到（測試本身靈敏）
{
  const r = rng(7);
  const R = new Uint8Array(256); for (let i = 0; i < 256; i++) R[i] = i;
  const T = B.buildPairTable(R);
  const bad = B.buildPairTable(R); bad[0x1234] ^= 1;       // 單一項錯誤
  const src = Uint8Array.from([0x34, 0x12, 0x34, 0x12, 0x34, 0x12, 0x34, 0x12]);
  const a = new Uint8Array(8), b = new Uint8Array(8);
  B.remapRef(a, 0, src, 0, 8, R);
  B.remapPair(b, 0, src, 0, 8, bad);
  ok(!eq(a, b), '突變：成對表單項錯誤會被差分偵測到');
  const good = new Uint8Array(8); B.remapPair(good, 0, src, 0, 8, T);
  ok(eq(a, good), '未突變的成對表與參考一致');
}

// 8. 對齊視圖：不同起點（首尾不對齊）、不同 byteOffset、相位相同與不同，全部與參考全等
{
  const r = rng(8);
  let fails = 0, cases = 0, wordPath = 0, bytePath = 0;
  const BIG = new Uint8Array(4096);
  for (let t = 0; t < 1200; t++) {
    const R = new Uint8Array(256); for (let i = 0; i < 256; i++) R[i] = Math.floor(r() * 256);
    const T = B.buildPairTable(R);
    const key = Math.floor(r() * 256);
    const n = Math.floor(r() * 70);
    const bsrc = Math.floor(r() * 3) + (r() < 0.5 ? 0 : 4 * Math.floor(r() * 8));
    const bdst = Math.floor(r() * 3) + (r() < 0.5 ? 0 : 4 * Math.floor(r() * 8));
    const srcFull = randBuf(r, 300), dstBase = randBuf(r, 300);
    const sView = srcFull.subarray(bsrc, bsrc + n);
    for (let i = 0; i < n; i++) if (r() < 0.3) sView[i] = key;
    const dFresh = randBuf(r, 300);
    if (B.wordSpan(sView, 0, dFresh, bdst, n) !== null && n >= 4) wordPath++; else bytePath++;
    for (const mode of ['key', 'remap', 'keyRemap']) {
      const a = Uint8Array.from(dstBase), b = Uint8Array.from(dstBase);
      const aV = a.subarray(bdst, bdst + n), bV = b.subarray(bdst, bdst + n);
      // 每個模式都從同一份初值出發
      if (mode === 'key') { B.blitKeyRef(aV, 0, sView, 0, n, key); B.blitKeySwar(bV, 0, sView, 0, n, key); }
      else if (mode === 'remap') { B.remapRef(aV, 0, sView, 0, n, R); B.remapPair(bV, 0, sView, 0, n, T); }
      else { B.transRemapRef(aV, 0, sView, 0, n, key, R); B.transRemapPair(bV, 0, sView, 0, n, key, T, R); }
      cases++;
      if (!eq(a, b)) fails++;
    }
  }
  ok(fails === 0, '對齊視圖（首尾不對齊、byteOffset 0–35、同相位與不同相位）與參考全等（' + cases + ' 組）');
  ok(wordPath > 0 && bytePath > 0, '測試確實同時走到整字路徑與位元組路徑（字路徑 ' + wordPath + '、位元組 ' + bytePath + '）');
}

console.log('blit_idiom: ' + n + ' passed');
