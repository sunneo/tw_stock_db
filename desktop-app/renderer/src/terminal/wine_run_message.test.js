'use strict';
// 產品端（floating-assistant.js 的 _terminalRunPe）實際送給 Wine 工作執行緒的 run 訊息：翻譯器要開。
// 直接取原始碼裡的方法執行，用假的 Worker 攔下 postMessage。用法：node wine_run_message.test.js
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const a = src.indexOf('    _wineAlloc(size) {'), b = src.indexOf('    _isElf(b)', a);
assert(a > 0 && b > a, '找不到 _wineAlloc 到 _terminalRunPe 的區段');
let sent = [];
class FakeWorker {
    postMessage(m) { sent.push(m); setTimeout(() => this.onmessage({ data: { type: 'end', exitCode: 0 } }), 0); }
    terminate() {}
}
const Host = new Function('FA_WINE_CONSOLE_SRC', 'Worker', 'URL', 'Blob', 'return class {\n' + src.slice(a, b) + '}')(
    'x', FakeWorker, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }, class {});
const run = async (subsystem, env, adv) => {
    const h = new Host();
    Object.assign(h, {
        advancedSettings: adv || {}, _peInfo: () => ({ machine: 0x14c, subsystem }), _elfParseArgs: () => ({ args: [], error: null }),
        _ensureTerminalFsStore: async () => ({ readdirSync: () => [] }), _ensureBashWasmLoaded: async () => ({}),
        _hydrateReferencedFapMounts: async () => {}, _terminalResolvePath: (c, t) => t, _terminalIsDir: () => false,
        _terminalSandboxFileBytes: () => new Uint8Array(0), _terminalRegisterAbort: () => () => {}, _terminalSetExit: () => {}, _privFlush: () => null, _privWineC: async () => {},
        _terminalFlushLive: () => {}, _writeBytesToTerminalFs: () => {}, _terminalGuiHost: () => ({ present() {}, drainInput: () => [] }),
        _pyBridgeGui: async () => ({}), _wineCdromMessage: async () => ({}), _wineLoadTree: async () => ({ files: {}, count: 0, bytes: 0 }),
    });
    const session = { cwd: '/work', userExportedEnv: new Map(Object.entries(env)), term: { write: () => {} } };
    sent = [];
    await h._terminalRunPe(session, null, 'a.exe', new Uint8Array(8), '', 0, '/work/a.exe');
    assert.strictEqual(sent.length, 1, '應送出一則 run 訊息');
    assert.strictEqual(sent[0].type, 'run');
    return sent[0];
};
(async () => {
    for (const [name, sub] of [['主控台', 3], ['視窗', 2]]) {
        assert.strictEqual((await run(sub, {})).jit, true, name + '：預設要開翻譯器');
        assert.strictEqual((await run(sub, { WINE_JIT: '1' })).jit, true, name + '：WINE_JIT=1');
        assert.strictEqual((await run(sub, { WINE_JIT: '0' })).jit, false, name + '：WINE_JIT=0 要關');
        const base = sub === 2 ? { WINE_RASTER_GL: 'lazy' } : undefined;   // 視窗程式預設由顯示卡畫 Direct3D
        assert.deepStrictEqual((await run(sub, {})).env, base, name + '：沒有 export 時的 env');
        assert.strictEqual((await run(sub, {})).rasterPresent, sub === 2 ? true : undefined, name + '：直接呈現');
        assert.strictEqual((await run(sub, { WINE_RASTER_GL: '0' })).env, undefined, name + '：WINE_RASTER_GL=0 關顯示卡');
        assert.strictEqual((await run(sub, {}, { terminal: { wineRasterGl: 'off' } })).env, undefined, name + '：設定關顯示卡');
        assert.deepStrictEqual((await run(sub, { WINE_COOP_PTHREAD: '0', WINE_COOP_SLEEP_YIELD: '0', OTHER: 'x' })).env, Object.assign({ WINE_COOP_PTHREAD: '0', WINE_COOP_SLEEP_YIELD: '0' }, base), name + '：只轉交執行器設定');
        assert.strictEqual((await run(sub, { WINE_STALL_LOG: '1' })).env.WINE_STALL_LOG, '1', name + '：WINE_STALL_LOG 放行');
        assert.strictEqual((await run(sub, { WINE_BATCH_COMPILE: '1' })).env.WINE_BATCH_COMPILE, '1', name + '：WINE_BATCH_COMPILE 放行');
        assert.strictEqual((await run(sub, { WINE_MOD_WARM: '1' })).env.WINE_MOD_WARM, '1', name + '：WINE_MOD_WARM 放行');
        assert.strictEqual((await run(sub, { WINE_COMPILE_BUDGET_MS: '2' })).env.WINE_COMPILE_BUDGET_MS, '2', name + '：WINE_COMPILE_BUDGET_MS 放行');
        assert.strictEqual((await run(sub, { WINE_COMPILE_BUDGET_WINDOW_MS: '16' })).env.WINE_COMPILE_BUDGET_WINDOW_MS, '16', name + '：WINE_COMPILE_BUDGET_WINDOW_MS 放行');
        assert.strictEqual((await run(sub, { WINE_AUDIO_PULL: '0' })).env.WINE_AUDIO_PULL, '0', name + '：WINE_AUDIO_PULL 放行（A/B 關 pull）');
        const aw = await run(sub, { WINE_AUDIO_WORKER: '1' });
        assert.strictEqual(aw.env.WINE_AUDIO_WORKER, '1', name + '：WINE_AUDIO_WORKER 放行');
        assert.strictEqual(aw.auxSpawn, true, name + '：WINE_AUDIO_WORKER=1 時宿主頁面可居中 spawn aux worker');
        assert.strictEqual((await run(sub, {})).auxSpawn, undefined, name + '：預設不開 aux（auxSpawn 不送）');
        console.log('ok ' + name + '程式的 run 訊息帶 jit（預設開、WINE_JIT=0 關）');
    }
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
