import { createHash, randomBytes } from 'node:crypto';
import { nativeStudyRoute } from './native-study.js';
import { importCanvaPdf } from './canva-export.js';
import { FIGMA_AUDIENCES_URL, FIGMA_LOCAL_ORIGIN, MINDS_ORIGIN, previewBody, studyPath } from '@minds/creative-review';
import { figmaAudiences } from './figma-audiences.js';

const random = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const fail = (status, message) => Object.assign(new Error(message), { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Minds answers a planning request that is still running with a 202 receipt.
// The bridge keeps observing that receipt until the saved draft exists.
const PLAN_PROTOCOL = { header: 'X-Minds-Study-Plan-Protocol', version: '1', operation: 'X-Minds-Study-Plan-Operation-Id' };
const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value)); };
async function bytes(req, max) {
  const chunks = []; let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > max) throw fail(413, 'Selected material is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Ephemeral OAuth gateway. Restart disconnects clients; there is no token file. */
export function createBridge({ publicUrl, figmaPreview, allowedOrigins, clientId, request = fetch, now = Date.now, capacity = 1000, previewConcurrency = 8, planPollMs = 1500, planDeadlineMs = 10 * 60 * 1000 }) {
  const base = new URL(publicUrl);
  // Only the separate local entry point supplies this adapter. A plugin
  // request can never opt into it or change the issuer or granted scopes.
  const issuer = figmaPreview ? 'https://staging.getminds.ai' : MINDS_ORIGIN;
  if (figmaPreview && base.origin !== FIGMA_LOCAL_ORIGIN) throw new Error('Local preview requires the Figma development origin');
  if (base.search || base.hash || base.username || base.password || !(base.protocol === 'https:' || (base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname)))) throw new Error('Invalid public gateway URL');
  if (!Array.isArray(allowedOrigins) || !allowedOrigins.length || allowedOrigins.includes('*')) throw new Error('Configure exact adapter origins');
  const prefix = base.pathname.replace(/\/$/, '');
  const callback = `${publicUrl.replace(/\/$/, '')}/callback`;
  const sessions = new Map(), tickets = new Map(), states = new Map();
  const expiry = 60 * 60 * 1000;
  let registered = clientId;
  let registering;
  let pendingPreviews = 0;
  // Approved material waits here only until Minds imports it through v1.
  const materials = new Map();
  function prune() {
    for (const map of [sessions, tickets, states, materials]) for (const [key, value] of map) if (value.expiresAt <= now()) map.delete(key);
  }
  async function upstreamResponse(path, options = {}) {
    const response = await request(`${issuer}${path}`, { ...options, redirect: 'error', signal: AbortSignal.timeout(85000) });
    if (!response.ok) {
      // Do not pass provider errors through: they can contain URLs/tokens/material.
      const messages = {
        400: 'Minds could not accept this request. Check the question and selected Audiences.',
        401: 'Reconnect your Minds account.',
        403: 'Your Minds account does not have permission for this request.',
        404: 'This saved Study or research run is no longer available.',
        409: 'This request needs attention. Check the saved research and Figma comments connection before retrying.',
        422: 'Minds could not use this design or research request.',
        429: 'Minds is busy. Try again shortly.',
      };
      throw fail(messages[response.status] ? response.status : 502, messages[response.status] || 'Minds could not complete this request.');
    }
    return { status: response.status, value: await response.json() };
  }
  async function upstream(path, options = {}) {
    return (await upstreamResponse(path, options)).value;
  }
  // Observes one accepted planning operation; retries reuse the same identifiers.
  async function prepareDraft(target, body, key, authorization) {
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': key, [PLAN_PROTOCOL.header]: PLAN_PROTOCOL.version };
    const stop = now() + planDeadlineMs;
    for (;;) {
      const { status, value } = await upstreamResponse(target, { method: 'POST', headers: { ...(await authorization()), ...headers }, body });
      const data = value?.data;
      if (status !== 202) {
        if (!data?.draftPlanId) throw fail(502, 'Minds did not return a saved draft. Try again.');
        return value;
      }
      if (data?.status === 'pending' && data.accepted === true && data.requestId === key && UUID.test(data.operationId || '')) {
        if (headers[PLAN_PROTOCOL.operation] && headers[PLAN_PROTOCOL.operation] !== data.operationId) throw fail(502, 'Minds returned a different planning operation.');
        headers[PLAN_PROTOCOL.operation] = data.operationId;
      } else if (data?.status !== 'capability-wait' || data.accepted !== false) {
        throw fail(502, 'Minds returned an invalid planning receipt.');
      }
      if (now() >= stop) throw fail(504, 'Draft preparation is taking longer. Retry the same request to check its saved result.');
      await new Promise(resolve => setTimeout(resolve, planPollMs));
    }
  }
  // OAuth grants may call only /api/v1, so approved bytes are imported by Minds
  // from a one-time, unguessable bridge URL instead of the internal upload API.
  async function importMaterial(authorization, bytes, type, name) {
    if (materials.size >= 100) throw fail(429, 'Minds is busy. Try again shortly.');
    const token = random();
    materials.set(digest(token), { bytes, type, expiresAt: now() + 5 * 60 * 1000 });
    try {
      const value = await upstream('/api/v1/uploads/import', { method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: [{ url: `${publicUrl.replace(/\/$/, '')}/material/${token}`, name, type }] }) });
      const file = value?.data?.files?.[0];
      if (typeof file?.url !== 'string' || !file.url.startsWith('/api/uploads/chat/')) throw fail(502, 'Minds could not store the selected material.');
      return { url: file.url, path: file.path };
    } finally { materials.delete(digest(token)); }
  }
  async function account(accessToken) {
    try {
      const me = await upstream('/api/v1/auth/me', { headers: { Authorization: `Bearer ${accessToken}` } });
      if (figmaPreview) return UUID.test(me?.id) ? { key: digest(me.id) } : undefined;
      const email = typeof me?.email === 'string' ? me.email.slice(0, 320) : undefined;
      const name = typeof me?.name === 'string' ? me.name.slice(0, 200) : undefined;
      return email || name ? { ...(email ? { email } : {}), ...(name ? { name } : {}) } : undefined;
    } catch { return undefined; }
  }
  async function register() {
    if (registered) return registered;
    if (!registering) registering = upstream('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      ...(figmaPreview ? { client_name: 'Minds for Figma (local)', scope: 'openid sparks:read' } : { client_name: 'Minds Creative Review' }), redirect_uris: [callback], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
    }) }).then(value => {
      if (!value.client_id) throw fail(503, 'Minds connection is unavailable.');
      registered = value.client_id; return registered;
    }).finally(() => { registering = null; });
    return registering;
  }
  async function exchange(fields) {
    const token = await upstream('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
    if (!token.access_token) throw fail(502, 'Minds connection is unavailable.');
    return { accessToken: token.access_token, refreshToken: token.refresh_token, tokenExpiresAt: now() + (Number(token.expires_in) || 3600) * 1000 };
  }
  async function access(session) {
    if (!session.accessToken) throw fail(401, 'Connect your Minds account first.');
    if (session.tokenExpiresAt > now() + 60000) return session.accessToken;
    if (!session.refreshToken) throw fail(401, 'Reconnect your Minds account.');
    // One rotation per session even when panel requests arrive together.
    if (!session.refreshing) session.refreshing = exchange({ grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: registered }).then(value => {
      const refreshToken = value.refreshToken || session.refreshToken;
      Object.assign(session, value, { refreshToken });
    }).finally(() => { session.refreshing = null; });
    await session.refreshing;
    return session.accessToken;
  }
  const cookiePath = prefix || '/';
  const cookieName = 'minds_creative_oauth';
  const cookieFlags = `${base.protocol === 'https:' ? 'Secure; ' : ''}HttpOnly; SameSite=Lax; Path=${cookiePath}; Max-Age=600`;
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    try {
      prune();
      const url = new URL(req.url || '/', publicUrl);
      if (prefix && !url.pathname.startsWith(`${prefix}/`)) throw fail(404, 'Not found.');
      const path = url.pathname.slice(prefix.length);
      const origin = req.headers.origin;
      if (figmaPreview && (req.headers.host !== base.host || url.origin !== base.origin)) throw fail(403, 'Invalid local address.');
      if (origin) {
        if (figmaPreview) res.setHeader('Access-Control-Allow-Private-Network', 'true');
        if (!allowedOrigins.includes(origin)) throw fail(403, 'This app origin is not enabled.');
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Creative-Name');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      }
      if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
      if (path === '/health' && req.method === 'GET') { json(res, 200, { status: 'ok' }); return; }
      if (!figmaPreview && path.startsWith('/material/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const item = materials.get(digest(path.slice('/material/'.length)));
        if (!item) throw fail(404, 'Not found.');
        res.writeHead(200, { 'Content-Type': item.type, 'Content-Length': String(item.bytes.length) }).end(req.method === 'HEAD' ? undefined : item.bytes); return;
      }
      if (path === '/sessions' && req.method === 'POST') {
        if (!origin) throw fail(403, 'Open this from an enabled creative app.');
        if (sessions.size >= capacity) throw fail(429, 'Too many connections. Try again later.');
        const data = await bytes(req, 1024);
        const input = data.length ? JSON.parse(data.toString('utf8')) : {};
        const flags = figmaPreview ? ['switchAccount', 'createAudience'] : ['nativeStudy', 'switchAccount'];
        if (!input || typeof input !== 'object' || Array.isArray(input)
          || Object.entries(input).some(([key, value]) => !flags.includes(key) || value !== true)) throw fail(400, 'Invalid connection request.');
        const capability = random(), ticket = random();
        const key = digest(capability);
        sessions.set(key, { expiresAt: now() + expiry, origin, nativeStudy: input.nativeStudy === true, switchAccount: input.switchAccount === true,
          createAudience: input.createAudience === true, previews: new Map() });
        tickets.set(digest(ticket), { key, expiresAt: now() + 600000 });
        json(res, 201, { session: capability, connectUrl: `${publicUrl.replace(/\/$/, '')}/connect?ticket=${ticket}` }); return;
      }
      if (path === '/connect' && req.method === 'GET') {
        const ticketKey = digest(url.searchParams.get('ticket') || '');
        const ticket = tickets.get(ticketKey); tickets.delete(ticketKey);
        if (!ticket || !sessions.has(ticket.key)) throw fail(400, 'Connection link expired. Reconnect from your app.');
        const id = await register();
        const state = random(), verifier = random(), cookie = random();
        states.set(digest(state), { key: ticket.key, verifier, cookie: digest(cookie), expiresAt: now() + 600000 });
        res.setHeader('Set-Cookie', `${cookieName}=${cookie}; ${cookieFlags}`);
        const params = new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: callback,
          scope: figmaPreview ? 'openid sparks:read' : sessions.get(ticket.key).nativeStudy ? 'openid email profile sparks:read flows:read flows:write' : 'openid email profile flows:read flows:write', state, code_challenge: digest(verifier), code_challenge_method: 'S256', resource: `${issuer}/mcp`,
          // After Disconnect the person chooses the account again instead of reusing the browser's session.
          ...(sessions.get(ticket.key).switchAccount ? { prompt: 'login' } : {}) });
        res.writeHead(302, { Location: `${issuer}/oauth/authorize?${params}` }).end(); return;
      }
      if (path === '/callback' && req.method === 'GET') {
        const stateKey = digest(url.searchParams.get('state') || '');
        const state = states.get(stateKey);
        const cookie = req.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) || '';
        if (!state || state.cookie !== digest(cookie)) throw fail(400, 'Invalid or expired authorization.');
        states.delete(stateKey);
        const session = sessions.get(state.key);
        if (!session) throw fail(400, 'Connection expired.');
        if (url.searchParams.has('error') || !url.searchParams.get('code')) {
          if (figmaPreview) {
            session.denied = true;
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Connection canceled. Return to Figma.');
            return;
          }
          throw fail(400, 'Minds connection was not approved.');
        }
        const token = await exchange({ grant_type: 'authorization_code', code: url.searchParams.get('code'), client_id: registered,
          redirect_uri: callback, code_verifier: state.verifier, resource: `${issuer}/mcp` }).catch(error => {
          if (figmaPreview) sessions.delete(state.key);
          throw error;
        });
        // Disconnect during exchange must not resurrect a removed session.
        if (!sessions.has(state.key)) throw fail(400, 'Connection was disconnected.');
        const [identity, firstPage] = await Promise.all([
          account(token.accessToken),
          figmaPreview ? figmaAudiences(upstream, { Authorization: 'Bearer ' + token.accessToken }).catch(() => undefined) : undefined,
        ]);
        if (!sessions.has(state.key)) throw fail(400, 'Connection was disconnected.');
        if (figmaPreview && !identity) {
          sessions.delete(state.key);
          throw fail(401, 'Sign in to Minds on staging again.');
        }
        Object.assign(session, token, { account: identity, firstPage });
        res.setHeader('Set-Cookie', `${cookieName}=; ${cookieFlags.replace('Max-Age=600', 'Max-Age=0')}`);
        // Continue in the same browser tab. No frame or OAuth data in the link.
        if (figmaPreview && (session.createAudience || (firstPage && !firstPage.audiences.length))) {
          res.writeHead(303, { Location: FIGMA_AUDIENCES_URL }).end(); return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(figmaPreview ? 'Minds connected. Return to Figma.' : 'Minds connected. Return to your creative app and select Refresh Studies.'); return;
      }
      // Only the private Figma launcher offers a sample. It has no webapp
      // client, session, or access to the caller's account.
      if (figmaPreview && path === '/sample-review' && req.method === 'POST') {
        if (!origin || req.headers.authorization || req.headers['content-type']?.split(';')[0] !== 'application/json') {
          throw fail(403, 'Use the local Figma sample.');
        }
        json(res, 200, await figmaPreview({ path, req, bytes }));
        return;
      }
      const raw = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
      const key = digest(raw || ''); const session = sessions.get(key);
      if (!session) throw fail(401, 'Reconnect your Minds account.');
      if (origin !== session.origin) throw fail(403, 'Connection belongs to another app origin.');
      if (path === '/session' && req.method === 'GET') {
        if (session.denied) throw fail(403, 'Connection canceled. You can keep using the preset audiences.');
        json(res, 200, { connected: !!session.accessToken, ...(session.accessToken && session.account ? { account: session.account } : {}),
          ...(session.firstPage && { firstPage: session.firstPage }) });
        delete session.firstPage;
        return;
      }
      if (path === '/session' && req.method === 'DELETE') {
        sessions.delete(key);
        for (const map of [tickets, states]) for (const [entryKey, value] of map) if (value.key === key) map.delete(entryKey);
        if (session.accessToken) await upstream('/oauth/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: session.refreshToken || session.accessToken, client_id: registered }) }).catch(() => undefined);
        json(res, 200, { connected: false }); return;
      }
      const headers = { Authorization: `Bearer ${await access(session)}` };
      if (figmaPreview) {
        json(res, 200, await figmaPreview({ path, req, url, headers, bytes, upstream }));
        return;
      }
      const native = await nativeStudyRoute({ path, req, url, headers, bytes, upstream });
      if (native) { json(res, 200, native.value); return; }
      if (path === '/studies' && req.method === 'GET') {
        json(res, 200, await upstream('/api/v1/studies?limit=100&offset=0', { headers })); return;
      }
      if (path === '/summary' && req.method === 'GET') {
        json(res, 200, await upstream(studyPath(url.searchParams.get('studyId'), '/summary'), { headers })); return;
      }
      if (path === '/run' && req.method === 'GET') {
        const studyId = url.searchParams.get('studyId');
        const draftPlanId = url.searchParams.get('draftPlanId');
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(draftPlanId || '')) throw fail(400, 'Choose a saved research draft.');
        // Loading proves draft ownership and resolves its durable run identity.
        // This preview mode reads only; the gateway still has no execution endpoint.
        const preview = await upstream(studyPath(studyId, '/research-plans/preview'), {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ loadLatest: true, draftPlanId }),
        });
        const draft = preview.data;
        if (draft?.draftPlanId !== draftPlanId) throw fail(502, 'Invalid saved draft.');
        if (draft.draftStatus !== 'confirmed') { json(res, 200, { data: { status: 'not_started', draftPlanId, runId: draftPlanId } }); return; }
        const runId = draft.runId || draftPlanId;
        if (!/^[0-9a-f-]{36}$/i.test(runId)) throw fail(502, 'Invalid research run.');
        const result = await upstream(studyPath(studyId, `/research-runs/${encodeURIComponent(runId)}`), { headers });
        if (result.data?.runId !== runId) throw fail(502, 'Invalid research run.');
        json(res, 200, { data: { ...result.data, draftPlanId } }); return;
      }
      if (path === '/upload' && req.method === 'POST') {
        const type = req.headers['content-type'];
        const signature = { 'image/png': [137, 80, 78, 71, 13, 10, 26, 10], 'image/jpeg': [255, 216, 255] }[type];
        if (!signature) throw fail(400, 'Export your selected artwork as PNG or JPEG.');
        const data = await bytes(req, 25 * 1024 * 1024);
        if (!data.subarray(0, signature.length).equals(Buffer.from(signature))) throw fail(400, 'Selected artwork is not a readable image.');
        const name = decodeURIComponent(req.headers['x-creative-name'] || 'creative.png').replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(0, 180) || 'creative.png';
        json(res, 200, await importMaterial(headers, data, type, name)); return;
      }
      if (path === '/preview' && req.method === 'GET') {
        const job = session.previews.get(url.searchParams.get('requestId'));
        if (!job || job.studyId !== url.searchParams.get('studyId')) throw fail(404, 'Draft request not found. Retry from your app.');
        if (job.error) throw job.error;
        json(res, job.result ? 200 : 202, job.result || { pending: true }); return;
      }
      if (path === '/preview' && req.method === 'POST') {
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || !/^[\w-]{1,128}$/.test(key)) throw fail(400, 'Missing preview request identifier.');
        const input = JSON.parse((await bytes(req, 1024 * 1024)).toString('utf8'));
        let body, target;
        try { body = previewBody(input); target = studyPath(input.studyId, '/research-plans/preview'); }
        catch { throw fail(400, 'Choose a Study, a supported language and readable material, then describe what you want to learn.'); }
        const fingerprint = JSON.stringify({ target, body });
        let job = session.previews.get(key);
        if (job && job.fingerprint !== fingerprint) throw fail(409, 'Use a new request identifier for changed material.');
        if (job?.error) { session.previews.delete(key); throw job.error; }
        if (!job) {
          if (pendingPreviews >= previewConcurrency) throw fail(429, 'Minds is busy. Try again shortly.');
          if (session.previews.size >= 20) throw fail(429, 'Reconnect after completing your draft requests.');
          job = { studyId: input.studyId, fingerprint };
          session.previews.set(key, job);
          // Planning continues independently of the platform's short HTTP ingress timeout.
          const pending = job;
          pendingPreviews++;
          void importCanvaPdf(body, { request, upload: (bytes, type, name) => importMaterial(headers, bytes, type, name) })
            .then(prepared => prepareDraft(target, JSON.stringify(prepared), key, async () => ({ Authorization: `Bearer ${await access(session)}` }))).then(result => { pending.result = result; }, error => { pending.error = error; }).finally(() => { pendingPreviews--; });
        }
        if (job.error) throw job.error;
        json(res, job.result ? 200 : 202, job.result || { pending: true }); return;
      }
      throw fail(404, 'Not found.');
    } catch (error) {
      const status = error.status || (error instanceof SyntaxError || error instanceof URIError ? 400 : 500);
      json(res, status, { message: error instanceof SyntaxError || error instanceof URIError ? 'Invalid request.' : status < 500 ? error.message : 'Creative review is temporarily unavailable.' });
    }
  };
}
