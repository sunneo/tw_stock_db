// Zstandard, unpacking only (FaZstd), after RFC 8878. For device code of nvcc 12.8 and later, which is compressed this way.
//   unzstd(Uint8Array, expected size or 0) -> Uint8Array      all frames of the input; throws Error when it is damaged. No dictionaries, checksums are not looked at.
(function (root, factory) { if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.FaZstd = factory(); } })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const bad = (m) => { throw new Error('zstd: ' + m); }, top = (n) => 31 - Math.clz32(n);
  const LLB = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], MLB = new Array(32).fill(0).concat([1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  const base = (b, first) => { const r = []; let v = first; b.forEach((n) => { r.push(v); v += 2 ** n; }); return r; }, LLV = base(LLB, 0), MLV = base(MLB, 3);
  const LLD = [4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1];
  const MLD = [1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1];
  const OFD = [1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1];

  // bits from the end of b[from..to) towards its beginning; past the beginning come zeros, and `at` is negative
  class Back {
    constructor(b, from, to) { if (to <= from || !b[to - 1]) { bad('a bit stream without an end'); } this.b = b; this.from = from; this.at = (to - from - 1) * 8 + top(b[to - 1]); }
    peek(n) { let lo = this.at - n, r = 0, got = 0; const end = this.at; if (lo < 0) { got = Math.min(n, -lo); lo = 0; } while (lo < end) { const k = Math.min(8 - (lo & 7), end - lo); r += ((this.b[this.from + (lo >> 3)] >> (lo & 7)) & ((1 << k) - 1)) * 2 ** got; got += k; lo += k; } return r; }
    bits(n) { if (!n) { return 0; } const r = this.peek(n); this.at -= n; return r; }
  }
  function fse(dist, log) {
    const size = 1 << log, sym = new Uint8Array(size), nb = new Uint8Array(size), next = new Uint16Array(size), count = dist.map((x) => (x < 0 ? 1 : x)); let high = size - 1, p = 0; dist.forEach((x, s) => { if (x < 0) { sym[high--] = s; } });
    const step = (size >> 1) + (size >> 3) + 3; dist.forEach((x, s) => { for (let i = 0; i < x; i++) { sym[p] = s; do { p = (p + step) & (size - 1); } while (p > high); } }); if (p) { bad('a table that does not fit'); }
    for (let i = 0; i < size; i++) { const x = count[sym[i]]++; nb[i] = log - top(x); next[i] = (x << nb[i]) - size; } return { log, sym, nb, next };
  }
  // a table's distribution at b[at]. -> [table, where it ends]
  function table(b, at, end, maxLog, maxSym) {
    let bit = at * 8; const read = (n) => { let r = 0; for (let i = 0; i < n; i++, bit++) { r |= ((b[bit >> 3] >> (bit & 7)) & 1) << i; } return r; }; const log = read(4) + 5; if (log > maxLog) { bad('a table too large'); } const d = []; let left = (1 << log) + 1;
    while (left > 1 && d.length <= maxSym) { const n = top(left) + 1, lim = (1 << n) - 1 - left; let v = read(n - 1); if (v >= lim) { const h = read(1); v += h << (n - 1); if (h) { v -= lim; } } const x = v - 1; d.push(x); left -= Math.abs(x); if (!x) { for (let r = 3; r === 3;) { r = read(2); for (let i = 0; i < r; i++) { d.push(0); } } } }
    if (left !== 1 || d.length > maxSym + 1 || bit > end * 8) { bad('a damaged table'); } return [fse(d, log), (bit + 7) >> 3];
  }
  function huffman(b, at, end) {
    const h = b[at++], w = []; let stop;
    if (h >= 128) { const n = h - 127; stop = at + ((n + 1) >> 1); for (let i = 0; i < n; i++) { const x = b[at + (i >> 1)]; w.push(i & 1 ? x & 15 : x >> 4); } } else {
      stop = at + h; const [t, from] = table(b, at, stop, 6, 255), s = new Back(b, from, stop); let x = s.bits(t.log), y = s.bits(t.log);
      for (;;) { w.push(t.sym[x]); if (s.at < t.nb[x]) { w.push(t.sym[y]); break; } x = t.next[x] + s.bits(t.nb[x]); w.push(t.sym[y]); if (s.at < t.nb[y]) { w.push(t.sym[x]); break; } y = t.next[y] + s.bits(t.nb[y]); if (w.length > 255) { bad('a damaged Huffman table'); } }
    }
    if (stop > end) { bad('a Huffman table past the end'); } let sum = 0; w.forEach((x) => { if (x) { sum += 1 << (x - 1); } }); if (!sum) { bad('an empty Huffman table'); } const max = top(sum) + 1, rest = (1 << max) - sum; if (max > 11 || rest & (rest - 1)) { bad('a damaged Huffman table'); } w.push(top(rest) + 1);
    const sym = new Uint8Array(1 << max), nb = new Uint8Array(1 << max); let p = 0; for (let k = 1; k <= max; k++) { w.forEach((x, s) => { if (x === k) { const n = 1 << (k - 1); sym.fill(s, p, p + n); nb.fill(max + 1 - k, p, p + n); p += n; } }); } return [{ max, sym, nb }, stop];
  }
  function unhuff(t, b, from, to, out, at, n) { const s = new Back(b, from, to), { max, sym, nb } = t; for (let i = 0; i < n; i++) { const k = s.peek(max); out[at + i] = sym[k]; s.at -= nb[k]; } if (s.at !== 0) { bad('literals that do not end with their stream'); } }

  function unzstd(b, expect) {
    let out = new Uint8Array(expect || b.length * 4), n = 0, at = 0; const room = (k) => { if (n + k > out.length) { const o = new Uint8Array(Math.max(n + k, out.length * 2)); o.set(out.subarray(0, n)); out = o; } }, le = (p, k) => { let r = 0; for (let i = 0; i < k; i++) { r += b[p + i] * 2 ** (8 * i); } return r; };
    while (at + 4 <= b.length) {
      const magic = le(at, 4); if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) { at += 8 + le(at + 4, 4); continue; } if (magic !== 0xfd2fb528) { if (n) { break; } bad('this is something else'); } at += 4;
      const d = b[at++], single = d >> 5 & 1, fcs = [single, 2, 4, 8][d >> 6], did = [0, 1, 2, 4][d & 3]; if (!single) { at++; } if (le(at, did)) { bad('a dictionary is needed'); } at += did + fcs;
      const start = n, rep = [1, 4, 8]; let huff = null, LT = null, OT = null, MT = null;
      for (let last = 0; !last;) {
        if (at + 3 > b.length) { bad('it ends too early'); } const h = le(at, 3), kind = h >> 1 & 3, size = h >> 3; at += 3; last = h & 1; const end = at + (kind === 1 ? 1 : size); if (kind === 3 || end > b.length) { bad('a damaged block'); }
        if (kind === 0) { room(size); out.set(b.subarray(at, end), n); n += size; at = end; continue; } if (kind === 1) { room(size); out.fill(b[at], n, n + size); n += size; at = end; continue; }
        // literals
        const l0 = b[at], lk = l0 & 3, f = l0 >> 2 & 3; let regen, lit; if (lk < 2) { const hb = f === 1 ? 2 : f === 3 ? 3 : 1; regen = Math.floor(le(at, hb) / (hb === 1 ? 8 : 16)); at += hb; if (lk === 0) { lit = b.subarray(at, at + regen); at += regen; } else { lit = new Uint8Array(regen).fill(b[at++]); } } else {
          const hb = [3, 3, 4, 5][f], sb = [10, 10, 14, 18][f], v = le(at, hb); regen = Math.floor(v / 16) % 2 ** sb; const packed = Math.floor(v / 2 ** (4 + sb)) % 2 ** sb; at += hb; const stop = at + packed; if (stop > end) { bad('literals past the end'); } if (lk === 2) { [huff, at] = huffman(b, at, stop); } if (!huff) { bad('a Huffman table is missing'); } lit = new Uint8Array(regen);
          if (f === 0) { unhuff(huff, b, at, stop, lit, 0, regen); } else { const q = (regen + 3) >> 2, z = [le(at, 2), le(at + 2, 2), le(at + 4, 2)]; let p = at + 6; for (let i = 0; i < 4; i++) { const e = i < 3 ? p + z[i] : stop; if (e > stop) { bad('literals past the end'); } unhuff(huff, b, p, e, lit, i * q, i < 3 ? q : regen - 3 * q); p = e; } } at = stop;
        }
        // sequences
        let count = b[at++]; if (count >= 128) { if (count < 255) { count = ((count - 128) << 8) + b[at++]; } else { count = le(at, 2) + 0x7f00; at += 2; } } let lp = 0;
        if (count) {
          const modes = b[at++], pick = (m, old, dist, log, maxLog, maxSym) => { if (m === 0) { return fse(dist, log); } if (m === 1) { return { log: 0, sym: [b[at++]], nb: [0], next: [0] }; } if (m === 2) { const r = table(b, at, end, maxLog, maxSym); at = r[1]; return r[0]; } return old || bad('a table is missing'); };
          LT = pick(modes >> 6, LT, LLD, 6, 9, 35); OT = pick(modes >> 4 & 3, OT, OFD, 5, 8, 31); MT = pick(modes >> 2 & 3, MT, MLD, 6, 9, 52); const s = new Back(b, at, end); let ls = s.bits(LT.log), os = s.bits(OT.log), ms = s.bits(MT.log);
          for (let i = 0; i < count; i++) {
            const oc = OT.sym[os], mc = MT.sym[ms], lc = LT.sym[ls]; if (oc > 31 || mc > 52 || lc > 35) { bad('a code that does not exist'); } const ov = 2 ** oc + s.bits(oc), ml = MLV[mc] + s.bits(MLB[mc]), ll = LLV[lc] + s.bits(LLB[lc]); let off;
            if (ov > 3) { off = ov - 3; rep[2] = rep[1]; rep[1] = rep[0]; rep[0] = off; } else { const k = ov - 1 + (ll === 0 ? 1 : 0); off = k === 3 ? rep[0] - 1 : rep[k]; if (k) { if (k > 1) { rep[2] = rep[1]; } rep[1] = rep[0]; rep[0] = off; } }
            if (i + 1 < count) { ls = LT.next[ls] + s.bits(LT.nb[ls]); ms = MT.next[ms] + s.bits(MT.nb[ms]); os = OT.next[os] + s.bits(OT.nb[os]); }
            if (lp + ll > lit.length || s.at < 0) { bad('a damaged sequence'); } room(ll + ml); out.set(lit.subarray(lp, lp + ll), n); lp += ll; n += ll; if (off <= 0 || off > n - start) { bad('a distance too far back'); } if (off >= ml) { out.copyWithin(n, n - off, n - off + ml); n += ml; } else { for (let j = 0; j < ml; j++, n++) { out[n] = out[n - off]; } }
          }
          if (s.at !== 0) { bad('sequences that do not end with their stream'); }
        }
        room(lit.length - lp); out.set(lit.subarray(lp), n); n += lit.length - lp; at = end;
      }
      if (d & 4) { at += 4; }
    }
    return out.subarray(0, n);
  }
  return { unzstd };
});
