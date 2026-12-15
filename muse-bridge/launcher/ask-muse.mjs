#!/usr/bin/env node
// Claude-side helper. Usage:
//   node ask-muse.mjs [--session NAME] [--workspace DIR] [--no-wait] [--new-chat] [--status] [--file REL]... "prompt"
// Writes workspace/.muse-bridge/inbox/<id>.json, polls outbox/<id>.json.
// With --no-wait prints the id; fetch later with: node ask-muse.mjs --collect ID
import fs from 'node:fs';
import path from 'node:path';

const a = process.argv.slice(2);
const flag = (n) => { const i = a.indexOf(n); if (i < 0) return false; a.splice(i, 1); return true; };
const opt = (n, d) => { const i = a.indexOf(n); if (i < 0) return d; const v = a[i + 1]; a.splice(i, 2); return v; };
const ws = path.resolve(opt('--workspace', process.env.MUSE_WORKSPACE || './workspace'));
const session = opt('--session', 'default');
const collect = opt('--collect', null);
const noWait = flag('--no-wait'), newChat = flag('--new-chat'), statusReq = flag('--status');
const files = []; for (let i; (i = a.indexOf('--file')) >= 0;) { files.push(a[i + 1]); a.splice(i, 2); } // workspace-relative
const root = path.join(ws, '.muse-bridge');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wait(id, timeoutMs = 360000) {
  const f = path.join(root, 'outbox', id + '.json');
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (fs.existsSync(f)) { const o = JSON.parse(fs.readFileSync(f, 'utf8')); fs.rmSync(f); return o; }
    await sleep(1000);
  }
  throw new Error('timeout');
}

if (collect) { console.log(JSON.stringify(await wait(collect, 1000).catch(() => ({ status: 'pending' })), null, 2)); process.exit(0); }
const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const req = { id, session, newChat, files, ...(statusReq ? { type: 'status' } : { prompt: a.join(' ') }) };
fs.mkdirSync(path.join(root, 'inbox'), { recursive: true });
fs.writeFileSync(path.join(root, 'inbox', id + '.json.tmp'), JSON.stringify(req));
fs.renameSync(path.join(root, 'inbox', id + '.json.tmp'), path.join(root, 'inbox', id + '.json'));
if (noWait) { console.log(id); process.exit(0); }
const o = await wait(id);
console.log(o.status === 'ok' ? (o.reply ?? o.info) + (o.files?.length ? '\n[files] ' + o.files.join(', ') : '') : `ERROR: ${o.error}`);
