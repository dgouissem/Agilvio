/**
 * Every audit action the API writes must have a label in the web app, in
 * English and French, so the audit log never shows a raw code (US-112, US-113).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'generated') return [];
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
  });
}

const root = join(import.meta.dirname, '..');
// Audit actions are dotted codes such as project.member.added; permission
// requirements (action: 'view') have no dot and are left out.
const actions = new Set(
  [...files(join(root, 'src')), ...files(join(root, 'scripts'))].flatMap((f) =>
    [...readFileSync(f, 'utf8').matchAll(/action: [^\n]*/g)].flatMap((line) =>
      [...line[0].matchAll(/'([a-z_]+\.[a-z_.]+)'/g)].map((m) => m[1]),
    ),
  ),
);

describe('audit action labels', () => {
  it('finds the audited actions', () => {
    expect(actions.size).toBeGreaterThanOrEqual(10);
  });

  it.each(['en', 'fr'])('every action has a %s label', (lang) => {
    const i18n = JSON.parse(readFileSync(join(root, '../web/public/i18n', `${lang}.json`), 'utf8'));
    const missing = [...actions].filter((a) => !i18n.audit?.actions?.[a.replaceAll('.', '_')]);
    expect(missing).toEqual([]);
  });
});
