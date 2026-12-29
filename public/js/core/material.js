import { determinant, multiply, transformPoint } from './matrix.js';

const MIN_STEP = 0.2;
const MAX_STEP = 0.4;

export function placedVolumes(project, instance, subtype) {
  const { volumes } = project.objects.get(instance.objectId);
  return volumes
    .filter((volume) => volume.subtype === subtype)
    .map(({ mesh, transform }) => {
      const matrix = multiply(transform, instance.transform);
      const positions = new Float32Array(mesh.positions.length);
      for (let i = 0; i < positions.length; i += 3) {
        positions.set(transformPoint(matrix, ...mesh.positions.subarray(i, i + 3)), i);
      }
      return { positions, index: mesh.index, mirrored: determinant(matrix) < 0 };
    });
}

/** [minX, minY, minZ, maxX, maxY, maxZ] */
export function boundsOf(volumes) {
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const { positions } of volumes) {
    for (let i = 0; i < positions.length; i++) {
      const axis = i % 3;
      if (positions[i] < bounds[axis]) bounds[axis] = positions[i];
      if (positions[i] > bounds[axis + 3]) bounds[axis + 3] = positions[i];
    }
  }
  return bounds;
}

/** Side of an edge a point is on. Computed in a fixed order, so two faces never both claim their shared edge. */
function edgeSide(ax, ay, bx, by, px, py) {
  if (ax > bx || (ax === bx && ay > by)) return -((ax - bx) * (py - by) - (ay - by) * (px - bx)) || -1;
  return (bx - ax) * (py - ay) - (by - ay) * (px - ax) || 1;
}

/** Calls `hit(cell, z, direction)` wherever the vertical line through a cell crosses a face; +1 enters the solid. */
function eachCrossing(volumes, grid, hit) {
  const { x0, y0, step, nx, ny } = grid;
  for (const { positions: p, index, mirrored } of volumes) {
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i] * 3;
      const b = index[i + 1] * 3;
      const c = index[i + 2] * 3;
      const [ax, ay, bx, by, cx, cy] = [p[a], p[a + 1], p[b], p[b + 1], p[c], p[c + 1]];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area === 0) continue;
      const sign = Math.sign(area);
      const direction = sign > 0 !== mirrored ? -1 : 1;
      const fromX = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - x0) / step));
      const toX = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - x0) / step));
      const fromY = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / step));
      const toY = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - y0) / step));
      for (let y = fromY; y <= toY; y++) {
        for (let x = fromX; x <= toX; x++) {
          const px = x0 + x * step;
          const py = y0 + y * step;
          const wa = edgeSide(bx, by, cx, cy, px, py) * sign;
          const wb = edgeSide(cx, cy, ax, ay, px, py) * sign;
          const wc = edgeSide(ax, ay, bx, by, px, py) * sign;
          if (wa <= 0 || wb <= 0 || wc <= 0) continue;
          hit(y * nx + x, (wa * p[a + 2] + wb * p[b + 2] + wc * p[c + 2]) / (wa + wb + wc), direction);
        }
      }
    }
  }
}

function collectCrossings(volumes, grid) {
  const cells = grid.nx * grid.ny;
  const start = new Uint32Array(cells + 1);
  eachCrossing(volumes, grid, (cell) => start[cell + 1]++);
  for (let i = 0; i < cells; i++) start[i + 1] += start[i];
  const heights = new Float32Array(start[cells]);
  const directions = new Int8Array(start[cells]);
  const next = start.slice(0, -1);
  eachCrossing(volumes, grid, (cell, z, direction) => {
    const i = next[cell]++;
    heights[i] = z;
    directions[i] = direction;
  });
  return { start, heights, directions };
}

/** Solid stretches of one cell as [from, to, from, to...], and those covered by more than one body. */
function solidSpans({ start, heights, directions }, cell) {
  const crossings = [];
  for (let i = start[cell]; i < start[cell + 1]; i++) crossings.push([heights[i], directions[i]]);
  crossings.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const spans = [];
  const overlaps = [];
  let depth = 0;
  for (const [z, direction] of crossings) {
    const before = depth;
    depth += direction;
    if (before > 1 !== depth > 1) overlaps.push(z);
    if (before <= 0 && depth > 0) {
      const touchesPrevious = spans.length && z - spans.at(-1) < 1e-3;
      if (touchesPrevious) spans.pop();
      else spans.push(z);
    } else if (before > 0 && depth <= 0) {
      spans.push(z);
    }
  }
  if (spans.length % 2) spans.pop();
  return { spans, overlaps, closed: depth === 0 };
}

function subtractSpans(spans, cuts) {
  let rest = spans;
  for (let c = 0; c < cuts.length; c += 2) {
    const next = [];
    for (let i = 0; i < rest.length; i += 2) {
      const [from, to] = [rest[i], rest[i + 1]];
      if (cuts[c + 1] <= from || cuts[c] >= to) next.push(from, to);
      else {
        if (cuts[c] > from) next.push(from, cuts[c]);
        if (cuts[c + 1] < to) next.push(cuts[c + 1], to);
      }
    }
    rest = next;
  }
  return rest;
}

/**
 * Where an object is solid: for every cell of an XY grid, the stretches of Z filled with material.
 * It makes measuring around an insert fast enough to follow the pointer.
 */
export function buildMaterial(project, instance) {
  const parts = placedVolumes(project, instance, 'normal_part');
  const cuts = placedVolumes(project, instance, 'negative_part');
  const bounds = boundsOf(parts);
  const width = bounds[3] - bounds[0];
  const depth = bounds[4] - bounds[1];
  const step = Math.min(MAX_STEP, Math.max(MIN_STEP, Math.max(width, depth) / 500));
  const grid = {
    step,
    // The odd offsets keep grid lines off vertices and edges placed at round coordinates.
    x0: bounds[0] - 2 * step + step * 0.0137035,
    y0: bounds[1] - 2 * step + step * 0.0271828,
    nx: Math.ceil(width / step) + 4,
    ny: Math.ceil(depth / step) + 4,
  };
  const partCrossings = collectCrossings(parts, grid);
  const cutCrossings = cuts.length ? collectCrossings(cuts, grid) : null;

  const cells = grid.nx * grid.ny;
  const start = new Uint32Array(cells + 1);
  const heights = [];
  const overlaps = new Map();
  let filled = 0;
  let open = 0;
  for (let cell = 0; cell < cells; cell++) {
    const solid = solidSpans(partCrossings, cell);
    const spans = cutCrossings ? subtractSpans(solid.spans, solidSpans(cutCrossings, cell).spans) : solid.spans;
    if (solid.overlaps.length > 1) overlaps.set(cell, solid.overlaps);
    if (!solid.closed) open++;
    if (spans.length) filled++;
    for (const z of spans) heights.push(z);
    start[cell + 1] = heights.length;
  }
  return { ...grid, bounds, start, heights: new Float32Array(heights), overlaps, defects: filled ? open / filled : 0 };
}
