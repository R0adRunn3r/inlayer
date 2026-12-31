import { layerCount, solidAround, topOf } from './measure.js';
import { RECOMMENDED } from './pocket.js';

const TOLERANCE = 0.02;
const SEARCH_HEIGHT = 3;

/** Distance in mm from each cell to the nearest empty one (Felzenszwalb and Huttenlocher). */
function distanceToEmpty(mask, { nx, ny, step }) {
  const FAR = 1e12;
  const field = Float64Array.from(mask, (filled) => (filled ? FAR : 0));
  const size = Math.max(nx, ny);
  const parabolas = new Int32Array(size);
  const limits = new Float64Array(size + 1);
  const line = new Float64Array(size);
  const transform = (n, offset, stride) => {
    let k = 0;
    parabolas[0] = 0;
    limits[0] = -FAR;
    limits[1] = FAR;
    for (let q = 1; q < n; q++) {
      const height = field[offset + q * stride] + q * q;
      let crossing;
      do {
        const p = parabolas[k];
        crossing = (height - field[offset + p * stride] - p * p) / (2 * q - 2 * p);
      } while (crossing <= limits[k] && --k >= 0);
      parabolas[++k] = q;
      limits[k] = crossing;
      limits[k + 1] = FAR;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (limits[k + 1] < q) k++;
      line[q] = (q - parabolas[k]) ** 2 + field[offset + parabolas[k] * stride];
    }
    for (let q = 0; q < n; q++) field[offset + q * stride] = line[q];
  };
  for (let x = 0; x < nx; x++) transform(ny, x, nx);
  for (let y = 0; y < ny; y++) transform(nx, y * nx, 1);
  return field.map((squared) => Math.sqrt(squared) * step);
}

/**
 * Cells where the centre of an insert can go. `beside` marks the cells solid at the height of the pocket,
 * `around` those that also have enough plastic above and below. Null when there is not enough room.
 */
function findCentres(material, footprint, { beside, around }) {
  const { nx, ny, step } = material;
  const { wall } = RECOMMENDED;
  const { innerRadius, outerRadius } = footprint;
  const room = around.reduce((sum, cell) => sum + cell, 0) * step * step;
  if (room < Math.PI * innerRadius ** 2) return null;

  const toSide = distanceToEmpty(beside, material);
  const toSkin = distanceToEmpty(around, material);
  const outline = [];
  const margin = [];
  if (outerRadius > innerRadius + 0.01) {
    const reach = Math.ceil((outerRadius + wall) / step) + 1;
    for (let row = -reach; row <= reach; row++) {
      for (let col = -reach; col <= reach; col++) {
        const distance = footprint.distance(col * step, row * step);
        const nearEdge = Math.abs(distance) <= step;
        const sampledInside = distance < 0 && col % 2 === 0 && row % 2 === 0;
        if (nearEdge || sampledInside) outline.push([col, row]);
        else if (Math.abs(distance - wall) <= step) margin.push([col, row]);
      }
    }
  }
  const allFilled = (mask, offsets, x, y) =>
    offsets.every(([col, row]) => {
      const cx = x + col;
      const cy = y + row;
      return cx >= 0 && cy >= 0 && cx < nx && cy < ny && mask[cy * nx + cx];
    });
  const accepts = (cell) => {
    if (toSkin[cell] < innerRadius + step || toSide[cell] < innerRadius + wall + step) return false;
    if (toSkin[cell] >= outerRadius + step && toSide[cell] >= outerRadius + wall + step) return true;
    const x = cell % nx;
    const y = Math.floor(cell / nx);
    return allFilled(around, outline, x, y) && allFilled(beside, margin, x, y);
  };
  return { toSide, accepts };
}

/** Builds the two masks of findCentres. `classify` returns null, 'beside' or 'around' for a cell. */
function maskCells(material, classify) {
  const { x0, y0, step, nx, ny, start } = material;
  const beside = new Uint8Array(nx * ny);
  const around = new Uint8Array(nx * ny);
  for (let cell = 0; cell < beside.length; cell++) {
    if (start[cell + 1] === start[cell]) continue;
    const kind = classify(cell, x0 + (cell % nx) * step, y0 + Math.floor(cell / nx) * step);
    beside[cell] = kind ? 1 : 0;
    around[cell] = kind === 'around' ? 1 : 0;
  }
  return { beside, around };
}

const skinLayers = (grid) => Math.max(2, Math.ceil(RECOMMENDED.skin / grid.layer - 1e-6));

function closedLevel(material, grid, { layers }, others, floorLayer) {
  const skin = skinLayers(grid) * grid.layer;
  const z0 = grid.top(floorLayer);
  const z1 = grid.top(floorLayer + layers);
  return maskCells(material, (cell, x, y) => {
    const solid = solidAround(material, cell, x, y, z0, z1, others);
    if (!solid) return null;
    const covered = solid[0] <= Math.max(0, z0 - skin) + TOLERANCE && solid[1] >= z1 + skin - TOLERANCE;
    return covered ? 'around' : 'beside';
  });
}

function bottomLevel(material, grid, { layers }, others) {
  const z1 = grid.top(layers);
  return maskCells(material, (cell, x, y) => {
    const solid = solidAround(material, cell, x, y, 0, z1, others);
    if (!solid || solid[0] > TOLERANCE) return null;
    return solid[1] >= z1 + RECOMMENDED.skin - TOLERANCE ? 'around' : 'beside';
  });
}

function topLevel(material, grid, { depth }, others, surface) {
  const z0 = surface - depth;
  return maskCells(material, (cell, x, y) => {
    const solid = solidAround(material, cell, x, y, z0, surface - depth * 0.2, others);
    if (!solid) return null;
    const top = topOf(material, cell);
    const flat = top >= surface - 0.01 && top <= surface + 2 * grid.layer && top <= solid[1] + TOLERANCE;
    return flat && solid[0] <= z0 - RECOMMENDED.skin + TOLERANCE ? 'around' : 'beside';
  });
}

/** Heights of the top surfaces large enough for a footprint, highest first. */
function topSurfaces(material, grid, { footprint, depth }) {
  const cellsNeeded = (Math.PI * footprint.innerRadius ** 2) / material.step ** 2;
  const counts = new Map();
  for (let cell = 0; cell < material.nx * material.ny; cell++) {
    const top = topOf(material, cell);
    if (top <= 0) continue;
    const level = Math.floor(top / grid.layer + 1e-3);
    counts.set(level, (counts.get(level) ?? 0) + 1);
  }
  return [...counts.keys()]
    .filter((level) => counts.get(level) + (counts.get(level + 1) ?? 0) >= cellsNeeded)
    .map((level) => level * grid.layer)
    .filter((surface) => surface - depth >= 2 * grid.layer)
    .sort((a, b) => b - a);
}

/** Heights to try for an insert, each with its masks. Closed pockets follow the given order of floor layers. */
function* candidateLevels(material, grid, needs, others, floorLayers) {
  if (needs.mode === 'bottom') {
    yield { floorLayer: null, masks: bottomLevel(material, grid, needs, others) };
  } else if (needs.mode === 'top') {
    for (const surface of topSurfaces(material, grid, needs)) {
      yield { floorLayer: null, masks: topLevel(material, grid, needs, others, surface) };
    }
  } else {
    for (const floorLayer of floorLayers) {
      yield { floorLayer, masks: closedLevel(material, grid, needs, others, floorLayer) };
    }
  }
}

function floorRange(material, grid, needs) {
  const lowest = skinLayers(grid);
  const highest = Math.min(layerCount(material, grid) - lowest, grid.lastPause - 1) - needs.layers;
  return Array.from({ length: Math.max(0, highest - lowest + 1) }, (_, i) => lowest + i);
}

const cellPosition = ({ x0, y0, step, nx }, cell) => ({
  x: x0 + (cell % nx) * step,
  y: y0 + Math.floor(cell / nx) * step,
});

/** Best spot as close as possible to the bottom or to the top of the object, away from its sides. */
export function findSpot(material, grid, needs, { from = 'bottom', others = [] } = {}) {
  const floors = floorRange(material, grid, needs);
  if (from === 'top') floors.reverse();
  for (const { floorLayer, masks } of candidateLevels(material, grid, needs, others, floors)) {
    const centres = findCentres(material, needs.footprint, masks);
    if (!centres) continue;
    const { toSide, accepts } = centres;
    let best = -1;
    for (let cell = 0; cell < toSide.length; cell++) {
      if (toSide[cell] > (toSide[best] ?? -1) && accepts(cell)) best = cell;
    }
    if (best < 0) continue;

    // On long shapes many cells are equally good: take the middle one.
    let [sumX, sumY, count] = [0, 0, 0];
    for (let cell = 0; cell < toSide.length; cell++) {
      if (toSide[cell] <= toSide[best] - material.step || !accepts(cell)) continue;
      sumX += cell % material.nx;
      sumY += Math.floor(cell / material.nx);
      count++;
    }
    const middle = Math.round(sumY / count) * material.nx + Math.round(sumX / count);
    return { ...cellPosition(material, accepts(middle) ? middle : best), floorLayer };
  }
  return null;
}

/** Valid spot nearest to a point, preferring the same height. */
export function nearestSpot(material, grid, needs, { x, y, floorLayer }, others = []) {
  const floors = floorRange(material, grid, needs)
    .filter((floor) => Math.abs(floor - floorLayer) * grid.layer <= SEARCH_HEIGHT)
    .sort((a, b) => Math.abs(a - floorLayer) - Math.abs(b - floorLayer));
  let best = null;
  for (const level of candidateLevels(material, grid, needs, others, floors)) {
    const climb = level.floorLayer === null ? 0 : Math.abs(level.floorLayer - floorLayer) * grid.layer * 2;
    if (best && best.cost <= climb) break;
    const centres = findCentres(material, needs.footprint, level.masks);
    if (!centres) continue;
    for (let cell = 0; cell < centres.toSide.length; cell++) {
      const spot = cellPosition(material, cell);
      const distance = Math.hypot(spot.x - x, spot.y - y);
      const cost = distance + climb;
      if ((!best || cost < best.cost) && centres.accepts(cell)) {
        best = { ...spot, floorLayer: level.floorLayer, distance, cost };
      }
    }
  }
  return best;
}
