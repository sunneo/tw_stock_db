// 呼叫錄製檔的統計：node tools/rec_stat.js <檔> [前幾名]
'use strict';
const fs = require('fs'), R = require('../call_rec.js');
const rec = R.unpack(fs.readFileSync(process.argv[2])), top = +process.argv[3] || 25, ev = R.parseEvents(rec.events), m = rec.meta;
const TAG = (v) => { const s = [0, 8, 16, 24].map((k) => (v >>> k) & 255); return s.every((c) => c >= 32 && c < 127) ? String.fromCharCode(...s) : null; };
const by = new Map(), segs = []; let lastEnter = null;
for (let i = 0; i < ev.length; i++) {
  const e = ev[i];
  if (e.k === R.EV.ENTER) { lastEnter = e; continue; }
  if (e.k !== R.EV.TRAP) continue;
  // 名稱：0x2e＝系統呼叫；0x2f＝PE→Unix 呼叫（handle:code）；0xfa＝繪圖等轉接層（eax 是四字元代號）
  const eax = e.regs[0], name = e.a === 0x2e ? m.names[eax] || '0x' + eax.toString(16) : e.a === 0x2f ? 'unix ' + e.args[1].toString(16) + ':' + e.args[3] : 'int' + e.a.toString(16) + ' ' + (TAG(eax) || '0x' + eax.toString(16));
  const nx = ev[i + 1] && ev[i + 1].k === R.EV.ENTER ? ev[i + 1] : null, s = by.get(name) || { name, n: 0, coop: 0, nested: 0, guestPages: 0, hostBytes: 0, rets: new Map() };
  s.n++; if (e.depth & 0x100) s.coop++; if ((e.depth & 255) > 1) s.nested++; s.guestPages += e.pages;
  if (nx) { for (const [, b] of nx.runs) s.hostBytes += b.length; if (nx.eip === e.eip) { const r = nx.S[0] >>> 0; s.rets.set(r, (s.rets.get(r) || 0) + 1); } }
  by.set(name, s);
  if (m.countInstr) segs.push({ from: lastEnter && lastEnter.eip, name, instr: e.instr - (segs.last || m.instr0) }), segs.last = e.instr;
}
console.log(JSON.stringify({ mem: m.mem, stats: m.stats, pages: rec.pageList.length, imageMB: +(rec.pages.length / 1048576).toFixed(1), eventMB: +(rec.events.length / 1048576).toFixed(2) }));
if (segs.length) console.log('客體指令 ' + (segs.last - m.instr0) + '；每次呼叫之間平均 ' + Math.round((segs.last - m.instr0) / segs.length));
console.log(['次數', '巢狀', '協作緒', '宿主寫入位元組', '呼叫前客體改過的頁', '名稱', '返回值（次數）'].join('\t'));
for (const s of [...by.values()].sort((a, b) => b.n - a.n).slice(0, top)) console.log([s.n, s.nested, s.coop, s.hostBytes, s.guestPages, s.name, [...s.rets].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([v, n]) => '0x' + v.toString(16) + '(' + n + ')').join(' ')].join('\t'));
