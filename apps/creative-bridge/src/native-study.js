import { designCheck, designName } from '@minds/creative-review';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const invalid = message => Object.assign(new Error(message), { status: 400 });
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function fields(input, allowed) {
  if (!object(input) || Object.keys(input).some(key => !allowed.includes(key))) throw invalid('Invalid native research request.');
}
const ids = value => Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(uuid) && new Set(value).size === value.length;

// Reads one saved question. It never starts, repeats or charges anything.
async function readCheck(studyId, requestId, headers, upstream) {
  const runs = await upstream(`/api/v1/studies/${studyId}/runs?${new URLSearchParams({ clientRequestId: requestId, limit: '1' })}`, { headers });
  const run = runs.data?.[0];
  if (!run) return { status: 'not_started' };
  if (run.clientRequestId !== requestId || run.studyId !== studyId) throw Object.assign(new Error('The result belongs to another check.'), { status: 502 });
  const message = run.assistantMessageId;
  const saved = typeof message === 'string' && /^[\w-]{1,64}$/.test(message)
    ? await upstream(`/api/v1/studies/${studyId}/messages/${message}/answers?scope=preview`, { headers }) : null;
  return { status: run.status, planLimit: Boolean(run.planLimit), output: saved?.outputData ?? null };
}

/** Fixed authenticated upstream routes; no adapter-supplied URLs or credentials. */
export async function nativeStudyRoute({ path, req, url, headers, bytes, upstream }) {
  if (['/audiences', '/minds'].includes(path) && req.method === 'GET') {
    const offset = Number(url.searchParams.get('offset') || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw invalid('Invalid Audience offset.');
    const search = path === '/minds' ? url.searchParams.get('search') || '' : '';
    if (search.length > 500) throw invalid('Search is too long.');
    const query = new URLSearchParams({ limit: '100', offset: String(offset), ...(search ? { search } : {}) });
    return { value: await upstream(`/api/v1${path}?${query}`, { headers }) };
  }
  if (path === '/draft' && req.method === 'GET') {
    const studyId = url.searchParams.get('studyId'), draftPlanId = url.searchParams.get('draftPlanId');
    if (!uuid(studyId) || !uuid(draftPlanId)) throw invalid('Choose the saved research draft.');
    return { value: await upstream(`/api/v1/studies/${studyId}/research-plans/preview`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ loadLatest: true, draftPlanId }) }) };
  }
  if (path === '/check' && req.method === 'GET') {
    const studyId = url.searchParams.get('studyId'), requestId = url.searchParams.get('requestId');
    if (!uuid(studyId) || !uuid(requestId)) throw invalid('Choose the design check to open.');
    return { value: { data: await readCheck(studyId, requestId, headers, upstream) } };
  }
  if (!['/study', '/study-audience', '/check', '/confirm', '/figma-feedback'].includes(path) || req.method !== 'POST') return null;
  let input;
  try { input = JSON.parse((await bytes(req, 1024 * 1024)).toString('utf8')); }
  catch (error) { if (error.status) throw error; throw invalid('Invalid native research request.'); }
  const jsonHeaders = { ...headers, 'Content-Type': 'application/json' };
  if (path === '/study') {
    fields(input, ['name', 'audienceIds', 'mindIds']);
    const key = req.headers['idempotency-key'];
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 500 || !(ids(input.audienceIds) || (Array.isArray(input.audienceIds) && !input.audienceIds.length && ids(input.mindIds)))
      || (input.mindIds !== undefined && !ids(input.mindIds))
      || typeof key !== 'string' || !/^[\w-]{1,128}$/.test(key)) throw invalid('Choose Audiences and name the research request.');
    return { value: await upstream('/api/v1/studies', { method: 'POST', headers: { ...jsonHeaders, 'Idempotency-Key': key },
      body: JSON.stringify({ name: input.name.trim(), audienceIds: input.audienceIds, isLinkSharingEnabled: false, ...(input.mindIds ? { audienceConfigs: [{ name: input.name.trim(), mindIds: input.mindIds }] } : {}) }) }) };
  }
  if (path === '/study-audience') {
    fields(input, ['studyId', 'audienceId']);
    if (!uuid(input.studyId) || !uuid(input.audienceId)) throw invalid('Choose a Study and an Audience.');
    return { value: await upstream(`/api/v1/studies/${input.studyId}/audiences`, { method: 'POST', headers: jsonHeaders,
      body: JSON.stringify({ audienceIds: [input.audienceId] }) }) };
  }
  if (path === '/check') {
    fields(input, ['studyId', 'audienceId', 'requestId', 'designs']);
    if (!uuid(input.studyId) || !uuid(input.audienceId) || !uuid(input.requestId)
      || !Array.isArray(input.designs) || input.designs.length < 1 || input.designs.length > 4) throw invalid('Select one to four designs and an Audience.');
    const attachments = input.designs.map((design, index) => {
      fields(design, ['url', 'path', 'type']);
      if (typeof design.url !== 'string' || !design.url.startsWith('/api/uploads/chat/') || design.url.length > 4000
        || !['image/png', 'image/jpeg'].includes(design.type)
        || (design.path !== undefined && (typeof design.path !== 'string' || design.path.length > 1000))) throw invalid('Upload the selected designs first.');
      // The name reaches the forecast with the image, so it must equal the answer option.
      return { ...design, name: designName(index) };
    });
    await upstream(`/api/v1/studies/${input.studyId}/runs`, { method: 'POST', headers: jsonHeaders,
      body: JSON.stringify({ ...designCheck(attachments.length), attachments, audienceIds: [input.audienceId], clientRequestId: input.requestId }) });
    return { value: { data: { status: 'queued' } } };
  }
  if (path === '/confirm') {
    fields(input, ['studyId', 'draftPlanId', 'revision', 'confirmation', 'audienceIds']);
    fields(input.confirmation, ['accepted', 'advancedMethodOptIn']);
    if (!uuid(input.studyId) || !uuid(input.draftPlanId) || !Number.isSafeInteger(input.revision) || input.revision < 1
      || input.confirmation.accepted !== true || !ids(input.audienceIds)
      || (input.confirmation.advancedMethodOptIn !== undefined && typeof input.confirmation.advancedMethodOptIn !== 'boolean')) {
      throw invalid('Review and confirm this exact saved research revision first.');
    }
    return { value: await upstream(`/api/v1/studies/${input.studyId}/research-runs`, { method: 'POST', headers: jsonHeaders,
      body: JSON.stringify({ draftPlanId: input.draftPlanId, revision: input.revision, confirmation: input.confirmation, audienceIds: input.audienceIds }) }) };
  }
  fields(input, ['studyId', 'runId', 'frameUrl', 'expectedNodeId', 'action', 'feedback', 'messageId', 'assetKey', 'sceneId', 'previewHash', 'commentKeys']);
  if (!uuid(input.studyId) || !uuid(input.runId) || typeof input.frameUrl !== 'string' || input.frameUrl.length > 2000
    || !['preview', 'publish'].includes(input.action) || !['summary', 'heatmap'].includes(input.feedback)) throw invalid('Choose the completed run and its Figma frame.');
  // The canonical service owns provider consent, frame validation, research access,
  // preview hashes, selected comment limits and durable delivery/reconciliation.
  return { value: await upstream('/api/v1/integrations/figma/comments', { method: 'POST', headers: jsonHeaders, body: JSON.stringify(input) }) };
}
