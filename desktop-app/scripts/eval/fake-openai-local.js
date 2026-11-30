#!/usr/bin/env node
// 本機假的 OpenAI 相容伺服器（只給評估用，驗證「線上 AI」的接線；不是真線上服務）。
// POST /v1/chat/completions → 讀提示裡的「X. 選項」列，回傳含「語言模型」的那個字母（一致的假 AI）。
// GET /log → 目前收到的請求（提示開頭與回覆），讓評估檔確認真的有打到這裡。
// 用法：node scripts/eval/fake-openai-local.js [埠，預設 18901]
const http = require('http');
const port = parseInt(process.argv[2], 10) || 18901;
const log = [];
function reply(prompt) {
    const opts = []; const re = /(^|\n)([A-Z])\. ([^\n]+?)(?=\n|$)/g; let m;
    while ((m = re.exec(prompt || '')) !== null) opts.push({ letter: m[2], text: m[3] });
    const t = opts.find((o) => /語言模型/.test(o.text)) || opts[0];
    return t ? t.letter : 'A';
}
const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'content-type,authorization');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && req.url === '/log') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(log)); }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
            let body = {}; try { body = JSON.parse(raw); } catch (_) { /* */ }
            const user = (body.messages || []).map((m) => m.content).join('\n');
            const out = reply(user);
            // content 保留整段 user 內容（逐字），roles 讓評估檔確認沒有 system 訊息
            log.push({ auth: String((req.headers.authorization || '')).slice(0, 12), model: body.model, roles: (body.messages || []).map((m) => m.role), content: user, promptHead: user.slice(0, 160), promptLen: user.length, reply: out });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ id: 'fake-' + log.length, object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: out } }] }));
        });
        return;
    }
    res.writeHead(404); res.end('not found');
});
server.listen(port, '127.0.0.1', () => console.log('fake-openai-local listening on 127.0.0.1:' + port));
