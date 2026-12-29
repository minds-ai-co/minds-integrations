import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DESIGN_PARTS, DESIGN_SIDE, FIGMA_GUEST_AUDIENCES } from '@minds/creative-review';
import { allowed, figmaAudiences, reviewMembers, uuid } from './figma-audiences.js';
import presets from './figma-presets.json' with { type: 'json' };

const rating = readFileSync(new URL('./figma-rating.md', import.meta.url), 'utf8').trim();
const choice = readFileSync(new URL('./figma-choice.md', import.meta.url), 'utf8').trim();
const fail = (status, message) => Object.assign(new Error(message), { status });
const maxImages = 4 * 1024 * 1024;
const labels = ['A', 'B', 'C', 'D'];
const scale = [1, 2, 3, 4, 5];

// Figma can round an export up by a pixel.
const inBounds = size => size.every(n => n >= 1 && n <= DESIGN_SIDE + 1);

function imageType(bytes) {
  if (bytes.length < 45) return;
  if (bytes.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452') {
    return inBounds([bytes.readUInt32BE(16), bytes.readUInt32BE(20)])
      && bytes.toString('hex', bytes.length - 8) === '49454e44ae426082' ? 'image/png' : undefined;
  }
  if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return;
  // Walk the JPEG segments up to the frame header, which holds the dimensions.
  for (let at = 2; at + 9 < bytes.length && bytes[at] === 0xff; at += 2 + bytes.readUInt16BE(at + 2)) {
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xc2) return inBounds([bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)]) ? 'image/jpeg' : undefined;
  }
}

function checkInput(input, guest) {
  const preset = guest && FIGMA_GUEST_AUDIENCES.find(item => item.id === input?.presetId);
  if (!Array.isArray(input?.images) || input.images.length < 1 || input.images.length > 4
    || (guest ? !preset : !uuid(input.audienceId))
    || Object.keys(input).some(key => key !== 'images' && key !== (guest ? 'presetId' : 'audienceId'))) {
    throw fail(400, 'Choose an audience and one to four frames.');
  }
  let size = 0;
  // Each design is a list of parts, from top to bottom.
  for (const parts of input.images) {
    if (!Array.isArray(parts) || parts.length < 1 || parts.length > DESIGN_PARTS
      || parts.some(data => typeof data !== 'string')) throw fail(400, 'Invalid frame.');
    for (const data of parts) {
      const bytes = Buffer.from(data, 'base64');
      if (bytes.toString('base64') !== data || !imageType(bytes)) throw fail(400, 'Invalid frame export.');
      size += bytes.length;
    }
  }
  if (size > maxImages) throw fail(413, 'The selected frames are too large.');
  return preset;
}

// Count the actual member assignments, keeping missing dimensions uncovered.
// Do not forward the roster, source files, storage URLs or account identifiers.
function cohort(members) {
  const axes = new Map();
  for (const { cohortProfile } of members) {
    const seen = new Set();
    for (const { distribution, segment } of cohortProfile?.assignments ?? []) {
      if (!distribution || !segment || seen.has(distribution)) continue;
      seen.add(distribution);
      if (!axes.has(distribution)) axes.set(distribution, new Map());
      const values = axes.get(distribution);
      values.set(segment, (values.get(segment) ?? 0) + 1);
    }
  }
  return { rosterSize: members.length, distributions: Array.from(axes, ([distribution, values]) => ({
    distribution, coveredCount: [...values.values()].reduce((sum, count) => sum + count, 0),
    values: Array.from(values, ([segment, count]) => ({ segment, count })),
  })) };
}

export function predictionInput(images, audience, respondents) {
  const options = images.map((_, i) => labels[i]);
  const media = images.flatMap((parts, i) => parts.map((data, part) => ({
    id: labels[i] + (parts.length > 1 ? part + 1 : ''),
    description: 'Design ' + labels[i] + (parts.length > 1 ? `, part ${part + 1} of ${parts.length} of one long page, from top to bottom` : ''),
    mimeType: imageType(Buffer.from(data, 'base64')), data,
  })));
  const single = options.length === 1;
  const brief = audience.sources?.find(item => item.kind === 'brief')?.text || audience.marketplaceDescription || audience.name;
  return {
    schemaVersion: 'mosaic.router.v1', task: 'quantitative_distribution', backend: 'auto',
    syntheticRosterN: audience.minds.length, audience: { brief, cohortProfile: cohort(audience.minds) },
    questions: [{ id: 'q1', text: single ? rating : choice, evidenceScope: 'persona_opinion',
      responseMode: single ? 'scale' : 'categorical', requiresExplanation: true, mediaIds: media.map(item => item.id),
      responseContract: single ? { type: 'scale', scalePoints: scale.map(value => ({ value, label: String(value) })) }
        : { type: 'categorical', options } }],
    media,
    ...(respondents.length ? { initialRespondents: respondents.map(({ systemPrompt, cohortProfile }, index) => ({
      id: 'm' + index, systemPrompt, cohortProfile: cohortProfile ?? {}, knowledge: [], priorAnswers: [],
    })) } : {}),
  };
}

// Largest remainders preserve both display order and an exact total of 100%.
function shares(probabilities) {
  const sum = probabilities.reduce((a, b) => a + b, 0);
  const exact = probabilities.map(n => 100 * n / sum);
  const rounded = exact.map(Math.floor);
  const order = exact.map((n, i) => ({ i, remainder: n - rounded[i] })).sort((a, b) => b.remainder - a.remainder);
  for (const { i } of order.slice(0, 100 - rounded.reduce((a, b) => a + b, 0))) rounded[i]++;
  return rounded;
}

export function reviewResult(result, input, respondents, { sample = false } = {}) {
  const contract = input.questions[0].responseContract;
  const single = contract.type === 'scale';
  const options = single ? scale : contract.options;
  const answer = result.answers?.[0];
  const p = answer?.probabilities;
  if (result.schemaVersion !== input.schemaVersion || result.task !== input.task || result.answers?.length !== 1
    || answer?.id !== 'q1' || !Array.isArray(p) || p.length !== options.length
    || p.some(n => !Number.isFinite(n) || n < 0 || n > 1) || Math.abs(p.reduce((a, b) => a + b, 0) - 1) > 0.00001) {
    throw fail(502, 'Invalid forecast.');
  }
  const replies = [];
  const votes = options.map(() => 0);
  for (const [index, person] of respondents.entries()) {
    const rows = result.initialReplies?.filter(row => row?.id === input.initialRespondents[index].id && row.questionId === 'q1');
    const row = rows?.[0];
    if (rows?.length !== 1 || row.compatible !== true || row.outcome?.kind !== (single ? 'scale' : 'choice')
      || typeof row.answer !== 'string' || !row.answer.trim() || row.answer.length > 12000) continue;
    const value = row.outcome.value;
    const position = options.findIndex(option => option === value || (single && String(option) === value));
    if (position === -1) continue;
    votes[position]++;
    replies.push({ mindId: person.id, persona: person.name, discipline: person.discipline, imageUrl: person.imageUrl,
      message: row.answer.trim(), value: single ? value + ' / 5' : value });
  }
  // Only a complete sample is a tally of the displayed answers. Never
  // extrapolate a subset of replies to an entire Audience.
  const complete = sample && replies.length === input.syntheticRosterN && replies.length > 0;
  const distribution = complete ? votes.map(n => n / replies.length) : p;
  if (single) {
    const average = distribution.reduce((sum, n, i) => sum + n * scale[i], 0);
    return { rating: { average, forecast: !complete }, replies };
  }
  return { preferences: shares(distribution), forecast: !complete, replies };
}

export function createFigmaReview({ predict, portrait, now = Date.now }) {
  let active = false;
  const recent = [];
  return async ({ path, req, url, headers, bytes, upstream }) => {
    const get = async path => upstream('/api/v1' + path, { headers });
    if (req.method === 'GET' && path === '/audiences') {
      const offset = Number(url.searchParams.get('offset') || 0);
      if (!Number.isSafeInteger(offset) || offset < 0) throw fail(400, 'Invalid audience offset.');
      return figmaAudiences(upstream, headers, offset);
    }
    const guest = path === '/sample-review';
    if (req.method !== 'POST' || (!guest && path !== '/review')) throw fail(404, 'Not found.');
    const input = JSON.parse((await bytes(req, 6 * 1024 * 1024)).toString('utf8'));
    const preset = checkInput(input, guest);
    while (recent.length && recent[0] <= now() - 60000) recent.shift();
    if (active || recent.length >= 10) throw fail(429, 'Please wait a moment before evaluating again.');
    active = true;
    try {
      if (guest) {
        const guestAudience = presets[preset.id];
        const body = predictionInput(input.images, guestAudience, guestAudience.minds);
        recent.push(now());
        const result = await predict(body);
        return { ...reviewResult(result, body, guestAudience.minds, { sample: true }), audience: preset };
      }
      const { data } = await get('/audiences/' + input.audienceId + '?review=deferred');
      if (!allowed(data) || data.id !== input.audienceId) throw fail(403, 'Choose a team audience you can use.');
      const members = reviewMembers(data);
      if (!members.length) {
        throw fail(409, 'This audience is still getting ready.');
      }
      const start = randomInt(members.length);
      const sample = Array.from({ length: Math.min(3, members.length) }, (_, i) =>
        members[(start + Math.floor(i * members.length / 3)) % members.length]);
      const profiles = await Promise.all(sample.map(async person => {
        let detail;
        try { detail = (await get('/minds/' + person.id)).data; }
        catch (error) {
          // A shared Audience can expose a profile without sharing its editable prompt.
          if (![403, 404].includes(error.status)) throw error;
        }
        if (detail && detail.id !== person.id) throw fail(502, 'Mismatched Mind.');
        const systemPrompt = detail?.systemPrompt || detail?.description
          || (person.cohortProfile?.assignments?.length && person.discipline);
        return { ...person, systemPrompt };
      }));
      const respondents = profiles.filter(person => person.systemPrompt);
      const body = predictionInput(input.images, { ...data, minds: members }, respondents);
      recent.push(now());
      const [result, portraits] = await Promise.all([predict(body), Promise.all(respondents.map(m => portrait(m.profileImageUrl)))]);
      return { ...reviewResult(result, body, respondents.map((person, i) => ({ ...person, imageUrl: portraits[i] }))),
        audience: { id: data.id, name: data.name, mindCount: members.length, updatedAt: data.updatedAt } };
    } finally { active = false; }
  };
}
