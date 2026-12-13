'use strict';
// FreeType 2.13.3 的 wasm32 建置共用（見 docs/HANDOFF-wasm-wine.md §2.12）：
//   - 來源：ai-temp/wine-src/freetype-src/freetype-2.13.3（不進 git；FTL 授權，來自 freetype.org 的 tar.xz，sha256 見 HANDOFF）
//   - 虛擬檔案表的 include 樹：ftinc/（ft2build.h、freetype/…）；覆寫的模組清單：ftcfg/freetype/config/ftmodule.h
//   - 系統層：ftext/ftsystem_wasm.c（取代 builds/ansi、builds/unix 的檔案層）
//   - 編譯單元：與 CMakeLists.txt 的 BASE_SRCS、各模組 unity 檔相同；只取 Wine 字型後端需要的子集
// 被 tools/build_freetype.js（編 FreeType 物件）與 unix_probe.js（SRC_SUB=win32u 的 freetype.c 需要 include）共用。
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const REPO = path.resolve(HERE, '../../../../../..');   // tw_stock_db（與 tools/build_wine_assets.js 的 ai-temp 相同深度）
const FT_SRC = process.env.FT_SRC || path.join(REPO, 'ai-temp/wine-src/freetype-src/freetype-2.13.3');
const GLIBC_INC = process.env.GLIBC_INC || '//wsl.localhost/Ubuntu-22.04/home/user/glibc32-build/install/usr/include';
// 核心 UAPI 的 linux/ 標頭（glibc 的 bits/local_lim.h 需要 linux/limits.h；與 unix_probe.js 的 KERNEL_LINUX 相同來源）
const KERNEL_LINUX = process.env.KERNEL_LINUX || '//wsl.localhost/Ubuntu-22.04/usr/include/linux';

// 編譯單元（相對 FT_SRC；staging 後放在 ft/ 之下）
const UNITS = [
  'src/base/ftbase.c', 'src/base/ftinit.c', 'src/base/ftdebug.c', 'src/base/ftbitmap.c', 'src/base/ftglyph.c',
  'src/base/ftbbox.c', 'src/base/ftgasp.c', 'src/base/ftfstype.c', 'src/base/ftmm.c', 'src/base/ftpatent.c',
  'src/base/ftstroke.c', 'src/base/ftsynth.c', 'src/base/ftwinfnt.c',
  'src/sfnt/sfnt.c', 'src/truetype/truetype.c', 'src/cff/cff.c', 'src/psaux/psaux.c', 'src/psnames/psnames.c',
  'src/pshinter/pshinter.c', 'src/smooth/smooth.c', 'src/raster/raster.c', 'src/winfonts/winfnt.c',
  'src/gzip/ftgzip.c',   // ftobjs 會呼叫 FT_Gzip_Uncompress（壓縮字型流）；CMake 的 BASE_SRCS 也含它
];
const SRC_DIRS = ['src/base', 'src/sfnt', 'src/truetype', 'src/cff', 'src/psaux', 'src/psnames', 'src/pshinter', 'src/smooth', 'src/raster', 'src/winfonts', 'src/gzip'];

// 虛擬檔案表是巢狀物件：'a/b/c.h' → {a:{b:{'c.h': buf}}}（與 unix_probe.js 的 setPath 相同）
function setFile(tree, rel, buf) {
  const parts = rel.split('/');
  let o = tree;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] || (o[parts[i]] = {});
  o[parts[parts.length - 1]] = buf;
}
function stageDir(tree, absDir, dest, re) {
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    const a = absDir + '/' + ent.name, d = dest + '/' + ent.name;
    if (ent.isDirectory()) stageDir(tree, a, d, re);
    else if (re.test(ent.name)) setFile(tree, d, fs.readFileSync(a));
  }
}

// 只放 include 與覆寫（win32u 的 freetype.c 編譯時只需要這一部分）
function stageFreetypeHeaders(tree) {
  stageDir(tree, path.join(FT_SRC, 'include'), 'ftinc', /\.h$/);
  setFile(tree, 'ftcfg/freetype/config/ftmodule.h', fs.readFileSync(path.join(HERE, 'ftmodule.h')));
}
// 完整建置用：標頭＋原始碼＋系統層＋glibc 標頭（與 unix 側相同的 i386 glibc，ILP32）
function stageFreetypeAll(tree) {
  stageFreetypeHeaders(tree);
  setFile(tree, 'ftext/ftsystem_wasm.c', fs.readFileSync(path.join(HERE, 'ftsystem_wasm.c')));
  for (const d of SRC_DIRS) stageDir(tree, path.join(FT_SRC, d), 'ft/' + d, /\.(c|h|inc)$/);
  stageDir(tree, GLIBC_INC, 'sysroot/glibc', /\.h$/);
  stageDir(tree, KERNEL_LINUX, 'sysroot/kernel/linux', /\.h$/);
}

// 編譯旗標：wasm32、ILP32（與 unix 側相同）；模組清單由 ftcfg 覆寫；不定義 dlopen 相關旗標
// 不定義 __i386__：ftcalc.h 在 __i386__ 下會用 x86 內嵌組合語言（wasm32 不能編）；FreeType 不需要它（那是 Wine 的標頭要求）
const CFLAGS = ['--target=wasm32', '-c', '-fno-strict-aliasing', '-std=gnu11', '-w',
  '-DFT2_BUILD_LIBRARY', '-ffunction-sections', '-fdata-sections',
  '-Iftcfg', '-Iftinc', '-isystem', 'sysroot/glibc', '-isystem', 'sysroot/kernel'];

module.exports = { FT_SRC, UNITS, CFLAGS, stageFreetypeHeaders, stageFreetypeAll, setFile };
