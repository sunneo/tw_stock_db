'use strict';
// 一句話訓練的橋樑一致性測試（第一步）：規格合法性、重置後可重現、同輸入同結果、欄位型態正確、存讀檔往返、緊急停止、真實程式需同意。
// 用法：node scripts/training-bridge.test.js
const assert = require('assert');
const path = require('path');
const B = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'bridge_core.js'));
const X = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'examples.js'));

let pass = 0, fail = 0;
const check = (name, fn) => { try { fn(); pass++; console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e.message || e)); } };
const J = (x) => JSON.stringify(x);

// 1) 規格合法性
check('三個範例規格都合法', () => {
    for (const s of [X.echoGuessSpec, X.gridWalkSpec, X.roomCommandSpec]) assert.deepStrictEqual(B.validateSpec(s), [], s.id);
});
check('規格不合法會被擋：缺 id、型態不認得、按鍵沒列 choices、沒有同意條件', () => {
    const bad = JSON.parse(J(X.echoGuessSpec));
    bad.id = '';
    bad.observation.fields[0].type = 'video';
    bad.action = { kind: 'keys', fields: [{ name: 'k', type: 'key' }] };
    bad.consent = { emergencyStop: false, realRequiresYes: true };
    const e = B.validateSpec(bad);
    assert.ok(e.some((x) => /缺 id/.test(x)), 'id');
    assert.ok(e.some((x) => /型態必須是/.test(x)), 'type');
    assert.ok(e.some((x) => /choices/.test(x)), 'choices');
    assert.ok(e.some((x) => /consent/.test(x)), 'consent');
});
check('建立橋樑時規格或轉接不合法會丟錯（不靜默）', () => {
    assert.throws(() => B.createBridge({ id: 'x' }, X.makeEchoGuess()), /規格不合法/);
    assert.throws(() => B.createBridge(X.echoGuessSpec, {}), /轉接必須有/);
    const noSave = { reset() { return {}; }, step() { return {}; } };
    assert.throws(() => B.createBridge(X.echoGuessSpec, noSave), /存讀檔/);
});

// 2) 重置後可重現、同輸入同結果、欄位型態正確
const cases = [
    ['文字（猜字）', X.echoGuessSpec, X.makeEchoGuess, 2, [{ guess: '狗' }, { guess: '鳥' }]],
    ['畫面（格子）', X.gridWalkSpec, X.makeGridWalk, 3, [{ key: 'right' }, { key: 'down' }, { key: 'down' }, { key: 'down' }, { key: 'right' }]],
];
for (const [label, spec, make, seed, acts] of cases) {
    check(label + '：重置後可重現（同種子兩次重置，觀察完全相同）', () => {
        const b1 = B.createBridge(spec, make()), b2 = B.createBridge(spec, make());
        assert.strictEqual(J(b1.reset(seed)), J(b2.reset(seed)));
    });
    check(label + '：同輸入同結果（同種子、同動作序列，整條軌跡相同）', () => {
        const run = () => { const b = B.createBridge(spec, make()); b.reset(seed); acts.forEach((a) => { if (!b.trail().some((t) => t.end)) b.act(a); }); return J(b.trail()); };
        assert.strictEqual(run(), run());
    });
    check(label + '：每一步觀察的欄位與型態符合規格，分數是數字、結束是布林', () => {
        const b = B.createBridge(spec, make()); const r0 = b.reset(seed);
        for (const f of spec.observation.fields) assert.deepStrictEqual(B.checkValue(f, r0.observation[f.name], 'observation'), [], f.name);
        assert.strictEqual(typeof r0.score, 'number'); assert.strictEqual(typeof r0.end, 'boolean');
        for (const a of acts) { if (b.trail().some((t) => t.end)) break; const r = b.act(a); assert.strictEqual(typeof r.score, 'number'); }
    });
}
check('動作不合規格會被拒：欄位缺、按鍵不在選項內', () => {
    const b = B.createBridge(X.gridWalkSpec, X.makeGridWalk()); b.reset(0);
    assert.throws(() => b.act({}), /缺欄位 key/);
    assert.throws(() => b.act({ key: 'jump' }), /必須是 up/);
});
check('重置時的種子必須是整數', () => {
    const b = B.createBridge(X.echoGuessSpec, X.makeEchoGuess());
    assert.throws(() => b.reset('2'), /整數/);
});

// 3) 存讀檔往返：存檔後繼續走，與讀檔後繼續走，結果逐位相同
check('存讀檔：存檔後讀回，接著的動作結果與原本相同', () => {
    const b = B.createBridge(X.gridWalkSpec, X.makeGridWalk()); b.reset(1); b.act({ key: 'down' }); b.act({ key: 'right' });
    const snap = JSON.parse(J(b.save()));
    const a = b.act({ key: 'down' });
    const b2 = B.createBridge(X.gridWalkSpec, X.makeGridWalk()); b2.reset(0); b2.load(snap);
    const c = b2.act({ key: 'down' });
    assert.strictEqual(J(a), J(c));
});
check('沒有支援存檔的規格（roomCommand）呼叫 save 會明確拒絕', () => {
    const b = B.createBridge(X.roomCommandSpec, X.makeRoomCommand(), { consent: true }); b.reset(0);
    assert.throws(() => b.save(), /沒有支援存檔/);
});

// 4) 緊急停止：停了以後不能再送動作或重置
check('緊急停止後不能再送動作或重置', () => {
    const b = B.createBridge(X.echoGuessSpec, X.makeEchoGuess()); b.reset(0); b.emergencyStop();
    assert.strictEqual(b.stopped, true);
    assert.throws(() => b.act({ guess: '貓' }), /緊急停止/);
    assert.throws(() => b.reset(1), /緊急停止/);
});

// 5) 真實程式需要明確同意
check('控制真實程式（real:true）沒有同意就不接上', () => {
    assert.throws(() => B.createBridge(X.roomCommandSpec, X.makeRoomCommand()), /明確同意/);
    assert.throws(() => B.createBridge(X.roomCommandSpec, X.makeRoomCommand(), { consent: false }), /明確同意/);
});
check('真實程式同意後：命令列範例可以跑完，得分與結束正確', () => {
    const b = B.createBridge(X.roomCommandSpec, X.makeRoomCommand(), { consent: true });
    const r0 = b.reset(1); assert.strictEqual(r0.end, false);
    const r1 = b.act({ cmd: 'take' });
    assert.strictEqual(r1.end, true); assert.strictEqual(r1.score, 1);
    const r2 = B.createBridge(X.roomCommandSpec, X.makeRoomCommand(), { consent: true }); r2.reset(0);
    r2.act({ cmd: 'take' }); const r3 = r2.act({ cmd: 'wait' });
    assert.strictEqual(r3.score, 0, '桌上沒有鑰匙時拿不到分數');
});

console.log('\n' + (pass + fail) + ' 項：' + pass + ' 通過，' + fail + ' 失敗');
process.exit(fail ? 1 : 0);
