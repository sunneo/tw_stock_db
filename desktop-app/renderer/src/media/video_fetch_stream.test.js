// node renderer/src/media/video_fetch_stream.test.js
// 分段串流（HLS／DASH）：假下載器、不連網。
const nodeCrypto = require('crypto');
if (!globalThis.crypto) globalThis.crypto = nodeCrypto.webcrypto; // 舊版 node
const V = require('./video_fetch_core.js');
let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) pass++; else { fail++; console.log('✗', name, extra === undefined ? '' : JSON.stringify(extra)); } };
const throwsMsg = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };
const enc = (s) => new Uint8Array(Buffer.from(s));
const text = (b) => Buffer.from(b).toString();

(async () => {
    const base = 'https://cdn.example.com/v/index.m3u8';
    const m = V.parseM3u8('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100,CODECS="a,b"\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900\n/hi.m3u8\n', base);
    t('主清單取出兩個畫質與絕對網址', m.variants.length === 2 && m.variants[1].url === 'https://cdn.example.com/hi.m3u8' && m.variants[0].bandwidth === 100, m);
    const r = V.parseM3u8('#EXTM3U\n#EXT-X-MAP:URI="all.mp4",BYTERANGE="10@0"\n#EXTINF:1,\n#EXT-X-BYTERANGE:5\nall.mp4\n#EXTINF:1,\n#EXT-X-BYTERANGE:5\nall.mp4\n#EXT-X-ENDLIST\n', base);
    t('位元組範圍接續計算', r.segments.length === 3 && r.segments[1].range.start === 10 && r.segments[2].range.start === 15 && r.segments[2].range.end === 19, r.segments.map((s) => s.range));
    t('直播清單拒絕', throwsMsg(() => V.parseM3u8('#EXTM3U\n#EXTINF:1,\na.ts\n', base), /直播/));
    t('DRM 清單拒絕', throwsMsg(() => V.parseM3u8('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n#EXTINF:1,\na.ts\n#EXT-X-ENDLIST\n', base), /DRM/));
    t('非清單拒絕', throwsMsg(() => V.parseM3u8('<html>', base), /m3u8/));

    // AES-128（沒給 IV 用序號）
    const key = nodeCrypto.randomBytes(16);
    const encSeg = (plain, seq) => { const iv = Buffer.alloc(16); iv.writeUInt32BE(seq, 12); const c = nodeCrypto.createCipheriv('aes-128-cbc', key, iv); return new Uint8Array(Buffer.concat([c.update(plain), c.final()])); };
    const files = {
        'https://cdn.example.com/v/index.m3u8': enc('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nm.m3u8\n'),
        'https://cdn.example.com/v/m.m3u8': enc('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:1,\n1.ts\n#EXTINF:1,\n2.ts\n#EXT-X-ENDLIST\n'),
        'https://cdn.example.com/v/k': new Uint8Array(key),
        'https://cdn.example.com/v/1.ts': encSeg(Buffer.from('AAAA'), 7),
        'https://cdn.example.com/v/2.ts': encSeg(Buffer.from('BBBB'), 8),
    };
    const calls = [];
    let flaky = 1;
    const deps = {
        sleep: async () => {},
        fetchBytes: async (url) => {
            calls.push(url);
            if (url.endsWith('2.ts') && flaky-- > 0) return { ok: false, status: 503 };
            return files[url] ? { ok: true, status: 200, bytes: files[url] } : { ok: false, status: 404 };
        },
    };
    const got = await V.fetchSegmented({ url: base, ext: 'mp4', protocol: 'm3u8_native', headers: {}, fragments: [] }, deps);
    t('HLS：主清單→媒體清單→解密→照順序接起來', text(got.bytes) === 'AAAABBBB', text(got.bytes));
    t('失敗的分段自己重試', calls.filter((u) => u.endsWith('2.ts')).length === 2);
    t('金鑰只抓一次', calls.filter((u) => u.endsWith('/k')).length === 1);

    const frag = { url: 'https://cdn.example.com/a', ext: 'm4a', protocol: 'http_dash_segments', headers: {}, fragments: ['https://cdn.example.com/i', 'https://cdn.example.com/s1'] };
    files['https://cdn.example.com/i'] = enc('INIT');
    files['https://cdn.example.com/s1'] = enc('SEG1');
    t('DASH 分段清單照順序接', text((await V.fetchSegmented(frag, deps)).bytes) === 'INITSEG1');
    t('有分段清單的 DASH 判為分段', V.isSegmented(frag) && !V.isSegmented({ url: 'https://x.example/a.mp4', protocol: 'https', fragments: [] }));

    let msg = '';
    try { await V.fetchSegmented({ fragments: ['http://127.0.0.1/x'], headers: {}, ext: 'mp4' }, deps); } catch (e) { msg = e.message; }
    t('分段指向本機時拒絕', /內網|本機/.test(msg), msg);
    msg = '';
    try { await V.fetchSegmented({ fragments: ['https://cdn.example.com/none'], headers: {}, ext: 'mp4' }, deps); } catch (e) { msg = e.message; }
    t('分段一直失敗時附 HTTP 狀態與次數', /404/.test(msg) && /3次/.test(msg), msg);

    const ts = new Uint8Array(376); ts[0] = 0x47; ts[188] = 0x47;
    const mp4 = enc('\0\0\0\x18ftypisom0000');
    t('依檔頭判斷容器', V.sniffExt(ts, 'mp4') === 'ts' && V.sniffExt(mp4, 'mp4') === 'mp4' && V.sniffExt(mp4, 'm4a') === 'm4a');

    // 整個批次流程：單一 TS 串流會換封裝成 mp4
    const saved = [];
    const res = await V.runFetch({
        urls: ['https://video.example.com/p/1'], cookiesMode: 'none',
        deps: {
            sleep: async () => {},
            runYtDlp: async () => JSON.stringify({ ok: true, title: '片', parts: [{ url: 'https://cdn.example.com/t.m3u8', ext: 'mp4', kind: 'video+audio', protocol: 'm3u8_native', headers: {}, fragments: [] }] }),
            fetchBytes: async (url) => ({ ok: true, status: 200, bytes: url.endsWith('.m3u8') ? enc('#EXTM3U\n#EXTINF:1,\ns.ts\n#EXT-X-ENDLIST\n') : ts }),
            remux: async () => ({ ext: 'mp4', bytes: mp4 }),
            saveFile: async (bytes, filename, mime) => { saved.push({ filename, mime }); return { id: 'f1', filename }; },
            runBatch: async (o) => { const ok = [], failed = []; for (const it of o.items) { try { await o.run(it, {}); ok.push(it); } catch (e) { failed.push({ label: it.label, error: e.message }); } } return { ok, failed, skipped: [] }; },
        },
    });
    t('批次：分段下載後交付 mp4', res.ok && saved.length === 1 && saved[0].filename === '片.mp4' && saved[0].mime === 'video/mp4', { res, saved });

    // 沒有通知中心時的退路批次
    const pb = await V.plainBatch({ id: 'x', items: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }], skip: (it) => (it.key === 'c' ? '略過' : null), run: async (it) => { if (it.key === 'b') throw new Error('壞了'); return { n: it.key }; } });
    t('退路批次：成功、失敗、略過各歸各的', pb.ok.length === 1 && pb.ok[0].result.n === 'a' && pb.failed[0].error === '壞了' && pb.skipped[0].reason === '略過', pb);

    console.log(pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})();
