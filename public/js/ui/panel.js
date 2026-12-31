import { fillCavity } from '../core/cavities.js';
import { PRESETS } from '../core/presets.js';
import { highestFloor } from '../core/pocket.js';
import { formatLength, formatNumber, t } from '../i18n/index.js';
import { byId, element } from './dom.js';
import { counted, insertName, insertNames, objectName, plateName } from './labels.js';
import { drawSection } from './section.js';

/** Number fields and their limits. The first two belong to the project, the others to an insert. */
export const FIELDS = {
  layer: [0.04, 1],
  firstLayer: [0.04, 1],
  w: [1, 200],
  d: [1, 200],
  h: [0.1, 100],
  rot: [-360, 360],
  sideGap: [0, 2],
  topGap: [0, 5],
  bore: [0.5, 50],
};
const DOWNLOAD = { '3mf': 'action.downloadProject', stl: 'action.downloadStl', model: 'action.downloadModel' };
const KINDS = ['nfc', 'magnet', 'nut', 'coin', 'custom'];
const SIZE_LABEL = { circle: 'insert.diameter', rect: 'insert.length', hex: 'insert.flats' };

export const isProjectField = (id) => id === 'layer' || id === 'firstLayer';

function setOptions(select, values, selected, label, isDisabled = () => false) {
  select.replaceChildren(
    ...values.map((value) => {
      const option = new Option(label(value), value, false, value === selected);
      option.disabled = isDisabled(value);
      return option;
    }),
  );
}

export function showField(id, value) {
  byId(id).value = formatNumber(value);
  byId(id).setAttribute('aria-invalid', 'false');
}

const thumbnails = new WeakMap();

/** The picture of a plate that Bambu Studio keeps in the project. */
function thumbnailOf({ project }, { id }) {
  const urls = thumbnails.get(project) ?? new Map();
  thumbnails.set(project, urls);
  const picture = project.files?.[`Metadata/plate_${id}.png`];
  if (picture && !urls.has(id)) urls.set(id, URL.createObjectURL(new Blob([picture], { type: 'image/png' })));
  return urls.get(id);
}

function plateStatus({ inserts, waiting, problems }) {
  if (problems) return ['bad', t('plates.problem')];
  if (waiting && inserts) return ['found', t('plates.partly', { count: inserts, total: inserts + waiting })];
  if (waiting) return ['found', counted('plates.pocket', waiting)];
  if (inserts) return ['ok', counted('plates.insert', inserts)];
  return ['empty', t('plates.empty')];
}

function renderPlates({ workspace, plate, isReading }, onPlate) {
  const { plates } = workspace;
  byId('plates').hidden = plates.length < 2;
  byId('reading-project').hidden = !isReading;
  if (plates.length < 2) return;
  const isNew = byId('plate-list').querySelector('[aria-current]')?.dataset.plate !== String(plate);
  const tiles = plates.map((item) => {
    const [level, status] = plateStatus(workspace.summary(item.id));
    const src = thumbnailOf(workspace, item);
    const picture = src ? element('img', { src, alt: '' }) : element('b', { textContent: item.id });
    const tile = element(
      'button',
      { onclick: () => onPlate(item.id), title: plateName(item) },
      element('span', { className: 'picture' }, picture),
      element('span', { className: 'name', textContent: plateName(item) }),
      element('small', { className: level, textContent: status }),
    );
    tile.dataset.plate = item.id;
    if (item.id === plate) tile.setAttribute('aria-current', 'true');
    return tile;
  });
  // Drawing the tiles again must not take the focus away from the keyboard.
  const focused = document.activeElement?.closest('#plate-list button')?.dataset.plate;
  const { scrollLeft } = byId('plate-list');
  byId('plate-list').replaceChildren(...tiles);
  byId('plate-list').scrollLeft = scrollLeft;
  tiles.find((tile) => tile.dataset.plate === focused)?.focus({ preventScroll: true });
  if (isNew) byId('plate-list').querySelector('[aria-current]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function renderObjects({ workspace, plate, scene }) {
  const objects = workspace.objectsOn(plate);
  const { project } = workspace;
  byId('object-row').hidden = objects.length < 2;
  byId('object').replaceChildren(
    ...objects.map(({ objectId, copies }) => {
      const name = objectName(project.objects.get(objectId));
      const label = copies.length > 1 ? t('file.copies', { name, count: copies.length }) : name;
      return new Option(label, objectId, false, objectId === scene.instance.objectId);
    }),
  );
  const { limits, allowedModes } = scene;
  byId('copies').hidden = scene.copies < 2 || !allowedModes.length;
  byId('copies').textContent = t('file.sameInserts', { count: scene.copies });
  const limit = allowedModes.length ? limits[0] : limits.find(({ rules }) => rules.length === 3);
  byId('limit').hidden = !limit;
  const { name, from, height, layer } = limit?.change ?? { name: '' };
  const [start, after, before] = [from, height, layer].map((value) => formatNumber(Math.round(value * 100) / 100));
  const change = { object: objectName({ name }), from: start, height: after, layer: before };
  byId('limit').textContent = limit ? t(limit.key, change) : '';
}

/** Inserts of the plate, under the name of their object when there is more than one. */
function renderList({ workspace, plate, scene, selected, own }, onSelect) {
  const objects = workspace.objectsOn(plate).filter((object) => object.scene);
  const items = objects.flatMap((object) => {
    const entries = workspace.entriesOf(object.scene);
    const list = entries.map((entry) => {
      const { insert, pocket, level } = entry;
      const { pauseLayer: layer } = pocket;
      const detail = layer ? t('inserts.pause', { layer }) : t(`pocket.${insert.mode}`);
      return listItem(insertName(insert), detail, level, entry === selected, () => onSelect(entry));
    });
    if (object.scene === scene && own.length && !selected) list.push(listItem(t('inserts.new'), '', 'new', true));
    const hasHeading = objects.length > 1 && list.length;
    if (hasHeading) list.unshift(element('li', { className: 'heading', textContent: objectName(object.scene) }));
    return list;
  });
  byId('insert-list').replaceChildren(...items);
}

function listItem(name, detail, level, isCurrent, onclick) {
  const button = element(
    'button',
    { onclick },
    element('i', { className: `dot ${level}` }),
    element('b', { textContent: name }),
    element('small', { textContent: detail }),
  );
  if (isCurrent) button.setAttribute('aria-current', 'true');
  return element('li', {}, button);
}

function renderSettings({ workspace: { project }, scene: { allowedModes }, insert }) {
  const groups = KINDS.map((kind) => {
    const options = PRESETS.filter((preset) => preset.kind === kind).map(
      (preset) => new Option(insertName(preset), preset.id, false, preset.id === insert.preset),
    );
    return element('optgroup', { label: t(`kind.${kind}`) }, ...options);
  });
  byId('preset').replaceChildren(...groups);
  setOptions(byId('shape'), ['circle', 'rect', 'hex'], insert.shape, (shape) => t(`shape.${shape}`));
  setOptions(
    byId('mode'),
    ['closed', 'bottom', 'top'],
    insert.mode,
    (mode) => t(`pocket.${mode}`),
    (mode) => !allowedModes.includes(mode),
  );
  setOptions(byId('bore-direction'), ['none', 'down', 'up', 'both'], insert.boreDirection, (d) => t(`bore.${d}`));

  byId('w-label').textContent = t(SIZE_LABEL[insert.shape]);
  byId('d-row').hidden = insert.shape !== 'rect';
  byId('rot-row').hidden = insert.shape === 'circle' || Boolean(insert.cavity);
  // A pocket of the model stays as it is: only what goes inside can change.
  for (const id of ['shape-row', 'mode-row', 'fit-details', 'position']) byId(id).hidden = Boolean(insert.cavity);
  byId('bore-row').hidden = insert.boreDirection === 'none';
  for (const id of Object.keys(FIELDS)) {
    if (document.activeElement === byId(id)) continue;
    showField(id, isProjectField(id) ? project.settings[id] : insert[id]);
  }
}

function renderPosition({ insert, selected, scene: { grid, material } }) {
  const isClosed = insert.mode === 'closed';
  byId('place-top').hidden = !isClosed;
  byId('place-bottom').textContent = t(isClosed ? 'position.bottom' : 'position.any');
  byId('height-row').hidden = !isClosed || !selected;
  if (!selected || !isClosed) return;
  byId('floor').max = highestFloor(insert, grid, material);
  byId('floor').value = insert.floorLayer;
}

/** One line for each size of pocket found, with what it looks made for. `found` has { cavity, count }. */
function describeCavities(found) {
  const groups = Map.groupBy(found, ({ cavity }) => {
    const [w, d, h] = ['w', 'd', 'height'].map((side) => formatNumber(Math.round((cavity[side] ?? 0) * 10) / 10));
    return t(`cavity.${cavity.shape}`, { w, d, h });
  });
  return [...groups].map(([size, group]) => {
    const total = group.reduce((sum, { count }) => sum + count, 0);
    const count = groups.size > 1 && total > 1 ? ` ${t('cavity.count', { count: total })}` : '';
    const insert = fillCavity(group[0].cavity);
    const name = insert.preset === 'custom' ? '' : insertName(insert);
    const suggestion = name && [element('br'), `${t('cavity.suits')} `, element('b', { textContent: name })];
    return element('li', {}, size + count, ...suggestion);
  });
}

const layerNumbers = (cavities) => [...new Set(cavities.map(({ pauseLayer }) => pauseLayer))].sort((a, b) => a - b);

/** The box about pockets that the model already has: on this plate, on the others, or with their pause in place. */
function renderCavities({ workspace, plate, scene, own }) {
  const { project, plates } = workspace;
  const foundOn = ({ id }) =>
    workspace
      .objectsOn(id)
      .flatMap(({ scene: object, copies }) =>
        object ? workspace.waiting(object).map((cavity) => ({ cavity, count: copies.length })) : [],
      );
  const here = foundOn({ id: plate });
  const waiting = plates.map((item) => [item, foundOn(item)]).filter(([, found]) => found.length);
  const everywhere = waiting.flatMap(([, found]) => found);
  const paused = workspace.objectsOn(plate).flatMap(({ scene: object }) => object?.cavities ?? []);
  const isPaused = !everywhere.length && paused.length > 0 && paused.every((cavity) => cavity.isPaused);
  const isSpread = waiting.length > 1 || (waiting.length === 1 && !here.length);

  byId('cavities').hidden = !everywhere.length && !isPaused;
  byId('cavities').className = isPaused ? 'done' : 'found';
  byId('use-cavities').hidden = isPaused;
  byId('use-cavities').classList.toggle('primary', !workspace.entries.length || isSpread);
  byId('use-cavities-here').hidden = !(here.length && isSpread);
  byId('use-cavities-here').textContent = t('cavity.addHere');
  byId('inserts-title').textContent = t(here.length && !own.length ? 'inserts.or' : 'inserts.title');
  if (isPaused) {
    byId('cavity-title').textContent = t('cavity.paused');
    const text = t('cavity.pausedAt', { layers: layerNumbers(paused).join(', ') });
    byId('cavity-list').replaceChildren(element('li', { textContent: text }));
    return;
  }
  if (!everywhere.length) return;

  const count = everywhere.reduce((sum, found) => sum + found.count, 0);
  const [[onlyPlate]] = waiting;
  byId('cavity-title').textContent =
    waiting.length > 1
      ? t('cavity.onPlates', { count, plates: waiting.length })
      : isSpread
        ? counted('cavity.onPlate', count, { plate: plateName(onlyPlate) })
        : counted('cavity.found', count);
  const lines = describeCavities(everywhere);
  const layers = layerNumbers(everywhere.map(({ cavity }) => cavity));
  const hasNoPauses = project.kind !== '3mf';
  if (hasNoPauses) {
    const height = (layer) => formatLength(scene.grid.top(layer - 1), 2);
    const pauses = layers.map((layer) => t('cavity.pauseAt', { height: height(layer), layer }));
    const texts = pauses.flatMap((pause) => [element('br'), element('b', { textContent: pause })]);
    lines.push(element('li', {}, t('cavity.inSlicer'), ...texts));
  }
  byId('cavity-list').replaceChildren(...lines);
  const add =
    layers.length > 1 ? t('cavity.addMany', { layers: layers.join(', ') }) : t('cavity.add', { layer: layers[0] });
  byId('use-cavities').textContent = hasNoPauses ? t('cavity.show') : isSpread ? t('cavity.addAll') : add;
}

function renderVerdict({ selected, message }) {
  const verdict = byId('verdict');
  verdict.hidden = !selected && !message;
  if (message) {
    verdict.className = message.level;
    verdict.textContent = message.text;
  } else if (selected) {
    verdict.className = selected.level;
    verdict.textContent = t(selected.message, { bridge: formatLength(selected.bridge, 0) });
  }
  byId('fix').hidden = selected?.level !== 'bad' || Boolean(selected.insert.cavity);
  byId('fix').textContent = t('position.fix');
  byId('fix').disabled = false;
}

function renderSizes({ selected, own, scene: { material } }) {
  byId('sizes').hidden = !selected;
  if (!selected) return;
  const { insert, pocket, size } = selected;
  const isInside = size.outside === 0;
  const length = (value) => (isInside ? formatLength(value) : '–');
  const isOpen = (side) => insert.mode === side;
  byId('size-below').textContent = isOpen('bottom') ? t('size.open') : length(size.below);
  byId('size-above').textContent = isOpen('top') ? t('size.open') : length(size.above);
  for (const id of ['size-wall-label', 'size-wall']) byId(id).hidden = Boolean(insert.cavity);
  if (!insert.cavity) {
    const isWide = isInside && size.wallIsOpenEnded;
    byId('size-wall').textContent = isWide
      ? t('size.moreThan', { length: formatLength(size.wall, 0) })
      : length(size.wall);
  }
  byId('size-pause').textContent = pocket.pauseLayer
    ? t('size.beforeLayer', { layer: pocket.pauseLayer, height: formatLength(pocket.z1, 2) })
    : t('size.noPause');

  const isClosedTag = insert.kind === 'nfc' && insert.mode === 'closed' && isInside;
  const fromBelow = size.readBelow <= size.readAbove;
  const depth = formatLength(Math.min(size.readBelow, size.readAbove));
  byId('reading').hidden = !isClosedTag;
  byId('reading').textContent = t(fromBelow ? 'size.readBelow' : 'size.readAbove', { length: depth });
  const tip = tipFor(insert);
  byId('tip').hidden = !tip;
  byId('tip').className = ['tip.magnet', 'tip.magnetCavity'].includes(tip) ? 'notice' : 'note';
  byId('tip').textContent = tip && t(tip);
  byId('defects').hidden = material.defects < 0.01;
  drawSection(byId('section'), material, own, selected, t('size.pause'));
}

function tipFor({ kind, mode, boreDirection, cavity }) {
  if (cavity) return kind === 'magnet' ? 'tip.magnetCavity' : null;
  if (mode !== 'closed') return kind === 'magnet' ? 'tip.magnetOpen' : 'tip.open';
  if (kind === 'magnet') return 'tip.magnet';
  if (kind === 'nut' && boreDirection === 'none') return 'tip.nut';
  return null;
}

/** What happens while the plate prints. A pause stops the whole plate, so its objects are taken together. */
function renderSteps({ workspace, plate, scene: { grid }, hasProblems }) {
  const hasNoPauses = workspace.project.kind !== '3mf';
  const objects = workspace.objectsOn(plate).filter((object) => object.scene);
  const inserts = objects.flatMap(({ scene, copies }) =>
    workspace
      .entriesOf(scene)
      .flatMap(({ insert, pocket: { pauseLayer: layer, z1 } }) =>
        layer ? copies.map(() => ({ insert, layer, z1, z: scene.grid.top(layer).toFixed(2) })) : [],
      ),
  );
  const steps = [...Map.groupBy(inserts, ({ z }) => z)]
    .sort(([a], [b]) => a - b)
    .map(([, group]) => {
      const [{ layer, z1 }] = group;
      const names = insertNames(group.map(({ insert }) => insert));
      const vars = { layer, before: layer - 1, height: formatLength(z1, 2), names };
      return t(hasNoPauses ? 'steps.pauseAt' : 'steps.pause', vars);
    });
  if (hasNoPauses) {
    const sizes = { layer: formatLength(grid.layer, 2), firstLayer: formatLength(grid.firstLayer, 2) };
    if (steps.length) steps.unshift(t('steps.layers', sizes));
    steps.push(t('steps.supports'), t('steps.preview'));
  }
  if (inserts.some(({ insert }) => insert.kind === 'magnet')) steps.push(t('steps.magnet'));
  const hasInserts = objects.some(({ scene }) => workspace.entriesOf(scene).length);
  byId('steps').hidden = hasProblems || !hasInserts || !steps.length;
  const name = plateName(workspace.plates.find(({ id }) => id === plate) ?? { id: plate });
  const printing = workspace.plates.length > 1 ? t('steps.printingPlate', { plate: name }) : t('steps.printing');
  byId('steps-title').textContent = hasNoPauses ? t('steps.slicer') : printing;
  byId('step-list').replaceChildren(...steps.map((textContent) => element('li', { textContent })));
}

function renderActions({ workspace, hasProblems, hasBambu }) {
  const { project, plates, entries } = workspace;
  const hasNoPauses = project.kind !== '3mf';
  const canOpen = hasBambu && !hasNoPauses;
  // A model cannot hold a pause, so without new pockets there is nothing to save.
  const isUnchanged = hasNoPauses && entries.every(({ insert }) => insert.cavity);
  byId('actions').hidden = !entries.length || isUnchanged;

  const totals = plates.map((plate) => ({ plate, ...workspace.summary(plate.id) }));
  const sum = (key) => totals.reduce((total, item) => total + item[key], 0);
  const left = sum('waiting');
  byId('file-summary').hidden = plates.length < 2 || hasProblems;
  byId('file-summary').textContent = counted('action.holds', sum('inserts'));
  byId('file-left').hidden = !left || hasProblems;
  byId('file-left').textContent = counted('action.left', left);
  const wrong = totals.filter(({ problems }) => problems).map(({ plate }) => plateName(plate));
  byId('fix-first').hidden = !hasProblems;
  byId('fix-first').textContent =
    plates.length > 1 ? t('action.fixFirstOn', { plates: wrong.join(', ') }) : t('action.fixFirst');

  byId('open-bambu').hidden = !canOpen;
  byId('check').hidden = !canOpen;
  byId('download').classList.toggle('primary', !canOpen);
  byId('download').textContent = t(canOpen ? 'action.download' : DOWNLOAD[project.kind]);
  for (const id of ['open-bambu', 'check', 'download']) byId(id).disabled = hasProblems;
}

/** The parts of the panel about the whole project. */
export function renderOverview(state, { onPlate }) {
  renderPlates(state, onPlate);
  renderObjects(state);
  renderCavities(state);
}

export function renderPanel(state, { onSelect, onPlate }) {
  const { workspace, selected, own } = state;
  const view = { ...state, hasProblems: workspace.entries.some(({ level }) => level === 'bad') };
  byId('layers').hidden = workspace.project.kind === '3mf';
  byId('no-settings').hidden = workspace.project.kind !== 'model';
  byId('add').hidden = !selected;
  byId('list-actions').hidden = !own.length;
  byId('remove').textContent = t(selected ? 'inserts.remove' : 'inserts.cancel');
  renderOverview(view, { onPlate });
  renderList(view, onSelect);
  renderVerdict(view);
  renderSettings(view);
  renderPosition(view);
  renderSizes(view);
  renderSteps(view);
  renderActions(view);
}

export function showOutcome(text, level = 'ok') {
  const outcome = byId('outcome');
  outcome.hidden = !text;
  outcome.textContent = text;
  outcome.className = level;
}
