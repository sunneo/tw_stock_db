// 網頁版（https 頁面）連 http:// 或私有／內網位址：不預先擋死（使用者可在 Chrome 網站設定允許），照常送出請求；
// 只有請求失敗時才換成一句人話（列三條出路），原始錯誤只進診斷。桌面版與 localhost 行為不變。
// 直接從 renderer/src/floating-assistant.js 取出相關程式，用假的 window／fetch 測。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'src', 'floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n'); // Windows 檢出是 CRLF，找結尾標記以 LF 為準
const a = src.indexOf('const FA_RESTRICTED_MSG');
const b = src.indexOf('const FaLlm = {', a);
assert.ok(a >= 0 && b > a, 'restricted-target helpers not found in floating-assistant.js');
const fl = src.indexOf('const FaLlm = {', a);
const flEnd = src.indexOf('\n};\n', fl) + 3;
assert.ok(flEnd > fl, 'FaLlm literal end not found');

// 把 helpers 與 FaLlm 放進同一個函式作用域，window／location 由測試注入
function load(win) {
  const code = src.slice(a, flEnd) + '\nreturn { FaLlm, faNetworkFailure, faIsRestrictedTarget, FA_RESTRICTED_MSG, faRestrictedFails, faRestrictedHost, faTransient, faIsTransientError, faTransientFromNetwork, faBenchAbort, faIsBenchAbort, FA_BENCH_LIMITS, faRaceDeadline, faTemporaryTimeout };';
  return new Function('window', 'location', 'URL', code)(win, win.location, URL);
}
function makeWin(href, extra) {
  const diags = [];
  const win = Object.assign({ location: { protocol: new URL(href).protocol, href }, FaTrainingFeedback: { serviceDiag: (raw, human) => diags.push({ raw, human }) } }, extra || {});
  win.diags = diags;
  return win;
}
const body = (model) => JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] });
const HOST = { advancedSettings: { weakModelShell: false, offlineLlmFallback: false, offlineMode: false }, _getModelRows: () => [] };
const RESTRICTED_URL = 'http://172.17.32.50:8084/chat/completions';
const RAW = /Failed to fetch|ERR_FAILED|coi-serviceworker|TypeError/;

const tests = [];
function t(name, fn) { tests.push({ name, fn }); }

// ── 判斷 ──
t('https page + http non-local target is restricted (request is still allowed to try)', () => {
  const L = load(makeWin('https://sunneo.github.io/tw_stock_db/web/'));
  assert.strictEqual(L.faIsRestrictedTarget(RESTRICTED_URL), true);
});
t('https page + private/intranet https targets are restricted', () => {
  const L = load(makeWin('https://sunneo.github.io/tw_stock_db/web/'));
  for (const u of ['https://10.1.2.3:8084/v1', 'https://172.31.0.1/x', 'https://192.168.1.9/x', 'https://ollama.local/x']) assert.strictEqual(L.faIsRestrictedTarget(u), true, u);
  for (const u of ['https://172.32.0.1/x', 'https://8.8.8.8/x', 'https://api.example.com/x']) assert.strictEqual(L.faIsRestrictedTarget(u), false, u);
});
t('https page + http://localhost / 127.0.0.1 / [::1] not restricted', () => {
  const L = load(makeWin('https://sunneo.github.io/tw_stock_db/web/'));
  for (const u of ['http://localhost:8084/x', 'http://127.0.0.1:8084/x', 'http://[::1]:8084/x']) assert.strictEqual(L.faIsRestrictedTarget(u), false, u);
});
t('desktop (desktopAPI present) never restricted', () => {
  const L = load(makeWin('https://sunneo.github.io/tw_stock_db/web/', { desktopAPI: {} }));
  assert.strictEqual(L.faIsRestrictedTarget(RESTRICTED_URL), false);
});
t('http page is not restricted', () => {
  const L = load(makeWin('http://localhost:8080/'));
  assert.strictEqual(L.faIsRestrictedTarget(RESTRICTED_URL), false);
});

// ── 請求行為：真的送出（假 fetch 記錄呼叫次數）──
t('https page + http intranet: request IS sent (call count 1); failure becomes three-way human message, no raw text', async () => {
  const win = makeWin('https://sunneo.github.io/tw_stock_db/web/');
  const L = load(win);
  let calls = 0;
  L.FaLlm.host = HOST;
  L.FaLlm.realFetch = async () => { calls++; throw new TypeError('Failed to fetch'); };
  let err = null;
  try { await L.FaLlm.fetch(RESTRICTED_URL, { body: body('m') }); } catch (e) { err = e; }
  assert.strictEqual(calls, 1, 'request must be sent exactly once');
  assert.ok(err, 'failure must surface');
  assert.strictEqual(err.message, L.FA_RESTRICTED_MSG);
  assert.ok(err.message.includes('①') && err.message.includes('②') && err.message.includes('③'), 'three ways out listed');
  assert.ok(err.message.includes('網站設定') && err.message.includes('不安全的內容') && err.message.includes('區域網路存取'));
  assert.ok(err.message.includes('Access-Control-Allow-Private-Network: true') && err.message.includes('改用桌面版'));
  assert.ok(!RAW.test(err.message), 'raw browser text must not reach the user');
  assert.strictEqual(win.diags.length, 1, 'raw error recorded in diagnostics');
  assert.ok(/Failed to fetch/.test(win.diags[0].raw));
  assert.strictEqual(win.diags[0].human, L.FA_RESTRICTED_MSG);
});
t('https page + http intranet: successful response (fake 200) is returned normally', async () => {
  const win = makeWin('https://sunneo.github.io/tw_stock_db/web/');
  const L = load(win);
  let calls = 0;
  const ok = { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) };
  L.FaLlm.host = HOST;
  L.FaLlm.realFetch = async () => { calls++; return ok; };
  const res = await L.FaLlm.fetch(RESTRICTED_URL, { body: body('m') });
  assert.strictEqual(calls, 1);
  assert.strictEqual(res, ok, 'response returned as-is');
  assert.strictEqual(win.diags.length, 0, 'no diagnostics on success');
});
t('desktop: raw network error passes through unchanged (no rewrite)', async () => {
  const win = makeWin('https://sunneo.github.io/tw_stock_db/web/', { desktopAPI: {} });
  const L = load(win);
  const orig = new TypeError('Failed to fetch');
  L.FaLlm.host = HOST;
  L.FaLlm.realFetch = async () => { throw orig; };
  let err = null; try { await L.FaLlm.fetch(RESTRICTED_URL, { body: body('m') }); } catch (e) { err = e; }
  assert.strictEqual(err, orig);
  assert.strictEqual(win.diags.length, 0);
});
t('localhost target on https page: raw error passes through unchanged', async () => {
  const win = makeWin('https://sunneo.github.io/tw_stock_db/web/');
  const L = load(win);
  const orig = new TypeError('Failed to fetch');
  L.FaLlm.host = HOST;
  L.FaLlm.realFetch = async () => { throw orig; };
  let err = null; try { await L.FaLlm.fetch('http://localhost:8084/chat/completions', { body: body('m') }); } catch (e) { err = e; }
  assert.strictEqual(err, orig);
});
t('failures are counted per host (benchmark uses this to tell restriction failures apart)', async () => {
  const win = makeWin('https://sunneo.github.io/tw_stock_db/web/');
  const L = load(win);
  L.FaLlm.host = HOST;
  L.FaLlm.realFetch = async () => { throw new TypeError('Failed to fetch'); };
  const before = L.faRestrictedFails['172.17.32.50:8084'] || 0;
  try { await L.FaLlm.fetch(RESTRICTED_URL, { body: body('m') }); } catch (_) { /* expected */ }
  assert.strictEqual((L.faRestrictedFails['172.17.32.50:8084'] || 0) - before, 1);
});

// ── benchmark：不在請求前標「無法測試」，照測；失敗才標「連線失敗」，其他列照測 ──
function extractBenchmark() {
  const i = src.indexOf('async _benchmarkModelRow(rowId) {');
  const end = src.indexOf('\n    }\n', i) + '\n    }\n'.length;
  assert.ok(i > 0 && end > i, 'benchmark method not found');
  return src.slice(i, end);
}
function makeBenchThis(L, rows, probeFor) {
  const logs = [];
  const obj = {
    _getModelRows: () => rows,
    _resolveModelRowConfig: (row) => row.cfg,
    _renderModelRowsList() {}, _saveAdvancedSettings() {}, _saveNativeToolSupportCache() {},
    _loadNativeToolSupportCache: () => ({}), _nativeProbeCacheKey: (u, m) => u + '|' + m,
    _log: (m) => logs.push(m),
    _probeNativeToolSupport: async (k, u, m) => probeFor(u, m, 'tool'),
    _probeVisionSupport: async (k, u, m) => probeFor(u, m, 'vision'),
  };
  return { obj, logs };
}
const benchSrc = extractBenchmark();
function benchFn(L) { const keys = Object.keys(L); return new Function(...keys, 'return ({ ' + benchSrc + ' })._benchmarkModelRow;')(...keys.map((k) => L[k])); }
t('benchmark: restricted model is NOT pre-marked; probe is sent; failure marks 連線失敗 and does not write "unsupported"', async () => {
  const win = makeWin('https://sunneo.github.io/tw_stock_db/web/');
  const L = load(win);
  const row = { id: 'r1', cfg: { apiKey: 'k', apiUrl: RESTRICTED_URL, apiModel: 'm1' } };
  let probes = 0;
  const { obj } = makeBenchThis(L, [row], () => { probes++; throw L.faTransient('連線失敗（瀏覽器限制，見上方出路）'); });
  const fn = benchFn(L);
  await fn.call(Object.assign(obj, { _getModelRows: () => [row] }), 'r1');
  assert.strictEqual(probes, 2, 'tool and vision probes sent (not skipped)');
  assert.strictEqual(row.abilityTags.unavailable, '連線失敗（瀏覽器限制，見上方出路）');
  assert.strictEqual(row.abilityTags.toolCall, undefined, 'no false written');
  assert.ok(!row.abilityTags.testing, 'no stuck testing flag');
  assert.ok(!row.abilityTags.mixedContent && !row.abilityTags.privateNet, 'no pre-block marker');
});
t('benchmark: with one restricted model, the other model is still tested and gets real results', async () => {
  const win = makeWin('https://sunneo.github.io/tw_stock_db/web/');
  const L = load(win);
  const bad = { id: 'bad', cfg: { apiKey: 'k', apiUrl: RESTRICTED_URL, apiModel: 'bad' } };
  const good = { id: 'good', cfg: { apiKey: 'k', apiUrl: 'https://api.example.com/v1/chat/completions', apiModel: 'good' } };
  const probed = [];
  const { obj } = makeBenchThis(L, [bad, good], (u, m, kind) => {
    probed.push(m + ':' + kind);
    if (m === 'bad') throw L.faTransient('連線失敗（瀏覽器限制，見上方出路）');
    return kind === 'tool';
  });
  const fn = benchFn(L);
  const ctx = Object.assign(obj, { _getModelRows: () => [bad, good] });
  await fn.call(ctx, 'bad');
  await fn.call(ctx, 'good');
  assert.deepStrictEqual(probed.sort(), ['bad:tool', 'bad:vision', 'good:tool', 'good:vision']);
  assert.ok(/瀏覽器限制/.test(bad.abilityTags.unavailable));
  assert.strictEqual(good.abilityTags.toolCall, true);
  assert.strictEqual(good.abilityTags.unavailable, undefined);
});
t('wire-up: FaLlm network failure goes through faNetworkFailure; no pre-block left in fetch or probes', () => {
  assert.ok(src.includes('throw faNetworkFailure(netErr, u, window,'));
  assert.ok(!/faIsMixedContentBlocked|faIsPrivateNetworkTarget|FA_MIXED_CONTENT_MSG|FA_PRIVATE_NET_MSG/.test(src), 'old pre-block helpers removed');
  assert.ok(src.includes("(row.abilityTags && row.abilityTags.unavailable) ? row.abilityTags.unavailable"));
});

(async () => {
  let n = 0;
  for (const x of tests) { await x.fn(); n++; console.log('ok', x.name); }
  console.log(`mixed-content-guard: ${n}/${tests.length} passed`);
})().catch((e) => { console.error('FAIL', e && e.message); process.exit(1); });
