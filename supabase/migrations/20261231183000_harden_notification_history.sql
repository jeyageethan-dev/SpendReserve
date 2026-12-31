-- N18.6: allow an authenticated owner to update read state and clear only
-- their own notification history. Financial tables are intentionally untouched.
alter table public.notification_preferences
  add column if not exists inbox_cleared_at timestamptz;

grant select, insert, update on public.notification_preferences to authenticated;
grant select, update on public.notification_logs to authenticated;

drop policy if exists "notification logs own updates" on public.notification_logs;
create policy "notification logs own updates"
  on public.notification_logs for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "notification preferences own insert" on public.notification_preferences;
create policy "notification preferences own insert"
  on public.notification_preferences for insert
  with check (auth.uid() = user_id);

drop policy if exists "notification preferences own updates" on public.notification_preferences;
create policy "notification preferences own updates"
  on public.notification_preferences for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
