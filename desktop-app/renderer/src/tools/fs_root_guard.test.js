'use strict';
// fs_list_files 根目錄守門（2026-12-04）：傳 "/"、"\"、"C:\"、空字串時要回說明，不列整台電腦的根目錄。
// 執行：node renderer/src/tools/fs_root_guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../bootstrap.js'), 'utf8').replace(/\r\n/g, '\n');

// 從 bootstrap.js 抽出真的 fsIsRootPath
const start = src.indexOf('  function fsIsRootPath(p) {');
assert.ok(start >= 0, '找不到 fsIsRootPath');
const end = src.indexOf('\n  }\n', start) + 5;
const isRoot = new Function(src.slice(start, end).trim() + '\nreturn fsIsRootPath;')();

let passed = 0;
function t(name, fn) { fn(); passed++; console.log('ok - ' + name); }

t('根目錄形式都判為根：/、\\、空字串、C:、C:\\、C:/、D:/', () => {
    for (const p of ['/', '\\', '', '   ', undefined, null, 'C:', 'C:\\', 'C:/', 'd:/', '//']) {
        assert.strictEqual(isRoot(p), true, JSON.stringify(p));
    }
});
t('真的資料夾不算根：D:/Downloads/js-gpgpu、/home/me、C:\\專案', () => {
    for (const p of ['D:/Downloads/js-gpgpu', 'D:\\Downloads\\js-gpgpu', '/home/me', 'C:\\專案', 'fap:js-gpgpu', '.']) {
        assert.strictEqual(isRoot(p), false, p);
    }
});
t('守門在 readdir 之前，且錯誤訊息指向 fap_list_files／list_file_access_points', () => {
    const guard = src.indexOf('if (fsIsRootPath(parsed.path))');
    const read = src.indexOf('await window.desktopAPI.rawfs.readdir(parsed.path)');
    assert.ok(guard > 0 && read > guard, 'guard must precede readdir');
    const block = src.slice(guard, read);
    assert.ok(/root_path: true/.test(block) && /fap_list_files/.test(block) && /list_file_access_points/.test(block), block);
    assert.ok(/_listAllFapAccessPoints\(\)/.test(block), '應附上已授權的存取點名稱');
});
t('工具說明點出：要看授權資料夾請用 fap_list_files', () => {
    assert.ok(/請用 fap_list_files，不要傳/.test(src));
});

console.log(`\n${passed} passed`);
