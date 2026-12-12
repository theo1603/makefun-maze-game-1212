// Lantern Cartographer — chart a procedurally generated maze by lantern
// light, recover the brass key, fill in your atlas as you explore, and slip
// through the exit portal before the gloom wisps catch you.
//
// Controls: WASD / arrow keys to walk (hold to keep walking), mouse click
// on any corridor to pathfind there, P pause, H help, R restart the maze,
// N new seed, M mute, Enter to start / advance.

import { DIRS, makeRng, hashSeed, generateMaze, cellAt, openNeighbours, degree, bfs, findPath, farthestCell } from './maze.js';
import { sfx, setMuted, isMuted } from './audio.js';

const W = 1280, H = 720;
const BOARD = { x: 20, y: 96, w: 884, h: 600 };
const PANEL = { x: 924, y: 96, w: 336, h: 600 };
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

const DIFFICULTIES = [
  { id: 'apprentice', label: 'Apprentice', cols: 19, rows: 13, wisps: 2, drain: 0.35, blurb: 'gentle wisps' },
  { id: 'journeyman', label: 'Journeyman', cols: 23, rows: 15, wisps: 3, drain: 0.55, blurb: 'the classic chart' },
  { id: 'master', label: 'Master', cols: 27, rows: 17, wisps: 4, drain: 0.8, blurb: 'hungry dark' },
];

const params = new URLSearchParams(location.search);
const shotMode = params.get('shot'); // start | play | explore | end (screenshots)
const shotSeed = Number(params.get('seed') || 1);

const game = {
  state: 'title', // title | play | pause | help | win | lose
  difficulty: 1,
  level: 1,
  seed: (Date.now() % 100000) + 7,
  maze: null, cell: 36, ox: 0, oy: 0,
  start: { x: 0, y: 0 }, exit: { x: 0, y: 0 }, keyPos: null,
  player: { x: 0, y: 0, px: 0, py: 0, face: 1, moving: null },
  wisps: [], shards: [], oils: [],
  explored: new Set(), trail: new Set(),
  hasKey: false, hearts: 3, fuel: 100,
  time: 0, steps: 0, score: 0, par: 90, solution: 0,
  heldDir: null, pathQueue: [], stepCooldown: 0,
  invulnUntil: 0, flash: null, message: '', messageUntil: 0,
  buttons: [], hover: null, lastTs: 0, animT: 0, finalStats: null,
};

const key2 = (x, y) => `${x},${y}`;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function say(text) { statusEl.textContent = text; }
function toast(text, secs = 2.6) {
  game.message = text;
  game.messageUntil = game.animT + secs;
  say(text);
}
function lanternRadius() { return 1.7 + (game.fuel / 100) * 1.9; }

function levelSize() {
  const d = DIFFICULTIES[game.difficulty];
  return {
    cols: Math.min(33, d.cols + (game.level - 1) * 2),
    rows: Math.min(19, d.rows + (game.level - 1)),
    wisps: d.wisps + Math.floor((game.level - 1) / 2),
  };
}

/** Pick spread-out far cells for the key, shards, oil and wisps. */
function placeItems(rng, distFromStart) {
  const { maze, start, exit } = game;
  const taken = new Set([key2(start.x, start.y), key2(exit.x, exit.y)]);
  const candidates = maze.cells
    .filter((c) => (distFromStart.get(key2(c.x, c.y)) || 0) >= 6)
    .map((c) => ({ ...c, dist: distFromStart.get(key2(c.x, c.y)), deg: degree(maze, c.x, c.y), jitter: rng() }))
    .sort((a, b) => (b.dist + b.jitter * 14) - (a.dist + a.jitter * 14));
  const pick = (preferDeadEnd, minGap) => {
    const pool = preferDeadEnd ? [...candidates.filter((c) => c.deg === 1), ...candidates] : candidates;
    for (const c of pool) {
      if (taken.has(key2(c.x, c.y))) continue;
      let ok = true;
      for (const t of taken) {
        const [tx, ty] = t.split(',').map(Number);
        if (Math.abs(tx - c.x) + Math.abs(ty - c.y) < minGap) { ok = false; break; }
      }
      if (ok) { taken.add(key2(c.x, c.y)); return { x: c.x, y: c.y }; }
    }
    return null;
  };
  game.keyPos = pick(true, 5);
  // Two ink stars hide in short detours just off the key/exit route (a
  // dead end beside the corridor you must walk), three reward exploring.
  const routeCells = [
    ...(findPath(maze, start.x, start.y, game.keyPos.x, game.keyPos.y) || []),
    ...(findPath(maze, game.keyPos.x, game.keyPos.y, exit.x, exit.y) || []),
  ];
  const route = new Set(routeCells.map((c) => key2(c.x, c.y)));
  // One star glitters on the route itself, about a third of the way in.
  const onRoute = routeCells
    .map((c, i) => ({ ...c, jitter: Math.abs(i / Math.max(1, routeCells.length) - 0.35) }))
    .sort((a, b) => a.jitter - b.jitter);
  const detours = candidates
    .filter((c) => !route.has(key2(c.x, c.y))
      && openNeighbours(maze, c.x, c.y).some((n) => route.has(key2(n.x, n.y))))
    .sort((a, b) => (a.deg - b.deg) || (a.jitter - b.jitter));
  const nearRoute = detours.length >= 2 ? detours : candidates
    .filter((c) => c.dist >= 7 && c.dist <= game.solution + 8)
    .sort((a, b) => a.jitter - b.jitter);
  const pickFrom = (pool, minGap) => {
    for (const c of pool) {
      if (taken.has(key2(c.x, c.y))) continue;
      let ok = true;
      for (const t of taken) {
        const [tx, ty] = t.split(',').map(Number);
        if (Math.abs(tx - c.x) + Math.abs(ty - c.y) < minGap) { ok = false; break; }
      }
      if (ok) { taken.add(key2(c.x, c.y)); return { x: c.x, y: c.y }; }
    }
    return null;
  };
  game.shards = [
    pickFrom(onRoute, 3), pickFrom(nearRoute, 4),
    pick(false, 4), pick(false, 4), pick(false, 4),
  ].filter(Boolean)
    .map((p) => ({ ...p, taken: false }));
  game.oils = Array.from({ length: 2 }, () => pick(false, 5)).filter(Boolean)
    .map((p) => ({ ...p, taken: false }));
  const wispCount = levelSize().wisps;
  game.wisps = Array.from({ length: wispCount }, () => pick(false, 6)).filter(Boolean)
    .map((p) => ({ x: p.x, y: p.y, px: p.x, py: p.y, from: null, moveAt: 0, prev: null }));
}

function newRun(level, seed) {
  game.level = level;
  game.seed = seed;
  const { cols, rows } = levelSize();
  game.maze = generateMaze(cols, rows, hashSeed(`lantern-${seed}-L${level}-D${game.difficulty}`));
  game.cell = Math.floor(Math.min(BOARD.w / cols, BOARD.h / rows));
  game.ox = BOARD.x + Math.floor((BOARD.w - game.cell * cols) / 2);
  game.oy = BOARD.y + Math.floor((BOARD.h - game.cell * rows) / 2);
  game.start = { x: 0, y: rows - 1 };
  const far = farthestCell(game.maze, game.start.x, game.start.y);
  game.exit = { x: far.x, y: far.y };
  game.solution = far.dist;
  const { dist } = bfs(game.maze, game.start.x, game.start.y);
  const rng = makeRng(hashSeed(`items-${seed}-L${level}`));
  placeItems(rng, dist);
  game.player = { x: game.start.x, y: game.start.y, px: game.start.x, py: game.start.y, face: 1, moving: null };
  game.explored = new Set();
  game.trail = new Set([key2(game.start.x, game.start.y)]);
  game.hasKey = false;
  game.hearts = 3;
  game.fuel = 100;
  game.time = 0;
  game.steps = 0;
  game.score = 0;
  game.par = Math.round(game.solution * 1.6 + 35);
  game.pathQueue = [];
  game.heldDir = null;
  game.finalStats = null;
  reveal(game.start.x, game.start.y);
  say(`Level ${level}. Find the brass key, then reach the exit portal.`);
}

function reveal(cx, cy) {
  const r = lanternRadius() + 0.4;
  const r2 = r * r;
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if (!cellAt(game.maze, x, y)) continue;
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) game.explored.add(key2(x, y));
    }
  }
}

function exploredPct() {
  return Math.round((game.explored.size / (game.maze.cols * game.maze.rows)) * 100);
}
function shardsGot() { return game.shards.filter((s) => s.taken).length; }

function computeScore(won) {
  let s = shardsGot() * 150 + exploredPct() * 4 + game.hearts * 100;
  if (game.hasKey) s += 200;
  if (won) s += Math.max(0, Math.round((game.par * 2 - game.time) * 5)) + 500;
  return s;
}

function canStep(x, y, dir) {
  const cell = cellAt(game.maze, x, y);
  return cell && !cell.walls[dir.wall] && cellAt(game.maze, x + dir.dx, y + dir.dy);
}

/** Begin gliding the player one cell; returns false if a wall blocks. */
function tryStep(dir) {
  const p = game.player;
  if (p.moving) return false;
  if (!canStep(p.x, p.y, dir)) {
    if (!shotMode) sfx.bump();
    game.flash = { x: p.x + dir.dx * 0.5, y: p.y + dir.dy * 0.5, until: game.animT + 0.18 };
    return false;
  }
  p.moving = { fx: p.x, fy: p.y, tx: p.x + dir.dx, ty: p.y + dir.dy, t: 0 };
  p.x += dir.dx; p.y += dir.dy;
  if (dir.dx) p.face = dir.dx;
  game.steps += 1;
  game.trail.add(key2(p.x, p.y));
  reveal(p.x, p.y);
  if (!shotMode) sfx.step();
  return true;
}

function onArrive() {
  const p = game.player;
  for (const shard of game.shards) {
    if (!shard.taken && shard.x === p.x && shard.y === p.y) {
      shard.taken = true;
      if (!shotMode) sfx.shard();
      toast(`Ink star charted! ${shardsGot()}/5 (+150)`);
    }
  }
  for (const oil of game.oils) {
    if (!oil.taken && oil.x === p.x && oil.y === p.y) {
      oil.taken = true;
      game.fuel = clamp(game.fuel + 40, 0, 100);
      if (!shotMode) sfx.oil();
      toast('Lantern oil +40 — your light reaches farther.');
    }
  }
  if (!game.hasKey && game.keyPos && game.keyPos.x === p.x && game.keyPos.y === p.y) {
    game.hasKey = true;
    if (!shotMode) sfx.key();
    toast('Brass key recovered! The exit portal is unlocked.');
  }
  if (p.x === game.exit.x && p.y === game.exit.y) {
    if (game.hasKey) winLevel();
    else {
      if (!shotMode) sfx.locked();
      toast('The portal is sealed. Find the brass key first!');
    }
  }
  game.score = computeScore(false);
}

function winLevel() {
  game.state = 'win';
  game.score = computeScore(true);
  const ratio = game.time / game.par;
  const stars = ratio <= 0.8 && game.hearts === 3 ? 3 : ratio <= 1.4 ? 2 : 1;
  game.finalStats = { stars, time: game.time, steps: game.steps, explored: exploredPct(), shards: shardsGot() };
  if (!shotMode) sfx.win();
  say(`Maze charted in ${fmtTime(game.time)} with ${game.steps} steps.`);
}

function hurtByWisp() {
  if (game.animT < game.invulnUntil || game.state !== 'play') return;
  game.hearts -= 1;
  game.time += 5;
  if (!shotMode) sfx.hurt();
  if (game.hearts <= 0) {
    game.state = 'lose';
    game.finalStats = { stars: 0, time: game.time, steps: game.steps, explored: exploredPct(), shards: shardsGot() };
    if (!shotMode) sfx.lose();
    say('The gloom wisps snuffed your lantern.');
    return;
  }
  toast(`A gloom wisp caught you! +5s, ${game.hearts} heart${game.hearts === 1 ? '' : 's'} left. Back to the entrance.`, 3.2);
  const p = game.player;
  p.x = game.start.x; p.y = game.start.y; p.px = p.x; p.py = p.y; p.moving = null;
  game.pathQueue = [];
  game.invulnUntil = game.animT + 2;
  reveal(p.x, p.y);
}

function updateWisps(dt) {
  for (const w of game.wisps) {
    // Glide toward the current cell.
    w.px = lerp(w.px, w.x, Math.min(1, dt * 6));
    w.py = lerp(w.py, w.y, Math.min(1, dt * 6));
    if (game.animT >= w.moveAt) {
      w.moveAt = game.animT + 0.62;
      const options = openNeighbours(game.maze, w.x, w.y)
        .filter((n) => !(w.prev && n.x === w.prev.x && n.y === w.prev.y));
      const pool = options.length ? options : openNeighbours(game.maze, w.x, w.y);
      if (pool.length) {
        // Drift toward the player when close, wander otherwise.
        const near = Math.abs(w.x - game.player.x) + Math.abs(w.y - game.player.y) <= 5;
        pool.sort((a, b) => {
          const da = Math.abs(a.x - game.player.x) + Math.abs(a.y - game.player.y);
          const db = Math.abs(b.x - game.player.x) + Math.abs(b.y - game.player.y);
          return near ? da - db : Math.random() - 0.5;
        });
        const next = near && Math.random() < 0.75 ? pool[0] : pool[Math.floor(Math.random() * pool.length)];
        w.prev = { x: w.x, y: w.y };
        w.x = next.x; w.y = next.y;
      }
    }
    if (w.x === game.player.x && w.y === game.player.y) hurtByWisp();
  }
}

function update(dt) {
  game.animT += dt;
  const p = game.player;
  if (p.moving) {
    p.moving.t += dt / 0.13;
    const t = Math.min(1, p.moving.t);
    const ease = t * t * (3 - 2 * t);
    p.px = lerp(p.moving.fx, p.moving.tx, ease);
    p.py = lerp(p.moving.fy, p.moving.ty, ease);
    if (t >= 1) { p.moving = null; p.px = p.x; p.py = p.y; onArrive(); }
  }
  if (game.state !== 'play') return;
  game.time += dt;
  game.fuel = clamp(game.fuel - DIFFICULTIES[game.difficulty].drain * dt, 0, 100);
  if (!p.moving) {
    if (game.pathQueue.length) {
      const next = game.pathQueue[0];
      const dir = DIRS.find((d) => p.x + d.dx === next.x && p.y + d.dy === next.y);
      if (dir && tryStep(dir)) game.pathQueue.shift();
      else game.pathQueue = [];
    } else if (game.heldDir) {
      tryStep(game.heldDir);
    }
  }
  updateWisps(dt);
}

// ---------- input ----------
const KEY_DIRS = {
  ArrowUp: DIRS[0], KeyW: DIRS[0], ArrowRight: DIRS[1], KeyD: DIRS[1],
  ArrowDown: DIRS[2], KeyS: DIRS[2], ArrowLeft: DIRS[3], KeyA: DIRS[3],
};

function startPlay() {
  if (game.state === 'title' || game.state === 'pause' || game.state === 'help') {
    game.state = 'play';
    if (!shotMode) sfx.click();
  }
}

window.addEventListener('keydown', (e) => {
  if (KEY_DIRS[e.code]) {
    e.preventDefault();
    if (game.state === 'title') startPlay();
    game.heldDir = KEY_DIRS[e.code];
    game.pathQueue = [];
    return;
  }
  if (e.code === 'Enter' || e.code === 'Space') {
    e.preventDefault();
    if (game.state === 'win') { newRun(game.level + 1, game.seed + 101); game.state = 'play'; }
    else if (game.state === 'lose') { newRun(game.level, game.seed); game.state = 'play'; }
    else startPlay();
  } else if (e.code === 'KeyP' || e.code === 'Escape') {
    if (game.state === 'play') game.state = 'pause';
    else if (game.state === 'pause' || game.state === 'help') game.state = 'play';
  } else if (e.code === 'KeyH') {
    game.state = game.state === 'help' ? 'play' : 'help';
  } else if (e.code === 'KeyR') {
    newRun(game.level, game.seed); game.state = 'play'; toast('Maze reset — same chart, fresh lantern.');
  } else if (e.code === 'KeyN') {
    newRun(game.level, (Date.now() % 100000) + 13); game.state = 'play'; toast('A new uncharted maze…');
  } else if (e.code === 'KeyM') {
    setMuted(!isMuted()); toast(isMuted() ? 'Sound off.' : 'Sound on.');
  } else if (['Digit1', 'Digit2', 'Digit3'].includes(e.code) && game.state === 'title') {
    game.difficulty = Number(e.code.slice(-1)) - 1;
    newRun(1, game.seed);
  }
});
window.addEventListener('keyup', (e) => {
  if (KEY_DIRS[e.code] && game.heldDir === KEY_DIRS[e.code]) game.heldDir = null;
});

function canvasPoint(e) {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
}

canvas.addEventListener('pointermove', (e) => { game.hover = canvasPoint(e); });
canvas.addEventListener('pointerdown', (e) => {
  const pt = canvasPoint(e);
  for (const b of game.buttons) {
    if (pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) {
      if (!shotMode) sfx.click();
      b.action();
      return;
    }
  }
  if (game.state === 'title') { startPlay(); return; }
  if (game.state !== 'play') return;
  const gx = Math.floor((pt.x - game.ox) / game.cell);
  const gy = Math.floor((pt.y - game.oy) / game.cell);
  if (!cellAt(game.maze, gx, gy)) return;
  const path = findPath(game.maze, game.player.x, game.player.y, gx, gy);
  if (path && path.length) {
    game.pathQueue = path;
    game.heldDir = null;
    toast(`Charting a route — ${path.length} step${path.length === 1 ? '' : 's'}.`, 1.6);
  }
});

// ---------- rendering ----------
function mix(c1, c2, t) {
  return `rgb(${Math.round(lerp(c1[0], c2[0], t))},${Math.round(lerp(c1[1], c2[1], t))},${Math.round(lerp(c1[2], c2[2], t))})`;
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function panel(x, y, w, h, fill = 'rgba(23,27,52,0.92)') {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 14; ctx.shadowOffsetY = 4;
  roundRect(x, y, w, h, 14);
  ctx.fillStyle = fill; ctx.fill();
  ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  ctx.strokeStyle = 'rgba(214,178,106,0.55)'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.restore();
}
function text(str, x, y, { size = 16, color = '#eef0ff', weight = 600, align = 'left', font = 'system-ui, sans-serif' } = {}) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ${font}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}
function button(x, y, w, h, label, action, { primary = false, size = 15 } = {}) {
  const hov = game.hover && game.hover.x >= x && game.hover.x <= x + w && game.hover.y >= y && game.hover.y <= y + h;
  roundRect(x, y, w, h, 9);
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  if (primary) { grad.addColorStop(0, hov ? '#ffd98a' : '#f2c14e'); grad.addColorStop(1, '#c98f1f'); }
  else { grad.addColorStop(0, hov ? '#39406e' : '#2a3057'); grad.addColorStop(1, '#1d2247'); }
  ctx.fillStyle = grad; ctx.fill();
  ctx.strokeStyle = primary ? '#8a5f10' : 'rgba(214,178,106,0.6)';
  ctx.lineWidth = 1.2; ctx.stroke();
  text(label, x + w / 2, y + h / 2 + 1, { size, color: primary ? '#3a2703' : '#eef0ff', weight: 700, align: 'center' });
  game.buttons.push({ x, y, w, h, action });
}

/** 0 = unseen dark, ~0.55 = charted memory, 1 = inside the lantern light. */
function brightness(x, y) {
  const p = game.player;
  const d = Math.hypot(x - p.px, y - p.py);
  const r = lanternRadius();
  if (d < r) return lerp(1, 0.62, d / r);
  return game.explored.has(key2(x, y)) ? 0.66 : 0.2;
}

function drawBackground() {
  const grad = ctx.createRadialGradient(430, 360, 120, 640, 360, 900);
  grad.addColorStop(0, '#1b2148');
  grad.addColorStop(0.55, '#121633');
  grad.addColorStop(1, '#090c20');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  // Deterministic starfield / dust.
  const rng = makeRng(4242);
  for (let i = 0; i < 150; i++) {
    const x = rng() * W, y = rng() * H, r = rng() * 1.5 + 0.4;
    ctx.fillStyle = `rgba(220,226,255,${0.12 + rng() * 0.4})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
}

function drawBoard() {
  const { maze, cell, ox, oy } = game;
  panel(BOARD.x - 6, BOARD.y - 6, BOARD.w + 12, BOARD.h + 12, 'rgba(13,16,38,0.95)');
  // Floor tiles.
  for (const c of maze.cells) {
    const b = brightness(c.x, c.y);
    const checker = (c.x + c.y) % 2 === 0;
    const base = checker ? [66, 72, 122] : [56, 61, 108];
    ctx.fillStyle = mix([10, 12, 30], base, b);
    ctx.fillRect(ox + c.x * cell, oy + c.y * cell, cell, cell);
    // Stone speckles, fixed per cell so they never shimmer.
    const rng = makeRng(hashSeed(`tile-${c.x}-${c.y}`));
    ctx.fillStyle = `rgba(255,255,255,${0.05 * b})`;
    for (let i = 0; i < 3; i++) {
      ctx.fillRect(ox + c.x * cell + rng() * (cell - 3), oy + c.y * cell + rng() * (cell - 3), 2, 2);
    }
  }
  // Walked trail.
  ctx.fillStyle = 'rgba(242,193,78,0.5)';
  for (const t of game.trail) {
    const [x, y] = t.split(',').map(Number);
    if (x === game.player.x && y === game.player.y) continue;
    ctx.beginPath();
    ctx.arc(ox + (x + 0.5) * cell, oy + (y + 0.5) * cell, Math.max(2, cell * 0.07), 0, Math.PI * 2);
    ctx.fill();
  }
  drawItems();
  // Walls: chunky stone segments with a lit top edge.
  const thick = Math.max(5, cell * 0.2);
  ctx.lineCap = 'round';
  for (const c of maze.cells) {
    const b = brightness(c.x, c.y);
    const x0 = ox + c.x * cell, y0 = oy + c.y * cell;
    const segs = [];
    if (c.walls.n) segs.push([x0, y0, x0 + cell, y0]);
    if (c.walls.w) segs.push([x0, y0, x0, y0 + cell]);
    if (c.x === maze.cols - 1 && c.walls.e) segs.push([x0 + cell, y0, x0 + cell, y0 + cell]);
    if (c.y === maze.rows - 1 && c.walls.s) segs.push([x0, y0 + cell, x0 + cell, y0 + cell]);
    for (const [sx, sy, ex, ey] of segs) {
      ctx.strokeStyle = mix([16, 18, 42], [96, 84, 150], b);
      ctx.lineWidth = thick;
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke();
      ctx.strokeStyle = mix([24, 26, 56], [196, 178, 235], b * 0.9);
      ctx.lineWidth = Math.max(1.5, thick * 0.32);
      ctx.beginPath(); ctx.moveTo(sx, sy - thick * 0.22); ctx.lineTo(ex, ey - thick * 0.22); ctx.stroke();
    }
  }
  // Bump flash where a wall stopped you.
  if (game.flash && game.animT < game.flash.until) {
    ctx.fillStyle = 'rgba(255,120,120,0.55)';
    ctx.beginPath();
    ctx.arc(ox + (game.flash.x + 0.5) * cell, oy + (game.flash.y + 0.5) * cell, cell * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  drawExit();
  for (const w of game.wisps) drawWisp(w);
  drawPlayer();
  // Lantern glow over everything.
  const p = game.player;
  const gx = ox + (p.px + 0.5) * cell, gy = oy + (p.py + 0.5) * cell;
  const glowR = lanternRadius() * cell * 1.15;
  const glow = ctx.createRadialGradient(gx, gy, cell * 0.2, gx, gy, glowR);
  glow.addColorStop(0, 'rgba(255,205,110,0.30)');
  glow.addColorStop(0.6, 'rgba(255,180,80,0.10)');
  glow.addColorStop(1, 'rgba(255,180,80,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(gx - glowR, gy - glowR, glowR * 2, glowR * 2);
  // Entrance marker.
  text('ENTRANCE', ox + 4, oy + (game.start.y + 0.9) * cell,
    { size: 9, color: 'rgba(190,200,255,0.9)', weight: 700, align: 'left' });
}

function itemVisible(x, y) {
  return brightness(x, y) > 0.3 || game.explored.has(key2(x, y));
}

function drawItems() {
  const { cell, ox, oy } = game;
  const bob = Math.sin(game.animT * 3) * cell * 0.05;
  for (const s of game.shards) {
    if (s.taken || !itemVisible(s.x, s.y)) continue;
    const cx = ox + (s.x + 0.5) * cell, cy = oy + (s.y + 0.5) * cell + bob;
    const r = cell * 0.24;
    ctx.save();
    ctx.shadowColor = 'rgba(90,225,255,0.9)'; ctx.shadowBlur = 14;
    ctx.fillStyle = '#5ae1ff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r * 0.7, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r * 0.7, cy);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.55); ctx.lineTo(cx + r * 0.35, cy); ctx.lineTo(cx, cy + r * 0.55); ctx.lineTo(cx - r * 0.35, cy);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  for (const o of game.oils) {
    if (o.taken || !itemVisible(o.x, o.y)) continue;
    const cx = ox + (o.x + 0.5) * cell, cy = oy + (o.y + 0.55) * cell;
    ctx.save();
    ctx.shadowColor = 'rgba(255,170,60,0.9)'; ctx.shadowBlur = 12;
    ctx.fillStyle = '#e8862a';
    roundRect(cx - cell * 0.16, cy - cell * 0.2, cell * 0.32, cell * 0.4, 5); ctx.fill();
    ctx.fillStyle = '#ffd98a';
    ctx.fillRect(cx - cell * 0.16, cy - cell * 0.02, cell * 0.32, cell * 0.1);
    ctx.fillStyle = '#8a5a1f';
    ctx.fillRect(cx - cell * 0.08, cy - cell * 0.32, cell * 0.16, cell * 0.12);
    ctx.restore();
  }
  if (!game.hasKey && game.keyPos && itemVisible(game.keyPos.x, game.keyPos.y)) {
    const cx = ox + (game.keyPos.x + 0.5) * cell, cy = oy + (game.keyPos.y + 0.5) * cell + bob;
    ctx.save();
    ctx.shadowColor = 'rgba(255,205,80,0.95)'; ctx.shadowBlur = 16;
    ctx.strokeStyle = '#f2c14e'; ctx.lineWidth = Math.max(3, cell * 0.1); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(cx - cell * 0.14, cy, cell * 0.16, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy); ctx.lineTo(cx + cell * 0.3, cy);
    ctx.moveTo(cx + cell * 0.3, cy); ctx.lineTo(cx + cell * 0.3, cy + cell * 0.16);
    ctx.moveTo(cx + cell * 0.18, cy); ctx.lineTo(cx + cell * 0.18, cy + cell * 0.12);
    ctx.stroke();
    ctx.restore();
    text('KEY', cx, cy - cell * 0.42, { size: 10, color: '#ffd98a', weight: 800, align: 'center' });
  }
}

function drawExit() {
  const { cell, ox, oy, exit } = game;
  const cx = ox + (exit.x + 0.5) * cell, cy = oy + (exit.y + 0.52) * cell;
  // Beacon pillar so the way out is always marked, even through the dark.
  const beam = ctx.createLinearGradient(cx, oy, cx, cy);
  beam.addColorStop(0, 'rgba(80,255,205,0)');
  beam.addColorStop(1, 'rgba(80,255,205,0.20)');
  ctx.fillStyle = beam;
  ctx.fillRect(cx - cell * 0.34, oy, cell * 0.68, cy - oy);
  ctx.save();
  ctx.shadowColor = game.hasKey ? 'rgba(80,255,205,0.95)' : 'rgba(255,190,80,0.8)';
  ctx.shadowBlur = 22;
  const portal = ctx.createRadialGradient(cx, cy, 2, cx, cy, cell * 0.46);
  portal.addColorStop(0, '#eafff6');
  portal.addColorStop(0.45, game.hasKey ? '#3fe8b0' : '#d9a441');
  portal.addColorStop(1, game.hasKey ? '#0c7a5c' : '#7a5210');
  ctx.fillStyle = portal;
  ctx.beginPath();
  ctx.ellipse(cx, cy, cell * 0.34, cell * 0.46, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffe9b0'; ctx.lineWidth = 2.5; ctx.stroke();
  // Swirling arcs.
  ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    const a0 = game.animT * 2.2 + (i * Math.PI * 2) / 3;
    ctx.beginPath();
    ctx.ellipse(cx, cy, cell * 0.2, cell * 0.3, 0, a0, a0 + 1.5);
    ctx.stroke();
  }
  ctx.restore();
  if (!game.hasKey) {
    // Padlock on the sealed portal.
    ctx.fillStyle = '#3a2c10';
    roundRect(cx - 9, cy - 2, 18, 15, 3); ctx.fill();
    ctx.strokeStyle = '#f2c14e'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cy - 2, 7, Math.PI, 0); ctx.stroke();
    ctx.fillStyle = '#ffd98a';
    ctx.beginPath(); ctx.arc(cx, cy + 5, 3, 0, Math.PI * 2); ctx.fill();
  }
  text(game.hasKey ? 'EXIT — OPEN!' : 'EXIT (LOCKED)',
    clamp(cx, BOARD.x + 58, BOARD.x + BOARD.w - 58), cy - cell * 0.72,
    { size: 12, color: game.hasKey ? '#7dffd4' : '#ffd98a', weight: 800, align: 'center' });
}

function drawWisp(w) {
  if (!itemVisible(w.x, w.y) && brightness(w.x, w.y) <= 0.3) return;
  const { cell, ox, oy } = game;
  const cx = ox + (w.px + 0.5) * cell;
  const cy = oy + (w.py + 0.5) * cell + Math.sin(game.animT * 4 + w.x) * 3;
  ctx.save();
  ctx.shadowColor = 'rgba(180,90,255,0.95)'; ctx.shadowBlur = 18;
  const body = ctx.createRadialGradient(cx, cy - 4, 2, cx, cy, cell * 0.34);
  body.addColorStop(0, '#e3b8ff');
  body.addColorStop(0.55, '#9b4dff');
  body.addColorStop(1, 'rgba(70,20,140,0.15)');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(cx, cy, cell * 0.3, Math.PI, 0);
  for (let i = 0; i <= 4; i++) {
    const fx = cx + cell * 0.3 - (i * cell * 0.6) / 4;
    ctx.lineTo(fx, cy + cell * (i % 2 ? 0.18 : 0.34));
  }
  ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#1c0636';
  ctx.beginPath(); ctx.arc(cx - cell * 0.11, cy - cell * 0.05, cell * 0.055, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx + cell * 0.11, cy - cell * 0.05, cell * 0.055, 0, Math.PI * 2); ctx.fill();
}

function drawPlayer() {
  const { cell, ox, oy } = game;
  const p = game.player;
  const blink = game.animT < game.invulnUntil && Math.floor(game.animT * 10) % 2 === 0;
  if (blink) return;
  const cx = ox + (p.px + 0.5) * cell;
  const bob = p.moving ? Math.abs(Math.sin(game.animT * 16)) * 3 : Math.sin(game.animT * 2.4) * 1.2;
  const cy = oy + (p.py + 0.56) * cell - bob;
  const s = cell / 38;
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath(); ctx.ellipse(cx, oy + (p.py + 0.9) * cell, 13 * s, 4.5 * s, 0, 0, Math.PI * 2); ctx.fill();
  // Cloak.
  const cloak = ctx.createLinearGradient(cx, cy - 16 * s, cx, cy + 16 * s);
  cloak.addColorStop(0, '#2ec4a6'); cloak.addColorStop(1, '#14665a');
  ctx.fillStyle = cloak;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 15 * s);
  ctx.quadraticCurveTo(cx + 14 * s, cy + 2 * s, cx + 11 * s, cy + 15 * s);
  ctx.quadraticCurveTo(cx, cy + 10 * s, cx - 11 * s, cy + 15 * s);
  ctx.quadraticCurveTo(cx - 14 * s, cy + 2 * s, cx, cy - 15 * s);
  ctx.fill();
  ctx.strokeStyle = '#d6b26a'; ctx.lineWidth = 2 * s; ctx.stroke();
  // Face + wide cartographer's hat.
  ctx.fillStyle = '#f2c99a';
  ctx.beginPath(); ctx.arc(cx, cy - 10 * s, 8.5 * s, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#24304f';
  ctx.beginPath(); ctx.arc(cx + p.face * 2.6 * s, cy - 11 * s, 1.4 * s, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#7a4a21';
  ctx.beginPath(); ctx.ellipse(cx, cy - 17 * s, 13.5 * s, 4 * s, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#96602c';
  ctx.beginPath(); ctx.ellipse(cx, cy - 19 * s, 8 * s, 5.5 * s, 0, Math.PI, 0); ctx.fill();
  ctx.fillStyle = '#f2c14e';
  ctx.fillRect(cx - 8 * s, cy - 18.4 * s, 16 * s, 2.2 * s);
  // Lantern in hand.
  const lx = cx + p.face * 15 * s, ly = cy + 3 * s;
  ctx.save();
  ctx.shadowColor = 'rgba(255,205,110,1)'; ctx.shadowBlur = 16;
  ctx.fillStyle = '#ffdf9e';
  roundRect(lx - 4.5 * s, ly - 6 * s, 9 * s, 12 * s, 3 * s); ctx.fill();
  ctx.strokeStyle = '#8a5a1f'; ctx.lineWidth = 1.6 * s; ctx.stroke();
  ctx.restore();
  text('YOU', cx, cy - 30 * s, { size: 10, color: '#a7f3e2', weight: 800, align: 'center' });
}

function chip(x, y, w, label, value, accent = '#ffd98a') {
  roundRect(x, y, w, 52, 11);
  ctx.fillStyle = 'rgba(23,27,52,0.92)'; ctx.fill();
  ctx.strokeStyle = 'rgba(214,178,106,0.5)'; ctx.lineWidth = 1.2; ctx.stroke();
  text(label, x + w / 2, y + 14, { size: 10, color: '#9aa3d6', weight: 800, align: 'center' });
  text(value, x + w / 2, y + 35, { size: 19, color: accent, weight: 800, align: 'center' });
}

function drawHud() {
  text('LANTERN CARTOGRAPHER', 20, 30, { size: 25, color: '#ffe9b0', weight: 800, font: 'Georgia, serif' });
  text(`Level ${game.level} · ${DIFFICULTIES[game.difficulty].label} · seed ${game.seed}`, 20, 58, { size: 13, color: '#9aa3d6' });
  const chips = [
    ['TIME', fmtTime(game.time), '#7dffd4'],
    ['STEPS', String(game.steps), '#eef0ff'],
    ['INK STARS', `${shardsGot()} / 5`, '#5ae1ff'],
    ['BRASS KEY', game.hasKey ? 'YES ✓' : 'not yet', game.hasKey ? '#ffd98a' : '#8b93bd'],
    ['HEARTS', '♥'.repeat(game.hearts) + '♡'.repeat(3 - game.hearts), '#ff8fa8'],
    ['SCORE', String(game.score), '#ffd98a'],
  ];
  let x = 468;
  for (const [label, value, accent] of chips) {
    chip(x, 14, 124, label, value, accent);
    x += 132;
  }
  if (game.message && game.animT < game.messageUntil) {
    const w = Math.min(860, 40 + game.message.length * 8.2);
    panel(462 - w / 2, 646, w, 40, 'rgba(20,24,50,0.94)');
    text(game.message, 462, 667, { size: 16, color: '#ffe9b0', weight: 700, align: 'center' });
  }
}

function drawMinimap(x, y, w, h) {
  const { maze } = game;
  // Parchment.
  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  grad.addColorStop(0, '#f4e3bb'); grad.addColorStop(1, '#e2c98f');
  roundRect(x, y, w, h, 10);
  ctx.fillStyle = grad; ctx.fill();
  ctx.strokeStyle = '#a37c3a'; ctx.lineWidth = 2; ctx.stroke();
  const mc = Math.min((w - 16) / maze.cols, (h - 16) / maze.rows);
  const mox = x + (w - mc * maze.cols) / 2;
  const moy = y + (h - mc * maze.rows) / 2;
  // Faint uncharted grid.
  ctx.strokeStyle = 'rgba(163,124,58,0.18)'; ctx.lineWidth = 1;
  for (let gx = 0; gx <= maze.cols; gx++) {
    ctx.beginPath(); ctx.moveTo(mox + gx * mc, moy); ctx.lineTo(mox + gx * mc, moy + maze.rows * mc); ctx.stroke();
  }
  for (let gy = 0; gy <= maze.rows; gy++) {
    ctx.beginPath(); ctx.moveTo(mox, moy + gy * mc); ctx.lineTo(mox + maze.cols * mc, moy + gy * mc); ctx.stroke();
  }
  // Charted cells + their walls: the atlas fills as you explore.
  for (const c of maze.cells) {
    if (!game.explored.has(key2(c.x, c.y))) continue;
    ctx.fillStyle = game.trail.has(key2(c.x, c.y)) ? '#fff3d0' : '#ecd9a8';
    ctx.fillRect(mox + c.x * mc, moy + c.y * mc, mc, mc);
  }
  ctx.strokeStyle = '#6d4c1d'; ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1.6, mc * 0.22);
  for (const c of maze.cells) {
    if (!game.explored.has(key2(c.x, c.y))) continue;
    const x0 = mox + c.x * mc, y0 = moy + c.y * mc;
    ctx.beginPath();
    if (c.walls.n) { ctx.moveTo(x0, y0); ctx.lineTo(x0 + mc, y0); }
    if (c.walls.w) { ctx.moveTo(x0, y0); ctx.lineTo(x0, y0 + mc); }
    if (c.walls.e) { ctx.moveTo(x0 + mc, y0); ctx.lineTo(x0 + mc, y0 + mc); }
    if (c.walls.s) { ctx.moveTo(x0, y0 + mc); ctx.lineTo(x0 + mc, y0 + mc); }
    ctx.stroke();
  }
  // Markers.
  const mark = (cx, cy, draw) => draw(mox + (cx + 0.5) * mc, moy + (cy + 0.5) * mc);
  if (!game.hasKey && game.keyPos && game.explored.has(key2(game.keyPos.x, game.keyPos.y))) {
    mark(game.keyPos.x, game.keyPos.y, (px, py) => text('K', px, py, { size: 13, color: '#b97e10', weight: 800, align: 'center', font: 'Georgia, serif' }));
  }
  mark(game.exit.x, game.exit.y, (px, py) => {
    const known = game.explored.has(key2(game.exit.x, game.exit.y));
    text('★', px, py, { size: 17, color: known ? '#0c7a5c' : 'rgba(12,122,92,0.45)', weight: 800, align: 'center' });
  });
  mark(game.player.x, game.player.y, (px, py) => {
    ctx.fillStyle = '#d63b4e';
    ctx.beginPath(); ctx.arc(px, py, 4.6, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#fff8e6'; ctx.lineWidth = 1.6; ctx.stroke();
  });
  text('N', x + w - 18, y + 16, { size: 13, color: '#6d4c1d', weight: 800, align: 'center', font: 'Georgia, serif' });
  text('↑', x + w - 18, y + 32, { size: 13, color: '#6d4c1d', weight: 800, align: 'center' });
}

function bar(x, y, w, label, frac, color, valueText) {
  text(label, x, y, { size: 12, color: '#9aa3d6', weight: 800 });
  text(valueText, x + w, y, { size: 12, color: '#eef0ff', weight: 700, align: 'right' });
  roundRect(x, y + 9, w, 11, 5);
  ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fill();
  if (frac > 0.01) {
    roundRect(x, y + 9, Math.max(11, w * clamp(frac, 0, 1)), 11, 5);
    ctx.fillStyle = color; ctx.fill();
  }
}

function legendRow(x, y, swatch, label) {
  swatch(x + 9, y);
  text(label, x + 26, y, { size: 13.5, color: '#d7dbf5', weight: 600 });
}

function drawPanel() {
  panel(PANEL.x, PANEL.y, PANEL.w, PANEL.h);
  const x = PANEL.x + 18, w = PANEL.w - 36;
  let y = PANEL.y + 26;
  text('YOUR ATLAS', x, y, { size: 17, color: '#ffe9b0', weight: 800, font: 'Georgia, serif' });
  text('fills as you explore', x + w, y, { size: 12, color: '#9aa3d6', align: 'right' });
  y += 16;
  drawMinimap(x, y, w, 190);
  y += 206;
  bar(x, y, w, 'MAZE CHARTED', exploredPct() / 100, '#5ae1ff', `${exploredPct()}%`);
  y += 37;
  bar(x, y, w, 'LANTERN OIL', game.fuel / 100, game.fuel < 25 ? '#ff8fa8' : '#f2c14e', `${Math.round(game.fuel)}%`);
  y += 39;
  text('OBJECTIVE', x, y, { size: 12, color: '#9aa3d6', weight: 800 });
  y += 20;
  const objective = game.hasKey
    ? 'Key in hand — reach the EXIT portal!'
    : 'Find the brass KEY, then the EXIT.';
  text(objective, x, y, { size: 15, color: '#ffe9b0', weight: 700 });
  y += 20;
  text(`Beat par ${fmtTime(game.par)} · shortest route ${game.solution} steps`, x, y, { size: 12.5, color: '#9aa3d6' });
  y += 30;
  const dot = (color) => (cx, cy) => {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(cx, cy, 6, 0, Math.PI * 2); ctx.fill();
  };
  legendRow(x, y, dot('#2ec4a6'), 'You, the cartographer'); y += 23;
  legendRow(x, y, (cx, cy) => text('★', cx, cy, { size: 17, color: '#3fe8b0', weight: 800, align: 'center' }), 'Exit portal (needs the key)'); y += 23;
  legendRow(x, y, (cx, cy) => {
    ctx.strokeStyle = '#f2c14e'; ctx.lineWidth = 2.6; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(cx - 4, cy, 4.5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + 8, cy); ctx.lineTo(cx + 8, cy + 5); ctx.stroke();
  }, 'Brass key'); y += 23;
  legendRow(x, y, (cx, cy) => {
    ctx.fillStyle = '#5ae1ff';
    ctx.beginPath(); ctx.moveTo(cx, cy - 8); ctx.lineTo(cx + 6, cy); ctx.lineTo(cx, cy + 8); ctx.lineTo(cx - 6, cy); ctx.closePath(); ctx.fill();
  }, 'Ink star (+150)'); y += 23;
  legendRow(x, y, dot('#9b4dff'), 'Gloom wisp — costs a heart +5s'); y += 34;
  const bw = (w - 16) / 3;
  button(x, y, bw, 38, game.state === 'pause' ? 'Resume' : 'Pause', () => {
    game.state = game.state === 'pause' ? 'play' : 'pause';
  }, { size: 14 });
  button(x + bw + 8, y, bw, 38, 'New maze', () => {
    newRun(game.level, (Date.now() % 100000) + 13); game.state = 'play';
  }, { size: 14 });
  button(x + 2 * (bw + 8), y, bw, 38, isMuted() ? 'Unmute' : 'Mute', () => setMuted(!isMuted()), { size: 14 });
  y += 52;
  text('WASD / arrows walk · click a corridor to', x, y, { size: 12.5, color: '#9aa3d6' });
  text('pathfind · H help · R restart · N new seed', x, y + 18, { size: 12.5, color: '#9aa3d6' });
}

function overlayPanel(w, h) {
  ctx.fillStyle = 'rgba(6,8,22,0.55)';
  ctx.fillRect(0, 0, W, H);
  const x = 462 - w / 2, y = 396 - h / 2;
  panel(x, y, w, h, 'rgba(19,23,48,0.97)');
  return { x, y };
}

function drawTitle() {
  const { x, y } = overlayPanel(660, 470);
  const cx = x + 330;
  text('LANTERN', cx, y + 58, { size: 52, color: '#ffe9b0', weight: 800, align: 'center', font: 'Georgia, serif' });
  text('CARTOGRAPHER', cx, y + 112, { size: 52, color: '#7dffd4', weight: 800, align: 'center', font: 'Georgia, serif' });
  text('Chart the maze by lantern light. Your atlas fills in as you explore —', cx, y + 152, { size: 16, color: '#d7dbf5', align: 'center' });
  text('recover the brass key, dodge the gloom wisps, and slip out the portal.', cx, y + 176, { size: 16, color: '#d7dbf5', align: 'center' });
  const lines = [
    'WASD / arrow keys — walk (hold to keep going)',
    'Mouse click — pathfind to any corridor',
    'Ink stars +150 · lantern oil widens your light',
    'Timed and counted: beat par, waste no steps',
  ];
  lines.forEach((line, i) => text(line, cx, y + 214 + i * 26, { size: 15.5, color: '#aeb6e8', align: 'center' }));
  DIFFICULTIES.forEach((d, i) => {
    const bx = x + 52 + i * 196;
    const selected = game.difficulty === i;
    button(bx, y + 330, 180, 52, `${d.label}`, () => {
      game.difficulty = i; newRun(1, game.seed);
    }, { primary: selected, size: 16 });
    text(d.blurb, bx + 90, y + 398, { size: 12, color: '#9aa3d6', align: 'center' });
  });
  button(cx - 130, y + 412, 260, 44, '▶  Begin charting', () => startPlay(), { primary: true, size: 18 });
}

function drawEnd(won) {
  const { x, y } = overlayPanel(560, 430);
  const cx = x + 280;
  const s = game.finalStats || { stars: 0, time: game.time, steps: game.steps, explored: exploredPct(), shards: shardsGot() };
  text(won ? 'MAZE CHARTED!' : 'LANTERN SNUFFED', cx, y + 52,
    { size: 40, color: won ? '#7dffd4' : '#ff8fa8', weight: 800, align: 'center', font: 'Georgia, serif' });
  text(won ? `Level ${game.level} complete — the atlas grows.` : 'The wisps guard this chart… for now.',
    cx, y + 90, { size: 15.5, color: '#d7dbf5', align: 'center' });
  text('★'.repeat(s.stars) + '☆'.repeat(3 - s.stars), cx, y + 128, { size: 38, color: '#f2c14e', weight: 800, align: 'center' });
  const rows = [
    ['Time', `${fmtTime(s.time)}  (par ${fmtTime(game.par)})`],
    ['Steps', `${s.steps}  (shortest ${game.solution})`],
    ['Maze charted', `${s.explored}%`],
    ['Ink stars', `${s.shards} / 5`],
    ['Hearts left', '♥'.repeat(game.hearts) || 'none'],
    ['Score', String(game.score)],
  ];
  rows.forEach(([label, value], i) => {
    const ry = y + 168 + i * 32;
    text(label, cx - 170, ry, { size: 16, color: '#9aa3d6', weight: 700 });
    text(value, cx + 170, ry, { size: 16, color: '#eef0ff', weight: 800, align: 'right' });
  });
  if (won) {
    button(cx - 252, y + 368, 244, 44, `Next maze — level ${game.level + 1} ▶`, () => {
      newRun(game.level + 1, game.seed + 101); game.state = 'play';
    }, { primary: true, size: 16 });
    button(cx + 8, y + 368, 244, 44, 'Replay this maze', () => {
      newRun(game.level, game.seed); game.state = 'play';
    }, { size: 16 });
  } else {
    button(cx - 252, y + 368, 244, 44, 'Try again', () => {
      newRun(game.level, game.seed); game.state = 'play';
    }, { primary: true, size: 16 });
    button(cx + 8, y + 368, 244, 44, 'New maze', () => {
      newRun(game.level, (Date.now() % 100000) + 13); game.state = 'play';
    }, { size: 16 });
  }
}

function drawPauseHelp() {
  const help = game.state === 'help';
  const { x, y } = overlayPanel(520, help ? 420 : 240);
  const cx = x + 260;
  text(help ? 'HOW TO CHART' : 'PAUSED', cx, y + 46, { size: 34, color: '#ffe9b0', weight: 800, align: 'center', font: 'Georgia, serif' });
  if (help) {
    const lines = [
      'WASD / arrows — walk the corridors',
      'Click any corridor — pathfind there',
      'Your atlas (right) fills as you explore',
      'Brass key unlocks the EXIT portal ★',
      'Ink stars +150 · oil widens lantern light',
      'Gloom wisps cost a heart and +5 seconds',
      'P pause · R restart · N new seed · M mute',
    ];
    lines.forEach((line, i) => text(line, cx, y + 96 + i * 30, { size: 16, color: '#d7dbf5', align: 'center' }));
    button(cx - 110, y + 348, 220, 44, 'Back to the maze', () => { game.state = 'play'; }, { primary: true });
  } else {
    text(`Time ${fmtTime(game.time)} · ${game.steps} steps · ${exploredPct()}% charted`, cx, y + 92,
      { size: 16, color: '#d7dbf5', align: 'center' });
    button(cx - 110, y + 130, 220, 44, 'Resume', () => { game.state = 'play'; }, { primary: true });
    button(cx - 110, y + 186, 220, 40, 'Restart maze', () => { newRun(game.level, game.seed); game.state = 'play'; });
  }
}

function draw() {
  game.buttons = [];
  drawBackground();
  drawBoard();
  drawPanel();
  drawHud();
  if (game.state === 'title') drawTitle();
  else if (game.state === 'win') drawEnd(true);
  else if (game.state === 'lose') drawEnd(false);
  else if (game.state === 'pause' || game.state === 'help') drawPauseHelp();
}

function frame(ts) {
  const dt = Math.min(0.05, game.lastTs ? (ts - game.lastTs) / 1000 : 0.016);
  game.lastTs = ts;
  update(dt);
  draw();
  requestAnimationFrame(frame);
}

// ---------- screenshot staging (?shot=start|play|explore|end&seed=N) ----------
function walkPath(path, fraction) {
  const n = Math.floor(path.length * fraction);
  for (let i = 0; i < n; i++) {
    const next = path[i];
    const dir = DIRS.find((d) => game.player.x + d.dx === next.x && game.player.y + d.dy === next.y);
    if (!dir) break;
    game.player.moving = null;
    if (!tryStep(dir)) break;
    game.player.moving = null;
    game.player.px = game.player.x;
    game.player.py = game.player.y;
    onArrive();
    if (game.state === 'win') break;
  }
}

function stageShot(mode) {
  if (mode === 'explore') { game.difficulty = 2; newRun(3, shotSeed + 5); }
  else newRun(1, shotSeed);
  game.state = 'play';
  if (mode === 'start') {
    game.state = 'title';
    return;
  }
  const toKey = findPath(game.maze, game.start.x, game.start.y, game.keyPos.x, game.keyPos.y) || [];
  walkPath(toKey, 1);
  const toExit = findPath(game.maze, game.player.x, game.player.y, game.exit.x, game.exit.y) || [];
  if (mode === 'play') {
    walkPath(toExit, 0.42);
    game.time = 83;
    game.fuel = 68;
    toast('Brass key recovered! The exit portal is unlocked.', 999);
  } else if (mode === 'explore') {
    walkPath(toExit, 0.3);
    game.time = 127;
    game.fuel = 54;
    game.hearts = 2;
    toast('A gloom wisp is near — keep your lantern bright!', 999);
  } else if (mode === 'end') {
    game.time = Math.round(game.par * 0.72);
    walkPath(toExit, 1);
    game.fuel = 61;
    if (game.state !== 'win') winLevel();
    game.message = '';
  }
  // Park wisps at readable spots near the player for the render.
  const { dist } = bfs(game.maze, game.player.x, game.player.y);
  const spots = game.maze.cells
    .filter((c) => { const d = dist.get(key2(c.x, c.y)); return d >= 4 && d <= 8; })
    .sort((a, b) => (dist.get(key2(a.x, a.y))) - (dist.get(key2(b.x, b.y))));
  game.wisps.forEach((w, i) => {
    const spot = spots[Math.floor((i + 1) * spots.length / (game.wisps.length + 1))] || spots[0];
    if (spot) { w.x = spot.x; w.y = spot.y; w.px = spot.x; w.py = spot.y; reveal(spot.x, spot.y); }
  });
  game.score = computeScore(game.state === 'win');
  game.animT = 2.4; // a pleasing frozen moment for bobbing/swirls
}

if (shotMode) stageShot(shotMode);
else newRun(1, game.seed);
requestAnimationFrame(frame);
