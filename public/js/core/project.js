import { strFromU8, unzipSync } from '../../vendor/fflate.js';
import { UserError } from './errors.js';
import { determinant, IDENTITY } from './matrix.js';
import { parseMeshes } from './mesh.js';
import { attributes, elements, metadata } from './xml.js';

export const FILES = {
  model: '3D/3dmodel.model',
  relations: '3D/_rels/3dmodel.model.rels',
  objects: 'Metadata/model_settings.config',
  settings: 'Metadata/project_settings.config',
  layerGcode: 'Metadata/custom_gcode_per_layer.xml',
};
/** Type of a pause in the layer G-code file. */
export const PAUSE = '1';
const VARIABLE_LAYERS = ['Metadata/layer_heights_profile.txt', 'Metadata/layer_config_ranges.xml'];

const first = (value) => (Array.isArray(value) ? value[0] : value);

function parseTransform(text) {
  if (!text) return IDENTITY;
  const matrix = text.trim().split(/\s+/).map(Number);
  if (Math.abs(determinant(matrix)) < 1e-12) throw new UserError('error.scale');
  return matrix;
}

function unpack(bytes) {
  let entries;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new UserError('error.zip');
  }
  const files = {};
  for (const [name, data] of Object.entries(entries)) {
    const known = Object.values(FILES).find((file) => file.toLowerCase() === name.toLowerCase());
    files[known ?? name] = data;
  }
  if (!files[FILES.model]) throw new UserError('error.noModel');
  if (!files[FILES.objects] || !files[FILES.settings]) throw new UserError('error.notProject');
  return files;
}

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
      name: objectSettings.name ?? `Object ${id}`,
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
  const corners = (raw.printable_area ?? ['180x180']).map((corner) => corner.split('x').map(Number));
  return {
    layer: Number(first(raw.layer_height)),
    firstLayer: Number(first(raw.initial_layer_print_height)),
    raft: Number(first(raw.raft_layers) ?? 0),
    sequence: first(raw.print_sequence) ?? 'by layer',
    pauseGcode: first(raw.machine_pause_gcode) || 'M400 U1',
    colours: raw.filament_colour ?? ['#cccccc'],
    bed: [0, 1].map((axis) => Math.max(...corners.map((corner) => corner[axis]))),
    variableLayers: VARIABLE_LAYERS.some(
      (name) => files[name] && /\d/.test(strFromU8(files[name]).replace(/<\?xml.*?\?>/, '')),
    ),
  };
}

export function readProject(bytes) {
  const files = unpack(bytes);
  const modelXml = strFromU8(files[FILES.model]);
  const objectsXml = strFromU8(files[FILES.objects]);
  const objects = readObjects(files, modelXml, objectsXml);
  const instances = readInstances(modelXml, objects);
  if (!instances.length) throw new UserError('error.nothingToEdit');
  const plates = readPlates(objectsXml, instances);
  return { kind: '3mf', files, modelXml, objectsXml, objects, instances, plates, settings: readSettings(files) };
}

/** Layer heights of an object. `top(n)` is the upper face of layer n, counted from 1. */
export function layerGrid(project, instance) {
  const { firstLayer } = project.settings;
  const layer = Number(project.objects.get(instance.objectId).settings.layer_height ?? project.settings.layer);
  return {
    layer,
    firstLayer,
    top: (n) => Number((firstLayer + (n - 1) * layer).toFixed(5)),
    index: (z) => Math.round((z - firstLayer) / layer) + 1,
  };
}

/** Why some pocket types cannot be used on an object. `rules` lists what is ruled out. */
export function restrictions(project, instance) {
  const { settings } = project;
  const object = project.objects.get(instance.objectId);
  const plateSequence = project.plates.find((plate) => plate.id === instance.plate)?.sequence;
  const sequence = !plateSequence || plateSequence === 'default' ? settings.sequence : plateSequence;
  const all = ['closed', 'bottom', 'top'];
  const found = [];
  if (instance.plate === null) found.push({ key: 'limit.offPlate', rules: all });
  if (!object.hasComponents) found.push({ key: 'limit.oldFormat', rules: all });
  if (sequence === 'by object') found.push({ key: 'limit.byObject', rules: ['closed'] });
  if (settings.variableLayers) found.push({ key: 'limit.variableLayers', rules: ['closed'] });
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
