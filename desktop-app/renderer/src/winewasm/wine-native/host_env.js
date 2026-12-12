'use strict';
// 宿主環境（原生 Wine 與 mingw 工具的所在）：Windows 走 WSL（Ubuntu-22.04），Linux 直接在本機。
// 所有路徑都可用環境變數覆寫；預設值保持原本 WSL 的行為（Windows 上不改變）。
//   WINE_WORK     mingw 編 m0.exe 的工作目錄          （WSL 預設 /home/user/wine-m0）
//   WINE_INSTALL  原生 Wine 安裝樹（含 bin／lib／share） （WSL 預設 /home/user/wine-install）
//   WINE_BUILD    Wine 建置目錄（含未剝符號的 ntdll.dll）  （WSL 預設 /home/user/wine-mingw-cfg）
//   WINE_PREFIX   原生對照用的 WINEPREFIX               （WSL 預設 /home/user/.m0prefix）
//   WINE_HELLO    hello.exe 的所在目錄                  （WSL 預設 /home/user）
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const IS_WIN = process.platform === 'win32';
const DISTRO = process.env.WSL_DISTRO || 'Ubuntu-22.04';
const E = process.env;
const WORK = E.WINE_WORK || (IS_WIN ? '/home/user/wine-m0' : path.join(os.homedir(), 'wine-work', 'm0'));
const INSTALL = E.WINE_INSTALL || (IS_WIN ? '/home/user/wine-install' : path.join(os.homedir(), 'wine-work', 'wine-install'));
const BUILD = E.WINE_BUILD || (IS_WIN ? '/home/user/wine-mingw-cfg' : path.join(os.homedir(), 'wine-work', 'build32'));
const PREFIX = E.WINE_PREFIX || (IS_WIN ? '/home/user/.m0prefix' : path.join(os.homedir(), 'wine-work', 'm0prefix'));
const HELLO_DIR = E.WINE_HELLO || (IS_WIN ? '/home/user' : path.join(os.homedir(), 'wine-work'));

// 主機路徑 → bash 看到的路徑（Windows 上是 /mnt/c/...；Linux 不變）
const toShellPath = (p) => IS_WIN ? p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => '/mnt/' + d.toLowerCase()) : p;
// 在原生環境跑 bash 指令，回傳 Buffer
function sh(cmd, opts = {}) {
  const o = { stdio: 'pipe', maxBuffer: 64 << 20, ...opts };
  return IS_WIN ? execFileSync('wsl', ['-d', DISTRO, '--', 'bash', opts.login ? '-lc' : '-c', cmd], o)
                : execFileSync('bash', [opts.login ? '-lc' : '-c', cmd], o);
}
// 讀「原生側」路徑下的檔案（Windows 經 UNC，Linux 直接讀）
const nativeToHost = (p) => IS_WIN ? '\\\\wsl.localhost\\' + DISTRO + p.replace(/\//g, '\\') : p;

module.exports = { IS_WIN, WORK, INSTALL, BUILD, PREFIX, HELLO_DIR, toShellPath, sh, nativeToHost };
