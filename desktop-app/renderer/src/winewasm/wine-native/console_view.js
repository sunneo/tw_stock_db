'use strict';
/* 把主控台的文字格畫成圖（工作執行緒的 OffscreenCanvas 2D），只重畫有變動的列。沒有 OffscreenCanvas 的環境（Node 測試）回 null。 */
const { LEAD, TRAIL } = require('./console_core.js');
const CW = 9, CH = 18, PAD = 4;
const FONT = '16px Consolas, "Cascadia Mono", Menlo, "DejaVu Sans Mono", "Liberation Mono", "Microsoft JhengHei", "Microsoft JhengHei UI", "PingFang TC", "Noto Sans CJK TC", "Noto Sans TC", monospace';
const css = (c) => 'rgb(' + (c & 255) + ',' + ((c >> 8) & 255) + ',' + ((c >> 16) & 255) + ')';
// 方塊元素（2580～259F 的常用部分）自己填，字型畫的會有縫
const BLOCK = { 0x2580: [0, 0, 1, 0.5], 0x2584: [0, 0.5, 1, 1], 0x2588: [0, 0, 1, 1], 0x258c: [0, 0, 0.5, 1], 0x2590: [0.5, 0, 1, 1] }, SHADE = { 0x2591: 0.25, 0x2592: 0.5, 0x2593: 0.75 };
function createView() {
  if (typeof OffscreenCanvas === 'undefined') return null;
  let cv = null, g = null, adv = 0, cur = null;
  const size = (s) => [(s.win.r - s.win.l + 1) * CW + PAD * 2, (s.win.b - s.win.t + 1) * CH + PAD * 2];
  const row = (s, vy) => {
    const y = s.win.t + vy, py = PAD + vy * CH, cols = s.win.r - s.win.l + 1;
    const color = (a) => { let f = a & 15, b = (a >> 4) & 15; if (a & 0x4000) [f, b] = [b, f]; return [f, b]; };
    for (let x = 0; x < cols;) {   // 底色：同色的連續格一次填
      const b = color(s.at[y * s.w + s.win.l + x])[1]; let e = x + 1; while (e < cols && color(s.at[y * s.w + s.win.l + e])[1] === b) e++;
      g.fillStyle = css(s.colors[b]); g.fillRect(PAD + x * CW, py, (e - x) * CW, CH); x = e;
    }
    for (let x = 0; x < cols; x++) {
      const p = y * s.w + s.win.l + x, a = s.at[p], c = s.ch[p]; if (c <= 32 || (a & TRAIL)) continue;
      const px = PAD + x * CW, two = (a & LEAD) || (c & 0xfc00) === 0xd800, w = two ? CW * 2 : CW; g.fillStyle = css(s.colors[color(a)[0]]);
      if (a & 0x8000) g.fillRect(px, py + CH - 1, w, 1);
      if (BLOCK[c]) { const [l, t, r, b] = BLOCK[c]; g.fillRect(px + l * w, py + t * CH, (r - l) * w, (b - t) * CH); continue; }
      if (SHADE[c]) { g.globalAlpha = SHADE[c]; g.fillRect(px, py, w, CH); g.globalAlpha = 1; continue; }
      const t = two && (c & 0xfc00) === 0xd800 ? String.fromCharCode(c, s.ch[p + 1]) : String.fromCharCode(c);
      if ((c & 0xfc00) === 0xdc00) continue;
      if (c < 0x2500 || (c < 0x2580 && !two)) { g.setTransform(CW / adv, 0, 0, 1, px, 0); g.fillText(t, 0, py + 14); g.setTransform(1, 0, 0, 1, 0, 0); continue; }
      const m = g.measureText(t).width; if (m > w || c < 0x2580) {   // 太寬的縮進格子；佔兩格的框線拉滿，相鄰才會接起來
        g.setTransform(w / m, 0, 0, 1, px, 0); g.fillText(t, 0, py + 14); g.setTransform(1, 0, 0, 1, 0, 0); } else g.fillText(t, px + (w - m) / 2, py + 14);
    }
  };
  return {
    size,
    /* 回傳 { x, y, w, h, sw, sh, rgba } 或 null（沒有要更新的） */
    draw(core) {
      const s = core.active; if (!s) return null;
      const [w, h] = size(s), rows = s.win.b - s.win.t + 1; let from = rows, to = -1;
      if (!cv || cv.width !== w || cv.height !== h) {
        cv = new OffscreenCanvas(w, h); g = cv.getContext('2d', { willReadFrequently: true, alpha: false }); g.font = FONT; g.textBaseline = 'alphabetic'; adv = g.measureText('0').width || CW;
        g.fillStyle = css(s.colors[(s.attr >> 4) & 15]); g.fillRect(0, 0, w, h); from = 0; to = rows - 1; cur = null;
      }
      const d = core.dirty; core.dirty = null; if (d) { from = Math.min(from, Math.max(0, d[1] - s.win.t)); to = Math.max(to, Math.min(rows - 1, d[3] - s.win.t)); }
      const cx = Math.min(s.cx, s.w - 1) - s.win.l, cy = s.cy - s.win.t, show = s.cursorVisible && !core.ended && cx >= 0 && cy >= 0 && cy < rows && cx <= s.win.r - s.win.l, key = show ? cx + ',' + cy + ',' + s.cursorSize : '';
      if (key !== (cur && cur.key)) { if (cur && cur.y >= 0) { from = Math.min(from, cur.y); to = Math.max(to, cur.y); } if (show) { from = Math.min(from, cy); to = Math.max(to, cy); } }
      if (to < from) return null;
      const whole = from === 0 && to === rows - 1;
      for (let y = from; y <= to; y++) row(s, y);
      if (show && cy >= from && cy <= to) { const hh = Math.max(2, Math.round(CH * s.cursorSize / 100)); g.fillStyle = css(s.colors[7]); g.fillRect(PAD + cx * CW, PAD + (cy + 1) * CH - hh, CW, hh); }
      cur = { key, y: show ? cy : -1 };
      const y0 = whole ? 0 : PAD + from * CH, y1 = whole ? h : PAD + (to + 1) * CH, im = g.getImageData(0, y0, w, y1 - y0);
      return { x: 0, y: y0, w, h: y1 - y0, sw: w, sh: h, rgba: new Uint8Array(im.data.buffer) };
    },
  };
}
module.exports = { createView, CW, CH, PAD };
