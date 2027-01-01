-- This production overlay is applied transactionally with the compatible FC12 DDL.
-- Empty by default. Enrollment is a separately verified operator action.
create schema if not exists private;
create table if not exists private.fc12_production_pilot (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table private.fc12_production_pilot enable row level security;
revoke all on private.fc12_production_pilot from public, anon, authenticated, service_role;

create or replace function public.fc12_production_pilot_ids()
returns uuid[] language sql stable security definer set search_path = ''
as $$
  select case when count(*) = 2 then array_agg(user_id order by user_id) else array[]::uuid[] end
  from private.fc12_production_pilot;
$$;
revoke all on function public.fc12_production_pilot_ids() from public, anon, authenticated;
grant execute on function public.fc12_production_pilot_ids() to service_role;

create or replace function public.fc12_production_pilot_enrolled()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists(select 1 from private.fc12_production_pilot where user_id = (select auth.uid()));
$$;
revoke all on function public.fc12_production_pilot_enrolled() from public, anon;
grant execute on function public.fc12_production_pilot_enrolled() to authenticated;

-- Only enrolled accounts move off legacy direct writes. All other accounts
-- retain their existing grants, ownership policies and integration paths.
create policy fc12_pilot_requires_cas_insert on public.user_workspaces
as restrictive for insert to authenticated
with check (not (select public.fc12_production_pilot_enrolled()));
create policy fc12_pilot_requires_cas_update on public.user_workspaces
as restrictive for update to authenticated
using (not (select public.fc12_production_pilot_enrolled()))
with check (not (select public.fc12_production_pilot_enrolled()));
create policy fc12_pilot_requires_cas_delete on public.user_workspaces
as restrictive for delete to authenticated
using (not (select public.fc12_production_pilot_enrolled()));

-- The API performs the complete entitlement, connection and projection checks.
-- Existing browser roles cannot query production family records directly.
revoke select on public.family_connections, public.family_invitations,
  public.family_connection_requests, public.family_audit_events from public, anon, authenticated;
