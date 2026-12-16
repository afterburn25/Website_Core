'use strict';

// CI-only browser check of the already-installed, exact Catering artifact.
// Fixed loopback endpoints and disposable fixture credentials; no live hosts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { chromium } = require('playwright');

let phase = 'startup';
const mode = process.argv[4] ?? 'root';
const fixtures = {
  root: { frontend: 8112, backend: 8113, basePath: '', username: 'ci-owner', password: 'ci-acceptance-pass-1' },
  subfolder: { frontend: 8103, backend: 8104, basePath: '/catering', username: 'ci-subfolder', password: 'ci-subfolder-test-only-1' },
};
assert.ok(Object.hasOwn(fixtures, mode), 'Unknown browser fixture');
const fixture = fixtures[mode];
const origin = 'https://127.0.0.1:' + fixture.frontend;
const url = (path) => origin + fixture.basePath + '/index.php?p=' + path;
function appRoute(parsed) {
  if (parsed.origin !== origin) return null;
  if (fixture.basePath && !parsed.pathname.startsWith(fixture.basePath + '/')) return null;
  const path = parsed.pathname.slice(fixture.basePath.length);
  return parsed.searchParams.get('p') || path.replace(/^\/index\.php(?=\/|$)/, '') || '/';
}
const proxy = https.createServer({
  key: fs.readFileSync(process.argv[2]),
  cert: fs.readFileSync(process.argv[3]),
}, (req, res) => {
  const upstream = http.request({
    hostname: '127.0.0.1', port: fixture.backend, method: req.method, path: req.url,
    headers: { ...req.headers, host: '127.0.0.1:' + fixture.frontend, 'x-forwarded-proto': 'https' },
  }, (response) => {
    res.writeHead(response.statusCode, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => {
    res.writeHead(502);
    res.end('Loopback backend unavailable');
  });
  req.pipe(upstream);
});

async function visible(locator, message) {
  await locator.waitFor({ state: 'visible', timeout: 15000 });
  assert.ok(await locator.isVisible(), message);
}

async function go(page, path) {
  const response = await page.goto(url(path), { waitUntil: 'load', timeout: 30000 });
  assert.ok(response && response.status() === 200, 'Expected successful browser navigation: ' + path);
  assert.ok(appRoute(new URL(page.url())) !== null, 'Navigation escaped installed base path');
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    ignoreHTTPSErrors: true, // disposable self-signed loopback certificate only
  });
  // Never allow browser traffic to any external or production service.
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  const coreAssets = new Map();
  page.on('pageerror', () => errors.push('browser page error'));
  page.on('response', response => {
    const parsed = new URL(response.url());
    if (parsed.origin !== origin) return;
    const route = appRoute(parsed);
    if (route === '/_a/core/css/admin.css' || route === '/_a/core/js/admin.js') {
      coreAssets.set(route, response.status());
    }
  });
  try {
    phase = viewport.name + ': public home';
    await go(page, '/');
    await visible(page.locator('h1').first(), 'Public heading missing');
    assert.ok((await page.locator('body').innerText()).includes('Catering'),
      'Installed Catering content missing');
    assert.ok(await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth + 4),
    'Public page overflows viewport');

    // An unauthenticated protected route must redirect to the sign-in form.
    phase = viewport.name + ': anonymous admin';
    await go(page, '/admin');
    await visible(page.getByRole('heading', { name: 'Administrator sign in' }), 'Anonymous admin exposed');
    phase = viewport.name + ': sign in';
    const before = (await context.cookies()).find(cookie => cookie.name === 'WCSID');
    assert.ok(before, 'Anonymous session cookie missing');
    await page.getByLabel('Username', { exact: true }).fill(fixture.username);
    await page.getByLabel('Password', { exact: true }).fill(fixture.password);
    await Promise.all([
      page.waitForURL(u => appRoute(u) === '/admin', { timeout: 30000 }),
      page.getByRole('button', { name: 'Sign in', exact: true }).click(),
    ]);
    await visible(page.locator('#admin-content'), 'Authenticated admin shell missing');
    phase = viewport.name + ': session cookie scope and rotation';
    const after = (await context.cookies()).find(cookie => cookie.name === 'WCSID');
    assert.ok(after && after.value !== before.value, 'Session ID did not rotate on login');
    assert.ok(after.path === fixture.basePath + '/' && after.httpOnly && after.sameSite === 'Lax',
      'Session cookie path or security attributes incorrect');
    phase = viewport.name + ': admin assets';
    assert.equal(coreAssets.get('/_a/core/css/admin.css'), 200, 'Core admin CSS did not load');
    assert.equal(coreAssets.get('/_a/core/js/admin.js'), 200, 'Core admin JS did not load');

    phase = viewport.name + ': session persistence';
    // Confirm the existing real session survives a full navigation.
    await go(page, '/admin');
    await visible(page.locator('#admin-content'), 'Session lost on reload');
    if (viewport.width < 600) {
      phase = viewport.name + ': mobile navigation';
      const toggle = page.getByRole('button', { name: 'Open administration menu' });
      await visible(toggle, 'Mobile navigation toggle missing');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await page.keyboard.press('Escape');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    }
    phase = viewport.name + ': account menu and sign out';
    const accountMenu = page.locator('details.account-menu > summary');
    await visible(accountMenu, 'Account menu missing');
    await accountMenu.click();
    const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
    await visible(signOut, 'Sign-out missing after opening account menu');
    await Promise.all([
      page.waitForURL(u => appRoute(u) === '/admin/login', { timeout: 30000 }),
      signOut.click(),
    ]);
    phase = viewport.name + ': post-logout protection';
    await go(page, '/admin');
    await visible(page.getByRole('heading', { name: 'Administrator sign in' }), 'Session survived logout');
    assert.equal(errors.length, 0, 'Unhandled browser JavaScript errors');
    console.log('PASS: installed browser acceptance ' + mode + ' ' + viewport.name);
  } finally {
    await context.close();
  }
}

(async () => {
  await new Promise((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(fixture.frontend, '127.0.0.1', resolve);
  });
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    for (const viewport of [
      { name: 'desktop', width: 1440, height: 900 },
      { name: 'mobile', width: 390, height: 844 },
    ]) await runViewport(browser, viewport);
  } finally {
    if (browser) await browser.close();
    proxy.closeAllConnections();
    await new Promise(resolve => proxy.close(resolve));
  }
})().catch(() => {
  // Do not dump browser traces, DOM, cookies, form contents, or private paths.
  console.error('FAIL: installed browser acceptance ' + mode + ' at ' + phase);
  process.exitCode = 1;
});
