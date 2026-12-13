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
    // 沒有 ffmpeg 合併：優先單一 http 影音合一檔，其次 http 影片＋音訊兩檔（交給呼叫端 remux 合併）
    const FORMAT = 'best[protocol^=http][ext=mp4]/best[protocol^=http]/bestvideo[protocol^=http]+bestaudio[protocol^=http]';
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
            '            parts.append({"url": f.get("url"), "ext": f.get("ext") or "mp4", "kind": kind, "headers": f.get("http_headers") or {}})',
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
            return { kind: 'login', retryable: false, hint: '這支內容需要登入才看得到。請先在桌面版的 app 視窗登入 facebook.com，然後在同意提示按「是」再試；沒有登入無法下載，重試不會改變。' };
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
                parts: parts.map((p) => ({ url: String(p.url), ext: String(p.ext || 'mp4'), kind: String(p.kind || 'video+audio'), headers: p.headers && typeof p.headers === 'object' ? p.headers : {} })),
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

    function mimeFor(kind, ext) {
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
            if (!parsed.ok) throw new Error(failureText(parsed, attempt, cookieNote));

            const media = [];
            for (let pi = 0; pi < parsed.parts.length; pi++) {
                const p = parsed.parts[pi];
                say('下載媒體檔 ' + (pi + 1) + '/' + parsed.parts.length + '（' + p.kind + '）…');
                const r = await deps.fetchBytes(p.url, p.headers);
                if (!r || !r.ok) throw new Error('下載媒體檔失敗（' + p.kind + '）：HTTP ' + (r ? r.status : '?') + (r && r.error ? '；' + r.error : ''));
                if (!r.bytes || !r.bytes.length) throw new Error('下載到的媒體檔是空的（' + p.kind + '）');
                media.push({ kind: p.kind, ext: p.ext, bytes: r.bytes });
            }
            let deliver = media;
            let note = '';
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
                    ? '臉書與一般網址沒有 YouTube 那種範圍驗證（只能靠使用者同意與自行負責）；只能下載 http 直連的媒體檔，沒有 ffmpeg 時兩檔會分開交付。'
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
            runBatch: (opts) => window.FaNotifyBatch.run(Object.assign({ notify: fa.notify, concurrency: 1, isStopped: () => !!fa.stopRequested }, opts)),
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
        classifyFailure, parseYtDlpOutput, safeName, mimeFor, runFetch, makeHostDeps, summarizeResult, bridgeResponseUrl,
    };
});
