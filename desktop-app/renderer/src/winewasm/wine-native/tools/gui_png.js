// 除錯用：把 wasmdrv 的 flush 表面（BGRA）存成 PNG（m0_run.js 的 GUIPNG=<檔>）。只在 Node 執行，不進網頁執行包。
'use strict';
const zlib = require('zlib'), fs = require('fs');
exports.save = (file, f, level) => {
  const raw = Buffer.alloc((f.sw * 4 + 1) * f.sh);
  for (let y = 0; y < f.sh; y++) { raw[y * (f.sw * 4 + 1)] = 0; for (let x = 0; x < f.sw; x++) { const si = (y * f.sw + x) * 4, di = y * (f.sw * 4 + 1) + 1 + x * 4; raw[di] = f.bits[si + 2]; raw[di + 1] = f.bits[si + 1]; raw[di + 2] = f.bits[si]; raw[di + 3] = 255; } }
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b) => { let c = -1; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(f.sw, 0); ih.writeUInt32BE(f.sh, 4); ih[8] = 8; ih[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, level === undefined ? undefined : { level })), chunk('IEND', Buffer.alloc(0))]));
};
