'use strict';
/*
 * classifier.js — D3D9 draw 指令分類器（純函式，無相依）。
 *
 * 判斷一筆 draw 能否走「快路徑」（宿主轉發 / 32px span 光柵）。
 * 不支援者回傳具體原因字串，呼叫端一律落回 guest 軟體光柵（correctness
 * baseline），絕不因分類失敗而整幀失敗。
 *
 * 只認通用形狀：不看位址、不看遊戲名、不寫死常數值以外的特例。
 * 狀態判斷依固定順序，回傳第一個失敗的原因（便於突變測試定位）。
 *
 * 常數來源：D3D9 SDK 標準值（D3DPT_*、D3DFVF_*、D3DRS_*、D3DCULL_*）。
 * rs 陣列以「狀態編號」為 DWORD 索引（與 d3d9_shim.c 的 rs 區一致，
 * 見 trace_format.js 的 decodeDraw）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaGfxClassifier = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  var PT = { POINTLIST: 1, LINELIST: 2, LINESTRIP: 3, TRIANGLELIST: 4, TRIANGLESTRIP: 5, TRIANGLEFAN: 6 };
  var FVF = { XYZ: 0x002, XYZRHW: 0x004, DIFFUSE: 0x040, TEX1: 0x100 };
  var RS = { ZENABLE: 7, ALPHATESTENABLE: 15, CULLMODE: 22, ALPHABLENDENABLE: 27,
    FOGENABLE: 28, STENCILENABLE: 52, LIGHTING: 137 };

  var REASON = {
    NULL_DRAW: 'null-draw',
    PRIM: 'prim-not-trianglelist',
    FVF: 'fvf-not-xyzrhw-tex1',
    STAGE1: 'stage1-texture-bound',
    LIGHTING: 'lighting-on',
    ALPHA_BLEND: 'alpha-blend-on',
    ALPHA_TEST: 'alpha-test-on',
    DEPTH: 'z-enable-on',
    STENCIL: 'stencil-on',
    FOG: 'fog-on',
    INDEX_COUNT: 'index-count-not-multiple-of-3',
    VERTEX_COUNT: 'vertex-count-too-small',
  };

  // draw：decodeDraw 的結果。回傳 {supported, reason}。
  function classifyDraw(draw) {
    if (!draw) return { supported: false, reason: REASON.NULL_DRAW };
    if (draw.prim !== PT.TRIANGLELIST) return { supported: false, reason: REASON.PRIM };
    var fvf = draw.fvf;
    if (!(fvf & FVF.XYZRHW) || !(fvf & FVF.TEX1) || (fvf & FVF.XYZ)) {
      return { supported: false, reason: REASON.FVF };
    }
    if (draw.tex && draw.tex[1]) return { supported: false, reason: REASON.STAGE1 };
    var rs = draw.rs;
    if (rs[RS.LIGHTING]) return { supported: false, reason: REASON.LIGHTING };
    if (rs[RS.ALPHABLENDENABLE]) return { supported: false, reason: REASON.ALPHA_BLEND };
    if (rs[RS.ALPHATESTENABLE]) return { supported: false, reason: REASON.ALPHA_TEST };
    if (rs[RS.ZENABLE]) return { supported: false, reason: REASON.DEPTH };
    if (rs[RS.STENCILENABLE]) return { supported: false, reason: REASON.STENCIL };
    if (rs[RS.FOGENABLE]) return { supported: false, reason: REASON.FOG };
    if (draw.nidx && draw.nidx % 3 !== 0) return { supported: false, reason: REASON.INDEX_COUNT };
    var tris = draw.nidx ? draw.nidx / 3 : draw.nverts / 3;
    if (!(tris >= 1) || draw.nverts < 3) return { supported: false, reason: REASON.VERTEX_COUNT };
    return { supported: true, reason: null };
  }

  return { PT: PT, FVF: FVF, RS: RS, REASON: REASON, classifyDraw: classifyDraw };
});
