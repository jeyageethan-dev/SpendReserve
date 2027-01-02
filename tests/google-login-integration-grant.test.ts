import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { integrationScopes, verifyGoogleIntegrationGrant } from '../supabase/functions/google-sheets-oauth/login-grant';

const config = { clientId: 'test-client', clientSecret: 'test-secret' };

function google(scopes: string[], subject: string, emailVerified = true): typeof fetch {
  return async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.equal((options?.body as URLSearchParams).get('refresh_token'), 'test-grant');
      assert.equal((options?.body as URLSearchParams).get('grant_type'), 'refresh_token');
      return Response.json({ scope: scopes.join(' '), access_token: 'test-access' });
    }
    assert.equal(url, 'https://openidconnect.googleapis.com/v1/userinfo');
    assert.deepEqual(options?.headers, { Authorization: 'Bearer test-access' });
    return Response.json({ sub: subject, email_verified: emailVerified });
  };
}

test('one Google grant connects both integrations for the same verified identity', async () => {
  assert.deepEqual(await verifyGoogleIntegrationGrant(config, 'test-grant', 'owner', google(integrationScopes, 'owner')), integrationScopes);
});

test('a different identity, unverified identity or missing scope cannot be adopted', async () => {
  for (const provider of [
    google(integrationScopes, 'another-user'),
    google(integrationScopes, 'owner', false),
    google(integrationScopes.slice(0, 1), 'owner'),
    google(integrationScopes.slice(1), 'owner'),
    async () => Response.json({ error: 'invalid_grant' }, { status: 400 }),
  ]) {
    assert.equal(await verifyGoogleIntegrationGrant(config, 'test-grant', 'owner', provider), null);
  }
});

test('the production login and signup use source and the shared callback has its own auth checks', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.match(read('vite.config.ts'), /\(productionRollout \|\| hostedFc12\) && sourceCleanAuthentication/);
  assert.match(read('supabase/config.toml'), /\[functions\.google-sheets-oauth\]\s+verify_jwt = false/);
  const callback = read('supabase/functions/google-sheets-oauth/index.ts');
  assert.match(callback, /used_at is null and expires_at > now\(\)/);
  assert.match(callback, /if \(!user\) return json\(\{ error: 'unauthorized' \}, 401\);\s+[^]*?if \(payload\?\.action === 'adopt_login'\)/);
});
