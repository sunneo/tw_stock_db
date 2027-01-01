/* 程式語意的入口（UMD；語法樹由呼叫端給）：辨識、拆解、轉換、程式範本，全部依規則，不呼叫模型。
 *   make({ req, parser(lang) → Promise<原始碼 → 根節點>, store }) → { recognize, separate, convert, template, convOf, templates }
 *     req：bundle.js 的 load() 結果；store：{ get()→[], set([]) } 存放使用者這台機器學到的範本 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaCodeMeaningHost = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const LANGS = ['py', 'js', 'ts', 'java', 'c', 'cpp', 'cs', 'rb', 'pl', 'sh', 'm', 'rs', 'go'];
    const GUARD = { raise: '不合法就丟錯', 'early-return': '邊界情況提早回傳', skip: '跳過空值', assert: '斷言' };
    function make(o) {
        const req = o.req, conv = req('spe_convert')(o.parser), Patterns = req('spe_patterns'), Containers = req('spe_containers'), Semantics = req('spe_semantics'), Templates = req('spe_templates'), Lib = req('spe_templates_lib'), Split = req('behavior_split');
        const T = Templates(conv, o.store), norm = (l) => conv.lang(String(l || '').trim().replace(/^\./, ''));
        const say = (l) => l.map((c) => ({ id: c.id, zh: c.zh, en: c.en, over: c.over || undefined }));
        const best = async (f) => { const near = (await T.match(f)).filter((t) => t.score >= 0.75)[0]; return near ? { id: near.id, score: Math.round(Math.min(1, near.score) * 100) / 100 } : null; };
        async function functions(code, lang) {
            const r = await conv.toIR(code, lang); if (r.ir.refused) throw new Error(r.ir.refused); const out = [];
            (function walk(l) { for (const s of l || []) { if (s.k === 'func') out.push(s); for (const k of ['body', 'then', 'else']) if (Array.isArray(s[k])) walk(s[k]); } })(r.ir.body);
            const loose = r.ir.body.filter((s) => s.k !== 'func' && s.k !== 'import' && s.k !== 'comment'); if (loose.length) out.push({ k: 'func', name: '', params: [], body: loose, pos: loose[0].pos });
            return { r, list: out };
        }
        async function describe(f) {
            const s = Split.split(f), own = f.name ? await best(s.main) || await best(f) : null, streams = [];
            for (const x of s.streams) if (x.role === 'compute') streams.push({ id: x.id, result: x.result, vars: x.vars, lines: x.lines, does: say(Semantics.concepts(x.func || { k: 'func', name: f.name, params: f.params, body: [] })), template: x.func ? await best(x.func) : null, separable: x.separable, why: x.why || undefined });
            return { split: s, card: { name: f.name || '（最外層）', line: f.pos ? f.pos[0] : 0, template: own, does: say(Semantics.concepts(s.main)), streams, mixed: s.mixed, chained: s.chained, shared: s.shared, combine: s.combine, guards: s.guards.map((g) => Object.assign({}, g, { zh: GUARD[g.kind] })), aux: s.aux, unread: s.unread } };
        }
        // 一份程式的意思：每個函式的主要行為；混在一起的資料流、安全檢查、紀錄輸出分開列
        async function recognize(code, language) {
            const lang = norm(language), out = { ok: true, language: lang, functions: [], containers: [], concepts: [] };
            // spe_patterns 是看文字的，語法讀不了的語言也有結果
            out.concepts = Patterns.find(code, lang === 'nodejs' ? 'js' : lang).map((c) => ({ id: c.id, zh: c.zh, line: c.line }));
            try { const { r, list } = await functions(code, lang); for (const f of list) out.functions.push((await describe(f)).card); if (!r.syntax) out.note = '原始碼有語法錯誤，結果可能不完整'; } catch (e) { out.note = '這份程式沒辦法完整讀懂（' + String((e && e.message) || e).slice(0, 200) + '），只有 concepts 可以參考'; }
            if (lang === 'c' || lang === 'cpp') { try { out.containers = Containers((await o.parser(lang))(code)); } catch (_) { /* 容器辨識是額外資訊 */ } }
            return out;
        }
        // 把混在一起的資料流拆成各自的函式。只有拆得開的才給程式碼；其餘說明原因
        async function separate(code, language, name, to) {
            const lang = norm(language), target = to ? norm(to) : lang, { r, list } = await functions(code, lang), out = { ok: true, functions: [] };
            for (const f of list.filter((x) => x.name && (!name || x.name === name))) {
                const { split, card } = await describe(f); if (!name && !card.mixed.length) continue; const parts = [];
                for (const s of split.streams.filter((x) => x.role === 'compute')) {
                    if (!s.separable) { parts.push({ result: s.result, error: s.why }); continue; }
                    const e = conv.emit({ ir: 'fa-core-ir', v: 1, src: r.ir.src, name: 'Module', imports: r.ir.imports || [], body: [s.func] }, target, { noDepth: true }), t = card.streams.find((x) => x.id === s.id);
                    parts.push(e.errors && e.errors.length ? { result: s.result, error: e.errors.join('；') } : { result: s.result, does: t.does.map((c) => c.zh), template: t.template && t.template.id, code: e.code });
                }
                out.functions.push({ name: f.name, line: card.line, mixed: card.mixed, shared: card.shared, guards: card.guards, parts });
            }
            if (!out.functions.length) Object.assign(out, name ? { ok: false, error: '找不到函式 ' + name } : { note: '沒有函式把互不依賴的演算法混在同一個迴圈' });
            else out.note = '拆出來的函式不含 guards 列的安全檢查，呼叫端要保留它們；換回程式前先用原函式的輸入輸出比對';
            return out;
        }
        async function convert(code, from, to) { const r = await conv.convert(code, norm(from), norm(to)); return r.ok ? { ok: true, code: r.code, note: '依規則轉換，還沒有執行過' } : { ok: false, error: r.errors.join('；') || '有些寫法沒有共同的表示方式', partial: r.code || undefined }; }
        async function template(name, to) {
            const learned = (o.store ? o.store.get() : []), names = Object.keys(Templates.LIBRARY).concat(Lib.programs.map((p) => p.id), learned.map((t) => t.id)), id = String(name || '').trim(); if (!id) return { ok: true, templates: names };
            const mine = learned.find((t) => t.id === id), source = Templates.LIBRARY[id] || (Lib.programs.find((p) => p.id === id) || {}).code; if (!mine && !source) return { ok: false, error: '沒有範本 ' + id, templates: names };
            const target = norm(to || 'py'), w = mine ? conv.emit({ ir: 'fa-core-ir', v: 1, src: { lang: mine.lang }, name: 'Module', imports: [], body: [mine.ir] }, target) : await conv.convert(source, 'py', target), bad = w.errors || []; return bad.length ? { ok: false, error: bad.join('；') } : { ok: true, name: id, code: w.code };
        }
        return { LANGS, recognize, separate, convert, template, conv, templates: T };
    }
    return { make, LANGS };
});
