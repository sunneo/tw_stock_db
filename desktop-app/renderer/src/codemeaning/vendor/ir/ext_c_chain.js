/* A hash table with chains written by hand (buckets of linked entries), for ext_c_containers: recognised by what its functions do (hash the
 * key, take the bucket, walk the chain comparing keys) and read as a native dictionary. UMD: module.exports in node, self.SpeIrCChain in the page.
 *   find(structs, funs, tree, no) -> [{ node, table, key, val, count, roles: Map name -> { kind, key, value, start, fallback } }]
 * Every statement of every function on the table has to be part of the pattern (NULL tests, asserts, locks and memory checks aside), every
 * function has to pick the bucket the same way, and walking the whole table is not converted: its order is the buckets', not the dictionary's. */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.SpeIrCChain = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const F = (n, k) => n.childForFieldName(k);
    const named = (n) => n.namedChildren.filter((c) => c.type !== 'comment');
    const all = (n, type, out) => { out = out || []; if (n.type === type) out.push(n); n.namedChildren.forEach((c) => all(c, type, out)); return out; };
    const squash = (s) => s.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/\s+/g, '');
    const idOf = (d) => { while (d && !/identifier$/.test(d.type)) d = F(d, 'declarator') || named(d)[0]; return d ? d.text : ''; };
    const stars = (d) => { let n = 0; while (d && !/identifier$/.test(d.type)) { if (d.type === 'pointer_declarator' || d.type === 'array_declarator') n++; d = F(d, 'declarator') || named(d)[0]; } return n; };

    function members(body) {
        const out = [];
        named(body).forEach((fd) => { if (fd.type !== 'field_declaration') return; const type = F(fd, 'type').text.replace(/\b(const|unsigned|signed)\b/g, '').trim(); if (/^pthread_/.test(type)) return; fd.namedChildren.filter((c) => /declarator|field_identifier/.test(c.type)).forEach((d) => out.push({ name: idOf(d), type, stars: stars(d) })); });
        return out;
    }

    function find(structs, funs, tree, no) {
        const byName = (t) => structs.get(t) || structs.get(t.replace(/^struct\s+/, 'struct ')), found = [];
        const all_ = [...new Set(structs.values())];
        all_.forEach((node) => {
            const fields = members(node.body);
            const next = fields.filter((f) => f.stars === 1 && byName(f.type) === node);
            if (next.length !== 1 || fields.length !== 3) return;
            all_.forEach((table) => {
                if (table === node) return;
                const own = members(table.body), buckets = own.filter((f) => byName(f.type) === node && f.stars >= 1);
                if (buckets.length !== 1 || buckets[0].stars > 2 || own.some((f) => f !== buckets[0] && !(f.stars === 0 && /^(int|long|size_t|long long)$/.test(f.type)))) return;
                found.push({ node, table, fields: fields.filter((f) => f !== next[0]), next: next[0].name, buckets: buckets[0].name, ints: own.filter((f) => f !== buckets[0]).map((f) => f.name) });
            });
        });
        found.forEach((h) => recognise(h, byName, funs, tree, no));
        return found;
    }

    function recognise(h, byName, funs, tree, no) {
        const names = (s) => [...new Set([s.name].concat(s.keys.map((k) => k.replace(/^struct /, ''))))].join('|');
        const NODE = '(?:struct)?(?:' + names(h.node) + ')', TABLE = '(?:struct)?(?:' + names(h.table) + ')';
        const ofTable = (p) => p && byName(F(p, 'type').text) === h.table;
        h.roles = new Map(); h.count = null; let picked = null;
        const types = (f) => ({ key: f.stars && f.type === 'char' ? 'str' : !f.stars && /^(int|long|long long|size_t)$/.test(f.type) ? 'int' : !f.stars && /^(double|float)$/.test(f.type) ? 'float' : null });
        funs.forEach((fn) => {
            const params = named(F(fn.decl, 'parameters')).filter((p) => p.type === 'parameter_declaration' && p.text !== 'void');
            const takes = ofTable(params[0]), returns = byName(F(fn.node, 'type').text) === h.table;
            const uses = all(fn.node, 'field_expression').some((x) => F(x, 'field').text === h.buckets);
            if (!takes && !returns && !uses) return;
            if (!uses && takes) { // only the count may be read
                const t = squash(F(fn.node, 'body').text);
                if (new RegExp('^\\{(?:if\\([^;{}]*\\)return0;)?return[\\w]+(->|\\.)(' + h.ints.join('|') + ')(==0)?;\\}$').test(t)) return;
                if (all(fn.node, 'call_expression').every((c) => F(c, 'function').text === 'free')) { h.roles.set(fn.name, { kind: 'free' }); return; }
                return;
            }
            const where = () => no('a function of a hash table that does something else: ' + fn.name, fn.node);
            let text = named(F(fn.node, 'body')).map((s) => s.text).join('\n');
            const table = takes ? idOf(F(params[0], 'declarator')) : null;
            const rename = (from, to) => { if (from) text = text.replace(new RegExp('(?<![\\w.>])' + from + '(?!\\w)', 'g'), to); };
            rename(table, '§T');
            const key = params[1] ? idOf(F(params[1], 'declarator')) : null, value = params[2] ? idOf(F(params[2], 'declarator')) : null;
            rename(key, '§K'); rename(value, '§V');
            let t = squash(text);
            t = t.replace(/assert\([^;]*\);|pthread_\w+\([^;]*\);/g, '').replace(/if\((?:!§[TK]|§[TK]==NULL|!§T\|\|!§K)\)(?:return[^;{}]*;|\{return[^;{}]*;\})/g, '');
            t = t.replace(/if\((?:!(\w+)|(\w+)==NULL)\)(?:return[^;{}]*;|exit\(\w+\);|\{[^{}]*(?:exit\(\w+\)|return[^;{}]*);\})/g, '');
            // a function that builds or empties the table
            if (returns) {
                const ok = new RegExp('^' + TABLE + '\\*(\\w+)=[^;]*(?:malloc|calloc)\\([^;]*\\);(?:\\1->\\w+=(?:[^;]*calloc\\([^;]*\\)|0|\\w+);|memset\\([^;]*,0,[^;]*\\);|for\\([^{}]*\\)\\{?\\1->\\w+\\[\\w+\\]=(?:NULL|0);\\}?)*return\\1;$');
                if (!ok.test(t)) where(); h.roles.set(fn.name, { kind: 'new' }); return;
            }
            if (params.length === 1) {
                if (/^(?:for\([^{}]*\)\{?)?(?:§T->\w+\[\w+\]=(?:NULL|0);\}?|§T->\w+=(?:0|\w+);|memset\([^;]*,0,[^;]*\);)+$/.test(t) && !/free\(/.test(t)) { h.roles.set(fn.name, { kind: 'init' }); return; }
                if (all(fn.node, 'call_expression').every((c) => F(c, 'function').text === 'free') && !all(fn.node, 'return_statement').some((r) => named(r).length)) { h.roles.set(fn.name, { kind: 'free' }); return; }
                no('a hash table walked as a whole: its order is that of the buckets', fn.node);
            }
            if (!table || !key) where();
            // which bucket
            let index = null, hv = null, m = /^(?:const)?(?:unsigned(?:long|int)*|int|long(?:long)?|size_t|uint\w+)(\w+)=([^;]+);/.exec(t);
            if (m) { hv = m[1]; index = m[2]; t = t.slice(m[0].length); t = t.replace(new RegExp('\\[' + hv + '\\]', 'g'), '[§H]'); }
            else { m = new RegExp('§T->' + h.buckets + '\\[((?:[^\\[\\]])+)\\]').exec(t); if (!m) where(); index = m[1]; t = t.split('[' + index + ']').join('[§H]'); }
            if (!/§K/.test(index) || /§V/.test(index)) where();
            if (picked === null) picked = index; else if (picked !== index) no('two functions pick the bucket of a key in different ways', fn.node);
            const slot = '§T->' + h.buckets + '\\[§H\\]';
            const loop = new RegExp('^(?:for\\(' + NODE + '\\*(\\w+)=' + slot + ';\\1(?:!=NULL)?;\\1=\\1->' + h.next + '\\)|' + NODE + '\\*(\\w+)=' + slot + ';while\\(\\2(?:!=NULL)?\\))');
            m = loop.exec(t); if (!m) where();
            const e = m[1] || m[2], whileForm = !!m[2]; t = t.slice(m[0].length);
            if (whileForm) { const step = e + '=' + e + '->' + h.next + ';}'; const at = t.indexOf(step); if (t[0] !== '{' || at < 0) where(); t = t.slice(1, at) + t.slice(at + step.length); } else if (t[0] === '{') { let depth = 0, i = 0; for (; i < t.length; i++) { if (t[i] === '{') depth++; else if (t[i] === '}' && !--depth) break; } t = t.slice(1, i) + t.slice(i + 1); }
            const kf = h.fields.filter((f) => new RegExp(e + '->' + f.name + '(?!\\w)').test(t.slice(0, t.indexOf(')' , t.indexOf('§K')) + 4)))[0];
            if (!kf) where();
            const vf = h.fields.filter((f) => f !== kf)[0], k = e + '->' + kf.name;
            const keyType = types(kf).key; if (!keyType) where();
            const match = keyType === 'str' ? '(?:strcmp\\((?:' + k + ',§K|§K,' + k + ')\\)==0|!strcmp\\((?:' + k + ',§K|§K,' + k + ')\\)|0==strcmp\\((?:' + k + ',§K|§K,' + k + ')\\))' : '(?:' + k + '==§K|§K==' + k + ')';
            m = new RegExp('^if\\(' + match + '\\)(?:\\{([^{}]*)\\}|([^;{}]*;))').exec(t); if (!m) where();
            const hit = m[1] !== undefined ? m[1] : m[2], rest = t.slice(m[0].length), v = e + '->' + vf.name;
            const info = { key: kf.name, val: vf.name, keyType, valType: types(vf).key };
            if (!info.valType) where();
            if (h.key && (h.key !== info.key)) where();
            Object.assign(h, { key: info.key, val: info.val, keyType: info.keyType, valType: info.valType });
            const literal = '(-?\\d+(?:\\.\\d+)?|"(?:[^"\\\\]|\\\\.)*")';
            let r;
            if (hit === 'return' + v + ';' && (r = new RegExp('^return' + literal + ';$').exec(rest))) { h.roles.set(fn.name, { kind: 'get', fallback: r[1] }); return; }
            if (/^return(1|true);$/.test(hit) && /^return(0|false);$/.test(rest)) { h.roles.set(fn.name, { kind: 'has' }); return; }
            // change what is there, or add a new entry at the head of the chain
            let change = null;
            if (new RegExp('^' + v + '=§V;return;$').test(hit)) change = { kind: 'put' };
            else if (new RegExp('^' + v + '\\+=§V;return;$').test(hit)) change = { kind: 'add', by: '§V' };
            else if ((r = new RegExp('^(?:' + v + '\\+\\+|\\+\\+' + v + '|' + v + '\\+=1);return;$').exec(hit))) change = { kind: 'add', by: '1' };
            if (!change) where();
            m = new RegExp('^' + NODE + '\\*(\\w+)=[^;]*(?:malloc|calloc)\\([^;]*\\);').exec(rest); if (!m) where();
            const n = m[1], set = {}; let tail = rest.slice(m[0].length), s;
            while ((s = new RegExp('^' + n + '->(\\w+)=([^;]+);').exec(tail))) { set[s[1]] = s[2]; tail = tail.slice(s[0].length); }
            if (!new RegExp('^' + slot + '=' + n + ';').test(tail)) where();
            tail = tail.slice(tail.indexOf(';') + 1);
            if ((s = new RegExp('^(?:§T->(\\w+)\\+\\+|\\+\\+§T->(\\w+)|§T->(\\w+)\\+=1);').exec(tail))) { const c = s[1] || s[2] || s[3]; if (h.count && h.count !== c) where(); h.count = c; tail = tail.slice(s[0].length); }
            if (tail !== '' && tail !== 'return;') where();
            if (!(set[kf.name] === '§K' || set[kf.name] === 'strdup(§K)') || set[h.next] === undefined || !new RegExp('^' + slot + '$').test(set[h.next])) where();
            const start = set[vf.name];
            if (change.kind === 'put') { if (start !== '§V') where(); }
            else if (start === '§V') change.start = '§V'; else if (/^-?\d+$/.test(start || '')) change.start = start; else where();
            h.roles.set(fn.name, change);
        });
        if (!h.roles.size || !h.key) no('a hash table that is not used as a dictionary: ' + h.table.name);
        // anything else that reaches into the buckets or the entries would see the table's own order
        const known = (x) => { for (let p = x; p; p = p.parent) if (p.type === 'function_definition') { let d = F(p, 'declarator'); while (d && d.type !== 'function_declarator') d = F(d, 'declarator') || named(d)[0]; return h.roles.has(idOf(F(d, 'declarator'))); } return false; };
        all(tree, 'field_expression').forEach((x) => { const f = F(x, 'field').text; if ((f === h.buckets || f === h.next) && !known(x)) no('a hash table walked as a whole: its order is that of the buckets', x); });
    }

    return { find };
});
