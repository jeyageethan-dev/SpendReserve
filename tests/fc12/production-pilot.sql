-- Run against the isolated FC12 database inside a transaction, after applying
-- the generated production plan. The caller rolls the transaction back.
insert into auth.users (id, email, email_confirmed_at) values
  ('a1000000-0000-4000-8000-000000000001', 'pilot-a@example.test', now()),
  ('a1000000-0000-4000-8000-000000000002', 'pilot-b@example.test', now()),
  ('a1000000-0000-4000-8000-000000000003', 'legacy@example.test', now());
do $$
begin
  if public.fc12_production_pilot_ids() <> array[]::uuid[] then
    raise exception 'Pilot defaults to disabled';
  end if;
end;
$$;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000003', true);
insert into public.user_workspaces (user_id, workspace) values
  ('a1000000-0000-4000-8000-000000000003', '{"owner":"legacy@example.test"}'::jsonb);
update public.user_workspaces set workspace = workspace || '{"legacyWrite":true}'
where user_id = 'a1000000-0000-4000-8000-000000000003';
reset role;
do $$
begin
  if (select workspace->>'legacyWrite' from public.user_workspaces
      where user_id = 'a1000000-0000-4000-8000-000000000003') is distinct from 'true' then
    raise exception 'Existing nonpilot workspace write failed';
  end if;
end;
$$;
insert into private.fc12_production_pilot values
  ('a1000000-0000-4000-8000-000000000001'),
  ('a1000000-0000-4000-8000-000000000002');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000001', true);
do $$
begin
  if not public.fc12_production_pilot_enrolled() then raise exception 'Pilot member not recognized'; end if;
  begin
    insert into public.user_workspaces (user_id, workspace) values (auth.uid(), '{}'::jsonb);
    raise exception 'Pilot bypassed the workspace CAS';
  exception when insufficient_privilege then null;
  end;
  if public.spenddesk_compare_save_v203(auth.uid(), null,
    '{"version":1,"owner":"pilot-a@example.test","updatedAt":1,"transactions":[],"lendItems":[],"categories":[],"budgetConfig":{}}'::jsonb
  ) <> 'saved' then raise exception 'Pilot owner save failed'; end if;
  if has_table_privilege(current_user, 'public.family_connections', 'SELECT') then
    raise exception 'Browser roles must use the authorized family API';
  end if;
end;
$$;
reset role;
insert into public.spenddesk_validated_accounts (user_id) values
  ('a1000000-0000-4000-8000-000000000002');
insert into public.family_connections (owner_id, member_id, permissions)
values ('a1000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000001',
        '{"read":true,"create":true}'::jsonb);
set local role service_role;
do $$
begin
  if cardinality(public.fc12_production_pilot_ids()) <> 2 then raise exception 'Pilot must identify exactly two users'; end if;
  declare
    snapshot jsonb := '{"version":1,"owner":"pilot-b@example.test","updatedAt":1,"transactions":[],"lendItems":[],"categories":[],"budgetConfig":{}}';
    owner_id uuid := 'a1000000-0000-4000-8000-000000000002';
    member_id uuid := 'a1000000-0000-4000-8000-000000000001';
    result jsonb;
  begin
    if public.spenddesk_compare_save_validated(owner_id, 'pilot-b@example.test', null, snapshot)
        <> 'saved' then raise exception 'Existing validated owner save failed'; end if;
    result := public.fc12_apply_delegated_transaction(member_id, owner_id, 'create', 1, 'approved-create', null,
      '{"amount":15,"type":"cash_added","date":"2027-01-01","paymentMethod":"Cash","category":"Other"}');
    if result->>'code' is distinct from 'OK' or
       result->'workspace'->'transactions'->0->>'fc12ActorId' is distinct from member_id::text
       or result->'workspace'->>'owner' is distinct from 'pilot-b@example.test' then
      raise exception 'Delegated financial write or attribution failed';
    end if;
    if public.spenddesk_compare_save_validated(owner_id, 'pilot-b@example.test', snapshot,
        snapshot || '{"updatedAt":2}'::jsonb) <> 'conflict' then
      raise exception 'Existing validated save overwrote a delegated transaction';
    end if;
  end;
  if public.fc12_apply_delegated_transaction(
    'a1000000-0000-4000-8000-000000000003','a1000000-0000-4000-8000-000000000001',
    'delete',1,'pilot-denial','test',null
  )->>'code' is distinct from 'FORBIDDEN' then raise exception 'Outsider bypassed database pilot'; end if;
end;
$$;
reset role;
select 'PASS production pilot preserves legacy writes and requires opt-in, CAS and API isolation';
