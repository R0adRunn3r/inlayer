import { strFromU8 } from '../../vendor/fflate.js';
import { attributes } from './xml.js';

const [LT, GT, SLASH, EQUALS, SPACE, MINUS, DOT] = [...'<>/= -.'].map((c) => c.charCodeAt(0));
const VERTEX = ['x', 'y', 'z'];
const TRIANGLE = ['v1', 'v2', 'v3'];

class GrowingArray {
  constructor(Type) {
    this.data = new Type(3072);
    this.length = 0;
  }

  push([a, b, c]) {
    if (this.length + 3 > this.data.length) {
      const larger = new this.data.constructor(this.data.length * 2);
      larger.set(this.data);
      this.data = larger;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }

  trim() {
    return this.data.slice(0, this.length);
  }
}

function matches(bytes, at, text) {
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

function isTag(bytes, at, name) {
  const next = bytes[at + name.length];
  return matches(bytes, at, name) && (next <= SPACE || next === GT || next === SLASH);
}

function parseNumber(bytes, from, to) {
  const negative = bytes[from] === MINUS;
  let value = 0;
  let scale = 0;
  for (let i = negative ? from + 1 : from; i < to; i++) {
    const c = bytes[i];
    if (c === DOT) {
      scale = 1;
    } else if (c >= 48 && c <= 57) {
      value = value * 10 + c - 48;
      scale *= 10;
    } else {
      return Number(strFromU8(bytes.subarray(from, to)));
    }
  }
  if (scale) value /= scale;
  return negative ? -value : value;
}

/** Fills `values` with the named attributes of the tag at `from` and returns where the tag ends. */
function readNumbers(bytes, from, names, values) {
  let i = from;
  while (i < bytes.length && bytes[i] !== GT) {
    if (bytes[i] !== EQUALS) {
      i++;
      continue;
    }
    const close = bytes.indexOf(bytes[i + 1], i + 2);
    if (close < 0) return bytes.length;
    const slot = names.findIndex(
      (name) => bytes[i - name.length - 1] <= SPACE && matches(bytes, i - name.length, name),
    );
    if (slot >= 0) values[slot] = parseNumber(bytes, i + 2, close);
    i = close + 1;
  }
  return i;
}

/**
 * Meshes of a 3MF model file by object id.
 * These files can exceed 100 MB, so they are read straight from the bytes instead of through an XML parser.
 */
export function parseMeshes(bytes) {
  const meshes = new Map();
  const values = [0, 0, 0];
  let mesh = null;
  let i = bytes.indexOf(LT);
  while (i >= 0) {
    const tag = i + 1;
    if (mesh && isTag(bytes, tag, 'vertex')) {
      i = readNumbers(bytes, tag, VERTEX, values);
      mesh.positions.push(values);
    } else if (mesh && isTag(bytes, tag, 'triangle')) {
      i = readNumbers(bytes, tag, TRIANGLE, values);
      mesh.index.push(values);
    } else if (isTag(bytes, tag, 'object')) {
      i = bytes.indexOf(GT, tag);
      mesh = { positions: new GrowingArray(Float32Array), index: new GrowingArray(Uint32Array) };
      meshes.set(attributes(strFromU8(bytes.subarray(tag, i))).id, mesh);
    } else {
      i = tag;
    }
    i = bytes.indexOf(LT, i);
  }
  for (const [id, m] of meshes) meshes.set(id, { positions: m.positions.trim(), index: m.index.trim() });
  return meshes;
}
