/**
 * Prompt master copy upkeep (US-504):
 *   npm run prompts:lock     records the hash of every prompt version, once reviewed
 *   npm run prompts:copilot  regenerates the coding-tool files in prompts/generated
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copilotFiles, PROMPTS_DIR, PromptLibrary } from '../src/ai/prompts.js';
import { LOCK_FILE, lockOf } from '../src/ai/prompt-lock.js';

const command = process.argv[2];
const library = PromptLibrary.load();

if (command === 'lock') {
  writeFileSync(LOCK_FILE, JSON.stringify(lockOf(library), null, 2) + '\n');
  console.log(`Locked ${library.all().length} prompt versions in prompts/versions.lock.json`);
} else if (command === 'copilot') {
  const dir = join(PROMPTS_DIR, 'generated');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const files = copilotFiles(library);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  console.log(`Wrote ${readdirSync(dir).length} files to prompts/generated`);
} else {
  console.error('Usage: tsx scripts/prompts.ts lock|copilot');
  process.exit(1);
}
