alter table public.family_connection_requests
  add column direction text check (direction in ('access', 'share'));

create schema if not exists private;
create table private.fc13_outgoing_requests (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id) on delete cascade,
  target_email text not null,
  direction text not null check (direction in ('access', 'share')),
  status text not null default 'pending' check (status in ('pending','approved','declined','cancelled')),
  created_at timestamptz not null default now()
);
alter table private.fc13_outgoing_requests enable row level security;
revoke all on private.fc13_outgoing_requests from public, anon, authenticated, service_role;
create unique index fc13_pending_outgoing_request on private.fc13_outgoing_requests(sender_id, target_email, direction)
  where status = 'pending';

create function public.fc13_outbox(p_actor uuid) returns table (
  id uuid, target_email text, direction text, status text, created_at timestamptz
) language sql stable security definer set search_path = ''
as $$
  select o.id, o.target_email, o.direction, o.status, o.created_at
  from private.fc13_outgoing_requests o where o.sender_id = p_actor order by o.created_at desc;
$$;
revoke all on function public.fc13_outbox(uuid) from public, anon, authenticated;
grant execute on function public.fc13_outbox(uuid) to service_role;

create function public.fc13_family_action(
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
  grant_permissions jsonb;
  notification_title text;
  notification_body text;
  label text := coalesce(nullif(trim(left(p_actor_name, 80)), ''), 'A family member');
begin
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
  if p_pilot and v_owner_id is not null and v_member_id is not null then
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
