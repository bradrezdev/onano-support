-- Synthetic rows only. No verifier is read from or written to the legacy store.
-- ON_ERROR_STOP and the container ownership check live in run.sh.
begin;
do $$ begin
  if exists (select from auth.users) or exists (select from public.profiles) or exists (select from crm_identity.users) then
    raise exception 'Private CI requires a fresh empty directory';
  end if;
end $$;
insert into auth.users (id, email, email_confirmed_at) values
  (:'admin_id','admin@example.invalid',now()), (:'support_id','support@example.invalid',now());
insert into auth.identities (provider_id,user_id,identity_data,provider)
  select id::text,id,jsonb_build_object('sub',id,'email',email),'email' from auth.users;
-- El perfil se crea EXPLICITAMENTE: el trigger de signup de GoTrue se retiro
-- en 20261130000000_private_identity_cutover_hardening.sql, porque el CRM ya
-- no inscribe cuentas por el camino de Auth.
--
-- El ORDEN importa: desde 20261202000000_private_profiles_identity_fk.sql la
-- FK de profiles.id apunta a crm_identity.users(id), asi que la IDENTIDAD va
-- PRIMERO y el perfil despues. Es el mismo orden que usa
-- crm_identity.create_account (la via de alta del CRM).
--
-- El hash de arranque es un marcador de posicion: lo reemplaza el operador
-- con la rama 'reset' de crm_identity.operator_password, que es la que existe
-- despues del corte (la rama 'enroll' exige una cuenta de Supabase Auth, y
-- el corte la dejo vacia).
insert into crm_identity.users (id, email, password_hash)
  values
    (:'admin_id','admin@example.invalid','$argon2id$v=19$m=65536,t=3,p=1$'||repeat('A',22)||'$'||repeat('A',43)),
    (:'support_id','support@example.invalid','$argon2id$v=19$m=65536,t=3,p=1$'||repeat('A',22)||'$'||repeat('A',43));
insert into public.profiles (id, display_name, role) values
  (:'admin_id','admin','soporte'), (:'support_id','support','soporte');
update public.profiles set role='admin', role_key='admin' where id=:'admin_id';
update public.profiles set role='soporte', role_key='soporte' where id=:'support_id';
commit;
