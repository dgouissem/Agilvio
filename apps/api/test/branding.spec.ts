/**
 * US-114: "No AGILIVIO visible anywhere in the pilot". Scans everything the
 * web app shows (source, templates, translations, index.html) and the
 * Keycloak realm people see at sign-in.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const repo = join(import.meta.dirname, '../../..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('pilot branding', () => {
  it('never shows the AGILIVIO brand to users', () => {
    const shown = [
      // Tests are not shown to users and may name the brand to check for it.
      ...files(join(repo, 'apps/web/src')).filter((f) => !f.endsWith('.spec.ts')),
      ...files(join(repo, 'apps/web/public')).filter((f) => f.endsWith('.json')),
      join(repo, 'infra/keycloak/realm-delivery-platform.json'),
    ];
    const offending = shown.filter((f) => /agilivio/i.test(readFileSync(f, 'utf8')));
    expect(offending).toEqual([]);
  });
});
