// 終端機 clang 何時開 C++ 例外支援（_clangWantsEh）。用法：node scripts/clang-eh.test.js
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../renderer/src/floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const i = src.indexOf('\n    _clangWantsEh(') + 1;
const T = new Function('return {' + src.slice(i, src.indexOf('\n    }\n', i) + 6) + '}')();
let pass = 0, fail = 0;
const check = (name, got, want) => { if (got === want) pass++; else { fail++; console.log('失敗：' + name); } };
check('clang++ 編 .cpp', T._clangWantsEh(true, ['-O2'], ['a.cpp']), true);
check('clang 編 .cpp', T._clangWantsEh(false, [], ['a.cc']), true);
check('clang++ 只連結 .o', T._clangWantsEh(true, [], ['a.o']), true);
check('純 C 不開', T._clangWantsEh(false, [], ['a.c']), false);
for (const f of ['-fno-exceptions', '-S', '-E', '-emit-llvm', '-nostdlib', '-fsyntax-only', '--target=x86_64-linux-gnu']) check('有 ' + f + ' 不開', T._clangWantsEh(true, [f], ['a.cpp']), false);
check('--target=wasm32-wasip1 照開', T._clangWantsEh(true, ['--target=wasm32-wasip1'], ['a.cpp']), true);
console.log('通過 ' + pass + '、失敗 ' + fail);
process.exit(fail ? 1 : 0);
