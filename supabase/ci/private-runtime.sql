-- Disposable hosted staging only, after the repository migrations (the FK
-- cutover is one of them: 20261202000000_private_profiles_identity_fk.sql).
-- In psql with ON_ERROR_STOP, verify the project independently; then SET
-- crm_test.isolated_staging = 'synthetic-only' in the SAME session.
begin;
do $$
declare r text;
begin
  if current_setting('crm_test.isolated_staging',true) is distinct from 'synthetic-only' then
    raise exception 'Isolated hosted staging confirmation required'; end if;
  foreach r in array array['anon','authenticated','service_role','authenticator'] loop
    if has_schema_privilege(r,'crm_identity','USAGE') or pg_has_role(r,'crm_credential_writer','MEMBER')
      or pg_has_role(r,'crm_enrollment_operator','MEMBER') then raise exception 'Unexpected principal access: %',r; end if;
  end loop;
  if exists(select from pg_publication_tables where schemaname='crm_identity') then raise exception 'Private schema is published'; end if;
  if has_column_privilege('crm_credential_writer','crm_identity.users','password_hash','UPDATE') or
    has_any_column_privilege('crm_credential_writer','crm_identity.users','INSERT') then raise exception 'Writer bypasses credential functions'; end if;
  if has_function_privilege('crm_credential_writer','crm_identity.operator_password(uuid,text,text)','EXECUTE') then raise exception 'Writer bypasses enrollment'; end if;
end $$;
select set_config('crm_test.id',gen_random_uuid()::text,true);
select set_config('crm_test.reset',encode(sha256(gen_random_uuid()::text::bytea),'hex'),true);
select set_config('crm_test.session',encode(sha256(gen_random_uuid()::text::bytea),'hex'),true);
insert into auth.users(id,email) values(current_setting('crm_test.id')::uuid,current_setting('crm_test.id')||'@example.invalid');
-- El perfil se crea EXPLICITAMENTE: el trigger de signup de GoTrue se retiro
-- en 20261130000000_private_identity_cutover_hardening.sql, porque el CRM ya
-- no inscribe cuentas por el camino de Auth. La fila de auth.users sigue
-- haciendo falta: el camino de inscripcion del operador (crm_identity.
-- operator_password) toma el correo de ahi.
--
-- El ORDEN importa: desde 20261202000000_private_profiles_identity_fk.sql la
-- FK de profiles.id apunta a crm_identity.users(id), asi que la identidad va
-- PRIMERO. Al reves, el perfil viola la FK -- que es exactamente lo que
-- hacia fallar este script en el CI.
insert into crm_identity.users(id,email,password_hash,reset_digest,reset_expires_at)
values(current_setting('crm_test.id')::uuid,current_setting('crm_test.id')||'@example.invalid',
 '$argon2id$v=19$m=65536,t=3,p=1$'||repeat('A',22)||'$'||repeat('A',43),current_setting('crm_test.reset'),now()+interval '1 minute');
insert into public.profiles(id,display_name,role)
  values(current_setting('crm_test.id')::uuid,'Sintetico','soporte') on conflict (id) do nothing;
set local role crm_credential_writer;
do $$
declare id_ uuid:=current_setting('crm_test.id')::uuid; phc text:='$argon2id$v=19$m=65536,t=3,p=1$'||repeat('A',22)||'$'||repeat('A',43);
begin
  if not exists(select from crm_identity.active_profiles where id=id_) then raise exception 'Synthetic profile missing'; end if;
  insert into crm_identity.sessions values(current_setting('crm_test.session'),id_,1,now()+interval '1 hour');
  if not crm_identity.consume_reset(current_setting('crm_test.reset'),phc) then raise exception 'Valid reset rejected'; end if;
  if crm_identity.consume_reset(current_setting('crm_test.reset'),phc) then raise exception 'Reset replay accepted'; end if;
  if exists(select from crm_identity.sessions s join crm_identity.users u on s.user_id=u.id and s.version=u.version
    where s.digest=current_setting('crm_test.session')) then raise exception 'Old session still valid'; end if;
  begin
    perform crm_identity.create_account(current_setting('crm_test.session'),'nobody@example.invalid',phc,'test','admin');
    raise exception 'Revoked session can provision';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
