import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import en from '../public/js/i18n/en.js';
import it from '../public/js/i18n/it.js';

const site = new URL('../public/', import.meta.url);
const read = (path) => readFileSync(new URL(path, site), 'utf8');
const html = read('index.html');
const placeholders = (text) => (text.match(/\{\w+\}/g) ?? []).sort();

test('both languages have the same messages and placeholders', () => {
  assert.deepEqual(Object.keys(it), Object.keys(en));
  // Italian writes this name in lower case.
  const { 'example.keychainFile': _, ...messages } = en;
  for (const key of Object.keys(messages)) assert.deepEqual(placeholders(it[key]), placeholders(en[key]), key);
});

test('the page is written in English, ready to be translated', () => {
  const texts = [...html.matchAll(/<(\w+)[^>]*\sdata-t="([\w.-]+)"[^>]*>([\s\S]*?)<\/\1\s*>/g)];
  assert.ok(texts.length > 60);
  assert.equal(html.match(/<title>(.*)<\/title>/)[1], en['page.title']);
  for (const [, , key, text] of texts) assert.equal(text.replace(/\s+/g, ' ').trim(), en[key], key);
  for (const [, key] of html.matchAll(/data-t-label="([\w.-]+)"/g)) assert.ok(en[key], key);
});

test('every message is used and every used message exists', () => {
  const scripts = readdirSync(new URL('js/', site), { recursive: true })
    .map((name) => name.replaceAll('\\', '/'))
    .filter((name) => name.endsWith('.js') && !name.startsWith('i18n/'))
    .map((name) => read(`js/${name}`));
  const server = readFileSync(new URL('../server/bambu.js', import.meta.url), 'utf8');
  const code = [html, server, ...scripts].join('\n');
  const groups = Object.keys(en).map((key) => key.split('.')[0]);
  const used = new RegExp(`['"\`]((?:${[...new Set(groups)].join('|')})\\.[\\w-]+)['"\`]`, 'g');
  for (const [, key] of code.matchAll(used)) assert.ok(key in en || key.endsWith('.js'), `missing message: ${key}`);

  const dynamic = /\bt\(`(\w+)\.\$\{/g;
  const dynamicGroups = new Set([...code.matchAll(dynamic)].map(([, group]) => group));
  for (const key of Object.keys(en)) {
    assert.ok(code.includes(key) || dynamicGroups.has(key.split('.')[0]), `unused message: ${key}`);
  }
});
