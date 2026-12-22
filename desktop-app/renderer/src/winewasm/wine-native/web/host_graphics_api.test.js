'use strict';
/* host_graphics_api 單元測試：node host_graphics_api.test.js（無相依） */
const assert = require('assert');
const { createHostGraphics } = require('./host_graphics_api.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('ok -', m); };

// 1. 三面指令記錄與順序
{
  const h = createHostGraphics({});
  h.ddraw.createSurface('primary', 640, 480);
  h.ddraw.blit('primary', 'back', { x: 0, y: 0, w: 640, h: 480 }, null, { stretch: true });
  h.d2d.fillRect(0, 0, 100, 20, [1, 0, 0, 1]);
  h.d3d.createDevice(640, 480);
  h.d3d.clear([0, 0, 0.2, 1], 1, 0);
  h.d3d.drawPrimitive('trianglelist', 0, 36);
  h.d3d.present('primary');
  const r = h.flush();
  const ops = h.log().map(c => c.face + '.' + c.op);
  assert.deepStrictEqual(ops, ['ddraw.createSurface', 'ddraw.blit', 'd2d.fillRect',
    'd3d.createDevice', 'd3d.clear', 'd3d.drawPrimitive', 'd3d.present']);
  ok(r.presented && r.presented.face === 'd3d', '三面保序 + present 觸發');
  ok(h.stats().byFace.ddraw === 2 && h.stats().byFace.d3d === 4, 'byFace 計數');
}

// 2. present 合併：三個 present 只呈現最新
{
  let presents = 0;
  const h = createHostGraphics({ onPresent: () => presents++ });
  h.d3d.clear([0, 0, 0, 1]); h.d3d.present('s');
  h.d3d.clear([1, 0, 0, 1]); h.d3d.present('s');
  h.d3d.clear([0, 1, 0, 1]); h.d3d.present('s');
  h.flush();
  ok(presents === 1 && h.stats().coalesced === 2, 'present 合併 3→1');
}

// 3. buffer 回傳 pool：exact-size 重用
{
  const h = createHostGraphics({});
  const b = h.takeBuffer(640 * 480 * 4);
  ok(h.returnBuffer(b) === true, 'returnBuffer 收');
  const b2 = h.takeBuffer(640 * 480 * 4);
  ok(b2 === b && h.stats().poolHit === 1, 'pool exact-size 重用同一塊');
  ok(h.returnBuffer(null) === false && h.returnBuffer({}) === false, '壞 buffer 拒收');
}

// 4. 能力缺失退回 software；開關關閉也退回
{
  const h = createHostGraphics({});
  ok(h.capabilities().backend === 'software', '無 gl/webgpu → software 退回');
  h.d3d.clear([0, 0, 0, 1]); h.d3d.present('s'); h.flush();
  ok(h.stats().fallbacks === 1, 'software 退回計數');
  const gl = mockGl();
  const h2 = createHostGraphics({ gl, accel: false });
  ok(h2.backend() === 'software', 'winecfg 加速關 → software（即使有 gl）');
  ok(h2.setAccel(true) === 'webgl2', '加速開 + gl → webgl2');
}

// 5. WebGL2 後端介面：mock gl 收到 clear/viewport/state/draw
{
  const gl = mockGl();
  const h = createHostGraphics({ gl });
  h.d3d.setViewport(0, 0, 640, 480);
  h.d3d.setRenderState('blend', true);
  h.d3d.setRenderState('depthTest', true);
  h.d3d.clear([0.1, 0.2, 0.3, 1], 1, 0);
  h.d3d.drawPrimitive('trianglelist', 0, 36);
  h.d3d.drawIndexed('trianglelist', 0, 36);
  h.d3d.present('s'); h.flush();
  const names = gl.calls.map(c => c[0]);
  ok(names.includes('viewport') && names.includes('clear') &&
     names.includes('drawArrays') && names.includes('drawElements'), 'gl 收到 viewport/clear/draw');
  ok(gl.calls.filter(c => c[0] === 'enable').length === 2, 'blend+depth enable');
}

// 6. D2D text 佔位誠實標明；未知面拒收
{
  const h = createHostGraphics({});
  h.d2d.drawText('hello', 0, 0, [1, 1, 1, 1]); h.d2d.present('s'); h.flush();
  ok(h.capabilities().text === false && h.warnings().length === 1, 'drawText 佔位 + warning');
  ok(h.submit('vulkan', 'draw', {}).ok === false, '未知面拒收');
}

function mockGl() {
  const calls = [];
  const rec = name => (...a) => { calls.push([name, ...a]); return {}; };
  return { calls, COLOR_BUFFER_BIT: 1, DEPTH_BUFFER_BIT: 2, STENCIL_BUFFER_BIT: 4,
    BLEND: 5, DEPTH_TEST: 6, STENCIL_TEST: 7, CULL_FACE: 8, TEXTURE_2D: 9,
    RGBA: 10, UNSIGNED_BYTE: 11, UNSIGNED_SHORT: 12,
    POINTS: 13, LINES: 14, LINE_STRIP: 15, TRIANGLES: 16, TRIANGLE_STRIP: 17, TRIANGLE_FAN: 18,
    clearColor: rec('clearColor'), clear: rec('clear'), viewport: rec('viewport'),
    enable: rec('enable'), disable: rec('disable'), createTexture: rec('createTexture'),
    bindTexture: rec('bindTexture'), texImage2D: rec('texImage2D'),
    drawArrays: rec('drawArrays'), drawElements: rec('drawElements') };
}
console.log('host_graphics_api: ' + n + ' passed');
