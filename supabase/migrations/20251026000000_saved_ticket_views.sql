-- Vistas guardadas de tickets.
--
-- Esta migración estaba APLICADA en la nube pero NO existía en el repo: el
-- ledger y el repo discrepaban, y el repo es la fuente de verdad del esquema.
-- Sin este archivo, toda instancia construida desde el repo (CI, stack local)
-- nacía sin la tabla.
--
-- Idempotente a propósito: en la nube el runner la ve registrada en
-- `public.schema_migrations` y la salta; en una instancia nueva la crea.
--
-- La tabla no la usa ningún código todavía (0 filas en la nube): se conserva
-- porque el esquema de la base tiene que estar descrito aquí, no porque
-- haya una functionality encima.
create table if not exists public.saved_ticket_views (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  filters jsonb not null default '{}'::jsonb,
  created_by uuid not null references public.profiles(id) on delete cascade,
  is_shared boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists saved_ticket_views_created_by_idx
  on public.saved_ticket_views (created_by);
create index if not exists saved_ticket_views_is_shared_idx
  on public.saved_ticket_views (is_shared);
create index if not exists saved_ticket_views_deleted_at_idx
  on public.saved_ticket_views (deleted_at);
