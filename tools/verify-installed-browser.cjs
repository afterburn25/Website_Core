'use strict';

// CI-only browser check of already-installed industry artifacts.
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
  landscaping: { frontend: 8103, backend: 8104, basePath: '/landscaping', username: 'ci-subfolder', password: 'ci-subfolder-test-only-1' },
};
assert.ok(Object.hasOwn(fixtures, mode), 'Unknown browser fixture');
const fixture = fixtures[mode];
const switchArchives = process.argv.slice(5);
assert.ok(switchArchives.length === 0 || (mode === 'landscaping' && switchArchives.length === 4),
  'Unexpected industry switch fixture');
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

// Both fixtures use real public form submissions and persisted admin changes,
// never browser-side success stubs. No test submits to an external service.
async function submitLandscapingEstimate(page, viewport) {
  phase = viewport.name + ': landscaping public routes';
  for (const path of ['/services', '/services/lawn-maintenance', '/projects',
    '/maintenance-plans', '/service-areas', '/seasonal-services', '/about', '/contact']) {
    await go(page, path);
    assert.equal(appRoute(new URL(page.url())), path, 'Public route redirected unexpectedly');
    await visible(page.locator('main h1').first(), 'Industry public heading missing');
  }
  phase = viewport.name + ': public estimate request';
  await go(page, '/');
  const estimateLink = page.getByRole('link', { name: 'Transform My Yard →', exact: true });
  await Promise.all([
    page.waitForURL(u => appRoute(u) === '/request-estimate', { timeout: 30000 }),
    estimateLink.click(),
  ]);
  const form = page.locator('form.l-estimate-form');
  await visible(form, 'Estimate form absent');
  const name = 'CI browser estimate ' + viewport.name;
  for (const [field, value] of Object.entries({
    name, email: viewport.name + '@example.test', phone: '555-0100',
    address: '100 Fixture Street', city: 'Test City', state: 'LA', zip: '70000',
    message: 'Synthetic browser acceptance request',
  })) {
    await form.locator('[name="' + field + '"]').fill(value);
  }
  await form.locator('[name="service_interest"]').selectOption('Lawn Maintenance');
  await form.locator('[name="consent"]').check();
  await Promise.all([
    page.waitForURL(u => appRoute(u) === '/request-estimate' && u.searchParams.get('sent') === '1',
      { timeout: 30000 }),
    form.getByRole('button', { name: 'Send estimate request' }).click(),
  ]);
  await visible(page.getByRole('heading', { name: 'Request received.' }), 'Estimate confirmation missing');
  return name;
}

async function reviewLandscapingEstimate(page, viewport, name) {
  phase = viewport.name + ': landscaping admin routes';
  for (const [screen, heading] of Object.entries({
    services: 'Services', projects: 'Projects', plans: 'Maintenance Plans',
    areas: 'Service Areas', seasonal: 'Seasonal Services', settings: 'Landscaping Settings',
  })) {
    const path = '/admin/landscaping/' + screen;
    await go(page, path);
    assert.equal(appRoute(new URL(page.url())), path, 'Module admin route redirected unexpectedly');
    await visible(page.locator('#admin-content'), 'Module admin shell absent');
    await visible(page.getByRole('heading', { level: 1, name: heading, exact: true }), 'Module admin heading absent');
  }
  phase = viewport.name + ': review and save estimate';
  const path = '/admin/landscaping/estimates';
  await go(page, path);
  const card = page.locator('article.card').filter({
    has: page.getByRole('heading', { name: name + ' · Lawn Maintenance', exact: true }),
  });
  await visible(card, 'Submitted estimate not found in admin');
  const notes = 'Reviewed in isolated browser acceptance: ' + viewport.name;
  await card.locator('select[name="status"]').selectOption('reviewing');
  await card.locator('textarea[name="admin_notes"]').fill(notes);
  await Promise.all([
    page.waitForURL(u => appRoute(u) === path && u.searchParams.get('saved') === '1',
      { timeout: 30000 }),
    card.getByRole('button', { name: 'Save lead', exact: true }).click(),
  ]);
  await visible(page.getByText('Estimate lead updated.', { exact: true }), 'Save confirmation absent');
  await go(page, path);
  assert.equal(await card.locator('select[name="status"]').inputValue(), 'reviewing', 'Lead status not persisted');
  assert.equal(await card.locator('textarea[name="admin_notes"]').inputValue(), notes, 'Lead notes not persisted');
}

const modulePage = '/admin/modules';
const cateringId = 'cajunwebpro/catering';
const landscapingId = 'cajunwebpro/landscaping';

function packageRow(page, id) {
  return page.locator('tr[data-package-row]').filter({ has: page.getByText(id, { exact: true }) });
}

async function packageState(page, id, version, state) {
  const row = packageRow(page, id);
  await visible(row, 'Package row missing');
  assert.equal((await row.locator('td').nth(2).innerText()).trim(), version, 'Package version mismatch');
  assert.equal((await row.locator('td').nth(3).innerText()).trim(), state, 'Package state mismatch');
  return row;
}

async function formNavigation(page, submit) {
  const [response] = await Promise.all([
    page.waitForNavigation({ waitUntil: 'load', timeout: 30000 }),
    submit(),
  ]);
  assert.ok(response && response.status() === 200, 'Unexpected form response');
  assert.ok(appRoute(new URL(page.url())) !== null, 'Form escaped subfolder');
}

async function uploadPackage(page, archive) {
  const form = page.locator('form').filter({ has: page.locator('input[type="file"][name="package"]') });
  await form.locator('input[name="package"]').setInputFiles(archive);
  await formNavigation(page, () => form.getByRole('button', { name: 'Upload & stage' }).click());
}

async function checkInactive(page, path) {
  const response = await page.goto(url(path), { waitUntil: 'load', timeout: 30000 });
  assert.equal(response?.status(), 404, 'Inactive industry route remained accessible');
}

async function disablePackage(page, id, version, cancelFirst) {
  const row = await packageState(page, id, version, 'enabled');
  const toggle = row.locator('label.toggle-control');
  const dialog = page.locator('dialog[data-confirm-dialog]');
  const disablePhase = phase;
  if (cancelFirst) {
    phase = disablePhase + ': open confirmation';
    await toggle.click();
    await visible(dialog, 'Disable confirmation absent');
    phase = disablePhase + ': cancel confirmation';
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    // HTMLDialogElement dispatches its close event asynchronously. Wait for
    // the real change handler to restore the toggle, not just for click().
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    phase = disablePhase + ': restore checked toggle';
    await row.locator('input[type="checkbox"]:checked').waitFor({ state: 'attached', timeout: 5000 });
    assert.ok(await row.getByRole('checkbox').isChecked(), 'Cancellation did not restore toggle');
    phase = disablePhase + ': reload unchanged industry state';
    await go(page, modulePage);
    await packageState(page, id, version, 'enabled');
  }
  phase = disablePhase + ': open disable confirmation';
  await toggle.click();
  await visible(dialog, 'Disable confirmation absent');
  phase = disablePhase + ': submit confirmed disable';
  await formNavigation(page, () => dialog.getByRole('button', { name: 'Continue', exact: true }).click());
  phase = disablePhase + ': verify disabled registry state';
  await packageState(page, id, version, 'disabled');
}

async function enablePackage(page, id, version, priorState) {
  const row = await packageState(page, id, version, priorState);
  const control = priorState === 'installed'
    ? row.getByRole('button', { name: 'Enable', exact: true }) : row.locator('label.toggle-control');
  await formNavigation(page, () => control.click());
}

async function switchIndustries(page, viewport, estimateName) {
  phase = viewport.name + ': industry module manager';
  await go(page, modulePage);
  await packageState(page, landscapingId, '1.0.1', 'enabled');
  let cateringState = 'disabled';
  let cateringVersion = '2.1.2';
  if (viewport.name === 'desktop') {
    phase = viewport.name + ': strict unsigned module rejection';
    await uploadPackage(page, switchArchives[0]);
    assert.ok((await page.locator('.flash-error').first().innerText()).includes('Unsigned package'),
      'Strict trust did not report unsigned rejection');
    assert.equal(await packageRow(page, cateringId).count(), 0, 'Unsigned module was staged');
    phase = viewport.name + ': stage and install signed historical module';
    cateringVersion = '2.0.2';
    await uploadPackage(page, switchArchives[1]);
    const staged = await packageState(page, cateringId, cateringVersion, 'staged');
    await formNavigation(page, () => staged.getByRole('button', { name: 'Install', exact: true }).click());
    await packageState(page, cateringId, cateringVersion, 'installed');
    cateringState = 'installed';
  }

  phase = viewport.name + ': prevent two enabled industries';
  await enablePackage(page, cateringId, cateringVersion, cateringState);
  assert.ok((await page.locator('.flash-error').first().innerText()).includes('Disable the active industry package'),
    'Second industry activation was not refused');
  await packageState(page, cateringId, cateringVersion, cateringState);
  await packageState(page, landscapingId, '1.0.1', 'enabled');

  phase = viewport.name + ': disable landscaping and confirm cancellation';
  await disablePackage(page, landscapingId, '1.0.1', true);
  phase = viewport.name + ': enable catering';
  await enablePackage(page, cateringId, cateringVersion, cateringState);
  await packageState(page, cateringId, cateringVersion, 'enabled');
  await packageState(page, landscapingId, '1.0.1', 'disabled');
  phase = viewport.name + ': inactive landscaping routes';
  await checkInactive(page, '/request-estimate');
  await checkInactive(page, '/admin/landscaping/estimates');
  phase = viewport.name + ': catering public and admin routes';
  await go(page, '/menus');
  await visible(page.locator('h1').first(), 'Catering public menu missing');
  await go(page, '/admin/catering/menus');
  await visible(page.getByRole('heading', { level: 1, name: 'Catering Menus', exact: true }), 'Catering admin missing');

  const category = 'CI browser switch category';
  if (viewport.name === 'desktop') {
    phase = viewport.name + ': create catering category via browser';
    const editor = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^Add a category$/ }) });
    phase = viewport.name + ': open legacy category form';
    await editor.locator('summary').click();
    const form = editor.locator('form').filter({ has: page.locator('input[name="action"][value="add_category"]') });
    phase = viewport.name + ': fill legacy category name';
    await form.locator('input[name="name"]').fill(category);
    phase = viewport.name + ': fill legacy category description';
    await form.locator('textarea[name="description"]').fill('Retain historical customer catalog across signed upgrades');
    phase = viewport.name + ': submit legacy category';
    await formNavigation(page, () => form.getByRole('button', { name: 'Add category' }).click());
    phase = viewport.name + ': confirm saved legacy category';
    await visible(page.getByText('Menu changes saved.', { exact: true }), 'Category save confirmation missing');
  }
  phase = viewport.name + ': verify retained catering category';
  await go(page, '/admin/catering/menus');
  await visible(page.getByRole('cell', { name: category, exact: true }), 'Catering category missing after activation');

  if (viewport.name === 'desktop') {
    // Stage the new version, then prove enabled state, working routes and
    // the exact category created through the legacy administrator.
    phase = viewport.name + ': stage exact signed Catering 2.1.2 upgrade';
    await go(page, modulePage);
    await uploadPackage(page, switchArchives[2]);
    let staged = await packageState(page, cateringId, '2.1.2', 'staged');
    phase = viewport.name + ': apply signed upgrade';
    await formNavigation(page, () => staged.getByRole('button', { name: 'Upgrade', exact: true }).click());
    phase = viewport.name + ': signed upgrade outcome';
    // Core flashes also contain a dismiss button (×), so the entire
    // element's text is not an exact match for the message alone.
    const success = page.locator('.flash-ok').filter({ hasText: 'Install complete.' });
    const error = page.locator('.flash-error');
    if (await error.count()) {
      // Report only fixed classifications, never raw flash contents.
      const message = await error.first().innerText();
      const known = ['Package migration failed', 'integrity', 'License', 'Staged files not found',
        'Previous package files were restored', 'Could not replace', 'Could not install'];
      console.error('Upgrade error classes: ' + JSON.stringify(known.filter(token => message.toLowerCase().includes(token.toLowerCase()))));
    }
    await visible(success, 'Upgrade confirmation absent');
    phase = viewport.name + ': verify signed upgrade registry state';
    await packageState(page, cateringId, '2.1.2', 'enabled');
    await packageState(page, landscapingId, '1.0.1', 'disabled');
    phase = viewport.name + ': verify working upgraded module and retained category';
    await go(page, '/menus');
    await visible(page.locator('h1').first(), 'Upgraded public menu missing');
    await go(page, '/admin/catering/menus');
    await visible(page.getByRole('cell', { name: category, exact: true }), 'Category missing after upgrade');

    phase = viewport.name + ': stage signed browser-only failing 2.1.3 upgrade';
    await go(page, modulePage);
    await uploadPackage(page, switchArchives[3]);
    staged = await packageState(page, cateringId, '2.1.3', 'staged');
    phase = viewport.name + ': reject failed migration and restore previous package';
    await formNavigation(page, () => staged.getByRole('button', { name: 'Upgrade', exact: true }).click());
    const failure = await page.locator('.flash-error').first().innerText();
    assert.ok(failure.includes('intentional browser rehearsal failure')
      && failure.includes('Previous package files were restored.'), 'Expected rollback confirmation absent');
    await packageState(page, cateringId, '2.1.2', 'enabled');
    await packageState(page, landscapingId, '1.0.1', 'disabled');
    phase = viewport.name + ': verify restored routes and historical category';
    await go(page, '/menus');
    await visible(page.locator('h1').first(), 'Restored public menu missing');
    await go(page, '/admin/catering/menus');
    await visible(page.getByRole('cell', { name: category, exact: true }), 'Category missing after rollback');
    console.log('PASS: installed signed Catering 2.0.2 to 2.1.2 upgrade and failing migration rollback');
  }

  phase = viewport.name + ': return to landscaping';
  await go(page, modulePage);
  await disablePackage(page, cateringId, '2.1.2', false);
  await enablePackage(page, landscapingId, '1.0.1', 'disabled');
  await packageState(page, landscapingId, '1.0.1', 'enabled');
  await packageState(page, cateringId, '2.1.2', 'disabled');
  await checkInactive(page, '/menus');
  await checkInactive(page, '/admin/catering/menus');

  phase = viewport.name + ': verify retained landscaping estimate';
  await go(page, '/admin/landscaping/estimates');
  const lead = page.locator('article.card').filter({
    has: page.getByRole('heading', { name: estimateName + ' · Lawn Maintenance', exact: true }),
  });
  await visible(lead, 'Landscaping estimate missing after activation');
  assert.equal(await lead.locator('select[name="status"]').inputValue(), 'reviewing');
  assert.equal(await lead.locator('textarea[name="admin_notes"]').inputValue(),
    'Reviewed in isolated browser acceptance: ' + viewport.name);
  console.log('PASS: installed industry switch ' + viewport.name);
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
  let landscapingCss = false;
  page.on('pageerror', () => errors.push('browser page error'));
  page.on('response', response => {
    const parsed = new URL(response.url());
    if (parsed.origin !== origin) return;
    const route = appRoute(parsed);
    if (route && route.endsWith('/assets/css/landscaping.css') && response.status() === 200) {
      landscapingCss = true;
    }
    if (route === '/_a/core/css/admin.css' || route === '/_a/core/js/admin.js') {
      coreAssets.set(route, response.status());
    }
  });
  try {
    phase = viewport.name + ': public home';
    await go(page, '/');
    phase = viewport.name + ': public home heading';
    await visible(page.locator('h1').first(), 'Public heading missing');
    phase = viewport.name + ': public home content';
    assert.ok((await page.locator('body').innerText()).includes(mode === 'landscaping' ? 'Landscaping' : 'Catering'),
      'Installed industry content missing');
    phase = viewport.name + ': public home stylesheet';
    if (mode === 'landscaping') assert.ok(landscapingCss, 'Landscaping stylesheet did not load');
    phase = viewport.name + ': public home horizontal overflow';
    const geometry = await page.evaluate(() => {
      const width = innerWidth;
      const scrollWidth = document.documentElement.scrollWidth;
      if (scrollWidth <= width + 4) return { width, scrollWidth, suspects: [] };
      // Only fixed public-fixture CSS selectors and numeric dimensions. Never
      // emit HTML, input values, URLs, page text, or cookies in the diagnostic.
      const suspects = [];
      const selectors = ['.l-header', '.l-brand', '.l-nav', '.l-nav-list', '.l-hero',
        '.l-hero-copy', '.l-hero-art', '.l-actions', '.l-service-strip', '.l-section',
        '.l-heading', '.l-card-grid', '.l-card', '.l-projects', '.l-project-grid',
        '.l-plan-grid', '.l-plan', '.l-seasonal', '.l-seasonal h2', '.l-footer',
        '.l-footer nav', '.l-footer .l-nav-list', 'main h1', 'main h2'];
      for (const selector of selectors) {
        const matches = [...document.querySelectorAll(selector)];
        for (const [index, element] of matches.entries()) {
          const rect = element.getBoundingClientRect();
          if (rect.right <= width + 4 && element.scrollWidth <= element.clientWidth + 4) continue;
          suspects.push({ selector, index, right: Math.round(rect.right),
            clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
            overflowX: getComputedStyle(element).overflowX });
        }
      }
      return { width, scrollWidth, suspects: suspects.slice(0, 30) };
    });
    if (geometry.scrollWidth > geometry.width + 4) {
      console.error('Public viewport geometry: ' + JSON.stringify(geometry));
      assert.fail('Public page overflows viewport');
    }

    const estimateName = mode === 'landscaping' ? await submitLandscapingEstimate(page, viewport) : null;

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
    if (estimateName !== null) {
      await reviewLandscapingEstimate(page, viewport, estimateName);
      if (switchArchives.length === 4) await switchIndustries(page, viewport, estimateName);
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
    if (mode === 'landscaping') {
      await go(page, '/admin/landscaping/estimates');
      await visible(page.getByRole('heading', { name: 'Administrator sign in' }), 'Private estimates exposed after logout');
    }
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
