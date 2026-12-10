-- Only the identity-checked API may query these RPCs. Both apply W2 to the
-- current assignment in the same query that reads the message payload.
create index if not exists messages_body_trgm_idx
  on public.messages using gin (body gin_trgm_ops) where body is not null;

create function public.search_conversation_messages(
  p_actor uuid,
  p_privileged boolean,
  p_query text,
  p_before_at timestamptz,
  p_before_id uuid,
  p_limit integer
)
returns table (
  id uuid,
  conversation_id uuid,
  direction text,
  created_at timestamptz,
  snippet text,
  contact_name text,
  whatsapp_number text
)
language sql stable security invoker set search_path = ''
as $$
  with matches as (
    select m.id, m.conversation_id, m.direction, m.created_at, m.body,
           ct.name as contact_name, ct.whatsapp_number
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    join public.contacts ct on ct.id = c.contact_id
    where p_actor is not null
      and (p_privileged or c.assigned_agent_id is null or c.assigned_agent_id = p_actor)
      and char_length(p_query) between 2 and 120
      and m.body is not null
      and m.body ilike '%' || replace(replace(replace(p_query, chr(92), chr(92) || chr(92)),
                                             '%', chr(92) || '%'), '_', chr(92) || '_') || '%'
           escape chr(92)
      and (p_before_at is null or (m.created_at, m.id) < (p_before_at, p_before_id))
    order by m.created_at desc, m.id desc
    limit least(greatest(coalesce(p_limit, 26), 1), 51)
  )
  select m.id, m.conversation_id, m.direction, m.created_at,
         (case when fragment.snippet_start > 1 then '…' else '' end)
           || substr(m.body, fragment.snippet_start, 220)
           || (case when char_length(m.body) >= fragment.snippet_start + 220 then '…' else '' end),
         m.contact_name, m.whatsapp_number
  from matches m
  cross join lateral (
    select greatest(1, strpos(lower(m.body), lower(p_query)) - 48) as snippet_start
  ) fragment
  order by m.created_at desc, m.id desc;
$$;

create function public.conversation_messages_around(
  p_actor uuid,
  p_privileged boolean,
  p_conversation uuid,
  p_message uuid
)
returns setof public.messages
language sql stable security invoker set search_path = ''
as $$
  with anchor as (
    select m.created_at, m.id
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    where m.id = p_message and m.conversation_id = p_conversation
      and p_actor is not null
      and (p_privileged or c.assigned_agent_id is null or c.assigned_agent_id = p_actor)
  ), before_anchor as (
    select m.*
    from anchor a
    join public.messages m on m.conversation_id = p_conversation
    where (m.created_at, m.id) < (a.created_at, a.id)
    order by m.created_at desc, m.id desc
    limit 25
  ), from_anchor as (
    select m.*
    from anchor a
    join public.messages m on m.conversation_id = p_conversation
    where (m.created_at, m.id) >= (a.created_at, a.id)
    order by m.created_at, m.id
    limit 26
  )
  select * from before_anchor
  union all
  select * from from_anchor
  order by created_at, id;
$$;

revoke execute on function public.search_conversation_messages(uuid, boolean, text, timestamptz, uuid, integer),
  public.conversation_messages_around(uuid, boolean, uuid, uuid) from public, anon, authenticated;
grant execute on function public.search_conversation_messages(uuid, boolean, text, timestamptz, uuid, integer),
  public.conversation_messages_around(uuid, boolean, uuid, uuid) to service_role;
