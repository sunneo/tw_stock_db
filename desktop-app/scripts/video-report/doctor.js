// doctor.js — 「影片報告」環境檢查（node --doctor）：逐項列 有／沒有／版本；缺的只列出安裝指令，不執行安裝。
'use strict';
const fs = require('fs');
const { spawnSync } = require('child_process');

const FONT_CANDIDATES = [
  { name: '微軟正黑體', files: ['C:/Windows/Fonts/msjh.ttc', 'C:/Windows/Fonts/msjhbd.ttc'] },
  { name: 'PingFang TC', files: ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/Supplemental/PingFang TC.ttf'] },
  { name: 'Noto Sans CJK TC', files: ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc'] }
];

function probe(cmd, args) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    if (r.error) return { ok: false, out: String(r.error.code || r.error.message) };
    return { ok: r.status === 0, out: String(r.stdout || r.stderr || '').trim() };
  } catch (e) { return { ok: false, out: String((e && e.message) || e) }; }
}

// 回傳 [{item, status: '有'|'沒有'|'部分', detail, install?}]
function checkAll(opts) {
  const o = opts || {};
  const python = o.python || 'python', soffice = o.soffice || 'soffice';
  const rows = [];
  rows.push({ item: 'node', status: '有', detail: process.version });

  const py = probe(python, ['--version']);
  rows.push({ item: 'python（' + python + '）', status: py.ok ? '有' : '沒有', detail: py.ok ? py.out : py.out, install: py.ok ? null : '安裝 Python 3.10 以上（https://www.python.org/downloads/），然後把 python 指令加進 PATH，或用 --python 指定路徑' });

  const pkgs = ['faster_whisper', 'pptx', 'docx', 'ctranslate2'];
  const pyPkgs = py.ok ? probe(python, ['-X', 'utf8', '-c', 'import importlib.metadata as m; import sys\nfor p in ' + JSON.stringify(['faster-whisper', 'python-pptx', 'python-docx', 'ctranslate2']) + ':\n    try:\n        print(p, m.version(p))\n    except Exception:\n        print(p, "MISSING")']) : { ok: false, out: '' };
  const lines = pyPkgs.out.split(/\r?\n/).filter(Boolean);
  const pkgInfo = {};
  lines.forEach((l) => { const [n, v] = l.split(' '); pkgInfo[n] = v; });
  [['faster-whisper', '逐字稿（faster-whisper）'], ['python-pptx', 'pptx（python-pptx）'], ['python-docx', 'docx（python-docx）']].forEach(([n, label]) => {
    const v = pkgInfo[n];
    const ok = v && v !== 'MISSING';
    rows.push({ item: label, status: ok ? '有' : '沒有', detail: ok ? v : '未安裝', install: ok ? null : 'pip install -r scripts/video-report/requirements.txt' });
  });

  // CUDA（ctranslate2）
  const cu = py.ok ? probe(python, ['-X', 'utf8', '-c', 'import ctranslate2; print(ctranslate2.__version__, ctranslate2.get_cuda_device_count())']) : { ok: false, out: '' };
  if (cu.ok) {
    const [ver, cnt] = cu.out.split(/\s+/);
    const n = parseInt(cnt, 10) || 0;
    rows.push({ item: 'CUDA（GPU）', status: n > 0 ? '有' : '沒有', detail: 'ctranslate2 ' + ver + '，CUDA 裝置 ' + n + ' 個' + (n > 0 ? '' : '（會自動用 cpu）'), install: n > 0 ? null : '沒有 NVIDIA GPU 或驅動不可用時用 cpu 即可；要用 GPU 請安裝 NVIDIA 驅動與 CUDA 版本的 ctranslate2 相依套件' });
  } else {
    rows.push({ item: 'CUDA（GPU）', status: '沒有', detail: '無法檢查（python 或 ctranslate2 不可用）', install: null });
  }

  ['ffmpeg', 'ffprobe'].forEach((c) => {
    const r = probe(c, ['-version']);
    rows.push({ item: c, status: r.ok ? '有' : '沒有', detail: r.ok ? r.out.split(/\r?\n/)[0] : '找不到', install: r.ok ? null : 'Windows：winget install Gyan.FFmpeg（或 choco install ffmpeg）；macOS：brew install ffmpeg；Linux：apt install ffmpeg' });
  });

  // Windows 版的 soffice.exe --version 不會把版本寫到 stdout（GUI 子系統），所以絕對路徑就以「檔案存在」為準
  const so = probe(soffice, ['--version']);
  const soAbsOk = /^([a-zA-Z]:[\\\/]|\/)/.test(soffice) && fs.existsSync(soffice);
  const soOk = so.ok || soAbsOk;
  const soDetail = so.out && so.ok ? so.out.split(/\r?\n/)[0] : (soAbsOk ? '找到檔案：' + soffice + '（版本資訊不可讀）' : '找不到（用 --soffice 指定路徑，例如 C:/Program Files/LibreOffice/program/soffice.exe）');
  rows.push({ item: 'LibreOffice（soffice）', status: soOk ? '有' : '沒有', detail: soDetail, install: soOk ? null : 'Windows：winget install TheDocumentFoundation.LibreOffice；macOS：brew install --cask libreoffice；Linux：apt install libreoffice' });

  // 字體：列出第一個找得到的；都沒有就提醒
  let font = null;
  for (const c of FONT_CANDIDATES) { if (c.files.some((f) => fs.existsSync(f))) { font = c.name; break; } }
  rows.push({ item: '中文字體（微軟正黑體，退路 PingFang TC／Noto Sans CJK TC）', status: font ? '有' : '沒有', detail: font ? '使用「' + font + '」' : '找不到中文字型檔，投影片中文可能顯示異常', install: font ? null : '安裝「微軟正黑體」或 Noto Sans CJK TC（Linux：apt install fonts-noto-cjk）' });

  return rows;
}

function formatReport(rows) {
  const out = ['影片報告環境檢查'];
  rows.forEach((r) => {
    out.push((r.status === '有' ? '  ✔ ' : '  ✘ ') + r.item + '：' + r.status + '（' + r.detail + '）');
  });
  const miss = rows.filter((r) => r.install);
  if (miss.length) {
    out.push('');
    out.push('缺的項目與安裝指令（只列出，沒有自動執行）：');
    miss.forEach((r) => out.push('  - ' + r.item + '：' + r.install));
  } else {
    out.push('');
    out.push('全部可用。');
  }
  return out.join('\n');
}

module.exports = { checkAll: checkAll, formatReport: formatReport, FONT_CANDIDATES: FONT_CANDIDATES };
