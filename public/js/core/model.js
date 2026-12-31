import { strFromU8, strToU8, zipSync } from '../../vendor/fflate.js';
import { FILES, parseTransform } from './archive.js';
import { layOut } from './bed.js';
import { UserError } from './errors.js';
import { buildMaterial } from './material.js';
import { determinant, invert, multiply, transformPoint } from './matrix.js';
import { carveProblem } from './measure.js';
import { parseMeshes } from './mesh.js';
import { pauseLayers } from './pocket.js';
import { pocketShell } from './stl.js';
import { attributes, elements } from './xml.js';

const MILLIMETRES = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const MAX_DEPTH = 12;
const PRUSA_VOLUMES = 'Metadata/Slic3r_PE_model.config';

const scaling = (factor) => [factor, 0, 0, 0, factor, 0, 0, 0, factor, 0, 0, 0];
const cleanPath = (path) => path.replace(/^\//, '');

/** Reads the model files of an archive when they are needed, each once. */
function modelReader(files) {
  const cache = new Map();
  return (path) => {
    if (cache.has(path)) return cache.get(path);
    if (!files[path]) throw new UserError('error.missingFile', { file: path });
    const objects = new Map();
    let object;
    // Meshes can be huge, so this looks only at the tags around them.
    for (const [, tag, text] of strFromU8(files[path]).matchAll(/<(object|component)\s([^>]*?)\/?>/g)) {
      const values = attributes(text);
      if (tag === 'object') objects.set(values.id, (object = { ...values, components: [] }));
      else object?.components.push(values);
    }
    const model = { objects, meshes: parseMeshes(files[path]) };
    cache.set(path, model);
    return model;
  };
}

/** The meshes that make up an object, following its components. */
function collectVolumes(read, path, id, transform, depth = 0) {
  const { objects, meshes } = read(path);
  const object = objects.get(id);
  if (!object || depth > MAX_DEPTH || (object.type ?? 'model') !== 'model') return [];
  if (!object.components.length) {
    const mesh = meshes.get(id);
    return mesh?.index.length ? [{ mesh, transform, subtype: 'normal_part', path, meshId: id }] : [];
  }
  return object.components.flatMap((component) => {
    const placed = multiply(parseTransform(component.transform), transform);
    const file = component['p:path'] ? cleanPath(component['p:path']) : path;
    return collectVolumes(read, file, component.objectid, placed, depth + 1);
  });
}

/**
 * A 3MF without printer settings, as CAD programs export it. It becomes a project like an STL: the pieces are laid
 * out on a bed and the user sets the layer heights. Sizes are turned into millimetres.
 */
export function readModel(files, { layer = 0.2, firstLayer = 0.2 } = {}) {
  const modelXml = strFromU8(files[FILES.model]);
  const unit = attributes(modelXml.match(/<model\s([^>]*)>/)?.[1] ?? '').unit ?? 'millimeter';
  const scale = MILLIMETRES[unit] ?? 1;
  const read = modelReader(files);
  const objects = new Map();
  const instances = [];
  const build = modelXml.match(/<build[\s\S]*<\/build>/)?.[0] ?? '';
  for (const [i, [, text]] of [...build.matchAll(/<item\s([^>]*?)\/?>/g)].entries()) {
    const item = attributes(text);
    const path = item['p:path'] ? cleanPath(item['p:path']) : FILES.model;
    const objectId = `${path}#${item.objectid}`;
    if (!objects.has(objectId)) {
      const volumes = collectVolumes(read, path, item.objectid, scaling(1));
      const name = read(path).objects.get(item.objectid)?.name ?? '';
      const number = objects.size + 1;
      objects.set(objectId, { id: objectId, name, number, settings: {}, volumes, hasComponents: true });
    }
    if (!objects.get(objectId).volumes.length) continue;
    const copy = instances.filter((instance) => instance.objectId === objectId).length;
    const transform = multiply(parseTransform(item.transform), scaling(scale));
    instances.push({ objectId, copy, transform, plate: 1, item: i });
  }
  if (!instances.length) throw new UserError('error.noModel');
  const settings = { layer, firstLayer, raft: 0, sequence: 'by layer', colours: ['#9fb0ad'] };
  const project = {
    kind: 'model',
    files,
    modelXml,
    objects,
    instances,
    plates: [{ id: 1, name: '' }],
    settings,
  };
  const uses = new Map();
  for (const { volumes } of objects.values()) {
    for (const { mesh } of volumes) uses.set(mesh, (uses.get(mesh) ?? 0) + 1);
  }
  for (const object of objects.values()) object.obstacle = findObstacle(project, object, uses);
  layOut(project);
  return project;
}

/** The mesh a pocket goes in: in a model of several bodies, the one that holds all of it. */
function volumeAround(project, instance, material, pocket) {
  const { volumes } = project.objects.get(instance.objectId);
  const problem = carveProblem(material, pocket);
  if (problem) throw new UserError(problem);
  if (volumes.length === 1) return volumes[0];
  const holds = (volume) => {
    const alone = { objects: new Map([[instance.objectId, { volumes: [volume] }]]) };
    return !carveProblem(buildMaterial(alone, instance), pocket);
  };
  const found = volumes.find(holds);
  if (!found) throw new UserError('error.severalBodies');
  return found;
}

/** Adds vertices and faces to the mesh of an object, in the text of its model file. */
function extendMesh(xml, id, { vertices, triangles }) {
  const start = [...xml.matchAll(/<object\s([^>]*)>/g)].find(([, text]) => attributes(text).id === id)?.index;
  const endOfVertices = xml.indexOf('</vertices>', start);
  const endOfTriangles = xml.indexOf('</triangles>', endOfVertices);
  if (start === undefined || endOfVertices < 0 || endOfTriangles < 0) throw new UserError('error.structure');
  const number = (value) => String(Number(value.toPrecision(9)));
  const points = vertices.map(([x, y, z]) => `<vertex x="${number(x)}" y="${number(y)}" z="${number(z)}"/>`);
  const faces = triangles.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
  return (
    xml.slice(0, endOfVertices) +
    points.join('') +
    xml.slice(endOfVertices, endOfTriangles) +
    faces.join('') +
    xml.slice(endOfTriangles)
  );
}

/** PrusaSlicer keeps the range of faces of each volume: the new faces must fall inside it. */
function extendPrusaVolume(xml, id, faces) {
  const object = elements(xml, 'object').find((item) => item.attributes.id === id);
  if (!object) return xml;
  const text = object.text.replace(/(\blastid=")\d+"/, `$1${faces - 1}"`);
  return xml.slice(0, object.index) + text + xml.slice(object.index + object.text.length);
}

/** Whether two copies stand on the same side and have the same size, so that a pocket suits both. */
function standAlike(a, b) {
  const [ax, ay, az, bx, by, bz, , , cz] = multiply(invert(a.transform), b.transform);
  const isZero = (value) => Math.abs(value) < 1e-3;
  return [az, bz, cz - 1, Math.hypot(ax, ay) - 1, Math.hypot(bx, by) - 1].every(isZero);
}

/** Why an object cannot get pockets, as a message key, or null. `uses` counts the objects made of each mesh. */
function findObstacle(project, object, uses) {
  const [first, ...copies] = project.instances.filter(({ objectId }) => objectId === object.id);
  if (copies.some((copy) => !standAlike(first, copy))) return 'error.copies';
  if (object.volumes.some(({ mesh }) => uses.get(mesh) > 1)) return 'limit.sharedMesh';
  const text = project.files[PRUSA_VOLUMES] ? strFromU8(project.files[PRUSA_VOLUMES]) : '';
  const settings = elements(text, 'object').find((item) => item.attributes.id === object.volumes[0]?.meshId);
  if (!settings) return null;
  const volumes = elements(settings.body, 'volume');
  const isSolid = !/value="\w*(Modifier|Negative|Enforcer|Blocker)\w*"/.test(settings.body);
  const isWhole =
    volumes.length === 1 && Number(volumes[0].attributes.lastid) === object.volumes[0].mesh.index.length / 3 - 1;
  return isSolid && isWhole ? null : 'limit.prusaVolumes';
}

/**
 * Cuts pockets into a model by adding their walls to its meshes, facing inwards. Names, colours and all the pieces
 * stay as they are. The pieces keep the position they have on the bed. `groups` is like in embedInserts.
 */
export function carveModel(project, groups) {
  const files = { ...project.files };
  const faces = new Map();
  for (const { instance, material, entries } of groups) {
    const { obstacle } = project.objects.get(instance.objectId);
    if (obstacle) throw new UserError(obstacle);
    for (const { insert, pocket } of entries) {
      if (insert.cavity) continue;
      const volume = volumeAround(project, instance, material, pocket);
      const { mesh, path, meshId, transform } = volume;
      const place = multiply(transform, instance.transform);
      const back = invert(place);
      const known = faces.get(mesh) ?? { vertices: mesh.positions.length / 3, triangles: mesh.index.length / 3 };
      const shell = pocketShell(pocket);
      const isMirrored = determinant(place) < 0;
      const vertices = shell.vertices.map((point) => transformPoint(back, ...point));
      const triangles = shell.triangles.map(([a, b, c]) =>
        (isMirrored ? [a, c, b] : [a, b, c]).map((i) => i + known.vertices),
      );
      files[path] = strToU8(extendMesh(strFromU8(files[path]), meshId, { vertices, triangles }));
      const total = { vertices: known.vertices + vertices.length, triangles: known.triangles + triangles.length };
      faces.set(mesh, total);
      if (files[PRUSA_VOLUMES]) {
        const text = strFromU8(files[PRUSA_VOLUMES]);
        files[PRUSA_VOLUMES] = strToU8(extendPrusaVolume(text, meshId, total.triangles));
      }
    }
  }

  const placed = new Map(project.instances.map(({ item, transform }) => [item, transform]));
  let item = 0;
  const model = strFromU8(files[FILES.model]).replace(/<build[\s\S]*<\/build>/, (build) =>
    build.replace(/<item\s([^>]*?)(\/?)>/g, (tag, text, close) => {
      const matrix = placed.get(item++);
      if (!matrix) return tag;
      const others = text.replace(/\s*\btransform="[^"]*"/, '').trim();
      return `<item ${others} transform="${matrix.map((value) => Number(value.toPrecision(9))).join(' ')}"${close}>`;
    }),
  );
  files[FILES.model] = strToU8(model);
  // Bambu Studio misplaces the pieces of files in other units, so the result is always in millimetres.
  for (const path of Object.keys(files).filter((name) => name.endsWith('.model'))) {
    const text = strFromU8(files[path]);
    const inMillimetres = text.replace(/(<model\s[^>]*\bunit=")\w+"/, '$1millimeter"');
    if (inMillimetres !== text) files[path] = strToU8(inMillimetres);
  }
  const zipped = Object.entries(files).map(([name, data]) => [name, [data, { level: 6 }]]);
  const pauses = [...new Set(groups.flatMap(({ entries }) => pauseLayers(entries)))].sort((a, b) => a - b);
  return { bytes: zipSync(Object.fromEntries(zipped)), pauses };
}
