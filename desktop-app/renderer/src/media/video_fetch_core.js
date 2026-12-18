/* 通用影片下載核心（UMD，純函式；不碰 DOM、不直接碰網路）。
 * 設計見 desktop-app/docs/REPORT.video-fetch.md。
 * 重點：
 *   - 網址分類：臉書（facebook.com／fb.com／fb.watch，含 reel）、一般網址；YouTube 一律導回 youtube_download（它有範圍驗證，這裡不放寬）；
 *     擋 localhost 與內網位址。
 *   - cookie：只給臉書網域；使用者同意後才取；寫成 Netscape 檔放在 Pyodide 記憶體檔案系統，用完刪除；值永遠不寫進日誌或錯誤訊息。
 *   - yt-dlp：腳本由這裡產生（網址用 JSON 字串嵌入），結果解析與錯誤分類也在這裡。
 *   - runFetch：批次流程；所有外部能力（執行 yt-dlp、存檔、取 cookie、詢問同意、通知卡片）都由呼叫端注入，node 測試用假的。
 * 只用到的依賴：無（不依賴 yt_net_core，避免嵌入順序問題）。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaVideoFetch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const MAX_ATTEMPTS = 3;
    const YTDLP_TIMEOUT_MS = 240000; // 單次 yt-dlp 解析的上限
    const BACKOFF = [600, 1800, 4000];
    // 不用 ffmpeg：優先單一 http 影音合一檔，其次 http 影片＋音訊兩檔；都沒有才用分段串流（HLS／DASH，自己抓分段接起來）
    const FORMAT = 'best[protocol^=http][ext=mp4]/best[protocol^=http]/bestvideo[protocol^=http]+bestaudio[protocol^=http]/best[protocol^=m3u8]/bestvideo+bestaudio/best';
    const SEGMENT_PARALLEL = 4;
    const SEGMENT_ATTEMPTS = 3;
    const FACEBOOK_HOSTS = ['facebook.com', 'fb.com', 'fb.watch'];
    const YOUTUBE_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];
    // 多段的公共後綴（取「可註冊網域」用）；其餘一律取最後兩段
    const MULTI_PART_SUFFIXES = ['com.tw', 'net.tw', 'org.tw', 'edu.tw', 'co.uk', 'co.jp', 'com.au', 'com.hk', 'com.cn', 'co.kr'];
    // 網址的主機 → 可註冊網域（www.example.com → example.com；a.b.co.uk → b.co.uk）
    function registrableDomain(host) {
        const h = String(host || '').toLowerCase().replace(/\.$/, '');
        const parts = h.split('.');
        if (parts.length <= 2) return h;
        const last2 = parts.slice(-2).join('.');
        if (MULTI_PART_SUFFIXES.indexOf(last2) >= 0 && parts.length >= 3) return parts.slice(-3).join('.');
        return last2;
    }

    function hostIn(host, list) { return list.some((d) => host === d || host.endsWith('.' + d)); }

    // 本機與內網位址一律拒絕（避免拿桌面版當跳板去打內網）
    function isPrivateHost(h) {
        h = String(h || '').toLowerCase();
        if (!h) return true;
        if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
        if (h.indexOf(':') >= 0 || h.startsWith('[')) return true; // IPv6 字面位址一律拒絕
        const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
        if (m) {
            const a = +m[1], b = +m[2];
            return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
        }
        return false;
    }

    // { ok, site: 'facebook'|'generic'|'youtube', url, cookieDomain, cookieUrl, reason }
    // cookieDomain：同意與篩選用的可註冊網域；cookieUrl：向擴充功能請求 cookie 用的網址（只限這一個網站）
    // 臉書的 fb.watch 等短網址會跳到 facebook.com，所以臉書一律用 www.facebook.com 的 cookie。
    function classifyUrl(raw) {
        let u;
        try { u = new URL(String(raw || '').trim()); } catch (_) { return { ok: false, reason: '不是合法的網址' }; }
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: '只接受 http 或 https 網址' };
        const host = u.hostname.toLowerCase();
        if (isPrivateHost(host)) return { ok: false, reason: '不下載本機或內網位址' };
        if (hostIn(host, YOUTUBE_HOSTS)) return { ok: false, site: 'youtube', reason: 'YouTube 請用 youtube_download（它有範圍驗證）' };
        if (hostIn(host, FACEBOOK_HOSTS)) return { ok: true, site: 'facebook', url: u.href, cookieDomain: 'facebook.com', cookieUrl: 'https://www.facebook.com/' };
        return { ok: true, site: 'generic', url: u.href, cookieDomain: registrableDomain(host), cookieUrl: u.origin + '/' };
    }

    // 從一段文字抓出所有 http(s) 網址（去掉句尾標點）
    function extractUrls(text) {
        const s = String(text || '');
        const out = [];
        const seen = new Set();
        const re = /https?:\/\/[^\s<>"'`，。、；：！？（）【】「」『』]+/gi;
        let m;
        while ((m = re.exec(s))) {
            const t = m[0].replace(/[)\]}>。，、；;,.!?！？）】」』]+$/u, '');
            if (t && !seen.has(t)) { seen.add(t); out.push(t); }
        }
        return out;
    }

    // cookies：主行程回傳的陣列 {name,value,domain,path,secure,expirationDate}
    // 只留目標網域（含子網域）、略過過期與欄位不合法的；輸出 Netscape cookie 檔文字。不回傳或記錄值以外的內容。
    function cookiesToNetscape(cookies, domain, nowSec) {
        const now = nowSec != null ? nowSec : Math.floor(Date.now() / 1000);
        const d = String(domain || '').toLowerCase().replace(/^\./, '');
        const lines = ['# Netscape HTTP Cookie File'];
        let kept = 0, skipped = 0;
        for (const c of Array.isArray(cookies) ? cookies : []) {
            if (!c || typeof c !== 'object') { skipped++; continue; }
            const name = String(c.name || '');
            const value = c.value == null ? '' : String(c.value);
            const rawDom = String(c.domain || '').toLowerCase();
            const dom = rawDom.replace(/^\./, '');
            const includeSub = rawDom.charAt(0) === '.'; // 有前導點＝網域 cookie（含子網域）；沒有＝只給該主機（host-only）
            const path = String(c.path || '/');
            if (!name || /[\s]/.test(name) || /[\t\r\n]/.test(value) || /[\t\r\n\s]/.test(path)) { skipped++; continue; }
            if (!d || !(dom === d || dom.endsWith('.' + d))) { skipped++; continue; }
            const exp = c.expirationDate ? Math.floor(Number(c.expirationDate)) : 0;
            if (exp && exp < now) { skipped++; continue; }
            // httpOnly 的 cookie 在 Netscape 格式用 "#HttpOnly_" 前綴標示網域欄（yt-dlp 讀得懂）
            const domCol = (c.httpOnly ? '#HttpOnly_' : '') + (includeSub ? '.' + dom : dom);
            lines.push([domCol, includeSub ? 'TRUE' : 'FALSE', path, c.secure ? 'TRUE' : 'FALSE', String(exp || 0), name, value].join('\t'));
            kept++;
        }
        return { text: lines.join('\n') + '\n', kept, skipped };
    }

    function pyStr(s) { return JSON.stringify(String(s)); }

    // 產生給 Pyodide 執行的 yt-dlp 腳本（最後一行是結果，runPythonAsync 會回傳它）
    function buildYtDlpScript(o) {
        const cookieLine = o && o.cookieFile ? 'opts["cookiefile"] = ' + pyStr(o.cookieFile) : '';
        return [
            'import yt_dlp, json as _fa_j',
            '_fa_lines = []',
            'class _FaLog:',
            '    def debug(self, m):',
            '        pass',
            '    def warning(self, m):',
            '        _fa_lines.append("WARNING: " + str(m)[:300])',
            '    def error(self, m):',
            '        _fa_lines.append("ERROR: " + str(m)[:300])',
            'opts = {"quiet": True, "no_warnings": False, "skip_download": True, "noplaylist": True, "format": ' + pyStr(FORMAT) + ', "logger": _FaLog()}',
            cookieLine,
            '_fa_out = None',
            'try:',
            '    with yt_dlp.YoutubeDL(opts) as ydl:',
            '        import builtins as _fa_bi2; _fa_bi2._fa_yt_jar = ydl.cookiejar',
            '        info = ydl.extract_info(' + pyStr(o && o.url) + ', download=False)',
            '        reqs = info.get("requested_formats")',
            '        fmts = reqs if reqs else [info]',
            '        parts = []',
            '        for f in fmts:',
            '            if reqs:',
            '                kind = "video" if (f.get("vcodec") or "none") != "none" else "audio"',
            '            else:',
            '                kind = "video+audio"',
            '            base = f.get("fragment_base_url") or ""',
            '            frags = [x.get("url") or (base + (x.get("path") or "")) for x in (f.get("fragments") or [])]',
            '            parts.append({"url": f.get("url") or (frags[0] if frags else None), "ext": f.get("ext") or "mp4", "kind": kind, "headers": f.get("http_headers") or {}, "protocol": f.get("protocol") or "", "fragments": frags})',
            '        _fa_out = _fa_j.dumps({"ok": True, "title": info.get("title"), "parts": parts, "debug_log": _fa_lines[-40:]})',
            'except Exception as e:',
            '    _fa_out = _fa_j.dumps({"ok": False, "error": str(e)[:2000], "debug_log": _fa_lines[-40:]})',
            '_fa_out',
            '',
        ].join('\n');
    }

    // yt-dlp 錯誤字串 → { kind, retryable, hint }
    function classifyFailure(err) {
        const e = String(err || '');
        if (/login required|requires? (?:authentication|login|an account)|sign in to|cookies?\b.{0,40}(?:needed|required)|need to log ?in/i.test(e)) {
            return { kind: 'login', retryable: false, hint: '這支內容需要登入才看得到。請先在桌面版的 app 視窗登入該網站，然後在同意提示按「是」再試；沒有登入無法下載，重試不會改變。' };
        }
        if (/Unsupported URL/i.test(e)) {
            return { kind: 'unsupported', retryable: false, hint: 'yt-dlp 不認得這種網址格式，請改給影片本身的網址（例如 facebook.com/…/videos/… 或 …/reel/…）。' };
        }
        if (/video (?:has been )?removed|video unavailable|this video is (?:not available|unavailable|private)|content isn'?t available|no longer available|private video/i.test(e)) {
            return { kind: 'unavailable', retryable: false, hint: '影片本身不可用（已刪除、私人或地區限制），重試不會改變。' };
        }
        if (/HTTP Error 5\d\d|HTTP Error 429|timed out|timeout|Connection (?:reset|aborted|refused)|Incomplete data|needs? to be reloaded|Unable to download webpage|連線失敗|too many requests|rate.?limit/i.test(e)) {
            return { kind: 'transient', retryable: true, hint: '' };
        }
        return { kind: 'other', retryable: false, hint: '' };
    }

    // 執行結果字串（buildYtDlpScript 的輸出）→ { ok, title, parts, error, kind, retryable, hint, debugLog }
    function parseYtDlpOutput(text) {
        let o = null;
        try { o = JSON.parse(String(text || '')); } catch (_) { o = null; }
        if (!o || typeof o !== 'object') {
            return { ok: false, error: '解析結果不是 JSON：' + String(text || '').replace(/\s+/g, ' ').slice(0, 160), kind: 'other', retryable: false, hint: '', debugLog: [] };
        }
        if (o.ok) {
            const parts = (Array.isArray(o.parts) ? o.parts : []).filter((p) => p && p.url);
            if (!parts.length) return { ok: false, error: 'yt-dlp 沒有解析出可下載的媒體網址', kind: 'other', retryable: false, hint: '', debugLog: [] };
            return {
                ok: true,
                title: o.title ? String(o.title) : '',
                parts: parts.map((p) => ({ url: String(p.url), ext: String(p.ext || 'mp4'), kind: String(p.kind || 'video+audio'), headers: p.headers && typeof p.headers === 'object' ? p.headers : {}, protocol: String(p.protocol || ''), fragments: Array.isArray(p.fragments) ? p.fragments.filter(Boolean).map(String) : [] })),
                debugLog: Array.isArray(o.debug_log) ? o.debug_log : [],
            };
        }
        const msg = String(o.error || '未知錯誤');
        const cls = classifyFailure(msg);
        return { ok: false, error: msg.slice(0, 400), kind: cls.kind, retryable: cls.retryable, hint: cls.hint, debugLog: Array.isArray(o.debug_log) ? o.debug_log : [] };
    }

    function safeName(title, fallback) {
        const t = String(title || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120);
        return t || fallback;
    }

    // ---------- 分段串流（HLS／DASH） ----------
    // m3u8 屬性列："A=1,B=\"x,y\"" → { A: '1', B: 'x,y' }
    function parseAttrs(s) {
        const out = {};
        const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
        let m;
        while ((m = re.exec(String(s || '')))) out[m[1]] = m[2].replace(/^"|"$/g, '');
        return out;
    }

    function parseByteRange(spec, nextOffset) {
        const m = String(spec || '').match(/^(\d+)(?:@(\d+))?$/);
        if (!m) return null;
        const len = +m[1], start = m[2] != null ? +m[2] : nextOffset;
        return { start, end: start + len - 1 };
    }

    // → { variants: [{url, bandwidth}] }（主清單）或 { segments: [{url, range, key}] }（媒體清單，含初始化分段）
    // 不支援的情況直接丟錯：直播（沒有結束標記）、SAMPLE-AES 或 DRM 金鑰。
    function parseM3u8(text, baseUrl) {
        const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines[0] !== '#EXTM3U') throw new Error('不是 m3u8 播放清單');
        const abs = (u) => new URL(u, baseUrl).href;
        const variants = [];
        const segments = [];
        let key = null, seq = 0, streamInf = null, inSegment = false, range = null, ended = false;
        const nextOffset = new Map();
        const takeRange = (spec, url) => {
            const r = parseByteRange(spec, nextOffset.get(url) || 0);
            if (r) nextOffset.set(url, r.end + 1);
            return r;
        };
        for (const line of lines) {
            const tag = line.slice(0, line.indexOf(':') + 1);
            const val = line.slice(tag.length);
            if (tag === '#EXT-X-STREAM-INF:') streamInf = parseAttrs(val);
            else if (tag === '#EXT-X-MEDIA-SEQUENCE:') seq = parseInt(val, 10) || 0;
            else if (tag === '#EXT-X-KEY:') {
                const a = parseAttrs(val);
                if (a.METHOD === 'NONE') key = null;
                else if (a.METHOD === 'AES-128' && (!a.KEYFORMAT || a.KEYFORMAT === 'identity') && a.URI) key = { url: abs(a.URI), iv: a.IV || '' };
                else throw new Error('這支影片有 DRM 保護（' + (a.METHOD || '未知方式') + '），無法下載');
            } else if (tag === '#EXT-X-MAP:') {
                const a = parseAttrs(val);
                if (!a.URI) continue;
                const url = abs(a.URI);
                segments.push({ url, range: a.BYTERANGE ? takeRange(a.BYTERANGE, url) : null, key: null, seq: 0 });
            } else if (tag === '#EXT-X-BYTERANGE:') range = val;
            else if (tag === '#EXTINF:') inSegment = true;
            else if (line === '#EXT-X-ENDLIST') ended = true;
            else if (line[0] !== '#') {
                const url = abs(line);
                if (streamInf) { variants.push({ url, bandwidth: +streamInf.BANDWIDTH || 0 }); streamInf = null; }
                else if (inSegment) {
                    segments.push({ url, range: range ? takeRange(range, url) : null, key, seq });
                    seq++; inSegment = false; range = null;
                }
            }
        }
        if (variants.length) return { variants };
        if (!segments.length) throw new Error('播放清單裡沒有任何分段');
        if (!ended) throw new Error('這是直播串流（清單還沒結束），只能下載已經結束的影片');
        return { segments };
    }

    // HLS AES-128：CBC；沒給 IV 時用分段序號
    async function decryptAes128(bytes, keyBytes, ivHex, seq) {
        const subtle = globalThis.crypto && globalThis.crypto.subtle;
        if (!subtle) throw new Error('這個環境沒有 WebCrypto，無法解開加密分段');
        const iv = new Uint8Array(16);
        const hex = String(ivHex || '').replace(/^0x/i, '');
        if (hex) { const h = hex.padStart(32, '0'); for (let i = 0; i < 16; i++) iv[i] = parseInt(h.substr(i * 2, 2), 16); }
        else { let n = seq; for (let i = 15; i >= 0 && n > 0; i--) { iv[i] = n % 256; n = Math.floor(n / 256); } }
        const key = await subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
        return new Uint8Array(await subtle.decrypt({ name: 'AES-CBC', iv }, key, bytes));
    }

    // 看檔頭決定實際容器（yt-dlp 對 HLS 常回 mp4，內容其實是 MPEG-TS）
    function sniffExt(bytes, ext) {
        if (!bytes || bytes.length < 12) return ext;
        if (bytes[0] === 0x47 && (bytes.length <= 188 || bytes[188] === 0x47)) return 'ts';
        if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm';
        const box = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
        if (box === 'ftyp' || box === 'styp') return ext === 'm4a' ? 'm4a' : 'mp4';
        if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return 'aac';
        return ext;
    }

    function concatBytes(list) {
        const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
        let at = 0;
        for (const b of list) { out.set(b, at); at += b.length; }
        return out;
    }

    const isSegmented = (p) => !!(p && ((p.fragments && p.fragments.length) || /m3u8/i.test(p.protocol || '') || /\.m3u8(\?|$)/i.test(p.url || '')));

    // 清單裡的網址也要擋內網；失敗的分段自己重試
    async function fetchChecked(url, headers, deps, label) {
        let why = '';
        for (let attempt = 1; attempt <= SEGMENT_ATTEMPTS; attempt++) {
            let u;
            try { u = new URL(url); } catch (_) { throw new Error(label + '網址不合法'); }
            if (!/^https?:$/.test(u.protocol) || isPrivateHost(u.hostname)) throw new Error(label + '指向本機、內網或非 http 位址，拒絕下載');
            try {
                const r = await deps.fetchBytes(url, headers);
                if (r && r.ok && r.bytes && r.bytes.length) return r;
                why = 'HTTP ' + (r ? r.status : '?') + (r && r.error ? '；' + r.error : '') + (r && r.ok ? '；內容是空的' : '');
            } catch (err) { why = String((err && err.message) || err); }
            if (attempt < SEGMENT_ATTEMPTS && deps.sleep) await deps.sleep(BACKOFF[attempt - 1]);
        }
        throw new Error('下載' + label + '失敗（已試' + SEGMENT_ATTEMPTS + '次）：' + why);
    }

    // 一個串流（影片、音訊或影音合一）→ 接好的位元組
    async function fetchSegmented(part, deps, say) {
        let segments;
        if (part.fragments && part.fragments.length) {
            segments = part.fragments.map((url) => ({ url, range: null, key: null, seq: 0 }));
        } else {
            let url = part.url;
            let list = null;
            for (let depth = 0; depth < 3; depth++) {
                const r = await fetchChecked(url, part.headers, deps, '播放清單');
                list = parseM3u8(new TextDecoder().decode(r.bytes), url);
                if (!list.variants) break;
                url = list.variants.slice().sort((a, b) => b.bandwidth - a.bandwidth)[0].url;
            }
            if (!list || !list.segments) throw new Error('播放清單層數太多');
            segments = list.segments;
        }
        const out = new Array(segments.length);
        const keys = new Map();
        let next = 0, done = 0, total = 0, failed = false;
        async function worker() {
            while (!failed && next < segments.length) {
                const i = next++;
                const seg = segments[i];
                try {
                    const headers = seg.range ? Object.assign({}, part.headers, { Range: 'bytes=' + seg.range.start + '-' + seg.range.end }) : part.headers;
                    const r = await fetchChecked(seg.url, headers, deps, '第 ' + (i + 1) + '/' + segments.length + ' 段');
                    let bytes = r.bytes;
                    // 伺服器忽略 Range、回整個檔案時自己切
                    if (seg.range && r.status === 200 && bytes.length > seg.range.end - seg.range.start + 1) bytes = bytes.slice(seg.range.start, seg.range.end + 1);
                    if (seg.key) {
                        if (!keys.has(seg.key.url)) keys.set(seg.key.url, fetchChecked(seg.key.url, part.headers, deps, '解密金鑰'));
                        bytes = await decryptAes128(bytes, (await keys.get(seg.key.url)).bytes, seg.key.iv, seg.seq);
                    }
                    out[i] = bytes;
                    done++; total += bytes.length;
                    if (say) say('分段 ' + done + '/' + segments.length + '（' + (total / 1048576).toFixed(1) + ' MB）');
                } catch (err) { failed = true; throw err; }
            }
        }
        await Promise.all(Array.from({ length: Math.min(SEGMENT_PARALLEL, segments.length) }, worker));
        const bytes = concatBytes(out);
        return { bytes, ext: sniffExt(bytes, part.ext) };
    }

    function mimeFor(kind, ext) {
        if (ext === 'ts') return 'video/mp2t';
        if (ext === 'aac') return 'audio/aac';
        if (ext === 'mp4') return 'video/mp4';
        if (ext === 'webm') return kind === 'audio' ? 'audio/webm' : 'video/webm';
        if (ext === 'm4a') return 'audio/mp4';
        return 'application/octet-stream';
    }

    function failureText(parsed, attempt, cookieNote) {
        const hint = parsed.hint ? '\n' + parsed.hint : '';
        return 'yt-dlp 解析失敗：' + parsed.error + hint + '（已試' + attempt + '/' + MAX_ATTEMPTS + '次' + cookieNote + '）';
    }

    // 批次下載。
    // o = { urls: [網址], cookiesMode: 'auto'|'none', deps: {...} }
    // deps（全部注入）：
    //   runYtDlp(script) → Promise<string>                 執行腳本回傳結果字串
    //   writeFile(name, text) → Promise<path>               寫進 Pyodide 記憶體檔案系統，回傳路徑
    //   removeFile(path) → Promise                          用完刪除
    //   fetchBytes(url, headers) → Promise<{ok,status,bytes,error?}>
    //   saveFile(bytes, filename, mime) → Promise<{id, filename}>
    //   remux(videoBytes, audioBytes) → Promise<{ext, bytes}>   可省（省了就分開交付）
    //   getConsent(domain) → 'yes'|'no'|null                 同意記錄
    //   setConsent(domain, value)
    //   askConsent(domain) → Promise<boolean>               第一次詢問
    //   getCookies(domain, cookieUrl) → Promise<Array>      只取這一個網站（擴充功能端以網址查詢）
    //   runBatch(opts) → Promise<{ok:[{key,label,result}], failed:[{key,label,error}], skipped:[{key,label,reason}]}>
    //   sleep(ms) → Promise
    async function runFetch(o) {
        const deps = (o && o.deps) || {};
        const urls = Array.from(new Set((o && o.urls) || []));
        const cookiesMode = o && o.cookiesMode === 'none' ? 'none' : 'auto';
        const cookieCache = new Map(); // domain → { path, kept, reason } | null
        const itemResults = {};        // key → 成功結果
        const itemErrors = {};         // key → 錯誤文字
        if (!urls.length) return { ok: false, error: '沒有可下載的網址', results: [], failed: [], skipped: [] };

        async function cookieFor(domain, cookieUrl) {
            if (cookieCache.has(domain)) return cookieCache.get(domain);
            let info = null;
            if (cookiesMode !== 'none') {
                let v = deps.getConsent ? deps.getConsent(domain) : null;
                if (v !== 'yes' && v !== 'no') {
                    const yes = await deps.askConsent(domain);
                    v = yes ? 'yes' : 'no';
                    if (deps.setConsent) deps.setConsent(domain, v);
                }
                if (v === 'yes') {
                    try {
                        const cookies = await deps.getCookies(domain, cookieUrl);
                        const nb = cookiesToNetscape(cookies, domain);
                        if (nb.kept > 0) {
                            const name = 'fa-vf-cookies-' + Math.random().toString(36).slice(2) + '.txt';
                            const path = await deps.writeFile(name, nb.text);
                            info = { path, kept: nb.kept, reason: '' };
                        } else {
                            info = { path: null, kept: 0, reason: '沒有可用的 ' + domain + ' 登入 cookie（可能還沒在桌面版登入）' };
                        }
                    } catch (err) {
                        info = { path: null, kept: 0, reason: '取得 cookie 失敗：' + String((err && err.message) || err) };
                    }
                } else {
                    info = { path: null, kept: 0, reason: '使用者未同意使用登入狀態' };
                }
            }
            cookieCache.set(domain, info);
            return info;
        }

        async function downloadOne(url, ctx) {
            const say = (t) => { try { if (ctx && typeof ctx.setStage === 'function') ctx.setStage(t); } catch (_) { /* 只是進度文字 */ } };
            const cls = classifyUrl(url);
            if (!cls.ok) throw new Error(cls.reason);
            const cookieInfo = cls.cookieDomain ? await cookieFor(cls.cookieDomain, cls.cookieUrl) : null;
            const cookieFile = cookieInfo && cookieInfo.path ? cookieInfo.path : null;
            const cookieNote = cookieInfo
                ? (cookieInfo.path ? '，已帶 ' + cookieInfo.kept + ' 筆 cookie' : '，' + cookieInfo.reason)
                : '';
            let parsed = null;
            let attempt = 0;
            for (attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                say('yt-dlp 解析中（第 ' + attempt + '/' + MAX_ATTEMPTS + ' 次）…');
                let out;
                try { out = await deps.runYtDlp(buildYtDlpScript({ url: cls.url, cookieFile })); }
                catch (err) { out = JSON.stringify({ ok: false, error: 'yt-dlp 執行失敗：' + String((err && err.message) || err) }); }
                parsed = parseYtDlpOutput(out);
                if (parsed.ok) break;
                if (!parsed.retryable || attempt >= MAX_ATTEMPTS) break;
                await deps.sleep(BACKOFF[Math.min(attempt - 1, BACKOFF.length - 1)]);
            }
            // 2026-12-18：臉書帶登入 cookie 時，頁面改成登入後的版面，yt-dlp 回「No video found」；
            // 不帶 cookie 的公開頁面（命令列實測可抓）反而解得出來。所以帶了 cookie 卻找不到影片時，自動改用不帶 cookie 再解析一次。
            let cookieNoteFinal = cookieNote;
            if (!parsed.ok && cookieFile && /no video found|unable to extract|no video formats/i.test(String(parsed.error || ''))) {
                say('帶 cookie 找不到影片，改用不帶 cookie 再解析一次…');
                let out2;
                try { out2 = await deps.runYtDlp(buildYtDlpScript({ url: cls.url, cookieFile: null })); }
                catch (err) { out2 = JSON.stringify({ ok: false, error: 'yt-dlp 執行失敗：' + String((err && err.message) || err) }); }
                const parsed2 = parseYtDlpOutput(out2);
                if (parsed2.ok) { parsed = parsed2; }
                else { cookieNoteFinal = cookieNote + '；不帶 cookie 再試一次也失敗：' + String(parsed2.error || '').slice(0, 200); }
            }
            if (!parsed.ok) throw new Error(failureText(parsed, attempt, cookieNoteFinal));

            const media = [];
            for (let pi = 0; pi < parsed.parts.length; pi++) {
                const p = parsed.parts[pi];
                say('下載媒體檔 ' + (pi + 1) + '/' + parsed.parts.length + '（' + p.kind + '）…');
                if (isSegmented(p)) {
                    const seg = await fetchSegmented(p, deps, (t) => say('下載' + p.kind + '：' + t));
                    media.push({ kind: p.kind, ext: seg.ext, bytes: seg.bytes });
                    continue;
                }
                const r = await deps.fetchBytes(p.url, p.headers);
                if (!r || !r.ok) throw new Error('下載媒體檔失敗（' + p.kind + '）：HTTP ' + (r ? r.status : '?') + (r && r.error ? '；' + r.error : ''));
                if (!r.bytes || !r.bytes.length) throw new Error('下載到的媒體檔是空的（' + p.kind + '）');
                media.push({ kind: p.kind, ext: p.ext, bytes: r.bytes });
            }
            let deliver = media;
            let note = '';
            // 單一 MPEG-TS（影音合一）：試著換封裝成 mp4，換不了就照原樣交付
            if (media.length === 1 && media[0].ext === 'ts' && media[0].kind === 'video+audio' && deps.remux) {
                say('轉成 mp4 中（不重新編碼）…');
                try {
                    const m = await deps.remux(media[0].bytes, media[0].bytes);
                    deliver = [{ kind: 'video+audio', ext: m.ext, bytes: m.bytes }];
                } catch (err) {
                    note = '（保留 .ts 原始格式：' + String((err && err.message) || err) + '）';
                }
            }
            if (media.length === 2) {
                const v = media.find((f) => f.kind === 'video');
                const a = media.find((f) => f.kind === 'audio');
                if (v && a && deps.remux) {
                    try {
                        const m = await deps.remux(v.bytes, a.bytes);
                        deliver = [{ kind: 'video+audio', ext: m.ext, bytes: m.bytes }];
                    } catch (err) {
                        note = '（合併失敗，改為分開交付：' + String((err && err.message) || err) + '）';
                    }
                } else {
                    note = '（影片與音訊是分開的兩個檔案，尚未合併）';
                }
            }
            say('存檔中…');
            const base = safeName(parsed.title, 'video-' + Date.now());
            const saved = [];
            for (const f of deliver) {
                const filename = deliver.length > 1 ? base + '.' + f.kind + '.' + f.ext : base + '.' + f.ext;
                const s = await deps.saveFile(f.bytes, filename, mimeFor(f.kind, f.ext));
                saved.push({ kind: f.kind, id: s && s.id, filename: (s && s.filename) || filename, size: f.bytes.length });
            }
            const primary = saved.find((s) => s.kind === 'video+audio' || s.kind === 'video') || saved[0];
            return {
                url: cls.url,
                site: cls.site,
                title: parsed.title,
                file_id: primary.id,
                filename: saved.map((s) => s.filename).join('、'),
                size_bytes: saved.reduce((n, s) => n + s.size, 0),
                cookies_used: !!cookieFile,
                note,
                scope_check: 'none', // 臉書與一般網址沒有 YouTube 那種範圍驗證，見 REPORT.video-fetch.md 第 3 節
            };
        }

        try {
            const batch = await deps.runBatch({
                id: 'video-fetch-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
                source: '影片下載',
                title: '影片下載（' + urls.length + ' 項）',
                items: urls.map((u, i) => ({ key: 'i' + i, label: u })),
                skip: (item) => { const c = classifyUrl(item.label); return c.ok ? null : c.reason; },
                run: async (item, ctx) => {
                    try {
                        const r = await downloadOne(item.label, ctx);
                        itemResults[item.key] = r;
                        return r;
                    } catch (err) {
                        itemErrors[item.key] = String((err && err.message) || err);
                        throw err;
                    }
                },
                describe: (r) => (r && r.filename ? r.filename : ''),
            });
            const results = (batch.ok || []).map((x) => itemResults[x.key]).filter(Boolean);
            const failed = (batch.failed || []).map((x) => ({ url: x.label, error: itemErrors[x.key] || x.error || '未知錯誤' }));
            const skipped = (batch.skipped || []).map((x) => ({ url: x.label, reason: x.reason }));
            const cookieUsed = results.some((r) => r.cookies_used);
            const verificationSkipped = results.length > 0;
            return {
                ok: results.length > 0,
                results,
                failed,
                skipped,
                cookies_used: cookieUsed,
                verification_skipped: verificationSkipped,
                note: verificationSkipped
                    ? '臉書與一般網址沒有 YouTube 那種範圍驗證（只能靠使用者同意與自行負責）；HLS／DASH 分段影片會抓完分段接起來（不支援直播與 DRM）；影音分軌合併不了時會分開交付。'
                    : '',
            };
        } finally {
            // 用完刪除 cookie 檔，清空記錄；刪除失敗不影響結果，但不記錄 cookie 內容
            for (const info of cookieCache.values()) {
                if (info && info.path && deps.removeFile) {
                    try { await deps.removeFile(info.path); } catch (_) { /* 已經不存在就算了 */ }
                }
            }
            cookieCache.clear();
        }
    }

    // 沒有通知卡片時的批次：逐項執行，回傳跟 FaNotifyBatch.run 同形狀的結果
    async function plainBatch(opts, isStopped) {
        const summary = { ok: [], failed: [], skipped: [], cancelled: false, id: opts.id };
        for (const it of opts.items || []) {
            if (isStopped && isStopped()) { summary.cancelled = true; break; }
            const reason = typeof opts.skip === 'function' ? opts.skip(it) : null;
            if (reason) { summary.skipped.push({ key: it.key, label: it.label, reason }); continue; }
            try { summary.ok.push({ key: it.key, label: it.label, result: await opts.run(it, { setStage: () => {} }) }); }
            catch (err) { summary.failed.push({ key: it.key, label: it.label, error: String((err && err.message) || err) }); }
        }
        return summary;
    }

    // 用對話裡的進度卡片跑批次：逐項執行，回傳跟 FaNotifyBatch.run 同形狀的結果。prog 可以傳進來（測試用），預設向 fa 要一張。
    async function cardBatch(fa, opts, progIn) {
        const items = opts.items || [];
        const prog = progIn || fa._createProgressWidget('⬇️ ' + (opts.title || '影片下載'));
        const summary = { ok: [], failed: [], skipped: [], cancelled: false, id: opts.id };
        const total = items.length;
        const pctOf = (done, frac) => total ? Math.min(99, Math.round(((done + (frac || 0)) / total) * 100)) : 0;
        prog.update({ pct: 0, status: '準備下載 ' + total + ' 項…', force: true });
        let done = 0;
        for (const it of items) {
            if (fa.stopRequested) { summary.cancelled = true; prog.log('已停止'); break; }
            const tag = '（' + (done + 1) + '/' + total + '）';
            const reason = typeof opts.skip === 'function' ? opts.skip(it) : null;
            if (reason) { summary.skipped.push({ key: it.key, label: it.label, reason }); prog.log('⏭ ' + it.label + '：' + reason); done++; continue; }
            prog.log('開始 ' + it.label);
            try {
                const r = await opts.run(it, { setStage: (t) => { prog.update({ pct: pctOf(done, 0.1), status: tag + ' ' + t }); prog.log(t); } });
                summary.ok.push({ key: it.key, label: it.label, result: r });
                prog.log('✅ ' + ((typeof opts.describe === 'function' && opts.describe(r)) || it.label));
            } catch (err) {
                const msg = String((err && err.message) || err);
                summary.failed.push({ key: it.key, label: it.label, error: msg });
                prog.log('❌ ' + it.label + '：' + msg);
            }
            done++;
            prog.update({ pct: pctOf(done, 0), status: '已處理 ' + done + '/' + total });
        }
        const line = '成功 ' + summary.ok.length + '、失敗 ' + summary.failed.length + '、略過 ' + summary.skipped.length + (summary.cancelled ? '（已停止）' : '');
        if (!summary.ok.length && (summary.failed.length || summary.cancelled)) prog.fail(line); else prog.finish(line);
        return summary;
    }

    // 桌面版的實際依賴（只在瀏覽器端呼叫；node 測試不會進到這裡）。fa 是 FloatingAssistant 的實例。
    // 同意記錄放 localStorage（只記 yes／no，不記 cookie）；cookie 經 desktopAPI.cookies.forDomain 取得（主行程白名單）。
    function makeHostDeps(fa) {
        const CONSENT_KEY = 'fa_video_fetch_consent_v1';
        const readConsent = () => { try { return JSON.parse(localStorage.getItem(CONSENT_KEY) || '{}') || {}; } catch (_) { return {}; } };
        return {
            runYtDlp: async (script) => {
                await fa._ensureYtDlpLoaded();
                const limit = YTDLP_TIMEOUT_MS;
                let timer = null;
                const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('yt-dlp 解析逾時（超過 ' + Math.round(limit / 1000) + ' 秒沒有結果；可能是網路卡住或頁面無回應，請稍後再試）')), limit); });
                try {
                    return String(await Promise.race([fa._pyodideInstance.runPythonAsync(script), timeout]));
                } finally { clearTimeout(timer); }
            },
            writeFile: async (name, text) => {
                await fa._ensureYtDlpLoaded();
                const p = '/tmp/' + name;
                fa._pyodideInstance.FS.writeFile(p, text);
                return p;
            },
            removeFile: async (p) => { try { fa._pyodideInstance.FS.unlink(p); } catch (_) { /* 已經不在就算了 */ } },
            // yt-dlp 給的 headers（例如 User-Agent、Referer）原樣帶上
            fetchBytes: async (url, headers) => {
                const { resp, bytes } = await fa._downloadBinaryWithProgress(url, { timeoutMs: 300000, headers: headers && Object.keys(headers).length ? headers : undefined });
                return { ok: !!resp.ok, status: resp.status, bytes };
            },
            saveFile: async (bytes, filename, mime) => {
                const d = await fa.generateAndDeliverFile(new Blob([bytes], { type: mime }), filename, mime);
                return { id: d.id, filename: d.filename };
            },
            remux: (v, a) => fa._remuxVideoAudio(v, a, () => {}),
            getConsent: (d) => { const v = readConsent()[d]; return v === 'yes' || v === 'no' ? v : null; },
            setConsent: (d, v) => { const c = readConsent(); c[d] = v; localStorage.setItem(CONSENT_KEY, JSON.stringify(c)); },
            askConsent: async (d) => {
                const r = await fa.requestUserForm({
                    title: '允許使用桌面版的 ' + d + ' 登入狀態下載嗎？',
                    description: '只在這次下載時把 ' + d + ' 的 cookie 放進 yt-dlp 的記憶體，只給 ' + d + ' 網域，用完即刪；不寫日誌、不傳給 AI、不外送。之後下載時可以指定 cookies 為 none 關閉。',
                });
                return !!(r && r.confirmed);
            },
            // 只經由瀏覽器控制擴充功能取（chrome.cookies.getAll({url})，含 httpOnly）；擴充功能只回傳這一個網站的 cookie
            getCookies: async (d, cookieUrl) => {
                const dapi = typeof window !== 'undefined' ? window.desktopAPI : null;
                if (!dapi || !dapi.browserControl || typeof dapi.browserControl.call !== 'function') throw new Error('桌面版沒有瀏覽器控制介面，取不到 ' + d + ' 的 cookie');
                const r = await dapi.browserControl.call('cookies_getall', { url: cookieUrl }, 30000);
                if (r && r.ok && Array.isArray(r.cookies)) return r.cookies;
                const why = String((r && (r.note || r.error)) || '擴充功能沒有回應');
                // 1.3.0 以前的擴充功能不認得 cookies_getall，給具體的升級提示
                if (/未知的指令/.test(why)) throw new Error('瀏覽器控制擴充功能版本太舊（沒有 cookies_getall），請到 chrome://extensions 重新載入 web/browser-control-extension 1.4.0 以上版本');
                throw new Error('取不到 ' + d + ' 的 cookie（瀏覽器控制：' + why + '）');
            },
            // 通知中心沒掛上（網頁版或掛載失敗）時不能整個失敗：先試著掛一次，還是沒有就逐項下載、不畫進度卡片
            // 2026-12-18：下載要像逐字稿一樣，在對話裡畫一張進度卡片（解析、第幾個檔、分段、轉檔、存檔都看得到，附逐步紀錄），不是只躲在通知中心。
            // 有進度卡片的功能就用卡片；沒有才退回通知中心，再沒有就逐項下載。
            runBatch: async (opts) => {
                if (typeof fa._createProgressWidget === 'function') return cardBatch(fa, opts);
                try { if (!fa.notify && typeof window.FaNotifyMount === 'function') window.FaNotifyMount(fa); } catch (_) { /* 掛不上就走沒有卡片的路徑 */ }
                const NB = (typeof window !== 'undefined' && window.FaNotifyBatch) || (typeof FaNotifyBatch !== 'undefined' ? FaNotifyBatch : null);
                if (NB && fa.notify) return NB.run(Object.assign({ notify: fa.notify, concurrency: 1, isStopped: () => !!fa.stopRequested }, opts));
                return plainBatch(opts, () => !!fa.stopRequested);
            },
            sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        };
    }

    // yt-dlp 橋接回傳給 Python 的網址：代理包過的網址（含 /proxy/）不能回傳，否則 yt-dlp 會當成轉址一直重打。
    // 真的轉址（瀏覽器已經跟到別的網址）則用真正的最終網址。
    function bridgeResponseUrl(requested, respUrl) {
        const r = String(respUrl || '');
        if (!r || r.indexOf('/proxy/') >= 0) return String(requested || '');
        try { new URL(r); return r; } catch (_) { return String(requested || ''); }
    }

    // 給對話與斜線指令顯示的摘要（不含 cookie 內容）
    function summarizeResult(r) {
        if (!r) return '影片下載沒有回傳結果';
        const lines = [];
        for (const x of r.results || []) lines.push('✅ ' + (x.filename || x.url) + '（' + Math.round((x.size_bytes || 0) / 1024) + ' KB' + (x.cookies_used ? '，已用登入狀態' : '') + '）' + (x.note ? ' ' + x.note : ''));
        for (const x of r.failed || []) lines.push('❌ ' + x.url + '\n   ' + x.error);
        for (const x of r.skipped || []) lines.push('⏭ ' + x.url + '：' + x.reason);
        if (r.note) lines.push(r.note);
        return lines.join('\n') || '沒有可下載的內容';
    }

    return {
        MAX_ATTEMPTS, BACKOFF, FORMAT, FACEBOOK_HOSTS, registrableDomain,
        isPrivateHost, classifyUrl, extractUrls, cookiesToNetscape, buildYtDlpScript,
        classifyFailure, parseYtDlpOutput, parseM3u8, sniffExt, isSegmented, fetchSegmented, plainBatch, cardBatch, safeName, mimeFor, runFetch, makeHostDeps, summarizeResult, bridgeResponseUrl,
    };
});
