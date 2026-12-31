import { fillCavity } from './core/cavities.js';
import { embedInserts } from './core/embed.js';
import { UserError } from './core/errors.js';
import { findSpot, nearestSpot } from './core/placement.js';
import { carveModel } from './core/model.js';
import { pocketNeeds, RECOMMENDED } from './core/pocket.js';
import { changeMode, createInsert } from './core/presets.js';
import { readProject } from './core/project.js';
import { carveStl, readStl } from './core/stl.js';
import { toCopy, Workspace } from './core/workspace.js';
import { chooseLanguage, detectLanguage, formatLength, formatNumber, language, t } from './i18n/index.js';
import { byId, saveFile } from './ui/dom.js';
import { exampleCard, exampleFileName, exampleInserts } from './ui/examples.js';
import { insertName, plateName } from './ui/labels.js';
import { FIELDS, isProjectField, renderOverview, renderPanel, showField, showOutcome } from './ui/panel.js';

const MAX_AUTO_MOVE = 6;
const REDRAW_INTERVAL = 250;

/** `scene` is the object being edited. `selected` is null while the next insert, `draft`, is waiting for a place. */
const state = {
  workspace: null,
  fileName: '',
  plate: null,
  scene: null,
  selected: null,
  draft: createInsert('nfc-25'),
  message: null,
  isReading: false,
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
      onSelect: (insert) => select(state.workspace.entries.find((entry) => entry.insert === insert)),
      onFound: ({ scene, cavity }) => usePockets([{ scene, cavities: [cavity] }]),
      onMove({ x, y, z }) {
        const { insert } = state.selected;
        moveTo(insert, x, y);
        if (insert.mode === 'closed') insert.floorLayer = state.scene.grid.index(z - insert.h / 2);
        update();
      },
    });
  } catch {
    throw new UserError('error.webgl');
  }
}

const currentInsert = () => state.selected?.insert ?? state.draft;
const ownEntries = () => state.workspace.entriesOf(state.scene);
const otherPockets = () =>
  ownEntries()
    .filter((entry) => entry !== state.selected)
    .map(({ pocket }) => pocket);

function useAllowedMode(insert) {
  const { allowedModes } = state.scene;
  if (allowedModes.length && !allowedModes.includes(insert.mode)) {
    Object.assign(insert, changeMode(insert, allowedModes[0]));
  }
}

function moveTo(insert, x, y) {
  const { bounds } = state.scene.material;
  insert.x = Math.min(bounds[3], Math.max(bounds[0], x));
  insert.y = Math.min(bounds[4], Math.max(bounds[1], y));
}

function update(message = null) {
  state.message = message;
  state.savedFile = null;
  showOutcome('');
  state.workspace.review(state.scene);
  drawInserts();
  render();
}

/** Inserts and pockets of the whole plate. The other copies of an object show its inserts too. */
function drawInserts() {
  const { workspace, plate, selected } = state;
  const entries = [];
  const echoes = [];
  const found = [];
  for (const { scene, copies } of workspace.objectsOn(plate)) {
    if (!scene) continue;
    const own = workspace.entriesOf(scene);
    entries.push(...own);
    for (const copy of copies) {
      const place = toCopy(scene.instance, copy);
      if (copy !== scene.instance) {
        for (const { insert, pocket } of own) {
          const { x, y, rot } = place({ ...pocket, rot: insert.rot });
          echoes.push({ insert, x, y, turn: rot - insert.rot });
        }
      }
      for (const cavity of workspace.waiting(scene)) {
        const z = scene.grid.top(cavity.floorLayer);
        found.push({ scene, cavity, z, shape: { ...cavity, ...place(cavity) } });
      }
    }
  }
  viewer.updateInserts(entries, selected, echoes);
  viewer.showCavities(found);
}

function hintKey() {
  const { workspace, plate, selected } = state;
  if (selected) return selected.insert.cavity ? 'view.hintCavity' : 'view.hintMove';
  if (ownEntries().length) return 'view.hintNext';
  return workspace.summary(plate).waiting ? 'view.hintFound' : 'view.hintPlace';
}

const viewState = () => ({ ...state, insert: currentInsert(), own: ownEntries() });

function render() {
  byId('hint').textContent = t(hintKey());
  renderPanel(viewState(), { onSelect: select, onPlate: openPlate });
}

/** What reading another object can change, leaving alone the fields being edited. */
function renderFindings() {
  byId('hint').textContent = t(hintKey());
  renderOverview(viewState(), { onPlate: openPlate });
}

function select(entry) {
  if (entry.scene !== state.scene) openObject(copyOnPlate(entry.scene), { keepView: true });
  state.selected = entry;
  update();
}

const copyOnPlate = ({ instance }) =>
  instance.plate === state.plate
    ? instance
    : state.workspace.objectsOn(state.plate).find(({ objectId }) => objectId === instance.objectId).copies[0];

/** Puts inserts in pockets of the model, given as { scene, cavities }. */
function usePockets(pockets) {
  const { workspace, plate } = state;
  const added = pockets.flatMap(({ scene, cavities }) => workspace.fill(scene, cavities));
  const isHere = ({ scene }) => workspace.objectsOn(plate).some((object) => object.scene === scene);
  const entry = added.find(({ scene }) => scene === state.scene) ?? added.find(isHere);
  if (entry) select(entry);
  else update();
  const filled = new Set(added.map(({ scene }) => scene));
  const plates = workspace.plates.filter(({ id }) => workspace.objectsOn(id).some(({ scene }) => filled.has(scene)));
  if (added.length > 1 && plates.length > 1) {
    update({ level: 'ok', text: t('cavity.added', { plates: plates.length }) });
  }
}

/** Waiting pockets of some plates, by object. */
function waitingOn(plates) {
  const { workspace } = state;
  const scenes = new Set(plates.flatMap(({ id }) => workspace.objectsOn(id).map(({ scene }) => scene)));
  return [...scenes].filter(Boolean).map((scene) => ({ scene, cavities: workspace.waiting(scene) }));
}

function addInsert(position) {
  state.selected = state.workspace.add(state.scene, { ...state.draft, ...position });
}

function setPosition({ x, y, floorLayer }) {
  if (state.selected) Object.assign(state.selected.insert, { x, y, floorLayer });
  else addInsert({ x, y, floorLayer });
}

/** Floor layer that keeps the recommended plastic between the clicked face and the pocket. */
function floorBelowClick(z, side, layers) {
  const { layer, firstLayer } = state.scene.grid;
  const layerAt = (height) => (height - firstLayer) / layer + 1;
  if (side === 'top') return Math.floor(layerAt(z - RECOMMENDED.skin) + 0.01) - layers;
  if (side === 'bottom') return Math.ceil(layerAt(z + RECOMMENDED.skin) - 0.01);
  return Math.round(layerAt(z) - layers / 2);
}

function placeAt({ x, y, z, side, instance }) {
  if (instance !== state.scene.instance) {
    // While an insert is being edited, a click on another object only moves there.
    const isEditing = state.selected !== null;
    openObject(instance, { keepView: true, keepDraft: !isEditing });
    if (isEditing || !viewer.enabled) return;
  }
  if (state.selected?.insert.cavity) return;
  const { grid, material } = state.scene;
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
  const { grid, material } = state.scene;
  const spot = findSpot(material, grid, pocketNeeds(currentInsert(), grid), { from, others: otherPockets() });
  if (spot) setPosition(spot);
  update(spot ? null : { text: t('position.noRoom'), level: 'bad' });
}

function fixPosition() {
  const { selected } = state;
  const { grid, material } = state.scene;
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
  const { workspace, selected } = state;
  if (selected) {
    keepSettings(selected.insert);
    workspace.remove(selected);
  }
  state.selected = ownEntries().at(-1) ?? null;
  update();
}

function changeInsert(changes) {
  Object.assign(currentInsert(), changes);
  useAllowedMode(currentInsert());
  update();
}

function onFieldInput(id) {
  const text = byId(id).value.trim().replace(',', '.');
  const value = Number(text);
  const [min, max] = FIELDS[id];
  const isValid = text !== '' && value >= min && value <= max;
  byId(id).setAttribute('aria-invalid', String(!isValid));
  if (!isValid) return;
  if (isProjectField(id)) {
    state.workspace.setLayers(id, value);
    if (!state.workspace.entries.includes(state.selected)) state.selected = null;
  } else currentInsert()[id] = value;
  update();
}

function onFieldLeave(id) {
  if (!state.workspace) return;
  showField(id, isProjectField(id) ? state.workspace.project.settings[id] : currentInsert()[id]);
}

/** Moves to an object. Inserts already placed stay, and the last one of the object is selected. */
function openObject(instance, { keepView = false, keepDraft = false } = {}) {
  const { workspace } = state;
  const isNewPlate = instance.plate !== state.plate;
  if (isNewPlate) workspace.showPlate(instance.plate);
  Object.assign(state, { plate: instance.plate, scene: workspace.open(instance) });
  state.selected = keepDraft ? null : (ownEntries().at(-1) ?? null);
  useAllowedMode(state.draft);
  viewer.enabled = state.scene.allowedModes.length > 0;
  byId('work').hidden = !viewer.enabled;
  byId('hint').hidden = !viewer.enabled;
  viewer.showPlate(workspace.project, instance);
  update();
  if (!keepView) viewer.look('iso');
}

function openPlate(id) {
  const { workspace, plate } = state;
  if (id === plate) return;
  openObject(workspace.plates.find((item) => item.id === id).copies[0]);
  byId('panel-body').scrollTop = 0;
}

/** Looks at the rest of the project little by little, so the page stays responsive. */
async function readOtherObjects() {
  const { workspace } = state;
  const rest = workspace.unread();
  state.isReading = rest.length > 0;
  if (rest.length) renderFindings();
  let drawn = performance.now();
  for (const [i, instance] of rest.entries()) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (state.workspace !== workspace) return;
    workspace.read(instance);
    state.isReading = i < rest.length - 1;
    // Projects can have hundreds of objects, so the page is not drawn again for each one.
    if (state.isReading && performance.now() - drawn < REDRAW_INTERVAL) continue;
    drawn = performance.now();
    drawInserts();
    renderFindings();
  }
}

function showHome(error = '') {
  state.workspace = null;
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
    Object.assign(state, { workspace: new Workspace(project), fileName: name, plate: undefined, selected: null });
    byId('file-name').textContent = name;
    byId('file-name').title = name;
    for (const id of ['panel', 'view-tools']) byId(id).hidden = false;
    byId('panel-body').scrollTop = 0;
    if (example) state.draft = createInsert(example.inserts[0].preset);
    openObject(project.instances.find(({ plate }) => plate !== null) ?? project.instances[0]);
    if (example) {
      [state.selected] = exampleInserts(example).map((insert) => state.workspace.add(state.scene, insert));
      update();
    }
    byId('view').focus({ preventScroll: true });
    readOtherObjects();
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
  } else if (state.workspace) {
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
  const { workspace, scene, fileName } = state;
  const { project, entries } = workspace;
  const withNames = (list) => list.map((entry) => ({ ...entry, name: insertName(entry.insert) }));
  const suffix = entries.every(({ insert }) => insert.cavity) ? 'output.paused' : 'output.suffix';
  const base = `${fileName.replace(/\.(3mf|stl)$/i, '')} ${t(suffix)}`;
  if (project.kind === '3mf') {
    const groups = workspace.groups().map((group) => ({ ...group, entries: withNames(group.entries) }));
    return { name: `${base}.3mf`, ...embedInserts(project, groups) };
  }

  const isStl = project.kind === 'stl';
  const { bytes, pauses } = isStl
    ? carveStl(project, scene.material, entries)
    : carveModel(project, workspace.groups());
  // These files cannot hold the pause, so its layer goes in the name.
  const pause = pauses.length ? ` - ${t('output.pause', { layers: pauses.join(' + ') })}` : '';
  const layer = pauses.length ? ` (${formatLength(scene.grid.layer, 2)})` : '';
  return { name: `${base}${pause}${layer}${isStl ? '.stl' : '.3mf'}`, bytes };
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
  const { workspace } = state;
  const file = await saveOnServer();
  const plates = workspace.plates.filter(({ id }) => workspace.summary(id).inserts);
  for (const { id } of plates) {
    const index = workspace.project.plates.findIndex((plate) => plate.id === id) + 1;
    const check = { plate: index, targets: workspace.checkTargets(id, insertName) };
    const report = await callServer('check', JSON.stringify({ file, check }));
    if (report.status === 'ok') continue;
    const lines = report.problems?.length
      ? report.problems.map(({ key, name, value = 0 }) => t(key, { name, value: formatNumber(value) }))
      : [t(`check.${report.status}`, report)];
    if (plates.length > 1) lines.unshift(`${plateName(plates.find((plate) => plate.id === id))}:`);
    showOutcome(lines.join(' '), report.status === 'problems' ? 'bad' : 'warn');
    return;
  }
  showOutcome(t('check.ok'), 'ok');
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
  if (state.workspace) update();
}

function onKeyDown(event) {
  const { workspace, selected } = state;
  if (event.key === 'Escape' && workspace && !selected && ownEntries().length) {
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
  onChange('object', (id) => {
    const { copies } = state.workspace.objectsOn(state.plate).find(({ objectId }) => objectId === id);
    openObject(copies[0], { keepView: true });
  });

  onClick('use-cavities', () => usePockets(waitingOn(state.workspace.plates)));
  onClick('use-cavities-here', () => usePockets(waitingOn([{ id: state.plate }])));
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
      const { instance } = state.workspace.turn(state.scene, axis);
      openObject(instance);
    });
  }

  onClick('place-bottom', () => placeAutomatically('bottom'));
  onClick('place-top', () => placeAutomatically('top'));
  onClick('floor-up', () => changeFloor(currentInsert().floorLayer + 1));
  onClick('floor-down', () => changeFloor(currentInsert().floorLayer - 1));
  byId('floor').addEventListener('input', () => changeFloor(Number(byId('floor').value)));
  byId('opacity').addEventListener('input', () => viewer.setOpacity(Number(byId('opacity').value)));
  for (const button of document.querySelectorAll('[data-look]')) {
    button.addEventListener('click', () => viewer.look(button.dataset.look));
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
  if (state.workspace) render();
}

detectLanguage();
translate();
listen();
loadExamples();
detectServer();
