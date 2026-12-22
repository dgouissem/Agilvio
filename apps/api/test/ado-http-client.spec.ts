/**
 * The Azure DevOps REST calls the sync makes (F6.2), checked against a local
 * stand-in server: address, method, content type and body of each call.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { AdoError, HttpAdoClient, type AdoTarget } from '../src/integrations/azure-devops/ado-client.js';

type Seen = { method: string; url: string; contentType?: string; auth?: string; body: unknown };
const seen: Seen[] = [];
let reply: (req: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: {} });
let server: Server;
let target: AdoTarget;
const client = new HttpAdoClient(loadConfig());

const read = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const text = await read(req);
    const s: Seen = { method: req.method!, url: req.url!, contentType: req.headers['content-type'], auth: req.headers.authorization, body: text ? JSON.parse(text) : null };
    seen.push(s);
    const r = reply(s);
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  target = { organizationUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/acme`, auth: { method: 'pat', secret: 'token-value' } };
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const workItem = { id: 7, rev: 1, fields: { 'System.Title': 'T' }, relations: [{ rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/acme/_apis/wit/workItems/3' }] };

describe('work item calls', () => {
  it('creates a work item with a JSON Patch body, the type in the address and the PAT as Basic', async () => {
    reply = () => ({ status: 200, body: workItem });
    const wi = await client.createWorkItem(target, 'proj-1', 'User Story', [{ op: 'add', path: '/fields/System.Title', value: 'T' }]);
    const s = seen.at(-1)!;
    expect(s).toMatchObject({ method: 'POST', contentType: 'application/json-patch+json', body: [{ op: 'add', path: '/fields/System.Title', value: 'T' }] });
    expect(s.url).toBe('/acme/proj-1/_apis/wit/workitems/$User%20Story?$expand=relations&api-version=7.1');
    expect(s.auth).toBe(`Basic ${Buffer.from(':token-value').toString('base64')}`);
    expect(wi).toEqual({ id: 7, rev: 1, fields: { 'System.Title': 'T' }, parent: { id: 3, index: 0 } });
  });

  it('updates and reads a work item by id', async () => {
    await client.updateWorkItem(target, 7, [{ op: 'remove', path: '/relations/0' }]);
    expect(seen.at(-1)).toMatchObject({ method: 'PATCH', url: '/acme/_apis/wit/workitems/7?$expand=relations&api-version=7.1', contentType: 'application/json-patch+json' });
    await client.getWorkItem(target, 7);
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/acme/_apis/wit/workitems/7?$expand=relations&api-version=7.1', body: null });
  });

  it('finds work items by tag with a WIQL query, and refuses an unsafe tag', async () => {
    reply = () => ({ status: 200, body: { workItems: [{ id: 7 }, { id: 9 }] } });
    expect(await client.findByTag(target, 'proj-1', 'dp-0f4e')).toEqual([7, 9]);
    const s = seen.at(-1)!;
    expect(s).toMatchObject({ method: 'POST', url: '/acme/proj-1/_apis/wit/wiql?api-version=7.1', contentType: 'application/json' });
    expect((s.body as { query: string }).query).toContain("[System.Tags] CONTAINS 'dp-0f4e'");
    await expect(client.findByTag(target, 'proj-1', "x' OR 1=1")).rejects.toThrow('unsafe tag');
  });

  it('passes on what Azure DevOps says when it refuses a change', async () => {
    reply = () => ({ status: 400, body: { message: 'TF401320: Rule Error for field Priority.' } });
    const e = await client.updateWorkItem(target, 7, []).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AdoError);
    expect(e).toMatchObject({ code: 'ADO_ERROR', status: 400, message: 'Azure DevOps answered 400. TF401320: Rule Error for field Priority.' });
    reply = () => ({ status: 403, body: {} });
    await expect(client.getWorkItem(target, 7)).rejects.toMatchObject({ code: 'ADO_NO_ACCESS' });
  });
});
