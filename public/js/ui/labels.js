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
