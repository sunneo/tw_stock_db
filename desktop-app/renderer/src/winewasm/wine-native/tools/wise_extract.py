"""Wise 安裝檔解包：逐段解原始 deflate，以後面 4 位元組 CRC32 驗證。用法：python -I wise_extract.py <exe> <輸出空資料夾>"""
import struct, sys, zlib, os

d = open(sys.argv[1], 'rb').read()
out = sys.argv[2]
os.makedirs(out, exist_ok=True)
pe = struct.unpack_from('<I', d, 0x3c)[0]
n = struct.unpack_from('<H', d, pe + 6)[0]
opt = struct.unpack_from('<H', d, pe + 20)[0]
end = 0
for i in range(n):
    o = pe + 24 + opt + 40 * i
    rs, ro = struct.unpack_from('<II', d, o + 16)
    end = max(end, ro + rs)


def inflate(at):
    z = zlib.decompressobj(-15)
    res = []
    p = at
    try:
        while not z.eof and p < len(d):
            res.append(z.decompress(d[p:p + 65536]))
            p += 65536
    except zlib.error:
        return None
    if not z.eof:
        return None
    used = min(p, len(d)) - at - len(z.unused_data)
    data = b''.join(res)
    q = at + used
    if len(d) < q + 4 or struct.unpack_from('<I', d, q)[0] != (zlib.crc32(data) & 0xffffffff):
        return None
    return data, q + 4


start = None
for a in range(end, end + 20000):
    r = inflate(a)
    if r and len(r[0]) > 64:
        start = a
        break
print('overlay', hex(end), 'first stream', start)
if start is None:
    sys.exit(1)
a, k = start, 0
while a < len(d) - 8:
    r = inflate(a)
    if not r:
        # 容許段與段之間少量雜訊
        for s in range(a + 1, min(a + 300000, len(d) - 8)):
            r = inflate(s)
            if r:
                break
        if not r:
            break
    data, nxt = r
    open(os.path.join(out, 'f%04d.bin' % k), 'wb').write(data)
    open(os.path.join(out, 'index.txt'), 'a').write('%d %d %d %d\n' % (k, a, nxt - a, len(data)))
    a = nxt
    k += 1
print('files', k, 'stopped at', a, 'of', len(d))
