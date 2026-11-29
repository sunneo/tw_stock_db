// 跑 studio_vlm_gui.eval.js：取量測鎖、全新 user-data-dir、換埠、5 分鐘牆鐘上限、結束釋放鎖並檢查殘留行程。
// 用法：node scripts/eval/studio_vlm_gui.run.js [埠，預設 17951]
const { spawn, execSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const LOCK = 'E:/Temp/fa-measure.lock';
try { fs.mkdirSync(LOCK); } catch (e) { console.log('量測鎖被占用，不跑：' + e.message); process.exit(2); }
fs.writeFileSync(path.join(LOCK, 'owner.txt'), 'studio_vlm_gui eval ' + new Date().toISOString());
const app = path.join(__dirname, '..', '..'); const exe = path.join(app, 'node_modules', 'electron', 'dist', 'electron.exe');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-vlmgui-ud-'));
const rev = /const REV = "([^"]+)"/.exec(fs.readFileSync(path.join(app, 'main-ext.js'), 'utf8')); if (rev) fs.writeFileSync(path.join(ud, 'main-ext-rev.txt'), rev[1]);
fs.writeFileSync(path.join(ud, 'desktop-settings.json'), '{"execEnabled":true,"execConfirmRequired":false}');
const env = Object.assign({}, process.env, { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', FA_DEBUG_EVAL_FILE: path.join(__dirname, 'studio_vlm_gui.eval.js'), FA_DISABLE_MAIN_OVERLAY: '1', FA_BROWSER_CONTROL_PORT: process.argv[2] || '17951', ELECTRON_ENABLE_LOGGING: '1' });
const p = spawn(exe, [app, '--no-sandbox', '--user-data-dir=' + ud], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; const feed = (d) => { out += d; if (/\[eval-file\] (result|error)/.test(out) && !p.killed) setTimeout(() => { try { p.kill(); } catch (_) { /* */ } }, 1500); };
p.stdout.on('data', feed); p.stderr.on('data', feed);
const t = setTimeout(() => { console.log('逾時（5 分鐘）'); try { execSync('taskkill /F /T /PID ' + p.pid, { stdio: 'ignore' }); } catch (_) { /* */ } }, 300000);
p.on('exit', () => {
    clearTimeout(t);
    const m = out.split('\n').filter((l) => /\[eval-file\]/.test(l));
    console.log(m.join('\n').slice(0, 8000) || out.slice(-2500));
    try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) { /* */ }
    try { fs.rmSync(LOCK, { recursive: true, force: true }); } catch (_) { /* */ }
    console.log('鎖已釋放：' + !fs.existsSync(LOCK));
    process.exit(0);
});
