// scratch-only：靜態指令覆蓋掃描（只解碼，不執行）
// 1) 走訪 wine-install、g2-glibc 與 hello.exe，挑出 ELF／PE（魔術數字判斷）
// 2) 每個檔以 objdump -d（含位元組）反組譯；PE 用 -b pei-i386
// 3) 每條指令的位元組交給 x86_subset.decode 解碼；記錄「不支援」與「長度不符」
// 4) 以 objdump 助記詞＋運算元形式（有記憶體運算元與否）去重，並統計次數與所在模組
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const X = require('../x86_subset.js');
const ROOT = 'C:/Users/hungfu.lee/AppData/Local/Temp/probe-root-local';
const DIRS = ['home/user/wine-install', 'home/user/g2-glibc', 'home/user/hello.exe'];

function walk(p, out) {
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return out; }
  if (st.isSymbolicLink()) return out;   // 懸空或指向外部的符號連結：略過

  if (st.isDirectory()) { for (const f of fs.readdirSync(p)) walk(path.join(p, f), out); }
  else if (st.size > 64) out.push(p);
  return out;
}
const files = [];
for (const d of DIRS) walk(path.join(ROOT, d), files);
const bins = [];
for (const f of files) {
  const fd = fs.openSync(f, 'r'); const b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd);
  if (b.toString('latin1', 0, 4) === '\x7fELF') bins.push({ f, kind: 'elf' });
  else if (b[0] === 0x4d && b[1] === 0x5a) bins.push({ f, kind: 'pe' });
}
console.error('binaries: ' + bins.length);

const toWsl = (h) => { const n = h.replace(/\\/g, '/'); return '/mnt/' + n[0].toLowerCase() + n.slice(2); };
function disasm(bin) {
  const args = bin.kind === 'pe' ? ['-d', '-b', 'pei-i386', '-m', 'i386'] : ['-d'];
  const r = spawnSync('wsl', ['-d', 'Ubuntu-22.04', '--', 'objdump'].concat(args, [toWsl(bin.f)]),
    { encoding: 'latin1', maxBuffer: 1024 * 1024 * 1024, env: Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1' }) });
  return r.stdout || '';
}
// 解析 objdump 輸出：每條指令一行 "addr:\tbytes\tmnemonic operands"；過長指令的位元組可能續行
function parse(text) {
  const ins = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = /^\s*[0-9a-f]+:\t((?:[0-9a-f]{2} ?)+)\s*(?:\t(.*))?$/.exec(line);
    if (m) {
      const bytes = m[1].trim().split(' ').map((h) => parseInt(h, 16));
      if (m[2] !== undefined) { cur = { bytes, text: m[2].trim() }; ins.push(cur); }
      else if (cur) cur.bytes.push(...bytes);
    }
  }
  return ins;
}
const mnemonicOf = (t) => (t || '').split(/\s+/).filter((w) => !/^(rep|repz|repnz|lock|data16|addr16|cs|ds|ss|es|fs|gs|notrack|bnd|rex|xacquire|xrelease)$/.test(w))[0] || '?';

const forms = new Map();   // key -> { count, mods:Set, status, sample, bytesEx }
let total = 0, unsupported = 0, lenMismatch = 0;
for (const bin of bins) {
  const modName = path.basename(bin.f);
  const insns = parse(disasm(bin));
  for (const ins of insns) {
    total++;
    const buf = Buffer.alloc(16);
    for (let i = 0; i < Math.min(16, ins.bytes.length); i++) buf[i] = ins.bytes[i];
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const mn = mnemonicOf(ins.text);
    const hasMem = /\(/.test(ins.text) ? 'm' : 'r';   // AT&T：有括號即記憶體運算元
    const key = mn + ':' + hasMem;
    let status = 'ok', err = '', len = -1;
    try {
      const d = X.decode(dv, 0);
      len = d.len;
      if (len !== ins.bytes.length) { status = 'lenmismatch'; lenMismatch++; }
    } catch (e) {
      status = 'unsupported'; err = String(e.message || e).slice(0, 120); unsupported++;
    }
    if (!forms.has(key)) forms.set(key, { key, count: 0, mods: new Map(), status: 'ok', sample: '', err: '' });
    const f = forms.get(key);
    f.count++;
    f.mods.set(modName, (f.mods.get(modName) || 0) + 1);
    if (status !== 'ok' && f.status === 'ok') { f.status = status; f.sample = ins.bytes.slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join(' ') + '  ' + ins.text; f.err = err; }
  }
  console.error('done ' + modName + ' (' + insns.length + ' insns)');
}
const out = { total, unsupported, lenMismatch, files: bins.length, forms: [...forms.values()].map((f) => ({ key: f.key, count: f.count, status: f.status, sample: f.sample, err: f.err, mods: [...f.mods].sort((a, b) => b[1] - a[1]).slice(0, 6) })).sort((a, b) => b.count - a.count) };
// 輸出不進版控：預設寫到系統暫存目錄（可用 ISA_OUT 指定路徑）
fs.writeFileSync(process.env.ISA_OUT || path.join(require('os').tmpdir(), 'wine-isa-forms.json'), JSON.stringify(out, null, 1));
console.log('total insns ' + total + ', unique forms ' + forms.size + ', unsupported insns ' + unsupported + ', len mismatches ' + lenMismatch);
