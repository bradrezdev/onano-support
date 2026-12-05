-- Operational subscriptions and outbox are intentionally outside the public
-- business-data backup. Restoring a backup must not notify real devices.
create schema crm_push;
revoke all on schema crm_push from public, anon, authenticated, service_role;

create table crm_push.subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  registered_at timestamptz not null default now(),
  last_test_at timestamptz
);
create index on crm_push.subscriptions (profile_id);
create table crm_push.outbox (
  message_id uuid primary key,
  conversation_id uuid not null,
  created_at timestamptz not null default now(),
  available_at timestamptz not null default now(),
  attempts smallint not null default 0,
  lease uuid,
  delivered uuid[] not null default '{}',
  done boolean not null default false
);
create index on crm_push.outbox (available_at) where not done;
create index on crm_push.outbox (created_at);

create function public.crm_push_enqueue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- The public-only scratch dump deliberately excludes operational state;
  -- a restored trigger must not enqueue or break an insert there.
  if to_regclass('crm_push.outbox') is null then
    return new;
  end if;
  if new.direction = 'in' and new.twilio_sid is not null and exists (
    select 1 from public.conversations c where c.id = new.conversation_id and c.channel = 'whatsapp'
  ) then
    -- Keep the inactive VAPID case bounded even if no scheduler runs.
    delete from crm_push.outbox expired where expired.message_id in (
      select o.message_id from crm_push.outbox o where o.created_at <= now() - interval '15 minutes'
      order by o.created_at limit 25 for update skip locked
    );
    if not exists (select 1 from crm_push.subscriptions) then
      return new;
    end if;
    insert into crm_push.outbox (message_id, conversation_id) values (new.id, new.conversation_id)
    on conflict (message_id) do nothing;
  end if;
  return new;
end;
$$;
create trigger crm_push_enqueue after insert on public.messages
for each row execute function public.crm_push_enqueue();

create function public.crm_push_register(p_profile uuid, p_endpoint text, p_p256dh text, p_auth text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  -- Serialize the per-account limit, including concurrent registrations.
  perform pg_advisory_xact_lock(hashtextextended(p_profile::text, 49));
  if (select count(*) from crm_push.subscriptions where profile_id = p_profile and endpoint <> p_endpoint) >= 10 then
    return false;
  end if;
  insert into crm_push.subscriptions as s (profile_id, endpoint, p256dh, auth)
  values (p_profile, p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set
    id = case when (s.profile_id,s.p256dh,s.auth) is distinct from (excluded.profile_id,excluded.p256dh,excluded.auth)
      then gen_random_uuid() else s.id end,
    profile_id = excluded.profile_id, p256dh = excluded.p256dh, auth = excluded.auth,
    registered_at = case when (s.profile_id,s.p256dh,s.auth) is distinct from (excluded.profile_id,excluded.p256dh,excluded.auth)
      then now() else s.registered_at end
  where s.profile_id = excluded.profile_id;
  return found;
end;
$$;

create function public.crm_push_unsubscribe(p_profile uuid, p_endpoint text)
returns void language sql security definer set search_path = '' as $$
  delete from crm_push.subscriptions where profile_id = p_profile and endpoint = p_endpoint;
$$;
create function public.crm_push_drop(p_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from crm_push.subscriptions where id = p_id;
$$;
create function public.crm_push_test(p_profile uuid, p_endpoint text)
returns table(id uuid, endpoint text, p256dh text, auth text)
language sql security definer set search_path = '' as $$
  update crm_push.subscriptions s set last_test_at = now()
  where s.profile_id = p_profile and s.endpoint = p_endpoint
  and (s.last_test_at is null or s.last_test_at <= now() - interval '30 seconds')
  returning s.id, s.endpoint, s.p256dh, s.auth;
$$;

create function public.crm_push_claim()
returns table(message_id uuid, conversation_id uuid, lease uuid, attempts smallint)
language plpgsql security definer set search_path = '' as $$
begin
  delete from crm_push.outbox expired where expired.message_id in (
    select o.message_id from crm_push.outbox o where o.created_at <= now() - interval '15 minutes'
    order by o.created_at limit 250 for update skip locked
  );
  return query
    update crm_push.outbox o set lease = gen_random_uuid(), available_at = now() + interval '2 minutes',
      attempts = o.attempts + 1
    where o.message_id in (
      select q.message_id from crm_push.outbox q where not q.done and q.attempts < 5
        and q.created_at > now() - interval '15 minutes' and q.available_at <= now()
      order by q.available_at, q.message_id limit 4 for update skip locked
    )
    returning o.message_id, o.conversation_id, o.lease, o.attempts;
end;
$$;

create function public.crm_push_recipients(p_message uuid, p_lease uuid)
returns table(id uuid, endpoint text, p256dh text, auth text)
language sql security definer set search_path = '' as $$
  select s.id, s.endpoint, s.p256dh, s.auth
  from crm_push.outbox o
  join public.conversations c on c.id = o.conversation_id
  join crm_push.subscriptions s on not (s.id = any(o.delivered))
  join public.profiles p on p.id = s.profile_id and p.suspended_at is null and p.deleted_at is null
  where o.message_id = p_message and o.lease = p_lease and not o.done and o.available_at > now()
    and s.registered_at <= o.created_at
    and 'conversation.read' = any(public.resolve_permissions(p.id))
    and (
      p.id = c.assigned_agent_id
      or (c.assigned_agent_id is null and p.role_key = 'supervisor'
        and 'conversation.reassign' = any(public.resolve_permissions(p.id)))
    )
  order by s.id limit 21;
$$;

create function public.crm_push_complete(p_message uuid, p_lease uuid, p_delivered uuid[], p_retry boolean)
returns void language sql security definer set search_path = '' as $$
  update crm_push.outbox o set
    delivered = o.delivered || p_delivered,
    done = o.attempts >= 5 or not p_retry,
    available_at = now() + (interval '15 seconds' * power(2, o.attempts - 1)),
    lease = null
  where o.message_id = p_message and o.lease = p_lease;
$$;

revoke execute on function public.crm_push_enqueue() from public, anon, authenticated;
revoke execute on function public.crm_push_register(uuid,text,text,text),
  public.crm_push_unsubscribe(uuid,text), public.crm_push_drop(uuid), public.crm_push_test(uuid,text),
  public.crm_push_claim(), public.crm_push_recipients(uuid,uuid), public.crm_push_complete(uuid,uuid,uuid[],boolean)
from public, anon, authenticated;
grant execute on function public.crm_push_register(uuid,text,text,text),
  public.crm_push_unsubscribe(uuid,text), public.crm_push_drop(uuid), public.crm_push_test(uuid,text),
  public.crm_push_claim(), public.crm_push_recipients(uuid,uuid), public.crm_push_complete(uuid,uuid,uuid[],boolean)
to service_role;
