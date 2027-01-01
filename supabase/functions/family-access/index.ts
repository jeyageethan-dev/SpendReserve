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

    if (action === 'projection') {
      const targetOwnerId = typeof body.owner_id === 'string' ? body.owner_id : '';
      if (!targetOwnerId) return json({ error: 'Owner id is required.' }, 400);

      if (targetOwnerId !== user.id) {
        const { data: connection, error: connectionError } = await admin.from('family_connections')
          .select('id,owner_id,member_id,status,permissions')
          .eq('owner_id', targetOwnerId).eq('member_id', user.id).eq('status', 'active')
          .maybeSingle();
        if (connectionError) throw connectionError;
        if (!connection || connection.permissions?.read !== true) {
          return json({ error: 'You do not have read access to this account.' }, 403);
        }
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
