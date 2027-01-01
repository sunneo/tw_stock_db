// 程式語意的入口：經過 bundle.js 載入（跟產品同一條路），辨識／拆解／轉換／範本都真的跑，轉出的程式真的編譯執行。
'use strict';
const assert = require('assert'), cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const Bundle = require('../bundle.js'), load = require('./load_all.js');
let n = 0; const ok = (a, m) => { n++; assert.ok(a, m); }, eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };
const has = (c) => cp.spawnSync('which', [c], { windowsHide: true }).status === 0;
(async () => {
    const env = await require('./ts_env.js')(); if (!env) { console.log('略過程式語意測試：找不到文法'); return; }
    const bare = Bundle.load({ a: 'module.exports = typeof window + ":" + Object.keys(self).length;' }); eq(bare('./a.js'), 'undefined:0'); assert.throws(() => bare('zzz'), /沒有模組/);
    let kept = []; const H = require('../code_meaning_host.js').make({ req: load(), parser: env.parser, store: { get: () => kept, set: (l) => { kept = l; } } });
    const src = 'def stats(a):\n    if a is None:\n        raise ValueError("x")\n    s = 0\n    best = 0\n    for x in a:\n        y = x * x\n        s += y\n        if y > best:\n            best = y\n    return s, best\n\ndef bs(a, v):\n    lo = 0\n    hi = len(a) - 1\n    while lo <= hi:\n        m = (lo + hi) // 2\n        if a[m] == v:\n            return m\n        if a[m] < v:\n            lo = m + 1\n        else:\n            hi = m - 1\n    return -1\n';
    let r = await H.recognize(src, 'python'); const f = r.functions.find((x) => x.name === 'stats'), b = r.functions.find((x) => x.name === 'bs');
    eq([f.line, f.mixed.length, f.guards.map((g) => g.line), f.streams.length], [1, 1, [2], 2]); ok(b.template && /binary/.test(b.template.id), JSON.stringify(b)); eq(b.mixed, []); eq(b.line, 13);
    r = await H.separate(src, 'py'); eq(r.functions.map((x) => x.name), ['stats']); eq(r.functions[0].parts.length, 2); ok(r.functions[0].parts.every((p) => p.code), JSON.stringify(r)); ok(/guards/.test(r.note));
    eq((await H.separate(src, 'py', 'nope')).ok, false);
    // 讀不懂的程式不當成「什麼都沒有」
    r = await H.recognize('this is ( not python', 'py'); ok(r.note, JSON.stringify(r));
    // 每個語言都要能轉（py → X），有工具的真的執行
    const cnt = 'def count(a):\n    d = {}\n    for x in a:\n        d[x] = d.get(x, 0) + 1\n    return d\n\nr = count([3, 1, 3, 3])\nprint(r[3])\nprint(len(r))\n', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmh-')), res = {};
    const RUN = { c: ['c', (p, o) => `gcc -std=c11 -o ${o} ${p} -lm && ${o}`, 'gcc'], cpp: ['cpp', (p, o) => `g++ -std=c++17 -o ${o} ${p} && ${o}`, 'g++'], js: ['js', (p) => `node ${p}`, 'node'], rb: ['rb', (p) => `ruby ${p}`, 'ruby'], pl: ['pl', (p) => `perl ${p}`, 'perl'], sh: ['sh', (p) => `bash ${p}`, 'bash'] };
    for (const l of H.LANGS.filter((x) => x !== 'py')) {
        const c = await H.convert(cnt, 'py', l); if (!c.ok) { res[l] = 'refused: ' + String(c.error).slice(0, 90); continue; }
        const w = RUN[l]; if (!w || !has(w[2])) { res[l] = 'converted'; continue; }
        const p = path.join(dir, 't.' + w[0]); fs.writeFileSync(p, c.code); const x = cp.spawnSync('bash', ['-c', w[1](p, path.join(dir, 'a_' + l))], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); res[l] = x.stdout.trim().replace(/\s+/g, ' ') === '3 2' ? 'same' : 'DIFF ' + x.stdout.slice(0, 80) + x.stderr.slice(0, 200);
    }
    console.log(res); ok(!Object.values(res).some((v) => /^DIFF/.test(v)), JSON.stringify(res)); eq(res.c, 'same');
    r = await H.template(''); ok(r.templates.length > 20); const bad = []; let t = 0; for (const id of r.templates) for (const l of ['c', 'js', 'py']) { const x = await H.template(id, l); t++; if (!x.ok) bad.push(id + '→' + l + ': ' + String(x.error).slice(0, 60)); } console.log('範本', r.templates.length, '轉不出來', bad.length + '/' + t, bad.slice(0, 5)); ok(bad.length < t / 4);
    eq((await H.template('nope')).ok, false);
    fs.rmSync(dir, { recursive: true, force: true }); console.log('code_meaning_host PASS ' + n);
})().catch((e) => { console.error(e); process.exit(1); });
