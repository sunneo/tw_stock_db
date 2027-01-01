/* 一種語言放在另一種語言的字串裡（C 字串裡的 JSON、JS 字串裡的 JSON）時，跳脫的層數對不對。純函式 UMD，不呼叫模型。
 *   problems(text, path) → [訊息]      只報確定錯的：字串沒收尾、JSON 字串裡出現真正的換行／Tab、少一層跳脫、送出去不是合法 JSON
 *   unsure(before, after, path) → 訊息 | null      建置檔／shell 裡改了反斜線：層數對不對要實際建置才知道
 * 規則同 WebServices 的 gerrit_escape_check.rb。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaEscapeCheck = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const C = /\.(c|cc|cpp|cxx|h|hh|hpp|java|cs)$/i, SCRIPT = /\.(js|mjs|cjs|ts|py)$/i, BUILD = /(?:\.(?:bb|bbappend|bbclass|inc|conf|mk|cmake|sh|service)|(?:^|\/)(?:CMakeLists\.txt|Makefile|meson\.build))$/i;
    const FORMAT = /%(?:[-+ #0]*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|z|j|t|L)?[diouxXeEfgGcsp])/g;
    function literals(code, lang) {
        const out = [], n = code.length; let i = 0, gap = false;
        while (i < n) {
            const c = code[i], two = code.slice(i, i + 2), three = code.slice(i, i + 3); let m, j;
            if ((lang !== 'py' && two === '//') || (lang === 'py' && c === '#')) { while (i < n && code[i] !== '\n') i++; }
            else if (lang !== 'py' && two === '/*') { j = code.indexOf('*/', i + 2); i = j < 0 ? n : j + 2; }
            else if (lang === 'c' && two === 'R"' && (m = /^R"([^(\s]{0,16})\(/.exec(code.slice(i, i + 20)))) { j = code.indexOf(')' + m[1] + '"', i + m[0].length); i = j < 0 ? n : j + m[1].length + 2; gap = false; }
            else if (lang === 'c' && /^(@"|\$@"|@\$"|""")/.test(three)) { const k = code.indexOf('"', i); if (three === '"""') { j = code.indexOf('"""', i + 3); i = j < 0 ? n : j + 3; } else { j = k + 1; while (j < n && (code[j] !== '"' || code[j + 1] === '"')) j += code[j] === '"' ? 2 : 1; i = j + 1; } gap = false; }
            else if ((lang === 'py' && (three === '"""' || three === "'''")) || (lang === 'js' && c === '`')) { const q = c === '`' ? '`' : three; j = i + q.length; while (j < n && code.slice(j, j + q.length) !== q) j += code[j] === '\\' ? 2 : 1; i = Math.min(n, j + q.length); gap = false; }
            else if (lang === 'py' && /[rR]/.test(c) && /^["']/.test(code[i + 1] || '') && !/\w/.test(code[i - 1] || '')) { j = i + 2; while (j < n && code[j] !== code[i + 1] && code[j] !== '\n') j += code[j] === '\\' ? 2 : 1; i = j + 1; gap = false; }
            else if (lang === 'js' && c === '/' && /(?:^|[(,=:[!&|?{};+\-*<>~^%]|\breturn)\s*$/.test(code.slice(Math.max(0, i - 80), i)) && (m = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/.exec(code.slice(i, i + 2000)))) { i += m[0].length; gap = false; }
            else if (c === '"' || c === "'") {
                j = i + 1; while (j < n && code[j] !== c && code[j] !== '\n') j += code[j] === '\\' ? (code[j + 1] === '\r' && code[j + 2] === '\n' ? 3 : 2) : 1; const closed = j < n && code[j] === c, body = code.slice(i + 1, Math.min(j, n));
                if (c === '"' || lang !== 'c') { out.push({ body, open: !closed, joined: gap && c === '"', at: i }); gap = true; } i = j + (closed ? 1 : 0);
            } else { if (!/\s/.test(c)) gap = false; i++; }
        }
        return out;
    }
    const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
    const unescape = (s) => s.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{4}|[0-7]{1,3}|[\s\S])/g, (_, e) => { if (ESC[e]) return ESC[e]; if (e.length > 1 && /^[xu]/.test(e)) return String.fromCharCode(parseInt(e.slice(1), 16)); if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8)); return /["'\\]/.test(e) ? e : e === '\n' ? '' : '\\' + e; });
    function fault(t) { let inside = false; for (let i = 0; i < t.length; i++) { const c = t[i]; if (inside) { if (c === '\\') { if (!/["\\/bfnrtu]/.test(t[i + 1] || '')) return 'escape'; i++; } else if (c === '"') inside = false; else if (c.charCodeAt(0) < 32) return 'control'; } else if (c === '"') inside = true; } return null; }
    function problems(text, path) {
        const lang = C.test(path) ? 'c' : /\.py$/i.test(path) ? 'py' : SCRIPT.test(path) ? 'js' : null; if (!lang) return []; const code = String(text), out = [], all = literals(code, lang), line = (at) => code.slice(0, at).split('\n').length, joined = [];
        for (const l of all) { if (l.open) { if (lang === 'c') out.push('第 ' + line(l.at) + ' 行：字串沒有結束引號（換行要寫成 \\n，字串內的引號要寫成 \\"）'); } else if (l.joined && joined.length) joined[joined.length - 1].body += l.body; else joined.push({ body: l.body, at: l.at }); }
        for (const s of joined) {
            const t = unescape(s.body); if (!/^\s*[{[]/.test(t) || !/[}\]]\s*$/.test(t) || !/"\s*:/.test(t) || t.includes('{{') || t.includes('${')) continue;
            const filled = t.replace(/%%/g, '\u0001').replace(FORMAT, '0').replace(/\u0001/g, '%').replace(/\{\}/g, '0'), f = fault(filled), head = '第 ' + line(s.at) + ' 行：字串是 JSON，';
            if (f === 'control') out.push(head + '但裡面會出現真正的換行或 Tab，要寫兩個反斜線（\\\\n、\\\\t）'); else if (f === 'escape') out.push(head + '但跳脫少一層（JSON 裡的反斜線在程式字串中要寫成 \\\\\\\\）'); else { try { JSON.parse(filled); } catch (_) { out.push(head + '但照這樣送出不是合法的 JSON，請檢查引號與反斜線的跳脫層數'); } }
        }
        return out;
    }
    function unsure(before, after, path) { if (!BUILD.test(path)) return null; const n = (s) => (String(s || '').match(/\\["'\\$]/g) || []).length; return before !== null && n(before) !== n(after) ? path + '：改到了建置檔或 shell 裡的跳脫字元，層數對不對要看實際建置時的編譯指令' : null; }
    return { problems, unsure };
});
