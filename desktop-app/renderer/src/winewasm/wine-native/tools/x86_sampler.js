// x86 區塊取樣器（量測用，不改行為）：在 vm 沙箱裡跑打包後的 Worker（與網頁版同一份），量測：
//   1. CPU 時間與宿主時間：runSlice 內（客體在跑）與外（輪詢、等待、事件迴圈）分開計。
//   2. 直譯指令數（cpu.stats.interp，精確）與每秒指令數（＝ interp／runSlice 內時間）。
//   3. 逐進入點（eip）的派送次數與時間，區分 JIT（編譯區塊）與直譯；附模組＋偏移，依時間排序。
//   4. 宿主長間隔（超過 GAP_MS 沒有派送）依起點 eip＋eax 歸類（eax＝系統呼叫號，int 0x2e 時）。
//   5. JIT 逃脫（escape）統計與編譯次數（cpu.stats、cpu.escInfo）。
//
// 掛鉤：x86_subset.js 建構子會呼叫全域 __wineX86Probe（有才呼叫），把新 CPU 交給我們。
//   輕量模式（SAMPLER_LITE=1）：只包 cpu.runSlice（每切片一次，額外成本很小），做 1、2、5。
//   完整模式（預設）：另包 cpu.blocks.get（每次派送一次），做 3、4；成本較高，時間會被放大。
// 時間歸屬（完整模式）：兩次派送之間的時間算在前一個進入點上；超過 GAP_MS 的間隔算成宿主長間隔。
//
// 用法：node tools/x86_sampler.js <worker.js 打包檔> <assets 目錄（含 wine/）> <exe> <秒數> <輸出 json>
//   worker.js 須由目前的原始碼建出：node tools/build_web_runtime.js <輸出檔>
//   固定情境：/work50 下 50 個檔案，notepad 的 Alt、F、A 開另存新檔（與 Save As 慢速重現相同）。
//   環境變數：SAMPLER_LITE=1 輕量模式；SAMPLER_JIT=1 假設開啟翻譯器（與 linux_abi.js 的設定相同；
//   Wine 執行期目前沒有開 JIT，這個開關只用來量「開了會怎樣」）；SAMPLER_FULL=<檔> 另存完整進入點表。
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { loadWineAssets } = require('../web/assets_loader.js');
const { ldrModules } = require('../guest_debug.js');

const GAP_MS = 200;     // 超過這個間隔沒有派送，視為宿主時間（完整模式）
const TOP_N = 25;

(async () => {
  const [, , workerJs, assetDir, exePath, secs, outJson] = process.argv;
  if (!workerJs || !outJson) { console.error('用法：node tools/x86_sampler.js <worker.js> <assets> <exe> <秒數> <輸出 json>'); process.exit(2); }
  const t0 = Date.now(); const at = () => (Date.now() - t0) / 1000;
  const assets = await loadWineAssets((rel) => Promise.resolve(new Uint8Array(fs.readFileSync(path.join(assetDir, 'wine', rel)))));
  const exe = new Uint8Array(fs.readFileSync(exePath));

  const lite = !!process.env.SAMPLER_LITE;
  const jitOn = !!process.env.SAMPLER_JIT;
  const J = jitOn ? require('../../x86_jit.js') : null;

  const eips = new Map();          // eip → { jit, interp, ns }（完整模式）
  const gaps = new Map();          // 起點 "eip eax=…" → { n, ms }（完整模式）
  const sysByEax = new Map();   // 系統呼叫號（eax）→ {n, ms}
  let sysMs = 0;
  let cpuRef = null, inSliceMs = 0, sliceCalls = 0, nDispatch = 0, gapNs = 0;
  let cur = null, curKey = '', tCur = 0;

  // 第一次切片時才設定翻譯器（建構子之後才設：建構子會覆寫 jitFactory／table）
  const arm = (cpu) => {
    if (!jitOn || cpu.jit) return;
    cpu.jit = true; cpu.threshold = 50;
    if (!cpu.table) cpu.table = new WebAssembly.Table({ element: 'anyfunc', initial: 64 });
    cpu.jitFactory = J.makeFactory();
  };

  // 系統呼叫（int 0x2e 等陷阱）的宿主時間：包住 onInt（每次陷阱一次，成本很小）。含宿主等待（例如 GetMessage 等輸入）。
  // 建構子之後 onInt 才設好，所以在第一次切片時包。
  const wrapSys = (cpu) => {
    if (cpu.sysWrapped || !cpu.onInt) return;
    cpu.sysWrapped = true;
    const oi = cpu.onInt;
    cpu.onInt = (vec, c) => { const t = performance.now(); const k = (cpu.S[0] >>> 0).toString(16); try { return oi(vec, c); } finally { const d = performance.now() - t; sysMs += d; const s = sysByEax.get(k) || { n: 0, ms: 0 }; s.n++; s.ms += d; sysByEax.set(k, s); } };
  };

  const probe = (cpu) => {
    if (cpuRef) return;            // 只追第一個 CPU（主行程）
    cpuRef = cpu;
    if (process.env.SAMPLER_JITCOUNT) cpu.countJitInstr = true;   // 量測：JIT 內執行的指令數（狀態區 slot 31）；建構後、編譯前設定
    const rs = cpu.runSlice.bind(cpu);
    cpu.runSlice = (eip, budget) => {
      arm(cpu);
      wrapSys(cpu);
      sliceCalls++;
      const t = performance.now();
      try { return rs(eip, budget); } finally { inSliceMs += performance.now() - t; }
    };
    if (lite) return;
    const blocks = cpu.blocks, g = blocks.get.bind(blocks);
    blocks.get = (eip) => {
      const now = performance.now();
      if (cur !== null) {
        const gap = now - tCur;
        if (gap <= GAP_MS) eips.get(cur).ns += gap;
        else {
          gapNs += gap;
          const s = gaps.get(curKey) || { n: 0, ms: 0 }; s.n++; s.ms += gap; gaps.set(curKey, s);
        }
      }
      const f = g(eip);
      let e = eips.get(eip);
      if (!e) { e = { jit: 0, interp: 0, ns: 0 }; eips.set(eip, e); }
      if (f) e.jit++; else e.interp++;
      nDispatch++;
      cur = eip; tCur = performance.now();
      curKey = eip.toString(16) + ' eax=0x' + (cpu.S[0] >>> 0).toString(16);
      return f;
    };
  };

  // 沙箱（與 web/node_vm_test.js 相同的全域清單，另加 __wineX86Probe）
  const out = []; let end = null; const timeline = []; const surfaces = new Map(); const fileOut = [];
  const self_ = {
    postMessage: (m) => {
      if (m.type === 'gui_window') timeline.push({ t: at(), k: 'win', hwnd: m.hwnd, w: m.w, h: m.h, gone: !!m.gone });
      else if (m.type === 'gui_frame') {
        timeline.push({ t: at(), k: 'frame', hwnd: m.hwnd, w: m.w, h: m.h });
        let f = surfaces.get(m.hwnd);
        if (!f || f.sw !== m.sw || f.sh !== m.sh) { f = { sw: m.sw, sh: m.sh, bits: new Uint8Array(m.sw * m.sh * 4) }; surfaces.set(m.hwnd, f); }
        for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) { const si = (y * m.w + x) * 4, di = ((m.y + y) * m.sw + m.x + x) * 4; f.bits[di] = m.rgba[si + 2]; f.bits[di + 1] = m.rgba[si + 1]; f.bits[di + 2] = m.rgba[si]; f.bits[di + 3] = 255; }
      }
      else if (m.type === 'stdout') out.push(Buffer.from(m.bytes));
      else if (m.type === 'end') end = m;
      else if (m.type === 'file') fileOut.push({ t: at(), path: m.path, len: m.bytes.length, text: Buffer.from(m.bytes).toString('latin1').slice(0, 120) });
    },
  };
  const sandbox = { self: self_, __wineX86Probe: probe, WebAssembly, TextEncoder, TextDecoder, console, performance, Intl, Date, Math, Uint8Array, Uint16Array, Uint32Array, Int32Array, Int16Array, Int8Array, Float64Array, Float32Array, BigInt, BigInt64Array, BigUint64Array, DataView, ArrayBuffer, SharedArrayBuffer, Map, Set, Object, Array, String, Number, JSON, Error, Promise, Symbol, setTimeout, clearTimeout, parseInt, parseFloat, isNaN, RegExp, Reflect, Proxy, WeakMap };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(workerJs, 'utf8'), ctx);

  // 50 個檔案的資料夾（另存對話框列出它們）；按鍵：Alt(18)、F(70)、A(65)
  const files = {}; for (let i = 1; i <= 50; i++) files['/work50/f' + String(i).padStart(2, '0') + '.txt'] = new Uint8Array(Buffer.from('x' + i));
  const K = (vk, up) => ({ t: 'key', vk, up: !!up });
  // SAMPLER_KEYS=[[ms,vk],…]：追加的按鍵（按下後立刻放開）；例如 PageDown 反覆捲動、強迫重繪
  const extra = process.env.SAMPLER_KEYS ? JSON.parse(process.env.SAMPLER_KEYS).flatMap(([ms, vk]) => [[ms, K(vk)], [ms + 100, K(vk, 1)]]) : [];
  // SAMPLER_SCRIPT=[[ms,vk,up?],…]：完全取代預設按鍵（可按住、可打字），例如 H、I、Alt+F、A、Enter、Alt+F4
  const script = process.env.SAMPLER_SCRIPT ? JSON.parse(process.env.SAMPLER_SCRIPT).map(([ms, vk, up]) => [ms, K(vk, up)]) : [[2000, K(18)], [2300, K(70)], [2400, K(70, 1)], [2600, K(18, 1)], [2900, K(65)], [3000, K(65, 1)], ...extra];
  for (const [ms, ev] of script)
    setTimeout(() => self_.onmessage({ data: { type: 'input', ev } }), ms);
  self_.onmessage({ data: { type: 'run', assets, exe, exeName: path.basename(exePath), args: process.env.SAMPLER_ARGS ? JSON.parse(process.env.SAMPLER_ARGS) : [], files, cwd: '/work50', env: {}, live: true, jit: jitOn, jitThreshold: +(process.env.SAMPLER_THRESHOLD || 0) || undefined } });

  setTimeout(() => {
    const wall = at();
    const cpu = cpuRef;
    const mods = cpu ? ldrModules(cpu) : [];
    const modOf = (eip) => {
      for (const m of mods) if (eip >= m.base && eip < m.base + m.size) return m.name + '+0x' + (eip - m.base).toString(16);
      return '0x' + (eip >>> 0).toString(16);
    };
    const full = Array.from(eips.entries()).map(([eip, e]) => ({ eip: '0x' + (eip >>> 0).toString(16), where: modOf(eip), jit: e.jit, interp: e.interp, ms: +e.ns.toFixed(1) }));
    if (process.env.SAMPLER_FULL) fs.writeFileSync(process.env.SAMPLER_FULL, JSON.stringify(full));
    const rows = full.slice().sort((a, b) => b.ms - a.ms);
    const byMod = {};
    for (const r of full) { const k = r.where.split('+')[0]; const b = byMod[k] || (byMod[k] = { ms: 0, jit: 0, interp: 0 }); b.ms += r.ms; b.jit += r.jit; b.interp += r.interp; }
    for (const k of Object.keys(byMod)) byMod[k].ms = +byMod[k].ms.toFixed(1);
    const stats = cpu ? {
      interp: cpu.stats.interp, jitCalls: cpu.stats.jitCalls, compiled: cpu.stats.compiled, compileMs: +cpu.stats.compileMs.toFixed(1),
      flushes: cpu.stats.flushes || 0, rerun: cpu.stats.rerun || 0, failed: cpu.stats.failed.length, escapeHits: cpu.stats.escape || 0,
      liveBlocks: Array.from(cpu.blocks.values()).filter(Boolean).length, jitInstr: cpu.countJitInstr ? cpu.S[31] : null,
    } : null;
    // 逃脫前 N 名（SAMPLER_ESC_N，預設 10）；全部逃脫的命中數合計與各 reason 的彙總一併輸出
    const ESC_N = +(process.env.SAMPLER_ESC_N || 10);
    const escAll = cpu && cpu.escInfo ? Array.from(cpu.escInfo.values()).sort((a, b) => b.hits - a.hits) : [];
    const escapes = escAll.slice(0, ESC_N).map((r) => ({ eip: '0x' + (r.eip >>> 0).toString(16), where: modOf(r.eip), desc: r.desc, reason: r.reason, hits: r.hits }));
    const escTotal = escAll.reduce((s, r) => s + r.hits, 0);
    const escByReason = {};
    for (const r of escAll) { const k = String(r.reason || '').slice(0, 80); escByReason[k] = (escByReason[k] || 0) + r.hits; }
    const gapTop = Array.from(gaps.entries()).map(([k, g]) => ({ at: k, n: g.n, ms: +g.ms.toFixed(0) })).sort((a, b) => b.ms - a.ms).slice(0, 15);
    const inSec = inSliceMs / 1000;
    const winAppear = [];   // 首次出現的 (hwnd, 尺寸) 與時間（主視窗：寬高都 ≥ 300；另存對話框：按 A 之後才出現的寬高 ≥ 300 視窗）
    const seenW = new Set();
    for (const e of timeline) if (e.k === 'win' && !e.gone && e.w >= 300 && e.h >= 300 && !seenW.has(e.hwnd)) { seenW.add(e.hwnd); winAppear.push({ t: +e.t.toFixed(2), hwnd: e.hwnd, w: e.w, h: e.h }); }
    if (process.env.SAMPLER_DUMP) for (const [h, f] of surfaces.entries()) fs.writeFileSync(process.env.SAMPLER_DUMP + '_' + h + '.bin', Buffer.from(f.bits.buffer, f.bits.byteOffset, f.bits.byteLength));
    // SAMPLER_PNG=<前綴>：每個 GUI 表面另存 PNG（<前綴>_<hwnd>.png），便於肉眼檢查（量測工具，預設關閉）
    if (process.env.SAMPLER_PNG) for (const [h, f] of surfaces.entries()) require('./gui_png.js').save(process.env.SAMPLER_PNG + '_' + h + '.png', f);
    const hashes = Array.from(surfaces.entries()).sort((a, b) => a[0] - b[0]).map(([h, f]) => { let x = 0x811c9dc5; for (let i = 0; i < f.bits.length; i++) x = Math.imul(x ^ f.bits[i], 16777619); return h + ':' + (x >>> 0).toString(16); });
    const surfHash = (() => { let x = 0x811c9dc5; for (const s of hashes) for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619); return (x >>> 0).toString(16); })();
    const sysTop = Array.from(sysByEax.entries()).map(([k, s]) => ({ eax: "0x" + k, n: s.n, ms: +s.ms.toFixed(0) })).sort((a, b) => b.ms - a.ms).slice(0, 10);
    const busySec = (inSliceMs - sysMs) / 1000;
    const res = {
      mode: lite ? 'lite' : 'full', jit: jitOn, winAppear, surfHash, hashes, fileOut, endMsg: end, stdout: Buffer.concat(out).toString('latin1').slice(0, 200), wallSec: +wall.toFixed(1),
      inRunSliceSec: +inSec.toFixed(2), outRunSliceSec: +(wall - inSec).toFixed(2), sliceCalls,
      sysSec: +(sysMs / 1000).toFixed(2), busySec: +busySec.toFixed(2), sysTop,
      interpInstrPerBusySec: stats && busySec > 0 ? Math.round(stats.interp / busySec) : null,
      dispatches: nDispatch, hostGapMs: +gapNs.toFixed(0), gapTop, byModule: byMod,
      stats, mods: mods.map((m) => ({ name: m.name, base: '0x' + (m.base >>> 0).toString(16), size: m.size })),
      top: rows.slice(0, TOP_N), escapes, escTotal, escByReason, gui: timeline.filter((e) => e.k === 'win').length,
    };
    fs.writeFileSync(outJson, JSON.stringify(res, null, 1));
    console.log('mode', res.mode, 'jit', jitOn, 'wall', res.wallSec, 's；客體在跑', res.inRunSliceSec, 's；宿主', res.outRunSliceSec, 's');
    console.log('系統呼叫（含宿主等待）', res.sysSec, 's；客體忙碌（不含系統呼叫）', res.busySec, 's；前幾名', JSON.stringify(sysTop.slice(0, 3)));
    if (stats && stats.jitInstr != null) console.log('JIT 內指令', stats.jitInstr);
    if (stats) console.log('直譯指令', stats.interp, '；每秒（忙碌時間內）', res.interpInstrPerBusySec, '；JIT 呼叫', stats.jitCalls, '；編譯', stats.compiled, '（' + stats.compileMs + ' ms）；逃脫', stats.escapeHits);
    for (const r of gapTop.slice(0, 3)) console.log('  長間隔', r.at, 'n', r.n, 'ms', r.ms);
    process.exit(0);
  }, +secs * 1000);
})().catch((e) => { console.error(e); process.exit(1); });
