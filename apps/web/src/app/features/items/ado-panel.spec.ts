/** US-1106: a development plan shows its tasks as the Azure DevOps board does. */
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { AzureDevOpsApi, type ItemAdo } from '../../core/azure-devops.api';
import { ItemsApi } from '../../core/items.api';
import { AdoPanel } from './ado-panel';

const task = (key: string, extra: Partial<NonNullable<ItemAdo['tasks']>[number]> = {}) => ({
  taskKey: key,
  title: `Title ${key}`,
  workItemId: Number(key.slice(4)) + 100,
  url: `https://dev.azure.com/acme/p/_workitems/edit/${Number(key.slice(4)) + 100}`,
  sentVersion: 1,
  removedAt: null,
  removedHow: null,
  adoState: 'New',
  adoAssignee: null,
  adoRemainingWork: 8,
  readAt: '2026-12-24T10:00:00Z',
  missing: false,
  ...extra,
});

function show(ado: ItemAdo) {
  TestBed.configureTestingModule({
    imports: [AdoPanel, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    providers: [
      { provide: AzureDevOpsApi, useValue: {} },
      { provide: ItemsApi, useValue: {} },
    ],
  });
  const fixture = TestBed.createComponent(AdoPanel);
  fixture.componentRef.setInput('projectId', 'p1');
  fixture.componentRef.setInput('itemId', 'plan-1');
  fixture.componentRef.setInput('ado', ado);
  fixture.componentRef.setInput('canAdminister', true);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const base: ItemAdo = { mapped: true, reference: null, lastSend: null, proposal: null, tasks: [], lastTasksSend: null, tasksPlan: null };

describe('AdoPanel for a development plan', () => {
  it('lists the tasks with state, assignee and remaining work, and marks removed ones', () => {
    const el = show({
      ...base,
      tasks: [task('TSK-01', { adoState: 'Active', adoAssignee: 'Dana Developer', adoRemainingWork: 5 }), task('TSK-02', { removedAt: '2026-12-24T11:00:00Z', removedHow: 'state', adoState: 'Removed' })],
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

describe('AdoPanel for an implementation record (US-1406)', () => {
  it('shows the plan’s tasks as the board has them, naming the plan', () => {
    const el = show({ ...base, tasks: [task('TSK-01', { adoState: 'Active', adoRemainingWork: 3 })], tasksPlan: { id: 'p', code: 'DP-0001' } });
    expect(el.querySelector('p.hint')?.textContent).toContain('The tasks of development plan DP-0001 on the Azure DevOps board');
    expect(el.querySelector('table.tasks tbody tr')?.textContent).toContain('Active');
  });
});
