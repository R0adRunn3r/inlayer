import { createInsert, PRESETS } from './presets.js';
import { footprint } from './shapes.js';

const MIN_HEIGHT = 0.3;
const MAX_HEIGHT = 30;
const MIN_RADIUS = 0.8;
const MAX_LENGTH = 100;
/** Shares of a pocket: closed by the lid, with a floor, and where lid and floor meet the walls. */
const MIN_COVER = 0.5;
const MIN_ATTACHED = 0.8;
/** Share of the walls that may be open, for example for a wire. */
const MAX_SIDE_OPENING = 0.15;
/** When a lid starts right where a layer is cut, it may land on either layer: the pause goes before both. */
const MARGIN = 0.003;
const SAMPLES = 1500;
/** A press fit may be this much tighter than the insert. */
const PRESS_FIT = 0.1;
/** Share of the pocket that a standard insert must fill to be suggested. Other shapes than the pocket count less. */
const MIN_FILL = 0.6;
const OTHER_SHAPE = 0.8;
const THINNEST_TAG = 0.2;

/** Slicers cut a layer at half its height: that is where it turns out solid or empty. */
const middleOf = ({ layer, firstLayer, top }, n) => (n === 1 ? firstLayer / 2 : top(n) - layer / 2);
const firstLayerAbove = ({ layer, firstLayer }, z) =>
  z < firstLayer / 2 ? 1 : Math.floor((z - firstLayer) / layer + 0.5 + 1e-6) + 2;

const neighbours = (cell, nx) => [cell - 1, cell + 1, cell - nx, cell + nx];

/** Top of the plastic under a height, -Infinity when there is none, or null if that height is solid. */
function floorUnder({ start, heights }, cell, z) {
  let floor = -Infinity;
  for (let i = start[cell]; i < start[cell + 1] && heights[i] <= z; i += 2) {
    if (heights[i + 1] > z) return null;
    floor = heights[i + 1];
  }
  return floor;
}

/** Undersides of the plastic, as patches of neighbouring cells closed by the same layer. */
function* lids({ nx, ny, step, start, heights }, grid) {
  const closing = new Int32Array(heights.length);
  for (let cell = 0; cell < nx * ny; cell++) {
    for (let i = start[cell]; i < start[cell + 1]; i += 2) {
      const below = i > start[cell] ? heights[i - 1] : 0;
      if (heights[i] - below >= MIN_HEIGHT) closing[i] = firstLayerAbove(grid, heights[i] - MARGIN);
    }
  }
  for (let cell = 0; cell < nx * ny; cell++) {
    for (let i = start[cell]; i < start[cell + 1]; i += 2) {
      const layer = closing[i];
      if (!layer) continue;
      closing[i] = 0;
      const cells = [cell];
      for (const current of cells) {
        for (const next of neighbours(current, nx)) {
          for (let j = start[next]; j < start[next + 1]; j += 2) {
            if (closing[j] !== layer) continue;
            closing[j] = 0;
            cells.push(next);
          }
        }
      }
      if (cells.length * step * step >= Math.PI * MIN_RADIUS ** 2) yield { layer, lid: cells };
    }
  }
}

/** The empty cells around a lid at a height. Null when they reach outside or go far beyond the lid. */
function openingUnder(material, lid, z, marks, mark) {
  const { nx, ny } = material;
  const cells = [...lid];
  for (const cell of cells) marks[cell] = mark;
  for (const cell of cells) {
    const x = cell % nx;
    const atEdge = x === 0 || x === nx - 1 || cell < nx || cell >= nx * (ny - 1);
    if (atEdge || cells.length * MIN_COVER > lid.length) return null;
    for (const next of neighbours(cell, nx)) {
      if (marks[next] === mark || floorUnder(material, next, z) === null) continue;
      marks[next] = mark;
      cells.push(next);
    }
  }
  return cells;
}

const quantile = (values, share) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * share)];

/** The circle, hexagon or rectangle that best covers some cells. `error` is the share of area that differs. */
function matchShape(material, cells) {
  const { x0, y0, nx, step } = material;
  const area = cells.length * step * step;
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const x = mean(cells.map((cell) => x0 + (cell % nx) * step));
  const y = mean(cells.map((cell) => y0 + Math.floor(cell / nx) * step));
  const points = cells.map((cell) => [x0 + (cell % nx) * step - x, y0 + Math.floor(cell / nx) * step - y]);
  const [xx, yy, xy] = [0, 1, 2].map((k) => mean(points.map(([px, py]) => [px * px, py * py, px * py][k])));
  const samples = points.filter((_, i) => i % Math.ceil(points.length / SAMPLES) === 0);

  const candidates = [{ shape: 'circle', w: 2 * Math.sqrt(area / Math.PI), rot: 0 }];
  for (let rot = 0; rot < 60; rot += 3) candidates.push({ shape: 'hex', w: Math.sqrt((area * 2) / Math.sqrt(3)), rot });
  for (let rot = 0; rot < 180; rot += 3) {
    const [cos, sin] = [Math.cos((rot * Math.PI) / 180), Math.sin((rot * Math.PI) / 180)];
    // How far evenly placed points spread gives the length of each side.
    const side = (c, s) => Math.sqrt(12 * (c * c * xx + s * s * yy + 2 * c * s * xy) + step * step);
    const [w, d] = [side(cos, sin), side(-sin, cos)];
    const scale = Math.sqrt(area / (w * d));
    if (w >= d) candidates.push({ shape: 'rect', w: w * scale, d: d * scale, rot });
  }
  const error = (shape) => {
    const outline = footprint(shape);
    return mean(samples.map((point) => (outline.distance(...point) > 0 ? 1 : 0)));
  };
  const [simplest, ...others] = candidates.map((shape) => ({ ...shape, error: error(shape) }));
  const best = others.reduce((a, b) => (b.error < a.error ? b : a));
  return { x, y, ...(best.error < simplest.error - 0.01 ? best : simplest) };
}

/**
 * Closed pockets that a model already has, which can only be filled during a pause. Nothing in a file says what
 * a hollow is for, so its shape decides: one layer closes it, the walls go straight up to the lid and there is
 * a floor. Domes, arches, side pockets, open pockets and the gaps of moving parts do not pass.
 */
export function findCavities(material, grid) {
  const { nx, ny } = material;
  const marks = new Int32Array(nx * ny);
  const found = [];
  let mark = 0;
  for (const { layer, lid } of lids(material, grid)) {
    const z = middleOf(grid, layer - 1);
    const cells = layer > 2 && openingUnder(material, lid, z, marks, ++mark);
    if (!cells) continue;

    const floors = cells.map((cell) => firstLayerAbove(grid, floorUnder(material, cell, z) + MARGIN) - 1);
    const resting = floors.filter((floor) => floor > 0);
    if (resting.length < cells.length * MIN_COVER) continue;
    const floorLayer = quantile([...resting], 0.1);
    const height = grid.top(layer - 1) - grid.top(floorLayer);
    if (height < MIN_HEIGHT || height > MAX_HEIGHT) continue;

    const covered = new Set(lid);
    let sides = 0;
    let open = 0;
    let attached = 0;
    cells.forEach((cell, i) => {
      for (const next of neighbours(cell, nx)) {
        if (marks[next] === mark) continue;
        sides++;
        if (covered.has(cell) && floors[i] >= floorLayer) attached++;
        for (let n = Math.max(floors[i], floorLayer) + 1; n < layer; n++) {
          if (floorUnder(material, next, middleOf(grid, n)) === null) continue;
          open++;
          break;
        }
      }
    });
    if (open > sides * MAX_SIDE_OPENING || attached < sides * MIN_ATTACHED) continue;

    const shape = matchShape(material, cells);
    if (Math.max(shape.w, shape.d ?? 0) <= MAX_LENGTH) found.push({ ...shape, height, floorLayer, pauseLayer: layer });
  }
  return found;
}

const area = ({ shape, w, d = w }) => w * d * { circle: Math.PI / 4, hex: Math.sqrt(3) / 2, rect: 1 }[shape];
const round = (value) => Math.round(value * 10) / 10;

export function fitsCavity(insert, cavity) {
  const hole = footprint(cavity);
  const { points } = footprint({ ...insert, rot: cavity.rot });
  return insert.h <= cavity.height + MARGIN && points.every((point) => hole.distance(...point) <= PRESS_FIT);
}

/** An insert for a pocket of the model. NFC tags come in many thicknesses, so they adapt to it. */
export function fillCavity(cavity, preset = suggestPreset(cavity)) {
  const { x, y, shape, w, d = w, rot, height, floorLayer } = cavity;
  const place = { x, y, floorLayer, rot, mode: 'closed', boreDirection: 'none', cavity };
  if (preset === 'custom') return createInsert(preset, { ...place, shape, w: round(w), d: round(d), h: round(height) });
  const insert = createInsert(preset, place);
  if (insert.kind === 'nfc') insert.h = Math.min(insert.h, Math.max(THINNEST_TAG, round(height - 0.1)));
  return insert;
}

/** The standard insert that fills a pocket best, or 'custom'. */
function suggestPreset(cavity) {
  let best = { id: 'custom', fill: MIN_FILL };
  for (const { id } of PRESETS) {
    if (id === 'custom') continue;
    const insert = fillCavity(cavity, id);
    if (!fitsCavity(insert, cavity)) continue;
    const weight = insert.shape === cavity.shape ? 1 : OTHER_SHAPE;
    const fill = (weight * area(insert) * insert.h) / (area(cavity) * cavity.height);
    if (fill > best.fill) best = { id, fill };
  }
  return best.id;
}

export function cavityPocket({ x, y, floorLayer, pauseLayer, ...shape }, grid) {
  const outline = footprint(shape);
  const [z0, z1] = [grid.top(floorLayer), grid.top(pauseLayer - 1)];
  const voids = [{ distance: outline.distance, lo: z0, hi: z1 }];
  return { x, y, mode: 'closed', footprint: outline, z0, z1, bore: null, voids, pauseLayer };
}
