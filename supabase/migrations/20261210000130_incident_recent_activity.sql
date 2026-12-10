-- Existing structured actions stay intact. A plain details edit can record
-- activity without copying descriptions or other customer data into the log.
alter table public.ticket_history
  drop constraint ticket_history_action_check,
  add constraint ticket_history_action_check check (action in (
    'created', 'assigned', 'reassigned', 'category_changed', 'theme_changed',
    'flow_changed', 'status_changed', 'closed', 'reopened', 'trashed', 'restored', 'updated'
  ));

-- The team hierarchy is explicit. Roles grant capabilities but never imply a
-- support agent reports to every supervisor. No membership is seeded.
create table public.support_supervisors (
  support_id uuid primary key references public.profiles(id) on delete cascade,
  supervisor_id uuid not null references public.profiles(id) on delete cascade,
  check (support_id <> supervisor_id)
);
alter table public.support_supervisors enable row level security;
revoke all on table public.support_supervisors from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.support_supervisors to service_role;
create index support_supervisors_supervisor_idx on public.support_supervisors(supervisor_id);

-- Merely suspending an account pauses access. A role change ends that
-- relationship so re-promoting an account cannot restore old team scope.
create function public.clear_support_supervisor_on_role_change()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
declare
  previous_role text := coalesce(old.role_key, old.role);
  next_role text := coalesce(new.role_key, new.role);
begin
  if previous_role is distinct from next_role then
    if previous_role = 'soporte' then
      delete from public.support_supervisors where support_id = old.id;
    elsif previous_role = 'supervisor' then
      delete from public.support_supervisors where supervisor_id = old.id;
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.clear_support_supervisor_on_role_change()
  from public, anon, authenticated;
create trigger clear_support_supervisor_on_role_change
  after update of role, role_key on public.profiles
  for each row execute function public.clear_support_supervisor_on_role_change();

create function public.support_supervisor_for(p_actor uuid, p_support uuid)
returns uuid
language plpgsql stable security invoker set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = p_actor and coalesce(p.role_key, p.role) = 'admin'
      and p.suspended_at is null and p.deleted_at is null
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.profiles p
    where p.id = p_support and coalesce(p.role_key, p.role) = 'soporte' and p.deleted_at is null
  ) then
    raise exception 'support_not_found' using errcode = 'C0030';
  end if;
  return (select s.supervisor_id from public.support_supervisors s where s.support_id = p_support);
end;
$$;

create function public.set_support_supervisor(p_actor uuid, p_support uuid, p_supervisor uuid)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
begin
  -- Serialize against profile edits for this pair. A shared order prevents
  -- competing assignments for one person from taking locks in reverse.
  perform 1 from public.profiles p
  where p.id in (p_actor, p_support, p_supervisor)
  order by p.id
  for no key update;
  perform public.support_supervisor_for(p_actor, p_support);
  if p_supervisor is null then
    delete from public.support_supervisors s where s.support_id = p_support;
    return null;
  end if;
  if not exists (
    select 1 from public.profiles p
    where p.id = p_support and p.suspended_at is null
  ) then
    raise exception 'support_inactive' using errcode = 'C0031';
  end if;
  if not exists (
    select 1 from public.profiles p
    where p.id = p_supervisor and coalesce(p.role_key, p.role) = 'supervisor'
      and p.suspended_at is null and p.deleted_at is null
  ) then
    raise exception 'invalid_supervisor' using errcode = 'C0032';
  end if;

  insert into public.support_supervisors(support_id, supervisor_id)
  values (p_support, p_supervisor)
  on conflict (support_id) do update set supervisor_id = excluded.supervisor_id;
  return p_supervisor;
end;
$$;

create function public.recent_incident_activity(p_actor uuid)
returns table (
  id text,
  ticket_id uuid,
  ticket_name text,
  actor_name text,
  action text,
  created_at timestamptz
)
language sql stable security invoker set search_path = ''
as $$
  with viewer as (
    select coalesce(p.role_key, p.role) as role_key
    from public.profiles p
    where p.id = p_actor and p.suspended_at is null and p.deleted_at is null
  ), visible_tickets as (
    select t.id, t.name, v.role_key
    from public.tickets t
    cross join viewer v
    where t.deleted_at is null and (
      v.role_key = 'admin'
      or (v.role_key = 'soporte' and t.assigned_to = p_actor)
      or (
        v.role_key = 'supervisor' and exists (
          select 1 from public.support_supervisors team
          join public.profiles member on member.id = team.support_id
          where team.supervisor_id = p_actor and team.support_id = t.assigned_to
            and coalesce(member.role_key, member.role) = 'soporte'
            and member.suspended_at is null and member.deleted_at is null
        )
      )
    )
  ), actor_scope as (
    select p.id, p.display_name,
      coalesce(p.role_key, p.role) = 'admin'
      or (
        coalesce(p.role_key, p.role) = 'supervisor'
        and p.suspended_at is null and p.deleted_at is null
        and exists (
          select 1 from public.support_supervisors team
          where team.support_id = p_actor and team.supervisor_id = p.id
        )
      ) as visible_to_support
    from public.profiles p
  ), events as (
    select 'history:' || h.id::text as id, t.id as ticket_id, t.name as ticket_name,
           p.display_name as actor_name, h.action, h.created_at
    from visible_tickets t
    join public.ticket_history h on h.ticket_id = t.id
    join actor_scope p on p.id = h.actor_id
    where h.created_at >= now() - interval '14 days'
      and (t.role_key <> 'soporte' or p.visible_to_support)
    union all
    select 'reply:' || m.id::text, t.id, t.name, p.display_name, 'replied'::text, m.created_at
    from visible_tickets t
    join public.ticket_messages m on m.ticket_id = t.id
    join actor_scope p on p.id = m.author_id
    where m.created_at >= now() - interval '14 days'
      and (t.role_key <> 'soporte' or p.visible_to_support)
  )
  select e.id, e.ticket_id, e.ticket_name, e.actor_name, e.action, e.created_at
  from events e
  order by e.created_at desc, e.id desc
  limit 12;
$$;

revoke execute on function public.support_supervisor_for(uuid, uuid),
  public.set_support_supervisor(uuid, uuid, uuid), public.recent_incident_activity(uuid)
  from public, anon, authenticated;
grant execute on function public.support_supervisor_for(uuid, uuid),
  public.set_support_supervisor(uuid, uuid, uuid), public.recent_incident_activity(uuid)
  to service_role;
