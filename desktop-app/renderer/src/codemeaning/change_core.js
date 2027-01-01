/* 修改檔案／專案的提案（UMD；檔案與執行由 env 注入）。順序由程式把關，不靠模型自覺：
 *   1 assess  先評估手上的檔案做不做得到目標：每項需求都要指出檔案，引用的原文由程式回檔案核對；同時實際編譯一次現在的專案當基準
 *   2 report  說明原因／做法     3 edit  改在暫存版本，不動原檔
 *   4 check   語法、跳脫、專案編譯、驗證指令，跟修改前比；沒過就退回給模型修，不給使用者看
 *   5 card    卡片：做什麼、依據、編譯結果、逐份 diff     6 decide  只有使用者按下套用才寫檔，由程式寫
 * 提案本身用 spe_ai_change.js（跟 shared documents 的合併請求同一份）。
 *   env：{ tree()→{files:[路徑]}, read(路徑)→Promise<string|null>, write(路徑, 新內容, 原內容|null), remove(路徑)（新檔還原用）,
 *          trial({ stage:{路徑:文字}, steps:[{id,cmd}], scope })→Promise<{ root, results:[{id,code,output,missing?,timeout?}], error? }>, label, learn?, parse? } */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaChangeCore = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const MAX_NEEDS = 20, clip = (s, n) => (String(s).length > n ? String(s).slice(0, n) + '…' : String(s));
    const norm = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
    const unsafe = (p) => !p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || /(^|\/)\.\.?(\/|$)/.test(p) || /(^|\/)\.git(\/|$)/.test(p) || /[\0\n\r]/.test(p);
    function make(req, env) {
        const Build = req('spe_ide_build'), Notebook = req('notebook_core'), Plan = req('compile_plan'), Escape = req('escape_check'), Edit = req('coding_edit'), texts = new Map();
        let tree = null, goal = null, compiled = null, baseRef = null, checked = null, command = '', expectFix = false, freshStage = null;
        const load = async (p) => { if (!texts.has(p)) texts.set(p, await env.read(p)); return texts.get(p); };
        const syntax = (path, t) => {
            const out = []; if (/\.ipynb$/i.test(path)) { try { Notebook.parse(t); } catch (e) { out.push(e.message); } return out; }
            if (/\.json$/i.test(path) && !/(^|\/)(tsconfig[^/]*|jsconfig|\.eslintrc|devcontainer|settings|launch|tasks)\.json$/i.test(path)) { try { JSON.parse(t.replace(/^\uFEFF/, '')); } catch (e) { out.push('JSON：' + e.message); } }
            return out.concat(Escape.problems(t, path)); };
        const C = req('spe_ai_change')({
            read: load, files: () => (tree ? tree.files : []), check: syntax, learn: env.learn,
            write: async (p, t) => { await env.write(p, t, texts.has(p) ? texts.get(p) : null); texts.set(p, t); if (tree && !tree.files.includes(p)) tree.files.push(p); },
            // 修改前的結果要等知道改了哪些檔才能編，所以先給一個空的，check() 時補上
            build: async (stage, cmd) => { if (!stage.size) { baseRef = { built: false, code: 0, errors: [], output: '' }; return baseRef; } return freshStage; } });
        async function sources() { if (!tree) { tree = await env.tree(); tree.files = tree.files.slice(); } for (const p of tree.files) if (/\.(c|cc|cpp|cxx|h|hh|hpp|hxx|inl|java|cs|csproj|py|go|mod)$|(^|\/)([Mm]akefile|GNUmakefile|CMakeLists\.txt|pom\.xml|build\.gradle(\.kts)?|tsconfig\.json)$/.test(p) && !texts.has(p)) await load(p); return tree; }
        const touchedBy = () => { const s = new Set(); C.patches().forEach((p) => p.files.forEach((f) => s.add(f.path))); return Array.from(s); };
        const planFor = (touched, over) => Plan.plan({ files: tree.files, touched, Build, Notebook, read: (p) => (over && over.has(p) ? over.get(p) : texts.get(p) == null ? null : texts.get(p)) });
        // 編一次：回每一步的結果；工具不在就是「沒有編」，不算通過也不算失敗
        async function compile(touched, over, cmd) {
            const plan = planFor(touched, over), stage = Object.fromEntries(over || []); for (const s of plan.steps) if (s.file) stage[s.file.path] = s.file.text;
            const steps = plan.steps.map((s) => ({ id: s.id, cmd: s.cmd })); if (cmd) steps.push({ id: 'check', cmd }); const have = new Set(tree.files.concat(over ? Array.from(over.keys()) : []));
            const r = steps.length ? await env.trial({ stage, steps }) : { results: [] }, byId = new Map((r.results || []).map((x) => [x.id, x])), out = { built: false, code: 0, errors: [], output: '', steps: [], none: plan.none.slice(), pure: plan.pure };
            for (const s of plan.steps.concat(cmd ? [{ id: 'check', what: '驗證指令', cmd, covers: [] }] : [])) {
                const x = byId.get(s.id); if (!x || x.missing || x.skipped) { const why = r.error || (x && x.missing ? '沒有安裝 ' + x.missing : '沒有執行'); s.covers.forEach((p) => out.none.push({ path: p, why })); out.steps.push({ id: s.id, what: s.what, cmd: s.cmd, covers: s.covers, state: 'none', why }); continue; }
                const errs = Plan.errors(s, x, { Build, Notebook, root: r.root, has: (p) => have.has(p) }).map((e) => Object.assign({ path: '', line: 0 }, e)), code = x.code || (errs.length ? 1 : 0), text = String(x.output || '').split(String(r.root || '\0')).join('.');
                out.built = true; out.steps.push({ id: s.id, what: s.what, cmd: s.cmd, covers: s.covers, state: x.timeout ? 'timeout' : code ? 'fail' : 'ok', errors: errs, output: text.slice(-3000) }); if (x.timeout) errs.push({ path: '', line: 0, text: '執行太久，已經中止' }); if (code) { out.code = code; out.output += text + '\n'; } out.errors.push(...errs);
            }
            if (r.error && steps.length) out.error = r.error; return out;
        }
        function uses(path) { const stem = path.replace(/^.*\//, '').replace(/\.\w+$/, ''); if (stem.length < 2 || stem === 'index' || stem === '__init__') return []; const re = new RegExp('^[^\\n]*\\b(?:include|import|from|require|using|source)\\b[^\\n]*(?:^|[^\\w])' + stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w])', 'm'); return tree.files.filter((p) => p !== path && typeof texts.get(p) === 'string' && re.test(texts.get(p))).slice(0, 20); }

        async function assess(a) {
            await sources(); const needs = [].concat((a && a.needs) || []).slice(0, MAX_NEEDS), title = String((a && a.goal) || '').trim(), missing = [].concat((a && a.missing) || []).map((x) => String(x).trim()).filter(Boolean), out = [], files = new Map();
            if (!title) return { ok: false, error: '要寫 goal：使用者要達成什麼' }; if (!needs.length) return { ok: false, error: '要寫 needs：達成目標需要哪幾項，每項在哪個檔案（path）、依據哪一段原文（quote），新檔寫 creates:true' };
            for (const n of needs) {
                const p = norm(n.path), row = { need: clip(n.need || '', 200), path: p }; out.push(row);
                if (!row.need) { row.ok = false; row.why = '沒有寫這一項要做到什麼'; continue; } if (unsafe(p)) { row.ok = false; row.why = '路徑要是專案裡的相對路徑'; continue; }
                const t = await load(p);
                if (n.creates) { if (t !== null) { row.ok = false; row.why = '這個檔案已經存在，不能當新檔；請讀它，再寫要改哪一段'; } else { row.ok = true; row.creates = true; files.set(p, true); } continue; }
                if (t === null) { row.ok = false; const near = tree.files.filter((f) => f.split('/').pop() === p.split('/').pop()).slice(0, 5); row.why = '專案裡沒有這個檔案（或不是文字檔）' + (near.length ? '，同名的有：' + near.join('、') : ''); continue; }
                const quote = String(n.quote || '').trim(), view = /\.ipynb$/i.test(p) ? Notebook.view(t) : t; if (!quote) { row.ok = false; row.why = '要附 quote：這個檔案裡支持這項做法的一小段原文'; continue; }
                const flat = (s) => s.replace(/\s+/g, ' '), at = view.indexOf(quote); let line = at >= 0 ? view.slice(0, at).split('\n').length : 0; if (!line && flat(view).includes(flat(quote))) { const first = flat(quote.split('\n')[0]).trim(); line = view.split('\n').findIndex((l) => flat(l).includes(first)) + 1; }
                if (!line) { row.ok = false; row.why = '檔案裡找不到這段原文，請重新讀檔，照實際內容引用'; continue; } row.ok = true; row.line = line; files.set(p, false); const u = uses(p); if (u.length) row.used_by = u;
            }
            const bad = out.filter((r) => !r.ok); goal = null; if (bad.length || missing.length) return { ok: false, needs: out, missing, next: missing.length ? '缺少的東西專案裡沒有，做不到目標：把 missing 告訴使用者並問他怎麼辦，不要猜著做' : '照 why 補正後再 assess；補不了就是這些檔案做不到，直接告訴使用者' };
            const old = Array.from(files.keys()).filter((p) => !files.get(p)); compiled = old.length ? await compile(old, null, '') : { steps: [], none: [], pure: [], errors: [], code: 0 };
            goal = { title: clip(title, 300), needs: out, files }; const way = planFor(Array.from(files.keys()), new Map(Array.from(files.entries()).filter((x) => x[1]).map((x) => [x[0], ''])));
            return { ok: true, needs: out, compile_now: say(compiled), will_compile: way.steps.map((s) => s.what + '：' + s.covers.join('、')), cannot_compile: way.none.map((x) => x.path + '：' + x.why), next: '用 report 寫原因與做法（有能重現問題或驗證目標的指令就給 check_command），再用 edit 改。要改到這裡沒列的檔案，先把它加進 needs 再 assess 一次' };
        }
        const say = (r) => r.steps.map((s) => ({ what: s.what, files: s.covers, state: { ok: '編得過', fail: '編不過', none: '沒有編', timeout: '逾時' }[s.state], why: s.why, errors: (s.errors || []).slice(0, 6).map(one) }));
        const one = (e) => (e.path ? e.path + (e.line ? ':' + e.line : '') + ' ' : '') + clip(e.text, 300);
        function report(a) { if (!goal) throw new Error('要先 assess：確認專案的檔案做得到目標，才可以提修改'); const p = C.report(a); command = String(a.check_command || '').trim(); expectFix = !!a.fixes_errors; checked = null; return { ok: true, id: p.id, next: '用 edit 修改（只改在暫存版本，原檔不動），改完 submit' }; }
        async function edit(edits) {
            if (!goal) return { ok: false, error: '要先 assess 再 report 才可以改' }; if (!C.open()) return { ok: false, error: '要先 report：寫標題和原因（或做法）' }; const list = [].concat(edits || []).map((e) => Object.assign({}, e, { path: norm(e && e.path) })); if (!list.length) return { ok: false, error: '缺少 edits' };
            const outside = list.map((e) => e.path).filter((p) => !goal.files.has(p)); if (outside.length) return { ok: false, error: '這些檔案沒有在 assess 裡評估過：' + Array.from(new Set(outside)).join('、') + '。把它們加進 needs 再 assess 一次' };
            if (list.some((e) => e.delete)) return { ok: false, error: '提案不支援刪除檔案，請告訴使用者自己刪' };
            const before = {}, cells = {}; for (const e of list) { if (!(e.path in before)) before[e.path] = await C.read(e.path); if (Array.isArray(e.cells)) (cells[e.path] = cells[e.path] || []).push(...e.cells); else if (/\.ipynb$/i.test(e.path) && before[e.path] !== null) return { ok: false, error: e.path + ' 是筆記本：用 cells 改（例如 {cell:3, search, replace}、{cell:3, source}、{add_after:3, type, source}、{delete_cell:3}），不要改 JSON' }; }
            const after = {}; for (const p of Object.keys(cells)) { if (before[p] === null) return { ok: false, error: '沒有筆記本 ' + p }; try { const r = Notebook.edit(before[p], cells[p]); if (r.changed.length) after[p] = r.text; } catch (e) { return { ok: false, error: p + '：' + e.message, note: '沒有改任何東西' }; } }
            const rest = list.filter((e) => !Array.isArray(e.cells)).map((e) => (typeof e.content === 'string' ? { path: e.path, create: e.content, overwrite: true } : e)); if (rest.length) { const r = Edit.applyEdits(before, rest); if (!r.ok) return { ok: false, errors: r.errors, note: '沒有改任何東西，照 errors 修正後重送' }; Object.assign(after, r.files); }
            for (const p of Object.keys(after)) { await C.write(p, after[p]); checked = null; } return { ok: true, changed: Object.keys(after), pending: touchedBy(), next: '都改好了就 submit：程式會檢查並試編譯，通過才會給使用者看' };
        }
        // 修改前就有、跟這次無關的錯誤：不算這次的帳，但要寫出來
        function settle(was, is) {
            const key = (e) => e.path + '\u0001' + String(e.text).replace(/\d+/g, '#'), left = new Map(); was.errors.forEach((e) => left.set(key(e), (left.get(key(e)) || 0) + 1)); const old = []; if (expectFix) return old;
            const mine = []; for (const e of is.errors) { const n = left.get(key(e)) || 0; if (n) { left.set(key(e), n - 1); old.push(e); } else mine.push(e); }
            is.errors = mine; was.errors = []; const broke = is.steps.filter((s) => s.id !== 'check' && (s.state === 'fail' || s.state === 'timeout')); if (!mine.length) is.code = (is.steps.find((s) => s.id === 'check') || {}).state === 'fail' ? 1 : 0; for (const s of broke) if (!s.errors.some((e) => mine.includes(e))) s.state = 'old'; const c = was.steps.find((s) => s.id === 'check'); was.code = c && c.state === 'fail' ? 1 : 0;
            return old;
        }
        async function check() {
            const touched = touchedBy(); if (!touched.length) return { ok: false, error: '還沒有任何修改' }; await sources();
            const over = new Map(C.stage()), now = new Map(); for (const p of touched) { await load(p); if (over.has(p)) now.set(p, over.get(p)); } const olds = touched.filter((p) => texts.get(p) !== null);
            const was = olds.length || command ? await compile(olds, null, command) : { built: false, code: 0, errors: [], output: '', steps: [], none: [], pure: [] }, is = await compile(touched, now, command); if (was.error || is.error) return { ok: false, error: '沒辦法試編譯：' + (is.error || was.error), stopped: true };
            const old = settle(was, is); if (baseRef) Object.assign(baseRef, was); freshStage = is; const r = await C.check(), notes = [];
            C.patches().forEach((p) => p.files.forEach((f) => { const n = Escape.unsure(f.before, f.after, f.path); if (n) notes.push(n); }));
            const good = new Set(); is.steps.forEach((s) => { if (s.state === 'ok') s.covers.forEach((p) => good.add(p)); });
            const why = new Map(is.none.map((x) => [x.path, x.why])); is.steps.forEach((s) => { if (s.state !== 'ok') s.covers.forEach((p) => { if (!why.has(p)) why.set(p, s.state === 'old' ? '專案修改前就編不過，沒辦法確認這個檔' : s.why || '編不過'); }); });
            checked = { ok: r.ok, lines: r.lines, feedback: r.feedback, compiled: touched.filter((p) => good.has(p)), uncompiled: touched.filter((p) => !good.has(p) && !is.pure.includes(p)).map((p) => ({ path: p, why: why.get(p) || '沒有編譯' })), pure: is.pure, old: old.map(one), notes, steps: say(is), command }; return checked;
        }
        // 卡片要的資料（change_card.js 排版）
        const proposal = () => ({ goal, checked, label: env.label || '', patches: C.patches().map((p) => ({ id: p.id, title: p.title, cause: p.cause, files: Array.from(p.files.values()).map((f) => { const nb = /\.ipynb$/i.test(f.path), see = (t) => (t === null ? null : nb ? Notebook.view(t) : t); return { path: f.path, created: f.before === null, before: see(f.before), after: see(f.after) }; }) })) });
        // d：{ action:'apply'|'revise'|'cancel', ids:[], comment }
        async function decide(d) {
            const all = C.patches().map((p) => p.id);
            if (d.action === 'revise') return { ok: true, applied: false, revise: true, comment: d.comment, next: '照使用者的意見改：需要時先 assess／report，再 edit，最後 submit' };
            if (d.action !== 'apply') { await C.reject(all); goal = null; return { ok: true, applied: false, cancelled: true, comment: d.comment || undefined, next: '使用者不要這份修改，沒有寫入任何檔案。不要再提同一份' }; }
            const ids = all.filter((i) => d.ids.includes(i)), not = all.filter((i) => !ids.includes(i)); if (!ids.length) return decide(Object.assign({}, d, { action: 'cancel' }));
            const wasOk = checked && checked.ok; if (not.length) { await C.reject(not); const again = await check(); if (wasOk && !again.ok) return { ok: false, applied: false, error: '使用者只選了一部分，但單獨套用這一部分沒有通過檢查，所以沒有寫入', checks: again.lines ? again.lines.map((l) => l.zh) : again.error, next: '把這一部分改到能單獨成立，再 submit' }; }
            const undo = []; for (const p of C.patches()) for (const f of p.files.values()) undo.push([f.path, await env.read(f.path)]); undo.forEach(([p, t]) => texts.set(p, t)); let r;
            try { r = await C.accept(ids); } catch (e) { for (const [p, t] of undo) { try { const now = await env.read(p); if (now !== t) { if (t === null) await env.remove(p, now); else await env.write(p, t, now); } texts.set(p, t); } catch (_) { /* 備份還在 */ } } return { ok: false, applied: false, error: '寫入失敗，已還原：' + String((e && e.message) || e) }; }
            const bad = r.filter((x) => !x.ok), done = r.filter((x) => x.ok), files = undo.map((x) => x[0]), wrong = []; if (done.length) for (const p of files) if (!bad.some((b) => b.path === p) && (await env.read(p)) !== texts.get(p)) wrong.push(p);
            const c = checked; if (!bad.length) { goal = null; checked = null; }
            return { ok: !bad.length && !wrong.length, applied: done.length > 0, written: done.length ? files.filter((p) => !bad.some((b) => b.path === p)) : [], merged: done.some((x) => x.merged) || undefined, conflicts: bad.length ? bad.map((x) => x.path + '：提案之後這個檔案又被改過，合併不起來，沒有寫入') : undefined, error: wrong.length ? '寫入後讀回來內容不同：' + wrong.join('、') : undefined, verified: !!(c && c.ok && !c.uncompiled.length), comment: d.comment || undefined, next: '檔案已經由程式寫好，不要再寫一次。告訴使用者改了什麼、哪些有編譯過、哪些沒有' };
        }
        const status = () => ({ ok: true, project: env.label, step: !goal ? 'assess' : !C.open() ? 'report' : !touchedBy().length ? 'edit' : 'submit', goal: goal && goal.title, pending: touchedBy(), last_check: checked ? { ok: checked.ok, lines: checked.lines.map((l) => l.zh) } : null });
        async function read(path, from, to) { const p = norm(path); if (unsafe(p)) return { ok: false, error: '路徑要是專案裡的相對路徑' }; await sources(); let t = await C.read(p); if (t === null) return { ok: false, error: '沒有這個檔案（或不是文字檔）：' + p }; if (/\.ipynb$/i.test(p)) t = Notebook.view(t); const l = t.split('\n'), a = Math.max(1, Number(from) || 1); let b = Math.min(l.length, Number(to) || a + 399), n = 0; for (let i = a; i <= b; i++) { n += l[i - 1].length + 1; if (n > 24000) { b = Math.max(a, i - 1); break; } } return { ok: true, path: p, staged: C.stage().has(p) || undefined, lines: l.length, from: a, to: b, text: clip(l.slice(a - 1, b).join('\n'), 24000) }; }
        const files = async () => { await sources(); return C.files(); };
        // 外面（規則修 bug）已經知道要改什麼：評估就是「這個檔案存在、原文在這裡」
        function trust(title, paths) { goal = { title: clip(title, 300), needs: paths.map((p) => ({ need: '修正這個檔案', path: p, ok: true })), files: new Map(paths.map((p) => [p, !tree.files.includes(p)])) }; }
        return { assess, report, edit, check, proposal, decide, status, read, files, sources, compile, trust, change: C, setCommand: (c, fix) => { command = c || ''; expectFix = !!fix; }, text: (p) => texts.get(p) };
    }
    return { make, norm, unsafe };
});
