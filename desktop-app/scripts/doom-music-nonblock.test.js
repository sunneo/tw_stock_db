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
    finish(song); for (let i = 0; i < 20 && calls.filter((c) => c === 'stream_queue').length < 3; i++) await tick();
    check('渲染完成後開串流並分段送出', calls.includes('stream_open') && calls.filter((c) => c === 'stream_queue').length === 3);

    // 渲染途中程式結束：不可以再開串流
    calls.length = 0; finish = null;
    await host.impls.fa_dg_music_play(ctx, 0, 16, 1, 0);
    await tick(); host.close(); finish(song); await tick();
    check('結束後晚到的渲染結果丟掉', !calls.includes('stream_open'));

    // 串流播放（playMidi）：合成器還沒就緒 play 就回傳，就緒後才 ctl.play；pause/volume/stop 轉給控制器，不開 PCM 串流
    const ctlCalls = []; let finishCtl = null;
    const host2 = H.create({
        gui: async (op, a) => { calls.push(a && a.cmd || op); return { seconds: 10 }; },
        warn: () => {},
        playMidi: (bytes, opts) => new Promise((r) => { ctlCalls.push(['playMidi', opts.loop, opts.volume]); finishCtl = () => r({ play: () => ctlCalls.push(['play']), stop: () => ctlCalls.push(['stop']), pause: (on) => ctlCalls.push(['pause', on]), setVolume: (v) => ctlCalls.push(['vol', v]) }); }),
    });
    calls.length = 0;
    let returned2 = false;
    host2.impls.fa_dg_music_play(ctx, 0, 16, 1, 0).then(() => { returned2 = true; });
    await tick();
    check('串流：合成器未就緒，play 就回傳', returned2 && typeof finishCtl === 'function');
    check('串流：loop/volume 有傳入', ctlCalls.length === 1 && ctlCalls[0][1] === true && ctlCalls[0][2] === 1);
    finishCtl(); await tick(); await tick();
    check('串流：就緒後 ctl.play 且不開 PCM 串流', ctlCalls.some((c) => c[0] === 'play') && !calls.includes('stream_open'));
    await host2.impls.fa_dg_music_pause(ctx, 1);
    await host2.impls.fa_dg_music_volume(ctx, 64);
    await host2.impls.fa_dg_music_stop(ctx);
    check('串流：pause/volume/stop 轉給控制器', ctlCalls.some((c) => c[0] === 'pause' && c[1] === true) && ctlCalls.some((c) => c[0] === 'vol' && Math.abs(c[1] - 64 / 127) < 1e-9) && ctlCalls.some((c) => c[0] === 'stop'));
    // 串流就緒前就 stop：晚到的控制器要被 stop 掉、不 play
    ctlCalls.length = 0; finishCtl = null;
    await host2.impls.fa_dg_music_play(ctx, 0, 16, 0, 0);
    await tick(); await host2.impls.fa_dg_music_stop(ctx); finishCtl(); await tick(); await tick();
    check('串流：就緒前 stop，晚到控制器被丟掉', ctlCalls.some((c) => c[0] === 'stop') && !ctlCalls.some((c) => c[0] === 'play'));

    check('含 doom 的錯誤不算記憶體不足', !Env.isOom(new Error('lli: doom.ll failed')));
    check('真正的 OOM 仍然認得', Env.isOom(new Error('OOM')) && Env.isOom(new Error('out of memory')));

    console.log('通過 ' + pass + '、失敗 ' + fail);
    process.exit(fail ? 1 : 0);
})();
