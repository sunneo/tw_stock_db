#!/usr/bin/env node
// 從 WebServices（redmine_ai_chat／redmine_sharepoint_editors）把「程式語意」與「提案修改」的共用模組複製過來（只把人名與公司字樣換掉）。
// 這些檔案的唯一來源在 WebServices；這裡不要直接改，要改就改那邊再重跑。
//   node scripts/sync-code-meaning.js [WebServices 路徑]          複製並更新 manifest.json
//   node scripts/sync-code-meaning.js --check                     只核對：檔案內容與 manifest 一致（沒有人在這裡直接改過）
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), W = require('./docs-editors-clean.js'), cp = require('child_process');
const root = path.join(__dirname, '..'), OUT = path.join(root, 'renderer', 'src', 'codemeaning', 'vendor'), MAN = path.join(OUT, 'manifest.json');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
if (process.argv.includes('--check')) {
    const m = JSON.parse(fs.readFileSync(MAN, 'utf8')); const bad = [];
    for (const [f, h] of Object.entries(m.files)) { const p = path.join(OUT, f); if (!fs.existsSync(p)) bad.push(f + '：不見了'); else if (sha(fs.readFileSync(p)) !== h) bad.push(f + '：內容被改過'); }
    if (bad.length) { console.error('與來源不一致：\n' + bad.join('\n')); process.exit(1); }
    console.log('codemeaning/vendor 與 manifest 一致（' + Object.keys(m.files).length + ' 個檔案，來源 ' + m.commit + '）'); process.exit(0);
}
const ws = path.resolve(process.argv[2] || path.join(root, '..', '..', 'WebServices')), plug = path.join(ws, 'redmine', 'plugins');
const CM = path.join(plug, 'redmine_ai_chat', 'assets', 'code_meaning'), ED = path.join(plug, 'redmine_sharepoint_editors', 'assets', 'javascripts');
if (!fs.existsSync(CM)) { console.error('找不到 ' + CM); process.exit(2); }
if (!W.hasWords()) { console.error('沒有 scripts/docs-editors-clean.private.json，不能複製（複製過來的檔案會公開）'); process.exit(2); }
const list = [];
for (const d of ['ir', 'javascripts']) for (const f of fs.readdirSync(path.join(CM, d)).sort()) if (/\.js$/.test(f)) list.push([path.join(CM, d, f), d + '/' + f]);
// 提案修改：變更引擎、專案格式與編譯訊息、離線修 bug（小改動、程式範本、風格）。spe_code_patch／spe_syntax_fix／spe_grammar 是從本專案移過去的，這裡用本專案自己的那份。
for (const f of ['spe_ai_change.js', 'spe_ide_build.js', 'spe_ai_fix.js', 'spe_ai_mutate.js', 'spe_style.js']) list.push([path.join(ED, f), 'change/' + f]);
fs.rmSync(OUT, { recursive: true, force: true }); const files = {};
for (const [from, to] of list) { const t = Buffer.from(W.words(fs.readFileSync(from, 'utf8'))); fs.mkdirSync(path.dirname(path.join(OUT, to)), { recursive: true }); fs.writeFileSync(path.join(OUT, to), t); files[to] = sha(t); }
let commit = ''; try { commit = cp.execFileSync('git', ['-C', ws, 'log', '-1', '--format=%h', '--', 'redmine/plugins/redmine_ai_chat/assets/code_meaning', 'redmine/plugins/redmine_sharepoint_editors/assets/javascripts'], { windowsHide: true, encoding: 'utf8' }).trim(); } catch (_) { /* 沒有 git */ }
fs.writeFileSync(MAN, JSON.stringify({ source: 'WebServices: redmine_ai_chat/assets/code_meaning, redmine_sharepoint_editors/assets/javascripts', commit, files }, null, 1) + '\n');
console.log('已複製 ' + list.length + ' 個檔案（' + commit + '）');
