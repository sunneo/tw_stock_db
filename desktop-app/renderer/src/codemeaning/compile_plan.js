/* 改動的檔案要怎麼編譯才算數（純函式 UMD）：專案格式用 spe_ide_build.js（CMake／make／ninja／單一程式／Java／C#），沒有專案檔的用各語言自己的檢查。
 *   plan({ files, read(path)→string|null, touched:[path], Build, Notebook }) → { steps:[{ id, cmd, covers:[path], what, file?:{path,text} }], pure:[path], none:[{path, why}] }
 *     pure：不用編譯（文件、資料）   none：這裡沒有辦法編譯的
 *   errors(step, run, { Build, Notebook, root, has }) → [{ path, line, text }]       失敗卻沒有任何認得的訊息時，用輸出的最後幾行當一個錯誤，不可以回空的 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaCompilePlan = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const ext = (p) => (/\.([^./]+)$/.exec(p) || ['', ''])[1].toLowerCase(), dir = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''), DOC = /^(md|txt|rst|csv|tsv|svg|css|html?|json5?|xml|log|gitignore|)$/;
    const MAX = 4;
    function plan(o) {
        const { files, read, touched, Build, Notebook } = o, q = Build.quote, steps = [], pure = [], none = [], left = new Set(touched), has = new Set(files.concat(touched)), all = Array.from(has);
        const add = (s) => { if (steps.length < 24 && !steps.some((x) => x.cmd === s.cmd && !s.file)) steps.push(s); s.covers.forEach((p) => left.delete(p)); };
        const into = (d, c) => (d ? 'cd ' + q(d) + ' && ' + c : c), up = (p, name) => { for (let d = dir(p); ; d = dir(d)) { const f = (d ? d + '/' : '') + name; if (has.has(f)) return { d, f }; if (!d) return null; } };
        const code = touched.filter((p) => /^(c|cc|cpp|cxx|h|hh|hpp|hxx|inl|java|cs|cmake|mk|s|asm|def)$/.test(ext(p)) || /(^|\/)(CMakeLists\.txt|(GNU)?[Mm]akefile|build\.ninja|pom\.xml)$|\.csproj$/.test(p));
        if (code.length) {
            const plans = Build.plans(all, (p) => read(p) || '', code[0]).filter((p) => p.build), under = (p) => { const d = p.id.replace(/^\w+:/, ''); return code.filter((f) => !d || f.startsWith(d + '/')); };
            // 專案自己的建置檔優先；它沒有管到的檔案才一支一支編
            for (const p of plans.filter((x) => /^(cmake|make|ninja):/.test(x.id)).slice(0, 2)) { const c = under(p).filter((f) => left.has(f) && !/^(java|cs)$/.test(ext(f))); if (c.length) add({ id: p.id, what: p.name, cmd: p.build, covers: c }); }
            let n = 0; for (const p of plans.filter((x) => /^(cc|java|cs):|^java$/.test(x.id))) {
                const text = p.build, mine = code.filter((f) => left.has(f) && (/^java/.test(p.id) ? /^(java|xml)$/.test(ext(f)) : /^cs:/.test(p.id) ? /^(cs|csproj)$/.test(ext(f)) : text.includes(q(f)) || includes(p.front, f, all, read)));
                if (!mine.length || n >= MAX) continue; n++; add({ id: p.id, what: p.name + (p.note ? '（' + p.note + '）' : ''), cmd: p.build, covers: mine });
            }
            const inc = Array.from(new Set(all.filter((p) => /\.(h|hh|hpp|hxx|inl)$/i.test(p)).map((p) => dir(p) || '.'))).slice(0, 40).map((d) => ' -I' + q(d)).join('');
            for (const f of code.filter((x) => left.has(x) && /^(c|cc|cpp|cxx)$/.test(ext(x)))) add({ id: 'syntax:' + f, what: '只檢查這一個檔（沒有連結）', cmd: (ext(f) === 'c' ? 'clang' : 'clang++') + ' -fsyntax-only' + inc + ' ' + q(f), covers: [f] });
            for (const f of code.filter((x) => left.has(x) && /^cs$/.test(ext(x)))) { const d = dir(f), l = all.filter((x) => ext(x) === 'cs' && dir(x) === d); add({ id: 'cs-lib:' + d, what: 'C# 類別庫', cmd: 'mkdir -p build && csc -target:library -out:build/fa_check.dll ' + l.map(q).join(' '), covers: l.filter((x) => left.has(x)) }); }
            for (const f of code.filter((x) => left.has(x) && /^(h|hh|hpp|hxx|inl)$/.test(ext(x)))) none.push({ path: f, why: '沒有任何程式引用這個標頭檔' });
        }
        const ts = Array.from(left).filter((p) => /^(ts|tsx|mts|cts)$/.test(ext(p))), byConf = new Map(); for (const p of ts) { const c = up(p, 'tsconfig.json'), k = c ? c.d : '\u0000' + p; if (!byConf.has(k)) byConf.set(k, { c, l: [] }); byConf.get(k).l.push(p); }
        const tsc = (d) => '$( [ -x ' + q((d ? d + '/' : '') + 'node_modules/.bin/tsc') + ' ] && echo ' + q((d ? d + '/' : '') + 'node_modules/.bin/tsc') + ' || echo tsc )';
        for (const { c, l } of byConf.values()) add({ id: 'ts:' + l[0], what: 'TypeScript 型別檢查', cmd: c ? tsc(c.d) + ' --noEmit --pretty false -p ' + q(c.d || '.') : tsc('') + ' --noEmit --pretty false --skipLibCheck ' + l.map(q).join(' '), covers: l });
        const go = new Set(), rs = new Set();
        for (const p of Array.from(left)) {
            const e = ext(p), one = (what, cmd) => add({ id: e + ':' + p, what, cmd, covers: [p] });
            if (e === 'ipynb') { let prog = null, why = ''; try { prog = Notebook.checkProgram(read(p) || ''); if (!prog) why = '不是 Python 的筆記本'; } catch (x) { why = x.message; } if (prog) { const f = '.fa_check_' + steps.length + '.py'; add({ id: 'nb:' + p, what: '逐格編譯並找沒有定義的名稱', cmd: 'python3 ' + f, covers: [p], file: { path: f, text: prog } }); } else none.push({ path: p, why }); }
            else if (e === 'py' || e === 'pyw') one('Python 編譯', 'python3 -m py_compile ' + q(p));
            else if (/^(js|mjs|cjs)$/.test(e)) one('JavaScript 語法', 'node --check ' + q(p));
            else if (e === 'rb') one('Ruby 語法', 'ruby -c ' + q(p)); else if (/^(pl|pm)$/.test(e)) one('Perl 語法', 'perl -I. -Ilib -c ' + q(p)); else if (e === 'php') one('PHP 語法', 'php -l ' + q(p)); else if (e === 'lua') one('Lua 語法', 'luac -p ' + q(p));
            else if (/^(sh|bash)$/.test(e)) one('shell 語法', (/^#!.*\bbash\b/.test(read(p) || '') || e === 'bash' ? 'bash' : 'sh') + ' -n ' + q(p));
            else if (e === 'go') { const m = up(p, 'go.mod'), d = m ? m.d : dir(p); if (!go.has(d)) { go.add(d); add({ id: 'go:' + d, what: 'Go 建置', cmd: into(d, m ? 'go build ./...' : 'go vet .'), covers: Array.from(left).filter((x) => ext(x) === 'go' && (!d || x.startsWith(d + '/'))) }); } }
            else if (e === 'rs' || p.endsWith('Cargo.toml')) { const m = up(p, 'Cargo.toml'), d = m ? m.d : '\u0000' + p; if (!rs.has(d)) { rs.add(d); add(m ? { id: 'rs:' + d, what: 'cargo check', cmd: into(d, 'cargo check --offline'), covers: Array.from(left).filter((x) => /\.rs$|Cargo\.toml$/.test(x) && (!d || x.startsWith(d + '/'))) } : { id: 'rs:' + p, what: 'Rust 編譯', cmd: 'rustc --edition 2021 --crate-type lib --emit=metadata --out-dir . ' + q(p), covers: [p] }); } }
            else if (DOC.test(e)) { pure.push(p); left.delete(p); }
        }
        for (const p of left) if (!none.some((x) => x.path === p)) none.push({ path: p, why: '這裡沒有 .' + (ext(p) || '（無副檔名）') + ' 的編譯方式' });
        return { steps, pure, none };
    }
    // front 這支程式（或它引用的檔）有沒有 #include 到 f
    function includes(front, f, all, read) {
        const seen = new Set(), go = (p) => { if (!p || seen.has(p) || seen.size > 300) return false; seen.add(p); if (p === f) return true; for (const m of String(read(p) || '').matchAll(/^[ \t]*#[ \t]*include[ \t]*["<]([^">]+)[">]/gm)) { const t = m[1].split('/').filter((x) => x !== '.' && x !== '..').join('/'), hit = all.filter((x) => x === t || x.endsWith('/' + t)); if (hit.some(go)) return true; } return false; };
        return go(front);
    }
    function errors(step, run, o) {
        const top = String(o.root || '/work').replace(/\/$/, ''), out = [], text = String(run.output || '').replace(/\x1b\[[\d;]*m/g, ''), rel = (p) => { p = p.replace(/\\/g, '/'); if (p.startsWith(top + '/')) p = p.slice(top.length + 1); p = p.replace(/^\.\//, ''); return p; };
        if (step.file && /^nb:/.test(step.id)) { if (/FA_NB_DONE/.test(text)) return o.Notebook.problems(text, step.covers[0]); }
        else {
            for (const e of o.Build.problems(text, { cwd: top, root: top, has: o.has })) if (e.kind === 'error') out.push({ path: e.path ? rel(e.path) : null, line: e.line, text: e.text });
            if (!out.length) for (const l of text.split(/\r?\n/)) {
                let m; if ((m = /^(.+?)\((\d+),\d+\): error (TS\d+: .*)$/.exec(l)) || (m = /^((?:\.\/|\/)?[\w./@+ -]+\.\w+):(\d+):(?:\d+:)?\s+(.+)$/.exec(l)) || (m = /^(.+?): line (\d+): (.*)$/.exec(l)) || (m = /^(.+?): (\d+): (Syntax error.*)$/.exec(l))) out.push({ path: rel(m[1]), line: +m[2], text: m[3].trim() });
                else if ((m = /^(.*) at (\S+) line (\d+)[.,]/.exec(l))) out.push({ path: rel(m[2]), line: +m[3], text: m[1].trim() }); else if ((m = /^\s*--> (.+?):(\d+):\d+/.exec(l))) out.push({ path: rel(m[1]), line: +m[2], text: 'Rust 編譯錯誤' });
                if (out.length > 200) break;
            }
            const js = /^(.+?):(\d+)\n[\s\S]*?\n((?:Syntax|Reference|Type)Error: .*)$/m.exec(text); if (!out.length && js) out.push({ path: rel(js[1]), line: +js[2], text: js[3] });
        }
        if (run.code === 0) return []; // 有些編譯器把警告寫得像錯誤：成功就是成功
        if (!out.length) out.push({ path: step.covers[0] || null, line: 0, text: (text.split(top).join('').trim().split(/\r?\n/).slice(-3).join(' | ') || '結束代碼 ' + run.code).slice(0, 400) });
        return out;
    }
    return { plan, errors };
});
