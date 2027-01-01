import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const database = 'http://127.0.0.1:55121';
const oauthUrl = 'http://127.0.0.1:55126';
const apiUrl = 'http://127.0.0.1:55127';
const appOrigin = 'http://127.0.0.1:55130';
const { ANON_KEY, SERVICE_ROLE_KEY } = process.env;
assert.ok(ANON_KEY && SERVICE_ROLE_KEY, 'Local Supabase credentials are required');

const authOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(database, SERVICE_ROLE_KEY, authOptions);
const users = [];

async function createSession() {
  const email = `fc12-google-${randomUUID()}@example.test`;
  const password = randomUUID();
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assert.equal(error, null);
  users.push(data.user.id);
  const client = createClient(database, ANON_KEY, authOptions);
  const result = await client.auth.signInWithPassword({ email, password });
  assert.equal(result.error, null);
  return result.data.session;
}

function request(url, session, body) {
  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: appOrigin,
      apikey: ANON_KEY,
      ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function check(url, session, body, status) {
  const response = await request(url, session, body);
  assert.equal(response.status, status);
  return response.json();
}

try {
  for (const url of [oauthUrl, apiUrl]) {
    const preflight = await fetch(url, { method: 'OPTIONS', headers: { Origin: appOrigin } });
    assert.equal(preflight.headers.get('access-control-allow-origin'), appOrigin);
    const other = await fetch(url, { method: 'OPTIONS', headers: { Origin: 'https://another.example.test' } });
    assert.notEqual(other.headers.get('access-control-allow-origin'), 'https://another.example.test');
  }
  console.log('PASS configured app URL path is removed from both Edge CORS headers');

  const owner = await createSession();
  const other = await createSession();
  await check(oauthUrl, null, { action: 'status' }, 401);
  await check(apiUrl, null, { url: 'https://sheets.googleapis.com/v4/spreadsheets' }, 401);
  const { error: seedError } = await admin.from('google_refresh_tokens').insert({
    user_id: owner.user.id, refresh_token: 'synthetic-legacy-fixture',
  });
  assert.equal(seedError, null);
  assert.equal((await check(oauthUrl, owner, { action: 'status' }, 200)).connected, true);
  assert.equal((await check(oauthUrl, other, { action: 'status' }, 200)).connected, false);
  console.log('PASS authenticated legacy migration is isolated to its owner');

  const { authorizationUrl } = await check(oauthUrl, owner, { action: 'start' }, 200);
  const chooser = new URL(authorizationUrl);
  assert.equal(chooser.origin, 'https://accounts.google.com');
  assert.equal(chooser.searchParams.get('prompt'), 'select_account consent');
  const state = chooser.searchParams.get('state');
  assert.ok(state);
  const callback = `${oauthUrl}/callback?error=access_denied&state=${encodeURIComponent(state)}`;
  const cancelled = await fetch(callback, { redirect: 'manual' });
  assert.equal(cancelled.status, 302);
  assert.equal(cancelled.headers.get('location'), appOrigin + '/SpendReserve/?google_sheets=cancelled');
  assert.equal((await fetch(callback, { redirect: 'manual' })).status, 400);
  assert.equal((await check(oauthUrl, owner, { action: 'status' }, 200)).connected, true);
  console.log('PASS cancelling the account chooser preserves the current connection and consumes state');

  const replacement = new URL((await check(oauthUrl, owner, { action: 'start' }, 200)).authorizationUrl);
  const replacementState = encodeURIComponent(replacement.searchParams.get('state'));
  const completed = await fetch(`${oauthUrl}/callback?code=synthetic-google-code&state=${replacementState}`, { redirect: 'manual' });
  assert.equal(completed.headers.get('location'), appOrigin + '/SpendReserve/?google_sheets=connected');
  assert.equal((await check(oauthUrl, owner, { action: 'status' }, 200)).connected, true);
  assert.equal((await check(oauthUrl, other, { action: 'status' }, 200)).connected, false);
  console.log('PASS successful synthetic OAuth exchange replaces the owner connection only');

  const pending = new URL((await check(oauthUrl, owner, { action: 'start' }, 200)).authorizationUrl);
  assert.equal((await check(oauthUrl, owner, { action: 'disconnect' }, 200)).disconnected, true);
  assert.equal((await check(oauthUrl, owner, { action: 'status' }, 200)).status, 'disconnected');
  const cancelledState = encodeURIComponent(pending.searchParams.get('state'));
  assert.equal((await fetch(`${oauthUrl}/callback?error=access_denied&state=${cancelledState}`, { redirect: 'manual' })).status, 400);
  const proxy = { url: 'https://sheets.googleapis.com/v4/spreadsheets/synthetic-sheet:batchUpdate', method: 'POST' };
  assert.equal((await check(apiUrl, owner, proxy, 401)).error, 'reconnect_required');
  console.log('PASS disconnect invalidates pending authorization and prevents legacy reconnection or API writes');
} finally {
  for (const id of users) await admin.auth.admin.deleteUser(id);
}
