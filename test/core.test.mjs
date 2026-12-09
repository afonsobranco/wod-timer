// Run with: node test/core.test.mjs
import assert from 'node:assert/strict';
import {
  parseDuration, formatClock, normalizeConfig, totalDuration, configToHash, parseHash,
  buildTimeline, resolveTimeline, stateAt, beepEvents, endTime, summarize, normalizeSyncData, syncObject,
} from '../core.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; } catch (e) { console.error(`✗ ${name}\n`, e); process.exitCode = 1; }
};

test('parseDuration', () => {
  assert.equal(parseDuration('90'), 90);
  assert.equal(parseDuration(90), 90);
  assert.equal(parseDuration('90s'), 90);
  assert.equal(parseDuration('1:30'), 90);
  assert.equal(parseDuration('20:00'), 1200);
  assert.equal(parseDuration('1:02:03'), 3723);
  assert.equal(parseDuration('20m'), 1200);
  assert.equal(parseDuration('20min'), 1200);
  assert.equal(parseDuration('1m30s'), 90);
  assert.equal(parseDuration('1h'), 3600);
  assert.equal(parseDuration(' 2 m '), 120);
  assert.ok(Number.isNaN(parseDuration('')));
  assert.ok(Number.isNaN(parseDuration('abc')));
  assert.ok(Number.isNaN(parseDuration('1:75')));
  assert.ok(Number.isNaN(parseDuration('-5')));
  assert.ok(Number.isNaN(parseDuration(null)));
});

test('formatClock', () => {
  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(45), '00:45');
  assert.equal(formatClock(754.9), '12:34');
  assert.equal(formatClock(3725), '1:02:05');
  assert.equal(formatClock(-3), '00:00');
});

test('normalizeConfig defaults and clamps', () => {
  assert.deepEqual(normalizeConfig({}), { mode: 'emom', title: '', moves: [], countdown: 10, rounds: 10, interval: 60, alternate: true });
  assert.equal(normalizeConfig({ mode: 'amrap' }).alternate, undefined);
  assert.equal(normalizeConfig({ mode: 'emom', alternate: '0' }).alternate, false);
  assert.equal(normalizeConfig({ mode: 'emom', alternate: 'nonsense' }).alternate, true);
  const t = normalizeConfig({ mode: 'tabata' });
  assert.equal(t.mode, 'intervals');
  assert.equal(t.work, 20); assert.equal(t.rest, 10); assert.equal(t.rounds, 8); assert.equal(t.title, 'Tabata');
  assert.equal(normalizeConfig({ mode: 'emom', rounds: 9999 }).rounds, 200);
  assert.equal(normalizeConfig({ mode: 'emom', interval: 1 }).interval, 5);
  assert.equal(normalizeConfig({ mode: 'fortime', rounds: 0 }).rounds, 0);
  assert.equal(normalizeConfig({ mode: 'amrap', time: '20m' }).time, 1200);
  assert.equal(normalizeConfig({ mode: 'nope' }).mode, 'emom');
  assert.equal(normalizeConfig({ title: 'x'.repeat(500) }).title.length, 80);
  assert.deepEqual(normalizeConfig({ moves: ['  a ', '', 'b|c'] }).moves, ['a', 'b/c']);
});

test('totalDuration', () => {
  assert.equal(totalDuration(normalizeConfig({ mode: 'emom', rounds: 12, interval: 60 })), 720);
  assert.equal(totalDuration(normalizeConfig({ mode: 'tabata' })), 8 * 20 + 7 * 10);
  assert.equal(totalDuration(normalizeConfig({ mode: 'fortime' })), Infinity);
  assert.equal(totalDuration(normalizeConfig({ mode: 'fortime', cap: 600 })), 600);
});

test('hash round trip for every mode', () => {
  const configs = [
    { mode: 'emom', rounds: 12, interval: 60, title: 'Death by burpees', moves: ['Burpees', '15 air squats'] },
    { mode: 'amrap', time: 1200, title: 'Cindy', moves: ['5 pull-ups', '10 push-ups', '15 air squats'] },
    { mode: 'intervals', work: 180, rest: 90, rounds: 6 },
    { mode: 'fortime', rounds: 5, rest: 120, cap: 1500, countdown: 5 },
    { mode: 'stopwatch', countdown: 0 },
    { mode: 'intervals', work: 40, rest: 40, rounds: 5, sets: 3, setrest: 120, title: 'Circuit', moves: ['Squats', 'Lunges'] },
    { mode: 'emom', rounds: 12, interval: 60, alternate: false, moves: ['5 push-ups', '8 air squats'] },
  ];
  for (const c of configs) {
    const n = normalizeConfig(c);
    const hash = configToHash(n);
    const back = parseHash(hash);
    assert.deepEqual(back.errors, [], hash);
    assert.deepEqual(back.config, n, hash);
  }
  assert.equal(configToHash({ mode: 'emom', rounds: 12, interval: 60 }), '#mode=emom&rounds=12&interval=60');
  assert.equal(configToHash({ mode: 'amrap', time: 600, title: 'A & B', moves: ['x|y', 'z'] }), '#mode=amrap&time=600&title=A+%26+B&moves=x%2Fy|z');
});

test('parseHash aliases and friendly values', () => {
  assert.equal(parseHash('#mode=emom&rounds=12&every=90').config.interval, 90);
  assert.equal(parseHash('#mode=amrap&minutes=20').config.time, 1200);
  assert.equal(parseHash('#mode=amrap&time=20:00').config.time, 1200);
  assert.equal(parseHash('#mode=emom&minutes=10&interval=120').config.rounds, 5);
  assert.equal(parseHash('#m=tabata').config.mode, 'intervals');
  assert.equal(parseHash('#mode=For-Time&cap=15m').config.cap, 900);
  assert.equal(parseHash('#mode=sw').config.mode, 'stopwatch');
  // URLSearchParams-style encoding (what Ascent produces)
  const usp = new URLSearchParams({ mode: 'emom', rounds: '6', interval: '60', title: 'Fran-ish', moves: 'Thrusters|Pull-ups' });
  const p = parseHash('#' + usp.toString());
  assert.deepEqual(p.config.moves, ['Thrusters', 'Pull-ups']);
  assert.equal(p.config.title, 'Fran-ish');
  assert.deepEqual(parseHash('#mode=amrap&move=a&move=b').config.moves, ['a', 'b']);
});

test('parseHash malformed input never throws', () => {
  assert.equal(parseHash(''), null);
  assert.equal(parseHash('#'), null);
  assert.equal(parseHash('#section-2'), null);
  assert.equal(parseHash('#rounds=5'), null);
  const bad = parseHash('#mode=zumba&rounds=5');
  assert.equal(bad.config, null);
  assert.match(bad.errors[0], /Unknown mode/);
  const r = parseHash('#mode=emom&rounds=abc&interval=99999');
  assert.equal(r.config.rounds, 10);
  assert.equal(r.config.interval, 3600);
  assert.equal(r.errors.length, 2);
  const pct = parseHash('#mode=amrap&title=%E0%A4%A&time=60');
  assert.equal(pct.config.time, 60);
  assert.equal(pct.config.title, '');
  assert.equal(pct.errors.length, 1);
  assert.equal(parseHash('#mode=amrap&title=<img src=x onerror=alert(1)>').config.title, '<img src=x onerror=alert(1)>'); // text only, rendered with textContent
  assert.ok(parseHash('#mode=emom&&&=&rounds=&interval=-5').config);
  assert.equal(parseHash('#mode=emom&moves=' + 'a|'.repeat(100)).config.moves.length, 30);
});

test('EMOM timeline with alternating moves', () => {
  const tl = buildTimeline(normalizeConfig({ mode: 'emom', rounds: 4, interval: 60, moves: ['A', 'B'] }));
  assert.equal(tl.segs.length, 5);
  assert.deepEqual(tl.segs.slice(1).map(s => s.label), ['A', 'B', 'A', 'B']);
  let s = stateAt(tl, [], 5);
  assert.equal(s.seg.phase, 'prep'); assert.equal(Math.ceil(s.segRemaining), 5);
  s = stateAt(tl, [], 10);
  assert.equal(s.seg.phase, 'work'); assert.equal(s.seg.round, 1); assert.equal(s.seg.label, 'A');
  s = stateAt(tl, [], 70.5);
  assert.equal(s.seg.round, 2); assert.equal(s.seg.label, 'B'); assert.equal(s.elapsed, 60.5);
  s = stateAt(tl, [], 250);
  assert.equal(s.done, true); assert.equal(s.elapsed, 240);
});

test('intervals skip the last rest', () => {
  const tl = buildTimeline(normalizeConfig({ mode: 'intervals', work: 20, rest: 10, rounds: 3, countdown: 0 }));
  assert.deepEqual(tl.segs.map(s => s.phase), ['work', 'rest', 'work', 'rest', 'work']);
  assert.equal(endTime(tl), 80);
  assert.equal(stateAt(tl, [], 25).seg.phase, 'rest');
  assert.equal(stateAt(tl, [], 30).seg.round, 2);
});

test('For Time: open segments closed by taps, rest between rounds, cap', () => {
  const tl = buildTimeline(normalizeConfig({ mode: 'fortime', rounds: 3, rest: 30, cap: 600, countdown: 10 }));
  assert.equal(stateAt(tl, [], 100).seg.round, 1);
  assert.equal(stateAt(tl, [], 100).remaining, 510);
  // Round 1 done at t=70 -> rest until 100 -> round 2
  assert.equal(stateAt(tl, [70], 80).seg.phase, 'rest');
  assert.equal(stateAt(tl, [70], 100).seg.round, 2);
  const segs = resolveTimeline(tl, [70, 200]);
  assert.equal(segs[3].start, 100); assert.equal(segs[3].dur, 100);
  const done = stateAt(tl, [70, 200, 400], 400);
  assert.equal(done.done, true); assert.equal(done.capped, false); assert.equal(done.elapsed, 390);
  const capped = stateAt(tl, [70], 610);
  assert.equal(capped.done, true); assert.equal(capped.capped, true); assert.equal(capped.elapsed, 600);
});

test('For Time with no rounds and stopwatch never end by themselves', () => {
  const ft = buildTimeline(normalizeConfig({ mode: 'fortime' }));
  assert.equal(stateAt(ft, [], 99999).done, false);
  assert.equal(stateAt(ft, [500], 500).done, true);
  const sw = buildTimeline(normalizeConfig({ mode: 'stopwatch', countdown: 0 }));
  assert.equal(stateAt(sw, [], 1e6).elapsed, 1e6);
});

test('beep schedule', () => {
  const tl = buildTimeline(normalizeConfig({ mode: 'intervals', work: 20, rest: 10, rounds: 2, countdown: 10 }));
  const ev = beepEvents(tl);
  const at = kind => ev.filter(e => e.kind === kind).map(e => e.t);
  assert.deepEqual(at('go'), [10, 40]);
  assert.deepEqual(at('rest'), [30]);
  assert.deepEqual(at('end'), [60]);
  assert.deepEqual(at('tick'), [7, 8, 9, 27, 28, 29, 37, 38, 39, 57, 58, 59]);
  // No countdown: GO at 0
  const noPrep = beepEvents(buildTimeline(normalizeConfig({ mode: 'amrap', time: 60, countdown: 0 })));
  assert.deepEqual(noPrep.map(e => e.kind), ['go', 'tick', 'tick', 'tick', 'end']);
  // Open For Time with a cap counts into the cap
  const ft = beepEvents(buildTimeline(normalizeConfig({ mode: 'fortime', cap: 120 })));
  assert.deepEqual(ft.map(e => e.t), [7, 8, 9, 10, 127, 128, 129, 130]);
  // Short segments only get the boundary beep
  const tiny = beepEvents(buildTimeline(normalizeConfig({ mode: 'intervals', work: 2, rest: 1, rounds: 2, countdown: 0 })));
  assert.deepEqual(tiny.map(e => `${e.t}${e.kind[0]}`), ['0g', '1t', '2r', '3g', '4t', '5e']);
});

test('interval sets with a longer rest between sets', () => {
  const c = normalizeConfig({ mode: 'intervals', work: 40, rest: 20, rounds: 3, sets: 2, setrest: 120, countdown: 0, moves: ['A', 'B', 'C'] });
  assert.equal(totalDuration(c), 2 * (3 * 40 + 2 * 20) + 120);
  const tl = buildTimeline(c);
  assert.deepEqual(tl.segs.map(s => `${s.phase[0]}${s.dur}`).join(' '), 'w40 r20 w40 r20 w40 r120 w40 r20 w40 r20 w40');
  assert.deepEqual(tl.segs.filter(s => s.phase === 'work').map(s => `${s.set}.${s.round}${s.label}`), ['1.1A', '1.2B', '1.3C', '2.1A', '2.2B', '2.3C']);
  assert.equal(endTime(tl), 440);
  assert.equal(stateAt(tl, [], 170).seg.setBreak, true);
  assert.equal(stateAt(tl, [], 280).seg.set, 2);
  // setrest 0 falls back to the normal rest
  assert.equal(totalDuration(normalizeConfig({ mode: 'intervals', work: 10, rest: 5, rounds: 2, sets: 2 })), 2 * 25 + 5);
  assert.equal(configToHash({ mode: 'intervals', work: 20, rest: 10, rounds: 8 }), '#mode=intervals&work=20&rest=10&rounds=8');
  assert.equal(configToHash(c), '#mode=intervals&work=40&rest=20&rounds=3&sets=2&setrest=120&countdown=0&moves=A|B|C');
});

test('alternate=0 shows every movement every round', () => {
  const tl = buildTimeline(normalizeConfig({ mode: 'emom', rounds: 3, alternate: false, moves: ['A', 'B'] }));
  assert.deepEqual(tl.segs.map(s => s.label), ['', '', '', '']);
  assert.equal(parseHash('#mode=emom&rounds=3&alt=no&moves=A|B').config.alternate, false);
  assert.equal(configToHash({ mode: 'emom', rounds: 3, alternate: false }), '#mode=emom&rounds=3&interval=60&alternate=0');
});

test('summaries', () => {
  assert.equal(summarize(normalizeConfig({ mode: 'emom', rounds: 12, interval: 60 })), '12 rounds, every 1 min · 12:00');
  assert.equal(summarize(normalizeConfig({ mode: 'tabata' })), '8 × 20 s work / 10 s rest · 03:50');
  assert.equal(summarize(normalizeConfig({ mode: 'fortime', rounds: 5, rest: 90, cap: 1200 })), '5 rounds for time · 1:30 rest between · cap 20:00');
});

test('Drive sync: saved workouts + history export → import → export is identical; junk is dropped; lists are capped', () => {
  const cfgs = [{ mode: 'emom', rounds: 10, interval: 60 }, { mode: 'amrap', time: 1200, title: 'Cindy', moves: ['5 pull-ups', '10 push-ups'] }, { mode: 'tabata' }, { mode: 'fortime', cap: 600, rounds: 3, rest: 60 }, { mode: 'stopwatch' }].map(normalizeConfig);
  const presets = cfgs.map((cfg, i) => ({ id: 'id' + i, name: ['EMOM 10', 'Cindy', 'Tabata', 'Fran', 'Watch'][i], cfg }));
  const recent = cfgs.map((cfg, i) => ({ at: `2026-12-0${i + 1}T10:00:00.000Z`, cfg, result: i ? `Completed · 1${i}:00` : 'Stopped at 0:20' }));
  const o = syncObject(presets, recent);
  assert.deepEqual(Object.keys(o), ['app', 'version', 'presets', 'recent']);
  const back = normalizeSyncData(JSON.parse(JSON.stringify(o)));
  assert.deepEqual(back, { presets, recent });
  assert.deepEqual(syncObject(back.presets, back.recent), o);
  const junk = normalizeSyncData({ presets: [null, 5, { name: 'no cfg' }, { id: 'x', cfg: { mode: 'nope' } }, { id: 'x', cfg: { mode: 'amrap' } }], recent: [{ at: 'not a date', cfg: {} }, { cfg: {} }, null, { at: '2026-12-01T00:00:00Z', cfg: { mode: 'emom' }, result: 7 }] });
  assert.equal(junk.presets.length, 2); assert.equal(junk.presets[0].cfg.mode, 'emom'); assert.notEqual(junk.presets[0].id, junk.presets[1].id);
  assert.equal(junk.recent.length, 1); assert.equal(junk.recent[0].result, '7');
  assert.deepEqual(normalizeSyncData(undefined), { presets: [], recent: [] });
  const many = normalizeSyncData({ presets: Array.from({ length: 70 }, (_, i) => ({ id: 'p' + i, cfg: {} })), recent: Array.from({ length: 40 }, () => ({ at: '2026-12-01T00:00:00Z', cfg: {} })) });
  assert.equal(many.presets.length, 50); assert.equal(many.recent.length, 25);
});

console.log(`${passed} tests passed${process.exitCode ? ', some failed' : ''}`);
