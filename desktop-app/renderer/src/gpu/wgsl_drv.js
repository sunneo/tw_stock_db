// The OpenCL driver for WebGPU with kernels of clc_wgsl.js (FaWgslDriver).
//   create(base, { gpu: GPUDevice, mods, smallOps }) -> a driver with the interface of makeGpuDriver in cl_icd.js. base is that driver: it
//   compiles for the CPU, where small problems and kernels go that WGSL cannot express. A launch that the GPU refuses answers { host: true }.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./clc_wgsl.js')); } else { root.FaWgslDriver = factory(root.FaClcWgsl); }
})(typeof self !== 'undefined' ? self : this, function (W) {
  'use strict';
  const PART = 3e9;              // estimated operations in one submission: Windows resets a GPU that is busy for two seconds
  const RING = 1 << 20;

  function device(g) {
    const L = g.limits, step = Math.max(256, L.minUniformBufferOffsetAlignment || 256); let enc = null, cost = 0, at = 0, ids = 0, spare = [], lost = false;
    const ring = g.createBuffer({ size: RING, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); g.lost.then(() => { lost = true; });
    const flush = () => { if (enc) { const e = enc; enc = null; cost = 0; g.queue.submit([e.finish()]); } };
    const encoder = () => enc || (enc = g.createCommandEncoder());
    return {
      g, L, flush, get lost() { return lost; },
      alloc: (n) => ({ id: ++ids, n, size: Math.max(16, Math.ceil(n / 4) * 4), b: null }),
      buf(h) { return h.b || (h.b = g.createBuffer({ size: h.size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })); },
      upload(h, u8) { flush(); const b = this.buf(h), n = Math.min(u8.length, h.n), w = n & ~3; if (w) { g.queue.writeBuffer(b, 0, u8, 0, w); } if (n > w) { const t = new Uint8Array(4); t.set(u8.subarray(w, n)); g.queue.writeBuffer(b, w, t); } },
      async download(h) {
        if (!h.b) { return new Uint8Array(h.n); } let i = spare.findIndex((s) => s.size >= h.size && s.size <= h.size * 4 + 65536), s = i < 0 ? null : spare.splice(i, 1)[0];
        if (!s) { s = g.createBuffer({ size: Math.max(65536, h.size), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }); }
        encoder().copyBufferToBuffer(h.b, 0, s, 0, h.size); flush(); await s.mapAsync(GPUMapMode.READ, 0, h.size); const r = new Uint8Array(s.getMappedRange(0, h.size)).slice(0, h.n); s.unmap();
        if (s.size <= 1 << 26 && spare.length < 3) { spare.push(s); } else { s.destroy(); } return r;
      },
      free(h) { if (h.b) { flush(); h.b.destroy(); h.b = null; } },
      run(p, group, words, groups, c) {
        if (at + words.byteLength > RING) { flush(); at = 0; } g.queue.writeBuffer(ring, at, words); const e = encoder().beginComputePass(); e.setPipeline(p); e.setBindGroup(0, group, [at]); e.dispatchWorkgroups(groups[0], groups[1], groups[2]); e.end();
        at = Math.ceil((at + words.byteLength) / step) * step; cost += c; if (cost > PART) { flush(); }
      },
      ring, async sync() { flush(); await g.queue.onSubmittedWorkDone(); }
    };
  }

  const divisor = (n, max) => { for (let i = Math.min(n, max); i > 1; i--) { if (n % i === 0) { return i; } } return 1; };

  function create(base, o) {
    const D = device(o.gpu), g = o.gpu, clc = o.mods.FaClc, smallOps = o.smallOps == null ? 3e5 : o.smallOps, st = { gpuLaunches: 0, refused: 0, pipelines: 0, lastRefusal: '' };
    const maxBuf = Math.min(D.L.maxStorageBufferBindingSize, D.L.maxBufferSize);
    // the kernels of the CPU's compiler, with the way to the GPU where there is one
    function attach(src, options, cr) {
      let w; try { w = W.compile(src, options); } catch (e) { w = { ok: false, log: String(e && e.message || e), kernels: {} }; }
      const kernels = {};
      for (const n of Object.keys(cr.kernels)) {
        const k = w.kernels[n], ps = cr.kernels[n].params, ok = !!k && k.params.length === ps.length && k.params.every((p, i) => p.name === ps[i].name && p.kind === ps[i].kind);
        kernels[n] = { params: ok ? ps.map((p, i) => (p.kind === 'buf' ? Object.assign({}, p, { access: k.params[i].access }) : p)) : ps, gpu: ok ? { k, prog: w, made: new Map() } : null, host: !ok };
      }
      return { ok: true, kernels, clc: cr, wgsl: { src, options }, gpuLog: w.log, log: '' };
    }
    // the CPU's compiler does not know everything that OpenCL C has (rotate, mul_hi, ...): a program that fails there and is complete here runs on the GPU only
    async function alone(src, options, log) {
      const fail = { ok: false, log, kernels: {} }; let w; try { w = W.compile(src, options); } catch (e) { return fail; } if (!w.ok || w.log || D.lost) { return fail; }
      const kernels = {}; for (const n of Object.keys(w.kernels)) { const k = w.kernels[n], d = { k, prog: w, made: new Map() }; if ((await pipeline(d, n, { wg: k.reqd || [64, 1, 1], over: false })).failed) { return fail; } kernels[n] = { params: k.params, gpu: d, host: false, only: true }; }
      return { ok: true, kernels, clc: null, wgsl: { src, options }, gpuLog: '', log: '' };
    }
    async function pipeline(d, name, v) {
      const key = JSON.stringify(v); let m = d.made.get(key); if (m) { return m; }
      m = (async () => {
        const r = d.prog.gen(name, v), S = GPUShaderStage.COMPUTE, most = D.L.maxStorageBuffersPerShaderStage; if (r.bindings.length > most) { throw new Error(r.bindings.length + ' buffers, this GPU takes ' + most); }
        const layout = g.createBindGroupLayout({ entries: [{ binding: 0, visibility: S, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: r.size } }].concat(r.bindings.map((b) => ({ binding: b.binding, visibility: S, buffer: { type: b.rw ? 'storage' : 'read-only-storage' } }))) });
        st.pipelines++; const module = g.createShaderModule({ code: r.wgsl });
        try { r.pipe = await g.createComputePipelineAsync({ layout: g.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: 'main' } }); } catch (e) { const i = module.getCompilationInfo ? await module.getCompilationInfo() : { messages: [] }, x = i.messages.find((y) => y.type === 'error'); throw new Error((x ? x.message + ' (WGSL: ' + (r.wgsl.split('\n')[x.lineNum - 1] || '').slice(0, 300) + ')' : e.message)); }
        r.layout = layout; return r;
      })().catch((e) => ({ failed: String(e && e.message || e) })); d.made.set(key, m); return m;
    }
    function shape(d, nd) {
      const gs = [nd.gs[0], nd.gs[1] || 1, nd.gs[2] || 1]; let wg, over = false;
      if (d.k.exact) { wg = nd.ls && nd.ls[0] ? [nd.ls[0], nd.ls[1] || 1, nd.ls[2] || 1] : d.k.reqd && gs.every((x, i) => x % d.k.reqd[i] === 0) ? d.k.reqd : nd.gs.length === 1 ? [divisor(gs[0], 64), 1, 1] : nd.gs.length === 2 ? [divisor(gs[0], 8), divisor(gs[1], 8), 1] : gs.map((x) => divisor(x, 4)); } else {
        wg = nd.gs.length === 1 || gs[1] * gs[2] === 1 ? [64, 1, 1] : gs[2] === 1 ? [8, 8, 1] : [4, 4, 4]; over = gs.some((x, i) => x % wg[i]);
      }
      return { gs, wg, over, groups: gs.map((x, i) => Math.ceil(x / wg[i])) };
    }
    const f4 = new Float32Array(1), u4 = new Uint32Array(f4.buffer), bits = (t, v) => { if (t === 'float') { f4[0] = v; return u4[0]; } return Number(v) >>> 0; };
    function uniforms(r, s, nd, scalars, subs) {
      const w = new Uint32Array(r.size / 4); w.set(s.gs, 0); w[3] = nd.gs.length; if (nd.off) { w.set(nd.off.slice(0, 3), 4); } w.set(s.groups, 8);
      r.words.forEach((x) => {
        if (x.kind === 'sub') { w[x.at] = subs[x.name]; return; } const v = scalars[x.name];
        if (x.t === 'struct') { new Uint8Array(w.buffer, x.at * 4, x.n * 4).set(Array.from(v).slice(0, x.n * 4)); } else if (x.t === 'long' || x.t === 'ulong') { const b = BigInt.asUintN(64, BigInt(v)); w[x.at] = Number(b & 0xffffffffn); w[x.at + 1] = Number(b >> 32n); } else if (Array.isArray(v)) { v.slice(0, x.n).forEach((y, i) => { w[x.at + i] = bits(x.t.replace(/\d$/, ''), y); }); } else { w[x.at] = bits(x.t, v); }
      });
      return w;
    }
    const refuse = (why) => { st.refused++; st.lastRefusal = why; return { host: true }; };
    return Object.assign({}, base, {
      subBuffers: true, stats: () => Object.assign({}, base.stats(), st),
      coerceScalar: (t, v) => clc.coerceScalar(t, v),
      target: (c) => base.target(c) + ':wgsl' + W.VERSION,
      serialize: (b) => ({ kind: 'gpu-wgsl', base: b.clc ? base.serialize({ clc: b.clc, kernels: {} }) : null, src: b.wgsl ? b.wgsl.src : null, options: b.wgsl ? b.wgsl.options : '' }),
      deserialize: (a) => { if (!a || a.kind !== 'gpu-wgsl' || a.src === null) { return null; } if (!a.base) { return alone(a.src, a.options, ''); } const f = (b) => (b && b.clc ? attach(a.src, a.options, b.clc) : null), b = base.deserialize(a.base); return b && typeof b.then === 'function' ? b.then(f) : f(b); },
      compileIL: (il, options, spec) => { const r = base.compileIL(il, options, spec); if (r.ok) { Object.keys(r.kernels).forEach((n) => { r.kernels[n] = Object.assign({}, r.kernels[n], { gpu: null, host: true, params: r.clc.kernels[n].params }); }); } return r; },
      compile: (src, options) => { const f = (cr) => (cr.ok ? attach(src, options, cr) : alone(src, options, cr.log)), cr = base.hostCompile(src, options); return cr && typeof cr.then === 'function' ? cr.then(f) : f(cr); },
      route: (def, info) => { if (def.only) { return 'dev'; } if (!def.gpu || D.lost || info.maxBytes > maxBuf || info.N > 0xffffffff) { return 'host'; } return info.devOnly || info.N * def.gpu.k.cost(info.scalars) >= smallOps ? 'dev' : 'host'; },
      alloc: (n) => D.alloc(n), upload: (h, u8) => D.upload(h, u8), download: (h) => D.download(h), free: (h) => D.free(h), finish: () => D.sync(), flush: () => D.flush(),
      launchHost: (program, name, ...a) => { if (!program.clc) { throw new Error(name + ' runs on the GPU only, and there: ' + (st.lastRefusal || 'not possible')); } return base.launchHost(program, name, ...a); },
      launch: async (program, name, binds, scalars, N, nd) => {
        const d = program.kernels[name].gpu, s = shape(d, nd), v = { wg: s.wg, over: s.over }, subs = {}, ps = d.k.params.filter((p) => p.kind === 'buf');
        d.k.params.forEach((p) => { if (p.kind === 'local') { (v.locals = v.locals || {})[p.name] = Number(scalars[p.name]); } });
        Object.keys(nd.subs || {}).forEach((n) => { if (nd.subs[n]) { subs[n] = nd.subs[n]; (v.subs = v.subs || []).push(n); } });
        // one buffer in two arguments, one of them written: WebGPU wants it bound once
        ps.forEach((p, i) => { const q = ps.slice(0, i).find((y) => binds[y.name] === binds[p.name]); if (q && ps.some((y) => binds[y.name] === binds[p.name] && y.access !== 'in')) { (v.alias = v.alias || {})[p.name] = (v.alias && v.alias[q.name]) || q.name; } });
        if (Object.values(subs).some((x) => x % 4)) { return refuse('a sub-buffer that does not begin at a multiple of 4'); }
        const r = await pipeline(d, name, v); if (r.failed) { return refuse(name + ': ' + r.failed); } if (D.lost) { return refuse('the GPU was lost'); }
        const key = r.bindings.map((b) => binds[b.param].id).join(); if (r.gkey !== key || r.bindings.some((b) => r.gbufs[b.param] !== binds[b.param].b)) { r.gbufs = {}; r.group = g.createBindGroup({ layout: r.layout, entries: [{ binding: 0, resource: { buffer: D.ring, size: r.size } }].concat(r.bindings.map((b) => ({ binding: b.binding, resource: { buffer: (r.gbufs[b.param] = D.buf(binds[b.param])) } }))) }); r.gkey = key; }
        const w = uniforms(r, s, nd, scalars, subs), per = d.k.cost(scalars) * s.wg[0] * s.wg[1] * s.wg[2], max = D.L.maxComputeWorkgroupsPerDimension;
        const go = (at, n) => { const c = per * n[0] * n[1] * n[2], i = n[2] > 1 ? 2 : n[1] > 1 ? 1 : 0, j = n.findIndex((x) => x > max), k = j >= 0 ? j : c > PART && n[i] > 1 ? i : -1; if (k >= 0) { const h = Math.ceil(n[k] / 2), a = n.slice(), b = n.slice(), t = at.slice(); a[k] = h; b[k] = n[k] - h; t[k] += h; go(at, a); go(t, b); return; } const u = w.slice(); u.set(at, 12); D.run(r.pipe, r.group, u, n, c); };
        go([0, 0, 0], s.groups); st.gpuLaunches++;
        return { written: ps.filter((p) => r.bindings.some((b) => b.written && (b.param === p.name || (v.alias || {})[p.name] === b.param))).map((p) => p.name) };
      }
    });
  }
  return { create };
});
