import { strFromU8, strToU8, zipSync } from '../../vendor/fflate.js';
import { FILES } from './archive.js';
import { UserError } from './errors.js';
import { invert, multiply, translation } from './matrix.js';
import { pauseLayers } from './pocket.js';
import { layerGrid, PAUSE, restrictions } from './project.js';
import { footprint, prism } from './shapes.js';
import { attributes, elements, escape } from './xml.js';

const SLICED_FILES = /^Metadata\/(plate_\d+\.gcode(\.md5)?|_rels\/model_settings\.config\.rels|slice_info\.config)$/i;
const MODEL_RELATION = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const EMPTY_RELATIONS =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n</Relationships>';

const number = (value) => String(Number(value.toPrecision(9)));
const numbers = (values) => values.map(number).join(' ');
const uuid = () => crypto.randomUUID();

/** The 16-number column-vector form used by model_settings.config. */
const toMatrix16 = (m) => [m[0], m[3], m[6], m[9], m[1], m[4], m[7], m[10], m[2], m[5], m[8], m[11], 0, 0, 0, 1];

function meshXml({ vertices, triangles }) {
  const points = vertices.map(([x, y, z]) => `<vertex x="${number(x)}" y="${number(y)}" z="${number(z)}"/>`);
  const faces = triangles.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
  return `<mesh><vertices>${points.join('')}</vertices><triangles>${faces.join('')}</triangles></mesh>`;
}

const modelXml = (parts) => `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <resources>
${parts.map(({ id, mesh }) => `  <object id="${id}" p:UUID="${uuid()}" type="model">${meshXml(mesh)}</object>`).join('\n')}
 </resources>
 <build/>
</model>
`;

const partXml = ({ id, subtype, name, transform, mesh }) => `    <part id="${id}" subtype="${subtype}">
      <metadata key="name" value="${escape(name)}"/>
      <metadata key="matrix" value="${numbers(toMatrix16(transform))}"/>
      <mesh_stat face_count="${mesh.triangles.length}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>
    </part>
`;

function appendToObject(xml, objectId, closing, addition) {
  const pattern = new RegExp(`(<object\\s[^>]*?\\bid="${objectId}"[^>]*>[\\s\\S]*?)([ \\t]*${closing})`);
  if (!pattern.test(xml)) throw new UserError('error.structure');
  return xml.replace(pattern, (_, before, end) => before + addition + end);
}

function addPause(xml, { plate, layer, z, gcode, colours }) {
  const pause = `<layer top_z="${number(z)}" type="${PAUSE}" extruder="1" color="" extra="" gcode="${escape(gcode)}"/>`;
  const mode = colours > 1 ? 'MultiAsSingle' : 'SingleExtruder';
  const newPlate = `<plate>\n<plate_info id="${plate}"/>\n${pause}\n<mode value="${mode}"/>\n</plate>\n`;
  const end = '</custom_gcodes_per_layer>';
  if (!xml?.includes(end))
    return `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n${newPlate}${end}\n`;

  const existing = elements(xml, 'plate').find(({ body }) => body.includes(`<plate_info id="${plate}"`));
  if (!existing) return xml.replace(end, () => newPlate + end);

  const events = [...existing.body.matchAll(/<layer\s([^>]*?)\/>/g)].map(([text, content]) => {
    const { top_z: top, type } = attributes(content);
    return { text, top: Number(top), type };
  });
  const sameLayer = events.find(({ top }) => Math.abs(top - z) < 0.005);
  if (sameLayer?.type === PAUSE) return xml;
  if (sameLayer) throw new UserError('error.layerTaken', { layer });

  const next = events.find(({ top }) => top > z)?.text ?? existing.body.match(/<mode\s[^>]*>/)?.[0];
  const body = next ? existing.body.replace(next, () => `${pause}\n${next}`) : `${existing.body}${pause}\n`;
  const start = existing.index + existing.text.indexOf(existing.body);
  return xml.slice(0, start) + body + xml.slice(start + existing.body.length);
}

function pocketParts({ insert, pocket, name }, instance, grid) {
  const { z0, z1, mode, bore, surface } = pocket;
  const centre = (z0 + z1) / 2;
  const transform = multiply(translation(pocket.x, pocket.y, centre), invert(instance.transform));
  const blocker = (shape) => {
    // Bambu Studio detects the overhang on the layers that close the pocket, so the blocker has to cover them too.
    const mesh = prism(footprint(shape).points, z0 - centre, z1 - centre + 2 * grid.layer);
    return { subtype: 'support_blocker', name: `${name} (no supports)`, transform, mesh };
  };
  if (insert.cavity) return [blocker({ ...insert.cavity, clearance: 0.8 })];

  const aboveSurface = surface.max + 1;
  const top = mode === 'top' ? aboveSurface : z1;
  const cutBore = bore && {
    radius: bore.radius,
    lo: bore.lo - centre,
    hi: (bore.hi > z1 + 1e-6 ? aboveSurface : top) - centre,
  };
  const cut = prism(pocket.footprint.points, z0 - centre, top - centre, cutBore);
  const parts = [{ subtype: 'negative_part', name, transform, mesh: cut }];

  // Wide pockets open at the bottom are left alone: they may need supports.
  if (mode === 'closed' || (mode === 'bottom' && pocket.footprint.innerRadius <= 10)) {
    parts.push(blocker({ ...insert, clearance: insert.sideGap + 0.8 }));
  }
  return parts;
}

/** A cut applies to every copy of the object, so all copies must stand at the same height and angle. */
function checkCopies(copies, transform) {
  for (const { transform: copy } of copies) {
    const placed = multiply(transform, copy);
    const upright =
      Math.abs(placed[2]) < 1e-3 && Math.abs(placed[5]) < 1e-3 && Math.abs(Math.abs(placed[8]) - 1) < 1e-3;
    const reference = multiply(transform, copies[0].transform);
    if (!upright || Math.abs(placed[11] - reference[11]) > 0.01) throw new UserError('error.copies');
  }
}

function highestId({ modelXml: model, objectsXml }) {
  const ids = [...`${model}${objectsXml}`.matchAll(/<(?:object|part|component|item)\s[^>]*?\b(?:object)?id="(\d+)"/g)];
  return Math.max(0, ...ids.map(([, id]) => Number(id)));
}

/** The parts to add to one object, and the plates and heights where its pauses go. */
function prepareObject(project, { instance, entries }) {
  const copies = project.instances.filter(({ objectId }) => objectId === instance.objectId);
  const printed = copies.filter((copy) => copy === instance || copy.plate !== null);
  const modes = entries.map(({ insert }) => insert.mode);
  const blocked = printed
    .flatMap((copy) => restrictions(project, copy))
    .find(({ rules }) => rules.some((mode) => modes.includes(mode)));
  if (blocked) throw new UserError(blocked.key);

  const grid = layerGrid(project, instance);
  if (entries.some(({ pocket }) => pocket.pauseLayer > grid.lastPause)) throw new UserError('fit.layerChange');
  const parts = entries.flatMap((entry) => pocketParts(entry, instance, grid));
  for (const { transform } of parts) checkCopies(copies, transform);
  const plates = [...new Set(copies.map(({ plate }) => plate))].filter((plate) => plate !== null);
  return { objectId: instance.objectId, grid, parts, plates, pauses: pauseLayers(entries) };
}

/**
 * Adds pockets and pauses to a Bambu Studio project. `groups` has the inserts of each object, as
 * { instance, entries: [{ insert, pocket, name }] }. An object gets the same pockets in all its copies.
 * Existing meshes are never rewritten, so painted colours and supports are kept.
 */
export function embedInserts(project, groups) {
  const objects = groups.map((group) => prepareObject(project, group));
  let id = highestId(project);
  for (const { parts } of objects) for (const part of parts) part.id = ++id;

  const files = { ...project.files };
  let suffix = 1;
  while (files[`3D/Objects/insert_${suffix}.model`]) suffix++;
  const path = `3D/Objects/insert_${suffix}.model`;
  files[path] = strToU8(modelXml(objects.flatMap(({ parts }) => parts)));

  let { modelXml: model, objectsXml } = project;
  for (const { objectId, parts } of objects) {
    const components = parts.map(
      ({ id: partId, transform }) =>
        `    <component p:path="/${path}" objectid="${partId}" p:UUID="${uuid()}" transform="${numbers(transform)}"/>\n`,
    );
    model = appendToObject(model, objectId, '</components>', components.join(''));
    objectsXml = appendToObject(objectsXml, objectId, '</object>', parts.map(partXml).join(''));
  }
  files[FILES.model] = strToU8(model);
  files[FILES.objects] = strToU8(
    objectsXml.replace(/(<metadata key="(?:gcode_file|pick_file|top_file)" value=")[^"]*"/g, '$1"'),
  );

  const relations = files[FILES.relations] ? strFromU8(files[FILES.relations]) : EMPTY_RELATIONS;
  const relation = ` <Relationship Target="/${path}" Id="rel-insert-${suffix}" Type="${MODEL_RELATION}"/>\n`;
  files[FILES.relations] = strToU8(relations.replace('</Relationships>', () => `${relation}</Relationships>`));

  // G-code from an earlier slice would print the model without pockets.
  for (const name of Object.keys(files)) if (SLICED_FILES.test(name)) delete files[name];

  let layerGcode = files[FILES.layerGcode] && strFromU8(files[FILES.layerGcode]);
  for (const { grid, plates, pauses } of objects) {
    for (const plate of plates) {
      for (const layer of pauses) {
        layerGcode = addPause(layerGcode, {
          plate,
          layer,
          z: grid.top(layer),
          gcode: project.settings.pauseGcode,
          colours: project.settings.colours.length,
        });
      }
    }
  }
  if (layerGcode) files[FILES.layerGcode] = strToU8(layerGcode);

  const zipped = Object.entries(files).map(([name, data]) => [
    name,
    [data, { level: /\.(png|jpg)$/i.test(name) ? 0 : 6 }],
  ]);
  const pauses = [...new Set(objects.flatMap((object) => object.pauses))].sort((a, b) => a - b);
  return { bytes: zipSync(Object.fromEntries(zipped)), pauses };
}
