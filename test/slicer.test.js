// End-to-end checks: Bambu Studio slices each case and the G-code must show empty pockets and pauses in place.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { placedVolumes } from '../public/js/core/material.js';
import { createInsert } from '../public/js/core/presets.js';
import { readProject } from '../public/js/core/project.js';
import { checkProject, findBambu, runBambu } from '../server/bambu.js';
import { analyseGcode } from '../server/gcode.js';
import {
  a1MiniProfiles,
  addPauses,
  addTo,
  asciiStl,
  binaryStl,
  box,
  carve,
  edit,
  embed,
  example,
  examples,
  fixture,
  MAGNET,
  NUT,
  onTwoPlates,
  openWorkspace,
  saveWorkspace,
  withoutPauses,
} from './helpers.js';

const suite = { concurrency: 4, skip: findBambu() ? false : 'Bambu Studio is not installed' };

async function inTemporaryFolder(run) {
  const folder = await mkdtemp(path.join(tmpdir(), 'inlayer-test-'));
  try {
    return await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function transformed(archive, degrees, scaleX, scaleY) {
  const cos = Math.cos((degrees * Math.PI) / 180);
  const sin = Math.sin((degrees * Math.PI) / 180);
  const matrix = [cos * scaleX, sin * scaleX, 0, -sin * scaleY, cos * scaleY, 0, 0, 0, 1, 90, 90, 0];
  const text = matrix.map((value) => value.toFixed(9)).join(' ');
  return edit(archive, { model: (xml) => xml.replace(/(<item [^>]*transform=")[^"]*"/, `$1${text}"`) });
}

const withSupports = (archive, type = 'normal(auto)') =>
  edit(archive, {
    settings: {
      enable_support: '1',
      support_type: type,
      support_threshold_angle: '40',
      support_on_build_plate_only: '0',
    },
  });

async function assertSlicesWell({ bytes, check, pauses }) {
  await inTemporaryFolder(async (folder) => {
    const file = path.join(folder, 'project.3mf');
    await writeFile(file, bytes);
    const report = await checkProject(file, check, 50_000);
    assert.equal(report.status, 'ok', JSON.stringify(report));
    assert.deepEqual(
      report.pauses.map(({ layer }) => layer),
      pauses,
    );
    for (const { nearest } of report.pockets) assert.ok(nearest > 0.05);
  });
}

describe('projects', suite, () => {
  const block = { name: 'block', shape: 'rect', w: 20, d: 10, h: 2 };
  const thinNut = { ...NUT, h: 1.6 };
  const cases = {
    'tag in a miniature': () => embed(fixture('mini'), {}),
    'thin layers': () => embed(edit(fixture('mini'), { settings: { layer_height: '0.08' } }), {}),
    'normal supports': () => embed(withSupports(fixture('mini')), {}),
    'tree supports': () => embed(withSupports(fixture('mini'), 'tree(auto)'), {}),
    'two colours': () => embed(fixture('mini-two-colours'), {}),
    'small tag near the top': () => embed(fixture('mini'), { w: 8, h: 0.4, from: 'top' }),
    'rotated, scaled and mirrored object': () => embed(transformed(fixture('keychain'), 33, 1.1, -0.95), {}),
    'second plate': () => embed(onTwoPlates(fixture('mini')), {}, { instance: 1 }),
    'rotated rectangle': () => embed(fixture('keychain'), { ...block, rot: 30 }),
    'rotated rectangle in a mirrored object': () =>
      embed(transformed(fixture('keychain'), -20, 1.05, -1.1), { ...block, rot: 45 }),
    'nut with a hole below': () => embed(fixture('keychain'), thinNut),
    'nut with a through hole': () => embed(fixture('keychain'), { ...thinNut, boreDirection: 'both' }),
    'magnet from below': () => embed(fixture('keychain'), MAGNET),
    'magnet from below, with supports': () => embed(withSupports(fixture('keychain')), MAGNET),
    'magnet from above': () => embed(fixture('mini'), { ...MAGNET, mode: 'top' }),
    'only the pause': () => addPauses(withoutPauses(embed(fixture('mini'), {}).bytes)),
    'only the pauses, with supports': () =>
      addPauses(withoutPauses(embed(withSupports(fixture('keychain')), [{ w: 12 }, { ...NUT, h: 2 }]).bytes)),
    'tag, two magnets and a nut': () =>
      embed(fixture('keychain'), [{}, MAGNET, { ...MAGNET, h: 1.4, mode: 'closed' }, { ...NUT, h: 2 }]),
  };
  for (const [name, build] of Object.entries(cases)) test(name, () => assertSlicesWell(build()));
});

describe('several plates', suite, () => {
  const everyPlate = (workspace) =>
    inTemporaryFolder(async (folder) => {
      const file = path.join(folder, 'project.3mf');
      await writeFile(file, saveWorkspace(workspace).bytes);
      const checks = workspace.plates.map(async ({ id }, i) => {
        const report = await checkProject(
          file,
          { plate: i + 1, targets: workspace.checkTargets(id, () => 'insert') },
          50_000,
        );
        assert.equal(report.status, 'ok', `plate ${id}: ${JSON.stringify(report)}`);
        return report.pauses.length;
      });
      return Promise.all(checks);
    });

  test('different objects', async () => {
    const workspace = openWorkspace(fixture('two-plates'));
    for (const { id } of workspace.plates) {
      for (const { scene } of workspace.objectsOn(id)) workspace.fill(scene, workspace.waiting(scene));
    }
    addTo(workspace, workspace.plates[1].copies[0], createInsert('nut-m3', { h: 1.6 }));
    assert.deepEqual(await everyPlate(workspace), [1, 3]);
  });

  test('copies of an object', async () => {
    const workspace = openWorkspace(onTwoPlates(fixture('keychain')));
    addTo(workspace, workspace.plates[0].copies[0], createInsert('magnet-10x5x2', { mode: 'closed', rot: 30 }));
    workspace.showPlate(2);
    assert.deepEqual(await everyPlate(workspace), [1, 1]);
  });
});

describe('examples', suite, () => {
  for (const { id, inserts, below, above } of examples) {
    test(id, async () => {
      const result = embed(
        example(id),
        inserts.map(({ preset, x, y, floorLayer }) => ({
          name: preset,
          ...createInsert(preset, { x, y, floorLayer }),
        })),
      );
      const [{ size }] = result.entries;
      assert.ok(Math.abs(size.below - below) < 0.03 && Math.abs(size.above - above) < 0.03);
      for (const { level } of result.entries) assert.equal(level, 'ok');
      await assertSlicesWell(result);
    });
  }
});

// Slicers repair STL files on import: the pockets must survive.
describe('STL files', suite, () => {
  const slab = (height = 5) => binaryStl(box(0, 0, 0, 50, 35, height));
  const miniature = () => {
    const project = readProject(fixture('mini'));
    const [{ positions, index }] = placedVolumes(project, project.instances[0], 'normal_part');
    const corners = Array.from(index, (i) => [...positions.subarray(i * 3, i * 3 + 3)]);
    return binaryStl(Array.from({ length: corners.length / 3 }, (_, i) => corners.slice(i * 3, i * 3 + 3)));
  };
  const cases = {
    'closed tag': () => carve(slab(), {}),
    'upright part turned flat': () => carve(asciiStl(box(0, 0, 0, 40, 5, 35)), {}, { turns: ['x'] }),
    miniature: () => carve(miniature(), {}),
    'magnet from below': () => carve(slab(), MAGNET),
    'magnet from above': () => carve(slab(), { ...MAGNET, mode: 'top' }),
    'nut with a hole below': () => carve(slab(), NUT),
    'nut with a through hole': () => carve(slab(), { ...NUT, boreDirection: 'both' }),
    'four inserts': () => carve(slab(6), [{}, MAGNET, { ...MAGNET, mode: 'top' }, NUT]),
  };
  for (const [name, build] of Object.entries(cases)) {
    test(name, () =>
      inTemporaryFolder(async (folder) => {
        const { bytes, targets } = build();
        const profiles = Object.entries(a1MiniProfiles());
        await Promise.all(
          profiles.map(([file, profile]) => writeFile(path.join(folder, file), JSON.stringify(profile))),
        );
        await writeFile(path.join(folder, 'part.stl'), bytes);
        const settings = ['--load-settings', 'machine.json;process.json', '--load-filaments', 'filament.json'];
        const output = ['--arrange', '0', '--slice', '0', '--outputdir', folder.replaceAll('\\', '/')];
        await runBambu([...settings, ...output, 'part.stl'], folder, 40_000);
        const { pockets } = analyseGcode(await readFile(path.join(folder, 'plate_1.gcode'), 'latin1'), targets);
        pockets.forEach(({ filament, layers, covered }, i) => {
          assert.ok(filament < 0.01, `${filament} mm of filament in ${targets[i].name}`);
          assert.ok(layers > 0);
          assert.ok(covered || targets[i].mode === 'top');
        });
      }),
    );
  }
});
