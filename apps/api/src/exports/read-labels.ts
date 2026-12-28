import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LANGUAGE_CODES } from '../i18n/languages.js';
import { extractLabels, type LabelSet } from './labels.js';

/** The export words of every language that has a translation file in the web app. For scripts and tests only. */
export function readLabels(folder: string): LabelSet {
  const files = LANGUAGE_CODES.map((lang) => [lang, join(folder, `${lang}.json`)] as const).filter(([, file]) => existsSync(file));
  return Object.fromEntries(files.map(([lang, file]) => [lang, extractLabels(JSON.parse(readFileSync(file, 'utf8')))])) as unknown as LabelSet;
}
