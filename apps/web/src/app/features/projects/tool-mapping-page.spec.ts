/** US-1804: one mapping page for every tool, with the problems shown before saving. */
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { MAPPED_FIELDS, TicketsApi, type MappingCheck, type MappingDraft, type ProjectTypes, type ToolMappingState, type ToolProjectDetails } from '../../core/tickets.api';
import { ToolMappingPage } from './tool-mapping-page';

const fields = Object.fromEntries(MAPPED_FIELDS.map((f) => [f, f === 'title' ? 'summary' : f === 'state' ? 'status' : null])) as ProjectTypes['epic']['fields'];
const types: ProjectTypes = { epic: { type: 'Initiative', fields }, feature: { type: 'Epic', fields }, user_story: { type: 'Story', fields } };
const ticketType = (name: string) => ({ name, referenceName: name, fields: [{ referenceName: 'summary', name: 'Summary' }, { referenceName: 'status', name: 'Status' }] });
const NO_PROBLEMS: MappingCheck = { errors: [], warnings: [] };

const details = (extra: Partial<ToolProjectDetails> = {}): ToolProjectDetails => ({
  project: { id: 'MOB', name: 'Mobile' },
  process: null,
  processName: null,
  areas: [],
  ticketTypes: ['Initiative', 'Epic', 'Story', 'Task', 'Bug'].map(ticketType),
  priorities: [{ id: '1', name: 'Highest' }, { id: '2', name: 'High' }, { id: '3', name: 'Medium' }, { id: '4', name: 'Low' }],
  suggested: types,
  suggestedPriorities: { 1: '1', 2: '2', 3: '3', 4: '4' },
  suggestedTaskType: 'Task',
  suggestedBugType: 'Bug',
  readyMade: true,
  check: NO_PROBLEMS,
  ...extra,
});
const stored = (extra: Partial<NonNullable<ToolMappingState['mapping']>> = {}): ToolMappingState['mapping'] => ({
  externalProjectId: 'MOB',
  externalProjectName: 'Mobile',
  area: null,
  board: null,
  boardName: null,
  process: null,
  processName: null,
  types,
  priorities: null,
  taskType: null,
  bugType: null,
  updatedAt: '2026-12-24T10:00:00Z',
  ...extra,
});

async function open(options: { tool?: ToolMappingState['tool']; mapping?: ToolMappingState['mapping']; details?: ToolProjectDetails; checks?: MappingCheck[] } = {}) {
  const state: ToolMappingState = {
    tool: options.tool === undefined ? 'jira' : options.tool,
    connected: options.tool !== null,
    site: 'https://acme.atlassian.net',
    mapping: options.mapping ?? null,
    ownership: MAPPED_FIELDS.map((key) => ({ key, owner: ['state', 'sprint', 'assignee', 'effort', 'remaining_work'].includes(key) ? 'tool' : 'platform', required: key === 'title' || key === 'state' })),
  };
  const checked: MappingDraft[] = [];
  const savedDrafts: MappingDraft[] = [];
  const checks = [...(options.checks ?? [])];
  const api = {
    mapping: async () => state,
    toolProjects: async () => [{ id: 'MOB', name: 'Mobile' }],
    toolProject: async () => options.details ?? details(),
    checkMapping: async (_: string, draft: MappingDraft) => (checked.push(draft), checks.shift() ?? NO_PROBLEMS),
    saveMapping: async (_: string, draft: MappingDraft) => (savedDrafts.push(draft), { ...state, warnings: [] }),
  };
  TestBed.configureTestingModule({
    imports: [ToolMappingPage, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    providers: [provideRouter([]), { provide: TicketsApi, useValue: api }],
  });
  const fixture = TestBed.createComponent(ToolMappingPage);
  fixture.componentRef.setInput('id', 'p1');
  const settle = async (ms = 0) => {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((r) => setTimeout(r, i === 0 ? ms : 0));
    }
    fixture.detectChanges();
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  // The pickers are Material's own: the page's handlers are called as they call them.
  const page = fixture.componentInstance as unknown as { pick(id: string): Promise<void>; setType(stage: string, type: string): void; setPriority(p: string, id: string): void };
  const save = () => [...el.querySelectorAll('button')].find((b) => b.textContent!.includes('Save mapping'))!;
  return { el, page, settle, save, checked, savedDrafts };
}

describe('ToolMappingPage', () => {
  it('names the tool, shows its priorities, and leaves out areas and process for a tool without them', async () => {
    const { el, page, settle, save, savedDrafts } = await open();
    await page.pick('MOB');
    await settle();
    expect(el.querySelector('h1')!.textContent).toContain('Where items go in Jira Cloud');
    expect(el.textContent).not.toContain('Azure DevOps');
    expect(el.textContent).not.toContain('Area');
    expect(el.textContent).not.toContain('Process:');
    expect(el.querySelectorAll('.priority')).toHaveLength(4);
    expect(el.querySelector('.owner.tool')!.textContent).toBe('Jira Cloud');
    expect(save().disabled).toBe(false);
    save().click();
    await settle();
    expect(savedDrafts[0]).toMatchObject({ externalProjectId: 'MOB', area: null, taskType: 'Task', bugType: 'Bug', priorities: { 1: '1', 4: '4' } });
    expect(el.textContent).toContain('Mapping saved.');
  });

  it('shows areas and the process for a tool that has them', async () => {
    const { el, page, settle } = await open({ tool: 'azure_devops', details: details({ areas: ['Mobile', 'Mobile\\App'], process: 'agile', processName: 'Agile' }) });
    await page.pick('MOB');
    await settle();
    expect(el.querySelector('.area')).not.toBeNull();
    expect(el.textContent).toContain('Process: Agile.');
  });

  it('offers a board only for a tool that has them, and hides priorities where there are none (US-2002)', async () => {
    const github = details({ priorities: [], boards: [{ id: '7', name: 'Mobile delivery' }] });
    const { el, settle, save, savedDrafts } = await open({ tool: 'github_issues', details: github, mapping: stored({ board: '7', boardName: 'Mobile delivery' }) });
    await settle();
    expect(el.textContent).toContain('Mapped to Mobile, on the board Mobile delivery.');
    expect(el.textContent).toContain('Project board (optional)');
    expect(el.textContent).toContain('Repository');
    expect(el.querySelectorAll('.priority')).toHaveLength(0);
    save().click();
    await settle();
    expect(savedDrafts[0]).toMatchObject({ board: '7' });
  });

  it('says that the boards cannot be read, and saves without one', async () => {
    const { el, page, settle, save } = await open({ tool: 'github_issues', details: details({ priorities: [], boards: null }) });
    await page.pick('MOB');
    await settle();
    expect(el.textContent).toContain('It works without a board.');
    expect(el.textContent).not.toContain('Project board (optional)');
    expect(save().disabled).toBe(false);
  });

  it('checks each change and does not let a mapping with problems be saved', async () => {
    const problem: MappingCheck = { errors: [{ stage: 'user_story', field: 'title', code: 'FIELD_REQUIRED' }, { stage: 'priority', field: '4', code: 'PRIORITY_NOT_FOUND' }], warnings: [] };
    const { el, page, settle, save, checked, savedDrafts } = await open({ checks: [problem] });
    await page.pick('MOB');
    await settle();
    page.setPriority('4', '9');
    page.setType('user_story', 'Bug');
    await settle();
    // Not checked yet: it cannot be saved in between.
    expect(save().disabled).toBe(true);
    await settle(350);
    // Two quick changes, one check, with both of them.
    expect(checked).toHaveLength(1);
    expect(checked[0]).toMatchObject({ priorities: { 4: '9' }, types: { user_story: { type: 'Bug' } } });
    expect(el.textContent).toContain('2 problem(s) to fix before saving');
    expect(el.textContent).toContain('Choose a priority of the project.');
    expect(save().disabled).toBe(true);
    page.setPriority('4', '4');
    await settle(350);
    expect(save().disabled).toBe(false);
    expect(savedDrafts).toEqual([]);
  });

  it('checks a saved mapping when the page opens, and marks what the tool no longer has', async () => {
    const mapping = stored({ types: { ...types, user_story: { ...types.user_story, type: 'Old story' } }, bugType: 'bug' });
    const { el, save, checked } = await open({ mapping, checks: [{ errors: [{ stage: 'user_story', field: null, code: 'TYPE_NOT_FOUND' }], warnings: [] }] });
    expect(checked).toHaveLength(1);
    // The tool's own spelling, and the suggested priorities for a mapping saved without any.
    expect(checked[0]).toMatchObject({ bugType: 'Bug', taskType: null, priorities: { 1: '1' } });
    expect(el.textContent).toContain('Old story (not in the project)');
    expect(el.textContent).toContain('This ticket type is not in the project.');
    expect(save().disabled).toBe(true);
  });

  it('says so when the project has no tool', async () => {
    const { el } = await open({ tool: null });
    expect(el.textContent).toContain('This project has no tool yet');
  });

  it('shows a stage that is a label, values that are no choice, and the required fields nobody fills in (US-1903)', async () => {
    const jiraTypes = { ...types, epic: { type: null, fields } };
    const { el, page, settle } = await open({
      details: details({
        suggested: jiraTypes,
        labelStages: ['epic'],
        fixedFields: ['title', 'description', 'state'],
        inDescription: ['acceptance_criteria'],
        check: { errors: [{ stage: 'feature', field: null, code: 'FIELDS_UNFILLED', names: 'Business unit' }], warnings: [] },
      }),
    });
    await page.pick('MOB');
    await settle();
    expect(el.textContent).toContain('This type requires fields the platform cannot fill in: Business unit. Ask your Jira Cloud admin');
    const row = (name: string) => [...el.querySelectorAll('tbody tr')].find((r) => r.querySelector('th')!.textContent!.trim() === name)!;
    expect([...row('Title').querySelectorAll('.fixed')].map((x) => x.textContent!.trim())).toEqual(['–', 'Summary', 'Summary']);
    expect(row('Title').querySelector('mat-select')).toBeNull();
    expect(row('Acceptance criteria').textContent).toContain('In the description');
    expect(row('Sprint').querySelectorAll('mat-select').length).toBe(2);
  });

  it('links to the help of its own tool, and warns when anyone can read the tickets', async () => {
    const jira = await open({ mapping: stored() });
    expect(jira.el.querySelector('a[href="/help#jira"]')).not.toBeNull();
    expect(jira.el.textContent).not.toContain(en.tickets.mapping.public);
    TestBed.resetTestingModule();
    const github = await open({ tool: 'github_issues', mapping: stored(), details: details({ public: true }) });
    expect(github.el.querySelector('a[href="/help#githubIssues"]')).not.toBeNull();
    expect(github.el.querySelector('[role="alert"]')?.textContent).toContain(en.tickets.mapping.public);
  });
});
