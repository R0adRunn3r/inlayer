import assert from 'node:assert/strict';
import { test } from 'node:test';
import { turnObject } from '../public/js/core/bed.js';
import { fillCavity, fitsCavity } from '../public/js/core/cavities.js';
import { boundsOf, buildMaterial, placedVolumes } from '../public/js/core/material.js';
import { invert, multiply, transformPoint } from '../public/js/core/matrix.js';
import { measure } from '../public/js/core/measure.js';
import { nearestSpot } from '../public/js/core/placement.js';
import { pocketNeeds, resolvePocket } from '../public/js/core/pocket.js';
import { changeMode, createInsert, PRESETS } from '../public/js/core/presets.js';
import { layerGrid, pauseHeights, readProject, restrictions } from '../public/js/core/project.js';
import { footprint, prism } from '../public/js/core/shapes.js';
import { readStl } from '../public/js/core/stl.js';
import {
  addPauses,
  addTo,
  asciiStl,
  binaryStl,
  box,
  carve,
  cavitiesOf,
  edit,
  embed,
  fileText,
  fixture,
  heightProfile,
  heightRanges,
  modelArchive,
  onTwoPlates,
  openWorkspace,
  place,
  saveWorkspace,
  TAG,
  upright,
  withoutPauses,
} from './helpers.js';

const LAYER_GCODE = 'Metadata/custom_gcode_per_layer.xml';
const OBJECTS = 'Metadata/model_settings.config';

const near = (actual, expected, tolerance = 0.05) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be about ${expected}`);
const allNear = (actual, expected) => expected.forEach((value, i) => near(actual[i], value));

function inspect(project) {
  const [instance] = project.instances;
  const grid = layerGrid(project, instance);
  const material = buildMaterial(project, instance);
  const review = (insert) => measure(material, resolvePocket({ ...TAG, ...insert }, grid, material));
  return { instance, grid, material, review, bounds: material.bounds };
}

const slab = (width, depth, height) => readStl(binaryStl(box(0, 0, 0, width, depth, height)), 'slab.stl');

test('matrices invert and multiply', () => {
  const matrix = [0.8, 0.3, 0, -0.5, 1.2, 0.1, 0, 0.2, 0.9, 12, -7, 3];
  const point = transformPoint(multiply(matrix, invert(matrix)), 1, 2, 3);
  [1, 2, 3].forEach((value, i) => near(point[i], value, 1e-9));
});

test('pocket meshes are closed and have the right volume', () => {
  const hexagon = 2 * Math.sqrt(3) * 16 * 2;
  const hole = Math.PI * 4;
  const cases = [
    [{ shape: 'circle', w: 10 }, undefined, Math.PI * 50],
    [{ shape: 'rect', w: 20, d: 10, rot: 33 }, undefined, 400],
    [{ shape: 'hex', w: 8, rot: 10 }, undefined, hexagon],
    [{ shape: 'hex', w: 8 }, { radius: 2, lo: -3, hi: 2 }, hexagon + hole * 3],
    [{ shape: 'rect', w: 8, d: 8, rot: 20 }, { radius: 2, lo: -3, hi: 6 }, 128 + hole * 7],
  ];
  for (const [shape, bore, expected] of cases) {
    const { vertices, triangles } = prism(footprint(shape).points, 0, 2, bore);
    const volume = triangles.reduce((sum, corners) => {
      const [a, b, c] = corners.map((i) => vertices[i]);
      const cross = [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]];
      return sum + (a[0] * cross[0] + a[1] * cross[1] + a[2] * cross[2]) / 6;
    }, 0);
    near(volume, expected, 0.2);

    const name = (i) => vertices[i].map((value) => value.toFixed(5)).join();
    const edges = new Set(
      triangles
        .flatMap(([a, b, c]) => [
          [a, b],
          [b, c],
          [c, a],
        ])
        .map(([a, b]) => `${name(a)}|${name(b)}`),
    );
    for (const edge of edges) assert.ok(edges.has(edge.split('|').reverse().join('|')), 'open edge');
  }
});

test('reads a Bambu Studio project', () => {
  const project = readProject(fixture('mini'));
  const { bounds, material } = inspect(project);
  assert.equal(project.instances.length, 1);
  assert.equal(project.settings.layer, 0.2);
  assert.equal(project.settings.pauseGcode, 'M400 U1');
  assert.deepEqual(project.settings.bed, [180, 180]);
  near(bounds[2], 0);
  near(bounds[5], 37.5);
  assert.ok(material.defects < 0.001);
});

test('measures the plastic around a tag in a 3.6 mm base', () => {
  const { review, bounds } = inspect(readProject(fixture('mini')));
  const x = (bounds[0] + bounds[3]) / 2;
  const y = (bounds[1] + bounds[4]) / 2;
  const centred = review({ x, y, floorLayer: 3 });
  assert.equal(centred.outside, 0);
  near(centred.wall, 3.25, 0.35);
  near(centred.below, 0.6);
  near(centred.above, 1.8);
  near(review({ x: x + 2, y, floorLayer: 3 }).wall, 1.25, 0.35);
  assert.ok(review({ x: x + 6, y, floorLayer: 3 }).outside > 0);
  assert.ok(review({ x, y, floorLayer: 13 }).outside > 0.3);
});

test('measures the wall of a rotated rectangle from its real edge', () => {
  const { review } = inspect(slab(60, 60, 6));
  const block = { shape: 'rect', w: 40, d: 10, h: 2, x: 90, y: 112, floorLayer: 5 };
  near(review(block).wall, 2.75, 0.25);
  assert.ok(review({ ...block, rot: 45 }).outside > 0);
  assert.equal(review({ ...block, rot: 45, y: 90 }).outside, 0);
});

test('open pockets reach the bed or the surface and need no pause', () => {
  const { grid, material, review } = inspect(slab(40, 40, 10));
  const magnet = { ...TAG, w: 10, h: 3, x: 90, y: 90 };
  const bottom = resolvePocket({ ...magnet, mode: 'bottom' }, grid, material);
  const top = resolvePocket({ ...magnet, mode: 'top' }, grid, material);
  assert.deepEqual([bottom.z0, bottom.z1, bottom.pauseLayer], [0, 3.2, null]);
  near(measure(material, bottom).above, 6.8);
  assert.equal(top.pauseLayer, null);
  near(top.z0, 6.8, 1e-3);
  near(top.z1, 10, 1e-3);
  near(measure(material, top).below, 6.8);
  assert.ok(review({ ...magnet, mode: 'top', x: 108 }).outside > 0);
});

test('several inserts find room without touching each other', () => {
  const small = { w: 10, h: 2 };
  const { grid, material, entries } = place(slab(60, 40, 5), [{}, small, small, { shape: 'hex', w: 8, h: 2 }]);
  assert.equal(entries.length, 4);
  for (const { size } of entries) {
    assert.equal(size.outside, 0);
    assert.ok(size.wall >= 0.7);
  }
  const [{ pocket: tag }] = entries;
  const overlapping = resolvePocket({ ...TAG, ...small, x: tag.x + 5, y: tag.y, floorLayer: 3 }, grid, material);
  assert.equal(measure(material, overlapping).outside, 0);
  assert.ok(measure(material, overlapping, [tag]).outside > 0);
});

test('finds no spot when an insert is too large', () => {
  assert.equal(embed(fixture('mini'), { w: 38 }).entries, null);
  assert.equal(embed(fixture('mini'), { shape: 'rect', w: 40, d: 5 }).entries, null);
});

test('automatic spots avoid holes and follow the chosen side', () => {
  const [{ size }] = embed(fixture('keychain'), {}).entries;
  assert.equal(size.outside, 0);
  assert.ok(size.wall >= 0.8);
  const floorFrom = (from) => embed(fixture('mini'), { w: 8, h: 0.4, from }).entries[0].insert.floorLayer;
  assert.ok(floorFrom('top') > floorFrom('bottom') + 20);
});

test('finds the valid spot nearest to a point', () => {
  const { grid, material, review, bounds } = inspect(readProject(fixture('keychain')));
  const corner = { x: bounds[3] - 5, y: (bounds[1] + bounds[4]) / 2, floorLayer: 3 };
  const spot = nearestSpot(material, grid, pocketNeeds(TAG, grid), corner);
  assert.ok(spot.distance > 5 && spot.distance < 14);
  assert.equal(review(spot).outside, 0);
});

test('keeps meshes and painted colours untouched', () => {
  const source = fixture('mini-two-colours');
  const mesh = '3D/Objects/object_1.model';
  assert.match(fileText(source, mesh), /paint_color/);
  assert.equal(fileText(embed(source, {}).bytes, mesh), fileText(source, mesh));
});

test('adds the pause among existing colour changes, in order of height', () => {
  const colourChanges = (z) => `<?xml version="1.0" encoding="utf-8"?>
<custom_gcodes_per_layer>
<plate>
<plate_info id="1"/>
<layer top_z="${z}" type="2" extruder="2" color="#FF0000" extra="" gcode="tool_change"/>
<layer top_z="20" type="2" extruder="1" color="#FFFFFF" extra="" gcode="tool_change"/>
<mode value="MultiAsSingle"/>
</plate>
</custom_gcodes_per_layer>
`;
  const withChanges = (z) => edit(fixture('mini-two-colours'), { add: { [LAYER_GCODE]: colourChanges(z) } });
  const text = fileText(embed(withChanges(1), {}).bytes, LAYER_GCODE);
  const events = [...text.matchAll(/top_z="([^"]+)" type="(\d)"/g)].map(([, z, type]) => [z, type]);
  assert.deepEqual(events, [
    ['1', '2'],
    ['2', '1'],
    ['20', '2'],
  ]);
  assert.equal(text.match(/<mode /g).length, 1);
  assert.throws(() => embed(withChanges(2), {}), { key: 'error.layerTaken', vars: { layer: 10 } });
});

test('shares pauses at the same height and adds none for open pockets', () => {
  const pausesFor = (...inserts) => {
    const { bytes, pauses } = embed(fixture('keychain'), inserts);
    const written = fileText(bytes, LAYER_GCODE)?.match(/type="1"/g)?.length ?? 0;
    assert.equal(written, pauses.length);
    return written;
  };
  assert.equal(pausesFor({ w: 10, h: 0.4 }, { w: 10, h: 0.4 }), 1);
  assert.equal(pausesFor({ w: 10, h: 0.4 }, { w: 10, h: 1 }), 2);
  assert.equal(pausesFor({ w: 10, h: 2, mode: 'bottom' }), 0);
});

test('a processed project can be opened again to add more', () => {
  const tag = { w: 10, h: 0.4 };
  const once = embed(fixture('keychain'), tag);
  const twice = embed(once.bytes, tag);
  const [a, b] = [once.entries[0].pocket, twice.entries[0].pocket];
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 10);
  assert.equal(fileText(twice.bytes, OBJECTS).match(/negative_part/g).length, 2);
  assert.equal(fileText(twice.bytes, LAYER_GCODE).match(/type="1"/g).length, 1);
});

test('refuses closed pockets where a pause cannot work, but allows open ones', () => {
  const cases = {
    'limit.byObject': { settings: { print_sequence: 'by object' } },
    'limit.raft': { settings: { raft_layers: '3' } },
    'limit.variableLayers': { add: heightRanges(1, [[0.5, 3, 0.12]]) },
  };
  for (const [key, change] of Object.entries(cases)) {
    const archive = edit(fixture('mini'), change);
    const project = readProject(archive);
    assert.deepEqual(
      restrictions(project, project.instances[0]).map((limit) => limit.key),
      [key],
    );
    assert.throws(() => embed(archive, { x: 90, y: 90, floorLayer: 3 }), { key });
    assert.ok(embed(archive, { w: 6, h: 2, mode: 'top' }).bytes);
  }
});

test('ranges and profiles only count where the layer height changes', () => {
  const lastPause = (add, settings) => {
    const project = readProject(edit(fixture('mini'), { add, settings }));
    return layerGrid(project, project.instances[0]).lastPause;
  };
  const free = Infinity;
  assert.equal(lastPause(heightRanges(1, [[0, 114, 0.2]])), free);
  assert.equal(
    lastPause(
      heightRanges(1, [
        [0.7, 1.5, 0.2],
        [1.5, 9.3, 0.2],
      ]),
    ),
    free,
  );
  assert.equal(
    lastPause(
      heightProfile(1, [
        [0, 0.2],
        [5, 0.2],
        [37.5, 0.2],
      ]),
    ),
    free,
  );
  // The first layer can be higher than the others.
  const first = { initial_layer_print_height: '0.28' };
  assert.equal(
    lastPause(
      heightProfile(1, [
        [0, 0.28],
        [0.28, 0.28],
        [0.28, 0.2],
        [37.5, 0.2],
      ]),
      first,
    ),
    free,
  );
  assert.equal(
    lastPause(
      heightProfile(1, [
        [0, 0.28],
        [0.28, 0.28],
        [37.5, 0.2],
      ]),
      first,
    ),
    1,
  );

  assert.equal(lastPause(heightRanges(1, [[2.8, 6, 0.12]])), 14);
  assert.equal(lastPause(heightRanges(1, [[2.7, 6, 0.12]])), 13);
  // Between two points the height changes little by little.
  assert.equal(
    lastPause(
      heightProfile(1, [
        [0, 0.2],
        [5, 0.2],
        [8, 0.1],
        [37.5, 0.1],
      ]),
    ),
    25,
  );
  assert.equal(lastPause(heightRanges(1, [[5, 9, 'thin']])), 0);
  assert.equal(lastPause(heightRanges(7, [[5, 9, 0.12]])), 25);
});

test('a layer change limits its plate, up to where it starts', () => {
  const change = heightRanges(2, [[3, 5, 0.12]]);
  const limits = (archive) => {
    const project = readProject(archive);
    return Object.fromEntries(project.instances.map((item) => [item.objectId, layerGrid(project, item).lastPause]));
  };
  // The second object printed is on the second plate, with the third one.
  assert.deepEqual(limits(edit(fixture('two-plates'), { add: change })), { 2: Infinity, 4: 15, 6: 15 });
  const reversed = (xml) => {
    const items = xml.match(/<item [^>]*\/>/g).reverse();
    return xml.replace(/<item [^>]*\/>/g, () => items.shift());
  };
  const other = heightRanges(3, [[3, 5, 0.12]]);
  assert.deepEqual(limits(edit(fixture('two-plates'), { add: other, model: reversed })), {
    2: 15,
    4: Infinity,
    6: Infinity,
  });
});

test('closed pockets stay below the first layer change', () => {
  const archive = edit(fixture('mini'), { add: heightRanges(1, [[5, 9, 0.12]]) });
  const workspace = openWorkspace(archive);
  const [{ scene }] = workspace.objectsOn(1);
  assert.deepEqual(scene.allowedModes, ['closed', 'bottom', 'top']);
  assert.deepEqual(
    scene.limits.map(({ key, change }) => [key, change.from, change.height]),
    [['limit.layerChange', 5, 0.12]],
  );
  const tag = createInsert('nfc-25');
  const highest = place(readProject(archive), { ...tag, from: 'top' }).entries;
  assert.ok(!highest || highest[0].pocket.pauseLayer <= 25);
  const entry = addTo(workspace, scene.instance, tag);
  entry.insert.floorLayer = 60;
  workspace.review(scene);
  assert.equal(entry.pocket.pauseLayer, 25);
  // A pocket forced above the change is refused when saving too.
  entry.pocket = { ...entry.pocket, pauseLayer: 26 };
  assert.throws(() => saveWorkspace(workspace), { key: 'fit.layerChange' });
});

test('rejects files that are not projects', () => {
  assert.throws(() => readProject(new Uint8Array([1, 2, 3])), { key: 'error.zip' });
});

test('reads binary and text STL files and puts them on the bed', () => {
  const faces = box(-100, 5, 7, -60, 40, 12);
  for (const bytes of [binaryStl(faces), asciiStl(faces)]) {
    allNear(inspect(readStl(bytes, 'part.stl')).bounds, [70, 72.5, 0, 110, 107.5, 5]);
  }
  const upright = slab(40, 5, 35);
  turnObject(upright, upright.instances[0], 'x');
  allNear(inspect(upright).bounds, [70, 72.5, 0, 110, 107.5, 5]);
  turnObject(upright, upright.instances[0], 'y');
  near(inspect(upright).bounds[5], 40);
});

test('cuts empty pockets into an STL', () => {
  const nut = { shape: 'hex', w: 8, h: 3, mode: 'bottom', x: 104, y: 78 };
  const { bytes, entries } = carve(binaryStl(box(0, 0, 0, 40, 35, 8)), [{}, nut]);
  const { material, bounds } = inspect(readStl(bytes, 'carved.stl'));
  assert.equal(material.defects, 0);
  allNear(bounds, [70, 72.5, 0, 110, 107.5, 8]);
  for (const { insert, pocket } of entries) {
    const probe = (z0, z1) =>
      measure(material, { ...pocket, footprint: footprint(insert), mode: 'closed', z0, z1 }).outside;
    assert.equal(probe(pocket.z0 + 0.05, pocket.z1 - 0.05), 1);
    assert.equal(probe(pocket.z1 + 0.05, pocket.z1 + 0.4), 0);
  }
});

test('explains why an STL cannot be read or cut', () => {
  const base = box(0, 0, 0, 40, 35, 5);
  const centre = { x: 90, y: 90 };
  assert.throws(() => readStl(new TextEncoder().encode('not an STL'), 'x'), { key: 'error.stl' });
  const overlapping = binaryStl([...base, ...box(10, 10, 0.3, 30, 30, 9)]);
  assert.throws(() => carve(overlapping, { ...centre, floorLayer: 3 }), { key: 'error.stlOverlap' });
  const uneven = binaryStl([...base, ...box(20, 0, 5, 40, 35, 6)]);
  assert.throws(() => carve(uneven, { ...centre, w: 10, h: 2, mode: 'top' }), { key: 'error.stlUneven' });
  assert.ok(carve(binaryStl([...base, ...box(10, 10, 4, 30, 30, 9)]), {}).bytes);
});

const circle = (w) => ({ shape: 'circle', w });
const hollow = (shape, z0, z1, options) => upright(shape, z0, z1, { ...options, isHollow: true });
const cavitiesIn = (...hollows) =>
  cavitiesOf(readStl(binaryStl([...upright({ shape: 'rect', w: 60, d: 40 }, 0, 12), ...hollows.flat()]), 'part.stl'));

test('finds the closed pockets of a model and what fits in them', () => {
  const nut = { shape: 'hex', w: 5.8, rot: 10 };
  const bar = { shape: 'rect', w: 20.4, d: 10.4, rot: 33 };
  const cases = {
    'magnet-6x2': [hollow(circle(6.3), 1, 3.4), 18],
    'magnet-3x2': [hollow(circle(3.3), 1, 3.4), 18],
    'magnet-20x10x2': [hollow(bar, 1, 3.4), 18],
    'nfc-25': [hollow(circle(25.5), 1, 2.2), 12],
    // The hole reaches 1 mm below the plate, which lifts the model.
    'nut-m3': [hollow(nut, 2, 4.6, { bore: { radius: 1.7, lo: -1, hi: 13 } }), 29],
    custom: [hollow(circle(30.4), 1, 2.6), 14],
  };
  for (const [preset, [faces, pauseLayer]] of Object.entries(cases)) {
    const cavities = cavitiesIn(faces);
    assert.equal(cavities.length, 1, preset);
    assert.equal(cavities[0].pauseLayer, pauseLayer, preset);
    const insert = fillCavity(cavities[0]);
    assert.equal(insert.preset, preset);
    assert.ok(fitsCavity(insert, cavities[0]));
    assert.ok(!fitsCavity({ ...insert, w: insert.w + 1 }, cavities[0]));
    assert.ok(!fitsCavity({ ...insert, h: cavities[0].height + 0.2 }, cavities[0]));
  }
  assert.equal(fillCavity(cavitiesIn(hollow(circle(25.5), 1, 1.4))[0]).h, 0.3);
  const two = cavitiesIn(hollow(circle(6.3), 1, 3.4, { x: -15 }), hollow(circle(8.3), 5, 8.4, { x: 15 }));
  assert.deepEqual(two.map(({ pauseLayer }) => pauseLayer).sort(), [18, 43]);
});

test('leaves alone the hollows that are not closed pockets', () => {
  const loosePart = [...hollow(circle(20), 2, 8), ...upright(circle(19.2), 2.4, 7.6)];
  const others = {
    'open at the bottom': hollow(circle(6.3), -1, 3),
    'open at the top': hollow(circle(6.3), 9, 13),
    'through hole': hollow(circle(6.3), -1, 13),
    'counterbore from below': hollow(circle(8), -1, 4, { bore: { radius: 2, lo: -1, hi: 13 } }),
    'open at the side': hollow({ shape: 'rect', w: 20, d: 8 }, 2, 4, { x: 25 }),
    'gap around a moving part': loosePart,
    'far too high': hollow({ shape: 'rect', w: 50, d: 30 }, 0.1, 0.3),
  };
  for (const [name, faces] of Object.entries(others)) assert.deepEqual(cavitiesIn(faces), [], name);
  const cone = binaryStl(
    hollow(circle(6), 1, 4).map((face) => face.map(([x, y, z]) => (z > 3 ? [x / 9, y / 9, z] : [x, y, z]))),
  );
  assert.deepEqual(cavitiesOf(readStl(cone, 'cone.stl')), []);
  assert.deepEqual(cavitiesOf(readProject(fixture('mini'))), []);
});

test('a lid that starts right where a layer is cut gets the earlier pause', () => {
  const [{ pauseLayer, height }] = cavitiesIn(hollow(circle(6.3), 1, 3.5));
  assert.equal(pauseLayer, 18);
  near(height, 2.4, 1e-6);
});

test('adds only the pause when the model already has the pocket', () => {
  const cut = embed(fixture('keychain'), {});
  const forgotten = withoutPauses(cut.bytes);
  assert.deepEqual(pauseHeights(readProject(forgotten), 1), []);
  const { bytes, pauses, entries } = addPauses(forgotten);
  assert.deepEqual(pauses, cut.pauses);
  assert.equal(entries[0].level, 'ok');
  const count = (archive, subtype) => fileText(archive, OBJECTS).split(`subtype="${subtype}"`).length - 1;
  assert.equal(count(bytes, 'negative_part'), count(cut.bytes, 'negative_part'));
  assert.deepEqual(pauseHeights(readProject(bytes), 1), pauseHeights(readProject(cut.bytes), 1));
});

test('finds again the pockets cut into an STL', () => {
  const { bytes, entries, pauses } = carve(binaryStl(box(0, 0, 0, 40, 35, 6)), {});
  const [cavity, ...rest] = cavitiesOf(readStl(bytes, 'carved.stl'));
  assert.equal(rest.length, 0);
  assert.deepEqual([cavity.pauseLayer], pauses);
  allNear([cavity.x, cavity.y, cavity.w], [entries[0].insert.x, entries[0].insert.y, 25.5]);
});

test('one file holds the inserts of every object and plate', () => {
  const workspace = openWorkspace(fixture('two-plates'));
  const status = () => workspace.plates.map(({ id }) => workspace.summary(id));
  assert.deepEqual(status(), [
    { inserts: 0, waiting: 1, problems: 0 },
    { inserts: 0, waiting: 2, problems: 0 },
  ]);
  const [first, second] = workspace.plates;
  for (const { scene } of workspace.objectsOn(second.id)) workspace.fill(scene, workspace.waiting(scene));
  addTo(workspace, first.copies[0], createInsert('magnet-6x2'));
  assert.deepEqual(status(), [
    { inserts: 1, waiting: 1, problems: 0 },
    { inserts: 2, waiting: 0, problems: 0 },
  ]);
  const [{ scene }] = workspace.objectsOn(first.id);
  workspace.fill(scene, workspace.waiting(scene));
  const { bytes } = saveWorkspace(workspace);
  const saved = readProject(bytes);
  assert.deepEqual(pauseHeights(saved, first.id), [2.4]);
  assert.deepEqual(pauseHeights(saved, second.id), [3.6, 4.6]);
  const parts = [...saved.objects.values()].map(({ volumes }) =>
    volumes
      .map(({ subtype }) => subtype)
      .sort()
      .join(),
  );
  assert.deepEqual(parts.sort(), [
    'negative_part,normal_part,support_blocker,support_blocker',
    'normal_part,support_blocker',
    'normal_part,support_blocker',
  ]);
  assert.equal(openWorkspace(bytes).summary(second.id).waiting, 0);
});

test('an object has the same inserts in all its copies', () => {
  const turn = (xml) => {
    let copy = 0;
    return xml.replace(/(<item [^>]*transform=")([^"]*)"/g, (all, start, text) => {
      if (copy++ === 0) return all;
      return `${start}0 1 0 -1 0 0 0 0 1 ${text.split(' ').slice(9).join(' ')}"`;
    });
  };
  const workspace = openWorkspace(edit(onTwoPlates(fixture('keychain')), { model: turn }));
  const [here, there] = workspace.plates.map(({ copies }) => copies[0]);
  const bar = { ...createInsert('magnet-10x5x2', { mode: 'closed' }), rot: 20 };
  const entry = addTo(workspace, here, bar);
  const before = { ...entry.insert };
  const parts = () => fileText(saveWorkspace(workspace).bytes, OBJECTS).match(/key="matrix" value="[^"]*"/g);
  const placed = parts();
  assert.deepEqual(workspace.summary(2), { inserts: 1, waiting: 0, problems: 0 });

  workspace.showPlate(2);
  assert.equal(entry.scene.instance, there);
  near(entry.insert.rot, 110);
  assert.notEqual(entry.insert.x, before.x);
  assert.equal(entry.level, 'ok');
  const moved = parts();
  const numbersIn = (texts) =>
    texts
      .join()
      .match(/-?\d+(\.\d+)?(e-?\d+)?/g)
      .map(Number);
  // The transform turns with the copy, but its position on the object stays the same.
  const position = (texts) => [3, 7, 11].map((i) => numbersIn(texts)[i]);
  allNear(position(moved), position(placed));

  workspace.open(here);
  allNear([entry.insert.x, entry.insert.y, entry.insert.rot], [before.x, before.y, before.rot]);
  const { bytes } = saveWorkspace(workspace);
  assert.deepEqual(pauseHeights(readProject(bytes), 1), pauseHeights(readProject(bytes), 2));
  workspace.remove(entry);
  assert.deepEqual(workspace.groups(), []);
});

const MODEL = '3D/3dmodel.model';
const sizesOf = (project) =>
  project.instances.map((instance) => {
    const bounds = boundsOf(placedVolumes(project, instance, 'normal_part'));
    return [0, 1, 2].map((axis) => Number((bounds[axis + 3] - bounds[axis]).toFixed(3)));
  });

test('opens a 3MF without printer settings as a model', () => {
  const lidAndBase = {
    meshes: { 1: box(0, 0, 0, 40, 30, 6), 2: box(5, 5, 5, 25, 25, 15) },
    items: [{ id: 1 }, { id: 2, transform: '1 0 0 0 1 0 0 0 1 100 0 50' }],
  };
  const project = readProject(modelArchive(lidAndBase));
  assert.equal(project.kind, 'model');
  assert.deepEqual(
    [...project.objects.values()].map(({ name }) => name),
    ['part 1', 'part 2'],
  );
  assert.deepEqual(sizesOf(project), [
    [40, 30, 6],
    [20, 20, 10],
  ]);
  const placed = project.instances.map((instance) => boundsOf(placedVolumes(project, instance, 'normal_part')));
  for (const bounds of placed) near(bounds[2], 0, 1e-4);
  const [a, b] = placed;
  assert.ok(a[3] < b[0] || b[3] < a[0] || a[4] < b[1] || b[4] < a[1], 'the pieces overlap');

  const inches = readProject(
    modelArchive({ meshes: { 1: box(0, 0, 0, 2, 1, 0.5) }, unit: 'inch', items: [{ id: 1 }] }),
  );
  assert.deepEqual(sizesOf(inches), [[50.8, 25.4, 12.7]]);
  assert.throws(() => readProject(modelArchive({ meshes: {}, items: [] })), { key: 'error.noModel' });
});

test('cuts pockets into the pieces of a model and leaves the rest alone', () => {
  // A quarter turn, a mirror and inches, with the mesh inside a component.
  const component =
    '<object id="3" name="holder"><components><component objectid="1" transform="0 1 0 -1 0 0 0 0 1 3 0 0"/></components></object>';
  const archive = modelArchive({
    meshes: { 1: box(0, 0, 0, 2, 1.5, 0.3), 2: box(0, 0, 0, 1, 1, 1) },
    unit: 'inch',
    objects: component,
    items: [{ id: 3, transform: '-1 0 0 0 1 0 0 0 1 0 0 0' }, { id: 2 }],
  });
  const workspace = openWorkspace(archive);
  const [holder, cube] = workspace.project.instances;
  addTo(workspace, holder, createInsert('nfc-25'));
  addTo(workspace, cube, createInsert('magnet-6x2', { mode: 'closed' }));
  const { bytes, pauses } = saveWorkspace(workspace);
  assert.equal(pauses.length, 2);

  const xml = fileText(bytes, MODEL);
  assert.match(xml, /unit="millimeter"/);
  assert.match(xml, /displaycolor="#FF0000"/);
  const saved = openWorkspace(bytes);
  assert.deepEqual(sizesOf(saved.project), sizesOf(workspace.project));
  const found = saved.objectsOn(1).map(({ scene }) => scene.cavities.map((cavity) => fillCavity(cavity).preset));
  assert.deepEqual(found, [['nfc-25'], ['magnet-6x2']]);
  for (const { scene } of saved.objectsOn(1)) assert.equal(scene.material.defects, 0);
});

test('pieces of the same size stay in the order of the file', () => {
  const meshes = { 1: box(0, 0, 0, 40, 40, 10), 2: box(0, 0, 0, 40.0004, 40, 10), 3: box(0, 0, 0, 60, 40, 10) };
  const { instances } = readProject(modelArchive({ meshes, items: [{ id: 1 }, { id: 2 }, { id: 3 }] }));
  const [first, second, largest] = instances.map(({ spot }) => spot);
  assert.ok(first[1] < second[1] || (first[1] === second[1] && first[0] < second[0]));
  assert.ok(largest[1] <= first[1]);
});

test('turning a piece leaves the others in place', () => {
  const pieces = { meshes: { 1: box(0, 0, 0, 40, 5, 30), 2: box(0, 0, 0, 20, 20, 10) }, items: [{ id: 1 }, { id: 2 }] };
  const workspace = openWorkspace(modelArchive(pieces));
  const [plate, cube] = workspace.project.instances;
  addTo(workspace, cube, createInsert('magnet-6x2', { mode: 'closed' }));
  const before = [...cube.transform];
  workspace.turn(workspace.open(plate), 'x');
  assert.deepEqual(sizesOf(workspace.project)[0], [40, 30, 5]);
  assert.deepEqual(cube.transform, before);
  assert.equal(workspace.entries.length, 1);
});

test('copies of a piece share their pockets only when they stand alike', () => {
  const copies = (transform) =>
    openWorkspace(modelArchive({ meshes: { 1: box(0, 0, 0, 60, 40, 30) }, items: [{ id: 1 }, { id: 1, transform }] }));
  const tilted = copies('1 0 0 0 0 1 0 -1 0 0 0 0');
  assert.deepEqual(
    tilted.open(tilted.project.instances[0]).limits.map(({ key }) => key),
    ['error.copies'],
  );

  const workspace = copies('0 1 0 -1 0 0 0 0 1 90 0 0');
  const [first, second] = workspace.project.instances;
  workspace.turn(workspace.open(first), 'x');
  assert.deepEqual(sizesOf(workspace.project), [
    [60, 30, 40],
    [30, 60, 40],
  ]);
  addTo(workspace, first, createInsert('nfc-25'));
  const saved = openWorkspace(saveWorkspace(workspace).bytes);
  assert.deepEqual(sizesOf(saved.project), sizesOf(workspace.project));
  const [found] = saved.objectsOn(1);
  assert.equal(found.scene.copies, 2);
  assert.equal(found.scene.cavities.length, 1);
  assert.equal(second.objectId, first.objectId);
});

test('a layer height applies to every piece of a model', () => {
  const pieces = {
    meshes: { 1: box(0, 0, 0, 40, 40, 10), 2: box(0, 0, 0, 20, 20, 10) },
    items: [{ id: 1 }, { id: 2 }],
  };
  const workspace = openWorkspace(modelArchive(pieces));
  for (const instance of workspace.project.instances)
    addTo(workspace, instance, createInsert('magnet-6x2', { mode: 'closed' }));
  workspace.setLayers('layer', 0.1);
  for (const { scene } of workspace.entries) assert.equal(scene.grid.layer, 0.1);
});

test('explains why a piece of a model cannot be cut', () => {
  const shared = '<object id="3"><components><component objectid="1"/></components></object>';
  const twice = modelArchive({
    meshes: { 1: box(0, 0, 0, 40, 40, 8) },
    objects: shared,
    items: [{ id: 1 }, { id: 3 }],
  });
  const limitsOf = (archive) =>
    openWorkspace(archive)
      .objectsOn(1)
      .map(({ scene }) => scene.limits.map(({ key }) => key));
  assert.deepEqual(limitsOf(twice), [['limit.sharedMesh'], ['limit.sharedMesh']]);

  const prusa = (volumes) =>
    modelArchive({
      meshes: { 1: box(0, 0, 0, 40, 40, 8) },
      items: [{ id: 1 }],
      files: { 'Metadata/Slic3r_PE_model.config': `<config><object id="1">${volumes}</object></config>` },
    });
  const part = (first, last, type) =>
    `<volume firstid="${first}" lastid="${last}"><metadata type="volume" key="volume_type" value="${type}"/></volume>`;
  assert.deepEqual(limitsOf(prusa(part(0, 5, 'ModelPart') + part(6, 11, 'ParameterModifier'))), [
    ['limit.prusaVolumes'],
  ]);
  const workspace = openWorkspace(prusa(part(0, 11, 'ModelPart')));
  addTo(workspace, workspace.project.instances[0], createInsert('nfc-25'));
  const { bytes } = saveWorkspace(workspace);
  const faces = readProject(bytes).objects.get(`${MODEL}#1`).volumes[0].mesh.index.length / 3;
  assert.match(fileText(bytes, 'Metadata/Slic3r_PE_model.config'), new RegExp(`lastid="${faces - 1}"`));

  // Two bodies side by side: a pocket has to stay inside one.
  const bodies = '<object id="4"><components><component objectid="1"/><component objectid="2"/></components></object>';
  const pair = openWorkspace(
    modelArchive({
      meshes: { 1: box(0, 0, 0, 20, 40, 8), 2: box(20, 0, 0, 60, 40, 8) },
      objects: bodies,
      items: [{ id: 4 }],
    }),
  );
  const [instance] = pair.project.instances;
  const entry = addTo(pair, instance, createInsert('nfc-25'));
  const [left, , , right] = boundsOf(placedVolumes(pair.project, instance, 'normal_part'));
  entry.insert.x = right - 20;
  pair.review(entry.scene);
  assert.ok(saveWorkspace(pair).bytes);
  entry.insert.x = left + 20;
  pair.review(entry.scene);
  assert.throws(() => saveWorkspace(pair), { key: 'error.severalBodies' });
});

test('reads the plate of Creality Print projects', () => {
  const area = '0x0,220x0,220x220,0x220';
  assert.deepEqual(readProject(edit(fixture('mini'), { settings: { printable_area: area } })).settings.bed, [220, 220]);
});

test('magnet gaps follow the pocket type, unless edited', () => {
  const magnet = createInsert('magnet-6x2');
  assert.deepEqual([magnet.mode, magnet.sideGap, magnet.topGap], ['bottom', 0.1, 0.4]);
  assert.deepEqual(changeMode(magnet, 'closed'), { mode: 'closed', sideGap: 0.15, topGap: 0.4 });
  assert.deepEqual(changeMode(createInsert('magnet-6x2', { mode: 'closed' }), 'top'), {
    mode: 'top',
    sideGap: 0.1,
    topGap: 0.2,
  });
  assert.deepEqual(changeMode({ ...magnet, sideGap: 0.3 }, 'closed'), { mode: 'closed', sideGap: 0.3, topGap: 0.4 });
  const tag = createInsert('nfc-25');
  assert.deepEqual(changeMode(tag, 'top'), { mode: 'top', sideGap: tag.sideGap, topGap: tag.topGap });
});

test('preset ids are unique', () => {
  assert.equal(new Set(PRESETS.map(({ id }) => id)).size, PRESETS.length);
});
