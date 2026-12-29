import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const directory = new URL('../dist/offline/Minds/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
const registered = JSON.parse(await readFile(new URL('../../figma/manifest.json', import.meta.url), 'utf8'));
assert.equal(manifest.name, 'Minds');
assert.match(manifest.id, /^\d+$/);
assert.equal(manifest.id, registered.id);
assert.deepEqual(manifest.networkAccess.allowedDomains, ['none']);
const html = await readFile(new URL(manifest.ui, directory), 'utf8');
const code = await readFile(new URL(manifest.main, directory), 'utf8');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 380, height: 520 } });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().startsWith('http')) errors.push(request.url()); });
  // An editor can load the panel after DOMContentLoaded. Do not send an
  // account or selection reply: the local audiences must already be present.
  await page.goto('about:blank');
  const title = await page.evaluate(source => {
    let panelTitle;
    const figma = { ui: {}, currentPage: { selection: [] }, base64Encode: bytes => btoa(String.fromCharCode(...bytes)),
      on(_, listener) { window.selectionChanged = listener; }, showUI(_, options) { panelTitle = options.title; } };
    new Function('figma', '__html__', source)(figma, '');
    window.startEditor = () => {
      figma.ui.postMessage = pluginMessage => window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://www.figma.com', source: window, data: { pluginMessage },
      }));
      window.addEventListener('message', event => {
        if (event.origin === 'null' && event.data?.pluginMessage) figma.ui.onmessage(event.data.pluginMessage);
      });
      const pixel = document.createElement('canvas').toDataURL().split(',')[1];
      window.selectFrames = count => {
        figma.currentPage.selection = Array.from({ length: count }, (_, i) => ({
          type: 'FRAME', id: '1:' + i, name: 'Design ' + (i + 1), width: 300, height: 150,
          exportAsync: async () => Uint8Array.from(atob(pixel), c => c.charCodeAt(0)),
        }));
        window.selectionChanged();
      };
    };
    return panelTitle;
  }, code);
  assert.equal(title, manifest.name);
  await page.evaluate(source => {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    document.head.append(doc.querySelector('style'));
    document.body.append(doc.querySelector('main'));
    for (const script of doc.querySelectorAll('script')) {
      const element = document.createElement('script');
      element.textContent = script.textContent;
      document.body.append(element);
    }
  }, html);
  assert.deepEqual(errors, []);
  assert.equal(await page.locator('#connect').count(), 0);
  assert.equal(await page.getByRole('button', { name: /Connect Minds|Refresh connection|Disconnect/ }).count(), 0);
  assert.match(await page.getByRole('combobox').innerText({ timeout: 3000 }), /Frequent travelers/);
  assert.ok(await page.getByRole('button', { name: 'Evaluate design' }).isDisabled({ timeout: 3000 }));
  console.log('Offline plugin opens directly after document load without login or host replies.');
  await page.evaluate(() => window.startEditor());
  for (const count of [1, 3, 2, 4]) {
    await page.evaluate(count => window.selectFrames(count), count);
    await page.locator('figcaption').nth(count - 1).waitFor();
    await page.getByRole('button', { name: count === 1 ? 'Evaluate design' : 'Compare designs' }).click();
    const bars = page.locator('[data-chart-renderer="liquid"]');
    await bars.first().waitFor();
    assert.equal(await bars.count(), count);
    const body = await page.getByRole('status').boundingBox();
    for (const [index, bar] of (await bars.all()).entries()) {
      const track = await bar.boundingBox();
      const fill = bar.locator('[data-liquid-fill]');
      const filled = await fill.boundingBox();
      assert.equal(track.x, body.x);
      assert.equal(track.width, body.width);
      if (count === 1) {
        const score = await page.getByText('4.2', { exact: true }).boundingBox();
        assert.equal(score.x, track.x);
        assert.ok(score.y + score.height <= track.y);
      } else {
        const caption = page.locator('[data-percentage-summary]').nth(index);
        const label = caption.getByText('ABCD'[index], { exact: true });
        const value = caption.getByText(/^\d+%$/);
        const percent = Number.parseFloat(await value.innerText());
        const left = await label.boundingBox();
        const right = await value.boundingBox();
        assert.equal(left.x, track.x);
        assert.ok(Math.abs(right.x + right.width - track.x - track.width) < 1);
        assert.ok(Math.max(left.y + left.height, right.y + right.height) <= track.y);
        assert.ok(Math.abs(filled.width / track.width - percent / 100) < 0.001);
      }
      assert.equal(track.height, 44);
      assert.equal(filled.height, track.height);
      assert.equal(filled.x, track.x);
      assert.equal(await fill.evaluate(el => getComputedStyle(el).borderRadius), '0px');
    }
    const replies = page.getByRole('article');
    assert.equal(await replies.count(), 3);
    for (const reply of await replies.all()) {
      const picture = reply.locator('.minds-identity img');
      await picture.evaluate(img => img.decode());
      assert.ok(await picture.evaluate(img => img.naturalWidth > 0));
      const message = await reply.locator('p').boundingBox();
      assert.equal(message.width, (await reply.boundingBox()).width);
      const portrait = await picture.boundingBox();
      assert.ok(message.y >= portrait.y + portrait.height);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 380);
    await page.getByRole('button', { name: 'Back to selection' }).click();
  }
  assert.deepEqual(errors, []);
  console.log('Offline rating and comparisons use standard bars, embedded Mind portraits and full-width messages.');
} finally { await browser.close(); }
