'use strict';
const assert = require('assert'), { addOpenSubstitutes, patchFontSubstitutes } = require('./host_fonts.js');
const K = '[Software\\\\Microsoft\\\\Windows NT\\\\CurrentVersion\\\\FontSubstitutes] 1', reg = ['WINE REGISTRY Version 2', '', K, '#time=1', '"Helv"="MS Sans Serif"', '"Times New Roman CE,238"="Times New Roman,238"', '', '[Other] 1', '"Arial"="x"', ''].join('\n');
const all = { 'LiberationSerif-Regular.ttf': 1, 'LiberationSans-Regular.ttf': 1, 'LiberationMono-Regular.ttf': 1 }, out = addOpenSubstitutes(reg, all), sec = out.split('[Other]')[0];
assert(sec.includes('"Times New Roman"="Liberation Serif"') && sec.includes('"Arial"="Liberation Sans"') && sec.includes('"Courier New"="Liberation Mono"')); assert(out.endsWith('[Other] 1\n"Arial"="x"\n'));
assert.strictEqual(addOpenSubstitutes(out, all), out, '重複執行不再加'); assert.strictEqual(addOpenSubstitutes(reg, null), reg); assert.strictEqual(addOpenSubstitutes(reg, {}), reg); assert.strictEqual(addOpenSubstitutes('x', all), 'x');
const host = patchFontSubstitutes(reg, { 'mingliu.ttc': 1 }); assert(!addOpenSubstitutes(host, all).includes('Liberation Serif'), '使用者本機字型優先');
console.log('host_fonts OK');
