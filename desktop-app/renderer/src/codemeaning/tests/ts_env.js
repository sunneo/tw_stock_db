// 測試用的語法樹：WebServices 的文法（web-tree-sitter 0.25，經 spe_ts.adapt 轉成舊形狀），或 FA_TS_DIR 指到的 0.20.8 快取。找不到就回 null，測試略過並說明。
'use strict';
const fs = require('fs'), path = require('path');
const Ts = require('../vendor/javascripts/spe_ts.js');
module.exports = async function () {
    const own = path.resolve(__dirname, '../../../../../../WebServices/redmine/plugins/redmine_ai_chat/assets/treesitter'), old = process.env.FA_TS_DIR;
    let P, dir, wasm;
    if (old && fs.existsSync(path.join(old, 'tree-sitter.js'))) { dir = old; P = require(path.join(old, 'tree-sitter.js')); }
    else if (fs.existsSync(path.join(own, 'tree-sitter.cjs'))) { dir = own; P = Ts.adapt(require(path.join(own, 'tree-sitter.cjs'))); }
    else return null;
    wasm = path.join(dir, 'tree-sitter.wasm'); await P.init({ locateFile: () => wasm }); const cache = {};
    return { dir, parser: async (l) => { const g = Ts.GRAMMAR[l]; if (!g) throw new Error('沒有 ' + l + ' 的文法'); if (!cache[g]) { const p = new P(); p.setLanguage(await P.Language.load(path.join(dir, 'tree-sitter-' + g + '.wasm'))); cache[g] = (s) => p.parse(s).rootNode; } return cache[g]; } };
};
