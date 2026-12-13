// 把 FreeType 2.13.3（靜態連結、無 dlopen）以 yowasp-clang 編成 wasm32 物件，放進 wine_unix_obj（unix_link.js 會連結）。
//   用法：node tools/build_freetype.js [單元 ...]   （預設：freetype/stage.js 的 UNITS ＋ ftsystem_wasm.c）
// 產出：$TMPDIR/wine_unix_obj/ft_<目錄>_<檔名>.o；每個單元的錯誤逐行印出，全部通過才回報 OK。
// 來源與版本：見 freetype/stage.js 的註解（HANDOFF §2.12）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const ST = require('../freetype/stage.js');

const REPO = path.resolve(__dirname, '../../../../../..');   // tw_stock_db（tools 比 wine-native 深一層）
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
const OBJDIR = path.join(os.tmpdir(), 'wine_unix_obj');

async function main() {
  const { runClang } = await import(pathToFileURL(BUNDLE).href);
  const files = {};
  ST.stageFreetypeAll(files);
  const units = process.argv.slice(2).length ? process.argv.slice(2) : ['ftext/ftsystem_wasm.c', ...ST.UNITS.map((u) => 'ft/' + u)];
  fs.mkdirSync(OBJDIR, { recursive: true });
  let bad = 0;
  for (const u of units) {
    const obj = 'ft_' + u.replace(/^ft\//, '').replace(/^ftext\//, 'sys_').replace(/^src\//, '').replace(/\//g, '_').replace(/\.c$/, '') + '.o';
    let text = '';
    const sink = (c) => { if (c && typeof c === 'object') text += Buffer.from(Object.values(c)).toString('utf8'); };
    try {
      const r = await runClang(['clang', ...ST.CFLAGS, '-o', obj, u], files, { stderr: sink, stdout: sink });
      if (!r || !r[obj]) throw new Error('no object produced');
      fs.writeFileSync(path.join(OBJDIR, obj), Buffer.from(r[obj]));
      process.stderr.write(u + ' -> ' + obj + ': OK\n');
    } catch (e) {
      bad++;
      const errs = text.split('\n').filter((l) => /error:/.test(l)).slice(0, 8);
      process.stderr.write(u + ': FAILED ' + (e.message || '') + '\n' + errs.join('\n') + '\n');
    }
  }
  if (bad) { console.error(bad + ' 個單元失敗'); process.exit(1); }
  console.log('FreeType ' + units.length + ' 個單元全部編成 wasm32 物件 -> ' + OBJDIR);
}

main().catch((e) => { console.error('build_freetype 失敗：' + e.message); process.exit(1); });
