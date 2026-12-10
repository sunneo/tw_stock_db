// M1 批次 B1：量測「真實 Wine unix 檔案」用 yowasp-clang 編成 wasm32 時的缺口（只做語法檢查，不連結）。
// 用途：列出每個檔案的錯誤（缺標頭、缺 libc 函式、缺 Linux 型別），作為墊片範圍的依據。
// 用法：node unix_probe.js [檔名...]    （預設：dlls/ntdll/unix 內所有 .c）
// 來源：WSL 內的 Wine 10.0 原始碼樹（\\wsl.localhost 路徑直接讀取，不複製）。
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const HERE = __dirname;
const REPO = path.resolve(HERE, '..', '..', '..', '..', '..');
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
const WINE = process.env.WINE_SRC || '//wsl.localhost/Ubuntu-22.04/home/user/wine-full/wine-10.0';

// 不編的檔：硬體／架構專屬（signal_* 由 wasm 墊片取代，見 PLAN），以及與本路徑無關的硬體驅動
const SKIP = new Set(['signal_arm.c', 'signal_arm64.c', 'signal_i386.c', 'signal_x86_64.c', 'tape.c', 'serial.c', 'cdrom.c']);

// 虛擬檔案表是巢狀物件（yowasp 的 directoryFromTree）：把 "a/b/c.h" 放成 {a:{b:{"c.h":buf}}}
function setPath(tree, rel, buf) {
  const parts = rel.split('/');
  let node = tree;
  for (const p of parts.slice(0, -1)) { if (!node[p]) node[p] = {}; node = node[p]; }
  node[parts[parts.length - 1]] = buf;
}
// 把 rel 底下（遞迴可選）符合 re 的檔案讀進虛擬檔案表；路徑相對 WINE
function stage(files, rel, re, recursive) {
  const abs = path.join(WINE, rel);
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    const r = rel + '/' + ent.name;
    if (ent.isDirectory()) { if (recursive) stage(files, r, re, recursive); continue; }
    if (re.test(ent.name)) setPath(files, r, fs.readFileSync(path.join(WINE, r)));
  }
}

// wasm32 的 config.h：ILP32（long=4、指標=4、size_t=4），小端。功能旗標先不開，讓缺口顯形。
const CONFIG_H = [
  '/* M1 B1 探測用的 wasm32 config.h（ILP32、小端）；功能旗標依缺口逐步補。 */',
  '#define SIZEOF_LONG 4',
  '#define SIZEOF_VOID_P 4',
  '#define WORDS_BIGENDIAN 0',
  '#define HAVE_STDINT_H 1',
  '#define HAVE_STDARG_H 1',
  '',
].join('\n');

async function main() {
  const { runClang } = await import(pathToFileURL(BUNDLE).href);
  const files = {};
  stage(files, 'include', /\.(h|rh)$/, true);
  stage(files, 'dlls/ntdll/unix', /\.(h|c)$/, false);
  stage(files, 'dlls/ntdll', /\.h$/, false);
  files['config.h'] = Buffer.from(CONFIG_H);
  fs.mkdirSync(path.join(HERE, 'shim'), { recursive: true });   // 墊片標頭的位置（B1 尚未提供）
  const want = process.argv.slice(2);
  const srcs = want.length ? want : fs.readdirSync(path.join(WINE, 'dlls/ntdll/unix')).filter((n) => /\.c$/.test(n)).sort();
  const report = {};
  for (const name of srcs) {
    if (SKIP.has(name)) { report[name] = 'skipped（硬體／架構專屬）'; continue; }
    const key = 'dlls/ntdll/unix/' + name;
    if (!files.dlls.ntdll.unix[name]) { report[name] = 'not found'; continue; }
    const args = ['clang', '--target=wasm32', '-fsyntax-only', '-fno-strict-aliasing', '-std=gnu11', '-w',
      '-I.', '-Iinclude', '-Idlls/ntdll', '-Idlls/ntdll/unix', '-Ishim', '-include', 'config.h', '-ferror-limit=0', '-D__i386__', key];
    // 執行器回傳的是位元組區塊（物件，key 為索引）與 null（區塊結束）；依序拼成文字再依換行切行
    let text = '';
    const sink = (chunk) => { if (chunk && typeof chunk === 'object') text += Buffer.from(Object.values(chunk)).toString('utf8'); };
    // 每輪遇到 fatal 的「缺標頭」就在虛擬 shim/ 放一個空標頭，再重跑；收集所有非 fatal 錯誤（未宣告函式、未知型別）
    let missing = [], errs = [];
    for (let round = 0; round < 80; round++) {
      text = '';
      try {
        await runClang(args, files, { stderr: sink, stdout: sink });
        errs = []; break;
      } catch (e) {
        errs = text.split('\n').filter((l) => /error:/.test(l));
        const mh = errs.map((l) => l.match(/fatal error: '([^']+)' file not found/)).find(Boolean);
        if (!mh) break;
        missing.push(mh[1]);
        setPath(files, 'shim/' + mh[1], Buffer.from('/* 探測用空標頭 */\n'));
      }
    }
    report[name] = { missingHeaders: missing, errors: errs.length, first: errs };
    process.stderr.write(name + ': ' + (typeof report[name] === 'string' ? report[name] : report[name].errors + ' errors') + '\n');
  }
  const out = path.join(process.env.TMPDIR || require('os').tmpdir(), 'unix_probe.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  process.stdout.write(out + '\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
