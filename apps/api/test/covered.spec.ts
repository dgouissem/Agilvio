/** F21.2: how requirements and use cases are written in a ticket. */
import { describe, expect, it } from 'vitest';
import { platformValues } from '../src/integrations/azure-devops/content.js';
import { adfText } from '../src/integrations/jira/adf.js';
import { jiraContent } from '../src/integrations/jira/content.js';
import { coveredSections, type Covered } from '../src/integrations/project-tools/covered.js';

const fr = (spec: string, id: string, text: string, priority = 'must') => ({ spec, id, row: { id, text, priority } });
const list = (requirements: Covered['requirements'], use_cases: Covered['use_cases'] = []): Covered => ({ requirements, use_cases });

describe('requirements and use cases in a ticket', () => {
  it('are in the language of the item', () => {
    const [requirements, useCases] = coveredSections('user_story', 'fr', list([fr('FS-0001', 'FR-01', 'Le lien expire', 'should')], [{ spec: 'FS-0001', id: 'UC-01', row: { id: 'UC-01', goal: 'Ouvrir', actor: '', steps: 'Cliquer', result: '' } }]));
    expect(requirements!.lines).toEqual([{ number: 'FR-01', text: ' (Souhaitable): Le lien expire' }]);
    expect(useCases!.lines).toEqual([{ number: 'UC-01', text: ': Ouvrir\nÉtapes: Cliquer' }]);
  });

  it('name the specification only when there are several', () => {
    const [s] = coveredSections('feature', 'en', list([fr('FS-0001', 'FR-01', 'A'), fr('FS-0002', 'FR-01', 'B')]));
    expect(s!.lines.map((l) => l.number)).toEqual(['FS-0001 FR-01', 'FS-0002 FR-01']);
  });

  it('leave a ticket without any as it was', () => {
    expect(coveredSections('feature', 'en', list([]))).toEqual([]);
    expect(coveredSections('epic', 'en', undefined)).toEqual([]);
  });

  it('stay within what a Jira description can hold, and say how many are left out', () => {
    const covered = list(Array.from({ length: 30 }, (_, i) => fr('FS-0001', `FR-${i + 1}`, 'x'.repeat(2000))));
    const item = { id: 'i', projectId: 'p', code: 'FE-0001', title: 'T', stage: 'feature' as const, version: 1, language: 'en' as const, tags: [], data: {}, covered };
    const jira = jiraContent(item, 'https://p.example').description;
    expect(JSON.stringify(jira).length).toBeLessThan(32_767);
    expect(adfText(jira)).toContain('- 25 more on the platform');
    expect(platformValues(item, 'https://p.example').description).toContain('<li>25 more on the platform</li>');
  });
});
