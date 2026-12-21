import { join } from 'node:path';
import { PROMPTS_DIR, type PromptLibrary } from './prompts.js';

/** Hash of every reviewed prompt version: a published version never changes (US-504). */
export const LOCK_FILE = join(PROMPTS_DIR, 'versions.lock.json');

export function lockOf(library: PromptLibrary): Record<string, string> {
  return Object.fromEntries(
    library
      .all()
      .map((p) => [`${p.id}@${p.version}`, p.sha256] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}
