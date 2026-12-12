// 真 Electron 的終端機裡跑 hello.exe（Wine 10 wasm，資產由本機 http 伺服器提供）。
const fa = window.fa; const R = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = new Uint8Array(await (await fetch('http://127.0.0.1:18765/hello.exe')).arrayBuffer());
const t = await fa._createTerminalForAI({ name: 'wine', initialCommand: '' });
const session = fa._resolveTerminalSession(t.id).session;
await wait(800);
const fsStore = await fa._ensureTerminalFsStore(session, await fa._ensureBashWasmLoaded());
fa._writeBytesToTerminalFs(fsStore, '/work/hello.exe', bytes);
fa.advancedSettings.terminal = Object.assign({}, fa.advancedSettings.terminal, { wineAssetsBase: 'http://127.0.0.1:18765/wine/' });
await fa._runTerminalCommand(session, 'cd /work'); await fa._runTerminalCommand(session, 'chmod +x hello.exe');
const t0 = Date.now();
const r = await fa._terminalRunCommand(session, './hello.exe', { guiTimeoutSec: 120 });
R.first = { code: r.exit_code, stdout: JSON.stringify(String(r.stdout || '')).slice(0, 200), stderr: String(r.stderr || '').slice(0, 300), ms: Date.now() - t0 };
const t1 = Date.now();
const r2 = await fa._terminalRunCommand(session, './hello.exe', { guiTimeoutSec: 120 });
R.second = { code: r2.exit_code, stdout: JSON.stringify(String(r2.stdout || '')).slice(0, 200), ms: Date.now() - t1 };
return R;
