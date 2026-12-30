// 送出佇列（純函式，不碰 DOM、不做 I/O、不呼叫模型）。
// 使用者要求（2026-12-29）：AI 還在跑的時候可以一直送出需求，排在後面依序執行，
// 不用等現在的完成；Send Now＝停止目前的回應、這一則插到佇列最前面立刻送，
// 後面原本排隊的保留、不清空。
//
// 這個模組只管佇列本身的順序與判斷，執行（真的送出）由 floating-assistant.js 負責：
//   createQueue() → { items, enqueue, enqueueFront, dequeue, peek, cancel, clear, size, list }
//   snapshotItem({ id, text, attachments, mentionHint, armedSkill, rgTarget, mode, at })
//     → 佇列項目。文字與附件清單在入列當下固定：之後輸入框再加的附件不會被這一則偷走，
//       這一則的附件也不會因為後來的送出而消失。附件物件本身保留參照，
//       上傳中的附件完成後 status 會更新，執行時讀得到。
//   decide({ busy, waitingAnswer, mode }) → 'run' | 'queue' | 'now' | 'answer'
//     busy＝這個對話有工作進行中；waitingAnswer＝目前這一輪在等使用者回答
//     （選擇題卡片／可補充的表單），這時打字是「回答」，不能排到佇列後面，
//     不然會死鎖（等回答的那一輪永遠等不到，佇列也永遠輪不到）。
//     mode='now'（Send Now）忙碌時回 'now'：呼叫端先停目前的工作、把項目插到最前面。
//   preview(item, maxChars) → 佇列清單上顯示的一行摘要。
//
// 嵌入時用 new Function('module', SRC) 載入，不能 require。
(function (root) {
  'use strict';

  function snapshotItem(input) {
    var o = input || {};
    return {
      id: o.id != null ? String(o.id) : '',
      text: String(o.text == null ? '' : o.text),
      attachments: Array.isArray(o.attachments) ? o.attachments.slice() : [],
      mentionHint: String(o.mentionHint || ''),
      armedSkill: o.armedSkill ? Object.assign({}, o.armedSkill) : null,
      rgTarget: o.rgTarget != null ? o.rgTarget : null,
      mode: o.mode === 'now' ? 'now' : 'queue',
      at: typeof o.at === 'number' ? o.at : 0,
    };
  }

  function createQueue() {
    var items = [];
    return {
      items: items,
      enqueue: function (item) { items.push(item); return item; },
      // Send Now：插到最前面，原本排隊的依序往後，不清空。
      enqueueFront: function (item) { items.unshift(item); return item; },
      dequeue: function () { return items.length ? items.shift() : null; },
      peek: function () { return items.length ? items[0] : null; },
      cancel: function (id) {
        var k = String(id);
        for (var i = 0; i < items.length; i++) {
          if (String(items[i].id) === k) { items.splice(i, 1); return true; }
        }
        return false;
      },
      clear: function () { var n = items.length; items.length = 0; return n; },
      size: function () { return items.length; },
      list: function () { return items.slice(); },
    };
  }

  function decide(state) {
    var s = state || {};
    if (s.mode === 'now') return s.busy ? 'now' : 'run';
    if (s.waitingAnswer) return 'answer';
    return s.busy ? 'queue' : 'run';
  }

  function preview(item, maxChars) {
    var max = typeof maxChars === 'number' && maxChars > 0 ? maxChars : 60;
    var text = String((item && item.text) || '').replace(/\s+/g, ' ').trim();
    var n = item && Array.isArray(item.attachments) ? item.attachments.length : 0;
    var label = text || (n ? '（只有附件）' : '（空白）');
    if (label.length > max) label = label.slice(0, max) + '…';
    if (n) label += ' 📎×' + n;
    if (item && item.mode === 'now') label = '⏩ ' + label;
    return label;
  }

  var api = { createQueue: createQueue, snapshotItem: snapshotItem, decide: decide, preview: preview };
  if (typeof module === 'object' && module.exports) { module.exports = api; } else { root.AiSendQueue = api; }
}(typeof self !== 'undefined' ? self : this));
