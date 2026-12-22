// host_shims injection tests (HANDOFF 2.225): run with Electron node.
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const { SHIMS, shimBytes, injectHostShims } = require('./host_shims.js');
let n = 0;
for (const [name, s] of Object.entries(SHIMS)) {
  const b = shimBytes(name);
  assert.strictEqual(b.length, s.size, name + ' size');
  assert.strictEqual(crypto.createHash('md5').update(b).digest('hex'), s.md5, name + ' md5');
  assert.strictEqual(String.fromCharCode(b[0], b[1]), 'MZ', name + ' MZ');
  n += 3;
}
// stale shim in appFiles is replaced and override added
let r = injectHostShims({ 'ddraw.dll': new Uint8Array([1, 2]), 'data.mpq': new Uint8Array([9]) }, undefined, { builtin: false });
assert.deepStrictEqual(r.replaced, ['ddraw.dll']); assert.strictEqual(r.files['ddraw.dll'].length, SHIMS['ddraw.dll'].size);
assert.strictEqual(r.overrides, 'ddraw=native'); assert.strictEqual(r.files['data.mpq'][0], 9); n += 4;
// case-insensitive key, existing override preserved, dsound explicit native injects
r = injectHostShims({ 'DDRAW.DLL': new Uint8Array([1]) }, 'dsound=native', { builtin: false });
assert.deepStrictEqual(r.replaced.sort(), ['ddraw.dll', 'dsound.dll']);
assert.ok(r.overrides.includes('dsound=native') && r.overrides.includes('ddraw=native')); n += 2;
// builtin (default): every shim is added; caller's non-native override is respected
r = injectHostShims({ 'readme.txt': new Uint8Array([1]) }, 'opengl32=builtin');
assert.strictEqual(r.replaced.length, Object.keys(SHIMS).length - 1); assert.ok(!r.files['opengl32.dll']);
assert.ok(r.overrides.includes('dinput=native') && !r.overrides.includes('opengl32=native')); n += 3;
// builtin off, no shim and no override: untouched
r = injectHostShims({ 'readme.txt': new Uint8Array([1]) }, undefined, { builtin: false });
assert.deepStrictEqual(r.replaced, []); assert.strictEqual(r.overrides, undefined);
assert.deepStrictEqual(Object.keys(r.files), ['readme.txt']); n += 3;
// subdir shim is not the exe-dir shim: untouched
r = injectHostShims({ 'sub/ddraw.dll': new Uint8Array([1]) }, undefined, { builtin: false });
assert.deepStrictEqual(r.replaced, []); n += 1;
console.log('host_shims.test OK', n, 'assertions');
