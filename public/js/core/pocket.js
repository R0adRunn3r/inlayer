import { cavityPocket, fitsCavity } from './cavities.js';
import { layerCount, measure, measureCavity, surfaceOver } from './measure.js';
import { footprint } from './shapes.js';

/** Recommended plastic above, below and beside a pocket, in mm. */
export const RECOMMENDED = { skin: 0.6, wall: 0.8 };

const MIN_WALL = 0.4;
const MAX_NFC_DEPTH = 5;
const METAL_DISTANCE = 10;
const MAX_BRIDGE = 20;
const METAL = ['magnet', 'nut', 'coin'];

export function pocketNeeds(insert, grid) {
  const depth = insert.h + insert.topGap;
  const layers =
    insert.mode === 'bottom'
      ? Math.ceil((depth - grid.firstLayer) / grid.layer - 1e-6) + 1
      : Math.ceil(depth / grid.layer - 1e-6);
  return {
    mode: insert.mode,
    depth,
    layers: Math.max(1, layers),
    footprint: footprint({ ...insert, clearance: insert.sideGap }),
  };
}

export function resolvePocket(insert, grid, material) {
  if (insert.cavity) return cavityPocket(insert.cavity, grid);
  const { x, y, mode, floorLayer } = insert;
  const { footprint: outline, depth, layers } = pocketNeeds(insert, grid);
  const surface = surfaceOver(material, x, y, outline);
  const surfaceTop = Number.isFinite(surface.max) ? surface.max : 0;

  let z0 = 0;
  let z1 = grid.top(layers);
  let pauseLayer = null;
  if (mode === 'closed') {
    z0 = grid.top(floorLayer);
    z1 = grid.top(floorLayer + layers);
    pauseLayer = floorLayer + layers + 1;
  } else if (mode === 'top') {
    z1 = Number.isFinite(surface.min) ? surface.min : 0;
    const floor = Math.floor((z1 - depth - grid.firstLayer) / grid.layer + 1 + 1e-4);
    z0 = floor >= 1 ? grid.top(floor) : z1 - depth;
  }

  const direction = insert.boreDirection;
  const bore =
    direction === 'none'
      ? null
      : {
          radius: insert.bore / 2,
          lo: direction === 'up' ? z0 : 0,
          hi: direction === 'down' || mode === 'top' ? z1 : Math.max(z1, surfaceTop),
        };
  const voids = [{ distance: outline.distance, lo: z0, hi: z1 }];
  if (bore) voids.push({ distance: (dx, dy) => Math.hypot(dx, dy) - bore.radius, lo: bore.lo, hi: bore.hi });
  return { x, y, mode, footprint: outline, z0, z1, surface, bore, voids, layers, pauseLayer };
}

const gap = (a, b) =>
  Math.hypot(a.x - b.x, a.y - b.y, Math.max(0, a.z0 - b.z1, b.z0 - a.z1)) -
  a.footprint.outerRadius -
  b.footprint.outerRadius;

/** Measures a placed insert and decides whether it fits: level 'ok', 'warn' or 'bad', with a message key. */
export function reviewInsert(entry, entries, material, grid) {
  const { insert, pocket } = entry;
  if (insert.cavity) {
    const fits = fitsCavity(insert, insert.cavity);
    const size = measureCavity(material, pocket);
    return { size, level: fits ? 'ok' : 'bad', message: fits ? 'fit.cavity' : 'fit.tooBig', bridge: 0 };
  }
  const others = entries.filter((other) => other !== entry);
  const size = measure(
    material,
    pocket,
    others.map((other) => other.pocket),
  );
  const thinnest = 2 * grid.layer - 0.02;
  const recommended = RECOMMENDED.skin - 0.05;
  const hasFloor = insert.mode !== 'bottom';
  const hasRoof = insert.mode !== 'top';
  const nfc = insert.kind === 'nfc';
  const bridge = pocket.footprint.innerRadius * 2;
  const metalNearby = others.some((o) => METAL.includes(o.insert.kind) && gap(pocket, o.pocket) < METAL_DISTANCE);

  const checks = [
    ['bad', 'fit.outside', size.outside > 0.98],
    ['bad', 'fit.layerChange', pocket.pauseLayer > grid.lastPause],
    ['bad', 'fit.breaksOut', size.outside > 0],
    ['bad', 'fit.noWall', size.wall < MIN_WALL],
    ['bad', 'fit.noFloor', hasFloor && size.below < thinnest],
    ['bad', 'fit.noRoof', hasRoof && size.above < thinnest],
    ['warn', 'fit.nearMetal', nfc && metalNearby],
    ['warn', 'fit.thinWall', size.wall < RECOMMENDED.wall],
    ['warn', 'fit.thinFloor', hasFloor && size.below < recommended],
    ['warn', 'fit.thinRoof', hasRoof && size.above < recommended],
    ['warn', 'fit.longBridge', insert.mode === 'bottom' && bridge > MAX_BRIDGE],
    [
      'warn',
      'fit.tooDeep',
      nfc && insert.mode === 'closed' && Math.min(size.readBelow, size.readAbove) > MAX_NFC_DEPTH,
    ],
  ];
  const [level, message] = checks.find(([, , applies]) => applies) ?? ['ok', 'fit.ok'];
  return { size, level, message, bridge };
}

export const highestFloor = (insert, grid, material) =>
  Math.max(2, Math.min(layerCount(material, grid) - 2, grid.lastPause - 1) - pocketNeeds(insert, grid).layers);

export const pauseLayers = (entries) =>
  [...new Set(entries.map(({ pocket }) => pocket.pauseLayer).filter(Boolean))].sort((a, b) => a - b);
