/**
 * The versioned master copy of every prompt (US-504): apps/api/prompts.
 * See prompts/README.md for the rules.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** apps/api/prompts, from src/ai (tests, scripts) and dist/ai (the built API) alike. */
export const PROMPTS_DIR = fileURLToPath(new URL('../../prompts/', import.meta.url));

export interface Prompt {
  id: string;
  version: number;
  purpose: string;
  description: string;
  maxOutputTokens: number;
  copilot: 'instructions' | 'prompt' | null;
  system: string;
  user: string | null;
  /** sha256 of the file, to prove a published version never changes. */
  sha256: string;
  file: string;
}

export interface RenderedPrompt {
  id: string;
  version: number;
  system: string;
  user: string;
  maxOutputTokens: number;
}

export class PromptLibrary {
  private readonly byId = new Map<string, Prompt[]>();

  constructor(prompts: Prompt[]) {
    for (const p of prompts) {
      const list = this.byId.get(p.id) ?? [];
      list.push(p);
      this.byId.set(p.id, list);
    }
    for (const [id, list] of this.byId) {
      list.sort((a, b) => a.version - b.version);
      list.forEach((p, i) => {
        if (p.version !== i + 1) throw new Error(`Prompt ${id}: versions must be 1, 2, 3... (found v${p.version})`);
      });
    }
    // Includes must resolve now, not on a person's first AI request.
    for (const p of this.all()) this.expand(p.system, [p.id]);
  }

  static load(dir = PROMPTS_DIR) {
    return new PromptLibrary(readPrompts(dir));
  }

  all(): Prompt[] {
    return [...this.byId.values()].flat();
  }

  latest(id: string): Prompt {
    const list = this.byId.get(id);
    if (!list) throw new Error(`Unknown prompt "${id}"`);
    return list[list.length - 1];
  }

  get(id: string, version?: number): Prompt {
    if (version === undefined) return this.latest(id);
    const p = this.byId.get(id)?.find((x) => x.version === version);
    if (!p) throw new Error(`Unknown prompt "${id}" v${version}`);
    return p;
  }

  /** Fills in {{name}} values. A missing value is an error, never an empty string. */
  render(id: string, values: Record<string, string> = {}, version?: number): RenderedPrompt {
    const p = this.get(id, version);
    if (p.user === null) throw new Error(`Prompt "${id}" has no user section and can't be sent`);
    return {
      id: p.id,
      version: p.version,
      system: fill(this.expand(p.system, [p.id]), values, id),
      user: fill(p.user, values, id),
      maxOutputTokens: p.maxOutputTokens,
    };
  }

  /** The system section with includes expanded: what coding tools get. */
  systemText(id: string, version?: number) {
    const p = this.get(id, version);
    return this.expand(p.system, [p.id]);
  }

  private expand(text: string, seen: string[]): string {
    return text.replace(/\{\{include:([a-z0-9-]+)\}\}/g, (_, inc: string) => {
      if (seen.includes(inc)) throw new Error(`Prompt include loop: ${[...seen, inc].join(' -> ')}`);
      return this.expand(this.latest(inc).system, [...seen, inc]);
    });
  }
}

function fill(text: string, values: Record<string, string>, id: string) {
  return text.replace(/\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}/g, (_, name: string) => {
    const v = values[name];
    if (v === undefined) throw new Error(`Prompt "${id}" needs a value for {{${name}}}`);
    return v;
  });
}

export function readPrompts(dir = PROMPTS_DIR): Prompt[] {
  const prompts: Prompt[] = [];
  for (const id of readdirSync(dir).sort()) {
    const folder = join(dir, id);
    if (id === 'generated' || !statSync(folder).isDirectory()) continue;
    for (const name of readdirSync(folder).sort()) {
      const m = /^v(\d+)\.md$/.exec(name);
      if (!m) throw new Error(`Unexpected file prompts/${id}/${name}: name versions v1.md, v2.md...`);
      prompts.push(parsePrompt(readFileSync(join(folder, name), 'utf8'), `${id}/${name}`, id, Number(m[1])));
    }
  }
  return prompts;
}

export function parsePrompt(raw: string, file: string, folderId: string, fileVersion: number): Prompt {
  const text = raw.replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!fm) throw new Error(`${file}: front matter (--- ... ---) is missing`);
  const meta: Record<string, string> = {};
  for (const line of fm[1].split('\n')) {
    const kv = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`${file}: can't read front matter line "${line}"`);
    meta[kv[1]] = kv[2].trim();
  }
  if (meta.id !== folderId) throw new Error(`${file}: id must be "${folderId}"`);
  if (Number(meta.version) !== fileVersion) throw new Error(`${file}: version must be ${fileVersion}`);
  for (const key of ['purpose', 'description', 'maxOutputTokens']) {
    if (!meta[key]) throw new Error(`${file}: "${key}" is missing`);
  }
  const copilot = meta.copilot ?? null;
  if (copilot !== null && copilot !== 'instructions' && copilot !== 'prompt') {
    throw new Error(`${file}: copilot must be "instructions" or "prompt"`);
  }
  const sections = splitSections(fm[2], file);
  if (sections.system === undefined) throw new Error(`${file}: "## system" section is missing`);
  return {
    id: folderId,
    version: fileVersion,
    purpose: meta.purpose,
    description: meta.description,
    maxOutputTokens: Number(meta.maxOutputTokens),
    copilot,
    system: sections.system,
    user: sections.user ?? null,
    sha256: createHash('sha256').update(text).digest('hex'),
    file,
  };
}

function splitSections(body: string, file: string) {
  const out: Record<string, string> = {};
  const parts = body.split(/^## (\w+)\s*$/m);
  if (parts[0].trim()) throw new Error(`${file}: text before the first section`);
  for (let i = 1; i < parts.length; i += 2) {
    const name = parts[i];
    if (name !== 'system' && name !== 'user') throw new Error(`${file}: unknown section "## ${name}"`);
    out[name] = parts[i + 1].trim();
  }
  return out as { system?: string; user?: string };
}

/** The files coding tools read, generated from the master copy (US-504, US-705). */
export function copilotFiles(library: PromptLibrary): Record<string, string> {
  const files: Record<string, string> = {};
  const header = (p: Prompt) =>
    `<!-- Generated from prompts/${p.id}/v${p.version}.md by npm run prompts:copilot. Do not edit. -->\n`;
  const instructions = library
    .all()
    .filter((p) => p.copilot === 'instructions' && library.latest(p.id) === p);
  if (instructions.length) {
    files['copilot-instructions.md'] = instructions
      .map((p) => `${header(p)}\n${library.systemText(p.id)}\n`)
      .join('\n');
  }
  for (const p of library.all().filter((x) => x.copilot === 'prompt' && library.latest(x.id) === x)) {
    files[`${p.id}.prompt.md`] = `---\ndescription: ${JSON.stringify(p.description)}\n---\n${header(p)}\n${library.systemText(p.id)}\n`;
  }
  return files;
}
