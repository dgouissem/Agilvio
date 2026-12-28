import type { Tx } from '../../db/tenant-db.service.js';
import { wordsOf } from '../../i18n/documents/index.js';
import { inLanguage, type ByLanguage, type Language } from '../../i18n/languages.js';
import type { SyncedStage } from './mapping.js';
import { coveredLabels } from './ticket-labels.js';

/**
 * F21.2: the requirements and use cases shown inside a ticket, so that a
 * developer does not have to leave the tool. A User Story shows the ones it
 * covers (US-2104); a Feature all those of its approved specifications
 * (US-2105). They are part of the ticket's description, not tickets.
 */

type Data = Record<string, unknown>;
const TABLES = { requirements: 'text', use_cases: 'goal' } as const;
type Table = keyof typeof TABLES;

/** A row of a specification; `row` is null when the approved version no longer has it. */
interface CoveredRow {
  spec: string;
  id: string;
  row: Data | null;
}
export type Covered = Record<Table, CoveredRow[]>;

/** One part of the description, the same in every tool. */
export interface CoveredSection {
  title: string;
  lines: { number: string; text: string }[];
  /** How many did not fit. */
  more: string | null;
}

/** Room for these parts in a ticket: Jira takes 32,767 characters for the whole description. */
const MAX_CHARACTERS = 12_000;

const WORDS: ByLanguage<{ gone: string; actor: string; steps: string; result: string; more: string }> = {
  en: { gone: 'no longer in the approved specification', actor: 'Actor', steps: 'Steps', result: 'Result', more: '{{count}} more on the platform' },
  fr: { gone: 'ne figure plus dans la spécification approuvée', actor: 'Acteur', steps: 'Étapes', result: 'Résultat', more: '{{count}} de plus sur la plateforme' },
  ...wordsOf(({ ticket: t }) => ({ gone: t.gone, actor: t.actor, steps: t.steps, result: t.result, more: t.moreRows })),
};

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const rows = (v: unknown) => (Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object' && str((r as Data).id) !== '') : []);

/** What the item's ticket shows, from the approved specifications of today. */
export async function covered(tx: Tx, item: { id: string; projectId: string; stage: SyncedStage }, data: unknown): Promise<Covered> {
  const none: Covered = { requirements: [], use_cases: [] };
  if (item.stage === 'epic') return none;
  const versions = await tx.itemVersion.findMany({
    where: { status: 'approved', item: { projectId: item.projectId, stage: 'functional_spec' } },
    orderBy: { item: { code: 'asc' } },
    select: { data: true, item: { select: { code: true } } },
  });
  const specs = versions.map((v) => ({ code: v.item.code, data: (v.data ?? {}) as Data }));
  const out = none;
  for (const table of Object.keys(TABLES) as Table[]) {
    if (item.stage === 'feature') {
      out[table] = specs.filter((s) => strings(s.data.features).includes(item.id)).flatMap((s) => rows(s.data[table]).map((row) => ({ spec: s.code, id: str(row.id), row })));
      continue;
    }
    // A story names them as FS-0001/FR-01.
    out[table] = strings((data as Data | null)?.[table]).flatMap((ref) => {
      const [spec = '', id = ''] = ref.split('/');
      if (!spec || !id) return [];
      return [{ spec, id, row: rows(specs.find((s) => s.code === spec)?.data[table]).find((r) => r.id === id) ?? null }];
    });
  }
  return out;
}

/** The parts to write in the ticket, in the item's language. */
export function coveredSections(stage: SyncedStage, language: Language, all: Covered | undefined): CoveredSection[] {
  if (!all) return [];
  const w = inLanguage(WORDS, language);
  const labels = coveredLabels(language);
  const form = labels.forms[stage === 'user_story' ? 'user_story' : 'functional_spec']!;
  // The specification's number only when there are several to tell apart.
  const several = new Set(Object.values(all).flatMap((list) => list.map((r) => r.spec))).size > 1;
  let room = MAX_CHARACTERS;
  return (Object.keys(TABLES) as Table[]).flatMap((table) => {
    const list = all[table];
    if (!list.length) return [];
    const lines: CoveredSection['lines'] = [];
    for (const { spec, id, row } of list) {
      const number = several ? `${spec} ${id}` : id;
      const text = row ? (table === 'requirements' ? requirement(row, labels.choices) : useCase(row, w, stage === 'user_story')) : `: ${w.gone}`;
      room -= number.length + text.length;
      if (room < 0) break;
      lines.push({ number, text });
    }
    const left = list.length - lines.length;
    return [{ title: form.fields[table]!.label, lines, more: left ? w.more.replace('{{count}}', String(left)) : null }];
  });
}

function requirement(row: Data, choices: Record<string, Record<string, string>>) {
  const priority = choices.requirement_priority?.[str(row.priority)];
  return `${priority ? ` (${priority})` : ''}: ${str(row.text)}`;
}

/** The steps are for the one who builds it: the story. */
function useCase(row: Data, w: (typeof WORDS)['en'], full: boolean) {
  const facts = [[w.actor, str(row.actor)], ...(full ? [[w.steps, str(row.steps)], [w.result, str(row.result)]] : [])];
  return [`: ${str(row.goal)}`, ...facts.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)].join('\n');
}

/**
 * US-2105: the items whose tickets a newly approved specification changes:
 * the Features it covers or covered, and the stories that name a row that is
 * now different. The others keep their ticket as it is.
 */
export async function changedBySpec(tx: Tx, spec: { id: string; projectId: string }, version: number): Promise<string[]> {
  const versions = await tx.itemVersion.findMany({
    where: { itemId: spec.id, OR: [{ number: version }, { number: { lt: version }, status: 'superseded' }] },
    orderBy: { number: 'desc' },
    take: 2,
    select: { data: true, item: { select: { code: true } } },
  });
  const [now, before] = versions.map((v) => (v.data ?? {}) as Data);
  if (!now) return [];
  const changed = new Set<string>();
  for (const table of Object.keys(TABLES) as Table[]) {
    const [a, b] = [now, before ?? {}].map((d) => new Map(rows(d[table]).map((r) => [str(r.id), JSON.stringify(Object.entries(r).sort(([x], [y]) => x.localeCompare(y)))])));
    for (const id of new Set([...a!.keys(), ...b!.keys()])) if (a!.get(id) !== b!.get(id)) changed.add(`${table}:${versions[0]!.item.code}/${id}`);
  }
  const [featuresNow, featuresBefore] = [strings(now.features), strings(before?.features)];
  const features = changed.size ? [...featuresNow, ...featuresBefore] : [...featuresNow.filter((f) => !featuresBefore.includes(f)), ...featuresBefore.filter((f) => !featuresNow.includes(f))];
  const stories = changed.size
    ? (
        await tx.itemVersion.findMany({ where: { status: 'approved', item: { projectId: spec.projectId, stage: 'user_story' } }, orderBy: { item: { code: 'asc' } }, select: { itemId: true, data: true } })
      ).filter((v) => (Object.keys(TABLES) as Table[]).some((table) => strings((v.data as Data | null)?.[table]).some((ref) => changed.has(`${table}:${ref}`))))
    : [];
  return [...new Set([...features, ...stories.map((s) => s.itemId)])];
}
