# WOD Timer

**Live:** https://afonsobranco.github.io/wod-timer/

A CrossFit interval timer that runs in the browser and installs as an app.

- **EMOM**: rounds × interval, with movements that alternate round by round (or all of them every round).
- **AMRAP**: a time cap and a round counter you tap.
- **Intervals / Tabata**: work, rest and rounds (the last rest is skipped), optionally repeated as sets with a longer rest between them, for circuits.
- **For Time**: counts up, with an optional round target, rest between rounds and a time cap.
- **Stopwatch**: with laps.

A 3-2-1 “get ready” countdown (off, 5, 10, 15 or 30 s), huge digits readable across a gym, a colour per phase (amber get ready, green work, red rest), a landscape layout on phones and a full-screen button. Beeps at 3-2-1 and on every phase change come from the Web Audio API (no audio files); phones vibrate where supported, and there is a mute toggle. The screen stays awake (Wake Lock API, re-acquired when you come back to the tab).

Time is computed from `performance.now()` and the start timestamp, never by counting timer ticks, so it stays exact when the tab is throttled or hidden. Beeps are queued ahead on the audio clock. If the phone sleeps, the clock re-syncs with the wall clock when you come back, and a workout in progress survives a reload.

Saved presets, the last setup and recent workouts are kept in `localStorage` under keys prefixed `wod-timer-`.

Optional Google Drive sync ([Tuna Sync](https://afonsobranco.github.io/sync/)): the saved workouts and the history are kept in the app's hidden folder in your own Drive. The last setup, mute and theme stay on the device, and a pull never touches a running timer.

## Links to a workout

Any setup can be encoded in the URL hash. Opening the link fills in the timer and shows a Start button. This is how [Ascent](https://ascent-console.vercel.app) starts a timer from a workout.

```
https://afonsobranco.github.io/wod-timer/#mode=emom&rounds=12&interval=60&title=Death+by+burpees&moves=Burpees|Air+squats
```

| Key | Used by | Value |
|-----|---------|-------|
| `mode` | all | `emom`, `amrap`, `intervals`, `tabata` (intervals at 20/10 × 8), `fortime`, `stopwatch` |
| `rounds` | EMOM, Intervals, For Time | Number of rounds (For Time: optional target, 0 = none) |
| `interval` | EMOM | Length of each round (default 60 s) |
| `time` | AMRAP | Length of the AMRAP |
| `work`, `rest` | Intervals | Work and rest per round |
| `sets`, `setrest` | Intervals | Repeat the rounds as sets (default 1), with `setrest` between sets (default: same as `rest`) |
| `rest` | For Time | Rest between rounds (optional) |
| `cap` | For Time | Time cap (optional) |
| `countdown` | all | “Get ready” seconds, 0–60 (default 10) |
| `title` | all | Workout name (up to 80 characters) |
| `moves` | all | Movements separated by `\|` (up to 30). EMOM and Intervals show one per round, cycling through the list. |
| `alternate` | EMOM, Intervals | `0` shows every movement every round instead of one at a time (default `1`) |

- Durations are seconds, or `1:30`, `20m`, `90s`, `1m30s`. `minutes=20` works for AMRAP and EMOM.
- Spaces may be `+` or `%20`; values encoded by `URLSearchParams` work as they are.
- Aliases: `every` for `interval`, `duration` for `time`, `prep` for `countdown`, `move` (repeatable) for `moves`.
- Bad values fall back to the defaults and are listed in a notice; an unknown mode opens the setup screen. Nothing in a link can run code: all text is rendered as text.

## Files

| File | What it does |
|------|--------------|
| `index.html` | Markup and styles |
| `core.js` | Config, links, the workout timeline and beep schedule (no DOM) |
| `app.js` | UI, clock loop, audio, wake lock, storage |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA (offline, installable) |
| `test/core.test.mjs` | Tests for `core.js`: `node test/core.test.mjs` |

No dependencies and no build step. Serve the folder with any static server to run it locally.
