// node scripts/video-tests/video_effects.test.js   (pure: clip effects reverse / flipH / flipV / rot90 / mute, reversed split and cut, frame transform, Ask-AI clip_op)
const T = require('../../renderer/src/video/video_timeline.js');
const AI = require('../../renderer/src/video/video_edit_ai.js');
const P = require('../../renderer/src/video/video_plans.js');
let fail = 0; const eq = (n, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) { fail++; console.log('FAIL', n, JSON.stringify(a), '!=', JSON.stringify(b)); } else console.log('ok  ', n); };

// normalize keeps the flags, sanitizes the turn
let c = T.normalizeClips([{ id: 'k1', fileId: 'f1', in: 0, out: 10, rev: 1, flipH: true, rot: 450, mute: 1 }, { id: 'k2', fileId: 'f1', in: 2, out: 4, rot: 90 }]);
eq('flags kept', [c[0].rev, c[0].flipH, c[0].flipV, c[0].rot, c[0].mute], [true, true, false, 0, true]);
eq('turn 90 kept', c[1].rot, 90);

// effects toggle / set / errors
let r = T.applyOp(c, 'k2', 'reverse'); eq('reverse in place is refused (it is a copy now)', [r.ok, r.error], [false, 'copy']);
r = T.applyOp(c, 'k1', 'disable'); eq('disable on', r.clips[0].off, true); r = T.applyOp(r.clips, 'k1', 'disable'); eq('disable toggled off', r.clips[0].off, false); eq('disable set on', T.applyOp(c, 'k1', 'disable', true).clips[0].off, true);
eq('disable clip has ops', T.clipHasOps(T.applyOp(c, 'k1', 'disable', true).clips[0]), true);
r = T.applyOp(c, 'k1', 'mute', false); eq('mute set off', r.clips[0].mute, false);
r = T.applyOp(c, 'k2', 'rot90'); r = T.applyOp(r.clips, 'k2', 'rot90'); r = T.applyOp(r.clips, 'k2', 'rot90'); r = T.applyOp(r.clips, 'k2', 'rot90'); eq('rot: four presses from 90 is 90', r.clips[1].rot, 90);
eq('missing clip', T.applyOp(c, 'nope', 'reverse').error, 'missing');
eq('bad effect', T.applyOp(c, 'k1', 'speed').error, 'effect');
eq('has ops', [T.clipHasOps(c[0]), T.clipHasOps(c[1]), T.clipHasOps(T.normalizeClips([{ fileId: 'x', in: 0, out: 3 }])[0])], [true, true, false]);

// total length and timeline positions are unchanged by any effect
eq('length unchanged', [T.total(r.clips), T.starts(r.clips)], [T.total(c), T.starts(c)]);

// source time of a reversed clip runs from out down to in
const rv = T.normalizeClips([{ id: 'k1', fileId: 'f', in: 2, out: 6, rev: true }])[0];
eq('srcAt forward', T.srcAt({ in: 2, out: 6, rev: false }, 1), 3);
eq('srcAt reversed', [T.srcAt(rv, 0), T.srcAt(rv, 1)], [6, 5]);

// split a reversed clip at local 1 s: the first half (played first) is the source [5, 6], the second [2, 5]; both stay reversed
let s = T.splitAt([rv], 1); eq('split rev ok', s.ok, true);
eq('split rev pieces', s.clips.map((x) => [x.in, x.out, x.rev]), [[5, 6, true], [2, 5, true]]);
eq('split rev plays out->in', [T.srcAt(s.clips[0], 0), T.srcAt(s.clips[1], 0)], [6, 5]);
eq('split keeps total', T.total(s.clips), 4);
// split a forward clip: unchanged behavior
s = T.splitAt(T.normalizeClips([{ id: 'k1', fileId: 'f', in: 2, out: 6 }]), 1); eq('split fwd pieces', s.clips.map((x) => [x.in, x.out, x.rev]), [[2, 3, false], [3, 6, false]]);
// remove a range out of a reversed clip: both kept pieces are reversed, total shrinks by the range
let rr = T.removeRange([rv], 1, 2); eq('remove rev', [rr.ok, rr.clips.map((x) => [x.in, x.out, x.rev]), T.total(rr.clips)], [true, [[5, 6, true], [2, 4, true]], 3]);

// transform: recording ctx
function rec() { const calls = []; const ctx = new Proxy({}, { get: (t, k) => (typeof k === 'string' ? (...a) => { calls.push([k, ...a]); } : undefined), set: () => true }); return { ctx, calls }; }
const src = { width: 4, height: 2 };
let x = rec(); T.drawClip(x.ctx, src, 8, 4, null); eq('plain draw = stretch to frame', x.calls.map((q) => q[0]), ['drawImage']); eq('plain args', x.calls[0].slice(1), [src, 0, 0, 8, 4]);
x = rec(); T.drawClip(x.ctx, src, 8, 4, { rot: 90 }); eq('turn draws swapped', [x.calls.filter((q) => q[0] === 'drawImage')[0].slice(2), x.calls.map((q) => q[0])[1]], [[-2, -4, 4, 8], 'translate']);
x = rec(); T.drawClip(x.ctx, src, 8, 4, { flipH: true }); eq('flipH scales x', x.calls.filter((q) => q[0] === 'scale')[0], ['scale', -1, 1]);
T.drawClip(rec().ctx, null, 8, 4, { flipH: true }); eq('null src is a no-op', 'ok', 'ok');

// reverse inserts a copy right after the clip: copy reversed, original untouched, cut time = end of the clip
const d = T.duplicateReversed(T.normalizeClips([{ id: 'k1', fileId: 'f', in: 0, out: 4 }, { id: 'k2', fileId: 'f', in: 1, out: 3 }]), 'k1');
eq('dup ok', [d.ok, d.clips.map((x) => [x.id, x.in, x.out, x.rev]), d.at, d.len], [true, [['k1', 0, 4, false], ['k3', 0, 4, true], ['k2', 1, 3, false]], 4, 4]);
eq('dup of reversed is forward', T.duplicateReversed([{ id: 'k1', fileId: 'f', in: 0, out: 4, rev: true, tr: { type: 'none', dur: 1 } }], 'k1').clips[1].rev, false);
eq('dup missing', T.duplicateReversed([], 'k1').error, 'missing');
const dl = T.duplicateReversed(T.normalizeClips([{ id: 'k1', fileId: 'f', in: 0, out: 2 }, { id: 'k2', fileId: 'f', in: 0, out: 3 }]), 'k1');
eq('dup keeps later clip transition', dl.clips[2].tr.type, 'none');
// ripple: items after the cut move by len; a cue spanning the cut grows; a dub spanning it keeps its length
eq('ripple cues', T.rippleInsert([{ start: 1, end: 2 }, { start: 3, end: 4 }, { start: 1.5, end: 5 }], 2.5, 4, { end: 'end' }).items.map((x) => [x.start, x.end]), [[1, 2], [7, 8], [1.5, 9]]);
eq('ripple dubs', T.rippleInsert([{ start: 1, duration: 2 }, { start: 3, duration: 1 }], 2, 4, { end: 'duration' }).items.map((x) => [x.start, x.duration]), [[1, 2], [7, 1]]);
eq('ripple pictures', T.rippleInsert([{ start: 5, dur: 3 }], 2, 4, { end: 'dur' }).items.map((x) => [x.start, x.dur]), [[9, 3]]);
// Ask AI: clip_op goes through the checked path
const tl = { clips: T.normalizeClips([{ id: 'k1', fileId: 'f', in: 0, out: 5 }, { id: 'k2', fileId: 'f', in: 0, out: 4 }]), TL: T };
const cues = [];
let a = AI.applyEdits(cues, [{ op: 'clip_op', n: 2, effect: 'reverse' }], 9, false, { clips: tl.clips, TL: T, now: 0 });
eq('ai clip_op applied', [a.applied.length, a.rejected.length, a.timeline && a.timeline[0] && a.timeline[0].op], [1, 0, 'clip_op']);
eq('ai clip_op payload', a.timeline[0].n, [2]);
a = AI.applyEdits(cues, [{ op: 'clip_op', n: 1, effect: 'reverse' }], 9, false, { clips: tl.clips, TL: T, now: 0 }); eq('ai reverse is a copy', [a.applied.length, a.timeline[0].effect], [1, 'reverse']);
a = AI.applyEdits(cues, [{ op: 'clip_op', n: 1, effect: 'disable', on: true }], 9, false, { clips: tl.clips, TL: T, now: 0 }); eq('ai disable', [a.applied.length, a.timeline[0].on], [1, true]);
a = AI.applyEdits(cues, [{ op: 'clip_op', n: 9, effect: 'reverse' }], 9, false, { clips: tl.clips, TL: T, now: 0 });
eq('ai clip_op bad clip', a.rejected.map((q) => q.error), ['clipno']);
a = AI.applyEdits(cues, [{ op: 'clip_op', n: 1, effect: 'zoom' }], 9, false, { clips: tl.clips, TL: T, now: 0 });
eq('ai clip_op bad effect', a.rejected.map((q) => q.error), ['effect']);
eq('plans toOp', P.toOp('video_clip_op', { n: 2, effect: 'mute', on: false }), { op: 'clip_op', n: 2, effect: 'mute', on: false });

console.log(fail ? fail + ' failed' : 'all passed'); process.exit(fail ? 1 : 0);
