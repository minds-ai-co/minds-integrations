import { reactive } from 'vue';
import { CreativeReviewClient, completedResponseOutputs, designQuestions, designRatings, isDesignQuestion, runFindingSections, randomRequestId } from '@minds/creative-review';

const unwrap = result => result.data || result;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// The click covers one fixed question, one audience and the selected frame.
// Never apply that consent to a generated plan or an advanced method.
function assertReview(draft, audienceId, uploadedUrl) {
  const modules = draft.plan?.modules;
  const source = draft.plan?.intent?.source;
  // Saving an upload can refresh its signed URL while preserving the owned file path.
  const path = url => typeof url === 'string' ? url.split('?')[0] : null;
  const question = modules?.[0]?.questions?.[0];
  if (!draft.draftPlanId || !Number.isSafeInteger(draft.revision) || draft.revision < 1
    || draft.planningMode !== 'fixed_instrument' || draft.startReadiness?.ready !== true
    || draft.plan?.confirmation?.missingInputs?.length || draft.attachments?.some(file => file.reading === 'unreadable')
    || source?.kind !== 'image' || path(source.url) !== path(uploadedUrl)
    || modules?.length !== 1 || modules[0].method?.id !== 'guided-research' || modules[0].method.optIn?.required
    || modules[0].questions?.length !== 1 || !isDesignQuestion(question)
    || draft.audiences?.length !== 1 || draft.audiences[0].id !== audienceId) {
    throw new Error('The saved study differs from this review. No new evaluation was started.');
  }
}

// Measure only the selected audience's discrete scale. Its size may have
// changed since the review, so the denominator comes from the run itself.
export function designRating(run, audienceId) {
  const outputs = completedResponseOutputs(run);
  if (outputs?.length !== 1) return null;
  const output = outputs[0];
  if (output.type !== 'scale' || !Array.isArray(output.audiences) || output.audiences.length !== 1) return null;
  const audience = output.audiences[0];
  const range = output.classification?.scaleRange;
  if (audience?.audienceId !== audienceId || !Array.isArray(range) || range.length !== 2 || range[0] !== 1 || range[1] !== 5) return null;
  const distribution = audience.distribution;
  if (!distribution || typeof distribution !== 'object' || Array.isArray(distribution)
    || Object.entries(distribution).some(([key, count]) => !designRatings.some(value => String(value) === key)
      || !Number.isSafeInteger(count) || count < 0)) return null;
  const counts = designRatings.map(value => distribution[value] ?? 0);
  const total = counts.reduce((sum, count) => sum + count, 0);
  const points = counts.reduce((sum, count, index) => sum + count * designRatings[index], 0);
  if (!total || !Number.isSafeInteger(points)) return null;
  return { counts, total, average: Math.round(points * 10 / total) / 10, forecast: Boolean(audience.forecast || output.forecast) };
}

export function createFigmaSelection(host, audiences = []) {
  const state = reactive({ connected: false, busy: false, progress: '', error: '', frames: [],
    get frame() { return this.frames.length === 1 ? this.frames[0] : null; },
    audiences, total: audiences.length, audienceId: audiences[0]?.id ?? '', review: null, resume: false });
  let selectionVersion = 0;
  function chooseAudience(id) {
    if (!state.busy && state.audiences.some(item => item.id === id && item.mindCount > 0)) state.audienceId = id;
  }
  async function readSelection() {
    const version = ++selectionVersion;
    if (!state.review) state.error = '';
    state.frames = [];
    try {
      const selected = await host('selection');
      if (version === selectionVersion) state.frames = Array.isArray(selected) ? selected : selected ? [selected] : [];
    } catch (error) {
      if (version === selectionVersion) state.error = error.message;
    }
  }
  return { state, readSelection, chooseAudience };
}

export function createFigmaStudy({ gatewayUrl, host, wait = pause, now = Date.now }) {
  const client = new CreativeReviewClient(gatewayUrl);
  const { state, readSelection, chooseAudience } = createFigmaSelection(host);
  let attempt;
  let saved;
  let exportUrl;
  function releaseExport() {
    if (exportUrl) URL.revokeObjectURL(exportUrl);
    exportUrl = null;
  }
  async function operation(fn) {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    try { await fn(); }
    catch (error) {
      if (!state.resume) { state.review = null; releaseExport(); }
      state.error = error.message || 'Unable to complete this review.';
      if (error.status === 401) clearAccount();
    } finally { state.busy = false; state.progress = ''; }
  }
  function clearAccount() {
    releaseExport();
    attempt = saved = null;
    Object.assign(state, { connected: false, audiences: [], total: 0, audienceId: '', review: null, resume: false });
  }
  async function loadAudiences() {
    const result = await client.audiences(state.audiences.length);
    if (!Array.isArray(result.data)) throw new Error('Could not load audiences.');
    state.audiences.push(...result.data);
    state.total = result.data.length ? result.pagination?.total ?? state.audiences.length : state.audiences.length;
    if (!state.audienceId) state.audienceId = state.audiences.find(item => item.mindCount > 0)?.id || '';
  }
  function moreAudiences() {
    if (state.audiences.length < state.total) return operation(loadAudiences);
  }
  function connect() { return operation(async () => {
    const link = await client.connect(true);
    await host('open', link);
    state.progress = 'Approve the connection in your browser.';
    const deadline = now() + 90000;
    while (!(await client.status()).connected) {
      if (now() >= deadline) throw new Error('Connection timed out. Connect again to continue.');
      await wait(1500);
    }
    state.progress = 'Loading audiences…';
    await loadAudiences();
    state.connected = true;
    const preferred = await host('audience');
    const audience = state.audiences.find(item => item.id === preferred && item.mindCount > 0);
    if (audience) state.audienceId = audience.id;
    await restore();
  }); }
  function disconnect() { return operation(async () => {
    try { await client.disconnect(); }
    finally { clearAccount(); await host('forget'); }
  }); }

  async function getRun() {
    const result = unwrap(await client.run(saved.studyId, saved.draftPlanId));
    if (result.draftPlanId !== saved.draftPlanId || !result.runId) throw new Error('The result belongs to another review.');
    return result;
  }
  async function follow(result) {
    state.progress = 'Reviewing your design…';
    const deadline = now() + 10 * 60 * 1000;
    while (now() < deadline) {
      result ??= await getRun();
      if (result.status === 'not_started') {
        state.resume = false;
        throw new Error('The review has not started. Evaluate the frame again to retry.');
      }
      if (result.status === 'completed') {
        state.resume = false;
        state.review.findings = runFindingSections(result);
        state.review.rating = designRating(result, state.review.audience.id);
        if (!state.review.findings && !state.review.rating) throw new Error('This review has no complete findings.');
        return;
      }
      if (['failed', 'cancelled', 'partial', 'plan_limited'].includes(result.status)) {
        state.resume = false;
        throw new Error(result.status === 'plan_limited' ? 'Your study allowance has been reached.' : 'This review did not finish.');
      }
      await wait(3000);
      result = null;
    }
    state.error = 'Your evaluation is still running.';
  }
  // Reopening can read an existing run, never start or confirm one.
  async function restore() {
    const previous = await host('get-state');
    const frame = state.frame;
    const audience = state.audiences.find(item => item.id === previous?.audienceId);
    if (!previous || !audience || frame?.nodeId !== previous.nodeId) return;
    saved = previous;
    const draft = unwrap(await client.draft(saved.studyId, saved.draftPlanId));
    if (draft.draftPlanId !== saved.draftPlanId || draft.revision !== saved.revision || draft.draftStatus !== 'confirmed') return;
    const result = await getRun();
    if (state.frame !== frame || result.status === 'not_started') return;
    state.review = { audience, previous: true };
    state.resume = true;
    await follow(result);
  }

  function evaluate() { return operation(async () => {
    const frame = state.frame;
    const audience = state.audiences.find(item => item.id === state.audienceId && item.mindCount > 0);
    if (!state.connected || !audience || !frame || state.review) return;
    state.review = { frame, audience };
    state.progress = 'Preparing your frame…';
    const selected = await host('export', frame.nodeId);
    if (state.frame !== frame || selected.nodeType !== 'FRAME' || selected.nodeId !== frame.nodeId || selected.label !== frame.label) {
      await readSelection();
      throw new Error('The selected frame changed. Check the preview and try again.');
    }
    // A retry can reuse a draft only for the same audience and identical artwork.
    const bytes = new Uint8Array(selected.bytes);
    // Keep the exact exported image with its result even if the designer keeps editing.
    const image = new Blob([bytes], { type: 'image/png' });
    exportUrl = URL.createObjectURL(image);
    state.review.frame = { ...frame, preview: exportUrl };
    if (!attempt || attempt.nodeId !== frame.nodeId || attempt.label !== frame.label || attempt.audienceId !== audience.id
      || attempt.bytes.length !== bytes.length || !bytes.every((byte, i) => byte === attempt.bytes[i])) {
      attempt = { key: randomRequestId(), bytes, nodeId: frame.nodeId, label: frame.label, audienceId: audience.id };
    }
    const label = frame.label.trim().slice(0, 500) || 'Design review';
    if (!attempt.studyId) {
      const study = unwrap(await client.createStudy(label, [audience.id], attempt.key));
      if (!study.id) throw new Error('Minds did not return a study.');
      attempt.studyId = study.id;
    }
    if (!attempt.url) attempt.url = (await client.upload(image, label + '.png')).url;
    const draft = unwrap(await client.preview(attempt.studyId, { questions: designQuestions(), studyLocale: 'en',
      source: { kind: 'image', label, url: attempt.url, mimeType: 'image/png' } }, attempt.key));
    assertReview(draft, audience.id, attempt.url);
    saved = { studyId: attempt.studyId, draftPlanId: draft.draftPlanId, revision: draft.revision, nodeId: frame.nodeId, audienceId: audience.id };
    const prior = await getRun();
    await host('save-state', JSON.stringify(saved));
    state.resume = true;
    if (prior.status === 'not_started') {
      try { await client.confirm(saved.studyId, draft, [audience.id]); }
      catch (error) {
        // A lost response may have queued the run. Only read its status on recovery.
        if (error.status >= 400 && error.status < 500) state.resume = false;
        throw error;
      }
    }
    attempt = null;
    await follow(prior.status === 'not_started' ? null : prior);
  }); }
  function check() { if (state.resume) return operation(() => follow()); }
  function reset() {
    if (state.busy) return;
    releaseExport();
    Object.assign(state, { review: null, resume: false, error: '' });
    return readSelection();
  }
  return { state, connect, disconnect, readSelection, moreAudiences, chooseAudience, evaluate, check, reset };
}
