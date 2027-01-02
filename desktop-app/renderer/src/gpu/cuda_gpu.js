// CUDA for compiled programs on WebGPU (FaCudaGpu): the device's heap exists twice, in the wasm memory for the CPU way and in one GPU buffer.
//   create(GPUDevice, { always }) -> dev                      pipelines and submissions, one for all programs
//   dev.heap(memory) -> h                                     the heap of one program. Every page of 64 KiB is equal on both sides, newer here or newer there
// h.up / h.pull move what is newer; h.write, read, copy, fill work where the data is. h.run(k, ...) launches; h.better(...) says whether the GPU is worth it.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.FaCudaGpu = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PAGE = 65536, RING = 1 << 20, PROBE = 3e8, TURN = 200, CHUNK = 64 << 20, now = () => performance.now(), SAME = 0, CPU = 1, GPU = 2, FIRSTPAGE = (16 << 20) / PAGE;      // the pages before it are the CPU way's own

  // the block in pieces that this GPU takes (only for kernels whose threads do not meet). -> [piece, pieces in each direction] or null
  function pieces(L, info, block) {
    const fits = (b) => b[0] * b[1] * b[2] <= L.maxComputeInvocationsPerWorkgroup && b[0] <= L.maxComputeWorkgroupSizeX && b[1] <= L.maxComputeWorkgroupSizeY && b[2] <= (L.maxComputeWorkgroupSizeZ || 64), b = block.slice(), n = [1, 1, 1];
    if (fits(b)) { return [b, n]; } if (info.barrier || info.shared || info.dyn) { return null; }
    while (!fits(b)) { const i = b.indexOf(Math.max(...b)); let f = 2; while (b[i] % f) { f++; } b[i] /= f; n[i] *= f; } return [b, n];
  }

  function create(g, o) {
    const L = g.limits, step = Math.max(256, L.minUniformBufferOffsetAlignment || 256), max = Math.min(L.maxStorageBufferBindingSize, L.maxBufferSize), ring = g.createBuffer({ size: RING, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), st = { launches: 0, pipelines: 0, up: 0, down: 0, refused: '' };
    let waiting = 0, enc = null, at = 0, out = [], bad = '', spare = null; o = o || {}; if (g.addEventListener) { g.addEventListener('uncapturederror', (e) => { bad = bad || String(e.error && e.error.message || e.error); }); }
    const encoder = () => enc || (enc = g.createCommandEncoder());
    const flush = () => { if (enc) { const e = enc; enc = null; g.queue.submit([e.finish()]); const p = g.queue.onSubmittedWorkDone(); out.push(p); p.then(() => { out = out.filter((x) => x !== p); }, () => {}); } };
    const done = async () => { flush(); await g.queue.onSubmittedWorkDone(); if (bad) { const m = bad; bad = ''; const e = new Error('the GPU reported: ' + m); e.code = 999; throw e; } };

    // k: { name, info: what the plan said, made: Map, code(piece, block, dyn) -> Promise of {wgsl, size} }. -> {pipe, layout, size, n, piece} or {failed}
    function pipeline(k, block, dyn) {
      const key = block.join() + ':' + (k.info.dyn ? dyn : 0); let m = k.made.get(key); if (m) { return m; } m = { now: null };
      m.p = (async () => {
        const s = pieces(L, k.info, block); if (!s) { throw new Error('a block of ' + block.join('x') + ' threads, this GPU takes ' + L.maxComputeInvocationsPerWorkgroup); } if (k.info.shared + dyn + (k.info.warp ? block[0] * block[1] * block[2] * 16 + 16 : 0) > L.maxComputeWorkgroupStorageSize) { throw new Error('more shared memory than this GPU has'); }
        const c = await k.code(s[0], block, k.info.dyn ? dyn : 0), S = GPUShaderStage.COMPUTE, layout = g.createBindGroupLayout({ entries: [{ binding: 0, visibility: S, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: c.size } }, { binding: 1, visibility: S, buffer: { type: 'storage' } }] }), module = g.createShaderModule({ code: c.wgsl }); st.pipelines++;
        let pipe; try { pipe = await g.createComputePipelineAsync({ layout: g.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: 'main' } }); } catch (e) { const i = module.getCompilationInfo ? await module.getCompilationInfo() : { messages: [] }, x = i.messages.find((y) => y.type === 'error'); throw new Error(x ? x.message + ' (WGSL: ' + (c.wgsl.split('\n')[x.lineNum - 1] || '').slice(0, 300) + ')' : e.message); }
        return { pipe, layout, size: c.size, n: s[1], piece: s[0] };
      })().catch((e) => { st.refused = k.name + ': ' + (e && e.message || e); return { failed: st.refused }; }).then((r) => { m.now = r; return r; }); k.made.set(key, m); return m;
    }

    function heap(memory) {
      let state = new Uint8Array(0), buf = null, no = false; const size = () => memory.buffer.byteLength, first = (a) => Math.floor(a / PAGE), last = (a, n) => Math.ceil((a + n) / PAGE);
      const grow = () => { const n = size() / PAGE; if (state.length < n) { const s = new Uint8Array(n).fill(CPU); s.fill(SAME, 0, FIRSTPAGE); s.set(state); state = s; } };
      async function room() {          // the buffer as large as the heap. -> whether there is one
        grow(); if (buf && buf.size >= size()) { return true; } if (no || size() > max) { return false; } g.pushErrorScope('out-of-memory'); const b = g.createBuffer({ size: size(), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        if (await g.popErrorScope()) { no = true; b.destroy(); return false; } if (buf) { encoder().copyBufferToBuffer(buf, 0, b, 0, buf.size); flush(); buf.destroy(); } buf = b; return true;
      }
      const runs = (a, b, want, f) => { for (let i = a; i < b; i++) { if (state[i] === want) { let j = i; while (j < b && state[j] === want) { j++; } f(i, j); i = j; } } };
      const count = (want) => { let n = 0; for (let i = 0; i < state.length; i++) { if (state[i] === want) { n++; } } return n * PAGE; }, some = (a, b) => { for (let i = a; i < b; i++) { if (state[i] === GPU) { return true; } } return false; };
      function up(a, b) { runs(a, b, CPU, (i, j) => { flush(); g.queue.writeBuffer(buf, i * PAGE, memory.buffer, i * PAGE, (j - i) * PAGE); state.fill(SAME, i, j); st.up += (j - i) * PAGE; }); }
      async function pull(a, b) {
        const list = []; runs(a, b, GPU, (i, j) => { for (; i < j; i += CHUNK / PAGE) { list.push([i, Math.min(j, i + CHUNK / PAGE)]); } });
        while (list.length) {
          const part = []; let n = 0; while (list.length && (!n || n + (list[0][1] - list[0][0]) * PAGE <= CHUNK)) { const x = list.shift(); part.push([x[0], x[1], n]); n += (x[1] - x[0]) * PAGE; }
          let s = spare; spare = null; if (!s || s.size < n) { if (s) { s.destroy(); } s = g.createBuffer({ size: Math.max(n, 1 << 20), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }); } part.forEach((x) => encoder().copyBufferToBuffer(buf, x[0] * PAGE, s, x[2], (x[1] - x[0]) * PAGE));
          flush(); await s.mapAsync(GPUMapMode.READ, 0, n); const m = s.getMappedRange(0, n), u = new Uint8Array(memory.buffer); part.forEach((x) => { u.set(new Uint8Array(m, x[2], (x[1] - x[0]) * PAGE), x[0] * PAGE); state.fill(SAME, x[0], x[1]); }); s.unmap(); st.down += n; if (spare) { s.destroy(); } else { spare = s; }
        }
      }
      // the pages that [at, at + n) covers in part only: their rest must be valid where the write happens
      const edges = (at, n) => { const a = first(at), b = last(at, n), r = []; if (at % PAGE || n < PAGE) { r.push(a); } if ((at + n) % PAGE && b - 1 !== r[0]) { r.push(b - 1); } return r; };
      const onGpu = (at, n) => { grow(); return buf && at % 4 === 0 && n % 4 === 0 && edges(at, n).some((p) => state[p] === GPU); };
      const toCpu = async (at, n) => { grow(); for (const p of edges(at, n)) { await pull(p, p + 1); } }, mark = (at, n, s) => state.fill(s, first(at), last(at, n));
      return {
        async all() { grow(); await pull(0, state.length); }, touched() { grow(); state.fill(CPU, FIRSTPAGE); },
        async read(at, n) { grow(); await pull(first(at), last(at, n)); },
        async write(at, b) { if (!b.length) { return; } if (onGpu(at, b.length)) { edges(at, b.length).forEach((p) => up(p, p + 1)); flush(); g.queue.writeBuffer(buf, at, b); mark(at, b.length, GPU); return; } await toCpu(at, b.length); new Uint8Array(memory.buffer).set(b, at); mark(at, b.length, CPU); },
        async copy(to, from, n) {
          if (!n) { return; } grow(); if (buf && (to | from | n) % 4 === 0 && some(first(from), last(from, n))) {
            up(first(from), last(from, n)); edges(to, n).forEach((p) => up(p, p + 1)); const t = g.createBuffer({ size: n, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }), e = encoder(); e.copyBufferToBuffer(buf, from, t, 0, n); e.copyBufferToBuffer(t, 0, buf, to, n); flush(); t.destroy(); mark(to, n, GPU); return;
          }
          await pull(first(from), last(from, n)); await toCpu(to, n); new Uint8Array(memory.buffer).copyWithin(to, from, from + n); mark(to, n, CPU);
        },
        // f fills [at, at + n) in the wasm memory; gaps: it leaves bytes between its rows alone
        async fill(at, n, gaps, zero, f) { if (!n) { return; } grow(); if (buf && zero && !gaps && at % 4 === 0 && n % 4 === 0 && some(first(at), last(at, n))) { edges(at, n).forEach((p) => up(p, p + 1)); encoder().clearBuffer(buf, at, n); mark(at, n, GPU); return; } if (gaps) { await pull(first(at), last(at, n)); } else { await toCpu(at, n); } f(); mark(at, n, CPU); },
        // milliseconds, guessed: the CPU does 5e8 simple operations a second, a GPU 2e10; what is newer on the other side has to move
        better(k, threads, m) { grow(); if (no || size() > max || (m.now && m.now.failed)) { return false; } if (o.always) { return true; } const ops = k.info.cost * threads, newer = count(GPU), cpu = ops / 5e5 + (newer ? 2 + newer / 1e6 : 0), gpu = ops / 2e7 + 0.1 + (buf ? count(CPU) : size()) / 2e6 + (newer ? 0 : 2); return gpu < cpu && (!!m.now || cpu > 50); },
        pipeline: (k, block, dyn) => pipeline(k, block, dyn),
        // -> false when the GPU cannot; nothing has happened then
        async run(k, r, grid, block, base, params) {
          if (r.failed || !(await room())) { return false; } up(0, state.length); if (k.info.stores) { state.fill(GPU, FIRSTPAGE); }
          const u = new Uint32Array(r.size / 4); u.set(grid, 0); u[8] = base; new Uint8Array(u.buffer, 48).set(params.subarray(0, r.size - 48));
          if (r.buf !== buf) { r.buf = buf; r.group = g.createBindGroup({ layout: r.layout, entries: [{ binding: 0, resource: { buffer: ring, size: r.size } }, { binding: 1, resource: { buffer: buf } }] }); }
          const per = k.info.cost * block[0] * block[1] * block[2], most = L.maxComputeWorkgroupsPerDimension, todo = [[[0, 0, 0], grid.slice()]]; let sum = 0; st.launches++; if (per * grid[0] * grid[1] * grid[2] > PROBE && !k.rate) { await done(); }
          while (todo.length) {
            const [o3, n] = todo.pop(), vol = n[0] * n[1] * n[2], c = per * vol, limit = k.rate ? Math.max(per, k.rate * TURN) : PROBE; let i = n.findIndex((x, d) => x * r.n[d] > most); if (i < 0 && c > limit && vol > 1) { i = n[2] > 1 ? 2 : n[1] > 1 ? 1 : 0; }
            if (i >= 0) { const h = Math.ceil(n[i] / 2), a = n.slice(), b = n.slice(), t = o3.slice(); a[i] = h; b[i] = n[i] - h; t[i] += h; todo.push([t, b], [o3, a]); continue; }
            if (at + r.size > RING) { flush(); at = 0; } u.set(o3, 4); g.queue.writeBuffer(ring, at, u); const e = encoder().beginComputePass(); e.setPipeline(r.pipe); e.setBindGroup(0, r.group, [at]); e.dispatchWorkgroups(n[0] * r.n[0], n[1] * r.n[1], n[2] * r.n[2]); e.end(); at = Math.ceil((at + r.size) / step) * step; sum += c;
            // the guess may be far off, and Windows resets a GPU that is busy for two seconds: a long launch begins with a small part, which is timed
            if (todo.length && !k.rate && c >= per) { const t = now(); await done(); k.rate = c / Math.max(0.5, now() - t); sum = 0; continue; }
            if (sum >= limit) { flush(); sum = 0; while (out.length > 2) { await out[0]; } }
          }
          waiting += 1; if (waiting > 64) { waiting = 0; flush(); while (out.length > 2) { await out[0]; } } return true;
        },
        flush, done, free() { if (buf) { flush(); buf.destroy(); buf = null; } }
      };
    }
    return { heap, done, flush, pipeline, stats: () => Object.assign({}, st) };
  }
  return { create, pieces };
});
