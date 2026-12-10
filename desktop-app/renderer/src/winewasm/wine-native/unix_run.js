// 執行 Unix 側入口（真 Wine unix 程式碼＋真 wineserver 模組）：先 server_init_process，再 NtOpenFile。
// 用法：node unix_run.js [entry]   （entry 預設 server_init_process；可接 NtOpenFile）
'use strict';
const { UnixHost } = require('./unix_host.js');

const MEM_BYTES = 0x02000000;     // 與 m0_run.js 一致的客體記憶體大小
const TEB = 0x00300000;           // 與 m0_run.js 的 TEB 位址一致

async function main() {
  const entry = process.argv[2] || 'server_init_process';
  const memory = new WebAssembly.Memory({ initial: MEM_BYTES / 65536, maximum: MEM_BYTES / 65536 });
  const h = await new UnixHost({ memory, teb: TEB }).init();
  await h.loadUnix();
  const fn = h.u[entry];
  if (!fn) throw new Error('模組沒有匯出 ' + entry);
  try {
    const r = fn();
    console.log(entry + ' returned', r);
  } catch (e) {
    console.log('FAILED in ' + entry + ': ' + e.message);
    console.log(e.stack.split('\n').slice(0, 4).join('\n'));
    process.exitCode = 1;
  }
  console.log('handshook', h.handshook, 'replyQ', !!h.replyQ, 'pending', h.pending ? h.pending.code : null);
}

main().catch((e) => { console.error('FAILED: ' + e.message); process.exit(1); });
