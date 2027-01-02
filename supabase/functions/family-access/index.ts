import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { familyPilotIds, isFamilyProductionBackend } from './pilot.ts';

const backendUrl = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(
  backendUrl,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });

const hashToken = async (token: string) => {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
};

const randomToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
};

const cleanEmail = (value: unknown) =>
  typeof value === 'string' ? value.trim().toLowerCase().slice(0, 320) : '';

const permissionDefaults = {
  read: true,
  create: false,
  edit: false,
  delete: false,
  manage_connections: false,
  dashboard: false,
  lending: false,
  notifications: false,
  combined_reporting: false,
};

const isId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

async function workspaceDisplayName(id: string) {
  const { data } = await admin.from('user_workspaces').select('name:workspace->profile->>name').eq('user_id', id).maybeSingle();
  return typeof data?.name === 'string' ? data.name.trim().slice(0, 80) : '';
}

async function deliverFamilyRequestPush(actor: string, email: string, direction: 'access' | 'share', recipient: string) {
  const { data, error } = await admin.rpc('fc13_outbox', { p_actor: actor });
  if (error || !Array.isArray(data)) return;
  const receipt = data.find(row => row.target_email === email && row.direction === direction && row.status === 'pending');
  if (!receipt) return;
  const { data: notification } = await admin.from('notification_logs').select('id')
    .eq('user_id', recipient).eq('type', 'family_connect')
    .eq('url', '?route=family-connect&request=' + receipt.id).limit(1).maybeSingle();
  if (!notification) return;
  const { sendFamilyRequestPush } = await import('../_shared/device-alerts.ts');
  await sendFamilyRequestPush(recipient, receipt.id, direction === 'share');
}

function displayName(user: { user_metadata?: Record<string, unknown> }) {
  const value = user.user_metadata?.full_name || user.user_metadata?.name;
  return typeof value === 'string' ? value.trim().slice(0, 80) : '';
}

function selectedPermissions(value: unknown, existing = false) {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const toggles = { read: raw.read === true, create: raw.create === true, edit: raw.edit === true, delete: raw.delete === true, lending: raw.lending === true };
  if (!toggles.read) toggles.create = toggles.edit = toggles.delete = toggles.lending = false;
  return existing ? toggles : { ...permissionDefaults, ...toggles };
}

function projectWorkspace(workspace: Record<string, unknown>) {
  const visible = (rows: unknown, removed: unknown) => {
    const deleted = new Set(Array.isArray(removed) ? removed : []);
    return Array.isArray(rows) ? rows.filter(row => row && !deleted.has(row.id)) : [];
  };
  const profile = workspace.profile as { name?: string } | undefined;
  return {
    version: workspace.version, updatedAt: workspace.updatedAt,
    transactions: visible(workspace.transactions, workspace.deletedTxIds),
    lendItems: visible(workspace.lendItems, workspace.deletedLendIds),
    categories: Array.isArray(workspace.categories) ? workspace.categories : [],
    budgetConfig: workspace.budgetConfig || null, currency: workspace.currency || 'LKR',
    dateFormat: workspace.dateFormat || 'DD/MM/YYYY', profile: { name: profile?.name || '' },
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (Deno.env.get('FC12_FAMILY_ACCESS_ENABLED') !== 'true') return json({ error: 'Family Access is disabled.' }, 404);

  try {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer /i, '');
    const { data: { user }, error: authError } = await admin.auth.getUser(token);
    if (authError || !user) return json({ error: 'Unauthorized' }, 401);

    const body = await req.json().catch(() => ({}));
    const action = typeof body.action === 'string' ? body.action : '';
    const production = isFamilyProductionBackend(backendUrl);
    const rollout = production ? await admin.rpc('fc13_family_connect_general') : null;
    const general = Boolean(rollout && !rollout.error && rollout.data === true);
    const pilotIds = familyPilotIds(backendUrl, Deno.env.get('FC12_PRODUCTION_PILOT_IDS'));
    const pilot = general ? null : pilotIds;
    let ready = !pilot || pilot.size === 2;
    if (ready && pilot && production) {
      const { data, error } = await admin.rpc('fc12_production_pilot_ids');
      ready = !error && Array.isArray(data) && data.length === 2 && data.every(id => pilot.has(id));
    }
    const allowed = (id: string) => ready && (!pilot || pilot.has(id.toLowerCase()));
    const eligible = Boolean(user.email && user.email_confirmed_at && !user.is_anonymous && allowed(user.id));
    if (action === 'availability') return json({ available: eligible });
    if (!eligible) return json({ error: 'Family Access is unavailable for this account.' }, 403);

    // Older email-based request routes predate the private outbox. The public
    // launch uses the newer request flow for any new connection.
    const legacy = action === 'create_invitation' || action === 'create_request' || action === 'decide_request';
    if (general && legacy && !pilotIds?.has(user.id)) {
      return json({ error: 'Open Family Connect to create or respond to a request.' }, 410);
    }
    const legacyPilot = general && legacy ? pilotIds : pilot;

    const pilotUserForEmail = async (email: string, ids = pilot) => {
      for (const id of ids || []) {
        const { data, error } = await admin.auth.admin.getUserById(id);
        if (error) throw error;
        if (data.user?.email_confirmed_at && cleanEmail(data.user.email) === email) return data.user.id;
      }
      return '';
    };

    if (action === 'directory') {
      const [connections, requests, outbox] = await Promise.all([
        admin.from('family_connections')
          .select('id,owner_id,member_id,status,relationship_label,display_name,permissions,accepted_at,created_at,updated_at')
          .or(`owner_id.eq.${user.id},member_id.eq.${user.id}`).order('created_at', { ascending: false }),
        admin.from('family_connection_requests')
          .select('id,requester_id,owner_id,direction,status,requested_permissions,created_at,updated_at')
          .or(`owner_id.eq.${user.id},requester_id.eq.${user.id}`).order('created_at', { ascending: false }),
        admin.rpc('fc13_outbox', { p_actor: user.id }),
      ]);
      if (connections.error || requests.error || outbox.error) throw connections.error || requests.error || outbox.error;
      const visibleConnections = (connections.data || []).filter(row => allowed(row.owner_id) && allowed(row.member_id));
      const visibleRequests = (requests.data || []).filter(row => allowed(row.owner_id) && allowed(row.requester_id)
        && (row.direction === null || (row.direction === 'share' ? row.owner_id : row.requester_id) !== user.id));
      const people = new Set([
        ...visibleConnections.map(row => row.owner_id === user.id ? row.member_id : row.owner_id),
        ...visibleRequests.filter(row => !(row.direction === 'share' ? row.owner_id === user.id : row.requester_id === user.id)
          || row.status === 'approved' || row.status === 'declined')
          .map(row => row.owner_id === user.id ? row.requester_id : row.owner_id),
      ]);
      const names: Record<string, string> = {};
      const nameFor = async (id: string) => {
        const name = await workspaceDisplayName(id);
        if (name) return name;
        const result = await admin.auth.admin.getUserById(id);
        return result.data.user ? displayName(result.data.user) : '';
      };
      await Promise.all([...people].map(async id => { names[id] = await nameFor(id); }));
      return json({ connections: visibleConnections, requests: visibleRequests, sent: outbox.data || [], names });
    }

    if (['send_request', 'respond_request', 'update_permissions'].includes(action)) {
      const direction = body.direction === 'access' || body.direction === 'share' ? body.direction : null;
      const id = action === 'update_permissions' ? body.connection_id : body.request_id;
      let owner: string | null = null;
      let member: string | null = null;
      let email: string | null = null;
      let operation = 'permissions';
      if (action === 'send_request') {
        email = cleanEmail(body.email);
        if (!direction || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email === cleanEmail(user.email)) {
          return json({ error: 'Enter a different account’s registered email address.' }, 400);
        }
        let target = pilot ? await pilotUserForEmail(email) : '';
        if (general) {
          const { data, error } = await admin.rpc('fc13_verified_recipient', { p_email: email });
          if (error) throw error;
          target = typeof data === 'string' ? data : '';
        } else if (!pilot) {
          for (let page = 1;; page++) {
            const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
            if (error) throw error;
            target = data.users.find(candidate => candidate.email_confirmed_at && cleanEmail(candidate.email) === email)?.id || '';
            if (target || data.users.length < 1000) break;
          }
        }
        if (target && allowed(target)) {
          owner = direction === 'share' ? user.id : target;
          member = direction === 'share' ? target : user.id;
        }
        operation = 'send';
      } else if (typeof id !== 'string' || !isId(id)) {
        return json({ error: 'A valid request or connection is required.' }, 400);
      } else if (action === 'respond_request') {
        if (!['approve', 'decline', 'cancel'].includes(body.decision)) return json({ error: 'Choose a valid response.' }, 400);
        operation = body.decision;
      }
      const permissions = selectedPermissions(body.permissions, operation === 'permissions');
      const { data, error } = await admin.rpc('fc13_family_action', {
        p_actor: user.id, p_action: operation, p_id: id || null, p_owner: owner, p_member: member,
        p_permissions: permissions, p_direction: direction, p_pilot: production,
        p_actor_name: await workspaceDisplayName(user.id) || displayName(user), p_email: email,
      });
      if (error) throw error;
      if (data === 'FORBIDDEN') return json({ error: 'This change requires permission from the account owner or request participant.' }, 403);
      if (data === 'CONFLICT') return json({ error: 'There is already a connection or pending request, or the request has been resolved.' }, 409);
      if (data === 'RATE_LIMIT') return json({ error: 'You’ve reached today’s Family Connect request limit. Try again later.' }, 429);
      if (data !== 'OK') return json({ error: 'Choose valid access permissions.' }, 400);
      const recipient = direction === 'share' ? member : owner;
      if (operation === 'send' && direction && email && recipient && Deno.env.get('WEB_PUSH_VAPID_PUBLIC_KEY')) {
        const task = deliverFamilyRequestPush(user.id, email, direction, recipient)
          .catch(() => console.warn('Family Connect device delivery could not be completed.'));
        const runtime = (globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil(task: Promise<unknown>): void } }).EdgeRuntime;
        runtime?.waitUntil(task);
      }
      return json(operation === 'send' ? { sent: true } : { updated: true });
    }

    if (action === 'list') {
      const { data, error } = await admin.from('family_connections')
        .select('id,owner_id,member_id,status,relationship_label,display_name,permissions,accepted_at,created_at,updated_at')
        .or(`owner_id.eq.${user.id},member_id.eq.${user.id}`)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return json({ connections: (data || []).filter(row => allowed(row.owner_id) && allowed(row.member_id)) });
    }

    if (action === 'create_invitation') {
      const email = cleanEmail(body.email);
      if (!email || !email.includes('@')) return json({ error: 'A valid invitee email is required.' }, 400);
      if (email === cleanEmail(user.email)) return json({ error: 'You cannot invite your own account.' }, 400);

      if (legacyPilot && !await pilotUserForEmail(email, legacyPilot)) return json({ error: 'That account is unavailable.' }, 403);
      const inviteToken = randomToken();
      const permissions = { ...permissionDefaults, ...(body.permissions && typeof body.permissions === 'object' ? body.permissions : {}) };
      const { data, error } = await admin.from('family_invitations').insert({
        owner_id: user.id,
        invitee_email: email,
        token_hash: await hashToken(inviteToken),
        permissions,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      }).select('id,invitee_email,status,permissions,expires_at,created_at').single();
      if (error) throw error;
      await admin.from('family_audit_events').insert({
        owner_id: user.id, actor_id: user.id, action: 'invitation_created',
        resource_type: 'family_invitation', resource_id: data.id,
        metadata: { invitee_email: email },
      });
      // The plaintext token is returned only at creation time. The database stores
      // only its SHA-256 digest; the client must deliver this token through the
      // approved invite link/channel.
      return json({ invitation: data, invite_token: inviteToken });
    }

    if (action === 'accept_invitation') {
      const inviteToken = typeof body.invite_token === 'string' ? body.invite_token.trim() : '';
      if (inviteToken.length < 32) return json({ error: 'Invalid invitation.' }, 400);
      const tokenHash = await hashToken(inviteToken);
      const { data: invitation, error: invitationError } = await admin.from('family_invitations')
        .select('id,owner_id,invitee_email,status,permissions,expires_at')
        .eq('token_hash', tokenHash).maybeSingle();
      if (invitationError) throw invitationError;
      if (!invitation || invitation.status !== 'pending' || new Date(invitation.expires_at).getTime() <= Date.now()) {
        return json({ error: 'This invitation is invalid or expired.' }, 400);
      }
      if (!allowed(invitation.owner_id) || cleanEmail(user.email) !== cleanEmail(invitation.invitee_email)) {
        return json({ error: 'Sign in with the invited email address to accept this invitation.' }, 403);
      }

      const acceptedAt = new Date().toISOString();
      const { data: claimedInvite, error: claimError } = await admin.from('family_invitations')
        .update({ status: 'accepted', accepted_by: user.id, accepted_at: acceptedAt })
        .eq('id', invitation.id).eq('status', 'pending')
        .select('id').maybeSingle();
      if (claimError) throw claimError;
      if (!claimedInvite) return json({ error: 'This invitation has already been used.' }, 409);

      const { data: connection, error: connectionError } = await admin.from('family_connections').upsert({
        owner_id: invitation.owner_id,
        member_id: user.id,
        status: 'active',
        permissions: invitation.permissions || permissionDefaults,
        invited_by: invitation.owner_id,
        accepted_at: acceptedAt,
      }, { onConflict: 'owner_id,member_id' })
        .select('id,owner_id,member_id,status,permissions,accepted_at,created_at,updated_at').single();
      if (connectionError) throw connectionError;
      await admin.from('family_audit_events').insert({
        owner_id: invitation.owner_id, actor_id: user.id, connection_id: connection.id,
        action: 'invitation_accepted', resource_type: 'family_connection', resource_id: connection.id,
      });
      return json({ connection });
    }

    if (action === 'create_request') {
      let ownerId = typeof body.owner_id === 'string' ? body.owner_id : '';
      const ownerEmail = cleanEmail(body.owner_email);
      if (!ownerId && ownerEmail && legacyPilot) {
        ownerId = await pilotUserForEmail(ownerEmail, legacyPilot);
        if (!ownerId) return json({ error: 'That account is unavailable.' }, 403);
      } else if (!ownerId && ownerEmail) {
        const { data: users, error: usersError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
        if (usersError) throw usersError;
        ownerId = users.users.find((candidate) => cleanEmail(candidate.email) === ownerEmail)?.id || '';
      }
      if (!ownerId || ownerId === user.id) return json({ error: 'A different account owner is required.' }, 400);
      if (!allowed(ownerId) || legacyPilot && !legacyPilot.has(ownerId)) return json({ error: 'That account is unavailable.' }, 403);
      const requestedPermissions = { ...permissionDefaults, ...(body.permissions && typeof body.permissions === 'object' ? body.permissions : {}) };
      const message = typeof body.message === 'string' ? body.message.trim().slice(0, 500) : null;
      const { data: request, error } = await admin.from('family_connection_requests').insert({
        requester_id: user.id,
        owner_id: ownerId,
        requested_permissions: requestedPermissions,
        message,
      }).select('id,requester_id,owner_id,status,requested_permissions,message,created_at,updated_at').single();
      if (error) {
        if (error.code === '23505') return json({ error: 'A pending connection request already exists.' }, 409);
        throw error;
      }
      await admin.from('family_audit_events').insert({
        owner_id: ownerId, actor_id: user.id, action: 'connection_request_created',
        resource_type: 'family_connection_request', resource_id: request.id,
      });
      return json({ request });
    }

    if (action === 'list_requests') {
      const { data: requests, error } = await admin.from('family_connection_requests')
        .select('*')
        .or(`owner_id.eq.${user.id},requester_id.eq.${user.id}`)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return json({ requests: (requests || []).filter(row => row.direction == null && allowed(row.owner_id) && allowed(row.requester_id)) });
    }

    if (action === 'decide_request') {
      const requestId = typeof body.request_id === 'string' ? body.request_id : '';
      const decision = body.decision === 'approve' ? 'approve' : body.decision === 'decline' ? 'decline' : '';
      if (!requestId || !decision) return json({ error: 'Request id and decision are required.' }, 400);
      const { data: request, error: requestError } = await admin.from('family_connection_requests')
        .select('*')
        .eq('id', requestId).maybeSingle();
      if (requestError) throw requestError;
      if (!request || request.direction != null || request.owner_id !== user.id || !allowed(request.requester_id) || legacyPilot && !legacyPilot.has(request.requester_id)) return json({ error: 'Only the account owner can decide this request.' }, 403);
      if (request.status !== 'pending') return json({ error: 'This request has already been decided.' }, 409);

      const decidedAt = new Date().toISOString();
      if (decision === 'decline') {
        const { data: declined, error } = await admin.from('family_connection_requests')
          .update({ status: 'declined', decided_by: user.id, decided_at: decidedAt })
          .eq('id', requestId).eq('status', 'pending')
          .select('id,status,decided_at').maybeSingle();
        if (error) throw error;
        if (!declined) return json({ error: 'This request has already been decided.' }, 409);
        await admin.from('family_audit_events').insert({
          owner_id: user.id, actor_id: user.id, action: 'connection_request_declined',
          resource_type: 'family_connection_request', resource_id: requestId,
        });
        return json({ request: declined });
      }

      const { data: approved, error: approveError } = await admin.from('family_connection_requests')
        .update({ status: 'approved', decided_by: user.id, decided_at: decidedAt })
        .eq('id', requestId).eq('status', 'pending')
        .select('id,status,decided_at').maybeSingle();
      if (approveError) throw approveError;
      if (!approved) return json({ error: 'This request has already been decided.' }, 409);

      const { data: connection, error: connectionError } = await admin.from('family_connections').upsert({
        owner_id: user.id,
        member_id: request.requester_id,
        status: 'active',
        permissions: request.requested_permissions || permissionDefaults,
        invited_by: user.id,
        accepted_at: decidedAt,
      }, { onConflict: 'owner_id,member_id' })
        .select('id,owner_id,member_id,status,permissions,accepted_at,created_at,updated_at').single();
      if (connectionError) throw connectionError;
      await admin.from('family_audit_events').insert({
        owner_id: user.id, actor_id: user.id, connection_id: connection.id,
        action: 'connection_request_approved', resource_type: 'family_connection', resource_id: connection.id,
        metadata: { request_id: requestId },
      });
      return json({ connection });
    }

    if (action === 'delegated_transaction') {
      const ownerId = typeof body.owner_id === 'string' ? body.owner_id : '';
      const operation = body.operation;
      const requestId = typeof body.request_id === 'string' ? body.request_id.trim() : '';
      const revision = body.expected_updated_at;
      if (!isId(ownerId) || !['create', 'edit', 'delete'].includes(operation) ||
          !requestId || requestId.length > 120 || !Number.isSafeInteger(revision) || revision < 0) {
        return json({ error: 'Valid owner, operation, request ID and workspace revision are required.' }, 400);
      }
      if (!allowed(ownerId)) return json({ error: 'That account is unavailable.' }, 403);
      const { data, error } = await admin.rpc('fc12_apply_delegated_transaction', {
        p_actor: user.id, p_owner: ownerId, p_operation: operation, p_revision: revision,
        p_request: requestId, p_transaction_id: typeof body.transaction_id === 'string' ? body.transaction_id : null,
        p_transaction: operation === 'delete' ? null : body.transaction ?? null,
      });
      if (error) throw error;
      const failures: Record<string, [number, string]> = {
        INVALID: [400, 'A valid delegated transaction is required.'],
        FORBIDDEN: [403, 'This account has not granted permission for this operation.'],
        MISSING: [404, 'The workspace or transaction was not found.'],
        REVISION_CONFLICT: [409, 'The account changed while you were editing. Refresh and try again.'],
        REQUEST_CONFLICT: [409, 'This request ID was already used for a different transaction.'],
      };
      if (data?.code !== 'OK') {
        const failure = failures[data?.code];
        if (!failure) throw Error('Unexpected delegated save acknowledgement.');
        return json({ error: failure[1], code: data.code }, failure[0]);
      }
      return json({
        owner_id: ownerId, operation, duplicate: data.duplicate, transaction_id: data.transaction_id,
        updated_at: data.updated_at, permissions: data.permissions, workspace: projectWorkspace(body.scope === 'native' && data.permissions?.lending !== true ? { ...data.workspace, lendItems: [] } : data.workspace),
      });
    }

    if (action === 'projection') {
      const targetOwnerId = typeof body.owner_id === 'string' ? body.owner_id : '';
      if (!targetOwnerId) return json({ error: 'Owner id is required.' }, 400);

      if (!allowed(targetOwnerId)) return json({ error: 'That account is unavailable.' }, 403);
      let projectionPermissions = permissionDefaults;
      if (targetOwnerId !== user.id) {
        const { data: connection, error: connectionError } = await admin.from('family_connections')
          .select('id,owner_id,member_id,status,permissions')
          .eq('owner_id', targetOwnerId).eq('member_id', user.id).eq('status', 'active')
          .maybeSingle();
        if (connectionError) throw connectionError;
        if (!connection || connection.permissions?.read !== true) {
          return json({ error: 'You do not have read access to this account.' }, 403);
        }
        projectionPermissions = { ...permissionDefaults, ...(connection.permissions || {}) };
      }

      const { data: row, error: workspaceError } = await admin.from('user_workspaces')
        .select('workspace,updated_at').eq('user_id', targetOwnerId).maybeSingle();
      if (workspaceError) throw workspaceError;
      const workspace = row?.workspace && typeof row.workspace === 'object' ? row.workspace as Record<string, unknown> : {};
      // Deliberately return only the financial projection. Integrations, tokens,
      // alert destinations and other account-private metadata never cross this boundary.
      return json({
        owner_id: targetOwnerId,
        updated_at: row?.updated_at || null,
        permissions: projectionPermissions,
        workspace: projectWorkspace(body.scope === 'native' && targetOwnerId !== user.id && projectionPermissions.lending !== true ? { ...workspace, lendItems: [] } : workspace),
      });
    }

    if (action === 'overview') {
      // Phase 4: return only the explicitly granted combined-reporting scope.
      // The signed-in actor stays the recipient; target owners never become
      // impersonated sessions and personal integrations are never included.
      const { data: connections, error: connectionsError } = await admin.from('family_connections')
        .select('id,owner_id,permissions,status,display_name,relationship_label')
        .eq('member_id', user.id).eq('status', 'active');
      if (connectionsError) throw connectionsError;
      const available = (connections || []).filter(connection => allowed(connection.owner_id));
      const eligible = available.filter((connection) =>
        connection.permissions?.read === true && connection.permissions?.combined_reporting === true
      );
      const members: Array<Record<string, unknown>> = [];
      for (const connection of eligible) {
        const { data: row, error: workspaceError } = await admin.from('user_workspaces')
          .select('workspace').eq('user_id', connection.owner_id).maybeSingle();
        if (workspaceError) throw workspaceError;
        const workspace = row?.workspace && typeof row.workspace === 'object' ? row.workspace as Record<string, unknown> : {};
        const transactions = Array.isArray(workspace.transactions) ? workspace.transactions as Record<string, unknown>[] : [];
        const today = new Date().toISOString().slice(0, 10);
        const month = today.slice(0, 7);
        const expenses = transactions.filter((transaction) =>
          typeof transaction.date === 'string' && (transaction.type === 'cash_expense' || transaction.type === 'card_expense' || transaction.type === 'expense')
        );
        const todaySpending = expenses.filter((transaction) => transaction.date === today)
          .reduce((sum, transaction) => sum + (Number(transaction.amount) || 0), 0);
        const monthSpending = expenses.filter((transaction) => typeof transaction.date === 'string' && transaction.date.startsWith(month))
          .reduce((sum, transaction) => sum + (Number(transaction.amount) || 0), 0);
        const sorted = transactions
          .filter((transaction) => typeof transaction.createdAt === 'number')
          .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
        const latest = sorted[0];
        const budget = workspace.budgetConfig && typeof workspace.budgetConfig === 'object'
          ? workspace.budgetConfig as Record<string, unknown> : {};
        const lowThreshold = Number(budget.lowCashThreshold || 0);
        const alert = lowThreshold > 0 && todaySpending >= lowThreshold
          ? { kind: 'spending', title: 'Important activity', detail: 'Today\'s spending crossed the configured alert threshold.' }
          : null;
        members.push({
          owner_id: connection.owner_id,
          connection_id: connection.id,
          display_name: connection.display_name || connection.relationship_label || null,
          currency: typeof workspace.currency === 'string' ? workspace.currency : 'LKR',
          today_spending: todaySpending,
          month_spending: monthSpending,
          last_activity: latest && typeof latest.createdAt === 'number' ? new Date(latest.createdAt).toISOString() : null,
          alert: connection.permissions?.notifications === true ? alert : null,
        });
        const { error: auditError } = await admin.from('family_audit_events').insert({
          owner_id: connection.owner_id, actor_id: user.id, connection_id: connection.id,
          action: 'family_overview_read', resource_type: 'family_overview',
          metadata: { member_count: 1 },
        });
        if (auditError) throw auditError;
      }
      return json({
        members,
        coverage: { included: members.length, available: available.length },
      });
    }

    if (action === 'assistant_query') {
      // SA3 compatibility contract: read-only, structured and target-account
      // aware. The browser never supplies a role or permission decision.
      const targetOwnerId = typeof body.owner_id === 'string' ? body.owner_id : '';
      const query = body.query === 'spending' || body.query === 'last_activity' || body.query === 'transactions' ? body.query : '';
      const period = body.period === 'today' || body.period === 'month' ? body.period : 'month';
      if (!targetOwnerId || !query) return json({ error: 'Owner and supported query are required.' }, 400);

      if (!allowed(targetOwnerId)) return json({ error: 'That account is unavailable.' }, 403);
      let connectionId: string | null = null;
      if (targetOwnerId !== user.id) {
        const { data: connection, error: connectionError } = await admin.from('family_connections')
          .select('id,permissions,status').eq('owner_id', targetOwnerId)
          .eq('member_id', user.id).eq('status', 'active').maybeSingle();
        if (connectionError) throw connectionError;
        if (!connection || connection.permissions?.read !== true || connection.permissions?.dashboard !== true) {
          return json({ error: 'This account is not authorized for assistant queries.' }, 403);
        }
        connectionId = connection.id;
      }

      const { data: row, error: workspaceError } = await admin.from('user_workspaces')
        .select('workspace').eq('user_id', targetOwnerId).maybeSingle();
      if (workspaceError) throw workspaceError;
      const workspace = row?.workspace && typeof row.workspace === 'object' ? row.workspace as Record<string, unknown> : {};
      const transactions = Array.isArray(workspace.transactions) ? workspace.transactions as Record<string, unknown>[] : [];
      const now = new Date();
      const today = now.toISOString().slice(0, 10);
      const month = today.slice(0, 7);
      const inPeriod = (transaction: Record<string, unknown>) => {
        if (typeof transaction.date !== 'string') return false;
        return period === 'today' ? transaction.date === today : transaction.date.startsWith(month);
      };
      const expenses = transactions.filter((transaction) =>
        inPeriod(transaction) && (transaction.type === 'cash_expense' || transaction.type === 'card_expense' || transaction.type === 'expense')
      );
      const safeRecent = transactions
        .filter((transaction) => typeof transaction.createdAt === 'number')
        .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
        .slice(0, 5)
        .map((transaction) => ({
          id: transaction.id,
          date: transaction.date,
          time: transaction.time,
          amount: Number(transaction.amount) || 0,
          category: transaction.category || 'Other',
          paymentMethod: transaction.paymentMethod || null,
          type: transaction.type,
        }));
      const result = query === 'spending'
        ? { total: expenses.reduce((sum, transaction) => sum + (Number(transaction.amount) || 0), 0), currency: workspace.currency || 'LKR', period }
        : query === 'last_activity'
          ? { activity: safeRecent[0] || null }
          : { transactions: safeRecent, count: transactions.length };
      const { error: auditError } = await admin.from('family_audit_events').insert({
        owner_id: targetOwnerId, actor_id: user.id, connection_id: connectionId,
        action: 'assistant_query', resource_type: 'family_assistant',
        metadata: { query, period, result_shape: query },
      });
      if (auditError) throw auditError;
      return json({
        protocol: 'fc12-sa3-v1',
        target: { owner_id: targetOwnerId, actor_id: user.id },
        query,
        result,
        write_policy: 'Read queries only. Any financial write must use delegated_transaction after explicit target and amount confirmation.',
      });
    }

    if (action === 'revoke') {
      const id = typeof body.connection_id === 'string' ? body.connection_id : '';
      if (!isId(id)) return json({ error: 'A valid connection ID is required.' }, 400);
      const { data, error } = await admin.rpc('fc12_revoke_connection', { p_actor: user.id, p_connection: id });
      if (error) throw error;
      if (!data) return json({ error: 'Only the account owner can revoke access.' }, 403);
      return json({ revoked: true });
    }

    return json({ error: 'Unsupported action.' }, 400);
  } catch (error) {
    console.error('family-access error', error);
    return json({ error: 'Family access service unavailable.' }, 503);
  }
});
