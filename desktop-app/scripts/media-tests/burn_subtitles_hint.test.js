// node scripts/media-tests/burn_subtitles_hint.test.js
// 2026-12-10 真實事故：使用者說「我記得有燒錄字幕的功能」，對話裡的 AI 只查了 video_report／video_transcribe，
// 沒發現 burn_subtitles，回「沒有這個工具」。工具存在，卻沒有自然語言觸發提示。這個測試守住提示的命中與不誤中（原始碼檢查）。
const fs = require('fs'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'renderer', 'src', 'floating-assistant.js'), 'utf8');
let ok = 0, bad = 0; const check = (n, c) => { if (c) ok++; else { bad++; console.log('FAIL ' + n); } };
const m = /id: 'burn_subtitles',\s*re: (\/.*\/i),\s*neg: (\/.*\/i),\s*tools: \[([^\]]*)\],\s*note: '([^\n]*)',\n\}\);/.exec(SRC);
check('有自然語言觸發提示', !!m);
if (m) {
  const re = eval(m[1]), neg = eval(m[2]), hit = (t) => re.test(t) && !neg.test(t);
  for (const t of ['我記得有燒錄字幕的功能', '把字幕燒進影片', '幫我燒字幕', '這支影片要硬字幕', '把這個srt字幕壓進影片裡', '加字幕到影片上', '字幕嵌進mp4', 'burn subtitles into the video', 'hardsub this']) check('提示命中：' + t, hit(t));
  for (const t of ['下載這支影片的字幕', '把字幕翻譯成英文', '字幕轉成文字', '做一份簡報', '幫我寫一段旁白', '把影片轉成逐字稿']) check('提示不誤中：' + t, !hit(t));
  check('提示給的工具含 burn_subtitles', /burn_subtitles/.test(m[3]));
  check('提示文字不含反引號（會截斷字串）', !/`/.test(m[4]));
}
const reg = /registerOptional\('burn_subtitles',/.test(SRC);
check('burn_subtitles 已註冊', reg);
check('media_av 領域有 burn_subtitles', /toolNames: \[[^\]]*'burn_subtitles'/.test(SRC.slice(SRC.indexOf("media_av: {"), SRC.indexOf("media_av: {") + 3000)));
console.log(ok + ' passed, ' + bad + ' failed'); process.exit(bad ? 1 : 0);
