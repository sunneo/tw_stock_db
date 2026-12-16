/* harness-port 練習測試（移植自 ar-app/.llama-qwen/port.py 的 PRACTICE 與 SEQUENCE_PRACTICE，共 54 題）。
 *
 * 用法（在 desktop-app/ 目錄）：  node scripts/harness-port.test.js
 * 輸出格式與 port.py --practice 逐行相同（OK／FAIL 行與最後的 通過/總數），可直接 diff 比對。
 * 另加 [extra] 行：參考版沒有的額外檢查（字邊界、回退、版本比較），不計入 54 題。
 * 任一題失敗或 extra 失敗即結束碼 1。
 */
'use strict';

var P = require('../renderer/src/harness/port_core.js');

function pyBool(v) { return v ? 'True' : 'False'; }
function pyList(arr) { return '[' + arr.map(function (x) { return "'" + x + "'"; }).join(', ') + ']'; }
function eqList(a, b) {
  if (a.length !== b.length) { return false; }
  for (var k = 0; k < a.length; k++) { if (a[k] !== b[k]) { return false; } }
  return true;
}
function rep(n, f) { var a = []; for (var i = 0; i < n; i++) { a.push(f(i)); } return a; }

// 單題 patch 建構（欄位名與 port.py 相同）
function pa(cb, removed, added, ca, requires) {
  var o = { context_before: cb, removed: removed, added: added, context_after: ca };
  if (requires) { o.requires = requires; }
  return o;
}

// ---------- PRACTICE（47 題，與 port.py 逐題相同順序、輸入、期望值） ----------
// 欄位：name, target, patch, direction, expectOk, opts { tv, expectMethod, expectLines }
var PRACTICE = [
  { name: 'upgrade-exact', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f', mode='r')"], ['run()']),
    direction: 'upgrade', ok: true },
  { name: 'backport-rename', target: ['legacy_init()', "x = old_api_open('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = api_open_v2('f')"], ["x = api_open_v2('f', mode='r')"], ['run()']),
    direction: 'backport', ok: true },
  { name: 'fuzzy-whitespace', target: ['def f():', '    return  1', 'main()'],
    patch: pa(['def f():'], ['return 1'], ['return 2'], ['main()']),
    direction: 'upgrade', ok: true },
  { name: 'context-drifted', target: ['a()', 'b()', 'c()', 'value = compute(1)', 'd()'],
    patch: pa(['a()'], ['value = compute(1)'], ['value = compute(2)'], ['d()']),
    direction: 'upgrade', ok: true },
  { name: 'unapplicable', target: ['completely', 'different', 'file'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f', mode='r')"], ['run()']),
    direction: 'upgrade', ok: false },
  // --- 2026-12-16 20:59 輪 ---
  { name: 'already-applied', target: ['init_runtime()', "x = api_open_v2('f', mode='r')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f', mode='r')"], ['run()']),
    direction: 'upgrade', ok: true },
  { name: 'ambiguous-context', target: ['a()', 'v=1', 'b()', 'a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()']),
    direction: 'upgrade', ok: false },
  { name: 'rename-word-boundary', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f'); old_api_open_extra()"], ['run()']),
    direction: 'upgrade', ok: true },
  { name: 'drift-far-unique-removed', target: ['a()'].concat(rep(10, function (i) { return 's' + i + '()'; }), ['value = compute(1)', 'd()']),
    patch: pa(['a()'], ['value = compute(1)'], ['value = compute(2)'], ['d()']),
    direction: 'upgrade', ok: true },
  { name: 'version-gate-blocked', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f', mode='r')"], ['run()'], { api_open_v2: '2.0' }),
    direction: 'upgrade', ok: false, opts: { tv: '1.5' } },
  { name: 'version-gate-ok', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f', mode='r')"], ['run()'], { api_open_v2: '2.0' }),
    direction: 'upgrade', ok: true, opts: { tv: '2.1' } },
  { name: 'pure-delete', target: ['a()', 'debug_log()', 'b()'],
    patch: pa(['a()'], ['debug_log()'], [], ['b()']),
    direction: 'upgrade', ok: true },
  { name: 'pure-insert', target: ['a()', 'b()'],
    patch: pa(['a()'], [], ['setup()'], ['b()']),
    direction: 'upgrade', ok: true },
  // --- 2026-12-16 21:09 輪 ---
  { name: 'version-pad-equal', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0' }),
    direction: 'upgrade', ok: true, opts: { tv: '2' } },
  { name: 'version-gate-unknown-target', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0' }),
    direction: 'upgrade', ok: false, opts: { expectMethod: 'gated', expectLines: ['a()', 'v=1', 'b()'] } },
  { name: 'already-applied-false-positive', target: ['other()', 'v=2', 'z()', 'q()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()']),
    direction: 'upgrade', ok: false },
  { name: 'already-applied-one-side-context', target: ['a()', 'v=2', 'drifted()', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()']),
    direction: 'upgrade', ok: true, opts: { expectMethod: 'already-applied' } },
  { name: 'anchor-multiline-mismatch', target: ['a()', 'value = compute(1)', 'keep_me()', 'b()'],
    patch: pa(['a()'], ['value = compute(1) + 0', 'other()'], ['value = compute(2)'], ['b()']),
    direction: 'upgrade', ok: false, opts: { expectLines: ['a()', 'value = compute(1)', 'keep_me()', 'b()'] } },
  { name: 'pure-delete-already-applied', target: ['a()', 'b()'],
    patch: pa(['a()'], ['debug_log()'], [], ['b()']),
    direction: 'upgrade', ok: true, opts: { expectMethod: 'already-applied' } },
  { name: 'insert-ambiguous-context', target: ['a()', 'b()', 'a()', 'b()'],
    patch: pa(['a()'], [], ['setup()'], ['b()']),
    direction: 'upgrade', ok: false, opts: { expectMethod: 'ambiguous' } },
  // --- 2026-12-16 21:19 輪 ---
  { name: 'rename-not-in-string', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f'); log('old_api_open')"], ['run()']),
    direction: 'upgrade', ok: true,
    opts: { expectLines: ['init_runtime()', "x = api_open_v2('f'); log('old_api_open')", 'run()'] } },
  { name: 'insert-into-empty-file', target: [],
    patch: pa([], [], ['setup()'], []),
    direction: 'upgrade', ok: true, opts: { expectLines: ['setup()'] } },
  { name: 'insert-no-anchor-ambiguous', target: ['a()', 'b()'],
    patch: pa([], [], ['setup()'], []),
    direction: 'upgrade', ok: false, opts: { expectMethod: 'ambiguous', expectLines: ['a()', 'b()'] } },
  { name: 'already-applied-stray-removed', target: ['a()', 'v=2', 'b()', 'v=1'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()']),
    direction: 'upgrade', ok: true,
    opts: { expectMethod: 'already-applied', expectLines: ['a()', 'v=2', 'b()', 'v=1'] } },
  { name: 'partial-apply-fails', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1', 'w=1'], ['v=2'], ['b()']),
    direction: 'upgrade', ok: false, opts: { expectLines: ['a()', 'v=1', 'b()'] } },
  { name: 'version-gate-multi-requires', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0', other: '3.0' }),
    direction: 'upgrade', ok: false, opts: { tv: '2.5', expectMethod: 'gated' } },
  // --- 2026-12-16 21:29 輪 ---
  { name: 'rename-in-fstring', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f'); log(f'{old_api_open} ok')"], ['run()']),
    direction: 'upgrade', ok: true,
    opts: { expectLines: ['init_runtime()', "x = api_open_v2('f'); log(f'{api_open_v2} ok')", 'run()'] } },
  { name: 'rename-not-in-fstring-literal', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f'); log(f'old_api_open {{literal}}')"], ['run()']),
    direction: 'upgrade', ok: true,
    opts: { expectLines: ['init_runtime()', "x = api_open_v2('f'); log(f'old_api_open {{literal}}')", 'run()'] } },
  { name: 'version-gate-v-prefix', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0' }),
    direction: 'upgrade', ok: true, opts: { tv: 'v2.0' } },
  { name: 'version-gate-rc-min', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0rc1' }),
    direction: 'upgrade', ok: true, opts: { tv: '2.0' } },
  { name: 'empty-patch-noop', target: ['a()', 'b()'],
    patch: pa([], [], [], []),
    direction: 'upgrade', ok: true, opts: { expectMethod: 'already-applied', expectLines: ['a()', 'b()'] } },
  { name: 'fuzzy-ambiguous', target: ['a()', '  v=1', 'b()', 'a()', '  v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()']),
    direction: 'upgrade', ok: false, opts: { expectMethod: 'ambiguous' } },
  { name: 'removed-twice-context-unique', target: ['a()', 'v=1', 'b()', 'v=1'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()']),
    direction: 'upgrade', ok: true, opts: { expectLines: ['a()', 'v=2', 'b()', 'v=1'] } },
  // --- 2026-12-16 21:39 輪 ---
  { name: 'pure-delete-stray-same-line', target: ['a()', 'debug()', 'b()', 'debug()'],
    patch: pa(['a()'], ['debug()'], [], ['b()']),
    direction: 'upgrade', ok: true, opts: { expectLines: ['a()', 'b()', 'debug()'] } },
  { name: 'version-gate-rc-target', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0' }),
    direction: 'upgrade', ok: false, opts: { tv: '2.0rc1', expectMethod: 'gated' } },
  { name: 'version-gate-rc2-over-rc1', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0rc1' }),
    direction: 'upgrade', ok: true, opts: { tv: '2.0rc2' } },
  { name: 'rename-not-in-format-spec', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f'); log(f'{x:old_api_open}')"], ['run()']),
    direction: 'upgrade', ok: true,
    opts: { expectLines: ['init_runtime()', "x = api_open_v2('f'); log(f'{x:old_api_open}')", 'run()'] } },
  { name: 'rename-not-in-triple-quote', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f'); s = '''old_api_open'''"], ['run()']),
    direction: 'upgrade', ok: true,
    opts: { expectLines: ['init_runtime()', "x = api_open_v2('f'); s = '''old_api_open'''", 'run()'] } },
  { name: 'anchor-similar-line-not-guessed', target: ['a()', 'value = compute(100)', 'b()'],
    patch: pa(['a()'], ['value = compute(101)'], ['value = compute(2)'], ['b()']),
    direction: 'upgrade', ok: false, opts: { expectLines: ['a()', 'value = compute(100)', 'b()'] } },
  { name: 'version-gate-1-10-over-1-9', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '1.9' }),
    direction: 'upgrade', ok: true, opts: { tv: '1.10' } },
  // --- 2026-12-16 21:49 輪 ---
  { name: 'rename-not-in-comment', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f') # old_api_open legacy"], ['run()']),
    direction: 'upgrade', ok: true,
    opts: { expectLines: ['init_runtime()', "x = api_open_v2('f') # old_api_open legacy", 'run()'] } },
  { name: 'rename-not-in-raw-string', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f'); s = r'old_api_open\\d'"], ['run()']),
    direction: 'upgrade', ok: true,
    opts: { expectLines: ['init_runtime()', "x = api_open_v2('f'); s = r'old_api_open\\d'", 'run()'] } },
  { name: 'rename-fstring-nested-string', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patch: pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f'); log(f\"{log('old_api_open')}\")"], ['run()']),
    direction: 'upgrade', ok: true,
    opts: { expectLines: ['init_runtime()', "x = api_open_v2('f'); log(f\"{log('old_api_open')}\")", 'run()'] } },
  { name: 'version-gate-build-metadata', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0' }),
    direction: 'upgrade', ok: true, opts: { tv: '2.0+build5' } },
  { name: 'version-gate-prerelease-label', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0b1' }),
    direction: 'upgrade', ok: false, opts: { tv: '2.0a1', expectMethod: 'gated' } },
  { name: 'version-gate-epoch', target: ['a()', 'v=1', 'b()'],
    patch: pa(['a()'], ['v=1'], ['v=2'], ['b()'], { api: '2.0' }),
    direction: 'upgrade', ok: true, opts: { tv: '1:1.0' } },
  { name: 'fuzzy-negative-indent', target: ['def f():', 'return 1', 'main()'],
    patch: pa(['def f():'], ['    return 1'], ['    return 2'], ['main()']),
    direction: 'upgrade', ok: true, opts: { expectLines: ['def f():', 'return 2', 'main()'] } }
];

// ---------- SEQUENCE_PRACTICE（7 題） ----------
// 欄位：name, target, patches, direction, expectOk, expectLines, tv
var SEQUENCE_PRACTICE = [
  { name: 'dependent-patches-in-order', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patches: [
      pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f', mode='r')"], ['run()']),
      pa(['init_runtime()'], ["x = old_api_open('f', mode='r')"], ["x = old_api_open('f', mode='r'); validate(x)"], ['run()'])
    ],
    direction: 'upgrade', ok: true, expectLines: null, tv: undefined },
  { name: 'dependent-patches-wrong-order', target: ['init_runtime()', "x = api_open_v2('f')", 'run()'],
    patches: [
      pa(['init_runtime()'], ["x = old_api_open('f', mode='r')"], ["x = old_api_open('f', mode='r'); validate(x)"], ['run()']),
      pa(['init_runtime()'], ["x = old_api_open('f')"], ["x = old_api_open('f', mode='r')"], ['run()'])
    ],
    direction: 'upgrade', ok: false, expectLines: null, tv: undefined },
  { name: 'sequence-already-applied', target: ['a()', 'v=2', 'b()'],
    patches: [pa(['a()'], ['v=1'], ['v=2'], ['b()'])],
    direction: 'upgrade', ok: true, expectLines: ['a()', 'v=2', 'b()'], tv: undefined },
  { name: 'sequence-rollback-on-failure', target: ['a()', 'v=1', 'b()'],
    patches: [
      pa(['a()'], ['v=1'], ['v=2'], ['b()']),
      pa(['x()'], ['nope'], ['y'], ['z()'])
    ],
    direction: 'upgrade', ok: false, expectLines: ['a()', 'v=1', 'b()'], tv: undefined },
  { name: 'sequence-gated-rollback', target: ['a()', 'v=1', 'b()'],
    patches: [
      pa(['a()'], ['v=1'], ['v=2'], ['b()']),
      pa(['a()'], ['v=2'], ['v=3'], ['b()'], { api: '2.0' })
    ],
    direction: 'upgrade', ok: false, expectLines: ['a()', 'v=1', 'b()'], tv: '1.0' },
  { name: 'sequence-second-already-applied', target: ['a()', 'v=1', 'w=2', 'b()'],
    patches: [
      pa(['a()'], ['v=1'], ['v=2'], ['w=2']),
      pa(['v=2'], ['w=1'], ['w=2'], ['b()'])
    ],
    direction: 'upgrade', ok: true, expectLines: ['a()', 'v=2', 'w=2', 'b()'], tv: undefined },
  { name: 'sequence-empty', target: ['a()'], patches: [],
    direction: 'upgrade', ok: true, expectLines: ['a()'], tv: undefined }
];

// ---------- 執行：與 port.py practice() 同格式輸出 ----------
var ok = 0, total = 0;

PRACTICE.forEach(function (c) {
  var opts = c.opts || {};
  var r = P.port(c.target, c.patch, c.direction, opts.tv);
  // idempotent：成功套用後再套一次必須仍 verified 且結果不變
  var idem = true;
  if (r.verified && c.ok) {
    var again = P.port(r.lines, c.patch, c.direction, opts.tv);
    idem = again.verified && eqList(again.lines, r.lines);
  }
  var passed = r.verified === c.ok && idem &&
    (opts.expectMethod === undefined || r.method === opts.expectMethod) &&
    (opts.expectLines === undefined || eqList(r.lines, opts.expectLines));
  ok += passed ? 1 : 0;
  total += 1;
  console.log('[' + (passed ? 'OK' : 'FAIL') + '] ' + c.name + ': method=' + r.method +
    ' verified=' + pyBool(r.verified) + ' idempotent=' + pyBool(idem));
});

SEQUENCE_PRACTICE.forEach(function (c) {
  var r = P.portSequence(c.target, c.patches, c.direction, c.tv);
  var passed = r.verified === c.ok && (c.expectLines === null || eqList(r.lines, c.expectLines));
  ok += passed ? 1 : 0;
  total += 1;
  console.log('[' + (passed ? 'OK' : 'FAIL') + '] ' + c.name + ': methods=' + pyList(r.methods) +
    ' verified=' + pyBool(r.verified));
});

console.log(ok + '/' + total);

// ---------- 額外檢查（參考版沒有；不計入 54 題） ----------
var extras = [];
function extra(name, fn) {
  var pass = false, detail = '';
  try { pass = !!fn(); } catch (e) { detail = String(e && e.message); }
  extras.push(pass);
  console.log('[extra ' + (pass ? 'OK' : 'FAIL') + '] ' + name + (detail ? ' ' + detail : ''));
}

extra('chinese-before-name-not-renamed', function () {
  var r = P.translatePatch(["x = 中old_api_open('f')"], 'upgrade');
  return r[0] === "x = 中old_api_open('f')";
});
extra('chinese-after-name-not-renamed', function () {
  var r = P.translatePatch(["x = old_api_open中('f')"], 'upgrade');
  return r[0] === "x = old_api_open中('f')";
});
extra('backport-reverses-rename', function () {
  var r = P.translatePatch(["x = api_open_v2('f')  # api_open_v2"], 'backport');
  return r[0] === "x = old_api_open('f')  # api_open_v2";
});
extra('port-does-not-mutate-target', function () {
  var target = ['init_runtime()', "x = api_open_v2('f')", 'run()'];
  var snap = target.slice();
  P.port(target, PRACTICE[0].patch, 'upgrade');
  return eqList(target, snap);
});
extra('sequence-rollback-returns-original-copy', function () {
  var target = ['a()', 'v=1', 'b()'];
  var r = P.portSequence(target, [pa(['a()'], ['v=1'], ['v=2'], ['b()']), pa(['x()'], ['nope'], ['y'], ['z()'])], 'upgrade');
  return !r.verified && eqList(r.lines, target) && r.lines !== target;
});
extra('version-compare-rc-below-release', function () {
  var n = 2;
  return P.cmpKey(P.verKey('2.0rc1', n), P.verKey('2.0', n)) < 0 &&
    P.cmpKey(P.verKey('2.0', n), P.verKey('2.0rc1', n)) > 0;
});
extra('version-compare-numeric-not-lexical', function () {
  var n = 2;
  return P.cmpKey(P.verKey('1.10', n), P.verKey('1.9', n)) > 0;
});

var extraOk = extras.filter(Boolean).length;
console.log('[extra] ' + extraOk + '/' + extras.length);

var allPass = ok === total && extraOk === extras.length;
process.exitCode = allPass ? 0 : 1;
