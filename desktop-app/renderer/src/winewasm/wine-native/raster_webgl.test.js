'use strict';
/* raster_webgl 的 GL 狀態快取與貼圖部分列上傳（mock GL，不需要顯示卡）：
 * 連續 submit 不重設沒變的狀態；clear/copy/blit/flush/present 交錯後狀態仍正確；
 * 貼圖只改幾列時只上傳那幾列，內容與整張上傳相同。 */
const assert = require('assert');
let nextId = 1; const consts = {};
function makeGL() {
  const calls = [], draws = [], textures = [];
  const st = { fbo: null, prog: null, vp: null, blend: false, bf: null, depth: false, df: null, dm: true,
    scissor: false, vao: null, ab: null, unit: 0, tex: {}, sampler: {}, uni: new Map() };
  const vaos = new Map(), obj = (kind) => ({ kind, id: nextId++ });
  const gl = { canvas: { width: 16, height: 16 }, _calls: calls, _draws: draws, _textures: textures };
  for (const n of ['MAX_TEXTURE_SIZE','IMPLEMENTATION_COLOR_READ_FORMAT','IMPLEMENTATION_COLOR_READ_TYPE','RGB','UNSIGNED_SHORT_5_6_5','ACTIVE_UNIFORMS','ARRAY_BUFFER','ELEMENT_ARRAY_BUFFER','BLEND','DEPTH_TEST','SCISSOR_TEST','FRAMEBUFFER','READ_FRAMEBUFFER','DRAW_FRAMEBUFFER','FRAMEBUFFER_COMPLETE','COLOR_ATTACHMENT0','DEPTH_ATTACHMENT','TEXTURE_2D','TEXTURE0','TEXTURE1','TEXTURE2','STREAM_DRAW','TRIANGLES','UNSIGNED_INT','RGBA','UNSIGNED_BYTE','RGB565','RGBA8','RGBA8UI','DEPTH_COMPONENT32F','R32F','R8UI','RED_INTEGER','RED','FLOAT','ONE','ZERO','SRC_COLOR','ONE_MINUS_SRC_COLOR','SRC_ALPHA','ONE_MINUS_SRC_ALPHA','DST_ALPHA','ONE_MINUS_DST_ALPHA','DST_COLOR','ONE_MINUS_DST_COLOR','LESS','LEQUAL','ALWAYS','NEAREST','LINEAR','CLAMP_TO_EDGE','TEXTURE_MIN_FILTER','TEXTURE_MAG_FILTER','TEXTURE_WRAP_S','TEXTURE_WRAP_T','UNPACK_ALIGNMENT','PACK_ALIGNMENT','UNPACK_ROW_LENGTH','DITHER','CULL_FACE','COLOR_BUFFER_BIT','DEPTH_BUFFER_BIT','NONE','RENDERBUFFER','VERTEX_SHADER','FRAGMENT_SHADER','COMPILE_STATUS','LINK_STATUS','RGBA_INTEGER'])
    gl[n] = consts[n] ?? (consts[n] = 0x1000 + Object.keys(consts).length);
  const rec = (n, a) => calls.push([n, ...(a || [])]);
  const snap = () => JSON.stringify({ fbo: st.fbo && st.fbo.id, prog: st.prog && st.prog.id, vp: st.vp, blend: st.blend,
    bf: st.bf, depth: st.depth, df: st.df, dm: st.dm, tex0: st.tex[0] && st.tex[0].id,
    sampler0: st.sampler[0] && st.sampler[0].id, vao: st.vao && st.vao.id, ab: st.ab && st.ab.id,
    eb: st.vao && vaos.get(st.vao).elem && vaos.get(st.vao).elem.id,
    uni: st.prog ? st.uni.get(st.prog) : null, scissor: st.scissor });
  Object.assign(gl, {
    getExtension: () => null,
    getParameter: (p) => p === gl.MAX_TEXTURE_SIZE ? 8192 : p === gl.IMPLEMENTATION_COLOR_READ_FORMAT ? gl.RGB
      : p === gl.IMPLEMENTATION_COLOR_READ_TYPE ? gl.UNSIGNED_SHORT_5_6_5 : 'mock',
    createProgram: () => obj('prog'), createShader: () => obj('shader'), shaderSource() {}, compileShader() {},
    getShaderParameter: () => true, attachShader() {}, linkProgram() {},
    getProgramParameter: (p, q) => q === gl.ACTIVE_UNIFORMS ? 14 : true,
    getActiveUniform: (p, i) => ({ name: ['uSize','uDim','uARef','uKind','uClampU','uClampV','uLinear','uUseTex','uAMode','uBlend','uATest','uAFunc','uOut','uTex'][i] }),
    getUniformLocation: (p, n) => ({ prog: p, name: n }),
    createSampler: () => obj('sampler'), samplerParameteri() {},
    createVertexArray: () => { const v = obj('vao'); vaos.set(v, { elem: null }); return v; },
    createBuffer: () => obj('buf'),
    bindVertexArray: (v) => { rec('bindVertexArray'); st.vao = v; },
    bindBuffer: (t, b) => { rec('bindBuffer'); if (t === gl.ARRAY_BUFFER) st.ab = b; else if (st.vao) vaos.get(st.vao).elem = b; },
    enableVertexAttribArray() {}, vertexAttribPointer() {},
    disable: (c) => { rec('disable'); if (c === gl.BLEND) st.blend = false; if (c === gl.DEPTH_TEST) st.depth = false; if (c === gl.SCISSOR_TEST) st.scissor = false; },
    enable: (c) => { rec('enable'); if (c === gl.BLEND) st.blend = true; if (c === gl.DEPTH_TEST) st.depth = true; if (c === gl.SCISSOR_TEST) st.scissor = true; },
    pixelStorei: () => rec('pixelStorei'),
    createTexture: () => { const x = obj('tex'); textures.push(x); return x; },
    bindTexture: (t, x) => { rec('bindTexture'); st.tex[st.unit] = x; },
    texStorage2D: (t, l, f, w, h) => { const x = st.tex[st.unit]; if (x) { x.w = w; x.h = h; x.data = new Uint8Array(w * h * 4); } },
    texParameteri() {},
    texSubImage2D: (t, l, x, y, w, h, f, ty, data, off) => { rec('texSubImage2D', [x, y, w, h]);
      const tx = st.tex[st.unit];
      if (tx && tx.data && data) for (let j = 0; j < h; j++) {
        const src = data.subarray((off || 0) + j * w * 4, (off || 0) + (j + 1) * w * 4);
        if (src.length === w * 4 && y + j < tx.h) tx.data.set(src, ((y + j) * tx.w + x) * 4);
      } },
    texImage2D() {}, createFramebuffer: () => obj('fbo'),
    bindFramebuffer: (t, f) => { rec('bindFramebuffer'); if (t === gl.FRAMEBUFFER) st.fbo = f; },
    framebufferTexture2D() {}, checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE, drawBuffers() {},
    createRenderbuffer: () => obj('rb'), bindRenderbuffer() {}, renderbufferStorage() {}, framebufferRenderbuffer() {},
    viewport: (...a) => { rec('viewport'); st.vp = a; },
    useProgram: (p) => { rec('useProgram'); st.prog = p; },
    uniform1i: (loc, v) => { rec('uniform1i'); if (loc) { if (!st.uni.has(loc.prog)) st.uni.set(loc.prog, {}); st.uni.get(loc.prog)[loc.name] = [v]; } },
    uniform2f: (loc, a, b) => { rec('uniform2f'); if (loc) { if (!st.uni.has(loc.prog)) st.uni.set(loc.prog, {}); st.uni.get(loc.prog)[loc.name] = [a, b]; } },
    uniform2i: (loc, a, b) => { rec('uniform2i'); if (loc) { if (!st.uni.has(loc.prog)) st.uni.set(loc.prog, {}); st.uni.get(loc.prog)[loc.name] = [a, b]; } },
    uniform4i: () => rec('uniform4i'),
    bindSampler: (u, s) => { rec('bindSampler'); st.sampler[u] = s; },
    blendFunc: (a, b) => { rec('blendFunc'); st.bf = [a, b]; },
    depthFunc: (f) => { rec('depthFunc'); st.df = f; },
    depthMask: (m) => { rec('depthMask'); st.dm = m; },
    bufferData: () => rec('bufferData'),
    drawElements: () => { rec('drawElements'); draws.push(snap()); },
    drawArrays: () => { rec('drawArrays'); draws.push(snap()); },
    isContextLost: () => false, getError: () => 0,
    activeTexture: (u) => { rec('activeTexture'); st.unit = u - gl.TEXTURE0; },
    clearColor() {}, clearDepth() {}, clear: () => rec('clear'), scissor() {},
    readPixels: (x, y, w, h, f, t, buf) => { rec('readPixels'); if (buf) buf.fill(0); },
    deleteTexture: () => rec('deleteTexture'), deleteFramebuffer() {}, deleteRenderbuffer() {},
    colorMask() {}, blitFramebuffer: () => rec('blitFramebuffer'), copyTexSubImage2D() {}, finish() {},
  });
  return gl;
}
const T5 = new Uint8Array(32); for (let i = 0; i < 32; i++) T5[i] = (i * 255 / 31) | 0;
const T6 = new Uint8Array(64); for (let i = 0; i < 64; i++) T6[i] = (i * 255 / 63) | 0;
const texel = (kind, u16, u32, i16) => { const v = u16[i16];
  return 0xFF000000 | (T5[v >> 11] << 16) | (T6[(v >> 5) & 63] << 8) | T5[v & 31]; };
const { createRenderer } = require('./raster_webgl.js');
function scenario(fast, useScan) {
  nextId = 1;
  const mem = new WebAssembly.Memory({ initial: 64, maximum: 64 }), buffer = mem.buffer, u8 = new Uint8Array(buffer);
  const FB = 0x10000, FB2 = 0x80000, Z = 0x100000, TEX1 = 0x300000, TEX2 = 0x310000, PARAM = 0x1000;
  for (let i = 0; i < 128 * 128; i++) { u8[TEX1 + i * 2] = i & 255; u8[TEX1 + i * 2 + 1] = (i >> 8) & 31;
    u8[TEX2 + i * 2] = (i * 3) & 255; u8[TEX2 + i * 2 + 1] = (i >> 7) & 31; }
  const scan = useScan ? require('./mem_scan.js').forMemory(mem) : null;
  const gl = makeGL();
  const r = createRenderer({ gl, mode: 'lazy', host: { texel, scan: () => scan }, fast });
  const p = new Int32Array(buffer, PARAM, 80);
  const d = { nt: 2, nv: 4, ti: new Uint32Array([0, 1, 2, 0, 2, 3]), tb: new Int32Array([0, 64, 0, 64, 0, 64, 0, 64]),
    vx: new Float32Array([0, 0, 0.5, 0, 0, 64, 0, 0.5, 1, 0, 64, 64, 0.5, 1, 1, 0, 64, 0.5, 0, 1]),
    vc: new Uint32Array([0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF]), vs: new Uint32Array(4) };
  const batch = (o) => { p.fill(0);
    p[0] = o.fb || FB; p[1] = 1600; p[2] = 16; p[3] = o.z === 0 ? 0 : Z; p[4] = o.zfn || 4; p[5] = o.zwr === 0 ? 0 : 1;
    p[6] = o.tex || 0; p[7] = 256; p[8] = o.tex ? 1 : 0; p[9] = 128; p[10] = 128;
    p[11] = 1; p[12] = 1; p[13] = o.linear || 0; p[14] = o.tex ? 1 : 0; p[16] = o.blend || 0;
    if (o.ver !== undefined) { p[72] = o.ver; p[73] = 0x56524554; }
    p[17] = o.atest || 0; p[18] = o.aref || 0; p[19] = 8; p[42] = 800; p[57] = 600;
    assert.strictEqual(r.draw(buffer, 0, PARAM, d, false), true); };
  for (let round = 0; round < 3; round++) {
    r.clearColor(buffer, 0, FB, 800, 600, 1600, 16, 0x1234, null);
    r.clearDepth(buffer, 0, Z, 800, 600, 1, null);
    batch({ tex: TEX1 }); batch({ tex: TEX2, linear: 1 }); batch({ tex: TEX1, blend: 1 });
    batch({ tex: TEX1, blend: 0x100 | (5 << 4) | 6 }); batch({}); batch({ tex: TEX2, atest: 1, aref: 77 });
    batch({ tex: TEX2, atest: 1, aref: 99 }); batch({ tex: TEX1, z: 0 }); batch({ tex: TEX1, zfn: 2, zwr: 0 });
    u8[TEX1 + 10 * 256] ^= 1; u8[TEX1 + 12 * 256 + 5] ^= 2;   // 只改第 10..12 列
    const before = gl._calls.length;
    batch({ tex: TEX1 });
    const ups = gl._calls.slice(before).filter((c) => c[0] === 'texSubImage2D');
    assert.deepStrictEqual(ups, [['texSubImage2D', 0, 10, 128, 3]], '只上傳改過的列');
    batch({ tex: TEX2 });
    r.copy(buffer, 0, FB, FB2, 800, 600, 1600, 16, 0, 0, 10, 10, 100, 50);
    batch({ tex: TEX1, fb: FB2 }); batch({ tex: TEX2 });
    r.blit(buffer, 0, { addr: FB, w: 800, h: 600, pitch: 1600 }, { addr: FB2, w: 800, h: 600, pitch: 1600 },
      16, [0, 0, 64, 64], [0, 0, 128, 128], -1);
    batch({ tex: TEX1 }); r.flush(buffer, 0);
    batch({ tex: TEX2 }); batch({ tex: TEX1 });
    r.presentSurface(buffer, 0, FB, 0);
    assert(r.stats.presents >= 1 && r.stats.presentMs >= 0 && r.stats.presentMaxMs >= 0 && r.stats.submitMs >= 0 && r.stats.submitMaxMs >= 0, 'v881 present/submit segment stats present=' + r.stats.presentMs + '/' + r.stats.presentMaxMs + ' submit=' + r.stats.submitMs + '/' + r.stats.submitMaxMs);
    batch({ tex: TEX1 }); r.discard(FB2, 1600 * 600); batch({ tex: TEX2 }); r.submit();
  }
  // 每批 submit 的狀態設定呼叫數：500 批交替貼圖時應遠低於逐批全設的約 19 次
  const c0 = gl._calls.length;
  for (let i = 0; i < 500; i++) batch({ tex: i % 2 ? TEX2 : TEX1 });
  r.submit();
  const perBatch = (gl._calls.length - c0) / 500;
  assert(perBatch < 8, '每批 GL 呼叫 ' + perBatch);
  assert(r.stats.stateSkips > 4000, '狀態快取有命中 ' + r.stats.stateSkips);
  // texver：同序號跳過整張比對（內容偷改也不重傳，序號是客體的承諾）；換序號才比對+上傳改列
  batch({ tex: TEX1, ver: 111 }); r.submit();
  u8[TEX1 + 20 * 256] ^= 4;
  let mark = gl._calls.length;
  batch({ tex: TEX1, ver: 111 }); r.submit();
  assert.strictEqual(gl._calls.slice(mark).filter((c) => c[0] === 'texSubImage2D').length, 0, '同 texver 不重傳');
  mark = gl._calls.length;
  batch({ tex: TEX1, ver: 112 }); r.submit();
  assert.deepStrictEqual(gl._calls.slice(mark).filter((c) => c[0] === 'texSubImage2D'),
    [['texSubImage2D', 0, 20, 128, 1]], '換 texver 只上傳改列');
  assert(r.stats.texHitFast > 0, 'texver hit 走單次 Map get 快路徑 ' + r.stats.texHitFast);
  return { draws: gl._draws, perBatch,
    tex: gl._textures.filter((x) => x.w === 128 && x.h === 128).map((x) => Buffer.from(x.data).toString('hex')) };
}
for (const fast of [{ spec: true, zpos: true, hwtex: true }, { spec: false, zpos: false, hwtex: false }])
  for (const useScan of [true, false]) {
    const a = scenario(fast, useScan);
    console.log('raster_webgl', JSON.stringify(fast), 'scan', useScan, 'draws', a.draws.length,
      '每批 GL 呼叫', a.perBatch.toFixed(2));
  }

// v868 blit 批次化：連續 blit 不逐顆 submit 沖 segment，一次 submit 依序執行、狀態快取
{
  nextId = 1;
  const mem = new WebAssembly.Memory({ initial: 128, maximum: 128 }), buffer = mem.buffer;
  const FB = 0x10000, FB2 = 0x110000, Z = 0x210000, TEX1 = 0x310000, PARAM = 0x1000;
  const gl = makeGL();
  const r = createRenderer({ gl, mode: 'lazy', host: { texel, scan: () => null }, fast: { spec: true, zpos: true, hwtex: true } });
  const p = new Int32Array(buffer, PARAM, 80);
  const d = { nt: 2, nv: 4, ti: new Uint32Array([0, 1, 2, 0, 2, 3]), tb: new Int32Array([0, 64, 0, 64, 0, 64, 0, 64]),
    vx: new Float32Array([0, 0, 0.5, 0, 0, 64, 0, 0.5, 1, 0, 64, 64, 0.5, 1, 1, 0, 64, 0.5, 0, 1]),
    vc: new Uint32Array([0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF]), vs: new Uint32Array(4) };
  const batch = () => { p.fill(0); p[0] = FB; p[1] = 1600; p[2] = 16; p[3] = Z; p[4] = 4; p[5] = 1;
    p[6] = TEX1; p[7] = 256; p[8] = 1; p[9] = 128; p[10] = 128; p[11] = 1; p[12] = 1; p[14] = 1;
    p[42] = 800; p[57] = 600; p[72] = 7; p[73] = 0x56524554;
    assert.strictEqual(r.draw(buffer, 0, PARAM, d, false), true); };
  const blit = (i) => assert.strictEqual(r.blit(buffer, 0,
    { addr: FB, w: 800, h: 600, pitch: 1600 }, { addr: FB2, w: 800, h: 600, pitch: 1600 }, 16,
    [0, 0, 64, 64], [i % 700, (i * 7) % 500, 64, 64], -1), true);
  batch(); blit(0); r.submit();   // 建表面/程式、上傳一次
  // 交錯 draw/blit/draw：順序不變，blit 後三角形不帶 scissor
  gl._draws.length = 0;
  batch(); blit(1); batch(); r.submit();
  assert.strictEqual(gl._draws.length, 3, 'draw/blit/draw 三次繪製');
  const snaps = gl._draws.map((x) => JSON.parse(x));
  assert.strictEqual(snaps[1].scissor, true, 'blit 帶 scissor');
  assert.strictEqual(snaps[2].scissor, false, 'blit 後三角形 scissor 已關');
  assert.notStrictEqual(snaps[1].prog, snaps[0].prog, '中間是 blit program');
  assert.strictEqual(snaps[2].prog, snaps[0].prog, '回到 draw program');
  // 100 顆連續 blit：只入列，一次 submit 全送，bufferData 不因 blit 增加
  const submits0 = r.stats.submits, calls0 = gl._calls.length;
  for (let i = 0; i < 100; i++) blit(i);
  assert.strictEqual(r.stats.submits, submits0, 'blit 入列不 submit');
  r.submit();
  assert.strictEqual(r.stats.submits, submits0 + 1, '100 顆 blit 一次 submit');
  const calls = gl._calls.slice(calls0);
  assert.strictEqual(calls.filter((c) => c[0] === 'drawArrays').length, 100, '100 顆 blit 全執行');
  assert.strictEqual(calls.filter((c) => c[0] === 'bufferData').length, 0, '純 blit 不上傳頂點緩衝');
  assert(calls.length / 100 < 4, '每顆 blit GL 呼叫 ' + (calls.length / 100));
  assert(r.stats.blitStateSkips > 0, 'blit 狀態快取有命中');
  assert(r.stats.blitPairHits >= 99, 'blit 表面對快取有命中 ' + r.stats.blitPairHits);
  r.discard(FB2, 1600 * 600); blit(3); r.submit();   // 目的表面被丟棄後 pair 快取失效、重建不拿舊表面
  blit(4); r.submit();
  assert(r.stats.blitPairHits >= 100, 'discard 後 pair 快取重建 ' + r.stats.blitPairHits);
  assert(r.stats.drawBundleHits > 0, 'draw 目標 bundle 快取有命中 ' + r.stats.drawBundleHits);
  r.discard(FB, 1600 * 600); batch(); r.submit();   // bundle 表面被丟棄後失效、重建不拿舊表面
  batch(); r.submit();
  assert(r.stats.drawBundleHits > 0, 'discard 後 bundle 重建');
  assert(r.stats.progCacheHits > 0, 'draw program 輸入快取有命中 ' + r.stats.progCacheHits);
  // submitSeg 快路徑：同狀態兩段被 blit 隔開合併不了、submit 時狀態全同直接畫
  batch(); blit(5); batch(); r.submit();
  batch(); r.submit();
  assert(r.stats.segFast > 0, 'submitSeg 快路徑有命中 ' + r.stats.segFast);
  console.log('raster_webgl blit batch OK 每顆 GL 呼叫', (calls.length / 100).toFixed(2));
}

// v872 command/ring：參數 view 快取＋scratch 物件、ring Uint32 view 讀種類
{
  nextId = 1;
  const mem = new WebAssembly.Memory({ initial: 128, maximum: 128 }), buffer = mem.buffer;
  const I = new Int32Array(buffer), U = new Uint32Array(buffer), F = new Float32Array(buffer), W = new Uint16Array(buffer);
  const FB = 0x10000, FB2 = 0x110000, Z = 0x210000, TEX1 = 0x310000, VA = 0x2000, IA = 0x3000, RING = 0x4000;
  for (let i = 0; i < 16; i++) { const v = VA / 4 + i * 8;
    F[v] = (i % 4) * 100; F[v + 1] = ((i / 4) | 0) * 100; F[v + 2] = 0.5; F[v + 3] = 1;
    U[v + 4] = 0xFFFFFFFF; F[v + 6] = (i % 4) / 4; F[v + 7] = ((i / 4) | 0) / 4; }
  for (let i = 0; i < 24; i++) W[IA / 2 + i] = i % 16;
  const gl = makeGL();
  globalThis.OffscreenCanvas = class { getContext() { return gl; } };
  globalThis.__wineRasterGl = 'lazy';
  delete require.cache[require.resolve('./raster_host.js')];
  const host = require('./raster_host.js');
  const cpu = { dv: new DataView(buffer), S: new Int32Array(8), memory: mem, opt: null,
    onInt: () => { throw new Error('不該落到原 onInt'); }, runSlice: () => 0 };
  I[0x00f011a8 / 4] = 0x434e5953;   // SYNC_MAGIC：lazy 模式不逐批讀回
  host.attach(cpu); cpu.runSlice(0, 0);   // flag() 依 SYNC_MAGIC 關 strict
  const knock = (op, ptr) => { cpu.S[0] = op; cpu.S[3] = ptr; cpu.onInt(0xfa, cpu); return cpu.S[0]; };
  // ring：clear 畫面 + batch + blit + clear 深度，一次敲門依序執行
  const entry = (i, kind, words) => { const e = RING + 16 + i * 320; I[e / 4] = kind;
    words.forEach((x, k) => { I[e / 4 + 1 + k] = x; }); };
  entry(0, 3, [1, FB, 800, 600, 1600, 16, 0x1234, 0, 0, 800, 600]);            // clearColor
  const batchWords = new Array(77).fill(0);
  batchWords[0] = FB; batchWords[1] = 1600; batchWords[2] = 16; batchWords[3] = Z; batchWords[4] = 4; batchWords[5] = 1;
  batchWords[6] = TEX1; batchWords[7] = 256; batchWords[8] = 1; batchWords[9] = 128; batchWords[10] = 128;
  batchWords[11] = 1; batchWords[12] = 1; batchWords[14] = 1; batchWords[42] = 800; batchWords[57] = 600;
  batchWords[72] = 7; batchWords[73] = 0x56524554;
  [VA, 32, 16, IA, 24, 4, 16, 24, -1, 1, 1, 600].forEach((x, k) => batchWords[46 + k] = x);
  entry(1, 1, batchWords);                                                    // batch
  entry(2, 2, [FB, 800, 600, 1600, FB2, 800, 600, 1600, 16, 0, 0, 64, 64, 10, 10, 64, 64, -1]);   // blit
  entry(3, 3, [2, Z, 800, 600, 0, 0, 0x3F800000, 0, 0, 800, 600]);            // clearDepth 1.0
  I[RING / 4] = 4;
  const total = knock(host.RING_MAGIC, RING);
  assert.strictEqual(host.stats.ringEntries, 4, 'ring 四顆全讀到');
  assert(total >= 3, 'ring clear/batch/blit/clear 都有做，total=' + total);
  assert(host.stats.cmdFast >= 3, 'command 走 view 快取快路徑 ' + host.stats.cmdFast);
  // 直接敲 blit/clear 指令（scratch 物件重用，連敲兩次結果一致）
  const P = 0x8000;
  [FB, 800, 600, 1600, FB2, 800, 600, 1600, 16, 0, 0, 32, 32, 20, 20, 32, 32, -1]
    .forEach((x, k) => I[P / 4 + k] = x);
  assert.strictEqual(knock(0x58415253, P), 1, 'BLIT_MAGIC 第一次');
  assert.strictEqual(knock(0x58415253, P), 1, 'BLIT_MAGIC 第二次（scratch 重用）');
  [1, FB2, 800, 600, 1600, 16, 0x5678, 0, 0, 100, 100].forEach((x, k) => I[P / 4 + k] = x);
  assert.strictEqual(knock(0x43415253, P), 1, 'CLEAR_MAGIC');
  delete globalThis.OffscreenCanvas; delete globalThis.__wineRasterGl;
  console.log('raster command/ring OK cmdFast', host.stats.cmdFast);
}

console.log('raster_webgl OK');
