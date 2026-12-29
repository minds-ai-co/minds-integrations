import test from 'node:test';
import assert from 'node:assert/strict';
import { createFigmaStudy } from '../src/figma-study.js';
import { designQuestion, designQuestions } from '@minds/creative-review';
import { reviewFixture, first, second, studyId, draftPlanId, summary } from './figma-fixture.mjs';

const frame = { nodeId: '4:8', label: 'Review frame', preview: 'local-preview' };
const saved = { studyId, draftPlanId, audienceId: first.id, nodeId: frame.nodeId, revision: 1 };
async function setup(t, config = {}) {
  const { calls, reply } = reviewFixture(config);
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : undefined;
    const value = reply(url, body);
    if (url.endsWith('/confirm') && config.afterConfirm) await config.afterConfirm();
    if (url.endsWith('/preview') && config.beforePreview) await config.beforePreview();
    return Response.json(value);
  };
  t.after(() => { globalThis.fetch = original; });
  const stored = [];
  const host = async (type, text) => {
    if (type === 'get-state') return config.saved;
    if (type === 'save-state') { stored.push(JSON.parse(text)); return true; }
    if (type === 'selection') return config.selection ? config.selection() : frame;
    if (type === 'audience') return config.preferred;
    if (type === 'open' || type === 'forget') return true;
    assert.equal(type, 'export');
    assert.equal(text, frame.nodeId);
    return { ...frame, nodeType: 'FRAME', bytes: [137, 80, 78, 71], ...config.export };
  };
  const flow = createFigmaStudy({ gatewayUrl: 'https://getminds.ai/integrations/creative', host });
  await flow.readSelection();
  await flow.connect();
  const requests = endpoint => calls.filter(call => call.endpoint === endpoint);
  return { flow, requests, stored, calls };
}

test('one click runs the fixed review privately with the chosen audience, even on a double click', async t => {
  const { flow, requests, stored, calls } = await setup(t);
  assert.deepEqual(calls.map(call => call.endpoint), ['sessions', 'session', 'audiences']);
  flow.chooseAudience(second.id);
  await Promise.all([flow.evaluate(), flow.evaluate()]);
  assert.equal(flow.state.error, '');
  assert.deepEqual(requests('study')[0].body, { name: frame.label, audienceIds: [second.id] });
  assert.equal(requests('upload').length, 1);
  assert.deepEqual(requests('preview')[0].body.questions, [{ text: designQuestion, response: {
    type: 'scale', scaleRange: [1, 5], scalePoints: [1, 2, 3, 4, 5].map(value => ({ value, label: String(value) })),
  } }]);
  assert.deepEqual(requests('confirm').map(call => call.body), [{ studyId, draftPlanId, revision: 1,
    confirmation: { accepted: true, advancedMethodOptIn: false }, audienceIds: [second.id] }]);
  assert.deepEqual(stored, [{ ...saved, audienceId: second.id }]);
  assert.deepEqual(flow.state.review.rating, { counts: [1, 1, 3, 11, 14], total: 30, average: 4.2, forecast: false });
  assert.equal(flow.state.review.findings[0].summary, summary);
  assert.equal(requests('figma-feedback').length, 0);
});

test('remembers only an available audience and ignores empty audiences', async t => {
  const config = { preferred: second.id, audiences: [{ ...first, mindCount: 0 }, second], total: 4 };
  const { flow, requests } = await setup(t, config);
  flow.chooseAudience(first.id);
  assert.equal(flow.state.audienceId, second.id);
  assert.equal(requests('audiences').length, 1);
  await flow.moreAudiences();
  assert.equal(requests('audiences').length, 2);
  await flow.disconnect();
  assert.equal(flow.state.audienceId, '');
  assert.equal(flow.state.connected, false);
});

test('a later selection wins over a slow earlier preview', async t => {
  const config = {};
  const { flow, requests } = await setup(t, config);
  const pending = Promise.withResolvers();
  config.selection = () => pending.promise;
  const earlier = flow.readSelection();
  config.selection = () => null;
  await flow.readSelection();
  pending.resolve(frame);
  await earlier;
  assert.equal(flow.state.frame, null);
  await flow.evaluate();
  assert.equal(requests('study').length, 0);
});

for (const changed of [{ nodeType: 'RECTANGLE' }, { nodeId: '7:3' }, { label: 'Changed' }]) {
  test('a different export cannot upload or start a study: ' + JSON.stringify(changed), async t => {
    const { flow, requests } = await setup(t, { export: changed });
    await flow.evaluate();
    assert.equal(requests('upload').length + requests('study').length, 0);
    assert.ok(flow.state.error);
  });
}

for (const draft of [{ planningMode: 'planner' }, { audiences: [second] }, { startReadiness: { ready: false } },
  { attachments: [{ reading: 'unreadable' }] }, { plan: { intent: { source: { kind: 'image', url: '/api/uploads/chat/owner/test.png' } }, modules: [{ method: { id: 'guided-research' }, questions: [{ text: 'Unexpected' }] }] } },
  { plan: { intent: { source: { kind: 'image', url: '/api/uploads/chat/owner/test.png' } }, modules: [{ method: { id: 'guided-research', optIn: { required: true } }, questions: designQuestions() }] } }]) {
  test('no automatic consent for a changed or unready draft: ' + JSON.stringify(draft).slice(0, 115), async t => {
    const { flow, requests } = await setup(t, { draft });
    await flow.evaluate();
    assert.ok(flow.state.error);
    assert.equal(requests('confirm').length, 0);
  });
}

test('the saved image must be the one uploaded even if the question and audience match', async t => {
  const { flow, requests } = await setup(t, { draft: {
    plan: { intent: { source: { kind: 'image', url: '/api/uploads/chat/owner/other.png' } },
      modules: [{ method: { id: 'guided-research' }, questions: designQuestions() }] },
  } });
  await flow.evaluate();
  assert.equal(requests('confirm').length, 0);
});

test('a retry reuses the upload only while the frame bytes and audience are identical', async t => {
  const config = { beforePreview: () => { throw new Error('Offline'); } };
  const { flow, requests } = await setup(t, config);
  await flow.evaluate();
  await flow.evaluate();
  assert.equal(requests('study').length, 1);
  assert.equal(requests('upload').length, 1);
  config.export = { bytes: [1, 2] };
  await flow.evaluate();
  assert.equal(requests('upload').length, 2);
  flow.chooseAudience(second.id);
  config.beforePreview = null;
  await flow.evaluate();
  assert.equal(requests('study').length, 3);
  assert.equal(flow.state.review.findings[0].summary, summary);
});

test('a lost confirmation response is recovered without a second run, even after switching frames', async t => {
  const config = { afterConfirm: () => { throw new Error('Network interrupted'); } };
  const { flow, requests } = await setup(t, config);
  await flow.evaluate();
  assert.ok(flow.state.resume);
  config.selection = () => ({ ...frame, nodeId: '4:9' });
  await flow.readSelection();
  await flow.check();
  assert.equal(flow.state.review.frame.nodeId, '4:8');
  assert.equal(flow.state.review.findings[0].summary, summary);
  assert.equal(requests('confirm').length, 1);
  await flow.reset();
  assert.equal(flow.state.frame.nodeId, '4:9');
  assert.equal(flow.state.review, null);
});

test('reopening reads only the confirmed draft for this frame, without uploading or confirming', async t => {
  const { flow, requests } = await setup(t, { saved, confirmed: true });
  assert.equal(flow.state.review.findings[0].summary, summary);
  assert.equal(flow.state.review.rating.average, 3.7);
  assert.equal(requests('upload').length + requests('confirm').length, 0);
});

test('a sparse rating uses the run count even when the audience size has changed, without needing a summary', async t => {
  const { flow } = await setup(t, { saved, confirmed: true, run: { artifacts: [{ kind: 'responses', outputData: {
    type: 'scale', classification: { scaleRange: [1, 5] },
    audiences: [{ audienceId: first.id, forecast: true, distribution: { 3: 1, 5: 3 } }],
  } }] } });
  assert.deepEqual(flow.state.review.rating, { counts: [0, 0, 1, 0, 3], total: 4, average: 4.5, forecast: true });
  assert.equal(flow.state.review.findings, null);
});

for (const change of [
  { type: 'qualitative' }, { classification: { scaleRange: [0, 10] } },
  { audiences: [{ audienceId: second.id, distribution: { 5: 1 } }] },
  ...[{}, { 3: 0 }, { 1: -1, 4: 5 }, { 5: 1.5 }, { 2: 3, 6: 2 }].map(distribution => ({ audiences: [{ audienceId: first.id, distribution }] })),
]) {
  test('no score from unsupported rating data: ' + JSON.stringify(change), async t => {
    const outputData = { type: 'scale', classification: { scaleRange: [1, 5] }, summary,
      audiences: [{ audienceId: first.id, distribution: { 5: 2 } }], ...change };
    const { flow } = await setup(t, { saved, confirmed: true, run: { artifacts: [{ kind: 'responses', outputData }] } });
    assert.equal(flow.state.review.rating, null);
    assert.equal(flow.state.review.findings[0].summary, summary);
  });
}

test('an incomplete response artifact cannot yield a score even on a completed run', async t => {
  const { flow } = await setup(t, { run: { artifacts: [{ kind: 'responses', outputData: {
    type: 'scale', classification: { scaleRange: [1, 5] }, summary, responseCoverage: { status: 'partial' },
    audiences: [{ audienceId: first.id, distribution: { 5: 2 } }],
  } }] } });
  await flow.evaluate();
  assert.equal(flow.state.review, null);
});

test('a different saved rating scale cannot be confirmed', async t => {
  const questions = designQuestions();
  questions[0].response.scalePoints[4].label = 'Very poor';
  const { flow, requests } = await setup(t, { draft: { plan: {
    intent: { source: { kind: 'image', url: '/api/uploads/chat/owner/test.png' } },
    modules: [{ method: { id: 'guided-research' }, questions }],
  } } });
  await flow.evaluate();
  assert.equal(requests('confirm').length, 0);
});

for (const options of [{ confirmed: false }, { draft: { revision: 2 } }, { saved: { ...saved, nodeId: '4:3' } }, { run: { draftPlanId: 'other' } }]) {
  test('reopening does not show stale results: ' + JSON.stringify(options), async t => {
    const { flow, requests } = await setup(t, { saved, confirmed: true, ...options });
    assert.equal(flow.state.review, null);
    assert.equal(requests('confirm').length, 0);
  });
}
for (const status of ['partial', 'cancelled', 'failed', 'plan_limited']) {
  test(status + ' cannot be presented as complete findings', async t => {
    const { flow, requests } = await setup(t, { status });
    await flow.evaluate();
    assert.ok(flow.state.error);
    assert.equal(flow.state.review, null);
    assert.equal(requests('figma-feedback').length, 0);
  });
}
