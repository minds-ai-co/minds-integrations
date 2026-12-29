import { chromium } from 'playwright';
import { readFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { designCheck } from '@minds/creative-review';
import { reviewFixture, sampleResponse, second, keyFinding, summary } from '../test/figma-fixture.mjs';

const designQuestion = designCheck(1).question;
const html = await readFile(new URL('../dist/figma/ui.html', import.meta.url), 'utf8');
const code = await readFile(new URL('../dist/figma/code.js', import.meta.url), 'utf8');
const browser = await chromium.launch({ headless: true });
const directory = resolve(process.env.FIGMA_BROWSER_ARTIFACT_DIR || '/tmp/minds-figma-browser-test');
await mkdir(directory, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 380, height: 520 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(6000);
  const errors = [];
  const config = {};
  const { calls, reply } = reviewFixture(config);
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === 'https://www.figma.com') {
      return route.fulfill({ contentType: 'text/html', body: url.pathname === '/panel' ? html
        : '<!doctype html><style>body{margin:0}iframe{width:380px;height:520px;border:0;display:block}</style><iframe title="Minds plugin" sandbox="allow-scripts"></iframe>' });
    }
    if (!url.href.startsWith('https://getminds.ai/integrations/creative/')) {
      errors.push('Unexpected request to ' + url.origin);
      return route.abort();
    }
    const body = request.headers()['content-type']?.includes('application/json') ? request.postDataJSON() : undefined;
    if (url.pathname.endsWith('/check') && body) await new Promise(resolve => setTimeout(resolve, 250));
    await route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(reply(url, body)) });
  });
  await page.goto('https://www.figma.com/host');
  // Execute the actual Figma main bundle. Only the editor API and the network are simulated.
  await page.evaluate(code => {
    const iframe = document.querySelector('iframe');
    const events = {}, store = new Map(), fileData = new Map();
    window.fileData = fileData;
    const api = {
      currentPage: { selection: [] },
      root: { name: 'Summer campaign', getPluginData: key => fileData.get(key) ?? '', setPluginData: (key, value) => { fileData.set(key, value); } },
      showUI: () => { iframe.src = '/panel'; },
      openExternal: () => {},
      base64Encode: bytes => btoa(String.fromCharCode(...bytes)),
      clientStorage: { getAsync: async k => store.get(k), setAsync: async (k, v) => store.set(k, v), deleteAsync: async k => store.delete(k) },
      on: (name, fn) => { events[name] = fn; },
      ui: { postMessage: pluginMessage => iframe.contentWindow.postMessage({ pluginMessage }, '*') },
    };
    window.addEventListener('message', event => api.ui.onmessage(event.data.pluginMessage));
    // Figma's plugin sandbox has no crypto.
    new Function('figma', '__html__', 'crypto', code)(api, '', undefined);
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 360;
    const c = canvas.getContext('2d');
    c.fillStyle = '#e2efe9'; c.fillRect(0, 0, 640, 360);
    c.fillStyle = '#ffae58'; c.beginPath(); c.arc(496, 126, 67, 0, 2 * Math.PI); c.fill();
    c.fillStyle = '#77b4a0'; c.beginPath(); c.moveTo(290,360); c.lineTo(446,161); c.lineTo(640,291); c.lineTo(640,360); c.fill();
    c.fillStyle = '#174a42'; c.beginPath(); c.moveTo(355,360); c.lineTo(640,155); c.lineTo(640,360); c.fill();
    c.font = 'bold 16px sans-serif'; c.fillText('M A R E', 44, 58);
    c.font = 'bold 58px serif'; c.fillText('Madeira', 44, 160);
    c.font = '22px sans-serif'; c.fillText('7 nights from €840', 46, 200);
    c.beginPath(); c.roundRect(44, 259, 156, 50, 25); c.fill();
    c.fillStyle = '#fff'; c.font = 'bold 17px sans-serif'; c.fillText('Explore trips', 68, 290);
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
    window.select = (...types) => {
      api.currentPage.selection = types.map((type, i) => ({ id: '4:' + (i + 8), type, name: 'Madeira', width: 640, height: 360,
        exportAsync: async () => bytes }));
      events.selectionchange();
    };
  }, code);
  const panel = page.frameLocator('iframe');
  const evaluate = panel.getByRole('button', { name: 'Evaluate design' });
  await panel.getByRole('button', { name: 'Connect Minds' }).click();
  await evaluate.waitFor();
  assert.ok(await evaluate.isDisabled());
  for (const types of [['RECTANGLE'], ['FRAME', 'RECTANGLE'], Array(5).fill('FRAME')]) {
    await page.evaluate(types => window.select(...types), types);
    assert.ok(await evaluate.isDisabled());
  }
  await page.evaluate(() => window.select('FRAME'));
  await panel.getByText('Madeira', { exact: true }).waitFor();
  assert.equal(await panel.locator('figcaption').innerText(), 'Madeira');
  assert.equal(await panel.getByText(designQuestion).count(), 0);
  await panel.getByRole('combobox').click();
  await panel.getByRole('option', { name: /Frequent travelers/ }).click();
  assert.ok(!calls.some(call => call.endpoint === 'study' || call.endpoint === 'upload'));
  const ready = page.frames().find(frame => frame.url().endsWith('/panel'));
  await ready.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: resolve(directory, 'evaluate-design.png'), animations: 'disabled' });
  assert.equal(await ready.evaluate(() => document.documentElement.scrollWidth), 380);
  await evaluate.click();
  await panel.getByText(summary).waitFor();
  assert.equal(await panel.getByText(keyFinding).count(), 0);
  assert.equal(await panel.getByText('Average rating', { exact: true }).count(), 0);
  await panel.getByText('4.2', { exact: true }).waitFor();
  const audienceName = await panel.getByText(second.name, { exact: true }).boundingBox();
  const audienceSize = await panel.getByText('30 Minds', { exact: true }).boundingBox();
  assert.ok(audienceSize.y > audienceName.y);
  assert.equal(await panel.getByText(/^\d+ ratings?$/i).count(), 0);
  const chart = panel.locator('[data-chart-renderer="liquid"]');
  assert.equal(await chart.count(), 1);
  assert.equal(await chart.getAttribute('data-orientation'), 'horizontal');
  const track = await chart.boundingBox();
  const fill = await chart.locator('[data-liquid-fill]').boundingBox();
  assert.equal(track.height, 44);
  assert.equal(fill.height, track.height);
  assert.equal(await chart.locator('[data-liquid-fill]').evaluate(el => getComputedStyle(el).borderRadius), '0px');
  assert.equal(fill.x, track.x);
  assert.ok(Math.abs(fill.width / track.width - 4.2 / 5) < 0.001);
  assert.ok((await panel.getByText(summary).boundingBox()).y >= track.y + track.height);
  assert.equal(await ready.evaluate(() => document.documentElement.scrollWidth), 380);
  // Comments may need scrolling. The score and the summary must not.
  const summaryBox = await panel.getByText(summary).boundingBox();
  assert.ok(summaryBox.y + summaryBox.height <= 520);
  assert.equal(await panel.getByText(designQuestion).count(), 0);
  assert.equal(await panel.getByRole('combobox').count(), 0);
  assert.equal(await panel.getByText(second.name, { exact: true }).count(), 1);
  assert.equal(await panel.locator('figcaption').innerText(), 'Madeira');
  await page.screenshot({ path: resolve(directory, 'result.png'), animations: 'disabled' });
  assert.deepEqual(calls.find(call => call.endpoint === 'study').body.audienceIds, [second.id]);
  assert.equal(calls.find(call => call.endpoint === 'study').body.name, 'Summer campaign');
  const asked = () => calls.filter(call => call.endpoint === 'check' && call.body).map(call => call.body);
  assert.equal(asked().length, 1);
  assert.ok(!calls.some(call => call.endpoint === 'figma-feedback'));
  await panel.getByRole('button', { name: 'Back to selection' }).click();
  await evaluate.waitFor();
  assert.equal(await panel.getByText(summary).count(), 0);
  assert.equal(await chart.count(), 0);
  assert.match(await panel.getByRole('combobox').innerText(), /Frequent travelers/);
  // A comparison of two frames becomes the next question of the same Study.
  await page.evaluate(() => window.select('FRAME', 'FRAME'));
  await panel.getByRole('button', { name: 'Compare designs' }).waitFor();
  await page.screenshot({ path: resolve(directory, 'compare-ready.png'), animations: 'disabled' });
  const early = sampleResponse(second.id, 2);
  early.audiences[0].answers = []; early.summary = early.keyFinding = '';
  config.answers = [{ status: 'running', output: early }];
  await panel.getByRole('button', { name: 'Compare designs' }).click();
  // The preferences come first, and the panel can already be left.
  await panel.getByText('Collecting comments…').waitFor();
  await panel.getByText('67%', { exact: true }).waitFor();
  assert.ok(await panel.getByRole('button', { name: 'Back to selection' }).isEnabled());
  await page.screenshot({ path: resolve(directory, 'collecting-comments.png'), animations: 'disabled' });
  await panel.getByText(summary).waitFor();
  assert.equal(await panel.getByText('Collecting comments…').count(), 0);
  await panel.getByText('67%', { exact: true }).waitFor();
  await panel.getByText('Projected preferences').waitFor();
  assert.equal(asked().length, 2);
  assert.equal(asked()[1].designs.length, 2);
  assert.equal(asked()[1].studyId, asked()[0].studyId);
  assert.equal(calls.filter(call => call.endpoint === 'study').length, 1);
  assert.equal(await page.evaluate(() => window.fileData.size), 1);
  assert.equal(await ready.evaluate(() => document.documentElement.scrollWidth), 380);
  await page.setViewportSize({ width: 380, height: 1100 });
  await page.locator('iframe').evaluate(el => { el.style.height = '1100px'; });
  await page.screenshot({ path: resolve(directory, 'compare-result.png'), animations: 'disabled' });
  assert.deepEqual(errors, []);
  console.log('Figma one-click review passed in Chromium with the compiled host and panel, simulated selection and API.');
} finally { await browser.close(); }
