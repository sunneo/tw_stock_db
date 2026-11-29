#!/usr/bin/env node
// 讓 require('js-gpgpu/…') 找得到子模組 renderer/src/gpgpu（工作室子模組 renderer/src/studio-lib 的程式都用這個名字）。
// 做法：在 desktop-app/node_modules/js-gpgpu 建立一個指向子模組的目錄連結（Windows 用 junction，不需系統管理員權限）。
// 乾淨 clone 之後執行一次：  git submodule update --init --recursive  然後  node scripts/link-gpgpu-module.js
// 已存在就不動。node_modules 不進版本控制。
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const target = path.join(root, 'renderer', 'src', 'gpgpu');
const link = path.join(root, 'node_modules', 'js-gpgpu');
if (!fs.existsSync(path.join(target, 'package.json'))) {
    throw new Error('js-gpgpu 子模組尚未初始化（' + target + '）：先執行 git submodule update --init --recursive');
}
fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
if (fs.existsSync(link)) { console.log('已存在：' + link); process.exit(0); }
fs.symlinkSync(target, link, 'junction');
console.log('已建立連結：' + link + ' → ' + target);
