'use strict';
/* coop_spin.js — 協作執行緒 busy-spin 偵測＋等待合成（generic，不認遊戲）。
 *
 * 背景：guest 音樂緒與主緒 coop 同 worker。音樂緒若在輪詢播放游標／旗標
 * （等 dsound 緩衝空位、等主緒設旗標），每個 slice 都燒滿預算卻不產出
 * PCM；v910 公平上限只能把傷害封頂（coop 牆鐘占比 ≤約 23%），封頂同時
 * 也餓到真正解碼。等待合成是另一槓桿：偵測到「連續多個 slice、累計牆鐘
 * 達門檻、PCM 產出為零」的執行緒，把它 park 一小段（寫既有 sleepUntil，
 * 排程器本來就跳過未到期的執行緒），讓主緒拿回牆鐘；游標在 park 期間
 * 前進，下次醒來通常就能產出 PCM。
 *
 * 誤判成本有界：真正解碼但尚未 flush PCM 的執行緒被 park 時，首次只
 * park 數 ms，產出 PCM 立刻歸零等級；連續無產出才指數加長，上限
 * maxParkMs（預設 16ms，約一個音訊緩衝週期）。任何 PCM 進展都重置。
 * 關閉：WINE_COOP_SPIN_PARK=0（排程器端判斷，本模組純邏輯）。
 *
 * 用法（每條 coop 執行緒一份狀態）：
 *   const st = createSpinState();
 *   const r = observeSpin(st, { sliceMs, pcmDelta });
 *   if (r.parkMs > 0) th.sleepUntil = Math.max(th.sleepUntil || 0, now + r.parkMs);
 */
const DEFAULTS = {
  // 累計無 PCM 產出的 slice 牆鐘達此值才判定 spin（ms）
  thresholdMs: 30,
  // 至少連續這麼多個 slice 無產出（避免單一長 slice 誤判）
  minSlices: 4,
  // 首次 park（ms），之後每次判定翻倍
  baseParkMs: 4,
  // park 上限（ms）：不超過約一個音訊緩衝週期，避免醒來太晚斷音
  maxParkMs: 16,
};

function createSpinState() {
  return { noPcmMs: 0, noPcmSlices: 0, level: 0, parks: 0, parkedMs: 0, resets: 0 };
}

/* 觀察一個 slice。sliceMs＝該 slice 牆鐘，pcmDelta＝slice 期間新增的
 * PCM 位元組（排程器以 pcm_streams stats.bytesIn 前後差取得；主緒不在
 * slice 期間執行，差值可歸因於這條執行緒）。
 * 回傳 { spin, parkMs }：spin 為真時 parkMs>0，呼叫端寫 sleepUntil。 */
function observeSpin(st, obs, opts) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  const sliceMs = Math.max(0, Number(obs && obs.sliceMs) || 0);
  const pcmDelta = Math.max(0, Number(obs && obs.pcmDelta) || 0);
  if (pcmDelta > 0) {
    if (st.level > 0 || st.noPcmSlices > 0) st.resets++;
    st.noPcmMs = 0; st.noPcmSlices = 0; st.level = 0;
    return { spin: false, parkMs: 0 };
  }
  st.noPcmMs += sliceMs;
  st.noPcmSlices++;
  if (st.noPcmMs < o.thresholdMs || st.noPcmSlices < o.minSlices) {
    return { spin: false, parkMs: 0 };
  }
  // 判定 spin：park 後重新累計（醒來再無產出才升級），避免一次判定
  // 之後每個 slice 都 park 到上限、把解碼緒餓死。
  const parkMs = Math.min(o.maxParkMs, o.baseParkMs * Math.pow(2, st.level));
  st.level++;
  st.parks++;
  st.parkedMs += parkMs;
  st.noPcmMs = 0;
  st.noPcmSlices = 0;
  return { spin: true, parkMs };
}

module.exports = { createSpinState, observeSpin, SPIN_DEFAULTS: DEFAULTS };
