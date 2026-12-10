-- Una atención activa por cliente/canal. Conservamos intactos los hilos
-- previos, sus responsables, sus notas y todos sus vínculos.
alter table public.conversations add column finalized_at timestamptz;
alter table public.conversation_audit_log add column action text
  check (action in ('assigned', 'reassigned', 'closed'));
alter table public.conversation_audit_log alter column action set default 'reassigned';
create unique index conversations_single_active_per_channel
  on public.conversations (contact_id, channel)
  where status <> 'closed';

create function public.finalize_conversation(
  p_conversation_id uuid,
  p_actor_id uuid,
  p_expected_version integer,
  p_seen_message_at timestamptz
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_thread public.conversations%rowtype;
  v_role text;
  v_finalized_at timestamptz;
begin
  select * into v_thread from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'C0003';
  end if;

  select p.role_key into v_role from public.profiles p
    where p.id = p_actor_id and p.deleted_at is null and p.suspended_at is null;
  if v_role is null or (v_thread.assigned_agent_id is distinct from p_actor_id
    and v_role not in ('admin', 'supervisor')) then
    raise exception 'unknown_actor' using errcode = 'C0007';
  end if;

  if v_thread.status = 'closed' then
    raise exception 'conversation_finalized' using errcode = 'C0015';
  end if;
  if v_thread.assignment_version is distinct from p_expected_version
    or v_thread.last_message_at is distinct from p_seen_message_at then
    raise exception 'version_conflict' using errcode = 'C0004';
  end if;

  update public.conversations c
     set status = 'closed', finalized_at = clock_timestamp(),
         assignment_version = c.assignment_version + 1, unread_count = 0,
         escalated_to_id = null, escalated_by_id = null, escalated_at = null
   where c.id = p_conversation_id
   returning c.finalized_at into v_finalized_at;

  -- The assignee remains on the historical record; only the next attention
  -- enters the active queue and starts with no assignee.
  insert into public.conversation_audit_log (
    conversation_id, actor_id, previous_assignee_id, new_assignee_id,
    reason, version_before, version_after, action
  ) values (p_conversation_id, p_actor_id, v_thread.assigned_agent_id,
            v_thread.assigned_agent_id, 'finalizar_atencion',
            v_thread.assignment_version, v_thread.assignment_version + 1, 'closed');
  return v_finalized_at;
end;
$$;
revoke all on function public.finalize_conversation(uuid, uuid, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.finalize_conversation(uuid, uuid, integer, timestamptz) to service_role;

create or replace function public.reassign_conversation(
  p_conversation_id uuid,
  p_actor_id uuid,
  p_new_assignee_id uuid,
  p_reason text,
  p_expected_version integer
)
returns table (
  conversation_id uuid,
  contact_id uuid,
  assigned_agent_id uuid,
  status text,
  last_message_at timestamptz,
  last_message_preview text,
  unread_count integer,
  created_at timestamptz,
  assignment_version integer,
  previous_assignee_id uuid,
  changed_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv public.conversations%rowtype;   -- estado ANTES del cambio
  v_new public.conversations%rowtype;    -- estado DESPUÉS del cambio
  v_version integer;
begin
  if p_reason is null or char_length(btrim(p_reason)) < 1 then
    raise exception 'reason_required' using errcode = 'C0001';
  end if;
  if p_expected_version is null then
    raise exception 'version_required' using errcode = 'C0002';
  end if;

  -- Bloqueo de fila: la segunda petición con la misma versión espera aquí y,
  -- al despertar, ve la versión nueva: un solo cambio y un solo evento.
  select * into v_conv
    from public.conversations c
   where c.id = p_conversation_id
     for update;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'C0003';
  end if;

  if v_conv.status = 'closed' then
    raise exception 'conversation_finalized' using errcode = 'C0015';
  end if;

  if v_conv.assignment_version <> p_expected_version then
    raise exception 'version_conflict' using errcode = 'C0004';
  end if;

  if p_new_assignee_id is not null and not exists (
    select 1
      from public.profiles p
     where p.id = p_new_assignee_id
       and p.deleted_at is null
       and p.suspended_at is null
  ) then
    raise exception 'invalid_assignee' using errcode = 'C0005';
  end if;

  -- El alias evita la ambigüedad con las columnas de salida de la función
  -- (`assignment_version` existe en ambos sitios).
  update public.conversations c
     set assigned_agent_id = p_new_assignee_id,
         assignment_version = c.assignment_version + 1
   where c.id = p_conversation_id
  returning c.assignment_version into v_version;

  -- El estado nuevo se relee: la respuesta debe decir quién es AHORA el
  -- titular, no quién era antes del cambio.
  select * into v_new
    from public.conversations c
   where c.id = p_conversation_id;

  insert into public.conversation_audit_log (
    conversation_id, actor_id, previous_assignee_id, new_assignee_id,
    reason, version_before, version_after
  ) values (
    p_conversation_id, p_actor_id, v_conv.assigned_agent_id, p_new_assignee_id,
    btrim(p_reason), v_conv.assignment_version, v_version
  );

  return query
    select v_new.id, v_new.contact_id, v_new.assigned_agent_id, v_new.status,
           v_new.last_message_at, v_new.last_message_preview, v_new.unread_count,
           v_new.created_at, v_version, v_conv.assigned_agent_id, now();
end;
$$;

create or replace function public.append_outbound_message(
  p_conversation_id uuid,
  p_actor_id uuid,
  p_body text,
  p_media_urls jsonb default '[]'::jsonb,
  p_twilio_sid text default null,
  p_twilio_status text default null
)
returns table (
  id uuid,
  conversation_id uuid,
  direction text,
  body text,
  twilio_sid text,
  twilio_status text,
  sent_by_id uuid,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv public.conversations%rowtype;
  v_actor_role text;
  v_msg public.messages%rowtype;
begin
  if p_body is null or char_length(btrim(p_body)) < 1 then
    raise exception 'empty_body' using errcode = 'C0006';
  end if;

  -- El alias evita la ambigüedad con las columnas de salida de la función
  -- (`id` existe en ambos sitios).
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

  -- Sin titular no se escribe: primero hay que tomar el chat.
  if v_conv.assigned_agent_id is null then
    raise exception 'conversation_unassigned' using errcode = 'C0008';
  end if;

  -- El titular vigente escribe. `admin`/`supervisor` pueden escribir en
  -- cualquier chat (el rol se lee del perfil, nunca del cuerpo de la
  -- petición). Cualquier otro actor que no sea el titular recibe
  -- 'assignment_changed': el chat cambió de manos mientras redactaba.
  if v_conv.assigned_agent_id <> p_actor_id
     and v_actor_role not in ('admin', 'supervisor') then
    raise exception 'assignment_changed' using errcode = 'C0009';
  end if;

  if v_conv.status = 'closed' then
    raise exception 'conversation_finalized' using errcode = 'C0015';
  end if;

  insert into public.messages (conversation_id, direction, body, media_urls, twilio_sid, twilio_status, sent_by_id)
  values (
    p_conversation_id, 'out', p_body, coalesce(p_media_urls, '[]'::jsonb),
    p_twilio_sid, p_twilio_status, p_actor_id
  )
  returning * into v_msg;

  return query
    select v_msg.id, v_msg.conversation_id, v_msg.direction, v_msg.body,
           v_msg.twilio_sid, v_msg.twilio_status, v_msg.sent_by_id, v_msg.created_at;
end;
$$;

create or replace function public.take_conversation(
  p_conversation_id uuid,
  p_actor_id uuid
)
returns table (
  id uuid,
  contact_id uuid,
  assigned_agent_id uuid,
  status text,
  last_message_at timestamptz,
  last_message_preview text,
  unread_count integer,
  created_at timestamptz,
  assignment_version integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv public.conversations%rowtype;
begin
  -- Un chat que no existe NO es un chat que otro agente tomó: son dos
  -- hechos distintos y el cliente los cuenta distinto.
  select * into v_conv
    from public.conversations c
   where c.id = p_conversation_id;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'C0003';
  end if;

  if v_conv.status = 'closed' then
    raise exception 'conversation_finalized' using errcode = 'C0015';
  end if;

  -- La toma sigue siendo un compare-and-set: si otro agente se adelantó
  -- entre la lectura y la actualización, la actualización no toca nada.
  update public.conversations c
     set assigned_agent_id = p_actor_id,
         assignment_version = c.assignment_version + 1
   where c.id = p_conversation_id
     and c.assigned_agent_id is null
     and c.status <> 'closed'
  returning * into v_conv;

  if not found then
    raise exception 'already_taken' using errcode = 'C0010';
  end if;

  insert into public.conversation_audit_log (
    conversation_id, actor_id, previous_assignee_id, new_assignee_id,
    reason, version_before, version_after, action
  ) values (
    p_conversation_id, p_actor_id, null, p_actor_id, 'take',
    v_conv.assignment_version - 1, v_conv.assignment_version, 'assigned'
  );

  return query
    select v_conv.id, v_conv.contact_id, v_conv.assigned_agent_id, v_conv.status,
           v_conv.last_message_at, v_conv.last_message_preview, v_conv.unread_count,
           v_conv.created_at, v_conv.assignment_version;
end;
$$;

create or replace function public.accept_inbound_whatsapp(
  p_phone text,
  p_profile_name text,
  p_twilio_sid text,
  p_body text,
  p_media_urls jsonb default '[]'::jsonb
)
returns table (
  conversation_id uuid,
  message_id uuid,
  contact_id uuid,
  inserted boolean,
  status text,
  unread_count integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone text;
  v_name text;
  v_contact public.contacts%rowtype;
  v_conv public.conversations%rowtype;
  v_msg_id uuid;
  v_msg_conv uuid;
  v_dup_contact uuid;
  v_status text;
  v_unread integer;
  v_inserted boolean := false;
begin
  -- Normalización E.164: la misma que hace la API antes de llamar (queda el
  -- '+' y solo los dígitos), para que el número buscado sea siempre el mismo.
  v_phone := '+' || regexp_replace(btrim(coalesce(p_phone, '')), '\D', '', 'g');
  if v_phone = '+' then
    raise exception 'invalid_phone' using errcode = 'C0011';
  end if;
  if p_twilio_sid is null or btrim(p_twilio_sid) = '' then
    raise exception 'missing_sid' using errcode = 'C0012';
  end if;

  v_name := nullif(btrim(coalesce(p_profile_name, '')), '');

  -- Bloqueo de aviso por cliente. Es lo que serializa dos entregas
  -- simultáneas del mismo número: la segunda espera aquí y, al despertar,
  -- ya ve el cliente y el hilo que creó la primera.
  perform pg_advisory_xact_lock(hashtextextended(v_phone, 0));

  -- Un MessageSid repetido NO debe tener efectos. Se comprueba PRIMERO, antes
  -- de tocar nada: si el mensaje ya existe, se devuelve tal cual y el hilo NO
  -- se reabre. (Una entrega duplicada tardía no puede reabrir un chat que un
  -- agente cerró: el reintento de Twilio es un duplicado, no un mensaje nuevo.)
  select m.id, m.conversation_id into v_msg_id, v_msg_conv
    from public.messages m
   where m.twilio_sid = p_twilio_sid;
  if found then
    select c.contact_id, c.status, c.unread_count into v_dup_contact, v_status, v_unread
      from public.conversations c
     where c.id = v_msg_conv;
    return query
      select v_msg_conv, v_msg_id, v_dup_contact, false, v_status, v_unread;
    return;
  end if;

  -- El cliente: se busca por número normalizado y se crea si no existe.
  -- Un cliente dado de baja (deleted_at) se reutiliza: su número sigue
  -- siendo único y no hay forma de crear otro con el mismo número.
  select * into v_contact
    from public.contacts c
   where c.whatsapp_number = v_phone
     for update;
  if not found then
    insert into public.contacts (whatsapp_number, name)
    values (v_phone, v_name)
    on conflict (whatsapp_number) do nothing
    returning * into v_contact;
    if v_contact.id is null then
      select * into v_contact
        from public.contacts c
       where c.whatsapp_number = v_phone;
    end if;
  end if;

  -- Lock the active row against finalization. A post-finalization delivery
  -- gets a new row; an old MessageSid already returned before reaching here.
  select * into v_conv
    from public.conversations c
   where c.contact_id = v_contact.id
     and c.channel = 'whatsapp'
     and c.status <> 'closed'
   limit 1 for update;
  if not found then
    insert into public.conversations (contact_id, channel, status)
    values (v_contact.id, 'whatsapp', 'open')
    on conflict do nothing
    returning * into v_conv;
    if v_conv.id is null then
      select * into strict v_conv from public.conversations c
       where c.contact_id = v_contact.id and c.channel = 'whatsapp' and c.status <> 'closed'
       for update;
    end if;
  end if;

  -- El mensaje: ya se comprobó arriba que el MessageSid no existe, así que
  -- aquí se inserta. El ON CONFLICT cubre la carrera restante (dos entregas
  -- simultáneas del mismo sid): el que pierde no inserta ni mueve el
  -- contador de no leídos.
  -- El alias evita la ambiguedad con el parametro de salida `conversation_id`.
  insert into public.messages as m (conversation_id, direction, body, media_urls, twilio_sid)
  values (v_conv.id, 'in', p_body, coalesce(p_media_urls, '[]'::jsonb), p_twilio_sid)
  on conflict (twilio_sid) do nothing
  returning m.id, m.conversation_id into v_msg_id, v_msg_conv;
  if v_msg_id is not null then
    v_inserted := true;
  else
    -- La carrera se decidió en la otra entrega: se devuelve su mensaje.
    select m.id, m.conversation_id into v_msg_id, v_msg_conv
      from public.messages m
     where m.twilio_sid = p_twilio_sid;
    select c.contact_id into v_dup_contact
      from public.conversations c
     where c.id = v_msg_conv;
  end if;

  -- El contador de no leídos lo sube el disparador al insertar el mensaje:
  -- se relee DESPUÉS para reportar el valor real (un duplicado no lo mueve).
  select c.unread_count into v_unread
    from public.conversations c
   where c.id = v_msg_conv;

  return query
    select v_msg_conv, v_msg_id, v_contact.id, v_inserted, v_conv.status, v_unread;
end;
$$;

comment on function public.accept_inbound_whatsapp(text, text, text, text, jsonb) is
  'Conserva el hilo activo; una entrega nueva tras finalizarlo abre otra atención sin responsable. Un MessageSid repetido no crea ni reabre hilos.';

-- An agent can have an edit form open while someone else finalizes. Use the
-- same row lock so a late note or link never lands in a finalized attention.
create function public.require_active_attention_write()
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
      raise exception 'conversation_finalized' using errcode = 'C0015';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.require_active_attention_write() from public, anon, authenticated;
grant execute on function public.require_active_attention_write() to service_role;

create trigger attention_notes_active before insert on public.notes
  for each row execute function public.require_active_attention_write();
create trigger attention_case_links_active before insert on public.conversation_tickets
  for each row execute function public.require_active_attention_write();
