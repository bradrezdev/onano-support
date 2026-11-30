-- Additive: no account copying, credential reads from auth.users or change to
-- the existing profiles FK. Do not expose this schema in PostgREST or Realtime.
create role crm_enrollment_operator nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema crm_identity to crm_enrollment_operator;

alter table crm_identity.users
  add column version integer not null default 1,
  add column reset_digest text check (reset_digest ~ '^[a-f0-9]{64}$'),
  add column reset_expires_at timestamptz,
  add column last_sign_in_at timestamptz;
create unique index crm_identity_reset_token on crm_identity.users(reset_digest) where reset_digest is not null;
-- The initial foundation enabled a future writer, not a production login.
-- Replace broad enrollment/rotation with narrow, checked private entrypoints.
revoke insert (id,email,password_hash), update (password_hash) on crm_identity.users from crm_credential_writer;
grant select (version,created_at,reset_digest,reset_expires_at,last_sign_in_at),
  update (last_sign_in_at) on crm_identity.users to crm_credential_writer;

create table crm_identity.sessions (
  digest text primary key check (digest ~ '^[a-f0-9]{64}$'),
  user_id uuid not null references crm_identity.users(id) on delete cascade,
  version integer not null, expires_at timestamptz not null
);
create index crm_sessions_user_idx on crm_identity.sessions(user_id);
create index crm_sessions_expire_idx on crm_identity.sessions(expires_at);
create table crm_identity.throttles (
  bucket text primary key, n integer not null check (n>0), expires_at timestamptz not null
);
create index crm_throttles_expire_idx on crm_identity.throttles(expires_at);
alter table crm_identity.sessions enable row level security;
alter table crm_identity.throttles enable row level security;
revoke all on crm_identity.sessions,crm_identity.throttles from public,anon,authenticated,service_role;
grant select,insert,delete on crm_identity.sessions to crm_credential_writer;
grant select,insert,update on crm_identity.throttles to crm_credential_writer;
create policy session_access on crm_identity.sessions to crm_credential_writer using(true) with check(true);
create policy throttle_access on crm_identity.throttles to crm_credential_writer using(true) with check(true);

-- An intentional private owner-rights view: the credential role sees active
-- UUIDs only, not public.profiles or its private/business attributes.
create view crm_identity.active_profiles with (security_barrier=true) as
  select id from public.profiles where suspended_at is null and deleted_at is null;
revoke all on crm_identity.active_profiles from public,anon,authenticated,service_role;
grant select on crm_identity.active_profiles to crm_credential_writer;

create function crm_identity.rotate_version() returns trigger language plpgsql
set search_path='' as $$
begin
  new.version := old.version + 1;
  new.reset_digest := null;
  new.reset_expires_at := null;
  return new;
end $$;
create trigger crm_credential_rotation before update of password_hash on crm_identity.users
for each row execute function crm_identity.rotate_version();

-- Reactivating an account must not resurrect its old cookies or recovery links.
create function crm_identity.revoke_on_deactivation() returns trigger language plpgsql security definer
set search_path='' as $$
begin
  update crm_identity.users set version=version+1,reset_digest=null,reset_expires_at=null where id=new.id;
  return new;
end $$;
create trigger crm_disable_sessions after update of suspended_at,deleted_at on public.profiles
for each row when ((new.suspended_at is not null and old.suspended_at is null)
                or (new.deleted_at is not null and old.deleted_at is null))
execute function crm_identity.revoke_on_deactivation();

-- Internal operator only. Trust the existing, verified email and UUID, never
-- caller-supplied identity attributes. Do not downgrade MFA/SSO users.
create function crm_identity.operator_password(p_id uuid,p_hash text,p_action text) returns void
language plpgsql security definer set search_path='' as $$
declare address text;
begin
  if p_action='enroll' then
    select lower(trim(u.email)) into strict address from auth.users u
      join crm_identity.active_profiles p on p.id=u.id
      where u.id=p_id and u.email_confirmed_at is not null and u.email is not null
        and u.deleted_at is null and not coalesce(u.is_sso_user,false)
        and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now())
        and exists(select from auth.identities i where i.user_id=u.id and i.provider='email')
        and not exists(select from auth.identities i where i.user_id=u.id and i.provider<>'email')
        and not exists(select from auth.mfa_factors f where f.user_id=u.id and f.status='verified');
    insert into crm_identity.users(id,email,password_hash) values(p_id,address,p_hash);
  elsif p_action='reset' then
    update crm_identity.users u set password_hash=p_hash from crm_identity.active_profiles p
      where p.id=u.id and u.id=p_id;
    if not found then raise exception 'Ineligible account'; end if;
  else raise exception 'Unknown operation';
  end if;
end $$;

-- Atomic provisioning, separately activated by operators after UUID cutover.
create function crm_identity.create_account(p_session_digest text,p_email text,p_hash text,p_name text,p_role text)
returns uuid language plpgsql security definer set search_path='' as $$
declare target uuid := gen_random_uuid(); actor_id uuid; legacy_role text; keys text[];
begin
  select p.id into actor_id from crm_identity.sessions s join crm_identity.users u on s.user_id=u.id and s.version=u.version
    join crm_identity.active_profiles p on p.id=u.id where s.digest=p_session_digest and s.expires_at>now();
  if actor_id is null then raise insufficient_privilege; end if;
  keys := public.resolve_permissions(actor_id);
  if not coalesce('admin.createUser'=any(keys),false)
    or (p_role<>'soporte' and not coalesce('admin.assignRole'=any(keys),false)) then raise insufficient_privilege; end if;
  select case when is_system and key in ('admin','supervisor','soporte') then key else 'soporte' end
    into strict legacy_role from public.roles where key=p_role;
  insert into crm_identity.users(id,email,password_hash) values (target,lower(trim(p_email)),p_hash);
  insert into public.profiles(id,display_name,role,role_key,created_by)
    values(target,coalesce(nullif(trim(p_name),''),split_part(p_email,'@',1)),legacy_role,p_role,actor_id);
  return target;
end $$;

-- Runtime cannot set arbitrary expiry timestamps on a credential.
create function crm_identity.issue_reset(p_email text,p_digest text) returns text
language sql security definer set search_path='' as $$
  update crm_identity.users u set reset_digest=p_digest,reset_expires_at=now()+interval '15 minutes'
  from crm_identity.active_profiles p where p.id=u.id and lower(u.email)=p_email returning u.email;
$$;
-- Consume once, with eligibility and expiry rechecked under the row lock.
create function crm_identity.consume_reset(p_digest text,p_hash text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  update crm_identity.users u set password_hash=p_hash from crm_identity.active_profiles p
    where p.id=u.id and u.reset_digest=p_digest and u.reset_expires_at>now();
  return found;
end $$;

-- Explicit bounded maintenance. Repeated invocations drain a backlog.
create function crm_identity.prune_expired() returns integer
language plpgsql security definer set search_path='' as $$
declare sessions_pruned integer; throttles_pruned integer;
begin
  delete from crm_identity.sessions where digest in (select digest from crm_identity.sessions
    where expires_at<=now() order by expires_at limit 500 for update skip locked);
  get diagnostics sessions_pruned = row_count;
  delete from crm_identity.throttles where bucket in (select bucket from crm_identity.throttles
    where expires_at<=now() order by expires_at limit 500 for update skip locked);
  get diagnostics throttles_pruned = row_count;
  return sessions_pruned + throttles_pruned;
end $$;

revoke all on all functions in schema crm_identity from public,anon,authenticated,service_role;
grant execute on function crm_identity.operator_password(uuid,text,text) to crm_enrollment_operator;
grant execute on function crm_identity.issue_reset(text,text) to crm_credential_writer;
grant execute on function crm_identity.consume_reset(text,text) to crm_credential_writer;
grant execute on function crm_identity.prune_expired() to crm_enrollment_operator;
grant execute on function crm_identity.create_account(text,text,text,text,text) to crm_credential_writer;
