// M1 B4 驗收：Unix 側 NtOpenFile 經真 wineserver 模組（wsrv.wasm）與宿主傳輸執行。
// 用法：node unix_openfile.js ["\??\C:\hello.txt"]（需先 WSRV=1 node unix_probe.js 建置 wsrv.wasm 與 unix_min.wasm）
'use strict';
const path = require('path');
const { UnixHost } = require(path.join(__dirname, 'unix_host.js'));

(async () => {
  const memory = new WebAssembly.Memory({ initial: 512, maximum: 512 });
  const h = new UnixHost({ memory, teb: 0x00300000 });
  await h.init();
  await h.loadUnix();
  const init = h.u.server_init_process() >>> 0;
  console.log('server_init_process status=0x' + init.toString(16));
  const c = h.ctx;
  const name = process.argv[2] || '\\??\\C:\\windows';
  const nb = Buffer.from(name, 'utf16le');
  const nbP = c.malloc(nb.length + 2); c.putBytes(nbP, nb);
  const us = c.malloc(8);                       // UNICODE_STRING { Length u16, MaximumLength u16, Buffer ptr }
  c.dv().setUint16(us, nb.length, true); c.dv().setUint16(us + 2, nb.length + 2, true); c.wr32(us + 4, nbP);
  const oa = c.malloc(24);                      // OBJECT_ATTRIBUTES（wasm32）：Length@0 RootDirectory@4 ObjectName@8 Attributes@12 …
  c.wr32(oa, 24); c.wr32(oa + 4, 0); c.wr32(oa + 8, us); c.wr32(oa + 12, 0x40); c.wr32(oa + 16, 0); c.wr32(oa + 20, 0);
  const hp = c.malloc(4), io = c.malloc(16);
  const st = h.u.NtOpenFile(hp, 0x80100080, oa, io, 7, 0x20) >>> 0;
  console.log('NtOpenFile ' + name + ' status=0x' + st.toString(16) + ' handle=0x' + c.rd32(hp).toString(16));
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
