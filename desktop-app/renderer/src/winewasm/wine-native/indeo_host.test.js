'use strict';
// 影片解碼宿主端：登錄補丁、下載與檢查碼、失敗時的行為。用法：node indeo_host.test.js [indeo.wasm]（給了 wasm 才跑「取得成功」那段）
const assert = require('assert'), fs = require('fs'), crypto = require('crypto');
const H = require('./indeo_host.js');
const { shimBytes } = require('./host_shims.js');

for (const n of [0, 1, 55, 56, 63, 64, 65, 4097]) { const b = crypto.randomBytes(n); assert.strictEqual(H.sha256Hex(b), crypto.createHash('sha256').update(b).digest('hex'), 'SHA-256 長度 ' + n); }

const head = '[Software\\\\Microsoft\\\\Windows NT\\\\CurrentVersion\\\\Drivers32]';
let r = H.addVideoDrivers('REG\n\n' + head + ' 1\n#time=1\n"vidc.cvid"="mine.dll"\n\n[Next] 1\n"a"="b"\n');
assert(r.includes(head + ' 1\n#time=1\n"vidc.iv31"="vidcindeo.dll"\n') && r.includes('"vidc.iv50"="vidcindeo.dll"'));
assert.strictEqual(r.match(/vidc\.cvid/g).length, 1, '已有的值不覆蓋'); assert(r.includes('\n\n[Next] 1\n"a"="b"\n'), '下一段不動');
assert(H.addVideoDrivers('REG\n').includes(head), '沒有這一段就補上');
assert.strictEqual(H.addVideoDrivers(r), r, '重複執行不變');
assert(shimBytes('vidcindeo.dll')[0] === 0x4d, '驅動已內嵌');

// 假處理器：開檔要求走 int 0xfa；其他中斷原樣交回
const cpuOf = () => { const c = { dv: new DataView(new ArrayBuffer(0x1000000)), S: new Int32Array(8), other: 0, onInt() { c.other++; return 7; }, runSlice: () => 1 }; return c; };
const open = (cpu, fcc) => { const p = 0x2000; [1, fcc, 320, 240].forEach((v, i) => cpu.dv.setUint32(p + 4 * i, v, true)); cpu.S[0] = H.MAGIC; cpu.S[3] = p; cpu.onInt(0xfa, cpu); return cpu.S[0]; };
const IV50 = 0x30357669, said = [];
let tries = 0, reply = () => { throw new Error('net'); };
globalThis.XMLHttpRequest = class { open() { tries++; } send() { Object.assign(this, reply()); } };
let cpu = cpuOf(); H.createIndeoHost(H.createIndeoSource(), (t) => said.push(t)).attach(cpu);
assert.strictEqual(cpu.dv.getUint32(H.FLAG_ADDR, true), H.MAGIC, '旗標');
assert.strictEqual(open(cpu, IV50), 0, '抓不到：開啟失敗但不丟例外'); assert.strictEqual(open(cpu, IV50), 0);
assert.strictEqual(tries, 1, '同一次執行只試一次'); assert.strictEqual(said.length, 1, '只說一次'); assert(/iv50.*無法播放.*連不上.*照常執行/.test(said[0]), said[0]);
cpu.S[0] = 5; assert.strictEqual(cpu.onInt(0x2e, cpu), 7); assert.strictEqual(cpu.other, 1, '其他中斷不攔');
cpu.dv.setUint32(H.FLAG_ADDR, 0, true); cpu.runSlice(0, 0); assert.strictEqual(cpu.dv.getUint32(H.FLAG_ADDR, true), H.MAGIC, '每個時間片補旗標');
for (const [bad, want] of [[{ status: 404 }, /HTTP 404/], [{ status: 200, response: new ArrayBuffer(H.ASSET.size) }, /檢查碼不符/]]) { reply = () => bad; assert.throws(() => H.createIndeoSource().get(), want); }

if (process.argv[2]) {
  const b = fs.readFileSync(process.argv[2]); reply = () => ({ status: 200, response: b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
  cpu = cpuOf(); const h = H.createIndeoHost(H.createIndeoSource(), (t) => said.push(t)); h.attach(cpu);
  assert(open(cpu, IV50) > 0, '開啟成功'); assert.strictEqual(open(cpu, 0x34357669), 0); assert(/iv54/.test(said[1]), '不支援的格式也說明');
  assert.strictEqual(h.stats.opens, 1);
  // 使用者自己編的版本：尾端加一個自訂區段（內容合法、檢查碼不同），指定網址時可用，沒指定時要拒絕
  const own = Buffer.concat([b, Buffer.from([0, 2, 1, 0x78])]); reply = () => ({ status: 200, response: own.buffer.slice(own.byteOffset, own.byteOffset + own.length) });
  assert(H.createIndeoSource({ url: 'https://example.test/my.wasm' }).get() instanceof WebAssembly.Module, '自訂解碼器');
  assert.throws(() => H.createIndeoSource().get(), /檢查碼不符/);
}
// 即時存檔：播到一半存 → 全新的宿主讀回 → 之後每一格都相同（第二個參數給 Indeo 的 .avi 才跑）。中途存、快取命中而有未解的格時存，都要對
if (process.argv[3]) {
  const b = fs.readFileSync(process.argv[2]), avi = fs.readFileSync(process.argv[3]), at = avi.indexOf('movi') + 4, fr = [], fcc = avi.toString('latin1', avi.indexOf('vids') + 4, avi.indexOf('vids') + 8), bih = avi.indexOf('strf') + 8, w = avi.readInt32LE(bih + 4), h = avi.readInt32LE(bih + 8);
  for (let p = at; p + 8 < avi.length && fr.length < 60;) { const id = avi.toString('latin1', p, p + 4), n = avi.readUInt32LE(p + 4); if (id === 'LIST') { p += 12; continue; } if (/^\d\dd[cb]$/.test(id)) fr.push(Uint8Array.from(avi.subarray(p + 8, p + 8 + n))); p += 8 + n + (n & 1); }
  assert(fr.length === 60 && H.isKeyFrame(fcc, fr[0]), fcc + ' ' + fr.length);
  const mod = () => H.createIndeoSource({ bytes: new Uint8Array(b) }), run = () => { const src = mod(), host = H.createIndeoHost(src, () => {}), dv = new DataView(new ArrayBuffer(8 << 20)), u8 = new Uint8Array(dv.buffer), size = ((w * 3 + 3) & ~3) * h;
    const call = (...a) => { a.forEach((v, i) => dv.setUint32(0x1000 + 4 * i, v, true)); return host.call(dv, 0x1000); };
    return { host, open: () => call(1, Buffer.from(fcc).readUInt32LE(0), w, h), dec(id, f) { u8.set(f, 0x10000); u8.fill(0, 0x200000, 0x200000 + size); assert.strictEqual(call(3, id, 0x10000, f.length, 0x200000, 24, 1, size), 0); return crypto.createHash('sha1').update(u8.subarray(0x200000, 0x200000 + size)).digest('hex'); } }; };
  for (const loop of [false, true]) {
    const A = run(), id = A.open(); for (let i = 0; i < 25; i++) A.dec(id, fr[i]); if (loop) for (let i = 0; i < 10; i++) A.dec(id, fr[i]);   // 倒回去重播：全部命中快取，未解的格留著
    const st = A.host.saveState(), B = run(); B.host.loadState(st); const from = loop ? 10 : 25; assert.strictEqual(st.streams[0][1].pending.length > 0, loop);
    for (let i = from; i < 60; i++) assert.strictEqual(B.dec(id, fr[i]), A.dec(id, fr[i]), '第 ' + i + ' 格'); assert(new Set([fr[30], fr[55]].map((f) => f.length)).size); assert.strictEqual(B.open(), id + 1);
    console.log('影片存讀 ok', fcc, w + 'x' + h, '狀態 ' + (st.streams[0][1].dec.mem.length >> 10) + ' KB');
  }
}
console.log('indeo_host.test OK' + (process.argv[2] ? '（含解碼器）' : ''));
