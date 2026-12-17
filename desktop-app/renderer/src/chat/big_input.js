// 大輸入分輪讀取（純函式，不碰 DOM、不做 I/O；node 與瀏覽器都能跑）。
// 設計依據：redmine_ai_chat 的 docs/AUDIT-large-input.md、app/models/redmine_ai_chat/big_input_reader.rb。
//
// 規則（使用者 2026-12-14 原話的重點）：大檔案與超長訊息要和 Redmine AI Chat 同一套做法——
//   內容必須整份讀完，但分好幾輪讀，絕不整份一次塞進一個請求；太大時要推回去說明，不可默默截斷。
//
// 這個模組提供：
//   notice(o)              推回訊息：大小、上限、截斷會丟什麼、請改用哪個工具
//   chunkLines(text, o)    依行邊界切塊，相鄰塊有重疊（不會把跨界的內容切斷）
//   requestSize(messages)  一個請求的字元數（圖片部分以 2000 字計）
//   sendGuarded(call, messages, o)  超過上限就拋 OVER_LIMIT，絕不送出
//   mapReduce(text, o)     有界平行 map＋樹狀 reduce；有預算（呼叫數／時限）與續跑權杖（resume）
//   treeReduce(parts, o)   把多份結果分組合併，直到剩一份
//   result 物件            { complete, value, unread_ranges, resume, calls, errors }
//
// 所有數字都是上限，超過就推回或分輪，不會默默截斷。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FaBigInput = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = Object.freeze({
    requestMaxChars: 60000, // 單次請求（所有訊息合計）的字元上限
    chunkChars: 12000,      // 一塊的字元上限（map 請求的內容）
    overlapChars: 400,      // 相鄰兩塊重疊的字元數，讓跨界的字串不會漏
    groupChars: 12000,      // reduce 時一組結果合計的字元上限
    concurrency: 3,         // map 同時在跑的請求數上限
    imagePartChars: 2000,   // 圖片部分在計算大小時的估計字數
    maxReduceRounds: 20,    // reduce 最多幾輪，超過就視為無法收斂
  });

  function opt(o, k) {
    return o && o[k] != null ? o[k] : DEFAULTS[k];
  }

  // 推回訊息：說清楚大小、上限、截斷會丟什麼、請改用什麼。
  function notice(o) {
    const name = (o && o.name) || '這份內容';
    const size = Number(o && o.size) || 0;
    const limit = Number(o && o.limit) || DEFAULTS.requestMaxChars;
    const lines = [
      `【${name}】太大，不適合整份放進一次請求：約 ${size} 字，單次上限 ${limit} 字。`,
      `若直接截斷，會遺失${(o && o.losesIfCut) || '其餘內容'}，結果不完整，所以不會這樣做。`,
      (o && o.tool) ? `請改用：${o.tool}` : '請改用分段讀取，分幾輪把整份讀完。',
    ];
    return lines.join('\n');
  }

  // 依行切塊。每塊不超過 chunkChars；超過 chunkChars 的單行會硬切成多段（不會卡住）。
  // 相鄰塊重疊約 overlapChars，讓跨界的字串完整出現在至少一塊裡。
  // 回傳 [{ index, start, end, text }]，start/end 是原文的字元位置（end 不含）。
  function chunkLines(text, o) {
    const s = text == null ? '' : String(text);
    const chunkChars = Math.max(1, opt(o, 'chunkChars'));
    const overlapChars = Math.max(0, Math.min(opt(o, 'overlapChars'), chunkChars >> 1));
    const chunks = [];
    if (!s.length) return chunks;

    // 1) 行片段；超過 chunkChars 的行硬切，所以每個片段都 ≤ chunkChars
    const pieces = [];
    let p = 0;
    while (p < s.length) {
      const nl = s.indexOf('\n', p);
      const lineEnd = nl < 0 ? s.length : nl + 1;
      for (let q = p; q < lineEnd; q += chunkChars) pieces.push([q, Math.min(lineEnd, q + chunkChars)]);
      p = lineEnd;
    }

    // 2) 貪心合併成塊，並往回退出重疊部分
    let i = 0;
    while (i < pieces.length) {
      let j = i;
      let size = 0;
      while (j < pieces.length) {
        const len = pieces[j][1] - pieces[j][0];
        if (j > i && size + len > chunkChars) break;
        size += len;
        j++;
      }
      const start = pieces[i][0];
      const end = pieces[j - 1][1];
      chunks.push({ index: chunks.length, start, end, text: s.slice(start, end) });
      if (j >= pieces.length) break;
      // 重疊：從 j 往回取片段，合計不超過 overlapChars，且必須保留至少一個片段的進度
      let k = j;
      let ov = 0;
      while (k > i + 1 && ov + (pieces[k - 1][1] - pieces[k - 1][0]) <= overlapChars) {
        k--;
        ov += pieces[k][1] - pieces[k][0];
      }
      i = k;
    }
    return chunks;
  }

  // 一個請求的字元數（字串內容計字數；多段內容計文字段；圖片段以估計值計）。
  function requestSize(messages, o) {
    const imgChars = opt(o, 'imagePartChars');
    let n = 0;
    for (const m of messages || []) {
      const c = m && m.content;
      if (typeof c === 'string') n += c.length;
      else if (Array.isArray(c)) {
        for (const part of c) {
          if (!part) continue;
          if (typeof part.text === 'string') n += part.text.length;
          else if (part.type === 'image_url' || part.type === 'image') n += imgChars;
          else n += JSON.stringify(part).length;
        }
      } else if (c != null) n += JSON.stringify(c).length;
    }
    return n;
  }

  class OverLimitError extends Error {
    constructor(size, limit, text) {
      super(text);
      this.name = 'OverLimitError';
      this.code = 'OVER_LIMIT';
      this.size = size;
      this.limit = limit;
    }
  }

  // 超過上限就拋 OVER_LIMIT，call 不會被呼叫。這是「不送出超限請求」的唯一關卡。
  function sendGuarded(call, messages, o) {
    const limit = opt(o, 'requestMaxChars');
    const size = requestSize(messages, o);
    if (size > limit) {
      throw new OverLimitError(size, limit, notice({
        name: o && o.name, size, limit, losesIfCut: o && o.losesIfCut, tool: o && o.tool,
      }));
    }
    return call(messages);
  }

  // 把字串陣列分組，每組合計不超過 maxChars；單一項目超過時自成一組。
  function groupByChars(parts, maxChars) {
    const groups = [];
    let cur = [];
    let size = 0;
    for (const t of parts) {
      const len = String(t).length;
      if (cur.length && size + len > maxChars) {
        groups.push(cur);
        cur = [];
        size = 0;
      }
      cur.push(t);
      size += len;
    }
    if (cur.length) groups.push(cur);
    return groups;
  }

  // 樹狀合併：每輪把結果分組，每組（≥2 項）呼叫一次 reduce，單項直接沿用。直到剩一份。
  // opts.buildReduce(parts) → messages；opts.call(messages) → Promise<string>
  async function treeReduce(parts, o) {
    let cur = parts.slice();
    const groupChars = opt(o, 'groupChars');
    let rounds = 0;
    while (cur.length > 1) {
      if (++rounds > opt(o, 'maxReduceRounds')) throw new Error('reduce 無法收斂（超過 ' + opt(o, 'maxReduceRounds') + ' 輪）');
      const groups = groupByChars(cur, groupChars);
      if (groups.length === cur.length) throw new Error('reduce 無法縮小：每組只有一項且各自超過 groupChars，請調大 groupChars');
      const next = [];
      for (const g of groups) {
        if (g.length === 1) next.push(g[0]);
        else next.push(await sendGuarded(o.call, o.buildReduce(g), o));
      }
      cur = next;
    }
    return cur.length ? cur[0] : '';
  }

  // 把未完成的塊編號整理成連續區段（給使用者看「還沒讀的範圍」）。
  function unreadRanges(chunks, done) {
    const out = [];
    for (const c of chunks) {
      if (done[c.index] !== undefined) continue;
      const last = out[out.length - 1];
      if (last && last.to_chunk === c.index - 1) {
        last.to_chunk = c.index;
        last.end = c.end;
      } else {
        out.push({ from_chunk: c.index, to_chunk: c.index, start: c.start, end: c.end });
      }
    }
    return out;
  }

  // 主流程。
  //   text：整份輸入
  //   o.buildMap(chunk) → messages；o.buildReduce(parts) → messages；o.call(messages) → Promise<string>
  //   o.budget：{ maxCalls, deadlineMs }（可省略＝不限）
  //   o.resume：上次回傳的 resume（{ done: { 塊編號: 結果 } }），已完成的塊不再呼叫
  // 回傳 { complete, value, unread_ranges, resume, calls, errors, stopped }
  //   complete=true 才代表整份都讀過、且 reduce 完成；否則 value=null，用 resume 續跑。
  async function mapReduce(text, o) {
    const chunks = chunkLines(text, o);
    const done = Object.assign({}, o && o.resume && o.resume.done);
    const budget = (o && o.budget) || {};
    const started = Date.now();
    const errors = {};
    let calls = 0;
    let stopped = false;
    const outOfBudget = () =>
      (budget.maxCalls != null && calls >= budget.maxCalls) ||
      (budget.deadlineMs != null && Date.now() - started >= budget.deadlineMs);

    const todo = chunks.filter((c) => done[c.index] === undefined).map((c) => c.index);
    let next = 0;
    const workers = [];
    const conc = Math.max(1, opt(o, 'concurrency'));
    const worker = async () => {
      for (;;) {
        if (outOfBudget()) { stopped = true; return; }
        if (next >= todo.length) return;
        const idx = todo[next++];
        calls++; // 先佔名額，避免平行時超出 maxCalls
        try {
          done[idx] = await sendGuarded(o.call, o.buildMap(chunks[idx]), o);
        } catch (e) {
          errors[idx] = (e && e.code) || (e && e.message) || String(e);
        }
      }
    };
    for (let w = 0; w < conc; w++) workers.push(worker());
    await Promise.all(workers);

    const unread = unreadRanges(chunks, done);
    if (unread.length) {
      return { complete: false, value: null, unread_ranges: unread, resume: { done }, calls, errors, stopped: true };
    }
    if (Object.keys(errors).length) {
      return { complete: false, value: null, unread_ranges: [], resume: { done }, calls, errors, stopped: false };
    }
    const parts = chunks.map((c) => done[c.index]);
    try {
      const value = await treeReduce(parts, o);
      return { complete: true, value, unread_ranges: [], resume: { done }, calls, errors, stopped: false };
    } catch (e) {
      // reduce 失敗：map 結果已保存在 resume，下次不必重跑 map
      return { complete: false, value: null, unread_ranges: [], resume: { done }, calls, errors: { reduce: e.message || String(e) }, stopped: false };
    }
  }

  // 請求太大時的縮減計畫：把最大的非 system 文字訊息逐一移出，換成「指標」（暫存代號＋前段預覽），
  // 直到合計不超過上限。system 訊息不動（它是指令）；移出的完整內容以 stash(text,label) 暫存，
  // 之後用分頁工具讀取。沒有可移出的內容或仍超限時 fits=false，呼叫端必須推回，不可送出。
  //   o.stash(text,label) → id（同步）；o.pointer({id,role,chars,head}) → 字串（可省，有預設）
  //   o.headChars：指標裡保留的前段字數（預設 1500）
  // 回傳 { messages（新陣列，不改傳入的物件）, size, shrunk:[{index,id,chars}], fits }
  function planShrink(messages, o) {
    const limit = opt(o, 'requestMaxChars');
    const headChars = (o && o.headChars) > 0 ? o.headChars : 1500;
    const out = (messages || []).map((m) => Object.assign({}, m));
    let size = requestSize(out, o);
    const shrunk = [];
    if (size <= limit) return { messages: out, size, shrunk, fits: true };
    const pointer = (o && typeof o.pointer === 'function') ? o.pointer : defaultPointer;
    const done = new Set();
    const swap = (i, hc) => {
      const m = out[i];
      const text = m.content;
      const id = o.stash(text, 'msg' + i + ':' + m.role);
      const head = text.slice(0, hc);
      const p = pointer({ id, role: m.role, chars: text.length, head });
      m.content = p;
      size = size - text.length + p.length;
      shrunk.push({ index: i, id, chars: text.length });
      done.add(i);
    };
    // 歷史累積：舊的工具結果（role 'tool'）最先變成指標，最近 keepRecentTools 則（預設 4）保留原樣，模型還需要最近的結果。
    // 每則工具結果本身已在 _formatToolResult 被單則上限截過；這裡處理的是「很多則加起來」。
    const keepTools = (o && o.keepRecentTools >= 0) ? o.keepRecentTools : 4;
    const tools = out
      .map((m, i) => ({ i, len: typeof m.content === 'string' ? m.content.length : 0, role: m.role }))
      .filter((x) => x.role === 'tool' && x.len > 0);
    // 指標本身也會累積：很多則舊結果時每則只留 200 字的開頭，否則指標加總就超過上限
    for (const t of tools.slice(0, Math.max(0, tools.length - keepTools))) {
      if (size <= limit) break;
      swap(t.i, Math.min(headChars, 200));
    }
    // 其餘（user／assistant／工具之外的內容）依大小由大到小；system 訊息不動（它是指令）
    const cand = out
      .map((m, i) => ({ i, len: typeof m.content === 'string' ? m.content.length : 0, role: m.role }))
      .filter((x) => x.role !== 'system' && x.len > 0 && !done.has(x.i))
      .sort((a, b) => b.len - a.len);
    for (const c of cand) {
      if (size <= limit) break;
      swap(c.i, headChars);
    }
    return { messages: out, size, shrunk, fits: size <= limit };
  }


  // 已經是指標的內容（bc_N＋big_content 讀法）不再重複暫存：主動瘦身與回寫後每輪都會再掃到，
  // 冪等靠這個判斷。原文剛好同時含 bc_數字與 big_content 字樣會被誤判跳過——那種內容本來就
  // 帶著讀法，跳過只是少瘦一則，不丟資料。
  function isRefPointer(text) {
    return typeof text === 'string' && /\bbc_\d+\b/.test(text) && text.includes('big_content');
  }

  // 主動瘦身（DESIGN.TODO.tool-result-refs 第 2 步）：不等請求爆掉（planShrink 的 60k），
  // 舊工具結果（最近 keepRecentTools 則以外）合計超過 oldToolBudgetChars（預設 8000）就把
  // 最舊的逐一換成指標，直到合計回到預算內。只動 role 'tool'、長度 > minChars（預設 1000，
  // 太短換指標反而變大）、還不是指標的訊息；system/user/assistant 不動。
  // 回傳 { messages（新陣列，不改輸入）, shrunk:[{index,id,chars}], oldToolChars（瘦身後合計）, size }
  function planProactiveShrink(messages, o) {
    const budget = (o && o.oldToolBudgetChars > 0) ? o.oldToolBudgetChars : 8000;
    const keepTools = (o && o.keepRecentTools >= 0) ? o.keepRecentTools : 4;
    const minChars = (o && o.minChars > 0) ? o.minChars : 1000;
    const headChars = (o && o.headChars > 0) ? Math.min(o.headChars, 200) : 200;
    const pointer = (o && typeof o.pointer === 'function') ? o.pointer : defaultPointer;
    const out = (messages || []).map((m) => Object.assign({}, m));
    const tools = out
      .map((m, i) => ({ i, len: typeof m.content === 'string' ? m.content.length : 0, role: m.role, ref: isRefPointer(m.content) }))
      .filter((x) => x.role === 'tool' && x.len > 0);
    const old = tools.slice(0, Math.max(0, tools.length - keepTools));
    let oldToolChars = old.reduce((s, x) => s + x.len, 0);
    const shrunk = [];
    if (oldToolChars <= budget || !o || typeof o.stash !== 'function') {
      return { messages: out, shrunk, oldToolChars, size: requestSize(out, o) };
    }
    for (const x of old) {
      if (oldToolChars <= budget) break;
      if (x.ref || x.len <= minChars) continue;
      const text = out[x.i].content;
      const id = o.stash(text, 'msg' + x.i + ':tool');
      if (!id) continue; // 暫存失敗就留原文，不換懸空指標
      const p = pointer({ id, role: 'tool', chars: text.length, head: text.slice(0, headChars) });
      out[x.i].content = p;
      oldToolChars = oldToolChars - text.length + p.length;
      shrunk.push({ index: x.i, id, chars: text.length });
    }
    return { messages: out, shrunk, oldToolChars, size: requestSize(out, o) };
  }

  // 回寫：plan 是對「請求副本」做的，host 的 this.messages 還是原文，下一輪會重 stash。
  // 依 role＋content 完全相同在 host 陣列裡找對應訊息（每則 host 只配一次，相同內容的
  // 多則依序配），把 content 換成指標並掛不可枚舉的 _faRef（不進 JSON／持久化）。
  // 找不到就跳過（請求副本與 host 不一致時不亂改）。回傳實際回寫則數。
  function writebackShrink(hostMessages, originalMessages, plan) {
    if (!Array.isArray(hostMessages) || !plan || !Array.isArray(plan.shrunk)) return 0;
    const used = new Set();
    let n = 0;
    for (const s of plan.shrunk) {
      const orig = (originalMessages || [])[s.index];
      const ptr = plan.messages && plan.messages[s.index] && plan.messages[s.index].content;
      if (!orig || typeof ptr !== 'string') continue;
      for (let i = 0; i < hostMessages.length; i++) {
        const m = hostMessages[i];
        if (used.has(i) || !m || m.role !== orig.role || m.content !== orig.content) continue;
        m.content = ptr;
        try { Object.defineProperty(m, '_faRef', { value: s.id, enumerable: false, configurable: true, writable: true }); } catch (_) { /* 掛不上就算了 */ }
        used.add(i); n++;
        break;
      }
    }
    return n;
  }

  // ref 偵測（DESIGN.TODO.tool-result-refs 第 3 步）：掃訊息／文字裡的 bc_N 指標。
  // 歷史訊息（重啟後還原、主動瘦身回寫、使用者貼上指標）帶著 bc_N，但工具組裝
  // （領域閘門／意圖過濾／子agent allowedToolNames）不看歷史，big_content 可能
  // 沒被送進清單，模型看到指標卻叫不到讀取工具。_promoteMentionedTools 只在
  // 「本輪工具結果提到工具名」時補，覆蓋不到歷史指標——這裡補組裝時的主動偵測。
  // 只認獨立的 bc_數字（前後不是英數/底線，避免 xbc_1、bc_1x 這種識別字誤判）；
  // system 訊息不掃（系統提示本身就寫著 bc_N 範例，會永遠誤觸發）。
  // 輸入：字串、訊息陣列（content 字串或 parts 陣列）、或 null。去重保序，上限 64。
  function scanRefIds(input) {
    const out = []; const seen = new Set();
    const scanText = (s) => {
      if (typeof s !== 'string' || out.length >= 64) return;
      const re = /(^|[^A-Za-z0-9_])(bc_\d+)(?![A-Za-z0-9_])/g;
      let m;
      while ((m = re.exec(s)) && out.length < 64) {
        if (!seen.has(m[2])) { seen.add(m[2]); out.push(m[2]); }
      }
    };
    if (typeof input === 'string') scanText(input);
    else if (Array.isArray(input)) {
      for (const msg of input) {
        if (!msg || msg.role === 'system') continue;
        if (typeof msg.content === 'string') scanText(msg.content);
        else if (Array.isArray(msg.content)) for (const part of msg.content) scanText(part && part.text);
        if (msg._faRef) scanText(String(msg._faRef));
      }
    }
    return out;
  }

  // 工具注入：input 裡有 bc_N 指標、而 toolNames 沒有 big_content 時把它補進去。
  // 不改輸入陣列；已在清單／沒有指標／工具不存在（o.available===false）就不動。
  // big_content 是唯讀讀取工具，補進子agent清單不擴權（同 _promoteMentionedTools
  // 的 SAFE_READ 原則）。回傳 { toolNames, added:[], refs:[] }。
  function ensureRefTools(toolNames, input, o) {
    const names = Array.isArray(toolNames) ? toolNames.slice() : [];
    const tool = (o && o.tool) || 'big_content';
    const refs = scanRefIds(input);
    const added = [];
    if (refs.length && names.indexOf(tool) < 0 && !(o && o.available === false)) {
      names.push(tool); added.push(tool);
    }
    return { toolNames: names, added, refs };
  }


  // 跨對話提及（DESIGN.TODO.tool-result-refs 第 4 步）：新對話（或任何一輪）提到舊對話時，
  // 依 chat index 標題/摘要與 stash label 比對，命中就把該對話的 bc_N 指標清單注入，
  // 模型才能用 big_content 跨 chatId 讀回（stash 本來就是全域的，缺的是「知道有這筆」）。
  // 純函式：不碰 DOM/I/O。比對原則寧缺勿濫——注入錯對話的指標只是噪音＋誤導，
  // 所以要嘛標題整串命中，要嘛關鍵詞重疊夠多；通用標題（新對話等）不比對；
  // 沒有 stash 指標的對話不注入（沒有可讀的東西，摘要 alone 不值得佔上下文）。
  var CROSS_GENERIC_TITLES = { '新對話': 1, '先前的對話': 1, '未命名': 1, 'untitled': 1, 'new chat': 1 };
  function crossNorm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[\s\u3000]+/g, ' ').trim(); }
  function crossTokens(s) {
    var out = new Set(); var text = crossNorm(s);
    var words = text.match(/[a-z0-9][a-z0-9_\-\.]{2,}/g) || [];
    for (var i = 0; i < words.length; i++) out.add(words[i]);
    var runs = text.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || [];
    for (var j = 0; j < runs.length; j++) {
      var r = runs[j];
      if (r.length === 1) out.add(r);
      for (var k = 0; k + 1 < r.length; k++) out.add(r.slice(k, k + 2));
    }
    return out;
  }
  // matchCrossChatRefs({ text, chats, stashList, currentChatId, excludeChatIds,
  //                      maxChats=2, maxRefsPerChat=5 })
  // chats: chat index entries [{id,title,summary,updatedAt}]；stashList: big_stash.list()
  // 回傳 [{ chatId, title, summary, score, refs:[{id,label,chars,createdAt}] }]，分數高在前。
  function matchCrossChatRefs(o) {
    o = o || {};
    var text = crossNorm(o.text);
    if (!text || !Array.isArray(o.chats) || !Array.isArray(o.stashList)) return [];
    var maxChats = o.maxChats > 0 ? o.maxChats : 2;
    var maxRefs = o.maxRefsPerChat > 0 ? o.maxRefsPerChat : 5;
    var exclude = new Set((o.excludeChatIds || []).map(String));
    if (o.currentChatId != null) exclude.add(String(o.currentChatId));
    var refsByChat = new Map();
    for (var i = 0; i < o.stashList.length; i++) {
      var e = o.stashList[i];
      if (!e || e.chatId == null || !/^bc_\d+$/.test(String(e.id || ''))) continue;
      var cid = String(e.chatId);
      if (!refsByChat.has(cid)) refsByChat.set(cid, []);
      refsByChat.get(cid).push({ id: String(e.id), label: String(e.label || ''), chars: Number(e.chars) || 0, createdAt: Number(e.createdAt) || 0 });
    }
    var textTokens = crossTokens(text);
    var hits = [];
    for (var c = 0; c < o.chats.length; c++) {
      var chat = o.chats[c];
      if (!chat || chat.id == null) continue;
      var chatId = String(chat.id);
      if (exclude.has(chatId)) continue;
      var refs = refsByChat.get(chatId);
      if (!refs || !refs.length) continue;
      var title = crossNorm(chat.title);
      if (!title || CROSS_GENERIC_TITLES[title]) continue;
      var summary = typeof chat.summary === 'string' ? chat.summary : '';
      var labelText = refs.map(function (r) { return r.label; }).join(' ');
      var exact = title.length >= 4 && text.indexOf(title) >= 0;
      var titleTokens = crossTokens(title + ' ' + summary);
      var labelTokens = crossTokens(labelText);
      var matched = 0;
      titleTokens.forEach(function (tok) { if (textTokens.has(tok)) matched++; });
      var labelMatched = 0;
      labelTokens.forEach(function (tok) { if (textTokens.has(tok) && !titleTokens.has(tok)) labelMatched++; });
      var ratio = titleTokens.size ? matched / titleTokens.size : 0;
      var ok = exact || (matched >= 3 && ratio >= 0.34) || (matched >= 2 && labelMatched >= 1 && ratio >= 0.25);
      if (!ok) continue;
      var score = (exact ? 100 : 0) + matched * 3 + labelMatched + ratio * 10;
      var sortedRefs = refs.slice().sort(function (a, b) { return b.createdAt - a.createdAt; }).slice(0, maxRefs)
        .sort(function (a, b) { return a.createdAt - b.createdAt; });
      hits.push({ chatId: chatId, title: String(chat.title || ''), summary: summary, score: score,
        updatedAt: Number(chat.updatedAt) || 0, refs: sortedRefs, totalRefs: refs.length });
    }
    hits.sort(function (a, b) { return (b.score - a.score) || (b.updatedAt - a.updatedAt); });
    return hits.slice(0, maxChats);
  }
  // 注入用的 system 訊息文字。開頭標記 [跨對話參照 chat=<id>] 供去重掃描，
  // 也讓 _bigRefIds 認得這則 system 訊息裡的 bc_N（一般 system 不掃，見 scanRefIds）。
  function formatCrossChatNote(matches) {
    if (!Array.isArray(matches) || !matches.length) return '';
    var parts = [];
    for (var i = 0; i < matches.length; i++) {
      var m = matches[i];
      var lines = ['[跨對話參照 chat=' + m.chatId + '] 使用者提到的內容可能來自另一個對話「' +
        String(m.title || '').slice(0, 60) + '」。'];
      if (m.summary) lines.push('該對話摘要：' + String(m.summary).replace(/\s+/g, ' ').slice(0, 240));
      lines.push('該對話留下的大段內容暫存指標（需要時用 big_content 工具讀取，不要假裝已經讀過）：');
      for (var j = 0; j < m.refs.length; j++) {
        var r = m.refs[j];
        lines.push('- ' + r.id + (r.label ? '（' + r.label.replace(/\s+/g, ' ').slice(0, 60) + '）' : '') +
          (r.chars ? '，約 ' + r.chars + ' 字' : ''));
      }
      if (m.totalRefs > m.refs.length) lines.push('（另有 ' + (m.totalRefs - m.refs.length) + ' 筆較舊的指標未列出）');
      parts.push(lines.join('\n'));
    }
    var note = parts.join('\n\n');
    return note.length > 1600 ? note.slice(0, 1600) + '…' : note;
  }
  // 從既有訊息掃出已注入過的跨對話參照 chatId（去重用，重啟/重載後也有效）。
  function injectedCrossChatIds(messages) {
    var out = [];
    if (!Array.isArray(messages)) return out;
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (!m || m.role !== 'system' || typeof m.content !== 'string') continue;
      var re = /\[跨對話參照 chat=([^\]]+)\]/g; var hit;
      while ((hit = re.exec(m.content))) if (out.indexOf(hit[1]) < 0) out.push(hit[1]);
    }
    return out;
  }


  // 結構化指標記號（DESIGN.TODO.tool-result-refs 第 5 步）：指標不再只是散文裡的 bc_N，
  // 產生端嵌入 [[fa-ref:bc_12 chars=34567]]，UI 解析成卡片（代號＋字數＋預覽），
  // 模型端仍讀得到 bc_N 與 big_content 讀法（記號後保留人類可讀說明）。
  // 相容：舊純文字指標（defaultPointer 舊格式【…暫存為 bc_N】、_truncate 的
  // 「完整內容已暫存，代號 bc_N。」）由 splitRefSegments 一併解析成 ref 段，
  // 舊歷史訊息不用改寫就能渲染卡片。chars 不明時為 null，不假裝知道。
  const REF_TOKEN_RE = /\[\[fa-ref:(bc_\d+)(?:\s+chars=(\d+))?\]\]/g;
  function formatRefToken(o) {
    const id = o && String(o.id || '');
    if (!/^bc_\d+$/.test(id)) return '';
    const chars = Math.floor(Number(o && o.chars));
    return '[[fa-ref:' + id + (chars > 0 ? ' chars=' + chars : '') + ']]';
  }
  function parseRefTokens(text) {
    const out = [];
    if (typeof text !== 'string') return out;
    REF_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = REF_TOKEN_RE.exec(text))) {
      out.push({ id: m[1], chars: m[2] != null ? Number(m[2]) : null, index: m.index, raw: m[0] });
    }
    return out;
  }
  // 切段：[{type:'text',text} | {type:'ref',id,chars,legacy,raw}]，依序拼回 raw/text 即原文。
  // 結構化記號優先；舊格式只認我們自己產生的兩種句式，不掃任意 bc_N（散文提到 bc_3 不是卡片）。
  function splitRefSegments(text) {
    const s = typeof text === 'string' ? text : '';
    if (!s) return [];
    const hits = [];
    for (const t of parseRefTokens(s)) hits.push({ start: t.index, end: t.index + t.raw.length, id: t.id, chars: t.chars, legacy: false, raw: t.raw });
    const legacyRes = [
      /【[^】\n]*?約\s*(\d+)\s*字[^】\n]*?暫存為\s*(bc_\d+)】/g,
      /【[^】\n]*?暫存為\s*(bc_\d+)】/g,
      /完整內容已暫存，代號\s*(bc_\d+)。/g,
    ];
    for (const re of legacyRes) {
      let m;
      while ((m = re.exec(s))) {
        const id = m[m.length - 1];
        const chars = m.length > 2 ? Number(m[1]) : null;
        hits.push({ start: m.index, end: m.index + m[0].length, id, chars, legacy: true, raw: m[0] });
      }
    }
    hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    const segs = [];
    let pos = 0;
    for (const h of hits) {
      if (h.start < pos) continue; // 與已取段重疊（舊格式被結構化記號涵蓋等）跳過
      if (h.start > pos) segs.push({ type: 'text', text: s.slice(pos, h.start) });
      segs.push({ type: 'ref', id: h.id, chars: h.chars, legacy: h.legacy, raw: h.raw });
      pos = h.end;
    }
    if (pos < s.length) segs.push({ type: 'text', text: s.slice(pos) });
    // 新指標是「記號＋舊標題」並存（模型可讀＋UI 卡片）：相鄰同 id 只留一張卡，
    // 優先結構化記號的 chars；中間只有空白的 text 段一併吃掉。
    const merged = [];
    for (const seg of segs) {
      const prev = merged[merged.length - 1];
      const prevPrev = merged[merged.length - 2];
      if (seg.type === 'ref' && prev && prev.type === 'text' && /^\s*$/.test(prev.text) &&
          prevPrev && prevPrev.type === 'ref' && prevPrev.id === seg.id) {
        if (prevPrev.chars == null) prevPrev.chars = seg.chars;
        prevPrev.raw += prev.text + seg.raw;
        merged.pop();
        continue;
      }
      merged.push(seg);
    }
    return merged.length ? merged : [{ type: 'text', text: s }];
  }
  function escapeRefHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  // UI 卡片 HTML（純字串，呼叫端仍要過 DOMPurify）：代號、字數、預覽（o.preview 截 240 字）。
  // id 不合法回空字串，寧可不渲染也不把任意文字塞進屬性。
  function refCardHtml(ref, o) {
    const id = ref && String(ref.id || '');
    if (!/^bc_\d+$/.test(id)) return '';
    const chars = ref && Number(ref.chars) > 0 ? Math.floor(Number(ref.chars)) : null;
    const preview = o && typeof o.preview === 'string' ? o.preview.slice(0, 240) : '';
    return '<span class="fa-ref-card" data-fa-ref="' + id + '" title="完整內容已暫存，用 big_content 工具分頁讀取 ' + id + '"' +
      ' style="display:inline-block;padding:2px 8px;margin:2px 0;border:1px solid rgba(128,128,128,.55);border-radius:8px;font-size:12px;line-height:1.5;vertical-align:middle;">' +
      '🗂 ' + id + (chars != null ? ' · 約 ' + chars.toLocaleString('en-US') + ' 字' : '') +
      (preview ? '<span style="display:block;opacity:.75;white-space:pre-wrap;word-break:break-word;">' + escapeRefHtml(preview) + (o.preview.length > 240 ? '…' : '') + '</span>' : '') +
      '</span>';
  }

  function defaultPointer(o) {
    const tok = formatRefToken(o);
    return (tok ? tok + ' ' : '') + '【' + (o.role || '訊息') + ' 約 ' + o.chars + ' 字，太大，未整份放進請求；完整內容暫存為 ' + o.id + '】\n' +
      '前段預覽：\n' + o.head + '\n…（用 big_content 工具分頁讀取 ' + o.id + ' 的剩餘內容）';
  }

  return {
    DEFAULTS, notice, chunkLines, requestSize, sendGuarded, OverLimitError,
    groupByChars, treeReduce, unreadRanges, mapReduce, planShrink, planProactiveShrink, writebackShrink, isRefPointer,
    scanRefIds, ensureRefTools, matchCrossChatRefs, formatCrossChatNote, injectedCrossChatIds,
    formatRefToken, parseRefTokens, splitRefSegments, refCardHtml,
  };
});
