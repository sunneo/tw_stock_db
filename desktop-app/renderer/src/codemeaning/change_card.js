/* 提案卡片：把 change_core 的 proposal() 排成 FaCard 規格，再把使用者的回答換成決定（純函式 UMD）。
 *   spec(proposal, hunks) → FaCard 規格     decision(result, proposal) → { action, ids, comment }
 * 沒有編譯過或沒通過的，標題和選項都寫清楚，也不預先選「套用」。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.FaChangeCard = factory(); })(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const MAX_HTML = 21000, MAX_TEXT = 3900, esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
    function rows(before, after, hunks) {
        const a = before === null ? [] : before.split(/\r?\n/), b = after.split(/\r?\n/); if (before === null) return { add: b.length, del: 0, rows: b.map((t, i) => ['+', '', i + 1, t]) };
        const hs = hunks(a, b).slice().reverse(), out = []; let i = 0, shift = 0, add = 0, del = 0;
        hs.forEach((h, k) => {
            const from = Math.max(i, h.at - 3); if (from > i) out.push(['@', '', '', '略過 ' + (from - i) + ' 行沒有改的']); for (let x = from; x < h.at; x++) out.push([' ', x + 1, x + 1 + shift, a[x]]);
            for (let x = 0; x < h.n; x++) { out.push(['-', h.at + x + 1, '', a[h.at + x]]); del++; } h.l.forEach((t, x) => { out.push(['+', '', h.at + shift + x + 1, t]); add++; });
            shift += h.l.length - h.n; i = h.at + h.n; const end = Math.min(a.length, i + 3, hs[k + 1] ? hs[k + 1].at : a.length); for (let x = i; x < end; x++) out.push([' ', x + 1, x + 1 + shift, a[x]]); i = end;
        });
        if (i < a.length && out.length) out.push(['@', '', '', '略過 ' + (a.length - i) + ' 行沒有改的']); return { rows: out, add, del };
    }
    const CSS = '<style>body{margin:0;background:#fff;color:#1f2328}pre{margin:0;font:12px/1.5 ui-monospace,Consolas,monospace;min-width:max-content}div{white-space:pre;padding:0 6px}i{display:inline-block;width:36px;color:#767d86;font-style:normal;text-align:right;margin-right:6px;user-select:none}.p{background:#e0f7e5}.m{background:#ffe9e7}.g{background:#eef2f7;color:#57606a}</style>';
    function html(r) {
        let out = CSS + '<pre>', used = out.length, shown = 0; for (const [k, x, y, t] of r.rows) { const cls = { '+': 'p', '-': 'm', '@': 'g' }[k], l = '<div' + (cls ? ' class=' + cls : '') + '><i>' + x + '</i><i>' + y + '</i>' + (k === '@' ? '⋯ ' : k + ' ') + esc(clip(t, 400)) + '</div>'; if (used + l.length > MAX_HTML) break; used += l.length; out += l; shown++; }
        const hidden = r.rows.length - shown; if (hidden) out += '<div class=g>還有 ' + hidden + ' 行放不下，沒有顯示</div>'; return { html: out + '</pre>', hidden, height: Math.min(360, 24 + shown * 18 + (hidden ? 18 : 0)) };
    }
    function spec(p, hunks) {
        const c = p.checked, bad = !c.ok, part = c.uncompiled.length > 0, q = [], info = (id, label, text) => q.push({ id, type: 'info', label, media: { text: clip(text, MAX_TEXT) } });
        const mark = (l) => (l.ok === true ? '✅ ' : l.ok === false ? '❌ ' : '⚠️ ') + l.zh;
        info('goal', '目標', p.goal.title + '\n\n依據：\n' + p.goal.needs.map((n) => '• ' + n.need + '（' + n.path + (n.line ? ':' + n.line : n.creates ? '，新檔' : '') + '）').join('\n'));
        info('checks', bad ? '檢查：沒有通過' : part ? '檢查：有檔案沒有編譯過' : '檢查：通過', c.lines.map(mark).concat(c.compiled.length ? ['編譯過：' + c.compiled.join('、')] : [], c.uncompiled.map((x) => '⚠️ 沒有編譯：' + x.path + '（' + x.why + '）'), c.pure.length ? ['不需要編譯：' + c.pure.join('、')] : [], c.old.length ? ['修改前就有的錯誤（不是這次造成）：\n' + c.old.slice(0, 5).join('\n')] : [], c.notes.map((n) => '⚠️ ' + n), c.command ? ['驗證指令：' + c.command] : []).join('\n'));
        const many = p.patches.length > 1; let left = 0;
        p.patches.slice(0, 8).forEach((x) => { info('why' + x.id, (many ? '#' + x.id + ' ' : '') + clip(x.title, 150), x.cause); x.files.forEach((f, k) => { if (q.length > 19) { left++; return; } const r = rows(f.before, f.after, hunks), h = html(r); q.push({ id: 'd' + x.id + '_' + k, type: 'info', label: clip(f.path, 130) + (f.created ? '（新檔）' : '') + '　+' + r.add + ' −' + r.del + (h.hidden ? '　⚠️ 有 ' + h.hidden + ' 行沒顯示' : ''), media: { html: h.html, height: h.height } }); }); });
        if (left || p.patches.length > 8) info('more', '還有沒顯示的修改', (left ? left + ' 個檔案的 diff 放不下。' : '') + (p.patches.length > 8 ? '還有 ' + (p.patches.length - 8) + ' 份修改。' : '') + '要看完整內容，請選「要改」並說明想先看哪一個。');
        const sure = bad ? '仍要套用（檢查沒有通過）' : part ? '仍要套用（' + c.uncompiled.length + ' 個檔案沒有編譯驗證）' : '套用，寫入檔案';
        q.push(Object.assign({ id: 'go', type: 'single', label: '要套用嗎？', required: true, options: [{ id: 'apply', label: sure }, { id: 'revise', label: '要改', extra: { kind: 'text', placeholder: '哪裡要改', required: true } }, { id: 'cancel', label: '不要' }] }, bad || part || left ? {} : { default: 'apply' }));
        if (many) q.push({ id: 'pick', type: 'multi', label: '要套用哪幾份', showIf: { q: 'go', eq: 'apply' }, minSelect: 1, required: true, options: p.patches.slice(0, 60).map((x) => ({ id: 'p' + x.id, label: '#' + x.id + ' ' + clip(x.title, 150) })), default: p.patches.slice(0, 60).map((x) => 'p' + x.id) });
        return { id: 'change', title: '修改提案' + (p.label ? '：' + clip(p.label, 120) : ''), submitLabel: '確定', questions: q };
    }
    function decision(r, p) {
        if (!r || !r.confirmed) return { action: 'cancel', ids: [], comment: '', closed: true }; const go = r.flat.go, a = r.answers.go, x = a && a.x && a.x.revise;
        return { action: go === 'apply' || go === 'revise' ? go : 'cancel', comment: go === 'revise' ? String((x && x.text) || '').trim() : '', ids: p.patches.length > 1 ? [].concat(r.flat.pick || []).map((i) => Number(String(i).slice(1))) : p.patches.map((i) => i.id) };
    }
    return { spec, decision, rows, html };
});
