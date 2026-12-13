import { chromium } from 'playwright-core';
import process from 'node:process';
import { origin } from './ceremony.mjs';

export async function virtualBrowser(t) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: [
      '--disable-background-networking',
      '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--no-proxy-server',
    ],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', offline: true });
  await context.route('**/*', (route) =>
    [origin + '/', 'https://sub.auth.oep.test/'].includes(route.request().url())
      ? route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><title>Local test</title>',
        })
      : route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const attach = async (transport = 'internal') =>
    (
      await cdp.send('WebAuthn.addVirtualAuthenticator', {
        options: {
          protocol: 'ctap2',
          transport,
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      })
    ).authenticatorId;
  const activate = (authenticatorId, enabled) =>
    cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled });
  async function sign({ options, registration }) {
    return page.evaluate(
      async ({ options, registration }) => {
        const c = globalThis.PublicKeyCredential;
        const api = globalThis.navigator.credentials;
        return (
          registration
            ? await api.create({ publicKey: c.parseCreationOptionsFromJSON(options) })
            : await api.get({ publicKey: c.parseRequestOptionsFromJSON(options) })
        ).toJSON();
      },
      { options, registration },
    );
  }
  return { context, page, cdp, attach, activate, sign };
}
