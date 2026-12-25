/** US-1805: a failed sync is explained in the same words for every tool, with the tool's own steps where it has some. */
import en from '../../../public/i18n/en.json';
import fr from '../../../public/i18n/fr.json';
import { syncCodeKey, syncStepsKey } from './sync-codes';
import { TicketNumberPipe } from './ticket-number.pipe';

const FAILURES = ['SIGN_IN_FAILED', 'NO_ACCESS', 'NOT_FOUND', 'UNREACHABLE', 'ERROR', 'REJECTED'];
const OTHERS = ['NOT_CONNECTED', 'SECRET_MISSING', 'NOT_MAPPED', 'TASKS_NOT_MAPPED', 'BUGS_NOT_MAPPED', 'MAPPING_INVALID', 'INTERNAL', 'PARENT_NOT_SENT', 'NO_ITEM'];

describe('sync failure texts', () => {
  it('has what went wrong and how to fix it for every failure of every tool, in both languages', () => {
    const codes = [...['ADO', 'JIRA', 'GITHUB_ISSUES', 'GITHUB'].flatMap((tool) => FAILURES.map((f) => `${tool}_${f}`)), ...OTHERS, 'GITHUB_NOT_MAPPED', 'GITHUB_NOT_CONNECTED'];
    for (const code of codes) {
      expect(syncCodeKey(code), code).not.toBe('other');
      for (const texts of [en.sync, fr.sync] as { code: Record<string, string>; steps: Record<string, string> }[]) {
        expect(texts.code[syncCodeKey(code)], code).toBeTruthy();
        expect(texts.steps[syncStepsKey(code)], code).toBeTruthy();
      }
    }
  });

  it('keeps one tool’s own steps to that tool', () => {
    expect(syncCodeKey('JIRA_ANSWER_LOST')).toBe('TOOL_UNREACHABLE');
    expect(syncCodeKey('GITHUB_ANSWER_LOST')).toBe('TOOL_UNREACHABLE');
    expect(syncCodeKey('GITHUB_BUSY')).toBe('TOOL_ERROR');
    expect(syncStepsKey('ADO_NO_ACCESS')).toBe('ADO_NO_ACCESS');
    expect(syncStepsKey('JIRA_NO_ACCESS')).toBe('TOOL_NO_ACCESS');
    expect(syncStepsKey('GITHUB_ISSUES_NO_ACCESS')).toBe('TOOL_NO_ACCESS');
    expect(syncCodeKey('SOMETHING_NEW')).toBe('other');
    expect(syncCodeKey(null)).toBe('other');
  });

  it('names no tool in the texts every tool shares', () => {
    const steps = (s: Record<string, string>) => Object.entries(s).filter(([k]) => !/^(ADO|GITHUB)_/.test(k));
    for (const texts of [en, fr]) {
      const shared = JSON.stringify([texts.tickets, Object.entries(texts.sync.code).filter(([k]) => !k.startsWith('GITHUB_')), steps(texts.sync.steps), texts.sync.kind.push_item, texts.dashboard.board, texts.dashboard.totals.inTool]);
      expect(shared).not.toMatch(/Azure|Jira|GitHub/);
    }
  });
});

describe('ticket numbers', () => {
  it('writes #1234 for numbered tickets and a key as it is', () => {
    const pipe = new TicketNumberPipe();
    expect(pipe.transform('1234')).toBe('#1234');
    expect(pipe.transform('ABC-12')).toBe('ABC-12');
  });
});
