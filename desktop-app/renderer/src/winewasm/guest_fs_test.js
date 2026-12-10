// guest_fs 的變更介面測試：mkdir／rmdir／unlink／rename（含目錄子樹搬移）。
// 這些是 wine 註冊表存檔（tmp → rename）與前綴初始化會用到的真功能；缺少時 linux_abi 會回 EROFS。
// 用法：node guest_fs_test.js
'use strict';
const assert = require('assert');
const { createGuestFs } = require('./guest_fs.js');

const E = { NOENT: -2, EXIST: -17, NOTDIR: -20, ISDIR: -21, NOTEMPTY: -39, INVAL: -22 };
const text = (u8) => (u8 ? Buffer.from(u8).toString('utf8') : null);
let n = 0;
const ok = (msg) => { n++; void msg; };

{ // mkdir：建立、重複、上層不存在
  const fs = createGuestFs({});
  assert.strictEqual(fs.mkdir('/a', 0o755), 0); ok();
  assert.strictEqual(fs.isDir('/a'), true); ok();
  assert.strictEqual(fs.mkdir('/a', 0o755), E.EXIST); ok();
  assert.strictEqual(fs.mkdir('/x/y', 0o755), E.NOENT); ok();
  fs.write('/f', 'z');
  assert.strictEqual(fs.mkdir('/f', 0o755), E.EXIST); ok();
}
{ // rmdir：空目錄可刪、非空回 NOTEMPTY、檔案回 NOTDIR、不存在回 NOENT、根目錄禁止
  const fs = createGuestFs({ dirs: ['/d/sub'], files: { '/d/sub/k': 'v' } });
  assert.strictEqual(fs.rmdir('/d'), E.NOTEMPTY); ok();
  assert.strictEqual(fs.rmdir('/d/sub/k'), E.NOTDIR); ok();
  assert.strictEqual(fs.rmdir('/none'), E.NOENT); ok();
  assert.strictEqual(fs.rmdir('/'), E.INVAL); ok();
  assert.strictEqual(fs.unlink('/d/sub/k'), 0); ok();
  assert.strictEqual(fs.rmdir('/d/sub'), 0); ok();
  assert.strictEqual(fs.rmdir('/d'), 0); ok();
  assert.strictEqual(fs.exists('/d'), false); ok();
}
{ // unlink：檔案刪除、目錄回 ISDIR、不存在回 NOENT；刪除後不再存在
  const fs = createGuestFs({ dirs: ['/d'], files: { '/d/f': 'x' } });
  assert.strictEqual(fs.unlink('/d'), E.ISDIR); ok();
  assert.strictEqual(fs.unlink('/d/none'), E.NOENT); ok();
  assert.strictEqual(fs.unlink('/d/f'), 0); ok();
  assert.strictEqual(fs.read('/d/f'), null); ok();
}
{ // rename：檔案覆寫式搬移（註冊表 tmp → 正式檔的形式）
  const fs = createGuestFs({ dirs: ['/reg'], files: { '/reg/user.reg.tmp': 'new', '/reg/user.reg': 'old' } });
  assert.strictEqual(fs.rename('/reg/user.reg.tmp', '/reg/user.reg'), 0); ok();
  assert.strictEqual(text(fs.read('/reg/user.reg')), 'new'); ok();
  assert.strictEqual(fs.read('/reg/user.reg.tmp'), null); ok();
  assert.strictEqual(fs.rename('/reg/missing', '/reg/x'), E.NOENT); ok();
  assert.strictEqual(fs.rename('/reg/user.reg', '/nodir/x'), E.NOENT); ok();
}
{ // rename：目錄整棵子樹搬移
  const fs = createGuestFs({ dirs: ['/src/a'], files: { '/src/a/f': 'payload' } });
  assert.strictEqual(fs.rename('/src', '/dst'), 0); ok();
  assert.strictEqual(fs.isDir('/dst/a'), true); ok();
  assert.strictEqual(text(fs.read('/dst/a/f')), 'payload'); ok();
  assert.strictEqual(fs.exists('/src'), false); ok();
  assert.strictEqual(fs.read('/src/a/f'), null); ok();
}
{ // rename：檔案覆寫目錄、目錄覆寫檔案
  const fs = createGuestFs({ dirs: ['/d'], files: { '/f': 'x' } });
  assert.strictEqual(fs.rename('/f', '/d'), E.ISDIR); ok();
  const fs2 = createGuestFs({ dirs: ['/d'], files: { '/f': 'x' } });
  assert.strictEqual(fs2.rename('/d', '/f'), E.NOTDIR); ok();
}
console.log('guest_fs: ' + n + ' assertions passed (mkdir, rmdir, unlink, rename incl. subtree move)');
