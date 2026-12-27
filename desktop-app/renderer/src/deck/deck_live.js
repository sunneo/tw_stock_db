/* /media-presentation-live:直播講解(新聞播報員)核心+畫面。設計見 DESIGN.media-presentation-live.md。
 * 純函式部分(node 可測):parseRequest / createSession / planNext / insertFact / pasteMaterial / avatarSvg。
 * 畫面部分 mount(container,opt):SVG avatar(表情+嘴型)、三種 layout、TTS 嘴型同步、highlight/投影筆標註層、
 * 即時查證插入與動態素材貼上;opt.generate(state)->Promise<slide> 可接模型/搜尋,沒接時用本機樣板臨陣磨槍。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaDeckLive = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var LAYOUTS = ['desk', 'stage', 'screen']; // 主播桌+子母畫面 / 氣象伸展台 / 主播與虛擬螢幕互動
  var EXPRESSIONS = ['neutral', 'smile', 'serious', 'surprise', 'think', 'thinking', 'rate-limited', 'error'];
  // 角色樣板:anchor 一般主播 / handsome 帥哥 / teacher 死板眼鏡老師(禿頭)
  var CHARACTERS = ['anchor', 'muse', 'fresh', 'trinity', 'teacher', 'hotblood', 'english', 'kororo', 'handsome'];
  var CHARACTER_LABELS = { anchor:'一般主播', muse:'Muse小精靈', fresh:'清新主播', trinity:'Trinity', teacher:'碇源堂老師', hotblood:'熱血少年', english:'英語老師·女武神', kororo:'Kororo聲音', handsome:'帥哥' };
  // 等待動作樣板:hourglass 沙漏尷尬等待 / clock-countdown 丟倒數小時鐘+背景雜訊 / gendo-pose EVA 碇源堂雙手頂著看你
  // phase: 開始等待 -> (逾時) flip/slap 再拍一下按鈕 -> hide 收回桌下/結束等待
  // 事件/動作樣板與角色解耦:任何角色可套任何等待動作。rate limit 當下只能純程式,
  // 以亂數替換動作,不依賴模型。start=開始等待 phase,timeout=逾時尷尬 phase,結束一律 hide 收回。
  var WAIT_TEMPLATES = [
    { id: 'hourglass', start: 'hourglass', timeout: 'flip' },
    { id: 'clock-countdown', start: 'clock', timeout: 'clock-slap' },
    { id: 'gendo-pose', start: 'gendo', timeout: 'gendo-slap' }];
  function pickWaitTemplate(rand, lastId) {
    var pool = WAIT_TEMPLATES.filter(function (t) { return t.id !== lastId; });
    if (!pool.length) pool = WAIT_TEMPLATES;
    var r = typeof rand === 'function' ? rand() : Math.random();
    return pool[Math.min(pool.length - 1, Math.floor(Math.abs(r) * pool.length))];
  }
  function clean(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function parseRequest(text) {
    var t = clean(text).replace(/^\/media-presentation-live\s*/, '');
    var kind = /氣象|天氣|weather/i.test(t) ? 'weather' : /財經|股票|股市|finance/i.test(t) ? 'finance'
      : /週報|周報|weekly|測試狀況|組員/i.test(t) ? 'weekly' : /聖誕|christmas|new year|新年/i.test(t) ? 'festival' : 'talk';
    var character = /muse|小精靈/i.test(t) ? 'muse' : /trinity|駭客任務|matrix/i.test(t) ? 'trinity'
      : /kororo/i.test(t) ? 'kororo' : /英語老師|英文老師|english teacher|女武神|valkyrie/i.test(t) ? 'english'
      : /熱血|少年|shonen/i.test(t) ? 'hotblood' : /清新|女主播|播報員/i.test(t) ? 'fresh'
      : /老師|眼鏡|禿頭|碇源堂|gendo/i.test(t) ? 'teacher' : /帥哥|handsome/i.test(t) ? 'handsome' : 'anchor';
    return { topic: t || '今日主題', kind: kind, avatar: !/不要\s*avatar|無主播|不要主播/i.test(t), character: character,
      waitTemplate: /沙漏/.test(t) ? 'hourglass' : /倒數|小時鐘/.test(t) ? 'clock-countdown' : /碇源堂|gendo/i.test(t) ? 'gendo-pose' : null, // null=每次等待亂數選樣板
      layout: kind === 'weather' ? 'stage' : kind === 'weekly' ? 'screen' : 'desk' };
  }
  function createSession(req) {
    return { req: req, slides: [], facts: [], pasted: [], annotations: [], phase: 'live', // live -> closing -> done
      startedAt: Date.now(), prevTitle: '' };
  }
  // 即時查證插入:查到的事實(附來源)進 facts,下一張自動引用並標出處;週報場景的「當下調查最新消息」
  function insertFact(session, fact) {
    if (!fact || !clean(fact.text)) return null;
    var f = { text: clean(fact.text).slice(0, 300), source: clean(fact.source || ''), at: Date.now(), used: false };
    session.facts.push(f); return f;
  }
  // 動態素材貼上:文字/連結/圖片 url 貼進來,下一張貼上分享
  function pasteMaterial(session, mat) {
    if (!mat || !clean(mat.text || mat.url)) return null;
    var m = { text: clean(mat.text || '').slice(0, 500), url: clean(mat.url || ''), image: clean(mat.image || ''), used: false };
    session.pasted.push(m); return m;
  }
  var OPENERS = { weather: '各位觀眾好,先看今天的天氣重點。', finance: '歡迎收看財經快報,先看盤面重點。',
    weekly: '這週的進度不照稿念,我們邊看邊查、邊標重點。', festival: '節日快樂!今天用直播的方式一起聊聊。', talk: '歡迎來到直播講解,我們一張一張往下講。' };
  function planNext(session) {
    var n = session.slides.length, req = session.req;
    var fact = session.facts.filter(function (f) { return !f.used; })[0];
    var mat = session.pasted.filter(function (m) { return !m.used; })[0];
    var slide;
    if (session.phase === 'closing') {
      slide = { title: '結尾', bullets: ['重點回顧:' + (session.prevTitle || req.topic), '謝謝收看,下次直播見'],
        narration: '時間差不多了,我們做個結尾。剛才談的重點都留在畫面上,謝謝大家收看。', expression: 'smile' };
      session.phase = 'done';
    } else if (fact) {
      fact.used = true;
      slide = { title: '即時查證', bullets: [fact.text, fact.source ? '來源:' + fact.source : '來源:即時查詢'],
        narration: '等一下,這裡我剛查到最新消息:' + fact.text + '。這跟剛才講的' + (session.prevTitle || req.topic) + '直接相關,先標起來。',
        expression: 'surprise', fact: fact };
    } else if (mat) {
      mat.used = true;
      slide = { title: '剛貼上的素材', bullets: [mat.text || mat.url], narration: '這是剛剛貼上來的素材,我們直接看:' + (mat.text || mat.url),
        expression: 'think', material: mat };
    } else if (n === 0) {
      slide = { title: req.topic.slice(0, 40), bullets: ['直播開始', '邊講邊查、邊生成下一張'],
        narration: (OPENERS[req.kind] || OPENERS.talk) + '今天的主題是:' + req.topic + '。', expression: 'smile' };
    } else {
      var angles = ['先看背景', '再看關鍵數字', '換個角度想', '跟上一張的關聯', '實例說明', '風險與下一步'];
      var a = angles[(n - 1) % angles.length];
      slide = { title: a, bullets: [req.topic.slice(0, 30) + ' — ' + a, '上一張「' + session.prevTitle + '」的延伸'],
        narration: '接著' + a + '。承接上一張的「' + session.prevTitle + '」,這一張把重點講清楚,下一張我正在準備更好的表達方式。',
        expression: n % 3 === 0 ? 'serious' : 'neutral' };
    }
    slide.layout = req.layout; slide.index = n;
    slide.visual = visualSvg(slide, req);
    session.slides.push(slide); session.prevTitle = slide.title;
    return slide;
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function visualSvg(slide, req) {
    var hue = { weather: 200, finance: 150, weekly: 260, festival: 350, talk: 220 }[req.kind] || 220;
    return '<svg viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg"><rect width="640" height="360" fill="hsl(' + hue + ',60%,18%)"/>'
      + '<circle cx="520" cy="80" r="46" fill="hsl(' + hue + ',80%,65%)" opacity="0.8"/>'
      + '<text x="36" y="90" font-size="34" fill="#fff" font-family="sans-serif">' + esc(slide.title) + '</text>'
      + slide.bullets.map(function (b, i) { return '<text x="36" y="' + (150 + i * 44) + '" font-size="21" fill="#e8eefc" font-family="sans-serif">• ' + esc(String(b).slice(0, 34)) + '</text>'; }).join('')
      + '</svg>';
  }
  // 沙漏等待動作:掏出來等漏完(hourglass,沙 animate 下落) -> 漏完還沒好尷尬倒過來(flip,旋轉) -> 好了趕緊收回桌下(hide,往下縮)
  function hourglassSvg(phase) {
    var anim = phase === 'flip' ? '<animateTransform attributeName="transform" type="rotate" from="0 196 210" to="180 196 210" dur="0.6s" fill="freeze"/>'
      : phase === 'hide' ? '<animateTransform attributeName="transform" type="translate" from="0 0" to="0 90" dur="0.25s" fill="freeze"/>'
      : '<animateTransform attributeName="transform" type="translate" from="0 90" to="0 0" dur="0.35s" fill="freeze"/>';
    var sand = phase === 'hourglass'
      ? '<path d="M184 196 L208 196 L196 210 Z" fill="#e8b93e"><animate attributeName="opacity" values="1;0.15" dur="8s" fill="freeze"/></path>'
        + '<line x1="196" y1="210" x2="196" y2="226" stroke="#e8b93e" stroke-width="2.5"/>'
        + '<path d="M186 232 L206 232 L196 218 Z" fill="#e8b93e"><animate attributeName="opacity" values="0.15;1" dur="8s" fill="freeze"/></path>'
      : '<path d="M184 196 L208 196 L196 210 Z" fill="#e8b93e"/><path d="M186 232 L206 232 L196 218 Z" fill="#e8b93e" opacity="0.4"/>';
    return '<g>' + anim + '<rect x="178" y="188" width="36" height="6" rx="3" fill="#8a5a2b"/><rect x="178" y="234" width="36" height="6" rx="3" fill="#8a5a2b"/>'
      + '<path d="M182 194 L210 194 L198 214 L210 234 L182 234 L194 214 Z" fill="#cfe8ff" opacity="0.75" stroke="#7aa7c7"/>' + sand + '</g>';
  }

  // 倒數小時鐘:丟出來倒數(指針 animate 旋轉),背景雜訊冒出時鐘;逾時 slap=再拍一下按鈕重啟倒數
  function clockSvg(phase) {
    var slap = phase === 'clock-slap';
    var noise = '';
    for (var i = 0; i < 26; i++) { // 背景雜訊點
      noise += '<rect x="' + ((i * 37) % 240) + '" y="' + ((i * 53) % 280) + '" width="7" height="3" fill="#fff" opacity="' + (0.12 + (i % 4) * 0.1) + '"><animate attributeName="opacity" values="0.05;0.5;0.05" dur="' + (0.4 + (i % 5) * 0.17) + 's" repeatCount="indefinite"/></rect>';
    }
    return noise + '<g><animateTransform attributeName="transform" type="translate" from="0 90" to="0 0" dur="0.3s" fill="freeze"/>'
      + '<circle cx="196" cy="214" r="27" fill="#fff" stroke="#345" stroke-width="5"/>'
      + '<g stroke="#c0392b" stroke-width="4" stroke-linecap="round"><line x1="196" y1="214" x2="196" y2="196">'
      + '<animateTransform attributeName="transform" type="rotate" from="0 196 214" to="360 196 214" dur="8s" fill="freeze"/></line></g>'
      + '<circle cx="196" cy="214" r="4" fill="#345"/>'
      + '<rect x="186" y="178" width="20" height="9" rx="4" fill="' + (slap ? '#e74c3c' : '#789') + '"/>' // 頂部按鈕
      + (slap ? '<path d="M168 168 q28 -20 56 0" stroke="#f2c9a0" stroke-width="11" fill="none" stroke-linecap="round"><animate attributeName="opacity" values="0;1;1;0" dur="0.7s" fill="freeze"/></path>' // 手拍下來
        + '<text x="150" y="262" font-size="15" fill="#ffd54f" font-family="sans-serif">再等一下…</text>' : '')
      + '</g>';
  }
  // EVA 碇源堂姿勢:雙手交握頂在臉前、眼鏡發光遮眼、眉毛抽動;逾時 slap=拍按鈕+雜訊時鐘冒出
  function gendoSvg(phase) {
    var slap = phase === 'gendo-slap';
    // 碇源堂:手臂從兩側桌面上來,白手套十指交握在嘴前(不貼下巴),深色西裝紅滾邊
    return (slap ? clockSvg('clock-slap') : '')
      + '<g><path d="M28 300 L44 238 Q60 222 92 232 L104 252 L118 300Z" fill="#141c26"/>' // 左臂/肩
      + '<path d="M217 300 L201 238 Q185 222 153 232 L141 252 L127 300Z" fill="#1a2432"/>' // 右臂/肩
      + '<path d="M44 238 Q60 222 92 232" stroke="#8e2f32" stroke-width="4" fill="none"/><path d="M201 238 Q185 222 153 232" stroke="#8e2f32" stroke-width="4" fill="none"/>'
      + '<ellipse cx="103" cy="240" rx="30" ry="17" fill="#f4f6f8" stroke="#9aa7b4" stroke-width="2.5" transform="rotate(-18 103 240)"/>' // 左白手套
      + '<ellipse cx="142" cy="240" rx="30" ry="17" fill="#e8edf2" stroke="#9aa7b4" stroke-width="2.5" transform="rotate(18 142 240)"/>' // 右白手套交疊
      + '<path d="M92 228 q4 14 1 27 M107 226 q4 16 1 30 M122 226 q4 16 1 30 M137 228 q4 14 1 27 M152 232 q3 11 0 21" stroke="#9aa7b4" stroke-width="3" fill="none" stroke-linecap="round"/></g>'; // 交握手指
  }
  // SVG avatar:一張向量圖組多種表情;mouth 0..1 控制嘴型(TTS 同步),blink 眨眼
  function avatarSvg(expression, mouth, blink, waitPhase, character) {
    // 鳥山明混森氣樓方向(原創):成熟比例(窄臉/下顎線/長頸/寬肩)、俐落粗線條+尖髮束、
    // 森氣樓式寫實骨架(眼窩/鼻樑/顴骨陰影/油畫漸層),不用 Q 版圓臉。
    var awkward = expression === 'rate-limited' || expression === 'error';
    var teacher = character === 'teacher', handsome = character === 'handsome';
    var museC = character === 'muse', fresh = character === 'fresh', trinity = character === 'trinity',
      hotblood = character === 'hotblood', english = character === 'english', kororo = character === 'kororo';
    var gendo = waitPhase === 'gendo' || waitPhase === 'gendo-slap';
    var glow = teacher && (awkward || expression === 'thinking' || gendo);
    var mh = 2.5 + Math.max(0, Math.min(1, mouth || 0)) * 20;
    var skin = english || fresh || kororo ? '#f6d3ae' : '#eec39a', skinSh = '#d69a68';
    var hairCol = museC ? '#6d4bd8' : fresh ? '#4a2e1f' : trinity ? '#0d0d10' : hotblood ? '#2b1a12'
      : english ? '#f2c94c' : kororo ? '#e87aa1' : teacher ? '#3a332c' : handsome ? '#191922' : '#26221f';
    var hairHi = english ? '#ffe08a' : museC ? '#9d86ff' : hotblood ? '#7a3b1e' : '#5a5148';
    // 尖髮束(鳥山明式):多束三角髮尖+高光束;長髮角色改波浪/直長
    var hair = english // 女武神:大波浪金髮(蓬鬆大捲垂到胸前)+ 翅膀頭飾(兩側羽翼+金環)
      ? ''
        + '<path d="M46 252 Q24 206 42 168 Q20 132 40 100 Q28 58 62 38 Q84 12 122 14 Q160 12 182 38 Q216 58 204 100 Q224 132 202 168 Q220 206 198 252 Q184 216 190 178 Q176 214 176 160 Q186 66 122 52 Q58 66 68 160 Q68 214 54 178 Q60 216 46 252Z" fill="' + hairCol + '" stroke="#8a6414" stroke-width="3.5"/>'
        + '<path d="M76 52 Q58 110 68 196 M168 52 Q186 110 176 196" stroke="' + hairHi + '" stroke-width="7" fill="none" stroke-linecap="round" opacity="0.85"/>'
        + '<g class="valkyrie-wings" fill="#f7f3e8" stroke="#b8860b" stroke-width="3" stroke-linejoin="round">'
        + '<path d="M66 92 Q26 84 4 34 Q34 44 58 66 Q28 58 8 24 Q44 34 64 60 Q40 46 22 12 Q56 30 70 62 Q58 84 66 92Z"/>'
        + '<path d="M178 92 Q218 84 240 34 Q210 44 186 66 Q216 58 236 24 Q200 34 180 60 Q204 46 222 12 Q188 30 174 62 Q186 84 178 92Z"/></g>'
        + '<path d="M62 74 Q122 44 182 74 L182 88 Q122 60 62 88Z" fill="#d4a017" stroke="#8a6414" stroke-width="3"/><circle cx="122" cy="66" r="9" fill="#c0392b" stroke="#8a6414" stroke-width="3"/>'
      : fresh || kororo
      ? '<path d="M54 226 Q42 60 122 34 Q202 60 190 226 L164 226 Q176 96 122 62 Q68 96 80 226Z" fill="' + hairCol + '" stroke="#222" stroke-width="3"/>'
        + '<path d="M86 58 Q72 130 80 210" stroke="' + hairHi + '" stroke-width="5" fill="none" opacity="0.7"/>'
      : teacher
      ? '<path d="M64 108 Q58 44 104 34 L96 52 Q72 60 70 108Z M180 108 Q186 44 140 34 L148 52 Q172 60 174 108Z" fill="' + hairCol + '"/>' // 兩側髮,頭頂高額
      : '<path d="M58 104 L52 58 L76 76 L74 34 L100 58 L110 18 L128 52 L148 16 L156 54 L184 30 L180 70 L198 52 L190 104 Q186 62 150 56 L158 74 L128 58 L96 72 L104 54 Q66 62 58 104Z" fill="' + hairCol + '" stroke="#14100d" stroke-width="3" stroke-linejoin="round"/>'
        + '<path d="M92 52 L104 30 M140 50 L152 28" stroke="' + hairHi + '" stroke-width="5" stroke-linecap="round"/>'
        + (museC ? '<path d="M122 20 q6 -16 20 -18" stroke="#2aa198" stroke-width="5" fill="none"/><text x="140" y="18" font-size="22" fill="#ffd54f">★</text>' : '');
    var suit = museC ? '#1f7a72' : fresh ? '#e8dfe8' : trinity ? '#101014' : hotblood ? '#274b8f'
       : english ? '#7d8fa6' : kororo ? '#f3d7e0' : teacher ? '#161e28' : handsome ? '#14213d' : '#24365e';
    // 眼:杏仁眼型+虹膜+上眼瞼粗線(森氣樓銳利眼神);awkward 眼神飄移
    function eye(cx) {
      if (blink) return '<path d="M' + (cx - 17) + ' 112 Q' + cx + ' 118 ' + (cx + 17) + ' 112" stroke="#1c1712" stroke-width="4" fill="none" stroke-linecap="round"/>';
      var dx = awkward ? 8 : 0;
      return '<path d="M' + (cx - 18) + ' 112 Q' + cx + ' 100 ' + (cx + 18) + ' 112 Q' + cx + ' 120 ' + (cx - 18) + ' 112Z" fill="#fff"/>'
        + '<circle cx="' + (cx + dx) + '" cy="111" r="6.5" fill="#2b1d12"/><circle cx="' + (cx + dx + 2) + '" cy="108" r="2" fill="#fff"/>'
        + '<path d="M' + (cx - 19) + ' 111 Q' + cx + ' 98 ' + (cx + 19) + ' 111" stroke="#1c1712" stroke-width="5" fill="none" stroke-linecap="round"/>';
    }
    var browY = expression === 'serious' ? 8 : awkward || expression === 'surprise' ? -8 : 0;
    var browSvg = hotblood // 熱血班長:粗長火焰眉,眉尾上挑如火舌
      ? '<path d="M52 102 Q76 78 116 88 L102 72 Q68 68 54 86 Q48 94 52 102Z" fill="#bf360c"/><path d="M192 102 Q168 78 128 88 L142 72 Q176 68 190 86 Q196 94 192 102Z" fill="#bf360c"/>'
      : '<path d="M68 ' + (92 + browY) + ' L108 ' + (86 + browY + (expression === 'serious' ? 8 : 0)) + ' M176 ' + (92 + browY) + ' L136 ' + (86 + browY + (expression === 'serious' ? 8 : 0)) + '" stroke="#241a12" stroke-width="6" stroke-linecap="round"/>';
    var browTwitch = teacher && (awkward || gendo) ? '<animateTransform attributeName="transform" type="translate" values="0 0;0 -3;0 0;0 -2;0 0" dur="0.55s" repeatCount="indefinite"/>' : '';
    var glasses = teacher // 碇源堂橙色眼鏡
      ? '<g fill="' + (glow ? '#ffb347' : '#e07b24') + '" fill-opacity="' + (glow ? '0.95' : '0.55') + '" stroke="#2a1c10" stroke-width="4">'
        + '<path d="M62 98 L114 98 L110 128 Q86 136 66 126Z"/><path d="M182 98 L130 98 L134 128 Q158 136 178 126Z"/><line x1="114" y1="104" x2="130" y2="104"/></g>'
        + (glow ? '<path d="M66 124 L110 102 M134 124 L178 102" stroke="#fff" stroke-width="5" opacity="0.9"><animate attributeName="opacity" values="0.3;1;0.3" dur="1.2s" repeatCount="indefinite"/></path>' : '')
      : '';
    // 鎧甲(女武神):銀胸甲+金邊+紅寶石、肩甲;其餘角色穿西裝。手臂:手肘 y=253 頂在桌面(desk layout 桌高對齊此 y,見 mount CSS)
    var armor = english
      ? '<g class="valkyrie-armor"><path d="M52 300 Q56 238 92 222 L122 244 L152 222 Q188 238 192 300Z" fill="#c7d2de" stroke="#4a5a6a" stroke-width="3.5"/>'
        + '<path d="M92 222 L122 244 L152 222 L144 214 L122 230 L100 214Z" fill="#d4a017" stroke="#8a6414" stroke-width="2.5"/>'
        + '<path d="M66 262 Q94 248 122 262 Q150 248 178 262 M72 284 Q98 272 122 284 Q146 272 172 284" stroke="#7d8fa6" stroke-width="4" fill="none"/>'
        + '<circle cx="122" cy="252" r="8" fill="#c0392b" stroke="#d4a017" stroke-width="3"/>'
        + '<path d="M20 240 Q24 212 58 210 Q82 214 80 234 Q50 246 20 240Z" fill="#aebfd0" stroke="#4a5a6a" stroke-width="3.5"/><path d="M26 228 Q50 218 74 228" stroke="#d4a017" stroke-width="4" fill="none"/>'
        + '<path d="M224 240 Q220 212 186 210 Q162 214 164 234 Q194 246 224 240Z" fill="#aebfd0" stroke="#4a5a6a" stroke-width="3.5"/><path d="M218 228 Q194 218 170 228" stroke="#d4a017" stroke-width="4" fill="none"/></g>'
      : '';
    var sleeve = english ? '#6b7f96' : suit;
    var arms = '<g class="desk-elbows" data-elbow-y="253" fill="none" stroke-linecap="round" stroke-linejoin="round">'
      + '<path d="M50 234 L36 253 L100 247" stroke="' + sleeve + '" stroke-width="25"/>'
      + '<path d="M194 234 L208 253 L144 247" stroke="' + sleeve + '" stroke-width="25"/>'
      + (english ? '<path d="M94 247 L102 247 M150 247 L142 247" stroke="#d4a017" stroke-width="26"/>' : '')
      + '</g><ellipse cx="108" cy="246" rx="17" ry="11" fill="' + skin + '" stroke="#3a2a1c" stroke-width="2.5" transform="rotate(-12 108 246)"/>'
      + '<ellipse cx="136" cy="246" rx="17" ry="11" fill="' + skin + '" stroke="#3a2a1c" stroke-width="2.5" transform="rotate(12 136 246)"/>';
    return '<svg viewBox="0 0 245 300" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="主播">'
      + '<defs><linearGradient id="sk" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + skin + '"/><stop offset="1" stop-color="' + skinSh + '"/></linearGradient></defs>'
      + '<path d="M18 300 Q26 232 78 218 L106 210 L122 236 L138 210 L166 218 Q218 232 227 300Z" fill="' + suit + '" stroke="#14100d" stroke-width="3.5"/>' // 寬肩西裝
      + '<path d="M106 210 L122 252 L138 210 L130 206 L122 222 L114 206Z" fill="#f4f1ea"/><path d="M118 222 h8 l-1.5 40 h-5Z" fill="#a52a2a"/>'
      + '<path d="M104 178 h36 v34 q-18 12 -36 0Z" fill="' + skinSh + '"/>' // 長頸
      + '<path d="M122 40 Q172 44 178 96 Q180 140 158 172 Q140 196 122 198 Q104 196 86 172 Q64 140 66 96 Q72 44 122 40Z" fill="url(#sk)" stroke="#3a2a1c" stroke-width="3.5"/>' // 窄臉+下顎線
      + '<path d="M66 96 Q70 150 92 180 Q72 140 74 96Z M178 96 Q174 150 152 180 Q172 140 170 96Z" fill="' + skinSh + '" opacity="0.45"/>' // 顴骨/臉側陰影
      + '<path d="M64 108 q-10 4 -6 18 q3 12 14 12 M180 108 q10 4 6 18 q-3 12 -14 12" fill="' + skin + '" stroke="#3a2a1c" stroke-width="3"/>' // 耳
      + hair + armor + arms
      + '<g>' + browTwitch + browSvg + '</g>'
      + eye(88) + eye(156)
      + '<path d="M124 116 L116 144 Q122 150 130 146" stroke="#b57a4a" stroke-width="4" fill="none" stroke-linecap="round"/>' // 鼻樑
      + (expression === 'smile' && !mouth
        ? '<path d="M100 168 Q122 184 144 168" stroke="#8e3b2f" stroke-width="5" fill="none" stroke-linecap="round"/>'
        : '<ellipse cx="122" cy="170" rx="14" ry="' + mh.toFixed(1) + '" fill="#6e2a33"/>')
      + glasses
      + ((awkward || (teacher && gendo)) ? '<path d="M188 66 q10 16 0 24 q-10 -8 0 -24" fill="#6ec6ff"/><path d="M56 82 q8 13 0 19 q-8 -6 0 -19" fill="#6ec6ff"/>' : '')
      + (expression === 'thinking' ? '<circle cx="200" cy="48" r="6" fill="#fff" opacity="0.85"/><circle cx="216" cy="32" r="9" fill="#fff" opacity="0.85"/><text x="210" y="40" font-size="16" fill="#345" font-family="sans-serif">…</text>' : '')
      + (waitPhase === 'clock' || waitPhase === 'clock-slap' ? clockSvg(waitPhase)
        : gendo ? gendoSvg(waitPhase)
        : waitPhase ? hourglassSvg(waitPhase) : '')
      + (handsome && expression === 'smile' ? '<text x="198" y="72" font-size="22" fill="#ffd54f">✦</text>' : '')
      + (trinity ? '<g fill="#0a0a0c"><path d="M60 100 L116 100 L112 124 Q86 132 64 122Z"/><path d="M184 100 L128 100 L132 124 Q158 132 180 122Z"/><rect x="112" y="106" width="20" height="6"/></g><text x="192" y="62" font-size="15" fill="#39ff6a" font-family="monospace">101</text>' : '')
      + (hotblood ? '<path d="M60 70 Q122 50 184 70 L184 88 Q122 68 60 88Z" fill="#c62828"/><circle cx="122" cy="70" r="9" fill="#ffd54f" stroke="#8a6414" stroke-width="2"/>' : '')
      + (english ? '<text x="202" y="140" font-size="16" font-weight="bold" fill="#8a6414" font-family="sans-serif">ABC</text>' : '')
      + (kororo ? '<path d="M58 122 Q52 44 122 42 Q192 44 186 122" stroke="#2b2b30" stroke-width="9" fill="none"/><rect x="44" y="108" width="22" height="40" rx="10" fill="#2b2b30"/><rect x="178" y="108" width="22" height="40" rx="10" fill="#2b2b30"/><path d="M189 148 Q189 176 152 174" stroke="#2b2b30" stroke-width="5" fill="none"/><circle cx="148" cy="174" r="6" fill="#2b2b30"/><text x="198" y="68" font-size="20" fill="#ec407a">♪</text>' : '')
      + (fresh ? '<circle cx="62" cy="140" r="5" fill="#fff" stroke="#ccc"/><circle cx="182" cy="140" r="5" fill="#fff" stroke="#ccc"/><text x="194" y="66" font-size="18" fill="#f8bbd0">✿</text>' : '')
      + (museC ? '<text x="30" y="68" font-size="18" fill="#ffd54f">✦</text>' : '')
      + '</svg>';
  }

  // ---- 3D avatar:可載入人型模組(glTF/VRM)或人臉轉貼圖套上去,共用 expression/mouth 介面 ----
  // VRM blendshape preset 對應:表情->preset,mouth 0..1->母音 aa(可依 TTS 音素切 ih/ou/ee/oh)
  var EXPRESSION_BLEND = { neutral:{}, smile:{happy:1}, serious:{angry:0.6}, surprise:{surprised:1},
    think:{}, thinking:{}, 'rate-limited':{sad:0.7}, error:{sad:1} };
  function parseAvatarModel(url) { // 依副檔名判型:.vrm(VRM 人型)/.glb/.gltf
    var u = clean(url); var m = /\.(vrm|glb|gltf)(\?|#|$)/i.exec(u);
    return m ? { url: u, format: m[1].toLowerCase(), humanoid: m[1].toLowerCase() === 'vrm' } : null;
  }
  // 人臉照片 -> 貼圖:裁橢圓臉區、羽化邊緣,回傳 canvas(可當 texture);無 DOM 時回 null
  function faceToTexture(img, size) {
    if (typeof document === 'undefined' || !img) return null;
    size = size || 512; var c = document.createElement('canvas'); c.width = c.height = size;
    var x = c.getContext('2d'); x.fillStyle = '#f2c9a0'; x.fillRect(0, 0, size, size);
    x.save(); x.beginPath(); x.ellipse(size/2, size/2, size*0.36, size*0.46, 0, 0, Math.PI*2); x.clip();
    x.drawImage(img, size*0.14, size*0.04, size*0.72, size*0.92); x.restore(); return c;
  }
  // 把人臉貼圖套到模組臉部材質(名稱含 face/head/skin 者);model 為 three Object3D
  function applyFaceTexture(model, texture) {
    var applied = 0; if (!model || !texture) return 0;
    model.traverse(function (o) { var mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      mats.forEach(function (mt) { if (/face|head|skin/i.test(mt.name || o.name || '')) { mt.map = texture; mt.needsUpdate = true; applied++; } }); });
    return applied;
  }
  // 建立 3D avatar:opt={modelUrl, faceImage, three}(three 可注入;未注入且無全域 THREE 時回 fallback 用 SVG)
  // 回傳 {setExpression,setMouth,setBlink,wait,dispose,ready:Promise,fallback}
  function createAvatar3D(container, opt) {
    opt = opt || {}; var info = parseAvatarModel(opt.modelUrl || '');
    var state = { expression: 'neutral', mouth: 0, blink: false };
    var api = { fallback: true, info: info, state: state,
      setExpression: function (e) { state.expression = e; apply(); },
      setMouth: function (m) { state.mouth = Math.max(0, Math.min(1, m || 0)); apply(); },
      setBlink: function (b) { state.blink = !!b; apply(); },
      wait: function (phase) { state.waitPhase = phase; if (phase) api.setExpression('rate-limited'); },
      dispose: function () { if (api._renderer) api._renderer.dispose && api._renderer.dispose(); },
      ready: Promise.resolve(false) };
    var vrm = null;
    function apply() { // 共用介面:expression/mouth/blink -> VRM blendshape(無 vrm 時只記 state)
      if (!vrm || !vrm.expressionManager) return;
      var blend = EXPRESSION_BLEND[state.expression] || {};
      ['happy','angry','sad','surprised'].forEach(function (k) { vrm.expressionManager.setValue(k, blend[k] || 0); });
      vrm.expressionManager.setValue('aa', state.mouth);
      vrm.expressionManager.setValue('blink', state.blink ? 1 : 0);
    }
    var THREE = opt.three || (typeof window !== 'undefined' && window.THREE);
    if (!info || !THREE || !container) return api; // 無模組/無 three:呼叫端 fallback SVG avatarSvg
    api.ready = (async function () {
      var GLTFLoader = THREE.GLTFLoader || (await import('three/addons/loaders/GLTFLoader.js')).GLTFLoader;
      var loader = new GLTFLoader();
      if (info.format === 'vrm' && THREE.VRMLoaderPlugin) loader.register(function (p) { return new THREE.VRMLoaderPlugin(p); });
      var gltf = await loader.loadAsync(info.url);
      vrm = gltf.userData && gltf.userData.vrm; var model = vrm ? vrm.scene : gltf.scene;
      if (opt.faceImage) { var tex = new THREE.CanvasTexture(faceToTexture(opt.faceImage)); applyFaceTexture(model, tex); }
      var renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true }); api._renderer = renderer;
      renderer.setSize(container.clientWidth || 300, container.clientHeight || 360);
      container.innerHTML = ''; container.appendChild(renderer.domElement);
      var scene = new THREE.Scene(); scene.add(model);
      var camera = new THREE.PerspectiveCamera(30, 0.83, 0.1, 20); camera.position.set(0, 1.45, 1.6); camera.lookAt(0, 1.35, 0);
      scene.add(new THREE.DirectionalLight(0xffffff, 1.2));
      (function loop() { if (api._disposed) return; requestAnimationFrame(loop); apply(); renderer.render(scene, camera); })();
      api.fallback = false; return true;
    })().catch(function () { api.fallback = true; return false; });
    var origDispose = api.dispose; api.dispose = function () { api._disposed = true; origDispose(); };
    return api;
  }
  // ---- 畫面 ----
  function mount(container, opt) {
    opt = opt || {}; var doc = container.ownerDocument;
    var session = createSession(parseRequest(opt.topic || ''));
    var layout = session.req.layout, speaking = false, mouthTimer = null;
    container.innerHTML = '';
    var style = doc.createElement('style');
    style.textContent = '.falive{position:relative;background:#0b1020;color:#fff;font-family:sans-serif;border-radius:12px;overflow:hidden}'
      + '.falive .stage{position:relative;aspect-ratio:16/9}.falive .visual{position:absolute;inset:0}.falive .visual svg{width:100%;height:100%}'
      + '.falive .avatar{position:absolute;transition:all .5s}.falive .avatar svg{width:100%;height:100%}'
      + '.falive[data-layout=desk] .avatar{left:1.5%;bottom:0;width:auto;height:72%;aspect-ratio:245/300}.falive[data-layout=desk] .visual{left:36%}' // avatar 縮高+等比例,手肘(y=253)落在桌緣
      + '.falive[data-layout=stage] .avatar{right:3%;bottom:0;width:20%;height:62%}'
      + '.falive[data-layout=screen] .avatar{left:1%;bottom:0;width:22%;height:58%}.falive[data-layout=screen] .visual{left:24%;right:2%;top:4%;bottom:16%;border:3px solid #6ea8ff;border-radius:10px;overflow:hidden}'
      + '.falive .desk{position:absolute;left:0;bottom:0;width:37%;height:11.3%;background:linear-gradient(#3a5a94,#22365e);border-top:3px solid #7ea6e0;display:none}' // 桌高 11.3%=(300-253)/300*72%,桌緣頂住手肘
      + '.falive[data-layout=desk] .desk{display:block}'
      + '.falive .ticker{position:absolute;left:0;right:0;bottom:0;background:#c0392b;padding:4px 10px;font-size:14px}'
      + '.falive .cap{position:absolute;left:4%;right:4%;bottom:8%;text-align:center;font-size:19px;text-shadow:0 1px 4px #000}'
      + '.falive .hl{position:absolute;inset:0;pointer-events:none}.falive .bar{display:flex;gap:6px;flex-wrap:wrap;padding:8px;background:#141b31}'
      + '.falive button{background:#2b4c8c;color:#fff;border:0;border-radius:6px;padding:6px 10px;cursor:pointer}'
      + '.falive input{flex:1;min-width:140px;border-radius:6px;border:1px solid #445;padding:6px}';
    container.appendChild(style);
    var rootEl = doc.createElement('div'); rootEl.className = 'falive'; rootEl.dataset.layout = layout;
    rootEl.innerHTML = '<div class="stage"><div class="visual"></div><canvas class="hl"></canvas><div class="avatar"></div><div class="desk"></div>'
      + '<div class="cap"></div><div class="ticker">🔴 LIVE</div></div>'
      + '<div class="bar"><button data-a="next">▶ 下一張(即時生成)</button><button data-a="stop">⏹ 停止(進結尾)</button>'
      + '<button data-a="layout">版面:' + layout + '</button><button data-a="avatar">主播開/關</button>'
      + '<button data-a="pen">🖊 投影筆</button><button data-a="clear">清除標註</button>'
      + '<input placeholder="即時查證/貼上素材:輸入查到的消息或貼上文字,按 Enter 插入下一張"></div>';
    container.appendChild(rootEl);
    var visual = rootEl.querySelector('.visual'), avatar = rootEl.querySelector('.avatar'),
      cap = rootEl.querySelector('.cap'), ticker = rootEl.querySelector('.ticker'),
      canvas = rootEl.querySelector('.hl'), input = rootEl.querySelector('input');
    var cur = null, pen = false, drawing = false;
    var waitPhase = null, lastWaitId = null;
    function drawAvatar(mouth, blink) { avatar.innerHTML = session.req.avatar ? avatarSvg(cur ? cur.expression : 'neutral', mouth, blink, waitPhase, session.req.character) : ''; }
    function speak(text) {
      cap.textContent = text;
      if (!window.speechSynthesis) return;
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text); u.lang = 'zh-TW'; speaking = true;
      var t0 = Date.now();
      clearInterval(mouthTimer);
      mouthTimer = setInterval(function () { // 無 boundary 事件時的嘴型:依時間開合;有 boundary 則重置相位
        if (!speaking) { clearInterval(mouthTimer); drawAvatar(0); return; }
        drawAvatar(Math.abs(Math.sin((Date.now() - t0) / 110)) * 0.9, Math.random() < 0.02);
      }, 90);
      u.onboundary = function () { t0 = Date.now(); };
      u.onend = u.onerror = function () { speaking = false; };
      speechSynthesis.speak(u);
    }
    async function next() {
      ticker.textContent = '🔴 LIVE · 正在想下一張…';
      cur = { expression: 'thinking' };
      var tpl = session.req.waitTemplate
        ? WAIT_TEMPLATES.filter(function (t) { return t.id === session.req.waitTemplate; })[0] || pickWaitTemplate()
        : pickWaitTemplate(Math.random, lastWaitId); // 純程式亂數,不綁角色、不靠模型
      lastWaitId = tpl.id; waitPhase = tpl.start;
      drawAvatar(0); // 尷尬等待開始:沙漏/丟倒數時鐘/碇源堂姿勢
      var slide = null;
      if (opt.generate) {
        var slow = setTimeout(function () { cur = { expression: 'rate-limited' };
          waitPhase = tpl.timeout; drawAvatar(0); // 時間到還沒好:拍按鈕/倒沙漏
          ticker.textContent = '🔴 LIVE · 線上 AI 忙碌中(rate limit),主播先等一下…'; }, 8000);
        try { slide = await opt.generate(session); } catch (e) {
          cur = { expression: /rate|429|limit/i.test(String(e && e.message || e)) ? 'rate-limited' : 'error' }; drawAvatar(0);
          cap.textContent = '不好意思,線上 AI 暫時忙碌,我先用手邊資料繼續講。'; slide = null;
        } finally { clearTimeout(slow); }
      }
      if (!slide) slide = planNext(session); else { session.slides.push(slide); session.prevTitle = slide.title; }
      if (waitPhase) { waitPhase = 'hide'; drawAvatar(0); setTimeout(function () { waitPhase = null; drawAvatar(0); }, 260); } // 好了趕緊收回桌下
      cur = slide; visual.innerHTML = slide.visual || visualSvg(slide, session.req);
      ticker.textContent = '🔴 LIVE · 第 ' + (slide.index + 1) + ' 張 · ' + slide.title;
      drawAvatar(0); speak(slide.narration);
      return slide;
    }
    rootEl.querySelector('[data-a=next]').onclick = next;
    rootEl.querySelector('[data-a=stop]').onclick = function () { session.phase = 'closing'; next(); };
    rootEl.querySelector('[data-a=layout]').onclick = function (e) {
      layout = LAYOUTS[(LAYOUTS.indexOf(layout) + 1) % LAYOUTS.length];
      rootEl.dataset.layout = layout; session.req.layout = layout; e.target.textContent = '版面:' + layout;
    };
    rootEl.querySelector('[data-a=avatar]').onclick = function () { session.req.avatar = !session.req.avatar; drawAvatar(0); };
    rootEl.querySelector('[data-a=character]').onclick = function (e) {
      session.req.character = CHARACTERS[(CHARACTERS.indexOf(session.req.character) + 1) % CHARACTERS.length];
      e.target.textContent = '角色:' + (CHARACTER_LABELS[session.req.character] || session.req.character); drawAvatar(0);
    };
    rootEl.querySelector('[data-a=pen]').onclick = function () { pen = !pen; canvas.style.pointerEvents = pen ? 'auto' : 'none'; };
    rootEl.querySelector('[data-a=clear]').onclick = function () { var c = canvas.getContext('2d'); c && c.clearRect(0, 0, canvas.width, canvas.height); session.annotations = []; };
    function pos(e) { var r = canvas.getBoundingClientRect(); canvas.width = r.width; canvas.height = r.height; return [e.clientX - r.left, e.clientY - r.top]; }
    canvas.addEventListener('pointerdown', function (e) { drawing = true; var p = pos(e); session.annotations.push({ points: [p] }); });
    canvas.addEventListener('pointermove', function (e) {
      if (!drawing) return; var p = pos(e), c = canvas.getContext('2d'), pts = session.annotations[session.annotations.length - 1].points;
      pts.push(p); c.strokeStyle = 'rgba(255,220,0,0.85)'; c.lineWidth = 5; c.lineCap = 'round';
      c.beginPath(); c.moveTo(pts[pts.length - 2][0], pts[pts.length - 2][1]); c.lineTo(p[0], p[1]); c.stroke();
    });
    canvas.addEventListener('pointerup', function () { drawing = false; });
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      // 查證插入與貼上素材共用入口:有「來源:」視為查證,否則素材貼上
      if (/來源[:：]/.test(input.value)) { var parts = input.value.split(/來源[:：]/); insertFact(session, { text: parts[0], source: parts[1] }); }
      else pasteMaterial(session, { text: input.value });
      input.value = ''; next();
    });
    container.addEventListener('paste', function (e) {
      var t = e.clipboardData && e.clipboardData.getData('text'); if (t) { pasteMaterial(session, { text: t }); }
    });
    drawAvatar(0);
    return { session: session, next: next, stop: function () { session.phase = 'closing'; return next(); },
      insertFact: function (f) { return insertFact(session, f); }, pasteMaterial: function (m) { return pasteMaterial(session, m); } };
  }
  return { LAYOUTS: LAYOUTS, EXPRESSIONS: EXPRESSIONS, CHARACTERS: CHARACTERS, CHARACTER_LABELS: CHARACTER_LABELS, WAIT_TEMPLATES: WAIT_TEMPLATES, pickWaitTemplate: pickWaitTemplate, parseRequest: parseRequest, createSession: createSession,
    planNext: planNext, insertFact: insertFact, pasteMaterial: pasteMaterial, avatarSvg: avatarSvg, visualSvg: visualSvg, mount: mount,
    EXPRESSION_BLEND: EXPRESSION_BLEND, parseAvatarModel: parseAvatarModel, faceToTexture: faceToTexture, applyFaceTexture: applyFaceTexture, createAvatar3D: createAvatar3D };
});
