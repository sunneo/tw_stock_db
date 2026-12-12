// 差分除錯器：軌跡輸出（JSONL）。我們這端（wasm）與原生參考（WSL）共用同一格式，由 tools/align.js 逐事件比對。
//
// 事件格式（每行一個 JSON）：
//   {"layer":"nt+","name":"NtQueryInformationProcess","args":[4294967295,26,...]}   系統呼叫進入（args 取 12 個 dword；比對時只用原生的參數個數）
//   {"layer":"nt-","name":"NtQueryInformationProcess","status":0}                    系統呼叫返回（status 為 NTSTATUS；未返回時為 null）
//   {"layer":"srv","name":"init_first_thread","status":0}                           wineserver 請求完成（status 為伺服端錯誤碼）
//
// 用法：環境變數 TRACE_OUT=路徑 時，m0_run.js 會寫入軌跡（見 m0_run.js 的 TraceSink）。
'use strict';

const fs = require('fs');

class TraceSink {
  constructor(file) {
    this.file = file;
    this.fd = fs.openSync(file, 'w');
    this.n = 0;
  }
  emit(ev) {
    if (this.muted) return;   // 前綴「已啟動」狀態的準備動作（原生由 wineboot 事先完成）不記錄
    this.n++;
    fs.writeSync(this.fd, JSON.stringify(ev) + '\n');
  }
  close() { if (this.fd !== null) { fs.closeSync(this.fd); this.fd = null; } }
}

// 由環境變數建立（沒設就回傳 null，不影響既有行為）
function traceFromEnv() {
  return process.env.TRACE_OUT ? new TraceSink(process.env.TRACE_OUT) : null;
}

module.exports = { TraceSink, traceFromEnv };
