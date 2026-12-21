/** US-504: one versioned master copy of every prompt. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOCK_FILE, lockOf } from '../src/ai/prompt-lock.js';
import { copilotFiles, parsePrompt, PROMPTS_DIR, PromptLibrary } from '../src/ai/prompts.js';

const library = PromptLibrary.load();

const prompt = (id: string, version: number, body: string, extra = '') =>
  parsePrompt(
    `---\nid: ${id}\nversion: ${version}\npurpose: test\ndescription: d\nmaxOutputTokens: 10\n${extra}---\n${body}`,
    `${id}/v${version}.md`,
    id,
    version,
  );

describe('the prompts folder', () => {
  it('loads every prompt, and each published version is unchanged since it was reviewed', () => {
    const lock = JSON.parse(readFileSync(LOCK_FILE, 'utf8'));
    expect(
      lockOf(library),
      'A prompt version changed or is new. Never edit a published version: add vN+1.md. Once reviewed, run npm run prompts:lock.',
    ).toEqual(lock);
  });

  it('has its coding-tool files up to date', () => {
    const expected = copilotFiles(library);
    const dir = join(PROMPTS_DIR, 'generated');
    const actual = Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
    expect(actual, 'Run npm run prompts:copilot').toEqual(expected);
    expect(expected['copilot-instructions.md']).toContain('Rules that never change');
  });

  it('keeps material written by people inside <material> tags in every prompt that sends any', () => {
    for (const p of library.all()) {
      if (p.user?.includes('{{text}}')) expect(p.user, p.file).toMatch(/<material>[\s\S]*\{\{text\}\}[\s\S]*<\/material>/);
    }
  });
});

describe('PromptLibrary', () => {
  it('uses the latest version unless asked for an older one', () => {
    const lib = new PromptLibrary([prompt('a', 1, '## system\nold\n## user\nu'), prompt('a', 2, '## system\nnew\n## user\nu')]);
    expect(lib.render('a').system).toBe('new');
    expect(lib.render('a').version).toBe(2);
    expect(lib.render('a', {}, 1).system).toBe('old');
  });

  it('refuses gaps in version numbers', () => {
    expect(() => new PromptLibrary([prompt('a', 2, '## system\nx')])).toThrow(/versions must be 1, 2, 3/);
  });

  it('fills values and never leaves a missing one empty', () => {
    const lib = new PromptLibrary([prompt('a', 1, '## system\nWrite in {{language}}.\n## user\n{{text}}')]);
    expect(lib.render('a', { language: 'French', text: 'Bonjour' })).toMatchObject({ system: 'Write in French.', user: 'Bonjour' });
    expect(() => lib.render('a', { language: 'French' })).toThrow(/needs a value for \{\{text\}\}/);
  });

  it('includes shared rules from their master copy, and refuses include loops', () => {
    const lib = new PromptLibrary([prompt('rules', 1, '## system\nRule 1'), prompt('a', 1, '## system\n{{include:rules}}\nTask\n## user\nu')]);
    expect(lib.render('a').system).toBe('Rule 1\nTask');
    expect(() => new PromptLibrary([prompt('x', 1, '## system\n{{include:y}}'), prompt('y', 1, '## system\n{{include:x}}')])).toThrow(/include loop/);
  });

  it('refuses a prompt with no user section to be sent', () => {
    const lib = new PromptLibrary([prompt('rules', 1, '## system\nRule 1')]);
    expect(() => lib.render('rules')).toThrow(/no user section/);
  });

  it('checks the front matter matches the file', () => {
    expect(() => parsePrompt('---\nid: b\nversion: 1\npurpose: p\ndescription: d\nmaxOutputTokens: 1\n---\n## system\nx', 'a/v1.md', 'a', 1)).toThrow(/id must be "a"/);
    expect(() => prompt('a', 1, '## system\nx', 'copilot: maybe\n')).toThrow(/copilot must be/);
    expect(() => prompt('a', 1, '## notes\nx')).toThrow(/unknown section/);
  });

  it('generates prompt files for prompts marked copilot: prompt', () => {
    const lib = new PromptLibrary([prompt('rules', 1, '## system\nRule 1'), prompt('review', 1, '## system\n{{include:rules}}\nReview it', 'copilot: prompt\n')]);
    expect(copilotFiles(lib)['review.prompt.md']).toBe(
      '---\ndescription: "d"\n---\n<!-- Generated from prompts/review/v1.md by npm run prompts:copilot. Do not edit. -->\n\nRule 1\nReview it\n',
    );
  });
});
