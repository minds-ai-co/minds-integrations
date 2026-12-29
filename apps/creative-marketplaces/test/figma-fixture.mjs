// Synthetic data shared by the browser and the adapter tests. No provider credentials.
// The answer has the shape of a saved Study forecast (staging, 29 Dec 2026).
import { designCheck } from '@minds/creative-review';

export const first = { id: '33333333-3333-4333-8333-333333333333', name: 'Online shoppers', mindCount: 20 };
export const second = { id: '44444444-4444-4444-8444-444444444444', name: 'Frequent travelers', mindCount: 30 };
export const studyId = '11111111-1111-4111-8111-111111111111';
export const requestId = '22222222-2222-4222-8222-222222222222';
export const keyFinding = 'Madeira catches the eye first.';
export const summary = 'The scenery draws travelers in, but they can’t tell if the €840 includes flights.';
export function sampleResponse(audienceId, count = 1) {
  const { question, response } = designCheck(count);
  const compare = count > 1;
  return {
    formattedQuestion: question, keyFinding, summary, type: response.type, forecast: true,
    classification: compare ? { options: response.categoricalOptions } : { scaleRange: response.scaleRange },
    audiences: [{ audienceId, forecast: true, distribution: compare ? { 'Design A': 10, 'Design B': 20 }
      : audienceId === second.id ? { 1: 1, 2: 1, 3: 3, 4: 11, 5: 14 } : { 1: 1, 2: 2, 3: 4, 4: 8, 5: 5 },
    answers: [{ mindId: 'mina', persona: 'Mina Park', discipline: 'Travel agent', value: compare ? 'Design B' : '4', message: 'I see the price right away.' }] }],
  };
}

export function reviewFixture(config = {}) {
  let asked = config.asked;
  const calls = [];
  function reply(path, body) {
    const url = new URL(path, 'https://test.invalid');
    const endpoint = url.pathname.split('/').pop();
    calls.push({ endpoint, body });
    switch (endpoint) {
      case 'sessions': return { session: 'test-only', connectUrl: 'https://getminds.ai/connect' };
      case 'session': return { connected: true };
      case 'audiences': return { data: config.audiences ?? [first, second], pagination: { total: config.total ?? 2 } };
      case 'study': return { data: { id: config.newStudyId ?? studyId } };
      case 'study-audience': return { data: { studyId: body.studyId } };
      case 'upload': return { url: '/api/uploads/chat/owner/test.png' };
      case 'check':
        if (body) { asked = body; return { data: { status: 'queued' } }; }
        return { data: asked?.requestId !== url.searchParams.get('requestId') ? { status: 'not_started' }
          : { status: 'completed', output: sampleResponse(asked.audienceId, asked.designs.length), ...config.answers?.shift(), ...config.answer } };
      default: throw new Error('Unexpected request to ' + endpoint);
    }
  }
  return { calls, reply };
}
