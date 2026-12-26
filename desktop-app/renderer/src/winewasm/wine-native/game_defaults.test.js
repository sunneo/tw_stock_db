'use strict';
const assert = require('assert'), fs = require('fs'); const { addGameDefaults, DEVICE } = require('./game_defaults.js'); const { RegJournal } = require('./reg_journal.js');
const base = 'WINE REGISTRY Version 2\n\n#arch=win32\n\n[Software\\\\Wine\\\\Fonts] 1\n#time=1\n"Codepages"="1252,437"\n', sec = '[Software\\\\Blizzard Entertainment\\\\Diablo II\\\\VideoConfig]';
const a = addGameDefaults(base); assert(a.startsWith(base) && a.includes(sec) && a.includes('"DeviceName"="' + DEVICE + '"\n') && a.includes('"dwFlags"=dword:00000001\n'));
assert.strictEqual(addGameDefaults(a), a, '重複套用不增加');
// 原本就有的值不覆蓋，只補缺的；段落在中間也一樣
const own = base + '\n' + sec.toLowerCase() + ' 5\n#time=2\n"devicename"="My Card"\n"Render"=dword:00000003\n\n[Software\\\\Zed] 1\n"dwFlags"=dword:00000009\n', b = addGameDefaults(own);
assert(b.includes('"devicename"="My Card"') && !b.includes(DEVICE) && b.indexOf('"dwFlags"=dword:00000001') < b.indexOf('[Software\\\\Zed]') && b.includes('"dwFlags"=dword:00000009'));
// 使用者在 Wine 裡改過的（保存的變更）優先於預設值
const j = new RegJournal(require('./request_codes.json'), { v: 1, keys: [{ p: '\\Registry\\User\\S-1-5-21-0-0-0-1000\\Software\\Blizzard Entertainment\\Diablo II\\VideoConfig', vals: { dwFlags: [4, Buffer.from([0x11, 0, 0, 0]).toString('base64')] } }] });
const c = j.apply('user.reg', a); assert(c.includes('"dwFlags"=dword:00000011') && !c.includes('"dwFlags"=dword:00000001') && c.includes(DEVICE));
// 名稱要和 ddraw 轉接層回報的一致
assert(fs.readFileSync(__dirname + '/tools/ddraw-shim/ddraw_shim.c', 'utf8').includes('"' + DEVICE + '"'));
console.log('game_defaults OK');
