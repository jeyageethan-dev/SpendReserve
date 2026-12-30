create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
-- 09:00 Colombo. At most one notification per user for all payments due today.
select cron.schedule('sr-due-colombo','30 3 * * *',$job$
 delete from public.sr_due_tickets where created_at<now()-interval '7 days';
 with pending as (
 insert into public.sr_due_tickets(owner_id,due)
 select w.user_id,(now() at time zone 'Asia/Colombo')::date from public.user_workspaces w
 where exists(select 1 from public.web_push_subscriptions s where s.user_id=w.user_id and s.enabled and s.reminders_on)
 and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(w.workspace->'lendItems')='array' then w.workspace->'lendItems' else '[]'::jsonb end) l
 where l->>'status'='pending' and l->>'dueDate'=to_char(now() at time zone 'Asia/Colombo','YYYY-MM-DD')
 and not(coalesce(w.workspace->'deletedLendIds','[]'::jsonb) ? (l->>'id')))
 on conflict do nothing returning ticket)
 select net.http_post(url:='https://nlomzcogrzaejbwnhmjx.supabase.co/functions/v1/sr-payment-due',body:=jsonb_build_object('ticket',ticket),timeout_milliseconds:=30000) from pending;
$job$);
