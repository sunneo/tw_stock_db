#!/usr/bin/env node
'use strict';
// 模擬跑完後的健康檢查：只比畫格數會漏掉「跑到一半就當掉」（Diablo 分享版曾因此連續多版被當成通過）。
//   node run_health.js [選項] <result.json | ev.json>...    有任何一項不對就結束碼 1
//   --allow-exit      程式自己正常結束（結束碼 0）算通過，例如主控台程式
//   --min-busy=0.08   忙碌時間佔整段的下限（當掉或卡在等待時會很低）；0＝不查
//   --max-quiet=15    最後一格到結束之間最多幾秒沒有新畫面；0＝不查（靜止的視窗程式）
//   --min-frames=10   至少幾格
//   --min-3d=20       OpenGL 至少要有幾格立體畫面，而且透視三角形多半有貼圖（只到主控台、或貼圖壞掉都算失敗）；0＝不查
// result.json 是 x86_sampler／gl-run 的輸出；ev.json 是頁面路徑執行器的輸出（end、pt、presents、ended）。
const DEF = { allowExit: false, minBusy: 0.08, maxQuiet: 15, minFrames: 10, min3d: 0 };
const one = (s) => String(s).split('\n')[0].slice(0, 160);

/** 頁面路徑：WINE_GL_STATS=1 每 5 秒印一行 GLSTAT，取最後一行 */
function glStat(t) { const m = t.match(/GLSTAT (\{[^\n]*\})/g); try { return m ? JSON.parse(m.pop().slice(7)) : null; } catch (_) { return null; } }

function normalize(r) {
  if (r && Array.isArray(r.term) && r.marks) {   // 頁面路徑
    const e = r.end, pt = r.pt || [];
    return { wall: r.ended, end: e ? { at: e[0], exitCode: e[1], error: e[2] } : null, frames: r.presents || 0, lastFrame: pt.length ? pt[pt.length - 1] : null, busy: null, log: r.term.map((x) => x[1]).join(''), gl: glStat(r.term.map((x) => x[1]).join('')) };
  }
  const g = r.guiFrames || {}, m = r.endMsg;
  return { wall: r.wallSec, end: m ? { at: null, exitCode: m.exitCode, error: m.error } : null, frames: g.n || 0, lastFrame: g.lastT == null ? null : g.lastT, busy: r.busySec == null ? null : r.busySec, stuck: r.stuck, log: r.stdout || '', gl: r.gl || null };
}

function checkHealth(raw, opts) {
  const o = Object.assign({}, DEF, opts), r = normalize(raw), bad = [];
  if (!(r.wall > 0)) bad.push('沒有執行時間：結果檔不完整');
  if (r.end) {
    if (r.end.error) bad.push('例外：' + one(r.end.error));
    else if (!(o.allowExit && !r.end.exitCode)) bad.push('提早結束，結束碼 ' + r.end.exitCode + (r.end.at ? '（' + r.end.at + ' 秒）' : ''));
  }
  if (r.stuck) bad.push('卡住：' + one(typeof r.stuck === 'string' ? r.stuck : JSON.stringify(r.stuck)));
  const x = /(?:GuestFault|Unhandled (?:exception|page fault)|RuntimeError)[^\n]*/.exec(r.log); if (x && !(r.end && r.end.error)) bad.push('輸出裡有例外：' + one(x[0]));
  if (r.frames < o.minFrames) bad.push('畫面只有 ' + r.frames + ' 格');
  else if (o.maxQuiet && !r.end && r.lastFrame !== null && r.wall - r.lastFrame > o.maxQuiet) bad.push('最後 ' + (r.wall - r.lastFrame).toFixed(1) + ' 秒沒有新畫面');
  if (o.minBusy && r.busy !== null && r.wall > 0 && r.busy / r.wall < o.minBusy) bad.push('忙碌時間只有 ' + r.busy + '／' + r.wall + ' 秒');
  if (o.min3d) {
    const g = r.gl;
    if (!g) bad.push('沒有 OpenGL 顯示卡繪圖的紀錄');
    else {
      if (!(g.frames3d >= o.min3d)) bad.push('立體畫面只有 ' + (g.frames3d || 0) + ' 格（要 ' + o.min3d + '）');
      else if (g.tri3dTex < g.tri3d * 0.8) bad.push('立體三角形只有 ' + (100 * g.tri3dTex / g.tri3d).toFixed(0) + '% 有貼圖');
      if (g.errors) bad.push('OpenGL 轉送錯誤 ' + g.errors + ' 次');
    }
  }
  return { ok: !bad.length, bad, frames: r.frames, wall: r.wall, busy: r.busy };
}
/** gl-run：累計值在結果檔旁邊的 log.txt（「顯示卡轉送 [OpenGL, Glide]」那一行） */
function load(f) {
  const fs = require('fs'), r = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!r.term && !r.gl) { try { r.gl = JSON.parse(/顯示卡轉送 (\[.*\])/.exec(fs.readFileSync(require('path').join(require('path').dirname(f), 'log.txt'), 'utf8'))[1]).find((x) => 'frames3d' in x); } catch (_) { /* 沒有就是沒有 */ } }
  return r;
}
module.exports = { checkHealth, DEF };

if (require.main === module) {
  const opts = {}, files = [];
  for (const a of process.argv.slice(2)) {
    const m = /^--([a-z0-9-]+)(?:=(.*))?$/.exec(a); if (!m) { files.push(a); continue; }
    const k = m[1].replace(/-(.)/g, (_, c) => c.toUpperCase()); if (!(k in DEF)) { console.error('不認得的選項 ' + a); process.exit(2); }
    opts[k] = m[2] === undefined ? true : Number(m[2]);
  }
  if (!files.length) { console.error('用法：node run_health.js [選項] <result.json | ev.json>...'); process.exit(2); }
  let fail = 0;
  for (const f of files) {
    let h; try { h = checkHealth(load(f), opts); } catch (e) { h = { ok: false, bad: ['讀不到結果檔：' + e.message] }; }
    if (!h.ok) fail = 1;
    console.log((h.ok ? '通過 ' : '失敗 ') + f + (h.wall ? '  ' + h.frames + ' 格／' + h.wall + ' 秒' + (h.busy == null ? '' : '，忙碌 ' + h.busy) : '') + (h.ok ? '' : '\n     ' + h.bad.join('\n     ')));
  }
  process.exit(fail);
}
