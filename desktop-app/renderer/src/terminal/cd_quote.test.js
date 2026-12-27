'use strict';
/* node cd_quote.test.js [原始碼]：cd 要認得引號與反斜線（Tab 補全有空格的資料夾名稱會加引號）。用 floating-assistant.js 裡真的方法；走 shell 的路徑用替身，只記錄送出的指令。 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '../floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const method = (name) => { const m = new RegExp('^    (async )?' + name + '\\(', 'm').exec(src); if (!m) return ''; const one = src.slice(m.index, src.indexOf('\n', m.index)); return /\}\s*$/.test(one) ? one : src.slice(m.index, src.indexOf('\n    }\n', m.index) + 6); };
const Cls = new Function('return class {\n' + ['_terminalCdTarget', '_terminalCd', '_terminalResolvePath', '_terminalHasShellOps', '_terminalIsDir', '_shQuote'].map(method).join('\n') + '}')();
const DIRS = ['/', '/work', '/mnt', '/mnt/Elemental Arts_x', '/mnt/Elemental Arts_x/My Data', "/mnt/it's", '/mnt/A & B', '/mnt/plain'];
const sh = [];
const o = Object.assign(new Cls(), {
    _terminalFsView: async () => ({ statSync: (p) => { if (DIRS.includes(p)) return { mode: 0o40755 }; throw new Error('ENOENT'); } }),
    _ensureBashWasmLoaded: async () => ({ wasmBytes: new Uint8Array(1) }), _terminalBashProgressWriter: () => null, _ensureTerminalFsStore: async () => ({}), _hydrateReferencedFapMounts: async () => {},
    _terminalRun: async (s, r, q) => { sh.push(q.command); return { exitCode: 1, stdout: '' }; } });
const cd = async (cwd, arg) => { const s = { cwd, term: { write() {} } }; const r = await o._terminalCd(s, arg); return r.ok ? s.cwd : null; };
(async () => {
    const E = '/mnt/Elemental Arts_x';
    for (const [cwd, arg, want] of [
        ['/mnt', '"Elemental Arts_x/"', E], ['/mnt', '"Elemental Arts_x"', E], ['/mnt', "'Elemental Arts_x'", E], ['/mnt', 'Elemental\\ Arts_x/', E], ['/mnt', '"Elemental Arts_x"/', E],
        ['/mnt', 'Elemental Arts_x', E], ['/work', '"/mnt/Elemental Arts_x/My Data"', E + '/My Data'], ['/work', '/mnt/"Elemental Arts_x"/My\\ Data', E + '/My Data'], [E, '"My Data"', E + '/My Data'], [E, '".."', '/mnt'],
        ['/mnt', '"it\'s"', "/mnt/it's"], ['/mnt', "it\\'s", "/mnt/it's"], ['/mnt', '"A & B"', '/mnt/A & B'], ['/mnt', 'plain', '/mnt/plain'], ['/mnt', '/work', '/work'],
        ['/mnt', '"沒有這個"', null], ['/mnt', '"Elemental Arts_x', null]]) assert.strictEqual(await cd(cwd, arg), want, cwd + '$ cd ' + arg);
    assert.ok(sh[0].includes("cd '沒有這個' &&"), '找不到時送給 shell 的名稱也不含引號：' + sh[0]);
    console.log('cd_quote ok');
})().catch((e) => { console.error(e); process.exit(1); });
