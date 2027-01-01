-- FC12 Phase 1: secure account switching foundation
-- Additive only. Existing financial storage and owner-only workspace RLS remain unchanged.

create extension if not exists pgcrypto;

create table if not exists public.family_invitations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  invitee_email text not null,
  token_hash text not null unique,
  status text not null default 'pending'
    check (status in ('pending','accepted','declined','expired','cancelled','revoked')),
  permissions jsonb not null default '{"read":true,"create":false,"edit":false,"delete":false,"manage_connections":false}'::jsonb,
  expires_at timestamptz not null,
  accepted_by uuid references auth.users(id) on delete set null,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint family_invitations_email_check check (length(trim(invitee_email)) > 3),
  constraint family_invitations_token_check check (length(token_hash) >= 32)
);

create index if not exists family_invitations_owner_status_idx
  on public.family_invitations(owner_id, status, created_at desc);
create index if not exists family_invitations_email_status_idx
  on public.family_invitations(lower(invitee_email), status);

create table if not exists public.family_connections (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active'
    check (status in ('active','revoked','disconnected')),
  relationship_label text,
  display_name text,
  permissions jsonb not null default '{"read":true,"create":false,"edit":false,"delete":false,"manage_connections":false}'::jsonb,
  invited_by uuid references auth.users(id) on delete set null,
  accepted_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint family_connections_distinct_users check (owner_id <> member_id),
  constraint family_connections_permissions_object check (jsonb_typeof(permissions) = 'object'),
  unique (owner_id, member_id)
);

create index if not exists family_connections_owner_status_idx
  on public.family_connections(owner_id, status, created_at desc);
create index if not exists family_connections_member_status_idx
  on public.family_connections(member_id, status, created_at desc);

create table if not exists public.family_audit_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid references public.family_connections(id) on delete set null,
  action text not null,
  resource_type text not null,
  resource_id text,
  request_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint family_audit_events_metadata_object check (jsonb_typeof(metadata) = 'object')
);

create index if not exists family_audit_events_owner_created_idx
  on public.family_audit_events(owner_id, created_at desc);
create index if not exists family_audit_events_actor_created_idx
  on public.family_audit_events(actor_id, created_at desc);
create index if not exists family_audit_events_request_idx
  on public.family_audit_events(request_id)
  where request_id is not null;

create or replace function public.family_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists family_invitations_touch_updated_at on public.family_invitations;
create trigger family_invitations_touch_updated_at
before update on public.family_invitations
for each row execute function public.family_touch_updated_at();

drop trigger if exists family_connections_touch_updated_at on public.family_connections;
create trigger family_connections_touch_updated_at
before update on public.family_connections
for each row execute function public.family_touch_updated_at();

alter table public.family_invitations enable row level security;
alter table public.family_connections enable row level security;
alter table public.family_audit_events enable row level security;

drop policy if exists family_invitations_owner_select on public.family_invitations;
create policy family_invitations_owner_select
on public.family_invitations for select to authenticated
using (owner_id = auth.uid());

drop policy if exists family_invitations_owner_insert on public.family_invitations;
create policy family_invitations_owner_insert
on public.family_invitations for insert to authenticated
with check (owner_id = auth.uid());

drop policy if exists family_invitations_owner_update on public.family_invitations;
create policy family_invitations_owner_update
on public.family_invitations for update to authenticated
using (owner_id = auth.uid())
with check (owner_id = auth.uid());

drop policy if exists family_invitations_owner_delete on public.family_invitations;
create policy family_invitations_owner_delete
on public.family_invitations for delete to authenticated
using (owner_id = auth.uid());

drop policy if exists family_connections_participant_select on public.family_connections;
create policy family_connections_participant_select
on public.family_connections for select to authenticated
using (owner_id = auth.uid() or member_id = auth.uid());

drop policy if exists family_connections_owner_insert on public.family_connections;
create policy family_connections_owner_insert
on public.family_connections for insert to authenticated
with check (owner_id = auth.uid() and owner_id <> member_id);

drop policy if exists family_connections_owner_update on public.family_connections;
create policy family_connections_owner_update
on public.family_connections for update to authenticated
using (owner_id = auth.uid())
with check (owner_id = auth.uid() and owner_id <> member_id);

drop policy if exists family_connections_owner_delete on public.family_connections;
create policy family_connections_owner_delete
on public.family_connections for delete to authenticated
using (owner_id = auth.uid());

drop policy if exists family_audit_events_participant_select on public.family_audit_events;
create policy family_audit_events_participant_select
on public.family_audit_events for select to authenticated
using (owner_id = auth.uid() or actor_id = auth.uid());

revoke all on public.family_invitations from anon;
revoke all on public.family_connections from anon;
revoke all on public.family_audit_events from anon;
grant select, insert, update, delete on public.family_invitations to authenticated;
grant select, insert, update, delete on public.family_connections to authenticated;
grant select on public.family_audit_events to authenticated;
