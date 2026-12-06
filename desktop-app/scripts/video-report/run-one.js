#!/usr/bin/env node
// run-one.js — 桌面版主行程（fa:videoReport:run）用的子行程入口：讀一份 job JSON，跑一支影片，最後一行印出 {"files":{...}}。
// 用 ELECTRON_RUN_AS_NODE=1 由 Electron 執行檔啟動，所以不需要系統另外裝 Node。
'use strict';
const fs = require('fs');
const path = require('path');
const { processVideo } = require('./pipeline.js');

function pickSoffice(given) {
  if (given && given !== 'soffice') return given;
  const win = 'C:/Program Files/LibreOffice/program/soffice.exe';
  return process.platform === 'win32' && fs.existsSync(win) ? win : 'soffice';
}

try {
  const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const res = processVideo(job.video, job.outDir, job.base, {
    python: job.python || 'python', soffice: pickSoffice(job.soffice), work: job.work,
    deliver: job.deliver, build: job.build, pptxKept: job.pptxKept
  });
  process.stdout.write('\n' + JSON.stringify({ files: res.files }) + '\n');
} catch (e) {
  process.stderr.write(String((e && e.message) || e) + '\n');
  process.exit(1);
}
