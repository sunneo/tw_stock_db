// 里程碑 3 的驗證：在 linux_abi 客體裡跑 launcher（它 fork 出靜態 wineserver -f，再 fork 出 client 去 connect 它的 socket）。
// 用法：node run_wsconnect.js <快照目錄>
//   快照目錄的內容對應客體路徑：<快照>/home/user/{launcher,client,wineserver-static}、
//   <快照>/home/user/wine-install/share/wine/nls/*.nls、<快照>/home/user/wineprefix/{system.reg,user.reg,userdef.reg,...}。
//   二進位由 samples/wsconnect/build.sh（WSL）與 wineserver-static（wine-build/link-wineserver-static.sh）產生，不進 repo。
// 成功條件：client 印出 "client: connected …"，launcher 結束碼 0。
const fs = require('fs');
const path = require('path');
const LA = require('../../linux_abi.js');
const { createGuestFs } = require('../../guest_fs.js');

const snap = process.argv[2];
if (!snap || !fs.existsSync(path.join(snap, 'home', 'user', 'launcher'))) {
  console.error('usage: node run_wsconnect.js <snapshot dir containing home/user/launcher>');
  process.exit(2);
}

// 快照 → 客體檔案系統（檔案與目錄）
const files = {}, dirs = ['/tmp'];
(function walk(dir, rel) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel + '/' + ent.name, full = path.join(dir, ent.name);
    if (ent.isDirectory()) { dirs.push(r); walk(full, r); }
    else files[r] = new Uint8Array(fs.readFileSync(full));
  }
})(snap, '');
const guestFs = createGuestFs({ dirs, files });

const bin = fs.readFileSync(path.join(snap, 'home', 'user', 'launcher'));
const t0 = Date.now();
const r = LA.runElf(bin, {
  args: [], argv0: 'launcher', env: ['HOME=/home/user', 'WINEPREFIX=/home/user/wineprefix', 'WINEDEBUG=-all'],
  fs: guestFs, cwd: '/home/user', memBytes: 64 << 20, mmapCap: 16 << 20,
  maxInstructions: Number(process.env.MAX_INSTR || 6e8),
});
const out = Buffer.from(r.stdout).toString('latin1');
console.log('ms', Date.now() - t0, 'exitCode', r.exitCode, 'error', r.error);
console.log(out);
const ok = r.exitCode === 0 && /client: connected /.test(out);
console.log(ok ? 'wsconnect: PASS' : 'wsconnect: FAIL');
process.exit(ok ? 0 : 1);
