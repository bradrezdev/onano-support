-- Additive foundation: keep the existing login and all CRM tables unchanged.
-- Never add crm_identity to the Data API exposed schemas or a publication.
-- Fail if names already exist rather than adopt objects of unknown ownership.
create role crm_credential_writer nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create schema crm_identity;
revoke all on schema crm_identity from public, anon, authenticated, service_role;

create table crm_identity.users (
  id uuid primary key default gen_random_uuid(),
  email text not null check (
    length(email) between 3 and 254 and email !~ '[[:space:]]'
    and email ~ '^[^@]+@[^@]+$'
  ),
  -- PHC shape for new passwords, not a substitute for hashing/verification.
  -- Server library profile: Argon2id v19, 64 MiB, t=3, p=1, random 16-byte
  -- salt and 32-byte digest (unpadded base64). Review before changing profile.
  password_hash text not null check (
    password_hash ~ '^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$'
  ),
  created_at timestamptz not null default now()
);
create unique index crm_identity_users_email_key on crm_identity.users (lower(email));

revoke all on table crm_identity.users from public, anon, authenticated, service_role;
alter table crm_identity.users enable row level security;
grant usage on schema crm_identity to crm_credential_writer;
grant select (id, email, password_hash), insert (id, email, password_hash),
      update (password_hash) on crm_identity.users to crm_credential_writer;
create policy credential_lookup on crm_identity.users for select to crm_credential_writer using (true);
create policy credential_enrollment on crm_identity.users for insert to crm_credential_writer with check (true);
create policy credential_rotation on crm_identity.users for update to crm_credential_writer using (true) with check (true);
-- No LOGIN role or membership is provisioned. Enable runtime access separately
-- using a dedicated secret-managed server login only after staging validation.
