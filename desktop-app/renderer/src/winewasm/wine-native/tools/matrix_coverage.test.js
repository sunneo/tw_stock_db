'use strict';
// node matrix_coverage.test.js
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { scanExamples, parseSource, aggregate, renderMarkdown } = require('./matrix_coverage.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-'));
fs.mkdirSync(path.join(dir, 'patterns'));
for (const f of ['hello.c', 'hello.exe', 'd3d8test.c', 'd3d8test.exe', 'xinputtest.c', 'orphan.exe', 'patterns/particles.c', 'patterns/particles.exe'])
  fs.writeFileSync(path.join(dir, f), 'x');
const m = scanExamples(dir);
assert.strictEqual(m.total, 5); assert.strictEqual(m.paired, 3);
assert.deepStrictEqual(m.missingExe, ['xinputtest.c']);
assert.deepStrictEqual(m.orphanExe, ['orphan.exe']);
assert.strictEqual(m.cats['Direct3D'].withExe, 1);
assert.strictEqual(m.cats['patterns'].total, 1);

// run_log TSV 段
const log = parseSource('a.log.txt', '## Pattern 家族命中／近失（錄製期間增量，compile-time 計數）\n家族\t命中\t近失\nfill\t3\t1\npalette16\t0\t2\nalpha50\t5\t5\ncolorkey\t0\t0\nRESULT d3d8 pass=10 fail=1 skip=2\nPERF d3d8 frames=120 ms=6000 fps=20.0 ms_per_frame=50\n');
assert.strictEqual(log.families.fill.hit, 3);
assert.strictEqual(log.results[0].pass, 10);
assert.strictEqual(log.perfs[0].fps, 20);

// heuristic counters JSON（巢狀）
const js = parseSource('b.json', JSON.stringify({ stats: { jitBfs: { heuristic: { matched: 1, declineShape: 3, matchedAlpha: 0, declineAlpha: 4 } } } }));
assert.strictEqual(js.families.fill.near, 3);
assert.strictEqual(js.families.alpha50.near, 4);

const fam = aggregate([log, js, parseSource('empty.txt', 'nothing')]);
assert.strictEqual(fam.fill.hit, 4); assert.strictEqual(fam.fill.near, 4);
assert.strictEqual(fam.fill.coverage, 0.5);
assert.strictEqual(fam.palette16.verdict.startsWith('只有近失'), true);
assert.strictEqual(fam.colorkey.coverage, null); // 無證據不假裝 0%
const md = renderMarkdown(m, [log, js], fam);
assert.ok(md.includes('| fill | 4 | 4 | 50.0% |'));
assert.ok(md.includes('xinputtest.c'));
console.log('matrix_coverage.test.js: all pass');
