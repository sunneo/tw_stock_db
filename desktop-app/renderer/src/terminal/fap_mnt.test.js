'use strict';
/* node fap_mnt.test.js [原始碼]：授權資料夾一定要出現在 /mnt。用 floating-assistant.js 裡真的方法；
 * 記憶體檔案系統照 wasi-sh 的規則：上層資料夾不存在時，建檔與建資料夾都回 ENOENT（以前的錯就是沒先 mkdir，失敗被吞掉）。 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '../floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const method = (name) => { const m = new RegExp('^    (async )?' + name + '\\(', 'm').exec(src); if (!m) return ''; const one = src.slice(m.index, src.indexOf('\n', m.index)); return /\}\s*$/.test(one) ? one : src.slice(m.index, src.indexOf('\n    }\n', m.index) + 7); };
const names = ['_fapWarm', '_terminalAwaitFapList', '_terminalAddFapDirs', '_terminalFsView', '_ensureTerminalFsStore', '_terminalBuildFsStore', '_hydrateReferencedFapMounts', '_refreshTerminalFapLabels', '_writeBytesToTerminalFs', '_terminalFsFastPath'];
const Cls = new Function('FA_PY_EXAMPLES', 'TERMINAL_SHELL_BUILTINS', 'TERMINAL_BUSYBOX_APPLETS', 'SANDBOX_COMMAND_REGISTRY', 'FA_WINE_PATH_DIRS', 'FA_WINE_LINK_DIRS', 'return class {\n' + names.map(method).join('\n') + '}')({}, [], [], {}, [], {});
const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
function strictFs(seed) {
    const dirs = new Set(['/']), files = new Map(), bad = (p) => { const e = new Error('ENOENT: ' + p); e.code = 'ENOENT'; return e; };
    for (const f of Object.keys(seed)) { for (let d = parent(f); d !== '/'; d = parent(d)) dirs.add(d); files.set(f, seed[f]); }
    return { statSync(p) { if (dirs.has(p)) return { mode: 0o40755 }; if (files.has(p)) return { mode: 0o100644 }; throw bad(p); },
        readdirSync(p) { if (!dirs.has(p)) throw bad(p); return [...dirs, ...files.keys()].filter((x) => x !== '/' && parent(x) === p).map((x) => x.slice(x.lastIndexOf('/') + 1)); },
        mkdirSync(p) { if (dirs.has(p)) throw new Error('EEXIST'); if (!dirs.has(parent(p))) throw bad(parent(p)); dirs.add(p); },
        createFileSync(p) { if (!dirs.has(parent(p))) throw bad(parent(p)); files.set(p, ''); }, unlinkSync(p) { if (!files.delete(p)) throw bad(p); }, writeSync() {} };
}
const mk = (list) => { const o = new Cls(); Object.assign(o, { list, reads: 0, _bashJsRuntime: {}, _privHasData: () => false, _terminalLiveSupported: () => false, _privAttach: async () => {}, _hydrateFapMount: async () => {},
    _terminalWithBashProgress: async (s, f) => f(), _bashLoadJsModules: async () => ({ memoryFs: strictFs }), _terminalHasShellOps: () => false, _terminalTokenizeArgs: (t) => String(t || '').split(' ').filter(Boolean),
    _terminalIsDir: (f, p) => (f.statSync(p).mode & 0o170000) === 0o40000, _terminalVirtualFs: () => strictFs({ '/work/a': '' }),
    _terminalResolvePath: (cwd, p) => (p.startsWith('/') ? p : p === '.' ? cwd : (cwd === '/' ? '' : cwd) + '/' + p), _listAllFapAccessPoints: async () => { o.reads++; await new Promise((r) => setTimeout(r, 5)); return o.list(); } }); return o; };
const S = (cwd) => { const s = { cwd, out: '', term: { write: (t) => { s.out += t; } } }; return s; };
const ls = async (o, s, a) => { s.out = ''; await o._terminalFsFastPath(s, 'ls', a || ''); return s.out.replace(/\r/g, '').trim(); };
const P = (...l) => () => l.map((label) => ({ label })), rt = { memoryFs: strictFs };
(async () => {
    let o = mk(P('Diablo2_x', 'Elemental Arts_y')), s = S('/work');
    assert.strictEqual(await ls(o, s, '/mnt'), 'Diablo2_x\nElemental Arts_y', '第一個指令就是 ls /mnt');
    o = mk(P('A', 'B')); s = S('/mnt'); assert.strictEqual(await ls(o, s), 'A\nB', '在 /mnt 裡 ls');
    o = mk(P('A')); s = S('/work'); await o._ensureTerminalFsStore(s, rt); assert.strictEqual(await ls(o, s, '/mnt'), 'A', '終端機先開好、清單還沒讀到'); assert.strictEqual(await ls(o, s, '/mnt'), 'A');
    o = mk(P('A')); s = S('/work'); await o._ensureTerminalFsStore(s, rt); await o._hydrateReferencedFapMounts(s, s.fsStore, 'ls -la /mnt'); assert.deepStrictEqual(s.fsStore.readdirSync('/mnt').filter((x) => x[0] !== '.'), ['A'], '走 shell 的 ls -la /mnt');
    o = mk(P('A')); s = S('/work'); await o._ensureTerminalFsStore(s, rt); await o._hydrateReferencedFapMounts(s, s.fsStore, 'echo /mntx'); assert.strictEqual(s._fapPending, true, '沒用到 /mnt 就不等');
    o = mk(P('A')); await o._fapWarm(); o._fapState.at = 0; s = S('/work'); await o._ensureTerminalFsStore(s, rt); assert.deepStrictEqual(s.fapLabels, ['A'], '快取過期時沿用上一份');
    o = mk(P('A')); s = S('/work'); assert.strictEqual(await ls(o, s, '/mnt'), 'A'); o.list = P('A', '新的'); o._fapState.at = 0; await o._fapWarm(); s.fapLabelsAt = 0; assert.strictEqual(await ls(o, s, '/mnt'), 'A\n新的', '開著終端機時新增授權');
    let n = 0; o = mk(() => { if (!n++) throw new Error('讀取失敗'); return [{ label: 'A' }]; }); s = S('/work'); assert(/讀不到授權資料夾清單.*讀取失敗/.test(await ls(o, s, '/mnt')), '失敗要說'); assert.strictEqual(await ls(o, s, '/mnt'), 'A', '下次再試就有');
    console.log('fap_mnt ok');
})().catch((e) => { console.error(e); process.exit(1); });
