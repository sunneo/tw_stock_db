// node renderer/src/chat/big_input.test.js
'use strict';
const assert = require('assert');
const B = require('./big_input.js');

let n = 0;
const itA = async (name, fn) => { await fn(); n++; console.log('ok - ' + name); };

// 假的模型：依 messages 內容計算。map 的內容第一行是 "start=<原文起點>"，之後是塊文字。
// 回傳本塊內找到的 NEEDLE-dddd，以「id@絕對位置」表示（重疊區會重複，reduce 會去重）。
function fakeCall(seen) {
  return async (messages) => {
    const text = messages.map((m) => m.content).join('\n');
    seen.push(text.length);
    if (text.startsWith('MAP\n')) {
      const body = text.slice(4);
      const start = Number(/^start=(\d+)\n/.exec(body)[1]);
      const chunkText = body.slice(body.indexOf('\n') + 1);
      const out = [];
      const re = /NEEDLE-\d{4}/g;
      let m;
      while ((m = re.exec(chunkText))) out.push(m[0] + '@' + (start + m.index));
      return out.join('\n');
    }
    // REDUCE：去重後排序
    const lines = new Set(text.slice('REDUCE\n'.length).split('\n').filter(Boolean));
    return [...lines].sort().join('\n');
  };
}

const buildMap = (c) => [{ role: 'user', content: 'MAP\nstart=' + c.start + '\n' + c.text }];
const buildReduce = (parts) => [{ role: 'user', content: 'REDUCE\n' + parts.join('\n') }];

(async () => {
  await itA('chunkLines 覆蓋全文、依行邊界切、每塊不超過 chunkChars、相鄰重疊不超過 overlapChars', () => {
    const lines = [];
    for (let i = 0; i < 3000; i++) lines.push('line ' + i + ' ' + 'x'.repeat(i % 37));
    const s = lines.join('\n') + '\n';
    const chunks = B.chunkLines(s, { chunkChars: 1000, overlapChars: 100 });
    assert.ok(chunks.length > 10);
    assert.strictEqual(chunks[0].start, 0);
    assert.strictEqual(chunks[chunks.length - 1].end, s.length);
    for (const c of chunks) {
      assert.ok(c.end - c.start <= 1000, 'chunk too big');
      assert.strictEqual(c.text, s.slice(c.start, c.end));
      // 行邊界：塊起點前一字是換行（或塊從 0 開始）
      if (c.start > 0) assert.strictEqual(s[c.start - 1], '\n');
    }
    for (let i = 1; i < chunks.length; i++) {
      assert.ok(chunks[i].start > chunks[i - 1].start, 'no progress');
      assert.ok(chunks[i].start <= chunks[i - 1].end, 'gap between chunks');
      assert.ok(chunks[i - 1].end - chunks[i].start <= 100, 'overlap too large');
    }
  });

  await itA('chunkLines 硬切超長單行，仍然覆蓋全文', () => {
    const s = 'a'.repeat(5000);
    const chunks = B.chunkLines(s, { chunkChars: 1000, overlapChars: 0 });
    assert.strictEqual(chunks.length, 5);
    assert.strictEqual(chunks.map((c) => c.text).join(''), s);
  });

  await itA('推回訊息寫出大小、上限、截斷會丟什麼、請改用的工具', () => {
    const t = B.notice({ name: 'big.log', size: 50000000, limit: 60000, losesIfCut: '後半段的錯誤紀錄', tool: 'result_page' });
    assert.ok(t.includes('50000000'));
    assert.ok(t.includes('60000'));
    assert.ok(t.includes('後半段的錯誤紀錄'));
    assert.ok(t.includes('result_page'));
    assert.ok(!/截斷了|已截斷/.test(t.split('\n')[0]), 'notice must not claim it was cut');
  });

  await itA('sendGuarded：超過上限不呼叫 call，拋 OVER_LIMIT', async () => {
    let called = false;
    const call = async () => { called = true; return 'x'; };
    const big = [{ role: 'user', content: 'y'.repeat(70000) }];
    await assert.rejects(() => Promise.resolve().then(() => B.sendGuarded(call, big, { requestMaxChars: 60000 })), (e) => e.code === 'OVER_LIMIT' && e.size === 70000 && e.limit === 60000);
    assert.strictEqual(called, false);
    const ok = await B.sendGuarded(call, [{ role: 'user', content: 'z' }], { requestMaxChars: 60000 });
    assert.strictEqual(ok, 'x');
    assert.strictEqual(called, true);
  });

  await itA('mapReduce 200k 字輸入：每個送出的請求都 ≤ requestMaxChars', async () => {
    const lines = [];
    for (let i = 0; i < 4000; i++) lines.push('row ' + i + ' ' + 'p'.repeat(40) + (i === 3333 ? ' NEEDLE-3333' : ''));
    const s = lines.join('\n');
    const seen = [];
    const r = await B.mapReduce(s, { buildMap, buildReduce, call: fakeCall(seen), requestMaxChars: 60000, chunkChars: 12000 });
    assert.strictEqual(r.complete, true);
    assert.ok(r.value.includes('NEEDLE-3333@'));
    assert.ok(seen.length > 0 && Math.max(...seen) <= 60000, 'a request was over the limit: ' + Math.max(...seen));
  });

  await itA('50 MB 輸入：所有 NEEDLE 都找到（含跨塊邊界）、complete=true', async () => {
    // 產生約 50 MB：每行約 100 字
    const line = 'x'.repeat(92);
    const N = 540000; // 540k 行 × 93 字（含換行）≈ 50.2 MB
    const rows = new Array(N);
    for (let i = 0; i < N; i++) rows[i] = line;
    // 先切塊，決定需要的 needle 位置（放在塊的邊界附近，會跨塊）與一般位置
    const probe = B.chunkLines(rows.join('\n'), { chunkChars: 12000, overlapChars: 400 });
    const expected = [];
    const pick = [];
    for (let k = 1; k < probe.length; k += Math.floor(probe.length / 15)) pick.push(k);
    // 每個被選到的邊界，放一個 needle 落在 「上一塊尾」與「本塊頭」的重疊區
    const text = rows.join('\n');
    const pieces = [];
    let last = 0;
    const ids = [];
    let id = 0;
    for (const k of pick) {
      const boundary = probe[k].start; // 下一塊起點
      const at = boundary - 20; // 位於重疊區內，會同時出現在兩塊
      ids.push({ at, name: 'NEEDLE-' + String(id++).padStart(4, '0') });
    }
    // 額外放幾個普通位置
    for (const q of [0, 1234567, 49000000, text.length - 40]) ids.push({ at: q, name: 'NEEDLE-' + String(id++).padStart(4, '0') });
    ids.sort((a, b) => a.at - b.at);
    // 組出含 needle 的全文（needle 覆蓋原本的字元，長度不變）
    const arr = [];
    let cur = 0;
    for (const nd of ids) {
      if (nd.at < cur) continue;
      arr.push(text.slice(cur, nd.at), nd.name);
      cur = nd.at + nd.name.length;
      expected.push(nd.name);
    }
    arr.push(text.slice(cur));
    const big = arr.join('');
    assert.ok(big.length >= 49000000 && big.length <= 52000000, 'size ' + big.length);

    const seen = [];
    const t0 = Date.now();
    const r = await B.mapReduce(big, { buildMap, buildReduce, call: fakeCall(seen), requestMaxChars: 60000, chunkChars: 12000, overlapChars: 400, concurrency: 4 });
    const found = new Set(r.value.split('\n').filter(Boolean).map((x) => x.split('@')[0]));
    assert.strictEqual(r.complete, true, 'complete=' + r.complete + ' errors=' + JSON.stringify(r.errors));
    assert.deepStrictEqual(r.unread_ranges, []);
    for (const e of expected) assert.ok(found.has(e), 'missing ' + e);
    assert.strictEqual(found.size, expected.length, 'unexpected extras');
    assert.ok(Math.max(...seen) <= 60000, 'a request was over the limit');
    console.log('   (50 MB: ' + (Date.now() - t0) + ' ms, ' + r.calls + ' map calls, ' + expected.length + ' needles)');
  });

  await itA('預算停止 → complete=false、列出未讀範圍；用 resume 續跑只做剩下的塊', async () => {
    const lines = [];
    for (let i = 0; i < 2000; i++) lines.push('row ' + i + (i % 500 === 7 ? ' NEEDLE-' + String(i % 10000).padStart(4, '0') : '') + ' ' + 'q'.repeat(30));
    const s = lines.join('\n');
    const opts = { buildMap, buildReduce, requestMaxChars: 60000, chunkChars: 2000, overlapChars: 50, concurrency: 1 };
    const total = B.chunkLines(s, opts).length;
    assert.ok(total > 6);

    const seen1 = [];
    const r1 = await B.mapReduce(s, Object.assign({ call: fakeCall(seen1), budget: { maxCalls: 2 } }, opts));
    assert.strictEqual(r1.complete, false);
    assert.strictEqual(r1.value, null);
    assert.strictEqual(r1.stopped, true);
    assert.strictEqual(r1.calls, 2);
    assert.ok(r1.unread_ranges.length >= 1);
    assert.strictEqual(seen1.length, 2);

    let maps2 = 0;
    const countMap = (c) => { maps2++; return buildMap(c); };
    const seen2 = [];
    const r2 = await B.mapReduce(s, Object.assign({ call: fakeCall(seen2), resume: r1.resume }, opts, { buildMap: countMap }));
    assert.strictEqual(r2.complete, true, JSON.stringify(r2.errors));
    assert.strictEqual(maps2, total - 2, 'resume must not redo finished chunks');

    // 續跑的結果與一次讀完相同
    const seenAll = [];
    const rAll = await B.mapReduce(s, Object.assign({ call: fakeCall(seenAll) }, opts));
    assert.strictEqual(r2.value, rAll.value);
  });

  await itA('單次請求超限的塊記入 errors，不送出，complete=false', async () => {
    const s = 'a'.repeat(3000) + '\n' + 'b'.repeat(3000);
    const seen = [];
    const r = await B.mapReduce(s, {
      buildMap: (c) => [{ role: 'user', content: 'MAP\n' + c.text + 'x'.repeat(100) }],
      buildReduce, call: fakeCall(seen), requestMaxChars: 3050, chunkChars: 3000, overlapChars: 0,
    });
    assert.strictEqual(r.complete, false);
    assert.ok(Object.values(r.errors).some((e) => e === 'OVER_LIMIT'));
    assert.ok(seen.every((x) => x <= 3050));
  });

  await itA('treeReduce 多輪合併後得到一份，且各次請求都在上限內', async () => {
    const parts = [];
    for (let i = 0; i < 200; i++) parts.push('item' + i + ' ' + 'k'.repeat(300));
    const seen = [];
    const v = await B.treeReduce(parts, {
      buildReduce: (g) => [{ role: 'user', content: 'REDUCE\n' + g.join('\n') }],
      // 假的 reduce：每次只回短摘要（真實的 reduce 也應該縮小內容）
      call: async (m) => {
        seen.push(m[0].content.length);
        const lines = m[0].content.split('\n').slice(1);
        return 'n=' + lines.length + ' ' + lines[0].slice(0, 12);
      },
      groupChars: 3000, requestMaxChars: 60000,
    });
    assert.ok(v.startsWith('n='), v);
    assert.ok(seen.length > 1);
    assert.ok(seen.every((x) => x <= 60000));
  });

  await itA('treeReduce：無法縮小時直接拋錯（不無限迴圈）', async () => {
    const parts = [];
    for (let i = 0; i < 3; i++) parts.push('p' + i + 'z'.repeat(5000));
    let called = 0;
    await assert.rejects(() => B.treeReduce(parts, {
      buildReduce: (g) => [{ role: 'user', content: g.join('\n') }],
      call: async () => { called++; return 'x'; },
      groupChars: 3000, requestMaxChars: 60000,
    }), /無法縮小/);
    assert.strictEqual(called, 0);
  });

  await itA('planShrink：最大的非 system 訊息先移出成指標，system 不動，輸入不被修改，移出內容有暫存', () => {
    const msgs = [
      { role: 'system', content: 'S'.repeat(5000) },
      { role: 'user', content: 'u'.repeat(30000) },
      { role: 'tool', content: 't'.repeat(20000) },
      { role: 'user', content: 'small' },
    ];
    const before = JSON.stringify(msgs);
    const stashed = {};
    let k = 0;
    const plan = B.planShrink(msgs, {
      requestMaxChars: 30000, headChars: 100,
      stash: (text, label) => { const id = 'bc_' + (++k); stashed[id] = { text, label }; return id; },
    });
    assert.strictEqual(JSON.stringify(msgs), before, 'input must not be mutated');
    assert.strictEqual(plan.fits, true);
    assert.ok(plan.size <= 30000);
    assert.strictEqual(plan.messages[0].content, msgs[0].content, 'system must stay whole');
    assert.strictEqual(plan.shrunk[0].index, 1, 'largest first');
    assert.strictEqual(stashed[plan.shrunk[0].id].text.length, 30000);
    assert.ok(plan.messages[1].content.includes(plan.shrunk[0].id));
    assert.ok(plan.messages[1].content.includes('big_content'));
    assert.ok(plan.messages[1].content.length < 2000);
  });

  await itA('planShrink：只剩 system 仍超限 → fits=false（呼叫端必須推回）', () => {
    const msgs = [{ role: 'system', content: 'S'.repeat(70000) }];
    const plan = B.planShrink(msgs, { requestMaxChars: 60000, stash: () => 'bc_x' });
    assert.strictEqual(plan.fits, false);
    assert.strictEqual(plan.shrunk.length, 0);
  });

  await itA('planShrink 歷史累積：舊的工具結果先變指標，最近 4 則保留原樣，user 與 system 不動', () => {
    // 20 則工具結果各 9000 字（合計 180000，遠超 60000）；最前面的 user、system 各一則
    const msgs = [{ role: 'system', content: 'S'.repeat(500) }, { role: 'user', content: '問題' }];
    for (let i = 0; i < 20; i++) msgs.push({ role: 'tool', tool_call_id: 'c' + i, content: String(i).padStart(2, '0') + '|' + 'x'.repeat(8990) });
    const before = JSON.stringify(msgs);
    let k = 0; const stashed = {};
    const plan = B.planShrink(msgs, {
      requestMaxChars: 60000, headChars: 50,
      stash: (text, label) => { const id = 'bc_' + (++k); stashed[id] = text; return id; },
    });
    assert.strictEqual(JSON.stringify(msgs), before, 'input must not be mutated');
    assert.strictEqual(plan.fits, true);
    assert.ok(plan.size <= 60000);
    assert.strictEqual(plan.messages[0].content, msgs[0].content, 'system whole');
    assert.strictEqual(plan.messages[1].content, '問題', 'user whole');
    // 最舊的先處理：第一則工具結果一定是指標，最後四則（index 17–20 的工具）完整
    const toolIdx = plan.messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
    assert.ok(plan.messages[toolIdx[0]].content.includes('big_content'), 'oldest tool result is a pointer');
    for (const i of toolIdx.slice(-4)) assert.strictEqual(plan.messages[i].content, msgs[i].content, 'recent tool kept whole');
    // 指標對應的完整內容都在暫存裡
    assert.strictEqual(stashed[plan.shrunk[0].id], msgs[toolIdx[0]].content);
    // 工具結果的 tool_call_id 不能丟（否則 API 回 400）
    assert.strictEqual(plan.messages[toolIdx[0]].tool_call_id, 'c0');
  });

  await itA('planShrink 歷史累積：未超限時什麼都不動；沒有暫存函式仍超限時 keepRecentTools 可調', () => {
    const small = [{ role: 'tool', content: 'a' }, { role: 'tool', content: 'b' }];
    const p0 = B.planShrink(small, { requestMaxChars: 60000, stash: () => 'bc_z' });
    assert.strictEqual(p0.shrunk.length, 0);
    const big = [{ role: 'tool', content: 'a'.repeat(40000) }, { role: 'tool', content: 'b'.repeat(40000) }];
    const p1 = B.planShrink(big, { requestMaxChars: 60000, keepRecentTools: 0, stash: () => 'bc_q' });
    assert.strictEqual(p1.fits, true);
    assert.strictEqual(p1.shrunk.length, 1, 'only the oldest needed');
  });


  await itA('planProactiveShrink：舊工具結果合計超 8k 就主動換指標，不等 60k；最近 4 則與 user 不動', () => {
    const msgs = [{ role: 'system', content: 'S'.repeat(500) }, { role: 'user', content: '問題' }];
    for (let i = 0; i < 8; i++) msgs.push({ role: 'tool', tool_call_id: 'c' + i, content: 'T' + i + '|' + 'x'.repeat(3000) });
    const before = JSON.stringify(msgs);
    let k = 0; const stashed = {};
    const plan = B.planProactiveShrink(msgs, { stash: (text) => { const id = 'bc_' + (++k); stashed[id] = text; return id; } });
    assert.strictEqual(JSON.stringify(msgs), before, 'input must not be mutated');
    assert.ok(plan.shrunk.length >= 1, 'shrunk some old tool results');
    assert.ok(plan.oldToolChars <= 8000, 'old tool total back within budget: ' + plan.oldToolChars);
    assert.strictEqual(plan.messages[1].content, '問題', 'user whole');
    const toolIdx = plan.messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
    for (const i of toolIdx.slice(-4)) assert.strictEqual(plan.messages[i].content, msgs[i].content, 'recent tool kept whole');
    assert.ok(plan.messages[toolIdx[0]].content.includes('big_content'), 'oldest is pointer');
    assert.strictEqual(plan.messages[toolIdx[0]].tool_call_id, 'c0', 'tool_call_id kept');
    assert.strictEqual(stashed[plan.shrunk[0].id], msgs[toolIdx[0]].content, 'original stashed verbatim');
    // 冪等：對瘦身後的訊息再跑一次，不再 stash（指標不重複暫存）
    let k2 = 0;
    const plan2 = B.planProactiveShrink(plan.messages, { stash: () => 'bc_' + (100 + (++k2)) });
    assert.strictEqual(plan2.shrunk.length, 0, 'idempotent');
    assert.strictEqual(k2, 0, 'no re-stash');
  });

  await itA('planProactiveShrink：未超門檻／太短／stash 失敗都不換（不留懸空指標）', () => {
    const small = [{ role: 'tool', content: 'a'.repeat(2000) }, { role: 'tool', content: 'b'.repeat(2000) },
      { role: 'tool', content: 'c' }, { role: 'tool', content: 'd' }, { role: 'tool', content: 'e' }, { role: 'tool', content: 'f' }];
    let called = 0;
    const p0 = B.planProactiveShrink(small, { stash: () => { called++; return 'bc_1'; } });
    assert.strictEqual(p0.shrunk.length, 0); assert.strictEqual(called, 0);
    const big = [];
    for (let i = 0; i < 6; i++) big.push({ role: 'tool', content: 'y'.repeat(5000) });
    const p1 = B.planProactiveShrink(big, { keepRecentTools: 0, stash: () => null });
    assert.strictEqual(p1.shrunk.length, 0, 'stash failure keeps original');
    assert.strictEqual(p1.messages[0].content.length, 5000);
    const p2 = B.planProactiveShrink(big, { keepRecentTools: 0 }); // 無 stash
    assert.strictEqual(p2.shrunk.length, 0);
  });

  await itA('writebackShrink：依 role+content 配對回寫 host.messages，相同內容依序配、_faRef 不可枚舉、找不到跳過', () => {
    const dup = 'D'.repeat(4000);
    const host = [
      { role: 'user', content: 'hi' },
      { role: 'tool', tool_call_id: 'a', content: dup },
      { role: 'tool', tool_call_id: 'b', content: dup },
      { role: 'tool', tool_call_id: 'c', content: 'z'.repeat(4000) },
      { role: 'tool', tool_call_id: 'd', content: 'r1' },
      { role: 'tool', tool_call_id: 'e', content: 'r2' },
      { role: 'tool', tool_call_id: 'f', content: 'r3' },
      { role: 'tool', tool_call_id: 'g', content: 'r4' },
    ];
    const req = host.map((m) => Object.assign({}, m));
    let k = 0;
    const plan = B.planProactiveShrink(req, { oldToolBudgetChars: 1000, stash: () => 'bc_' + (++k) });
    assert.strictEqual(plan.shrunk.length, 3);
    const n = B.writebackShrink(host, req, plan);
    assert.strictEqual(n, 3);
    assert.ok(host[1].content.includes('bc_1') && host[2].content.includes('bc_2'), 'duplicates matched in order');
    assert.strictEqual(host[1]._faRef, 'bc_1');
    assert.ok(!JSON.stringify(host).includes('_faRef'), '_faRef not serialized');
    assert.strictEqual(host[0].content, 'hi');
    // 再跑一輪：host 已是指標，不再 stash
    let k2 = 0;
    const plan2 = B.planProactiveShrink(host.map((m) => Object.assign({}, m)), { oldToolBudgetChars: 1000, stash: () => 'bc_' + (50 + (++k2)) });
    assert.strictEqual(plan2.shrunk.length, 0); assert.strictEqual(k2, 0);
    // host 對不上（內容已被改）→ 跳過不亂改
    const host2 = [{ role: 'tool', content: 'different' }];
    assert.strictEqual(B.writebackShrink(host2, req, plan), 0);
    assert.strictEqual(host2[0].content, 'different');
  });

  await itA('scanRefIds：掃 bc_N 指標，去重保序；system 不掃、識別字不誤判', () => {
    assert.deepStrictEqual(B.scanRefIds('用 big_content 讀 bc_3，再讀 bc_10，bc_3 重複'), ['bc_3', 'bc_10']);
    assert.deepStrictEqual(B.scanRefIds('xbc_1 bc_1x abc_2 bc_'), []);
    assert.deepStrictEqual(B.scanRefIds([
      { role: 'system', content: '範例 bc_99 不要掃' },
      { role: 'user', content: '請讀 bc_7' },
      { role: 'tool', content: [{ type: 'text', text: '指標 bc_8' }] },
      { role: 'tool', content: '原文', _faRef: 'bc_9' },
      { role: 'assistant', content: null },
    ]), ['bc_7', 'bc_8', 'bc_9']);
    assert.deepStrictEqual(B.scanRefIds(null), []);
    assert.deepStrictEqual(B.scanRefIds('沒有指標'), []);
  });

  await itA('ensureRefTools：有指標才補 big_content，不改輸入、已在清單不重複、工具不存在不補', () => {
    const msgs = [{ role: 'tool', content: '【暫存為 bc_5】用 big_content 分頁讀取 bc_5' }];
    const base = ['fs_read_file'];
    const r = B.ensureRefTools(base, msgs);
    assert.deepStrictEqual(r.toolNames, ['fs_read_file', 'big_content']);
    assert.deepStrictEqual(r.added, ['big_content']);
    assert.deepStrictEqual(r.refs, ['bc_5']);
    assert.deepStrictEqual(base, ['fs_read_file'], 'input not mutated');
    const r2 = B.ensureRefTools(r.toolNames, msgs);
    assert.deepStrictEqual(r2.added, []); assert.strictEqual(r2.toolNames.length, 2);
    const r3 = B.ensureRefTools(base, [{ role: 'user', content: '你好' }]);
    assert.deepStrictEqual(r3.added, []); assert.deepStrictEqual(r3.toolNames, base);
    const r4 = B.ensureRefTools(base, msgs, { available: false });
    assert.deepStrictEqual(r4.added, []);
    // 子agent prompt 是純字串也要能掃
    const r5 = B.ensureRefTools([], '任務：分析 bc_12 的內容');
    assert.deepStrictEqual(r5.toolNames, ['big_content']);
  });


  await itA('matchCrossChatRefs：標題/關鍵詞命中舊對話才注入其 bc_N 清單，不誤判', () => {
    const chats = [
      { id: 'c_cur', title: 'WinQuake 幀時間量測', updatedAt: 300 },
      { id: 'c_old', title: 'WinQuake 幀時間量測與 x87 優化', summary: '幀間隔 0.585 秒', updatedAt: 200 },
      { id: 'c_new', title: '新對話', updatedAt: 250 },
      { id: 'c_cook', title: '晚餐食譜討論', updatedAt: 100 },
      { id: 'c_noref', title: 'Diablo 解包首跑紀錄', updatedAt: 150 },
    ];
    const stashList = [
      { id: 'bc_1', label: 'quake sampler 輸出', chars: 50000, createdAt: 10, chatId: 'c_old' },
      { id: 'bc_2', label: 'x87 差分測試', chars: 3000, createdAt: 20, chatId: 'c_old' },
      { id: 'bc_3', label: '目前對話的', chars: 100, createdAt: 30, chatId: 'c_cur' },
      { id: 'bc_4', label: '食譜全文', chars: 2000, createdAt: 40, chatId: 'c_cook' },
      { id: 'bc_5', label: '無主', chars: 10, createdAt: 50, chatId: null },
    ];
    // 關鍵詞命中（winquake＋幀時/時間）：只回舊對話，排除目前對話
    const hits = B.matchCrossChatRefs({ text: '上次 WinQuake 幀時間量測的結果還在嗎？', chats, stashList, currentChatId: 'c_cur' });
    assert.strictEqual(hits.length, 1);
    assert.strictEqual(hits[0].chatId, 'c_old');
    assert.deepStrictEqual(hits[0].refs.map((r) => r.id), ['bc_1', 'bc_2']);
    assert.strictEqual(hits[0].totalRefs, 2);
    // 標題整串命中
    const exact = B.matchCrossChatRefs({ text: '繼續「晚餐食譜討論」那個', chats, stashList, currentChatId: 'c_cur' });
    assert.deepStrictEqual(exact.map((h) => h.chatId), ['c_cook']);
    // 不相關話題不注入；沒有 stash 指標的對話（Diablo）不注入
    assert.deepStrictEqual(B.matchCrossChatRefs({ text: '今天天氣如何', chats, stashList, currentChatId: 'c_cur' }), []);
    assert.deepStrictEqual(B.matchCrossChatRefs({ text: 'Diablo 解包首跑紀錄給我看', chats, stashList, currentChatId: 'c_cur' }), []);
    // 已注入過的排除（去重）
    assert.deepStrictEqual(B.matchCrossChatRefs({ text: 'WinQuake 幀時間量測', chats, stashList, currentChatId: 'c_cur', excludeChatIds: ['c_old'] }), []);
    // 弱重疊（只中一個 bigram）不注入
    assert.deepStrictEqual(B.matchCrossChatRefs({ text: '時間過得真快', chats, stashList, currentChatId: 'c_cur' }), []);
    // refs 上限：取最新 N 筆、呈現時依時間序，totalRefs 記總數
    const many = Array.from({ length: 8 }, (_, i) => ({ id: 'bc_' + (10 + i), label: 'L' + i, chars: i, createdAt: i, chatId: 'c_old' }));
    const capped = B.matchCrossChatRefs({ text: 'WinQuake 幀時間量測與 x87 優化', chats, stashList: many, currentChatId: 'c_cur', maxRefsPerChat: 3 });
    assert.deepStrictEqual(capped[0].refs.map((r) => r.id), ['bc_15', 'bc_16', 'bc_17']);
    assert.strictEqual(capped[0].totalRefs, 8);
    // 壞輸入不炸
    assert.deepStrictEqual(B.matchCrossChatRefs(null), []);
    assert.deepStrictEqual(B.matchCrossChatRefs({ text: '', chats, stashList }), []);
  });

  await itA('formatCrossChatNote/injectedCrossChatIds：標記可去重掃描、含指標與摘要', () => {
    const note = B.formatCrossChatNote([{
      chatId: 'c_old', title: 'WinQuake 幀時間量測', summary: '幀間隔 0.585 秒', totalRefs: 7,
      refs: [{ id: 'bc_1', label: 'sampler 輸出', chars: 50000 }, { id: 'bc_2', label: '', chars: 0 }],
    }]);
    assert.ok(note.startsWith('[跨對話參照 chat=c_old]'));
    assert.ok(note.includes('bc_1') && note.includes('sampler 輸出') && note.includes('50000'));
    assert.ok(note.includes('幀間隔 0.585 秒'));
    assert.ok(note.includes('另有 5 筆'));
    assert.ok(note.includes('big_content'));
    assert.strictEqual(B.formatCrossChatNote([]), '');
    const ids = B.injectedCrossChatIds([
      { role: 'system', content: note },
      { role: 'user', content: '[跨對話參照 chat=fake] 使用者貼的不算' },
      { role: 'system', content: '一般 system' },
    ]);
    assert.deepStrictEqual(ids, ['c_old']);
    // 注入的 system 訊息裡的 bc_N 能被 scanRefIds 以字串形式掃到（工具注入靠這個）
    assert.deepStrictEqual(B.scanRefIds(note), ['bc_1', 'bc_2']);
  });


  await itA('formatRefToken/parseRefTokens：結構化記號往返、壞 id 不產生', () => {
    assert.strictEqual(B.formatRefToken({ id: 'bc_12', chars: 34567 }), '[[fa-ref:bc_12 chars=34567]]');
    assert.strictEqual(B.formatRefToken({ id: 'bc_12' }), '[[fa-ref:bc_12]]');
    assert.strictEqual(B.formatRefToken({ id: 'evil', chars: 1 }), '');
    assert.strictEqual(B.formatRefToken(null), '');
    const toks = B.parseRefTokens('前 [[fa-ref:bc_3 chars=10]] 中 [[fa-ref:bc_4]] 後 [[fa-ref:xx_1]]');
    assert.deepStrictEqual(toks.map((t) => [t.id, t.chars]), [['bc_3', 10], ['bc_4', null]]);
    assert.deepStrictEqual(B.parseRefTokens(null), []);
    // 記號裡的 bc_N 仍被 scanRefIds 掃到（工具注入不因新格式失效）
    assert.deepStrictEqual(B.scanRefIds('[[fa-ref:bc_12 chars=34567]] 說明'), ['bc_12']);
  });

  await itA('splitRefSegments：結構化＋舊純文字指標都切成 ref 段、散文 bc_N 不是卡片', () => {
    const segs = B.splitRefSegments('前 [[fa-ref:bc_3 chars=10]] 中【tool 約 5000 字，太大，未整份放進請求；完整內容暫存為 bc_9】\n前段預覽：\nabc');
    assert.deepStrictEqual(segs.map((x) => x.type), ['text', 'ref', 'text', 'ref', 'text']);
    assert.strictEqual(segs[1].legacy, false);
    assert.deepStrictEqual([segs[3].id, segs[3].chars, segs[3].legacy], ['bc_9', 5000, true]);
    // _truncate 舊句式
    const t = B.splitRefSegments('開頭…[內容很大（9000字元）。完整內容已暫存，代號 bc_7。big_content 工具…]');
    assert.deepStrictEqual(t.filter((x) => x.type === 'ref').map((x) => x.id), ['bc_7']);
    // 散文提到 bc_N 不切卡；無指標整段 text；拼回 raw/text 等於原文
    assert.deepStrictEqual(B.splitRefSegments('散文提到 bc_3 不是卡片'), [{ type: 'text', text: '散文提到 bc_3 不是卡片' }]);
    const orig = 'a [[fa-ref:bc_1 chars=2]] b【x 約 3 字；完整內容暫存為 bc_2】c';
    assert.strictEqual(B.splitRefSegments(orig).map((x) => x.type === 'ref' ? x.raw : x.text).join(''), orig);
    assert.deepStrictEqual(B.splitRefSegments(''), []);
    assert.deepStrictEqual(B.splitRefSegments(null), []);
  });

  await itA('defaultPointer 新格式：記號＋舊標題只切一張卡、isRefPointer/scan 相容', async () => {
    const msgs = [];
    for (let i = 0; i < 10; i++) msgs.push({ role: 'tool', content: '結果' + i + ' ' + 'x'.repeat(3000) });
    let seq = 0;
    const plan = B.planProactiveShrink(msgs, { stash: () => 'bc_' + (++seq) });
    assert.ok(plan.shrunk.length >= 1);
    const ptr = plan.messages[plan.shrunk[0].index].content;
    assert.ok(ptr.startsWith('[[fa-ref:bc_1 chars='));
    assert.ok(B.isRefPointer(ptr));
    assert.deepStrictEqual(B.scanRefIds([{ role: 'tool', content: ptr }]), ['bc_1']);
    const refs = B.splitRefSegments(ptr).filter((x) => x.type === 'ref');
    assert.strictEqual(refs.length, 1);
    assert.strictEqual(refs[0].id, 'bc_1');
    assert.ok(refs[0].chars > 3000);
  });

  await itA('refCardHtml：卡片含代號/字數/預覽且跳脫、壞 id 不渲染', () => {
    const html = B.refCardHtml({ id: 'bc_3', chars: 12345 }, { preview: '<script>alert(1)</script>' });
    assert.ok(html.includes('data-fa-ref="bc_3"'));
    assert.ok(html.includes('12,345'));
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.strictEqual(B.refCardHtml({ id: 'x" onmouseover="evil' }), '');
    assert.ok(!B.refCardHtml({ id: 'bc_3', chars: null }).includes('約'));
    const long = B.refCardHtml({ id: 'bc_3' }, { preview: 'y'.repeat(500) });
    assert.ok(long.length < 900);
  });

  console.log('\n' + n + ' tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
