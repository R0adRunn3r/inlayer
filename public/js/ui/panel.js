import { fillCavity } from '../core/cavities.js';
import { PRESETS } from '../core/presets.js';
import { highestFloor } from '../core/pocket.js';
import { formatLength, formatNumber, t } from '../i18n/index.js';
import { byId, element } from './dom.js';
import { insertName } from './labels.js';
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

function renderList({ entries, selected }, onSelect) {
  const items = entries.map((entry) => {
    const { insert, pocket, level } = entry;
    const { pauseLayer: layer } = pocket;
    const detail = layer ? t('inserts.pause', { layer }) : t(`pocket.${insert.mode}`);
    return listItem(insertName(insert), detail, level, entry === selected, () => onSelect(insert));
  });
  if (entries.length && !selected) items.push(listItem(t('inserts.new'), '', 'new', true));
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

function renderSettings({ project, insert, allowedModes }) {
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

function renderPosition({ insert, selected, grid, material }) {
  const isClosed = insert.mode === 'closed';
  byId('place-top').hidden = !isClosed;
  byId('place-bottom').textContent = t(isClosed ? 'position.bottom' : 'position.any');
  byId('height-row').hidden = !isClosed || !selected;
  if (!selected || !isClosed) return;
  byId('floor').max = highestFloor(insert, grid, material);
  byId('floor').value = insert.floorLayer;
}

/** One line for each size of pocket found in the model, with what it looks made for. */
function describeCavities(cavities) {
  const groups = Map.groupBy(cavities, (cavity) => {
    const [w, d, h] = ['w', 'd', 'height'].map((side) => formatNumber(Math.round((cavity[side] ?? 0) * 10) / 10));
    return t(`cavity.${cavity.shape}`, { w, d, h });
  });
  return [...groups].map(([size, group]) => {
    const count = groups.size > 1 && group.length > 1 ? ` ${t('cavity.count', { count: group.length })}` : '';
    const insert = fillCavity(group[0]);
    const name = insert.preset === 'custom' ? '' : insertName(insert);
    const suggestion = name && [element('br'), `${t('cavity.suits')} `, element('b', { textContent: name })];
    return element('li', {}, size + count, ...suggestion);
  });
}

function renderCavities({ project, grid, cavities, waiting, entries }) {
  const isPaused = cavities.length > 0 && cavities.every((cavity) => cavity.isPaused);
  const isStl = project.kind === 'stl';
  const layers = [...new Set((isPaused ? cavities : waiting).map(({ pauseLayer }) => pauseLayer))].sort(
    (a, b) => a - b,
  );
  byId('cavities').hidden = !waiting.length && !isPaused;
  byId('cavities').className = isPaused ? 'done' : 'found';
  const title = isPaused ? 'cavity.paused' : waiting.length > 1 ? 'cavity.many' : 'cavity.one';
  byId('cavity-title').textContent = t(title, { count: waiting.length });
  const vars = { layers: layers.join(', ') };
  const lines = isPaused ? [element('li', { textContent: t('cavity.pausedAt', vars) })] : describeCavities(waiting);
  if (isStl) {
    const pauses = layers.map((layer) => t('cavity.pauseAt', { height: formatLength(grid.top(layer - 1), 2), layer }));
    const texts = pauses.flatMap((pause) => [element('br'), element('b', { textContent: pause })]);
    lines.push(element('li', {}, t('cavity.inSlicer'), ...texts));
  }
  byId('cavity-list').replaceChildren(...lines);
  byId('use-cavities').hidden = isPaused;
  byId('use-cavities').textContent = t(isStl ? 'cavity.show' : 'cavity.add', vars);
  byId('use-cavities').classList.toggle('primary', !entries.length);
  byId('inserts-title').textContent = t(waiting.length && !entries.length ? 'inserts.or' : 'inserts.title');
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

function renderSizes({ selected, entries, material }) {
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
  drawSection(byId('section'), material, entries, selected, t('size.pause'));
}

function tipFor({ kind, mode, boreDirection, cavity }) {
  if (cavity) return kind === 'magnet' ? 'tip.magnetCavity' : null;
  if (mode !== 'closed') return kind === 'magnet' ? 'tip.magnetOpen' : 'tip.open';
  if (kind === 'magnet') return 'tip.magnet';
  if (kind === 'nut' && boreDirection === 'none') return 'tip.nut';
  return null;
}

function renderSteps({ project, entries, grid, hasProblems }) {
  const byLayer = Map.groupBy(
    entries.filter(({ pocket }) => pocket.pauseLayer),
    ({ pocket }) => pocket.pauseLayer,
  );
  const isStl = project.kind === 'stl';
  const steps = [...byLayer.keys()]
    .sort((a, b) => a - b)
    .map((layer) => {
      const group = byLayer.get(layer);
      const names = group.map(({ insert }) => insertName(insert)).join(' + ');
      const height = formatLength(group[0].pocket.z1, 2);
      return t(isStl ? 'steps.pauseAt' : 'steps.pause', { layer, before: layer - 1, height, names });
    });
  if (isStl) {
    const sizes = { layer: formatLength(grid.layer, 2), firstLayer: formatLength(grid.firstLayer, 2) };
    if (steps.length) steps.unshift(t('steps.layers', sizes));
    steps.push(t('steps.supports'), t('steps.preview'));
  }
  if (entries.some(({ insert, pocket }) => insert.kind === 'magnet' && pocket.pauseLayer))
    steps.push(t('steps.magnet'));
  byId('steps').hidden = hasProblems || !entries.length || !steps.length;
  byId('steps-title').textContent = t(isStl ? 'steps.slicer' : 'steps.printing');
  byId('step-list').replaceChildren(...steps.map((textContent) => element('li', { textContent })));
}

function renderActions({ project, entries, hasProblems, hasBambu }) {
  const canOpen = hasBambu && project.kind === '3mf';
  // An STL cannot hold a pause, so without new pockets there is nothing to save.
  const isUnchanged = project.kind === 'stl' && entries.every(({ insert }) => insert.cavity);
  byId('actions').hidden = !entries.length || isUnchanged;
  byId('fix-first').hidden = !hasProblems;
  byId('open-bambu').hidden = !canOpen;
  byId('check').hidden = !canOpen;
  byId('download').classList.toggle('primary', !canOpen);
  const label = project.kind === 'stl' ? 'action.downloadStl' : 'action.downloadProject';
  byId('download').textContent = t(canOpen ? 'action.download' : label);
  for (const id of ['open-bambu', 'check', 'download']) byId(id).disabled = hasProblems;
}

export function renderPanel(state, onSelect) {
  const { project, entries, selected } = state;
  const view = { ...state, hasProblems: entries.some(({ level }) => level === 'bad') };
  byId('layers').hidden = project.kind !== 'stl';
  byId('add').hidden = !selected;
  byId('list-actions').hidden = !entries.length;
  byId('remove').textContent = t(selected ? 'inserts.remove' : 'inserts.cancel');
  renderCavities(view);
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
