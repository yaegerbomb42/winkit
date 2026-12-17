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
    await page.click('[data-share="dweebs-orig"]');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(link, origin + '/?app=dweebs-orig');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    const dialog = page.waitForEvent('dialog');
    const copy = page.click('[data-share="dweebs-orig"]');
    const prompt = await dialog;
    assert.equal(prompt.defaultValue(), link);
    await prompt.dismiss();
    await copy;
    await page.goto(link);
    await page.waitForSelector('iframe[src*="/dweebs-orig/"]');
    assert.equal(await page.evaluate(() => WonderHub.activatePod('unknown-pod')), 'unavailable');
    await page.goto(origin);
    await page.waitForFunction(() => window.WonderHub?.registry()?.length);
    const outcomes = await page.evaluate(() => Promise.all([
      WonderHub.activatePod('dweebs-orig'), WonderHub.activatePod('world')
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
    assert.deepEqual(await page.evaluate(() => WonderHub.recents()), apps.slice(-8).reverse().map(a => a.slug));
    await page.setViewportSize({ width: 375, height: 720 });
    await page.goto(origin);
    await page.waitForFunction(() => window.WonderHub?.registry()?.length);
    await page.evaluate(() => {
      localStorage.setItem('wonder:recents', JSON.stringify(['dweebs-orig', null, 'world', 'dweebs-orig']));
      WonderHub.toggleFavorite('dweebs-orig');
    });
    async function recent() {
      await page.keyboard.press('Control+k');
      await page.click('[data-filter="recent"]');
    }
    await recent();
    assert.equal(await page.locator('.wh-row').count(), 2);
    await page.fill('#wh-input', 'dweebs-orig');
    assert.equal(await page.locator('.wh-row').count(), 1);
    await page.click('[data-pause]');
    await page.locator('.wh-row').click();
    await page.waitForSelector('iframe[src*="/dweebs-orig/"]');
    await page.goto(origin);
    await recent();
    assert.equal(await page.locator('[data-pause]').innerText(), 'Resume history');
    assert.equal(await page.locator('.wh-row').first().innerText().then(t => t.includes('just now')), false);
    await page.click('[data-pause]');
    await page.locator('.wh-row').last().click();
    await page.waitForSelector('iframe[src*="/world/"]');
    await page.goto(origin);
    await recent();
    assert.deepEqual(await page.evaluate(() => WonderHub.recents()), ['world', 'dweebs-orig']);
    assert.match(await page.locator('.wh-row').first().innerText(), /just now/);
    page.once('dialog', dialog => dialog.dismiss());
    await page.click('[data-clear]');
    assert.equal(await page.locator('.wh-row').count(), 2);
    page.once('dialog', dialog => dialog.accept());
    await page.click('[data-clear]');
    assert.equal(await page.locator('.wh-row').count(), 0);
    assert.deepEqual(await page.evaluate(() => WonderHub.favorites()), ['dweebs-orig']);
    console.log('Recent history controls passed');
    console.log('Shared link and all', apps.length, 'hub launches passed');
  } finally { await browser.close(); }
})();
