// Ported verbatim from desktop-app (sunneo), renderer/src/ir/ir_out_cpp_core.js @ 4dcf877bd. Do not edit here; re-copy from upstream.
/* C++「出」：核心 IR → 單檔 C++17 原始碼（共用 ir_out_typed_core.js）。純函式 UMD。見 DESIGN.core-ir.md 第 12 節。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(require('./ir_out_typed_core.js')); else root.FaIrOutCpp = factory(root.FaIrOutTyped); })(typeof self !== 'undefined' ? self : this, function (T) { 'use strict'; return T.make('cpp'); });
