-- Workspace writes use explicit compare-and-save, including for the owner.
-- Read-only workspace RLS remains in force. Apply with the matching clients.
revoke insert, update, delete, truncate on public.user_workspaces from public, anon, authenticated;
grant select on public.user_workspaces to authenticated;

create schema if not exists private;
create table if not exists public.spenddesk_validated_accounts (
  user_id uuid primary key,
  enrolled_at timestamptz not null default now()
);
alter table public.spenddesk_validated_accounts enable row level security;
revoke all on public.spenddesk_validated_accounts from public, anon, authenticated;
grant select on public.spenddesk_validated_accounts to authenticated;
grant select, insert, delete on public.spenddesk_validated_accounts to service_role;
drop policy if exists spenddesk_read_own_enrollment on public.spenddesk_validated_accounts;
create policy spenddesk_read_own_enrollment on public.spenddesk_validated_accounts
  for select to authenticated using ((select auth.uid()) = user_id);

create function private.fc12_compare_save(
  p_user_id uuid, p_email text, p_expected jsonb, p_next jsonb
) returns text
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_current jsonb;
  v_revision bigint;
  v_next_revision bigint;
begin
  if jsonb_typeof(p_next) is distinct from 'object'
      or p_next->>'version' is distinct from '1'
      or p_next->>'owner' is distinct from p_email
      or jsonb_typeof(p_next->'transactions') is distinct from 'array'
      or jsonb_typeof(p_next->'lendItems') is distinct from 'array'
      or jsonb_typeof(p_next->'categories') is distinct from 'array'
      or jsonb_typeof(p_next->'budgetConfig') is distinct from 'object'
      or jsonb_typeof(p_next->'updatedAt') is distinct from 'number'
      or coalesce(p_next->>'updatedAt', '') !~ '^[0-9]{1,15}$' then
    raise exception 'Invalid workspace' using errcode = '22023';
  end if;
  v_next_revision := (p_next->>'updatedAt')::bigint;

  select workspace into v_current from public.user_workspaces
  where user_id = p_user_id for update;
  if not found then
    if p_expected is not null or v_next_revision <= 0 then return 'conflict'; end if;
    insert into public.user_workspaces(user_id, workspace, updated_at)
    values(p_user_id, p_next, clock_timestamp()) on conflict(user_id) do nothing;
    if found then return 'saved'; end if;
    select workspace into v_current from public.user_workspaces where user_id = p_user_id for update;
  end if;
  if v_current = p_next then return 'already_saved'; end if;
  if v_current is distinct from p_expected then return 'conflict'; end if;
  v_revision := case when v_current->>'updatedAt' ~ '^[0-9]{1,15}$'
    then (v_current->>'updatedAt')::bigint else 0 end;
  if v_next_revision <= v_revision then return 'conflict'; end if;

  update public.user_workspaces set workspace = p_next, updated_at = clock_timestamp()
  where user_id = p_user_id;
  return 'saved';
end;
$$;

revoke all on function private.fc12_compare_save(uuid,text,jsonb,jsonb) from public, anon, authenticated, service_role;

create or replace function public.spenddesk_compare_save_v203(
  p_user_id uuid, p_expected jsonb, p_next jsonb
) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_email text;
begin
  if v_actor is null or v_actor is distinct from p_user_id
      or auth.jwt()->>'is_anonymous' = 'true'
      or exists (select 1 from public.spenddesk_validated_accounts where user_id = v_actor) then
    raise exception 'Account requires its authorized save path' using errcode = '42501';
  end if;
  select lower(btrim(email)) into v_email from auth.users where id = v_actor;
  if coalesce(v_email, '') = '' then
    raise exception 'Account email required' using errcode = '42501';
  end if;
  return private.fc12_compare_save(v_actor,v_email,p_expected,p_next);
end;
$$;
revoke all on function public.spenddesk_compare_save_v203(uuid,jsonb,jsonb) from public, anon;
grant execute on function public.spenddesk_compare_save_v203(uuid,jsonb,jsonb) to authenticated;

create or replace function public.spenddesk_compare_save_validated(
  p_user_id uuid, p_email text, p_expected jsonb, p_next jsonb
) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  -- Keep the existing validated Edge transport exclusive for enrolled owners.
  select lower(btrim(u.email)) into v_email
  from auth.users u join public.spenddesk_validated_accounts a on a.user_id = u.id
  where u.id = p_user_id;
  if coalesce(v_email, '') = '' or v_email is distinct from p_email then
    raise exception 'Validated workspace unavailable' using errcode = '42501';
  end if;
  if pg_column_size(p_next) > 2000000 then
    raise exception 'Invalid workspace' using errcode = '22023';
  end if;
  return private.fc12_compare_save(p_user_id,v_email,p_expected,p_next);
end;
$$;
revoke all on function public.spenddesk_compare_save_validated(uuid,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.spenddesk_compare_save_validated(uuid,text,jsonb,jsonb) to service_role;

create unique index fc12_delegated_request_once
  on public.family_audit_events (owner_id, actor_id, request_id)
  where action = 'delegated_transaction' and request_id is not null;

-- The Edge Function verifies the Auth session and supplies its actor ID.
-- Take the workspace row first, then lock and recheck the connection. Revocation
-- only locks the connection. If it commits while a writer waits for the ledger,
-- the writer sees the refreshed revoked row before making any financial change.
create function public.fc12_apply_delegated_transaction(
  p_actor uuid, p_owner uuid, p_operation text, p_revision bigint,
  p_request text, p_transaction_id text, p_transaction jsonb
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_connection public.family_connections%rowtype;
  v_prior public.family_audit_events%rowtype;
  v_workspace jsonb;
  v_records jsonb;
  v_existing jsonb;
  v_record jsonb;
  v_revision bigint;
  v_updated_at timestamptz;
  v_email text;
  v_permission text;
  v_id text := p_transaction_id;
  v_date date;
  v_now bigint;
  v_hash text;
begin
  if p_actor is null or p_owner is null or p_actor = p_owner or p_revision is null
      or p_revision < 0 or p_revision > 999999999999999
      or p_operation is null or p_operation not in ('create','edit','delete')
      or p_request is null or char_length(p_request) not between 1 and 120
      or (p_operation <> 'create' and coalesce(p_transaction_id, '') = '') then
    return jsonb_build_object('code','INVALID');
  end if;
  v_permission := case p_operation when 'create' then 'create' when 'edit' then 'edit' else 'delete' end;
  -- Unauthorized users never take a ledger lock. This precheck provides no write authority.
  if not exists (
    select 1 from public.family_connections where owner_id = p_owner and member_id = p_actor
      and status = 'active' and permissions->v_permission = 'true'::jsonb
  ) then return jsonb_build_object('code','FORBIDDEN'); end if;

  select workspace, updated_at into v_workspace, v_updated_at from public.user_workspaces
  where user_id = p_owner for update;
  select * into v_connection from public.family_connections
  where owner_id = p_owner and member_id = p_actor for update;
  if not found or v_connection.status <> 'active'
      or v_connection.permissions->v_permission is distinct from 'true'::jsonb then
    return jsonb_build_object('code','FORBIDDEN');
  end if;
  if v_workspace is null then return jsonb_build_object('code','MISSING'); end if;

  v_hash := encode(sha256(convert_to(jsonb_build_array(p_operation,p_revision,p_transaction_id,p_transaction)::text,'UTF8')),'hex');
  select * into v_prior from public.family_audit_events
  where owner_id = p_owner and actor_id = p_actor and action = 'delegated_transaction' and request_id = p_request;
  if found then
    if v_prior.metadata->>'payload_hash' is distinct from v_hash then
      return jsonb_build_object('code','REQUEST_CONFLICT');
    end if;
    return jsonb_build_object('code','OK','duplicate',true,'transaction_id',v_prior.resource_id,
      'workspace',v_workspace,'updated_at',v_updated_at,'permissions',v_connection.permissions);
  end if;

  v_revision := case when v_workspace->>'updatedAt' ~ '^[0-9]{1,15}$'
    then (v_workspace->>'updatedAt')::bigint else 0 end;
  if v_revision <> p_revision then return jsonb_build_object('code','REVISION_CONFLICT'); end if;
  v_records := coalesce(v_workspace->'transactions','[]'::jsonb);
  if jsonb_typeof(v_records) <> 'array' then return jsonb_build_object('code','INVALID'); end if;
  if p_operation <> 'create' then
    select value into v_existing from jsonb_array_elements(v_records) where value->>'id' = v_id limit 1;
    if not found then return jsonb_build_object('code','MISSING'); end if;
    if v_existing->>'salarySource' = 'Salary' or v_existing ? 'salaryMovement'
        or v_existing ? 'salaryPrincipalId' or v_existing->'isCarryForward' = 'true'::jsonb then
      return jsonb_build_object('code','FORBIDDEN');
    end if;
  end if;

  if p_operation <> 'delete' then
    if jsonb_typeof(p_transaction) is distinct from 'object'
        or jsonb_typeof(p_transaction->'amount') is distinct from 'number'
        or coalesce(p_transaction->>'type','') not in ('cash_expense','card_expense','cash_added')
        or coalesce(p_transaction->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or coalesce(p_transaction->>'paymentMethod','') not in ('Cash','Card','Bank Transfer')
        or jsonb_typeof(p_transaction->'category') is distinct from 'string'
        or coalesce(jsonb_typeof(p_transaction->'notes'),'string') <> 'string' then
      return jsonb_build_object('code','INVALID');
    end if;
    if (p_transaction->>'amount')::numeric <= 0
        or (p_transaction->>'amount')::numeric > 9999999999999
        or round((p_transaction->>'amount')::numeric, 2) <> (p_transaction->>'amount')::numeric then
      return jsonb_build_object('code','INVALID');
    end if;
    begin
      v_date := (p_transaction->>'date')::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      return jsonb_build_object('code','INVALID');
    end;
    if to_char(v_date,'YYYY-MM-DD') <> p_transaction->>'date' then return jsonb_build_object('code','INVALID'); end if;
    select jsonb_object_agg(key,value) into v_record from jsonb_each(p_transaction)
      where key in ('amount','type','date','time','category','paymentMethod','notes','receiptImage','receiptMetadata');
  end if;

  v_now := greatest(floor(extract(epoch from clock_timestamp()) * 1000)::bigint, v_revision + 1);
  if p_operation = 'create' then
    v_id := 'tx-' || gen_random_uuid()::text;
    v_record := v_record || jsonb_build_object('id',v_id,'createdAt',v_now,'fc12OwnerId',p_owner,'fc12ActorId',p_actor);
    v_records := jsonb_build_array(v_record) || v_records;
  elsif p_operation = 'edit' then
    v_record := v_existing || v_record || jsonb_build_object('fc12OwnerId',p_owner,'fc12ActorId',p_actor);
    select jsonb_agg(case when value->>'id' = v_id then v_record else value end order by ordinality)
      into v_records from jsonb_array_elements(v_records) with ordinality;
  else
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into v_records
      from jsonb_array_elements(v_records) with ordinality where value->>'id' is distinct from v_id;
    v_workspace := jsonb_set(v_workspace,'{deletedTxIds}',
      case when jsonb_typeof(v_workspace->'deletedTxIds') = 'array' then v_workspace->'deletedTxIds' else '[]'::jsonb end
        || jsonb_build_array(v_id));
  end if;

  select lower(btrim(email)) into v_email from auth.users where id = p_owner;
  if coalesce(v_email,'') = '' then return jsonb_build_object('code','MISSING'); end if;
  v_workspace := v_workspace || jsonb_build_object('version',1,'owner',v_email,'updatedAt',v_now,'transactions',v_records);
  update public.user_workspaces set workspace = v_workspace, updated_at = clock_timestamp()
    where user_id = p_owner returning updated_at into v_updated_at;
  insert into public.family_audit_events(owner_id,actor_id,connection_id,action,resource_type,resource_id,request_id,metadata)
    values(p_owner,p_actor,v_connection.id,'delegated_transaction','transaction',v_id,p_request,
      jsonb_build_object('request_id',p_request,'operation',p_operation,'transaction_id',v_id,
        'payload_hash',v_hash,'previous_updated_at',v_revision));
  return jsonb_build_object('code','OK','duplicate',false,'transaction_id',v_id,
    'workspace',v_workspace,'updated_at',v_updated_at,'permissions',v_connection.permissions);
end;
$$;

create function public.fc12_revoke_connection(p_actor uuid, p_connection uuid)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_connection public.family_connections%rowtype;
begin
  select * into v_connection from public.family_connections
    where id = p_connection and owner_id = p_actor for update;
  if not found then return false; end if;
  if v_connection.status = 'revoked' then return true; end if;
  update public.family_connections set status = 'revoked', revoked_at = clock_timestamp() where id = p_connection;
  insert into public.family_audit_events(owner_id,actor_id,connection_id,action,resource_type,resource_id)
    values(p_actor,p_actor,p_connection,'connection_revoked','family_connection',p_connection::text);
  return true;
end;
$$;

revoke all on function public.fc12_apply_delegated_transaction(uuid,uuid,text,bigint,text,text,jsonb) from public, anon, authenticated;
revoke all on function public.fc12_revoke_connection(uuid,uuid) from public, anon, authenticated;
grant execute on function public.fc12_apply_delegated_transaction(uuid,uuid,text,bigint,text,text,jsonb) to service_role;
grant execute on function public.fc12_revoke_connection(uuid,uuid) to service_role;
