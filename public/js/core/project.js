import { strFromU8 } from '../../vendor/fflate.js';
import { FILES, hasSettings, parseTransform, unpack } from './archive.js';
import { UserError } from './errors.js';
import { parseMeshes } from './mesh.js';
import { readModel } from './model.js';
import { attributes, elements, metadata } from './xml.js';

/** Type of a pause in the layer G-code file. */
export const PAUSE = '1';
const HEIGHT_RANGES = 'Metadata/layer_config_ranges.xml';
const HEIGHT_PROFILES = 'Metadata/layer_heights_profile.txt';
const HEIGHT_TOLERANCE = 0.001;
/** The lowest layer where a pause can come: two layers of floor, one of pocket and the lid. */
const LOWEST_PAUSE = 4;

const first = (value) => (Array.isArray(value) ? value[0] : value);

function readObjects(files, modelXml, objectsXml) {
  const meshFiles = new Map();
  const findMesh = (path, id) => {
    const file = path.replace(/^\//, '');
    if (!files[file]) throw new UserError('error.missingFile', { file });
    if (!meshFiles.has(file)) meshFiles.set(file, parseMeshes(files[file]));
    return meshFiles.get(file).get(id);
  };

  const config = new Map(elements(objectsXml, 'object').map((object) => [object.attributes.id, object]));
  const objects = new Map();
  for (const {
    attributes: { id },
    body,
  } of elements(modelXml, 'object')) {
    const settings = config.get(id)?.body ?? '';
    const subtypes = new Map(elements(settings, 'part').map((p) => [p.attributes.id, p.attributes.subtype]));
    const components = [...body.matchAll(/<component\s([^>]*?)\/?>/g)].map(([, text]) => attributes(text));
    const volumes = [];
    for (const component of components) {
      const mesh = findMesh(component['p:path'] ?? FILES.model, component.objectid);
      if (!mesh?.index.length) continue;
      volumes.push({
        mesh,
        transform: parseTransform(component.transform),
        subtype: subtypes.get(component.objectid) ?? 'normal_part',
      });
    }
    const objectSettings = metadata(settings.split('<part')[0]);
    objects.set(id, {
      id,
      name: objectSettings.name || `Object ${id}`,
      settings: objectSettings,
      volumes,
      hasComponents: components.length > 0,
    });
  }
  return objects;
}

function readInstances(modelXml, objects) {
  const copies = new Map();
  const build = modelXml.match(/<build[\s\S]*<\/build>/)?.[0] ?? '';
  return [...build.matchAll(/<item\s([^>]*?)\/?>/g)]
    .map(([, text]) => {
      const { objectid: objectId, transform } = attributes(text);
      const copy = copies.get(objectId) ?? 0;
      copies.set(objectId, copy + 1);
      return { objectId, copy, transform: parseTransform(transform), plate: null };
    })
    .filter(({ objectId }) => objects.get(objectId)?.volumes.some((v) => v.subtype === 'normal_part'));
}

function readPlates(objectsXml, instances) {
  const plates = elements(objectsXml, 'plate').map(({ body }, i) => {
    const settings = metadata(body.split('<model_instance')[0]);
    const id = Number(settings.plater_id ?? i + 1);
    for (const { body: entry } of elements(body, 'model_instance')) {
      const { object_id: objectId, instance_id: copy = 0 } = metadata(entry);
      const instance = instances.find((item) => item.objectId === objectId && item.copy === Number(copy));
      if (instance) instance.plate = id;
    }
    return { id, name: settings.plater_name ?? '', sequence: settings.print_sequence };
  });
  if (!plates.length) plates.push({ id: 1, name: '' });
  if (plates.length === 1) for (const instance of instances) instance.plate ??= plates[0].id;
  return plates;
}

function readSettings(files) {
  const raw = JSON.parse(strFromU8(files[FILES.settings]));
  // Creality Print writes the corners as one text.
  const corners = [raw.printable_area ?? '180x180']
    .flat()
    .flatMap((area) => area.split(','))
    .map((corner) => corner.split('x').map(Number));
  return {
    layer: Number(first(raw.layer_height)),
    firstLayer: Number(first(raw.initial_layer_print_height)),
    raft: Number(first(raw.raft_layers) ?? 0),
    sequence: first(raw.print_sequence) ?? 'by layer',
    pauseGcode: first(raw.machine_pause_gcode) || 'M400 U1',
    colours: raw.filament_colour ?? ['#cccccc'],
    bed: [0, 1].map((axis) => Math.max(...corners.map((corner) => corner[axis]))),
  };
}

/**
 * Layer heights set for parts of an object, by object id: ranges as { from, to, height } and a profile as [z, height]
 * points. Bambu Studio numbers the objects from 1 in the order they are printed, not in the order of the file.
 */
function readLayerHeights(files, modelXml) {
  const build = modelXml.match(/<build[\s\S]*<\/build>/)?.[0] ?? '';
  const ids = [...new Set([...build.matchAll(/<item\s([^>]*?)\/?>/g)].map(([, text]) => attributes(text).objectid))];
  const heights = new Map(ids.map((id) => [id, { ranges: [], profile: [] }]));
  const text = (name) => (files[name] ? strFromU8(files[name]) : '');
  // A number that matches no object could belong to any of them.
  const targets = (number) => {
    const id = ids[Number(number) - 1];
    return id ? [heights.get(id)] : [...heights.values()];
  };
  for (const { attributes: object, body } of elements(text(HEIGHT_RANGES), 'object')) {
    for (const { attributes: range, body: options } of elements(body, 'range')) {
      const option = elements(options, 'option').find(({ attributes: { opt_key: key } }) => key === 'layer_height');
      if (!option) continue;
      const found = { from: Number(range.min_z), to: Number(range.max_z), height: Number(option.body) };
      for (const { ranges } of targets(object.id)) ranges.push(found);
    }
  }
  for (const [, number, list] of text(HEIGHT_PROFILES).matchAll(/object_id=(\d+)\|(\S+)/g)) {
    const values = list.split(';').filter(Boolean).map(Number);
    const points = values.flatMap((z, i) => (i % 2 ? [] : [[z, values[i + 1]]]));
    for (const { profile } of targets(number)) profile.push(...points);
  }
  return heights;
}

/** Opens a 3MF: a project with its settings, or just a model. */
export function readProject(bytes) {
  const files = unpack(bytes);
  if (!hasSettings(files)) return readModel(files);
  const modelXml = strFromU8(files[FILES.model]);
  const objectsXml = strFromU8(files[FILES.objects]);
  const objects = readObjects(files, modelXml, objectsXml);
  const instances = readInstances(modelXml, objects);
  if (!instances.length) throw new UserError('error.nothingToEdit');
  const plates = readPlates(objectsXml, instances);
  const settings = readSettings(files);
  const layerHeights = readLayerHeights(files, modelXml);
  return { kind: '3mf', files, modelXml, objectsXml, objects, instances, plates, settings, layerHeights };
}

const layerHeight = ({ objects, settings }, { objectId }) =>
  Number(objects.get(objectId).settings.layer_height ?? settings.layer);

/** Where the layers of an object first differ from its layer height, as { from, height }, or null. */
function ownLayerChange(project, instance) {
  const { ranges = [], profile = [] } = project.layerHeights?.get(instance.objectId) ?? {};
  const { firstLayer } = project.settings;
  const layer = layerHeight(project, instance);
  const isSame = (a, b) => Math.abs(a - b) < HEIGHT_TOLERANCE;
  const changes = ranges.filter(({ height }) => !isSame(height, layer));
  // Between two points of a profile the height changes little by little, so a change starts at the point before.
  let start = 0;
  let height = layer;
  for (const [z, next] of profile) {
    if (!(z >= start)) changes.push({ from: 0, height: NaN });
    const isFirstLayer = z < firstLayer + HEIGHT_TOLERANCE && isSame(next, firstLayer);
    if (!isSame(next, layer) && !isFirstLayer) changes.push({ from: start, height: next });
    else if (!isSame(height, layer) && z > start + HEIGHT_TOLERANCE && z > firstLayer + HEIGHT_TOLERANCE) {
      changes.push({ from: start, height });
    }
    [start, height] = [z, next];
  }
  // What cannot be read counts as a change from the plate up.
  const readable = changes.map((change) => (change.from >= 0 && change.height > 0 ? change : { from: 0, height: NaN }));
  return readable.sort((a, b) => a.from - b.from)[0] ?? null;
}

/**
 * The lowest layer change on the plates where an object is printed, as { from, height, layer, name }, or null.
 * The other objects of a plate count too: a pause stops all of them.
 */
function layerChange(project, { objectId, plate }) {
  const plates = new Set([plate]);
  for (const copy of project.instances) if (copy.objectId === objectId) plates.add(copy.plate);
  return project.instances
    .filter((item) => plates.has(item.plate))
    .map((item) => {
      const change = ownLayerChange(project, item);
      return change && { ...change, layer: layerHeight(project, item), name: project.objects.get(item.objectId).name };
    })
    .filter(Boolean)
    .reduce((a, b) => (a && a.from <= b.from ? a : b), null);
}

/**
 * Layer heights of an object. `top(n)` is the upper face of layer n, counted from 1. Pauses are reliable up to layer
 * `lastPause`: above it the layers may change height.
 */
export function layerGrid(project, instance) {
  const { firstLayer } = project.settings;
  const layer = layerHeight(project, instance);
  const change = layerChange(project, instance);
  return {
    layer,
    firstLayer,
    lastPause: change ? Math.floor((change.from - firstLayer) / layer + 1 + 1e-6) : Infinity,
    top: (n) => Number((firstLayer + (n - 1) * layer).toFixed(5)),
    index: (z) => Math.round((z - firstLayer) / layer) + 1,
  };
}

/** What limits the pockets of an object. `rules` lists the types that are ruled out, `change` tells about layers. */
export function restrictions(project, instance) {
  const { settings } = project;
  const object = project.objects.get(instance.objectId);
  const plateSequence = project.plates.find((plate) => plate.id === instance.plate)?.sequence;
  const sequence = !plateSequence || plateSequence === 'default' ? settings.sequence : plateSequence;
  const all = ['closed', 'bottom', 'top'];
  const found = [];
  if (instance.plate === null) found.push({ key: 'limit.offPlate', rules: all });
  if (!object.hasComponents) found.push({ key: 'limit.oldFormat', rules: all });
  if (object.obstacle) found.push({ key: object.obstacle, rules: all });
  if (sequence === 'by object') found.push({ key: 'limit.byObject', rules: ['closed'] });
  const change = layerChange(project, instance);
  if (change) {
    const isLow = layerGrid(project, instance).lastPause < LOWEST_PAUSE;
    const key = Number.isNaN(change.height)
      ? 'limit.unknownLayers'
      : isLow
        ? 'limit.variableLayers'
        : 'limit.layerChange';
    found.push({ key, rules: isLow ? ['closed'] : [], change });
  }
  if (Number(object.settings.raft_layers ?? settings.raft) > 0)
    found.push({ key: 'limit.raft', rules: ['closed', 'bottom'] });
  return found;
}

/** Heights at which a plate already pauses, as the top of the layer that comes next. */
export function pauseHeights({ files, settings }, plateId) {
  const xml = files?.[FILES.layerGcode] ? strFromU8(files[FILES.layerGcode]) : '';
  const plate = elements(xml, 'plate').find(({ body }) => body.includes(`<plate_info id="${plateId}"`));
  return [...(plate?.body.matchAll(/<layer\s([^>]*?)\/>/g) ?? [])]
    .map(([, text]) => attributes(text))
    .filter(({ type, gcode = '' }) => type === PAUSE || gcode.includes(settings.pauseGcode))
    .map(({ top_z: top }) => Number(top));
}

/** Bambu Studio lays plates out in a grid, with a gap of a fifth of the bed. */
export function plateOrigin(project, plateId) {
  const index = Math.max(
    0,
    project.plates.findIndex((plate) => plate.id === plateId),
  );
  const columns = Math.ceil(Math.sqrt(project.plates.length));
  const [width, depth] = project.settings.bed;
  return [(index % columns) * width * 1.2, -Math.floor(index / columns) * depth * 1.2];
}
