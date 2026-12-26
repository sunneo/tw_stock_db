// 離線重播呼叫錄製檔（不需要 Wine）：node tools/rec_replay.js <檔> <動作> [動作參數]
//   verify            直譯與翻譯各跑一遍，核對每次呼叫的暫存器、浮點、記憶體雜湊、指令數與次序（預設）
//   interp｜jit       只核對其中一種
//   time [輪數]       翻譯器、不核對，量毫秒（第一輪含編譯，之後每輪用同一份翻譯快取）
//   blocks [前幾名]   插入式錄製：各區塊執行次數、佔的指令數、每次的讀寫位元組，附模組名稱
//   sha [另一份 x86_jit.js]  產物雜湊：給第二份翻譯器時，逐一比對兩份產物是否逐位元組相同
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const X = require('../../x86_subset.js'), J = require('../../x86_jit.js'), R = require('../call_rec.js'), GD = require('../guest_debug.js');
const [, , file, act = 'verify', arg] = process.argv, rec = R.unpack(fs.readFileSync(file)), events = R.parseEvents(rec.events);
if (!process.env.REC_COUNT) rec.meta.countInstr = false;   // 指令數會因逃脫重複計算而隨編譯時機變動，不能當走偏依據；要查才設 REC_COUNT=1
const jit = (Jx = J) => ({ jit: true, threshold: 50, deferInstr: 250, deferThreshold: 500, jitFactory: Jx.makeFactory(), jitEnable: process.env.JIT_ENABLE || 'tiered,regpromo,lazyflags' });
const setup = (cpu) => { cpu.opt = require('../../opt_registry.js').createRegistry(process.env.WINE_OPT); for (const id of ['op.search', 'op.guard_merge', 'op.x87_span']) cpu.opt.register({ id, kind: 'compute', site: 'loop', example: '-' }); };
const make = (o) => { const p = R.createReplay(X, rec, Object.assign({ events }, o)); setup(p.cpu); return p; };
const say = (name, r) => { const n = r.mismatch.length; console.log(name, n || r.events !== r.total ? '不一致或未跑完' : '全部一致', JSON.stringify(Object.assign({}, r, { mismatches: n, mismatch: r.mismatch.slice(0, 6) }))); if (n || r.events !== r.total) process.exitCode = 1; };
const cache = () => { const m = new Map(); return { m, get: (k) => m.get(k) || null, put: (k, e) => m.set(k, e) }; };

if (act === 'verify' || act === 'interp' || act === 'jit') { for (const k of act === 'verify' ? ['interp', 'jit'] : [act]) say(k, make({ cpu: k === 'jit' ? jit() : {} }).run()); }
else if (act === 'time') { const c = cache(); for (let i = 0; i < (+arg || 4); i++) { const p = make({ verify: false, cpu: jit() }); if (rec.meta.countInstr) p.cpu.countJitInstr = false; p.cpu.translationCache = c; const r = p.run(); console.log('第 ' + (i + 1) + ' 輪', JSON.stringify({ ms: r.ms, compileMs: r.compileMs, events: r.events, total: r.total, mismatch: r.mismatch.length })); } }
else if (act === 'blocks') {
  const JR = require('../jit_rec.js'), cnt = JR.counter(); let jr = null;
  const p = make({ cpu: jit(), zone: [0x40000000, 0x58000000], slice: 200000, onSlice: () => jr && jr.drain() });
  jr = JR.start(p.cpu, { base: 0x58000000, size: 0x8000000, onChunk: cnt.onChunk });
  const r = p.run(); jr.drain(); const mods = GD.ldrModules(p.cpu); say('錄製輪', r); console.log(JSON.stringify(jr.stats));
  const rows = []; let total = 0;
  for (const [e, n] of cnt.blocks) { let ni = 0; try { ni = X.scanBlock((x) => p.cpu.decodeAt(x), e).instrs.length; } catch (_) { /* 碼已被改掉 */ } total += n * ni; rows.push([e, n, ni, cnt.perBlock.get(e) || [0, 0]]); }
  for (const n of cnt.interp.values()) total += n;
  console.log('客體指令：錄製推得 ' + total + '，計數器 ' + r.instr + '；讀 ' + cnt.reads + ' 次、寫 ' + cnt.writes + ' 次、整段 ' + cnt.bulk + ' 次；碰到的頁 讀 ' + cnt.readPages.size + '、寫 ' + cnt.writePages.size);
  console.log(['佔指令%', '次數', '指令數', '每次讀位元組', '每次寫位元組', '位址'].join('\t'));
  for (const [e, n, ni, [rb, wb]] of rows.sort((a, b) => b[1] * b[2] - a[1] * a[2]).slice(0, +arg || 25)) console.log([(100 * n * ni / total).toFixed(2), n, ni, (rb / n).toFixed(1), (wb / n).toFixed(1), '0x' + e.toString(16) + ' ' + GD.describeAddr(mods, e)].join('\t'));
} else if (act === 'sha') {
  const go = (Jx) => { const c = cache(), p = make({ verify: false, cpu: jit(Jx) }); if (rec.meta.countInstr) p.cpu.countJitInstr = false; p.cpu.translationCache = c; p.run(); return [...c.m].map(([k, e]) => [k.replace(/^tc\d+-/, ''), crypto.createHash('sha256').update(e.bytes).digest('hex'), e.bytes.length]); };
  const a = go(J), all = (l) => crypto.createHash('sha256').update(l.map((x) => x[1]).join()).digest('hex'); console.log('模組 ' + a.length + ' 個，' + a.reduce((s, x) => s + x[2], 0) + ' 位元組，合計雜湊 ' + all(a));
  if (arg) { const b = go(require(path.resolve(arg))), diff = a.filter((x, i) => !b[i] || b[i][1] !== x[1]).length; console.log('另一份：模組 ' + b.length + ' 個，合計雜湊 ' + all(b) + '；不同的模組 ' + (diff + Math.max(0, b.length - a.length)) + ' 個'); if (diff || a.length !== b.length) process.exitCode = 1; }
} else throw new Error('不認得的動作 ' + act);
