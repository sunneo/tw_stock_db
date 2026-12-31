'use strict';
/* 執行紀錄（視窗標題列「錄製」→「執行紀錄」；docs/DESIGN.wine-record.md）：查「慢在哪裡」用的文字檔。
 *   每一次呼叫一行（時間、執行緒、名稱、返回值、花的時間、參數、呼叫者），超過 maxCalls 之後只計數不列出；
 *   每秒一行統計（畫面、客體執行、宿主呼叫、翻譯編譯、讀檔、指令數）；
 *   熱點程式碼：約每 1 毫秒記一次程式正在執行的位址，依「檔案＋位移」合計，附那裡的機器碼。只在指令額度用完的停點取樣；
 *     剛從呼叫返回就被要求停下的不算（會全部集中在呼叫後面），視窗回呼裡面取不到。
 * 沒在錄時什麼都不包：start 才換掉 cpu.runSlice／cpu.onInt，stop 換回來。不改執行順序，只是多讀時鐘（遊戲會慢一點）。
 * 和 call_rec.js 的差別：那個能重播、要整份記憶體；這個給人看，檔案小。 */
const { ldrModules, exportsOf } = require('./guest_debug.js');
const SAMPLE_MS = 1, NARG = 8, W = 6 + NARG;
const hex = (v) => '0x' + (v >>> 0).toString(16), f1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
const tag = (v) => { const s = String.fromCharCode(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24); return /^[\x20-\x7e]{4}$/.test(s) ? s : hex(v); };

/** start(cpu, { now, maxCalls, frames() → 畫面總數, io() → 讀檔累計毫秒, program }) → { stop() → 文字, stats() } */
function start(cpu, o = {}) {
  if (cpu.runLog) throw new Error('已經在錄了');
  const level = ['light', 'pattern', 'trace'].includes(o.level) ? o.level : 'light', sample = level !== 'light',
    now = o.now || (() => performance.now()), max = level === 'trace' ? (o.maxCalls || 60000) : 0, S = cpu.S, t0 = now(), T = new Float64Array(max * 2), A = new Uint32Array(max * W);
  const frames = o.frames || (() => 0), io = o.io || (() => 0), queue = o.queue || (() => ({})), st = cpu.stats || {};
  const cache0 = { compiled: st.compiled || 0, ev: st.capacityEvicted || 0, fl: st.flushes || 0 };
  const kinds = new Map(), names = [], sums = [], secs = [], hot = new Map(), page = new Map(), guestByTid = new Map(); let n = 0, calls = 0, samples = 0, lastS = 0, cut = false;
  const heurNow = () => { try { return Object.assign({}, (cpu.stats && cpu.stats.jitBfs && cpu.stats.jitBfs.heuristic) || {}); } catch (_) { return {}; } }, heur0 = heurNow();
  const kindOf = (vec, op) => {
    const k = vec * 4294967296 + op; let i = kinds.get(k); if (i !== undefined) return i;
    let nm = null; if (vec === 0x2e && cpu.sysName) { nm = cpu.sysName(op); nm = nm && (nm.name || nm); } if (typeof nm !== 'string') nm = vec === 0xfa ? '繪圖:' + tag(op) : 'int' + hex(vec) + ':' + hex(op);
    i = names.length; names.push(nm); sums.push({ n: 0, ms: 0, max: 0 }); kinds.set(k, i); return i;
  };
  // 時間分帳：inside＝目前最內層是客體還是宿主。切換時把經過的時間記到前一邊；編譯發生在客體那一邊，另外扣
  let mark = t0, guestMs = 0, hostMs = 0, guest = false, nest = 0, childMs = 0;
  const turn = (g) => { const t = now(); if (guest) guestMs += t - mark; else hostMs += t - mark; mark = t; guest = g; return t; };
  let base = null; const snap = () => { let q = {}; try { q = queue() || {}; } catch (_) {} return { t: now(), f: frames(), c: calls, g: guestMs, h: hostMs, cm: st.compileMs || 0, bl: st.compiled || 0, io: io(), it: st.interp || 0, q }; };
  const second = (t) => { if (t - base.t < 1000) return; const s = snap(), b = base; base = s; secs.push([b.t - t0, s.t - b.t, s.f - b.f, s.g - b.g, s.h - b.h, s.cm - b.cm, s.bl - b.bl, s.io - b.io, s.it - b.it, s.c - b.c, s.q.preRemain||0, (s.q.preQueue||0)+(s.q.preActive||0), s.q.tcEntries||0, (s.q.tcPuts||0)-(b.q.tcPuts||0), (s.q.tcPreloaded||0)-(b.q.tcPreloaded||0), (s.q.tcEvicted||0)-(b.q.tcEvicted||0), s.q.jitQueue||0, s.q.preSelected||0, s.q.preDropped||0, (s.q.smc||0)-(b.q.smc||0), s.q.smcPages||0, (s.q.smcCompiles||0)-(b.q.smcCompiles||0)]); };
  base = snap();
  const ownRun = Object.prototype.hasOwnProperty.call(cpu, 'runSlice'), prevRun = cpu.runSlice, prevInt = cpu.onInt; let on = true;
  const run = (eip, budget) => {
    if (!on) return prevRun.call(cpu, eip, budget);
    const was = guest; nest++; cut = false; turn(true); const a = now();
    let tid = 0; try { tid = cpu.dv.getUint32((S[20] >>> 0) + 0x24, true); } catch (_) { /* 還沒有執行緒區塊 */ }
    try { const r = prevRun.call(cpu, eip, budget); if (sample && !cut && r && r.reason === 'budget') { const t = now(); if (t - lastS >= SAMPLE_MS) { lastS = t; const e = r.eip >>> 0; hot.set(e, (hot.get(e) || 0) + 1); samples++; } } return r; }
    catch (e) { // coop 緒多以 CoopYield 讓出、不以 budget 停，舊取樣永遠看不到音樂緒（mss32/MP3DEC 占比假性近零）；yield 點也取樣
      const t = now(); if (sample && t - lastS >= SAMPLE_MS && globalThis.__coopTrap) { lastS = t; const eip2 = globalThis.__coopTrap.eip >>> 0; hot.set(eip2, (hot.get(eip2) || 0) + 1); samples++; } throw e; }
    finally { nest--; const t = turn(was); childMs += t - a; guestByTid.set(tid, (guestByTid.get(tid) || 0) + (t - a)); second(t); }
  };
  const int = (vec, c) => {
    if (!on) return prevInt.call(cpu, vec, c);
    const op = S[0] >>> 0, k = kindOf(vec, op), sp = S[4] >>> 0, i = n < max ? n++ : -1, t = turn(false), keep = childMs; calls++; childMs = 0;
    if (i >= 0) { const w = i * W; A[w] = k; A[w + 1] = cpu.trapEip >>> 0; let tid = 0; try { tid = cpu.dv.getUint32((S[20] >>> 0) + 0x24, true); } catch (_) { /* 還沒有執行緒區塊 */ } A[w + 2] = tid; A[w + 3] = nest;
      for (let q = 0; q < NARG; q++) { let v = 0; try { v = vec === 0xfa ? cpu.dv.getUint32((S[3] >>> 0) + 4 * q, true) : cpu.dv.getUint32(sp + 4 + 4 * q, true); } catch (_) { /* 超出範圍 */ } A[w + 6 + q] = v; } T[i * 2] = t - t0; }
    try { return prevInt.call(cpu, vec, c); }
    finally { if (S[14] === 0) cut = true; const e = turn(true), all = e - t, own = Math.max(0, all - childMs), s = sums[k]; s.n++; s.ms += own; if (own > s.max) s.max = own; childMs = keep; if (i >= 0) { A[i * W + 4] = S[0]; T[i * 2 + 1] = own; } }
  };
  cpu.runSlice = run; cpu.onInt = int;
  const api = {
    stats: () => ({ calls, samples, sec: (now() - t0) / 1000 }),
    stop() {
      if (!on) return ''; on = false; const ms = now() - t0; turn(false);
      if (cpu.runSlice === run) { if (ownRun) cpu.runSlice = prevRun; else delete cpu.runSlice; } if (cpu.onInt === int) cpu.onInt = prevInt; delete cpu.runLog;   // 後來又有別人包在外面就留著空轉
      return report(ms);
    },
  };
  function report(ms) {
    let mods = []; try { mods = ldrModules(cpu); } catch (_) { /* 程式已經結束 */ } const ex = new Map(), out = [], all = secs.reduce((a, x) => { for (let i = 1; i < x.length; i++) a[i] = (a[i] || 0) + x[i]; return a; }, []);
    const at = (v) => { v >>>= 0; const m = mods.find((x) => v >= x.base && v < x.base + x.size); if (!m) return hex(v); let l = ex.get(m.base); if (!l) { try { l = exportsOf(cpu, m.base); } catch (_) { l = []; } ex.set(m.base, l); }
      const r = v - m.base; let a = 0, b = l.length; while (a < b) { const c = (a + b) >> 1; if (l[c].rva <= r) a = c + 1; else b = c; } const e = a ? l[a - 1] : null; return m.name + '+' + hex(r) + (e && e.name && r - e.rva < 0x4000 ? '（' + e.name + '+' + hex(r - e.rva) + '）' : ''); };
    const T1 = (all[1] || ms) / 1000, pct = (v) => f1(100 * v / (T1 * 1000)) + '%';
    out.push('# Wine 執行紀錄', '程式：' + (o.program || '?'), '錄製等級：' + ({ light: '輕量（FPS／呼叫計數／各緒分帳）', pattern: 'Pattern（熱迴圈形狀／家族命中近失／呼叫排行）', trace: '完整 trace（逐次呼叫指令流，離線驗證用）' }[level]), '長度：' + f1(ms / 1000) + ' 秒　畫面：' + (all[2] || 0) + ' 張（平均每秒 ' + f1((all[2] || 0) / T1) + '）　呼叫：' + calls + ' 次（平均每秒 ' + Math.round(calls / (ms / 1000)) + '）',
      '錄製本身會讓程式慢一點；要看真正的速度，請看標題列的每秒張數。', '', '## 時間花在哪裡',
      '程式自己的程式碼（模擬的 x86）：' + pct((all[3] || 0) - (all[5] || 0)), '翻譯與編譯程式碼：' + pct(all[5] || 0) + '（' + (all[6] || 0) + ' 段）', 'Windows 呼叫、繪圖、等待：' + pct(all[4] || 0) + '（其中讀檔 ' + pct(all[7] || 0) + '）', '', '## 每秒',
      '秒\t畫面\t程式碼毫秒\t編譯毫秒\t編譯段數\t呼叫毫秒\t讀檔毫秒\t逐條解讀的指令（千）\t呼叫次數\t快取剩餘\t預編佇列\t快取條目\t新增put\t載入preload\t淘汰evict\tjit佇列\t快取選入總量\t快取放棄\tSMC事件\tSMC頁\tSMC編譯');
    for (const x of secs) { const k = 1000 / x[1]; out.push([f1(x[0] / 1000), f1(x[2] * k), Math.round(Math.max(0, x[3] - x[5]) * k), Math.round(x[5] * k), x[6], Math.round(x[4] * k), Math.round(x[7] * k), Math.round(x[8] * k / 1000), x[9], x[10]||0, x[11]||0, x[12]||0, x[13]||0, x[14]||0, x[15]||0, x[16]||0, x[17]||0, x[18]||0, x[19]||0, x[20]||0, x[21]||0].join('\t')); }
    out.push('', '## 客體程式碼：各執行緒毫秒（runSlice 牆鐘，含巢狀呼叫時間，約略分帳）', '執行緒\t毫秒');
    [...guestByTid].sort((a, b) => b[1] - a[1]).forEach(([tid, v]) => out.push([tid.toString(16), f1(v)].join('\t')));
    out.push('', '## 呼叫排行（依花的時間；等待也算在內）', '名稱\t次數\t總毫秒\t平均微秒\t最長毫秒');
    names.map((nm, i) => [nm, sums[i]]).sort((a, b) => b[1].ms - a[1].ms).slice(0, 60).forEach(([nm, s]) => out.push([nm, s.n, f1(s.ms), Math.round(s.ms * 1000 / (s.n || 1)), f1(s.max)].join('\t')));
    { const c = cpu.stats || {}; let again = 0; if (cpu.compileCount) for (const v of cpu.compileCount.values()) if (v > 1) again++;
      out.push('', '## 翻譯快取', '目前區塊數 ' + (cpu.blocks ? cpu.blocks.size : 0) + '／上限 ' + (cpu.maxCompiled || 8192) + '，翻譯過兩次以上的位置 ' + again, '錄製期間：新翻譯 ' + ((c.compiled || 0) - cache0.compiled) + ' 段，因容量滿而淘汰 ' + ((c.capacityEvicted || 0) - cache0.ev) + ' 段，整個清空 ' + ((c.flushes || 0) - cache0.fl) + ' 次'); }
    if (level !== 'light') { const h0 = heur0, h1 = heurNow(); out.push('', '## Pattern 家族命中／近失（錄製期間增量，compile-time 計數）', '家族\t命中\t近失');
      [['fill', 'matched', 'declineShape'], ['palette16', 'matchedPalette16', 'declinePalette16'], ['alpha50', 'matchedAlpha', 'declineAlpha'], ['colorkey', 'matchedColorkey', 'declineColorkey']].forEach(([nm, a, b]) => out.push([nm, (h1[a] || 0) - (h0[a] || 0), (h1[b] || 0) - (h0[b] || 0)].join('\t'))); }
    if (level !== 'light') {
    // 相鄰的位址（同一個 256 位元組）合在一起，才看得出是哪個函式
    const g = new Map(); for (const [e, c] of hot) { const k = e >>> 8, x = g.get(k) || { n: 0, top: 0, e: 0 }; x.n += c; if (c > x.top) { x.top = c; x.e = e; } g.set(k, x); }
    for (const [e, c] of hot) { const m = mods.find((x) => e >= x.base && e < x.base + x.size), k = m ? m.name : '其他'; page.set(k, (page.get(k) || 0) + c); }
    out.push('', '## 執行的指令：各檔案占的比例（約每毫秒取樣一次，共 ' + samples + ' 次）'); [...page].sort((a, b) => b[1] - a[1]).slice(0, 20).forEach(([k, c]) => out.push(f1(100 * c / (samples || 1)) + '%\t' + k));
    out.push('', '## 執行的指令：最熱的位置', '比例\t位置\t最常停的位址\t機器碼（從那個位址起）');
    [...g.values()].sort((a, b) => b.n - a.n).slice(0, 60).forEach((x) => { let b = ''; try { for (let i = 0; i < 32; i++) b += cpu.dv.getUint8(x.e + i).toString(16).padStart(2, '0'); } catch (_) { /* 已經不在 */ } out.push([f1(100 * x.n / (samples || 1)) + '%', at(x.e), hex(x.e), b].join('\t')); });
    }
    if (level === 'trace') {
    out.push('', '## 逐次呼叫' + (calls > n ? '（只列前 ' + n + ' 次，之後的只算進上面的統計）' : ''), '毫秒\t執行緒\t名稱\t返回值\t花的微秒\t參數\t呼叫位置');
    const loc = new Map(); for (let i = 0; i < n; i++) { const w = i * W, e = A[w + 1]; let l = loc.get(e); if (l === undefined) { l = at(e); loc.set(e, l); }
      const args = []; for (let q = 0; q < NARG; q++) args.push(A[w + 6 + q].toString(16)); out.push([f1(T[i * 2]), A[w + 2].toString(16), '  '.repeat(Math.max(0, A[w + 3] - 1)) + names[A[w]], hex(A[w + 4]), Math.round(T[i * 2 + 1] * 1000), args.join(' '), l].join('\t')); }
    }
    return out.join('\n') + '\n';
  }
  cpu.runLog = api; return api;
}
module.exports = { start };
