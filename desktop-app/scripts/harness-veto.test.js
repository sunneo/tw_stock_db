// node scripts/harness-veto.test.js  (在 desktop-app/ 執行)
// 離線 harness 的否決詞（veto）與留出閘（holdout_core）測試。純 Node，不啟動 GUI、不碰檔案。
const H = require('../renderer/src/harness/intent_harness.js');
const HO = require('../renderer/src/harness/holdout_core.js');

let fail = 0; let count = 0;
const check = (name, cond, detail) => {
  count++;
  if (!cond) { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)); } else console.log('ok  ', name);
};
const eq = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), [a, '!=', b]);
const throws = (name, fn, msg) => {
  let got = null; try { fn(); } catch (e) { got = String(e && e.message); }
  check(name, got !== null && (msg === undefined || got.indexOf(msg) >= 0), got);
};

// ---- 測試領域：刪除類句子，frames 只看「刪」 ----
const frames = [{
  name: 'del',
  test: (c) => /刪/.test(c),
  build: (c) => [{ op: 'delete', args: { a: c } }]
}];
const ops = { delete: { params: 'a:str', ret: 'bool' } };

H.registerDomain({ id: 'vt-veto', label: '否決測試', ops, frames, veto: ['不要', /別動/] });
H.registerDomain({ id: 'vt-plain', label: '沒設否決', ops, frames });

// ---- 否決詞：擋下與紀錄 ----
const plain = H.decompose('vt-veto', '刪掉前半段');
eq('無否決詞的句子正常接', plain.ok, true);
eq('無否決詞的句子沒有 vetoed 欄位', plain.vetoed, undefined);
eq('無否決詞的句子有一個意圖', plain.intents.length, 1);

const v1 = H.decompose('vt-veto', '不要刪掉前半段');
eq('字串否決詞擋下：ok 為 false', v1.ok, false);
eq('字串否決詞擋下：不產生意圖', v1.intents.length, 0);
eq('字串否決詞擋下：紀錄寫明領域與詞', v1.vetoed, { domain: 'vt-veto', word: '不要' });
check('字串否決詞擋下：gaps 寫明被哪個領域的哪個否決詞擋下',
  v1.gaps.indexOf('被領域「vt-veto」的否決詞「不要」擋下') >= 0, v1.gaps);
eq('字串否決詞擋下：不跑 via（沒有分解器介入）', v1.via, []);

const v2 = H.decompose('vt-veto', '別動它，刪掉前半段');
eq('正規表示式否決詞擋下', v2.vetoed, { domain: 'vt-veto', word: '別動' });
eq('正規表示式否決詞擋下：ok 為 false', v2.ok, false);

// 正規表示式帶 g 旗標時多次呼叫結果一致（lastIndex 已重置）
H.registerDomain({ id: 'vt-gflag', label: 'g旗標', ops, frames, veto: [/別動/g] });
eq('g 旗標正規表示式第一次擋下', H.decompose('vt-gflag', '別動刪').ok, false);
eq('g 旗標正規表示式第二次仍擋下', H.decompose('vt-gflag', '別動刪').ok, false);

// explain 會列出擋下
check('explain 列出擋下來源', H.explain(v1).indexOf('擋下:vt-veto/不要') >= 0, H.explain(v1));

// ---- 沒設 veto 的領域：行為與以前一樣 ----
const pl = H.decompose('vt-plain', '不要刪掉前半段');
eq('沒設 veto 的領域：同一句照常接', pl.ok, true);
eq('沒設 veto 的領域：沒有 vetoed', pl.vetoed, undefined);
eq('沒設 veto 的領域：意圖數與無否決的句子相同', pl.intents.length, 1);
eq('沒設 veto 的領域：意圖參數照舊（frames 直接取子句，「不要」不在前綴詞表內故保留）', pl.intents[0].args, { a: '不要刪掉前半段' });
eq('否決只影響該領域：vt-veto 擋下的句子，vt-plain 仍接', H.decompose('vt-plain', '別動它刪掉').ok, true);

// ---- 正規化：opts.normalize 先改寫再比對 ----
const nz = H.decompose('vt-veto', '不要刪掉前半段', {}, { normalize: (s) => s.replace('不要', '') });
eq('正規化後否決詞消失：不擋，照常接', nz.ok, true);
const nz2 = H.decompose('vt-veto', '不要刪掉前半段', {}, { normalize: (s) => s });
eq('正規化為原句：仍擋下', nz2.vetoed, { domain: 'vt-veto', word: '不要' });

// ---- 註冊檢查 ----
throws('veto 型別錯誤丟錯', () => H.registerDomain({ id: 'vt-bad1', ops, frames, veto: 123 }), 'domain veto');
throws('veto 空字串丟錯', () => H.registerDomain({ id: 'vt-bad2', ops, frames, veto: [''] }), 'domain veto');
check('沒設 veto 註冊不丟錯', H.getDomain('vt-plain') !== null);

// ---- 留出閘 holdout_core ----
{
  const g = HO.newPatternGate();
  eq('初始：不准新增（0/2）', g.allowPattern('time').ok, false);
  g.observe('time', { id: 'a', pass: false });
  eq('一次乾淨失敗仍不准', g.allowPattern('time').ok, false);
  g.observe('time', { id: 'a', pass: false });
  eq('同一題重複失敗只算一次', g.snapshot('time').cleanFailures, 1);
  g.observe('time', { id: 'b', pass: false });
  eq('兩次乾淨留出失敗後准新增', g.allowPattern('time').ok, true);
  g.addPattern('time');
  eq('新增後該類計數歸零', g.snapshot('time').cleanFailures, 0);
  eq('新增後 added 為 1', g.snapshot('time').added, 1);
  eq('新增後又要重新累積兩次', g.allowPattern('time').ok, false);
  g.observe('time', { id: 'c', pass: true });
  eq('通過的乾淨題不計入失敗', g.snapshot('time').cleanFailures, 0);
}

{
  const g = HO.newPatternGate({ cap: 3 });
  for (let i = 0; i < 3; i++) {
    g.observe('cap', { id: 'x' + i + 'a', pass: false });
    g.observe('cap', { id: 'x' + i + 'b', pass: false });
    eq('上限內第 ' + (i + 1) + ' 個範式可新增', g.allowPattern('cap').ok, true);
    g.addPattern('cap');
  }
  eq('每類上限 3：第 4 個不准', g.allowPattern('cap').ok, false);
  check('每類上限：reason 寫明上限', String(g.allowPattern('cap').reason).indexOf('cap') === 0, g.allowPattern('cap'));
  g.observe('cap', { id: 'y1', pass: false });
  g.observe('cap', { id: 'y2', pass: false });
  eq('到上限後即使再有失敗仍不准', g.allowPattern('cap').ok, false);
  throws('到上限強行新增丟錯', () => g.addPattern('cap'), 'holdout gate');
  eq('上限計數正確', g.snapshot('cap').added, 3);
}

{
  const g = HO.newPatternGate();
  g.markSeen('s1');
  g.observe('seen', { id: 's1', pass: false });
  g.observe('seen', { id: 's1', pass: false });
  eq('seen 題失敗不算乾淨失敗', g.snapshot('seen').cleanFailures, 0);
  eq('seen 題失敗算回歸', g.snapshot('seen').seenRegressions, 1);
  g.observe('seen', { id: 's2', pass: false, seen: true });
  eq('seen 旗標的題也只算回歸', g.snapshot('seen').seenRegressions, 2);
  eq('seen 題不能讓閘放行', g.allowPattern('seen').ok, false);
  g.observe('seen', { id: 's3', pass: true, seen: true });
  eq('seen 通過不改任何計數', g.snapshot('seen').cleanFailures + g.snapshot('seen').seenRegressions, 2);
}

{
  const g = HO.newPatternGate({ cleanFailures: 1 });
  g.observe('one', { id: 'q', pass: false });
  eq('cleanFailures 可設為 1', g.allowPattern('one').ok, true);
  g.observe('other', { id: 'q', pass: false });
  eq('不同類別各自計數', g.snapshot('other').cleanFailures, 1);
  eq('不同類別互不影響', g.snapshot('one').cleanFailures, 1);
}

throws('cap 為 0 丟錯', () => HO.newPatternGate({ cap: 0 }), 'holdout cap');
throws('cleanFailures 非整數丟錯', () => HO.newPatternGate({ cleanFailures: 1.5 }), 'holdout cleanFailures');

console.log('\n' + (count - fail) + '/' + count + ' 通過');
if (fail) { console.log(fail + ' 項失敗'); process.exitCode = 1; }
