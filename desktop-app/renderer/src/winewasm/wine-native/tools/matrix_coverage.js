#!/usr/bin/env node
'use strict';
// examples/wine 矩陣 + Pattern 家族命中/近失覆蓋表產生器（corpus/matrix 線）。
// 目的：驗證靠矩陣與 corpus 統計，不靠逐款遊戲實玩（2026-12-30 方向）。
//   node matrix_coverage.js [--examples=<dir>] [--corpus-dir=<dir>] [--json] [--out=<file>] [log|json ...]
// 家族 counters 來源（兩種都吃）：
//   1. run_log.js 錄製檔的「## Pattern 家族命中／近失」TSV 段（家族\t命中\t近失）
//   2. JSON 內的 heuristic counters 物件（cpu.stats.jitBfs.heuristic 形狀，任意巢狀深度）
// counters 定義（x86_jit.js §2.290 起，compile-time 計數）：
//   fill      matched / declineShape       近失 = score>=6 未成立
//   palette16 matchedPalette16 / declinePalette16  近失 = score>=6（且 fill 未先成立）
//   alpha50   matchedAlpha / declineAlpha  近失 = score>=8
//   colorkey  matchedColorkey / declineColorkey    近失 = score>=6（且 alpha 未先成立）
// 注意串聯順序：fill→palette16、alpha50→colorkey，前者成立時後者不評分，
// 所以後者 0 命中不必然是缺口，要連同前者命中一起讀。
const fs = require('fs');
const path = require('path');

const FAMILIES = [
  { name: 'fill', hit: 'matched', near: 'declineShape', nearScore: 6, chain: 'selfLoop 第 1 順位' },
  { name: 'palette16', hit: 'matchedPalette16', near: 'declinePalette16', nearScore: 6, chain: 'fill 未成立才評分' },
  { name: 'alpha50', hit: 'matchedAlpha', near: 'declineAlpha', nearScore: 8, chain: '跨 block 第 1 順位' },
  { name: 'colorkey', hit: 'matchedColorkey', near: 'declineColorkey', nearScore: 6, chain: 'alpha50 未成立才評分' },
];

function categoryOf(rel, stem) {
  const s = stem.toLowerCase();
  if (rel.includes('patterns' + path.sep) || rel.startsWith('patterns/')) return 'patterns';
  if (rel.includes('3d' + path.sep) || rel.startsWith('3d/')) return '3d';
  if (/^cube_d3d|^d3d/.test(s)) return 'Direct3D';
  if (/^cube_gl|^gl1/.test(s)) return 'OpenGL';
  if (/dxgi/.test(s)) return 'DXGI';
  if (/ddraw/.test(s)) return 'DirectDraw';
  if (/glide/.test(s)) return 'Glide';
  if (/dinput|xinput/.test(s)) return 'Input';
  if (/dmusic|quartz/.test(s)) return 'Media';
  if (/dplay|dpnet/.test(s)) return 'DirectPlay';
  if (/dsetup/.test(s)) return 'Setup';
  if (/window|g0/.test(s)) return 'Window/GUI';
  return 'basic';
}

function walk(dir, out) {
  out = out || [];
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// 矩陣：遞迴掃 .c/.exe，以 (目錄, stem) 配對；缺 exe / 孤兒 exe / 分類覆蓋。
function scanExamples(dir) {
  const files = walk(dir);
  const byKey = new Map();
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    if (ext !== '.c' && ext !== '.exe') continue;
    const rel = path.relative(dir, f);
    const stem = path.basename(f, ext);
    const key = path.join(path.dirname(rel), stem);
    if (!byKey.has(key)) byKey.set(key, { rel: key, stem, category: categoryOf(rel, stem), c: null, exe: null });
    const row = byKey.get(key);
    const size = fs.statSync(f).size;
    if (ext === '.c') row.c = size; else row.exe = size;
  }
  const rows = [...byKey.values()].sort((a, b) => a.rel.localeCompare(b.rel));
  const cats = {};
  for (const r of rows) {
    const c = cats[r.category] || (cats[r.category] = { total: 0, withExe: 0, missingExe: 0 });
    c.total++; if (r.exe != null) c.withExe++; if (r.c != null && r.exe == null) c.missingExe++;
  }
  return {
    dir, rows, cats,
    total: rows.length,
    cCount: rows.filter((r) => r.c != null).length,
    exeCount: rows.filter((r) => r.exe != null).length,
    paired: rows.filter((r) => r.c != null && r.exe != null).length,
    missingExe: rows.filter((r) => r.c != null && r.exe == null).map((r) => r.rel + '.c'),
    orphanExe: rows.filter((r) => r.c == null && r.exe != null).map((r) => r.rel + '.exe'),
  };
}

// 從一份文字/JSON 抽家族 counters；回 {fill:{hit,near},...} 或 null（無家族資料）。
function countersFromObject(o, depth) {
  if (!o || typeof o !== 'object' || (depth || 0) > 8) return null;
  const has = FAMILIES.some((f) => typeof o[f.hit] === 'number' || typeof o[f.near] === 'number');
  if (has) {
    const r = {};
    for (const f of FAMILIES) r[f.name] = { hit: o[f.hit] || 0, near: o[f.near] || 0 };
    return r;
  }
  for (const v of Object.values(o)) { const r = countersFromObject(v, (depth || 0) + 1); if (r) return r; }
  return null;
}

function parseSource(name, text) {
  const out = { name, families: null, results: [], perfs: [] };
  for (const m of text.matchAll(/^RESULT\s+(\S+)\s+pass=(\d+)\s+fail=(\d+)\s+skip=(\d+)/gm))
    out.results.push({ tag: m[1], pass: +m[2], fail: +m[3], skip: +m[4] });
  for (const m of text.matchAll(/^PERF\s+(\S+)\s+frames=(\d+)\s+ms=([\d.]+)\s+fps=([\d.]+)/gm))
    out.perfs.push({ tag: m[1], frames: +m[2], ms: +m[3], fps: +m[4] });
  // run_log TSV 段
  const sec = text.split('Pattern 家族命中')[1];
  if (sec) {
    const fam = {};
    for (const line of sec.split('\n').slice(0, 12)) {
      const p = line.trim().split(/\t|\s{2,}/);
      const f = FAMILIES.find((x) => x.name === p[0]);
      if (f && p.length >= 3) fam[f.name] = { hit: +p[1] || 0, near: +p[2] || 0 };
    }
    if (Object.keys(fam).length) { out.families = fam; return out; }
  }
  try { out.families = countersFromObject(JSON.parse(text)); } catch (_) { /* 非 JSON */ }
  return out;
}

function aggregate(sources) {
  const fam = {};
  for (const f of FAMILIES)
    fam[f.name] = { ...f, hit: 0, near: 0, srcHit: 0, srcNear: 0, srcSeen: 0 };
  for (const s of sources) {
    if (!s.families) continue;
    for (const f of FAMILIES) {
      const v = s.families[f.name]; if (!v) continue;
      const a = fam[f.name];
      a.hit += v.hit; a.near += v.near; a.srcSeen++;
      if (v.hit > 0) a.srcHit++;
      if (v.near > 0) a.srcNear++;
    }
  }
  for (const a of Object.values(fam)) {
    const tot = a.hit + a.near;
    a.coverage = tot ? a.hit / tot : null; // 命中/(命中+近失)；無證據 = null，不假裝 0%
    a.verdict = a.hit > 0 ? '有命中' : (a.near > 0 ? '只有近失（形狀接近未成立）' : '無證據（corpus 未覆蓋或串聯前位先成立）');
  }
  return fam;
}

function renderMarkdown(matrix, sources, fam) {
  const L = [];
  L.push('# examples/wine 矩陣 + Pattern 家族覆蓋表', '');
  L.push('## 矩陣覆蓋（.c / .exe 配對）', '');
  L.push(`| 項目 | 數量 |`, `|---|---|`,
    `| 程式總數（stem） | ${matrix.total} |`,
    `| 有 .c | ${matrix.cCount} |`,
    `| 有 .exe | ${matrix.exeCount} |`,
    `| .c+.exe 配對齊全 | ${matrix.paired} |`,
    `| 缺 exe | ${matrix.missingExe.length} |`,
    `| 孤兒 exe（無 .c） | ${matrix.orphanExe.length} |`, '');
  L.push('| 分類 | 程式數 | 有 exe | 缺 exe |', '|---|---|---|---|');
  for (const [c, v] of Object.entries(matrix.cats).sort())
    L.push(`| ${c} | ${v.total} | ${v.withExe} | ${v.missingExe} |`);
  L.push('', '缺 exe 清單：' + (matrix.missingExe.length ? matrix.missingExe.join('、') : '（無）'));
  L.push('孤兒 exe 清單：' + (matrix.orphanExe.length ? matrix.orphanExe.join('、') : '（無）'), '');
  L.push('| 程式 | 分類 | .c bytes | .exe bytes |', '|---|---|---|---|');
  for (const r of matrix.rows)
    L.push(`| ${r.rel.replace(/\\/g, '/')} | ${r.category} | ${r.c == null ? '—' : r.c} | ${r.exe == null ? '**缺**' : r.exe} |`);
  L.push('', '## Pattern 家族命中／近失（corpus 聚合，compile-time 計數）', '');
  const withFam = sources.filter((s) => s.families).length;
  L.push(`corpus 來源 ${sources.length} 份，其中含家族 counters ${withFam} 份。` +
    (withFam === 0 ? '尚無 corpus 證據：下表全為無證據，不代表家族失效，需餵 run_log 錄製檔或 heuristic counters JSON。' : ''), '');
  L.push('| 家族 | 命中 | 近失 | 命中率 命中/(命中+近失) | 有命中的來源 | 有近失的來源 | 判定 | 備註 |',
    '|---|---|---|---|---|---|---|---|');
  for (const f of FAMILIES) {
    const a = fam[f.name];
    L.push(`| ${f.name} | ${a.hit} | ${a.near} | ${a.coverage == null ? '—（無證據）' : (100 * a.coverage).toFixed(1) + '%'} | ${a.srcHit}/${a.srcSeen} | ${a.srcNear}/${a.srcSeen} | ${a.verdict} | 近失門檻 score>=${f.nearScore}；${f.chain} |`);
  }
  const res = sources.flatMap((s) => s.results.map((r) => ({ src: s.name, ...r })));
  if (res.length) {
    L.push('', '## 範例 RESULT（corpus 內）', '', '| 來源 | tag | pass | fail | skip |', '|---|---|---|---|---|');
    for (const r of res) L.push(`| ${r.src} | ${r.tag} | ${r.pass} | ${r.fail} | ${r.skip} |`);
  }
  return L.join('\n') + '\n';
}

function main(argv) {
  const opts = { examples: path.join(__dirname, '..', '..', '..', 'examples', 'wine'), corpusDir: null, json: false, out: null };
  const inputs = [];
  for (const a of argv) {
    if (a.startsWith('--examples=')) opts.examples = a.slice(11);
    else if (a.startsWith('--corpus-dir=')) opts.corpusDir = a.slice(13);
    else if (a.startsWith('--out=')) opts.out = a.slice(6);
    else if (a === '--json') opts.json = true;
    else inputs.push(a);
  }
  const matrix = scanExamples(opts.examples);
  let files = inputs.slice();
  if (opts.corpusDir)
    files = files.concat(walk(opts.corpusDir).filter((f) => /\.(log|txt|json)$/i.test(f) && fs.statSync(f).size <= 5 * 1024 * 1024));
  const sources = files.map((f) => parseSource(path.basename(f), fs.readFileSync(f, 'utf8')));
  const fam = aggregate(sources);
  const md = renderMarkdown(matrix, sources, fam);
  if (opts.out) fs.writeFileSync(opts.out, md);
  if (opts.json) console.log(JSON.stringify({ matrix, sources: sources.map((s) => ({ name: s.name, families: s.families, results: s.results, perfs: s.perfs })), families: fam }, null, 2));
  else process.stdout.write(md);
  return matrix.missingExe.length ? 2 : 0; // 缺 exe 非零，方便排程/CI 判讀；覆蓋表照印
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { FAMILIES, scanExamples, parseSource, aggregate, renderMarkdown, categoryOf };
