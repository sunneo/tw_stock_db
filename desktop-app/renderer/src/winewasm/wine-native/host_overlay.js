'use strict';
// 宿主檔案覆蓋層（PLAN §18.4）：把 Wine 內建 PE（system32）以「唯讀、按需讀取」提供給虛擬 FS。
// 不複製進 repo。介面（provider）：stat(rel) → {size, isDirectory}|null；read(rel, off, len) → Buffer；list(rel) → 名稱陣列|null。
//  - 開發期 provider：WSL 的 Wine 安裝樹（wine-install/lib/wine/i386-windows），以 UNC 路徑按需讀取。
//  - 上線期 provider（之後）：wspi-wasm-assets 的 wine/ 資產以 HTTP 按需讀取，依 manifest 驗證 SHA-256；介面相同，只換 provider。
// manifest：每個實際讀取過的檔案記錄大小與 SHA-256（第一次讀取時計算）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HE = require('./host_env.js');
const WSL_INSTALL_TREE = HE.nativeToHost(HE.INSTALL + '/lib/wine/i386-windows');   // Windows：WSL UNC；Linux：本機路徑
const WSL_NLS_TREE = HE.nativeToHost(HE.INSTALL + '/share/wine/nls');

class TreeProvider {
  constructor(root) { this.root = root; this.fds = new Map(); }
  _p(rel) {
    if (rel.split('/').includes('..')) throw new Error('覆蓋層：不允許的路徑 ' + rel);
    return path.join(this.root, ...rel.split('/').filter(Boolean));
  }
  stat(rel) {
    if (rel === '') return { size: 0, isDirectory: true };
    try { const st = fs.statSync(this._p(rel)); return { size: st.size, isDirectory: st.isDirectory() }; }
    catch (e) { return null; }
  }
  read(rel, off, len) {
    let fd = this.fds.get(rel);
    if (fd === undefined) { fd = fs.openSync(this._p(rel), 'r'); this.fds.set(rel, fd); }
    const buf = Buffer.alloc(len);
    const got = fs.readSync(fd, buf, 0, len, off);
    return buf.subarray(0, got);
  }
  list(rel) { try { return fs.readdirSync(this._p(rel)); } catch (e) { return null; } }
}

class Overlay {
  constructor(provider, mount) { this.provider = provider; this.mount = mount; this.manifest = {}; this.patches = new Map(); this.writable = false; this.whiteouts = new Set(); }  // writable（§2.160）：app 目錄 overlay 可寫，寫入走宿主 COW 副本（wsrv_host ovlOpen）；其餘 overlay 維持唯讀
  // 差分除錯器的修補 API：以記憶體內容覆寫某個檔案（rel 為覆蓋層內的相對路徑）。之後開檔讀到的是修補內容；不改宿主檔案。
  patch(rel, bytes) { this.patches.set(rel, Buffer.from(bytes)); delete this.manifest[rel]; return this; }
  unpatch(rel) { this.patches.delete(rel); delete this.manifest[rel]; return this; }
  stat(rel) {
    if (this.patches.has(rel)) return { size: this.patches.get(rel).length, isDirectory: false };
    return this.provider.stat(rel);
  }
  list(rel) { return this.provider.list(rel); }
  read(rel, off, len) {
    this._record(rel);
    if (this.patches.has(rel)) { const b = this.patches.get(rel); return b.subarray(off, Math.min(off + len, b.length)); }
    return this.provider.read(rel, off, len);
  }
  _record(rel) {
    if (this.noManifest || this.manifest[rel]) return;   // noManifest：網頁版（資產在下載時已驗證 SHA-256，這裡不重算）
    if (this.patches.has(rel)) {
      const b = this.patches.get(rel);
      this.manifest[rel] = { size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex'), patched: true };
      return;
    }
    const st = this.provider.stat(rel);
    if (!st || st.isDirectory) return;
    const h = crypto.createHash('sha256');
    for (let off = 0; off < st.size;) {
      const b = this.provider.read(rel, off, Math.min(1 << 20, st.size - off));
      if (!b.length) break;
      h.update(b); off += b.length;
    }
    this.manifest[rel] = { size: st.size, sha256: h.digest('hex') };
  }
  manifestJSON() {
    const files = {};
    for (const k of Object.keys(this.manifest).sort()) files[k] = this.manifest[k];
    return JSON.stringify({ mount: this.mount, provider: 'wsl-install-tree (dev)', files }, null, 1) + '\n';
  }
}

// 本專案的 system32 覆蓋層：虛擬 FS 的 C:\windows\system32 → /wineprefix/drive_c/windows/system32
function makeSystem32Overlay(root = WSL_INSTALL_TREE) {
  return new Overlay(new TreeProvider(root), '/wineprefix/drive_c/windows/system32');
}

// 本專案的 NLS 覆蓋層：unix 側 NtInitializeNlsFiles 讀取的 locale.nls（與 c_*.nls）→ /usr/share/wine/nls
function makeNlsOverlay(root = WSL_NLS_TREE) {
  return new Overlay(new TreeProvider(root), '/usr/share/wine/nls');
}

// 字型覆蓋層（HANDOFF §2.12）：freetype.c 在沒有 fontconfig 時掃 /usr/share/fonts（見 unix_probe.js 的 FT_PATCHES）。
// 來源目錄與 build_wine_assets.js 相同（WINE_FONTS_SRC 可覆寫；不進 git）。目錄不存在時 root 的 TreeProvider 讀不到東西，
// 呼叫端應只在需要文字時掛載（m0_run.js 以 WINE_FONTS=1 開啟），預設不掛，與原生回歸的字型狀態一致。
const FONT_TREE = process.env.WINE_FONTS_SRC || path.resolve(__dirname, '../../../../../ai-temp/wine-fonts-src');   // wine-native 往上 5 層 = tw_stock_db
function makeFontOverlay(root = FONT_TREE) {
  // 掛在 /usr/share/fonts 本身（覆蓋層根＝掃描目錄）：opendir 只查「掛載點本身」，掛在子目錄時父目錄會落到宿主磁碟、回 ENOENT
  // （除錯器 LIBC_TRACE=@opendir 證據：opendir("/usr/share/fonts") = 0 之前是掛在 /usr/share/fonts/wine 造成的）
  return new Overlay(new TreeProvider(root), '/usr/share/fonts');
}

module.exports = { Overlay, TreeProvider, makeSystem32Overlay, makeNlsOverlay, makeFontOverlay, WSL_INSTALL_TREE, WSL_NLS_TREE, FONT_TREE };
