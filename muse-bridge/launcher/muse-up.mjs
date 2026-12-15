#!/usr/bin/env node
// One-click launcher. Usage: node muse-up.mjs [up|down|status|logs]
// Env: MUSE_WORKSPACE (default ./workspace)
import { spawnSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cmd = process.argv[2] || 'up';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dc = (...args) => spawnSync('docker', ['compose', ...args], { cwd: dir, stdio: 'inherit' });
const sh = (c) => { try { return execSync(c, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const open = (u) => spawnSync(process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open',
  process.platform === 'win32' ? ['/c', 'start', '', u] : [u], { stdio: 'ignore' });

if (cmd === 'down') process.exit(dc('down').status ?? 0);
if (cmd === 'logs') process.exit(dc('logs', '-f', '--tail', '100').status ?? 0);
if (cmd === 'status') {
  console.log(sh('docker exec muse-bridge cat /workspace/.muse-bridge/status.json') || 'not running');
  process.exit(0);
}

if (!sh('docker version --format "{{.Server.Version}}"')) { console.error('Docker is not running.'); process.exit(1); }
const ws = path.resolve(process.env.MUSE_WORKSPACE || path.join(dir, 'workspace'));
fs.mkdirSync(ws, { recursive: true });
process.env.MUSE_WORKSPACE = ws;
console.log('workspace (bind-mounted into container as /workspace):', ws);

if (dc('up', '-d', '--build').status !== 0) process.exit(1);

// 1) noVNC desktop for the one-time muse.ai login (Firefox inside the container; cookies then exported to muse-cli)
const vnc = 'http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale';
console.log('Muse login desktop:', vnc, '(only needed while status says need-login)');
if (!sh('docker exec muse-bridge cat /workspace/.muse-bridge/status.json').includes('"ready"')) open(vnc);

// 2) wait for bridge
for (let i = 0; i < 400; i++) {
  const s = sh('docker exec muse-bridge cat /workspace/.muse-bridge/status.json');
  if (s.includes('"ready"')) { console.log('Bridge ready.\nAsk:  node launcher/ask-muse.mjs --workspace "' + ws + '" "hello"'); process.exit(0); }
  await sleep(1500);
}
console.error('Bridge did not become ready; run: node launcher/muse-up.mjs logs');
process.exit(1);
