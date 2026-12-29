import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyseGcode } from './gcode.js';

const CANDIDATES = [
  process.env.BAMBU_STUDIO,
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Bambu Studio', 'bambu-studio.exe'),
  '/Applications/BambuStudio.app/Contents/MacOS/BambuStudio',
];

export const findBambu = () => CANDIDATES.find((file) => file && existsSync(file)) ?? null;

export function openInBambu(file) {
  const child = spawn(findBambu(), [file], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

export const runBambu = (args, cwd, timeout) =>
  new Promise((resolve) => {
    const child = spawn(findBambu(), ['--debug', '1', ...args], { cwd, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ timedOut: true });
    }, timeout);
    const finish = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    child.on('error', (error) => finish({ error: error.message }));
    child.on('exit', (code) => finish({ code }));
  });

/** Slices a project in a temporary folder and checks its pockets and pauses in the G-code. */
export async function checkProject(file, { plate, targets }, timeout = 180_000) {
  if (!findBambu()) return { status: 'noBambu' };
  const folder = await mkdtemp(path.join(tmpdir(), 'inlayer-'));
  try {
    const run = await runBambu(
      ['--slice', String(plate), '--outputdir', folder.replaceAll('\\', '/'), file],
      folder,
      timeout,
    );
    if (run.timedOut) return { status: 'timeout' };
    const gcode = path.join(folder, `plate_${plate}.gcode`);
    if (!existsSync(gcode)) return { status: 'notSliced', detail: (await slicerMessage(folder)) || run.error || '' };
    const report = analyseGcode(await readFile(gcode, 'latin1'), targets);
    const problems = report.pockets.flatMap((pocket, i) => findProblems(pocket, targets[i], report.pauses));
    return { status: problems.length ? 'problems' : 'ok', problems, ...report };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function slicerMessage(folder) {
  try {
    return JSON.parse(await readFile(path.join(folder, 'result.json'), 'utf8')).error_string;
  } catch {
    return '';
  }
}

function findProblems({ filament, layers, covered }, { name, mode, pauseZ, cavity }, pauses) {
  const problems = [];
  if (filament > 0.01) problems.push({ key: 'check.filled', name, value: filament });
  if (!layers) problems.push({ key: 'check.missing', name });
  if (mode === 'closed' && !pauses.some(({ z }) => Math.abs(z - pauseZ) < 0.01)) {
    problems.push({ key: 'check.noPause', name, value: pauseZ });
  }
  if (mode !== 'top' && !cavity && layers && !covered) problems.push({ key: 'check.uncovered', name });
  return problems;
}
