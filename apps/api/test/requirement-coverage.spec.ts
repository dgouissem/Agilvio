/**
 * Release 3, F10.2: requirement coverage. A functional specification shows
 * which components cover each requirement (US-1005); a new approved version
 * that adds a requirement no component covers tells the owners and flags
 * the technical specification (US-1006).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import { requirementCoverage, uncoveredBy } from '../src/trace/coverage.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

describe('reading coverage (US-1005)', () => {
  const spec = { code: 'FS-0001', data: { requirements: [{ id: 'FR-01', text: 'Scan' }, { id: 'FR-02', text: 'Keep' }] } };
  const ts = (status: string, components: unknown[]) => ({ id: `t-${status}`, code: 'TS-0001', title: 'Service', status, data: { components } });

  it('lists the components covering each requirement, and none for a gap', () => {
    const coverage = requirementCoverage(spec, [ts('draft', [{ id: 'CMP-01', component: 'ID service', requirements: ['FS-0001/FR-01'] }])]);
    expect(coverage).toEqual([
      { id: 'FR-01', text: 'Scan', components: [{ itemId: 't-draft', itemCode: 'TS-0001', status: 'draft', id: 'CMP-01', component: 'ID service' }] },
      { id: 'FR-02', text: 'Keep', components: [] },
    ]);
  });

  it('leaves out rejected technical specifications', () => {
    const coverage = requirementCoverage(spec, [ts('rejected', [{ id: 'CMP-01', component: 'x', requirements: ['FS-0001/FR-01'] }])]);
    expect(coverage[0].components).toEqual([]);
  });

  it('names what a technical specification leaves out', () => {
    expect(uncoveredBy({ components: [{ requirements: ['FS-0001/FR-01'] }] }, [spec])).toEqual([{ ref: 'FS-0001/FR-02', specCode: 'FS-0001', id: 'FR-02', text: 'Keep' }]);
  });
});

describe('coverage through the API (US-1005, US-1006)', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let bea: Person;
  let tom: Person;

  const http = () => request(app.getHttpServer());
  const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
  const url = (path = '') => `/api/v1/projects/${project}/items${path}`;
  const create = (who: Person, stage: string, title: string, parentId?: string) =>
    http().post(url()).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return fn(tx);
    });
  const fill = (id: string, data: Record<string, unknown>) =>
    asOwner(async (tx) => {
      const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
      await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
    });
  const approveQuietly = (id: string) =>
    asOwner(async (tx) => {
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid AND status IN ('draft', 'in_review')`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
    });
  /** The approval goes through the real decision, as the last approver's would. */
  const approve = async (id: string) => {
    await asOwner(async (tx) => {
      await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${id}::uuid AND status = 'draft'`;
      await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${id}::uuid`;
    });
    const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: randomUUID() };
    await app.get(TenantDb).withTenant(ctx, async (tx) => {
      const loaded = await app.get(ItemsService).load(tx, project, id);
      await app.get(ItemMovesService).applyDecision(tx, ctx, loaded, 'approve');
    });
  };
  const trace = async (id: string) => (await http().get(url(`/${id}/trace`)).set(as(bea)).expect(200)).body;
  const told = (userId: string) => asOwner((tx) => tx.notification.findMany({ where: { userId, kind: 'requirement_uncovered' } }));

  let feature: string;
  let spec: { id: string; code: string };
  let techSpec: { id: string; code: string };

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
    bea = await person('Bea Analyst', 'business_analyst');
    tom = await person('Tom Lead', 'tech_lead');
    const request1 = (await create(paula, 'business_request', 'Mobile account opening')).body.id;
    await approveQuietly(request1);
    const epic = (await create(paula, 'epic', 'Digital onboarding', request1)).body.id;
    await approveQuietly(epic);
    feature = (await create(bea, 'feature', 'Identity check', epic)).body.id;
    await approveQuietly(feature);
    spec = (await create(bea, 'functional_spec', 'Identity check spec', feature)).body;
    await fill(spec.id, { requirements: [{ id: 'FR-01', text: 'Scan the ID card' }, { id: 'FR-02', text: 'Keep the result' }] });
    await approve(spec.id);
    techSpec = (await create(tom, 'technical_spec', 'ID check service', feature)).body;
    await fill(techSpec.id, {
      components: [
        { id: 'CMP-01', component: 'ID-check service', requirements: [`${spec.code}/FR-01`] },
        { id: 'CMP-02', component: 'Result store', requirements: [`${spec.code}/FR-01`, `${spec.code}/FR-02`] },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('shows on the functional specification which components cover each requirement', async () => {
    const t = await trace(spec.id);
    expect(t.coverage.map((r: { id: string; components: { id: string }[] }) => [r.id, r.components.map((c) => c.id)])).toEqual([
      ['FR-01', ['CMP-01', 'CMP-02']],
      ['FR-02', ['CMP-02']],
    ]);
    expect(t.coverage[0].components[0]).toMatchObject({ itemId: techSpec.id, itemCode: techSpec.code });
    expect((await trace(techSpec.id)).uncoveredRequirements).toEqual([]);
    expect((await trace(feature)).coverage).toBeNull();
  });

  it('tells the owners when a new approved version adds a requirement no component covers, and flags the technical specification', async () => {
    // The first approval added nothing new: nobody was told.
    expect(await told(tom.userId)).toEqual([]);
    await http().post(url(`/${spec.id}/reopen`)).set(as(bea)).send({}).expect(201);
    await fill(spec.id, { requirements: [{ id: 'FR-01', text: 'Scan the ID card' }, { id: 'FR-02', text: 'Keep the result' }, { id: 'FR-03', text: 'Check the address' }] });
    await approve(spec.id);

    const forTom = await told(tom.userId);
    expect(forTom).toHaveLength(1);
    expect(forTom[0]).toMatchObject({ itemId: techSpec.id, actorId: paula.userId });
    expect(await told(bea.userId)).toHaveLength(1);
    expect((await trace(techSpec.id)).uncoveredRequirements).toEqual([{ ref: `${spec.code}/FR-03`, specCode: spec.code, id: 'FR-03', text: 'Check the address' }]);
    // In the bell with words people read.
    const bell = (await http().get('/api/v1/notifications').set(as(tom)).expect(200)).body;
    expect(JSON.stringify(bell)).toContain('requirement_uncovered');
  });

  it('says nothing when the new requirement is already covered', async () => {
    await http().post(url(`/${spec.id}/reopen`)).set(as(bea)).send({}).expect(201);
    await fill(techSpec.id, { components: [{ id: 'CMP-01', component: 'All', requirements: ['FR-01', 'FR-02', 'FR-03', 'FR-04'].map((r) => `${spec.code}/${r}`) }] });
    await fill(spec.id, {
      requirements: ['FR-01', 'FR-02', 'FR-03', 'FR-04'].map((id) => ({ id, text: id })),
    });
    await approve(spec.id);
    expect(await told(tom.userId)).toHaveLength(1);
  });
});
