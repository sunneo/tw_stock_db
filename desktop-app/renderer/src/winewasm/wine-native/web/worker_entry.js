// 網頁／桌面 Worker 的 Wine 主控台執行器入口（由 tools/build_web_runtime.js 打包成單一檔）。
// 訊息協定：
//   主執行緒 → Worker：{ type:'run', assets, exe:Uint8Array, exeName, args:[…], env?:{…}, hostFonts?:{ 'consola.ttf':Uint8Array… } }
//     assets：{ unixWasm, wsrv:Uint8Array, dlls:{ 'kernel32.dll':Uint8Array… }, nls:{ 'locale.nls':… }, prefix:{ 'system.reg':… } }（由 assets_loader 下載並驗證）
//   Worker → 主執行緒：{ type:'stdout'|'stderr', bytes } 串流；{ type:'end', exitCode, error? }
'use strict';
const { runEmulator } = require('../m0_run.js');
const { createGlideForward } = require('../../gfx-idiom/glide_forward.js');
const { createGlHost, createDirectGate } = require('../../gfx-idiom/gl_forward.js');
const { Overlay } = require('../host_overlay.js');
const fs = require('fs');
const { loadWineAssets } = require('./assets_loader.js');
const { hostFontTree, patchFontSubstitutes, addOpenSubstitutes } = require('./host_fonts.js');
const { MemoryBlockDevice, createVirtualCdrom, VolumeProvider } = require('../virtual_media.js');
const { PcmStreamConverter, applyAudioGainS16 } = require('../pcm_bridge.js');
const { normalizeAudioGain } = require('../winecfg_profiles.js');   // §2.338 host 音訊增益 knob（winecfg）
const { createTcache, createIndexedDbBackend } = require('../tcache_store.js');   // §2.216
const { missingDlls, DllWatch } = require('../missing_dlls.js'); const { injectHostShims, SHIMS } = require('../host_shims.js');   // §2.225
const { loadRemoteShims } = require('../shim_remote.js');
const { createIndeoSource, createIndeoHost, addVideoDrivers } = require('../indeo_host.js');
const { FapMountFs } = require('../../../terminal/fapfs_core.js');
const { ChannelBackend } = require('../../../terminal/fapfs_transport.js');
const { MountProvider, CowSync } = require('../mount_provider.js');
const { RegJournal } = require('../reg_journal.js');
const { createPageFlow } = require('../page_flow.js');
const { addGameDefaults } = require('../game_defaults.js');
const { createPcmStreams } = require('../pcm_streams.js');
const { createAudioPullLive } = require('../audio_pull.js');   // host pull 混音：pcm_streams 後、頁面 cdAudio 前
const { createModWarm } = require('../mod_warm.js');
const { CODEPAGE, exeLocale, patchCodepages, patchBig5Space } = require('../exe_locale.js');
const { createStateSlots, createFileRules, opfsStore, fingerprint } = require('../state_slots.js');
const { importOverlayToCow, collectOverlayFromCow } = require('../overlay_bundle.js');   // §2.347 overlay 跨 session 持久化

// 依 base（資產目錄的網址，結尾有 /）下載；用 Cache Storage 快取（沒有就直接下載）。每個檔案之後仍由 loadWineAssets 驗證 SHA-256，
// 快取內容被竄改或損毀時驗證會失敗，此時清掉快取重下載一次。
async function fetchWithCache(base, rel, fresh) {
  const url = base + rel;
  let cache = null;
  try { cache = typeof caches !== 'undefined' ? await caches.open('fa-wine-assets-v1') : null; } catch (_) { cache = null; }
  // manifest.json 一律不走快取（資產更新後，舊 manifest 會讓舊檔案組永遠自洽，新 dll 永遠不會下載）；其他檔案內容由 manifest 的 SHA-256 把關
  const isManifest = rel === 'manifest.json';
  if (cache && !fresh && !isManifest) { const hit = await cache.match(url); if (hit) return new Uint8Array(await hit.arrayBuffer()); }
  const r = await fetch(url + (isManifest ? '?_cb=' + Date.now() : ''), (isManifest || fresh) ? { cache: 'no-store' } : undefined);
  if (!r.ok) throw new Error('下載失敗 ' + url + '（HTTP ' + r.status + '）');
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (cache) { try { await cache.put(url, new Response(bytes.slice())); } catch (_) { /* 配額不足就不快取 */ } }
  return bytes;
}

// 記憶體內的唯讀樹（provider 介面：stat／read／list）；tree：相對路徑 → Uint8Array
class MemProvider {
  constructor(tree) { this.tree = tree; }
  stat(rel) {
    if (rel === '') return { size: 0, isDirectory: true };
    const f = this.tree[rel]; if (f) return { size: f.length, isDirectory: false };
    const pre = rel + '/'; if (Object.keys(this.tree).some((k) => k.startsWith(pre))) return { size: 0, isDirectory: true };
    return null;
  }
  read(rel, off, len) { const f = this.tree[rel]; if (!f) throw new Error('覆蓋層：沒有 ' + rel); return f.subarray(off, Math.min(off + len, f.length)); }
  list(rel) {
    const pre = rel ? rel + '/' : ''; const out = new Set();
    for (const k of Object.keys(this.tree)) if (k.startsWith(pre)) out.add(k.slice(pre.length).split('/')[0]);
    return out.size ? [...out] : null;
  }
}

// 即時輸入佇列（主執行緒 postMessage 的 {type:'input'}，由 build_web_runtime.js 的 onmessage 轉進來）；
// 模擬器每個切片之後 drain 進伺服端事件佇列。沒有 SharedArrayBuffer 時，這是唯一不阻塞的輸入路（PeekMessage 輪詢的程式可用）。
const liveQueue = [];
function pushLiveInput(ev) { liveQueue.push(ev); }
/* 狀態存檔（state_slots.js）：頁面送 {type:'state', op:'save'|'load', id, name}。程式停在等訊息時這裡收不到，頁面要送一筆 WM_NULL 把它叫醒 */
let stateSlots = null; const realNow = performance.now.bind(performance);   // 讀檔後 performance.now 會接續客體的時間，量長度與日期要用原來的
let recInfo = null;   // 執行紀錄（run_log.js）要的：{ program, frames, io() }
/** 頁面的 { type:'record', op:'start'|'stop' }：開始／停止記錄呼叫與執行位置；停止時送回一份文字 */
function pushRecord(m) {
  const cpu = globalThis.__wineCpu, say = (x) => self.postMessage(Object.assign({ type: 'record', op: m.op }, x));
  try {
    if (!cpu || !recInfo) throw new Error('程式還沒開始執行');
    if (m.op === 'start') { require('../run_log.js').start(cpu, { now: realNow, level: m.level, program: recInfo.program, frames: () => recInfo.frames, io: recInfo.io, queue: recInfo.queue }); say({ ok: true }); return; }
    if (!cpu.runLog) throw new Error('沒有在錄'); const bytes = new TextEncoder().encode(cpu.runLog.stop()); self.postMessage({ type: 'record', op: 'stop', ok: true, bytes }, [bytes.buffer]);
  } catch (e) { say({ ok: false, reason: String((e && e.message) || e) }); }
}
function pushState(m) { if (stateSlots) stateSlots.request(m); else self.postMessage({ type: 'state', op: m.op, id: m.id, phase: 'error', reason: '這個程式現在不能存檔或讀檔' }); }
/* 目前按著的鍵與滑鼠鍵：讀檔後補放開存檔當時按著、現在沒按的，免得卡住 */
const heldKeys = new Set(), MOUSE_UP = { ldown: 'lup', rdown: 'rup' };
function trackHeld(evs) { for (const e of evs) { if (e.t === 'key') { if (e.up) heldKeys.delete(e.vk); else heldKeys.add(e.vk); } else if (e.t === 'ldown' || e.t === 'rdown') heldKeys.add(e.t); else if (e.t === 'lup') heldKeys.delete('ldown'); else if (e.t === 'rup') heldKeys.delete('rdown'); } return evs; }

// §2.727 gui_frame buffer pool (worker side, opt-in by host): each frame allocs a fresh
// Uint8Array and transfers it; first-touch/GC on the new pages costs ~0.6ms@640x512,
// ~1.3ms@1024x768 per frame (r724 bench), while reuse+structuredClone does not pay
// (r725). If the host returns used buffers via {type:'gui_frame_return', buffer}
// (transfer back after putImageData), onGuiFlush reuses exact-size buffers from this
// pool instead of allocating. Host never returning = pool stays empty = old behaviour.
// Convert writes every byte of w*h*4, so stale contents never leak into a frame.
// Caps: 4 buffers per size, 8 sizes (dirty rects vary; bound retained memory).
const guiBufPool = new Map();   // byteLength -> ArrayBuffer[]
function pushGuiFrameReturn(buf) {
  if (!buf || typeof buf.byteLength !== 'number' || buf.byteLength === 0 || (buf.byteLength & 3)) return;
  let a = guiBufPool.get(buf.byteLength);
  if (!a) { if (guiBufPool.size >= 8) return; a = []; guiBufPool.set(buf.byteLength, a); }
  if (a.length >= 4) return;
  a.push(buf);
  const ps = globalThis.__winePresentStats; if (ps) ps.poolReturn = (ps.poolReturn || 0) + 1;
}
function takeGuiBuffer(n) {
  const a = guiBufPool.get(n);
  return a && a.length ? a.pop() : null;
}

// 共享記憶體輸入環（有 SharedArrayBuffer 時用）：客體阻塞等待時 Worker 收不到 postMessage，主執行緒改寫進這塊記憶體並 Atomics.notify，
// 等待中的伺服端（wsrv_host.js pipe_r）立刻醒來取走。佈局（Int32）：[0]＝寫入總數，之後 256 筆、每筆 8 格：t,x,y,vk|msg|delta,up|wparam,lparam,win。
const RING_T = ['move', 'ldown', 'lup', 'rdown', 'rup', 'wheel', 'key', 'post', 'char', 'con'];   // con＝內建主控台視窗的輸入：x＝種類、y＝修飾鍵狀態、vk、up、lparam＝字元（console_host.js event）
// 中文字形：西文字型缺字時連到內附的 Noto Sans CJK（預設的 SystemLink 只指向 Windows 字型，這裡沒有那些檔案）
// 編輯框（EDIT）用 Uniscribe 排字，它不走字型連結，漢字找不到字形時固定換成 SimSun（這裡沒有）而畫成方框；指到內附的中文字型。鍵名＝文字系統標籤 hani／kana／bopo／hang
const UNISCRIBE_CJK = '\n[Software\\\\Wine\\\\Uniscribe\\\\Fallback] 1796898808\n#time=1dd8891e4e23492\n' + ['696e6168', '616e616b', '6f706f62', '676e6168'].map((t) => '"' + t + '"="Noto Sans CJK TC"\n').join('');
function linkCjkFont(reg) {
  const head = '[Software\\\\Microsoft\\\\Windows NT\\\\CurrentVersion\\\\FontLink\\\\SystemLink]';
  const at = reg.indexOf(head); if (at < 0) return reg;
  const bodyAt = reg.indexOf('\n', reg.indexOf('\n', at) + 1) + 1;   // 段落標頭與 #time 之後
  const end = reg.indexOf('\n[', bodyAt); const cjk = 'NotoSansCJKtc-Regular.otf,Noto Sans CJK TC\\0';
  const names = ['Lucida Console', 'Liberation Mono', 'Courier New', 'Liberation Sans', 'Arial', 'Liberation Serif', 'Times New Roman', 'DejaVu Sans', 'Tahoma', 'Microsoft Sans Serif', 'MS Shell Dlg', 'MS Shell Dlg 2', 'System', 'Fixedsys'];
  let body = reg.slice(bodyAt, end < 0 ? reg.length : end).split('\n').filter((l) => !names.some((n) => l.startsWith('"' + n + '"='))).join('\n');
  body = names.map((n) => '"' + n + '"=str(7):"' + cjk + '"').join('\n') + '\n' + body;
  return reg.slice(0, bodyAt) + body + (end < 0 ? '' : reg.slice(end));
}
let pageFlow = null;   // 頁面跟不上時的未處理量上限（page_flow.js）；頁面沒給 msg.flow 就不啟用
function pushFlowAck(m) { if (pageFlow) { pageFlow.ack(m.kb | 0, m.n | 0, m.pcm | 0); pageFlow.pump(); } if (globalThis.__faAudioPull) globalThis.__faAudioPull.ack(m.pcm | 0); }   // pull 背壓的 ack（無 SAB 時）
/* aux worker（guest 音訊緒切換）：宿主頁面用同一份 FA_WINE_CONSOLE_SRC 開第二個
 * Worker 後送 {type:'aux_run', memory, mailboxSab, memBytes, topOffset, cacheEntries,
 * thread, jit, jitEnable}（build_web_runtime 路由到這裡）。runAuxCpu 阻塞跑到
 * halt/stop 為止，syscall 經 mailbox 代理回主 worker（aux_worker.js）。
 * aux JIT 與主緒同開關/同 jitEnable（自己的 factory 與頂端 cache 區）。 */
function runAux(msg, post) {
  const { runAuxCpu, createMailbox } = require('../aux_worker.js');
  const r = runAuxCpu({
    X: require('../../x86_subset.js'), memory: msg.memory, memBytes: msg.memBytes,
    mailbox: createMailbox(msg.mailboxSab), thread: msg.thread,
    topOffset: msg.topOffset, cacheEntries: msg.cacheEntries,
    jit: !!msg.jit, jitFactory: msg.jit ? require('../../x86_jit.js').makeFactory() : null,
    jitEnable: msg.jitEnable || '',
  });
  if (post) post(Object.assign({ type: 'aux_end' }, r));
  return r;
}
/* 宿主頁面 spawn 失敗/aux 死亡的回報（{type:'aux_spawn_failed'|'aux_died', tid, error}）：
 * 開始跑之前失敗降回 coop，已開始跑才死標 error（aux_worker.js failHandoff/auxDied）。 */
function pushAuxSpawnFailed(m) { const mgr = globalThis.__wineAuxManager; if (mgr && mgr.failHandoff) mgr.failHandoff(m && m.tid, m && m.error); }
function pushAuxDied(m) { const mgr = globalThis.__wineAuxManager; if (mgr && mgr.auxDied) mgr.auxDied(m && m.tid, m && m.error); }
let topWindow = () => 0;   // 目前任一個視窗（下面叫醒用）
function makeLive(sab) {
  const ctl = sab ? new Int32Array(sab) : null; let tail = 0;
  const drain = () => {
    if (pageFlow) pageFlow.pump();
    const out = liveQueue.splice(0);
    if (!ctl) return out.length ? trackHeld(out) : out;
    const head = Atomics.load(ctl, 0);
    if (head - tail > 256) tail = head - 256;
    for (; tail < head; tail++) {
      const b = 4 + (tail % 256) * 8, t = RING_T[ctl[b]];
      if (t === 'move') out.push({ t, x: ctl[b + 1], y: ctl[b + 2] });
      else if (t === 'wheel') out.push({ t, delta: ctl[b + 3] });
      else if (t === 'key') out.push({ t, vk: ctl[b + 3], up: !!ctl[b + 4] });
      else if (t === 'char') out.push({ t, ch: ctl[b + 3], up: !!ctl[b + 4] });
      else if (t === 'post') out.push({ t, win: ctl[b + 6] >>> 0, msg: ctl[b + 3], wparam: ctl[b + 4], lparam: ctl[b + 5] });
      else if (t === 'con') out.push({ t, kind: ctl[b + 1], st: ctl[b + 2], vk: ctl[b + 3], up: !!ctl[b + 4], ch: ctl[b + 5] });
      else if (t) out.push({ t });
    }
    Atomics.store(ctl, 1, tail);   // 主執行緒依此控制送入速度
    return out.length ? trackHeld(out) : out;
  };
  return { drain, wait: ctl ? (ms) => {
    // 存讀進行中而程式閒著等訊息：寫檔的後續步驟要事件迴圈才會跑，所以每 20 毫秒投一筆 WM_NULL 讓程式轉一圈、主迴圈讓出
    if (stateSlots && stateSlots.busy()) { Atomics.wait(ctl, 0, tail, Math.min(ms, 20)); const win = topWindow(); if (win) liveQueue.push({ t: 'post', win, msg: 0, wparam: 0, lparam: 0 }); return; }
    // 有合併中的畫面或聲音時分段等，頁面一恢復就補送（程式可能不再畫下一格）
    for (const end = Date.now() + ms; pageFlow && pageFlow.busy();) { const left = end - Date.now(); if (left <= 0 || Atomics.wait(ctl, 0, tail, Math.min(left, 30)) !== 'timed-out') return; ms = end - Date.now(); pageFlow.pump(); }
    if (ms > 0) Atomics.wait(ctl, 0, tail, ms);
  } : undefined };
}

async function runConsole(msg, post) {
  let A = msg.assets;
  pageFlow = msg.flow ? createPageFlow({ post, ctl: msg.flow.sab ? new Int32Array(msg.flow.sab) : null, limitKB: msg.flow.limitKB }) : null;
  // 除錯輸出 sink（預設關閉）：msg.env.FDBG=1 時，客體寫到 fd 1／2（無檔案描述子）的內容（Wine debug channel、WINEDEBUG 輸出）以 {type:'stderr'} 訊息送回主執行緒。
  //   wsrv_host.js L.write 會呼叫 process.stderr.write；這裡把它接到 post。沒有 FDBG 時不接，行為與原來相同。
  if (msg.env && msg.env.MAPDBG) process.env.MAPDBG = '1';
  if (msg.env && msg.env.WINE_RASTER_GL) process.env.WINE_RASTER_GL = String(msg.env.WINE_RASTER_GL);   // ddraw 三角形改由顯示卡畫（預設關，見 raster_host.js）
  { const l = exeLocale(msg.exe, msg.env && msg.env.WINE_LANG, [msg.exePath, msg.exeDir, msg.cwd, msg.exeName, ...(msg.args || [])].filter(Boolean).join(' ')); if (l) process.env.WINE_SYSTEM_LOCALE = l; else delete process.env.WINE_SYSTEM_LOCALE; }   // 中日韓程式的系統字碼頁
  if (msg.env && msg.env.CDDBG) process.env.CDDBG = '1';
  /* 直接呈現（WINE_RASTER_GL=lazy）：宿主有能力顯示點陣圖（msg.rasterPresent）時，把畫布內容取成 ImageBitmap 傳回主執行緒，
   * 不經客體的 GDI 呈現。show(null)＝顯示卡停用，之後客體照原路呈現，這裡不用做事。同一個 Worker 重跑時要先清掉舊的掛鉤。 */
  if (msg.rasterPresent || (globalThis.__wineRasterPresent && globalThis.__wineRasterPresent.fromRun)) globalThis.__wineRasterPresent = msg.rasterPresent && msg.env && msg.env.WINE_RASTER_GL === 'lazy' ? (canvas, r) => {
    if (!canvas) return;
    stallMark();
    const _bt0 = performance.now();   // v881 bitmap handoff timing (transfer + post/pageFlow)
    const bitmap = canvas.transferToImageBitmap();
    const m = { type: 'gui_bitmap', hwnd: r.hwnd, x: r.x, y: r.y, w: r.width, h: r.height, bitmap };
    if (pageFlow) pageFlow.bitmap(m); else post(m, [bitmap]);
    { const _bms = performance.now() - _bt0, _bs = globalThis.__wineBitmapStats || (globalThis.__wineBitmapStats = { ms: 0, maxMs: 0, count: 0 }); _bs.ms += _bms; if (_bms > _bs.maxMs) _bs.maxMs = _bms; _bs.count++; }
  } : undefined;   // 外部（量測工具）自己掛的不清掉
  if (globalThis.__wineRasterPresent && msg.rasterPresent) globalThis.__wineRasterPresent.fromRun = true;
  if (msg.env && msg.env.WINE_FAKE_PTHREAD) process.env.WINE_FAKE_PTHREAD = '1';   // §2.162 假成功 pthread_create 實驗（預設關，見 unix_host.js）
  // 協作執行緒：預設開（沒有它 CreateThread 一律失敗，遊戲的音樂執行緒建不起來）；export WINE_COOP_PTHREAD=0／WINE_COOP_SLEEP_YIELD=0 可關
  for (const k of ['WINE_COOP_PTHREAD', 'WINE_COOP_SLEEP_YIELD']) { if (msg.env && String(msg.env[k]).trim() === '0') delete process.env[k]; else process.env[k] = '1'; }
  if (msg.env && msg.env.WINE_YIELD_MC) process.env.WINE_YIELD_MC = String(msg.env.WINE_YIELD_MC); else delete process.env.WINE_YIELD_MC;   // 讓出事件迴圈的方式（預設 MessageChannel，0＝setTimeout）
  if (msg.env && String(msg.env.WINE_AUDIO_WORKER) === '1') process.env.WINE_AUDIO_WORKER = '1'; else delete process.env.WINE_AUDIO_WORKER;   // aux worker：shared guest RAM＋宿主頁面居中 spawn（msg.auxSpawn，見 runEmulator 的 auxSpawn 注入）；沒注入緒維持 coop
  if (msg.env && msg.env.WINE_COOP_DEBUG) process.env.WINE_COOP_DEBUG = '1';   // §2.251 coop debug log 預設關（熱路徑 COOPALL/COOPREQ 每 request log）
  if (msg.env && msg.env.WINE_STALL_TRACE) process.env.WINE_STALL_TRACE = '1';   // §2.200/§2.201 stall/pacing 儀器化（預設關）
  if (msg.env && msg.env.WINE_PACE_TRACE) process.env.WINE_PACE_TRACE = '1';
  // §2.234 fade/coop 排程 knob 轉發（值原樣保留，預設不設=行為不變）：
  if (msg.env && msg.env.WINE_COOP_YIELD_MS) process.env.WINE_COOP_YIELD_MS = msg.env.WINE_COOP_YIELD_MS;
  if (msg.env && msg.env.WINE_COOP_PENDING_MS) process.env.WINE_COOP_PENDING_MS = msg.env.WINE_COOP_PENDING_MS;
  if (msg.env && msg.env.WINE_COOP_NEW_INSTR) process.env.WINE_COOP_NEW_INSTR = msg.env.WINE_COOP_NEW_INSTR;   // 新執行緒延後起跑的指令數（0＝舊行為，立刻起跑）
  if (msg.env && msg.env.WINE_COOP_SLICE_INSTR) process.env.WINE_COOP_SLICE_INSTR = msg.env.WINE_COOP_SLICE_INSTR; else delete process.env.WINE_COOP_SLICE_INSTR;
  if (msg.env && msg.env.WINE_COOP_SLICE_MS) process.env.WINE_COOP_SLICE_MS = msg.env.WINE_COOP_SLICE_MS; else delete process.env.WINE_COOP_SLICE_MS;   // 之前沒轉發：export WINE_COOP_SLICE_MS=10/50/600 全無效
  if (msg.env && msg.env.WINE_COOP_HOOK_MS) process.env.WINE_COOP_HOOK_MS = msg.env.WINE_COOP_HOOK_MS; else delete process.env.WINE_COOP_HOOK_MS;
  if (msg.env && msg.env.WINE_SELECT_COOP_MIN_MS) process.env.WINE_SELECT_COOP_MIN_MS = msg.env.WINE_SELECT_COOP_MIN_MS;
  if (msg.env && msg.env.WINE_HOST_SLEEP_BUSY_MS) process.env.WINE_HOST_SLEEP_BUSY_MS = msg.env.WINE_HOST_SLEEP_BUSY_MS;
  if (msg.env && msg.env.WINE_PEEK_CACHE_MS) process.env.WINE_PEEK_CACHE_MS = msg.env.WINE_PEEK_CACHE_MS;
  if (msg.env && msg.env.WINE_PEEK_FAST) process.env.WINE_PEEK_FAST = msg.env.WINE_PEEK_FAST;
  if (msg.env && msg.env.WINE_CURSOR_CACHE_MS) process.env.WINE_CURSOR_CACHE_MS = msg.env.WINE_CURSOR_CACHE_MS;
  if (msg.env && msg.env.WINE_PROP_FAST) process.env.WINE_PROP_FAST = msg.env.WINE_PROP_FAST;
  if (msg.env && msg.env.WINE_SHAPE_TRACE) process.env.WINE_SHAPE_TRACE = msg.env.WINE_SHAPE_TRACE;
  if (msg.env && msg.env.WINE_NATIVE_SCREEN) process.env.WINE_NATIVE_SCREEN = msg.env.WINE_NATIVE_SCREEN;   // §2.721 native screen 覆寫（'0'/'off' 關預設開；winecfg 繪圖加速開關）
  if (msg.env && msg.env.WINE_MIRROR_SNAP) process.env.WINE_MIRROR_SNAP = msg.env.WINE_MIRROR_SNAP;
  if (msg.env && msg.env.WINE_SHARED_HOT_BYTES) process.env.WINE_SHARED_HOT_BYTES = msg.env.WINE_SHARED_HOT_BYTES;   // §2.252 sharedSync 熱區
  if (msg.env && msg.env.WINE_CALLONE_TRACE) process.env.WINE_CALLONE_TRACE = msg.env.WINE_CALLONE_TRACE;
  if (msg.env && msg.env.WINE_SELECT_TRACE) process.env.WINE_SELECT_TRACE = msg.env.WINE_SELECT_TRACE;
  if (msg.env && msg.env.WINE_FERASE_MIN_ORDER) process.env.WINE_FERASE_MIN_ORDER = msg.env.WINE_FERASE_MIN_ORDER;   // §2.259 title fErase A/B（預設2，=1含title#1）
  if (msg.env && msg.env.WINE_FERASE_PARENT) process.env.WINE_FERASE_PARENT = msg.env.WINE_FERASE_PARENT;
  if (msg.env && msg.env.WINE_GHOSTDBG) process.env.WINE_GHOSTDBG = msg.env.WINE_GHOSTDBG;
  if (msg.env && msg.env.WINE_FERASE_ALL) process.env.WINE_FERASE_ALL = msg.env.WINE_FERASE_ALL;
  if (msg.env && msg.env.WINE_SHELL_INVALIDATE) process.env.WINE_SHELL_INVALIDATE = msg.env.WINE_SHELL_INVALIDATE;   // §2.265 shell invalidate 試驗   // §2.264 fErase 擴圍試驗
  if (msg.env && msg.env.FREERANGE_DEBUG) process.env.FREERANGE_DEBUG = '1'; // §2.128 free_ranges 診斷 // §2.124 虛擬光碟 handle 追蹤 log // §2.123 NtMapViewOfSection 參數 log
  if (msg.env && msg.env.FDBG && String(msg.env.FDBG) !== '0') { process.env.FDBG = '1'; process.onStderr = (b) => post({ type: 'stderr', text: Buffer.from(b).toString('latin1') }); }
  else { delete process.env.FDBG; process.onStderr = undefined; }   // FDBG=0/unset 真的關：舊版 '0' 是 truthy 反而開啟，且 worker 重用時只設不清
  for (const k of ['MAPDBG', 'CDDBG', 'WINE_COOP_DEBUG', 'WINE_STALL_TRACE', 'WINE_PACE_TRACE']) if (!(msg.env && msg.env[k] && String(msg.env[k]) !== '0')) delete process.env[k];
  if (!A) {
    if (!msg.base) throw new Error('缺少 assets 或 base');
    const prog = (d, t, f) => post({ type: 'progress', done: d, total: t, file: f });
    try { A = await loadWineAssets((rel, fresh) => fetchWithCache(msg.base, rel, !!fresh), { onProgress: prog }); }
    catch (e) { post({ type: 'stderr', bytes: new TextEncoder().encode('資產驗證失敗，清除快取重試：' + e.message + '\n') }); A = await loadWineAssets((rel) => fetchWithCache(msg.base, rel, true), { onProgress: prog }); }
  }
  const mk = (mount, tree, writable) => { const o = new Overlay(new MemProvider(tree), mount); o.noManifest = true; o.writable = !!writable; return o; };
  const dllTree = {}, dllTree2 = {}, nlsTree = {};
  for (const [k, v] of Object.entries(msg.extraDlls || {})) if (!(k in A.dlls)) A.dlls[k] = v;   // 程式資料夾的 DLL（不覆蓋內建的）
  for (const [k, v] of Object.entries(A.dlls)) { dllTree[k] = v; dllTree2['i386-windows/' + k] = v; }
  // §2.164：app 目錄的 .snp（Storm SNet provider，如 Diablo battle.snp／standard.snp）併入
  // /usr/lib/wine/i386-windows 樹：ntdll 載入 provider 時先探測 builtin 路徑
  // （usr/lib/wine/i386-windows/<name>），找不到就回 STATUS_NO_SUCH_FILE、不再回退 app 目錄，
  // Storm 因此報「Invalid network provider name」。不覆蓋內建 DLL。
  // §2.225：內嵌 ddraw/dsound shim 覆蓋 app 目錄舊 shim（shim 修復隨 patch 出貨，不再靠手複製）
  // vendor-assets 分支若有比內嵌新的轉接層就用它（失敗一律退回內嵌；WINE_SHIM_REMOTE=0 關閉）
  let remoteShims = {};
  if (!(msg.env && (String(msg.env.WINE_SHIM_REMOTE) === '0' || String(msg.env.WINE_HOST_SHIMS) === '0'))) {
    const got = await loadRemoteShims({ shims: SHIMS, base: msg.shimBase });
    remoteShims = got.files;
    const lines = got.notes.concat(Object.keys(remoteShims).length ? ['採用遠端版本 ' + Object.keys(remoteShims).join(',')] : []);
    if (lines.length) post({ type: 'stderr', text: 'SHIM ' + lines.join('\nSHIM ') + '\n' });
  }
  // 直接掛載（msg.mounts）：終端機的 /mnt/<label> 由共享記憶體通道同步讀寫，不整包複製（見 mount_provider.js）
  const mounts = new Map();
  /* 停頓量測（env WINE_STALL_LOG=毫秒門檻，1＝1000；預設關）：兩次畫面呈現相隔超過門檻時，印出這段時間裡
   * 掛載讀檔（等主執行緒回覆）、C 槽與程式資料夾讀取、翻譯編譯各花多少毫秒；其餘＝客體執行與宿主呼叫。 */
  const stallOn = msg.env && +msg.env.WINE_STALL_LOG > 0 ? (+msg.env.WINE_STALL_LOG === 1 ? 1000 : +msg.env.WINE_STALL_LOG) : 0;
  let stallPrev = null, stallTc = null;   // v877：tcache 建立後掛上，stallSnap 讀 puts/evicted/rePuts
  const stallSnap = () => {
    const g = globalThis.__wineRasterStats || {}, bm = globalThis.__wineBitmapStats || {}, st = (globalThis.__wineCpu && globalThis.__wineCpu.stats) || {}, tc = stallTc && stallTc.busyStats ? stallTc.busyStats() : {}, o = { t: performance.now(), compile: st.compileMs || 0, blocks: st.compiled || 0, hits: st.tcacheHits || 0, misses: st.tcacheMisses || 0, puts: tc.tcPuts || 0, rePuts: tc.tcRePuts || 0, deduped: tc.tcDeduped || 0, evicted: tc.tcEvicted || 0, budgetDeferred: st.compileBudgetDeferred || 0, compileMaxMs: st.compileMaxMs || 0, compileWindowMaxMs: st.compileWindowMaxMs || 0, tcEntries: tc.tcEntries || 0, tcBytes: tc.tcBytes || 0, gDrawMs: g.drawMs || 0, gUploadMs: g.uploadMs || 0, gReadMs: g.readMs || 0, gPresentMs: g.presentMs || 0, gPresentMaxMs: g.presentMaxMs || 0, gSubmitMs: g.submitMs || 0, gSubmitMaxMs: g.submitMaxMs || 0, texBytes: g.texBytes || 0, texUploads: g.texUploads || 0, gpuDraws: g.draws || 0, submits: g.submits || 0, blits: g.blits || 0, reads: (g.colorReads || 0) + (g.zReads || 0), bitmapMs: bm.ms || 0, bitmapMaxMs: bm.maxMs || 0, wait: 0, calls: 0, ovl: 0, ovlBytes: 0 };
    for (const [, m] of mounts) { o.wait += m.be.waitMs || 0; o.calls += m.be.calls || 0; }
    const p = appMount && appMount.provider; if (p && p.stats) { o.ovl += p.stats.ms; o.ovlBytes += p.stats.bytes; }
    return o;
  };
  recInfo = { program: msg.exeName || '', frames: 0, io: () => { const s = stallSnap(); return s.wait + s.ovl; } };
  let stallDtLast = 0, stallDtPost = 0, stallDts = [], stallDtPrev = null;
  const stallMark = () => {
    recInfo.frames++;
    if (stallOn) { const now = performance.now(); if (stallDtLast) stallDts.push(now - stallDtLast); stallDtLast = now;   // v875 present dt 統計
      if (!stallDtPost) { stallDtPost = now; stallDtPrev = stallSnap(); }
      else if (now - stallDtPost >= stallOn && stallDts.length) { const d = stallDts.slice().sort((x, y) => x - y), n = stallSnap(), a = stallDtPrev || n;
        post({ type: 'stderr', text: '[wine] present 統計 frames=' + d.length + ' dtMedianMs=' + d[d.length >> 1].toFixed(1) + ' dtP90Ms=' + d[Math.min(d.length - 1, Math.floor(d.length * 0.9))].toFixed(1) + ' compileMs=' + Math.round(n.compile - a.compile) + ' blocks=' + (n.blocks - a.blocks) + ' tcacheHits=' + (n.hits - a.hits) + ' tcacheMisses=' + (n.misses - a.misses) + ' puts=' + (n.puts - a.puts) + ' rePuts=' + (n.rePuts - a.rePuts) + ' deduped=' + (n.deduped - a.deduped) + ' evicted=' + (n.evicted - a.evicted) + ' budgetDeferred=' + (n.budgetDeferred - a.budgetDeferred) + ' compileMaxMs=' + Math.round(n.compileMaxMs) + ' compileWindowMaxMs=' + Math.round(n.compileWindowMaxMs) + ' tcEntries=' + n.tcEntries + ' tcBytesMB=' + (n.tcBytes / 1048576).toFixed(1) + ' mountWaitMs=' + Math.round(n.wait - a.wait) + ' ovlMs=' + Math.round(n.ovl - a.ovl) + ' gpuDrawMs=' + Math.round(n.gDrawMs - a.gDrawMs) + ' gpuUploadMs=' + Math.round(n.gUploadMs - a.gUploadMs) + ' gpuReadMs=' + Math.round(n.gReadMs - a.gReadMs) + ' gpuPresentMs=' + Math.round(n.gPresentMs - a.gPresentMs) + ' gpuPresentMaxMs=' + Math.round(n.gPresentMaxMs) + ' gpuSubmitMs=' + Math.round(n.gSubmitMs - a.gSubmitMs) + ' gpuSubmitMaxMs=' + Math.round(n.gSubmitMaxMs) + ' texMB=' + ((n.texBytes - a.texBytes) / 1048576).toFixed(2) + ' texUploads=' + (n.texUploads - a.texUploads) + ' draws=' + (n.gpuDraws - a.gpuDraws) + ' submits=' + (n.submits - a.submits) + ' blits=' + (n.blits - a.blits) + ' reads=' + (n.reads - a.reads) + ' bitmapMs=' + Math.round(n.bitmapMs - a.bitmapMs) + ' bitmapMaxMs=' + Math.round(n.bitmapMaxMs) + '\n' });
        stallDts = []; stallDtPost = now; stallDtPrev = n; } }
    if (!stallOn) return;
    if (stallPrev && performance.now() - stallPrev.t < stallOn) { stallPrev = stallSnap(); return; }
    const n = stallSnap(), a = stallPrev; stallPrev = n;
    if (a) post({ type: 'stderr', text: '[wine] 畫面停頓 ' + Math.round(n.t - a.t) + ' 毫秒：掛載讀檔等待 ' + Math.round(n.wait - a.wait) + ' 毫秒（' + (n.calls - a.calls) + ' 次往返）、程式資料夾讀取 ' + Math.round(n.ovl - a.ovl) + ' 毫秒（' + Math.round((n.ovlBytes - a.ovlBytes) / 1024) + ' KB）、編譯 ' + Math.round(n.compile - a.compile) + ' 毫秒（' + (n.blocks - a.blocks) + ' 個區塊、快取命中 ' + (n.hits - a.hits) + '）\n' });
  };
  if (stallOn && !msg.rasterPresent && globalThis.__wineRasterPresent) {   // 量測工具自己掛的呈現掛鉤（gl-run）也要算畫格
    const prev = globalThis.__wineRasterPresent.stallPrev || globalThis.__wineRasterPresent;
    globalThis.__wineRasterPresent = Object.assign((canvas, r) => { stallMark(); return prev(canvas, r); }, { stallPrev: prev });
  }
  for (const m of msg.mounts || []) {
    const be = new ChannelBackend(m.sab, (x) => post(Object.assign({ type: 'mount', id: m.id }, x)), { poke: m.poke });
    mounts.set(m.id, { be, store: new FapMountFs(be, { label: m.label, writable: m.writable, maxBlocks: Math.max(16, Math.round(m.cacheMB || 256)) }) });
  }
  const shimInj = injectHostShims(msg.appFiles || {}, msg.env && msg.env.WINEDLLOVERRIDES,
    { builtin: !(msg.env && String(msg.env.WINE_HOST_SHIMS) === '0'), remote: remoteShims });   // WINE_HOST_SHIMS=0 關掉內建轉接層
  if (shimInj.replaced.length) post({ type: 'stderr', text: 'SHIM injected ' + shimInj.replaced.join(',') + ' overrides=' + shimInj.overrides + '\n' });
  for (const [k, v] of Object.entries(shimInj.files)) {
    const base = k.split('/').pop();
    if (/\.snp$/i.test(base) && !(base in A.dlls)) { dllTree2['i386-windows/' + base] = v; dllTree2[base] = v; }
    // shim 也放進 system32 樹：已安裝程式的 exe 目錄在 C 槽（不在 /.wine-exe），
    // native override 的 ddraw/dsound 等在 exe 目錄找不到時要能在 system32 找到 shim，
    // 否則載入直接 c0000135（天地劫實測：bink/mss 都 map 了，ddraw/dsound 沒出現）
    if (/\.dll$/i.test(base)) { dllTree[base] = v; dllTree2['i386-windows/' + base] = v; dllTree2[base] = v; }
  }
  for (const [k, v] of Object.entries(A.nls)) nlsTree[k] = k === 'c_950.nls' && process.env.WINE_SYSTEM_LOCALE === 'zh_TW' ? patchBig5Space(v) : v;
  // 整棵載入的程式資料夾（msg.exePath＝exe 在終端機裡的絕對路徑）：整個資料夾掛在 exe 旁邊（/.wine-exe，可寫覆蓋層），
  // 程式用「自己所在資料夾」找資料、寫存檔才對得上；寫過的檔案在結束時送回原資料夾。同名轉接層 DLL 不分大小寫蓋掉原檔（只在記憶體）。
  const appDir = msg.exePath && (msg.appMount || (msg.files && msg.files[msg.exePath])) ? msg.exePath.slice(0, msg.exePath.lastIndexOf('/')) : null;
  const gameTree = {};
  if (appDir !== null) {
    const shimNames = new Set(Object.keys(shimInj.files).map((n) => n.toLowerCase()));
    for (const [p, b] of Object.entries(msg.files)) if (p.startsWith(appDir + '/')) { const rel = p.slice(appDir.length + 1); if (!shimNames.has(rel.toLowerCase())) gameTree[rel] = b; }
  }
  const exeName = appDir === null ? msg.exeName : msg.exePath.slice(appDir.length + 1);
  const appTree = Object.assign({}, gameTree, { [exeName]: msg.exe }, shimInj.files);
  let appMount = null;   // 程式資料夾直接掛載：{ store, provider, cow }
  if (msg.appMount && mounts.has(msg.appMount.id)) {
    const { store } = mounts.get(msg.appMount.id);
    appMount = { store, base: msg.appMount.dir, provider: new MountProvider(store, msg.appMount.dir, { hide: new Set(Object.keys(shimInj.files).map((n) => n.toLowerCase())), extra: shimInj.files }) };
  }
  const appTop = appMount ? appMount.provider.list('') || [] : Object.keys(appTree).concat(Object.keys(msg.appFiles || {})).filter((n) => !n.includes('/'));
  if (appMount || appDir !== null) for (const n of appTop) if (/\.snp$/i.test(n) && !(n in A.dlls)) {   // 同上面 §2.164，整個資料夾載入或直接掛載時從那裡拿
    const b = appMount ? appMount.provider.read(n, 0, appMount.provider.stat(n).size) : appTree[n]; dllTree2['i386-windows/' + n] = b; dllTree2[n] = b;
  }
  const appHasFog = appTop.some((n) => n.toLowerCase() === 'fog.dll');
  const appOverlay = mk('/.wine-exe', appTree, true);
  if (appMount) appOverlay.provider = appMount.provider;
  const overlays = [
    mk('/wineprefix/drive_c/windows/system32', dllTree), mk('/usr/share/wine/nls', nlsTree),
    // appFiles：程式資料夾的附帶檔案（相對路徑 → Uint8Array），與 exe 同掛在 /.wine-exe
    // （如 Notepad++ 的 langs.xml／stylers.xml；沒有它們程式會跳「Load langs.xml failed」）
    appOverlay, mk('/usr/lib/wine', dllTree2),  // app 目錄可寫（§2.160）：遊戲存檔／角色檔寫在 exe 旁邊，唯讀 overlay 會讓 Diablo 跳 Unable to create character
  ];
  // 缺 DLL：啟動前先列出來；執行中找過卻沒有的，等程式沒開出視窗就結束時再說
  const lowDll = new Map(Object.keys(dllTree2).filter((k) => !k.includes('/')).concat(Object.keys(dllTree)).map((k) => [k.toLowerCase(), k])), inCDrive = (n) => ['system32/', 'system/', ''].some((d) => { try { return fs.existsSync('/tmp/wineprefix/drive_c/windows/' + d + n) || !!(cSaved && cSaved.ov.stat('windows/' + d + n)); } catch (_) { return false; } });
  const appLow = new Map(appTop.concat(Object.keys(shimInj.files)).map((k) => [k.toLowerCase(), k]));   // exe 旁邊的 DLL 與內建轉接層
  const findDll = (n) => { const k = lowDll.get(n); if (k) return dllTree2[k] || dllTree[k]; const x = appLow.get(n); if (x && shimInj.files[x]) return shimInj.files[x]; return !!x || inCDrive(n); };
  // 字型：資產含 fonts/ 就預設掛到 /usr/share/fonts（ReadFontDir 掃描）；msg.env.WINE_FONTS='0' 可關閉。資產沒有字型時不掛，與舊行為相同。
  // 使用者本機字型（msg.hostFonts，見 host_fonts.js）：讀到才掛，並把 FontSubstitutes 指向它們；沒有就與只有開源字型時相同。
  const fontOff = msg.env && msg.env.WINE_FONTS === '0';
  const hostTree = fontOff ? {} : hostFontTree(msg.hostFonts || {});
  const hostOn = Object.keys(hostTree).length > 0;
  const fontTree = Object.assign({}, A.fonts || {}, hostTree);
  if (Object.keys(fontTree).length && !fontOff) overlays.push(mk('/usr/share/fonts', fontTree));
  // 虛擬光碟（HANDOFF 2.124）：msg.cdromIso（ISO9660 bytes，host ISO／terminal 內建映像／
  // persistentStorage 預取映像）或 msg.cdromFiles（{相對路徑:bytes}，host 資料夾快照）掛成
  // D:（msg.cdromLetter 可改）。materialize 後以唯讀 overlay 掛 /wineprefix/virtual-media/<letter>，
  // plan 放 globalThis 供 unix_host.setupPrefix／wsrv_host.createDriveLinks 建 dosdevice 與
  // \DosDevices\<LETTER>:。沒有 cdrom 訊息時完全不掛，行為與舊版相同。
  delete globalThis.__faVirtualCdrom;
  delete globalThis.__faCdAudioSink;
  delete globalThis.__faPcmSink;
  if (globalThis.__faAudioPull) { try { globalThis.__faAudioPull.terminate(); } catch (_) { /* 上一輪已結束 */ } delete globalThis.__faAudioPull; }   // 同一 Worker 重跑：先停上一輪的定頻 tick
  // Glide 3（3dfx）轉 WebGL2（建在下面，換頁走同一條直接顯示）：有 OffscreenCanvas 才掛；WebGL2 內容到客體開 Glide 視窗時才建。WINE_GLIDE=0 關閉。
  delete globalThis.__faGlide;
  // OpenGL（opengl32 轉接層）的三角形轉 WebGL2：同樣用到才建內容。WINE_GL_GPU=0 關閉（走軟體繪圖）。
  // 換頁時直接把畫布交給頁面（與 ddraw 同一條 gui_bitmap 路），不讀回客體；WINE_GL_DIRECT=0 關閉。
  const glGate = createDirectGate(), glDirect = msg.env && String(msg.env.WINE_GL_DIRECT) === '0' ? null : {
    wins: glGate.wins, busy: (hwnd) => !globalThis.__wineRasterPresent || glGate.busy(hwnd),
    show: (canvas, r) => { if (globalThis.__wineForgetSurface) globalThis.__wineForgetSurface(r.hwnd); globalThis.__wineRasterPresent(canvas, r); },
  };
  if (typeof OffscreenCanvas !== 'undefined' && !globalThis.__faGlideExternal && !(msg.env && String(msg.env.WINE_GLIDE) === '0')) {
    globalThis.__faGlide = createGlideForward(() => new OffscreenCanvas(640, 480).getContext('webgl2', { antialias: false, depth: false, powerPreference: 'high-performance' }), { direct: glDirect });
  }
  const glHost = typeof OffscreenCanvas !== 'undefined' && !globalThis.__faGlideExternal && !(msg.env && String(msg.env.WINE_GL_GPU) === '0')
    ? createGlHost(() => new OffscreenCanvas(16, 16).getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' }),
      msg.env && msg.env.WINE_GL_STATS ? (s) => post({ type: 'stderr', text: 'GLSTAT ' + JSON.stringify(s) + '\n' }) : null, glDirect) : null;
  globalThis.__faGlHost = glHost;
  // Indeo 影片解碼：同一個掛點（m0_run.js 建好處理器後呼叫 attach）。解碼器第一次用到才下載；本機快取有就先取出。
  const indeoSource = createIndeoSource({ base: msg.indeoBase, bytes: msg.indeoWasm, url: msg.env && msg.env.WINE_INDEO_URL });
  await indeoSource.preload();
  const indeo = createIndeoHost(indeoSource, (t) => post({ type: 'stderr', text: '[wine] ' + t + '\n' })), glide = globalThis.__faGlide;
  globalThis.__faIndeoStats = indeo.stats;
  globalThis.__faGlide = { __proto__: glide || null, attach(cpu) { if (glide) glide.attach(cpu); if (glHost) glHost.attach(cpu); indeo.attach(cpu);
    // 存檔 pipe 才同步音訊：pcm_streams 進度＋pull 混音器佇列一起存；舊存檔只有 pcm_streams 形狀（streams 是陣列）也讀得回來
    cpu.saveParts.push({ name: 'pcm',
      save: () => { const s = globalThis.__faPcmStreams ? globalThis.__faPcmStreams.saveState() : null, p = globalThis.__faAudioPull ? globalThis.__faAudioPull.saveState() : null; return (s || p) ? { streams: s, pull: p } : null; },
      load(d) { const isNew = !!(d && d.streams && !Array.isArray(d.streams));
        if (globalThis.__faPcmStreams) globalThis.__faPcmStreams.loadState(isNew ? d.streams : d);
        if (globalThis.__faAudioPull) globalThis.__faAudioPull.loadState(isNew ? d.pull : null); } }); } };
  const audioStats = !!(msg.env && msg.env.WINE_AUDIO_STATS && String(msg.env.WINE_AUDIO_STATS) !== '0');   // 聲音統計行：預設關，每段聲音都掃一次樣本又寫一行終端機，遊戲中會讓頁面一直重畫
  // host pull 混音（audio_pull.js）：pcm_streams 與 CD audio 的 cd_audio 訊息先進混音器，
  // 定頻 20ms fill-buffer 混成單一 'wine-pull' 串流送頁面 cdAudio；fx 串流鏈（msg.audioFx，
  // 取樣器/本機直呼才傳得進函式）與 save sink（計輸出量，統計開時結束印 AUDIO_PULL）在此串接。
  // WINE_AUDIO_PULL=0 回舊 push 路（pcm_streams 直送頁面＋page_flow PCM hold）供 A/B。
  let audioPullSavedBytes = 0;
  const audioPull = (msg.env && String(msg.env.WINE_AUDIO_PULL) === '0') ? null : createAudioPullLive({ latencyMs: Math.min(1000, Math.max(20, Number(msg.env && msg.env.WINE_AUDIO_LATENCY_MS) || 80)),
    post, tickMs: 20,
    fx: Array.isArray(msg.audioFx) ? msg.audioFx.filter((f) => typeof f === 'function') : [],
    saveSink: { push: (b) => { audioPullSavedBytes += b.byteLength; } },
    worker: msg.audioWorker || null,
    expectAck: !!msg.flow, ackCtl: msg.flow && msg.flow.sab ? new Int32Array(msg.flow.sab) : null,
  });
  globalThis.__faAudioPull = audioPull;
  const audioPost = (m, opts) => { if (audioPull && audioPull.handle(m, opts)) return; if (m.data && typeof m.data !== 'string') m.data = Buffer.from(m.data).toString('base64'); post(m); };   // cd_audio 進混音器；stderr 等原樣送頁面
  if (msg.cdromIso || msg.cdromFiles || msg.cdromMount) {
    const cd = msg.cdromIso
      ? createVirtualCdrom({ device: new MemoryBlockDevice(msg.cdromIso, { readOnly: true, name: 'cdrom-iso' }), letter: msg.cdromLetter || 'D', audioTracks: msg.cdromAudioTracks || [] })
      : null;
    const files = cd ? {} : msg.cdromFiles || {}; // ISO 走 VolumeProvider 按需讀 sector，不整棵 materialize（256MB 上限擋 482MB+ 映像）
    const plan = cd ? cd.plan : require('../virtual_media.js').cdromMountPlan({ letter: msg.cdromLetter || 'D', volumeId: msg.cdromLabel || 'FOLDER', audioTrackCount: (msg.cdromAudioTracks || []).length });
    // Wine 以磁碟根目錄的 .windows-label／.windows-serial 檔回報 volume label/serial，
    // 以 HKLM\\Software\\Wine\\Drives 的 "d:"="cdrom" 決定 GetDriveType=DRIVE_CDROM(5)。
    const tree = Object.assign({}, files);
    if (plan.volumeId) tree['.windows-label'] = new TextEncoder().encode(plan.volumeId + '\n');
    tree['.windows-serial'] = new TextEncoder().encode('1234abcd\n');
    const cdOverlay = mk(plan.dosdevice.unixTarget, tree); overlays.push(cdOverlay);
    if (cd) cdOverlay.provider = new VolumeProvider(cd.volume, { extra: tree });   // ISO lazy provider（label/serial 走 extra）
    else if (msg.cdromMount && mounts.has(msg.cdromMount.id)) cdOverlay.provider = new MountProvider(mounts.get(msg.cdromMount.id).store, msg.cdromMount.dir, { extra: tree });   // 光碟資料夾直接掛載（唯讀）
    // audioTracks PCM 供 host cdrom_DeviceIoControl 組 TOC（HANDOFF 2.125）；
    // 資料夾掛載時 msg.cdromAudioTracks 是 [{title,pcm}] 原始形狀，一併正規化。
    plan.audioTracks = cd ? cd.audioTracks
      : (msg.cdromAudioTracks || []).map((tr, i) => ({ number: i + 2, title: tr.title || '', pcm: tr.pcm || tr.bytes || tr }));
    globalThis.__faVirtualCdrom = plan;
    fs.mkdirSync('/tmp' + plan.dosdevice.unixTarget, { recursive: true });
    post({ type: 'stderr', text: 'VIRTUAL_CDROM ' + plan.drive + ' label=' + (plan.volumeId || '') + ' files=' + Object.keys(files).length + '\n' });
    // CD audio 出口（HANDOFF 2.127）：wsrv_host 的 PLAY/PAUSE/RESUME/STOP 經此 sink
    // 分塊 post 給頁面；頁面端以 audio_host stream_open/stream_queue/stream_pause/
    // stream_clear 對映（id 固定 'wine-cdaudio'，44100Hz s16le stereo）。
    // 統計行（CD_AUDIO）走 stderr post，只在 WINE_AUDIO_STATS=1 時算和印；取樣器預設開，用來驗證 PCM 真的到達出口邊界（RMS/peak 非零）。
    globalThis.__faCdAudioSink = (ev) => {
      if (ev.action === 'play' && ev.pcm) {
        const pcm = ev.pcm instanceof Uint8Array ? ev.pcm : new Uint8Array(ev.pcm);
        audioPost({ type: 'cd_audio', action: 'open', id: 'wine-cdaudio', rate: 44100, channels: 2 }, { replace: true });   // CD play 從頭播：取代舊佇列
        const CHUNK = 196608;   // frame 對齊（4 的倍數）
        let chunks = 0, sumSq = 0, peak = 0, nonzero = 0;
        const dv = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
        if (audioStats) for (let i = 0; i + 1 < pcm.byteLength; i += 2) {
          const v = dv.getInt16(i, true); sumSq += v * v;
          const a = Math.abs(v); if (a > peak) peak = a; if (v) nonzero++;
        }
        for (let off = 0; off < pcm.byteLength; off += CHUNK) {
          audioPost({ type: 'cd_audio', action: 'queue', id: 'wine-cdaudio',
            data: pcm.slice(off, Math.min(pcm.byteLength, off + CHUNK)) });
          chunks++;
        }
        const samples = Math.floor(pcm.byteLength / 2);
        if (audioStats) post({ type: 'stderr', text: 'CD_AUDIO play sectors=' + ev.fromSector + '->' + ev.toSector +
          ' bytes=' + pcm.byteLength + ' chunks=' + chunks + ' peak=' + peak +
          ' rms=' + (samples ? Math.round(Math.sqrt(sumSq / samples) * 10) / 10 : 0) +
          ' nonzero=' + nonzero + '\n' });
      } else {
        audioPost({ type: 'cd_audio', action: ev.action, id: 'wine-cdaudio' });   // pause/resume/stop 進混音器（停取量／清佇列），不直送頁面
        if (audioStats) post({ type: 'stderr', text: 'CD_AUDIO ' + ev.action + '\n' });
      }
    };
  }
  // PCM 出口（HANDOFF 2.167）：dsound shim 的 framed PCM record 經
  // wsrv_host 攔截後送到這裡；以 pcm_bridge 正規化為 44100Hz stereo
  // s16le，走與 cd_audio 相同的 post 出口（id 'wine-pcm'，頁面
  // audio_host stream_queue）。統計行 PCM_AUDIO（WINE_AUDIO_STATS=1 才印）供 sampler 驗證
  // PCM 真的到達出口（RMS/peak/nonzero），不只看 API 成功。
  // §2.338 host 音訊增益：msg.audioGain（winecfg 設定，預設 1 零行為差）。
  // 套用點在 PCM 出口正規化後、統計/post 前，PCM_AUDIO peak/rms 與
  // 頁面 audio_host 收到的都是增益後樣本；削波由 applyAudioGainS16
  // clamp 保護並計數。CD audio 出口不套（本輪範圍 dsound PCM）。
  const audioGain = normalizeAudioGain(msg.audioGain);
  // 每個音效緩衝一條串流；開、關、上限都在 pcm_streams.js。輸出進 pull 混音器（audioPost），
  // 不再經 page_flow PCM hold 雙緩衝；只有 WINE_AUDIO_PULL=0 的舊路才用 page_flow hold。
  globalThis.__faPcmStreams = createPcmStreams({ post: audioPost, log: audioStats, gain: audioGain, Converter: PcmStreamConverter, applyGain: applyAudioGainS16, toBase64: (b) => Buffer.from(b).toString('base64'), raw: !!audioPull, flow: () => (audioPull ? null : pageFlow) });
  globalThis.__faPcmSink = globalThis.__faPcmStreams.push;
  if (msg.env && msg.env.WINE_AUDIO_LATENCY_MS) process.env.WINE_AUDIO_LATENCY_MS = String(msg.env.WINE_AUDIO_LATENCY_MS); else delete process.env.WINE_AUDIO_LATENCY_MS;
  if (msg.env && msg.env.WINE_JIT_CACHE) process.env.WINE_JIT_CACHE = String(msg.env.WINE_JIT_CACHE); else delete process.env.WINE_JIT_CACHE;
  // 宿主暫存區：兩個 wasm 模組與前綴登錄檔（wsrv_host／unix_host 以 os.tmpdir()＝/tmp 為根）
  fs.mkdirSync('/tmp/wineprefix/drive_c/windows/system32', { recursive: true });   // C: 磁碟的實體目錄（nt_to_unix_file_name 需要它存在；system32 的內容由覆蓋層提供）
  // 使用者設定檔目錄（wineboot 建立；user.reg 的 Shell Folders 指到 C:\users\user\…）。SHGetFolderPath 不加 CSIDL_FLAG_CREATE 時目錄必須存在，
  // 否則 SHGetDesktopFolder 回 E_UNEXPECTED，檔案對話框的「Save in」就是空的。
  for (const d of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos', 'Favorites', 'Templates', 'AppData/Roaming', 'AppData/Local'])
    fs.mkdirSync('/tmp/wineprefix/drive_c/users/user/' + d, { recursive: true });
  // 永久保存的 C 槽（msg.cDrive）：保存區的 drive_c/ 疊在內建 C 槽上，客體寫的由 CowSync 送回；登錄檔只存變更（reg_journal.js）。
  // cDrive.writable=false（另一個 Wine 正在用）：讀得到保存的內容，這次的變更只留在記憶體。
  let cSaved = null;
  if (msg.cDrive && mounts.has(msg.cDrive.id)) {
    const { store } = mounts.get(msg.cDrive.id); let saved = null;
    try { const n = store.statSync('/registry.json').size, b = new Uint8Array(n); store.readSync('/registry.json', b, 0, n); saved = JSON.parse(new TextDecoder().decode(b)); }
    catch (e) { if (e.code !== 'ENOENT') post({ type: 'stderr', text: '[wine] 保存的登錄檔讀不出來，這次用內建的：' + String((e && e.message) || e) + '\n' }); }
    if (msg.cDrive.writable) for (const d of ['/drive_c']) { try { store.statSync(d); } catch (_) { store.mkdirSync(d); } }
    cSaved = { store, writable: !!msg.cDrive.writable, reg: new RegJournal(require('../request_codes.json'), saved), ov: mk('/wineprefix/drive_c', {}, true), last: 0 };
    cSaved.ov.provider = new MountProvider(store, '/drive_c'); overlays.push(cSaved.ov);   // system32 的覆蓋層排在前面，仍然優先
  }
  globalThis.__wineRegJournal = cSaved ? cSaved.reg : null;
  // 安裝引擎寫入的登錄 journal（msg.registryJournal）：與 cDrive 保存的變更合併套用。
  // 宿主終端機 wine setup 把 registry.json 放在 prefix 保存區；sampler 以檔案帶入同一份。
  const installReg = msg.registryJournal ? new RegJournal(require('../request_codes.json'), msg.registryJournal) : null;
  fs.writeFileSync('/tmp/unix_min.wasm', A.unixWasm);
  fs.writeFileSync('/tmp/wsrv.wasm', A.wsrv);
  for (const [k, v] of Object.entries(A.prefix)) {
    let bytes = (hostOn && k === 'system.reg') ? Buffer.from(patchFontSubstitutes(Buffer.from(v).toString('utf8'), msg.hostFonts), 'utf8') : v;
    if (k === 'user.reg') bytes = Buffer.from(addGameDefaults(Buffer.from(bytes).toString('utf8') + UNISCRIBE_CJK), 'utf8');
    if (k === 'user.reg' && process.env.WINE_SYSTEM_LOCALE) bytes = Buffer.from(patchCodepages(Buffer.from(bytes).toString('utf8'), process.env.WINE_SYSTEM_LOCALE), 'utf8');
    if (k === 'system.reg') bytes = Buffer.from(addVideoDrivers(linkCjkFont(addOpenSubstitutes(Buffer.from(bytes).toString('utf8'), fontOff ? null : fontTree))), 'utf8');
    if (k === 'system.reg' && globalThis.__faVirtualCdrom) {
      const cd = globalThis.__faVirtualCdrom;
      bytes = Buffer.from(Buffer.from(bytes).toString('utf8') +
        '\n[Software\\\\Wine\\\\Drives] 1796898812\n#time=1dd8891e7a17f1c\n"' +
        cd.drive[0].toLowerCase() + ':"="cdrom"\n', 'utf8');
    }
    // MCI driver 查找（HANDOFF 2.126 根因）：winmm MCI_OpenMciDriver 以區段名 "MCI"
    // 查 CurrentVersion\\MCI（不是 prefix 已有的 MCI32），查不到才 fallback 到
    // system.ini [mci]（wineboot 會建、我們的 prefix 資產沒有 system.ini），兩者皆無
    // 就回 MCIERR_DEVICE_NOT_INSTALLED(306)／263——與 waveOut 裝置數無關。補 MCI 區段
    // （值同 MCI32／wine.inf system.ini [mci]）＋ Drivers32 cdaudio（OpenDriver 路徑）。
    // 有虛擬光碟才寫；WINE_MCI_ALL=1 時一律寫（播開場影片的程式沒掛光碟也需要）。預設關：
    // Half-Life: Uplink 開場影片播得出來之後，進遊戲約 11 秒會偶發停住（原因未查，見交接 9.8）。
    if (k === 'system.reg') bytes = Buffer.from(Buffer.from(bytes).toString('utf8') +
      '\n[Software\\\\Microsoft\\\\Windows NT\\\\CurrentVersion\\\\MCI] 1796898812\n#time=1dd8891e7a17f1c\n' +
      '"CDAudio"="mcicda.dll"\n"cdaudio"="mcicda.dll"\n"WaveAudio"="mciwave.dll"\n' +
      '"Sequencer"="mciseq.dll"\n"AVIVideo"="mciavi32.dll"\n"MPEGVideo"="mciqtz32.dll"\n' +
      '\n[Software\\\\Microsoft\\\\Windows NT\\\\CurrentVersion\\\\Drivers32] 1796898812\n#time=1dd8891e7a17f1c\n' +
      '"cdaudio"="mcicda.dll"\n"CDAudio"="mcicda.dll"\n', 'utf8');
    // 回報給客體的 Windows 版本（msg.env.WINE_WINVER，例 winxp；'0' 關）。沒指定時，Blizzard 舊遊戲（程式資料夾有 fog.dll，
    // 如 Diablo II 1.13）用 winxp：它檢查 CRITICAL_SECTION 的除錯資訊，Wine 只在 6.2 以前的版本配置，否則啟動時在 fog.dll 無窮遞迴。
    if (k === 'user.reg') {
      // 同一類老遊戲的磁碟空間上限（msg.env.WINE_DISK_CAP_MB 可指定，'0' 關），見 wsrv_host.js fillStatvfs
      { const c = msg.env && msg.env.WINE_DISK_CAP_MB; process.env.WINE_DISK_CAP_MB = c !== undefined ? String(c) : appHasFog ? '1900' : '0'; }
      let ver = msg.env && msg.env.WINE_WINVER;
      if (ver === undefined && appHasFog) ver = 'winxp';
      if (ver && String(ver) !== '0' && /^[a-z0-9]+$/.test(ver)) bytes = Buffer.from(Buffer.from(bytes).toString('utf8') +
        '\n[Software\\\\Wine] 1796898812\n#time=1dd8891e7a17f1c\n"Version"="' + ver + '"\n', 'utf8');
    }
    if (cSaved && /\.reg$/.test(k)) bytes = Buffer.from(cSaved.reg.apply(k, Buffer.from(bytes).toString('utf8')), 'utf8');   // 保存的變更最後套用；上面的修補不會進到紀錄
    if (installReg && /\.reg$/.test(k)) bytes = Buffer.from(installReg.apply(k, Buffer.from(bytes).toString('utf8')), 'utf8');
    fs.writeFileSync('/tmp/wineprefix/' + k, bytes);
  }
  // Wine 的除錯輸出預設全關（原生 wine 預設會印 fixme:；網頁終端機不顯示這些；msg.env.WINEDEBUG 可覆蓋，例如 'fixme+all'）
  require('../wsrv_host.js').ENV.WINEDEBUG = (msg.env && msg.env.WINEDEBUG) || '-all';
  // DLL override（例：'ddraw=native' 讓遊戲目錄的 ddraw shim 蓋過 builtin，HANDOFF 2.121）
  if (shimInj.overrides) require('../wsrv_host.js').ENV.WINEDLLOVERRIDES = shimInj.overrides;   // §2.225 含 shim 注入補的 native
  // 檔案橋接：終端機的虛擬檔案系統（含 FAP 掛載）以「預載快照」交給 Worker，放進宿主記憶體檔案系統的 /tmp/<終端機路徑>，
  // Wine 的 Unix 路徑 /work/x 與 Windows 路徑 Z:\work\x 就直接對到同一份；執行結束後把新增或被改過的檔案送回主執行緒寫回終端機。
  const before = {};
  for (const [p, b] of Object.entries(msg.files || {})) {
    if (appDir !== null && p.startsWith(appDir + '/')) continue;   // 已在 exe 旁的覆蓋層，不重複放
    fs.mkdirSync('/tmp' + p.slice(0, p.lastIndexOf('/')) || '/tmp', { recursive: true });
    fs.writeFileSync('/tmp' + p, b); before[p] = b.length + ':' + hashOf(b);
  }
  // 行程的目前資料夾：沒指定時用 WSL 登入的家目錄（/home/user），不用 '/'（那會讓 Z:\\ 根目錄成為預設資料夾，對話框會逐一取圖示而極慢）
  // 目前資料夾在程式資料夾裡：跟著換到覆蓋層的對應位置（遊戲用相對路徑讀資料）
  let cwd0 = msg.cwd || '/home/user';
  if (appDir !== null && (cwd0 === appDir || cwd0.startsWith(appDir + '/'))) cwd0 = '/.wine-exe' + cwd0.slice(appDir.length);
  // 已安裝程式：cwd/exeDir 在 C 槽保存區（/wineprefix/drive_c/Program Files/...），直接用該目錄，不建 /tmp 鏡像
  const installedDir = typeof msg.exeDir === 'string' && msg.exeDir.startsWith('/wineprefix/drive_c/') ? msg.exeDir : null;
  if (!installedDir) fs.mkdirSync('/tmp' + cwd0, { recursive: true });
  const ntdll = Buffer.from(A.dlls['ntdll.dll']);
  // §2.347 overlay 跨 session 持久化（預設關，零行為差）：msg.overlayImport（宿主存的 bundle）
  // 還原進 COW 目錄＋whiteouts，存檔/角色檔跨 session 存活；結束時 msg.overlayPersist 則
  // post overlay_export 整包供宿主存。失敗只當無存檔，不擋執行。
  const cowDir = require('../wsrv_host.js').HOST_ROOT + '/.wine-exe';
  const syncers = [];   // 寫回器：直接掛載的程式資料夾（之後還有 C 槽）
  if (appMount) {
    const shimNames = new Set(Object.keys(shimInj.files).map((n) => n.toLowerCase()));
    appMount.cow = new CowSync({ fs, cowDir, store: appMount.store, base: appMount.base, provider: appMount.provider, whiteouts: appOverlay.whiteouts, skip: (rel) => shimNames.has(rel.toLowerCase()),
      onUnsaved: (rel, bytes, why, again) => post({ type: 'file_unsaved', again, path: appDir + '/' + rel, bytes: bytes ? Uint8Array.from(bytes) : null, reason: why }) });
    syncers.push(appMount.cow); overlays.links = [[appDir, '/.wine-exe']];
    // 同一個掛載的其他資料夾（Z:\\mnt\\<label>\\…、目前資料夾在別處時）也看得到、寫得回去
    if (appMount.base !== '/') for (const [id, m] of mounts) {
      if (msg.cDrive && id === msg.cDrive.id) continue;   // 私有的 C 槽不出現在 /mnt
      fs.mkdirSync('/tmp/mnt/' + id, { recursive: true });
      const at = '/mnt/' + id, ov = mk(at, {}, true), out = (rel) => (at + '/' + rel + '/').startsWith(appDir + '/');
      ov.provider = new MountProvider(m.store, '/'); overlays.push(ov);
      syncers.push(new CowSync({ fs, cowDir: require('../wsrv_host.js').HOST_ROOT + at, store: m.store, base: '/', provider: ov.provider, whiteouts: ov.whiteouts, skip: out,
        onUnsaved: (rel, bytes, why, again) => post({ type: 'file_unsaved', again, path: at + '/' + rel, bytes: bytes ? Uint8Array.from(bytes) : null, reason: why }) }));
    }
  }
  if (cSaved && cSaved.writable) {
    const root = '/tmp/wineprefix/drive_c', c = new CowSync({ fs, cowDir: root, store: cSaved.store, base: '/drive_c', provider: cSaved.ov.provider, whiteouts: cSaved.ov.whiteouts,
      onUnsaved: (rel, bytes, why, again) => { if (!again) post({ type: 'stderr', text: '[wine] C 槽的 ' + (rel || '\\') + ' 沒有保存：' + why + '\n' }); } });
    for (const d of fs.__dirs(root + '/')) c.done.set('d:' + d.slice(root.length + 1), 1);   // 宿主自己建的空資料夾不存
    const poll = c.poll.bind(c); c.poll = (busy) => {   // 登錄檔跟著同一個節流
      if (cSaved.reg.dirty) { cSaved.reg.dirty = false; try { cSaved.store.replaceSync('/registry.json', new TextEncoder().encode(JSON.stringify(cSaved.reg))); } catch (e) { cSaved.reg.dirty = true; throw e; } }
      const r = poll(busy); if (cSaved.store.dirtyCount()) cSaved.store.flush({ force: true }); return r; };   // 只有持有鎖的這一個在寫，沒有外部修改可保護
    syncers.push(c);
  }
  const lacking = missingDlls(exeName, msg.exe, findDll), dllWatch = new DllWatch(overlays[0], (n) => !!findDll(n)); let sawWindow = false;
  if (lacking.length) post({ type: 'stderr', text: '[wine] 找不到 DLL，程式無法啟動：' + lacking.map((x) => x.dll + '（' + x.by + ' 需要）').join('、') + '\n[wine] 內建的 DLL 缺少時，請更新 Wine 資產；程式自己的 DLL 請放在 exe 旁邊\n' });
  let statAt = 0;   // WINE_MOUNT_STATS=1：執行中每 10 秒也送一次統計（不印文字），被中斷的程式才量得到
  const tickAll = () => { if (msg.env && String(msg.env.WINE_MOUNT_STATS) === '1' && Date.now() - statAt > 10000) { statAt = Date.now(); reportMounts(mounts, [], post, { env: {} }); } for (const s of syncers) { try { s.tick(); } catch (e) { post({ type: 'stderr', text: '[wine] 寫回失敗：' + String((e && e.message) || e) + '\n' }); } } };
  if (syncers.length) overlays.onHostClose = tickAll;
  if (msg.overlayImport) {
    try {
      const s = importOverlayToCow(fs, cowDir, msg.overlayImport, appOverlay.whiteouts);
      post({ type: 'stderr', text: 'OVERLAY imported files=' + s.files + ' whiteouts=' + s.whiteouts + ' bytes=' + s.totalBytes + '\n' });
    } catch (e) { post({ type: 'stderr', text: 'OVERLAY import rejected: ' + e.message + '\n' }); }
  }
  // §2.348 隨時匯出：客體不正常結束（sampler 牆鐘截止、宿主關閉 Worker 前）時，
  // 結束路徑的 overlay_export 不會跑到，存檔會丟。把匯出抽成函數並掛 global hook，
  // sampler finish／宿主可在終止前呼叫；msg.overlayPersist 未開時 no-op（零行為差）。
  const exportOverlayNow = () => {
    if (!msg.overlayPersist) return null;
    try {
      const bundle = collectOverlayFromCow(fs, cowDir, appTree, appOverlay.whiteouts);
      post({ type: 'stderr', text: 'OVERLAY export files=' + bundle.files.length + ' whiteouts=' + bundle.whiteouts.length + ' bytes=' + bundle.totalBytes + '\n' });
      post({ type: 'overlay_export', bundle });
      return bundle;
    } catch (e) { post({ type: 'stderr', text: 'OVERLAY export failed: ' + e.message + '\n' }); return null; }
  };
  globalThis.__wineOverlayExportNow = exportOverlayNow;
  // §2.216 翻譯快取持久化：jit 開且未以 msg.tcache=false 關閉時，IndexedDB 預載現行版條目
  // （無 IndexedDB 的環境 backend=null，退化為記憶體快取）；msg.tcacheImport（FAP/檔案帶回的
  // bundle bytes）整包匯入；結束時 msg.tcacheExport 則 post 回整包供宿主存 FAP。
  // 全部失敗只當冷啟，不擋執行（正確性不依賴快取）。
  // 有界量化分母 progBytes＝主程式＋全部 DLL（內建/附帶，含 Wine PE）＋patch（shim）總量：
  // 累計編譯量 scanBytes 最差不應超過它；tcache 記憶體/preload/預編亦以它為預算上限
  // （2026-12-27 使用者定調），超過＝重複編譯/快取失效/條目膨脹，log 與忙碌狀態直接揭露。
  const progBytes = (() => {
    const seen = new Set(); let n = 0;
    const add = (b) => { if (b && b.length && !seen.has(b)) { seen.add(b); n += b.length; } };
    add(msg.exe);
    for (const v of Object.values(A.dlls || {})) add(v);   // 含程式資料夾 extraDlls（上方已併入）
    for (const v of Object.values(shimInj.files || {})) add(v);   // patch/轉接層
    for (const [k, v] of Object.entries(gameTree || {})) if (/\.(exe|dll|snp)$/i.test(k)) add(v);
    if (appMount) for (const name of appTop) if (name !== exeName && /\.(exe|dll|snp)$/i.test(name)) {
      try { const s = appMount.provider.stat(name); if (s && s.size) n += s.size; } catch (_) { /* 讀不到就不計入分母 */ }
    }
    return n;
  })();
  let tcache = null;
  if (msg.jit && msg.tcache !== false) {
    try {
      const version = require('../../x86_jit.js').TCACHE_VERSION || 0;
      tcache = createTcache({ version, releaseCompiledBytes: !msg.tcacheExport, appId: msg.tcacheApp || msg.exeName || undefined, maxBytes: msg.tcacheMaxBytes || undefined, maxEntries: msg.tcacheMaxEntries || undefined,
        programBytes: msg.tcacheProgramBytes || progBytes, preloadHotBytes: msg.tcachePreloadHotBytes || undefined,   // 總量有界：記憶體/preload/預編不超程式總量（msg.tcacheProgramBytes 可覆寫分母做 A/B）
        modPrecompile: msg.tcachePrecompile !== false, modPrecompileConcurrency: 8,   // 讓出改 MessageChannel 後每次只輪到一批回呼，併發 4 預編慢一倍（tools/yield_loop_test/tcache_bench.js）
        modPrecompileMaxBytes: msg.tcachePrecompileBytes || 64 * 1024 * 1024,   // 256 MB 預算的 RSS 約 +384 MB，連同 512 MB 快取本體逼近 900 MB；64 MB 只預編目前遊戲最熱的模組   // 預載後背景先編好模組，命中時不必同步編譯；msg.tcachePrecompile=false 關
        backend: createIndexedDbBackend({}) });   // §2.300 512MB/32768 預設＋以 exeName 整包淘汰
      let imp = 0;
      if (msg.tcacheImport) { try { imp = tcache.importBundle(msg.tcacheImport); } catch (e) { post({ type: 'stderr', text: 'TCACHE import rejected: ' + e.message + '\n' }); } }
      // §2.277 preload 背景化：先跑 guest，IndexedDB 全量讀（實測約 1.5-3.3 秒、利用率約 48%）
      // 不再擋啟動；preload 完成前 miss 先編譯 put，preload 不覆蓋同 key（tcache_store）。
      // msg.tcachePreloadBg=false 回舊 await 行為（A/B）。
      stallTc = tcache;   // v877 present 統計讀 tcache churn
      if (recInfo) recInfo.queue = () => ({ ...tcache.busyStats(), jitQueue: globalThis.__wineCpu && globalThis.__wineCpu._batchQ ? globalThis.__wineCpu._batchQ.size : 0, smc: globalThis.__wineCpu && globalThis.__wineCpu.stats ? (globalThis.__wineCpu.stats.smc || 0) : 0, smcPages: globalThis.__wineCpu && globalThis.__wineCpu.smcPages ? globalThis.__wineCpu.smcPages.size : 0, smcCompiles: globalThis.__wineCpu && globalThis.__wineCpu.stats ? (globalThis.__wineCpu.stats.smcJitCompiles || 0) : 0 });
      const reportPre = (pre) => { const s = tcache.stats(); post({ type: 'stderr', text: 'TCACHE version=' + version + ' preloaded=' + pre + ' imported=' + imp + ' entries=' + s.entries + ' bytes=' + s.bytes + '/' + s.budgetBytes + ' programBytes=' + s.programBytes + ' candidate=' + s.preloadCandidateEntries + '/' + s.preloadCandidateBytes + ' selected=' + s.preloadSelectedEntries + '/' + s.preloadSelectedBytes + ' materialized=' + s.preloadMaterializedBytes + ' scanned=' + s.preloadScannedEntries + '/' + s.preloadScannedBytes + ' stale=' + s.preloadStaleEntries + ' other=' + s.preloadOtherEntries + '/' + s.preloadOtherBytes + ' skipped=' + s.preloadSkippedEntries + '/' + s.preloadSkippedBytes + ' preloadMs=' + s.preloadMs + '\n' });
        if (tcache.preloadBackground) tcache.preloadBackground.then(() => { const b = tcache.stats(); post({ type: 'stderr', text: 'TCACHE preload-bg done preloaded=' + b.preloaded + ' entries=' + b.entries + ' bytes=' + b.bytes + '/' + b.budgetBytes + ' backgroundMs=' + b.preloadBackgroundMs + '\n' }); }); };
      if (msg.tcachePreloadBg === false) reportPre(await tcache.preload());
      else tcache.preload().then(reportPre, () => reportPre(0));
    } catch (e) { tcache = null; post({ type: 'stderr', text: 'TCACHE disabled: ' + String(e && e.message || e) + '\n' }); }
  }
  if (globalThis.__winePhase) globalThis.__winePhase('setupDone');   // 啟動分段量測 hook（sampler 設定；正式版未設定時為 no-op，§2.104）
  // guest ExitProcess 以 exit(code) 例外拋出（HANDOFF 2.124 probe 發現）：先接住，
  // 仍做下方檔案寫回，再把 exit code 當正常結束回傳，否則客體寫的檔案全丟失。
  // 背景暖機：msg.modWarm＝true 或 { min, maxWait, maxQueue } 才開（預設關）
  const modWarmOpt = msg.modWarm !== undefined ? msg.modWarm : (msg.env && String(msg.env.WINE_MOD_WARM).trim() === '1' ? true : undefined);   // v879 export WINE_MOD_WARM=1 開背景暖機（預設關，A/B）
  const modWarm = modWarmOpt && msg.jit ? createModWarm(modWarmOpt === true ? {} : modWarmOpt) : null; globalThis.__faModWarm = modWarm;
  const wins = new Map();   // 頁面上目前的視窗：hwnd → [x, y, w, h]（讀檔後要照存檔的重建）
  topWindow = () => { for (const h of wins.keys()) return h; return 0; };
  // 內建主控台視窗（console_host.js）：主控台程式（msg.console.window）或視窗程式呼叫 AllocConsole 時才會用到
  const conOf = () => { const c = globalThis.__wineCpu, u = c && c.wineHost && c.wineHost(); return u && u.con; };
  const con = msg.live && msg.console ? { window: !!msg.console.window, defaultCp: CODEPAGE[process.env.WINE_SYSTEM_LOCALE] || msg.console.cp || 437, now: realNow, log: msg.console.log ? (t) => post({ type: 'stderr', text: 'CONDRV ' + t + '\n' }) : null,
    open: (hwnd, w, h) => { sawWindow = true; post({ type: 'gui_window', hwnd, x: 0, y: 0, w, h, con: true }); },
    frame: (f) => { const m = Object.assign({ type: 'gui_frame' }, f); if (pageFlow) pageFlow.frame(m); else post(m, [f.rgba.buffer]); } } : undefined;
  let r, onReady = null; stateSlots = null; heldKeys.clear();
  if (con && con.window) onReady = () => post({ type: 'state', op: 'ready', supported: false, reason: '主控台程式還不能存檔' });
  else if (msg.live) {
    try {
      const names = (t) => Object.keys(t).sort().map((k) => k + ':' + t[k].length).join('\n');
      const fp = await fingerprint([msg.exe]), host = await fingerprint([A.unixWasm, A.wsrv]), pack = await fingerprint([A.unixWasm, A.wsrv, names(dllTree) + names(dllTree2) + names(A.nls)]);
      const roots = [...new Set([...Object.keys(msg.files || {}).map((p) => p.split('/')[1]), ...(msg.cwd ? [msg.cwd.split('/')[1]] : [])])].filter(Boolean);
      const rules = createFileRules({ fs, overlays, syncers, roots, statics: ['/tmp/unix_min.wasm', '/tmp/wsrv.wasm'], seeded: before, hashOf: (b) => b.length + ':' + hashOf(b) });
      const slots = createStateSlots({ post, cpu: () => globalThis.__wineCpu, now: realNow, realNow, store: opfsStore(), fp, pack, host, program: { name: exeName, args: msg.args || [] }, rules,
        beforeSave: () => ({ wins: [...wins], held: [...heldKeys] }),
        afterLoad(x, cpu) {
          if (pageFlow) for (const h of wins.keys()) pageFlow.gone(h);   // 還沒送出的舊畫面作廢
          const was = new Map((x && x.wins) || []); for (const h of [...wins.keys()]) if (!was.has(h)) { wins.delete(h); glGate.gone(h); post({ type: 'gui_window', hwnd: h, x: 0, y: 0, w: 0, h: 0, gone: true }); }
          glGate.wins.clear(); for (const [h, [px, py, w, hh]] of was) { wins.set(h, [px, py, w, hh]); post({ type: 'gui_window', hwnd: h, x: px, y: py, w, h: hh }); }
          const unix = cpu.wineHost(), c = unix.ctx, u8 = c.u8();   // GDI 畫的視窗整面重送；顯示卡直接顯示的等下一格
          for (const s of unix.guiState.get().guiSurfaces.values()) if (was.has(s.hwnd) && s.bits >= 0 && s.bits + s.sw * s.sh * 4 <= u8.length && c.onGuiFlush) c.onGuiFlush({ hwnd: s.hwnd, x: 0, y: 0, w: s.sw, h: s.sh, sw: s.sw, sh: s.sh, bits: u8.subarray(s.bits, s.bits + s.sw * s.sh * 4) });
          for (const k of (x && x.held) || []) if (!heldKeys.has(k)) unix.srv.inputEvents.push(typeof k === 'string' ? { t: MOUSE_UP[k] } : { t: 'key', vk: k, up: true });
          require('../wsrv_host.js').cdAudioResync();
        } });
      onReady = () => { stateSlots = slots; post({ type: 'state', op: 'ready', supported: true, dir: 'wine-states/' + fp, compat: { format: require('../savestate.js').VERSION, host, abi: require('../savestate.js').SHIM_ABI } }); };
    } catch (e) { onReady = () => post({ type: 'state', op: 'ready', supported: false, reason: '這個瀏覽器不能存放狀態存檔（' + String((e && e.message) || e) + '）' }); }
  }
  // 編譯/轉換忙碌狀態回報（標題列）：每 250ms 送原始計數，頁面做狀態機與節流；閒置不送，只補送一次閒置讓頁面轉就緒。WINE_BUSY=0 關。
  let busyTimer = null;
  if (!(msg.env && String(msg.env.WINE_BUSY) === '0')) {
    let lastCompileMs = 0, postedBusy = false;
    busyTimer = setInterval(() => {
      try {
        const cpu = globalThis.__wineCpu, st = (cpu && cpu.stats) || {}, tc = tcache && tcache.busyStats ? tcache.busyStats() : {};
        const ts = (() => { try { return tcache && tcache.stats ? tcache.stats() : {}; } catch (_) { return {}; } })();
        const cp = st.compileParts || {};
        const m = { type: 'busy', jitQueue: cpu && cpu._batchQ ? cpu._batchQ.size : 0, compiled: st.compiled || 0, compileMs: Math.round(st.compileMs || 0),
          progBytes, scanBytes: Math.round(st.scanBytes || 0), wasmBytes: Math.round(cp.bytes || 0),
          liveBlocks: cpu && cpu.blocks ? cpu.blocks.size : 0, flushes: st.flushes || 0, evicted: st.evicted || 0,
          tcHits: st.tcacheHits || 0, tcMiss: st.tcacheMisses || 0, smcCompiles: st.smcJitCompiles || 0,
          tcEntries: ts.entries || 0, tcBytes: ts.bytes || 0, tcMaxEntries: ts.maxEntries || 0, tcMaxBytes: ts.maxBytes || 0,
          preBytes: ts.modPrecompileBytes || 0, tcPuts: ts.puts || 0, tcEvicted: ts.evicted || 0,
          preQueue: tc.preQueue || 0, preActive: tc.preActive || 0, preDone: tc.preDone || 0, preTotal: tc.preTotal || 0, preloading: !!tc.preloading, preRemain: tc.preRemain || 0, preRemainBytes: tc.preRemainBytes || 0, preSelected: tc.preSelected || 0, preScanned: tc.preScanned || 0, preCandidate: tc.preCandidate || 0,
          preLoadedBytes: tc.preLoadedBytes || 0, preTotalBytes: tc.preTotalBytes || 0, preCandidateBytes: tc.preCandidateBytes || 0,
          warmPending: modWarm && modWarm.pending ? modWarm.pending() : 0 };
        const busyNow = m.jitQueue + m.preQueue + m.preActive + m.warmPending > 0 || m.preloading || m.compileMs - lastCompileMs >= 25;
        lastCompileMs = m.compileMs;
        if (busyNow || postedBusy) post(m);
        postedBusy = busyNow;
      } catch (_) { /* 狀態回報失敗不影響執行 */ }
    }, 250);
    if (busyTimer && busyTimer.unref) busyTimer.unref();
  }
  try {
  r = await runEmulator(null, Buffer.from(msg.exe), ntdll, {
    init: true, real: true, overlays, exeName, exeDir: installedDir || '/.wine-exe', cwd: cwd0, args: msg.args || [], trace: null,
    jit: msg.jit, auxSpawn: (process.env.WINE_AUDIO_WORKER === '1' && msg.auxSpawn) ? (req) => {   // 主 worker post 給宿主頁面開 aux worker（同一份 FA_WINE_CONSOLE_SRC）；terminate 通知頁面回收
      post({ type: 'aux_spawn', memory: req.memory, mailboxSab: req.mailboxSab, memBytes: req.memBytes, topOffset: req.topOffset, cacheEntries: req.cacheEntries, thread: req.thread, jit: !!msg.jit, jitEnable: msg.jitEnable || '' });
      return { terminate: () => { try { post({ type: 'aux_stop' }); } catch (_) { /* 頁面已離開 */ } } };
    } : undefined, jitThreshold: msg.jitThreshold, jitDeferInstr: msg.jitDeferInstr, jitDeferThreshold: msg.jitDeferThreshold, jitEnable: msg.jitEnable, accel: msg.accel, modWarm, batchCompile: msg.batchCompile !== undefined ? msg.batchCompile : !!(msg.env && String(msg.env.WINE_BATCH_COMPILE).trim() === '1'), jitCompileBudgetMs: (msg.env && msg.env.WINE_COMPILE_BUDGET_MS !== undefined && isFinite(+msg.env.WINE_COMPILE_BUDGET_MS)) ? +msg.env.WINE_COMPILE_BUDGET_MS : undefined, jitCompileBudgetWindowMs: (msg.env && msg.env.WINE_COMPILE_BUDGET_WINDOW_MS !== undefined && isFinite(+msg.env.WINE_COMPILE_BUDGET_WINDOW_MS)) ? +msg.env.WINE_COMPILE_BUDGET_WINDOW_MS : undefined, translationCache: tcache || undefined,   // v880 export WINE_COMPILE_BUDGET_MS=2/0 調同步編譯預算（預設 6ms/33ms 不變，A/B）   // v879 batchCompile: export WINE_BATCH_COMPILE=1 湊批合併 Module（預設關，A/B）   // §2.216   // 翻譯器：預設關閉（msg.jit＝true 才開）；門檻 msg.jitThreshold（預設 50）
    input: msg.input, inputDebug: msg.inputDebug,   // 輸入注入腳本（事件陣列，見 wsrv_host.js setInput）；沒有就不注入
    console: con, live: msg.live ? withConsole(withTick(makeLive(msg.inputSab), syncers, tickAll), con && conOf) : undefined,   // 即時輸入（msg.live＝true 才啟用；pushLiveInput）
    onStdout: (b) => post({ type: 'stdout', bytes: b }), onStderr: (b) => post({ type: 'stderr', bytes: b }),
    // GUI 程式：視窗表面的更新（髒矩形，BGRA→RGBA）送回主執行緒，畫到 @gui 畫布
    screen: msg.screen || [1024, 768], nativeScreen: msg.nativeScreen,   // §2.721 undefined=預設開（有 screen 時 createwindow）；false/'off' 關
    onReady: () => { if (onReady) onReady(); },
    onGuiWindow: (f) => { sawWindow = true; if (f.gone) wins.delete(f.hwnd >>> 0); else wins.set(f.hwnd >>> 0, [f.x, f.y, f.w, f.h]); if (f.gone && pageFlow) pageFlow.gone(f.hwnd); if (f.gone) glGate.gone(f.hwnd >>> 0); post({ type: 'gui_window', hwnd: f.hwnd, x: f.x, y: f.y, w: f.w, h: f.h, gone: f.gone }); },
    onGuiFlush: (f) => {
      stallMark();
      glGate.gdi(f.hwnd >>> 0);
      // §2.466 present timing (analysis-only): BGRA->RGBA convert cost per flush,
      // frames/px/bytes/bySize; sampler exposes as presentStats. Two now() per frame.
      const _ps = globalThis.__winePresentStats || (globalThis.__winePresentStats = { frames: 0, px: 0, fullPx: 0, bytes: 0, convertMs: 0, maxMs: 0, bySize: {}, byHwnd: {}, presentMode: msg.presentMode || null, seenMain: false, seenSub: false, suppressed: 0, suppressedPx: 0, blankFrames: 0, suppressedBlank: 0, sentBlank: 0, lastContentMain: -1e9, lastContentSub: -1e9, blankDiag: {}, lastPresentT: 0, gapN: 0, gapMs: 0, gapMaxMs: 0, gapHist: {} });   // r740 gap hist
      // presentMode knob (default off, zero behavior change): 'main' keeps only the
      // screen-sized surface, 'native' keeps only sub-screen surfaces. Suppression
      // starts only after BOTH classes were seen, so single-window apps are untouched.
      if (msg.presentMode === 'main' || msg.presentMode === 'native' || msg.presentMode === 'auto') {
        const _scr = msg.screen || [1024, 768];
        const _isMain = f.sw === _scr[0] && f.sh === _scr[1];
        if (_isMain) _ps.seenMain = true; else _ps.seenSub = true;
        if (msg.presentMode === 'auto') {
          // content-aware: stride-sample the dirty rect; near-uniform = blank.
          // Suppress a blank frame only when the OTHER class showed content
          // within 2s, so a genuinely blank screen still reaches the host.
          const _now = performance.now();
          let _blank = false;
          if (f.w > 0 && f.h > 0 && f.bits && f.bits.length >= f.sw * f.sh * 4) {
            const _step = Math.max(1, Math.floor(Math.sqrt((f.w * f.h) / 512)));
            let _n = 0, _same = 0, _c0 = -1;
            for (let _y = 0; _y < f.h; _y += _step) for (let _x = 0; _x < f.w; _x += _step) {
              const _si = ((f.y + _y) * f.sw + f.x + _x) * 4;
              const _c = (f.bits[_si] << 16) | (f.bits[_si + 1] << 8) | f.bits[_si + 2];
              if (_c0 < 0) _c0 = _c;
              if (_c === _c0) _same++;
              _n++;
            }
            _blank = _n > 0 && _same >= _n * 0.99;
          }
          if (_blank) {
            _ps.blankFrames++;
            { const _k = (_isMain ? 'main' : 'sub') + '/' + f.hwnd; const _bd = _ps.blankDiag[_k] || (_ps.blankDiag[_k] = { n: 0, firstMs: Math.round(_now), lastMs: 0, otherAgeMinMs: 1e9, otherAgeMaxMs: -1, w: f.w, h: f.h });
              const _age = Math.round(_now - (_isMain ? _ps.lastContentSub : _ps.lastContentMain));
              _bd.n++; _bd.lastMs = Math.round(_now); if (_age < _bd.otherAgeMinMs) _bd.otherAgeMinMs = _age; if (_age > _bd.otherAgeMaxMs) _bd.otherAgeMaxMs = _age; }
            const _other = _isMain ? _ps.lastContentSub : _ps.lastContentMain;
            if (_ps.seenMain && _ps.seenSub && _now - _other < 2000) { _ps.suppressed++; _ps.suppressedBlank++; _ps.suppressedPx += f.w * f.h; return; }
            _ps.sentBlank++;
          } else if (_isMain) _ps.lastContentMain = _now; else _ps.lastContentSub = _now;
        } else if (_ps.seenMain && _ps.seenSub && ((msg.presentMode === 'main') !== _isMain)) { _ps.suppressed++; _ps.suppressedPx += f.w * f.h; return; }
      }
      const _pt0 = performance.now();
      const _pooled = takeGuiBuffer(f.w * f.h * 4);   // §2.727 host-returned buffer reuse
      if (_pooled) _ps.poolHit = (_ps.poolHit || 0) + 1; else _ps.poolMiss = (_ps.poolMiss || 0) + 1;
      const rgba = _pooled ? new Uint8Array(_pooled) : new Uint8Array(f.w * f.h * 4);
      // BGRA->RGBA as Uint32 R/B swap (little-endian): ~0.9ms/frame faster
      // than the per-byte loop at 640x482, more at 1024x768 (bench 341).
      // Fall back to bytes if the view is not 4-byte aligned.
      if ((f.bits.byteOffset & 3) === 0 && f.bits.length >= f.sw * f.sh * 4) {
        const src = new Uint32Array(f.bits.buffer, f.bits.byteOffset, f.sw * f.sh);
        const dst = new Uint32Array(rgba.buffer);
        // unroll x8 + R/B swap trick ((v<<16)|(v>>>16))&0x00ff00ff: device bench r550
        // 1.32 vs 1.78 ms/frame at 1024x768 (-26%, outputs equal); tail scalar.
        const _w8 = f.w & ~7;
        for (let y = 0; y < f.h; y++) { const so = (f.y + y) * f.sw + f.x, doff = y * f.w;
          let x = 0;
          for (; x < _w8; x += 8) {
            let v = src[so + x]; dst[doff + x] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000;
            v = src[so + x + 1]; dst[doff + x + 1] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000;
            v = src[so + x + 2]; dst[doff + x + 2] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000;
            v = src[so + x + 3]; dst[doff + x + 3] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000;
            v = src[so + x + 4]; dst[doff + x + 4] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000;
            v = src[so + x + 5]; dst[doff + x + 5] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000;
            v = src[so + x + 6]; dst[doff + x + 6] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000;
            v = src[so + x + 7]; dst[doff + x + 7] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000;
          }
          for (; x < f.w; x++) { const v = src[so + x]; dst[doff + x] = (((v<<16)|(v>>>16))&0x00ff00ff)|(v&0xff00)|0xff000000; } }
      } else {
        for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) { const si = ((f.y + y) * f.sw + f.x + x) * 4, di = (y * f.w + x) * 4; rgba[di] = f.bits[si + 2]; rgba[di + 1] = f.bits[si + 1]; rgba[di + 2] = f.bits[si]; rgba[di + 3] = 255; }
      }
      { const _pms = performance.now() - _pt0; _ps.frames++; _ps.px += f.w * f.h; _ps.fullPx += f.sw * f.sh; _ps.bytes += rgba.length; _ps.convertMs += _pms; if (_pms > _ps.maxMs) _ps.maxMs = _pms; const _pk = f.w + 'x' + f.h + '/' + f.sw + 'x' + f.sh; _ps.bySize[_pk] = (_ps.bySize[_pk] || 0) + 1; const _ph = _ps.byHwnd[f.hwnd] || (_ps.byHwnd[f.hwnd] = { frames: 0, px: 0, bytes: 0, convertMs: 0, sw: f.sw, sh: f.sh }); _ph.frames++; _ph.px += f.w * f.h; _ph.bytes += rgba.length; _ph.convertMs += _pms; _ph.sw = f.sw; _ph.sh = f.sh; if (_ps.lastPresentT) { const _gap = _pt0 - _ps.lastPresentT; _ps.gapN++; _ps.gapMs += _gap; if (_gap > _ps.gapMaxMs) _ps.gapMaxMs = _gap; const _gk = _gap < 8 ? '<8' : _gap < 16 ? '8-16' : _gap < 33 ? '16-33' : _gap < 66 ? '33-66' : _gap < 125 ? '66-125' : _gap < 250 ? '125-250' : '250+'; _ps.gapHist[_gk] = (_ps.gapHist[_gk] || 0) + 1; } _ps.lastPresentT = _pt0; }
      sawWindow = true; const m = { type: 'gui_frame', hwnd: f.hwnd, x: f.x, y: f.y, w: f.w, h: f.h, sw: f.sw, sh: f.sh, rgba };
      if (pageFlow) pageFlow.frame(m); else post(m, [rgba.buffer]);   // fresh buffer per frame, never reused: transfer instead of structured-clone copy
    },
  });
  } catch (e) {
    const m = /^exit\((-?\d+)\)/.exec(String(e && e.message || e));
    if (!m) throw e;
    r = { exitCode: +m[1] };
  }
  if (busyTimer) clearInterval(busyTimer);
  if (audioPull) {   // 關閉：停定頻 tick、close(drain) 尾音、terminate 底層 worker（若有）
    if (audioStats) { const s = audioPull.stats(); post({ type: 'stderr', text: 'AUDIO_PULL ticks=' + s.ticks + ' underrunFrames=' + s.underrunFrames + ' clipped=' + s.clipped + ' savedBytes=' + audioPullSavedBytes + '\n' }); }
    audioPull.terminate();
  }
  stateSlots = null;
  { const c = con && conOf(); if (c && c.finish(r.exitCode)) post({ type: 'con_end', hwnd: c.hwnd }); }   // 主控台視窗留著，頁面等按鍵才關
  post({ type: 'gui_over' });   // 程式已結束：頁面先收視窗，後面的落盤與寫回不讓使用者等
  if (tcache) {   // §2.216 落盤＋可選整包匯出（宿主存 FAP/檔案，下次以 msg.tcacheImport 帶回）
    try {
      const s = tcache.stats();
      post({ type: 'stderr', text: 'TCACHE done entries=' + s.entries + ' bytes=' + s.bytes + '/' + s.budgetBytes + ' programBytes=' + s.programBytes + ' puts=' + s.puts + ' rePuts=' + (s.rePuts || 0) + ' deduped=' + (s.deduped || 0) + ' evicted=' + s.evicted + ' evictedGroups=' + s.evictedGroups + ' candidateBytes=' + s.preloadCandidateBytes + ' materialized=' + s.preloadMaterializedBytes + ' groups=' + JSON.stringify(s.groups) + ' backendErrors=' + s.backendErrors + '\n' });
      if (msg.tcacheExport) post({ type: 'tcache_export', bytes: tcache.exportBundle() });
      await tcache.flush(2000);
    } catch (_) { /* 快取收尾失敗不影響結果 */ }
  }
  if (pageFlow) pageFlow.finish();   // 合併中的最後畫面補送
  exportOverlayNow();   // §2.347/§2.348 正常結束匯出（overlayPersist 未開時 no-op）
  // 覆蓋層裡被寫過的檔案（COW 副本在 /tmp/.wine-exe/…）送回程式資料夾；內容沒變的不送
  for (const s of syncers) { try { s.poll(); } catch (e) { post({ type: 'stderr', text: '[wine] 寫回失敗：' + String((e && e.message) || e) + '\n' }); } }
  reportMounts(mounts, syncers, post, msg);
  if (!sawWindow && !lacking.length) {   // 沒開過視窗就結束：把結束碼與找過的 DLL 都說出來，不要安靜失敗
    const l = dllWatch.list();
    post({ type: 'stderr', text: '[wine] 程式沒有開出視窗就結束了（結束碼 ' + r.exitCode + '）' + (l.length ? '。它找過但沒有的 DLL：' + l.join('、') : '。沒有缺 DLL，可能是程式自己檢查後退出（光碟／登錄檔／設定）') + '\n' });
  }
  if (appDir !== null && !appMount) for (const [k, data] of Object.entries(fs.__files('/tmp/.wine-exe/'))) {
    const rel = k.slice('/tmp/.wine-exe/'.length), was = appTree[rel];
    if (was && was.length === data.length && hashOf(was) === hashOf(data)) continue;
    post({ type: 'file', path: appDir + '/' + rel, bytes: Uint8Array.from(data) });
  }
  // 寫回：只看使用者檔案區（終端機路徑底下），排除 Wine 自己的暫存（/tmp 內的 .wine-*、wineprefix、wasm 與 wineserver 檔）
  const roots = new Set([...Object.keys(msg.files || {}).map((p) => '/' + p.split('/')[1]), ...(msg.cwd ? ['/' + msg.cwd.split('/')[1]] : [])]);
  for (const [k, data] of Object.entries(fs.__files('/tmp/'))) {
    const p = k.slice(4);
    if (!roots.has('/' + p.split('/')[1])) continue;
    if (mounts.has((/^\/mnt\/([^/]+)\//.exec(p) || [])[1])) continue;   // 直接掛載的由 CowSync 寫回
    if (before[p] === data.length + ':' + hashOf(data)) continue;
    post({ type: 'file', path: p, bytes: Uint8Array.from(data) });
  }
  return r.exitCode;
}

// 每個切片之後順便檢查要不要寫回（CowSync 自己節流）；長時間不關檔、最後被強制結束的程式也只會少最近一小段
function withTick(live, syncers, tick) { if (syncers.length) { const d = live.drain; live.drain = () => { tick(); return d(); }; } return live; }
// 內建主控台視窗的輸入在這裡就交給它，不進伺服端的事件佇列；順便把還沒畫的文字畫出來
function withConsole(live, conOf) {
  if (!conOf) return live;
  const d = live.drain, held = [];   // 主控台還沒掛上就到的按鍵先留著
  live.drain = () => {
    const evs = d(), c = conOf(); if (c) c.tick();
    if (!held.length && !evs.some((e) => e.t === 'con')) return evs;
    for (const e of evs) if (e.t === 'con') held.push(e);
    if (c) for (const e of held.splice(0)) c.event(e);
    return evs.filter((e) => e.t !== 'con');
  };
  return live;
}
// 直接掛載的統計（讀了多少、快取命中、往返次數）：結束時送出；msg.mountStats 開時另外印在終端機
function reportMounts(mounts, syncers, post, msg) {
  for (const [id, m] of mounts) {
    const s = m.store.stats, b = m.be, o = { roundTrips: b.calls, waitMs: Math.round(b.waitMs), aheadSent: b.aheadSent, aheadHits: b.aheadHits, blockHits: s.blockHits, blockMisses: s.blockMisses, statCalls: s.statCalls, listCalls: s.listCalls, readCalls: s.readCalls };
    post({ type: 'mount_stats', id, stats: o });
    if (msg.env && String(msg.env.WINE_MOUNT_STATS) === '1') post({ type: 'stderr', text: 'MOUNT ' + id + ' ' + JSON.stringify(o) + '\n' });
  }
  if (msg.env && String(msg.env.WINE_MOUNT_STATS) === '1') { for (const c of syncers) post({ type: 'stderr', text: 'MOUNT_WRITE ' + JSON.stringify(c.stats) + '\n' }); const j = globalThis.__wineRegJournal; if (j) post({ type: 'stderr', text: 'REGISTRY ' + JSON.stringify(Object.assign({ keys: j.keys.size, requests: j.seen }, j.stats)) + '\n' }); }
}

// 變更偵測用的簡單雜湊（FNV-1a 32 位元；只用來判斷檔案有沒有被改，不涉及完整性或安全）
function hashOf(b) { let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); }

module.exports = { runConsole, runAux, MemProvider, pushLiveInput, pushRecord, pushState, pushGuiFrameReturn, pushFlowAck, pushAuxSpawnFailed, pushAuxDied };
