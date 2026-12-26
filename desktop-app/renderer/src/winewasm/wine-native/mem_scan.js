'use strict';
/* 宿主端幾個「把一大段來賓記憶體從頭掃到尾」的動作，用一個固定的小 wasm 模組做：貼圖有沒有變（gl 繪圖）、視窗表面雜湊（unix_host）。
 * 為什麼不用 JavaScript 迴圈：引擎會在迴圈結束條件「缺少型別回饋」時把最佳化版本退回，而重新最佳化要和翻譯出來的 wasm 排同一條隊，
 * 載入期間可以幾十秒排不到，一次掃描慢十倍以上。wasm 不會退回，基礎版也夠快。
 * 來賓記憶體是 0 號記憶體（匯入），貼圖舊副本放在模組自己的 1 號記憶體。引擎不支援（多重記憶體、SIMD）時 forMemory 回 null，呼叫端用下面的 JavaScript 版。 */

const MAX_PAGES = 4096;   // 舊副本最多 256 MB；放不下的由呼叫端用 JavaScript 版

function moduleBytes(shared) {
  const u = (n) => { const o = []; n >>>= 0; do { const b = n & 127; n >>>= 7; o.push(n ? b | 128 : b); } while (n); return o; };
  const s = (n) => { const o = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && (b & 64))) { o.push(b); return o; } o.push(b | 128); } };
  const str = (t) => [t.length, ...Buffer.from(t)], vec = (a) => [...u(a.length), ...a.flat()], sec = (id, b) => [id, ...u(b.length), ...b];
  const get = (i) => [0x20, i], set = (i) => [0x21, i], c = (n) => [0x41, ...s(n)], I32 = 0x7f, V = 0x7b;
  const vload = (mem, p, off) => [...get(p), 0xfd, 0x00, 0x40, mem, off], load = (mem, p) => [...get(p), 0x28, 0x42, mem, 0];   // 對齊欄的 0x40＝後面帶記憶體編號
  const add = (i, n) => [...get(i), ...c(n), 0x6a, ...set(i)], XOR = [0xfd, 0x51], OR = [0xfd, 0x50], ANY = [0xfd, 0x53];
  const x = (off) => [...vload(0, 0, off), ...vload(1, 1, off), ...XOR];
  // same(來賓位址, 副本位址, 位元組數)：全同回 1。位元組數是 4 的倍數
  const same = [1, 1, I32,
    ...get(2), ...c(6), 0x76, ...set(3),
    0x02, 0x40, 0x03, 0x40, ...get(3), 0x45, 0x0d, 1,
    ...x(0), ...x(16), ...OR, ...x(32), ...x(48), ...OR, ...OR, ...ANY, 0x04, 0x40, ...c(0), 0x0f, 0x0b,
    ...add(0, 64), ...add(1, 64), ...add(3, -1), 0x0c, 0, 0x0b, 0x0b,
    ...get(2), ...c(63), 0x71, ...set(2),
    0x02, 0x40, 0x03, 0x40, ...get(2), 0x45, 0x0d, 1,
    ...load(0, 0), ...load(1, 1), 0x47, 0x04, 0x40, ...c(0), 0x0f, 0x0b,
    ...add(0, 4), ...add(1, 4), ...add(2, -4), 0x0c, 0, 0x0b, 0x0b, ...c(1), 0x0b];
  // copy(副本位址, 來賓位址, 位元組數)
  const copy = [0, ...get(0), ...get(1), ...get(2), 0xfc, 0x0a, 1, 0, 0x0b];
  // hash(來賓位址, 位元組數)：逐 32 位元像素、只取低 24 位（不看透明度）的 FNV-1a，與 jsHash 逐位元相同
  const hash = [1, 1, I32, ...c(0x811c9dc5 | 0), ...set(2),
    0x02, 0x40, 0x03, 0x40, ...get(1), 0x45, 0x0d, 1,
    ...get(2), ...load(0, 0), ...c(0xffffff), 0x71, 0x73, ...c(0x01000193), 0x6c, ...set(2), ...add(0, 4), ...add(1, -4), 0x0c, 0, 0x0b, 0x0b, ...get(2), 0x0b];
  const fn = (b) => [...u(b.length), ...b], lim = shared ? [3, ...u(1), ...u(65536)] : [0, 1];
  return Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...sec(1, vec([[0x60, 3, I32, I32, I32, 1, I32], [0x60, 3, I32, I32, I32, 0], [0x60, 2, I32, I32, 1, I32]])),
    ...sec(2, vec([[...str('env'), ...str('memory'), 2, ...lim]])),
    ...sec(3, vec([[0], [1], [2]])),
    ...sec(5, vec([[1, 1, ...u(MAX_PAGES)]])),
    ...sec(7, vec([[...str('same'), 0, 0], [...str('copy'), 0, 1], [...str('hash'), 0, 2], [...str('mem'), 2, 1]])),
    ...sec(10, vec([fn(same), fn(copy), fn(hash)]))]);
}

const made = new WeakMap();
/** memory＝來賓的 WebAssembly.Memory。回傳 { memory, same, copy, hash, alloc, free, view }；不支援回 null。同一塊記憶體只建一次。 */
function forMemory(memory) {
  if (!memory || typeof WebAssembly === 'undefined') return null;
  if (made.has(memory)) return made.get(memory);
  let r = null;
  try {
    const shared = typeof SharedArrayBuffer !== 'undefined' && memory.buffer instanceof SharedArrayBuffer;
    const x = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes(shared)), { env: { memory } }).exports, spare = new Map(); let top = 16;
    r = { memory, same: x.same, copy: x.copy, hash: x.hash,
      /** 配一段副本；放不下回 0。相同大小的會重用 */
      alloc(bytes) {
        const n = (bytes + 15) & ~15, l = spare.get(n); if (l && l.length) return l.pop();
        const end = top + n, have = x.mem.buffer.byteLength; if (end > MAX_PAGES * 65536) return 0;
        if (end > have) { try { x.mem.grow(Math.min(MAX_PAGES, Math.max(Math.ceil(end / 65536), 2 * have / 65536)) - have / 65536); } catch (_) { return 0; } }
        const p = top; top = end; return p;
      },
      free(p, bytes) { const n = (bytes + 15) & ~15, l = spare.get(n); if (l) l.push(p); else spare.set(n, [p]); },
      /** 副本的位元組檢視；下次 alloc 之後可能失效，不要留著 */
      view: (p, bytes) => new Uint8Array(x.mem.buffer, p, bytes) };
  } catch (_) { r = null; }
  made.set(memory, r); return r;
}

/* JavaScript 版：刻意各自獨立而且很小，被退回時只重編自己 */
function jsSame(cur, old) { const n = cur.length; for (let i = 0; i < n; i++) if (cur[i] !== old[i]) return false; return true; }
function jsHash(u, off, len) { let h = 0x811c9dc5; for (let i = 0; i < len; i += 4) { h ^= u[off + i] | (u[off + i + 1] << 8) | (u[off + i + 2] << 16); h = Math.imul(h, 0x01000193); } return h >>> 0; }

module.exports = { forMemory, jsSame, jsHash, moduleBytes };
