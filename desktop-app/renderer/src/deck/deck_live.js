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
  var CHARACTER_LABELS = { anchor:'一般主播', muse:'Muse小精靈', fresh:'清新主播', trinity:'Trinity', teacher:'碇源堂老師', hotblood:'熱血少年', english:'英語老師', kororo:'Kororo聲音', handsome:'帥哥' };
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
      : /kororo/i.test(t) ? 'kororo' : /英語老師|英文老師|english teacher/i.test(t) ? 'english'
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
    return (slap ? clockSvg('clock-slap') : '')
      + '<g><path d="M58 300 Q66 238 96 224 L122 252 L148 224 Q178 238 186 300 Z" fill="#1c2733"/>' // 深色西裝壓暗
      + '<path d="M52 300 Q64 252 104 238" stroke="#1c2733" stroke-width="26" fill="none" stroke-linecap="round"/>' // 左前臂
      + '<path d="M193 300 Q181 252 141 238" stroke="#24313f" stroke-width="26" fill="none" stroke-linecap="round"/>' // 右前臂
      + '<ellipse cx="106" cy="234" rx="26" ry="16" fill="#f2c9a0" transform="rotate(-18 106 234)"/>' // 左手:嘴前下方交握,不貼下巴
      + '<ellipse cx="139" cy="234" rx="26" ry="16" fill="#eebd92" transform="rotate(18 139 234)"/>' // 右手交疊
      + '<path d="M98 222 q3 12 0 24 M112 220 q3 14 0 28 M126 220 q3 14 0 28 M140 222 q3 12 0 24" stroke="#c98d54" stroke-width="3.5" fill="none" stroke-linecap="round"/></g>'; // 交疊手指
  }
  // SVG avatar:一張向量圖組多種表情;mouth 0..1 控制嘴型(TTS 同步),blink 眨眼
  function avatarSvg(expression, mouth, blink, waitPhase, character) { // waitPhase: hourglass/flip/hide、clock/clock-slap、gendo/gendo-slap;character: anchor/handsome/teacher
    var awkward = expression === 'rate-limited' || expression === 'error';
    var brow = expression === 'serious' ? 'M70 78 L105 88 M175 78 L140 88' : expression === 'surprise' || awkward ? 'M70 68 Q88 58 106 68 M139 68 Q157 58 175 68' : 'M70 74 Q88 66 106 74 M139 74 Q157 66 175 74';
    var eye = blink ? 'M74 104 Q88 110 102 104 M143 104 Q157 110 171 104' : '';
    var mh = 4 + Math.max(0, Math.min(1, mouth || 0)) * 26;
    var mouthPath = expression === 'smile' && !mouth ? 'M98 152 Q122 172 147 152' : '';
    var teacher = character === 'teacher', handsome = character === 'handsome';
    var museC = character === 'muse', fresh = character === 'fresh', trinity = character === 'trinity',
      hotblood = character === 'hotblood', english = character === 'english', kororo = character === 'kororo';
    var gendo = waitPhase === 'gendo' || waitPhase === 'gendo-slap';
    var glow = teacher && (awkward || expression === 'thinking' || gendo); // 眼鏡發光
    var hair = museC ? '<path d="M122 18 q4 -14 16 -16" stroke="#2aa198" stroke-width="5" fill="none"/><text x="136" y="16" font-size="24" fill="#ffd54f">★</text><path d="M52 100 Q50 34 122 32 Q194 34 192 100 Q172 52 122 52 Q72 52 52 100Z" fill="#7c5cff"/>' // Muse:紫髮+星星觸角
      : fresh ? '<path d="M46 210 Q36 40 122 30 Q208 40 198 210 L172 210 Q184 90 122 58 Q60 90 72 210Z" fill="#5b3a29"/>' // 清新主播:長髮
      : trinity ? '<path d="M52 96 Q54 28 122 26 Q190 28 192 96 Q170 46 122 46 Q74 46 52 96Z" fill="#111"/>' // Trinity:油頭貼髮
      : hotblood ? '<path d="M52 92 L62 30 L92 62 L112 14 L132 58 L162 20 L172 66 L196 44 L192 96 Q150 52 122 54 Q80 52 52 92Z" fill="#e65100"/>' // 熱血:尖髮
      : english ? '<path d="M44 218 Q30 160 48 128 Q34 96 50 70 Q58 28 122 26 Q186 28 194 70 Q210 96 196 128 Q214 160 200 218 Q182 196 186 160 Q172 196 176 128 Q184 66 122 54 Q60 66 68 128 Q72 196 58 160 Q62 196 44 218Z" fill="#f2c94c"/>' // 英語老師:金髮美女波浪捲髮
      : kororo ? '<path d="M48 150 Q40 34 122 30 Q204 34 196 150 L168 150 Q178 70 122 56 Q66 70 76 150Z" fill="#f48fb1"/>' // Kororo:粉色鮑伯
      : teacher ? '<path d="M52 96 Q56 44 92 34 M192 96 Q188 44 152 34" stroke="#888" stroke-width="7" fill="none" stroke-linecap="round"/>' // 禿頭:兩側稀疏
      : handsome ? '<path d="M48 112 Q40 22 128 20 Q202 24 196 104 Q188 48 140 52 Q74 44 60 92 Q52 116 48 112Z" fill="#1a1a22"/>' // 帥哥:俐落側分
      : '<path d="M50 105 Q48 30 122 28 Q197 30 195 105 Q180 58 122 56 Q65 58 50 105Z" fill="#333"/>';
    var suit = museC ? '#2aa198' : fresh ? '#f3e5f5' : trinity ? '#111' : hotblood ? '#1565c0' : english ? '#6a4c93' : kororo ? '#fce4ec' : teacher ? '#3a3f44' : handsome ? '#14213d' : '#2b4c8c';
    var glasses = teacher ? '<g fill="' + (glow ? '#cfe8ff' : 'none') + '" stroke="#222" stroke-width="4">'
      + '<rect x="62" y="86" width="52" height="36" rx="7"/><rect x="131" y="86" width="52" height="36" rx="7"/><line x1="114" y1="98" x2="131" y2="98"/></g>'
      + (glow ? '<path d="M66 118 L112 90 M135 118 L181 90" stroke="#fff" stroke-width="5" opacity="0.9"><animate attributeName="opacity" values="0.3;1;0.3" dur="1.2s" repeatCount="indefinite"/></path>' : '') : '';
    var browTwitch = teacher && (awkward || gendo) ? '<animateTransform attributeName="transform" type="translate" values="0 0;0 -3;0 0;0 -2;0 0" dur="0.55s" repeatCount="indefinite"/>' : '';
    var browSvg = hotblood // 熱血:粗長上揚火焰眉(頭帶下方,眉尾上挑如火舌)
      ? '<path d="M56 96 Q78 76 112 84 L100 72 Q72 70 60 84 Q54 90 56 96Z" fill="#bf360c"/><path d="M189 96 Q167 76 133 84 L145 72 Q173 70 185 84 Q191 90 189 96Z" fill="#bf360c"/>'
      : '<path d="' + brow + '" stroke="#333" stroke-width="5" fill="none" stroke-linecap="round"/>';
    return '<svg viewBox="0 0 245 300" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="主播">'
      + '<path d="M35 300 Q45 215 122 208 Q200 215 210 300 Z" fill="' + suit + '" stroke="#222" stroke-width="3.5"/>' // 西裝
      + '<path d="M105 212 L122 252 L140 212 L132 208 L122 224 L113 208 Z" fill="#fff"/><path d="M118 224 h9 l-2 34 h-5 Z" fill="#c0392b"/>' // 襯衫領帶
      + '<ellipse cx="122" cy="120" rx="76" ry="78" fill="#f2c9a0" stroke="#333" stroke-width="3.5"/>' // 圓潤臉型+粗線條(森氣樓/鳥山明式簡潔風格方向,原創角色)
      + hair
      + '<g>' + browTwitch + browSvg + '</g>'
      + (blink ? '<path d="' + eye + '" stroke="#222" stroke-width="4" fill="none" stroke-linecap="round"/>'
        : awkward ? '<circle cx="96" cy="100" r="7" fill="#222"/><circle cx="165" cy="100" r="7" fill="#222"/>' // 不知所措:眼神往旁邊飄
        : '<circle cx="88" cy="104" r="7" fill="#222"/><circle cx="157" cy="104" r="7" fill="#222"/>')
      + glasses
      + '<path d="M122 112 Q116 132 124 138" stroke="#d99e6a" stroke-width="4" fill="none" stroke-linecap="round"/>'
      + (mouthPath ? '<path d="' + mouthPath + '" stroke="#a34" stroke-width="5" fill="none" stroke-linecap="round"/>'
        : '<ellipse cx="122" cy="158" rx="17" ry="' + mh.toFixed(1) + '" fill="#7c2d3e"/>')
      + '<circle cx="70" cy="140" r="11" fill="#f0a" opacity="0.18"/><circle cx="175" cy="140" r="11" fill="#f0a" opacity="0.18"/>'
      + ((awkward || (teacher && gendo)) ? '<path d="M186 62 q10 16 0 24 q-10 -8 0 -24" fill="#6ec6ff"/><path d="M58 78 q8 13 0 19 q-8 -6 0 -19" fill="#6ec6ff"/>' : '') // 冒汗
      + (expression === 'thinking' ? '<circle cx="196" cy="46" r="6" fill="#fff" opacity="0.85"/><circle cx="212" cy="30" r="9" fill="#fff" opacity="0.85"/><text x="206" y="38" font-size="16" fill="#345" font-family="sans-serif">…</text>' : '')
      + (waitPhase === 'clock' || waitPhase === 'clock-slap' ? clockSvg(waitPhase)
        : gendo ? gendoSvg(waitPhase)
        : waitPhase ? hourglassSvg(waitPhase) : '')
      + (handsome && expression === 'smile' ? '<text x="196" y="70" font-size="22" fill="#ffd54f">✦</text>' : '')
      + (trinity ? '<g fill="#000"><rect x="58" y="88" width="56" height="26" rx="12"/><rect x="131" y="88" width="56" height="26" rx="12"/><rect x="110" y="96" width="25" height="6"/></g><text x="188" y="60" font-size="15" fill="#39ff6a" font-family="monospace">101</text>' : '') // Trinity墨鏡+matrix數字
      + (hotblood ? '<path d="M54 66 Q122 44 190 66 L190 84 Q122 62 54 84Z" fill="#d32f2f"/><circle cx="122" cy="66" r="9" fill="#ffd54f"/>' : '') // 熱血頭帶
      + (english ? '<g fill="none" stroke="#6a4c93" stroke-width="4"><circle cx="88" cy="104" r="24"/><circle cx="157" cy="104" r="24"/><line x1="112" y1="104" x2="133" y2="104"/></g><text x="186" y="66" font-size="17" fill="#6a4c93" font-family="sans-serif">ABC</text>' : '') // 英語老師圓眼鏡
      + (kororo ? '<path d="M52 118 Q46 40 122 38 Q198 40 192 118" stroke="#333" stroke-width="9" fill="none"/><rect x="38" y="104" width="22" height="38" rx="10" fill="#333"/><rect x="185" y="104" width="22" height="38" rx="10" fill="#333"/><path d="M196 142 Q196 168 160 166" stroke="#333" stroke-width="5" fill="none"/><circle cx="156" cy="166" r="6" fill="#333"/><text x="196" y="66" font-size="20" fill="#ec407a">♪</text>' : '') // Kororo耳機麥克風
      + (fresh ? '<circle cx="56" cy="132" r="5" fill="#fff" stroke="#ccc"/><circle cx="189" cy="132" r="5" fill="#fff" stroke="#ccc"/><text x="192" y="64" font-size="18" fill="#f8bbd0">✿</text>' : '') // 清新珍珠耳環
      + (museC ? '<text x="34" y="66" font-size="18" fill="#ffd54f">✦</text><text x="198" y="92" font-size="14" fill="#2aa198">✦</text>' : '')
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
      + '.falive[data-layout=desk] .avatar{left:2%;bottom:0;width:30%;height:78%}.falive[data-layout=desk] .visual{left:34%}'
      + '.falive[data-layout=stage] .avatar{right:3%;bottom:0;width:20%;height:62%}'
      + '.falive[data-layout=screen] .avatar{left:1%;bottom:0;width:22%;height:58%}.falive[data-layout=screen] .visual{left:24%;right:2%;top:4%;bottom:16%;border:3px solid #6ea8ff;border-radius:10px;overflow:hidden}'
      + '.falive .desk{position:absolute;left:0;bottom:0;width:36%;height:14%;background:linear-gradient(#3a5a94,#22365e);display:none}'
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
