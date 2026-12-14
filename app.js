import {
  MODES, MODE_NAMES, MODE_FIELDS, LIMITS, CYCLE_MODES, parseDuration, formatClock, normalizeConfig,
  totalDuration, summarize, displayTitle, configToHash, parseHash, buildTimeline, stateAt, beepEvents, normalizeSyncData, syncObject,
} from './core.js';

/* ---------- storage (every key prefixed: the hub shares this origin) ---------- */

const PREFIX = 'wod-timer-';
/* The saved workouts and the history sync to Google Drive (Tuna Sync). Every write to those keys tells it something changed;
   a pull from Drive writes with { quiet: true } so it never echoes back. */
const SYNCED_KEYS = ['presets', 'recent'];
const syncChanged = () => { try { window.TunaSync?.changed('wod-timer'); } catch { /* sync is optional */ } };
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(PREFIX + key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value, { quiet = false } = {}) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* private mode */ }
    if (!quiet && SYNCED_KEYS.includes(key)) syncChanged();
  },
  del(key, { quiet = false } = {}) {
    try { localStorage.removeItem(PREFIX + key); } catch { /* ignore */ }
    if (!quiet && SYNCED_KEYS.includes(key)) syncChanged();
  },
};

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v != null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids) if (kid != null) n.append(kid);
  return n;
};
const icon = name => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
};

let toastTimer;
let toastUndo = null;
// One line; with { undo } it shows an Undo button and stays 5 s, otherwise 4 s.
function toast(msg, { undo } = {}) {
  const t = $('toast');
  $('toast-msg').textContent = msg;
  toastUndo = undo || null;
  $('toast-undo').hidden = !undo;
  t.classList.toggle('has-undo', !!undo);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 5000 : 4000);
}
function hideToast() {
  clearTimeout(toastTimer);
  toastUndo = null;
  $('toast').classList.remove('show');
}
$('toast-undo').addEventListener('click', () => {
  const fn = toastUndo;
  hideToast();
  fn?.();
});

/* ---------- theme ---------- */

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (document.documentElement.dataset.theme || (darkQuery.matches ? 'dark' : 'light')) === 'dark';
function paintThemeButton() {
  const dark = isDark();
  $('theme-btn').replaceChildren(icon(dark ? 'sun' : 'moon'));
  $('theme-btn').setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
}
$('theme-btn').addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  store.set('theme', next);
  paintThemeButton();
  updateThemeColor();
});
darkQuery.addEventListener('change', () => { paintThemeButton(); updateThemeColor(); });

/* ---------- sound (Web Audio, no files) ---------- */

const Sound = {
  ctx: null,
  muted: !!store.get('muted', false),
  nodes: new Set(),
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { this.ctx = new AC(); } catch { return null; }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  },
  /** Call from a user gesture: iOS only lets audio start inside one. */
  unlock() {
    const ctx = this.ensure();
    if (!ctx) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
    } catch { /* ignore */ }
  },
  tone(at, freq, dur, vol = 0.22) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(vol, at + 0.012);
    gain.gain.setValueAtTime(vol, at + Math.max(0.013, dur - 0.04));
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + dur + 0.02);
    this.nodes.add(osc);
    osc.onended = () => this.nodes.delete(osc);
  },
  play(kind, at) {
    if (this.muted || !this.ctx) return;
    if (kind === 'tick') this.tone(at, 784, 0.16);
    else if (kind === 'go') this.tone(at, 1175, 0.6);
    else if (kind === 'rest') { this.tone(at, 784, 0.24); this.tone(at + 0.3, 523, 0.45); }
    else if (kind === 'end') { this.tone(at, 1175, 0.22); this.tone(at + 0.3, 1175, 0.22); this.tone(at + 0.6, 1568, 0.8); }
    else if (kind === 'tap') this.tone(at, 1568, 0.06, 0.12);
  },
  cancelAll() {
    for (const n of this.nodes) { try { n.stop(); } catch { /* already stopped */ } }
    this.nodes.clear();
  },
};
// Any first touch unlocks audio (covers a restored run that never got a Start tap).
addEventListener('pointerdown', () => Sound.unlock(), { once: true, capture: true });

// Browsers refuse (and log an error) before the first tap, e.g. on a restored run.
const vibrate = pattern => {
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  try { navigator.vibrate?.(pattern); } catch { /* unsupported */ }
};

function setMuted(m) {
  Sound.muted = m;
  store.set('muted', m);
  if (m) { Sound.cancelAll(); forgetFutureBeeps(); }
  for (const id of ['mute-btn', 'run-mute']) {
    const b = $(id);
    b.setAttribute('aria-pressed', String(m));
    b.setAttribute('aria-label', m ? 'Unmute sounds' : 'Mute sounds');
    b.replaceChildren(icon(m ? 'mute' : 'vol'));
  }
}
$('mute-btn').addEventListener('click', () => setMuted(!Sound.muted));
$('run-mute').addEventListener('click', () => setMuted(!Sound.muted));

/* ---------- wake lock ---------- */

const Wake = {
  sentinel: null,
  wanted: false,
  async acquire() {
    this.wanted = true;
    if (!('wakeLock' in navigator) || this.sentinel || document.visibilityState !== 'visible') return;
    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.addEventListener('release', () => { this.sentinel = null; });
    } catch { /* battery saver, or not allowed */ }
  },
  release() {
    this.wanted = false;
    this.sentinel?.release().catch(() => {});
    this.sentinel = null;
  },
};

/* ---------- setup form ---------- */

const MODE_DESC = {
  emom: 'Every minute on the minute: a new round starts every interval. Movements alternate round by round.',
  amrap: 'As many rounds as possible before the clock runs out. Tap +1 for each round you finish.',
  intervals: 'Work and rest on repeat, Tabata style. The last rest is skipped.',
  fortime: 'The clock counts up until you finish. Optional rounds (with rest between) and a time cap.',
  stopwatch: 'A plain stopwatch with laps.',
};
const FIELD_UI = {
  rounds: { label: 'Rounds', step: 1, kind: 'count' },
  interval: { label: 'Every', name: 'interval', step: 15, kind: 'dur' },
  time: { label: 'Time', step: 60, kind: 'dur' },
  work: { label: 'Work', step: 5, kind: 'dur' },
  rest: { label: 'Rest', step: 5, kind: 'dur' },
  cap: { label: 'Time cap', step: 60, kind: 'dur', zero: 'No cap' },
  sets: { label: 'Sets', step: 1, kind: 'count' },
  setrest: { label: 'Rest between sets', name: 'set rest', step: 15, kind: 'dur', zero: 'Same as rest' },
};
const fieldUI = (mode, field) => {
  const ui = { ...FIELD_UI[field] };
  if (mode === 'fortime' && field === 'rounds') Object.assign(ui, { label: 'Rounds', zero: 'Any' });
  if (mode === 'fortime' && field === 'rest') Object.assign(ui, { label: 'Rest between rounds', zero: 'None', step: 15 });
  return ui;
};
const fieldLimits = (mode, field) => (mode === 'fortime' && field === 'rounds' ? [0, 100] : LIMITS[field]);
const showValue = (v, ui) => {
  if (!v && ui.zero) return '';
  if (ui.kind === 'count') return String(v);
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
};

let cfg = normalizeConfig(store.get('last', { mode: 'emom' }));

function renderModes() {
  for (const b of $('modes').children) {
    const on = b.dataset.mode === cfg.mode;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('mode-desc').textContent = MODE_DESC[cfg.mode];
}

function renderFields() {
  const box = $('fields');
  box.replaceChildren();
  const fields = Object.keys(MODE_FIELDS[cfg.mode]);
  $('field-hint').hidden = !fields.some(f => FIELD_UI[f].kind === 'dur');
  for (const field of fields) {
    const ui = fieldUI(cfg.mode, field);
    const id = `f-${field}`;
    const input = el('input', {
      id, type: 'text', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'done',
      inputmode: ui.kind === 'count' ? 'numeric' : null, placeholder: ui.zero || '',
    });
    input.value = showValue(cfg[field], ui);
    const commit = () => {
      const raw = input.value.trim();
      let n = raw === '' && ui.zero ? 0 : parseDuration(raw);
      if (ui.kind === 'count' && /^\d+$/.test(raw)) n = parseInt(raw, 10);
      if (!Number.isNaN(n)) cfg[field] = clampField(field, n);
      input.value = showValue(cfg[field], ui);
      changed();
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { commit(); input.blur(); } });
    const stepBtn = (dir) => {
      const b = el('button', { type: 'button', 'aria-label': `${dir < 0 ? 'Decrease' : 'Increase'} ${(ui.name || ui.label).toLowerCase()}` }, icon(dir < 0 ? 'minus' : 'plus'));
      holdRepeat(b, () => {
        cfg[field] = clampField(field, stepValue(cfg[field], dir, ui, field));
        input.value = showValue(cfg[field], ui);
        changed();
      });
      return b;
    };
    box.append(el('div', {},
      el('label', { class: 'label', for: id, text: ui.label }),
      el('div', { class: 'stepper-row' }, stepBtn(-1), input, stepBtn(1)),
    ));
  }
}

function clampField(field, n) {
  const [lo, hi] = fieldLimits(cfg.mode, field);
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

// Durations step in friendlier increments as they grow.
function stepValue(v, dir, ui, field) {
  if (ui.kind === 'count') return v + dir;
  let step = ui.step;
  if (field === 'work' || field === 'rest' || field === 'setrest') step = v + (dir > 0 ? 0 : -1) >= 120 ? 15 : 5;
  if (field === 'interval') step = v + (dir > 0 ? 0 : -1) >= 120 ? 30 : 15;
  const snapped = dir > 0 ? Math.floor(v / step) * step + step : Math.ceil(v / step) * step - step;
  if (field === 'interval' && snapped < LIMITS.interval[0]) return LIMITS.interval[0];
  return snapped;
}

// Press and hold a stepper button to repeat, faster the longer you hold.
function holdRepeat(btn, fn) {
  let timer = null;
  let count = 0;
  const stop = () => { clearTimeout(timer); timer = null; };
  btn.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    btn.setPointerCapture?.(e.pointerId);
    fn();
    count = 0;
    const loop = () => { fn(); count++; timer = setTimeout(loop, count > 10 ? 50 : 110); };
    timer = setTimeout(loop, 420);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) btn.addEventListener(ev, stop);
  // Keyboard users: Enter/Space fire a click without pointer events.
  btn.addEventListener('click', e => { if (e.detail === 0) fn(); });
}

function renderDetails() {
  $('f-title').value = cfg.title;
  $('f-moves').value = cfg.moves.join('\n');
  const cd = $('f-countdown');
  if (![...cd.options].some(o => +o.value === cfg.countdown)) {
    const opt = el('option', { value: cfg.countdown, text: `${cfg.countdown} seconds` });
    cd.insertBefore(opt, [...cd.options].find(o => +o.value > cfg.countdown) || null);
  }
  cd.value = String(cfg.countdown);
}

function renderSummary() {
  $('sum-title').textContent = displayTitle(cfg);
  $('sum-text').textContent = summarize(cfg);
  const cycles = CYCLE_MODES.includes(cfg.mode);
  $('alt-row').hidden = !cycles || cfg.moves.length < 2;
  $('f-alt').checked = cfg.alternate !== false;
  $('moves-hint').textContent = cycles && cfg.alternate !== false && cfg.moves.length >= 2
    ? 'One movement per round, in turn: the current one is shown big.'
    : 'All shown on the timer while it runs.';
}

function changed() {
  renderSummary();
  store.set('last', cfg);
}

function setConfig(next) {
  cfg = normalizeConfig(next);
  renderModes();
  renderFields();
  renderDetails();
  changed();
}

$('modes').addEventListener('click', e => {
  const b = e.target.closest('button[data-mode]');
  if (!b || b.dataset.mode === cfg.mode) return;
  setConfig({ ...cfg, mode: b.dataset.mode });
});
$('modes').addEventListener('keydown', e => {
  const dirs = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  if (!(e.key in dirs)) return;
  e.preventDefault();
  const i = (MODES.indexOf(cfg.mode) + dirs[e.key] + MODES.length) % MODES.length;
  setConfig({ ...cfg, mode: MODES[i] });
  $('modes').querySelector(`[data-mode="${MODES[i]}"]`).focus();
});
$('f-title').addEventListener('input', () => { cfg.title = $('f-title').value.slice(0, 80); changed(); });
$('f-title').addEventListener('change', () => { cfg = normalizeConfig(cfg); $('f-title').value = cfg.title; changed(); });
$('f-moves').addEventListener('input', () => { cfg.moves = normalizeConfig({ ...cfg, moves: $('f-moves').value.split('\n') }).moves; changed(); });
$('f-alt').addEventListener('change', () => { cfg.alternate = $('f-alt').checked; changed(); });
$('f-countdown').addEventListener('change', () => { cfg.countdown = +$('f-countdown').value; changed(); });

$('start-btn').addEventListener('click', () => {
  // Commit a field still being typed in.
  document.activeElement?.dispatchEvent?.(new Event('change'));
  openRun(cfg, { autostart: true });
});

$('save-btn').addEventListener('click', () => {
  const presets = store.get('presets', []);
  const name = displayTitle(cfg);
  const hash = configToHash(cfg);
  const existing = presets.findIndex(p => configToHash(p.cfg) === hash);
  if (existing >= 0) { toast('Already saved'); return; }
  presets.unshift({ id: Date.now().toString(36), name, cfg: normalizeConfig(cfg) });
  store.set('presets', presets.slice(0, 50));
  renderPresets();
  toast(`Saved “${name}”`);
});

function shareUrl(c) {
  return location.origin + location.pathname + configToHash(c);
}
$('link-btn').addEventListener('click', async () => {
  const url = shareUrl(cfg);
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  } catch {
    // No clipboard access: show the link in the page, selected, so it can be copied by hand
    const box = $('link-fallback'), field = $('link-field');
    box.hidden = false;
    field.value = url;
    field.focus();
    field.select();
  }
});

/* ---------- presets & recent ---------- */

const BUILT_IN = [
  { name: 'Tabata', cfg: { mode: 'tabata' } },
  { name: 'EMOM 10', cfg: { mode: 'emom', rounds: 10, interval: 60 } },
  { name: 'Cindy', cfg: { mode: 'amrap', time: 1200, title: 'Cindy', moves: ['5 pull-ups', '10 push-ups', '15 air squats'] } },
  { name: 'Fran', cfg: { mode: 'fortime', cap: 600, title: 'Fran', moves: ['21-15-9', 'Thrusters', 'Pull-ups'] } },
  { name: '5 rounds, 2 min rest', cfg: { mode: 'fortime', rounds: 5, rest: 120, title: '5 rounds, 2 min rest' } },
  { name: 'Every 2 min × 6', cfg: { mode: 'emom', rounds: 6, interval: 120, title: 'Every 2 min × 6' } },
];

function itemRow(c, title, sub, onDelete) {
  const n = normalizeConfig(c);
  const load = el('button', { type: 'button', class: 'load', onclick: () => { setConfig(n); scrollTo({ top: 0, behavior: 'smooth' }); toast(`Loaded “${title}”`); } },
    el('span', { class: 'badge', text: MODE_NAMES[n.mode] }),
    el('span', { class: 'txt' }, el('strong', { text: title }), el('span', { text: sub })),
  );
  return el('li', { class: 'item' }, load,
    onDelete ? el('button', { type: 'button', class: 'del', 'aria-label': `Delete ${title}`, onclick: onDelete }, icon('trash')) : null);
}

function renderPresets() {
  const list = $('presets');
  const saved = store.get('presets', []);
  list.replaceChildren(
    ...saved.map(p => itemRow(p.cfg, p.name, summarize(normalizeConfig(p.cfg)), () => {
      // Delete at once; Undo puts it back where it was
      const before = store.get('presets', []);
      const at = before.findIndex(x => x.id === p.id);
      store.set('presets', before.filter(x => x.id !== p.id));
      renderPresets();
      toast(`Deleted “${p.name}”`, { undo: () => {
        const now = store.get('presets', []);
        if (now.some(x => x.id === p.id)) return;
        now.splice(Math.min(Math.max(at, 0), now.length), 0, p);
        store.set('presets', now);
        renderPresets();
      } });
    })),
    ...BUILT_IN.map(p => itemRow(p.cfg, p.name, summarize(normalizeConfig(p.cfg)))),
  );
}

const dateFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function renderRecent() {
  const recent = store.get('recent', []);
  $('recent').replaceChildren(...recent.map(r => {
    const when = dateFmt.format(new Date(r.at));
    return itemRow(r.cfg, displayTitle(normalizeConfig(r.cfg)), `${when} · ${r.result}`);
  }));
  $('recent-empty').hidden = recent.length > 0;
  $('clear-recent').hidden = recent.length === 0;
}
$('clear-recent').addEventListener('click', () => {
  if (!confirm('Clear the list of recent workouts?')) return;
  store.del('recent');
  renderRecent();
});

function addRecent(c, result) {
  const recent = store.get('recent', []);
  recent.unshift({ at: new Date().toISOString(), cfg: normalizeConfig(c), result });
  store.set('recent', recent.slice(0, 25));
  renderRecent();
}

/* ---------- the run screen ---------- */

const LOOKAHEAD_VISIBLE = 1.5; // seconds of beeps queued ahead in the audio clock
const LOOKAHEAD_HIDDEN = 70;   // hidden tabs may only tick once a minute

const run = {
  cfg: null,
  tl: null,
  status: 'idle', // ready | running | paused | done
  base: 0,        // elapsed seconds when the clock was last anchored
  anchorPerf: 0,  // performance.now() at the anchor
  anchorWall: 0,  // Date.now() at the anchor (to survive sleep and reloads)
  closes: [],     // elapsed times that ended open segments (For Time rounds)
  taps: [],       // elapsed times of round / lap taps (AMRAP, Stopwatch)
  lastIndex: -1,
  scheduled: new Map(), // beep key -> elapsed time it is due
  final: null,
  pushed: false,
  pushedHref: '',
  fromLink: false,
};
const runEl = $('run');

function elapsedNow() {
  return run.status === 'running' ? run.base + (performance.now() - run.anchorPerf) / 1000 : run.base;
}

function anchor() {
  run.anchorPerf = performance.now();
  run.anchorWall = Date.now();
}

function persist() {
  if (run.status === 'running' || run.status === 'paused') {
    store.set('active', {
      cfg: run.cfg, status: run.status, base: run.base, anchorWall: run.anchorWall,
      closes: run.closes, taps: run.taps, savedAt: Date.now(),
    });
  } else store.del('active');
}

function openRun(c, { autostart = false, fromLink = false } = {}) {
  hideToast();
  run.cfg = normalizeConfig(c);
  run.tl = buildTimeline(run.cfg);
  run.fromLink = fromLink;
  resetRunState();
  showRun(true);
  if (autostart) start();
  else render();
}

function resetRunState() {
  Sound.cancelAll();
  run.status = 'ready';
  run.base = 0;
  run.closes = [];
  run.taps = [];
  run.lastIndex = -1;
  run.scheduled.clear();
  run.final = null;
}

function showRun(on) {
  if (on && runEl.hidden) {
    runEl.hidden = false;
    $('setup').inert = true;
    $('setup').setAttribute('aria-hidden', 'true');
    document.body.classList.add('running-view');
    if (!run.pushed) { history.pushState({ wodRun: true }, '', location.href); run.pushed = true; run.pushedHref = location.href; }
    $('ctl-main').focus({ preventScroll: true });
  } else if (!on && !runEl.hidden) {
    runEl.hidden = true;
    $('setup').inert = false;
    $('setup').removeAttribute('aria-hidden');
    document.body.classList.remove('running-view');
    document.title = 'WOD Timer';
    flushSyncRender();
    $('start-btn').focus({ preventScroll: true });
  }
  updateThemeColor();
}

function closeRun() {
  Sound.cancelAll();
  Wake.release();
  stopLoop();
  run.status = 'idle';
  persist();
  if (document.fullscreenElement) exitFullscreen();
  // Step back over the entry pushed when the timer opened, then drop the link's hash so a
  // reload lands on the setup screen. The hash is stripped only after the back navigation,
  // or going back to the entry that still has it would reopen the link.
  if (run.pushed) { run.pushed = false; closingViaBack = true; history.back(); } else stripLinkHash();
  showRun(false);
}
let closingViaBack = false;
function stripLinkHash() {
  if (run.fromLink && location.hash) history.replaceState(null, '', location.pathname + location.search);
  run.fromLink = false;
}

function start() {
  Sound.unlock();
  resetRunState();
  run.status = 'running';
  anchor();
  Wake.acquire();
  store.set('last', run.cfg);
  persist();
  startLoop();
  tick();
}

function pause() {
  if (run.status !== 'running') return;
  run.base = elapsedNow();
  run.status = 'paused';
  Sound.cancelAll();
  forgetFutureBeeps();
  persist();
  render();
}

function resume() {
  if (run.status !== 'paused') return;
  Sound.unlock();
  run.status = 'running';
  anchor();
  Wake.acquire();
  persist();
  startLoop();
  tick();
}

/** End now (from pause): records what was done. */
function endEarly() {
  const t = run.base;
  const st = stateAt(run.tl, run.closes, t);
  finish({ ...st, elapsed: Math.max(0, t - run.tl.prep) }, true);
}

function finish(st, early = false) {
  if (st.done) run.base = st.end;
  else run.base = elapsedNow();
  run.status = 'done';
  stopLoop();
  Wake.release();
  const c = run.cfg;
  const time = formatClock(st.elapsed);
  let result;
  if (c.mode === 'amrap') result = `${run.taps.length} ${run.taps.length === 1 ? 'round' : 'rounds'}${early ? ` in ${time}` : ''}`;
  else if (c.mode === 'fortime') {
    const done = run.closes.length;
    if (st.capped) result = `Time cap ${formatClock(c.cap)}${c.rounds ? ` · ${done}/${c.rounds} rounds` : ''}`;
    else if (early) result = `Stopped at ${time}${c.rounds ? ` · ${done}/${c.rounds} rounds` : ''}`;
    else result = `Finished in ${time}`;
  } else if (c.mode === 'stopwatch') result = `${time}${run.taps.length ? ` · ${run.taps.length} laps` : ''}`;
  else result = early ? `Stopped at ${time}` : `Completed · ${time}`;
  const span = c.cap || totalDuration(c);
  const progress = early && !st.capped ? (span > 0 && c.mode !== 'stopwatch' ? Math.min(1, st.elapsed / span) : 0) : 1;
  run.final = { result, elapsed: st.elapsed, capped: st.capped, progress };
  if (st.elapsed >= 1) addRecent(c, result);
  if (!early) vibrate([300, 120, 300, 120, 600]);
  persist();
  render();
}

/* Beep scheduling: queue beeps ahead on the audio clock so they land on time even when
   timers are throttled. Keys remember what is already queued. */
function scheduleBeeps(t) {
  const ctx = Sound.ctx;
  if (Sound.muted || !ctx || ctx.state !== 'running') return;
  const ahead = document.hidden ? LOOKAHEAD_HIDDEN : LOOKAHEAD_VISIBLE;
  for (const ev of beepEvents(run.tl, run.closes)) {
    const dt = ev.t - t;
    if (dt > ahead) break;
    const key = `${ev.t.toFixed(3)}${ev.kind}`;
    if (run.scheduled.has(key)) continue;
    run.scheduled.set(key, ev.t);
    if (dt < -0.6) continue; // missed (tab was asleep): don't play stale beeps
    Sound.play(ev.kind, ctx.currentTime + Math.max(0, dt));
  }
}
function forgetFutureBeeps() {
  const t = elapsedNow();
  for (const [k, at] of run.scheduled) if (at > t - 0.05) run.scheduled.delete(k);
}

let raf = 0;
let interval = 0;
function startLoop() {
  stopLoop();
  const frame = () => { tick(); raf = requestAnimationFrame(frame); };
  raf = requestAnimationFrame(frame);
  // rAF stops in background tabs; this keeps beeps queued and the title current.
  interval = setInterval(tick, 250);
}
function stopLoop() {
  cancelAnimationFrame(raf);
  clearInterval(interval);
  raf = 0;
  interval = 0;
}

function tick() {
  if (run.status !== 'running') return;
  const t = elapsedNow();
  const st = stateAt(run.tl, run.closes, t);
  scheduleBeeps(t);
  if (st.index !== run.lastIndex) {
    if (run.lastIndex >= 0 && !st.done) vibrate(st.seg.phase === 'rest' ? [180, 90, 180] : 450);
    run.lastIndex = st.index;
  }
  if (st.done) { finish(st); return; }
  render(st, t);
}

// Text writes only when something changed: this runs every frame.
const last = new Map();
function setText(id, text) {
  if (last.get(id) === text) return;
  last.set(id, text);
  $(id).textContent = text;
}
function setAttr(node, name, value) {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

function initialDigits(c) {
  switch (c.mode) {
    case 'emom': return formatClock(c.interval);
    case 'amrap': return formatClock(c.time);
    case 'intervals': return formatClock(c.work);
    default: return formatClock(0);
  }
}

function render(st, t) {
  const c = run.cfg;
  if (!c) return;
  if (!st) { t = run.base; st = stateAt(run.tl, run.closes, t); }
  const status = run.status;
  let phase = 'ready';
  let phaseText = '';
  let roundText = '';
  let digits = '';
  let tenths = '';
  let move = '';
  let next = '';
  let progress = 0;
  let elapsedText = '';
  let leftText = '';
  const seg = st.seg;
  const total = totalDuration(c);

  if (status === 'ready') {
    phaseText = 'Ready';
    roundText = MODE_NAMES[c.mode];
    digits = initialDigits(c);
    next = summarize(c);
    if (CYCLE_MODES.includes(c.mode) && c.alternate && c.moves.length) move = c.moves[0];
  } else if (status === 'done') {
    phase = 'done';
    phaseText = run.final?.capped ? 'Time cap' : 'Done';
    digits = formatClock(run.final?.elapsed ?? 0);
    roundText = '';
    move = run.final?.result ?? '';
    progress = run.final?.progress ?? 1;
  } else {
    phase = seg ? seg.phase : 'work';
    const countUp = (c.mode === 'fortime' || c.mode === 'stopwatch') && phase !== 'prep';
    if (phase === 'prep') {
      phaseText = 'Get ready';
      digits = String(Math.max(1, Math.ceil(st.segRemaining - 1e-6)));
      const first = run.tl.segs.find(s => s.phase === 'work');
      move = first?.label ? first.label : '';
      if (CYCLE_MODES.includes(c.mode)) roundText = run.tl.sets > 1 ? `Round 1 / ${run.tl.rounds} · Set 1 / ${run.tl.sets}` : `Round 1 / ${run.tl.rounds}`;
      progress = st.segElapsed / seg.dur;
    } else if (countUp) {
      const resting = phase === 'rest';
      const perRound = c.mode === 'fortime' && c.rest > 0;
      phaseText = resting ? 'Rest' : c.mode === 'stopwatch' ? 'Stopwatch' : 'Go';
      if (resting) {
        digits = formatClock(Math.ceil(st.segRemaining - 1e-6));
        progress = st.segElapsed / seg.dur;
      } else {
        const shown = perRound ? st.segElapsed : st.elapsed;
        digits = formatClock(shown);
        if (c.mode === 'stopwatch') tenths = `.${Math.floor((shown * 10) % 10)}`;
        progress = run.tl.cap ? st.elapsed / run.tl.cap : 0;
      }
      if (c.mode === 'fortime' && c.rounds) roundText = resting ? `Next: round ${seg.round + 1} / ${c.rounds}` : `Round ${seg.round} / ${c.rounds}`;
      if (c.mode === 'stopwatch' && run.taps.length) roundText = `Lap ${run.taps.length + 1}`;
      elapsedText = perRound ? `Total ${formatClock(st.elapsed)}` : '';
      if (run.tl.cap) leftText = `Cap ${formatClock(run.tl.cap)} · ${formatClock(Math.ceil(run.tl.cap - st.elapsed - 1e-6))} left`;
    } else {
      const resting = phase === 'rest';
      phaseText = resting ? 'Rest' : 'Work';
      digits = formatClock(Math.ceil(st.segRemaining - 1e-6));
      progress = st.segElapsed / seg.dur;
      const sets = run.tl.sets;
      if (c.mode === 'amrap') roundText = `${run.taps.length} ${run.taps.length === 1 ? 'round' : 'rounds'}`;
      else if (resting && seg.setBreak) roundText = `Next: set ${seg.set + 1} / ${sets}`;
      else if (resting) roundText = `Next: ${seg.round + 1} / ${run.tl.rounds}${sets > 1 ? ` · Set ${seg.set} / ${sets}` : ''}`;
      else roundText = `Round ${seg.round} / ${run.tl.rounds}${sets > 1 ? ` · Set ${seg.set} / ${sets}` : ''}`;
      if (CYCLE_MODES.includes(c.mode) && c.alternate) {
        if (resting) move = seg.label ? `Next: ${seg.label}` : '';
        else {
          move = seg.label;
          const upcoming = run.tl.segs.slice(st.index + 1).find(s => s.phase === 'work');
          if (upcoming?.label && c.moves.length > 1) next = `Next: ${upcoming.label}`;
        }
      }
      elapsedText = `Elapsed ${formatClock(st.elapsed)}`;
      if (Number.isFinite(total) && c.mode !== 'amrap') leftText = `Left ${formatClock(Math.ceil(total - st.elapsed - 1e-6))}`;
    }
    if (status === 'paused') phaseText = 'Paused';
  }

  // Phase and status drive the colours.
  setAttr(runEl, 'data-phase', phase);
  setAttr(runEl, 'data-status', status);
  setText('run-title', displayTitle(c));
  setText('run-phase', phaseText);
  setText('run-round', roundText);
  const digitsEl = $('run-digits');
  // 9:59, not 09:59: the leading zero only costs width
  const shownDigits = digits.replace(/^0(\d:)/, '$1');
  const key = shownDigits + tenths;
  if (last.get('digits') !== key) {
    last.set('digits', key);
    digitsEl.textContent = shownDigits;
    if (tenths) digitsEl.append(el('span', { class: 'tenths', text: tenths }));
    digitsEl.className = `digits len-${shownDigits.length}`;
    digitsEl.setAttribute('aria-label', `${phaseText} ${digits}`);
  }
  const docTitle = status === 'running' ? `${digits} · ${phaseText} · WOD Timer` : status === 'done' ? `${phaseText} · WOD Timer` : 'WOD Timer';
  if (document.title !== docTitle) document.title = docTitle;
  setText('run-move', move);
  setText('run-next', next);
  setText('run-elapsed', elapsedText);
  setText('run-left', leftText);
  $('run-bar').style.width = `${Math.min(100, Math.max(0, progress * 100)).toFixed(2)}%`;

  // Movement chips for whole-workout formats (AMRAP, For Time).
  const allMoves = c.mode === 'amrap' || c.mode === 'fortime' || (CYCLE_MODES.includes(c.mode) && !c.alternate);
  const showList = (allMoves || (status === 'ready' && c.moves.length > 1)) && status !== 'done';
  const listKey = showList ? c.moves.join('\n') : '';
  if (last.get('moves') !== listKey) {
    last.set('moves', listKey);
    $('run-moves').replaceChildren(...(showList ? c.moves.map(m => el('li', { text: m })) : []));
  }
  const splitTimes = c.mode === 'fortime' ? run.closes.map(x => x - run.tl.prep) : run.taps.map(x => x - run.tl.prep);
  const splits = splitTimes.length && (c.mode !== 'fortime' || !c.rest)
    ? splitTimes.slice(-6).map((x, i, arr) => {
      const n = splitTimes.length - arr.length + i;
      const prev = n > 0 ? splitTimes[n - 1] : 0;
      return `${n + 1}: ${formatClock(x - prev)}`;
    }).join('   ')
    : '';
  setText('run-splits', splits);
  renderControls(status, st);
}

function setCtl(btn, spec) {
  const sig = spec ? `${spec.icon}|${spec.label}|${spec.disabled ? 1 : 0}` : 'none';
  if (btn.dataset.sig === sig) return;
  btn.dataset.sig = sig;
  btn.classList.toggle('placeholder', !spec);
  btn.disabled = !spec || !!spec.disabled;
  btn.setAttribute('aria-hidden', spec ? 'false' : 'true');
  btn.tabIndex = spec ? 0 : -1;
  btn.replaceChildren(...(spec ? [icon(spec.icon), el('span', { text: spec.label })] : []));
  btn.onclick = spec ? spec.action : null;
  if (spec?.aria) btn.setAttribute('aria-label', spec.aria); else btn.removeAttribute('aria-label');
}

function tapSpec(st) {
  const c = run.cfg;
  const working = st.seg && st.seg.phase === 'work';
  if (c.mode === 'amrap') return { icon: 'plus', label: 'Round', aria: 'Add a round', action: tapRound, disabled: !working };
  if (c.mode === 'stopwatch') return { icon: 'flag', label: 'Lap', action: tapRound, disabled: !working };
  if (c.mode === 'fortime') {
    const lastRound = !c.rounds || (st.seg && st.seg.round === c.rounds);
    return { icon: lastRound ? 'check' : 'plus', label: lastRound ? 'Finish' : 'Round done', action: tapRound, disabled: !working };
  }
  return null;
}

function renderControls(status, st) {
  const c = run.cfg;
  const L = $('ctl-left');
  const M = $('ctl-main');
  const R = $('ctl-right');
  $('run-exit').classList.toggle('placeholder', status === 'running');
  $('run-exit').disabled = status === 'running';
  if (status === 'ready') {
    setCtl(L, { icon: 'edit', label: 'Edit', action: () => { setConfig(run.cfg); closeRun(); } });
    setCtl(M, { icon: 'play', label: 'Start', action: start });
    setCtl(R, null);
  } else if (status === 'running') {
    setCtl(L, c.mode === 'amrap' ? { icon: 'minus', label: 'Undo', aria: 'Remove a round', action: untapRound, disabled: !run.taps.length } : null);
    setCtl(M, { icon: 'pause', label: 'Pause', action: pause });
    setCtl(R, tapSpec(st));
  } else if (status === 'paused') {
    setCtl(L, { icon: 'reset', label: 'Reset', action: () => { resetRunState(); stopLoop(); Wake.release(); persist(); render(); } });
    setCtl(M, { icon: 'play', label: 'Resume', action: resume });
    setCtl(R, { icon: 'stop', label: 'End', aria: 'End the workout now', action: endEarly });
  } else if (status === 'done') {
    setCtl(L, { icon: 'edit', label: 'Edit', action: () => { setConfig(run.cfg); closeRun(); } });
    setCtl(M, { icon: 'reset', label: 'Again', action: start });
    setCtl(R, null);
  }
}

function tapRound() {
  if (run.status !== 'running') return;
  const t = elapsedNow();
  const st = stateAt(run.tl, run.closes, t);
  if (!st.seg || st.seg.phase !== 'work') return;
  if (run.cfg.mode === 'fortime') {
    run.closes.push(t);
    Sound.cancelAll();
    forgetFutureBeeps();
  } else run.taps.push(t);
  if (Sound.ctx && !Sound.muted) Sound.play('tap', Sound.ctx.currentTime);
  vibrate(40);
  persist();
  tick();
}
function untapRound() {
  if (run.status !== 'running' || !run.taps.length) return;
  run.taps.pop();
  persist();
  tick();
}

$('run-exit').addEventListener('click', closeRun);

/* ---------- fullscreen ---------- */

const fsSupported = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
function exitFullscreen() { (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {}); }
function toggleFullscreen() {
  if (!fsSupported) return;
  if (document.fullscreenElement || document.webkitFullscreenElement) exitFullscreen();
  else {
    const root = document.documentElement;
    const req = root.requestFullscreen || root.webkitRequestFullscreen;
    req?.call(root, { navigationUI: 'hide' })?.catch?.(() => toast('Full screen is not available here'));
  }
}
$('run-fs').hidden = !fsSupported;
$('run-fs').addEventListener('click', toggleFullscreen);
for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) {
  document.addEventListener(ev, () => {
    const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
    $('run-fs').replaceChildren(icon(on ? 'min' : 'max'));
    $('run-fs').setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
  });
}

/* ---------- theme-color follows the run phase ---------- */

function updateThemeColor() {
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  let color = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  if (!runEl.hidden) color = getComputedStyle(runEl).getPropertyValue('--bg-ph').trim() || color;
  for (const m of metas) m.setAttribute('content', color);
}
new MutationObserver(() => updateThemeColor()).observe(runEl, { attributes: true, attributeFilter: ['data-phase'] });

/* ---------- keyboard ---------- */

addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if (runEl.hidden) {
    if (!typing && (e.key === 'm' || e.key === 'M')) setMuted(!Sound.muted);
    return;
  }
  const k = e.key;
  if (k === ' ' || k === 'Spacebar') {
    if (e.target.closest?.('button') && e.target !== $('ctl-main')) return; // let the focused button act
    e.preventDefault();
    if (run.status === 'running') pause();
    else if (run.status === 'paused') resume();
    else if (run.status === 'ready' || run.status === 'done') start();
  } else if ((k === 'Enter' && !e.target.closest?.('button')) || k === '+' || k === '=' || k === 'ArrowUp') {
    e.preventDefault();
    tapRound();
  } else if (k === '-' || k === 'ArrowDown') {
    e.preventDefault();
    untapRound();
  } else if (k === 'f' || k === 'F') toggleFullscreen();
  else if (k === 'm' || k === 'M') setMuted(!Sound.muted);
  else if (k === 'Escape' && run.status !== 'running' && !document.fullscreenElement) closeRun();
});

/* ---------- visibility: wake lock and clock drift ---------- */

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (Wake.wanted) Wake.acquire();
  if (run.status === 'running') {
    // performance.now() can stop while a phone sleeps; the wall clock keeps going.
    const wall = run.base + (Date.now() - run.anchorWall) / 1000;
    const perf = elapsedNow();
    if (wall - perf > 1) run.anchorPerf -= (wall - perf) * 1000;
    Sound.ensure();
    tick();
  }
});

// Android back button: pause instead of leaving mid-workout; close the timer otherwise.
addEventListener('popstate', () => {
  if (closingViaBack) { closingViaBack = false; stripLinkHash(); return; }
  if (runEl.hidden || !run.pushed) return;
  // A new workout link opened in this tab: hashchange loads it, this is not "back".
  if (location.href !== run.pushedHref && parseHash(location.hash)?.config) { run.pushed = false; return; }
  run.pushed = false;
  if (run.status === 'running') {
    pause();
    history.pushState({ wodRun: true }, '', location.href);
    run.pushed = true;
    run.pushedHref = location.href;
    toast('Paused. Close the timer with ×');
    return;
  }
  closeRun();
});

/* ---------- deep links and restore ---------- */

function applyHash({ initial = false } = {}) {
  const parsed = parseHash(location.hash);
  if (!parsed) { $('link-banner').hidden = true; return false; }
  if (run.status === 'running' || run.status === 'paused') {
    toast('Finish or close the current workout to open that link');
    return false;
  }
  const banner = $('link-banner');
  if (parsed.errors.length) {
    $('link-banner-title').textContent = parsed.config ? 'Part of that link could not be read, so defaults were used.' : 'That link could not be read.';
    $('link-errors').replaceChildren(...parsed.errors.slice(0, 6).map(m => el('li', { text: m })));
    banner.hidden = false;
  } else banner.hidden = true;
  if (!parsed.config) {
    history.replaceState(history.state, '', location.pathname + location.search);
    return false;
  }
  setConfig(parsed.config);
  openRun(parsed.config, { fromLink: true });
  if (parsed.errors.length && !initial) toast('Some link values were replaced with defaults');
  return true;
}
$('link-banner-close').addEventListener('click', () => { $('link-banner').hidden = true; });
addEventListener('hashchange', () => applyHash());

function restoreActive() {
  const a = store.get('active', null);
  if (!a || !a.cfg) return false;
  const c = normalizeConfig(a.cfg);
  const elapsed = a.base + (a.status === 'running' ? (Date.now() - a.anchorWall) / 1000 : 0);
  if (!(elapsed >= 0) || Date.now() - a.savedAt > 6 * 3600 * 1000) { store.del('active'); return false; }
  const open = () => {
    $('resume-banner').hidden = true;
    run.cfg = c;
    run.tl = buildTimeline(c);
    resetRunState();
    run.closes = Array.isArray(a.closes) ? a.closes.filter(Number.isFinite) : [];
    run.taps = Array.isArray(a.taps) ? a.taps.filter(Number.isFinite) : [];
    run.base = elapsed;
    // Beeps already in the past stay silent.
    for (const ev of beepEvents(run.tl, run.closes)) if (ev.t < elapsed) run.scheduled.set(`${ev.t.toFixed(3)}${ev.kind}`, ev.t);
    showRun(true);
    const st = stateAt(run.tl, run.closes, elapsed);
    run.lastIndex = st.index;
    if (st.done) { run.status = 'running'; anchor(); finish(st); return; }
    run.status = a.status === 'running' ? 'running' : 'paused';
    anchor();
    if (run.status === 'running') { Wake.acquire(); startLoop(); tick(); } else render();
  };
  // A run that was still going reopens by itself; a paused one asks first.
  if (a.status === 'running') { open(); return true; }
  $('resume-text').textContent = `${displayTitle(c)}, paused at ${formatClock(Math.max(0, elapsed - (c.countdown || 0)))}.`;
  $('resume-banner').hidden = false;
  $('resume-open').onclick = open;
  $('resume-discard').onclick = () => { store.del('active'); $('resume-banner').hidden = true; };
  return false;
}

/* ---------- Drive sync (Tuna Sync) ---------- */

/* A pull is written to storage at once (so the next save builds on it) but the lists on the setup screen are only
   repainted when no timer is on screen: a running timer is never touched by a pull. */
let renderAfterRun = false;
function flushSyncRender() {
  if (!renderAfterRun || !runEl.hidden) return;
  renderAfterRun = false;
  renderPresets();
  renderRecent();
}
function registerSync() {
  const ts = window.TunaSync;
  if (!ts || !ts.register) return; // the shared script is missing (offline first visit, blocked): the app works as before
  const replaceAll = (d) => {
    const n = normalizeSyncData(d);
    store.set('presets', n.presets, { quiet: true });
    store.set('recent', n.recent, { quiet: true });
    renderAfterRun = true;
    flushSyncRender();
  };
  ts.register({
    app: 'wod-timer', title: 'WOD Timer', schemaVersion: 1,
    exportData: () => JSON.parse(JSON.stringify(syncObject(store.get('presets', []), store.get('recent', [])))),
    importData: (d) => replaceAll(d),
    clearData: () => replaceAll(null),
    isEmpty: (d) => !d || (!(Array.isArray(d.presets) && d.presets.length) && !(Array.isArray(d.recent) && d.recent.length)),
    summarize: (d) => {
      const p = Array.isArray(d.presets) ? d.presets.length : 0, r = Array.isArray(d.recent) ? d.recent.length : 0;
      return `${p} saved workout${p === 1 ? '' : 's'} · ${r} in history`;
    },
  });
}

/* ---------- boot ---------- */

paintThemeButton();
setMuted(Sound.muted);
setConfig(cfg);
renderPresets();
renderRecent();
if (!restoreActive()) applyHash({ initial: true });
registerSync();
updateThemeColor();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
