alter table public.web_push_subscriptions
 add column if not exists transactions_on boolean not null default true,
 add column if not exists reminders_on boolean not null default true,
 add column if not exists hide_amounts boolean not null default false;
grant select,insert,update,delete on public.web_push_subscriptions to authenticated;
grant select on public.notification_logs to authenticated;
create table if not exists public.sr_due_tickets (
 ticket uuid primary key default gen_random_uuid(),
 owner_id uuid not null references auth.users(id) on delete cascade,
 due date not null, created_at timestamptz not null default now(),
 unique(owner_id,due)
);
alter table public.sr_due_tickets enable row level security;
revoke all on public.sr_due_tickets from public,anon,authenticated;
grant select,update,delete on public.sr_due_tickets to service_role;
alter table public.sr_due_tickets add column if not exists claimed boolean not null default false;
