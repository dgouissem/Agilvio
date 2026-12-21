/** US-407: an item shows its own records and those of its parents. */
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { RecordsApi, type ItemRecords, type ProjectRecord } from '../../core/records.api';
import { RecordsPanel } from './records-panel';

const record = (over: Partial<ProjectRecord>): ProjectRecord => ({
  id: 'r1',
  kind: 'risk',
  code: 'RISK-0001',
  title: 'Camera quality poor on old phones',
  description: null,
  status: 'open',
  ownerId: null,
  ownerName: 'Bea Analyst',
  likelihood: 'medium',
  impact: 'high',
  mitigation: null,
  dueDate: null,
  createdAt: '',
  updatedAt: '',
  ...over,
});

async function render(data: ItemRecords) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [RecordsPanel, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    providers: [{ provide: RecordsApi, useValue: { forItem: async () => data } }],
  });
  const fixture = TestBed.createComponent(RecordsPanel);
  fixture.componentRef.setInput('projectId', 'p1');
  fixture.componentRef.setInput('itemId', 'i1');
  fixture.componentRef.setInput('members', []);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('RecordsPanel', () => {
  it('shows own and inherited records, and where inherited ones come from', async () => {
    const el = await render({
      direct: [record({ kind: 'dependency', id: 'd1', code: 'DEP-0001', title: 'Vendor sandbox', likelihood: null, impact: null, dueDate: '2027-03-01' })],
      inherited: [{ ...record({}), via: [{ id: 'e1', code: 'EP-0001', title: 'Digital onboarding' }] }],
      canEdit: true,
    });
    const text = el.textContent ?? '';
    expect(text).toContain('DEP-0001');
    expect(text).toContain('Needed by 2027-03-01');
    expect(text).toContain('From parent items');
    expect(text).toContain('Likelihood Medium, impact High');
    expect(text).toContain('From EP-0001');
    expect(text).toContain('Add a risk');
    // Inherited records are changed on the item they belong to.
    expect([...el.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Unlink')).toHaveLength(1);
  });

  it('offers no changes to view-only roles', async () => {
    const el = await render({ direct: [record({})], inherited: [], canEdit: false });
    expect(el.querySelectorAll('button').length).toBe(0);
  });
});
