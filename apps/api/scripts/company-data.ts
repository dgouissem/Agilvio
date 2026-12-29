/**
 * A pilot company's data on request (US-419). Run by a platform operator.
 * The format and the procedure are in docs/company-data.md.
 *
 *   npm run company:export -w apps/api -- --company acme-bank --out ./acme-bank-export
 *   npm run company:erase  -w apps/api -- --company acme-bank --confirm acme-bank --receipt ./acme-bank-erasure.json
 *
 * --upload also copies the export, or the receipt, to the storage container
 * "company-exports": for a job in Azure, whose own files disappear when it ends.
 *
 * Add --no-files, --no-sign-in or --no-integrations to leave Azure Blob
 * Storage, Keycloak, or the integration secrets and GitHub App installation
 * alone (for example when they were already cleaned by hand).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.js';
import { azureCompanyFiles, companyIntegrations, EXPORTS_CONTAINER, keycloakIdentity, uploadExport } from '../src/company-data/adapters.js';
import { eraseCompany, exportCompany } from '../src/company-data/company-data.js';
import { ownerClient } from './owner-client.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    company: { type: 'string' },
    out: { type: 'string' },
    confirm: { type: 'string' },
    receipt: { type: 'string' },
    upload: { type: 'boolean', default: false },
    'no-files': { type: 'boolean', default: false },
    'no-sign-in': { type: 'boolean', default: false },
    'no-integrations': { type: 'boolean', default: false },
    'backup-retention-days': { type: 'string', default: '35' },
  },
});

const command = positionals[0];
const company = values.company ?? '';
const db = ownerClient();
try {
  if (!company) throw new Error('--company <slug> is required');
  const config = loadConfig();
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '');
  const files = values['no-files'] ? undefined : azureCompanyFiles(config);

  if (command === 'export') {
    const out = values.out ?? `./${company}-export`;
    const data = await exportCompany(db, company, files);
    const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2) + '\n';
    mkdirSync(join(out, 'tables'), { recursive: true });
    writeFileSync(join(out, 'manifest.json'), json(data.manifest));
    writeFileSync(join(out, 'users.json'), json(data.users));
    for (const [table, rows] of Object.entries(data.tables)) writeFileSync(join(out, 'tables', `${table}.json`), json(rows));
    for (const f of data.files) {
      const path = join(out, 'files', f.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, f.data);
    }
    console.log(`Exported ${data.manifest.company.name}: ${Object.keys(data.tables).length} tables, ${data.manifest.users} people, ${data.manifest.files} files, to ${out}`);
    if (values.upload) {
      const name = `${company}-export-${stamp}`;
      console.log(`Uploaded ${await uploadExport(config, out, name)} files to ${EXPORTS_CONTAINER}/${name}`);
    }
  } else if (command === 'erase') {
    if (values.confirm !== company) throw new Error(`Erasing cannot be undone. Repeat the company with --confirm ${company}`);
    const receipt = await eraseCompany(db, company, {
      files,
      identity: values['no-sign-in'] ? undefined : keycloakIdentity(config),
      integrations: values['no-integrations'] ? undefined : companyIntegrations(config),
      backupRetentionDays: Number(values['backup-retention-days']),
    });
    const text = JSON.stringify(receipt, null, 2) + '\n';
    if (values.receipt) writeFileSync(values.receipt, text);
    console.log(text);
    if (values.upload) {
      const folder = mkdtempSync(join(tmpdir(), 'receipt-'));
      writeFileSync(join(folder, `${company}-erasure.json`), text);
      const name = `${company}-erasure-${stamp}`;
      // The rows are gone by now: a failed copy must not hide what else is left to do.
      await uploadExport(config, folder, name)
        .then(() => console.log(`Uploaded the receipt to ${EXPORTS_CONTAINER}/${name}`))
        .catch((e: unknown) => console.error(`The receipt was not uploaded, copy it from above: ${e instanceof Error ? e.message : e}`));
    }
    if (receipt.notDone.length) throw new Error(`The company's rows are deleted, but these steps failed and must be finished by hand:\n- ${receipt.notDone.join('\n- ')}`);
  } else {
    throw new Error('Use "export" or "erase"');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
