import { readFileSync } from 'node:fs';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from '../public/vendor/fflate.js';
import { fillCavity, findCavities } from '../public/js/core/cavities.js';
import { embedInserts } from '../public/js/core/embed.js';
import { buildMaterial } from '../public/js/core/material.js';
import { findSpot } from '../public/js/core/placement.js';
import { pocketNeeds, resolvePocket, reviewInsert } from '../public/js/core/pocket.js';
import { layerGrid, plateOrigin, readProject } from '../public/js/core/project.js';
import { footprint, prism } from '../public/js/core/shapes.js';
import { carveStl, readStl, turnModel } from '../public/js/core/stl.js';
import { Workspace } from '../public/js/core/workspace.js';
import { findBambu } from '../server/bambu.js';

const read = (file) => new Uint8Array(readFileSync(new URL(file, import.meta.url)));

export const fixture = (name) => read(`./fixtures/${name}.3mf`);
export const example = (id) => read(`../public/examples/${id}.3mf`);
export const examples = JSON.parse(new TextDecoder().decode(read('../public/examples/index.json')));

export const TAG = {
  name: 'tag',
  kind: 'nfc',
  shape: 'circle',
  w: 25,
  h: 1,
  rot: 0,
  sideGap: 0.25,
  topGap: 0.2,
  boreDirection: 'none',
  mode: 'closed',
};
export const MAGNET = { name: 'magnet', kind: 'magnet', w: 6, h: 2, sideGap: 0.1, mode: 'bottom' };
export const NUT = {
  name: 'nut',
  kind: 'nut',
  shape: 'hex',
  w: 5.5,
  h: 2.4,
  sideGap: 0.1,
  bore: 3.4,
  boreDirection: 'down',
};

export function fileText(archive, name) {
  const data = unzipSync(archive)[name];
  return data ? strFromU8(data) : null;
}

/** Edits a project the way a user would in Bambu Studio. */
export function edit(archive, { settings, model, objects, add = {} }) {
  const files = unzipSync(archive);
  const change = (name, update) => {
    const before = strFromU8(files[name]);
    const after = update(before);
    if (before === after) throw new Error(`Nothing changed in ${name}`);
    files[name] = strToU8(after);
  };
  if (settings) {
    change('Metadata/project_settings.config', (text) => JSON.stringify({ ...JSON.parse(text), ...settings }));
  }
  if (model) change('3D/3dmodel.model', model);
  if (objects) change('Metadata/model_settings.config', objects);
  for (const [name, text] of Object.entries(add)) files[name] = strToU8(text);
  return zipSync(files);
}

/** A project with the same model on two plates. */
export function onTwoPlates(archive) {
  const moveToSecondPlate = (item) =>
    item
      .replace(/transform="([^"]*)"/, (_, text) => {
        const values = text.split(' ');
        values[9] = String(Number(values[9]) + 216);
        return `transform="${values.join(' ')}"`;
      })
      .replace(/p:UUID="[^"]*"/, 'p:UUID="00000009-b1ec-4553-aec9-835e5b724bb4"');
  const secondPlate = (plate) =>
    plate
      .replace('plater_id" value="1"', 'plater_id" value="2"')
      .replace('instance_id" value="0"', 'instance_id" value="1"')
      .replace(/identify_id" value="\d+"/, 'identify_id" value="77"')
      .replaceAll('plate_1', 'plate_2');
  return edit(archive, {
    model: (xml) => xml.replace(/<item [^>]*\/>/, (item) => item + moveToSecondPlate(item)),
    objects: (xml) => xml.replace(/<plate>[\s\S]*?<\/plate>/, (plate) => plate + secondPlate(plate)),
  });
}

/** Places inserts in a project. Those without a position look for one, starting from the side in `from`. */
export function place(project, inserts, { instance: index = 0 } = {}) {
  const instance = project.instances[index];
  const grid = layerGrid(project, instance);
  const material = buildMaterial(project, instance);
  const entries = [];
  for (const options of [inserts].flat()) {
    const insert = { ...TAG, ...options };
    if (insert.x === undefined) {
      const others = entries.map(({ pocket }) => pocket);
      const spot = findSpot(material, grid, pocketNeeds(insert, grid), { from: insert.from, others });
      if (!spot) return { grid, material, entries: null };
      Object.assign(insert, spot);
    }
    entries.push({ insert, name: insert.name, pocket: resolvePocket(insert, grid, material) });
  }
  for (const entry of entries) Object.assign(entry, reviewInsert(entry, entries, material, grid));
  return { grid, material, entries };
}

/** What the G-code check should look at: every pocket and every screw hole. */
function checkTargets(entries, grid, [originX, originY]) {
  return entries.flatMap(({ insert, pocket }) => {
    const position = { x: pocket.x - originX, y: pocket.y - originY };
    const { z0, z1, bore, pauseLayer, surface } = pocket;
    const target = { ...insert, ...position, z0, z1, pauseZ: pauseLayer && grid.top(pauseLayer) };
    if (insert.cavity) return [{ ...target, cavity: true, sideGap: -0.3, z0: (z0 + z1) / 2 }];
    if (!bore) return [target];
    const hole = { name: `${insert.name} hole`, shape: 'circle', w: bore.radius * 2, sideGap: 0, mode: 'top' };
    return [target, { ...hole, ...position, z0: bore.lo, z1: Math.min(bore.hi, surface.min) }];
  });
}

export function embed(archive, inserts, options = {}) {
  const project = readProject(archive);
  const placed = place(project, inserts, options);
  if (!placed.entries) return placed;
  const instance = project.instances[options.instance ?? 0];
  const plate = project.plates.findIndex(({ id }) => id === instance.plate) + 1;
  const targets = checkTargets(placed.entries, placed.grid, plateOrigin(project, instance.plate));
  return { ...placed, ...embedInserts(project, [{ instance, entries: placed.entries }]), check: { plate, targets } };
}

/** A project opened as in the app, with every object read. */
export function openWorkspace(archive) {
  const workspace = new Workspace(readProject(archive));
  for (const instance of workspace.unread()) workspace.read(instance);
  return workspace;
}

/** Adds an insert where it fits, seen through the given copy. */
export function addTo(workspace, instance, insert) {
  const scene = workspace.open(instance);
  const spot = findSpot(scene.material, scene.grid, pocketNeeds(insert, scene.grid));
  const entry = workspace.add(scene, { ...insert, ...spot });
  workspace.review(scene);
  return entry;
}

export function saveWorkspace(workspace) {
  const named = ({ insert, ...entry }, i) => ({ ...entry, insert, name: `${insert.preset} ${i}` });
  return embedInserts(
    workspace.project,
    workspace.groups().map(({ instance, entries }) => ({ instance, entries: entries.map(named) })),
  );
}

const NO_PAUSES = '<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n</custom_gcodes_per_layer>\n';

/** A project with its pockets but without its pauses, as if someone forgot them. */
export const withoutPauses = (archive) => edit(archive, { add: { 'Metadata/custom_gcode_per_layer.xml': NO_PAUSES } });

export function cavitiesOf(project) {
  const [instance] = project.instances;
  return findCavities(buildMaterial(project, instance), layerGrid(project, instance));
}

export const addPauses = (archive) =>
  embed(
    archive,
    cavitiesOf(readProject(archive)).map((cavity) => ({ ...fillCavity(cavity), name: 'pocket' })),
  );

export function carve(bytes, inserts, { layer = 0.2, turns = [] } = {}) {
  const project = readStl(bytes, 'part.stl', { layer });
  for (const axis of turns) turnModel(project, axis);
  const placed = place(project, inserts);
  if (!placed.entries) return placed;
  const targets = checkTargets(placed.entries, placed.grid, [0, 0]);
  return { ...placed, ...carveStl(project, placed.material, placed.entries), targets };
}

export function box(x0, y0, z0, x1, y1, z1) {
  const corners = [z0, z1].flatMap((z) => [
    [x0, y0, z],
    [x1, y0, z],
    [x1, y1, z],
    [x0, y1, z],
  ]);
  const faces = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ];
  return faces.map((face) => face.map((corner) => corners[corner]));
}

/** Faces of an upright shape, or of a hollow with that shape. */
export function upright(shape, z0, z1, { x = 0, y = 0, isHollow = false, bore } = {}) {
  const { vertices, triangles } = prism(footprint(shape).points, z0, z1, bore);
  const placed = vertices.map(([vx, vy, vz]) => [vx + x, vy + y, vz]);
  return triangles.map(([a, b, c]) => (isHollow ? [a, c, b] : [a, b, c]).map((i) => placed[i]));
}

export function binaryStl(faces) {
  const bytes = new Uint8Array(84 + faces.length * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, faces.length, true);
  faces.forEach((face, i) => face.flat().forEach((v, k) => view.setFloat32(96 + i * 50 + k * 4, v, true)));
  return bytes;
}

export function asciiStl(faces) {
  const loops = faces.map((face) => face.map((corner) => `vertex ${corner.join(' ')}`).join('\n'));
  const facets = loops.map((loop) => `facet normal 0 0 0\nouter loop\n${loop}\nendloop\nendfacet`);
  return new TextEncoder().encode(`solid part\n${facets.join('\n')}\nendsolid part\n`);
}

/** A1 mini profiles from the installed Bambu Studio, with inherited values filled in. */
export function a1MiniProfiles() {
  const root = path.join(path.dirname(findBambu()), 'resources', 'profiles', 'BBL');
  const load = (kind, name) => {
    const profile = JSON.parse(readFileSync(path.join(root, kind, `${name}.json`), 'utf8'));
    const { inherits, include = [], ...own } = profile;
    const templates = include.map((template) => load(kind, template));
    for (const template of templates) delete template.name;
    return Object.assign({}, inherits && load(kind, inherits), ...templates, own, { from: 'system' });
  };
  return {
    'machine.json': load('machine', 'Bambu Lab A1 mini 0.4 nozzle'),
    'process.json': load('process', '0.20mm Standard @BBL A1M'),
    'filament.json': load('filament', 'Bambu PLA Basic @BBL A1M'),
  };
}
