'use strict';
const assert = require('assert'), { checkHealth } = require('./run_health.js');
const ok = { wallSec: 45, busySec: 30, guiFrames: { n: 139, firstT: 5, lastT: 44.9 }, endMsg: null, stuck: null, stdout: '' }, bad = (o, re, opt) => { const h = checkHealth(Object.assign({}, ok, o), opt); assert(!h.ok && re.test(h.bad.join()), JSON.stringify(h)); };
assert.deepStrictEqual(checkHealth(ok).bad, []);
bad({ endMsg: { type: 'end', exitCode: null, error: 'Error: unsupported opcode 0xd6 at eip 0x2020eff0' } }, /例外：Error: unsupported/);   // Diablo 分享版那一種：格數看起來正常
bad({ endMsg: { type: 'end', exitCode: 0 } }, /提早結束/); assert(checkHealth(Object.assign({}, ok, { endMsg: { exitCode: 0 } }), { allowExit: true }).ok); bad({ endMsg: { exitCode: 3 } }, /結束碼 3/, { allowExit: true });
bad({ guiFrames: { n: 139, lastT: 20 } }, /沒有新畫面/); assert(checkHealth(Object.assign({}, ok, { guiFrames: { n: 139, lastT: 20 } }), { maxQuiet: 0 }).ok);
bad({ guiFrames: { n: 0 } }, /只有 0 格/); bad({ busySec: 1 }, /忙碌/); bad({ stdout: 'x\nGuestFault: abc\n' }, /輸出裡有例外：GuestFault/); bad({ wallSec: undefined }, /不完整/);
const page = { term: [[1, 'hi']], marks: {}, presents: 300, pt: [5, 60], ended: 61 }; assert(checkHealth(page).ok);
const p2 = checkHealth(Object.assign({}, page, { end: [30.6, null, 'Error: x'] })); assert(!p2.ok && /例外：Error: x/.test(p2.bad[0]));
console.log('run_health OK');
const { seq, compare } = require('./cmp_frames.js'), F = (s) => seq([...s].map((h, i) => i + ' ' + i + '.5 9 0,0 ' + h).join('\n'));
assert(compare(F('aabc'), F('abcd')).prefix); assert.strictEqual(compare(F('abc'), F('abcd')).tail.length, 1); assert.strictEqual(compare(F('abcd'), F('abxd')).diff.next.h, 'x'); assert(!compare(F(''), F('ab')).prefix);
console.log('cmp_frames OK');
