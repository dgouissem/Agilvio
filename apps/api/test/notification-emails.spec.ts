/** Epic 3, F3.4: notifications by email (US-315) and email choices (US-316). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { EmailDispatcherService } from '../src/notifications/email-dispatcher.service.js';
import { renderEmail } from '../src/notifications/email-templates.js';
import { addToProjects, apiRoleClient, createCompany, createIssuer, createPerson, createTestApp, FakeMailer, FakeFileStore, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const mailer = new FakeMailer();
let app: INestApplication;
let acme: Company;
let project: string;
type Person = { userId: string; token: string };
let paula: Person;
let rita: Person;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const items = () => `/api/v1/projects/${project}/items`;
const dispatch = () => app.get(EmailDispatcherService).run();

const COMPLETE = (by: string) => ({
  description: 'Open an account from the phone.',
  problem: 'New customers wait five days and visit a branch to open an account today.',
  current_situation: 'Paper forms in branches.',
  desired_outcome: 'Accounts opened in under 10 minutes.',
  business_value: 'More customers.',
  impacted_groups: [{ group: 'New customers' }],
  in_scope: ['Mobile app'],
  urgency: 'medium',
  requester: by,
  business_owner: by,
});

async function submitted(author: Person) {
  const item = await http().post(items()).set(as(author.token)).send({ stage: 'business_request', title: 'Mobile account opening' }).expect(201);
  const id = item.body.id as string;
  await http()
    .put(`${items()}/${id}/draft`)
    .set(as(author.token))
    .send({ revision: 1, title: 'Mobile account opening', ownerId: author.userId, contentLanguage: 'en', data: COMPLETE(author.userId) })
    .expect(200);
  await http().post(`${items()}/${id}/submit`).set(as(author.token)).send({ revision: 2, acceptWarnings: true }).expect(201);
  return { id, code: item.body.code as string };
}

async function setLanguage(userId: string, lang: 'en' | 'fr') {
  await owner.user.update({ where: { id: userId }, data: { preferredLanguage: lang } });
}

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), mailer);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  project = acme.projectIds[0];
  paula = await createPerson(owner, issuer, acme.tenantId, 'Paula');
  rita = await createPerson(owner, issuer, acme.tenantId, 'Rita');
  await addToProjects(owner, acme.tenantId, paula.userId, [project], ['product_owner']);
  await addToProjects(owner, acme.tenantId, rita.userId, [project], ['requester']);
  await setLanguage(paula.userId, 'fr');
  await setLanguage(rita.userId, 'en');
  // Notifications left by other test files are sent first, so each test sees only its own.
  await dispatch();
  mailer.sent.length = 0;
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

const to = (userId: string) => owner.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } }).then((u) => u.email);

describe('emails (US-315)', () => {
  it('a review request is emailed once, in the reader’s language, with a link to the item', async () => {
    mailer.sent.length = 0;
    const paulaEmail = await to(paula.userId);
    const { id, code } = await submitted(rita);
    await dispatch();
    const sent = mailer.sent.filter((m) => m.subject.includes(code));
    const toPaula = sent.find((m) => m.to === paulaEmail)!;
    expect(toPaula.subject).toBe(`[Delivery Platform (pilot)] Rita vous demande d'approuver ${code}`);
    expect(toPaula.text).toContain(`/projects/${project}/items/${id}`);
    expect(toPaula.text).toContain('Merci de décider avant le');
    expect(toPaula.text).toContain('/notification-settings');
    // The company admin (also a Product Owner) has no language yet: the company's default.
    expect(sent.find((m) => m.to === acme.adminEmail)?.subject).toBe(`[Delivery Platform (pilot)] Rita asks you to approve ${code}`);
    expect(sent.map((m) => m.to).sort()).toEqual([acme.adminEmail, paulaEmail].sort());

    // Sent once: the next run has nothing to send.
    const before = mailer.sent.length;
    await dispatch();
    expect(mailer.sent.length).toBe(before);
  });

  it('decisions reach the writer in their language', async () => {
    const { id, code } = await submitted(rita);
    await dispatch();
    mailer.sent.length = 0;
    await http().post(`${items()}/${id}/decision`).set(as(paula.token)).send({ decision: 'approve' }).expect(200);
    await dispatch();
    expect(mailer.sent).toEqual([expect.objectContaining({ to: await to(rita.userId), subject: `[Delivery Platform (pilot)] Paula approved ${code}` })]);
  });

  it('a failed email is not retried, and the database refuses to send one twice', async () => {
    const ritaEmail = await to(rita.userId);
    const { id } = await submitted(paula);
    mailer.sent.length = 0;
    // Paula wrote it, so the company admin (a Product Owner) is asked; make that mailbox fail.
    const adminEmail = acme.adminEmail;
    mailer.failFor.add(adminEmail);
    await dispatch();
    mailer.failFor.clear();
    await dispatch();
    expect(mailer.sent.filter((m) => m.to === adminEmail)).toEqual([]);
    expect(ritaEmail).toBeTruthy();

    const db = await apiRoleClient();
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      const { rows } = await db.query(`SELECT email_state FROM notifications WHERE item_id = $1`, [id]);
      expect(rows.map((r) => r.email_state)).toEqual(['failed']);
      await expect(db.query(`UPDATE notifications SET email_state = 'pending' WHERE item_id = $1`, [id])).rejects.toThrow(/emailed at most once/);
    } finally {
      await db.query('ROLLBACK');
      await db.end();
    }
  });
});

describe('email choices (US-316)', () => {
  it('everything is on by default; a person turns one kind off for this company only', async () => {
    const res = await http().get('/api/v1/notifications/settings').set(as(paula.token)).expect(200);
    expect(Object.values(res.body.email).every(Boolean)).toBe(true);
    const saved = await http().put('/api/v1/notifications/settings').set(as(paula.token)).send({ email: { review_requested: false } }).expect(200);
    expect(saved.body.email).toMatchObject({ review_requested: false, mention: true });
    await http().put('/api/v1/notifications/settings').set(as(paula.token)).send({ email: { unknown: false } }).expect(400);

    mailer.sent.length = 0;
    const { id, code } = await submitted(rita);
    await dispatch();
    expect(mailer.sent.filter((m) => m.subject.includes(code)).map((m) => m.to)).not.toContain(await to(paula.userId));
    // In-app stays on.
    const inApp = await http().get('/api/v1/notifications').set(as(paula.token)).expect(200);
    expect(inApp.body.notifications.some((n: { kind: string; item: { id: string } }) => n.kind === 'review_requested' && n.item.id === id)).toBe(true);
  });

  it('choices belong to the person: someone else’s are never shown or changed', async () => {
    const res = await http().get('/api/v1/notifications/settings').set(as(rita.token)).expect(200);
    expect(res.body.email.review_requested).toBe(true);
  });
});

describe('templates', () => {
  it('escape what people typed in the HTML part', () => {
    const email = renderEmail(
      {
        kind: 'mention',
        lang: 'en',
        productName: 'Delivery Platform (pilot)',
        actor: 'Eve',
        code: 'BR-0001',
        title: '<script>x</script>',
        link: 'http://localhost:4200/projects/p/items/i',
        settingsLink: 'http://localhost:4200/notification-settings',
        excerpt: 'Look at <b>this</b>',
      },
      'a@example.test',
    );
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;b&gt;this&lt;/b&gt;');
    expect(email.text).toContain('Look at <b>this</b>');
  });
});

