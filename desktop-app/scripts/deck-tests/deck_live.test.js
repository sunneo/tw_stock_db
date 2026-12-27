'use strict';
const assert = require('assert');
const L = require('../../renderer/src/deck/deck_live.js');
assert.strictEqual(L.parseRequest('氣象新聞').layout, 'stage');
assert.strictEqual(L.parseRequest('本週週報測試狀況').kind, 'weekly');
assert.strictEqual(L.parseRequest('財經新聞').kind, 'finance');
const s = L.createSession(L.parseRequest('本週週報測試狀況'));
const a = L.planNext(s); assert.ok(a.narration.includes('週報') || a.title.length);
L.insertFact(s, { text: '測試通過率升到 98%', source: 'CI' });
const b = L.planNext(s); assert.strictEqual(b.title, '即時查證'); assert.ok(b.bullets.join().includes('CI'));
L.pasteMaterial(s, { text: '組員貼的截圖說明' });
assert.strictEqual(L.planNext(s).title, '剛貼上的素材');
s.phase = 'closing'; const end = L.planNext(s);
assert.strictEqual(end.title, '結尾'); assert.strictEqual(s.phase, 'done');
assert.ok(L.avatarSvg('smile', 0.5).includes('<svg'));
assert.ok(L.avatarSvg('serious', 0).includes('ellipse'));
console.log('deck_live.test OK');
// 角色與等待動作樣板
assert.strictEqual(L.parseRequest('眼鏡老師播週報').character, 'teacher');
assert.strictEqual(L.parseRequest('帥哥講財經').waitTemplate, null); // 不綁角色,每次等待亂數選
assert.strictEqual(L.parseRequest('用沙漏等待').waitTemplate, 'hourglass'); // 明確指定才固定
assert.strictEqual(L.pickWaitTemplate(() => 0).id, 'hourglass');
assert.strictEqual(L.pickWaitTemplate(() => 0.99, 'hourglass').id, 'gendo-pose'); // 避開上一個
for (let i = 0; i < 50; i++) assert.notStrictEqual(L.pickWaitTemplate(Math.random, 'clock-countdown').id, 'clock-countdown');
assert.ok(L.avatarSvg('thinking', 0, false, 'gendo', 'teacher').includes('rotate(-18')); // 雙手交握
assert.ok(L.avatarSvg('rate-limited', 0, false, 'gendo-slap', 'teacher').includes('再等一下')); // 拍按鈕
assert.ok(L.avatarSvg('thinking', 0, false, 'clock', 'handsome').includes('animateTransform'));
assert.ok(L.avatarSvg('serious',0,false,null,'hotblood').includes('#bf360c')); // 火焰眉
assert.ok(L.avatarSvg('smile',0,false,null,'english').includes('#f2c94c')); // 金髮波浪

assert.strictEqual(L.parseRequest('女武神講英文').character, 'english');
const valk = L.avatarSvg('smile', 0, false, null, 'english');
assert.ok(valk.includes('valkyrie-wings') && valk.includes('valkyrie-armor')); // 翅膀頭飾+鎧甲
assert.ok(valk.includes('data-elbow-y="253"')); // 手肘頂桌
const srcTxt = require('fs').readFileSync(require('path').join(__dirname, '../../renderer/src/deck/deck_live.js'), 'utf8');
const deskH = parseFloat(/\.desk\{[^}]*height:([\d.]+)%/.exec(srcTxt)[1]);
const avH = parseFloat(/data-layout=desk\] \.avatar\{[^}]*height:([\d.]+)%/.exec(srcTxt)[1]);
assert.ok(Math.abs(deskH - (300 - 253) / 300 * avH) < 0.15, 'desk top aligns elbow: ' + deskH + ' vs ' + avH);
console.log('valkyrie+elbow OK');
