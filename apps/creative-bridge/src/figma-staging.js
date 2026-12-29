import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { parseEnv } from 'node:util';
import { FIGMA_LOCAL_ORIGIN } from '@minds/creative-review';
import { createBridge } from './bridge.js';
import { createFigmaReview } from './figma-review.js';
import { boundedIngress } from './ingress.js';

const staging = 'https://staging.getminds.ai';
const mosaic = 'https://mosaic-staging.getminds.ai';

// The Tower's webapp checkout can lag behind a staging rollout. Obtain the
// approved deployment independently of the server whose replies we verify.
export function towerStagingServices() {
  const read = file => parseEnv(readFileSync(file, 'utf8'));
  const env = read(homedir() + '/Projects/training/.env');
  const access = process.env.CF_ACCESS_CLIENT_SECRET ? process.env : read('/etc/cf-access-minds-tower.env');
  const deployment = execFileSync('gh', [
    'variable', 'get', 'MOSAIC_STAGING_DEPLOYMENT', '--env', 'staging', '--repo', 'minds-ai-co/webapp',
  ], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  return stagingServices({
    MOSAIC_STAGING_DEPLOYMENT: deployment, MOSAIC_ROUTER_CF_ACCESS: env.MOSAIC_ROUTER_CF_ACCESS,
    SUPABASE_URL: env.SUPABASE_URL,
    CF_ACCESS_CLIENT_ID: access.CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET: access.CF_ACCESS_CLIENT_SECRET,
  });
}

async function readBounded(response, limit) {
  const buffers = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('Oversized response');
    buffers.push(chunk);
  }
  return Buffer.concat(buffers);
}

// Exact origins, no redirects and different credentials for each upstream.
// The only writes outside the inference call are the OAuth handshake and revoke.
export function stagingServices(config, request = fetch) {
  const { CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret, MOSAIC_STAGING_DEPLOYMENT: deployment } = config;
  const { api_key: key } = JSON.parse(config.MOSAIC_ROUTER_CF_ACCESS || '{}');
  if (!id || !secret || !key || !/^do-fra1-staging-[a-f0-9]{12}$/.test(deployment)) throw new Error('Missing local staging configuration');
  const storage = new URL(config.SUPABASE_URL).origin;
  async function webapp(address, options) {
    const url = new URL(address);
    const allowed = options.method === 'POST' ? /^\/oauth\/(register|token|revoke)$/.test(url.pathname)
      : !options.method && /^\/api\/v1\/(auth\/me|audiences(?:\/[a-f0-9-]{36})?|minds\/[a-f0-9-]{36})$/i.test(url.pathname);
    if (!allowed || url.origin !== staging) throw new Error('Unexpected request');
    return request(url, { ...options, redirect: 'error', headers: { ...options.headers,
      'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } });
  }
  async function forecast(body) {
    const payload = body && JSON.stringify(body);
    if (payload && Buffer.byteLength(payload) > 8 * 1024 * 1024) throw new Error('Oversized forecast');
    const response = await request(mosaic + (body ? '/v1/predict' : '/v1/capabilities'), {
      redirect: 'error', signal: AbortSignal.timeout(body ? 100000 : 10000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: payload } : {}),
    });
    if (response.headers.get('x-mosaic-deployment') !== deployment) throw new Error('Mosaic staging pairing has changed');
    if (response.status === 429) throw Object.assign(new Error('Mosaic is busy. Please wait a moment.'), { status: 429 });
    if (!response.ok) throw new Error('Mosaic staging unavailable');
    return JSON.parse((await readBounded(response, 262144)).toString('utf8'));
  }
  async function portrait(value) {
    // Only the signed portrait returned by the authenticated Audience API.
    // Never pass that private URL, app headers or a storage credential to Figma.
    if (!value) return;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.origin !== storage || !url.searchParams.has('token')
        || !url.pathname.startsWith('/storage/v1/object/sign/uploads/generated-images/')) return;
      const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(4500) });
      const type = response.headers.get('content-type')?.split(';')[0];
      if (!response.ok || !['image/png', 'image/jpeg', 'image/webp'].includes(type)) return;
      return 'data:' + type + ';base64,' + (await readBounded(response, 512 * 1024)).toString('base64');
    } catch { return undefined; } // Identity provides its normal fallback.
  }
  return { webapp, forecast, portrait };
}

export function previewHandler({ webapp, forecast, portrait }) {
  return boundedIngress(createBridge({
    publicUrl: FIGMA_LOCAL_ORIGIN, allowedOrigins: ['null', 'https://www.figma.com'], capacity: 20,
    request: webapp, figmaPreview: createFigmaReview({ predict: forecast, portrait }),
  }));
}
