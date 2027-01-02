// OpenCL for the QEMU guests: the side that computes. The guest's library (tools/qemu/gpu/fa_opencl.c) sends its calls over TCP to
// ai_chat_qemu_mount_worker.js, which passes them on here; they are done by the page's OpenCL (ai_chat_gpu_cl_*.js: WebGPU or WebGL2 through
// KIR, or the CPU). A worker of its own, so that a long kernel stops neither the page nor the emulator.
//   FaQemuGpu.session(host, answer)   one program of the guest: .frame(operation, bytes)  .close()      host: FaClHostOps
// The frames are described in fa_opencl.c.
(function (root) {
  'use strict';
  var OPS = ['', 'hello', 'ctx', 'queue', 'buf', 'sub', 'write', 'read', 'copy', 'fill', 'src', 'bin', 'il', 'build', 'getbin', 'kernel', 'run', 'sync', 'release', 'img', 'imgread', 'imgwrite', 'imgcopy', 'img2buf', 'buf2img', 'imgfill', 'readrect', 'writerect', 'copyrect', 'nop'];
  var ANSWER = 1, TIMES = 2, GONE = -5, enc = new TextEncoder(), dec = new TextDecoder();
  var ORDER = ['R', 'A', 'RG', 'RA', 'RGB', 'RGBA', 'BGRA', 'ARGB', 'INTENSITY', 'LUMINANCE', 'Rx', 'RGx', 'RGBx'];
  var CHANNEL = ['SNORM_INT8', 'SNORM_INT16', 'UNORM_INT8', 'UNORM_INT16', 'UNORM_SHORT_565', 'UNORM_SHORT_555', 'UNORM_INT_101010', 'SIGNED_INT8', 'SIGNED_INT16', 'SIGNED_INT32', 'UNSIGNED_INT8', 'UNSIGNED_INT16', 'UNSIGNED_INT32', 'HALF_FLOAT', 'FLOAT'];
  var IMAGE = { 0x10f1: 'image2d', 0x10f2: 'image3d', 0x10f3: 'image2d_array', 0x10f4: 'image1d', 0x10f5: 'image1d_array', 0x10f6: 'image1d_buffer' };
  function now() { return performance.now(); }

  function Reader(b) { this.b = b; this.v = new DataView(b.buffer, b.byteOffset, b.byteLength); this.at = 0; }
  Reader.prototype = {
    u32: function () { this.at += 4; return this.v.getUint32(this.at - 4, true); },
    u64: function () { this.at += 8; return Number(this.v.getBigUint64(this.at - 8, true)); },
    v3: function () { return [this.u64(), this.u64(), this.u64()]; },
    bytes: function (n) { this.at += n; return this.b.subarray(this.at - n, this.at); },
    str: function () { return dec.decode(this.bytes(this.u32()).slice()); },
    rest: function () { return this.b.subarray(this.at); }
  };
  function Writer() { this.parts = []; this.n = 0; }
  Writer.prototype = {
    add: function (b) { this.parts.push(b); this.n += b.length; return this; },
    u32: function (v) { var b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return this.add(b); },
    u64: function (v) { var b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(Math.max(0, Math.round(v))), true); return this.add(b); },
    str: function (s) { var b = enc.encode(String(s == null ? '' : s)); return this.u32(b.length).add(b); },
    bytes: function () { var o = new Uint8Array(this.n), at = 0; this.parts.forEach(function (p) { o.set(p, at); at += p.length; }); return o; }
  };

  // the bytes of a kernel argument as the numbers the page's OpenCL wants
  var GET = { char: ['getInt8', 1], uchar: ['getUint8', 1], short: ['getInt16', 2], ushort: ['getUint16', 2], int: ['getInt32', 4], i32: ['getInt32', 4], uint: ['getUint32', 4], float: ['getFloat32', 4], f32: ['getFloat32', 4], long: ['getBigInt64', 8], ulong: ['getBigUint64', 8], double: ['getFloat64', 8] };
  function scalar(type, b) {
    var m = /^([a-z]+(?:32)?)(2|3|4|8|16)?$/.exec(type), g = m && GET[m[1]] || GET[type], v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = [], i;
    if (!g) { return Array.from(b); }          // a struct
    if (GET[type] || !m[2]) { return Number(v[GET[type] ? GET[type][0] : g[0]](0, true)); }
    for (i = 0; i < +m[2]; i++) { out.push(Number(v[g[0]](i * g[1], true))); }
    return out;
  }

  function session(host, answer, about) {
    var objs = new Map(), devs = new Map(), params = new Map(), queues = new Map(), notes = [], raw = new Set(), line = Promise.resolve(), closed = false;
    function err(name, code, msg) { var e = new Error(msg || name); e.code = code; return e; }
    function h(id) { var x = objs.get(id); if (x === undefined) { x = devs.get(id); } if (x === undefined) { throw err('', -30, 'an object that does not exist (any more)'); } return x; }
    async function call(op, args, data) {
      var r = host.callSync(op, args, data); if (r && typeof r.then === 'function') { r = await r; }
      if (r.result && r.result.error) { var e = r.result.error; throw err(e.name, e.code, e.name + ': ' + e.msg); }
      return r.data !== undefined ? r.data : r.result;
    }
    function rows(r) { var o = []; for (var z = 0; z < r.reg[2]; z++) { for (var y = 0; y < r.reg[1]; y++) { o.push(z * r.slice + y * r.row); } } return o; }
    function span(r) { return (r.reg[2] - 1) * r.slice + (r.reg[1] - 1) * r.row + r.reg[0]; }
    async function readRect(q, m, r) { var all = await call('buf_read', { queue: q, mem: m, offset: r.at, size: span(r) }), n = r.reg[0], o = new Uint8Array(n * r.reg[1] * r.reg[2]); rows(r).forEach(function (at, i) { o.set(all.subarray(at, at + n), i * n); }); return o; }
    async function writeRect(q, m, r, b) { var whole = r.row === r.reg[0] && r.slice === r.row * r.reg[1], n = r.reg[0], all = whole ? b : await call('buf_read', { queue: q, mem: m, offset: r.at, size: span(r) }); if (!whole) { rows(r).forEach(function (at, i) { all.set(b.subarray(i * n, i * n + n), at); }); } await call('buf_write', { queue: q, mem: m, offset: r.at }, all); }
    async function finishAll() { for (var q of queues.values()) { await call('finish', { queue: q }); } }
    async function create(id, op, args, data) { objs.set(id, (await call(op, args, data)).h); }

    var OP = {
      hello: async function (r, w) {
        if (r.u32() !== 1) { throw err('', -30, 'the library and the page are of different versions'); }
        var ps = (await call('platforms', {})).platforms, n = 1;
        w.u32(ps.length);
        for (var p of ps) {
          var gpu = /^fa-gpu/.test(p.name);
          w.str(gpu ? 'Floating Assistant GPU' : 'Floating Assistant CPU').str(p.vendor).str('OpenCL 1.2 FA-ICD').str('FULL_PROFILE').str('cl_khr_icd');
          var ds = (await call('devices', { platform: p.h, type: 'ALL' })).devices; w.u32(ds.length);
          for (var d of ds) {
            var id = 0x80000000 + n++, s = d.max_work_item_sizes; devs.set(id, d.h);
            w.u32(id).str(gpu ? about.gpu || d.name : about.cpu || d.name).str(d.vendor).str('OpenCL 1.2 FA-ICD').str(d.driver_version).str(d.extensions + (d.extensions ? ' ' : '') + 'cl_khr_byte_addressable_store').str(d.il_version);
            var v = [d.type === 'GPU' ? 4 : 2, d.max_work_group_size, d.global_mem_size, gpu && about.maxBuffer ? Math.min(about.maxBuffer, 1 << 30) : d.max_mem_alloc_size, d.max_compute_units, s[2] > 1 ? 3 : s[1] > 1 ? 2 : 1, d.local_mem_size, d.max_constant_buffer_size, d.image_support ? 1 : 0,
              d.image2d_max_width, d.image2d_max_height, d.image3d_max_width, d.image3d_max_height, d.image3d_max_depth, d.image_max_buffer_size, d.image_max_array_size, /fp64/.test(d.extensions) ? 1 : 0];
            w.u32(v.length); v.forEach(function (x) { w.u64(x); });
          }
        }
      },
      ctx: async function (r) { var id = r.u32(), d = []; for (var n = r.u32(); n; n--) { d.push(h(r.u32())); } await create(id, 'ctx_create', { devices: d }); },
      queue: async function (r) { var id = r.u32(); await create(id, 'queue_create', { ctx: h(r.u32()), device: h(r.u32()), profiling: false }); r.u32(); queues.set(id, h(id)); },
      buf: async function (r) { var id = r.u32(), c = h(r.u32()), f = r.u64(), n = r.u64(), d = r.rest(); await create(id, 'buf_create', { ctx: c, flags: f, size: n }, d.length ? d : null); },
      sub: async function (r) { var id = r.u32(), m = h(r.u32()), f = r.u64(), at = r.u64(); await create(id, 'buf_sub', { mem: m, flags: f, origin: at, size: r.u64() }); },
      write: async function (r) { await call('buf_write', { queue: h(r.u32()), mem: h(r.u32()), offset: r.u64() }, r.rest()); },
      read: async function (r) { return call('buf_read', { queue: h(r.u32()), mem: h(r.u32()), offset: r.u64(), size: r.u64() }); },
      copy: async function (r) { await call('buf_copy', { queue: h(r.u32()), src: h(r.u32()), dst: h(r.u32()), src_offset: r.u64(), dst_offset: r.u64(), size: r.u64() }); },
      fill: async function (r) { await call('buf_fill', { queue: h(r.u32()), mem: h(r.u32()), offset: r.u64(), size: r.u64() }, r.rest()); },
      readrect: async function (r) { var q = h(r.u32()), m = h(r.u32()); return readRect(q, m, { at: r.u64(), reg: r.v3(), row: r.u64(), slice: r.u64() }); },
      writerect: async function (r) { var q = h(r.u32()), m = h(r.u32()); await writeRect(q, m, { at: r.u64(), reg: r.v3(), row: r.u64(), slice: r.u64() }, r.rest()); },
      copyrect: async function (r) { var q = h(r.u32()), s = h(r.u32()), d = h(r.u32()), a = r.u64(), b = r.u64(), g = r.v3(), x = { at: a, reg: g, row: r.u64(), slice: r.u64() }; await writeRect(q, d, { at: b, reg: g, row: r.u64(), slice: r.u64() }, await readRect(q, s, x)); },
      bin: async function (r) { var id = r.u32(), c = h(r.u32()); await create(id, 'prog_create_binary', { ctx: c }, r.rest()).catch(function () { /* the sync that follows tells it */ }); },
      il: async function (r) { var id = r.u32(), c = h(r.u32()); await create(id, 'prog_create_il', { ctx: c }, r.rest()); },
      build: async function (r, w) {
        var id = r.u32(), c = h(r.u32()), src = r.u32(), opts = r.str(), b;
        if (src) { if (objs.has(id)) { await call('release', { h: objs.get(id) }); } await create(id, 'prog_create', { ctx: c, src: dec.decode(r.rest().slice()) }); }
        b = await call('prog_build', { prog: h(id), options: opts }).catch(function (e) { return { ok: false, log: e.message, code: e.code }; });
        w.str(b.log);
        if (b.ok === false) { w.u32(0); throw err('', b.code && b.code !== -5 ? b.code : -11, 'the program could not be built'); }
        w.u32(b.kernels.length);
        for (var name of b.kernels) {
          var k = await call('kernel_create', { prog: h(id), name: name }); await call('release', { h: k.h });
          w.str(name).u32(k.args.length);
          k.args.forEach(function (a) { w.str(a.name).str(a.type).u32((a.kind || 's').charCodeAt(0)).u32({ in: 114, read: 114, out: 119, write: 119 }[a.access] || 120).u32(a.size || 0); });
        }
      },
      getbin: async function (r) { return (await call('prog_binary', { prog: h(r.u32()) })).slice(); },
      kernel: async function (r) { var id = r.u32(), p = h(r.u32()), k = await call('kernel_create', { prog: p, name: r.str() }); objs.set(id, k.h); params.set(id, k.args); },
      run: async function (r, w, timed) {
        var q = h(r.u32()), id = r.u32(), k = h(id), dim = r.u32(), off = r.v3().slice(0, dim), g = r.v3().slice(0, dim), has = r.u32(), l = r.v3().slice(0, dim), ps = params.get(id), n = r.u32();
        for (var i = 0; i < n; i++) {
          var kind = r.u32(), v = r.u32();
          await call('kernel_set_arg', kind === 0 ? { kernel: k, index: i, mem: h(v) } : kind === 1 ? { kernel: k, index: i, local: v } : { kernel: k, index: i, scalar: scalar(ps[i].type, r.bytes(v)) });
        }
        await call('nd_range', { queue: q, kernel: k, global: g, local: has ? l : null, offset: off.some(Boolean) ? off : null });
        if (timed) { await call('finish', { queue: q }); }
      },
      sync: async function (r) { var id = r.at < r.b.length ? r.u32() : 0; if (id && !objs.has(id)) { throw err('', -42, 'not a binary of this OpenCL'); } await finishAll(); },
      release: async function (r) { var id = r.u32(); if (objs.has(id)) { var x = objs.get(id); objs.delete(id); params.delete(id); queues.delete(id); await call('release', { h: x }); } },
      img: async function (r) {
        var id = r.u32(), c = h(r.u32()), f = r.u64(), t = r.u32(), o = r.u32(), ch = r.u32(), s = r.v3(), b = r.u32(), d = r.rest();
        await create(id, 'img_create', { ctx: c, flags: f, type: IMAGE[t], order: ORDER[o - 0x10b0], chType: CHANNEL[ch - 0x10d0], w: s[0], h: s[1], d: s[2], buffer: b ? h(b) : undefined }, d.length ? d : null);
      },
      imgread: async function (r) { return call('img_read', { queue: h(r.u32()), mem: h(r.u32()), origin: r.v3(), region: r.v3() }); },
      imgwrite: async function (r) { await call('img_write', { queue: h(r.u32()), mem: h(r.u32()), origin: r.v3(), region: r.v3() }, r.rest()); },
      imgcopy: async function (r) { await call('img_copy', { queue: h(r.u32()), src: h(r.u32()), dst: h(r.u32()), src_origin: r.v3(), dst_origin: r.v3(), region: r.v3() }); },
      img2buf: async function (r) { await call('img_to_buf', { queue: h(r.u32()), img: h(r.u32()), buf: h(r.u32()), origin: r.v3(), region: r.v3(), offset: r.u64() }); },
      buf2img: async function (r) { await call('buf_to_img', { queue: h(r.u32()), img: h(r.u32()), buf: h(r.u32()), origin: r.v3(), region: r.v3(), offset: r.u64() }); },
      imgfill: async function (r) {
        var a = { queue: h(r.u32()), mem: h(r.u32()), origin: r.v3(), region: r.v3() }, t = CHANNEL[r.u32() - 0x10d0], b = r.rest().slice(), v = new DataView(b.buffer);
        a.kind = /^SIGNED/.test(t) ? 'i' : /^UNSIGNED/.test(t) ? 'ui' : 'f'; a.color = [0, 4, 8, 12].map(function (i) { return a.kind === 'f' ? v.getFloat32(i, true) : a.kind === 'i' ? v.getInt32(i, true) : v.getUint32(i, true); });
        await call('img_fill', a);
      },
      nop: async function () { /* a marker: it is done when its turn has come */ }
    };

    // what the page's own Python back end (_cl.py) sends, for the CUDA layer's way without a GPU: an operation of FaClHostOps as it is
    OP.json = async function (r, w) { var q = JSON.parse(r.str()), d = r.rest(), x = await host.call(q.op, q.args, d.length ? d.slice() : null), a = x.result || {}; w.str(JSON.stringify(a)); if (a.h) { raw.add(a.h); } if (a.event && a.event.h) { raw.add(a.event.h); } return x.data ? x.data.slice() : null; };
    async function one(op, b, came) {
      var r = new Reader(b), seq = r.u32(), flags = r.u32(), w = new Writer(), data = null, e = null, from = now(), f = op === 200 ? OP.json : OP[OPS[op]];
      if (closed) { return; }
      try { if (!f) { throw err('', -59, 'unknown operation ' + op); } data = await f(r, w, flags & TIMES) || null; } catch (x) { e = { code: x.code || GONE, msg: String(x.message || x) }; }
      if (e && e.code === -2) { e.code = GONE; }
      if (!(flags & ANSWER)) { if (e || flags & TIMES) { notes.push([seq, e, came, from, now()]); } return; }
      if (flags & TIMES) { notes.push([seq, null, came, from, now()]); }
      var o = new Writer(); o.u32(e ? e.code : 0).str(e ? e.msg : '').u32(notes.length);
      notes.forEach(function (n) { o.u32(n[0]).u32(n[1] ? n[1].code : 0).u64(n[2] * 1e6).u64(n[2] * 1e6).u64(n[3] * 1e6).u64(n[4] * 1e6).str(n[1] ? n[1].msg : ''); });
      notes = []; o.add(w.bytes());
      var head = o.bytes(), pre = new Writer().u32(4 + head.length + (data ? data.length : 0)).u32(seq).u32(head.length).add(head).bytes();
      if (!closed) { answer(data && data.length ? [pre, data] : [pre]); }
    }
    var cuda = null;          // compiled CUDA programs (operations from 210): ai_chat_gpu_cuda_host.js
    return {
      frame: function (op, b) { if (op >= 210) { cuda = cuda || about.cudaHost().session(answer); return cuda.frame(op, b); } var came = now(); line = line.then(function () { return one(op, b, came); }); return line; },
      close: function () { closed = true; if (cuda) { cuda.close(); } line = line.then(async function () { for (var x of Array.from(objs.values()).concat(Array.from(raw))) { try { await call('release', { h: x }); } catch (e) { /* gone with it */ } } objs.clear(); params.clear(); queues.clear(); }); return line; }
    };
  }

  // ---- the worker
  // [file, global], in the order in which they need each other
  var SCRIPTS = [['kir', 'FaKir'], ['kir_gen', 'FaKirGen'], ['kir_webgl2', 'FaKirWebGL2'], ['kir_webgpu', 'FaKirWebGPU'], ['kir_host_hooks', 'FaKirHostHooks'], ['cl_front', 'FaClFront'], ['spv_tables', 'FaSpvTables'], ['clc_js', 'FaClc'], ['clc_spv', 'FaClc2Spv'],
    ['spv_js', 'FaSpv'], ['spv_wasm', 'FaSpvWasm'], ['spv_kir', 'FaSpvKir'], ['cl_cache', 'FaClCache'], ['cl_icd', 'FaClIcd'], ['clc_wgsl', 'FaClcWgsl'], ['wgsl_drv', 'FaWgslDriver'], ['cl_host_ops', 'FaClHostOps'], ['cl_host_page', 'FaClHostPage'],
    ['ptx_tex', 'FaPtxTex'], ['ptx', 'FaPtx'], ['ptx_ops', 'FaPtxOps'], ['ptx_wasm', 'FaPtxWasm'], ['ptx_wgsl', 'FaPtxWgsl'], ['cuda_gpu', 'FaCudaGpu'], ['zstd', 'FaZstd'], ['cuda_host', 'FaCudaHost']];
  // the GPU with the limits it really has: without asking, a buffer may have no more than 128 MiB
  function roomy(nav, about) {
    if (!nav || !nav.gpu) { return nav; }
    return { gpu: { requestAdapter: async function () {
      var a = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' }) || await nav.gpu.requestAdapter(); if (!a) { return null; }
      var i = a.info || {}, L = a.limits; about.gpu = (i.description || [i.vendor, i.architecture].filter(Boolean).join(' ') || 'GPU') + ' (WebGPU)'; about.maxBuffer = Math.min(L.maxStorageBufferBindingSize, L.maxBufferSize); about.adapter = i;
      return { limits: L, info: i, features: a.features, requestDevice: async function () {
        var want = {}; ['maxStorageBufferBindingSize', 'maxBufferSize', 'maxStorageBuffersPerShaderStage', 'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup', 'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY'].forEach(function (k) { if (L[k]) { want[k] = L[k]; } });
        var d; try { d = await a.requestDevice({ requiredLimits: want }); } catch (e) { d = await (await nav.gpu.requestAdapter()).requestDevice(); about.maxBuffer = 1 << 27; }
        d.lost.then(function (x) { if (x.reason !== 'destroyed') { about.lost = x.message || 'the GPU was reset'; if (about.onlost) { about.onlost(about.lost); } } });
        return d;
      } };
    } } };
  }
  async function createHost(o) {
    var about = { cpu: 'WebAssembly (CPU)' }, M = {};
    SCRIPTS.forEach(function (s) { M[s[1]] = o.mods ? o.mods[s[1]] : root[s[1]]; });
    var H = await M.FaClHostPage.create({ mods: M, nav: roomy(o.nav, about), makeCanvas: o.makeCanvas, jspi: true, force: o.force });      // jspi: reading back need not be synchronous here
    var cuda = null; about.cudaHost = function () { if (!cuda) { var C = M.FaClCache, st = o.cudaStorage || null; try { if (!st && typeof indexedDB !== 'undefined' && indexedDB) { st = C.idbAdapter(indexedDB, 'fa-cuda-cache'); } } catch (e) { st = null; } cuda = M.FaCudaHost.create({ storage: st, Reader: Reader, Writer: Writer, gpu: H.hooks && H.hooks.gpuDevice, always: o.force === 'webgpu', name: H.hooks && H.hooks.gpuDevice ? about.gpu : '' }); } return cuda; };
    if (H.backend === 'webgl2') { about.gpu = 'WebGL2'; }
    return { host: M.FaClHostOps.create(H.loader), about: about, describe: H.describe(), backend: H.backend, stats: H.stats };
  }
  root.FaQemuGpu = { session: session, createHost: createHost, SCRIPTS: SCRIPTS };
  if (typeof module === 'object' && module.exports) { module.exports = root.FaQemuGpu; }

  if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    root.document = { documentElement: { lang: 'en' } };          // what the guest's programs see is in English
    var made = null, all = new Map(), port = null, conf = {};
    var host = function () {
      return made || (made = (async function () {
        importScripts.apply(null, SCRIPTS.filter(function (s) { return !root[s[1]]; }).map(function (s) { return conf.base + 'ai_chat_gpu_' + s[0] + '.js' + conf.version; }));
        var x = await createHost({ nav: navigator, force: conf.force, makeCanvas: function () { return new OffscreenCanvas(1, 1); } });
        x.about.onlost = function (why) { made = null; all.forEach(function (c, id) { port.postMessage({ close: id }); }); postMessage({ lost: why }); };      // the programs get an error; the next one gets a new device
        postMessage({ ready: x.describe, backend: x.backend, gpu: x.about.gpu || '', adapter: x.about.adapter ? { vendor: x.about.adapter.vendor, architecture: x.about.adapter.architecture } : null });
        return x;
      })().catch(function (e) { made = null; postMessage({ failed: String(e && e.message || e) }); throw e; }));
    };
    // {c, op, b}: a frame of connection c; {c, gone}: it ended. Back: {c, parts}, {close: c}
    var message = function (ev) {
      var m = ev.data, s = all.get(m.c);
      if (m.gone) { all.delete(m.c); if (s) { s.then(function (x) { x.close(); }, function () {}); } return; }
      if (!s) { s = host().then(function (x) { return session(x.host, function (parts) { port.postMessage({ c: m.c, parts: parts }, parts.map(function (p) { return p.buffer; }).filter(function (b, i, a) { return b instanceof ArrayBuffer && a.indexOf(b) === i; })); }, x.about); }); all.set(m.c, s); s.catch(function () { port.postMessage({ close: m.c }); all.delete(m.c); }); }
      s.then(function (x) { x.frame(m.op, m.b); }, function () {});
    };
    root.onmessage = function (ev) {
      var m = ev.data;
      if (m.port) { port = m.port; conf = m; port.onmessage = message; } else if (m.stats) { (made || Promise.resolve(null)).then(function (x) { postMessage({ stats: x && x.stats(), sessions: all.size }); }); }
    };
  }
})(typeof self !== 'undefined' ? self : globalThis);
