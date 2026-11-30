-- External substrate for a disposable PostgreSQL test, not a Supabase install.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE authenticator;
CREATE ROLE service_role BYPASSRLS;
CREATE ROLE crm_auth_runtime LOGIN;
CREATE ROLE crm_auth_operator LOGIN;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
CREATE TABLE auth.users (
  id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb,
  email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz,
  is_sso_user boolean, is_anonymous boolean
);
CREATE TABLE auth.identities(user_id uuid, provider text);
CREATE TABLE auth.mfa_factors(user_id uuid, status text);
CREATE SCHEMA storage;
CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean);
CREATE TABLE storage.objects(id uuid PRIMARY KEY, bucket_id text);
CREATE PUBLICATION supabase_realtime;
