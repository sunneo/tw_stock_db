'use strict';
// 一句話訓練的輸入輸出橋樑（第一步）：純資料規格＋執行器。不替任何遊戲或模擬器預先寫轉接；
// 轉接（adapter）依規格與範例接上。規格與執行器都沒有 DOM、沒有檔案、沒有網路。
//
// 規格（純資料）：
//   id            字串
//   observation   { kind, fields }   觀察：程式每一影格回傳什麼
//   action        { kind, fields }   動作：訓練或使用者每一步送什麼
//   kind          text | image | audio | keys | command（型態；只是標籤，欄位才是真的約束）
//   fields        [{ name, type, choices? }]，type：text | number | boolean | list | grid | key | bytes
//   reset         { seedField }      重置要的種子欄位（同種子同結果）
//   score         { field }          分數欄位（觀察裡的數字）
//   end           { field }          結束旗標欄位（觀察裡的布林）
//   save          true｜false        是否支援存讀檔（支援就要有 adapter.save／adapter.load）
//   consent       { emergencyStop: true, realRequiresYes: true }  控制真實程式的安全條件（一律必填）
//
// 轉接（adapter）介面：reset(seed) → observation；step(action) → { observation, end?, score? }（end／score 可省，以觀察欄位為準）；
//   可選 save() → 可 JSON 化的狀態；load(state) → 還原；可選 real:true（表示控制真實程式，需要明確同意才會接上）。

const KINDS = ['text', 'image', 'audio', 'keys', 'command'];
const TYPES = ['text', 'number', 'boolean', 'list', 'grid', 'key', 'bytes'];

function validateSpec(spec) {
    const errs = [];
    if (!spec || typeof spec !== 'object') return ['規格必須是物件'];
    if (typeof spec.id !== 'string' || !spec.id) errs.push('缺 id');
    for (const side of ['observation', 'action']) {
        const s = spec[side];
        if (!s || !KINDS.includes(s.kind)) { errs.push(side + '.kind 必須是 ' + KINDS.join('、')); continue; }
        if (!Array.isArray(s.fields) || !s.fields.length) { errs.push(side + '.fields 至少要有一個欄位'); continue; }
        const names = new Set();
        for (const f of s.fields) {
            if (!f || typeof f.name !== 'string' || !f.name) { errs.push(side + ' 有欄位沒有名稱'); continue; }
            if (names.has(f.name)) errs.push(side + ' 欄位名重複：' + f.name);
            names.add(f.name);
            if (!TYPES.includes(f.type)) errs.push(side + '.' + f.name + ' 的型態必須是 ' + TYPES.join('、'));
            if (f.type === 'key' && !(Array.isArray(f.choices) && f.choices.length)) errs.push(side + '.' + f.name + ' 是按鍵，要列出 choices');
        }
    }
    if (!spec.reset || typeof spec.reset.seedField !== 'string') errs.push('缺 reset.seedField（重置用的種子欄位）');
    if (!spec.score || typeof spec.score.field !== 'string') errs.push('缺 score.field（分數欄位）');
    if (!spec.end || typeof spec.end.field !== 'string') errs.push('缺 end.field（結束旗標欄位）');
    if (!spec.consent || spec.consent.emergencyStop !== true || spec.consent.realRequiresYes !== true) errs.push('consent 必須是 emergencyStop:true、realRequiresYes:true（控制真實程式要明確同意與緊急停止）');
    return errs;
}

// 值是否符合欄位型態（回傳錯誤字串陣列）
function checkValue(field, v, where) {
    const w = where + '.' + field.name;
    switch (field.type) {
        case 'text': return typeof v === 'string' ? [] : [w + ' 應為文字'];
        case 'number': return typeof v === 'number' && Number.isFinite(v) ? [] : [w + ' 應為有限數字'];
        case 'boolean': return typeof v === 'boolean' ? [] : [w + ' 應為布林'];
        case 'list': return Array.isArray(v) && v.every((x) => typeof x === 'number') ? [] : [w + ' 應為數字陣列'];
        case 'grid': return Array.isArray(v) && v.length && v.every((row) => Array.isArray(row) && row.every((x) => typeof x === 'number')) ? [] : [w + ' 應為二維數字陣列'];
        case 'key': return field.choices.includes(v) ? [] : [w + ' 必須是 ' + field.choices.join('、') + ' 其中之一'];
        case 'bytes': return (v instanceof Uint8Array) || (Array.isArray(v) && v.every((x) => Number.isInteger(x) && x >= 0 && x < 256)) ? [] : [w + ' 應為位元組'];
        default: return [w + ' 未知型態'];
    }
}

function checkObject(fields, obj, where) {
    if (!obj || typeof obj !== 'object') return [where + ' 應為物件'];
    const errs = [];
    for (const f of fields) {
        if (!(f.name in obj)) { errs.push(where + ' 缺欄位 ' + f.name); continue; }
        errs.push(...checkValue(f, obj[f.name], where));
    }
    return errs;
}

// 執行器：驗證每一步的輸入輸出，記錄軌跡，支援緊急停止、同意控制真實程式、存讀檔。
function createBridge(spec, adapter, opts) {
    const errs = validateSpec(spec);
    if (errs.length) throw new Error('規格不合法：' + errs.join('；'));
    if (!adapter || typeof adapter.reset !== 'function' || typeof adapter.step !== 'function') throw new Error('轉接必須有 reset 與 step');
    if (spec.save && (typeof adapter.save !== 'function' || typeof adapter.load !== 'function')) throw new Error('規格說支援存讀檔，轉接卻沒有 save／load');
    const o = opts || {};
    if (adapter.real === true && o.consent !== true) throw new Error('控制真實程式需要使用者明確同意（consent:true）');
    let stopped = false, steps = 0, seed = null;
    const obsFields = spec.observation.fields, actFields = spec.action.fields;
    const trail = [];
    const obsOf = (raw) => {
        const e = checkObject(obsFields, raw.observation, 'observation');
        if (e.length) throw new Error('觀察不合規格：' + e.join('；'));
        const endV = raw.observation[spec.end.field], scoreV = raw.observation[spec.score.field];
        if (typeof endV !== 'boolean') throw new Error('結束旗標 ' + spec.end.field + ' 應為布林');
        if (typeof scoreV !== 'number' || !Number.isFinite(scoreV)) throw new Error('分數 ' + spec.score.field + ' 應為有限數字');
        return { observation: raw.observation, end: endV, score: scoreV };
    };
    return {
        spec,
        get steps() { return steps; },
        get stopped() { return stopped; },
        reset(s) {
            if (stopped) throw new Error('已緊急停止，不能重置');
            if (!Number.isInteger(s)) throw new Error('種子 ' + spec.reset.seedField + ' 應為整數');
            seed = s; steps = 0; trail.length = 0;
            const raw = { observation: adapter.reset(s) };
            const r = obsOf(raw); trail.push({ t: 'reset', seed: s, observation: r.observation });
            return r;
        },
        act(action) {
            if (stopped) throw new Error('已緊急停止，不能再送動作');
            const e = checkObject(actFields, action, 'action'); if (e.length) throw new Error('動作不合規格：' + e.join('；'));
            const raw = adapter.step(JSON.parse(JSON.stringify(action)));
            const r = obsOf(raw); steps++;
            trail.push({ t: 'act', action: action, observation: r.observation, end: r.end, score: r.score });
            return r;
        },
        emergencyStop() { stopped = true; },
        save() { if (!spec.save) throw new Error('規格沒有支援存檔'); return { seed: seed, steps: steps, state: adapter.save() }; },
        load(snap) { if (!spec.save) throw new Error('規格沒有支援讀檔'); seed = snap.seed; steps = snap.steps; adapter.load(snap.state); },
        trail: () => trail.slice(),
    };
}

module.exports = { KINDS, TYPES, validateSpec, checkValue, createBridge };
