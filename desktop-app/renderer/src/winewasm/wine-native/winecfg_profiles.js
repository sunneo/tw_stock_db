'use strict';
// §2.330 winecfg JIT 設定檔位映射（佇列 4）：純函數、零行為差。
// 後端 plumbing 已通（worker_entry msg.jitEnable/jitThreshold/tcacheMaxBytes/
// tcacheMaxEntries/tcacheImport/tcacheExport），缺宿主 UI 送參＋持久化；
// 本模組先把「檔位 → jitEnable 字串」與「進階個別開關正規化」定成單一真相，
// 宿主設定頁 import 後把結果放進 msg.jitEnable 即可，不必各自拼字串。
// 預設檔位 compat ＝ 現產品預設（m0_run §2.462：tiered,regpromo,lazyflags，
// Gage 2026-12-21 17:13 決定翻入 lazyflags）。各概念 tune 定案後只改本檔的檔位表。

// 七項 JIT 概念（x86_jit.js jitOn 名稱，順序＝設定頁顯示序）。
const JIT_CONCEPTS = ['tiered', 'regpromo', 'lazyflags', 'superblock', 'pgo', 'heuristic', 'blocklto'];

// 檔位表：compat 相容（現預設）／balanced 平衡／performance 效能優先。
// balanced/performance 含尚未翻預設的概念（blocklto 門檻未定案等），宿主 UI 上線前
// 不應預設選用；tune 定案後再調整成員。superblock 熱邊/pgo 間接 guard 的 profile
// 計數自 §2.435 起由 jitEnable 自動建立，宿主只需送 jitEnable 字串。
const PROFILES = {
  compat: ['tiered', 'regpromo', 'lazyflags'],   // §2.462
  balanced: ['tiered', 'regpromo', 'lazyflags', 'superblock', 'pgo', 'heuristic'],
  performance: ['tiered', 'regpromo', 'lazyflags', 'superblock', 'pgo', 'heuristic', 'blocklto'],
};
const DEFAULT_PROFILE = 'compat';

// 正規化任意輸入（陣列或逗號字串）→ 依 JIT_CONCEPTS 順序去重的合法開關陣列。
// 未知名稱丟棄（拼錯不應讓 worker 收到無效開關）；空輸入＝全關（A/B 用）。
function normalizeConcepts(input) {
  const list = Array.isArray(input) ? input : String(input == null ? '' : input).split(',');
  const on = new Set(list.map((s) => String(s).trim()).filter(Boolean));
  return JIT_CONCEPTS.filter((c) => on.has(c));
}

// 檔位 → jitEnable 字串。未知檔位退回預設檔位（設定檔損壞不應全關 JIT）。
function profileJitEnable(profile) {
  const members = PROFILES[profile] || PROFILES[DEFAULT_PROFILE];
  return normalizeConcepts(members).join(',');
}

// 進階模式：檔位為底、個別開關覆寫（overrides: {concept: bool}）。
// 回傳 { jitEnable, concepts, profile }；profile 為 'custom' 若結果不等於任何檔位。
function resolveJitEnable(profile, overrides) {
  const base = new Set(PROFILES[profile] || PROFILES[DEFAULT_PROFILE]);
  if (overrides) {
    for (const c of JIT_CONCEPTS) {
      if (overrides[c] === true) base.add(c);
      else if (overrides[c] === false) base.delete(c);
    }
  }
  const concepts = normalizeConcepts([...base]);
  const jitEnable = concepts.join(',');
  let matched = 'custom';
  for (const name of Object.keys(PROFILES)) {
    if (profileJitEnable(name) === jitEnable) { matched = name; break; }
  }
  return { jitEnable, concepts, profile: matched };
}

// §2.338 host 音訊增益 knob（Gage 2026-12-21 01:51 決策，推翻 §2.257
// normalization 定調）：WinQuake guest paint 振幅本身低（peak 約滿幅 4%、
// cvar volume 拉滿僅 5.7%），host 路徑無縮放 bug，故增益做成 winecfg
// 設定而非寫死 normalization。預設 1＝現行為零差；上限 16（peak 4%→64%
// 滿幅級，超過只剩削波）；0＝靜音。宿主 UI/PCM 出口接線後以
// normalizeAudioGain 正規化後套用（套用點須削波保護，不得溢位回繞）。
const AUDIO_GAIN = { default: 1, min: 0, max: 16 };
function normalizeAudioGain(input) {
  const g = typeof input === 'string' && input.trim() !== '' ? Number(input) : input;
  if (typeof g !== 'number' || !Number.isFinite(g)) return AUDIO_GAIN.default;
  return Math.min(AUDIO_GAIN.max, Math.max(AUDIO_GAIN.min, g));
}

// 完整設定解析：JIT 檔位/覆寫＋音訊增益，宿主一次取齊送 worker。
function resolveSettings(profile, overrides, audioGain) {
  return { ...resolveJitEnable(profile, overrides), audioGain: normalizeAudioGain(audioGain) };
}

module.exports = { JIT_CONCEPTS, PROFILES, DEFAULT_PROFILE, normalizeConcepts, profileJitEnable, resolveJitEnable, AUDIO_GAIN, normalizeAudioGain, resolveSettings };
