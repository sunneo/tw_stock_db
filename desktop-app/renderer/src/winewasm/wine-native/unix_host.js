// M1 B4：Unix 側（unix_min.wasm，真 Wine unix 程式碼）的宿主。
// - 與客體共用線性記憶體（--import-memory）；指標直接可用。
// - libc 墊片與 fd 表來自 wsrv_host.js 的 LIBC（伺服端與 Unix 側共用同一實作）。
// - Unix 側專屬的傳輸與握手以掛鉤設定：寫入 request fd → 伺服端 wsrv（Wsrv.call）；
//   伺服端通道的 connect／recvmsg（版本 855＋請求 fd）／sendmsg（交出 fd，登記 inflight）；
//   回覆佇列依 init_first_thread 的 reply_fd 對應管線。
// - NtCurrentTeb 在 unix 側是 pthread_getspecific(teb_key)（thread.c:1596）：TLS 墊片回傳宿主設定的 TEB。
// - wineserver 的啟動（posix_spawn）與 socket 檔：in-process 模擬（見 PLAN §18）。
// 任何未實作的匯入呼叫即丟錯（具名存根），不靜默。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Wsrv, LIBC, HOST_ROOT } = require('./wsrv_host.js');
const memScan = require('./mem_scan.js');

const SERVER_PROTOCOL_VERSION = 855;   // server_protocol.h:6778
const UNIX_WASM = path.join(os.tmpdir(), 'unix_min.wasm');
const SOCKET_NAME = 'socket';          // server.c 的 SOCKETNAME
const LIBC_TRACE = new Set((process.env.LIBC_TRACE || '').split(',').filter(Boolean));   // 差分除錯器：匯入呼叫追蹤（見 loadUnix）

// shared guest RAM（WINE_AUDIO_WORKER=1）：現行 unix_min.wasm 的 env.memory import 宣告非 shared
// （flags=0、initial=17、無 maximum），餵 SharedArrayBuffer-backed memory 會 LinkError
// （mismatch in shared state of memory, declared=0, imported=1）。正式重建路徑見 unix_link.js
// UNIX_SHARED_MEMORY=1（--shared-memory，物件需 -matomics -mbulk-memory）；但 shared 版只接受
// shared memory、非 shared 版只接受非 shared，雙資產前先比照 m0_run 的 free_ranges runtime patch：
// 只有實際拿到 SAB 時才把 import 的 limits 改成 has_max+shared 並補 maximum，其餘位元組不動。
function patchSharedMemoryImport(bytes, maxPages) {
  const leb = (b, i) => { let r = 0, s = 0; for (;;) { const x = b[i++]; r |= (x & 0x7f) << s; if (!(x & 0x80)) return [r, i]; s += 7; } };
  const enc = (v) => { const o = []; do { let x = v & 0x7f; v >>>= 7; if (v) x |= 0x80; o.push(x); } while (v); return Buffer.from(o); };
  let i = 8;
  while (i < bytes.length) {
    const hdr = i, sec = bytes[i]; let size; [size, i] = leb(bytes, i + 1);
    const start = i, end = i + size;
    if (sec === 2) {
      let cnt, j; [cnt, j] = leb(bytes, i);
      for (let k = 0; k < cnt; k++) {
        let n; [n, j] = leb(bytes, j); j += n; [n, j] = leb(bytes, j); j += n;
        const kind = bytes[j++];
        if (kind === 0) { [, j] = leb(bytes, j); }
        else if (kind === 1) { j++; let f; [f, j] = leb(bytes, j); [, j] = leb(bytes, j); if (f & 1) [, j] = leb(bytes, j); }
        else if (kind === 3) { j += 2; }
        else if (kind === 2) {
          const flagsAt = j; let flags, init; [flags, j] = leb(bytes, j); [init, j] = leb(bytes, j);
          if (flags & 2) return bytes;   // 已是 shared 版資產，不動
          if (flags & 1) [, j] = leb(bytes, j);   // 舊 maximum 以 maxPages 取代
          const body = Buffer.concat([bytes.subarray(start, flagsAt), enc(flags | 3), enc(init), enc(maxPages), bytes.subarray(j, end)]);
          return Buffer.concat([bytes.subarray(0, hdr), Buffer.from([2]), enc(body.length), body, bytes.subarray(end)]);
        }
      }
    }
    i = end;
  }
  return bytes;
}

class UnixHost {
  // arena：Unix 側匿名／檔案映射的配置區，預設 0x20000000..0x40000000（512 MiB）。
  // 舊預設 0x01400000..0x01FD0000 只有約 11.8 MiB，字型檔（微軟正黑體 21 MB、新細明體 27 MB）以映射讀入會配置失敗（FreeType 靜默放棄該 face）。
  // 0x10000000 以上的 fixed 範圍、堆積（0x02000000..0x0f000000）與客體映像都在區外；頁權限表與快取在記憶體頂端（0x80200000 以上）。
  // 上限必須低於 x86_subset 的 cacheBase（頁權限表、狀態區、快取區在記憶體頂端；曾因上限取 MEM_BYTES 而把頁權限表清零）。
  // 客體映像、堆疊、TEB 等皆在區外；堆積上限也設在區前，兩者不得重疊（原先 malloc 堆積長進客體堆疊，NLS 映射被配到 0x260000）。
  constructor({ memory, teb, cfgDir = '/wineprefix', overlays = [], arena = { base: 0x20000000, end: 0x40000000 }, trace = null }) {
    this.trace = trace;   // 差分除錯器：TraceSink（trace.js），記錄 wineserver 請求完成事件（layer 'srv'）；null 則不記錄
    this.overlays = overlays;   // 宿主檔案覆蓋層（host_overlay.js）：兩個 Wsrv 實例共用
    this.memory = memory;
    this.arena = arena;
    this.teb = teb;
    this.cfgDir = cfgDir;
    this.reqChunks = []; this.reqLen = 0;   // §2.174 request 位元組佇列（chunk＋長度，取代逐 byte 數字陣列）
    this.pending = null;
    this.replyQ = null;
    this.handshook = false;
    this.serverStarted = false;
    this.codes = null;
    this.winClass = new Map();
    // §2.157 REQSTATS=1 量測專用：wineserver request 分段（dispatch/srv.call/reqAppend/reply
    // 位元組＋逐 code 次數/毫秒），發布到 globalThis 供 sampler 讀；未開時只多一個 boolean 檢查。
    this.reqStats = process.env.REQSTATS ? { n: 0, dispatchMs: 0, srvCallMs: 0, reqAppendMs: 0, reqAppendCalls: 0, reqBytes: 0, replyBytes: 0, byCode: {} } : null;
    if (this.reqStats) globalThis.__wineReqStats = this.reqStats;
    this.lastDialog = 0; this.dialogCount = 0; this.dialogOrder = new Map(); // hwnd -> SDlgDialog 建立序號（§2.258）   // 最新 SDlgDialog hwnd，fErase 修正只套其子 SDlgStatic（隱藏的舊 dialog static 直寫 surface 會蓋畫面，diablo261）   // hwnd -> class name（create_window var），SDlgStatic erase 修正用（見 dispatch）
  }

  async init() {
    this.srv = await new Wsrv().load();     // 真 wineserver 模組（自己的記憶體）
    if (globalThis.__winePhase) globalThis.__winePhase('wsrvLoaded');   // 啟動分段量測 hook（sampler 設定；正式版未設定時為 no-op，§2.104）
    this.srv.tidOf = (hwnd) => (this.winClass.get(hwnd >>> 0) || {}).tid || 0;
    this.srv.tebValue = this.teb;
    this.srv.overlays = this.overlays;
    this.ctx = new Wsrv();                  // Unix 側上下文（掛在共用記憶體上）
    this.ctx.mem = this.memory;
    this.ctx.srvRef = this.srv;             // 客體等不到回覆時推進伺服端計時器用（wsrv_host.js 的 read）
    this.ctx.tebValue = this.teb;
    this.ctx.overlays = this.overlays;
    // fixed：arena 之外、可供 MAP_FIXED 的範圍。KUSER_SHARED_DATA 固定在 0x7ffe0000（virtual_map_user_shared_data 映射它，原生相同）。
    this.ctx.arena = { base: this.arena.base, end: this.arena.end, used: [[0x00f00000, 0x00f01000], [0x00f01000, 0x00f02000], [0x00f02000, 0x00f82000]], fixed: [[0x7ffe0000, 0x7ffe1000], [0x00400000, 0x00f00000], [0x00f82000, 0x01000000], [0x10000000, 0x20000000], [0x60000000, 0x7c000000], [0x7c000000, 0x7ffe0000]] };   // KUSER_SHARED_DATA + 0xf00000 鏡像頁保留（2026-12-22：Present 的 surface 寫入曾覆寫鏡像 TickCount，fixed 挖洞＋used 登記使配置器避開該頁）；主程式區（exe 的偏好基址 0x400000）；DLL 映射區（伺服端 map_addr 範圍）
    this.ctx.heapLimit = this.arena.base;
    this.codes = require('./request_codes.json');   // server_protocol.h 的 enum request（由 wsrv_hello.requestCodes() 產生；網頁版不能讀 Wine 原始碼）
    this.wireHooks();
    return this;
  }

  // ---- 請求傳輸 ----
  reqAppend(bytes) {
    const rsT0 = this.reqStats ? performance.now() : 0;
    if (this.reqStats) { this.reqStats.reqAppendCalls++; this.reqStats.reqBytes += bytes.length; }
    try { return this.reqAppendInner(bytes); }
    finally { if (this.reqStats) this.reqStats.reqAppendMs += performance.now() - rsT0; }
  }
  reqAppendInner(bytes) {
    const RS = this.srv.exp.wsrv_request_size();
    // §2.174 fast path：常見形狀是 header 一寫、var 一寫（或合併一寫），直接 dispatch，
    // 不經逐 byte push/splice 的數字陣列（§2.157 量測 reqAppend 2.57 秒/50 秒含 dispatch）。
    if (!this.pending && this.reqLen === 0 && bytes.length >= RS) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const reqSize = dv.getUint32(4, true);
      if (bytes.length === RS + reqSize) { this.dispatch(dv.getInt32(0, true), Buffer.from(bytes.subarray(0, RS)), reqSize ? Uint8Array.from(bytes.subarray(RS)) : new Uint8Array(0)); return; }
      if (bytes.length === RS && reqSize > 0) { this.pending = { code: dv.getInt32(0, true), reqSize, header: Buffer.from(bytes), varChunks: [], varLen: 0 }; return; }
    }
    if (this.pending && this.reqLen === 0 && this.pending.varChunks) {
      const need = this.pending.reqSize - this.pending.varLen;
      if (bytes.length === need) {
        const p = this.pending; this.pending = null;
        this.dispatch(p.code, p.header, p.varChunks.length ? Buffer.concat([...p.varChunks, Buffer.from(bytes)], p.reqSize) : Uint8Array.from(bytes));
        return;
      }
      if (bytes.length < need) { this.pending.varChunks.push(Buffer.from(bytes)); this.pending.varLen += bytes.length; return; }
    }
    // 一般形狀（header/var 被切碎或多 request 合併）：chunk 佇列，take 以 memcpy 組裝
    this.reqChunks.push(Buffer.from(bytes)); this.reqLen += bytes.length;
    for (;;) {
      if (!this.pending) {
        if (this.reqLen < RS) return;
        const hdr = this.reqTake(RS);
        this.pending = { code: hdr.readInt32LE(0), reqSize: hdr.readUInt32LE(4), header: hdr, varChunks: [], varLen: 0 };
      }
      const need = this.pending.reqSize - this.pending.varLen;
      if (need > 0) {
        if (this.reqLen === 0) return;
        const take = this.reqTake(Math.min(need, this.reqLen));
        this.pending.varChunks.push(take); this.pending.varLen += take.length;
      }
      if (this.pending.varLen < this.pending.reqSize) return;
      const p = this.pending; this.pending = null;
      this.dispatch(p.code, p.header, p.varChunks.length === 1 ? p.varChunks[0] : Buffer.concat(p.varChunks, p.reqSize));
    }
  }
  reqTake(n) {
    const parts = []; let left = n;
    while (left > 0) {
      const head = this.reqChunks[0];
      if (head.length <= left) { parts.push(head); this.reqChunks.shift(); left -= head.length; }
      else { parts.push(head.subarray(0, left)); this.reqChunks[0] = head.subarray(left); left = 0; }
    }
    this.reqLen -= n;
    return parts.length === 1 ? Buffer.from(parts[0]) : Buffer.concat(parts, n);
  }

  // 協作執行緒沒有自己的伺服端連線，結束後伺服端不會知道（真 wineserver 靠連線關閉）。由主執行緒身分
  // 開它的 handle 再 terminate_thread，讓伺服端標記結束、記下結束碼並正常叫醒等待者。
  reapCoopThread(tid, exitCode) {
    const req = (code, a, b, c) => { const q = Buffer.alloc(64); q.writeUInt32LE(a >>> 0, 12); q.writeUInt32LE(b >>> 0, 16); q.writeUInt32LE(c >>> 0, 20); return this.srv.call(code, q, null); };
    const o = req(this.codes.open_thread, tid, 0x1fffff, 0);
    if (o.status || o.reply.length < 12) return false;
    const handle = Buffer.from(o.reply).readUInt32LE(8);
    const t = req(this.codes.terminate_thread, handle, exitCode, 0);
    req(this.codes.close_handle, handle, 0, 0);
    return !t.status;
  }

  dispatch(code, header, varBytes) {
    const rsT0 = this.reqStats ? performance.now() : 0;
    if (code === this.codes.init_first_thread) {
      // reply_fd（@24）對應的管線寫端 → 此執行緒的回覆佇列（管線讀端由 unix 側的 read(reply_fd) 取得）
      const rf = header.readInt32LE(24);
      const o = this.ctx.fds.get(rf);
      if (!o || o.t !== 'pipe_w') throw new Error('init_first_thread 的 reply_fd ' + rf + ' 不是管線寫端');
      this.replyQ = o.q;
      // §2.164：主執行緒 wait_fd（reply_fd 後一字，@28）寫端佇列＝主執行緒 wake_up_reply 落點，
      // 協作執行緒結束時排程器合成 wake 寫入（見 m0_run.js CoopExit）。主執行緒走
      // init_first_thread 不是 init_thread，先前誤抓 coop 的 waitQ。
      const mwo = this.ctx.fds.get(header.readInt32LE(28));
      if (process.env.WINE_COOP_DEBUG) console.log('COOP init_first_thread hdr=' + Array.from({length: Math.min(12, header.length >> 2)}, (_, i) => header.readInt32LE(i * 4)).join(',') + ' waitFdType=' + (mwo ? mwo.t : 'none'));
      if (mwo && mwo.t === 'pipe_w') this.mainWaitQ = mwo.q;
    }
    if (code === this.codes.init_thread) {
      // §2.163 協作式執行緒：新執行緒的回覆佇列（init_thread_request.reply_fd 偏移 16、wait_fd 20；實測 hdr=6,0,0,-1,165,167,…）
      const rf = header.readInt32LE(16);
      const o = this.ctx.fds.get(rf);
      if (process.env.WINE_COOP_DEBUG) console.log('COOP init_thread reply_fd=' + rf + ' fd=' + (o ? o.t : 'none') + ' hdr=' + Array.from({length: Math.min(12, header.length >> 2)}, (_, i) => header.readInt32LE(i * 4)).join(','));
      if (o && o.t === 'pipe_w') this.replyQ = o.q;
      // §2.164：wait_fd（偏移 20）寫端的佇列＝server wake_up_reply 落點，存下供排程器在 replay 前檢查
      const wo = this.ctx.fds.get(header.readInt32LE(20));
      if (wo && wo.t === 'pipe_w') {
        (this.coopWaitQs = this.coopWaitQs || []).push(wo.q);
        // §2.164：第一個 init_thread 是主執行緒，其 waitQ 是主執行緒 wake_up_reply 落點；
        // 協作執行緒 terminate 後 server 不喚醒等 thread handle 的主執行緒（真 wineserver 靠
        // 該執行緒連線關閉觸發 thread_destroy，我們共用連線），排程器需合成 wake 寫入此佇列。
        // mainWaitQ 在 init_first_thread 抓（主執行緒不走 init_thread）
      }
    }
    if (process.env.UNIX_TRACE && code === this.codes.map_view) {
      // map_view_request（server_protocol.h）：mapping @12、access @16、base @24(8)、size @32(8)、start @40(8)
      const hv = new DataView(header.buffer, header.byteOffset, header.length);
      console.log('MAPDBG map_view mapping=0x' + hv.getUint32(12, true).toString(16) + ' access=0x' + hv.getUint32(16, true).toString(16) +
        ' base=0x' + hv.getBigUint64(24, true).toString(16) + ' size=0x' + hv.getBigUint64(32, true).toString(16) +
        ' start=0x' + hv.getBigUint64(40, true).toString(16) + ' hdr_len=' + header.length);
    }
    // 輸入注入（§2.23）：客體要取訊息（get_message）時，先把腳本的下一個輸入事件送進佇列，之後的回覆才看得到它
    if (this.srv.inputDebug && (code === this.codes.get_message || code === this.codes.get_queue_status)) console.log('REQ', code === this.codes.get_message ? 'get_message' : 'get_queue_status', 'pending=' + this.srv.inputPending());
    if (code === this.codes.get_message && this.srv.inputPending()) this.srv.feedInput();
    // 協作執行緒：記下結束碼（CoopExit 時用）；客體 TerminateThread 別的協作執行緒時，排程器要跟著停掉它
    if (code === this.codes.terminate_thread && header.length >= 20) {
      const th = header.readUInt32LE(12);
      if (th === 0xfffffffe) { if (typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning) this.coopExitCode = header.readInt32LE(16); }
      else {
        const q = Buffer.alloc(64); q.writeUInt32LE(th, 12);
        const gi = this.srv.call(this.codes.get_thread_info, q, null);   // reply：pid @8、tid @12
        if (!gi.status && gi.reply.length >= 16) (this.coopKilled = this.coopKilled || new Set()).add(Buffer.from(gi.reply).readUInt32LE(12));
      }
    }
    const rsSrvT0 = this.reqStats ? performance.now() : 0;
    let r = this.srv.call(code, Uint8Array.from(header), varBytes.length ? varBytes : null);
    if (this.con) r = this.con.after(code, r);   // 內建主控台視窗（console_host.js）：代替 conhost 回答請求
    if (globalThis.__wineRegJournal) globalThis.__wineRegJournal.onRequest(code, header, varBytes, r);   // 永久保存的登錄檔變更（reg_journal.js）
    if (this.overlays.onHostClose && (this.tickN = (this.tickN | 0) + 1 & 63) === 0) this.overlays.onHostClose();   // 主控台程式沒有時間片迴圈：順著伺服端請求檢查要不要寫回（自己有節流）
    if (this.reqStats) this.reqStats.srvCallMs += performance.now() - rsSrvT0;
    // §2.174：prop 變更／視窗生滅使 m0_run 的 GetProp 快取全清（不猜 header 偏移）
    if ((code === this.codes.set_window_property || code === this.codes.remove_window_property || code === this.codes.destroy_window || code === this.codes.create_window) && globalThis.__winePropCacheClear) globalThis.__winePropCacheClear();
    if (code === this.codes.create_window && !r.status && r.reply.length >= 12) {
      const cls = Buffer.from(varBytes).toString('utf16le').replace(/\0.*$/s, '');
      const hwnd = Buffer.from(r.reply).readUInt32LE(8);
      this.winClass.set(hwnd, { cls, parent: header.length >= 16 ? header.readUInt32LE(12) : 0, tid: new DataView(this.ctx.mem.buffer).getUint32(this.ctx.tebValue + 0x24, true) });   // tid＝TEB.ClientId.UniqueThread：頁面投遞訊息（關閉視窗、叫醒）要指明執行緒
      if (cls === 'SDlgDialog') { this.lastDialog = hwnd; this.dialogCount++; this.dialogOrder.set(hwnd, this.dialogCount); }
    }
    // 視窗銷毀告知宿主：頁面把疊上去的選單／對話框拿掉、關掉它自己的外框（destroy_window_request.handle @12）。
    // 這行曾在 12-18 被誤刪，關掉的對話框因此一直留在畫面上（GLQuake 的進度窗）。
    if (code === this.codes.destroy_window && !r.status && header.length >= 16 && this.ctx && this.ctx.forgetGuiSurface) this.ctx.forgetGuiSurface(header.readUInt32LE(12));   // 不再補送它的畫面
    if (code === this.codes.destroy_window && !r.status && header.length >= 16 && this.ctx && this.ctx.onGuiWindow) this.ctx.onGuiWindow({ hwnd: header.readUInt32LE(12), x: 0, y: 0, w: 0, h: 0, gone: true });
    if (code === this.codes.destroy_window && header.length >= 16) {
      const _dhw = header.readUInt32LE(12), _dord = this.dialogOrder.get(_dhw) || 0;
      this.winClass.delete(_dhw); this.dialogOrder.delete(_dhw);
      // §2.265：SDlgDialog destroy 後對仍存活的（WINE_SHELL_INVALIDATE=0 關閉）
      // 前一序號 dialog 送 redraw_window(RDW_INVALIDATE|RDW_ERASE|RDW_ALLCHILDREN)。
      // 假說：wineserver destroy 未 invalidate 被遮住的 shell dialog，shell paint 時機
      // 錯過下一個 dialog 顯示前窗口，composite 殘留前一 dialog 的按鈕字（name 殘字）。
      if (process.env.WINE_SHELL_INVALIDATE !== '0' && _dord >= 2) {
        let _prev = 0, _po = 0;
        for (const [h2, o2] of this.dialogOrder) if (o2 < _dord && o2 > _po) { _po = o2; _prev = h2; }
        if (_prev) {
          const _rb = Buffer.alloc(64);
          _rb.writeUInt32LE(_prev >>> 0, 12); _rb.writeUInt32LE(0x85, 16);
          const _rr = this.srv.call(this.codes.redraw_window, _rb, null);
          console.log('SHELLINV destroyed=0x' + _dhw.toString(16) + ' order=' + _dord + ' prev=0x' + _prev.toString(16) + ' prevOrder=' + _po + ' status=' + _rr.status);
        }
      }
    }
    // Storm SDlgStatic fErase 修正（Diablo 主選單 logo，HANDOFF 2.143/2.144）：SDlgBeginPaint
    // 以 PAINTSTRUCT.fErase 決定是否 SDlgDrawBitmap；每幀 InvalidateRect(hwnd,NULL,FALSE) 後
    // BeginPaint 的 get_update_region（input flags 0x2f）reply flags 後續只剩 0x4，fErase=0，
    // logo 永不重畫、停在首次未初始化複製的雜訊。首次 paint reply flags=0x7（清 ERASE bit
    // 後為 0x3）時 fErase=1；實證補 bit（0x7/0x5）會送 WM_ERASEBKGND 擦黑、只清 0x4（0x0）
    // fErase 仍 0，設為 0x3 才 fErase=1 且不經 erase。範圍限最新 SDlgDialog 的 SDlgStatic
    // 子視窗且 parent dialog 建立序號>=2（§2.258：class/name 共用 banner static 的 parent 是 dialog#3，
    // lastDialog 已移到 class#4/name#5，舊 parent===lastDialog 條件把修正擋掉、banner 條紋不退；
    // 能走到 get_update_region 即正在 paint，隱藏舊 static 不 paint 不受影響，d275a FERASEDBG 實證）。
    // §2.259：title dialog(#1) 一併納入（預設序號>=1，WINE_FERASE_MIN_ORDER=2 回舊）——
    // §2.143 的 palette fade 干擾是 §2.186 palette cache／§2.224 timer 修復之前；d276 A/B
    // title logo 雜訊矩形消失、火焰 DIABLO 正確，menu26 截圖 hash 與舊行為完全相同（無洋紅），
    // title 幀 9->88、median 0.130->0.067 秒/幀。隱藏舊 static 不 paint 不受影響（同 §2.258）。
    if (process.env.GUIDBG && code === this.codes.get_message) {
      const hw=[]; for(let i=12;i<44&&i+4<=header.length;i+=4) hw.push(header.readUInt32LE(i).toString(16));
      const rw=[]; const rb=Buffer.from(r.reply||[]); for(let i=0;i<48&&i+4<=rb.length;i+=4) rw.push(rb.readUInt32LE(i).toString(16));
      console.log('MSGDBG dc='+this.dialogCount+' last='+this.lastDialog.toString(16)+' st='+(r.status>>>0).toString(16)+' hdr='+hw.join(',')+' rep='+rw.join(','));
    }
    if (process.env.GUIDBG && (code === this.codes.set_win_timer || code === this.codes.kill_win_timer)) {
      console.log('TIMERDBG code=' + code + ' status=' + r.status + ' hdr=' + Buffer.from(header.subarray(0, 48)).toString('hex') + ' reply=' + Buffer.from(r.reply.subarray(0, 32)).toString('hex'));
    }
    if (process.env.WINE_GHOSTDBG && (code === this.codes.create_window || code === this.codes.destroy_window || code === this.codes.redraw_window || code === this.codes.set_window_pos || code === this.codes.get_update_region)) {
      const hw = header.length >= 16 ? header.readUInt32LE(12) : 0;
      const wc = this.winClass.get(hw) || {};
      const hi = []; for (let i = 0; i + 4 <= Math.min(header.length, 64); i += 4) hi.push(header.readInt32LE(i));
      const ri = []; const rb2 = Buffer.from(r.reply || []); for (let i = 0; i + 4 <= Math.min(rb2.length, 64); i += 4) ri.push(rb2.readInt32LE(i));
      const key = code + '|' + hw.toString(16) + '|' + (wc.cls || '') + '|' + hi.slice(3, 10).join(',') + '|' + (ri[3] || 0);
      this._ghostSeen = this._ghostSeen || new Map();
      const n = (this._ghostSeen.get(key) || 0) + 1; this._ghostSeen.set(key, n);
      if (n === 1 || n % 100 === 0) console.log('GHOSTDBG n=' + n + ' code=' + code + ' hwnd=' + hw.toString(16) + ' cls=' + (wc.cls || '?') + ' parent=' + (wc.parent || 0).toString(16) + ' dc=' + this.dialogCount + ' hdr=' + hi.join(',') + ' replyLen=' + rb2.length + ' reply=' + ri.join(','));
    }
    if (process.env.GUIDBG && code === this.codes.get_update_region && header.length >= 24 && header.readUInt32LE(20) === 0x2f) {
      const wc = this.winClass.get(header.readUInt32LE(12)) || {};
      console.log('FERASEDBG hwnd=' + header.readUInt32LE(12).toString(16) + ' cls=' + wc.cls + ' parent=' + (wc.parent || 0).toString(16) + ' lastDialog=' + this.lastDialog.toString(16) + ' dialogCount=' + this.dialogCount + ' replyFlags=' + (r.reply.length >= 16 ? Buffer.from(r.reply).readUInt32LE(12).toString(16) : 'short'));
    }
    // §2.264 試驗（預設關）：WINE_FERASE_ALL=1 把 fErase 修正擴到 SDlgDialog/Button/DIABLOEDIT
    // （storm SDlgBeginPaint 反組譯：所有 SDlg 視窗皆以 ps.fErase 決定 DrawBitmap；name dialog
    // 本身 get_update_region reply flags=0x84 無 ERASE bit、children 首 paint 0x7 後續 0x4）。
    // dialog 本身的序號查自己、children 查 parent。
    const _fwc = this.winClass.get(header.length >= 16 ? header.readUInt32LE(12) : 0) || {};
    const _fclsOk = _fwc.cls === 'SDlgStatic' || (process.env.WINE_FERASE_ALL && (_fwc.cls === 'SDlgDialog' || _fwc.cls === 'Button' || _fwc.cls === 'DIABLOEDIT'));
    const _forder = this.dialogOrder.get(header.length >= 16 ? header.readUInt32LE(12) : 0) || this.dialogOrder.get(_fwc.parent) || 0;
    if (code === this.codes.get_update_region && header.length >= 24 && header.readUInt32LE(20) === 0x2f && _fclsOk && (process.env.WINE_FERASE_PARENT === 'last' ? _fwc.parent === this.lastDialog && this.dialogCount >= 2 : _forder >= (+process.env.WINE_FERASE_MIN_ORDER || 1)) && r.reply.length >= 16) {
      const rb = Buffer.from(r.reply); rb.writeUInt32LE(0x3, 12); r.reply = rb;
    }
    if (process.env.HDRDBG && /winsta|desktop|class|atom/.test(Object.keys(this.codes).find((k) => this.codes[k] === code) || '')) console.log('HDR', Object.keys(this.codes).find((k) => this.codes[k] === code), Buffer.from(header.subarray(0, 32)).toString('hex'), '=> reply', Buffer.from(r.reply.subarray(0, 24)).toString('hex'));
    if (process.env.UNIX_TRACE && varBytes.length) console.log('REQVAR', Object.keys(this.codes).find((k) => this.codes[k] === code), varBytes.length, JSON.stringify(Buffer.from(varBytes.subarray(0, 64)).toString('utf16le')));
    if (process.env.KEYDBG && (code === this.codes.set_key_value || code === this.codes.create_key || code === this.codes.open_key)) { const hv = new DataView(header.buffer, header.byteOffset, header.length); const nl = code === this.codes.set_key_value ? hv.getUint32(20, true) : 0; console.log('KEYDBG ' + Object.keys(this.codes).find((k) => this.codes[k] === code) + ' ' + Buffer.from(varBytes).subarray(0, code === this.codes.set_key_value ? nl : 200).toString('utf16le').replace(/\0.*/s, '')); }
    if (process.env.OPENMAPDBG && code === this.codes.open_mapping) console.log('OPENMAP ' + Buffer.from(varBytes).toString('utf16le') + ' -> 0x' + (r.status >>> 0).toString(16));
    if (this.trace) this.trace.emit({ layer: 'srv', name: Object.keys(this.codes).find((k) => this.codes[k] === code) || String(code), status: r.status >>> 0 });
    if ((process.env.UNIX_TRACE || process.env.MAPDBG) && code === this.codes.map_image_view) { const hv = new DataView(header.buffer, header.byteOffset, header.length); console.log('MAPDBG map_image_view base=0x' + hv.getBigUint64(16, true).toString(16) + ' size=0x' + hv.getBigUint64(24, true).toString(16)); }
    if ((process.env.UNIX_TRACE || process.env.MAPDBG) && code === this.codes.get_image_map_address && r.reply.length >= 16) { const rv = new DataView(r.reply.buffer, r.reply.byteOffset, r.reply.length); console.log('MAPDBG get_image_map_address addr=0x' + rv.getBigUint64(8, true).toString(16)); }
    if (process.env.WINDBG && /window|monitor|display|desktop/.test(Object.keys(this.codes).find(k => this.codes[k] === code) || '')) console.log('WINDBG', Object.keys(this.codes).find(k => this.codes[k] === code), 'hdr', Buffer.from(header).toString('hex').slice(0, 200), 'reply', Buffer.from(r.reply).toString('hex').slice(0, 240));
    if (process.env.UNIX_TRACE) console.log('REQ',Object.keys(this.codes).find(k => this.codes[k] === code) || code, 'status=0x' + (r.status >>> 0).toString(16), 'err=0x' + (r.reply.length >= 4 ? Buffer.from(r.reply).readUInt32LE(0).toString(16) : '?'), 'reply=' + r.reply.length + ' var=' + r.replyVar.length);
    if (process.env.WINE_COOP_PTHREAD && (code === this.codes.new_thread || code === this.codes.init_thread)) {
      // §2.163 探測：wsrv current 全域位址由 wsrv_call/wsrv_boot 反組譯得 127648（i32.load/store offset）
      const dv = this.srv.dv(), cur = dv.getUint32(127648, true);
      const words = Array.from({ length: 40 }, (_, i) => '0x' + dv.getUint32(cur + 4 * i, true).toString(16)).join(',');
      if (process.env.WINE_COOP_DEBUG) console.log('COOPCUR code=' + code + ' current=0x' + cur.toString(16) + ' heapTop=0x' + this.srv.heapTop.toString(16) + ' mem=0x' + this.srv.mem.buffer.byteLength.toString(16) + ' words=' + words + ' reply=' + Array.from({ length: Math.min(8, r.reply.length >> 2) }, (_, i) => Buffer.from(r.reply).readInt32LE(i * 4)).join(','));
    }
    if (process.env.WINE_COOP_PTHREAD && (code === this.codes.select || code === this.codes.event_op || code === this.codes.create_event || code === this.codes.new_thread || code === this.codes.init_thread || (typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning))) {
      // §2.164：event_op（31）才是 set/reset event（舊 filter 用不存在的 set_event 名稱、從未記錄）；
      // var 全字（select 的 select_op 在 apc_result 之後、舊版只印前 8 字看不到 handles）＋reply＋wsrv current 指標，
      // 用來分辨主/協作執行緒等待的 handle 集合與 current 是否被單一全域覆寫。coop 執行緒的全部請求也記錄。
      const nm = Object.keys(this.codes).find((k) => this.codes[k] === code);
      const cur = this.srv.dv().getUint32(127648, true);
      if (code === this.codes.new_thread && !r.status) {
        // §2.164：new_thread 已在 server 建真 thread 物件（reply tid/handle）；掃 wsrv heap 找 tid 欄位
        // （主執行緒 COOPCUR word17=0x24 疑 tid、word8 疑 process 指標）相同的候選 struct，
        // 之後 coop slice 期間把 current 全域切到該 struct，init_thread 才不會因 current 已初始化被拒。
        const tid = Buffer.from(r.reply).readInt32LE(8);
        const dv2 = this.srv.dv(), mainW8 = dv2.getUint32(cur + 32, true), mainTid = dv2.getUint32(cur + 68, true);
        const cands = [];
        const mainOps = dv2.getUint32(cur + 8, true);
        for (let a = 0x400000; a + 160 < this.srv.heapTop; a += 4) {
          // §2.169：thread struct word17（+68）是 tid（主執行緒 36、winmm 40、Storm 44 實測）。
          // 舊掃描只比 ops 指標，第二個 coop 執行緒會誤取第一個的 struct（cands[0]），
          // 兩個執行緒共用同一 wsrv current，select/wake 路由全混在一起（Diablo+dsound
          // Storm 執行緒等 event 164 永不醒）。以 tid 精確匹配新執行緒 struct。
          if (a !== cur && dv2.getUint32(a + 68, true) === tid && dv2.getUint32(a + 8, true) === mainOps && dv2.getUint32(a, true) > 0 && dv2.getUint32(a, true) < 100) {
            cands.push('0x' + a.toString(16) + ':' + Array.from({ length: 20 }, (_, i) => '0x' + dv2.getUint32(a + 4 * i, true).toString(16)).join(','));
            if (cands.length >= 8) break;
          }
        }
        if (process.env.WINE_COOP_DEBUG) console.log('COOPSCAN tid=' + tid + ' mainTidWord=' + mainTid + ' mainOps=0x' + mainOps.toString(16) + ' mainW8=0x' + mainW8.toString(16) + ' cands=' + cands.join(' | '));
        // §2.164：存下新 thread struct 指標供排程器切換 wsrv current（m0_run.js）；主執行緒指標一併記。
        if (cands.length) { this.coopSeen = true; this.mainSrvThread = cur; const ptr = parseInt(cands[0].split(':')[0], 16); this.coopSrvThreads = this.coopSrvThreads || []; if (!this.coopSrvThreads.includes(ptr)) this.coopSrvThreads.push(ptr); }
      }
      if (process.env.WINE_COOP_DEBUG) console.log('COOPREQ ' + nm + ' coop=' + (typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning) + ' status=0x' + (r.status >>> 0).toString(16) + ' cur=0x' + cur.toString(16) + ' hdr=' + Array.from({ length: Math.min(10, header.length >> 2) }, (_, i) => header.readInt32LE(i * 4)).join(',') + ' var=' + Array.from({ length: Math.min(16, varBytes.length >> 2) }, (_, i) => Buffer.from(varBytes).readInt32LE(i * 4)).join(',') + ' reply=' + Array.from({ length: Math.min(8, r.reply.length >> 2) }, (_, i) => Buffer.from(r.reply).readInt32LE(i * 4)).join(','));
    }
    const reply = Buffer.from(r.reply);
    reply.writeUInt32LE(r.status >>> 0, 0);         // reply_header.error
    reply.writeUInt32LE(r.replyVar.length, 4);      // reply_header.reply_size
    if (process.env.UNIX_TRACE && (code === this.codes.create_mapping || code === this.codes.get_mapping_info)) {
      // 回覆解碼（server_protocol.h）：create_mapping.handle @8；get_mapping_info.size @8(8 位元組)、flags @16、shared_file @20、total @24
      const nm = code === this.codes.create_mapping ? 'create_mapping' : 'get_mapping_info';
      const dv = new DataView(reply.buffer, reply.byteOffset, reply.length);
      if (nm === 'create_mapping') console.log('MAPDBG create_mapping handle=0x' + dv.getUint32(8, true).toString(16) + ' reply_len=' + reply.length);
      else console.log('MAPDBG get_mapping_info size=' + dv.getBigUint64(8, true) + ' flags=0x' + dv.getUint32(16, true).toString(16) + ' total=' + dv.getUint32(24, true) + ' reply_len=' + reply.length);
      if (nm === 'get_mapping_info' && r.replyVar.length >= 60) { const v = Buffer.from(r.replyVar); console.log('MAPDBG image base=0x' + v.readUInt32LE(0).toString(16) + ' entry=0x' + v.readUInt32LE(32).toString(16) + ' map_size=0x' + v.readUInt32LE(36).toString(16) + ' machine=0x' + v.readUInt16LE(56).toString(16) + ' bits=0x' + v.readUInt8(58).toString(16) + ' file_size=' + v.readUInt32LE(68)); }
    }
    if (!(typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning)) this.noteMainRequest(code, header, varBytes, r);
    if (process.env.WINE_COOP_DEBUG && this.coopSeen) { if (this.replyQ && !this.replyQ.__qid) this.replyQ.__qid = (this.__nextQid = (this.__nextQid || 0) + 1); const nm2 = Object.keys(this.codes).find((k) => this.codes[k] === code); const varStr = (r.status && varBytes.length) ? ' var=' + JSON.stringify(Buffer.from(varBytes.subarray(0, 160)).toString('utf16le')) : ''; console.log('COOPALL code=' + code + ' ' + nm2 + ' coop=' + (typeof __wineCoopRunning !== 'undefined' && __wineCoopRunning) + ' status=0x' + (r.status >>> 0).toString(16) + ' replyQid=' + (this.replyQ ? this.replyQ.__qid : -1) + varStr); }
    if (!this.replyQ) throw new Error('請求送出前未設定回覆佇列');
    for (let i = 0; i < reply.length; i++) this.replyQ.buf.push(reply[i]);
    for (let i = 0; i < r.replyVar.length; i++) this.replyQ.buf.push(r.replyVar[i]);
    if (this.reqStats) {
      const ms = performance.now() - rsT0, st = this.reqStats;
      st.n++; st.dispatchMs += ms; st.replyBytes += reply.length + r.replyVar.length;
      if (!st.codeNames) { st.codeNames = {}; for (const k of Object.keys(this.codes)) st.codeNames[this.codes[k]] = k; }
      const name = st.codeNames[code] || String(code);
      const e = st.byCode[name] || (st.byCode[name] = { n: 0, ms: 0, varBytes: 0, replyVarBytes: 0 });
      e.n++; e.ms += ms; e.varBytes += varBytes.length; e.replyVarBytes += r.replyVar.length;
    }
  }

  // 伺服端捕捉到的輸出轉給宿主；saveKey 讓即時存檔（savestate.js）能重建這個函式
  captureOut(fd) { const f = (b) => { if (this.onFdData) this.onFdData(fd, b); }; f.saveKey = 'captureOut:' + fd; return f; }

  // ---- 掛鉤（連結 Unix 側上下文與傳輸）----
  wireHooks() {
    const c = this.ctx, self = this;
    c.onRequest = (bytes) => self.reqAppend(bytes);
    c.onConnect = (fd) => {
      const o = c.fds.get(fd);
      o.t = 'srv'; self.srvFd = fd;
      self.srv.boot(self.cfgDir, c.vcwd);           // 伺服端登錄初始化＋第一個行程與執行緒
      return 0;
    };
    // recvmsg：(1) 握手：版本（855）＋請求 fd（SCM_RIGHTS）；(2) 之後為伺服端 sendmsg 交出的物件（get_handle_fd 的
    // SCM_RIGHTS：iov 內為 handle，cmsg 內為 fd）。物件以新的 client fd 代表，與伺服端的宿主 fd 共用同一檔案。
    c.onRecvmsg = (fd, msgP) => {
      const o = c.fds.get(fd);
      if (!o || o.t !== 'srv') return fail(c, 9);
      const iov = c.rd32(msgP + 8), ctl = c.rd32(msgP + 16), ctlLen = c.rd32(msgP + 20);
      if (!self.handshook) {
        self.handshook = true;
        c.wr32(c.rd32(iov), SERVER_PROTOCOL_VERSION);
        const reqFd = c.nextFd++;
        c.fds.set(reqFd, { t: 'req' });
        if (ctlLen >= 16) {
          c.wr32(ctl, 16); c.wr32(ctl + 4, 1); c.wr32(ctl + 8, 1); c.wr32(ctl + 12, reqFd);
          c.wr32(msgP + 20, 16);
        }
        c.wr32(msgP + 24, 0);
        return 4;
      }
      const d = self.srv.delivered.shift(); if (process.env.RECVDBG) console.log('RECVMSG', d && JSON.stringify(d), [...self.srv.fds].filter(([k]) => k >= 70).map(([k, v]) => k + ':' + v.t + (v.path || v.hfd || '')).join(' '));
      if (!d) return fail(c, 11);                // EAGAIN：伺服端沒有待交出的 fd
      const sobj = self.srv.fds.get(d.fd);
      if (!sobj) return fail(c, 9);
      const cfd = c.nextFd++;
      c.fds.set(cfd, sobj.t === 'host' ? { t: 'host', hfd: sobj.hfd } : { ...sobj });
      c.wr32(c.rd32(iov), d.handle);
      if (ctlLen >= 16) {
        c.wr32(ctl, 16); c.wr32(ctl + 4, 1); c.wr32(ctl + 8, 1); c.wr32(ctl + 12, cfd);
        c.wr32(msgP + 20, 16);
      }
      c.wr32(msgP + 24, 0);
      return d.len;
    };
    // 通道 sendmsg：交給伺服端的 fd 登記為 inflight（伺服端以同一代號取用，見 thread_get_inflight_fd）
    c.onSendmsg = (fd) => {
      const o = c.fds.get(fd);
      if (!o || o.t !== 'srv') return;
      const last = c.delivered[c.delivered.length - 1];
      if (!last) return;
      // client 的 fd 代號（last.fd）與伺服端自己的 fd 代號是兩個號碼空間：伺服端另配一個 fd 給這個物件（原本共用同一個號碼，會蓋掉伺服端的檔案，例如共用記憶體的暫存檔）
      const sfd = self.srv.nextFd++;
      const co = c.fds.get(last.fd);
      if (co && co.t === 'pipe_w') self.srv.fds.set(sfd, { t: 'pipe_w', q: co.q });   // 執行緒的喚醒管線：伺服端寫入，客體 read 取得（select 等待）
      else self.srv.fds.set(sfd, { t: 'capture', buf: [], onData: self.captureOut(last.fd) });
      if (!self.srv.exp.wsrv_add_inflight(last.fd, sfd)) throw new Error('伺服端 inflight 表已滿');
    };
    // wineserver 的啟動與 socket 檔（in-process 模擬）
    c.posixSpawnHook = null;
    c.statOverride = (abs, bufP) => {
      if (self.serverStarted && path.posix.basename(abs) === SOCKET_NAME) {
        const dv = c.dv();
        c.u8().fill(0, bufP, bufP + 112);
        dv.setUint32(bufP + 16, 0o140700, true);   // S_IFSOCK | 0700
        dv.setUint32(bufP + 20, 1, true);
        dv.setUint32(bufP + 24, 1000, true);
        dv.setUint32(bufP + 28, 1000, true);
        return 0;
      }
      return undefined;
    };
    // 伺服端目錄：伺服端啟動後建立自己的 server-<dev>-<ino>（由宿主代為建立）
    // 名稱格式 server-<dev>-<ino>，兩者皆為十六進位（server.c 的 server_dir）
    c.mkdirOnChdir = (abs) => self.serverStarted && /\/server-[0-9a-f]+-[0-9a-f]+$/.test(abs);
    // 環境、TLS、行程：
    const L = {};
    L.posix_spawn = (pidP) => { self.serverStarted = true; if (pidP) c.wr32(pidP, 4242); return 0; };
    L.waitpid = (pid, statP) => { if (statP) c.wr32(statP, 0); return pid; };
    // 動態載入（wasm 沒有 dlopen）：記事本經 winspool 的印表機後端會試著載入 libcups，載入失敗就走「沒有印表機後端」的正常路徑
    L.dlopen = () => 0; L.dlsym = () => 0; L.dlerror = () => 0; L.dlclose = () => 0;
    L.pthread_getspecific = (k) => (c.tls.has(k) ? c.tls.get(k) : self.teb);
    L.getenv = (nameP) => LIBC(c).getenv(nameP);
    // win32u（GUI）新增的 libc 匯入：數學函式用 JS 的 Math；strstr；pthread_once（單執行緒：第一次呼叫時執行 init 函式）
    L.sin = Math.sin; L.cos = Math.cos; L.atan2 = Math.atan2; L.pow = Math.pow; L.hypot = Math.hypot; L.log = Math.log; L.round = (x) => Math.sign(x) * Math.round(Math.abs(x));
    L.strstr = (hp, np) => { const u = c.u8(); let n = 0; while (u[np + n]) n++; if (!n) return hp; for (let p = hp; u[p]; p++) { let i = 0; while (i < n && u[p + i] === u[np + i]) i++; if (i === n) return p; } return 0; };
    L.getrandom = (buf, n) => { const u = c.u8(); for (let i = 0; i < n; i++) u[buf + i] = (Math.random() * 256) | 0; return n; };
    L.pthread_once = (ctl, fnIdx) => { if (c.rd32(ctl) === 0) { c.wr32(ctl, 1); self.u.__indirect_function_table.get(fnIdx)(); } return 0; };
    L.pthread_mutexattr_init = () => 0; L.pthread_mutexattr_settype = () => 0; L.pthread_mutexattr_destroy = () => 0; L.pthread_mutex_init = () => 0; L.pthread_mutex_destroy = () => 0;   // 單執行緒：互斥鎖不需要真的鎖
    // qsort／bsearch：比較函式是 wasm 的函式指標（間接函式表索引）。元素複製到暫存區排序後寫回（穩定的合併排序）
    L.qsort = (base, n, size, cmpIdx) => {
      const cmp = self.u.__indirect_function_table.get(cmpIdx), u = c.u8();
      if (n < 2) return;
      const tmp = c.malloc(size * n), scratch = c.malloc(size * 2);
      const sort = (lo, hi) => {   // [lo, hi)
        if (hi - lo < 2) return;
        const mid = (lo + hi) >> 1; sort(lo, mid); sort(mid, hi);
        let i = lo, j = mid, k = lo;
        while (i < mid && j < hi) { if (cmp(base + i * size, base + j * size) <= 0) { u.copyWithin(tmp + k * size, base + i * size, base + (i + 1) * size); i++; } else { u.copyWithin(tmp + k * size, base + j * size, base + (j + 1) * size); j++; } k++; }
        while (i < mid) { u.copyWithin(tmp + k * size, base + i * size, base + (i + 1) * size); i++; k++; }
        while (j < hi) { u.copyWithin(tmp + k * size, base + j * size, base + (j + 1) * size); j++; k++; }
        u.copyWithin(base + lo * size, tmp + lo * size, tmp + hi * size);
      };
      sort(0, n);
    };
    // bsearch：WINEDLLOVERRIDES 的 get_env_load_order 用它查 override 表（§2.121；此前註解寫了 qsort／bsearch 但只實作 qsort，設 override 即丟「unix 未實作的匯入：bsearch」）
    L.bsearch = (key, base, n, size, cmpIdx) => {
      const cmp = self.u.__indirect_function_table.get(cmpIdx);
      let lo = 0, hi = n;
      while (lo < hi) { const mid = (lo + hi) >> 1; const r = cmp(key, base + mid * size);
        if (r === 0) return base + mid * size; if (r < 0) hi = mid; else lo = mid + 1; }
      return 0;
    };
    L.KeUserModeCallback = (id, args, len, pRet, pRetLen) => { if (!c.keUserCallback) throw new Error('KeUserModeCallback：宿主沒有接線'); return c.keUserCallback(id, args, len, pRet, pRetLen) | 0; };
    L.call_user_exception_dispatcher = (rec, context) => { if (!c.callUserExceptionDispatcher) throw new Error('call_user_exception_dispatcher：宿主沒有接線'); c.callUserExceptionDispatcher(rec, context); };
    // wasmdrv.c 的宿主介面：視窗表面 flush（BGRA 像素）→ 畫布；螢幕大小
    // §2.180 modal/dialog paint 不 flush：win32u surface 在最後一次 flush 後仍可能被
    // dialog/子控件 paint 更新（Diablo 主選單 12.635 秒後零幀、選單區雜訊靜止 §2.179），
    // 但 surf_flush 不再被呼叫，宿主畫布停在未完成 paint。保留每個 hwnd 的 surface
    // bits 指標與已送出內容 hash；m0_run 在 NtUserPeekMessage poll 時呼叫
    // c.reflushGuiIfChanged()，距上次 flush/check >300ms 才重讀 surface，
    // 內容真的變了才全幅 re-flush（沒變不送、不擾動 present 迴圈的遊戲）。
    // WINE_NO_GUI_REFLUSH=1 關閉（A/B）。bits 指標指向 win32u surface 記憶體，
    // 視窗存活期間有效；重讀前檢查範圍，失效就丟棄該筆不猜。
    const guiSurfaces = new Map(); let guiLastFlushAt = 0, guiLastCheckAt = 0, guiLastHwnd = 0;
    const guiScan = memScan.forMemory(self.memory), guiHash = (u, off, len) => (guiScan && self.memory.buffer === u.buffer ? guiScan.hash(u.byteOffset + off, len) >>> 0 : memScan.jsHash(u, off, len));   // 每 0.3 秒掃整張表面，見 mem_scan.js
    const guiFlushStats = {};   // §2.182 diag: flush count/size per hwnd (which windows ever reach the host)
    globalThis.__wineGuiDiag = { flush: guiFlushStats, surfaces: {} };
    // r743 shim stats page reader: guest shims mirror draw/blit counters to
    // 0x00f01000 (reserved above); sampler calls this at end of run.
    globalThis.__wineShimStats = () => { try { const u = c.u8(); const dv = new DataView(u.buffer, u.byteOffset + 0x00f01000, 512);
      const g = (i) => dv.getUint32(i * 4, true); const magic = g(0);
      if (magic !== 0x31545357) return { magic: '0x' + magic.toString(16), present: false };
      return { present: true, ver: g(1), seq: g(2), cmdN: [4,5,6,7,8,9,10,11].map(g), cmdPx: [12,13,14,15,16,17,18,19].map(g),
        presentN: g(20), blt: g(21), flip: g(22), lock: g(23), unlock: g(24), setent: g(25), getdc: g(26), reldc: g(27),
        gl: { swap: g(32), begin: g(33), end: g(34), verts: g(35), drawArrays: g(36), drawElements: g(37), clear: g(38), swapPx: g(39), texImage: g(40), texImagePx: g(41), texSub: g(42), texSubPx: g(43), bindTex: g(44), genTex: g(45), compressed: g(46), compressedBytes: g(47), aliasHits: g(89), genBuffers: g(80), bindBuffer: g(81), bufferData: g(82), bufferDataBytes: g(83), bufferSub: g(84), vertexPtr: g(85), clientState: g(86) },
        d3d9: { present: g(48), draw: g(49), drawIdx: g(50), drawUP: g(51), drawIdxUP: g(52), prims: g(53), createTex: g(54), createTexPx: g(55), updateTex: g(56), setTex: g(57), texLock: g(58), createVB: g(59), createVBBytes: g(60), createIB: g(61), setStream: g(62), setIndices: g(63), bufLock: g(87) },
        d3d8: { present: g(64), draw: g(65), drawIdx: g(66), drawUP: g(67), drawIdxUP: g(68), prims: g(69), createTex: g(70), createTexPx: g(71), updateTex: g(72), setTex: g(73), texLock: g(74), createVB: g(75), createVBBytes: g(76), createIB: g(77), setStream: g(78), setIndices: g(79), bufLock: g(88) } };
    } catch (e) { return { err: e.message }; } };
    // r749 gfx trace: WINE_GFX_TRACE=1 sets stats[100] so the d3d9 shim
    // records clear/draw/texture/present into 0x00f02000..0x00f82000;
    // sampler reads it back as base64 for offline replay.
    if (process.env.WINE_GFX_TRACE) { try { const u = c.u8();
      new DataView(u.buffer, u.byteOffset + 0x00f01000, 512).setUint32(400, 1, true);
    } catch (_) {} }
    globalThis.__wineTrace = () => { try { const u = c.u8();
      const dv = new DataView(u.buffer, u.byteOffset + 0x00f02000, 64);
      if (dv.getUint32(0, true) !== 0x31525457) return null;
      const bytes = dv.getUint32(12, true);
      return { bytes, records: dv.getUint32(16, true),
        dropped: dv.getUint32(20, true), presents: dv.getUint32(24, true),
        b64: Buffer.from(u.subarray(0x00f02000, 0x00f02000 + bytes)).toString('base64') };
    } catch (e) { return { err: e.message }; } };
    L.wasm_gui_flush = (hwnd, x, y, w, h, bits, sw, sh) => {
      guiLastFlushAt = Date.now();
      { const k = (hwnd >>> 0).toString(16); const e = guiFlushStats[k] || (guiFlushStats[k] = { n: 0, sw, sh, lastW: 0, lastH: 0 });
        e.n++; e.sw = sw; e.sh = sh; e.lastW = w; e.lastH = h; }
      if (sw > 0 && sh > 0 && sw <= 8192 && sh <= 8192) {
        // §2.184: a destroyed window's surface bits get reused; keeping its
        // entry made reflush re-read freed/reused memory and send white-noise
        // frames for a dead hwnd to the browser (Diablo menu dialog 0x10046
        // after class dialog opened). Evict other hwnds sharing this bits
        // pointer, and remember the most recent hwnd for reflush below.
        for (const [h2, s2] of guiSurfaces) if (h2 !== (hwnd >>> 0) && s2.bits === bits) guiSurfaces.delete(h2);
        guiLastHwnd = hwnd >>> 0;
        guiSurfaces.set(hwnd >>> 0, { hwnd: hwnd >>> 0, bits, sw, sh, hash: null });   // hash=null：下個靜止期 settle re-flush 一次
        globalThis.__wineGuiDiag.surfaces[(hwnd >>> 0).toString(16)] = { bits, sw, sh };
      }
      if (c.onGuiFlush) c.onGuiFlush({ hwnd, x, y, w, h, sw, sh, bits: c.u8().subarray(bits, bits + sw * sh * 4) /* view, not copy: onGuiFlush consumers read synchronously (worker_entry converts to a fresh rgba before posting); slice copied the whole surface (1024x768=3.1MB) every flush */ });
    };
    c.forgetGuiSurface = (hwnd) => { guiSurfaces.delete(hwnd); if (guiLastHwnd === hwnd) guiLastHwnd = 0; };
    globalThis.__wineForgetSurface = c.forgetGuiSurface;   // OpenGL 直接顯示時用：視窗表面是舊圖，靜止後不可補送
    self.guiState = { get: () => ({ guiSurfaces, guiLastFlushAt, guiLastCheckAt, guiLastHwnd }), set(s) { guiSurfaces.clear(); for (const [k, v] of s.guiSurfaces) guiSurfaces.set(k, v); ({ guiLastFlushAt, guiLastCheckAt, guiLastHwnd } = s); } };   // 即時存檔用
    c.reflushGuiIfChanged = () => {
      if (process.env.WINE_NO_GUI_REFLUSH || !c.onGuiFlush || !guiSurfaces.size) return 0;
      const now = Date.now();
      if (now - guiLastFlushAt < 300 || now - guiLastCheckAt < 300) return 0;
      guiLastCheckAt = now;
      let sent = 0; const u = c.u8();
      for (const [hwnd, s] of guiSurfaces) {
        if (hwnd !== guiLastHwnd) continue;   // §2.184: only the most recently flushed window can be the visible one; older entries may be destroyed windows whose bits were reused
        const len = s.sw * s.sh * 4;
        if (s.bits < 0 || s.bits + len > u.length) { guiSurfaces.delete(hwnd); continue; }
        const hash = guiHash(u, s.bits, len);
        if (s.hash !== null && hash === s.hash) continue;   // hash=null（剛 flush 過）＝靜止後 settle re-flush 一次，之後只在真的變了才送
        s.hash = hash; guiLastFlushAt = now; sent++;
        if (process.env.GUIDBG) console.log('GUIREFLUSH hwnd 0x' + hwnd.toString(16), 'surface', s.sw + 'x' + s.sh, 'hash', hash.toString(16));
        c.onGuiFlush({ hwnd, x: 0, y: 0, w: s.sw, h: s.sh, sw: s.sw, sh: s.sh, bits: u.subarray(s.bits, s.bits + len) /* view, see above */ });
      }
      return sent;
    };
    // rootless：頂層視窗的可見矩形（螢幕座標）；舊資產不會呼叫，宿主不需要它也能照舊運作
    L.wasm_gui_window = (hwnd, x, y, w, h) => { if (c.onGuiWindow) c.onGuiWindow({ hwnd: hwnd >>> 0, x, y, w, h }); };
    L.wasm_gui_screen = (pw, ph) => { const s2 = c.guiScreen || [1024, 768]; if (process.env.GUIDBG) console.log('GUISCREEN call guiScreen=' + JSON.stringify(c.guiScreen || null) + ' -> ' + s2[0] + 'x' + s2[1]); c.wr32(pw, s2[0]); c.wr32(ph, s2[1]); };
    // signal_alloc_thread(teb)（signal_i386.c）：為新執行緒配置 TEB 的訊號／LDT 區段。我們的模型沒有 LDT／GDT：FS 基底由宿主以 TEB 位址直接設定（見 setPeb／wasm 行程初始化），
    // 因此不需另外配置，回 STATUS_SUCCESS（0）。virtual.c 的 virtual_alloc_thread 在失敗時會把 TEB 還回空閒清單，成功即沿用。
    L.signal_alloc_thread = () => 0;
    L.signal_free_thread = () => {};   // signal_i386.c：釋放執行緒的訊號／LDT 配置；配置為空，不需動作（與 signal_alloc_thread 配對）
    // 執行緒：本執行環境是單一 wasm 執行緒，無法建立核心執行緒。pthread_create 回 EAGAIN，thread.c 的 NtCreateThreadEx 於是回失敗（STATUS_NO_MEMORY）並歸還 TEB，
    // 呼叫端（shell32 的 SHCreateThread 等）就應走失敗路徑而不是當機。屬性函式回 0（僅為讓建立程式碼能走到 pthread_create）。
    L.pthread_attr_init = () => 0; L.pthread_attr_destroy = () => 0; L.pthread_attr_setstack = () => 0; L.pthread_attr_setguardsize = () => 0; L.pthread_attr_setscope = () => 0;
    // §2.162 實驗（env WINE_FAKE_PTHREAD=1 才啟用，預設仍 EAGAIN）：假成功——寫入假 pthread id 並回 0，
    // 執行緒本體不跑。Diablo SNetInitializeProvider 只因 CreateThread 失敗就跳 MessageBox 擋住單人遊戲；
    // 若 SNet 背景執行緒不跑也能進 Tristram，證明卡點只在建立成功與否，之後再做協作式多執行緒讓它真跑。
    // 風險：依賴背景執行緒做事的呼叫端會等不到結果，故僅供量測、未驗證前不設為預設。
    L.pthread_create = (tidPtr, attr, start, arg) => {
      if (process.env.WINE_COOP_PTHREAD) {
        // §2.163 協作式執行緒（env gate，預設關）：登記待啟動執行緒，宿主排程器（m0_run.js）在主執行緒阻塞等待／切片間隙
        // 以保存/還原 cpu.S＋TLS＋replyQ 的方式巢狀跑新執行緒的 guest slice。start＝unix start_thread 的間接表索引，arg＝thread info。
        const id = (c.__coopPthreadSeq = ((c.__coopPthreadSeq || 0x72000000) + 0x1000) >>> 0);
        if (tidPtr) c.wr32(tidPtr, id);
        (c.coopPending = c.coopPending || []).push({ id, start, arg: arg >>> 0 });
        console.log('COOP_PTHREAD queue id=0x' + id.toString(16) + ' start=' + start + ' arg=0x' + (arg >>> 0).toString(16));
        return 0;
      }
      if (!process.env.WINE_FAKE_PTHREAD) return 11;
      const id = (c.__fakePthreadSeq = ((c.__fakePthreadSeq || 0x71000000) + 0x1000) >>> 0);
      if (tidPtr) c.wr32(tidPtr, id);
      console.log('FAKE_PTHREAD create id=0x' + id.toString(16) + ' start=' + start + ' arg=0x' + (arg >>> 0).toString(16));
      return 0;
    };
    L.pthread_join = () => 0; L.pthread_detach = () => 0;   // 假執行緒無本體可等，直接成功
    // §2.164：協作執行緒結束（RtlExitUserThread→NtTerminateThread 已送 terminate_thread 請求後
    // unix 側呼叫 pthread_exit）；丟 CoopExit 讓排程器收尾，不可回傳（pthread_exit 不返回）。
    L.pthread_exit = (retval) => { const e = new Error('CoopExit retval=' + retval); e.name = 'CoopExit'; throw e; };
    c.extraLibc = L;
  }

  // 匯入表：LIBC（共用）＋ Unix 側專屬覆寫
  importTable() {
    return { ...LIBC(this.ctx), ...this.ctx.extraLibc };
  }

  async loadUnix() {
    let wasmBytes = fs.readFileSync(UNIX_WASM);
    if (typeof SharedArrayBuffer !== 'undefined' && this.memory.buffer instanceof SharedArrayBuffer) {
      wasmBytes = patchSharedMemoryImport(wasmBytes, this.memory.buffer.byteLength / 65536);
    }
    const mod = new WebAssembly.Module(wasmBytes);
    if (globalThis.__winePhase) globalThis.__winePhase('unixModuleCompiled');   // 啟動分段量測 hook（sampler 設定；正式版未設定時為 no-op，§2.104）
    const L = this.importTable();
    const env = { memory: this.memory };
    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.kind !== 'function') continue;
      env[imp.name] = L[imp.name] || ((...a) => { throw new Error('unix 未實作的匯入：' + imp.name); });
      // LIBC_TRACE=name1,@name2：差分除錯器的匯入呼叫追蹤（HANDOFF §9）。記參數與回傳值；名稱前加 @ 者把第一個參數當 C 字串（路徑）印出。
      if (LIBC_TRACE.has('@' + imp.name) || LIBC_TRACE.has(imp.name)) {
        const f = env[imp.name], strArg = LIBC_TRACE.has('@' + imp.name), self3 = this;
        const hex = (x) => (typeof x === 'number' ? '0x' + (x >>> 0).toString(16) : String(x));
        env[imp.name] = (...a) => {
          let s = '';
          if (strArg && typeof a[0] === 'number') { const u = new Uint8Array(self3.memory.buffer); let e = a[0]; while (e < u.length && u[e]) e++; s = ' "' + Buffer.from(u.subarray(a[0], e)).toString('latin1') + '"'; }
          const r = f(...a);
          console.log('LIBC ' + imp.name + '(' + a.map(hex).join(', ') + ')' + s + ' = ' + hex(r));
          return r;
        };
      }
      if (process.env.WATCH) { const f = env[imp.name], wa = +process.env.WATCH, self2 = this; env[imp.name] = (...a) => { const m = () => Buffer.from(new Uint8Array(self2.memory.buffer, wa, 16)).toString('hex'); const b0 = m(); const r = f(...a); const b1 = m(); if (b0 !== b1) console.log('WATCHIMP', imp.name, a.map((v) => v >>> 0).join(','), b0, '->', b1); return r; }; }
    }
    if (globalThis.__winePhase) {   // 啟動分段：server_init_process 內 host import 的次數與耗時（§2.104；未設定 hook 時不包裝）
      this.importStats = new Map();
      for (const name of Object.keys(env)) {
        if (typeof env[name] !== 'function') continue;
        const f = env[name], stats = this.importStats;
        env[name] = (...a) => { const t = performance.now(); try { return f(...a); } finally { const s = stats.get(name) || { n: 0, ms: 0 }; s.n++; s.ms += performance.now() - t; stats.set(name, s); } };
      }
    }
    const inst = await WebAssembly.instantiate(mod, { env });
    if (globalThis.__winePhase) globalThis.__winePhase('unixInstantiated');   // 啟動分段量測 hook（sampler 設定；正式版未設定時為 no-op，§2.104）
    this.u = inst.exports;
    // 堆積自模組的 __heap_base 起算（模組資料之後）；malloc 墊片與之共用同一記憶體
    // win32u 編入後堆積用量超過 1.4 MB，會撞到客體的固定區段（堆疊 0x200000、TEB 0x300000、ntdll 0x1000000…）；改放在 arena 之後的空區
    // （0x02000000..0x0f000000；客體固定範圍 0x10000000 以上）。需要時記憶體由宿主 grow。
    this.ctx.heapTop = Math.max(this.u.__heap_base.value, 0x02000000);
    this.ctx.heapLimit = 0x0f000000;
    this.ctx.errnoPtr = this.ctx.malloc(4);
    // loader.c 的 init_paths 在 Wine 的 main 中執行；此處代為設定 config_dir
    const cfgAddr = this.u.config_dir && this.u.config_dir.value;
    if (cfgAddr === undefined) throw new Error('config_dir 未匯出（見 unix_link.js）');
    const str = Buffer.from(this.cfgDir + '\0', 'latin1');
    const sp = this.ctx.malloc(str.length); this.ctx.putBytes(sp, str);
    this.ctx.wr32(cfgAddr, sp);
    // data_dir（loader.c 的 init_paths）：NLS 檔位於 <data_dir>/nls（覆蓋層掛載於 /usr/share/wine/nls）
    const dataAddr = this.u.data_dir && this.u.data_dir.value;
    if (dataAddr === undefined) throw new Error('data_dir 未匯出（見 unix_link.js）');
    const dstr = Buffer.from('/usr/share/wine\0', 'latin1');
    const dp = this.ctx.malloc(dstr.length); this.ctx.putBytes(dp, dstr);
    this.ctx.wr32(dataAddr, dp);
    // user_name（loader.c 的 init_paths 以 getenv("USER") 設定）：WINEUSERNAME 環境變數由它組成，advapi32 的 GetUserNameW 讀的是它；
    // 沒有它時 GetUserNameW 失敗（ERROR_ENVVAR_NOT_FOUND），shell32 的 %USERPROFILE% 展開因此得到空的使用者名稱。
    const unAddr = this.u.user_name && this.u.user_name.value;
    // 舊資產的 unix_min.wasm 沒有此匯出時略過（不拋錯）：GetUserNameW 仍會失敗，但不影響既有路徑。
    if (unAddr !== undefined) {
      const ustr = Buffer.from('user\0', 'latin1'); const up = this.ctx.malloc(ustr.length); this.ctx.putBytes(up, ustr);
      this.ctx.wr32(unAddr, up);
    }
    // dll_dir（loader.c init_paths）：內建 PE dll 的根目錄；覆蓋層掛載於 /usr/lib/wine（m0_run.js），load_ntdll／load_apiset_dll 由此開檔
    const ddp = this.ctx.malloc(16); this.ctx.putBytes(ddp, Buffer.from('/usr/lib/wine\0', 'latin1'));
    this.u.wasm_set_dll_dir(ddp);
    this.setupPrefix();
    return this;
  }

  // peb（env.c 的全域指標）：原生由 start_main_thread 的 virtual_alloc_first_teb 設定。沒設定時 build_initial_params 等會寫到位址 0 附近。
  setPeb(addr) {
    const a = this.u.peb && this.u.peb.value;
    if (a === undefined) throw new Error('peb 未匯出（見 unix_link.js）');
    this.ctx.wr32(a, addr);
  }

  // 命令列（loader.c __wine_main 設定的 main_argc／main_argv）：與原生 `wine <exe>` 相同，argv = ["wine", exe, ...]，以 NULL 結尾。
  // exe 為 Unix 路徑（虛擬檔案系統內；由覆蓋層提供檔案）。init_startup_info → build_initial_params → load_main_exe 以 argv[1] 載入主程式。
  setMainArgv(args) {
    const c = this.ctx;
    const argcAddr = this.u.main_argc && this.u.main_argc.value, argvAddr = this.u.main_argv && this.u.main_argv.value;
    if (argcAddr === undefined || argvAddr === undefined) throw new Error('main_argc／main_argv 未匯出（見 unix_link.js）');
    const arr = c.malloc((args.length + 1) * 4);
    args.forEach((a, i) => { const b = Buffer.from(a + '\0', 'utf8'); const p = c.malloc(b.length); c.putBytes(p, b); c.wr32(arr + i * 4, p); });
    c.wr32(arr + args.length * 4, 0);
    c.wr32(argcAddr, args.length);
    c.wr32(argvAddr, arr);
  }

  // 前綴（prefix）：wineboot 建立的 drive_c 與 dosdevices/c:（符號連結 → ../drive_c）。
  // Unix 側的 nt_to_unix 以 lstat／readlink 解析磁碟機字母（見 wsrv_host.js 的 statAbs／readlink）。
  setupPrefix() {
    const pre = path.join(HOST_ROOT, this.cfgDir.slice(1));
    fs.mkdirSync(path.join(pre, 'drive_c'), { recursive: true });
    fs.mkdirSync(path.join(pre, 'dosdevices'), { recursive: true });
    this.ctx.symlinks = this.ctx.symlinks || new Map();
    this.ctx.symlinks.set(this.cfgDir + '/dosdevices/c:', '../drive_c');
    this.ctx.symlinks.set(this.cfgDir + '/dosdevices/z:', '/');   // wineboot 建立的 z: → /（Unix 路徑的 NT 名稱 \\??\\Z:\\...）
    // 虛擬光碟（HANDOFF 2.124）：worker_entry 依 virtual_media plan 掛 overlay 後在此建 dosdevice，
    // 讓 nt_to_unix 把 D:\\... 解析到 /wineprefix/virtual-media/d/...。無 plan 時不建（舊行為）。
    const cd = globalThis.__faVirtualCdrom;
    if (cd && cd.dosdevice) {
      fs.mkdirSync(path.join(pre, 'virtual-media', cd.drive[0].toLowerCase()), { recursive: true });
      this.ctx.symlinks.set(this.cfgDir + '/dosdevices/' + cd.drive[0].toLowerCase() + ':', '../virtual-media/' + cd.drive[0].toLowerCase());
    }
    for (const [link, target] of this.overlays.links || []) this.ctx.symlinks.set(link, target);   // 直接掛載：終端機路徑 /mnt/<label>/… 指到程式資料夾的覆蓋層
    this.srv.symlinks = this.ctx.symlinks;   // 伺服端開啟 unix 名稱時看到同一份路徑視圖（create_file 的 open）
  }
}

// 主執行緒的等待狀態：只有主執行緒正等著某條已結束協作執行緒的 thread handle 時，才合成 wake_up_reply。
// 不分對象就合成的話，假回覆會留在 wait 管線，下一個無關的等待立刻「成功」
// （Diablo II：Storm 非同步讀檔的完成事件，讀到 0 位元組而中止）。
UnixHost.prototype.noteMainRequest = function (code, header, varBytes, r) {
  if (code === this.codes.new_thread && !r.status) {
    // new_thread_reply：tid @8、handle @12
    const rep = Buffer.from(r.reply);
    (this.threadHandles || (this.threadHandles = new Map())).set(rep.readUInt32LE(12), rep.readUInt32LE(8));
  }
  if (code === this.codes.close_handle && this.threadHandles) this.threadHandles.delete(header.readUInt32LE(12));
  this.mainWait = null;   // 主執行緒又送出請求＝先前的等待已結束
  if (code !== this.codes.select || r.status !== 0x103) return;
  const size = header.readUInt32LE(32);   // select_request.size＝select_op 長度，位於 var 資料尾端
  if (size < 8 || size > varBytes.length) return;
  const op = Buffer.from(varBytes.subarray(varBytes.length - size));
  const kind = op.readUInt32LE(0), count = (size - 4) >> 2;
  if (kind !== 1 && !(kind === 2 && count === 1)) return;   // SELECT_WAIT，或只等一個的 SELECT_WAIT_ALL
  const handles = [];
  for (let i = 0; i < count; i++) handles.push(op.readUInt32LE(4 + 4 * i));
  this.mainWait = { cookie: header.readInt32LE(16), handles };
  this.wakeMainIfThreadExited();
};
UnixHost.prototype.threadExited = function (tid) {
  (this.exitedTids || (this.exitedTids = new Set())).add(tid >>> 0);
  this.wakeMainIfThreadExited();
};
UnixHost.prototype.wakeMainIfThreadExited = function () {
  const wait = this.mainWait, q = this.mainWaitQ;
  if (!wait || !q || !this.exitedTids || !this.threadHandles || q.buf.length >= 16) return false;
  const index = wait.handles.findIndex((h) => this.exitedTids.has(this.threadHandles.get(h)));
  if (index < 0) return false;
  const wb = Buffer.alloc(16); wb.writeInt32LE(wait.cookie, 0); wb.writeInt32LE(index, 8);
  for (const b of wb) q.buf.push(b);
  this.mainWait = null;
  if (process.env.WINE_COOP_DEBUG) console.log('COOP exit synthesize main wake cookie=' + wait.cookie + ' index=' + index);
  return true;
};

function fail(c, errno) { c.wr32(c.errnoPtr, errno); return -1; }

module.exports = { UnixHost, UNIX_WASM, patchSharedMemoryImport };
