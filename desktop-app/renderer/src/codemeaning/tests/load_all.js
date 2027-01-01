// 測試用：把 codemeaning 的模組讀成 bundle.js 要的 { 檔名: 原始碼 }，其餘由 recipe/ 提供（產品裡是 embed-code-ui.js 做這件事）。
'use strict';
const fs = require('fs'), path = require('path'), root = path.resolve(__dirname, '..');
module.exports = function () {
    const sources = {}; for (const d of ['vendor/ir', 'vendor/javascripts', 'vendor/change', '.']) for (const f of fs.readdirSync(path.join(root, d))) if (f.endsWith('.js') && f !== 'bundle.js') sources[f.slice(0, -3)] = fs.readFileSync(path.join(root, d, f), 'utf8');
    return require('../bundle.js').load(sources, { spe_code_patch: require('../../recipe/code_patch_core.js'), spe_syntax_fix: require('../../recipe/syntax_fix_core.js'), coding_edit: require('../../../../coding-edit.js') }, { SpeUI: { tx: (en, zh) => zh } });
};
