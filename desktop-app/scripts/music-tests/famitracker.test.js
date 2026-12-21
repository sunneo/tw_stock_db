// node scripts/music-tests/famitracker.test.js -- FamiTracker .txt/.ftm/NSF 匯出與 round-trip
const F = require('../../renderer/src/music/famitracker.js');
let ok = 0; const bad = [];
function check(name, cond, extra) { if (cond) ok++; else bad.push(name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 300) : '')); }

const song = { ppq: 480, tempos: [{ t: 0, bpm: 150 }], title: 'Test Song', tracks: [
  { name: 'lead', channel: 0, program: 80, notes: [{ t: 0, d: 480, n: 72, v: 110 }, { t: 480, d: 480, n: 76, v: 100 }, { t: 960, d: 960, n: 79, v: 90 }] },
  { name: 'harm', channel: 1, program: 80, notes: [{ t: 0, d: 960, n: 64, v: 80 }] },
  { name: 'bass', channel: 2, program: 33, notes: [{ t: 0, d: 960, n: 48, v: 100 }, { t: 960, d: 960, n: 43, v: 100 }] },
  { name: 'drum', channel: 9, drum: true, notes: [{ t: 0, d: 120, n: 36, v: 120 }, { t: 240, d: 120, n: 42, v: 80 }, { t: 480, d: 120, n: 38, v: 110 }] },
]};
const mod = F.fromSong(song);
check('mapping pulse1 lead', F.cellAt(mod, 0, 0).note === 72 && F.cellAt(mod, 0, 4).note === 76);
check('mapping pulse2 harm', F.cellAt(mod, 1, 0).note === 64);
check('mapping triangle bass', F.cellAt(mod, 2, 0).note === 48 && F.cellAt(mod, 2, 8).note === 43);
check('mapping noise drum', !!F.cellAt(mod, 3, 0) && F.cellAt(mod, 3, 0).note >= 0 && F.cellAt(mod, 3, 0).note <= 15);
check('cut after note end', F.cellAt(mod, 0, 8) && F.cellAt(mod, 0, 8).note === 79);
check('tempo/speed', mod.tempo === 150 && mod.speed === 6, [mod.tempo, mod.speed]);
check('pattern split 64 rows', mod.rowsPerPattern === 64 && F.totalRowsOf(mod) === 64);

// long song -> multiple frames, pattern dedupe
const long = { ppq: 480, tempos: [{ bpm: 120 }], title: 'L', tracks: [{ notes: [] }] };
for (let i = 0; i < 40; i++) long.tracks[0].notes.push({ t: i * 1920, d: 480, n: 60 + (i % 2) * 4, v: 100 });
const lm = F.fromSong(long);
check('frames split', lm.channels[0].order.length >= 3, lm.channels[0].order);
check('pattern dedupe', lm.channels[0].patterns.length < lm.channels[0].order.length, lm.channels[0].patterns.length);

// .txt round-trip
const txt = F.toText(mod);
check('txt header', txt.indexOf('# FamiTracker text export') === 0 && txt.indexOf('INST2A03 0') > 0 && txt.indexOf('ORDER 00 :') > 0);
const tm = F.parseText(txt);
check('txt rt title/tempo', tm.title === 'Test Song' && tm.tempo === 150 && tm.speed === 6);
check('txt rt notes', tm.channels[0].patterns[0][0].note === 72 && tm.channels[2].patterns[0][8].note === 43);
check('txt rt noise', tm.channels[3].patterns[0][0].note === F.cellAt(mod, 3, 0).note);

// .ftm round-trip + block structure
const ftm = F.writeFtm(mod);
check('ftm magic', String.fromCharCode.apply(null, Array.from(ftm.slice(0, 18))) === 'FamiTracker Module');
check('ftm END', ftm[ftm.length - 3] === 0x45 && ftm[ftm.length - 1] === 0x44);
const fm = F.parseFtm(ftm);
check('ftm blocks', fm.blocks.join(',') === 'PARAMS v6,INFO v1,HEADER v3,INSTRUMENTS v6,SEQUENCES v6,FRAMES v3,PATTERNS v5,DPCM SAMPLES v1,COMMENTS v1,END', fm.blocks);
check('ftm rt notes', fm.channels[0].patterns[0][0].note === 72 && fm.channels[0].patterns[0][4].note === 76 && fm.channels[2].patterns[0][8].note === 43);
check('ftm rt noise', fm.channels[3].patterns[0][0].note === F.cellAt(mod, 3, 0).note);
check('ftm rt instruments', fm.instruments.length === 5 && fm.instruments[0].name === 'Pulse 1');
check('ftm file version', fm.fileVersion === 0x0440);

// NSF header + 6502 routine actually executed on a mini emulator
const nsf = F.writeNsf(mod);
const nh = F.parseNsf(nsf);
check('nsf header', nh.version === 1 && nh.songs === 1 && nh.load === 0x8000 && nh.init === 0x8000 && nh.play > 0x8000 && nh.ntscSpeed === 16639 && nh.title === 'Test Song', nh);
check('nsf no bankswitch/expansion', nh.bankswitch.every(v => v === 0) && nh.expansion === 0);

function runNsf(bytes, ticks) {
  const mem = new Uint8Array(65536); mem.set(bytes.slice(128), 0x8000);
  let a = 0, x = 0, y = 0, sp = 0xff, pc = 0, z = false, c = false;
  const apu = [];
  const push = v => { mem[0x100 + sp] = v & 255; sp = (sp - 1) & 255; };
  const pull = () => { sp = (sp + 1) & 255; return mem[0x100 + sp]; };
  const setz = v => { z = (v & 255) === 0; return v & 255; };
  function call(addr) {
    push(0xff); push(0xfe); pc = addr; let steps = 0;
    while (pc !== 0xfffe && steps++ < 100000) {
      const op = mem[pc++];
      const imm = () => mem[pc++];
      const abs = () => { const v = mem[pc] | (mem[pc + 1] << 8); pc += 2; return v; };
      const rel = () => { const v = mem[pc++]; return v > 127 ? v - 256 : v; };
      switch (op) {
        case 0xa9: a = setz(imm()); break;
        case 0xa2: x = setz(imm()); break;
        case 0xa0: y = setz(imm()); break;
        case 0xa5: a = setz(mem[imm()]); break;
        case 0xa6: x = setz(mem[imm()]); break;
        case 0x85: mem[imm()] = a; break;
        case 0x86: mem[imm()] = x; break;
        case 0xb1: { const zp = imm(), addr2 = mem[zp] | (mem[zp + 1] << 8); a = setz(mem[(addr2 + y) & 0xffff]); break; }
        case 0xbd: { const addr2 = abs(); a = setz(mem[(addr2 + x) & 0xffff]); break; }
        case 0x8d: { const addr2 = abs(); if (addr2 >= 0x4000 && addr2 <= 0x4017) apu.push([addr2, a]); mem[addr2] = a; break; }
        case 0x9d: { const addr2 = (abs() + x) & 0xffff; if (addr2 >= 0x4000 && addr2 <= 0x4017) apu.push([addr2, a]); mem[addr2] = a; break; }
        case 0xaa: x = setz(a); break;
        case 0xca: x = setz(x - 1); break;
        case 0x0a: c = !!(a & 0x80); a = setz(a << 1); break;
        case 0x29: a = setz(a & imm()); break;
        case 0x09: a = setz(a | imm()); break;
        case 0x05: a = setz(a | mem[imm()]); break;
        case 0xc9: { const v = imm(); c = a >= v; z = a === v; break; }
        case 0x69: { const v = imm(), r = a + v + (c ? 1 : 0); c = r > 255; a = setz(r); break; }
        case 0xe9: { const v = imm(), r = a - v - (c ? 0 : 1); c = r >= 0; a = setz(r); break; }
        case 0x18: c = false; break;
        case 0x38: c = true; break;
        case 0xe6: { const zp = imm(); mem[zp] = setz(mem[zp] + 1); break; }
        case 0xc6: { const zp = imm(); mem[zp] = setz(mem[zp] - 1); break; }
        case 0x48: push(a); break;
        case 0x68: a = setz(pull()); break;
        case 0xf0: { const r = rel(); if (z) pc += r; break; }
        case 0xd0: { const r = rel(); if (!z) pc += r; break; }
        case 0x90: { const r = rel(); if (!c) pc += r; break; }
        case 0x4c: pc = abs(); break;
        case 0x20: { const addr2 = abs(); const ret = pc - 1; push(ret >> 8); push(ret & 255); pc = addr2; break; }
        case 0x60: { const lo = pull(), hi = pull(); pc = ((hi << 8) | lo) + 1; if (hi === 0xff && lo === 0xfe) pc = 0xfffe; break; }
        default: throw new Error('unknown opcode $' + op.toString(16) + ' at $' + (pc - 1).toString(16));
      }
    }
    if (steps >= 100000) throw new Error('6502 runaway');
  }
  call(nh.init);
  const afterInit = apu.length;
  for (let i = 0; i < ticks; i++) call(nh.play);
  return { apu, afterInit };
}
const run = runNsf(nsf, 600); // 10 seconds at 60Hz
check('nsf init enables APU', run.apu.slice(0, run.afterInit).some(([r, v]) => r === 0x4015 && v === 0x0f), run.apu.slice(0, 6));
check('nsf play writes pulse1 period', run.apu.some(([r]) => r === 0x4002) && run.apu.some(([r]) => r === 0x4003));
check('nsf play writes triangle', run.apu.some(([r]) => r === 0x400a));
check('nsf play writes noise', run.apu.some(([r]) => r === 0x400e));
const p1lo = run.apu.find(([r]) => r === 0x4002)[1];
check('nsf pulse period matches C5', p1lo === F.periodTable(16).lo[72], p1lo);

console.log('famitracker: ' + ok + ' 項通過' + (bad.length ? '，' + bad.length + ' 項失敗' : ''));
if (bad.length) { console.log(bad.join('\n')); process.exit(1); }
