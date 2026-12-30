// 把 renderer/src/chat/send_queue.js 嵌進 renderer/src/floating-assistant.js 的 SENDQUEUE 區塊（只改這一段）。
// 用法：node scripts/embed-send-queue.js ，之後跑 node build-assistant.js 重產 renderer/floating-assistant.js 與 .min.js。
// 只動 SENDQUEUE-BEGIN／SENDQUEUE-END 之間，不跑 embed-code-ui.js 的全部重產（避免其他區塊因未同步而被改動）。
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SRC_FILE = path.join(root, 'renderer', 'src', 'floating-assistant.js');
const MODULE_FILE = path.join(root, 'renderer', 'src', 'chat', 'send_queue.js');
const BEGIN = '/* SENDQUEUE-BEGIN */';
const END = '/* SENDQUEUE-END */';

const moduleText = fs.readFileSync(MODULE_FILE, 'utf8').replace(/\r\n/g, '\n');
const src = fs.readFileSync(SRC_FILE, 'utf8');
const a = src.indexOf(BEGIN);
const b = src.indexOf(END);
if (a < 0 || b < 0 || b < a) throw new Error('找不到 SENDQUEUE-BEGIN／SENDQUEUE-END 標記（或順序錯）');
const block = BEGIN + '\nconst FA_SEND_QUEUE_SRC = ' + JSON.stringify(moduleText) + ';\n';
const out = src.slice(0, a) + block + src.slice(b);
if (out !== src) fs.writeFileSync(SRC_FILE, out, 'utf8');
console.log('已更新 FA_SEND_QUEUE_SRC（' + moduleText.length + ' 字元）' + (out === src ? '（沒有變動）' : ''));
