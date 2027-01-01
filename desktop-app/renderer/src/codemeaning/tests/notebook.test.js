'use strict';
const assert = require('assert'), cp = require('child_process'), N = require('../notebook_core.js'); let n = 0; const ok = (a, m) => { n++; assert.ok(a, m); }, eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };
const py = (code) => cp.spawnSync('python3', ['-'], { input: code, windowsHide: true, encoding: 'utf8' });
const nb = { cells: [{ cell_type: 'markdown', id: 'a1', metadata: {}, source: ['# 標題\n', 'x'] }, { cell_type: 'code', execution_count: 3, id: 'b2', metadata: {}, outputs: [{ output_type: 'stream', name: 'stdout', text: ['5\n'] }], source: ['%matplotlib inline\n', 'import math\n', 'total = 5\n', 'print(total)'] }, { cell_type: 'code', execution_count: 4, id: 'c3', metadata: {}, outputs: [], source: 'files = !ls\nprint(math.pi, total)' }], metadata: { kernelspec: { language: 'python', name: 'python3' } }, nbformat: 4, nbformat_minor: 5 };
// Python 自己寫出來的檔案，不改就逐字元一樣（含 1.0、大整數、中文）
const made = py('import json,sys\nnb = json.loads(' + JSON.stringify(JSON.stringify(nb)) + ')\nnb["metadata"]["v"] = 1.0\nnb["metadata"]["big"] = 12345678901234567890\nsys.stdout.reconfigure(encoding="utf-8")\njson.dump(nb, sys.stdout, ensure_ascii=False, indent=1)\nprint()').stdout;
if (typeof JSON.rawJSON === 'function') eq(N.stringify(N.parse(made)), made); else console.log('（這個 Node 沒有 JSON.rawJSON：略過 1.0／大整數的逐字元比對）');
const plain = JSON.stringify(nb, null, 1) + '\n'; eq(N.stringify(N.parse(plain)), plain); const esc = plain.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); eq(N.stringify(N.parse(esc)), esc);
// 改一格：其他格一個字都不動，那一格的舊輸出清掉
let r = N.edit(plain, [{ cell: 2, search: 'total = 5', replace: 'total = 6' }]); eq(r.changed, [2]); let a = JSON.parse(r.text); eq(a.cells[1].outputs, []); eq(a.cells[1].execution_count, null); eq(a.cells[0], nb.cells[0]); eq(a.cells[2], nb.cells[2]); eq(a.cells[1].source[2], 'total = 6\n');
r = N.edit(plain, [{ add_after: 1, type: 'code', source: 'a = 1' }, { add_after: 1, type: 'markdown', source: 'b' }, { delete_cell: 3 }, { cell: 2, source: 'print(1)' }]); a = JSON.parse(r.text); eq(a.cells.map((c) => N.source(c)), ['# 標題\nx', 'a = 1', 'b', 'print(1)']); ok(new Set(a.cells.map((c) => c.id)).size === 4);
assert.throws(() => N.edit(plain, [{ cell: 2, search: 'total', replace: 'x' }]), /2 次/); assert.throws(() => N.edit(plain, [{ cell: 9, source: '' }]), /沒有第 9 格/); assert.throws(() => N.parse('{"worksheets":[]}'), /nbformat 3/); assert.throws(() => N.parse('{x'), /JSON/); n += 4;
eq(N.edit(plain, [{ cell: 3, source: nb.cells[2].source }]).text, plain);
// 語法檢查：魔術指令不是錯誤；壞掉的格與沒定義的名稱要指到格與行
const check = (t) => { const o = py(N.checkProgram(t)); ok(/FA_NB_DONE/.test(o.stdout), o.stderr); return N.problems(o.stdout, 'a.ipynb').map((x) => x.text); };
eq(check(plain), []); let t = check(N.edit(plain, [{ cell: 3, source: 'def f(:\n  pass' }]).text); eq(t.length, 1); ok(/第 3 格第 1 行/.test(t[0]), t[0]);
t = check(N.edit(plain, [{ cell: 2, search: 'total = 5\nprint(total)', replace: 'sum_ = 5' }]).text); eq(t.length, 1); ok(/第 3 格.*total/.test(t[0]), t[0]);
eq(check(N.edit(plain, [{ cell: 3, source: '%%bash\necho $(x' }]).text), []); eq(check(N.edit(plain, [{ cell: 3, source: 'await foo()\n[q for q in range(3)]\nfoo = 中 = "中"' }]).text), []);
const julia = JSON.parse(plain); julia.metadata.kernelspec.language = 'julia'; eq(N.checkProgram(JSON.stringify(julia)), null); ok(/# %% \[2\] code[\s\S]*# → 5/.test(N.view(plain)));
console.log('PASS 筆記本：' + n);
