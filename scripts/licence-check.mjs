#!/usr/bin/env node
/**
 * Licence scan (US-420): every package the API and the web app ship with
 * must have a licence on the allowed list, or a reviewed exception in
 * licence-exceptions.json. Runs in CI on every build.
 *
 *   node scripts/licence-check.mjs [--report licence-report.csv]
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

/** Permissive licences: use, change and ship without sharing our code. */
const ALLOWED = new Set([
  'MIT', 'MIT-0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Apache-2.0',
  'BlueOak-1.0.0', 'Unlicense', 'CC0-1.0', 'CC-BY-4.0', 'Python-2.0', 'Zlib',
]);

const exceptions = JSON.parse(readFileSync(new URL('../licence-exceptions.json', import.meta.url), 'utf8'));
// Through a shell, because npm is npm.cmd on Windows.
const packages = JSON.parse(execSync('npm query .prod', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

/** The licence as one SPDX expression, from the forms package.json files use. */
function licenceOf(p) {
  const raw = p.license ?? p.licenses;
  if (!raw) return '';
  if (typeof raw === 'string') return raw;
  const list = (Array.isArray(raw) ? raw : [raw]).map((l) => (typeof l === 'string' ? l : l.type)).filter(Boolean);
  return list.join(' OR ');
}

/** True when the expression can be satisfied with allowed licences. */
function allowed(expression) {
  const text = expression.replace(/[()]/g, ' ').trim();
  if (!text) return false;
  // "A OR B": one allowed is enough. "A AND B": all must be.
  return text.split(/\s+OR\s+/i).some((alt) => alt.split(/\s+AND\s+/i).every((l) => ALLOWED.has(l.trim())));
}

const rows = [];
const problems = [];
for (const p of packages) {
  // Our own workspaces.
  if (!p.location || p.location.startsWith('apps/')) continue;
  const licence = licenceOf(p);
  const exception = exceptions[p.name];
  const ok = allowed(licence) || (exception && exception.licence === licence);
  rows.push([p.name, p.version, licence || 'UNKNOWN', ok ? (exception && !allowed(licence) ? 'exception' : 'allowed') : 'REFUSED']);
  if (!ok) problems.push(`${p.name}@${p.version}: ${licence || 'no licence declared'}`);
}

const report = process.argv.indexOf('--report');
if (report > 0) {
  const csv = ['package,version,licence,result', ...rows.sort().map((r) => r.map((c) => `"${c}"`).join(','))].join('\n');
  writeFileSync(process.argv[report + 1], csv + '\n');
}
console.log(`${rows.length} packages checked.`);
if (problems.length) {
  console.error(`Licences not on the allowed list (add a reviewed entry to licence-exceptions.json, or replace the package):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
