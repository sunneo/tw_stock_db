'use strict';
// IPC 推播節流測試（主行程 ipc.js）。假 BrowserWindow 收推播；服務用暫存資料夾。
// 執行：node --test training-service/ipc.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ipc = require('../training-service-ipc.js');

const sent = [];
const fakeWin = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push({ ch: ch, p: p }) } };
const ctx = {
  electron: { BrowserWindow: { getAllWindows: () => [fakeWin] } },
  userDataDir: () => fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-test-')),
  trainPython: process.execPath
};
const handlers = {};
ipc.register({ handle: (ch, fn) => { handlers[ch] = fn; } }, ctx);

test('註冊全部呼叫頻道', () => {
  for (const ch of ['fa:trainsvc:start', 'fa:trainsvc:cancel', 'fa:trainsvc:status', 'fa:trainsvc:list', 'fa:trainsvc:readEvents']) {
    assert.equal(typeof handlers[ch], 'function', ch);
  }
});

test('進度節流：同一工作的 step 爆量時立即只推 1 則，視窗結束補送最後一則', async () => {
  const job = 'thr-' + Date.now();
  for (let i = 1; i <= 100; i++) ipc.onEvent({ seq: i, job: job, kind: 'step', step: i, total: 100 });
  assert.equal(sent.filter((s) => s.p.job === job).length, 1);
  await new Promise((r) => setTimeout(r, 1150));
  const got = sent.filter((s) => s.p.job === job);
  assert.equal(got.length, 2);
  assert.equal(got[1].p.step, 100);
  assert.ok(got.every((s) => s.ch === 'fa:trainsvc:event'));
});

test('非進度事件立即推播，並先補送積壓的進度（順序不亂）', () => {
  const job = 'ord-' + Date.now();
  ipc.onEvent({ seq: 1, job: job, kind: 'step', step: 1 });
  ipc.onEvent({ seq: 2, job: job, kind: 'step', step: 2 });
  ipc.onEvent({ seq: 3, job: job, kind: 'done', step: 2 });
  const kinds = sent.filter((s) => s.p.job === job).map((s) => [s.p.kind, s.p.seq]);
  assert.deepEqual(kinds, [['step', 1], ['step', 2], ['done', 3]]);
});

test('壞的事件物件不丟例外', () => {
  assert.doesNotThrow(() => ipc.onEvent(null));
  assert.doesNotThrow(() => ipc.onEvent({ kind: 'step' }));
});
