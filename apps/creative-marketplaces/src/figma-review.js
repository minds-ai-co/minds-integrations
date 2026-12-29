import { digest } from 'ohash/crypto';
import { ref } from 'vue';
import { FIGMA_GUEST_AUDIENCES as presets } from '@minds/creative-review';
import { createFigmaSelection } from './figma-study.js';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const usable = row => row.mindCount > 0 && row.ready !== false;
const fingerprint = frames => digest(JSON.stringify(frames.map(frame => [frame.nodeId, frame.preview])));

export function createLocalReview({ host, wait = pause, portraits = {}, split = async preview => [preview] }) {
  const { state, readSelection: readFrames, chooseAudience: choose } = createFigmaSelection(host, presets);
  const connecting = ref(false);
  const refreshing = ref(false);
  const creating = ref(false);
  let account, saved, next;
  let switchAccount = false;

  async function call(type, text) {
    const value = await host(type, text);
    if (value.status) throw Object.assign(new Error(value.message), { status: value.status });
    return value;
  }
  function clear() {
    account = saved = next = undefined;
    creating.value = false;
    Object.assign(state, { connected: false, review: null, audienceId: presets[0].id, audiences: presets, total: presets.length });
  }
  async function run(task) {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    try { await task(); }
    catch (error) {
      if (error.status === 401 && state.connected) clear();
      state.error = error.message;
    } finally { state.busy = false; state.progress = ''; }
  }
  function restore() {
    if (!saved || !state.connected || creating.value || state.review || !state.frames.length || saved.expires <= Date.now()) return;
    const audience = state.audiences.find(item => item.id === state.audienceId);
    if (!audience || audience.id !== saved.result.audience.id || !audience.updatedAt
      || audience.updatedAt !== saved.result.audience.updatedAt || fingerprint(state.frames) !== saved.frames) return;
    state.review = { ...saved.result, frames: state.frames };
  }
  async function readSelection() {
    await readFrames();
    if (!state.busy) {
      if (state.review && state.review.frames !== state.frames) state.review = null;
      restore();
    }
  }
  function showAudiences(page, append = false) {
    const items = append ? [...state.audiences, ...page.audiences] : page.audiences;
    next = page.next;
    state.audiences = items;
    state.total = items.length + Number(next !== null);
    const previous = items.find(a => a.id === saved?.result?.audience.id && usable(a));
    if (!items.some(a => a.id === state.audienceId && usable(a))) state.audienceId = previous?.id || items.find(usable)?.id || '';
    restore();
  }
  async function refreshAudiences() {
    if (!state.connected || (state.audienceId && !creating.value) || state.busy || refreshing.value) return;
    // Keep Disconnect available while the browser is creating the first Audience.
    const current = account;
    refreshing.value = true;
    try {
      const page = await call('audiences', '0');
      if (account !== current || state.busy || (state.audienceId && !creating.value)) return;
      if (creating.value) {
        const added = page.audiences.find(item => usable(item) && !state.audiences.some(old => old.id === item.id && usable(old)));
        if (added) {
          creating.value = false;
          state.audienceId = added.id;
        }
      }
      state.error = '';
      showAudiences(page);
    } catch (error) {
      if (account !== current || state.busy) return;
      if (error.status === 401) clear();
      state.error = error.message;
    } finally { refreshing.value = false; }
  }
  function connect(createAudience) {
    if (state.connected) return;
    return run(async () => {
      connecting.value = true;
      state.progress = 'Sign in or register in your browser.';
      try {
        await call(createAudience ? 'authorize-create' : 'authorize', switchAccount ? 'switch' : undefined);
        for (let attempt = 0; attempt < 300 && connecting.value; attempt++) {
          const status = await call('session');
          if (!connecting.value) return;
          if (status.connected && status.account?.key) {
            state.progress = 'Loading audiences…';
            const page = status.firstPage ?? await call('audiences', '0');
            const previous = await host('restore').catch(() => null);
            if (!connecting.value) return;
            account = status.account;
            saved = previous?.account === account.key ? previous : undefined;
            state.connected = true;
            creating.value = createAudience;
            switchAccount = false;
            // Keep the sample result readable. Only another click evaluates with the new Audience.
            showAudiences(page);
            return;
          }
          await wait(1800);
        }
        if (connecting.value) throw new Error('Connection expired. Sign in again.');
      } finally {
        connecting.value = false;
        if (!state.connected) {
          await host('disconnect').catch(() => {});
          if (state.review && state.review.frames !== state.frames) state.review = null;
        }
      }
    });
  }
  function evaluate() {
    const sample = state.connected && state.review?.sample ? state.review : null;
    if (!state.audienceId || !state.frames.length || (state.review && !sample)) return;
    return run(async () => {
      creating.value = false;
      const frames = state.frames;
      const audience = state.audiences.find(a => a.id === state.audienceId);
      const signature = fingerprint(frames);
      // A user can edit a selected frame without triggering selectionchange.
      // Only transmit the previews for which the user actually clicked.
      const current = await host('selection');
      if (frames !== state.frames || signature !== fingerprint(current)) {
        await readFrames();
        throw new Error('The selection changed. Review the updated preview before evaluating.');
      }
      state.review = { frames, audience };
      state.progress = frames.length === 1 ? 'Evaluating design…' : 'Comparing designs…';
      try {
        const images = await Promise.all(frames.map(async f => (await split(f.preview)).map(part => part.split(',')[1])));
        const result = state.connected
          ? await call('review', JSON.stringify({ audienceId: audience.id, images }))
          : await call('sample-review', JSON.stringify({ presetId: audience.id, images }));
        if (frames !== state.frames) { state.review = null; return; }
        if (!state.connected) {
          // A guest result lives only in this open panel, never in the account cache.
          const replies = result.replies.map(r => ({ ...r, imageUrl: portraits[r.mindId] }));
          state.review = { ...result, replies, frames, sample: true };
          return;
        }
        state.review = { ...result, frames };
        saved = { account: account.key, frames: signature, result, expires: Date.now() + 86400000 };
        await host('remember', JSON.stringify(saved)).catch(() => {
          state.error = 'This review is available only until you close the plugin.';
        });
        if (frames !== state.frames) state.review = null;
      } catch (error) {
        state.review = frames === state.frames ? sample : null;
        if (state.connected && error.status === 409) {
          audience.ready = false;
          showAudiences({ audiences: state.audiences, next });
          if (!state.audienceId) return;
        }
        throw error;
      }
    });
  }
  function disconnect() {
    return run(async () => {
      try { await call('disconnect'); }
      finally { clear(); switchAccount = true; await host('forget'); }
    });
  }
  return { localReview: true, state, disconnect, readSelection, evaluate, refreshAudiences,
    connect: () => connect(false),
    createAudience: () => connect(true),
    get creating() { return creating.value; },
    get refreshing() { return refreshing.value; },
    openAudiences: () => state.connected && run(() => host('open-audiences')),
    get connecting() { return connecting.value; },
    cancelConnect() { connecting.value = false; },
    chooseAudience(id) {
      if (state.busy || state.audienceId === id || !state.audiences.some(item => item.id === id && usable(item))) return;
      creating.value = false;
      state.review = null;
      state.error = '';
      choose(id);
      restore();
    },
    moreAudiences: () => state.connected && next !== null && run(async () => {
      creating.value = false;
      showAudiences(await call('audiences', String(next)), true);
    }),
    reset() { state.review = null; state.error = ''; } };
}
