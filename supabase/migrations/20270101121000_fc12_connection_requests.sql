-- FC12 manager-initiated connection requests.
create table if not exists public.family_connection_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending','approved','declined','cancelled')),
  requested_permissions jsonb not null default '{"read":true,"create":false,"edit":false,"delete":false,"manage_connections":false}'::jsonb,
  message text,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint family_connection_requests_distinct_users check (requester_id <> owner_id),
  constraint family_connection_requests_permissions_object check (jsonb_typeof(requested_permissions) = 'object')
);

create unique index if not exists family_connection_requests_pending_unique
  on public.family_connection_requests(requester_id, owner_id)
  where status = 'pending';
create index if not exists family_connection_requests_owner_idx
  on public.family_connection_requests(owner_id, status, created_at desc);
create index if not exists family_connection_requests_requester_idx
  on public.family_connection_requests(requester_id, status, created_at desc);

drop trigger if exists family_connection_requests_touch_updated_at on public.family_connection_requests;
create trigger family_connection_requests_touch_updated_at
before update on public.family_connection_requests
for each row execute function public.family_touch_updated_at();

alter table public.family_connection_requests enable row level security;
drop policy if exists family_connection_requests_participant_select on public.family_connection_requests;
create policy family_connection_requests_participant_select
on public.family_connection_requests for select to authenticated
using (owner_id = auth.uid() or requester_id = auth.uid());

revoke all on public.family_connection_requests from anon;
revoke insert, update, delete on public.family_connection_requests from authenticated;
grant select on public.family_connection_requests to authenticated;
