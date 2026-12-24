// 把 FFmpeg 的 Indeo 3／5 解碼器編成獨立 wasm（LGPL 2.1+），並產生可上傳資產庫的資料夾：
//   node tools/indeo-decoder/build.js <ffmpeg-8.0 解開的資料夾> <輸出資料夾> [ffmpeg-8.0.tar.xz]
// 編譯器：yowasp-clang（同 build_freetype.js；YOWASP_BUNDLE 可指定位置）。FFmpeg 原始碼不改、不進本專案。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const REPO = path.resolve(__dirname, '../../../../../../..');
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
const UNITS = ['libavcodec/indeo3.c', 'libavcodec/indeo5.c', 'libavcodec/ivi.c', 'libavcodec/ivi_dsp.c', 'libavcodec/vlc.c', 'libavcodec/hpeldsp.c', 'libavcodec/mathtables.c', 'libavutil/reverse.c'];
// 自寫的最小設定（取代 configure 產生的 config.h）：沒有組合語言、沒有執行緒、只開兩個解碼器
const CONFIG = `#define FFMPEG_CONFIGURATION "indeo3 indeo5 only"
#define FFMPEG_LICENSE "LGPL version 2.1 or later"
#define CONFIG_INDEO3_DECODER 1
#define CONFIG_INDEO5_DECODER 1
#define CONFIG_SMALL 0
#define CONFIG_MEMORY_POISONING 0
#define CONFIG_GRAY 0
#define HAVE_THREADS 0
#define HAVE_PTHREADS 0
#define HAVE_FAST_UNALIGNED 1
#define HAVE_FAST_CLZ 1
#define HAVE_FAST_64BIT 0
#define HAVE_BIGENDIAN 0
#define HAVE_INLINE_ASM 0
#define ARCH_X86 0
#define ARCH_ARM 0
#define ARCH_AARCH64 0
#define ARCH_ALPHA 0
#define ARCH_PPC 0
#define ARCH_MIPS 0
#define ARCH_LOONGARCH 0
#define ARCH_LOONGARCH64 0
#define ARCH_RISCV 0
#define ARCH_WASM 0
` + 'HAVE_ATAN2F HAVE_ATANF HAVE_CBRT HAVE_CBRTF HAVE_COPYSIGN HAVE_COSF HAVE_ERF HAVE_EXP2 HAVE_EXP2F HAVE_EXPF HAVE_HYPOT HAVE_ISFINITE HAVE_ISINF HAVE_ISNAN HAVE_LDEXPF HAVE_LLRINT HAVE_LLRINTF HAVE_LOG10F HAVE_LOG2 HAVE_LOG2F HAVE_LRINT HAVE_LRINTF HAVE_POWF HAVE_RINT HAVE_ROUND HAVE_ROUNDF HAVE_SINF HAVE_TRUNC HAVE_TRUNCF'
  .split(' ').map((n) => '#define ' + n + ' 1\n').join('');   // wasi-libc 都有這些數學函式
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function main() {
  const [src, out] = process.argv.slice(2).map((p) => path.resolve(p));
  if (!out) throw new Error('用法：build.js <ffmpeg 原始碼> <輸出資料夾>');
  const files = { 'indeo_glue.c': fs.readFileSync(path.join(__dirname, 'indeo_glue.c')), 'config.h': CONFIG, 'config_components.h': CONFIG.match(/#define CONFIG_INDEO.*\n/g).join(''),
    'libavutil/avconfig.h': '#define AV_HAVE_BIGENDIAN 0\n#define AV_HAVE_FAST_UNALIGNED 1\n' };
  for (const d of ['libavcodec', 'libavutil']) for (const f of fs.readdirSync(path.join(src, d))) if (/\.[ch]$/.test(f)) files[d + '/' + f] = files[d + '/' + f] || fs.readFileSync(path.join(src, d, f));
  const tree = {};   // yowasp 的虛擬檔案系統是巢狀物件
  for (const [k, v] of Object.entries(files)) { const i = k.indexOf('/'); if (i < 0) tree[k] = v; else (tree[k.slice(0, i)] = tree[k.slice(0, i)] || {})[k.slice(i + 1)] = v; }
  const { runClang } = await import(pathToFileURL(BUNDLE).href);
  const flags = ['--target=wasm32-wasip1', '-O3', '-msimd128', '-I.', '-DHAVE_AV_CONFIG_H', '-D_ISOC11_SOURCE', '-ffunction-sections', '-w'];
  const run = async (args, fsys) => {
    let text = ''; const sink = (c) => { if (c) text += Buffer.from(c).toString('utf8'); };
    try { return await runClang(args, fsys, { stderr: sink, stdout: sink }); } catch (e) { throw new Error(args[args.length - 1] + '\n' + text.split('\n').filter((l) => /error|undefined/.test(l)).slice(0, 12).join('\n') || text.slice(-1500) || e.stack); }
  };
  const objs = {};
  for (const u of ['indeo_glue.c', ...UNITS]) { const o = u.replace(/\W/g, '_') + '.o'; objs[o] = (await run(['clang', ...flags, '-c', '-o', o, u], tree))[o]; }
  const name = 'indeo.wasm';
  const linked = await run(['clang', '--target=wasm32-wasip1', '-O3', '-nostartfiles', '-Wl,--no-entry', '-Wl,--gc-sections', '-Wl,--strip-all', '-Wl,-z,stack-size=262144', '-Wl,--export-memory', '-o', name, ...Object.keys(objs)], objs);
  const wasm = Buffer.from(linked[name]);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, name), wasm);
  // 資產庫資料夾：內容定址的 wasm、授權全文、來源與建置說明、本專案自寫的兩個檔（官方原始碼壓縮檔由呼叫者放進來，見 README）
  const pkg = path.join(out, 'wine-indeo'), file = 'indeo-' + sha(wasm).slice(0, 12) + '.wasm';
  fs.rmSync(pkg, { recursive: true, force: true }); fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, file), wasm);
  for (const [f, t] of [[path.join(src, 'COPYING.LGPLv2.1'), 'COPYING.LGPLv2.1'], [path.join(__dirname, 'indeo_glue.c'), 'indeo_glue.c'], [__filename, 'build.js'], [path.join(__dirname, 'README.md'), 'README.md']]) fs.copyFileSync(f, path.join(pkg, t));
  const tar = process.argv[4]; if (tar) fs.copyFileSync(tar, path.join(pkg, path.basename(tar)));
  const list = fs.readdirSync(pkg).map((f) => { const b = fs.readFileSync(path.join(pkg, f)); return { path: f, size: b.length, sha256: sha(b) }; });
  fs.writeFileSync(path.join(pkg, 'manifest.json'), JSON.stringify({ schema: 1, name: 'wine-indeo', license: 'LGPL-2.1-or-later', source: 'FFmpeg ' + fs.readFileSync(path.join(src, 'RELEASE'), 'utf8').trim(), files: list }, null, 2) + '\n');
  const m = new WebAssembly.Module(wasm);
  console.log(name, wasm.length, sha(wasm), '匯入', WebAssembly.Module.imports(m).map((i) => i.module + '.' + i.name).join(' ') || '（無）');
}
main().catch((e) => { console.error('build 失敗：' + e.message); process.exit(1); });
