// 跑 studio_guided_flow.eval.js：取量測鎖、全新 user-data-dir、換埠、5 分鐘牆鐘上限、遇 "[shot] 名稱" 截整個螢幕存成 PNG（Windows，PowerShell）、結束釋放鎖。
// 環境變數 FA_EVAL＝要跑的評估檔名（不含 .eval.js，預設 studio_guided_flow；畫圖用 studio_draw_flow）。
// 用法：node scripts/eval/studio_guided_flow.run.js [埠，預設 17952] [截圖資料夾]
// 前置：先 node scripts/embed-code-ui.js 與 node build-assistant.js（真桌面版載入的是 renderer/floating-assistant.js 建置檔）；跑完用 git checkout 還原建置產物。
const { spawn, execSync, execFileSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
// 量測鎖的位置：環境變數 FA_MEASURE_LOCK（完整路徑）優先；沒設就用系統暫存資料夾下的 fa-measure.lock（不寫死任何磁碟機，例如這台沒有 E 槽）。
const LOCK = process.env.FA_MEASURE_LOCK || path.join(os.tmpdir(), 'fa-measure.lock');
fs.mkdirSync(path.dirname(LOCK), { recursive: true });
try { fs.mkdirSync(LOCK); } catch (e) { console.log('量測鎖被占用，不跑：' + e.message); process.exit(2); }
fs.writeFileSync(path.join(LOCK, 'owner.txt'), 'studio_guided_flow eval ' + new Date().toISOString());
const OUT = process.argv[3] || path.join(os.tmpdir(), 'fa-guided-shots'); fs.mkdirSync(OUT, { recursive: true });
const app = path.join(__dirname, '..', '..'); const exe = path.join(app, 'node_modules', 'electron', 'dist', 'electron.exe');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-guided-ud-'));
const rev = /const REV = "([^"]+)"/.exec(fs.readFileSync(path.join(app, 'main-ext.js'), 'utf8')); if (rev) fs.writeFileSync(path.join(ud, 'main-ext-rev.txt'), rev[1]);
fs.writeFileSync(path.join(ud, 'desktop-settings.json'), '{"execEnabled":true,"execConfirmRequired":false}');
let evalFile = path.join(__dirname, (process.env.FA_EVAL || 'studio_guided_flow') + '.eval.js');
if (process.env.FA_BACKEND || process.env.FA_EVAL_DATA_FILE || process.env.FA_EVAL_VARS) {
    // 評估檔是在渲染行程執行的函式本體；這裡在最前面加 var 宣告：FA_EVAL_BACKEND（後端）、FA_EVAL_DATA（資料檔的 JSON）、FA_EVAL_VARS（JSON 物件，欄位各成 FA_EVAL_VAR_<名稱>）
    const tf = path.join(ud, 'eval_with_vars.js'); let pre = '';
    if (process.env.FA_BACKEND) pre += 'var FA_EVAL_BACKEND=' + JSON.stringify(process.env.FA_BACKEND) + ';\n';
    if (process.env.FA_EVAL_DATA_FILE) pre += 'var FA_EVAL_DATA=' + fs.readFileSync(process.env.FA_EVAL_DATA_FILE, 'utf8') + ';\n';
    if (process.env.FA_EVAL_VARS) { const v = JSON.parse(process.env.FA_EVAL_VARS); for (const k of Object.keys(v)) pre += 'var FA_EVAL_VAR_' + k + '=' + JSON.stringify(v[k]) + ';\n'; }
    fs.writeFileSync(tf, pre + fs.readFileSync(evalFile, 'utf8')); evalFile = tf;
}
const env = Object.assign({}, process.env, { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', FA_DEBUG_EVAL_FILE: evalFile, FA_DISABLE_MAIN_OVERLAY: '1', FA_BROWSER_CONTROL_PORT: process.argv[2] || '17952', ELECTRON_ENABLE_LOGGING: '1' });
const p = spawn(exe, [app, '--no-sandbox', '--user-data-dir=' + ud], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '', shots = 0; const seen = new Set();
const feed = (d) => {
    const s = String(d); out += s;
    for (const m of s.matchAll(/\[shot\] ([\w-]+)/g)) {
        if (seen.has(m[1])) continue; seen.add(m[1]);
        const file = path.join(OUT, m[1] + '.png').replace(/\\/g, '/');
        try { execFileSync('powershell', ['-NoProfile', '-File', path.join(__dirname, 'window_shot.ps1'), '-ProcId', String(p.pid), '-Out', file], { stdio: 'ignore' }); shots++; } catch (e) { console.log('截圖失敗 ' + m[1] + ': ' + e.message); }
    }
    if (/\[eval-file\] (result|error)/.test(out) && !p.killed) setTimeout(() => { try { p.kill(); } catch (_) { /* */ } }, 1500);
};
p.stdout.on('data', feed); p.stderr.on('data', feed);
const t = setTimeout(() => { console.log('逾時（5 分鐘）'); try { execSync('taskkill /F /T /PID ' + p.pid, { stdio: 'ignore' }); } catch (_) { /* */ } }, (parseInt(process.env.FA_CAP_S, 10) || 300) * 1000);
p.on('exit', () => {
    clearTimeout(t);
    const m = out.split('\n').filter((l) => /\[eval-file\]/.test(l));
    console.log('截圖 ' + shots + ' 張 → ' + OUT);
    console.log(m.join('\n').slice(0, 12000) || out.slice(-2500));
    try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) { /* */ }
    try { fs.rmSync(LOCK, { recursive: true, force: true }); } catch (_) { /* */ }
    console.log('鎖已釋放：' + !fs.existsSync(LOCK));
    process.exit(0);
});
