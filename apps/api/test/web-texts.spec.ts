/**
 * Lives with the API tests, which run in Node, and reads the web app's
 * templates and translation files.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = join(import.meta.dirname, '../../web');
const en = JSON.parse(readFileSync(join(web, 'public/i18n/en.json'), 'utf8'));
const fr = JSON.parse(readFileSync(join(web, 'public/i18n/fr.json'), 'utf8'));

type Tree = { [key: string]: string | Tree };
const has = (tree: Tree, key: string) => {
  let node: string | Tree | undefined = tree;
  for (const part of key.split('.')) node = typeof node === 'object' ? node[part] : undefined;
  return typeof node === 'string' && node.trim() !== '';
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name: string) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(html|ts)$/.test(name) && !name.endsWith('.spec.ts') ? [path] : [];
  });
}

/**
 * US-803: a screen never shows a missing text. Every key a template or
 * component names in full, t('…') or translate('…'), has a text in English
 * and in French. Keys built from parts are covered by their own tests.
 */
describe('texts the screens use', () => {
  const root = join(web, 'src/app');
  const used = new Map<string, string>();
  for (const file of files(root)) {
    for (const m of readFileSync(file, 'utf8').matchAll(/\b(?:t|translate)\(\s*'([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)'\s*[,)]/g)) {
      used.set(m[1]!, file.slice(root.length + 1));
    }
  }

  it('finds the keys of the screens', () => {
    expect(used.size).toBeGreaterThan(300);
    for (const key of ['help.tools.title', 'code.title', 'dashboard.connections.title']) expect(used.has(key), key).toBe(true);
  });

  it('every key has a text in English and in French', () => {
    const missing = [...used].flatMap(([key, file]) => [...(has(en as Tree, key) ? [] : [`en ${key} (${file})`]), ...(has(fr as Tree, key) ? [] : [`fr ${key} (${file})`])]);
    expect(missing).toEqual([]);
  });

  it('every connected tool has a help page with the same points in both languages', () => {
    for (const tool of ['ai', 'ado', 'github']) {
      for (const lang of [en, fr] as Tree[]) {
        expect(has(lang, `help.tools.${tool}.title`), tool).toBe(true);
        for (let n = 1; n <= 5; n++) expect(has(lang, `help.tools.${tool}.p${n}`), `${tool} p${n}`).toBe(true);
      }
    }
  });
});
