// 模型設定的 Benchmark／工具支援探測：暫時性失敗（5xx／429／逾時／連線錯誤）不是「不支援」。
// 直接從 renderer/src/floating-assistant.js 取出相關方法，用假的 this／假的 fetch 測；不啟動任何視窗。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'src', 'floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n'); // Windows 檢出是 CRLF，找結尾標記以 LF 為準

function sliceFrom(start, endMarker) {
  const i = src.indexOf(start);
  if (i < 0) throw new Error('marker not found: ' + start.slice(0, 60));
  const j = src.indexOf(endMarker, i);
  if (j < 0) throw new Error('end not found: ' + endMarker);
  return src.slice(i, j + endMarker.length);
}
// 頂層區塊：傳輸層 helper＋FaLlm、FaAgentModel（IIFE）、PRESET 表
const helperStart = src.indexOf('const FA_RESTRICTED_MSG');
const flStart = src.indexOf('const FaLlm = {', helperStart);
const flEnd = src.indexOf('\n};\n', flStart) + 4;
const HELPERS_AND_FALLM = src.slice(helperStart, flEnd);
const TOP2 = [HELPERS_AND_FALLM, sliceFrom('const FaAgentModel = (function () {', '\n})();\n'), sliceFrom('const PRESET_MODEL_TOOLCALL_SUPPORT = {', '\n};\n')].join('\n');

const EXPORTS = 'return { FaLlm, faNetworkFailure, faRestrictedFails, faRestrictedHost, faTransient, faTransientFromStatus, faTransientFromNetwork, faIsTransientError, faBenchAbort, faIsBenchAbort, faReportDiag, FaAgentModel, PRESET_MODEL_TOOLCALL_SUPPORT, FA_RESTRICTED_MSG, FA_BENCH_LIMITS, faRaceDeadline, faReadJsonResponse, faReadStreamChunk, faTemporaryBadBody, faTemporaryTimeout };';

function load(win) {
  const doc = win.document || {};
  const code = TOP2 + '\n' + EXPORTS;
  const out = new Function('window', 'location', 'URL', 'document', code)(win, win.location, URL, doc);
  // 假的 fetch 回應若只有 json()，補上 text()（真正的 Response 兩者都有；讀取路徑只用 text()）
  const adapt = (fn) => async (u, init) => {
    const r = await fn(u, init);
    if (r && typeof r.text !== 'function' && typeof r.json === 'function') { const j = r.json; r.text = async () => JSON.stringify(await j()); }
    return r;
  };
  let rf = null;
  Object.defineProperty(out.FaLlm, 'realFetch', { configurable: true, enumerable: true, get() { return rf; }, set(fn) { rf = typeof fn === 'function' ? adapt(fn) : fn; } });
  return Object.assign({}, out, { window: win, document: doc });
}

// 取出一個類別方法的原始碼（method 縮排 4 格，結束於下一個 "\n    }\n"）
function methodSrc(name) {
  const re = new RegExp('\\n    (async )?' + name + '\\(');
  const m = re.exec(src);
  if (!m) throw new Error('method not found: ' + name);
  const start = m.index + 1;
  const end = src.indexOf('\n    }\n', start) + '\n    }\n'.length;
  return src.slice(start, end);
}
// 把方法編成物件上的方法；this 由呼叫端決定（.call(self, ...)）
function compile(L, names) {
  const keys = Object.keys(L);
  const body = 'return {\n' + names.map(methodSrc).join(',\n') + '\n};';
  return new Function(...keys, body)(...keys.map((k) => L[k]));
}
// 假的 this：未明確給的方法一律是 no-op（不會偷偷去打真的 API）
const FLAG_KEYS = new Set(['_benchStop', '_benchDeadline', '_visionProbeMemo', '_benchmarkCapturedExport', '_amBenching', '_amStop', '_coluBenchBusy', 'stopRequested', '_lastProbeServed', 'messages', 'advancedSettings', '__summary', 'benchmarkModelCapMs', '_benchStop', '_benchAbortReason', '_benchController']);
function fakeSelf(base) {
  return new Proxy(base, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'string' && !FLAG_KEYS.has(k)) return () => undefined;
      return undefined;
    },
  });
}
function win(href) {
  const diags = [];
  const w = { location: { protocol: new URL(href || 'https://sunneo.github.io/tw_stock_db/web/').protocol, href: href || 'https://sunneo.github.io/tw_stock_db/web/' }, FaTrainingFeedback: { serviceDiag: (raw, human) => diags.push({ raw, human }) }, confirm: () => true };
  w.diags = diags;
  w.document = { getElementById: () => null };
  return w;
}
const body = (model) => JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] });

const tests = [];
function t(name, fn) { tests.push({ name, fn }); }

// ── 1. 暫時性分類 ──
t('transient status: 5xx, 429, 408 are transient with a human reason; 200/401/404 are not', () => {
  const L = load(win());
  const s503 = L.faTransientFromStatus(503);
  assert.strictEqual(s503.name, 'FaTransient');
  assert.ok(s503.reason.includes('503') && s503.reason.includes('稍後再測'), s503.reason);
  assert.ok(L.faTransientFromStatus(500) && L.faTransientFromStatus(599));
  assert.ok(/429/.test(L.faTransientFromStatus(429).reason));
  assert.ok(L.faTransientFromStatus(408));
  for (const st of [200, 401, 403, 404]) assert.strictEqual(L.faTransientFromStatus(st), null, 'status ' + st);
});
t('transient network: TypeError, AbortError, restricted network are transient; other errors are not', () => {
  const L = load(win());
  assert.ok(/連線錯誤/.test(L.faTransientFromNetwork(new TypeError('Failed to fetch')).reason));
  assert.ok(/逾時/.test(L.faTransientFromNetwork(Object.assign(new Error('x'), { name: 'AbortError' })).reason));
  assert.ok(/瀏覽器限制/.test(L.faTransientFromNetwork(Object.assign(new Error('x'), { name: 'FaRestrictedNetwork' })).reason));
  assert.strictEqual(L.faTransientFromNetwork(new Error('bad json')), null);
});

// ── 2. 探測：暫時性失敗丟出 FaTransient；真正的「不支援」仍是 false ──
const NATIVE = ['_probeNativeToolSupport'];
function nativeSelf() {
  return fakeSelf({
    advancedSettings: { toolCallMode: 'auto' },
    _createAbortController: () => new AbortController(),
    _getModelCards: () => ({}),
    _getApiConfig: () => ({ apiUrl: 'http://x', apiKey: 'k' }),
    _isOpenRouter: () => false,
    _log() {},
  });
}
t('native probe: HTTP 503 throws FaTransient (not false); the request is marked __faBench', async () => {
  let seen = null;
  const w = win('http://localhost:8080/');
  const L = load(w);
  L.FaLlm.realFetch = async (u, init) => { seen = { u, init }; return { ok: false, status: 503, json: async () => ({}) }; };
  const obj = compile(L, NATIVE);
  let err = null;
  try { await obj._probeNativeToolSupport.call(nativeSelf(), 'k', 'http://x', 'm'); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaTransient', 'expected transient, got ' + (err && err.name));
  assert.ok(/503/.test(err.reason));
  assert.ok(seen && seen.init && seen.init.__faBench === undefined, 'bench flag stripped before real fetch');
});
t('native probe: network TypeError throws FaTransient; 404 is still a definite false', async () => {
  const L = load(win('http://localhost:8080/'));
  const obj = compile(L, NATIVE);
  L.FaLlm.realFetch = async () => { throw new TypeError('Failed to fetch'); };
  let err = null;
  try { await obj._probeNativeToolSupport.call(nativeSelf(), 'k', 'http://x', 'm'); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaTransient' && /連線錯誤/.test(err.reason));
  L.FaLlm.realFetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  assert.strictEqual(await obj._probeNativeToolSupport.call(nativeSelf(), 'k', 'http://x', 'm'), false);
});
t('native probe: a real tool_calls answer is true', async () => {
  const L = load(win('http://localhost:8080/'));
  const obj = compile(L, NATIVE);
  L.FaLlm.realFetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { tool_calls: [{ id: '1' }] } }] }) });
  assert.strictEqual(await obj._probeNativeToolSupport.call(nativeSelf(), 'k', 'http://x', 'm'), true);
});
t('vision probe: HTTP 503 throws FaTransient, not false', async () => {
  const L = load(win('http://localhost:8080/'));
  const obj = compile(L, ['_probeVisionSupport']);
  L.FaLlm.realFetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const self = fakeSelf({ _createAbortController: () => new AbortController(), _generateTestColorImageDataUrl: () => 'data:image/png;base64,AAAA', _isOpenRouter: () => false, _log() {} });
  let err = null;
  try { await obj._probeVisionSupport.call(self, 'k', 'http://x', 'm'); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaTransient' && /503/.test(err.reason));
});

// ── 3. 快取：暫時性失敗不寫快取；沒有自動清；重新探測只清該模型 ──
function ensureSelf(probe) {
  return fakeSelf({
    _nativeToolSupportCache: {},
    _loadNativeToolSupportCache: () => ({}),
    _nativeProbeCacheKey: (u, m) => u + '|' + m,
    _saveNativeToolSupportCache() {},
    _probeNativeToolSupport: probe,
    _log() {},
  });
}
t('ensure: transient probe failure throws and writes NOTHING to the cache', async () => {
  const L = load(win());
  const obj = compile(L, ['_ensureNativeToolSupportProbed']);
  const self = ensureSelf(async () => { throw L.faTransient('服務暫時無法使用（503），稍後再測', 503); });
  let err = null;
  try { await obj._ensureNativeToolSupportProbed.call(self, 'k', 'http://x', 'mm'); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaTransient');
  assert.deepStrictEqual(self._nativeToolSupportCache, {}, 'cache must stay empty');
});
t('ensure: a definite false is still cached (only transient failures are excluded)', async () => {
  const L = load(win());
  const obj = compile(L, ['_ensureNativeToolSupportProbed']);
  const self = ensureSelf(async () => false);
  assert.strictEqual(await obj._ensureNativeToolSupportProbed.call(self, 'k', 'http://x', 'mm'), false);
  assert.strictEqual(self._nativeToolSupportCache['http://x|mm'], false);
});
t('existing false in cache is NOT auto-cleared: ensure returns it without probing', async () => {
  const L = load(win());
  const obj = compile(L, ['_ensureNativeToolSupportProbed']);
  let probes = 0;
  const self = ensureSelf(async () => { probes++; return true; });
  self._nativeToolSupportCache['http://x|mm'] = false;
  assert.strictEqual(await obj._ensureNativeToolSupportProbed.call(self, 'k', 'http://x', 'mm'), false);
  assert.strictEqual(probes, 0);
});
t('re-probe button clears only that model cache, then re-tests it', async () => {
  const L = load(win());
  const obj = compile(L, ['_reprobeModelRow', '_benchmarkModelRow']);
  const row = { id: 'r1', cfg: { apiKey: 'k', apiUrl: 'http://x', apiModel: 'mm' } };
  const other = 'http://x|other';
  const cache = { 'http://x|mm': false, [other]: false };
  const self = fakeSelf({
    _benchmarkModelRow: obj._benchmarkModelRow,
    _getModelRows: () => [row],
    _resolveModelRowConfig: (r) => r.cfg,
    _nativeToolSupportCache: cache,
    _loadNativeToolSupportCache: () => ({}),
    _nativeProbeCacheKey: (u, m) => u + '|' + m,
    _saveNativeToolSupportCache() {},
    _renderModelRowsList() {}, _saveAdvancedSettings() {}, _log() {},
    _probeNativeToolSupport: async () => true,
    _probeVisionSupport: async () => false,
  });
  await obj._reprobeModelRow.call(self, 'r1');
  assert.strictEqual(cache['http://x|mm'], true, 're-tested and stored');
  assert.strictEqual(cache[other], false, 'other models untouched');
  assert.strictEqual(row.abilityTags.toolCall, true);
});

// ── 4. 模型列 Benchmark：暫時失敗 → unavailable＋原因，不寫 toolCall/vision=false，不寫快取 ──
t('benchmark row: transient failure sets abilityTags.unavailable with reason; no false written; cache untouched', async () => {
  const L = load(win());
  const obj = compile(L, ['_benchmarkModelRow']);
  const row = { id: 'r1', abilityTags: { toolCall: true, vision: true, testedAt: 1 }, cfg: { apiKey: 'k', apiUrl: 'http://x', apiModel: 'mm' } };
  const cache = {};
  const self = fakeSelf({
    _getModelRows: () => [row],
    _resolveModelRowConfig: (r) => r.cfg,
    _renderModelRowsList() {}, _saveAdvancedSettings() {}, _log() {},
    _nativeToolSupportCache: cache,
    _loadNativeToolSupportCache: () => ({}),
    _nativeProbeCacheKey: (u, m) => u + '|' + m,
    _saveNativeToolSupportCache() {},
    _probeNativeToolSupport: async () => { throw L.faTransient('服務暫時無法使用（503），稍後再測', 503); },
    _probeVisionSupport: async () => false,
  });
  await obj._benchmarkModelRow.call(self, 'r1');
  assert.ok(/503/.test(row.abilityTags.unavailable), row.abilityTags.unavailable);
  assert.strictEqual(row.abilityTags.testing, undefined);
  assert.strictEqual(row.abilityTags.toolCall, true, 'earlier result kept, not overwritten with false');
  assert.deepStrictEqual(cache, {}, 'no cache write');
});
t('benchmark row render: unavailable text is shown instead of 不支援', () => {
  assert.ok(src.includes("(row.abilityTags && row.abilityTags.unavailable) ? row.abilityTags.unavailable"));
  assert.ok(src.includes('ai-model-row-reprobe-btn'), 're-probe button rendered');
});

// ── 5. Benchmark 三項測試：暫時失敗中止整個模型、未計分、不寫模型卡 ──
t('handler: test1 transient aborts the model: tests 2/3 never run, no model card, message says 未計分', async () => {
  const L = load(win());
  const obj = compile(L, ['_handleBenchmarkModelCommand', '_benchStepRace']);
  const calls = { t2: 0, t3: 0, card: 0 };
  const self = fakeSelf({
    _benchStepRace: obj._benchStepRace,
    messages: [],
    _getApiConfig: () => ({ apiUrl: 'http://x', apiKey: 'k' }),
    _ensureNativeToolSupportProbed: async () => false,
    _benchmarkTest1: async () => { throw L.faTransient('服務暫時無法使用（503），稍後再測', 503); },
    _benchmarkTest2: async () => { calls.t2++; return { score: 1 }; },
    _benchmarkTest3Attempt: async () => { calls.t3++; return { score: 1 }; },
    _saveModelCard: () => { calls.card++; },
    _persistChatHistory() {}, _renderMessageHistory() {}, _escapeHtml: (s) => s, _log() {},
    generateAndDeliverFile: async () => {},
  });
  await obj._handleBenchmarkModelCommand.call(self, 'model-x');
  assert.strictEqual(calls.t2, 0); assert.strictEqual(calls.t3, 0); assert.strictEqual(calls.card, 0);
  const msg = self.messages[self.messages.length - 1].content;
  assert.ok(msg.includes('未計分') && msg.includes('503'), msg);
  assert.ok(!/總分/.test(msg), 'no score reported');
});
t('handler: per-model time cap defaults to 3 minutes and is set for the run', async () => {
  const L = load(win());
  const obj = compile(L, ['_handleBenchmarkModelCommand', '_benchStepRace']);
  let remaining = null;
  const self = fakeSelf({
    _benchStepRace: obj._benchStepRace,
    messages: [], _getApiConfig: () => ({ apiUrl: 'http://x', apiKey: 'k' }),
    _ensureNativeToolSupportProbed: async () => false,
    _benchmarkTest1: async function () { remaining = this._benchDeadline - Date.now(); throw L.faBenchAbort('FaBenchStop', '使用者已停止，未計分'); },
    _persistChatHistory() {}, _renderMessageHistory() {}, _escapeHtml: (s) => s, _log() {},
    generateAndDeliverFile: async () => {},
  });
  await obj._handleBenchmarkModelCommand.call(self, 'model-x');
  assert.ok(remaining > 179000 && remaining <= 180000, 'deadline ~180s away, got ' + remaining);
  assert.strictEqual(self._benchDeadline, 0, 'cleared after the run');
  assert.strictEqual(self._benchStop, false, 'stop flag reset after the run');
  assert.ok(self.messages[0].content.includes('使用者已停止'));
});
t('runTurn: HTTP 5xx throws FaTransient (not recorded as an answer); stop flag and cap throw before any request', async () => {
  const L = load(win());
  const obj = compile(L, ['_benchmarkRunTurn']);
  let reqs = 0;
  L.FaLlm.realFetch = async () => { reqs++; return { ok: false, status: 503, text: async () => 'busy', json: async () => ({}) }; };
  const base = {
    _getFinalSystemPrompt: () => 'sys', _buildSamplingParamsBody: () => ({}), _getGenerationSettings: () => ({ maxOutputTokens: 100 }),
    _buildStopParamBody: () => ({}), _createAbortController: () => new AbortController(), _isStopParamRejected: () => false,
    _disableStopParam: () => false, _log() {},
  };
  const self = fakeSelf(base);
  let err = null;
  try { await obj._benchmarkRunTurn.call(self, 'k', 'http://x', 'mm', false, 'hi', 3, 60000, () => {}); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaTransient' && /503/.test(err.reason), 'transient expected');
  const stopSelf = fakeSelf(Object.assign({}, base, { _benchStop: true }));
  reqs = 0; err = null;
  try { await obj._benchmarkRunTurn.call(stopSelf, 'k', 'http://x', 'mm', false, 'hi', 3, 60000, () => {}); } catch (e) { err = e; }
  assert.strictEqual(err && err.name, 'FaBenchStop'); assert.strictEqual(reqs, 0);
  const capSelf = fakeSelf(Object.assign({}, base, { _benchDeadline: Date.now() - 1 }));
  err = null;
  try { await obj._benchmarkRunTurn.call(capSelf, 'k', 'http://x', 'mm', false, 'hi', 3, 60000, () => {}); } catch (e) { err = e; }
  assert.strictEqual(err && err.name, 'FaBenchCap'); assert.strictEqual(reqs, 0);
});

// ── 6. Agent 模型自動測速：暫時失敗跳過、列出「暫時無法使用」、不計分，繼續下一個 ──
t('agent bench: a transient model is skipped and listed as 暫時無法使用, the next model still runs', async () => {
  const L = load(win());
  const obj = compile(L, ['_agentModelBench', '_benchStepRace']);
  const rows = [
    { id: 'a', modelName: 'model-a', apiUrl: 'http://x', apiKey: 'k', enabled: true, abilityTags: {} },
    { id: 'b', modelName: 'model-b', apiUrl: 'http://x', apiKey: 'k', enabled: true, abilityTags: {} },
  ];
  const cards = {};
  const sent = [];
  const self = fakeSelf({
    _benchStepRace: obj._benchStepRace,
    _getModelRows: () => rows,
    _getModelCards: () => cards,
    _resolveModelRowConfig: (r) => ({ apiKey: r.apiKey, apiUrl: r.apiUrl, apiModel: r.modelName }),
    _ensureNativeToolSupportProbed: async () => false,
    _benchmarkTest1: async (k, u, m) => { sent.push(m); if (m === 'model-a') throw L.faTransient('服務暫時無法使用（503），稍後再測', 503); return { score: 80, elapsedMs: 1 }; },
    _benchmarkTest2: async (k, u, m) => { sent.push('t2:' + m); return { score: 70 }; },
    _agentModelAuto: (msg) => { self.__summary = msg; },
    _agentModelRender() {}, _amSet() {}, _amSave() {}, _saveModelCards() {}, _log() {},
  });
  await obj._agentModelBench.call(self);
  assert.ok(sent.includes('model-b') && sent.includes('t2:model-b'), 'next model tested');
  assert.ok(self.__summary && self.__summary.includes('暫時無法使用') && self.__summary.includes('model-a'), self.__summary);
  assert.ok(!cards['model-a'], 'skipped model gets no score');
});

// ── 7. Benchmark 路徑不呼叫 CoLU 接線題或離線橋接 ──
t('benchmark path: only the named model is requested; offline bridge, weak shell, CoLU and fallbacks are never called', async () => {
  const L = load(win('https://sunneo.github.io/tw_stock_db/web/'));
  L.FaLlm.host = { advancedSettings: { offlineMode: true, weakModelShell: true, offlineLlmFallback: true, toolCallMode: 'auto' }, _getModelRows: () => [{ modelName: 'mm', coluProfile: { advice: 'guided' } }] };
  const spies = { offline: 0, weak: 0, say: 0, colu: 0, bridge: 0 };
  L.FaLlm.offlineResponse = async () => { spies.offline++; return null; };
  L.FaLlm.weakShell = async () => { spies.weak++; return null; };
  L.FaLlm.say = () => { spies.say++; };
  const urls = [];
  L.FaLlm.realFetch = async (u, init) => { urls.push({ u, model: JSON.parse(init.body).model }); return { ok: false, status: 503, text: async () => 'busy', json: async () => ({}) }; };
  const obj = compile(L, ['_benchmarkRunTurn', '_probeNativeToolSupport', '_probeVisionSupport']);
  const self = fakeSelf({
    _getFinalSystemPrompt: () => 'sys', _buildSamplingParamsBody: () => ({}), _getGenerationSettings: () => ({ maxOutputTokens: 100 }),
    _buildStopParamBody: () => ({}), _createAbortController: () => new AbortController(), _isStopParamRejected: () => false, _disableStopParam: () => false,
    _generateTestColorImageDataUrl: () => 'data:image/png;base64,AAAA', _isOpenRouter: () => false,
    _coluBenchCall: async () => { spies.colu++; throw new Error('must not be called'); },
    _coluBenchRow: async () => { spies.colu++; },
    _callSimpleCompletion: async () => { spies.bridge++; return ''; },
    _log() {}, advancedSettings: { toolCallMode: 'auto' }, _getModelCards: () => ({}), _getApiConfig: () => ({ apiUrl: 'http://x', apiKey: 'k' }),
  });
  const URL_MM = 'http://x/chat/completions';
  // 文字式工具呼叫的 benchmark 回合（stream:true）與探測，都在 offline 模式下跑
  let err = null;
  try { await obj._benchmarkRunTurn.call(self, 'k', 'http://x', 'mm', false, 'hi', 3, 60000, () => {}); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaTransient', 'benchmark turn fails transiently (503), not via fallback');
  await obj._probeNativeToolSupport.call(self, 'k', 'http://x', 'mm').catch(() => {});
  await obj._probeVisionSupport.call(self, 'k', 'http://x', 'mm').catch(() => {});
  assert.ok(urls.length >= 3, 'requests were sent');
  assert.ok(urls.every((x) => x.u === URL_MM && x.model === 'mm'), 'only the named model endpoint: ' + JSON.stringify(urls));
  assert.deepStrictEqual(spies, { offline: 0, weak: 0, say: 0, colu: 0, bridge: 0 });
});

// ── 8. 內文與串流：空本文／截斷 JSON／正常 JSON／503 的分類與使用者可見文字；快取不寫入 ──
const RAW_WORDS = /Unexpected end of JSON|SyntaxError|Failed to fetch|ERR_FAILED|coi-serviceworker|TypeError/;
function fakeText(textValue) { return { ok: true, status: 200, text: async () => textValue, headers: { get: () => 'application/json' } }; }
t('body: empty 200 body → temporary_bad_body, human message only, no raw JSON error words', async () => {
  const L = load(win());
  let err = null;
  try { await L.faReadJsonResponse(fakeText('')); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaTransient' && err.code === 'temporary_bad_body', 'classified as temporary bad body');
  assert.strictEqual(err.reason, '伺服器回應是空的或被截斷（可能暫時過載），稍後再試');
  assert.ok(!RAW_WORDS.test(err.reason) && !RAW_WORDS.test(err.message));
});
t('body: truncated JSON → temporary_bad_body; normal JSON → parsed object', async () => {
  const L = load(win());
  let err = null;
  try { await L.faReadJsonResponse(fakeText('{"choices":[{"message":{"content":"hi')); } catch (e) { err = e; }
  assert.ok(err && err.code === 'temporary_bad_body');
  assert.ok(!RAW_WORDS.test(err.reason));
  const ok = await L.faReadJsonResponse(fakeText('{"choices":[{"message":{"content":"hi"}}]}'));
  assert.strictEqual(ok.choices[0].message.content, 'hi');
});
t('body: HTTP 503 is transient with a human status reason (no raw text)', () => {
  const L = load(win());
  const e = L.faTransientFromStatus(503);
  assert.ok(e && /503/.test(e.reason) && !RAW_WORDS.test(e.reason));
});
t('body: a bad body during the native probe is transient and writes no cache (ensure path)', async () => {
  const L = load(win());
  const obj = compile(L, ['_probeNativeToolSupport', '_ensureNativeToolSupportProbed']);
  L.FaLlm.realFetch = async () => fakeText('');
  const cache = {};
  const self = fakeSelf({
    advancedSettings: { toolCallMode: 'auto' }, _createAbortController: () => new AbortController(),
    _getModelCards: () => ({}), _getApiConfig: () => ({ apiUrl: 'http://x', apiKey: 'k' }), _isOpenRouter: () => false,
    _nativeToolSupportCache: cache, _loadNativeToolSupportCache: () => ({}), _nativeProbeCacheKey: (u, m) => u + '|' + m,
    _saveNativeToolSupportCache() {}, _log() {},
  });
  self._probeNativeToolSupport = obj._probeNativeToolSupport;
  self._ensureNativeToolSupportProbed = obj._ensureNativeToolSupportProbed;
  let err = null;
  try { await self._ensureNativeToolSupportProbed('k', 'http://x', 'mm'); } catch (e) { err = e; }
  assert.ok(err && err.code === 'temporary_bad_body', 'transient, not "unsupported"');
  assert.deepStrictEqual(cache, {}, 'nothing cached');
});

// ── 9. 逾時涵蓋內文讀取；看門狗；串流無資料間隔；停止鈕中斷卡住的讀取 ──
t('probe: body that never ends is cut by the deadline → temporary_timeout, controller aborted, no cache', async () => {
  const L = load(win());
  L.FA_BENCH_LIMITS.probeNativeMs = 60;
  const obj = compile(L, ['_probeNativeToolSupport']);
  let ctrl = null;
  L.FaLlm.realFetch = async () => ({ ok: true, status: 200, text: () => new Promise(() => {}) });
  const self = fakeSelf({ advancedSettings: { toolCallMode: 'auto' }, _createAbortController: () => { ctrl = new AbortController(); return ctrl; }, _log() {} });
  const t0 = Date.now();
  let err = null;
  try { await obj._probeNativeToolSupport.call(self, 'k', 'http://x', 'mm'); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaTransient' && err.code === 'temporary_timeout', 'temporary timeout');
  assert.ok(Date.now() - t0 < 2000, 'ended within the limit');
  assert.ok(ctrl && ctrl.signal.aborted, 'controller aborted');
});
t('watchdog: benchmark row whose probes never finish ends at the cap, testing cleared, reason 逾時，未計分, no cache write', async () => {
  const L = load(win());
  L.FA_BENCH_LIMITS.modelCapMs = 60;
  const obj = compile(L, ['_benchmarkModelRow']);
  const row = { id: 'r1', cfg: { apiKey: 'k', apiUrl: 'http://x', apiModel: 'mm' } };
  const cache = {};
  const self = fakeSelf({
    _getModelRows: () => [row], _resolveModelRowConfig: (r) => r.cfg,
    _renderModelRowsList() {}, _saveAdvancedSettings() {}, _log() {},
    _nativeToolSupportCache: cache, _loadNativeToolSupportCache: () => ({}), _nativeProbeCacheKey: (u, m) => u + '|' + m, _saveNativeToolSupportCache() {},
    _probeNativeToolSupport: () => new Promise(() => {}),
    _probeVisionSupport: () => new Promise(() => {}),
  });
  await obj._benchmarkModelRow.call(self, 'r1');
  assert.strictEqual(row.abilityTags.testing, undefined, 'testing flag cleared');
  assert.strictEqual(row.abilityTags.unavailable, '逾時，未計分');
  assert.strictEqual(row.abilityTags.toolCall, undefined, 'no false written');
  assert.deepStrictEqual(cache, {}, 'no cache write');
});
t('stream: no new chunk for longer than the idle limit → aborted with temporary_timeout and reader cancelled', async () => {
  const L = load(win());
  L.FA_BENCH_LIMITS.streamIdleMs = 60;
  const obj = compile(L, ['_benchmarkRunTurn']);
  let cancelled = false, ctrl = null;
  let n = 0;
  const reader = {
    read: () => { n++; if (n === 1) return Promise.resolve({ done: false, value: new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n') }); return new Promise(() => {}); },
    cancel: async () => { cancelled = true; },
  };
  L.FaLlm.realFetch = async () => ({ ok: true, status: 200, body: { getReader: () => reader }, text: async () => '' });
  const self = fakeSelf({
    _getFinalSystemPrompt: () => 'sys', _buildSamplingParamsBody: () => ({}), _getGenerationSettings: () => ({ maxOutputTokens: 100 }),
    _buildStopParamBody: () => ({}), _createAbortController: () => { ctrl = new AbortController(); return ctrl; },
    _isStopParamRejected: () => false, _disableStopParam: () => false, _hasRepeatingTail: () => false, _log() {},
  });
  let err = null;
  try { await obj._benchmarkRunTurn.call(self, 'k', 'http://x', 'mm', false, 'hi', 3, 60000, () => {}); } catch (e) { err = e; }
  assert.ok(err && err.code === 'temporary_timeout' && /串流/.test(err.reason), 'idle timeout reported as transient');
  assert.ok(cancelled && ctrl.signal.aborted, 'reader cancelled and request aborted');
});
t('stream: normal stream finishes and is returned unchanged (no timeout)', async () => {
  const L = load(win());
  L.FA_BENCH_LIMITS.streamIdleMs = 500;
  const obj = compile(L, ['_benchmarkRunTurn']);
  const chunks = [new TextEncoder().encode('data: {"choices":[{"delta":{"content":"測試"}}]}\n'), new TextEncoder().encode('data: [DONE]\n')];
  const reader = { read: async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true, value: undefined }), cancel: async () => {} };
  L.FaLlm.realFetch = async () => ({ ok: true, status: 200, body: { getReader: () => reader }, text: async () => '' });
  const self = fakeSelf({
    _getFinalSystemPrompt: () => 'sys', _buildSamplingParamsBody: () => ({}), _getGenerationSettings: () => ({ maxOutputTokens: 100 }),
    _buildStopParamBody: () => ({}), _createAbortController: () => new AbortController(),
    _isStopParamRejected: () => false, _disableStopParam: () => false, _hasRepeatingTail: () => false, _dedupeRepeatingTail: (x) => x, _stripInlineBase64: (x) => x, _log() {},
    _benchmarkAnalyzeMessages: () => ({}),
  });
  const r = await obj._benchmarkRunTurn.call(self, 'k', 'http://x', 'mm', false, 'hi', 1, 60000, () => {});
  assert.strictEqual(r.messages[r.messages.length - 1].content, '測試');
  assert.strictEqual(r.timedOut, false);
});
t('stop button: aborts a stuck body read and the run ends as 未計分 (FaBenchStop), not as an answer', async () => {
  const L = load(win());
  const obj = compile(L, ['_benchmarkRunTurn']);
  let ctrl = null;
  // 內文讀取會響應 abort（與真實瀏覽器相同：abort 讓 text() 以 AbortError 結束）
  L.FaLlm.realFetch = async (u, init) => ({ ok: true, status: 200, text: () => new Promise((_, rej) => { init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }) });
  const self = fakeSelf({
    _getFinalSystemPrompt: () => 'sys', _buildSamplingParamsBody: () => ({}), _getGenerationSettings: () => ({ maxOutputTokens: 100 }),
    _buildStopParamBody: () => ({}), _createAbortController: () => { ctrl = new AbortController(); return ctrl; },
    _isStopParamRejected: () => false, _disableStopParam: () => false, _log() {},
  });
  setTimeout(() => { self._benchStop = true; if (self._benchController) self._benchController.abort(); }, 20);
  const t0 = Date.now();
  let err = null;
  try { await obj._benchmarkRunTurn.call(self, 'k', 'http://x', 'mm', true, 'hi', 3, 60000, () => {}); } catch (e) { err = e; }
  assert.ok(err && err.name === 'FaBenchStop', 'stop surfaces as FaBenchStop');
  assert.ok(Date.now() - t0 < 2000, 'stop interrupted the stuck read promptly');
});
t('normal non-stream JSON answer is unaffected by the new body reading', async () => {
  const L = load(win());
  const obj = compile(L, ['_benchmarkRunTurn']);
  L.FaLlm.realFetch = async () => fakeText('{"choices":[{"message":{"content":"測試"},"finish_reason":"stop"}]}');
  const self = fakeSelf({
    _getFinalSystemPrompt: () => 'sys', _buildSamplingParamsBody: () => ({}), _getGenerationSettings: () => ({ maxOutputTokens: 100 }),
    _buildStopParamBody: () => ({}), _createAbortController: () => new AbortController(), _buildNativeToolsSchema: () => [], _getRootToolNames: () => [],
    _isStopParamRejected: () => false, _disableStopParam: () => false, _hasRepeatingTail: () => false, _dedupeRepeatingTail: (x) => x, _ensureToolCallIds: (x) => x, _stripInlineBase64: (x) => x, _log() {},
  });
  const r = await obj._benchmarkRunTurn.call(self, 'k', 'http://x', 'mm', true, 'hi', 1, 60000, () => {});
  assert.strictEqual(r.messages[r.messages.length - 1].content, '測試');
});
t('handler watchdog: a step that never returns ends at the model cap as 未計分 and the progress state is reset', async () => {
  const L = load(win());
  L.FA_BENCH_LIMITS.modelCapMs = 60;
  const obj = compile(L, ['_handleBenchmarkModelCommand', '_benchStepRace']);
  const self = fakeSelf({
    _benchStepRace: obj._benchStepRace,
    messages: [], _getApiConfig: () => ({ apiUrl: 'http://x', apiKey: 'k' }),
    _ensureNativeToolSupportProbed: async () => false,
    _benchmarkTest1: () => new Promise(() => {}),
    _persistChatHistory() {}, _renderMessageHistory() {}, _escapeHtml: (s) => s, _log() {},
    generateAndDeliverFile: async () => {},
  });
  await obj._handleBenchmarkModelCommand.call(self, 'model-x');
  const msg = self.messages[self.messages.length - 1].content;
  assert.ok(msg.includes('未計分') && msg.includes('逾時，未計分'), msg);
  assert.strictEqual(self._benchDeadline, 0);
  assert.strictEqual(self._benchStop, false);
});

// ── 10. 一般對話：暫時性錯誤同一模型退避重試一次；仍失敗只留一行人話 ──
t('chat: transient error retries the same model once after the delay; success on retry returns the answer', async () => {
  const L = load(win());
  L.FA_BENCH_LIMITS.retryDelayMs = 5;
  const obj = compile(L, ['_loopFetch']);
  let calls = 0;
  const self = fakeSelf({
    stopRequested: false, messages: [], _log() {}, _renderMessageHistory() {},
    _loopFetchOnce: async () => { calls++; if (calls === 1) throw L.faTemporaryBadBody(); return 'OK'; },
  });
  const out = await obj._loopFetch.call(self, 'k', 'http://x', 'mm', 1, null);
  assert.strictEqual(out, 'OK');
  assert.strictEqual(calls, 2, 'exactly one retry');
});
t('chat: still transient after retry → one human line in the chat (⚠️), no raw text, and the turn is marked as failed for fallback', async () => {
  const L = load(win());
  L.FA_BENCH_LIMITS.retryDelayMs = 5;
  const obj = compile(L, ['_loopFetch']);
  let calls = 0;
  const self = fakeSelf({
    stopRequested: false, messages: [], _log() {}, _renderMessageHistory() {},
    _loopFetchOnce: async () => { calls++; throw L.faTransient('服務暫時無法使用（503），稍後再測', 503); },
  });
  const out = await obj._loopFetch.call(self, 'k', 'http://x', 'mm', 1, null);
  assert.strictEqual(out, '');
  assert.strictEqual(calls, 2);
  const last = self.messages[self.messages.length - 1];
  assert.ok(last.role === 'assistant' && last.content.startsWith('⚠️') && /503/.test(last.content), last.content);
  assert.ok(!RAW_WORDS.test(last.content));
});
t('chat: non-transient errors are not retried and propagate unchanged', async () => {
  const L = load(win());
  const obj = compile(L, ['_loopFetch']);
  const boom = new Error('bad request');
  let calls = 0;
  const self = fakeSelf({ stopRequested: false, messages: [], _log() {}, _renderMessageHistory() {}, _loopFetchOnce: async () => { calls++; throw boom; } });
  let got = null;
  try { await obj._loopFetch.call(self, 'k', 'http://x', 'mm', 1, null); } catch (e) { got = e; }
  assert.strictEqual(got, boom);
  assert.strictEqual(calls, 1);
});
t('chat: stream 5xx is classified transient (not shown as raw HTTP text) at the call site', () => {
  assert.ok(src.includes('const trStatus = faTransientFromStatus(response.status);\n                    if (trStatus) { dropStream(); throw trStatus; }'));
});
t('wiring: the 10 chat/embeddings json reads use faReadJsonResponse; no bare response.json() on those lines', () => {
  const lines = src.split('\n');
  // 這一輪改過的 10 個聊天／embeddings 讀取都走 faReadJsonResponse（另有少數非聊天端點的讀取未在本輪範圍內）
  const helperReads = lines.filter((l) => /faReadJsonResponse\((resp|response|summaryResponse)\)/.test(l)).length;
  assert.ok(helperReads >= 10, 'helper used on chat reads: ' + helperReads);
  assert.ok(src.includes('faReadJsonResponse(response, { controller, ms: FA_BENCH_LIMITS.probeNativeMs })'));
});

(async () => {
  let n = 0;
  for (const x of tests) {
    try { await x.fn(); n++; console.log('ok', x.name); }
    catch (e) { console.error('FAIL', x.name, '\n  ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n   ') : e); process.exitCode = 1; }
  }
  console.log(`benchmark-transient: ${n}/${tests.length} passed`);
  if (n !== tests.length) process.exit(1);
  process.exit(0);
})();
