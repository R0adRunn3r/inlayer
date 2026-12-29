const disc = (w, h) => ({ id: `magnet-${w}x${h}`, kind: 'magnet', shape: 'circle', w, h });
const block = (w, d, h) => ({ id: `magnet-${w}x${d}x${h}`, kind: 'magnet', shape: 'rect', w, d, h });
const nut = (size, w, h, bore) => ({ id: `nut-${size.toLowerCase()}`, kind: 'nut', size, shape: 'hex', w, h, bore });
const coin = (id, size, w, h) => ({ id, kind: 'coin', size, shape: 'circle', w, h });

/** Sizes in mm. Nuts use the ISO 4032 maximum height. */
export const PRESETS = [
  { id: 'nfc-25', kind: 'nfc', shape: 'circle', w: 25, h: 0.92 },
  { id: 'nfc-30', kind: 'nfc', shape: 'circle', w: 30, h: 0.92 },
  { id: 'nfc-card', kind: 'nfc', shape: 'rect', w: 85.6, d: 54, h: 0.8 },
  disc(5, 2),
  disc(6, 2),
  disc(6, 3),
  disc(8, 3),
  disc(10, 2),
  disc(10, 3),
  disc(12, 3),
  block(10, 5, 2),
  block(20, 10, 2),
  nut('M3', 5.5, 2.4, 3.4),
  nut('M4', 7, 3.2, 4.5),
  nut('M5', 8, 4.7, 5.5),
  nut('M6', 10, 5.2, 6.6),
  nut('M8', 13, 6.8, 9),
  coin('coin-200', '2 €', 25.75, 2.2),
  coin('coin-100', '1 €', 23.25, 2.33),
  coin('coin-50', '50 c', 24.25, 2.38),
  { id: 'custom', kind: 'custom', shape: 'rect', w: 20, d: 10, h: 3 },
];

const CLEARANCE = { nfc: 0.25, coin: 0.25, custom: 0.2, magnet: 0.15, nut: 0.15 };

export const findPreset = (id) => PRESETS.find((preset) => preset.id === id);

/** `mode` is the pocket type: 'closed' (sealed inside, needs a pause), 'bottom' or 'top' (open on that side). */
export function createInsert(presetId, overrides = {}) {
  const { kind, shape, w, d = w, h, bore = 3.4 } = findPreset(presetId);
  return {
    preset: presetId,
    kind,
    shape,
    w,
    d,
    h,
    rot: 0,
    sideGap: CLEARANCE[kind],
    topGap: 0.2,
    bore,
    boreDirection: kind === 'nut' ? 'down' : 'none',
    mode: kind === 'magnet' ? 'bottom' : 'closed',
    ...overrides,
  };
}
