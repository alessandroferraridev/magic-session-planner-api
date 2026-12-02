// Checks the device E2E server end to end: start → test ID token → exchange
// → authenticated /v1/me. Usage: E2E_API_URL=http://localhost:3000 node test/e2e-server/smoke.mjs
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const base = process.env.E2E_API_URL ?? 'http://localhost:3000';
const post = async (path, body, token) => {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path} → ${response.status}`);
  return response.json();
};

const verifier = randomBytes(32).toString('base64url');
const installationId = randomUUID();
const start = await post('/v1/auth/google/start', {
  installationId,
  platform: 'android',
  codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
});
const { idToken } = await post('/v1/e2e/google-id-token', {
  nonce: start.nonce,
  subject: `smoke-${installationId}`,
});
const tokens = await post('/v1/auth/google/exchange', {
  transactionId: start.transactionId,
  codeVerifier: verifier,
  installationId,
  idToken,
});
const me = await fetch(`${base}/v1/me`, {
  headers: { Authorization: `Bearer ${tokens.accessToken}` },
});
if (me.status !== 200) throw new Error(`/v1/me → ${me.status}`);
const meBody = await me.json();
// Onboard, then save a venue through the fixture geocoder.
const patch = await fetch(`${base}/v1/me`, {
  method: 'PATCH',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${tokens.accessToken}`,
  },
  body: JSON.stringify({
    displayName: 'Smoke',
    adultDeclaration: true,
    acceptPolicyVersion: meBody.currentPolicyVersion,
  }),
});
if (patch.status !== 200) throw new Error(`PATCH /v1/me → ${patch.status}`);
const venue = await post(
  '/v1/venues',
  {
    name: 'Smoke venue',
    category: 'public_space',
    address: 'Via Roma 1, 20121 Milan, Italy',
    latitude: 45.4701,
    longitude: 9.1872,
  },
  tokens.accessToken,
);
if (venue.city?.name !== 'Milan') throw new Error('venue city not resolved');
// Host a four-player Commander table: the playing host leaves three seats.
const auth = { Authorization: `Bearer ${tokens.accessToken}` };
const catalogue = await (
  await fetch(`${base}/v1/formats`, { headers: auth })
).json();
const hex = Date.now().toString(16).padStart(12, '0');
const key = `${hex.slice(0, 8)}-${hex.slice(8)}-7${randomBytes(2).toString('hex').slice(1)}-8${randomBytes(2).toString('hex').slice(1)}-${randomBytes(6).toString('hex')}`;
const hour = 3_600_000;
const created = await fetch(`${base}/v1/sessions`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Idempotency-Key': key,
    ...auth,
  },
  body: JSON.stringify({
    venueId: venue.id,
    title: 'Smoke Commander night',
    playLanguage: 'it',
    startsAt: new Date(Date.now() + 48 * hour).toISOString(),
    endsAt: new Date(Date.now() + 52 * hour).toISOString(),
    capacity: 4,
    formatSelection: {
      formatCode: 'commander',
      formatRevision: catalogue.revision,
      profileCode: 'commander-multiplayer',
      schemaVersion: catalogue.schemaVersion,
      medium: 'paper',
      playIntent: 'casual',
      gamePlan: {
        mode: 'single-game',
        structure: 'free-for-all',
        playersPerGame: 4,
      },
      settings: {
        commander: { bracketRevision: catalogue.revision, targetBracket: 2 },
      },
      logistics: { deckSupply: 'bring-own', proxyPolicy: 'by-agreement' },
    },
  }),
});
if (created.status !== 201)
  throw new Error(`POST /v1/sessions → ${created.status}`);
const draft = await created.json();
const published = await post(
  `/v1/sessions/${draft.id}/publish`,
  { expectedVersion: draft.version },
  tokens.accessToken,
);
if (published.lifecycle !== 'published' || published.availableSeats !== 3)
  throw new Error('session not published with three open seats');
// A token for another nonce must be rejected by the real verifier.
const again = await post('/v1/auth/google/start', {
  installationId,
  platform: 'android',
  codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
});
const wrong = await fetch(`${base}/v1/auth/google/exchange`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    transactionId: again.transactionId,
    codeVerifier: verifier,
    installationId,
    idToken,
  }),
});
if (wrong.status !== 401) throw new Error(`nonce mismatch → ${wrong.status}`);
console.log('E2E server smoke passed');
