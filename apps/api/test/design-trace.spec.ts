/**
 * Release 3, F9.2: designs on the trace. A story shows the screens and
 * design files that belong to it (US-905); a Feature and the dashboard show
 * the approved stories that no approved design covers yet (US-906).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { designsOfStory, storiesWithoutDesign } from '../src/trace/designs.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

describe('reading designs back (US-905, US-906)', () => {
  const design = {
    id: 'd1',
    code: 'UX-0001',
    title: 'ID check screens',
    status: 'approved',
    data: {
      covered_stories: ['US-0004', 'US-0005'],
      screens: [
        { id: 'SCR-01', screen: 'ID scan', purpose: 'Scan the card', stories: ['US-0004'] },
        { id: 'SCR-02', screen: 'Selfie', stories: ['US-0005'] },
      ],
      design_links: [
        { url: 'https://figma.example/scan', kind: 'prototype', screen: 'scr-01' },
        { url: 'https://figma.example/selfie', kind: 'mockup', screen: 'SCR-02' },
        { url: 'https://figma.example/all', kind: 'wireframe' },
      ],
    },
  };

  it('gives a story the screens that show it and the files of those screens', () => {
    expect(designsOfStory('US-0004', [design])).toEqual([
      {
        id: 'd1',
        code: 'UX-0001',
        title: 'ID check screens',
        status: 'approved',
        screens: [{ id: 'SCR-01', screen: 'ID scan', purpose: 'Scan the card' }],
        links: [
          { url: 'https://figma.example/scan', kind: 'prototype', screen: 'scr-01' },
          { url: 'https://figma.example/all', kind: 'wireframe', screen: null },
        ],
      },
    ]);
  });

  it('leaves out rejected and replaced designs and stories they don’t cover', () => {
    expect(designsOfStory('US-0004', [{ ...design, status: 'rejected' }])).toEqual([]);
    expect(designsOfStory('US-0099', [design])).toEqual([]);
  });

  it('lists approved stories that no approved design covers', () => {
    const stories = [
      { id: 's4', code: 'US-0004', title: 'Scan', status: 'approved', data: { parent_feature: 'f1' } },
      { id: 's6', code: 'US-0006', title: 'Address', status: 'approved', data: { parent_feature: 'f1' } },
      { id: 's7', code: 'US-0007', title: 'Draft', status: 'draft', data: { parent_feature: 'f1' } },
    ];
    expect(storiesWithoutDesign(stories, [design.data])).toEqual([{ id: 's6', code: 'US-0006', title: 'Address', featureId: 'f1' }]);
  });
});

describe('designs on the trace and the dashboard', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let uma: Person;
  let bea: Person;

  const http = () => request(app.getHttpServer());
  const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
  const url = (path = '') => `/api/v1/projects/${project}/items${path}`;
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
  const trace = async (id: string) => (await http().get(`/api/v1/projects/${project}/items/${id}/trace`).set(as(bea)).expect(200)).body;

  let feature: string;
  const stories: { id: string; code: string }[] = [];
  let design: string;

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys);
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
    for (const title of ['Scan my ID card', 'Take a selfie']) {
      const s = (await create(bea, 'user_story', title, feature)).body;
      await approve(s.id);
      stories.push({ id: s.id, code: s.code });
    }
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('flags every approved story of a Feature while no design is approved (US-906)', async () => {
    const t = await trace(feature);
    expect(t.storiesWithoutDesign.map((s: { code: string }) => s.code)).toEqual(stories.map((s) => s.code));
    const d = (await http().get(`/api/v1/projects/${project}/dashboard`).set(as(bea)).expect(200)).body;
    expect(d.totals.storiesWithoutDesign).toBe(2);
    expect(d.storiesWithoutDesign[0]).toMatchObject({ code: stories[0].code, feature: { id: feature } });
  });

  it('shows a story its screens and design files, even while the design is a draft (US-905)', async () => {
    design = (await create(uma, 'ux_ui_design', 'Identity check screens', feature)).body.id;
    await save(uma, design, {
      covered_stories: [stories[0].code],
      screens: [
        { screen: 'ID scan', purpose: 'Scan the card', stories: [stories[0].code] },
        { screen: 'Help' },
      ],
      design_links: [
        { url: 'https://www.figma.com/file/scan', kind: 'prototype', screen: 'SCR-01' },
        { url: 'https://www.figma.com/file/help', kind: 'mockup', screen: 'SCR-02' },
      ],
    }).then((r) => expect(r.status).toBe(200));

    const t = await trace(stories[0].id);
    expect(t.designs).toEqual([
      expect.objectContaining({
        id: design,
        status: 'draft',
        screens: [{ id: 'SCR-01', screen: 'ID scan', purpose: 'Scan the card' }],
        links: [{ url: 'https://www.figma.com/file/scan', kind: 'prototype', screen: 'SCR-01' }],
      }),
    ]);
    expect((await trace(stories[1].id)).designs).toEqual([]);
    // Other stages carry neither list.
    expect((await trace(design)).designs).toBeNull();
    expect((await trace(stories[0].id)).storiesWithoutDesign).toBeNull();
    // A draft design does not close the gap yet.
    expect((await trace(feature)).storiesWithoutDesign).toHaveLength(2);
  });

  it('closes the gap for the stories an approved design covers', async () => {
    await approve(design);
    expect((await trace(feature)).storiesWithoutDesign.map((s: { code: string }) => s.code)).toEqual([stories[1].code]);
    const d = (await http().get(`/api/v1/projects/${project}/dashboard`).set(as(bea)).expect(200)).body;
    expect(d.totals.storiesWithoutDesign).toBe(1);
  });
});
