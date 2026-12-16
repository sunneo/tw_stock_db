/* Choice harness（選擇題統一模組，R5／M5）。
 * 純函式 UMD：不碰 DOM、不呼叫模型、不讀檔。模型以 ask 回呼注入，測試可用假模型。
 *
 *   buildChoices(options, {max, maxLen}) → {choices:[{letter,text}], trace:[...], dropped:[...]}
 *       去重（去掉所有空白後不分大小寫）、截斷到 max（預設 6，上限 26）、固定字母 A、B、C…
 *   parseAnswer(raw, choices) → {ok:true, letter, index, choice} | {ok:false, reason, detail}
 *       接受單一字母（大小寫不拘、前後空白與 (B)、B. 這類包裝可容忍）或 JSON（{"letter":"B"}、{"answer":"B"}、["B"]、"B"）。
 *   filterSuggestions(suggested, choices, {blocklist, maxLen}) → {accepted:[text], dropped:[{text,reason}]}
 *       過濾模型建議的新選項：非字串、空白、過長、黑名單詞、與現有選項或彼此重複都丟掉並記理由。
 *   choose({options, ask, fallback, max, maxLen, blocklist}) → Promise<{ok, letter, choice, degraded, trace, suggested?}>
 *       ask(choices, attempt) 可回字串，或 {raw, suggested}。最多問兩次；連續兩次不合格就改用 fallback（文字），標 degraded。
 *       fallback 不在選項裡時改用第一個選項，並在 trace 記 fallback_not_in_choices。
 *
 * trace 項目形狀（每步一筆，給除錯與統計用，不含時間戳，方便比對）：
 *   {kind:'options', kept:[text], dropped:[{text,reason}]}
 *   {kind:'answer', attempt, raw, ok, letter?, reason?}
 *   {kind:'suggest', accepted:[text], dropped:[{text,reason}]}
 *   {kind:'result', letter?, degraded, reason?}
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaChoiceCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const DEFAULT_MAX = 6;
    const HARD_MAX = LETTERS.length;
    const DEFAULT_MAX_LEN = 200;
    const MAX_ATTEMPTS = 2;

    const norm = (x) => String(x).replace(/\s+/g, ' ').trim();
    // 去重用的鍵：去掉所有空白、不分大小寫（「騎 車」與「騎車」視為同一選項）。
    const keyOf = (x) => norm(x).replace(/\s+/g, '').toLowerCase();
    const clampInt = (v, d, lo, hi) => {
        const n = Math.floor(Number(v));
        if (!Number.isFinite(n)) return d;
        return Math.min(hi, Math.max(lo, n));
    };

    function dropReason(item, maxLen) {
        if (item == null || typeof item !== 'string') return 'not_string';
        const t = norm(item);
        if (!t) return 'empty';
        if (t.length > maxLen) return 'too_long';
        return null;
    }

    function buildChoices(options, opts) {
        const o = opts || {};
        const max = clampInt(o.max, DEFAULT_MAX, 1, HARD_MAX);
        const maxLen = clampInt(o.maxLen, DEFAULT_MAX_LEN, 1, 100000);
        const list = Array.isArray(options) ? options : [];
        const trace = [];
        const dropped = [];
        const seen = new Set();
        const kept = [];
        for (const item of list) {
            const reason = dropReason(item, maxLen);
            if (reason) { dropped.push({ text: typeof item === 'string' ? item : String(item), reason }); continue; }
            const text = norm(item);
            const k = keyOf(text);
            if (seen.has(k)) { dropped.push({ text, reason: 'duplicate' }); continue; }
            if (kept.length >= max) { dropped.push({ text, reason: 'over_max' }); continue; }
            seen.add(k);
            kept.push(text);
        }
        const choices = kept.map((text, i) => ({ letter: LETTERS[i], text }));
        trace.push({ kind: 'options', kept: kept.slice(), dropped: dropped.slice() });
        return { choices, trace, dropped };
    }

    function fail(reason, detail) {
        return { ok: false, reason, detail: detail == null ? null : String(detail) };
    }

    function parseAnswer(raw, choices) {
        const list = Array.isArray(choices) ? choices : [];
        if (raw == null) return fail('empty');
        let s = String(raw).trim();
        if (!s) return fail('empty');
        if (s[0] === '{' || s[0] === '[' || s[0] === '"') {
            let obj;
            try { obj = JSON.parse(s); } catch (_) { return fail('bad_json', s.slice(0, 80)); }
            if (Array.isArray(obj)) obj = obj[0];
            else if (obj && typeof obj === 'object') obj = obj.letter != null ? obj.letter : (obj.answer != null ? obj.answer : obj.choice);
            if (typeof obj !== 'string' || !obj.trim()) return fail('bad_json', s.slice(0, 80));
            s = obj.trim();
        }
        s = s.replace(/^[`'"“”「」（(\[]+/, '').replace(/[`'"“”「」）)\]]+$/, '').trim();
        const m = /^([A-Za-z])\s*[.)、:：]?$/.exec(s);
        if (!m) return fail('not_letter', s.slice(0, 80));
        const letter = m[1].toUpperCase();
        const index = letter.charCodeAt(0) - 65;
        if (index >= list.length) return fail('out_of_range', letter);
        return { ok: true, letter, index, choice: list[index] };
    }

    function filterSuggestions(suggested, choices, opts) {
        const o = opts || {};
        const maxLen = clampInt(o.maxLen, DEFAULT_MAX_LEN, 1, 100000);
        const blocklist = (Array.isArray(o.blocklist) ? o.blocklist : [])
            .map((b) => keyOf(b)).filter((b) => b.length > 0);
        const items = Array.isArray(suggested) ? suggested : (suggested == null ? [] : [suggested]);
        const seen = new Set((Array.isArray(choices) ? choices : []).map((c) => keyOf(c && c.text != null ? c.text : c)));
        const accepted = [];
        const dropped = [];
        for (const item of items) {
            const reason = dropReason(item, maxLen);
            if (reason) { dropped.push({ text: typeof item === 'string' ? item : String(item), reason }); continue; }
            const text = norm(item);
            const k = keyOf(text);
            if (blocklist.some((b) => k.includes(b))) { dropped.push({ text, reason: 'blocked' }); continue; }
            if (seen.has(k)) { dropped.push({ text, reason: 'duplicate' }); continue; }
            seen.add(k);
            accepted.push(text);
        }
        return { accepted, dropped };
    }

    async function choose(opts) {
        const o = opts || {};
        const built = buildChoices(o.options, { max: o.max, maxLen: o.maxLen });
        const trace = built.trace.slice();
        const choices = built.choices;
        if (!choices.length) {
            trace.push({ kind: 'result', degraded: false, reason: 'no_options' });
            return { ok: false, error: 'no_options', degraded: false, trace };
        }
        let suggested = null;
        let lastReason = null;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            let r;
            try {
                r = typeof o.ask === 'function' ? await o.ask(choices, attempt) : null;
            } catch (err) {
                r = { __error: String(err && err.message ? err.message : err) };
            }
            let raw = r;
            let sug = null;
            if (r && typeof r === 'object' && !Array.isArray(r) && '__error' in r) {
                trace.push({ kind: 'answer', attempt, raw: null, ok: false, reason: 'ask_error' });
                lastReason = 'ask_error';
                continue;
            }
            if (r && typeof r === 'object' && !Array.isArray(r)) { raw = r.raw; sug = r.suggested; }
            const parsed = parseAnswer(raw, choices);
            trace.push({ kind: 'answer', attempt, raw: raw == null ? null : String(raw).slice(0, 200), ok: parsed.ok,
                letter: parsed.ok ? parsed.letter : undefined, reason: parsed.ok ? undefined : parsed.reason });
            if (sug != null && suggested == null) {
                suggested = filterSuggestions(sug, choices, { blocklist: o.blocklist, maxLen: o.maxLen });
                trace.push({ kind: 'suggest', accepted: suggested.accepted.slice(), dropped: suggested.dropped.slice() });
            }
            if (parsed.ok) {
                trace.push({ kind: 'result', letter: parsed.letter, degraded: false });
                const out = { ok: true, letter: parsed.letter, choice: parsed.choice, degraded: false, trace };
                if (suggested) out.suggested = suggested;
                return out;
            }
            lastReason = parsed.reason;
        }
        // 連續兩次不合格：改用呼叫者提供的預設選項，並標記 degraded。
        const fbKey = o.fallback == null ? null : keyOf(o.fallback);
        let pick = fbKey ? choices.find((c) => keyOf(c.text) === fbKey) : null;
        if (!pick) {
            pick = choices[0];
            if (fbKey) trace.push({ kind: 'result', degraded: true, reason: 'fallback_not_in_choices' });
        }
        trace.push({ kind: 'result', letter: pick.letter, degraded: true, reason: lastReason || 'invalid_answer' });
        const out = { ok: true, letter: pick.letter, choice: pick, degraded: true, trace };
        if (suggested) out.suggested = suggested;
        return out;
    }

    return { buildChoices, parseAnswer, filterSuggestions, choose, LETTERS, DEFAULT_MAX, HARD_MAX };
});
