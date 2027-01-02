// CUDA for compiled programs in the QEMU guests: the side that computes (FaCudaHost). The guest's library (tools/qemu/gpu/fa_cuda.c, which also
// describes the frames) sends its calls; kernels arrive as PTX and become WebAssembly (ptx_wasm.js) or a shader (ptx_wgsl.js).
//   create({storage, gpu, always}) -> host, one for all programs     host.session(answer) -> { frame(operation, bytes), close() }: one program of the guest
// What was translated is kept under the MD5 and length of the program's device code, with the versions of the translators: in memory, and in `storage`
// (an adapter of FaClCache: IndexedDB in the page). A program that is known sends 28 bytes, and nothing is unpacked, parsed or translated.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./ptx.js'), require('./ptx_ops.js'), require('./ptx_wasm.js'), require('../gpgpu/opencl/cl_cache.js'), require('./ptx_wgsl.js'), require('./cuda_gpu.js'), require('./zstd.js')); } else { root.FaCudaHost = factory(root.FaPtx, root.FaPtxOps, root.FaPtxWasm, root.FaClCache, root.FaPtxWgsl, root.FaCudaGpu, root.FaZstd); }
})(typeof self !== 'undefined' ? self : this, function (P, O, W, Cache, G, Gpu, Z) {
  'use strict';
  const VERSION = 1, OPS = ['hello', 'have', 'code', 'place', 'heap', 'write', 'read', 'copy', 'fill', 'run', 'sync', 'unload', 'mark', 'time'], FIRST = 16 << 20, WORK = 65536, LIMIT = 4294967296 - 65536 * 2, BASE = 0x700000000n;
  const KEEP = 64 << 20, SLICE = 40, enc = new TextEncoder(), dec = new TextDecoder(), now = () => performance.now();
  const fail = (code, msg) => { const e = new Error(msg); e.code = code; return e; };

  // ---------------------------------------------------------------- a fat binary
  function lz4(s, n) { const o = new Uint8Array(n); let i = 0, j = 0; while (i < s.length) { const t = s[i++]; let l = t >> 4; if (l === 15) { let b; do { b = s[i++]; l += b; } while (b === 255); } o.set(s.subarray(i, i + l), j); i += l; j += l; if (i >= s.length) { break; } const d = s[i] | s[i + 1] << 8; i += 2; if (!d || d > j) { throw fail(200, 'the compressed device code is damaged'); } l = t & 15; if (l === 15) { let b; do { b = s[i++]; l += b; } while (b === 255); } l += 4; for (let k = 0; k < l; k++, j++) { o[j] = o[j - d]; } } return o.subarray(0, j); }
  // the newest PTX in it, as text
  function ptxOf(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength), all = []; let at = 0;
    while (at + 64 <= b.length) { const h = v.getUint32(at + 4, true), n = Number(v.getBigUint64(at + 8, true)), e = { at: at + h, n, packed: v.getUint32(at + 16, true), arch: v.getUint32(at + 28, true), flags: Number(v.getBigUint64(at + 40, true) & 0xffffffffn), size: Number(v.getBigUint64(at + 56, true)) }; if (v.getUint16(at, true) === 1) { all.push(e); } at += h + n; }
    if (!all.length) { throw fail(200, 'there is no PTX in the program'); } all.sort((x, y) => y.arch - x.arch); const e = all[0]; let t = b.subarray(e.at, e.at + e.n);
    if (e.flags & 0x8000) { try { t = Z.unzstd(t.subarray(0, e.packed || e.n), e.size); } catch (x) { throw fail(200, 'the compressed device code is damaged (' + x.message + ')'); } } else if (e.flags & 0x2000) { t = lz4(t.subarray(0, e.packed || e.n), e.size); }
    let n = t.length; while (n && !t[n - 1]) { n--; } return dec.decode(t.slice(0, n));
  }

  // ---------------------------------------------------------------- printf
  function format(mem, fmt, args) {
    const v = new DataView(mem), b = new Uint8Array(mem), str = (at) => { let e = at; while (b[e]) { e++; } return dec.decode(b.slice(at, e)); }; let at = args;
    const num = (n, a) => { at = Math.ceil((at - args) / a) * a + args; const r = at; at += n; return r; };
    return str(fmt).replace(/%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d+))?(hh|h|ll|l|z|t|j)?([diouxXcsfFeEgGaAp%])/g, (all, flags, width, prec, len, c) => {
      if (c === '%') { return '%'; } if (width === '*') { width = v.getInt32(num(4, 4), true); if (width < 0) { flags += '-'; width = -width; } } if (prec === '*') { prec = v.getInt32(num(4, 4), true); }
      width = +width || 0; const P0 = prec === undefined ? -1 : +prec, long = len === 'll' || len === 'l' || len === 'z' || len === 't' || len === 'j'; let s = '', sign = '', zero = flags.includes('0');
      if (c === 's') { const p = v.getBigUint64(num(8, 8), true); s = p ? str(Number(p & 0xffffffffn)) : '(null)'; if (P0 >= 0) { s = s.slice(0, P0); } zero = false; } else if (c === 'c') { s = String.fromCharCode(v.getInt32(num(4, 4), true) & 255); zero = false; } else if (c === 'p') { s = '0x' + v.getBigUint64(num(8, 8), true).toString(16); } else if (/[diouxX]/.test(c)) {
        let x = long ? v.getBigInt64(num(8, 8), true) : BigInt(v.getInt32(num(4, 4), true)); if (len === 'hh') { x = BigInt.asIntN(8, x); } else if (len === 'h') { x = BigInt.asIntN(16, x); } if (c === 'd' || c === 'i') { if (x < 0n) { sign = '-'; x = -x; } else if (flags.includes('+')) { sign = '+'; } else if (flags.includes(' ')) { sign = ' '; } s = x.toString(); } else { x = BigInt.asUintN(len === 'hh' ? 8 : len === 'h' ? 16 : long ? 64 : 32, x); s = x.toString(c === 'o' ? 8 : c === 'u' ? 10 : 16); if (c === 'X') { s = s.toUpperCase(); } if (flags.includes('#') && x) { sign = c === 'x' ? '0x' : c === 'X' ? '0X' : c === 'o' ? '0' : ''; } } if (P0 >= 0) { s = s.padStart(P0, '0'); zero = false; }
      } else {
        let x = v.getFloat64(num(8, 8), true); if (x < 0 || Object.is(x, -0)) { sign = '-'; x = -x; } else if (flags.includes('+')) { sign = '+'; } else if (flags.includes(' ')) { sign = ' '; } const p = P0 < 0 ? 6 : P0, ex = (q) => q.replace(/e([-+])(\d)$/, 'e$10$2');
        if (!isFinite(x)) { s = isNaN(x) ? 'nan' : 'inf'; zero = false; } else if (/f/i.test(c)) { s = x < 1e21 ? x.toFixed(Math.min(p, 100)) : BigInt(x).toString() + (p ? '.' + '0'.repeat(p) : ''); } else if (/e/i.test(c)) { s = ex(x.toExponential(Math.min(p, 100))); } else if (/a/i.test(c)) { s = x.toString(16); } else { const q = p || 1, e = x ? +x.toExponential(q - 1).split('e')[1] : 0; s = e < -4 || e >= q ? x.toExponential(q - 1) : x.toFixed(Math.max(0, q - 1 - e)); if (!flags.includes('#')) { s = s.replace(/(\.\d*?)0+(?=e|$)/, '$1').replace(/\.(?=e|$)/, ''); } s = ex(s); } if (/[FEGA]/.test(c)) { s = s.toUpperCase(); }
      }
      const pad = width - s.length - sign.length; return pad <= 0 ? sign + s : flags.includes('-') ? sign + s + ' '.repeat(pad) : zero ? sign + '0'.repeat(pad) + s : ' '.repeat(pad) + sign + s;
    });
  }

  // ---------------------------------------------------------------- what is known of a program's code
  // entry: { key, text, lay, size, image, relocs, globals: [[name, off, size]], kernels: [{name, size, params: [[off, size]]}], built: Map(name -> Promise of {b, mod} or {bad}) }
  function library(storage) {
    const mem = new Map(), stats = { known: 0, sent: 0, translated: 0, reused: 0, shaders: 0 }, fma = W.probe(), tag = ['cuda', VERSION, P.VERSION, O.VERSION, W.VERSION, fma ? 'f' : ''].join('.'); let index = null;
    const quiet = async (f) => { try { return await f(); } catch (e) { return undefined; } };
    const save = (key, v, bytes) => quiet(async () => {
      if (!storage) { return; } await storage.put('bin', key, v); if (!index) { index = (await storage.get('meta', 'cuda')) || {}; } index[key] = [Date.now(), bytes];
      let sum = Object.keys(index).reduce((n, k) => n + index[k][1], 0); for (const k of Object.keys(index).sort((a, b) => index[a][0] - index[b][0])) { if (sum <= KEEP) { break; } sum -= index[k][1]; delete index[k]; await storage.del('bin', k); } await storage.put('meta', 'cuda', index); if (storage.flush) { storage.flush(); }
    });
    const revive = (key, v) => Object.assign({ key, built: new Map() }, v, { gpu: new Map(), lay: { size: v.size, at: new Map(v.globals.map((g) => [g[0], g[1]])) } });
    async function have(sum, n) { const key = tag + ':' + sum + ':' + n; if (!mem.has(key) && storage) { const v = await quiet(() => storage.get('bin', key)); if (v) { mem.set(key, revive(key, v)); } } const e = mem.get(key) || null; if (e) { stats.known++; } return e; }
    async function add(bytes) {
      const key = tag + ':' + Cache.md5(bytes) + ':' + bytes.length; if (mem.has(key)) { return mem.get(key); } stats.sent++; const text = ptxOf(bytes), M = P.parse(text), lay = P.layout(M), relocs = []; M.vars.forEach((x, name) => { if (lay.at.has(name)) { x.init.forEach((i) => { if (i.sym !== undefined && !M.funcs.has(i.sym)) { relocs.push(lay.at.get(name) + i.at); } }); } });
      const v = { text, size: lay.size, image: P.image(M, lay, 0n), relocs, globals: Array.from(lay.at, ([name, at]) => [name, at, M.vars.get(name).size]), kernels: [] };
      M.funcs.forEach((f, name) => { if (!f.entry || f.at === undefined) { return; } let size = 0; const params = f.params.map((p) => { const a = p.align || p.el; size = Math.ceil(size / a) * a; const r = [size, p.size]; size += p.size; return r; }); v.kernels.push({ name, size, params }); });
      const e = revive(key, v); e.M = M; mem.set(key, e); save(key, v, text.length + v.image.length); return e;
    }
    function kernel(e, name) {
      if (!e.built.has(name)) {
        e.built.set(name, (async () => {
          const key = e.key + ':' + name; let b = storage && await quiet(() => storage.get('bin', key));
          if (b) { stats.reused++; } else { stats.translated++; try { e.M = e.M || P.parse(e.text); b = W.build(e.M, name, e.lay, { fma }); } catch (x) { if (!(x instanceof P.Unsup)) { throw x; } b = { bad: x.message }; } save(key, b, b.wasm ? b.wasm.length : 100); }
          return b.bad ? { bad: b.bad } : { b, mod: await WebAssembly.compile(b.wasm) };
        })()); e.built.get(name).catch(() => e.built.delete(name));
      }
      return e.built.get(name);
    }
    // the same for the GPU. -> { name, info, made, code } or { bad }
    function shader(e, name) {
      if (!e.gpu.has(name)) {
        e.gpu.set(name, (async () => {
          const key = e.key + ':g' + G.VERSION + ':' + name, get = (k) => storage && quiet(() => storage.get('bin', k)); let plan = null, info = await get(key);
          const planned = () => { if (!plan) { e.M = e.M || P.parse(e.text); plan = G.plan(e.M, name, e.lay); } return plan; };
          if (!info) { stats.shaders++; try { const p = planned(); info = { cost: p.cost, stores: p.stores || p.atomic.G, barrier: p.barrier, shared: p.shared, dyn: p.dyn }; } catch (x) { if (!(x instanceof P.Unsup)) { throw x; } info = { bad: x.message }; } save(key, info, 200); }
          return info.bad ? { bad: info.bad } : { name, info, made: new Map(), async code(piece, block, dyn) { const k = key + ':' + piece.join('x') + ':' + block.join('x') + ':' + dyn; let c = await get(k); if (!c) { c = G.gen(planned(), block, dyn, piece); save(k, c, c.wgsl.length); } return c; } };
        })()); e.gpu.get(name).catch(() => e.gpu.delete(name));
      }
      return e.gpu.get(name);
    }
    return { have, add, kernel, shader, stats };
  }

  function create(o) {
    o = o || {}; const lib = library(o.storage), dev = o.gpu ? Gpu.create(o.gpu, { always: o.always }) : null;
    const users = new Set();          // the programs at work, for nvidia-smi
    function session(answer) {
      const mods = new Map(), marks = new Map(), mine = () => memory; let memory = null, H = null, line = Promise.resolve(), closed = false, late = null, said = '', saidLost = 0;
      const u8 = () => new Uint8Array(memory.buffer), room = (at, n) => { if (at < 0 || at + n > memory.buffer.byteLength) { throw fail(700, 'an address outside the device memory'); } };
      const info = (w, e) => { w.u64(e.size); w.u32(e.globals.length); e.globals.forEach((g) => w.str(g[0]).u64(g[1]).u64(g[2])); w.u32(e.kernels.length); e.kernels.forEach((k) => { w.str(k.name).u32(k.size).u32(k.params.length); k.params.forEach((p) => w.u32(p[0]).u32(p[1])); }); };
      const use = (id, e, w) => { mods.set(id, { e, base: BigInt(0), inst: new Map() }); w.u32(1); info(w, e); };
      const op = {
        async hello(r, w) { memory = memory || new WebAssembly.Memory({ initial: FIRST / 65536 }); H = H || (dev && dev.heap(memory)); let used = 0; users.forEach((f) => { used += f() === memory ? 0 : f().buffer.byteLength; }); w.str(o.name || 'Browser CPU (WebAssembly)').u64(LIMIT).u64(FIRST).u64(used).u32(users.size - (users.has(mine) ? 1 : 0)); users.add(mine); },
        async have(r, w) { const id = r.u32(), sum = Array.from(r.bytes(16), (x) => x.toString(16).padStart(2, '0')).join(''), e = await lib.have(sum, r.u64()); if (e) { use(id, e, w); } else { w.u32(0); } },
        async code(r, w) { const id = r.u32(); let e; try { e = await lib.add(r.rest()); } catch (x) { throw x.code ? x : fail(200, x instanceof P.Unsup ? 'the device code cannot be read: ' + x.message : String(x.stack || x)); } use(id, e, w); },
        async place(r) { const m = mods.get(r.u32()), at = Number(BigInt(r.u64()) - BASE); m.base = BASE + BigInt(at); if (!m.e.size) { return; } room(at, m.e.size); const i = m.e.image.slice(), d = new DataView(i.buffer); m.e.relocs.forEach((x) => d.setBigUint64(x, d.getBigUint64(x, true) + m.base, true)); if (H) { await H.write(at, i); } else { u8().set(i, at); } },
        async heap(r) { const want = Math.ceil(r.u64() / 65536), had = memory.buffer.byteLength / 65536; if (want > had) { try { memory.grow(want - had); } catch (e) { throw fail(2, ''); } } },
        async write(r) { const at = r.u64(), b = r.rest(); room(at, b.length); if (H) { await H.write(at, b); } else { u8().set(b, at); } },
        async read(r, w) { const at = r.u64(), n = r.u64(); room(at, n); if (H) { await H.read(at, n); } w.add(u8().slice(at, at + n)); },
        async copy(r) { const to = r.u64(), from = r.u64(), n = r.u64(); room(to, n); room(from, n); if (H) { await H.copy(to, from, n); return; } u8().copyWithin(to, from, from + n); },
        async fill(r) { const at = r.u64(), pitch = r.u64(), v = r.u32(), k = r.u32(), n = r.u64(), rows = r.u64(); const all = pitch * (rows - 1) + n; room(at, all); if (k > 1 && at % k) { throw fail(1, 'memset at an odd address'); } const go = () => { const b = memory.buffer; for (let y = 0; y < rows; y++) { const a = at + y * pitch; if (k === 1) { new Uint8Array(b, a, n).fill(v); } else if (k === 2 && !(a & 1)) { new Uint16Array(b, a, n >> 1).fill(v); } else if (!(a & 3)) { new Uint32Array(b, a, n >> 2).fill(v); } } }; if (H) { await H.fill(at, all, rows > 1 && pitch !== n, !v, go); } else { go(); } },
        async run(r) {
          const m = mods.get(r.u32()), k = m.e.kernels[r.u32()], grid = [r.u32(), r.u32(), r.u32()], block = [r.u32(), r.u32(), r.u32()], dyn = r.u32(), params = r.rest();
          if (H) {
            const s = await lib.shader(m.e, k.name); if (!s.bad) { const q = dev.pipeline(s, block, dyn); if (H.better(s, grid[0] * grid[1] * grid[2] * block[0] * block[1] * block[2], q) && await H.run(s, await q.p, grid, block, Number(m.base & 0xffffffffn), params)) { return; } }
            await H.all(); H.touched();
          }
          const t = await lib.kernel(m.e, k.name); if (t.bad) { throw fail(801, 'the kernel ' + k.name + ' cannot be translated: ' + t.bad); }
          if (W.need(t.b, block[0] * block[1] * block[2], dyn) > FIRST - WORK) { throw fail(2, 'the kernel ' + k.name + ' needs too much memory of its own'); }
          let x = m.inst.get(k.name); if (!x) { x = W.start(t.b, t.mod, memory, { w: WORK, mb: m.base, print: (f, a) => { const s = format(memory.buffer, f, a); if (said.length < 1 << 20) { said += s; } else { saidLost++; } }, assert: (a, f, l) => { throw fail(710, format(memory.buffer, f, 0) + ':' + l + ': assertion `' + format(memory.buffer, a, 0) + '\' failed'); } }); m.inst.set(k.name, x); }
          x.set(grid, block, params, dyn); const n = grid[0] * grid[1] * grid[2]; let at = 0, step = 1, since = now();
          try { while (at < n) { const t0 = now(), e = Math.min(n, at + step); x.run(at, e); at = e; const d = now() - t0; if (d < SLICE / 4) { step *= 4; } else if (d > SLICE) { step = Math.max(1, step >> 1); } if (now() - since > SLICE) { await new Promise((ok) => setTimeout(ok)); since = now(); if (closed) { return; } } } } catch (e) { if (e instanceof WebAssembly.RuntimeError) { throw fail(/bounds/.test(e.message) ? 700 : 718, 'the kernel ' + k.name + (/bounds/.test(e.message) ? ' used an address outside the device memory' : ' failed: ' + e.message)); } throw e; }
        },
        async sync() { if (H) { await dev.done(); } },
        async unload(r) { mods.delete(r.u32()); },
        async mark(r) { const id = r.u32(); if (H) { dev.flush(); marks.set(id, dev.done().then(() => now() * 1e6, () => now() * 1e6)); } else { marks.set(id, now() * 1e6); } },
        async time(r, w) { const id = r.u32(); if (!marks.has(id)) { throw fail(400, ''); } w.u64(await marks.get(id)); }
      };
      async function one(n, b) {
        if (closed) { return; } const r = new o.Reader(b), seq = r.u32(), flags = r.u32(), w = new o.Writer(); let e = null;
        try { const f = op[OPS[n - 210]]; if (!f) { throw fail(801, 'unknown operation ' + n); } await f(r, w); } catch (x) { e = { code: x.code || 999, msg: x.code ? x.message : String(x.stack || x) }; }
        if (!(flags & 1)) { if (e && !late) { late = e; } return; } if (!e && late) { e = late; } if (e === late) { late = null; }
        const head = new o.Writer().u32(e ? e.code : 0).str(e ? e.msg : '').str(said + (saidLost ? '\n(' + saidLost + ' more lines of printf were dropped)\n' : '')); said = ''; saidLost = 0; if (!e || OPS[n - 210] === 'time' || OPS[n - 210] === 'read') { head.add(e ? new Uint8Array(0) : w.bytes()); }
        const h = head.bytes(); if (!closed) { answer([new o.Writer().u32(4 + h.length).u32(seq).add(h).bytes()]); }
      }
      return { frame(n, b) { line = line.then(() => one(n, b)); return line; }, close() { closed = true; line = line.then(() => { users.delete(mine); if (H) { H.free(); } memory = null; mods.clear(); }); return line; } };
    }
    return { session, stats: () => Object.assign({}, lib.stats, dev ? { gpu: dev.stats() } : {}) };
  }
  return { create, format, ptxOf, lz4, OPS, VERSION };
});
