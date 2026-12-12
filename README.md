# makefun-maze-game-1212

[![make.fun · best-maze-game-20261212-1200](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/theo1603/makefun-maze-game-1212/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/theo1603/makefun-maze-game-1212/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)

# Lantern Cartographer

A maze-charting game for desktop Chrome. Every run is a fresh, seeded,
procedurally generated maze wrapped in darkness: you see only as far as your
lantern reaches, and the parchment atlas on the right **fills in as you
explore**. Recover the brass key hidden in a dead end, collect ink stars,
keep your lantern fed with oil, dodge the gloom wisps that hunt you through
the corridors, and slip through the glowing exit portal — against the clock,
with every step counted.

## How to play

- **WASD / arrow keys** — walk (hold to keep walking)
- **Mouse click** on any corridor — pathfind there automatically
- **Enter** — start / next maze · **P** pause · **H** help
- **R** restart the same maze · **N** new seed · **M** mute
- The exit portal is sealed until you hold the **brass key**; its beacon is
  always marked, even through the dark.
- **Ink stars** score +150 each, **lantern oil** widens your light, and a
  **gloom wisp** costs a heart and +5 seconds and sends you back to the
  entrance. Three hearts per maze.
- Finish under **par time** with hearts to spare for a 3-star chart. Mazes
  grow and wisps multiply as levels rise; three difficulties (Apprentice,
  Journeyman, Master) set the starting size and how fast your oil burns.
- Sound is synthesized live with WebAudio — no audio files, no network.

## Run it

Static files, no build step, no dependencies. With Node 22+:

```sh
node serve.ts            # serves game/ on http://localhost:8080
```

Then open <http://localhost:8080> in a desktop browser. Any static file
server pointed at `game/` works too.

To produce the make.fun hand-in (copies `game/` and `screenshots/` and
writes `dossier.json`):

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

Screenshots are staged deterministically via `?shot=start|play|explore|end&seed=1`
(see `shots.json`). MIT licensed; all art is drawn in code on a canvas.
