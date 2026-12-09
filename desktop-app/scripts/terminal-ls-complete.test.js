'use strict';
// 終端機的提示字元、ls 上色（含可執行檔）、Tab 補全：從 floating-assistant.js 抽出真正的方法，用記憶體檔案系統跑。
//   node scripts/terminal-ls-complete.test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '../renderer/src/floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const method = (name) => {
    const m = new RegExp(`\\n    (?:async )?${name}\\([^\\n]*\\{\\n[\\s\\S]*?\\n    \\}\\n`).exec(src)
        || new RegExp(`\\n    (?:async )?${name}\\([^\\n]*\\}\\n`).exec(src);   // 一行寫完的方法
    assert(m, `找不到方法 ${name}`);
    return m[0];
};
const NAMES = [
    '_terminalPromptText', '_terminalCompleteContext', '_terminalEscapeWord', '_terminalNameColor', '_terminalPaint', '_terminalDispWidth',
    '_terminalEntryInfo', '_terminalFormatColumns', '_terminalLs', '_handleTerminalTabComplete', '_terminalLongestCommonPrefix',
    '_elfParseMem', '_terminalIsDir', '_terminalHasShellOps', '_terminalTokenizeArgs', '_terminalResolvePath',
];
const App = new Function(`const TERMINAL_SHELL_BUILTINS = ['cd', 'echo', 'exit']; const TERMINAL_BUSYBOX_APPLETS = ['cat', 'ls', 'less']; const SANDBOX_COMMAND_REGISTRY = {};
return class App {${NAMES.map(method).join('')}};`)();

// 記憶體檔案系統：目錄以 / 結尾，值是大小
const FILES = { '/work/': 0, '/work/ct/': 0, '/work/ct/sub/': 0, '/work/ct/my dir/': 0, '/work/ct/readme.txt': 3, '/work/ct/my file.txt': 2, '/work/ct/run.sh': 2, '/work/ct/.hidden': 1, '/work/ct/a.tar.gz': 9 };
const view = {
    statSync(p) {
        if (FILES[p + '/'] !== undefined) return { mode: 0o40755, size: 0 };
        if (FILES[p] !== undefined) return { mode: 0o100644, size: FILES[p] };
        throw new Error('ENOENT');
    },
    readdirSync(p) {
        const pre = p === '/' ? '/' : p + '/'; const out = new Set();
        for (const k of Object.keys(FILES)) if (k !== pre && k.startsWith(pre)) out.add(k.slice(pre.length).split('/')[0]);
        return [...out];
    },
};
const app = new App();
Object.assign(app, {
    _terminalFsView: async () => view,
    _ensureTerminalFsStore: async () => view,
    _ensureBashWasmLoaded: async () => ({}),
    _terminalSetExit: (s, c) => { s.exit = c; },
    _redrawTerminalLine: () => {},
});
let out = '';
const session = (extra) => Object.assign({ cwd: '/work/ct', execMarks: new Set(['/work/ct/run.sh']), term: { cols: 60, write: (t) => { out += t; } } }, extra);
const strip = (t) => t.replace(/\x1b\[[0-9;]*m/g, '');
let passed = 0;
const ok = (name, cond, extra) => { if (!cond) { console.error('FAIL ' + name, extra === undefined ? '' : JSON.stringify(extra)); process.exitCode = 1; } else passed++; };

(async () => {
    // 提示字元：user@wasm:路徑$，家目錄縮成 ~
    ok('提示（家目錄）', strip(app._terminalPromptText(session({ cwd: '/work' }))) === 'user@wasm:~$ ');
    ok('提示（子目錄）', strip(app._terminalPromptText(session())) === 'user@wasm:~/ct$ ');
    ok('提示（其他）', strip(app._terminalPromptText(session({ cwd: '/mnt/x' }))) === 'user@wasm:/mnt/x$ ');
    ok('提示有粗體綠與粗體藍', app._terminalPromptText(session()).includes('\x1b[01;32m') && app._terminalPromptText(session()).includes('\x1b[01;34m'));

    // ls：目錄藍、可執行（chmod +x 過）綠、壓縮檔紅，其他不上色；不顯示隱藏檔
    out = ''; ok('ls 回傳 true', await app._terminalLs(session(), ''));
    ok('ls 目錄藍', out.includes('\x1b[01;34msub\x1b[0m'), out);
    ok('ls 可執行綠', out.includes('\x1b[01;32mrun.sh\x1b[0m'), out);
    ok('ls 壓縮檔紅', out.includes('\x1b[01;31ma.tar.gz\x1b[0m'), out);
    ok('ls 一般檔不上色', out.includes('readme.txt') && !out.includes('\x1b[0mreadme') && !/\x1b\[[0-9;]*mreadme/.test(out), out);
    ok('ls 沒有隱藏檔', !strip(out).includes('.hidden'), out);
    out = ''; await app._terminalLs(session({ execMarks: new Set() }), '');
    ok('ls 沒 chmod +x 就不是綠', !out.includes('\x1b[01;32m'), out);
    out = ''; await app._terminalLs(session(), '-a');
    ok('ls -a 含隱藏檔', strip(out).includes('.hidden'));
    out = ''; await app._terminalLs(session(), '-F');
    ok('ls -F：目錄 /、可執行 *', strip(out).includes('sub/') && strip(out).includes('run.sh*'), strip(out));
    out = ''; await app._terminalLs(session(), '-l');
    ok('ls -l：權限欄', strip(out).includes('-rwxr-xr-x 1 user user') && strip(out).includes('drwxr-xr-x') && strip(out).includes('-rw-r--r--'), strip(out));
    out = ''; await app._terminalLs(session(), '-1');
    ok('ls -1 一行一個', strip(out).trim().split('\r\n').length === 6, strip(out));
    out = ''; await app._terminalLs(session({ headless: true }), '');
    ok('headless 一行一個、不排欄', strip(out).trim().split('\r\n').length === 6, strip(out));
    out = ''; await app._terminalLs(session(), '');
    ok('終端機排成欄', strip(out).trim().split('\r\n').length < 6, strip(out));
    out = ''; const sNo = session(); await app._terminalLs(sNo, 'nothere');
    ok('不存在的路徑回 2', sNo.exit === 2 && strip(out).includes('No such file'), out);
    ok('不認得的旗標交給 busybox', (await app._terminalLs(session(), '-R')) === false);
    ok('有管線不處理', (await app._terminalLs(session(), '| cat')) === false);
    out = ''; await app._terminalLs(session(), '--color=never');
    ok('--color=never 不上色', !out.includes('\x1b['), out);

    // 補全
    const tab = async (line, pos, extra) => {
        const s = session(Object.assign({ line, cursorPos: pos == null ? line.length : pos }, extra)); out = '';
        await app._handleTerminalTabComplete(s);
        return s;
    };
    let s = await tab('cat read'); ok('補檔名', s.line === 'cat readme.txt ', s.line);
    s = await tab('cd su'); ok('目錄補 / 不加空白', s.line === 'cd sub/', s.line);
    s = await tab('./ru'); ok('./ 開頭補檔案', s.line === './run.sh ', s.line);
    s = await tab('cat ~/ct/rea'); ok('~ 開頭', s.line === 'cat ~/ct/readme.txt ', s.line);
    s = await tab('cat /work/ct/rea'); ok('絕對路徑', s.line === 'cat /work/ct/readme.txt ', s.line);
    s = await tab('echo x | cat re'); ok('管線後的引數', s.line === 'echo x | cat readme.txt ', s.line);
    s = await tab('echo x | ech'); ok('管線後的指令', s.line === 'echo x | echo ', s.line);
    s = await tab('cat "my f'); ok('雙引號裡有空白', s.line === 'cat "my file.txt" ', s.line);
    s = await tab("cat 'my f"); ok('單引號裡有空白', s.line === "cat 'my file.txt' ", s.line);
    s = await tab('cat my'); ok('空白用反斜線跳脫', s.line === 'cat my\\ ', s.line);
    s = await tab('cat my\\ f'); ok('跳脫過的接著補', s.line === 'cat my\\ file.txt ', s.line);
    s = await tab('cat .hi'); ok('點開頭可補隱藏檔', s.line === 'cat .hidden ', s.line);
    s = await tab('cat '); ok('沒有共同字時列出候選', strip(out).includes('readme.txt') && strip(out).includes('run.sh') && !strip(out).includes('.hidden'), strip(out));
    ok('候選裡目錄藍、可執行綠', out.includes('\x1b[01;34msub\x1b[0m/') && out.includes('\x1b[01;32mrun.sh\x1b[0m'), out);
    s = await tab('cd r'); ok('cd 只補目錄（沒有符合就不動）', s.line === 'cd r', s.line);
    s = await tab('cat re x', 6); ok('游標在行中', s.line === 'cat readme.txt x' && s.cursorPos === 14, [s.line, s.cursorPos]);
    s = await tab('cat zzz'); ok('沒有候選不動', s.line === 'cat zzz');
    s = await tab('ech'); ok('補指令', s.line === 'echo ', s.line);
    out = ''; s = await tab('la'); ok('la 唯一補完', s.line === 'la ', s.line);
    s = await tab('cat a.t'); ok('多段副檔名', s.line === 'cat a.tar.gz ', s.line);
    const M = (t) => app._elfParseMem(t);
    ok('--mem 256M', M('256M') === 256 * 1048576, M('256M')); ok('--mem 1g', M('1g') === 1073741824); ok('--mem 512K 太小', M('512K') === null);
    ok('--mem 純數字視為 MiB', M('64') === 64 * 1048576); ok('--mem 8m 下限', M('8m') === 8 * 1048576); ok('--mem 2048M 上限', M('2048M') === 2048 * 1048576);
    ok('--mem 4G 太大', M('4G') === null); ok('--mem abc 無效', M('abc') === null && M('') === null && M(undefined) === null); ok('--mem 位元組數', M('16777216') === 16777216);
    console.log(`terminal-ls-complete: ${passed} 通過${process.exitCode ? '，有失敗' : ''}`);
})();
