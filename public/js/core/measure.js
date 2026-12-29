const TOLERANCE = 0.02;
const WALL_SEARCH = 4;

/** Index of the solid span of a cell that contains [lo, hi], or -1. */
function spanAt({ start, heights }, cell, lo, hi) {
  for (let i = start[cell]; i < start[cell + 1]; i += 2) {
    if (heights[i] <= lo + TOLERANCE && heights[i + 1] >= hi - TOLERANCE) return i;
  }
  return -1;
}

export const topOf = ({ start, heights }, cell) =>
  start[cell + 1] > start[cell] ? heights[start[cell + 1] - 1] : -Infinity;

/** Material around [lo, hi] in a cell as [from, to], minus the pockets of other inserts. Null if not solid. */
export function solidAround(material, cell, x, y, lo, hi, others) {
  const i = spanAt(material, cell, lo, hi);
  if (i < 0) return null;
  let from = material.heights[i];
  let to = material.heights[i + 1];
  for (const other of others) {
    for (const empty of other.voids) {
      if (empty.distance(x - other.x, y - other.y) > 0) continue;
      if (empty.lo < hi - 0.01 && empty.hi > lo + 0.01) return null;
      if (empty.hi <= lo + 0.01) from = Math.max(from, empty.hi);
      else to = Math.min(to, empty.lo);
    }
  }
  return [from, to];
}

/** Visits the cells within `margin` mm of a footprint. `cell` is -1 outside the grid. */
function eachCellNear(material, x, y, footprint, margin, visit) {
  const { x0, y0, step, nx, ny } = material;
  const range = footprint.outerRadius + margin;
  for (let row = Math.floor((y - range - y0) / step); row <= Math.ceil((y + range - y0) / step); row++) {
    for (let col = Math.floor((x - range - x0) / step); col <= Math.ceil((x + range - x0) / step); col++) {
      const px = x0 + col * step;
      const py = y0 + row * step;
      const distance = footprint.distance(px - x, py - y);
      if (distance > margin) continue;
      const inGrid = col >= 0 && row >= 0 && col < nx && row < ny;
      visit(inGrid ? row * nx + col : -1, distance, px, py);
    }
  }
}

export function surfaceOver(material, x, y, footprint) {
  let min = Infinity;
  let max = -Infinity;
  eachCellNear(material, x, y, footprint, 0, (cell) => {
    const top = cell < 0 ? -Infinity : topOf(material, cell);
    min = Math.min(min, top);
    max = Math.max(max, top);
  });
  return { min, max };
}

export const layerCount = (material, grid) =>
  Math.floor((material.bounds[5] - grid.firstLayer) / grid.layer + 1e-6) + 1;

const median = (values) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** Plastic left around a pocket, in mm. `outside` is the share of the pocket that breaks out of the model. */
export function measure(material, pocket, others = []) {
  const { x, y, footprint, mode, z0, z1, bore } = pocket;
  // The surface around a pocket open at the top may slope down, so its wall is checked up to 80% of the depth.
  const hi = mode === 'top' ? z0 + (z1 - z0) * 0.8 : z1;
  const near = others.filter(
    (o) => Math.hypot(o.x - x, o.y - y) <= o.footprint.outerRadius + footprint.outerRadius + WALL_SEARCH + 1,
  );
  const below = [];
  const above = [];
  let wall = WALL_SEARCH;
  let cells = 0;
  let outside = 0;
  eachCellNear(material, x, y, footprint, WALL_SEARCH, (cell, distance, px, py) => {
    // The screw goes through here, and the model may already have a hole for it.
    if (bore && Math.hypot(px - x, py - y) < bore.radius) return;
    const solid = cell < 0 ? null : solidAround(material, cell, px, py, z0, hi, near);
    const inside = distance <= 0;
    const lifted = solid && mode === 'bottom' && solid[0] > TOLERANCE;
    const covered = solid && mode === 'top' && inside && topOf(material, cell) > solid[1] + TOLERANCE;
    const fits = solid && !lifted && !covered;
    if (!fits) wall = Math.min(wall, distance);
    if (!inside) return;
    cells++;
    if (!fits) {
      outside++;
      return;
    }
    below.push(z0 - solid[0]);
    above.push(solid[1] - z1);
  });
  const lowest = (values) =>
    outside || !cells
      ? 0
      : Math.max(
          0,
          values.reduce((a, b) => Math.min(a, b)),
        );
  return {
    outside: cells ? outside / cells : 1,
    wall: Math.max(0, wall),
    wallIsOpenEnded: wall >= WALL_SEARCH,
    below: lowest(below),
    above: lowest(above),
    readBelow: median(below),
    readAbove: median(above),
  };
}

/** Plastic above and below a pocket that is already part of the model. */
export function measureCavity(material, { x, y, footprint, z0, z1 }) {
  const { start, heights, step } = material;
  const middle = (z0 + z1) / 2;
  let [below, above] = [Infinity, Infinity];
  eachCellNear(material, x, y, footprint, -step, (cell) => {
    if (cell < 0) return;
    for (let i = start[cell]; i < start[cell + 1]; i += 2) {
      const thickness = heights[i + 1] - heights[i];
      if (heights[i + 1] <= middle && (i + 2 === start[cell + 1] || heights[i + 2] > middle)) {
        below = Math.min(below, thickness);
      } else if (heights[i] > middle && (i === start[cell] || heights[i - 1] <= middle)) {
        above = Math.min(above, thickness);
      }
    }
  });
  return { outside: 0, below, above, readBelow: below, readAbove: above };
}

/** Why a pocket cannot be cut into an STL, as a message key. An STL needs one solid body around it. */
export function carveProblem(material, pocket) {
  const { x, y, z0, z1, bore, surface, mode } = pocket;
  let problem = null;
  eachCellNear(material, x, y, pocket.footprint, 0, (cell, _, px, py) => {
    if (problem) return;
    const inBore = bore && Math.hypot(px - x, py - y) < bore.radius;
    const lo = inBore ? Math.min(z0, bore.lo) : z0;
    const hi = inBore ? Math.max(z1, bore.hi) : z1;
    if (cell < 0 || spanAt(material, cell, lo, hi) < 0) {
      problem = inBore ? 'error.stlHole' : 'error.stlOutside';
      return;
    }
    const overlaps = material.overlaps.get(cell) ?? [];
    for (let i = 0; i + 1 < overlaps.length; i += 2) {
      if (overlaps[i] < hi - 0.01 && overlaps[i + 1] > lo + 0.01) problem = 'error.stlOverlap';
    }
  });
  const reachesTop = mode === 'top' || (bore && bore.hi > z1 + 1e-6);
  if (!problem && reachesTop && surface.max - surface.min > 0.03) return 'error.stlUneven';
  return problem;
}
