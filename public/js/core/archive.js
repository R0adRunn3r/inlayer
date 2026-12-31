import { unzipSync } from '../../vendor/fflate.js';
import { UserError } from './errors.js';
import { determinant, IDENTITY } from './matrix.js';

export const FILES = {
  model: '3D/3dmodel.model',
  relations: '3D/_rels/3dmodel.model.rels',
  objects: 'Metadata/model_settings.config',
  settings: 'Metadata/project_settings.config',
  layerGcode: 'Metadata/custom_gcode_per_layer.xml',
};

/** The files of a 3MF by name. The names used by Bambu Studio always get the same capitals. */
export function unpack(bytes) {
  let entries;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new UserError('error.zip');
  }
  const files = {};
  for (const [name, data] of Object.entries(entries)) {
    const known = Object.values(FILES).find((file) => file.toLowerCase() === name.toLowerCase());
    files[known ?? name] = data;
  }
  if (!files[FILES.model]) throw new UserError('error.noModel');
  return files;
}

/** Only Bambu Studio and its relatives save printer settings, which a pause needs. */
export const hasSettings = (files) => Boolean(files[FILES.objects] && files[FILES.settings]);

export function parseTransform(text) {
  if (!text) return IDENTITY;
  const matrix = text.trim().split(/\s+/).map(Number);
  if (Math.abs(determinant(matrix)) < 1e-12) throw new UserError('error.scale');
  return matrix;
}
