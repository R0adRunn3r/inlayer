import { boundsOf, placedVolumes } from './material.js';
import { invert, multiply } from './matrix.js';

const BED = 180;
const SPACING = 6;

const rotationOf = ({ transform }) => transform.slice(0, 9);

function dropOnBed(project, instance) {
  const rotation = rotationOf(instance);
  instance.transform = [...rotation, 0, 0, 0];
  const bounds = boundsOf(placedVolumes(project, instance, 'normal_part'));
  const [x, y] = instance.spot;
  instance.transform = [...rotation, x - (bounds[0] + bounds[3]) / 2, y - (bounds[1] + bounds[4]) / 2, -bounds[2]];
}

/**
 * Lays the pieces of a model without a plate next to each other, the largest first. Every piece gets a square as
 * large as its longest side, so it can be turned later without touching the others.
 */
export function layOut(project) {
  const sizes = project.instances.map((instance) => {
    const bounds = boundsOf(placedVolumes(project, instance, 'normal_part'));
    return Math.max(...[0, 1, 2].map((axis) => bounds[axis + 3] - bounds[axis])) + SPACING;
  });
  const area = sizes.reduce((sum, size) => sum + size * size, 0);
  const rowWidth = Math.max(Math.sqrt(area) * 1.1, ...sizes);
  let [x, y, depth, width] = [0, 0, 0, 0];
  const corners = [];
  // Whole millimetres, so that pieces of the same size stay in the order of the file.
  const largestFirst = [...sizes.keys()].sort((a, b) => Math.round(sizes[b]) - Math.round(sizes[a]));
  for (const i of largestFirst) {
    const size = sizes[i];
    if (x + size > rowWidth + 1e-6) [x, y, depth] = [0, y + depth, 0];
    corners[i] = [x, y];
    x += size;
    depth = Math.max(depth, size);
    width = Math.max(width, x);
  }
  const used = [width, y + depth];
  const bed = used.map((length) => Math.max(BED, Math.ceil(length)));
  project.settings.bed = bed;
  project.instances.forEach((instance, i) => {
    instance.spot = [0, 1].map((axis) => corners[i][axis] + sizes[i] / 2 + (bed[axis] - used[axis]) / 2);
    dropOnBed(project, instance);
  });
}

/** Turns an object a quarter around an axis. Its copies keep their angle to it, so they stand on the same side. */
export function turnObject(project, instance, axis) {
  const copies = project.instances.filter(({ objectId }) => objectId === instance.objectId);
  const back = invert(instance.transform);
  const angles = copies.map(({ transform }) => multiply(back, transform));
  const turn = axis === 'x' ? (x, y, z) => [x, -z, y] : (x, y, z) => [z, y, -x];
  const rotation = rotationOf(instance);
  const turned = [...[0, 3, 6].flatMap((row) => turn(...rotation.slice(row, row + 3))), 0, 0, 0];
  copies.forEach((copy, i) => {
    copy.transform = multiply(turned, angles[i]);
    dropOnBed(project, copy);
  });
}
