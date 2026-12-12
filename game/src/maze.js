// Seeded maze generation and pathfinding for Lantern Cartographer.
// A maze is a grid of cells; each cell records which of its four walls stand.
// Generation is an iterative recursive-backtracker, then a few walls are
// knocked through ("braiding") so the maze has loops and route choices
// instead of one forced corridor with dead ends.

export const DIRS = [
  { name: 'north', dx: 0, dy: -1, wall: 'n', opposite: 's' },
  { name: 'east', dx: 1, dy: 0, wall: 'e', opposite: 'w' },
  { name: 'south', dx: 0, dy: 1, wall: 's', opposite: 'n' },
  { name: 'west', dx: -1, dy: 0, wall: 'w', opposite: 'e' },
];

/** Deterministic PRNG (mulberry32) so a seed always charts the same maze. */
export function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return function rng() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(text) {
  let h = 2166136261;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const idx = (cols, x, y) => y * cols + x;
export const inBounds = (maze, x, y) => x >= 0 && y >= 0 && x < maze.cols && y < maze.rows;

export function generateMaze(cols, rows, seed, braidChance = 0.09) {
  const rng = makeRng(seed);
  const cells = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      cells.push({ x, y, walls: { n: true, e: true, s: true, w: true }, seen: false });
    }
  }
  const maze = { cols, rows, cells, seed };
  const stack = [cells[0]];
  cells[0].seen = true;
  while (stack.length) {
    const cur = stack[stack.length - 1];
    const options = DIRS
      .map((d) => ({ d, next: inBounds(maze, cur.x + d.dx, cur.y + d.dy) ? cells[idx(cols, cur.x + d.dx, cur.y + d.dy)] : null }))
      .filter((o) => o.next && !o.next.seen);
    if (!options.length) { stack.pop(); continue; }
    const { d, next } = options[Math.floor(rng() * options.length)];
    cur.walls[d.wall] = false;
    next.walls[d.opposite] = false;
    next.seen = true;
    stack.push(next);
  }
  // Braid: remove some interior walls to create loops and shortcuts.
  for (const cell of cells) {
    for (const d of DIRS) {
      const nx = cell.x + d.dx, ny = cell.y + d.dy;
      if (!inBounds(maze, nx, ny) || !cell.walls[d.wall]) continue;
      if (rng() < braidChance) {
        cell.walls[d.wall] = false;
        cells[idx(cols, nx, ny)].walls[d.opposite] = false;
      }
    }
  }
  for (const cell of cells) delete cell.seen;
  return maze;
}

export function cellAt(maze, x, y) {
  return inBounds(maze, x, y) ? maze.cells[idx(maze.cols, x, y)] : null;
}

/** Open neighbours of a cell (no wall between), as {x, y, dir}. */
export function openNeighbours(maze, x, y) {
  const cell = cellAt(maze, x, y);
  if (!cell) return [];
  const out = [];
  for (const d of DIRS) {
    if (!cell.walls[d.wall] && inBounds(maze, x + d.dx, y + d.dy)) {
      out.push({ x: x + d.dx, y: y + d.dy, dir: d });
    }
  }
  return out;
}

export function degree(maze, x, y) {
  return openNeighbours(maze, x, y).length;
}

/** Breadth-first distances + parents from a start cell. */
export function bfs(maze, sx, sy) {
  const dist = new Map([[`${sx},${sy}`, 0]]);
  const parent = new Map();
  const queue = [{ x: sx, y: sy }];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const d0 = dist.get(`${cur.x},${cur.y}`);
    for (const n of openNeighbours(maze, cur.x, cur.y)) {
      const key = `${n.x},${n.y}`;
      if (!dist.has(key)) {
        dist.set(key, d0 + 1);
        parent.set(key, cur);
        queue.push(n);
      }
    }
  }
  return { dist, parent };
}

/** Shortest path (list of cells, start excluded, goal included) or null. */
export function findPath(maze, sx, sy, gx, gy) {
  if (sx === gx && sy === gy) return [];
  const { dist, parent } = bfs(maze, sx, sy);
  if (!dist.has(`${gx},${gy}`)) return null;
  const path = [];
  let cur = { x: gx, y: gy };
  while (!(cur.x === sx && cur.y === sy)) {
    path.push(cur);
    cur = parent.get(`${cur.x},${cur.y}`);
  }
  return path.reverse();
}

/** The reachable cell farthest (by corridor distance) from a start. */
export function farthestCell(maze, sx, sy) {
  const { dist } = bfs(maze, sx, sy);
  let best = { x: sx, y: sy, dist: 0 };
  for (const [key, d] of dist) {
    if (d > best.dist) {
      const [x, y] = key.split(',').map(Number);
      best = { x, y, dist: d };
    }
  }
  return best;
}
