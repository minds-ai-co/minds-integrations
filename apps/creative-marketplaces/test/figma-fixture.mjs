// Synthetic data shared by the browser and the adapter tests. No provider credentials.
import { designQuestion, designQuestions } from '@minds/creative-review';

export const first = { id: '33333333-3333-4333-8333-333333333333', name: 'Online shoppers', mindCount: 20 };
export const second = { id: '44444444-4444-4444-8444-444444444444', name: 'Frequent travelers', mindCount: 30 };
export const studyId = '11111111-1111-4111-8111-111111111111';
export const draftPlanId = '22222222-2222-4222-8222-222222222222';
export const keyFinding = 'Madeira catches the eye first.';
export const summary = 'The scenery draws travelers in, but they can’t tell if the €840 includes flights.';
export function sampleResponse(audienceId) {
  return {
    formattedQuestion: designQuestion, keyFinding, summary, type: 'scale', classification: { scaleRange: [1, 5] },
    audiences: [{ audienceId, distribution: audienceId === second.id
      ? { 1: 1, 2: 1, 3: 3, 4: 11, 5: 14 }
      : { 1: 1, 2: 2, 3: 4, 4: 8, 5: 5 } }],
  };
}

export function reviewFixture(config = {}) {
  let confirmed = !!config.confirmed;
  let audienceId = first.id;
  const calls = [];
  function reply(path, body) {
    const url = new URL(path, 'https://test.invalid');
    const endpoint = url.pathname.split('/').pop();
    calls.push({ endpoint, body });
    switch (endpoint) {
      case 'sessions': return { session: 'test-only', connectUrl: 'https://getminds.ai/connect' };
      case 'session': return { connected: true };
      case 'audiences': return { data: config.audiences ?? [first, second], pagination: { total: config.total ?? 2 } };
      case 'study':
        audienceId = body.audienceIds[0];
        return { data: { id: studyId } };
      case 'upload': return { url: '/api/uploads/chat/owner/test.png' };
      case 'draft':
      case 'preview':
        return { data: { draftPlanId, revision: 1, draftStatus: confirmed ? 'confirmed' : 'draft',
          planningMode: 'fixed_instrument', startReadiness: { ready: true }, audiences: [{ id: audienceId }],
          plan: { intent: { source: body?.source }, modules: [{ method: { id: 'guided-research' }, questions: body?.questions ?? designQuestions() }], confirmation: { missingInputs: [] } },
          ...config.draft } };
      case 'confirm':
        confirmed = true;
        return { data: { runId: draftPlanId, status: 'queued' } };
      case 'run': return { data: { draftPlanId, runId: draftPlanId, status: confirmed ? config.status ?? 'completed' : 'not_started',
        artifacts: confirmed ? [{ kind: 'responses', outputData: sampleResponse(audienceId) }] : [], ...config.run } };
      default: throw new Error('Unexpected request to ' + endpoint);
    }
  }
  return { calls, reply };
}
