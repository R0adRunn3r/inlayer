import { fillCavity, findCavities } from './core/cavities.js';
import { embedInserts } from './core/embed.js';
import { UserError } from './core/errors.js';
import { buildMaterial } from './core/material.js';
import { findSpot, nearestSpot } from './core/placement.js';
import { highestFloor, pocketNeeds, RECOMMENDED, resolvePocket, reviewInsert } from './core/pocket.js';
import { changeMode, createInsert } from './core/presets.js';
import { layerGrid, pauseHeights, plateOrigin, readProject, restrictions } from './core/project.js';
import { carveStl, readStl, turnModel } from './core/stl.js';
import { chooseLanguage, detectLanguage, formatLength, formatNumber, language, t } from './i18n/index.js';
import { byId, saveFile } from './ui/dom.js';
import { exampleCard, exampleFileName, exampleInserts } from './ui/examples.js';
import { insertName } from './ui/labels.js';
import { FIELDS, isProjectField, renderPanel, showField, showOutcome } from './ui/panel.js';

const POCKET_TYPES = ['closed', 'bottom', 'top'];
const MAX_AUTO_MOVE = 6;
const LOWEST_FLOOR = 2;

/** `selected` is null while the next insert, `draft`, is waiting for a place. */
const state = {
  project: null,
  fileName: '',
  instance: null,
  grid: null,
  material: null,
  limits: [],
  cavities: [],
  entries: [],
  selected: null,
  draft: createInsert('nfc-25'),
  message: null,
  savedFile: null,
  hasBambu: false,
};
let examples = [];

let viewer = null;

/** The 3D view is large and needs WebGL, so it loads with the first model. */
async function loadViewer() {
  if (viewer) return;
  const { Viewer } = await import('./ui/viewer.js');
  try {
    viewer = new Viewer(byId('view'), byId('scene'), {
      onPlace: placeAt,
      onSelect: select,
      onFound: useCavities,
      onMove({ x, y, z }) {
        const { insert } = state.selected;
        moveTo(insert, x, y);
        if (insert.mode === 'closed') insert.floorLayer = state.grid.index(z - insert.h / 2);
        update();
      },
    });
  } catch {
    throw new UserError('error.webgl');
  }
}

const currentInsert = () => state.selected?.insert ?? state.draft;
const otherPockets = () => state.entries.filter((entry) => entry !== state.selected).map(({ pocket }) => pocket);
const allowedModes = () => POCKET_TYPES.filter((mode) => !state.limits.some(({ rules }) => rules.includes(mode)));

function useAllowedMode(insert) {
  const allowed = allowedModes();
  if (allowed.length && !allowed.includes(insert.mode)) Object.assign(insert, changeMode(insert, allowed[0]));
}

function moveTo(insert, x, y) {
  const { bounds } = state.material;
  insert.x = Math.min(bounds[3], Math.max(bounds[0], x));
  insert.y = Math.min(bounds[4], Math.max(bounds[1], y));
}

function update(message = null) {
  const { entries, grid, material } = state;
  state.message = message;
  state.savedFile = null;
  showOutcome('');
  for (const entry of entries) {
    const { insert } = entry;
    if (!insert.cavity) {
      const highest = highestFloor(insert, grid, material);
      insert.floorLayer = Math.min(highest, Math.max(LOWEST_FLOOR, insert.floorLayer ?? LOWEST_FLOOR));
    }
    entry.pocket = resolvePocket(insert, grid, material);
  }
  for (const entry of entries) Object.assign(entry, reviewInsert(entry, entries, material, grid));
  viewer.updateInserts(entries, state.selected);
  viewer.showCavities(waitingCavities().map((cavity) => ({ cavity, z: grid.top(cavity.floorLayer) })));
  render();
}

function hintKey() {
  if (state.selected) return state.selected.insert.cavity ? 'view.hintCavity' : 'view.hintMove';
  if (state.entries.length) return 'view.hintNext';
  return waitingCavities().length ? 'view.hintFound' : 'view.hintPlace';
}

function render() {
  byId('hint').textContent = t(hintKey());
  const view = { ...state, insert: currentInsert(), allowedModes: allowedModes(), waiting: waitingCavities() };
  renderPanel(view, select);
}

/** Closed pockets the model already has. `isPaused` tells whether the project stops in time to fill them. */
function readCavities() {
  const { project, instance, material, grid } = state;
  if (!allowedModes().includes('closed')) return [];
  const pauses = pauseHeights(project, instance.plate);
  const cavities = findCavities(material, grid).sort((a, b) => a.pauseLayer - b.pauseLayer);
  return cavities.map((cavity) => {
    const lid = grid.top(cavity.pauseLayer);
    return { ...cavity, isPaused: pauses.some((z) => z < lid + 0.01 && z > lid - grid.layer - 0.01) };
  });
}

const waitingCavities = () =>
  state.cavities.filter((cavity) => !cavity.isPaused && !state.entries.some(({ insert }) => insert.cavity === cavity));

function useCavities() {
  const added = waitingCavities().map((cavity) => ({ insert: fillCavity(cavity) }));
  state.entries.push(...added);
  [state.selected] = added;
  update();
}

function select(insert) {
  state.selected = state.entries.find((entry) => entry.insert === insert);
  update();
}

function addInsert(position) {
  const entry = { insert: { ...state.draft, ...position } };
  state.entries.push(entry);
  state.selected = entry;
}

function setPosition({ x, y, floorLayer }) {
  if (state.selected) Object.assign(state.selected.insert, { x, y, floorLayer });
  else addInsert({ x, y, floorLayer });
}

/** Floor layer that keeps the recommended plastic between the clicked face and the pocket. */
function floorBelowClick(z, side, layers) {
  const { layer, firstLayer } = state.grid;
  const layerAt = (height) => (height - firstLayer) / layer + 1;
  if (side === 'top') return Math.floor(layerAt(z - RECOMMENDED.skin) + 0.01) - layers;
  if (side === 'bottom') return Math.ceil(layerAt(z + RECOMMENDED.skin) - 0.01);
  return Math.round(layerAt(z) - layers / 2);
}

function placeAt({ x, y, z, side, instance }) {
  if (state.selected?.insert.cavity) return;
  if (instance !== state.instance) {
    openObject(instance, { keepView: true });
    if (!viewer.enabled) return;
  }
  const { grid, material } = state;
  const needs = pocketNeeds(currentInsert(), grid);
  setPosition({ x, y, floorLayer: floorBelowClick(z, side, needs.layers) });
  update();
  if (state.selected.level !== 'bad') return;

  const { insert } = state.selected;
  const spot = nearestSpot(material, grid, needs, insert, otherPockets());
  if (!spot || spot.distance > needs.footprint.outerRadius + MAX_AUTO_MOVE) return;
  setPosition(spot);
  const distance = formatLength(spot.distance, 0);
  update(spot.distance > 0.5 ? { text: t('fit.moved', { distance }), level: state.selected.level } : null);
}

function placeAutomatically(from) {
  const { grid, material } = state;
  const spot = findSpot(material, grid, pocketNeeds(currentInsert(), grid), { from, others: otherPockets() });
  if (spot) setPosition(spot);
  update(spot ? null : { text: t('position.noRoom'), level: 'bad' });
}

function fixPosition() {
  const { grid, material, selected } = state;
  const spot = nearestSpot(material, grid, pocketNeeds(selected.insert, grid), selected.insert, otherPockets());
  if (spot) {
    setPosition(spot);
    update();
  } else {
    byId('fix').textContent = t('position.noFix');
    byId('fix').disabled = true;
  }
}

function startAnother() {
  keepSettings(state.selected.insert);
  state.selected = null;
  update();
}

/** The next insert starts out like this one. */
function keepSettings({ x, y, floorLayer, ...settings }) {
  if (!settings.cavity) state.draft = settings;
}

function removeCurrent() {
  const { entries, selected } = state;
  if (selected) {
    keepSettings(selected.insert);
    entries.splice(entries.indexOf(selected), 1);
  }
  state.selected = entries.at(-1) ?? null;
  update();
}

function changeInsert(changes) {
  Object.assign(currentInsert(), changes);
  useAllowedMode(currentInsert());
  update();
}

function changeLayers(id, value) {
  const { project, instance, entries, grid } = state;
  project.settings[id] = value;
  state.grid = layerGrid(project, instance);
  state.cavities = readCavities();
  const sameCavity = ({ x, y, floorLayer }) =>
    state.cavities.find((cavity) => {
      const climb = Math.abs(state.grid.top(cavity.floorLayer) - grid.top(floorLayer));
      return Math.hypot(cavity.x - x, cavity.y - y) < 0.5 && climb <= grid.layer + state.grid.layer;
    });
  for (const { insert } of entries) {
    if (insert.cavity) {
      const cavity = sameCavity(insert.cavity);
      Object.assign(insert, cavity ? fillCavity(cavity, insert.preset) : { cavity });
    } else insert.floorLayer = state.grid.index(grid.top(insert.floorLayer));
  }
  state.entries = entries.filter(({ insert }) => insert.cavity !== undefined || !('cavity' in insert));
  if (!state.entries.includes(state.selected)) state.selected = null;
}

function onFieldInput(id) {
  const text = byId(id).value.trim().replace(',', '.');
  const value = Number(text);
  const [min, max] = FIELDS[id];
  const isValid = text !== '' && value >= min && value <= max;
  byId(id).setAttribute('aria-invalid', String(!isValid));
  if (!isValid) return;
  if (isProjectField(id)) changeLayers(id, value);
  else currentInsert()[id] = value;
  update();
}

function onFieldLeave(id) {
  if (state.project) showField(id, isProjectField(id) ? state.project.settings[id] : currentInsert()[id]);
}

function openObject(instance, { keepView = false } = {}) {
  const { project } = state;
  const material = buildMaterial(project, instance);
  const limits = restrictions(project, instance);
  if (Math.abs(material.bounds[2]) > 0.05) limits.push({ key: 'limit.floating', rules: POCKET_TYPES });
  Object.assign(state, { instance, material, limits, grid: layerGrid(project, instance), entries: [], selected: null });
  state.cavities = readCavities();
  useAllowedMode(state.draft);
  viewer.enabled = allowedModes().length > 0;
  byId('work').hidden = !viewer.enabled;
  byId('hint').hidden = !viewer.enabled;
  renderPickers();
  viewer.showPlate(project, instance);
  update();
  if (!keepView) viewer.look('iso', material.bounds);
}

function renderPickers() {
  const { project, instance, limits } = state;
  const limit = limits.find(({ rules }) => rules.length === POCKET_TYPES.length) ?? limits[0];
  byId('limit').hidden = !limit;
  byId('limit').textContent = limit ? t(limit.key) : '';

  const plates = project.plates.filter(({ id }) => project.instances.some(({ plate }) => plate === id));
  byId('plate-row').hidden = plates.length < 2;
  byId('plate').replaceChildren(
    ...plates.map(({ id, name }) => new Option(name || `${t('file.plate')} ${id}`, id, false, id === instance.plate)),
  );
  const onPlate = project.instances.filter(({ plate }) => plate === instance.plate);
  byId('object-row').hidden = onPlate.length < 2;
  byId('object').replaceChildren(
    ...onPlate.map((item) => {
      const name = project.objects.get(item.objectId).name.replace(/\.(stl|step|stp|obj|3mf)$/i, '');
      const label = item.copy ? `${name} (${t('file.copy', { number: item.copy + 1 })})` : name;
      return new Option(label, project.instances.indexOf(item), false, item === instance);
    }),
  );
}

function showHome(error = '') {
  state.project = null;
  if (viewer) {
    viewer.enabled = false;
    viewer.clear();
  }
  for (const id of ['panel', 'view-tools', 'hint']) byId(id).hidden = true;
  byId('home').hidden = false;
  showHomeError(error);
}

function showHomeError(text) {
  byId('home-error').hidden = !text;
  byId('home-error').textContent = text;
}

async function openBytes(bytes, name, example) {
  byId('home').hidden = true;
  byId('loading').hidden = false;
  // Reading blocks the page: this lets the message appear first.
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    const project = /\.stl$/i.test(name) ? readStl(bytes, name) : readProject(bytes);
    await loadViewer();
    viewer.clear();
    Object.assign(state, { project, fileName: name });
    byId('file-name').textContent = name;
    byId('file-name').title = name;
    for (const id of ['panel', 'view-tools']) byId(id).hidden = false;
    byId('panel-body').scrollTop = 0;
    if (example) state.draft = createInsert(example.inserts[0].preset);
    openObject(project.instances.find(({ plate }) => plate !== null) ?? project.instances[0]);
    if (example) {
      state.entries = exampleInserts(example).map((insert) => ({ insert }));
      [state.selected] = state.entries;
      update();
    }
    byId('view').focus({ preventScroll: true });
  } catch (error) {
    if (!(error instanceof UserError)) console.error(error);
    showHome(error instanceof UserError ? t(error.key, error.vars) : t('error.unreadable'));
  } finally {
    byId('loading').hidden = true;
  }
}

async function openFile(file) {
  if (!file) return;
  if (/\.(3mf|stl)$/i.test(file.name)) {
    await openBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  } else if (state.project) {
    byId('actions').hidden = false;
    showOutcome(t('error.fileType'), 'bad');
  } else {
    showHomeError(t('error.fileType'));
  }
}

async function openExample(example) {
  try {
    const response = await fetch(`examples/${example.id}.3mf`);
    if (!response.ok) throw new Error(response.statusText);
    await openBytes(new Uint8Array(await response.arrayBuffer()), `${exampleFileName(example)}.3mf`, example);
  } catch {
    showHomeError(t('error.example'));
  }
}

function buildOutput() {
  const { project, instance, material, grid, entries, fileName } = state;
  const named = entries.map((entry) => ({ ...entry, name: insertName(entry.insert) }));
  const suffix = entries.every(({ insert }) => insert.cavity) ? 'output.paused' : 'output.suffix';
  const base = `${fileName.replace(/\.(3mf|stl)$/i, '')} ${t(suffix)}`;
  if (project.kind === '3mf') return { name: `${base}.3mf`, ...embedInserts(project, instance, named) };

  const { bytes, pauses } = carveStl(project, material, named);
  // An STL cannot hold the pause, so its layer goes in the file name.
  const pause = pauses.length ? ` - ${t('output.pause', { layers: pauses.join(' + ') })}` : '';
  const layer = pauses.length ? ` (${formatLength(grid.layer, 2)})` : '';
  return { name: `${base}${pause}${layer}.stl`, bytes };
}

function download() {
  const { name, bytes } = buildOutput();
  saveFile(name, bytes);
  showOutcome(t('action.downloaded', { file: name }));
}

async function callServer(path, body) {
  let response;
  try {
    response = await fetch(`api/${path}`, { method: 'POST', body, headers: { 'x-inlayer': '1' } });
  } catch {
    throw new UserError('error.server');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

async function saveOnServer() {
  if (!state.savedFile) {
    const { name, bytes } = buildOutput();
    const { file } = await callServer(`save?name=${encodeURIComponent(name)}`, bytes);
    state.savedFile = file;
  }
  return state.savedFile;
}

async function openInBambu() {
  const file = await saveOnServer();
  await callServer('open', JSON.stringify({ file }));
  showOutcome(t('action.opened', { file }));
}

async function checkGcode() {
  const { project, instance, entries, grid } = state;
  const [originX, originY] = plateOrigin(project, instance.plate);
  const targets = entries.map(({ insert, pocket: { x, y, z0, z1, pauseLayer } }) => ({
    ...insert,
    name: insertName(insert),
    x: x - originX,
    y: y - originY,
    z0,
    z1,
    pauseZ: pauseLayer && grid.top(pauseLayer),
    // The floor and the walls of a pocket of the model may have any shape: only the room for the insert counts.
    ...(insert.cavity && { cavity: true, sideGap: -0.3, z0: (z0 + z1) / 2 }),
  }));
  const plate = project.plates.findIndex(({ id }) => id === instance.plate) + 1;
  const file = await saveOnServer();
  const report = await callServer('check', JSON.stringify({ file, check: { plate, targets } }));
  if (report.status === 'problems') {
    const lines = report.problems.map(({ key, name, value = 0 }) => t(key, { name, value: formatNumber(value) }));
    showOutcome(lines.join(' '), 'bad');
  } else {
    showOutcome(t(`check.${report.status}`, report), report.status === 'ok' ? 'ok' : 'warn');
  }
}

async function run(id, action) {
  const button = byId(id);
  const label = button.textContent;
  const buttons = byId('actions').querySelectorAll('button');
  for (const item of buttons) item.disabled = true;
  button.textContent = t('action.working');
  await new Promise((resolve) => setTimeout(resolve, 20));
  try {
    await action();
  } catch (error) {
    if (!(error instanceof UserError)) console.error(error);
    showOutcome(error instanceof UserError ? t(error.key, error.vars) : error.message, 'bad');
  }
  button.textContent = label;
  for (const item of buttons) item.disabled = false;
}

function translate() {
  document.documentElement.lang = language();
  document.title = t('page.title');
  for (const node of document.querySelectorAll('[data-t]')) node.innerHTML = t(node.dataset.t);
  for (const node of document.querySelectorAll('[data-t-label]')) {
    const label = t(node.dataset.tLabel);
    node.setAttribute('aria-label', label);
    if (node.title) node.title = label;
  }
  for (const select of document.querySelectorAll('.language')) select.value = language();
  for (const group of ['keychains', 'objects']) {
    const cards = examples.filter((example) => example.group === group).map((e) => exampleCard(e, openExample));
    byId(group).replaceChildren(...cards);
  }
  if (!state.project) return;
  renderPickers();
  update();
}

function onKeyDown(event) {
  const { selected, entries } = state;
  if (event.key === 'Escape' && !selected && entries.length) {
    removeCurrent();
    return;
  }
  if (!selected || event.target !== byId('view')) return;
  const step = event.shiftKey ? 5 : 0.5;
  const move = {
    ArrowLeft: [-step, 0, 0],
    ArrowRight: [step, 0, 0],
    ArrowUp: [0, step, 0],
    ArrowDown: [0, -step, 0],
    PageUp: [0, 0, 1],
    PageDown: [0, 0, -1],
  }[event.key];
  if (!move && event.key !== 'Delete') return;
  event.preventDefault();
  if (!move) {
    removeCurrent();
    return;
  }
  const { insert } = selected;
  if (insert.cavity) return;
  moveTo(insert, insert.x + move[0], insert.y + move[1]);
  changeFloor(insert.floorLayer + move[2]);
}

function changeFloor(floorLayer) {
  state.selected.insert.floorLayer = floorLayer;
  update();
}

function listen() {
  const onClick = (id, action) => byId(id).addEventListener('click', action);
  const onChange = (id, action) => byId(id).addEventListener('change', () => action(byId(id).value));

  onClick('open-file', () => byId('file').click());
  onClick('open-another', () => byId('file').click());
  onClick('go-home', () => showHome());
  onChange('file', () => {
    openFile(byId('file').files[0]);
    byId('file').value = '';
  });
  addEventListener('dragover', (event) => {
    event.preventDefault();
    byId('view').classList.add('drop-target');
  });
  addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) byId('view').classList.remove('drop-target');
  });
  addEventListener('drop', (event) => {
    event.preventDefault();
    byId('view').classList.remove('drop-target');
    openFile(event.dataTransfer.files[0]);
  });
  addEventListener('keydown', onKeyDown);

  for (const select of document.querySelectorAll('.language')) {
    select.addEventListener('change', () => {
      chooseLanguage(select.value);
      translate();
    });
  }
  onChange('plate', (id) => openObject(state.project.instances.find(({ plate }) => plate === Number(id))));
  onChange('object', (index) => openObject(state.project.instances[index], { keepView: true }));

  onClick('use-cavities', useCavities);
  onClick('add', startAnother);
  onClick('remove', removeCurrent);
  onClick('fix', fixPosition);
  onChange('preset', (id) => {
    const { cavity, rot } = currentInsert();
    changeInsert(cavity ? fillCavity(cavity, id) : createInsert(id, { rot }));
  });
  onChange('shape', (shape) => changeInsert({ shape }));
  onChange('mode', (mode) => changeInsert(changeMode(currentInsert(), mode)));
  onChange('bore-direction', (boreDirection) => changeInsert({ boreDirection }));
  for (const id of Object.keys(FIELDS)) {
    byId(id).addEventListener('input', () => onFieldInput(id));
    byId(id).addEventListener('blur', () => onFieldLeave(id));
  }
  for (const axis of ['x', 'y']) {
    onClick(`turn-${axis}`, () => {
      turnModel(state.project, axis);
      openObject(state.instance);
    });
  }

  onClick('place-bottom', () => placeAutomatically('bottom'));
  onClick('place-top', () => placeAutomatically('top'));
  onClick('floor-up', () => changeFloor(currentInsert().floorLayer + 1));
  onClick('floor-down', () => changeFloor(currentInsert().floorLayer - 1));
  byId('floor').addEventListener('input', () => changeFloor(Number(byId('floor').value)));
  byId('opacity').addEventListener('input', () => viewer.setOpacity(Number(byId('opacity').value)));
  for (const button of document.querySelectorAll('[data-look]')) {
    button.addEventListener('click', () => viewer.look(button.dataset.look, state.material.bounds));
  }

  onClick('download', () => run('download', download));
  onClick('open-bambu', () => run('open-bambu', openInBambu));
  onClick('check', () => run('check', checkGcode));
}

async function loadExamples() {
  const response = await fetch('examples/index.json');
  if (!response.ok) {
    byId('examples').hidden = true;
    return;
  }
  examples = await response.json();
  translate();
}

/** The local server can open files in Bambu Studio. On the website there is only the download. */
async function detectServer() {
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return;
  const response = await fetch('api/status');
  if (!response.ok) return;
  state.hasBambu = (await response.json()).bambu;
  if (state.project) render();
}

detectLanguage();
translate();
listen();
loadExamples();
detectServer();
