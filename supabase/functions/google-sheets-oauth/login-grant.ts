export const integrationScopes = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
];

export async function verifyGoogleIntegrationGrant(
  config: { clientId: string; clientSecret: string },
  refreshToken: string,
  googleSubject: string,
  request = fetch,
): Promise<string[] | null> {
  const signal = AbortSignal.timeout(6000);
  const exchange = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
    }),
    redirect: 'error',
    signal,
  });
  if (!exchange.ok) return null;
  const token = await exchange.json();
  const granted = typeof token.scope === 'string' ? token.scope.split(/\s+/).filter(Boolean) : [];
  if (typeof token.access_token !== 'string' || !integrationScopes.every(scope => granted.includes(scope))) return null;

  const profile = await request('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${token.access_token}` },
    redirect: 'error',
    signal,
  });
  if (!profile.ok) return null;
  const identity = await profile.json();
  return identity.sub === googleSubject && identity.email_verified === true ? granted : null;
}
