#!/usr/bin/env node
/**
 * US-420: browser checks on the built web app, on every build.
 *  - Performance budget: Largest Contentful Paint at or under 2.5 s (spec
 *    v0.8 section 13) for the first page, on a throttled "slow 4G" phone.
 *  - WCAG 2.2 AA scan (axe-core, colour contrast included) of the main
 *    signed-in pages (e2e/pages.mjs).
 * No database or Keycloak is needed: a stand-in sign-in server answers the
 * code flow, and the API's answers are replayed from e2e/fixtures.json
 * (re-record them with e2e/record-fixtures.mjs).
 *
 *   npm run build -w apps/web && node apps/web/e2e/a11y-perf.mjs
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { PAGES } from './pages.mjs';

const ISSUER = 'http://localhost:8080/realms/delivery-platform';
const CLIENT_ID = 'delivery-platform-web';
const API = 'http://localhost:3000/api/v1';
const fixtures = JSON.parse(await readFile(new URL('./fixtures.json', import.meta.url), 'utf8')).answers;

const ROOT = fileURLToPath(new URL('../dist/web/browser/', import.meta.url));
const LCP_BUDGET_MS = 2500;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

/** Serves the build like the production web server: compressed files, else index.html. */
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  for (const file of [join(ROOT, path), join(ROOT, 'index.html')]) {
    try {
      const body = await readFile(file);
      const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', ...(gzip ? { 'content-encoding': 'gzip' } : {}) });
      return res.end(gzip ? gzipSync(body) : body);
    } catch {
      // try the next
    }
  }
  res.writeHead(404).end();
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (claims) => `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(claims)}.c2lnbmF0dXJl`;

/** A stand-in Keycloak for the code flow, and the recorded API. */
async function standIns(context) {
  let nonce = '';
  await context.route(`${ISSUER}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice(new URL(ISSUER).pathname.length);
    if (path === '/.well-known/openid-configuration') {
      return route.fulfill({
        json: {
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
          token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
          end_session_endpoint: `${ISSUER}/protocol/openid-connect/logout`,
          jwks_uri: `${ISSUER}/protocol/openid-connect/certs`,
          userinfo_endpoint: `${ISSUER}/protocol/openid-connect/userinfo`,
        },
      });
    }
    if (path === '/protocol/openid-connect/certs') return route.fulfill({ json: { keys: [] } });
    if (path === '/protocol/openid-connect/auth') {
      const state = url.searchParams.get('state') ?? '';
      nonce = state.split(';')[0];
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', 'stand-in-code');
      back.searchParams.set('state', state);
      return route.fulfill({ status: 302, headers: { location: back.toString() } });
    }
    if (path === '/protocol/openid-connect/token') {
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: ISSUER, aud: CLIENT_ID, sub: 'alice', azp: CLIENT_ID, iat: now, exp: now + 3600, email: 'alice@acme.example' };
      return route.fulfill({
        json: {
          access_token: jwt(claims),
          id_token: jwt({ ...claims, nonce, at_hash: 'stand-in' }),
          token_type: 'Bearer',
          expires_in: 3600,
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await context.route(`${API}/**`, (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204 });
    const url = new URL(req.url());
    // Reads, and the few questions asked with POST (checking a mapping before it is saved).
    const answer = fixtures[`${req.method() === 'GET' ? '' : `${req.method()} `}${url.pathname}${url.search}`];
    return answer !== undefined ? route.fulfill({ json: answer }) : route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
  });
}

const browser = await chromium.launch();
const failures = [];
try {
  // Performance: the first page a person sees, on a slow phone network.
  // The median of three loads, so one slow run doesn't decide.
  const lcps = [];
  for (let run = 0; run < 3; run++) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    await standIns(context);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.addInitScript(() => {
      window.__lcp = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__lcp = e.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    });
    await page.goto(origin + '/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    lcps.push(await page.evaluate(() => window.__lcp));
    await context.close();
  }
  const lcp = [...lcps].sort((a, b) => a - b)[1];
  console.log(`First page: Largest Contentful Paint ${Math.round(lcp)} ms, median of ${lcps.map(Math.round).join(', ')} (budget ${LCP_BUDGET_MS} ms, slow 4G, 4x slower CPU)`);
  if (!lcp) failures.push('no Largest Contentful Paint measured');
  if (lcp > LCP_BUDGET_MS) failures.push(`Largest Contentful Paint ${Math.round(lcp)} ms is over the ${LCP_BUDGET_MS} ms budget`);

  // Accessibility: signed in, every main page.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await standIns(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(origin + '/');
  await page.getByRole('main').getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForLoadState('networkidle');
  for (const path of PAGES) {
    await page.goto(origin + path, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    const signedIn = await page.getByRole('button', { name: 'Sign out' }).count();
    const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    const found = scan.violations.map((v) => `${v.id} (${v.impact}): ${v.help} at ${v.nodes.slice(0, 5).map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`).join(', ')}`);
    console.log(`${path}: ${scan.passes.length} accessibility rules passed, ${found.length} failed`);
    for (const f of found) console.log(`  ${f}`);
    if (!signedIn) failures.push(`${path}: not signed in, the page was not scanned`);
    if (found.length) failures.push(`${path}: ${found.length} accessibility violations`);
  }
  if (errors.length) failures.push(`page errors: ${errors.join('; ')}`);
  await context.close();
} finally {
  await browser.close();
  server.close();
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
