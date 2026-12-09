-- Dry run only: no changes, no scheduling, no customer content in the output.
-- Requires a database with the current public and crm_push migrations.
begin read only;
set local statement_timeout = '30s';

with cutoff as (
  select transaction_timestamp() - interval '720 hours' as expires_before
), classified as (
  select
    m.conversation_id,
    case
      when exists (
        select 1 from public.ticket_message_attachments a where a.message_id = m.id
      ) then 'evidence'
      when exists (
        select 1 from crm_push.outbox o where o.message_id = m.id and not o.done
      ) then 'pending_push'
      when c.unread_count > 0 then 'unread_conversation'
      else 'candidate'
    end as category,
    (
      select count(*)
      from jsonb_array_elements_text(
        case when jsonb_typeof(m.media_urls) = 'array' then m.media_urls else '[]'::jsonb end
      ) as media(path)
      where media.path like 'attachments/%'
    ) as storage_refs
  from public.messages m
  join public.conversations c on c.id = m.conversation_id
  cross join cutoff
  where c.channel = 'whatsapp' and m.created_at < cutoff.expires_before
), totals as (
  select count(*) as messages_older_than_30_days,
    count(*) filter (where category = 'evidence') as protected_evidence,
    count(*) filter (where category = 'pending_push') as held_pending_push,
    count(*) filter (where category = 'unread_conversation') as held_unread_conversation,
    count(*) filter (where category = 'candidate') as candidate_messages,
    count(distinct conversation_id) filter (where category = 'candidate') as candidate_conversations,
    coalesce(sum(storage_refs) filter (where category = 'candidate'), 0) as candidate_storage_references
  from classified
)
select * from cutoff cross join totals;
rollback;
