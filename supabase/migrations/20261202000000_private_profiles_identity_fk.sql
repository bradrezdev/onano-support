-- La FK de `public.profiles.id` pasa a `crm_identity.users(id)`.
--
-- Por qué esta migración existe: el corte de identidad se aplicó a la nube con
-- un script MANUAL ONLY (`supabase/operator/private-profile-cutover.sql`), no
-- con una migración. La nube quedó con la FK `crm_profiles_identity_fk`, pero
-- el repo seguía creando la de `20251018000000_consolidated_initial.sql`, que
-- se llama `profiles_id_fkey` y apunta a `auth.users(id)`.
--
-- Consecuencia: toda instancia construida desde el repo (el CI y el stack
-- local) nacía con el esquema equivocado. Con `auth.users` vacío —que es
-- justo lo que dejó el corte— sembrar un perfil fallaba con
-- `insert or update on table "profiles" violates foreign key constraint
-- "profiles_id_fkey"`, y los jobs de E2E y de respaldo morían ahí.
--
-- El repo es la fuente de verdad del esquema, así que el corte tiene que
-- existir como migración. Esta es idempotente a propósito: en la nube es un
-- no-op (la FK correcta ya está) y en una instancia nueva hace el trabajo.
--
-- El orden importa: `crm_identity.users` la crea
-- `20261129004300_private_crm_credentials.sql`, que corre antes.

-- 1) La FK vieja (a `auth.users`) se suelta si sigue existiendo. Se busca
--    por REFERENCIA y no por nombre: el nombre depende de cómo se escribió
--    la tabla, la referencia no.
do $$
declare
  v_old text;
begin
  if exists (
    select 1
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'auth' and c.relname = 'users'
  ) then
    select con.conname into v_old
    from pg_constraint con
    where con.conrelid = 'public.profiles'::regclass
      and con.contype = 'f'
      and con.confrelid = 'auth.users'::regclass;

    if v_old is not null then
      execute format('alter table public.profiles drop constraint %I', v_old);
    end if;
  end if;
end $$;

-- 2) Un perfil sin identidad no puede tener FK: no hay contra qué
--    referencia. No se puede inventar la credencial, así que la migración
--    dice QUÉ pasa en vez de dejar un error de FK críptico. El runner es
--    honesto: la migración queda PENDIENTE y no se registra.
do $$
declare
  v_orphans bigint;
begin
  select count(*) into v_orphans
  from public.profiles p
  left join crm_identity.users u on u.id = p.id
  where u.id is null;

  if v_orphans > 0 then
    raise exception
      'Hay % perfil(es) sin identidad en crm_identity.users: la FK no puede establecerse. Enrolla esas cuentas con crm_identity.create_account antes de correr esta migración.',
      v_orphans;
  end if;
end $$;

-- 3) La FK a `crm_identity.users`, con `on delete restrict`: borrar una
--    identidad NO puede borrar el perfil (ahí vive la bitácora).
do $$
begin
  if not exists (
    select 1
    from pg_constraint con
    where con.conrelid = 'public.profiles'::regclass
      and con.conname = 'crm_profiles_identity_fk'
  ) then
    alter table public.profiles
      add constraint crm_profiles_identity_fk
      foreign key (id) references crm_identity.users(id) on delete restrict;
  end if;
end $$;

comment on constraint crm_profiles_identity_fk on public.profiles is
  'El perfil pertenece a una identidad propia del CRM (crm_identity.users). No puede existir un perfil sin identidad: la baja de la identidad NO cascada al perfil (la bitácora se conserva).';
