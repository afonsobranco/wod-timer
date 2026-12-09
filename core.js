/* WOD Timer core: config, deep links, the workout timeline and the beep schedule.
   No DOM, so it can be tested in Node (test/core.test.mjs). */

export const MODES = ['emom', 'amrap', 'intervals', 'fortime', 'stopwatch'];

export const MODE_NAMES = {
  emom: 'EMOM',
  amrap: 'AMRAP',
  intervals: 'Intervals',
  fortime: 'For Time',
  stopwatch: 'Stopwatch',
};

/** Which numeric fields each mode uses, with its default. */
export const MODE_FIELDS = {
  emom: { rounds: 10, interval: 60 },
  amrap: { time: 720 },
  intervals: { work: 20, rest: 10, rounds: 8, sets: 1, setrest: 0 },
  fortime: { rounds: 0, rest: 0, cap: 0 },
  stopwatch: {},
};

/** [min, max] for every numeric field. Durations are whole seconds. */
export const LIMITS = {
  rounds: [1, 200],
  interval: [5, 3600],
  time: [10, 4 * 3600],
  work: [1, 3600],
  rest: [0, 3600],
  cap: [0, 4 * 3600],
  sets: [1, 50],
  setrest: [0, 3600],
  countdown: [0, 60],
};
/** Modes where movements can alternate round by round. */
export const CYCLE_MODES = ['emom', 'intervals'];
// For Time allows 0 rounds (no round target).
const FORTIME_ROUNDS = [0, 100];

export const DEFAULT_COUNTDOWN = 10;
export const MAX_TITLE = 80;
export const MAX_MOVES = 30;
export const MAX_MOVE_LEN = 60;

const MODE_ALIASES = {
  emom: 'emom', em: 'emom', e: 'emom',
  amrap: 'amrap', a: 'amrap',
  intervals: 'intervals', interval: 'intervals', int: 'intervals', hiit: 'intervals', tabata: 'tabata', i: 'intervals',
  fortime: 'fortime', ft: 'fortime', rft: 'fortime', time: 'fortime', f: 'fortime',
  stopwatch: 'stopwatch', sw: 'stopwatch', clock: 'stopwatch', s: 'stopwatch',
};

/** Field aliases accepted in a link, canonical name first. */
const FIELD_KEYS = {
  rounds: ['rounds', 'r'],
  interval: ['interval', 'every'],
  time: ['time', 'duration'],
  work: ['work', 'on'],
  rest: ['rest', 'off'],
  cap: ['cap', 'timecap'],
  sets: ['sets'],
  setrest: ['setrest', 'setRest', 'between'],
  countdown: ['countdown', 'prep'],
};

/* ---------- small helpers ---------- */

const clamp = (n, [lo, hi]) => Math.min(hi, Math.max(lo, n));

// Strip control characters and squash whitespace.
function cleanText(s, max) {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function cleanMoves(list) {
  const arr = Array.isArray(list) ? list : String(list ?? '').split(/[|\n]/);
  return arr.map(m => cleanText(String(m).replace(/\|/g, '/'), MAX_MOVE_LEN)).filter(Boolean).slice(0, MAX_MOVES);
}

/**
 * Parse a duration: 90, "90", "90s", "1:30", "1:02:00", "20m", "20min", "1m30s", "1h".
 * Returns whole seconds, or NaN when it cannot be read.
 */
export function parseDuration(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : NaN;
  const s = String(v ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s));
  let m = s.match(/^(\d{1,3}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (m) {
    const [a, b, c] = [m[1], m[2], m[3]].map(x => (x == null ? null : parseInt(x, 10)));
    if (c == null) return b < 60 ? a * 60 + b : NaN;
    return b < 60 && c < 60 ? a * 3600 + b * 60 + c : NaN;
  }
  m = s.match(/^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?:in)?)?(?:(\d+(?:\.\d+)?)s(?:ec)?)?$/);
  if (m && (m[1] || m[2] || m[3])) {
    return Math.round((parseFloat(m[1] || 0) * 3600) + (parseFloat(m[2] || 0) * 60) + parseFloat(m[3] || 0));
  }
  return NaN;
}

/** 754 -> "12:34", 45 -> "00:45", 3725 -> "1:02:05". */
export function formatClock(sec) {
  const t = Math.max(0, Math.floor(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const pad = n => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Short human duration: 60 -> "1 min", 90 -> "1:30", 20 -> "20 s", 3600 -> "60 min". */
export function formatShort(sec) {
  const t = Math.max(0, Math.round(sec));
  if (t < 60) return `${t} s`;
  if (t % 60 === 0) return `${t / 60} min`;
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

/* ---------- config ---------- */

/**
 * Fill in defaults and clamp everything. Any input is safe: unknown modes fall back to
 * EMOM, numbers are clamped, text is cleaned. "tabata" becomes intervals at 20/10 x 8.
 */
export function normalizeConfig(input = {}) {
  let mode = MODE_ALIASES[String(input.mode ?? '').toLowerCase().replace(/[^a-z]/g, '')] || 'emom';
  const tabata = mode === 'tabata';
  if (tabata) mode = 'intervals';
  const cfg = {
    mode,
    title: cleanText(input.title, MAX_TITLE),
    moves: cleanMoves(input.moves),
    countdown: numOr(input.countdown, DEFAULT_COUNTDOWN, LIMITS.countdown),
  };
  for (const [field, def] of Object.entries(MODE_FIELDS[mode])) {
    const lim = mode === 'fortime' && field === 'rounds' ? FORTIME_ROUNDS : LIMITS[field];
    cfg[field] = numOr(input[field], def, lim);
  }
  if (CYCLE_MODES.includes(mode)) cfg.alternate = readBool(input.alternate, true);
  if (tabata && !cfg.title) cfg.title = 'Tabata';
  return cfg;
}

function readBool(v, def) {
  if (v === undefined || v === null || v === '') return def;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (/^(0|false|no|off|n)$/.test(s)) return false;
  if (/^(1|true|yes|on|y)$/.test(s)) return true;
  return def;
}

function numOr(v, def, lim) {
  const n = parseDuration(v);
  return Number.isNaN(n) ? def : clamp(n, lim);
}

/** Total workout length in seconds (without the countdown), or Infinity when open-ended. */
export function totalDuration(cfg) {
  switch (cfg.mode) {
    case 'emom': return cfg.rounds * cfg.interval;
    case 'amrap': return cfg.time;
    case 'intervals': {
      const perSet = cfg.rounds * cfg.work + Math.max(0, cfg.rounds - 1) * cfg.rest;
      return cfg.sets * perSet + Math.max(0, cfg.sets - 1) * (cfg.setrest || cfg.rest);
    }
    case 'fortime': return cfg.cap > 0 ? cfg.cap : Infinity;
    default: return Infinity;
  }
}

/** One-line description, e.g. "12 rounds, every 1 min · 12:00". */
export function summarize(cfg) {
  const total = totalDuration(cfg);
  switch (cfg.mode) {
    case 'emom':
      return `${cfg.rounds} ${cfg.rounds === 1 ? 'round' : 'rounds'}, every ${formatShort(cfg.interval)} · ${formatClock(total)}`;
    case 'amrap':
      return `As many rounds as possible in ${formatShort(cfg.time)}`;
    case 'intervals':
      return `${cfg.rounds} × ${formatShort(cfg.work)} work${cfg.rest ? ` / ${formatShort(cfg.rest)} rest` : ''}`
        + (cfg.sets > 1 ? `, ${cfg.sets} sets${(cfg.setrest || cfg.rest) ? ` with ${formatShort(cfg.setrest || cfg.rest)} between` : ''}` : '')
        + ` · ${formatClock(total)}`;
    case 'fortime': {
      const parts = [];
      parts.push(cfg.rounds ? `${cfg.rounds} ${cfg.rounds === 1 ? 'round' : 'rounds'} for time` : 'For time');
      if (cfg.rounds > 1 && cfg.rest) parts.push(`${formatShort(cfg.rest)} rest between`);
      parts.push(cfg.cap ? `cap ${formatClock(cfg.cap)}` : 'no cap');
      return parts.join(' · ');
    }
    default:
      return 'Counts up until you stop it';
  }
}

/** Default title for a config without one. */
export function displayTitle(cfg) {
  if (cfg.title) return cfg.title;
  if (cfg.mode === 'amrap') return `${formatShort(cfg.time)} AMRAP`;
  if (cfg.mode === 'emom') return cfg.interval === 60 ? `EMOM ${cfg.rounds}` : `Every ${formatShort(cfg.interval)} × ${cfg.rounds}`;
  if (cfg.mode === 'intervals') return `${cfg.rounds} × ${cfg.work}/${cfg.rest}`;
  return MODE_NAMES[cfg.mode];
}

/* ---------- deep links ---------- */

const enc = s => encodeURIComponent(s).replace(/%20/g, '+').replace(/%2C/gi, ',').replace(/%3A/gi, ':');

/** Serialize a config as a URL hash, canonical keys only, defaults for the countdown left out. */
export function configToHash(input) {
  const cfg = normalizeConfig(input);
  const parts = [`mode=${cfg.mode}`];
  for (const field of Object.keys(MODE_FIELDS[cfg.mode])) {
    if (cfg.mode === 'fortime' && !cfg[field]) continue; // 0 = not set
    parts.push(`${field}=${cfg[field]}`);
  }
  if (cfg.mode === 'intervals') {
    // sets/setrest only when used, so plain intervals links stay short.
    const i = parts.indexOf(`sets=${cfg.sets}`);
    if (cfg.sets === 1) parts.splice(i, 1);
    if (!cfg.setrest) parts.splice(parts.indexOf('setrest=0'), 1);
  }
  if (cfg.alternate === false) parts.push('alternate=0');
  if (cfg.countdown !== DEFAULT_COUNTDOWN) parts.push(`countdown=${cfg.countdown}`);
  if (cfg.title) parts.push(`title=${enc(cfg.title)}`);
  if (cfg.moves.length) parts.push(`moves=${cfg.moves.map(enc).join('|')}`);
  return '#' + parts.join('&');
}

function decode(s) {
  try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return null; }
}

/**
 * Read a URL hash. Returns null when the hash is not a timer link at all (no "mode"),
 * otherwise { config, errors } where config is null if the mode is unknown. Bad values are
 * replaced with defaults and reported in errors, never thrown.
 */
export function parseHash(hash) {
  const s = String(hash ?? '').replace(/^#/, '').replace(/^[!/?]+/, '');
  if (!s.trim()) return null;
  const params = new Map();
  const moves = [];
  const errors = [];
  for (const piece of s.split('&')) {
    if (!piece) continue;
    const eq = piece.indexOf('=');
    const rawKey = eq < 0 ? piece : piece.slice(0, eq);
    const rawVal = eq < 0 ? '' : piece.slice(eq + 1);
    const key = (decode(rawKey) ?? '').trim().toLowerCase();
    const val = decode(rawVal);
    if (val == null) { errors.push(`Could not decode “${key || rawKey}”.`); continue; }
    if (key === 'moves' || key === 'move' || key === 'movements') moves.push(...val.split(/[|\n]/));
    else if (!params.has(key)) params.set(key, val);
  }
  if (!params.has('mode') && !params.has('m')) return null;
  const rawMode = (params.get('mode') ?? params.get('m') ?? '').trim();
  const modeKey = rawMode.toLowerCase().replace(/[^a-z]/g, '');
  if (!MODE_ALIASES[modeKey]) {
    return { config: null, errors: [`Unknown mode “${cleanText(rawMode, 24) || '(empty)'}”.`, ...errors] };
  }
  const input = { mode: modeKey, title: params.get('title') ?? params.get('name') ?? '', moves, alternate: params.get('alternate') ?? params.get('alt') };
  const lookup = { ...FIELD_KEYS };
  const target = normalizeConfig({ mode: modeKey });
  for (const [field, keys] of Object.entries(lookup)) {
    const key = keys.find(k => params.has(k));
    if (key == null) continue;
    const raw = params.get(key);
    const n = parseDuration(raw);
    if (field !== 'countdown' && !(field in target)) continue; // not used by this mode
    if (Number.isNaN(n)) { errors.push(`Ignored ${key}=“${cleanText(raw, 20)}”, not a number or duration.`); continue; }
    const lim = target.mode === 'fortime' && field === 'rounds' ? FORTIME_ROUNDS : LIMITS[field];
    if (n < lim[0] || n > lim[1]) errors.push(`${key}=${n} is out of range, used ${clamp(n, lim)}.`);
    input[field] = n;
  }
  // "minutes" is a friendly shortcut for AMRAP time and EMOM length.
  if (params.has('minutes')) {
    const mins = parseFloat(params.get('minutes'));
    if (Number.isFinite(mins) && mins > 0) {
      if (target.mode === 'amrap' && input.time == null) input.time = Math.round(mins * 60);
      if (target.mode === 'emom' && input.rounds == null) input.rounds = Math.max(1, Math.round(mins * 60 / (input.interval ?? 60)));
    } else errors.push('Ignored minutes, not a number.');
  }
  return { config: normalizeConfig(input), errors };
}

/* ---------- timeline ---------- */

/**
 * The workout as a list of segments. A segment is { phase: 'prep'|'work'|'rest', dur, round,
 * label }; dur is null for an open segment (For Time / Stopwatch) that ends when you tap.
 * Times are seconds from the start of the countdown.
 */
export function buildTimeline(cfg) {
  const segs = [];
  const moves = cfg.moves || [];
  const move = i => (moves.length ? moves[i % moves.length] : '');
  if (cfg.countdown > 0) segs.push({ phase: 'prep', dur: cfg.countdown, round: 0, label: '' });
  let rounds = 0;
  switch (cfg.mode) {
    case 'emom':
      rounds = cfg.rounds;
      for (let i = 0; i < rounds; i++) segs.push({ phase: 'work', dur: cfg.interval, round: i + 1, label: cfg.alternate ? move(i) : '' });
      break;
    case 'amrap':
      segs.push({ phase: 'work', dur: cfg.time, round: 0, label: '' });
      break;
    case 'intervals': {
      rounds = cfg.rounds;
      const label = k => (cfg.alternate ? move(k) : '');
      let k = 0;
      for (let set = 1; set <= cfg.sets; set++) {
        for (let i = 0; i < rounds; i++, k++) {
          segs.push({ phase: 'work', dur: cfg.work, round: i + 1, set, label: label(k) });
          const last = i === rounds - 1;
          const rest = last ? (set < cfg.sets ? cfg.setrest || cfg.rest : 0) : cfg.rest;
          if (rest > 0) segs.push({ phase: 'rest', dur: rest, round: i + 1, set, label: label(k + 1), setBreak: last });
        }
      }
      break;
    }
    case 'fortime': {
      rounds = cfg.rounds;
      const n = Math.max(1, rounds);
      for (let i = 0; i < n; i++) {
        segs.push({ phase: 'work', dur: null, round: rounds ? i + 1 : 0, label: '' });
        if (cfg.rest > 0 && i < n - 1) segs.push({ phase: 'rest', dur: cfg.rest, round: i + 1, label: '' });
      }
      break;
    }
    default:
      segs.push({ phase: 'work', dur: null, round: 0, label: '' });
  }
  return {
    mode: cfg.mode,
    segs,
    prep: cfg.countdown > 0 ? cfg.countdown : 0,
    rounds,
    sets: cfg.mode === 'intervals' ? cfg.sets : 1,
    cap: cfg.mode === 'fortime' && cfg.cap > 0 ? cfg.cap : 0,
  };
}

/**
 * Place every segment in time. `closes` holds the elapsed times at which open segments were
 * ended, in order. Stops at the first open segment that is still running (dur = Infinity).
 */
export function resolveTimeline(tl, closes = []) {
  const out = [];
  let t = 0;
  let ci = 0;
  for (const seg of tl.segs) {
    let dur = seg.dur;
    if (dur == null) dur = ci < closes.length ? Math.max(0, closes[ci++] - t) : Infinity;
    out.push({ ...seg, start: t, dur, open: seg.dur == null });
    if (dur === Infinity) break;
    t += dur;
  }
  return out;
}

/** End time of the whole workout (countdown included), or Infinity while it is open-ended. */
export function endTime(tl, closes = []) {
  const segs = resolveTimeline(tl, closes);
  const last = segs[segs.length - 1];
  let end = segs.length === tl.segs.length && last ? last.start + last.dur : Infinity;
  if (tl.cap) end = Math.min(end, tl.prep + tl.cap);
  return end;
}

/**
 * Where the workout is at `t` seconds after pressing start.
 * Returns { done, capped, index, seg, segElapsed, segRemaining, elapsed (since GO),
 * remaining (to the end, Infinity if open), next } — seg is undefined when done.
 */
export function stateAt(tl, closes, t) {
  const segs = resolveTimeline(tl, closes);
  const end = endTime(tl, closes);
  const elapsed = Math.max(0, t - tl.prep);
  const base = { elapsed, remaining: Math.max(0, end - t), end };
  if (t >= end) {
    const last = segs[segs.length - 1];
    const naturalEnd = segs.length === tl.segs.length && last ? last.start + last.dur : Infinity;
    const capped = !!tl.cap && naturalEnd > tl.prep + tl.cap;
    return { ...base, done: true, capped, index: segs.length, elapsed: Math.max(0, end - tl.prep) };
  }
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (t < seg.start + seg.dur) {
      return {
        ...base,
        done: false,
        capped: false,
        index: i,
        seg,
        segElapsed: Math.max(0, t - seg.start),
        segRemaining: seg.start + seg.dur - t,
        next: tl.segs[i + 1],
      };
    }
  }
  return { ...base, done: true, capped: false, index: segs.length };
}

/**
 * Beeps for the known part of the timeline: short "tick"s at 3-2-1 before every timed
 * boundary, then "go" (into work), "rest" (into rest) or "end" (finished) on the boundary.
 * Returns [{ t, kind }] sorted by time.
 */
export function beepEvents(tl, closes = []) {
  const segs = resolveTimeline(tl, closes);
  const end = endTime(tl, closes);
  const events = [];
  const countIn = (at, minGap) => {
    for (let k = 3; k >= 1; k--) if (at - k > minGap + 0.01) events.push({ t: at - k, kind: 'tick' });
  };
  if (!tl.prep && segs[0]) events.push({ t: 0, kind: 'go' });
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.dur === Infinity) break;
    const at = seg.start + seg.dur;
    if (at > end) break;
    const next = tl.segs[i + 1];
    if (!seg.open) countIn(at, seg.start);
    events.push({ t: at, kind: at >= end ? 'end' : next && next.phase === 'rest' ? 'rest' : 'go' });
    if (at >= end) break;
  }
  if (tl.cap && end === tl.prep + tl.cap && !events.some(e => e.kind === 'end')) {
    countIn(end, events.length ? events[events.length - 1].t : 0);
    events.push({ t: end, kind: 'end' });
  }
  return events.sort((a, b) => a.t - b.t);
}

/* ---------- Drive sync: saved workouts and history ---------- */

export const MAX_PRESETS = 50, MAX_RECENT = 25;

/**
 * Validate and clean what Drive (or storage) holds: the saved workouts and the history of finished ones.
 * Anything malformed is dropped, every config is normalized, and the lists are capped like the app caps them.
 */
export function normalizeSyncData(d) {
  const src = d && typeof d === 'object' ? d : {};
  const presets = [], ids = new Set();
  for (const p of Array.isArray(src.presets) ? src.presets : []) {
    if (!p || typeof p !== 'object' || !p.cfg || typeof p.cfg !== 'object') continue;
    const cfg = normalizeConfig(p.cfg);
    let id = cleanText(p.id, 40) || `p${presets.length}`;
    if (ids.has(id)) id += `-${presets.length}`;
    ids.add(id);
    presets.push({ id, name: cleanText(p.name, MAX_TITLE) || displayTitle(cfg), cfg });
  }
  const recent = [];
  for (const r of Array.isArray(src.recent) ? src.recent : []) {
    if (!r || typeof r !== 'object' || !r.cfg || typeof r.cfg !== 'object' || !(Date.parse(r.at) > 0)) continue;
    recent.push({ at: String(r.at).slice(0, 40), cfg: normalizeConfig(r.cfg), result: cleanText(r.result, 120) });
  }
  return { presets: presets.slice(0, MAX_PRESETS), recent: recent.slice(0, MAX_RECENT) };
}
/** What Drive holds. Not synced: the form's last values, the running timer, mute and theme (those belong to the device). */
export function syncObject(presets, recent) {
  return { app: 'wod-timer', version: 1, ...normalizeSyncData({ presets, recent }) };
}
