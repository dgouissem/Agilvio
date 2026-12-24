/**
 * Release 3, F9.1: the UX/UI design form (US-901 to US-904): started from
 * an approved Feature, screens numbered SCR-01 and tied to the Feature's
 * approved stories, design links (https, checked for an answer) and the
 * checks on Submit.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { latestForm } from '../src/forms/registry.js';
import { validateFormData } from '../src/forms/validate.js';
import { FakeLinkChecker, HttpLinkChecker, isPublicAddress, parseCheckable } from '../src/items/link-checker.js';
import { LINK_CHECKER } from '../src/tokens.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const form = latestForm('ux_ui_design')!;

describe('the design form (US-901, US-902)', () => {
  const vctx = { members: new Set<string>(), files: new Set<string>(), tenantLists: { strategic_goals: [], definition_of_ready: [], definition_of_done: [], environments: [], go_live_checklist: [] }, linkable: { feature: new Set<string>() } };

  it('numbers screens SCR-01, SCR-02 and keeps the stories each one shows', () => {
    const result = validateFormData(
      form,
      {
        screens: [
          { screen: 'ID scan', stories: ['US-0004'] },
          { screen: 'Selfie', stories: ['US-0004', 'US-0005', 'US-0005'] },
        ],
        responsive: ['phone', 'tablet'],
        accessibility_target: 'wcag22_aa',
      },
      vctx,
    );
    expect(result.errors).toEqual([]);
    expect(result.data.screens).toEqual([
      { id: 'SCR-01', screen: 'ID scan', stories: ['US-0004'] },
      { id: 'SCR-02', screen: 'Selfie', stories: ['US-0004', 'US-0005'] },
    ]);
  });

  it('refuses a screen size or accessibility level that is not offered', () => {
    const result = validateFormData(form, { responsive: ['watch'], accessibility_target: 'gold' }, vctx);
    expect(result.errors).toEqual([
      { field: 'responsive', code: 'NOT_A_CHOICE' },
      { field: 'accessibility_target', code: 'NOT_A_CHOICE' },
    ]);
  });
});

describe('checks of the design form (US-904)', () => {
  const base = (data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner']),
    linkedStatus: new Map([['feature-1', 'approved']]),
    tenantLists: {},
    options: { covered_stories: ['US-0004', 'US-0005'] },
    today: new Date('2027-01-10'),
    ...extra,
  });
  const ids = (ctx: CheckContext) => runChecks(form, ctx).map((f) => `${f.severity}:${f.check}`);
  const good = {
    feature: 'feature-1',
    covered_stories: ['US-0004', 'US-0005'],
    screens: [
      { id: 'SCR-01', screen: 'ID scan', stories: ['US-0004'] },
      { id: 'SCR-02', screen: 'Selfie', stories: ['US-0005'] },
    ],
    design_links: [{ url: 'https://www.figma.com/file/abc', kind: 'prototype' }],
    personas: [{ persona: 'First-time customer', need: 'Open an account on a phone' }],
    user_journeys: 'Welcome, scan, selfie, confirm.',
    responsive: ['phone'],
    accessibility_target: 'wcag22_aa',
    accessibility_notes: 'Contrast 4.5:1 everywhere.',
  };

  it('passes a design where every story has a screen and every link is https', () => {
    expect(ids(base(good))).toEqual([]);
  });

  it('needs an approved Feature and stories of that Feature', () => {
    expect(ids(base(good, { linkedStatus: new Map([['feature-1', 'draft']]) }))).toContain('error:feature_not_approved');
    expect(ids(base({ ...good, covered_stories: ['US-0004', 'US-0099'] }))).toContain('error:story_not_in_feature');
  });

  it('needs a screen for every story covered, and no screen for a story not covered', () => {
    const noScreen = { ...good, screens: [good.screens[0]] };
    expect(ids(base(noScreen))).toContain('error:story_without_screen');
    const stray = { ...good, screens: [...good.screens, { id: 'SCR-03', screen: 'Help', stories: ['US-0099'] }] };
    expect(ids(base(stray))).toContain('error:screen_story_not_covered');
  });

  it('warns about a screen that shows no story', () => {
    const empty = { ...good, screens: [...good.screens, { id: 'SCR-03', screen: 'Help' }] };
    expect(ids(base(empty))).toEqual(['warning:screen_without_story']);
  });

  it('refuses a link that is not https and warns about a link that did not answer (US-903)', () => {
    expect(ids(base({ ...good, design_links: [{ url: 'http://figma.com/x' }] }))).toContain('error:link_not_https');
    expect(ids(base(good, { unreachable: new Set(['https://www.figma.com/file/abc']) }))).toEqual(['warning:link_unreachable']);
  });
});

describe('which addresses a link check may call (US-903)', () => {
  it('only calls public addresses', () => {
    for (const address of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.4', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '::ffff:a00:1']) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ['8.8.8.8', '151.101.1.69', '2606:4700::6810:84e5']) {
      expect(isPublicAddress(address), address).toBe(true);
    }
    expect(isPublicAddress('not an address')).toBe(false);
  });

  it('only takes https on the standard port, without a password', () => {
    expect(parseCheckable('https://www.figma.com/file/abc')?.hostname).toBe('www.figma.com');
    expect(parseCheckable('http://www.figma.com/file/abc')).toBeNull();
    expect(parseCheckable('https://www.figma.com:8443/x')).toBeNull();
    expect(parseCheckable('https://user:secret@www.figma.com/x')).toBeNull();
    expect(parseCheckable('file:///etc/passwd')).toBeNull();
    expect(parseCheckable('nonsense')).toBeNull();
  });

  it('refuses a private address without sending anything', async () => {
    const checker = new HttpLinkChecker(1000);
    expect(await checker.check('https://127.0.0.1/admin')).toEqual({ ok: false, reason: 'PRIVATE_ADDRESS' });
    expect(await checker.check('https://[::1]/admin')).toEqual({ ok: false, reason: 'PRIVATE_ADDRESS' });
    expect(await checker.check('https://localhost/admin')).toEqual({ ok: false, reason: 'PRIVATE_ADDRESS' });
    expect(await checker.check('http://example.com/')).toEqual({ ok: false, reason: 'NOT_HTTPS' });
  });
});

describe('a design through the API', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let checker: FakeLinkChecker;
  let acme: Company;
  let project: string;
  type Person = { userId: string; token: string };
  let paula: Person; // Product Owner
  let uma: Person; // UX Designer
  let bea: Person; // Business Analyst

  const http = () => request(app.getHttpServer());
  const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
  const items = `/api/v1/projects/{p}/items`;
  const url = (path = '') => `${items.replace('{p}', project)}${path}`;

  const create = (who: Person, stage: string, title: string, parentId?: string) =>
    http().post(url()).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });

  const save = async (who: Person, id: string, data: Record<string, unknown>) => {
    const detail = (await http().get(url(`/${id}`)).set(as(who)).expect(200)).body;
    return http()
      .put(url(`/${id}/draft`))
      .set(as(who))
      .send({ revision: detail.version.revision, title: detail.item.title, ownerId: detail.item.ownerId, contentLanguage: 'en', data: { ...detail.version.data, ...data } });
  };

  const approve = (id: string) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
    });

  let feature: string;
  let storyCode: string;
  let design: string;

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys);
    checker = app.get(LINK_CHECKER);
    acme = await createCompany(owner, 'Acme', ['MOB']);
    [project] = acme.projectIds;
    const person = async (name: string, role: string) => {
      const p = await createPerson(owner, issuer, acme.tenantId, name);
      await addToProjects(owner, acme.tenantId, p.userId, [project], [role]);
      return p;
    };
    paula = await person('Paula Owner', 'product_owner');
    uma = await person('Uma Designer', 'ux_designer');
    bea = await person('Bea Analyst', 'business_analyst');

    const request1 = (await create(paula, 'business_request', 'Mobile account opening')).body.id;
    await approve(request1);
    const epic = (await create(paula, 'epic', 'Digital onboarding', request1)).body.id;
    await approve(epic);
    feature = (await create(bea, 'feature', 'Identity check', epic)).body.id;
    await approve(feature);
    const story = (await create(bea, 'user_story', 'Scan my ID card', feature)).body;
    storyCode = story.code;
    await approve(story.id);
    // A story still in draft is not offered.
    await create(bea, 'user_story', 'Take a selfie', feature);
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('lets a UX Designer start a design from an approved Feature (US-901)', async () => {
    expect((await http().get(url(`/${feature}`)).set(as(uma)).expect(200)).body.startable).toContain('ux_ui_design');
    expect((await http().get(url(`/${feature}`)).set(as(bea)).expect(200)).body.startable).not.toContain('ux_ui_design');
    const res = await create(uma, 'ux_ui_design', 'Identity check screens', feature);
    expect(res.status).toBe(201);
    expect(res.body.code).toMatch(/^UX-\d{4}$/);
    design = res.body.id;
    const detail = (await http().get(url(`/${design}`)).set(as(uma)).expect(200)).body;
    expect(detail.version.data).toEqual({ feature });
    expect(detail.form.key).toBe('ux_ui_design');
  });

  it('offers only the approved stories of the Feature (US-902)', async () => {
    const options = (await http().get(url(`/${design}/options`)).set(as(uma)).expect(200)).body;
    expect(options.covered_stories).toEqual([{ value: storyCode, label: `${storyCode} Scan my ID card` }]);
  });

  it('checks a saved design link once and keeps only whether it answered (US-903)', async () => {
    await save(uma, design, {
      covered_stories: [storyCode],
      screens: [{ screen: 'ID scan', stories: [storyCode] }],
      design_links: [
        { url: 'https://www.figma.com/file/abc', kind: 'prototype', screen: 'SCR-01' },
        { url: 'https://designs.invalid/old', kind: 'mockup' },
      ],
    }).then((r) => expect(r.status).toBe(200));

    // Only links saved in the draft can be checked.
    const notSaved = await http().post(url(`/${design}/link-checks`)).set(as(uma)).send({ url: 'https://elsewhere.example/x' });
    expect(notSaved.status).toBe(400);
    expect(notSaved.body.code).toBe('LINK_NOT_SAVED');
    // Only the people who write the design may ask.
    expect((await http().post(url(`/${design}/link-checks`)).set(as(bea)).send({ url: 'https://www.figma.com/file/abc' })).status).toBe(403);

    const asked = checker.asked.length;
    const ok = (await http().post(url(`/${design}/link-checks`)).set(as(uma)).send({ url: 'https://www.figma.com/file/abc' }).expect(201)).body;
    expect(ok).toMatchObject({ url: 'https://www.figma.com/file/abc', ok: true, reason: null, status: 200 });
    // Asked again right away: the answer is reused, nothing is called.
    await http().post(url(`/${design}/link-checks`)).set(as(uma)).send({ url: 'https://www.figma.com/file/abc' }).expect(201);
    expect(checker.asked.length).toBe(asked + 1);

    const bad = (await http().post(url(`/${design}/link-checks`)).set(as(uma)).send({ url: 'https://designs.invalid/old' }).expect(201)).body;
    expect(bad).toMatchObject({ ok: false, reason: 'NOT_FOUND' });

    // Anyone on the project sees the answers.
    const list = (await http().get(url(`/${design}/link-checks`)).set(as(bea)).expect(200)).body.checks;
    expect(list.map((c: { url: string; ok: boolean }) => [c.url, c.ok])).toEqual([
      ['https://designs.invalid/old', false],
      ['https://www.figma.com/file/abc', true],
    ]);
  });

  it('runs the design checks on Submit, with the link that did not answer as a warning (US-904)', async () => {
    const check = (await http().post(url(`/${design}/check`)).set(as(uma)).expect(201)).body;
    expect(check.warnings).toContainEqual({ check: 'link_unreachable', field: 'design_links' });
    expect(check.errors).not.toContainEqual(expect.objectContaining({ check: 'story_without_screen' }));

    await save(uma, design, { screens: [{ screen: 'ID scan' }] });
    const again = (await http().post(url(`/${design}/check`)).set(as(uma)).expect(201)).body;
    expect(again.errors).toContainEqual({ check: 'story_without_screen', field: 'screens' });
    expect(again.warnings).toContainEqual({ check: 'screen_without_story', field: 'screens' });
  });
});
