/** V2.02: explicit authenticated, read-only staging entry. Never shares the
 * legacy production session/storage or writes workspace rows. */
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { DEFAULT_BUDGET_CONFIG } from '../lib/storage';
import type { CloudWorkspace } from '../lib/cloudWorkspace';
import type { RuntimeWorkspace } from './contracts';
import { getStoredSupabaseConfig, getSupabase } from '../lib/supabase';
import { isProductionWorkspaceUrl, isCleanWorkspaceUrl, isProductionAuthenticationUrl, productionSupabaseKey, productionSupabaseUrl, productionWorkspaceRoot } from './production-workspace';
import { fc12StagingWorkspaceBuild, fc12WorkspacePath, isFc12StagingLocation, readFc12StagingConfig } from './fc12-staging';
import { resolveWorkspaceAccess } from './stage-release-access';

export const productionWorkspaceBuild = import.meta.env?.MODE === 'production-rollout';
export const cleanWorkspaceBuild = productionWorkspaceBuild || fc12StagingWorkspaceBuild;
export const workspaceRoot = () => fc12StagingWorkspaceBuild
  ? new URL(fc12WorkspacePath, readFc12StagingConfig(import.meta.env).origin).href
  : productionWorkspaceRoot;
const stagingRoute = () => fc12StagingWorkspaceBuild
  && isFc12StagingLocation(new URL(location.href), readFc12StagingConfig(import.meta.env).origin);
export const isDraftStage = () => isAuthStage() && (
  (fc12StagingWorkspaceBuild && location.pathname.startsWith(fc12WorkspacePath + 'app')) ||
  (productionWorkspaceBuild && isCleanWorkspaceUrl(new URL(location.href))) ||
  new URLSearchParams(location.search).get('draft') === '1'
);
export const isAuthStage = () => stagingRoute() ||
  (productionWorkspaceBuild && (isCleanWorkspaceUrl(new URL(location.href)) || isProductionAuthenticationUrl(new URL(location.href)))) ||
  new URLSearchParams(location.search).get('stage') === 'auth';
// Public browser key only. RLS, not secrecy of this key, protects user rows.
let client: SupabaseClient | undefined;
export const stageClient = () => {
  if (fc12StagingWorkspaceBuild) return getSupabase();
  if (productionWorkspaceBuild) {
    const configuredUrl = new URL(getStoredSupabaseConfig().url);
    if (!isProductionWorkspaceUrl(new URL(location.href)) ||
        configuredUrl.href !== productionSupabaseUrl + '/') {
      throw Error('Production workspace configuration is unavailable.');
    }
    return getSupabase();
  }
  return client ??= createClient(productionSupabaseUrl, productionSupabaseKey, {
    auth: { storageKey: 'spenddesk_v202_stage_auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
  });
};
export function stageUrl(page: 'auth' | 'shell', reset = false) {
  if(cleanWorkspaceBuild&&page==='shell')return new URL('app/',workspaceRoot());
  if(cleanWorkspaceBuild&&page==='auth'){
    const url=new URL('login/',workspaceRoot());
    if(reset)url.searchParams.set('page','reset');
    return url;
  }
  const url = new URL(page === 'auth' ? './authentication.html' : './native-shell-preview.html', location.href);
  url.search = 'stage=auth';
  if (productionWorkspaceBuild || isDraftStage()) url.searchParams.set('draft','1');
  if (reset) url.searchParams.set('page', 'reset');
  return url;
}
const notificationReturnKey = 'spendreserve:notification-return';
const notificationRequestId = (value: string | null) =>
  value && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : null;

// Production authentication returns through the owner-verified root router.
export async function enterStageShell() {
  if (!cleanWorkspaceBuild) { location.replace(stageUrl('shell').href); return; }
  const client = stageClient();
  const {data,error} = await client.auth.getSession();
  if (error || !data.session) throw Error('Authentication session unavailable');
  // The app shell has its own verified workspace loader and CAS-save fallback.
  // Do not send a valid session to the legacy/blank route just because an
  // optional rollout capability probe is temporarily unavailable.
  const destination = stageUrl('shell');
  try {
    const saved = sessionStorage.getItem(notificationReturnKey);
    sessionStorage.removeItem(notificationReturnKey);
    if (saved) {
      const { expires, request } = JSON.parse(saved);
      if (Number.isFinite(expires) && Date.now() < expires) {
        destination.searchParams.set('route', 'settings');
        destination.searchParams.set('sub', 'inbox');
        const id = notificationRequestId(typeof request === 'string' ? request : null);
        if (id) destination.searchParams.set('request', id);
      }
    }
  } catch { /* Sign-in can continue if session storage is unavailable. */ }
  location.replace(destination.href);
}
export function enterStageAuth(rememberInbox = false) {
  if (rememberInbox && cleanWorkspaceBuild) {
    const params = new URL(location.href).searchParams;
    if (params.get('route') === 'settings' && params.get('sub') === 'inbox') {
      try {
        sessionStorage.setItem(notificationReturnKey, JSON.stringify({
          expires: Date.now() + 20 * 60_000, request: notificationRequestId(params.get('request')),
        }));
      } catch { /* Sign-in can continue if session storage is unavailable. */ }
    }
  }
  location.replace(stageUrl('auth').href);
}
export const stageAuthRedirect = (reset = false) => productionWorkspaceBuild ? productionWorkspaceRoot : stageUrl('auth', reset).href;
export async function stageSignOut() {
  if(productionWorkspaceBuild&&'serviceWorker' in navigator){
    const scope=new URL('/SpendReserve/notifications/',location.origin).href;
    const reg=await navigator.serviceWorker.getRegistration(scope).catch(()=>null);
    if(reg?.scope===scope){
      const sub=await reg.pushManager?.getSubscription().catch(()=>null);
      if(sub)await sub.unsubscribe().catch(()=>false);
    }
  }
  // Do not invoke legacy signOutSupabase: that also deletes a Google token row.
  const { error } = await stageClient().auth.signOut({ scope: 'local' });
  if (error) throw error;
  enterStageAuth();
}
export const stageError = (error: unknown) => {
  const message = error instanceof Error ? error.message : typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : '';
  if (/invalid login credentials/i.test(message)) return 'Email or password is incorrect.';
  if (/email not confirmed/i.test(message)) return 'Confirm your email first, then sign in.';
  if (/rate limit|too many/i.test(message)) return 'Too many attempts. Try again later.';
  if (/fetch|network/i.test(message)) return 'Unable to connect. Check your internet connection.';
  return 'Authentication or workspace request failed. Please try again.';
};

function googleProfilePhoto(metadata: User['user_metadata']): string | null {
  const photo = metadata?.avatar_url ?? metadata?.picture;
  if (typeof photo !== 'string') return null;
  try {
    const url = new URL(photo);
    if (url.protocol === 'https:' && /^(lh[0-9]+\.)?googleusercontent\.com$/.test(url.hostname) &&
        !url.username && !url.password && !url.port) return url.href;
  } catch { /* Use the avatar initial for an invalid photo. */ }
  return null;
}

export function projectStageWorkspace(user: Pick<User, 'id' | 'email' | 'user_metadata'>, remote: CloudWorkspace | null): RuntimeWorkspace {
  const email = user.email?.trim().toLowerCase();
  if (!email) throw new Error('An email account is required.');
  if (remote && (remote.version !== 1 || !Array.isArray(remote.transactions) || !Array.isArray(remote.lendItems) || !Array.isArray(remote.categories) || !remote.budgetConfig || (remote.owner && remote.owner.trim().toLowerCase() !== email))) throw new Error('Workspace format or ownership needs review.');
  // Do not invent or backfill salary fields. Preserve all remote records unchanged.
  const deletedTx = new Set(remote?.deletedTxIds || []), deletedLend = new Set(remote?.deletedLendIds || []);
  const tx = (remote?.transactions || []).filter(x => !deletedTx.has(x.id));
  const lends = (remote?.lendItems || []).filter(x => !deletedLend.has(x.id));
  const isDate=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v));
  const isId=(v:unknown)=>typeof v==='string'&&v.length>0;
  if (tx.some(x=>!isId(x.id)||!isDate(x.date)||!Number.isFinite(x.amount)||x.amount<0||typeof x.category!=='string'||!['cash_added','cash_expense','card_expense'].includes(x.type)||!['Cash','Card','Bank Transfer'].includes(x.paymentMethod)) || lends.some(x=>!isId(x.id)||!isDate(x.date)||!Number.isFinite(x.amount)||x.amount<0||typeof x.personName!=='string'||!['lent','borrowed'].includes(x.type)||!['pending','settled'].includes(x.status)) || (remote?.categories||[]).some(x=>typeof x.name!=='string'||!isId(x.id)||!/^[a-zA-Z0-9_.:-]+$/.test(x.id))) throw new Error('Workspace records need compatibility review.');
  return {
    transactions: tx.map(x=>({...x, notes:typeof x.notes==='string'?x.notes:'',time:typeof x.time==='string'&&/^\d{1,2}:\d{2}$/.test(x.time)?x.time:undefined})),
    lendItems: lends,
    categories: remote?.categories || [], budget: remote?.budgetConfig || {...DEFAULT_BUDGET_CONFIG},
    activeSheet: remote?.activeSheet || null,
    profile: { name: remote?.profile?.name || user.user_metadata?.full_name || user.user_metadata?.name || email.split('@')[0], email, avatar: remote?.profile?.avatar || googleProfilePhoto(user.user_metadata) },
  };
}
export async function loadStageWorkspace(onInvalidated: () => void) {
  const c = stageClient();
  const withTimeout = async <T>(promise: PromiseLike<T>, label: string, ms = 12000): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve(promise),
        new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  let owner: string | undefined;
  let invalidated = false;
  const { data: { subscription } } = c.auth.onAuthStateChange((event, session) => {
    if (owner && (event === 'SIGNED_OUT' || !session || session.user.id !== owner || event === 'PASSWORD_RECOVERY')) {
      invalidated = true; onInvalidated();
    }
  });
  try {
    const {data:sessionData,error:sessionLoadError}=await withTimeout(c.auth.getSession(), 'Session check');
    if(sessionLoadError)throw sessionLoadError;
    if(!sessionData.session){subscription.unsubscribe();return null;}
    const {data: {user}, error} = await withTimeout(c.auth.getUser(), 'Account check');
    if(error)throw error;
    if(!user||user.id!==sessionData.session.user.id){subscription.unsubscribe();return null;}
    owner = user.id;
    const {data, error: readError} = await withTimeout(c.from('user_workspaces').select('workspace').eq('user_id', owner).maybeSingle(), 'Workspace load');
    if (readError) throw readError;
    const {data: current, error: sessionError} = await withTimeout(c.auth.getUser(), 'Workspace verification');
    if (invalidated || sessionError || current.user?.id !== owner) { subscription.unsubscribe(); return null; }
    const remote = (data?.workspace ?? null) as CloudWorkspace | null;
    const workspace = projectStageWorkspace(user, remote);
    return {user, remote, workspace, dispose: () => subscription.unsubscribe()};
  } catch (error) {
    // A malformed/temporarily unavailable workspace must not blank the entire
    // authenticated shell. We already verified the session and owner above;
    // keep the app usable in a read-only empty state and let the shell surface
    // its normal sync/retry affordance instead of trapping the user on the
    // generic "close other tabs" screen.
    console.warn('Cloud workspace read failed; opening safe read-only shell.', error);
    if (owner && !invalidated) {
      const { data: { user: fallbackUser } } = await c.auth.getUser().catch(() => ({ data: { user: null as User | null } }));
      if (!invalidated && fallbackUser?.id === owner) {
        const fallbackWorkspace = projectStageWorkspace(fallbackUser, null);
        return {
          user: fallbackUser,
          remote: null,
          workspace: fallbackWorkspace,
          workspaceUnavailable: true,
          dispose: () => subscription.unsubscribe(),
        };
      }
    }
    subscription.unsubscribe();
    throw error;
  }
}
