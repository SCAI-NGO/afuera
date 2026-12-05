// SPDX-License-Identifier: AGPL-3.0-or-later
//
// End-to-end in a real browser (section 15): invite → register → add
// credential → create token → call through the gateway → rotate the upstream
// key → call again with the same token. Also runs the crypto-formats vectors
// in the browser build and checks the public face.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type Page, chromium } from 'playwright';
import { type TestServer, startServer, startUpstream } from '../apps/server/tests/harness.js';
import vectors from '../packages/crypto-formats/tests/vectors.json';

const WEB_DIST = new URL('../apps/web/dist', import.meta.url).pathname;
const SHOTS = process.env.E2E_SCREENSHOTS ?? '';

let srv: TestServer;
let upstream: ReturnType<typeof startUpstream>;
let browser: Browser;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function registerThroughInvite(
  page: Page,
  link: string,
  username: string,
  password: string,
): Promise<void> {
  await page.goto(link);
  await page.fill('input[name=username]', username);
  await page.fill('#account input[name=password]', password);
  await page.fill('#account input[name=again]', password);
  await page.click('#account input[type=submit]');
  const key = (await page.textContent('#key'))?.trim() ?? '';
  expect(key).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{1,4}){12}$/);
  await page.fill('input[name=check]', key.slice(-4));
  await page.check('input[name=ack]');
  await page.click('#recovery input[type=submit]');
  await page.waitForURL('**/app/');
  await page.getByText('catalogue', { exact: true }).first().waitFor();
}

beforeAll(async () => {
  upstream = startUpstream();
  srv = await startServer({ AFUERA_WEB_DIR: WEB_DIST });
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  upstream?.stop();
  await srv?.stop();
});

describe('browser', () => {
  test('crypto-formats vectors reproduce in the browser build', async () => {
    const built = await Bun.build({
      entrypoints: [new URL('./vectors-entry.ts', import.meta.url).pathname],
      target: 'browser',
      format: 'iife',
    });
    expect(built.success).toBe(true);
    const code = await built.outputs[0]!.text();
    const page = await browser.newPage();
    await page.setContent('<!doctype html><title>vectors</title>');
    await page.addScriptTag({ content: code });
    const fromBrowser = await page.evaluate(
      () => (window as unknown as { __vectors: unknown }).__vectors,
    );
    expect(fromBrowser).toEqual(vectors);
    await page.close();
  });

  test('the public face: a bare login page and the CO2 decoy', async () => {
    const page = await browser.newPage();
    const res = await page.goto(srv.base);
    expect(res?.headers().server).toBeUndefined();
    expect(await page.title()).toBe('login');
    const html = await page.content();
    expect(html.toLowerCase()).not.toContain('afuera');
    expect(html).not.toContain('<style');
    await shot(page, '01-login');
    await page.click('#guest');
    await page.waitForURL('**/co2');
    expect(await page.textContent('pre')).toContain('year,month,decimal date,average');
    await shot(page, '02-decoy');
    await page.close();
  });

  test('invite → register → credential → token → gateway → rotate → gateway', async () => {
    // Super-admin through the bootstrap invite.
    const out = await srv.cli('bootstrap');
    const link = out.match(/https:\/\/gateway\.example\.org(\/invite#[A-Za-z0-9_-]+)/)?.[1];
    expect(link).toBeTruthy();
    const adminContext = await browser.newContext();
    const admin = await adminContext.newPage();
    await registerThroughInvite(admin, `${srv.base}${link}`, 'root', 'root-password-123');

    // A template for the mock upstream.
    await admin.goto(`${srv.base}/app/#/templates`);
    await admin.getByRole('button', { name: '[new template]' }).click();
    await admin.getByLabel('template YAML').fill(`slug: mock
displayName: Mock API
description: The test upstream
upstream:
  origin: ${upstream.origin}
allow:
  methods: [GET, POST]
  pathPrefixes: [/v1/]
fields:
  - key: key
    label: API key
    type: secret
    help: Any value will do.
inject:
  - in: header
    name: x-mock-key
    value: "KEY {{key}}"
inboundAuth:
  mirrorInject: true
`);
    await admin.getByRole('button', { name: '[save]' }).click();
    await admin.getByText('Created.').waitFor();
    await shot(admin, '03-templates');

    // An invite for a user.
    await admin.goto(`${srv.base}/app/#/invites`);
    await admin.getByRole('button', { name: '[create invite]' }).click();
    const userLink = (await admin.getByTestId('once-value').textContent())?.trim() ?? '';
    expect(userLink).toContain('/invite#');
    await shot(admin, '04-invite');

    // The user registers and stores a credential.
    const userContext = await browser.newContext();
    const user = await userContext.newPage();
    await registerThroughInvite(user, userLink, 'alice', 'alice-password-123');
    await shot(user, '05-catalogue');
    await user.getByRole('button', { name: '[add credential]' }).click();
    await user.getByLabel('name of this credential').fill('work');
    await user.locator('#field-mock-key').fill('first-upstream-key');
    await user.getByRole('button', { name: '[save]' }).click();
    await user.getByText('Saved "work" for Mock API').waitFor();

    // A token with access to it.
    await user.goto(`${srv.base}/app/#/tokens`);
    await user.getByRole('button', { name: '[new token]' }).click();
    await user.getByLabel('label').fill('laptop');
    await user.getByLabel('Mock API').selectOption({ label: 'use "work"' });
    await user.getByRole('button', { name: '[create token]' }).click();
    const token = (await user.getByTestId('once-value').textContent())?.trim() ?? '';
    expect(token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    await shot(user, '06-token');

    // Through the gateway.
    const first = await fetch(`${srv.base}/mock/v1/hello`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(first.status).toBe(200);
    expect(upstream.seen.at(-1)?.headers['x-mock-key']).toBe('KEY first-upstream-key');

    // Rotate the upstream key in the browser.
    await user.goto(`${srv.base}/app/#/credentials`);
    await user.getByRole('button', { name: '[edit / rotate key]' }).click();
    await user.locator('#field-mock-key').fill('second-upstream-key');
    await user.getByRole('button', { name: '[save]' }).click();
    await user.getByText('Saved. Tokens that use this credential').waitFor();
    await shot(user, '07-credentials');

    // Same token, new key.
    const second = await fetch(`${srv.base}/mock/v1/hello`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(second.status).toBe(200);
    expect(upstream.seen.at(-1)?.headers['x-mock-key']).toBe('KEY second-upstream-key');

    // A new tab has no key: it asks for the password, then opens the same vault.
    const otherTab = await userContext.newPage();
    await otherTab.goto(`${srv.base}/app/#/credentials`);
    await otherTab.getByText('vault locked').waitFor();
    await otherTab.getByLabel('password').fill('alice-password-123');
    await otherTab.getByRole('button', { name: '[unlock]' }).click();
    await otherTab.getByText('Mock API').first().waitFor();

    // Signing in through the 1994 page works too.
    const fresh = await browser.newPage();
    await fresh.goto(srv.base);
    await fresh.fill('input[name=username]', 'alice');
    await fresh.fill('input[name=password]', 'alice-password-123');
    await fresh.click('input[type=submit]');
    await fresh.waitForURL('**/app/');
    await fresh.getByText('Mock API').first().waitFor();

    await shot(admin, '08-users-before');
    await admin.goto(`${srv.base}/app/#/users`);
    await admin.getByText('alice').waitFor();
    await shot(admin, '09-users');
    await adminContext.close();
    await userContext.close();
    await fresh.close();
  });
});
