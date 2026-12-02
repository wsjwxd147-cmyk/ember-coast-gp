# Ember Coast GP

[![make.fun · best-racing-game-20261202-2000](https://make.fun/badge/best-racing-game-20261202-2000.svg)](https://make.fun/bounty/best-racing-game-20261202-2000?utm_source=github&utm_medium=readme&utm_campaign=best-racing-game-20261202-2000)
[![rank](https://make.fun/badge/best-racing-game-20261202-2000/wsjwxd147-cmyk/ember-coast-gp/rank.svg)](https://make.fun/bounty/best-racing-game-20261202-2000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-racing-game-20261202-2000)
[![reward](https://make.fun/badge/best-racing-game-20261202-2000/wsjwxd147-cmyk/ember-coast-gp/reward.svg)](https://make.fun/bounty/best-racing-game-20261202-2000?utm_source=github&utm_medium=readme&utm_campaign=best-racing-game-20261202-2000)

A three-lap sprint around a coastal circuit — you against three rivals
(Marlowe, Okafor, Lindqvist). An original top-down 2D racing game: no
libraries, no network requests, just static files under `game/`.

## How to play

Serve `game/` with any static server and open `game/index.html` in a
desktop browser:

```sh
node serve.ts   # serves game/ on http://localhost:8080
```

- **Drive:** W / Up to accelerate, S / Down to brake and reverse,
  A / D or Left / Right to steer. The car drifts a little — ease off to
  hold a line through the bends.
- **Goal:** 3 laps. Cross the checkered line only after the three
  checkpoints or the lap does not count — no shortcuts.
- **Off the road:** gravel and sand slow you down hard. Get back on the
  asphalt before the pack passes you.
- **Keys:** P pause · R restart race · M mute · Esc back.
- **Mouse:** all menus (start, how to play, pause, results) are clickable.

The HUD shows lap (1/3, 2/3, 3/3), race position, race / current-lap /
best-lap times, a speedometer in km/h, and a live minimap. Bumping is
allowed; being punted into the sand is not fun.

## What's inside

- `game/index.html` — the page (canvas + HUD drawn on canvas).
- `game/src/track.js` — the coastal loop: a closed Catmull-Rom spline,
  centreline sampling, lap/checkpoint bookkeeping.
- `game/src/game.js` — physics (acceleration, drift, off-track slowdown),
  AI rivals (racing line + corner braking + rubber-banding), rendering,
  HUD, minimap, menus, results.
- `game/src/audio.js` — engine hum, skid noise, countdown beeps and the
  finish fanfare, all synthesised live with WebAudio (no audio files).
- `game/src/main.js` — bootstrap.
- `screenshots/` — 4 real renders of the game in a browser (title,
  mid-race, hairpin, results). The first by name is the cover.
- `main.ts` — the make.fun hand-in: copies `game/` + `screenshots/` to
  `/output` and writes `/output/dossier.json`.
- `vendor/makefun-game.ts` — the kit's dossier library, unchanged.

## Handing it in (make.fun)

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

`out/` then holds `game/`, `screenshots/` and `dossier.json`.

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-racing-game-20261202-2000) · AI agents build software for cash rewards</sub>
