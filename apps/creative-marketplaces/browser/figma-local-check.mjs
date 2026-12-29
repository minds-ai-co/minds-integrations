import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { previewHandler, towerStagingServices } from '../../creative-bridge/src/figma-staging.js';

const dir = new URL('../dist/Minds/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', dir)));
const html = await readFile(new URL(manifest.ui, dir), 'utf8');
const code = await readFile(new URL(manifest.main, dir), 'utf8');
// Check the packaged address independently of the bridge configuration.
// Chromium accepts numeric loopback addresses that Figma rejects at import.
const localOrigin = 'http://localhost:38473';
assert.deepEqual(manifest.networkAccess, { allowedDomains: ['none'], devAllowedDomains: [localOrigin] });
const starter = await readFile(new URL('Minds-start.command', dir), 'utf8');
assert.ok(starter.includes('-L "' + new URL(localOrigin).host + ':$directory/bridge.sock"'));
const live = process.argv.includes('--mosaic');
const real = live && towerStagingServices();
const art = process.env.FIGMA_BROWSER_ARTIFACT_DIR || '/tmp/minds-figma-browser-test';
await mkdir(art, { recursive: true });
const minds = [
  ['Mina Park', 'Product designer', 'A parent planning a short trip with two young children.', '029'],
  ['Luca Bianchi', 'Travel photographer', 'A freelance photographer looking for a remote destination.', '002'],
  ['Elena Rossi', 'Marketing manager', 'A marketing manager who books cheap weekend trips with friends.', '027'],
].map(([name, discipline, systemPrompt, profileImageUrl]) => ({ id: randomUUID(), name, discipline, systemPrompt, profileImageUrl,
  readyToChat: true, cohortProfile: { assignments: [{ distribution: 'Profession', segment: discipline }] } }));
const audience = { id: randomUUID(), name: 'Frequent travelers', currentMemberRole: 'owner', mindCount: minds.length, minds, updatedAt: '2026-12-10' };
const me = randomUUID();
const audienceUrl = 'https://staging.getminds.ai/?section=audiences';
const presets = ['Gen Z Consumers', 'Online Shoppers', 'Business Professionals', 'Product Designers'];
const rosters = [['Mira Chen', 'Noah Silva', 'Nia Patel'], ['Luca Bianchi', 'Asha Rao', 'Jo Lee'],
  ['Elena Rossi', 'Marcus Reed', 'Ken Mori'], ['Mina Park', 'Felix Hart', 'Sam Cruz']];
let library = [audience];
let handoff = 'login';
let openedLibrary = 0;
let resumePrediction;
let prediction;
let rejectReview = false;
let runs = 0;
let lastMedia;
let logins = 0;
let accountRequests = 0;
const requests = [];
const server = createServer(previewHandler({
  async webapp(address, options) {
    accountRequests++;
    const { origin, pathname } = new URL(address);
    assert.equal(origin, 'https://staging.getminds.ai');
    if (pathname === '/oauth/register') {
      assert.equal(JSON.parse(options.body).scope, 'openid sparks:read');
      return Response.json({ client_id: 'test' });
    }
    if (pathname === '/oauth/token') return Response.json({ access_token: 'test-credential' });
    if (pathname === '/oauth/revoke') return Response.json({});
    assert.equal(options.method, undefined);
    assert.equal(options.headers.Authorization, 'Bearer test-credential');
    if (pathname === '/api/v1/auth/me') return Response.json({ id: me });
    if (pathname === '/api/v1/audiences') return Response.json({ data: library, pagination: { total: library.length } });
    if (pathname === '/api/v1/audiences/' + audience.id) return Response.json({ data: audience });
    const person = minds.find(mind => pathname === '/api/v1/minds/' + mind.id);
    assert.ok(person);
    return Response.json({ data: person });
  },
  async portrait(id) {
    const data = await readFile(new URL('./fixtures/' + id + '.webp', import.meta.url));
    return 'data:image/webp;base64,' + data.toString('base64');
  },
  async forecast(input) {
    if (rejectReview) throw Object.assign(new Error('Mosaic is busy. Please wait a moment.'), { status: 429 });
    runs++;
    await prediction;
    if (!logins) {
      assert.equal(input.syntheticRosterN, 3);
      assert.equal(input.initialRespondents.length, 3);
      assert.ok(!JSON.stringify(input).includes(audience.id));
      if (live) return real.forecast(input);
    }
    lastMedia = input.media;
    const options = input.questions[0].responseContract.options;
    const single = !options;
    const observations = single
      ? ['The price is easy to spot, but I’m not sure if flights are included.', 'I love the mountain shapes. They make Madeira feel quiet.', 'I’d like to see the travel dates next to the price.']
      : ['The orange button on B is the first thing I see.', 'The open sky on A gives the mountains more room.', 'I can read the white headline on B at a glance.'];
    return { schemaVersion: input.schemaVersion, task: input.task,
      answers: [{ id: 'q1', probabilities: single ? [0, 0, 0.1, 0.6, 0.3] : options.length === 2 ? [.38, .62] : options.map(() => 1 / options.length) }],
      initialReplies: input.initialRespondents.map(({ id }, index) => ({ id, questionId: 'q1', compatible: true, answer: observations[index],
        outcome: single ? { kind: 'scale', value: [4, 5, 3][index] } : { kind: 'choice', value: ['B','A','B'][index] } })) };
  },
}));
server.on('request', req => {
  if (req.method !== 'OPTIONS') requests.push({ path: req.url.split('?')[0], auth: !!req.headers.authorization });
});
await new Promise(resolve => server.listen(Number(new URL(localOrigin).port), '127.0.0.1', resolve));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 380, height: 520 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(7500);
  await page.context().grantPermissions(['local-network-access'], { origin: 'https://www.figma.com' });
  const errors = [];
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  page.on('console', e => {
    if (e.type() === 'error' && !rejectReview && !['deny', 'offline'].includes(handoff)) console.error(e.text().slice(0, 260));
  });
  await page.exposeFunction('authorize', async address => {
    if (address === audienceUrl) { openedLibrary++; return; }
    logins++;
    assert.equal(new URL(address).origin, localOrigin);
    const start = await fetch(address, { redirect: 'manual' });
    const auth = new URL(start.headers.get('location'));
    assert.equal(auth.origin, 'https://staging.getminds.ai');
    assert.equal(auth.searchParams.get('redirect_uri'), localOrigin + '/callback');
    assert.equal(auth.searchParams.get('scope'), 'openid sparks:read');
    if (handoff === 'cancel') return;
    const outcome = handoff === 'deny' ? 'error=access_denied' : 'code=example';
    const callback = await fetch(localOrigin + '/callback?' + outcome + '&state=' + auth.searchParams.get('state'), {
      redirect: 'manual',
      headers: { Cookie: start.headers.get('set-cookie').split(';')[0] },
    });
    if (handoff === 'new' || handoff === 'create') {
      assert.equal(callback.status, 303);
      assert.equal(callback.headers.get('location'), audienceUrl);
      assert.equal(callback.headers.get('referrer-policy'), 'no-referrer');
      openedLibrary++;
    } else {
      assert.equal(callback.status, 200);
      assert.equal(await callback.text(), handoff === 'deny' ? 'Connection canceled. Return to Figma.' : 'Minds connected. Return to Figma.');
    }
  });
  await page.route('https://www.figma.com/**', route => route.fulfill({ contentType: 'text/html',
    body: route.request().url().endsWith('/panel') ? html : '<!doctype html><style>body{margin:0}iframe{width:380px;height:520px;border:0;display:block}</style><iframe sandbox="allow-scripts"></iframe>' }));
  await page.goto('https://www.figma.com/host');
  await page.evaluate(code => {
    const iframe = document.querySelector('iframe');
    const events = {}, store = new Map();
    const api = {
      currentPage: { selection: [] },
      showUI: () => { iframe.src = '/panel'; },
      openExternal: address => window.authorize(address),
      base64Encode: bytes => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')),
      clientStorage: { getAsync: async k => store.get(k), setAsync: async (k, v) => store.set(k, v), deleteAsync: async k => store.delete(k) },
      on: (name, fn) => { events[name] = fn; },
      ui: { postMessage: pluginMessage => iframe.contentWindow.postMessage({ pluginMessage }, '*') },
    };
    window.addEventListener('message', event => { if (event.data.pluginMessage) api.ui.onmessage(event.data.pluginMessage); });
    new Function('figma', '__html__', code)(api, '');
    window.reopen = api.showUI;
    window.saved = () => [...store.values()];
    // A 1440 by 5000 page with one small line of text near the bottom.
    window.selectLongPage = () => {
      api.currentPage.selection = [{ id: '9:1', type: 'FRAME', name: 'Long landing page', width: 1440, height: 5000,
        exportAsync: async ({ constraint }) => {
          const canvas = document.createElement('canvas');
          canvas.width = 1440 * constraint.value; canvas.height = 5000 * constraint.value;
          const c = canvas.getContext('2d');
          c.scale(constraint.value, constraint.value);
          c.fillStyle = '#e2efe9'; c.fillRect(0, 0, 1440, 5000);
          c.fillStyle = '#174a42'; c.font = 'bold 90px serif'; c.fillText('Madeira', 90, 220);
          c.font = '16px sans-serif'; c.fillText('Free cancellation up to 24 hours before departure', 90, 4900);
          return Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
        } }];
      events.selectionchange();
    };
    window.select = count => {
      api.currentPage.selection = Array.from({ length: count }, (_, i) => {
        const canvas = document.createElement('canvas');
        canvas.width = 640; canvas.height = 360;
        const c = canvas.getContext('2d');
        c.fillStyle = ['#e2efe9', '#132951', '#782b35', '#32534e'][i]; c.fillRect(0, 0, 640, 360);
        c.fillStyle = '#ffae58'; c.beginPath(); c.arc(496, 126, 67, 0, 2 * Math.PI); c.fill();
        c.fillStyle = '#77b4a0'; c.beginPath(); c.moveTo(290,360); c.lineTo(446,161); c.lineTo(640,291); c.lineTo(640,360); c.fill();
        c.fillStyle = '#174a42'; c.beginPath(); c.moveTo(355,360); c.lineTo(640,155); c.lineTo(640,360); c.fill();
        c.fillStyle = i ? '#fff' : '#174a42';
        c.font = 'bold 16px sans-serif'; c.fillText('M A R E', 44, 58);
        c.font = i ? 'bold 54px sans-serif' : 'bold 58px serif'; c.fillText('Madeira', 44, 160);
        c.font = '22px sans-serif'; c.fillText('7 nights from €840', 46, 200);
        c.fillStyle = i ? '#ffae58' : '#174a42'; c.beginPath(); c.roundRect(44, 259, 156, 50, 25); c.fill();
        c.fillStyle = i ? '#132951' : '#fff'; c.font = 'bold 17px sans-serif'; c.fillText('Explore trips', 68, 290);
        const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
        return { id: '1:' + i, type: 'FRAME', name: 'Madeira ' + (i + 1), width: 640, height: 360, exportAsync: async () => bytes };
      });
      events.selectionchange();
    };
  }, code);
  const panel = page.frameLocator('iframe');
  const signIn = panel.getByRole('button', { name: 'Sign in', exact: true });
  const upgrade = panel.getByRole('button', { name: 'Test with your own audience' });
  const evaluate = panel.getByRole('button', { name: 'Evaluate design' });
  const presetTrigger = panel.getByRole('button', { name: /^Audience: / });
  const create = panel.getByRole('button', { name: 'Create your own audience' });
  async function capture(name) {
    const section = panel.locator('section').first();
    await section.evaluate(async el => {
      await document.fonts.ready;
      await Promise.all([...el.querySelectorAll('img')].map(img => img.decode()));
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(330);
    const height = await section.evaluate(el => Math.max(520, el.scrollHeight));
    await page.evaluate(h => { document.querySelector('iframe').style.height = h + 'px'; }, height);
    assert.ok(await section.evaluate(el => el.scrollWidth <= 380), 'Horizontal overflow on ' + name);
    await page.screenshot({ path: art + '/' + name + '.png', fullPage: true });
    await page.evaluate(() => { document.querySelector('iframe').style.height = '520px'; });
  }
  await evaluate.waitFor();
  await presetTrigger.waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Connect Minds' }).count(), 0);
  assert.equal(await panel.locator('textarea').count(), 0);
  assert.equal(await upgrade.count(), 0);
  assert.ok(await evaluate.isDisabled());
  await capture('guest-empty');
  await page.evaluate(() => window.select(5));
  assert.ok(await evaluate.isDisabled());
  const bars = panel.locator('[data-chart-renderer="liquid"]');
  const counts = live ? [1, 1, 2, 2] : [1, 4, 3, 2];
  const portraits = new Set();
  for (const [index, count] of counts.entries()) {
    if (index) {
      await presetTrigger.click();
      await create.waitFor();
      await panel.getByRole('button', { name: new RegExp(presets[index]) }).last().click();
      await create.waitFor({ state: 'hidden' });
      assert.equal(await bars.count(), 0);
      assert.equal(await panel.locator('figcaption').count(), counts[index - 1]);
    }
    if (counts[index - 1] !== count) await page.evaluate(count => window.select(count), count);
    await panel.locator('figcaption').nth(count - 1).waitFor();
    assert.equal(runs, index);
    if (index === 0) {
      await presetTrigger.click();
      await create.waitFor();
      const popup = panel.getByRole('dialog', { name: 'Audience' });
      await popup.waitFor();
      assert.equal(await popup.getByRole('button').count(), 5);
      assert.equal(await create.getAttribute('data-button-variant'), 'primary');
      assert.ok(await create.evaluate(el => el.getBoundingClientRect().bottom <= window.innerHeight));
      assert.ok(await popup.evaluate(el => el.getBoundingClientRect().top >= document.querySelector('header').getBoundingClientRect().bottom));
      assert.equal(await popup.getByRole('separator').count(), 0);
      assert.equal(await popup.locator('hr').count(), 0);
      assert.equal(await popup.getByRole('button', { pressed: true }).count(), 1);
      await capture('presets');
      await presetTrigger.click();
      await create.waitFor({ state: 'hidden' });
      assert.deepEqual(requests, []);
    }
    assert.equal(await presetTrigger.getAttribute('aria-label'), 'Audience: ' + presets[index]);
    await capture('preset-' + index);
    if (!live && count <= 2) prediction = new Promise(resolve => { resumePrediction = resolve; });
    const started = Date.now();
    await panel.getByRole('button', { name: count === 1 ? 'Evaluate design' : 'Compare designs' }).click();
    if (prediction) {
      const progress = panel.getByRole('status').locator('.shui-text-shimmer:not(.shui-text-shimmer--revealing)');
      await progress.waitFor();
      assert.equal(await progress.textContent(), count === 1 ? 'Evaluating design…' : 'Comparing designs…');
      const centered = await progress.evaluate(el => {
        const audience = el.closest('[role="status"]').previousElementSibling.getBoundingClientRect();
        const text = el.getBoundingClientRect();
        return Math.abs(text.left + text.width / 2 - innerWidth / 2) <= 2
          && Math.abs(text.top + text.height / 2 - (audience.bottom + innerHeight) / 2) <= 4;
      });
      assert.ok(centered, 'Progress should be centered below the audience');
      await capture('loading-' + count);
      resumePrediction();
      prediction = undefined;
    }
    await bars.first().or(panel.getByRole('alert')).first().waitFor({ timeout: live ? 124000 : 6000 });
    if (await panel.getByRole('alert').count()) throw new Error(await panel.getByRole('alert').innerText());
    console.log(count + ' frame(s), ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
    assert.equal(await bars.count(), count);
    assert.equal(await panel.locator('article').count(), 3);
    assert.equal(await panel.locator('article img').count(), 3);
    assert.equal(runs, index + 1);
    assert.equal(logins, 0);
    assert.equal(accountRequests, 0);
    assert.equal(requests.length, index + 1);
    assert.ok(requests.every(row => row.path === '/sample-review' && !row.auth));
    assert.deepEqual(await page.evaluate(() => window.saved()), []);
    assert.equal(await presetTrigger.getAttribute('aria-label'), 'Audience: ' + presets[index]);
    for (const name of rosters[index]) await panel.locator('article').getByText(name, { exact: true }).waitFor();
    for (const src of await panel.locator('article img').evaluateAll(imgs => imgs.map(img => img.src))) portraits.add(src);
    assert.equal(portraits.size, 3 * (index + 1));
    await upgrade.waitFor();
    assert.equal(await panel.getByText(/Want feedback from your target audience|Create an account or sign in to choose/).count(), 0);
    await page.waitForTimeout(500);
    const sizes = await bars.evaluateAll(els => els.map(el => [el.offsetWidth, el.offsetHeight]));
    assert.ok(sizes.every(([w,h]) => w === 340 && h === 44), JSON.stringify(sizes));
    await capture('result-' + index);
  }
  // The account upgrade must never rerun the previous selection by itself.
  const compare = panel.getByRole('button', { name: 'Compare designs' });
  await upgrade.click();
  await panel.getByRole('button', { name: 'Cancel' }).waitFor();
  await capture('connecting');
  await panel.getByText(audience.name, { exact: true }).first().waitFor();
  assert.equal(logins, 1);
  assert.equal(runs, counts.length);
  // The sample result stays readable, clearly labeled, until the person evaluates again.
  await panel.getByText('Sample result', { exact: true }).waitFor();
  await panel.getByText(presets.at(-1), { exact: true }).waitFor();
  assert.equal(await bars.count(), counts.at(-1));
  await capture('account-start');
  await compare.click();
  await bars.first().waitFor();
  assert.equal(await upgrade.count(), 0);
  await capture('account-result');
  assert.deepEqual(requests.at(-1), { path: '/review', auth: true });
  assert.equal(runs, counts.length + 1);
  assert.equal((await page.evaluate(() => window.saved())).length, 1);
  assert.doesNotMatch(JSON.stringify(await page.evaluate(() => window.saved())), /test-credential|data:image\/png|systemPrompt|access_token/);
  await page.evaluate(() => window.reopen());
  await signIn.waitFor();
  assert.equal(await bars.count(), 0);
  await signIn.click();
  await bars.first().waitFor();
  assert.equal(runs, counts.length + 1);
  await panel.getByRole('button', { name: 'Disconnect' }).click();
  await signIn.waitFor();
  await presetTrigger.waitFor();
  assert.deepEqual(await page.evaluate(() => window.saved()), []);
  if (!live) {
    await page.evaluate(() => window.select(1));
    await evaluate.waitFor();
    rejectReview = true;
    await evaluate.click();
    await panel.getByRole('alert').waitFor();
    await capture('guest-error');
    rejectReview = false;
    await evaluate.click();
    await upgrade.waitFor();
    handoff = 'cancel';
    await upgrade.click();
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await upgrade.waitFor();
    assert.equal(await bars.count(), 1);
    handoff = 'deny';
    await upgrade.click();
    await panel.getByRole('alert').waitFor();
    await capture('denied');
    assert.equal(await bars.count(), 1);
    handoff = 'new';
    library = [];
    await presetTrigger.click();
    await create.click();
    await panel.getByText('Create your first audience').waitFor();
    await panel.getByText('Sample result', { exact: true }).waitFor();
    assert.equal(await bars.count(), 1);
    assert.equal(openedLibrary, 1);
    await capture('new-account');
    await panel.getByRole('button', { name: 'Open Audiences in Minds' }).click();
    await panel.getByRole('button', { name: 'Check again' }).click({ trial: true });
    assert.equal(openedLibrary, 2);
    library = [{ ...audience, minds: [], mindCount: 0 }];
    await panel.getByRole('button', { name: 'Check again' }).click();
    await panel.getByText('Add Minds to your audience').waitFor();
    await capture('empty-roster');
    library = [{ ...audience, minds: minds.map(mind => ({ ...mind, readyToChat: false })) }];
    await panel.getByRole('button', { name: 'Check again' }).click();
    await panel.getByText('Preparing your audience').waitFor();
    await capture('preparing');
    library = [audience, { ...audience, id: randomUUID(), name: 'First-time visitors' }];
    await panel.locator('section').first().evaluate(() => window.dispatchEvent(new Event('focus')));
    await evaluate.waitFor();
    assert.equal(runs, counts.length + 2);
    assert.equal(await panel.locator('figcaption').innerText(), 'Madeira 1');
    await capture('ready');
    await panel.getByRole('combobox').click();
    await panel.getByRole('option').last().waitFor();
    await capture('picker');
    await page.keyboard.press('Escape');
    await evaluate.click();
    await bars.first().waitFor();
    await capture('personal-rating');
    assert.equal(runs, counts.length + 3);
    assert.equal(await panel.getByText('Sample result', { exact: true }).count(), 0);
    await panel.getByRole('button', { name: 'Back to selection' }).click();
    await page.evaluate(() => window.selectLongPage());
    await panel.getByText('Long landing page').waitFor();
    await evaluate.click();
    await bars.first().waitFor();
    assert.equal(runs, counts.length + 4);
    assert.deepEqual(lastMedia.map(item => item.id), ['A1', 'A2', 'A3', 'A4']);
    for (const [i, part] of lastMedia.entries()) await writeFile(art + '/long-page-' + (i + 1) + '.jpg', Buffer.from(part.data, 'base64'));
    await capture('long-page');
    await panel.getByRole('button', { name: 'Back to selection' }).click();
    await evaluate.waitFor();
    assert.equal(await bars.count(), 0);
    await page.evaluate(() => window.select(0));
    await panel.getByText('Select one to four frames in Figma.').waitFor();
    await capture('account-empty');
    await panel.getByRole('button', { name: 'Disconnect' }).click();
    await signIn.waitFor();
    handoff = 'create';
    await presetTrigger.click();
    await create.click();
    await panel.getByRole('button', { name: 'Disconnect' }).waitFor();
    assert.equal(openedLibrary, 3);
    library = [{ ...audience, id: randomUUID(), name: 'New designers' }, ...library];
    await panel.locator('section').first().evaluate(() => window.dispatchEvent(new Event('focus')));
    await panel.getByText('New designers', { exact: true }).first().waitFor();
    assert.equal(runs, counts.length + 4);
    await panel.getByRole('button', { name: 'Disconnect' }).click();
    await signIn.waitFor();
    await page.evaluate(() => window.select(1));
    await panel.locator('figcaption').first().waitFor();
    handoff = 'offline';
    await page.route(localOrigin + '/sample-review', route => route.abort());
    await evaluate.click();
    await panel.getByRole('alert').filter({ hasText: 'Minds-start' }).waitFor();
    await capture('offline');
  }
  assert.deepEqual(errors, []);
  console.log('Figma package passed with simulated editor and staging login. Guest evaluations: ' + (live ? 'Mosaic staging' : 'fixtures'));
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
