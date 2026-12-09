-- Permit only bounded renewal of an existing live session, not arbitrary
-- updates to its digest, owner, version or expiration by the runtime login.
create function crm_identity.renew_session(p_digest text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expires_at timestamptz;
begin
  update crm_identity.sessions s
    set expires_at = now() + interval '4320 hours'
    from crm_identity.users u
    join crm_identity.active_profiles p on p.id = u.id
    where s.digest = p_digest and s.user_id = u.id and s.version = u.version
      and s.expires_at > now() and s.expires_at <= now() + interval '4296 hours'
    returning s.expires_at into v_expires_at;

  if v_expires_at is null then
    -- Another request may already have renewed it. Never reissue an expired
    -- or revoked session, or one on a suspended/deleted profile.
    select s.expires_at into v_expires_at
      from crm_identity.sessions s
      join crm_identity.users u on s.user_id = u.id and s.version = u.version
      join crm_identity.active_profiles p on p.id = u.id
      where s.digest = p_digest and s.expires_at > now();
  end if;
  return v_expires_at;
end;
$$;
revoke all on function crm_identity.renew_session(text) from public, anon, authenticated, service_role;
grant execute on function crm_identity.renew_session(text) to crm_credential_writer;
