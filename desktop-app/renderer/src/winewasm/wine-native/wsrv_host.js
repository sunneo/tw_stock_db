// M1 B3：宿主層載入 wineserver 獨立模組（wsrv.wasm）。
// 目前：所有 libc／Unix 匯入都是「未實作」的存根（呼叫即丟出具名錯誤）；hello 路徑的墊片於下一批依序補上。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const WASM = process.env.WSRV_WASM || path.join(os.tmpdir(), 'wsrv.wasm');

// 具名的未實作存根：呼叫時丟出錯誤，列出符號名稱（不靜默）
function unimplemented(name) {
  return () => { throw new Error('wsrv 未實作的匯入：' + name); };
}

async function load(imports = {}) {
  const bytes = fs.readFileSync(WASM);
  const mod = new WebAssembly.Module(bytes);
  const env = {};
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== 'function') continue;
    env[imp.name] = imports[imp.name] || unimplemented(imp.name);
  }
  const inst = await WebAssembly.instantiate(mod, { env, ...imports.modules });
  return { inst, memory: inst.exports.memory, exports: inst.exports };
}

module.exports = { load, WASM };

if (require.main === module) {
  load().then(({ exports }) => {
    const names = Object.keys(exports).sort();
    console.log('loaded', WASM, 'exports:', names.join(' '));
    console.log('wsrv_call present:', typeof exports.wsrv_call === 'function');
  }).catch((e) => { console.error('LOAD FAILED:', e.message); process.exit(1); });
}
