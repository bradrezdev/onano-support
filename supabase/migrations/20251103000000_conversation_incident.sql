-- 20251103000000_conversation_incident.sql
--
-- Abre una incidencia (ticket) DESDE una conversación y la vincula a ella en
-- la MISMA transacción.
--
-- POR QUÉ UNA FUNCIÓN Y NO DOS ESCRITURAS DESDE LA API
-- El ticket, su bitácora y el vínculo con la conversación tienen que aparecer
-- juntos o no aparecer. Con dos escrituras separadas, un fallo en el vínculo
-- dejaba un ticket huérfano y un reintento abría una segunda incidencia para
-- el mismo problema. Es el mismo patrón que `append_outbound_message` y
-- `reassign_conversation`: la escritura y su bitácora van juntas.
--
-- IDEMPOTENCIA
-- El cliente manda `p_ticket_id` y lo mantiene entre reintentos. Si el ticket
-- ya existe, tiene que ser un ticket YA vinculado a esta conversación: si el
-- id pertenece a otra cosa, la función falla en vez de vincular el ticket de
-- otro. Un reintento devuelve el mismo ticket, no uno nuevo.

create or replace function public.create_conversation_incident(
  p_conversation_id uuid,
  p_actor_id uuid,
  p_ticket_id uuid,
  p_category_id uuid,
  p_name text,
  p_description jsonb,
  p_description_plain text,
  p_theme_id uuid default null,
  p_flow_id uuid default null
)
returns table (
  id uuid,
  name text,
  status public.ticket_status,
  assigned_to uuid,
  description_plain text,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv public.conversations%rowtype;
  v_ticket public.tickets%rowtype;
  v_existing public.tickets%rowtype;
  v_actor_role text;
begin
  if p_ticket_id is null then
    raise exception 'ticket_id_required' using errcode = 'C0011';
  end if;
  if p_name is null or char_length(btrim(p_name)) < 1 then
    raise exception 'empty_name' using errcode = 'C0012';
  end if;
  if p_description_plain is null or char_length(btrim(p_description_plain)) < 1 then
    raise exception 'empty_description' using errcode = 'C0013';
  end if;

  -- El chat se bloquea: dos altas simultáneas de la misma conversación se
  -- serializan aquí, y la segunda ve el ticket de la primera.
  select * into v_conv
    from public.conversations c
   where c.id = p_conversation_id
     for update;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'C0003';
  end if;

  select pr.role_key into v_actor_role
    from public.profiles pr
   where pr.id = p_actor_id
     and pr.deleted_at is null
     and pr.suspended_at is null;
  if v_actor_role is null then
    raise exception 'unknown_actor' using errcode = 'C0007';
  end if;

  -- El id del cliente: solo se acepta si el ticket ya es de esta
  -- conversación. Un id ajeno se rechaza (nadie vincula el ticket de otro).
  select * into v_existing
    from public.tickets t
   where t.id = p_ticket_id;
  if found then
    if not exists (
      select 1
        from public.conversation_tickets ct
       where ct.conversation_id = p_conversation_id
         and ct.ticket_id = p_ticket_id
    ) then
      raise exception 'ticket_id_conflict' using errcode = 'C0014';
    end if;
    return query
      select v_existing.id, v_existing.name, v_existing.status,
             v_existing.assigned_to, v_existing.description_plain, v_existing.updated_at;
    return;
  end if;

  insert into public.tickets (
    id, contact_id, category_id, name, description, description_plain,
    status, created_by, theme_id, flow_id
  ) values (
    p_ticket_id, v_conv.contact_id, p_category_id, btrim(p_name),
    p_description, p_description_plain, 'open', p_actor_id,
    p_theme_id, p_flow_id
  )
  returning * into v_ticket;

  insert into public.ticket_history (ticket_id, actor_id, action, to_value)
  values (
    v_ticket.id, p_actor_id, 'created',
    jsonb_build_object(
      'name', v_ticket.name,
      'contact_id', v_ticket.contact_id,
      'category_id', v_ticket.category_id
    )
  );

  insert into public.conversation_tickets (conversation_id, ticket_id, linked_by)
  values (p_conversation_id, v_ticket.id, p_actor_id);

  return query
    select v_ticket.id, v_ticket.name, v_ticket.status,
           v_ticket.assigned_to, v_ticket.description_plain, v_ticket.updated_at;
end;
$$;

revoke all on function public.create_conversation_incident(uuid, uuid, uuid, uuid, text, jsonb, text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.create_conversation_incident(uuid, uuid, uuid, uuid, text, jsonb, text, uuid, uuid)
  to service_role;

comment on function public.create_conversation_incident(uuid, uuid, uuid, uuid, text, jsonb, text, uuid, uuid) is
  'Abre un ticket para el cliente de la conversación y lo vincula en la MISMA transacción. Idempotente por p_ticket_id: un reintento devuelve el mismo ticket en vez de abrir una segunda incidencia.';
