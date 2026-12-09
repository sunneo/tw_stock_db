// Doom 換曲不可以讓遊戲停住：fa_dg_music_play 要在歌曲渲染完成「之前」就回傳。
// 用法：node scripts/doom-music-nonblock.test.js
const H = require('../renderer/src/uml/llvm_host.js');
const Env = require('../renderer/src/env/env_profile.js');

let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) pass++; else { fail++; console.log('失敗：' + name); } };
const tick = () => new Promise((r) => setTimeout(r, 20));

(async () => {
    const calls = []; let finish = null;
    const host = H.create({
        gui: async (op, a) => { calls.push(a && a.cmd || op); return { seconds: 10 }; },
        warn: () => {},
        renderMidi: () => new Promise((r) => { finish = r; }),
    });
    const mem = new ArrayBuffer(64), ctx = { dv: () => new DataView(mem) };
    const song = { rate: 22050, channels: 2, pcm: new Uint8Array(600000) };

    let returned = false;
    host.impls.fa_dg_music_play(ctx, 0, 16, 0, 0).then(() => { returned = true; });
    await tick();
    check('渲染還沒完成，play 就回傳了', returned && typeof finish === 'function');
    check('渲染完成前沒有開串流', !calls.includes('stream_open'));
    finish(song); await tick(); await tick();
    check('渲染完成後開串流並分段送出', calls.includes('stream_open') && calls.filter((c) => c === 'stream_queue').length === 3);

    // 渲染途中程式結束：不可以再開串流
    calls.length = 0; finish = null;
    await host.impls.fa_dg_music_play(ctx, 0, 16, 1, 0);
    await tick(); host.close(); finish(song); await tick();
    check('結束後晚到的渲染結果丟掉', !calls.includes('stream_open'));

    check('含 doom 的錯誤不算記憶體不足', !Env.isOom(new Error('lli: doom.ll failed')));
    check('真正的 OOM 仍然認得', Env.isOom(new Error('OOM')) && Env.isOom(new Error('out of memory')));

    console.log('通過 ' + pass + '、失敗 ' + fail);
    process.exit(fail ? 1 : 0);
})();
