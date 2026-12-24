#!/usr/bin/env node
'use strict';
// 成對範例對照表：同一組運算的 LLVM IR（編成 wasm，node 執行）與 Wine 執行檔（翻譯器開，離線取樣器）各跑一次。
//   node desktop-app/renderer/src/winewasm/wine-native/tools/pair_bench.js [名稱...] [--frames=N] [--llvm-only] [--opencl] [--json=檔]
// Wine 端需要：WINE_ELECTRON（electron 執行檔）、WINE_WORKER（build_web_runtime.js 建出的 worker）、WINE_ASSETS；
// 預設值是版本庫根目錄下 .wine-work/ 的慣用位置。Wine 端取模擬鎖 .wine-work/SIM.lock（同時只能跑一個模擬）。
// 倍數＝Wine 每格毫秒 ÷ LLVM IR 每格毫秒。兩邊校驗值不同就不算倍數。
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const TOOLS = __dirname, SRC = path.resolve(TOOLS, '../../..'), ROOT = path.resolve(SRC, '../../..');
const EX = path.join(SRC, 'examples');

// 一筆＝一對。args 是兩邊共用的參數；exe／ll 相對於 examples/
const PAIRS = [
    { name: 'cube', cpu: 1000, exe: 'wine/3d/cube_3d.exe', ll: 'llc/gpgpu/cube_cl.ll', args: [] },
    { name: 'cube_notext', cpu: 1000, exe: 'wine/3d/cube_3d.exe', ll: 'llc/gpgpu/cube_cl.ll', args: ['notext'] },
    // 客體逐像素光柵（轉接層的通用路徑）：翻譯碼密集運算的測試對象；LLVM IR 端同樣是逐像素光柵
    { name: 'cube_raw', cpu: 1000, exe: 'wine/3d/cube_3d.exe', ll: 'llc/gpgpu/cube_cl.ll', args: ['notext'], exeArgs: ['raw'], frames: 14 },
    { name: 'particles', cpu: 200, exe: 'wine/patterns/particles.exe', ll: 'llc/patterns/particles.ll', args: [] },
    { name: 'scene', cpu: 500, exe: 'wine/patterns/scene3d_overlay2d.exe', ll: 'llc/patterns/scene3d_overlay2d.ll', args: [] },
    { name: 'scene_noread', cpu: 500, exe: 'wine/patterns/scene3d_overlay2d.exe', ll: 'llc/patterns/scene3d_overlay2d.ll', args: ['noread'] },
    // glide3x 的宿主端要 WebGL2：Wine 端用 gfx-idiom/gl-run（electron 渲染頁）跑，繪圖走顯示卡
    { name: 'glide_like', cpu: 200, exe: 'wine/patterns/glide_like.exe', ll: 'llc/patterns/glide_like.ll', args: [], gl: true },
    { name: 'd3d_like', cpu: 50, exe: 'wine/patterns/d3d_like.exe', ll: 'llc/patterns/d3d_like.ll', args: [] },
];

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const names = argv.filter((x) => !x.startsWith('--'));
const frames = +opt('frames', 40), llvmOnly = argv.includes('--llvm-only'), withCl = argv.includes('--opencl');

function parsePerf(text) {
    const perf = /^.*PERF \S+ (.*)$/m.exec(text), res = /RESULT \S+ pass=(\d+) fail=(\d+) checksum=([0-9a-f]+)/.exec(text);
    if (!perf || !res) return null;
    const o = {}; for (const m of perf[1].matchAll(/(\w+)=([\w.]+)/g)) o[m[1]] = m[2];
    return { ms: +o.ms_per_frame, cpu: +o.cpu_ms_per_frame, raster: o.raster, backend: o.backend, checksum: res[3], fail: +res[2] };
}

async function runLlvm(file, args, mem2reg) {
    const U = path.join(SRC, 'uml');
    const L = require(path.join(U, 'llvm_core.js')), H = require(path.join(U, 'llvm_host.js'));
    const mem = new Map(), fsx = { read: (p) => mem.get(p) || null, write: (p, b) => mem.set(p, new Uint8Array(b)), exists: (p) => mem.has(p), remove: (p) => mem.delete(p) };
    const host = H.create({ gui: async () => null, fs: fsx }); host.install(L);
    const ir = fs.readFileSync(file, 'utf8'), r = L.compileIr(ir, { mem2reg });
    if (!r.wasm) throw new Error(r.stage + ' ' + JSON.stringify(r.errors).slice(0, 400));
    const dec = {}; for (const d of L.parse(ir).mod.declares) dec[d.name] = d;
    const o = await L.runHost(r.wasm, { args: [path.basename(file), ...args] }, host.impls, undefined, dec);
    if (o.trap) throw new Error(String(o.trap));
    return parsePerf(o.stdout || '');
}

function env(k, d) { return path.resolve(process.env[k] || path.join(ROOT, d)); }
let locked = false;
const LOCK = path.join(ROOT, '.wine-work', 'SIM.lock');
function unlock() { if (locked) { try { fs.rmdirSync(LOCK); } catch (e) { /* 已不在 */ } locked = false; } }
async function lock() {
    fs.mkdirSync(path.dirname(LOCK), { recursive: true });
    for (;;) { try { fs.mkdirSync(LOCK); locked = true; return; } catch (e) { if (e.code !== 'EEXIST') throw e; } await new Promise((r) => setTimeout(r, 5000)); }
}
process.on('exit', unlock);
process.on('SIGINT', () => process.exit(130));

function runWine(exe, args, gl) {
    const electron = env('WINE_ELECTRON', 'desktop-app/node_modules/electron/dist/electron.exe');
    const worker = env('WINE_WORKER', '.wine-work/wine_worker_tier2.js'), assets = env('WINE_ASSETS', '.wine-work/assets');
    for (const p of [electron, worker, assets]) if (!fs.existsSync(p)) throw new Error('找不到 ' + p + '（見檔頭的環境變數）');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-'));
    const app = path.join(dir, 'app'); fs.mkdirSync(app);
    fs.copyFileSync(exe, path.join(app, path.basename(exe)));
    const out = path.join(dir, 'result.json');
    const e = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', SAMPLER_APP_DIR: app, SAMPLER_SCREEN: '1024x768', SAMPLER_SCRIPT: '[]', SAMPLER_INPUT_SCRIPT: '[]', SAMPLER_JIT: process.env.SAMPLER_JIT || '1', SAMPLER_ARGS: JSON.stringify(args), SAMPLER_EXIT_ON_END: '1', SAMPLER_STDOUT_MAX: '200000', WINEDEBUG: '-all' });
    const glLog = path.join(dir, 'gl.log');
    if (gl) { delete e.ELECTRON_RUN_AS_NODE; e.FA_GL_LOG = glLog; }
    const head = gl ? [path.join(SRC, 'winewasm', 'gfx-idiom', 'gl-run')] : ['--max-old-space-size=4096', path.join(TOOLS, 'x86_sampler.js')];
    const r = cp.spawnSync(electron, [...head, worker, assets, path.join(app, path.basename(exe)), '90', out], { env: e, encoding: 'utf8', timeout: 240000, maxBuffer: 64 << 20 });
    let text = (r.stdout || '') + (r.stderr || '');
    if (gl) { try { text += fs.readFileSync(glLog, 'utf8'); } catch (err) { /* 沒產生紀錄 */ } }
    try { text += fs.readFileSync(out, 'utf8').replace(/\\n/g, '\n'); } catch (err) { /* 沒產生結果檔 */ }
    fs.rmSync(dir, { recursive: true, force: true });
    return parsePerf(text);
}

// 整機處理器占用（%），只在 Windows 取得；取不到回 null
function cpuLoad() {
    const r = cp.spawnSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor).LoadPercentage'], { encoding: 'utf8' });
    const n = parseInt(r.stdout, 10); return Number.isNaN(n) ? null : n;
}

(async () => {
    const t0 = Date.now(), rows = [];
    const pick = PAIRS.filter((p) => !names.length || names.includes(p.name));
    for (const p of pick) {
        const n = String(p.frames && !argv.some((x) => x.startsWith('--frames=')) ? p.frames : frames);
        const base = [n, ...p.args, 'cpu=' + p.cpu];   // 回合數要夠大：計時解析度 1 毫秒，兩端都另跑同樣回合數暖身
        const row = { name: p.name, frames: +n };
        row.llvm = await runLlvm(path.join(EX, p.ll), [...base, 'wasm']);
        row.llvmOld = await runLlvm(path.join(EX, p.ll), [...base, 'wasm'], false);   // 區域變數不提升（舊編法），兩邊並列
        if (withCl) row.opencl = await runLlvm(path.join(EX, p.ll), base);
        if (!llvmOnly) {
            await lock();
            row.load = [cpuLoad()];
            const s = Date.now();
            try { row.wine = runWine(path.join(EX, p.exe), [...base, ...(p.exeArgs || [])], p.gl); } finally { unlock(); }
            row.wineRunSec = (Date.now() - s) / 1000; row.load.push(cpuLoad());
        }
        rows.push(row);
    }
    const f = (x, d) => (x === undefined || x === null || Number.isNaN(x) ? '未量' : x.toFixed(d));
    console.log('| 範例 | 格數 | LLVM IR 未提升 毫秒/格 | LLVM IR 毫秒/格 | Wine 毫秒/格 | 倍數 | LLVM IR 只算頂點 | Wine 只算頂點 | 倍數 | 校驗 |');
    console.log('|---|---|---|---|---|---|---|---|---|---|');
    for (const r of rows) {
        const a = r.llvm, b = r.wine, same = a && b && a.checksum === b.checksum && !a.fail && !b.fail;
        console.log('| ' + [r.name, r.frames, f(r.llvmOld && r.llvmOld.ms, 3), f(a && a.ms, 3), f(b && b.ms, 3), same && a.ms > 0 ? f(b.ms / a.ms, 1) : '未量', f(a && a.cpu, 4), f(b && b.cpu, 4), same && a.cpu > 0 && b.cpu > 0 ? f(b.cpu / a.cpu, 1) : '未量', b ? (same ? '一致 ' + a.checksum : '不一致 ' + (a && a.checksum) + '／' + b.checksum) : (a ? a.checksum : '失敗')].join(' | ') + ' |');
        if (r.opencl) console.log('  （' + r.name + ' OpenCL 路：' + f(r.opencl.ms, 3) + ' 毫秒/格，backend=' + r.opencl.backend + '，raster=' + r.opencl.raster + '）');
    }
    const loads = rows.filter((r) => r.load).map((r) => r.name + ' ' + r.load.join('→') + '%');
    if (loads.length) console.log('Wine 端前後的整機處理器占用：' + loads.join('；'));
    console.log('機器：' + os.cpus()[0].model.trim() + '；翻譯器 ' + (process.env.SAMPLER_JIT === '0' ? '關' : '開') + '；總時間 ' + ((Date.now() - t0) / 1000).toFixed(0) + ' 秒');
    const j = opt('json', ''); if (j) fs.writeFileSync(j, JSON.stringify(rows, null, 1));
})().catch((e) => { console.error(e.stack || String(e)); process.exit(1); });
