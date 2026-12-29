import { FIGMA_AUDIENCES_URL, FIGMA_LOCAL_ORIGIN as origin } from '@minds/creative-review';
import { startPanel } from './figma-selection';

const key = 'minds-local-review-v1';

const connectPrefix = origin + '/connect?ticket=';
const capability = /^[a-zA-Z0-9_-]{43}$/;
let session: string | undefined;

// Keep the ephemeral bridge capability in the plugin VM, out of the iframe,
// clientStorage and the design file. Only these actions have a network path.
async function request(path: string, method: string, body?: string) {
  let response;
  try {
    response = await fetch(origin + path, { method, redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { ...(session && path !== '/sample-review' ? { Authorization: 'Bearer ' + session } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body } : {}) });
  } catch {
    throw new Error('Open Minds-start.command on your Mac and allow Figma to use the local network.');
  }
  const value = await response.json();
  if (!response.ok) return { status: response.status, message: value?.message || 'Minds is unavailable.' };
  return value;
}

startPanel(async (type, text) => {
  if (type === 'authorize' || type === 'authorize-create') {
    session = undefined;
    const value = await request('/sessions', 'POST', JSON.stringify({
      switchAccount: text === 'switch' || undefined, createAudience: type === 'authorize-create' || undefined,
    }));
    if (value.status) return value;
    if (typeof value.connectUrl !== 'string' || !value.connectUrl.startsWith(connectPrefix)
      || !capability.test(value.connectUrl.slice(connectPrefix.length))
      || typeof value.session !== 'string' || !capability.test(value.session)) throw new Error('Invalid local connection.');
    session = value.session;
    figma.openExternal(value.connectUrl);
    return true;
  }
  if (type === 'session') return request('/session', 'GET');
  if (type === 'open-audiences' && session) {
    figma.openExternal(FIGMA_AUDIENCES_URL);
    return true;
  }
  if (type === 'audiences' && text && /^\d+$/.test(text)) return request('/audiences?offset=' + text, 'GET');
  if (type === 'review' && text) return request('/review', 'POST', text);
  if (type === 'sample-review' && text) return request('/sample-review', 'POST', text);
  if (type === 'disconnect') {
    try { return await request('/session', 'DELETE'); } finally { session = undefined; }
  }
  if (type === 'forget') return figma.clientStorage.deleteAsync(key);
  if (type === 'restore') {
    const saved = await figma.clientStorage.getAsync(key);
    if (saved?.expires > Date.now()) return saved;
    if (saved) await figma.clientStorage.deleteAsync(key);
    return null;
  }
  if (type === 'remember' && text && text.length <= 2400000) {
    await figma.clientStorage.setAsync(key, { ...JSON.parse(text), expires: Date.now() + 86400000 });
    return true;
  }
  throw new Error('Unsupported local review action.');
}, false);
