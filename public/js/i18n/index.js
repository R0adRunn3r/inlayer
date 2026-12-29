import en from './en.js';
import it from './it.js';

export const LANGUAGES = { en, it };
const STORAGE_KEY = 'inlayer.language';

let current = 'en';

export const language = () => current;

function savedLanguage() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** The saved choice, then the first browser language available, then English. */
export function detectLanguage() {
  const preferred = [savedLanguage(), ...navigator.languages.map((tag) => tag.slice(0, 2).toLowerCase())];
  current = preferred.find((code) => code in LANGUAGES) ?? 'en';
}

export function chooseLanguage(code) {
  current = code;
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // Storage can be disabled: the choice lasts until the page is closed.
  }
}

export const t = (key, vars = {}) => LANGUAGES[current][key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);

export function formatNumber(value, decimals) {
  const text = decimals === undefined ? String(Number(value.toFixed(2))) : value.toFixed(decimals);
  return current === 'it' ? text.replace('.', ',') : text;
}

export const formatLength = (value, decimals = 1) => `${formatNumber(value, decimals)} mm`;
