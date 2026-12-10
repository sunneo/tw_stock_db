// M1 B3 第二批：hello 路徑的請求測試（經傳輸墊片走真 wineserver 模組）。
// 請求代號由 Wine 的 server_protocol.h（enum request）解析，不寫死。
// 欄位偏移：request_header 為 req@0、request_size@4、reply_size@8（各 4 位元組）；欄位接在 12 之後（見 server_protocol.h）。
'use strict';
const fs = require('fs');
const path = require('path');
const { Wsrv } = require('./wsrv_host.js');

const WINE = process.env.WINE_SRC || '//wsl.localhost/Ubuntu-22.04/home/user/wine-full/wine-10.0';

function requestCodes() {
  const txt = fs.readFileSync(path.join(WINE, 'include/wine/server_protocol.h'), 'utf8');
  const m = txt.match(/enum request\s*\{([\s\S]*?)\};/);
  const names = m[1].split('\n').map((l) => l.trim().replace(/,$/, '')).filter((l) => /^REQ_\w+$/.test(l));
  const codes = {};
  names.forEach((n, i) => { codes[n.slice(4)] = i; });
  return codes;
}

function hdr(code, reqSize) {
  const b = Buffer.alloc(64);
  b.writeInt32LE(code, 0);
  b.writeUInt32LE(reqSize, 4);
  b.writeUInt32LE(0, 8);
  return b;
}

async function main() {
  const C = requestCodes();
  for (const n of ['init_first_thread', 'init_process_done', 'create_file', 'write', 'close_handle', 'terminate_process']) {
    if (C[n] === undefined) throw new Error('找不到請求代號：' + n);
  }
  const w = await new Wsrv().load();
  if (!w.boot()) throw new Error('boot');

  // init_first_thread：unix_pid@12 unix_tid@16 debug_level@20 reply_fd@24 wait_fd@28
  // 用戶端的 fd 代號（reply／wait）登記到 inflight 表，模組內以捕捉 fd 對應（不經 recvmsg）。
  const CLIENT_REPLY = 2001, CLIENT_WAIT = 2002;
  if (!w.exp.wsrv_add_inflight(CLIENT_REPLY, w.newCapture()) || !w.exp.wsrv_add_inflight(CLIENT_WAIT, w.newCapture()))
    throw new Error('inflight 登記失敗');
  const ift = hdr(C.init_first_thread, 0);
  ift.writeInt32LE(1000, 12); ift.writeInt32LE(1000, 16); ift.writeInt32LE(0, 20);
  ift.writeInt32LE(CLIENT_REPLY, 24); ift.writeInt32LE(CLIENT_WAIT, 28);
  const r1 = w.call(C.init_first_thread, ift);
  console.log('init_first_thread status', '0x' + r1.status.toString(16), 'reply', r1.reply.length, 'bytes; pid', r1.reply.readUInt32LE ? '' : '');
  console.log('  reply pid/tid', Buffer.from(r1.reply).readUInt32LE(8), Buffer.from(r1.reply).readUInt32LE(12));

  // init_process_done：teb@16（8 位元組）peb@24 ldt_copy@32
  const ipd = hdr(C.init_process_done, 0);
  const r2 = w.call(C.init_process_done, ipd);
  console.log('init_process_done status', '0x' + r2.status.toString(16));

  // create_file：access@12 sharing@16 create@20 options@24 attrs@28；變長資料＝object_attributes（16 位元組）+ 名稱（UTF-16LE）
  // 變長資料：object_attributes + 名稱（NT 名，UTF-16LE，以 '\' 起頭）+ 之後接 Unix 名（以 '/' 起頭，
  // 因為 rootdir 為 0 時 create_file 要求 Unix 名以 '/' 起頭；見 file.c create_file 的 SYNTAX_BAD 檢查）。
  // 宿主的 open64 把 '/x' 對映到 宿主暫存目錄\x（明確的宿主規則）。
  const ntName = Buffer.from('\\??\\C:\\hello_wsrv.txt', 'utf16le');
  const unixName = Buffer.from('/hello_wsrv.txt', 'latin1');
  // get_req_data_after_objattr 以 4 位元組對齊跳過 object_attributes＋sd＋名稱，故 Unix 名須從對齊後的位置起。
  const unixOff = (16 + ntName.length + 3) & ~3;
  const oa = Buffer.alloc(unixOff + unixName.length);
  oa.writeUInt32LE(0, 0);                 // rootdir
  oa.writeUInt32LE(0x40, 4);              // attributes（OBJ_CASE_INSENSITIVE）
  oa.writeUInt32LE(0, 8);                 // sd_len
  oa.writeUInt32LE(ntName.length, 12);    // name_len
  ntName.copy(oa, 16);
  unixName.copy(oa, unixOff);
  const cf = hdr(C.create_file, 0);
  cf.writeUInt32LE(0x40000000, 12);       // access：GENERIC_WRITE
  cf.writeUInt32LE(0, 16);                // sharing
  cf.writeInt32LE(5, 20);                 // create：FILE_OVERWRITE_IF
  cf.writeUInt32LE(0x20, 24);             // options：FILE_SYNCHRONOUS_IO_NONALERT
  cf.writeUInt32LE(0, 28);                // attrs
  cf.writeUInt32LE(oa.length, 4);         // request_size（變長）
  const r3 = w.call(C.create_file, cf, oa);
  console.log('create_file status', '0x' + r3.status.toString(16), 'handle', Buffer.from(r3.reply).readUInt32LE(8));
  if (r3.status !== 0) throw new Error('create_file 失敗：0x' + r3.status.toString(16));
  const handle = Buffer.from(r3.reply).readUInt32LE(8);

  // get_handle_fd：handle@12；回覆 type@8 cacheable@12 access@16 options@20；fd 由 sendmsg（SCM_RIGHTS）交給 client。
  // regular file 的 I/O 由 client 直接對 unix fd 寫入（見 PLAN §17.3），故此處取得 fd 後由宿主寫入並讀回驗證。
  const gh = hdr(C.get_handle_fd, 0);
  gh.writeUInt32LE(handle, 12);
  const r4 = w.call(C.get_handle_fd, gh);
  console.log('get_handle_fd status', '0x' + r4.status.toString(16));
  if (r4.status !== 0) throw new Error('get_handle_fd 失敗：0x' + r4.status.toString(16));
  const got = w.delivered[w.delivered.length - 1];
  if (!got || got.handle !== handle) throw new Error('未收到 fd 交接（sendmsg）：' + JSON.stringify(got));
  console.log('  delivered handle', got.handle, 'host fd', got.fd, 'cmsg len', got.cmLen);
  const payload = Buffer.from('hello from wsrv\n');
  fs.writeSync(got.fd, payload, 0, payload.length, 0);
  const back = fs.readFileSync(path.join(require('os').tmpdir(), 'hello_wsrv.txt'));
  console.log('  file content matches payload:', back.equals(payload));
  if (!back.equals(payload)) throw new Error('寫入內容不符');

  // close_handle：handle@12
  const ch = hdr(C.close_handle, 0);
  ch.writeUInt32LE(handle, 12);
  const r5 = w.call(C.close_handle, ch);
  console.log('close_handle status', '0x' + r5.status.toString(16));

  // terminate_process：handle@12 exit_code@16（以目前行程的 pseudo 句柄 0xffffffff）
  const tp = hdr(C.terminate_process, 0);
  tp.writeUInt32LE(0xffffffff, 12);
  tp.writeInt32LE(0, 16);
  const r6 = w.call(C.terminate_process, tp);
  console.log('terminate_process status', '0x' + r6.status.toString(16));
}

module.exports = { requestCodes };

if (require.main === module) {
  main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
}
