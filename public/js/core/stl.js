import { layOut } from './bed.js';
import { UserError } from './errors.js';
import { IDENTITY, transformPoint } from './matrix.js';
import { carveProblem } from './measure.js';
import { pauseLayers } from './pocket.js';
import { prism } from './shapes.js';

const HEADER = 84;
const FACE = 50;

function parse(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const faces = bytes.length >= HEADER ? view.getUint32(80, true) : 0;
  if (faces && HEADER + faces * FACE <= bytes.length) {
    const positions = new Float32Array(faces * 9);
    for (let i = 0; i < positions.length; i++) {
      const face = Math.floor(i / 9);
      positions[i] = view.getFloat32(HEADER + face * FACE + 12 + (i % 9) * 4, true);
    }
    return positions;
  }
  const text = new TextDecoder().decode(bytes);
  return Float32Array.from(
    [...text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap((m) => m.slice(1).map(Number)),
  );
}

/** Reads an STL into the same structure as a project. Layer heights are not in the file: the user sets them. */
export function readStl(bytes, name, { layer = 0.2, firstLayer = 0.2 } = {}) {
  const positions = parse(bytes);
  if (!positions.length || positions.length % 9 || !positions.every(Number.isFinite)) throw new UserError('error.stl');
  const mesh = { positions, index: Uint32Array.from(positions.subarray(0, positions.length / 3), (_, i) => i) };
  const volumes = [{ mesh, transform: IDENTITY, subtype: 'normal_part' }];
  const project = {
    kind: 'stl',
    objects: new Map([['1', { id: '1', name, settings: {}, volumes, hasComponents: true }]]),
    instances: [{ objectId: '1', copy: 0, transform: IDENTITY, plate: 1 }],
    plates: [{ id: 1, name: '' }],
    settings: { layer, firstLayer, raft: 0, sequence: 'by layer', colours: ['#9fb0ad'] },
  };
  layOut(project);
  return project;
}

/** The walls of a pocket where it stands, facing inwards. */
export function pocketShell(pocket) {
  const top = pocket.mode === 'top' ? pocket.surface.max : pocket.z1;
  const { vertices, triangles } = prism(pocket.footprint.points, pocket.z0, top, pocket.bore);
  return {
    vertices: vertices.map(([x, y, z]) => [x + pocket.x, y + pocket.y, z]),
    triangles: triangles.map(([a, b, c]) => [a, c, b]),
  };
}

/** Cuts pockets into an STL by adding their walls as inward-facing shells. Those of the model stay as they are. */
export function carveStl(project, material, entries) {
  const [{ transform }] = project.instances;
  const { positions } = project.objects.get('1').volumes[0].mesh;
  const added = entries.filter(({ insert }) => !insert.cavity);
  const shells = added.map(({ pocket }) => {
    const problem = carveProblem(material, pocket);
    if (problem) throw new UserError(problem);
    return pocketShell(pocket);
  });

  const faces = positions.length / 9 + shells.reduce((sum, { triangles }) => sum + triangles.length, 0);
  const bytes = new Uint8Array(HEADER + faces * FACE);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, faces, true);
  let offset = HEADER;
  const writeFace = (a, b, c) => {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(...normal) || 1;
    const values = [...normal.map((n) => n / length), ...a, ...b, ...c];
    values.forEach((value, i) => view.setFloat32(offset + i * 4, value, true));
    offset += FACE;
  };
  for (let i = 0; i < positions.length; i += 9) {
    writeFace(...[0, 3, 6].map((v) => transformPoint(transform, ...positions.subarray(i + v, i + v + 3))));
  }
  for (const { vertices, triangles } of shells) {
    for (const face of triangles) writeFace(...face.map((i) => vertices[i]));
  }
  return { bytes, pauses: pauseLayers(entries) };
}
