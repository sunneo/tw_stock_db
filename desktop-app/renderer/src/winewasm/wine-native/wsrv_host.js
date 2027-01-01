// M1 B3／B4：宿主層（JS）——伺服端（wsrv.wasm）與 Unix 側（unix_min.wasm）共用的 libc 墊片與 fd 表。
// 兩個模組同在宿主程序內：伺服端有自己的線性記憶體；Unix 側與客體共用記憶體（--import-memory）。
// - Wsrv：一個模組的上下文（記憶體、堆積、fd 表、虛擬 cwd、傳輸掛鉤）。
// - LIBC(w)：以上下文 w 實作的 libc 墊片（語意對照 glibc i386／wasm32）。未列出的匯入由呼叫端以具名存根處理，不靜默。
// - fd 表 w.fds：t 為 capture | host | dir | pipe_r | pipe_w | req | sock | srv；模組只持有代號。
// - 路徑：Unix 絕對路徑對映到 HOST_ROOT（宿主暫存目錄）之下；相對路徑以虛擬 cwd 解析；不改宿主行程的 cwd。
// - stat：Windows 無 uid 與 Unix 權限位，一律報告擁有者為目前使用者、模式為 owner-only（見 PLAN §18）。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const CURRENT_THREAD = 127648;   // wsrv.wasm 裡 current 全域的位址（unix_host.js、m0_run.js 也用它切換執行緒）
const WASM = process.env.WSRV_WASM || path.join(os.tmpdir(), 'wsrv.wasm');
const HOST_ROOT = process.env.WSRV_ROOT || os.tmpdir();
const UID = 1000;
// 宿主 fd → 目前檔案位置（write／read／lseek 共用）。放在模組層：同一宿主程序的 fd 號碼全域唯一，dup 出來的 fd 共用同一個位置（與 POSIX 相同）。沒有記錄的 fd 維持舊行為（用宿主 fd 的目前位置）。
const hpos = new Map();

const ENOENT = 2, EBADF = 9, EAGAIN = 11, ENOMEM = 12, EACCES = 13, EFAULT = 14, EEXIST = 17, EINVAL = 22, ESPIPE = 29, ENOSYS = 38, EXDEV = 18, ENOTDIR = 20, ENOTEMPTY = 39, ENOTCONN = 107;

// 輸入注入：send_hardware_message 請求（server_protocol.h，請求碼 120）。佈局（64 bytes）：request_header 0..12、win@12、
// hw_input union@16（40 bytes；mouse：type@16 x@20 y@24 data@28 flags@32 time@36 info@40；kbd：type@16 vkey@20(u16) scan@22(u16) flags@24）、flags@56。
// 滑鼠 type＝0、鍵盤 type＝1（winuser.h）；MOUSEEVENTF：MOVE 0x1、LEFTDOWN 0x2、LEFTUP 0x4、RIGHTDOWN 0x8、RIGHTUP 0x10、ABSOLUTE 0x8000。
const SEND_HARDWARE_MESSAGE_REQ = 120;
// 投遞訊息（rootless 的外層 X → WM_SYSCOMMAND SC_CLOSE）：send_message 請求（REQ_send_message＝118），type＝MSG_POSTED（6）。
// 布局（56 bytes）：request_header 0..12、id(thread)@12、type@16、flags@20、win@24、msg@28、wparam(8)@32、lparam(8)@40、timeout(8)@48。
const SEND_MESSAGE_REQ = 118, MSG_POSTED = 6;
function postMessageRequest(ev, tid) {
  const b = new Uint8Array(64); const dv = new DataView(b.buffer);
  dv.setUint32(12, tid >>> 0, true);
  dv.setInt32(16, MSG_POSTED, true);
  dv.setUint32(24, ev.win >>> 0, true);
  dv.setUint32(28, ev.msg >>> 0, true);
  dv.setBigUint64(32, BigInt(ev.wparam || 0), true);
  dv.setBigUint64(40, BigInt(ev.lparam || 0), true);
  return b;
}
// 虛擬鍵碼 → 掃描碼（US 鍵盤第一組）；+0x100＝延伸鍵（方向鍵、Insert 一組、右側 Ctrl／Alt、小鍵盤除號）
const VK_SCAN = (() => {
  const t = {};
  const row = (chars, first) => { for (let i = 0; i < chars.length; i++) t[chars.charCodeAt(i)] = first + i; };
  row('1234567890', 0x02); row('QWERTYUIOP', 0x10); row('ASDFGHJKL', 0x1e); row('ZXCVBNM', 0x2c);
  Object.assign(t, { 8: 0x0e, 9: 0x0f, 13: 0x1c, 16: 0x2a, 17: 0x1d, 18: 0x38, 20: 0x3a, 27: 0x01, 32: 0x39,
    33: 0x149, 34: 0x151, 35: 0x14f, 36: 0x147, 37: 0x14b, 38: 0x148, 39: 0x14d, 40: 0x150, 45: 0x152, 46: 0x153,
    106: 0x37, 107: 0x4e, 109: 0x4a, 110: 0x53, 111: 0x135, 144: 0x45, 145: 0x46, 160: 0x2a, 161: 0x36, 162: 0x1d, 163: 0x11d, 164: 0x38, 165: 0x138,
    186: 0x27, 187: 0x0d, 188: 0x33, 189: 0x0c, 190: 0x34, 191: 0x35, 192: 0x29, 219: 0x1a, 220: 0x2b, 221: 0x1b, 222: 0x28 });
  [0x52, 0x4f, 0x50, 0x51, 0x4b, 0x4c, 0x4d, 0x47, 0x48, 0x49].forEach((sc, i) => { t[96 + i] = sc; });   // 小鍵盤 0–9
  for (let i = 0; i < 10; i++) t[112 + i] = 0x3b + i;   // F1–F10
  t[122] = 0x57; t[123] = 0x58;
  return t;
})();
function hwInputRequest(ev) {
  const b = new Uint8Array(64); const dv = new DataView(b.buffer);
  if (ev.win) dv.setUint32(12, ev.win >>> 0, true);   // 目標視窗（user handle）；沒指定＝伺服端依游標或前景視窗決定
  if (ev.t === 'wheel') { dv.setInt32(16, 0, true); dv.setInt32(28, ev.delta | 0, true); dv.setUint32(32, 0x800, true); }   // MOUSEEVENTF_WHEEL；data＝delta（WHEEL_DELTA＝120），伺服端 wparam＝data<<16（queue.c queue_mouse_message）
  else if (ev.t === 'move') { dv.setInt32(16, 0, true); dv.setInt32(20, ev.x | 0, true); dv.setInt32(24, ev.y | 0, true); dv.setUint32(32, 0x1 | 0x8000, true); }
  else if (ev.t === 'ldown' || ev.t === 'lup' || ev.t === 'rdown' || ev.t === 'rup') {
    const f = { ldown: 0x2, lup: 0x4, rdown: 0x8, rup: 0x10 }[ev.t];
    dv.setInt32(16, 0, true); dv.setUint32(32, f, true);   // x／y 不設：伺服端以目前游標位置為準（queue_mouse_message）
  } else if (ev.t === 'char') { dv.setInt32(16, 1, true); dv.setUint16(22, ev.ch & 0xffff, true); dv.setUint32(24, ev.up ? 0x6 : 0x4, true); }   // KEYEVENTF_UNICODE：scan＝UTF-16 碼
  else if (ev.t === 'key') {   // 掃描碼一定要帶：Quake 系引擎（含 Half-Life）用 lParam 的掃描碼認按鍵，0＝方向鍵沒反應
    const vk = ev.vk & 0xffff, sc = VK_SCAN[vk] || 0;
    dv.setInt32(16, 1, true); dv.setUint16(20, vk, true); dv.setUint16(22, sc & 0xff, true);
    dv.setUint32(24, (ev.up ? 0x2 : 0) | (sc & 0x100 ? 0x1 : 0), true);   // 0x1＝KEYEVENTF_EXTENDEDKEY
  }
  else throw new Error('未知的輸入事件：' + JSON.stringify(ev));
  return b;
}
const O = { WRONLY: 1, RDWR: 2, CREAT: 0o100, EXCL: 0o200, TRUNC: 0o1000, APPEND: 0o2000 };
const ENV = { HOME: '/home/user', USER: 'user', PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };   // 與原生 WSL（Ubuntu-22.04 登入 shell）相同

class Wsrv {
  constructor() {
    this.exp = null;
    this.mem = null;
    this.heapTop = 0;
    this.blocks = new Map();     // 指標 → 配置大小（供 realloc）
    this.freeList = new Map();   // need 大小 → 已釋放區塊 hdr 陣列（exact-size 重用；Diablo 每幀配 bitmap，free 若 no-op 會漏到 heapLimit，HANDOFF 2.128）
    this.fds = new Map();        // fd → 物件（見檔首）
    if (process.env.OPENDBG) { const m = this.fds, os = m.set.bind(m); m.set = (k, v) => { if (m.has(k)) console.log('FDS OVERWRITE', k, m.get(k).t, '->', v.t, new Error().stack.split('\n')[2]); return os(k, v); }; }
    this.nextFd = 3;
    this.vcwd = '/';
    this.errnoPtr = 0;
    this.stderr = [];            // 寫到 stdout／stderr 的內容（宿主，供檢查）
    this.delivered = [];         // sendmsg 交出的 fd（物件交接）：{ handle, fd, len, cmLen }
    this.envPtr = new Map();
    this.tls = new Map();
    this.nextKey = 1;
    this.tebValue = 0;
    // 傳輸掛鉤（由 unix_host.js 設定；伺服端單獨使用時為 null）
    this.onRequest = null;       // (bytes) 寫入請求 fd
    this.onRecvmsg = null;       // (fd, msgP) → 伺服端通道的 recvmsg（握手）
    this.onConnect = null;       // (fd) → connect
    this.onSendmsg = null;       // (fd, msgP) 通道 sendmsg 之後（登記 inflight）
    this.statOverride = null;    // (absPath, bufP) → 結果或 undefined
    this.accessOverride = null;  // (absPath) → 結果或 undefined
    this.mkdirOnChdir = null;    // (absPath) → true 表示 chdir 前建立該目錄
    // Unix 側與客體共用記憶體時：匿名／檔案映射只從 arena（{base,end,used}）配置，堆積上限 heapLimit（見 unix_host.js）。
    // 未設定（伺服端單獨使用，自己的記憶體）時維持舊行為。
    this.arena = null;
    this.heapLimit = 0;
  }

  // ---- 記憶體 ----
  u8() { return new Uint8Array(this.mem.buffer); }
  dv() { return new DataView(this.mem.buffer); }
  rd32(p) { return this.dv().getUint32(p, true); }
  wr32(p, v) { this.dv().setUint32(p, v >>> 0, true); }
  cstr(p) {
    if (!p) return '';
    const u = this.u8(); let e = p;
    while (u[e] !== 0) e++;
    const raw = Buffer.from(u.subarray(p, e));
    const s = raw.toString('utf8'), back = Buffer.from(s, 'utf8');
    let same = back.length === raw.length;
    for (let i = 0; same && i < raw.length; i++) same = back[i] === raw[i];
    return same ? s : raw.toString('latin1');   // 路徑是 UTF-8；不是合法 UTF-8 的位元組串維持 latin1（瀏覽器 Buffer 沒有 equals）
  }
  bytes(p, n) { return Uint8Array.from(this.u8().subarray(p, p + n)); }
  putBytes(p, arr) { this.u8().set(arr, p); }

  malloc(n) {
    n = Math.max(1, n >>> 0);
    const need = 8 + ((n + 15) & ~15);
    const bucket = this.freeList.get(need);
    if (bucket && bucket.length) {
      const hdr = bucket.pop();
      this.wr32(hdr, n);
      this.blocks.set(hdr + 8, n);
      return hdr + 8;
    }
    if (this.heapLimit && this.heapTop + need > this.heapLimit) throw new Error('堆積超出上限 0x' + this.heapLimit.toString(16) + '（與客體區段重疊）');
    if (this.heapTop + need > this.mem.buffer.byteLength) {
      this.mem.grow(Math.ceil((this.heapTop + need - this.mem.buffer.byteLength) / 65536));
    }
    const hdr = this.heapTop;
    this.wr32(hdr, n);
    this.heapTop += need;
    this.blocks.set(hdr + 8, n);
    return hdr + 8;
  }

  free(p) {
    if (!p || !this.blocks.has(p)) return;
    const n = this.blocks.get(p);
    this.blocks.delete(p);
    const need = 8 + ((n + 15) & ~15);
    let bucket = this.freeList.get(need);
    if (!bucket) { bucket = []; this.freeList.set(need, bucket); }
    if (bucket.length < 64) bucket.push(p - 8);   // 上限防無界保留；超出的就放棄重用
  }

  // ---- 載入（伺服端）----
  async load() {
    const mod = new WebAssembly.Module(fs.readFileSync(WASM));
    const L = LIBC(this);
    const env = {};
    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.kind !== 'function') continue;
      env[imp.name] = L[imp.name] || (() => { throw new Error('wsrv 未實作的匯入：' + imp.name); });
    }
    if (globalThis.__winePhase) {   // 啟動分段：wsrv_init 期間 host import 計時（§2.104；未設定 hook 時不包裝）
      this.importStats = new Map();
      for (const name of Object.keys(env)) {
        const f = env[name], stats = this.importStats;
        env[name] = (...a) => { const t = performance.now(); try { return f(...a); } finally { const s = stats.get(name) || { n: 0, ms: 0 }; s.n++; s.ms += performance.now() - t; stats.set(name, s); } };
      }
    }
    const inst = await WebAssembly.instantiate(mod, { env });
    this.exp = inst.exports;
    this.mem = inst.exports.memory;
    this.heapTop = (this.mem.buffer.byteLength + 15) & ~15;
    this.errnoPtr = this.malloc(4);
    return this;
  }

  // 伺服端的登錄初始化與第一個行程／執行緒（對應 main.c 的 init_registry，以及 create_process／create_thread）
  boot(cfgDir = '/wineprefix', srvDir = null) {
    // 設定目錄 fd（request.c create_server_dir 的 open(".")）：登錄初始化需要 fchdir(config_dir_fd)
    const pp = this.malloc(cfgDir.length + 1);
    this.putBytes(pp, Buffer.from(cfgDir + '\0', 'latin1'));
    const cfgFd = LIBC(this).open64(pp, 0);
    if (cfgFd < 0) throw new Error('設定目錄無法開啟：' + cfgDir);
    this.exp.wsrv_set_config_dir_fd(cfgFd);
    // 伺服端目錄 fd（request.c create_server_dir 的 open(".")）：連線時 unix 側已位於 server-<dev>-<ino>
    if (srvDir) {
      const sp = this.malloc(srvDir.length + 1);
      this.putBytes(sp, Buffer.from(srvDir + '\0', 'latin1'));
      const srvFd = LIBC(this).open64(sp, 0);
      if (srvFd < 0) throw new Error('伺服端目錄無法開啟：' + srvDir);
      this.exp.wsrv_set_server_dir_fd(srvFd);
    }
    if (!this.exp.wsrv_init()) throw new Error('wsrv_init 失敗');
    if (globalThis.__winePhase) globalThis.__winePhase('wsrvInitDone', this.importStats ? [...this.importStats].map(([name, s]) => ({ name, n: s.n, ms: Math.round(s.ms) })).sort((a, b) => b.ms - a.ms).slice(0, 15) : null);
    // 前綴已啟動（wineboot 已完成）：預設開啟；PREFIX_BOOTED=0 時不提供（讓 run_wineboot 走 new_process 路徑，目前尚未支援）
    if (process.env.PREFIX_BOOTED !== '0' && !this.exp.wsrv_prefix_booted()) throw new Error('wsrv_prefix_booted 失敗');
    if (globalThis.__winePhase) globalThis.__winePhase('prefixBooted');   // 啟動分段量測 hook（§2.104）
    const procFd = this.newCapture(), thrFd = this.newCapture();
    if (!this.exp.wsrv_boot(procFd, thrFd)) throw new Error('wsrv_boot 失敗');
    if (globalThis.__winePhase) globalThis.__winePhase('wsrvBootDone');   // 啟動分段量測 hook（§2.104）
    this.createDriveLinks();
    return 1;
  }

  // wineboot 在前綴初始化時建立 \DosDevices\<磁碟>: 符號連結（NtCreateSymbolicLinkObject，請求碼 create_symlink＝239）。
  // 本執行環境不跑 wineboot（PREFIX_BOOTED），所以這裡直接建立；缺少它們時 GetLogicalDrives（列舉 \DosDevices）回 0，
  // 檔案對話框的「Save in」就是空的。路徑解析仍走 unix 側的 dosdevices 符號連結（unix_host.js setupPrefix），這裡只補物件管理員的名稱。
  createDriveLinks() {
    const DRIVES = [['C:', '\\??\\unix\\wineprefix\\drive_c'], ['Z:', '\\??\\unix']];   // 目標只供查詢，路徑解析不經過它
    // 虛擬光碟（HANDOFF 2.124）：有 plan 才加 DosDevices D:，GetLogicalDrives 才列得出 D:。
    const cd = globalThis.__faVirtualCdrom;
    if (cd && cd.dosdevice) DRIVES.push([cd.drive, cd.dosdevice.ntTarget]);
    for (const [letter, target] of DRIVES) {
      const name = Buffer.from('\\DosDevices\\' + letter, 'utf16le'), tgt = Buffer.from(target, 'utf16le');
      const oa = Buffer.alloc(16);   // object_attributes：rootdir、attributes（OBJ_CASE_INSENSITIVE|OBJ_PERMANENT）、sd_len、name_len
      oa.writeUInt32LE(0x50, 4); oa.writeUInt32LE(name.length, 12);
      const vars = Buffer.concat([oa, name, tgt]);
      const hdr = Buffer.alloc(20);   // request_header（req、request_size、reply_size）＋ access
      hdr.writeInt32LE(239, 0); hdr.writeUInt32LE(vars.length, 4); hdr.writeUInt32LE(0, 8);
      const r = this.call(239, hdr, vars);
      if (process.env.DRVDBG) console.log('CREATE_DRIVE', letter, 'st=0x' + r.status.toString(16));
    }
  }

  newCapture() { const fd = this.nextFd++; this.fds.set(fd, { t: 'capture', buf: [] }); return fd; }

  // ---- 傳輸墊片：處理一個請求 ----
  // 推進伺服端時間、執行到期的計時器；之後把共享記憶體（佇列的 wake_bits 等）同步給客體。回傳距下一個計時器的毫秒數（-1＝沒有）。
  poll() { if (this._polling) return 0; this._polling = true; try { const ms = this.exp.wsrv_poll(); sharedSync(this); return ms; } finally { this._polling = false; } } // 重入 guard：coop hook 在伺服端請求處理中再 poll 會重入 wsrv stack（set_current_time 崩潰嫌疑）

  // ---- 輸入注入（腳本事件；§2.23）----
  // setInput(events)：事件 {t:'move',x,y} | {t:'ldown'|'lup'|'rdown'|'rup'} | {t:'key',vk,up}；依序送入 send_hardware_message（請求碼 120）。
  // 送入時機：客體送 get_message（unix_host 在 srv.call 前呼叫 inputPending/feedInput），或客體在 pipe 上等待且沒有計時器（pipe_r）。
  setInput(events) { this.inputEvents = (events || []).slice(); this.inputLog = []; }
  inputPending() { return !!(this.inputEvents && this.inputEvents.length); }
  feedInput() {
    if (!this.inputPending()) return false;
    let ev = this.inputEvents.shift();
    // 即時輸入：連續的滑鼠移動只留最後一個位置（和 Windows 相同）。程式每取一次訊息只送一筆，不合併的話，滑鼠動幾秒就積幾百筆，後面的按鍵和「關閉視窗」要等很久
    if (this.live) while (ev.t === 'move' && this.inputEvents.length && this.inputEvents[0].t === 'move') ev = this.inputEvents.shift();
    const r = ev.t === 'post' ? this.call(SEND_MESSAGE_REQ, postMessageRequest(ev, this.tidOf ? this.tidOf(ev.win) : 0)) : this.call(SEND_HARDWARE_MESSAGE_REQ, hwInputRequest(ev));
    this.inputLog.push({ ev, status: r.status });
    if (this.onKeyChange && ev.t !== 'move' && ev.t !== 'post') this.onKeyChange();   // 按鍵或滑鼠鍵變了（轉接層靠這個決定要不要重新逐鍵詢問）
    if (this.inputDebug) console.log('INPUT', JSON.stringify(ev), 'status=' + r.status, 'reply.wait=' + new DataView(r.reply.buffer, r.reply.byteOffset, r.reply.length).getInt32(8, true));
    return true;
  }
  // 即時輸入一到就全部交給伺服端。不能等客體來取：一直重畫的程式先看共用的佇列旗標，沒有新訊息就不送 get_message，最多隔 3 秒才問一次，
  // 等它來問的話，滑鼠、按鍵、關閉視窗都會晚到最多 3 秒。送進去之後旗標會變，客體下一次 PeekMessage 就會來取
  feedLive() { let n = 0; if (this.live) while (this.feedInput()) n++; return n; }
  // 原生伺服端送出回覆後會 free(current->reply_data) 並清成 NULL（request.c send_reply）；我們不走那段。
  // 只釋放記憶體不清欄位的話，執行緒結束時 cleanup_thread 會再釋放一次（可能是別人的區塊），所以找到欄位、清掉才釋放。
  releaseReply(dp) {
    const d = this.dv(), cur = d.getUint32(CURRENT_THREAD, true);
    if (!cur) return;
    let off = this.replyField;
    if (off === undefined) {
      for (let o = 0; o < 1024 && cur + o + 4 <= d.byteLength; o += 4) if (d.getUint32(cur + o, true) === dp) { off = this.replyField = o; break; }
      if (off === undefined) return;
    }
    if (d.getUint32(cur + off, true) !== dp) return;   // 對不上就寧可漏掉
    d.setUint32(cur + off, 0, true);
    this.free(dp);
  }

  call(reqCode, reqBytes, varBytes = null) {
    // §2.157：req/reply scratch 重用——舊版每請求 malloc 三塊且不 free（heap 一路長、
    // 還多一次零填 buf 配置複製）。單執行緒且 call 不重入時重用固定 scratch；
    // 重入（wasm 回呼 JS 再 call）走舊 malloc 路徑。var 大小不一，malloc 後 free 回 exact-size 池。
    const RS = this.exp.wsrv_request_size();
    const repSize = this.exp.wsrv_reply_size();
    const scratch = !this.callBusy;
    let reqP, repP;
    if (scratch) {
      this.callBusy = true;
      if (!this.callScratch) this.callScratch = { reqP: this.malloc(RS), repP: this.malloc(repSize) };
      reqP = this.callScratch.reqP; repP = this.callScratch.repP;
    } else { reqP = this.malloc(RS); repP = this.malloc(repSize); }
    const u = this.u8();
    u.fill(0, reqP, reqP + RS); u.set(reqBytes.subarray(0, RS), reqP);
    let varP = 0;
    if (varBytes && varBytes.length) { varP = this.malloc(varBytes.length); this.putBytes(varP, varBytes); }
    this.lastReqCode = reqCode;   // 最近一次請求的索引（診斷用：卡住時記錄等待中的請求，見 DeadlineError）
    const rs = globalThis.__wineReqStats, rsT0 = rs ? performance.now() : 0;   // §2.157 REQSTATS
    let status;
    try { status = this.exp.wsrv_call(reqCode, reqP, varP, repP) >>> 0; }
    catch (e) {
      // wineserver 物件 refcount assert（idle 掛掉實例：close_handle→file_destroy→fd_destroy→release_object refcount=0）：
      // 不要讓整個遊戲跟著死；記錄請求碼/參數供根因追蹤，回錯誤狀態讓客體自己處理。
      const hdr = Array.from({ length: 8 }, (_, i) => '0x' + (reqBytes.length >= 4 * i + 4 ? new DataView(reqBytes.buffer, reqBytes.byteOffset).getUint32(4 * i, true).toString(16) : '?')).join(',');
      console.log('[wine] wineserver assert 已攔截 req=' + reqCode + ' hdr=' + hdr + ' err=' + (e && e.message));
      if (varP) this.free(varP);
      if (scratch) this.callBusy = false;
      return { status: 0xc0000001, reply: new Uint8Array(repSize), replyVar: new Uint8Array(0) };
    }
    if (rs) { rs.wsrvCallMs = (rs.wsrvCallMs || 0) + (performance.now() - rsT0); rs.wsrvCalls = (rs.wsrvCalls || 0) + 1; }
    sharedSync(this, reqCode); if (process.env.SHAREDDBG) sharedDump('after');
    const reply = this.bytes(repP, repSize);
    const dp = this.exp.wsrv_reply_data_ptr(), dn = this.exp.wsrv_reply_data_size();
    const replyVar = dn ? this.bytes(dp, dn) : new Uint8Array(0);
    if (dn) this.releaseReply(dp);
    if (varP) this.free(varP);
    if (scratch) this.callBusy = false;
    return { status, reply, replyVar };
  }
}

// ---- 共用記憶體映射（MAP_SHARED）的同步 ----
// 伺服端與客戶端各自有線性記憶體，原生靠核心讓兩邊映射同一份檔案；這裡以「伺服端每處理完一個請求，就把伺服端映射中有變動的位元組
// 抄進客戶端對應的映射」模擬（session 共用記憶體：桌面／視窗／輸入狀態由伺服端寫、客戶端唯讀）。以宿主 fd 與檔案位移對應。
const SHARED_MAPS = [];
// KUSER_SHARED_DATA 位址不一致（§2.138）：PE DLL 以 USER_SHARED_DATA=0x00f00000 編譯
// （PLAN.wasm-wine.md 的 Wine 源碼補丁，kernel32!GetTickCount 讀 0xf00320），
// 但 unix 側 virtual_map_user_shared_data 映射在原生 0x7ffe0000，server 的
// set_current_time 也只同步到該處，於是 PE 讀到的 TickCount 永遠 0、
// Storm SDlgSetTimer 永不觸發（Diablo 標題對話框黑畫面）。同步後把該頁鏡像到 0xf00000。
function mirrorKuser(w) {
  try { const u = w.u8(); u.set(u.subarray(0x7ffe0000, 0x7ffe1000), 0x00f00000); } catch (_) {}
}
function sharedRegister(w, at, len, hfd, off) {
  // 新映射先取得其他一方（伺服端）目前的內容：伺服端在客戶端映射之前就寫入的資料（桌面物件等）不會再觸發「有變動」的同步
  for (const e of SHARED_MAPS) {
    if (e.w === w || e.hfd !== hfd) continue;
    const lo = Math.max(e.off, off), hi = Math.min(e.off + e.len, off + len);
    if (hi > lo) w.u8().set(e.w.u8().subarray(e.at + (lo - e.off), e.at + (hi - e.off)), at + (lo - off));
  }
  SHARED_MAPS.push({ w, at, len, hfd, off, shadow: Buffer.from(w.u8().subarray(at, at + len)) });
  if (at === 0x7ffe0000) mirrorKuser(w);
}
function sharedDump(tag) { for (const c of SHARED_MAPS) console.log('SHAREDMAP', tag, c.w.constructor.name, 'at=0x' + c.at.toString(16), 'len=' + c.len, 'off=' + c.off, 'hfd=' + c.hfd, 'obj@0x10=' + Buffer.from(c.w.u8().subarray(c.at + 0x10, c.at + 0x40)).toString('hex')); }
function sharedUnmap(w, at) { for (let i = SHARED_MAPS.length - 1; i >= 0; i--) if (SHARED_MAPS[i].w === w && SHARED_MAPS[i].at === at) SHARED_MAPS.splice(i, 1); }
// §2.157：sharedSync 比對改 wasm cmp_range（i64 逐字、回傳首/末差異索引）。
// 舊路徑三重浪費：shim Buffer.from(buffer,off,len) 忽略 offset/length 回傳整塊
// wasm memory，Buffer.compare 恆不等（cmp=1、實際 diff=0），於是每請求都把
// 172KB desktop heap 全量複製到 shadow 與 client（Diablo 35s：sharedSync
// 0.71-0.84s、比對 2.1-2.9GB、changed=2×calls）。shadow 改放 server wasm
// memory 內（malloc），cmp_range 直接比兩段 memory；有差異也只複製變動範圍。
// cmp_range C 原始碼（clang --target=wasm32 -O3 -nostdlib --import-memory）：
//   int cmp_range(const unsigned char*a,const unsigned char*b,int n,int*last){
//     int first=-1,l=-1; const unsigned long long*a8=a,*b8=b; int n8=n>>3;
//     for(k<n8) if(a8[k]!=b8[k]) for(j<8){idx=k*8+j; if(a[idx]!=b[idx]){first<0&&(first=idx); l=idx;}}
//     for(i=n8<<3;i<n;i++) if(a[i]!=b[i]){first<0&&(first=i); l=i;}
//     *last=l; return first; }
const CMP_WASM_B64 = 'AGFzbQEAAAABCQFgBH9/f38BfwIPAQNlbnYGbWVtb3J5AgABAwIBAAcNAQljbXBfcmFuZ2UAAAr5AwH2AwEUfwJAAkAgAkEDdSIEQQFODQBBfyEFQX8hBgwBC0EAIQdBfyEGQX8hBQNAAkAgACAHaiIIKQMAIAEgB2oiCSkDAFENACAGIAYgByAGQX9KGyAILQAAIAktAABGIgobIgYgBiAHQQFqIgsgBkF/ShsgCEEBai0AACAJQQFqLQAARiIMGyIGIAYgB0ECaiINIAZBf0obIAhBAmotAAAgCUECai0AAEYiDhsiBiAGIAdBA2oiDyAGQX9KGyAIQQNqLQAAIAlBA2otAABGIhAbIgYgBiAHQQRqIhEgBkF/ShsgCEEEai0AACAJQQRqLQAARiISGyIGIAYgB0EFaiITIAZBf0obIAhBBWotAAAgCUEFai0AAEYiFBsiBiAGIAdBBmoiFSAGQX9KGyAIQQZqLQAAIAlBBmotAABGIhYbIgYgBiAHQQdqIhcgBkF/ShsgCEEHai0AACAJQQdqLQAARiIIGyEGIAUgByAKGyALIAwbIA0gDhsgDyAQGyARIBIbIBMgFBsgFSAWGyAXIAgbIQULIAdBCGohByAEQX9qIgQNAAsLAkAgAkF4cSIHIAJGDQADQCAGIAYgByAGQX9KGyAAIAdqLQAAIAEgB2otAABGIggbIQYgBSAHIAgbIQUgB0EBaiIHIAJIDQALCyADIAU2AgAgBgsAHgRuYW1lAAkIY21wLndhc20BDAEACWNtcF9yYW5nZQBnCXByb2R1Y2VycwEMcHJvY2Vzc2VkLWJ5AQxVYnVudHUgY2xhbmdAMjMuMS44ICgrKzIwMjYxMjAxMDc0MDI1KzA3ZDFlZWQ3ODNmMy0xfmV4cDF+MjAyNjEyMDExOTQwMzYuMTA0KQCUAQ90YXJnZXRfZmVhdHVyZXMIKwtidWxrLW1lbW9yeSsPYnVsay1tZW1vcnktb3B0KxZjYWxsLWluZGlyZWN0LW92ZXJsb25nKwptdWx0aXZhbHVlKw9tdXRhYmxlLWdsb2JhbHMrE25vbnRyYXBwaW5nLWZwdG9pbnQrD3JlZmVyZW5jZS10eXBlcysIc2lnbi1leHQ=';
let cmpModule = null;
function cmpFnFor(server) {
  if (server.__cmpFn !== undefined) return server.__cmpFn;
  try {
    if (!cmpModule) {
      const bin = typeof atob === 'function'
        ? Uint8Array.from(atob(CMP_WASM_B64), (c) => c.charCodeAt(0))
        : Buffer.from(CMP_WASM_B64, 'base64');
      cmpModule = new WebAssembly.Module(bin);
    }
    const inst = new WebAssembly.Instance(cmpModule, { env: { memory: server.mem } });
    server.__cmpLastPtr = server.malloc(4);
    server.__cmpFn = inst.exports.cmp_range;
  } catch (_) { server.__cmpFn = null; }
  return server.__cmpFn;
}
// §2.157：唯讀 request 後跳過 sharedSync 全掃（172KB×每請求，Diablo 35s 共
// 2.56GB/0.89s）。getter 不應改 desktop heap；即使改了，下一個 mutating
// request／poll／256 次跳過／100ms 任一先到就補同步，staleness 有界。
// code 號碼見 request_codes.json：get_window_property=166、get_window_tree=152、
// get_update_region=161、get_visible_region=158、get_window_list=149、
// get_window_region=159、get_window_info=145、get_key_value=92、
// enum_key_value=93、enum_key=90、open_key=87、get_mapping_info=65、
// get_handle_fd=48、get_queue_status=116、get_atom_information=111、
// find_atom=110、get_process_info=9、get_thread_info=14、query_event=32、
// get_file_info=51、get_volume_info=52、get_timer_info=104、is_window_hung=127。
const SHARED_SYNC_READONLY = new Set([166, 152, 161, 158, 149, 159, 145, 92, 93, 90, 87, 65, 48, 116, 111, 110, 9, 14, 32, 51, 52, 104, 127]);
function sharedSync(server, reqCode) {
  const rs = globalThis.__wineReqStats;   // §2.157 REQSTATS 量測專用（未開為 undefined）
  const rsT0 = rs ? performance.now() : 0;
  if (reqCode !== undefined && SHARED_SYNC_READONLY.has(reqCode)) {
    const now = performance.now();
    if ((server.__syncSkipped = (server.__syncSkipped || 0) + 1) < 256 && now - (server.__syncLast || 0) < 100) {
      if (rs) { rs.sharedSkipped = (rs.sharedSkipped || 0) + 1; rs.sharedSyncCalls = (rs.sharedSyncCalls || 0) + 1; }
      return;
    }
  }
  server.__syncSkipped = 0; server.__syncLast = performance.now();
  if (rs) { rs.sharedSyncCalls = (rs.sharedSyncCalls || 0) + 1; if (!rs.sharedMaps) rs.sharedMaps = SHARED_MAPS.filter((e) => e.w === server).map((e) => ({ at: '0x' + e.at.toString(16), len: e.len })); }
  const cmp = cmpFnFor(server);
  // §2.252：大映射（desktop heap 168KB）每次全掃比對 1.4GB/跑、sharedSync ~480ms，
  // 但變動幾乎都在前 ~1KB（samples first 360-704/last <=801、changedBytes 均 ~614）。
  // 熱區前 WINE_SHARED_HOT_BYTES（預設 2048，§2.254；0=舊全掃）每次比對即時同步；
  // 冷區全掃有界延遲（100ms 或 256 次任一先到，同 §2.157 唯讀跳過的 staleness 界限）。
  const hotBytes = process.env.WINE_SHARED_HOT_BYTES === undefined ? 2048 : (parseInt(process.env.WINE_SHARED_HOT_BYTES, 10) || 0);   // §2.254 熱區 8192->2048（diff 樣本 first/last 704-800；冷區有界全掃不變，WINE_SHARED_HOT_BYTES=8192 回舊）
  const fullDue = !hotBytes || (server.__syncLastFull === undefined) ||
    (performance.now() - server.__syncLastFull >= 100) || ((server.__syncSinceFull = (server.__syncSinceFull || 0) + 1) >= 256);
  if (fullDue) { server.__syncLastFull = performance.now(); server.__syncSinceFull = 0; }
  if (rs) { if (fullDue) rs.sharedFullCalls = (rs.sharedFullCalls || 0) + 1; else rs.sharedHotCalls = (rs.sharedHotCalls || 0) + 1; }
  for (const e of SHARED_MAPS) {
    if (e.w !== server) continue;
    const scanLen = (!fullDue && e.len > hotBytes) ? hotBytes : e.len;
    const cur = server.u8().subarray(e.at, e.at + scanLen);
    if (rs) rs.sharedCompareBytes = (rs.sharedCompareBytes || 0) + scanLen;
    let first = -1, last = -1;
    if (cmp) {
      if (!e.shadowPtr) { e.shadowPtr = server.malloc(e.len); server.u8().set(server.u8().subarray(e.at, e.at + e.len), e.shadowPtr); first = 0; last = e.len - 1; }
      else { first = cmp(e.at, e.shadowPtr, scanLen, server.__cmpLastPtr); if (first < 0) continue; last = server.dv().getInt32(server.__cmpLastPtr, true); }
    } else {
      if (Buffer.compare(Buffer.from(cur.buffer, cur.byteOffset, cur.length), e.shadow.subarray(0, scanLen)) === 0) continue;
      first = 0; last = scanLen - 1;
    }
    if (rs) {
      rs.sharedChanged = (rs.sharedChanged || 0) + 1;
      rs.sharedChangedBytes = (rs.sharedChangedBytes || 0) + (last - first + 1);
      if (e.len > 4096 && rs.sharedChanged % 500 < 2) (rs.sharedDiffSamples = rs.sharedDiffSamples || []).push({ len: e.len, first, last });
      if (last > (rs.sharedMaxLast || 0)) rs.sharedMaxLast = last;
    }
    if (process.env.SHAREDDBG) console.log('SHAREDSYNC diff', first, last, 'clients', SHARED_MAPS.filter((c) => c.w !== server && c.hfd === e.hfd).length);
    const range = server.u8().subarray(e.at + first, e.at + last + 1);
    if (e.shadowPtr) server.u8().set(range, e.shadowPtr + first); else e.shadow.set(range, first);
    for (const c of SHARED_MAPS) {
      if (c.w === server || c.hfd !== e.hfd) continue;
      const lo = Math.max(e.off, c.off), hi = Math.min(e.off + e.len, c.off + c.len);
      const dLo = Math.max(lo, e.off + first), dHi = Math.min(hi, e.off + last + 1);
      if (dHi > dLo) c.w.u8().set(server.u8().subarray(e.at + (dLo - e.off), e.at + (dHi - e.off)), c.at + (dLo - c.off));
      if (c.at === 0x7ffe0000) mirrorKuser(c.w);
    }
  }
  if (rs) rs.sharedSyncMs = (rs.sharedSyncMs || 0) + (performance.now() - rsT0);
}

// ---- 共用 libc ----
function LIBC(w) {
  const L = {};
  const setErr = (e) => { if (w.errnoPtr) w.wr32(w.errnoPtr, e); };

  // 路徑：絕對路徑規範化；相對路徑以虛擬 cwd 解析；宿主路徑一律在 HOST_ROOT 之下
  // 規範化：去除結尾的 '/'（根目錄除外），使符號連結表以無結尾斜線的路徑查找
  const absOf = (p) => {
    const r = p.startsWith('/') ? path.posix.normalize(p) : path.posix.join(w.vcwd, p);
    return r.length > 1 && r.endsWith('/') ? r.slice(0, -1) : r;
  };
  // 解析中間元件的符號連結（最後一個元件不跟隨，lstat 語意）：例如 /wineprefix/dosdevices/c:/windows → /wineprefix/drive_c/windows
  const resolveDirs = (abs, depth = 0) => {
    if (!w.symlinks || depth > 16) return abs;
    const parts = abs.split('/').filter(Boolean);
    let cur = '/';
    for (let i = 0; i < parts.length; i++) {
      const next = path.posix.join(cur, parts[i]);
      if (i < parts.length - 1 && w.symlinks.has(next)) {
        const target = path.posix.resolve(path.posix.dirname(next), w.symlinks.get(next));
        return resolveDirs(path.posix.join(target, ...parts.slice(i + 1)), depth + 1);
      }
      cur = next;
    }
    return cur;
  };
  const hostOf = (absPath) => path.join(HOST_ROOT, resolveDirs(absPath).slice(1));
  // 宿主檔案覆蓋層（host_overlay.js）：虛擬路徑 w.overlay.mount 以下的檔案由 provider 提供（唯讀）；回傳相對路徑，否則 null
  const ovlRel = (abs) => {
    const r = resolveDirs(abs);
    for (const ov of (w.overlays || [])) {
      if (r === ov.mount) return { ov, rel: '' };
      if (r.startsWith(ov.mount + '/')) return { ov, rel: r.slice(ov.mount.length + 1) };
    }
    return null;
  };
  // open／opendir 跟隨最後一個元件的符號連結（與 open(2) 相同）
  const followAll = (abs, depth = 0) => {
    const p = resolveDirs(abs);
    if (w.symlinks && w.symlinks.has(p) && depth < 16) {
      return followAll(path.posix.resolve(path.posix.dirname(p), w.symlinks.get(p)), depth + 1);
    }
    return p;
  };

  // stat64 的 wasm32 佈局（OFFS=1 量測：大小 112；st_dev 0 st_ino 8 st_mode 16 st_nlink 20 st_uid 24 st_gid 28
  // st_rdev 32 st_size 40 st_blksize 48 st_blocks 56 st_atim 64 st_mtim 80 st_ctim 96；時間為 __timespec64）
  // 覆蓋層檔案的 (st_dev, st_ino)：每個虛擬路徑一個穩定且唯一的 inode（dev 固定為虛擬覆蓋層裝置）。
  // 伺服端依 (dev, ino) 辨識「同一個檔案」（映射快取、fd 物件）；全部為 0 時 ntdll.dll 會被當成 m0.exe（get_mapping_info 回了錯的映像資訊）。
  const OVL_DEV = 0x0ac1;
  w.ovlInos = w.ovlInos || new Map();
  const ovlIno = (oh) => { const abs = oh.ov.mount + '/' + oh.rel; let n = w.ovlInos.get(abs); if (!n) { n = 0x10000 + w.ovlInos.size; w.ovlInos.set(abs, n); } return n; };   // 用覆蓋層裡的正規路徑：經 dosdevices/c: 與直接路徑要是同一個 inode，否則伺服端關檔時認為檔案換過、不執行刪除
  const fillStat = (st, bufP, modeOverride) => {
    const dv = w.dv();
    w.u8().fill(0, bufP, bufP + 112);
    if (st.dev) dv.setBigUint64(bufP + 0, BigInt(st.dev), true);
    const isDir = typeof st.isDirectory === 'function' ? st.isDirectory() : false;
    const mode = modeOverride !== undefined ? modeOverride : (isDir ? 0o40700 : 0o100600);
    dv.setBigUint64(bufP + 8, BigInt(st.ino || 0), true);
    dv.setUint32(bufP + 16, mode, true);
    dv.setUint32(bufP + 20, 1, true);
    dv.setUint32(bufP + 24, UID, true);
    dv.setUint32(bufP + 28, UID, true);
    dv.setBigUint64(bufP + 40, BigInt(st.size || 0), true);
    dv.setUint32(bufP + 48, 4096, true);
    dv.setBigUint64(bufP + 56, BigInt(Math.ceil((st.size || 0) / 512)), true);
    const now = Date.now();
    for (const [o, ms] of [[64, st.atimeMs ?? now], [80, st.mtimeMs ?? now], [96, st.ctimeMs ?? now]]) {
      const sec = Math.floor(ms / 1000);
      dv.setBigInt64(bufP + o, BigInt(sec), true);
      dv.setUint32(bufP + o + 8, Math.round((ms - sec * 1000) * 1e6) >>> 0, true);
    }
    return 0;
  };
  L.__fstat64_time64 = (fd, bufP) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t === 'dir') return statAbs(o.path, true, bufP) === 0 ? 0 : fillStat({ isDirectory: () => true, size: 0 }, bufP);   // 與 stat 同一個 inode：伺服端關檔刪資料夾前會比對
    if (o.t === 'ovl') return fillStat({ size: o.size, dev: OVL_DEV, ino: o.ino, isDirectory: () => false }, bufP);
    if (o.t === 'host') return fillStat(fs.fstatSync(o.hfd), bufP);
    return fillStat({ size: 0 }, bufP, 0o10600);     // 管線／捕捉：FIFO 型
  };
  // stat：符號連結（虛擬表 w.symlinks）：lstat 報告 S_IFLNK，stat 跟隨到目標
  const statAbs = (abs, follow, bufP) => {
    if (w.statOverride) { const r = w.statOverride(abs, bufP); if (r !== undefined) return r; }
    const oh = ovlRel(abs);
    if (oh !== null) {
      if (oh.ov.writable && oh.ov.whiteouts.has(oh.rel)) { setErr(ENOENT); return -1; }
      if (oh.ov.writable) { try { return fillStat(fs.statSync(hostOf(abs)), bufP); } catch (e) { /* 無 COW 副本，落回 overlay */ } }
      const st = oh.ov.stat(oh.rel);
      if (!st) { setErr(ENOENT); return -1; }
      return fillStat({ size: st.size, dev: OVL_DEV, ino: ovlIno(oh), isDirectory: () => st.isDirectory }, bufP);
    }
    if (w.symlinks && w.symlinks.has(abs)) {
      const target = w.symlinks.get(abs);
      if (!follow) return fillStat({ size: target.length }, bufP, 0o120777);
      return statAbs(path.posix.resolve(path.posix.dirname(abs), target), true, bufP);
    }
    try { return fillStat(follow ? fs.statSync(hostOf(abs)) : fs.lstatSync(hostOf(abs)), bufP); }
    catch (e) { setErr(ENOENT); return -1; }
  };
  const statPath = (follow) => (pathP, bufP) => { const r = statAbs(absOf(w.cstr(pathP)), follow, bufP); if (process.env.STATDBG) console.log('STATDBG ' + absOf(w.cstr(pathP)) + ' -> ' + r); return r; };
  L.__stat64_time64 = statPath(true);
  L.__lstat64_time64 = statPath(false);
  L.stat = L.__stat64_time64; L.lstat = L.__lstat64_time64;

  // statvfs64（wasm32 佈局：f_bsize 0 f_frsize 4 f_blocks 8 f_bfree 16 f_bavail 24 f_files 32
  // f_ffree 40 f_favail 48 f_fsid 56 f_flag 60 f_namemax 64；64 位元欄位 8 對齊）
  // Diablo 查磁碟空間（GetDiskFreeSpace→NtQueryVolumeInformationFile→get_full_size_info）會呼叫
  // fstatvfs64；缺了整個 unix 側丟錯（HANDOFF §2.118）。宿主 statfsSync 取真值，拿不到給固定大容量。
  const fillStatvfs = (bufP, hostPath) => {
    const dv = w.dv();
    w.u8().fill(0, bufP, bufP + 96);
    let bsize = 4096, blocks = 0x400000, bfree = 0x200000;   // fallback：16 GiB 總量／8 GiB 可用
    try {
      if (hostPath && fs.statfsSync) {
        const s = fs.statfsSync(hostPath);
        if (s && s.bsize) { bsize = s.bsize; blocks = Number(s.blocks); bfree = Number(s.bavail); }
      }
    } catch (e) { /* 用 fallback */ }
    // WINE_DISK_CAP_MB：回報的總量與可用量上限。老遊戲用 32 位元算磁碟空間，幾百 GB 會溢位成「空間不足」（Diablo II 建角色）。
    const cap = +(process.env.WINE_DISK_CAP_MB || 0);
    if (cap > 0) { const n = Math.floor(cap * 1048576 / bsize); blocks = Math.min(blocks, n); bfree = Math.min(bfree, n); }
    dv.setUint32(bufP + 0, bsize, true);     // f_bsize
    dv.setUint32(bufP + 4, bsize, true);     // f_frsize
    dv.setBigUint64(bufP + 8, BigInt(blocks), true);
    dv.setBigUint64(bufP + 16, BigInt(bfree), true);
    dv.setBigUint64(bufP + 24, BigInt(bfree), true);
    dv.setBigUint64(bufP + 32, BigInt(0x100000), true);   // f_files
    dv.setBigUint64(bufP + 40, BigInt(0x80000), true);    // f_ffree
    dv.setBigUint64(bufP + 48, BigInt(0x80000), true);    // f_favail
    dv.setUint32(bufP + 64, 255, true);      // f_namemax（f_flag 60 維持 0＝可寫）
    return 0;
  };
  L.fstatvfs64 = (fd, bufP) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    return fillStatvfs(bufP, o.t === 'dir' ? hostOf(o.path) : null);
  };
  L.statvfs64 = (pathP, bufP) => fillStatvfs(bufP, hostOf(absOf(w.cstr(pathP))));
  L.fstatvfs = L.fstatvfs64; L.statvfs = L.statvfs64;
  // posix_fadvise64：純快取提示（Diablo 開檔後呼叫，HANDOFF 2.128）；宿主無對應概念，no-op 回 0（POSIX：成功回 0）
  L.posix_fadvise64 = () => 0; L.posix_fadvise = () => 0; L.readahead = () => 0;

  // statfs64（wasm32 佈局：f_type 0 f_bsize 4 f_blocks 8 f_bfree 16 f_bavail 24 f_files 32
  // f_ffree 40 f_fsid 48 f_namelen 56 f_frsize 60 f_flags 64 f_spare 68..84）
  // Diablo 過了 ddraw shim 後查磁碟空間改走 fstatfs64（§2.121），缺了同樣整個 unix 側丟錯。
  const fillStatfs = (bufP, hostPath) => {
    const dv = w.dv();
    w.u8().fill(0, bufP, bufP + 96);
    let bsize = 4096, blocks = 0x400000, bfree = 0x200000;   // fallback 同 fillStatvfs
    try {
      if (hostPath && fs.statfsSync) {
        const s = fs.statfsSync(hostPath);
        if (s && s.bsize) { bsize = s.bsize; blocks = Number(s.blocks); bfree = Number(s.bavail); }
      }
    } catch (e) { /* 用 fallback */ }
    dv.setUint32(bufP + 0, 0x01021994, true);   // f_type = TMPFS_MAGIC（可寫的一般檔案系統）
    dv.setUint32(bufP + 4, bsize, true);        // f_bsize
    dv.setBigUint64(bufP + 8, BigInt(blocks), true);
    dv.setBigUint64(bufP + 16, BigInt(bfree), true);
    dv.setBigUint64(bufP + 24, BigInt(bfree), true);
    dv.setBigUint64(bufP + 32, BigInt(0x100000), true);   // f_files
    dv.setBigUint64(bufP + 40, BigInt(0x80000), true);    // f_ffree
    dv.setUint32(bufP + 56, 255, true);         // f_namelen
    dv.setUint32(bufP + 60, bsize, true);       // f_frsize（f_flags 64 維持 0＝可寫）
    return 0;
  };
  L.fstatfs64 = (fd, bufP) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    return fillStatfs(bufP, o.t === 'dir' ? hostOf(o.path) : null);
  };
  L.statfs64 = (pathP, bufP) => fillStatfs(bufP, hostOf(absOf(w.cstr(pathP))));
  L.fstatfs = L.fstatfs64; L.statfs = L.statfs64;

  // cdrom_DeviceIoControl（HANDOFF 2.125）：unix_min 的 NtDeviceIoControlFile 對 CD-ROM
  // 裝置呼叫此 host import（Wine ntdll/unix/cdrom.c 未編入 wasm）；此前未實作，客體
  // DeviceIoControl 直接丟錯、mcicda 開裝置失敗回 MCI 306。簽名比照 Wine unix_private.h：
  // (handle, event, apc, apc_user, iosb, code, in_buf, in_size, out_buf, out_size) -> NTSTATUS。
  // 資料來源是 worker_entry 掛載的虛擬光碟 plan（globalThis.__faVirtualCdrom，含 audioTracks
  // PCM）；沒有掛載時回 STATUS_NO_MEDIA_IN_DEVICE，不捏造光碟。未支援的 code 明確回
  // STATUS_NOT_SUPPORTED 並在 CDDBG 時 log，方便逐個補齊（play/seek/read raw 後續）。
  L.cdrom_DeviceIoControl = (handle, event, apc, apcUser, iosb, code, inBuf, inSize, outBuf, outSize) => {
    const dv = w.dv(); const u8 = w.u8();
    const STATUS_SUCCESS = 0, STATUS_NOT_SUPPORTED = 0xc00000bb, STATUS_NO_MEDIA = 0xc0000013,
      STATUS_BUFFER_TOO_SMALL = 0xc0000023, STATUS_INVALID_PARAMETER = 0xc000000d;
    const done = (st, info) => {
      if (iosb) { dv.setUint32(iosb, st >>> 0, true); dv.setUint32(iosb + 4, info >>> 0, true); }
      if (process.env.CDDBG) console.log('CDDBG ioctl code=0x' + (code >>> 0).toString(16) +
        ' in=' + inSize + ' out=' + outSize + ' -> 0x' + (st >>> 0).toString(16) + ' info=' + info);
      return st | 0;
    };
    const plan = globalThis.__faVirtualCdrom;
    if (!plan) return done(STATUS_NO_MEDIA, 0);
    const tracks = plan.audioTracks || [];
    // TOC 軌道表：track 1 = 資料軌（control 0x04），其後 audio 軌（control 0x00），
    // 最後 lead-out 0xAA。MSF 從 00:02:00（sector 150）起，audio 軌長依 PCM 位元組數
    // （44100 stereo s16le = 176400 B/s = 2352 B/sector）換算 sector。
    const tocEntries = () => cdToc(tracks);
    const putMsf = (off, sector) => {
      const f = sector % 75, s = Math.floor(sector / 75) % 60, m = Math.floor(sector / 4500);
      u8[off] = 0; u8[off + 1] = m; u8[off + 2] = s; u8[off + 3] = f;
    };
    const putTrack = (off, e) => {
      u8[off] = 0; u8[off + 1] = (1 << 4) | e.control;   // Adr=1, Control
      u8[off + 2] = e.number; u8[off + 3] = 0; putMsf(off + 4, e.sector);
    };
    // 播放狀態（HANDOFF 2.126）：PLAY_AUDIO_MSF 記錄起訖 sector 與宿主時間，
    // Q channel 依經過時間回目前位置／AudioStatus；PCM 本身由 RAW_READ 交給
    // mcicda 的 DirectSound 路徑，或在 PLAY 時統計 RMS/peak 存 plan.playStats。
    // 出口（HANDOFF 2.127）：PLAY/PAUSE/RESUME/STOP/SEEK 經 globalThis.__faCdAudioSink
    // 把 sector 區間 PCM（44100Hz s16le stereo）交給 worker_entry，由它分塊 post
    // {type:'cd_audio'} 給頁面 audio_host stream_queue；沒有 sink 時只統計不假裝出聲。
    const cdAudioSink = (action, extra) => {
      const sink = globalThis.__faCdAudioSink;
      if (typeof sink !== 'function') return;
      try { sink(Object.assign({ action }, extra || {})); }
      catch (e) { if (process.env.CDDBG) console.log('CDDBG sink error', action, String(e && e.message || e)); }
    };
    const rangePcm = (a, b) => cdRangePcm(tracks, a, b);
    const msfToSector = (m, s, f) => ((m * 60) + s) * 75 + f;
    const sectorPcm = (sector, dst, maxBytes) => {
      // 回傳寫入 dst 的 PCM 位元組數（該 sector 在 audio 軌內的部分，其餘補零由呼叫端處理）
      const entries = tocEntries();
      for (let i = 0; i < tracks.length; i++) {
        const start = entries[i + 1].sector, end = entries[i + 2].sector;
        if (sector >= start && sector < end && tracks[i].pcm) {
          const src = new Uint8Array(tracks[i].pcm.buffer || tracks[i].pcm, tracks[i].pcm.byteOffset || 0, tracks[i].pcm.byteLength);
          const off = (sector - start) * 2352;
          const n = Math.min(maxBytes, Math.max(0, src.byteLength - off));
          if (n > 0) u8.set(src.subarray(off, off + n), dst);
          return n;
        }
      }
      return 0;
    };
    const playStats = (fromSector, toSector) => {
      let sumSq = 0, peak = 0, nonzero = 0, samples = 0;
      const tmp = new Uint8Array(2352); const dvTmp = new DataView(tmp.buffer);
      for (let s = fromSector; s < toSector; s++) {
        tmp.fill(0);
        // sectorPcm 寫 guest memory；這裡改直接讀 track PCM 統計，避免動 guest buffer
        const entries = tocEntries();
        for (let i = 0; i < tracks.length; i++) {
          if (s >= entries[i + 1].sector && s < entries[i + 2].sector && tracks[i].pcm) {
            const src = new Uint8Array(tracks[i].pcm.buffer || tracks[i].pcm, tracks[i].pcm.byteOffset || 0, tracks[i].pcm.byteLength);
            const off = (s - entries[i + 1].sector) * 2352;
            tmp.set(src.subarray(off, Math.min(src.byteLength, off + 2352)));
          }
        }
        for (let i = 0; i < 2352; i += 2) {
          const v = dvTmp.getInt16(i, true); sumSq += v * v; samples++;
          const a = Math.abs(v); if (a > peak) peak = a; if (v) nonzero++;
        }
      }
      return { fromSector, toSector, samples, nonzero, peak,
        rms: samples ? Math.round(Math.sqrt(sumSq / samples) * 10) / 10 : 0 };
    };
    const curPlaySector = () => {
      const pl = plan.__play; if (!pl) return null;
      if (pl.state === 'paused') return pl.pausedSector;
      if (pl.state !== 'playing') return pl.endSector;
      const elapsed = (Date.now() - pl.startedAt) / 1000;
      const sec = pl.startSector + Math.floor(elapsed * 75);
      if (sec >= pl.endSector) { pl.state = 'stopped'; return pl.endSector; }
      return sec;
    };
    switch (code >>> 0) {
      case 0x24000: {   // IOCTL_CDROM_READ_TOC
        const entries = tocEntries();
        const need = 4 + entries.length * 8;
        if (!outBuf || outSize < 4) return done(STATUS_BUFFER_TOO_SMALL, 0);
        const n = Math.min(entries.length, Math.floor((outSize - 4) / 8));
        u8.fill(0, outBuf, outBuf + Math.min(outSize, need));
        const len = 2 + n * 8;
        u8[outBuf] = (len >> 8) & 0xff; u8[outBuf + 1] = len & 0xff;   // Length 大端序
        u8[outBuf + 2] = 1; u8[outBuf + 3] = entries[entries.length - 2].number;
        for (let i = 0; i < n; i++) putTrack(outBuf + 4 + i * 8, entries[i]);
        return done(STATUS_SUCCESS, 4 + n * 8);
      }
      case 0x24038: {   // IOCTL_CDROM_GET_LAST_SESSION
        const entries = tocEntries();
        if (!outBuf || outSize < 12) return done(STATUS_BUFFER_TOO_SMALL, 0);
        u8.fill(0, outBuf, outBuf + 12);
        u8[outBuf] = 0; u8[outBuf + 1] = 10;   // Length = 2 + 8
        u8[outBuf + 2] = 1; u8[outBuf + 3] = 1; // First/LastCompleteSession
        putTrack(outBuf + 4, entries[entries.length - 1]);
        return done(STATUS_SUCCESS, 12);
      }
      case 0x26000:   // IOCTL_CDROM_CHECK_VERIFY
        return done(STATUS_SUCCESS, 0);
      case 0x2402c: { // IOCTL_CDROM_READ_Q_CHANNEL：依播放狀態回位置（2.126）
        if (!outBuf || outSize < 16) return done(STATUS_BUFFER_TOO_SMALL, 0);
        u8.fill(0, outBuf, outBuf + 16);
        const entries = tocEntries();
        const pl = plan.__play;
        const curSector = curPlaySector();
        let cur = entries[0];
        if (curSector !== null) {
          for (const e of entries) if (curSector >= e.sector) cur = e;
          if (cur.number === 0xaa) cur = entries[entries.length - 2];
        } else if (entries.length > 2) cur = entries[1];
        const pos = curSector !== null ? curSector : cur.sector;
        // AudioStatus: 0x11 playing, 0x12 paused, 0x13 completed, 0x15 no status
        u8[outBuf + 1] = !pl ? 0x15 : pl.state === 'playing' ? 0x11 : pl.state === 'paused' ? 0x12 : 0x13;
        u8[outBuf + 5] = (1 << 4) | cur.control;
        u8[outBuf + 6] = cur.number; u8[outBuf + 7] = 1;   // TrackNumber, IndexNumber
        putMsf(outBuf + 8, pos); putMsf(outBuf + 12, Math.max(0, pos - cur.sector));
        return done(STATUS_SUCCESS, 16);
      }
      case 0x24018: { // IOCTL_CDROM_PLAY_AUDIO_MSF：in = StartingM/S/F, EndingM/S/F
        if (!inBuf || inSize < 6) return done(STATUS_INVALID_PARAMETER, 0);
        const from = msfToSector(u8[inBuf], u8[inBuf + 1], u8[inBuf + 2]);
        const to = msfToSector(u8[inBuf + 3], u8[inBuf + 4], u8[inBuf + 5]);
        if (to <= from) return done(STATUS_INVALID_PARAMETER, 0);
        plan.__play = { state: 'playing', startSector: from, endSector: to, startedAt: Date.now() };
        plan.playStats = playStats(from, to);
        cdAudioSink('play', { fromSector: from, toSector: to, pcm: rangePcm(from, to) });
        if (process.env.CDDBG) console.log('CDDBG play msf', from, '->', to, JSON.stringify(plan.playStats));
        return done(STATUS_SUCCESS, 0);
      }
      case 0x24004: { // IOCTL_CDROM_SEEK_AUDIO_MSF：in = M/S/F，定位為 paused
        if (!inBuf || inSize < 3) return done(STATUS_INVALID_PARAMETER, 0);
        const sec = msfToSector(u8[inBuf], u8[inBuf + 1], u8[inBuf + 2]);
        const entries = tocEntries();
        plan.__play = { state: 'paused', startSector: sec, pausedSector: sec,
          endSector: entries[entries.length - 1].sector, startedAt: Date.now() };
        return done(STATUS_SUCCESS, 0);
      }
      case 0x24008:   // IOCTL_CDROM_STOP_AUDIO
        if (plan.__play) plan.__play.state = 'stopped';
        cdAudioSink('stop');
        return done(STATUS_SUCCESS, 0);
      case 0x2400c: { // IOCTL_CDROM_PAUSE_AUDIO
        const sec = curPlaySector();
        if (plan.__play && plan.__play.state === 'playing') {
          plan.__play.state = 'paused'; plan.__play.pausedSector = sec;
          cdAudioSink('pause');
        }
        return done(STATUS_SUCCESS, 0);
      }
      case 0x24010: { // IOCTL_CDROM_RESUME_AUDIO
        const pl = plan.__play;
        if (pl && pl.state === 'paused') {
          pl.state = 'playing'; pl.startSector = pl.pausedSector; pl.startedAt = Date.now();
          if (pl.reload) { pl.reload = false; cdAudioSink('play', { fromSector: pl.startSector, toSector: pl.endSector, pcm: rangePcm(pl.startSector, pl.endSector) }); } else cdAudioSink('resume');   // reload＝剛讀過檔，頁面那邊是空的
        }
        return done(STATUS_SUCCESS, 0);
      }
      case 0x2403d: { // IOCTL_CDROM_RAW_READ：in = RAW_READ_INFO{DiskOffset i64, SectorCount u32, TrackMode u32}
        if (!inBuf || inSize < 16 || !outBuf) return done(STATUS_INVALID_PARAMETER, 0);
        const diskOffset = dv.getUint32(inBuf, true) + dv.getUint32(inBuf + 4, true) * 4294967296;
        const sectorCount = dv.getUint32(inBuf + 8, true);
        // mcicda 以 (frame - firstTrackFrame) << 11 為 DiskOffset；firstTrack 在 sector 150
        const firstSector = Math.floor(diskOffset / 2048) + 150;
        const want = sectorCount * 2352;
        if (outSize < want) return done(STATUS_BUFFER_TOO_SMALL, 0);
        u8.fill(0, outBuf, outBuf + want);
        let filled = 0;
        for (let i = 0; i < sectorCount; i++)
          filled += sectorPcm(firstSector + i, outBuf + i * 2352, 2352);
        if (process.env.CDDBG) console.log('CDDBG raw_read sector', firstSector, 'count', sectorCount, 'pcmBytes', filled);
        return done(STATUS_SUCCESS, want);
      }
      case 0x2d4808:  // IOCTL_STORAGE_EJECT_MEDIA
      case 0x2d480c:  // IOCTL_STORAGE_LOAD_MEDIA（虛擬光碟：接受但不卸載 plan，檔案 overlay 不變）
        return done(STATUS_SUCCESS, 0);
      default:
        return done(STATUS_NOT_SUPPORTED, 0);
    }
  };

  // ---- 開啟／目錄 ----
  // 覆蓋層的開啟：唯讀；目錄回 dir fd；檔案回 ovl fd（含位置，read 依 provider 按需讀取）
  const ovlOpen = (abs, oh, flags) => {
    // 可寫 overlay（§2.160，app 目錄 /.wine-exe）：寫入／建立改落宿主 COW 副本（HOST_ROOT 之下同路徑），
    // 之後讀取優先看副本；overlay 原檔不動。唯讀 overlay（system32／光碟／字型）維持 EACCES。
    if (oh.ov.writable) {
      const hp = hostOf(abs);
      const wantWrite = (flags & 3) !== 0 || (flags & O.CREAT);
      const hostExists = fs.existsSync(hp);
      if (wantWrite || hostExists) {
        if ((flags & O.EXCL) && (flags & O.CREAT) && (hostExists || (!oh.ov.whiteouts.has(oh.rel) && oh.ov.stat(oh.rel)))) { setErr(EEXIST); return -1; }
        try {
          fs.mkdirSync(path.dirname(hp), { recursive: true });
          if (!hostExists && !(flags & O.TRUNC) && !oh.ov.whiteouts.has(oh.rel)) {
            const st0 = oh.ov.stat(oh.rel);
            if (st0 && !st0.isDirectory) fs.writeFileSync(hp, Buffer.from(oh.ov.read(oh.rel, 0, st0.size)));  // COW 種子：原內容複製一份再改
          }
          if (!wantWrite && !fs.existsSync(hp)) { setErr(ENOENT); return -1; }
          if (fs.existsSync(hp) && fs.statSync(hp).isDirectory()) { const fd = w.nextFd++; w.fds.set(fd, { t: 'dir', path: abs }); return fd; }
          const acc = flags & 3, app = (flags & O.APPEND) !== 0, trunc = (flags & O.TRUNC) !== 0;
          const mode = acc === 0 ? 'r' : app ? 'a+' : (trunc || !fs.existsSync(hp)) ? 'w+' : 'r+';
          const hfd = fs.openSync(hp, mode);
          hpos.set(hfd, app ? fs.fstatSync(hfd).size : 0);
          oh.ov.whiteouts.delete(oh.rel);
          const fd = w.nextFd++; w.fds.set(fd, { t: 'host', hfd });
          return fd;
        } catch (e) { setErr(e.code === 'EACCES' || e.code === 'EPERM' ? EACCES : EINVAL); return -1; }
      }
      if (oh.ov.whiteouts.has(oh.rel)) { setErr(ENOENT); return -1; }
    }
    if ((flags & 3) !== 0 || (flags & O.CREAT)) { setErr(EACCES); return -1; }
    const st = oh.ov.stat(oh.rel);
    if (process.env.OVLDBG) console.log('OVLDBG open ' + abs + ' -> ' + (st ? st.size : 'ENOENT'));
    if (!st) { setErr(ENOENT); return -1; }
    const fd = w.nextFd++;
    w.fds.set(fd, st.isDirectory ? { t: 'dir', path: abs } : { t: 'ovl', rel: oh.rel, size: st.size, pos: 0, ov: oh.ov, ino: ovlIno(oh) });
    return fd;
  };
  L.open64 = (pathP, flags) => {
    const abs = followAll(absOf(w.cstr(pathP)));
    // PCM 出口（HANDOFF 2.167）：dsound shim 以 NtCreateFile 開
    // C:\\wasm-audio.pcm 寫 framed PCM record（WAP1 header+PCM）；
    // 在此攔截成 audio fd，不落盤，write 時解析 record 送 __faPcmSink。
    if (abs.endsWith('/wasm-audio.pcm') && (flags & 3) !== 0) {
      const fd = w.nextFd++; w.fds.set(fd, { t: 'audio', buf: new Uint8Array(0) }); return fd;
    }
    if (process.env.OPENDBG) console.log('OPEN64', abs, 'flags=0x' + flags.toString(16), 'vcwd=' + w.vcwd);
    const oh = ovlRel(abs);
    if (oh !== null) return ovlOpen(abs, oh, flags);
    const hp = hostOf(abs);
    if (fs.existsSync(hp) && fs.statSync(hp).isDirectory()) { const fd = w.nextFd++; w.fds.set(fd, { t: 'dir', path: abs }); return fd; }
    const acc = flags & 3;
    const creat = (flags & O.CREAT) !== 0, trunc = (flags & O.TRUNC) !== 0, app = (flags & O.APPEND) !== 0, excl = (flags & O.EXCL) !== 0;
    try {
      if (excl && creat && fs.existsSync(hp)) { setErr(EEXIST); return -1; }
      if (!creat && !fs.existsSync(hp)) { setErr(ENOENT); return -1; }
      // O_RDWR 等可讀寫開啟需保留讀取能力（mmap64 會讀取）：使用 r+／w+／a+，而非僅寫入的 w／a
      let mode;
      if (acc === 0) mode = 'r';
      else if (app) mode = 'a+';
      else if (trunc || !fs.existsSync(hp)) mode = 'w+';
      else mode = 'r+';
      const hfd = fs.openSync(hp, mode);
      hpos.set(hfd, app ? fs.fstatSync(hfd).size : 0);   // 檔案位置以宿主 fd 為單位（dup 出來的 fd 共用，與 POSIX 相同）
      const fd = w.nextFd++; w.fds.set(fd, { t: 'host', hfd });
      if (process.env.OPENDBG) console.log('  -> fd', fd, 'hfd', hfd);
      return fd;
    } catch (e) { setErr(e.code === 'EACCES' || e.code === 'EPERM' ? EACCES : EINVAL); return -1; }
  };
  L.open = L.open64;
  L.chdir = (pathP) => {
    const abs = absOf(w.cstr(pathP));
    const hp = hostOf(abs);
    if (!fs.existsSync(hp) && w.mkdirOnChdir && w.mkdirOnChdir(abs)) fs.mkdirSync(hp, { recursive: true });
    if (!fs.existsSync(hp) || !fs.statSync(hp).isDirectory()) { setErr(ENOENT); return -1; }
    w.vcwd = abs; return 0;
  };
  L.fchdir = (fd) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'dir') { setErr(EBADF); return -1; }
    w.vcwd = o.path; return 0;
  };
  L.getcwd = (bufP, size) => {
    const s = Buffer.from(w.vcwd + '\0', 'utf8');
    if (s.length > size) { setErr(34); return 0; }
    w.putBytes(bufP, s); return bufP;
  };
  L.mkdir = (pathP) => {
    const abs = absOf(w.cstr(pathP)), oh = ovlRel(abs);
    if (oh && oh.ov.writable) { if (!fs.existsSync(hostOf(abs)) && !oh.ov.whiteouts.has(oh.rel) && oh.ov.stat(oh.rel)) { setErr(EEXIST); return -1; } oh.ov.whiteouts.delete(oh.rel); }
    try { const hp = hostOf(abs); fs.mkdirSync(path.dirname(hp), { recursive: true }); fs.mkdirSync(hp); return 0; }
    catch (e) { setErr(e.code === 'EEXIST' ? EEXIST : ENOENT); return -1; }
  };
  L.access = (pathP) => {
    const abs = absOf(w.cstr(pathP));
    if (w.accessOverride) { const r = w.accessOverride(abs); if (r !== undefined) return r; }
    const ah = ovlRel(abs);
    if (ah !== null) {
      if (ah.ov.writable && fs.existsSync(hostOf(abs))) return 0;
      if (ah.ov.writable && ah.ov.whiteouts.has(ah.rel)) { setErr(ENOENT); return -1; }
      if (ah.ov.stat(ah.rel)) return 0; setErr(ENOENT); return -1;
    }
    if (fs.existsSync(hostOf(abs))) return 0;
    setErr(ENOENT); return -1;
  };
  L.realpath = (pathP, resP) => {
    const abs = absOf(w.cstr(pathP));
    const hp = hostOf(abs);
    const oh = ovlRel(abs);   // 只在覆蓋層裡的子資料夾還沒有本機副本：也算存在，否則伺服端沒有檔名可用，刪除與改名都做不成
    if (!fs.existsSync(hp) && !fs.existsSync(path.dirname(hp)) && !(oh && !oh.ov.whiteouts.has(oh.rel) && oh.ov.stat(oh.rel))) { setErr(ENOENT); return 0; }
    const dst = resP || w.malloc(abs.length + 1);
    w.putBytes(dst, Buffer.from(abs + '\0', 'utf8'));
    return dst;
  };
  // symlink：Windows 上建立符號連結需要權限；記入虛擬表並回 0（路徑解析尚未跟隨此表，見 PLAN §18）
  w.symlinks = w.symlinks || new Map();
  L.symlink = (targetP, linkP) => {
    const link = absOf(w.cstr(linkP));
    if (w.symlinks.has(link)) { setErr(EEXIST); return -1; }
    w.symlinks.set(link, w.cstr(targetP)); return 0;
  };
  L.readlink = (pathP, buf, size) => {
    const t = w.symlinks && w.symlinks.get(absOf(w.cstr(pathP)));
    if (t === undefined) { setErr(ENOENT); return -1; }
    const b = Buffer.from(t, 'utf8'); const n = Math.min(b.length, size);
    w.putBytes(buf, Uint8Array.from(b.subarray(0, n))); return n;
  };
  L.unlink = (pathP) => {
    const abs = absOf(w.cstr(pathP)); const oh = ovlRel(abs);
    try { fs.unlinkSync(hostOf(abs)); if (oh && oh.ov.writable && oh.ov.stat(oh.rel)) oh.ov.whiteouts.add(oh.rel); return 0; }
    catch (e) {
      if (oh && oh.ov.writable && !oh.ov.whiteouts.has(oh.rel) && oh.ov.stat(oh.rel)) { oh.ov.whiteouts.add(oh.rel); return 0; }
      setErr(ENOENT); return -1;
    }
  };
  // 可寫覆蓋層的資料夾內容（覆蓋層＋本機副本－已刪除）；null＝沒有這個資料夾
  const ovlNames = (oh, abs) => {
    let host = null; try { host = fs.readdirSync(hostOf(abs)); } catch (e) { /* 還沒有本機副本 */ }
    const base = oh.ov.whiteouts.has(oh.rel) ? null : oh.ov.list(oh.rel); if (!host && !base) return null;
    return [...new Set([...(base || []).filter((n) => !oh.ov.whiteouts.has(oh.rel ? oh.rel + '/' + n : n)), ...(host || [])])];
  };
  L.rmdir = (pathP) => {
    const abs = absOf(w.cstr(pathP)), oh = ovlRel(abs), hp = hostOf(abs);
    try {
      if (!oh || !oh.ov.writable) { fs.rmdirSync(hp); return 0; }
      const names = ovlNames(oh, abs); if (!names) { setErr(ENOENT); return -1; }
      if (names.length) { setErr(ENOTEMPTY); return -1; }
      if (fs.existsSync(hp)) fs.rmdirSync(hp); if (oh.ov.stat(oh.rel)) oh.ov.whiteouts.add(oh.rel); return 0;
    } catch (e) { setErr(e.code === 'ENOTEMPTY' ? ENOTEMPTY : e.code === 'ENOTDIR' ? ENOTDIR : ENOENT); return -1; }
  };
  L.link = () => { setErr(EACCES); return -1; };   // 不支援硬連結
  // 改名覆蓋層裡的資料夾：先把底下還沒有本機副本的檔案複製過來（上限 256 MB），改名後把舊位置逐一標成已刪除
  const pullDir = (oh, abs) => {
    const gone = []; let total = 0;
    const walk = (rel, at) => {
      gone.push(rel); fs.mkdirSync(hostOf(at), { recursive: true });
      for (const n of ovlNames({ ov: oh.ov, rel }, at) || []) {
        const r = rel + '/' + n, p = at + '/' + n, st = oh.ov.whiteouts.has(r) ? null : oh.ov.stat(r);
        if (fs.existsSync(hostOf(p)) ? fs.statSync(hostOf(p)).isDirectory() : st && st.isDirectory) { walk(r, p); continue; }
        if (st) { gone.push(r); if (!fs.existsSync(hostOf(p))) { if ((total += st.size) > 256 * 1048576) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); fs.writeFileSync(hostOf(p), Buffer.from(oh.ov.read(r, 0, st.size))); } }
      }
    };
    walk(oh.rel, abs); return gone;
  };
  L.rename = (aP, bP) => {
    const a = absOf(w.cstr(aP)), b = absOf(w.cstr(bP));
    try {
      const oh = ovlRel(a); let gone = null; const base = oh && oh.ov.writable && !oh.ov.whiteouts.has(oh.rel) ? oh.ov.stat(oh.rel) : null;
      if (base && base.isDirectory) gone = pullDir(oh, a);
      if (oh && oh.ov.writable && !fs.existsSync(hostOf(a)) && !oh.ov.whiteouts.has(oh.rel)) {
        const st0 = oh.ov.stat(oh.rel);
        if (st0 && !st0.isDirectory) { fs.mkdirSync(path.dirname(hostOf(a)), { recursive: true }); fs.writeFileSync(hostOf(a), Buffer.from(oh.ov.read(oh.rel, 0, st0.size))); }
      }
      fs.mkdirSync(path.dirname(hostOf(b)), { recursive: true });
      fs.renameSync(hostOf(a), hostOf(b));
      const bh = ovlRel(b); if (bh && bh.ov.writable) bh.ov.whiteouts.delete(bh.rel);
      if (oh && oh.ov.writable && oh.ov.stat(oh.rel)) oh.ov.whiteouts.add(oh.rel);
      if (gone) for (const r of gone) if (oh.ov.stat(r)) oh.ov.whiteouts.add(r);
      return 0;
    } catch (e) { setErr(e.code === 'EXDEV' ? EXDEV : ENOENT); return -1; }
  };

  // ---- fd 操作（統一表）----
  L.close = (fd) => {
    if (process.env.OPENDBG && w.fds.get(fd) && w.fds.get(fd).t === 'host') console.log('CLOSE', fd);
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t === 'host') { fs.closeSync(o.hfd); if (w.overlays && w.overlays.onHostClose) w.overlays.onHostClose(); }   // 關檔時把寫過的內容送回掛載／永久保存（mount_provider.js，有節流）
    w.fds.delete(fd); return 0;
  };
  L.write = (fd, bufP, n) => {
    const data = w.bytes(bufP, n);
    if (process.env.FDBG && (fd === 2 || fd === 1) && !w.fds.get(fd)) { process.stderr.write(Buffer.from(data)); return n; }
    if (process.env.POLLDBG && w.fds.get(fd) && w.fds.get(fd).t === 'pipe_w') console.log('WAKE', fd, Buffer.from(data).toString('hex'));
    const o = w.fds.get(fd);
    if (o) {
      if (o.t === 'audio') {
        // framed record 解析（HANDOFF 2.167）：20-byte header
        // 'WAP1' + rate u32 + channels u16 + bits u16 + bytes u32 + reserved，
        // 後接 PCM；record 可跨 write 切割，殘段留在 o.buf。
        const merged = new Uint8Array(o.buf.length + data.length);
        merged.set(o.buf); merged.set(data, o.buf.length);
        let off = 0;
        while (merged.length - off >= 20) {
          if (!(merged[off] === 0x57 && merged[off + 1] === 0x41 && merged[off + 2] === 0x50 && merged[off + 3] === 0x31)) { off++; continue; }
          const dvA = new DataView(merged.buffer, merged.byteOffset + off, 20);
          const rate = dvA.getUint32(4, true), channels = dvA.getUint16(8, true),
            bits = dvA.getUint16(10, true), len = dvA.getUint32(12, true),
            reserved = dvA.getUint32(16, true), // bit31|bit30 一次性音效|(vol+10000)<<16|buffer id (2.192); old shim: plain id；bytes=0 是結束紀錄
            stream = reserved & 0xFFFF,
            volume = (reserved & 0x80000000) ? ((reserved >>> 16) & 0x3FFF) - 10000 : null;
          if (merged.length - off - 20 < len) break;
          const sink = globalThis.__faPcmSink;
          if (typeof sink === 'function') {
            try { sink(len ? { rate, channels, bits, stream, volume, once: (reserved & 0xC0000000) === (0xC0000000 | 0), pcm: merged.slice(off + 20, off + 20 + len) } : { end: channels, stream }); } catch (e) { /* sink 錯誤不擋客體 */ }
          }
          off += 20 + len;
        }
        o.buf = merged.slice(off);
        return n;
      }
      if (o.t === 'capture') { for (let i = 0; i < data.length; i++) o.buf.push(data[i]); if (o.onData) o.onData(Uint8Array.from(data)); return n; }
      if (o.t === 'pipe_w') {
        // §2.163 新執行緒的 request pipe 是一般 pipe（主執行緒在 pthread_create 前建立、寫端交給新執行緒），
        // 不像主執行緒的 request fd（握手時登記為 'req'）。以首寫入的 request header（64B、code 合法）辨識後
        // 整條串流改走 onRequest dispatch；回覆由 dispatch 依 init_thread 的 reply_fd 寫回該執行緒的 reply pipe。
        if (process.env.WINE_COOP_PTHREAD && w.onRequest && (o.reqStream || (n === 64 && data.length === 64 && (data[0] | (data[1] << 8)) < 400 && data[2] === 0 && data[3] === 0))) {
          o.reqStream = true; w.onRequest(data); return n;
        }
        if (process.env.WINE_COOP_DEBUG && n === 16) console.log('COOPWAKEWRITE fd=' + fd + ' qlen=' + o.q.buf.length + ' data=' + Buffer.from(data).toString('hex'));
        for (let i = 0; i < data.length; i++) o.q.buf.push(data[i]); return n;
      }
      if (o.t === 'host') { const p = hpos.has(o.hfd) ? hpos.get(o.hfd) : null; const k = fs.writeSync(o.hfd, data, 0, data.length, p); if (p !== null) hpos.set(o.hfd, p + k); return k; }
      if (o.t === 'req') { if (!w.onRequest) throw new Error('寫入請求 fd 但未設定傳輸'); w.onRequest(data); return n; }
      setErr(EBADF); return -1;
    }
    if (fd === 1 || fd === 2) { w.stderr.push(Buffer.from(data).toString('latin1')); if (fd === 2) process.stderr.write(Buffer.from(data)); return n; }
    setErr(EBADF); return -1;
  };
  L.writev = (fd, iovP, cnt) => {
    let t = 0;
    for (let i = 0; i < cnt; i++) t += L.write(fd, w.rd32(iovP + 8 * i), w.rd32(iovP + 8 * i + 4));
    return t;
  };
  // 字串／記憶體（與 glibc、ISO C 同語意）：字型路徑（FreeType、win32u 的字型登錄）會用到；之前這些匯入沒有實作。
  L.strncpy = (dst, src, n) => {
    const u = w.u8(); let i = 0;
    for (; i < n && u[src + i]; i++) u[dst + i] = u[src + i];
    for (; i < n; i++) u[dst + i] = 0;
    return dst;
  };
  L.memchr = (s, c, n) => { const u = w.u8(); for (let i = 0; i < n; i++) if (u[s + i] === (c & 0xff)) return s + i; return 0; };
  L.htons = (x) => ((x & 0xff) << 8) | ((x >> 8) & 0xff);
  // strtol(nptr, endptr, base)：空白、正負號、base 0＝自動（0x 為 16 進、0 開頭為 8 進）；無數字時 endptr＝nptr
  L.strtol = (sp, endP, base) => {
    const u = w.u8(); let p = sp;
    while (u[p] === 0x20 || (u[p] >= 0x09 && u[p] <= 0x0d)) p++;
    let neg = false;
    if (u[p] === 0x2b || u[p] === 0x2d) { neg = u[p] === 0x2d; p++; }
    if ((base === 0 || base === 16) && u[p] === 0x30 && (u[p + 1] | 0x20) === 0x78) { base = 16; p += 2; }
    else if (base === 0) base = u[p] === 0x30 ? 8 : 10;
    const digit = (ch) => (ch >= 0x30 && ch <= 0x39) ? ch - 0x30 : ((ch | 0x20) >= 0x61 && (ch | 0x20) <= 0x7a) ? (ch | 0x20) - 0x61 + 10 : 99;
    let v = 0, any = false;
    for (let d; (d = digit(u[p])) < base; p++) { v = v * base + d; any = true; }
    if (endP) w.dv().setUint32(endP, any ? p : sp, true);
    return neg ? -v : v;
  };
  // lseek／lseek64（SEEK_SET=0、SEEK_CUR=1、SEEK_END=2）：覆蓋層檔（ovl）與宿主檔（host）。
  // 之前這兩個匯入完全沒有實作（unix_min 的匯入清單有 lseek64；FreeType 的 FT_Stream_Open 會呼叫 lseek 才暴露）。
  // lseek64 的 off64_t 與回傳值在 wasm 是 i64（JS 端為 BigInt）；lseek 是 32 位元 off_t（ILP32）。
  const lseekImpl = (fd, off, whence) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t !== 'ovl' && o.t !== 'host') { setErr(ESPIPE); return -1; }
    const cur = o.t === 'ovl' ? o.pos : (hpos.has(o.hfd) ? hpos.get(o.hfd) : 0);
    const size = o.t === 'ovl' ? o.size : fs.fstatSync(o.hfd).size;
    const base = whence === 0 ? 0 : whence === 1 ? cur : whence === 2 ? size : -1;
    if (base < 0) { setErr(EINVAL); return -1; }
    const np = base + Number(off);
    if (np < 0) { setErr(EINVAL); return -1; }
    if (o.t === 'ovl') o.pos = np; else hpos.set(o.hfd, np);
    return np;
  };
  L.lseek = (fd, off, whence) => lseekImpl(fd, off, whence);
  L.lseek64 = (fd, off, whence) => BigInt(lseekImpl(fd, off, whence));

  L.read = (fd, bufP, n) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t === 'host') {
      const tmp = Buffer.alloc(n);
      // o.pos：lseek 設定的位置（未設定時用宿主 fd 的目前位置，與原本相同）
      const p = hpos.has(o.hfd) ? hpos.get(o.hfd) : null;
      const got = fs.readSync(o.hfd, tmp, 0, n, p);
      if (p !== null) hpos.set(o.hfd, p + got);
      w.putBytes(bufP, tmp.subarray(0, got)); return got;
    }
    if (o.t === 'ovl') { const b = o.ov.read(o.rel, o.pos, n); o.pos += b.length; w.putBytes(bufP, b); return b.length; }
    if (o.t === 'pipe_r') {
      let pipeWaitStart = 0;   // §2.201 STALLEND 計時起點（原 coopWaitStart 在下方 if 區塊內，區塊外引用即 ReferenceError）
      if (o.q.buf.length === 0 && w.srvRef && w.srvRef.exp.wsrv_poll) {
        // 客體在等伺服端喚醒（select 逾時、視窗計時器…）：代替伺服端的主迴圈推進時間，到期的計時器會把回覆寫進這條管線
        // 睡到下一個計時器：有 SharedArrayBuffer（跨來源隔離）用 Atomics.wait；沒有就忙等（Worker 裡 Atomics.wait 也要求 SAB）
        let sab = null; try { sab = new Int32Array(new SharedArrayBuffer(4)); } catch (_) { sab = null; }
        const coopWaitStart = Date.now(); pipeWaitStart = coopWaitStart;   // §2.163 協作式執行緒阻塞讓出計時
        // §2.234 Atomics.wait 在 Windows 粒度約 15.6ms（實測 1/3/5/10ms 全睡 15-16ms），
        // 小睡改忙等才準（env WINE_HOST_SLEEP_BUSY_MS，預設 0=不變，A/B 量測用）。
        // 程式有背景執行緒（音樂解碼等）時短睡眠改忙等：睡 1 毫秒實際睡約 15.6 毫秒，整個行程停住，背景執行緒沒跑到、
        // 主執行緒的節拍也過頭（天地劫開音樂 9 → 25 張/秒）。單執行緒的閒置程式照舊睡覺，不多吃處理器。
        const spinMs = () => (process.env.WINE_HOST_SLEEP_BUSY_MS !== undefined ? +process.env.WINE_HOST_SLEEP_BUSY_MS : typeof __wineCoopAlive === 'function' && __wineCoopAlive() ? 16 : 0);
        const sleepMs = (ms) => { if (ms <= spinMs()) { const t1 = performance.now() + ms; while (performance.now() < t1) { /* 忙等 */ } } else if (sab) Atomics.wait(sab, 0, 0, ms); else { const t1 = Date.now() + ms; while (Date.now() < t1) { /* 忙等 */ } } };
        let coopSpin = 0;   // §2.199 連續「coop 有進展不睡 timer」圈數（有界防餓死）
        let stallLastTrace = 0;   // §2.200 WINE_STALL_TRACE 長等待窗口取樣節流
        if (!globalThis.__wineT0) globalThis.__wineT0 = Date.now();
        for (let i = 0; i < 200000 && o.q.buf.length === 0; i++) {
          // 牆鐘截止（取樣器設定 __wineWallDeadline，毫秒）：客體等伺服端回覆（沒有計時器、沒有輸入）時，這個迴圈會一直等。
          // 超過截止就丟出可辨識的 DeadlineError，讓取樣器收尾並記錄卡住的現場（沒有設定就不檢查）。
          if (typeof __wineWallDeadline !== 'undefined' && Date.now() > __wineWallDeadline) {
            const lastReq = w.srvRef ? w.srvRef.lastReqCode : undefined;
            const e = new Error('DeadlineError：牆鐘截止時客體仍在等待伺服端回覆（read 空管線，最近請求索引 ' + lastReq + '）');
            e.name = 'DeadlineError'; e.lastReqCode = lastReq; e.pipeFd = fd; throw e;
          }
          // 腳本輸入鉤子（§2.160，sampler 設定）：客體阻塞在 GetMessage 等待時 JS 執行緒被 host 等待迴圈佔住，
          // sampler 的 setTimeout 不會觸發，預定截圖／按鍵全被吞掉；等待迴圈每圈呼叫鉤子補送到期事件（截圖也在此拍）。
          if (typeof __wineScriptHook === 'function') { __wineScriptHook(); while (w.srvRef.inputPending()) w.srvRef.feedInput(); if (o.q.buf.length) break; }
          // §2.163 協作式執行緒鉤子：客體阻塞等伺服端回覆時跑其他 guest 執行緒的切片（m0_run.js 設定；未設定 no-op）
          let coopRan = false;
          if (typeof __wineCoopHook === 'function') { coopRan = __wineCoopHook(true) === true; if (process.env.WINE_COOP_DEBUG && !(typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning)) console.log('COOPMAINWAIT fd=' + fd + ' qlen=' + o.q.buf.length); if (o.q.buf.length) break; }
          const live = w.srvRef.live;
          if (live) {   // 即時輸入：等待期間到達的事件直接送進伺服端，客體隨即被喚醒
            for (const e of live.drain()) w.srvRef.inputEvents.push(e);
            while (w.srvRef.inputPending()) w.srvRef.feedInput();
            if (o.q.buf.length) break;
          }
          const ms = w.srvRef.poll(); if (process.env.POLLDBG && (i < 3 || i % 20 === 0) && i < 200) console.log('POLL', i, ms, o.q.buf.length);
          // §2.200 stall 窗口儀器化（env WINE_STALL_TRACE）：主執行緒 pipe 等待超過 250ms 時
          // 每 250ms 印 fd/qlen/poll timer/lastReq/lastSys/coopRan/spin 與 coop 執行緒快照，
          // 回答 §2.199 約 46 秒 refill stall 期間主執行緒到底在等什麼（或根本沒在 pipe 等）。
          if (process.env.WINE_STALL_TRACE && !(typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning)) {
            const nowMs = Date.now(), waited = nowMs - coopWaitStart;
            if (waited >= 250 && nowMs - stallLastTrace >= 250) {
              stallLastTrace = nowMs;
              console.log('STALLTRACE t=' + ((nowMs - globalThis.__wineT0) / 1000).toFixed(2) +
                ' waited=' + waited + ' fd=' + fd + ' qlen=' + o.q.buf.length + ' pollMs=' + ms +
                ' lastReq=' + (w.srvRef ? w.srvRef.lastReqCode : '-') +
                ' lastSys=' + globalThis.__mainLastSys + ' coopRan=' + coopRan + ' spin=' + coopSpin +
                ' coop=[' + (typeof __wineCoopState === 'function' ? __wineCoopState() : '-') + ']');
            }
          }
          // §2.163 協作式執行緒自己阻塞等 reply 超過 50ms 且 reply 未到：丟 CoopYield 讓排程器切回主執行緒，
          // 之後以 trap 快照重播 syscall。主執行緒的等待不走此路（__wineCoopRunning 只在執行緒切片內為真）。
          // §2.169：計時起點取 min(本次等待開始, coop slice 開始)。Diablo+dsound 的 winmm driver
          // 在 SleepConditionVariableCS/RtlWaitOnAddress 以約 30ms timeout 反覆 NtWaitForAlertByThreadId，
          // 每次等待都未滿 50ms 就逾時返回、guest 迴圈重等，300k 指令 slice 因此佔住 JS 執行緒 31.56 秒
          // （1024 次等待）餓死主執行緒。以 slice 牆鐘計時，累積等待一過門檻就在下一次等待入口 yield。
          // §2.195：無限等待（timeoutPtr=NULL）立即 yield，不等 50ms。Diablo Storm 音效執行緒
          // 每處理完一個命令就 set done event 再無限等 event164；舊版在 host read 迴圈坐滿
          // 50ms CoopYield 門檻才切回主執行緒，每 cycle 白耗約 45ms（cycle 中位 86ms、
          // coop slice 約 62ms），load 階段主執行緒逐命令同步送音效、present 停在黑畫面。
          // 無限等待只有事件能喚醒、主執行緒必須先跑才能 set 事件，坐等只剩 poll 計時器；
          // 立即 yield 後 cycle 中位 6ms、slice 2-7ms，Diablo 帶聲進 Tristram（§2.195）。
          // 有限 timeout 保持 50ms 規則（winmm 30ms 週期等待靠逾時返回，立即 yield＋
          // pendingYield 500ms 節流會讓它永遠等不到逾時）；wake 落入 waitQ 仍繞過節流。
          // §2.234 有限等待 yield 門檻可調：WINE_COOP_YIELD_MS（預設 50ms 不變）。
          // fade 步進時主執行緒 Delay 約 13ms，coop slice 坐滿 50ms 會把每步拉長；A/B 量測用。
          // §2.235 A/B 結論：YIELD=10＋PENDING=50 會卡死進度（winmm 約 30ms 有限等待被提前 yield＋節流，
          // guest 只跑 17.66 秒、esc 39、未進 class）；YIELD=35 單獨 fade gap/town 秒/幀與 baseline 同在負載漂移內、無改善。
          // 勿把 YIELD 降到 winmm 等待週期以下；fade stall 下一槓桿是 coop hook 40ms 節流（m0_run）/slice 預算，不是 yield 門檻。
          const coopInfWait = (() => {
            try {
              const tr = globalThis.__coopTrap;
              if (!tr || !tr.name) return false;
              const esp = tr.S[4] >>> 0;
              const off = tr.name === 'NtWaitForMultipleObjects' ? 24
                : tr.name === 'NtWaitForSingleObject' ? 16
                : tr.name === 'NtWaitForAlertByThreadId' ? 12 : 0;
              return !!off && w.dv().getUint32(esp + off, true) === 0;
            } catch (_) { return false; }
          })();
          if (typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning && o.q.buf.length === 0 && (coopInfWait || Date.now() - Math.min(coopWaitStart, (typeof __wineCoopSliceStart !== 'undefined' && __wineCoopSliceStart) || coopWaitStart) > (+(process.env.WINE_COOP_YIELD_MS || 1)))) {
            const e = new Error('CoopYield'); e.name = 'CoopYield'; throw e;
          }
          if (o.q.buf.length) break;
          // 協作執行緒的有限時間等待：回覆要等伺服端計時器到期時不在這裡睡（整個行程會一起停住，Diablo II 遊戲內
          // 每次約 30 毫秒），讓出給其他執行緒；到期回覆由排程器推進伺服端後送達。WINE_COOP_TIMED_YIELD=0 關閉。
          if (ms > 0 && typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning && process.env.WINE_COOP_TIMED_YIELD !== '0') {
            const e = new Error('CoopYield'); e.name = 'CoopYield'; e.timed = true; throw e;
          }
          // 量測用閒置鉤子（取樣器設定 __wineIdleHook，沒設定就不呼叫）：客體閒置等待（管線空、無計時器前後）時通知，取樣器可丟出例外以事件結束
          if (typeof __wineIdleHook === 'function') __wineIdleHook(w.srvRef.lastReqCode, ms);
          // §2.199 coop slice 有進展且 reply 未到：不睡到下一個 server timer，立刻跑下一個 slice
          // （round-robin 其他執行緒）。舊版每圈一個 slice 後 sleepMs(timer)，一幀需多個 slice
          // （Storm/winmm/dsound）時每 slice 間插入 timer 睡眠，Diablo 帶聲幀間隔雙峰 0.05/0.14 秒
          // （§2.198 A/B：帶聲 median 0.104 vs 無聲 0.065 秒/幀）。有界 16 圈防餓死 script hook／
          // 輸入（每圈頂端照跑 script/live feed）；coop 無 runnable（hook 回 false，含 pendingYield
          // 500ms 節流）或圈數用完才照舊睡 timer／結束等待。
          if (coopRan && coopSpin < 16) {
            coopSpin++;
            if (process.env.WINE_COOP_DEBUG && ((globalThis.__wineCoopSpinTotal = (globalThis.__wineCoopSpinTotal || 0) + 1) % 500) === 0) console.log('COOPSPIN total=' + globalThis.__wineCoopSpinTotal);
            continue;
          }
          coopSpin = 0;
          // 沒有計時器＝伺服端沒有後續事件：若腳本還有輸入事件，送出下一個（客體閒置等待輸入）；否則照舊結束等待
          if (live && live.wait) { if (ms !== 0) { live.wait(ms < 0 ? 1000 : Math.min(ms, 1000)); if (ms < 0) i--; } continue; }
          if (ms < 0) { if (w.srvRef.inputPending && w.srvRef.inputPending() && w.srvRef.feedInput()) continue; break; }
          if (ms > 0) {
            // 有協作執行緒在休眠時只睡到它該醒的時間（下一圈由 coop 鉤子跑它）；執行緒內的等待不受此限。
            const wake = (typeof __wineCoopNextWake === 'function' && !(typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning)) ? __wineCoopNextWake() : Infinity;
            sleepMs(Math.max(1, Math.min(ms, 1000, wake)));
          }
        }
      }
      if (process.env.WINE_STALL_TRACE && pipeWaitStart && Date.now() - pipeWaitStart >= 250 &&
          !(typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning))
        console.log('STALLEND t=' + ((Date.now() - globalThis.__wineT0) / 1000).toFixed(2) +
          ' dur=' + (Date.now() - pipeWaitStart) + ' fd=' + fd + ' qlen=' + o.q.buf.length +
          ' lastSys=' + globalThis.__mainLastSys);
      if (o.q.buf.length === 0) throw new Error('read 於空的管線：伺服端未回覆（協定不一致）');
      const take = o.q.buf.splice(0, Math.min(n, o.q.buf.length));
      w.putBytes(bufP, Uint8Array.from(take)); return take.length;
    }
    if (o.t === 'capture') return 0;
    setErr(EBADF); return -1;
  };
  L.pread64 = (fd, bufP, n, off) => {
    const o = w.fds.get(fd);
    if (o && o.t === 'ovl') { const b = o.ov.read(o.rel, Number(BigInt.asIntN(64, BigInt(off))), n); w.putBytes(bufP, b); return b.length; }
    if (!o || o.t !== 'host') { setErr(EBADF); return -1; }
    const tmp = Buffer.alloc(n);
    const got = fs.readSync(o.hfd, tmp, 0, n, Number(BigInt.asIntN(64, BigInt(off))));
    w.putBytes(bufP, tmp.subarray(0, got)); return got;
  };
  L.pwrite64 = (fd, bufP, n, off) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'host') { setErr(EBADF); return -1; }
    return fs.writeSync(o.hfd, w.bytes(bufP, n), 0, n, Number(BigInt.asIntN(64, BigInt(off))));
  };
  L.ftruncate64 = (fd, len) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t !== 'host') return 0;
    try { fs.ftruncateSync(o.hfd, Number(BigInt.asIntN(64, BigInt(len)))); return 0; }
    catch (e) { setErr(EINVAL); return -1; }
  };
  // __futimens64(fd, times[2])：設定存取／修改時間（NtSetInformationFile 的 FileBasicInformation 經此）。
  // times 為 wasm32 time64 timespec（sec i64、nsec i32、補齊 4）；NULL＝現在，UTIME_OMIT＝不改。
  // host fd 就真的套用；覆蓋層／記憶體檔沒有時間戳可設，回成功（與唯讀覆蓋層的語意相同）。
  L.__futimens64 = (fd, timesP) => {
    const o = w.fds.get(fd);
    if (!o) { setErr(EBADF); return -1; }
    if (o.t === 'host' && fs.futimesSync) {
      try {
        const one = (i) => {
          if (!timesP) return new Date();
          const sec = w.rd32(timesP + 16 * i) + w.rd32(timesP + 16 * i + 4) * 4294967296;
          const nsec = w.rd32(timesP + 16 * i + 8);
          if (nsec === 1073741822) return null;              // UTIME_OMIT
          if (nsec === 1073741823) return new Date();        // UTIME_NOW
          return new Date(sec * 1000 + nsec / 1e6);
        };
        const at = one(0), mt = one(1);
        if (at && mt) fs.futimesSync(o.hfd, at, mt);
      } catch (e) { /* 時間戳套用失敗不擋檔案操作 */ }
    }
    return 0;
  };
  L.futimens = L.__futimens64;
  // 權限／同步類：虛擬 FS 沒有 Unix 權限模型（覆蓋層唯讀、記憶體檔全權限），設定類回成功、同步類為 no-op。
  // NtSetInformationFile 設定唯讀屬性時 unix 側會呼叫 fchmod（Notepad++ 寫 config.xml 時觸發）。
  L.fchmod = (fd) => { if (!w.fds.has(fd)) { setErr(EBADF); return -1; } return 0; };
  L.chmod = () => 0; L.fchown = L.fchmod; L.chown = () => 0; L.lchown = () => 0;
  L.fsync = (fd) => { if (!w.fds.has(fd)) { setErr(EBADF); return -1; } return 0; };
  L.fdatasync = L.fsync; L.sync = () => 0; L.syncfs = L.fsync;
  L.flock = L.fsync; L.lockf = L.fsync;
  // fcntl（time64 版名稱）：F_GETFL=3 回 O_RDWR；其餘旗標設定視為成功
  L.fcntl = (fd, cmd) => {
    if (!w.fds.has(fd)) { setErr(EBADF); return -1; }
    if (cmd === 3) return 2;
    return 0;
  };
  L.__fcntl_time64 = L.fcntl; L.__fcntl64 = L.fcntl;
  L.dup = (fd) => { const o = w.fds.get(fd); if (!o) { setErr(EBADF); return -1; } const n = w.nextFd++; w.fds.set(n, o); return n; };

  // ---- 管線與套接字（統一表）----
  L.pipe = (arrP) => {
    const q = { buf: [] };
    const rd = w.nextFd++, wr = w.nextFd++;
    w.fds.set(rd, { t: 'pipe_r', q }); w.fds.set(wr, { t: 'pipe_w', q });
    w.wr32(arrP, rd); w.wr32(arrP + 4, wr); return 0;
  };
  L.pipe2 = (arrP) => L.pipe(arrP);
  L.socket = () => { const fd = w.nextFd++; w.fds.set(fd, { t: 'sock' }); return fd; };
  L.setsockopt = () => 0; L.__setsockopt64 = L.setsockopt;
  L.getsockopt = () => 0; L.__getsockopt64 = L.getsockopt;
  // bind／listen／getsockname：沒有真實網路（PLAN §18），只記下綁定的位址讓初始化流程走完
  // （WinQuake 的 UDP 初始化 socket→bind→getsockname；§2.107）。sendto 丟棄、recvfrom 回 EAGAIN，
  // 多人連線不會通，這是已知限制，不是假裝有網路。
  L.bind = (fd, addrP, len) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'sock') { setErr(EBADF); return -1; }
    o.bound = Array.from(w.u8().subarray(addrP, addrP + Math.max(0, Math.min(len, 128))));
    return 0;
  };
  L.listen = (fd) => { const o = w.fds.get(fd); if (!o || o.t !== 'sock') { setErr(EBADF); return -1; } return 0; };
  L.getsockname = (fd, addrP, lenP) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'sock') { setErr(EBADF); return -1; }
    const cap = lenP ? w.rd32(lenP) : 0;
    const bound = o.bound || [];
    const n = Math.min(cap, bound.length);
    for (let i = 0; i < n; i++) w.u8()[addrP + i] = bound[i];
    if (lenP) w.wr32(lenP, bound.length);
    return 0;
  };
  L.getpeername = () => { setErr(ENOTCONN); return -1; };
  L.sendto = (fd, buf, len) => { const o = w.fds.get(fd); if (!o || o.t !== 'sock') { setErr(EBADF); return -1; } return len; };
  L.send = L.sendto;
  L.recvfrom = () => { setErr(EAGAIN); return -1; };
  L.recv = L.recvfrom;
  L.accept = () => { setErr(EAGAIN); return -1; };
  L.shutdown = () => 0;
  L.connect = (fd) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'sock') { setErr(EBADF); return -1; }
    if (!w.onConnect) { setErr(ENOSYS); return -1; }
    return w.onConnect(fd);
  };
  L.recvmsg = (fd, msgP) => {
    if (!w.onRecvmsg) { setErr(ENOSYS); return -1; }
    return w.onRecvmsg(fd, msgP);
  };
  L.__recvmsg64 = L.recvmsg;
  // sendmsg：SCM_RIGHTS 的 fd 交給對端（記入 delivered；物件交接）。wasm32 佈局：
  // msghdr { name@0 namelen@4 iov@8 iovlen@12 control@16 controllen@20 flags@24 }；cmsghdr { len@0 level@4 type@8 data@12 }；iovec { base@0 len@4 }
  const sendmsg = (fd, msgP) => {
    if (!w.fds.has(fd)) { setErr(EBADF); return -1; }
    const iov = w.rd32(msgP + 8), iovlen = w.rd32(msgP + 12);
    const ctl = w.rd32(msgP + 16), ctlLen = w.rd32(msgP + 20);
    if (!iovlen) { setErr(EINVAL); return -1; }
    const len = w.rd32(iov + 4);
    const handle = len >= 4 ? w.rd32(w.rd32(iov)) : 0;
    if (ctlLen >= 16 && w.rd32(ctl + 4) === 1 && w.rd32(ctl + 8) === 1) {
      w.delivered.push({ handle, fd: w.rd32(ctl + 12), len, cmLen: w.rd32(ctl) });
    }
    if (w.onSendmsg) w.onSendmsg(fd, msgP);
    return len;
  };
  L.sendmsg = sendmsg; L.__sendmsg64 = sendmsg;
  // __cmsg_nxthdr（glibc CMSG_NXTHDR；wasm32 的 CMSG_ALIGN 為 4）
  L.__cmsg_nxthdr = (msgP, cmsgP) => {
    const ctl = w.rd32(msgP + 16), ctlLen = w.rd32(msgP + 20);
    if (ctlLen < 12) return 0;
    if (!cmsgP) return ctl;
    const len = w.rd32(cmsgP);
    if (len < 12) return 0;
    const next = cmsgP + ((len + 3) & ~3);
    if (next + 12 > ctl + ctlLen) return 0;
    return next;
  };

  // ---- 記憶體與字串 ----
  L.malloc = (n) => w.malloc(n);
  L.calloc = (n, m) => { const p = w.malloc(n * m); w.u8().fill(0, p, p + n * m); return p; };
  L.free = (p) => w.free(p);
  L.realloc = (p, n) => {
    const q = w.malloc(n);
    if (p) { const old = w.blocks.get(p) || 0; w.u8().copyWithin(q, p, p + Math.min(old, n)); w.free(p); }
    return q;
  };
  L.strlen = (p) => { const u = w.u8(); let e = p; while (u[e]) e++; return e - p; };
  L.strcmp = (a, b) => { const u = w.u8(); let i = 0; for (;;) { const x = u[a + i], y = u[b + i]; if (x !== y) return x - y; if (!x) return 0; i++; } };
  L.strncmp = (a, b, n) => { const u = w.u8(); for (let i = 0; i < n; i++) { const x = u[a + i], y = u[b + i]; if (x !== y) return x - y; if (!x) return 0; } return 0; };
  L.strcasecmp = (a, b) => { const u = w.u8(); let i = 0; for (;;) { let x = u[a + i], y = u[b + i]; x = (x >= 65 && x <= 90) ? x + 32 : x; y = (y >= 65 && y <= 90) ? y + 32 : y; if (x !== y) return x - y; if (!x) return 0; i++; } };
  L.memcmp = (a, b, n) => { const u = w.u8(); for (let i = 0; i < n; i++) if (u[a + i] !== u[b + i]) return u[a + i] - u[b + i]; return 0; };
  L.strcpy = (d, s) => { const u = w.u8(); let i = 0; for (;; i++) { u[d + i] = u[s + i]; if (!u[s + i]) break; } return d; };
  L.strcat = (d, s) => { L.strcpy(d + L.strlen(d), s); return d; };
  L.strdup = (s) => { const n = L.strlen(s); const q = w.malloc(n + 1); w.u8().copyWithin(q, s, s + n + 1); return q; };
  L.strrchr = (s, c) => { const u = w.u8(); let r = 0; for (let p = s; ; p++) { if (u[p] === (c & 255)) r = p; if (!u[p]) break; } return r; };
  L.strchr = (s, c) => { const u = w.u8(); for (let p = s; ; p++) { if (u[p] === (c & 255)) return p; if (!u[p]) return 0; } };
  L.strpbrk = (s, acc) => { const u = w.u8(); const set = new Set(w.bytes(acc, L.strlen(acc))); for (let p = s; u[p]; p++) if (set.has(u[p])) return p; return 0; };
  L.strcspn = (s, rej) => { const u = w.u8(); const set = new Set(w.bytes(rej, L.strlen(rej))); let i = 0; while (u[s + i] && !set.has(u[s + i])) i++; return i; };
  L.strerror = (e) => { const m = Buffer.from('errno ' + e + '\0', 'latin1'); const p = w.malloc(m.length); w.putBytes(p, m); return p; };
  L.atoi = (p) => parseInt(w.cstr(p), 10) | 0;
  L.tolower = (c) => (c >= 65 && c <= 90) ? c + 32 : c;
  // umask：與 glibc 相同，回傳前一個遮罩（行程初值 022）；init_files 先設 0777 再還原（file.c:3091）。
  let umaskVal = 0o022;
  L.umask = (m) => { const old = umaskVal; umaskVal = m & 0o777; return old; };
  // prctl：只實作 Wine 用到的兩個——PR_SET_NAME（15，行程名，env.c set_process_name）與 PR_SET_PTRACER（0x59616d61，server.c）；
  // 兩者在宿主都沒有可觀察的效果，成功回 0。其他選項無資料，回 -1／EINVAL（不默默成功）。
  L.prctl = L.__prctl_time64 = (opt) => {
    if (opt === 15 || opt === 0x59616d61) return 0;
    setErr(22); return -1;
  };
  // getauxval：wasm 沒有 ELF 輔助向量，一律 0（errno＝ENOENT）；get_image_address（loader.c）因此回 0（只是除錯器用的 ELF 映像位址，不影響軌跡）。
  L.getauxval = () => { setErr(2); return 0; };
  // 架構專屬的訊號層（signal_i386.c，不編入）：
  //  signal_init_process：安裝訊號處理器（SIGSEGV 等）——模擬器沒有真正的訊號，無動作。
  //  signal_start_thread(entry, peb, suspend, teb)：原生在此把 CONTEXT 組好並跳進 PE 的 LdrInitializeThunk；這裡只記錄參數
  //  （w.startThread），由宿主（m0_run.js）以同樣的參數啟動 x86 直譯器。
  L.signal_init_process = () => {};
  L.signal_start_thread = (entry, peb, suspend, teb) => { w.startThread = { entry: entry >>> 0, peb: peb >>> 0, suspend: suspend | 0, teb: teb >>> 0 };
    const e = new Error('signal_start_thread'); e.startThread = w.startThread; throw e;   // 原函式不返回：以例外展開 wasm 堆疊，宿主（m0_run.js）接手啟動 x86 直譯器
  };
  // isatty：宿主的標準輸入輸出不是終端機（與原生軌跡擷取時相同：stdout／stderr 接到管線）→ 0，errno＝ENOTTY(25)。
  // _setjmp／longjmp：unix 側的 __TRY（virtual_check_buffer_for_read 等）用 setjmp 攔截客體記憶體存取錯誤。wasm 直接讀寫線性記憶體，不會產生這種 SIGSEGV，
  // 所以 _setjmp 永遠回傳 0（走正常路徑）；真的呼叫 longjmp 表示發生了本不該有的例外，直接報錯，不默默吞掉。
  L._setjmp = () => 0;
  L.longjmp = L._longjmp = () => { throw new Error('longjmp：unix 側 __TRY 區塊發生例外（尚未支援）'); };
  // sysinfo（i386 struct sysinfo，52＋位元組）：記憶體量取自宿主（單位以 mem_unit＝1 表示，數值截在 32 位元內）
  L.sysinfo = (p) => {
    const os = require('os'), d = w.dv(), c = (v) => Math.min(v, 0xffffffff) >>> 0;
    const z = new Uint8Array(64); w.putBytes(p, z);
    d.setInt32(p, Math.floor(os.uptime()), true);
    d.setUint32(p + 16, c(os.totalmem()), true); d.setUint32(p + 20, c(os.freemem()), true);
    d.setUint16(p + 40, 1, true);
    d.setUint32(p + 52, 1, true);   // mem_unit
    return 0;
  };
  // getxattr／fgetxattr／lgetxattr：檔案沒有 user.DOSATTRIB 等擴充屬性（與原生在無 xattr 的檔案上相同）→ -1／ENODATA(61)
  L.getxattr = L.fgetxattr = L.lgetxattr = () => { setErr(61); return -1; };
  // setxattr／removexattr／listxattr 家族：同上，虛擬 FS 不保存 DOS 屬性 xattr；設定與移除視為成功
  // （NtSetInformationFile 清除唯讀屬性時 unix 側呼叫 fremovexattr），列舉回空清單。
  L.setxattr = L.fsetxattr = L.lsetxattr = () => 0;
  L.removexattr = L.fremovexattr = L.lremovexattr = () => 0;
  L.listxattr = L.flistxattr = L.llistxattr = () => 0;
  L.isatty = () => { setErr(25); return 0; };
  // __time64（glibc，time_t 為 64 位元）：回傳 i64（BigInt），非 NULL 的 tP 同時寫入。
  // __gmtime64／__localtime64（glibc i386，time_t 64 位元；struct tm＝9 個 int＋tm_gmtoff＋tm_zone，共 44 位元組）：回傳指向靜態緩衝區的指標。
  // localtime 用宿主行程的時區（與原生 wine 相同：以宿主 TZ 判斷）；tm_zone 不提供（0）。
  let tmBuf = 0;
  const fillTm = (tP, local) => {
    const t = Number(w.dv().getBigInt64(tP, true));
    const d = new Date(t * 1000);
    const g = (u, l) => local ? d[l]() : d[u]();
    const year = g('getUTCFullYear', 'getFullYear'), mon = g('getUTCMonth', 'getMonth'), day = g('getUTCDate', 'getDate');
    const yday = Math.round((Date.UTC(year, mon, day) - Date.UTC(year, 0, 1)) / 86400000);
    const off = local ? -d.getTimezoneOffset() * 60 : 0;
    const jan = new Date(year, 0, 1).getTimezoneOffset(), jul = new Date(year, 6, 1).getTimezoneOffset();
    const isdst = local && jan !== jul && d.getTimezoneOffset() === Math.min(jan, jul) ? 1 : 0;
    if (!tmBuf) tmBuf = w.malloc(48);
    const v = [g('getUTCSeconds', 'getSeconds'), g('getUTCMinutes', 'getMinutes'), g('getUTCHours', 'getHours'), day, mon, year - 1900, g('getUTCDay', 'getDay'), yday, isdst, off, 0];
    v.forEach((x, i) => w.dv().setInt32(tmBuf + 4 * i, x, true));
    return tmBuf;
  };
  L.__gmtime64 = (tP) => fillTm(tP, false);
  // strftime：目前只有 system.c get_timezone_info 用 "%Z"（時區縮寫）。縮寫取自宿主 date(1)（與原生 glibc 讀同一份 tzdata），其他格式一律報錯
  L.strftime = (buf, max, fmtP, tmP) => {
    const f = w.cstr(fmtP);
    if (f !== '%Z') throw new Error('strftime：未支援的格式 ' + f);
    const t = Number(BigInt.asIntN(64, BigInt(Date.now() / 1000 | 0)));
    let abbr;
    try { abbr = require('child_process').execFileSync('date', ['+%Z', '-d', '@' + t], { env: { ...process.env, LC_ALL: 'C' } }).toString().trim(); }
    catch (e) {   // 網頁版沒有 date(1)：UTC 以外的區域用 Intl 的短名（例 GMT+8；與 tzdata 縮寫不同，只影響時區名稱比對的分支）
      abbr = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date()).find((x) => x.type === 'timeZoneName').value;
      if (abbr === 'GMT') abbr = 'UTC';
    }
    const b = Buffer.from(abbr, 'latin1');
    if (b.length + 1 > max) return 0;
    w.putBytes(buf, Uint8Array.from(b)); w.u8()[buf + b.length] = 0;
    return b.length;
  };
  // __mktime64：把本地時間的 struct tm 轉成 time_t，並依 glibc 行為把正規化後的欄位寫回 tm
  L.__mktime64 = (tmP) => {
    const d = w.dv(), r = (i) => d.getInt32(tmP + 4 * i, true);
    const dt = new Date(r(5) + 1900, r(4), r(3), r(2), r(1), r(0));
    const t = BigInt(Math.floor(dt.getTime() / 1000));
    const tmp = w.malloc(8);   // malloc 可能 mem.grow：之後須重新取得 DataView（舊的 d 會分離）
    w.dv().setBigInt64(tmp, t, true);
    const src = fillTm(tmp, true);
    const d2 = w.dv();
    for (let i = 0; i < 11; i++) d2.setInt32(tmP + 4 * i, d2.getInt32(src + 4 * i, true), true);
    return t;
  };
  L.__localtime64 = (tP) => fillTm(tP, true);
  L.__time64 = (tP) => { const t = BigInt(Math.floor(Date.now() / 1000)); if (tP && timePtrOk(tP, 8)) w.dv().setBigInt64(tP, t, true); return t; };
  L.getpid = () => 1000;   // 宿主固定的行程號
  L.getuid = () => UID;
  L.getgid = () => UID;
  L.geteuid = () => UID;
  L.__errno_location = () => w.errnoPtr;

  // 環境變數（固定表）
  L.getenv = (nameP) => {
    const k = w.cstr(nameP);
    if (!(k in ENV)) return 0;
    if (!w.envPtr.has(k)) { const s = Buffer.from(ENV[k] + '\0', 'latin1'); const p = w.malloc(s.length); w.putBytes(p, s); w.envPtr.set(k, p); }
    return w.envPtr.get(k);
  };
  L.unsetenv = () => 0;

  // printf 族：wasm32 的變長參數以指向緩衝區的指標傳入；依型別大小（4／8）對齊讀取
  const vaReader = (va) => {
    let p = va;
    return {
      i32: () => { const v = w.rd32(p); p += 4; return v; },
      i64: () => { p = (p + 7) & ~7; const v = w.dv().getBigInt64(p, true); p += 8; return v; },
      f64: () => { p = (p + 7) & ~7; const v = w.dv().getFloat64(p, true); p += 8; return v; },
    };
  };
  const format = (fmtP, va) => {
    const f = w.cstr(fmtP);
    const ar = vaReader(va);
    let out = '';
    for (let i = 0; i < f.length; i++) {
      const c = f[i];
      if (c !== '%') { out += c; continue; }
      let j = i + 1;
      let flags = '';
      while (j < f.length && /[-+ #0]/.test(f[j])) flags += f[j++];
      let width = '';
      if (f[j] === '*') { width = String(ar.i32() | 0); j++; } else while (j < f.length && /[0-9]/.test(f[j])) width += f[j++];
      let prec = null;
      if (f[j] === '.') { j++; prec = ''; if (f[j] === '*') { prec = String(ar.i32() | 0); j++; } else while (j < f.length && /[0-9]/.test(f[j])) prec += f[j++]; }
      let len = '';
      while (j < f.length && /[hlLqjzt]/.test(f[j])) len += f[j++];
      const conv = f[j]; i = j;
      if (conv === '%') { out += '%'; continue; }
      const wide = /[ljzqtL]/.test(len);
      let body, numeric = false;
      switch (conv) {
        case 's': { const p = ar.i32(); body = p ? w.cstr(p) : '(null)'; if (prec !== null && prec !== '') body = body.slice(0, +prec); break; }
        case 'c': body = String.fromCharCode(ar.i32() & 255); break;
        case 'd': case 'i': body = (wide ? ar.i64() : BigInt(ar.i32() | 0)).toString(); numeric = true; break;
        case 'u': body = (wide ? BigInt.asUintN(64, ar.i64()) : BigInt(ar.i32() >>> 0)).toString(); numeric = true; break;
        case 'x': case 'X': { const v = wide ? BigInt.asUintN(64, ar.i64()) : BigInt(ar.i32() >>> 0); body = v.toString(16); if (conv === 'X') body = body.toUpperCase(); if (flags.includes('#') && v) body = (conv === 'X' ? '0X' : '0x') + body; numeric = true; break; }
        case 'o': body = (wide ? BigInt.asUintN(64, ar.i64()) : BigInt(ar.i32() >>> 0)).toString(8); numeric = true; break;
        case 'p': body = '0x' + (ar.i32() >>> 0).toString(16); break;
        case 'f': case 'g': case 'e': body = String(ar.f64()); break;
        default: throw new Error('printf：未支援的轉換 %' + conv);
      }
      if (numeric && prec !== null && prec !== '') { const neg = body[0] === '-'; let d = neg ? body.slice(1) : body; d = d.padStart(+prec, '0'); body = (neg ? '-' : '') + d; }
      if (numeric && /[di]/.test(conv) && body[0] !== '-') { if (flags.includes('+')) body = '+' + body; else if (flags.includes(' ')) body = ' ' + body; }
      const wd = width === '' ? 0 : Math.abs(+width);
      const left = flags.includes('-') || (width !== '' && +width < 0);
      if (body.length < wd) {
        if (left) body = body.padEnd(wd, ' ');
        else if (numeric && flags.includes('0') && (prec === null || prec === '')) { const sg = /^[-+ ]/.test(body) ? body[0] : ''; const px = /^0[xX]/.test(body.slice(sg.length)) ? body.slice(sg.length, sg.length + 2) : ''; body = sg + px + body.slice(sg.length + px.length).padStart(wd - sg.length - px.length, '0'); }
        else body = body.padStart(wd, ' ');
      }
      out += body;
    }
    return Buffer.from(out, 'latin1');
  };
  const emit = (fp, b) => { if (fp === 2) process.stderr.write(b); else w.stderr.push(b.toString('latin1')); };
  L.fprintf = (fp, fmtP, va) => { const b = format(fmtP, va); emit(fp, b); return b.length; };
  L.vfprintf = L.fprintf;
  L.printf = (fmtP, va) => { const b = format(fmtP, va); emit(1, b); return b.length; };
  L.snprintf = (buf, size, fmtP, va) => {
    const b = format(fmtP, va);
    if (size) { const n = Math.min(b.length, size - 1); w.putBytes(buf, Uint8Array.from(b.subarray(0, n))); w.u8()[buf + n] = 0; }
    return b.length;
  };
  L.vsnprintf = L.snprintf;
  L.asprintf = (retP, fmtP, va) => {
    const b = format(fmtP, va);
    const p = w.malloc(b.length + 1); w.putBytes(p, Uint8Array.from(b)); w.u8()[p + b.length] = 0;
    w.wr32(retP, p); return b.length;
  };
  L.perror = (msgP) => { const e = w.rd32(w.errnoPtr); process.stderr.write((msgP ? w.cstr(msgP) + ': ' : '') + 'errno ' + e + '\n'); };
  L.exit = (code) => { throw new Error('exit(' + code + ')'); };
  L._exit = L.exit;
  L.abort = () => { throw new Error('abort()'); };
  L.__assert_fail = (a, f, l) => { const msg = 'assert: ' + w.cstr(a) + ' (' + w.cstr(f) + ':' + l + ')'; if (process.env.WINE_ASSERT_STRICT === '1') throw new Error(msg); w._assertCount = (w._assertCount || 0) + 1; if (w._assertCount <= 5) console.log('[wine] assert 已攔截降級（繼續執行）#' + w._assertCount + ' ' + msg); }; // 如 virtual.c VPROT_SYSTEM

  // 時間
  // 指標邊界 guard：伺服端傳入越界指標時回 EFAULT 並記錄一次，不讓 RangeError 殺掉整個程式
  // （天地劫 Bink 後 __gettimeofday64 setBigInt64 越界崩潰）。dv() 每次重建，非舊 view 問題。
  const timePtrOk = (p, n) => {
    const len = w.mem && w.mem.buffer ? w.mem.buffer.byteLength : 0;
    if (Number.isInteger(p) && p >= 0 && p + n <= len) return true;
    if (!w._timePtrWarned) { w._timePtrWarned = true; console.log('[wine] time ptr out of bounds p=' + p + ' need=' + n + ' memBytes=' + len); }
    if (w.errnoPtr) { try { w.wr32(w.errnoPtr, EFAULT); } catch (_) {} }
    return false;
  };
  // __clock_getres64：Linux 的 CLOCK_REALTIME／MONOTONIC 等解析度為 1 ns（struct timespec64：tv_sec i64、tv_nsec i32 並填補）
  L.__clock_getres64 = (clk, tsP) => { if (tsP && !timePtrOk(tsP, 16)) return -1; if (tsP) { w.dv().setBigInt64(tsP, 0n, true); w.dv().setInt32(tsP + 8, 1, true); w.dv().setInt32(tsP + 12, 0, true); } return 0; };
  let realOffset = null;
  L.__clock_gettime64 = (clk, tsP) => {
    if (!timePtrOk(tsP, 16)) return -1;
    // CLOCK_REALTIME（0）與 REALTIME_COARSE（5）是 1970 年起的實際時間；以前一律給單調時鐘，程式看到的日期是 1970/1/1 加上執行時間（遊戲存檔日期就錯了）
    let ns = process.hrtime.bigint();
    if (clk === 0 || clk === 5) { if (realOffset === null) realOffset = BigInt(Date.now()) * 1000000n - ns; ns += realOffset; }
    w.dv().setBigInt64(tsP, ns / 1000000000n, true);
    w.dv().setBigInt64(tsP + 8, ns % 1000000000n, true);
    return 0;
  };
  L.__gettimeofday64 = (tvP) => {
    if (!timePtrOk(tvP, 16)) return -1;
    const ms = Date.now();
    w.dv().setBigInt64(tvP, BigInt(Math.floor(ms / 1000)), true);
    w.dv().setBigInt64(tvP + 8, BigInt((ms % 1000) * 1000), true);
    return 0;
  };
  L.usleep = () => 0;
  // __select64／select：NtDelayExecution（Sleep）以 select(0,NULL,NULL,NULL,timeout) 睡眠，
  // 之前未實作使 WinQuake 開窗後即死（§2.107）。就緒判定只看本表 pipe_r 佇列與 pipe_w／sock 可寫；
  // 無就緒時以 Atomics.wait 睡滿 timeout（宿主同步阻塞，與客體睡眠等長；瀏覽器主執行緒不允許時退回忙等上限 50ms）。
  // timeout=NULL（無限等）且無就緒：睡 10ms 回 0，呼叫端自行重試（已知限制）。
  const hostSleepMs = (ms) => {
    if (!(ms > 0)) return;
    // §2.234 同 pipe wait：小睡忙等（WINE_HOST_SLEEP_BUSY_MS，預設 0=不變）。
    if (ms <= (+(process.env.WINE_HOST_SLEEP_BUSY_MS || 0))) { const end = performance.now() + ms; while (performance.now() < end) { /* 忙等 */ } return; }
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
    catch (_) { const end = performance.now() + Math.min(ms, 50); while (performance.now() < end) { /* 忙等 */ } }
  };
  const selectImplInner = (nfds, rP, wP, eP, tvP) => {
    const readSet = (p) => { const s = []; if (p) for (let fd = 0; fd < Math.min(nfds, 1024); fd++) if (w.u8()[p + (fd >> 3)] & (1 << (fd & 7))) s.push(fd); return s; };
    const writeSet = (p, fds) => { if (!p) return; w.u8().fill(0, p, p + 128); for (const fd of fds) w.u8()[p + (fd >> 3)] |= (1 << (fd & 7)); };
    let rReady = readSet(rP).filter((fd) => { const o = w.fds.get(fd); return o && o.t === 'pipe_r' && o.q.buf.length > 0; });
    let wReady = readSet(wP).filter((fd) => { const o = w.fds.get(fd); return o && (o.t === 'pipe_w' || o.t === 'sock'); });
    // §2.234 短睡跳過睡前 coop（env WINE_SELECT_COOP_MIN_MS，預設 0=不變）：fade Delay 只要求 3ms，
    // 睡前 coop slice 若佔約 11ms，Delay 實際約 14ms；A/B 量測短睡門檻對 stall/聲音的影響。
    const tvMs0 = tvP ? Number(w.dv().getBigInt64(tvP, true)) * 1000 + Number(w.dv().getBigInt64(tvP + 8, true)) / 1000 : null;
    const coopMinMs = +(process.env.WINE_SELECT_COOP_MIN_MS || 0);
    if (!rReady.length && !wReady.length && typeof __wineCoopHook === 'function' && !(tvMs0 !== null && tvMs0 <= coopMinMs)) {   // §2.163 睡前先跑協作式執行緒切片
      __wineCoopHook(true);
      rReady = readSet(rP).filter((fd) => { const o = w.fds.get(fd); return o && o.t === 'pipe_r' && o.q.buf.length > 0; });
      wReady = readSet(wP).filter((fd) => { const o = w.fds.get(fd); return o && (o.t === 'pipe_w' || o.t === 'sock'); });
    }
    if (rReady.length || wReady.length) { writeSet(rP, rReady); writeSet(wP, wReady); writeSet(eP, []); return rReady.length + wReady.length; }
    if (tvP) {
      const sec = Number(w.dv().getBigInt64(tvP, true)), usec = Number(w.dv().getBigInt64(tvP + 8, true));
      if (typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning && process.env.WINE_COOP_DEBUG) console.log('COOPWAIT select nfds=' + nfds + ' timeoutMs=' + (sec * 1000 + usec / 1000));
      if (sec < 0 || usec < 0) { setErr(EINVAL); return -1; }
      // §2.163 協作式執行緒的 Sleep/select 封頂 20ms，提早回 timeout 讓 guest 迴圈以切片預算讓出（睡眠變短，已知限制）
      const coopSelf = typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning;
      // WINE_COOP_SLEEP_YIELD=1（預設關）：協作執行緒的純睡眠（nfds=0）改為讓出給主執行緒，時間到才從系統呼叫返回。
      // 原做法原地睡 20ms、要燒完 30 萬指令的切片才讓出，Sleep(100) 迴圈（DirectSound 串流緒）會把主執行緒餓死。
      if (coopSelf && nfds === 0 && process.env.WINE_COOP_SLEEP_YIELD && globalThis.__coopTrap) {
        const e = new Error('CoopYield'); e.name = 'CoopYield'; e.sleepMs = sec * 1000 + usec / 1000; throw e;
      }
      const totalMs = Math.min(sec * 1000 + usec / 1000, coopSelf ? 20 : 5000);
      if (coopSelf || totalMs <= 5) {
        hostSleepMs(totalMs);
      } else {
        // §2.202 主執行緒 Sleep/select 分段睡：舊版睡前只跑一次 coop hook 就 hostSleepMs
        // 睡滿整段，睡期間其他 guest 執行緒（Storm 音效/winmm）完全不跑，但 dsound shim
        // 播放位置以 GetTickCount 牆鐘前進（§2.201 PACETRACE：遊戲段 NtDelayExecution
        // 約 24 次/秒），醒來時音效 refill 落後、guest 再 Sleep 等，帶聲幀間隔
        // 0.104-0.138 秒/幀 vs 無聲 0.065（§2.198），且約 46 秒 refill stall。
        // 改 5ms 分段：段間跑 coop slice 與腳本輸入鉤子（同 pipe_r 等待迴圈），
        // fd 就緒即提前返回；總睡眠長度不變（guest 要求的 timeout 照睡滿）。
        let slept = 0;
        while (slept < totalMs) {
          const chunk = Math.min(5, totalMs - slept);
          hostSleepMs(chunk); slept += chunk;
          if (typeof __wineScriptHook === 'function') { __wineScriptHook(); while (w.srvRef && w.srvRef.inputPending()) w.srvRef.feedInput(); }
          if (typeof __wineCoopHook === 'function') __wineCoopHook(true);
          rReady = readSet(rP).filter((fd) => { const o = w.fds.get(fd); return o && o.t === 'pipe_r' && o.q.buf.length > 0; });
          wReady = readSet(wP).filter((fd) => { const o = w.fds.get(fd); return o && (o.t === 'pipe_w' || o.t === 'sock'); });
          if (rReady.length || wReady.length) { writeSet(rP, rReady); writeSet(wP, wReady); writeSet(eP, []); return rReady.length + wReady.length; }
        }
      }
    } else hostSleepMs(10);
    writeSet(rP, []); writeSet(wP, []); writeSet(eP, []);
    return 0;
  };
  // §2.234 select 量測：WINE_SELECT_TRACE=1（預設關）彙總 tvMs 與實際 duration 直方圖，
  // 回答 Delay 3ms 為何實際約 14ms（timeout 被放大 vs host 睡眠粒度）。
  const selStats = new Map(); let selN = 0;
  const selectImpl = (nfds, rP, wP, eP, tvP) => {
    if (!process.env.WINE_SELECT_TRACE) return selectImplInner(nfds, rP, wP, eP, tvP);
    const tvMs = tvP ? Number(w.dv().getBigInt64(tvP, true)) * 1000 + Number(w.dv().getBigInt64(tvP + 8, true)) / 1000 : null;
    const t0 = performance.now();
    try { return selectImplInner(nfds, rP, wP, eP, tvP); } finally {
      const dur = performance.now() - t0;
      const key = (tvMs === null ? 'null' : tvMs <= 1 ? '<=1' : tvMs <= 5 ? '1-5' : tvMs <= 20 ? '5-20' : tvMs <= 100 ? '20-100' : '>100')
        + (typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning ? '/coop' : '/main');
      const st = selStats.get(key) || { n: 0, tvSum: 0, durSum: 0, durMax: 0 };
      st.n++; st.tvSum += tvMs || 0; st.durSum += dur; st.durMax = Math.max(st.durMax, dur);
      selStats.set(key, st);
      if (++selN % 2000 === 0) console.log('SELTRACE', JSON.stringify(Array.from(selStats.entries()).map(([k, v]) => [k, v.n, +(v.tvSum / v.n).toFixed(2), +(v.durSum / v.n).toFixed(2), +v.durMax.toFixed(1)])));
    }
  };
  L.__select64 = selectImpl;
  L.select = selectImpl;
  // sched_yield：單執行緒宿主沒有其他執行緒可讓，但仍記一次「自願讓出」（ru_nvcsw），供 getrusage 判斷（NtYieldExecution 用）。
  // kill：伺服端對客體執行緒送訊號（TerminateThread 別的執行緒時）。in-process 不投遞訊號：回成功，
  // 被終止的協作執行緒不會被強制收掉（已知限制）；之前未實作會讓整個客體結束（魔法少年停音樂串流緒時）。
  L.kill = () => 0;
  L.sched_yield = () => { w.yieldCount = (w.yieldCount || 0) + 1; return 0; };
  // getrusage（wasm32，64 位元 time_t）：struct rusage＝ru_utime(16)、ru_stime(16)、14 個 long(4 bytes)，共 88 bytes；
  // 只有 ru_nvcsw（偏移 80）填入 sched_yield 次數，其餘欄位為 0（與原生不同：時間與頁錯誤等計數未實作，不宣稱相同）。
  L.__getrusage64 = (who, p) => {
    if (!p) { setErr(EFAULT); return -1; }
    for (let i = 0; i < 88; i += 4) w.dv().setUint32(p + i, 0, true);
    w.dv().setUint32(p + 80, (w.yieldCount || 0) >>> 0, true);
    return 0;
  };
  L.getrusage = L.__getrusage64;

  // 訊號與處理器（in-process：不投遞非同步訊號，已知限制見 PLAN §18）
  L.sigemptyset = (p) => { w.u8().fill(0, p, p + 8); return 0; };
  L.sigaddset = () => 0;
  L.sigprocmask = () => 0;
  L.pthread_sigmask = () => 0;
  L.sigaction = () => 0;
  L.sigaltstack = () => 0;
  L.sched_getaffinity = (pid, size, maskP) => { w.u8().fill(0, maskP, maskP + size); w.u8()[maskP] = 1; return 0; };
  // sysconf：以 glibc 數值回報伺服端與 Unix 側實際查詢的名稱（server/mapping.c init_memory 依 _SC_PAGESIZE 設 page_mask；
  // 曾全部回 1，使 page_mask = 0，map_view 的頁取整檢查把 locale.nls 的 0xBC616 誤判為超出 0xBD000）。未知名稱依 POSIX 回 -1／EINVAL。
  const SC_CLK_TCK = 2, SC_PAGESIZE = 30, SC_NPROCESSORS_ONLN = 84, SC_PHYS_PAGES = 85;
  // setlocale／nl_langinfo：與 glibc 相同。初始為 "C"；名稱 ""＝取 ENV.LANG（與原生 WSL 相同的 C.UTF-8）；
  // 只支援 C／POSIX／C.UTF-8（WSL 的 locale -a 內的 C.utf8）；其他名稱沒有資料，回 NULL（失敗），不默默接受。
  // nl_langinfo(CODESET=14)：C → ANSI_X3.4-1968，C.UTF-8 → UTF-8。回傳字串為宿主配置、與程式生命期相同。
  const LOCALE_CANON = { 'C': 'C', 'POSIX': 'C', 'C.UTF-8': 'C.UTF-8', 'C.utf8': 'C.UTF-8' };
  const curLocale = new Map(), localeStr = new Map();
  const localeCstr = (s) => {
    if (!localeStr.has(s)) { const p = w.malloc(s.length + 1); w.putBytes(p, Buffer.from(s + '\0', 'latin1')); localeStr.set(s, p); }
    return localeStr.get(s);
  };
  L.setlocale = (cat, namep) => {
    if (!namep) return localeCstr(cat === 0 && process.env.WINE_SYSTEM_LOCALE ? process.env.WINE_SYSTEM_LOCALE + '.UTF-8' : curLocale.get(cat) || 'C');   // LC_CTYPE：Wine 由它決定系統地區與字碼頁（exe_locale.js）
    let name = w.cstr(namep);
    if (name === '') name = ENV.LANG;
    const canon = LOCALE_CANON[name];
    if (canon === undefined) return 0;
    curLocale.set(cat, canon);
    return localeCstr(canon);
  };
  L.nl_langinfo = (item) => {
    const CODESET = 14, LC_CTYPE = 0;
    if (item !== CODESET) { setErr(EINVAL); return 0; }
    return localeCstr((curLocale.get(LC_CTYPE) || 'C') === 'C.UTF-8' ? 'UTF-8' : 'ANSI_X3.4-1968');
  };
  L.sysconf = (name) => {
    switch (name) {
      case SC_CLK_TCK: return 100;                                  // USER_HZ
      case SC_PAGESIZE: return 4096;                                // 與 w.mem 的頁單位一致（頁權限表以 4096 為單位）
      case SC_NPROCESSORS_ONLN: return 1;
      case SC_PHYS_PAGES: return Math.floor(w.u8().length / 4096); // 線性記憶體的頁數
      default: setErr(EINVAL); return -1;
    }
  };
  L.get_nprocs = () => 1;

  // epoll（伺服端引導時登記 fd；不回報事件，見 PLAN §17）
  L.epoll_create = () => { const fd = w.nextFd++; w.fds.set(fd, { t: 'capture', buf: [] }); return fd; };
  L.epoll_create1 = L.epoll_create;
  L.epoll_ctl = (epfd) => { if (!w.fds.has(epfd)) { setErr(EBADF); return -1; } return 0; };
  L.epoll_wait = () => 0;

  // 目錄列舉（dirent64 的 wasm32 佈局：d_ino@0 d_off@8 d_reclen@16(u16) d_type@18(u8) d_name@19）
  const dirs = new Map();
  const DT = { file: 8, dir: 4 };
  const openDir = (pathP) => {
    const abs = followAll(absOf(w.cstr(pathP)));
    try {
      const oh = ovlRel(abs);   // 覆蓋層目錄：列出 provider 的內容（大小寫不敏感查檔要靠這個）
      let names;
      if (oh) {
        names = oh.ov.list(oh.rel);
        if (oh.ov.writable) {
          let hostNames = []; try { hostNames = fs.readdirSync(hostOf(abs)); } catch (e) { /* 尚無 COW 目錄 */ }
          const merged = new Set([...(names || []), ...hostNames]);
          for (const n of [...merged]) { const rel = oh.rel ? oh.rel + '/' + n : n; if (oh.ov.whiteouts.has(rel) && !hostNames.includes(n)) merged.delete(n); }
          names = [...merged];
          if (!names.length && !oh.ov.stat(oh.rel) && !fs.existsSync(hostOf(abs))) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        } else if (!names) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      else names = fs.readdirSync(hostOf(abs));
      const dp = w.malloc(16);
      dirs.set(dp, { names: ['.', '..', ...names], i: 0, buf: w.malloc(280) });
      return dp;
    } catch (e) { setErr(e.code === 'ENOENT' ? ENOENT : ENOTDIR); return 0; }
  };
  L.opendir = openDir;
  L.fdopendir = (fd) => {
    const o = w.fds.get(fd);
    if (!o || o.t !== 'dir') { setErr(ENOTDIR); return 0; }
    const p = Buffer.from(o.path + '\0', 'utf8'); const q = w.malloc(p.length); w.putBytes(q, p);
    return openDir(q);
  };
  const readdir = (dp) => {
    const d = dirs.get(dp); if (!d) { setErr(EBADF); return 0; }
    if (d.i >= d.names.length) return 0;
    const nm = Buffer.from(d.names[d.i++], 'utf8');
    const b = d.buf, dv = w.dv();
    w.u8().fill(0, b, b + 280);
    dv.setBigUint64(b, BigInt(d.i), true);
    dv.setUint16(b + 16, 280, true);
    w.u8()[b + 18] = DT.dir;
    w.putBytes(b + 19, Uint8Array.from(nm));
    return b;
  };
  L.readdir64 = readdir; L.readdir = readdir;
  L.closedir = (dp) => { dirs.delete(dp); return 0; };

  // stdio（FILE* 為本模組內的代號；底層為上方的 fd 表）。模式對映 glibc 的 fopen
  const files = new Map();
  const modeFlags = (m) => ({ 'r': 0, 'r+': 2, 'w': 0o1101, 'w+': 0o1102, 'a': 0o2101, 'a+': 0o2102 })[m.replace('b', '')];
  const newFile = (fd) => { const fp = w.malloc(16); files.set(fp, { fd, eof: false }); return fp; };
  L.fopen64 = (pathP, modeP) => {
    const fl = modeFlags(w.cstr(modeP));
    if (fl === undefined) { setErr(EINVAL); return 0; }
    const fd = L.open64(pathP, fl);
    return fd < 0 ? 0 : newFile(fd);
  };
  L.fopen = L.fopen64;
  L.fdopen = (fd) => (w.fds.has(fd) ? newFile(fd) : (setErr(EBADF), 0));
  L.fclose = (fp) => { const f = files.get(fp); if (!f) { setErr(EBADF); return -1; } files.delete(fp); return L.close(f.fd); };
  // fgets 緩衝化（§2.104）：舊版逐位元組 L.read（host 檔每位元組一次 readSync），wsrv_init 載入登錄檔
  // 53,467 行共 4,670ms（佔啟動前置約 5.6s 的大半）。改為每 FILE 64KB chunk 緩衝、JS 側掃描換行；
  // 語意與 glibc stdio 相同（緩衝內的資料在 fclose 時捨棄；直接對 fd read/lseek 與 stdio 混用本就不保證一致）。
  L.fgets = (buf, n, fp) => {
    const f = files.get(fp); if (!f || n <= 1) return 0;
    if (!f.chunk) { f.chunk = new Uint8Array(65536); f.cpos = 0; f.clen = 0; f.tmp = w.malloc(65536); }
    const u = w.u8(); let i = 0;
    while (i < n - 1) {
      if (f.cpos >= f.clen) {
        const got = L.read(f.fd, f.tmp, 65536);
        if (got <= 0) { f.eof = true; break; }
        f.chunk.set(u.subarray(f.tmp, f.tmp + got)); f.cpos = 0; f.clen = got;
      }
      const avail = Math.min(f.clen - f.cpos, n - 1 - i);
      let j = 0;
      while (j < avail && f.chunk[f.cpos + j] !== 10) j++;
      if (j < avail) j++;   // 含換行
      u.set(f.chunk.subarray(f.cpos, f.cpos + j), buf + i);
      f.cpos += j; i += j;
      if (f.chunk[f.cpos - 1] === 10) break;
    }
    if (i === 0) return 0;
    u[buf + i] = 0; return buf;
  };
  L.fputs = (sP, fp) => { const f = files.get(fp); if (!f) return -1; const n = L.strlen(sP); return L.write(f.fd, sP, n) === n ? 0 : -1; };
  L.fputc = (c, fp) => { const f = files.get(fp); if (!f) return -1; const one = w.malloc(1); w.u8()[one] = c; return L.write(f.fd, one, 1) === 1 ? (c & 255) : -1; };
  L.fwrite = (ptr, size, nmemb, fp) => { const f = files.get(fp); if (!f) return 0; const n = size * nmemb; return L.write(f.fd, ptr, n) === n ? nmemb : 0; };
  // strtoul：比照 strtol 手寫逐位元組解析（舊版 cstr 全字串＋regex，登錄載入 150,211 次共 741ms，§2.104）。
  // base 0 自動（0x→16、0 開頭→8）；溢位以 2^32 取模（與舊版 >>>0 相同）；無數字時 endptr＝sP。
  L.strtoul = (sP, endP, base) => {
    const u = w.u8(); let p = sP;
    while (u[p] === 0x20 || (u[p] >= 0x09 && u[p] <= 0x0d)) p++;
    let neg = false;
    if (u[p] === 0x2b || u[p] === 0x2d) { neg = u[p] === 0x2d; p++; }
    if ((base === 0 || base === 16) && u[p] === 0x30 && (u[p + 1] | 0x20) === 0x78) { base = 16; p += 2; }
    else if (base === 0) base = u[p] === 0x30 ? 8 : 10;
    let v = 0, any = false;
    for (;; p++) {
      const ch = u[p];
      const d = (ch >= 0x30 && ch <= 0x39) ? ch - 0x30 : ((ch | 0x20) >= 0x61 && (ch | 0x20) <= 0x7a) ? (ch | 0x20) - 0x61 + 10 : 99;
      if (d >= base) break;
      v = (v * base + d) >>> 0; any = true;
    }
    if (endP) w.wr32(endP, any ? p : sP);
    return (neg ? -v : v) >>> 0;
  };

  // mmap64：唯讀檔案映射以複製實作（伺服端載入 l_intl.nls 等）；匿名映射為零填充。MAP_FAILED＝-1
  // Unix 側（w.arena 已設定）：映射只配置在 arena 內，地址提示與 MAP_FIXED／MAP_FIXED_NOREPLACE 依 Linux 語意處理；
  // 區外（客體映像、堆疊、TEB 等）一律視為已占用，不默默成功。munmap 真正釋放 arena 區段。
  const MAP_FIXED = 0x10, MAP_FIXED_NOREPLACE = 0x100000, PG = 4096;
  // 可供固定位址映射的範圍：arena 之外，由宿主登記（A.fixed，見 unix_host.js：KUSER_SHARED_DATA 0x7ffe0000）。
  const inFixedRange = (s, size) => (w.arena.fixed || []).some(([fb, fe]) => s >= fb && s + size <= fe);
  const arenaTake = (s, size) => {
    const A = w.arena;
    if (!((s >= A.base && s + size <= A.end) || inFixedRange(s, size))) return false;
    for (const [us, ue] of A.used) if (s < ue && us < s + size) return false;
    return true;
  };
  const arenaCarve = (s, e) => {
    const out = [];
    for (const [us, ue] of w.arena.used) {
      if (ue <= s || us >= e) { out.push([us, ue]); continue; }
      if (us < s) out.push([us, s]);
      if (ue > e) out.push([e, ue]);
    }
    w.arena.used = out;
  };
  const arenaMap = (addr, len, flags, fd, off) => {
    const A = w.arena;
    const size = Math.max(PG, Math.ceil(len / PG) * PG);
    let at = -1;
    if (flags & MAP_FIXED) {
      // 固定位址（Linux 語意：覆蓋既有映射）：只要求範圍在 arena 或登記的固定範圍內，重疊區段由 arenaCarve 取代。
      if (!addr || !((addr >= A.base && addr + size <= A.end) || inFixedRange(addr, size))) { setErr(ENOMEM); return -1; }
      arenaCarve(addr, addr + size); at = addr;
    } else if (addr && arenaTake(addr, size)) {
      at = addr;
    } else if (addr && (flags & MAP_FIXED_NOREPLACE)) {
      setErr(EEXIST); return -1;
    } else {
      let cur = A.base;
      for (const [us, ue] of [...A.used].sort((x, y) => x[0] - y[0])) {
        if (cur + size <= us) break;
        if (ue > cur) cur = ue;
      }
      if (cur + size <= A.end) at = cur;
    }
    if (at < 0) { setErr(ENOMEM); return -1; }
    const data = fd >= 0 ? (() => {
      const o = w.fds.get(fd);
      if (o && o.t === 'ovl') return o.ov.read(o.rel, Number(BigInt.asIntN(64, BigInt(off))), len);
      if (!o || o.t !== 'host') return undefined;
      const buf = Buffer.alloc(len);
      const got = fs.readSync(o.hfd, buf, 0, len, Number(BigInt.asIntN(64, BigInt(off))));
      return Uint8Array.from(buf.subarray(0, got));
    })() : null;
    if (fd >= 0 && data === undefined) { setErr(EBADF); return -1; }
    if (process.env.UNIX_TRACE) console.log('MMAPDBG at=0x' + at.toString(16) + ' len=' + len + ' fd=' + fd + ' kind=' + (w.fds.get(fd) || {}).t + ' off=' + off + ' copied=' + (data ? data.length : 'none'));
    w.arena.used.push([at, at + size]); w.arena.used.sort((x, y) => x[0] - y[0]);
    w.u8().fill(0, at, at + size);
    if (data) w.putBytes(at, data);
    if ((flags & 1) && fd >= 0) { const o = w.fds.get(fd); if (o && o.t === 'host') sharedRegister(w, at, len, o.hfd, Number(BigInt.asIntN(64, BigInt(off)))); }   // MAP_SHARED
    return at;
  };
  // 客體唯讀頁追蹤（globalThis.__smcProt 由 m0_run.js 設定，只認客體那塊線性記憶體）：翻譯器用它略過
  // 唯讀碼頁的自我改寫驗證。任何映射／保護變更都讓 epoch 加一；沒記到的頁一律視為可寫。
  const notePerm = (at, len, ro) => {
    const sp = globalThis.__smcProt;
    if (!sp || !len || w.u8().buffer !== sp.buf) return;
    for (let i = (at >>> 0) >>> 12, e = ((at >>> 0) + (len >>> 0) - 1) >>> 12; i <= e && i < sp.ro.length; i++) sp.ro[i] = ro;
    sp.epoch++;
  };
  L.mmap64 = (addr, len, prot, flags, fd, off) => {
    const at = mmap64Inner(addr, len, prot, flags, fd, off);
    if (at !== -1) notePerm(at, len, prot & 2 ? 0 : 1);
    return at;
  };
  const mmap64Inner = (addr, len, prot, flags, fd, off) => {
    if (process.env.MMAPDBG2 === 'stack' && (addr >>> 0) === 0x7bd00000) console.log(new Error('mmap').stack.split('\n').slice(1, 8).join('\n'));
    if (w.arena) { const r = arenaMap(addr, len, flags, fd, off); if (process.env.MMAPDBG2) console.log('MMAP2 addr=0x' + (addr >>> 0).toString(16) + ' len=0x' + (len >>> 0).toString(16) + ' flags=0x' + flags.toString(16) + ' used=' + JSON.stringify(w.arena.used.map(([a,b])=>[a.toString(16),b.toString(16)]).filter(([a,b])=>parseInt(b,16)>0x60000000)) + ' -> ' + (r === -1 ? 'FAIL' : '0x' + (r >>> 0).toString(16))); return r; }
    if (fd < 0) { const p = w.malloc(len); w.u8().fill(0, p, p + len); return p; }
    const o = w.fds.get(fd);
    if (o && o.t === 'ovl') { const p = w.malloc(len); w.u8().fill(0, p, p + len); w.putBytes(p, o.ov.read(o.rel, Number(BigInt.asIntN(64, BigInt(off))), len)); return p; }
    if (!o || o.t !== 'host') { setErr(EBADF); return -1; }
    const buf = Buffer.alloc(len);
    const got = fs.readSync(o.hfd, buf, 0, len, Number(BigInt.asIntN(64, BigInt(off))));
    const p = w.malloc(len); w.u8().fill(0, p, p + len); w.putBytes(p, Uint8Array.from(buf.subarray(0, got)));
    if (flags & 1) sharedRegister(w, p, len, o.hfd, Number(BigInt.asIntN(64, BigInt(off))));   // MAP_SHARED
    return p;
  };
  // sscanf（C locale）：支援空白、字面字元、%d %i %u %x %o %s %c %n，長度修飾 h/l/ll（wasm32 的 long 為 4 位元組）
  const scanf = (strP, fmtP, va) => {
    const s = w.cstr(strP), f = w.cstr(fmtP), ar = vaReader(va);
    let si = 0, count = 0;
    for (let fi = 0; fi < f.length; fi++) {
      const c = f[fi];
      if (/\s/.test(c)) { while (si < s.length && /\s/.test(s[si])) si++; continue; }
      if (c !== '%') { if (s[si] !== c) break; si++; continue; }
      fi++;
      let len = '';
      while (fi < f.length && /[hlLqjzt]/.test(f[fi])) len += f[fi++];
      const conv = f[fi];
      if (conv === '%') { if (s[si] !== '%') break; si++; continue; }
      if (conv === 'n') { const p = ar.i32(); if (p) w.wr32(p, si); continue; }
      if (conv !== 'c') while (si < s.length && /\s/.test(s[si])) si++;
      if (si >= s.length && conv !== 'n') break;
      if ('diuxXo'.includes(conv)) {
        const rest = s.slice(si);
        const re = conv === 'x' || conv === 'X' ? /^[+-]?(0[xX])?[0-9a-fA-F]+/
          : conv === 'o' ? /^[+-]?[0-7]+/
          : conv === 'i' ? /^[+-]?(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/
          : /^[+-]?[0-9]+/;
        const m = re.exec(rest);
        if (!m) break;
        const text = m[0];
        const neg = text[0] === '-';
        let body = text.replace(/^[+-]/, '');
        let radix = conv === 'x' || conv === 'X' ? 16 : conv === 'o' ? 8 : 10;
        if (conv === 'i') {
          if (/^0[xX]/.test(body)) { radix = 16; body = body.slice(2); }
          else if (/^0/.test(body)) radix = 8;
        } else if (radix === 16 && /^0[xX]/.test(body)) body = body.slice(2);
        let v = parseInt(body, radix) >>> 0;
        if (neg) v = (-v) >>> 0;
        const p = ar.i32();
        if (len === 'll' || len === 'j' || len === 'q') { w.wr32(p, v); w.wr32(p + 4, 0); }
        else if (len === 'h') { w.u8()[p] = v & 0xff; w.u8()[p + 1] = (v >> 8) & 0xff; }
        else w.wr32(p, v);
        si += text.length; count++;
      } else if (conv === 's') {
        const m = /^\S+/.exec(s.slice(si));
        if (!m) break;
        const p = ar.i32();
        w.putBytes(p, Buffer.from(m[0] + '\0', 'latin1'));
        si += m[0].length; count++;
      } else if (conv === 'c') {
        const p = ar.i32();
        w.u8()[p] = s.charCodeAt(si) & 0xff; si++; count++;
      } else break;
    }
    return count;
  };
  L.__isoc99_sscanf = (strP, fmtP, va) => scanf(strP, fmtP, va);
  L.sscanf = L.__isoc99_sscanf;
  // munmap：arena 內的區段真正釋放（可被之後的映射重用）；區外（客體區段）為無動作，記入偏離清單
  L.munmap = (addr, len) => {
    sharedUnmap(w, addr);
    notePerm(addr, len, 0);
    if (w.arena && addr >= w.arena.base && addr < w.arena.end) arenaCarve(addr, addr + Math.ceil(len / PG) * PG);
    return 0;
  };
  // mprotect：平坦記憶體沒有頁保護位元（PLAN §12），保護變更以成功回報，不改變內容
  L.mprotect = (addr, len, prot) => { notePerm(addr, len, prot & 2 ? 0 : 1); return 0; };
  // uname：struct utsname（6 欄位，各 65 位元組）；報告與 WSL 的 Linux i686 宿主相同的欄位值
  // glibc ctype 表（C locale，ASCII）：索引可到 -128..255；位元值與 glibc 小端序的 _IS* 相同
  let ctypeB = 0, ctypeLow = 0, ctypeUp = 0;
  const ctypeTables = () => {
    if (ctypeB) return;
    const bits = { upper: 0x100, lower: 0x200, alpha: 0x400, digit: 0x800, xdigit: 0x1000, space: 0x2000,
      print: 0x4000, graph: 0x8000, blank: 0x1, cntrl: 0x2, punct: 0x4, alnum: 0x8 };
    const tb = w.malloc(384 * 2), base = tb + 128 * 2;
    const tl = w.malloc(384 * 4), baseL = tl + 128 * 4;
    const tu = w.malloc(384 * 4), baseU = tu + 128 * 4;
    const u8 = w.u8();
    for (let i = -128; i < 256; i++) {
      let v = 0;
      if (i >= 0 && i < 128) {
        const ch = String.fromCharCode(i);
        if (/[A-Z]/.test(ch)) v |= bits.upper | bits.alpha | bits.alnum | bits.print | bits.graph;
        if (/[a-z]/.test(ch)) v |= bits.lower | bits.alpha | bits.alnum | bits.print | bits.graph;
        if (/[0-9]/.test(ch)) v |= bits.digit | bits.alnum | bits.print | bits.graph;
        if (/[0-9a-fA-F]/.test(ch)) v |= bits.xdigit;
        if (/[ \t\n\v\f\r]/.test(ch)) v |= bits.space;
        if (ch === ' ' || ch === '\t') v |= bits.blank;
        if (i < 32 || i === 127) v |= bits.cntrl;
        if (i >= 32 && i < 127 && !/[A-Za-z0-9 ]/.test(ch)) v |= bits.punct | bits.print | bits.graph;
        if (ch === ' ') v |= bits.print;
        w.wr32(baseL + i * 4, ch.toLowerCase().charCodeAt(0));
        w.wr32(baseU + i * 4, ch.toUpperCase().charCodeAt(0));
      } else {
        w.wr32(baseL + i * 4, i & 0xffffffff);
        w.wr32(baseU + i * 4, i & 0xffffffff);
      }
      u8[base + i * 2] = v & 0xff;
      u8[base + i * 2 + 1] = (v >> 8) & 0xff;
    }
    ctypeB = w.malloc(4); w.wr32(ctypeB, base);
    ctypeLow = w.malloc(4); w.wr32(ctypeLow, baseL);
    ctypeUp = w.malloc(4); w.wr32(ctypeUp, baseU);
  };
  L.__ctype_b_loc = () => { ctypeTables(); return ctypeB; };
  L.__ctype_tolower_loc = () => { ctypeTables(); return ctypeLow; };
  L.__ctype_toupper_loc = () => { ctypeTables(); return ctypeUp; };
  L.uname = (bufP) => {
    const fields = ['Linux', 'localhost', '5.15.0', '#1 SMP', 'i686', ''];
    w.u8().fill(0, bufP, bufP + 6 * 65);
    fields.forEach((f, i) => w.putBytes(bufP + i * 65, Buffer.from(f + '\0', 'latin1')));
    return 0;
  };

  // pthread TLS（單執行緒）：NtCurrentTeb 以 teb_key 取值；未設定者回傳 w.tebValue
  L.pthread_key_create = (keyP) => { const k = w.nextKey++; w.wr32(keyP, k); return 0; };
  L.pthread_setspecific = (k, v) => { w.tls.set(k, v); return 0; };
  L.pthread_getspecific = (k) => (w.tls.has(k) ? w.tls.get(k) : w.tebValue);
  L.pthread_self = () => 1;
  L.pthread_mutex_lock = () => 0;
  L.pthread_mutex_unlock = () => 0;

  // 即時存檔（savestate.js）：閉包裡的狀態。同一個 w 會再呼叫 LIBC（boot、getenv），真正給模組用的是第一份
  if (!w.libcState) w.libcState = {
    get: () => ({ curLocale, localeStr, dirs, files, umaskVal, tmBuf, realOffset, ctypeB, ctypeLow, ctypeUp }),
    set(s) {
      for (const [a, b] of [[curLocale, s.curLocale], [localeStr, s.localeStr], [dirs, s.dirs], [files, s.files]]) { a.clear(); for (const [k, v] of b) a.set(k, v); }
      ({ umaskVal, tmBuf, realOffset, ctypeB, ctypeLow, ctypeUp } = s);
    },
  };
  return L;
}

// 即時存檔（savestate.js）：本模組層的狀態（宿主檔案位置、兩邊共用的映射）
const cdPlan = () => globalThis.__faVirtualCdrom || null;   // 光碟音軌播放位置
const cdToc = (tracks) => {
  const entries = [{ number: 1, control: 0x04, sector: 150 }];
  let sector = 150 + 75 * 10;   // 資料軌占位 10 秒（實際檔案走 overlay，不經 raw read）
  for (let i = 0; i < tracks.length; i++) {
    entries.push({ number: i + 2, control: 0x00, sector });
    sector += Math.max(75, Math.ceil((tracks[i].pcm ? tracks[i].pcm.byteLength : 0) / 2352));
  }
  entries.push({ number: 0xaa, control: 0x00, sector });
  return entries;
};
const cdRangePcm = (tracks, fromSector, toSector) => {
  // sector 區間 PCM（缺口補零），不經 guest memory；整段一次取出，
  // 分塊傳輸由 worker_entry 負責（長軌串流 pump 是後續優化）。
  const out = new Uint8Array(Math.max(0, toSector - fromSector) * 2352);
  const entries = cdToc(tracks);
  for (let s = fromSector; s < toSector; s++) {
    for (let i = 0; i < tracks.length; i++) {
      if (s >= entries[i + 1].sector && s < entries[i + 2].sector && tracks[i].pcm) {
        const src = new Uint8Array(tracks[i].pcm.buffer || tracks[i].pcm, tracks[i].pcm.byteOffset || 0, tracks[i].pcm.byteLength);
        const off = (s - entries[i + 1].sector) * 2352;
        if (off < src.byteLength)
          out.set(src.subarray(off, Math.min(src.byteLength, off + 2352)), (s - fromSector) * 2352);
      }
    }
  }
  return out;
};
/** 讀檔之後：頁面上正在播的光碟音樂切掉，照存檔的進度接著播（暫停中的等客體叫繼續才送） */
function cdAudioResync() {
  const plan = cdPlan(), sink = globalThis.__faCdAudioSink; if (!plan || typeof sink !== 'function') return; sink({ action: 'stop' });
  const pl = plan.__play; if (!pl) return; if (pl.state === 'paused') { pl.reload = true; return; } if (pl.state !== 'playing') return;
  const from = pl.startSector + Math.floor((Date.now() - pl.startedAt) / 1000 * 75); if (from < pl.endSector) sink({ action: 'play', fromSector: from, toSector: pl.endSector, pcm: cdRangePcm(plan.audioTracks || [], from, pl.endSector) });
}
const hostState = { get: () => ({ hpos, maps: SHARED_MAPS, cdPlay: cdPlan() && cdPlan().__play }), set(s) { if (cdPlan()) cdPlan().__play = s.cdPlay || undefined; hpos.clear(); for (const [k, v] of s.hpos) hpos.set(k, v); SHARED_MAPS.length = 0; SHARED_MAPS.push(...s.maps); } };

module.exports = { Wsrv, WASM, LIBC, HOST_ROOT, UID, ENV, hostState, cdAudioResync };

if (require.main === module) {
  (async () => {
    const w = await new Wsrv().load();
    console.log('loaded', WASM, 'request size', w.exp.wsrv_request_size(), 'reply size', w.exp.wsrv_reply_size());
    console.log('boot', w.boot());
  })().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
}
