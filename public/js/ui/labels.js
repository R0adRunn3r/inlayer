import { findPreset } from '../core/presets.js';
import { formatNumber, t } from '../i18n/index.js';

export const COLOURS = {
  nfc: '#b4622d',
  magnet: '#4a5a63',
  nut: '#7d6a3a',
  coin: '#a8842a',
  custom: '#3d5a80',
  found: '#e07b1f',
  warn: '#d08a16',
  bad: '#b3261e',
};

export const plateName = ({ id, name }) => name || t('plates.name', { number: id });

/** Object names often end with the name of the file they came from. */
export const objectName = ({ name, number }) =>
  name.replace(/\.(stl|step|stp|obj|3mf)$/i, '') || t('file.unnamed', { number });

/** A message written as 'singular | plural', in the form that suits a number. */
export const counted = (key, count, vars) => t(key, { count, ...vars }).split(' | ')[count === 1 ? 0 : 1];

/** The names of some inserts, with how many there are of each. */
export function insertNames(inserts) {
  const names = Map.groupBy(inserts, insertName);
  return [...names].map(([name, { length }]) => (length > 1 ? `${length} × ${name}` : name)).join(' + ');
}

export function insertName({ preset, id = preset, kind, shape, w, d, h }) {
  if (id === 'nfc-card') return t('name.card');
  const original = findPreset(id);
  const dimensions = (shape === 'rect' ? [w, d, h] : [w, h]).map((value) => formatNumber(value)).join('×');
  const unchanged = original.w === w && original.h === h;
  const size = {
    nfc: `${formatNumber(w)} mm`,
    magnet: `${dimensions} mm`,
    nut: unchanged ? original.size : `${formatNumber(w)} mm`,
    coin: unchanged ? original.size : `${formatNumber(w)} mm`,
  }[kind];
  return t(`name.${kind}`, { size });
}
