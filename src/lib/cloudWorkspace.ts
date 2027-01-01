import { RealtimeChannel } from '@supabase/supabase-js';
import { BudgetConfig, GoogleSheetMeta, LendItem, Transaction } from '../types/finance';
import { CategoryDef, TelegramAlertConfig, UserProfile } from './storage';
import { getSupabase } from './supabase';

export interface CloudWorkspace {
  version: 1;
  updatedAt: number;
  transactions: Transaction[];
  lendItems: LendItem[];
  categories: CategoryDef[];
  budgetConfig: BudgetConfig;
  alertPhone: string;
  telegramAlertConfig: TelegramAlertConfig;
  activeSheet: GoogleSheetMeta | null;
  profile: UserProfile;
  currency: string;
  dailyRefresh?: boolean;
  dateFormat?: 'DD/MM/YYYY'|'MM/DD/YYYY'|'YYYY-MM-DD';
  /** Tombstones travel with the workspace so a delete stays deleted on every
   *  device: without them another device's stale push resurrects the record. */
  deletedTxIds?: string[];
  deletedLendIds?: string[];
  /**
   * The account email for the snapshot. Older workspaces may omit it.
   * Workspace data always comes from an authenticated, owner-filtered read.
   */
  owner?: string;
}

let activeWorkspaceChannel: RealtimeChannel | null = null;
const workspaceSubscriptions = new Map<RealtimeChannel, () => void>();
let localBroadcast: BroadcastChannel | null | undefined;

// One shared BroadcastChannel for the whole app. Creating a fresh channel per
// call (the old behaviour) leaked channels whose onmessage handlers still fired
// with stale closures - a second apply of old workspace data.
const getLocalBroadcast = (): BroadcastChannel | null => {
  if (localBroadcast !== undefined) return localBroadcast;
  localBroadcast = null;
  try {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      localBroadcast = new BroadcastChannel('spenddesk_workspace_sync');
    }
  } catch {
    // Safari Private Browsing or tracking protection blocks BroadcastChannel
  }
  return localBroadcast;
};

const getCurrentUserId = async (): Promise<string | null> => {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (session?.user?.id) return session.user.id;
  const { data: { user } } = await getSupabase().auth.getUser();
  return user?.id || null;
};

export const fetchCloudWorkspace = async (expectedUserId?: string): Promise<CloudWorkspace | null> => {
  const userId = await getCurrentUserId();
  if (!userId || (expectedUserId && expectedUserId !== userId)) return null;
  const { data, error } = await getSupabase()
    .from('user_workspaces')
    .select('workspace')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  if (await getCurrentUserId() !== userId) throw new Error('The signed-in account changed during the workspace read.');
  return (data?.workspace ?? null) as CloudWorkspace | null;
};

export class CloudWorkspaceConflict extends Error {
  constructor() {
    super('This workspace changed on another device. Your local edits are still pending.');
  }
}

export const saveCloudWorkspace = async (workspace: CloudWorkspace, expected: CloudWorkspace | null): Promise<void> => {
  const { data: { session } } = await getSupabase().auth.getSession();
  const email = session?.user.email?.trim().toLowerCase();
  if (!session || !email || workspace.owner?.trim().toLowerCase() !== email) {
    throw new Error('Sign in to the workspace owner account to save.');
  }

  const { data, error } = await getSupabase().rpc('spenddesk_compare_save_v203', {
    p_user_id: session.user.id,
    p_expected: expected,
    p_next: { ...workspace, owner: email },
  });
  if (error) throw error;
  if (data === 'conflict') throw new CloudWorkspaceConflict();
  if (data !== 'saved' && data !== 'already_saved') throw new Error('Cloud save was not confirmed.');

  try {
    getLocalBroadcast()?.postMessage({ userId: session.user.id });
    // This channel is an invalidation signal. The financial snapshot is read
    // through the authenticated owner policy on the receiving device.
    void activeWorkspaceChannel?.send({
      type: 'broadcast', event: 'workspace_update', payload: { updatedAt: workspace.updatedAt },
    });
  } catch (error) {
    console.warn('Could not announce the saved workspace:', error);
  }
};

export const subscribeToCloudWorkspace = async (
  onWorkspace: (workspace: CloudWorkspace) => void
): Promise<RealtimeChannel | null> => {
  const userId = await getCurrentUserId();
  if (!userId) return null;

  let stopped = false;
  const refresh = () => {
    if (stopped) return;
    void fetchCloudWorkspace(userId)
      .then(workspace => { if (!stopped && workspace) onWorkspace(workspace); })
      .catch(error => { if (!stopped) console.warn('Could not refresh the workspace:', error); });
  };
  const localBc = getLocalBroadcast();
  const onLocalChange = (event: MessageEvent) => {
    if (event.data?.userId === userId) refresh();
  };
  localBc?.addEventListener('message', onLocalChange);

  // Broadcasts and database change events are invalidation hints. Fetch the
  // signed-in owner's row using RLS instead of applying a channel payload.
  const client = getSupabase();
  const channel = client.channel(`spenddesk-workspace-${userId}`)
    .on('broadcast', { event: 'workspace_update' }, refresh)
    .subscribe();
  activeWorkspaceChannel = channel;

  let postgresChannel: RealtimeChannel | null = null;
  try {
    postgresChannel = client.channel(`spenddesk-workspace-db-${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'user_workspaces',
        filter: `user_id=eq.${userId}`,
      }, refresh)
      .subscribe();
  } catch (error) {
    console.warn('Postgres workspace subscription unavailable:', error);
  }

  workspaceSubscriptions.set(channel, () => {
    stopped = true;
    localBc?.removeEventListener('message', onLocalChange);
    if (postgresChannel) void client.removeChannel(postgresChannel);
    void client.removeChannel(channel);
  });
  return channel;
};

export const unsubscribeFromCloudWorkspace = (channel: RealtimeChannel | null) => {
  if (!channel) return;
  if (activeWorkspaceChannel === channel) activeWorkspaceChannel = null;
  workspaceSubscriptions.get(channel)?.();
  workspaceSubscriptions.delete(channel);
};
