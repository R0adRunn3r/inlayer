const disc = (w, h) => ({ id: `magnet-${w}x${h}`, kind: 'magnet', shape: 'circle', w, h });
const block = (w, d, h) => ({ id: `magnet-${w}x${d}x${h}`, kind: 'magnet', shape: 'rect', w, d, h });
const nut = (size, w, h, bore) => ({ id: `nut-${size.toLowerCase()}`, kind: 'nut', size, shape: 'hex', w, h, bore });
const coin = (id, size, w, h) => ({ id, kind: 'coin', size, shape: 'circle', w, h });

/** Sizes in mm. Nuts use the ISO 4032 maximum height. */
export const PRESETS = [
  { id: 'nfc-25', kind: 'nfc', shape: 'circle', w: 25, h: 0.92 },
  { id: 'nfc-30', kind: 'nfc', shape: 'circle', w: 30, h: 0.92 },
  { id: 'nfc-card', kind: 'nfc', shape: 'rect', w: 85.6, d: 54, h: 0.8 },
  disc(3, 2),
  disc(4, 2),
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

const SIDE_GAP = { nfc: 0.25, coin: 0.25, custom: 0.2, nut: 0.15 };

/**
 * Magnets follow MakerWorld's guide: https://forum.bambulab.com/t/perfect-flush-magnet-fit/205491
 * The gap above is larger where a ceiling is printed over it, because it sags.
 */
function defaultGaps({ kind, mode }) {
  if (kind !== 'magnet') return { sideGap: SIDE_GAP[kind], topGap: 0.2 };
  return { sideGap: mode === 'closed' ? 0.15 : 0.1, topGap: mode === 'top' ? 0.2 : 0.4 };
}

/** What changes with the pocket type. Gaps edited by hand stay as they are. */
export function changeMode(insert, mode) {
  const before = defaultGaps(insert);
  const after = defaultGaps({ ...insert, mode });
  const pick = (gap) => (insert[gap] === before[gap] ? after[gap] : insert[gap]);
  return { mode, sideGap: pick('sideGap'), topGap: pick('topGap') };
}

export const findPreset = (id) => PRESETS.find((preset) => preset.id === id);

/** `mode` is the pocket type: 'closed' (sealed inside, needs a pause), 'bottom' or 'top' (open on that side). */
export function createInsert(presetId, overrides = {}) {
  const { kind, shape, w, d = w, h, bore = 3.4 } = findPreset(presetId);
  const mode = overrides.mode ?? (kind === 'magnet' ? 'bottom' : 'closed');
  return {
    preset: presetId,
    kind,
    shape,
    w,
    d,
    h,
    rot: 0,
    ...defaultGaps({ kind, mode }),
    bore,
    boreDirection: kind === 'nut' ? 'down' : 'none',
    mode,
    ...overrides,
  };
}
