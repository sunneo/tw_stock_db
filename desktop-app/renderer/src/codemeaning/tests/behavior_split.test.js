// 行為拆解：混在同一個迴圈的演算法要分得開、拆出來的每一條單獨執行要得到跟原函式一樣的值；安全檢查只記錄不丟。
'use strict';
const assert = require('assert'), cp = require('child_process');
const B = require('../behavior_split.js'), Convert = require('../vendor/javascripts/spe_convert.js');
let n = 0; const ok = (a, m) => { n++; assert.ok(a, m); }, eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };
(async () => {
    const env = await require('./ts_env.js')(); if (!env) { console.log('略過行為拆解測試：找不到文法（WebServices 的 treesitter 或 FA_TS_DIR）'); return; }
    const C = Convert(env.parser), fn = async (s, l) => (await C.toIR(s, l)).ir.body.find((x) => x.k === 'func');
    const vars = (r) => r.streams.filter((s) => s.role === 'compute').map((s) => s.vars.join('+')).sort();
    // 1. 三個演算法共用一個中間值、兩個檢查、一行除錯輸出
    const src = 'import sys\ndef stats(a):\n    if a is None:\n        raise ValueError("x")\n    if len(a) == 0:\n        return 0\n    s = 0\n    best = a[0] * a[0]\n    n = {}\n    for x in a:\n        y = x * x\n        s += y\n        if y > best:\n            best = y\n        n[x] = n.get(x, 0) + 1\n    print("dbg", s, file=sys.stderr)\n    return s, best, n\n';
    let r = B.split(await fn(src, 'py'));
    eq(vars(r), ['best', 'n', 's']); eq(r.mixed.length, 1); eq(r.mixed[0].streams.length, 3); eq(r.mixed[0].loop, 10);
    eq(r.shared.map((x) => [x.name, x.usedBy.length]), [['y', 2]]); eq(r.guards.map((g) => [g.line, g.kind]), [[3, 'raise'], [5, 'early-return']]); eq(r.aux.map((a) => a.line), [16]);
    // 拆出來的每一條真的執行，值要等於原函式的那一個
    const parts = r.streams.filter((s) => s.separable); eq(parts.length, 3); let py = src;
    for (const s of parts) { const e = await C.emit({ ir: 'fa-core-ir', v: 1, src: { lang: 'python' }, name: 'M', imports: [], body: [s.func] }, 'py'); ok(e.ok !== false && e.code, JSON.stringify(e)); py += '\n' + e.code; }
    py += '\nfor t in ([3,1,3,-5],[2],[0,0,7]):\n    w = stats(t)\n    assert stats_s(t) == w[0] and stats_best(t) == w[1] and stats_n(t) == w[2], (t, w, stats_s(t), stats_best(t), stats_n(t))\nprint("same")\n';
    const run = cp.spawnSync('python3', ['-c', py], { encoding: 'utf8', windowsHide: true }); eq(run.stdout.trim(), 'same', run.stderr + py);
    // 2. 一個演算法：狀態互相依賴，不可以被拆
    r = B.split(await fn('def bs(a, v):\n    lo = 0\n    hi = len(a) - 1\n    while lo <= hi:\n        m = (lo + hi) // 2\n        if a[m] == v:\n            return m\n        if a[m] < v:\n            lo = m + 1\n        else:\n            hi = m - 1\n    return -1\n', 'py')); eq(r.mixed, []); eq(vars(r).length, 1);
    r = B.split(await fn('def fib(n):\n    a = 0\n    b = 1\n    for i in range(n):\n        t = a + b\n        a = b\n        b = t\n    return a\n', 'py')); eq(r.mixed, []); eq(vars(r).length, 1); eq(r.guards, []);
    // 3. 前一條餵給後一條是串接，不是混合
    r = B.split(await fn('def peak(a):\n    s = 0\n    best = 0\n    for x in a:\n        s += x\n        if s > best:\n            best = s\n    return best\n', 'py')); eq(r.mixed, []); eq(r.chained.length, 1); const sv = r.streams.find((x) => x.vars[0] === 's').id; eq(r.chained[0].from, sv);
    // 4. while 的位置變數不是演算法；C 的寫法也一樣
    r = B.split(await fn('int f(int *a, int n)\n{\n    if (!a)\n        return -1;\n    int i = 0, s = 0, c = 0;\n    while (i < n) {\n        s += a[i];\n        if (a[i] > 10)\n            c++;\n        i++;\n    }\n    return s - c;\n}\n', 'c')); eq(vars(r), ['c', 's']); eq(r.streams.filter((s) => s.role === 'index').map((s) => s.vars[0]), ['i']); eq(r.mixed.length, 1); eq(r.guards.map((g) => g.kind), ['early-return']); eq(r.combine.length, 1);
    // 5. 迴圈裡直接回傳：說明為什麼不能拆
    r = B.split(await fn('def f(a, v):\n    s = 0\n    c = 0\n    for x in a:\n        s += x\n        c += 1\n        if x == v:\n            return s\n    return c\n', 'py')); ok(r.streams.every((s) => !s.separable && s.why)); eq(r.mixed.length, 1);
    // 6. 遞迴的終止條件是演算法，不是檢查；兩個先後的迴圈不算混在一起
    r = B.split(await fn('def f(n):\n    if n == 0:\n        return 1\n    return n * f(n - 1)\n', 'py')); eq(r.guards, []);
    r = B.split(await fn('def f(a):\n    s = 0\n    for x in a:\n        s += x\n    p = 1\n    for x in a:\n        p *= x\n    return s + p\n', 'py')); eq(r.mixed, []); eq(vars(r), ['p', 's']);
    // 7. 提早離開：break 的條件會影響另一條，所以不是獨立的
    r = B.split(await fn('def f(a):\n    s = 0\n    c = 0\n    for x in a:\n        s += x\n        if s > 100:\n            break\n        c += 1\n    return s, c\n', 'py')); eq(r.mixed, []); eq(r.chained.length, 1);
    console.log('PASS 行為拆解：' + n);
})().catch((e) => { console.error('FAIL', e.stack || e); process.exit(1); });
