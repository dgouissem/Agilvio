/** Epic 2, F2.2: autosave (US-205), colleague conflicts (US-206), file attachments (US-208). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const store = new FakeFileStore();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let po: string;
let colleague: { userId: string; token: string };
let developer: { userId: string; token: string };
let globexAdmin: string;
let project: string;
let itemId: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const item = () => `/api/v1/projects/${project}/items/${itemId}`;
const save = (token: string, revision: number, data: object, extra: object = {}) =>
  http()
    .put(`${item()}/draft`)
    .set(as(token))
    .send({ revision, title: 'Mobile account opening', ownerId: acme.adminUserId, contributorIds: [colleague.userId], contentLanguage: 'en', tags: [], data, ...extra });
const upload = (token: string, content: Buffer, name = 'survey.pdf', type = 'application/pdf') =>
  http().post(`${item()}/files`).set(as(token)).attach('file', content, { filename: name, contentType: type });

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), store);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  project = acme.projectIds[0];
  po = await issuer.token({ sub: randomUUID(), email: acme.adminEmail, name: 'Alice Admin' });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  colleague = await createPerson(owner, issuer, acme.tenantId, 'Bea');
  developer = await createPerson(owner, issuer, acme.tenantId, 'Dev');
  await addToProjects(owner, acme.tenantId, colleague.userId, [project], ['product_owner']);
  await addToProjects(owner, acme.tenantId, developer.userId, [project], ['developer']);
  const res = await http().post(`/api/v1/projects/${project}/items`).set(as(po)).send({ stage: 'business_request', title: 'Mobile account opening' });
  itemId = res.body.id;
  await save(po, 1, {}).expect(200); // adds the colleague as contributor
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('autosave (US-205)', () => {
  it('a burst of saves by one person is one entry in the audit log', async () => {
    const before = (await auditEvents(owner, acme.tenantId)).filter((e) => e.action === 'item.draft_saved').length;
    let revision = 2;
    for (const text of ['3', '38', '38%']) {
      const res = await save(po, revision, { problem: text }).expect(200);
      expect(res.body.savedAt).toEqual(expect.any(String));
      revision = res.body.revision;
    }
    const after = (await auditEvents(owner, acme.tenantId)).filter((e) => e.action === 'item.draft_saved').length;
    expect(after - before).toBe(0);
  });
});

describe('a colleague changed the same draft (US-206)', () => {
  it('the second save is refused with who saved and when', async () => {
    const current = (await http().get(item()).set(as(po)).expect(200)).body.version.revision;
    await save(colleague.token, current, { problem: 'Colleague text' }).expect(200);
    const res = await save(po, current, { problem: 'My text' }).expect(409);
    expect(res.body).toMatchObject({ code: 'DRAFT_CHANGED', revision: current + 1, savedBy: 'Bea', savedAt: expect.any(String) });
    // The colleague's work is kept.
    expect((await http().get(item()).set(as(po))).body.version.data.problem).toBe('Colleague text');
    // A new editor starts a new entry in the audit log.
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.find((e) => e.action === 'item.draft_saved')?.actorUserId).toBe(colleague.userId);
  });
});

describe('attachments (US-208)', () => {
  let fileId: string;

  it('the owner uploads a file to the company store; it is listed on the item', async () => {
    const res = await upload(po, Buffer.from('%PDF-1.7 survey'), 'Enquête clients.pdf').expect(201);
    expect(res.body).toMatchObject({ name: 'Enquête clients.pdf', size: 15, contentType: 'application/pdf', scanStatus: 'pending' });
    fileId = res.body.id;
    expect([...store.blobs.keys()]).toContain(`${acme.tenantId}/items/${itemId}/${fileId}`);
    const body = (await http().get(item()).set(as(po))).body;
    expect(body.files.map((f: { id: string }) => f.id)).toContain(fileId);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events[0]).toMatchObject({ action: 'file.uploaded', recordId: fileId });
  });

  it('the file can be referenced from the attachments field, links still allowed', async () => {
    const current = (await http().get(item()).set(as(po))).body.version.revision;
    const data = { attachments: [{ fileId, label: 'Survey' }, { url: 'https://example.com/a' }] };
    await save(po, current, data).expect(200);
    const bad = await save(po, current + 1, { attachments: [{ fileId: randomUUID() }] }).expect(400);
    expect(bad.body.fields).toContainEqual({ field: 'data.attachments.0.fileId', code: 'NOT_LINKABLE' });
  });

  it('members open it through a short-lived link once the scan says it is clean; the opening is audited', async () => {
    const res = await http().get(`${item()}/files/${fileId}`).set(as(developer.token)).expect(200);
    expect(res.body.url).toContain(`t-${acme.tenantId}/items/${itemId}/${fileId}`);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events[0]).toMatchObject({ action: 'file.opened', actorUserId: developer.userId });
  });

  it('a file the scanner has not cleared, or found malicious, cannot be opened', async () => {
    store.nextScan = 'pending';
    const waiting = (await upload(po, Buffer.from('later'))).body.id;
    await http().get(`${item()}/files/${waiting}`).set(as(po)).expect(409, { code: 'FILE_NOT_CLEAN', scanStatus: 'pending' });
    store.nextScan = 'malicious';
    const bad = (await upload(po, Buffer.from('X5O!P%@AP'))).body.id;
    await http().get(`${item()}/files/${bad}`).set(as(po)).expect(409, { code: 'FILE_NOT_CLEAN', scanStatus: 'malicious' });
    store.nextScan = 'clean';
  });

  it('refuses files over 25 MB, missing files, and storage failures cleanly', async () => {
    const big = await upload(po, Buffer.alloc(25 * 1024 * 1024 + 1)).expect(413);
    expect(big.body).toEqual({ code: 'FILE_TOO_LARGE' });
    await http().post(`${item()}/files`).set(as(po)).expect(400, { code: 'FILE_MISSING' });
    store.failNext = true;
    await upload(po, Buffer.from('x')).expect(502, { code: 'FILE_STORE_FAILED' });
  });

  it('only editors upload; other companies cannot open or upload', async () => {
    await upload(developer.token, Buffer.from('x')).expect(403);
    await http().get(`${item()}/files/${fileId}`).set(as(globexAdmin, globex.tenantId)).expect(404);
    await http()
      .post(`${item()}/files`)
      .set(as(globexAdmin, globex.tenantId))
      .attach('file', Buffer.from('x'), 'x.txt')
      .expect(404);
  });

  it('a path in the file name is dropped', async () => {
    const res = await upload(po, Buffer.from('x'), '../../etc/passwd').expect(201);
    expect(res.body.name).toBe('passwd');
  });
});

describe('download names', () => {
  it('give an ASCII fallback and the exact UTF-8 name', async () => {
    const { contentDisposition } = await import('../src/files/azure-file-store.js');
    expect(contentDisposition('Enquête "clients".pdf')).toBe(
      `attachment; filename="Enquete _clients_.pdf"; filename*=UTF-8''Enqu%C3%AAte%20%22clients%22.pdf`,
    );
  });
});
