// Wine 探針（正式版，取代 scratchpad 裡各自漂移的 wine_probe*.js）。
// 在 linux_abi 上跑自編的 wine（wine hello.exe），客體檔案系統用 guest_fs.js 的 createGuestFs（記憶體內，支援 mkdir／chmod／stat 模式）。
//
// 用法：
//   node samples/wine/probe.js --root <rootfs 目錄> [--lib <winewasm 目錄>] [--jit 0|1] [--max N]
//                              [--debug 'err+all,+loaddll'] [--args 'hello.exe'] [--tail N]
//   --root  由 wine-build/make-probe-rootfs.sh 組出的客體根目錄（見該腳本；內容不進 repo）
//   --lib   linux_abi.js／guest_fs.js 所在的 winewasm 目錄（預設：本檔案的上兩層；二分時指向別的 commit）
//
// 根目錄的 manifest：
//   .guestmodes.json  { "/tmp/.wine-0": 448, ... }   目錄權限（主機檔案系統無法保存 0700 之類的模式）
//   .guestlinks.json  { "/home/user/wineprefix/dosdevices/c:": "../drive_c", ... }   符號連結
// 這兩個檔不會被載入成客體檔案。
//
// 輸出一行 JSON 摘要：reached＝true 表示走到 ntdll c0000017（或更遠：wineboot 等），二分的判準。
'use strict';
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const o = { root: null, lib: path.resolve(__dirname, '..', '..'), jit: true, max: 2e9, debug: '-all', args: ['hello.exe'], tail: 0, stderrFile: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') o.root = argv[++i];
    else if (a === '--lib') o.lib = path.resolve(argv[++i]);
    else if (a === '--jit') o.jit = argv[++i] === '1';
    else if (a === '--max') o.max = Number(argv[++i]);
    else if (a === '--chunk') o.chunk = Number(argv[++i]);
    else if (a === '--debug') o.debug = argv[++i];
    else if (a === '--args') o.args = argv[++i].split(' ').filter(Boolean);
    else if (a === '--tail') o.tail = Number(argv[++i]);
    else if (a === '--stderr') o.stderrFile = argv[++i];   // 完整 stderr 寫到此檔
    else throw new Error('未知參數：' + a);
  }
  if (!o.root) throw new Error('需要 --root <rootfs 目錄>');
  return o;
}

// 把主機的 rootfs 目錄載入成 createGuestFs（路徑：主機的 <root>/x → 客體的 /x）。
function loadGuestFs(createGuestFs, root) {
  const dirs = [], files = {};
  const modesFile = path.join(root, '.guestmodes.json'), linksFile = path.join(root, '.guestlinks.json');
  const modes = fs.existsSync(modesFile) ? JSON.parse(fs.readFileSync(modesFile, 'utf8')) : {};
  const links = fs.existsSync(linksFile) ? JSON.parse(fs.readFileSync(linksFile, 'utf8')) : {};
  const walk = (hdir, gdir) => {
    for (const ent of fs.readdirSync(hdir, { withFileTypes: true })) {
      if (ent.name === '.guestmodes.json' || ent.name === '.guestlinks.json') continue;
      const hp = path.join(hdir, ent.name), gp = gdir === '/' ? '/' + ent.name : gdir + '/' + ent.name;
      if (ent.isDirectory()) { dirs.push(gp); walk(hp, gp); }
      else if (ent.isFile()) files[gp] = new Uint8Array(fs.readFileSync(hp));
    }
  };
  walk(root, '/');
  const fsObj = createGuestFs({ files, dirs });
  for (const [p, m] of Object.entries(modes)) fsObj.chmod(p, m);
  const origStat = fsObj.stat.bind(fsObj);
  fsObj.readlink = (p) => (Object.prototype.hasOwnProperty.call(links, p) ? links[p] : null);
  fsObj.isDir = (p) => { const st = origStat(p); return typeof st === 'object' && (st.mode & 0o170000) === 0o040000; };
  // dosdevices 符號連結：列目錄時要看得到（wine 掃描 dosdevices）
  const origList = fsObj.list.bind(fsObj);
  fsObj.list = (p) => {
    const names = origList(p);
    if (!Array.isArray(names)) return names;
    const pre = p.endsWith('/') ? p : p + '/';
    for (const k of Object.keys(links)) if (k.startsWith(pre) && !k.slice(pre.length).includes('/') && !names.includes(k.slice(pre.length))) names.push(k.slice(pre.length));
    return names.sort();
  };
  const origExists = fsObj.exists.bind(fsObj);
  fsObj.exists = (p) => origExists(p) || Object.prototype.hasOwnProperty.call(links, p);
  return fsObj;
}

function runProbe(o) {
  const { runElf } = require(path.join(o.lib, 'linux_abi.js'));
  const { createGuestFs } = require(path.join(o.lib, 'guest_fs.js'));
  const fsys = loadGuestFs(createGuestFs, o.root);
  const elf = new Uint8Array(fs.readFileSync(path.join(o.root, 'home/user/wine-install/bin/wine')));
  const env = ['WINEPREFIX=/home/user/wineprefix', 'WINEDEBUG=' + o.debug, 'WINESERVER=/home/user/wineserver-static',
    'HOME=/home/user', 'USER=user', 'PATH=/usr/bin:/bin'];
  const stderr = [];
  const t0 = Date.now();
  const r = runElf(elf, {
    args: o.args, stdin: new Uint8Array(0), jit: o.jit, threshold: 2, maxInstructions: o.max, chunk: o.chunk || undefined,
    argv0: '/home/user/wine-install/bin/wine', fs: fsys, cwd: '/home/user', env,
    onStdout: () => {}, onStderr: (b) => stderr.push(Buffer.from(b).toString('latin1')),
  });
  const err = stderr.join('') || Buffer.from(r.stderr || []).toString('latin1');
  const markers = { c0000017: /c0000017/.test(err), wineboot: /wineboot/.test(err), startExe: /start\.exe/.test(err) };
  const reached = markers.c0000017 || markers.wineboot || markers.startExe;
  if (o.stderrFile) fs.writeFileSync(o.stderrFile, err);
  // jit：本次執行是否開啟 JIT（fork／exec 行程沿用同一組選項）；stats：JIT 統計（interp 直譯步數、jitCalls、compiled 區塊數、escape 逃脫次數、flushes、failed）；eip：錯誤時的停止位址
  const eipMatch = /eip (0x[0-9a-f]+)/.exec(r.error || '');
  // JIT 報告（逃脫前 5 名、編譯失敗）：只讀，由 x86_jit.report 產生
  const jrep = r.jitCpu ? require(path.join(o.lib, 'x86_jit.js')).report(r.jitCpu) : { escapes: [], failed: [] };
  const st = r.stats || {};
  const secs = Math.max((Date.now() - t0) / 1000, 1e-3);
  const jitTop5 = jrep.escapes.slice(0, 5).map((e) => ({ hex: e.hex, hits: e.hits, desc: e.desc, reason: e.reason }));
  const summary = { reached, jit: o.jit, error: r.error || null, exitCode: r.exitCode, ms: Date.now() - t0, markers, stats: st, eip: eipMatch ? eipMatch[1] : null, escTop5: jitTop5, failedCompiles: jrep.failed.length, interpPerSec: Math.round((st.interp || 0) / secs), stderrTail: err.slice(-600) };
  // 固定格式的統計行：interp 步數、JIT 呼叫、區塊數、逃脫次數（總計）、編譯失敗數、每秒 interp 步數（下界；JIT 內指令數未計）
  // 符號化：eip → (檔案路徑, 檔案內偏移)；映射（fileMaps）優先，其次模組表。nm -n 經由 WSL 取得符號（每檔快取）。
  const hostToWsl = (p) => p.replace(/^([A-Za-z]):/, (m, d) => "/mnt/" + d.toLowerCase()).replace(/\\/g, "/");
  const symCache = new Map();
  const loadSyms = (hostPath) => {
    if (symCache.has(hostPath)) return symCache.get(hostPath);
    const res = require("child_process").spawnSync("wsl", ["-d", "Ubuntu-22.04", "--", "nm", "-n", hostToWsl(hostPath)], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    const syms = [];
    for (const line of String(res.stdout || "").split("\n")) { const m = /^([0-9a-f]+) [TtWwVv] (\S+)/.exec(line); if (m) syms.push([parseInt(m[1], 16), m[2]]); }
    symCache.set(hostPath, syms);
    return syms;
  };
  const nearestSym = (syms, off) => { let lo = 0, hi = syms.length - 1, best = null; while (lo <= hi) { const mid = (lo + hi) >> 1; if (syms[mid][0] <= off) { best = syms[mid]; lo = mid + 1; } else hi = mid - 1; } return best; };
  const resolveEip = (p, eip) => {
    for (let i = p.fileMaps.length - 1; i >= 0; i--) { const m = p.fileMaps[i]; if (eip >= m.lo && eip < m.hi) return { path: m.path, off: eip - m.lo + m.off }; }
    for (const md of (p.modules || [])) if (eip >= md.lo && eip < md.hi) return { path: md.name.indexOf("interp:") === 0 ? md.name.slice(7) : "/home/user/wine-install/bin/wine", off: eip - md.base };
    return null;
  };
  const symbolOf = (p, eipHex) => {
    const rs = resolveEip(p, parseInt(eipHex, 16));
    if (!rs) return "?";
    const hostPath = path.join(o.root, rs.path);
    const sym = nearestSym(loadSyms(hostPath), rs.off);
    return rs.path.split("/").pop() + ":" + (sym ? sym[1] + "+0x" + (rs.off - sym[0]).toString(16) : "0x" + rs.off.toString(16));
  };
  // 每個行程的摘要（pid、名稱、步數、JIT 呼叫、逃脫、編譯失敗、eip、eip 取樣前 10 名）：所有行程都列出
  const xj = require(path.join(o.lib, "x86_jit.js"));
  for (const p of (r.procs || [])) {
    const st2 = (p.cpu && p.cpu.stats) || {};
    const jr = p.cpu ? xj.report(p.cpu) : { escapes: [], failed: [] };
    const top = p.eipHist.slice().sort((x, y) => y[1] - x[1]).slice(0, 10).map((e) => [e[0], e[1], symbolOf(p, e[0])]);
    console.log("PIDSUM " + JSON.stringify({ pid: p.pid, name: p.name, zombie: p.zombie, eip: p.eip, steps: st2.interp || 0, jitCalls: st2.jitCalls || 0, compiled: st2.compiled || 0, escapes: jr.totalEscHits || 0, failed: (jr.failed || []).length, eipTop: top, samples: p.eipHist.reduce((t, e) => t + e[1], 0), modules: (p.modules || []).map((m) => [m.name || m.path, m.base, m.end]), fileMaps: (p.fileMaps || []).map((m) => [m.path, m.lo, m.hi, m.off]) }));
  }
  console.log('JITSTAT jit=' + o.jit + ' interp=' + (st.interp || 0) + ' jitCalls=' + (st.jitCalls || 0) + ' compiled=' + (st.compiled || 0) + ' escapes=' + (st.escape || 0) + ' failedCompiles=' + jrep.failed.length + ' interpPerSec=' + summary.interpPerSec + ' secs=' + secs.toFixed(1));
  console.log(JSON.stringify(summary));
  if (o.tail > 0) {
    const lines = Array.isArray(r.log) ? r.log.map((e) => JSON.stringify(e)) : [];
    console.log(lines.slice(-o.tail).join('\n'));
  }
  return summary;
}

if (require.main === module) {
  runProbe(parseArgs(process.argv.slice(2)));
}
module.exports = { runProbe, loadGuestFs, parseArgs };
