create table if not exists public.web_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  device_name text,
  platform text,
  browser text,
  enabled boolean not null default true,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  income_expense boolean not null default true,
  salary boolean not null default true,
  lending boolean not null default true,
  daily_summary boolean not null default false,
  weekly_report boolean not null default true,
  backup_sync boolean not null default true,
  quiet_hours_start time,
  quiet_hours_end time,
  privacy_mode boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null default 'system',
  title text not null,
  body text not null,
  url text,
  data jsonb not null default '{}'::jsonb,
  status text not null default 'queued',
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists web_push_subscriptions_user_idx on public.web_push_subscriptions(user_id, enabled);
create index if not exists notification_logs_user_created_idx on public.notification_logs(user_id, created_at desc);

alter table public.web_push_subscriptions enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.notification_logs enable row level security;

drop policy if exists "push subscriptions own rows" on public.web_push_subscriptions;
create policy "push subscriptions own rows" on public.web_push_subscriptions for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "notification preferences own row" on public.notification_preferences;
create policy "notification preferences own row" on public.notification_preferences for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "notification logs own rows" on public.notification_logs;
create policy "notification logs own rows" on public.notification_logs for select using (auth.uid() = user_id);
