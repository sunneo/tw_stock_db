'use strict';
/* 用假時鐘跑 dsound_shim.c（dsound_shim.test.c）：重播、缺口、兩個執行緒同時送、一次性音效重播。需要 gcc；沒有就略過。 */
const { spawnSync } = require('child_process'), path = require('path'), os = require('os'), fs = require('fs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsound-test-')), exe = path.join(dir, 't.exe');
const c = spawnSync('gcc', ['-O1', '-w', '-static', '-o', exe, 'dsound_shim.test.c'], { cwd: __dirname, encoding: 'utf8' });
if (c.error && c.error.code === 'ENOENT') { console.log('SKIP 沒有 gcc'); process.exit(0); }
if (c.status) { console.error(c.stderr); process.exit(1); }
const r = spawnSync(exe, [], { encoding: 'utf8' }); if (r.error) console.error(String(r.error)); console.log(r.stdout || ''); if (r.stderr) console.error(r.stderr);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(r.status === 0 && /^PASS/m.test(r.stdout) ? 0 : 1);
