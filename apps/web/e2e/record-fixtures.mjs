#!/usr/bin/env node
/**
 * Records the API answers the browser checks replay (e2e/fixtures.json), so
 * CI can scan signed-in pages without a database or Keycloak. Run against
 * the local development stack (API, web app on :4200, Keycloak with the dev
 * seed) after a change to what those pages show:
 *
 *   node apps/web/e2e/record-fixtures.mjs
 */
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { PAGES } from './pages.mjs';

const API = 'http://localhost:3000/api/v1';
const browser = await chromium.launch();
const page = await browser.newPage();
const answers = {};
let tenant = null;
page.on('response', async (res) => {
  const req = res.request();
  if (!req.url().startsWith(API) || !res.ok()) return;
  const url = new URL(req.url());
  // Reads, and the check of a mapping before it is saved, which changes nothing.
  const check = req.method() === 'POST' && url.pathname.endsWith('/mapping/check');
  if (req.method() !== 'GET' && !check) return;
  try {
    answers[`${check ? 'POST ' : ''}${url.pathname}${url.search}`] = await res.json();
  } catch {
    // not JSON
  }
  tenant ??= req.headers()['x-tenant-id'] ?? null;
});

await page.goto('http://localhost:4200/');
await page.getByRole('main').getByRole('button', { name: 'Sign in', exact: true }).click();
await page.fill('#username', 'alice');
await page.fill('#password', 'alice-dev');
await page.click('#kc-login');
await page.waitForURL(/localhost:4200/);
await page.waitForTimeout(1500);
for (const path of PAGES) {
  await page.goto(`http://localhost:4200${path}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
}
await browser.close();
writeFileSync(new URL('./fixtures.json', import.meta.url), JSON.stringify({ recordedAt: new Date().toISOString(), answers }, null, 1) + '\n');
console.log(`Recorded ${Object.keys(answers).length} answers for ${PAGES.length} pages.`);
