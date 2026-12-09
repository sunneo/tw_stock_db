'use strict';
// 終端機算術展開／指令替換：從 floating-assistant.js 抽出真正的解析與分派方法來跑，wasm shell 用本機的 sh 代替。
//   node scripts/terminal-arith.test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const src = fs.readFileSync(path.join(__dirname, '../renderer/src/floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const method = (name) => {
    const m = new RegExp(`\\n    (?:async )?${name}\\([^\\n]*\\{\\n[\\s\\S]*?\\n    \\}\\n`).exec(src);
    assert(m, `找不到方法 ${name}`);
    return m[0];
};
const constSet = (name) => {
    const m = new RegExp(`\\nconst ${name} = new Set\\(\\[[\\s\\S]*?\\]\\);`).exec(src);
    assert(m, `找不到常數 ${name}`);
    return m[0];
};
const NAMES = [
    '_terminalSkipDollarParen', '_terminalHasSubstitution', '_terminalExpandAssignment', '_terminalLexShell', '_terminalExpandDollar', '_terminalExpandWord',
    '_terminalBuildEnvPrefix', '_terminalParseShellSource', '_terminalEvalForLoopList', '_terminalIsVirtualCommandWord', '_terminalApplyShellAssignment',
    '_terminalExecSimpleCommand', '_terminalConsumeStdinOpt', '_terminalExecShellNode', '_terminalRunShellText', '_terminalSplitTopLevelSemicolons',
    '_terminalSplitAndOr', '_terminalRunAndOr', '_terminalAndOrNeedsJs', '_terminalGroupCompoundLine', '_terminalHasShellOps', '_terminalTokenizeArgs',
    '_runTerminalCommand', '_terminalRunCommand',
];
const App = new Function(`${constSet('TERMINAL_COMPOUND_INTERCEPT_NAMES')}${constSet('TERMINAL_VIRTUAL_SCRIPT_COMMANDS')}
const SANDBOX_COMMAND_REGISTRY = {};
return class App {${NAMES.map(method).join('')}};`)();

const app = new App();
let screen = '';
Object.assign(app, {
    _shQuote: (v) => `'${String(v).replace(/'/g, `'\\''`)}'`,
    _terminalSplitAiPipe: () => null,
    _terminalSplitPyPipe: () => null,
    _terminalSplitSqlitePipe: () => null,
    _terminalNotFoundBasis: () => null,
    _terminalExtCommandGate: async () => false,
    _ensureTerminalProgramLoaded: async () => {},
    _terminalSetExit: (s, code) => { s.lastExitCode = code; },
    _terminalRunWasmLine: async (session, line, opts = {}) => {
        const r = spawnSync('sh', ['-c', line], { encoding: 'utf8' });
        if (r.error) throw r.error;
        if (opts.streamToWidget !== false) screen += r.stdout + r.stderr;
        return { ok: true, exit_code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
});

const session = () => ({ cwd: '/', term: { write: (t) => { screen += t; } } });
const clean = () => screen.replace(/\r/g, '');

const CASES = [
    ['echo $((1+1))', '2\n'],
    ['echo a$((2*3))b', 'a6b\n'],
    ["sh -c 'echo $((1+1))'", '2\n'],
    ["bash -c 'echo $((1+1))'", '2\n'],
    ["echo '$((1+1))'", '$((1+1))\n'],
    ['echo "$((1+1))"', '2\n'],
    ['echo $(( (1 + 2) * 3 ))', '9\n'],
    ['echo $(echo "a)b")', 'a)b\n'],
    ['echo "$(echo "x  y")"', 'x  y\n'],
    ['x=$((1+1)); echo $x', '2\n'],
    ['i=0; while [ $i -lt 3 ]; do i=$((i+1)); echo $i; done', '1\n2\n3\n'],
    ['for n in $((1+1)) 3; do echo $n; done', '2\n3\n'],
    ['export Y=$((4*4)) && printf "%s\\n" $Y', '16\n'],
    ['echo $((1||0)) && printf "ok\\n"', '1\nok\n'],
    ['echo a; echo $((5-1))', 'a\n4\n'],
];

(async () => {
    let failed = 0;
    for (const [cmd, want] of CASES) {
        // 互動輸入（_runTerminalCommand）
        screen = '';
        await app._runTerminalCommand(session(), cmd);
        const shown = clean();
        // AI 工具 terminal_run（_terminalRunCommand）
        screen = '';
        const r = await app._terminalRunCommand(session(), cmd, { streamToWidget: false });
        for (const [label, got] of [['互動', shown], ['terminal_run', r.stdout]]) {
            if (got !== want) { failed++; console.log(`✗ [${label}] ${cmd}\n    想要 ${JSON.stringify(want)}\n    拿到 ${JSON.stringify(got)}`); }
        }
    }
    console.log(failed ? `${failed} 項失敗` : `全部通過（${CASES.length} 個指令 × 兩條路徑）`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
