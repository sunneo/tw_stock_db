// 正式探針預設必須開 JIT（避免再落回直譯器）；--jit 0 仍可關閉作為對照。
'use strict';
const assert = require('assert');
const { parseArgs } = require('./samples/wine/probe.js');
const dflt = parseArgs(['--root', '/tmp/x']);
assert.strictEqual(dflt.jit, true, 'probe 預設必須開 JIT');
assert.strictEqual(parseArgs(['--root', '/tmp/x', '--jit', '0']).jit, false, '--jit 0 必須關閉 JIT');
assert.strictEqual(parseArgs(['--root', '/tmp/x', '--jit', '1']).jit, true, '--jit 1 必須開啟 JIT');
console.log('probe_jit_default_test: ok');
