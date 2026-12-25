/**
 * Epic 8, F8.1 Release 2 readiness: every change to a connection and every
 * push to an outside tool is audited (US-802), and the security review of
 * the new connections (US-804, docs/security-review-release2.md) holds:
 * stand-ins are refused in production, and the API's role cannot delete the
 * records of what it sent, published, proposed or linked. The dashboard
 * (US-801) and company data (US-805) are tested with their features.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, productionProblems } from '../src/config.js';
import { apiRoleClient } from './helpers.js';

const src = join(import.meta.dirname, '../src');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? (n === 'generated' ? [] : files(join(dir, n))) : n.endsWith('.ts') ? [join(dir, n)] : []));
const source = files(src).map((f) => readFileSync(f, 'utf8')).join('\n');

describe('US-802 integrations are accountable', () => {
  // What happens to a connection or goes out to a tool, and the audit action that records it.
  const AUDITED: Record<string, string[]> = {
    'connect, change or disconnect Azure DevOps or GitHub': ['integration.connected', 'integration.updated', 'integration.disconnected'],
    'test a connection': ['integration.tested'],
    'choose GitHub repositories or the publish method': ['integration.repositories_chosen', 'integration.publish_method_changed'],
    'map or unmap a project': ['project.tool_mapped', 'project.tool_unmapped', 'project.github_mapped', 'project.github_unmapped', 'project.code_repositories_changed'],
    'send an item to Azure DevOps': ['item.sent_to_tool', 'item.updated_in_tool', 'item.linked_to_ticket', 'project.tool_backfill'],
    'read back from Azure DevOps': ['project.read_from_tool', 'ticket_proposal.opened', 'ticket_proposal.applied', 'ticket_proposal.kept_approved'],
    'publish to GitHub': ['item.published_to_github', 'project.prompts_published_to_github', 'project.github_publish_all'],
    'link code': ['item.code_linked', 'item.code_unlinked'],
    'a sync job fails, is retried or fixed by hand': ['sync_job.failed', 'sync_job.retried', 'sync_job.resolved'],
    'AI settings': ['tenant.ai_switched', 'tenant.ai_limit_changed', 'project.ai_switched'],
  };

  it('every one of them writes its audit action', () => {
    for (const [what, actions] of Object.entries(AUDITED)) {
      for (const action of actions) expect(source.includes(`'${action}'`), `${what}: ${action}`).toBe(true);
    }
  });
});

describe('US-804 security review of the new connections', () => {
  it('refuses stand-ins and plain http in production', () => {
    const dev = loadConfig({ ...process.env, NODE_ENV: 'test' });
    expect(productionProblems(dev, 'test')).toEqual([]);
    const risky = { ...dev, ADO_API: 'fake', GITHUB_API: 'fake', JIRA_API: 'fake', LINK_CHECK: 'fake', AI_PROVIDER: 'fake', SECRET_STORE: 'local', FILE_SCAN: 'skip', API_PUBLIC_URL: 'http://api.example' } as typeof dev;
    expect(productionProblems(risky, 'production')).toEqual(['ADO_API=fake', 'GITHUB_API=fake', 'JIRA_API=fake', 'LINK_CHECK=fake', 'AI_PROVIDER=fake', 'SECRET_STORE=local', 'FILE_SCAN=skip', 'API_PUBLIC_URL must be https']);
    expect(() => loadConfig({ ...process.env, NODE_ENV: 'production', GITHUB_API: 'fake' })).toThrow(/Not allowed in production: .*GITHUB_API=fake/);
  });

  it("the API's role cannot delete what was sent, published, proposed, suggested or linked", async () => {
    const db = await apiRoleClient();
    try {
      for (const table of ['sync_jobs', 'external_references', 'tool_proposals', 'code_links', 'ai_suggestions', 'agent_handoffs', 'ai_requests', 'integration_connections', 'audit_events']) {
        const [{ allowed }] = (await db.query(`SELECT has_table_privilege(current_user, $1, 'DELETE') AS allowed`, [table])).rows;
        expect(allowed, table).toBe(false);
      }
    } finally {
      await db.end();
    }
  });

  it('keeps integration secrets out of the database: only a name is stored', () => {
    const schema = readFileSync(join(import.meta.dirname, '../prisma/schema.prisma'), 'utf8');
    const start = schema.indexOf('model IntegrationConnection {');
    const connection = schema.slice(start, schema.indexOf('\n}', start)).replace(/^\s*\/\/\/.*$/gm, '');
    expect(connection).toMatch(/secretRef\s+String\?/);
    expect(connection).not.toMatch(/\b(token|password|secretValue|privateKey)\b/i);
  });
});
