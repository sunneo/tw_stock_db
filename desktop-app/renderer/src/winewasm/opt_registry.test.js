'use strict';
// node desktop-app/renderer/src/winewasm/opt_registry.test.js
const assert = require('assert');
const { createRegistry } = require('./opt_registry.js');
const E = (id, extra) => Object.assign({ id, kind: id.startsWith('draw.') ? 'draw' : 'compute', site: 'loop', example: 'patterns/x' }, extra);
const make = (spec) => createRegistry(spec).register(E('op.search')).register(E('op.copy')).register(E('draw.flat', { site: 'hostcall' })).register(E('op.new', { defaultOn: false }));
const on = (r) => r.report().filter((x) => x.on).map((x) => x.id).join(',');

assert.strictEqual(on(make('')), 'op.search,op.copy,draw.flat');
assert.strictEqual(on(make('-all,+op.search')), 'op.search');
assert.strictEqual(on(make('-draw.*')), 'op.search,op.copy');
assert.strictEqual(on(make('+op.new,-op.copy')), 'op.search,draw.flat,op.new');
assert.strictEqual(make('').enabled('op.typo'), false);

const r = make('');
r.hit('op.copy', 64, 0); r.hit('op.copy', 32, 1.5); r.fallback('op.copy', '跨唯讀頁'); r.fallback('op.copy', '跨唯讀頁');
const c = r.report().find((x) => x.id === 'op.copy');
assert.deepStrictEqual([c.hits, c.units, c.ms, c.fallbacks], [2, 96, 1.5, { '跨唯讀頁': 2 }]);
assert.strictEqual(r.frame(), 1);

assert.throws(() => r.register(E('op.copy')), /重複/);
assert.throws(() => r.register(E('copy', { kind: 'compute' })), /開頭/);
assert.throws(() => r.register(E('op.a', { site: 'x' })), /site/);
assert.throws(() => r.register({ id: 'op.b', kind: 'compute', site: 'loop' }), /example/);
console.log('opt_registry: OK');
