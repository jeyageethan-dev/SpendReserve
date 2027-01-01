import { getSupabase } from './supabase';

/**
 * FC12 is deliberately disabled until the read-only account-switching UI and
 * projection endpoint have passed review. Keeping the flag false by default
 * prevents a partial connection model from changing the current shell.
 */
// Native production can ask for server eligibility. An ordinary build has
// no Family Connect access until the production API and pilot both allow it.
export const FAMILY_ACCESS_ENABLED = import.meta.env.VITE_FAMILY_ACCESS_ENABLED === 'true' ||
  (import.meta.env.MODE === 'production-rollout' && import.meta.env.VITE_WORKSPACE_CANDIDATE === 'true');

export type FamilyPermissions = {
  read: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
  manage_connections: boolean;
  dashboard?: boolean;
  lending?: boolean;
  notifications?: boolean;
  combined_reporting?: boolean;
};

export type FamilyConnection = {
  id: string;
  owner_id: string;
  member_id: string;
  status: 'active' | 'revoked' | 'disconnected';
  relationship_label?: string | null;
  display_name?: string | null;
  permissions: FamilyPermissions;
  accepted_at: string;
  created_at: string;
  updated_at: string;
};

export class FamilyAccessError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const invoke = async <T>(body: Record<string, unknown>): Promise<T> => {
  if (!FAMILY_ACCESS_ENABLED) throw new Error('Family access is not enabled for this workspace.');
  const { data, error } = await getSupabase().functions.invoke('family-access', { body });
  if (error) {
    if (error.context instanceof Response) {
      const body = await error.context.json().catch(() => null);
      throw new FamilyAccessError(body?.error || error.message, error.context.status);
    }
    throw error;
  }
  if (!data || typeof data !== 'object') throw new Error('Family access service returned an invalid response.');
  const response = data as { error?: string };
  if (response.error) throw new Error(response.error);
  return response as unknown as T;
};

export const getFamilyAccessAvailability = async (): Promise<boolean> => {
  if (!FAMILY_ACCESS_ENABLED) return false;
  try {
    return (await invoke<{ available: boolean }>({ action: 'availability' })).available === true;
  } catch {
    return false;
  }
};

export const listFamilyConnections = () =>
  invoke<{ connections: FamilyConnection[] }>({ action: 'list' });

export const createFamilyInvitation = (
  email: string,
  permissions?: Partial<FamilyPermissions>,
) =>
  invoke<{
    invitation: { id: string; invitee_email: string; status: string; permissions: FamilyPermissions; expires_at: string; created_at: string };
    invite_token: string;
  }>({ action: 'create_invitation', email, permissions });

export const acceptFamilyInvitation = (inviteToken: string) =>
  invoke<{ connection: FamilyConnection }>({ action: 'accept_invitation', invite_token: inviteToken });

export const revokeFamilyConnection = (connectionId: string) =>
  invoke<{ revoked: true }>({ action: 'revoke', connection_id: connectionId });

export type FamilyProjection = {
  owner_id: string;
  updated_at: string | null;
  permissions?: FamilyPermissions;
  workspace: {
    version?: number;
    updatedAt?: number;
    transactions: unknown[];
    lendItems: unknown[];
    categories: unknown[];
    budgetConfig: unknown;
    currency: string;
    dateFormat: string;
    profile: { name: string };
  };
};

export const fetchFamilyProjection = (ownerId: string, scope?: 'native') =>
  invoke<FamilyProjection>({ action: 'projection', owner_id: ownerId, scope });

export type DelegatedTransactionOperation = 'create' | 'edit' | 'delete';

export const performDelegatedTransaction = (
  ownerId: string,
  operation: DelegatedTransactionOperation,
  expectedUpdatedAt: number,
  requestId: string,
  transaction?: Record<string, unknown>,
  transactionId?: string,
  scope?: 'native',
) => invoke<FamilyProjection & { duplicate?: boolean; operation: DelegatedTransactionOperation; transaction_id?: string | null }>({
  action: 'delegated_transaction',
  owner_id: ownerId,
  operation,
  expected_updated_at: expectedUpdatedAt,
  request_id: requestId,
  transaction,
  transaction_id: transactionId,
  scope,
});

export type FamilyConnectionRequest = {
  id: string;
  requester_id: string;
  owner_id: string;
  status: 'pending' | 'approved' | 'declined' | 'cancelled';
  requested_permissions: FamilyPermissions;
  message?: string | null;
  decided_by?: string | null;
  decided_at?: string | null;
  created_at: string;
  updated_at: string;
};

export const createFamilyConnectionRequest = (
  ownerId: string | null,
  permissions?: Partial<FamilyPermissions>,
  message?: string,
  ownerEmail?: string,
) => invoke<{ request: FamilyConnectionRequest }>({
  action: 'create_request',
  owner_id: ownerId,
  owner_email: ownerEmail,
  permissions,
  message,
});

export const listFamilyConnectionRequests = () =>
  invoke<{ requests: FamilyConnectionRequest[] }>({ action: 'list_requests' });

export const decideFamilyConnectionRequest = (
  requestId: string,
  decision: 'approve' | 'decline',
) => invoke<{ request?: FamilyConnectionRequest; connection?: FamilyConnection }>({
  action: 'decide_request',
  request_id: requestId,
  decision,
});

export type FamilyOverviewMember = {
  owner_id: string;
  connection_id: string;
  display_name: string | null;
  currency: string;
  today_spending?: number;
  month_spending?: number;
  last_activity?: string | null;
  alert?: { kind: string; title: string; detail: string } | null;
};

export const fetchFamilyOverview = () =>
  invoke<{ members: FamilyOverviewMember[]; coverage: { included: number; available: number } }>({ action: 'overview' });

export type FamilyAssistantQuery = 'spending' | 'last_activity' | 'transactions';
export type FamilyAssistantPeriod = 'today' | 'month';

export const queryFamilyAssistant = (
  ownerId: string,
  query: FamilyAssistantQuery,
  period: FamilyAssistantPeriod = 'month',
) => invoke<{
  protocol: 'fc12-sa3-v1';
  target: { owner_id: string; actor_id: string };
  query: FamilyAssistantQuery;
  result: Record<string, unknown>;
  write_policy: string;
}>({ action: 'assistant_query', owner_id: ownerId, query, period });

export type FamilyDirection = 'access' | 'share';
export type FamilyRequest = FamilyConnectionRequest & { direction: FamilyDirection | null };
export type FamilySubmission = Pick<FamilyConnectionRequest, 'id' | 'status' | 'created_at'> & { direction: FamilyDirection; target_email: string };
export type FamilyDirectory = {
  connections: FamilyConnection[];
  requests: FamilyRequest[];
  sent: FamilySubmission[];
  names: Record<string, string>;
};

export const getFamilyDirectory = () => invoke<FamilyDirectory>({ action: 'directory' });

export const sendFamilyRequest = (email: string, direction: FamilyDirection, permissions: FamilyPermissions) =>
  invoke<{ sent: true }>({ action: 'send_request', email, direction, permissions });

export const respondToFamilyRequest = (id: string, decision: 'approve' | 'decline' | 'cancel', permissions?: FamilyPermissions) =>
  invoke<{ updated: true }>({ action: 'respond_request', request_id: id, decision, permissions });

export const saveFamilyPermissions = (id: string, permissions: FamilyPermissions) =>
  invoke<{ updated: true }>({ action: 'update_permissions', connection_id: id, permissions });
