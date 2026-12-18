// Start a disposable local Yaeger API on PORT=18421 and install tests/mp dependencies.
// Run like discovery.cjs. Test the shared lobby, not the separate game engine.
const { chromium } = require('playwright-core');
const { io } = require(require.resolve('socket.io-client', { paths: [__dirname + '/../mp'] }));
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const origin = 'http://127.0.0.1:18421';

(async () => {
  const site = http.createServer((req, res) => {
    const path = new URL(req.url, origin).pathname;
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (file !== 'index.html' && !/^assets\/[\w.-]+\.(js|css|json)$/.test(file) &&
        !/^apps\/stickshot-orig\/(index.html|wonder-stickshot.js)$/.test(file)) {
      res.writeHead(404).end();
      return;
    }
    const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', json: 'application/json' };
    res.setHeader('Content-Type', types[file.split('.').pop()]);
    fs.createReadStream(file).on('error', () => res.writeHead(404).end()).pipe(res);
  });
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  const host = io(origin + '/mp', { reconnection: false });
  try {
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${site.address().port}`;
    const page = await browser.newPage({ viewport: { width: 375, height: 720 } });
    page.setDefaultTimeout(9000);
    await page.addInitScript(api => { window.WONDER_MP_ORIGIN = api; }, origin);
    let requests = 0;
    let offline = false;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base) return route.continue();
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/api/mp/rooms') {
        requests++;
        return offline ? route.abort() : route.continue();
      }
      if (url.pathname.startsWith('/socket.io/')) return route.continue();
      return route.abort();
    });
    async function browse() {
      await page.goto(base);
      await page.waitForFunction(() => window.WonderHub?.registry()?.length);
      await page.keyboard.press('Control+k');
      await page.click('[data-filter="rooms"]');
    }
    await browse();
    await page.getByText(/No open StickShot/).waitFor();
    offline = true;
    await page.click('[data-refresh]');
    await page.getByText(/Can’t load rooms/).waitFor();
    offline = false;
    const room = await host.timeout(5000).emitWithAck('mp:create', {
      game: 'stickshot', name: 'Marble', maxPlayers: 2
    });
    assert.ok(room.ok);
    await page.click('[data-refresh]');
    await page.waitForSelector('.wh-room');
    assert.match(await page.innerText('.wh-room'), /Marble/);
    await page.fill('#wh-input', 'unknown');
    assert.equal(await page.locator('.wh-room').count(), 0);
    await page.fill('#wh-input', room.code.toLowerCase());
    assert.equal(requests, 3);
    await page.press('#wh-input', 'Enter');
    await page.waitForURL(`**/stickshot-orig/index.html?room=${room.code}`);

    await page.waitForFunction(() => document.body.textContent.includes("2/2"));
    const observer = await browser.newPage();
    await observer.addInitScript(api => { window.WONDER_MP_ORIGIN = api; }, origin);
    await observer.route('**/*', route => [origin, base].includes(new URL(route.request().url()).origin)
      ? route.continue() : route.abort());
    await observer.goto(base);
    await observer.keyboard.press('Control+k');
    await observer.click('[data-filter="rooms"]');
    await observer.getByText(/No open StickShot/).waitFor();
    const result = await observer.request.get(origin + '/api/mp/rooms?game=stickshot');
    assert.equal((await result.json()).rooms[0].players.length, 2);
    console.log('StickShot room discovery and two-client lobby join passed');
  } finally {
    site.close();
    host.disconnect();
    await browser.close();
  }
})();
