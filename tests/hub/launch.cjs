// Run like discovery.cjs. Serve the real hub; stop at the iframe boundary.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { apps } = require('../../assets/apps-registry.json');

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  try {
    const page = await browser.newPage({ permissions: ['clipboard-read', 'clipboard-write'] });
    page.setDefaultTimeout(5000);
    const origin = 'https://hub.test';
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({ path: 'index.html' });
      if (/^\/assets\/[\w.-]+\.(js|css|json)$/.test(url.pathname)) {
        return route.fulfill({ path: url.pathname.slice(1) });
      }
      return route.fulfill({ body: '' });
    });
    await page.goto(origin + '/?private=omit#fragment');
    await page.waitForFunction(() => window.WonderHub?.registry()?.length);
    await page.keyboard.press('Control+k');
    await page.click('[data-share="drive"]');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(link, origin + '/?app=drive');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    const dialog = page.waitForEvent('dialog');
    const copy = page.click('[data-share="drive"]');
    const prompt = await dialog;
    assert.equal(prompt.defaultValue(), link);
    await prompt.dismiss();
    await copy;
    await page.goto(link);
    await page.waitForSelector('iframe[src*="/drive/"]');
    assert.equal(await page.evaluate(() => WonderHub.activatePod('unknown-pod')), 'unavailable');
    await page.goto(origin);
    await page.waitForFunction(() => window.WonderHub?.registry()?.length);
    const outcomes = await page.evaluate(() => Promise.all([
      WonderHub.activatePod('drive'), WonderHub.activatePod('world')
    ]));
    assert.deepEqual(outcomes, ['cancelled', 'in-hub']);
    for (const app of apps) {
      await page.goto(origin);
      await page.waitForFunction(() => window.WonderHub?.registry()?.length);
      await page.keyboard.press('Control+k');
      await page.locator(`[data-star="${app.slug}"]`).locator('..').click();
      await page.waitForSelector(`iframe[src*="/${app.slug}/"]`);
      assert.equal(await page.evaluate(() => WonderHub.recents()[0]), app.slug);
      assert.equal(page.url(), origin + '/');
    }
    console.log('Shared link and all', apps.length, 'hub launches passed');
  } finally { await browser.close(); }
})();
