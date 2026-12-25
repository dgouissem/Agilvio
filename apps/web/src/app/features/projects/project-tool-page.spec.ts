/** US-1802: choosing the project tool, and the question before leaving one that has tickets. */
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { ProjectToolsApi, type ProjectTool, type ProjectToolState } from '../../core/project-tools.api';
import { ProjectToolPage } from './project-tool-page';

const state = (tool: ProjectTool | null, tickets = 0, connected = true): ProjectToolState => ({
  tool,
  tools: [
    { tool: 'azure_devops', available: true, sends: true, state: connected ? 'connected' : 'not_connected', mapped: tickets > 0, tickets },
    { tool: 'jira', available: false, sends: false, state: 'not_connected', mapped: false, tickets: 0 },
  ],
});

async function open(first: ProjectToolState, choose: (tool: ProjectTool | null, confirmed: boolean) => ProjectToolState = () => first) {
  const calls: [ProjectTool | null, boolean][] = [];
  TestBed.configureTestingModule({
    imports: [ProjectToolPage, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    providers: [
      provideRouter([]),
      {
        provide: ProjectToolsApi,
        useValue: {
          forProject: async () => first,
          choose: async (_: string, tool: ProjectTool | null, confirmed: boolean) => {
            calls.push([tool, confirmed]);
            return choose(tool, confirmed);
          },
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(ProjectToolPage);
  fixture.componentRef.setInput('id', 'p1');
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const press = async (text: string) => {
    [...el.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
    await settle();
    await settle();
  };
  const pick = async (i: number) => {
    el.querySelectorAll<HTMLInputElement>('input[type=radio]')[i]!.click();
    await settle();
  };
  return { el, calls, press, pick };
}

describe('ProjectToolPage', () => {
  it('offers only tools that can be connected, and none', async () => {
    const { el } = await open(state(null));
    expect(el.querySelectorAll('input[type=radio]')).toHaveLength(2);
    expect(el.textContent).not.toContain('Jira');
  });

  it('says who can connect a tool when there is none', async () => {
    const { el } = await open(state(null, 0, false));
    expect(el.textContent).toContain('has not connected a project tool yet');
    expect(el.querySelectorAll('input[type=radio]')).toHaveLength(0);
  });

  it('asks before leaving a tool with tickets; keeping it changes nothing', async () => {
    const { el, calls, press, pick } = await open(state('azure_devops', 3), (tool, confirmed) => {
      if (!confirmed) throw new HttpErrorResponse({ status: 409, error: { code: 'CONFIRM_TOOL_CHANGE', tool: 'azure_devops', tickets: 3 } });
      return state(tool, 3);
    });
    await pick(1);
    await press('Save');
    expect(el.textContent).toContain('Stop sending to Azure DevOps?');
    expect(el.textContent).toContain('3 ticket(s)');
    await press('Keep Azure DevOps');
    expect(calls).toEqual([[null, false]]);
    await pick(1);
    await press('Save');
    await press('Change the tool');
    expect(calls.at(-1)).toEqual([null, true]);
    expect(el.textContent).toContain('Project tool saved.');
  });
});
