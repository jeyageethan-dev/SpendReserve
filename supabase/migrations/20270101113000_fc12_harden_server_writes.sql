-- FC12 hardening: all invitation/connection mutations stay behind family-access.
drop policy if exists family_invitations_owner_insert on public.family_invitations;
drop policy if exists family_invitations_owner_update on public.family_invitations;
drop policy if exists family_invitations_owner_delete on public.family_invitations;
drop policy if exists family_connections_owner_insert on public.family_connections;
drop policy if exists family_connections_owner_update on public.family_connections;
drop policy if exists family_connections_owner_delete on public.family_connections;

revoke insert, update, delete on public.family_invitations from authenticated;
revoke insert, update, delete on public.family_connections from authenticated;
revoke insert, update, delete on public.family_audit_events from authenticated;
grant select on public.family_invitations to authenticated;
grant select on public.family_connections to authenticated;
grant select on public.family_audit_events to authenticated;
