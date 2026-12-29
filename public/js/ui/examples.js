import { createInsert } from '../core/presets.js';
import { footprint } from '../core/shapes.js';
import { formatLength, formatNumber, t } from '../i18n/index.js';
import { element, svg } from './dom.js';
import { COLOURS, insertName } from './labels.js';

const PLASTIC = '#8a9794';

export const exampleInserts = ({ inserts }) =>
  inserts.map(({ preset, x, y, floorLayer }) => createInsert(preset, { x, y, floorLayer }));

function topView({ outline, inserts }) {
  const shapes = inserts.map(({ preset, offset: [x, y] }) => {
    const insert = createInsert(preset);
    const points = footprint(insert).points.map(([px, py]) => `${(px + x).toFixed(1)},${(-py - y).toFixed(1)}`);
    return svg('polygon', { points: points.join(' '), fill: COLOURS[insert.kind] });
  });
  const relief = outline.relief ? [svg('path', { d: outline.relief, fill: '#fff', 'fill-rule': 'evenodd' })] : [];
  return svg(
    'svg',
    { class: 'top-view', viewBox: outline.viewBox, 'aria-hidden': 'true' },
    svg('path', { d: outline.path, fill: PLASTIC, 'fill-rule': 'evenodd' }),
    ...shapes,
    ...relief,
  );
}

function sideView({ height, section: { from, to, chamfer }, inserts }) {
  const outline = `M${from} 0V${chamfer - height}L${from + chamfer} ${-height}H${to - chamfer}L${to} ${chamfer - height}V0Z`;
  const shapes = inserts.map(({ preset, offset: [x], base }) => {
    const { w, h, kind } = createInsert(preset);
    return svg('rect', { x: x - w / 2, y: -base - h, width: w, height: h, fill: COLOURS[kind] });
  });
  return svg(
    'svg',
    { class: 'side-view', viewBox: '-21 -8.4 42 8.6', 'aria-hidden': 'true' },
    svg('path', { d: outline, fill: PLASTIC }),
    ...shapes,
  );
}

function describe(example) {
  if (example.group === 'keychains') {
    return [
      t('example.above', { length: formatLength(example.above) }),
      t('example.below', { length: formatLength(example.below) }),
    ];
  }
  const inserts = exampleInserts(example);
  const name = insertName(inserts[0]);
  return [inserts.length > 1 ? `${inserts.length} × ${name}` : name, t(`pocket.${inserts[0].mode}`)];
}

export function exampleCard(example, onOpen) {
  const lines = [
    ...describe(example),
    t('example.cost', { grams: formatNumber(example.grams), minutes: example.minutes }),
  ];
  return element(
    'button',
    { className: 'card', onclick: () => onOpen(example) },
    topView(example),
    element('b', { textContent: t(`example.${example.id}`) }),
    sideView(example),
    ...lines.map((textContent) => element('span', { textContent })),
  );
}

export function exampleFileName({ id, group }) {
  const name = t(`example.${id}`);
  return group === 'keychains' ? t('example.keychainFile', { name, lowerName: name.toLowerCase() }) : name;
}
