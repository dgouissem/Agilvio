/**
 * US-501 AI provider blind test. See docs/ai.md, "Choosing the provider".
 *
 *   npm run ai:blind-test -- run --items blind-test/sample-items.json \
 *       --providers blind-test/providers.json --out ../../blind-test-run [--names names.txt] [--seed 7] [--consent "ref"]
 *   npm run ai:blind-test -- reveal --dir ../../blind-test-run
 *
 * run    sends each item (anonymised) to every provider, writes sheet.md and
 *        scores.csv for the testers, and key.json for the organiser only.
 * reveal joins the filled scores.csv with key.json and writes results.md.
 *
 * Items that are not marked synthetic are real pilot items: the run refuses
 * them unless --consent names the pilot company's written consent (Q5).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  anonymise,
  assignLabels,
  csvCell,
  parseScores,
  SCORE_HEADER,
  summarise,
  type BlindItemsFile,
  type DraftRecord,
} from '../src/ai/blind-test.js';
import { PromptLibrary } from '../src/ai/prompts.js';
import { AiProviderError } from '../src/ai/provider.js';
import { createProvider, type ProviderSettings } from '../src/ai/providers/index.js';

interface CandidateConfig {
  /** Name shown in the results, e.g. "mistral-large". */
  name: string;
  provider: 'anthropic' | 'azure-openai' | 'mistral' | 'fake';
  model?: string;
  baseUrl?: string;
  /** Environment variable holding the key; keys are never written in the file. */
  apiKeyEnv?: string;
  priceInputEurPerMTok: number;
  priceOutputEurPerMTok: number;
  /** EU data terms, filled in from each provider's contract (recorded in the ADR). */
  dataTerms: { region: string; retention: string; usedForTraining: string; termsUrl: string };
}

const [command, ...rest] = process.argv.slice(2);
const { values: args } = parseArgs({
  args: rest,
  options: {
    items: { type: 'string' },
    providers: { type: 'string' },
    out: { type: 'string' },
    dir: { type: 'string' },
    names: { type: 'string' },
    seed: { type: 'string', default: String(Date.now() % 100000) },
    consent: { type: 'string' },
  },
});

const readJson = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;

async function run() {
  if (!args.items || !args.providers || !args.out) throw new Error('run needs --items, --providers and --out');
  const file = readJson<BlindItemsFile>(args.items);
  if (!file.synthetic && !args.consent) {
    throw new Error('These are real pilot items. Add --consent "<reference of the written consent>" (decision Q5).');
  }
  const candidates = readJson<CandidateConfig[]>(args.providers);
  const names = args.names ? readFileSync(args.names, 'utf8').split('\n') : [];
  const seed = Number(args.seed);
  const library = PromptLibrary.load();
  const key = assignLabels(
    file.items.map((i) => i.id),
    candidates.map((c) => c.name),
    seed,
  );

  const drafts: DraftRecord[] = [];
  for (const c of candidates) {
    const settings: ProviderSettings = {
      AI_PROVIDER: c.provider,
      AI_MODEL: c.model,
      AI_API_KEY: c.apiKeyEnv ? process.env[c.apiKeyEnv] : undefined,
      AI_BASE_URL: c.baseUrl,
      AI_REGION: c.dataTerms.region,
      AI_DATA_TERMS_URL: c.dataTerms.termsUrl,
      AI_DATA_TERMS_VERSION: '1',
      AI_TIMEOUT_SECONDS: 180,
    };
    const provider = createProvider(settings)!;
    for (const item of file.items) {
      const label = Object.entries(key[item.id]).find(([, p]) => p === c.name)![0];
      const prompt = library.render('blind-test-draft', {
        language: item.language === 'fr' ? 'French' : 'English',
        code: item.code,
        title: anonymise(item.title, names),
        text: anonymise(item.text, names),
      });
      const started = Date.now();
      try {
        const a = await provider.ask({ system: prompt.system, user: prompt.user, maxOutputTokens: prompt.maxOutputTokens });
        drafts.push({
          itemId: item.id,
          provider: c.name,
          label,
          text: a.text,
          finish: a.finish,
          inputTokens: a.inputTokens,
          outputTokens: a.outputTokens,
          costEur: (a.inputTokens * c.priceInputEurPerMTok + a.outputTokens * c.priceOutputEurPerMTok) / 1_000_000,
          durationMs: Date.now() - started,
        });
      } catch (e) {
        const code = e instanceof AiProviderError ? e.code : 'PROVIDER_ERROR';
        drafts.push({ itemId: item.id, provider: c.name, label, text: '', finish: 'failed', inputTokens: 0, outputTokens: 0, costEur: 0, durationMs: Date.now() - started, error: code });
      }
      console.log(`${c.name} ${item.id}: ${drafts[drafts.length - 1].error ?? drafts[drafts.length - 1].finish}`);
    }
  }

  mkdirSync(args.out, { recursive: true });
  const sheet: string[] = [
    '# AI provider blind test: drafts to score',
    '',
    'Score each draft from 1 (poor) to 5 (excellent) in scores.csv:',
    '- usefulness: how much of it you would keep;',
    '- faithfulness: it uses only the request and invents nothing;',
    '- language: clear, correct, in the right language.',
    '',
  ];
  const csv = [SCORE_HEADER];
  for (const item of file.items) {
    sheet.push(`## ${item.id} (${item.language.toUpperCase()}): ${anonymise(item.title, names)}`, '', '> ' + anonymise(item.text, names).split('\n').join('\n> '), '');
    const labels = Object.keys(key[item.id]).sort();
    for (const label of labels) {
      const d = drafts.find((x) => x.itemId === item.id && x.label === label)!;
      sheet.push(`### Draft ${label}`, '', d.error ? '_No draft: the provider failed._' : d.text.trim() || '_Empty answer._', '');
      if (!d.error) csv.push([item.id, label, '', '', '', '', ''].map(csvCell).join(','));
    }
  }
  writeFileSync(join(args.out, 'sheet.md'), sheet.join('\n'));
  writeFileSync(join(args.out, 'scores.csv'), csv.join('\n') + '\n');
  writeFileSync(
    join(args.out, 'key.json'),
    JSON.stringify({ seed, consent: args.consent ?? null, synthetic: file.synthetic, items: file.items, candidates, drafts }, null, 2),
  );
  console.log(`\nGive testers sheet.md and scores.csv. Keep key.json with the organiser until scoring is done.`);
}

function reveal() {
  if (!args.dir) throw new Error('reveal needs --dir');
  const key = readJson<{ items: BlindItemsFile['items']; candidates: CandidateConfig[]; drafts: DraftRecord[]; synthetic: boolean; consent: string | null }>(
    join(args.dir, 'key.json'),
  );
  const scores = parseScores(readFileSync(join(args.dir, 'scores.csv'), 'utf8'));
  const results = summarise(key.items, key.drafts, scores);
  const terms = new Map(key.candidates.map((c) => [c.name, c.dataTerms]));
  const fmt = (n: number | null) => (n === null || Number.isNaN(n) ? '–' : String(n));
  const lines = [
    '# AI provider blind test: results',
    '',
    `Items: ${key.items.length} (${key.synthetic ? 'written for the test' : `real pilot items, consent: ${key.consent}`}). Scores: ${scores.length}.`,
    '',
    '| Provider | Overall | English | French | Usefulness | Faithfulness | Language | Cost per draft (EUR) | Seconds per draft | Failures |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...results.map((r) =>
      `| ${r.provider} | ${fmt(r.overall)} | ${fmt(r.overallEn)} | ${fmt(r.overallFr)} | ${fmt(r.usefulness)} | ${fmt(r.faithfulness)} | ${fmt(r.language)} | ${fmt(r.avgCostEur)} | ${fmt(r.avgSeconds)} | ${r.failures} of ${r.drafts} |`,
    ),
    '',
    '## EU data terms',
    '',
    '| Provider | Where data is processed | Retention | Used for training | Terms |',
    '|---|---|---|---|---|',
    ...results.map((r) => {
      const t = terms.get(r.provider);
      return `| ${r.provider} | ${t?.region ?? ''} | ${t?.retention ?? ''} | ${t?.usedForTraining ?? ''} | ${t?.termsUrl ?? ''} |`;
    }),
    '',
    'Record the choice in docs/adr/0004-ai-provider-choice.md.',
  ];
  writeFileSync(join(args.dir, 'results.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

try {
  if (command === 'run') await run();
  else if (command === 'reveal') reveal();
  else throw new Error('Usage: ai:blind-test run|reveal ...');
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
