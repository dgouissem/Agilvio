/**
 * US-501 AI provider blind test: the parts that need no network, so they can
 * be tested. scripts/ai-blind-test.ts runs it against real providers.
 *
 * Testers score drafts labelled A, B, C without knowing which provider wrote
 * which; the labels are shuffled per item and the key is kept in a separate
 * file until scoring is done.
 */

export interface BlindItem {
  id: string;
  language: 'en' | 'fr';
  code: string;
  title: string;
  text: string;
}

export interface BlindItemsFile {
  /** true for items written for the test. Real pilot items need a consent reference (Q5). */
  synthetic: boolean;
  items: BlindItem[];
}

/** Names, emails, phone numbers and IBANs are removed before any text leaves the platform (Q5). */
export function anonymise(text: string, names: readonly string[] = []): string {
  let out = text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[EMAIL]')
    .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, '[IBAN]')
    .replace(/(?<![\w-])\+?\d[\d .-]{7,}\d(?![\w-])/g, '[PHONE]');
  const sorted = [...names].map((n) => n.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), '[PERSON]');
  }
  return out;
}

/** Small seeded random numbers, so a run can be repeated exactly. */
export function seededRandom(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const LABELS = ['A', 'B', 'C', 'D', 'E'] as const;

/** For each item, which label each provider gets. */
export function assignLabels(itemIds: readonly string[], providers: readonly string[], seed: number) {
  if (providers.length > LABELS.length) throw new Error(`At most ${LABELS.length} providers`);
  const random = seededRandom(seed);
  const key: Record<string, Record<string, string>> = {};
  for (const id of itemIds) {
    const order = [...providers];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    key[id] = Object.fromEntries(order.map((p, i) => [LABELS[i], p]));
  }
  return key;
}

export interface DraftRecord {
  itemId: string;
  provider: string;
  label: string;
  text: string;
  finish: string;
  inputTokens: number;
  outputTokens: number;
  costEur: number;
  durationMs: number;
  error?: string;
}

export interface ScoreRow {
  itemId: string;
  label: string;
  tester: string;
  /** 1 to 5 each */
  usefulness: number;
  faithfulness: number;
  language: number;
}

export const SCORE_HEADER = 'item_id,label,tester,usefulness_1_to_5,faithfulness_1_to_5,language_1_to_5,comment';

/** Reads the filled-in scores sheet; blank rows are skipped, bad values are reported. */
export function parseScores(csv: string): ScoreRow[] {
  const lines = csv.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim());
  if (lines[0]?.trim() !== SCORE_HEADER) throw new Error(`scores.csv must start with: ${SCORE_HEADER}`);
  const rows: ScoreRow[] = [];
  lines.slice(1).forEach((line, i) => {
    const [itemId, label, tester, u, f, l] = splitCsv(line);
    if (![u, f, l].some((v) => v?.trim())) return;
    const nums = [u, f, l].map(Number);
    if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > 5)) {
      throw new Error(`scores.csv line ${i + 2}: scores must be whole numbers from 1 to 5`);
    }
    rows.push({ itemId, label, tester: tester || 'unnamed', usefulness: nums[0], faithfulness: nums[1], language: nums[2] });
  });
  return rows;
}

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

export interface ProviderResult {
  provider: string;
  drafts: number;
  failures: number;
  scored: number;
  usefulness: number;
  faithfulness: number;
  language: number;
  overall: number;
  overallEn: number | null;
  overallFr: number | null;
  avgCostEur: number;
  avgSeconds: number;
}

/** Joins the scores with the key: averages per provider, overall and per language. */
export function summarise(
  items: readonly BlindItem[],
  drafts: readonly DraftRecord[],
  scores: readonly ScoreRow[],
): ProviderResult[] {
  const language = new Map(items.map((i) => [i.id, i.language]));
  const providerOf = new Map(drafts.map((d) => [`${d.itemId}/${d.label}`, d.provider]));
  const providers = [...new Set(drafts.map((d) => d.provider))].sort();
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  return providers.map((provider) => {
    const mine = drafts.filter((d) => d.provider === provider);
    const ok = mine.filter((d) => !d.error);
    const rated = scores.filter((s) => providerOf.get(`${s.itemId}/${s.label}`) === provider);
    const overallOf = (rows: ScoreRow[]) => mean(rows.map((r) => (r.usefulness + r.faithfulness + r.language) / 3));
    const byLang = (lang: 'en' | 'fr') => {
      const rows = rated.filter((r) => language.get(r.itemId) === lang);
      return rows.length ? round(overallOf(rows)) : null;
    };
    return {
      provider,
      drafts: mine.length,
      failures: mine.length - ok.length,
      scored: rated.length,
      usefulness: round(mean(rated.map((r) => r.usefulness))),
      faithfulness: round(mean(rated.map((r) => r.faithfulness))),
      language: round(mean(rated.map((r) => r.language))),
      overall: round(overallOf(rated)),
      overallEn: byLang('en'),
      overallFr: byLang('fr'),
      avgCostEur: round(mean(ok.map((d) => d.costEur)), 5),
      avgSeconds: round(mean(ok.map((d) => d.durationMs / 1000)), 1),
    };
  });
}

const round = (n: number, digits = 2) => (Number.isFinite(n) ? Number(n.toFixed(digits)) : NaN);

export const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
