#!/usr/bin/env node
'use strict';
// 模擬跑完後的健康檢查：只比畫格數會漏掉「跑到一半就當掉」（Diablo 分享版曾因此連續多版被當成通過）。
//   node run_health.js [選項] <result.json | ev.json>...    有任何一項不對就結束碼 1
//   --allow-exit      程式自己正常結束（結束碼 0）算通過，例如主控台程式
//   --min-busy=0.08   忙碌時間佔整段的下限（當掉或卡在等待時會很低）；0＝不查
//   --max-quiet=15    最後一格到結束之間最多幾秒沒有新畫面；0＝不查（靜止的視窗程式）
//   --min-frames=10   至少幾格
// result.json 是 x86_sampler／gl-run 的輸出；ev.json 是頁面路徑執行器的輸出（end、pt、presents、ended）。
const DEF = { allowExit: false, minBusy: 0.08, maxQuiet: 15, minFrames: 10 };
const one = (s) => String(s).split('\n')[0].slice(0, 160);

function normalize(r) {
  if (r && Array.isArray(r.term) && r.marks) {   // 頁面路徑
    const e = r.end, pt = r.pt || [];
    return { wall: r.ended, end: e ? { at: e[0], exitCode: e[1], error: e[2] } : null, frames: r.presents || 0, lastFrame: pt.length ? pt[pt.length - 1] : null, busy: null, log: r.term.map((x) => x[1]).join('') };
  }
  const g = r.guiFrames || {}, m = r.endMsg;
  return { wall: r.wallSec, end: m ? { at: null, exitCode: m.exitCode, error: m.error } : null, frames: g.n || 0, lastFrame: g.lastT == null ? null : g.lastT, busy: r.busySec == null ? null : r.busySec, stuck: r.stuck, log: r.stdout || '' };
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
  return { ok: !bad.length, bad, frames: r.frames, wall: r.wall, busy: r.busy };
}
module.exports = { checkHealth, DEF };

if (require.main === module) {
  const opts = {}, files = [];
  for (const a of process.argv.slice(2)) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a); if (!m) { files.push(a); continue; }
    const k = m[1].replace(/-(.)/g, (_, c) => c.toUpperCase()); if (!(k in DEF)) { console.error('不認得的選項 ' + a); process.exit(2); }
    opts[k] = m[2] === undefined ? true : Number(m[2]);
  }
  if (!files.length) { console.error('用法：node run_health.js [選項] <result.json | ev.json>...'); process.exit(2); }
  let fail = 0;
  for (const f of files) {
    let h; try { h = checkHealth(JSON.parse(require('fs').readFileSync(f, 'utf8')), opts); } catch (e) { h = { ok: false, bad: ['讀不到結果檔：' + e.message] }; }
    if (!h.ok) fail = 1;
    console.log((h.ok ? '通過 ' : '失敗 ') + f + (h.wall ? '  ' + h.frames + ' 格／' + h.wall + ' 秒' + (h.busy == null ? '' : '，忙碌 ' + h.busy) : '') + (h.ok ? '' : '\n     ' + h.bad.join('\n     ')));
  }
  process.exit(fail);
}
