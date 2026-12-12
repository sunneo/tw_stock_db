// 對齊比對器：原生參考軌跡（capture_native.js 產生）與我們這端軌跡（TRACE_OUT）逐事件比對。
// 第一個分歧停下，報告是哪一層沒對齊，並附雙方該位置與前面最近 N 個事件。
//
// 用法：node tools/align.js <native.jsonl> <ours.jsonl> [--context N]
//   退出碼 0：兩邊一致（且長度相同）；1：分歧（已報告）；2：用法錯誤。
//
// 比對規則（不寬鬆）：
//   - 層（layer）與名稱（name）必須完全相同。順序錯、多一個、少一個都是分歧。
//   - nt+ 的參數：只比「原生的參數個數」內、且兩邊都是純量（< 0x10000 或 0xffffffff）的值。指標（客體位址）兩邊位址不同，
//     不比，但計入「跳過的指標參數」數量（報告時列出，讓你知道比較範圍）。
//   - nt- 與 srv 的 status：兩邊都不是 null 時必須完全相同；原生為 null（無 Ret）與我們為 null 視為相符。
//   - 分歧報告的「層」：nt+ 名稱/參數 → 'syscall-args'；nt- → 'syscall-status'；srv → 'server-request'；長度不同 → 'length'。
'use strict';

const fs = require('fs');

function readJsonl(file) {
  const txt = fs.readFileSync(file, 'utf8');
  return txt.split(/\r?\n/).filter((l) => l.trim() !== '').map((l, i) => {
    try { return JSON.parse(l); } catch (e) { throw new Error(file + ' 第 ' + (i + 1) + ' 行不是 JSON：' + e.message); }
  });
}

const isScalar = (v) => typeof v === 'number' && (v < 0x10000 || v === 0xffffffff);
const hex = (v) => (typeof v === 'number' ? '0x' + (v >>> 0).toString(16) : String(v));
const fmtEv = (e) => {
  if (!e) return '(無)';
  if (e.layer === 'nt+') return 'nt+ ' + e.name + '(' + (e.args || []).map(hex).join(', ') + ')';
  if (e.layer === 'nt-') return 'nt- ' + e.name + ' → ' + (e.status === null ? '(無返回)' : hex(e.status));
  return e.layer + ' ' + e.name + ' → ' + hex(e.status);
};

// 比較一對事件。回傳 null（相符）或 { layer, why }。skipped 會被累加（跳過的指標參數數）。
function compareEvent(n, o, counters) {
  if (!n || !o) return { layer: 'length', why: !n ? '原生已結束' : '我們已結束（原生還有事件）' };
  if (n.layer !== o.layer) return { layer: 'order', why: '事件種類不同：原生 ' + n.layer + '，我們 ' + o.layer };
  if (n.name !== o.name) return { layer: n.layer === 'srv' ? 'server-request' : 'syscall-name', why: '名稱不同：原生 ' + n.name + '，我們 ' + o.name };
  if (n.layer === 'nt+') {
    const na = n.args || [], oa = o.args || [];
    for (let i = 0; i < na.length; i++) {
      if (i >= oa.length) return { layer: 'syscall-args', why: '參數 #' + i + ' 我們沒有' };
      if (!isScalar(na[i]) || !isScalar(oa[i])) { counters.skipped++; continue; }
      if (na[i] !== oa[i]) return { layer: 'syscall-args', why: '參數 #' + i + ' 不同：原生 ' + hex(na[i]) + '，我們 ' + hex(oa[i]) };
    }
    return null;
  }
  // nt- 與 srv：status
  if (n.status === null || o.status === null) return null;
  if (n.status !== o.status) return { layer: n.layer === 'nt-' ? 'syscall-status' : 'server-request', why: 'status 不同：原生 ' + hex(n.status) + '，我們 ' + hex(o.status) };
  return null;
}

function align(nat, ours, { context = 8 } = {}) {
  const counters = { skipped: 0 };
  const len = Math.max(nat.length, ours.length);
  for (let i = 0; i < len; i++) {
    const r = compareEvent(nat[i], ours[i], counters);
    if (r) {
      const from = Math.max(0, i - context);
      const lines = [];
      lines.push('分歧位置：事件 #' + i + '（0 起算）');
      lines.push('分歧層：' + r.layer + '；原因：' + r.why);
      lines.push('原生：' + fmtEv(nat[i]));
      lines.push('我們：' + fmtEv(ours[i]));
      lines.push('最近 ' + (i - from) + ' 個共同事件（原生側）：');
      for (let k = from; k < i; k++) lines.push('  #' + k + ' ' + fmtEv(nat[k]));
      lines.push('之後原生接著：' + fmtEv(nat[i + 1]) + ' ；我們接著：' + fmtEv(ours[i + 1]));
      return { ok: false, index: i, layer: r.layer, report: lines.join('\n'), skipped: counters.skipped, matched: i };
    }
  }
  return { ok: true, matched: len, skipped: counters.skipped };
}

function main() {
  const args = process.argv.slice(2);
  const pos = []; let context = 8;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--context') context = parseInt(args[++i], 10);
    else pos.push(args[i]);
  }
  if (pos.length !== 2) { console.error('用法：node tools/align.js <native.jsonl> <ours.jsonl> [--context N]'); process.exit(2); }
  const nat = readJsonl(pos[0]);
  let ours = readJsonl(pos[1]);
  // 與「伺服器累積狀態」有關的請求：原生參考軌跡是常駐伺服器（booted 模式），先前的行程已讓 ntdll 等 DLL 的 fd 取得映射位址，
  // 所以 map_image 前沒有 get_image_map_address；我們的伺服器是新的，第一次載入某個 DLL 才會發這個請求。
  // 原生軌跡沒有它時，我們這端的這個請求不算分歧（會印出略過的個數）。
  const STATE_DEPENDENT = new Set(['get_image_map_address']);
  const natHas = new Set(nat.filter((e) => e.layer === 'srv').map((e) => e.name));
  // 原生軌跡沒有 nt+／nt-（capture_native --norelay）：只比 srv 層，ours 的 nt 事件不參與
  if (!nat.some((e) => e.layer === 'nt+')) ours = ours.filter((e) => e.layer === 'srv');
  const before = ours.length;
  ours = ours.filter((e) => !(e.layer === 'srv' && STATE_DEPENDENT.has(e.name) && !natHas.has(e.name)));
  if (ours.length !== before) console.log('（略過我們這端與伺服器累積狀態有關的請求 ' + (before - ours.length) + ' 個：' + [...STATE_DEPENDENT].join('、') + '）');
  const r = align(nat, ours, { context });
  if (r.ok) {
    console.log(`ALIGN OK：${r.matched} 個事件全部相符（原生 ${nat.length}、我們 ${ours.length}；跳過指標參數 ${r.skipped} 個）`);
    process.exit(0);
  }
  console.log('ALIGN DIVERGE：' + r.layer);
  console.log(r.report);
  console.log(`（前 ${r.matched} 個事件相符；跳過指標參數 ${r.skipped} 個）`);
  process.exit(1);
}

if (require.main === module) main();
module.exports = { align, compareEvent, readJsonl };
