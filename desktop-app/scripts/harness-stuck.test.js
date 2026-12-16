// classifyStuck（renderer/src/harness/teacher_stuck_core.js，M12／R6）：六類各一個樣本，加上無法判定回 unknown
const assert = require('assert');
const S = require('../renderer/src/harness/teacher_stuck_core.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else fail++; console.log((c ? 'ok   ' : 'FAIL ') + m); };
const cls = (t) => S.classifyStuck(t).class;

// route：找不到領域
const routeT = { ok: false, error: 'no such harness domain: video', calls: [], gaps: [], derived: [], via: [] };
ok(cls(routeT) === 'route' && S.classifyStuck(routeT).evidence.error.indexOf('no such harness domain') >= 0, 'route：找不到領域，證據帶 error');

// intent：decompose 沒有任何意圖（沒有 uml、沒有 error、calls 空）
const intentT = { ok: false, calls: [], gaps: ['normalize: 沒有命中'], derived: [], via: [] };
ok(cls(intentT) === 'intent' && S.classifyStuck(intentT).evidence.gaps === 1, 'intent：沒有意圖，證據帶 gaps 數量');

// match：有意圖、有 uml，但沒有單元可以做任何一步
const matchT = { ok: false, calls: [], gaps: ['沒有單元可以做「cut」'], uml: 'model: x\nusecase Request: User -> Editor.cut()', via: ['rules'] };
ok(cls(matchT) === 'match' && S.classifyStuck(matchT).evidence.gaps[0].indexOf('cut') >= 0, 'match：沒有單元可以做，證據帶 gaps');

// wiring：有步驟退回領域工具（CoLU 沒接上）
const wiringT = { ok: true, calls: [{ i: 0, op: 'cut', tool: 'video_cut', args: {}, by: 'wired', wired: true, missing: [] }, { i: 1, op: 'export', tool: 'video_export', args: {}, by: 'fallback', wired: false, missing: [] }], gaps: [], wired: 1, total: 2, uml: 'x' };
const wr = S.classifyStuck(wiringT);
ok(wr.class === 'wiring' && wr.evidence.fallbackOps.join() === 'export' && wr.evidence.wired === 1 && wr.evidence.total === 2, 'wiring：fallback 步驟，證據列出 op、wired／total');

// depth：上游提供 depth 欄位，已達上限（目前 harness 沒有發出此欄位，見 teacher_stuck_core.js 註解）
const depthT = { ok: true, calls: [{ i: 0, op: 'cut', tool: 'video_cut', args: {}, by: 'wired', wired: true, missing: [] }], gaps: [], wired: 1, total: 1, uml: 'x', depth: { reached: 6, max: 6 } };
ok(cls(depthT) === 'depth' && S.classifyStuck(depthT).evidence.max === 6, 'depth：reached 達到 max，證據帶 reached／max');

// leaf：有步驟的必填參數填不出來
const leafT = { ok: true, calls: [{ i: 0, op: 'cut', tool: 'video_cut', args: {}, by: 'wired', wired: true, missing: ['start'] }], gaps: ['cut 缺少:start'], wired: 1, total: 1, uml: 'x' };
const lf = S.classifyStuck(leafT);
ok(lf.class === 'leaf' && lf.evidence.missing[0][0] === 'start' && lf.evidence.ops[0] === 'cut', 'leaf：必填參數缺，證據列出 op 與缺的參數');

// unknown：成功的紀錄、或完全沒有可判定的欄位，都不猜
const okT = { ok: true, calls: [{ i: 0, op: 'cut', tool: 'video_cut', args: {}, by: 'wired', wired: true, missing: [] }], gaps: [], wired: 1, total: 1, uml: 'x' };
ok(cls(okT) === 'unknown', 'unknown：成功紀錄沒有卡關，回 unknown');
ok(cls({}) === 'unknown' && cls(null) === 'unknown', 'unknown：空物件與 null 回 unknown，不丟例外');
ok(cls({ ok: false, calls: [], gaps: [], uml: 'x' }) === 'unknown', 'unknown：有 uml 但沒有 gaps 也沒有單元，無法判定，回 unknown');

// 順序：上游失敗先歸上游（route 優先於其他）
ok(cls(Object.assign({}, leafT, { error: 'no such harness domain: x' })) === 'route', '順序：route 優先於 leaf');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
