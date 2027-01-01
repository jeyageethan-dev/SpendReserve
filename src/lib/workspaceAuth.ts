import { getSupabase, signInWithGoogleSupabase, signOutSupabase } from './supabase';
import { pushAuthTrace } from './authPhase';
import { fetchSheetsTokenFromServer, clearServerSheetsToken } from './sheetsToken';

// OAuth web client used by the Supabase Google sign-in flow.
export const GOOGLE_OAUTH_CLIENT_ID = '377806164433-ftqbide3ul9jfenp00hcgveeonoifdjs.apps.googleusercontent.com';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

const legacyGoogleStorageKeys = [
  'spenddesk_google_token',
  'spenddesk_token_expires_at',
  'spenddesk_google_token_email',
  'money_tracker_access_token',
  'spenddesk_google_login_hint',
];

let cachedAccessToken: { token: string; expiresAt: number } | null = null;
let silentRefreshPromise: Promise<string | null> | null = null;
let interactiveAuthPromise: Promise<{ user: WorkspaceUser; accessToken: string }> | null = null;
let currentAccountEmail: string | null = null;

export const setCurrentWorkspaceAccount = (email?: string | null): void => {
  const next = email?.trim().toLowerCase() || null;
  if (next !== currentAccountEmail) {
    clearWorkspaceTokenState();
    currentAccountEmail = next;
  }
};

export const getCurrentWorkspaceAccount = (): string | null => currentAccountEmail;

export interface WorkspaceUser {
  id: string;
  email: string;
  name: string;
  picture?: string;
}

export const isGoogleTokenExpired = (): boolean =>
  !cachedAccessToken || Date.now() >= cachedAccessToken.expiresAt - 60_000;

export const getCachedWorkspaceToken = (): string | null =>
  currentAccountEmail && !isGoogleTokenExpired() ? cachedAccessToken?.token ?? null : null;

export const setCachedWorkspaceToken = (
  token: string | null,
  expiresInSeconds = 3540,
  email = currentAccountEmail,
): void => {
  if (!email || email.trim().toLowerCase() !== currentAccountEmail) return;
  cachedAccessToken = token && !token.startsWith('eyJ') && token.length > 20
    ? { token, expiresAt: Date.now() + expiresInSeconds * 1000 }
    : null;
};

export const clearWorkspaceTokenState = (): void => {
  cachedAccessToken = null;
  silentRefreshPromise = null;
  currentAccountEmail = null;
  clearServerSheetsToken();
  try {
    for (const key of legacyGoogleStorageKeys) localStorage.removeItem(key);
  } catch {}
};

/** Renew a legacy short-lived Google access token for the current session only. */
export const refreshGoogleTokenSilently = async (
  userEmail?: string,
  caller = 'background',
): Promise<string | null> => {
  const account = (userEmail || currentAccountEmail || '').trim().toLowerCase();
  if (!account || account !== currentAccountEmail) return null;
  const cached = getCachedWorkspaceToken();
  if (cached) return cached;
  if (silentRefreshPromise) return silentRefreshPromise;

  const pending = (async () => {
    const fromServer = await fetchSheetsTokenFromServer(account);
    if (silentRefreshPromise !== pending || account !== currentAccountEmail) return null;
    if (!fromServer) {
      pushAuthTrace('silent_refresh_no_token', { caller });
      return null;
    }
    setCachedWorkspaceToken(fromServer.token, fromServer.expiresInSeconds, account);
    return getCachedWorkspaceToken();
  })();
  silentRefreshPromise = pending;
  try {
    return await pending;
  } finally {
    if (silentRefreshPromise === pending) silentRefreshPromise = null;
  }
};

/**
 * Fetch Google User Info using OAuth access token
 */
export const fetchGoogleUserInfo = async (accessToken: string): Promise<{
  sub: string;
  name?: string;
  email?: string;
  picture?: string;
}> => {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) {
    throw new Error('Failed to fetch Google user profile.');
  }
  return await res.json();
};

/**
 * Single Sign-In with Google via Supabase OAuth.
 * Performs a single clean redirect displaying the user's Gmail account chooser list.
 */
export const signInWithGoogleWorkspace = async (
  caller = 'Connect Google button'
): Promise<{ user: WorkspaceUser; accessToken: string }> => {
  if (interactiveAuthPromise) {
    return interactiveAuthPromise;
  }

  interactiveAuthPromise = (async () => {
    const res = await signInWithGoogleSupabase(caller);
    if (!res.success && res.errorMessage) {
      throw new Error(res.errorMessage);
    }
    // Redirect is in progress
    return new Promise<{ user: WorkspaceUser; accessToken: string }>(() => {});
  })().finally(() => {
    interactiveAuthPromise = null;
  });

  return interactiveAuthPromise;
};

/**
 * FULL SIGN-IN RESET.
 *
 * Wipes the sign-in state of this device so the next sign-in starts from a
 * clean slate (useful when the app is stuck in a half-signed-in state):
 * the Supabase session, cached access tokens and stored profile are removed.
 *
 * The account's own DATA (transactions, lends, settings, sheet link) is kept
 * - it stays under the account-scoped localStorage keys and is restored on the
 * next sign-in.
 */
export const resetSignIn = async (): Promise<void> => {
  try {
    await signOutSupabase();
  } catch {}
  clearWorkspaceTokenState();
  try {
    localStorage.removeItem('money_tracker_user');
    localStorage.removeItem('money_tracker_user_info');
  } catch {}
  pushAuthTrace('signin_reset', {});
};
