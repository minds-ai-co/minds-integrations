import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createFigmaReview, predictionInput, reviewResult } from '../src/figma-review.js';
import { stagingServices } from '../src/figma-staging.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lmcAAAAASUVORK5CYII=';
const minds = [1, 2, 3, 4].map(i => ({ id: randomUUID(), name: 'Person ' + i, systemPrompt: 'Profile ' + i, readyToChat: true,
  cohortProfile: { assignments: [{ distribution: 'Group', segment: i === 1 ? 'One' : 'Other' }] } }));
const audience = { id: randomUUID(), name: 'Designers', currentMemberRole: 'owner', mindCount: minds.length, minds };
const prediction = (body, p) => ({ schemaVersion: body.schemaVersion, task: body.task, answers: [{ id: 'q1', probabilities: p }] });

test('the first reviewable Audience can follow public results and unfinished rosters', async () => {
  const review = createFigmaReview({ predict: assert.fail, portrait: assert.fail });
  const pages = [
    { ...audience, currentMemberRole: 'public_viewer' },
    { ...audience, id: randomUUID(), minds: minds.map(m => ({ ...m, readyToChat: false })) },
    audience,
    { ...audience, id: randomUUID() },
  ];
  const list = await review({ path: '/audiences', req: { method: 'GET' }, url: new URL('http://localhost/audiences'),
    upstream: async path => {
      const offset = Number(new URL(path, 'http://localhost').searchParams.get('offset'));
      return { data: [pages[offset]], pagination: { total: pages.length } };
    } });
  assert.equal(list.next, 3);
  assert.deepEqual(list.audiences.map(a => [a.id, a.ready]), [[pages[1].id, false], [audience.id, true]]);
  assert.doesNotMatch(JSON.stringify(list), /systemPrompt|cohortProfile|readyToChat/);
});

test('forecasts use the roster and preserve option order when rounding, independent of comments', () => {
  const people = minds.slice(0, 3);
  const body = predictionInput([[png], [png], [png]], audience, people);
  assert.equal(body.syntheticRosterN, 4);
  assert.deepEqual(body.audience.cohortProfile.distributions[0].values.map(v => v.count), [1, 3]);
  assert.deepEqual(body.questions[0].mediaIds, ['A', 'B', 'C']);
  assert.equal(body.initialRespondents.length, 3);
  const row = { id: 'm2', questionId: 'q1', answer: 'I like this.', compatible: true, outcome: { kind: 'choice', value: 'C' } };
  const result = { ...prediction(body, [0.333, 0.334, 0.333]), initialReplies: [row, { ...row, id: 'm0', compatible: false },
    { ...row, id: 'm1', outcome: { kind: 'choice', value: 'D' } }, { ...row, id: 'other' }] };
  const review = reviewResult(result, body, people);
  assert.deepEqual(review.preferences, [33, 34, 33]);
  assert.deepEqual(review.replies.map(r => [r.mindId, r.value]), [[people[2].id, 'C']]);
  assert.throws(() => reviewResult(prediction(body, [.1, .2, .5]), body, people));
  assert.throws(() => reviewResult(prediction(body, [0, 1]), body, people));
});

test('one frame uses a five-point expectation and never invents missing comments', () => {
  const body = predictionInput([[png]], audience, []);
  assert.ok(!body.initialRespondents);
  const review = reviewResult(prediction(body, [0, 0, 0, 0.8, 0.2]), body, []);
  assert.equal(review.rating.average, 4.2);
  assert.deepEqual(review.replies, []);
});

test('local gateway refuses write routes, arbitrary question overrides and unshared Audiences', async () => {
  const review = createFigmaReview({ predict: assert.fail, portrait: assert.fail });
  const call = (path, input) => review({ path, req: { method: 'POST' }, bytes: () => Buffer.from(JSON.stringify(input)),
    upstream: async () => ({ data: { ...audience, currentMemberRole: 'public_viewer' } }) });
  const input = { audienceId: audience.id, images: [[png]] };
  for (const path of ['/study', '/confirm', '/preview', '/upload', '/figma-feedback']) await assert.rejects(call(path, input), { status: 404 });
  for (const override of [{ text: 'override' }, { images: [] }, { images: Array(5).fill([png]) }, { images: [['https://example.com']] }, { images: [png] }, { images: [[]] }, { images: [Array(7).fill(png)] }]) {
    await assert.rejects(call('/review', { ...input, ...override }), { status: 400 });
  }
  await assert.rejects(call('/review', input), { status: 403 });
});

test('only approved staging destinations receive their own credentials and mismatched deployments fail closed', async () => {
  const config = { CF_ACCESS_CLIENT_ID: 'test', CF_ACCESS_CLIENT_SECRET: 'example',
    MOSAIC_ROUTER_CF_ACCESS: '{"api_key":"example-key"}', MOSAIC_STAGING_DEPLOYMENT: 'do-fra1-staging-aaaaaaaaaaaa',
    SUPABASE_URL: 'https://storage.example' };
  const calls = [];
  const services = stagingServices(config, async (url, options) => {
    calls.push({ url: String(url), options });
    assert.equal(options.redirect, 'error');
    return Response.json({});
  });
  await assert.rejects(services.webapp('https://getminds.ai/api/v1/audiences', {}));
  await assert.rejects(services.webapp('https://staging.getminds.ai/api/v1/studies', { method: 'POST' }));
  assert.equal(await services.portrait('https://elsewhere.example/storage/v1/object/sign/uploads/generated-images/p.png?token=example'), undefined);
  assert.equal(calls.length, 0);
  await services.webapp('https://staging.getminds.ai/api/v1/audiences', { headers: { Authorization: 'Bearer test' } });
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test');
  await assert.rejects(services.forecast({}), /pairing/);
  assert.equal(calls[1].url, 'https://mosaic-staging.getminds.ai/v1/predict');
  assert.deepEqual(Object.keys(calls[1].options.headers), ['Authorization', 'Content-Type']);
});

test('guest reviews accept only frames and a known preset without account or portrait lookups', async () => {
  const calls = [];
  const review = createFigmaReview({ portrait: assert.fail, predict: async body => {
    calls.push(body);
    return { ...prediction(body, [0.7, 0.3]), initialReplies: body.initialRespondents.map(({ id }, index) => ({
      id, questionId: 'q1', compatible: true, outcome: { kind: 'choice', value: index === 0 ? 'B' : 'A' }, answer: 'I can read the headline.'
    })) };
  } });
  const guest = input => review({ path: '/sample-review', req: { method: 'POST' }, upstream: assert.fail,
    bytes: () => Buffer.from(JSON.stringify(input)) });
  const images = [[png], [png]];
  for (const extra of [{ audienceId: audience.id }, { audienceId: 'sample' }, { questions: [] }, { respondents: [] },
    { presetId: undefined }, { presetId: 'constructor' }, { presetId: audience.id }, { presetId: ['gen-z'] },
    { images: [] }, { images: [['https://example.com/image']] }, { images: Array(5).fill([png]) }]) {
    await assert.rejects(guest({ images, presetId: 'gen-z', ...extra }), { status: 400 });
  }
  assert.equal(calls.length, 0);
  const answer = await guest({ images, presetId: 'gen-z' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].syntheticRosterN, answer.audience.mindCount);
  assert.equal(answer.audience.name, 'Gen Z Consumers');
  assert.equal(new Set(answer.replies.map(r => r.mindId)).size, 3);
  assert.deepEqual(answer.preferences, [67, 33]);
  assert.equal(answer.forecast, false);
  assert.doesNotMatch(JSON.stringify(answer), /systemPrompt|cohortProfile|marketplaceDescription/);
  const people = new Set(answer.replies.map(r => r.mindId));
  for (const presetId of ['shoppers', 'professionals', 'designers']) {
    const result = await guest({ images, presetId });
    assert.equal(result.audience.id, presetId);
    assert.equal(result.replies.length, result.audience.mindCount);
    for (const person of result.replies) people.add(person.mindId);
  }
  assert.equal(people.size, 12);
  assert.equal(new Set(calls.flatMap(body => body.initialRespondents.map(person => person.systemPrompt))).size, 12);
  assert.equal(new Set(calls.map(body => body.audience.brief)).size, 4);
  await guest({ images, presetId: 'gen-z' });
  assert.deepEqual(calls.at(-1), calls[0]);
});

test('complete guest ratings use the visible votes, while incomplete samples stay explicitly projected', () => {
  const sample = minds.slice(0, 3);
  const body = predictionInput([[png]], { ...audience, minds: sample }, sample);
  const result = { ...prediction(body, [0, 0, 0.7, 0.3, 0]), initialReplies: [4, '3', 4].map((value, i) => ({
    id: 'm' + i, questionId: 'q1', compatible: true, outcome: { kind: 'scale', value }, answer: 'I noticed the typography.'
  })) };
  const complete = reviewResult(result, body, sample, { sample: true });
  assert.equal(complete.rating.forecast, false);
  assert.equal(complete.rating.average.toFixed(1), '3.7');
  result.initialReplies[1].compatible = false;
  const partial = reviewResult(result, body, sample, { sample: true });
  assert.equal(partial.rating.forecast, true);
  assert.equal(partial.rating.average.toFixed(1), '3.3');
  assert.equal(partial.replies.length, 2);
});

test('sample reviews share the local admission window and cannot run in parallel', async () => {
  let now = 0;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const review = createFigmaReview({ now: () => now, portrait: assert.fail,
    predict: async body => { await held; return prediction(body, [0, 0, 1, 0, 0]); } });
  const guest = () => review({ path: '/sample-review', req: { method: 'POST' },
    bytes: async () => Buffer.from(JSON.stringify({ presetId: 'designers', images: [[png]] })) });
  const first = guest();
  await assert.rejects(guest(), { status: 429 });
  release();
  await first;
  for (let i = 1; i < 10; i++) await guest();
  await assert.rejects(guest(), { status: 429 });
  now = 60000;
  assert.equal((await guest()).rating.average, 3);
});

test('a long page stays one option with ordered parts, and only real PNG or JPEG exports pass', async () => {
  // Header-only JPEG: start, frame header with height and width, padding, end.
  const jpeg = (width, height) => {
    const frame = Buffer.from('ffc0001108000000000301220002110103110100', 'hex');
    frame.writeUInt16BE(height, 5);
    frame.writeUInt16BE(width, 7);
    return Buffer.concat([Buffer.from('ffd8', 'hex'), frame, Buffer.alloc(40), Buffer.from('ffd9', 'hex')]).toString('base64');
  };
  let body;
  const review = createFigmaReview({ portrait: assert.fail, predict: async input => { body = input; return prediction(input, [0.7, 0.3]); } });
  const guest = images => review({ path: '/sample-review', req: { method: 'POST' }, bytes: () => Buffer.from(JSON.stringify({ presetId: 'gen-z', images })) });
  const result = await guest([[jpeg(1440, 1298), jpeg(1440, 1298)], [png]]);
  assert.deepEqual(body.media.map(item => [item.id, item.mimeType]), [['A1', 'image/jpeg'], ['A2', 'image/jpeg'], ['B', 'image/png']]);
  assert.match(body.media[1].description, /^Design A, part 2 of 2/);
  assert.deepEqual(body.questions[0].mediaIds, ['A1', 'A2', 'B']);
  assert.deepEqual(body.questions[0].responseContract.options, ['A', 'B']);
  assert.deepEqual(result.preferences, [70, 30]);
  for (const bad of [jpeg(1600, 900), jpeg(900, 1600), jpeg(0, 900)]) await assert.rejects(guest([[bad]]), { status: 400 });
});
