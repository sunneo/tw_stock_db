#!/usr/bin/env node
// 把側寫測資（工作室 tests/fixtures/profile）打包成評估用的 JSON（每個檔案的 base64），給 FA_EVAL_DATA_FILE 用。
// 用法：node scripts/eval/profile_fixture_data.js <輸出 JSON 路徑> [工作室資料夾，預設 renderer/src/studio-lib]
const fs = require('fs'), path = require('path');
const out = process.argv[2];
if (!out) { console.error('用法：node scripts/eval/profile_fixture_data.js <輸出 JSON>'); process.exit(2); }
const studio = process.argv[3] || path.join(__dirname, '..', '..', 'renderer', 'src', 'studio-lib');
const root = path.join(studio, 'tests', 'fixtures', 'profile');
const items = [];
(function walk(d, rel) {
    for (const n of fs.readdirSync(d).sort()) {
        const p = path.join(d, n), r = rel ? rel + '/' + n : n;
        if (fs.statSync(p).isDirectory()) walk(p, r);
        else if (n !== 'make_fixtures.js') items.push({ name: r, b64: fs.readFileSync(p).toString('base64') });
    }
})(root, '');
fs.writeFileSync(out, '[' + items.map((x) => JSON.stringify(x)).join(',') + ']');
console.log(items.length + ' 個檔案 → ' + out);
