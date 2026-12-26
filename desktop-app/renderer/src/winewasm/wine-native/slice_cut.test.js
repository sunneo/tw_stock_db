'use strict';
// 切片停點：用假時鐘跑四種客體迴圈，檢查會準時停、時間看得到、停點不固定在同一處。
const assert = require('assert'); const { createSliceCut, WAIT_MS, MAX_MS } = require('./slice_cut.js');
const INSTR_MS = 1 / 50000;   // 每毫秒 5 萬道指令
/* prog＝一圈的步驟：數字＝跑幾道指令，'sys'＝系統呼叫，'nsys'＝巢狀回呼裡的系統呼叫（不會通知），函式＝讀時間等零成本動作。
 * tick＝客體看得到的時間，只在停點推進（與產品相同）。old＝改版前：每切片固定 500 道，用完就停。 */
function run(prog, ms, old, pre = 0) {
  let t = 0, tick = 0, fuel = 0, left = 0, i = 0, lastOld = 0; const stops = [], c = createSliceCut(() => Math.floor(t)), G = { tick: () => tick };
  const stop = () => { tick = Math.floor(t); stops.push([t, i]); };
  while (t < ms) {
    fuel = pre || (old ? 500 : c.budget(500)); pre = 0; const b = fuel;   // pre＝第一段的長度，決定停點落在一圈的哪裡
    while (fuel > 0 && t < ms) {
      const s = prog[i % prog.length];
      if (typeof s === 'number') { const n = Math.min(fuel, left || s); left = (left || s) - n; fuel -= n; t += n * INSTR_MS; if (left) continue; }
      else if (s === 'sys') { t += 0.002; if (!old && c.sys()) fuel = 0; } else if (s === 'nsys') t += 0.002; else s(G);
      i++;
    }
    if (old) { if (t - lastOld >= 20) { lastOld = t; stop(); } } else if (c.end(b)) stop();
  }
  const gap = Math.max(...stops.map((x, k) => x[0] - (k ? stops[k - 1][0] : 0)));
  return { stops, gap, at: new Set(stops.map((x) => x[1] % prog.length)).size };
}
const pure = run([1e9], 2000); assert(pure.gap <= WAIT_MS + 1, '純運算要準時停：' + pure.gap);
let seen = 0, base = 0; const spin = run([7, (g) => { if (g.tick() !== base) { base = g.tick(); seen++; } }], 2000);
assert(spin.gap <= WAIT_MS + 1 && seen > 150, '只讀時間的等待迴圈要看得到時間前進：' + spin.gap + '/' + seen);
// Diablo II 選單的寫法：先讀一次算差、再讀一次當基準。一圈 500 道，改版前停點永遠落在兩次讀取之間
const d2 = (sys, old, pre) => { const v = { b: 0, sum: 0 }, p = [200, (g) => { v.sum += g.tick() - v.b; }, 40, (g) => { v.b = g.tick(); }, 260]; if (sys) p.push('sys'); return [run(p, 2000, old, pre), v.sum]; };
let lost = 2000; for (let pre = 10; pre < 500; pre += 20) lost = Math.min(lost, d2(true, true, pre)[1]);
assert(lost < 100, '測試本身要重現得出改版前的問題：' + lost);
for (let pre = 10; pre < 500; pre += 20) for (const sys of [true, false]) {
  const [r, sum] = d2(sys, false, pre); assert(sum > (sys ? 1950 : 1600), '時間漏掉太多 pre=' + pre + ' sys=' + sys + ' ' + sum); assert(r.gap <= WAIT_MS + 1, 'gap ' + r.gap);
}
const nest = run([3000, 'nsys'], 1000); assert(nest.gap <= WAIT_MS + 1);
const rare = run([200000, 'sys'], 2000); assert(rare.gap <= MAX_MS + 1, '系統呼叫很少也要在上限內停：' + rare.gap);
// 其他執行緒靠停點輪到：有系統呼叫時停點要密，否則音樂補料會一再晚到
const busy = run([3000, 'sys'], 2000); assert(busy.stops.length > 1500 && busy.gap <= 2.1, '停點太疏：' + busy.stops.length + '/' + busy.gap);
// 即時存檔：任一步取出狀態、放進另一份，之後的額度與停點要完全相同
{
  let t = 0; const now = () => t, a = createSliceCut(now), step = (c, i) => [i % 3 ? null : c.sys(), c.budget(500), c.end(500)];
  for (let i = 0; i < 300; i++) {
    t += (i * 7) % 5 / 4; const st = JSON.parse(JSON.stringify(a.getState())), b = createSliceCut(now); b.setState(st); const keep = a.getState();
    const ra = [], rb = [], t0 = t; for (let k = 0; k < 40; k++) { t += 0.3; ra.push(step(a, i + k)); } t = t0; for (let k = 0; k < 40; k++) { t += 0.3; rb.push(step(b, i + k)); }
    assert.deepStrictEqual(rb, ra); a.setState(keep); t = t0; step(a, i);
  }
}
console.log('slice_cut OK：純運算最長 ' + pure.gap.toFixed(1) + ' ms、只讀時間 ' + spin.gap.toFixed(1) + ' ms、兩次讀取的迴圈不再漏時間（改版前最差只看到 ' + lost + '／2000 毫秒）');
