// The offline entry has no account actions or API client. It needs only the
// local frame preview, even when the editor loads this script after page load.
import { createFigmaSelection, designRating } from '../src/figma-study.js';
import { mountFigmaPanel } from '../src/figma-ui.js';
import { first, second, sampleResponse } from '../test/figma-fixture.mjs';
// The webapp's public sample portraits (images/sparks/audience-creation-personas-v1).
import mina from './fixtures/029.webp';
import luca from './fixtures/002.webp';
import elena from './fixtures/027.webp';

const minds = [
  { mindId: 'mina', persona: 'Mina Park', discipline: 'Product designer', imageUrl: mina },
  { mindId: 'luca', persona: 'Luca Bianchi', discipline: 'Travel photographer', imageUrl: luca },
  { mindId: 'elena', persona: 'Elena Rossi', discipline: 'Marketing manager', imageUrl: elena },
];

const exampleReplies = [
  ['4/5', 'The headline caught my eye first. I had to look for the price.'],
  ['5/5', 'The colors make me want to go there.'],
  ['3/5', 'I almost missed the button at the bottom.'],
];

function sampleReview(audience, count) {
  const travelers = audience.id === second.id;
  const preferences = (travelers
    ? { 2: [40, 60], 3: [30, 50, 20], 4: [30, 40, 20, 10] }
    : { 2: [25, 75], 3: [25, 60, 15], 4: [25, 45, 15, 15] })[count];
  const comments = count === 1 ? exampleReplies : [
    ['B', 'I can see the price right away.'],
    ['A', 'The open space around the mountains feels more relaxing.'],
    count === 2 ? ['B', 'The button tells me what happens next.']
      : ['C', 'I love the warm colors. The text is a little hard to read.'],
  ];
  const replies = comments.map(([value, message], index) => ({ ...minds[index], value, message }));
  if (preferences) return { preferences, replies };
  const run = { status: 'completed', artifacts: [{ kind: 'responses', outputData: sampleResponse(audience.id) }] };
  return { rating: designRating(run, audience.id), replies };
}

mountFigmaPanel(host => {
  const selection = createFigmaSelection(host, [second, first]);
  const { state } = selection;
  async function evaluate() {
    const audience = state.audiences.find(item => item.id === state.audienceId);
    if (!audience || !state.frames.length || state.review) return;
    const frames = state.frames;
    state.review = { audience, frames };
    state.busy = true;
    state.progress = frames.length > 1 ? 'Comparing designs…' : 'Reviewing your design…';
    await new Promise(resolve => setTimeout(resolve, 900));
    Object.assign(state.review, sampleReview(audience, frames.length));
    state.busy = false;
    state.progress = '';
  }
  function reset() {
    if (state.busy) return;
    state.review = null;
    return selection.readSelection();
  }
  return { ...selection, evaluate, reset };
});
