'use strict';
// 頁面更新閘（floating-assistant.js 的 _wineFrameGate）：每次更新每個視窗最多畫一張、慢速不延後、不丟沒被蓋滿的畫面、丟掉的都有關閉與回報
const assert = require('assert'), fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../../floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const i = src.indexOf('    _wineFrameGate(o) {'); assert(i > 0, '找不到 _wineFrameGate');
const make = new Function('return ({' + src.slice(i, src.indexOf('\n    }\n', i) + 6) + '})._wineFrameGate;')();
function rig() {
  const r = { drawn: [], dropped: [], raf: null, jobs: [], hidden: false, t: 0 };
  r.g = make({ draw: (take) => r.jobs.push(take), drop: (m) => r.dropped.push(m.n), raf: (f) => { assert(!r.raf, '同時只能等一次更新'); r.raf = f; }, hidden: () => r.hidden, now: () => r.t });
  r.run = () => { while (r.jobs.length) r.drawn.push(r.jobs.shift()().n); };
  r.frame = () => { const f = r.raf; r.raf = null; if (f) f(); r.run(); };
  r.push = (n, hwnd = 1, rect = [0, 0, 640, 480]) => { r.g.push({ n, hwnd, x: rect[0], y: rect[1], w: rect[2], h: rect[3] }); };
  return r;
}
{ const r = rig(); r.push(1); r.run(); assert.deepStrictEqual(r.drawn, [1], '第一張立刻畫');   // 高速：同一次更新內只畫第一張與最新一張
  for (let n = 2; n <= 9; n++) { r.push(n); r.run(); } assert.deepStrictEqual(r.drawn, [1]); r.frame();
  assert.deepStrictEqual(r.drawn, [1, 9]); assert.deepStrictEqual(r.dropped, [2, 3, 4, 5, 6, 7, 8]);
  r.push(10); r.run(); assert.deepStrictEqual(r.drawn, [1, 9], '這次更新已畫過'); r.frame(); assert.deepStrictEqual(r.drawn, [1, 9, 10]); r.frame(); assert.strictEqual(r.raf, null, '沒有畫面就不再要求更新'); }
{ const r = rig(); for (let n = 1; n <= 5; n++) { r.push(n); r.run(); assert.strictEqual(r.drawn[r.drawn.length - 1], n, '慢速遊戲每張都立刻畫'); r.frame(); r.frame(); } assert.deepStrictEqual(r.dropped, []); }
{ const r = rig(); r.push(1); r.run(); r.push(2); r.g.flush(); r.jobs.push(() => ({ n: 'gdi' })); r.push(3); r.run(); assert.deepStrictEqual(r.drawn, [1, 2, 'gdi'], '一般視窗畫面之前先畫完等著的'); r.frame(); assert.deepStrictEqual(r.drawn, [1, 2, 'gdi', 3]); assert.deepStrictEqual(r.dropped, []); }
{ const r = rig(); r.push(1); r.g.flush(); r.jobs.push(() => ({ n: 'gdi' })); r.push(2); r.g.flush(); r.run(); assert.deepStrictEqual(r.drawn, [1, 'gdi', 2], '還在排隊的不可被後面的畫面換掉'); }
{ const r = rig(); r.push(1); r.run(); r.push(2, 1, [0, 0, 320, 240]); r.push(3, 1, [320, 0, 320, 240]); r.frame(); assert.deepStrictEqual(r.drawn, [1, 2, 3], '只更新一部分的不可互相丟掉'); r.push(4, 1, [0, 0, 100, 100]); r.push(5); r.frame(); r.frame(); assert.deepStrictEqual(r.drawn, [1, 2, 3, 5]); assert.deepStrictEqual(r.dropped, [4], '被整面蓋滿才丟'); }
{ const r = rig(); r.push(1, 1); r.push(2, 2); r.run(); assert.deepStrictEqual(r.drawn, [1, 2], '不同視窗各自計算'); r.push(3, 1); r.push(4, 2); r.frame(); assert.deepStrictEqual(r.drawn, [1, 2, 3, 4]); }
{ const r = rig(); r.push(1); r.run(); r.push(2); r.hidden = true; r.g.poll(); r.run(); assert.deepStrictEqual(r.drawn, [1, 2], '頁面隱藏時補畫'); r.push(3); r.run(); assert.deepStrictEqual(r.drawn, [1, 2, 3], '隱藏時照舊直接畫'); }
{ const r = rig(); r.push(1); r.run(); r.push(2); r.t = 90; r.g.poll(); r.run(); assert.deepStrictEqual(r.drawn, [1]); r.push(3); r.t = 101; r.g.poll(); r.run(); assert.deepStrictEqual(r.drawn, [1, 3], '更新一直不來（視窗被遮住）也會補畫'); }
{ // 亂數：畫的加丟的剛好等於送來的，沒有遺漏也沒有重複；每個視窗畫的順序遞增；最後一張一定畫到
  let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const r = rig(), last = {}, win = {}; let n = 0;
  for (let k = 0; k < 20000; k++) { const a = rnd(10); if (a < 6) { const h = 1 + rnd(3); n++; win[n] = h; last[h] = n; const p = rnd(4) === 0; r.push(n, h, p ? [rnd(300), rnd(200), 100, 100] : undefined); } else if (a === 6) r.g.flush(); else if (a === 7) r.run(); else if (a === 8) { r.t += rnd(80); r.hidden = rnd(5) === 0; r.g.poll(); } else r.frame(); }
  r.g.flush(); r.run();
  assert.strictEqual(new Set([...r.drawn, ...r.dropped]).size, n); assert.strictEqual(r.drawn.length + r.dropped.length, n);
  for (const h of [1, 2, 3]) { const d = r.drawn.filter((x) => win[x] === h); for (let k = 1; k < d.length; k++) assert(d[k] > d[k - 1], '同一視窗的順序'); assert.strictEqual(d[d.length - 1], last[h]); } }
console.log('frame_gate：全部通過');
