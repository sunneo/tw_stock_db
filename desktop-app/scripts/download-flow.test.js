// 2026-12-29「下載 42 個 mp3 卻一直點瀏覽器」的回歸測試：把原始碼裡的函式抽出來實跑。跑法：node scripts/download-flow.test.js
const assert = require('assert'), fs = require('fs'), path = require('path');
const fa = fs.readFileSync(path.join(__dirname, '../renderer/src/floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const between = (a, b) => { const i = fa.indexOf(a); const j = fa.indexOf(b, i); assert.ok(i >= 0 && j > i, '找不到 ' + a); return fa.slice(i, j); };

// 追加名額：唯讀不算、自動追加不吃掉主動申請、通用子代理直接叫 run_command 拿得到、其他高風險拿不到
const grantSrc = between('        function highRiskName(n)', '        function self_tools()');
const make = (start) => new Function('allowed', 'tools', `let autoGrantCount = 0; const toolEscalationCount = 0, SUBAGENT_MAX_TOOL_ESCALATIONS = 3, canRequestMore = true, options = {}, onProgress = null, onTrace = null, allowedToolNames = allowed; function self_tools() { return tools; }
${grantSrc}
return { grant: autoGrantTool, names: allowedToolNames };`)(start.slice(), Object.fromEntries(['fetch_web_page', 'big_content', 'fs_mkdir', 'a', 'b', 'c', 'd', 'run_command', 'python_execute'].map((n) => [n, {}])));
const g = make(['request_additional_tools', 'download_urls']);
for (const n of ['fetch_web_page', 'big_content', 'fs_mkdir', 'a', 'b']) assert.ok(g.grant(n), n);
assert.ok(!g.grant('c'), '非唯讀的自動追加仍有上限');
assert.ok(!g.grant('python_execute'));
assert.ok(make(['request_additional_tools', 'download_urls']).grant('run_command'));
assert.ok(!make(['request_additional_tools']).grant('run_command'), '其他領域不直接給');

// 下載任務提示帶出 download_urls
const hintsSrc = between('const FA_TASK_TOOL_HINTS = [', '\n];') + '\n];';
const hint = new Function(hintsSrc + 'return FA_TASK_TOOL_HINTS[0];')();
assert.strictEqual(hint.id, 'download_urls');
assert.ok(hint.re.test('Story-中文版，英文版下載 下載到"D:\\\\Downloads\\\\videos"') && !hint.neg.test('下載到 D:\\Downloads\\videos'));

// 舊版擴充功能：講明版本太舊、記下來
const shape = new Function('return {' + between('    _bcShapeResult(cmd, r) {', "            const out = { ok: false, error: r.error || '失敗' };") + ' return null; } } };')();
const self = {}; const r = shape._bcShapeResult.call(self, 'click', { ok: false, error: '未知的指令：click' });
assert.ok(r.unsupported && /版本太舊/.test(r.error) && self._bcUnsupported.get('browser_click') > Date.now());

// 被退回的「沒有工具」回覆不再顯示，前一輪的不動
const retract = new Function('return {' + between('    _retractNoToolReply() {', '    // 模型說「我沒有某某工具」') + '}')();
const msgs = [{ role: 'assistant' }, { role: 'user' }, { role: 'assistant' }];
retract._retractNoToolReply.call({ messages: msgs }); assert.ok(msgs[2]._retracted && !msgs[0]._retracted);
console.log('download-flow: all passed');
