import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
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
  notifications: false,
  combined_reporting: false,
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers });

  try {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer /i, '');
    const { data: { user }, error: authError } = await admin.auth.getUser(token);
    if (authError || !user) return json({ error: 'Unauthorized' }, 401);

    const body = await req.json().catch(() => ({}));
    const action = typeof body.action === 'string' ? body.action : '';

    if (action === 'list') {
      const { data, error } = await admin.from('family_connections')
        .select('id,owner_id,member_id,status,relationship_label,display_name,permissions,accepted_at,created_at,updated_at')
        .or(`owner_id.eq.${user.id},member_id.eq.${user.id}`)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return json({ connections: data || [] });
    }

    if (action === 'create_invitation') {
      const email = cleanEmail(body.email);
      if (!email || !email.includes('@')) return json({ error: 'A valid invitee email is required.' }, 400);
      if (email === cleanEmail(user.email)) return json({ error: 'You cannot invite your own account.' }, 400);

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
      if (cleanEmail(user.email) !== cleanEmail(invitation.invitee_email)) {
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
      if (!ownerId && ownerEmail) {
        const { data: users, error: usersError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
        if (usersError) throw usersError;
        ownerId = users.users.find((candidate) => cleanEmail(candidate.email) === ownerEmail)?.id || '';
      }
      if (!ownerId || ownerId === user.id) return json({ error: 'A different account owner is required.' }, 400);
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
        .select('id,requester_id,owner_id,status,requested_permissions,message,decided_by,decided_at,created_at,updated_at')
        .or(`owner_id.eq.${user.id},requester_id.eq.${user.id}`)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return json({ requests: requests || [] });
    }

    if (action === 'decide_request') {
      const requestId = typeof body.request_id === 'string' ? body.request_id : '';
      const decision = body.decision === 'approve' ? 'approve' : body.decision === 'decline' ? 'decline' : '';
      if (!requestId || !decision) return json({ error: 'Request id and decision are required.' }, 400);
      const { data: request, error: requestError } = await admin.from('family_connection_requests')
        .select('id,requester_id,owner_id,status,requested_permissions')
        .eq('id', requestId).maybeSingle();
      if (requestError) throw requestError;
      if (!request || request.owner_id !== user.id) return json({ error: 'Only the account owner can decide this request.' }, 403);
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
      // Phase 3 delegated writes: the authenticated actor can write only through
      // this server-side path. The owner workspace never becomes the actor's
      // workspace, and the permission/revision checks are repeated at commit time.
      const targetOwnerId = typeof body.owner_id === 'string' ? body.owner_id : '';
      const operation = body.operation === 'create' || body.operation === 'edit' || body.operation === 'delete' ? body.operation : '';
      const requestId = typeof body.request_id === 'string' ? body.request_id.trim().slice(0, 120) : '';
      const expectedUpdatedAt = Number(body.expected_updated_at);
      if (!targetOwnerId || !operation || !requestId || !Number.isFinite(expectedUpdatedAt)) {
        return json({ error: 'Owner, operation, request id and workspace revision are required.' }, 400);
      }
      if (targetOwnerId === user.id) return json({ error: 'Use the normal owner workspace for this operation.' }, 400);

      const { data: connection, error: connectionError } = await admin.from('family_connections')
        .select('id,owner_id,member_id,status,permissions')
        .eq('owner_id', targetOwnerId).eq('member_id', user.id).eq('status', 'active').maybeSingle();
      if (connectionError) throw connectionError;
      const permissions = connection?.permissions && typeof connection.permissions === 'object' ? connection.permissions as Record<string, unknown> : {};
      const allowed = operation === 'create' ? permissions.create === true : operation === 'edit' ? permissions.edit === true : permissions.delete === true;
      if (!connection || !allowed) return json({ error: 'This account has not granted permission for this operation.' }, 403);

      // Idempotency is checked before touching the workspace. A retried request
      // returns the current projection and never creates a duplicate record.
      const { data: priorAudit, error: priorError } = await admin.from('family_audit_events')
        .select('id,metadata').eq('owner_id', targetOwnerId).eq('actor_id', user.id)
        .eq('action', 'delegated_transaction').filter('metadata->>request_id', 'eq', requestId)
        .limit(1).maybeSingle();
      if (priorError) throw priorError;

      const { data: row, error: workspaceError } = await admin.from('user_workspaces')
        .select('workspace,updated_at').eq('user_id', targetOwnerId).maybeSingle();
      if (workspaceError) throw workspaceError;
      const current = row?.workspace && typeof row.workspace === 'object' ? row.workspace as Record<string, unknown> : {};
      if (priorAudit) {
        return json({
          duplicate: true,
          operation,
          transaction_id: (priorAudit.metadata && typeof priorAudit.metadata === 'object' ? (priorAudit.metadata as Record<string, unknown>).transaction_id : body.transaction_id) || null,
          owner_id: targetOwnerId,
          updated_at: row?.updated_at || null,
          workspace: {
            version: current.version, updatedAt: current.updatedAt,
            transactions: Array.isArray(current.transactions) ? current.transactions : [],
            lendItems: Array.isArray(current.lendItems) ? current.lendItems : [],
            categories: Array.isArray(current.categories) ? current.categories : [],
            budgetConfig: current.budgetConfig || null, currency: current.currency || 'LKR',
            dateFormat: current.dateFormat || 'DD/MM/YYYY',
            profile: current.profile && typeof current.profile === 'object'
              ? { name: (current.profile as Record<string, unknown>).name || '' } : { name: '' },
          },
        });
      }
      const currentRevision = Number(current.updatedAt || 0);
      if (currentRevision !== expectedUpdatedAt) {
        return json({ error: 'The account changed while you were editing. Refresh and try again.', code: 'REVISION_CONFLICT' }, 409);
      }

      const transactions = Array.isArray(current.transactions) ? [...current.transactions] as Record<string, unknown>[] : [];
      const supplied = body.transaction && typeof body.transaction === 'object' ? body.transaction as Record<string, unknown> : {};
      let transactionId = typeof body.transaction_id === 'string' ? body.transaction_id : '';
      if (operation === 'create') {
        transactionId = 'tx-' + crypto.randomUUID();
        const amount = Number(supplied.amount);
        if (!Number.isFinite(amount) || amount <= 0 || typeof supplied.date !== 'string' || typeof supplied.type !== 'string') {
          return json({ error: 'A valid transaction is required.' }, 400);
        }
        transactions.unshift({
          ...supplied,
          id: transactionId,
          createdAt: Date.now(),
          fc12OwnerId: targetOwnerId,
          fc12ActorId: user.id,
        });
      } else {
        if (!transactionId) return json({ error: 'Transaction id is required.' }, 400);
        const index = transactions.findIndex((item) => item && item.id === transactionId);
        if (index < 0) return json({ error: 'Transaction was not found in the owner account.' }, 404);
        if (operation === 'delete') {
          transactions.splice(index, 1);
        } else {
          const amount = Number(supplied.amount);
          if (!Number.isFinite(amount) || amount <= 0 || typeof supplied.date !== 'string' || typeof supplied.type !== 'string') {
            return json({ error: 'A valid transaction is required.' }, 400);
          }
          const existing = transactions[index];
          transactions[index] = {
            ...existing,
            ...supplied,
            id: transactionId,
            createdAt: existing.createdAt,
            fc12OwnerId: targetOwnerId,
            fc12ActorId: user.id,
          };
        }
      }

      const nextRevision = Math.max(Date.now(), currentRevision + 1);
      const nextWorkspace = { ...current, version: 1, updatedAt: nextRevision, owner: targetOwnerId, transactions };
      const { error: saveError } = await admin.from('user_workspaces').update({ workspace: nextWorkspace }).eq('user_id', targetOwnerId);
      if (saveError) throw saveError;
      const { error: auditError } = await admin.from('family_audit_events').insert({
        owner_id: targetOwnerId, actor_id: user.id, connection_id: connection.id,
        action: 'delegated_transaction', resource_type: 'transaction', resource_id: transactionId,
        metadata: { request_id: requestId, operation, transaction_id: transactionId, previous_updated_at: currentRevision },
      });
      if (auditError) throw auditError;

      const result = {
        owner_id: targetOwnerId, updated_at: row?.updated_at || null,
        workspace: {
          version: nextWorkspace.version, updatedAt: nextWorkspace.updatedAt,
          transactions, lendItems: Array.isArray(current.lendItems) ? current.lendItems : [],
          categories: Array.isArray(current.categories) ? current.categories : [],
          budgetConfig: current.budgetConfig || null, currency: current.currency || 'LKR',
          dateFormat: current.dateFormat || 'DD/MM/YYYY',
          profile: current.profile && typeof current.profile === 'object'
            ? { name: (current.profile as Record<string, unknown>).name || '' } : { name: '' },
        },
      };
      return json({ ...result, duplicate: Boolean(priorAudit), operation, transaction_id: transactionId });
    }

    if (action === 'projection') {
      const targetOwnerId = typeof body.owner_id === 'string' ? body.owner_id : '';
      if (!targetOwnerId) return json({ error: 'Owner id is required.' }, 400);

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
        workspace: {
          version: workspace.version,
          updatedAt: workspace.updatedAt,
          transactions: Array.isArray(workspace.transactions) ? workspace.transactions : [],
          lendItems: Array.isArray(workspace.lendItems) ? workspace.lendItems : [],
          categories: Array.isArray(workspace.categories) ? workspace.categories : [],
          budgetConfig: workspace.budgetConfig || null,
          currency: workspace.currency || 'LKR',
          dateFormat: workspace.dateFormat || 'DD/MM/YYYY',
          profile: workspace.profile && typeof workspace.profile === 'object'
            ? { name: (workspace.profile as Record<string, unknown>).name || '' }
            : { name: '' },
        },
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
      const eligible = (connections || []).filter((connection) =>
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
          typeof transaction.date === 'string' && transaction.type === 'cash_expense' || transaction.type === 'card_expense'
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
        await admin.from('family_audit_events').insert({
          owner_id: connection.owner_id, actor_id: user.id, connection_id: connection.id,
          action: 'family_overview_read', resource_type: 'family_overview',
          metadata: { member_count: 1 },
        });
      }
      return json({
        members,
        coverage: { included: members.length, available: (connections || []).length },
      });
    }

    if (action === 'assistant_query') {
      // SA3 compatibility contract: read-only, structured and target-account
      // aware. The browser never supplies a role or permission decision.
      const targetOwnerId = typeof body.owner_id === 'string' ? body.owner_id : '';
      const query = body.query === 'spending' || body.query === 'last_activity' || body.query === 'transactions' ? body.query : '';
      const period = body.period === 'today' || body.period === 'month' ? body.period : 'month';
      if (!targetOwnerId || !query) return json({ error: 'Owner and supported query are required.' }, 400);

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
      await admin.from('family_audit_events').insert({
        owner_id: targetOwnerId, actor_id: user.id, connection_id: connectionId,
        action: 'assistant_query', resource_type: 'family_assistant',
        metadata: { query, period, result_shape: query },
      });
      return json({
        protocol: 'fc12-sa3-v1',
        target: { owner_id: targetOwnerId, actor_id: user.id },
        query,
        result,
        write_policy: 'Read queries only. Any financial write must use delegated_transaction after explicit target and amount confirmation.',
      });
    }

    if (action === 'revoke') {
      const connectionId = typeof body.connection_id === 'string' ? body.connection_id : '';
      if (!connectionId) return json({ error: 'Connection id is required.' }, 400);
      const { data: connection, error: lookupError } = await admin.from('family_connections')
        .select('id,owner_id,member_id,status').eq('id', connectionId).maybeSingle();
      if (lookupError) throw lookupError;
      if (!connection || connection.owner_id !== user.id) return json({ error: 'Only the account owner can revoke access.' }, 403);
      const { error } = await admin.from('family_connections').update({
        status: 'revoked', revoked_at: new Date().toISOString(),
      }).eq('id', connectionId).eq('owner_id', user.id);
      if (error) throw error;
      await admin.from('family_audit_events').insert({
        owner_id: user.id, actor_id: user.id, connection_id: connectionId,
        action: 'connection_revoked', resource_type: 'family_connection', resource_id: connectionId,
      });
      return json({ revoked: true });
    }

    return json({ error: 'Unsupported action.' }, 400);
  } catch (error) {
    console.error('family-access error', error);
    return json({ error: 'Family access service unavailable.' }, 503);
  }
});
