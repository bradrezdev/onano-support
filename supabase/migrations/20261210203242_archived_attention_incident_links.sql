-- An archived conversation is immutable, except for an explicit incident
-- link made by the archive action. Keep the same guard on all note writes
-- and on incident creation from a conversation that just closed.
create or replace function public.require_active_attention_write()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
declare
  v_status text;
begin
  if new.conversation_id is not null then
    select c.status into v_status from public.conversations c
     where c.id = new.conversation_id for update;
    if v_status = 'closed' then
      if tg_table_schema = 'public' and tg_table_name = 'conversation_tickets' then
        if current_setting('crm.archived_attention_link', true) =
          new.conversation_id::text || ':' || new.ticket_id::text || ':' || new.linked_by::text then
          return new;
        end if;
      end if;
      raise exception 'conversation_finalized' using errcode = 'C0015';
    end if;
  end if;
  return new;
end;
$$;

create function public.link_archived_attention_incident(
  p_conversation_id uuid,
  p_ticket_id uuid,
  p_actor_id uuid
)
returns setof public.conversation_tickets
language plpgsql security invoker set search_path = ''
as $$
declare
  v_chat public.conversations%rowtype;
  v_actor_role text;
begin
  select c.* into v_chat from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'C0003';
  end if;

  select coalesce(p.role_key, p.role) into v_actor_role
  from public.profiles p where p.id = p_actor_id and p.suspended_at is null and p.deleted_at is null
  for share;
  if v_actor_role is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_actor_role not in ('supervisor', 'admin') and v_chat.assigned_agent_id is distinct from p_actor_id then
    -- Lock the active assignment against a simultaneous transfer or closure.
    perform 1 from public.conversations c
      where c.contact_id = v_chat.contact_id and c.channel = 'whatsapp'
        and c.status <> 'closed' and c.assigned_agent_id = p_actor_id
      for share;
    if not found then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  end if;
  if v_chat.status <> 'closed' then
    raise exception 'conversation_not_archived' using errcode = 'C0040';
  end if;

  perform 1 from public.tickets t
    where t.id = p_ticket_id and t.contact_id = v_chat.contact_id and t.deleted_at is null
    for share;
  if not found then
    raise exception 'ticket_not_found' using errcode = 'C0041';
  end if;

  -- The trigger exception is local to this one checked link. Existing links
  -- remain intact on retry, including the original actor and timestamp.
  perform set_config('crm.archived_attention_link',
    p_conversation_id::text || ':' || p_ticket_id::text || ':' || p_actor_id::text, true);
  insert into public.conversation_tickets (conversation_id, ticket_id, linked_by)
    values (p_conversation_id, p_ticket_id, p_actor_id)
    on conflict (conversation_id, ticket_id) do nothing;
  perform set_config('crm.archived_attention_link', '', true);

  return query select ct.* from public.conversation_tickets ct
    where ct.conversation_id = p_conversation_id and ct.ticket_id = p_ticket_id;
end;
$$;

revoke all on function public.link_archived_attention_incident(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.link_archived_attention_incident(uuid, uuid, uuid) to service_role;
