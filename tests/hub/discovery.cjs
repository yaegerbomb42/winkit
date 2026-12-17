// From repo root with playwright-core installed: node tests/hub/discovery.cjs /path/to/chromium
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const registry = require('../../assets/apps-registry.json');

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[2], args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 720 } });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => route.fulfill(route.request().url().endsWith('.json')
      ? { json: registry } : { contentType: 'text/html', body: '<body></body>' }));
    await page.goto('https://hub.test/');
    await page.addScriptTag({ path: 'assets/wonder-id.js' });
    await page.addScriptTag({ path: 'assets/wonder-hub.js' });
    await page.waitForFunction(() => window.WonderHub.registry()?.length);
    await page.keyboard.press('Control+k');
    const list = page.locator('.wh-row');
    assert.equal(await list.count(), registry.apps.length);
    await page.click('[data-filter="3d"]');
    assert.equal(await list.count(), registry.apps.filter(a => a.cat === '3d').length);
    await page.fill('#wh-input', 'blob brawls');
    assert.equal(await list.count(), 1);
    await page.click('[data-star="dweebs-orig"]');
    await page.keyboard.press('Escape');
    await page.click('#wonderhub-pill [data-search]');
    await page.click('[data-filter="favorites"]');
    assert.equal(await list.count(), 1);
    await page.click('[data-star="dweebs-orig"]');
    assert.equal(await list.count(), 0);
    // Control completion order without sending any account data over the network.
    await page.evaluate(() => {
      window.calls = [];
      WonderID.isLoggedIn = () => true;
      WonderID.search = query => new Promise(resolve => {
        window.calls.push(query);
        window.finishSearch = () => resolve({ users: [{ handle: 'sample', avatar: { emoji: '<b>text</b>' } }] });
      });
    });
    await page.click('[data-filter="all"]');
    await page.locator('#wh-input').pressSequentially('sample');
    await page.waitForFunction(() => window.calls.length);
    assert.deepEqual(await page.evaluate(() => window.calls), ['sample']);
    await page.fill('#wh-input', '');
    await page.evaluate(() => window.finishSearch());
    assert.equal(await list.count(), registry.apps.length);
    await page.fill('#wh-input', 'sample');
    await page.waitForFunction(() => window.calls.length === 2);
    await page.evaluate(() => window.finishSearch());
    assert.equal(await page.locator('.wh-empty, .wh-emoji b').count(), 0);
    assert.match(await list.innerText(), /@sample/);
    assert.deepEqual(errors, []);
    console.log('Discovery passed');
  } finally { await browser.close(); }
})();
