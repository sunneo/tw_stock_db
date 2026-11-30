'use strict';
// 三個可執行的範例轉接（只示範規格怎麼接，不是要支援的遊戲清單）。全部是純函式，沒有 DOM、檔案、網路。
//  · echoGuess：文字（猜字，可存讀檔）
//  · gridWalk：畫面（5×5 格子，按鍵移動，可存讀檔）
//  · roomCommand：命令列（模擬「真實程式」：real:true，沒有明確同意不能接上；不可存讀檔）

const WORDS = ['貓', '狗', '魚', '鳥'];

const echoGuessSpec = {
    id: 'example.echo_guess.v1', kind: 'text',
    observation: { kind: 'text', fields: [{ name: 'prompt', type: 'text' }, { name: 'turns', type: 'number' }, { name: 'points', type: 'number' }, { name: 'done', type: 'boolean' }] },
    action: { kind: 'text', fields: [{ name: 'guess', type: 'text' }] },
    reset: { seedField: 'seed' }, score: { field: 'points' }, end: { field: 'done' }, save: true,
    consent: { emergencyStop: true, realRequiresYes: true },
};
function makeEchoGuess() {
    let target = WORDS[0], st = { turns: 0, points: 0, done: false, prompt: '' };
    return {
        reset(seed) { target = WORDS[((seed % 4) + 4) % 4]; st = { turns: 0, points: 0, done: false, prompt: '猜一個字（3 次內）' }; return Object.assign({}, st); },
        step(a) {
            if (st.done) return { observation: Object.assign({}, st) };
            st.turns += 1;
            if (a.guess === target) { st.points = 1; st.done = true; st.prompt = '猜中了'; }
            else if (st.turns >= 3) { st.done = true; st.prompt = '答案是「' + target + '」'; }
            else st.prompt = '不對，再試一次';
            return { observation: Object.assign({}, st) };
        },
        save() { return JSON.parse(JSON.stringify({ target: target, st: st })); },
        load(s) { target = s.target; st = JSON.parse(JSON.stringify(s.st)); },
    };
}

const gridWalkSpec = {
    id: 'example.grid_walk.v1', kind: 'image',
    observation: { kind: 'image', fields: [{ name: 'board', type: 'grid' }, { name: 'steps', type: 'number' }, { name: 'points', type: 'number' }, { name: 'done', type: 'boolean' }] },
    action: { kind: 'keys', fields: [{ name: 'key', type: 'key', choices: ['up', 'down', 'left', 'right'] }] },
    reset: { seedField: 'seed' }, score: { field: 'points' }, end: { field: 'done' }, save: true,
    consent: { emergencyStop: true, realRequiresYes: true },
};
function makeGridWalk() {
    let p = { r: 0, c: 0 }, g = { r: 4, c: 4 }, st = { steps: 0, points: 0, done: false };
    const board = () => { const b = []; for (let r = 0; r < 5; r++) { const row = []; for (let c = 0; c < 5; c++) row.push(r === p.r && c === p.c ? 1 : (r === g.r && c === g.c ? 2 : 0)); b.push(row); } return b; };
    const obs = () => ({ board: board(), steps: st.steps, points: st.points, done: st.done });
    const D = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
    return {
        reset(seed) {
            const k = ((seed % 5) + 5) % 5;
            p = { r: 0, c: 0 }; g = { r: 4, c: k }; st = { steps: 0, points: 0, done: false };
            return obs();
        },
        step(a) {
            if (st.done) return { observation: obs() };
            const d = D[a.key]; const nr = p.r + d[0], nc = p.c + d[1];
            if (nr >= 0 && nr < 5 && nc >= 0 && nc < 5) { p = { r: nr, c: nc }; }
            st.steps += 1;
            if (p.r === g.r && p.c === g.c) { st.points = 1; st.done = true; }
            else if (st.steps >= 20) st.done = true;
            return { observation: obs() };
        },
        save() { return JSON.parse(JSON.stringify({ p: p, g: g, st: st })); },
        load(s) { p = s.p; g = s.g; st = JSON.parse(JSON.stringify(s.st)); },
    };
}

const roomCommandSpec = {
    id: 'example.room_command.v1', kind: 'command',
    observation: { kind: 'command', fields: [{ name: 'screen', type: 'text' }, { name: 'turns', type: 'number' }, { name: 'points', type: 'number' }, { name: 'done', type: 'boolean' }] },
    action: { kind: 'command', fields: [{ name: 'cmd', type: 'key', choices: ['look', 'take', 'wait'] }] },
    reset: { seedField: 'seed' }, score: { field: 'points' }, end: { field: 'done' }, save: false,
    consent: { emergencyStop: true, realRequiresYes: true },
};
// 模擬「真實程式」：real:true，接上前必須 createBridge(..., { consent: true })
function makeRoomCommand() {
    let st = { has: false, turns: 0, points: 0, done: false, screen: '' };
    const adapter = {
        real: true,
        reset(seed) { st = { has: false, turns: 0, points: 0, done: false, screen: seed % 2 ? '你在房間。桌上有鑰匙。' : '你在房間。桌上是空的。' }; return { screen: st.screen, turns: 0, points: 0, done: false }; },
        step(a) {
            if (!st.done) {
                st.turns += 1;
                if (a.cmd === 'take' && /鑰匙/.test(st.screen) && !st.has) { st.has = true; st.points = 1; st.done = true; st.screen = '你拿到了鑰匙。'; }
                else if (st.turns >= 3) { st.done = true; st.screen = '時間到。'; }
                else st.screen = '沒有發生什麼事。';
            }
            return { observation: { screen: st.screen, turns: st.turns, points: st.points, done: st.done } };
        },
    };
    return adapter;
}

module.exports = { echoGuessSpec, makeEchoGuess, gridWalkSpec, makeGridWalk, roomCommandSpec, makeRoomCommand };
