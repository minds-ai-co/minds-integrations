import test from 'node:test';
import assert from 'node:assert/strict';
import { checkResult, createFigmaStudy, percentages } from '../src/figma-study.js';
import { reviewFixture, sampleResponse, first, second, studyId, requestId, summary } from './figma-fixture.mjs';

const png = data => 'data:image/png;base64,' + btoa(data);
const frame = { nodeId: '4:8', label: 'Checkout', preview: png('one') };
const other = { nodeId: '4:9', label: 'Checkout 2', preview: 'data:image/jpeg;base64,' + btoa('two') };
const otherStudy = '55555555-5555-4555-8555-555555555555';

async function setup(t, config = {}) {
  const { calls, reply } = reviewFixture(config);
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : undefined;
    const endpoint = new URL(url).pathname.split('/').pop();
    const refused = config.refuse?.(endpoint, body);
    if (refused) { calls.push({ endpoint, body, refused }); return Response.json({ message: 'Refused' }, { status: refused }); }
    const value = reply(url, body);
    if (endpoint === 'check' && body && config.afterAsk) await config.afterAsk();
    return Response.json(value);
  };
  t.after(() => { globalThis.fetch = original; });
  const file = { name: 'Checkout flow', studyId: null, check: null, ...config.file };
  const stored = [];
  const host = async (type, text) => {
    if (type === 'selection') return config.selection ? config.selection() : [frame];
    if (type === 'file') return { ...file };
    if (type === 'save-study') { file.studyId = JSON.parse(text).studyId; return true; }
    if (type === 'save-check') { stored.push(JSON.parse(text)); return true; }
    if (type === 'audience') return config.preferred;
    if (type === 'open' || type === 'forget') return true;
    throw new Error('Unexpected host call ' + type);
  };
  const flow = createFigmaStudy({ gatewayUrl: 'https://getminds.ai/integrations/creative', host, wait: async () => config.onWait?.(flow) });
  await flow.readSelection();
  await flow.connect();
  const requests = (endpoint, sent = true) => calls.filter(call => call.endpoint === endpoint && !!call.body === sent);
  return { flow, requests, stored, calls, file };
}

test('one click asks one question in a Study named after the file, even on a double click', async t => {
  const { flow, requests, stored, calls } = await setup(t);
  assert.deepEqual(calls.map(call => call.endpoint), ['sessions', 'session', 'audiences']);
  flow.chooseAudience(second.id);
  await Promise.all([flow.evaluate(), flow.evaluate()]);
  assert.equal(flow.state.error, '');
  assert.deepEqual(requests('study')[0].body, { name: 'Checkout flow', audienceIds: [second.id] });
  assert.equal(requests('check').length, 1);
  const asked = requests('check')[0].body;
  assert.deepEqual(asked, { studyId, audienceId: second.id, requestId: asked.requestId, designs: [{ url: '/api/uploads/chat/owner/test.png', type: 'image/png' }] });
  assert.deepEqual(stored, [{ studyId, requestId: asked.requestId, audienceId: second.id, nodes: '4:8' }]);
  assert.deepEqual(flow.state.review.rating, { counts: [1, 1, 3, 11, 14], total: 30, average: 4.2, forecast: true });
  assert.equal(flow.state.review.findings[0].summary, summary);
  assert.equal(flow.state.review.replies[0].value, '4 / 5');
});

test('later checks in the file become questions in the same Study', async t => {
  const config = {};
  const { flow, requests } = await setup(t, config);
  await flow.evaluate();
  await flow.reset();
  config.selection = () => [frame, other];
  await flow.readSelection();
  flow.chooseAudience(second.id);
  await flow.evaluate();
  assert.equal(flow.state.error, '');
  assert.equal(requests('study').length, 1);
  assert.deepEqual(requests('study-audience').map(call => call.body), [{ studyId, audienceId: second.id }]);
  const [one, two] = requests('check').map(call => call.body);
  assert.equal(two.studyId, one.studyId);
  assert.notEqual(two.requestId, one.requestId);
  assert.deepEqual(two.designs.map(design => design.type), ['image/png', 'image/jpeg']);
  assert.deepEqual(flow.state.review.preferences, [33, 67]);
  assert.equal(flow.state.review.replies[0].value, 'B');
});

for (const status of [403, 404]) test('a Study the person can no longer open is replaced: ' + status, async t => {
  const { flow, requests, file } = await setup(t, { file: { studyId: otherStudy }, refuse: endpoint => endpoint === 'study-audience' && status });
  await flow.evaluate();
  assert.equal(requests('study').length, 1);
  assert.equal(file.studyId, studyId);
  assert.ok(flow.state.review.rating);
});

test('a temporary failure never starts a second Study for the file', async t => {
  const { flow, requests, file } = await setup(t, { file: { studyId: otherStudy }, refuse: endpoint => endpoint === 'study-audience' && 503 });
  await flow.evaluate();
  assert.ok(flow.state.error);
  assert.equal(requests('study').length + requests('check').length, 0);
  assert.equal(file.studyId, otherStudy);
});

test('a retry repeats the same request only for identical artwork and Audience', async t => {
  let refuse = true;
  const config = { refuse: endpoint => refuse && endpoint === 'check' && 429 };
  const { flow, requests } = await setup(t, config);
  await flow.evaluate();
  assert.equal(flow.state.review, null);
  await flow.evaluate();
  assert.equal(requests('upload', false).length, 1);
  assert.equal(requests('check')[0].body.requestId, requests('check')[1].body.requestId);
  config.selection = () => [{ ...frame, preview: png('changed') }];
  refuse = false;
  await flow.evaluate();
  assert.equal(requests('upload', false).length, 2);
  assert.notEqual(requests('check')[2].body.requestId, requests('check')[1].body.requestId);
  assert.ok(flow.state.review.rating);
});

test('a lost response is recovered without asking again, even after switching frames', async t => {
  const config = { afterAsk: () => { throw new Error('Network interrupted'); } };
  const { flow, requests } = await setup(t, config);
  await flow.evaluate();
  assert.ok(flow.state.resume);
  config.selection = () => [other];
  await flow.readSelection();
  await flow.check();
  assert.equal(flow.state.review.frames[0].nodeId, frame.nodeId);
  assert.ok(flow.state.review.rating);
  assert.equal(requests('check').length, 1);
  await flow.reset();
  assert.equal(flow.state.frames[0].nodeId, other.nodeId);
  assert.equal(flow.state.review, null);
});

const early = () => {
  const output = sampleResponse(first.id);
  output.audiences[0].answers = []; output.summary = output.keyFinding = '';
  return output;
};
const settled = () => new Promise(resolve => setTimeout(resolve, 5));
// Holds the plugin at each wait until the test lets it go on.
function gate() {
  let release = () => {};
  return { onWait: () => new Promise(resolve => { release = resolve; }), next: async () => { release(); await settled(); } };
}

test('the score is shown and the panel is free while comments still arrive', async t => {
  const { onWait, next } = gate();
  const { flow } = await setup(t, { onWait, answers: [{ status: 'running', output: early() }, { status: 'running', output: early() }] });
  await flow.evaluate();
  assert.equal(flow.state.review.rating.average, 3.7);
  assert.deepEqual([flow.state.busy, flow.state.review.pending, flow.state.resume], [false, true, false]);
  await next();
  assert.ok(flow.state.review.pending);
  await next();
  assert.equal(flow.state.review.pending, false);
  assert.equal(flow.state.review.findings[0].summary, summary);
  assert.equal(flow.state.review.replies.length, 1);
});

test('going back ends the wait for comments and a new check is not affected by the old one', async t => {
  const { onWait, next } = gate();
  const { flow, requests } = await setup(t, { onWait, answers: [{ status: 'running', output: early() }] });
  await flow.evaluate();
  await flow.reset();
  assert.equal(flow.state.review, null);
  const reads = requests('check', false).length;
  await next();
  assert.equal(requests('check', false).length, reads);
  await flow.evaluate();
  assert.equal(requests('check').length, 2);
  assert.equal(flow.state.review.findings[0].summary, summary);
});

test('comments that fail for good leave the score without another check', async t => {
  const { onWait, next } = gate();
  const { flow } = await setup(t, { onWait, answers: [{ status: 'running', output: early() }, { status: 'failed', output: null }] });
  await flow.evaluate();
  await next();
  assert.equal(flow.state.review.rating.average, 3.7);
  assert.match(flow.state.error, /comments could not be completed/);
  assert.deepEqual([flow.state.resume, flow.state.review.pending], [false, false]);
});

test('a lost connection while comments arrive keeps the score and can be continued', async t => {
  const { onWait, next } = gate();
  let offline = false;
  const { flow, requests } = await setup(t, { onWait, answers: [{ status: 'running', output: early() }], refuse: () => offline && 503 });
  await flow.evaluate();
  offline = true;
  await next();
  assert.equal(flow.state.review.rating.average, 3.7);
  assert.ok(flow.state.resume);
  await flow.check();
  assert.equal(flow.state.review.rating.average, 3.7);
  offline = false;
  await flow.check();
  assert.equal(flow.state.review.findings[0].summary, summary);
  assert.equal(requests('check').length, 1);
});

test('reopening shows the last check of this selection without asking anything', async t => {
  const asked = { requestId, audienceId: first.id, designs: [1] };
  const { flow, requests } = await setup(t, { asked, file: { studyId, check: { studyId, requestId, audienceId: first.id } } });
  assert.equal(flow.state.review.rating.average, 3.7);
  assert.ok(flow.state.review.previous);
  assert.equal(requests('upload', false).length + requests('check').length + requests('study').length, 0);
});

test('a check that never started or cannot be opened leaves the panel ready', async t => {
  const file = { studyId, check: { studyId, requestId, audienceId: first.id } };
  for (const config of [{ file }, { file, refuse: endpoint => endpoint === 'check' && 404 }]) {
    const { flow } = await setup(t, config);
    assert.equal(flow.state.review, null);
    assert.equal(flow.state.error, '');
    assert.ok(flow.state.connected);
  }
});

for (const status of ['failed', 'cancelled']) test(status + ' is never shown as a result', async t => {
  const { flow } = await setup(t, { answer: { status, output: null, planLimit: status === 'failed' } });
  await flow.evaluate();
  assert.equal(flow.state.review, null);
  assert.match(flow.state.error, status === 'failed' ? /allowance/ : /did not finish/);
});

test('a selection that changed on click is shown again before anything is sent', async t => {
  const config = {};
  const { flow, requests } = await setup(t, config);
  config.selection = () => [other];
  await flow.evaluate();
  assert.match(flow.state.error, /selection changed/);
  assert.equal(requests('upload', false).length + requests('study').length, 0);
});

test('a later selection wins over a slow earlier preview', async t => {
  const config = {};
  const { flow, requests } = await setup(t, config);
  const pending = Promise.withResolvers();
  config.selection = () => pending.promise;
  const earlier = flow.readSelection();
  config.selection = () => [];
  await flow.readSelection();
  pending.resolve([frame]);
  await earlier;
  assert.equal(flow.state.frames.length, 0);
  await flow.evaluate();
  assert.equal(requests('study').length, 0);
});

test('remembers only an available audience and ignores empty audiences', async t => {
  const { flow, requests } = await setup(t, { preferred: second.id, audiences: [{ ...first, mindCount: 0 }, second], total: 4 });
  flow.chooseAudience(first.id);
  assert.equal(flow.state.audienceId, second.id);
  await flow.moreAudiences();
  assert.equal(requests('audiences', false).length, 2);
  await flow.disconnect();
  assert.equal(flow.state.audienceId, '');
  assert.equal(flow.state.connected, false);
});

test('shares are whole numbers that add up to 100', () => {
  assert.deepEqual(percentages([1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(percentages([0, 7]), [0, 100]);
  assert.deepEqual(percentages([1, 2, 2, 1]), [17, 33, 33, 17]);
});

const answer = (count, change = {}, audience = {}) => {
  const output = sampleResponse(first.id, count);
  return { ...output, ...change, audiences: [{ ...output.audiences[0], ...audience }] };
};
for (const [name, output] of Object.entries({
  'another Audience': answer(1, {}, { audienceId: second.id }),
  'another scale': answer(1, { classification: { scaleRange: [1, 10] } }),
  'a value outside the scale': answer(1, {}, { distribution: { 6: 2 } }),
  'no counts': answer(1, {}, { distribution: {} }),
  'fractional counts': answer(2, {}, { distribution: { 'Design A': 0.5 } }),
  'other options': answer(2, { classification: { options: ['Blue', 'Green'] } }),
  'an unknown choice': answer(2, {}, { distribution: { 'Design C': 3 } }),
  'open answers': answer(1, { type: 'qualitative' }),
  'nothing yet': null,
})) test('no score is shown for ' + name, () => assert.equal(checkResult(output, first.id), null));
