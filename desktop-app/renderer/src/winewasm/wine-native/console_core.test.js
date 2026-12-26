'use strict';
const { ConsoleCore, IO, SHIFT } = require('./console_core.js'), { ConsoleCodec } = require('./console_codec.js');
let bad = 0; const eq = (n, a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x === y) console.log('ok ' + n); else { bad++; console.log('失敗 ' + n + '：得到 ' + x + '，應為 ' + y); } };
const none = new Uint8Array(0), wide = (t) => { const b = Buffer.from(t, 'utf16le'); return new Uint8Array(b); }, u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; };
const mk = (cp = 950) => { const got = []; const c = new ConsoleCore({ oemCp: cp, codec: new ConsoleCodec(cp), onRead: (st, d) => got.push([st, Buffer.from(d || []).toString('latin1')]), onInterrupt: (x) => got.push(['int', x]) }); c.ioctl(IO.INIT_OUTPUT, 1, none, 0); c.got = got; return c; };
const W = (c, t) => c.ioctl(IO.WRITE_CONSOLE, 1, wide(t), 0), F = (c, b) => c.ioctl(IO.WRITE_FILE, 1, Uint8Array.from(b), 0);
const VK = { E: [13, 13], B: [8, 8], L: [37, 0], R: [39, 0], U: [38, 0], D: [40, 0], H: [36, 0], N: [35, 0], X: [46, 0], Z: [27, 27] };
const type = (c, t) => c.input([...t.matchAll(/<(\w)>|([\s\S])/g)].flatMap((m) => { const [vk, ch] = m[1] ? VK[m[1]] : [0, m[2].charCodeAt(0)]; return [ConsoleCore.key(ch, vk, 0, true, 0), ConsoleCore.key(ch, vk, 0, false, 0)]; }));
const read = (c, code = IO.READ_CONSOLE, n = 400) => { c.got.length = 0; c.ioctl(code, 0, none, n); return () => c.got.length ? (code === IO.READ_FILE ? c.got[0][1] : Buffer.from(c.got[0][1], 'latin1').toString('utf16le')) : null; };
let c = mk(); W(c, 'ab\r\ncd\b!\tx'); eq('換行、退格、定位點', c.text(), 'ab\nc!      x');
c = mk(); W(c, 'x'.repeat(79) + '中'); eq('全形字放不下就換行', c.text(), 'x'.repeat(79) + '\n中'); eq('游標在兩格之後', [c.active.cx, c.active.cy], [2, 1]);
W(c, '\b \b'); eq('退格一次刪一個全形字的格', c.active.cx, 0);
c = mk(); W(c, '中文'); c.active.cx = 1; W(c, 'a'); eq('蓋掉半個全形字', c.text(), ' a文');
c = mk(); for (let i = 0; i < 305; i++) W(c, i + '\n'); eq('捲動後最後一列', [c.text().split('\n').pop(), c.active.cy, c.active.win.b], ['304', 299, 299]);
c = mk(); F(c, [0xe4, 0xb8, 0xad, 0x41]); F(c, [0xe6]); F(c, [0x96]); F(c, [0x87]); eq('UTF-8，拆開寫也對', c.text(), '中A文');
c = mk(); for (const b of [0xa4, 0xa4, 0xa4, 0xe5, 0xa2, 0x77]) F(c, [b]); eq('Big5 逐位元組；框線佔兩格', [c.text(), c.active.cx], ['中文─', 6]);
c = mk(437); F(c, [0xc9, 0xcd, 0xbb]); eq('437 框線不會被當成 UTF-8', [c.text(), c.active.cx], ['╔═╗', 3]);
c = mk(); W(c, '\xe4\xb8\xad\xe6\x96\x87'); eq('C 執行庫放大的位元組', c.text(), '中文');
c = mk(); { const b = new Uint8Array(12); new DataView(b.buffer).setUint32(0, 2, true); new DataView(b.buffer).setUint32(8, 65001, true); c.ioctl(IO.SET_INPUT_INFO, 0, b, 0); F(c, [0xc3, 0xa9]); eq('程式設了 65001', c.text(), 'é'); }
c = mk(); c.ioctl(IO.SET_MODE, 1, u32(7), 0); W(c, '\x1b[31;1mR\x1b[0m\x1b[3;5HX\x1b[2K'); eq('ANSI 顏色與游標', [c.active.at[0], c.active.cx, c.active.cy, c.text()], [12, 5, 2, 'R']);
c = mk(); W(c, '> '); let r = read(c); type(c, 'abc<L><L>X<B>Y<N>!<E>'); eq('整行編輯', r(), 'aYbc!\r\n'); eq('回顯', c.text(), '> aYbc!');
r = read(c); type(c, 'second<E>'); r(); r = read(c); type(c, '<U><U><D>2<E>'); eq('歷史', r(), 'second2\r\n');
r = read(c); type(c, 'zz<U><D><E>'); eq('翻歷史後回到打到一半的內容', r(), 'zz\r\n');
r = read(c); type(c, '中文字<L><B><E>'); eq('中文編輯', r(), '中字\r\n'); eq('中文回顯', c.text().split('\n').pop(), '中字');
r = read(c, IO.READ_CONSOLE, 4); type(c, 'abcd<E>'); eq('緩衝不夠先給一部分', r(), 'ab'); eq('剩下的下次給', read(c)(), 'cd\r\n');
c = mk(); c.active.cy = 299; W(c, '> '); r = read(c); type(c, 'w'.repeat(100) + '<B>'); eq('最後一列打到換行會往上捲', c.text().split('\n').slice(-2), ['> ' + 'w'.repeat(78), 'w'.repeat(21)]); type(c, '<E>'); eq('長行', r().length, 101);
c = mk(); r = read(c, IO.READ_FILE); type(c, '中<E>'); eq('ReadFile 給預設字碼頁', Buffer.from(r(), 'latin1').toString('hex'), 'a4a40d0a');
c = mk(); c.ioctl(IO.SET_MODE, 0, u32(1), 0); r = read(c, IO.READ_CONSOLE, 2); type(c, 'k'); eq('單鍵', r(), 'k'); type(c, 'mn'); eq('還有幾筆沒讀', new DataView(c.ioctl(IO.GET_INPUT_COUNT, 0, none, 4).data.buffer).getUint32(0, true), 5);
c = mk(); c.input([ConsoleCore.key(3, 67, 0, true, 8)]); eq('Ctrl+C', c.got, [['int', 0xC000013A]]);
c = mk(); { const b = new Uint8Array(24), d = new DataView(b.buffer); d.setInt32(0, 2, true); d.setUint32(12, 3, true); d.setUint16(20, 35, true); c.ioctl(IO.FILL_OUTPUT, 1, b, 4); eq('填字', c.text(), '  ###'); }
c = mk(); W(c, 'a\nb\nc'); { const b = new Uint8Array(24), d = new DataView(b.buffer); [0, 1, 79, 2, 0, 0, 0, 0, 79, 299].forEach((v, i) => d.setInt16(i * 2, v, true)); d.setUint16(20, 32, true); d.setUint16(22, 7, true); c.ioctl(IO.SCROLL, 1, b, 0); eq('捲動矩形', c.text(), 'b\nc'); }
c = mk(); eq('輸出資訊大小', c.ioctl(IO.GET_OUTPUT_INFO, 1, none, 100).data.length, 100);
console.log(bad ? bad + ' 項失敗' : '全部通過'); process.exit(bad ? 1 : 0);
