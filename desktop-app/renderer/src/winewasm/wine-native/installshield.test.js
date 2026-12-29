'use strict';
const assert = require('assert'), fs = require('fs');
const IS = require('./installshield.js');
(async () => {
  const tagBytes = Buffer.from('[TagInfo]\nCompany=' + Buffer.from('漢堂資訊').toString('latin1') + '\n', 'latin1');
  // 真實 DATA.TAG 是 Big5；合成 fixture 直接用 Big5 bytes 組
  const big5 = (s) => Buffer.from(s, 'latin1');
  const tag = IS.parseDataTag(fs.existsSync('/tmp/install/DATA.TAG') ? fs.readFileSync('/tmp/install/DATA.TAG')
    : Buffer.concat([Buffer.from('[TagInfo]\nCompany='), Buffer.from([0xba,0x7e,0xb0,0xf3,0xb8,0xea,0xb0,0x54]),
      Buffer.from('\nApplication='), Buffer.from([0xa4,0xd1,0xa6,0x61,0xa7,0x54]), Buffer.from('\nVersion=1.00.000\n')]));
  assert.strictEqual(tag.company, '漢堂資訊'); assert.strictEqual(tag.application, '天地劫'); assert.strictEqual(tag.version, '1.00.000');
  let cab = { fileNames: ['SWORDMAN.EXE'], shortcuts: [{ name: '天地劫', target: 'SwordMan.EXE' }], dirs: [] };
  if (fs.existsSync('/tmp/install/DATA1.CAB')) {
    cab = IS.parseCabHeader(fs.readFileSync('/tmp/install/DATA1.CAB'));
    assert.ok(cab.fileNames.length > 600, cab.fileNames.length);
    assert.ok(cab.shortcuts.some((s) => /swordman\.exe/i.test(s.target)));
  }
  const plan = IS.planInstall({ dataTag: tag, cab, looseFiles: ['SWORDMAN.EXE', 'MISC/TFONT.DAT', 'SETUP.EXE', 'DATA1.CAB'] });
  assert.strictEqual(plan.targetDir, 'C:\\Program Files\\漢堂資訊\\天地劫');
  assert.strictEqual(plan.files.length, 2);
  assert.strictEqual(plan.registry[0].key, 'Software\\漢堂資訊\\天地劫\\1.00.000');
  const store = new Map(); let journal = null;
  const io = { mkdir: async () => {}, copyFile: async (src, dest) => { store.set(dest, src); return 10; },
    readRegistry: async () => journal, writeRegistry: async (j) => { journal = j; } };
  const rep = await IS.executeInstall(plan, io);
  assert.strictEqual(rep.files, 2); assert.ok(store.has('Program Files/漢堂資訊/天地劫/SWORDMAN.EXE'));
  assert.ok(Buffer.from(journal.keys[0].vals.InstallDir[1], 'base64').toString('utf16le').startsWith('C:\\Program Files\\'));
  console.log('installshield.test OK');
})().catch((e) => { console.error(e); process.exit(1); });
