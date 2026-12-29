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

  // ISO9660 安裝來源：合成映像，range read 不整包載入
  {
    const S = 2048, img = Buffer.alloc(32 * S);
    const both = (b, o, v) => { b.writeUInt32LE(v, o); b.writeUInt32BE(v, o + 4); };
    const rec = (name, extent, size, flags) => {
      const nb = Buffer.from(name, 'ascii'), len = 33 + nb.length + (nb.length % 2 === 0 ? 1 : 0);
      const b = Buffer.alloc(len); b[0] = len; both(b, 2, extent); both(b, 10, size); b[25] = flags; b[32] = nb.length; nb.copy(b, 33); return b;
    };
    const pvd = img.subarray(16 * S, 17 * S); pvd[0] = 1; pvd.write('CD001', 1, 'ascii'); pvd[6] = 1;
    rec('\x00', 18, S, 2).copy(pvd, 156);
    const term = img.subarray(17 * S, 18 * S); term[0] = 255; term.write('CD001', 1, 'ascii'); term[6] = 1;
    const tagData = Buffer.from('[TagInfo]\nApplication=Test\n'), insData = Buffer.from('ins'), exeData = Buffer.alloc(5000, 7), datData = Buffer.from('hello-iso');
    tagData.copy(img, 20 * S); insData.copy(img, 21 * S); exeData.copy(img, 22 * S); datData.copy(img, 26 * S);
    let o = 18 * S;
    for (const r of [rec('\x00', 18, S, 2), rec('\x01', 18, S, 2), rec('DATA.TAG;1', 20, tagData.length, 0),
      rec('SETUP.INS;1', 21, insData.length, 0), rec('GAME.EXE;1', 22, exeData.length, 0), rec('SUB', 19, S, 2)]) { r.copy(img, o); o += r.length; }
    o = 19 * S;
    for (const r of [rec('\x00', 19, S, 2), rec('\x01', 18, S, 2), rec('FILE.DAT;1', 26, datData.length, 0)]) { r.copy(img, o); o += r.length; }
    let maxRead = 0;
    const list = await IS.listIso9660Files({ size: img.length, read: async (off, len) => { maxRead = Math.max(maxRead, len); return img.subarray(off, off + len); } });
    assert.deepStrictEqual(list.map((f) => f.rel).sort(), ['DATA.TAG', 'GAME.EXE', 'SETUP.INS', 'SUB/FILE.DAT']);
    const exe = list.find((f) => f.rel === 'GAME.EXE');
    assert.strictEqual((await exe.readRange(4990, 100)).length, 10);
    assert.strictEqual(Buffer.from(await list.find((f) => f.rel === 'SUB/FILE.DAT').read()).toString(), 'hello-iso');
    assert.ok(maxRead <= S, 'list 只讀目錄 sector，maxRead=' + maxRead);
  }
  // AUTORUN：解析與決策（disc1 形狀、disc2 無 autorun、一般 PE、缺檔）
  {
    const ar = IS.parseAutorun(Buffer.from('[Autorun]\nOpen = Setup.exe\nIcon = Smlogo.ico\n'));
    assert.strictEqual(ar.open, 'Setup.exe'); assert.strictEqual(ar.icon, 'Smlogo.ico');
    const disc1 = ['Autorun.inf', 'DATA.TAG', 'setup.ins', 'SETUP.EXE', 'Swordman.exe'];
    assert.strictEqual(IS.decideAutorun({ autorun: ar, fileNames: disc1, targetKind: 'ne' }).action, 'install');
    assert.strictEqual(IS.decideAutorun({ autorun: null, fileNames: ['SWORDMAN/GAME.EXE'], targetKind: null }).action, 'none');
    const pe = IS.parseAutorun(Buffer.from('[autorun]\nshellexecute="GAME\\PLAY.EXE" -w\n'));
    const d = IS.decideAutorun({ autorun: pe, fileNames: ['GAME/PLAY.EXE'], targetKind: 'pe' });
    assert.strictEqual(d.action, 'run'); assert.strictEqual(d.target, 'GAME/PLAY.EXE'); assert.strictEqual(d.args, '-w');
    assert.strictEqual(IS.decideAutorun({ autorun: ar, fileNames: ['Autorun.inf'], targetKind: null }).action, 'missing');
    const ne = IS.parseAutorun(Buffer.from('[autorun]\nopen=OLD.EXE\n'));
    assert.strictEqual(IS.decideAutorun({ autorun: ne, fileNames: ['OLD.EXE'], targetKind: 'ne' }).action, 'unsupported');
  }
  console.log('installshield.test OK');
})().catch((e) => { console.error(e); process.exit(1); });
