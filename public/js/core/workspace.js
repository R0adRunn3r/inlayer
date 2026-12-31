import { turnObject } from './bed.js';
import { fillCavity, findCavities } from './cavities.js';
import { buildMaterial } from './material.js';
import { invert, multiply, transformPoint } from './matrix.js';
import { highestFloor, resolvePocket, reviewInsert } from './pocket.js';
import { layerGrid, pauseHeights, plateOrigin, restrictions } from './project.js';

export const POCKET_TYPES = ['closed', 'bottom', 'top'];
const LOWEST_FLOOR = 2;

/** Where something placed on one copy of an object is on another copy. */
export function toCopy(from, to) {
  const matrix = multiply(invert(from.transform), to.transform);
  return ({ x, y, rot = 0 }) => {
    if (from === to) return { x, y, rot };
    const angle = (rot * Math.PI) / 180;
    const [px, py] = transformPoint(matrix, x, y, 0);
    const [qx, qy] = transformPoint(matrix, x + Math.cos(angle), y + Math.sin(angle), 0);
    return { x: px, y: py, rot: Math.round((Math.atan2(qy - py, qx - px) * 18000) / Math.PI) / 100 };
  };
}

const copiesOf = (project, { objectId }) =>
  project.instances.filter((instance) => instance.objectId === objectId && instance.plate !== null);

/** Closed pockets the object already has. `isPaused` tells whether every plate stops in time to fill them. */
function readCavities(project, instance, material, grid) {
  const plates = [...new Set(copiesOf(project, instance).map(({ plate }) => plate))];
  const pauses = plates.map((plate) => pauseHeights(project, plate));
  const cavities = findCavities(material, grid)
    .filter(({ pauseLayer }) => pauseLayer <= grid.lastPause)
    .sort((a, b) => a.pauseLayer - b.pauseLayer);
  return cavities.map((cavity) => {
    const lid = grid.top(cavity.pauseLayer);
    const isInTime = (z) => z < lid + 0.01 && z > lid - grid.layer - 0.01;
    return { ...cavity, isPaused: pauses.every((heights) => heights.some(isInTime)) };
  });
}

function readLimits(project, instance, material) {
  const limits = new Map();
  for (const copy of [instance, ...copiesOf(project, instance)]) {
    for (const limit of restrictions(project, copy)) limits.set(limit.key, limit);
  }
  if (Math.abs(material.bounds[2]) > 0.05) limits.set('floating', { key: 'limit.floating', rules: POCKET_TYPES });
  return [...limits.values()];
}

/**
 * A project being edited. Each object has a scene: where it is solid, its layers, its limits and the pockets it
 * already has, all seen through one of its copies. Inserts belong to the object, so they go in every copy.
 */
export class Workspace {
  /** Inserts of the whole project, as { insert, scene, pocket, level, message, size, bridge }. */
  entries = [];
  #scenes = new Map();

  constructor(project) {
    this.project = project;
    this.plates = project.plates
      .map((plate) => ({ ...plate, copies: project.instances.filter((instance) => instance.plate === plate.id) }))
      .filter(({ copies }) => copies.length);
  }

  /** One copy of each object that has not been looked at yet. */
  unread() {
    const objects = Map.groupBy(
      this.plates.flatMap(({ copies }) => copies),
      ({ objectId }) => objectId,
    );
    return [...objects].filter(([objectId]) => !this.#scenes.has(objectId)).map(([, [copy]]) => copy);
  }

  read(instance) {
    const { project } = this;
    const known = this.#scenes.get(instance.objectId);
    if (known) return known;
    const material = buildMaterial(project, instance);
    const grid = layerGrid(project, instance);
    const limits = readLimits(project, instance, material);
    const allowedModes = POCKET_TYPES.filter((mode) => !limits.some(({ rules }) => rules.includes(mode)));
    const cavities = allowedModes.includes('closed') ? readCavities(project, instance, material, grid) : [];
    const { name, number } = project.objects.get(instance.objectId);
    const copies = Math.max(1, copiesOf(project, instance).length);
    const scene = { name, number, instance, copies, material, grid, limits, allowedModes, cavities };
    this.#scenes.set(instance.objectId, scene);
    return scene;
  }

  /** The scene of an object, seen through the given copy. */
  open(instance) {
    const scene = this.read(instance);
    if (scene.instance !== instance) this.#lookThrough(scene, instance);
    scene.material ??= buildMaterial(this.project, instance);
    this.review(scene);
    return scene;
  }

  #lookThrough(scene, instance) {
    const place = toCopy(scene.instance, instance);
    const moved = new Map(scene.cavities.map((cavity) => [cavity, { ...cavity, ...place(cavity) }]));
    const entries = this.entriesOf(scene);
    for (const { insert } of entries) {
      Object.assign(insert, place(insert));
      if (insert.cavity) insert.cavity = moved.get(insert.cavity);
    }
    Object.assign(scene, { instance, cavities: [...moved.values()], material: null });
    if (!entries.length) return;
    scene.material = buildMaterial(this.project, instance);
    this.review(scene);
  }

  /** Looks at every object of a plate through a copy that stands on it. */
  showPlate(plateId) {
    for (const { scene, copies } of this.objectsOn(plateId)) {
      if (scene && scene.instance.plate !== plateId) this.#lookThrough(scene, copies[0]);
    }
  }

  /** The objects of a plate with their copies on it. `scene` is missing until the object has been read. */
  objectsOn(plateId) {
    const { copies } = this.plates.find(({ id }) => id === plateId) ?? { copies: [] };
    const groups = Map.groupBy(copies, ({ objectId }) => objectId);
    return [...groups].map(([objectId, items]) => ({ objectId, copies: items, scene: this.#scenes.get(objectId) }));
  }

  entriesOf(scene) {
    return this.entries.filter((entry) => entry.scene === scene);
  }

  /** Pockets of the model without a pause and without an insert. */
  waiting(scene) {
    const used = new Set(this.entries.map(({ insert }) => insert.cavity));
    return scene.cavities.filter((cavity) => !cavity.isPaused && !used.has(cavity));
  }

  /** What a plate holds, counting every copy on it. */
  summary(plateId) {
    const total = { inserts: 0, waiting: 0, problems: 0 };
    for (const { scene, copies } of this.objectsOn(plateId)) {
      if (!scene) continue;
      const entries = this.entriesOf(scene);
      total.inserts += entries.length * copies.length;
      total.waiting += this.waiting(scene).length * copies.length;
      total.problems += entries.filter(({ level }) => level === 'bad').length;
    }
    return total;
  }

  add(scene, insert) {
    const entry = { insert, scene };
    this.entries.push(entry);
    return entry;
  }

  /** Puts an insert in the given pockets of the model. */
  fill(scene, cavities) {
    const added = cavities.map((cavity) => this.add(scene, fillCavity(cavity)));
    scene.material ??= buildMaterial(this.project, scene.instance);
    this.review(scene);
    return added;
  }

  remove(entry) {
    this.entries.splice(this.entries.indexOf(entry), 1);
  }

  /** Works out the pockets of an object again and checks that they fit. */
  review(scene) {
    const { grid, material } = scene;
    const entries = this.entriesOf(scene);
    for (const entry of entries) {
      const { insert } = entry;
      if (!insert.cavity) {
        const highest = highestFloor(insert, grid, material);
        insert.floorLayer = Math.min(highest, Math.max(LOWEST_FLOOR, insert.floorLayer ?? LOWEST_FLOOR));
      }
      entry.pocket = resolvePocket(insert, grid, material);
    }
    for (const entry of entries) Object.assign(entry, reviewInsert(entry, entries, material, grid));
  }

  /** Turns an object of a model. Its pockets would end up askew, so its inserts are removed. */
  turn({ instance }, axis) {
    this.entries = this.entries.filter(({ scene }) => scene.instance.objectId !== instance.objectId);
    this.#scenes.delete(instance.objectId);
    turnObject(this.project, instance, axis);
    return this.open(instance);
  }

  /** Changes a layer height of the project. Inserts stay at the same height, as close as the new layers allow. */
  setLayers(id, value) {
    this.project.settings[id] = value;
    for (const scene of this.#scenes.values()) this.#followLayers(scene);
  }

  #followLayers(scene) {
    const { project } = this;
    const before = scene.grid;
    scene.grid = layerGrid(project, scene.instance);
    scene.material ??= buildMaterial(project, scene.instance);
    scene.cavities = readCavities(project, scene.instance, scene.material, scene.grid);
    const reach = before.layer + scene.grid.layer;
    for (const entry of this.entriesOf(scene)) {
      const { insert } = entry;
      const height = before.top(insert.floorLayer);
      if (!insert.cavity) {
        insert.floorLayer = scene.grid.index(height);
        continue;
      }
      const same = scene.cavities.find(
        ({ x, y, floorLayer }) =>
          Math.hypot(x - insert.x, y - insert.y) < 0.5 && Math.abs(scene.grid.top(floorLayer) - height) <= reach,
      );
      if (same) Object.assign(insert, fillCavity(same, insert.preset));
      else this.remove(entry);
    }
    this.review(scene);
  }

  /** What the G-code of a plate must show: the room for every insert, in every copy, and the pauses. */
  checkTargets(plateId, nameOf) {
    const [originX, originY] = plateOrigin(this.project, plateId);
    const targetOf = (scene, copy, { insert, pocket }) => {
      const { z0, z1, pauseLayer } = pocket;
      const { x, y, rot } = toCopy(scene.instance, copy)({ ...pocket, rot: insert.rot });
      const pauseZ = pauseLayer && scene.grid.top(pauseLayer);
      const target = { ...insert, name: nameOf(insert), x: x - originX, y: y - originY, rot, z0, z1, pauseZ };
      // The floor and the walls of a pocket of the model may have any shape: only the room for the insert counts.
      return insert.cavity ? { ...target, cavity: true, sideGap: -0.3, z0: (z0 + z1) / 2 } : target;
    };
    return this.objectsOn(plateId)
      .filter(({ scene }) => scene)
      .flatMap(({ scene, copies }) =>
        copies.flatMap((copy) => this.entriesOf(scene).map((entry) => targetOf(scene, copy, entry))),
      );
  }

  /** Inserts by object, as embedInserts takes them. */
  groups() {
    return [...Map.groupBy(this.entries, ({ scene }) => scene)].map(([{ instance, material }, entries]) => ({
      instance,
      material,
      entries,
    }));
  }
}
