import test from 'node:test';
import assert from 'node:assert/strict';
import { DESIGN_HEIGHT, DESIGN_PARTS, DESIGN_SIDE, designParts } from '@minds/creative-review';
import { createLocalReview } from '../src/figma-review.js';

function setup() {
  const audience = { id: 'a', name: 'Test', updatedAt: 'v1', mindCount: 2 };
  const app = { account: 'one', audience, calls: [], pixel: 'one' };
  app.open = async () => {
    const flow = createLocalReview({ host: async (type, text) => {
      if (type === 'authorize') return true;
      if (type === 'session') return { connected: true, account: { key: app.account } };
      if (type === 'selection') return [{ nodeId: '1:2', label: 'Private frame', preview: 'data:image/png;base64,' + app.pixel }];
      if (type === 'restore') return app.cache;
      if (type === 'remember') { app.cache = JSON.parse(text); return true; }
      if (type === 'audiences') return { audiences: [audience], next: null };
      if (type === 'review') {
        app.calls.push(JSON.parse(text));
        return { audience, rating: { average: 4, forecast: true }, replies: [] };
      }
      throw new Error('Unexpected action ' + type);
    } });
    await flow.readSelection();
    await flow.connect();
    return flow;
  };
  return app;
}
test('consent applies only to the visible pixels and no frame names or exports enter local storage', async () => {
  const app = setup();
  const flow = await app.open();
  app.pixel = 'changed';
  await flow.evaluate();
  assert.equal(app.calls.length, 0);
  assert.equal(flow.state.review, null);
  await flow.evaluate();
  assert.deepEqual(app.calls, [{ audienceId: 'a', images: [['changed']] }]);
  assert.doesNotMatch(JSON.stringify(app.cache), /changed|Private frame|data:image/);
});
test('local restore is scoped to the current account, audience revision, pixels and lifetime', async () => {
  const app = setup();
  await (await app.open()).evaluate();
  assert.equal((await app.open()).state.review.rating.average, 4);
  app.account = 'two';
  assert.equal((await app.open()).state.review, null);
  app.account = 'one';
  app.pixel = 'two';
  assert.equal((await app.open()).state.review, null);
  app.pixel = 'one';
  app.audience.updatedAt = 'v2';
  assert.equal((await app.open()).state.review, null);
  app.audience.updatedAt = 'v1';
  app.cache.expires = Date.now() - 1;
  assert.equal((await app.open()).state.review, null);
  assert.equal(app.calls.length, 1);
});

test('a guest can decline sign-in and keep using the sample without touching stored account results', async () => {
  const calls = [];
  const guest = createLocalReview({
    wait: async () => guest.cancelConnect(),
    host: async (type, text) => {
      calls.push(type);
      if (type === 'selection') return [{ nodeId: '1:2', label: 'Private', preview: 'data:image/png;base64,abc' }];
      if (type === 'sample-review') {
        assert.deepEqual(JSON.parse(text), { presetId: 'gen-z', images: [['abc']] });
        return { audience: { id: 'gen-z', name: 'Gen Z Consumers', mindCount: 3 }, rating: { average: 3.5 }, replies: [] };
      }
      if (type === 'authorize' || type === 'disconnect') return true;
      if (type === 'session') return { connected: false };
      throw new Error('Unexpected guest action ' + type);
    },
  });
  await guest.readSelection();
  assert.deepEqual(calls, ['selection']);
  await guest.evaluate();
  assert.deepEqual(calls, ['selection', 'selection', 'sample-review']);
  await guest.connect();
  assert.equal(guest.state.connected, false);
  assert.equal(guest.connecting, false);
  assert.equal(guest.state.busy, false);
  assert.equal(guest.state.error, '');
  assert.equal(guest.state.review.rating.average, 3.5);
  assert.deepEqual(calls.slice(3), ['authorize', 'session', 'disconnect']);
  guest.reset();
  await guest.evaluate();
  assert.equal(calls.at(-1), 'sample-review');
});

test('a private audience review is never silently retried as a guest after an expired session', async () => {
  const calls = [];
  const flow = createLocalReview({ host: async type => {
    calls.push(type);
    if (type === 'selection') return [{ nodeId: '3:1', preview: 'data:image/png;base64,abc' }];
    if (type === 'authorize') return true;
    if (type === 'session') return { connected: true, account: { key: 'one' } };
    if (type === 'audiences') return { audiences: [{ id: 'personal', name: 'Personal', mindCount: 10 }], next: null };
    if (type === 'restore') return null;
    if (type === 'review') return { status: 401, message: 'Session expired.' };
    throw new Error('Unexpected action ' + type);
  } });
  await flow.readSelection();
  await flow.connect();
  assert.equal(flow.state.audienceId, 'personal');
  await flow.evaluate();
  assert.equal(flow.state.connected, false);
  assert.equal(flow.state.audienceId, 'gen-z');
  assert.equal(flow.state.review, null);
  assert.equal(flow.state.error, 'Session expired.');
  assert.equal(calls.includes('sample-review'), false);
});

test('a new account can finish its first Audience without reconnecting or sharing the selection', async () => {
  const calls = [];
  const first = { id: 'travelers', name: 'Frequent travelers', mindCount: 3, ready: false };
  const flow = createLocalReview({ host: async type => {
    calls.push(type);
    if (type === 'selection') return [{ nodeId: '4:1', preview: 'data:image/png;base64,abc' }];
    if (type === 'authorize' || type === 'open-audiences') return true;
    if (type === 'session') return { connected: true, account: { key: 'one' }, firstPage: { audiences: [], next: null } };
    if (type === 'restore') return null;
    if (type === 'audiences') return { audiences: [{ ...first }], next: null };
    throw new Error('Unexpected action ' + type);
  } });
  await flow.readSelection();
  await flow.connect();
  assert.equal(flow.state.connected, true);
  assert.equal(flow.state.audienceId, '');
  await flow.openAudiences();
  await flow.refreshAudiences();
  flow.chooseAudience(first.id);
  await flow.evaluate();
  assert.equal(flow.state.audienceId, '');
  first.ready = true;
  await flow.refreshAudiences();
  assert.equal(flow.state.audienceId, first.id);
  assert.equal(flow.state.frames[0].nodeId, '4:1');
  assert.deepEqual(calls, ['selection', 'authorize', 'session', 'restore', 'open-audiences', 'audiences', 'audiences']);
});

test('a delayed refresh from an old session cannot fill the Audience picker after reconnect', async () => {
  let release;
  const flow = createLocalReview({ host: async type => {
    if (type === 'session') return { connected: true, account: { key: 'same' }, firstPage: { audiences: [], next: null } };
    if (type === 'audiences') return new Promise(resolve => { release = resolve; });
    if (type === 'restore') return null;
    return true;
  } });
  await flow.connect();
  const old = flow.refreshAudiences();
  await flow.disconnect();
  await flow.connect();
  release({ audiences: [{ id: 'old', name: 'Old team', mindCount: 5 }], next: null });
  await old;
  assert.equal(flow.state.connected, true);
  assert.equal(flow.state.audienceId, '');
  assert.deepEqual(flow.state.audiences, []);
});

test('a sample result stays after sign-in and is replaced only by an explicit evaluation', async () => {
  const calls = [];
  let busy = true;
  const own = { id: 'own', name: 'My audience', mindCount: 12, updatedAt: 'v1' };
  const flow = createLocalReview({ host: async (type, text) => {
    calls.push(type);
    if (type === 'selection') return [{ nodeId: '5:1', preview: 'data:image/png;base64,abc' }];
    if (type === 'sample-review') return { audience: { id: 'gen-z', name: 'Gen Z Consumers', mindCount: 3 }, rating: { average: 3 }, replies: [] };
    if (type === 'authorize' || type === 'remember') return true;
    if (type === 'session') return { connected: true, account: { key: 'one' }, firstPage: { audiences: [own], next: null } };
    if (type === 'restore') return null;
    if (type === 'review') return busy ? { status: 429, message: 'Busy.' } : { audience: own, rating: { average: 4 }, replies: [] };
    throw new Error('Unexpected action ' + type);
  } });
  await flow.readSelection();
  await flow.evaluate();
  await flow.connect();
  assert.equal(flow.state.connected, true);
  assert.equal(flow.state.review.rating.average, 3);
  assert.equal(flow.state.audienceId, 'own');
  assert.equal(calls.includes('review'), false);
  assert.equal(calls.includes('remember'), false);
  await flow.evaluate();
  assert.equal(flow.state.error, 'Busy.');
  assert.equal(flow.state.review.audience.id, 'gen-z');
  busy = false;
  await flow.evaluate();
  assert.equal(flow.state.review.rating.average, 4);
  assert.equal(flow.state.review.sample, undefined);
  await flow.evaluate();
  assert.equal(calls.filter(type => type === 'review').length, 2);
});

test('long pages are cut into overlapping parts that cover every pixel at full width', () => {
  assert.deepEqual(designParts(1024), [{ top: 0, height: 1024 }]);
  for (const height of [1569, 2400, 5000, DESIGN_HEIGHT]) {
    const parts = designParts(height);
    assert.ok(parts.length > 1 && parts.length <= DESIGN_PARTS);
    assert.ok(parts.every(part => part.height > 0 && part.height <= DESIGN_SIDE));
    assert.equal(parts.at(-1).top + parts.at(-1).height, height);
    for (let i = 1; i < parts.length; i++) assert.equal(parts[i - 1].top + parts[i - 1].height - parts[i].top, 64);
  }
});
