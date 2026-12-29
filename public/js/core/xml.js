const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const unescape = (text) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (match, hex, dec, name) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(Number(dec));
    return ENTITIES[name] ?? match;
  });

export const escape = (text) =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '&#10;');

export function attributes(text) {
  const out = {};
  for (const [, name, value] of text.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[name] = unescape(value);
  return out;
}

/** Every `<tag>` in the text, with its attributes, inner text and position. Same-name nesting is not supported. */
export const elements = (xml, tag) =>
  [...xml.matchAll(new RegExp(`<${tag}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${tag}>)`, 'g'))].map((match) => ({
    attributes: attributes(match[1] ?? ''),
    body: match[2] ?? '',
    index: match.index,
    text: match[0],
  }));

export function metadata(xml) {
  const out = {};
  for (const [, text] of xml.matchAll(/<metadata\s([^>]*?)\/?>/g)) {
    const { key, value } = attributes(text);
    if (key) out[key] = value;
  }
  return out;
}
