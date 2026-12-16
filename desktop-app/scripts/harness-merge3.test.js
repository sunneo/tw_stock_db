/* harness-merge3 練習測試（移植自 ar-app/.llama-qwen/merge3.py 的 PRACTICE 與 generated 偵測）。
 *
 * 用法（在 desktop-app/ 目錄）：  node scripts/harness-merge3.test.js
 * 每題驗證：合併結果（或衝突種類）、idempotent、swap 對稱。
 * 期望值寫法：null＝期望衝突（種類不限）；{conflict: 種類}＝期望指定衝突種類；陣列＝期望合併結果。
 */
'use strict';

var M = require('../renderer/src/harness/merge3_core.js');

function rng(n, f) { var a = []; for (var i = 0; i < n; i++) { a.push(f(i)); } return a; }

// 與 merge3.py PRACTICE 逐題相同（順序、輸入、期望值）
var CASES = [
  ['one-side', ['a', 'b', 'c'], ['a', 'B', 'c'], ['a', 'b', 'c'], ['a', 'B', 'c']],
  ['disjoint', ['a', 'b', 'c', 'd'], ['A', 'b', 'c', 'd'], ['a', 'b', 'c', 'D'], ['A', 'b', 'c', 'D']],
  ['same-change', ['a', 'b'], ['a', 'X'], ['a', 'X'], ['a', 'X']],
  ['both-append', ['item1'], ['item1', 'item2'], ['item1', 'item3'], ['item1', 'item2', 'item3']],
  ['import-union', ['import os', 'main()'], ['import os', 'import sys', 'main()'], ['import json', 'import os', 'main()'], ['import json', 'import os', 'import sys', 'main()']],
  ['version-bump', ['version = 1.2.3'], ['version = 1.3.0'], ['version = 1.2.4'], ['version = 1.3.0']],
  ['whitespace', ['x = 1'], ['x=1'], ['x = 2'], ['x = 2']],
  ['both-modified', ['timeout = 30'], ['timeout = 60'], ['timeout = 10'], null],
  ['delete-vs-modify', ['a', 'b', 'c'], ['a', 'c'], ['a', 'B', 'c'], null],
  ['insert-middle-both', ['a', 'c'], ['a', 'x', 'c'], ['a', 'y', 'c'], null],
  // --- 2026-12-16 20:59 輪 ---
  ['whitespace-vs-content', ['x = 1'], ['x=1'], ['x = 2'], ['x = 2']],
  ['indent-vs-content', ['    x=1'], ['        x=1'], ['    x=2'], null],
  ['delete-import-vs-modify', ['import os', 'main()'], ['main()'], ['import os.path', 'main()'], null],
  ['add-add-empty', [], ['def f():', ' return 1'], ['def g():', ' return 2'], null],
  ['add-one-side-empty', [], [], ['a'], ['a']],
  ['version-down-vs-up', ['v=2.0.0'], ['v=1.9.9'], ['v=2.0.1'], null],
  ['both-delete', ['a', 'b', 'c'], ['a', 'c'], ['a', 'c'], ['a', 'c']],
  ['both-insert-same-middle', ['a', 'c'], ['a', 'x', 'c'], ['a', 'x', 'c'], ['a', 'x', 'c']],
  ['both-insert-head', ['a'], ['x', 'a'], ['y', 'a'], null],
  ['block-move-vs-edit', ['a', 'b', 'c', 'd', 'e'], ['a', 'c', 'd', 'b', 'e'], ['a', 'b', 'c', 'd', 'E'], ['a', 'c', 'd', 'b', 'E']],
  ['duplicate-lines', ['x', 'x', 'y'], ['x', 'y'], ['x', 'x', 'Y'], ['x', 'Y']],
  ['multiline-replace-vs-edit', ['a', 'b', 'c', 'd'], ['a', 'B', 'd'], ['a', 'b', 'c', 'D'], ['a', 'B', 'D']],
  ['rename-vs-body-edit', ['def foo():', ' return 1', 'foo()'], ['def bar():', ' return 1', 'bar()'], ['def foo():', ' return 2', 'foo()'], ['def bar():', ' return 2', 'bar()']],
  ['adjacent-lines', ['a', 'b'], ['A', 'b'], ['a', 'B'], ['A', 'B']],
  ['append-dup-union', ['item1'], ['item1', 'item2', 'item2'], ['item1', 'item3'], ['item1', 'item2', 'item3']],
  ['large-disjoint',
    rng(500, function (i) { return 'line' + i; }),
    ['HEAD'].concat(rng(499, function (i) { return 'line' + (i + 1); })),
    rng(499, function (i) { return 'line' + i; }).concat(['TAIL']),
    ['HEAD'].concat(rng(498, function (i) { return 'line' + (i + 1); }), ['TAIL'])],
  // --- 2026-12-16 21:09 輪 ---
  ['delete-vs-whitespace', ['a', 'b', 'c'], ['a', 'c'], ['a', 'b  ', 'c'], ['a', 'c']],
  ['insert-prefix', ['a', 'c'], ['a', 'x', 'c'], ['a', 'x', 'y', 'c'], ['a', 'x', 'y', 'c']],
  ['insert-suffix', ['a', 'c'], ['a', 'x', 'c'], ['a', 'y', 'x', 'c'], ['a', 'y', 'x', 'c']],
  ['multi-version-incomparable', ['a=1.0.0 b=1.0.0'], ['a=2.0.0 b=1.1.0'], ['a=1.5.0 b=2.0.0'], { conflict: 'version-incomparable' }],
  ['multi-version-dominance', ['a=1.0.0 b=1.0.0'], ['a=2.0.0 b=2.0.0'], ['a=1.5.0 b=1.5.0'], ['a=2.0.0 b=2.0.0']],
  ['version-equal-format', ['version = 1.2.3'], ['version=1.3.0'], ['version  =  1.3.0'], ['version  =  1.3.0']],
  ['move-vs-delete', ['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'a'], ['b', 'c', 'd'], { conflict: 'move-vs-delete' }],
  ['move-vs-move', ['a', 'b', 'c', 'd', 'e'], ['b', 'c', 'd', 'e', 'a'], ['b', 'c', 'a', 'd', 'e'], { conflict: 'move-vs-move' }],
  ['copy-vs-delete', ['a', 'b', 'c'], ['a', 'b', 'c', 'b'], ['a', 'c'], ['a', 'c', 'b']],
  ['both-move-same', ['a', 'b', 'c', 'd'], ['b', 'c', 'a', 'd'], ['b', 'c', 'a', 'd'], ['b', 'c', 'a', 'd']],
  ['insert-vs-adjacent-edit', ['a', 'b'], ['a', 'x', 'b'], ['a', 'B'], ['a', 'x', 'B']],
  ['delete-import-vs-add-import', ['import os', 'main()'], ['main()'], ['import os', 'import sys', 'main()'], ['import sys', 'main()']],
  ['add-add-identical', [], ['x', 'y'], ['x', 'y'], ['x', 'y']],
  // --- 2026-12-16 21:19 輪 ---
  ['ws-equal-content', ['x=1'], ['x=2'], ['x = 2'], ['x = 2']],
  ['ws-both-sides', ['x = 1'], ['x= 1'], ['x =1'], ['x =1']],
  ['import-replace-both', ['import os', 'main()'], ['import os as o', 'main()'], ['from os import path', 'main()'], { conflict: 'import-replace' }],
  ['delete-all-vs-whitespace', ['a', 'b'], [], ['a ', 'b  '], []],
  ['delete-all-vs-modify', ['a', 'b'], [], ['a', 'B'], { conflict: 'delete-vs-modify' }],
  ['rename-vs-rename', ['def foo():', ' return 1'], ['def bar():', ' return 1'], ['def baz():', ' return 1'], { conflict: 'both-modified' }],
  ['move-vs-edit-inside', ['a', 'b', 'c', 'd', 'e'], ['a', 'c', 'd', 'b', 'e'], ['a', 'B', 'c', 'd', 'e'], { conflict: 'delete-vs-modify' }],
  ['append-overlap-union', ['item1'], ['item1', 'x', 'y'], ['item1', 'y', 'z'], ['item1', 'x', 'y', 'z']],
  ['version-plus-comment', ['v=1.2.3 # stable'], ['v=1.3.0 # beta'], ['v=1.2.4 # stable'], { conflict: 'both-modified' }],
  ['trailing-blanks-both', ['a'], ['a', ''], ['a', '', ''], ['a', '', '']],
  // --- 2026-12-16 21:29 輪 ---
  ['insert-subsequence', ['a', 'c'], ['a', 'x', 'c'], ['a', 'y', 'x', 'z', 'c'], ['a', 'y', 'x', 'z', 'c']],
  ['both-insert-diff-order', ['a', 'c'], ['a', 'x', 'y', 'c'], ['a', 'y', 'x', 'c'], { conflict: 'both-insert' }],
  ['delete-vs-whitespace-blank', ['a', 'b', 'c'], ['a', 'c'], ['a', 'b ', '', 'c'], ['a', 'c']],
  ['version-format-vs-bump', ['v=1.2.3'], ['v = 1.2.3'], ['v=1.3.0'], ['v=1.3.0']],
  ['tab-indent-vs-content', ['\tx=1'], ['    x=1'], ['\tx=2'], { conflict: 'both-modified' }],
  ['append-vs-delete-last', ['a', 'b'], ['a', 'b', 'c'], ['a'], ['a', 'c']],
  ['insert-inside-deleted', ['a', 'b', 'c'], ['a', 'c'], ['a', 'b', 'x', 'c'], ['a', 'x', 'c']],
  ['duplicate-move-vs-delete', ['x', 'x', 'y'], ['x', 'y', 'x'], ['x', 'y'], { conflict: 'move-vs-delete' }],
  ['case-only-both', ['name=Foo'], ['name=foo'], ['name=FOO'], { conflict: 'both-modified' }],
  ['split-line-vs-edit', ['x=1+2'], ['x=1', 'y=2'], ['x=1+3'], { conflict: 'both-modified' }],
  ['import-replace-vs-add', ['import os', 'main()'], ['import sys', 'main()'], ['import os', 'import json', 'main()'], ['import sys', 'import json', 'main()']],
  ['unicode-disjoint', ['標題', '內容', '結尾'], ['新標題', '內容', '結尾'], ['標題', '內容', '新結尾'], ['新標題', '內容', '新結尾']],
  // --- 2026-12-16 21:39 輪 ---
  ['append-code-blocks', ['def a():', ' pass'], ['def a():', ' pass', 'def b():', ' return 1'], ['def a():', ' pass', 'def c():', ' return 2'], ['def a():', ' pass', 'def b():', ' return 1', 'def c():', ' return 2']],
  ['append-same-function', ['def a():', ' pass'], ['def a():', ' pass', 'def b():', ' return 1'], ['def a():', ' pass', 'def b():', ' return 2'], { conflict: 'both-insert' }],
  ['import-blank-union', ['import os', 'main()'], ['import os', 'import sys', '', 'main()'], ['import json', 'import os', 'main()'], ['import json', 'import os', 'import sys', '', 'main()']],
  ['move-block-vs-edit', ['a', 'b', 'c', 'd', 'e'], ['c', 'd', 'a', 'b', 'e'], ['a', 'b', 'c', 'd', 'E'], ['c', 'd', 'a', 'b', 'E']],
  ['add-add-prefix', [], ['a'], ['a', 'b'], ['a', 'b']],
  ['insert-import-vs-code', ['a', 'c'], ['a', 'import x', 'c'], ['a', 'setup()', 'c'], { conflict: 'both-insert' }],
  ['version-two-places', ['a=1.0.0', 'b=1.0.0'], ['a=2.0.0', 'b=1.0.0'], ['a=1.0.0', 'b=2.0.0'], ['a=2.0.0', 'b=2.0.0']],
  ['append-blank-separator', ['a'], ['a', '', 'x'], ['a', '', 'y'], ['a', '', 'x', 'y']],
  ['replace-expand-vs-disjoint', ['a', 'b', 'c'], ['a', 'b1', 'b2', 'c'], ['a', 'b', 'C'], ['a', 'b1', 'b2', 'C']],
  ['delete-block-vs-edit-outside', ['a', 'b', 'c', 'd'], ['a', 'd'], ['a', 'b', 'c', 'D'], ['a', 'D']],
  // --- 2026-12-16 21:49 輪 ---
  // 字串內空白是語意：不可誤判 whitespace-only 而遺失修改
  ['ws-in-string-vs-content', ['x = "a b"'], ['x="ab"'], ['x = "a c"'], { conflict: 'both-modified' }],
  ['ws-outside-string-only', ['x = "a b"'], ['x="a b"'], ['x = "a c"'], ['x = "a c"']],
  ['ws-equal-string-preserved', ['x=1'], ['x="a b"'], ['x = "a b"'], ['x = "a b"']],
  ['comment-vs-code', ['x=1 # old'], ['x=1 # new'], ['x=2 # old'], { conflict: 'both-modified' }],
  ['reorder-import-vs-add', ['import sys', 'import os', 'main()'], ['import os', 'import sys', 'main()'], ['import sys', 'import os', 'import json', 'main()'], ['import os', 'import sys', 'import json', 'main()']],
  ['append-blank-blocks', ['a'], ['a', '', 'def b():', ' return 1'], ['a', '', 'def c():', ' return 2'], ['a', '', 'def b():', ' return 1', '', 'def c():', ' return 2']],
  ['both-indent-diff', ['x=1'], [' x=1'], ['  x=1'], { conflict: 'both-modified' }],
  ['insert-imports-middle', ['a', 'c'], ['a', 'import sys', 'c'], ['a', 'import json', 'c'], ['a', 'import json', 'import sys', 'c']],
  ['delete-vs-comment', ['a', 'b', 'c'], ['a', 'c'], ['a', 'b # note', 'c'], { conflict: 'delete-vs-modify' }],
  ['move-vs-copy', ['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'a'], ['a', 'b', 'c', 'd', 'a'], ['b', 'c', 'd', 'a']],
  ['base-blank-both', [''], ['a'], ['b'], { conflict: 'both-modified' }],
  ['version-leading-zero', ['v=01.02.03'], ['v=1.3.0'], ['v=1.2.4'], ['v=1.3.0']]
];

function eqArr(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) { return false; }
  for (var k = 0; k < a.length; k++) { if (a[k] !== b[k]) { return false; } }
  return true;
}

// 單題判定；回傳 { name, passed, detail }
function judgeCase(c) {
  var name = c[0], base = c[1], ours = c[2], theirs = c[3], expected = c[4];
  var v = M.verifyStable(base, ours, theirs);
  var sw = M.merge3(base, theirs, ours);
  var passed, detail;
  if (expected === null || (expected !== null && !Array.isArray(expected))) {
    passed = v.conflicts.length > 0 && sw.conflicts.length > 0;
    var kind = v.conflicts.length ? v.conflicts[0].kind : '-';
    if (expected !== null) {
      passed = passed && kind === expected.conflict && sw.conflicts[0].kind === expected.conflict;
    }
    detail = 'conflict=' + kind;
  } else {
    passed = eqArr(v.merged, expected) && v.conflicts.length === 0 && v.idempotent && v.symmetric;
    detail = v.note;
  }
  return { name: name, passed: passed, detail: detail };
}

// generated 偵測與 mergeFile 的案例
var GEN_CASES = [
  { name: 'gen-name manifest.json', fn: function () { return M.isGenerated('manifest.json', '') === true; } },
  { name: 'gen-name update-manifest', fn: function () { return M.isGenerated('desktop-app/update-manifest.js', '') === true; } },
  { name: 'gen-name .min.js', fn: function () { return M.isGenerated('vendor/lib.min.js', '') === true; } },
  { name: 'gen-name .bundle.', fn: function () { return M.isGenerated('dist/app.bundle.js', '') === true; } },
  { name: 'gen-name bundle.js', fn: function () { return M.isGenerated('build/bundle.js', '') === true; } },
  { name: 'gen-name -bundle', fn: function () { return M.isGenerated('src/api-bundle.js', '') === true; } },
  { name: 'gen-name .gen.', fn: function () { return M.isGenerated('schema.gen.ts', '') === true; } },
  { name: 'gen-name generated in file name', fn: function () { return M.isGenerated('notes-generated.md', '') === true; } },
  { name: 'gen-name backslash path', fn: function () { return M.isGenerated('win\\dist\\manifest.json', '') === true; } },
  { name: 'gen-name dir not counted', fn: function () { return M.isGenerated('src/generated/types.ts', '') === false; } },
  { name: 'gen-name plain app.js', fn: function () { return M.isGenerated('src/app.js', '') === false; } },
  { name: 'gen-name generator.js not generated', fn: function () { return M.isGenerated('generator.js', '') === false; } },
  { name: 'gen-content @generated', fn: function () { return M.isGenerated('src/a.js', '// @generated by tool\nx') === true; } },
  { name: 'gen-content DO NOT EDIT', fn: function () { return M.isGenerated('src/a.js', '/* DO NOT EDIT */') === true; } },
  { name: 'gen-content generatedAt', fn: function () { return M.isGenerated('src/a.js', 'const generatedAt = 1;') === true; } },
  { name: 'gen-content marker at 1990 inside head', fn: function () { return M.isGenerated('src/a.js', new Array(1991).join('x') + '@generated') === true; } },
  { name: 'gen-content marker after 2000 chars ignored', fn: function () { return M.isGenerated('src/a.js', new Array(2001).join('x') + '@generated') === false; } },
  { name: 'gen-content plain text', fn: function () { return M.isGenerated('src/a.js', 'plain text') === false; } },
  { name: 'mergeFile generated path -> regenerate', fn: function () {
    var r = M.mergeFile('manifest.json', 'a', 'b', 'c');
    return r.merged === null && r.conflicts.length === 1 && r.conflicts[0].kind === 'generated-regenerate' && r.conflicts[0].path === 'manifest.json';
  } },
  { name: 'mergeFile marker only in theirs -> regenerate', fn: function () {
    var r = M.mergeFile('src/a.js', 'x', 'x', '// @generated\nx');
    return r.merged === null && r.conflicts[0].kind === 'generated-regenerate';
  } },
  { name: 'mergeFile marker only in base -> still merges', fn: function () {
    var r = M.mergeFile('src/a.js', 'generated by x\na', 'b\na', 'c\na');
    return r.merged !== null && r.conflicts.length === 1 && r.conflicts[0].kind === 'both-modified';
  } },
  { name: 'mergeFile clean merge via splitLines', fn: function () {
    var r = M.mergeFile('src/a.js', 'x\ny\n', 'X\ny\n', 'x\nY\n');
    return eqArr(r.merged, ['X', 'Y']) && r.conflicts.length === 0;
  } }
];

function runAll() {
  var ok = 0, total = CASES.length, lines = [];
  for (var i = 0; i < CASES.length; i++) {
    var j = judgeCase(CASES[i]);
    if (j.passed) { ok++; }
    lines.push('[' + (j.passed ? 'OK' : 'FAIL') + '] ' + j.name + ': ' + j.detail);
  }
  lines.forEach(function (l) { console.log(l); });
  console.log(ok + '/' + total);

  var gok = 0;
  for (var g = 0; g < GEN_CASES.length; g++) {
    var pass = false;
    try { pass = !!GEN_CASES[g].fn(); } catch (e) { pass = false; }
    if (pass) { gok++; }
    console.log('[' + (pass ? 'OK' : 'FAIL') + '] ' + GEN_CASES[g].name);
  }
  console.log('generated 偵測 ' + gok + '/' + GEN_CASES.length);
  return ok === total && gok === GEN_CASES.length ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = runAll();
}

module.exports = { CASES: CASES, GEN_CASES: GEN_CASES, judgeCase: judgeCase };
