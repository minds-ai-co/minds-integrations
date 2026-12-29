import test from 'node:test';
import assert from 'node:assert/strict';
import { previewBody, studyPath, CreativeReviewClient, reviewUrl, formatRunFindings } from '../src/index.js';

test('cancelling a pending preparation stops polling without changing its retry identity', async () => {
  const controller = new AbortController(); const calls = [];
  const client = new CreativeReviewClient('https://getminds.ai/integrations/creative', async (_url, options) => {
    calls.push(options);
    setTimeout(() => controller.abort(), 10);
    return new Response(JSON.stringify({ pending: true }), { headers: { 'Content-Type': 'application/json' } });
  });
  await assert.rejects(client.preview('study-a', { request: 'Review clarity', source: { kind: 'prompt', label: 'Copy', content: 'Test offer' } }, 'same-retry-key', { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[0].headers['Idempotency-Key'], 'same-retry-key');
});
test('exports only the selected source and never a run instruction', () => {
  const body = previewBody({ request: 'Evaluate clarity', source: { kind: 'document', label: 'Selected design', url: 'https://assets.example/design.pdf' }, run: true });
  assert.deepEqual(Object.keys(body), ['request', 'studyLocale', 'source']);
  assert.equal(body.source.url, 'https://assets.example/design.pdf');
  assert.equal(studyPath('a/b', '/summary'), '/api/v1/studies/a%2Fb/summary');
});

test('review links preserve the exact draft identity and findings require complete matching evidence', () => {
  assert.equal(reviewUrl('study/a', 'draft&b'), 'https://getminds.ai/?studyId=study%2Fa&draftPlanId=draft%26b');
  const artifacts = [{ kind: 'responses', outputData: { title: 'Clarity', keyFinding: 'Clear headline', summary: 'The message was understood.' } }];
  assert.equal(formatRunFindings({ status: 'completed', artifacts }), 'Clarity\n\nClear headline\n\nThe message was understood.');
  for (const status of ['queued', 'running', 'partial', 'failed', 'cancelled', 'plan_limited']) assert.equal(formatRunFindings({ status, artifacts }), null);
  assert.equal(formatRunFindings({ status: 'completed', artifacts: [{ kind: 'responses', outputData: { title: 'No summary yet' } }] }), null);
  assert.equal(formatRunFindings({ status: 'completed', artifacts: [{ ...artifacts[0], responseCoverage: { missing: 2 } }] }), null);
});
test('requires readable sources and supports signed owner-scoped uploads', () => {
  for (const url of ['http://assets.example/a.png', 'https://user:pass@assets.example/a.png', '//assets.example/a.png', '/private/file.png']) {
    assert.throws(() => previewBody({ request: 'Review', source: { kind: 'image', label: 'Frame', url } }));
  }
  assert.equal(previewBody({ request: 'Review', source: { kind: 'image', label: 'Frame', url: '/api/uploads/chat/owner/frame.png?sig=signature' } }).source.kind, 'image');
  assert.throws(() => previewBody({ request: 'Review', studyLocale: 'xx', source: { kind: 'prompt', label: 'Copy', content: 'Words' } }));
});
test('the browser uses an ephemeral gateway session with credentials omitted', async () => {
  const calls = [];
  const client = new CreativeReviewClient('https://getminds.ai/integrations/creative', async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(url.endsWith('/sessions') ? { session: 'ephemeral', connectUrl: 'https://getminds.ai/connect' } : { connected: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  await client.connect(); await client.status(); await client.disconnect();
  assert.equal(calls[1].options.headers.Authorization, 'Bearer ephemeral');
  assert.equal(calls[1].options.credentials, 'omit');
  assert.equal(client.session, null);
});

test('default fetch preserves the browser receiver required by Adobe Express', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = function () {
    assert.equal(this, globalThis);
    return Promise.resolve(new Response(JSON.stringify({ connected: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  };
  const client = new CreativeReviewClient('https://getminds.ai/integrations/creative');
  assert.deepEqual(await client.status(), { connected: false });
});

test('HTML timeout pages produce a safe retry instruction without exposing provider content', async () => {
  const client = new CreativeReviewClient('https://getminds.ai/integrations/creative', async () => new Response('<html>private upstream diagnostic</html>', { status: 504, headers: { 'Content-Type': 'text/html' } }));
  await assert.rejects(client.status(), error => /Retry the same draft request/.test(error.message) && !error.message.includes('private'));
});


test('pending preparation polls the same idempotent POST without changing source or identity', async () => {
  const calls = [];
  const client = new CreativeReviewClient('https://getminds.ai/integrations/creative', async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(calls.length === 1 ? { pending: true } : { data: { draftPlanId: 'saved-draft' } }), { status: calls.length === 1 ? 202 : 200, headers: { 'Content-Type': 'application/json' } });
  });
  const result = await client.preview('study-1', { request: 'Review clarity', source: { kind: 'prompt', label: 'Copy', content: 'Coffee' } }, 'event-1');
  assert.equal(result.data.draftPlanId, 'saved-draft');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
});

 test('expired sessions can reconnect, while failed revocation stays visible', async () => {
  for (const status of [401, 503]) {
    const client = new CreativeReviewClient('https://getminds.ai/integrations/creative', async (url, options) => new Response(JSON.stringify(options.method === 'DELETE' ? { message: 'Session unavailable' } : { session: 'fresh', connectUrl: 'https://getminds.ai/connect' }), { status: options.method === 'DELETE' ? status : 200, headers: { 'Content-Type': 'application/json' } }));
    client.session = 'expired';
    if (status === 401) { await client.disconnect(); assert.equal(client.session, null); await client.connect(); assert.equal(client.session, 'fresh'); }
    else { await assert.rejects(client.disconnect(), { message: 'Session unavailable' }); assert.equal(client.session, null); }
  }
});
