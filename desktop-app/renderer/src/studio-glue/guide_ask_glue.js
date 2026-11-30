// AI 助理的 AI 注入點（FA 內聯到工作室檢視器，接在引導核心之後）：window.FaGuideAskAI(prompt)。
// 送到 FA 主行程的 POST /api/guided/ask（見 renderer/src/floating-assistant.js 的 _guideAsk）。模式取自對話框的「送出方式」單選：
// 勾「線上」才是 online，否則 offline。回傳文字；失敗（沒有模型、沒有金鑰、逾時）就 reject，核心會退回規則判斷並說明。
(function () {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    window.FaGuideAskAI = function (prompt) {
        var on = document.getElementById('gdAIOn');
        var mode = on && on.checked ? 'online' : 'offline';
        return fetch('http://mock.local/api/guided/ask', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ prompt: String(prompt == null ? '' : prompt), mode: mode })
        }).then(function (r) { return r.json(); }).then(function (j) {
            if (!j || !j.ok || typeof j.text !== 'string') throw new Error((j && j.error) || 'AI 沒有回應');
            return j.text;
        });
    };
})();
