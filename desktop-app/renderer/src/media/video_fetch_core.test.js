// node renderer/src/media/video_fetch_core.test.js
// 假下載器、假 cookie 來源、假同意、假存檔；不連網、不跑 Pyodide。
const V = require('./video_fetch_core.js');
let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) pass++; else { fail++; console.log('✗', name, extra === undefined ? '' : JSON.stringify(extra)); } };

// ---------- 網址分類 ----------
t('臉書影片網址是臉書', V.classifyUrl('https://www.facebook.com/someone/videos/123').site === 'facebook');
t('reels 網址是臉書', V.classifyUrl('https://www.facebook.com/reel/987654321').site === 'facebook');
t('fb.watch 是臉書', V.classifyUrl('https://fb.watch/abc123/').site === 'facebook');
t('臉書帶 cookie 網域', V.classifyUrl('https://m.facebook.com/x').cookieDomain === 'facebook.com');
t('一般網址的 cookie 網域是該網站（依目標網址）', V.classifyUrl('https://cdn.example.com/v.mp4').cookieDomain === 'example.com' && V.classifyUrl('https://cdn.example.com/v.mp4').cookieUrl === 'https://cdn.example.com/' && V.classifyUrl('https://cdn.example.com/v.mp4').site === 'generic');
t('可註冊網域：一般與多段後綴', V.registrableDomain('www.example.com') === 'example.com' && V.registrableDomain('a.b.co.uk') === 'b.co.uk' && V.registrableDomain('news.ntu.edu.tw') === 'ntu.edu.tw' && V.registrableDomain('localhost') === 'localhost');
t('YouTube 導回 youtube_download', V.classifyUrl('https://youtu.be/abcdefghijk').ok === false && V.classifyUrl('https://youtu.be/abcdefghijk').site === 'youtube');
t('ftp 拒絕', V.classifyUrl('ftp://example.com/a').ok === false);
t('非網址拒絕', V.classifyUrl('not a url').ok === false);
t('localhost 拒絕', V.classifyUrl('http://localhost:8080/a').ok === false);
t('內網 192.168 拒絕', V.classifyUrl('http://192.168.1.5/a').ok === false);
t('10.x 拒絕', V.classifyUrl('http://10.0.0.1/a').ok === false);
t('169.254 拒絕', V.classifyUrl('http://169.254.169.254/latest').ok === false);
t('IPv6 字面拒絕', V.classifyUrl('http://[::1]/a').ok === false);
t('假冒網域不算臉書', V.classifyUrl('https://notfacebook.com/x').site === 'generic');

// ---------- 抓網址 ----------
const urls = V.extractUrls('看這個 https://www.facebook.com/reel/1 （還有 https://example.com/a.mp4。）重複 https://www.facebook.com/reel/1');
t('抓到兩個不重複網址', urls.length === 2, urls);
t('句尾標點與括號去掉', urls[0] === 'https://www.facebook.com/reel/1' && urls[1] === 'https://example.com/a.mp4', urls);

// ---------- cookie 篩選與 Netscape 格式 ----------
const now = 1000000;
const nb = V.cookiesToNetscape([
    { name: 'c_user', value: '111', domain: '.facebook.com', path: '/', secure: true, expirationDate: now + 500 },
    { name: 'xs', value: 'abc', domain: 'www.facebook.com', path: '/', secure: false },
    { name: 'old', value: 'x', domain: '.facebook.com', path: '/', expirationDate: now - 5 },
    { name: 'other', value: 'y', domain: '.example.com', path: '/' },
    { name: 'bad name', value: 'z', domain: '.facebook.com', path: '/' },
    { name: 'tab', value: 'a\tb', domain: '.facebook.com', path: '/' },
    null,
], 'facebook.com', now);
t('保留兩筆臉書 cookie', nb.kept === 2, nb);
t('跳過四筆（過期、他站、名稱錯、值含 tab、null）', nb.skipped === 5, nb);
const lines = nb.text.trim().split('\n');
t('Netscape 首行是標頭', lines[0] === '# Netscape HTTP Cookie File');
const cols = lines[1].split('\t');
t('每行七欄', cols.length === 7, cols);
t('網域帶前導點、旗標 TRUE、secure 正確', cols[0] === '.facebook.com' && cols[1] === 'TRUE' && cols[3] === 'TRUE' && cols[5] === 'c_user' && cols[6] === '111', cols);
t('過期時間是整數', cols[4] === String(now + 500), cols);
t('host-only cookie 不加前導點、旗標 FALSE', lines[2].split('\t')[0] === 'www.facebook.com' && lines[2].split('\t')[1] === 'FALSE' && lines[2].split('\t')[3] === 'FALSE', lines[2]);
t('空網域回傳沒有 cookie', V.cookiesToNetscape([], 'facebook.com', now).kept === 0);

// ---------- yt-dlp 腳本 ----------
const sNo = V.buildYtDlpScript({ url: 'https://www.facebook.com/reel/1', cookieFile: null });
t('沒有 cookie 時不設 cookiefile', sNo.indexOf('cookiefile') < 0);
const sYes = V.buildYtDlpScript({ url: 'https://www.facebook.com/reel/1', cookieFile: '/tmp/a.txt' });
t('有 cookie 時設 cookiefile', sYes.indexOf('opts["cookiefile"] = "/tmp/a.txt"') >= 0);
const sQ = V.buildYtDlpScript({ url: 'https://x.example/a"b\'c' });
t('網址的引號被 JSON 跳脫', sQ.indexOf('ydl.extract_info("https://x.example/a\\"b\'c", download=False)') >= 0, sQ.split('\n').filter((l) => /extract_info/.test(l)));
t('腳本把 cookiejar 交給橋接（_fa_yt_jar）', sYes.indexOf('_fa_yt_jar = ydl.cookiejar') >= 0 && sNo.indexOf('_fa_yt_jar') >= 0);
t('腳本不含 youtube 專屬設定', sYes.indexOf('youtube') < 0 && sYes.indexOf('deno') < 0 && sYes.indexOf('po_token') < 0);

// ---------- 結果解析與錯誤分類 ----------
const ok1 = V.parseYtDlpOutput(JSON.stringify({ ok: true, title: '測試影片', parts: [{ url: 'https://cdn.example/v.mp4', ext: 'mp4', kind: 'video+audio', headers: { 'User-Agent': 'x' } }, { url: '' }] }));
t('成功解析並過濾空網址', ok1.ok && ok1.parts.length === 1 && ok1.title === '測試影片', ok1);
const login = V.parseYtDlpOutput(JSON.stringify({ ok: false, error: 'ERROR: [facebook] 123: This content isn\'t available. Login required.' }));
t('登入錯誤不重試且有中文提示', login.ok === false && login.kind === 'login' && login.retryable === false && /登入/.test(login.hint), login);
const tr = V.parseYtDlpOutput(JSON.stringify({ ok: false, error: 'HTTP Error 503: Service Unavailable' }));
t('503 是暫時性', tr.retryable === true && tr.kind === 'transient', tr);
t('不支援網址有提示', V.parseYtDlpOutput(JSON.stringify({ ok: false, error: 'Unsupported URL: https://x' })).kind === 'unsupported');
t('影片不可用不重試', V.parseYtDlpOutput(JSON.stringify({ ok: false, error: 'Video unavailable' })).retryable === false);
t('亂碼結果有具體說明', V.parseYtDlpOutput('<html>oops').ok === false && /不是 JSON/.test(V.parseYtDlpOutput('<html>oops').error));

// ---------- 批次流程（假依賴） ----------
function makeDeps(over) {
    const store = new Map();
    const state = {
        ytCalls: [], scripts: [], written: {}, removed: [], sleeps: [], asked: [], consentSet: [],
        cookieCalls: [], saved: store,
    };
    let idSeq = 0;
    const consent = over.consent === undefined ? { 'facebook.com': null } : over.consent;
    const deps = {
        runYtDlp: over.runYtDlp || (async (script) => {
            state.ytCalls.push(1); state.scripts.push(script);
            return JSON.stringify({ ok: true, title: over.title === undefined ? '夏日 Reels' : over.title, parts: over.parts || [{ url: 'https://cdn.example/v.mp4', ext: 'mp4', kind: 'video+audio', headers: {} }] });
        }),
        writeFile: async (name, text) => { state.written[name] = text; return '/tmp/' + name; },
        removeFile: async (path) => { state.removed.push(path); },
        fetchBytes: over.fetchBytes || (async () => ({ ok: true, status: 200, bytes: new Uint8Array([1, 2, 3, 4]) })),
        saveFile: async (bytes, filename, mime) => { idSeq++; const id = 'file-' + idSeq; store.set(id, { filename, mime, bytes }); return { id, filename }; },
        remux: over.remux,
        getConsent: (d) => (d in consent ? consent[d] : null),
        setConsent: (d, v) => { state.consentSet.push([d, v]); consent[d] = v; },
        askConsent: async (d) => { state.asked.push(d); return over.answer === undefined ? true : over.answer; },
        getCookies: async (d) => { state.cookieCalls.push(d); return over.cookies || [{ name: 'c_user', value: 'SECRET-COOKIE-VALUE', domain: '.facebook.com', path: '/', secure: true, expirationDate: 0 }]; },
        runBatch: async (opts) => {
            const out = { ok: [], failed: [], skipped: [] };
            for (const item of opts.items) {
                const reason = opts.skip ? opts.skip(item) : null;
                if (reason) { out.skipped.push({ key: item.key, label: item.label, reason }); continue; }
                try { out.ok.push({ key: item.key, label: item.label, result: await opts.run(item) }); }
                catch (err) { out.failed.push({ key: item.key, label: item.label, error: String(err.message || err) }); }
            }
            return out;
        },
        sleep: async (ms) => { state.sleeps.push(ms); },
    };
    return { deps, state, store };
}

(async () => {
    // 1. 臉書、同意未設定 → 詢問一次、允許、帶 cookie、用完刪檔、結果有 file_id
    {
        const { deps, state, store } = makeDeps({ consent: { 'facebook.com': null } });
        const r = await V.runFetch({ urls: ['https://www.facebook.com/reel/1'], deps });
        t('臉書第一次會詢問同意', state.asked.length === 1 && state.asked[0] === 'facebook.com', state.asked);
        t('同意記錄為 yes', state.consentSet.length === 1 && state.consentSet[0][1] === 'yes', state.consentSet);
        t('取 cookie 只用 facebook.com', state.cookieCalls.length === 1 && state.cookieCalls[0] === 'facebook.com');
        t('腳本有 cookiefile', /cookiefile/.test(state.scripts[0] || ''));
        t('下載成功', r.ok === true && r.results.length === 1, r);
        t('cookies_used 為 true', r.results[0].cookies_used === true);
        t('file_id 存在於存檔', store.has(r.results[0].file_id), r.results[0]);
        t('cookie 檔案用完刪除', state.removed.length === 1 && state.removed[0] === Object.keys(state.written).map((n) => '/tmp/' + n)[0], state.removed);
        const blob = JSON.stringify(r) + JSON.stringify(state.scripts);
        t('cookie 值不出現在結果或腳本', blob.indexOf('SECRET-COOKIE-VALUE') < 0);
        t('結果標明沒有範圍驗證', r.verification_skipped === true && r.results[0].scope_check === 'none');
    }
    // 2. 同意為 no → 不取 cookie、不詢問
    {
        const { deps, state } = makeDeps({ consent: { 'facebook.com': 'no' } });
        const r = await V.runFetch({ urls: ['https://www.facebook.com/reel/2'], deps });
        t('同意為 no 不詢問', state.asked.length === 0);
        t('同意為 no 不取 cookie', state.cookieCalls.length === 0);
        t('同意為 no 腳本沒有 cookie', state.scripts[0].indexOf('cookiefile') < 0);
        t('同意為 no 仍可下載公開內容', r.ok === true && r.results[0].cookies_used === false);
    }
    // 3. cookiesMode none 即使同意也不取
    {
        const { deps, state } = makeDeps({ consent: { 'facebook.com': 'yes' } });
        await V.runFetch({ urls: ['https://fb.watch/x'], cookiesMode: 'none', deps });
        t('cookiesMode none 不取 cookie', state.cookieCalls.length === 0);
    }
    // 4. 使用者拒絕（取消）→ 記成 no，不取 cookie
    {
        const { deps, state } = makeDeps({ consent: { 'facebook.com': null }, answer: false });
        await V.runFetch({ urls: ['https://www.facebook.com/reel/3'], deps });
        t('拒絕時記成 no', state.consentSet[0][1] === 'no' && state.cookieCalls.length === 0);
    }
    // 5. 暫時性失敗後重試成功
    {
        let n = 0;
        const { deps, state } = makeDeps({
            consent: { 'facebook.com': 'no' },
            runYtDlp: async (script) => {
                n++; state.scripts.push(script);
                return n === 1 ? JSON.stringify({ ok: false, error: 'HTTP Error 503: Service Unavailable' })
                    : JSON.stringify({ ok: true, title: '重試成功', parts: [{ url: 'https://cdn.example/v.mp4', ext: 'mp4', kind: 'video+audio', headers: {} }] });
            },
        });
        const r = await V.runFetch({ urls: ['https://example.com/v'], deps });
        t('暫時性失敗會重試一次', n === 2 && state.sleeps.length === 1 && state.sleeps[0] === V.BACKOFF[0], { n, sleeps: state.sleeps });
        t('重試後成功', r.ok === true && r.results[0].title === '重試成功');
    }
    // 6. 登入失敗：不重試，訊息具體
    {
        const { deps, state } = makeDeps({
            consent: { 'facebook.com': 'no' },
            runYtDlp: async () => JSON.stringify({ ok: false, error: 'Login required' }),
        });
        const r = await V.runFetch({ urls: ['https://www.facebook.com/reel/4'], deps });
        t('登入失敗不重試', state.sleeps.length === 0);
        t('登入失敗進 failed 清單', r.ok === false && r.failed.length === 1 && /登入/.test(r.failed[0].error) && /已試1\/3次/.test(r.failed[0].error), r.failed);
    }
    // 7. YouTube 跳過，不執行 yt-dlp
    {
        const { deps, state } = makeDeps({});
        const r = await V.runFetch({ urls: ['https://www.youtube.com/watch?v=abcdefghijk'], deps });
        t('YouTube 進 skipped', r.skipped.length === 1 && /youtube_download/.test(r.skipped[0].reason), r.skipped);
        t('YouTube 不執行 yt-dlp', state.ytCalls.length === 0);
        t('全部跳過時 ok 為 false', r.ok === false);
    }
    // 8. 兩檔：有 remux 合併成一檔；沒有 remux 分開交付
    {
        const parts = [{ url: 'https://cdn.example/v.mp4', ext: 'mp4', kind: 'video', headers: {} }, { url: 'https://cdn.example/a.m4a', ext: 'm4a', kind: 'audio', headers: {} }];
        const { deps, store } = makeDeps({ consent: { 'facebook.com': 'no' }, parts, remux: async () => ({ ext: 'mp4', bytes: new Uint8Array([9, 9]) }) });
        const r = await V.runFetch({ urls: ['https://example.com/x'], deps });
        t('有 remux 時合併成一檔', store.size === 1 && r.results[0].filename.indexOf('.mp4') > 0, [...store.values()].map((x) => x.filename));
        const d2 = makeDeps({ consent: { 'facebook.com': 'no' }, parts });
        const r2 = await V.runFetch({ urls: ['https://example.com/x'], deps: d2.deps });
        t('沒有 remux 時分開交付兩檔', d2.store.size === 2 && /尚未合併/.test(r2.results[0].note), r2.results[0]);
    }
    // 9. yt-dlp 執行丟例外：有具體原因，且仍會刪除 cookie 檔
    {
        const { deps, state } = makeDeps({
            consent: { 'facebook.com': 'yes' },
            runYtDlp: async () => { throw new Error('Pyodide 壞掉'); },
        });
        const r = await V.runFetch({ urls: ['https://www.facebook.com/reel/5'], deps });
        t('執行例外有具體原因', r.failed.length === 1 && /yt-dlp 執行失敗：Pyodide 壞掉/.test(r.failed[0].error), r.failed);
        t('失敗時仍刪除 cookie 檔', state.removed.length === 1 && state.removed[0].indexOf('fa-vf-cookies') >= 0, state.removed);
    }
    // 10. 空檔案不交付
    {
        const { deps, store } = makeDeps({ consent: { 'facebook.com': 'no' }, fetchBytes: async () => ({ ok: true, status: 200, bytes: new Uint8Array([]) }) });
        const r = await V.runFetch({ urls: ['https://example.com/e'], deps });
        t('空檔案判定失敗', r.failed.length === 1 && /空的/.test(r.failed[0].error) && store.size === 0, r.failed);
    }
    // 11. 下載 HTTP 失敗有狀態碼
    {
        const { deps } = makeDeps({ consent: { 'facebook.com': 'no' }, fetchBytes: async () => ({ ok: false, status: 403 }) });
        const r = await V.runFetch({ urls: ['https://example.com/f'], deps });
        t('媒體 HTTP 403 寫進錯誤', r.failed.length === 1 && /HTTP 403/.test(r.failed[0].error), r.failed);
    }
    // 12. 串接：下載結果的 file_id 可以直接交給後續的轉逐字稿
    {
        const { deps, store } = makeDeps({ consent: { 'facebook.com': 'no' } });
        const r = await V.runFetch({ urls: ['https://www.facebook.com/reel/6'], deps });
        const transcribe = (fileArg) => {
            const rec = store.get(fileArg);
            return rec ? { ok: true, text: '逐字稿來自 ' + rec.filename } : { ok: false, error: '找不到 ' + fileArg };
        };
        const tr = transcribe(r.results[0].file_id);
        t('串接：file_id 直接給逐字稿工具', tr.ok === true && tr.text.indexOf('.mp4') > 0, tr);
    }
    // 13. 沒有網址
    {
        const { deps } = makeDeps({});
        const r = await V.runFetch({ urls: [], deps });
        t('沒有網址有說明', r.ok === false && /沒有可下載的網址/.test(r.error));
    }
    // 14. 檔名安全化
    t('檔名去除非法字元', V.safeName('a/b:c*?"<>|d', 'x') === 'a_b_c______d', V.safeName('a/b:c*?"<>|d', 'x'));
    t('空標題用備用名', V.safeName('   ', 'fb-1') === 'fb-1');

    // 15. httpOnly 前綴與 host-only 格式
    {
        const h = V.cookiesToNetscape([{ name: 'sb', value: 'v1', domain: '.facebook.com', path: '/', httpOnly: true, secure: true, expirationDate: now + 9 }], 'facebook.com', now);
        const cols = h.text.trim().split('\n')[1].split('\t');
        t('httpOnly 加 #HttpOnly_ 前綴', cols[0] === '#HttpOnly_.facebook.com' && cols[3] === 'TRUE', cols);
        const s = V.cookiesToNetscape([{ name: 'x', value: 'y', domain: 'facebook.com', path: '/', httpOnly: false }], 'facebook.com', now);
        t('非 httpOnly 不加前綴', s.text.trim().split('\n')[1].split('\t')[0] === 'facebook.com' && s.kept === 1, s.text);
    }
    // 16. 只經由瀏覽器控制取 cookie，且只查請求的那個網址；沒有瀏覽器控制時丟出具體原因
    {
        const seen = [];
        globalThis.window = { desktopAPI: { browserControl: { call: async (cmd, args) => { seen.push([cmd, args.url]); return { ok: true, cookies: [{ name: 'c_user', value: '1', domain: '.facebook.com' }] }; } } } };
        const got = await V.makeHostDeps({}).getCookies('facebook.com', 'https://www.facebook.com/');
        t('取 cookie 走瀏覽器控制，參數是網址', seen.length === 1 && seen[0][0] === 'cookies_getall' && seen[0][1] === 'https://www.facebook.com/' && got.length === 1, seen);
        window.desktopAPI.browserControl.call = async () => ({ ok: false, error: 'NOT_CONNECTED', note: '擴充功能沒連線' });
        let msg = '';
        try { await V.makeHostDeps({}).getCookies('example.com', 'https://example.com/'); } catch (e) { msg = e.message; }
        t('擴充功能沒連線時丟出具體原因', /擴充功能沒連線/.test(msg) && /example\.com/.test(msg), msg);
        delete globalThis.window;
        let msg2 = '';
        try { await V.makeHostDeps({}).getCookies('example.com', 'https://example.com/'); } catch (e) { msg2 = e.message; }
        t('沒有瀏覽器控制介面也丟錯', /沒有瀏覽器控制介面/.test(msg2), msg2);
    }
    // 16b. 一般網站也要先同意，同意後才取（網域是該網站）
    {
        const { deps, state } = makeDeps({ consent: { 'example.com': null } });
        await V.runFetch({ urls: ['https://cdn.example.com/a.mp4'], deps });
        t('一般網站第一次也詢問同意（網域 example.com）', state.asked.length === 1 && state.asked[0] === 'example.com', state.asked);
        t('一般網站取 cookie 時傳入網址', state.cookieCalls[0] === 'example.com');
    }
    // 17. 結果摘要不含 cookie 值
    {
        const txt = V.summarizeResult({ ok: true, results: [{ filename: 'a.mp4', size_bytes: 2048, cookies_used: true }], failed: [{ url: 'https://x', error: 'Login required' }], skipped: [{ url: 'https://youtu.be/x', reason: 'YouTube 請用 youtube_download' }], note: '' });
        t('摘要有成功、失敗、跳過', /a\.mp4/.test(txt) && /Login required/.test(txt) && /youtube_download/.test(txt) && /已用登入狀態/.test(txt), txt);
    }

    // 18. 橋接回傳網址：代理包過的網址不回傳（防止 yt-dlp 無限重打），真轉址才用最終網址
    {
        const REQ = 'https://cdn.example.com/v.mp4';
        t('無轉址（resp.url 是代理網址）回原網址', V.bridgeResponseUrl(REQ, 'http://127.0.0.1:4956/proxy/' + REQ) === REQ);
        t('多層代理網址也回原網址', V.bridgeResponseUrl(REQ, 'http://127.0.0.1:4956/proxy/http://127.0.0.1:4956/proxy/' + REQ) === REQ);
        t('真轉址到別站：用最終網址', V.bridgeResponseUrl(REQ, 'https://other.example.net/real.mp4') === 'https://other.example.net/real.mp4');
        t('resp.url 空白回原網址', V.bridgeResponseUrl(REQ, '') === REQ);
        t('resp.url 不合法回原網址', V.bridgeResponseUrl(REQ, 'not a url') === REQ);
    }
    // 19. 寫 cookie 檔前一定先載入 Pyodide（寫入順序）
    {
        const order = [];
        const fa = {
            _pyodideInstance: null,
            async _ensureYtDlpLoaded() {
                order.push('ensure-start');
                await new Promise((r) => setTimeout(r, 5));
                this._pyodideInstance = { FS: { writeFile(p, text) { order.push('write:' + p + ':' + text.length); }, unlink() {} } };
                order.push('ensure-done');
            },
        };
        const deps = V.makeHostDeps(fa);
        const p = await deps.writeFile('c.txt', 'abc');
        t('寫入前先載入 Pyodide（順序正確）', order.join(' > ') === 'ensure-start > ensure-done > write:/tmp/c.txt:3', order);
        t('寫入路徑在 /tmp', p === '/tmp/c.txt');
        // 載入失敗：寫入不能假裝成功
        const bad = { _pyodideInstance: null, async _ensureYtDlpLoaded() { throw new Error('載入失敗'); } };
        let msg = '';
        try { await V.makeHostDeps(bad).writeFile('c.txt', 'x'); } catch (e) { msg = e.message; }
        t('Pyodide 載入失敗時寫入丟出原因', msg === '載入失敗', msg);
    }
    // 20. 橋接的 x-fa 標頭轉換（取自 floating-assistant 原始碼的 _httpProxyControlHeaders，原樣執行）
    {
        const fs = require('fs'); const path = require('path');
        const src = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8');
        const a = src.indexOf('    _httpProxyControlHeaders(headers, o) {');
        let depth = 0, end = -1;
        for (let i = a; i < src.length; i++) { const c = src[i]; if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break; } } }
        const vm = require('vm');
        const obj = vm.runInNewContext('({' + src.slice(a, end) + '})');
        const out1 = obj._httpProxyControlHeaders({ Cookie: 'a=b', Referer: 'https://r.example/', 'User-Agent': 'UA-X', Accept: '*/*' }, {});
        t('Cookie 轉成 x-fa-cookie（不留 Cookie）', out1['x-fa-cookie'] === 'a=b' && !('Cookie' in out1) && !('cookie' in out1), out1);
        t('Referer 轉成 x-fa-referer', out1['x-fa-referer'] === 'https://r.example/' && !('Referer' in out1), out1);
        t('User-Agent 轉成 x-fa-user-agent', out1['x-fa-user-agent'] === 'UA-X' && !('User-Agent' in out1), out1);
        t('其他標頭保留', out1.Accept === '*/*', out1);
        const out2 = obj._httpProxyControlHeaders({ cookie: 'lower=1' }, { cookie: 'opt=2' });
        t('明確傳入的 cookie 選項優先', out2['x-fa-cookie'] === 'opt=2', out2);
    }

    // 21. 對話裡的進度卡片批次
    {
        const calls = [];
        const prog = { update: (p) => calls.push(['u', p]), log: (l) => calls.push(['l', l]), finish: (s) => calls.push(['f', s]), fail: (s) => calls.push(['x', s]) };
        const fa = { stopRequested: false };
        const r = await V.cardBatch(fa, { id: 'b', title: '影片下載（3 項）', items: [{ key: 'a', label: 'u1' }, { key: 'b', label: 'u2' }, { key: 'c', label: 'u3' }],
            skip: (it) => it.key === 'c' ? '不支援' : null,
            run: async (it, ctx) => { ctx.setStage('解析中'); if (it.key === 'b') throw new Error('壞了'); return { filename: it.label + '.mp4' }; },
            describe: (x) => x.filename }, prog);
        t('卡片批次：成功/失敗/略過各一', r.ok.length === 1 && r.failed.length === 1 && r.skipped.length === 1, r);
        t('卡片批次：階段文字進卡片', calls.some((c) => c[0] === 'u' && /1\/3.*解析中/.test(c[1].status || '')), calls);
        t('卡片批次：有失敗紀錄、整體為完成', calls.some((c) => c[0] === 'l' && /壞了/.test(c[1])) && calls.some((c) => c[0] === 'f'), calls);
        const c2 = []; const p2 = { update() {}, log() {}, finish: (s) => c2.push('f'), fail: (s) => c2.push('x') };
        await V.cardBatch(fa, { items: [{ key: 'a', label: 'u' }], run: async () => { throw new Error('e'); } }, p2);
        t('卡片批次：全失敗時卡片標失敗', c2[0] === 'x', c2);
    }

    console.log('video_fetch_core: ' + pass + ' passed, ' + fail + ' failed');
    if (fail) process.exitCode = 1;
})();
