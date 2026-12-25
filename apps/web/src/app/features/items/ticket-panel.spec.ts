/** US-1106: a development plan shows its tasks as the Azure DevOps board does. */
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { TicketsApi, type ItemTicket } from '../../core/tickets.api';
import { ItemsApi } from '../../core/items.api';
import { TicketPanel } from './ticket-panel';

const task = (key: string, extra: Partial<NonNullable<ItemTicket['tasks']>[number]> = {}) => ({
  taskKey: key,
  title: `Title ${key}`,
  ticketId: String(Number(key.slice(4)) + 100),
  url: `https://dev.azure.com/acme/p/_workitems/edit/${Number(key.slice(4)) + 100}`,
  sentVersion: 1,
  removedAt: null,
  removedHow: null,
  boardState: 'New',
  boardAssignee: null,
  boardRemainingWork: 8,
  readAt: '2026-12-24T10:00:00Z',
  missing: false,
  ...extra,
});

function show(ticket: ItemTicket) {
  TestBed.configureTestingModule({
    imports: [TicketPanel, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    providers: [
      { provide: TicketsApi, useValue: {} },
      { provide: ItemsApi, useValue: {} },
    ],
  });
  const fixture = TestBed.createComponent(TicketPanel);
  fixture.componentRef.setInput('projectId', 'p1');
  fixture.componentRef.setInput('itemId', 'plan-1');
  fixture.componentRef.setInput('ticket', ticket);
  fixture.componentRef.setInput('canAdminister', true);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const base: ItemTicket = { tool: 'azure_devops', mapped: true, reference: null, lastSend: null, proposal: null, tasks: [], lastTasksSend: null, tasksPlan: null };

describe('TicketPanel for a development plan', () => {
  it('lists the tasks with state, assignee and remaining work, and marks removed ones', () => {
    const el = show({
      ...base,
      tasks: [task('TSK-01', { boardState: 'Active', boardAssignee: 'Dana Developer', boardRemainingWork: 5 }), task('TSK-02', { removedAt: '2026-12-24T11:00:00Z', removedHow: 'state', boardState: 'Removed' })],
      lastTasksSend: { status: 'succeeded', errorCode: null, createdAt: '2026-12-24T09:00:00Z' },
    });
    const rows = [...el.querySelectorAll('table.tasks tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('TSK-01 Title TSK-01');
    expect(rows[0]!.textContent).toContain('Dana Developer');
    expect(rows[0]!.querySelector('a')?.getAttribute('href')).toBe('https://dev.azure.com/acme/p/_workitems/edit/101');
    expect(rows[1]!.classList).toContain('removed');
    expect(rows[1]!.textContent).toContain('Removed');
    // A plan has no work item of its own to link.
    expect(el.querySelector('form.link')).toBeNull();
  });

  it('says when the tasks will arrive, and when sending failed', () => {
    expect(show(base).textContent).toContain('The tasks go to the board when the plan is approved.');
    TestBed.resetTestingModule();
    const failed = show({ ...base, lastTasksSend: { status: 'failed', errorCode: 'TASKS_NOT_MAPPED', createdAt: '2026-12-24T09:00:00Z' } });
    expect(failed.querySelector('[role="alert"]')?.textContent).toContain('The project sends no development plan tasks');
  });
});

describe('TicketPanel for an implementation record (US-1406)', () => {
  it('shows the plan’s tasks as the board has them, naming the plan', () => {
    const el = show({ ...base, tasks: [task('TSK-01', { boardState: 'Active', boardRemainingWork: 3 })], tasksPlan: { id: 'p', code: 'DP-0001' } });
    expect(el.querySelector('p.hint')?.textContent).toContain('The tasks of development plan DP-0001 on the Azure DevOps board');
    expect(el.querySelector('table.tasks tbody tr')?.textContent).toContain('Active');
  });
});

describe('TicketPanel for a QA validation (US-1505, US-1506)', () => {
  const defect = (key: string, extra: Partial<NonNullable<ItemTicket['defects']>[number]> = {}) => ({
    defectKey: key,
    title: `Title ${key}`,
    severity: 'major' as const,
    ticketId: String(Number(key.slice(4)) + 200),
    url: `https://dev.azure.com/acme/p/_workitems/edit/${Number(key.slice(4)) + 200}`,
    removedAt: null,
    boardState: 'Active',
    boardAssignee: null,
    readAt: '2026-12-24T10:00:00Z',
    missing: false,
    fixedOnBoard: false,
    ...extra,
  });

  it('lists the defects’ Bugs with state and assignee, and marks the ones closed on the board as fixed', () => {
    const el = show({ ...base, tasks: null, defects: [defect('DEF-01', { boardAssignee: 'Dana Developer' }), defect('DEF-02', { boardState: 'Closed', fixedOnBoard: true })], lastDefectsSend: null });
    const rows = [...el.querySelectorAll('table.tasks tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('DEF-01 Title DEF-01');
    expect(rows[0]!.textContent).toContain('Dana Developer');
    expect(rows[0]!.textContent).not.toContain('Fixed on the board');
    expect(rows[1]!.textContent).toContain('Fixed on the board');
    expect(rows[1]!.querySelector('a')?.getAttribute('href')).toBe('https://dev.azure.com/acme/p/_workitems/edit/202');
  });

  it('says when the defects will go, and when sending failed', () => {
    expect(show({ ...base, tasks: null, defects: [] }).textContent).toContain('Each defect goes to the board as a bug');
    TestBed.resetTestingModule();
    const failed = show({ ...base, tasks: null, defects: [], lastDefectsSend: { status: 'failed', errorCode: 'BUGS_NOT_MAPPED', createdAt: '2026-12-24T09:00:00Z' } });
    expect(failed.querySelector('[role="alert"]')?.textContent).toContain('The defects could not be sent.');
  });
});

describe('TicketPanel for another tool (US-1807)', () => {
  it('uses the tool’s name and its ticket keys', () => {
    const el = show({ ...base, tool: 'jira', tasks: [task('TSK-01', { ticketId: 'MOB-7' })] });
    expect(el.querySelector('h2')?.textContent).toContain('Jira Cloud');
    expect(el.querySelector('table.tasks a')?.textContent).toBe('MOB-7');
    expect(el.textContent).not.toContain('Azure DevOps');
  });
});

describe('TicketPanel for an Epic that is only a label', () => {
  it('says so instead of offering to link a ticket', () => {
    const el = show({ ...base, tool: 'jira', tasks: null, asLabel: true });
    expect(el.textContent).toContain('its code is a label on the tickets of its Features');
    expect(el.querySelector('form.link')).toBeNull();
  });
});
