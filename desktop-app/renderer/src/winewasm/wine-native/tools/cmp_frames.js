#!/usr/bin/env node
'use strict';
// 比兩份 SAMPLER_FRAMEHASH 紀錄的畫面序列（連續相同的只算一格）：node cmp_frames.js <基準> <新的>
// 較短的一份必須是較長那份的開頭；多出來的尾段只是跑得比較遠，列出來但不算差異。中途不同就結束碼 1，並印出第一個不同處。
const seq = (text) => { const o = []; for (const l of text.split('\n')) { const p = l.trim().split(/\s+/); if (p.length < 3) continue; if (!o.length || o[o.length - 1].h !== p[p.length - 1]) o.push({ n: p[0], t: p[1], h: p[p.length - 1] }); } return o; };
function compare(a, b) {
  let i = 0; while (i < a.length && i < b.length && a[i].h === b[i].h) i++;
  const min = Math.min(a.length, b.length), known = new Set(a.map((x) => x.h));
  return { same: i, base: a.length, next: b.length, prefix: min > 0 && i === min, diff: i < min ? { base: a[i], next: b[i] } : null, tail: b.slice(a.length).filter((x) => !known.has(x.h)), unknown: b.slice(0, a.length).filter((x) => !known.has(x.h)) };
}
module.exports = { seq, compare };
if (require.main === module) {
  const [f, g] = process.argv.slice(2); let r; try { const rd = (p) => seq(require('fs').readFileSync(p, 'utf8')); r = compare(rd(f), rd(g)); } catch (e) { console.log('失敗 畫格比對：' + e.message); process.exit(1); }
  console.log((r.prefix ? '通過' : '不同') + ' 畫格比對  基準 ' + r.base + '、新 ' + r.next + '、同序 ' + r.same + (r.prefix && r.tail.length ? '；新的多跑到 ' + r.tail.length + ' 個基準沒走到的畫面（' + r.tail.map((x) => x.t + ' 秒').slice(0, 5).join('、') + '）' : '') + (r.diff ? '；第一個不同：基準 ' + JSON.stringify(r.diff.base) + ' 新 ' + JSON.stringify(r.diff.next) + '，前段沒見過的 ' + r.unknown.length + ' 格' : ''));
  process.exit(r.prefix ? 0 : 1);
}
