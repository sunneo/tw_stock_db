'use strict';
// §2.330 winecfg_profiles unit test：node winecfg_profiles.test.js
const assert = require('assert');
const { JIT_CONCEPTS, PROFILES, DEFAULT_PROFILE, normalizeConcepts, profileJitEnable, resolveJitEnable, AUDIO_GAIN, normalizeAudioGain, resolveSettings } = require('./winecfg_profiles.js');

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };

t('預設檔位＝現產品預設 tiered,regpromo,lazyflags（§2.462）', () => {
  assert.strictEqual(DEFAULT_PROFILE, 'compat');
  assert.strictEqual(profileJitEnable('compat'), 'tiered,regpromo,lazyflags');
  assert.strictEqual(profileJitEnable(undefined), 'tiered,regpromo,lazyflags');
});

t('三檔位皆為合法概念子集且遞增', () => {
  for (const name of ['compat', 'balanced', 'performance']) {
    for (const c of PROFILES[name]) assert.ok(JIT_CONCEPTS.includes(c), name + ':' + c);
  }
  assert.ok(PROFILES.compat.length < PROFILES.balanced.length);
  assert.ok(PROFILES.balanced.length < PROFILES.performance.length);
  assert.strictEqual(profileJitEnable('performance'), JIT_CONCEPTS.join(','));
});

t('未知檔位退回預設、不全關', () => {
  assert.strictEqual(profileJitEnable('turbo'), 'tiered,regpromo,lazyflags');
  assert.strictEqual(profileJitEnable(''), 'tiered,regpromo,lazyflags');
});

t('normalizeConcepts：順序/去重/未知丟棄/空全關', () => {
  assert.deepStrictEqual(normalizeConcepts('heuristic,tiered,heuristic'), ['tiered', 'heuristic']);
  assert.deepStrictEqual(normalizeConcepts(['pgo', 'bogus', ' regpromo ']), ['regpromo', 'pgo']);
  assert.deepStrictEqual(normalizeConcepts(''), []);
  assert.deepStrictEqual(normalizeConcepts(null), []);
});

t('resolveJitEnable：檔位無覆寫回原檔位', () => {
  assert.deepStrictEqual(resolveJitEnable('balanced'), {
    jitEnable: 'tiered,regpromo,lazyflags,superblock,pgo,heuristic',
    concepts: PROFILES.balanced, profile: 'balanced',
  });
});

t('resolveJitEnable：個別覆寫→custom、覆寫回檔位→原名', () => {
  const r = resolveJitEnable('compat', { heuristic: true });
  assert.strictEqual(r.jitEnable, 'tiered,regpromo,lazyflags,heuristic');
  assert.strictEqual(r.profile, 'custom');
  const back = resolveJitEnable('balanced', { blocklto: true });
  assert.strictEqual(back.profile, 'performance');
  const off = resolveJitEnable('performance', { tiered: false, regpromo: false, lazyflags: false, superblock: false, pgo: false, heuristic: false, blocklto: false });
  assert.strictEqual(off.jitEnable, '');
  assert.strictEqual(off.profile, 'custom');
});

t('resolveJitEnable：未知覆寫鍵忽略', () => {
  const r = resolveJitEnable('compat', { bogus: true, tiered: 'yes' });
  assert.strictEqual(r.jitEnable, 'tiered,regpromo,lazyflags');
  assert.strictEqual(r.profile, 'compat');
});

t('normalizeAudioGain：預設1/夾限0..16/壞輸入回預設（§2.338）', () => {
  assert.strictEqual(AUDIO_GAIN.default, 1);
  assert.strictEqual(normalizeAudioGain(undefined), 1);
  assert.strictEqual(normalizeAudioGain(null), 1);
  assert.strictEqual(normalizeAudioGain('bogus'), 1);
  assert.strictEqual(normalizeAudioGain(NaN), 1);
  assert.strictEqual(normalizeAudioGain(Infinity), 1);
  assert.strictEqual(normalizeAudioGain(0), 0);
  assert.strictEqual(normalizeAudioGain(-3), 0);
  assert.strictEqual(normalizeAudioGain(8), 8);
  assert.strictEqual(normalizeAudioGain('4.5'), 4.5);
  assert.strictEqual(normalizeAudioGain(100), 16);
});

t('resolveSettings：JIT＋增益一次取齊、預設零行為差', () => {
  assert.deepStrictEqual(resolveSettings(), {
    jitEnable: 'tiered,regpromo,lazyflags', concepts: PROFILES.compat, profile: 'compat', audioGain: 1,
  });
  const r = resolveSettings('balanced', { blocklto: true }, 8);
  assert.strictEqual(r.profile, 'performance');
  assert.strictEqual(r.audioGain, 8);
});

console.log(`winecfg_profiles.test: ${passed} passed`);
