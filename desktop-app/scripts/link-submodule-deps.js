// node desktop-app/scripts/link-submodule-deps.js
// 讓 renderer/src/studio-lib 的 `require('js-gpgpu/...')` 解得到 renderer/src/gpgpu（子模組）。
// 原因：studio-lib/package.json 宣告 js-gpgpu 是 GitHub 依賴，但這個 repo 沒有跑過它的 npm install，
// 所以 Node 找不到套件。做法：在 renderer/src/node_modules/js-gpgpu 建一個指向子模組的連結。
// Node 從 studio-lib/training 往上找 node_modules 時會經過 renderer/src，所以這個連結就夠用。
// 不改任何子模組檔案，也不改 package.json；node_modules 在 .gitignore 裡，連結不會被提交。
// 可重複執行（已存在且指向正確就不動）。
'use strict';
const fs = require('fs');
const path = require('path');

const desktopApp = path.resolve(__dirname, '..');
const target = path.join(desktopApp, 'renderer', 'src', 'gpgpu');
const linkDir = path.join(desktopApp, 'renderer', 'src', 'node_modules');
const link = path.join(linkDir, 'js-gpgpu');

if (!fs.existsSync(path.join(target, 'package.json'))) {
  console.error('找不到子模組 renderer/src/gpgpu（請先 git submodule update --init）');
  process.exit(1);
}
fs.mkdirSync(linkDir, { recursive: true });

let existing = null;
try { existing = fs.realpathSync(link); } catch (_) { existing = null; }
if (existing === fs.realpathSync(target)) {
  console.log('已存在：' + link + ' → ' + target);
  process.exit(0);
}
if (existing !== null || fs.existsSync(link)) {
  // 只移除我們自己建立的連結（junction／symlink），不動真正的目錄
  const st = fs.lstatSync(link);
  if (!st.isSymbolicLink()) { console.error(link + ' 已存在且不是連結，請人工檢查後刪除'); process.exit(1); }
  fs.unlinkSync(link);
}
// Windows 上用 junction（不需要系統管理員權限）；其他平台用 dir symlink
fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
console.log('已建立：' + link + ' → ' + target);
