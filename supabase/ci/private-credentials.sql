-- Isolated HOSTED Supabase staging only, after applying the migration with
-- the repo's migration runner. First verify the target project reference.
-- Run this entire file in a single SQL Editor execution or psql -v ON_ERROR_STOP=1
-- as a migration administrator authorized to SET ROLE crm_credential_writer.
-- No role memberships are added here. Verify the Data API exposed schemas in
-- the dashboard separately: crm_identity must NOT be on that list.
begin;

do $$
declare
  api_role text;
begin
  foreach api_role in array array['anon', 'authenticated', 'service_role', 'authenticator'] loop
    if has_schema_privilege(api_role, 'crm_identity', 'USAGE')
       or has_any_column_privilege(api_role, 'crm_identity.users', 'SELECT, INSERT, UPDATE, REFERENCES')
       or has_table_privilege(api_role, 'crm_identity.users', 'DELETE, TRUNCATE, TRIGGER')
       or pg_has_role(api_role, 'crm_credential_writer', 'MEMBER') then
      raise exception 'Unexpected credential access for %', api_role;
    end if;
  end loop;
  if not (select relrowsecurity from pg_class where oid = 'crm_identity.users'::regclass)
     or exists (select from pg_publication_tables where schemaname = 'crm_identity' and tablename = 'users') then
    raise exception 'Credentials must have RLS and must not be published';
  end if;
end $$;

set local role crm_credential_writer;
do $$
declare
  original_id uuid := gen_random_uuid();
  login_email text := original_id::text || '@example.invalid';
  hash_fixture text := '$argon2id$v=19$m=65536,t=3,p=1$' || repeat('A', 22) || '$' || repeat('A', 43);
begin
  insert into crm_identity.users(id,email,password_hash) values(original_id,login_email,hash_fixture);
  if not exists (select 1 from crm_identity.users where id = original_id and password_hash = hash_fixture) then
    raise exception 'Preserved ID not readable by credential role';
  end if;
  begin
    insert into crm_identity.users(email,password_hash) values(upper(login_email),hash_fixture);
    raise exception 'Case-insensitive duplicate email accepted';
  exception when unique_violation then null;
  end;
  begin
    update crm_identity.users set password_hash = 'invalid-test-format' where id = original_id;
    raise exception 'Non-PHC value accepted';
  exception when check_violation then null;
  end;
  begin
    update crm_identity.users set id = gen_random_uuid() where id = original_id;
    raise exception 'Credential role changed immutable ID';
  exception when insufficient_privilege then null;
  end;
end $$;

rollback;
