-- Ship the release controls with the public rollout off. The production cutover
-- flips the singleton row after the edge function and CAS path are verified.
create table private.fc13_rollout (
  singleton boolean primary key default true check (singleton),
  general_enabled boolean not null default false
);
alter table private.fc13_rollout enable row level security;
revoke all on private.fc13_rollout from public, anon, authenticated, service_role;
insert into private.fc13_rollout default values;

create function public.fc13_family_connect_general() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select general_enabled from private.fc13_rollout where singleton), false);
$$;
revoke all on function public.fc13_family_connect_general() from public, anon, authenticated;
grant execute on function public.fc13_family_connect_general() to authenticated, service_role;

-- All current clients save with compare-and-save. When delegated writes become
-- available to everyone, a legacy blind write must not overwrite a newer ledger.
create policy fc13_general_requires_cas_insert on public.user_workspaces
  as restrictive for insert to authenticated
  with check (not (select public.fc13_family_connect_general()));
create policy fc13_general_requires_cas_update on public.user_workspaces
  as restrictive for update to authenticated
  using (not (select public.fc13_family_connect_general()))
  with check (not (select public.fc13_family_connect_general()));
create policy fc13_general_requires_cas_delete on public.user_workspaces
  as restrictive for delete to authenticated
  using (not (select public.fc13_family_connect_general()));

-- Exact recipient lookup is internal to the authenticated Edge Function.
-- Ambiguous addresses must not select another identity implicitly.
create function public.fc13_verified_recipient(p_email text) returns uuid
language sql stable security definer set search_path = ''
as $$
  select case when count(*) = 1 then (array_agg(u.id))[1] end
  from (
    select id from auth.users
    where lower(email) = p_email and email_confirmed_at is not null
      and not is_anonymous and deleted_at is null
    limit 2
  ) u;
$$;
revoke all on function public.fc13_verified_recipient(text) from public, anon, authenticated;
grant execute on function public.fc13_verified_recipient(text) to service_role;

create index fc13_outgoing_sender_recent on private.fc13_outgoing_requests(sender_id, created_at desc);

create or replace function public.fc12_apply_delegated_transaction(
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
  general_enabled boolean;
  enrolled integer;
begin
  if p_actor is null or p_owner is null or p_actor = p_owner or p_revision is null
      or p_revision < 0 or p_revision > 999999999999999
      or p_operation is null or p_operation not in ('create','edit','delete')
      or p_request is null or char_length(p_request) not between 1 and 120
      or (p_operation <> 'create' and coalesce(p_transaction_id, '') = '') then
    return jsonb_build_object('code','INVALID');
  end if;
  -- The rollout flag and pilot memberships remain stable for the whole write.
  select r.general_enabled into general_enabled from private.fc13_rollout r where r.singleton for share;
  if general_enabled is distinct from true and to_regclass('private.fc12_production_pilot') is not null then
    execute 'select count(*) from (select user_id from private.fc12_production_pilot
      where user_id in ($1,$2) order by user_id for key share) as enrolled'
      into enrolled using p_actor, p_owner;
    if enrolled <> 2 then return jsonb_build_object('code','FORBIDDEN'); end if;
  end if;
  v_permission := case p_operation when 'create' then 'create' when 'edit' then 'edit' else 'delete' end;
  -- Unauthorized users never take a ledger lock. This precheck provides no write authority.
  if not exists (
    select 1 from public.family_connections where owner_id = p_owner and member_id = p_actor
      and status = 'active' and permissions->'read' = 'true'::jsonb and permissions->v_permission = 'true'::jsonb
  ) then return jsonb_build_object('code','FORBIDDEN'); end if;

  select workspace, updated_at into v_workspace, v_updated_at from public.user_workspaces
  where user_id = p_owner for update;
  select * into v_connection from public.family_connections
  where owner_id = p_owner and member_id = p_actor for update;
  if not found or v_connection.status <> 'active'
      or v_connection.permissions->'read' is distinct from 'true'::jsonb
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

create or replace function public.fc13_family_action(
  p_actor uuid, p_action text, p_id uuid, p_owner uuid, p_member uuid,
  p_permissions jsonb, p_direction text, p_pilot boolean, p_actor_name text, p_email text
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  outbox_id uuid;
  request_row public.family_connection_requests%rowtype;
  connection_row public.family_connections%rowtype;
  v_owner_id uuid;
  v_member_id uuid;
  v_sender_id uuid;
  recipient_id uuid;
  status_after text;
  general_enabled boolean;
  grant_permissions jsonb;
  notification_title text;
  notification_body text;
  label text := coalesce(nullif(trim(left(p_actor_name, 80)), ''), 'A family member');
begin
  select r.general_enabled into general_enabled from private.fc13_rollout r where r.singleton for share;
  if p_action = 'send' then
    v_owner_id := p_owner;
    v_member_id := p_member;
    v_sender_id := p_actor;
    if v_owner_id is null or v_member_id is null then recipient_id := null;
    elsif p_direction = 'access' and p_actor = v_member_id then recipient_id := v_owner_id;
    elsif p_direction = 'share' and p_actor = v_owner_id then recipient_id := v_member_id;
    else return 'FORBIDDEN';
    end if;
  elsif p_action = 'permissions' then
    select c.* into connection_row from public.family_connections c where c.id = p_id;
    if not found or connection_row.owner_id <> p_actor then return 'FORBIDDEN'; end if;
    v_owner_id := connection_row.owner_id;
    v_member_id := connection_row.member_id;
  elsif p_action in ('approve', 'decline', 'cancel') then
    select r.* into request_row from public.family_connection_requests r where r.id = p_id;
    if not found then
      if p_action = 'cancel' then
        update private.fc13_outgoing_requests o set status = 'cancelled'
          where o.id = p_id and o.sender_id = p_actor and o.status = 'pending';
        if found then return 'OK'; end if;
      end if;
      return 'FORBIDDEN';
    end if;
    v_owner_id := request_row.owner_id;
    v_member_id := request_row.requester_id;
    v_sender_id := case when request_row.direction = 'share' then v_owner_id else v_member_id end;
    recipient_id := case when v_sender_id = v_owner_id then v_member_id else v_owner_id end;
    if p_actor <> (case when p_action = 'cancel' then v_sender_id else recipient_id end) then return 'FORBIDDEN'; end if;
  else
    return 'INVALID';
  end if;

  if v_owner_id = v_member_id or p_actor is null then return 'INVALID'; end if;
  if p_pilot and general_enabled is distinct from true and v_owner_id is not null and v_member_id is not null then
    execute 'select count(*) from (select user_id from private.fc12_production_pilot
      where user_id in ($1,$2) order by user_id for key share) as enrolled'
      into status_after using v_owner_id, v_member_id;
    if status_after <> '2' then return 'FORBIDDEN'; end if;
  end if;

  if p_permissions is not null and (
    pg_catalog.jsonb_typeof(p_permissions) <> 'object'
    or exists (select from pg_catalog.jsonb_each(p_permissions) k where pg_catalog.jsonb_typeof(k.value) <> 'boolean')
    or (p_permissions -> 'read' is distinct from 'true'::jsonb and
      (p_permissions -> 'create' = 'true'::jsonb or p_permissions -> 'edit' = 'true'::jsonb or p_permissions -> 'delete' = 'true'::jsonb or p_permissions -> 'lending' = 'true'::jsonb))
  ) then return 'INVALID'; end if;

  if p_action = 'permissions' then
    if p_permissions is null then return 'INVALID'; end if;
    update public.family_connections c set permissions = c.permissions || p_permissions
    where c.id = p_id and c.owner_id = p_actor and c.status = 'active'
    returning c.* into connection_row;
    if not found then return 'CONFLICT'; end if;
    insert into public.family_audit_events(owner_id, actor_id, connection_id, action, resource_type)
      values (v_owner_id, p_actor, p_id, 'permissions_updated', 'family_connection');
    return 'OK';
  end if;

  if p_action = 'send' then
    if p_permissions -> 'read' is distinct from 'true'::jsonb then return 'INVALID'; end if;
    if exists (select from public.family_connections c where c.owner_id = v_owner_id and c.member_id = v_member_id and c.status = 'active') then
      return 'CONFLICT';
    end if;
    -- Bound notification volume per sender, including concurrent requests.
    if general_enabled then
      perform pg_catalog.pg_advisory_xact_lock(13013, pg_catalog.hashtext(p_actor::text));
      if (select count(*) from (select 1 from private.fc13_outgoing_requests
        where sender_id = p_actor and created_at > clock_timestamp() - interval '24 hours'
        limit 30) as recent) >= 30 then return 'RATE_LIMIT'; end if;
    end if;
    -- The sender receives the same receipt even when delivery is unavailable.
    -- Keep the recipient ID and delivery state private until they respond.
    insert into private.fc13_outgoing_requests(sender_id, target_email, direction)
      values (p_actor, p_email, p_direction)
      on conflict (sender_id, target_email, direction) where status = 'pending' do nothing
      returning id into outbox_id;
    if not found then return 'CONFLICT'; end if;
    if recipient_id is null then return 'OK'; end if;
    insert into public.family_connection_requests (id, owner_id, requester_id, requested_permissions, direction)
      values (outbox_id, v_owner_id, v_member_id, p_permissions, p_direction)
      on conflict (requester_id, owner_id) where status = 'pending' do nothing
      returning * into request_row;
    if not found then return 'OK'; end if;
    notification_title := case when p_direction = 'share' then 'Family Connect invitation' else 'Family Connect request' end;
    notification_body := label || case when p_direction = 'share' then ' invited you to access their account.' else ' requested access to your account.' end;
  else
    select r.* into request_row from public.family_connection_requests r where r.id = p_id for update;
    if not found or request_row.status <> 'pending' then return 'CONFLICT'; end if;
    if p_action = 'approve' then
      grant_permissions := case when request_row.direction = 'share' then request_row.requested_permissions else p_permissions end;
      if grant_permissions -> 'read' is distinct from 'true'::jsonb then return 'INVALID'; end if;
      insert into public.family_connections as c (owner_id, member_id, permissions, invited_by)
        values (v_owner_id, v_member_id, grant_permissions, v_sender_id)
        on conflict on constraint family_connections_owner_id_member_id_key do nothing
        returning c.* into connection_row;
      if not found then
        update public.family_connections c set permissions = grant_permissions, status = 'active',
          invited_by = v_sender_id, accepted_at = now(), revoked_at = null
        where c.owner_id = v_owner_id and c.member_id = v_member_id and c.status <> 'active'
        returning c.* into connection_row;
        if not found then return 'CONFLICT'; end if;
      end if;
    end if;
    status_after := case p_action when 'approve' then 'approved' when 'decline' then 'declined' else 'cancelled' end;
    update public.family_connection_requests r set status = status_after, decided_by = p_actor, decided_at = now() where r.id = p_id;
    update private.fc13_outgoing_requests o set status = status_after where o.id = p_id;
    if p_action <> 'cancel' then
      recipient_id := v_sender_id;
      notification_title := 'Family Connect ' || case when p_action = 'approve' then 'accepted' else 'declined' end;
      notification_body := label || case when p_action = 'approve' then ' accepted' else ' declined' end || ' your Family Connect request.';
    end if;
  end if;

  if notification_title is not null then
    insert into public.notification_logs(user_id, type, title, body, url, data, status)
      values (recipient_id, 'family_connect', notification_title, notification_body,
        case when p_action = 'send' then '?route=family-connect&request=' || request_row.id else '?route=family-connect' end,
        pg_catalog.jsonb_build_object('request_id', request_row.id), 'sent');
  end if;
  insert into public.family_audit_events(owner_id, actor_id, connection_id, action, resource_type, resource_id)
    values (v_owner_id, p_actor, connection_row.id, 'fc13_' || p_action, 'family_connection_request', request_row.id::text);
  return 'OK';
end;
$$;

revoke all on function public.fc13_family_action(uuid,text,uuid,uuid,uuid,jsonb,text,boolean,text,text) from public, anon, authenticated;
grant execute on function public.fc13_family_action(uuid,text,uuid,uuid,uuid,jsonb,text,boolean,text,text) to service_role;
