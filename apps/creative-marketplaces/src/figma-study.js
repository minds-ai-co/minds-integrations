import { reactive } from 'vue';
import { CreativeReviewClient, designName, designRatings, randomRequestId } from '@minds/creative-review';

const unwrap = result => result.data || result;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Whole counts for exactly the asked options, or nothing.
function optionCounts(audience, options) {
  const distribution = audience?.distribution;
  if (!distribution || typeof distribution !== 'object' || Array.isArray(distribution)
    || Object.entries(distribution).some(([key, count]) => !options.includes(key) || !Number.isSafeInteger(count) || count < 0)) return null;
  const counts = options.map(option => distribution[option] ?? 0);
  return counts.some(Boolean) ? counts : null;
}
const total = counts => counts.reduce((sum, count) => sum + count, 0);

/** Shares in whole percent that add up to 100. */
export function percentages(counts) {
  const exact = counts.map(count => count * 100 / total(counts));
  const shares = exact.map(Math.floor);
  const order = exact.map((value, i) => i).sort((a, b) => (exact[b] - shares[b]) - (exact[a] - shares[a]) || a - b);
  for (let i = 0, left = 100 - total(shares); i < left; i++) shares[order[i]]++;
  return shares;
}

/** One saved Study answer for one Audience. Its size comes from the answer, since the Audience can change later. */
export function checkResult(output, audienceId) {
  const audience = output?.audiences?.length === 1 ? output.audiences[0] : null;
  if (!audience || audience.audienceId !== audienceId) return null;
  const forecast = Boolean(audience.forecast || output.forecast);
  const replies = (Array.isArray(audience.answers) ? audience.answers : []).filter(answer => answer?.message && answer.persona).slice(0, 3);
  const text = typeof output.summary === 'string' && output.summary.trim() || typeof output.keyFinding === 'string' && output.keyFinding.trim();
  const shared = { forecast, findings: text ? [{ summary: text }] : null };
  const reply = (answer, value) => ({ mindId: answer.mindId, persona: answer.persona, discipline: answer.discipline || '', message: answer.message, value });
  if (output.type === 'scale') {
    const range = output.classification?.scaleRange;
    if (!Array.isArray(range) || range.length !== 2 || range[0] !== 1 || range[1] !== 5) return null;
    const counts = optionCounts(audience, designRatings.map(String));
    if (!counts) return null;
    const points = counts.reduce((sum, count, index) => sum + count * designRatings[index], 0);
    return { ...shared, rating: { counts, total: total(counts), average: Math.round(points * 10 / total(counts)) / 10, forecast },
      replies: replies.map(answer => reply(answer, answer.value ? answer.value + ' / 5' : '')) };
  }
  // The answer itself says how many designs were shown, also when it is reopened later.
  const options = output.type === 'categorical' ? output.classification?.options : null;
  if (!Array.isArray(options) || options.length < 2 || options.length > 4 || options.some((option, i) => option !== designName(i))) return null;
  const counts = optionCounts(audience, options);
  return counts && { ...shared, preferences: percentages(counts),
    replies: replies.map(answer => reply(answer, String(answer.value ?? '').replace(/^Design /, ''))) };
}

export function createFigmaSelection(host, audiences = []) {
  const state = reactive({ connected: false, busy: false, progress: '', error: '', frames: [],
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
  async function operation(fn) {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    try { await fn(); }
    catch (error) {
      if (!state.resume) state.review = null;
      state.error = error.message || 'Unable to complete this review.';
      if (error.status === 401) clearAccount();
    } finally { state.busy = false; state.progress = ''; }
  }
  function clearAccount() {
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

  async function follow() {
    state.progress = state.review.compare ? 'Comparing your designs…' : 'Reviewing your design…';
    const deadline = now() + 10 * 60 * 1000;
    while (now() < deadline) {
      const { status, planLimit, output } = unwrap(await client.check(saved.studyId, saved.requestId));
      if (status === 'not_started') {
        state.resume = false;
        throw new Error('The check has not started. Try again.');
      }
      if (['failed', 'cancelled'].includes(status)) {
        state.resume = false;
        throw new Error(planLimit ? 'Your study allowance has been reached.' : 'This check did not finish.');
      }
      const result = checkResult(output, saved.audienceId);
      if (result) Object.assign(state.review, result);
      if (status === 'completed') {
        state.resume = false;
        if (!result) throw new Error('Open this Study in Minds to see its result.');
        return;
      }
      if (result) {
        void collectComments(state.review, saved);
        return;
      }
      await wait(3000);
    }
    state.error = 'Your check is still running.';
  }
  // The score is ready before the comments. The panel stays usable while they arrive,
  // and going back or starting another check ends this read.
  async function collectComments(review, { studyId, requestId, audienceId }) {
    review.pending = true;
    state.resume = false;
    const current = () => state.review === review;
    try {
      for (const deadline = now() + 10 * 60 * 1000; now() < deadline;) {
        await wait(3000);
        if (!current()) return;
        const { status, output } = unwrap(await client.check(studyId, requestId));
        if (!current()) return;
        const result = checkResult(output, audienceId);
        if (result) Object.assign(review, result);
        if (status === 'completed') return;
        if (['failed', 'cancelled'].includes(status)) {
          state.error = 'The comments could not be completed.';
          return;
        }
      }
      state.resume = true;
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) clearAccount();
      else state.resume = true;
      state.error = error.message;
    } finally { review.pending = false; }
  }
  const nodesOf = frames => frames.map(frame => frame.nodeId).join(',');
  // Reopening reads the last check of this selection. It never starts one.
  async function restore() {
    const nodes = nodesOf(state.frames);
    const { check } = await host('file');
    const audience = state.audiences.find(item => item.id === check?.audienceId);
    if (!nodes || !check || !audience) return;
    const { status } = unwrap(await client.check(check.studyId, check.requestId).catch(error => {
      if (error.status === 401) throw error;
      return { status: 'not_started' };
    }));
    if (nodesOf(state.frames) !== nodes || ['not_started', 'failed', 'cancelled'].includes(status)) return;
    saved = check;
    state.review = { audience, previous: true, compare: state.frames.length > 1 };
    state.resume = true;
    await follow();
  }

  // Every check of a file goes into one Study. A deleted or closed Study is replaced.
  async function fileStudy(audience) {
    const file = await host('file');
    if (file.studyId) {
      try {
        await client.attachAudience(file.studyId, audience.id);
        return file.studyId;
      } catch (error) {
        if (![403, 404].includes(error.status)) throw error;
      }
    }
    const study = unwrap(await client.createStudy(file.name?.trim().slice(0, 500) || 'Figma designs', [audience.id], attempt.studyKey));
    if (!study.id) throw new Error('Minds did not return a study.');
    await host('save-study', JSON.stringify({ studyId: study.id, newFile: randomRequestId() }));
    return study.id;
  }

  function evaluate() { return operation(async () => {
    const audience = state.audiences.find(item => item.id === state.audienceId && item.mindCount > 0);
    const shown = nodesOf(state.frames);
    if (!state.connected || !audience || !shown || state.review) return;
    // Send what is in the file now, not what the panel showed when the frame was selected.
    await readSelection();
    if (state.error) throw new Error(state.error);
    if (nodesOf(state.frames) !== shown) throw new Error('Your selection changed. Check the preview and try again.');
    const frames = [...state.frames];
    state.review = { frames, audience, compare: frames.length > 1 };
    state.progress = frames.length > 1 ? 'Preparing your designs…' : 'Preparing your design…';
    // A retry repeats the same request only for the same Audience and identical artwork.
    if (!attempt || attempt.audienceId !== audience.id || attempt.frames.length !== frames.length
      || attempt.frames.some((frame, i) => frame.nodeId !== frames[i].nodeId || frame.preview !== frames[i].preview)) {
      attempt = { requestId: randomRequestId(), studyKey: randomRequestId(), audienceId: audience.id, frames };
    }
    attempt.studyId ??= await fileStudy(audience);
    attempt.designs ??= await Promise.all(frames.map(async (frame, index) => {
      const image = designImage(frame.preview);
      const { url, path } = await client.upload(image, designName(index) + (image.type === 'image/png' ? '.png' : '.jpg'));
      return { url, ...(path ? { path } : {}), type: image.type };
    }));
    const { studyId, requestId, designs } = attempt;
    saved = { studyId, requestId, audienceId: audience.id };
    await host('save-check', JSON.stringify({ ...saved, nodes: shown }));
    state.resume = true;
    try { await client.startCheck({ ...saved, designs }); }
    catch (error) {
      // After a lost response the question may be running. Recovery only reads its status.
      if (error.status >= 400 && error.status < 500) state.resume = false;
      throw error;
    }
    attempt = null;
    await follow();
  }); }
  function check() { if (state.resume) return operation(follow); }
  function reset() {
    if (state.busy) return;
    Object.assign(state, { review: null, resume: false, error: '' });
    return readSelection();
  }
  return { state, connect, disconnect, readSelection, moreAudiences, chooseAudience, evaluate, check, reset };
}

function designImage(preview) {
  const [, type, data] = /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(preview) ?? [];
  if (!data) throw new Error('Unable to read this frame.');
  return new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type });
}
