export const MINDS_ORIGIN = 'https://getminds.ai';
// Figma validates development hosts by name and rejects numeric loopback URLs.
export const FIGMA_LOCAL_ORIGIN = 'http://localhost:38473';
export const FIGMA_AUDIENCES_URL = 'https://staging.getminds.ai/?section=audiences';
// Only the public picker labels travel with the plugin. The local bridge owns the profiles.
export const FIGMA_GUEST_AUDIENCES = Object.freeze([
  { id: 'gen-z', name: 'Gen Z Consumers', mindCount: 3 },
  { id: 'shoppers', name: 'Online Shoppers', mindCount: 3 },
  { id: 'professionals', name: 'Business Professionals', mindCount: 3 },
  { id: 'designers', name: 'Product Designers', mindCount: 3 },
].map(item => Object.freeze(item)));
// Vision models read at most this many pixels per side, as in the webapp's image contract.
export const DESIGN_SIDE = 1568;
export const DESIGN_PARTS = 6;
const overlap = 64;
// The tallest export that still fits the parts at full width.
export const DESIGN_HEIGHT = DESIGN_PARTS * DESIGN_SIDE - (DESIGN_PARTS - 1) * overlap;

/** Cut a long page into equal parts. The overlap keeps a line of text whole in one of them. */
export function designParts(height) {
  if (height <= DESIGN_SIDE) return [{ top: 0, height }];
  const count = Math.ceil((height - overlap) / (DESIGN_SIDE - overlap));
  const size = Math.ceil((height + (count - 1) * overlap) / count);
  return Array.from({ length: count }, (_, i) => {
    const top = i * (size - overlap);
    return { top, height: Math.min(size, height - top) };
  });
}

export const LOCALES = ['en', 'es', 'fr', 'de', 'zh', 'tr', 'ar', 'ja', 'ko'];

/** Figma's opaque sandbox exposes getRandomValues, but not randomUUID. */
export function randomRequestId(crypto = globalThis.crypto) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// The one-click review uses the same fixed question in the adapter and the bridge.
export const designQuestion = 'How would you rate your first impression of this design from 1 (very poor) to 5 (excellent)? Briefly explain your rating.';
export const designRatings = Object.freeze([1, 2, 3, 4, 5]);
export const designQuestions = () => [{ text: designQuestion, response: {
  type: 'scale', scaleRange: [1, 5], scalePoints: designRatings.map(value => ({ value, label: String(value) })),
} }];

export function isDesignQuestion(question) {
  const response = question?.response;
  return question?.text === designQuestion && response?.type === 'scale'
    && Array.isArray(response.scaleRange) && response.scaleRange.length === 2
    && response.scaleRange[0] === 1 && response.scaleRange[1] === 5
    && Array.isArray(response.scalePoints) && response.scalePoints.length === designRatings.length
    && designRatings.every((value, i) => response.scalePoints[i]?.value === value && response.scalePoints[i].label === String(value))
    && !response.unit && !response.scaleExceptions?.length && !question.askIf;
}

export function previewBody(input) {
  if (input?.questions !== undefined) {
    const source = cleanSource(input.source);
    if (input.request !== undefined || !Array.isArray(input.questions) || input.questions.length !== 1
      || !isDesignQuestion(input.questions[0])
      || input.studyLocale !== 'en' || source.kind !== 'image' || source.mimeType !== 'image/png'
      || !source.url.startsWith('/api/uploads/chat/')) {
      throw new Error('Choose a Minds frame upload for the standard design review.');
    }
    return { questions: designQuestions(), studyLocale: 'en', source };
  }
  if (!input || typeof input.request !== 'string' || !input.request.trim() || input.request.length > 20000) {
    throw new Error('Describe what you want to learn (up to 20,000 characters).');
  }
  const studyLocale = input.studyLocale || 'en';
  if (!LOCALES.includes(studyLocale)) throw new Error('Choose a supported Study language.');
  return { request: input.request, studyLocale, source: cleanSource(input.source) };
}

function cleanSource(source) {
  if (!source || !['image', 'document', 'video', 'website', 'prompt'].includes(source.kind)) throw new Error('Select material to review.');
  if (typeof source.label !== 'string' || !source.label.trim() || source.label.length > 500) throw new Error('Name the selected material (up to 500 characters).');
  const clean = { kind: source.kind, label: source.label };
  if (source.kind === 'prompt') {
    if (typeof source.content !== 'string' || !source.content.trim()) throw new Error('The selected material is empty.');
    clean.content = source.content;
  } else {
    const url = new URL(source.url, MINDS_ORIGIN);
    const owned = url.origin === MINDS_ORIGIN && /^\/api\/uploads\/(chat|file-access)\//.test(url.pathname);
    if (!owned && (url.protocol !== 'https:' || url.username || url.password || !/^https:\/\//.test(source.url))) {
      throw new Error('Use a readable HTTPS asset URL or a Minds-owned upload.');
    }
    clean.url = source.url;
  }
  if (source.mimeType) clean.mimeType = source.mimeType;
  return clean;
}

export function studyPath(studyId, suffix = '') {
  if (typeof studyId !== 'string' || !studyId.trim() || studyId.length > 200) throw new Error('Choose a Study.');
  return `/api/v1/studies/${encodeURIComponent(studyId)}${suffix}`;
}

export function reviewUrl(studyId, draftPlanId) {
  studyPath(studyId);
  if (typeof draftPlanId !== 'string' || !draftPlanId.trim() || draftPlanId.length > 200) throw new Error('Save a research draft first.');
  return `${MINDS_ORIGIN}/?${new URLSearchParams({ studyId, draftPlanId })}`;
}

/** Only findings from this completed run; never substitute a whole-Study summary. */
export function completedResponseOutputs(run) {
  if (run?.status !== 'completed' || !Array.isArray(run.artifacts)) return null;
  const answers = run.artifacts.filter(artifact => artifact.kind === 'responses');
  if (!answers.length || answers.some(artifact => !artifact.outputData || artifact.error || artifact.responseCoverage
    || artifact.outputData.responseCoverage?.status === 'partial')) return null;
  return answers.map(artifact => artifact.outputData);
}

export function runFindingSections(run) {
  const sections = completedResponseOutputs(run)?.map(output => {
    const summary = typeof output.summary === 'string' ? output.summary.trim() : '';
    const keyFinding = typeof output.keyFinding === 'string' ? output.keyFinding.trim() : '';
    if (!summary && !keyFinding) return null;
    return { question: output.formattedQuestion || output.title, keyFinding, summary };
  });
  return sections?.every(Boolean) ? sections : null;
}

export function formatRunFindings(run) {
  return runFindingSections(run)?.map(({ question, keyFinding, summary }) =>
    [question, keyFinding, summary].filter(Boolean).join('\n\n')).join('\n\n—\n\n') ?? null;
}

// Only the gateway's short-lived session capability enters the adapter UI.
// Minds OAuth tokens remain in the gateway. Nothing is persisted in localStorage.
export class CreativeReviewClient {
  constructor(baseUrl, request = (...args) => globalThis.fetch(...args)) {
    const url = new URL(baseUrl);
    if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
      throw new Error('Use HTTPS for the integration gateway.');
    }
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.request = request;
    this.session = null;
  }
  async call(path, { body, method = 'GET', headers = {}, signal } = {}) {
    signal?.throwIfAborted();
    const response = await this.request(`${this.baseUrl}${path}`, {
      method, redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { ...(this.session ? { Authorization: `Bearer ${this.session}` } : {}), ...headers },
      body, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000),
    });
    signal?.throwIfAborted();
    if (!(response.headers.get('content-type') || '').includes('json')) throw new Error('Minds is temporarily unavailable. Retry the same draft request.');
    const value = await response.json();
    if (!response.ok) {
      const error = new Error(value.message || 'Minds request failed.');
      error.status = response.status;
      throw error;
    }
    return value;
  }
  // switchAccount asks Minds to sign in again, so a different account can be chosen.
  async connect(nativeStudy = false, { switchAccount = false } = {}) {
    const input = { ...(nativeStudy ? { nativeStudy: true } : {}), ...(switchAccount ? { switchAccount: true } : {}) };
    const value = await this.call('/sessions', { method: 'POST', ...(Object.keys(input).length ? { body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' } } : {}) });
    this.session = value.session;
    return value.connectUrl;
  }
  status() { return this.call('/session'); }
  studies() { return this.call('/studies'); }
  draft(studyId, draftPlanId) { return this.call(`/draft?${new URLSearchParams({ studyId, draftPlanId })}`); }
  audiences(offset = 0) { return this.call(`/audiences?offset=${offset}`); }
  minds(offset = 0, search = '') { return this.call(`/minds?${new URLSearchParams({ offset: String(offset), search })}`); }
  createStudy(name, audienceIds, idempotencyKey, mindIds = []) {
    return this.call('/study', { method: 'POST', body: JSON.stringify({ name, audienceIds, ...(mindIds.length ? { mindIds } : {}) }), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey } });
  }
  confirm(studyId, draft, audienceIds, advancedMethodOptIn = false) {
    return this.call('/confirm', { method: 'POST', body: JSON.stringify({ studyId, draftPlanId: draft.draftPlanId, revision: draft.revision,
      confirmation: { accepted: true, advancedMethodOptIn }, audienceIds }), headers: { 'Content-Type': 'application/json' } });
  }
  figmaFeedback(input) {
    return this.call('/figma-feedback', { method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' } });
  }

  async upload(blob, name = 'creative.png', { signal } = {}) {
    return this.call('/upload', { method: 'POST', body: blob, headers: { 'Content-Type': blob.type, 'X-Creative-Name': encodeURIComponent(name) }, signal });
  }
  async preview(studyId, input, idempotencyKey, { signal } = {}) {
    signal?.throwIfAborted();
    if (!idempotencyKey) throw new Error('Missing preview request identifier.');
    const body = previewBody(input);
    studyPath(studyId);
    const options = { method: 'POST', body: JSON.stringify({ studyId, ...body }), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, signal };
    let result = await this.call('/preview', options);
    const deadline = Date.now() + 90000;
    while (result.pending) {
      if (Date.now() >= deadline) throw new Error('Draft preparation is taking longer. Retry the same request to check its saved result.');
      await new Promise((resolve, reject) => {
        const cleanup = () => signal?.removeEventListener('abort', abort);
        const timer = setTimeout(() => { cleanup(); resolve(); }, 2000);
        const abort = () => { clearTimeout(timer); cleanup(); reject(signal.reason); };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
      });
      result = await this.call('/preview', options);
    }
    return result;
  }
  summary(studyId) { studyPath(studyId); return this.call(`/summary?studyId=${encodeURIComponent(studyId)}`); }
  run(studyId, draftPlanId) {
    reviewUrl(studyId, draftPlanId);
    return this.call(`/run?${new URLSearchParams({ studyId, draftPlanId })}`);
  }
  async disconnect() {
    try { await this.call('/session', { method: 'DELETE' }); }
    catch (error) { if (error.status !== 401) throw error; }
    finally { this.session = null; }
  }
}
