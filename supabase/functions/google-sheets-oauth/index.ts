import { adminClient, corsHeaders, decryptSecret, encryptSecret, getConfig, json, randomUrlToken, sha256, verifiedUser, withSecureDatabase } from '../_shared/googleSheetsSecure.ts';
import { verifyGoogleIntegrationGrant, integrationScopes as scopes } from './login-grant.ts';

// Keep OAuth observability useful without ever logging a code, state, token,
// user identifier, Google response, or database error text.
const callbackEvent = (stage: 'state_unavailable' | 'cancelled' | 'state_decrypt_failed' | 'token_exchange_failed' | 'token_persist_failed') =>
  console.warn(`google_sheets_oauth_callback:${stage}`);
// Google must return the authorization code to the Edge Function, never to the
// static GitHub Pages application. APP_ORIGIN is used only after the server has
// validated the state and exchanged the code.
const nativeReturnPath = '/SpendReserve/app/';
const returnToApp = (appOrigin: string, stored: unknown, status: string) => {
  const configuredApp = new URL(appOrigin + '/');
  const isNative = stored === configuredApp.origin + nativeReturnPath;
  const defaultPath = configuredApp.origin === 'https://jeyageethan-dev.github.io'
    && configuredApp.pathname === '/' ? '/SpendReserve/' : configuredApp.pathname;
  const target = new URL(isNative ? nativeReturnPath : defaultPath, configuredApp);
  if (isNative) {
    target.searchParams.set('stage', 'auth');
    target.searchParams.set('draft', '1');
    target.searchParams.set('route', 'integrations');
  }
  target.searchParams.set('google_sheets', status);
  return Response.redirect(target.href, 302);
};
const redirectUri = (supabaseUrl: string) => `${supabaseUrl.replace(/\/$/, '')}/functions/v1/google-sheets-oauth/callback`;

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const config = getConfig();
  if (!config) return json({ error: 'server_not_configured' }, 503);
  const url = new URL(request.url);
  const db = adminClient(config);

  if (url.pathname.endsWith('/callback')) {
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const oauthError = url.searchParams.get('error');
    if (!state || (!code && !oauthError)) return new Response('Invalid authorization response.', { status: 400 });
    const row = await withSecureDatabase(config, async (database) => {
      const result = await database.queryObject<{ user_id: string; pkce_verifier_ciphertext: string; pkce_verifier_iv: string; redirect_origin: string }>
        `update private.google_sheets_oauth_states set used_at = now() where state_hash = ${await sha256(state)} and used_at is null and expires_at > now() returning user_id, pkce_verifier_ciphertext, pkce_verifier_iv, redirect_origin`;
      return result.rows[0];
    }).catch(() => undefined);
    if (!row) {
      callbackEvent('state_unavailable');
      return new Response('Authorization request expired or invalid.', { status: 400 });
    }
    if (oauthError) {
      callbackEvent('cancelled');
      return returnToApp(config.appOrigin, row.redirect_origin, 'cancelled');
    }
    let verifier: string;
    try {
      verifier = await decryptSecret(row.pkce_verifier_ciphertext, row.pkce_verifier_iv, config.tokenKey);
    } catch {
      callbackEvent('state_decrypt_failed');
      return returnToApp(config.appOrigin, row.redirect_origin, 'error');
    }
    const body = new URLSearchParams({ code: code!, client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: redirectUri(config.supabaseUrl), grant_type: 'authorization_code', code_verifier: verifier });
    const exchange = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }).catch(() => null);
    const tokenSet = await exchange?.json().catch(() => ({}));
    if (!exchange?.ok || typeof tokenSet?.refresh_token !== 'string') {
      callbackEvent('token_exchange_failed');
      const known = ['invalid_client','invalid_grant','invalid_request','unauthorized_client','temporarily_unavailable'];
      const reason = !exchange ? 'network_error' : exchange.ok ? 'refresh_token_missing' : known.includes(tokenSet?.error) ? tokenSet.error : 'provider_rejected';
      console.warn('google_sheets_oauth_exchange_reason:' + reason);
      return returnToApp(config.appOrigin, row.redirect_origin, 'reconnect_required');
    }
    try {
      const encrypted = await encryptSecret(tokenSet.refresh_token, config.tokenKey);
      const grantedScopes = typeof tokenSet.scope === 'string' ? tokenSet.scope.split(' ').filter(Boolean) : scopes;
      if (!scopes.every(scope => grantedScopes.includes(scope))) {
        return returnToApp(config.appOrigin, row.redirect_origin, 'reconnect_required');
      }
      const saved = await withSecureDatabase(config, async (database) => {
        const result = await database.queryObject`
          with active_state as (
            select user_id from private.google_sheets_oauth_states
            where state_hash = ${await sha256(state)} and used_at is not null and expires_at > now()
            for update
          )
          insert into private.google_sheets_connections (user_id, refresh_token_ciphertext, refresh_token_iv, encryption_key_version, granted_scopes, status, connected_at, updated_at, revoked_at)
          select user_id, ${encrypted.ciphertext}, ${encrypted.iv}, 1, ${grantedScopes}, 'connected', now(), now(), null from active_state
          on conflict (user_id) do update set refresh_token_ciphertext = excluded.refresh_token_ciphertext, refresh_token_iv = excluded.refresh_token_iv, encryption_key_version = excluded.encryption_key_version, granted_scopes = excluded.granted_scopes, status = 'connected', connected_at = now(), updated_at = now(), revoked_at = null
          returning user_id`;
        return result.rows.length === 1;
      });
      if (!saved) return returnToApp(config.appOrigin, row.redirect_origin, 'cancelled');
      return returnToApp(config.appOrigin, row.redirect_origin, 'connected');
    } catch {
      callbackEvent('token_persist_failed');
      return returnToApp(config.appOrigin, row.redirect_origin, 'error');
    }
  }

  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const user = await verifiedUser(request, config);
  if (!user) return json({ error: 'unauthorized' }, 401);
  const payload = await request.json().catch(() => ({}));
  if (payload?.action === 'adopt_login') {
    const refreshToken = payload.refreshToken;
    const subject = user.identities?.find(identity => identity.provider === 'google')?.id;
    if (!subject || typeof refreshToken !== 'string' || !refreshToken.trim() || refreshToken.length > 4096) {
      return json({ connected: false });
    }
    try {
      const existing = await withSecureDatabase(config, async database =>
        (await database.queryObject<{ status: string }>`
          select status from private.google_sheets_connections where user_id = ${user.id}
        `).rows[0]);
      if (existing) return json({ connected: existing.status === 'connected' });
      const grant = await verifyGoogleIntegrationGrant(config, refreshToken, subject);
      if (!grant) return json({ connected: false });
      const encrypted = await encryptSecret(refreshToken, config.tokenKey);
      const inserted = await withSecureDatabase(config, async database => (await database.queryObject`
        insert into private.google_sheets_connections (user_id, refresh_token_ciphertext, refresh_token_iv, encryption_key_version, granted_scopes, status)
        values (${user.id}, ${encrypted.ciphertext}, ${encrypted.iv}, 1, ${grant}, 'connected')
        on conflict (user_id) do nothing
        returning user_id
      `).rows.length === 1);
      return json({ connected: inserted });
    } catch {
      return json({ error: 'connection_status_unavailable' }, 503);
    }
  }
  if (payload.action === 'status') {
    const readStatus = () => withSecureDatabase(config, async (database) => {
      const result = await database.queryObject<{ status: string; connected_at: string; updated_at: string; granted_scopes: string[] }>
        `select status, connected_at, updated_at, granted_scopes from private.google_sheets_connections where user_id = ${user.id} limit 1`;
      return result.rows[0];
    });
    let data;
    try { data = await readStatus(); }
    catch { return json({ error: 'connection_status_unavailable' }, 503); }
    // Google sign-in requests the Sheets and Drive scopes up front. If the
    // authenticated user already has that offline token, materialize the
    // secure Sheets connection without forcing a second OAuth chooser.
    if (!data) {
      const providerToken = await db.from('google_refresh_tokens').select('refresh_token').eq('user_id', user.id).maybeSingle();
      if (typeof providerToken.data?.refresh_token === 'string' && providerToken.data.refresh_token.trim()) {
        try {
          const encrypted = await encryptSecret(providerToken.data.refresh_token.trim(), config.tokenKey);
          await withSecureDatabase(config, async (database) => {
            await database.queryObject`
              insert into private.google_sheets_connections (user_id, refresh_token_ciphertext, refresh_token_iv, encryption_key_version, granted_scopes, status, connected_at, updated_at, revoked_at)
              values (${user.id}, ${encrypted.ciphertext}, ${encrypted.iv}, 1, ${scopes}, 'connected', now(), now(), null)
              on conflict (user_id) do nothing`;
          });
          data = await readStatus();
        } catch { /* fall through to disconnected status */ }
      }
    }
    return json({ connected: data?.status === 'connected', status: data?.status || 'disconnected', connectedAt: data?.connected_at || null, updatedAt: data?.updated_at || null, grantedScopes: data?.granted_scopes || [] });
  }
  if (payload.action === 'disconnect') {
    try {
      await withSecureDatabase(config, async (database) => {
        await database.queryObject`
          with cancelled as (
            delete from private.google_sheets_oauth_states where user_id = ${user.id}
          )
          insert into private.google_sheets_connections (user_id, refresh_token_ciphertext, refresh_token_iv, status, revoked_at)
          values (${user.id}, '', '', 'disconnected', now())
          on conflict (user_id) do update
          set status = 'disconnected', refresh_token_ciphertext = '', refresh_token_iv = '',
              updated_at = now(), revoked_at = now(), granted_scopes = '{}'::text[],
              google_subject_fingerprint = null`;
      });
    } catch { return json({ error: 'disconnect_unavailable' }, 503); }
    return json({ disconnected: true });
  }
  if (payload.action !== 'start') return json({ error: 'invalid_action' }, 400);
  if (config.clientSecret === config.clientId || config.clientSecret.endsWith('.apps.googleusercontent.com')) {
    console.warn('google_sheets_oauth_exchange_reason:invalid_client_secret_configuration');
    return json({ error: 'oauth_client_configuration_invalid' }, 503);
  }
  const configuredOrigin = new URL(config.appOrigin).origin;
  const returnOrigin = configuredOrigin + (payload.returnRoute === 'native' ? nativeReturnPath : '/');
  const state = randomUrlToken();
  const verifier = randomUrlToken(48);
  const challenge = await sha256(verifier);
  const encrypted = await encryptSecret(verifier, config.tokenKey);
  try {
    await withSecureDatabase(config, async (database) => {
      await database.queryObject`delete from private.google_sheets_oauth_states where user_id = ${user.id} and expires_at < now()`;
      await database.queryObject`
        insert into private.google_sheets_oauth_states (user_id, state_hash, pkce_verifier_ciphertext, pkce_verifier_iv, encryption_key_version, redirect_origin, expires_at)
        values (${user.id}, ${await sha256(state)}, ${encrypted.ciphertext}, ${encrypted.iv}, 1, ${returnOrigin}, now() + interval '10 minutes')`;
    });
  } catch { return json({ error: 'authorization_unavailable' }, 503); }
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', config.clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri(config.supabaseUrl));
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', scopes.join(' '));
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('include_granted_scopes', 'false');
  // A replacement connection must show the chooser. The existing encrypted
  // connection remains intact until this state/PKCE-validated exchange succeeds.
  const hasConnection = await withSecureDatabase(config, async database =>
    (await database.queryObject`select 1 from private.google_sheets_connections
      where user_id = ${user.id} and status = 'connected'`).rows.length > 0).catch(() => true);
  if (!hasConnection && user.email_confirmed_at && user.email) {
    authUrl.searchParams.set('login_hint', user.email);
    authUrl.searchParams.set('prompt', 'consent');
  } else {
    authUrl.searchParams.set('prompt', 'select_account consent');
  }
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  return json({ authorizationUrl: authUrl.toString() });
});
