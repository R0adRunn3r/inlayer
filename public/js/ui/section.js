import { footprint } from '../core/shapes.js';
import { COLOURS } from './labels.js';

const BACKGROUND = '#edf1f0';
const PLASTIC = '#8a9794';
const BED = '#c9b48a';
const INK = '#17211f';

/** Draws the model cut through the centre of an insert, seen from the front. */
export function drawSection(canvas, material, entries, current, pauseLabel) {
  const context = canvas.getContext('2d');
  const { width, height } = canvas;
  const { pocket } = current;
  const scale = Math.min(width / (2 * (pocket.footprint.outerRadius + 6)), height / (pocket.z1 - pocket.z0 + 5));
  const halfWidth = width / 2 / scale;
  const visibleHeight = height / scale;
  const middle = (pocket.z0 + pocket.z1) / 2;
  const lowest = Math.max(middle - visibleHeight / 2, -visibleHeight * 0.12);
  const toX = (x) => (x - pocket.x + halfWidth) * scale;
  const toY = (z) => height - (z - lowest) * scale;
  const fill = (x, columnWidth, from, to) =>
    context.fillRect(toX(x), toY(to), columnWidth * scale + 0.7, (to - from) * scale);

  context.fillStyle = BACKGROUND;
  context.fillRect(0, 0, width, height);
  context.fillStyle = BED;
  context.fillRect(0, toY(0), width, height);

  context.fillStyle = PLASTIC;
  const { x0, y0, step, nx, ny, start, heights } = material;
  const row = Math.round((pocket.y - y0) / step);
  for (let column = 0; column < nx && row >= 0 && row < ny; column++) {
    const x = x0 + column * step;
    if (Math.abs(x - pocket.x) > halfWidth + step) continue;
    const cell = row * nx + column;
    for (let i = start[cell]; i < start[cell + 1]; i += 2) fill(x - step / 2, step, heights[i], heights[i + 1]);
  }

  const columnWidth = 2 / scale;
  const eachColumn = (draw) => {
    for (let x = pocket.x - halfWidth; x < pocket.x + halfWidth; x += columnWidth) draw(x);
  };
  context.fillStyle = BACKGROUND;
  for (const { pocket: other } of entries) {
    const isOpenAbove = other.mode === 'top';
    eachColumn((x) => {
      for (const empty of other.voids) {
        if (empty.distance(x - other.x, pocket.y - other.y) > 0) continue;
        const to = isOpenAbove && empty.hi >= other.z1 ? Math.max(empty.hi, other.surface.max) : empty.hi;
        fill(x, columnWidth, empty.lo, to);
      }
    });
  }
  for (const { insert, pocket: other, level } of entries) {
    const outline = footprint(insert);
    context.fillStyle = COLOURS[level] ?? COLOURS[insert.kind];
    eachColumn((x) => {
      if (outline.distance(x - other.x, pocket.y - other.y) <= 0) fill(x, columnWidth, other.z0, other.z0 + insert.h);
    });
  }

  if (!pocket.pauseLayer) return;
  const y = toY(pocket.z1);
  context.strokeStyle = INK;
  context.lineWidth = 2;
  context.setLineDash([10, 7]);
  context.beginPath();
  context.moveTo(0, y);
  context.lineTo(width, y);
  context.stroke();
  context.setLineDash([]);
  context.font = getComputedStyle(canvas).font;
  context.textAlign = 'right';
  context.lineWidth = 5;
  context.strokeStyle = BACKGROUND;
  context.fillStyle = INK;
  context.strokeText(pauseLabel, width - 10, y - 8);
  context.fillText(pauseLabel, width - 10, y - 8);
}
