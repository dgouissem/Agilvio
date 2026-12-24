/**
 * US-1503: results of automated cases from a JUnit XML report (decision
 * Q3). Only <testcase> elements are read, with their name and class name
 * and whether they hold a <failure>, <error> or <skipped>. Nothing in the
 * file is fetched or expanded: no DTD, no external entity, only the five
 * XML entities and character references are decoded.
 */

export type JUnitResult = 'passed' | 'failed' | 'not_run';

export interface JUnitCase {
  /** "classname name", as a person would recognise the test. */
  test: string;
  result: JUnitResult;
}

/** The largest report read, in characters. */
export const JUNIT_MAX_LENGTH = 5_000_000;

const ENTITY: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (_, e: string) => {
    if (e[0] !== '#') return ENTITY[e.toLowerCase()] ?? '';
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

function attribute(tag: string, name: string) {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag);
  return m ? decode(m[2] ?? m[3] ?? '').trim() : '';
}

export function parseJUnit(xml: string): JUnitCase[] {
  // Text that may quote other tags: CDATA, comments, and test output.
  const clean = xml
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(system-out|system-err)\b[\s\S]*?<\/\1>/g, '');
  const out: JUnitCase[] = [];
  const testcase = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of clean.matchAll(testcase)) {
    const tag = m[1] ?? '';
    const body = m[3] ?? '';
    const name = attribute(tag, 'name');
    const className = attribute(tag, 'classname');
    const result: JUnitResult = /<(failure|error)\b/.test(body) ? 'failed' : /<skipped\b/.test(body) ? 'not_run' : 'passed';
    out.push({ test: [className, name].filter(Boolean).join(' ') || '(no name)', result });
  }
  return out;
}

/** The TC number a test names, such as "TC-03" in "IdUploadTest TC-3 rejects expired cards". */
export function caseNumber(test: string): number | null {
  const m = /(?<![A-Za-z0-9])TC[-_ ]?0*(\d{1,4})(?!\d)/i.exec(test);
  return m ? Number(m[1]) : null;
}

/**
 * Matches the tests to the strategy's cases by TC number. Several tests of
 * one case: failed if any failed, else passed if any passed, else not run.
 * Tests naming no case, or a case the strategy lacks, are listed, never guessed.
 */
export function matchJUnit(cases: string[], tests: JUnitCase[]) {
  const byNumber = new Map(cases.map((c) => [caseNumber(c), c] as const).filter((e): e is [number, string] => e[0] !== null));
  const found = new Map<string, { case: string; result: JUnitResult; tests: string[] }>();
  const unmatched: string[] = [];
  for (const t of tests) {
    const n = caseNumber(t.test);
    const id = n === null ? undefined : byNumber.get(n);
    if (!id) {
      unmatched.push(t.test);
      continue;
    }
    const entry = found.get(id) ?? { case: id, result: t.result, tests: [] };
    entry.tests.push(t.test);
    if (t.result === 'failed' || (t.result === 'passed' && entry.result === 'not_run')) entry.result = t.result;
    found.set(id, entry);
  }
  return { matched: cases.flatMap((c) => (found.has(c) ? [found.get(c)!] : [])), unmatched };
}
