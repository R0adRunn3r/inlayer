import { footprint } from '../public/js/core/shapes.js';

const TAU = 2 * Math.PI;
const positive = (angle) => ((angle % TAU) + TAU) % TAU;

/** Path of a G1, G2 or G3 move as { length, bounds, at(t) }, with t from 0 to 1. */
function readMove(command, from, to, { I = 0, J = 0 }) {
  if (command === 'G1') {
    return {
      length: Math.hypot(to.x - from.x, to.y - from.y),
      bounds: [Math.min(from.x, to.x), Math.min(from.y, to.y), Math.max(from.x, to.x), Math.max(from.y, to.y)],
      at: (t) => [from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t],
    };
  }
  const cx = from.x + I;
  const cy = from.y + J;
  const radius = Math.hypot(I, J);
  const start = Math.atan2(from.y - cy, from.x - cx);
  const end = Math.atan2(to.y - cy, to.x - cx);
  const sweep = command === 'G2' ? -(positive(start - end) || TAU) : positive(end - start) || TAU;
  return {
    length: radius * Math.abs(sweep),
    bounds: [cx - radius, cy - radius, cx + radius, cy + radius],
    at: (t) => [cx + radius * Math.cos(start + sweep * t), cy + radius * Math.sin(start + sweep * t)],
  };
}

/** How close to a pocket filament must be to belong to the same object, in mm. */
const NEARBY = 1;

/**
 * Filament extruded inside each pocket, the layers it spans, whether the next layer covers it, and the pauses.
 * The next layer is the first one printed around the pocket: other objects may have layers in between.
 */
export function analyseGcode(text, targets) {
  const pockets = targets.map((target) => {
    const { distance, outerRadius } = footprint({ ...target, clearance: target.sideGap });
    const seen = new Set();
    return {
      ...target,
      distance,
      range: outerRadius + NEARBY,
      seen,
      coverZ: null,
      filament: 0,
      covered: false,
      nearest: Infinity,
    };
  });
  const lastZ = Math.max(...targets.map(({ z1 }) => z1)) + 1.5;
  const pauses = [];
  const position = { x: 0, y: 0 };
  let z = 0;
  let layer = 0;

  for (const line of text.split('\n')) {
    if (line.startsWith('; Z_HEIGHT:')) {
      z = Number(line.slice(11));
      layer++;
      for (const pocket of pockets) {
        if (z > pocket.z0 + 0.01 && z < pocket.z1 + 0.01) pocket.seen.add(z);
      }
      continue;
    }
    if (line.startsWith('; PAUSE_PRINT')) pauses.push({ layer, z });
    const command = line.slice(0, 2);
    if (!layer || z > lastZ || line[2] !== ' ' || !['G1', 'G2', 'G3'].includes(command)) continue;

    const words = Object.fromEntries([...line.matchAll(/([XYEIJ])(-?\d*\.?\d+)/g)].map(([, k, v]) => [k, Number(v)]));
    const target = { x: words.X ?? position.x, y: words.Y ?? position.y };
    const moves = 'X' in words || 'Y' in words || 'I' in words;
    if (words.E > 0 && moves) {
      const move = readMove(command, position, target, words);
      for (const pocket of pockets) trackMove(pocket, move, words.E, z);
    }
    Object.assign(position, target);
  }
  return {
    pauses,
    layers: layer,
    pockets: pockets.map(({ filament, covered, seen, nearest }) => ({ filament, covered, layers: seen.size, nearest })),
  };
}

function trackMove(pocket, { length, bounds, at }, extruded, z) {
  const inPocket = pocket.seen.has(z);
  const isAbove = z > pocket.z1 + 0.01 && (pocket.coverZ === null || pocket.coverZ === z);
  if (!inPocket && !isAbove) return;
  const { x, y, range } = pocket;
  if (bounds[0] > x + range || bounds[2] < x - range || bounds[1] > y + range || bounds[3] < y - range) return;
  const steps = Math.min(400, Math.max(4, Math.ceil(length / 0.4)));
  let inside = 0;
  let nearest = Infinity;
  for (let i = 0; i <= steps; i++) {
    const [px, py] = at(i / steps);
    const distance = pocket.distance(px - x, py - y);
    nearest = Math.min(nearest, distance);
    if (distance < -0.05) inside++;
  }
  if (inPocket) pocket.nearest = Math.min(pocket.nearest, nearest);
  else if (nearest < NEARBY) pocket.coverZ = z;
  if (!inside) return;
  if (inPocket) pocket.filament += (extruded * inside) / (steps + 1);
  else pocket.covered = true;
}
