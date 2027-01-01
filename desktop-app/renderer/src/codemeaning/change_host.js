/* 「修改提案」工具的宿主（UMD）：一個專案一份提案，動作 → change_core；submit 時檢查、試編譯、顯示卡片、照使用者的決定寫檔。
 *   make({ req, env(project, session)→change_core 的 env, askCard(spec)→Promise, meaning()→Promise<code_meaning_host>, parser, note(文字) }) → { run(args, ctx), status() }
 *     ctx.key：同一段對話用同一份提案   ctx.user：使用者最近說的話（規則修 bug 用）   ctx.ask：這段對話自己的 askCard（背景對話的卡片要留在那段對話） */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaChangeHost = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const TRIES = 3, IDLE = 30 * 60000;
    // 補在行首的 ; ) ] 移到上一行行尾（人會寫的位置）
    function tidy(was, now) { const a = was.split('\n'), b = now.split('\n'); if (a.length !== b.length) return now; for (let i = 1; i < b.length; i++) { const m = /^([ \t]*)([;)\]])(.*)$/.exec(b[i]); if (!m || /^[ \t]*[;)\]]/.test(a[i])) continue; let k = i - 1; while (k >= 0 && !b[k].trim()) k--; if (k < 0 || /\/\/|\/\*/.test(b[k])) continue; b[k] = b[k].replace(/\s*$/, '') + m[2] + (/\r$/.test(b[k]) ? '\r' : ''); b[i] = m[1] + m[3]; } return b.join('\n'); }
    function make(o) {
        const req = o.req, Core = req('change_core'), Card = req('change_card'), Build = req('spe_ide_build'), open = new Map(); let seq = 0;
        const fail = (error, more) => Object.assign({ ok: false, error }, more);
        async function close(k) { const s = open.get(k); if (!s) return; open.delete(k); try { if (s.env.end) await s.env.end(); } catch (_) { /* 暫存副本清不掉不影響結果 */ } }
        function session(a, ctx) {
            const project = String(a.project || '').trim(), k = (ctx && ctx.key) || 'default', had = open.get(k); if (had && (!project || project === had.project)) { had.at = Date.now(); return had; } if (!project) return null;
            if (had) close(k); for (const [x, s] of open) if (x !== k && !s.busy && Date.now() - s.at > IDLE) close(x);
            const env = o.env(project, 'chg' + Date.now().toString(36) + ++seq), s = { project, env, core: Core.make(req, env), tries: 0, at: Date.now(), key: k }; open.set(k, s); return s;
        }
        // 檢查沒過就退回模型修；修了 TRIES 次還是不行才給使用者看，而且卡片上寫明沒通過
        async function submit(s, a) {
            if (s.asking) return fail('提案卡片正在等使用者回答，不要再送一次'); const c = await s.core.check(); if (c.error) return fail(c.error, c.stopped ? { next: '沒辦法試編譯，所以沒有把提案給使用者。把原因告訴使用者' } : undefined);
            if (!c.ok && ++s.tries < TRIES) return fail('還沒通過檢查，提案沒有給使用者看', { feedback: c.feedback || c.lines.map((l) => l.zh).join('\n'), checks: c.steps, tries_left: TRIES - s.tries, next: '用 edit 修好再 submit' });
            return show(s, a);
        }
        async function show(s) {
            const p = s.core.proposal(); s.asking = true; let r; try { r = await (s.ask || o.askCard)(Card.spec(p, Build.hunks)); } finally { s.asking = false; }
            const d = Card.decision(r, p); if (d.closed) return fail('使用者關掉了提案卡片，沒有寫入任何檔案', { applied: false, next: '不要自己寫檔。問使用者要不要繼續' }); s.tries = 0; const out = await s.core.decide(d); if (out.cancelled || (out.applied && out.ok)) await close(s.key); return out;
        }
        // 不用模型的修法：編譯訊息、反引號裡的測試指令、```in／```out 範例當裁判；找到的修改走同一張卡片
        async function fix(s, a, ctx) {
            const core = s.core, question = String(a.question || (ctx && ctx.user) || '').trim(); if (!question) return fail('要寫 question：使用者說的問題，帶上反引號裡的測試指令或 ```in／```out 範例'); await core.sources(); const all = await core.files(); if (core.change.patches().length) return fail('還有一份沒有送出的提案，先 submit 或 cancel');
            const front = a.path ? Core.norm(a.path) : null; if (front && !all.includes(front)) return fail('專案裡沒有 ' + front); let late = false; const end = Date.now() + Math.min(600, Number(a.seconds) || 180) * 1000, say = '修 bug：' + question.replace(/\s+/g, ' ').slice(0, 160);
            const has = (p) => all.includes(p), code = all.filter((p) => /\.(c|cc|cpp|cxx|h|hpp|java|cs|py|js|mjs|ts|rb|pl|sh|go|rs)$/.test(p)).slice(0, 40), M = await o.meaning();
            // 這裡的 build 是「反覆試」：只編跟目標有關的步驟，問過使用者一次
            const build = async (stage, command) => {
                if (Date.now() > end) { late = true; return { built: true, code: 124, errors: [], output: '時間到' }; } const touched = Array.from(new Set((front ? [front] : []).concat(Array.from(stage.keys()), front || stage.size ? [] : code)));
                if (command) { const r = await s.env.trial({ stage: Object.fromEntries(stage), steps: [{ id: 'check', cmd: command }], repeat: say, timeoutSec: 20 }); if (r.error) throw new Error(r.error); const x = r.results[0], errors = Build.problems(String(x.output), { cwd: r.root, root: r.root, has }).filter((e) => e.kind === 'error'); return { built: true, code: x.code, output: x.output, errors: errors.map((e) => Object.assign({}, e, { path: e.path || '' })) }; }
                const r = await core.compile(touched, stage, ''); if (r.error) throw new Error(r.error); return r; };
            // gcc 有語法錯時不會報名稱錯（clang 會一起報）：先只補標點，再交給規則看剩下的
            let pre = null; const over = (stage) => (pre && !stage.has(pre.path) ? new Map([[pre.path, pre.text]].concat(Array.from(stage))) : stage), SYN = /^(expected|stray|missing terminating)/, mine = (r, p) => r.errors.filter((e) => e.path === p);
            async function punctuate() {
                const first = await build(new Map(), ''), at = (first.errors.find((e) => /\.(c|cc|cpp|cxx|h|hpp)$/.test(e.path) && SYN.test(e.text)) || {}).path; if (!at || first.errors.every((e) => e.path !== at)) return; const source = await core.change.read(at);
                const r = await req('spe_syntax_fix').repairSyntax({ lang: /\.(c|h)$/.test(at) ? 'c' : 'cpp', source, concurrency: 1, maxTries: 30, maxRounds: 6, grammar: false, check: async (x) => { const b = await build(new Map([[at, x.source]]), ''), e = mine(b, at).filter((y) => SYN.test(y.text)); return e.length ? { verdict: 'CE', compileLog: b.output } : { verdict: 'AC' }; } });
                if (r.ok && r.source !== source) pre = { path: at, text: tidy(source, r.source), cause: mine(first, at).slice(0, 3).map((e) => e.path + ':' + e.line + ' ' + e.text).join('\n') };
            }
            const trial = s.env.trial; s.env.trial = (x) => trial.call(s.env, Object.assign({ repeat: say }, x)); let text;
            try {
                if (/修|改正|編譯|錯誤|fix|error/i.test(question)) await punctuate();
                const C = core.change, Fix = req('spe_ai_fix')({ change: { stage: C.stage, read: async (p) => (pre && pre.path === p && !C.stage().has(p) ? pre.text : C.read(p)), files: C.files, patches: C.patches, report: (x) => { core.setCommand(x.check_command, true); return C.report(x); }, write: async (p, t) => { core.trust(question, [p].concat(C.patches().flatMap((q) => Array.from(q.files.keys())))); return C.write(p, t); } },
                    build: (stage, cmd) => build(over(stage), cmd), read: C.read, files: () => all, front: () => front, budget: Math.max(20000, end - Date.now() - 30000), patience: 20000, convert: async () => M.conv, parse: o.parser, write: async () => ({ ok: false, reason: '' }) });
                text = await Fix.run(question, (e) => { if (o.note && e && e.text) o.note(e.text); });
                if (pre && !C.patches().length && !(await build(new Map([[pre.path, pre.text]]), '')).errors.some((e) => e.path === pre.path)) { core.trust(question, [pre.path]); core.setCommand('', true); C.report({ title: '語法修正：' + pre.path, cause: pre.cause }); await C.write(pre.path, pre.text); text = '補上缺少的符號'; }
            } catch (e) { return fail('沒辦法試編譯或執行：' + String((e && e.message) || e)); } finally { s.env.trial = trial; }
            if (!core.change.patches().length) return fail(text || '這個問題沒有規則可以處理，要用 assess → report → edit 由你來改', { timed_out: late || undefined, next: '把已經試過的結果當線索，改用 assess → report → edit → submit' });
            const c = await core.check(); if (!c.ok) { await core.decide({ action: 'cancel' }); return fail('找到的修改沒有通過完整檢查，已經丟掉：' + (c.error || c.feedback || '')); } const out = await show(s); return Object.assign({ how: text }, out);
        }
        async function run(a, ctx) {
            a = a || {}; const act = String(a.action || 'status'), s = session(a, ctx); if (!s) return fail('先給 project：專案資料夾'); if (s.busy) return fail(s.asking ? '提案卡片正在等使用者回答' : '上一個動作還沒做完'); s.busy = true; s.ask = ctx && ctx.ask;
            try {
                if (act === 'open' || act === 'files') { const l = await s.core.files(), q = String(a.filter || '').toLowerCase(), hit = l.filter((p) => p.toLowerCase().includes(q)); return { ok: true, project: s.project, count: l.length, files: hit.slice(0, 300), more: hit.length > 300 ? hit.length - 300 : undefined, next: '用 read 讀相關的檔，再 assess' }; }
                if (act === 'read') return await s.core.read(a.path, a.from, a.to); if (act === 'assess') return await s.core.assess(a); if (act === 'report') return s.core.report(a); if (act === 'edit') return await s.core.edit(a.edits);
                if (act === 'submit') return await submit(s, a); if (act === 'fix') return await fix(s, a, ctx); if (act === 'cancel') { const r = await s.core.decide({ action: 'cancel' }); await close(s.key); return { ok: true, cancelled: true, applied: r.applied }; }
                return s.core.status();
            } catch (e) { return fail(String((e && e.message) || e)); } finally { s.busy = false; s.at = Date.now(); }
        }
        return { run, close, size: () => open.size };
    }
    return { make };
});
