// Ported verbatim from desktop-app (sunneo), renderer/src/ir/ir_out_ruby_core.js @ 4dcf877bd. Do not edit here; re-copy from upstream.
/* Ruby「出」：核心 IR → Ruby 原始碼（共用 ir_out_dyn_core.js）。純函式 UMD。見 DESIGN.core-ir.md 第 12 節。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_out_dyn_core.js')); else root.FaIrOutRuby = factory(root.FaIrOutDyn); })(typeof self !== 'undefined' ? self : this, function (T) { 'use strict'; return T.make('ruby'); });
