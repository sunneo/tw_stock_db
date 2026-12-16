// errorSkeleton（renderer/src/harness/experience_core.js，M8／R3）：同類錯誤的骨架要相同，不同錯誤碼的骨架要不同
const assert = require('assert');
const E = require('../renderer/src/harness/experience_core.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else fail++; console.log((c ? 'ok   ' : 'FAIL ') + m); };
const sk = E.errorSkeleton;

// 只差路徑或行號 → 骨架相同
ok(sk('D:\\proj\\a\\main.c:12:5: error: foo') === sk('E:\\other\\b\\x.c:98:1: error: foo'), '路徑與行欄號不同（Windows 路徑、行號欄號）骨架相同');
ok(sk('/home/alice/app/src/run.py:10 in step') === sk('/srv/bob/z/run.py:777 in step'), 'Unix 路徑不同、行號不同，骨架相同');
ok(sk('    at Object.<anonymous> (/app/x.js:10:5)') === sk('    at Object.<anonymous> (/build/y/z.js:200:31)'), 'Node 堆疊的路徑與行欄號不同，骨架相同');
ok(sk("main.c:12:5: error: 'foo'") === sk("util.c:40:9: error: 'bar'"), '檔名、行欄號、引號內名稱不同，錯誤類型相同，骨架相同');

// 差錯誤碼 → 骨架不同
ok(sk('error TS2345: Argument of type x') !== sk('error TS2322: Argument of type x'), 'TypeScript 錯誤碼 TS2345 與 TS2322 骨架不同');
ok(sk('ORA-00942: table or view does not exist') !== sk('ORA-01017: invalid username'), 'Oracle 錯誤碼 ORA-00942 與 ORA-01017 骨架不同');
ok(sk('exception 0xC0000005 at main') !== sk('exception 0xC0000094 at main'), 'Windows 錯誤碼 0xC0000005 與 0xC0000094 骨架不同');

// 三種常見語言的錯誤格式各一例
const py = 'NameError: name \'foo\' is not defined';
ok(sk(py) === "NameError: name '<name>' is not defined", 'Python：引號名抽象成 <name>，錯誤類型保留');
ok(sk('  File "/home/u/app/main.py", line 42, in run') === 'File "<name>", line <N>, in run', 'Python 堆疊行：引號內的路徑抽成 <name>，行號抽成 <N>（前導空白被收掉）');
ok(/line <N>/.test(sk('  File "/home/u/app/main.py", line 42, in run')) && !/42/.test(sk('  File "/home/u/app/main.py", line 42, in run')), 'Python 堆疊：行號變 <N>');
const node = "TypeError: Cannot read properties of undefined (reading 'x')";
ok(sk(node) === "TypeError: Cannot read properties of undefined (reading '<name>')", 'Node：TypeError 類型保留，屬性名抽象');
ok(sk('    at run (/app/src/x.js:10:5)') === 'at run (<path>:<N>:<N>)', 'Node 堆疊：路徑與行欄號抽象（前導空白收掉）');
const gcc = "main.c:12:5: error: 'foo' undeclared (first use in this function)";
ok(sk(gcc) === "<path>:<N>:<N>: error: '<name>' undeclared (first use in this function)", 'C（gcc）：相對檔名、行欄號、引號名抽象，error 保留');
ok(sk('0x7ffd5a3b2c10 segfault') === '<addr> segfault', '十六進位位址抽象成 <addr>');
ok(sk('HTTP 429 Too Many Requests') === 'HTTP 429 Too Many Requests', 'HTTP 狀態碼保留');

// 容錯
ok(sk(undefined) === '' && sk(null) === '', 'undefined 與 null 回空字串，不丟例外');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
