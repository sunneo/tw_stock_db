// node scripts/harness-practice.test.js   （在 desktop-app/ 目錄執行）
// 測試 renderer/src/catalog/practice_core.js（練習單元匹配、接線、缺口偵測、回饋）與 practice_units.json 的格式與出處。
const fs = require('fs');
const path = require('path');
const P = require('../renderer/src/catalog/practice_core.js');
const units = require('../renderer/src/catalog/practice_units.json').units;

let ok = 0;
const bad = [];
const check = (name, cond, extra) => {
    if (cond) ok++;
    else bad.push(name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 300) : ''));
};

const ids = (list) => list.map((m) => m.unit.id);

// 測試用的小單元組（與 json 無關，方便看清楚）
const fake = [
    { id: 'a', keywords: ['刪除'], category: ['區間'], intent: 'remove', inputs: [], outputs: ['x'] },
    { id: 'b', keywords: ['剪'], intent: 'remove', inputs: ['x'], outputs: ['y'] },
    { id: 'c', keywords: ['配音'], intent: 'dub', inputs: ['y'], outputs: ['z'] },
    { id: 'd', keywords: ['配音'], intent: 'dub', inputs: ['q'], outputs: ['w'] },
];

// ---- 1. 關鍵字命中才匹配 ----
{
    const m = P.matchPractices('幫我刪除這一段', fake, {});
    check('關鍵字命中：刪除命中單元 a', ids(m).indexOf('a') >= 0, ids(m));
    const none = P.matchPractices('今天天氣很好', fake, {});
    check('沒有任何關鍵字或類別命中 → 不匹配', none.length === 0, ids(none));
    const cat = P.matchPractices('把這個區間放大', fake, {});
    check('類別詞命中（區間）也算匹配', ids(cat).indexOf('a') >= 0, ids(cat));
}

// ---- 2. 只有意圖相同不匹配（意圖不能單獨觸發） ----
{
    const m = P.matchPractices('今天天氣很好', fake, { intent: 'remove' });
    check('只有意圖相同（remove）、沒有關鍵字命中 → 不匹配', m.length === 0, ids(m));
}

// ---- 3. 意圖只用來在同分時排序 ----
{
    const pair = [
        { id: 'p1', keywords: ['轉'], intent: 'split', inputs: [], outputs: [] },
        { id: 'p2', keywords: ['轉'], intent: 'transition', inputs: [], outputs: [] },
    ];
    const m = P.matchPractices('轉', pair, { intent: 'transition' });
    check('同分時意圖相同者排前面', m[0].unit.id === 'p2' && m[0].intentMatch === true, ids(m));
    check('同分時兩者都仍匹配（意圖不過濾）', m.length === 2, ids(m));
    const more = P.matchPractices('轉 轉', [
        { id: 'r1', keywords: ['轉'], intent: 'transition', inputs: [], outputs: [] },
        { id: 'r2', keywords: ['轉', '轉 轉'], intent: 'split', inputs: [], outputs: [] },
    ], { intent: 'transition' });
    check('命中數多的排在前（不被意圖蓋過）', more[0].unit.id === 'r2', ids(more));
}

// ---- 4. 回饋調整影響排名（adjust 只在排序加分，不影響是否匹配） ----
{
    const pair = [
        { id: 'e1', keywords: ['配音'], intent: 'dub', inputs: [], outputs: [] },
        { id: 'e2', keywords: ['配音'], intent: 'dub', inputs: [], outputs: [] },
    ];
    const m = P.matchPractices('配音', pair, { intent: 'dub', adjust: { e2: 1 } });
    check('回饋調整：adjust 高的排前', m[0].unit.id === 'e2', ids(m));
    const m2 = P.matchPractices('今天', pair, { adjust: { e2: 1 } });
    check('回饋調整不能讓沒命中的單元匹配', m2.length === 0, ids(m2));
}

// ---- 5. 接線成鏈（BFS 找最短路徑，不呼叫模型） ----
{
    const r = P.wireChain(fake, { from: ['x'], to: 'z' });
    check('接線：從標籤 x 到 z 找到鏈 b→c', r.path && r.path.join('>') === 'b>c', r.path);
    const edges = P.directEdges(fake).map((e) => e.from + '>' + e.to).sort().join(',');
    check('接線：直接邊 a→b、b→c 存在', edges.indexOf('a>b') >= 0 && edges.indexOf('b>c') >= 0, edges);
    const none = P.wireChain(fake, { from: [], to: 'q' });
    check('接線：沒有任何單元產出 q → 找不到鏈（回傳 null，不猜）', none.path === null, none.path);
    const chain = P.wireChain(fake, { from: [], to: 'z' });
    check('接線：從空白起點，a（無輸入）先產出 x，接成 a>b>c', chain.path && chain.path.join('>') === 'a>b>c', chain.path);
}

// ---- 6. 缺口偵測 ----
{
    const g = P.findGaps('export_file', fake);
    check('缺口：沒有任何單元產出 export_file → 回報缺口', g.length === 1 && g[0].label === 'export_file', g);
    const ok0 = P.findGaps('z', fake);
    check('缺口：z 有單元產出 → 沒有缺口', ok0.length === 0, ok0);
    const multi = P.findGaps(['z', 'nope'], fake);
    check('缺口：陣列目標只回報沒有產出的', multi.length === 1 && multi[0].label === 'nope', multi);
}

// ---- 7. feedback 回傳新的排名分數調整（純函式） ----
{
    const u = { id: 'u1' };
    const a = P.feedback(u, 'adopt', 0);
    check('回饋：adopt 加一步', a === P.ADJUST_STEP, a);
    const r = P.feedback(u, 'reject', 0);
    check('回饋：reject 減一步', r === -P.ADJUST_STEP, r);
    let v = 0;
    for (let i = 0; i < 20; i++) v = P.feedback(u, 'adopt', v);
    check('回饋：上限夾在 ADJUST_LIMIT', v === P.ADJUST_LIMIT, v);
    let w = 0;
    for (let i = 0; i < 20; i++) w = P.feedback(u, 'reject', w);
    check('回饋：下限夾在 -ADJUST_LIMIT', w === -P.ADJUST_LIMIT, w);
    const before = JSON.stringify(u);
    P.feedback(u, 'adopt', 0);
    check('回饋：純函式，不修改傳入的單元', JSON.stringify(u) === before);
    let threw = false;
    try { P.feedback(u, 'maybe', 0); } catch (e) { threw = true; }
    check('回饋：未知 verdict 丟錯（不默默吞掉）', threw);
}

// ---- 8. json 單元的格式檢查與出處 ----
const VALID_KEYS = ['id', 'pattern', 'keywords', 'intent', 'inputs', 'outputs', 'skeleton', 'variations', 'tool', 'source'];
const semSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'src', 'video', 'video_semantics.js'), 'utf8');
{
    check('json：至少有 8 個單元', units.length >= 8, units.length);
    const seen = new Set();
    for (const u of units) {
        const id = u && u.id;
        check('json 格式：' + id + ' 有必要欄位', VALID_KEYS.every((k) => u[k] !== undefined), Object.keys(u || {}));
        check('json 格式：' + id + ' id 不重複', !seen.has(id), id);
        seen.add(id);
        check('json 格式：' + id + ' keywords 非空字串陣列', Array.isArray(u.keywords) && u.keywords.length > 0 && u.keywords.every((k) => typeof k === 'string' && k.length > 0), u.keywords);
        check('json 格式：' + id + ' inputs／outputs 是陣列', Array.isArray(u.inputs) && Array.isArray(u.outputs));
        check('json 格式：' + id + ' skeleton 非空、variations 是陣列', Array.isArray(u.skeleton) && u.skeleton.length > 0 && Array.isArray(u.variations));
        check('json 格式：' + id + ' 有 category 時是字串或陣列', u.category === undefined || typeof u.category === 'string' || Array.isArray(u.category));
        check('json 出處：' + id + ' 工具名稱在 video_semantics.js 的 OPS 中存在', semSrc.indexOf("tool: '" + u.tool + "'") >= 0, u.tool);
        check('json 出處：' + id + ' source 有寫', typeof u.source === 'string' && u.source.indexOf('video_semantics.js') >= 0, u.source);
    }
    // 接線用的真實單元：影片編輯的 add → transcribe → dub 應該能接成鏈
    const r = P.wireChain(units, { from: [], to: 'dubbed_audio' });
    check('json 接線：從空白到 dubbed_audio 找到鏈（add→transcribe→tts_dub）', r.path && r.path.join('>') === 'video.add_media>video.transcribe>video.tts_dub', r.path);
    check('json 缺口：不存在的輸出 export_file 回報缺口', P.findGaps('export_file', units).length === 1);
    const m = P.matchPractices('幫我把第 3 句逐字稿改成新的字', units, { intent: 'edit' });
    check('json 匹配：「改逐字稿」命中 video.edit_line 排第一', m.length > 0 && m[0].unit.id === 'video.edit_line', ids(m));
    const none = P.matchPractices('今天天氣很好', units, { intent: 'edit' });
    check('json 匹配：無關句子不匹配任何單元', none.length === 0, ids(none));
}

const total = ok + bad.length;
console.log('通過 ' + ok + ' / ' + total);
if (bad.length) {
    console.log('失敗：\n  ' + bad.join('\n  '));
    process.exit(1);
}
